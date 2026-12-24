#!/usr/bin/env node
// watch-video.mjs — watch an evidence video the way its reader will, one frame per caption.
//
//   npx --no-install achilles-watch <video.mp4> [--by <role>] [--force] [--steps <record.json>]   write the frames and <name>.watch-<role>.json
//   npx --no-install achilles-watch --check <name>.watch-<role>.json       check the watcher's verdicts
//   npx --no-install achilles-watch --help
//
// WHY. A check that reads a video's metadata says nothing about what its reader sees. Device videos once
// shipped with captions only as an mp4 caption track: every check passed (the track was there, its text
// read back), and no player that opened them showed a caption (a live run, 2026-12-18). A caption that is
// on screen but does not match it (a step done over adb while the screen shows something else) is just as
// wrong for the reader. So the video is watched: whoever cites it looks at a frame from every caption, in
// the file that is attached, decoded the way a plain player decodes it (no caption track rendered), and
// says what they saw.
//
// WHAT IT WRITES, next to the video:
//   <name>.watch/<role>/NN.png      one frame per caption, the one on screen at the moment looked at (a step's
//                                   end, once its action ran; a card's or the setup line's middle), scaled to at
//                                   most 1600 px high; for a device video also NN-band.png, the caption band at
//                                   full resolution;
//   <name>.watch-<role>.json        the frames, each with the caption it should show and `seen: null`.
//
// THE WATCHER fills every frame's `seen` after opening the PNGs (never from the caption list alone):
//   { "captionVisible": true|false,   a caption is on the frame, readable at the frame's size
//     "captionAsRead": "<the caption as read on the frame, word for word>",
//     "captionMatches": true|false,   it says what `caption` says
//     "screenMatches": true|false,    the screen shows what the caption says is happening or was found
//     "note": "<what is wrong, or what was checked>" }
// Each note says what that frame shows, in words of its own: a note copied to another frame, the caption again, or
// fewer than three words is refused. With --steps <record.json> (the reproduction's or the scenario's steps) the watch
// file also lists each step with frame: null, seen: null, note: the watcher names the frame (its n) that shows it,
// seen true or false and what the frame shows of it; --check refuses a step with no frame, not seen, or out of order
// (a sign-in opening the steps, optional: true, may stay unseen), and holds the video to those steps, judged again
// from the manifest by the rule as it is now (lib/full-flow.mjs).
// then runs --check. --check fails (exit 1) when a frame has no verdict, any answer is false, the caption as
// read differs from the expected caption, or the video changed since its frames were taken; and when the closing
// card states no run verdict ("✓ PASSED", "✗ FAILED", ...: the manifest's closing.verdict), or the watcher's
// captionAsRead for the closing card does not open with the verdict's words (the reader must see it, not infer it).
// It fails too when the video's steps show only the end state, not the full flow it demonstrates from a clean start
// (lib/full-flow.mjs: the manifest's steps; an API flow video is not judged).
// One exception: in a run whose closing card says FAILED, the frame of the step the manifest records as the failing
// one (`failedCheck`: a storyboard expectation that did not hold, a failed flow call, a captions file's
// closing.failedStep) may have screenMatches false, with a note saying what the screen shows: its caption states what
// should be there, and the screen shows the failure the verdict reports.
//
// WHERE THE CAPTIONS COME FROM: a device video's <base>.captions.json (achilles-caption: cues with their
// times), a storyboard video's <name>.json (achilles-video: the steps' start times and the closing), or an API
// flow video's <name>.json (achilles-flow's flow.json, or the bundle's video.json copied from it: the beats). A
// video with none has no recorded captions: it cannot be watched for them (exit 2), and is not cited.
//
// Exit 0 written (or --check passed); 1 --check found problems; 2 bad input or no ffmpeg.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { manifestVerdictProblem, verdictLine } from './lib/verdict.mjs';
import { burnedManifestProblem, subtitleTrackProblem } from './lib/burned.mjs';
import { manifestFlowProblem, optionalSteps, readSteps } from './lib/full-flow.mjs';

