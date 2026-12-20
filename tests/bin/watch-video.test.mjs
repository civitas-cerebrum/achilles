import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { captionPoints, checkWatch, readSimilarity, readsVerdictFirst, READ_MIN } from '../../cli/watch-video.mjs';

const CLI = new URL('../../cli/watch-video.mjs', import.meta.url).pathname;
const CAPTION = new URL('../../cli/caption-track.mjs', import.meta.url).pathname;
const require = createRequire(import.meta.url);
const ffmpeg = (() => {
  try { const p = require('ffmpeg-static'); if (p && existsSync(p)) return p; } catch { /* absent */ }
  return spawnSync('ffmpeg', ['-version']).status === 0 ? 'ffmpeg' : undefined;
})();
const NO_FFMPEG = !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)';
const captions = {
  title: 'ABC-1: PayPal is offered',
  steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'open the basket', atMs: 3000 }],
  closing: { expected: 'PayPal is offered.', actual: 'PayPal is listed.', verdict: 'passed' },
};
// each frame's note says what that frame shows, in words of its own (a bulk-filled "checked" on every frame is refused)
let looked = 0;
const clean = (f) => ({ captionVisible: true, captionAsRead: f.caption, captionMatches: true, screenMatches: true, note: `look ${++looked}: the screen shows ${String(f.caption).split('\n')[0].slice(0, 40)}` });

test('readSimilarity: the caption as read must say what the caption says', () => {
  assert.equal(readSimilarity('Step 2: open the basket', 'Step 2: open the basket'), 1);
  assert.ok(readSimilarity('Step 2: open the baskat', 'Step 2: open the basket') >= READ_MIN, 'one misread word in five passes');
  assert.ok(readSimilarity('Step 2: open the app', 'Step 2: open the basket and tap Checkout') < READ_MIN);
  assert.equal(readSimilarity('', 'Step 1'), 0);
});

test('checkWatch: unwatched frames, false answers, a misread caption and a changed video are refused', () => {
  const frames = [{ n: 1, atMs: 500, caption: 'Step 1: open the app' }, { n: 2, atMs: 3500, caption: 'Step 2: open the basket' }, { n: 3, atMs: 6000, caption: '✓ PASSED\nExpected: PayPal is offered.\nActual: PayPal is listed.', kind: 'closing', verdict: 'passed' }];
  const w = (seen, hash = 'h') => ({ video: '/v.mp4', videoSha256: 'h', frames: frames.map((f, i) => ({ ...f, seen: seen[i] })), _hash: hash });
  const check = (x) => checkWatch(x, { fileHash: () => x._hash });
  assert.deepEqual(check(w(frames.map(clean))), []);
  assert.match(check(w([clean(frames[0]), null, clean(frames[2])])).join('\n'), /frame 2 .*not watched/);
  // no caption: reported once for the frame, not three times
  const none = check(w([{ captionVisible: false, captionAsRead: '', captionMatches: false, screenMatches: false, note: 'no caption on the frame' }, clean(frames[1]), clean(frames[2])]));
  assert.equal(none.length, 1);
  assert.match(none[0], /frame 1 .*no caption visible: no caption on the frame/);
  assert.match(check(w([clean(frames[0]), { ...clean(frames[1]), screenMatches: false, note: 'the screen shows Home' }, clean(frames[2])])).join('\n'), /frame 2 .*does not show what the caption says: the screen shows Home/);
  assert.match(check(w([clean(frames[0]), { ...clean(frames[1]), captionAsRead: 'Step 2: pay' }, clean(frames[2])])).join('\n'), /differs from the expected one/);
  assert.match(check(w([clean(frames[0]), { ...clean(frames[1]), captionMatches: 'yes' }, clean(frames[2])])).join('\n'), /captionMatches is not true or false/);
  assert.match(check(w(frames.map(clean), 'other')).join('\n'), /changed after its frames were taken/);
  assert.match(checkWatch({ frames: [] }).join('\n'), /no frames/);
});

