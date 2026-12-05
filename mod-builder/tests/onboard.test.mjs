// Both generated onboarding scripts, run against stubs: `claude`, `gh`, `git` and `npm` on PATH are one fake that
// logs every call and answers from a scenario file; `node` on PATH mocks fetch, so no tracker is reached; HOME is a
// temporary folder, so no real settings file is read or written. Each restored check must fire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../scripts/lib/build.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const acme = JSON.parse(readFileSync(join(root, 'examples', 'acme.profile.json'), 'utf8'));
const tmp = (p = 'onboard-') => realpathSync(mkdtempSync(join(tmpdir(), p)));

// The mods live two levels down, so the folder above the marketplace holds nothing a workspace search could find.
const market = join(tmp('onboard-market-'), 'market', 'out');
build(acme, market);
const QA = join(market, 'acme-qa', 'scripts', 'onboard.mjs');
const DEV = join(market, 'acme-qa-stage', 'scripts', 'onboard.mjs');

const STUB = `
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const [tool, ...args] = process.argv.slice(2);
const sc = JSON.parse(readFileSync(process.env.STUB_SCENARIO, 'utf8'));
appendFileSync(process.env.STUB_LOG, tool + ' ' + args.join(' ') + '\\n');
const out = (s) => { process.stdout.write(s + '\\n'); process.exit(0); };
const err = (s) => { process.stderr.write(s + '\\n'); process.exit(1); };
const a = args.join(' ');
if (tool === 'claude') {
  if (a === '--version') out(sc.claudeVersion ?? '2.1.300 (Claude Code)');
  if (a === 'mcp list') out(sc.mcpList ?? 'Checking MCP server health…\\n\\nclaude.ai Atlassian: https://mcp.atlassian.com/v1/sse - ✔ Connected');
  if (args[0] === 'mcp' && args[1] === 'get') out(sc.mcpGet ?? 'Status: ✔ Connected');
  if (a === 'plugin marketplace list --json') out(JSON.stringify(sc.marketplaces ?? []));
  if (a === 'plugin list --json') out(JSON.stringify(sc.plugins ?? []));
  if (args[1] === 'configure' && args.includes('--json')) out(JSON.stringify({ inputs: (sc.settingsOf ?? {})[args[2]] ?? sc.settings ?? {} }));
  if (args[1] === 'configure' && args.includes('--values-stdin')) { appendFileSync(process.env.STUB_LOG, '  values ' + readFileSync(0, 'utf8') + '\\n'); out('saved'); }
  out('');
}
if (tool === 'gh') {
  if (a === '--version') out('gh version 2.60.0');
  if (a === 'auth status') sc.ghSignedOut ? err('You are not logged into any GitHub hosts.') : out('Logged in');
  if (args[0] === 'repo' && args[1] === 'view') (sc.noAccess ?? []).includes(args[2]) ? err('Could not resolve to a Repository with the name ' + args[2]) : out('{"name":"x"}');
  if (args[0] === 'repo' && args[1] === 'clone') { mkdirSync(args[3], { recursive: true }); out(''); }
  if (args[0] === 'api') { const m = (sc.remote ?? {})[args[1].split('/').slice(1, 3).join('/')]; m ? out(Buffer.from(JSON.stringify(m)).toString('base64')) : err('gh: Not Found (HTTP 404)'); }
  out('');
}
if (tool === 'git') {
  if (a === '--version') out('git version 2.45.0');
  if (args[0] === '-C' && args[2] === 'rev-parse') out(sc.head ?? 'feedc0ffee00000000000000000000000000abcd');
  if (args[0] === '-C' && args[2] === 'submodule') {
    const dir = args[1] + '/' + args.at(-1);
    mkdirSync(dir + '/node_modules', { recursive: true }); writeFileSync(dir + '/package.json', '{}'); writeFileSync(dir + '/playwright.config.ts', '');
    out('');
  }
  out('');
}
if (tool === 'npm') out(a === '--version' ? '10.0.0' : '');
`;

