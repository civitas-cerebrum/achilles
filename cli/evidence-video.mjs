#!/usr/bin/env node
// evidence-video.mjs — play a storyboard (schemas/evidence-video.schema.json) into a captioned
// reproduction video a developer with no context can watch.
//
//   npx --no-install achilles-video tests/e2e/evidence/ABC-1-D1.video.json
//   npx --no-install achilles-video <storyboard.json> --check [--steps <record.json>]   validate only, no browser (exit 1: valid, but its
//                                                                  steps show only the end state, not the full flow)
//   npx --no-install achilles-video <storyboard.json> --headed     watch it while it records
//   npx --no-install achilles-video <storyboard.json> --force      replace an earlier recording of the same name
//   npx --no-install achilles-video --verify <file.mp4> [--phone]  check an evidence MP4: H.264, at least HD, decodes
//   npx --no-install achilles-video --policy                       print whether evidence videos are required (on) or opted out (off)
//   npx --no-install achilles-video --help
//
// WHAT A VIDEO IS. An opening card with the title; then each step's caption alone on screen for
// pace.captionMs, then its action at pace.actionMs (slowMo) with the caption still showing; then an
// evidence page built from what the run captured (a downloaded .docx read as paragraphs, an API
// response, plain text), with the decisive text highlighted and scrolled into view; then a closing
// card on its own screen: the run's verdict first, large (a verification "✓ PASSED" or "✗ FAILED", a
// reproduction "✗ DEFECT REPRODUCED", "✓ NOT REPRODUCED" or "⊘ BLOCKED", from what the run showed), then the
// expected and the actual result. Defaults: Full HD (1920x1080),
// 400 ms per action, each caption held for its reading time (400 ms a word, at least 2 s; a repeated
// caption is not held again), 5 s of evidence, 4 s of closing, encoded sharp enough to read text.
//
// ROUTES. A storyboard may name a module (`routes`) that sets up the recorded context before the first
// page opens, e.g. Playwright routes that answer a service with a stand-in. What it declares as its
// `notice` is shown on the title card and kept in the manifest; its `finish()` runs after the last
// step and fails the recording when it throws.
//
// WHAT IT NEVER DOES. Log in on camera (auth runs in a separate, unrecorded context or comes from a
// storage state), show or keep a ${env:NAME} value (masked in captions, captures and the manifest,
// and drawn as dots in the field it is typed into),
// or keep request and response headers.
//
// OUTPUTS (in `out`, default the storyboard's directory): <name>.mp4 (H.264, the file that is
// attached), <name>.webm (the browser's own recording), downloads/<as>, and <name>.json, the manifest:
// every step with its start time in the video, the expectations and whether they held, the captures,
// and the decode check of each video file (codec, size, duration). The MP4 is not optional: without
// ffmpeg (ffmpeg-static or PATH) the run refuses to start, and an MP4 that fails to encode, does not
// decode, is not H.264 or is below 1280x720 (a phone-size viewport excepted) fails the recording.
// Exit 0 when every step ran and every expectation was evaluated; 1 when a step failed (the video is
// still finished, ending on the failure) or the MP4 is unusable; 2 for a storyboard that does not
// validate or an unusable environment.
//
// THE OPT-OUT. Evidence videos are on by default. ACHILLES_EVIDENCE_VIDEO=off (or the brief line
// "Evidence video: off (<reason>)") turns them off for a run; --policy prints the setting the
// environment gives. Off means the recorder is not run at all, not that it records less.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, mkdtempSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import Ajv from 'ajv/dist/2020.js';
import { actualColour, EXPECTED_COLOUR, storyboardVerdict, verdictLine } from './lib/verdict.mjs';
import { subtitleTrackProblem } from './lib/burned.mjs';
import { flowProblem, readSteps, storyboardFlowSteps } from './lib/full-flow.mjs';

const require = createRequire(import.meta.url);
const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), '..', 'schemas', 'evidence-video.schema.json');
const VERBS = ['goto', 'click', 'fill', 'press', 'select', 'check', 'uncheck', 'scroll', 'upload', 'waitFor', 'expect', 'download', 'pause'];
const DEFAULTS = { actionMs: 400, captionMs: 2000, wordMs: 400, settleMs: 1200, evidenceMs: 5000, closingMs: 4000, timeoutMs: 30000, waitMs: 180000 };
const CAP_CSS = 'position:fixed;left:50%;transform:translateX(-50%);bottom:24px;z-index:2147483647;max-width:1100px;background:rgba(17,24,39,.93);color:#fff;font:600 20px/1.35 -apple-system,Segoe UI,Arial,sans-serif;padding:14px 22px;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.35);pointer-events:none;white-space:pre-wrap;overflow-wrap:anywhere;text-align:center';

