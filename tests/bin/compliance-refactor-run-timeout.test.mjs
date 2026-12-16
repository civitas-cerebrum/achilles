// compliance-refactor: every live run (pin, prove, each seeded run) was killed with SIGKILL after 540 s, with no way to
// give a paced spec longer, and a kill skips the test's teardown (an open request left behind, sent again on the
// rerun). The limit is now an option (--run-timeout, or runTimeout in the plan, for the spec or the whole plan), and
// a run that reaches it is stopped gracefully: SIGINT to its process group, a grace period for the teardown
// (--run-grace / runGrace, default 120 s), and SIGKILL only after that. A timed-out run is reported as timed out,
// never as a failed one, and a seeded run that timed out is not run again.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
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
/** Waits (up to `ms`) until `cond()` holds. */
async function until(cond, ms) { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await sleep(100); } return cond(); }
// a caller of runSpec in a process group of its own, so a test can signal it as a terminal or a harness would; it
// survives SIGINT (as achilles does while a seeded run is going) and prints what runSpec returned
const CALLER = `import { runSpec } from ${JSON.stringify(new URL('../../cli/lib/compliance-refactor/live.mjs', import.meta.url).href)};
process.on('SIGINT', () => {});
const [root, runner, target] = process.argv.slice(1);
process.stdout.write(JSON.stringify(runSpec({ root, runner, target, timeoutMs: 60000, graceMs: 20000 })));`;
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
    const run = withEnv({ FAKE_HANG: 'full', FAKE_MARK: mark }, () => runSpec({ root, runner: RUNNER, target: SPEC, timeoutMs: 3000, graceMs: 20000 }));
    assert.equal(run.timedOut, true);
    assert.equal(run.killed, false);
    assert.deepEqual(run.tests, []);
    assert.match(run.error, /timed out after 3 s: it was stopped with SIGINT and ended within the grace period$/);
    // the teardown is a grandchild that only the group's signal reaches, and it finished before runSpec returned
    assert.equal(marks(mark), 'teardown\n');
    assert.ok(Date.now() - t0 < 15000, 'it did not wait for the whole grace period');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a run still going after the grace period is killed, the whole group, and says so', { skip: !POSIX && 'process groups are POSIX' }, () => {
  const root = project();
  const mark = path.join(root, 'mark');
  try {
    const t0 = Date.now();
    const run = withEnv({ FAKE_HANG: 'full', FAKE_MARK: mark, FAKE_STUBBORN: '1' }, () => runSpec({ root, runner: RUNNER, target: SPEC, timeoutMs: 3000, graceMs: 1500 }));
    assert.ok(Date.now() - t0 < 9000, 'killed once the grace period was over, not later');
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
    const run = withEnv({ FAKE_HANG: 'full', FAKE_MARK: mark, FAKE_REPORT_ON_STOP: '1' }, () => runSpec({ root, runner: RUNNER, target: SPEC, timeoutMs: 3000, graceMs: 20000 }));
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
    const res = withEnv({ FAKE_HANG: 'single', FAKE_MARK: mark, FAKE_RUNS: runs }, () => biteCheck({ root, rel: SPEC, record, green: new Set([key]), runner: RUNNER, backupDir: path.join(root, 'backup'), timeoutMs: 3000, graceMs: 20000 }));
    const c = res.tests[0].checks.find((x) => x.result !== 'not-seeded');
    assert.equal(c.result, 'timed-out');
    assert.match(c.detail, /timed out after 3 s/);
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
    const r = cli(root, ['pin', SPEC, '--out', 'pin.json', '--runner', RUNNER, '--run-timeout', '3', '--run-grace', '20'], hang);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /could not be pinned: the run timed out after 3 s/);
    assert.match(r.stderr, /--run-timeout <seconds>, or runTimeout for the spec in the plan/);
    assert.equal(marks(mark), 'teardown\n');
    assert.equal(existsSync(path.join(root, 'pin.json')), false);
    // the plan's value for the spec, and the plan's own; the flag wins over both
    for (const plan of [{ specs: [{ path: SPEC, runTimeout: 3 }] }, { runTimeout: 3, specs: [] }, { runTimeout: 600, specs: [{ path: SPEC, runTimeout: 3 }] }]) {
      rmSync(mark, { force: true });
      writeFileSync(path.join(root, 'plan.json'), JSON.stringify(plan));
      const p = cli(root, ['pin', SPEC, '--out', 'pin.json', '--runner', RUNNER, '--plan', 'plan.json', '--run-grace', '20'], hang);
      assert.equal(p.status, 2, `${JSON.stringify(plan)}: ${p.stderr}`);
      assert.match(p.stderr, /timed out after 3 s/);
    }
    writeFileSync(path.join(root, 'plan.json'), JSON.stringify({ runTimeout: 600, specs: [] }));
    const f = cli(root, ['pin', SPEC, '--out', 'pin.json', '--runner', RUNNER, '--plan', 'plan.json', '--run-timeout', '3', '--run-grace', '20'], hang);
    assert.match(f.stderr, /timed out after 3 s/);
    // an option that is no number of seconds is refused
    assert.match(cli(root, ['pin', SPEC, '--out', 'pin.json', '--run-timeout', '0']).stderr, /--run-timeout needs a number of seconds from 1 to 2147483/);
    assert.match(cli(root, ['pin', SPEC, '--out', 'pin.json', '--run-timeout', '9999999']).stderr, /--run-timeout needs a number of seconds from 1 to 2147483/);
    assert.match(cli(root, ['pin', SPEC, '--out', 'pin.json', '--run-grace', 'soon']).stderr, /--run-grace needs a whole number/);
    // and so is a plan value that is none (the plan is not checked against its schema here)
    for (const [plan, said] of [[{ runTimeout: 'abc', specs: [] }, /the plan's runTimeout needs a whole number of seconds/], [{ specs: [{ path: SPEC, runTimeout: -5 }] }, new RegExp(`the plan's runTimeout for ${SPEC} needs a number of seconds from 1`)], [{ runGrace: 0.5, specs: [] }, /the plan's runGrace needs a whole number of seconds/]]) {
      writeFileSync(path.join(root, 'plan.json'), JSON.stringify(plan));
      const r2 = cli(root, ['pin', SPEC, '--out', 'pin.json', '--runner', RUNNER, '--plan', 'plan.json']);
      assert.equal(r2.status, 2, JSON.stringify(plan));
      assert.match(r2.stderr, said);
    }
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
    const live = prove(['--run-timeout', '3', '--run-grace', '20'], { FAKE_HANG: 'full', FAKE_MARK: mark });
    assert.equal(live.ok, false);
    assert.equal(live.live.timedOut, true);
    assert.ok(live.failures.some((f) => /^the live run did not finish: the run timed out after 3 s/.test(f)), live.failures.join('\n'));
    assert.ok(!live.failures.some((f) => /could not be run/.test(f)));
    assert.equal(live.seeded.reason, 'the live run timed out');
    assert.equal(marks(mark), 'teardown\n');
    // a timed-out proof is kept as an attempt marked timed out, which the audit does not count as a failed one
    const attempt = JSON.parse(readFileSync(path.join(root, 'attempts.jsonl'), 'utf8').trim().split('\n').pop());
    assert.deepEqual([attempt.ok, attempt.timedOut], [false, true]);
    // a seeded run times out: the proof says so, and not that the seed failed to turn the test red
    rmSync(mark, { force: true });
    const seeded = prove(['--run-timeout', '3', '--run-grace', '20'], { FAKE_HANG: 'single', FAKE_MARK: mark });
    assert.equal(seeded.ok, false);
    assert.ok(seeded.failures.some((f) => /^1 seeded run\(s\) timed out/.test(f)), seeded.failures.join('\n'));
    assert.ok(!seeded.failures.some((f) => /did not turn its test red at the check/.test(f)), seeded.failures.join('\n'));
    assert.equal(marks(mark), 'teardown\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the limit is for one pass: a repeated run gets it once per pass', { skip: !POSIX && 'process groups are POSIX' }, () => {
  const root = project();
  const mark = path.join(root, 'mark');
  try {
    const t0 = Date.now();
    const run = withEnv({ FAKE_HANG: 'full', FAKE_MARK: mark }, () => runSpec({ root, runner: RUNNER, target: SPEC, repeat: 2, timeoutMs: 2000, graceMs: 20000 }));
    assert.ok(Date.now() - t0 >= 3900, 'it ran for both passes');
    assert.match(run.error, /timed out after 4 s \(2 s for each of 2 passes\)/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Ctrl+C on the caller stops the run the same way, and the caller hears that it was stopped', { skip: !POSIX && 'process groups are POSIX', timeout: 60000 }, async () => {
  const root = project();
  const mark = path.join(root, 'mark');
  try {
    const caller = spawn(process.execPath, ['--input-type=module', '-e', CALLER, root, RUNNER, SPEC], { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FAKE_HANG: 'full', FAKE_MARK: mark } });
    let out = ''; caller.stdout.on('data', (d) => { out += d; });
    const done = new Promise((resolve) => caller.on('exit', resolve));
    assert.ok(await until(() => existsSync(`${mark}.pid`), 20000), 'the run started');
    process.kill(-caller.pid, 'SIGINT');
    await done;
    const run = JSON.parse(out);
    assert.equal(run.timedOut, false);
    assert.equal(run.stopped, true);
    assert.equal(run.error, 'the run was stopped by a signal before it finished');
    assert.equal(marks(mark), 'teardown\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a SIGKILL to the caller\'s whole group still stops the run gracefully: its own group has a watchdog', { skip: !POSIX && 'process groups are POSIX', timeout: 60000 }, async () => {
  const root = project();
  const mark = path.join(root, 'mark');
  try {
    const caller = spawn(process.execPath, ['--input-type=module', '-e', CALLER, root, RUNNER, SPEC], { detached: true, stdio: 'ignore', env: { ...process.env, FAKE_HANG: 'full', FAKE_MARK: mark } });
    assert.ok(await until(() => existsSync(`${mark}.pid`), 20000), 'the run started');
    const pid = Number(readFileSync(`${mark}.pid`, 'utf8'));
    const pgid = Number(spawnSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim());
    const inGroup = () => spawnSync('ps', ['-A', '-o', 'pgid='], { encoding: 'utf8' }).stdout.split('\n').filter((l) => Number(l.trim()) === pgid).length;
    process.kill(-caller.pid, 'SIGKILL');
    assert.ok(await until(() => marks(mark) === 'teardown\n', 10000), 'the teardown ran');
    // the run's group, its watchdog with it, is gone well before the grace period (20 s) is over
    assert.ok(await until(() => inGroup() === 0, 5000), 'nothing of the run is left');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a watchdog whose supervisor died before it looked still stops the run', { skip: !POSIX && 'process groups are POSIX', timeout: 60000 }, async () => {
  const root = project();
  const mark = path.join(root, 'mark');
  try {
    // the supervisor named itself as the parent and is gone: the leader has another parent from its first moment
    const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
    const cmd = `${RUNNER} '${SPEC}' --reporter=json`;
    const leader = spawn(process.execPath, [path.join(REPO, 'cli/lib/compliance-refactor/run-group.mjs'), JSON.stringify({ cmd, cwd: root, graceMs: 20000, stdout: path.join(root, 'out.txt'), stderr: path.join(root, 'err.txt'), parent: Number(gone) })], { detached: true, stdio: 'ignore', env: { ...process.env, FAKE_HANG: 'full', FAKE_MARK: mark, PLAYWRIGHT_JSON_OUTPUT_NAME: path.join(root, 'report.json') } });
    leader.unref();
    assert.ok(await until(() => marks(mark) === 'teardown\n', 15000), 'the teardown ran');
    assert.ok(await until(() => !alive(leader.pid), 5000), 'the watchdog is gone too');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
