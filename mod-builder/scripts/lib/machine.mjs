// What an earlier QA set-up left on this machine, read without changing anything: the installed Claude Code plugins
// and marketplaces (through the `claude` CLI, when it is there) and the setting NAMES in each ~/.config/<name>/env
// (never a value). From them it proposes mod.replaces and mod.legacyEnv in the profile's shape, so the person is
// never asked for a setting name or a marketplace id.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { devModName } from './fields.mjs';

// Plugins a mod runs beside, never replaces: Achilles itself and this builder.
const BUILDER = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.claude-plugin', 'plugin.json'), 'utf8')).name;
const BESIDE = ['achilles', BUILDER];

// The setting names the generated QA engine reads (templates/qa/scripts/lib/config.mjs and onboard.mjs): its own
// under the mod's prefix, and the tracker account's.
export const QA_SUFFIXES = ['WEBHOOK_PATH', 'WEBHOOK_TOKEN', 'WORKSPACE', 'ASSIGNEE', 'EXCLUDE', 'TESTER'];
export const TRACKER_SETTINGS = ['TRACKER_EMAIL', 'TRACKER_API_TOKEN', 'TRACKER_API_TOKEN_FILE'];
// The developer mod's plugin settings (render/dev.mjs userConfig).
export const DEV_SETTINGS = ['workspace', 'env', 'appUrl', 'testEmail', 'testPassword', 'trackerEmail', 'trackerToken'];
// Words that mark a setting as the tracker account's, besides the profile's tracker kind and label.
const TRACKER_WORDS = ['tracker', 'jira', 'linear', 'github', 'gh'];

const prefixOf = (name) => name.replace(/-/g, '_').toUpperCase();
const words = (p) => [...new Set([...TRACKER_WORDS, p.tracker?.kind, p.tracker?.label].filter(Boolean).map((w) => String(w).toLowerCase()))];

// The name the QA mod reads for an old settings-file name; the same name when it already is one; null when unknown.
export function qaSetting(old, prefix, trackerWords = TRACKER_WORDS) {
  if (TRACKER_SETTINGS.includes(old) || QA_SUFFIXES.some((s) => old === `${prefix}_${s}`)) return old;
  const own = QA_SUFFIXES.find((s) => old.endsWith(`_${s}`));
  if (own) return `${prefix}_${own}`;
  if (!old.toLowerCase().split('_').some((w) => trackerWords.includes(w))) return null;
  if (/_TOKEN_FILE$/.test(old)) return 'TRACKER_API_TOKEN_FILE';
  if (/_TOKEN$/.test(old)) return 'TRACKER_API_TOKEN';
  if (/_EMAIL$/.test(old)) return 'TRACKER_EMAIL';
  return null;
}

// The name the developer mod reads for an old plugin setting; the same when it already is one; null when unknown.
export function devSetting(old, trackerWords = TRACKER_WORDS) {
  if (DEV_SETTINGS.includes(old)) return old;
  const lower = old.toLowerCase();
  if (!trackerWords.some((w) => lower.startsWith(w))) return null;
  if (/token$/.test(lower)) return 'trackerToken';
  if (/email$/.test(lower)) return 'trackerEmail';
  return null;
}

// Setting names in an env file: the left side of each KEY=value line. The values are never kept.
export function envNames(text) {
  return [...new Set(text.split('\n').map((l) => l.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/)?.[1]).filter(Boolean))];
}

function claudeJson(args) {
  const r = spawnSync('claude', args, { encoding: 'utf8', timeout: 60000 });
  if (r.error) return { error: r.error.code === 'ENOENT' ? 'the claude command is not on PATH' : r.error.message };
  if (r.status !== 0) return { error: (r.stderr || r.stdout || `exit ${r.status}`).trim().split('\n')[0] };
  try { return { value: JSON.parse(r.stdout) }; } catch { return { error: `\`claude ${args.join(' ')}\` gave no JSON (an older Claude Code?)` }; }
}

function settingsFiles(home) {
  const dir = join(home, '.config');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(dir, e.name, 'env')))
    .map((e) => ({ name: e.name, file: `~/.config/${e.name}/env`, names: envNames(readFileSync(join(dir, e.name, 'env'), 'utf8')) }));
}

function userConfigKeys(installPath) {
  const manifest = installPath && join(installPath, '.claude-plugin', 'plugin.json');
  if (!manifest || !existsSync(manifest)) return [];
  try { return Object.keys(JSON.parse(readFileSync(manifest, 'utf8')).userConfig ?? {}); } catch { return []; }
}

// old → new for the names that change; the names nobody reads now, apart.
function mapNames(names, to) {
  const map = {};
  const unknown = [];
  for (const n of names) { const m = to(n); if (m === null) unknown.push(n); else if (m !== n) map[n] = m; }
  return { map, unknown };
}

