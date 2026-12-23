// Compares the assertion record of a spec before a refactor with the record after it. The refactor passes
// when every test is still there, every check has a counterpart that is at least as strong and no more
// conditional than it was, every check still runs after the actions it ran after, and no unconditional
// action went missing without a stated reason. Additions are fine and are named.
//
// The author may state three kinds of equivalence the code cannot show (`claims`): a selector that is the same
// element as a repository entry, a test that was retitled or split, an action that was dropped on purpose.
// A fourth, a pairing of checks, is accepted only where the check before the edit could not be read (a value or
// target that is an expression, a pattern): a claim can never excuse a check the reader can see was weakened. A fifth,
// in a split test only, says that the checks and reads no longer need to follow a read (a navigation, a GET) that a
// part of the split no longer performs before them; a write is never claimed so. Every claim that was used is listed
// for the reviewer, who decides it.
import { stripId, isWrite } from './extract.mjs';

const BLIND = (c) => /^expr:/.test(c.expected) || /^expr:/.test(c.target) || /^\/.*\/[a-z]*$/.test(c.expected) || c.family === 'expect' || / expr:/.test(c.expected);
const VALUE_FAMILIES = new Set(['text', 'count', 'value', 'state', 'order', 'url', 'title', 'pagetext', 'visual', 'html']);
const isValueFamily = (f) => VALUE_FAMILIES.has(f) || f.startsWith('attribute:') || f.startsWith('css:');
const unquote = (s) => { try { const v = JSON.parse(s); return typeof v === 'string' ? v : null; } catch { return null; } };
const actionText = (a) => `${a.kind}${a.target ? ` ${a.target}` : ''}${a.value !== null && a.value !== undefined ? ` ${a.value}` : ''}`;
/**
 * The actions of a test before and after the edit paired by the longest common subsequence of their texts (the same
 * kind of entry, the same text, and the same "runs every time" or not): a map from each paired action before the edit
 * to its partner after it. Pairs keep the order on both sides, so they never show as reordered.
 */
