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

const SPECS = ['complete', 'filter', 'delete', 'clear', 'count', 'duplicate', 'validation', 'empty'];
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
  // this replay is about the per-file records, on one branch: the stages are the staged replay's (stages-missing set aside here)
  const audit = (s) => {
    writeFileSync(path.join(root, R, 'state.json'), JSON.stringify(s));
    const r = check(root, ['audit', `${R}/state.json`, '--json']);
    assert.ok(r.json, `${r.err}\n${r.out}`);
    if (s.status === 'complete' && !s.stages && r.json.findings.some((x) => x.kind === 'stages-missing')) {
      r.json.findings = r.json.findings.filter((x) => x.kind !== 'stages-missing');
      r.json.summary.findings = r.json.findings.length;
      if (!r.json.findings.length) r.status = 0;
    }
    return r;
  };
  const ok = audit(state);
  assert.ok(check(root, ['audit', `${R}/state.json`, '--json']).json.findings.some((x) => x.kind === 'stages-missing'));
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

test('refactor suite: a staged run to zero — each stage on its own branch, a spec carried and then settled by the person, the baseline retired', () => {
  const root = project();
  const specLint = (...a) => spawnSync(process.execPath, [LINT, ...a], { cwd: root, encoding: 'utf8', env: env({ CLAUDE_PROJECT_DIR: root }) });
  // the person's baseline, recorded before the run (its pre-commit check is not run in this replay)
  assert.equal(specLint('--init-baseline').status, 0);
  git(root, 'config', '--unset', 'core.hooksPath');
  git(root, 'add', 'tests/compliance-baseline.json', '.githooks');
  git(root, 'commit', '-q', '-m', 'chore(test): compliance baseline');
  const base = git(root, 'rev-parse', 'HEAD');
  check(root, ['ledger', '--out', `${R}/ledger.json`]);
  const planFile = `${R}/plan.json`;
  // with the id pattern pinned by the baseline, the untitled test of the count spec is one more blocking finding
  const plan0 = JSON.parse(readFileSync(PLAN, 'utf8'));
  const p1 = (planWithoutBaseline) => check(root, ['plan', planWithoutBaseline, '--ledger', `${R}/ledger.json`, '--json']);
  writeFileSync(path.join(root, planFile), JSON.stringify(plan0));
  assert.deepEqual(p1(planFile).json.findings.map((f) => [f.kind, f.id]), [['findings-mismatch', E('count')]]);
  plan0.specs.find((x) => x.path === E('count')).findings['TB-I1'] = 1;
  writeFileSync(path.join(root, planFile), JSON.stringify(plan0, null, 2));
  const planCheck = () => check(root, ['plan', planFile, '--ledger', `${R}/ledger.json`, '--json']);
  const p0 = planCheck();
  assert.equal(p0.status, 0, JSON.stringify(p0.json && p0.json.findings));
  assert.equal(p0.json.summary.stages, 2);
  const planNow = () => JSON.parse(readFileSync(path.join(root, planFile), 'utf8'));

  const stem = 'achilles/refactor-replay-stage-';
  const RUN = '.achilles/runs/replay';
  mkdirSync(path.join(root, RUN, 'reports'), { recursive: true });
  const specsIn = (n) => planNow().specs.filter((x) => x.stage === n).map((x) => x.path);
  const state = {
    'refactor-suite-state-version': 1, 'run-id': 'replay', mode: 'standard', status: 'shared-layer', pass: 1, base: { branch: 'main', commit: base }, branch: `${stem}0`, runner: RUNNER,
    baseline: { recorded: true, before: { blocking: 163, files: 8 }, after: null, retired: null }, plan: planFile, planStatus: 'approved', stage: 0,
    stages: [{ n: 0, kind: 'shared', status: 'pending', branch: `${stem}0` }, { n: 1, kind: 'specs', area: 'list', specs: specsIn(1), status: 'pending', branch: `${stem}1` }, { n: 2, kind: 'specs', area: 'entry', specs: specsIn(2), status: 'pending', branch: `${stem}2` }],
    shared: [], files: [{ path: E('add'), order: 1, status: 'left', reason: 'no blocking finding: already at the baseline' }], suiteRuns: [], updatedAt: new Date().toISOString(),
  };
  const saveState = () => writeFileSync(path.join(root, R, 'state.json'), JSON.stringify(state, null, 2));
  const st = (n) => state.stages.find((x) => x.n === n);
  const open = (n, kind = 'specs') => {
    const tip = git(root, 'rev-parse', 'HEAD');
    git(root, 'switch', '-q', '-c', `${stem}${n}`);
    if (!st(n)) state.stages.push({ n, kind, status: 'pending', branch: `${stem}${n}` });
    Object.assign(st(n), { status: 'in-progress', base: tip });
    Object.assign(state, { stage: n, branch: `${stem}${n}` });
  };
  const boundary = (n, { green = true, pr = `refactor: stage ${n} of the suite to the test baseline\n\nhead: ${stem}${n}\n` } = {}) => {
    state.suiteRuns = state.suiteRuns.filter((r) => r.after !== `stage-${n}`);
    const at = git(root, 'rev-parse', 'HEAD');
    state.suiteRuns.push({ after: `stage-${n}`, head: at, green, passed: green ? 13 : 12, failed: green ? [] : ['TCTK-0004'] });
    const dir = path.join(root, R, 'stages', String(n));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'report.md'), `# Stage ${n}\n\nEnds at ${at.slice(0, 7)}.\n`);
    writeFileSync(path.join(dir, 'pr.md'), pr);
    saveState();
    const r = check(root, ['stage', `${R}/state.json`, String(n), '--json']);
    assert.ok(r.json, r.err);
    return { status: r.status, kinds: [...new Set(r.json.findings.map((f) => f.kind))].sort() };
  };
  const closeStage = (n) => { Object.assign(st(n), { status: 'closed', head: git(root, 'rev-parse', 'HEAD'), approved: 'yes, go on' }); saveState(); };
  const lower = (name) => {
    assert.equal(specLint('--update-baseline').status, 0);
    git(root, 'add', 'tests/compliance-baseline.json');
    git(root, 'commit', '-q', '-m', `chore(test): lower compliance baseline after tasks-${name}`);
    return git(root, 'rev-parse', 'HEAD');
  };
  const doSpec = (name, order, n, { skipLower = false } = {}) => {
    const { pin, proof, prove } = refactorOne(root, name, order);
    assert.equal(prove.status, 0, `${name}: ${JSON.stringify(prove.json && prove.json.failures)} ${prove.err}`);
    const c = commitSpec(root, name);
    let claims;
    if (existsSync(claimsOf(name))) { claims = `${R}/claims/tasks-${name}.json`; mkdirSync(path.join(root, R, 'claims'), { recursive: true }); writeFileSync(path.join(root, claims), readFileSync(claimsOf(name))); }
    const report = `${RUN}/reports/tasks-${name}-review-1.md`;
    writeFileSync(path.join(root, report), 'pass\n');
    state.files.push({ path: E(name), order, stage: n, status: 'done', rounds: 1, pin, proof, ...(claims ? { claims } : {}), review: { verdict: 'pass', objectId: c.objectId, report, cycle: 1 }, commit: c.commit, ...(skipLower ? {} : { baselineCommit: lower(name) }), blocking: { before: 1, after: 0 } });
  };
  const giveUp = (name, order, n) => {
    const pin = `${R}/pins/tasks-${name}.json`;
    assert.equal(check(root, ['pin', E(name), '--out', pin, '--runner', RUNNER]).status, 0);
    // the rounds' edits, then the restore that takes them back
    overlay(root, 'refactored');
    assert.equal(check(root, ['restore', E(name), '--pin', pin]).status, 0);
    const f = state.files.find((x) => x.path === E(name));
    const entry = { path: E(name), order, stage: n, status: 'restored', rounds: 3, pin, reason: 'the check on #legacy-total is red once its swallowed failure is gone', openFindings: [`tasks-${name}-c3-C-01`] };
    if (f) Object.assign(f, entry); else state.files.push(entry);
    saveState();
  };
  const closeRun = () => { state.suiteRuns = state.suiteRuns.filter((r) => r.after !== 'close'); state.suiteRuns.push({ after: 'close', green: true, passed: 13, failed: [] }); };
  const carry = (name, ...more) => check(root, ['carry', E(name), '--plan', planFile, '--state', `${R}/state.json`, '--json', ...more]);
  const audit = () => { saveState(); const r = check(root, ['audit', `${R}/state.json`, '--json']); assert.ok(r.json, `${r.err}\n${r.out}`); return { status: r.status, kinds: [...new Set(r.json.findings.map((x) => x.kind))].sort(), json: r.json }; };

  // stage 0: the shared layer alone, on its own branch
  open(0, 'shared');
  addEntries(root);
  mkdirSync(path.join(root, 'tests/e2e/flows'), { recursive: true });
  writeFileSync(path.join(root, 'tests/e2e/flows/tasks.ts'), readFileSync(path.join(FIXTURE, 'refactored/tests/e2e/flows/tasks.ts.txt')));
  git(root, 'add', 'tests/e2e/flows/tasks.ts', 'tests/e2e/page-repository.json');
  git(root, 'commit', '-q', '-m', 'refactor(suite): shared layer — 1 verbs, 0 fixtures, 2 repository entries');
  const layer = git(root, 'rev-parse', 'HEAD');
  writeFileSync(path.join(root, RUN, 'reports/shared-layer-review-1.md'), 'greenlight\n');
  state.shared = [{ id: 'V1', status: 'committed', commit: layer }];
  assert.deepEqual(boundary(0).kinds, ['shared-unreviewed']);
  state.sharedReview = { verdict: 'pass', objectId: git(root, 'rev-parse', `${layer}:tests/e2e/flows/tasks.ts`), report: `${RUN}/reports/shared-layer-review-1.md`, cycle: 1 };
  assert.deepEqual(boundary(0), { status: 0, kinds: [] });
  closeStage(0);

  // stage 1: five specs of one area, each with its commit and the lowered baseline
  open(1);
  ['complete', 'filter', 'delete', 'clear'].forEach((name, i) => doSpec(name, i + 2, 1));
  doSpec('count', 6, 1, { skipLower: true });
  // the boundary refuses a spec whose count is still in the baseline, a red suite, a pull request text with attribution
  assert.deepEqual(boundary(1).kinds, ['stage-baseline-not-lowered']);
  state.files.at(-1).baselineCommit = lower('count');
  assert.deepEqual(boundary(1, { green: false }).kinds, ['stage-suite']);
  assert.deepEqual(boundary(1, { pr: `refactor: stage 1\n\nhead: ${stem}1\n\nCo-Authored-By: a tool <x@example.invalid>\n` }).kinds, ['stage-pr-attribution']);
  // a stage that ends while one of its specs is still in flight has not ended, and its change is not on record
  state.files.find((x) => x.path === E('count')).status = 'proved';
  assert.deepEqual(boundary(1).kinds, ['stage-stray', 'stage-unfinished']);
  state.files.find((x) => x.path === E('count')).status = 'done';
  assert.deepEqual(boundary(1), { status: 0, kinds: [] });
  closeStage(1);
  // a suite run recorded at another commit than the stage's head is not the stage's run
  state.suiteRuns.push({ after: 'stage-1', green: true, passed: 13, failed: [], head: layer });
  saveState();
  assert.deepEqual([...new Set(check(root, ['stage', `${R}/state.json`, '1', '--json']).json.findings.map((f) => f.kind))], ['stage-suite']);
  state.suiteRuns.at(-1).head = st(1).head;
  saveState();
  assert.equal(check(root, ['stage', `${R}/state.json`, '1']).status, 0);

  // the person merges stage 1 and their branch moves on: stage 2 starts from it, since it holds stage 1
  const onMain = (file, text, msg) => { git(root, 'switch', '-q', 'main'); writeFileSync(path.join(root, file), text); git(root, 'add', file); git(root, 'commit', '-q', '-m', msg); return git(root, 'rev-parse', 'HEAD'); };
  const notes = onMain('NOTES.md', 'landed on main meanwhile\n', 'docs: a note of the person');
  git(root, 'merge', '-q', '--no-ff', '-m', 'Merge stage 1', `${stem}1`);

  // stage 2: two specs done; the third is given up after three rounds and carried to a new stage with its findings
  open(2);
  doSpec('duplicate', 7, 2);
  // the base branch moves again and the stage takes it in: what main changed is not the stage's
  onMain('CHANGES.md', 'later on main\n', 'docs: a change of the person');
  git(root, 'switch', '-q', `${stem}2`);
  git(root, 'merge', '-q', '--no-edit', 'main');
  assert.ok(!boundary(2).kinds.includes('stage-stray'));
  // a change of the stage's own outside the plan is still refused, also to a file main brought in
  writeFileSync(path.join(root, 'NOTES.md'), 'edited on the stage\n');
  git(root, 'commit', '-q', '-am', 'docs: a stray edit');
  const strayRun = check(root, ['stage', `${R}/state.json`, '2', '--json']);
  assert.ok(strayRun.json.findings.some((f) => f.kind === 'stage-stray' && /NOTES\.md/.test(f.text)), JSON.stringify(strayRun.json.findings));
  writeFileSync(path.join(root, 'NOTES.md'), 'landed on main meanwhile\n');
  git(root, 'commit', '-q', '-am', 'docs: take the stray edit back');
  doSpec('validation', 8, 2);
  giveUp('empty', 9, 2);
  assert.deepEqual(boundary(2).kinds, ['stage-unfinished']);
  const c1 = carry('empty');
  assert.equal(c1.status, 0, c1.err);
  assert.deepEqual([c1.json.from, c1.json.to, c1.json.newStage, c1.json.findings], [2, 3, true, ['tasks-empty-c3-C-01']]);
  Object.assign(state, JSON.parse(readFileSync(path.join(root, R, 'state.json'), 'utf8')));
  const carried = planNow().specs.find((x) => x.path === E('empty'));
  assert.deepEqual([carried.stage, carried.carried.length, carried.carried[0].from], [3, 1, 2]);
  assert.deepEqual([st(3).kind, st(3).specs, state.files.find((x) => x.path === E('empty')).status], ['specs', [E('empty')], 'pending']);
  assert.equal(planCheck().status, 0, JSON.stringify(planCheck().json.findings));
  assert.deepEqual(boundary(2), { status: 0, kinds: [] });
  closeStage(2);

  // stage 3: given up again; carrying it a second time needs the person's ruling (NEEDS_CONTEXT)
  open(3);
  giveUp('empty', 9, 3);
  const c2 = carry('empty');
  assert.equal(c2.status, 1);
  assert.equal(c2.json.needsRuling, true);
  assert.deepEqual(c2.json.stages, [2, 3]);
  assert.match(c2.err, /NEEDS_CONTEXT/);
  // one more stage is the person's to allow, by name
  assert.equal(carry('empty', '--ruling', 'yes, try it once more in a new stage', '--by', 'the orchestrator').status, 1);
  state.status = 'needs-ruling';
  assert.deepEqual(boundary(3).kinds, ['stage-unfinished']);
  // a complete run with the spec at its findings and no waiver is refused
  closeRun();
  state.status = 'complete';
  assert.ok(audit().kinds.includes('leftover-unwaived'));
  // left out of the state file and turned into a 'leave' in the plan, it is still found: the audit lints every spec at HEAD
  const planWas = readFileSync(path.join(root, planFile), 'utf8');
  const hidden = JSON.parse(planWas);
  hidden.specs = hidden.specs.map((x) => (x.path === E('empty') ? { path: x.path, order: x.order, action: 'leave' } : x));
  writeFileSync(path.join(root, planFile), JSON.stringify(hidden));
  const allFiles = state.files;
  state.files = allFiles.filter((x) => x.path !== E('empty'));
  assert.ok(audit().json.findings.some((x) => x.kind === 'leftover-unwaived' && x.file === E('empty')));
  state.files = allFiles;
  writeFileSync(path.join(root, planFile), planWas);
  // only the person waives
  const waive = (by, ...more) => check(root, ['waive', E('empty'), '--plan', planFile, '--by', by, '--reason', 'the legacy total is no longer part of the app', '--ruling', 'waive it for now, I will decide about the test later', '--json', ...more]);
  assert.equal(waive('the orchestrator').status, 1);
  assert.equal(waive('reviewer').status, 1);
  assert.equal(waive('Dana Smit').status, 0);
  assert.equal(planNow().specs.find((x) => x.path === E('empty')).waiver.grantedBy, 'Dana Smit');
  assert.deepEqual(boundary(3), { status: 0, kinds: [] });
  closeStage(3);
  closeRun();
  // waived: the run may end, the baseline keeps the spec's count and stays
  const waived = audit();
  assert.equal(waived.status, 0, JSON.stringify(waived.json.findings));
  // a stage after a stop the person did not approve is refused outside autonomous mode
  delete st(1).approved;
  assert.deepEqual(audit().kinds, ['stage-unapproved']);
  st(1).approved = 'yes, go on';

  // the person lifts the waiver and takes the spec out of the suite instead: deleted in a commit of its own
  assert.equal(waive('Dana Smit', '--lift').status, 0);
  assert.ok(audit().kinds.includes('leftover-unwaived'));
  assert.equal(check(root, ['withdraw', E('empty'), '--plan', planFile, '--by', 'assistant', '--ruling', 'delete the empty-list test']).status, 1);
  assert.equal(check(root, ['withdraw', E('empty'), '--plan', planFile, '--by', 'Dana Smit', '--ruling', 'delete the empty-list test, it checks nothing we ship']).status, 0);
  git(root, 'rm', '-q', E('empty'));
  git(root, 'commit', '-q', '-m', 'test: withdraw tasks-empty.spec.ts on the person\'s ruling');
  const gone = git(root, 'rev-parse', 'HEAD');
  Object.assign(state.files.find((x) => x.path === E('empty')), { status: 'withdrawn', commit: gone, reason: 'withdrawn on the person\'s ruling' });
  for (const k of ['pin', 'openFindings']) delete state.files.find((x) => x.path === E('empty'))[k];
  lower('empty');
  // stage 3 gained commits after it closed: it is closed again at its new head
  assert.deepEqual(boundary(3).kinds, ['stage-report-stale', 'stage-suite']);
  delete st(3).head;
  st(3).status = 'in-progress';
  assert.deepEqual(boundary(3), { status: 0, kinds: [] });
  // a spec withdrawn on the branch of a stage it is not planned for is no stray change there
  const keep = readFileSync(path.join(root, planFile), 'utf8');
  const moved = planNow();
  moved.specs.find((x) => x.path === E('empty')).stage = 2;
  writeFileSync(path.join(root, planFile), JSON.stringify(moved, null, 2));
  assert.ok(!boundary(3).kinds.includes('stage-stray'));
  writeFileSync(path.join(root, planFile), keep);
  closeStage(3);
  closeRun();
  // nothing is waived now and the suite is at zero: the baseline must be retired
  assert.deepEqual(audit().kinds, ['baseline-not-retired']);

  // the retire stage: its own branch, the retirement its own commit
  open(4, 'retire');
  state.status = 'retire';
  const retired = specLint('--retire-baseline');
  assert.equal(retired.status, 0, retired.stderr);
  git(root, 'add', 'tests/compliance-baseline.json', 'tests/compliance-strict.json');
  git(root, 'commit', '-q', '-m', 'chore(test): retire compliance baseline at zero');
  assert.deepEqual(boundary(4).kinds, ['baseline-not-retired']);
  state.baseline.retired = { commit: git(root, 'rev-parse', 'HEAD'), stage: 4 };
  assert.deepEqual(boundary(4), { status: 0, kinds: [] });
  closeStage(4);
  Object.assign(state, { status: 'complete', baseline: { ...state.baseline, after: { blocking: 0, files: 0 } } });
  const final = audit();
  assert.equal(final.status, 0, JSON.stringify(final.json.findings));
  assert.deepEqual(final.json.summary, { files: 9, done: 7, doneAndProved: 7, notRefactored: 2, pending: 0, findings: 0 });
  // a stage whose branch does not start at the tip of the stage before; a stage left open; a run with no stages
  const base2 = st(2).base;
  st(2).base = st(0).head;
  assert.ok(audit().kinds.includes('stage-not-stacked'));
  // a commit of the base branch that does not hold the stage before is no start for a stage either
  st(2).base = notes;
  assert.ok(audit().kinds.includes('stage-not-stacked'));
  st(2).base = base2;
  st(4).status = 'in-progress';
  assert.deepEqual(audit().kinds, ['stage-open']);
  st(4).status = 'closed';
  // a stage report that does not name the stage's last commit, a suite run that names no commit
  const report3 = path.join(root, R, 'stages', '3', 'report.md');
  const report3Was = readFileSync(report3, 'utf8');
  writeFileSync(report3, '# Stage 3\n');
  assert.deepEqual(audit().kinds, ['stage-report-stale']);
  writeFileSync(report3, report3Was);
  const run4 = state.suiteRuns.find((r) => r.after === 'stage-4');
  delete run4.head;
  assert.deepEqual(audit().kinds, ['stage-suite']);
  run4.head = st(4).head;
  const stagesWere = state.stages;
  delete state.stages;
  assert.ok(audit().kinds.includes('stages-missing'));
  state.stages = stagesWere;
  // a state that says no baseline was recorded is read against the commit the run started from
  state.baseline.recorded = false;
  assert.deepEqual(audit().kinds, ['baseline-record-mismatch']);
  state.baseline.recorded = true;
  // a spec carried out of a stage and done in a later one is not held to the earlier stage's branch
  const emptyWas = { ...state.files.find((x) => x.path === E('empty')) };
  Object.assign(state.files.find((x) => x.path === E('empty')), { ...state.files.find((x) => x.path === E('duplicate')), path: E('empty'), stage: 3, commit: emptyWas.commit });
  saveState();
  assert.equal(check(root, ['stage', `${R}/state.json`, '2']).status, 0);
  Object.assign(state.files.find((x) => x.path === E('empty')), emptyWas);
  saveState();
  // each stage's branch holds the one before it; the baseline cannot be lowered or recorded again once retired
  for (const n of [1, 2, 3, 4]) assert.equal(spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', `${stem}${n - 1}`, `${stem}${n}`], { env: env() }).status, 0);
  assert.notEqual(specLint('--update-baseline').status, 0);
  assert.notEqual(specLint('--init-baseline').status, 0);

  // with a published base branch, only what the person published is theirs to take in
  const stageFiles = () => check(root, ['stage', `${R}/state.json`, '4', '--json']).json.findings.filter((f) => f.kind === 'stage-stray').map((f) => f.text).join(' ');
  const origin = tempRoot();
  git(origin, 'init', '-q', '--bare');
  git(root, 'remote', 'add', 'origin', origin);
  git(root, 'push', '-q', 'origin', 'main');
  git(root, 'branch', '-q', '--set-upstream-to=origin/main', 'main');
  onMain('PUBLISHED.md', 'published by the person\n', 'docs: published');
  // the person's own edit to a spec the run left alone is no restore the run failed to make
  const kept = state.files.find((x) => ['restored', 'skipped', 'left'].includes(x.status)).path;
  onMain(kept, `${readFileSync(path.join(root, kept), 'utf8')}\n// the person's edit\n`, 'test: the person edits a spec');
  git(root, 'push', '-q', 'origin', 'main');
  git(root, 'switch', '-q', `${stem}4`);
  git(root, 'merge', '-q', '--no-edit', 'main');
  assert.doesNotMatch(stageFiles(), /PUBLISHED\.md/);
  assert.ok(!audit().kinds.includes('unrecorded-change'));
  assert.ok(!audit().kinds.includes('not-restored'));
  // a commit only on the local base branch, merged into the stage, is the stage's change
  onMain('LOCAL.md', 'only on the local main\n', 'docs: local only');
  git(root, 'switch', '-q', `${stem}4`);
  git(root, 'merge', '-q', '--no-edit', 'main');
  assert.match(stageFiles(), /LOCAL\.md/);
  assert.ok(audit().kinds.includes('unrecorded-change'));
  git(root, 'rm', '-q', 'LOCAL.md');
  git(root, 'commit', '-q', '-m', 'docs: take the local file back');
  assert.doesNotMatch(stageFiles(), /LOCAL\.md/);
  // the person merging a stage takes nothing off the record: a stray of the stage's own is still the stage's
  writeFileSync(path.join(root, 'playwright.config.ts'), `${readFileSync(path.join(root, 'playwright.config.ts'), 'utf8')}\n// a stray edit\n`);
  git(root, 'commit', '-q', '-am', 'chore: a stray config edit');
  git(root, 'switch', '-q', 'main');
  git(root, 'merge', '-q', '--no-ff', '-m', 'Merge stage 4', `${stem}4`);
  git(root, 'push', '-q', 'origin', 'main');
  git(root, 'switch', '-q', `${stem}4`);
  assert.match(stageFiles(), /playwright\.config\.ts/);
  assert.ok(audit().kinds.includes('unrecorded-change'));
  // a stage fast-forwarded onto the base branch that merged it can no longer tell its changes from the person's
  const stage4 = git(root, 'rev-parse', 'HEAD');
  git(root, 'merge', '-q', '--ff-only', 'main');
  const onBase = check(root, ['stage', `${R}/state.json`, '4', '--json']).json.findings.map((f) => f.kind);
  assert.ok(onBase.includes('stage-on-base'), onBase.join());
  assert.match(stageFiles(), /playwright\.config\.ts/);
  git(root, 'reset', '-q', '--hard', stage4);
  // a stage the person squash-merged, then merged back in, still owns its stray
  git(root, 'switch', '-q', 'main');
  git(root, 'reset', '-q', '--hard', 'HEAD^');
  git(root, 'merge', '-q', '--squash', `${stem}4`);
  git(root, 'commit', '-q', '-m', 'Squash stage 4');
  git(root, 'push', '-q', '--force', 'origin', 'main');
  git(root, 'switch', '-q', `${stem}4`);
  git(root, 'merge', '-q', '--no-edit', 'main');
  assert.match(stageFiles(), /playwright\.config\.ts/);
  assert.doesNotMatch(stageFiles(), /PUBLISHED\.md/);
  // the person fast-forwarding their branch onto the stage is no fast-forward of the stage onto theirs
  git(root, 'switch', '-q', 'main');
  git(root, 'merge', '-q', '--ff-only', `${stem}4`);
  onMain('LATER.md', 'the person, later\n', 'docs: later');
  git(root, 'push', '-q', 'origin', 'main');
  git(root, 'switch', '-q', `${stem}4`);
  git(root, 'merge', '-q', '--no-ff', '--no-edit', 'main');
  const later = check(root, ['stage', `${R}/state.json`, '4', '--json']).json.findings;
  assert.ok(!later.some((f) => f.kind === 'stage-on-base'), JSON.stringify(later));
  assert.doesNotMatch(stageFiles(), /LATER\.md/);
  assert.match(stageFiles(), /playwright\.config\.ts/);
  // a base branch named by its remote-tracking ref (origin/main) is found as well
  state.base.branch = 'origin/main';
  saveState();
  assert.doesNotMatch(stageFiles(), /LATER\.md/);
  assert.match(stageFiles(), /playwright\.config\.ts/);
  state.base.branch = 'main';
  saveState();
  rmSync(origin, { recursive: true, force: true });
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

test('refactor suite: a presence check whose seeded absence passes too fails the proof until a claim names that check', { timeout: 600000 }, () => {
  const root = project();
  addEntries(root);
  mkdirSync(path.join(root, 'tests/e2e/flows'), { recursive: true });
  writeFileSync(path.join(root, 'tests/e2e/flows/tasks.ts'), readFileSync(path.join(FIXTURE, 'refactored/tests/e2e/flows/tasks.ts.txt')));
  git(root, 'add', '-A', 'tests');
  git(root, 'commit', '-q', '-m', 'layer');
  // the runner lets the seeded absence pass, as a toast that closes itself would
  const extra = { FAKE_RUNNER_VACUOUS: 'verifyAbsence' };
  const r = refactorOne(root, 'delete', 1, { extra });
  assert.equal(r.prove.status, 1);
  const transient = r.prove.json.seeded.tests.flatMap((t) => t.checks.filter((c) => c.transient).map((c) => ({ test: t.key, line: c.line })));
  assert.equal(transient.length, 1, JSON.stringify(r.prove.json.seeded.tests));
  assert.match(r.prove.json.failures.join('\n'), /passed its seeded absence too/);
  const prove = (claims) => {
    const file = path.join(root, R, 'claims-delete.json');
    writeFileSync(file, JSON.stringify(claims));
    return check(root, ['prove', E('delete'), '--pin', r.pin, '--claims', file, '--plan', PLAN, '--out', r.proof, '--runner', RUNNER, '--json'], extra);
  };
  // a test-level claim does not excuse the check; a claim naming the check's line does
  const reason = 'the empty state is replaced by the list once a task is added';
  assert.equal(prove({ unseeded: [{ test: transient[0].test, reason }] }).status, 1);
  const ok = prove({ unseeded: [{ ...transient[0], reason }] });
  assert.equal(ok.status, 0, JSON.stringify(ok.json && ok.json.failures));
  assert.match(ok.json.notes.join('\n'), /passed its seeded absence too: the empty state/);
  // a seeded run that stumbles before the check is run again, and a swap that then passes is still transient
  const again = check(root, ['prove', E('delete'), '--pin', r.pin, '--claims', path.join(root, R, 'claims-delete.json'), '--plan', PLAN, '--out', r.proof, '--runner', RUNNER, '--json'], { ...extra, FAKE_RUNNER_STUMBLE: 'verifyAbsence' });
  const row = again.json.seeded.tests.flatMap((t) => t.checks).find((c) => c.transient);
  assert.equal(row.retried, true, 'the transient swap is the run that stumbled');
  assert.equal(again.status, 0, JSON.stringify(again.json && again.json.failures));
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