const FETCH = `
import { readFileSync } from 'node:fs';
const sc = JSON.parse(readFileSync(process.env.STUB_SCENARIO, 'utf8'));
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.endsWith('/myself')) return sc.tokenBad ? new Response('{"message":"Client must be authenticated"}', { status: 401, statusText: 'Unauthorized' }) : Response.json({ accountId: 'acc-onboard', displayName: 'Onboard Tester' });
  if (u.includes('/search/jql')) return Response.json({ issues: [], isLast: true });
  return new Response('', { status: 404, statusText: 'Not Found' });
};
`;

// A sandbox: stub tools on PATH, a temp HOME and an empty working folder. Returns its paths and env.
function sandbox(scenario = {}) {
  const dir = tmp();
  const bin = join(dir, 'bin');
  const home = join(dir, 'home');
  const cwd = join(dir, 'cwd');
  for (const d of [bin, home, cwd]) mkdirSync(d, { recursive: true });
  writeFileSync(join(dir, 'stub.mjs'), STUB);
  writeFileSync(join(dir, 'fetch.mjs'), FETCH);
  for (const tool of ['claude', 'gh', 'git', 'npm']) {
    writeFileSync(join(bin, tool), `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'stub.mjs')}" ${tool} "$@"\n`);
    chmodSync(join(bin, tool), 0o755);
  }
  writeFileSync(join(bin, 'node'), `#!/bin/sh\nexec "${process.execPath}" --import "${join(dir, 'fetch.mjs')}" "$@"\n`);
  chmodSync(join(bin, 'node'), 0o755);
  const scenarioFile = join(dir, 'scenario.json');
  writeFileSync(scenarioFile, JSON.stringify(scenario));
  const log = join(dir, 'calls.log');
  writeFileSync(log, '');
  return { dir, home, cwd, log, env: { PATH: bin, HOME: home, STUB_SCENARIO: scenarioFile, STUB_LOG: log } };
}

// A test project checkout.
function project(at, { modules = true } = {}) {
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, 'package.json'), JSON.stringify({ devDependencies: { '@civitas-cerebrum/achilles': '1' } }));
  writeFileSync(join(at, 'playwright.config.ts'), '');
  if (modules) mkdirSync(join(at, 'node_modules'));
  return at;
}

// Runs a script in the sandbox; `answers` are [pattern, reply] pairs typed when a prompt matching the pattern shows.
function run(script, args, sb, answers = []) {
  return new Promise((done, reject) => {
    const child = spawn(join(sb.env.PATH, 'node'), [script, ...args], { cwd: sb.cwd, env: sb.env });
    let out = '';
    let since = '';
    const pending = [...answers];
    const timer = setTimeout(() => { child.kill(); reject(new Error(`timed out:\n${out}`)); }, 30_000);
    child.stdout.on('data', (b) => {
      out += b; since += b;
      const next = pending[0];
      if (next && next[0].test(since)) { pending.shift(); since = ''; child.stdin.write(`${next[1]}\n`); }
    });
    child.stderr.on('data', (b) => { out += b; });
    child.on('close', (code) => { clearTimeout(timer); child.stdin.destroy(); done({ code, out, calls: readFileSync(sb.log, 'utf8') }); });
  });
}

const tokenFile = (sb) => { const f = join(sb.dir, 'token'); writeFileSync(f, 'secret-token\n'); return f; };
const qaArgs = (sb, ws, extra = []) => ['--dry-run', '--yes', '--workspace', ws, '--email', 'qa@acme.example', '--token-file', tokenFile(sb), ...extra];
const ACH = { name: 'achilles', repo: 'civitas-cerebrum/achilles' };
// What the remote marketplace serves once the built folder is pushed.
const SERVES = { 'acme/qa-mods': { name: 'acme-qa', plugins: [{ name: 'acme-qa' }, { name: 'acme-qa-stage' }] } };

