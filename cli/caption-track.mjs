#!/usr/bin/env node
// caption-track.mjs — add captions to a device recording without touching its footage.
//
//   npx --no-install achilles-caption <recording.mp4> <captions.json>            writes <name>.vtt and <name>.captioned.mp4
//   npx --no-install achilles-caption <recording.mp4> <captions.json> --force    replace an earlier result
//   npx --no-install achilles-caption <captions.json> --check                    validate the captions only (exit 1: no verdict, or not the full flow)
//   ... --steps <record.json>     hold the steps to the reproduction's (or the scenario's) steps (lib/full-flow.mjs)
//   npx --no-install achilles-caption --help
//
// WHY. A web reproduction is played by achilles-video, which shows its captions while it records. A native
// app is recorded by the device (Appium startRecordingScreen) and nothing can be drawn on the phone's
// screen. So the captions are added afterwards, laid out and styled as achilles-video lays out its videos: a
// title card of its own, the footage with each "Step N:" caption in a strip BELOW it, and a closing card of
// its own with Expected and Actual; drawn into the picture so that every player shows them.
// A caption track (mov_text) alone is not enough: browser players, trackers' inline players and Test Lab
// ignore it, so a video with only a track reaches its reader uncaptioned (a live run, 2026-12-18).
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
// CUES. The title card first, held for its reading time (at least 2.5 s); then the footage: before step 1 a grey
// "Setting up the test" line, each step until the next one, the last step until the footage ends; then the closing
// card, opening with the run's verdict in large type ("✓ PASSED", "✗ FAILED", "⊘ SKIPPED", ..., from the captions
// file's `closing.verdict`, the outcome the run recorded; no verdict line when none is recorded, and the run then
// fails its `verdictShown` check), held for its reading time (250 ms a word of what it shows, at least `closingMs`, default 4 s, at most 12 s;
// Expected and Actual longer than 58 words together are shortened on the card, kept whole in the .vtt and the
// manifest). The cards are added before and after the
// footage, never over it, and the footage is neither cut nor slowed. Captions are numbered "Step N:" unless they already
// start with "Step"; a caption repeated from the step before continues its cue. A ${env:NAME} placeholder in
// the title, a caption or the closing is refused: a caption is read by people the run's secrets are not for.
// ANSI colour codes (a Playwright error message) are stripped and blank lines collapsed, so a cue is one block.
//
// A STEP WITH NO TIME ON SCREEN. A step that starts at or after the end of the recording, or less than half a
// second before it, has no readable cue. It is never dropped silently: the manifest lists it in
// `warnings`, `checks.everyStepShown` is false, and the run fails (exit 1), since the evidence would not show it.
//
// A STEP WHOSE RESULT CAME LATE. A step whose screen still changed in the last second of its cue (its result arrived
// just before the next caption) is listed in `lateResults` and printed as a warning, `resultsSettled` is false; the run does
// not fail on it (a screen that animates on its own changes too): achilles-watch's frame decides.
//
// THE FULL FLOW. The steps must show the whole flow, from its start through the actions to the outcome, never only
// the end state (a result page opened and looked at): lib/full-flow.mjs; `checks.fullFlow` is false otherwise, and the
// run fails (exit 1), as --check does.
//
// Exit 0 written and every check passed; 1 written but a check failed (a closing with no verdict, or steps that show
// only the end state, included; --check: valid but not evidence); 2 bad input or no ffmpeg.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import Ajv from 'ajv/dist/2020.js';
import { actualColour, EXPECTED_COLOUR, verdictLine, VERDICTS } from './lib/verdict.mjs';
import { subtitleTrackProblem } from './lib/burned.mjs';
import { captionsFlowSteps, flowProblem, readSteps } from './lib/full-flow.mjs';

const require = createRequire(import.meta.url);
const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), '..', 'schemas', 'caption-track.schema.json');
const READABLE_MS = 500;
const USAGE = `achilles-caption <recording.mp4> <captions.json> [--out <dir>] [--force] [--font <file.ttf>] [--steps <record.json>]
achilles-caption <captions.json> --check [--steps <record.json>]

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

/**
 * What a valid captions object lacks to make evidence: steps that do not show the full flow (only the end state:
 * lib/full-flow.mjs), or a closing with no recorded verdict. Such a recording is still captioned (a card with no
 * recorded verdict then shows Expected and Actual with no verdict line, never a guessed one), but it fails the
 * `fullFlow` or `verdictShown` check and is not cited. Returns a list of problems.
 */
export function evidenceProblems(c, reproduction) {
  const flow = flowProblem(captionsFlowSteps(c), reproduction, c?.closing);
  return [...(flow ? [`/steps: ${flow}`] : []), ...verdictProblems(c)];
}
function verdictProblems(c) {
  return c?.closing?.verdict ? [] : [`/closing/verdict is missing: the closing card would show no verdict, so its reader cannot tell whether the run passed. Record the run's outcome (${VERDICTS.join(', ')}): in a Playwright fixture from testInfo.status and testInfo.expectedStatus (platform-steps.md §"Captioned recording"), for a recording made outside a test from the result you recorded; never from Expected and Actual reading alike`];
}

// ANSI escape sequences (colour, cursor, OSC links), as a Playwright error message carries them.
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
/** Caption text as it is shown: no ANSI codes, CR and CRLF as LF, no blank or whitespace-only line. */
export const cleanText = (t) => String(t).replace(ANSI, '').replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim()).join('\n');

/** Builds the cues (ms) for a recording of `durationMs`. */
export function buildCues(c, durationMs) {
  return layoutCues(c, durationMs).cues;
}

const words = (t) => String(t).split(/\s+/).filter(Boolean).length;
// The title card's reading time: at least 2.5 s, 400 ms plus 300 ms a word.
export const titleHoldMs = (text) => Math.max(2500, 400 + words(text) * 300);
/**
 * The closing card's reading time. A card has nothing else to watch, so it is read at a plain reading pace: 250 ms a
 * word (about 240 words a minute, the average silent reading rate for non-fiction), plus 400 ms, at least `min`
 * (`closingMs`, default 4 s), at most CLOSING_MAX_MS. A step caption keeps 400 ms a word, read while the screen above
 * it is watched. At 400 ms a word a closing of 50 words was held 20.8 s, a third of a one-minute video (live, Pixel 7,
 * 2026-12-18). An explicit `closingMs` above the cap is honoured: the author asked for it.
 * This is the device video's rule; achilles-video paces its own closing card (pace.wordMs).
 */
