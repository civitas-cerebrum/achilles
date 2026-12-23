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
  closing: { expected: 'PayPal is offered.', actual: 'PayPal is listed.', verdict: 'passed' },
};

test('captions validate; falling times and a secret in a caption are refused', () => {
  assert.deepEqual(checkCaptions(base), []);
  assert.match(checkCaptions({ ...base, steps: [{ caption: 'a', atMs: 10 }, { caption: 'b', atMs: 5 }] }).join('\n'), /earlier than the step before/);
  assert.match(checkCaptions({ ...base, steps: [{ caption: 'Sign in as ${env:USER_EMAIL}', atMs: 0 }] }).join('\n'), /never carries a secret/);
  assert.match(checkCaptions({ title: 't', steps: [{ caption: 'a', atMs: 0 }] }).join('\n'), /closing/);
});

test('cues: a title card, the steps numbered and a repeat merged under the footage, a closing card after it', () => {
  // the cards are added around the footage: a 20 s recording becomes 2.5 s of title, 20 s of footage, 4 s of closing
  const r = layoutCues(base, 20000);
  assert.deepEqual(r.cues.map((c) => [c.kind, c.startMs, c.endMs]), [['title', 0, 2500], ['step', 2500, 6500], ['step', 6500, 9500], ['step', 9500, 22500], ['closing', 22500, 26500]]);
  assert.deepEqual([r.titleMs, r.footageStartMs, r.footageEndMs, r.closingMs, r.totalMs], [2500, 2500, 22500, 4000, 26500]);
  assert.equal(r.cues[0].text, 'ABC-1: PayPal is offered\nRecording of the run');
  assert.equal(r.cues[1].text, 'Step 1: open the app');
  assert.equal(r.cues[2].text, 'Step 2: open the basket', 'the repeat at 5 s continues its cue');
  // the verdict first, on a line of its own, then Expected and Actual
  assert.equal(r.cues.at(-1).text, '✓ PASSED\nExpected: PayPal is offered.\nActual: PayPal is listed.');
  assert.equal(r.cues.at(-1).verdict, 'passed');
  assert.match(buildCues({ ...base, label: 'discovery' }, 20000)[0].text, /Discovery walk \(not the run\)/);
  // step 1 at 3 s: the footage before it is labelled as setup, in grey, not left under the title
  const late = layoutCues({ ...base, steps: base.steps.map((s) => ({ ...s, atMs: s.atMs + 3000 })) }, 20000);
  assert.deepEqual(late.cues.slice(0, 3).map((c) => [c.kind, c.startMs, c.endMs]), [['title', 0, 2500], ['setup', 2500, 5500], ['step', 5500, 9500]]);
  assert.equal(late.cues[1].text, captionTrack.SETUP_TEXT);
  // a long title and a long closing are held longer, for their reading time
  const wordy = layoutCues({ ...base, title: 'word '.repeat(20), closing: { expected: 'word '.repeat(20), actual: 'word '.repeat(20) } }, 20000);
  assert.equal(wordy.titleMs, 400 + 20 * 300);
  // the closing card is read at 250 ms a word (a card has nothing else to watch), plus 400 ms
  assert.equal(wordy.closingMs, 400 + 40 * 250);
  // the verdict's words are read too: "DEFECT REPRODUCED" adds two
  const reproduced = layoutCues({ ...base, closing: { expected: 'word '.repeat(20), actual: 'word '.repeat(20), verdict: 'reproduced' } }, 20000);
  assert.equal(reproduced.closingMs, 400 + 42 * 250);
  assert.match(reproduced.cues.at(-1).text, /^✗ DEFECT REPRODUCED\nExpected: /);
  assert.match(toVtt(r.cues), /^WEBVTT\n\n1\n00:00:00\.000 --> 00:00:02\.500\nABC-1/);
});