const HELP = `achilles-video <storyboard.json> [--check [--steps <record.json>]] [--headed] [--force]
achilles-video --verify <file.mp4> [--phone]
achilles-video --policy

Plays an evidence-video storyboard (schemas/evidence-video.schema.json) into <name>.mp4 (H.264, Full HD
by default, never below 1280x720), <name>.webm and the <name>.json manifest. --check validates the
storyboard and exits; an existing recording of the same name is never replaced without --force.
--verify checks an MP4 (H.264, at least 1280x720 unless --phone, decodes) and exits 1 when it falls
short. --policy prints "on" (evidence videos required, the default) or "off" (ACHILLES_EVIDENCE_VIDEO=off).
Rules: skills/evidence-capture/references/evidence-video.md`;
const HD = { width: 1280, height: 720 };

function fail(msg, code = 2) {
  process.stderr.write(`achilles-video: ${msg}\n`);
  process.exit(code);
}

// ── storyboard: validate, then substitute ${run} and ${env:NAME} ──

export function verbOf(action) {
  const verbs = VERBS.filter(v => action[v] !== undefined);
  return verbs;
}

/** Evidence videos are on unless ACHILLES_EVIDENCE_VIDEO says off (off, 0, false, no). */
export function videoPolicy(env = process.env) {
  const value = String(env.ACHILLES_EVIDENCE_VIDEO ?? '').trim().toLowerCase();
  const off = ['off', '0', 'false', 'no'].includes(value);
  return off ? { required: false, setting: 'off', reason: 'opted out: ACHILLES_EVIDENCE_VIDEO=off' } : { required: true, setting: 'on' };
}

/** A phone-size viewport (portrait, 360 to 600 px wide) is the one exception to the HD floor. */
export function isPhoneSize({ width, height }) {
  return width < height && width >= 360 && width <= 600;
}

/** What keeps a decoded video from being an evidence MP4: the codec, the size floor, a failed decode. */
export function videoProblems(info, { phone = false } = {}) {
  const out = [];
  if (!info || info.decoded !== true) out.push(`it does not decode${info?.reason ? ` (${info.reason})` : ''}`);
  if (info?.codec && info.codec !== 'h264') out.push(`its codec is ${info.codec}, not h264`);
  if (!info?.codec) out.push('its codec could not be read');
  if (info?.width && info?.height && !phone && (info.width < HD.width || info.height < HD.height)) out.push(`it is ${info.width}x${info.height}, below ${HD.width}x${HD.height}`);
  if (info?.width && info?.height && phone && !(info.width < info.height && info.width >= 360)) out.push(`it is ${info.width}x${info.height}; a phone-size recording is portrait and at least 360 px wide`);
  // captions only as a track are on no reader's screen (Test Lab, Jira, browser players draw none)
  if (info?.subtitles > 0) out.push(subtitleTrackProblem(info.subtitles, 'it').replace(/^it carries its captions as a subtitle track/, 'it carries a subtitle track').replace('render them into the picture', 'render the captions into the picture'));
  return out;
}

export function checkStoryboard(board) {
  const ajv = new (Ajv.default || Ajv)({ strict: true, allErrors: true, allowUnionTypes: true });
  const validate = ajv.compile(JSON.parse(readFileSync(SCHEMA, 'utf8')));
  const errors = [];
  if (!validate(board)) for (const e of validate.errors ?? []) errors.push(`${e.instancePath || '/'} ${e.message}`);
  const actions = [...(board.steps ?? []).map((s, i) => [`/steps/${i}`, s]), ...((board.auth?.steps ?? []).map((s, i) => [`/auth/steps/${i}`, s]))];
  for (const [at, a] of actions) {
    if (a && typeof a === 'object' && verbOf(a).length > 1) errors.push(`${at} has more than one action (${verbOf(a).join(', ')}); one step, one action`);
    if (typeof a?.caption === 'string' && /\$\{env:/.test(a.caption)) errors.push(`${at} caption uses \${env:…}; a secret is never shown on screen`);
  }
  for (const s of board.auth?.steps ?? []) if (s.caption) errors.push('/auth/steps: login steps are off camera and take no caption');
  const ids = new Set((board.capture ?? []).map(c => c.id));
  const downloads = new Set((board.steps ?? []).filter(s => s.download).map(s => s.download.as));
  for (const [i, b] of (board.evidence?.blocks ?? []).entries()) {
    const sources = ['text', 'download', 'capture'].filter(k => b[k] !== undefined);
    if (sources.length !== 1) errors.push(`/evidence/blocks/${i} needs exactly one of text, download, capture`);
    if (b.capture && !ids.has(b.capture)) errors.push(`/evidence/blocks/${i} names capture "${b.capture}", which /capture does not declare`);
    if (b.download && !downloads.has(b.download)) errors.push(`/evidence/blocks/${i} names download "${b.download}", which no step saves`);
  }
  const vp = { width: board.viewport?.width ?? 1920, height: board.viewport?.height ?? 1080 };
  if (!isPhoneSize(vp) && (vp.width < HD.width || vp.height < HD.height)) errors.push(`/viewport ${vp.width}x${vp.height} is below HD (${HD.width}x${HD.height}); only a phone-size (portrait, 360 to 600 px wide) viewport may be smaller`);
  for (const [i, s] of (board.steps ?? []).entries()) if (s.waitFor?.capture && !ids.has(s.waitFor.capture)) errors.push(`/steps/${i} waits for capture "${s.waitFor.capture}", which /capture does not declare`);
  return errors;
}

export function substituter(env, run) {
  const secrets = new Set();
  const sub = value => (typeof value !== 'string' ? value : value.replace(/\$\{run\}/g, run).replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
    const v = env[name];
    if (v === undefined || v === '') throw new Error(`\${env:${name}} is not set`);
    if (v.length >= 4) secrets.add(v);
    return v;
  }));
  const mask = text => {
    let out = String(text);
    for (const s of secrets) out = out.split(s).join('[REDACTED]');
    return out;
  };
  return { sub, mask, secrets };
}