export function machine(p, { home = homedir() } = {}) {
  if (!p.mod?.name) throw new Error('machine needs mod.name first: the new setting names are derived from it');
  const roles = p.mod.roles ?? [];
  const qa = roles.includes('qa');
  const dev = roles.includes('dev');
  const prefix = prefixOf(p.mod.name);
  const tw = words(p);
  const ownIds = [qa ? `${p.mod.name}@${p.mod.name}` : null, dev ? `${devModName(p)}@${p.mod.name}` : null].filter(Boolean);
  const notes = [];

  const listed = claudeJson(['plugin', 'list', '--json']);
  const markets = claudeJson(['plugin', 'marketplace', 'list', '--json']);
  if (listed.error) notes.push(`Installed plugins not read: ${listed.error}. Read them on a machine where the earlier plugin runs, or from its marketplace.json.`);
  const plugins = [];
  for (const x of Array.isArray(listed.value) ? listed.value : []) {
    const had = plugins.find((y) => y.id === x.id);
    if (had) { if (x.scope && !had.scopes.includes(x.scope)) had.scopes.push(x.scope); continue; }
    plugins.push({ id: x.id, version: x.version ?? null, scopes: x.scope ? [x.scope] : [], installPath: x.installPath ?? null });
  }
  const marketplaces = (Array.isArray(markets.value) ? markets.value : []).map((m) => ({ name: m.name, source: m.repo ?? m.url ?? m.path ?? m.source ?? null }));
  const files = settingsFiles(home);
  const unmapped = [];

  // This mod's own settings file: an earlier version of the mod with this name left it, and the new engine reads it.
  const legacyEnv = [];
  const ownFile = files.find((f) => f.name === p.mod.name);
  if (qa && ownFile) {
    const { map, unknown } = mapNames(ownFile.names, (n) => qaSetting(n, prefix, tw));
    legacyEnv.push(...Object.entries(map).map(([from, to]) => ({ from, to })));
    if (unknown.length) unmapped.push({ in: ownFile.file, names: unknown });
  }

  const replaces = [];
  const also = [];
  const marketRepo = p.mod.marketplace ?? null;
  for (const x of plugins) {
    const [name, market] = x.id.split('@');
    if (BESIDE.includes(name)) continue;
    if (ownIds.includes(x.id)) {
      notes.push(`${x.id} is this mod's own id: it is not a mod.replaces row. Onboarding replaces it in place${qa && ownFile ? `, and its settings file ${ownFile.file} is read through mod.legacyEnv` : ''}.`);
      continue;
    }
    const file = files.find((f) => f.name === name);
    const keys = userConfigKeys(x.installPath);
    const devKeys = keys.filter((k) => devSetting(k, tw) !== null);
    if (qa && file) {
      const { map, unknown } = mapNames(file.names, (n) => qaSetting(n, prefix, tw));
      replaces.push({ plugin: x.id, role: 'qa', ...(Object.keys(map).length ? { settings: map } : {}), why: `its settings file ${file.file} holds ${file.names.length} setting name(s)` });
      if (unknown.length) unmapped.push({ in: file.file, names: unknown });
    } else if (dev && devKeys.length) {
      const { map, unknown } = mapNames(keys, (k) => devSetting(k, tw));
      replaces.push({ plugin: x.id, role: 'dev', ...(Object.keys(map).length ? { settings: map } : {}), why: `its plugin settings include ${devKeys.join(', ')}` });
      if (unknown.length) unmapped.push({ in: x.id, names: unknown });
    } else if (marketRepo && marketplaces.some((m) => m.name === market && m.source === marketRepo)) {
      also.push({ plugin: x.id, why: `installed from ${marketRepo}, where this mod will live; ask whether it is replaced, and by whose machines it runs` });
    }
  }
  if (replaces.length || legacyEnv.length) notes.push('The run-state folder under .achilles/ (mod.replaces[].state) is read from each earlier plugin\'s engine, not proposed here.');
  if (unmapped.length) notes.push('Unmapped names are not read by the new mod; they stay in their file and are not carried over. Tell the person, do not ask them to rename anything.');

  return {
    claude: listed.error ? `not read: ${listed.error}` : 'read',
    plugins: plugins.map(({ installPath, ...rest }) => rest),
    marketplaces,
    settingsFiles: files.map(({ file, names }) => ({ file, names })),
    propose: {
      'mod.replaces': replaces.map(({ why, ...row }) => row),
      'mod.legacyEnv': legacyEnv,
    },
    why: Object.fromEntries(replaces.map((r) => [r.plugin, r.why])),
    ask: also,
    unmapped,
    notes,
  };
}
