// Unit coverage for the reporter's pure logic: classification, aggregation,
// pruning, formatting, and the containment layer that keeps a broken reporter
// from failing a run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { classify, aggregate, isHeel, isEvidenceWorthy, slowest, median, OUTCOMES, isKnownDefect } = require('../lib/classify.js');
const history = require('../lib/history.js');
const { render, historyLine, colorEnabled, duration } = require('../lib/format.js');
const { createGuard } = require('../lib/safe.js');
const { uniqueDest, isRunId, allocateRunId, RunArchive } = require('../lib/archive.js');
const { relToRoot, resolveCandidates, statCandidates } = require('../lib/paths.js');

const A = (status, retry) => ({ status, retry });

// ---------------------------------------------------------------------------
// classification
// ---------------------------------------------------------------------------

test('single passing attempt is passed', () => {
  assert.equal(classify([A('passed', 0)], 'passed'), OUTCOMES.PASSED);
});

test('every attempt failing is failed, not flaky', () => {
  assert.equal(classify([A('failed', 0), A('failed', 1)], 'passed'), OUTCOMES.FAILED);
});

test('fail then pass is flaky, not failed and not passed', () => {
  assert.equal(classify([A('failed', 0), A('passed', 1)], 'passed'), OUTCOMES.FLAKY);
});

test('timeout then pass is flaky', () => {
  assert.equal(classify([A('timedOut', 0), A('passed', 1)], 'passed'), OUTCOMES.FLAKY);
});

test('attempts out of order still classify by attempt index', () => {
  assert.equal(classify([A('passed', 1), A('failed', 0)], 'passed'), OUTCOMES.FLAKY);
});

test('skipped stays skipped', () => {
  assert.equal(classify([A('skipped', 0)], 'passed'), OUTCOMES.SKIPPED);
  assert.equal(classify([], 'passed'), OUTCOMES.SKIPPED);
});

test('a test expected to fail that fails is not reported as a failure', () => {
  assert.equal(classify([A('failed', 0)], 'failed'), OUTCOMES.EXPECTED_FAILURE);
});

test('a test expected to fail that passes is a failure', () => {
  assert.equal(classify([A('passed', 0)], 'failed'), OUTCOMES.FAILED);
});

test('interrupted attempt with no pass is failed', () => {
  assert.equal(classify([A('interrupted', 0)], 'passed'), OUTCOMES.FAILED);
});

test('evidence is kept for every non-passing attempt and no passing one', () => {
  assert.equal(isEvidenceWorthy({ status: 'failed' }, 'passed'), true);
  assert.equal(isEvidenceWorthy({ status: 'timedOut' }, 'passed'), true);
  assert.equal(isEvidenceWorthy({ status: 'passed' }, 'passed'), false);
  assert.equal(isEvidenceWorthy({ status: 'skipped' }, 'passed'), false);
});

// ---------------------------------------------------------------------------
// history aggregation
// ---------------------------------------------------------------------------

const entry = (runId, status, ms = 100) => ({ runId, status, ms, ts: `2026-08-1${runId.slice(-1)}T00:00:00Z` });

test('aggregate counts failures, flakes and passes separately', () => {
  const agg = aggregate([
    entry('r1', 'passed'), entry('r2', 'failed'), entry('r3', 'flaky'), entry('r4', 'failed'),
  ]);
  assert.equal(agg.runs, 4);
  assert.equal(agg.fails, 2);
  assert.equal(agg.flakes, 1);
  assert.equal(agg.passes, 1);
  assert.equal(agg.failRate, 0.75);
});

test('runsSincePass counts back from the newest entry', () => {
  const agg = aggregate([entry('r1', 'passed'), entry('r2', 'failed'), entry('r3', 'failed')]);
  assert.equal(agg.runsSincePass, 2);
});

test('a test that never passed reports null rather than zero', () => {
  const agg = aggregate([entry('r1', 'failed'), entry('r2', 'failed')]);
  assert.equal(agg.runsSincePass, null);
});

test('lastChange names the most recent transition', () => {
  const agg = aggregate([entry('r1', 'passed'), entry('r2', 'passed'), entry('r3', 'failed'), entry('r4', 'failed')]);
  assert.deepEqual(agg.lastChange, { runId: 'r3', from: 'passed', to: 'failed', runsAgo: 1 });
});

test('empty history is not an error', () => {
  const agg = aggregate([]);
  assert.equal(agg.runs, 0);
  assert.equal(agg.medianMs, null);
});

test('median of durations', () => {
  assert.equal(median([10, 30, 20]), 20);
  assert.equal(median([10, 20, 30, 40]), 25);
  assert.equal(median([]), null);
});

