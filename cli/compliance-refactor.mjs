#!/usr/bin/env node
// cli/compliance-refactor.mjs — the mechanical checks of the refactor-suite workflow
// (skills/achilles-orchestrator/workflows/refactor-suite.md). No AI is involved in any of them.
//
//   compliance-refactor ledger [specs…] [--out <ledger.json>]
//       every test of the suite as action and check lines, and what repeats: step sequences two or more tests
//       share, selectors written inline, near-duplicate tests
//   compliance-refactor plan <plan.json> --ledger <ledger.json> [--tree [--final]] [--render <plan.md>]
//       the suite plan against the ledger (nothing that repeats passed over, no single-use verb, no module that
//       collects every verb, no page object, near-duplicates reported); --tree also checks the shared layer as
//       built, --final the use each piece ended with
//   compliance-refactor pin <spec> --out <pin.json> [--runner "<cmd>"] [--no-run]
//       the assertion record of a spec before any edit (refused when the file differs from HEAD), with each
//       test's result on the live application
//   compliance-refactor compare <spec> --base <ref> [--was <old path>] [--claims <f>] [--plan <f>]
//       the record at <ref> against the working tree: nothing dropped, softened, made conditional, reordered
//       or merged
//   compliance-refactor prove <spec> --pin <pin.json> --out <proof.json> [--claims <f>] [--plan <f>]
//                                  [--runner "<cmd>"] [--repeat <n>] [--no-seed] [--seed-max <n>]
//       the whole proof of one refactored spec: the lint (no blocking finding in the file), the comparison, the
//       live run against the pinned results, and one seeded wrong expectation per check that must turn the
//       test red; a green test none of whose checks could be seeded is not proved unless the claims say why
//   compliance-refactor restore <spec> --pin <pin.json>
//       a spec given up after the round limit, put back: the spec as the pin recorded it, and everything else
//       the rounds left in the tree (changed files restored, new files removed)
//   compliance-refactor audit <state.json>
//       every file a run recorded as done, re-derived from the commits: its own commit, the pin of the content
//       before it, the comparison recomputed, the proof and the review verdict of the content committed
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
import { BASELINE_FILE, INDEX_FILE } from './lib/spec-lint/ids.mjs';
import { Extractor, RECORD_VERSION } from './lib/compliance-refactor/extract.mjs';
import { compareRecords, renderComparison } from './lib/compliance-refactor/compare.mjs';
import { buildLedger } from './lib/compliance-refactor/ledger.mjs';
import { checkPlan, renderPlan } from './lib/compliance-refactor/plan.mjs';
import { runSpec, standings, biteCheck, DEFAULT_RUNNER } from './lib/compliance-refactor/live.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOC = 'skills/achilles-orchestrator/workflows/refactor-suite.md';
const USAGE = 'compliance-refactor ledger [specs…] [--out <f>] | plan <plan.json> --ledger <f> [--tree [--final]] [--render <f>] | pin <spec> --out <f> [--runner "<cmd>"] [--no-run] | compare <spec> --base <ref> [--was <path>] [--claims <f>] [--plan <f>] | prove <spec> --pin <f> --out <f> [--claims <f>] [--plan <f>] [--runner "<cmd>"] [--repeat <n>] [--no-seed] [--seed-max <n>] | restore <spec> --pin <f> | audit <state.json>   (each takes --json)';
const SPEC_FILE = /\.(spec|test)\.[cm]?[jt]sx?$/;
const SKIP_DIRS = new Set(['node_modules', '.git', 'evidence', 'inspect', 'perf', 'test-results', 'playwright-report', '.achilles']);

class Usage extends Error {}
const posix = (p) => p.split(path.sep).join('/');
const fail = (code, what, todo) => { process.stderr.write(`[compliance-refactor] ${what}\n→ Do: ${todo}\n→ Why/how: ${DOC}\n`); return code; };

