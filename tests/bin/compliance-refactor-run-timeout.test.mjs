// compliance-refactor: every live run (pin, prove, each seeded run) was killed with SIGKILL after 540 s, with no way to
// give a paced spec longer, and a kill skips the test's teardown (an open request left behind, sent again on the
// rerun). The limit is now an option (--run-timeout, or runTimeout in the plan, for the spec or the whole plan), and
// a run that reaches it is stopped gracefully: SIGINT to its process group, a grace period for the teardown
// (--run-grace / runGrace, default 120 s), and SIGKILL only after that. A timed-out run is reported as timed out,
// never as a failed one, and a seeded run that timed out is not run again.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Extractor } from '../../cli/lib/compliance-refactor/extract.mjs';
import { biteCheck, runSpec } from '../../cli/lib/compliance-refactor/live.mjs';
import { REPO, tempRoot } from './spec-lint-helpers.mjs';

const CHECK = path.join(REPO, 'cli', 'compliance-refactor.mjs');
const FAKE = path.join(REPO, 'tests', 'bin', 'fixtures', 'run-timeout', 'fake-runner.mjs');
const RUNNER = `${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE)}`;
const SPEC = 'tests/e2e/slow.spec.ts';
const SPEC_TEXT = `import { test, expect } from '@playwright/test';
test('SLOW-0001 · a paced send', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#status')).toHaveText('sent');
});
`;
// process groups are POSIX: the graceful stop is not tried on Windows
const POSIX = process.platform !== 'win32';
const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1' };

function project() {
  const root = tempRoot();
  mkdirSync(path.join(root, 'tests/e2e'), { recursive: true });
  writeFileSync(path.join(root, SPEC), SPEC_TEXT);
  writeFileSync(path.join(root, 'package.json'), '{ "name": "slow", "private": true }');
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'init');
  return root;
}
/** Sets the fake runner's environment for one call and puts it back. */
function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return fn(); } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const marks = (mark) => (existsSync(mark) ? readFileSync(mark, 'utf8') : '');
const cli = (root, args, vars) => spawnSync(process.execPath, [CHECK, ...args], { cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, ...GIT_ENV, ...vars } });