// ── locators ──

function repository(file) {
  if (!file) return new Map();
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const map = new Map();
  for (const p of data.pages ?? []) for (const e of p.elements ?? []) map.set(`${p.name}.${e.elementName}`, e.selector);
  return map;
}

// A page-repository entry may match a name or text by pattern: { "regex": "...", "flags": "i" }.
export const matcher = v => (v && typeof v === 'object' && typeof v.regex === 'string' ? new RegExp(v.regex, v.flags ?? '') : v);

function locate(page, target, repo, sub = v => v) {
  let t = Object.fromEntries(Object.entries(target).map(([k, v]) => [k, typeof v === 'string' ? sub(v) : v]));
  if (t.page !== undefined) {
    const sel = repo.get(`${t.page}.${t.element}`);
    if (!sel) throw new Error(`page repository has no ${t.page}.${t.element}`);
    t = { ...sel, nth: target.nth };
    if (t.exact === undefined && target.exact !== undefined) t.exact = target.exact;
  }
  const exact = t.exact === true || t.exact === 'true';
  for (const k of ['name', 'text', 'label', 'placeholder']) if (t[k] !== undefined) t[k] = matcher(t[k]);
  let loc;
  // Targets are looked up inside <body>, so the caption on <html> can never be matched or clicked.
  const root = page.locator('body');
  if (t.role) loc = root.getByRole(t.role, t.name !== undefined ? { name: t.name, exact } : {});
  else if (t.text !== undefined) loc = root.getByText(t.text, { exact });
  else if (t.label !== undefined) loc = root.getByLabel(t.label, { exact });
  else if (t.placeholder !== undefined) loc = root.getByPlaceholder(t.placeholder);
  else if (t.testId !== undefined) loc = root.getByTestId(t.testId);
  else if (t.css !== undefined) loc = root.locator(t.css);
  else if (t.xpath !== undefined) loc = page.locator(`xpath=${t.xpath}`);
  else if (t.id !== undefined) loc = page.locator(`#${t.id}`);
  else throw new Error(`unusable target ${JSON.stringify(target)}`);
  return t.nth !== undefined ? loc.nth(t.nth) : loc.first();
}

// ── on-screen layers ──

// How long a caption stays alone on screen: its reading time, never less than pace.captionMs.
export function readingMs(text, pace) {
  const words = String(text).split(/\s+/).filter(Boolean).length;
  return Math.max(pace.captionMs, 400 + words * pace.wordMs);
}

