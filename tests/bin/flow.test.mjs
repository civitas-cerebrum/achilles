import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

import { envSecrets, findTranscripts, loadTranscript, masker, outputDirs, validateTranscript } from '../../cli/flow.mjs';
import { ffmpegBinary } from '../../cli/evidence-video.mjs';
import { beats, callState, caption, closing, focusIndex, marks, mermaid, outcome, renderJson, summary } from '../../cli/lib/flow-model.mjs';
import { VERDICTS, verdictLine } from '../../cli/lib/verdict.mjs';
import { pageHtml } from '../../cli/lib/flow-page.mjs';

// Invented data only: the schema's fixtures (a payslips flow and an orders flow with a dropped connection).
const CLI = new URL('../../cli/flow.mjs', import.meta.url).pathname;
const FIX = new URL('../../schemas/api-transcript.fixtures/', import.meta.url).pathname;
const PAYSLIPS = join(FIX, 'valid-payslips.json');
const ORDERS = join(FIX, 'valid-error-and-text.json');
const read = f => JSON.parse(readFileSync(f, 'utf8'));
const run = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });
const tmp = p => mkdtempSync(join(tmpdir(), p));

const hasChromium = (() => {
  try { return spawnSync(process.execPath, ['-e', "process.exit(require('fs').existsSync(require('@playwright/test').chromium.executablePath())?0:1)"], { encoding: 'utf8' }).status === 0; } catch { return false; }
})();

// ── input ──

test('valid transcripts load; an invalid one, a non-transcript, a non-JSON and a missing file each say what is wrong', () => {
  assert.ok(loadTranscript(PAYSLIPS).transcript);
  assert.ok(loadTranscript(ORDERS).transcript);
  assert.match(loadTranscript(join(FIX, 'invalid-check-without-pass.json')).error, /does not validate.*\n.*\/calls\/0\/checks\/0 must have required property 'pass'/);
  assert.match(loadTranscript(join(FIX, 'invalid-link-kind.json')).error, /links\/0\/kind must be equal to one of the allowed values \(inferred, declared\)/);
  assert.match(loadTranscript(join(FIX, 'invalid-schema-version.json')).error, /is not an API transcript \(expected "schema": "achilles\/api-transcript@1", got "achilles\/api-transcript@2"\)/);
  const d = tmp('flow-in-');
  writeFileSync(join(d, 'bad.json'), '{ not json');
  assert.match(loadTranscript(join(d, 'bad.json')).error, /is not JSON/);
  assert.match(loadTranscript(join(d, 'nope.json')).error, /does not exist/);
  assert.deepEqual(validateTranscript(read(PAYSLIPS)), []);
});

