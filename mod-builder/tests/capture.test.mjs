// Field capture: what the interview records is what the mod enforces. Each test is a defect a real interview ran into,
// on the fictional example.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MACHINE_LOCAL_PATHS, keyPattern } from '../scripts/lib/fields.mjs';
import { field, describe, status, validate } from '../scripts/lib/profile.mjs';
import { build, render } from '../scripts/lib/build.mjs';
import { devSetting, qaSetting } from '../scripts/lib/machine.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(root, 'scripts', 'mod-builder.mjs');
const acme = () => JSON.parse(readFileSync(join(root, 'examples', 'acme.profile.json'), 'utf8'));
const variant = (change) => { const p = acme(); change(p); return p; };
const tmp = (prefix = 'mod-builder-capture-') => realpathSync(mkdtempSync(join(tmpdir(), prefix)));
const cli = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
const saved = (p) => { const f = join(tmp(), 'profile.json'); writeFileSync(f, JSON.stringify(p)); return f; };
const pipeline = (p) => JSON.parse(render(p).files['acme-qa/config/pipeline.json']);

test('unreadable paths: literal fragments only; the machine-local ones are always refused by the built gate', async () => {
  const prose = variant((p) => { p.reporting.unreadablePaths = ['home paths (~/, /Users/...)', 'tests/e2e/']; });
  assert.ok(validate(prose).problems.some((m) => /reporting\.unreadablePaths: "home paths \(~\/, \/Users\/\.\.\.\)": each entry must be a literal path fragment/.test(m)));
  const f = saved(acme());
  const r = cli(['set', f, 'reporting.unreadablePaths', '["the test project checkout"]']);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /each entry must be a literal path fragment/);

  // Named or not, the machine-local fragments come first; the team's additions follow, once.
  const none = variant((p) => { delete p.reporting.unreadablePaths; });
  assert.deepEqual(validate(none).problems, []);
  assert.deepEqual(pipeline(none).outbound.unreadablePaths, MACHINE_LOCAL_PATHS);
  const more = variant((p) => { p.reporting.unreadablePaths = ['~/', 'tests/e2e/']; });
  assert.deepEqual(pipeline(more).outbound.unreadablePaths, [...MACHINE_LOCAL_PATHS, 'tests/e2e/']);
  assert.match(field('reporting.unreadablePaths').ask, /Literal path fragments only.*tests\/e2e\//);

  // The built gate refuses each of them in a post.
  const out = tmp();
  build(none, out);
  const mod = join(out, 'acme-qa');
  const { configFrom } = await import(pathToFileURL(join(mod, 'scripts/lib/config.mjs')));
  const { gate } = await import(pathToFileURL(join(mod, 'scripts/lib/outbound.mjs')));
  const cfg = { ...configFrom(JSON.parse(readFileSync(join(mod, 'config/pipeline.json'), 'utf8')), { transitions: [] }, { ACME_QA_TESTER: 'me', ACME_QA_WORKSPACE: out }), role: 'qa' };
  for (const path of ['/Users/sam/shot.png', '/home/sam/shot.png', '~/shot.png', 'file:///tmp/a.png', 'C:\\Users\\sam\\a.png', '.achilles/runs/x']) {
    const g = gate({ kind: 'ticket-comment', text: `Fixed. See ${path}`, transition: {}, cfg });
    assert.ok(g.problems.some((m) => /no reader can open/.test(m)), `${path} is refused`);
  }
  assert.ok(!gate({ kind: 'ticket-comment', text: 'Fixed.', transition: {}, cfg }).problems.some((m) => /no reader can open/.test(m)));
});