test('QA: the Claude Code version, gh access per repository and the connector are checked', async () => {
  const old = sandbox({ claudeVersion: '2.0.9 (Claude Code)' });
  const r1 = await run(QA, qaArgs(old, project(join(old.dir, 'ws'))), old);
  assert.match(r1.out, /✗ claude 2\.0\.9: 2\.1\.292 or later is needed \(claude update\)/);
  assert.match(r1.out, /Fix the prerequisites above/);
  assert.equal(r1.code, 1);

  const sb = sandbox({ noAccess: ['acme/api'], mcpList: 'other: https://x - ✔ Connected' });
  const r2 = await run(QA, qaArgs(sb, project(join(sb.dir, 'ws'))), sb);
  assert.match(r2.out, /✓ claude 2\.1\.300/);
  assert.match(r2.out, /✓ gh reads acme\/web/);
  assert.match(r2.out, /✗ gh cannot read acme\/api: ask for access/);

  const sb3 = sandbox({ mcpList: 'other: https://x - ✔ Connected' });
  const r3 = await run(QA, qaArgs(sb3, project(join(sb3.dir, 'ws'))), sb3);
  assert.match(r3.out, /✗ No Atlassian MCP server is set up\. Add the Atlassian connector in claude\.ai \(Settings, Connectors\)/);
  assert.equal(r3.code, 1);

  const sb4 = sandbox({ mcpList: 'claude.ai Atlassian: https://mcp.atlassian.com/v1/sse - ! Needs authentication' });
  const r4 = await run(QA, qaArgs(sb4, project(join(sb4.dir, 'ws'))), sb4);
  assert.match(r4.out, /! claude\.ai Atlassian: Needs authentication/);
  assert.match(r4.out, /would offer to sign in to claude\.ai Atlassian \(claude mcp login "claude\.ai Atlassian"\)/);
  assert.doesNotMatch(r4.calls, /mcp login/, 'a dry run never signs in');
});

test('QA: a wrong Achilles source is replaced only on a yes, a workspace pin is fixed, a new commit reinstalls', async () => {
  const stale = join(tmp(), 'gone');
  const install = tmp();
  const ws0 = sandbox({ marketplaces: [{ name: 'achilles', path: stale, source: 'directory' }] });
  const refused = await run(QA, ['--dry-run', '--workspace', project(join(ws0.dir, 'ws')), '--email', 'qa@acme.example', '--token-file', tokenFile(ws0)], ws0, [[/Replace it with civitas-cerebrum\/achilles \(latest main\)\? \(y\/n\)/, 'n']]);
  assert.match(refused.out, new RegExp(`! the achilles marketplace points at ${stale} \\(which no longer exists\\)`));
  assert.match(refused.out, /✗ Achilles left as it is; acme-qa needs the GitHub build/);
  assert.doesNotMatch(refused.out, /marketplace remove/);

  const sb = sandbox({ marketplaces: [{ name: 'achilles', path: stale, source: 'directory' }] });
  const ws = project(join(sb.dir, 'ws'));
  mkdirSync(join(ws, '.claude'));
  writeFileSync(join(ws, '.claude', 'settings.local.json'), JSON.stringify({ extraKnownMarketplaces: { achilles: { source: { source: 'directory', path: '/old/achilles' } } } }));
  const r = await run(QA, qaArgs(sb, ws), sb);
  assert.match(r.out, /Replace it with civitas-cerebrum\/achilles \(latest main\)\? yes \(--yes\)/);
  assert.match(r.out, /would run: claude plugin marketplace remove achilles/);
  assert.match(r.out, /would run: claude plugin marketplace add civitas-cerebrum\/achilles/);
  assert.match(r.out, /settings\.local\.json also points achilles at \/old\/achilles/);
  assert.match(r.out, /would update .*settings\.local\.json/);
  assert.match(r.out, /would run: claude plugin enable achilles@achilles --scope local/);

  const moved = sandbox({ marketplaces: [{ ...ACH, installLocation: install }], plugins: [{ id: 'achilles@achilles', scope: 'user' }], head: 'bbbbbbb0000' });
  mkdirSync(join(moved.home, '.config', 'acme-qa'), { recursive: true });
  writeFileSync(join(moved.home, '.config', 'acme-qa', 'achilles-commit'), 'aaaaaaa0000');
  const m = await run(QA, qaArgs(moved, project(join(moved.dir, 'ws'))), moved);
  assert.match(m.out, /achilles main is at bbbbbbb, installed from aaaaaaa: reinstalling/);
  assert.match(m.out, /would run: claude plugin uninstall achilles@achilles --scope user/);
  assert.match(m.out, /would run: claude plugin install achilles@achilles --scope user/);
  assert.match(m.out, /would run: claude plugin marketplace update achilles/);
});