test('heel needs enough history to mean anything', () => {
  assert.equal(isHeel(aggregate([entry('r1', 'failed')])), false, 'one failure is not chronic');
  assert.equal(isHeel(aggregate([entry('r1', 'failed'), entry('r2', 'failed'), entry('r3', 'failed')])), true);
  assert.equal(isHeel(aggregate([entry('r1', 'failed'), entry('r2', 'passed'), entry('r3', 'passed'), entry('r4', 'passed')])), false);
});

test('slowest ranks by duration and reports the delta against the median', () => {
  const out = slowest([
    { title: 'a', ms: 100, history: { medianMs: 100 } },
    { title: 'b', ms: 900, history: { medianMs: 300 } },
    { title: 'c', ms: 500, history: { medianMs: null } },
  ], 2);
  assert.deepEqual(out.map((t) => t.title), ['b', 'c']);
  assert.equal(out[0].deltaPct, 200);
  assert.equal(out[1].deltaPct, null);
});

// ---------------------------------------------------------------------------
// ledger: parsing, pruning, appending
// ---------------------------------------------------------------------------

test('a corrupt ledger degrades to the readable lines', () => {
  const { entries, dropped } = history.parse([
    '{"id":"a","runId":"r1","status":"passed"}',
    'not json at all',
    '{"id":"b","runId":"r1"',
    '{"noIdField":true,"runId":"r1"}',
    '{"id":"c","runId":"r2","status":"failed"}',
  ].join('\n'));
  assert.equal(entries.length, 2);
  assert.equal(dropped, 3);
});

test('prune keeps the newest N runs and drops the rest whole', () => {
  const entries = [];
  for (let i = 1; i <= 5; i += 1) {
    entries.push({ id: 'a', runId: `r${i}`, ts: `2026-08-0${i}T00:00:00Z`, status: 'passed' });
    entries.push({ id: 'b', runId: `r${i}`, ts: `2026-08-0${i}T00:00:00Z`, status: 'passed' });
  }
  const kept = history.prune(entries, { keepRuns: 2, keepDays: 0, maxEntries: 0 }, Date.parse('2026-08-06T00:00:00Z'));
  assert.equal(kept.length, 4);
  assert.deepEqual([...new Set(kept.map((e) => e.runId))], ['r4', 'r5']);
});

test('prune drops entries past the age bound', () => {
  const entries = [
    { id: 'a', runId: 'old', ts: '2026-01-01T00:00:00Z', status: 'passed' },
    { id: 'a', runId: 'new', ts: '2026-08-11T00:00:00Z', status: 'passed' },
  ];
  const kept = history.prune(entries, { keepRuns: 50, keepDays: 30, maxEntries: 0 }, Date.parse('2026-08-12T00:00:00Z'));
  assert.deepEqual(kept.map((e) => e.runId), ['new']);
});

test('prune enforces the hard entry ceiling oldest-first', () => {
  const entries = [];
  for (let i = 1; i <= 10; i += 1) entries.push({ id: `t${i}`, runId: `r${i}`, ts: `2026-08-0${i % 9}T00:00:00Z`, status: 'passed' });
  const kept = history.prune(entries, { keepRuns: 50, keepDays: 0, maxEntries: 3 }, Date.now());
  assert.equal(kept.length, 3);
});

test('prune is deterministic for the same input', () => {
  const entries = [];
  for (let i = 1; i <= 6; i += 1) entries.push({ id: 'a', runId: `r${i}`, ts: `2026-08-0${i}T00:00:00Z`, status: 'passed' });
  const now = Date.parse('2026-08-07T00:00:00Z');
  assert.deepEqual(history.prune(entries, { keepRuns: 3 }, now), history.prune(entries, { keepRuns: 3 }, now));
});

