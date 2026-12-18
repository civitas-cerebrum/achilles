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
// screen. So the captions are added afterwards, in a band BELOW the footage: the same title, "Step N:"
// captions and Expected / Actual as a storyboard, drawn into the picture so that every player shows them.
// A caption track (mov_text) alone is not enough: browser players, trackers' inline players and Test Lab
// ignore it, so a video with only a track reaches its reader uncaptioned (PAYEX-3357, 2026-12-18).
// The footage is never covered or changed: the band is added under it, and the original recording is kept.
//
// WHAT IT WRITES (next to the recording, or in --out):
//   <name>.vtt            the captions as WebVTT, for players and trackers that take a sidecar file;
//   <name>.captioned.mp4  the file to attach: the recording's footage on top, untouched, the captions in a band
//                         below it, and the audio copied (a data stream, such as the metadata track Android's
//                         screenrecord adds, cannot go into an mp4 and is left out);
//   <name>.captions.json  the manifest: the cues, the band, the recording's duration and checks: decoded; the
//                         footage kept (the same duration, and at every moment the picture above the band matching
//                         what the original shows then); the captions burned (the band carries text during every
//                         cue). The copy is written at a constant 30 fps, so each caption changes on time even
//                         where the phone sent no frame for seconds.
//
// FONT. libass draws the text. Where it finds no system font (a static ffmpeg without fontconfig on Linux) it
// draws nothing and still exits 0, which `checks.captionsBurned` catches; pass --font <file.ttf> (or set
// ACHILLES_CAPTION_FONT) to name one.
//
// After it is written, watch it: npx --no-install achilles-watch <name>.captioned.mp4 (evidence-video.md).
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
const USAGE = `achilles-caption <recording.mp4> <captions.json> [--out <dir>] [--force] [--font <file.ttf>]
achilles-caption <captions.json> --check

Captions a device recording (title, "Step N:" captions, Expected / Actual) in a band drawn below its footage,
so every player shows them, without covering or changing the footage: <name>.vtt, <name>.captioned.mp4 and
<name>.captions.json. The captions file follows schemas/caption-track.schema.json.
Then watch it: achilles-watch <name>.captioned.mp4. Rules: skills/evidence-capture/references/evidence-video.md`;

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
 * Caption text as it is drawn: the captions are drawn through ASS, where '{' opens an override block and '\\'
 * an escape. Those three become look-alikes (U+FF5B, U+FF5D, U+29F5) in the picture only; the .vtt sidecar keeps
 * the text as written.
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

// The captioned copy's frame rate: constant, so captions change on time over a variable-rate recording.
const OUT_FPS = 30;
// The footage above the band, compared with what the original shows at the same moment: on average at least this PSNR
// (dB; the re-encode is near-lossless, crf 18, so a real match scores well above it), and at most this share of frames
// below FRAME_MIN_PSNR (a burst of phone frames closer together than 1/OUT_FPS shows as one frame). A covered, shifted,
// retimed or replaced picture fails both.
const FOOTAGE_MIN_PSNR = 35;
const FRAME_MIN_PSNR = 30;
const FOOTAGE_MAX_BELOW = 0.01;
// The captioned copy lasts as long as the original, within this.
const DURATION_SLACK_MS = 250;

function frameSize(ffmpeg, file) {
  const v = /Stream #[^\n]*Video: [^\n]*?, (\d{2,5})x(\d{2,5})/.exec(run(ffmpeg, ['-hide_banner', '-i', file]).stderr ?? '');
  return v ? { width: Number(v[1]), height: Number(v[2]) } : null;
}

/** The caption band for a video of `size`: a font size from the width, and the height of the longest cue wrapped. */
export function bandFor(cues, { width }) {
  const fontSize = Math.max(16, Math.round(width / 27));
  const margin = Math.round(fontSize * 0.8);
  // a bold sans glyph averages about 0.55 em: the characters a line holds before libass wraps it
  const perLine = Math.max(8, Math.floor((width - 2 * margin) / (fontSize * 0.55)));
  const lines = Math.max(1, ...cues.map((q) => cleanText(q.text).split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0)));
  const height = Math.ceil((lines * fontSize * 1.3 + 2 * margin) / 2) * 2; // even, for yuv420p
  return { fontSize, margin, height, lines };
}

