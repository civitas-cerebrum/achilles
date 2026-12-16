#!/usr/bin/env node
// cli/compliance-refactor.mjs — the mechanical checks of the refactor-suite workflow
// (skills/achilles-orchestrator/workflows/refactor-suite.md). No AI is involved in any of them.
//
//   compliance-refactor ledger [specs…] [--out <ledger.json>]
//       every test of the suite as action and check lines, and what repeats: step sequences two or more tests
//       share, selectors written inline, near-duplicate tests
//   compliance-refactor plan <plan.json> --ledger <ledger.json> [--tree [--final]] [--render <plan.md>]
//       the suite plan against the ledger (nothing that repeats passed over, no single-use verb, no module that
//       collects every verb, no page object, near-duplicates reported) and against the lint (every spec with a
//       blocking finding in a stage of at most five, with its findings by rule; every waiver the person's);
//       --tree also checks the shared layer as built, --final the use each piece ended with
//   compliance-refactor pin <spec> --out <pin.json> [--runner "<cmd>"] [--no-run] [--plan <f>]
//                              [--run-timeout <s>] [--run-grace <s>]
//       the assertion record of a spec before any edit (refused when the file differs from HEAD), with each
//       test's result on the live application
//   compliance-refactor compare <spec> --base <ref> [--was <old path>] [--claims <f>] [--plan <f>]
//       the record at <ref> against the working tree: nothing dropped, softened, made conditional, reordered
//       or merged
//   compliance-refactor prove <spec> --pin <pin.json> --out <proof.json> [--claims <f>] [--plan <f>]
//                                  [--runner "<cmd>"] [--repeat <n>] [--no-seed] [--seed-max <n>]
//                                  [--run-timeout <s>] [--run-grace <s>]
//       the whole proof of one refactored spec: the lint (no blocking finding in the file), the comparison, the
//       live run against the pinned results, and one seeded wrong expectation per check that must turn the
//       test red; a green test none of whose checks could be seeded is not proved unless the claims say why
//   Every live run (pin, prove, each seeded run) is stopped after --run-timeout seconds a pass (default 540): SIGINT to
//   its process group, so its teardown runs, then SIGKILL if it is still running after --run-grace seconds
//   (default 120). The flags win over the plan's runTimeout / runGrace for the spec, then for the whole plan.
//   compliance-refactor restore <spec> --pin <pin.json>
//       a spec given up after the round limit, put back: the spec as the pin recorded it, and everything else
//       the rounds left in the tree (changed files restored, new files removed)
//   compliance-refactor carry <spec> --plan <plan.json> --state <state.json> [--to <n>] [--ruling "<words>"]
//       a spec given up in its stage moves to a later stage with its open findings; the second time it is
//       refused (exit 1) until the person rules
//   compliance-refactor waive <spec> --plan <plan.json> --by "<person>" --ruling "<their words>" --reason "<why>"
//                                  [--lift]
//   compliance-refactor withdraw <spec> --plan <plan.json> --by "<person>" --ruling "<their words>"
//       the person's waiver of a spec (or its lifting), and the person's decision to take a spec out of the suite
//   compliance-refactor stage <state.json> <n>
//       the boundary of stage n: every spec of it done, carried or settled by the person, its commits alone on
//       its own branch, the suite green after it, the baseline lowered (or retired), the report and the pull
//       request text written
//   compliance-refactor audit <state.json>
//       every file a run recorded as done, re-derived from the commits: its own commit, the pin of the content
//       before it, the comparison recomputed, the proof and the review verdict of the content committed; a
//       complete run leaves no spec at a finding the person did not waive, and retires the baseline at zero
//
// Every command takes --json. The project root is $CLAUDE_PROJECT_DIR, else the current directory. Exit 0 = the
// check passed; 1 = it did not (the findings say what and what to do); 2 = usage, or the check could not run.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv/dist/2020.js';
import { projectRoot } from './lib/project-root.mjs';
import { gitSync } from './lib/spec-lint/git.mjs';
import { BASELINE_FILE, INDEX_FILE, STRICT_FILE } from './lib/spec-lint/ids.mjs';
import { parseStrict } from './lib/spec-lint/baseline.mjs';
import { Extractor, RECORD_VERSION } from './lib/compliance-refactor/extract.mjs';
import { compareRecords, renderComparison } from './lib/compliance-refactor/compare.mjs';
import { buildLedger } from './lib/compliance-refactor/ledger.mjs';
import { checkPlan, renderPlan, NOT_A_PERSON, STAGE_SIZE, byRule } from './lib/compliance-refactor/plan.mjs';
import { runSpec, standings, biteCheck, transientClaims, DEFAULT_RUNNER, DEFAULT_RUN_TIMEOUT_MS, DEFAULT_RUN_GRACE_MS } from './lib/compliance-refactor/live.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOC = 'skills/achilles-orchestrator/workflows/refactor-suite.md';
const USAGE = 'compliance-refactor ledger [specs…] [--out <f>] | plan <plan.json> --ledger <f> [--tree [--final]] [--render <f>] | pin <spec> --out <f> [--runner "<cmd>"] [--no-run] [--plan <f>] [--run-timeout <s>] [--run-grace <s>] | compare <spec> --base <ref> [--was <path>] [--claims <f>] [--plan <f>] | prove <spec> --pin <f> --out <f> [--claims <f>] [--plan <f>] [--runner "<cmd>"] [--repeat <n>] [--no-seed] [--seed-max <n>] [--run-timeout <s>] [--run-grace <s>] | restore <spec> --pin <f> | carry <spec> --plan <f> --state <f> [--to <n>] [--ruling "<words>"] | waive <spec> --plan <f> --by "<person>" --ruling "<words>" --reason "<why>" [--lift] | withdraw <spec> --plan <f> --by "<person>" --ruling "<words>" | stage <state.json> <n> | audit <state.json>   (each takes --json)';
const SPEC_FILE = /\.(spec|test)\.[cm]?[jt]sx?$/;
const KNOWN_ISSUES = 'tests/e2e/docs/known-issues.md';
const SKIP_DIRS = new Set(['node_modules', '.git', 'evidence', 'inspect', 'perf', 'test-results', 'playwright-report', '.achilles']);
/** A spec of the suite in a tree listing: under tests/, a spec or test file, outside the directories the suite skips. */
const isSuiteSpec = (p) => p.startsWith('tests/') && SPEC_FILE.test(p) && !p.split('/').some((d) => SKIP_DIRS.has(d));

class Usage extends Error {}
const posix = (p) => p.split(path.sep).join('/');
const fail = (code, what, todo) => { process.stderr.write(`[compliance-refactor] ${what}\n→ Do: ${todo}\n→ Why/how: ${DOC}\n`); return code; };

function parse(argv) {
  const a = { _: [], json: false, tree: false, final: false, run: true, seed: true, repeat: 3, seedMax: 0, lift: false };
  const VALUE = { '--out': 'out', '--ledger': 'ledger', '--render': 'render', '--runner': 'runner', '--base': 'base', '--was': 'was', '--claims': 'claims', '--plan': 'plan', '--pin': 'pin', '--repeat': 'repeat', '--seed-max': 'seedMax', '--after': 'after', '--state': 'state', '--to': 'to', '--ruling': 'ruling', '--by': 'by', '--reason': 'reason', '--run-timeout': 'runTimeout', '--run-grace': 'runGrace' };
  const WHOLE = ['repeat', 'seedMax', 'to', 'runTimeout', 'runGrace'];
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.startsWith('--') && x.includes('=') ? x.indexOf('=') : -1;
    const flag = eq > 0 ? x.slice(0, eq) : x;
    if (flag === '--json') a.json = true;
    else if (flag === '--tree') a.tree = true;
    else if (flag === '--final') { a.final = true; a.tree = true; }
    else if (flag === '--no-run') a.run = false;
    else if (flag === '--no-seed') a.seed = false;
    else if (flag === '--lift') a.lift = true;
    else if (VALUE[flag]) {
      const v = eq > 0 ? x.slice(eq + 1) : argv[++i];
      if (v === undefined || v === '') throw new Usage(`${flag} needs a value`);
      a[VALUE[flag]] = WHOLE.includes(VALUE[flag]) ? Number(v) : v;
      if (VALUE[flag] === 'repeat') a.repeatGiven = true;
      if (WHOLE.includes(VALUE[flag]) && !Number.isInteger(a[VALUE[flag]])) throw new Usage(`${flag} needs a whole number`);
      if (VALUE[flag] === 'runTimeout' || VALUE[flag] === 'runGrace') { const bad = limitProblem(VALUE[flag], a[VALUE[flag]]); if (bad) throw new Usage(`${flag} ${bad}`); }
    } else if (x.startsWith('-')) throw new Usage(`unknown option ${x}`);
    else a._.push(x);
  }
  return a;
}