async function caption(page, text) {
  await page.evaluate(([t, css]) => {
    let d = document.getElementById('__achilles_caption');
    if (!d) { d = document.createElement('div'); d.id = '__achilles_caption'; document.documentElement.appendChild(d); }
    d.setAttribute('style', css); d.textContent = t;
  }, [text, CAP_CSS]).catch(() => {});
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const asRegex = s => (/^\/.+\/[a-z]*$/.test(s) ? new RegExp(s.slice(1, s.lastIndexOf('/')), s.slice(s.lastIndexOf('/') + 1).replace('g', '') + 'g') : new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'));
function marked(text, highlight = []) {
  let html = esc(text);
  for (const h of highlight) html = html.replace(asRegex(esc(h)), x => `<mark>${x}</mark>`);
  return html;
}

const PAGE_CSS = `body{font:16px/1.5 -apple-system,Segoe UI,Arial,sans-serif;margin:0;background:#f3f4f6;color:#111}
header{background:#111827;color:#fff;padding:18px 28px;font-size:22px;font-weight:700}
main{padding:20px 28px 160px} .b{background:#fff;border-radius:8px;padding:14px 18px;margin:0 0 14px;box-shadow:0 1px 3px rgba(0,0,0,.12)}
.b.bad{border-left:6px solid #b91c1c} .b h3{margin:0 0 8px;font-size:15px;color:#374151;text-transform:uppercase;letter-spacing:.04em}
pre{white-space:pre-wrap;margin:0;font:14px/1.45 ui-monospace,Menlo,monospace} mark{background:#fde047;padding:0 2px;font-weight:700}
.card{display:flex;flex-direction:column;justify-content:center;align-items:center;height:100vh;background:#111827;color:#fff;text-align:center;padding:0 80px}
.card h1{font-size:34px;margin:0 0 14px;overflow-wrap:anywhere} .card p{font-size:18px;color:#d1d5db;margin:0;white-space:pre-line}
.close{display:flex;flex-direction:column;justify-content:center;height:100vh;background:#111827;color:#fff;padding:0 110px}
.close h2{font-size:15px;letter-spacing:.08em;text-transform:uppercase;margin:0 0 8px;color:#9ca3af} .close p{font-size:26px;line-height:1.4;margin:0 0 36px;overflow-wrap:anywhere}
.close .verdict{display:flex;align-items:center;gap:12px;font-size:35px;font-weight:800;letter-spacing:.02em;margin:0 0 40px}
.close .verdict svg{width:32px;height:32px;flex:none}`;

// The verdict's mark as a shape, not a glyph (a font without ✓, ✗ or ⊘ draws a box): a check, a cross, a slashed ring.
const MARKS = {
  check: '<path d="M2 26 L9 19 L19 30 L41 6 L48 13 L19 44 Z"/>',
  cross: '<path d="M4 11 L11 4 L24 17 L37 4 L44 11 L31 24 L44 37 L37 44 L24 31 L11 44 L4 37 L17 24 Z"/>',
  none: '<circle cx="24" cy="24" r="20" fill="none" stroke="currentColor" stroke-width="6"/><path d="M36 8 L40 12 L12 40 L8 36 Z"/>',
};
/** The closing card's HTML: the verdict first and largest (none when there is no verdict), then Expected and Actual. */
export function closingHtml(expected, actual, verdict) {
  const v = verdictLine(verdict);
  const head = v ? `<div class="verdict" data-verdict="${v.verdict}" style="color:#${v.colour}"><svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true">${MARKS[v.mark]}</svg><span>${esc(v.words)}</span></div>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><style>${PAGE_CSS}</style></head><body><div class="close">${head}<div class="exp"><h2 style="color:#${EXPECTED_COLOUR}">Expected</h2><p>${esc(expected)}</p></div><div class="act"><h2 style="color:#${actualColour(verdict)}">Actual</h2><p>${esc(actual)}</p></div></div></body></html>`;
}

async function closingCard(page, expected, actual, verdict, hold) {
  await page.setContent(closingHtml(expected, actual, verdict));
  await page.waitForTimeout(hold);
}

async function titleCard(page, title, sub, hold) {
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${PAGE_CSS}</style></head><body><div class="card"><h1>${esc(title)}</h1><p>${esc(sub)}</p></div></body></html>`);
  await page.waitForTimeout(hold);
}

// ── evidence sources ──

export function docxParagraphs(file) {
  const r = spawnSync('unzip', ['-p', file, 'word/document.xml'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`cannot read ${file} as .docx`);
  return r.stdout.split(/<\/w:p>/).map(p => p.replace(/<w:tab\/>/g, '\t').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim()).filter(Boolean);
}

export function pick(obj, path) {
  if (!path) return obj;
  return path.split('.').reduce((v, k) => (v === undefined || v === null ? undefined : Array.isArray(v) && /^\d+$/.test(k) ? v[Number(k)] : v[k]), obj);
}

function blockText(block, ctx) {
  if (block.text !== undefined) return ctx.sub(block.text);
  if (block.capture !== undefined) {
    const c = ctx.captures.get(block.capture);
    if (!c) return `(not captured: no ${block.capture} response was seen in this run)`;
    if (block.format) return block.format.replace(/\{([A-Za-z0-9_.]+)\}/g, (_, path) => { const v = pick(c, path); return typeof v === 'string' ? v : JSON.stringify(v ?? null); });
    const v = pick(c, block.pick);
    return typeof v === 'string' ? v : JSON.stringify(v ?? null, null, 2);
  }
  const file = ctx.downloads.get(block.download);
  if (!file) return `(not downloaded: the ${block.download} download did not happen in this run)`;
  let paras = /\.docx$/i.test(file) ? docxParagraphs(file) : readFileSync(file, 'utf8').split('\n');
  if (block.match) paras = paras.filter(p => asRegex(block.match).test(p));
  return paras.join('\n\n');
}

async function evidencePage(page, board, ctx, hold) {
  const blocks = board.evidence.blocks.map(b => {
    const text = ctx.mask(blockText(b, ctx));
    return `<div class="b${b.bad ? ' bad' : ''}"><h3>${esc(b.heading)}</h3><pre>${marked(text, (b.highlight ?? []).map(ctx.sub))}</pre></div>`;
  });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${PAGE_CSS}</style></head><body><header>${esc(board.evidence.title ?? `Evidence: ${board.title}`)}</header><main>${blocks.join('')}</main></body></html>`);
  await page.waitForTimeout(1500);
  const m = page.locator('mark').first();
  if (await m.count()) await m.scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(hold);
}

// ── actions ──

async function act(page, a, ctx) {
  const t = a.timeoutMs ?? (a.waitFor ? DEFAULTS.waitMs : DEFAULTS.timeoutMs);
  const L = target => locate(page, target, ctx.repo, ctx.sub);
  if (a.goto !== undefined) return page.goto(new URL(ctx.sub(a.goto), ctx.baseURL).toString(), { timeout: t });
  if (a.click) return L(a.click).click({ timeout: t });
  if (a.fill) {
    const field = L(a.fill.target);
    // a value from the environment (an account's email, a card number) is drawn as dots, so the picture does not show it
    if (/\$\{env:/.test(a.fill.value)) await field.evaluate((el) => el.style?.setProperty('-webkit-text-security', 'disc', 'important'), undefined, { timeout: t });
    return field.fill(ctx.sub(a.fill.value), { timeout: t });
  }
  if (a.press) return a.press.target ? L(a.press.target).press(a.press.key, { timeout: t }) : page.keyboard.press(a.press.key);
  if (a.select) return L(a.select.target).selectOption(ctx.sub(a.select.value), { timeout: t });
  if (a.check) return L(a.check).check({ timeout: t });
  if (a.uncheck) return L(a.uncheck).uncheck({ timeout: t });
  if (a.scroll) return L(a.scroll).scrollIntoViewIfNeeded({ timeout: t });
  if (a.upload) {
    const file = resolve(ctx.dir, ctx.sub(a.upload.file));
    if (!existsSync(file)) throw new Error(`upload file ${a.upload.file} does not exist`);
    if (a.upload.target) return L(a.upload.target).setInputFiles(file, { timeout: t });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: t }), L(a.upload.click).click({ timeout: t })]);
    return chooser.setFiles(file);
  }
  if (a.waitFor) {
    const w = a.waitFor;
    if (w.capture) {
      const until = Date.now() + t;
      while (!ctx.captures.has(w.capture)) {
        if (Date.now() > until) throw new Error(`no ${w.capture} response within ${t} ms`);
        await page.waitForTimeout(250);
      }
      return;
    }
    if (w.url) return page.waitForURL(u => u.toString().includes(ctx.sub(w.url)), { timeout: t });
    const loc = w.target ? L(w.target) : page.locator('body').getByText(ctx.sub(w.text)).first();
    return loc.waitFor({ state: w.state ?? 'visible', timeout: t });
  }
  if (a.expect) {
    const e = a.expect;
    let held;
    // Text checks read the page, not the caption: the caption sits on <html>, outside <body>.
    if (e.notText !== undefined) held = (await page.locator('body').getByText(ctx.sub(e.notText)).count()) === 0;
    else {
      // a target with a text holds only when that element shows the text: the text was ignored, so an expectation
      // naming the wrong count held on any visible element, and the closing card said PASSED (live, 2026-12-18)
      const loc = e.target
        ? (e.text !== undefined ? L(e.target).filter({ hasText: ctx.sub(e.text) }).first() : L(e.target))
        : page.locator('body').getByText(ctx.sub(e.text)).first();
      held = await loc.waitFor({ state: 'visible', timeout: Math.min(t, 10000) }).then(() => true, () => false);
    }
    ctx.expectations.push({ step: ctx.n, caption: ctx.mask(ctx.cap), held, what: ctx.mask(JSON.stringify(e)) });
    return;
  }
  if (a.download) {
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: t }), L(a.download.click).click({ timeout: t })]);
    const to = join(ctx.out, 'downloads', a.download.as);
    mkdirSync(dirname(to), { recursive: true });
    await dl.saveAs(to);
    ctx.downloads.set(a.download.as, to);
    return;
  }
  if (a.pause !== undefined) return page.waitForTimeout(a.pause);
}