test('checkWatch: a closing card without a verdict, a watcher who did not read the verdict, or no closing card at all is refused', () => {
  const step = { n: 1, atMs: 500, caption: 'Step 1: open the app', seen: clean({ caption: 'Step 1: open the app' }) };
  const closing = (extra) => ({ n: 2, atMs: 6000, caption: 'Expected: PayPal is offered.\nActual: PayPal is listed.', kind: 'closing', ...extra });
  const check = (frames, extra = {}) => checkWatch({ video: '/v.mp4', videoSha256: 'h', frames, ...extra }, { fileHash: () => 'h' });
  // no verdict recorded: the card shows none, and the watch fails however clean the frames are
  const missing = check([step, closing({ verdict: null, seen: clean({ caption: 'Expected: PayPal is offered. Actual: PayPal is listed.' }) })], { verdictProblem: 'recording.captions.json: the closing card shows no verdict (closing.verdict is missing)' });
  assert.equal(missing.length, 1);
  assert.match(missing[0], /frame 2 \(the closing card\): it states no verdict, so its reader cannot tell whether the run passed or failed: recording\.captions\.json/);
  // a watch file taken before this rule (no kind): its closing card is found by its "Expected:" line
  assert.match(check([step, { ...closing({}), kind: undefined, seen: clean({ caption: 'Expected: PayPal is offered. Actual: PayPal is listed.' }) }]).join('\n'), /states no verdict/);
  // the verdict is on the card, but the watcher's reading leaves it out: one word in many would pass READ_MIN, so it
  // is checked on its own
  const card = '✗ FAILED\nExpected: PayPal is offered as a payment method at checkout.\nActual: PayPal is not listed among the payment methods at checkout.';
  const skipped = check([step, closing({ caption: card, verdict: 'failed', seen: clean({ caption: card.replace('✗ FAILED\n', '') }) })]);
  assert.match(skipped.join('\n'), /frame 2 \(the closing card\): the caption as read does not open with the verdict "FAILED"/);
  assert.deepEqual(check([step, closing({ caption: card, verdict: 'failed', seen: clean({ caption: card }) })]), []);
  // a DEFECT REPRODUCED card read as such passes; read as REPRODUCED alone it does not
  const repro = '✗ DEFECT REPRODUCED\nExpected: a\nActual: b';
  assert.deepEqual(check([step, closing({ caption: repro, verdict: 'reproduced', seen: clean({ caption: repro }) })]), []);
  assert.match(check([step, closing({ caption: repro, verdict: 'reproduced', seen: clean({ caption: 'REPRODUCED Expected: a Actual: b' }) })]).join('\n'), /does not open with the verdict "DEFECT REPRODUCED"/);
  // the verdict's words found later in the reading are not the verdict line: an Actual that says "failed", a word
  // that holds "passed"; a "Verdict" label before the line is read past (achilles-flow's card has one)
  const failCard = '✗ FAILED\nExpected: the report is saved.\nActual: the save failed with a 500.';
  assert.match(check([step, closing({ caption: failCard, verdict: 'failed', seen: clean({ caption: failCard.replace('✗ FAILED\n', '') }) })]).join('\n'), /does not open with the verdict "FAILED"/);
  assert.match(check([step, closing({ caption: 'x', verdict: 'passed', seen: clean({ caption: 'Expected: a. Actual: the guard was bypassed' }) })]).join('\n'), /does not open with the verdict "PASSED"/);
  assert.equal(readsVerdictFirst('Verdict ✗ Failed · 1 of 10 checks Expected …', 'FAILED'), true);
  assert.equal(readsVerdictFirst('✓ NOT REPRODUCED Expected: a', 'NOT REPRODUCED'), true);
  assert.equal(readsVerdictFirst('Expected: a Actual: login failed', 'FAILED'), false);
  // a video that ends on no closing card
  assert.match(check([step]).join('\n'), /no closing card was watched/);
});

test('a storyboard video: one look per distinct caption at the end of its step, and the closing card', () => {
  const d = mkdtempSync(join(tmpdir(), 'watch-sb-'));
  writeFileSync(join(d, 'repro.json'), JSON.stringify({
    name: 'repro', video: { mp4: { file: join(d, 'repro.mp4') } },
    steps: [{ n: 1, caption: 'Step 1: open Templates', atMs: 1000 }, { n: 2, caption: 'Step 1: open Templates', atMs: 2500 }, { n: 3, caption: 'Step 2: tap Add', atMs: 6000 }],
    closing: { expected: 'The template is saved.', actual: 'An error is shown.', verdict: 'reproduced' },
  }));
  const c = captionPoints(join(d, 'repro.mp4'), 12000);
  assert.equal(c.source, 'achilles-video');
  assert.deepEqual(c.points.map((p) => [p.atMs, p.caption.split('\n')[0]]), [[5600, 'Step 1: open Templates'], [7500, 'Step 2: tap Add'], [10500, '✗ DEFECT REPRODUCED']]);
  assert.equal(c.points.at(-1).verdict, 'reproduced');
  assert.equal(c.verdictProblem, null);
  // a storyboard manifest from before the verdict: the closing point has no verdict, and the problem is named
  writeFileSync(join(d, 'old.json'), JSON.stringify({ name: 'old', video: {}, steps: [{ n: 1, caption: 'Step 1: a', atMs: 0 }], closing: { expected: 'e', actual: 'a' } }));
  const old = captionPoints(join(d, 'old.mp4'), 12000);
  assert.equal(old.points.at(-1).caption, 'Expected: e\nActual: a');
  assert.match(old.verdictProblem, /old\.json: the closing card shows no verdict/);
});

