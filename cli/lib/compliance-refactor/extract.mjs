// The assertion record of a spec file: per test, the actions it performs and the outcomes it checks, read
// statically from the code. Raw Playwright calls and Steps API calls are reduced to one vocabulary (the Steps
// method name as the action kind, a canonical selector as the target), so a test written with locators and
// its rewrite through the Steps API produce records that can be compared line by line.
//
// The reader is a small static interpreter: it follows the test body in order, steps into the helpers, verbs,
// page-object methods, hooks and fixtures it can resolve (same file or a relative import), substitutes literal
// arguments, unrolls loops over literal lists, and marks as guarded everything that runs under a branch, after a
// conditional return, in a loop it cannot unroll, in a try with a catch, behind a `.catch(…)`, in a settled or raced
// promise, in a call that is not awaited, or as a soft expectation or an optional step. What it
// cannot resolve is recorded as an opaque call or an `expr:` value, never guessed.
import path from 'node:path';
import { parserFor, parseCode, unwrap, isMember, isCall, isFn, propName } from '../spec-lint/ast.mjs';
import { testBindings, classifyCall, idOfTitle } from '../spec-lint/bindings.mjs';
import { tagsOf } from '../spec-lint/shapes.mjs';

export const RECORD_VERSION = 1;
const MAX_DEPTH = 16; // a second session is often four calls down (a flow, its invite, the session, the callback)
const MAX_UNROLL = 64;
const EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.jsx', '/index.ts', '/index.js', '/index.mjs'];
const REPOSITORY_DEFAULTS = ['tests/e2e/page-repository.json', 'tests/platform/page-repository.json', 'tests/page-repository.json', 'page-repository.json'];

// raw method → the Steps method that names the action
const ACTION_KIND = {
  click: 'click', tap: 'click', fill: 'fill', type: 'typeSequentially', pressSequentially: 'typeSequentially', press: 'pressKey',
  check: 'check', uncheck: 'uncheck', setChecked: 'check', selectOption: 'selectDropdown', hover: 'hover', dblclick: 'doubleClick',
  setInputFiles: 'uploadFile', dragTo: 'dragAndDrop', clear: 'clearInput', dispatchEvent: 'dispatchEvent', focus: 'focus',
  scrollIntoViewIfNeeded: 'scrollIntoView', blur: 'blur', selectText: 'selectText',
};
const LOCATOR_CTORS = new Set(['locator', 'getByRole', 'getByText', 'getByTestId', 'getByLabel', 'getByPlaceholder', 'getByAltText', 'getByTitle', 'frameLocator', '$', '$$']);
const LOCATOR_PICKS = new Set(['first', 'last', 'nth', 'and', 'or', 'contentFrame', 'owner', 'describe', 'all']);
const LOCATOR_READS = {
  textContent: 'text', innerText: 'text', inputValue: 'value', count: 'count', isVisible: 'visible', isHidden: 'hidden',
  isChecked: 'state:checked', isEnabled: 'state:enabled', isDisabled: 'state:disabled', isEditable: 'state:editable',
  allTextContents: 'texts', allInnerTexts: 'texts', innerHTML: 'html', getAttribute: 'attribute',
};
// a retrying negated check is not seeded: dropping its negation passes at once while the state it waits out lasts
// a presence check seeded with absence: the check saw the element, and an element that shows only for a while (a
// toast that closes itself) passes the absence too, by waiting, so a seed that survives says only that it went away
export const TRANSIENT = 'the check was seeded with absence, which passed too: the element showed (the check saw it) and then went away by itself, as a toast that closes itself does, so absence passes by waiting and no seed tells a weak check from an element that shows only for a while';
const LEAST_BOUND = 'the upper bound is already the least a count takes (lessThan 1, lessThanOrEqual 0): no valid bound excludes an empty list, so a claim (unseeded) says why the list is empty';
const COUNT_BOUNDS = ['exactly', 'greaterThan', 'greaterThanOrEqual', 'atLeast', 'min', 'lessThan', 'lessThanOrEqual', 'atMost', 'max'];
const FOUND_BY = 'the text or attribute value the element is found by changed: the check waits for an element that never shows';
const CIRCULAR = 'circular oracle: expected value comes from the checked element';
const WAITS = 'a negated check that retries (a locator, the page, a poll, a Step) can be a wait for a state to end: no seed tells "never went away" from "had not gone yet"';
const STEPS_READS = {
  getText: 'text', getCount: 'count', getInputValue: 'value', getAttribute: 'attribute', isVisible: 'visible', isPresent: 'visible',
  getAll: 'texts', getAllTexts: 'texts', getUrl: 'url', getPageText: 'pagetext', getHtml: 'html',
};
/** The mark of what a test does through a browser session other than its own page (a second context, another page). */
export const OTHER_SESSION = '[other session] ';
const BUILTIN_FIXTURES = new Set(['page', 'steps', 'context', 'browser', 'request', 'repo', 'interactions', 'contextStore', 'browserName', 'baseURL', 'playwright']);

const U = (text) => ({ t: 'unknown', text });
const L = (v) => ({ t: 'lit', v });
const isStatic = (v) => !!v && (v.t === 'lit' || (v.t === 'arr' && v.items.every(isStatic)) || (v.t === 'obj' && [...v.props.values()].every(isStatic)));
const toJs = (v) => (v.t === 'lit' ? v.v : v.t === 'arr' ? v.items.map(toJs) : Object.fromEntries([...v.props].map(([k, x]) => [k, toJs(x)])));
const isRegex = (x) => !!x && typeof x === 'object' && typeof x.re === 'string';

