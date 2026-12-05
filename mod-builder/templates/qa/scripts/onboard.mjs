#!/usr/bin/env node
// Onboards a QA engineer's machine to __MOD__, or updates it.
//
//   node scripts/onboard.mjs              first install: finds the test project, asks for your tracker email and API token
//   node scripts/onboard.mjs --update     latest Achilles and __MOD__, then doctor
//   both check the Claude Code version, gh access to every repository, and that the tracker's connector is signed in
//   (they offer to sign in when it is not); both rewrite setting names an earlier version of this mod used, install
//   from the marketplace config/onboard.json names (from this checkout while that remote does not serve this mod yet),
//   and offer to move the machine off an earlier plugin this mod replaces, carrying its settings file over
//   options: --dry-run (print, change nothing) · --yes (accept every replacement and default it proposes) · --webhook
//            --workspace <path> (found by itself in child folders) · --email <address> · --token-file <path>
//            --assignee <account id> (only one developer's tickets) · --exclude <KEY,KEY>
//            --source <where this mod's marketplace lives: a path, owner/repo or git URL>
//
// Run it in a terminal: it asks questions. Nothing is replaced without a yes.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseEnv, pluginRoot } from './lib/config.mjs';
import { home, ownMarket, readOnboard, session } from './lib/onboarding.mjs';
import { jiraClient } from './lib/trackers/jira.mjs';

const PREFIX = '__MOD_ENV__';
const cfg = JSON.parse(readFileSync(join(pluginRoot, 'config', 'pipeline.json'), 'utf8'));
const ob = readOnboard(pluginRoot);
const label = cfg.tracker.label;
const market = ownMarket(pluginRoot, ob.marketplace.name);
const CONFIG_DIR = join(homedir(), '.config', '__MOD__');
const ENV_FILE = process.env.__MOD_ENV___ENV ?? join(CONFIG_DIR, 'env');
const LEGACY = cfg.mod?.legacyEnv ?? {};

const { values: opt } = parseArgs({
  options: {
    update: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, yes: { type: 'boolean' }, webhook: { type: 'boolean' },
    assignee: { type: 'string' }, exclude: { type: 'string' }, workspace: { type: 'string' }, email: { type: 'string' }, 'token-file': { type: 'string' }, source: { type: 'string' },
  },
});
const s = session({ opt, ob, configDir: CONFIG_DIR, title: '__MOD__' });
const { dry, say, ok, fail, ask } = s;

const readEnv = (file) => (existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {});

// The settings file with every name an earlier version of this mod used under its current name. `carried`: settings
// of an earlier plugin this mod replaces; the file's own values win over them.
function current(carried = {}) {
  const own = readEnv(ENV_FILE);
  const raw = { ...carried, ...own };
  const added = Object.keys(carried).filter((k) => own[k] === undefined);
  const renamed = Object.entries(LEGACY).filter(([from]) => raw[from] !== undefined);
  const env = Object.fromEntries(Object.entries(raw).filter(([k]) => !(k in LEGACY)));
  for (const [from, to] of renamed) if (env[to] === undefined) env[to] = raw[from];
  return { env, renamed, added };
}

// An earlier plugin's settings file, by the same layout: ~/.config/<its name>/env.
const earlierEnv = (r) => readEnv(join(homedir(), '.config', r.plugin.split('@')[0], 'env'));
const ours = (k) => k.startsWith(`${PREFIX}_`) || k.startsWith('TRACKER_') || k in LEGACY;

// Your tracker account: the email, a token file that exists (a stale path is asked again), and the account the token
// signs in as, which becomes the Tester this pipeline works for.
async function account(env) {
  if (cfg.tracker.kind !== 'jira') return {};
  console.log(`\n${label} account`);
  const email = opt.email ?? await ask(`Your ${label} email`, env.TRACKER_EMAIL);
  if (!email) throw new Error(`No ${label} email given`);
  let tokenFile = opt['token-file'] ?? env.TRACKER_API_TOKEN_FILE;
  const inline = !opt['token-file'] && !tokenFile ? env.TRACKER_API_TOKEN : undefined;
  let pasted;
  if (!inline && (!tokenFile || !existsSync(home(tokenFile)))) {
    if (tokenFile) say('!', `the token file ${tokenFile} does not exist (any more)`);
    const hint = ob.token ? ` (${ob.token.where}: ${ob.token.url})` : '';
    const answer = await ask(`Path of a file holding only your ${label} API token, or leave empty to paste the token now${hint}`, '');
    if (answer) {
      if (!existsSync(home(answer))) throw new Error(`${answer} does not exist`);
      tokenFile = answer;
    } else {
      tokenFile = join(CONFIG_DIR, 'tracker-token');
      pasted = await ask(`${label} API token${hint}`, '');
      if (!pasted) throw new Error(`No ${label} API token given`);
      if (dry) say('·', `would write the token to ${tokenFile} (readable only by you)`);
      else { mkdirSync(CONFIG_DIR, { recursive: true }); writeFileSync(tokenFile, `${pasted}\n`, { mode: 0o600 }); chmodSync(tokenFile, 0o600); }
    }
  }
  const token = inline ?? pasted ?? (existsSync(home(tokenFile)) ? readFileSync(home(tokenFile), 'utf8').trim() : null);
  if (!token) return { email, tokenFile };
  let me;
  try { me = await jiraClient({ site: cfg.tracker.site, email, token, label }).myself(); } catch (err) { throw new Error(`The ${label} token does not work: ${err.message}`); }
  ok(`${label} signs in as ${me.displayName}${cfg.fence.by === 'tester-field' ? ': the pipeline works on tickets whose Tester is you' : ''}`);
  return { email, tokenFile: inline ? undefined : tokenFile, accountId: me.accountId };
}