const treeReader = (root) => (rel) => { const p = path.join(root, rel); try { return statSync(p).isFile() ? readFileSync(p, 'utf8') : null; } catch { return null; } };
// A commit is read through its tree listing (one git call per commit) and its blobs by object id (one call per
// distinct content), so the files most commits share are read once.
const TREES = new Map();
const BLOBS = new Map();
function treeAt(root, ref) {
  const key = `${root}\0${ref}`;
  if (!TREES.has(key)) {
    const m = new Map();
    try { for (const e of gitSync(root, ['ls-tree', '-r', '-z', ref]).split('\0')) { const t = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(e); if (t) m.set(t[2], t[1]); } } catch { /* an unknown commit has no files */ }
    TREES.set(key, m);
  }
  return TREES.get(key);
}
/** The git object id of `rel` at `ref`, or null. */
const blobAt = (root, ref, rel) => treeAt(root, ref).get(rel) ?? null;
const gitReader = (root, ref) => (rel) => {
  const id = blobAt(root, ref, rel);
  if (!id) return null;
  if (!BLOBS.has(id)) { try { BLOBS.set(id, gitSync(root, ['cat-file', 'blob', id])); } catch { BLOBS.set(id, null); } }
  return BLOBS.get(id);
};
const git = (root, ...args) => gitSync(root, args).trim();
const tryGit = (root, ...args) => { try { return git(root, ...args); } catch { return null; } };
/** True when the git command exits 0 (its output may be empty). */
const gitOk = (root, ...args) => tryGit(root, ...args) !== null;
const readJson = (file, what) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Usage(`${what} ${file} cannot be read as JSON (${e.message})`); } };
const writeJson = (file, data) => { mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`); };
const relOf = (root, p) => posix(path.relative(root, path.resolve(root, p)));

function schemaErrors(name, data) {
  const ajv = new (Ajv.default || Ajv)({ strict: true, allErrors: true, allowUnionTypes: true, strictSchema: false });
  const validate = ajv.compile(JSON.parse(readFileSync(path.join(HERE, '..', 'schemas', `${name}.schema.json`), 'utf8')));
  return validate(data) ? [] : validate.errors.map((e) => `${e.instancePath || '/'} ${e.message}`);
}

function specFiles(root, given) {
  if (given.length) return given.map((p) => relOf(root, p));
  const out = [];
  const walk = (dir) => {
    for (const f of readdirSync(dir).sort()) {
      const p = path.join(dir, f);
      const st = statSync(p);
      if (st.isDirectory()) { if (!SKIP_DIRS.has(f)) walk(p); } else if (SPEC_FILE.test(f)) out.push(posix(path.relative(root, p)));
    }
  };
  if (existsSync(path.join(root, 'tests'))) walk(path.join(root, 'tests'));
  return out;
}

/** A parameter that switches behaviour: a boolean, a boolean default, or a union of literals. */
function isFlag(p) {
  const id = p.type === 'AssignmentPattern' ? p.left : p;
  const t = id.typeAnnotation && id.typeAnnotation.typeAnnotation;
  if (p.type === 'AssignmentPattern' && p.right.type === 'BooleanLiteral') return true;
  return !!t && (t.type === 'TSBooleanKeyword' || (t.type === 'TSUnionType' && t.types.every((x) => x.type === 'TSLiteralType')));
}

/** Strips what only this process needs (where to seed) from a record that is written out. */
const publicRecord = (r) => ({ ...r, tests: r.tests.map((t) => ({ ...t, entries: t.entries.map(({ bite, noSeed, ...e }) => ({ ...e, seedable: !!bite })) })) });

// ── ledger ──

function ledgerCmd(root, a) {
  const files = specFiles(root, a._);
  if (!files.length) return fail(2, `no spec files found under ${root}/tests`, 'name the spec files, or run from the project root');
  const x = new Extractor({ root, read: treeReader(root) });
  const records = files.map((f) => x.record(f));
  const ledger = buildLedger(records, { repository: x.repository(null) });
  // the content each file had when it was read: the plan holds a spec's findings to the lint while it is unchanged
  const ids = objectIds(root, ledger.files.map((f) => f.path));
  for (const f of ledger.files) if (ids.get(f.path)) f.objectId = ids.get(f.path);
  if (a.out) writeJson(path.resolve(root, a.out), ledger);
  if (a.json) process.stdout.write(`${JSON.stringify(ledger, null, 2)}\n`);
  else {
    const s = ledger.summary;
    process.stdout.write(`compliance-refactor ledger: ${s.files} spec file(s), ${s.tests} test(s); ${s.sequences} repeated step sequence(s), ${s.inlineSelectors} inline selector(s), ${s.nearDuplicates} near-duplicate pair(s)${a.out ? `; written to ${a.out}` : ''}\n`);
    for (const q of ledger.repeats.sequences.slice(0, 15)) process.stdout.write(`  ${q.id} ${q.tests} tests, ${q.files} file(s)${q.setup ? ', at the start of each' : ''}: ${q.steps.join(' ; ')}\n`);
    for (const q of ledger.repeats.selectors.filter((r) => r.uses > 1).slice(0, 15)) process.stdout.write(`  ${q.id} ${q.uses} uses, ${q.files} file(s): ${q.selector}${q.repository ? ` (already ${q.repository})` : ''}\n`);
    for (const d of ledger.repeats.nearDuplicates) process.stdout.write(`  ${d.id} ${d.similarity}: ${d.a.file} ${d.a.test} ~ ${d.b.file} ${d.b.test}\n`);
  }
  return ledger.files.some((f) => f.problems.length) ? 1 : 0;
}

// ── plan ──

function treeOf(root, plan, final) {
  const x = new Extractor({ root, read: treeReader(root) });
  const exportsOf = (home) => {
    const mod = home ? x.module(home) : null;
    if (!mod || mod.error) return null;
    const out = new Map();
    for (const name of mod.exports.keys()) { const v = x.exportOf(home, name); out.set(name, v && v.t === 'fn' ? (v.node.params.some(isFlag) ? 'fn-flag' : 'fn') : v && v.t === 'class' ? 'class' : v && v.t === 'obj' && [...v.props.values()].some((p) => p.t === 'fn') ? 'object' : 'value'); }
    return out;
  };
  const fixtures = new Set();
  const helpers = {};
  for (const f of specFiles(root, [])) {
    const r = x.record(f);
    for (const [k, v] of Object.entries(r.helpers)) (helpers[k] ??= { file: v.file, tests: 0 }).tests += v.tests;
    const mod = x.module(f);
    if (mod && !mod.error) for (const [, b] of mod.scope.vars) { const v = x.force(b); if (v && v.t === 'test') for (const k of v.fixtures.keys()) fixtures.add(k); }
  }
  return { exportsOf, fixtures, repository: x.repository(null), helpers, final, existing: new Map(Object.entries(plan.existing || {}).map(([k, v]) => [k, new Set(v)])) };
}

function planCmd(root, a) {
  if (a._.length !== 1 || !a.ledger) throw new Usage('plan needs the plan file and --ledger <ledger.json>');
  const plan = readJson(path.resolve(root, a._[0]), 'the plan');
  const ledger = readJson(path.resolve(root, a.ledger), 'the ledger');
  const shape = schemaErrors('refactor-plan', plan);
  if (shape.length) {
    if (a.json) process.stdout.write(`${JSON.stringify({ ok: false, schema: shape }, null, 2)}\n`);
    return fail(1, `the plan does not have the shape of schemas/refactor-plan.schema.json:\n  ${shape.slice(0, 12).join('\n  ')}`, 'fix the named fields and check the plan again');
  }
  const rels = [...new Set([...ledger.files.map((f) => f.path), ...(plan.specs || []).map((x) => x.path)])].filter((rel) => existsSync(path.join(root, rel)));
  const lint = lintRules(root, rels);
  if (!lint) return fail(2, 'the lint could not run, so the findings the plan states cannot be checked', 'make `npx achilles-spec-lint --json` run in this project (the survey records how), then check the plan again');
  const ids = objectIds(root, rels);
  const changed = new Set(ledger.files.filter((f) => f.objectId && ids.get(f.path) !== f.objectId).map((f) => f.path));
  const r = checkPlan(plan, ledger, { tree: a.tree ? treeOf(root, plan, a.final) : null, lint, changed });
  if (a.render) writeFileSync(path.resolve(root, a.render), renderPlan(plan, ledger));
  if (a.json) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  else {
    const s = r.summary;
    process.stdout.write(`compliance-refactor plan: ${r.ok ? 'passes' : `${s.findings} finding(s)`}; ${s.verbs} verb(s), ${s.fixtures} fixture(s), ${s.entries} repository entr${s.entries === 1 ? 'y' : 'ies'}; ${s.refactor} of ${s.specs} spec(s) to refactor in ${s.stages} stage(s) after the shared layer, ${s.blocking} blocking finding(s) now${s.waived ? `, ${s.waived} spec(s) waived by the person` : ''}${a.tree ? (a.final ? '; checked against the tree, final use included' : '; checked against the tree') : ''}\n`);
    for (const f of r.findings) process.stderr.write(`[${f.kind}] ${f.id}: ${f.text}\n→ ${f.detail}\n`);
    for (const v of r.review) process.stdout.write(`  to review [${v.kind}] ${v.id}: ${v.text}${v.reason ? ` (${v.reason})` : ''}\n`);
  }
  return r.ok ? 0 : 1;
}

// ── pin ──

/**
 * How long a live run of `rel` may take and how long a stopped one gets for its teardown, in ms: the flag, else the
 * plan's value for the spec, else the plan's value, else the default (540 s, 120 s).
 */
function runLimits(a, plan, ...rels) {
  const sp = plan ? (plan.specs || []).find((x) => rels.includes(x.path)) : null;
  const pick = (k, dflt) => {
    if (a[k] != null) return a[k];
    for (const [v, where] of [[sp && sp[k], `the plan's ${k} for ${sp && sp.path}`], [plan && plan[k], `the plan's ${k}`]]) {
      if (v == null) continue;
      const bad = limitProblem(k, v);
      if (bad) throw new Usage(`${where} ${bad}`);
      return v;
    }
    return dflt;
  };
  return { timeoutMs: pick('runTimeout', DEFAULT_RUN_TIMEOUT_MS / 1000) * 1000, graceMs: pick('runGrace', DEFAULT_RUN_GRACE_MS / 1000) * 1000 };
}
// a timer takes at most 2^31-1 ms; a longer one would fire at once
const MAX_LIMIT_S = 2147483;
function limitProblem(k, v) {
  const min = k === 'runTimeout' ? 1 : 0;
  if (!Number.isInteger(v)) return 'needs a whole number of seconds';
  if (v < min || v > MAX_LIMIT_S) return `needs a number of seconds from ${min} to ${MAX_LIMIT_S}`;
  return null;
}
const TIMEOUT_HINT = 'raise the limit for this spec (--run-timeout <seconds>, or runTimeout for the spec in the plan) and run it again';

function pinCmd(root, a) {
  if (a._.length !== 1 || !a.out) throw new Usage('pin needs one spec file and --out <pin.json>');
  const rel = relOf(root, a._[0]);
  const text = treeReader(root)(rel);
  if (text === null) return fail(2, `${rel} not found under ${root}`, 'name an existing spec file');
  const head = tryGit(root, 'rev-parse', 'HEAD');
  if (!head) return fail(2, 'the project is not a git work tree with a commit', 'run inside the project, after its first commit');
  if (gitReader(root, 'HEAD')(rel) !== text) return fail(1, `${rel} differs from HEAD: a pin records a spec before any edit`, 'restore the file (git restore) or commit it, then pin; the comparison reads the before side from the commit');
  const x = new Extractor({ root, read: treeReader(root) });
  const record = x.record(rel);
  if (record.problems.length) return fail(1, record.problems.map((p) => p.text).join('; '), 'a spec that cannot be read cannot be pinned: report the file as not refactorable with this reason');
  let live = null; let run = null;
  if (a.run) {
    const plan = a.plan ? readJson(path.resolve(root, a.plan), 'the plan') : null;
    run = runSpec({ root, runner: a.runner || DEFAULT_RUNNER, target: rel, repeat: a.repeatGiven ? a.repeat : 1, ...runLimits(a, plan, rel) });
    if (run.timedOut) return fail(2, `the spec could not be pinned: ${run.error}`, TIMEOUT_HINT);
    if (run.error) return fail(2, `the spec could not be run: ${run.error}`, 'make the suite runnable (the survey names the command); a spec that cannot be run is not refactored: set it skipped with this reason');
    live = standings(record, run);
  }
  const pub = publicRecord(record);
  // what already differed from HEAD when the spec was pinned is not the rounds' and is never restored or removed
  const dirty = [...git(root, 'diff', '--name-only', '--relative', 'HEAD').split('\n'), ...git(root, 'ls-files', '--others', '--exclude-standard').split('\n')].filter(Boolean);
  const pin = {
    'assertion-record-version': RECORD_VERSION, file: rel, commit: head, objectId: blobAt(root, head, rel), pinnedAt: new Date().toISOString(), ...(dirty.length ? { dirty } : {}),
    runner: a.run ? (a.runner || DEFAULT_RUNNER) : null,
    tests: pub.tests.map((t) => ({ ...t, standing: live ? live.find((l) => l.key === t.key).standing : 'not-run' })),
  };
  writeJson(path.resolve(root, a.out), pin);
  if (a.json) process.stdout.write(`${JSON.stringify(pin, null, 2)}\n`);
  else {
    const checks = pin.tests.reduce((n, t) => n + t.entries.filter((e) => e.type === 'check').length, 0);
    process.stdout.write(`compliance-refactor pin: ${rel} at ${head.slice(0, 10)}: ${pin.tests.length} test(s), ${checks} check(s); ${pin.tests.map((t) => `${t.key} ${t.standing}`).join(', ')}; written to ${a.out}\n`);
  }
  return 0;
}

// ── compare ──

function comparison(root, rel, { beforeRef, afterRef = null, was = null, claims = {}, plan = null }) {
  const bx = new Extractor({ root, read: gitReader(root, beforeRef) });
  const ax = new Extractor({ root, read: afterRef ? gitReader(root, afterRef) : treeReader(root) });
  const before = bx.record(was || rel);
  const after = ax.record(rel);
  const result = compareRecords(before, after, { claims, plan, resolveRef: (ref) => ax.repository(null)?.get(ref) || null });
  return { before, after, result };
}

function compareCmd(root, a) {
  if (a._.length !== 1 || !a.base) throw new Usage('compare needs one spec file and --base <ref>');
  const rel = relOf(root, a._[0]);
  if (!gitOk(root, 'rev-parse', '--verify', `${a.base}^{commit}`)) return fail(2, `${a.base} is not a commit here`, 'name the commit the refactor of this file started from');
  const claims = a.claims && existsSync(path.resolve(root, a.claims)) ? readJson(path.resolve(root, a.claims), 'the claims file') : {};
  const plan = a.plan ? readJson(path.resolve(root, a.plan), 'the plan') : null;
  const { result } = comparison(root, rel, { beforeRef: a.base, afterRef: a.after || null, was: a.was ? relOf(root, a.was) : null, claims, plan });
  if (a.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else process.stdout.write(`${renderComparison(result)}\n`);
  return result.ok ? 0 : 1;
}

// ── prove ──

/** Blocking findings per file from one lint run over `rels`: Map(rel → count), or null when the lint cannot run. */
function lintFiles(root, rels) {
  if (!rels.length) return new Map();
  const r = spawnSync(process.execPath, [path.join(HERE, 'spec-lint.mjs'), '--json', '--quiet', ...rels], { cwd: root, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root }, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 && r.status !== 1) return null;
  try {
    const out = new Map(rels.map((f) => [f, 0]));
    for (const f of JSON.parse(r.stdout).findings) if (f.severity === 'blocking' && !f.waived && out.has(f.file)) out.set(f.file, out.get(f.file) + 1);
    return out;
  } catch { return null; }
}

/** Blocking findings per file and rule from one lint run over `rels`: Map(rel → { rule: count }), or null when the lint cannot run. */
function lintRules(root, rels) {
  if (!rels.length) return new Map();
  const r = spawnSync(process.execPath, [path.join(HERE, 'spec-lint.mjs'), '--json', '--quiet', ...rels], { cwd: root, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root }, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 && r.status !== 1) return null;
  try {
    const out = new Map(rels.map((f) => [f, {}]));
    for (const f of JSON.parse(r.stdout).findings) if (f.severity === 'blocking' && !f.waived && out.has(f.file)) { const o = out.get(f.file); o[f.rule] = (o[f.rule] || 0) + 1; }
    return out;
  } catch { return null; }
}

/** The git object id of each file's content on disk: Map(rel → id). */
function objectIds(root, rels) {
  const out = new Map();
  if (!rels.length) return out;
  const ids = (tryGit(root, 'hash-object', '--', ...rels) || '').split('\n');
  rels.forEach((rel, i) => { if (ids[i]) out.set(rel, ids[i]); });
  return out;
}

function lintFile(root, rel) {
  const r = spawnSync(process.execPath, [path.join(HERE, 'spec-lint.mjs'), '--json', '--quiet', rel], { cwd: root, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root }, maxBuffer: 64 * 1024 * 1024 });
  const command = `npx achilles-spec-lint --json ${rel}`;
  if (r.status !== 0 && r.status !== 1) return { ran: false, command, blocking: null, summary: String(r.stderr || '').trim().split('\n')[0] };
  try {
    const report = JSON.parse(r.stdout);
    const blocking = report.findings.filter((f) => f.severity === 'blocking' && !f.waived && f.file === rel);
    return { ran: true, command, waived: report.findings.filter((f) => f.waived && f.file === rel).length, blocking: blocking.length, rules: [...new Set(blocking.map((f) => f.rule))].sort(), summary: `${report.summary.blocking} blocking, ${report.summary.advisory} advisory, ${report.summary.waived} waived` };
  } catch (e) { return { ran: false, command, blocking: null, summary: `the lint's report could not be read (${e.message})` }; }
}