test('the closing card is held at most 12 s: a long Expected and Actual are shortened on the card, kept whole in the .vtt', () => {
  assert.equal(captionTrack.CLOSING_MAX_WORDS, 58, 'what 15 s reads at 250 ms a word, after 400 ms');
  // the live closing (Pixel 7, 2026-12-18): 28 + 21 words were held 20.8 s at 400 ms a word; now 12 s, and every
  // word drawn (cut to 46, it lost "on the screen mentions Braintree", the clause the test is named for)
  const expected = '"Your payment methods" lists Pay by Bank app (its bank), Credit or Debit card (brand and last four digits) and PayPal (masked account); no text on the screen mentions Braintree';
  const actual = 'Pay by Bank app, Credit or Debit card and PayPal listed with their details, the PayPal account masked; no Braintree text';
  const live = layoutCues({ ...base, closing: { expected, actual } }, 20000);
  assert.equal(live.closingMs, captionTrack.CLOSING_MAX_MS);
  assert.equal(live.cues.at(-1).text, `Expected: ${expected}\nActual: ${actual}`);
  assert.equal(live.cues.at(-1).cardText, undefined, 'nothing cut');
  // a longer Expected: the shorter Actual (21 words) is kept whole, the Expected gets the other 37 and ends in "…"
  const longer = `${expected} ${'and more words to read '.repeat(3)}`.trim();
  const cut = layoutCues({ ...base, closing: { expected: longer, actual } }, 20000);
  assert.equal(cut.closingMs, captionTrack.CLOSING_MAX_MS);
  assert.equal(cut.cues.at(-1).text, `Expected: ${longer}\nActual: ${actual}`, 'the cue keeps the full texts');
  assert.equal(cut.cues.at(-1).cardText, `Expected: ${longer.split(' ').slice(0, 37).join(' ')}…\nActual: ${actual}`);
  assert.match(toVtt(cut.cues), /words to read\nActual: Pay by Bank/, 'the .vtt carries the full text');
  // both long: each keeps half; a very long Actual (a failure message) never holds the card past the cap
  const both = captionTrack.closingOnCard('e '.repeat(60), 'a '.repeat(60));
  assert.deepEqual([both.expected.split(' ').length, both.actual.split(' ').length, both.cut], [29, 29, true]);
  const failure = layoutCues({ ...base, closing: { expected: 'paid', actual: `failed: ${'word '.repeat(200)}` } }, 20000);
  assert.equal(failure.closingMs, captionTrack.CLOSING_MAX_MS);
  assert.match(failure.cues.at(-1).cardText, /^Expected: paid\nActual: failed: (word ){55}word…$/);
  // short texts are not touched: no cardText, the hold at least closingMs
  assert.equal(layoutCues(base, 20000).cues.at(-1).cardText, undefined);
  assert.equal(layoutCues(base, 20000).closingMs, 4000);
  // an explicit closingMs is a floor the author asked for, even above the cap
  assert.equal(layoutCues({ ...base, closingMs: 15000 }, 20000).closingMs, 15000);
});

test('--check validates without ffmpeg; --help exits 0; a symlinked bin (npx) still runs', () => {
  const d = mkdtempSync(join(tmpdir(), 'cap-'));
  writeFileSync(join(d, 'c.json'), JSON.stringify(base));
  const ok = spawnSync(process.execPath, [CLI, join(d, 'c.json'), '--check'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /valid captions, 4 steps, verdict passed/);
  writeFileSync(join(d, 'bad.json'), JSON.stringify({ title: 't' }));
  assert.equal(spawnSync(process.execPath, [CLI, join(d, 'bad.json'), '--check'], { encoding: 'utf8' }).status, 2);
  // valid, but a closing with no verdict is not evidence: exit 1, saying what to record
  writeFileSync(join(d, 'nov.json'), JSON.stringify({ ...base, closing: { expected: 'e', actual: 'a' } }));
  const nov = spawnSync(process.execPath, [CLI, join(d, 'nov.json'), '--check'], { encoding: 'utf8' });
  assert.equal(nov.status, 1, nov.stdout);
  assert.match(nov.stderr, /not evidence:\n  - \/closing\/verdict is missing: the closing card would show no verdict/);
  // an unknown verdict is a bad file
  writeFileSync(join(d, 'odd.json'), JSON.stringify({ ...base, closing: { ...base.closing, verdict: 'ok' } }));
  assert.equal(spawnSync(process.execPath, [CLI, join(d, 'odd.json'), '--check'], { encoding: 'utf8' }).status, 2);
  symlinkSync(CLI, join(d, 'achilles-caption'));
  const h = spawnSync(process.execPath, [join(d, 'achilles-caption'), '--help'], { encoding: 'utf8' });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /band drawn below its footage/);
});