const require = createRequire(import.meta.url);
const USAGE = `achilles-watch <video.mp4> [--by <role>] [--force] [--steps <record.json>]
achilles-watch --check <name>.watch-<role>.json [--video <the cited video.mp4>]

Takes one frame per caption from the video as a plain player shows it, for the watcher to open and judge:
caption visible, reading as written, and matching its screen. Fill each frame's "seen", then --check.
Rules: skills/evidence-capture/references/evidence-video.md §"Watching a video"`;
const MAX_FRAME_H = 1600;
const ROLE = /^[a-z][a-z0-9-]{0,39}$/;

function ffmpegBinary() {
  try { const p = require('ffmpeg-static'); if (p && existsSync(p)) return p; } catch { /* optional dependency absent */ }
  return spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0 ? 'ffmpeg' : undefined;
}
const run = (ffmpeg, args) => spawnSync(ffmpeg, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
function probe(ffmpeg, file) {
  const e = run(ffmpeg, ['-hide_banner', '-i', file]).stderr ?? '';
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(e);
  const v = /Stream #[^\n]*Video: [^\n]*?, (\d{2,5})x(\d{2,5})/.exec(e);
  return { durationMs: d ? Math.round((Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])) * 1000) : null, width: v ? Number(v[1]) : null, height: v ? Number(v[2]) : null };
}

const clean = (t) => String(t).replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim()).join('\n');

/**
 * The captions a video should show, each with the moment to look at it: from achilles-caption's manifest (a device
 * video) or achilles-video's manifest (a storyboard video). Returns { source, points: [{ atMs, caption }], band? }.
 */
export function captionPoints(video, durationMs) {
  const dir = dirname(resolve(video));
  const name = basename(video).replace(/\.mp4$/i, '');
  const device = join(dir, `${name.replace(/\.captioned$/i, '')}.captions.json`);
  if (/\.captioned$/i.test(name) && existsSync(device)) {
    const m = JSON.parse(readFileSync(device, 'utf8'));
    // a card, or the setup line: looked at in the middle of its time; a step: at its end, once its action ran (the
    // test holds a step's caption for its reading time before acting, as a storyboard does, so earlier in the cue the
    // screen still shows the step before)
    const at = (q) => ((q.kind ?? 'step') === 'step' ? Math.max(q.startMs, q.endMs - 400) : (q.startMs + q.endMs) / 2);
    // a closing card shortened to what is read within its hold draws `cardText`: that is the caption to read on it
    const points = (m.cues ?? []).map((q) => ({ atMs: Math.round(at(q)), caption: clean(q.cardText ?? q.text), kind: q.kind ?? 'step', ...(q.failedCheck ? { failedCheck: true } : {}), ...(q.kind === 'closing' ? { verdict: q.verdict ?? m.closing?.verdict ?? null } : {}) }));
    return { source: 'achilles-caption', manifest: device, points, band: m.band ?? null, verdictProblem: manifestVerdictProblem(m, basename(device)), burnProblem: burnedManifestProblem(m, basename(device)), flowProblem: manifestFlowProblem(m, basename(device)) ?? null };
  }
  const story = join(dir, `${name}.json`);
  if (existsSync(story)) {
    const m = JSON.parse(readFileSync(story, 'utf8'));
    if (m.schema === 'achilles/flow-video@1' && Array.isArray(m.beats)) {
      // achilles-flow's API flow video (flow.json, or the bundle's video.json copied from it): one still per beat (the
      // title card, one per API call, the closing card), each unchanged for its time, so the middle of a beat shows it
      const kind = { title: 'title', call: 'step', closing: 'closing' };
      const points = m.beats.filter((b) => b.caption && Number.isFinite(b.atMs) && Number.isFinite(b.durationMs))
        .map((b) => ({ atMs: Math.round(b.atMs + b.durationMs / 2), caption: clean(b.caption), kind: kind[b.kind] ?? 'step', ...(b.kind === 'call' && b.state === 'fail' ? { failedCheck: true } : {}), ...(b.kind === 'closing' ? { verdict: m.closing?.verdict ?? null } : {}) }));
      return { source: 'achilles-flow', manifest: story, points, verdictProblem: manifestVerdictProblem(m, basename(story)) };
    }
    if (Array.isArray(m.steps) && m.video) {
      // each distinct caption: looked at at the end of its step, once the action ran and settled (the player shows a
      // caption before its action, so earlier the screen still shows the step before); the last step, with no next
      // caption to measure from, inside its reading time
      const steps = m.steps.filter((s, i) => s.caption && (i === 0 || s.caption !== m.steps[i - 1].caption));
      // the captions of the checks that did not hold: their screens show the failure, not what the caption states
      const failing = new Set((m.expectations ?? []).filter((e) => e.held === false && e.caption).map((e) => clean(e.caption)));
      const points = steps.map((s, i) => {
        const next = steps[i + 1]?.atMs;
        const at = next != null ? Math.max(s.atMs, next - 400) : s.atMs + Math.min(1500, Math.max(0, (durationMs - s.atMs) / 2));
        return { atMs: Math.round(at), caption: clean(s.caption), ...(failing.has(clean(s.caption)) ? { failedCheck: true } : {}) };
      });
      const v = verdictLine(m.closing?.verdict);
      if (m.closing) points.push({ atMs: Math.max(0, durationMs - 1500), caption: clean(`${v ? `${v.text}\n` : ''}Expected: ${m.closing.expected}\nActual: ${m.closing.actual}`), kind: 'closing', verdict: m.closing.verdict ?? null });
      return { source: 'achilles-video', manifest: story, points, verdictProblem: manifestVerdictProblem(m, basename(story)), flowProblem: manifestFlowProblem(m, basename(story)) ?? null };
    }
  }
  return null;
}