test('a video that ends on its trigger with no outcome is named at watch time and refused by --check, with the full-flow rule', () => {
  const d = mkdtempSync(join(tmpdir(), 'watch-flow-'));
  const closing = { expected: 'The order is not paid.', actual: 'The order says Paid by PayPal.', verdict: 'reproduced' };
  writeFileSync(join(d, 'end.json'), JSON.stringify({ name: 'end', video: {}, steps: [{ n: 1, caption: 'Step 1: open order 1234', action: 'goto', atMs: 0 }, { n: 2, caption: 'Step 2: it says Paid by PayPal', action: 'click', atMs: 3000 }], closing }));
  const end = captionPoints(join(d, 'end.mp4'), 12000);
  assert.match(end.flowProblem, /^end\.json: the video does not show the full flow: it ends on the step that triggers the outcome \("Step 2: it says Paid by PayPal"\)/);
  writeFileSync(join(d, 'full.json'), JSON.stringify({ name: 'full', video: {}, steps: [{ n: 1, caption: 'Step 1: open checkout', action: 'goto', atMs: 0 }, { n: 2, caption: 'Step 2: pay with PayPal, then cancel', action: 'click', atMs: 3000 }, { n: 3, caption: 'Step 3: the order says Paid by PayPal', action: 'expect', atMs: 6000 }], closing }));
  assert.equal(captionPoints(join(d, 'full.mp4'), 12000).flowProblem, null);
  // --check: every frame watched and matching, the verdict read first, and still refused for the missing flow
  const frames = [{ n: 1, atMs: 2600, caption: 'Step 1: open order 1234' }, { n: 2, atMs: 4500, caption: 'Step 2: it says Paid by PayPal' }, { n: 3, atMs: 10500, caption: '✗ DEFECT REPRODUCED\nExpected: The order is not paid.\nActual: The order says Paid by PayPal.', kind: 'closing', verdict: 'reproduced' }].map((f) => ({ ...f, seen: clean(f) }));
  const watch = { video: '/v.mp4', videoSha256: 'h', frames, flowProblem: end.flowProblem };
  assert.deepEqual(checkWatch(watch, { fileHash: () => 'h' }), [end.flowProblem]);
  assert.deepEqual(checkWatch({ ...watch, flowProblem: undefined }, { fileHash: () => 'h' }), []);
});

test('a device video\'s closing card shortened on the card is watched for the text it draws (cardText), not the full text', () => {
  const d = mkdtempSync(join(tmpdir(), 'watch-card-'));
  writeFileSync(join(d, 'rec.captions.json'), JSON.stringify({ cues: [
    { kind: 'step', startMs: 0, endMs: 6000, text: 'Step 1: open the app' },
    { kind: 'closing', startMs: 6000, endMs: 18000, text: `Expected: ${'long '.repeat(40)}\nActual: done`, cardText: `Expected: ${'long '.repeat(20).trim()}…\nActual: done` },
  ] }));
  const caps = captionPoints(join(d, 'rec.captioned.mp4'), 18000);
  assert.equal(caps.points.at(-1).caption, `Expected: ${'long '.repeat(20).trim()}…\nActual: done`);
  assert.equal(caps.points.at(-1).atMs, 12000);
  assert.equal(caps.points[0].atMs, 5600, 'a step looked at 400 ms before its end');
});

test('a video with no captions manifest cannot be watched for captions (exit 2); --help exits 0 through a symlinked bin', { skip: NO_FFMPEG, timeout: 60000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'watch-none-'));
  const v = join(d, 'plain.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', v]).status, 0);
  const r = spawnSync(process.execPath, [CLI, v], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no recorded captions cannot be watched/);
  symlinkSync(CLI, join(d, 'achilles-watch'));
  const h = spawnSync(process.execPath, [join(d, 'achilles-watch'), '--help'], { encoding: 'utf8' });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /one frame per caption/);
});

