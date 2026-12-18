#!/usr/bin/env node
// flow.mjs — render an API transcript (schemas/api-transcript.schema.json, written by element-interactions
// for every test that calls steps.api*) as a flow page, a Mermaid sequence, a still and a captioned video.
//
//   npx --no-install achilles-flow <api-transcript.json | dir> [--out <dir>] [--html] [--mermaid] [--png] [--video] [--all] [--force]
//
// INPUT. A transcript file, or a directory searched for api-transcript*.json (Playwright's
// test-results/, an .achilles/runs/ archive, an evidence bundle); copies with the same content are
// rendered once. One output folder per transcript: --out itself for a file, --out/<name> for each
// transcript of a directory; without --out, <transcript dir>/<transcript name>-flow/.
//
// OUTPUT. Default --html --mermaid:
//   flow.html  self-contained (no network): Flow, Sequence and Access matrix views, the payload lens
//              (only the fields a check read, a carried value, or the siblings of a failed value),
//              carried values dashed and labelled "inferred", each call coloured by its checks.
//   flow.mmd   a Mermaid sequenceDiagram for a PR or ticket comment.
//   --png      flow.png: the failing call (or the last call when all pass).
//   --video    flow.mp4 (H.264, yuv420p, faststart, 1280x720) and flow.json, the manifest: a title card,
//              one captioned beat per call (a failing beat held longer), a closing card with the verdict
//              first (passed, failed, skipped or blocked, recorded as closing.verdict as every evidence
//              video's manifest records it: cli/lib/verdict.mjs) and expected against actual. Each beat is a still of the page in its video mode, and the
//              page opens on the title card, so the first frame is the title card. The MP4 is checked
//              as achilles-video --verify checks one (H.264, at least 1280x720, decodes); an existing
//              flow.mp4 is never replaced without --force.
//
// SECRETS. The transcript is redacted when written; achilles-flow masks env secrets again on every
// output (the values of the variables named in E2E_SECRET_ENV and of every variable named like
// PASSWORD, SECRET, TOKEN or API_KEY with 6+ characters) and JWT-shaped strings, as ••••<last 4>.
//
// Exit 0 when everything asked for was written; 1 when a still or video could not be made or the MP4
// fails its checks; 2 for usage, a missing, unreadable or invalid transcript, or no transcript found.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { ffmpegBinary, verifyVideo } from './evidence-video.mjs';
import { beats, mermaid, summary, closing } from './lib/flow-model.mjs';
import { pageHtml } from './lib/flow-page.mjs';

const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), '..', 'schemas', 'api-transcript.schema.json');
const VIEWPORT = { width: 1280, height: 720 };
const FPS = 25;

const HELP = `achilles-flow <api-transcript.json | dir> [--out <dir>] [--html] [--mermaid] [--png] [--video] [--all] [--force]

Renders an API transcript (schemas/api-transcript.schema.json; element-interactions attaches one,
api-transcript.json, to every test that calls steps.api*). A directory is searched for
api-transcript*.json; each transcript gets its own output folder.

  default    flow.html (Flow, Sequence, Access matrix; self-contained) and flow.mmd (Mermaid)
  --png      flow.png, the failing call (or the last call)
  --video    flow.mp4 (H.264, 1280x720, captioned) and its flow.json manifest
  --all      all four
  --out      output folder (a file's, or the parent of one folder per transcript of a directory)
  --force    replace an existing flow.mp4

Env secrets (E2E_SECRET_ENV, *PASSWORD*, *SECRET*, *TOKEN*, *API_KEY*) and JWTs are masked again on output.`;

function fail(msg, code = 2) {
  process.stderr.write(`achilles-flow: ${msg}\n`);
  process.exit(code);
}

// ── input ──