test('QA: the test project needs a package.json and is told to install its dependencies', async () => {
  const sb = sandbox();
  const bare = join(sb.dir, 'bare');
  mkdirSync(bare);
  const r = await run(QA, qaArgs(sb, bare), sb);
  assert.match(r.out, /is not a checkout of acme\/e2e \(no package\.json\)/);
  const sb2 = sandbox();
  const r2 = await run(QA, qaArgs(sb2, project(join(sb2.dir, 'ws'), { modules: false })), sb2);
  assert.match(r2.out, /has no node_modules yet: run npm ci there before the first QA run/);
});

test('QA: the test project is found by the team\'s folder name next to the mod or under the current folder', async () => {
  const sb = sandbox();
  project(join(sb.cwd, 'zz-longer-named-suite'));
  const e2e = project(join(sb.cwd, 'nested', 'e2e'));
  const r = await run(QA, ['--dry-run', '--yes', '--email', 'qa@acme.example', '--token-file', tokenFile(sb)], sb);
  assert.match(r.out, new RegExp(`✓ checkout: ${e2e}`));
  assert.match(r.out, /also found: .*zz-longer-named-suite; pass --workspace to pick another/);
});

test('QA: a stale token file is asked again with where to make a token; a token that does not work writes nothing', async () => {
  const sb = sandbox();
  mkdirSync(join(sb.home, '.config', 'acme-qa'), { recursive: true });
  writeFileSync(join(sb.home, '.config', 'acme-qa', 'env'), 'TRACKER_EMAIL=qa@acme.example\nTRACKER_API_TOKEN_FILE=/nowhere/token\n');
  const r = await run(QA, ['--dry-run', '--yes', '--workspace', project(join(sb.dir, 'ws'))], sb, [
    [/or leave empty to paste the token now \(id\.atlassian\.com, Security, API tokens: https:\/\/id\.atlassian\.com\/manage-profile\/security\/api-tokens\): $/, ''],
    [/Jira API token \(id\.atlassian\.com.*\): $/, 'pasted-token'],
  ]);
  assert.match(r.out, /! the token file \/nowhere\/token does not exist \(any more\)/);
  assert.match(r.out, /would write the token to .*tracker-token/);
  assert.match(r.out, /✓ Jira signs in as Onboard Tester: the pipeline works on tickets whose Tester is you/);
  assert.match(r.out, /would write .*env \(TRACKER_EMAIL, TRACKER_API_TOKEN_FILE, ACME_QA_WORKSPACE, ACME_QA_TESTER\)/);
  assert.match(r.out, /Webhook \(optional\): docs\/setup\.md §2, then run again with --webhook\./);

  const bad = sandbox({ tokenBad: true });
  const b = await run(QA, qaArgs(bad, project(join(bad.dir, 'ws'))), bad);
  assert.match(b.out, /✗ The Jira token does not work: Jira GET \/myself answered 401 Unauthorized/);
  assert.doesNotMatch(b.out, /would write .*env/);
});

