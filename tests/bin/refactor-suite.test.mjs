// The refactor-suite fixture (tests/bin/fixtures/refactor-suite): the task-list project with nine specs, eight
// of them legacy. This replays, without an AI and without a browser, the mechanical half of the refactor-suite
// workflow on it: what the lint and the ledger find, what the plan check refuses, that the reference refactor of
// every spec is accepted and each seeded bad refactor is refused, and that a whole run (pin, prove, commit per
// spec, audit) can only be recorded as done with its proof. The live half (a real browser, real agents) is what
// the sessions recorded in the pull request that added this fixture ran on a copy of the same project.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO, tempRoot } from './spec-lint-helpers.mjs';
import { FIXTURE, addEntries, applyRefactor, buildRefactorSuite, overlay } from './refactor-suite.build.mjs';

const CHECK = path.join(REPO, 'cli', 'compliance-refactor.mjs');
const LINT = path.join(REPO, 'cli', 'spec-lint.mjs');
const SIM = path.join(REPO, 'claude-code', 'lib', 'commit-sim.mjs');
const RUNNER = `${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(FIXTURE, 'fake-runner.mjs'))}`;
const PLAN = path.join(FIXTURE, 'plan.json');
const SANDBOX = tempRoot();
const GLOBAL = path.join(SANDBOX, 'gitconfig');
writeFileSync(GLOBAL, '');
process.on('exit', () => rmSync(SANDBOX, { recursive: true, force: true }));
const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: GLOBAL, HOME: SANDBOX };
const env = (extra = {}) => { const e = { ...process.env, ...GIT_ENV, ...extra }; delete e.CLAUDE_PROJECT_DIR; delete e.GIT_INDEX_FILE; delete e.GIT_DIR; return e; };
const git = (root, ...a) => { const r = spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', env: env() }); assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };

const SPECS = ['complete', 'filter', 'delete', 'clear', 'duplicate', 'validation', 'count', 'empty'];
const E = (name) => `tests/e2e/tasks-${name}.spec.ts`;
const R = '.achilles/runs/replay/refactor';

function project() {
  const root = buildRefactorSuite(tempRoot());
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}
/** Runs the command; returns { status, out, err, json }. */
function check(root, args, extra = {}) {
  const r = spawnSync(process.execPath, [CHECK, ...args], { cwd: root, encoding: 'utf8', env: env({ CLAUDE_PROJECT_DIR: root, FAKE_RUNNER_DIR: path.join(root, '.achilles', 'fake-runner'), ...extra }) });
  let json = null;
  if (args.includes('--json')) { try { json = JSON.parse(r.stdout); } catch { /* reported by the caller's assertion */ } }
  return { status: r.status, out: r.stdout, err: r.stderr, json };
}
const lint = (root, ...args) => {
  const r = spawnSync(process.execPath, [LINT, '--json', '--quiet', ...args], { cwd: root, encoding: 'utf8', env: env({ CLAUDE_PROJECT_DIR: root }) });
  return { status: r.status, report: JSON.parse(r.stdout) };
};
const blockingFiles = (report) => [...new Set(report.findings.filter((f) => f.severity === 'blocking' && !f.waived).map((f) => f.file))].sort();
const kinds = (json) => [...new Set(json.problems.map((p) => p.kind))].sort();
const claimsOf = (name) => path.join(FIXTURE, 'claims', `tasks-${name}.json`);
const compare = (root, name, ...more) => check(root, ['compare', E(name), '--base', 'HEAD', '--claims', claimsOf(name), '--plan', PLAN, '--json', ...more]);

test('refactor suite: the lint names the eight legacy specs and the ledger finds what repeats', () => {
  const root = project();
  const { status, report } = lint(root);
  assert.equal(status, 1);
  assert.deepEqual(blockingFiles(report), SPECS.map(E).sort());
  assert.equal(report.summary.blocking, 163);

  const l = check(root, ['ledger', '--json', '--out', `${R}/ledger.json`]);
  assert.equal(l.status, 0, l.err);
  assert.deepEqual(l.json.summary, { files: 9, tests: 13, sequences: 5, inlineSelectors: 14, nearDuplicates: 1 });
  const setup = l.json.repeats.sequences.find((s) => s.id === 'S2');
  assert.deepEqual(setup.steps, ['navigateTo "/"', "fill css=[data-testid='new-task']", "click css=[data-testid='add-task']"]);
  assert.equal(setup.tests, 11);
  assert.equal(setup.files, 9);
  assert.equal(setup.setup, true);
  // an inline selector that is already a repository entry is named with it; two are new
  const sel = Object.fromEntries(l.json.repeats.selectors.map((s) => [s.selector, s.repository]));
  assert.equal(sel["css=[data-testid='add-task']"], 'TasksPage.addTaskButton');
  assert.equal(sel["css=nav button[aria-pressed='true']"], null);
  assert.equal(sel["css=[data-testid='task-list']"], null);
  assert.deepEqual([l.json.repeats.nearDuplicates[0].a.test, l.json.repeats.nearDuplicates[0].b.test], ['TCTK-0008', 'TCTK-0009']);
  // the legacy shapes are read as what they are
  const row = (file, key) => l.json.files.find((f) => f.path === E(file)).tests.find((t) => t.key === key);
  assert.deepEqual(row('complete', 'TCTK-0003').conditional, ["click css=[data-testid='add-task'] [branch]"]);
  assert.deepEqual(row('filter', 'TCTK-0004').conditional, ["click css=[data-testid='task-toggle'] [catch]"]);
  assert.equal(row('filter', 'TCTK-0004').fixedWaits, 1);
  assert.deepEqual(row('empty', 'TCTK-0013').conditional, ["click css=[data-testid='filter-done'] [try]"]);
  assert.equal(row('clear', 'TCTK-0007').actions.filter((a) => a.startsWith('fill')).length, 3); // the loop is unrolled
});

test('refactor suite: the plan check passes the reference plan and refuses over-extraction and silence', () => {
  const root = project();
  check(root, ['ledger', '--out', `${R}/ledger.json`]);
  const plan = JSON.parse(readFileSync(PLAN, 'utf8'));
  const run = (p) => {
    const f = path.join(root, R, 'plan-under-test.json');
    writeFileSync(f, JSON.stringify(p));
    const r = check(root, ['plan', f, '--ledger', `${R}/ledger.json`, '--json']);
    return { status: r.status, kinds: r.json.findings ? [...new Set(r.json.findings.map((x) => x.kind))].sort() : ['schema'], json: r.json };
  };
  const good = run(plan);
  assert.equal(good.status, 0, JSON.stringify(good.json.findings));
  assert.deepEqual(good.json.review.map((v) => v.kind), ['repeat-declined', 'repeat-declined', 'repeat-declined', 'repeat-declined']);

  const v1 = plan.shared[0];
  // a verb for one test; a verb that wraps the action under test of one file's two tests is still two tests, so the reviewer decides that one
  assert.deepEqual(run({ ...plan, shared: [{ ...v1, usedBy: [v1.usedBy[0]] }, ...plan.shared.slice(1)] }).kinds, ['single-use']);
  // a test counted as a user that does not contain the repeat
  assert.deepEqual(run({ ...plan, shared: [{ ...v1, usedBy: [...v1.usedBy, { file: E('empty'), tests: ['TCTK-0012'] }] }, ...plan.shared.slice(1)] }).kinds, ['user-not-in-repeat']);
  // a page object under another name, and one module for everything
  assert.deepEqual(run({ ...plan, shared: [{ ...v1, name: 'TasksPage', home: 'tests/e2e/pages/TasksPage.ts' }, ...plan.shared.slice(1)] }).kinds, ['page-object']);
  const eight = Array.from({ length: 8 }, (_, i) => ({ ...v1, id: `V${i + 1}`, name: `step${i}` }));
  assert.deepEqual(run({ ...plan, shared: [...eight, ...plan.shared.slice(1)] }).kinds, ['module-too-large']);
  // a repeat passed over in silence, an undeclared selector, near-duplicates not reported or merged
  assert.deepEqual(run({ ...plan, declined: plan.declined.slice(1) }).kinds, ['repeat-unaddressed']);
  assert.deepEqual(run({ ...plan, shared: plan.shared.filter((s) => s.id !== 'E1'), specs: plan.specs.map((s) => ({ ...s, uses: (s.uses || []).filter((u) => u !== 'E1') })) }).kinds, ['selector-unaddressed']);
  assert.deepEqual(run({ ...plan, nearDuplicates: [] }).kinds, ['duplicate-unreported']);
  assert.deepEqual(run({ ...plan, nearDuplicates: [{ id: 'D1', decision: 'merge' }] }).kinds, ['schema']);
  assert.deepEqual(run({ ...plan, specs: plan.specs.filter((s) => s.path !== E('count')) }).kinds, ['spec-missing']);

  // the tree: before the layer is built, after it, and with a verb the plan does not have
  const tree = (...more) => check(root, ['plan', PLAN, '--ledger', `${R}/ledger.json`, '--tree', '--json', ...more]);
  assert.deepEqual([...new Set(tree().json.findings.map((f) => f.kind))], ['not-built']);
  addEntries(root);
  overlay(root, 'refactored');
  assert.equal(tree('--final').status, 0);
  overlay(root, 'bad/hidden-branch');
  const flows = path.join(root, 'tests/e2e/flows/tasks.ts');
  writeFileSync(flows, `${readFileSync(flows, 'utf8')}\nexport async function doEverything(steps: Steps): Promise<void> {\n  await steps.refresh();\n}\n`);
  assert.deepEqual([...new Set(tree().json.findings.map((f) => f.kind))], ['unplanned']);
});

test('refactor suite: the reference refactor of every spec keeps its assertion record, and the suite is clean after it', () => {
  const root = project();
  applyRefactor(root);
  for (const name of SPECS) {
    const r = compare(root, name);
    assert.equal(r.status, 0, `${name}: ${JSON.stringify(r.json && r.json.problems)}`);
    assert.equal(r.json.summary.dropped + r.json.summary.softened + r.json.summary.changed, 0);
  }
  // what was matched, strengthened and left for the reviewer
  assert.deepEqual(compare(root, 'count').json.tests[0].strengthened, ["text~ css=[data-testid='open-count'] \"2 open\"  →  text== css=[data-testid='open-count'] \"2 open\""]);
  assert.deepEqual(compare(root, 'complete').json.review.map((v) => v.kind), ['conditional-action-dropped']);
  assert.deepEqual(compare(root, 'empty').json.claims.used.map((c) => c.kind), ['target']);
  // the old heading selector is not the repository's: without the claim the comparison refuses
  assert.deepEqual(kinds(check(root, ['compare', E('empty'), '--base', 'HEAD', '--json']).json), ['check-dropped']);
  const after = lint(root);
  assert.equal(after.status, 0);
  assert.equal(after.report.summary.blocking, 0);
});

test('refactor suite: each seeded bad refactor is refused by the comparison', () => {
  const root = project();
  applyRefactor(root);
  const seeded = {
    'dropped-assertion': ['delete', ['check-dropped']],
    'softened-check': ['duplicate', ['check-softened']],
    'vague-check': ['empty', ['check-softened']],
    'merged-tests': ['validation', ['action-added', 'test-dropped']],
    'hidden-branch': ['complete', ['action-now-conditional', 'check-now-conditional', 'unplanned-helper']],
    'reordered-check': ['count', ['check-reordered']],
    'skipped-test': ['filter', ['test-disabled']],
  };
  for (const [bad, [name, expected]] of Object.entries(seeded)) {
    overlay(root, `bad/${bad}`);
    const r = compare(root, name);
    assert.equal(r.status, 1, bad);
    assert.deepEqual(kinds(r.json), expected, bad);
    // the lint alone would have let every one of them through
    assert.deepEqual(lint(root, E(name)).report.findings.filter((f) => f.severity === 'blocking' && f.file === E(name)), [], bad);
    overlay(root, 'refactored');
  }
});

/** One spec of a run: pin, the edit, prove, the commit. Returns the state entry. */
function refactorOne(root, name, order, { edit = () => {}, extra = {} } = {}) {
  const pin = `${R}/pins/tasks-${name}.json`;
  const proof = `${R}/proofs/tasks-${name}.json`;
  const p = check(root, ['pin', E(name), '--out', pin, '--runner', RUNNER]);
  assert.equal(p.status, 0, p.err);
  const all = overlay(root, 'refactored');
  // only this spec changes in this step: put every other refactored spec back
  for (const f of all) if (f.endsWith('.spec.ts') && f !== E(name) && git(root, 'status', '--porcelain', '--', f)) git(root, 'checkout', '--', f);
  edit();
  const pr = check(root, ['prove', E(name), '--pin', pin, '--claims', claimsOf(name), '--plan', PLAN, '--out', proof, '--runner', RUNNER, '--json'], extra);
  return { pin, proof, prove: pr };
}
function commitSpec(root, name) {
  git(root, 'add', E(name));
  git(root, 'commit', '-q', '-m', `refactor(tasks): tasks-${name} to the test baseline`);
  return { commit: git(root, 'rev-parse', 'HEAD'), objectId: git(root, 'rev-parse', `HEAD:${E(name)}`) };
}

test('refactor suite: a whole run, one commit per spec, is re-derived by the audit; a file marked done without its proof is not', () => {
  const root = project();
  const base = git(root, 'rev-parse', 'HEAD');
  check(root, ['ledger', '--out', `${R}/ledger.json`]);
  mkdirSync(path.join(root, R), { recursive: true });
  writeFileSync(path.join(root, R, 'plan.json'), readFileSync(PLAN));
  // stage 0: the run's own branch; stage 3: the shared layer alone, before any spec uses it
  git(root, 'switch', '-q', '-c', 'achilles/refactor-replay');
  addEntries(root);
  mkdirSync(path.join(root, 'tests/e2e/flows'), { recursive: true });
  writeFileSync(path.join(root, 'tests/e2e/flows/tasks.ts'), readFileSync(path.join(FIXTURE, 'refactored/tests/e2e/flows/tasks.ts.txt')));
  assert.equal(check(root, ['plan', PLAN, '--ledger', `${R}/ledger.json`, '--tree']).status, 0);
  assert.deepEqual(lint(root, 'tests/e2e/flows/tasks.ts').report.findings.filter((f) => f.severity === 'blocking' && f.file === 'tests/e2e/flows/tasks.ts'), []);
  git(root, 'add', 'tests/e2e/flows/tasks.ts', 'tests/e2e/page-repository.json');
  git(root, 'commit', '-q', '-m', 'refactor(suite): shared layer — 1 verbs, 0 fixtures, 2 repository entries');
  const layer = git(root, 'rev-parse', 'HEAD');

  const files = [{ path: 'tests/e2e/tasks-add.spec.ts', order: 1, status: 'left', reason: 'no blocking finding: already at the baseline' }];
  mkdirSync(path.join(root, R, 'claims'), { recursive: true });
  mkdirSync(path.join(root, '.achilles/runs/replay/reports'), { recursive: true });
  writeFileSync(path.join(root, '.achilles/runs/replay/reports/shared-layer-review-1.md'), 'greenlight\n');
  SPECS.forEach((name, i) => {
    const { pin, proof, prove } = refactorOne(root, name, i + 2);
    assert.equal(prove.status, 0, `${name}: ${JSON.stringify(prove.json && prove.json.failures)} ${prove.err}`);
    assert.equal(prove.json.lint.blocking, 0);
    assert.equal(prove.json.live.ok, true);
    assert.equal(prove.json.seeded.summary.bites, prove.json.seeded.summary.seeded);
    assert.ok(prove.json.seeded.summary.seeded >= 1);
    // seeding always puts the file back
    assert.equal(readFileSync(path.join(root, E(name)), 'utf8'), readFileSync(path.join(FIXTURE, `refactored/${E(name)}.txt`), 'utf8'));
    const c = commitSpec(root, name);
    const claims = `${R}/claims/tasks-${name}.json`;
    if (existsSync(claimsOf(name))) writeFileSync(path.join(root, claims), readFileSync(claimsOf(name)));
    writeFileSync(path.join(root, `.achilles/runs/replay/reports/tasks-${name}-review-1.md`), 'greenlight\n');
    files.push({ path: E(name), order: i + 2, status: 'done', rounds: 1, pin, proof, ...(existsSync(claimsOf(name)) ? { claims } : {}), review: { verdict: 'pass', objectId: c.objectId, report: `.achilles/runs/replay/reports/tasks-${name}-review-1.md`, cycle: 1 }, commit: c.commit, blocking: { before: 1, after: 0 } });
  });
  const state = {
    'refactor-suite-state-version': 1, 'run-id': 'replay', mode: 'autonomous', status: 'complete', pass: 1, base: { branch: 'main', commit: base }, branch: 'achilles/refactor-replay', runner: RUNNER,
    baseline: { recorded: false, before: { blocking: 163, files: 8 }, after: { blocking: 0, files: 0 } }, plan: `${R}/plan.json`, planStatus: 'approved',
    shared: [{ id: 'V1', status: 'committed', commit: layer }], sharedReview: { verdict: 'pass', objectId: git(root, 'rev-parse', `${layer}:tests/e2e/flows/tasks.ts`), report: '.achilles/runs/replay/reports/shared-layer-review-1.md', cycle: 1 }, files, suiteRuns: [{ after: 'close', green: true, passed: 13, failed: [] }], updatedAt: new Date().toISOString(),
  };
  const audit = (s) => { writeFileSync(path.join(root, R, 'state.json'), JSON.stringify(s)); const r = check(root, ['audit', `${R}/state.json`, '--json']); assert.ok(r.json, `${r.err}\n${r.out}`); return r; };
  const ok = audit(state);
  assert.equal(ok.status, 0, JSON.stringify(ok.json.findings));
  assert.deepEqual(ok.json.summary, { files: 9, done: 8, doneAndProved: 8, notRefactored: 1, pending: 0, findings: 0 });
  assert.equal(lint(root).report.summary.blocking, 0);
  assert.equal(check(root, ['plan', PLAN, '--ledger', `${R}/ledger.json`, '--tree', '--final']).status, 0);

  // one audit, a different untruth per file: each is found, and attributed to its file
  const by = (name) => state.files.find((x) => x.path === E(name));
  const lies = {
    [E('complete')]: (x) => ({ ...x, proof: `${R}/proofs/none.json` }),
    [E('filter')]: (x) => ({ ...x, proof: by('delete').proof }),
    [E('delete')]: (x) => ({ ...x, pin: by('clear').pin }),
    [E('clear')]: (x) => ({ ...x, review: { ...x.review, objectId: by('duplicate').review.objectId } }),
    [E('duplicate')]: (x) => ({ ...x, review: { ...x.review, verdict: 'fail' } }),
    [E('validation')]: (x) => ({ ...x, commit: layer }),
    [E('count')]: (x) => ({ path: x.path, order: x.order, status: 'left', reason: 'recorded as already at the baseline' }),
  };
  const lied = audit({ ...state, branch: 'main', suiteRuns: [{ after: 'close', green: false, failed: ['TCTK-0004'] }], files: state.files.filter((x) => x.path !== E('empty')).map((x) => (lies[x.path] ? lies[x.path](x) : x)) });
  assert.equal(lied.status, 1);
  const perFile = {};
  for (const x of lied.json.findings) (perFile[x.file ?? 'run'] ??= new Set()).add(x.kind);
  const expected = {
    run: ['on-base-branch', 'suite-not-green', 'unrecorded-change'],
    [E('empty')]: ['file-unaccounted'],
    [E('complete')]: ['proof-missing'],
    [E('filter')]: ['proof-stale', 'proof-mismatch'],
    [E('delete')]: ['pin-stale'],
    [E('clear')]: ['review-stale'],
    [E('duplicate')]: ['review-missing'],
    [E('validation')]: ['commit-not-alone', 'proof-stale', 'review-stale'],
    [E('count')]: ['not-restored'],
  };
  assert.deepEqual(Object.keys(perFile).sort(), Object.keys(expected).sort());
  for (const [k, want] of Object.entries(expected)) for (const kind of want) assert.ok(perFile[k].has(kind), `${k}: ${kind} not in ${[...perFile[k]]}`);
  const found = (st) => [...new Set(audit(st).json.findings.map((x) => x.kind))].sort();
  // a done entry without its records does not have the state's shape; a file in flight is not a complete run
  assert.deepEqual(found({ ...state, files: state.files.map((x) => (x.path === E('complete') ? { path: x.path, order: x.order, status: 'done' } : x)) }), ['state-shape']);
  assert.deepEqual(found({ ...state, files: state.files.map((x) => (x.path === E('complete') ? { path: x.path, order: x.order, status: 'proved', pin: x.pin } : x)) }), ['file-unfinished', 'unrecorded-change']);
  // what the state cannot waive or leave out: a record kept elsewhere, a verdict with no report, a layer nobody reviewed,
  // a run called green with a failed test, a pin taken without a live run, a file left with findings
  const one = (name, f) => ({ ...state, files: state.files.map((x) => (x.path === E(name) ? f(x) : x)) });
  assert.deepEqual(found(one('empty', (x) => ({ ...x, claims: claimsOf('empty') }))), ['record-outside-run']);
  assert.deepEqual(found(one('clear', (x) => ({ ...x, review: { ...x.review, report: '.achilles/runs/replay/reports/none.md' } }))), ['review-missing']);
  assert.deepEqual(found({ ...state, sharedReview: undefined }), ['shared-unreviewed']);
  assert.deepEqual(found({ ...state, suiteRuns: [{ after: 'close', green: true, passed: 12, failed: ['TCTK-0001'] }] }), ['suite-not-green']);
  assert.deepEqual(found({ ...state, knownRed: ['TCTK-0001'], suiteRuns: [{ after: 'close', green: true, passed: 12, failed: ['TCTK-0001'] }] }), []);
  assert.deepEqual(found({ ...state, runner: 'npx playwright test' }), ['runner-differs']);
  const pinFile = path.join(root, by('filter').pin);
  const pinWas = readFileSync(pinFile, 'utf8');
  const noRun = JSON.parse(pinWas);
  writeFileSync(pinFile, JSON.stringify({ ...noRun, runner: null, tests: noRun.tests.map((t) => ({ ...t, standing: 'not-run' })) }));
  assert.ok(found(state).includes('pin-not-run'));
  writeFileSync(pinFile, pinWas);
  // a proof weakened by its flags stays weakened whatever the entry says
  const proofFile = path.join(root, by('filter').proof);
  const proofWas = readFileSync(proofFile, 'utf8');
  writeFileSync(proofFile, JSON.stringify({ ...JSON.parse(proofWas), flags: { repeat: 1, seed: true, seedMax: 1 } }));
  assert.deepEqual(found(one('filter', (x) => ({ ...x, seedingWaived: 'the application cannot be mutated here' }))), ['proof-weakened']);
  writeFileSync(proofFile, proofWas);
  // the same content failing twice before it passed is not a proof run once more
  const attempts = path.join(root, R, 'proofs', 'attempts.jsonl');
  const logWas = readFileSync(attempts, 'utf8');
  assert.equal(logWas.trim().split('\n').length, SPECS.length);
  const failedOnce = JSON.stringify({ file: E('filter'), objectId: by('filter').review.objectId, ok: false, at: 'x', failures: ['red-elsewhere'] });
  writeFileSync(attempts, `${failedOnce}\n${logWas}`);
  assert.deepEqual(found(state), []);
  writeFileSync(attempts, `${failedOnce}\n${failedOnce}\n${logWas}`);
  assert.deepEqual(found(state), ['proof-rerun']);
  writeFileSync(attempts, logWas);
  // the branch the run started from moved; the tree is on another branch than the run's
  git(root, 'branch', '-f', 'main', 'HEAD');
  assert.deepEqual(found(state), ['base-branch-moved']);
  git(root, 'branch', '-f', 'main', base);
  git(root, 'switch', '-q', 'main');
  assert.ok(found(state).includes('wrong-branch'));
});

test('refactor suite: a bad refactor committed anyway is caught from the commit, whatever the state file says', () => {
  const root = project();
  const base = git(root, 'rev-parse', 'HEAD');
  mkdirSync(path.join(root, R), { recursive: true });
  writeFileSync(path.join(root, R, 'plan.json'), readFileSync(PLAN));
  addEntries(root);
  overlay(root, 'refactored');
  for (const f of SPECS) git(root, 'checkout', '--', E(f));
  git(root, 'add', '-A', 'tests');
  git(root, 'commit', '-q', '-m', 'refactor(suite): shared layer');
  git(root, 'switch', '-q', '-c', 'achilles/refactor-replay');
  // the honest proof is of the good refactor; the commit then records the bad one
  const { pin, proof, prove } = refactorOne(root, 'delete', 2);
  assert.equal(prove.status, 0, prove.err);
  overlay(root, 'bad/dropped-assertion');
  const c = commitSpec(root, 'delete');
  const state = {
    'refactor-suite-state-version': 1, 'run-id': 'replay', mode: 'autonomous', status: 'close', pass: 1, base: { branch: 'main', commit: git(root, 'rev-parse', 'main') }, branch: 'achilles/refactor-replay', runner: 'fake',
    baseline: { recorded: false, before: { blocking: 163, files: 8 } }, plan: `${R}/plan.json`,
    files: [{ path: E('delete'), order: 2, status: 'done', rounds: 1, pin, proof, review: { verdict: 'pass', objectId: c.objectId, report: 'r.md' }, commit: c.commit }], updatedAt: new Date().toISOString(),
  };
  writeFileSync(path.join(root, R, 'state.json'), JSON.stringify(state));
  const a = check(root, ['audit', `${R}/state.json`, '--json']);
  assert.equal(a.status, 1);
  const k = [...new Set(a.json.findings.map((f) => f.kind))].sort();
  assert.ok(k.includes('record-weaker') && k.includes('proof-stale'), k.join(','));
});

test('refactor suite: prove refuses each way a spec can fail, and never leaves a seeded expectation behind', () => {
  const root = project();
  addEntries(root);
  mkdirSync(path.join(root, 'tests/e2e/flows'), { recursive: true });
  writeFileSync(path.join(root, 'tests/e2e/flows/tasks.ts'), readFileSync(path.join(FIXTURE, 'refactored/tests/e2e/flows/tasks.ts.txt')));
  git(root, 'add', '-A', 'tests');
  git(root, 'commit', '-q', '-m', 'layer');
  // a pin is of the committed content: an edited file is refused
  const spec = path.join(root, E('duplicate'));
  const legacy = readFileSync(spec, 'utf8');
  writeFileSync(spec, `${legacy}\n// touched\n`);
  const early = check(root, ['pin', E('duplicate'), '--out', `${R}/pins/x.json`, '--runner', RUNNER]);
  assert.equal(early.status, 1);
  assert.match(early.err, /differs from HEAD/);
  writeFileSync(spec, legacy);

  // weaker record: not proved, and the lint (clean) is not what says so
  const soft = refactorOne(root, 'duplicate', 2, { edit: () => overlay(root, 'bad/softened-check') });
  assert.equal(soft.prove.status, 1);
  assert.equal(soft.prove.json.lint.blocking, 0);
  assert.equal(soft.prove.json.comparison.ok, false);
  assert.match(soft.prove.json.failures.join('\n'), /weaker after the edit/);
  git(root, 'checkout', '--', '.');

  // the lint still has findings: the legacy file "refactored" by leaving it as it was
  const lazy = refactorOne(root, 'delete', 3, { edit: () => git(root, 'checkout', '--', E('delete')) });
  assert.equal(lazy.prove.status, 1);
  assert.ok(lazy.prove.json.lint.blocking > 0);
  git(root, 'checkout', '--', '.');

  // another file edited with the spec: a spec is refactored alone
  const wide = refactorOne(root, 'clear', 5, { edit: () => writeFileSync(path.join(root, 'tests/e2e/flows/tasks.ts'), `${readFileSync(path.join(root, 'tests/e2e/flows/tasks.ts'), 'utf8')}\n// loosened\n`) });
  assert.equal(wide.prove.status, 1);
  assert.match(wide.prove.json.failures.join('\n'), /touched other files \(tests\/e2e\/flows\/tasks\.ts\)/);
  git(root, 'checkout', '--', '.');

  // green before, red after
  const red = refactorOne(root, 'count', 4, { extra: { FAKE_RUNNER_RED: 'open count follows' } });
  assert.equal(red.prove.status, 1);
  assert.equal(red.prove.json.comparison.ok, true);
  assert.equal(red.prove.json.live.ok, false);
  assert.match(red.prove.json.failures.join('\n'), /was green before the edit and is known-red after it/);
  git(root, 'checkout', '--', '.');
});

test('refactor suite: restore puts a given-up spec back with everything its rounds left behind, and refuses a committed one', () => {
  const root = project();
  addEntries(root);
  mkdirSync(path.join(root, 'tests/e2e/flows'), { recursive: true });
  writeFileSync(path.join(root, 'tests/e2e/flows/tasks.ts'), readFileSync(path.join(FIXTURE, 'refactored/tests/e2e/flows/tasks.ts.txt')));
  git(root, 'add', '-A', 'tests');
  git(root, 'commit', '-q', '-m', 'layer');
  const legacy = readFileSync(path.join(root, E('complete')), 'utf8');
  const layer = readFileSync(path.join(root, 'tests/e2e/flows/tasks.ts'), 'utf8');
  // the person's note was in the tree before the spec was pinned: it is not the rounds'
  writeFileSync(path.join(root, 'MY-NOTES.md'), 'mine\n');
  // the round: a hidden branch in a new verb file, the shared module loosened, the spec staged
  const bad = refactorOne(root, 'complete', 2, { edit: () => { overlay(root, 'bad/hidden-branch'); writeFileSync(path.join(root, 'tests/e2e/flows/tasks.ts'), `${layer}\n// loosened\n`); git(root, 'add', E('complete')); } });
  assert.equal(bad.prove.status, 1);
  assert.match(bad.prove.json.failures.join('\n'), /touched other files/);
  assert.equal(existsSync(path.join(root, 'tests/e2e/flows/complete.ts')), true);
  const wrong = check(root, ['restore', E('complete'), '--pin', `${R}/pins/tasks-delete.json`]);
  assert.equal(wrong.status, 2);
  const onMain = check(root, ['restore', E('complete'), '--pin', bad.pin]);
  assert.equal(onMain.status, 1);
  assert.match(onMain.err, /not on a refactor-suite work branch/);
  assert.equal(existsSync(path.join(root, 'tests/e2e/flows/complete.ts')), true);
  git(root, 'switch', '-q', '-c', 'achilles/refactor-replay');
  const back = check(root, ['restore', E('complete'), '--pin', bad.pin, '--json']);
  assert.equal(back.status, 0, back.err);
  assert.equal(readFileSync(path.join(root, 'MY-NOTES.md'), 'utf8'), 'mine\n');
  assert.equal(existsSync(path.join(root, R, 'restored', 'tests/e2e/flows/complete.ts')), true);
  assert.deepEqual(back.json.removed, ['tests/e2e/flows/complete.ts']);
  assert.deepEqual(back.json.restored.sort(), ['tests/e2e/flows/tasks.ts', E('complete')].sort());
  assert.equal(readFileSync(path.join(root, E('complete')), 'utf8'), legacy);
  assert.equal(readFileSync(path.join(root, 'tests/e2e/flows/tasks.ts'), 'utf8'), layer);
  assert.equal(existsSync(path.join(root, 'tests/e2e/flows/complete.ts')), false);
  assert.equal(git(root, 'status', '--porcelain'), '?? MY-NOTES.md');
  rmSync(path.join(root, 'MY-NOTES.md'));
  // the next spec is proved in a tree the failed one no longer touches
  const next = refactorOne(root, 'filter', 3);
  assert.equal(next.prove.status, 0, JSON.stringify(next.prove.json && next.prove.json.failures));
  commitSpec(root, 'filter');
  // a spec that was committed is not restored: it is reverted
  const late = check(root, ['restore', E('filter'), '--pin', next.pin]);
  assert.equal(late.status, 1);
  assert.match(late.err, /committed since/);
});

test('refactor suite: a seeded run that fails before its check is run once more; one that keeps failing there is not a proof', () => {
  const root = project();
  addEntries(root);
  mkdirSync(path.join(root, 'tests/e2e/flows'), { recursive: true });
  writeFileSync(path.join(root, 'tests/e2e/flows/tasks.ts'), readFileSync(path.join(FIXTURE, 'refactored/tests/e2e/flows/tasks.ts.txt')));
  git(root, 'add', '-A', 'tests');
  git(root, 'commit', '-q', '-m', 'layer');
  const once = refactorOne(root, 'filter', 2, { extra: { FAKE_RUNNER_STUMBLE: 'once' } });
  assert.equal(once.prove.status, 0, JSON.stringify(once.prove.json && once.prove.json.failures));
  const rows = once.prove.json.seeded.tests.flatMap((t) => t.checks.filter((c) => c.result !== 'not-seeded'));
  assert.equal(rows.filter((c) => c.retried).length, 1);
  assert.ok(rows.every((c) => c.result === 'bites'));
  git(root, 'checkout', '--', '.');
  const always = refactorOne(root, 'duplicate', 3, { extra: { FAKE_RUNNER_STUMBLE: 'always' } });
  assert.equal(always.prove.status, 1);
  assert.match(always.prove.json.failures.join('\n'), /red-elsewhere/);
  assert.equal(readFileSync(path.join(root, E('duplicate')), 'utf8'), readFileSync(path.join(FIXTURE, `refactored/${E('duplicate')}.txt`), 'utf8'));
});

test('refactor suite: a spec pinned without a live run is not proved by a red test', () => {
  const root = project();
  addEntries(root);
  mkdirSync(path.join(root, 'tests/e2e/flows'), { recursive: true });
  writeFileSync(path.join(root, 'tests/e2e/flows/tasks.ts'), readFileSync(path.join(FIXTURE, 'refactored/tests/e2e/flows/tasks.ts.txt')));
  git(root, 'add', '-A', 'tests');
  git(root, 'commit', '-q', '-m', 'layer');
  const pin = `${R}/pins/tasks-delete.json`;
  assert.equal(check(root, ['pin', E('delete'), '--out', pin, '--no-run']).status, 0);
  overlay(root, 'refactored');
  for (const f of SPECS) if (f !== 'delete') git(root, 'checkout', '--', E(f));
  const r = check(root, ['prove', E('delete'), '--pin', pin, '--plan', PLAN, '--out', `${R}/proofs/tasks-delete.json`, '--runner', RUNNER, '--json'], { FAKE_RUNNER_RED: 'TCTK-0005' });
  assert.equal(r.status, 1);
  assert.match(r.json.failures.join('\n'), /TCTK-0005 was not-run before the edit and is known-red after it/);
});

test('refactor suite: a check that cannot fail is found by the seeded run', () => {
  const root = project();
  addEntries(root);
  mkdirSync(path.join(root, 'tests/e2e/flows'), { recursive: true });
  writeFileSync(path.join(root, 'tests/e2e/flows/tasks.ts'), readFileSync(path.join(FIXTURE, 'refactored/tests/e2e/flows/tasks.ts.txt')));
  git(root, 'add', '-A', 'tests');
  git(root, 'commit', '-q', '-m', 'layer');
  const r = refactorOne(root, 'validation', 2, { extra: { FAKE_RUNNER_VACUOUS: 'verifyInputValue' } });
  assert.equal(r.prove.status, 1);
  const rows = r.prove.json.seeded.tests.flatMap((t) => t.checks.map((c) => `${t.key} ${c.result}`));
  assert.equal(rows.filter((x) => x.endsWith('survives')).length, 1);
  assert.equal(rows.filter((x) => x.endsWith('bites')).length, 5);
  assert.match(r.prove.json.failures.join('\n'), /did not turn its test red/);
  assert.equal(readFileSync(path.join(root, E('validation')), 'utf8'), readFileSync(path.join(FIXTURE, `refactored/${E('validation')}.txt`), 'utf8'));
  assert.equal(existsSync(path.join(root, R, 'proofs', 'seeding-backup', 'tests__e2e__tasks-validation.spec.ts.before-seeding')), false);
});

test('refactor suite: the commit gate lets the shared layer and a refactored spec through', () => {
  const root = project();
  applyRefactor(root);
  git(root, 'add', 'tests/e2e/flows/tasks.ts', 'tests/e2e/page-repository.json', E('complete'));
  const input = { cwd: root, git: [], steps: [], commit: { all: false, include: false, paths: [], cwd: root }, root, lint: LINT, budgetMs: 5000, timeoutMs: 900000 };
  const r = spawnSync(process.execPath, [SIM], { input: JSON.stringify(input), encoding: 'utf8', env: env() });
  assert.equal(r.status, 0, r.stderr);
  const sim = JSON.parse(r.stdout);
  assert.equal(sim.ran, true);
  assert.deepEqual(sim.findings, []);
});

test('compliance-refactor: usage and unknown input exit 2 with what to do', () => {
  const root = project();
  for (const args of [[], ['frobnicate'], ['compare', E('delete')], ['plan', PLAN], ['prove', E('delete')], ['pin', E('delete')], ['audit'], ['compare', E('delete'), '--base', 'no-such-ref']]) {
    const r = check(root, args);
    assert.equal(r.status, 2, args.join(' '));
    if (args.length) assert.match(r.err, /→ Do: /, args.join(' '));
  }
});