test('a recording becomes title card, footage with the strip under it, closing card; a .vtt; the footage kept', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 120000 }, () => {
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
  assert.deepEqual(m.checks, { decoded: true, footageKept: true, captionsBurned: true, textFits: true, noSubtitleTrack: true, everyStepShown: true, everyStepReadable: true, verdictShown: true, fullFlow: true });
  assert.equal(m.warnings, undefined);
  assert.ok(m.footage.psnr >= 35, `footage matches the original (${m.footage.psnr} dB)`);
  assert.equal(m.footage.framesBelow, 0);
  // the video is the title card, then the footage, then the closing card
  assert.deepEqual(m.layout, { titleMs: 2500, footageStartMs: 2500, footageEndMs: 12500, closingMs: 4000, totalMs: 16500 });
  assert.ok(Math.abs(m.footage.durationMs - m.layout.totalMs) <= 250, `as long as the cards and the footage (${m.footage.durationMs} ms)`);
  assert.match(readFileSync(join(d, 'recording.vtt'), 'utf8'), /Step 2: open the basket/);
  // the cards are navy (achilles-video's #111827) with text on them; the footage section shows the footage
  const px = (t, crop) => spawnSync(ffmpeg, ['-v', 'error', '-ss', String(t), '-i', join(d, 'recording.captioned.mp4'), '-frames:v', '1', '-vf', `crop=${crop},format=rgb24`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 }).stdout;
  const corner = px(1.2, '8:8:0:0');
  assert.ok(Math.abs(corner[0] - 0x11) <= 6 && Math.abs(corner[1] - 0x18) <= 6 && Math.abs(corner[2] - 0x27) <= 6, `the title card is navy (${[...corner.subarray(0, 3)]})`);
  assert.ok(captionTrack.cardInked(ffmpeg, join(d, 'recording.captioned.mp4'), { width: 320, height: 240 }, m.band, 1.2), 'the title is on its card');
  assert.ok(captionTrack.cardInked(ffmpeg, join(d, 'recording.captioned.mp4'), { width: 320, height: 240 }, m.band, 14.5), 'Expected and Actual are on the closing card');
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
  assert.deepEqual(m.warnings, ['Step 2: open the basket starts at 20000 ms, at or after the end of the recording (10000 ms): it is not shown']);
  // the footage checks themselves passed: only the step is missing
  assert.equal(m.checks.footageKept, true);
});

test('a step at 20 s in a 10 s recording, or in its last half second, is reported, never dropped silently', () => {
  const twoSteps = { ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'open the basket', atMs: 20000 }] };
  const late = layoutCues(twoSteps, 10000);
  assert.deepEqual(late.dropped, [{ text: 'Step 2: open the basket', atMs: 20000, endMs: 10000 }]);
  assert.ok(!late.cues.some((c) => /open the basket/.test(c.text)));
  // the last step 0.2 s before the end has no readable time of its own
  const end = layoutCues({ ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'tap Pay', atMs: 9800 }] }, 10000);
  assert.deepEqual(end.dropped.map((x) => x.text), ['Step 2: tap Pay']);
  // two different steps noted at the same moment share one cue, both shown
  const same = layoutCues({ ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'tap Pay', atMs: 3000 }, { caption: 'confirm', atMs: 3000 }] }, 20000);
  assert.deepEqual(same.dropped, []);
  assert.deepEqual(same.cues.find((c) => c.startMs === 2500 + 3000), { kind: 'step', startMs: 5500, endMs: 22500, text: 'Step 2: tap Pay\nStep 3: confirm' });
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
  const cues = [{ kind: 'step', startMs: 0, endMs: 3000, text: 'Step 1: tap <Pay> & confirm' }, { kind: 'step', startMs: 3000, endMs: 6000, text: 'Step 2: send {"id": 1} to C:\\New\\name\nsecond line' }];
  const band = captionTrack.bandFor(cues, { width: 1080, height: 2400 });
  const ass = captionTrack.toAss(cues, { width: 1080, height: 2400 }, band);
  assert.match(ass, /PlayResX: 1080\nPlayResY: \d+/);
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:03\.00,Step,\{\\an5\\pos\(540,\d+\)\}Step 1: tap <Pay> & confirm/);
  // '{' would open an override block and '\\' an escape: never in the drawn text; a line break is \N
  assert.match(ass, /Step 2: send ｛"id": 1｝ to C:⧵New⧵name\\Nsecond line/);
  // the step style puts the text in the strip: top-centred, its margin below the 2400 px frame
  assert.match(ass, new RegExp(`Style: Step,Arial,${band.fontSize},.*,8,${band.margin},${band.margin},${2400 + band.margin},`));
  assert.equal(band.height % 2, 0, 'an even band, for yuv420p');
});