const assTime = (ms) => {
  const cs = Math.round(ms / 10); const h = Math.floor(cs / 360000); const m = Math.floor(cs / 6000) % 60; const s = Math.floor(cs / 100) % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
/** The cues as an ASS script that draws each one, top-centred, in the band under a `size` frame. */
export function toAss(cues, size, band, fontName = 'Arial') {
  const playY = size.height + band.height;
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: ${size.width}\nPlayResY: ${playY}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\n`
    + 'Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, Italic, Alignment, MarginL, MarginR, MarginV, BorderStyle, Outline, Shadow\n'
    + `Style: Cap,${fontName},${band.fontSize},&H00FFFFFF,&H00000000,&H00000000,1,0,8,${band.margin},${band.margin},${size.height + band.margin},1,0,0\n\n`
    + `[Events]\nFormat: Layer, Start, End, Style, Text\n${cues.map((q) => `Dialogue: 0,${assTime(q.startMs)},${assTime(q.endMs)},Cap,${trackText(cleanText(q.text)).replace(/\n/g, '\\N')}`).join('\n')}\n`;
}

// a path inside an ffmpeg filter argument: ':' , '\\', ',' and quotes are filter syntax
const filterPath = (p) => `'${resolve(p).replace(/\\/g, '/').replace(/'/g, "'\\''").replace(/:/g, '\\:')}'`;

/**
 * Whether the footage was kept: each frame of the captioned copy, the picture above the band, against the frame the
 * original shows at that moment (paired by time, as a player would show them). Returns the frames compared, the
 * average PSNR and how many frames fall below FRAME_MIN_PSNR.
 */
function footageKept(ffmpeg, original, captioned, size) {
  const tmp = mkdtempSync(join(tmpdir(), 'achilles-psnr-'));
  const stats = join(tmp, 'psnr.log');
  const r = run(ffmpeg, ['-hide_banner', '-i', captioned, '-i', original, '-lavfi', `[0:v]crop=${size.width}:${size.height}:0:0[a];[a][1:v]psnr=stats_file=${filterPath(stats)}`, '-f', 'null', '-']);
  const m = /PSNR [^\n]*average:([\d.]+|inf)/.exec(r.stderr ?? '');
  const per = existsSync(stats) ? [...readFileSync(stats, 'utf8').matchAll(/psnr_avg:([\d.]+|inf)/g)].map((x) => (x[1] === 'inf' ? 99 : Number(x[1]))) : [];
  rmSync(tmp, { recursive: true, force: true });
  return { frames: per.length, fps: OUT_FPS, psnr: m ? (m[1] === 'inf' ? 99 : Number(Number(m[1]).toFixed(1))) : null, framesBelow: per.filter((v) => v < FRAME_MIN_PSNR).length };
}

/** Whether the band carries text at `t` seconds: some share of its pixels is bright on the black band. */
export function bandInked(ffmpeg, file, size, band, t) {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-ss', String(Math.max(0, t)), '-i', file, '-frames:v', '1', '-vf', `crop=${size.width}:${band.height}:0:${size.height},format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 64 * 1024 * 1024 });
  const px = r.stdout ?? Buffer.alloc(0);
  if (!px.length) return false;
  let lit = 0; for (const b of px) if (b > 128) lit += 1;
  return lit / px.length > 0.002;
}