test('ticket key: an example becomes an anchored pattern of its shape, a regex is anchored, a bad one refused; set echoes', () => {
  assert.deepEqual(keyPattern('LED-412'), { value: '^[A-Z][A-Z0-9]+-\\d+$', samples: ['LED-412', 'AA-5'] });
  assert.equal(keyPattern('#42').value, '^#\\d+$');
  assert.equal(keyPattern('LED-\\d+').value, '^LED-\\d+$', 'a prefix is kept only when the person types it');
  assert.equal(keyPattern('^[A-Z]+-\\d+$').value, '^[A-Z]+-\\d+$');
  assert.throws(() => keyPattern('(['), /neither an example key nor a valid regular expression/);

  const p = acme();
  delete p.tracker.keyPattern;
  const f = saved(p);
  const ok = cli(['set', f, 'tracker.keyPattern', 'LED-412']);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const out = JSON.parse(ok.stdout);
  assert.equal(out.value, '^[A-Z][A-Z0-9]+-\\d+$');
  assert.equal(out.matches.length, 2);
  assert.ok(out.matches.every((k) => new RegExp(out.value).test(k)));
  assert.doesNotMatch(out.value, /LED/, 'the project prefix is not baked in');
  const bad = cli(['set', f, 'tracker.keyPattern', '([']);
  assert.equal(bad.status, 2);
  assert.match(bad.stdout, /neither an example key nor a valid regular expression.*Type an example key such as ABC-123/);
  assert.equal(JSON.parse(readFileSync(f, 'utf8')).tracker.keyPattern, '^[A-Z][A-Z0-9]+-\\d+$', 'a refused value is not saved');
});

test('templates: required and allowed are asked apart; a work or rework type without a template is an open question', () => {
  const ask = field('reporting.templates').ask;
  assert.match(ask, /MUST a ticket of this type have, so that the mod refuses to file it without them \(`required`\)/);
  assert.match(ask, /MAY it have \(`allowed`/);
  assert.match(field('reporting.templates').discover, /never infer it/);
  assert.match(describe(field('reporting.templates')), /mapping\?: rows of \{ heading: string, content: string \}/);
  const fields = cli(['fields', '--topic', 'reporting']).stdout;
  assert.match(fields, /mapping\?: rows of \{ heading: string, content: string \}/);

  const silent = variant((p) => { delete p.reporting.noTemplate; });
  const v = validate(silent);
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems, []);
  assert.match(v.questions.join('\n'), /no template for "Task".*reporting\.noTemplate/);
  assert.throws(() => render(silent), /open question: reporting\.templates: no template for "Task"/);
  const st = status(silent);
  assert.equal(st.ready, false);
  assert.equal(st.topics.find((t) => t.id === 'reporting').done, false);
  const r = cli(['check', saved(silent)]);
  assert.equal(r.status, 2);
  assert.match(JSON.parse(r.stdout).questions[0], /"Task"/);
  const both = variant((p) => { p.reporting.templates.push({ ...p.reporting.templates[1], type: 'Task' }); });
  assert.match(validate(both).questions.join('\n'), /reporting\.noTemplate: "Task" has a template/);
  assert.equal(validate(acme()).ok, true, 'the explicit marker resolves it');
});

test('container: asked directly under a tester fence; unanswered it is an open question; "none" means no inheritance', () => {
  assert.match(field('tracker.types.container').ask, /no tester of its own.*parent container \(an epic, say\).*"none"/);
  const unasked = variant((p) => { delete p.tracker.types.container; });
  assert.match(validate(unasked).questions.join('\n'), /tracker\.types\.container: the fence is by tester field/);
  assert.equal(status(unasked).topics.find((t) => t.id === 'tracker').questions.length, 1);
  assert.equal(validate(variant((p) => { delete p.tracker.types.container; p.tracker.fence = 'team'; })).questions.length, 0, 'only the tester fence inherits');
  const none = variant((p) => { p.tracker.types.container = 'none'; });
  assert.equal(validate(none).ok, true);
  const f = render(none).files;
  assert.equal(JSON.parse(f['acme-qa/config/pipeline.json']).tracker.types.container, null);
  assert.doesNotMatch(f['acme-qa/reference/tracker.md'], /takes the tester of its/);
  assert.match(f['acme-qa/skills/prework/SKILL.md'], /The ticket, its parent,/);
  assert.match(render(acme()).files['acme-qa/reference/tracker.md'], /A ticket without a tester takes the tester of its Epic\./);
});

