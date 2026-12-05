// The steps both onboarding scripts share: prerequisites, the tracker connector, the test project, Achilles and
// the mod's own marketplace. Every fact comes from config/onboard.json; every command goes through `claude`, `gh`,
// `git` or `npm` on PATH. Nothing is replaced without a yes, and --dry-run changes nothing: it still reads (lists,
// versions, statuses) so that every check reports.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { mcpServerStatus, mcpServers, trackerServers } from './mcp.mjs';
import { findWorkspaces } from './workspace.mjs';

export const modRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const readOnboard = (root = modRoot) => JSON.parse(readFileSync(join(root, 'config', 'onboard.json'), 'utf8'));
export const home = (p) => String(p).replace(/^~(?=$|\/)/, homedir());

// True when `version` (any text holding x.y.z) is `min` or later; null when it holds no version.
export function atLeast(version, min) {
  const v = String(version ?? '').match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);
  if (!v) return null;
  const m = String(min).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if (v[i] !== (m[i] ?? 0)) return v[i] > (m[i] ?? 0);
  return true;
}

// The checkout this script runs from, as a marketplace: the folder holding its marketplace.json, and the name it carries.
export function ownMarket(root, fallback) {
  const file = [join(root, '..', '.claude-plugin', 'marketplace.json'), join(root, '.claude-plugin', 'marketplace.json')].find(existsSync);
  return { name: file ? JSON.parse(readFileSync(file, 'utf8')).name : fallback, root: file ? dirname(dirname(file)) : root };
}

const isRepo = (s) => /^[\w.-]+\/[\w.-]+$/.test(String(s));
const isUrl = (s) => /^(https?|git|ssh):\/\/|^git@/.test(String(s));
const real = (p) => { try { return realpathSync(resolve(home(p))); } catch { return resolve(home(p)); } };
// Where a listed marketplace points, and whether that is the source given (an owner/repo, a git URL or a folder).
export const pointsAt = (m) => m.repo ?? m.url ?? m.path ?? 'an unknown source';
export function sameSource(m, source) {
  if (isRepo(source)) return m.repo === source;
  if (isUrl(source)) return m.url === source;
  return Boolean(m.path) && real(m.path) === real(source);
}