test('the title and closing cards are drawn in achilles-video\'s style: title bold white over grey; the verdict first, then EXPECTED grey, ACTUAL in the verdict\'s colour', () => {
  const size = { width: 1080, height: 2400 };
  const { cues } = layoutCues(base, 20000);
  const ass = captionTrack.toAss(cues, size, captionTrack.bandFor(cues, size));
  const line = (kind) => ass.split('\n').find((l) => l.startsWith('Dialogue:') && l.includes(`,${kind},`));
  assert.match(line('Title'), /\{\\b1[^}]*\}ABC-1: PayPal is offered\\N\\N\{\\b0[^}]*\\c&H00DBD5D1&\}Recording of the run/);
  // a passed run: a large green check and PASSED first, EXPECTED grey, ACTUAL green (never red on a pass)
  assert.match(line('Closing'), /^Dialogue: [^,]+,[^,]+,[^,]+,Closing,\{\\fs(\d+)\\c&H00ACEF86&\\p1[^}]*\}m [\d ml]+\{\\p0\} PASSED\\N\\N\{[^}]*\\c&H00DBD5D1&\}EXPECTED.*PayPal is offered\.\\N\\N\{[^}]*\\c&H00ACEF86&\}ACTUAL.*PayPal is listed\./);
  assert.ok(!line('Closing').includes('A5A5FC'), 'no red on a passed card');
  assert.match(ass, /Style: Title,Arial,\d+,[^,]+,[^,]+,[^,]+,1,0,5,/, 'the title centred on the card');
  // the closing card bold and centred like the title card, its text never switched back to regular weight
  assert.match(ass, /Style: Closing,Arial,\d+,&H00FFFFFF,[^,]+,[^,]+,1,0,5,/, 'the closing bold and centred');
  assert.ok(!/\\b0/.test(line('Closing')), 'no regular-weight text on the closing card');
  assert.match(line('Closing'), new RegExp(`\\\\fs${Math.round(26 * 1080 / 412)}\\\\c&H00FFFFFF&\\}PayPal is offered`), 'Expected at 26 css px');
  // the strip's captions are bold white, as the web caption, the setup line too; centred over the footage
  assert.match(ass, /Style: Step,Arial,\d+,&H00FFFFFF,[^,]+,[^,]+,1,0,8,/);
  assert.match(ass, /Style: Setup,Arial,\d+,&H00FFFFFF,[^,]+,[^,]+,1,0,8,/);
});

test('the closing card draws the shortened text, and its text shrinks only when it would not fit the card', () => {
  const size = { width: 1080, height: 2400 };
  const long = layoutCues({ ...base, closing: { expected: 'e '.repeat(60), actual: 'a '.repeat(60) } }, 20000).cues;
  const ass = captionTrack.toAss(long, size, captionTrack.bandFor(long, size));
  const closing = ass.split('\n').find((l) => l.includes(',Closing,'));
  assert.equal((closing.match(/\be\b/g) ?? []).length, 29, 'the card shows the shortened Expected');
  assert.match(closing, /e…\\N\\N/);
  const band = captionTrack.bandFor(long, size);
  assert.equal(captionTrack.closingFontSize(long.at(-1), size, band), Math.round(26 * 1080 / 412), 'a phone card fits at full size');
  // a landscape recording: the same text at 26 css px would overflow the card's height, so it is drawn smaller
  const wide = { width: 2400, height: 1080 };
  const longest = { kind: 'closing', text: `Expected: ${'expected word '.repeat(29)}\nActual: ${'actual word '.repeat(29)}` };
  assert.ok(captionTrack.closingFontSize(longest, wide, { height: 60 }) < Math.round(26 * 1080 / 412));
});

test('the strip is as tall as the longest step wraps at the video width; the cards never size it', () => {
  const short = captionTrack.bandFor([{ kind: 'step', text: 'Step 1: open the app' }], { width: 1080 });
  const long = captionTrack.bandFor([{ kind: 'step', text: 'Step 1: open the app' }, { kind: 'step', text: `Step 2: ${'a long step caption '.repeat(8)}` }], { width: 1080 });
  const cards = captionTrack.bandFor([{ kind: 'step', text: 'Step 1: open the app' }, { kind: 'title', text: 'a long title '.repeat(20) }, { kind: 'closing', text: `Expected: ${'a long expected result '.repeat(8)}` }], { width: 1080 });
  assert.equal(short.lines, 1);
  assert.ok(long.lines >= 3, `the long step wraps (${long.lines} lines)`);
  assert.ok(long.height > short.height);
  assert.equal(cards.height, short.height);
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
  writeFileSync(join(d, 'c.json'), JSON.stringify({ ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'tap Pay; the order shows Paid', atMs: 3000 }] }));
  const r = spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8' });
  const m = JSON.parse(readFileSync(join(d, 'recording.captions.json'), 'utf8'));
  assert.equal(m.checks.decoded, true, JSON.stringify(m.decodeNotes));
  // the constant-rate copy has none of the original's timestamp warnings; any it has are named
  assert.ok(m.decodeNotes === undefined || m.decodeNotes.length > 0);
  assert.equal(r.status, 0, r.stderr + r.stdout);
});

// The closing caption starts at the latest 0.5 s before the end: a last step just before it got a cue of a few ms,
// shown in no readable way, and counted as shown.
test('a step the end of the recording cuts to less than half a second is reported, not counted as shown', () => {
  for (const at of [9600, 9999]) {
    const r = layoutCues({ ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'tap Pay', atMs: at }] }, 10000);
    assert.deepEqual(r.dropped.map((x) => [x.text, x.atMs]), [['Step 2: tap Pay', at]], `step at ${at} ms`);
  }
  // the closing card no longer takes the end of the footage: a step 0.6 s before the end is shown
  assert.deepEqual(layoutCues({ ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'tap Pay', atMs: 9400 }] }, 10000).dropped, []);
  // quick steps in the middle of a run are fine: the next step ends them
  const quick = layoutCues({ ...base, steps: [{ caption: 'tap A', atMs: 0 }, { caption: 'tap B', atMs: 3000 }, { caption: 'tap C', atMs: 3200 }] }, 20000);
  assert.deepEqual(quick.dropped, []);
});

