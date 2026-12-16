import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildCues, checkCaptions, toVtt } from '../../cli/caption-track.mjs';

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
  // with a timed-metadata track beside the video, as Android's screenrecord writes one
  const gen = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=10:size=320x240:rate=10', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '10', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', rec], { encoding: 'utf8' });
  assert.equal(gen.status, 0, gen.stderr);
  writeFileSync(join(d, 'c.json'), JSON.stringify(base));
  const r = spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8', env: { ...process.env } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const m = JSON.parse(readFileSync(join(d, 'recording.captions.json'), 'utf8'));
  assert.equal(m.status, 'ok');
  assert.deepEqual(m.checks, { decoded: true, footageUnchanged: true, captionTrack: true });
  assert.match(readFileSync(join(d, 'recording.vtt'), 'utf8'), /Step 2: open the basket/);
  // the caption text is inside the mp4
  const sub = spawnSync(ffmpeg, ['-v', 'error', '-i', join(d, 'recording.captioned.mp4'), '-map', '0:s:0', '-f', 'webvtt', '-'], { encoding: 'utf8' });
  assert.match(sub.stdout, /Expected: PayPal is offered\./);
  // never replaced without --force
  assert.equal(spawnSync(process.execPath, [CLI, rec, join(d, 'c.json')], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [CLI, rec, join(d, 'c.json'), '--force'], { encoding: 'utf8' }).status, 0);
});