test('the CLI exits 2 with a clear message for a missing path, an invalid transcript, a directory with none, and bad usage', () => {
  let r = run(['/nonexistent/api-transcript.json']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /does not exist/);
  r = run([join(FIX, 'invalid-link-kind.json'), '--out', tmp('flow-o-')]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /does not validate against schemas\/api-transcript\.schema\.json/);
  r = run([tmp('flow-empty-')]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no api-transcript\*\.json under .*E2E_API_TRANSCRIPT=0/s);
  assert.equal(run([]).status, 2);
  assert.equal(run([PAYSLIPS, '--bogus']).status, 2);
  assert.equal(run([PAYSLIPS, '--out']).status, 2);
  r = run(['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /achilles-flow <api-transcript\.json \| dir>/);
});

test('a directory is searched for api-transcript*.json; copies of one transcript render once, each transcript in its own folder', () => {
  const d = tmp('flow-dir-');
  const a = join(d, 'test-results', 'payslips-chromium');
  mkdirSync(join(a, 'attachments'), { recursive: true });
  copyFileSync(PAYSLIPS, join(a, 'api-transcript.json'));
  copyFileSync(PAYSLIPS, join(a, 'attachments', 'api-transcript-5f0c.json')); // Playwright's copy of the attachment
  const b = join(d, '.achilles', 'runs', '20261218T100000Z', 'artifacts', 'orders');
  mkdirSync(b, { recursive: true });
  copyFileSync(ORDERS, join(b, 'api-transcript.attempt1.json'));
  mkdirSync(join(d, 'node_modules', 'x'), { recursive: true });
  copyFileSync(ORDERS, join(d, 'node_modules', 'x', 'api-transcript.json'));
  writeFileSync(join(d, 'other.json'), '{}');
  assert.equal(findTranscripts(d).length, 3, 'node_modules is skipped');

  let r = run([d]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(a, 'api-transcript-flow', 'flow.html')));
  assert.ok(existsSync(join(a, 'api-transcript-flow', 'flow.mmd')));
  assert.ok(!existsSync(join(a, 'attachments', 'api-transcript-5f0c-flow')), 'the identical copy is not rendered twice');
  assert.ok(existsSync(join(b, 'api-transcript.attempt1-flow', 'flow.html')));

  const out = tmp('flow-out-');
  r = run([d, '--out', out, '--mermaid']);
  assert.equal(r.status, 0, r.stderr);
  const folders = readdirSync(out).sort();
  assert.equal(folders.length, 2);
  for (const f of folders) {
    assert.deepEqual(readdirSync(join(out, f)), ['flow.mmd'], '--mermaid alone writes only flow.mmd');
  }
  assert.deepEqual(outputDirs([PAYSLIPS], { input: PAYSLIPS, out: '/x/y' }), ['/x/y']);
  assert.deepEqual(outputDirs([PAYSLIPS], { input: PAYSLIPS }), [join(FIX, 'valid-payslips-flow')]);
});

// ── masking ──

test('env secrets are found by E2E_SECRET_ENV and by name (6+ characters), and masked as ••••<last 4> everywhere', () => {
  const env = { E2E_SECRET_ENV: 'TENANT', TENANT: 'north-team', API_TOKEN: 'abc', DB_PASSWORD: 'dana.m-pass', HOME: '/home/x' };
  assert.deepEqual(envSecrets(env).sort(), ['dana.m-pass', 'north-team']);
  const m = masker(env);
  assert.equal(m.text('team north-team, user dana.m-pass, eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2lnbmF0dXJl'), 'team ••••team, user ••••pass, ••••dXJl');
  assert.equal(m.count, 3);
  assert.deepEqual(m.deep({ a: ['north-team', 1, null], b: { c: 'x' } }), { a: ['••••team', 1, null], b: { c: 'x' } });
});

test('a value of a secret env var in a transcript never reaches flow.html or flow.mmd', () => {
  const out = tmp('flow-mask-');
  // "north" is the team in the fixture; "dana.m" a username. Declared secret, both are masked again.
  const r = run([PAYSLIPS, '--out', out], { E2E_SECRET_ENV: 'TEAM,USERNAME_X', TEAM: 'north', USERNAME_X: 'dana.m', PAYSLIPS_HOST_TOKEN: 'payslips.example.test' });
  assert.equal(r.status, 0, r.stderr);
  for (const f of ['flow.html', 'flow.mmd']) {
    const text = readFileSync(join(out, f), 'utf8');
    assert.ok(!text.includes('"north"'), `${f} has no team`);
    assert.ok(!text.includes('dana.m'), `${f} has no username`);
    assert.ok(!text.includes('payslips.example.test'), `${f} has no host`);
    assert.ok(!text.includes('xn--'), `${f}: the masked host is not punycoded`);
  }
  assert.match(readFileSync(join(out, 'flow.mmd'), 'utf8'), /participant S1 as ••••test/);
});

test('a whole base URL declared secret: masked everywhere, the transcript still renders, the page runs', { timeout: 120000 }, async () => {
  const out = tmp('flow-mask-url-');
  const r = run([PAYSLIPS, '--out', out], { E2E_SECRET_ENV: 'PAYSLIPS_BASE', PAYSLIPS_BASE: 'https://payslips.example.test' });
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(out, 'flow.html'), 'utf8');
  const mmd = readFileSync(join(out, 'flow.mmd'), 'utf8');
  for (const text of [html, mmd]) {
    assert.ok(!text.includes('payslips.example.test'));
    assert.ok(!text.includes('xn--'));
  }
  assert.match(mmd, /participant S1 as API/, 'no host left to read: the API is named "API"');
  if (!hasChromium) return;
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`file://${join(out, 'flow.html')}`);
    for (const v of ['#v-seq', '#v-mat', '#v-flow']) await page.click(v);
    assert.deepEqual(errors, []);
    assert.ok(!(await page.content()).includes('xn--'));
  } finally {
    await browser.close();
  }
});