/** The presentation time (s) of every decoded frame, in order. */
const frameTimes = (ffmpeg, file) => [...(run(ffmpeg, ['-hide_banner', '-i', file, '-map', '0:v:0', '-vf', 'showinfo', '-f', 'null', '-']).stderr ?? '').matchAll(/pts_time:(-?[\d.]+)/g)].map((m) => Number(m[1]));
/** The start time of the frame a player shows at `t` seconds: the last frame starting at or before it. */
export function onScreenAt(times, t) {
  let shown = times.length ? times[0] : 0;
  for (const x of times) { if (x <= t + 1e-6) shown = x; else break; }
  return shown;
}

/** Writes the frames and the watch file for one video. Returns the watch object. */
export function watchVideo(video, { by = 'author', force = false, ffmpeg = ffmpegBinary(), steps } = {}) {
  if (!ffmpeg) throw Object.assign(new Error('no ffmpeg: install the optional dependency ffmpeg-static, or put ffmpeg on PATH'), { exit: 2 });
  if (!ROLE.test(by)) throw Object.assign(new Error(`--by ${by}: a role is lowercase letters, digits and -`), { exit: 2 });
  if (!existsSync(video)) throw Object.assign(new Error(`${video}: no such video`), { exit: 2 });
  if (!/\.mp4$/i.test(video)) throw Object.assign(new Error(`${video}: watch the .mp4 that is attached`), { exit: 2 });
  const info = probe(ffmpeg, video);
  if (!info.durationMs || !info.width) throw Object.assign(new Error(`${video} is not a readable video`), { exit: 2 });
  const caps = captionPoints(video, info.durationMs);
  // held to the reproduction's (or the scenario's) steps when they are given (--steps)
  if (caps && steps && caps.source !== 'achilles-flow') caps.flowProblem = manifestFlowProblem(JSON.parse(readFileSync(caps.manifest, 'utf8')), basename(caps.manifest), steps) ?? null;
  const subtitles = ((run(ffmpeg, ['-hide_banner', '-i', video]).stderr ?? '').match(/Stream #[^\n]*Subtitle:/g) ?? []).length;
  if (!caps || !caps.points.length) throw Object.assign(new Error(`${video}: no captions manifest beside it (<base>.captions.json from achilles-caption, <name>.json from achilles-video, or achilles-flow's flow.json as <name>.json): a video with no recorded captions cannot be watched for them, and is not cited`), { exit: 2 });
  const dir = dirname(resolve(video));
  const name = basename(video).replace(/\.mp4$/i, '');
  const file = join(dir, `${name}.watch-${by}.json`);
  if (existsSync(file) && !force) throw Object.assign(new Error(`${file} exists; pass --force to take the frames again (its verdicts are lost)`), { exit: 2 });
  const frameDir = join(dir, `${name}.watch`, by);
  rmSync(frameDir, { recursive: true, force: true });
  mkdirSync(frameDir, { recursive: true });
  const scale = info.height > MAX_FRAME_H ? `,scale=-2:${MAX_FRAME_H}` : '';
  const times = frameTimes(ffmpeg, video);
  const frames = caps.points.map((p, i) => {
    const n = String(i + 1).padStart(2, '0');
    // the frame on screen at that moment: the last one that starts at or before it (seeking to the moment itself gives
    // the next frame, which on a variable-rate video can be seconds later and carry the next caption)
    const shown = onScreenAt(times, Math.min(p.atMs, info.durationMs - 1) / 1000);
    const t = String(shown);
    const png = join(frameDir, `${n}.png`);
    // a plain decode: no subtitle stream is rendered, so a caption that exists only as a track is not on the frame
    const r = run(ffmpeg, ['-v', 'error', '-y', '-ss', t, '-i', video, '-map', '0:v:0', '-frames:v', '1', '-vf', `format=rgb24${scale}`, png]);
    if (r.status !== 0 || !existsSync(png)) throw Object.assign(new Error(`${video}: no frame at ${t} s: ${(r.stderr ?? '').split('\n')[0]}`), { exit: 2 });
    const frame = { n: i + 1, atMs: p.atMs, frameAtMs: Math.round(shown * 1000), caption: p.caption, frame: png, ...(p.kind ? { kind: p.kind } : {}), ...(p.failedCheck ? { failedCheck: true } : {}), ...(p.kind === 'closing' ? { verdict: p.verdict } : {}) };
    // the strip under the footage at full resolution, for a step's caption (a title or closing card is the whole frame)
    if (caps.band && caps.band.top + caps.band.height <= info.height && !['title', 'closing'].includes(p.kind)) {
      const band = join(frameDir, `${n}-band.png`);
      run(ffmpeg, ['-v', 'error', '-y', '-ss', t, '-i', video, '-map', '0:v:0', '-frames:v', '1', '-vf', `crop=${info.width}:${caps.band.height}:0:${caps.band.top}`, band]);
      if (existsSync(band)) frame.band = band;
    }
    frame.seen = null;
    return frame;
  });
  const watch = {
    video: resolve(video), videoSha256: sha256(video), by, takenAt: new Date().toISOString(), source: caps.source, captions: caps.manifest,
    size: { width: info.width, height: info.height, durationMs: info.durationMs },
    howToWatch: 'Open every frame (and its band) and fill "seen" from what is on it, never from the caption list: captionVisible, captionAsRead (word for word, the closing card\'s verdict line included), captionMatches, screenMatches, note. The first step\'s frame shows the flow\'s starting point (the app or page as a user starts it, not the result page), and the frames together show every step of the flow to its outcome; a frame that does not, screenMatches false with a note. Then: achilles-watch --check <this file>.',
    ...(caps.verdictProblem ? { verdictProblem: caps.verdictProblem } : {}),
    // steps that show only the end state, not the full flow from a clean start (lib/full-flow.mjs)
    ...(caps.flowProblem ? { flowProblem: caps.flowProblem } : {}),
    // --steps: the watcher names, for each step, the frame that shows it (frame: its n), seen and a note
    // an opening sign-in is optional on camera: its frame may stay null
    ...(steps ? { reproduction: steps.map((step) => ({ step, frame: null, seen: null, note: '', ...(optionalSteps(steps).has(step) ? { optional: true } : {}) })) } : {}),
    // captions a reader's player does not draw: a subtitle track, or a manifest that does not show them burned in
    ...((caps && (subtitles || caps.burnProblem)) ? { burnProblems: [subtitleTrackProblem(subtitles, basename(video)), caps.burnProblem].filter(Boolean) } : {}),
    frames,
  };
  writeFileSync(file, `${JSON.stringify(watch, null, 2)}\n`);
  return { ...watch, file };
}

const words = (t) => String(t).toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
/** How closely a caption as read matches the expected one: shared words (with repeats) over the longer list. */
export function readSimilarity(read, expected) {
  const a = words(read); const b = words(expected);
  if (!a.length || !b.length) return 0;
  const pool = new Map(); for (const w of b) pool.set(w, (pool.get(w) ?? 0) + 1);
  let common = 0; for (const w of a) if (pool.get(w)) { common += 1; pool.set(w, pool.get(w) - 1); }
  return common / Math.max(a.length, b.length);
}
export const READ_MIN = 0.8;

/**
 * Whether a closing card as read opens with the verdict's words (a "Verdict" label before it aside): the card states the
 * verdict first, so the words found later, in an Actual that says "login failed" or a word like "bypassed", are not it.
 */
export function readsVerdictFirst(read, verdictWords) {
  const r = words(read); const v = words(verdictWords);
  const from = r[0] === 'verdict' ? 1 : 0;
  return v.length > 0 && v.every((w, i) => r[from + i] === w);
}

/** Checks a filled watch file. Returns a list of problems (empty: watched, every caption visible and matching). */
export function checkWatch(watch, { fileHash = (f) => (existsSync(f) ? sha256(f) : null), readManifest = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null), cited } = {}) {
  const out = [];
  if (!watch || !Array.isArray(watch.frames) || !watch.frames.length) return ['no frames: run achilles-watch <video.mp4> first'];
  const now = fileHash(watch.video);
  if (!now) out.push(`${watch.video} is gone`);
  else if (now !== watch.videoSha256) out.push(`${watch.video} changed after its frames were taken: watch it again (achilles-watch --force)`);
  // --video: the record is of the video cited, not of a copy of another one under its name (a decoy, live 3)
  if (cited) {
    if (typeof watch.video !== 'string' || realOf(watch.video) !== realOf(cited)) out.push(`the record was taken of ${watch.video}, not of the cited video ${cited}: watch the cited video (achilles-watch ${cited} --by <role>)`);
    const held = fileHash(cited);
    if (!held) out.push(`the cited video ${cited} is gone`);
    else if (held !== watch.videoSha256) out.push(`the cited video ${cited} is not the one the record's frames were taken of (its hash differs): watch the cited video`);
  }
  for (const p of watch.burnProblems ?? []) out.push(p);
  // the flow judged again, by the rule as it is now, from the manifest and the steps the record was taken with
  const steps = Array.isArray(watch.reproduction) ? watch.reproduction.map((r) => r.step).filter((x) => typeof x === 'string') : undefined;
  let manifest = null;
  try { manifest = watch.captions ? readManifest(watch.captions) : null; } catch { manifest = null; }
  const flow = manifest ? manifestFlowProblem(manifest, basename(watch.captions), steps?.length ? steps : undefined) : watch.flowProblem;
  if (flow) out.push(flow);
  // the closing card states the run's verdict, first and largest: a card without one is no evidence (a frame taken
  // before this rule has no `kind`; its caption opens with "Expected:" when the card had no verdict line)
  const closings = watch.frames.filter((f) => f.kind === 'closing' || (!f.kind && /^Expected: /.test(String(f.caption))));
  if (!closings.length) out.push('no closing card was watched: an evidence video ends on a closing card that states the run\'s verdict');
  for (const f of closings) {
    const v = verdictLine(f.verdict);
    if (!v) { out.push(`frame ${f.n} (the closing card): it states no verdict, so its reader cannot tell whether the run passed or failed${watch.verdictProblem ? `: ${watch.verdictProblem}` : '; caption the recording again with closing.verdict (achilles-caption) or record the storyboard again (achilles-video)'}`); continue; }
    const read = f.seen?.captionAsRead;
    if (typeof read === 'string' && read.trim() && !readsVerdictFirst(read, v.words)) out.push(`frame ${f.n} (the closing card): the caption as read does not open with the verdict "${v.words}": read the card from its first line, the verdict, or say in seen.note that it is not there`);
  }
  const failedRun = closings.some((f) => f.verdict === 'failed');
  for (const f of watch.frames) {
    const at = `frame ${f.n} (${f.atMs} ms, "${String(f.caption).split('\n').at(-1).slice(0, 60)}")`;
    const s = f.seen;
    if (!s || typeof s !== 'object') { out.push(`${at}: not watched (seen is empty)`); continue; }
    for (const k of ['captionVisible', 'captionMatches', 'screenMatches']) if (typeof s[k] !== 'boolean') out.push(`${at}: seen.${k} is not true or false`);
    if (s.captionVisible === false) { out.push(`${at}: no caption visible${s.note ? `: ${s.note}` : ''}`); continue; }
    if (s.captionMatches === false) out.push(`${at}: the caption on screen is not the one expected${s.note ? `: ${s.note}` : ''}`);
    // a FAILED run's failing step: its caption states what should be on screen, and the screen shows the failure the
    // verdict reports. That one frame may not match, when the manifest records the step as the one that failed and the
    // closing card says FAILED; the watcher says in seen.note what the screen shows instead.
    if (s.screenMatches === false) {
      if (f.failedCheck && failedRun) { if (!String(s.note ?? '').trim()) out.push(`${at}: the run failed at this step, so its screen may differ from its caption, but seen.note is empty: say what the screen shows instead`); }
      else out.push(`${at}: the screen does not show what the caption says${s.note ? `: ${s.note}` : ''}${f.failedCheck ? ' (the run failed at this step, but the closing card does not say FAILED)' : ''}`);
    }
    if (s.captionVisible === true) {
      if (typeof s.captionAsRead !== 'string' || !s.captionAsRead.trim()) out.push(`${at}: seen.captionAsRead is empty: write the caption as read on the frame`);
      else if (readSimilarity(s.captionAsRead, f.caption) < READ_MIN) out.push(`${at}: the caption as read ("${s.captionAsRead.slice(0, 80)}") differs from the expected one`);
    }
    // what the watcher saw on this frame, in words of its own: a note copied to every frame, or the caption again,
    // says nothing about the frame (a bulk-filled watch passed every frame, live 2026-12-20)
    const note = String(s.note ?? '').trim();
    const norm = (t) => words(t).join(' ');
    const twin = watch.frames.find((g) => g.n < f.n && g.seen && norm(g.seen.note ?? '') && norm(g.seen.note) === norm(note));
    if (twin) out.push(`${at}: seen.note is the same as frame ${twin.n}'s ("${note.slice(0, 80)}"): say what this frame shows`);
    else if (note && (norm(note) === norm(f.caption) || norm(note) === norm(s.captionAsRead ?? ''))) out.push(`${at}: seen.note repeats the caption: say what is on the screen`);
    else if (words(note).length < 3 && !(s.screenMatches === false && f.failedCheck)) out.push(`${at}: seen.note names nothing seen ("${note.slice(0, 80)}"): write what is on the frame, in at least three words`);
  }
  // --steps: each step of the reproduction (or scenario) mapped to the frame that shows it, in order
  let prev;
  const optional = optionalSteps(steps);
  for (const r of Array.isArray(watch.reproduction) ? watch.reproduction : []) {
    const step = `reproduction step "${String(r.step).slice(0, 80)}"`;
    // an opening sign-in (optionalSteps) need not be on camera; seen, it is checked like any step
    if (optional.has(r.step) && r.seen !== true) continue;
    if (!Number.isInteger(r.frame) || !watch.frames.some((f) => f.n === r.frame)) { out.push(`${step}: no frame named (frame is not set to a frame's n): name the frame that shows it, or set seen false and say in note what the video shows instead`); continue; }
    if (r.seen !== true) out.push(`${step} is not shown (frame ${r.frame})${r.note ? `: ${r.note}` : ''}`);
    else if (!String(r.note ?? '').trim()) out.push(`${step}: note is empty: say what frame ${r.frame} shows of it`);
    if (prev && r.frame < prev.frame) out.push(`${step} is shown at frame ${r.frame}, before the step before it (frame ${prev.frame}): the video shows the steps out of order`);
    prev = r;
  }
  return out;
}

export function main(argv, { out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`) } = {}) {
  if (argv.includes('--help') || argv.includes('-h')) { out(USAGE); return 0; }
  const flagValue = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const pos = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--by' && argv[i - 1] !== '--steps' && argv[i - 1] !== '--video');
  if (argv.includes('--check')) {
    const f = pos[0];
    if (!f || !existsSync(f)) { err(USAGE); return 2; }
    let watch; try { watch = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { err(`${f}: ${e.message}`); return 2; }
    const problems = checkWatch(watch, flagValue('--video') ? { cited: flagValue('--video') } : {});
    if (problems.length) { err(`${f}: not watched clean\n${problems.map((p) => `  - ${p}`).join('\n')}`); return 1; }
    const verdict = verdictLine(watch.frames.find((f) => f.kind === 'closing')?.verdict);
    // the failing step's frame, accepted under a FAILED card, is named with what its watcher saw on it
    const failing = watch.frames.filter((x) => x.failedCheck && x.seen?.screenMatches === false);
    const matching = failing.length ? `matching its screen except where the run failed (${failing.map((x) => `frame ${x.n}: ${x.seen.note}`).join('; ')})` : 'matching its screen';
    out(`watched: ${watch.frames.length} frames of ${watch.video} by ${watch.by}; every caption visible, as written, and ${matching}; the closing card states ${verdict ? verdict.text : 'its verdict'}`);
    return 0;
  }
  if (!pos[0]) { err(USAGE); return 2; }
  try {
    const w = watchVideo(pos[0], { by: flagValue('--by') ?? 'author', force: argv.includes('--force'), ...(flagValue('--steps') ? { steps: readSteps(flagValue('--steps'), (f) => readFileSync(f, 'utf8')) } : {}) });
    out(`${w.frames.length} frames to watch (${w.source})\n  ${dirname(w.frames[0].frame)}\n  ${w.file}\nOpen each frame, fill its "seen", then: npx --no-install achilles-watch --check ${w.file}`);
    if (w.verdictProblem) err(`warning: ${w.verdictProblem}; --check will fail on it`);
    for (const p of w.burnProblems ?? []) err(`warning: ${p}; --check will fail on it`);
    if (w.flowProblem) err(`warning: ${w.flowProblem}; --check will fail on it`);
    return 0;
  } catch (e) { err(e.message); return e.exit ?? 2; }
}

// npx runs a bin through a symlink in node_modules/.bin: compare real paths
const realOf = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
if (process.argv[1] && realOf(process.argv[1]) === realOf(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