function writeEnv(env, values, renamed) {
  const next = { ...env, ...Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined && v !== null && v !== '')) };
  for (const [from, to] of renamed) say('·', `${dry ? 'would rename' : 'renamed'} ${from} to ${to} (the name this mod reads now)`);
  if (dry) return say('·', `would write ${ENV_FILE} (${Object.keys(next).join(', ')})`);
  mkdirSync(join(ENV_FILE, '..'), { recursive: true });
  writeFileSync(ENV_FILE, `${Object.entries(next).map(([k, v]) => `${k}=${v}`).join('\n')}\n`, { mode: 0o600 });
  chmodSync(ENV_FILE, 0o600);
  ok(`settings written to ${ENV_FILE}`);
}

async function settings(env, renamed) {
  console.log('\nMachine settings');
  const ws = await s.testProject({ given: opt.workspace, known: env[`${PREFIX}_WORKSPACE`], roots: [process.cwd(), join(market.root, '..')], deps: 'warn' });
  const acc = await account(env);
  const tester = acc.accountId ?? env[`${PREFIX}_TESTER`];
  if (cfg.fence.by === 'tester-field' && !tester && !dry) throw new Error(`Your ${label} account id could not be read from the token; nothing was written. Set ${PREFIX}_TESTER in ${ENV_FILE}, or run this again with a working token`);
  writeEnv(env, {
    [`${PREFIX}_WORKSPACE`]: ws,
    [`${PREFIX}_TESTER`]: tester,
    [`${PREFIX}_ASSIGNEE`]: opt.assignee ?? env[`${PREFIX}_ASSIGNEE`],
    [`${PREFIX}_EXCLUDE`]: opt.exclude ?? env[`${PREFIX}_EXCLUDE`],
    TRACKER_EMAIL: acc.email, TRACKER_API_TOKEN_FILE: acc.tokenFile,
    ...(opt.webhook ? { [`${PREFIX}_WEBHOOK_PATH`]: env[`${PREFIX}_WEBHOOK_PATH`] ?? randomBytes(16).toString('hex'), [`${PREFIX}_WEBHOOK_TOKEN`]: env[`${PREFIX}_WEBHOOK_TOKEN`] ?? randomBytes(32).toString('hex') } : {}),
  }, renamed);
  return ws;
}

function doctor(ws) {
  if (dry) return say('·', 'doctor runs after a real install');
  const r = s.tryRun('node', [join(pluginRoot, 'scripts', 'qa.mjs'), 'doctor'], { cwd: ws });
  console.log(`\nDoctor\n${r.out ?? r.err}`);
  if (r.err || /FAILED|MISSING/.test(r.out)) process.exitCode = 1;
}

try {
  s.preflight(['git', 'claude', ...(cfg.code.host === 'github' ? ['gh'] : [])]);
  if (process.exitCode) throw new Error('Fix the prerequisites above, then run this again');
  await s.connector();
  const known = readEnv(ENV_FILE)[`${PREFIX}_WORKSPACE`];
  const carried = await s.replaced({ ws: (got) => known ?? got[`${PREFIX}_WORKSPACE`], settingsOf: earlierEnv, keep: ours });
  const { env, renamed, added } = current(carried);
  let ws;
  if (opt.update) {
    if (!env[`${PREFIX}_WORKSPACE`]) throw new Error(`--update needs ${ENV_FILE}; run without --update first`);
    ws = env[`${PREFIX}_WORKSPACE`];
    if (renamed.length || added.length) { console.log('\nMachine settings'); writeEnv(env, {}, renamed); }
  } else ws = await settings(env, renamed);
  await s.achilles(ws);
  await s.install({ name: '__MOD__', local: market, given: opt.source });
  doctor(ws);
  console.log(`\n${process.exitCode ? 'Finished with problems (above).' : 'Done.'} Start it: open Claude Code in ${ws} and type /__MOD__.`);
  if (!opt.update && cfg.tracker.kind === 'jira') console.log('Webhook (optional): docs/setup.md §2, then run again with --webhook.');
  if (!dry) console.log('Run /reload-plugins in any Claude Code session that was already open.');
} catch (err) {
  fail(err.message);
} finally {
  s.close();
}
