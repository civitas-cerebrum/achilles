#!/usr/bin/env node
// Onboards a developer's machine to __DEV_MOD__, or updates it.
//
//   node scripts/onboard.mjs            first install: checks the tools, finds or clones the test project, installs
//                                       Achilles and this mod, asks where your PR build runs and for your settings
//   node scripts/onboard.mjs --update   latest Achilles and __DEV_MOD__
//   both check the Claude Code version, gh access to every repository, and that the tracker's connector is signed in
//   (your development agent reads acceptance criteria through it); they offer to sign in when it is not. Both install
//   from the marketplace config/onboard.json names (from this checkout while that remote does not serve this mod yet),
//   and offer to move the machine off an earlier plugin this mod replaces, carrying its saved settings over
//   options: --dry-run (print, change nothing) · --yes (accept every replacement and default it proposes)
//            --workspace <path> (found by itself) · --env <id> · --source <marketplace: owner/repo, git URL or path>
//
// Run it in a terminal: it asks questions. Nothing is replaced without a yes; a password or token is never printed.
// Afterwards, run /__DEV_COMMAND__ setup in a Claude Code session in your product repository: it wires the handover
// into how you work.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { modRoot, ownMarket, readOnboard, session } from './lib/onboarding.mjs';

const stage = JSON.parse(readFileSync(join(modRoot, 'config', 'stage.json'), 'utf8'));
const ob = readOnboard(modRoot);
const market = ownMarket(modRoot, ob.marketplace.name);
const ID = `__DEV_MOD__@${ob.marketplace.name}`;
const SETTINGS = Object.keys(JSON.parse(readFileSync(join(modRoot, '.claude-plugin', 'plugin.json'), 'utf8')).userConfig ?? {});
const CONFIG_DIR = join(homedir(), '.config', '__DEV_MOD__');
const label = stage.tracker.label;

const { values: opt } = parseArgs({ options: { update: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, yes: { type: 'boolean' }, workspace: { type: 'string' }, env: { type: 'string' }, source: { type: 'string' } } });
const s = session({ opt, ob, configDir: CONFIG_DIR, title: '__DEV_MOD__' });
const { dry, say, ok, ask, secret } = s;

// A plugin's saved settings; a sensitive one reads back empty and is left out.
function savedSettings(id) {
  const r = s.tryRun('claude', ['plugin', 'configure', id, '--json']);
  try { return Object.fromEntries(Object.entries(JSON.parse(r.out ?? '{}').inputs ?? {}).filter(([, v]) => typeof v === 'string' && v)); } catch { return {}; }
}

function save(values) {
  if (dry) return say('·', `would save ${Object.keys(values).join(', ')}${['testPassword', 'trackerToken'].some((k) => values[k]) ? ' (the password and token to secure storage)' : ''}`);
  try { execFileSync('claude', ['plugin', 'configure', ID, '--values-stdin'], { input: JSON.stringify(values), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }); } catch (err) { throw new Error(`Saving the settings failed: ${(err.stderr || err.message).toString().trim()}`); }
  const hidden = ['testPassword', 'trackerToken'].filter((k) => values[k]);
  ok(`settings saved: ${Object.keys(values).filter((k) => !hidden.includes(k)).join(', ')}${hidden.length ? `, and the ${hidden.map((k) => (k === 'trackerToken' ? `${label} token` : 'password')).join(' and ')} in secure storage` : ''}`);
}

async function workspace(known) {
  if (stage.workspace.inRepo && !opt.workspace) {
    console.log('\nTest project');
    ok('QA runs in the repository you work in');
    return '';
  }
  return s.testProject({ given: opt.workspace, known, roots: [process.cwd(), join(market.root, '..')], deps: 'offer' });
}

async function settings(ws, current) {
  console.log('\nYour settings');
  console.log(`  Where your PR build runs:\n${stage.envs.map((e) => `    ${e.id.padEnd(16)} ${e.name}: ${e.description}`).join('\n')}`);
  const ids = stage.envs.map((e) => e.id);
  const envId = opt.env ?? (ids.length === 1 ? ids[0] : await ask(ids.join(' or '), current.env || stage.defaultEnv));
  const env = stage.envs.find((e) => e.id === envId);
  if (!env) throw new Error(`Unknown environment ${envId}: ${ids.join(' or ')}`);
  for (const note of env.notes ?? []) console.log(`  ${note}`);
  const values = { workspace: ws, env: env.id, appUrl: await ask('App URL of the PR build', current.appUrl || env.appUrl) };
  if (env.needsAccount) {
    const account = ob.accounts?.[env.id];
    values.testEmail = await ask(`Your test account email${account ? ` (${account})` : ''}`, current.testEmail);
    const password = await secret('Its password (leave empty to keep the stored one)');
    if (password) values.testPassword = password;
  }
  if (stage.tracker.followReported) {
    console.log('  Optional: follow the tickets you report. QA asks you once per ticket whether to test it, then offers each PR that works on it.');
    const email = await ask(`Your ${label} email (empty to skip)`, current.trackerEmail);
    if (email) {
      values.trackerEmail = email;
      const token = await secret(`Your ${label} API token${ob.token ? `, from ${ob.token.where} (${ob.token.url})` : ''} (empty to keep the stored one)`);
      if (token) {
        const res = await fetch(`https://${stage.tracker.site}/rest/api/3/myself`, { headers: { Authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`, Accept: 'application/json' } });
        if (!res.ok) throw new Error(`The ${label} token does not work: ${label} answered ${res.status} ${(await res.text()).slice(0, 200)}`);
        ok(`${label} signs in as ${(await res.json()).displayName}`);
        values.trackerToken = token;
      }
    }
  }
  save(values);
}

try {
  s.preflight(['git', 'gh', 'claude', 'npm']);
  if (process.exitCode) throw new Error('Fix the prerequisites above, then run this again');
  await s.connector();
  const current = savedSettings(ID);
  // An earlier plugin's settings fill what this mod has not saved yet; secure-storage values cannot be read back.
  const carried = await s.replaced({ ws: (got) => current.workspace ?? got.workspace, settingsOf: (r) => savedSettings(r.plugin), keep: (k) => SETTINGS.includes(k) });
  const fresh = Object.fromEntries(Object.entries(carried).filter(([k]) => current[k] === undefined));
  Object.assign(current, fresh);
  if (Object.keys(fresh).length) say('·', `a password or token the earlier plugin kept in secure storage cannot be read back: ${opt.update ? `enter it again with /plugin configure ${ID}` : 'it is asked again below'}`);
  if (opt.update) {
    await s.achilles(current.workspace ?? '');
    await s.install({ name: '__DEV_MOD__', local: market, given: opt.source });
    if (Object.keys(fresh).length) { console.log('\nYour settings'); save(fresh); }
  } else {
    const ws = await workspace(current.workspace);
    await s.achilles(ws);
    await s.install({ name: '__DEV_MOD__', local: market, given: opt.source });
    await settings(ws, current);
  }
  console.log(`\n${process.exitCode ? 'Finished with problems (above).' : 'Done.'}`);
  if (!opt.update) console.log(`Next: open Claude Code in your product repository (${ob.productRepos.join(' or ')}) and run /__DEV_COMMAND__ setup. It checks everything again and proposes the lines that make your agent hand over after the draft PR.`);
  if (!dry) console.log('Run /reload-plugins in any Claude Code session that was already open.');
} catch (err) {
  s.fail(err.message);
} finally {
  s.close();
}