function proveCmd(root, a) {
  if (a._.length !== 1 || !a.pin || !a.out) throw new Usage('prove needs one spec file, --pin <pin.json> and --out <proof.json>');
  const rel = relOf(root, a._[0]);
  const pin = readJson(path.resolve(root, a.pin), 'the pin');
  const was = pin.file;
  const failures = [];
  const notes = [];
  // a run killed while a wrong expectation was seeded leaves the backup: put the spec back before anything else
  const backupDir = path.join(path.dirname(path.resolve(root, a.out)), 'seeding-backup');
  const leftover = path.join(backupDir, `${rel.replace(/[\\/]/g, '__')}.before-seeding`);
  if (existsSync(leftover)) { writeFileSync(path.join(root, rel), readFileSync(leftover)); rmSync(leftover, { force: true }); notes.push('an earlier run was stopped while a wrong expectation was seeded: the spec was restored from its backup first'); }
  if (!gitOk(root, 'cat-file', '-e', `${pin.commit}^{commit}`)) return fail(2, `the pin's commit ${pin.commit} is not in this repository`, 'pin the spec again from the commit the refactor starts from');
  if (blobAt(root, pin.commit, was) !== pin.objectId) return fail(1, `the pin is not the record of ${was} at ${pin.commit.slice(0, 10)}`, 'a pin is written by `compliance-refactor pin` before any edit and never by hand: restore the spec and pin it again');
  const claims = a.claims && existsSync(path.resolve(root, a.claims)) ? readJson(path.resolve(root, a.claims), 'the claims file') : {};
  const plan = a.plan ? readJson(path.resolve(root, a.plan), 'the plan') : null;
  const runner = a.runner || pin.runner || DEFAULT_RUNNER;

  // a spec is refactored alone: nothing else in the tree may differ from HEAD
  const others = [...git(root, 'diff', '--name-only', '--relative', 'HEAD').split('\n'), ...git(root, 'ls-files', '--others', '--exclude-standard').split('\n')].filter((p) => p && p !== rel && p !== was);
  if (others.length) failures.push(`the edit touched other files (${others.slice(0, 6).join(', ')}): a spec is refactored alone, and a shared piece or repository entry it needs is a change of the plan`);

  const lint = lintFile(root, rel);
  if (!lint.ran) failures.push(`the lint could not run: ${lint.summary}`);
  else if (lint.blocking) failures.push(`${lint.blocking} blocking test-baseline finding(s) left in ${rel} (${lint.rules.join(', ')})`);

  const { after, result } = comparison(root, rel, { beforeRef: pin.commit, was, claims, plan });
  if (!result.ok) failures.push(`the assertion record is weaker after the edit: ${result.problems.map((p) => `${p.kind} ${p.text}`).slice(0, 6).join('; ')}`);

  const limits = runLimits(a, plan, rel, was);
  const run = runSpec({ root, runner, target: rel, repeat: a.repeat, ...limits });
  const afterLive = run.error ? [] : standings(after, run);
  const liveRows = [];
  const green = new Set();
  for (const t of result.tests) {
    const b = pin.tests.find((p) => p.key === t.key);
    for (const k of t.to) {
      const now = afterLive.find((l) => l.key === k)?.standing || 'not-run';
      const row = { key: k, before: b ? b.standing : 'not-run', after: now, ok: true };
      if (now === 'green') green.add(k);
      if (now === 'not-run') row.ok = false;
      else if (row.before === 'not-run' && now !== 'green') row.ok = false;
      else if (row.before === 'green' && now !== 'green') row.ok = false;
      else if (row.before === 'sentinel' && now !== 'sentinel') row.ok = false;
      else if (row.before === 'skipped' && now === 'known-red') row.ok = false;
      else if (row.before === 'known-red' && now !== 'known-red' && now !== 'green') row.ok = false;
      if (row.before === 'known-red' && now === 'green') notes.push(`${k} was red before the edit and is green after it: a removed failing check looks the same, so the reviewer names the check that failed and where it is now`);
      if (!row.ok) failures.push(`${k} was ${row.before} before the edit and is ${now} after it (${a.repeat} run(s))`);
      liveRows.push(row);
    }
  }
  if (run.timedOut) failures.push(`the live run did not finish: ${run.error}; ${TIMEOUT_HINT}`);
  else if (run.error) failures.push(`the spec could not be run: ${run.error}`);

  let seeded = null;
  if (a.seed && !run.error) {
    seeded = biteCheck({ root, rel, record: after, green, runner, backupDir, max: a.seedMax, ...limits });
    if (seeded.summary.timedOut) failures.push(`${seeded.summary.timedOut} seeded run(s) timed out, so they show nothing about their check; ${TIMEOUT_HINT}`);
    // a green test none of whose checks was shown to fail is not proved, unless the claims say why no failure can be induced
    for (const k of seeded.summary.notShown) {
      if (!green.has(k)) continue;
      const waived = (claims.unseeded || []).find((u) => u.test === k && u.line == null && String(u.reason || '').length >= 15);
      if (waived) { seeded.waived = [...(seeded.waived || []), { test: k, reason: waived.reason }]; notes.push(`no failure was induced for ${k}: ${waived.reason} (the reviewer decides whether that holds)`); } else failures.push(`no seeded wrong expectation turned ${k} red: ${seeded.tests.find((t) => t.key === k)?.reason || 'none of its checks could be seeded'}; write the expectation as a literal or a constant in the test, or state in the claims (unseeded) why no failure can be induced`);
    }
    const tr = transientClaims(seeded, green, claims);
    if (tr.waived.length) seeded.waived = [...(seeded.waived || []), ...tr.waived];
    notes.push(...tr.notes); failures.push(...tr.failures);
    // a check proved by changing the text it is found by bites for any element found so, also one already on the page
    // before the action: the reviewer rules that the action brings it up
    const found = seeded.tests.flatMap((t) => t.checks.filter((c) => c.result === 'bites' && /found by changed/.test(c.what || '')).map((c) => `${t.key} line ${c.line}`));
    if (found.length) notes.push(`${found.length} presence check(s) were proved by changing the text or attribute value they find the element by, which holds only where the action brings that element up: ${found.join('; ')}`);
    const unseeded = seeded.tests.flatMap((t) => (green.has(t.key) ? t.checks.filter((c) => c.result === 'not-seeded').map((c) => `${t.key}: ${c.text} (${c.what})`) : []));
    if (unseeded.length) notes.push(`${unseeded.length} check(s) were not seeded and are the reviewer's to judge: ${unseeded.slice(0, 8).join('; ')}`);
    const notRed = seeded.tests.flatMap((t) => t.checks.filter((c) => ['survives', 'red-elsewhere', 'no-result'].includes(c.result)).map((c) => `${t.key} ${c.result} (${c.text})`));
    if (notRed.length) failures.push(`a seeded wrong expectation did not turn its test red at the check: ${notRed.slice(0, 6).join('; ')}`);
  }
  const proof = {
    'refactor-proof-version': 1, otherChanges: others, file: rel, was: was === rel ? null : was, base: pin.commit, objectId: git(root, 'hash-object', '--', path.join(root, rel)), provedAt: new Date().toISOString(),
    lint, comparison: result,
    live: { runner, command: run.command, repeat: a.repeat, tests: liveRows, ok: !run.error && liveRows.every((r) => r.ok), ...(run.timedOut ? { timedOut: true, killed: !!run.killed } : {}) },
    seeded: seeded ? { ...seeded, ran: true } : { ran: false, ok: null, reason: a.seed ? (run.timedOut ? 'the live run timed out' : 'the spec could not be run') : 'not run (--no-seed)', tests: [], summary: null },
    flags: { repeat: a.repeat, seed: a.seed, seedMax: a.seedMax, runTimeout: limits.timeoutMs / 1000, runGrace: limits.graceMs / 1000 }, notes,
    failures, ok: failures.length === 0,
  };
  writeJson(path.resolve(root, a.out), proof);
  // a run cut off by its limit says nothing about the edit: the audit does not count it as a failed attempt
  const timedOut = !!(run.timedOut || (seeded && seeded.summary.timedOut));
  // every attempt is kept: a proof run again until it passes shows in the audit
  appendFileSync(path.join(path.dirname(path.resolve(root, a.out)), 'attempts.jsonl'), `${JSON.stringify({ file: rel, objectId: proof.objectId, ok: proof.ok, ...(timedOut ? { timedOut: true } : {}), at: proof.provedAt, failures: failures.slice(0, 3) })}\n`);
  if (a.json) process.stdout.write(`${JSON.stringify(proof, null, 2)}\n`);
  else {
    const s = result.summary;
    process.stdout.write(`compliance-refactor prove: ${rel}: ${proof.ok ? 'proved' : 'NOT proved'}; lint ${lint.ran ? `${lint.blocking} blocking` : 'did not run'}; record ${s.matched} matched, ${s.strengthened} strengthened, ${s.added} added, ${s.dropped} dropped, ${s.softened} softened; live ${liveRows.map((r) => `${r.key} ${r.before}→${r.after}`).join(', ')}; seeded ${seeded ? `${seeded.summary.bites}/${seeded.summary.seeded} turned red${seeded.summary.notShown.length ? `, not shown for ${seeded.summary.notShown.join(', ')}` : ''}` : 'not run'}; written to ${a.out}\n`);
    for (const f of failures) process.stderr.write(`[not proved] ${f}\n`);
    for (const n of notes) process.stdout.write(`  note: ${n}\n`);
    if (lint.waived) process.stdout.write(`  note: ${lint.waived} waived finding(s) in the file: the reviewer decides every waiver\n`);
    if (!result.ok) process.stderr.write(`${renderComparison(result)}\n`);
    for (const v of result.review) process.stdout.write(`  to review [${v.kind}] ${v.test ?? ''}: ${v.text}${v.reason ? ` (${v.reason})` : ''}\n`);
  }
  return proof.ok ? 0 : 1;
}

