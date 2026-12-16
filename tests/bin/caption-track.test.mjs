import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as captionTrack from '../../cli/caption-track.mjs';
const { buildCues, checkCaptions, toVtt } = captionTrack;
const layoutCues = (...a) => captionTrack.layoutCues(...a);

const CLI = new URL('../../cli/caption-track.mjs', import.meta.url).pathname;
const require = createRequire(import.meta.url);
const ffmpeg = (() => {
  try { const p = require('ffmpeg-static'); if (p && existsSync(p)) return p; } catch { /* absent */ }
  return spawnSync('ffmpeg', ['-version']).status === 0 ? 'ffmpeg' : undefined;
})();
const base = {
  title: 'ABC-1: PayPal is offered',
  steps: [{ caption: 'Step 1: open the app', atMs: 0 }, { caption: 'open the basket', atMs: 4000 }, { caption: 'open the basket', atMs: 5000 }, { caption: 'Step 3: open payment methods', atMs: 7000 }],
  closing: { expected: 'PayPal is offered.', actual: 'PayPal is listed.' },
};

test('captions validate; falling times and a secret in a caption are refused', () => {
  assert.deepEqual(checkCaptions(base), []);
  assert.match(checkCaptions({ ...base, steps: [{ caption: 'a', atMs: 10 }, { caption: 'b', atMs: 5 }] }).join('\n'), /earlier than the step before/);
  assert.match(checkCaptions({ ...base, steps: [{ caption: 'Sign in as ${env:USER_EMAIL}', atMs: 0 }] }).join('\n'), /never carries a secret/);
  assert.match(checkCaptions({ title: 't', steps: [{ caption: 'a', atMs: 0 }] }).join('\n'), /closing/);
});

test('cues: the title first, steps numbered and a repeat merged, Expected / Actual over the end', () => {
  // step 1 at 0: the title heads its cue, nothing is delayed
  const cues = buildCues(base, 20000);
  assert.deepEqual(cues.map((c) => [c.startMs, c.endMs]), [[0, 4000], [4000, 7000], [7000, 16000], [16000, 20000]]);
  assert.equal(cues[0].text, 'ABC-1: PayPal is offered\nRecording of the run\nStep 1: open the app');
  assert.equal(cues[1].text, 'Step 2: open the basket');
  assert.equal(cues[3].text, 'Expected: PayPal is offered.\nActual: PayPal is listed.');
  // step 1 at 3 s: the title has the screen alone first
  const late = buildCues({ ...base, steps: base.steps.map((s) => ({ ...s, atMs: s.atMs + 3000 })) }, 20000);
  assert.deepEqual(late.slice(0, 2).map((c) => [c.startMs, c.endMs, c.text.split('\n')[0]]), [[0, 3000, 'ABC-1: PayPal is offered'], [3000, 7000, 'Step 1: open the app']]);
  assert.match(buildCues({ ...base, label: 'discovery' }, 20000)[0].text, /Discovery walk \(not the run\)/);
  // a short recording: the last step keeps 1.5 s before the closing, within the recording
  const short = buildCues(base, 8000);
  assert.equal(short.at(-1).startMs, 7500, 'the closing starts no later than 0.5 s before the end');
  assert.match(toVtt(cues), /^WEBVTT\n\n1\n00:00:00\.000 --> 00:00:04\.000\nABC-1/);
  assert.ok(short.every((c) => c.endMs <= 8000 && c.endMs > c.startMs));
});