test('a run that ends in time is read as before', () => {
  const root = project();
  try {
    const run = runSpec({ root, runner: RUNNER, target: SPEC, timeoutMs: 20000, graceMs: 1000 });
    assert.equal(run.timedOut, false);
    assert.equal(run.error, null);
    assert.deepEqual(run.tests.map((t) => [t.title, t.status]), [['SLOW-0001 · a paced send', 'passed']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a run that times out is stopped with SIGINT to its whole group, and its teardown runs before the run returns', { skip: !POSIX && 'process groups are POSIX' }, () => {
  const root = project();
  const mark = path.join(root, 'mark');
  try {
    const t0 = Date.now();
    const run = withEnv({ FAKE_HANG: 'full', FAKE_MARK: mark }, () => runSpec({ root, runner: RUNNER, target: SPEC, timeoutMs: 1000, graceMs: 8000 }));
    assert.equal(run.timedOut, true);
    assert.equal(run.killed, false);
    assert.deepEqual(run.tests, []);
    assert.match(run.error, /timed out after 1 s: it was stopped with SIGINT and ended within the grace period, its teardown run/);
    // the teardown is a grandchild that only the group's signal reaches, and it finished before runSpec returned
    assert.equal(marks(mark), 'teardown\n');
    assert.ok(Date.now() - t0 < 8000, 'it did not wait for the whole grace period');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a run still going after the grace period is killed, the whole group, and says so', { skip: !POSIX && 'process groups are POSIX' }, () => {
  const root = project();
  const mark = path.join(root, 'mark');
  try {
    const run = withEnv({ FAKE_HANG: 'full', FAKE_MARK: mark, FAKE_STUBBORN: '1' }, () => runSpec({ root, runner: RUNNER, target: SPEC, timeoutMs: 1000, graceMs: 1500 }));
    assert.equal(run.timedOut, true);
    assert.equal(run.killed, true);
    assert.match(run.error, /still running after the 2 s grace period, so it was killed and its teardown may not have finished/);
    assert.equal(marks(mark), '');
    const pid = Number(readFileSync(`${mark}.pid`, 'utf8'));
    assert.equal(alive(pid), false, 'the process that ignored SIGINT is gone');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a report written on the way out of a timed-out run is not read as a failed run', { skip: !POSIX && 'process groups are POSIX' }, () => {
  const root = project();
  const mark = path.join(root, 'mark');
  try {
    const run = withEnv({ FAKE_HANG: 'full', FAKE_MARK: mark, FAKE_REPORT_ON_STOP: '1' }, () => runSpec({ root, runner: RUNNER, target: SPEC, timeoutMs: 1000, graceMs: 8000 }));
    assert.equal(run.timedOut, true);
    assert.deepEqual(run.tests, [], 'the interrupted test is not reported as failed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a seeded run that times out is timed-out (never bites) and is not run again', { skip: !POSIX && 'process groups are POSIX' }, () => {
  const root = project();
  const mark = path.join(root, 'mark');
  const runs = path.join(root, 'runs');
  try {
    const record = new Extractor({ root, read: (rel) => { try { return readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } } }).record(SPEC);
    const key = record.tests[0].key;
    const res = withEnv({ FAKE_HANG: 'single', FAKE_MARK: mark, FAKE_RUNS: runs }, () => biteCheck({ root, rel: SPEC, record, green: new Set([key]), runner: RUNNER, backupDir: path.join(root, 'backup'), timeoutMs: 1000, graceMs: 8000 }));
    const c = res.tests[0].checks.find((x) => x.result !== 'not-seeded');
    assert.equal(c.result, 'timed-out');
    assert.match(c.detail, /timed out after 1 s/);
    assert.equal(c.retried, undefined);
    assert.equal(res.ok, false);
    assert.equal(res.summary.timedOut, 1);
    assert.equal(readFileSync(runs, 'utf8').trim().split('\n').length, 1, 'one run, no retry');
    assert.equal(marks(mark), 'teardown\n');
    assert.equal(readFileSync(path.join(root, SPEC), 'utf8'), SPEC_TEXT, 'the spec is restored');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('pin takes the limit from --run-timeout, else from the plan (the spec, then the whole plan), and reports a timeout as one', { skip: !POSIX && 'process groups are POSIX' }, () => {
  const root = project();
  const mark = path.join(root, 'mark');
  try {
    const hang = { FAKE_HANG: 'full', FAKE_MARK: mark };
    const r = cli(root, ['pin', SPEC, '--out', 'pin.json', '--runner', RUNNER, '--run-timeout', '1', '--run-grace', '8'], hang);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /could not be pinned: the run timed out after 1 s/);
    assert.match(r.stderr, /--run-timeout <seconds>, or runTimeout for the spec in the plan/);
    assert.equal(marks(mark), 'teardown\n');
    assert.equal(existsSync(path.join(root, 'pin.json')), false);
    // the plan's value for the spec, and the plan's own; the flag wins over both
    for (const plan of [{ specs: [{ path: SPEC, runTimeout: 1 }] }, { runTimeout: 1, specs: [] }, { runTimeout: 600, specs: [{ path: SPEC, runTimeout: 1 }] }]) {
      rmSync(mark, { force: true });
      writeFileSync(path.join(root, 'plan.json'), JSON.stringify(plan));
      const p = cli(root, ['pin', SPEC, '--out', 'pin.json', '--runner', RUNNER, '--plan', 'plan.json', '--run-grace', '8'], hang);
      assert.equal(p.status, 2, `${JSON.stringify(plan)}: ${p.stderr}`);
      assert.match(p.stderr, /timed out after 1 s/);
    }
    writeFileSync(path.join(root, 'plan.json'), JSON.stringify({ runTimeout: 600, specs: [] }));
    const f = cli(root, ['pin', SPEC, '--out', 'pin.json', '--runner', RUNNER, '--plan', 'plan.json', '--run-timeout', '1', '--run-grace', '8'], hang);
    assert.match(f.stderr, /timed out after 1 s/);
    // an option that is no number of seconds is refused
    assert.match(cli(root, ['pin', SPEC, '--out', 'pin.json', '--run-timeout', '0']).stderr, /--run-timeout needs a number of seconds of 1 or more/);
    assert.match(cli(root, ['pin', SPEC, '--out', 'pin.json', '--run-grace', 'soon']).stderr, /--run-grace needs a whole number/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('prove records the limits it ran with, and reports a timed-out live run and a timed-out seeded run as timed out', { skip: !POSIX && 'process groups are POSIX' }, () => {
  const root = project();
  const mark = path.join(root, 'mark');
  try {
    assert.equal(cli(root, ['pin', SPEC, '--out', 'pin.json', '--runner', RUNNER]).status, 0);
    const prove = (args, vars) => { const r = cli(root, ['prove', SPEC, '--pin', 'pin.json', '--out', 'proof.json', '--runner', RUNNER, '--repeat', '1', ...args], vars); return JSON.parse(readFileSync(path.join(root, 'proof.json'), 'utf8')); };
    // the defaults, the plan's value and the flag's
    assert.deepEqual(prove([], {}).flags, { repeat: 1, seed: true, seedMax: 0, runTimeout: 540, runGrace: 120 });
    writeFileSync(path.join(root, 'plan.json'), JSON.stringify({ runTimeout: 900, runGrace: 300, specs: [{ path: SPEC, runTimeout: 14400 }] }));
    const planned = prove(['--plan', 'plan.json'], {}).flags;
    assert.deepEqual([planned.runTimeout, planned.runGrace], [14400, 300]);
    const flagged = prove(['--plan', 'plan.json', '--run-timeout', '60', '--run-grace', '5'], {}).flags;
    assert.deepEqual([flagged.runTimeout, flagged.runGrace], [60, 5]);
    // the live run times out
    const live = prove(['--run-timeout', '1', '--run-grace', '8'], { FAKE_HANG: 'full', FAKE_MARK: mark });
    assert.equal(live.ok, false);
    assert.equal(live.live.timedOut, true);
    assert.ok(live.failures.some((f) => /^the live run did not finish: the run timed out after 1 s/.test(f)), live.failures.join('\n'));
    assert.ok(!live.failures.some((f) => /could not be run/.test(f)));
    assert.equal(live.seeded.reason, 'the live run timed out');
    assert.equal(marks(mark), 'teardown\n');
    // a seeded run times out: the proof says so, and not that the seed failed to turn the test red
    rmSync(mark, { force: true });
    const seeded = prove(['--run-timeout', '1', '--run-grace', '8'], { FAKE_HANG: 'single', FAKE_MARK: mark });
    assert.equal(seeded.ok, false);
    assert.ok(seeded.failures.some((f) => /^1 seeded run\(s\) timed out/.test(f)), seeded.failures.join('\n'));
    assert.ok(!seeded.failures.some((f) => /did not turn its test red at the check/.test(f)), seeded.failures.join('\n'));
    assert.equal(marks(mark), 'teardown\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