// ── the model ──

test('a call is coloured by its checks, never by its status: a refused 403 that the test expected is green', () => {
  const t = read(PAYSLIPS);
  assert.deepEqual(t.calls.map(callState), ['pass', 'pass', 'pass', 'pass', 'pass', 'fail']);
  const o = read(ORDERS);
  assert.deepEqual(o.calls.map(callState), ['error', 'pass']);
  assert.equal(callState({ ...o.calls[1], checks: [] }), 'none');
  assert.deepEqual(summary(t), { calls: 6, checks: 10, failedChecks: 1, firstFail: { call: t.calls[5], check: t.calls[5].checks[1] }, failed: true, testFailed: true });
  assert.equal(focusIndex(t), 5);
  assert.equal(focusIndex(o), 0);
  assert.equal(focusIndex({ ...o, calls: [o.calls[1]] }), 0);
});

test('relevance: the failed value, its siblings, asserted fields and carried values are marked; the rest folds', () => {
  const t = read(PAYSLIPS);
  const m6 = marks(t.calls[5], t);
  assert.equal(m6.res['body.items.1.employeeId'], 'fail');
  for (const k of ['id', 'gross', 'net', 'currency']) assert.equal(m6.res[`body.items.1.${k}`], 'ctx', k);
  assert.equal(m6.req['headers.authorization'], 'carry');
  const m2 = marks(t.calls[1], t);
  assert.equal(m2.res['body.token'], 'carry', 'the token call 2 hands on to calls 4 and 6');
  const m5 = marks(t.calls[4], t);
  assert.equal(m5.res['body.employeeId'], 'pass');
  const html = renderJson(t.calls[4].response.body, Object.fromEntries(Object.entries(m5.res).map(([k, v]) => [k.slice(5), v])));
  assert.match(html, /<span class="hl-pass">4512<\/span>/);
  assert.match(html, /… 4 more fields/);
  // a passing wildcard marks every element
  const w = marks({ ...t.calls[5], checks: [{ kind: 'field', path: 'items.*.currency', expected: 'EUR', actual: 'EUR', pass: true }] }, t);
  assert.equal(w.res['body.items.0.currency'], 'pass');
  assert.equal(w.res['body.items.1.currency'], 'pass');
});

test('the request pane shows what a call sent when nothing in it is marked: its query and body, never its headers', async () => {
  const { requestView } = await import('../../cli/lib/flow-model.mjs');
  const c = { request: { method: 'GET', url: 'https://x.example.test/b?size=3', path: '/b', headers: { accept: 'application/json' }, query: { size: '3' } } };
  assert.match(requestView(c, {}), /"query"[\s\S]*"size"[\s\S]*&quot;3&quot;/);
  assert.ok(!requestView(c, {}).includes('accept'));
  assert.equal(requestView({ request: { ...c.request, query: undefined } }, {}), '<span class="more">no query or body</span>');
});

