// Profile in, mods out. Deterministic: the same profile builds the same files.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from './profile.mjs';
import { context, fill } from './render/context.mjs';
import { grants, onboarding, pipeline, stageExtras } from './render/config.mjs';
import * as ref from './render/reference.mjs';
import * as skills from './render/skills.mjs';
import * as docs from './render/docs.mjs';
import { handoverRules, stage, userConfig, workspaceText } from './render/dev.mjs';

export const builderRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMPLATES = join(builderRoot, 'templates');
export const LEARNED = '<!-- learned: everything below this line is kept when the mod is built again -->';
const json = (v) => `${JSON.stringify(v, null, 2)}\n`;

function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    return e.isDirectory() ? walk(full, base) : [relative(base, full)];
  });
}

// Every file of a template folder, tokens filled. Binary-safe is not needed: templates are text.
const fromTemplate = (name, tokens) => Object.fromEntries(walk(join(TEMPLATES, name)).map((f) => [f, fill(readFileSync(join(TEMPLATES, name, f), 'utf8'), tokens)]));
// The shared onboarding steps go into both mods; the QA mod's hooks also name the shared environment.
const qaTokens = (c) => ({ ...c.tokens, __MOD_SHARED_ENV__: c.sharedName.replace(/[\\'`$]/g, '') });

function qaFiles(c) {
  const team = `reference/teams/${c.teamSlug}.md`;
  return {
    ...fromTemplate('shared', c.tokens),
    ...fromTemplate('qa', qaTokens(c)),
    '.claude-plugin/plugin.json': json(docs.qaManifest(c)),
    'config/pipeline.json': json(pipeline(c)),
    'config/onboard.json': json(onboarding(c, 'qa')),
    'config/grants.json': json(grants(c)),
    'README.md': docs.qaReadme(c),
    'docs/setup.md': docs.qaSetup(c),
    'reference/lifecycle.md': ref.lifecycle(c),
    'reference/routing.md': ref.routing(c),
    'reference/environments.md': ref.environments(c),
    'reference/tracker.md': ref.tracker(c),
    'reference/questions.md': ref.questions(c),
    'reference/report.md': ref.report(c),
    'reference/defect-tickets.md': ref.defectTickets(c),
    'reference/test-data.md': ref.testData(c),
    'reference/product.md': ref.product(c),
    ...(c.native.length ? { 'reference/platform.md': ref.platform(c) } : {}),
    [team]: `${ref.team(c)}\n## Learned while testing\n\n${LEARNED}\n`,
    'skills/pickup/SKILL.md': skills.pickup(c),
    'skills/post/SKILL.md': skills.post(c),
    ...(c.owners.prework === 'qa' ? { 'skills/prework/SKILL.md': skills.prework(c) } : {}),
    ...(c.owners.signoff === 'qa' ? { 'skills/signoff/SKILL.md': skills.signoff(c) } : {}),
  };
}

function devFiles(c) {
  const st = stageExtras(c, stage(c));
  const dev = fromTemplate('dev', { ...c.tokens, __DEV_MOD_WORKSPACE__: workspaceText(st) });
  return {
    ...fromTemplate('shared', c.tokens),
    ...dev,
    ...(dev['reference/handover.md'] ? { 'reference/handover.md': `${dev['reference/handover.md'].trimEnd()}\n${handoverRules(c, st)}` } : {}),
    '.claude-plugin/plugin.json': json(docs.devManifest(c, userConfig(c, st))),
    'config/stage.json': json(st),
    'config/onboard.json': json(onboarding(c, 'dev')),
    'README.md': docs.devReadme(c, st),
  };
}

// What a build writes, as { relative path: text }. Pure.
export function render(profile) {
  const v = validate(profile);
  if (!v.ok) {
    const what = [...v.missing.map((f) => `${f.path}: not answered`), ...v.problems, ...v.questions.map((q) => `open question: ${q}`)];
    throw new Error(`The profile is not ready to build (${what.length} problem${what.length === 1 ? '' : 's'}):\n${what.map((x) => `  ${x}`).join('\n')}`);
  }
  const c = context(profile);
  const under = (dir, files) => Object.fromEntries(Object.entries(files).map(([f, text]) => [`${dir}/${f}`, text]));
  return {
    context: c,
    files: {
      '.claude-plugin/marketplace.json': json(docs.marketplace(c)),
      'README.md': docs.rootReadme(c),
      'profile.json': json(profile),
      ...(c.hasQa ? under(c.qaName, qaFiles(c)) : {}),
      ...(c.hasDev ? under(c.devName, devFiles(c)) : {}),
    },
  };
}

// A team's existing conventions file, imported once. From its first section on (the generated header replaces its
// own): a section whose topic the build already renders (a `## ` heading of `head`) joins that section, its table rows
// as bullets and a row the generated table already carries dropped; every other section sits below the learned marker,
// each heading one level down, under a line that says where it came from. A built conventions file brings only what
// it learned. Returns { below, under: Map(generated heading → text) }.
export const importedMark = (file) => `<!-- imported: ${file} -->`;
const underMark = (topic) => `<!-- learned under "${topic}": kept when the mod is built again -->`;
const UNDER = /^<!-- learned under "(.+)": kept when the mod is built again -->$/;

// The blocks an earlier build placed under generated headings: from their mark to the next `## ` heading.
export function underBlocks(text) {
  const out = new Map();
  let cur = null;
  for (const l of text.split('\n')) {
    const m = l.match(UNDER);
    if (m) { cur = m[1]; out.set(cur, []); continue; }
    if (/^## /.test(l)) cur = null;
    if (cur) out.get(cur).push(l);
  }
  return new Map([...out].map(([k, v]) => [k, v.join('\n').trim()]).filter(([, v]) => v));
}

const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((x) => x.trim());
const rowKey = (cs) => cs.slice(0, 2).map((x) => x.replace(/\*\*/g, '').replace(/\s+/g, ' ').toLowerCase()).join(' | ');
// An imported section's lines, ready to join a generated one: a table becomes bullets ("about: who. Column: value"),
// a row the generated section already has is dropped, every other line is kept as written.
function joinSection(lines, generated) {
  const have = new Set(generated.filter((l) => /^\s*\|/.test(l)).map((l) => rowKey(cells(l))));
  const out = [];
  let header = null;
  for (const l of lines) {
    if (!/^\s*\|/.test(l)) { header = null; out.push(l); continue; }
    const cs = cells(l);
    if (!header) { header = cs; continue; }
    if (cs.every((x) => /^:?-+:?$/.test(x)) || have.has(rowKey(cs))) continue;
    const extra = cs.slice(2).map((x, i) => x && `${header[i + 2] ?? ''}: ${x}`.replace(/^: /, '')).filter(Boolean);
    out.push(`- ${cs[0]}: ${cs[1]}${extra.length ? `. ${extra.join('. ')}` : ''}`);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const sectionsOf = (text) => {
  const out = [];
  for (const l of text.split('\n')) {
    const h = l.match(/^## (.+)$/);
    if (h || !out.length) out.push({ heading: h ? h[1].trim() : null, lines: [] });
    if (!h) out.at(-1).lines.push(l);
  }
  return out;
};

export function importConventions(text, file, head = '') {
  if (text.includes(LEARNED)) {
    const [top, below] = text.split(LEARNED);
    return { below: `${importedMark(file)}\n\n${below.trim()}\n`, under: underBlocks(top) };
  }
  const from = text.split('\n').findIndex((l) => /^## /.test(l));
  const generated = new Map(sectionsOf(head).filter((g) => g.heading).map((g) => [g.heading.toLowerCase(), g]));
  const under = new Map();
  const rest = [];
  for (const s of sectionsOf(from < 0 ? text : text.split('\n').slice(from).join('\n'))) {
    const g = s.heading && generated.get(s.heading.toLowerCase());
    const body = g ? joinSection(s.lines, g.lines) : s.lines.map((l) => l.replace(/^(#{2,5}) /, '#$1 ')).join('\n');
    if (g) { if (body) under.set(g.heading, under.has(g.heading) ? `${under.get(g.heading)}\n\n${body}` : body); } else rest.push(s.heading ? `### ${s.heading}\n${body}` : body);
  }
  const kept = rest.join('\n').trim();
  return { below: `${importedMark(file)}\n${kept ? `\n${kept}\n` : ''}`, under };
}

// The generated head with each block placed at the end of its section. A block whose heading is gone moves below the
// marker as a section of its own.
function place(head, under) {
  const lines = head.split('\n');
  const orphans = [];
  for (const [topic, text] of under) {
    const at = lines.findIndex((l) => l.toLowerCase() === `## ${topic}`.toLowerCase());
    if (at < 0) { orphans.push(`### ${topic}\n\n${text}`); continue; }
    let end = lines.findIndex((l, i) => i > at && /^## /.test(l));
    if (end < 0) end = lines.length;
    while (end > at + 1 && lines[end - 1] === '') end -= 1;
    lines.splice(end, 0, '', underMark(topic), '', ...text.split('\n'));
  }
  return { head: lines.join('\n'), orphans: orphans.join('\n\n') };
}

const samePath = (a, b) => { try { return realpathSync(a) === realpathSync(b); } catch { return resolve(a) === resolve(b); } };

// The learned part of the conventions file: what an earlier build kept, plus the team's own file the first time. A
// conventions file that is the built file itself is never imported into itself.
function learned(profile, base, dest, kept, head) {
  const file = profile.team.conventionsFile;
  const none = { below: kept, under: new Map() };
  if (!file || kept.includes(importedMark(file))) return none;
  const path = resolve(base, file);
  if (!existsSync(path)) throw new Error(`team.conventionsFile: ${path} does not exist (paths are relative to the profile)`);
  if (samePath(path, dest)) return none;
  const { below, under } = importConventions(readFileSync(path, 'utf8'), file, head);
  return { below: `\n\n${below}${kept.trim() ? kept : ''}`, under };
}

// base: the profile's folder, against which team.conventionsFile is read.
export function build(profile, out, { base = process.cwd() } = {}) {
  const { context: c, files } = render(profile);
  const stamp = join(out, '.mod-builder.json');
  const before = existsSync(stamp) ? JSON.parse(readFileSync(stamp, 'utf8')).files ?? [] : [];
  for (const [file, text] of Object.entries(files)) {
    const dest = join(out, file);
    mkdirSync(dirname(dest), { recursive: true });
    let body = text;
    // Conventions the pipeline learned while testing live below the marker, or in a block under a generated heading,
    // and survive a rebuild.
    if (body.includes(LEARNED)) {
      const prev = existsSync(dest) ? readFileSync(dest, 'utf8') : '';
      const [prevHead, kept] = prev.includes(LEARNED) ? prev.split(LEARNED) : ['', ''];
      const head = body.split(LEARNED)[0];
      const l = learned(profile, base, dest, kept, head);
      const under = underBlocks(prevHead);
      for (const [k, v] of l.under) under.set(k, under.has(k) ? `${under.get(k)}\n\n${v}` : v);
      const placed = place(head, under);
      const below = `${l.below.trimEnd()}${placed.orphans ? `\n\n${placed.orphans}` : ''}`;
      body = `${placed.head}${LEARNED}${below.trim() ? `${below}\n` : '\n'}`;
    }
    writeFileSync(dest, body);
    if (/scripts\/[^/]+\.mjs$/.test(file)) chmodSync(dest, 0o755);
  }
  const now = Object.keys(files).sort();
  const stale = before.filter((f) => !now.includes(f));
  for (const f of stale) rmSync(join(out, f), { force: true });
  const version = JSON.parse(readFileSync(join(builderRoot, '.claude-plugin', 'plugin.json'), 'utf8')).version;
  writeFileSync(stamp, json({ builder: version, mods: [c.hasQa ? c.qaName : null, c.hasDev ? c.devName : null].filter(Boolean), files: now }));
  return { out, mods: { qa: c.hasQa ? c.qaName : null, dev: c.hasDev ? c.devName : null }, written: now.length, removed: stale };
}

// Checks a built folder without trusting the build: tokens, JSON, links, skills, and the QA mod's own tests.
export function verify(out, { runTests = true } = {}) {
  const problems = [];
  const stamp = join(out, '.mod-builder.json');
  if (!existsSync(stamp)) return { ok: false, problems: [`${out} was not built by the mod builder (no .mod-builder.json)`], checks: [] };
  const { files, mods } = JSON.parse(readFileSync(stamp, 'utf8'));
  const checks = [];
  for (const f of files) {
    const path = join(out, f);
    if (!existsSync(path)) { problems.push(`${f}: listed by the build, missing on disk`); continue; }
    const text = readFileSync(path, 'utf8');
    const token = text.match(/__(?:DEV_)?(?:MOD|COMMAND)[A-Z_]*__/);
    if (token) problems.push(`${f}: unfilled template token ${token[0]}`);
    if (/\bundefined\b|\[object Object\]/.test(text) && /\.(md|json)$/.test(f) && f !== 'profile.json') problems.push(`${f}: carries "undefined" or an unrendered object`);
    if (f.endsWith('.json')) { try { JSON.parse(text); } catch (err) { problems.push(`${f}: not valid JSON (${err.message})`); } }
    if (f.endsWith('.md')) {
      for (const m of text.matchAll(/\]\((?!https?:|#|mailto:)([^)\s]+?)(?:#[^)]*)?\)/g)) {
        if (!existsSync(join(dirname(path), m[1]))) problems.push(`${f}: link to ${m[1]} does not resolve`);
      }
    }
    const skill = f.match(/skills\/([^/]+)\/SKILL\.md$/);
    if (skill && !new RegExp(`^---\\nname: ${skill[1]}\\ndescription: .+\\n---\\n`).test(text)) problems.push(`${f}: frontmatter must open with name: ${skill[1]} and a description`);
  }
  checks.push(`${files.length} files: tokens, JSON, links, skill frontmatter`);
  for (const mod of mods) {
    const manifest = join(out, mod, '.claude-plugin', 'plugin.json');
    if (!existsSync(manifest) || JSON.parse(readFileSync(manifest, 'utf8')).name !== mod) problems.push(`${mod}: plugin manifest missing or named differently`);
    const tests = join(out, mod, 'tests');
    if (runTests && existsSync(tests) && statSync(tests).isDirectory()) {
      const specs = readdirSync(tests).filter((f) => f.endsWith('.test.mjs')).map((f) => join('tests', f));
      const { NODE_TEST_CONTEXT, ...env } = process.env; // a nested runner must report as a top-level one
      const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...specs], { cwd: join(out, mod), encoding: 'utf8', env });
      const tally = (r.stdout.match(/^# pass (\d+)/m) ?? [])[1];
      if (r.status !== 0) problems.push(`${mod}: its own tests fail\n${(r.stdout + r.stderr).split('\n').filter((l) => /not ok|fail|Error/.test(l)).slice(0, 12).join('\n')}`);
      checks.push(`${mod}: ${tally ?? '?'} engine tests ${r.status === 0 ? 'pass' : 'FAIL'}`);
    }
  }
  return { ok: !problems.length, problems, checks };
}
