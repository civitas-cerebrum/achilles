// Integration coverage: the reporter driven by REAL Playwright runs, against a
// fixture project with a passing test, a deterministically failing test, a test
// that fails once then passes, and a skipped test. Asserted end-to-end —
// per-attempt evidence on disk, history accumulating across two runs, the flake
// classified as flaky rather than failed — and the claim it leaves for an
// archiver backstop (the Claude Code adapter's), so the two never archive twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const fixture = path.join(here, 'fixture');
const playwright = path.join(repo, 'node_modules', '.bin', 'playwright');

const made = [];
function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-reporter-'));
  made.push(dir);
  fs.cpSync(fixture, dir, { recursive: true });
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, '.git'));
  return dir;
}

function run(dir, env) {
  const result = spawnSync(process.execPath, [playwright, 'test'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', CI: '', ACHILLES_REPORTER_ENTRY: path.join(repo, 'reporter', 'index.js'), ...(env || {}) },
  });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

function archives(dir) {
  const root = path.join(dir, '.achilles', 'runs');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).filter((n) => /^\d{8}T\d{6}Z(-\d+)?$/.test(n)).sort();
}

function manifest(dir) {
  const ids = archives(dir);
  return JSON.parse(fs.readFileSync(path.join(dir, '.achilles', 'runs', ids[ids.length - 1], 'manifest.json'), 'utf8'));
}