test('captions come from method, path, actor, status and checks; failing beats hold longer; the closing names expected and actual', () => {
  const t = read(PAYSLIPS);
  assert.equal(caption(t.calls[3], t), 'Step 4: Employee sends GET /employees/4512/payslips, carrying ••••7c20 from step 2 → 403 Forbidden. ✓ status 403; error.code = forbidden.');
  assert.equal(caption(t.calls[5], t), 'Step 6: Employee sends GET /employees/me/payslips, carrying ••••7c20 from step 2 → 200 OK. ✗ items.*.employeeId expected 3307, got 4512 at items.1.employeeId.');
  const o = read(ORDERS);
  assert.match(caption(o.calls[0], o), /^Step 1: Client sends GET \/orders: the request failed \(Request timed out after 3s.*\)\. No checks on this call\.$/);
  const b = beats(t);
  assert.deepEqual(b.map(x => x.kind), ['title', 'call', 'call', 'call', 'call', 'call', 'call', 'closing']);
  const others = b.filter((x, i) => i !== 6);
  assert.ok(b[6].ms >= Math.max(...others.map(x => x.ms)) + 1500, 'the failing beat outlasts every other beat by 1.5 s, the closing card included');
  assert.ok(b[6].ms >= 6000);
  const c = closing(t);
  assert.equal(c.verdict, '✗ Failed · 1 of 10 checks');
  assert.equal(c.expected, 'Step 6 (GET /employees/me/payslips, Employee): items.*.employeeId = 3307 for every element.');
  assert.equal(c.actual, 'items.1.employeeId = 4512.');
  assert.equal(closing(o).verdict, '✓ Passed · 1 check');
  assert.match(closing({ ...o, test: { ...o.test, status: 'timedOut' } }).actual, /ended timedOut outside the recorded API checks/);
});

// Every evidence video's closing card states the run's verdict first, and its manifest records it as closing.verdict
// in cli/lib/verdict.mjs's words: the sign-off hook refuses a bundle video without one and achilles-watch checks that
// the card is read from it. flow-model has no imports (it runs in the page too), so this test holds the two together.
test('the closing card opens with the verdict in the words every evidence video uses; outcome is one of verdict.mjs VERDICTS', () => {
  const t = read(PAYSLIPS); const o = read(ORDERS);
  const at = (x, status) => ({ ...x, test: { ...x.test, status } });
  const cases = [
    [t, 'failed', 'failed'], // a failed check
    [at(t, 'passed'), 'failed', 'failed'], // a failed check fails the run whatever the status says
    [o, 'passed', 'passed'],
    [at(o, 'timedOut'), 'failed', 'failed'],
    [at(o, 'failed'), 'failed', 'failed'],
    [at(o, 'skipped'), 'skipped', 'skipped'],
    [at(o, 'interrupted'), 'blocked', 'blocked'],
  ];
  for (const [x, status, want] of cases) {
    const c = closing(x);
    assert.equal(outcome(x), want, `${x.test.status}: ${want}`);
    assert.equal(c.outcome, want);
    assert.ok(VERDICTS.includes(c.outcome));
    // the card's verdict line opens with the verdict's words (a skipped run never reads "Passed")
    const first = c.verdict.replace(/^[^\p{L}]+/u, '').split(' · ')[0].toUpperCase();
    assert.equal(first, verdictLine(want).words, `${x.test.status}: "${c.verdict}"`);
    assert.equal(c.failed, want === 'failed', status);
  }
});

test('a failing beat holds at least the longest other beat plus 1.5 s, even when a later passing caption is longer', () => {
  const t = read(PAYSLIPS);
  // A short failing call early, then a passing call with a long caption (a long path).
  const fail = t.calls[5];
  const checks = Array.from({ length: 12 }, (_, k) => ({ kind: 'field', path: `items.${k}.payrollPeriodDescription`, expected: `period ${k}`, actual: `period ${k}`, pass: true }));
  const long = { ...t.calls[4], id: 'c7', seq: 7, checks };
  const o = { ...t, calls: [fail, long] };
  const b = beats(o);
  const bad = b.find(x => x.state === 'fail');
  const rest = b.filter(x => x !== bad);
  assert.ok(rest.some(x => x.kind === 'call' && x.ms > 8000), 'the passing beat is long');
  assert.equal(bad.ms, Math.max(...rest.map(x => x.ms)) + 1500);
  // errored calls count as failing beats too
  const e = beats(read(ORDERS));
  assert.ok(e[1].state === 'error' && e[1].ms >= Math.max(...e.filter((x, i) => i !== 1).map(x => x.ms)) + 1500);
  // nothing failing: lengths follow the captions
  const pass = beats({ ...t, calls: t.calls.slice(0, 5) });
  assert.ok(pass.filter(x => x.kind === 'call').every(x => x.ms >= 3000));
});