test('--check validates without ffmpeg; --help exits 0; a symlinked bin (npx) still runs', () => {
  const d = mkdtempSync(join(tmpdir(), 'cap-'));
  writeFileSync(join(d, 'c.json'), JSON.stringify(base));
  const ok = spawnSync(process.execPath, [CLI, join(d, 'c.json'), '--check'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  writeFileSync(join(d, 'bad.json'), JSON.stringify({ title: 't' }));
  assert.equal(spawnSync(process.execPath, [CLI, join(d, 'bad.json'), '--check'], { encoding: 'utf8' }).status, 2);
  symlinkSync(CLI, join(d, 'achilles-caption'));
  const h = spawnSync(process.execPath, [join(d, 'achilles-caption'), '--help'], { encoding: 'utf8' });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /caption track/);
});

test('a recording gets a default caption track and a .vtt, and its footage is unchanged', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 120000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'cap-rec-'));
  const rec = join(d, 'recording.mp4');
  // with a data stream beside the video and audio (a timecode track), as Android's screenrecord writes a metadata
  // stream: an mp4 cannot carry it over (`-map 0` fails with "Could not find tag for codec none"), so the
  // captioned copy must take the video and audio only
  const gen = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=10:size=320x240:rate=10', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '10', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-timecode', '00:00:00:00', '-write_tmcd', '1', rec], { encoding: 'utf8' });
  assert.equal(gen.status, 0, gen.stderr);
  assert.match(spawnSync(ffmpeg, ['-hide_banner', '-i', rec], { encoding: 'utf8' }).stderr, /Data: /, 'the recording has a data stream');
  writeFileSync(join(d, 'c.json'), JSON.stringify(base));
  const r = spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8', env: { ...process.env } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const m = JSON.parse(readFileSync(join(d, 'recording.captions.json'), 'utf8'));
  assert.equal(m.status, 'ok');
  assert.deepEqual(m.checks, { decoded: true, footageUnchanged: true, captionTrack: true, captionText: true, everyStepShown: true });
  assert.equal(m.warnings, undefined);
  assert.match(readFileSync(join(d, 'recording.vtt'), 'utf8'), /Step 2: open the basket/);
  // the caption text is inside the mp4
  const sub = spawnSync(ffmpeg, ['-v', 'error', '-i', join(d, 'recording.captioned.mp4'), '-map', '0:s:0', '-f', 'webvtt', '-'], { encoding: 'utf8' });
  assert.match(sub.stdout, /Expected: PayPal is offered\./);
  // never replaced without --force
  assert.equal(spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [CLI, rec, join(d, 'c.json'), '--force'], { encoding: 'utf8' }).status, 0);
});

test('a step that starts after the recording ends is not dropped silently: the manifest names it and the run fails', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 120000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'cap-late-'));
  const rec = join(d, 'recording.mp4');
  const gen = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=10:size=320x240:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rec], { encoding: 'utf8' });
  assert.equal(gen.status, 0, gen.stderr);
  writeFileSync(join(d, 'c.json'), JSON.stringify({ ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'open the basket', atMs: 20000 }] }));
  const r = spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.match(r.stdout + r.stderr, /Step 2: open the basket/);
  const m = JSON.parse(readFileSync(join(d, 'recording.captions.json'), 'utf8'));
  assert.equal(m.status, 'failed');
  assert.equal(m.checks.everyStepShown, false);
  assert.deepEqual(m.warnings, ['Step 2: open the basket starts at 20000 ms, at or after the closing caption (9500 ms): it is not shown']);
  // the footage checks themselves passed: only the step is missing
  assert.equal(m.checks.footageUnchanged, true);
});

test('a step at 20 s in a 10 s recording, or inside the closing window, is reported, never dropped silently', () => {
  const twoSteps = { ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'open the basket', atMs: 20000 }] };
  const late = layoutCues(twoSteps, 10000);
  assert.deepEqual(late.dropped, [{ text: 'Step 2: open the basket', atMs: 20000, closingStartMs: 9500 }]);
  assert.ok(!late.cues.some((c) => /open the basket/.test(c.text)));
  // the last step 0.2 s before the end: the closing starts 0.5 s before the end, so the step has no time of its own
  const closing = layoutCues({ ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'tap Pay', atMs: 9800 }] }, 10000);
  assert.deepEqual(closing.dropped.map((x) => x.text), ['Step 2: tap Pay']);
  // two different steps noted at the same moment share one cue, both shown
  const same = layoutCues({ ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'tap Pay', atMs: 3000 }, { caption: 'confirm', atMs: 3000 }] }, 20000);
  assert.deepEqual(same.dropped, []);
  assert.deepEqual(same.cues.find((c) => c.startMs === 3000), { startMs: 3000, endMs: 16000, text: 'Step 2: tap Pay\nStep 3: confirm' });
  // every step in time: nothing dropped, and buildCues gives the same cues
  assert.deepEqual(layoutCues(base, 20000).dropped, []);
  assert.deepEqual(layoutCues(base, 20000).cues, buildCues(base, 20000));
});