test('numbering: only "Step <n>" counts as already numbered; a repeat is judged on the cleaned caption', () => {
  const cues = buildCues({ ...base, steps: [{ caption: 'step back to the home screen', atMs: 0 }, { caption: 'Step 2: open settings', atMs: 4000 }, { caption: '\u001b[1mStep 2: open settings\u001b[22m', atMs: 5000 }] }, 20000);
  assert.equal(cues[1].text, 'Step 1: step back to the home screen');
  assert.equal(cues[2].text, 'Step 2: open settings');
  assert.equal(cues.length, 4, 'title, two steps, closing: the repeat, differing only in colour codes, continues its cue');
});

test('step 1 starting after the end of a short recording is reported', () => {
  const r = layoutCues({ ...base, steps: [{ caption: 'open', atMs: 2400 }] }, 2000);
  assert.deepEqual(r.dropped.map((x) => x.text), ['Step 1: open']);
});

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
  assert.deepEqual(m.checks, { decoded: true, footageKept: true, captionsBurned: true, textFits: true, noSubtitleTrack: true, everyStepShown: true, everyStepReadable: true, verdictShown: true, fullFlow: true });
  assert.ok(Math.abs(m.footage.durationMs - m.layout.totalMs) <= 250, `as long as the cards and the original (${m.footage.durationMs} of ${m.layout.totalMs} ms)`);
  // step 2's caption is drawn during the still stretch: its cue starts 4.5 s into the footage, mid-still, and shows from there
  const cue = m.cues.find((q) => /Step 2: read the screen/.test(q.text));
  assert.equal(cue.startMs, m.layout.footageStartMs + 4500);
  assert.ok(captionTrack.bandInked(ffmpeg, join(d, 'recording.captioned.mp4'), { width: 320, height: 240 }, m.band, (cue.startMs + 200) / 1000), 'step 2 is on screen 0.2 s after it starts, with no new phone frame');
});


// A live device run (2026-12-18): the fixture's caption() only noted each step's start, and the test acted at once,
// so steps 1 and 2 were on screen 1.4 s and 1.25 s; every check passed. A storyboard video holds each caption for its
// reading time; a device recording must too, and a step shown for less fails the evidence.
test('a step on screen for less than its reading time is reported and fails everyStepReadable; one held long enough passes', () => {
  assert.equal(captionTrack.readingMs('Step 2: Each saved method shows its label and its details'), 400 + 11 * 400);
  assert.equal(captionTrack.readingMs('tap Pay'), 2000, 'at least 2 s');
  const quick = layoutCues({ ...base, steps: [{ caption: 'Open "Select payment method" from checkout', atMs: 0 }, { caption: 'Each saved method shows its label and its details', atMs: 1400 }, { caption: 'Nothing on the screen mentions Braintree', atMs: 2650 }] }, 20000);
  assert.deepEqual(quick.hurried.map((x) => [x.text, x.shownMs, x.needMs]), [
    ['Step 1: Open "Select payment method" from checkout', 1400, 2800],
    ['Step 2: Each saved method shows its label and its details', 1250, 4000],
  ]);
  // held as caption() now holds them: each for its reading time, then the step's action
  const held = layoutCues({ ...base, steps: [{ caption: 'Open "Select payment method" from checkout', atMs: 0 }, { caption: 'Each saved method shows its label and its details', atMs: 2800 + 600 }, { caption: 'Nothing on the screen mentions Braintree', atMs: 3400 + 4000 + 500 }] }, 20000);
  assert.deepEqual(held.hurried, []);
  // two captions noted at once share a cue, which needs both reading times
  const pair = layoutCues({ ...base, steps: [{ caption: 'tap A', atMs: 0 }, { caption: 'tap B', atMs: 0 }, { caption: 'tap C', atMs: 3000 }] }, 20000);
  assert.equal(pair.hurried.length, 1);
});