test('QA: an earlier version\'s setting names keep the engine working, and --update rewrites them', async () => {
  const sb = sandbox({ remote: SERVES, marketplaces: [{ ...ACH, installLocation: tmp() }, { name: 'acme-qa', repo: 'acme/qa-mods' }], plugins: [{ id: 'achilles@achilles', scope: 'user' }, { id: 'acme-qa@acme-qa', scope: 'user' }] });
  const ws = project(join(sb.dir, 'ws'));
  const conf = join(sb.home, '.config', 'acme-qa');
  mkdirSync(conf, { recursive: true });
  writeFileSync(join(conf, 'env'), `ACME_QA_WORKSPACE=${ws}\nACME_QA_TESTER=acc-1\nLEDGER_QA_JIRA_EMAIL=qa@acme.example\nLEDGER_QA_JIRA_TOKEN_FILE=${tokenFile(sb)}\n`);
  const doctor = await run(join(market, 'acme-qa', 'scripts', 'qa.mjs'), ['doctor'], { ...sb, cwd: ws });
  assert.match(doctor.out, /tracker +Jira: signed in as Onboard Tester/, 'the old names are read');
  assert.match(doctor.out, /settings +.* uses the old names LEDGER_QA_JIRA_EMAIL, LEDGER_QA_JIRA_TOKEN_FILE/);

  const r = await run(QA, ['--update', '--yes'], sb);
  assert.match(r.out, /renamed LEDGER_QA_JIRA_EMAIL to TRACKER_EMAIL/);
  assert.match(r.out, /renamed LEDGER_QA_JIRA_TOKEN_FILE to TRACKER_API_TOKEN_FILE/);
  const env = readFileSync(join(conf, 'env'), 'utf8');
  assert.match(env, /^TRACKER_EMAIL=qa@acme\.example$/m);
  assert.match(env, /^TRACKER_API_TOKEN_FILE=/m);
  assert.doesNotMatch(env, /LEDGER_QA_/);
  assert.match(env, /^ACME_QA_TESTER=acc-1$/m);
  assert.match(r.out, /Doctor\n[\s\S]*tracker +Jira: signed in as Onboard Tester/);
  assert.doesNotMatch(r.out, /uses the old names/);
  assert.equal(readFileSync(join(conf, 'achilles-commit'), 'utf8'), 'feedc0ffee00000000000000000000000000abcd', 'the installed Achilles commit is stamped');
});

test('developer: no checkout found offers the clone with its submodule; --yes takes it; the marketplace is the default source', async () => {
  const sb = sandbox({ remote: SERVES });
  const r = await run(DEV, ['--dry-run', '--yes'], sb, [[/email \(empty to skip\): $/, '']]);
  assert.match(r.out, /Test project \(temporary: QA runs there until the team moves its end-to-end tests into the web repository\)/);
  assert.match(r.out, /Clone acme\/quality with its e2e submodule into: .*code\/acme-quality \(--yes\)/);
  assert.match(r.out, new RegExp(`would clone acme/quality into ${sb.home}/code/acme-quality and init its e2e submodule`));
  assert.match(r.out, /would run npm ci/);
  assert.match(r.out, /would run: claude plugin marketplace add acme\/qa-mods/);
  assert.match(r.out, /Next: open Claude Code in your product repository \(web or api or ios\) and run \/qa setup\./);
  assert.doesNotMatch(r.calls, /repo clone/, 'a dry run clones nothing');

  const real = sandbox({ marketplaces: [{ ...ACH, installLocation: tmp() }] });
  const c = await run(DEV, ['--yes'], real, [[/email \(empty to skip\): $/, '']]);
  assert.match(c.calls, new RegExp(`gh repo clone acme/quality ${real.home}/code/acme-quality`));
  assert.match(c.calls, new RegExp(`git -C ${real.home}/code/acme-quality submodule update --init e2e`));
  assert.match(c.out, new RegExp(`✓ checkout: ${real.home}/code/acme-quality/e2e`));
  assert.match(c.calls, /values \{"workspace":".*acme-quality\/e2e","env":"local","appUrl":"https:\/\/app\.acme\.localhost:8443"\}/);
});

test('developer: gh access to the marketplace and the clone source, the setup-git hint, the connector and the Achilles source', async () => {
  const sb = sandbox({ noAccess: ['acme/quality'] });
  const r = await run(DEV, ['--dry-run', '--yes', '--workspace', project(join(sb.dir, 'ws'))], sb);
  assert.match(r.out, /✓ gh reads acme\/qa-mods/);
  assert.match(r.out, /✗ gh cannot read acme\/quality: ask for access/);

  const out = sandbox({ ghSignedOut: true });
  const o = await run(DEV, ['--dry-run', '--yes'], out);
  assert.match(o.out, /✗ gh is not signed in: run gh auth login, then gh auth setup-git/);

  const none = sandbox({ mcpList: '', marketplaces: [{ name: 'achilles', repo: 'someone/achilles-fork' }] });
  const n = await run(DEV, ['--dry-run', '--yes', '--workspace', project(join(none.dir, 'ws'))], none, [[/email \(empty to skip\): $/, '']]);
  assert.match(n.out, /✗ No Atlassian MCP server is set up/);
  assert.match(n.out, /! the achilles marketplace points at someone\/achilles-fork/);
  assert.match(n.out, /would run: claude plugin marketplace remove achilles/);
});