test('append writes, then prunes, and leaves a parseable ledger', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-hist-'));
  for (let i = 1; i <= 4; i += 1) {
    history.append(root, [{ v: 1, id: 'a', runId: `r${i}`, ts: `2026-08-0${i}T00:00:00Z`, status: 'passed', ms: 10 }], { keepRuns: 2, keepDays: 0, maxEntries: 0 });
  }
  const { entries, dropped } = history.read(root);
  assert.equal(dropped, 0);
  assert.deepEqual(entries.map((e) => e.runId), ['r3', 'r4']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('reading a ledger that does not exist yields no history, not an error', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-hist-'));
  assert.deepEqual(history.read(root), { entries: [], dropped: 0 });
  fs.rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// formatting
// ---------------------------------------------------------------------------

const model = {
  counts: { passed: 3, failed: 1, flaky: 1, skipped: 1 },
  failed: [{
    title: 'tests/e2e/a.spec.js › checkout completes',
    history: aggregate([entry('r1', 'failed'), entry('r2', 'failed'), entry('r3', 'failed')]),
    heel: true,
    evidence: ['.achilles/runs/20260812T120000Z/artifacts/test-results/a/trace.zip'],
  }],
  flaky: [{
    title: 'tests/e2e/b.spec.js › session survives reload',
    history: aggregate([entry('r1', 'passed')]),
    attempts: 2,
    passedOnAttempt: 1,
    evidence: [],
  }],
  slowest: [{ title: 'tests/e2e/c.spec.js › search', ms: 18200, deltaPct: 42 }],
  durationMs: 12400,
  evidenceDir: '.achilles/runs/20260812T120000Z',
  notes: [],
};

test('summary separates flaky from failed', () => {
  const text = render(model, { color: false });
  const failedAt = text.indexOf('\n   failed');
  const flakyAt = text.indexOf('\n   flaky');
  assert.ok(failedAt > 0 && flakyAt > 0, 'both sections present');
  assert.ok(failedAt < flakyAt, 'failures first');
  assert.ok(text.includes('session survives reload'));
  assert.ok(text.includes('passed on attempt 2 of 2'));
});

test('summary carries history and the evidence path inline', () => {
  const text = render(model, { color: false });
  assert.ok(text.includes('failed 3 of last 3 runs'), text);
  assert.ok(text.includes('.achilles/runs/20260812T120000Z/artifacts/test-results/a/trace.zip'));
  assert.ok(text.includes('heel'));
});

test('a first-time failure is not dressed up as a chronic one', () => {
  const fresh = { ...model, failed: [{ title: 'x › y', history: aggregate([]), heel: false, evidence: [] }] };
  const text = render(fresh, { color: false });
  assert.ok(text.includes('no prior local runs'));
  assert.ok(!text.includes('heel'));
});

test('no ANSI escapes when colour is off', () => {
  const text = render(model, { color: false });
  assert.ok(!/\[/.test(text), 'plain text only');
});

test('ANSI escapes when colour is on', () => {
  assert.ok(/\[/.test(render(model, { color: true })));
});

test('colour follows TTY, NO_COLOR, TERM and FORCE_COLOR', () => {
  assert.equal(colorEnabled({ isTTY: true }, {}), true);
  assert.equal(colorEnabled({ isTTY: false }, {}), false, 'piped output is plain');
  assert.equal(colorEnabled({ isTTY: true }, { NO_COLOR: '1' }), false);
  assert.equal(colorEnabled({ isTTY: true }, { TERM: 'dumb' }), false);
  assert.equal(colorEnabled({ isTTY: false }, { FORCE_COLOR: '1' }), true);
});

test('durations read as humans write them', () => {
  assert.equal(duration(400), '400ms');
  assert.equal(duration(12400), '12.4s');
  assert.equal(duration(125000), '2m5s');
});

test('historyLine says what it knows and nothing more', () => {
  assert.equal(historyLine(aggregate([])), 'no prior local runs');
  assert.equal(historyLine(aggregate([entry('r1', 'passed')])), 'clean of last 1 run');
  assert.equal(historyLine(aggregate([entry('r1', 'flaky'), entry('r2', 'passed')])), 'flaky in 1 of last 2 runs · flaky → passed last run');
  assert.ok(historyLine(aggregate([entry('r1', 'failed'), entry('r2', 'failed')])).includes('no clean run recorded'));
});

// ---------------------------------------------------------------------------
// containment
// ---------------------------------------------------------------------------

test('guard swallows a throw, returns the fallback, and reports once', () => {
  const lines = [];
  const guard = createGuard((l) => lines.push(l));
  const result = guard.run('op', () => { throw new Error('disk on fire'); }, 'fallback');
  assert.equal(result, 'fallback');
  guard.run('op', () => { throw new Error('again'); }, 'fallback');
  assert.equal(lines.length, 1, 'one line per operation, not per occurrence');
  assert.match(lines[0], /op skipped — disk on fire/);
});

test('guard stops talking after a handful of distinct failures', () => {
  const lines = [];
  const guard = createGuard((l) => lines.push(l));
  for (let i = 0; i < 20; i += 1) guard.run(`op${i}`, () => { throw new Error('x'); });
  assert.ok(lines.length <= 6, `bounded output, got ${lines.length}`);
});

// ---------------------------------------------------------------------------
// paths and archive naming
// ---------------------------------------------------------------------------

test('paths outside the project root are rejected', () => {
  assert.equal(relToRoot('/a/b', '/a/b/c/d'), 'c/d');
  assert.equal(relToRoot('/a/b', '/a/x'), null);
  assert.equal(relToRoot('/a/b', '/a/b'), null);
});

test('candidate resolution reads the resolved config, including a computed outputDir', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-cand-'));
  const computed = path.join(root, 'build', 'pw-out');
  fs.mkdirSync(computed, { recursive: true });
  fs.writeFileSync(path.join(computed, 'f.txt'), 'x');
  fs.mkdirSync(path.join(root, 'playwright-report'), { recursive: true });
  fs.writeFileSync(path.join(root, 'playwright-report', 'index.html'), 'x');
  fs.writeFileSync(path.join(root, 'package.json'), '{}'); // the default html folder sits beside it
  const config = {
    configFile: path.join(root, 'playwright.config.ts'),
    projects: [{ name: 'chromium', outputDir: computed }],
    reporter: [['html', {}], [path.join(root, 'reporter.js')]],
  };
  const candidates = resolveCandidates(config, root, {});
  assert.deepEqual(candidates.map((c) => c.path).sort(), ['build/pw-out', 'playwright-report']);
  const stats = statCandidates(root, candidates);
  assert.equal(stats.files, 2);
  assert.ok(stats.newestMtime > 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('report paths resolve as Playwright resolves them: the redirect variables before the config', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-cand-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-out-'));
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  // what an earlier run without the variables left in the checkout
  for (const rel of ['playwright-report/index.html', 'html-config/index.html', 'test-results/results.json', 'reports/junit.xml', 'named/r.json']) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), 'x');
  }
  const config = (html, json, junit) => ({ configFile: path.join(root, 'playwright.config.ts'), projects: [], reporter: [['html', html], ['json', json], ['junit', junit]] });
  const paths = (cfg, env) => resolveCandidates(cfg, root, env).map((c) => `${c.kind}=${c.path} (${c.resolvedFrom})`);
  const suite = config({ open: 'never' }, { outputFile: 'test-results/results.json' }, { outputFile: 'reports/junit.xml' });
  // no variables: the config's paths and the default html folder are this run's
  assert.deepEqual(paths(suite, {}), ['htmlReport=playwright-report (default)', 'jsonReport=test-results/results.json (config:reporter.json.outputFile)', 'junitReport=reports/junit.xml (config:reporter.junit.outputFile)']);
  // every report redirected: nothing in the checkout is this run's, whatever the config says
  const redirected = { PLAYWRIGHT_HTML_REPORT: path.join(outside, 'html'), PLAYWRIGHT_JSON_OUTPUT_FILE: path.join(outside, 'r.json'), PLAYWRIGHT_JSON_OUTPUT_NAME: path.join(outside, 'r.json'), PLAYWRIGHT_JUNIT_OUTPUT_FILE: path.join(outside, 'j.xml') };
  assert.deepEqual(paths(suite, redirected), []);
  assert.deepEqual(paths(config({ outputFolder: 'html-config' }, {}, {}), redirected), []);
  assert.deepEqual(paths(config({ outputFolder: 'html-config' }, {}, {}), { PLAYWRIGHT_HTML_OUTPUT_DIR: path.join(outside, 'html') }), []);
  // a name alone does not move a configured file (Playwright's rule); with no file configured it lands in the output dir
  assert.deepEqual(paths(config({ outputFolder: 'html-config' }, { outputFile: 'test-results/results.json' }, {}), { PLAYWRIGHT_JSON_OUTPUT_NAME: 'other.json' }), ['htmlReport=html-config (config:reporter.html.outputFolder)', 'jsonReport=test-results/results.json (config:reporter.json.outputFile)']);
  assert.deepEqual(paths(config({ outputFolder: path.join(outside, 'h') }, {}, {}), { PLAYWRIGHT_JSON_OUTPUT_NAME: 'r.json', PLAYWRIGHT_JSON_OUTPUT_DIR: path.join(root, 'named') }), ['jsonReport=named/r.json (env:PLAYWRIGHT_JSON_OUTPUT_NAME)']);
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

test('a second attempt never overwrites the first attempt evidence', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-dest-'));
  const first = path.join(dir, 'trace.zip');
  assert.equal(uniqueDest(first, 0), first);
  fs.writeFileSync(first, 'a');
  assert.equal(uniqueDest(first, 1), path.join(dir, 'trace.attempt1.zip'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('run ids match the shape the archiver hook prunes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-id-'));
  const id = allocateRunId(root, Date.parse('2026-08-12T13:05:01Z'));
  assert.equal(id, '20260812T130501Z');
  assert.ok(isRunId(id));
  assert.ok(isRunId('20260812T130501Z-2'));
  assert.ok(!isRunId('latest'));
  assert.ok(!isRunId('.last-archive.json'));
  fs.rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// @known-defect: detection, counts, and the passed-despite-the-tag anomaly
// ---------------------------------------------------------------------------

test('the tag counts anywhere in the title path and in the tags array, and nowhere else', () => {
  assert.equal(isKnownDefect(['login.spec.ts', 'Login — brute force @known-defect', 'LGN-08 · throttled']), true);
  assert.equal(isKnownDefect(['login.spec.ts', 'LGN-08 · throttled @known-defect']), true);
  assert.equal(isKnownDefect(['login.spec.ts', 'LGN-08 · throttled'], ['@known-defect']), true);
  assert.equal(isKnownDefect(['login.spec.ts', 'LGN-08 · throttled'], ['@smoke']), false);
  assert.equal(isKnownDefect(['login.spec.ts', 'LGN-08 · known-defect without the @ sigil']), false);
  assert.equal(isKnownDefect([undefined, 'ok'], undefined), false);
});

const warnModel = (over) => ({
  counts: { passed: 1, failed: 0, flaky: 0, skipped: 0, knownDefect: 0 },
  failed: [], flaky: [], knownDefectPassed: [], slowest: [], durationMs: 0,
  evidenceDir: null, notes: [], ...over,
});

test('known-defect and flaky counts print as warnings', () => {
  const text = render(warnModel({
    counts: { passed: 1, failed: 1, flaky: 2, skipped: 0, knownDefect: 3 },
  }), { color: false });
  assert.ok(text.includes('⚠ known defects: 3 (red by design — each maps to a filed ticket)'), text);
  assert.ok(text.includes('⚠ flaky: 2'), text);
});

test('a known-defect that passed gets its own anomaly warning naming the test', () => {
  const text = render(warnModel({
    counts: { passed: 1, failed: 0, flaky: 0, skipped: 0, knownDefect: 1 },
    knownDefectPassed: ['tests/e2e/signup.spec.ts › SGN-10 · duplicate email @known-defect'],
  }), { color: false });
  assert.ok(text.includes('⚠ passed despite @known-defect: tests/e2e/signup.spec.ts › SGN-10 · duplicate email @known-defect'), text);
  assert.ok(text.includes('defect fixed (drop the tag) or test flaky (retag @flaky)'), text);
  assert.ok(text.includes('test-identity.md §2'), text);
  // The count line must not claim "red by design" while an anomaly passed.
  assert.ok(text.includes('⚠ known defects: 1 (1 passed this run — see below)'), text);
  assert.ok(!text.includes('red by design'), text);
});

test('no warnings at all when there is nothing to warn about', () => {
  const text = render(warnModel({}), { color: false });
  assert.ok(!text.includes('⚠'), text);
});

// End to end through the reporter itself: onTestEnd → buildModel → render,
// so the counts and the anomaly are proven against the wiring, not just the
// formatter.
const AchillesReporter = require('../index.js');

function summarize(specs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-kd-'));
  fs.mkdirSync(path.join(root, '.git'));
  const written = [];
  const stream = { write: (s) => written.push(s), isTTY: false, columns: 72 };
  // retain=0: no archive — this test is about counts and warnings only.
  const reporter = new AchillesReporter({ stream, env: { ACHILLES_ARTIFACT_RETAIN: '0' } });
  reporter.onBegin({ configFile: path.join(root, 'playwright.config.js') }, { allTests: () => [] });
  for (const spec of specs) {
    const file = path.join(root, spec.file);
    const t = {
      id: `${spec.file}::${spec.title}`,
      titlePath: () => ['chromium', path.basename(file), ...(spec.describes || []), spec.title],
      location: { file },
      parent: null,
      expectedStatus: 'passed',
      tags: spec.tags,
    };
    for (const [retry, status] of (spec.attempts || ['passed']).entries()) {
      reporter.onTestEnd(t, { retry, status, duration: 5, attachments: [] });
    }
  }
  reporter.onEnd({ status: 'passed' });
  fs.rmSync(root, { recursive: true, force: true });
  return written.join('');
}

test('reporter counts known defects and warns on the one that passed', () => {
  const out = summarize([
    { file: 'tests/a.spec.ts', title: 'TC-0001 · steady', attempts: ['passed'] },
    { file: 'tests/a.spec.ts', title: 'TC-0002 · guarded red @known-defect', attempts: ['failed', 'failed'] },
    { file: 'tests/b.spec.ts', title: 'TC-0003 · fixed defect', describes: ['Signup @known-defect'], attempts: ['passed'] },
    { file: 'tests/b.spec.ts', title: 'TC-0004 · tag-option defect', tags: ['@known-defect'], attempts: ['failed', 'passed'] },
  ]);
  assert.ok(out.includes('⚠ known defects: 3 (2 passed this run — see below)'), out,
    'anomalies present — the count line must not read "red by design"');
  assert.ok(out.includes('⚠ flaky: 1'), out);
  assert.ok(out.includes('⚠ passed despite @known-defect: tests/b.spec.ts › Signup @known-defect › TC-0003 · fixed defect'), out);
  assert.ok(out.includes('⚠ passed despite @known-defect: tests/b.spec.ts › TC-0004 · tag-option defect'), out,
    'a pass on retry under the tag is still a pass the defect said could not happen');
});

test('reporter prints no warning block for a clean untagged run', () => {
  const out = summarize([
    { file: 'tests/a.spec.ts', title: 'TC-0001 · steady', attempts: ['passed'] },
    { file: 'tests/a.spec.ts', title: 'TC-0005 · red but honest', attempts: ['failed', 'failed'] },
  ]);
  assert.ok(!out.includes('⚠'), out);
});

// archive: 'all' keeps the evidence of passing tests too (videos, traces, body attachments), so it survives
// Playwright clearing test-results/ and the HTML report on the next run.
function archiveRun(opts, env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-arch-'));
  fs.mkdirSync(path.join(root, '.git'));
  fs.mkdirSync(path.join(root, 'test-results', 'a'), { recursive: true });
  const video = path.join(root, 'test-results', 'a', 'video.webm');
  const trace = path.join(root, 'test-results', 'a', 'trace.zip');
  fs.writeFileSync(video, 'v'); fs.writeFileSync(trace, 't');
  const stream = { write: () => {}, isTTY: false, columns: 72 };
  const reporter = new AchillesReporter({ stream, env, ...opts });
  reporter.onBegin({ configFile: path.join(root, 'playwright.config.js') }, { allTests: () => [] });
  const t = { id: 'a::pass', titlePath: () => ['p', 'a.spec.ts', 'pass'], location: { file: path.join(root, 'a.spec.ts') }, parent: null, expectedStatus: 'passed' };
  reporter.onTestEnd(t, { retry: 0, status: 'passed', duration: 5, attachments: [
    { name: 'video', contentType: 'video/webm', path: video },
    { name: 'trace', contentType: 'application/zip', path: trace },
    { name: 'recording', contentType: 'video/mp4', body: Buffer.from('mp4') },
  ] });
  reporter.onEnd({ status: 'passed' });
  const runs = fs.existsSync(path.join(root, '.achilles', 'runs')) ? fs.readdirSync(path.join(root, '.achilles', 'runs')).filter((n) => /^\d{8}T/.test(n)) : [];
  const manifest = runs.length ? JSON.parse(fs.readFileSync(path.join(root, '.achilles', 'runs', runs[0], 'manifest.json'), 'utf8')) : null;
  const bodies = runs.length ? path.join(root, '.achilles', 'runs', runs[0], 'artifacts', '_bodies') : null;
  const out = { manifest, bodyKept: !!bodies && fs.existsSync(bodies) && fs.readdirSync(bodies).length > 0 };
  fs.rmSync(root, { recursive: true, force: true });
  return out;
}

test('by default a passing test is not archived', () => {
  assert.equal(archiveRun({}).manifest, null);
});

test("archive: 'all' archives a passing test's video, trace and body attachment", () => {
  for (const r of [archiveRun({ archive: 'all' }), archiveRun({}, { ACHILLES_ARCHIVE: 'all' })]) {
    assert.equal(r.manifest.mode, 'all-evidence');
    assert.equal(r.manifest.counts.videos, 2, 'the webm and the body mp4');
    assert.equal(r.manifest.counts.traces, 1);
    assert.ok(r.bodyKept, 'the body attachment is written under _bodies/');
  }
});

// element-interactions attaches `api-transcript` (by path, test-results/<test>/attachments/api-transcript-<sha>.json) to every
// test that calls steps.api*: archived for passing attempts too, since achilles-flow renders a passing verdict from it.
function transcriptRun(status, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-transcript-'));
  fs.mkdirSync(path.join(root, '.git'));
  const dir = path.join(root, 'test-results', 'api-x', 'attachments');
  fs.mkdirSync(dir, { recursive: true });
  const transcript = path.join(dir, 'api-transcript-0123abcd.json');
  const video = path.join(root, 'test-results', 'api-x', 'video.webm');
  fs.writeFileSync(transcript, '{"schema":"achilles/api-transcript@1"}');
  fs.writeFileSync(video, 'v');
  const reporter = new AchillesReporter({ stream: { write: () => {}, isTTY: false, columns: 72 }, env: {}, ...opts });
  reporter.onBegin({ configFile: path.join(root, 'playwright.config.js') }, { allTests: () => [] });
  const t = { id: 'api::x', titlePath: () => ['p', 'x.spec.ts', 'x'], location: { file: path.join(root, 'x.spec.ts') }, parent: null, expectedStatus: 'passed' };
  reporter.onTestEnd(t, { retry: 0, status, duration: 5, attachments: [
    { name: 'video', contentType: 'video/webm', path: video },
    { name: 'api-transcript', contentType: 'application/json', path: transcript },
  ] });
  reporter.onEnd({ status: status === 'passed' ? 'passed' : 'failed' });
  const runsDir = path.join(root, '.achilles', 'runs');
  const runs = fs.existsSync(runsDir) ? fs.readdirSync(runsDir).filter((n) => /^\d{8}T/.test(n)) : [];
  const manifest = runs.length ? JSON.parse(fs.readFileSync(path.join(runsDir, runs[0], 'manifest.json'), 'utf8')) : null;
  const archived = runs.length ? path.join(runsDir, runs[0], 'artifacts', 'test-results', 'api-x', 'attachments', 'api-transcript-0123abcd.json') : null;
  const out = { manifest, transcriptKept: !!archived && fs.existsSync(archived), videoKept: !!runs.length && fs.existsSync(path.join(runsDir, runs[0], 'artifacts', 'test-results', 'api-x', 'video.webm')) };
  fs.rmSync(root, { recursive: true, force: true });
  return out;
}

test('an api-transcript attachment of a passing test is archived by default, and nothing else of that test', () => {
  const r = transcriptRun('passed');
  assert.ok(r.transcriptKept, 'the transcript lands in .achilles/runs/<run>/artifacts/');
  assert.equal(r.videoKept, false, 'a passing test keeps no video by default');
  assert.equal(r.manifest.attempts[0].transcriptOnly, true);
  assert.equal(r.manifest.attempts[0].files.length, 1);
});

test('a failing test archives its api-transcript with the rest of its evidence', () => {
  const r = transcriptRun('failed');
  assert.ok(r.transcriptKept);
  assert.ok(r.videoKept);
  assert.equal(r.manifest.attempts[0].transcriptOnly, undefined);
});

test('a skipped test archives nothing, transcript or not', () => {
  assert.equal(transcriptRun('skipped').manifest, null);
});

test('config options win over the environment for retain and maxMb', () => {
  const r = new AchillesReporter({ stream: { write: () => {} }, env: { ACHILLES_ARTIFACT_RETAIN: '2', ACHILLES_ARTIFACT_MAX_MB: '1' }, retain: 30, maxMb: 2048 });
  assert.equal(r.retain, 30);
  assert.equal(r.maxBytes, 2048 * 1024 * 1024);
});

// A body attachment's test id and name become path segments: '.', '..' or anything that resolves to the run
// directory (or above it) must never be written there.
function filesUnder(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(p)); else out.push(p);
  }
  return out;
}

test("a body attachment whose test id and name are '..' or '.' stays under artifacts/_bodies/<test>/", () => {
  for (const [testId, name] of [['..', '..'], ['.', '.'], ['..', 'video'], ['a', '..'], ['...', '....']]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-dots-'));
    const runId = '20261216T000000Z';
    const runDir = path.join(root, '.achilles', 'runs', runId);
    fs.mkdirSync(runDir, { recursive: true });
    const archive = new RunArchive(root, { runId });
    const f = archive.recordBody({ testId, attempt: 0 }, { name, contentType: 'application/octet-stream', body: Buffer.from('secret') });
    const bodies = path.join(runDir, 'artifacts', '_bodies') + path.sep;
    const written = filesUnder(path.join(root, '.achilles'));
    assert.equal(written.length, 1, `[${testId}, ${name}] one file written: ${written.join(', ')}`);
    assert.ok(written[0].startsWith(bodies), `[${testId}, ${name}] written under _bodies/: ${written[0]}`);
    const rel = written[0].slice(bodies.length).split(path.sep);
    assert.equal(rel.length, 2, `[${testId}, ${name}] <test>/<name>: ${rel.join('/')}`);
    assert.ok(rel.every((seg) => !/^\.+$/.test(seg)), `[${testId}, ${name}] no dot-only segment: ${rel.join('/')}`);
    assert.ok(f && f.archived.startsWith(`.achilles/runs/${runId}/artifacts/_bodies/`));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// retain, maxMb and archive (and ACHILLES_ARTIFACT_RETAIN, ACHILLES_ARTIFACT_MAX_MB, ACHILLES_ARCHIVE): a bad
// value falls back to the default and says so in the summary's notes. It never switches a safeguard off.
test("a bad maxMb, retain or archive falls back to the default with a note; maxMb:'x' keeps the budget", () => {
  const make = (opts, env = {}) => new AchillesReporter({ stream: { write: () => {} }, env, ...opts });
  const cases = [
    [{ maxMb: 'x' }, {}, (r) => r.maxBytes === 512 * 1024 * 1024, /maxMb/],
    [{ maxMb: -1 }, {}, (r) => r.maxBytes === 512 * 1024 * 1024, /maxMb/],
    [{ maxMb: NaN }, {}, (r) => r.maxBytes === 512 * 1024 * 1024, /maxMb/],
    [{}, { ACHILLES_ARTIFACT_MAX_MB: 'x' }, (r) => r.maxBytes === 512 * 1024 * 1024, /ACHILLES_ARTIFACT_MAX_MB/],
    [{}, { ACHILLES_ARTIFACT_MAX_MB: '12abc' }, (r) => r.maxBytes === 512 * 1024 * 1024, /ACHILLES_ARTIFACT_MAX_MB/],
    [{ retain: 'many' }, {}, (r) => r.retain === 5, /retain/],
    [{ retain: -3 }, {}, (r) => r.retain === 5, /retain/],
    [{ retain: 2.5 }, {}, (r) => r.retain === 5, /retain/],
    [{}, { ACHILLES_ARTIFACT_RETAIN: 'ten' }, (r) => r.retain === 5, /ACHILLES_ARTIFACT_RETAIN/],
    [{ archive: 'everything' }, {}, (r) => r.archiveAll === false, /archive/],
    [{ archive: true }, {}, (r) => r.archiveAll === false, /archive/],
    [{}, { ACHILLES_ARCHIVE: 'al' }, (r) => r.archiveAll === false, /ACHILLES_ARCHIVE/],
  ];
  for (const [opts, env, ok, mention] of cases) {
    const r = make(opts, env);
    const label = JSON.stringify({ opts, env });
    assert.ok(ok(r), `${label}: falls back to the default (retain ${r.retain}, maxBytes ${r.maxBytes}, all ${r.archiveAll})`);
    assert.equal(r.notes.length, 1, `${label}: one note: ${JSON.stringify(r.notes)}`);
    assert.match(r.notes[0], mention, label);
    assert.match(r.notes[0], /default/, label);
  }
});

test('good retain, maxMb and archive values are taken without a note', () => {
  const make = (opts, env = {}) => new AchillesReporter({ stream: { write: () => {} }, env, ...opts });
  const cases = [
    [{ maxMb: 0 }, {}, (r) => r.maxBytes === 0],
    [{ maxMb: '64' }, {}, (r) => r.maxBytes === 64 * 1024 * 1024],
    [{ maxMb: 1.5 }, {}, (r) => r.maxBytes === 1.5 * 1024 * 1024],
    [{}, { ACHILLES_ARTIFACT_MAX_MB: '64' }, (r) => r.maxBytes === 64 * 1024 * 1024],
    [{ retain: 0 }, {}, (r) => r.retain === 0],
    [{}, { ACHILLES_ARTIFACT_RETAIN: '30' }, (r) => r.retain === 30],
    [{ archive: 'ALL' }, {}, (r) => r.archiveAll === true],
    [{ archive: 'failures' }, {}, (r) => r.archiveAll === false],
    [{}, { ACHILLES_ARCHIVE: 'all' }, (r) => r.archiveAll === true],
    [{ retain: 30 }, { ACHILLES_ARTIFACT_RETAIN: 'bad' }, (r) => r.retain === 30],
  ];
  for (const [opts, env, ok] of cases) {
    const r = make(opts, env);
    const label = JSON.stringify({ opts, env });
    assert.ok(ok(r), label);
    assert.deepEqual(r.notes, [], label);
  }
});

test('the note about a bad option is printed in the summary', () => {
  let out = '';
  const r = new AchillesReporter({ stream: { write: (s) => { out += s; }, isTTY: false, columns: 100 }, env: {}, maxMb: 'x' });
  r.onEnd({ status: 'passed' });
  assert.match(out, /maxMb/);
});

// A body attachment is a blob (trace or video, under the maxMb budget) by its content type as well as its name: a
// recording named 'recording.bin' or typed 'video/webm; codecs=vp8' used to slip past the budget.
test('a video or zip body counts against the maxMb budget whatever its name or content-type parameters', () => {
  const cases = [
    { name: 'recording.bin', contentType: 'video/mp4' },
    { name: 'rec.v2', contentType: 'video/mp4' },
    { name: 'screen', contentType: 'video/webm; codecs=vp8' },
    { name: 'trace', contentType: 'application/zip' },
    { name: 'clip.mp4', contentType: 'application/octet-stream' },
  ];
  for (const attachment of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-budget-'));
    const archive = new RunArchive(root, { runId: '20261216T000000Z', maxBytes: 4 });
    const f = archive.recordBody({ testId: 't', attempt: 0 }, { ...attachment, body: Buffer.from('more than four bytes') });
    assert.equal(f, null, `${JSON.stringify(attachment)} is skipped over the budget`);
    assert.equal(archive.skipped[0]?.reason, 'maxBytes', JSON.stringify(attachment));
    fs.rmSync(root, { recursive: true, force: true });
  }
  // a text body is not a blob: kept whatever the budget
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ach-budget-'));
  const archive = new RunArchive(root, { runId: '20261216T000000Z', maxBytes: 4 });
  assert.ok(archive.recordBody({ testId: 't', attempt: 0 }, { name: 'log', contentType: 'text/plain', body: Buffer.from('more than four bytes') }));
  fs.rmSync(root, { recursive: true, force: true });
});

test('an option value that cannot even be shown (a null-prototype object) still falls back, never throws', () => {
  const r = new AchillesReporter({ stream: { write: () => {} }, env: {}, maxMb: Object.create(null) });
  assert.equal(r.maxBytes, 512 * 1024 * 1024);
  assert.equal(r.notes.length, 1);
});