// A live run (2026-12-18): the test's last step started 0.5 s before the file ended, though the recording ran 4 s
// more. The phone sends no frames while its screen is still, so the file ends at the last change. With endMs, the
// fixture's stop time, the last frame is held until then, and the last step has its time on screen.
test('endMs: a recording whose file ends at the last screen change is held to the stop, the last step shown', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 120000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'cap-endms-'));
  const rec = join(d, 'recording.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rec]).status, 0);
  const caps = { ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'tap Pay and read the result', atMs: 3800 }], endMs: 7000 };
  writeFileSync(join(d, 'c.json'), JSON.stringify(caps));
  const r = spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const m = JSON.parse(readFileSync(join(d, 'recording.captions.json'), 'utf8'));
  assert.deepEqual(m.checks, { decoded: true, footageKept: true, captionsBurned: true, textFits: true, noSubtitleTrack: true, everyStepShown: true, everyStepReadable: true, verdictShown: true, fullFlow: true });
  assert.equal(m.durationMs, 7000);
  assert.equal(m.lastFrameHeldMs, 3000);
  assert.equal(m.layout.footageEndMs - m.layout.footageStartMs, 7000);
  // without endMs the same step would be cut to 0.2 s and reported
  assert.equal(layoutCues({ ...caps, endMs: undefined }, 4000).dropped.length, 1);
});

test('a step whose screen changed in the last second of its caption is a lateResults warning; a settled result is not', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 180000 }, () => {
  // step 2's caption at 5 s; the screen step 1 led to appears at `changeAt` s (live: 0.32-0.41 s before the next caption)
  const run = (changeAt, graph = `color=c=0x203040:s=320x240:r=10:d=${changeAt}[a];color=c=0xE0E0E0:s=320x240:r=10:d=${10 - changeAt}[b];[a][b]concat=n=2:v=1:a=0[v]`) => {
    const d = mkdtempSync(join(tmpdir(), 'cap-settle-'));
    const rec = join(d, 'recording.mp4');
    const gen = spawnSync(ffmpeg, ['-v', 'error', '-filter_complex', graph, '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rec], { encoding: 'utf8' });
    assert.equal(gen.status, 0, gen.stderr);
    writeFileSync(join(d, 'c.json'), JSON.stringify({ ...base, steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'open the basket', atMs: 5000 }] }));
    const r = spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8' });
    return { r, m: JSON.parse(readFileSync(join(d, 'recording.captions.json'), 'utf8')) };
  };
  const late = run(4.7);
  assert.equal(late.r.status, 0, 'a warning, not a failed check: the run still exits 0');
  assert.equal(late.m.status, 'ok');
  assert.equal(late.m.resultsSettled, false);
  assert.deepEqual(late.m.lateResults.map((x) => x.text), ['Step 1: open the app']);
  assert.ok(late.m.lateResults[0].changedShare > 0.5);
  assert.match(late.r.stderr, /warning: Step 1: open the app: the screen changed less than 1 s before its caption ends/);
  // the result 1.5 s before the next caption (the recipe's RESULT_MS): settled, no warning
  const held = run(3.5);
  assert.equal(held.m.resultsSettled, true);
  assert.equal(held.m.lateResults, undefined);
  assert.doesNotMatch(held.r.stderr, /warning/);
  // a small part of a still screen that keeps changing (a 16x16 spinner blinking every 0.3 s, 0.3% of the picture)
  // is no late result
  const spinner = run(0, 'color=c=0x203040:s=320x240:r=10:d=10[bg];color=c=0xFFFFFF:s=16x16:r=10:d=10[dot];[bg][dot]overlay=x=150:y=110:enable=\'lt(mod(t,0.6),0.3)\'[v]');
  assert.equal(spinner.m.resultsSettled, true);
  assert.equal(spinner.m.lateResults, undefined);
});

test('a closing with no recorded verdict is captioned with no verdict line and fails verdictShown (exit 1); never a guessed one', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 120000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'cap-nov-'));
  const rec = join(d, 'recording.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=8:size=320x240:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rec]).status, 0);
  // Expected and Actual read alike: still no verdict, since the run recorded none
  writeFileSync(join(d, 'c.json'), JSON.stringify({ ...base, closing: { expected: 'PayPal is listed.', actual: 'PayPal is listed.' } }));
  const r = spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /verdict shown: false/);
  assert.match(r.stderr, /warning: \/closing\/verdict is missing/);
  const m = JSON.parse(readFileSync(join(d, 'recording.captions.json'), 'utf8'));
  assert.equal(m.status, 'failed');
  assert.equal(m.checks.verdictShown, false);
  assert.equal(m.closing.verdict, undefined);
  assert.equal(m.cues.at(-1).text, 'Expected: PayPal is listed.\nActual: PayPal is listed.', 'no verdict line on the card');
  assert.ok(existsSync(join(d, 'recording.captioned.mp4')), 'written all the same, as with every failed check');
});