// ── audit ──

/** Two runner commands are the same when they differ in spacing only. */
const sameRunner = (x, y) => String(x).replace(/\s+/g, ' ').trim() === String(y).replace(/\s+/g, ' ').trim();

function auditCmd(root, a) {
  if (a._.length !== 1) throw new Usage('audit needs the state file of the run');
  const stateFile = path.resolve(root, a._[0]);
  const state = readJson(stateFile, 'the state file');
  const shape = schemaErrors('refactor-suite-state', state);
  const findings = shape.map((e) => ({ kind: 'state-shape', file: null, text: e, detail: 'the state file follows schemas/refactor-suite-state.schema.json' }));
  const bad = (kind, file, text, detail) => findings.push({ kind, file, text, detail });
  const at = (p) => (p ? path.resolve(root, p) : null);
  const plan = state.plan && existsSync(at(state.plan)) ? readJson(at(state.plan), 'the plan') : null;
  const rows = [];
  // the paths the run changed itself (from the repository root): each stage's own changes, or the run's diff
  let ownRun = null;
  const runChanges = () => {
    if (ownRun) return ownRun;
    const all = new Set();
    // the commit after which HEAD's own commits are read: the newest stage tip HEAD holds, else the run's start
    let last = state.base.commit;
    for (const x of (state.stages || []).filter((y) => y.base).sort((y, z) => y.n - z.n)) {
      const tip = tryGit(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${x.branch}`) || x.head;
      if (!tip || !gitOk(root, 'merge-base', '--is-ancestor', x.base, tip)) continue;
      for (const p of ownChanges(root, state, x.base, tip, x.branch)) all.add(p);
      if (gitOk(root, 'merge-base', '--is-ancestor', tip, 'HEAD')) last = tip;
    }
    for (const p of ownChanges(root, state, last, 'HEAD', state.branch)) all.add(p);
    return (ownRun = [...all]);
  };
  const prefix = tryGit(root, 'rev-parse', '--show-prefix') || '';
  if (!shape.length) {
    const base = state.base.commit;
    // the committed content of the done files that is still what the tree holds, linted in one run
    const headSha = tryGit(root, 'rev-parse', 'HEAD') || 'HEAD';
    const current = state.files.filter((f) => f.status === 'done' && f.commit && blobAt(root, headSha, f.path) && blobAt(root, headSha, f.path) === blobAt(root, f.commit, f.path) && treeReader(root)(f.path) === gitReader(root, headSha)(f.path)).map((f) => f.path);
    const linted = lintFiles(root, current);
    if (!gitOk(root, 'cat-file', '-e', `${base}^{commit}`)) bad('base-missing', null, base, 'the commit the run started from is not in this repository');
    // the run works on its own branch and leaves the person's where it was
    const now = tryGit(root, 'rev-parse', '--abbrev-ref', 'HEAD');
    if (state.branch === state.base.branch) bad('on-base-branch', null, state.branch, 'a run commits on its own branch, never on the branch it started from');
    else if (now !== state.branch) bad('wrong-branch', null, `HEAD is on ${now}, the run's branch is ${state.branch}`, 'switch to the run\'s branch before going on');
    const baseNow = tryGit(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${state.base.branch}`);
    // in a staged run the person merges stage pull requests as they go: the base may move on, never be rewritten
    const staged = Array.isArray(state.stages) && state.stages.length > 0;
    if (baseNow && baseNow !== base && !(staged && gitOk(root, 'merge-base', '--is-ancestor', base, baseNow))) bad('base-branch-moved', null, `${state.base.branch} is at ${baseNow.slice(0, 10)}, the run started from ${base.slice(0, 10)}`, staged ? 'the branch the run started from no longer holds the commit it started from: its history was rewritten, so find out who did before going on' : 'the branch the run started from has new commits: the run never commits there, so find out who did before going on');
    if (state.status === 'complete') {
      const last = (state.suiteRuns || []).at(-1);
      // the close runs the whole suite; a retire stage after it ends with its own run
      const retireStage = (state.stages || []).filter((x) => x.kind === 'retire').at(-1);
      const closing = last && (last.after === 'close' || (retireStage && last.after === `stage-${retireStage.n}` && (state.suiteRuns || []).some((r) => r.after === 'close' && r.green)));
      if (!closing || !last.green) bad('suite-not-green', null, !last ? 'no suite run on record' : !closing ? `the last suite run is after ${last.after}, not the close` : `the last suite run (${last.after}) is red`, 'a run is complete only after the whole suite ran green at the close');
      for (const f of state.files) if (!['done', 'restored', 'skipped', 'left', 'withdrawn'].includes(f.status)) bad('file-unfinished', f.path, f.status, 'a complete run leaves no file in flight');
      // zero, or the person's waiver: no spec is left at its findings in silence. Every spec at HEAD is linted,
      // whatever the state file and the plan list, so a spec cannot be left out of both to escape the check.
      const specOf = new Map(((plan && plan.specs) || []).map((x) => [x.path, x]));
      const headSpecs = [...treeAt(root, headSha).keys()].filter(isSuiteSpec);
      const atHead = lintFiles(root, headSpecs);
      if (!atHead) bad('lint-not-run', null, 'the lint could not run over the specs at HEAD', 'a run is complete only when the lint shows every spec at zero or waived');
      const named = new Set();
      for (const f of state.files) if (['restored', 'skipped'].includes(f.status) && !(specOf.get(f.path) || {}).waiver) { named.add(f.path); bad('leftover-unwaived', f.path, `${f.status}: ${f.reason || 'no reason'}`, 'a run is complete only when every spec in scope has no blocking finding or carries the person\'s waiver: carry it to a later stage, or ask the person for a ruling (NEEDS_CONTEXT)'); }
      for (const [p, n] of atHead || []) if (n > 0 && !(specOf.get(p) || {}).waiver && !named.has(p)) bad('leftover-unwaived', p, `${n} blocking finding(s) at HEAD`, 'a run is complete only when every spec has no blocking finding or carries the person\'s waiver in the plan');
      // at zero the baseline is retired, in a stage of its own. Whether a baseline was recorded is read from the commit the run started from.
      const recordedAtBase = !!blobAt(root, base, BASELINE_FILE);
      if (recordedAtBase !== !!state.baseline.recorded) bad('baseline-record-mismatch', null, `the state says recorded: ${!!state.baseline.recorded}, the commit the run started from ${recordedAtBase ? 'holds' : 'does not hold'} ${BASELINE_FILE}`, 'record the baseline as the base commit has it');
      const waived = [...(atHead || [])].some(([p, n]) => n > 0 && (specOf.get(p) || {}).waiver);
      const heldB = blobAt(root, headSha, BASELINE_FILE);
      const heldS = blobAt(root, headSha, STRICT_FILE);
      if (heldS) { const p = parseStrict(gitReader(root, headSha)(STRICT_FILE)); if (p.problems) bad('strict-invalid', null, `${STRICT_FILE}: ${p.problems.join('; ')}`, 'the strict record is written by `achilles-spec-lint --retire-baseline`, never by hand'); }
      if (heldS && [...(atHead || [])].some(([, n]) => n > 0)) bad('retire-not-zero', null, `${STRICT_FILE} is at HEAD while specs have blocking findings`, 'the baseline is retired only at zero, waived specs included');
      if (recordedAtBase && !heldB && !heldS) bad('baseline-removed', null, `HEAD holds neither ${BASELINE_FILE} nor ${STRICT_FILE}`, 'the baseline is lowered, or retired at zero with its strict record; it is never just deleted');
      if (recordedAtBase && !waived) {
        if (heldB || !heldS || !(state.baseline.retired && state.baseline.retired.commit)) bad('baseline-not-retired', null, `${heldB ? `HEAD still holds ${BASELINE_FILE}` : !heldS ? `HEAD holds no ${STRICT_FILE}` : 'no retirement commit on record'}`, 'the suite is at zero: retire the baseline in the last stage (`achilles-spec-lint --retire-baseline`, its commit alone, recorded as baseline.retired), so every later finding fails');
        else if (!gitOk(root, 'merge-base', '--is-ancestor', state.baseline.retired.commit, 'HEAD')) bad('baseline-not-retired', null, state.baseline.retired.commit, 'the retirement commit on record is in the history of HEAD');
      }
      // a complete run is staged, and every stage closed at its boundary
      if (!(state.stages || []).length) bad('stages-missing', null, 'no stages on record', 'a run works in stages (0 the shared layer, then the plan\'s stages), each closed with `compliance-refactor stage`');
      for (const st of state.stages || []) if (st.status !== 'closed') bad('stage-open', null, `stage ${st.n} is ${st.status}`, 'a complete run has closed every stage at its boundary');
    }
    // the person's waivers and withdrawals carry the person's name and words
    for (const x of (plan && plan.specs) || []) {
      if (x.waiver && NOT_A_PERSON.test(String(x.waiver.grantedBy || '').trim())) bad('waiver-not-person', x.path, `granted by ${x.waiver.grantedBy}`, 'only the person waives a spec');
      if (x.withdrawn && NOT_A_PERSON.test(String(x.withdrawn.by || '').trim())) bad('waiver-not-person', x.path, `withdrawn by ${x.withdrawn.by}`, 'only the person takes a spec out of the suite');
    }
    // every closed stage still holds at its boundary; a stage after a stop the person did not approve is not one
    const runDir = path.relative(root, path.dirname(stateFile));
    const stages = (state.stages || []).slice().sort((x, y) => x.n - y.n);
    stages.forEach((st, i) => {
      if (st.status === 'closed') for (const g of stageFindings(root, state, plan, st, { runDir })) bad(g.kind, g.file, `stage ${st.n}: ${g.text}`, g.detail);
      const next = stages[i + 1];
      if (next && next.status !== 'pending' && st.status !== 'closed') bad('stage-open', null, `stage ${next.n} started while stage ${st.n} is ${st.status}`, 'stages run one after the other: a stage starts when the one before it closed');
      if (next && next.status !== 'pending' && state.mode !== 'autonomous' && !st.approved) bad('stage-unapproved', null, `stage ${next.n} started without the person's go-ahead after stage ${st.n}`, 'in standard and stepwise mode the person approves each stage boundary: record their reply in the stage\'s `approved`');
    });
    for (const r of state.suiteRuns || []) { const un = (r.failed || []).filter((t) => !(state.knownRed || []).includes(t)); if (r.green && un.length) bad('suite-not-green', null, `the run after ${r.after} is recorded green with ${un.join(', ')} failed`, 'a suite run is green when every test not recorded as known red passed: record the test in knownRed with the survey\'s evidence, or the run as red'); }
    if ((state.shared || []).some((s) => s.commit) && !(state.sharedReview && state.sharedReview.verdict === 'pass')) bad('shared-unreviewed', null, 'no passing sharedReview on record', 'the shared layer is committed after a fresh reviewer passed it: record the verdict, the object id and the report in sharedReview');
    if (!plan && state.files.some((f) => f.status === 'done')) bad('plan-missing', null, state.plan || '(none)', 'a spec is refactored against the approved plan: the state names plan.json and the file is there');
    const leftLint = lintFiles(root, state.files.filter((f) => f.status === 'left').map((f) => f.path));
    for (const f of state.files) if (f.status === 'left' && leftLint && leftLint.get(f.path) > 0) bad('left-with-findings', f.path, `${leftLint.get(f.path)} blocking finding(s)`, 'only a file with no blocking finding is left as it is; one that could not be refactored is skipped or restored, with its open findings');
    for (const s of state.shared || []) if (s.commit && !gitOk(root, 'merge-base', '--is-ancestor', s.commit, 'HEAD')) bad('commit-missing', s.home || s.id, `${s.id} ${s.commit}`, 'the commit recorded for a shared piece is not in the history of HEAD');
    if (plan) for (const sp of plan.specs || []) if (sp.action === 'refactor' && !state.files.some((f) => f.path === sp.path)) bad('file-unaccounted', sp.path, sp.path, 'a spec the plan sends through the refactor has no entry in the state file');
    for (const f of state.files) {
      const row = { path: f.path, status: f.status, checks: [] };
      rows.push(row);
      const no = (kind, text, detail) => { row.checks.push(kind); bad(kind, f.path, text, detail); };
      if (f.status === 'withdrawn') {
        const sp = ((plan && plan.specs) || []).find((x) => x.path === f.path);
        if (!sp || !sp.withdrawn) no('withdraw-unruled', f.path, 'a spec leaves the suite only on the person\'s ruling, recorded in the plan (`compliance-refactor withdraw`)');
        if (blobAt(root, headSha, f.path)) no('withdraw-not-deleted', f.path, 'a withdrawn spec is deleted from the suite');
        if (!f.commit || !gitOk(root, 'merge-base', '--is-ancestor', f.commit, 'HEAD')) no('commit-missing', f.commit || '(none)', 'the commit that deleted the withdrawn spec is in the history of HEAD');
        else { const c = changedBetween(root, `${f.commit}^`, f.commit); if (c.join() !== f.path || blobAt(root, f.commit, f.path)) no('commit-not-alone', c.join(', '), 'a withdrawn spec is deleted in a commit of its own'); }
        continue;
      }
      if (['restored', 'skipped', 'left'].includes(f.status)) {
        if (!f.reason) no('reason-missing', f.status, 'a file that was not refactored is named with the reason');
        if (blobAt(root, base, f.path) !== blobAt(root, headSha, f.path) && runChanges().includes(`${prefix}${f.path}`)) no('not-restored', f.path, `the file is recorded as ${f.status} and differs from the commit the run started from`);
        continue;
      }
      if (f.status !== 'done') continue; // pending and in-flight files are not claimed
      if (!f.commit || !gitOk(root, 'merge-base', '--is-ancestor', f.commit, 'HEAD')) { no('commit-missing', f.commit || '(none)', 'a file recorded as done has its own commit in the history of HEAD'); continue; }
      const parent = tryGit(root, 'rev-parse', `${f.commit}^`) || `${f.commit}^`;
      const was = f.was || f.path;
      const changed = git(root, 'diff', '--name-only', '--no-renames', parent, f.commit).split('\n').filter(Boolean);
      const top = git(root, 'rev-parse', '--show-prefix');
      const allowed = new Set([f.path, was, BASELINE_FILE, INDEX_FILE].map((p) => `${top}${p}`));
      const extra = changed.filter((p) => !allowed.has(p));
      if (extra.length) no('commit-not-alone', extra.join(', '), 'a spec is committed alone (with the lowered compliance baseline and the id index at most): shared pieces have their own commits, before the specs that use them');
      const beforeId = blobAt(root, parent, was);
      const afterId = blobAt(root, f.commit, f.path);
      const pin = f.pin && existsSync(at(f.pin)) ? readJson(at(f.pin), 'the pin') : null;
      if (!pin) no('pin-missing', f.pin || '(none)', 'the assertion record written before the edit is kept with the run');
      else if (schemaErrors('assertion-record', pin).length) no('pin-shape', schemaErrors('assertion-record', pin).slice(0, 3).join('; '), 'a pin is written by `compliance-refactor pin`, never by hand');
      else if (!pin.runner || pin.tests.some((t) => t.standing === 'not-run')) no('pin-not-run', pin.runner ? 'a test has no live result in the pin' : 'the pin was written without a live run', 'a file is done only when its tests ran before the edit: the result before is what the result after is held to');
      else if (pin.objectId !== beforeId) no('pin-stale', `${pin.objectId.slice(0, 10)} is not ${String(beforeId).slice(0, 10)}`, 'the pin is not the record of the content this commit replaced');
      const claims = f.claims && existsSync(at(f.claims)) ? readJson(at(f.claims), 'the claims file') : {};
      const { result } = comparison(root, f.path, { beforeRef: parent, afterRef: f.commit, was, claims, plan });
      if (!result.ok) no('record-weaker', result.problems.map((p) => `${p.kind}: ${p.text}`).slice(0, 5).join('; '), 'the comparison recomputed from the commit finds the test weaker than before');
      for (const rec of [f.pin, f.proof, f.claims]) if (rec && !at(rec).startsWith(`${path.dirname(stateFile)}${path.sep}`)) no('record-outside-run', rec, 'the pin, the proof and the claims of a file are kept in the run directory, beside the state file');
      const proof = f.proof && existsSync(at(f.proof)) ? readJson(at(f.proof), 'the proof') : null;
      if (!proof) no('proof-missing', f.proof || '(none)', 'a file is done only with its proof');
      else {
        if (proof.objectId !== afterId) no('proof-stale', `${String(proof.objectId).slice(0, 10)} is not ${String(afterId).slice(0, 10)}`, 'the proof is of another content than the one committed: prove the committed file');
        const attemptsFile = path.join(path.dirname(at(f.proof)), 'attempts.jsonl');
        const failedSame = existsSync(attemptsFile) ? readFileSync(attemptsFile, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((x) => x && x.file === f.path && x.objectId === afterId && !x.ok && !x.timedOut) : [];
        row.rerun = failedSame.length;
        if (failedSame.length > 1) no('proof-rerun', `${failedSame.length} failed proofs of the committed content before the one on record`, 'a failed proof is run again unchanged once at most (a slow application); the second failure is a round and goes back to the author');
        if (!proof.ok) no('proof-failed', (proof.failures || []).slice(0, 3).join('; '), 'the proof on record did not pass');
        if (!proof.lint || proof.lint.blocking !== 0) no('lint-not-clean', proof.lint ? String(proof.lint.blocking) : 'no lint result', 'no blocking finding is left in a file recorded as done');
        if (!proof.live || !proof.live.ok) no('live-not-proved', 'the live run is missing or failed', 'the spec passes on the live application, or keeps its recorded known result');
        if (pin && proof.base !== pin.commit) no('proof-stale', `the proof starts from ${String(proof.base).slice(0, 10)}, the pin from ${String(pin.commit).slice(0, 10)}`, 'the proof compares with the commit the pin was written at');
        if (!proof.comparison || JSON.stringify(proof.comparison.summary) !== JSON.stringify(result.summary)) no('proof-mismatch', 'the comparison in the proof is not the one the commit gives', 'a proof is written by `compliance-refactor prove` on the content that is committed, never by hand');
        if (!proof.flags || proof.flags.repeat < 3 || proof.flags.seedMax > 0) { no('proof-weakened', proof.flags ? `--repeat ${proof.flags.repeat}, --seed-max ${proof.flags.seedMax}` : 'no flags on record', 'a file is done on a full proof: three runs, every seedable check seeded'); }
        if (proof.live && pin && proof.live.runner !== pin.runner) no('runner-differs', `the proof ran "${proof.live.runner}", the pin "${pin.runner}"`, 'the result after is taken with the command the result before was taken with');
        if (proof.live && pin && pin.runner && state.runner && !sameRunner(pin.runner, state.runner)) no('runner-differs', `the pin ran "${pin.runner}", the run's command is "${state.runner}"`, 'a spec is run with the command the survey recorded for the suite');
        const shown = proof.seeded && proof.seeded.ran ? proof.seeded.tests.filter((t) => !t.shown && (proof.live.tests.find((l) => l.key === t.key) || {}).after === 'green' && !(proof.seeded.waived || []).some((w) => w.test === t.key && w.line == null)) : [];
        if (shown.length) no('seeding-not-shown', shown.map((t) => t.key).join(', '), 'a green test with no seeded failure is not proved');
        if (!proof.seeded || !proof.seeded.ran) { if (!f.seedingWaived) no('seeding-missing', 'no seeded-failure result', 'each test is shown to fail when it should, or the file entry says why it could not be (seedingWaived)'); }
        else if (!proof.seeded.ok) no('seeding-failed', proof.seeded.summary && proof.seeded.summary.timedOut ? `${proof.seeded.summary.timedOut} seeded run(s) timed out` : 'a seeded wrong expectation left a test green', 'a check that cannot fail is fixed before the file is done');
      }
      const lint = linted && linted.has(f.path) ? linted.get(f.path) : null; // edited since: the later commit's own checks cover it
      if (lint !== null && lint > 0) no('lint-not-clean', `${lint} blocking finding(s) in the committed file`, 'no blocking finding is left in a file recorded as done');
      if (!f.review || f.review.verdict !== 'pass') no('review-missing', f.review ? String(f.review.verdict) : '(none)', 'a fresh reviewer passed the committed content before the commit');
      else if (!f.review.report || !existsSync(at(f.review.report))) no('review-missing', f.review.report || '(no report on record)', 'the reviewer\'s report is kept with the run: a verdict without it is a sentence in a state file');
      else if (f.review.objectId !== afterId) no('review-stale', `${String(f.review.objectId).slice(0, 10)} is not ${String(afterId).slice(0, 10)}`, 'the review verdict is of another content than the one committed');
      row.comparison = result.summary;
    }
  }
  if (!shape.length) {
    // nothing else changed on the branch: the done specs, the planned homes, the baseline, the id index, selector evidence
    const top = prefix;
    const allowed = new Set([BASELINE_FILE, INDEX_FILE, STRICT_FILE, KNOWN_ISSUES, '.gitignore', ...(state.removed || []), ...state.files.filter((f) => f.status === 'done' || f.status === 'withdrawn').flatMap((f) => [f.path, f.was].filter(Boolean)), ...((plan && plan.shared) || []).map((s) => s.home)].map((p) => `${top}${p}`));
    // what the run itself changed: what the base branch brought in (a stage that merged it) is not the run's
    const changed = runChanges();
    const stray = changed.filter((p) => !allowed.has(p) && !p.startsWith(`${top}docs/evidence/`));
    if (stray.length) bad('unrecorded-change', null, stray.slice(0, 8).join(', '), 'the branch changes a file that is neither a done spec, a planned home, the baseline, the id index nor a removed file on record: every change of a run is recorded, and a config, a fixture or a repository change outside the plan is not a refactor of a spec');
    const backups = path.join(path.dirname(stateFile), 'proofs', 'seeding-backup');
    if (existsSync(backups) && readdirSync(backups).length) bad('seed-left-behind', null, readdirSync(backups).join(', '), 'a proof was stopped while a wrong expectation was seeded: run prove for that spec again (it restores the spec first)');
  }
  const done = rows.filter((r) => r.status === 'done');
  const out = { ok: findings.length === 0, summary: { files: rows.length, done: done.length, doneAndProved: done.filter((r) => !r.checks.length).length, notRefactored: rows.filter((r) => ['restored', 'skipped', 'left', 'withdrawn'].includes(r.status)).length, pending: rows.filter((r) => !['done', 'restored', 'skipped', 'left', 'withdrawn'].includes(r.status)).length, findings: findings.length }, files: rows, findings };
  if (a.json) process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  else {
    const s = out.summary;
    process.stdout.write(`compliance-refactor audit: ${out.ok ? 'passes' : `${s.findings} finding(s)`}; ${s.doneAndProved} of ${s.done} done file(s) proved from the commits, ${s.notRefactored} not refactored (named), ${s.pending} pending\n`);
    for (const f of findings) process.stderr.write(`[${f.kind}] ${f.file ?? 'run'}: ${f.text}\n→ ${f.detail}\n`);
    for (const r of rows) if (r.rerun) process.stdout.write(`  ${r.path}: the committed content failed its proof ${r.rerun} time(s) before the proof on record\n`);
    process.stdout.write('  re-derived here: each commit and what it touches, the pin against the content replaced, the comparison, the lint of unchanged files, the branch as a whole. Taken from the records: the live results and the seeded runs inside each proof, the review verdicts, the suite runs.\n');
  }
  return out.ok ? 0 : 1;
}