function alignActions(before, after) {
  const key = (e) => `${e.type}\0${entryText(e)}\0${e.guards.length > 0}`;
  const kb = before.map(key); const ka = after.map(key);
  const n = kb.length; const m = ka.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = kb[i] === ka[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = new Map();
  for (let i = 0, j = 0; i < n && j < m;) {
    if (kb[i] === ka[j]) { out.set(before[i], after[j]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return out;
}

/**
 * A split test's actions before the edit, paired with actions of its parts: each part is aligned with the whole test on
 * its own (as alignActions), and the test is walked in order, each action taking its partner in the part the action
 * before it took, else in the first part that aligned it. Each part's pairs come from one alignment, so they keep the
 * order inside that part: a part that replays a run of the test in order shows no reorder, and an action no part can
 * keep in order is left to the matching by text, where a reorder shows.
 */
function alignSplit(before, after, parts) {
  const per = Array.from({ length: parts }, (_, p) => alignActions(before, after.filter((a) => a.part === p)));
  const out = new Map();
  let cur = 0;
  for (const x of before) {
    const p = per[cur].has(x) ? cur : per.findIndex((m) => m.has(x));
    if (p < 0) continue;
    out.set(x, per[p].get(x));
    cur = p;
  }
  return out;
}

/** The string literals of a target, and the target with each one blanked (an identifier inside one is no operand). */
const LITERAL = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g;
const CHAIN = /[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*/g;
const KEYWORDS = new Set(['await', 'new', 'typeof', 'void', 'delete', 'in', 'of', 'instanceof', 'true', 'false', 'null', 'undefined', 'NaN', 'Infinity', 'globalThis', 'this']);
/**
 * Are two check targets the same expression but for the names of the values they pass (`contractById(api,
 * on.former.id)` and `contractById(api, former.id)`)? Every call, keyword, literal and operator is the same, and so is
 * every property read outside an argument; only a whole argument of a call that is a name or a property chain may
 * differ, and at least one does. Not a rename: another property of the same object (`emp.id`, `emp.managerId`), a name
 * the old target passes elsewhere (two arguments swapped), or one old name read as two.
 */
export function sameShape(a, b) {
  a = String(a); b = String(b);
  if (a === b) return false;
  const lits = (t) => t.match(LITERAL) || [];
  if (JSON.stringify(lits(a)) !== JSON.stringify(lits(b))) return false;
  const parts = (t) => {
    const s = t.replace(LITERAL, '"#"');
    const out = []; let last = 0;
    for (const m of s.matchAll(CHAIN)) {
      out.push(s.slice(last, m.index));
      const call = /^\s*\(/.test(s.slice(m.index + m[0].length));
      // an operand is an argument of a call, whole: `f(a, on.former.id)`, never the subject read (`res.status`)
      const arg = /[(,]\s*$/.test(s.slice(0, m.index)) && /^\s*[,)]/.test(s.slice(m.index + m[0].length));
      out.push({ chain: m[0], fixed: call || !arg || KEYWORDS.has(m[0]) });
      last = m.index + m[0].length;
    }
    out.push(s.slice(last));
    return out;
  };
  const pa = parts(a); const pb = parts(b);
  if (pa.length !== pb.length) return false;
  const root = (c) => c.split(/\??\./)[0];
  const passes = new Set(pa.filter((x) => typeof x !== 'string').map((x) => x.chain));
  const names = new Map();
  let differs = false;
  for (let i = 0; i < pa.length; i++) {
    const x = pa[i]; const y = pb[i];
    if (typeof x === 'string' || typeof y === 'string') { if (x !== y) return false; continue; }
    if (x.chain === y.chain) continue;
    if (x.fixed || y.fixed || root(x.chain) === root(y.chain) || passes.has(y.chain)) return false;
    if (names.has(x.chain) && names.get(x.chain) !== y.chain) return false;
    names.set(x.chain, y.chain);
    differs = true;
  }
  return differs;
}

export const entryText = (e) => (e.type === 'check' ? e.text : e.type === 'action' ? actionText(e) : e.text);

/**
 * A helper's parameter given a name or a property chain is recorded as the caller wrote it (`passed.id` for
 * `employee.id` in `expectRenewalDue(served, 0, passed)`), so an inlined helper pairs with the helper's check. A
 * refactor can as well keep the helper's own name (`[row, employee] = [served.rows[0], passed]` and `employee.id`):
 * the same value under the name the helper gave it, which is how the record read every helper before. So an entry
 * that carries that reading (`plain`) and finds no partner as recorded is read with the helper's names where that
 * reading does find one: a partner on the other side, as recorded or read the same way, or a claim that names it.
 * The entry is never read so where its recorded text has a partner or a claim, and the reading changes the names in
 * the text only: what it checks and how strictly is compared as for any other entry.
 */
function settleAliases(bEntries, aEntries, claims, ids) {
  if (!bEntries.some((e) => e.plain) && !aEntries.some((e) => e.plain)) return;
  const key = (e) => `${e.type === 'opaque' ? 'action' : e.type}\0${entryText(e)}`;
  const plainKey = (e) => key({ ...e, ...e.plain });
  const bag = (es) => { const m = new Map(); for (const e of es) m.set(key(e), (m.get(key(e)) || 0) + 1); return m; };
  const take = (m, k) => { const n = m.get(k) || 0; if (n) m.set(k, n - 1); return n > 0; };
  // what each side has with no partner as recorded
  const aLeft = bag(aEntries); const bLeft = bag(bEntries);
  const bOpen = bEntries.filter((e) => !take(aLeft, key(e)));
  const aOpen = aEntries.filter((e) => !take(bLeft, key(e)));
  const mine = (c) => !c.test || ids.includes(c.test);
  const named = { before: new Set(), after: new Set() };
  for (const c of (claims.checks || []).filter(mine)) { named.before.add(`check\0${c.before}`); for (const t of c.after || []) named.after.add(`check\0${t}`); }
  for (const c of (claims.actions || []).filter(mine)) { if (c.dropped !== undefined) named.before.add(`action\0${c.dropped}`); if (c.added !== undefined) named.after.add(`action\0${c.added}`); }
  const read = (e) => { e.recorded = entryText(e); Object.assign(e, e.plain); delete e.plain; };
  const bFree = bOpen.filter((e) => e.plain && !named.before.has(key(e)));
  const aFree = aOpen.filter((e) => e.plain && !named.after.has(key(e)));
  // the open entries by text, to take a partner from: one whose value (`canon`, its values as the calls that made
  // them) differs is no partner, though the names match (a helper's `res` given another response)
  const index = (es) => { const m = new Map(); for (const e of es) (m.get(key(e)) || m.set(key(e), []).get(key(e))).push(e); return m; };
  const aIdx = index(aOpen); const bIdx = index(bOpen);
  // `x`, read with the helper's names, against `y`: where `y` holds a helper's name as another name of its own test
  // (`const res = r2`), that must be the name the helper was given (`r1` is no partner of `res` holding `r2`)
  // and a name the test declared or reassigned as a name or a chain must last have been given that very text (one it
  // reassigned to anything else is no partner); and where both readings by value
  // (`canon`) part where each writes a literal (`api.get("/x")`, `api.get("/y")`), the two read other values: a
  // renamed function of the shared layer parts them at a name, never inside a literal
  const rootOf = (t) => (/^[A-Za-z_$][\w$]*/.exec(t) || [t])[0];
  // Positive evidence only: the name holds the very value the helper was given (`probe = await put(…); const badUnit =
  // probe`), or was declared or last assigned as that very text, or both readings by value are the same value
  // (for checks: an action keeps its helper's names as #147 reads them, `f.browser.newContext` as `browser.newContext`)
  const sameValue = (x, y) => x.type !== 'check' || Object.entries(x.aliasOf || {}).every(([n, t]) => {
    const tw = y.twins && y.twins[n];
    if (tw && tw.includes(rootOf(t))) return true;
    if (y.rebound && n in y.rebound) return y.rebound[n] === t;
    return !!(x.canon && y.canon && x.canon.target === y.canon.target && x.canon.expected === y.canon.expected);
  });
  const partner = (idx, k, e) => { const q = idx.get(k); const i = q ? q.findIndex((y) => y !== e && sameValue(e, y)) : -1; return i < 0 ? null : q.splice(i, 1)[0]; };
  const bothPlain = (x, y) => sameValue(x, y) && sameValue(y, x);
  const drop = (idx, e) => { const q = idx.get(key(e)); const i = q ? q.indexOf(e) : -1; if (i >= 0) q.splice(i, 1); };
  // before read with the helper's names against an after as recorded, or one a claim names
  for (const e of bFree) { const k = plainKey(e); if (partner(aIdx, k, e) || named.before.has(k)) { drop(bIdx, e); read(e); } }
  // after read with the helper's names against a before as recorded, or one a claim names
  for (const e of aFree.filter((x) => x.plain)) { const k = plainKey(e); if (partner(bIdx, k, e) || named.after.has(k)) { drop(aIdx, e); read(e); } }
  // both read with the helper's names (one helper, called with other names before and after)
  const bPlain = new Map();
  for (const e of bFree.filter((x) => x.plain)) { const k = plainKey(e); (bPlain.get(k) || bPlain.set(k, []).get(k)).push(e); }
  for (const e of aFree.filter((x) => x.plain)) {
    const q = bPlain.get(plainKey(e)); const i = q ? q.findIndex((y) => bothPlain(y, e)) : -1;
    if (i >= 0) { read(q.splice(i, 1)[0]); read(e); }
  }
}

/** Do the two checks' readings by value part inside a literal both write there (another path, another id, another body)? */
function partInLiteral(x, y) {
  if (!x.canon || !y.canon) return false;
  for (const f of ['target', 'expected']) {
    const a = x.canon[f]; const b = y.canon[f];
    if (a === b) continue;
    let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
    if (inLiteral(a, i) && inLiteral(b, i)) return true;
  }
  return false;
}

/** Is position `i` of a reading inside a string (an odd number of unescaped quotes before it) or a number? */
function inLiteral(t, i) {
  let q = 0;
  for (let k = 0; k < i; k++) if (t[k] === '"' && t[k - 1] !== '\\') q++;
  if (q % 2 === 1) return true;
  // a number: digits (and a point) back to a character no name holds
  let k = i; while (k > 0 && /[\d.]/.test(t[k - 1])) k--;
  return /\d/.test(t[i] || '') && !/[\w$]/.test(t[k - 1] || '');
}

/**
 * A check whose subject or expected value a refactor reaches another way (a helper given `await api.get(PATH)` checks
 * `probe.status`; the refactor reads the same answer from a helper that returns it, `reads.list.status`) is the same
 * check when both are the same value checked the same way: each check carries that reading (`canon`, its values
 * written as the calls that made them), and a check with no partner as recorded is paired by it. Only checks no
 * claim names, both sides read so, and only where at least one of the two reads differently from its text.
 */
function settleValues(bEntries, aEntries, claims, ids) {
  const isCheck = (e) => e.type === 'check';
  if (!bEntries.some((e) => isCheck(e) && e.canon) && !aEntries.some((e) => isCheck(e) && e.canon)) return;
  const bag = (es) => { const m = new Map(); for (const e of es) m.set(e.text, (m.get(e.text) || 0) + 1); return m; };
  const take = (m, k) => { const n = m.get(k) || 0; if (n) m.set(k, n - 1); return n > 0; };
  const bChecks = bEntries.filter(isCheck); const aChecks = aEntries.filter(isCheck);
  const reading = (e) => (e.canon ? e.canon.text : e.text);
  // the same text of the same value first: a text that several values share (`probe.status` in two helpers) is
  // paired with the check of its own value, not the first of that text
  const both = (e) => `${e.text}\0${reading(e)}`;
  const aExact = bag(aChecks.map((e) => ({ text: both(e) }))); const bExact = bag(bChecks.map((e) => ({ text: both(e) })));
  const bRest = bChecks.filter((e) => !take(aExact, both(e)));
  const aRest = aChecks.filter((e) => !take(bExact, both(e)));
  const mine = (c) => !c.test || ids.includes(c.test);
  const namedB = new Set((claims.checks || []).filter(mine).map((c) => c.before));
  const namedA = new Set((claims.checks || []).filter(mine).flatMap((c) => c.after || []));
  // then the same value under another text; what is left keeps its text for the pairing that follows
  const bOpen = bRest.filter((e) => !namedB.has(e.text));
  const aOpen = aRest.filter((e) => !namedA.has(e.text));
  const byReading = new Map();
  for (const e of aOpen) (byReading.get(reading(e)) || byReading.set(reading(e), []).get(reading(e))).push(e);
  // a pair so found is the same check: the one after the edit is read as its partner before it (what the reader sees
  // stays the text the test was recorded with)
  for (const e of bOpen) {
    const q = byReading.get(reading(e));
    if (!q || !q.length) continue;
    const a = q.shift();
    a.recorded = a.text;
    for (const f of ['text', 'target', 'expected']) a[f] = e[f];
    delete a.canon;
  }
}

const NOT_FOLLOWED = /\(not followed: [^)]*\)$/;

/** Does an action run inside the function a not-followed call stopped in (the innermost helper on its way, or the callee it names)? */
function recursesThroughAction(e, entries) {
  const inner = e.via[e.via.length - 1];
  const m = /^call:([\w$.]+) \(not followed/.exec(e.text);
  const names = [inner, m && m[1] !== 'function' ? m[1] : null].filter(Boolean);
  return entries.some((x) => x.type === 'action' && x.via.some((v) => names.includes(v)));
}

/**
 * A check a helper made on its own parameter (`probe.status` in `expectRefused(probe, …)`), inlined at the call into a
 * check on the caller's name for the same value (`answer.status`): the subject's leading name is the helper's, so it may
 * differ where the old check ran in a helper, the new one does not run in that helper, and the rest of the target is
 * the same text (the same property reads, calls and literals).
 */
export function inlinedSubject(x, y) {
  const via = x.via || [];
  if (!via.length || (y.via || []).includes(via.at(-1))) return false;
  const lead = /^(expr:)([A-Za-z_$][\w$]*)(?=\??\.|$)/;
  const a = String(x.target).match(lead); const b = String(y.target).match(lead);
  if (!a || !b || a[2] === b[2] || KEYWORDS.has(a[2]) || KEYWORDS.has(b[2])) return false;
  return String(x.target).slice(a[0].length) === String(y.target).slice(b[0].length);
}
/**
 * A claimed counterpart that reads its value under another name (`former.id` for `on.former.id`): the same expression
 * but for those names (sameShape), checked the same way, as strictly, with the same expected value. That the two
 * names hold one value is what the claim states and the reviewer checks.
 */
const renamedOperand = (x, y) => (sameShape(x.target, y.target) || inlinedSubject(x, y)) && y.family === x.family && y.negated === x.negated && y.expected === x.expected && y.strength >= x.strength;

/** Does the weaker check `a` follow from the stronger check `b` (same family and target)? */
function implied(b, a) {
  if (a.negated !== b.negated) return false;
  if (a.expected === '*') return true;
  if (b.family === 'count') {
    const n = Number(b.expected);
    const m = /^(>=|<=|>|<)(-?\d+)$/.exec(a.expected);
    if (!Number.isFinite(n) || !m) return false;
    const k = Number(m[2]);
    return m[1] === '>' ? n > k : m[1] === '>=' ? n >= k : m[1] === '<' ? n < k : n <= k;
  }
  const bs = unquote(b.expected); const as = unquote(a.expected);
  return bs !== null && as !== null && bs.includes(as);
}

function pairTests(before, after, claims, problems, review) {
  const pairs = [];
  const usedAfter = new Map(); // after key → before key
  const left = new Set(before.tests.map((t) => t.key));
  const afterBy = new Map(after.tests.map((t) => [t.key, t]));
  const take = (b, as, how) => {
    for (const a of as) {
      if (usedAfter.has(a.key)) { problems.push({ kind: 'tests-merged', test: b.key, text: `${b.key} and ${usedAfter.get(a.key)} both end in ${a.key}`, detail: 'two tests may not become one: each keeps its own test' }); return false; }
    }
    for (const a of as) usedAfter.set(a.key, b.key);
    left.delete(b.key);
    pairs.push({ before: b, after: as, how });
    return true;
  };
  // stated first: a claim names what the titles cannot show
  for (const c of claims.tests || []) {
    const b = before.tests.find((t) => t.key === c.from || t.title === c.from || t.id === c.from);
    const as = (c.to || []).map((k) => afterBy.get(k) || after.tests.find((t) => t.title === k || t.id === k));
    if (!b || !as.length || as.some((x) => !x)) { problems.push({ kind: 'claim-refused', test: c.from, text: `test claim ${c.from} → ${(c.to || []).join(', ')}`, detail: 'the claim names a test that is not in the record' }); continue; }
    if (take(b, as, as.length > 1 ? 'split' : 'renamed')) review.push({ kind: as.length > 1 ? 'test-split' : 'test-renamed', test: b.key, text: `${b.key} → ${as.map((x) => x.key).join(', ')}`, reason: c.reason || '' });
  }
  for (const b of before.tests) {
    if (!left.has(b.key)) continue;
    const a = (b.id && after.tests.find((t) => t.id === b.id && !usedAfter.has(t.key)))
      || after.tests.find((t) => !usedAfter.has(t.key) && t.key === b.key)
      || after.tests.find((t) => !usedAfter.has(t.key) && stripId(t.title) === stripId(b.title) && stripId(b.title) !== '');
    if (!a) continue;
    take(b, [a], 'same');
    // the id held the pair together while the words changed: the title is what a red run reports
    if (stripId(a.title) !== stripId(b.title)) review.push({ kind: 'test-retitled', test: b.key, text: `"${stripId(b.title)}" → "${stripId(a.title)}"`, reason: 'the title names what the test proves: a refactor keeps it, or the claims say why it changed' });
  }
  for (const k of left) {
    const b = before.tests.find((t) => t.key === k);
    problems.push({ kind: 'test-dropped', test: k, text: `${k} (${b.title})`, detail: 'the test is not in the file after the edit; a retitled or split test is stated as a claim, a merged or deleted one is refused' });
  }
  const added = after.tests.filter((t) => !usedAfter.has(t.key));
  for (const a of added) review.push({ kind: 'test-added', test: a.key, text: `${a.key} (${a.title})`, reason: 'new coverage is not part of a refactor: say where the test came from' });
  return pairs;
}

/**
 * Compares two records of one file. `claims` is the author's claims object, `plan` the suite plan (optional),
 * `resolveRef` turns a repository reference (`Page.element`) into the canonical target of the after tree.
 */
export function compareRecords(before, after, { claims = {}, plan = null, resolveRef = () => null } = {}) {
  // the checks claims that answered an old check (in some test): the others are reported unused
  const claimsAnswered = new Set();
  const problems = [];
  const review = [];
  const usedClaims = [];
  for (const p of [...before.problems, ...after.problems]) problems.push({ kind: p.kind, test: null, text: p.text, detail: 'the file must be readable before and after the edit' });

  // stated selector equivalences, applied to the before record
  const targetMap = new Map();
  for (const c of claims.targets || []) {
    const to = resolveRef(c.to) || (/^[\w$]+\.[\w$]+$/.test(c.to) ? `repo=${c.to}` : c.to);
    targetMap.set(c.from, { to, claim: c });
  }
  const mapTarget = (t, testKey) => {
    const m = t && targetMap.get(t);
    if (!m) return t;
    if (!usedClaims.some((u) => u.kind === 'target' && u.from === m.claim.from)) { usedClaims.push({ kind: 'target', from: m.claim.from, to: m.claim.to, reason: m.claim.reason || '' }); review.push({ kind: 'target-claim', test: testKey, text: `${m.claim.from} is ${m.claim.to}`, reason: m.claim.reason || '' }); }
    return m.to;
  };

  const tests = [];
  for (const pair of pairTests(before, after, claims, problems, review)) {
    const b = pair.before;
    const key = b.key;
    const bEntries = b.entries.map((e) => ({ ...e, target: mapTarget(e.target, key) }));
    const aEntries = pair.after.flatMap((t, ti) => t.entries.map((e) => ({ ...e, part: ti, seq: ti * 100000 + e.seq })));
    settleAliases(bEntries, aEntries, claims, [key, b.id, ...pair.after.map((t) => t.key)]);
    settleValues(bEntries, aEntries, claims, [key, b.id, ...pair.after.map((t) => t.key)]);
    const out = { key, to: pair.after.map((t) => t.key), how: pair.how, matched: [], strengthened: [], added: [], dropped: [], softened: [], changed: [], moved: [], reordered: [], actions: { matched: 0, dropped: [], conditionalDropped: [], added: [], nowConditional: [] } };
    const problem = (kind, text, detail) => problems.push({ kind, test: key, text, detail });

    // test-level standing
    const aMods = new Set(pair.after.flatMap((t) => t.modifiers));
    for (const m of aMods) if (!b.modifiers.includes(m)) problem('test-disabled', `${m} on ${pair.after.map((t) => t.key).join(', ')}`, 'a test that ran before the edit is skipped, expected to fail or conditionally skipped after it');
    const aTags = new Set(pair.after.flatMap((t) => t.tags));
    for (const t of ['@known-defect', '@flaky', '@quarantine']) if (aTags.has(t) && !b.tags.includes(t)) problem('test-requalified', `${t} added`, 'a refactor does not change what a red run of the test means');
    if (b.generated) review.push({ kind: 'generated-test', test: key, text: `${key} was declared from a loop or with a computed title`, reason: 'each generated case needs its own hand-written test: check that none is missing' });
    if (pair.after.some((t) => t.generated)) problem('test-generated', key, 'the test is declared from a loop or with a computed title after the edit');

    // actions
    const aActs = aEntries.filter((e) => e.type === 'action' || e.type === 'opaque');
    const bActs = bEntries.filter((e) => e.type === 'action' || e.type === 'opaque');
    const usedA = new Set();
    const actPair = new Map(); // before seq → after entry
    // identical actions (the same read of the app's API, twice) are paired by their place in the sequence: the longest
    // run the two sequences share in order, so an action added or dropped between them leaves the others their partners.
    // A split test's parts are not one sequence (each may repeat what its checks need, in its own order): it is not
    // aligned. What is left is matched by text, every action first with one as conditional as it was, then with any; the
    // matching never takes an aligned partner. Crossing pairs that could swap partners are uncrossed below
    const aligned = pair.after.length > 1 ? new Map() : alignActions(bActs, aActs);
    // the reads a split no longer performs before the checks it used to: claimed per old test, never a write
    const pastClaims = new Map();
    for (const c of (claims.order || []).filter((c) => c.test === key || c.test === b.id)) {
      const of = bActs.filter((x) => entryText(x) === c.past);
      if (pair.after.length < 2) problems.push({ kind: 'claim-refused', test: key, text: `order: ${c.past}`, detail: 'an order claim is for a split test, where a part no longer performs a read its checks followed; a test that is not split keeps its order' });
      else if (!of.length) problems.push({ kind: 'claim-refused', test: key, text: `order: ${c.past}`, detail: 'the claim names an action that is not in the record before the edit' });
      else if (of.some(isWrite)) problems.push({ kind: 'claim-refused', test: key, text: `order: ${c.past}`, detail: 'the action changes what the application keeps: a check or action that ran after a write keeps running after it' });
      else pastClaims.set(c.past, c);
    }
    const usePast = (t) => { const c = pastClaims.get(t); if (!c) return false; if (!c.used) { c.used = true; usedClaims.push({ kind: 'order', test: key, past: t, reason: c.reason || '' }); review.push({ kind: 'order-claim', test: key, text: `no longer after ${t}`, reason: c.reason || '' }); } return true; };
    const reserved = new Set(aligned.values());
    const find = (pred) => aActs.find((a) => !usedA.has(a) && !reserved.has(a) && pred(a));
    const sameGuard = (p, q) => (p.guards.length > 0) === (q.guards.length > 0);
    // an after action that could stand for a before one: the same text, or the same action on the same target with an
    // expression for its value on either side
    const fits = (x, y) => y.type === x.type && (entryText(y) === entryText(x) || (x.type === 'action' && y.kind === x.kind && y.target === x.target && (/^expr:/.test(String(y.value)) || /^expr:/.test(String(x.value)))));
    const match = new Map();
    for (const x of bActs) {
      const a = aligned.get(x) || find((y) => y.type === x.type && entryText(y) === entryText(x) && sameGuard(x, y));
      if (a) { usedA.add(a); match.set(x, a); }
    }
    for (const x of bActs) {
      if (match.has(x)) continue;
      const a = find((y) => y.type === x.type && entryText(y) === entryText(x)) || (x.type === 'action' ? find((y) => fits(x, y)) : null);
      if (a) { usedA.add(a); match.set(x, a); }
    }
    for (const x of bActs) {
      const txt = entryText(x);
      const a = match.get(x);
      if (a) {
        actPair.set(x.seq, a); out.actions.matched++;
        if (!x.guards.length && a.guards.length) { out.actions.nowConditional.push(txt); problem('action-now-conditional', txt, `it ran every time before the edit and now runs under ${a.guards.join(', ')}${a.via.length ? ` in ${a.via.join(' → ')}` : ''}`); }
        else if (x.guards.length && a.guards.length && !x.via.length && a.via.length) review.push({ kind: 'branch-moved', test: key, text: txt, reason: `the conditional action moved out of the test into ${a.via.join(' → ')}: only a chore around the scenario may live there, and a verb that only this test uses does not clear the branch` });
        continue;
      }
      const claim = (claims.actions || []).find((c) => (c.test === key || c.test === b.id || !c.test) && c.dropped === txt);
      if (claim) { usedClaims.push({ kind: 'action', test: key, dropped: txt, reason: claim.reason || '' }); review.push({ kind: 'action-dropped-claim', test: key, text: txt, reason: claim.reason || '' }); out.actions.dropped.push(txt); continue; }
      if (x.guards.length) { out.actions.conditionalDropped.push(txt); review.push({ kind: 'conditional-action-dropped', test: key, text: txt, reason: `it ran only under ${x.guards.join(', ')} before the edit and is gone: check the scenario does not need it` }); continue; }
      out.actions.dropped.push(txt);
      problem(x.type === 'opaque' ? 'call-dropped' : 'action-dropped', txt, 'an action the test always performed is gone; state why in the claims (actions) or put it back');
    }
    // pairs that cross (two actions in one order before the edit, their partners in the other order in one part after it)
    // are uncrossed where an equally good pairing exists: two actions swap partners when each still stands for the other,
    // both partners run every time or neither does, and the swap keeps as many exact-text pairs; an action takes an
    // unpaired copy of its partner instead. A change is kept only when it lowers the crossings the order check counts
    // (an action that runs every time, paired with one that does), then all crossings. What is dropped, added or now
    // conditional stays the same, and a true reorder (no such pairing keeps the order) still shows
    const paired = bActs.filter((x) => actPair.has(x.seq));
    const at = new Map(paired.map((x, i) => [x, i]));
    {
      const checked = (x) => x.type === 'action' && !x.guards.length && !actPair.get(x.seq).guards.length;
      // the crossings that involve the given actions, [counted by the order check, all]
      const crossings = (xs) => {
        let c = 0; let t = 0;
        for (const x of xs) for (const z of paired) {
          if (z === x || (xs.includes(z) && at.get(z) < at.get(x))) continue;
          const [p, q] = x.seq < z.seq ? [x, z] : [z, x];
          const ap = actPair.get(p.seq); const aq = actPair.get(q.seq);
          if (ap.part === aq.part && ap.seq > aq.seq) { t++; if (checked(p) && checked(q)) c++; }
        }
        return [c, t];
      };
      const less = (u, v) => u[0] < v[0] || (u[0] === v[0] && u[1] < v[1]);
      const exact = (p, q) => (entryText(p) === entryText(q) ? 1 : 0);
      // only the crossings the order check counts change the result: the work stops once none is left, and within a
      // budget (a pathological test keeps the best pairing found)
      let left = 0;
      for (let i = 0; i < paired.length; i++) for (let j = i + 1; j < paired.length; j++) {
        const ap = actPair.get(paired[i].seq); const aq = actPair.get(paired[j].seq);
        if (ap.part === aq.part && ap.seq > aq.seq && checked(paired[i]) && checked(paired[j])) left++;
      }
      // first only changes that lower the checked crossings; the tie-break on all crossings (which may open the way to
      // such a change) only when none is left, and back to the first as soon as one lowers them. Both share one budget
      // of work (the scans, each candidate and each evaluation charged); when it runs out with crossings left, the order
      // check reads whichever of this pairing and the plain text pairing (first match) crosses less
      let work = 30_000_000;
      const pass = (tie) => {
        const keep = (before, after) => {
          const ok = tie ? less(after, before) : after[0] < before[0];
          if (ok) left += after[0] - before[0];
          return ok ? (after[0] < before[0] ? 'lowered' : 'tied') : null;
        };
        let changed = null;
        const stop = () => left === 0 || work <= 0 || (tie && changed === 'lowered');
        const cross = (xs) => { work -= paired.length * xs.length; return crossings(xs); };
        // a change that lowers the checked crossings moves an action in one of them: only those are tried first
        const inChecked = new Set();
        if (!tie) work -= (paired.length * paired.length) / 2;
        if (!tie && work > 0) for (let i = 0; i < paired.length; i++) for (let j = i + 1; j < paired.length; j++) {
          const ap = actPair.get(paired[i].seq); const aq = actPair.get(paired[j].seq);
          if (ap.part === aq.part && ap.seq > aq.seq && checked(paired[i]) && checked(paired[j])) { inChecked.add(paired[i]); inChecked.add(paired[j]); }
        }
        const tried = tie ? paired : paired.filter((x) => inChecked.has(x));
        for (const p of tried) for (const q of paired) {
          if (--work <= 0 || stop()) break;
          if (p === q || ((tie || inChecked.has(q)) && at.get(q) < at.get(p))) continue;
          const [x, y] = at.get(p) < at.get(q) ? [p, q] : [q, p];
          const ax = actPair.get(x.seq); const ay = actPair.get(y.seq);
          if (ax.part === ay.part && ax.seq < ay.seq) continue;
          if (!sameGuard(ax, ay) || !fits(x, ay) || !fits(y, ax) || exact(x, ay) + exact(y, ax) < exact(x, ax) + exact(y, ay)) continue;
          const c0 = cross([x, y]); actPair.set(x.seq, ay); actPair.set(y.seq, ax);
          const k = keep(c0, cross([x, y]));
          if (k) changed = changed === 'lowered' ? changed : k; else { actPair.set(x.seq, ax); actPair.set(y.seq, ay); }
        }
        for (const x of tried) {
          if (stop()) break;
          const ax = actPair.get(x.seq);
          for (const u of aActs) {
            if (--work <= 0) break;
            if (usedA.has(u) || u.part !== ax.part || !sameGuard(u, ax) || entryText(u) !== entryText(ax) || !fits(x, u)) continue;
            const c0 = cross([x]); actPair.set(x.seq, u);
            const k = keep(c0, cross([x]));
            if (k) { usedA.delete(ax); usedA.add(u); changed = changed === 'lowered' ? changed : k; break; }
            actPair.set(x.seq, ax);
          }
        }
        return changed;
      };
      while (left > 0 && work > 0) {
        if (pass(false)) continue;
        if (work <= 0 || !pass(true)) break;
      }
      if (left > 0 && work <= 0) {
        // the plain pairing: each action the first of its partners' kind (as conditional as its current partner), as the
        // pairing before the alignment did, among the same partners; it decides the order check only, where it crosses less
        // two readings, with and without the current partner's text as a tier; only one that pairs every action, keeps
        // each guard and keeps as many exact-text pairs as the current pairing is read, the one that crosses least
        const plainBy = (partnerText) => { const plain = new Map(); const taken = new Set();
        for (const x of paired) {
          const g = actPair.get(x.seq);
          const free = (v) => usedA.has(v) && !taken.has(v) && sameGuard(v, g);
          const y = aActs.find((v) => free(v) && v.type === x.type && entryText(v) === entryText(x)) || (partnerText && aActs.find((v) => free(v) && entryText(v) === entryText(g) && fits(x, v))) || aActs.find((v) => free(v) && fits(x, v));
          if (y) { taken.add(y); plain.set(x.seq, y); }
        } return plain; };
        const checkedIn = (m) => {
          const xs = paired.filter((x) => m.has(x.seq) && x.type === 'action' && !x.guards.length && !m.get(x.seq).guards.length);
          let c = 0;
          for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) { const p = m.get(xs[i].seq); const q = m.get(xs[j].seq); if (p.part === q.part && p.seq > q.seq) c++; }
          return c;
        };
        // the same paired actions after the edit, each as conditional as its partner is now: nothing it reads hides an
        // action that is added or became conditional
        const exactN = (get) => paired.reduce((n, x) => n + (entryText(get(x)) === entryText(x) ? 1 : 0), 0); const ex0 = exactN((x) => actPair.get(x.seq));
        const full = (m) => paired.every((x) => m.has(x.seq) && sameGuard(m.get(x.seq), actPair.get(x.seq))) && exactN((x) => m.get(x.seq)) >= ex0;
        const cands = [plainBy(true), plainBy(false)].filter(full).map((m) => [m, checkedIn(m)]).sort((p, q) => p[1] - q[1]);
        if (cands.length && cands[0][1] < left) for (const [k, v] of cands[0][0]) actPair.set(k, v);
      }
      // a split whose parts each replay a run of the test in order, with identical actions in several parts: the
      // pairing by text can leave crossings no swap removes (a read paired with the copy in the part that never
      // performs the write it followed). Each part aligned with the test in order (alignSplit) is read instead where
      // it pairs every action the same way (an exact-text partner, as conditional) and crosses less; an action no
      // part can keep in order keeps its partner, so a true reorder still shows
      if (left > 0 && pair.after.length > 1) {
        const al = alignSplit(paired, aActs, pair.after.length);
        const m = new Map(); const taken = new Set(al.values());
        let ok = true;
        for (const x of paired) {
          const cur = actPair.get(x.seq);
          let y = al.get(x);
          if (!y) y = !taken.has(cur) ? cur : aActs.find((v) => !taken.has(v) && v.type === cur.type && entryText(v) === entryText(cur) && sameGuard(v, cur));
          if (!y || !sameGuard(y, cur) || entryText(y) !== entryText(x) && entryText(cur) === entryText(x)) { ok = false; break; }
          taken.add(y); m.set(x.seq, y);
        }
        const crossed = (get) => {
          const xs = paired.filter((x) => x.type === 'action' && !x.guards.length && !get(x).guards.length);
          let c = 0;
          for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) { const p = get(xs[i]); const q = get(xs[j]); if (p.part === q.part && p.seq > q.seq) c++; }
          return c;
        };
        if (ok && crossed((x) => m.get(x.seq)) < crossed((x) => actPair.get(x.seq))) {
          for (const x of paired) { usedA.delete(actPair.get(x.seq)); }
          for (const [k, v] of m) { actPair.set(k, v); usedA.add(v); }
        }
      }
    }
    // what the test does now and did not before: a navigation or reload between an action and its check, or the
    // same action once more, changes what the checks see; anything else is the reviewer's to read
    const split = pair.after.length > 1;
    for (const a of aActs) {
      if (usedA.has(a)) continue;
      const txt = entryText(a);
      out.actions.added.push(txt);
      const repeat = bActs.some((x) => entryText(x) === txt);
      if (split && repeat) continue; // each part of a split test repeats what its checks need
      const claim = (claims.actions || []).find((c) => (c.test === key || c.test === b.id) && c.added === txt);
      if (claim) { usedClaims.push({ kind: 'action', test: key, added: txt, reason: claim.reason || '' }); review.push({ kind: 'action-added-claim', test: key, text: txt, reason: claim.reason || '' }); continue; }
      if (a.type === 'action' && ['navigateTo', 'refresh', 'backOrForward'].includes(a.kind)) problem('action-added', txt, 'a navigation or reload the test did not have puts a fresh page between an action and its checks, so a check can pass whatever the action did; take it out, or state in the claims (actions, added) why the scenario has it');
      else if (repeat) problem('action-added', txt, 'the test performs this action once more than before the edit; take it out, or state in the claims (actions, added) why');
      else review.push({ kind: 'action-added', test: key, text: txt, reason: 'the test performs an action it did not before: it must not stand between an action and the check of its outcome' });
    }
    // the actions the test always performed keep their order
    const lastAt = new Map(); // part → the actions kept in order so far
    for (const x of bActs) {
      const a = actPair.get(x.seq);
      if (x.type !== 'action' || x.guards.length || !a || a.guards.length) continue;
      const kept = lastAt.get(a.part) || lastAt.set(a.part, []).get(a.part);
      const prev = kept.at(-1);
      if (!prev || a.seq >= prev.seq) { kept.push({ seq: a.seq, txt: entryText(x), read: !isWrite(x) }); continue; }
      // it moved before every one of these, not only the latest: an order claim excuses a read, and only where each of
      // them is a claimed read (a claimed visit after a save says nothing of the save)
      const passed = kept.filter((k) => k.seq > a.seq);
      const held = isWrite(x) ? prev : passed.findLast((k) => !k.read || !pastClaims.has(k.txt));
      if (held) problem('action-reordered', entryText(x), `it ran after "${held.txt}" before the edit and runs before it now`);
      else for (const k of passed) usePast(k.txt);
    }

    // checks
    const aChecks = aEntries.filter((e) => e.type === 'check');
    const bChecks = bEntries.filter((e) => e.type === 'check');
    const used = new Set();
    const free = (pred, among = aChecks) => among.filter((a) => !used.has(a) && pred(a)).sort((x, y) => (x.guards.length - y.guards.length) || (x.via.length - y.via.length) || (x.seq - y.seq));
    // the checks after the edit by family and target: a file of thousands of checks is paired in reasonable time
    const byKey = new Map();
    for (const a of aChecks) { const k = `${a.family}\0${a.target}`; (byKey.get(k) || byKey.set(k, []).get(k)).push(a); }
    const sameKey = (x) => byKey.get(`${x.family}\0${x.target}`) || [];
    // every action the check followed is still before it, in the same test (a split test repeats what its checks need)
    // the first position of each action in each part of the test after the edit, read once (the pairing asks often)
    const firstAt = new Map();
    for (const y of aActs) {
      const m = firstAt.get(y.part) || firstAt.set(y.part, new Map()).get(y.part);
      const t = entryText(y);
      if (!m.has(t) || y.seq < m.get(t)) m.set(t, y.seq);
    }
    const anyPart = new Set(aActs.map(entryText));
    const prior = new Map(); // before check → the unconditional actions it followed, as text, in order
    const priorOf = (x) => {
      if (!prior.has(x)) prior.set(x, bActs.filter((act) => act.seq < x.seq && act.type === 'action' && !act.guards.length).map(entryText).filter((t) => anyPart.has(t))); // gone altogether: reported as a dropped action
      return prior.get(x);
    };
    // the latest of those first positions in a part: a counterpart after it ran after every one of them
    const latest = new Map();
    const orderOk = (x, a, record = false) => {
      const m = firstAt.get(a.part) || new Map();
      const k = `${x.seq}:${a.part}`;
      if (!latest.has(k)) latest.set(k, priorOf(x).reduce((n, t) => Math.max(n, m.has(t) ? m.get(t) : Infinity), -Infinity));
      if (a.seq > latest.get(k)) return null;
      const late = priorOf(x).filter((t) => !(m.has(t) && m.get(t) < a.seq));
      if (!late.length) return null;
      // an order claim excuses a check on a value the test holds (expect), never one that reads the page the action opened
      return late.find((t) => !pastClaims.has(t) || x.family !== 'expect') ?? (record ? (late.forEach(usePast), null) : null);
    };
    // the counterpart that holds every rule below: still after its actions, no more conditional, not moved into a verb
    const clean = (x, a) => !orderOk(x, a) && !(!x.guards.length && a.guards.length) && !(!x.via.length && a.via.length);
    // A check that repeats (the same toast after each save) has as many counterparts as it has occurrences. They are
    // paired in order of position, preferring one that holds the rules and is as conditional as the check was, so
    // an unchanged file pairs every check with itself. Each pair is still held to every rule by accept(): only when
    // no counterpart holds them does the first by the old preference (least conditional, shallowest) take the problem.
    const pick = (x, cands) => {
      const fits = cands.filter((a) => clean(x, a));
      if (!fits.length) return cands[0];
      const like = (a) => ((a.guards.length > 0) === (x.guards.length > 0) ? 0 : 1);
      return fits.sort((p, q) => (like(p) - like(q)) || (p.seq - q.seq))[0];
    };
    const ownerOf = new Map(); // after check → the before check it was accepted for
    // a check paired with a copy that runs too early takes the copy an earlier identical check holds, where that copy
    // runs late enough for it and its own copy holds every rule for the earlier one (two identical checks, one before an
    // action and one after it, paired the other way round by position)
    const swapFor = (x, a) => {
      for (const [y, w] of ownerOf) {
        if (y.text !== a.text || y.family !== a.family || y.target !== a.target || y.expected !== a.expected || y.negated !== a.negated || y.strength !== a.strength || y.guards.length !== a.guards.length || y.via.length !== a.via.length) continue;
        if (clean(w, y) && clean(x, y) && clean(w, a)) { ownerOf.set(a, w); ownerOf.set(y, x); return y; }
      }
      return null;
    };
    const accept = (x, a, how) => {
      used.add(a);
      if (orderOk(x, a)) { const y = swapFor(x, a); if (y) a = y; }
      ownerOf.set(a, x);
      const late = orderOk(x, a, true);
      if (late) { out.reordered.push(x.text); problem('check-reordered', x.text, `it ran after "${late}" before the edit and no longer does in its test`); return; }
      if (!x.guards.length && a.guards.length) { out.softened.push(x.text); problem('check-now-conditional', x.text, `it ran every time before the edit and now runs under ${a.guards.join(', ')}${a.via.length ? ` in ${a.via.join(' → ')}` : ''}`); return; }
      if (x.guards.length && a.guards.length && !x.via.length && a.via.length) { out.softened.push(x.text); problem('check-branch-moved', x.text, `the conditional check moved out of the test into ${a.via.join(' → ')}: a verb never holds the scenario's outcome, and moving a branch does not clear it`); return; }
      if (!x.via.length && a.via.length) { out.moved.push(x.text); problem('check-moved', x.text, `the check left the test body for ${a.via.join(' → ')}: a check the test held stays in the test, where the reader sees it (a verb may check its own effect as well, never instead)`); return; }
      if (how === 'stronger' || (x.guards.length && !a.guards.length)) out.strengthened.push(`${x.text}  →  ${a.text}`);
      else out.matched.push(x.text);
    };
    const claimTaken = new Set();
    for (const x of bChecks) {
      const same = (a) => a.family === x.family && a.target === x.target;
      let a = pick(x, free((y) => same(y) && y.negated === x.negated && y.expected === x.expected && y.strength >= x.strength, sameKey(x)));
      if (a) { accept(x, a, a.strength > x.strength ? 'stronger' : 'same'); continue; }
      a = free((y) => same(y) && y.strength < x.strength && implied(x, y), sameKey(x))[0];
      if (a) { used.add(a); out.softened.push(`${x.text}  →  ${a.text}`); problem('check-softened', x.text, `the check after the edit is weaker: ${a.text}`); continue; }
      a = free((y) => y.target === x.target && y.family === 'presence' && y.expected === '"visible"' && isValueFamily(x.family) && !x.negated)[0];
      if (a && !free((y) => same(y)).length) { used.add(a); out.softened.push(`${x.text}  →  ${a.text}`); problem('check-softened', x.text, `a specific check became a presence check: ${a.text}`); continue; }
      // each claim answers for one old check: two identical old checks take two claims (a claim may name the old
      // check's line to say which)
      const claim = (claims.checks || []).find((c) => !claimTaken.has(c) && (c.test === key || c.test === b.id || !c.test) && c.before === x.text && (c.line == null || Number(c.line) === x.line));
      // a claim that would fit but already answers an earlier identical check: this check needs its own
      if (!claim && (claims.checks || []).some((c) => claimTaken.has(c) && (c.test === key || c.test === b.id || !c.test) && c.before === x.text)) {
        problem('claim-refused', x.text, 'its claim already answers an earlier identical check: each old check needs its own claim (give "line" to say which)');
        out.dropped.push(x.text);
        continue;
      }
      if (claim) {
        claimTaken.add(claim); claimsAnswered.add(claim);
        const afters = (claim.after || []).map((t) => aChecks.find((y) => !used.has(y) && y.text === t));
        if (!afters.length || afters.some((y) => !y)) problem('claim-refused', x.text, `the claim names a check that is not in the record after the edit: ${(claim.after || []).join(' | ')}`);
        else if (!BLIND(x)) problem('claim-refused', x.text, 'the check before the edit is readable from the code, so the comparison decides, not a claim: write its counterpart with a literal or an exported constant the comparison can read');
        else if (!x.guards.length && afters.some((y) => y.guards.length)) problem('check-now-conditional', x.text, 'the claimed counterpart runs under a condition');
        else if (afters.some((y) => (y.target !== x.target && !renamedOperand(x, y)) || (x.family !== 'presence' && (y.family === 'presence' || y.strength < 2)))) problem('claim-refused', x.text, 'a claimed counterpart checks the same element, and a value where the old check checked a value; under another name only as the same call with the same expected value');
        else { for (const y of afters) used.add(y); usedClaims.push({ kind: 'check', test: key, before: x.text, after: claim.after, reason: claim.reason || '' }); review.push({ kind: 'check-claim', test: key, text: `${x.text}  →  ${claim.after.join(' | ')}`, reason: claim.reason || '' }); out.matched.push(x.text); continue; }
        out.dropped.push(x.text);
        continue;
      }
      a = free((y) => same(y))[0];
      if (a) { used.add(a); out.changed.push(`${x.text}  →  ${a.text}`); problem('check-changed', x.text, `the expected value or its direction changed: ${a.text}`); continue; }
      out.dropped.push(x.text);
      problem('check-dropped', x.text, 'no check after the edit covers it');
    }
    for (const a of aChecks) if (!used.has(a)) out.added.push(a.text);
    if (pair.after.length > 1) pair.after.forEach((t, ti) => { if (!aChecks.some((c) => c.part === ti)) problem('split-without-check', t.key, 'a part of a split test checks nothing: every test of a split holds the checks of its own case'); });

    // what the test now reaches outside itself
    if (plan) {
      const planned = new Set((plan.shared || []).filter((s) => s.kind === 'verb' || s.kind === 'fixture').map((s) => (s.kind === 'fixture' ? `fixture:${s.name}` : s.name)));
      const holds = new Map((plan.shared || []).map((s) => [s.kind === 'fixture' ? `fixture:${s.name}` : s.name, s.holds || null]));
      const helpers = after.helpers || {};
      const beforeVia = new Set(bEntries.flatMap((e) => e.via));
      // a planned piece by its own name, or a method of a planned fixture (`fixture:<name>.<method>`)
      const pieceOf = (v) => { if (planned.has(v)) return v; const m = /^(fixture:[^.]+)\./.exec(v); return m && planned.has(m[1]) ? m[1] : null; };
      const seen = new Set();
      for (const e of aEntries) for (const v of e.via) {
        // what a planned piece calls is the piece: it was decided in the plan and reviewed with the shared layer
        if (pieceOf(v)) break;
        if (['beforeEach', 'afterEach', 'beforeAll', 'afterAll'].includes(v) || seen.has(v)) continue;
        seen.add(v);
        if (beforeVia.has(v)) continue;
        const h = helpers[v];
        if (h && h.file === after.file) { if (h.tests < 2) problem('single-use-helper', v, 'a helper in the spec file that only this test calls: write its steps in the test (a helper is for a chore two tests of the file share)'); continue; }
        problem('unplanned-helper', v, 'the test now goes through a verb, fixture or helper the suite plan does not have: shared pieces are decided once, in the plan');
      }
      for (const e of aEntries) {
        // a call the reader did not follow (a recursive helper the piece reaches, a client's `maskSecrets`) marks where
        // the record stops, not a step the piece takes: its guards are that helper's own. Not where the recursion
        // performs an action (a retry that calls itself): that is the branch the plan must declare
        if (e.type === 'opaque' && e.recursive && NOT_FOLLOWED.test(e.text) && !recursesThroughAction(e, aEntries)) continue;
        const v = e.via.map(pieceOf).find(Boolean);
        if (v && e.guards.length && !holds.get(v) && !seen.has(`g:${v}`)) { seen.add(`g:${v}`); problem('undeclared-branch', v, `the plan says ${v} holds no branch, retry or poll, and "${entryText(e)}" runs under ${e.guards.join(', ')} inside it`); }
      }
    }
    tests.push(out);
  }

  const unused = [];
  for (const c of claims.targets || []) if (!usedClaims.some((u) => u.kind === 'target' && u.from === c.from)) unused.push(`target ${c.from}`);
  for (const c of claims.actions || []) if (!usedClaims.some((u) => u.kind === 'action' && (c.dropped !== undefined ? u.dropped === c.dropped : u.added === c.added))) unused.push(`action ${c.dropped !== undefined ? c.dropped : `added ${c.added}`}`);
  // a checks claim that answered no old check (an extra one, a wrong or repeated line) is unused
  for (const c of claims.checks || []) if (!claimsAnswered.has(c)) unused.push(`check ${c.before}${c.line != null ? ` (line ${c.line})` : ''}`);

  const sum = (f) => tests.reduce((n, t) => n + f(t), 0);
  return {
    ok: problems.length === 0,
    file: after.file,
    summary: {
      tests: tests.length, matched: sum((t) => t.matched.length), strengthened: sum((t) => t.strengthened.length), added: sum((t) => t.added.length),
      dropped: sum((t) => t.dropped.length), softened: sum((t) => t.softened.length), changed: sum((t) => t.changed.length), reordered: sum((t) => t.reordered.length),
      actionsDropped: sum((t) => t.actions.dropped.length), problems: problems.length, review: review.length,
    },
    tests, problems, review, claims: { used: usedClaims, unused },
  };
}

/** The comparison as lines a person reads. */
export function renderComparison(r) {
  const out = [`assertion record: ${r.file}: ${r.ok ? 'nothing dropped or softened' : `${r.problems.length} problem(s)`}; ${r.summary.tests} test(s), ${r.summary.matched} check(s) matched, ${r.summary.strengthened} strengthened, ${r.summary.added} added`];
  for (const p of r.problems) out.push(`[${p.kind}] ${p.test ?? r.file}: ${p.text}\n→ ${p.detail}`);
  for (const t of r.tests) {
    for (const x of t.strengthened) out.push(`  stronger  ${t.key}: ${x}`);
    for (const x of t.added) out.push(`  added     ${t.key}: ${x}`);
    for (const x of t.actions.added) out.push(`  added action ${t.key}: ${x}`);
  }
  for (const v of r.review) out.push(`  to review [${v.kind}] ${v.test ?? ''}: ${v.text}${v.reason ? ` (${v.reason})` : ''}`);
  for (const u of r.claims.unused) out.push(`  unused claim: ${u}`);
  return out.join('\n');
}