function parse(argv) {
  const a = { _: [], json: false, tree: false, final: false, run: true, seed: true, repeat: 3, seedMax: 0 };
  const VALUE = { '--out': 'out', '--ledger': 'ledger', '--render': 'render', '--runner': 'runner', '--base': 'base', '--was': 'was', '--claims': 'claims', '--plan': 'plan', '--pin': 'pin', '--repeat': 'repeat', '--seed-max': 'seedMax', '--after': 'after' };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.startsWith('--') && x.includes('=') ? x.indexOf('=') : -1;
    const flag = eq > 0 ? x.slice(0, eq) : x;
    if (flag === '--json') a.json = true;
    else if (flag === '--tree') a.tree = true;
    else if (flag === '--final') { a.final = true; a.tree = true; }
    else if (flag === '--no-run') a.run = false;
    else if (flag === '--no-seed') a.seed = false;
    else if (VALUE[flag]) {
      const v = eq > 0 ? x.slice(eq + 1) : argv[++i];
      if (v === undefined || v === '') throw new Usage(`${flag} needs a value`);
      a[VALUE[flag]] = ['repeat', 'seedMax'].includes(VALUE[flag]) ? Number(v) : v;
      if (VALUE[flag] === 'repeat') a.repeatGiven = true;
      if (['repeat', 'seedMax'].includes(VALUE[flag]) && !Number.isInteger(a[VALUE[flag]])) throw new Usage(`${flag} needs a whole number`);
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
const publicRecord = (r) => ({ ...r, tests: r.tests.map((t) => ({ ...t, entries: t.entries.map(({ bite, ...e }) => ({ ...e, seedable: !!bite })) })) });

// ── ledger ──

function ledgerCmd(root, a) {
  const files = specFiles(root, a._);
  if (!files.length) return fail(2, `no spec files found under ${root}/tests`, 'name the spec files, or run from the project root');
  const x = new Extractor({ root, read: treeReader(root) });
  const records = files.map((f) => x.record(f));
  const ledger = buildLedger(records, { repository: x.repository(null) });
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
  const r = checkPlan(plan, ledger, { tree: a.tree ? treeOf(root, plan, a.final) : null });
  if (a.render) writeFileSync(path.resolve(root, a.render), renderPlan(plan, ledger));
  if (a.json) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  else {
    const s = r.summary;
    process.stdout.write(`compliance-refactor plan: ${r.ok ? 'passes' : `${s.findings} finding(s)`}; ${s.verbs} verb(s), ${s.fixtures} fixture(s), ${s.entries} repository entr${s.entries === 1 ? 'y' : 'ies'}; ${s.refactor} of ${s.specs} spec(s) to refactor${a.tree ? (a.final ? '; checked against the tree, final use included' : '; checked against the tree') : ''}\n`);
    for (const f of r.findings) process.stderr.write(`[${f.kind}] ${f.id}: ${f.text}\n→ ${f.detail}\n`);
    for (const v of r.review) process.stdout.write(`  to review [${v.kind}] ${v.id}: ${v.text}${v.reason ? ` (${v.reason})` : ''}\n`);
  }
  return r.ok ? 0 : 1;
}

// ── pin ──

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
    run = runSpec({ root, runner: a.runner || DEFAULT_RUNNER, target: rel, repeat: a.repeatGiven ? a.repeat : 1 });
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

  const run = runSpec({ root, runner, target: rel, repeat: a.repeat });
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
  if (run.error) failures.push(`the spec could not be run: ${run.error}`);

  let seeded = null;
  if (a.seed && !run.error) {
    seeded = biteCheck({ root, rel, record: after, green, runner, backupDir, max: a.seedMax });
    // a green test none of whose checks was shown to fail is not proved, unless the claims say why no failure can be induced
    for (const k of seeded.summary.notShown) {
      if (!green.has(k)) continue;
      const waived = (claims.unseeded || []).find((u) => u.test === k && String(u.reason || '').length >= 15);
      if (waived) { seeded.waived = [...(seeded.waived || []), { test: k, reason: waived.reason }]; notes.push(`no failure was induced for ${k}: ${waived.reason} (the reviewer decides whether that holds)`); } else failures.push(`no seeded wrong expectation turned ${k} red: ${seeded.tests.find((t) => t.key === k)?.reason || 'none of its checks could be seeded'}; write the expectation as a literal or a constant in the test, or state in the claims (unseeded) why no failure can be induced`);
    }
    const unseeded = seeded.tests.flatMap((t) => (green.has(t.key) ? t.checks.filter((c) => c.result === 'not-seeded').map((c) => `${t.key}: ${c.text} (${c.what})`) : []));
    if (unseeded.length) notes.push(`${unseeded.length} check(s) were not seeded and are the reviewer's to judge: ${unseeded.slice(0, 8).join('; ')}`);
    if (!seeded.ok) failures.push(`a seeded wrong expectation did not turn its test red at the check: ${seeded.tests.flatMap((t) => t.checks.filter((c) => ['survives', 'red-elsewhere', 'no-result'].includes(c.result)).map((c) => `${t.key} ${c.result} (${c.text})`)).slice(0, 6).join('; ')}`);
  }
  const proof = {
    'refactor-proof-version': 1, otherChanges: others, file: rel, was: was === rel ? null : was, base: pin.commit, objectId: git(root, 'hash-object', '--', path.join(root, rel)), provedAt: new Date().toISOString(),
    lint, comparison: result,
    live: { runner, command: run.command, repeat: a.repeat, tests: liveRows, ok: !run.error && liveRows.every((r) => r.ok) },
    seeded: seeded ? { ...seeded, ran: true } : { ran: false, ok: null, reason: a.seed ? 'the spec could not be run' : 'not run (--no-seed)', tests: [], summary: null },
    flags: { repeat: a.repeat, seed: a.seed, seedMax: a.seedMax }, notes,
    failures, ok: failures.length === 0,
  };
  writeJson(path.resolve(root, a.out), proof);
  // every attempt is kept: a proof run again until it passes shows in the audit
  appendFileSync(path.join(path.dirname(path.resolve(root, a.out)), 'attempts.jsonl'), `${JSON.stringify({ file: rel, objectId: proof.objectId, ok: proof.ok, at: proof.provedAt, failures: failures.slice(0, 3) })}\n`);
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
    if (baseNow && baseNow !== base) bad('base-branch-moved', null, `${state.base.branch} is at ${baseNow.slice(0, 10)}, the run started from ${base.slice(0, 10)}`, 'the branch the run started from has new commits: the run never commits there, so find out who did before going on');
    if (state.status === 'complete') {
      const last = (state.suiteRuns || []).at(-1);
      if (!last || last.after !== 'close' || !last.green) bad('suite-not-green', null, last ? `the last suite run (${last.after}) is ${last.green ? 'green' : 'red'}` : 'no suite run on record', 'a run is complete only after the whole suite ran green at the close');
      for (const f of state.files) if (!['done', 'restored', 'skipped', 'left'].includes(f.status)) bad('file-unfinished', f.path, f.status, 'a complete run leaves no file in flight');
    }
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
      if (['restored', 'skipped', 'left'].includes(f.status)) {
        if (!f.reason) no('reason-missing', f.status, 'a file that was not refactored is named with the reason');
        if (blobAt(root, base, f.path) !== blobAt(root, headSha, f.path)) no('not-restored', f.path, `the file is recorded as ${f.status} and differs from the commit the run started from`);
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
        const failedSame = existsSync(attemptsFile) ? readFileSync(attemptsFile, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((x) => x && x.file === f.path && x.objectId === afterId && !x.ok) : [];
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
        const shown = proof.seeded && proof.seeded.ran ? proof.seeded.tests.filter((t) => !t.shown && (proof.live.tests.find((l) => l.key === t.key) || {}).after === 'green' && !(proof.seeded.waived || []).some((w) => w.test === t.key)) : [];
        if (shown.length) no('seeding-not-shown', shown.map((t) => t.key).join(', '), 'a green test with no seeded failure is not proved');
        if (!proof.seeded || !proof.seeded.ran) { if (!f.seedingWaived) no('seeding-missing', 'no seeded-failure result', 'each test is shown to fail when it should, or the file entry says why it could not be (seedingWaived)'); }
        else if (!proof.seeded.ok) no('seeding-failed', 'a seeded wrong expectation left a test green', 'a check that cannot fail is fixed before the file is done');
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
    const top = tryGit(root, 'rev-parse', '--show-prefix') || '';
    const allowed = new Set([BASELINE_FILE, INDEX_FILE, '.gitignore', ...(state.removed || []), ...state.files.filter((f) => f.status === 'done').flatMap((f) => [f.path, f.was].filter(Boolean)), ...((plan && plan.shared) || []).map((s) => s.home)].map((p) => `${top}${p}`));
    const changed = (tryGit(root, 'diff', '--name-only', '--no-renames', state.base.commit, 'HEAD') || '').split('\n').filter(Boolean);
    const stray = changed.filter((p) => !allowed.has(p) && !p.startsWith(`${top}docs/evidence/`));
    if (stray.length) bad('unrecorded-change', null, stray.slice(0, 8).join(', '), 'the branch changes a file that is neither a done spec, a planned home, the baseline, the id index nor a removed file on record: every change of a run is recorded, and a config, a fixture or a repository change outside the plan is not a refactor of a spec');
    const backups = path.join(path.dirname(stateFile), 'proofs', 'seeding-backup');
    if (existsSync(backups) && readdirSync(backups).length) bad('seed-left-behind', null, readdirSync(backups).join(', '), 'a proof was stopped while a wrong expectation was seeded: run prove for that spec again (it restores the spec first)');
  }
  const done = rows.filter((r) => r.status === 'done');
  const out = { ok: findings.length === 0, summary: { files: rows.length, done: done.length, doneAndProved: done.filter((r) => !r.checks.length).length, notRefactored: rows.filter((r) => ['restored', 'skipped', 'left'].includes(r.status)).length, pending: rows.filter((r) => !['done', 'restored', 'skipped', 'left'].includes(r.status)).length, findings: findings.length }, files: rows, findings };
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
  if (!head || blobAt(root, head, rel) !== pin.objectId) return fail(1, `${rel} at HEAD is not the content the pin recorded: the spec was committed since`, 'a committed spec is taken back with git revert (workflow stage 5), not restored');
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
    throw new Usage(`unknown command ${cmd}`);
  } catch (e) {
    if (e instanceof Usage) return fail(2, e.message, `use ${USAGE}`);
    throw e;
  }
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) process.exitCode = main(process.argv.slice(2));