/** One attribute quote style and no stray whitespace, so the same CSS selector always reads the same. */
export function normCss(s) {
  return String(s).trim().replace(/\s+/g, ' ')
    .replace(/\[\s*([^\]=~|^$*\s]+)\s*([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*\]/g, (_, a, op, d, q, bare) => `[${a}${op}'${d ?? q ?? bare}']`)
    .replace(/\s*([>+~])\s*/g, ' $1 ').replace(/\s+/g, ' ');
}

/** The canonical form of a selector string as Playwright reads it. */
export function canonSelector(s) {
  const t = String(s).trim();
  if (/^xpath=/.test(t) || t.startsWith('//') || t.startsWith('(//')) return `xpath=${t.replace(/^xpath=/, '')}`;
  if (/^text=/.test(t)) return `text='${t.slice(5).replace(/^["']|["']$/g, '')}'`;
  if (/^data-testid=/.test(t)) return `css=[data-testid='${t.slice(12)}']`;
  if (/^id=/.test(t)) return `css=#${t.slice(3)}`;
  return `css=${normCss(t.replace(/^css=/, ''))}`;
}

/** The canonical selector of a page-repository entry, or null when its shape is not a plain web selector. */
export function canonEntry(selector) {
  if (typeof selector === 'string') return canonSelector(selector);
  if (!selector || typeof selector !== 'object') return null;
  const keys = Object.keys(selector);
  if (keys.length !== 1) return null;
  const [k] = keys;
  const v = selector[k];
  if (typeof v !== 'string') return null;
  if (k === 'css') return `css=${normCss(v)}`;
  if (k === 'xpath') return `xpath=${v.trim()}`;
  if (k === 'id') return `css=#${v}`;
  if (k === 'testId' || k === 'testid' || k === 'data-testid') return `css=[data-testid='${v}']`;
  if (k === 'text') return `text='${v}'`;
  return `${k}=${v}`;
}

export const stripId = (title) => String(title || '').replace(/^\s*[A-Z][A-Z0-9]*-[A-Za-z0-9][A-Za-z0-9-]*\s*(?:[·:|–—-]\s*)?/, '').replace(/\s*@[\w-]+/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

const expectedText = (v, node, src) => {
  if (!v) return node ? `expr:${src(node)}` : '*';
  if (isStatic(v)) {
    const js = toJs(v);
    if (isRegex(js)) return `/${js.re}/${js.flags}`;
    return JSON.stringify(js);
  }
  return `expr:${node ? src(node) : v.text ?? '?'}`;
};

class Scope {
  constructor(parent = null) { this.vars = new Map(); this.parent = parent; }
  get(name) { for (let s = this; s; s = s.parent) if (s.vars.has(name)) return s.vars.get(name); return undefined; }
  has(name) { for (let s = this; s; s = s.parent) if (s.vars.has(name)) return true; return false; }
  set(name, v) { this.vars.set(name, v); }
  assign(name, v, text) {
    for (let s = this; s; s = s.parent) if (s.vars.has(name)) { s.vars.set(name, v); (s.bound || (s.bound = new Map())).set(name, text ?? ''); return; }
    this.vars.set(name, v);
  }
  /** Record that a name declared here was given this name or property chain (`const res = r2`). */
  bindText(name, text) { (this.bound || (this.bound = new Map())).set(name, text); }
  /**
   * What a name was last given as written: the chain it was declared or assigned as, '' where an assignment gave it
   * something else; undefined where nothing was recorded (a declaration from a call).
   */
  boundTo(name) { for (let s = this; s; s = s.parent) if (s.vars.has(name)) return s.bound ? s.bound.get(name) : undefined; return undefined; }
  /** The caller's text for a parameter (set when a helper is called with an expression), where `name` is that parameter. */
  alias(name) { for (let s = this; s; s = s.parent) if (s.vars.has(name)) return s.aliases ? s.aliases.get(name) : undefined; return undefined; }
  /** The argument a helper's parameter was given at a direct call (its node and the caller's context), if it was. */
  given(name) { for (let s = this; s; s = s.parent) if (s.vars.has(name)) return s.givenArgs ? s.givenArgs.get(name) : undefined; return undefined; }
  aliasNames() {
    if (this.names !== undefined && this.namesAt === (this.aliases ? this.aliases.size : 0)) return this.names;
    const out = this.parent ? [...this.parent.aliasNames()] : [];
    if (this.aliases) out.push(...this.aliases.keys());
    this.namesAt = this.aliases ? this.aliases.size : 0;
    return (this.names = out);
  }
  /**
   * Each parameter name in effect with the caller's text that replaced it, longest text first, as a pattern that finds
   * that text where it stands as a whole: to read an entry back with the helper's own names (`plainOf`).
   */
  aliasPairs() {
    const names = this.aliasNames();
    if (this.pairsOf === names) return this.pairs;
    const pairs = [...new Set(names)].map((n) => [n, this.alias(n)]).filter(([, t]) => t !== undefined)
      .sort((x, y) => y[1].length - x[1].length)
      .map(([n, t]) => [n, new RegExp(`(?<![\\w$.])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`, 'g')]);
    this.pairsOf = names;
    return (this.pairs = pairs);
  }
  /** The element read a variable was declared from (`const v = (await el.textContent()) ?? ''`), where `name` is it. */
  origin(name) { for (let s = this; s; s = s.parent) if (s.vars.has(name)) return s.origins ? s.origins.get(name) : undefined; return undefined; }
}

/** Whether the function assigns to the name in its own body (any form: `=`, a pattern, `for … in`); read once per function. */
const ASSIGNED = new WeakMap();
function reassigns(fnNode, name) {
  if (!ASSIGNED.has(fnNode)) ASSIGNED.set(fnNode, assignedNames({ type: 'File', program: fnNode.body }));
  return ASSIGNED.get(fnNode).has(name);
}

/** The names a function's body declares for itself (variables, catch parameters, loop heads, functions, classes). */
const DECLARED = new WeakMap();
function declaredNames(fnNode) {
  if (DECLARED.has(fnNode)) return DECLARED.get(fnNode);
  const out = new Set();
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n.type === 'VariableDeclarator') patternNames(n.id).forEach((x) => out.add(x));
    if (n.type === 'CatchClause' && n.param) patternNames(n.param).forEach((x) => out.add(x));
    if ((n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration') && n.id) out.add(n.id.name);
    // a nested function's names are its own: no reference to them is read there (variableRefs stops at it)
    if (FUNCTION_NODES.has(n.type) && n !== fnNode) return;
    for (const [k, v] of Object.entries(n)) if (k !== 'loc' && v && typeof v === 'object') walk(v);
  };
  walk(fnNode.body);
  DECLARED.set(fnNode, out);
  return out;
}

/** A plain name or a property chain of names (`res`, `res.body`, `probes.read`, `res?.json`): no call, no computed key. */
function isChain(n) {
  if (n.type === 'Identifier') return true;
  if ((n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression') && !n.computed) return isChain(n.object);
  return false;
}

/**
 * The identifiers of an expression that refer to a variable: not a property name, an object key, a binding (a
 * declared name, a label) or anything inside a nested function (whose own parameters may shadow it). A shorthand
 * property's value comes with `shorthand` set, so it can be written out as `key: value`.
 */
/** The fields of an entry that carry source text, so a parameter written as the caller's text. */
const PLAIN_FIELDS = ['text', 'target', 'expected', 'value'];
/** `{ a: x, b: y }.a` written as `x` (a reading that went through an object the code builds and reads at once). */
function picks(text) {
  const re = /\{ ([^{}]*) \}\.([A-Za-z_$][\w$]*)/;
  for (let n = 0; n < 64; n++) {
    const m = re.exec(text);
    if (!m) return text;
    const pairs = m[1].split(', ').map((p) => /^([\w$]+): (.+)$/.exec(p));
    const hit = pairs.every(Boolean) && pairs.find((p) => p[1] === m[2]);
    if (!hit) return text;
    text = text.slice(0, m.index) + hit[2] + text.slice(m.index + m[0].length);
  }
  return text;
}

/**
 * The actions that change nothing the application keeps (a value read after one of them was read after the same
 * state): a read, a navigation, a pointer or focus move, a wait.
 */
const READS = /^(requestGet|requestHead|navigateTo|refresh|backOrForward|hover|focus|blur|scroll\w*|wait\w*|mouse\.move|screenshot)$/;
/** A call the reader did not follow, by a name that writes (`api.post`, `request.delete`, `client.updateUser`). */
const WRITE_CALL = /^call:(?:[\w$.]*\.)?(post|put|patch|delete|del|create|update|remove|send|submit|save|upload|approve|reject|activate|deactivate|reset|clear|set)(?![a-z])/;

/** Does this entry change the application's state (an action that is not a read, or a call not followed by a name that writes)? */
export function isWrite(e) {
  if (e.type === 'action') return !READS.test(e.kind || '');
  return e.type === 'opaque' && WRITE_CALL.test(e.text);
}
const FUNCTION_NODES = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration', 'ObjectMethod', 'ClassMethod', 'ClassPrivateMethod']);
function variableRefs(node, out = [], parent = null, key = null) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const n of node) variableRefs(n, out, parent, key); return out; }
  if (node.type === 'Identifier') {
    const shorthand = parent && parent.type === 'ObjectProperty' && parent.shorthand && key === 'value';
    out.push(shorthand ? { node, shorthand: true } : { node });
    return out;
  }
  if (parent && FUNCTION_NODES.has(node.type)) return out;
  // a function given whole: its own parameters are bindings, and a name they shadow is theirs inside it
  if (!parent && FUNCTION_NODES.has(node.type)) {
    const own = new Set([...node.params.flatMap((p) => patternNames(p)), ...declaredNames(node), ...(node.id ? [node.id.name] : [])]);
    return variableRefs(node.body, [], node, 'body').filter((r) => !own.has(r.node.name));
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === 'loc' || k === 'start' || k === 'end' || k === 'extra' || k === 'leadingComments' || k === 'trailingComments' || k === 'typeAnnotation' || k === 'returnType' || k === 'typeParameters' || k === 'typeArguments' || k === 'label') continue;
    if ((node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') && k === 'property' && !node.computed) continue;
    if ((node.type === 'ObjectProperty' || node.type === 'ObjectMethod') && k === 'key' && !node.computed) continue;
    if ((node.type === 'VariableDeclarator' && k === 'id') || (node.type === 'CatchClause' && k === 'param') || node.type === 'MetaProperty') continue;
    if (v && typeof v === 'object') variableRefs(v, out, node, k);
  }
  return out;
}

/**
 * Reads assertion records. `read(rel)` returns the text of a project file (posix path from the root) or null;
 * the working tree and a git commit are both read this way.
 */
export class Extractor {
  constructor({ root, read, repository = null }) {
    this.root = root;
    const seen = new Map();
    this.read = (rel) => { if (!seen.has(rel)) seen.set(rel, read(rel) ?? null); return seen.get(rel); };
    this.parser = parserFor(root);
    this.modules = new Map();
    this.results = new WeakMap(); // a call node → the value it gave last (`prov`)
    this.repositoryPath = repository;
    this.helperHomes = new Map();
    this.repo = undefined;
  }

  module(rel) {
    if (this.modules.has(rel)) return this.modules.get(rel);
    const text = this.read(rel);
    if (text === null || text === undefined) { this.modules.set(rel, null); return null; }
    let ast;
    try { ast = parseCode(this.parser, text, rel); } catch (e) { const m = { rel, text, error: e.message }; this.modules.set(rel, m); return m; }
    const mod = { rel, text, ast, scope: new Scope(), exports: new Map(), stars: [], names: testBindings(ast), assigned: assignedNames(ast) };
    this.modules.set(rel, mod);
    this.bindModule(mod);
    return mod;
  }

  resolve(fromRel, spec) {
    if (!spec.startsWith('.')) return null;
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
    const bases = [base, base.replace(/\.(js|mjs|cjs)$/, '')];
    for (const b of bases) for (const ext of EXTENSIONS) {
      const cand = b + ext;
      if (/\.json$/.test(cand)) continue;
      const m = this.modules.has(cand) ? this.modules.get(cand) : (this.read(cand) !== null && this.read(cand) !== undefined ? this.module(cand) : null);
      if (m) return cand;
    }
    return null;
  }

  bindModule(mod) {
    const sc = mod.scope;
    const declare = (d, exported) => {
      if (!d) return;
      if (d.type === 'FunctionDeclaration' && d.id) { sc.set(d.id.name, { t: 'fn', node: d, scope: sc, mod, name: d.id.name }); if (exported) mod.exports.set(d.id.name, d.id.name); }
      else if (d.type === 'ClassDeclaration' && d.id) { sc.set(d.id.name, { t: 'class', node: d, scope: sc, mod, name: d.id.name }); if (exported) mod.exports.set(d.id.name, d.id.name); }
      else if (d.type === 'VariableDeclaration') for (const v of d.declarations) {
        if (v.id.type === 'Identifier') { sc.set(v.id.name, { t: 'lazy', node: v.init, scope: sc, mod, name: v.id.name }); if (exported) mod.exports.set(v.id.name, v.id.name); }
        else if (v.id.type === 'ObjectPattern') for (const p of v.id.properties) if (p.type === 'ObjectProperty' && p.value.type === 'Identifier') {
          sc.set(p.value.name, { t: 'lazy-member', node: v.init, key: propKeyOf(p), scope: sc, mod });
          if (exported) mod.exports.set(p.value.name, p.value.name);
        }
      }
    };
    for (const st of mod.ast.program.body) {
      if (st.type === 'ImportDeclaration') {
        if (st.importKind === 'type') continue;
        const from = this.resolve(mod.rel, st.source.value);
        for (const sp of st.specifiers) {
          const name = sp.type === 'ImportDefaultSpecifier' ? 'default' : sp.type === 'ImportNamespaceSpecifier' ? '*' : (sp.imported.name ?? sp.imported.value);
          sc.set(sp.local.name, { t: 'import', from, pkg: st.source.value, name });
        }
      } else if (st.type === 'ExportNamedDeclaration') {
        if (st.declaration) declare(st.declaration, true);
        else for (const sp of st.specifiers) {
          const exp = sp.exported.name ?? sp.exported.value;
          const local = sp.local.name ?? sp.local.value;
          if (st.source) mod.exports.set(exp, { from: this.resolve(mod.rel, st.source.value), name: local });
          else mod.exports.set(exp, local);
        }
      } else if (st.type === 'ExportAllDeclaration') mod.stars.push(this.resolve(mod.rel, st.source.value));
      else if (st.type === 'ExportDefaultDeclaration') {
        const d = st.declaration;
        if ((d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') && d.id) { declare(d, false); mod.exports.set('default', d.id.name); }
        else { sc.set('%default', isFn(d) ? { t: 'fn', node: d, scope: sc, mod, name: 'default' } : { t: 'lazy', node: d, scope: sc, mod }); mod.exports.set('default', '%default'); }
      } else declare(st, false);
    }
  }

  exportOf(rel, name, seen = new Set()) {
    const mod = rel ? this.module(rel) : null;
    if (!mod || mod.error || seen.has(`${rel}:${name}`)) return undefined;
    seen.add(`${rel}:${name}`);
    if (mod.exports.has(name)) {
      const e = mod.exports.get(name);
      if (typeof e === 'string') return this.force(mod.scope.get(e));
      return this.exportOf(e.from, e.name, seen);
    }
    for (const s of mod.stars) { const v = this.exportOf(s, name, seen); if (v !== undefined) return v; }
    return undefined;
  }

  /** A lazy module binding or an import, resolved to its value. */
  force(v) {
    if (!v) return v;
    if (v.t === 'lazy' || v.t === 'lazy-member') {
      if (v.value === undefined) {
        v.value = U(v.name || '?'); // a cycle reads as unknown
        const cx = this.context(v.mod, v.scope, { record: false });
        let val = v.node ? this.ev(v.node, cx) : L(undefined);
        if (v.t === 'lazy-member') val = val.t === 'obj' ? (val.props.get(v.key) ?? U(v.key)) : U(v.key);
        if (val.t === 'fn' && !val.name) val.name = v.name;
        v.value = val;
      }
      return v.value;
    }
    if (v.t === 'import') {
      if (v.value !== undefined) return v.value;
      let val;
      if (v.pkg === '@playwright/test' || v.pkg === 'playwright/test') {
        val = v.name === 'test' ? { t: 'test', fixtures: new Map(), auto: [] } : v.name === 'expect' ? { t: 'expect' } : v.name === 'mergeTests' ? { t: 'mergeTests' } : U(v.name);
      } else if (/^@civitas-cerebrum\/element-interactions/.test(v.pkg) && v.name === 'baseFixture') val = { t: 'baseFixture' };
      else if (v.from) val = v.name === '*' ? { t: 'ns', rel: v.from } : (this.exportOf(v.from, v.name) ?? U(v.name));
      else val = { t: 'unknown', text: v.name, pkg: v.pkg };
      v.value = val;
      return val;
    }
    return v;
  }

  repository(hint) {
    if (this.repo !== undefined && (!hint || this.repoFrom === hint)) return this.repo;
    const candidates = [hint, this.repositoryPath, ...REPOSITORY_DEFAULTS].filter(Boolean);
    this.repo = null;
    for (const c of candidates) {
      const text = this.read(c.replace(/^\.\//, ''));
      if (!text) continue;
      try {
        const json = JSON.parse(text);
        const map = new Map();
        for (const p of json.pages || []) for (const e of p.elements || []) map.set(`${p.name}.${e.elementName}`, canonEntry(e.selector));
        this.repo = map; this.repoFrom = c;
        break;
      } catch { /* an unreadable repository resolves nothing */ }
    }
    return this.repo;
  }

  context(mod, scope, { record = true, repoPath = null } = {}) {
    return { mod, scope, record, out: [], guards: [], via: [], stack: [], cbs: [], pos: { site: null }, spec: mod.rel, thisVal: undefined, repoPath, modifiers: [] };
  }

  /**
   * The source of an expression, with a helper's parameters written as the caller's arguments: `probe.status` in
   * `expectForbidden(probe)` called as `expectForbidden(res)` reads `res.status`, the same check as one written inline.
   */
  src(cx, node) {
    const text = cx.mod.text.slice(node.start, node.end);
    const names = cx.scope ? cx.scope.aliasNames() : [];
    // most expressions name none of the parameters: no walk
    if (!names.length || !names.some((n) => text.includes(n))) return text.replace(/\s+/g, ' ');
    let out = ''; let at = node.start;
    for (const { node: id, shorthand } of variableRefs(node).sort((x, y) => x.node.start - y.node.start)) {
      const alias = cx.scope.alias(id.name);
      if (alias === undefined || id.start < at) continue;
      out += cx.mod.text.slice(at, id.start) + (shorthand ? `${id.name}: ${alias}` : alias); at = id.end;
    }
    return (out + cx.mod.text.slice(at, node.end)).replace(/\s+/g, ' ');
  }

  // ── recording ──

  push(cx, entry, node) {
    if (!cx.record) return;
    const e = { ...entry, guards: [...new Set([...(entry.guards || []), ...cx.guards, ...(cx.pos.floating && !entry.sync && entry.type !== 'wait' ? ['unawaited'] : [])])], via: [...cx.via], line: cx.pos.site ?? node.loc.start.line, ...(cx.pos.site === null && entry.type === "check" ? { endLine: node.loc.end.line } : {}) };
    // a check can be seeded where its literal is written in this test's own body: directly, or in a callback the test
    // hands to a helper (the candidate's session), never in a helper, a hook or a fixture other tests share
    const own = cx.via.length === 0 || (cx.testSpan && node.start >= cx.testSpan[0] && node.end <= cx.testSpan[1]);
    if (!own || e.guards.length || cx.mod.rel !== cx.spec || !e.bite || e.bite.start === undefined) delete e.bite;
    else e.bite = { ...e.bite, line: node.loc.start.line, endLine: node.loc.end.line };
    delete e.sync;
    // where a parameter was written as the caller's text, the entry as the helper itself writes it: the comparison
    // falls back to it when the caller's text finds no partner (a refactor that names the value as the helper did)
    const pairs = cx.scope ? cx.scope.aliasPairs() : [];
    if (pairs.length) {
      const plain = {}; const of = {};
      for (const f of PLAIN_FIELDS) {
        if (typeof e[f] !== 'string') continue;
        let v = e[f];
        for (const [name, re] of pairs) v = v.replace(re, () => { of[name] = cx.scope.alias(name); return name; });
        if (v !== e[f]) plain[f] = v;
      }
      // and which caller's text each of those names stood for
      if (Object.keys(plain).length) { e.plain = plain; e.aliasOf = of; }
    }
    // the other names in scope that hold the very value a name of the entry holds (`const res = r2`: `res` is `r2`):
    // a reading with a helper's names pairs a check only where the name stands for what the helper was given
    if (e.type === 'check' && cx.scope) {
      const twins = {}; const rebound = {};
      for (const name of new Set(String(e.text).match(/(?<![\w$.])[A-Za-z_$][\w$]*/g) || [])) {
        const to = cx.scope.boundTo(name);
        if (to !== undefined) rebound[name] = to;
        const v = cx.scope.has(name) ? cx.scope.get(name) : undefined;
        if (!v || typeof v !== 'object' || isStatic(v)) continue;
        const same = [];
        for (let s = cx.scope; s; s = s.parent) for (const [k, x] of s.vars) if (x === v && k !== name && !same.includes(k)) same.push(k);
        if (same.length) twins[name] = same;
      }
      if (Object.keys(twins).length) e.twins = twins;
      if (Object.keys(rebound).length) e.rebound = rebound;
    }
    // the writes so far (any action or call the reader did not follow but a read), and the last: what a value read
    // later was read after
    // (as the writes so far, each with how often, in no order: which writes the state a later read saw had been through)
    if (isWrite(e)) {
      const w = e.type === 'opaque' ? e.text : [e.kind, e.target, e.value].filter((x) => x !== null && x !== undefined && x !== '').join(' ');
      const seen = cx.out.writesOf || (cx.out.writesOf = new Map());
      seen.set(w, (seen.get(w) || 0) + 1);
      cx.out.lastWrite = [...seen].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([t, n]) => (n > 1 ? `${t} ×${n}` : t)).join('; ');
    }
    cx.out.push(e);
  }

  guarded(cx, kind, fn) {
    cx.guards.push(kind);
    try { return fn(); } finally {
      cx.guards.pop();
      // a return, break or continue inside the guarded part makes the rest of the function conditional
      if (cx.frame && cx.frame.exit && !cx.frame.tainted) { cx.frame.tainted = true; cx.guards.push('early-exit'); }
    }
  }

  /** A return, break or continue: under a condition, it decides whether what follows it runs. */
  exits(cx) {
    if (!cx.frame) return;
    if (cx.guards.length > cx.frame.base) cx.frame.exit = true;
    else if (!cx.frame.tainted) { cx.frame.tainted = true; cx.guards.push('unreachable'); }
  }

  stepsTarget(cx, elV, pageV, elNode, pageNode) {
    if (elV && pageV && elV.t === 'lit' && pageV.t === 'lit' && typeof elV.v === 'string' && typeof pageV.v === 'string') {
      const ref = `${pageV.v}.${elV.v}`;
      const repo = this.repository(cx.repoPath);
      const sel = repo ? repo.get(ref) : null;
      return { target: sel || `repo=${ref}`, ref };
    }
    return { target: `expr:${elNode ? this.src(cx, elNode) : '?'}${pageNode ? `,${this.src(cx, pageNode)}` : ''}` };
  }

  // ── expressions ──

  ev(node, cx) {
    node = unwrap(node);
    if (!node) return L(undefined);
    switch (node.type) {
      case 'AwaitExpression': { const was = cx.pos.floating; cx.pos.floating = false; try { return this.ev(node.argument, cx); } finally { cx.pos.floating = was; } }
      case 'StringLiteral': case 'NumericLiteral': case 'BooleanLiteral': return L(node.value);
      case 'NullLiteral': return L(null);
      case 'RegExpLiteral': return L({ re: node.pattern, flags: node.flags });
      case 'TemplateLiteral': {
        const parts = node.expressions.map((e) => this.ev(e, cx));
        if (parts.every((p) => p.t === 'lit' && (typeof p.v === 'string' || typeof p.v === 'number'))) return L(node.quasis.map((q, i) => q.value.cooked + (i < parts.length ? parts[i].v : '')).join(''));
        return U(this.src(cx, node));
      }
      case 'Identifier': {
        if (node.name === 'undefined') return L(undefined);
        const v = cx.scope.get(node.name);
        if (v === undefined) return node.name === 'expect' ? { t: 'expect' } : U(node.name);
        return this.force(v);
      }
      case 'ThisExpression': return cx.thisVal ?? U('this');
      case 'ObjectExpression': {
        const props = new Map();
        for (const p of node.properties) {
          if (p.type === 'SpreadElement') { const s = this.ev(p.argument, cx); if (s.t === 'obj') for (const [k, v] of s.props) props.set(k, v); continue; }
          const k = propKeyOf(p);
          if (k === null) continue;
          props.set(k, p.type === 'ObjectMethod' ? { t: 'fn', node: p, scope: cx.scope, mod: cx.mod, name: k, getter: p.kind === 'get' } : this.ev(p.value, cx));
        }
        return { t: 'obj', props };
      }
      case 'ArrayExpression': {
        const items = [];
        const direct = cx.pos.inAll === node; // the list handed straight to an awaited Promise.all
        for (const e of node.elements) {
          if (e && e.type === 'SpreadElement') { const s = this.ev(e.argument, cx); if (s.t === 'arr') items.push(...s.items); else items.push(U('…')); continue; }
          const was = cx.pos.floating;
          if (e && !direct && cx.isAsync !== undefined && isCall(unwrap(e))) cx.pos.floating = true;
          try { items.push(e ? this.ev(e, cx) : L(undefined)); } finally { cx.pos.floating = was; }
        }
        return { t: 'arr', items };
      }
      case 'ArrowFunctionExpression': case 'FunctionExpression': return { t: 'fn', node, scope: cx.scope, mod: cx.mod, thisVal: node.type === 'ArrowFunctionExpression' ? cx.thisVal : undefined, name: node.id ? node.id.name : null };
      case 'ClassExpression': return { t: 'class', node, scope: cx.scope, mod: cx.mod, name: node.id ? node.id.name : null };
      case 'BinaryExpression': {
        const a = this.ev(node.left, cx); const b = this.ev(node.right, cx);
        if (node.operator === '+' && a.t === 'lit' && b.t === 'lit' && ['string', 'number'].includes(typeof a.v) && ['string', 'number'].includes(typeof b.v)) return L(a.v + b.v);
        return U(this.src(cx, node));
      }
      case 'UnaryExpression': {
        const wasF = cx.pos.floating;
        if (node.operator === 'void' && cx.isAsync !== undefined) cx.pos.floating = true; // a discarded promise is never awaited
        let a;
        try { a = this.ev(node.argument, cx); } finally { cx.pos.floating = wasF; }
        if (node.operator === '-' && a.t === 'lit' && typeof a.v === 'number') return L(-a.v);
        if (node.operator === 'void') return L(undefined);
        if (node.operator === '!' && a.t === 'lit' && typeof a.v === 'boolean') return L(!a.v);
        return U(this.src(cx, node));
      }
      case 'LogicalExpression': {
        const a = this.ev(node.left, cx);
        const b = this.guarded(cx, 'branch', () => this.ev(node.right, cx));
        if (node.operator === '??' && a.t === 'lit' && a.v !== null && a.v !== undefined) return a;
        void b;
        return U(this.src(cx, node));
      }
      case 'ConditionalExpression': {
        this.ev(node.test, cx);
        this.guarded(cx, 'branch', () => { this.ev(node.consequent, cx); this.ev(node.alternate, cx); });
        return U(this.src(cx, node));
      }
      case 'AssignmentExpression': {
        const v = this.ev(node.right, cx);
        const left = unwrap(node.left);
        // what the name was last given, as written (`[row, employee] = [served.rows[1], other]`): a reading with a
        // helper's names pairs a check of a reassigned name only where that is what the helper was given
        const right = unwrap(node.right);
        if (left.type === 'Identifier') cx.scope.assign(left.name, cx.mod.assigned.has(left.name) ? U(left.name) : v, node.operator === '=' && isChain(right) ? this.src(cx, right) : '');
        else if (left.type === 'ArrayPattern' || left.type === 'ObjectPattern') {
          const byPlace = left.type === 'ArrayPattern' && right.type === 'ArrayExpression' && node.operator === '=';
          left.elements && byPlace && left.elements.forEach((el, i) => { const r = unwrap(right.elements[i]); if (el && el.type === 'Identifier' && r && r.type !== 'SpreadElement') cx.scope.assign(el.name, U(el.name), isChain(r) ? this.src(cx, r) : ''); });
          for (const name of patternNames(left)) if (!byPlace || !left.elements.some((el) => el && el.type === 'Identifier' && el.name === name)) cx.scope.assign(name, U(name));
        }
        else if (isMember(left)) { const o = this.ev(left.object, cx); const k = propName(left); if (k !== null && o.t === 'inst') o.fields.set(k, v); else if (k !== null && o.t === 'obj') o.props.set(k, v); }
        return v;
      }
      case 'SequenceExpression': { let v = L(undefined); for (const e of node.expressions) v = this.ev(e, cx); return v; }
      case 'MemberExpression': case 'OptionalMemberExpression': return this.member(node, cx);
      case 'CallExpression': case 'OptionalCallExpression': return this.call(node, cx);
      case 'NewExpression': {
        const c = this.ev(node.callee, cx);
        const args = node.arguments.map((a) => this.ev(a, cx));
        if (c.t === 'class') return this.instantiate(c, args, cx, node);
        const made = constructed(c, args);
        if (made) return made;
        if (args.some(carries)) this.push(cx, { type: 'opaque', text: `new ${this.src(cx, node.callee)}` }, node);
        return U(this.src(cx, node));
      }
      case 'SpreadElement': return this.ev(node.argument, cx);
      case 'UpdateExpression': return U(this.src(cx, node));
      default: return U(this.src(cx, node));
    }
  }

  member(node, cx) {
    const o = this.ev(node.object, cx);
    let k = propName(node);
    if (k === null && node.computed) { const kv = this.ev(node.property, cx); if (kv.t === 'lit') k = String(kv.v); }
    if (k === null) return U(this.src(cx, node));
    switch (o.t) {
      case 'obj': { const v = o.props.get(k); if (v && v.t === 'fn' && v.getter) return this.invoke(v, [], cx, null, node, o); return v ?? U(this.src(cx, node)); }
      case 'arr': return k === 'length' ? L(o.items.length) : /^\d+$/.test(k) ? (o.items[Number(k)] ?? L(undefined)) : { t: 'member', obj: o, prop: k };
      case 'ns': return this.exportOf(o.rel, k) ?? U(this.src(cx, node));
      case 'inst': {
        if (o.fields.has(k)) return o.fields.get(k);
        const m = this.method(o.cls, k);
        if (!m) return U(this.src(cx, node));
        if (m.node.kind === 'get') return this.invoke(m, [], cx, null, node, o);
        return { t: 'bound', fn: m, self: o };
      }
      case 'expectation': return ['not', 'resolves', 'rejects'].includes(k) ? { ...o, not: k === 'not' ? !o.not : o.not } : { t: 'member', obj: o, prop: k };
      case 'page': return k === 'keyboard' || k === 'mouse' || k === 'touchscreen' ? { t: 'input', device: k, other: !!o.other } : { t: 'member', obj: o, prop: k };
      // `.not` before a property (`expect(el).not.attributes.toHaveKey('href')`) negates the matcher it leads to
      case 'stepsEl': return k === 'not' ? { ...o, not: !o.not } : ['text', 'count', 'value', 'attributes', 'visible', 'enabled', 'checked'].includes(k) ? { t: 'matcher', target: o.target, ref: o.ref, path: [k], optional: o.optional, not: !!o.not, el: o } : { t: 'member', obj: o, prop: k };
      case 'matcher': return k === 'not' ? { ...o, not: !o.not } : { t: 'member', obj: o, prop: k };
      case 'lit': return typeof o.v === 'string' && k === 'length' ? L(o.v.length) : { t: 'member', obj: o, prop: k };
      case 'read': return k === 'length' && o.family === 'texts' && !o.derived ? { ...o, family: 'count' } : { t: 'member', obj: o, prop: k };
      default: return { t: 'member', obj: o, prop: k };
    }
  }

  method(cls, name) {
    for (let c = cls, n = 0; c && n < 6; n++) {
      for (const m of c.node.body.body) if ((m.type === 'ClassMethod' || m.type === 'ClassPrivateMethod') && m.kind !== 'constructor' && keyOf(m) === name) return { t: 'fn', node: m, scope: c.scope, mod: c.mod, name };
      for (const m of c.node.body.body) if ((m.type === 'ClassProperty' || m.type === 'ClassPrivateProperty') && keyOf(m) === name && isFn(unwrap(m.value))) return null; // an arrow property is a field
      c = this.superOf(c);
    }
    return null;
  }

  superOf(cls) {
    if (!cls.node.superClass) return null;
    const v = this.ev(cls.node.superClass, this.context(cls.mod, cls.scope, { record: false }));
    return v.t === 'class' ? v : null;
  }

  instantiate(cls, args, cx, node) {
    const inst = { t: 'inst', cls, fields: new Map() };
    const chain = [];
    for (let c = cls, n = 0; c && n < 6; n++) { chain.unshift(c); c = this.superOf(c); }
    for (const c of chain) {
      const ctor = c.node.body.body.find((m) => m.type === 'ClassMethod' && m.kind === 'constructor');
      const sub = { ...cx, mod: c.mod, scope: new Scope(c.scope), thisVal: inst };
      // parameter properties (`constructor(private page: Page)`) and the constructor body run before field initialisers that read them
      if (ctor && c === cls) {
        ctor.params.forEach((p, i) => { if (p.type === 'TSParameterProperty') { const id = p.parameter.type === 'AssignmentPattern' ? p.parameter.left : p.parameter; inst.fields.set(id.name, args[i] ?? L(undefined)); } });
      }
      for (const m of c.node.body.body) if ((m.type === 'ClassProperty' || m.type === 'ClassPrivateProperty') && !m.static && m.value && !readsThis(m.value)) inst.fields.set(keyOf(m), this.ev(m.value, sub));
      if (ctor) this.invoke({ t: 'fn', node: ctor, scope: c.scope, mod: c.mod, name: null }, c === cls ? args : [], cx, null, node, inst);
      for (const m of c.node.body.body) if ((m.type === 'ClassProperty' || m.type === 'ClassPrivateProperty') && !m.static && m.value && readsThis(m.value)) inst.fields.set(keyOf(m), this.ev(m.value, sub));
    }
    return inst;
  }

  /** Runs a function value inline. `label` names it on the entries it records (null for transparent calls). */
  invoke(f, args, cx, label, node, self, direct = false) {
    // a function already running is recursion, unless the call hands it a callback not yet running (a helper that wraps
    // a callback, nested: `withAppApi(…, async () => { await withAppApi(…, async () => { … }) })`)
    const again = cx.stack.filter((n) => n === f.node).length;
    // fresh: not running, and not handed to this function already (a recursive helper that passes its callback on is
    // recursion: it stays one level)
    const handed = cx.stack.flatMap((n, i) => (n === f.node ? cx.cbs[i] || [] : []));
    const freshCallback = args.some((v) => v && v.t === 'fn' && !cx.stack.includes(v.node) && !handed.includes(v.node));
    // and at most two re-entries on the whole stack: a helper that wraps its callback anew each time and recurses
    // (through another module or a callback) stays bounded
    const reentries = cx.stack.filter((n, i) => cx.stack.indexOf(n) < i).length;
    if (cx.stack.length >= MAX_DEPTH || (again && (!freshCallback || reentries >= 2))) {
      this.push(cx, { type: 'opaque', text: `call:${label || 'function'} (not followed: too deep or recursive)`, ...(again && cx.stack.length < MAX_DEPTH ? { recursive: true } : {}) }, node);
      return U(label || 'call');
    }
    const scope = new Scope(f.scope);
    const sub = { ...cx, mod: f.mod, scope, thisVal: self ?? f.thisVal, frame: { ret: undefined, base: cx.guards.length }, isAsync: !!f.node.async };
    f.node.params.forEach((p, i) => this.bind(p, args[i], sub, i, args));
    // a helper's parameter given a name or a property chain the reader cannot resolve is written as the caller wrote
    // it. Only at a direct call of a helper: not a callback the reader runs itself (`.then(cb)`, an unrolled `map`), nor
    // one the caller handed in (whose parameters are the helper's own values); not a parameter the helper reassigns;
    // and an expression argument keeps the parameter's name (a refactor extracts it into a variable first)
    const argNodes = node && node.arguments ? node.arguments : [];
    const handedIn = !direct || cx.cbs.flat().includes(f.node);
    const spreadAt = argNodes.findIndex((n) => n && n.type === 'SpreadElement');
    if (!handedIn) f.node.params.forEach((p, i) => {
      const v = args[i]; const an = unwrap(argNodes[i]);
      // after a spread the arguments no longer line up with the parameters
      if (spreadAt >= 0 && spreadAt <= i) return;
      // what the caller handed in, for the reading of the helper's checks as their values were made (`prov`)
      if (p.type === 'Identifier' && an && !(v && ['page', 'steps'].includes(v.t)) && !reassigns(f.node, p.name)) (scope.givenArgs || (scope.givenArgs = new Map())).set(p.name, { node: an, cx: { ...cx, record: false } });
      if (p.type !== 'Identifier' || !an || !isChain(an) || !v || isStatic(v) || ['fn', 'loc', 'page', 'steps', 'stepsEl', 'inst', 'cls'].includes(v.t) || reassigns(f.node, p.name)) return;
      const text = this.src(cx, an);
      if (text !== p.name) (scope.aliases || (scope.aliases = new Map())).set(p.name, text);
    });
    cx.stack.push(f.node); cx.cbs.push((args || []).filter((v) => v && v.t === 'fn').map((v) => v.node));
    if (label) { cx.via.push(label); if (cx.record) this.helperHomes.set(label, f.mod.rel); }
    const sited = cx.pos.site === null && label !== null && node && cx.mod.rel === cx.spec ? node.loc.start.line : null;
    if (sited !== null) cx.pos.site = sited;
    try {
      if (f.node.body.type === 'BlockStatement') this.block(f.node.body.body, sub);
      else sub.frame.ret = this.ev(f.node.body, sub);
    } finally {
      cx.stack.pop(); cx.cbs.pop();
      cx.guards.length = sub.frame.base; // an early exit's guard ends with the function
      if (label) cx.via.pop();
      if (sited !== null) cx.pos.site = null;
    }
    return sub.frame.ret ?? L(undefined);
  }

  bind(p, v, cx, i = 0, all = []) {
    if (!p) return;
    if (p.type === 'TSParameterProperty') p = p.parameter;
    if (p.type === 'AssignmentPattern') { this.bind(p.left, v === undefined || (v.t === 'lit' && v.v === undefined) ? this.ev(p.right, cx) : v, cx); return; }
    if (p.type === 'RestElement') { if (p.argument.type === 'Identifier') cx.scope.set(p.argument.name, { t: 'arr', items: all.slice(i) }); return; }
    if (p.type === 'Identifier') { cx.scope.set(p.name, v ?? U(p.name)); return; }
    if (p.type === 'ObjectPattern') {
      for (const pr of p.properties) {
        if (pr.type === 'RestElement') { if (pr.argument.type === 'Identifier') cx.scope.set(pr.argument.name, U(pr.argument.name)); continue; }
        const k = propKeyOf(pr);
        let pv;
        if (v && v.t === 'obj') pv = v.props.get(k);
        else if (v && v.t === 'inst') pv = v.fields.get(k);
        else if (v && v.t === 'bag') pv = v.get(k);
        this.bind(pr.value, pv, { ...cx, scope: cx.scope }, 0, []);
        if (pv === undefined && pr.value.type === 'Identifier' && !(pr.value.type === 'AssignmentPattern')) cx.scope.set(pr.value.name, U(pr.value.name));
      }
      return;
    }
    if (p.type === 'ArrayPattern') p.elements.forEach((e, j) => e && this.bind(e, v && v.t === 'arr' ? v.items[j] : undefined, cx));
  }

  block(stmts, cx) { for (const st of stmts) this.exec(st, cx); }

  exec(st, cx) {
    if (!st) return;
    switch (st.type) {
      case 'VariableDeclaration':
        for (const d of st.declarations) {
          // a call whose promise is kept in a variable is not awaited here
          const floating = cx.isAsync && d.init && isCall(unwrap(d.init)) && !cx.pos.floating;
          if (floating) cx.pos.floating = true;
          let v;
          try { v = d.init ? this.ev(d.init, cx) : L(undefined); } finally { if (floating) cx.pos.floating = false; }
          this.bind(d.id, v, cx);
          // the name or property chain each name was declared as (`let [row, employee] = [served.rows[0], passed]`)
          const init = unwrap(d.init);
          if (init && d.id.type === 'Identifier' && isChain(init)) cx.scope.bindText(d.id.name, this.src(cx, init));
          if (init && d.id.type === 'ArrayPattern' && init.type === 'ArrayExpression') d.id.elements.forEach((el, i) => { const r = unwrap(init.elements[i]); if (el && el.type === 'Identifier' && r && isChain(r)) cx.scope.bindText(el.name, this.src(cx, r)); });
          // (`const { lastName } = profile`: `lastName` is `profile.lastName`)
          if (init && d.id.type === 'ObjectPattern' && isChain(init)) for (const pr of d.id.properties) if (pr.type === 'ObjectProperty' && !pr.computed && pr.value.type === 'Identifier') cx.scope.bindText(pr.value.name, `${this.src(cx, init)}.${propKeyOf(pr)}`);
          // a variable declared from an element read remembers it (and when it was read): a check against it is circular
          if (st.kind === 'const' && d.id.type === 'Identifier' && d.init) {
            const o = this.readOrigin(cx, d.init);
            if (o) (cx.scope.origins || (cx.scope.origins = new Map())).set(d.id.name, { read: o.read, at: o.at ?? cx.out.length });
          }
          // a variable that is assigned again anywhere in the file has no value the reader can rely on
          if (st.kind !== 'const') for (const name of patternNames(d.id)) if (cx.mod.assigned.has(name)) cx.scope.set(name, U(name));
        }
        return;
      case 'ExpressionStatement': {
        const floating = cx.isAsync && isCall(unwrap(st.expression)) && !cx.pos.floating;
        if (floating) cx.pos.floating = true;
        try { this.ev(st.expression, cx); } finally { if (floating) cx.pos.floating = false; }
        return;
      }
      case 'ReturnStatement': { const v = st.argument ? this.ev(st.argument, cx) : L(undefined); if (cx.frame && cx.frame.ret === undefined) cx.frame.ret = v; this.exits(cx); return; }
      case 'BreakStatement': case 'ContinueStatement': this.exits(cx); return;
      case 'IfStatement': this.ev(st.test, cx); this.guarded(cx, 'branch', () => { this.exec(st.consequent, cx); this.exec(st.alternate, cx); }); return;
      case 'SwitchStatement': this.ev(st.discriminant, cx); this.guarded(cx, 'branch', () => { for (const c of st.cases) this.block(c.consequent, cx); }); return;
      case 'TryStatement':
        if (st.handler) { this.guarded(cx, 'try', () => this.exec(st.block, cx)); this.guarded(cx, 'catch', () => this.exec(st.handler.body, cx)); }
        else if (st.finalizer && hasExit(st.finalizer)) this.guarded(cx, 'try', () => this.exec(st.block, cx)); // a return in finally discards the failure
        else this.exec(st.block, cx);
        this.exec(st.finalizer, cx);
        return;
      case 'ForOfStatement': {
        const it = this.ev(st.right, cx);
        const decl = st.left.type === 'VariableDeclaration' ? st.left.declarations[0].id : st.left;
        if (it.t === 'arr' && it.items.length <= MAX_UNROLL && it.items.every((x) => x.t !== 'unknown')) {
          for (const item of it.items) { const sub = { ...cx, scope: new Scope(cx.scope) }; this.bind(decl, item, sub); this.exec(st.body, sub); }
        } else this.guarded(cx, 'loop', () => { const sub = { ...cx, scope: new Scope(cx.scope) }; this.bind(decl, it.t === 'loc' ? it : undefined, sub); this.exec(st.body, sub); }); // each element of a locator list is that locator
        return;
      }
      case 'ForStatement': case 'WhileStatement': case 'DoWhileStatement': case 'ForInStatement':
        this.guarded(cx, 'loop', () => {
          const sub = { ...cx, scope: new Scope(cx.scope) };
          if (st.init) (st.init.type === 'VariableDeclaration' ? this.exec(st.init, sub) : this.ev(st.init, sub));
          if (st.test) this.ev(st.test, sub);
          this.exec(st.body, sub);
        });
        return;
      case 'BlockStatement': this.block(st.body, { ...cx, scope: new Scope(cx.scope) }); return;
      case 'FunctionDeclaration': if (st.id) cx.scope.set(st.id.name, { t: 'fn', node: st, scope: cx.scope, mod: cx.mod, name: st.id.name }); return;
      case 'ClassDeclaration': if (st.id) cx.scope.set(st.id.name, { t: 'class', node: st, scope: cx.scope, mod: cx.mod, name: st.id.name }); return;
      case 'ThrowStatement': this.ev(st.argument, cx); return;
      case 'LabeledStatement': this.exec(st.body, cx); return;
      default:
    }
  }

  // ── calls ──

  /** A call's value, which remembers the call that made it (see `prov`). */
  call(node, cx) {
    const v = this.callValue(node, cx);
    if (v && typeof v === 'object' && v.t !== 'fn' && v.t !== 'class' && !isStatic(v) && !(v.t === 'member' && this.madeOf(v.obj))) {
      // the call that made it: a helper function that returns what a call inside it made passes that one on, but a
      // method call is the value of its receiver's (`api.get(path)` is the answer of that api's session, whatever its
      // client calls inside)
      const callee = unwrap(node.callee);
      const method = isMember(callee) && !['then', 'catch', 'finally'].includes(propName(callee));
      if (!v.made || method) {
        // the values the test's own calls made, in the order made, by the call as written: two calls written alike
        // (`tdms.employee()` twice) made two values, told apart by their order (`origin`)
        // (only the test's own calls: a helper's are its own, and numbering them would cost a reading of each)
        const made = cx.out && cx.via.length === 0 && cx.mod.rel === cx.spec ? cx.out.madeBy || (cx.out.madeBy = new Map()) : null;
        const key = this.src(cx, node);
        const group = made ? made.get(key) || made.set(key, []).get(key) : null;
        if (group) group.push(v);
        v.made = { node, cx: { ...cx, record: false }, at: cx.out ? cx.out.lastWrite || '' : '', group, seq: (this.madeSeq = (this.madeSeq || 0) + 1) };
        delete v.origin;
      }
      this.results.set(node, v);
    }
    return v;
  }

  /**
   * An expression as its values were made: a name or a property chain whose value a call made is written as that call
   * (`probe` given `await api.get(HIRES_PATH)`, and `reads.list` of a helper that returned `{ list }`, are both
   * `api.get("/api/hires")`), a constant as its value; the rest as written. The comparison falls back to it for a
   * check whose subject a refactor reaches another way: the same value checked the same way is the same check.
   */
  prov(cx, node, depth = 0) {
    node = unwrap(node);
    if (!node) return '?';
    if (depth > 24) return this.src(cx, node);
    if (node.type === 'AwaitExpression') return this.prov(cx, node.argument, depth + 1);
    if (node.type === 'Identifier' || (isMember(node) && (!node.computed || unwrap(node.property).type !== 'PrivateName'))) {
      let v = null;
      try { v = this.ev(node, { ...cx, record: false }); } catch { v = null; }
      if (v && isStatic(v)) return JSON.stringify(toJs(v));
      // the page and the steps object are the test's own, however the test reaches them (`steps`, `view.steps`)
      if (v && (v.t === 'page' || v.t === 'steps')) return v.t;
      const o = v && this.made(v, depth + 1);
      if (o) return o;
      if (node.type === 'Identifier') {
        const g = cx.scope && cx.scope.given(node.name);
        return g ? this.prov(g.cx, g.node, depth + 1) : node.name;
      }
      // `a?.b` reads the same value as `a.b` where both are read
      const k = node.computed ? `[${this.prov(cx, node.property, depth + 1)}]` : `.${propName(node) ?? '?'}`;
      return `${this.prov(cx, node.object, depth + 1)}${k}`;
    }
    if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
      // a call written in place is its value as well: what made that value, as for a name that holds it
      const v = this.results.get(node);
      if (v && v.made && v.made.node !== node) return this.origin(v, depth + 1);
      return `${this.prov(cx, node.callee, depth + 1)}(${node.arguments.map((a) => this.prov(cx, a, depth + 1)).join(', ')})`;
    }
    const p = (n) => this.prov(cx, n, depth + 1);
    // a literal as its value: `'/r'` and a parameter given "/r" are the same
    if (['StringLiteral', 'NumericLiteral', 'BooleanLiteral'].includes(node.type)) return JSON.stringify(node.value);
    if (node.type === 'NullLiteral') return 'null';
    if (node.type === 'LogicalExpression' || node.type === 'BinaryExpression') return `${p(node.left)} ${node.operator} ${p(node.right)}`;
    if (node.type === 'UnaryExpression') return `${node.operator}${/^[a-z]/.test(node.operator) ? ' ' : ''}${p(node.argument)}`;
    if (node.type === 'ConditionalExpression') return `${p(node.test)} ? ${p(node.consequent)} : ${p(node.alternate)}`;
    if (node.type === 'TemplateLiteral') return `\`${node.quasis.map((q, i) => q.value.raw + (i < node.expressions.length ? `\${${p(node.expressions[i])}}` : '')).join('')}\``;
    if (node.type === 'ArrayExpression') return `[${node.elements.map((e) => (e ? (e.type === 'SpreadElement' ? `...${p(e.argument)}` : p(e)) : '')).join(', ')}]`;
    if (node.type === 'ObjectExpression' && node.properties.every((x) => x.type === 'SpreadElement' || (x.type === 'ObjectProperty' && !x.computed))) {
      return `{ ${node.properties.map((x) => (x.type === 'SpreadElement' ? `...${p(x.argument)}` : `${propKeyOf(x)}: ${p(x.value)}`)).join(', ')} }`;
    }
    if (node.type === 'NewExpression') return `new ${this.prov(cx, node.callee, depth + 1)}(${node.arguments.map((a) => this.prov(cx, a, depth + 1)).join(', ')})`;
    return this.src(cx, node);
  }

  /** When the call behind a value made it: the last write before that call ('' before any, or for a value no call made). */
  stamp(v) {
    for (let n = 0; v && n < 32; n++, v = v.t === 'member' ? v.obj : null) if (v.made) return v.made.at;
    return '';
  }

  /** Does a call's value stand behind this value (it, or the value it is a property of)? */
  madeOf(v) { for (let n = 0; v && n < 32; n++, v = v.t === 'member' ? v.obj : null) if (v.made) return true; return false; }

  /** A value as the call that made it and the properties read from it (`probe.json.data`), or null. */
  made(v, depth) {
    if (v.made) return this.origin(v, depth);
    if (v.t === 'member') { const base = this.made(v.obj, depth); return base === null ? null : `${base}.${v.prop}`; }
    return null;
  }

  /** The call that made a value, as `prov` writes it (once per value; a value whose making names itself is written as its source). */
  origin(v, depth) {
    const base = this.baseOrigin(v, depth);
    // the n-th value of the test made by a call that reads alike (`tdms.employee()` twice: `#2` for the second)
    const group = v.made.group;
    if (!group || group.length < 2) return base;
    const alike = group.filter((u) => u.made && u.made.group === group && u.made.seq <= v.made.seq && this.baseOrigin(u, depth) === base);
    return alike.length > 1 ? `${base}#${alike.length}` : base;
  }

  /** The call that made a value, as `prov` writes it (once per value; a value whose making names itself is written as its source). */
  baseOrigin(v, depth) {
    if (v.origin === undefined) { v.origin = null; v.origin = this.prov(v.made.cx, v.made.node, depth); }
    return v.origin ?? this.src(v.made.cx, v.made.node);
  }


  callValue(node, cx) {
    const callee = unwrap(node.callee);
    const args = () => node.arguments.map((a) => this.ev(a, cx));
    if (isMember(callee)) {
      const p = propName(callee);
      // a swallowed rejection: everything the chain did is conditional
      if (p === 'catch') { this.guarded(cx, 'catch', () => this.ev(callee.object, cx)); return U(this.src(cx, node)); }
      if (p === 'then' || p === 'finally') {
        const v = p === 'then' && node.arguments.length > 1 ? this.guarded(cx, 'catch', () => this.ev(callee.object, cx)) : this.ev(callee.object, cx);
        const a = args();
        if (a[0] && a[0].t === 'fn') this.invoke(a[0], [v], cx, null, node);
        if (a[1] && a[1].t === 'fn') this.guarded(cx, 'catch', () => this.invoke(a[1], [], cx, null, node));
        return U(this.src(cx, node));
      }
    }
    const calleeText = isMember(callee) ? this.src(cx, callee) : '';
    if (calleeText === 'Promise.all' && node.arguments[0] && unwrap(node.arguments[0]).type === 'ArrayExpression' && !cx.pos.floating) { cx.pos.inAll = unwrap(node.arguments[0]); try { args(); } finally { cx.pos.inAll = null; } return U(calleeText); }
    if (/^Promise\.(allSettled|race|any)$/.test(calleeText)) { this.guarded(cx, calleeText === 'Promise.allSettled' ? 'settled' : 'race', () => args()); return U(calleeText); }
    const f = this.ev(callee, cx);
    switch (f.t) {
      case 'fn': return this.invoke(f, args(), cx, labelOf(f, callee), node, undefined, true);
      case 'bound': return this.invoke(f.fn, args(), cx, `${f.self.owner || f.self.cls.name || 'object'}.${f.fn.name}`, node, f.self, true);
      case 'expect': { const a = args(); return { t: 'expectation', subject: a[0] ?? U('?'), node: node.arguments[0], not: false, soft: false, message: node.arguments[1] }; }
      case 'baseFixture': { const a = args(); return { t: 'test', fixtures: new Map(), auto: [], repoPath: a[1] && a[1].t === 'lit' && typeof a[1].v === 'string' ? a[1].v : null }; }
      case 'mergeTests': { const out = { t: 'test', fixtures: new Map(), auto: [], repoPath: null }; for (const a of args()) if (a.t === 'test') { for (const [k, v] of a.fixtures) out.fixtures.set(k, v); out.auto.push(...a.auto); out.repoPath ??= a.repoPath; } return out; }
      case 'use': { const a = args(); if (cx.useState) { cx.useState.value = a[0]; cx.useState.used = true; cx.useState.switch(); } return L(undefined); }
      case 'test': return L(undefined);
      case 'member': return this.memberCall(f, node, cx, args);
      default: {
        const a = args();
        const text = this.src(cx, callee);
        if (/^Promise\.(all|race|any)$/.test(text)) return U(text);
        if (text === 'Promise.allSettled') { /* evaluated above without a guard; the swallowed form is the lint's */ return U(text); }
        for (const v of a) if (v.t === 'fn' && a.some(carries)) this.guarded(cx, 'callback', () => this.invoke(v, [], cx, null, node));
        if (a.some(carries) || (f.t === 'unknown' && /^(expect|assert|verify|check|should)/i.test(text))) this.push(cx, { type: 'opaque', text: `call:${text}` }, node);
        return U(this.src(cx, node));
      }
    }
  }

  memberCall(f, node, cx, argsOf) {
    const o = f.obj; const p = f.prop;
    const text = () => this.src(cx, unwrap(node.callee));
    switch (o.t) {
      case 'expect': {
        const a = argsOf();
        if (p === 'soft') return { t: 'expectation', subject: a[0] ?? U('?'), node: node.arguments[0], not: false, soft: true };
        if (p === 'poll') { const v = a[0] && a[0].t === 'fn' ? this.invoke(a[0], [], cx, null, node) : (a[0] ?? U('?')); return { t: 'expectation', subject: v, node: node.arguments[0], not: false, soft: false, poll: true }; }
        return U(text());
      }
      case 'expectation': return this.expectCall(o, p, node, cx, argsOf());
      case 'page': return this.pageCall(p, node, cx, argsOf(), o);
      case 'loc': return this.locCall(o, p, node, cx, argsOf());
      case 'input': { const a = argsOf(); this.push(cx, { type: 'action', kind: p === 'press' || p === 'type' ? (p === 'press' ? 'pressKey' : 'typeSequentially') : `${o.device}.${p}`, target: o.other ? `${OTHER_SESSION}page` : null, value: valueText(a[0]) }, node); return L(undefined); }
      case 'steps': return this.stepsCall(p, node, cx, argsOf(), o);
      case 'stepsEl': return this.stepsElCall(o, p, node, cx, argsOf());
      case 'matcher': return this.matcherCall(o, p, node, cx, argsOf());
      case 'test': return this.testCall(o, p, node, cx, argsOf);
      case 'arr': {
        const a = argsOf();
        if (['forEach', 'map', 'flatMap', 'filter', 'some', 'every', 'find'].includes(p) && a[0] && a[0].t === 'fn') {
          // forEach awaits nothing: what an async callback does there is never waited for
          if (p === 'forEach' && a[0].node && a[0].node.async) { const known = o.items.length <= MAX_UNROLL && o.items.every((x) => x.t !== 'unknown'); this.guarded(cx, 'unawaited', () => { if (known) o.items.forEach((it, i) => this.invoke(a[0], [it, L(i)], cx, null, node)); else this.invoke(a[0], [], cx, null, node); }); return U(text()); }
          if (o.items.length <= MAX_UNROLL && o.items.every((x) => x.t !== 'unknown')) { const out = o.items.map((it, i) => this.invoke(a[0], [it, L(i)], cx, null, node)); return p === 'map' ? { t: 'arr', items: out } : U(text()); }
          this.guarded(cx, 'loop', () => this.invoke(a[0], [], cx, null, node));
        }
        if (p === 'join' && isStatic(o)) return L(toJs(o).join(a[0] && a[0].t === 'lit' ? a[0].v : ','));
        if (p === 'includes' || p === 'indexOf') return U(text());
        return U(text());
      }
      case 'read': { argsOf(); return p === 'toString' ? o : { ...o, derived: `${o.derived || ''}.${p}(…)` }; }
      case 'lit': {
        const a = argsOf();
        if (typeof o.v === 'string' && a.every((x) => x.t === 'lit')) {
          try { const r = String.prototype[p] && ['trim', 'toLowerCase', 'toUpperCase', 'replace', 'slice', 'concat', 'padStart', 'padEnd'].includes(p) ? o.v[p](...a.map((x) => x.v)) : undefined; if (r !== undefined) return L(r); } catch { /* not static */ }
        }
        return U(text());
      }
      default: {
        const a = argsOf();
        if (['skip', 'fixme', 'fail'].includes(p) && /(testInfo|info\(\)|^step|\.step)$/i.test(this.src(cx, unwrap(unwrap(node.callee).object)))) {
          if (cx.record) cx.modifiers.push({ kind: p, conditional: node.arguments.length > 0 || cx.guards.length > 0, text: this.src(cx, node), line: node.loc.start.line });
          return L(undefined);
        }
        if (o.t === 'unknown' && /^Promise$/.test(o.text || '')) return U(text());
        if (['forEach', 'map'].includes(p) && a[0] && a[0].t === 'fn') { this.guarded(cx, 'loop', () => this.invoke(a[0], [], cx, null, node)); return U(text()); }
        for (const v of a) if (v.t === 'fn' && (carries(o) || a.some(carries))) this.guarded(cx, 'callback', () => this.invoke(v, [], cx, null, node));
        if (carries(o) || a.some(carries)) this.push(cx, { type: 'opaque', text: `call:${text()}` }, node);
        // a browser context of its own, and its page: what is done on that page is the other session's
        if (o.t === 'fixture' && o.name === 'browser' && p === 'newContext') return { t: 'context' };
        if ((o.t === 'fixture' && ['browser', 'context'].includes(o.name) && p === 'newPage') || (o.t === 'context' && p === 'newPage')) return { t: 'page', other: true };
        return U(this.src(cx, node));
      }
    }
  }

  testCall(o, p, node, cx, argsOf) {
    if (p === 'extend') {
      const a = argsOf();
      const out = { t: 'test', fixtures: new Map(o.fixtures), auto: [...o.auto], repoPath: o.repoPath ?? null };
      if (a[0] && a[0].t === 'obj') for (const [k, v] of a[0].props) {
        if (v.t === 'fn') out.fixtures.set(k, v);
        else if (v.t === 'arr' && v.items[0] && v.items[0].t === 'fn') { out.fixtures.set(k, v.items[0]); const opt = v.items[1]; if (opt && opt.t === 'obj' && opt.props.get('auto') && opt.props.get('auto').v === true) out.auto.push(k); }
      }
      return out;
    }
    if (p === 'step') { const a = argsOf(); const fn = a.find((x) => x.t === 'fn'); return fn ? this.invoke(fn, [], cx, null, node) : L(undefined); }
    if (['skip', 'fixme', 'fail', 'slow'].includes(p)) {
      argsOf();
      if (cx.record && p !== 'slow') cx.modifiers.push({ kind: p, conditional: node.arguments.length > 0 && !(node.arguments.length === 1 && isFn(unwrap(node.arguments[0]))) || cx.guards.length > 0, text: this.src(cx, node), line: node.loc.start.line });
      return L(undefined);
    }
    argsOf();
    return U(this.src(cx, node));
  }

  locator(base, ctor, node, cx, a) {
    const arg = a[0];
    const s = (v, n) => (v && v.t === 'lit' && typeof v.v === 'string' ? v.v : null);
    let sel;
    const str = s(arg);
    if (ctor === 'locator' || ctor === 'frameLocator' || ctor === '$' || ctor === '$$') sel = str !== null ? canonSelector(str) : `expr:${node.arguments[0] ? this.src(cx, node.arguments[0]) : '?'}`;
    else if (ctor === 'getByTestId') sel = str !== null ? `css=[data-testid='${str}']` : `expr:${this.src(cx, node)}`;
    else if (ctor === 'getByRole') {
      const name = a[1] && a[1].t === 'obj' ? a[1].props.get('name') : null;
      sel = str !== null ? `role=${str}${name ? `[name=${expectedText(name, null, () => '')}]` : ''}` : `expr:${this.src(cx, node)}`;
    } else sel = `${ctor.replace(/^getBy/, '').toLowerCase()}=${arg ? expectedText(arg, node.arguments[0], (n) => this.src(cx, n)) : '?'}`;
    return { t: 'loc', sel: base ? `${base.sel} >> ${sel}` : sel };
  }

  pageCall(p, node, cx, a, pg = {}) {
    const on = pg.other ? OTHER_SESSION : '';
    const at = (sel) => ({ t: 'loc', sel: `${on}${sel}` });
    const self = pg.other ? `${on}page` : null;
    if (LOCATOR_CTORS.has(p)) return at(this.locator(null, p, node, cx, a).sel);
    const lit = (i) => (a[i] && a[i].t === 'lit' ? a[i].v : undefined);
    if (p === 'goto') { this.push(cx, { type: 'action', kind: 'navigateTo', target: self, value: valueText(a[0], node.arguments[0], (n) => this.src(cx, n)) }, node); return L(undefined); }
    if (p === 'reload') { this.push(cx, { type: 'action', kind: 'refresh', target: self, value: null }, node); return L(undefined); }
    if (p === 'goBack' || p === 'goForward') { this.push(cx, { type: 'action', kind: 'backOrForward', target: self, value: JSON.stringify(p === 'goBack' ? 'back' : 'forward') }, node); return L(undefined); }
    if (p === 'waitForTimeout') { this.push(cx, { type: 'wait', fixed: true, text: `fixed wait ${lit(0) ?? '?'} ms` }, node); return L(undefined); }
    if (/^waitFor/.test(p)) { this.push(cx, { type: 'wait', fixed: false, text: `${p} ${typeof lit(0) === 'string' ? (p === 'waitForSelector' ? canonSelector(lit(0)) : lit(0)) : ''}`.trim() }, node); return p === 'waitForSelector' && typeof lit(0) === 'string' ? at(canonSelector(lit(0))) : U(p); }
    if (p === 'url') return { t: 'read', family: 'url', target: `${on}page` };
    if (p === 'title') return { t: 'read', family: 'title', target: `${on}page` };
    if (p === 'content') return { t: 'read', family: 'pagetext', target: `${on}page` };
    if ((ACTION_KIND[p] || LOCATOR_READS[p]) && typeof lit(0) === 'string') return this.locCall(at(canonSelector(lit(0))), p, node, cx, a.slice(1), 1);
    if (p === 'screenshot' || p === 'setViewportSize' || p === 'bringToFront' || p === 'close' || p === 'pause') return U(p);
    for (const v of a) if (v.t === 'fn' && p !== 'evaluate' && p !== 'evaluateHandle' && p !== 'addInitScript') this.guarded(cx, 'callback', () => this.invoke(v, [], cx, null, node));
    this.push(cx, { type: 'opaque', text: `${on}page.${p}` }, node);
    return U(`page.${p}`);
  }

  locCall(o, p, node, cx, a, shift = 0) {
    if (LOCATOR_CTORS.has(p)) return this.locator(o, p, node, cx, a);
    if (LOCATOR_PICKS.has(p)) {
      if (p === 'last') return { t: 'loc', sel: `${o.sel}[last]` };
      if (p === 'nth') return a[0] && a[0].t === 'lit' && a[0].v === 0 ? o : { t: 'loc', sel: `${o.sel}[nth=${a[0] && a[0].t === 'lit' ? a[0].v : '?'}]` };
      if (p === 'or' || p === 'and') return { t: 'loc', sel: `${o.sel}[${p}=${a[0] && a[0].t === 'loc' ? a[0].sel : '?'}]` };
      return o;
    }
    if (p === 'filter') { const h = a[0] && a[0].t === 'obj' ? (a[0].props.get('hasText') || a[0].props.get('has')) : null; return { t: 'loc', sel: `${o.sel}[filter=${h ? expectedText(h, null, () => '') : this.src(cx, node.arguments[0] || node)}]` }; }
    if (ACTION_KIND[p]) {
      const valued = ['fill', 'type', 'pressSequentially', 'press', 'selectOption', 'setInputFiles', 'dispatchEvent'].includes(p);
      const value = p === 'dragTo' ? (a[0] && a[0].t === 'loc' ? a[0].sel : 'expr:?') : valued ? valueText(a[0], node.arguments[shift], (n) => this.src(cx, n)) : null;
      const kind = p === 'setChecked' && a[0] && a[0].t === 'lit' && a[0].v === false ? 'uncheck' : ACTION_KIND[p];
      this.push(cx, { type: 'action', kind, target: o.sel, value }, node);
      return L(undefined);
    }
    if (LOCATOR_READS[p]) {
      const fam = LOCATOR_READS[p];
      return { t: 'read', family: fam === 'attribute' ? `attribute:${a[0] && a[0].t === 'lit' ? a[0].v : '?'}` : fam, target: o.sel };
    }
    if (p === 'waitFor') { this.push(cx, { type: 'wait', fixed: false, text: `waitFor ${o.sel}` }, node); return L(undefined); }
    if (p === 'screenshot' || p === 'boundingBox' || p === 'highlight') return U(p);
    this.push(cx, { type: 'opaque', text: `locator.${p} ${o.sel}` }, node);
    return U(`locator.${p}`);
  }

  // A check record. `m` describes the literal the bite check may change.
  check(cx, node, c, m) {
    // a check written with `.not` passes because its subject lacks what the matcher looks for: a wrong expected
    // value leaves it passing, so its seed is the check without the `.not` (the subject has what was forbidden)
    const neg = cx.pos.negation;
    let noSeed;
    if (neg) { if (neg.bite) m = neg.bite; else { m = null; noSeed = neg.reason; } }
    // a circular oracle (the expected value read from the very element the check reads) passes whatever that element
    // shows: no seed proves anything of it
    // (the same element and the same property, with no action between the read and the check: a value read before an
    // action and checked after it is a real oracle of what the action left unchanged)
    if (m && m.readFrom && this.circular(cx, c, m)) { m = null; noSeed = CIRCULAR; }
    const text = `${c.family}${c.negated ? '!' : ''}${c.strength >= 3 ? '==' : c.strength === 2 ? '~' : '?'} ${c.target} ${c.expected}`.trim();
    const canonValue = c.canon ? `${c.family}${c.negated ? '!' : ''}${c.strength >= 3 ? '==' : c.strength === 2 ? '~' : '?'} ${c.canon.target} ${c.canon.expected}`.trim() : text;
    const canonText = c.canon && c.canon.at ? `${canonValue} @after ${c.canon.at}` : canonValue;
    this.push(cx, { type: 'check', ...(cx.pos.syncExpect ? { sync: true } : {}), family: c.family, target: c.target, expected: c.expected, strength: c.strength, negated: !!c.negated, text, ...(c.ref ? { ref: c.ref } : {}), ...(c.guards ? { guards: c.guards } : {}), ...(m ? { bite: m } : noSeed ? { noSeed } : {}), ...(canonText !== text ? { canon: { text: canonText, target: c.canon.target, expected: c.canon.expected } } : {}) }, node);
  }

  /**
   * The seed of a check written with `.not`: the `.not` dropped from the matcher's chain, so the check asserts
   * what it forbids and fails wherever the written check passes. Null with a reason when the `.not` is not
   * written in the call (an expectation kept in a variable) or is written more than once.
   */
  unNegate(cx, node) {
    const text = cx.mod.text;
    const callee = unwrap(node.callee);
    const nots = [];
    for (let cur = isMember(callee) ? unwrap(callee.object) : null; cur && isMember(cur); cur = unwrap(cur.object)) if (propName(cur) === 'not') nots.push(cur);
    if (nots.length !== 1) return { bite: null, reason: nots.length ? 'the check is negated more than once' : 'the `.not` is not written in the check call, so no seed can drop it' };
    const n = nots[0];
    // from the `.` before `not` (a parenthesised subject ends after the node Babel reports)
    let start = n.property.start;
    while (start > n.object.end && text[start - 1] !== '.') start--;
    return { bite: { start: start - 1, end: n.end, text: '', what: '`.not` dropped: the check asserts what it forbids' } };
  }

  /**
   * A Step written with `negated` set (or set to a value the reader cannot resolve): Steps retry, so it is not seeded
   * (see WAITS). The options are read as the reader resolves them: a literal object, a constant, a spread.
   */
  negatedOption(cx, args) {
    for (const arg of args) {
      const n = unwrap(arg);
      if (!n || ['StringLiteral', 'NumericLiteral', 'TemplateLiteral', 'RegExpLiteral'].includes(n.type)) continue;
      const o = this.ev(n, { ...cx, record: false });
      if (o.t !== 'obj') { if (n.type === 'ObjectExpression') return { bite: null, reason: WAITS }; continue; }
      if (!o.props.has('negated')) continue;
      const v = o.props.get('negated');
      return v && v.t === 'lit' && v.v === false ? null : { bite: null, reason: WAITS };
    }
    return null;
  }

  /** Runs `fn` with the seed of a negated check in force (or none), and restores the one before. */
  withNegation(cx, neg, fn) {
    const was = cx.pos.negation;
    cx.pos.negation = neg || undefined;
    try { return fn(); } finally { cx.pos.negation = was; }
  }

  mutation(cx, argNode, methodNode, count = false) {
    const n = unwrap(argNode);
    if (!n) return null;
    if (n.type === 'StringLiteral' || (n.type === 'TemplateLiteral' && n.expressions.length === 0)) {
      const v = n.type === 'StringLiteral' ? n.value : n.quasis[0].value.cooked;
      return { start: n.start, end: n.end, text: JSON.stringify(`${v} (seeded wrong)`), what: 'expected text changed' };
    }
    if (n.type === 'NumericLiteral') return { start: n.start, end: n.end, text: String(n.value + 1), what: `expected ${n.value} changed to ${n.value + 1}` };
    if (n.type === 'BooleanLiteral') return { start: n.start, end: n.end, text: String(!n.value), what: `expected ${n.value} flipped` };
    if (n.type === 'RegExpLiteral') return { start: n.start, end: n.end, text: '/seeded wrong expectation that matches nothing/', what: 'expected pattern changed' };
    if (n.type !== 'ObjectExpression') {
      // a constant, a template or a concatenation the reader resolved: the use is replaced by a wrong literal
      const v = this.ev(n, { ...cx, record: false });
      if (v.t === 'lit' && typeof v.v === 'string') return { start: n.start, end: n.end, text: JSON.stringify(`${v.v} (seeded wrong)`), what: 'expected text changed' };
      if (v.t === 'lit' && typeof v.v === 'number') return { start: n.start, end: n.end, text: String(v.v + 1), what: `expected ${v.v} changed to ${v.v + 1}` };
      if (v.t === 'lit' && typeof v.v === 'boolean') return { start: n.start, end: n.end, text: String(!v.v), what: `expected ${v.v} flipped` };
    }
    // bound options. For a Steps count (`count`, one bound: its callers send no range), as element-interactions reads
    // them: every bound finite and none below 0, lessThan above 0, so an upper bound moves to the least it takes. For any
    // other object, an upper bound moves to 0, as before
    if (n.type === 'ObjectExpression') for (const pr of n.properties) {
      const k = propKeyOf(pr);
      const lower = ['greaterThan', 'greaterThanOrEqual', 'atLeast', 'min'].includes(k);
      const upper = ['lessThan', 'lessThanOrEqual', 'atMost', 'max'].includes(k);
      if (pr.type !== 'ObjectProperty' || !(k === 'exactly' || lower || upper)) continue;
      const pv = this.ev(pr.value, { ...cx, record: false });
      if (pv.t !== 'lit' || typeof pv.v !== 'number') continue;
      const t = k === 'exactly' ? (count && pv.v === 0 ? 'Number.MAX_SAFE_INTEGER' : String(pv.v + 1)) : lower ? String(pv.v + 100000) : count && k === 'lessThan' ? '1' : '0';
      if (count && Number(t) === pv.v) return null; // already the least bound a count takes: no seed changes it
      const what = k === 'exactly' || lower ? `${k} ${pv.v} raised` : `${k} ${pv.v} lowered to ${t}`;
      return pr.shorthand ? { start: pr.start, end: pr.end, text: `${k}: ${t}`, what } : { start: pr.value.start, end: pr.value.end, text: t, what };
    }
    return null;
  }

  /**
   * The seed of a bound check (`toBeGreaterThan(n)` and its kin) whose bound resolves to a number: the bound moves out
   * of reach, so no real value meets it. Raising it by one leaves a value well above it (a file's size above 0)
   * passing. A Steps count takes only a finite bound, none below 0 and lessThan above 0 (element-interactions refuses
   * any other before it counts): a lower bound moves to Number.MAX_SAFE_INTEGER, an upper one to the least it takes
   * (lessThan 1, lessThanOrEqual 0), which only an empty list meets. A bound every value of its kind meets (`>= 0`, `> -1`) keeps the seed one past it, which a
   * real value passes, so the weak check shows. A bound known only at run time is not seeded, as before.
   */
  boundSeed(cx, matcher, argNode, stepsCount = false) {
    const lower = { toBeGreaterThan: true, toBeGreaterThanOrEqual: true, toBeLessThan: false, toBeLessThanOrEqual: false }[matcher];
    const n = unwrap(argNode);
    if (lower === undefined || !n) return null;
    const v = this.ev(n, { ...cx, record: false });
    if (v.t !== 'lit' || typeof v.v !== 'number') return null;
    if (lower && (matcher === 'toBeGreaterThanOrEqual' ? v.v <= 0 : v.v < 0)) return null;
    const text = lower ? (stepsCount ? 'Number.MAX_SAFE_INTEGER' : 'Infinity') : stepsCount ? (matcher === 'toBeLessThan' ? '1' : '0') : '-Infinity';
    if (stepsCount && String(v.v) === text) return { bite: null, reason: LEAST_BOUND }; // already the least bound a count takes
    return { start: n.start, end: n.end, text, what: `the ${lower ? 'lower' : 'upper'} bound moved out of reach (${text})` };
  }

  /**
   * The seed of a check on a text or value whose expected value is written as an expression the reader cannot resolve
   * (a name read at run time): a string no real value equals, so the check fails where it runs. A literal or a resolved
   * constant keeps its own seed; an object, an array or a function written as such, or resolved by the reader, is left
   * unseeded (one the reader cannot see, such as an object read at run time, is seeded and fails as an assertion).
   */
  circular(cx, c, m) {
    const sameElement = c.target === m.readFrom || String(c.target).includes(`(${m.readFrom})`) || (c.ref && m.readRef && c.ref === m.readRef);
    const fam = String(m.readFamily || '');
    const sameProperty = c.family === fam || (c.family === 'expect' && String(c.target).startsWith(fam));
    const actedSince = m.readAt != null && cx.out.slice(m.readAt).some((e) => e.type === 'action');
    return sameElement && sameProperty && !actedSince;
  }

  /** The element read an expression comes from, through a default (`?? ''`, `|| ''`), `String()` or a template. */
  readOrigin(cx, node) {
    const n = unwrap(node);
    if (!n) return null;
    if (n.type === 'Identifier') return cx.scope.origin(n.name) || null;
    if (n.type === 'LogicalExpression' && (n.operator === '??' || n.operator === '||')) return this.readOrigin(cx, n.left);
    if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'String' && n.arguments.length === 1) return this.readOrigin(cx, n.arguments[0]);
    if (n.type === 'TemplateLiteral' && n.expressions.length === 1 && n.quasis.every((q) => q.value.cooked === '')) return this.readOrigin(cx, n.expressions[0]);
    const v = this.ev(n, { ...cx, record: false });
    return v && v.t === 'read' && v.target ? { read: v, at: null } : null;
  }

  textSeed(cx, argNode) {
    const m = this.mutation(cx, argNode);
    if (m) return m;
    const n = unwrap(argNode);
    if (!n || ['ObjectExpression', 'ArrayExpression', 'ArrowFunctionExpression', 'FunctionExpression', 'SpreadElement', 'RegExpLiteral'].includes(n.type)) return null;
    const v = this.ev(n, { ...cx, record: false });
    if (v && (isStatic(v) || ['fn', 'loc', 'obj', 'arr', 'page', 'steps', 'stepsEl'].includes(v.t))) return null;
    // a list of texts read at run time is compared as a list: the seed is a list too, so a check of several elements
    // fails as an assertion, not as a strict-mode error on a text
    const text = v && v.t === 'read' && v.family === 'texts' ? JSON.stringify(['\u0000 seeded wrong expectation']) : JSON.stringify('\u0000 seeded wrong expectation');
    const o = this.readOrigin(cx, n);
    return { start: n.start, end: n.end, text, what: 'the expected expression replaced by a text no real value equals', ...(o ? { readFrom: o.read.target, readRef: o.read.ref, readFamily: o.read.family, readAt: o.at } : {}) };
  }

  /**
   * The seed of a retrying check that a count is 0 (a dialog that closes): a count nothing reaches. One more (1) passes
   * at once while the dialog is still closing, so the check would survive; no count is ever that large.
   */
  zeroCountSeed(argNode) {
    const n = unwrap(argNode);
    return n ? { start: n.start, end: n.end, text: 'Number.MAX_SAFE_INTEGER', what: 'the count of 0 changed to one nothing reaches (a closing element still counts 1 for a while)' } : null;
  }

  swap(nameNode, to, what) { return nameNode ? { start: nameNode.start, end: nameNode.end, text: to, what } : null; }

  /** A swap for the opposite check; a presence check's (shown → gone) is transient: see TRANSIENT. */
  oppositeSwap(nameNode, to, what, present) {
    const m = this.swap(nameNode, to, what);
    return m && present ? { ...m, transient: true } : m;
  }

  /**
   * The seed of a Steps presence check. One that finds its element by a text or an attribute value gets that changed:
   * it then waits for an element that never shows and fails at the check, also for an element that shows only for a
   * while (a toast). Otherwise it is swapped for its opposite; a presence check's swap is transient (TRANSIENT). An
   * absence check's is not: the absence passing before the element showed is a weak check, which survives as before.
   */
  presenceSeed(cx, nameNode, present, finderSeed) {
    if (present && finderSeed) return finderSeed;
    const to = present ? 'verifyAbsence' : 'verifyPresence';
    return this.oppositeSwap(nameNode, to, `${present ? 'verifyPresence' : 'verifyAbsence'} swapped for ${to}`, present);
  }

  /** The finder's node when it is written in the check's own expression; a chain kept in a variable is shared with the
   *  steps before the check, which a changed text would turn red first. */
  inCall(node, textNode) { return textNode && textNode.start >= node.start && textNode.end <= node.end ? textNode : null; }

  /** A seed that changes the text or pattern a fluent `.byText(…)` finds the element by. */
  textFinder(cx, textNode) {
    const m = textNode ? this.mutation(cx, textNode) : null;
    return m && /^expected (text|pattern) changed$/.test(m.what) ? { ...m, what: FOUND_BY } : null;
  }

  /**
   * A seed that changes what a Steps call's options find the element by, as element-interactions reads them:
   * `strategy: 'text'` finds by `text` (else `value`), `strategy: 'attribute'` by `value`; any other strategy, or
   * none, finds by neither. Options written in the call get the value changed in place; options held in a constant
   * are written out at the call with the value changed.
   */
  optionFinder(cx, args) {
    for (const n of args) {
      const v = this.ev(n, { ...cx, record: false });
      if (!v || v.t !== 'obj') continue;
      const strategy = v.props.get('strategy');
      if (!strategy || strategy.t !== 'lit') continue;
      const set = (k) => v.props.has(k) && !(v.props.get(k).t === 'lit' && v.props.get(k).v == null);
      const key = strategy.v === 'text' ? (set('text') ? 'text' : 'value') : strategy.v === 'attribute' ? 'value' : null;
      if (!key || !set(key)) continue;
      const o = unwrap(n);
      if (o.type === 'ObjectExpression') {
        const pr = o.properties.findLast((x) => x.type === 'ObjectProperty' && propKeyOf(x) === key); // the last one wins
        // a spread after the key may set it again: the written value is then not the one the library reads
        if (pr && o.properties.slice(o.properties.indexOf(pr) + 1).some((x) => x.type === 'SpreadElement')) return null;
        const m = pr ? this.textFinder(cx, pr.value) : null;
        // `{ text }` shorthand: the key is the value, so the whole property is written out
        return m && pr.shorthand ? { ...m, start: pr.start, end: pr.end, text: `${key}: ${m.text}` } : m;
      }
      if (!isStatic(v) || typeof toJs(v)[key] !== 'string') return null;
      const js = toJs(v);
      return { start: o.start, end: o.end, text: JSON.stringify({ ...js, [key]: `${js[key]} (seeded wrong)` }), what: FOUND_BY };
    }
    return null;
  }

  expectCall(e, matcher, node, cx, a) {
    // an expectation on a value already read is synchronous; one on a locator, the page, a function or a poll is awaited
    const was = cx.pos.syncExpect;
    cx.pos.syncExpect = !e.poll && !['loc', 'page', 'fn'].includes(e.subject.t);
    const neg = !e.not || matcher === 'toPass' ? null : cx.pos.syncExpect ? this.unNegate(cx, node) : { bite: null, reason: WAITS };
    try { return this.withNegation(cx, neg, () => this.expectOne(e, matcher, node, cx, a)); } finally { cx.pos.syncExpect = was; }
  }

  expectOne(e, matcher, node, cx, a) {
    const s = e.subject;
    const src = (n) => this.src(cx, n);
    const exp = (i = 0) => expectedText(a[i], node.arguments[i], src);
    const nameNode = unwrap(node.callee).property;
    const guards = e.soft ? ['soft'] : undefined;
    const arg0 = a[0];
    const litv = arg0 && arg0.t === 'lit' ? arg0.v : undefined;
    const m0 = () => this.mutation(cx, node.arguments[0]);
    const t0 = () => this.textSeed(cx, node.arguments[0]);
    const presence = (target, visible, swapTo) => this.check(cx, node, { family: 'presence', target, expected: (visible !== e.not) ? '"visible"' : '"hidden"', strength: 1, guards }, this.oppositeSwap(nameNode, swapTo, `${matcher} swapped for ${swapTo}`, matcher === 'toBeVisible'));
    const count = (target, op, n, ref) => this.check(cx, node, { family: 'count', target, expected: op === '==' ? String(n) : `${op}${n}`, strength: op === '==' ? 3 : 2, negated: e.not, guards, ref }, this.boundSeed(cx, matcher, node.arguments[0]) || m0());
    if (matcher === 'toPass') { if (s.t === 'fn') { const fl = cx.pos.floating; const sy = cx.pos.syncExpect; cx.pos.syncExpect = false; try { this.invoke(s, [], cx, null, node); } finally { cx.pos.floating = fl; cx.pos.syncExpect = sy; } } return L(undefined); }
    if (s.t === 'loc') {
      const t = s.sel;
      switch (matcher) {
        case 'toHaveText': case 'toContainText': {
          if (arg0 && arg0.t === 'arr') { this.check(cx, node, { family: 'order', target: t, expected: exp(), strength: matcher === 'toHaveText' ? 3 : 2, negated: e.not, guards }, null); return L(undefined); }
          const o1 = a[1] && a[1].t === 'obj' ? a[1] : null;
          const loose = o1 && (!isStatic(o1) || Object.keys(toJs(o1)).some((k) => k !== 'timeout'));
          const strength = matcher === 'toContainText' || isRegex(litv) || loose ? 2 : 3;
          this.check(cx, node, { family: 'text', target: t, expected: exp(), strength, negated: e.not, guards }, t0());
          return L(undefined);
        }
        case 'toBeVisible': presence(t, true, 'toBeHidden'); return L(undefined);
        case 'toBeHidden': presence(t, false, 'toBeVisible'); return L(undefined);
        case 'toBeAttached': this.check(cx, node, { family: 'presence', target: t, expected: e.not ? '"detached"' : '"attached"', strength: 1, guards }, null); return L(undefined);
        case 'toHaveCount': if (litv === 0) { this.check(cx, node, { family: 'count', target: t, expected: '0', strength: 3, negated: e.not, guards }, this.zeroCountSeed(node.arguments[0])); return L(undefined); } count(t, '==', litv ?? exp()); return L(undefined);
        case 'toHaveValue': this.check(cx, node, { family: 'value', target: t, expected: exp(), strength: isRegex(litv) ? 2 : 3, negated: e.not, guards }, t0()); return L(undefined);
        case 'toHaveAttribute': this.check(cx, node, { family: `attribute:${litv ?? '?'}`, target: t, expected: a.length > 1 ? exp(1) : '*', strength: a.length > 1 ? 3 : 1, negated: e.not, guards }, this.textSeed(cx, node.arguments[1])); return L(undefined);
        case 'toHaveClass': this.check(cx, node, { family: 'attribute:class', target: t, expected: exp(), strength: isRegex(litv) ? 2 : 3, negated: e.not, guards }, t0()); return L(undefined);
        case 'toHaveCSS': this.check(cx, node, { family: `css:${litv ?? '?'}`, target: t, expected: exp(1), strength: 3, negated: e.not, guards }, this.textSeed(cx, node.arguments[1])); return L(undefined);
        case 'toBeChecked': case 'toBeEnabled': case 'toBeDisabled': case 'toBeEditable': case 'toBeFocused': case 'toBeEmpty': case 'toBeInViewport':
          this.check(cx, node, { family: 'state', target: t, expected: JSON.stringify(matcher.slice(4).replace(/^./, (c) => c.toLowerCase())), strength: 3, negated: e.not, guards }, null); return L(undefined);
        case 'toHaveScreenshot': this.check(cx, node, { family: 'visual', target: t, expected: a.length ? exp() : '*', strength: 3, negated: e.not, guards }, null); return L(undefined);
        default:
      }
    }
    if (s.t === 'page') {
      const pt = `${s.other ? OTHER_SESSION : ''}page`;
      if (matcher === 'toHaveURL' || matcher === 'toHaveTitle') { this.check(cx, node, { family: matcher === 'toHaveURL' ? 'url' : 'title', target: pt, expected: exp(), strength: isRegex(litv) ? 2 : 3, negated: e.not, guards }, t0()); return L(undefined); }
      if (matcher === 'toHaveScreenshot') { this.check(cx, node, { family: 'visual', target: pt, expected: a.length ? exp() : '*', strength: 3, negated: e.not, guards }, null); return L(undefined); }
    }
    if (s.t === 'read' && !s.derived) {
      const t = s.target; const fam = s.family;
      const exact = ['toBe', 'toEqual', 'toStrictEqual'].includes(matcher);
      if (fam === 'visible' || fam === 'hidden') {
        const truthy = matcher === 'toBeTruthy' || (exact && litv === true);
        const falsy = matcher === 'toBeFalsy' || (exact && litv === false);
        if (truthy || falsy) { this.check(cx, node, { family: 'presence', target: t, expected: ((fam === 'visible') === truthy) !== e.not ? '"visible"' : '"hidden"', strength: 1, guards, ref: s.ref }, exact ? m0() : this.swap(nameNode, truthy ? 'toBeFalsy' : 'toBeTruthy', `${matcher} swapped for ${truthy ? 'toBeFalsy' : 'toBeTruthy'}`)); return L(undefined); }
      }
      if (fam === 'count' || (fam === 'texts' && matcher === 'toHaveLength')) {
        const ops = { toBe: '==', toEqual: '==', toStrictEqual: '==', toHaveLength: '==', toBeGreaterThan: '>', toBeGreaterThanOrEqual: '>=', toBeLessThan: '<', toBeLessThanOrEqual: '<=' };
        // a polled count of 0 retries too: a closing element still counts 1 for a while
        if (e.poll && ops[matcher] === '==' && litv === 0) { this.check(cx, node, { family: 'count', target: t, expected: '0', strength: 3, negated: e.not, guards, ref: s.ref }, this.zeroCountSeed(node.arguments[0])); return L(undefined); }
        if (ops[matcher] && typeof litv === 'number') { count(t, ops[matcher], litv, s.ref); return L(undefined); }
      }
      if (fam.startsWith('state:') && (exact || matcher === 'toBeTruthy' || matcher === 'toBeFalsy')) {
        const yes = matcher === 'toBeTruthy' || litv === true;
        this.check(cx, node, { family: 'state', target: t, expected: JSON.stringify(fam.slice(6)), strength: 3, negated: yes === e.not, guards, ref: s.ref }, exact ? m0() : this.swap(nameNode, yes ? 'toBeFalsy' : 'toBeTruthy', `${matcher} swapped for ${yes ? 'toBeFalsy' : 'toBeTruthy'}`)); return L(undefined);
      }
      if (['text', 'value', 'url', 'title', 'pagetext', 'html'].includes(fam) || fam.startsWith('attribute:')) {
        if (exact) { this.check(cx, node, { family: fam, target: t, expected: exp(), strength: 3, negated: e.not, guards, ref: s.ref }, t0()); return L(undefined); }
        if (matcher === 'toContain' || matcher === 'toMatch') { this.check(cx, node, { family: fam, target: t, expected: exp(), strength: 2, negated: e.not, guards, ref: s.ref }, t0()); return L(undefined); }
        if (matcher === 'toBeTruthy' || matcher === 'toBeDefined') { this.check(cx, node, { family: fam, target: t, expected: '*', strength: 1, negated: e.not, guards, ref: s.ref }, null); return L(undefined); }
      }
      if (fam === 'texts' && (exact || matcher === 'toContain')) { this.check(cx, node, { family: 'order', target: t, expected: exp(), strength: exact ? 3 : 2, negated: e.not, guards, ref: s.ref }, exact ? null : m0()); return L(undefined); }
    }
    // any other expectation is kept as text: the same subject and the same matcher call must be there after the edit
    const subject = s.t === 'read' ? `${s.family}${s.derived || ''}(${s.target})` : s.t === 'loc' ? s.sel : isStatic(s) ? JSON.stringify(toJs(s)) : `expr:${e.node ? src(e.node) : '?'}`;
    // the same check as its values were made (`prov`): a subject or an expected value a refactor reaches another way
    const made = (n) => this.prov(cx, n);
    // (and when it was made: after which write, so a read moved to before the action it proved is another value)
    const canon = !cx.record || s.t === 'read' || s.t === 'loc' || isStatic(s) || !e.node ? null : { target: `expr:${picks(made(e.node))}`, expected: picks(`${matcher}(${node.arguments.map((n, i) => expectedText(a[i], n, made)).join(', ')})`), at: this.stamp(s) };
    this.check(cx, node, { family: 'expect', target: subject, expected: `${matcher}(${node.arguments.map((n, i) => exp(i)).join(', ')})`, strength: 3, negated: e.not, guards, ...(canon ? { canon } : {}) }, this.boundSeed(cx, matcher, node.arguments[0]) || (['toBe', 'toEqual', 'toStrictEqual', 'toContain', 'toContainEqual', 'toMatch'].includes(matcher) ? this.textSeed(cx, node.arguments[0]) : this.mutation(cx, node.arguments[0])));
    return L(undefined);
  }

  stepsCall(p, node, cx, a, o = {}) {
    const src = (n) => this.src(cx, n);
    const N = node.arguments;
    const nameNode = unwrap(node.callee).property;
    // a Steps of another session (built over its own page) marks every target, the page included
    const on = o.other ? OTHER_SESSION : '';
    const rcx = o.repoPath ? { ...cx, repoPath: o.repoPath } : cx;
    const self = o.other ? `${on}page` : null;
    const tgt = () => { const t = this.stepsTarget(rcx, a[0], a[1], N[0], N[1]); return { ...t, target: `${on}${t.target}` }; };
    const exp = (i) => expectedText(a[i], N[i], src);
    const optional = a.some((v) => v && v.t === 'obj' && v.props.get('optional') && v.props.get('optional').v === true) ? ['optional'] : undefined;
    if (p === 'on' || p === 'expect') { const t = tgt(); return { t: 'stepsEl', target: t.target, ref: t.ref, optional: false }; }
    if (p === 'navigateTo') { this.push(cx, { type: 'action', kind: 'navigateTo', target: self, value: valueText(a[0], N[0], src) }, node); return L(undefined); }
    if (p === 'refresh' || p === 'backOrForward') { this.push(cx, { type: 'action', kind: p, target: self, value: a[0] ? valueText(a[0], N[0], src) : null }, node); return L(undefined); }
    if (p === 'pace') { this.push(cx, { type: 'wait', fixed: true, text: `pace ${a[0] && a[0].t === 'lit' ? a[0].v : '?'} ms` }, node); return L(undefined); }
    if (/^waitFor/.test(p)) {
      // waitForResponse(pattern, action) and waitForUrl(predicate, action) run the action once: its steps are the test's
      // (the pattern or predicate is not)
      if (['waitForResponse', 'waitForUrl', 'waitForRequest'].includes(p) && a[1] && a[1].t === 'fn') this.invoke(a[1], [], cx, null, node);
      this.push(cx, { type: 'wait', fixed: false, text: `${p} ${a[0] && a[1] && a[0].t === 'lit' && a[1].t === 'lit' ? tgt().target : ''}`.trim() }, node); return L(undefined);
    }
    if (p === 'repeat' || p === 'retryUntil') {
      const fn = a.find((v) => v.t === 'fn');
      if (fn) (p === 'repeat' ? this.invoke(fn, [], cx, null, node) : this.guarded(cx, 'retry', () => this.invoke(fn, [], cx, null, node)));
      // retryUntil(action, verification): the verification runs after each try
      const verify = p === 'retryUntil' ? a.filter((v) => v && v.t === 'fn')[1] : null;
      if (verify) this.guarded(cx, 'retry', () => this.invoke(verify, [], cx, null, node));
      return L(undefined);
    }
    if (STEPS_READS[p]) {
      if (['getUrl', 'getPageText'].includes(p)) return { t: 'read', family: STEPS_READS[p], target: `${on}page` };
      const t = tgt();
      const fam = STEPS_READS[p];
      return { t: 'read', family: fam === 'attribute' ? `attribute:${a[2] && a[2].t === 'lit' ? a[2].v : '?'}` : fam, target: t.target, ref: t.ref };
    }
    if (/^(get|is)[A-Z]/.test(p)) { const t = a[0] && a[1] ? tgt() : { target: `${on}page` }; return { t: 'read', family: p, target: t.target, ref: t.ref }; }
    if (/^verify/.test(p)) {
      const neg = this.negatedOption(cx, N);
      const c = (family, t, expected, strength, m, negated = false) => this.withNegation(cx, neg, () => this.check(cx, node, { family, target: t.target, ref: t.ref, expected, strength, negated, guards: optional }, m));
      switch (p) {
        case 'verifyText': {
          // an option that sets the expected text aside ({ notEmpty: true }) leaves a check of "some text"
          const opt = a.slice(2).find((v) => v && v.t === 'obj');
          const loose = opt && (!isStatic(opt) || Object.keys(toJs(opt)).some((k) => k !== 'timeout'));
          a.length > 2 && !(a[2].t === 'obj') && !loose ? c('text', tgt(), exp(2), isRegex(a[2].v) ? 2 : 3, this.textSeed(cx, N[2])) : c('text', tgt(), '*', 1, null); return L(undefined);
        }
        case 'verifyTextContains': c('text', tgt(), exp(2), 2, this.textSeed(cx, N[2])); return L(undefined);
        case 'verifyPresence': c('presence', tgt(), '"visible"', 1, this.presenceSeed(cx, nameNode, true, this.optionFinder(cx, N.slice(2)))); return L(undefined);
        case 'verifyAbsence': c('presence', tgt(), '"hidden"', 1, this.presenceSeed(cx, nameNode, false)); return L(undefined);
        case 'verifyCount': {
          const o = a[2];
          const t = tgt();
          if (o && o.t === 'obj' && isStatic(o)) {
            const js = toJs(o);
            const keys = Object.keys(js).filter((k) => typeof js[k] === 'number' && COUNT_BOUNDS.includes(k));
            const key = keys.length === 1 ? keys[0] : null; // a range keeps its full text
            const op = { exactly: '==', greaterThan: '>', greaterThanOrEqual: '>=', atLeast: '>=', min: '>=', lessThan: '<', lessThanOrEqual: '<=', atMost: '<=', max: '<=' }[key];
            if (op) { c('count', t, op === '==' ? String(js[key]) : `${op}${js[key]}`, op === '==' ? 3 : 2, this.mutation(cx, N[2], null, true)); return L(undefined); }
          }
          if (o && o.t === 'lit' && typeof o.v === 'number') { c('count', t, String(o.v), 3, this.mutation(cx, N[2])); return L(undefined); }
          c('count', t, exp(2), 3, null); return L(undefined);
        }
        case 'verifyInputValue': c('value', tgt(), exp(2), 3, this.textSeed(cx, N[2])); return L(undefined);
        case 'verifyAttribute': c(`attribute:${a[2] && a[2].t === 'lit' ? a[2].v : '?'}`, tgt(), a.length > 3 ? exp(3) : '*', a.length > 3 ? 3 : 1, this.textSeed(cx, N[3])); return L(undefined);
        case 'verifyCssProperty': c(`css:${a[2] && a[2].t === 'lit' ? a[2].v : '?'}`, tgt(), exp(3), 3, this.textSeed(cx, N[3])); return L(undefined);
        case 'verifyState': {
          const st = a[2] && a[2].t === 'lit' ? a[2].v : null;
          if (st === 'visible' || st === 'hidden') { const m = this.mutation(cx, N[2]); c('presence', tgt(), JSON.stringify(st), 1, m ? { ...m, text: JSON.stringify(st === 'visible' ? 'hidden' : 'visible'), what: `state ${st} flipped`, ...(st === 'visible' ? { transient: true } : {}) } : null); }
          else c('state', tgt(), exp(2), 3, null);
          return L(undefined);
        }
        case 'verifyEnabled': c('state', tgt(), '"enabled"', 3, null); return L(undefined);
        case 'verifyUrlContains': c('url', { target: `${on}page` }, exp(0), 2, this.textSeed(cx, N[0])); return L(undefined);
        case 'verifyPageTitle': c('title', { target: `${on}page` }, exp(0), 3, this.textSeed(cx, N[0])); return L(undefined);
        case 'verifyPageContainsText': c('pagetext', { target: `${on}page` }, exp(0), 2, this.textSeed(cx, N[0])); return L(undefined);
        case 'verifyPageNotContainsText': this.withNegation(cx, { bite: null, reason: WAITS }, () => this.check(cx, node, { family: 'pagetext', target: `${on}page`, expected: exp(0), strength: 2, negated: true, guards: optional }, null)); return L(undefined);
        case 'verifyOrder': case 'verifyListOrder': c('order', tgt(), exp(2), 3, null); return L(undefined);
        default: {
          const two = a[0] && a[1] && a[0].t === 'lit' && a[1].t === 'lit' && typeof a[0].v === 'string' && typeof a[1].v === 'string' && this.repository(rcx.repoPath)?.has(`${a[1].v}.${a[0].v}`);
          const t = two ? tgt() : { target: `${on}page` };
          const rest = N.slice(two ? 2 : 0);
          c(p, t, rest.length ? rest.map((n, i) => exp(i + (two ? 2 : 0))).join(', ') : '*', 3, rest.length ? this.mutation(cx, rest[rest.length - 1]) : null);
          return L(undefined);
        }
      }
    }
    // a Steps call that takes a callback (`expectNoRequest(matcher, action)`) runs it: its actions and checks are the
    // test's, read where the call stands
    // (evaluateScript's function runs in the browser; sqlTransaction's callback is not read as steps either: the
    // source of both stays in the call's text, so a change to it is refused there)
    // how many steps ran in the callbacks goes with the call: emptying the callback changes it, moving them into a helper does not
    let inside = 0;
    const foreign = p === 'evaluateScript' || p === 'sqlTransaction';
    if (!foreign) for (const fn of a.filter((v) => v && v.t === 'fn')) { const before = cx.out.length; this.invoke(fn, [], cx, null, node); inside += cx.out.length - before; }
    // every other Steps call acts
    const targeted = a[0] && a[1] && a[0].t === 'lit' && a[1].t === 'lit' && typeof a[0].v === 'string' && typeof a[1].v === 'string';
    const t = targeted ? tgt() : { target: self };
    const rest = N.slice(targeted ? 2 : 0).filter((n, i) => { const v = a[i + (targeted ? 2 : 0)]; return !(v && v.t === 'fn' && !foreign) && !(v && v.t === 'obj' && [...v.props.keys()].every((k) => ['optional', 'timeout', 'force', 'strategy'].includes(k))); });
    const parts = [...rest.map((n) => valueText(this.ev(n, { ...cx, record: false }), n, src)), ...(inside ? [`callback:${inside} step(s)`] : [])];
    const value = parts.length ? parts.join(', ') : null;
    this.push(cx, { type: 'action', kind: p === 'clickIfPresent' ? 'click' : p, target: t.target, ...(t.ref ? { ref: t.ref } : {}), value, guards: p === 'clickIfPresent' ? ['optional'] : optional }, node);
    return U(`steps.${p}`);
  }

  stepsElCall(o, p, node, cx, a) {
    const N = node.arguments;
    const src = (n) => this.src(cx, n);
    if (p === 'ifVisible') return { ...o, optional: true };
    // first, nth, last, random, byAttribute and selectVisible reset the resolution options: a byText is set aside, a
    // findByText (a scoped child found by its text) stays
    const kept = o.textScoped ? o.textNode : null;
    if (p === 'selectVisible') return { ...o, textNode: kept };
    if (p === 'last' || p === 'random') return { ...o, target: `${o.target}[${p}]`, textNode: kept };
    if (p === 'nth') return a[0] && a[0].t === 'lit' && a[0].v === 0 ? { ...o, textNode: kept } : { ...o, textNode: kept, target: `${o.target}[nth=${a[0] && a[0].t === 'lit' ? a[0].v : '?'}]` };
    if (p === 'byAttribute') return { ...o, textNode: kept, target: `${o.target}[filter=${N.map((n, i) => expectedText(a[i], n, src)).join(',')}]` };
    if (p === 'first') return { ...o, first: true, textNode: kept };
    // `.throws(message)` names the failure of the check before it: no action
    if (p === 'throws') return o;
    // `css(property)` is a method: the matcher on that property
    if (p === 'css') return { t: 'matcher', target: o.target, ref: o.ref, path: ['css', a[0] && a[0].t === 'lit' ? String(a[0].v) : '?'], optional: o.optional, not: !!o.not, el: o };
    if (['byText', 'findByText', 'withText', 'timeout', 'strategy'].includes(p)) return p === 'findByText' || p === 'byText' || p === 'withText' ? { ...o, target: `${o.target}[filter=${expectedText(a[0], N[0], src)}]`, textNode: N[0], textScoped: p === 'findByText' } : o;
    const guards = o.optional ? ['optional'] : undefined;
    const t = { target: o.target, ref: o.ref };
    const neg = this.negatedOption(cx, N);
    const c = (family, expected, strength, m) => this.withNegation(cx, neg, () => this.check(cx, node, { family, target: t.target, ref: t.ref, expected, strength, guards }, m));
    const nameNode = unwrap(node.callee).property;
    switch (p) {
      case 'verifyText': a.length ? c('text', expectedText(a[0], N[0], src), 3, this.textSeed(cx, N[0])) : c('text', '*', 1, null); return L(undefined);
      case 'verifyTextContains': c('text', expectedText(a[0], N[0], src), 2, this.textSeed(cx, N[0])); return L(undefined);
      case 'verifyPresence': c('presence', '"visible"', 1, this.presenceSeed(cx, nameNode, true, this.textFinder(cx, this.inCall(node, o.textNode)))); return L(undefined);
      case 'verifyAbsence': c('presence', '"hidden"', 1, this.presenceSeed(cx, nameNode, false)); return L(undefined);
      case 'verifyCount': {
        const js = a[0] && isStatic(a[0]) ? toJs(a[0]) : null;
        const keys = js && typeof js === 'object' ? Object.keys(js).filter((k) => typeof js[k] === 'number' && COUNT_BOUNDS.includes(k)) : [];
        const key = keys.length === 1 ? keys[0] : null; // a range keeps its full text
        const op = key ? { exactly: '==', greaterThan: '>', greaterThanOrEqual: '>=', atLeast: '>=', lessThan: '<', lessThanOrEqual: '<=', atMost: '<=' }[key] : null;
        // a count of the first match is at most one, whatever the list holds
        if (o.first) t.target = `${t.target}[first]`;
        op ? c('count', op === '==' ? String(js[key]) : `${op}${js[key]}`, op === '==' ? 3 : 2, this.mutation(cx, N[0], null, true)) : c('count', expectedText(a[0], N[0], src), 3, null);
        return L(undefined);
      }
      case 'verifyState': { const st = a[0] && a[0].t === 'lit' ? a[0].v : null; (st === 'visible' || st === 'hidden') ? c('presence', JSON.stringify(st), 1, st === 'visible' ? this.textFinder(cx, this.inCall(node, o.textNode)) : null) : c('state', expectedText(a[0], N[0], src), 3, null); return L(undefined); }
      default:
    }
    if (/^verify/.test(p)) { c(p, N.length ? N.map((n, i) => expectedText(a[i], n, src)).join(', ') : '*', 3, N.length ? this.mutation(cx, N[N.length - 1]) : null); return L(undefined); }
    if (STEPS_READS[p] || /^(get|is)[A-Z]/.test(p)) return { t: 'read', family: STEPS_READS[p] || p, target: t.target, ref: t.ref };
    this.push(cx, { type: 'action', kind: p, target: t.target, ...(t.ref ? { ref: t.ref } : {}), value: N.length ? N.map((n, i) => valueText(a[i], n, src)).join(', ') : null, guards }, node);
    return o;
  }

  matcherCall(o, p, node, cx, a) {
    const N = node.arguments;
    const src = (n) => this.src(cx, n);
    if (p === 'get') return { ...o, path: [...o.path, a[0] && a[0].t === 'lit' ? String(a[0].v) : '?'] };
    // a matcher's own timeout (`visible.timeout(500).toBeTrue()`) changes how long it waits, not what it checks
    if (p === 'timeout') return o;
    // `attributes.toHaveKey(k)` is the attribute k being there: the same check as `toHaveAttribute(k)`
    const hasKey = o.path[0] === 'attributes' && o.path.length === 1 && p === 'toHaveKey';
    const fam = hasKey ? `attribute:${a[0] && a[0].t === 'lit' ? a[0].v : '?'}` : { text: 'text', count: 'count', value: 'value', attributes: `attribute:${o.path[1] ?? '?'}`, css: `css:${o.path[1] ?? '?'}` }[o.path[0]] || o.path.join('.');
    const exact = ['toBe', 'toEqual', 'toStrictEqual'].includes(p);
    let expected = N.length ? expectedText(a[0], N[0], src) : '*';
    let strength = exact ? 3 : N.length ? 2 : 1;
    if (fam === 'count' && !exact && a[0] && a[0].t === 'lit') { const op = { toBeGreaterThan: '>', toBeGreaterThanOrEqual: '>=', toBeLessThan: '<', toBeLessThanOrEqual: '<=' }[p]; if (op) expected = `${op}${a[0].v}`; }
    if (hasKey) { expected = '*'; strength = 1; }
    else if (!exact && !['toContain', 'toMatch', 'toBeGreaterThan', 'toBeGreaterThanOrEqual', 'toBeLessThan', 'toBeLessThanOrEqual'].includes(p)) { expected = `${p}(${N.map((n, i) => expectedText(a[i], n, src)).join(', ')})`; strength = 3; }
    const zero = fam === 'count' && exact && a[0] && a[0].t === 'lit' && a[0].v === 0 ? this.zeroCountSeed(N[0]) : null;
    const bound = fam === 'count' ? this.boundSeed(cx, p, N[0], true) : null;
    // no seed (a negated matcher may be a wait; a least bound has none): the reason rides on the check as noSeed
    const none = o.not ? { bite: null, reason: WAITS } : bound && bound.reason ? bound : null;
    // a key's seed is a key the element does not have
    const keySeed = hasKey ? (() => { const m = this.mutation(cx, N[0]); return m ? { ...m, what: 'the attribute looked for changed to one the element does not have' } : null; })() : null;
    this.withNegation(cx, none, () => this.check(cx, node, { family: fam, target: o.target, ref: o.ref, expected, strength, negated: o.not, guards: o.optional ? ['optional'] : undefined }, keySeed || zero || (bound && !bound.reason ? bound : null) || (/^(text|value|attribute:|css:)/.test(fam) && !hasKey ? this.textSeed(cx, N[0]) : this.mutation(cx, N[0]))));
    // the matcher returns the element's builder: a chain goes on (`.visible.toBeTrue().attributes.toHaveKey('href')`)
    return o.el ? { ...o.el, not: false } : L(undefined);
  }

  // ── tests ──

  /** The record of one spec file: `{ file, tests[], problems[] }`. */
  record(rel) {
    const mod = this.module(rel);
    if (!mod) return { file: rel, tests: [], helpers: {}, problems: [{ kind: 'unreadable', text: `${rel} cannot be read` }] };
    if (mod.error) return { file: rel, tests: [], helpers: {}, problems: [{ kind: 'unparsable', text: `${rel} does not parse: ${mod.error}` }] };
    const found = [];
    const scopeOf = (stmts, parent) => {
      const sc = new Scope(parent);
      for (const st of stmts) {
        if (st.type === 'FunctionDeclaration' && st.id) sc.set(st.id.name, { t: 'fn', node: st, scope: sc, mod, name: st.id.name });
        else if (st.type === 'ClassDeclaration' && st.id) sc.set(st.id.name, { t: 'class', node: st, scope: sc, mod, name: st.id.name });
        else if (st.type === 'VariableDeclaration') for (const d of st.declarations) if (d.id.type === 'Identifier') sc.set(d.id.name, { t: 'lazy', node: d.init, scope: sc, mod, name: d.id.name });
      }
      return sc;
    };
    const visit = (n, frame, generated) => {
      if (!n || typeof n.type !== 'string') return;
      if (isCall(n)) {
        const c = classifyCall(n, mod.names);
        if (c && c.type === 'describe') {
          const body = c.fn.body.type === 'BlockStatement' ? c.fn.body.body : [];
          const sub = { title: c.title ? c.title.text : '', parent: frame, scope: scopeOf(body, frame.scope), hooks: [], mods: [...frame.mods, ...(['skip', 'fixme', 'fail'].includes(c.mod) ? [c.mod] : [])], tags: new Set([...frame.tags, ...tagsOf(n)]) };
          for (const st of body) visit(st, sub, generated);
          return;
        }
        if (c && c.type === 'test') { found.push({ call: n, cls: c, frame, generated }); return; }
        if (c && c.type === 'hook') { frame.hooks.push({ mod: c.mod, fn: c.fn, call: n }); return; }
        if (c && c.type === 'annotation' && ['skip', 'fixme', 'fail'].includes(c.mod)) { frame.mods.push(c.mod); return; }
        if (c && c.type === 'configure') { const o = unwrap(n.arguments[0]); if (o && o.type === 'ObjectExpression' && o.properties.some((p) => propKeyOf(p) === 'retries' && !(unwrap(p.value).type === 'NumericLiteral' && unwrap(p.value).value === 0))) frame.mods.push('retries'); return; }
      }
      const loops = generated || ['ForStatement', 'ForOfStatement', 'ForInStatement', 'WhileStatement', 'DoWhileStatement'].includes(n.type) || (isCall(n) && isMember(unwrap(n.callee)) && ['forEach', 'map'].includes(propName(unwrap(n.callee))));
      if (isFn(n) && n.type === 'FunctionDeclaration') return; // helpers are read when called
      for (const k of Object.keys(n)) {
        if (k === 'loc' || k.endsWith('Comments')) continue;
        const v = n[k];
        if (Array.isArray(v)) { for (const x of v) if (x && typeof x.type === 'string') visit(x, frame, loops); } else if (v && typeof v.type === 'string') visit(v, frame, loops);
      }
    };
    const top = { title: null, parent: null, scope: mod.scope, hooks: [], mods: [], tags: new Set() };
    for (const st of mod.ast.program.body) visit(st, top, false);

    const tests = [];
    const seen = new Map();
    for (const t of found) {
      const title = t.cls.title ? t.cls.title.text : '…';
      const dynamic = !!(t.cls.title && t.cls.title.dynamic);
      const frames = [];
      for (let f = t.frame; f; f = f.parent) frames.unshift(f);
      const testVal = this.testValueOf(t.call, mod, t.frame.scope);
      const cx = this.context(mod, new Scope(t.frame.scope), { repoPath: testVal ? testVal.repoPath : null });
      cx.testSpan = [t.call.start, t.call.end];
      const setup = []; const body = []; const teardown = [];
      const run = (fn, sink, label, isBody) => {
        const bag = new Map();
        cx.guards.length = 0;
        const sub = { ...cx, scope: new Scope(t.frame.scope), out: sink, via: label ? [label] : [], frame: { ret: undefined, base: 0 }, isAsync: !!fn.async };
        this.fixturesInto(fn, testVal, bag, sub, setup, teardown, new Set());
        const first = fn.params[0];
        if (first) this.bind(first, { t: 'bag', get: (k) => bag.get(k) }, sub);
        if (fn.body.type === 'BlockStatement') this.block(fn.body.body, sub); else this.ev(fn.body, sub);
      };
      const before = []; const after = [];
      for (const f of frames) for (const h of f.hooks) (h.mod.startsWith('before') ? before : after).push(h);
      for (const h of before) run(h.fn, body, h.mod, false);
      run(t.cls.fn, body, null, true);
      for (const h of after.reverse()) run(h.fn, body, h.mod, false);
      const entries = [...setup, ...body, ...teardown].map((e, i) => ({ seq: i, ...e }));
      const mods = new Set([...t.frame.mods, ...(['skip', 'fixme', 'fail'].includes(t.cls.mod) ? [t.cls.mod] : [])]);
      for (const m of cx.modifiers) mods.add(m.conditional ? `${m.kind}-if` : m.kind);
      const id = idOfTitle(title);
      let key = id || `title:${stripId(title)}`;
      const n = (seen.get(key) || 0) + 1; seen.set(key, n);
      if (n > 1) key = `${key}#${n}`;
      tests.push({
        key, id, title, describes: frames.map((f) => f.title).filter((x) => x !== null), tags: [...new Set([...t.frame.tags, ...tagsOf(t.call)])].sort(),
        modifiers: [...mods].sort(), generated: t.generated || dynamic, line: t.call.loc.start.line, endLine: t.call.loc.end.line, entries,
      });
    }
    const helpers = {};
    for (const t of tests) for (const v of new Set(t.entries.flatMap((e) => e.via))) {
      if (!this.helperHomes.has(v)) continue;
      (helpers[v] ??= { file: this.helperHomes.get(v), tests: 0 }).tests++;
    }
    return { file: rel, tests, helpers, problems: [] };
  }

  testValueOf(call, mod, scope) {
    let c = unwrap(call.callee);
    while (isMember(c)) c = unwrap(c.object);
    if (!c || c.type !== 'Identifier') return null;
    const v = this.force(scope.get(c.name));
    return v && v.t === 'test' ? v : null;
  }

  /** Runs the project fixtures a callback asks for (and the automatic ones) and fills `bag` with their values. */
  fixturesInto(fn, testVal, bag, cx, setup, teardown, running) {
    const first = fn.params[0] && fn.params[0].type === 'ObjectPattern' ? fn.params[0] : null;
    const wanted = first ? first.properties.map((p) => (p.type === 'ObjectProperty' ? propKeyOf(p) : null)).filter(Boolean) : [];
    const names = [...new Set([...(testVal ? testVal.auto : []), ...wanted])];
    for (const name of names) {
      if (bag.has(name)) continue;
      if (name === 'page') { bag.set(name, { t: 'page' }); continue; }
      if (name === 'steps') { bag.set(name, { t: 'steps' }); continue; }
      const fx = testVal ? testVal.fixtures.get(name) : null;
      if (!fx || running.has(name)) { bag.set(name, BUILTIN_FIXTURES.has(name) ? { t: 'fixture', name } : { t: 'fixture', name }); continue; }
      running.add(name);
      const inner = new Map();
      const state = { value: undefined, used: false, switch: null };
      const pre = []; const post = [];
      const sub = { ...cx, mod: fx.mod, scope: new Scope(fx.scope), out: pre, via: [`fixture:${name}`], guards: [], frame: { ret: undefined, base: 0 }, isAsync: !!fx.node.async, useState: state };
      state.switch = () => { sub.out = post; };
      this.fixturesInto(fx.node, testVal, inner, sub, setup, teardown, running);
      if (fx.node.params[0]) this.bind(fx.node.params[0], { t: 'bag', get: (k) => inner.get(k) }, sub);
      if (fx.node.params[1] && fx.node.params[1].type === 'Identifier') sub.scope.set(fx.node.params[1].name, { t: 'use' });
      // `use` switches the sink: what follows it is teardown
      if (fx.node.body.type === 'BlockStatement') for (const st of fx.node.body.body) this.exec(st, sub); else this.ev(fx.node.body, sub);
      setup.push(...pre); teardown.unshift(...post);
      bag.set(name, state.used && state.value ? ownedBy(state.value, `fixture:${name}`) : { t: 'fixture', name });
      running.delete(name);
    }
  }

}

function propKeyOf(p) {
  if (!p || !p.key) return null;
  if (p.computed) { const k = unwrap(p.key); return k.type === 'StringLiteral' ? k.value : null; }
  return p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : p.key.type === 'NumericLiteral' ? String(p.key.value) : null;
}
const keyOf = (m) => (m.key.type === 'Identifier' ? m.key.name : m.key.type === 'PrivateName' ? `#${m.key.id.name}` : m.key.type === 'StringLiteral' ? m.key.value : null);
const calleeName = (c) => (c.type === 'Identifier' ? c.name : isMember(c) ? propName(c) : null);
/**
 * A fixture's value, marked as the fixture's: its methods are named `fixture:<name>.<method>` where they are called
 * (a function value is named `fixture:<name>`), so the plan check knows them as the fixture. A copy: the value may
 * be a module constant that other code uses unmarked.
 */
function ownedBy(v, owner) {
  if (v.t === 'fn') return { ...v, owner, ownSelf: true };
  if (v.t === 'obj') return { ...v, props: new Map([...v.props].map(([k, x]) => [k, x.t === 'fn' ? { ...x, owner } : x])) };
  if (v.t === 'inst') return { ...v, owner };
  return v;
}
/**
 * What `new` builds from the framework packages: a page repository over a page, and a Steps over a repository. A
 * Steps over any page but the test's own (a page of a second browser context) is another session's.
 */
function constructed(c, args) {
  if (!c || c.t !== 'unknown' || !/^@civitas-cerebrum\//.test(c.pkg || '')) return null;
  if (c.text === 'ElementRepository') return { t: 'erepo', page: args[0] || null, path: args[1] && args[1].t === 'lit' && typeof args[1].v === 'string' ? args[1].v : null };
  if (c.text === 'Steps') {
    const r = args[0];
    const own = !!r && r.t === 'erepo' && !!r.page && r.page.t === 'page' && !r.page.other;
    return { t: 'steps', ...(own ? {} : { other: true }), repoPath: r && r.t === 'erepo' ? r.path : null };
  }
  return null;
}
/** The label a called function value is recorded under. */
const labelOf = (f, callee) => (f.ownSelf ? f.owner : f.owner ? `${f.owner}.${f.name || calleeName(callee)}` : f.name || calleeName(callee));
/** The value carries the driver, the Steps API or something built from them: a call that receives it may act. */
const carries = (v) => !!v && ['page', 'steps', 'loc', 'inst', 'fixture', 'stepsEl', 'input'].includes(v.t);
function readsThis(node) {
  let hit = false;
  const walk = (n) => {
    if (!n || hit || typeof n.type !== 'string') return;
    if (n.type === 'ThisExpression') { hit = true; return; }
    if (n.type === 'FunctionExpression' || n.type === 'FunctionDeclaration') return;
    for (const k of Object.keys(n)) { if (k === 'loc' || k.endsWith('Comments')) continue; const v = n[k]; if (Array.isArray(v)) v.forEach((x) => x && typeof x.type === 'string' && walk(x)); else if (v && typeof v.type === 'string') walk(v); }
  };
  walk(node);
  return hit;
}
function valueText(v, node, src) {
  if (!v) return null;
  if (isStatic(v)) { const js = toJs(v); return isRegex(js) ? `/${js.re}/${js.flags}` : JSON.stringify(js); }
  if (v.t === 'loc') return v.sel;
  return `expr:${node && src ? src(node) : v.text ?? '?'}`;
}

/** The names a binding pattern declares or assigns. */
function patternNames(p) {
  if (!p) return [];
  if (p.type === 'Identifier') return [p.name];
  if (p.type === 'AssignmentPattern') return patternNames(p.left);
  if (p.type === 'RestElement') return patternNames(p.argument);
  if (p.type === 'ArrayPattern') return p.elements.flatMap(patternNames);
  if (p.type === 'ObjectPattern') return p.properties.flatMap((x) => patternNames(x.type === 'RestElement' ? x : x.value));
  return [];
}
/** Every name the file assigns after declaring it (an assignment, an update, a destructuring assignment), nested functions included. */
function assignedNames(ast) {
  const out = new Set();
  const walk = (n) => {
    if (!n || typeof n.type !== 'string') return;
    if (n.type === 'AssignmentExpression') for (const name of patternNames(unwrap(n.left))) out.add(name);
    if (n.type === 'UpdateExpression' && unwrap(n.argument).type === 'Identifier') out.add(unwrap(n.argument).name);
    if ((n.type === 'ForOfStatement' || n.type === 'ForInStatement') && n.left.type !== 'VariableDeclaration') for (const name of patternNames(n.left)) out.add(name);
    for (const k of Object.keys(n)) { if (k === 'loc' || k.endsWith('Comments')) continue; const v = n[k]; if (Array.isArray(v)) v.forEach((x) => x && typeof x.type === 'string' && walk(x)); else if (v && typeof v.type === 'string') walk(v); }
  };
  walk(ast.program);
  return out;
}
/** A return, break or continue in the block itself (not in a function nested in it). */
function hasExit(node) {
  let hit = false;
  const walk = (n) => {
    if (!n || hit || typeof n.type !== 'string') return;
    if (n.type === 'ReturnStatement' || n.type === 'BreakStatement' || n.type === 'ContinueStatement') { hit = true; return; }
    if (isFn(n)) return;
    for (const k of Object.keys(n)) { if (k === 'loc' || k.endsWith('Comments')) continue; const v = n[k]; if (Array.isArray(v)) v.forEach((x) => x && typeof x.type === 'string' && walk(x)); else if (v && typeof v.type === 'string') walk(v); }
  };
  walk(node);
  return hit;
}