export const CLOSING_WORD_MS = 250;
export const CLOSING_MAX_MS = 12000;
export const closingHoldMs = (text, min = 4000) => Math.max(min, Math.min(CLOSING_MAX_MS, 400 + words(text) * CLOSING_WORD_MS));
/**
 * The words a closing card shows, Expected and Actual together: as many as are read in 15 s at CLOSING_WORD_MS (58).
 * The hold stops at 12 s, so a card of 47 to 58 words is read a little faster (down to about 200 ms a word, still a
 * plain reading pace) rather than lose a clause: cutting the live closing's 49 words to 46 dropped "on the screen
 * mentions Braintree", the clause the test is named for.
 */
export const CLOSING_MAX_WORDS = Math.floor((15000 - 400) / CLOSING_WORD_MS);
/**
 * Expected and Actual as the card draws them: when together they have more than CLOSING_MAX_WORDS words, each keeps
 * its words up to half the budget, a shorter one leaving the rest to the other, and a shortened text ends in "…".
 * The full texts stay in the cue's `text`, the .vtt and the manifest's `closing`. Returns { expected, actual, cut }.
 */
export function closingOnCard(expected, actual, max = CLOSING_MAX_WORDS) {
  const e = cleanText(expected).split(/\s+/).filter(Boolean); const a = cleanText(actual).split(/\s+/).filter(Boolean);
  if (e.length + a.length <= max) return { expected: cleanText(expected), actual: cleanText(actual), cut: false };
  const half = Math.floor(max / 2);
  const keepA = a.length <= half ? a.length : Math.max(half, max - e.length);
  const keepE = max - keepA;
  const cut = (w, n) => (w.length > n ? `${w.slice(0, n).join(' ')}…` : w.join(' '));
  return { expected: cut(e, keepE), actual: cut(a, keepA), cut: true };
}
export const SETUP_TEXT = 'Setting up the test (before Step 1)';
/**
 * A step caption's reading time, as achilles-video holds its captions (pace.captionMs 2000, pace.wordMs 400): 400 ms
 * plus 400 ms a word of the caption as the test wrote it, at least 2 s. The device fixture's caption() waits this
 * long before the step's actions, so the recording itself gives every step its reading time.
 */
export const readingMs = (text) => Math.max(2000, 400 + words(cleanText(text)) * 400);
// the recording's start and the fixture's clock differ by a few hundred ms at most
const READING_SLACK_MS = 300;

/**
 * The video's layout, as achilles-video lays out a storyboard video: a title card of its own, then the footage with
 * each step's caption in a strip under it, then a closing card of its own with Expected and Actual. The cards are
 * added before and after the footage, so they never cover it and the footage is not cut or slowed. Times (ms) are
 * on the captioned video's timeline; the footage runs from `footageStartMs` to `footageEndMs`.
 * Returns { cues: [{ kind: title|setup|step|closing, startMs, endMs, text }], dropped, titleMs, closingMs,
 * footageStartMs, footageEndMs, totalMs }. A step that starts after the recording ends, or within READABLE_MS of
 * its end, has no readable time on screen: it is listed in `dropped`.
 */