// A `claude` on PATH that answers the two list commands from files, and a HOME with settings files.
function fakeMachine({ plugins, marketplaces, withClaude = true }) {
  const home = tmp('mod-builder-home-');
  const bin = tmp('mod-builder-bin-');
  const env = (name, text) => { mkdirSync(join(home, '.config', name), { recursive: true }); writeFileSync(join(home, '.config', name, 'env'), text); };
  env('acme-qa', 'ACME_QA_WORKSPACE=/w\nACME_QA_TESTER=acc-1\nLEDGER_JIRA_EMAIL=sam@example.test\nLEDGER_JIRA_API_TOKEN_FILE=/secret/token\nOLD_THING=1\n');
  env('ledger-qa', 'export LEDGER_QA_WORKSPACE="/w"\nLEDGER_QA_TESTER=acc-2\nJIRA_EMAIL=sam@example.test\nJIRA_API_TOKEN=s3cr3t-value\n# a comment\n');
  env('unrelated', 'SOMETHING=x\n');
  const stagePath = join(home, 'cache', 'ledger-qa-stage');
  mkdirSync(join(stagePath, '.claude-plugin'), { recursive: true });
  writeFileSync(join(stagePath, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'ledger-qa-stage', userConfig: { workspace: {}, jiraEmail: {}, jiraToken: {}, colour: {} } }));
  const resolved = plugins.map((x) => ({ ...x, installPath: x.installPath === 'stage' ? stagePath : x.installPath }));
  writeFileSync(join(bin, 'plugins.json'), JSON.stringify(resolved));
  writeFileSync(join(bin, 'markets.json'), JSON.stringify(marketplaces));
  if (withClaude) {
    writeFileSync(join(bin, 'claude'), `#!${process.execPath}\nconst a = process.argv.slice(2).join(' ');\nconst fs = require('node:fs');\nif (a === 'plugin list --json') process.stdout.write(fs.readFileSync(${JSON.stringify(join(bin, 'plugins.json'))}, 'utf8'));\nelse if (a === 'plugin marketplace list --json') process.stdout.write(fs.readFileSync(${JSON.stringify(join(bin, 'markets.json'))}, 'utf8'));\nelse process.exit(1);\n`);
    chmodSync(join(bin, 'claude'), 0o755);
  }
  return { home, env: { HOME: home, PATH: bin } };
}

