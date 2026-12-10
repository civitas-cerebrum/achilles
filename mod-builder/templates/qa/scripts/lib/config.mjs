// Loads the team's pipeline config (config/pipeline.json, config/grants.json) and the machine's own settings
// (workspace, the person's fence, secrets) from the environment or ~/.config/__MOD__/env. Every optional key gets
// its default here, so the rest of the engine never meets a missing one.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const home = (p) => p.replace(/^~/, homedir());

export function parseEnv(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

const list = (v) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

// The shared config with its defaults filled in, plus the machine's own settings from `e`.
export function configFrom(shared, grants, e = {}, envFile = null) {
  const t = shared.tracker ?? {};
  const tracker = {
    kind: 'manual', label: 'the tracker', site: null, project: null, keyPattern: '^[A-Z][A-Z0-9]+-\\d+$', model: 'split',
    teamId: null, readyValue: null, ...t,
    connector: 'connector' in t ? t.connector : t.kind === 'jira' ? 'atlassian' : null,
    types: { tested: [], work: [], rework: null, container: null, ...t.types },
    fields: { tester: null, team: null, readiness: null, ...t.fields },
    statuses: { development: [], merged: [], test: null, tested: null, ignored: [], ...t.statuses },
  };
  const fence = { by: 'project', ...shared.fence };
  if (fence.by === 'tester-field' && !tracker.fields.tester) throw new Error('fence.by is tester-field, but tracker.fields.tester is not set in config/pipeline.json.');
  if (fence.by === 'team' && !(tracker.fields.team && tracker.teamId)) throw new Error('fence.by is team, but tracker.fields.team or tracker.teamId is not set in config/pipeline.json.');
  if (!['tester-field', 'team', 'project'].includes(fence.by)) throw new Error(`fence.by must be tester-field, team or project, not "${fence.by}".`);
  const where = envFile ?? 'the environment';
  if (fence.by === 'tester-field' && !e.__MOD_ENV___TESTER) throw new Error(`__MOD_ENV___TESTER is not set: your ${tracker.label} account id, the Tester this pipeline works for. Set it in ${where}.`);
  if (!e.__MOD_ENV___WORKSPACE) throw new Error(`__MOD_ENV___WORKSPACE is not set: the test project checkout this machine tests from. Set it in ${where}.`);
  const achilles = join(e.__MOD_ENV___WORKSPACE, '.achilles');
  const ob = shared.outbound ?? {};
  return {
    ...shared,
    mod: { name: '__MOD__', role: 'qa', ...shared.mod },
    tracker,
    code: { host: 'manual', repos: [], prBuildRepos: [], ...shared.code },
    envs: { pr: { name: 'the PR build', ...shared.envs?.pr }, shared: { name: 'the shared environment', ...shared.envs?.shared } },
    fence: { ...fence, tester: fence.by === 'tester-field' ? e.__MOD_ENV___TESTER : null, assignee: e.__MOD_ENV___ASSIGNEE || null, exclude: list(e.__MOD_ENV___EXCLUDE) },
    stageOwners: { ...shared.stageOwners },
    follow: { reported: true, headsUp: true, replies: true, mentions: true, ...shared.follow },
    writes: { ...shared.writes },
    poll: { minutes: 20, ...shared.poll },
    listener: { port: 17091, ...shared.listener },
    posting: { mode: 'confirm', ...shared.posting },
    outbound: { unreadablePaths: [], refuseAutomationTalk: false, brevity: {}, templates: {}, ...ob },
    signoff: { minReceiptScore: 13, ...shared.signoff },
    grants: { transitions: [], ...grants },
    role: shared.mod?.role ?? 'qa',
    envFile,
    workspace: e.__MOD_ENV___WORKSPACE,
    achilles,
    dir: join(achilles, '__MOD__'),
    ledger: join(achilles, '__MOD__', 'moves.md'),
    secrets: {
      trackerEmail: e.TRACKER_EMAIL,
      trackerToken: e.TRACKER_API_TOKEN ?? (e.TRACKER_API_TOKEN_FILE && existsSync(home(e.TRACKER_API_TOKEN_FILE))
        ? readFileSync(home(e.TRACKER_API_TOKEN_FILE), 'utf8').trim()
        : undefined),
      webhookPath: e.__MOD_ENV___WEBHOOK_PATH,
      webhookToken: e.__MOD_ENV___WEBHOOK_TOKEN,
    },
  };
}

export function loadConfig(env = process.env, root = pluginRoot) {
  const envFile = env.__MOD_ENV___ENV ?? join(homedir(), '.config', '__MOD__', 'env');
  const raw = { ...(existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {}), ...env };
  const dir = raw.__MOD_ENV___CONFIG_DIR ?? join(root, 'config');
  const shared = readJson(join(dir, 'pipeline.json'));
  const { env: e, used } = migrateEnv(raw, shared.mod?.legacyEnv);
  const grants = existsSync(join(dir, 'grants.json')) ? readJson(join(dir, 'grants.json')) : { transitions: [] };
  return { ...configFrom(shared, grants, e, envFile), legacyNames: used };
}

// Settings an earlier version of this mod read under other names (mod.legacyEnv, old name → new name): an old name
// is read as the new one while the new one is unset, so a machine set up before the rename keeps working until
// `node scripts/onboard.mjs --update` rewrites its file. Returns the settings and the old names in use.
export function migrateEnv(e, legacy = {}) {
  const out = { ...e };
  const used = [];
  for (const [from, to] of Object.entries(legacy ?? {})) {
    if (out[from] === undefined) continue;
    used.push(from);
    if (out[to] === undefined) out[to] = out[from];
  }
  return { env: out, used };
}

// The ticket key pattern of this tracker.
export const keyRe = (cfg) => new RegExp(cfg.tracker.keyPattern);
export const envName = (cfg, id) => cfg.envs[id]?.name ?? id;