// PAYEX-3357 re-caption job, 2026-12-18: "captioned" files with the captions only in a mov_text track passed every
// check. achilles-caption never writes a track, also when the recording it is given already carries one, and says so.
test('a recording that already carries a subtitle track is captioned into the picture, the track left out; the manifest checks it', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 120000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'cap-soft-'));
  const plain = join(d, 'plain.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=10:size=320x240:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', plain]).status, 0);
  writeFileSync(join(d, 't.vtt'), 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:10.000\nStep 1: open the app\n');
  const rec = join(d, 'recording.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-i', plain, '-i', join(d, 't.vtt'), '-map', '0:v', '-map', '1:0', '-c', 'copy', '-c:s', 'mov_text', rec]).status, 0);
  assert.equal(captionTrack.subtitleStreams(ffmpeg, rec), 1, 'the input carries a track');
  writeFileSync(join(d, 'c.json'), JSON.stringify(base));
  const r = spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const m = JSON.parse(readFileSync(join(d, 'recording.captions.json'), 'utf8'));
  assert.equal(captionTrack.subtitleStreams(ffmpeg, join(d, 'recording.captioned.mp4')), 0);
  assert.equal(m.checks.noSubtitleTrack, true);
  assert.equal(m.checks.captionsBurned, true);
  assert.match(r.stdout, /captions burned: true, text fits: true, no subtitle track: true/);
});

// Live run, 2026-12-18: an Actual naming a long key (consumerWebMenuAndCheckout.paymentMethods.buttonDelete) ran off
// both sides of the closing card, clipped, while every check passed. A token longer than a line is broken (after
// . / _ - where it can, anywhere as a last resort), and the readability check reads the pixels at the edges.
const KEY = 'consumerWebMenuAndCheckout.paymentMethods.buttonDelete';

test('breakLongTokens: a token longer than a line breaks after . / _ -, anywhere as a last resort; short words are untouched', () => {
  const b = captionTrack.breakLongTokens;
  assert.equal(b('a short line', 20), 'a short line');
  assert.equal(b(KEY, 30), 'consumerWebMenuAndCheckout.\npaymentMethods.buttonDelete');
  assert.equal(b('path/to/some_long-file_name.json', 12), 'path/to/\nsome_long-\nfile_name.\njson');
  // no punctuation within the line: before a camelCase capital
  assert.equal(b('consumerWebMenuAndCheckout', 20), 'consumerWebMenuAnd\nCheckout');
  assert.equal(b('x'.repeat(25), 10), `${'x'.repeat(10)}\n${'x'.repeat(10)}\n${'x'.repeat(5)}`);
  // only the long token is broken; the words around it keep wrapping at spaces
  assert.equal(b(`the ${KEY} control`, 30), `the consumerWebMenuAndCheckout.\npaymentMethods.buttonDelete control`);
  // every character kept, in order
  assert.equal(b(KEY, 7).replace(/\n/g, ''), KEY);
});