test('developer: the marketplace name and source come from config; a remote that does not serve this mod falls back to this checkout', async () => {
  const none = sandbox();
  const n = await run(DEV, ['--dry-run', '--yes', '--workspace', project(join(none.dir, 'ws'))], none, [[/email \(empty to skip\): $/, '']]);
  assert.match(n.out, new RegExp(`! acme/qa-mods does not serve acme-qa-stage@acme-qa yet \\(gh: Not Found \\(HTTP 404\\)\\)\\. Installing from this checkout instead: ${market}`));
  assert.match(n.out, new RegExp(`would run: claude plugin marketplace add ${market}\\n`));
  assert.match(n.out, /would run: claude plugin install acme-qa-stage@acme-qa --scope user/);

  const other = sandbox({ remote: { 'acme/qa-mods': { name: 'acme-pilot', plugins: [{ name: 'acme-old' }] } } });
  const o = await run(DEV, ['--dry-run', '--yes', '--workspace', project(join(other.dir, 'ws'))], other, [[/email \(empty to skip\): $/, '']]);
  assert.match(o.out, /does not serve acme-qa-stage@acme-qa yet \(it serves the acme-pilot marketplace: acme-old\)/);

  const served = sandbox({ remote: SERVES, marketplaces: [{ name: 'acme-qa', path: '/old/acme-qa', source: 'directory' }], plugins: [{ id: 'acme-qa-stage@acme-qa', scope: 'user' }] });
  const refused = await run(DEV, ['--dry-run', '--workspace', project(join(served.dir, 'ws')), '--env', 'local'], served, [[/Replace it with acme\/qa-mods\? \(y\/n\)/, 'n']]);
  assert.match(refused.out, /! the acme-qa marketplace points at \/old\/acme-qa \(which no longer exists\), not acme\/qa-mods/);
  assert.match(refused.out, /✗ The acme-qa marketplace was left as it is; acme-qa-stage installs only from acme\/qa-mods/);
  assert.doesNotMatch(refused.out, /marketplace remove/);

  const yes = await run(DEV, ['--dry-run', '--yes', '--workspace', project(join(served.dir, 'ws2'))], served, [[/email \(empty to skip\): $/, '']]);
  assert.match(yes.out, /Replace it with acme\/qa-mods\? yes \(--yes\)/);
  assert.match(yes.out, /would run: claude plugin marketplace remove acme-qa\n.*would run: claude plugin marketplace add acme\/qa-mods\n.*would run: claude plugin uninstall acme-qa-stage@acme-qa --scope user\n.*would run: claude plugin install acme-qa-stage@acme-qa --scope user/s);
  assert.match(yes.out, /✓ acme-qa-stage would be installed from acme\/qa-mods/);
});