test('flow.mmd is a Mermaid sequenceDiagram: one participant per actor and API, the carried values and the failed check as notes', () => {
  const text = mermaid(read(PAYSLIPS));
  const lines = text.trim().split('\n');
  assert.equal(lines[0], 'sequenceDiagram');
  assert.equal(lines.filter(l => /^\s+participant /.test(l)).length, 4);
  assert.equal(lines.filter(l => /->>/.test(l) && !/-->>/.test(l)).length, 6);
  assert.equal(lines.filter(l => /-->>/.test(l)).length, 6);
  assert.ok(lines.includes('  Note over A2: carries ••••7c20 from call 2 (inferred)'));
  assert.ok(lines.includes('  Note over A2,S1: ✗ items.*.employeeId expected 3307, got 4512 at items.1.employeeId'));
  assert.ok(!/[;#]/.test(lines.slice(1).join('\n').replace(/^\s+%%.*$/m, '')), 'no ; or # outside the comment');
  assert.match(mermaid(read(ORDERS)), /S1-->>A1: ERR ✗/);
});

test('flow.html is self-contained: no external fonts, scripts or styles; data embedded with </script> neutralised', () => {
  const t = read(PAYSLIPS);
  t.calls[0].response.body.note = '</script><script>alert(1)</script>';
  const html = pageHtml(t);
  assert.ok(!/<link\b|<script\s+src|@import|url\(\s*['"]?https?:/i.test(html));
  assert.ok(!html.includes('</script><script>alert(1)'), 'a body cannot close the data script');
  for (const id of ['v-flow', 'v-seq', 'v-mat', 'play', 'transcript']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /inferred/);
});

// ── in a browser: the page, the still, the video ──

test('the page runs without errors in every view, for a failing flow and one with a failed request', { skip: !hasChromium && 'no Playwright Chromium installed', timeout: 120000 }, async () => {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  try {
    for (const f of [PAYSLIPS, ORDERS]) {
      const d = tmp('flow-page-');
      writeFileSync(join(d, 'flow.html'), pageHtml(read(f)));
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(`file://${join(d, 'flow.html')}`);
      assert.equal(await page.locator('.node').count(), read(f).calls.length);
      await page.click('#v-seq');
      assert.ok(await page.locator('#sq line').count() > 0);
      await page.click('#v-mat');
      assert.ok(await page.locator('.matrix table').count() === 1);
      await page.click('#v-flow');
      await page.locator('.node').first().click();
      assert.deepEqual(errors, [], f);
      // the selected card's ring takes the call's verdict colour
      const ring = async i => {
        await page.locator('.node').nth(i).click();
        return page.locator('.node').nth(i).evaluate(n => { const cs = getComputedStyle(n); return { top: cs.borderTopColor, shadow: cs.boxShadow }; });
      };
      const colour = name => page.evaluate(v => { const d = document.createElement('i'); d.style.color = `var(${v})`; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }, name);
      const states = read(f).calls.map(callState);
      for (const [i, st] of states.entries()) {
        const want = await colour(st === 'pass' ? '--ok' : st === 'none' ? '--none' : '--bad');
        const got = await ring(i);
        assert.equal(got.top, want, `${f} call ${i} (${st}) ring`);
        assert.ok(got.shadow.includes(want), `${f} call ${i} (${st}) ring shadow`);
      }
      if (f === PAYSLIPS) {
        assert.equal(await page.locator('#badge').textContent(), '✗ Failed · 1 of 10 checks');
        assert.equal(await page.locator('.link .inf').count(), 3, 'three carried values, each labelled');
        assert.match(await page.locator('.matrix, #view').first().innerHTML(), /lens/);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('--all: flow.png of the failing call, and flow.mp4 whose first frame is the title card, H.264 1280x720, with its manifest', { skip: (!hasChromium && 'no Playwright Chromium installed') || (!ffmpegBinary() && 'no ffmpeg'), timeout: 240000 }, async () => {
  const out = tmp('flow-video-');
  const r = run([PAYSLIPS, '--out', out, '--all']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(out).sort(), ['flow.html', 'flow.json', 'flow.mmd', 'flow.mp4', 'flow.png']);
  const m = read(join(out, 'flow.json'));
  assert.equal(m.verdict, 'failed');
  // the closing card's verdict, as every evidence video's manifest records it, and the card's line beside it
  assert.equal(m.closing.verdict, 'failed');
  assert.equal(m.closing.verdict, m.verdict, 'one verdict: the top-level one is the card\'s');
  assert.equal(m.closing.headline, '✗ Failed · 1 of 10 checks');
  assert.match(m.beats.at(-1).caption, /^✗ Failed · 1 of 10 checks\. Expected: /);
  assert.deepEqual(m.video.problems, []);
  assert.equal(m.video.codec, 'h264');
  assert.equal(m.video.width, 1280);
  assert.equal(m.video.height, 720);
  assert.deepEqual(m.beats.map(b => b.kind), ['title', 'call', 'call', 'call', 'call', 'call', 'call', 'closing']);
  assert.equal(m.beats[6].state, 'fail');
  const total = m.beats.reduce((n, b) => n + b.durationMs, 0);
  assert.ok(Math.abs(m.video.durationS - total / 1000) < 0.5, `duration ${m.video.durationS}s for ${total} ms of beats`);
  // achilles-video --verify accepts it
  const v = spawnSync(process.execPath, [new URL('../../cli/evidence-video.mjs', import.meta.url).pathname, '--verify', join(out, 'flow.mp4')], { encoding: 'utf8' });
  assert.equal(v.status, 0, v.stdout + v.stderr);
  // yuv420p and faststart (moov before mdat)
  const probe = spawnSync(ffmpegBinary(), ['-i', join(out, 'flow.mp4')], { encoding: 'utf8' }).stderr;
  assert.match(probe, /yuv420p/);
  const head = readFileSync(join(out, 'flow.mp4')).subarray(0, 4096).toString('latin1');
  assert.ok(head.indexOf('moov') >= 0 && (head.indexOf('mdat') < 0 || head.indexOf('moov') < head.indexOf('mdat')), 'faststart puts moov first');

  // Frame 0 is the title card: compare it with the title card rendered on its own.
  const frame0 = join(out, 'frame0.png');
  spawnSync(ffmpegBinary(), ['-loglevel', 'error', '-y', '-i', join(out, 'flow.mp4'), '-vframes', '1', frame0]);
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  const ref = join(out, 'title.png');
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, colorScheme: 'dark' });
    await page.goto(`file://${join(out, 'flow.html')}#video`);
    await page.screenshot({ path: ref });
    assert.match(await page.locator('#card h2').textContent(), /employee is refused another employee's payslips/);
  } finally {
    await browser.close();
  }
  const a = PNG.sync.read(readFileSync(frame0));
  const b = PNG.sync.read(readFileSync(ref));
  assert.equal(a.width, b.width);
  const diff = pixelmatch(a.data, b.data, null, a.width, a.height, { threshold: 0.2 });
  assert.ok(diff / (a.width * a.height) < 0.01, `frame 0 differs from the title card in ${diff} pixels`);

  // the still is of the failing call
  const png = PNG.sync.read(readFileSync(join(out, 'flow.png')));
  assert.equal(png.width, 1280);

  // an evidence video is never overwritten without --force
  const again = run([PAYSLIPS, '--out', out, '--video']);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already exists; an evidence video is never overwritten/);
});

test('run through a symlink (as npx runs node_modules/.bin), the command still runs', () => {
  const d = tmp('flow-link-');
  const link = join(d, 'achilles-flow');
  symlinkSync(CLI, link);
  const r = spawnSync(process.execPath, [link, '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /achilles-flow/);
});