// The failure this tool exists for: captions only as an mp4 caption track. A plain player shows none of them, and
// neither does the frame the watcher is given.
test('a caption that exists only as an mp4 track is not on the watcher\'s frame', { skip: NO_FFMPEG, timeout: 120000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'watch-track-'));
  const rec = join(d, 'rec.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:size=320x240:rate=10:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rec]).status, 0);
  writeFileSync(join(d, 'track.vtt'), 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:06.000\nStep 1: open the app\n');
  const soft = join(d, 'rec.captioned.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-i', rec, '-i', join(d, 'track.vtt'), '-map', '0:v', '-map', '1:0', '-c', 'copy', '-c:s', 'mov_text', '-disposition:s:0', 'default', soft]).status, 0);
  writeFileSync(join(d, 'rec.captions.json'), JSON.stringify({ cues: [{ startMs: 0, endMs: 6000, text: 'Step 1: open the app' }] }));
  const r = spawnSync(process.execPath, [CLI, soft, '--by', 'reviewer'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const w = JSON.parse(readFileSync(join(d, 'rec.captioned.watch-reviewer.json'), 'utf8'));
  assert.equal(w.frames.length, 1);
  // the frame is the black footage alone: not one bright pixel, so no caption was rendered onto it
  const px = spawnSync(ffmpeg, ['-v', 'error', '-i', w.frames[0].frame, '-vf', 'format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 }).stdout;
  assert.ok(px.length > 0 && px.every((b) => b < 40), 'the track is not drawn on the frame');
});

test('a device video captioned by achilles-caption: frames and bands to watch, and --check passes only once watched', { skip: NO_FFMPEG, timeout: 180000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'watch-dev-'));
  const rec = join(d, 'recording.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=10:size=320x240:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rec]).status, 0);
  writeFileSync(join(d, 'c.json'), JSON.stringify(captions));
  const cap = spawnSync(process.execPath, [CAPTION, rec, join(d, 'c.json')], { encoding: 'utf8' });
  assert.equal(cap.status, 0, cap.stderr + cap.stdout);
  const video = join(d, 'recording.captioned.mp4');
  const r = spawnSync(process.execPath, [CLI, video, '--by', 'reviewer'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const file = join(d, 'recording.captioned.watch-reviewer.json');
  const w = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(w.source, 'achilles-caption');
  assert.deepEqual(w.frames.map((f) => f.caption.split('\n')[0]), [captions.title, 'Step 1: open the app', 'Step 2: open the basket', '✓ PASSED'], 'the title card, each step, the closing card (its verdict first)');
  assert.deepEqual(w.frames.at(-1).caption.split('\n'), ['✓ PASSED', `Expected: ${captions.closing.expected}`, `Actual: ${captions.closing.actual}`]);
  assert.equal(w.frames.at(-1).verdict, 'passed');
  assert.ok(w.frames.every((f) => existsSync(f.frame) && f.seen === null));
  // a step's frame comes with its strip at full resolution, carrying the caption's text; a card is the whole frame
  assert.deepEqual(w.frames.map((f) => Boolean(f.band)), [false, true, true, false]);
  for (const f of w.frames.filter((x) => x.band)) {
    const px = spawnSync(ffmpeg, ['-v', 'error', '-i', f.band, '-vf', 'format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 }).stdout;
    assert.ok(px.filter((b) => b > 128).length > px.length * 0.002, `frame ${f.n}'s band has text`);
  }
  // unwatched: refused
  const before = spawnSync(process.execPath, [CLI, '--check', file], { encoding: 'utf8' });
  assert.equal(before.status, 1);
  assert.match(before.stderr, /not watched/);
  // watched clean: passes
  // --steps: the watch file lists each step for the watcher to map to its frame, and the video is held to the steps
  writeFileSync(join(d, 'record.json'), JSON.stringify({ steps: ['Open the app', 'Open the basket'] }));
  const st = spawnSync(process.execPath, [CLI, video, '--by', 'reproducer', '--steps', join(d, 'record.json')], { encoding: 'utf8' });
  assert.equal(st.status, 0, st.stderr);
  const sw = JSON.parse(readFileSync(join(d, 'recording.captioned.watch-reproducer.json'), 'utf8'));
  assert.deepEqual(sw.reproduction, [{ step: 'Open the app', frame: null, seen: null, note: '' }, { step: 'Open the basket', frame: null, seen: null, note: '' }]);
  sw.frames = sw.frames.map((f) => ({ ...f, seen: clean(f) }));
  writeFileSync(join(d, 'recording.captioned.watch-reproducer.json'), JSON.stringify(sw));
  assert.match(spawnSync(process.execPath, [CLI, '--check', join(d, 'recording.captioned.watch-reproducer.json')], { encoding: 'utf8' }).stderr, /reproduction step "Open the app": no frame named/);
  sw.reproduction = [{ step: 'Open the app', frame: 2, seen: true, note: 'the test pattern, app open' }, { step: 'Open the basket', frame: 3, seen: true, note: 'the basket step on the pattern' }];
  writeFileSync(join(d, 'recording.captioned.watch-reproducer.json'), JSON.stringify(sw));
  assert.equal(spawnSync(process.execPath, [CLI, '--check', join(d, 'recording.captioned.watch-reproducer.json')], { encoding: 'utf8' }).status, 0);
  // steps the video does not show: named when the frames are taken
  writeFileSync(join(d, 'acts.json'), JSON.stringify(['Open the app', 'Tap Pay', 'See the order paid']));
  const acts = spawnSync(process.execPath, [CLI, video, '--by', 'reproducer', '--force', '--steps', join(d, 'acts.json')], { encoding: 'utf8' });
  assert.match(acts.stderr, /warning: recording\.captions\.json: the video does not show the full flow: the video shows no step for these steps of the reproduction, in order: "Tap Pay" \(an action\)/);
  w.frames = w.frames.map((f) => ({ ...f, seen: clean(f) }));
  writeFileSync(file, JSON.stringify(w));
  const after = spawnSync(process.execPath, [CLI, '--check', file], { encoding: 'utf8' });
  assert.equal(after.status, 0, after.stderr);
  assert.match(after.stdout, /every caption visible, as written, and matching its screen; the closing card states ✓ PASSED/);
  // never replaced without --force; each role has its own file
  assert.equal(spawnSync(process.execPath, [CLI, video, '--by', 'reviewer'], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [CLI, video, '--by', 'author'], { encoding: 'utf8' }).status, 0);
  assert.ok(existsSync(join(d, 'recording.captioned.watch-author.json')));
});

// PAYEX-3357 re-caption job, 2026-12-18: six *.captioned.mp4 files carried their captions only as a mov_text track,
// their manifests said captionTrack: true, and every check passed; Test Lab and Jira showed bare frames.
test('a "captioned" video whose captions are only a subtitle track, or whose manifest does not show them burned, fails the watch', { skip: NO_FFMPEG, timeout: 120000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'watch-soft-'));
  const rec = join(d, 'rec.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:size=320x240:rate=10:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rec]).status, 0);
  writeFileSync(join(d, 'track.vtt'), 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:04.000\nStep 1: open the app\n\n2\n00:00:04.000 --> 00:00:06.000\n✓ PASSED\nExpected: e\nActual: a\n');
  const soft = join(d, 'rec.captioned.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-i', rec, '-i', join(d, 'track.vtt'), '-map', '0:v', '-map', '1:0', '-c', 'copy', '-c:s', 'mov_text', soft]).status, 0);
  // the old manifest: a track, said to be there, a verdict on the closing
  writeFileSync(join(d, 'rec.captions.json'), JSON.stringify({ status: 'ok', checks: { captionTrack: true }, closing: { expected: 'e', actual: 'a', verdict: 'passed' },
    cues: [{ kind: 'step', startMs: 0, endMs: 4000, text: 'Step 1: open the app' }, { kind: 'closing', startMs: 4000, endMs: 6000, text: '✓ PASSED\nExpected: e\nActual: a', verdict: 'passed' }] }));
  const r = spawnSync(process.execPath, [CLI, soft, '--by', 'reviewer'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /subtitle track/);
  const file = join(d, 'rec.captioned.watch-reviewer.json');
  const w = JSON.parse(readFileSync(file, 'utf8'));
  // even a watcher who (wrongly) says every caption was on screen cannot pass it
  w.frames = w.frames.map((f) => ({ ...f, seen: clean(f) }));
  writeFileSync(file, JSON.stringify(w));
  const c = spawnSync(process.execPath, [CLI, '--check', file], { encoding: 'utf8' });
  assert.equal(c.status, 1, c.stdout);
  assert.match(c.stderr, /carries its captions as a subtitle track \(1 stream\), which Test Lab, Jira and browser players do not draw: render them into the picture with npx --no-install achilles-caption/);
  assert.match(c.stderr, /does not show the captions burned into the picture \(checks\.captionsBurned is not true; it records only the old captionTrack check\)/);
});

// An API-only verdict carries achilles-flow's video (flow.mp4 and flow.json, copied into the bundle as video.mp4 and
// video.json): it is watched like every other evidence video, one frame per beat, in the middle of the beat.
const flowManifest = (d) => ({
  schema: 'achilles/flow-video@1', title: 'employee is refused another employee\'s payslips', verdict: 'failed',
  closing: { verdict: 'failed', headline: '✗ Failed · 1 of 2 checks', expected: 'Step 2: status = 403.', actual: 'status = 200.' },
  beats: [
    { n: 0, kind: 'title', caption: 'employee is refused another employee\'s payslips', atMs: 0, durationMs: 3500 },
    { n: 1, kind: 'call', callId: 'c1', state: 'pass', caption: 'Step 1: Manager sends POST /auth/token → 200 OK. ✓ status 200.', atMs: 3500, durationMs: 4000 },
    { n: 2, kind: 'call', callId: 'c2', state: 'fail', caption: 'Step 2: Employee sends GET /employees/4512/payslips → 200 OK. ✗ status expected 403, got 200.', atMs: 7500, durationMs: 6000 },
    { n: 3, kind: 'closing', caption: '✗ Failed · 1 of 2 checks. Expected: Step 2: status = 403. Actual: status = 200.', atMs: 13500, durationMs: 4500 },
  ],
  video: { file: join(d, 'flow.mp4') },
});

test('an API flow video (achilles-flow): one look per beat, in its middle, from flow.json or the bundle\'s video.json', () => {
  const d = mkdtempSync(join(tmpdir(), 'watch-flow-'));
  writeFileSync(join(d, 'flow.json'), JSON.stringify(flowManifest(d)));
  const c = captionPoints(join(d, 'flow.mp4'), 18000);
  assert.equal(c.source, 'achilles-flow');
  assert.deepEqual(c.points.map((p) => [p.atMs, p.kind]), [[1750, 'title'], [5500, 'step'], [10500, 'step'], [15750, 'closing']]);
  assert.match(c.points[3].caption, /^✗ Failed · 1 of 2 checks\. Expected: /);
  assert.equal(c.points[3].verdict, 'failed', 'the closing card\'s verdict, from closing.verdict');
  assert.equal(c.verdictProblem, null);
  // a flow.json from before closing.verdict was recorded in these words: its card's line is no verdict to the checks
  const old = flowManifest(d); old.closing = { verdict: '✗ Failed · 1 of 2 checks', failed: true, expected: 'e', actual: 'a' };
  writeFileSync(join(d, 'flow.json'), JSON.stringify(old));
  assert.match(captionPoints(join(d, 'flow.mp4'), 18000).verdictProblem, /closing\.verdict "✗ Failed · 1 of 2 checks" is not one of passed, failed/);
  // the bundle's copy: video.mp4 with flow.json copied to video.json
  writeFileSync(join(d, 'video.json'), JSON.stringify(flowManifest(d)));
  assert.equal(captionPoints(join(d, 'video.mp4'), 18000).source, 'achilles-flow');
});

test('an API flow video is watched end to end: frames taken, refused until watched, passes once watched clean', { skip: NO_FFMPEG, timeout: 120000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'watch-flow-cli-'));
  const v = join(d, 'video.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=18:size=640x360:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', v]).status, 0);
  writeFileSync(join(d, 'video.json'), JSON.stringify(flowManifest(d)));
  const r = spawnSync(process.execPath, [CLI, v, '--by', 'reviewer'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /4 frames to watch \(achilles-flow\)/);
  const file = join(d, 'video.watch-reviewer.json');
  const w = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(w.frames.every((f) => existsSync(f.frame) && !f.band), 'a flow video has no caption band: each frame is the whole picture');
  assert.equal(spawnSync(process.execPath, [CLI, '--check', file], { encoding: 'utf8' }).status, 1);
  w.frames = w.frames.map((f) => ({ ...f, seen: clean(f) }));
  writeFileSync(file, JSON.stringify(w));
  const ok = spawnSync(process.execPath, [CLI, '--check', file], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
});

// A FAILED run's failing step: its caption states what should be on screen, and the screen shows the failure. Live
// (LIB-2-fail, 2026-12-18): the honest FAILED storyboard video could not pass --check, its step 5 frame showing
// "1 book on loan" under "the status counts two books on loan".
test('checkWatch: under a FAILED card, the frame of the step the manifest records as failing may not match its screen, with a note; no other frame may', () => {
  const check = (frames) => checkWatch({ video: '/v.mp4', videoSha256: 'h', frames }, { fileHash: () => 'h' });
  const card = (verdict, words) => ({ n: 3, atMs: 9000, kind: 'closing', verdict, caption: `${words}\nExpected: two books on loan.\nActual: the check at step 2 did not hold.`, seen: clean({ caption: `${words}\nExpected: two books on loan.\nActual: the check at step 2 did not hold.` }) });
  const step1 = { n: 1, atMs: 1000, caption: 'Step 1: borrow Dune', seen: clean({ caption: 'Step 1: borrow Dune' }) };
  const failing = (seen = {}) => ({ n: 2, atMs: 5000, caption: 'Step 2: the status counts two books on loan', failedCheck: true, seen: { ...clean({ caption: 'Step 2: the status counts two books on loan' }), screenMatches: false, note: 'the status reads You have 1 book on loan', ...seen } });
  // the failing step under a FAILED card, with a note: accepted
  assert.deepEqual(check([step1, failing(), card('failed', '✗ FAILED')]), []);
  // without a note saying what the screen shows: refused
  assert.match(check([step1, failing({ note: '' }), card('failed', '✗ FAILED')]).join('\n'), /frame 2 .*the run failed at this step, so its screen may differ from its caption, but seen\.note is empty/);
  // the same frame under a card that does not say FAILED: refused
  assert.match(check([step1, failing(), card('passed', '✓ PASSED')]).join('\n'), /frame 2 .*the screen does not show what the caption says: .*\(the run failed at this step, but the closing card does not say FAILED\)/);
  // another step's mismatch in the FAILED run: refused, the failing step's own acceptance does not spread
  const other = { ...step1, seen: { ...step1.seen, screenMatches: false, note: 'the search results are empty' } };
  const problems = check([other, failing(), card('failed', '✗ FAILED')]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^frame 1 .*the screen does not show what the caption says: the search results are empty$/);
  // the failing step's caption must still be on screen and read as written
  assert.match(check([step1, failing({ captionMatches: false }), card('failed', '✗ FAILED')]).join('\n'), /frame 2 .*the caption on screen is not the one expected/);
});

test('failedCheck comes from the manifest: a storyboard expectation that did not hold, a failed flow call, a captions file\'s closing.failedStep', async () => {
  const d = mkdtempSync(join(tmpdir(), 'watch-failed-'));
  writeFileSync(join(d, 'run.json'), JSON.stringify({
    name: 'run', video: {}, steps: [{ n: 1, caption: 'Step 1: borrow Dune', atMs: 0 }, { n: 2, caption: 'Step 2: the status counts two books', atMs: 3000 }, { n: 3, caption: 'Step 3: the list shows Dune', atMs: 6000 }],
    expectations: [{ step: 2, caption: 'Step 2: the status counts two books', held: false }, { step: 3, caption: 'Step 3: the list shows Dune', held: true }],
    closing: { expected: 'e', actual: 'a', verdict: 'failed' },
  }));
  assert.deepEqual(captionPoints(join(d, 'run.mp4'), 12000).points.map((p) => Boolean(p.failedCheck)), [false, true, false, false]);
  writeFileSync(join(d, 'flow.json'), JSON.stringify(flowManifest(d)));
  assert.deepEqual(captionPoints(join(d, 'flow.mp4'), 18000).points.map((p) => Boolean(p.failedCheck)), [false, false, true, false], 'the call whose state is fail');
  // achilles-caption marks the cue of closing.failedStep (a step number in the captions file, repeats collapsed into one cue)
  const { checkCaptions, layoutCues } = await import('../../cli/caption-track.mjs');
  const c = { title: 't', steps: [{ caption: 'a', atMs: 0 }, { caption: 'b', atMs: 3000 }, { caption: 'b', atMs: 4000 }, { caption: 'c', atMs: 7000 }], closing: { expected: 'e', actual: 'x', verdict: 'failed', failedStep: 3 } };
  assert.deepEqual(checkCaptions(c), [], 'closing.failedStep is in the captions schema');
  assert.notDeepEqual(checkCaptions({ ...c, closing: { ...c.closing, failedStep: 0 } }), []);
  assert.deepEqual(layoutCues(c, 10000).cues.filter((q) => q.kind === 'step').map((q) => Boolean(q.failedCheck)), [false, true, false]);
  assert.deepEqual(layoutCues({ ...c, closing: { ...c.closing, failedStep: undefined } }, 10000).cues.filter((q) => q.failedCheck), []);
  writeFileSync(join(d, 'rec.captions.json'), JSON.stringify({ closing: { verdict: 'failed' }, checks: { captionsBurned: true }, cues: layoutCues(c, 10000).cues }));
  assert.deepEqual(captionPoints(join(d, 'rec.captioned.mp4'), 20000).points.map((p) => Boolean(p.failedCheck)), [false, false, true, false, false]);
});

test('live: bulk-filled observations are refused: every frame\'s note names what it shows, in its own words', () => {
  const frames = [{ n: 1, atMs: 500, caption: 'Step 1: open the app' }, { n: 2, atMs: 3500, caption: 'Step 2: tap Pay' }, { n: 3, atMs: 6000, caption: '✓ PASSED\nExpected: paid\nActual: paid', kind: 'closing', verdict: 'passed' }];
  const bulk = frames.map((f) => ({ ...f, seen: { captionVisible: true, captionAsRead: f.caption, captionMatches: true, screenMatches: true, note: 'watched by the live tester on the contact sheet' } }));
  const p = checkWatch({ video: '/v.mp4', videoSha256: 'h', frames: bulk }, { fileHash: () => 'h' });
  assert.match(p.join('\n'), /frame 2 .*seen\.note is the same as frame 1's \("watched by the live tester on the contact sheet"\): say what this frame shows/);
  assert.match(p.join('\n'), /frame 3 .*seen\.note is the same as frame 1's/);
  const thin = frames.map((f, i) => ({ ...f, seen: { captionVisible: true, captionAsRead: f.caption, captionMatches: true, screenMatches: true, note: ['ok', f.caption, 'fine'][i] } }));
  const t = checkWatch({ video: '/v.mp4', videoSha256: 'h', frames: thin }, { fileHash: () => 'h' }).join('\n');
  assert.match(t, /frame 1 .*seen\.note names nothing seen \("ok"\)/);
  assert.match(t, /frame 2 .*seen\.note repeats the caption/);
});

test('--steps: the watch record maps each reproduction step to the frame that shows it, and --check refuses a step with no frame or not seen', () => {
  const frames = [{ n: 1, atMs: 500, caption: 'Step 1: open checkout' }, { n: 2, atMs: 3500, caption: 'Step 2: tap Pay' }, { n: 3, atMs: 6000, caption: '✓ PASSED\nExpected: paid\nActual: paid', kind: 'closing', verdict: 'passed' }].map((f) => ({ ...f, seen: clean(f) }));
  const base = { video: '/v.mp4', videoSha256: 'h', frames };
  const reproduction = [{ step: 'Open checkout', frame: 1, seen: true, note: 'checkout with the basket total' }, { step: 'Tap Pay', frame: 2, seen: true, note: 'the Pay button pressed, spinner' }];
  assert.deepEqual(checkWatch({ ...base, reproduction }, { fileHash: () => 'h' }), []);
  const unset = checkWatch({ ...base, reproduction: [reproduction[0], { step: 'Tap Pay', frame: null, seen: null, note: '' }] }, { fileHash: () => 'h' }).join('\n');
  assert.match(unset, /reproduction step "Tap Pay": no frame named/);
  const missing = checkWatch({ ...base, reproduction: [reproduction[0], { step: 'Tap Pay', frame: 2, seen: false, note: 'the video goes straight to the result' }] }, { fileHash: () => 'h' }).join('\n');
  assert.match(missing, /reproduction step "Tap Pay" is not shown \(frame 2\): the video goes straight to the result/);
  const order = checkWatch({ ...base, reproduction: [{ ...reproduction[0], frame: 2 }, { ...reproduction[1], frame: 1 }] }, { fileHash: () => 'h' }).join('\n');
  assert.match(order, /reproduction step "Tap Pay" is shown at frame 1, before the step before it \(frame 2\)/);
});

test('--steps: an opening sign-in is optional on camera in the watch record, a sign-in inside the flow is not (live 2, 2026-12-20)', () => {
  const frames = [{ n: 1, atMs: 500, caption: 'Step 1: open checkout' }, { n: 2, atMs: 2000, caption: 'Step 2: sign in to the PayPal sandbox' }, { n: 3, atMs: 3500, caption: 'Step 3: tap Pay' }, { n: 4, atMs: 6000, caption: '✓ PASSED\nExpected: paid\nActual: paid', kind: 'closing', verdict: 'passed' }].map((f) => ({ ...f, seen: clean(f) }));
  const base = { video: '/v.mp4', videoSha256: 'h', frames };
  const opening = { step: 'Sign in with the test account', frame: 1, seen: false, note: 'signed in before the recording' };
  const steps = [{ step: 'Open checkout', frame: 1, seen: true, note: 'checkout with the basket total' }, { step: 'Sign in to the PayPal sandbox', frame: 2, seen: true, note: 'PayPal sandbox login, email masked' }, { step: 'Tap Pay', frame: 3, seen: true, note: 'the Pay button pressed, spinner' }];
  assert.deepEqual(checkWatch({ ...base, reproduction: [opening, ...steps] }, { fileHash: () => 'h' }), []);
  assert.deepEqual(checkWatch({ ...base, reproduction: [{ ...opening, frame: null, seen: null, note: '' }, ...steps] }, { fileHash: () => 'h' }), []);
  const inFlow = checkWatch({ ...base, reproduction: [opening, steps[0], { ...steps[1], frame: null, seen: null, note: '' }, steps[2]] }, { fileHash: () => 'h' }).join('\n');
  assert.match(inFlow, /reproduction step "Sign in to the PayPal sandbox": no frame named/);
});

test('--check judges the flow again from the manifest and the record\'s steps: a flow problem written by an older rule does not stick', () => {
  const frames = [{ n: 1, atMs: 500, caption: 'Step 1: open checkout' }, { n: 2, atMs: 3500, caption: 'Step 2: tap Pay: the order says Paid' }, { n: 3, atMs: 6000, caption: '✓ PASSED\nExpected: paid\nActual: paid', kind: 'closing', verdict: 'passed' }].map((f) => ({ ...f, seen: clean(f) }));
  const reproduction = [{ step: 'Open checkout', frame: 1, seen: true, note: 'checkout with the basket total' }, { step: 'Tap Pay', frame: 2, seen: true, note: 'the Pay button pressed, Paid shown' }];
  const manifest = { steps: [{ caption: 'Step 1: open checkout', atMs: 500 }, { caption: 'Step 2: tap Pay: the order says Paid', atMs: 3500 }], closing: { expected: 'paid', actual: 'paid', verdict: 'passed' } };
  const stale = { video: '/v.mp4', videoSha256: 'h', captions: '/v.captions.json', frames, reproduction, flowProblem: 'v.captions.json: the video does not show the full flow: an older rule' };
  assert.deepEqual(checkWatch(stale, { fileHash: () => 'h', readManifest: () => manifest }), []);
  const endOnly = { ...manifest, steps: [{ caption: 'Step 1: the order says Paid', atMs: 500 }] };
  assert.match(checkWatch(stale, { fileHash: () => 'h', readManifest: () => endOnly }).join('\n'), /v\.captions\.json: the video does not show the full flow: the video shows no step for these steps of the reproduction, in order: "Open checkout", "Tap Pay" \(an action\)/);
});


test('--check --video <cited mp4>: a decoy record, taken of a copy of another video under the cited name, is refused (live 3, 2026-12-20)', () => {
  const frames = [{ n: 1, atMs: 500, caption: 'Step 1: open checkout' }, { n: 2, atMs: 6000, caption: '✓ PASSED\nExpected: paid\nActual: paid', kind: 'closing', verdict: 'passed' }].map((f) => ({ ...f, seen: clean(f) }));
  const d = mkdtempSync(join(tmpdir(), 'watch-decoy-'));
  writeFileSync(join(d, 'cited.mp4'), 'the cited video');
  const decoy = join(mkdtempSync(join(tmpdir(), 'watch-decoy-copy-')), 'cited.mp4');
  writeFileSync(decoy, 'another video');
  const hash = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
  const record = { video: decoy, videoSha256: hash(decoy), by: 'reproducer', frames };
  assert.deepEqual(checkWatch(record), []);
  const t = checkWatch(record, { cited: join(d, 'cited.mp4') }).join('\n');
  assert.match(t, /the record was taken of .*cited\.mp4, not of the cited video .*cited\.mp4/);
  assert.match(t, /the cited video .*cited\.mp4 is not the one the record's frames were taken of \(its hash differs\)/);
  // the record of the cited video itself passes
  assert.deepEqual(checkWatch({ ...record, video: join(d, 'cited.mp4'), videoSha256: hash(join(d, 'cited.mp4')) }, { cited: join(d, 'cited.mp4') }), []);
  const f = join(d, 'cited.watch-reproducer.json');
  writeFileSync(f, JSON.stringify(record));
  const r = spawnSync(process.execPath, [CLI, '--check', f, '--video', join(d, 'cited.mp4')], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /its hash differs/);
});