export function session({ opt, ob, configDir, title }) {
  const dry = Boolean(opt['dry-run']);
  let rl = createInterface({ input: process.stdin, output: process.stdout });
  const say = (mark, text) => console.log(`${mark} ${text}`);
  const ok = (t) => say('✓', t);
  const fail = (t) => { say('✗', t); process.exitCode = 1; };
  // --yes takes every proposed answer: a question with a default gets it, a yes-or-no question gets yes.
  const ask = async (q, fallback) => {
    if (opt.yes && fallback) { console.log(`  ${q}: ${fallback} (--yes)`); return fallback; }
    return (await rl.question(`  ${q}${fallback ? ` [${fallback}]` : ''}: `)).trim() || fallback;
  };
  const yes = async (q) => (opt.yes ? (console.log(`  ${q} yes (--yes)`), true) : /^y/i.test(await ask(`${q} (y/n)`, 'n')));
  const sh = (cmd, args, o = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...o }).trim();
  const tryRun = (cmd, args, o) => { try { return { out: sh(cmd, args, o) }; } catch (err) { return { err: (err.stderr || err.message).toString().trim() }; } };
  const claude = (args, o) => {
    if (dry) return say('·', `would run: claude ${args.join(' ')}`);
    const r = tryRun('claude', args, o);
    if (r.err) throw new Error(`claude ${args.join(' ')} failed: ${r.err}`);
    return r.out;
  };
  const soft = (args, o) => { try { claude(args, o); } catch (err) { if (!/already enabled|already at the latest|already installed|up to date|not installed|not found/i.test(err.message)) say('!', err.message); } };
  const marketplaces = () => JSON.parse(sh('claude', ['plugin', 'marketplace', 'list', '--json']));
  const installed = (id) => JSON.parse(sh('claude', ['plugin', 'list', '--json'])).find((p) => p.id === id && p.scope === 'user');
  const head = (dir) => tryRun('git', ['-C', dir, 'rev-parse', 'HEAD']).out ?? null;
  const first = (text) => String(text).split('\n')[0];

  // A value typed without echo: readline steps aside while the terminal is read raw.
  async function secret(q) {
    if (!process.stdin.isTTY) return (await rl.question(`  ${q}: `)).trim();
    rl.close();
    process.stdout.write(`  ${q}: `);
    const value = await new Promise((done) => {
      let text = '';
      const onData = (buf) => {
        for (const ch of buf.toString('utf8')) {
          if (ch === '\u0003') { process.stdin.setRawMode(false); process.exit(130); }
          if (ch === '\r' || ch === '\n') {
            process.stdin.off('data', onData); process.stdin.setRawMode(false); process.stdin.pause();
            process.stdout.write('\n'); return done(text.trim());
          }
          text = ch === '\u007f' ? text.slice(0, -1) : text + ch;
        }
      };
      process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.on('data', onData);
    });
    rl = createInterface({ input: process.stdin, output: process.stdout });
    return value;
  }

  // Node, the tools, the Claude Code version, gh signed in and every repository this machine must read.
  function preflight(tools) {
    console.log('\nPrerequisites');
    const major = Number(process.versions.node.split('.')[0]);
    major >= 20 ? ok(`node ${process.versions.node}`) : fail(`node ${process.versions.node}: 20 or later is needed`);
    for (const tool of tools) if (tool !== 'claude' && tryRun(tool, ['--version']).err) fail(`${tool} is not on PATH`);
    const version = tryRun('claude', ['--version']);
    if (version.err) fail('claude is not on PATH');
    else {
      const v = version.out.match(/\d+\.\d+\.\d+/)?.[0] ?? version.out;
      const fine = atLeast(version.out, ob.minClaudeCode);
      if (fine === false) fail(`claude ${v}: ${ob.minClaudeCode} or later is needed (claude update)`);
      else ok(`claude ${v}`);
    }
    if (!tools.includes('gh')) return;
    const auth = tryRun('gh', ['auth', 'status']);
    auth.err ? fail(`gh is not signed in: run gh auth login${ob.testProject?.clone ? ', then gh auth setup-git' : ''} (${first(auth.err)})`) : ok('gh signed in');
    for (const repo of ob.access ?? []) tryRun('gh', ['repo', 'view', repo, '--json', 'name']).err ? fail(`gh cannot read ${repo}: ask for access`) : ok(`gh reads ${repo}`);
  }

  // The skills and the developer's agent read the tracker through a claude.ai connector. A server that is set up but
  // not signed in gets a sign-in here; one that is missing is added in claude.ai.
  async function connector() {
    const c = ob.connector;
    if (!c) return;
    console.log(`\n${c.name} connector`);
    const list = tryRun('claude', ['mcp', 'list'], { timeout: 180_000 });
    if (list.err) return fail(`claude mcp list failed: ${first(list.err)}`);
    const found = trackerServers(mcpServers(list.out), c.pattern);
    const live = found.find((s) => s.connected);
    if (live) return ok(`${live.name} connected`);
    if (!found.length) return fail(`No ${c.name} MCP server is set up. Add the ${c.name} connector in claude.ai (Settings, Connectors) with the account this machine uses, then run this again`);
    say('!', found.map((s) => `${s.name}: ${s.status}`).join('; '));
    const name = found[0].name;
    if (dry) return say('·', `would offer to sign in to ${name} (claude mcp login "${name}")`);
    if (!await yes(`Sign in to ${name} now? A browser window opens`)) return fail(`${name} is not connected: run claude mcp login "${name}", then this again`);
    rl.pause();
    spawnSync('claude', ['mcp', 'login', name], { stdio: 'inherit' });
    rl.resume();
    const after = mcpServerStatus(tryRun('claude', ['mcp', 'get', name], { timeout: 120_000 }).out ?? '');
    after.connected ? ok(`${name} connected`) : fail(`${name} is still not connected (${after.status}): run claude mcp login "${name}", then this again`);
  }

  // Offers to clone the repository that holds the test project, with its submodule. Returns the checkout's path.
  async function cloneTestProject() {
    const { clone, name } = ob.testProject;
    const target = home(await ask(`No checkout found. Clone ${clone.repo}${clone.submodule ? ` with its ${clone.submodule} submodule` : ''} into`, clone.into));
    if (!await yes(`Clone into ${target}?`)) throw new Error(`No checkout of ${name}; pass --workspace <path> if you have one`);
    if (dry) say('·', `would clone ${clone.repo} into ${target}${clone.submodule ? ` and init its ${clone.submodule} submodule` : ''}`);
    else {
      sh('gh', ['repo', 'clone', clone.repo, target]);
      if (clone.submodule) sh('git', ['-C', target, 'submodule', 'update', '--init', clone.submodule]);
      ok(`cloned ${clone.repo} into ${target}`);
    }
    return clone.submodule ? join(target, clone.submodule) : target;
  }

  // The test project checkout: the one given or known, else the one found next to this mod or the current folder
  // (preferring the team's usual folder name), else a clone on a yes, else a path the person types.
  // deps: 'warn' says to run npm ci; 'offer' runs it on a yes.
  async function testProject({ given, known, roots, deps }) {
    const tp = ob.testProject;
    console.log(`\nTest project${tp.temporary ? ` (temporary: QA runs there until ${tp.temporary})` : ''}`);
    let ws = given ?? (known && existsSync(home(known)) ? known : null);
    let cloned = false;
    if (!ws) {
      const found = findWorkspaces(roots, tp.dirName);
      ws = found[0];
      if (ws && found.length > 1) say('·', `also found: ${found.slice(1).join(', ')}; pass --workspace to pick another`);
    }
    if (!ws && tp.clone) { ws = await cloneTestProject(); cloned = true; }
    if (!ws) ws = await ask(`No checkout of ${tp.name} found. Its path`, '');
    if (!ws) throw new Error(`No checkout of ${tp.name}: pass --workspace <path>`);
    ws = resolve(home(ws));
    if (!(dry && cloned) && !existsSync(join(ws, 'package.json'))) throw new Error(`${ws} is not a checkout of ${tp.name} (no package.json)`);
    ok(`checkout: ${ws}`);
    if (!existsSync(join(ws, 'node_modules'))) {
      if (deps === 'offer' && await yes(`${ws} has no node_modules. Run npm ci there now?`)) {
        if (dry) say('·', 'would run npm ci');
        else { execFileSync('npm', ['ci'], { cwd: ws, stdio: 'inherit' }); ok('npm ci done'); }
      } else say('!', `${ws} has no node_modules yet: run npm ci there before the first QA run`);
    }
    return ws;
  }

  // Points the achilles marketplace at its GitHub repository, user-wide and in the workspace, asking before any
  // replacement; reinstalls when the marketplace moved to a new commit; enables Achilles in the workspace.
  async function achilles(ws) {
    console.log('\nAchilles');
    const A = ob.achilles;
    const mine = marketplaces().find((m) => m.name === A.name);
    const wrong = Boolean(mine) && mine.repo !== A.repo;
    if (wrong) {
      say('!', `the ${A.name} marketplace points at ${mine.path ?? mine.url ?? mine.repo}${mine.path && !existsSync(mine.path) ? ' (which no longer exists)' : ''}`);
      if (!await yes(`Replace it with ${A.repo} (latest main)?`)) throw new Error(`Achilles left as it is; ${title} needs the GitHub build`);
      claude(['plugin', 'marketplace', 'remove', A.name]);
    }
    if (!mine || wrong) claude(['plugin', 'marketplace', 'add', A.repo]);
    else claude(['plugin', 'marketplace', 'update', A.name]);

    if (ws) {
      const local = join(ws, '.claude', 'settings.local.json');
      let settings = null;
      try { settings = existsSync(local) ? JSON.parse(readFileSync(local, 'utf8')) : null; } catch { say('!', `${local} is not valid JSON; left as it is`); }
      const pinned = settings?.extraKnownMarketplaces?.[A.name]?.source;
      if (pinned && pinned.repo !== A.repo) {
        say('!', `${local} also points ${A.name} at ${pinned.path ?? pinned.url ?? pinned.repo}`);
        if (await yes(`Point it at ${A.repo} there too?`)) {
          settings.extraKnownMarketplaces[A.name] = { source: { source: 'github', repo: A.repo } };
          if (dry) say('·', `would update ${local}`);
          else { writeFileSync(local, `${JSON.stringify(settings, null, 2)}\n`); ok(`${local} updated`); }
        }
      }
    }

    // Achilles keeps one version number across commits, and Claude Code only updates on a new number: reinstall
    // when the marketplace has moved since the installed copy was taken.
    const id = `achilles@${A.name}`;
    const market = wrong || !mine ? (dry ? null : marketplaces().find((m) => m.name === A.name)?.installLocation) : mine.installLocation;
    const stamp = join(configDir, 'achilles-commit');
    const now = market ? head(market) : null;
    const before = existsSync(stamp) ? readFileSync(stamp, 'utf8').trim() : null;
    const has = Boolean(installed(id));
    const moved = has && Boolean(now) && now !== before;
    if (moved) {
      say('·', `achilles main is at ${now.slice(0, 7)}${before ? `, installed from ${before.slice(0, 7)}` : ''}: reinstalling`);
      claude(['plugin', 'uninstall', id, '--scope', 'user']);
    }
    if (!has || moved) claude(['plugin', 'install', id, '--scope', 'user']);
    if (now && !dry) { mkdirSync(configDir, { recursive: true }); writeFileSync(stamp, now); }
    if (ws) soft(['plugin', 'enable', id, '--scope', 'local'], { cwd: ws });
    ok(`achilles ${dry ? 'would be ' : ''}installed from GitHub${ws ? ' and enabled in the workspace' : ''}`);
  }

  // The marketplace a source serves, read without installing it: { market } or { err }; null when it cannot be read
  // ahead (a git URL).
  function served(source) {
    if (isUrl(source)) return null;
    let text;
    if (isRepo(source)) {
      const r = tryRun('gh', ['api', `repos/${source}/contents/.claude-plugin/marketplace.json`, '--jq', '.content']);
      if (r.err) return { err: first(r.err) };
      text = Buffer.from(r.out, 'base64').toString('utf8');
    } else {
      const file = join(home(source), '.claude-plugin', 'marketplace.json');
      if (!existsSync(file)) return { err: `${file} does not exist` };
      text = readFileSync(file, 'utf8');
    }
    try { return { market: JSON.parse(text) }; } catch { return { err: 'its marketplace.json is not valid JSON' }; }
  }

  // This mod from its marketplace. The name and the source come from config/onboard.json (`marketplace`); --source
  // overrides the source. A remote that does not serve this mod yet is said plainly, and the checkout this script runs
  // from (`local`) is used instead. A marketplace of that name pointing elsewhere is replaced only on a yes, and the mod
  // is then installed again, since the copy taken from the earlier source keeps its files otherwise.
  async function install({ name, local, given }) {
    console.log(`\n${name}`);
    const M = ob.marketplace;
    let source = given ?? M.repo ?? local.root;
    if (!given && M.repo) {
      const s = served(M.repo);
      const fine = s?.market?.name === M.name && (s.market.plugins ?? []).some((p) => p.name === name);
      if (s && !fine) {
        say('!', `${M.repo} does not serve ${name}@${M.name} yet (${s.err ?? `it serves the ${s.market.name} marketplace: ${(s.market.plugins ?? []).map((p) => p.name).join(', ') || 'no plugins'}`}). Installing from this checkout instead: ${local.root}`);
        source = local.root;
      }
    }
    if (source === local.root && local.name !== M.name) throw new Error(`${local.root} holds the ${local.name} marketplace, not ${M.name}: run this script from the built mods' folder, or pass --source`);
    const id = `${name}@${M.name}`;
    const mine = marketplaces().find((m) => m.name === M.name);
    const wrong = Boolean(mine) && !sameSource(mine, source);
    const had = Boolean(installed(id));
    if (wrong) {
      say('!', `the ${M.name} marketplace points at ${pointsAt(mine)}${mine.path && !existsSync(mine.path) ? ' (which no longer exists)' : ''}, not ${source}`);
      if (!await yes(`Replace it with ${source}?`)) throw new Error(`The ${M.name} marketplace was left as it is; ${name} installs only from ${source}`);
      claude(['plugin', 'marketplace', 'remove', M.name]);
    }
    if (!mine || wrong) claude(['plugin', 'marketplace', 'add', source]);
    else claude(['plugin', 'marketplace', 'update', M.name]);
    if (had && wrong) soft(['plugin', 'uninstall', id, '--scope', 'user']);
    if (dry || !had || wrong) claude(['plugin', 'install', id, '--scope', 'user']);
    else soft(['plugin', 'update', id]);
    ok(`${name} ${dry ? 'would be ' : ''}installed from ${source}`);
  }

  // The earlier plugins this mod replaces (config/onboard.json `replaces`). For each one installed here or with saved
  // settings: on a yes, uninstalls it and returns its saved settings under their new names (keep: the names this mod
  // reads). Its run state is never moved or deleted: the script says where it stays (ws: the workspace, or a function
  // of the settings carried that finds it).
  async function replaced({ ws, settingsOf, keep }) {
    const carried = {};
    for (const r of ob.replaces ?? []) {
      const had = Boolean(installed(r.plugin));
      const saved = Object.entries(settingsOf(r)).map(([k, v]) => [r.settings[k] ?? k, v, k]).filter(([to]) => keep(to));
      if (!had && !saved.length) continue;
      console.log(`\nEarlier plugin ${r.plugin}`);
      say('!', `${had ? `${r.plugin} is installed: it is an earlier version of this mod and would run beside it` : `${r.plugin} is no longer installed, but its settings are still saved`}${saved.length ? `; saved settings: ${saved.map(([to, , from]) => (to === from ? from : `${from} (now ${to})`)).join(', ')}` : ''}`);
      if (!await yes(`Move this machine off ${r.plugin}${had ? ': uninstall it' : ''}${saved.length ? `${had ? ' and' : ':'} carry its settings over` : ''}?`)) { say('·', `${r.plugin} left as it is`); continue; }
      if (had) claude(['plugin', 'uninstall', r.plugin, '--scope', 'user']);
      for (const [to, v] of saved) if (carried[to] === undefined) carried[to] = v;
      if (saved.length) ok(`${dry ? 'would carry' : 'carried'} over ${saved.map(([to]) => to).join(', ')}`);
      const at = typeof ws === 'function' ? ws(Object.fromEntries(saved.map(([to, v]) => [to, v]))) : ws;
      if (r.state) say('·', `its run state stays in ${at ? join(at, r.state.from) : `<workspace>/${r.state.from}`}; this mod keeps its own in ${r.state.to}. Nothing there is moved or deleted, and a run it had in flight is not picked up by this mod`);
    }
    return carried;
  }

  return { dry, say, ok, fail, ask, yes, secret, sh, tryRun, claude, soft, preflight, connector, testProject, achilles, install, replaced, close: () => rl.close() };
}