function ledger(dir) {
  const file = path.join(dir, '.achilles', 'history', 'tests.ndjson');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

process.on('exit', () => {
  for (const dir of made) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
});

test('one run: every non-passing attempt is archived under its own attempt', () => {
  const dir = project();
  const { code, out } = run(dir);

  assert.equal(code, 1, 'the fixture has a genuinely failing test');
  assert.equal(archives(dir).length, 1, 'exactly one run archive');

  const m = manifest(dir);
  assert.equal(m.schema, 'playwright-run-archive/v1', 'same manifest schema as the archiver hook');
  assert.equal(m.producer, 'reporter');

  const red = m.attempts.filter((a) => a.title.includes('always red'));
  assert.deepEqual(red.map((a) => a.attempt).sort(), [0, 1], 'both attempts of the always-failing test recorded');

  // Attempt 0 is the honest failure; the retry is a separate artifact. Both
  // must survive, with their own contents.
  const bodies = red.flatMap((a) => a.files.map((f) => fs.readFileSync(path.join(dir, f.archived), 'utf8')));
  assert.ok(bodies.includes('attempt 0'), 'attempt 0 evidence archived');
  assert.ok(bodies.includes('attempt 1'), 'attempt 1 evidence archived');
  assert.equal(new Set(red.flatMap((a) => a.files.map((f) => f.archived))).size, bodies.length, 'no attempt overwrote another');

  // The failing attempt of the flaky test is preserved even though the test
  // ended up green — that attempt is the only record of what went wrong.
  const flakyAttempts = m.attempts.filter((a) => a.title.includes('red then green'));
  assert.deepEqual(flakyAttempts.map((a) => a.attempt), [0]);
  assert.equal(flakyAttempts[0].status, 'failed');

  // Nothing is archived for a test that passed first time.
  assert.equal(m.attempts.filter((a) => a.title.includes('steady')).length, 0);

  // Copies, never moves: the originals are untouched.
  assert.ok(fs.existsSync(path.join(dir, 'test-results')), 'outputDir still intact');

  assert.ok(out.includes('achilles'), 'the summary printed');
  assert.ok(!/\[/.test(out), 'no ANSI when not a TTY');
});

test('the flake is classified flaky, and the outright failure failed', () => {
  const dir = project();
  const { out } = run(dir);

  const entries = ledger(dir);
  const find = (name) => entries.find((e) => e.title.endsWith(name));
  assert.equal(find('always red').status, 'failed');
  assert.equal(find('red then green').status, 'flaky', 'passed on retry is flaky, not failed');
  assert.equal(find('red then green').attempts, 2);
  assert.equal(find('steady').status, 'passed');
  assert.equal(find('skipped one').status, 'skipped');

  const failedAt = out.indexOf('   failed');
  const flakyAt = out.indexOf('   flaky');
  assert.ok(failedAt > -1 && flakyAt > failedAt, 'flaky is its own section, after failures');
  assert.ok(out.slice(flakyAt).includes('red then green'), 'the flake is listed as flaky');
  assert.ok(out.slice(failedAt, flakyAt).includes('always red'), 'the outright failure is listed as failed');
});

test('history accumulates across runs and the second run knows what the first did', () => {
  const dir = project();
  run(dir);
  const afterOne = ledger(dir);
  assert.equal(afterOne.length, 4, 'one entry per test');
  assert.equal(new Set(afterOne.map((e) => e.runId)).size, 1);
  assert.ok(run(dir).out.includes('failed 1 of last 1 run'), 'run 2 reports what run 1 recorded');

  const afterTwo = ledger(dir);
  assert.equal(afterTwo.length, 8);
  assert.equal(new Set(afterTwo.map((e) => e.runId)).size, 2, 'two distinct runs recorded');

  const third = run(dir);
  assert.ok(third.out.includes('failed 2 of last 2 runs'), 'history compounds, it does not reset');
  assert.equal(ledger(dir).length, 12);
});

test('history is bounded and pruned deterministically', () => {
  const dir = project();
  run(dir, { ACHILLES_HISTORY_RUNS: '2' });
  run(dir, { ACHILLES_HISTORY_RUNS: '2' });
  run(dir, { ACHILLES_HISTORY_RUNS: '2' });
  const entries = ledger(dir);
  assert.equal(new Set(entries.map((e) => e.runId)).size, 2, 'the oldest run was pruned out of the ledger');
  assert.equal(entries.length, 8);
});

test('archived runs are retained to the same bound the hook uses', () => {
  const dir = project();
  run(dir, { ACHILLES_ARTIFACT_RETAIN: '2' });
  run(dir, { ACHILLES_ARTIFACT_RETAIN: '2' });
  run(dir, { ACHILLES_ARTIFACT_RETAIN: '2' });
  assert.equal(archives(dir).length, 2, 'oldest archive pruned, newest two kept');
});

// ---------------------------------------------------------------------------
// The claim. An archiver backstop (the Claude Code adapter's, after a Bash
// `playwright test` the reporter was not wired into) reads .last-archive.json
// and skips a run the reporter already archived; the reporter's half is this.
// ---------------------------------------------------------------------------

test('the reporter claims the run it archived, naming what it saw', () => {
  const dir = project();
  run(dir);
  assert.equal(archives(dir).length, 1);
  const claim = JSON.parse(fs.readFileSync(path.join(dir, '.achilles', 'runs', '.last-archive.json'), 'utf8'));
  assert.equal(claim.claimedBy, 'reporter');
  assert.equal(claim.complete, true);
  assert.ok(claim.candidates.files > 0);
});

test('a run that redirects every output writes nothing into the checkout, and is not charged with what an earlier run left', () => {
  const dir = project();
  // the config a suite ships: the html report and a json file in the checkout, beside this reporter
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "fixture", "private": true }');
  fs.writeFileSync(path.join(dir, 'playwright.config.js'), [
    "const path = require('node:path');",
    "module.exports = { testDir: './tests', retries: 1, workers: 1, reporter: [['list'], ['html', { open: 'never' }], ['json', { outputFile: 'test-results/results.json' }], [process.env.ACHILLES_REPORTER_ENTRY]] };",
  ].join('\n'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-redirect-'));
  made.push(out);
  const redirect = { PLAYWRIGHT_HTML_REPORT: path.join(out, 'html'), PLAYWRIGHT_HTML_OPEN: 'never', PLAYWRIGHT_JSON_OUTPUT_FILE: path.join(out, 'results.json'), PLAYWRIGHT_JSON_OUTPUT_NAME: path.join(out, 'results.json') };
  const runRedirected = () => spawnSync(process.execPath, [playwright, 'test', `--output=${path.join(out, 'artifacts')}`], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', CI: '', ACHILLES_REPORTER_ENTRY: path.join(repo, 'reporter', 'index.js'), ...redirect } });
  const checkout = () => fs.readdirSync(dir).filter((n) => !['node_modules', '.git', '.achilles'].includes(n)).sort();
  const before = checkout();

  runRedirected();
  assert.deepEqual(checkout(), before, 'no playwright-report/ and no test-results/ in the checkout');
  assert.ok(fs.existsSync(path.join(out, 'html', 'index.html')), 'the html report is where the run sent it');
  assert.ok(fs.existsSync(path.join(out, 'results.json')), 'the json report is where the run sent it');
  assert.deepEqual(manifest(dir).sources, [], 'every output of the run is outside the checkout');

  // an earlier run without the variables left its reports in the checkout: they stay as they are and are not this run's
  for (const rel of ['playwright-report/index.html', 'test-results/results.json']) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), 'an earlier run');
  }
  runRedirected();
  for (const rel of ['playwright-report/index.html', 'test-results/results.json']) assert.equal(fs.readFileSync(path.join(dir, rel), 'utf8'), 'an earlier run', `${rel} is untouched`);
  assert.deepEqual(manifest(dir).sources, [], 'the leftovers are not named as this run\'s reports');
  // nothing of the run is in the checkout, so it leaves no claim an archive backstop could match the leftovers against
  assert.equal(fs.existsSync(path.join(dir, '.achilles', 'runs', '.last-archive.json')), false);
});

// ---------------------------------------------------------------------------
// Containment: a reporter that cannot do its job must not change the run's
// verdict. Playwright turns an exception thrown from a reporter callback into a
// run-level error and exit code 1 — a green suite would go red.
// ---------------------------------------------------------------------------

test('an unwritable archive root does not change the run outcome', () => {
  const dir = project();
  // `.achilles` as a regular file: every mkdir under it fails with ENOTDIR.
  fs.writeFileSync(path.join(dir, '.achilles'), 'not a directory');

  const { code, out } = run(dir, { FIXTURE_RETRIES: '0' });
  assert.equal(code, 1, 'exit code still reflects the failing test, nothing more');
  assert.ok(out.includes('always red'), 'the run still reported its tests');
  assert.ok(!out.includes('errors were not a part of any test'), 'the reporter did not inject a run-level error');
});

test('a green suite stays green when the reporter cannot write anything', () => {
  const dir = project();
  fs.rmSync(path.join(dir, 'tests', 'suite.spec.js'));
  fs.writeFileSync(path.join(dir, 'tests', 'suite.spec.js'), [
    "const { test, expect } = require('@playwright/test');",
    "test('green', async () => { expect(1).toBe(1); });",
  ].join('\n'));
  fs.writeFileSync(path.join(dir, '.achilles'), 'not a directory');

  const { code, out } = run(dir);
  assert.equal(code, 0, 'a broken reporter is never the reason a green suite goes red');
  assert.ok(!out.includes('errors were not a part of any test'));
});

test('a corrupt ledger reads as no history and the run continues', () => {
  const dir = project();
  run(dir);
  const file = path.join(dir, '.achilles', 'history', 'tests.ndjson');
  const good = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, `${good.slice(0, good.length / 2)}\n   not json {{{\n`);

  const { code, out } = run(dir);
  assert.equal(code, 1, 'still just the failing test');
  assert.ok(out.includes('unreadable ledger line'), 'the damage is reported, not hidden');
  assert.ok(out.includes('achilles'), 'the summary still printed');
  assert.ok(ledger(dir).length > 0, 'and the ledger is usable again afterwards');
});

test('the reporter can be turned off entirely', () => {
  const dir = project();
  const { code, out } = run(dir, { ACHILLES_REPORTER: 'off' });
  assert.equal(code, 1);
  assert.equal(archives(dir).length, 0, 'no archive');
  assert.equal(ledger(dir).length, 0, 'no ledger');
  assert.ok(!out.includes('── achilles'), 'no summary');
});