// ── video files ──

export function ffmpegBinary() {
  try {
    const p = require('ffmpeg-static');
    if (p && existsSync(p)) return p;
  } catch { /* optional dependency absent */ }
  const r = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  return r.status === 0 ? 'ffmpeg' : undefined;
}

export function decodeCheck(ffmpeg, file) {
  if (!ffmpeg) return { decoded: null, reason: 'no ffmpeg' };
  const r = spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const info = spawnSync(ffmpeg, ['-i', file], { encoding: 'utf8' });
  const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(info.stderr ?? '');
  const durationS = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
  const v = /Stream #[^\n]*Video: ([a-z0-9_]+)[^\n]*?, (\d{2,5})x(\d{2,5})/.exec(info.stderr ?? '');
  const stream = v ? { codec: v[1], width: Number(v[2]), height: Number(v[3]) } : {};
  const subtitles = ((info.stderr ?? '').match(/Stream #[^\n]*Subtitle:/g) ?? []).length;
  return { subtitles, decoded: r.status === 0 && (r.stderr ?? '').trim() === '', durationS, bytes: statSync(file).size, ...stream, ...(r.status === 0 ? {} : { reason: (r.stderr ?? '').split('\n')[0] }) };
}

/** --verify: the checks an evidence MP4 has to pass before it is cited or attached. */
export function verifyVideo(file, { phone = false, ffmpeg = ffmpegBinary() } = {}) {
  if (!existsSync(file)) return { file, problems: [`${file} does not exist`] };
  if (!/\.mp4$/i.test(file)) return { file, problems: [`${file} is not an .mp4`] };
  if (!ffmpeg) return { file, problems: ['no ffmpeg to read it with (install ffmpeg-static or ffmpeg on PATH)'] };
  const info = decodeCheck(ffmpeg, file);
  return { file, ...info, problems: videoProblems(info, { phone }) };
}

// ── the run ──

export async function play(file, { headed = false, force = false, env = process.env } = {}) {
  const board = JSON.parse(readFileSync(file, 'utf8'));
  const errors = checkStoryboard(board);
  if (errors.length > 0) return { code: 2, errors };
  const dir = dirname(resolve(file));
  const out = resolve(dir, board.out ?? '.');
  const ffmpeg = ffmpegBinary();
  if (!ffmpeg) return { code: 2, unusable: ['no ffmpeg (ffmpeg-static or ffmpeg on PATH): an evidence video is an MP4, and it cannot be encoded without it. Install one and run again; a run that should record no video sets the opt-out (ACHILLES_EVIDENCE_VIDEO=off) instead of calling the recorder'] };
  mkdirSync(out, { recursive: true });
  const taken = ['webm', 'mp4', 'json'].map(x => join(out, `${board.name}.${x}`)).filter(f => existsSync(f));
  if (taken.length > 0 && !force) return { code: 2, errors: [`${taken.join(', ')} already exist${taken.length === 1 ? 's' : ''}; a recording is never overwritten. Use another name, move the old files, or pass --force`] };
  const run = Math.random().toString(36).slice(2, 8);
  const { sub, mask } = substituter(env, run);
  const pace = { ...DEFAULTS, ...(board.pace ?? {}) };
  const viewport = { width: board.viewport?.width ?? 1920, height: board.viewport?.height ?? 1080 };
  const ctx = { dir, out, sub, mask, baseURL: board.baseURL, repo: repository(board.pageRepository && resolve(dir, board.pageRepository)), captures: new Map(), captureLog: [], downloads: new Map(), expectations: [], n: 0, cap: '' };
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({ headless: !headed, slowMo: pace.actionMs });
  const scratch = mkdtempSync(join(tmpdir(), 'achilles-video-'));
  const manifest = { name: board.name, title: board.title, run, startedAt: new Date().toISOString(), status: 'ok', steps: [], expectations: ctx.expectations, captures: ctx.captureLog, downloads: {}, video: {} };
  const common = { viewport, ignoreHTTPSErrors: board.ignoreHTTPSErrors === true, acceptDownloads: true };
  try {
    // Off camera: the login, in its own context, never recorded.
    let storageState;
    if (board.auth?.storageState) storageState = resolve(dir, sub(board.auth.storageState));
    else if (board.auth?.steps) {
      const login = await browser.newContext(common);
      const lp = await login.newPage();
      for (const [i, s] of board.auth.steps.entries()) {
        try {
          await act(lp, s, { ...ctx, n: 0, cap: '' });
        } catch (err) {
          if (s.optional) continue;
          throw new Error(`login step ${i + 1} failed (off camera): ${mask(String(err?.message ?? err).split('\n')[0])}`);
        }
      }
      storageState = join(scratch, 'state.json');
      await login.storageState({ path: storageState });
      await login.close();
    }
    const rec = await browser.newContext({ ...common, ...(storageState ? { storageState } : {}), recordVideo: { dir: scratch, size: viewport } });
    // The storyboard's routes module, before the first page: what it changes is said on the title card.
    let routes;
    if (board.routes) {
      const mod = await import(pathToFileURL(resolve(dir, sub(board.routes))).href);
      const install = mod.default ?? mod.install;
      if (typeof install !== 'function') throw new Error(`routes module ${board.routes} exports no default function`);
      routes = (await install({ context: rec, storyboard: board, env })) ?? {};
      manifest.routes = { module: board.routes, notice: routes.notice ? mask(String(routes.notice)) : null };
    }
    const page = await rec.newPage();
    const started = Date.now();
    page.on('response', async res => {
      const req = res.request();
      for (const c of board.capture ?? []) {
        const url = req.url();
        const hit = c.url.startsWith('/') && c.url.endsWith('/') && c.url.length > 2 ? new RegExp(c.url.slice(1, -1)).test(url) : url.includes(sub(c.url));
        if (!hit || (c.method && req.method() !== c.method)) continue;
        let request = req.postData() ?? null;
        try { request = request === null ? null : JSON.parse(request); } catch { /* not JSON */ }
        let response;
        try { response = await res.json(); } catch { response = (await res.text().catch(() => '')).slice(0, 65536); }
        const entry = JSON.parse(mask(JSON.stringify({ id: c.id, method: req.method(), url: url.replace(/\?.*$/, ''), status: res.status(), request, response, atMs: Date.now() - started })));
        ctx.captures.set(c.id, entry);
        ctx.captureLog.push(entry);
      }
    });
    page.on('load', () => { if (ctx.cap) caption(page, ctx.cap); });
    const kind = board.kind === 'verification' ? 'Verification' : 'Reproduction';
    await titleCard(page, board.title, manifest.routes?.notice ? `${kind}\n${manifest.routes.notice}` : kind, manifest.routes?.notice ? Math.max(2500, readingMs(manifest.routes.notice, pace)) : 2500);
    for (const [i, s] of board.steps.entries()) {
      ctx.n = i + 1;
      const prev = ctx.cap;
      ctx.cap = mask(/^step\s*\d+/i.test(s.caption) ? s.caption : `Step ${i + 1}: ${s.caption}`);
      const entry = { n: ctx.n, caption: ctx.cap, action: verbOf(s)[0] ?? 'narration', atMs: Date.now() - started };
      manifest.steps.push(entry);
      await caption(page, ctx.cap);
      if (ctx.cap !== prev) await page.waitForTimeout(readingMs(ctx.cap, pace));
      try {
        await act(page, s, ctx);
        // Let the screen the action led to be seen before the next caption or action replaces it.
        await page.waitForLoadState('domcontentloaded').catch(() => {});
        await page.waitForTimeout(pace.settleMs);
        await caption(page, ctx.cap);
      } catch (err) {
        const why = mask(String(err?.message ?? err).split('\n')[0]);
        if (s.optional) { entry.skipped = why; continue; }
        entry.error = why;
        manifest.status = 'failed';
        await caption(page, `${ctx.cap}\nThe run stopped here: ${why}`);
        await page.waitForTimeout(pace.closingMs);
        break;
      }
    }
    // The routes module's own check (e.g. nothing it should answer reached the network) fails the recording.
    if (routes?.finish) {
      try {
        await routes.finish();
        manifest.routes.finish = 'ok';
      } catch (err) {
        manifest.routes.finish = mask(String(err?.message ?? err).split('\n')[0]);
        manifest.status = 'failed';
      }
    }
    // The step captions end here: the evidence and closing screens speak for themselves.
    ctx.cap = ''
    if (board.evidence) await evidencePage(page, board, ctx, pace.evidenceMs);
    // The closing gets its own screen, so it never covers the evidence it sums up. It states the
    // storyboard's "actual" only when the run showed it: a stopped run or an expectation that did not
    // hold says that instead, so a recording never claims a defect it did not show.
    const stopped = manifest.steps.find(s => s.error)
    const unmet = ctx.expectations.filter(e => !e.held)
    const actual = stopped
      ? `Not shown in this recording: the run stopped at step ${stopped.n} (${stopped.error}).`
      : unmet.length > 0
        ? `Not shown in this recording: ${unmet.length === 1 ? 'the check at step' : 'the checks at steps'} ${unmet.map(e => e.step).join(', ')} did not hold.`
        : mask(sub(board.closing.actual))
    // The verdict the card states first: what this run showed (a step that stopped it, an expectation that did not
    // hold), never what the storyboard says it should show.
    const verdict = storyboardVerdict(board.kind === 'verification' ? 'verification' : 'reproduction', { stopped: Boolean(stopped), unmet: unmet.length })
    manifest.closing = { expected: mask(sub(board.closing.expected)), actual, shown: !stopped && unmet.length === 0, verdict }
    // Held at least as long as its words take to read, the verdict's included, as the step captions are.
    await closingCard(page, manifest.closing.expected, actual, verdict, readingMs(`${verdictLine(verdict).words} ${manifest.closing.expected} ${actual}`, { ...pace, captionMs: pace.closingMs }));
    const video = page.video();
    await rec.close();
    const webm = join(out, `${board.name}.webm`);
    renameSync(await video.path(), webm);
    manifest.video.webm = { file: webm, ...decodeCheck(ffmpeg, webm) };
    const mp4 = join(out, `${board.name}.mp4`);
    const r = spawnSync(ffmpeg, ['-loglevel', 'error', '-y', '-i', webm, '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-tune', 'stillimage', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-movflags', '+faststart', '-an', mp4], { encoding: 'utf8' });
    if (r.status === 0) {
      const info = decodeCheck(ffmpeg, mp4);
      const problems = videoProblems(info, { phone: isPhoneSize(viewport) });
      manifest.video.mp4 = { file: mp4, ...info, ...(problems.length ? { problems } : {}) };
    } else manifest.video.mp4 = { file: null, problems: [`the MP4 did not encode: ${(r.stderr ?? '').split('\n')[0]}`] };
    for (const [k, v] of ctx.downloads) manifest.downloads[k] = v;
  } finally {
    await browser.close();
    rmSync(scratch, { recursive: true, force: true });
  }
  manifest.finishedAt = new Date().toISOString();
  writeFileSync(join(out, `${board.name}.json`), `${mask(JSON.stringify(manifest, null, 2))}\n`);
  const bad = manifest.status !== 'ok' || manifest.video.webm?.decoded === false || !manifest.video.mp4?.file || (manifest.video.mp4.problems ?? []).length > 0;
  return { code: bad ? 1 : 0, manifest };
}

// npx runs a bin through a symlink in node_modules/.bin: compare real paths, or the command silently does nothing
const realOf = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const isMain = !!process.argv[1] && realOf(process.argv[1]) === realOf(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${HELP}\n`);
    process.exit(0);
  }
  if (args.includes('--policy')) {
    const p = videoPolicy();
    process.stdout.write(`${p.setting}${p.reason ? ` (${p.reason})` : ''}\n`);
    process.exit(0);
  }
  if (args.includes('--verify')) {
    const target = args.find(a => !a.startsWith('--'));
    if (!target) fail('--verify needs an .mp4 path');
    const v = verifyVideo(target, { phone: args.includes('--phone') });
    process.stdout.write(`${JSON.stringify(v, null, 2)}\n`);
    process.exit(v.problems.length === 0 ? 0 : 1);
  }
  const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--steps');
  if (!file) fail(`no storyboard given\n\n${HELP}`);
  if (!existsSync(file)) fail(`${file} does not exist`);
  let board;
  try { board = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { fail(`${file} is not JSON: ${e.message}`); }
  if (args.includes('--check')) {
    const errors = checkStoryboard(board);
    if (errors.length > 0) fail(`${file} does not validate:\n${errors.map(e => `  - ${e}`).join('\n')}`);
    // valid, but evidence only when its steps show the full flow, not only the end state (lib/full-flow.mjs)
    let steps;
    try { steps = args.includes('--steps') ? readSteps(args[args.indexOf('--steps') + 1], (f) => readFileSync(f, 'utf8')) : undefined; } catch (e) { fail(e.message); }
    const flow = flowProblem(storyboardFlowSteps(board), steps, board.closing);
    if (flow) fail(`${file}: valid storyboard, ${board.steps.length} steps, but not evidence:\n  - ${flow}`, 1);
    process.stdout.write(`${file}: valid storyboard, ${board.steps.length} steps\n`);
    process.exit(0);
  }
  play(file, { headed: args.includes('--headed'), force: args.includes('--force') }).then(r => {
    if (r.unusable) fail(r.unusable.join('\n'));
    if (r.errors) fail(`${file} does not validate:\n${r.errors.map(e => `  - ${e}`).join('\n')}`);
    const m = r.manifest;
    const failedStep = m.steps.find(s => s.error);
    process.stdout.write(`${m.status === 'ok' ? 'recorded' : `recorded, stopped at step ${failedStep?.n}: ${failedStep?.error}`}\n  ${m.video.mp4?.file ? `${m.video.mp4.file} (${m.video.mp4.codec ?? '?'} ${m.video.mp4.width ?? '?'}x${m.video.mp4.height ?? '?'}, ${m.video.mp4.durationS ?? '?'} s, decoded: ${m.video.mp4.decoded})` : 'no MP4'}${(m.video.mp4?.problems ?? []).length ? `\n  MP4 problems: ${m.video.mp4.problems.join('; ')}` : ''}\n  ${m.video.webm?.file} (decoded: ${m.video.webm?.decoded})\n  expectations: ${m.expectations.map(e => `${e.held ? 'held' : 'FAILED'} (step ${e.step})`).join(', ') || 'none'}\n  manifest: ${join(dirname(m.video.webm?.file ?? '.'), `${m.name}.json`)}\n`);
    const flow = flowProblem(storyboardFlowSteps(board));
    if (flow) process.stderr.write(`warning: not evidence: ${flow}\n`);
    process.exit(r.code);
  }, e => fail(String(e?.stack ?? e)));
}