/** Writes the caption files for one recording. Returns the manifest. */
export function captionRecording(recording, captions, { out, force = false, ffmpeg = ffmpegBinary(), font = process.env.ACHILLES_CAPTION_FONT || null } = {}) {
  if (font && !existsSync(font)) throw Object.assign(new Error(`${font}: no such font file`), { exit: 2 });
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
  // the band: one font size for the whole video, tall enough for the longest cue as it wraps at the video's width
  const size = frameSize(ffmpeg, recording);
  if (!size) throw Object.assign(new Error(`${recording} has no video stream`), { exit: 2 });
  const band = bandFor(cues, size);
  const tmp = mkdtempSync(join(tmpdir(), 'achilles-caption-'));
  const ass = join(tmp, 'captions.ass');
  writeFileSync(ass, toAss(cues, size, band, font ? basename(font, extname(font)) : 'Arial'));
  const filter = `fps=${OUT_FPS}:round=up,pad=${size.width}:${size.height + band.height}:0:0:black,subtitles=${filterPath(ass)}${font ? `:fontsdir=${filterPath(dirname(resolve(font)))}` : ''}`;
  // the video re-encoded with the band (every frame kept at its own time), the audio copied, no caption track:
  // the captions are in the picture, and a second, hidden copy would show twice in players that read tracks
  // A device recording has a variable frame rate with long still stretches: a static screen sends no frames, so a
  // caption drawn on its frames would change only when the screen does (a step's caption seconds late, or never shown
  // when no frame falls inside its time). The captioned copy is written at a constant OUT_FPS: at every moment it shows
  // the picture the original shows then, and each caption changes on time. No B-frames: with them the mp4's duration
  // ends early on a long last frame, cutting the closing caption (seen on a live Pixel 7 recording, 2026-12-18).
  const mux = run(ffmpeg, ['-v', 'error', '-y', '-i', recording, '-map', '0:v', '-map', '0:a?', '-vf', filter, '-bf', '0',
    '-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart',
    '-metadata', `title=${cleanText(captions.title).replace(/\n/g, ' ')}`, files.mp4]);
  const manifest = { recording: resolve(recording), recordingVideoMd5: videoHash(ffmpeg, recording) ?? null, durationMs: dur, title: cleanText(captions.title), label: captions.label ?? 'run', cues,
    band: { top: size.height, height: band.height, fontSize: band.fontSize, font: font ? resolve(font) : 'Arial (system)' }, vtt: files.vtt, mp4: null, checks: {} };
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
      // a warning is compared by kind, not by its numbers: the null muxer's dts complaints about a variable frame
      // rate name frame numbers that differ between two files of the same footage; "Last message repeated" is a count
      return { ok: r.status === 0, lines: new Set((r.stderr ?? '').split('\n').map((l) => l.replace(/0x[0-9a-f]+/g, '').replace(/\d+/g, '#').trim()).filter((l) => l && !/^Last message repeated/.test(l))) };
    };
    const before = problems(recording); const after = problems(files.mp4);
    manifest.checks.decoded = after.ok && [...after.lines].every((l) => before.lines.has(l));
    if (after.lines.size) manifest.decodeNotes = [...after.lines].slice(0, 5);
    // the footage kept: every frame carried over, and the picture above the band matches the original's
    const kept = footageKept(ffmpeg, recording, files.mp4, size);
    manifest.footage = kept;
    kept.durationMs = durationMs(ffmpeg, files.mp4);
    manifest.checks.footageKept = kept.frames > 0 && Math.abs((kept.durationMs ?? 0) - dur) <= DURATION_SLACK_MS
      && kept.psnr != null && kept.psnr >= FOOTAGE_MIN_PSNR && kept.framesBelow / kept.frames <= FOOTAGE_MAX_BELOW;
    // the captions burned: during every cue the band carries text (libass with no font draws nothing and exits 0)
    const blank = cues.filter((q) => !bandInked(ffmpeg, files.mp4, size, band, (q.startMs + q.endMs) / 2000));
    manifest.checks.captionsBurned = blank.length === 0;
    if (blank.length) manifest.blankCues = blank.map((q) => `${q.startMs}-${q.endMs} ms: ${q.text.split('\n')[0]}`);
  }
  rmSync(tmp, { recursive: true, force: true });
  manifest.checks.everyStepShown = dropped.length === 0;
  manifest.status = manifest.mp4 && manifest.checks.decoded && manifest.checks.footageKept && manifest.checks.captionsBurned && manifest.checks.everyStepShown ? 'ok' : 'failed';
  writeFileSync(files.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export function main(argv, { out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`) } = {}) {
  if (argv.includes('--help') || argv.includes('-h')) { out(USAGE); return 0; }
  const flagValue = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const outDir = flagValue('--out');
  const font = flagValue('--font');
  const pos = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--out' && argv[i - 1] !== '--font');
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
    const m = captionRecording(pos[0], captions, { out: outDir, force: argv.includes('--force'), ...(font ? { font } : {}) });
    out(`${m.status === 'ok' ? 'captioned' : 'captioned, but a check failed'}\n  ${m.mp4 ?? `(no mp4: ${m.checks.mux})`}\n  ${m.vtt}\n  footage kept: ${m.checks.footageKept}${m.footage ? ` (${m.footage.frames} frames at ${m.footage.fps} fps, PSNR ${m.footage.psnr} dB, ${m.footage.framesBelow} below ${FRAME_MIN_PSNR} dB, ${m.footage.durationMs} ms of ${m.durationMs})` : ''}, decoded: ${m.checks.decoded}, captions burned: ${m.checks.captionsBurned}, every step shown: ${m.checks.everyStepShown}\n  next: watch it, npx --no-install achilles-watch ${m.mp4 ?? '<file>'}`);
    for (const b of m.blankCues ?? []) err(`no caption drawn: ${b} (no font found? pass --font <file.ttf>)`);
    for (const w of m.warnings ?? []) err(`warning: ${w}`);
    return m.status === 'ok' ? 0 : 1;
  } catch (e) { err(e.message); return e.exit ?? 2; }
}

// npx runs a bin through a symlink in node_modules/.bin: compare real paths
const realOf = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
if (process.argv[1] && realOf(process.argv[1]) === realOf(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