test('toVtt: a caption with blank lines stays one cue (blank lines collapse; CR and CRLF too)', () => {
  const cues = buildCues({ ...base, steps: [{ caption: 'open the app\n\nthen wait', atMs: 0 }, { caption: 'tap Pay\r\n\r\n  \r\nand confirm', atMs: 4000 }], closing: { expected: 'paid\n\n', actual: 'paid\rok' } }, 20000);
  const vtt = toVtt(cues);
  const blocks = vtt.trimEnd().split('\n\n');
  assert.equal(blocks.length, cues.length + 1, `one block per cue after the header:\n${vtt}`);
  assert.match(vtt, /Step 1: open the app\nthen wait\n/);
  assert.match(vtt, /Step 2: tap Pay\nand confirm\n/);
  assert.ok(!vtt.includes('\r'));
});

test('a secret placeholder in the closing expected or actual is refused, as in a caption or the title', () => {
  assert.match(checkCaptions({ ...base, closing: { expected: 'Signed in as ${env:USER_EMAIL}', actual: 'ok' } }).join('\n'), /\/closing\/expected uses \$\{env:/);
  assert.match(checkCaptions({ ...base, closing: { expected: 'ok', actual: 'token ${env:API_TOKEN} rejected' } }).join('\n'), /\/closing\/actual uses \$\{env:/);
  assert.match(checkCaptions({ ...base, title: 'as ${env:USER}' }).join('\n'), /\/title uses \$\{env:/);
});

test('ANSI colour codes (a Playwright error message) are stripped from every caption', () => {
  const red = '\u001b[31mExpected\u001b[39m: \u001b[32m"Paid"\u001b[39m \u001b[2mReceived\u001b[22m';
  const cues = buildCues({ ...base, title: '\u001b[1mABC-1\u001b[22m', steps: [{ caption: '\u001b[33mopen\u001b[39m the app', atMs: 0 }], closing: { expected: 'paid', actual: red } }, 20000);
  const text = cues.map((c) => c.text).join('\n');
  assert.ok(!text.includes('\u001b'), text);
  assert.match(text, /Actual: Expected: "Paid" Received/);
  assert.match(text, /^ABC-1\n/);
  assert.match(text, /Step 1: open the app/);
});

// In WebVTT cue text '<' opens a tag and '&' an entity: unescaped, "tap <Pay> & confirm" lost its words in every player.
test('toVtt escapes <, > and & so caption text reaches the player as written', () => {
  const cues = buildCues({ ...base, steps: [{ caption: 'tap <Pay> & confirm', atMs: 0 }, { caption: 'total < 100 and a<b --> c', atMs: 4000 }], closing: { expected: 'Received: <div class=x>', actual: 'Fish &amp; chips' } }, 20000);
  const vtt = toVtt(cues);
  assert.match(vtt, /Step 1: tap &lt;Pay&gt; &amp; confirm\n/);
  assert.match(vtt, /Step 2: total &lt; 100 and a&lt;b --&gt; c\n/);
  assert.match(vtt, /Expected: Received: &lt;div class=x&gt;\nActual: Fish &amp;amp; chips\n/);
  // the only '-->' left is the timing line's
  assert.equal(vtt.match(/-->/g).length, cues.length);
});

test('the text in the captioned mp4 reads back exactly as written', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 120000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'cap-esc-'));
  const rec = join(d, 'recording.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=10:size=320x240:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rec], { encoding: 'utf8' }).status, 0);
  writeFileSync(join(d, 'c.json'), JSON.stringify({ ...base, steps: [{ caption: 'tap <Pay> & confirm', atMs: 0 }, { caption: 'send {"id": 1} to C:\\New\\name', atMs: 3000 }], closing: { expected: 'price < 10', actual: 'Fish &amp; chips' } }));
  const r = spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const srt = spawnSync(ffmpeg, ['-v', 'error', '-i', join(d, 'recording.captioned.mp4'), '-map', '0:s:0', '-f', 'srt', '-'], { encoding: 'utf8' }).stdout;
  assert.match(srt, /Step 1: tap <Pay> & confirm/);
  assert.match(srt, /Expected: price < 10/);
  assert.match(srt, /Actual: Fish &amp; chips/);
  // ffmpeg's mov_text path keeps ASS escapes for { } and \, so the track carries look-alikes (the .vtt keeps the text)
  assert.match(srt, /Step 2: send ｛"id": 1｝ to C:⧵New⧵name/);
  assert.ok(!/\\\{|\u2060/.test(srt), 'no ASS escape left in the track');
  assert.match(readFileSync(join(d, 'recording.vtt'), 'utf8'), /Step 2: send \{"id": 1\} to C:\\New\\name/);
  const m = JSON.parse(readFileSync(join(d, 'recording.captions.json'), 'utf8'));
  assert.equal(m.checks.captionText, true, 'the track reads back as the cues say');
});

// A device recording's variable frame rate makes the decoder warn about the original itself: the check fails only on
// problems the captioned copy adds, and names the inherited ones in decodeNotes.
test('decoder warnings the original recording already has do not fail the decode check', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 120000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'cap-vfr-'));
  const rec = join(d, 'recording.mp4');
  const gen = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=6:size=320x240:rate=30', '-vf', "setpts='if(between(N,60,62),PTS-STARTPTS+40,PTS-STARTPTS)'", '-fps_mode', 'passthrough', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rec], { encoding: 'utf8' });
  assert.equal(gen.status, 0, gen.stderr);
  const own = spawnSync(ffmpeg, ['-v', 'error', '-i', rec, '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  assert.ok(own.trim(), 'the original itself makes the decoder warn');
  writeFileSync(join(d, 'c.json'), JSON.stringify({ ...base, steps: [{ caption: 'open the app', atMs: 0 }] }));
  const r = spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8' });
  const m = JSON.parse(readFileSync(join(d, 'recording.captions.json'), 'utf8'));
  assert.equal(m.checks.decoded, true, JSON.stringify(m.decodeNotes));
  assert.ok(Array.isArray(m.decodeNotes) && m.decodeNotes.length > 0, 'the inherited warnings are named');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});

// The closing caption starts at the latest 0.5 s before the end: a last step just before it got a cue of a few ms,
// shown in no readable way, and counted as shown.
test('a step the closing caption cuts to less than half a second is reported, not counted as shown', () => {
  for (const at of [9400, 9499]) {
    const r = layoutCues({ ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'tap Pay', atMs: at }] }, 10000);
    assert.deepEqual(r.dropped.map((x) => [x.text, x.atMs]), [['Step 2: tap Pay', at]], `step at ${at} ms`);
  }
  // quick steps in the middle of a run are fine: the next step, not the closing, ends them
  const quick = layoutCues({ ...base, steps: [{ caption: 'tap A', atMs: 0 }, { caption: 'tap B', atMs: 3000 }, { caption: 'tap C', atMs: 3200 }] }, 20000);
  assert.deepEqual(quick.dropped, []);
});

test('numbering: only "Step <n>" counts as already numbered; a repeat is judged on the cleaned caption', () => {
  const cues = buildCues({ ...base, steps: [{ caption: 'step back to the home screen', atMs: 0 }, { caption: 'Step 2: open settings', atMs: 4000 }, { caption: '\u001b[1mStep 2: open settings\u001b[22m', atMs: 5000 }] }, 20000);
  assert.match(cues[0].text, /\nStep 1: step back to the home screen$/);
  assert.equal(cues[1].text, 'Step 2: open settings');
  assert.equal(cues.length, 3, 'the repeat, differing only in colour codes, continues its cue');
});

test('step 1 starting after the end of a short recording is reported even when the title shares its cue', () => {
  const r = layoutCues({ ...base, steps: [{ caption: 'open', atMs: 2400 }] }, 2000);
  assert.deepEqual(r.dropped.map((x) => x.text), ['Step 1: open']);
});
