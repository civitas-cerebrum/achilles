#!/usr/bin/env node
// caption-track.mjs — add captions to a device recording without touching its footage.
//
//   npx --no-install achilles-caption <recording.mp4> <captions.json>            writes <name>.vtt and <name>.captioned.mp4
//   npx --no-install achilles-caption <recording.mp4> <captions.json> --force    replace an earlier result
//   npx --no-install achilles-caption <captions.json> --check                    validate the captions only
//   npx --no-install achilles-caption --help
//
// WHY. A web reproduction is played by achilles-video, which shows its captions while it records. A native
// app is recorded by the device (Appium startRecordingScreen) and nothing can be drawn on the phone's
// screen, and the evidence rules forbid editing a recording after the fact. So the captions travel as a
// caption track: the same title, "Step N:" captions and Expected / Actual as a storyboard, as timed text
// that players show over the untouched video.
//
// WHAT IT WRITES (next to the recording, or in --out):
//   <name>.vtt            the captions as WebVTT, for players and trackers that take a sidecar file;
//   <name>.captioned.mp4  the recording's video and audio copied unchanged (a data stream, such as the metadata
//                         track Android's screenrecord adds, cannot go into an mp4 and is left out) plus a
//                         default caption track (mov_text);
//   <name>.captions.json  the manifest: the cues, the recording's duration, the decode check, and the
//                         footage check (the video stream of the captioned file hashes the same as the
//                         original's, so not a frame was changed).
//
// CUES. The title alone from 0 until the first step when that starts 2.5 s or more in, else as the first lines of
// step 1's cue;
// each step until the next one; Expected and Actual over the last `closingMs` (default 4 s) of the
// recording, never before the last step has had 1.5 s. Captions are numbered "Step N:" unless they already
// start with "Step"; a caption repeated from the step before continues its cue. A ${env:NAME} placeholder in
// the title, a caption or the closing is refused: a caption is read by people the run's secrets are not for.
// ANSI colour codes (a Playwright error message) are stripped and blank lines collapsed, so a cue is one block.
//
// A STEP WITH NO TIME ON SCREEN. A step that starts at or after the closing caption (after the end of the
// recording, or in its last moments), or that the closing cuts to under half a second, has no readable cue. It is
// never dropped silently: the manifest lists it in
// `warnings`, `checks.everyStepShown` is false, and the run fails (exit 1), since the evidence would not show it.
//
// Exit 0 written and every check passed; 1 written but a check failed; 2 bad input or no ffmpeg.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import Ajv from 'ajv/dist/2020.js';

const require = createRequire(import.meta.url);
const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), '..', 'schemas', 'caption-track.schema.json');
const TITLE_MIN_MS = 2500;
const STEP_MIN_MS = 1500;
const READABLE_MS = 500;
const USAGE = `achilles-caption <recording.mp4> <captions.json> [--out <dir>] [--force]
achilles-caption <captions.json> --check

Adds a caption track (title, "Step N:" captions, Expected / Actual) to a device recording without changing
its footage: <name>.vtt, <name>.captioned.mp4 and <name>.captions.json. The captions file follows
schemas/caption-track.schema.json. Rules: skills/evidence-capture/references/evidence-video.md`;