test('a long unbroken key in a step caption and in the closing card is wrapped, never clipped; textFits reads the edges', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 120000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'cap-long-'));
  const rec = join(d, 'recording.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:size=320x240:rate=10:duration=12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rec]).status, 0);
  const caps = { title: 'ABC-1: the remove control is named', steps: [{ caption: `Step 1: find ${KEY}`, atMs: 0 }, { caption: 'Step 2: tap Remove; nothing happens', atMs: 8000 }],
    closing: { expected: `${KEY} has an accessible name`, actual: `${KEY} is a View with no name`, verdict: 'reproduced' } };
  writeFileSync(join(d, 'c.json'), JSON.stringify(caps));
  const r = spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const m = JSON.parse(readFileSync(join(d, 'recording.captions.json'), 'utf8'));
  assert.equal(m.checks.textFits, true, JSON.stringify(m.clipped));
  assert.equal(m.checks.everyStepReadable, true);
  // independently of the tool: no bright pixel in the outer columns of the closing card or of the step's strip
  const out = join(d, 'recording.captioned.mp4');
  const H = 240 + m.band.height;
  const lit = (t, crop) => [...spawnSync(ffmpeg, ['-v', 'error', '-ss', String(t), '-i', out, '-frames:v', '1', '-vf', `crop=${crop},format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 }).stdout].filter((v) => v > 128).length;
  const closing = m.cues.at(-1); const step = m.cues.find((q) => q.kind === 'step');
  for (const [q, y, h] of [[closing, 0, H], [step, 240, m.band.height]]) {
    const t = (q.startMs + q.endMs) / 2000;
    assert.equal(lit(t, `3:${h}:0:${y}`) + lit(t, `3:${h}:317:${y}`), 0, `${q.kind}: nothing reaches the left or right edge`);
  }
});

test('clipped text is caught from the pixels: ink touching the edge of a card or of the strip fails textFits and everyStepReadable', { skip: !ffmpeg && 'no ffmpeg (ffmpeg-static or PATH)', timeout: 60000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'cap-edge-'));
  const f = join(d, 'f.mp4');
  // a navy card with a white bar running off its left edge, as a clipped line of text does
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', `color=c=0x${captionTrack.NAVY}:size=320x300:rate=10:duration=2`, '-vf', 'drawbox=x=0:y=140:w=200:h=12:color=white:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f]).status, 0);
  const size = { width: 320, height: 240 }; const band = { height: 60 };
  assert.equal(captionTrack.cardClipped(ffmpeg, f, size, band, 1), true);
  assert.equal(captionTrack.bandClipped(ffmpeg, f, size, band, 1), false, 'the bar is above the strip');
  const g = join(d, 'g.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', `color=c=0x${captionTrack.NAVY}:size=320x300:rate=10:duration=2`, '-vf', 'drawbox=x=60:y=260:w=200:h=12:color=white:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', g]).status, 0);
  assert.equal(captionTrack.cardClipped(ffmpeg, g, size, band, 1), false, 'centred text inside the margins');
  assert.equal(captionTrack.bandClipped(ffmpeg, g, size, band, 1), false);
});

// A stock Homebrew ffmpeg has no libass, so no subtitles filter: the run used to fail with "No option name near
// '…captions.ass'" and print "next: watch it". It now refuses up front and names the cause and the fix.
test('an ffmpeg without libass (no subtitles filter) is refused with the cause named, before anything is written', { skip: !ffmpeg && 'no ffmpeg', timeout: 60000 }, () => {
  const d = mkdtempSync(join(tmpdir(), 'caption-nolibass-'));
  const fake = join(d, 'ffmpeg-without-libass');
  // answers -filters as a build without libass would, and runs the real ffmpeg for everything else
  writeFileSync(fake, `#!/bin/sh\nfor a in "$@"; do if [ "$a" = "-filters" ]; then echo ' ... drawtext          V->V       Draw text on top of video frames using libfreetype library.'; exit 0; fi; done\nexec "${ffmpeg === 'ffmpeg' ? 'ffmpeg' : ffmpeg}" "$@"\n`, { mode: 0o755 });
  const rec = join(d, 'rec.mp4');
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=8:size=320x240:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rec]).status, 0);
  assert.equal(captionTrack.drawsCaptions(fake), false);
  assert.equal(captionTrack.drawsCaptions(ffmpeg), true, 'the ffmpeg these tests run with draws captions');
  assert.throws(() => captionTrack.captionRecording(rec, base, { ffmpeg: fake }), (e) => e.exit === 2 && /no subtitles filter \(built without libass\).*ffmpeg-static/.test(e.message));
  assert.ok(!existsSync(join(d, 'rec.captioned.mp4')) && !existsSync(join(d, 'rec.vtt')), 'nothing written');
});

// --font named the font by its file's base name, and libass matches the family the file declares: a file named zz.ttf
// holding Courier New was drawn in the system's Arial (live, 2026-12-18). The family is read from the name table.
test('fontFamily reads the family a font file declares (name ID 1), the base name when there is none', () => {
  const d = mkdtempSync(join(tmpdir(), 'caption-font-'));
  // a minimal sfnt: the offset table, one table record ('name'), and a name table with a Mac and a Windows family
  const family = 'Courier New'; const utf16 = Buffer.from(family, 'utf16le').swap16(); const latin = Buffer.from('Mac Family', 'latin1');
  const name = Buffer.alloc(6 + 2 * 12); name.writeUInt16BE(0, 0); name.writeUInt16BE(2, 2); name.writeUInt16BE(6 + 2 * 12, 4);
  [[1, 0, 0, 1, latin.length, 0], [3, 1, 0x409, 1, utf16.length, latin.length]].forEach((r, i) => r.forEach((v, k) => name.writeUInt16BE(v, 6 + i * 12 + k * 2)));
  const head = Buffer.alloc(12 + 16); head.writeUInt32BE(0x00010000, 0); head.writeUInt16BE(1, 4); head.write('name', 12, 'latin1'); head.writeUInt32BE(28, 20); head.writeUInt32BE(name.length + latin.length + utf16.length, 24);
  writeFileSync(join(d, 'zz.ttf'), Buffer.concat([head, name, latin, utf16]));
  assert.equal(captionTrack.fontFamily(join(d, 'zz.ttf')), 'Courier New', 'the Windows (UTF-16) family name, whatever the file is called');
  writeFileSync(join(d, 'Plain-Bold.ttf'), 'not a font');
  assert.equal(captionTrack.fontFamily(join(d, 'Plain-Bold.ttf')), 'Plain-Bold', 'unreadable: the base name, as before');
  assert.match(captionTrack.toAss([{ kind: 'step', startMs: 0, endMs: 1000, text: 'Step 1: a' }], { width: 320, height: 640 }, { fontSize: 16, margin: 10, height: 40 }, captionTrack.fontFamily(join(d, 'zz.ttf'))), /Style: Step,Courier New,/);
});
