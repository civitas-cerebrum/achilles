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
  assert.match(h.stdout, /band drawn below its footage/);
});

test('a recording gets its captions drawn in a band below the footage, a .vtt, and every frame kept', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 120000 }, () => {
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
  assert.deepEqual(m.checks, { decoded: true, footageKept: true, captionsBurned: true, everyStepShown: true });
  assert.equal(m.warnings, undefined);
  assert.ok(m.footage.psnr >= 35, `footage matches the original (${m.footage.psnr} dB)`);
  assert.equal(m.footage.framesBelow, 0);
  assert.ok(Math.abs(m.footage.durationMs - m.durationMs) <= 250, 'as long as the original');
  assert.match(readFileSync(join(d, 'recording.vtt'), 'utf8'), /Step 2: open the basket/);
  // the band is under the footage: the captioned video is taller by the band, as wide, and has no caption track
  const info = spawnSync(ffmpeg, ['-hide_banner', '-i', join(d, 'recording.captioned.mp4')], { encoding: 'utf8' }).stderr;
  assert.match(info, new RegExp(`Video: h264[^\\n]*, 320x${240 + m.band.height}`));
  assert.ok(!/Subtitle:/.test(info), 'no caption track: the captions are in the picture');
  assert.match(info, /Audio:/, 'the audio is carried over');
  assert.equal(m.band.top, 240);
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
  assert.equal(m.checks.footageKept, true);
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

test('caption text is drawn as written: ASS syntax in a caption ({ } \\) becomes look-alikes, the .vtt keeps it', () => {
  const cues = [{ startMs: 0, endMs: 3000, text: 'Step 1: tap <Pay> & confirm' }, { startMs: 3000, endMs: 6000, text: 'Step 2: send {"id": 1} to C:\\New\\name\nsecond line' }];
  const band = captionTrack.bandFor(cues, { width: 1080, height: 2400 });
  const ass = captionTrack.toAss(cues, { width: 1080, height: 2400 }, band);
  assert.match(ass, /PlayResX: 1080\nPlayResY: \d+/);
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:03\.00,Cap,Step 1: tap <Pay> & confirm/);
  // '{' would open an override block and '\\' an escape: never in the drawn text; a line break is \N
  assert.match(ass, /Step 2: send ｛"id": 1｝ to C:⧵New⧵name\\Nsecond line/);
  // the style puts the text under the footage: top-centred, its margin below the 2400 px frame
  assert.match(ass, new RegExp(`Style: Cap,Arial,${band.fontSize},.*,8,${band.margin},${band.margin},${2400 + band.margin},`));
  assert.equal(band.height % 2, 0, 'an even band, for yuv420p');
});

test('the band is as tall as the longest cue wraps at the video width', () => {
  const short = captionTrack.bandFor([{ text: 'Step 1: open the app' }], { width: 1080 });
  const long = captionTrack.bandFor([{ text: 'Step 1: open the app' }, { text: `Expected: ${'a long expected result '.repeat(8)}\nActual: ${'what happened '.repeat(6)}` }], { width: 1080 });
  assert.equal(short.lines, 1);
  assert.ok(long.lines >= 5, `the long cue wraps (${long.lines} lines)`);
  assert.ok(long.height > short.height);
});

test('a band with no text in it is caught: captionsBurned reads the pixels, not the exit code', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 120000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'cap-ink-'));
  const blank = join(d, 'blank.mp4');
  // the footage padded with an empty black band, as libass leaves it when it finds no font
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=10', '-vf', 'pad=320:300:0:0:black', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', blank]).status, 0);
  assert.equal(captionTrack.bandInked(ffmpeg, blank, { width: 320, height: 240 }, { height: 60 }, 1.5), false);
  const inked = join(d, 'inked.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=10', '-vf', 'pad=320:300:0:0:black,drawbox=x=40:y=255:w=240:h=20:color=white:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', inked]).status, 0);
  assert.equal(captionTrack.bandInked(ffmpeg, inked, { width: 320, height: 240 }, { height: 60 }, 1.5), true);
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
  // the constant-rate copy has none of the original's timestamp warnings; any it has are named
  assert.ok(m.decodeNotes === undefined || m.decodeNotes.length > 0);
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

// A phone sends no frames while its screen is still: a live Pixel 7 recording (2026-12-18) had a step whose 1.3 s
// held two frames, then nothing for 2.4 s. Captions drawn on those frames changed only with the screen (a step's
// caption late, or never shown), the encoder snapped frame times to a guessed rate (588 of 1043 frames moved), and
// the mp4 ended 3 s early, cutting the closing caption. The captioned copy is written at a constant rate instead.
test('a variable-rate recording with a long still stretch: captions on time, the video as long, the footage kept', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 180000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'cap-vfr-still-'));
  const rec = join(d, 'recording.mp4');
  // 10 fps for 3 s, then one frame held 5 s (a still screen), then 10 fps for 2 s
  const parts = [
    ['testsrc=duration=3:size=320x240:rate=10', 'a.mp4'],
    ['testsrc2=duration=0.1:size=320x240:rate=10', 'b.mp4'],
    ['testsrc=duration=2:size=320x240:rate=10', 'c.mp4'],
  ];
  for (const [src, f] of parts) assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', src, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(d, f)]).status, 0);
  writeFileSync(join(d, 'list.txt'), "file 'a.mp4'\nfile 'b.mp4'\nduration 5\nfile 'c.mp4'\n");
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'concat', '-safe', '0', '-i', join(d, 'list.txt'), '-fps_mode', 'passthrough', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rec]).status, 0);
  // step 2 starts in the middle of the still stretch, where the recording has no frame at all
  writeFileSync(join(d, 'c.json'), JSON.stringify({ ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'read the screen', atMs: 4500 }, { caption: 'go on', atMs: 8200 }] }));
  const r = spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const m = JSON.parse(readFileSync(join(d, 'recording.captions.json'), 'utf8'));
  assert.deepEqual(m.checks, { decoded: true, footageKept: true, captionsBurned: true, everyStepShown: true });
  assert.ok(Math.abs(m.footage.durationMs - m.durationMs) <= 250, `as long as the original (${m.footage.durationMs} of ${m.durationMs} ms)`);
  // step 2's caption is drawn during the still stretch: its cue starts at 4.5 s, mid-still, and shows from there
  const cue = m.cues.find((q) => /Step 2: read the screen/.test(q.text));
  assert.equal(cue.startMs, 4500);
  assert.ok(captionTrack.bandInked(ffmpeg, join(d, 'recording.captioned.mp4'), { width: 320, height: 240 }, m.band, 4.7), 'step 2 is on screen 0.2 s after it starts, with no new phone frame');
});