test('developer: an earlier plugin is uninstalled on a yes, its settings carried under their new names, its run state named', async () => {
  const sb = sandbox({ remote: SERVES, plugins: [{ id: 'ledger-qa-stage@ledger-pilot', scope: 'user' }] });
  const ws = project(join(sb.dir, 'ws'));
  writeFileSync(sb.scenario ?? join(sb.dir, 'scenario.json'), JSON.stringify({ remote: SERVES, plugins: [{ id: 'ledger-qa-stage@ledger-pilot', scope: 'user' }],
    settingsOf: { 'ledger-qa-stage@ledger-pilot': { workspace: ws, env: 'local', jiraEmail: 'dev@acme.example', retired: 'x' } } }));
  const r = await run(DEV, ['--dry-run', '--yes'], sb, [[/API token.*: $/, '']]);
  assert.match(r.out, /! ledger-qa-stage@ledger-pilot is installed: it is an earlier version of this mod and would run beside it; saved settings: workspace, env, jiraEmail \(now trackerEmail\)/);
  assert.match(r.out, /Move this machine off ledger-qa-stage@ledger-pilot: uninstall it and carry its settings over\? yes \(--yes\)/);
  assert.match(r.out, /would run: claude plugin uninstall ledger-qa-stage@ledger-pilot --scope user/);
  assert.match(r.out, /✓ would carry over workspace, env, trackerEmail/);
  assert.match(r.out, new RegExp(`its run state stays in ${ws}/\\.achilles/ledger-stage; this mod keeps its own in \\.achilles/acme-qa-stage\\. Nothing there is moved or deleted`));
  assert.match(r.out, new RegExp(`✓ checkout: ${ws}`), 'the carried workspace is used');
  assert.match(r.out, /Your Jira email \(empty to skip\): dev@acme\.example \(--yes\)/, 'the carried email is the proposed answer');
  assert.match(r.out, /a password or token the earlier plugin kept in secure storage cannot be read back: it is asked again below/);
  assert.doesNotMatch(r.out, /retired/, 'a setting this mod does not read is not carried');

  const no = sandbox({ remote: SERVES, plugins: [{ id: 'ledger-qa-stage@ledger-pilot', scope: 'user' }] });
  const k = await run(DEV, ['--dry-run', '--workspace', project(join(no.dir, 'ws')), '--env', 'local'], no, [[/Move this machine off ledger-qa-stage@ledger-pilot: uninstall it\? \(y\/n\)/, 'n'], [/App URL.*: $/, ''], [/email \(empty to skip\): $/, '']]);
  assert.match(k.out, /· ledger-qa-stage@ledger-pilot left as it is/);
  assert.doesNotMatch(k.calls, /uninstall ledger-qa-stage/);
});

test('QA: an earlier plugin is moved off on a yes, its settings file carried over; a marketplace of this name with another source is replaced', async () => {
  const sb = sandbox({ remote: SERVES, marketplaces: [{ ...ACH, installLocation: tmp() }, { name: 'acme-qa', path: '/old/acme-qa', source: 'directory' }],
    plugins: [{ id: 'achilles@achilles', scope: 'user' }, { id: 'acme-qa@acme-qa', scope: 'user' }, { id: 'ledger-qa@ledger-pilot', scope: 'user' }] });
  const ws = project(join(sb.dir, 'ws'));
  const old = join(sb.home, '.config', 'ledger-qa');
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'env'), `LEDGER_QA_WORKSPACE=${ws}\nLEDGER_QA_TESTER=acc-7\nLEDGER_QA_JIRA_EMAIL=qa@acme.example\nLEDGER_QA_JIRA_TOKEN_FILE=${tokenFile(sb)}\nLEDGER_QA_ROLE=tester\n`);
  const r = await run(QA, ['--update', '--yes'], sb);
  assert.match(r.out, /! ledger-qa@ledger-pilot is installed: .*saved settings: LEDGER_QA_WORKSPACE \(now ACME_QA_WORKSPACE\), LEDGER_QA_TESTER \(now ACME_QA_TESTER\), LEDGER_QA_JIRA_EMAIL, LEDGER_QA_JIRA_TOKEN_FILE/);
  assert.match(r.calls, /claude plugin uninstall ledger-qa@ledger-pilot --scope user/);
  assert.match(r.out, new RegExp(`its run state stays in ${ws}/\\.achilles/ledger-qa; this mod keeps its own in \\.achilles/acme-qa`));
  const env = readFileSync(join(sb.home, '.config', 'acme-qa', 'env'), 'utf8');
  assert.match(env, new RegExp(`^ACME_QA_WORKSPACE=${ws}$`, 'm'));
  assert.match(env, /^ACME_QA_TESTER=acc-7$/m);
  assert.match(env, /^TRACKER_EMAIL=qa@acme\.example$/m, 'an old name is carried, then renamed');
  assert.doesNotMatch(env, /LEDGER_QA_/);
  assert.equal(readFileSync(join(old, 'env'), 'utf8').includes('LEDGER_QA_ROLE'), true, 'the earlier settings file is left as it was');
  assert.match(r.out, /! the acme-qa marketplace points at \/old\/acme-qa \(which no longer exists\), not acme\/qa-mods/);
  assert.match(r.calls, /claude plugin marketplace remove acme-qa\nclaude plugin marketplace add acme\/qa-mods\n(.*\n)*claude plugin uninstall acme-qa@acme-qa --scope user\n(.*\n)*claude plugin install acme-qa@acme-qa --scope user/);
});