/**
 * Puts a spec the run gave up on back as it was pinned, with everything else the rounds left behind. The
 * run started from a clean tree and commits each spec alone, so whatever differs from HEAD now is of the
 * rounds of this spec: changed files go back to HEAD, files git does not know (and does not ignore) are removed.
 */
function restoreCmd(root, a) {
  if (a._.length !== 1 || !a.pin) throw new Usage('restore needs one spec file and --pin <pin.json>');
  const rel = relOf(root, a._[0]);
  const pin = readJson(path.resolve(root, a.pin), 'the pin');
  if (pin.file !== rel) return fail(2, `the pin is of ${pin.file}, not of ${rel}`, 'name the pin written for this spec');
  const head = tryGit(root, 'rev-parse', 'HEAD');
  if (!head || blobAt(root, head, rel) !== pin.objectId) return fail(1, `${rel} at HEAD is not the content the pin recorded: the spec was committed since`, 'a committed spec is taken back with git revert (workflow step 5), not restored');
  const branch = tryGit(root, 'rev-parse', '--abbrev-ref', 'HEAD') || '';
  if (!branch.startsWith('achilles/refactor-')) return fail(1, `HEAD is on ${branch || 'no branch'}, not on a refactor-suite work branch`, 'restore works on the run\'s own branch (achilles/refactor-<run-id>) only: on any other branch the changes in the tree are the person\'s');
  const kept = new Set(pin.dirty || []);
  const changed = git(root, 'diff', '--name-only', '--relative', 'HEAD').split('\n').filter((p) => p && !kept.has(p));
  const added = git(root, 'ls-files', '--others', '--exclude-standard').split('\n').filter((p) => p && !kept.has(p));
  if (changed.length) git(root, 'restore', '--source=HEAD', '--staged', '--worktree', '--', ...changed);
  // a removed file is kept beside the run's records, so nothing a round wrote is lost
  const keepDir = path.join(path.dirname(path.dirname(path.resolve(root, a.pin))), 'restored');
  for (const p of added) { const to = path.join(keepDir, p); mkdirSync(path.dirname(to), { recursive: true }); writeFileSync(to, readFileSync(path.join(root, p))); rmSync(path.join(root, p), { force: true }); }
  const left = [...git(root, 'diff', '--name-only', '--relative', 'HEAD').split('\n'), ...git(root, 'ls-files', '--others', '--exclude-standard').split('\n')].filter((p) => p && !kept.has(p));
  const result = { ok: !left.length, file: rel, restored: changed, removed: added, left };
  if (a.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else process.stdout.write(`compliance-refactor restore: ${rel} is as it was pinned; ${changed.length} changed file(s) restored${changed.length ? ` (${changed.join(', ')})` : ''}, ${added.length} new file(s) removed${added.length ? ` (${added.join(', ')})` : ''}\n`);
  if (left.length) return fail(1, `the tree still differs from HEAD in ${left.join(', ')}`, 'restore or remove these by hand, then go on');
  return 0;
}

// ── stages: carry, waive, withdraw, the boundary ──

const stamp = () => new Date().toISOString();
const branchStem = (state) => `achilles/refactor-${state['run-id']}`;
const ATTRIBUTION = /co-authored-by:|generated with|claude-session:|claude\.ai\/code/i;

function specEntry(root, a, what) {
  if (a._.length !== 1 || !a.plan) throw new Usage(`${what} needs one spec file and --plan <plan.json>`);
  const rel = relOf(root, a._[0]);
  const planFile = path.resolve(root, a.plan);
  const plan = readJson(planFile, 'the plan');
  const sp = (plan.specs || []).find((x) => x.path === rel);
  if (!sp) throw new Usage(`the plan has no entry for ${rel}`);
  return { rel, planFile, plan, sp };
}

function savePlan(planFile, plan) {
  const shape = schemaErrors('refactor-plan', plan);
  if (shape.length) throw new Usage(`the plan would not have the shape of schemas/refactor-plan.schema.json: ${shape.slice(0, 4).join('; ')}`);
  writeJson(planFile, plan);
}

/** A spec given up in its stage goes to a later stage with its open findings, once; the second time the person rules. */
function carryCmd(root, a) {
  const { rel, planFile, plan, sp } = specEntry(root, a, 'carry');
  if (!a.state) throw new Usage('carry needs --state <state.json>: the file\'s open findings and the stages already started are read there');
  const stateFile = path.resolve(root, a.state);
  const state = readJson(stateFile, 'the state file');
  const f = state.files.find((x) => x.path === rel);
  if (!f) throw new Usage(`the state file has no entry for ${rel}`);
  if (!['restored', 'skipped'].includes(f.status)) return fail(1, `${rel} is ${f.status}: only a spec given up in its stage (restored after its rounds, or skipped) is carried`, 'restore the spec first (`compliance-refactor restore`), record it restored with its open findings, then carry it');
  if (!Number.isInteger(sp.stage)) return fail(1, `${rel} has no stage in the plan`, 'the plan gives every spec to refactor a stage');
  const from = sp.stage;
  const carried = sp.carried || [];
  const ruling = a.ruling && String(a.ruling).trim().length >= 10 ? String(a.ruling).trim() : null;
  if (carried.length && ruling) {
    const who = personArgs(a, 'carry');
    if (who.refused) return fail(1, who.refused, 'ask the person; record their name and their reply as they gave them');
  }
  if (carried.length && !ruling) {
    const r = { ok: false, needsRuling: true, file: rel, stages: [...carried.map((c) => c.from), from], findings: f.openFindings || [], reason: f.reason || null };
    if (a.json) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    return fail(1, `${rel} was given up in stage ${carried.map((c) => c.from).join(', ')} and again in stage ${from}${f.reason ? ` (${f.reason})` : ''}`, 'stop with NEEDS_CONTEXT and ask the person for a ruling: a waiver (`compliance-refactor waive`), taking the spec out of the suite (`withdraw`), or the context for one more stage, recorded with their name and words (`carry … --by "<name>" --ruling "<their reply>"`)');
  }
  const size = plan.stageSize || STAGE_SIZE;
  const started = new Set((state.stages || []).filter((x) => x.status !== 'pending').map((x) => x.n));
  const inStage = (n) => (plan.specs || []).filter((x) => x.action !== 'leave' && x.stage === n && x.path !== rel);
  const last = Math.max(0, ...(plan.specs || []).filter((x) => Number.isInteger(x.stage)).map((x) => x.stage));
  let to = Number.isInteger(a.to) ? a.to : null;
  if (to !== null) {
    if (to <= from || to > last + 1) return fail(2, `stage ${to} is not after stage ${from} and at most one past the last (${last + 1})`, 'name a later stage that exists, or the next new one');
    if (started.has(to)) return fail(1, `stage ${to} has started`, 'carry the spec to a stage that has not started, or to a new last one');
  } else {
    for (let n = from + 1; n <= last && to === null; n++) if (!started.has(n) && inStage(n).length < size && inStage(n).some((x) => x.area === sp.area)) to = n;
    if (to === null) to = last + 1;
  }
  const at = stamp();
  sp.carried = [...carried, { from, findings: f.openFindings || [], ...(f.reason ? { reason: f.reason } : {}), ...(ruling && carried.length ? { ruling, by: String(a.by).trim() } : ruling ? { ruling } : {}), at }];
  sp.stage = to;
  savePlan(planFile, plan);
  f.attempts = [...(f.attempts || []), { stage: from, rounds: f.rounds ?? 3, outcome: f.status, ...(f.reason ? { reason: f.reason } : {}), ...(f.openFindings ? { openFindings: f.openFindings } : {}) }];
  for (const k of ['reason', 'openFindings', 'pin', 'proof', 'claims', 'review', 'commit', 'baselineCommit']) delete f[k];
  Object.assign(f, { status: 'pending', stage: to, rounds: 0 });
  if (Array.isArray(state.stages)) {
    const st = state.stages.find((x) => x.n === to);
    if (st) st.specs = [...new Set([...(st.specs || []), rel])];
    else {
      // a retire stage that was already listed stays last
      for (const x of state.stages) if (x.kind === 'retire' && x.n >= to) { x.n += 1; x.branch = `${branchStem(state)}-stage-${x.n}`; }
      state.stages.push({ n: to, kind: 'specs', area: sp.area, specs: [rel], status: 'pending', branch: `${branchStem(state)}-stage-${to}` });
      state.stages.sort((x, y) => x.n - y.n);
    }
  }
  state.updatedAt = at;
  writeJson(stateFile, state);
  const r = { ok: true, file: rel, from, to, newStage: to > last, findings: f.attempts.at(-1).openFindings || [] };
  if (a.json) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  else process.stdout.write(`compliance-refactor carry: ${rel} given up in stage ${from}, carried to stage ${to}${to > last ? ' (a new stage)' : ''} with ${r.findings.length} open finding(s); a second failure there needs the person's ruling\n`);
  return 0;
}

function personArgs(a, what) {
  if (!a.by || !a.ruling) throw new Usage(`${what} needs --by "<the person>" and --ruling "<their reply, quoted>"`);
  const by = String(a.by).trim();
  if (NOT_A_PERSON.test(by)) return { refused: `${by} is not a person: only the person ${what === 'waive' ? 'waives a spec' : what === 'carry' ? 'allows a spec one more stage' : 'takes a spec out of the suite'}` };
  if (String(a.ruling).trim().length < 10) throw new Usage('--ruling quotes the person\'s reply (10 characters at least)');
  return { by, ruling: String(a.ruling).trim() };
}

/** The person's waiver of a spec, written into the plan with their reason and words; --lift takes it back. */
function waiveCmd(root, a) {
  const { rel, planFile, plan, sp } = specEntry(root, a, 'waive');
  const who = personArgs(a, 'waive');
  if (who.refused) return fail(1, who.refused, 'ask the person; record their name and their reply as they gave them');
  const at = stamp();
  if (a.lift) {
    if (!sp.waiver) return fail(1, `${rel} has no waiver to lift`, 'name a waived spec');
    sp.lifted = [...(sp.lifted || []), { ...sp.waiver, liftedBy: who.by, liftRuling: who.ruling, liftedAt: at }];
    delete sp.waiver;
  } else {
    if (!a.reason || String(a.reason).trim().length < 15) throw new Usage('waive needs --reason "<why the spec keeps its findings>" (15 characters at least)');
    sp.waiver = { reason: String(a.reason).trim(), grantedBy: who.by, ruling: who.ruling, at };
  }
  savePlan(planFile, plan);
  const r = { ok: true, file: rel, waived: !a.lift, by: who.by };
  if (a.json) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  else process.stdout.write(`compliance-refactor waive: ${rel} ${a.lift ? 'no longer waived' : 'waived'} by ${who.by}; written to the plan${a.lift ? '' : ': it keeps its findings and its count in the baseline, so the baseline stays until it is settled'}\n`);
  return 0;
}

/** The person's decision to take a spec out of the suite: the run deletes it in a commit of its own. */
function withdrawCmd(root, a) {
  const { rel, planFile, plan, sp } = specEntry(root, a, 'withdraw');
  const who = personArgs(a, 'withdraw');
  if (who.refused) return fail(1, who.refused, 'ask the person; record their name and their reply as they gave them');
  sp.withdrawn = { by: who.by, ruling: who.ruling, at: stamp() };
  savePlan(planFile, plan);
  const r = { ok: true, file: rel, by: who.by };
  if (a.json) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  else process.stdout.write(`compliance-refactor withdraw: ${rel} taken out of the suite by ${who.by}; delete it in a commit of its own (\`git rm ${rel}\`, \`test: withdraw ${path.basename(rel)} on the person's ruling\`) and record the file withdrawn with that commit\n`);
  return 0;
}

/** Changed paths between two commits (no renames), relative to the project root. */
function changedBetween(root, from, to) {
  const top = tryGit(root, 'rev-parse', '--show-prefix') || '';
  return (tryGit(root, 'diff', '--name-only', '--no-renames', from, to) || '').split('\n').filter(Boolean).map((p) => (p.startsWith(top) ? p.slice(top.length) : p));
}

/**
 * The base branch a stage may take in: its upstream when it has one (what the person published), else the local
 * branch. With an upstream, a commit only on the local copy is the run's; with none, the local branch is the person's.
 */
function baseRefs(root, state) {
  const b = state.base && state.base.branch;
  if (!b) return [];
  const up = tryGit(root, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', `${b}@{upstream}`);
  if (up && gitOk(root, 'rev-parse', '--verify', '--quiet', up)) return [up];
  return gitOk(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${b}`) ? [`refs/heads/${b}`] : [];
}

const lines = (t) => (t || '').split('\n').filter(Boolean);

/**
 * What a branch changed itself between `from` and `to` (paths from the repository root), read from its own history:
 * the paths its own commits touched, and what its merges of the base branch hold that neither side had (a change made
 * in the merge). A merge of anything else is the branch's own change. Only paths that still differ from `from` count.
 * `onBase` is set when the branch's first-parent line runs along the base branch from its first merge of it on (a
 * fast-forward onto a base-branch merge): its own commits then cannot be told from the base branch's, and every change
 * since `from` is counted. The base branch fast-forwarded onto the stage looks the same in the graph: the branch's
 * reflog tells them apart (a fast-forward of the branch itself onto that line); with no reflog the stage is flagged.
 */
function ownHistory(root, state, from, to, branch) {
  const changed = lines(tryGit(root, 'diff', '--name-only', '--no-renames', from, to));
  const refs = baseRefs(root, state);
  const merges = lines(tryGit(root, 'rev-list', '--first-parent', '--merges', '--parents', `${from}..${to}`)).map((l) => l.split(' '));
  const intake = (p) => refs.some((r) => gitOk(root, 'merge-base', '--is-ancestor', p, r));
  if (!refs.length || !merges.some(([, , ...ps]) => ps.some(intake))) return { changed, onBase: false };
  const chain = lines(tryGit(root, 'rev-list', '--first-parent', `${from}..${to}`)); // newest first
  const along = new Set(refs.flatMap((r) => lines(tryGit(root, 'rev-list', '--first-parent', `${from}..${r}`))));
  const firstIntake = Math.max(...merges.filter(([, , ...ps]) => ps.some(intake)).map(([c]) => chain.indexOf(c)));
  const alongOwn = new Set(chain.slice(0, firstIntake + 1).filter((c) => along.has(c)));
  if (alongOwn.size) {
    const log = branch ? lines(tryGit(root, 'reflog', 'show', '--format=%H %gs', `refs/heads/${branch}`)) : [];
    if (!log.length || log.some((l) => /: Fast-forward$/.test(l) && alongOwn.has(l.slice(0, l.indexOf(' '))))) return { changed, onBase: true };
  }
  const own = new Set(lines(tryGit(root, 'log', '--first-parent', '--no-merges', '--name-only', '--no-renames', '--format=', `${from}..${to}`)));
  for (const [c, first, ...ps] of merges) {
    const diff = (a) => lines(tryGit(root, 'diff', '--name-only', '--no-renames', a, c));
    // what the merge holds that its first parent and every base-branch commit it took in lack
    const sides = ps.filter(intake).map((p) => new Set(diff(p)));
    for (const f of diff(first)) if (sides.every((x) => x.has(f))) own.add(f);
  }
  return { changed: changed.filter((f) => own.has(f)), onBase: false };
}
const ownChanges = (root, state, from, to, branch) => ownHistory(root, state, from, to, branch).changed;

/** A repository path relative to the project root whose prefix is `top` (`../…` when it is outside the project). */
const fromTop = (top, p) => path.posix.relative(top.replace(/\/$/, '') || '.', p);

/** The specs a stage answers for: those the plan puts in it, and those it gave up and carried on. */
const stageSpecs = (plan, n) => (plan ? (plan.specs || []).filter((x) => x.action !== 'leave' && (x.stage === n || (x.carried || []).some((c) => c.from === n))) : []);

/** Is the file settled for its stage n: done there, carried on from there, or settled by the person. */
function settledIn(sp, f, n) {
  if (!f) return false;
  if (f.status === 'done' || f.status === 'left') return true;
  if (sp.waiver || (sp.withdrawn && f.status === 'withdrawn')) return true;
  return sp.stage > n && (sp.carried || []).some((c) => c.from === n);
}

/** The boundary of stage n: what `stage` checks, as findings. */
function stageFindings(root, state, plan, st, { runDir }) {
  const out = [];
  const bad = (kind, text, detail) => out.push({ kind, file: null, text, detail });
  const n = st.n;
  const head = tryGit(root, 'rev-parse', 'HEAD');
  if (!gitOk(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${st.branch}`)) bad('stage-branch', st.branch, 'each stage has its own branch, achilles/refactor-<run-id>-stage-<n>, stacked on the stage before');
  const tip = tryGit(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${st.branch}`) || head;
  if (!st.base || !gitOk(root, 'merge-base', '--is-ancestor', st.base, tip)) { bad('stage-base', st.base || '(none)', 'the stage records the commit its branch started from, and the branch holds it'); return out; }
  const prev = (state.stages || []).filter((x) => x.n < n).sort((x, y) => y.n - x.n)[0];
  const full = (sha) => (sha ? tryGit(root, 'rev-parse', '--verify', '--quiet', `${sha}^{commit}`) || sha : sha);
  const expected = full(prev ? prev.head : state.base.commit);
  // or at a commit of the base branch that holds it: the person merged the stage before, and the base moved on
  const fromBase = expected && gitOk(root, 'merge-base', '--is-ancestor', expected, st.base) && baseRefs(root, state).some((r) => gitOk(root, 'merge-base', '--is-ancestor', st.base, r));
  if (expected && full(st.base) !== expected && !fromBase) bad('stage-not-stacked', `stage ${n} starts at ${st.base.slice(0, 10)}, ${prev ? `stage ${prev.n} ends at` : 'the run started from'} ${expected.slice(0, 10)}`, `a stage branch starts at the tip of the stage before (stage 0 at the commit the run started from), or at a commit of ${state.base.branch} that holds it, so it carries only its own work`);
  if (prev && prev.head && !gitOk(root, 'merge-base', '--is-ancestor', prev.head, tip)) bad('stage-not-stacked', `stage ${prev.n} ends at ${prev.head.slice(0, 10)}, which stage ${n} does not hold`, 'a stage starts from the tip of the stage before, so its pull request carries only its own commits on top');
  const own = ownHistory(root, state, st.base, tip, st.branch);
  if (own.onBase) bad('stage-on-base', `${st.branch}: the branch's own line runs along ${state.base.branch} (a fast-forward onto it): what the stage changed cannot be told from what ${state.base.branch} brought, so every change since the stage's start is counted`, `take ${state.base.branch} in with \`git merge --no-ff\`: reset the stage branch to its last own commit and merge again`);
  const top = tryGit(root, 'rev-parse', '--show-prefix') || '';
  const changed = own.changed.map((p) => fromTop(top, p));
  const files = new Map(state.files.map((f) => [f.path, f]));
  const allowed = new Set(st.kind === 'retire' ? [BASELINE_FILE] : [BASELINE_FILE, INDEX_FILE, '.gitignore']);
  if (st.kind === 'shared') {
    allowed.add(KNOWN_ISSUES);
    if (!(state.sharedReview && state.sharedReview.verdict === 'pass')) bad('shared-unreviewed', 'no passing sharedReview on record', 'the shared layer is committed after a fresh reviewer passed it');
    for (const x of (plan && plan.shared) || []) allowed.add(x.home);
  } else if (st.kind === 'retire') {
    allowed.add(STRICT_FILE);
    const strictAt = blobAt(root, tip, STRICT_FILE);
    if (!strictAt || blobAt(root, tip, BASELINE_FILE)) bad('baseline-not-retired', `${st.branch} holds ${strictAt ? '' : `no ${STRICT_FILE}`}${!strictAt && blobAt(root, tip, BASELINE_FILE) ? ' and ' : ''}${blobAt(root, tip, BASELINE_FILE) ? BASELINE_FILE : ''}`, 'the retire stage removes the baseline and records the strict file with `achilles-spec-lint --retire-baseline`, at zero');
    const rc = state.baseline && state.baseline.retired && state.baseline.retired.commit;
    if (!rc || !gitOk(root, 'merge-base', '--is-ancestor', rc, tip) || gitOk(root, 'merge-base', '--is-ancestor', rc, st.base)) bad('baseline-not-retired', rc || 'no retirement commit on record', 'record the commit of the retirement (state baseline.retired.commit), made on this stage\'s branch');
    else { const c = changedBetween(root, `${rc}^`, rc); if (c.some((p) => p !== BASELINE_FILE && p !== STRICT_FILE)) bad('retire-not-alone', c.join(', '), 'the retirement is a commit of its own: the baseline removed, the strict record added'); }
    if (strictAt) { const p = parseStrict(gitReader(root, tip)(STRICT_FILE)); if (p.problems) bad('strict-invalid', `${STRICT_FILE}: ${p.problems.join('; ')}`, 'the strict record is written by `achilles-spec-lint --retire-baseline`, never by hand'); }
    // the retirement is at zero: when the stage tip is what the tree holds, every spec is linted
    if (head && tip === head) {
      const specs = [...treeAt(root, tip).keys()].filter(isSuiteSpec);
      const left = [...(lintFiles(root, specs) || [])].filter(([, k]) => k > 0);
      if (left.length) bad('retire-not-zero', left.map(([p, k]) => `${p} ${k}`).slice(0, 8).join(', '), 'the baseline is retired only when no spec has a blocking finding, waived or not');
    }
  } else {
    // a shared piece the run re-planned mid-stage, and the close's cleanup, land on a stage of specs with a review of the content at the tip
    for (const p of state.removed || []) if (!blobAt(root, tip, p)) allowed.add(p);
    // a spec the person withdrew is deleted on the branch of the stage in flight, whichever stage it was planned for
    for (const f of state.files) if (f.status === 'withdrawn' && f.commit && gitOk(root, 'merge-base', '--is-ancestor', f.commit, tip) && !gitOk(root, 'merge-base', '--is-ancestor', f.commit, st.base)) allowed.add(f.path);
    for (const h of st.homes || []) {
      if (h.verdict === 'pass' && blobAt(root, tip, h.path) === h.objectId) allowed.add(h.path);
      else bad('home-unreviewed', h.path, `a shared home changed in stage ${n} is committed after a fresh reviewer passed that content (the stage's homes: path, objectId of the content at the tip, verdict, report)`);
    }
    const list = stageSpecs(plan, n);
    if (!list.length) bad('stage-empty', `stage ${n}`, 'the plan puts no spec in this stage');
    for (const sp of list) {
      const f = files.get(sp.path);
      if (!settledIn(sp, f, n)) out.push({ kind: 'stage-unfinished', file: sp.path, text: f ? f.status : 'not in the state file', detail: 'a stage closes when each of its specs is done, carried to a later stage with its findings, or settled by the person (a waiver, a withdrawal)' });
      // a spec carried out of this stage is done in a later one: its commit and its count are that stage's
      if (sp.stage === n && f && f.status === 'done' && f.commit && !gitOk(root, 'merge-base', '--is-ancestor', f.commit, tip)) out.push({ kind: 'commit-missing', file: sp.path, text: f.commit, detail: 'the commit of a spec done in this stage is on its branch' });
      else if (f && ['done', 'withdrawn'].includes(f.status) && f.commit && sp.stage === n && gitOk(root, 'merge-base', '--is-ancestor', f.commit, st.base)) out.push({ kind: 'commit-other-stage', file: sp.path, text: f.commit, detail: `the spec is planned for stage ${n} but its commit is before the stage's branch started: each stage's pull request carries its own specs` });
      if (f && (f.status === 'done' || f.status === 'withdrawn')) allowed.add(sp.path);
      if (f && f.was) allowed.add(f.was);
    }
    // the baseline is lowered for every spec the stage finished
    const text = gitReader(root, tip)(BASELINE_FILE);
    if (!text && blobAt(root, st.base, BASELINE_FILE) && changed.includes(BASELINE_FILE)) bad('baseline-removed', BASELINE_FILE, 'a stage of specs lowers the baseline, it never removes it: the baseline is retired at zero in a stage of its own');
    if (text) {
      let b = null;
      try { b = JSON.parse(text); } catch { bad('baseline-unreadable', BASELINE_FILE, 'the baseline at the stage tip is valid JSON'); }
      if (b) for (const sp of list) { const f = files.get(sp.path); if (sp.stage === n && f && f.status === 'done' && b.files && b.files[sp.path] && Object.values(b.files[sp.path].counts || {}).some((x) => x > 0)) out.push({ kind: 'stage-baseline-not-lowered', file: sp.path, text: `${BASELINE_FILE} still counts ${byRule(b.files[sp.path].counts)}`, detail: 'run `achilles-spec-lint --update-baseline` after each spec lands and commit it alone' }); }
    }
  }
  const stray = changed.filter((p) => !allowed.has(p) && !p.startsWith('docs/evidence/'));
  if (stray.length) bad('stage-stray', stray.slice(0, 8).join(', '), `stage ${n}'s branch changes only what the stage is about: its specs, the planned homes, support files removed on record, the baseline, the id index`);
  const run = (state.suiteRuns || []).filter((r) => r.after === `stage-${n}`).at(-1);
  const unknown = run ? (run.failed || []).filter((t) => !(state.knownRed || []).includes(t)) : [];
  if (run && st.head && !run.head) bad('stage-suite', `the suite run after stage ${n} names no commit`, 'record the commit the suite ran at (`head`): it is the stage\'s last commit');
  if (run && run.head && st.head && full(run.head) !== full(st.head)) bad('stage-suite', `the suite run after stage ${n} is at ${run.head.slice(0, 10)}, the stage ends at ${st.head.slice(0, 10)}`, 'run the suite again at the stage\'s last commit and record it with that head');
  if (!run || !run.green || unknown.length) bad('stage-suite', run ? `the suite run after stage ${n} is ${run.green && !unknown.length ? 'green' : 'red'}` : `no suite run after stage ${n} on record`, 'a stage ends with the whole suite green (every test not recorded as known red), recorded as { "after": "stage-<n>" }');
  for (const [kind, rec, def] of [['report', st.report, `stages/${n}/report.md`], ['pr', st.pr, `stages/${n}/pr.md`]]) {
    const f = path.resolve(root, rec || path.join(runDir, def));
    if (!existsSync(f)) { bad(`stage-${kind}-missing`, rec || path.join(runDir, def), kind === 'report' ? 'a stage ends with a short report: specs done, carried and settled, the baseline counts, the suite run' : 'a stage ends with the text of its pull request: title, base and head branch, what changed and how it was proved'); continue; }
    if (kind === 'report' && st.head && !readFileSync(f, 'utf8').includes(full(st.head).slice(0, 7))) bad('stage-report-stale', rec || def, `the stage report names the commit the stage ends at (${full(st.head).slice(0, 7)}): a stage that gained commits after its report is closed again (suite run, report, pull request text, this check)`);
    if (kind === 'pr') {
      const t = readFileSync(f, 'utf8');
      if (!t.includes(st.branch)) bad('stage-pr-branch', rec || def, `the pull request text names its head branch (${st.branch})`);
      if (ATTRIBUTION.test(t)) bad('stage-pr-attribution', rec || def, 'the pull request text carries no tool attribution');
    }
  }
  return out;
}

function stageCmd(root, a) {
  if (a._.length !== 2 || !/^\d+$/.test(a._[1])) throw new Usage('stage needs the state file and the stage number');
  const stateFile = path.resolve(root, a._[0]);
  const state = readJson(stateFile, 'the state file');
  const shape = schemaErrors('refactor-suite-state', state);
  if (shape.length) return fail(1, `the state file does not have the shape of schemas/refactor-suite-state.schema.json: ${shape.slice(0, 4).join('; ')}`, 'fix the named fields');
  const n = Number(a._[1]);
  const st = (state.stages || []).find((x) => x.n === n);
  if (!st) return fail(1, `the state file lists no stage ${n}`, 'list the stages in the state when the plan is approved: 0 the shared layer, then the plan\'s, then the retirement');
  const plan = state.plan && existsSync(path.resolve(root, state.plan)) ? readJson(path.resolve(root, state.plan), 'the plan') : null;
  const findings = stageFindings(root, state, plan, st, { runDir: path.relative(root, path.dirname(stateFile)) });
  const out = { ok: findings.length === 0, stage: n, kind: st.kind, branch: st.branch, findings };
  if (a.json) process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  else {
    process.stdout.write(`compliance-refactor stage ${n} (${st.kind}${st.area ? `, ${st.area}` : ''}): ${out.ok ? 'the boundary holds' : `${findings.length} finding(s)`}; branch ${st.branch}\n`);
    for (const f of findings) process.stderr.write(`[${f.kind}] ${f.file ?? `stage ${n}`}: ${f.text}\n→ ${f.detail}\n`);
  }
  return out.ok ? 0 : 1;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h') { process.stdout.write(`${USAGE}\n`); return cmd ? 0 : 2; }
  const root = projectRoot();
  try {
    const a = parse(rest);
    if (cmd === 'ledger') return ledgerCmd(root, a);
    if (cmd === 'plan') return planCmd(root, a);
    if (cmd === 'pin') return pinCmd(root, a);
    if (cmd === 'compare') return compareCmd(root, a);
    if (cmd === 'prove') return proveCmd(root, a);
    if (cmd === 'restore') return restoreCmd(root, a);
    if (cmd === 'audit') return auditCmd(root, a);
    if (cmd === 'carry') return carryCmd(root, a);
    if (cmd === 'waive') return waiveCmd(root, a);
    if (cmd === 'withdraw') return withdrawCmd(root, a);
    if (cmd === 'stage') return stageCmd(root, a);
    throw new Usage(`unknown command ${cmd}`);
  } catch (e) {
    if (e instanceof Usage) return fail(2, e.message, `use ${USAGE}`);
    throw e;
  }
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) process.exitCode = main(process.argv.slice(2));