export function layoutCues(c, durationMs) {
  // numbering: a caption that does not start with "Step <n>" gets "Step N:", N counting the distinct captions so far
  let n = 0; let prev;
  const steps = [];
  // `src`: the captions file's step numbers (1-based) a cue shows, so the step the run failed at (closing.failedStep)
  // marks its cue
  for (const [i, s] of c.steps.entries()) {
    const caption = cleanText(s.caption);
    if (caption === prev) { steps.at(-1)?.src.push(i + 1); continue; } // a repeated caption continues its cue
    prev = caption;
    n += 1;
    const text = /^step\s+\d+/i.test(caption) ? caption : `Step ${n}: ${caption}`;
    // two steps noted at the same moment share one cue, both shown, rather than the first getting no time at all
    if (steps.length && steps.at(-1).atMs === s.atMs) { steps.at(-1).text += `\n${text}`; steps.at(-1).needMs += readingMs(caption); steps.at(-1).src.push(i + 1); }
    else steps.push({ atMs: s.atMs, text, needMs: readingMs(caption), src: [i + 1] });
  }
  const label = c.label === 'discovery' ? 'Discovery walk (not the run)' : 'Recording of the run';
  const title = cleanText(c.title);
  // the verdict first, on a line of its own; none when the run recorded none (never guessed from Expected and Actual)
  const verdict = verdictLine(c.closing.verdict);
  const head = verdict ? `${verdict.text}\n` : '';
  const closingText = `${head}Expected: ${cleanText(c.closing.expected)}\nActual: ${cleanText(c.closing.actual)}`;
  // the card's text: a long Expected / Actual shortened to what is read within the hold; held for what it shows,
  // the verdict's words included
  const card = closingOnCard(c.closing.expected, c.closing.actual);
  const titleMs = titleHoldMs(title);
  const closingMs = closingHoldMs(`${verdict ? `${verdict.words} ` : ''}${card.expected} ${card.actual}`, c.closingMs ?? 4000);
  const at = (ms) => titleMs + ms; // a footage time on the captioned timeline
  const cues = [{ kind: 'title', startMs: 0, endMs: titleMs, text: `${title}\n${label}` }];
  if (steps[0].atMs >= READABLE_MS) cues.push({ kind: 'setup', startMs: at(0), endMs: at(Math.min(steps[0].atMs, durationMs)), text: SETUP_TEXT });
  const dropped = [];
  const hurried = [];
  steps.forEach((s, i) => {
    const start = i === 0 && s.atMs < READABLE_MS ? 0 : Math.min(s.atMs, durationMs);
    const end = Math.min(i + 1 < steps.length ? steps[i + 1].atMs : durationMs, durationMs);
    if (end > start) cues.push({ kind: 'step', startMs: at(start), endMs: at(end), text: s.text, ...(s.src.includes(c.closing.failedStep) ? { failedCheck: true } : {}) });
    // a step the end of the footage cuts to less than READABLE_MS is not shown in any readable way: reported, not
    // counted (quick steps mid-run are fine: the next step, not the end, ends them)
    if (end <= start || (end === durationMs && end - start < READABLE_MS)) dropped.push({ text: s.text, atMs: s.atMs, endMs: durationMs });
    // on screen for less than its reading time: legible only to someone who pauses the video
    else if (end - start + READING_SLACK_MS < s.needMs) hurried.push({ text: s.text, atMs: s.atMs, shownMs: end - start, needMs: s.needMs });
  });
  // `cardText`: what the card draws, when it is shorter than the full `text` (which the .vtt keeps)
  cues.push({ kind: 'closing', startMs: at(durationMs), endMs: at(durationMs) + closingMs, text: closingText, ...(verdict ? { verdict: verdict.verdict } : {}), ...(card.cut ? { cardText: `${head}Expected: ${card.expected}\nActual: ${card.actual}` } : {}) });
  return { cues, dropped, hurried, titleMs, closingMs, footageStartMs: titleMs, footageEndMs: at(durationMs), totalMs: at(durationMs) + closingMs };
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
/**
 * Breaks every token longer than `perLine` characters, so libass (which wraps only at spaces) never runs it off the
 * card or the strip: after the last . / _ or - that fits, else before a camelCase capital, anywhere as a last resort. Words that fit are untouched.
 * Live run, 2026-12-18: a key like bookshopWebMenuAndCheckout.paymentMethods.removeButton was clipped on both sides.
 */
export function breakLongTokens(text, perLine) {
  const n = Math.max(4, Math.floor(perLine));
  const chunks = (w) => {
    const out = [];
    let rest = w;
    while (rest.length > n) {
      let cut = -1;
      for (let i = n - 1; i > 0; i -= 1) if ('./_-'.includes(rest[i])) { cut = i + 1; break; }
      // then before a capital that follows a lower-case letter (camelCase), then anywhere
      if (cut < 0) for (let i = n; i > 1; i -= 1) if (/[a-z0-9]/.test(rest[i - 1]) && /[A-Z]/.test(rest[i])) { cut = i; break; }
      if (cut < 0) cut = n;
      out.push(rest.slice(0, cut)); rest = rest.slice(cut);
    }
    return [...out, rest].join('\n');
  };
  return String(text).split('\n').map((l) => l.split(' ').map((w) => (w.length > n ? chunks(w) : w)).join(' ')).join('\n');
}
// the characters a line of bold text holds at `fs` px in `width` px: bold Arial averages about 0.6 em, wider in capitals
export const charsPerLine = (width, fs) => Math.floor(width / (fs * 0.62));

export const trackText = (t) => t.replace(/\{/g, '\uFF5B').replace(/\}/g, '\uFF5D').replace(/\\/g, '\u29F5');

/** The cue texts of an SRT document, in order. */
export const srtTexts = (srt) => String(srt).replace(/\r/g, '').split(/\n\n+/).map((b) => b.split('\n')).filter((l) => l.length >= 3 && /-->/.test(l[1])).map((l) => l.slice(2).join('\n'));

function ffmpegBinary() {
  try { const p = require('ffmpeg-static'); if (p && existsSync(p)) return p; } catch { /* optional dependency absent */ }
  return spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0 ? 'ffmpeg' : undefined;
}
const run = (ffmpeg, args) => spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
/**
 * Whether this ffmpeg can draw the captions: its `subtitles` filter exists only when it was built with libass. A stock
 * Homebrew ffmpeg has none; without this check the run failed with an ffmpeg option error and no word of the cause.
 */
export const drawsCaptions = (ffmpeg) => /\ssubtitles\s+V->V/.test(run(ffmpeg, ['-hide_banner', '-filters']).stdout ?? '');
function durationMs(ffmpeg, file) {
  const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(run(ffmpeg, ['-hide_banner', '-i', file]).stderr ?? '');
  return m ? Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000) : null;
}
/** How many subtitle streams a file carries (a caption track no plain player draws). */
export const subtitleStreams = (ffmpeg, file) => ((run(ffmpeg, ['-hide_banner', '-i', file]).stderr ?? '').match(/Stream #[^\n]*Subtitle:/g) ?? []).length;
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

/**
 * The caption strip under a `size` frame: a font size from the width, and the height of the longest step caption
 * wrapped (the title and the closing have cards of their own, so they never size the strip).
 */
export function bandFor(cues, { width, height: frameH = width * 2 }) {
  // achilles-video's caption is 20 css px with 14 px of padding; a phone screen is about 412 css px wide, so on a
  // recording of the phone's screen the same caption is 20 / 412 of its width
  const u = cssPx({ width, height: frameH });
  const fontSize = Math.max(16, Math.round(20 * u));
  const margin = Math.round(14 * u);
  // a sans glyph averages about 0.55 em: the characters a line holds before libass wraps it
  const perLine = Math.max(8, Math.floor((width - 2 * margin) / (fontSize * 0.55)));
  const strip = cues.filter((q) => !q.kind || q.kind === 'step' || q.kind === 'setup');
  const lines = Math.max(1, ...strip.map((q) => cleanText(q.text).split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0)));
  const height = Math.ceil((lines * fontSize * 1.35 + 2 * margin) / 2) * 2; // even, for yuv420p
  return { fontSize, margin, height, lines };
}

/**
 * The family name a TrueType or OpenType font file declares (its `name` table, name ID 1), which is what libass
 * matches a style's font name against; the file's base name when the table cannot be read. A file named other than
 * its family (zz.ttf holding Courier New) was asked for by its base name, matched nothing and was drawn in the
 * system's Arial, with no check failing.
 */
export function fontFamily(file) {
  const fallback = basename(file, extname(file));
  try {
    const b = readFileSync(file);
    const tables = b.readUInt16BE(4);
    for (let i = 0; i < tables; i += 1) {
      const rec = 12 + i * 16;
      if (b.toString('latin1', rec, rec + 4) !== 'name') continue;
      const at = b.readUInt32BE(rec + 8);
      const count = b.readUInt16BE(at + 2); const strings = at + b.readUInt16BE(at + 4);
      let mac;
      for (let j = 0; j < count; j += 1) {
        const r = at + 6 + j * 12;
        const [platform, , , nameId, length, offset] = [0, 2, 4, 6, 8, 10].map((o) => b.readUInt16BE(r + o));
        if (nameId !== 1) continue;
        const raw = b.subarray(strings + offset, strings + offset + length);
        // Windows and Unicode names are UTF-16BE; a Mac Roman name is read as Latin-1
        if (platform === 3 || platform === 0) return raw.swap16().toString('utf16le').trim() || fallback;
        if (platform === 1) mac ??= raw.toString('latin1').trim();
      }
      return mac || fallback;
    }
  } catch { /* not a font file we can read: the base name */ }
  return fallback;
}

/** One css px of a phone-size page on a recording of `size`: the screen's short side is about 412 css px. */
export const cssPx = ({ width, height }) => Math.min(width, height) / 412;

// achilles-video's palette: the cards' navy, the caption's white, the card subtitle's grey, the closing's labels
export const NAVY = '111827';
const ass = (hex) => `&H00${hex.slice(4, 6)}${hex.slice(2, 4)}${hex.slice(0, 2)}`.toUpperCase();
const assTime = (ms) => {
  const cs = Math.round(ms / 10); const h = Math.floor(cs / 360000); const m = Math.floor(cs / 6000) % 60; const s = Math.floor(cs / 100) % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
/** A closing cue's Expected and Actual as its card draws them (`cardText` when it was shortened), without the verdict line. */
const closingParts = (q) => cleanText(q.cardText ?? q.text).split('\n').slice(q.verdict ? 1 : 0).join('\n').replace(/^Expected: /, '').split(/\nActual: /);
/** The verdict line's size, against the card's text size: achilles-video's 35 css px over its 26 (1.36; twice, then 1.6, was too loud). */
export const VERDICT_SCALE = 1.36;
/**
 * The verdict's mark as an ASS vector drawing `h` px tall (a check, a cross, or a circle with a slash), so it is drawn
 * whatever font libass finds: Arial has no ✓, ✗ or ⊘, and a font without them draws a box or nothing.
 */
export function markDrawing(mark, h) {
  const r = (x) => Math.round(x * h);
  if (mark === 'check') return `m ${r(0)} ${r(0.55)} l ${r(0.14)} ${r(0.41)} l ${r(0.38)} ${r(0.65)} l ${r(0.86)} ${r(0.08)} l ${r(1)} ${r(0.22)} l ${r(0.38)} ${r(0.93)}`;
  if (mark === 'cross') return `m ${r(0.04)} ${r(0.18)} l ${r(0.18)} ${r(0.04)} l ${r(0.5)} ${r(0.36)} l ${r(0.82)} ${r(0.04)} l ${r(0.96)} ${r(0.18)} l ${r(0.64)} ${r(0.5)} l ${r(0.96)} ${r(0.82)} l ${r(0.82)} ${r(0.96)} l ${r(0.5)} ${r(0.64)} l ${r(0.18)} ${r(0.96)} l ${r(0.04)} ${r(0.82)} l ${r(0.36)} ${r(0.5)}`;
  // a ring (outer clockwise, inner counter-clockwise) and a bar across it, top right to bottom left
  const c = 0.5; const ro = 0.48; const ri = 0.36; const k = 0.5523;
  const circle = (rad, cw) => {
    const p = (x, y) => `${r(c + x * rad)} ${r(c + y * rad)}`;
    return cw
      ? `m ${p(0, -1)} b ${p(k, -1)} ${p(1, -k)} ${p(1, 0)} b ${p(1, k)} ${p(k, 1)} ${p(0, 1)} b ${p(-k, 1)} ${p(-1, k)} ${p(-1, 0)} b ${p(-1, -k)} ${p(-k, -1)} ${p(0, -1)}`
      : `m ${p(0, -1)} b ${p(-k, -1)} ${p(-1, -k)} ${p(-1, 0)} b ${p(-1, k)} ${p(-k, 1)} ${p(0, 1)} b ${p(k, 1)} ${p(1, k)} ${p(1, 0)} b ${p(1, -k)} ${p(k, -1)} ${p(0, -1)}`;
  };
  return `${circle(ro, true)} ${circle(ri, false)} m ${r(0.8)} ${r(0.12)} l ${r(0.88)} ${r(0.2)} l ${r(0.2)} ${r(0.88)} l ${r(0.12)} ${r(0.8)}`;
}
/**
 * The closing card's text size: achilles-video's 26 css px at the recording's scale, made smaller only when Expected
 * and Actual, wrapped at the card's width, would not fit in 90% of its height (a landscape recording, a long text).
 */
export function closingFontSize(q, size, band) {
  const u = cssPx(size);
  const side = Math.round(28 * u); const H = size.height + band.height;
  let fs = Math.round(26 * u);
  const [exp, act] = closingParts(q);
  const tall = (f) => {
    // bold glyphs average about 0.6 em; each label line is about half a line of text; one blank line between the two
    const perLine = Math.max(8, Math.floor((size.width - 2 * side) / (f * 0.6)));
    const lines = [exp ?? '', act ?? ''].reduce((n, t) => n + t.split('\n').reduce((m, l) => m + Math.max(1, Math.ceil(l.length / perLine)), 0), 0);
    // the verdict, at VERDICT_SCALE, as it wraps (the mark about two characters wide), and the blank line under it
    const v = verdictLine(q.verdict);
    const perVerdictLine = Math.max(4, Math.floor((size.width - 2 * side) / (f * VERDICT_SCALE * 0.6)));
    const head = v ? (Math.ceil((v.words.length + 2) / perVerdictLine) * VERDICT_SCALE + 1) * f * 1.25 : 0;
    return (lines + 2) * f * 1.25 + head;
  };
  while (fs > 12 && tall(fs) > 0.9 * H) fs = Math.floor(fs * 0.95);
  return fs;
}
/**
 * The cues as an ASS script, styled as achilles-video draws its cards and captions: the title card centred (bold
 * white title, grey label), each step in the strip under the footage (bold white, centred), the closing card centred
 * and bold like the title: the verdict first, large, in its colour with its mark (green ✓ PASSED, red ✗ FAILED, grey
 * ⊘ SKIPPED, ...), then EXPECTED in grey and ACTUAL in the verdict's colour (grey with no verdict) over large white text.
 */
export function toAss(cues, size, band, fontName = 'Arial') {
  const W = size.width; const playY = size.height + band.height;
  // achilles-video's sizes in css px (title 34 bold, its label 18, the closing's labels 15 bold, its text 26), at
  // the recording's scale; the caption is semibold on the web (600, drawn by the system UI font): libass finds only
  // Arial's 400 and 700 on every machine, and side by side with a web video Arial Bold is the match
  const u = cssPx(size);
  const titleFs = Math.round(34 * u); const subFs = Math.round(18 * u); const labelFs = Math.round(15 * u); const bodyFs = Math.round(26 * u);
  const side = Math.round(28 * u);
  // a token longer than its line is broken before libass draws it (libass wraps only at spaces, and clips the rest)
  const text = (t, fs = band.fontSize, width = W - 2 * band.margin) => trackText(breakLongTokens(cleanText(t), charsPerLine(width, fs))).replace(/\n/g, '\\N');
  const body = (q) => {
    if (q.kind === 'title') {
      const [head, ...rest] = cleanText(q.text).split('\n');
      return `{\\b1\\fs${titleFs}}${text(head, titleFs, W - 2 * side)}\\N\\N{\\b0\\fs${subFs}\\c${ass('D1D5DB')}&}${text(rest.join('\n'), subFs, W - 2 * side)}`;
    }
    if (q.kind === 'closing') {
      // what the card draws: the shortened text when Expected and Actual were too long to read within the hold
      const [exp, act] = closingParts(q);
      const fs = closingFontSize(q, size, band);
      const label = (l, hex) => `{\\fs${Math.round(labelFs * fs / bodyFs)}\\fsp3\\c${ass(hex)}&}${l}{\\fsp0}\\N{\\fs${fs}\\c${ass('FFFFFF')}&}`;
      const v = verdictLine(q.verdict);
      const vfs = Math.round(fs * VERDICT_SCALE);
      // the mark drawn as a shape, its height about a capital's, then the verdict's words; a blank line under them
      const head = v ? `{\\fs${vfs}\\c${ass(v.colour)}&\\p1\\pbo${Math.round(vfs * 0.05)}}${markDrawing(v.mark, Math.round(vfs * 0.74))}{\\p0} ${v.words}\\N\\N` : '';
      return `${head}${label('EXPECTED', EXPECTED_COLOUR)}${text(exp ?? '', fs, W - 2 * side)}\\N\\N${label('ACTUAL', actualColour(q.verdict))}${text(act ?? '', fs, W - 2 * side)}`;
    }
    // a step's caption centred in the strip, both ways: one line sits in the middle, not at the top of a strip sized for two
    return `{\\an5\\pos(${Math.round(W / 2)},${size.height + Math.round(band.height / 2)})}${text(q.text)}`;
  };
  const style = (q) => (q.kind === 'title' ? 'Title' : q.kind === 'closing' ? 'Closing' : q.kind === 'setup' ? 'Setup' : 'Step');
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: ${W}\nPlayResY: ${playY}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\n`
    + 'Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, Italic, Alignment, MarginL, MarginR, MarginV, BorderStyle, Outline, Shadow\n'
    + `Style: Step,${fontName},${band.fontSize},${ass('FFFFFF')},&H00000000,&H00000000,1,0,8,${band.margin},${band.margin},${size.height + band.margin},1,0,0\n`
    + `Style: Setup,${fontName},${band.fontSize},${ass('FFFFFF')},&H00000000,&H00000000,1,0,8,${band.margin},${band.margin},${size.height + band.margin},1,0,0\n`
    + `Style: Title,${fontName},${titleFs},${ass('FFFFFF')},&H00000000,&H00000000,1,0,5,${side},${side},0,1,0,0\n`
    + `Style: Closing,${fontName},${bodyFs},${ass('FFFFFF')},&H00000000,&H00000000,1,0,5,${side},${side},0,1,0,0\n\n`
    + `[Events]\nFormat: Layer, Start, End, Style, Text\n${cues.map((q) => `Dialogue: 0,${assTime(q.startMs)},${assTime(q.endMs)},${style(q)},${body(q)}`).join('\n')}\n`;
}

// a path inside an ffmpeg filter argument: ':' , '\\', ',' and quotes are filter syntax
const filterPath = (p) => `'${resolve(p).replace(/\\/g, '/').replace(/'/g, "'\\''").replace(/:/g, '\\:')}'`;

/**
 * Whether the footage was kept: each frame of the captioned copy's footage section, the picture above the strip,
 * against the frame the original shows at that moment (paired by time, as a player would show them). Returns the
 * frames compared, the average PSNR and how many frames fall below FRAME_MIN_PSNR.
 */
function footageKept(ffmpeg, original, captioned, size, layout, dur) {
  const tmp = mkdtempSync(join(tmpdir(), 'achilles-psnr-'));
  const stats = join(tmp, 'psnr.log');
  const r = run(ffmpeg, ['-hide_banner', '-i', captioned, '-i', original, '-lavfi',
    `[0:v]trim=start=${layout.footageStartMs / 1000}:duration=${dur / 1000},setpts=PTS-STARTPTS,crop=${size.width}:${size.height}:0:0[a];[a][1:v]psnr=stats_file=${filterPath(stats)}`, '-f', 'null', '-']);
  const m = /PSNR [^\n]*average:([\d.]+|inf)/.exec(r.stderr ?? '');
  const per = existsSync(stats) ? [...readFileSync(stats, 'utf8').matchAll(/psnr_avg:([\d.]+|inf)/g)].map((x) => (x[1] === 'inf' ? 99 : Number(x[1]))) : [];
  rmSync(tmp, { recursive: true, force: true });
  return { frames: per.length, fps: OUT_FPS, psnr: m ? (m[1] === 'inf' ? 99 : Number(Number(m[1]).toFixed(1))) : null, framesBelow: per.filter((v) => v < FRAME_MIN_PSNR).length };
}

/** Whether a region carries text at `t` seconds: some share of its pixels is bright on the navy (or black) ground. */
function inked(ffmpeg, file, crop, t) {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-ss', String(Math.max(0, t)), '-i', file, '-frames:v', '1', '-vf', `crop=${crop},format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 64 * 1024 * 1024 });
  const px = r.stdout ?? Buffer.alloc(0);
  if (!px.length) return false;
  let lit = 0; for (const b of px) if (b > 128) lit += 1;
  return lit / px.length > 0.002;
}
/** Whether the strip under a `size` frame carries text at `t` seconds. */
export const bandInked = (ffmpeg, file, size, band, t) => inked(ffmpeg, file, `${size.width}:${band.height}:0:${size.height}`, t);
/** Whether a card (the whole frame) carries text at `t` seconds. */
export const cardInked = (ffmpeg, file, size, band, t) => inked(ffmpeg, file, `${size.width}:${size.height + band.height}:0:0`, t);
// Clipped text: the rendered text box reaches past the card or the strip, so its ink touches their outer pixels
// (the cards and the strip keep a side margin, so text that fits never does). EDGE_PX wide, more than EDGE_LIT bright.
const EDGE_PX = 3;
const EDGE_LIT = 2;
function litPixels(ffmpeg, file, crop, t) {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-ss', String(Math.max(0, t)), '-i', file, '-frames:v', '1', '-vf', `crop=${crop},format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 64 * 1024 * 1024 });
  let lit = 0; for (const b of r.stdout ?? []) if (b > 128) lit += 1;
  return lit;
}
/** Whether a card's text (the whole frame) touches its left, right, top or bottom edge at `t` seconds: clipped. */
export function cardClipped(ffmpeg, file, size, band, t) {
  const W = size.width; const H = size.height + band.height;
  return [`${EDGE_PX}:${H}:0:0`, `${EDGE_PX}:${H}:${W - EDGE_PX}:0`, `${W}:${EDGE_PX}:0:0`, `${W}:${EDGE_PX}:0:${H - EDGE_PX}`].some((c) => litPixels(ffmpeg, file, c, t) > EDGE_LIT);
}
/** Whether the strip's caption touches the strip's left, right or bottom edge at `t` seconds: clipped. */
export function bandClipped(ffmpeg, file, size, band, t) {
  const W = size.width; const y = size.height; const h = band.height;
  return [`${EDGE_PX}:${h}:0:${y}`, `${EDGE_PX}:${h}:${W - EDGE_PX}:${y}`, `${W}:${EDGE_PX}:0:${y + h - EDGE_PX}`].some((c) => litPixels(ffmpeg, file, c, t) > EDGE_LIT);
}

// A step's result on screen before the next caption replaces it: the screen should be still for the last
// SETTLED_MS of each step's cue (achilles-watch looks 400 ms before the end, a viewer needs a moment more). Two frames
// differ when more than CHANGED_SHARE of their pixels changed by more than PIXEL_DELTA grey levels: on four live
// Pixel 7 recordings a screen change scored 22% and a still screen 0.0% (a blinking cursor or a small spinner is
// well under 1%).
const SETTLED_MS = 1000;
const PIXEL_DELTA = 24;
const CHANGED_SHARE = 0.02;
const footageFrame = (ffmpeg, file, size, t) => spawnSync(ffmpeg, ['-v', 'error', '-ss', String(Math.max(0, t)), '-i', file, '-frames:v', '1', '-vf', `crop=${size.width}:${size.height}:0:0,scale=270:-2,format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 64 * 1024 * 1024 }).stdout ?? Buffer.alloc(0);
/** The share of pixels that differ between two grey frames of one size (1 when either is missing). */
export function changedShare(a, b) {
  if (!a.length || a.length !== b.length) return 1;
  let n = 0; for (let i = 0; i < a.length; i += 1) if (Math.abs(a[i] - b[i]) > PIXEL_DELTA) n += 1;
  return n / a.length;
}
/**
 * The steps whose screen changed in the last SETTLED_MS of their cue, on the captioned copy (constant frame rate):
 * the frame SETTLED_MS before the cue ends against the last frame of the cue. Such a step's result reached the screen
 * just before the next caption (or the end), so achilles-watch's frame and a viewer may still see the step before.
 * A warning, never a failed check: a screen that animates on its own (a video, a carousel) changes too, and the
 * watcher's verdict decides.
 */
function lateResults(ffmpeg, file, size, cues) {
  const late = [];
  for (const q of cues.filter((c) => c.kind === 'step')) {
    const end = q.endMs / 1000 - 1 / OUT_FPS;
    const from = Math.max(q.startMs / 1000, end - SETTLED_MS / 1000);
    if (end - from < 0.1) continue;
    const share = changedShare(footageFrame(ffmpeg, file, size, from), footageFrame(ffmpeg, file, size, end));
    if (share > CHANGED_SHARE) late.push({ text: q.text, endMs: q.endMs, changedShare: Number(share.toFixed(3)) });
  }
  return late;
}

/** Writes the caption files for one recording. Returns the manifest. */
export function captionRecording(recording, captions, { out, force = false, ffmpeg = ffmpegBinary(), font = process.env.ACHILLES_CAPTION_FONT || null, steps } = {}) {
  if (font && !existsSync(font)) throw Object.assign(new Error(`${font}: no such font file`), { exit: 2 });
  if (!ffmpeg) throw Object.assign(new Error('no ffmpeg: install the optional dependency ffmpeg-static, or put ffmpeg on PATH'), { exit: 2 });
  if (!drawsCaptions(ffmpeg)) throw Object.assign(new Error(`${ffmpeg} cannot draw captions: it has no subtitles filter (built without libass). Install the optional dependency ffmpeg-static (npm install, scripts enabled: it ships with libass), or put an ffmpeg built with libass first on PATH`), { exit: 2 });
  const dir = out ? resolve(out) : dirname(resolve(recording));
  const name = basename(recording, extname(recording));
  const files = { vtt: join(dir, `${name}.vtt`), mp4: join(dir, `${name}.captioned.mp4`), manifest: join(dir, `${name}.captions.json`) };
  if (!force && existsSync(files.mp4)) throw Object.assign(new Error(`${files.mp4} exists; pass --force to replace it`), { exit: 2 });
  const fileDur = durationMs(ffmpeg, recording);
  if (!fileDur) throw Object.assign(new Error(`${recording} is not a readable video`), { exit: 2 });
  // A phone sends no frames while its screen is still: when the screen did not change in the last seconds before the
  // recording was stopped, the file ends at the last change. With `endMs` the footage lasts until the stop, the last
  // frame held, which is what the screen showed; the closing card then never cuts the last step short.
  const holdMs = Number.isInteger(captions.endMs) && captions.endMs > fileDur ? captions.endMs - fileDur : 0;
  const dur = fileDur + holdMs;
  mkdirSync(dir, { recursive: true });
  const layout = layoutCues(captions, dur);
  const { cues, dropped, hurried } = layout;
  writeFileSync(files.vtt, toVtt(cues));
  // the band: one font size for the whole video, tall enough for the longest cue as it wraps at the video's width
  const size = frameSize(ffmpeg, recording);
  if (!size) throw Object.assign(new Error(`${recording} has no video stream`), { exit: 2 });
  const band = bandFor(cues, size);
  const tmp = mkdtempSync(join(tmpdir(), 'achilles-caption-'));
  const ass = join(tmp, 'captions.ass');
  writeFileSync(ass, toAss(cues, size, band, font ? fontFamily(font) : 'Arial'));
  const P = size.height + band.height; const navy = `0x${NAVY}`;
  const card = (ms, tag) => `color=c=${navy}:s=${size.width}x${P}:r=${OUT_FPS}:d=${ms / 1000},format=yuv420p,setsar=1[${tag}]`;
  const graph = `${card(layout.titleMs, 'title')};[0:v]fps=${OUT_FPS}:round=up,${holdMs ? `tpad=stop_mode=clone:stop_duration=${holdMs / 1000},` : ''}pad=${size.width}:${P}:0:0:color=${navy},format=yuv420p,setsar=1[footage];${card(layout.closingMs, 'closing')};`
    + `[title][footage][closing]concat=n=3:v=1:a=0,subtitles=${filterPath(ass)}${font ? `:fontsdir=${filterPath(dirname(resolve(font)))}` : ''}[v]`;
  const audio = /Stream #[^\n]*Audio:/.test(run(ffmpeg, ['-hide_banner', '-i', recording]).stderr ?? '');
  // The title card, then the footage with the strip under it, then the closing card: cards added before and after,
  // never over the footage. A device recording has a variable frame rate with long still stretches (a static screen
  // sends no frames), so captions drawn on its own frames would change only when the screen does; the copy is written
  // at a constant OUT_FPS, showing at every moment the picture the original shows then, each caption on time. No
  // B-frames: with them the mp4's duration ends early on a long last frame (a live Pixel 7 recording, 2026-12-18).
  // The audio, if any, starts with the footage. No caption track: the captions are in the picture.
  const mux = run(ffmpeg, ['-v', 'error', '-y', '-i', recording, '-filter_complex', `${graph}${audio ? `;[0:a]adelay=delays=${layout.titleMs}:all=1[a]` : ''}`,
    '-map', '[v]', ...(audio ? ['-map', '[a]', '-c:a', 'aac'] : []), '-bf', '0',
    '-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    '-metadata', `title=${cleanText(captions.title).replace(/\n/g, ' ')}`, files.mp4]);
  const manifest = { recording: resolve(recording), recordingVideoMd5: videoHash(ffmpeg, recording) ?? null, durationMs: dur, ...(holdMs ? { lastFrameHeldMs: holdMs } : {}), title: cleanText(captions.title), label: captions.label ?? 'run', closing: { expected: cleanText(captions.closing.expected), actual: cleanText(captions.closing.actual), ...(captions.closing.verdict ? { verdict: captions.closing.verdict } : {}), ...(captions.closing.failedStep ? { failedStep: captions.closing.failedStep } : {}) }, cues,
    layout: { titleMs: layout.titleMs, footageStartMs: layout.footageStartMs, footageEndMs: layout.footageEndMs, closingMs: layout.closingMs, totalMs: layout.totalMs },
    band: { top: size.height, height: band.height, fontSize: band.fontSize, font: font ? resolve(font) : 'Arial (system)', ...(font ? { fontFamily: fontFamily(font) } : {}) }, vtt: files.vtt, mp4: null, checks: {} };
  if (dropped.length) {
    manifest.warnings = dropped.map((x) => (x.atMs >= x.endMs
      ? `${x.text.replace(/\n/g, ' / ')} starts at ${x.atMs} ms, at or after the end of the recording (${x.endMs} ms): it is not shown`
      : `${x.text.replace(/\n/g, ' / ')} starts at ${x.atMs} ms, less than ${READABLE_MS} ms before the end of the recording (${x.endMs} ms): it is not readable`));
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
    const kept = footageKept(ffmpeg, recording, files.mp4, size, layout, dur);
    manifest.footage = kept;
    kept.durationMs = durationMs(ffmpeg, files.mp4);
    manifest.checks.footageKept = kept.frames > 0 && Math.abs((kept.durationMs ?? 0) - layout.totalMs) <= DURATION_SLACK_MS
      && kept.psnr != null && kept.psnr >= FOOTAGE_MIN_PSNR && kept.framesBelow / kept.frames <= FOOTAGE_MAX_BELOW;
    // the captions burned: during every cue its strip or card carries text (libass with no font draws nothing, exit 0)
    // never a subtitle-only "captioned" file: the output carries no track at all (the recording's own is left out)
    const tracks = subtitleStreams(ffmpeg, files.mp4);
    manifest.checks.noSubtitleTrack = tracks === 0;
    if (tracks) manifest.warnings = [...(manifest.warnings ?? []), subtitleTrackProblem(tracks, files.mp4)];
    const blank = cues.filter((q) => !(q.kind === 'title' || q.kind === 'closing' ? cardInked : bandInked)(ffmpeg, files.mp4, size, band, (q.startMs + q.endMs) / 2000));
    manifest.checks.captionsBurned = blank.length === 0;
    // every caption and card fits: no rendered text reaches past its card or strip (a long token clipped, live)
    const clipped = cues.filter((q) => (q.kind === 'title' || q.kind === 'closing' ? cardClipped : bandClipped)(ffmpeg, files.mp4, size, band, (q.startMs + q.endMs) / 2000));
    manifest.checks.textFits = clipped.length === 0;
    if (clipped.length) {
      manifest.clipped = clipped.map((q) => `${q.startMs}-${q.endMs} ms (${q.kind}): ${q.text.split('\n')[0].slice(0, 80)}`);
      manifest.warnings = [...(manifest.warnings ?? []), ...manifest.clipped.map((c) => `text clipped at the edge of its ${/closing|title/.test(c) ? 'card' : 'strip'}: ${c}; shorten it, or break the long word`)];
    }
    if (blank.length) manifest.blankCues = blank.map((q) => `${q.startMs}-${q.endMs} ms: ${q.text.split('\n')[0]}`);
    // each step's result still on screen at the end of its cue (a warning: see lateResults)
    const late = lateResults(ffmpeg, files.mp4, size, cues);
    manifest.resultsSettled = late.length === 0;
    // kept apart from `warnings` (which name what makes the run fail): printed as warnings, never failing it
    if (late.length) manifest.lateResults = late.map((x) => ({ ...x, warning: `${x.text.replace(/\n/g, ' / ')}: the screen changed less than ${SETTLED_MS / 1000} s before its caption ends (${Math.round(x.changedShare * 100)}% of the picture), so its result is barely on screen: hold the result before the next caption (the recipe's RESULT_MS)` }));
  }
  rmSync(tmp, { recursive: true, force: true });
  manifest.checks.everyStepShown = dropped.length === 0;
  // every step on screen for its reading time, as in a storyboard video
  // readable: on screen for its reading time, and drawn whole (a clipped caption or card is not readable however long)
  manifest.checks.everyStepReadable = hurried.length === 0 && manifest.checks.textFits !== false;
  if (hurried.length) {
    manifest.warnings = [...(manifest.warnings ?? []), ...hurried.map((x) => `${x.text.replace(/\n/g, ' / ')} is on screen ${(x.shownMs / 1000).toFixed(1)} s, less than its reading time (${(x.needMs / 1000).toFixed(1)} s): await caption() before the step's actions, so the recording holds it`)];
  }
  // the closing card states the run's verdict: without one the reader has to compare two paragraphs, so it is no evidence
  manifest.checks.verdictShown = Boolean(verdictLine(captions.closing.verdict));
  if (!manifest.checks.verdictShown) manifest.warnings = [...(manifest.warnings ?? []), ...verdictProblems(captions)];
  // the steps show the full flow, from a clean start through the actions to the outcome, never only the end state
  const flow = flowProblem(captionsFlowSteps(captions), steps, captions.closing);
  manifest.checks.fullFlow = !flow;
  if (flow) manifest.warnings = [...(manifest.warnings ?? []), flow];
  manifest.status = manifest.mp4 && manifest.checks.decoded && manifest.checks.footageKept && manifest.checks.captionsBurned && manifest.checks.textFits && manifest.checks.noSubtitleTrack && manifest.checks.everyStepShown && manifest.checks.everyStepReadable && manifest.checks.verdictShown && manifest.checks.fullFlow ? 'ok' : 'failed';
  writeFileSync(files.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export function main(argv, { out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`) } = {}) {
  if (argv.includes('--help') || argv.includes('-h')) { out(USAGE); return 0; }
  const flagValue = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const outDir = flagValue('--out');
  const font = flagValue('--font');
  const pos = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--out' && argv[i - 1] !== '--font' && argv[i - 1] !== '--steps');
  let steps;
  try { steps = flagValue('--steps') ? readSteps(flagValue('--steps'), (f) => readFileSync(f, 'utf8')) : undefined; } catch (e) { err(e.message); return 2; }
  const check = argv.includes('--check');
  const capFile = check ? pos[0] : pos[1];
  if (!capFile || (!check && !pos[0])) { err(USAGE); return 2; }
  let captions;
  try { captions = JSON.parse(readFileSync(capFile, 'utf8')); } catch (e) { err(`${capFile}: ${e.message}`); return 2; }
  const problems = checkCaptions(captions);
  if (problems.length) { err(`${capFile} does not validate:\n${problems.map((p) => `  - ${p}`).join('\n')}`); return 2; }
  if (check) {
    const gaps = evidenceProblems(captions, steps);
    if (gaps.length) { err(`${capFile}: valid captions, ${captions.steps.length} steps, but not evidence:\n${gaps.map((p) => `  - ${p}`).join('\n')}`); return 1; }
    out(`${capFile}: valid captions, ${captions.steps.length} steps, verdict ${captions.closing.verdict}`);
    return 0;
  }
  if (!existsSync(pos[0])) { err(`${pos[0]}: no such recording`); return 2; }
  try {
    const m = captionRecording(pos[0], captions, { out: outDir, force: argv.includes('--force'), ...(font ? { font } : {}), ...(steps ? { steps } : {}) });
    out(`${m.status === 'ok' ? 'captioned' : 'captioned, but a check failed'}\n  ${m.mp4 ?? `(no mp4: ${m.checks.mux})`}\n  ${m.vtt}\n  footage kept: ${m.checks.footageKept}${m.footage ? ` (${m.footage.frames} frames at ${m.footage.fps} fps, PSNR ${m.footage.psnr} dB, ${m.footage.framesBelow} below ${FRAME_MIN_PSNR} dB, video ${(m.footage.durationMs / 1000).toFixed(1)} s = title ${(m.layout.titleMs / 1000).toFixed(1)} s + footage ${(m.durationMs / 1000).toFixed(1)} s + closing ${(m.layout.closingMs / 1000).toFixed(1)} s)` : ''}, decoded: ${m.checks.decoded}, captions burned: ${m.checks.captionsBurned}, text fits: ${m.checks.textFits}, no subtitle track: ${m.checks.noSubtitleTrack}, every step shown: ${m.checks.everyStepShown}, every step readable: ${m.checks.everyStepReadable}, verdict shown: ${m.checks.verdictShown}${m.closing.verdict ? ` (${verdictLine(m.closing.verdict).text})` : ''}, full flow: ${m.checks.fullFlow}${m.resultsSettled === false ? `, results settled: false (${m.lateResults.length} step${m.lateResults.length > 1 ? 's' : ''})` : ''}\n  next: watch it, npx --no-install achilles-watch ${m.mp4 ?? '<file>'}`);
    for (const b of m.blankCues ?? []) err(`no caption drawn: ${b} (no font found? pass --font <file.ttf>)`);
    for (const w of [...(m.warnings ?? []), ...(m.lateResults ?? []).map((x) => x.warning)]) err(`warning: ${w}`);
    return m.status === 'ok' ? 0 : 1;
  } catch (e) { err(e.message); return e.exit ?? 2; }
}

// npx runs a bin through a symlink in node_modules/.bin: compare real paths
const realOf = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
if (process.argv[1] && realOf(process.argv[1]) === realOf(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