/** Every api-transcript*.json under `dir` (node_modules and .git skipped), sorted. */
export function findTranscripts(dir) {
  const out = [];
  const walk = d => {
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) { if (!['node_modules', '.git'].includes(e.name)) walk(p); }
      else if (e.isFile() && /^api-transcript.*\.json$/.test(e.name)) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

let validator;
/** Schema errors of a parsed transcript, as `<path> <message>` lines (empty when valid). */
export function validateTranscript(t) {
  if (!validator) {
    const ajv = new (Ajv.default || Ajv)({ strict: true, allErrors: true, allowUnionTypes: true, strictSchema: false });
    (addFormats.default || addFormats)(ajv);
    validator = ajv.compile(JSON.parse(readFileSync(SCHEMA, 'utf8')));
  }
  if (validator(t)) return [];
  return (validator.errors ?? []).map(e => `${e.instancePath || '/'} ${e.message}${e.params?.allowedValues ? ` (${e.params.allowedValues.join(', ')})` : ''}${e.params?.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`);
}

/** Reads and validates one transcript: `{ transcript }` or `{ error }` with a message a person can act on. */
export function loadTranscript(file) {
  if (!existsSync(file)) return { error: `${file} does not exist` };
  let t;
  try { t = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return { error: `${file} is not JSON: ${e.message}` }; }
  if (t?.schema !== 'achilles/api-transcript@1') return { error: `${file} is not an API transcript (expected "schema": "achilles/api-transcript@1", got ${JSON.stringify(t?.schema ?? null)})` };
  const errors = validateTranscript(t);
  if (errors.length) return { error: `${file} does not validate against schemas/api-transcript.schema.json:\n${errors.map(e => `  - ${e}`).join('\n')}` };
  return { transcript: t };
}

// ── masking: the env rules of the transcript, applied again to everything written ──

const SECRET_ENV_NAME = /PASSWORD|SECRET|TOKEN|API_KEY/;
const JWT = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
export const maskValue = v => (v.length < 8 ? '••••' : `••••${v.slice(-4)}`);

/** The env values to mask: those named in E2E_SECRET_ENV, and of variables named like a secret with 6+ characters. */
export function envSecrets(env = process.env) {
  const named = new Set(String(env.E2E_SECRET_ENV ?? '').split(',').map(s => s.trim()).filter(Boolean));
  const values = new Set();
  for (const [name, value] of Object.entries(env)) {
    if (typeof value !== 'string' || value === '' || name === 'E2E_SECRET_ENV') continue;
    if (named.has(name) || (SECRET_ENV_NAME.test(name) && value.length >= 6)) values.add(value);
  }
  return [...values].sort((a, b) => b.length - a.length);
}

/** A masker over text, as achilles-video's substituter masks: every known secret value replaced wherever it appears. */
export function masker(env = process.env) {
  const secrets = envSecrets(env);
  let count = 0;
  const text = s => {
    let out = String(s);
    for (const v of secrets) if (out.includes(v)) { const parts = out.split(v); count += parts.length - 1; out = parts.join(maskValue(v)); }
    return out.replace(JWT, j => { count++; return maskValue(j); });
  };
  const deep = v => (typeof v === 'string' ? text(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v);
  return { text, deep, get count() { return count; } };
}

// ── output ──

function slug(s) {
  return String(s).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'transcript';
}

/** Where each transcript's files go. */
export function outputDirs(files, { input, out }) {
  const single = files.length === 1 && !statSync(input).isDirectory();
  const used = new Set();
  return files.map(f => {
    const stem = basename(f, '.json');
    if (single) return out ? resolve(out) : join(dirname(f), `${stem}-flow`);
    if (!out) return join(dirname(f), `${stem}-flow`);
    let name = slug(`${relative(input, dirname(f)) || '.'}-${stem}`.replace(/^\.-/, ''));
    for (let n = 2; used.has(name); n++) name = `${slug(`${relative(input, dirname(f))}-${stem}`)}-${n}`;
    used.add(name);
    return join(resolve(out), name);
  });
}

async function withPage(html, fn) {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  const scratch = mkdtempSync(join(tmpdir(), 'achilles-flow-'));
  try {
    const file = join(scratch, 'flow.html');
    writeFileSync(file, html);
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1, colorScheme: 'dark' });
    const page = await context.newPage();
    return await fn(page, file, scratch);
  } finally {
    await browser.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

// Chromium now and then refuses a capture of a fresh page ("Unable to capture screenshot"): one retry.
async function capture(page, options) {
  try { await page.screenshot(options); } catch {
    await page.waitForTimeout(250);
    await page.screenshot(options);
  }
}

/** flow.png: the failing call, or the last call when all pass. */
export async function renderPng(html, outFile) {
  return withPage(html, async (page, file) => {
    await page.goto(`file://${file}`);
    await page.evaluate(() => window.__flow.focus());
    await capture(page, { path: outFile, fullPage: true });
    return { file: outFile };
  });
}

/**
 * flow.mp4 and its manifest: one still per beat at 1280x720, shown for the beat's time. The page opens
 * in video mode on the title card (#video), so beat 0, the first frame, is the title card.
 */
export async function renderVideo(t, html, outDir, { ffmpeg = ffmpegBinary(), mask = s => s } = {}) {
  if (!ffmpeg) return { problems: ['no ffmpeg (ffmpeg-static or ffmpeg on PATH): the flow video is an MP4 and cannot be encoded without it'] };
  const list = beats(t);
  const mp4 = join(outDir, 'flow.mp4');
  return withPage(html, async (page, file, scratch) => {
    await page.goto(`file://${file}#video`);
    const frames = [];
    let atMs = 0;
    const manifestBeats = [];
    for (const [i, b] of list.entries()) {
      if (i > 0) await page.evaluate(n => window.__flow.beat(n), i);
      const png = join(scratch, `beat-${String(i).padStart(3, '0')}.png`);
      await capture(page, { path: png });
      frames.push({ png, ms: b.ms });
      manifestBeats.push({ n: i, kind: b.kind, ...(b.callId ? { callId: b.callId, state: b.state } : {}), caption: mask(b.kind === 'title' ? `${t.test.title}` : b.caption), atMs, durationMs: b.ms });
      atMs += b.ms;
    }
    // ffmpeg's concat demuxer: each still with its duration (the last one listed twice, as the demuxer needs).
    const listFile = join(scratch, 'beats.txt');
    writeFileSync(listFile, `${frames.map(f => `file '${f.png}'\nduration ${(f.ms / 1000).toFixed(3)}`).join('\n')}\nfile '${frames[frames.length - 1].png}'\n`);
    const r = spawnSync(ffmpeg, ['-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile,
      '-vf', `fps=${FPS},scale=${VIEWPORT.width}:${VIEWPORT.height}:flags=lanczos,format=yuv420p`,
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-tune', 'stillimage', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an',
      '-t', (atMs / 1000).toFixed(3), mp4], { encoding: 'utf8' });
    if (r.status !== 0) return { beats: manifestBeats, problems: [`the MP4 did not encode: ${(r.stderr ?? '').split('\n')[0]}`] };
    const v = verifyVideo(mp4, { ffmpeg });
    return { file: mp4, beats: manifestBeats, totalMs: atMs, ...v };
  });
}

/** Renders one transcript into `outDir`. Returns what was written and any problems. */
export async function renderOne(file, outDir, { html = true, mmd = true, png = false, video = false, force = false, env = process.env } = {}) {
  const loaded = loadTranscript(file);
  if (loaded.error) return { file, error: loaded.error };
  const m = masker(env);
  const t = m.deep(loaded.transcript);
  const page = pageHtml(t);
  const result = { file, out: outDir, written: [], problems: [] };
  mkdirSync(outDir, { recursive: true });
  if (video && existsSync(join(outDir, 'flow.mp4')) && !force) {
    result.problems.push(`${join(outDir, 'flow.mp4')} already exists; an evidence video is never overwritten. Pass --force, or use another --out`);
    video = false;
  }
  if (html) { writeFileSync(join(outDir, 'flow.html'), page); result.written.push(join(outDir, 'flow.html')); }
  if (mmd) { writeFileSync(join(outDir, 'flow.mmd'), m.text(mermaid(t))); result.written.push(join(outDir, 'flow.mmd')); }
  if (png) {
    try { await renderPng(page, join(outDir, 'flow.png')); result.written.push(join(outDir, 'flow.png')); } catch (e) { result.problems.push(`flow.png: ${m.text(String(e?.message ?? e).split('\n')[0])}`); }
  }
  if (video) {
    let v;
    try { v = await renderVideo(t, page, outDir, { mask: m.text }); } catch (e) { v = { problems: [`flow.mp4: ${m.text(String(e?.message ?? e).split('\n')[0])}`] }; }
    const s = summary(t);
    // closing.verdict is the verdict the card states first, in the words every evidence video's manifest uses
    // (cli/lib/verdict.mjs): the sign-off hook and achilles-watch read it there; `headline` is the card's line
    const cl = closing(t);
    const manifest = {
      schema: 'achilles/flow-video@1',
      transcript: resolve(file),
      title: t.test.title,
      test: { file: t.test.file, status: t.test.status },
      verdict: cl.outcome,
      checks: { total: s.checks, failed: s.failedChecks },
      closing: { verdict: cl.outcome, headline: cl.verdict, expected: cl.expected, actual: cl.actual },
      viewport: VIEWPORT,
      beats: v.beats ?? [],
      video: v.file ? { file: v.file, codec: v.codec, width: v.width, height: v.height, durationS: v.durationS, bytes: v.bytes, decoded: v.decoded, problems: v.problems } : { file: null, problems: v.problems },
      generatedAt: new Date().toISOString(),
    };
    writeFileSync(join(outDir, 'flow.json'), `${m.text(JSON.stringify(manifest, null, 2))}\n`);
    result.written.push(join(outDir, 'flow.json'));
    if (v.file) result.written.push(v.file);
    for (const p of v.problems ?? []) result.problems.push(`flow.mp4: ${p}`);
  }
  return result;
}

/** The CLI: parse, find, render. Returns the exit code. */
export async function main(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  const args = [...argv];
  if (args.includes('--help') || args.includes('-h')) { stdout.write(`${HELP}\n`); return 0; }
  let out;
  const oi = args.indexOf('--out');
  if (oi >= 0) {
    out = args[oi + 1];
    if (!out || out.startsWith('--')) { stderr.write('achilles-flow: --out needs a directory\n'); return 2; }
    args.splice(oi, 2);
  }
  const known = new Set(['--html', '--mermaid', '--png', '--video', '--all', '--force']);
  const unknown = args.filter(a => a.startsWith('--') && !known.has(a));
  if (unknown.length) { stderr.write(`achilles-flow: unknown option ${unknown.join(', ')}\n\n${HELP}\n`); return 2; }
  const inputs = args.filter(a => !a.startsWith('--'));
  if (inputs.length !== 1) { stderr.write(`achilles-flow: give one transcript file or directory\n\n${HELP}\n`); return 2; }
  const input = resolve(inputs[0]);
  if (!existsSync(input)) { stderr.write(`achilles-flow: ${inputs[0]} does not exist\n`); return 2; }
  const all = args.includes('--all');
  const picked = ['--html', '--mermaid', '--png', '--video'].some(f => args.includes(f));
  const opts = {
    html: all || !picked || args.includes('--html'),
    mmd: all || !picked || args.includes('--mermaid'),
    png: all || args.includes('--png'),
    video: all || args.includes('--video'),
    force: args.includes('--force'),
    env,
  };
  let files = statSync(input).isDirectory() ? findTranscripts(input) : [input];
  if (files.length === 0) {
    stderr.write(`achilles-flow: no api-transcript*.json under ${inputs[0]}. element-interactions writes one per test that calls steps.api* (api-transcript.json in the test's output folder, test-results/ by default) unless E2E_API_TRANSCRIPT=0 or apiTranscript: false; older element-interactions versions write none.\n`);
    return 2;
  }
  // The same transcript is often in test-results/ twice (the file and Playwright's copy of the attachment) and again in an archive.
  const seen = new Map();
  files = files.filter(f => {
    let h;
    try { h = createHash('sha256').update(readFileSync(f)).digest('hex'); } catch { return true; }
    if (seen.has(h)) return false;
    seen.set(h, f);
    return true;
  });
  const dirs = outputDirs(files, { input, out });
  let code = 0;
  for (const [i, f] of files.entries()) {
    const r = await renderOne(f, dirs[i], opts);
    if (r.error) { stderr.write(`achilles-flow: ${r.error}\n`); code = 2; continue; }
    const show = p => { const rel = relative(process.cwd(), p); return rel && !rel.startsWith('..') ? rel : p; };
    stdout.write(`${show(f)}\n${r.written.map(w => `  ${show(w)}`).join('\n')}\n`);
    for (const p of r.problems) stderr.write(`  problem: ${p}\n`);
    if (r.problems.length && code === 0) code = 1;
  }
  return code;
}

// npx runs a bin through a symlink in node_modules/.bin: compare real paths, or the command silently does nothing
const realOf = p => { try { return realpathSync(p); } catch { return resolve(p); } };
const isMain = !!process.argv[1] && realOf(process.argv[1]) === realOf(fileURLToPath(import.meta.url));
if (isMain) {
  main(process.argv.slice(2)).then(code => process.exit(code), e => fail(String(e?.stack ?? e)));
}