/** Validates a captions object: schema, rising times, no secrets in captions. Returns a list of problems. */
export function checkCaptions(c) {
  const ajv = new Ajv({ allErrors: true, strict: false });
  const validate = ajv.compile(JSON.parse(readFileSync(SCHEMA, 'utf8')));
  if (!validate(c)) return validate.errors.map((e) => `${e.instancePath || '/'} ${e.message}`);
  const out = [];
  c.steps.forEach((s, i) => {
    if (i && s.atMs < c.steps[i - 1].atMs) out.push(`/steps/${i}/atMs is earlier than the step before`);
    if (/\$\{env:/.test(s.caption)) out.push(`/steps/${i}/caption uses \${env:…}: a caption never carries a secret`);
  });
  if (/\$\{env:/.test(c.title)) out.push('/title uses ${env:…}: a caption never carries a secret');
  for (const k of ['expected', 'actual']) if (/\$\{env:/.test(c.closing[k])) out.push(`/closing/${k} uses \${env:…}: a caption never carries a secret`);
  return out;
}

// ANSI escape sequences (colour, cursor, OSC links), as a Playwright error message carries them.
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
/** Caption text as it is shown: no ANSI codes, CR and CRLF as LF, no blank or whitespace-only line. */
export const cleanText = (t) => String(t).replace(ANSI, '').replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim()).join('\n');

/** Builds the cues (ms) for a recording of `durationMs`. */
export function buildCues(c, durationMs) {
  return layoutCues(c, durationMs).cues;
}

/**
 * The cues (ms) for a recording of `durationMs`, and the steps that got none: a step starting at or after the
 * closing caption (after the end of the recording, or in its last moments) has no time on screen.
 */
export function layoutCues(c, durationMs) {
  const closingMs = c.closingMs ?? 4000;
  // numbering: a caption that does not start with "Step <n>" gets "Step N:", N counting the distinct captions so far
  let n = 0; let prev;
  const steps = [];
  for (const s of c.steps) {
    const caption = cleanText(s.caption);
    if (caption === prev) continue; // a repeated caption continues its cue
    prev = caption;
    n += 1;
    const text = /^step\s+\d+/i.test(caption) ? caption : `Step ${n}: ${caption}`;
    // two steps noted at the same moment share one cue, both shown, rather than the first getting no time at all
    if (steps.length && steps.at(-1).atMs === s.atMs) steps.at(-1).text += `\n${text}`;
    else steps.push({ atMs: s.atMs, text });
  }
  const label = c.label === 'discovery' ? 'Discovery walk (not the run)' : 'Recording of the run';
  // The title has the screen to itself when step 1 starts at least TITLE_MIN_MS in; otherwise it heads step 1's cue, so
  // no step is delayed or shortened for it (footage is never paused or cut to make room).
  const titleAlone = steps[0].atMs >= TITLE_MIN_MS;
  const head = `${cleanText(c.title)}\n${label}`;
  const last = steps.at(-1);
  const closingStart = Math.min(Math.max(durationMs - closingMs, last.atMs + STEP_MIN_MS), Math.max(durationMs - 500, 0));
  const cues = titleAlone && closingStart > 0 ? [{ startMs: 0, endMs: Math.min(steps[0].atMs, closingStart), text: head }] : [];
  const dropped = [];
  steps.forEach((s, i) => {
    const start = i === 0 && !titleAlone ? 0 : s.atMs;
    const end = Math.min(i + 1 < steps.length ? steps[i + 1].atMs : closingStart, closingStart);
    // a step the closing caption cuts to less than READABLE_MS is not shown in any readable way: reported, not counted
    const cutByClosing = (end === closingStart && end - start < READABLE_MS) || s.atMs >= closingStart;
    if (end > start) cues.push({ startMs: start, endMs: end, text: i === 0 && !titleAlone ? `${head}\n${s.text}` : s.text });
    if (end <= start || cutByClosing) dropped.push({ text: s.text, atMs: s.atMs, closingStartMs: closingStart });
  });
  cues.push({ startMs: closingStart, endMs: durationMs, text: `Expected: ${cleanText(c.closing.expected)}\nActual: ${cleanText(c.closing.actual)}` });
  return { cues, dropped };
}

const stamp = (ms) => {
  const h = Math.floor(ms / 3600000); const m = Math.floor(ms / 60000) % 60; const s = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
};
/** The cues as a WebVTT document. */
export function toVtt(cues) {
  // a blank line ends a cue in WebVTT, so the text never carries one; '<' opens a tag and '&' an entity, so both are
  // escaped (and '>', which also keeps a '-->' in the text from reading as a timing line)
  const escape = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `WEBVTT\n\n${cues.map((q, i) => `${i + 1}\n${stamp(q.startMs)} --> ${stamp(q.endMs)}\n${escape(cleanText(q.text))}\n`).join('\n')}`;
}

/**
 * Caption text as it goes into the mp4's mov_text track: ffmpeg converts text subtitles through ASS, which keeps
 * escapes for '{', '}' and '\\' in the track ("\\{{}", a hidden U+2060 after a backslash). Those three become
 * look-alikes (U+FF5B, U+FF5D, U+29F5) in the track only; the .vtt sidecar keeps the text as written.
 */
export const trackText = (t) => t.replace(/\{/g, '\uFF5B').replace(/\}/g, '\uFF5D').replace(/\\/g, '\u29F5');

/** The cue texts of an SRT document, in order. */
export const srtTexts = (srt) => String(srt).replace(/\r/g, '').split(/\n\n+/).map((b) => b.split('\n')).filter((l) => l.length >= 3 && /-->/.test(l[1])).map((l) => l.slice(2).join('\n'));

function ffmpegBinary() {
  try { const p = require('ffmpeg-static'); if (p && existsSync(p)) return p; } catch { /* optional dependency absent */ }
  return spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0 ? 'ffmpeg' : undefined;
}
const run = (ffmpeg, args) => spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
function durationMs(ffmpeg, file) {
  const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(run(ffmpeg, ['-hide_banner', '-i', file]).stderr ?? '');
  return m ? Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000) : null;
}
// The hash of the video stream's packets: equal hashes mean the footage was carried over unchanged.
const videoHash = (ffmpeg, file) => (/MD5=([0-9a-f]+)/.exec(run(ffmpeg, ['-v', 'error', '-i', file, '-map', '0:v', '-c', 'copy', '-f', 'md5', '-']).stdout ?? '') || [])[1];

/** Writes the caption files for one recording. Returns the manifest. */
export function captionRecording(recording, captions, { out, force = false, ffmpeg = ffmpegBinary() } = {}) {
  if (!ffmpeg) throw Object.assign(new Error('no ffmpeg: install the optional dependency ffmpeg-static, or put ffmpeg on PATH'), { exit: 2 });
  const dir = out ? resolve(out) : dirname(resolve(recording));
  const name = basename(recording, extname(recording));
  const files = { vtt: join(dir, `${name}.vtt`), mp4: join(dir, `${name}.captioned.mp4`), manifest: join(dir, `${name}.captions.json`) };
  if (!force && existsSync(files.mp4)) throw Object.assign(new Error(`${files.mp4} exists; pass --force to replace it`), { exit: 2 });
  const dur = durationMs(ffmpeg, recording);
  if (!dur) throw Object.assign(new Error(`${recording} is not a readable video`), { exit: 2 });
  mkdirSync(dir, { recursive: true });
  const { cues, dropped } = layoutCues(captions, dur);
  writeFileSync(files.vtt, toVtt(cues));
  // the track's own copy of the cues, with look-alikes for what ffmpeg's ASS layer would escape
  const tmp = mkdtempSync(join(tmpdir(), 'achilles-caption-'));
  const trackVtt = join(tmp, 'track.vtt');
  const trackCues = cues.map((q) => ({ ...q, text: trackText(cleanText(q.text)) }));
  writeFileSync(trackVtt, toVtt(trackCues));
  // the video (and any audio) only: Android's screenrecord adds empty metadata data streams an mp4 cannot carry over
  const mux = run(ffmpeg, ['-v', 'error', '-y', '-i', recording, '-i', trackVtt, '-map', '0:v', '-map', '0:a?', '-map', '1:0', '-c', 'copy', '-c:s', 'mov_text',
    '-metadata:s:s:0', 'language=eng', '-disposition:s:0', 'default', '-metadata', `title=${cleanText(captions.title).replace(/\n/g, ' ')}`, files.mp4]);
  const manifest = { recording: resolve(recording), durationMs: dur, title: cleanText(captions.title), label: captions.label ?? 'run', cues, vtt: files.vtt, mp4: null, checks: {} };
  if (dropped.length) {
    manifest.warnings = dropped.map((x) => (x.atMs >= x.closingStartMs
      ? `${x.text.replace(/\n/g, ' / ')} starts at ${x.atMs} ms, at or after the closing caption (${x.closingStartMs} ms): it is not shown`
      : `${x.text.replace(/\n/g, ' / ')} starts at ${x.atMs} ms, less than ${READABLE_MS} ms before the closing caption (${x.closingStartMs} ms): it is not readable`));
  }
  if (mux.status !== 0) {
    manifest.checks.mux = (mux.stderr ?? '').split('\n')[0];
  } else {
    manifest.mp4 = files.mp4;
    // Decodes, with no problem the original does not already have: a device recording's variable frame rate makes
    // ffmpeg report timestamp warnings for the original itself, and those are the footage's, not the captioning's.
    const problems = (file) => {
      const r = run(ffmpeg, ['-v', 'error', '-i', file, '-f', 'null', '-']);
      return { ok: r.status === 0, lines: new Set((r.stderr ?? '').split('\n').map((l) => l.replace(/0x[0-9a-f]+/g, '').trim()).filter(Boolean)) };
    };
    const before = problems(recording); const after = problems(files.mp4);
    manifest.checks.decoded = after.ok && [...after.lines].every((l) => before.lines.has(l));
    if (after.lines.size) manifest.decodeNotes = [...after.lines].slice(0, 5);
    const a = videoHash(ffmpeg, recording); const b = videoHash(ffmpeg, files.mp4);
    manifest.checks.footageUnchanged = !!a && a === b;
    const streams = run(ffmpeg, ['-hide_banner', '-i', files.mp4]).stderr ?? '';
    manifest.checks.captionTrack = /Subtitle: mov_text.*\(default\)/.test(streams);
    // the track reads back as the cues say: no text lost or escaped on the way into the mp4
    const back = srtTexts(run(ffmpeg, ['-v', 'error', '-i', files.mp4, '-map', '0:s:0', '-f', 'srt', '-']).stdout ?? '');
    manifest.checks.captionText = back.length === trackCues.length && back.every((t, i) => t === trackCues[i].text);
  }
  rmSync(tmp, { recursive: true, force: true });
  manifest.checks.everyStepShown = dropped.length === 0;
  manifest.status = manifest.mp4 && manifest.checks.decoded && manifest.checks.footageUnchanged && manifest.checks.captionTrack && manifest.checks.captionText && manifest.checks.everyStepShown ? 'ok' : 'failed';
  writeFileSync(files.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export function main(argv, { out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`) } = {}) {
  if (argv.includes('--help') || argv.includes('-h')) { out(USAGE); return 0; }
  const flagValue = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const outDir = flagValue('--out');
  const pos = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--out');
  const check = argv.includes('--check');
  const capFile = check ? pos[0] : pos[1];
  if (!capFile || (!check && !pos[0])) { err(USAGE); return 2; }
  let captions;
  try { captions = JSON.parse(readFileSync(capFile, 'utf8')); } catch (e) { err(`${capFile}: ${e.message}`); return 2; }
  const problems = checkCaptions(captions);
  if (problems.length) { err(`${capFile} does not validate:\n${problems.map((p) => `  - ${p}`).join('\n')}`); return 2; }
  if (check) { out(`${capFile}: valid captions, ${captions.steps.length} steps`); return 0; }
  if (!existsSync(pos[0])) { err(`${pos[0]}: no such recording`); return 2; }
  try {
    const m = captionRecording(pos[0], captions, { out: outDir, force: argv.includes('--force') });
    out(`${m.status === 'ok' ? 'captioned' : 'captioned, but a check failed'}\n  ${m.mp4 ?? `(no mp4: ${m.checks.mux})`}\n  ${m.vtt}\n  footage unchanged: ${m.checks.footageUnchanged}, decoded: ${m.checks.decoded}, caption track: ${m.checks.captionTrack}, every step shown: ${m.checks.everyStepShown}`);
    for (const w of m.warnings ?? []) err(`warning: ${w}`);
    return m.status === 'ok' ? 0 : 1;
  } catch (e) { err(e.message); return e.exit ?? 2; }
}

// npx runs a bin through a symlink in node_modules/.bin: compare real paths
const realOf = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
if (process.argv[1] && realOf(process.argv[1]) === realOf(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