test('machine: plugins, marketplaces and setting names are read, never values; replaces and legacyEnv are proposed', async () => {
  assert.equal(qaSetting('JIRA_API_TOKEN_FILE', 'ACME_QA'), 'TRACKER_API_TOKEN_FILE');
  assert.equal(qaSetting('LEDGER_QA_WEBHOOK_TOKEN', 'ACME_QA'), 'ACME_QA_WEBHOOK_TOKEN');
  assert.equal(qaSetting('OLD_THING', 'ACME_QA'), null);
  assert.equal(devSetting('jiraToken'), 'trackerToken');

  const m = fakeMachine({
    plugins: [
      { id: 'acme-qa@acme-qa', scope: 'user', version: '0.0.9' },
      { id: 'ledger-qa@ledger-pilot', scope: 'user', version: '1.2.0' },
      { id: 'ledger-qa-stage@ledger-pilot', scope: 'user', version: '1.2.0', installPath: 'stage' },
      { id: 'ledger-tools@ledger-pilot', scope: 'project', version: '0.1.0' },
      { id: 'achilles@achilles', scope: 'user', version: '0.1.8' },
    ],
    marketplaces: [{ name: 'ledger-pilot', source: 'github', repo: 'acme/qa-mods' }, { name: 'achilles', source: 'github', repo: 'example/achilles' }],
  });
  const p = acme();
  delete p.mod.replaces; delete p.mod.legacyEnv;
  const f = saved(p);
  const r = cli(['machine', f], m.env);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /s3cr3t-value|sam@example\.test|acc-1|acc-2|\/secret\/token/, 'no value is ever printed');
  const o = JSON.parse(r.stdout);
  assert.equal(o.claude, 'read');
  assert.deepEqual(o.marketplaces.map((x) => x.name), ['ledger-pilot', 'achilles']);
  assert.ok(o.settingsFiles.some((x) => x.file === '~/.config/ledger-qa/env' && x.names.join() === 'LEDGER_QA_WORKSPACE,LEDGER_QA_TESTER,JIRA_EMAIL,JIRA_API_TOKEN'));
  assert.deepEqual(o.propose['mod.replaces'], [
    { plugin: 'ledger-qa@ledger-pilot', role: 'qa', settings: { LEDGER_QA_WORKSPACE: 'ACME_QA_WORKSPACE', LEDGER_QA_TESTER: 'ACME_QA_TESTER', JIRA_EMAIL: 'TRACKER_EMAIL', JIRA_API_TOKEN: 'TRACKER_API_TOKEN' } },
    { plugin: 'ledger-qa-stage@ledger-pilot', role: 'dev', settings: { jiraEmail: 'trackerEmail', jiraToken: 'trackerToken' } },
  ]);
  // The earlier mod with this mod's own id: no replaces row; its settings file (this mod's own) carries over through legacyEnv.
  assert.deepEqual(o.propose['mod.legacyEnv'], [{ from: 'LEDGER_JIRA_EMAIL', to: 'TRACKER_EMAIL' }, { from: 'LEDGER_JIRA_API_TOKEN_FILE', to: 'TRACKER_API_TOKEN_FILE' }]);
  assert.match(o.notes.join('\n'), /acme-qa@acme-qa is this mod's own id.*~\/\.config\/acme-qa\/env is read through mod\.legacyEnv/);
  assert.deepEqual(o.unmapped, [{ in: '~/.config/acme-qa/env', names: ['OLD_THING'] }, { in: 'ledger-qa-stage@ledger-pilot', names: ['colour'] }]);
  assert.deepEqual(o.ask.map((x) => x.plugin), ['ledger-tools@ledger-pilot'], 'from the marketplace this mod lives in, without evidence: asked');

  // The proposal is in the profile's shape: it validates and builds as it stands.
  p.mod.replaces = o.propose['mod.replaces'];
  p.mod.legacyEnv = o.propose['mod.legacyEnv'];
  assert.deepEqual(validate(p).problems, []);
  const own = variant((x) => { x.mod.replaces = [{ plugin: 'acme-qa@acme-qa', role: 'qa' }]; });
  assert.ok(validate(own).problems.some((x) => /this mod's own id.*carry over through mod\.legacyEnv, which `mod-builder machine` proposes/.test(x)));

  // ...and the built engine reads the own settings file under the old names.
  const out = tmp();
  build(p, out);
  const { loadConfig } = await import(pathToFileURL(join(out, 'acme-qa', 'scripts/lib/config.mjs')));
  const cfg = loadConfig({ ACME_QA_ENV: join(m.home, '.config', 'acme-qa', 'env') }, join(out, 'acme-qa'));
  assert.equal(cfg.secrets.trackerEmail, 'sam@example.test');
  assert.deepEqual(cfg.legacyNames, ['LEDGER_JIRA_EMAIL', 'LEDGER_JIRA_API_TOKEN_FILE']);

  // Without the claude command: the settings files are still read, and it says what it could not read.
  const bare = fakeMachine({ plugins: [], marketplaces: [], withClaude: false });
  const b = JSON.parse(cli(['machine', f], bare.env).stdout);
  assert.match(b.claude, /not read: the claude command is not on PATH/);
  assert.deepEqual(b.plugins, []);
  assert.equal(b.propose['mod.legacyEnv'].length, 2);
});

test('developer mod name: derived by default, recorded when chosen, never the QA mod\'s own', () => {
  assert.deepEqual(render(acme()).context.devName, 'acme-qa-stage');
  const named = variant((p) => { p.mod.devName = 'acme-pr-check'; p.mod.replaces = p.mod.replaces.filter((r) => r.role === 'qa'); });
  assert.deepEqual(validate(named).problems, []);
  const files = render(named).files;
  assert.ok(files['acme-pr-check/.claude-plugin/plugin.json']);
  assert.equal(JSON.parse(files['acme-pr-check/.claude-plugin/plugin.json']).name, 'acme-pr-check');
  assert.ok(validate(variant((p) => { p.mod.devName = 'acme-qa'; })).problems.some((m) => /mod\.devName: the developer mod needs a name of its own/.test(m)));
  assert.ok(validate(variant((p) => { p.mod.devName = 'Acme Stage'; })).problems.some((m) => /mod\.devName/.test(m)));
  const skill = readFileSync(join(root, 'skills', 'build-mod', 'SKILL.md'), 'utf8');
  assert.match(skill, /Name both mods as they will be installed \(the QA mod, and the developer mod by its recorded or derived name/);
  assert.match(skill, /propose the developer mod's name .* record it as `mod\.devName`/);
});

test('a temporary arrangement typed with "until" reads "until" once', () => {
  const p = variant((x) => { x.code.tests.temporary = 'Until the team aligns on a testing framework.'; });
  const all = Object.values(render(p).files).join('\n');
  assert.doesNotMatch(all, /until until/i);
  assert.match(all, /until the team aligns on a testing framework/i);
});

test('team roles: a lead with their own description is recorded and rendered', () => {
  const team = render(acme()).files['acme-qa/reference/teams/payments.md'];
  assert.match(team, /\| Lena Brandt \| Lead: reviews how QA works and makes team rulings \|/);
  assert.match(field('team.members').ask, /lead for someone who sets how QA works or makes team rulings/);
  assert.match(describe(field('team.members')), /role: product\|design\|developer\|qa\|lead\|domain, about\?: string/);
});

test('mentions are their own switch, the replies answer by default', () => {
  assert.equal(pipeline(acme()).follow.mentions, true);
  const off = variant((p) => { p.posting.follow.mentions = false; });
  assert.deepEqual(pipeline(off).follow, { reported: true, headsUp: true, replies: true, mentions: false });
  const f = render(off).files;
  assert.doesNotMatch(f['acme-qa/skills/pickup/SKILL.md'], /every mention of the person/);
  assert.match(f['acme-qa/skills/pickup/SKILL.md'], /once for every comment someone else leaves on a ticket this pipeline posted on or filed/);
  assert.doesNotMatch(f['acme-qa/README.md'], /mentions of you/);
  const only = render(variant((p) => { p.posting.follow.replies = false; p.posting.follow.mentions = true; })).files;
  assert.match(only['acme-qa/skills/pickup/SKILL.md'], /once for every mention of the person/);
  assert.match(only['acme-qa/README.md'], /Mentions of you are raised in the session too/);
  assert.match(render(acme()).files['acme-qa/skills/pickup/SKILL.md'], /on or filed, and for every mention of the person/);
});

test('the guide says where unhoused facts go, and the skill paces open questions apart from a table to confirm', () => {
  const guide = readFileSync(join(root, 'skills', 'build-mod', 'references', 'interview.md'), 'utf8');
  const skill = readFileSync(join(root, 'skills', 'build-mod', 'SKILL.md'), 'utf8');
  const section = guide.split('## Said, with no field of its own')[1] ?? '';
  for (const said of [/What starts each stage.*`tracker\.statuses`.*`tracker\.notes`/, /The shape of a verdict comment.*`stages\.briefDetail` row on the `drafts` rule/,
    /A word cap on one heading.*that heading's `mapping` content/, /Rules about the conventions file itself.*every built conventions file states these three/]) assert.match(section, said);
  assert.match(skill, /Three open questions a turn at most\..*one proposed table for confirmation/);
  assert.match(skill, /Open the tracker topic with one finished ticket's story before any single question/);
  assert.match(guide, /\*\*Open with:\*\* a ticket's story, before any single question/);
  assert.match(skill, /`MB machine <profile>`/);
  assert.match(guide, /The person is never asked for a setting name, a plugin id or a marketplace name/);
});

test('a heads-up without a team scope is an open question until the team or the whole project is recorded', () => {
  const base = JSON.parse(readFileSync(new URL('../examples/acme.profile.json', import.meta.url), 'utf8'));
  const p = structuredClone(base); delete p.tracker.fields.team; delete p.tracker.teamId; p.tracker.fence = 'tester-field'; p.posting.follow.headsUp = true;
  const asked = (x) => validate(x).questions.filter((q) => q.startsWith('tracker.fields.team')).length;
  assert.equal(asked(p), 1);
  assert.equal(asked({ ...p, tracker: { ...p.tracker, wholeProject: true } }), 0);
  assert.equal(asked(base), 0);
});
