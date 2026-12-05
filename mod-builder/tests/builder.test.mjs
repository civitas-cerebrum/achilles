import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIELDS, TOPICS } from '../scripts/lib/fields.mjs';
import { empty, set, status, validate } from '../scripts/lib/profile.mjs';
import { LEARNED, build, render, verify } from '../scripts/lib/build.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(root, 'scripts', 'mod-builder.mjs');
const acme = () => JSON.parse(readFileSync(join(root, 'examples', 'acme.profile.json'), 'utf8'));
const tmp = () => mkdtempSync(join(tmpdir(), 'mod-builder-'));
const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

// Team shapes other than the example's, derived from it.
function variant(change) { const p = acme(); change(p); return p; }
const only = (p, role) => { p.mod.replaces = p.mod.replaces.filter((r) => r.role === role); };
const qaOnly = () => variant((p) => {
  p.mod.roles = ['qa']; delete p.mod.devCommand; only(p, 'qa');
  p.stages.owners.pr = 'qa'; p.stages.owners['pr-fix'] = 'qa'; delete p.posting.writes.dev;
  p.environments[0].machine = 'qa';
});
const devOnly = () => variant((p) => {
  p.mod.roles = ['dev']; p.mod.name = 'acme-stage'; only(p, 'dev');
  for (const s of ['prework', 'shared', 'shared-fix', 'signoff']) p.stages.owners[s] = 'off';
  delete p.posting.writes.qa;
});
const flatManual = () => variant((p) => {
  p.mod.roles = ['qa']; delete p.mod.devCommand; delete p.posting.writes.dev; only(p, 'qa');
  p.product.platforms = ['web']; delete p.platform;
  p.tracker = { ...p.tracker, kind: 'linear', label: 'Linear', model: 'flat', site: undefined, project: undefined, keyPattern: '^[A-Z]+-\\d+$',
    types: { tested: ['Issue'], bug: 'Issue' }, flow: { tested: ['Todo', 'In Progress', 'In Review', 'Done'] },
    statuses: { development: ['In Progress', 'In Review'], merged: ['Done'], ignored: ['Canceled'] }, fields: {}, teamId: undefined, readyValue: undefined, fence: 'project', connector: 'the Linear connector' };
  p.stages.owners = { prework: 'off', pr: 'qa', 'pr-fix': 'qa', shared: 'qa', 'shared-fix': 'qa', signoff: 'off' };
  p.environments[0].machine = 'qa';
  p.posting.grants = [];
  p.reporting.templates = [{ ...p.reporting.templates[0], type: 'Issue' }];
  p.routing.rows = p.routing.rows.map((r) => ({ ...r, destination: r.destination.replace('Rework', 'Issue').replace('Bug', 'Issue') }));
});

test('the field table is well formed', () => {
  const topics = new Set(TOPICS.map(([id]) => id));
  const paths = FIELDS.map((f) => f.path);
  assert.equal(new Set(paths).size, paths.length, 'paths are unique');
  for (const f of FIELDS) {
    assert.ok(topics.has(f.topic), `${f.path}: topic ${f.topic}`);
    assert.ok(f.ask?.length > 10 && f.lands?.length > 3, `${f.path}: has a question and a destination`);
    if (f.type === 'rows') assert.ok(f.cols && Object.keys(f.cols).length, `${f.path}: rows name their columns`);
    if (f.type === 'enum') assert.ok(Array.isArray(f.of), `${f.path}: enum lists its values`);
  }
  for (const [id] of TOPICS) assert.ok(FIELDS.some((f) => f.topic === id), `topic ${id} has fields`);
});

test('the example profile is complete and consistent', () => {
  assert.deepEqual(validate(acme()), { ok: true, problems: [], missing: [], questions: [] });
  assert.equal(status(acme()).ready, true);
});

test('an empty profile asks the mod topic first, and platform only once a native app is named', () => {
  const s = status(empty());
  assert.equal(s.ready, false);
  assert.equal(s.next, 'mod');
  assert.ok(!s.topics.some((t) => t.id === 'platform'));
  const p = set(empty(), 'product.platforms', ['web', 'android']);
  const t = status(p).topics.find((x) => x.id === 'platform');
  assert.ok(t.ask.some((a) => a.path === 'platform.targets'));
});

test('validation names what is wrong and where', () => {
  const bad = variant((p) => {
    p.mod.name = 'Acme QA';
    p.tracker.model = 'matrix';
    p.team.tagging[0].tag = ['Nobody Here'];
    p.product.journeys[0].priority = 'urgent';
    p.reporting.brevity.prComment.maxWords = 0;
    p.extra = {};
  });
  const { ok, problems } = validate(bad);
  assert.equal(ok, false);
  for (const needle of ['mod.name', 'tracker.model', 'product.journeys[0].priority', 'reporting.brevity.prComment.maxWords', 'extra: not a profile section']) {
    assert.ok(problems.some((m) => m.includes(needle)), `reports ${needle}: ${problems.join(' | ')}`);
  }
});

test('cross-field rules: owners need their mod, stages their environment, grants a tested type, tags a team member', () => {
  const p1 = variant((p) => { p.mod.roles = ['qa']; delete p.mod.devCommand; delete p.posting.writes.dev; });
  assert.ok(validate(p1).problems.some((m) => /stages\.owners\.pr: owned by "dev"/.test(m)));
  const p2 = variant((p) => { p.environments = p.environments.filter((e) => e.kind !== 'shared'); });
  assert.ok(validate(p2).problems.some((m) => /no environment of kind "shared"/.test(m)));
  const p3 = variant((p) => { p.posting.grants[0].issueTypes = ['Epic']; });
  assert.ok(validate(p3).problems.some((m) => /"Epic" is not a tested issue type/.test(m)));
  const p4 = variant((p) => { p.team.tagging[0].tag = ['Nobody Here']; });
  assert.ok(validate(p4).problems.some((m) => /"Nobody Here" is not a team member/.test(m)));
  const p5 = variant((p) => { p.posting.grants = []; });
  assert.ok(validate(p5).problems.some((m) => /no ticket move is granted/.test(m)));
  const p6 = variant((p) => { p.mod.replaces.push({ plugin: 'acme-qa@acme-qa', role: 'qa' }, { plugin: 'not an id', role: 'dev', settings: { a: 1 } }); });
  const r6 = validate(p6).problems;
  assert.ok(r6.some((m) => /mod\.replaces\[2\]\.plugin: "acme-qa@acme-qa" is this mod's own id/.test(m)), r6.join(' | '));
  assert.ok(r6.some((m) => /mod\.replaces\[3\]\.plugin: "not an id" does not match/.test(m)));
  assert.ok(r6.some((m) => /mod\.replaces\[3\]\.settings: expected \{ "old name": "new name"/.test(m)));
});

test('conditional requirements follow the answers', () => {
  const noJira = variant((p) => { p.tracker.kind = 'github'; delete p.tracker.site; delete p.tracker.project; });
  assert.equal(validate(noJira).missing.length, 0, 'site and project are needed for Jira only');
  const native = variant((p) => { delete p.platform; });
  assert.deepEqual(validate(native).missing.map((f) => f.path), ['platform.targets', 'platform.server']);
});

test('render refuses an unfinished profile with the list of what is missing', () => {
  assert.throws(() => render(set(acme(), 'routing.blocker', '')), /routing\.blocker: not answered/);
});

for (const [name, make, expect] of [
  ['both roles, split model, Jira, a native app', acme, { qa: 'acme-qa', dev: 'acme-qa-stage' }],
  ['QA only, owning the PR stages', qaOnly, { qa: 'acme-qa', dev: null }],
  ['developers only', devOnly, { qa: null, dev: 'acme-stage' }],
  ['flat model on an unwatched tracker, no pre-work, no sign-off', flatManual, { qa: 'acme-qa', dev: null }],
]) {
  test(`builds and verifies: ${name}`, () => {
    const profile = make();
    assert.deepEqual(validate(profile).problems, []);
    const out = tmp();
    const r = build(profile, out);
    assert.deepEqual(r.mods, expect);
    const v = verify(out);
    assert.deepEqual(v.problems, []);
    assert.ok(existsSync(join(out, 'profile.json')) && existsSync(join(out, '.claude-plugin', 'marketplace.json')));
    if (expect.qa) assert.match(v.checks.join('\n'), new RegExp(`${expect.qa}: \\d+ engine tests pass`));
  });
}

test('the QA mod carries the team: config, references, skills', () => {
  const { files } = render(acme());
  const cfg = JSON.parse(files['acme-qa/config/pipeline.json']);
  assert.equal(cfg.tracker.model, 'split');
  assert.deepEqual(cfg.tracker.statuses.merged, ['Merged', 'Released', 'Closed']);
  assert.deepEqual(cfg.code.prBuildRepos, ['acme/web', 'acme/ios']);
  assert.deepEqual(cfg.stageOwners, { prework: 'qa', pr: 'dev', 'pr-fix': 'dev', shared: 'qa', 'shared-fix': 'qa', signoff: 'qa', ask: 'any' });
  assert.equal(cfg.outbound.templates.Bug.maxWords, 300);
  assert.deepEqual(JSON.parse(files['acme-qa/config/grants.json']).transitions, [{ issueTypes: ['Story', 'Bug'], from: 'In test', to: 'Tested', transition: 'Approve' }]);
  for (const f of ['lifecycle', 'routing', 'environments', 'tracker', 'questions', 'report', 'defect-tickets', 'test-data', 'product', 'platform', 'teams/payments']) {
    assert.ok(files[`acme-qa/reference/${f}.md`], `reference/${f}.md`);
  }
  for (const s of ['pickup', 'post', 'prework', 'signoff']) assert.ok(files[`acme-qa/skills/${s}/SKILL.md`], `skill ${s}`);
  assert.match(files['acme-qa/reference/routing.md'], /\| Payments or bank feeds \| Noor Haddad \|/);
  assert.match(files['acme-qa/reference/teams/payments.md'], /credit note\. \(Ines Moreau, LED-412, 2026-10-02\)/);
  assert.match(files['acme-qa/reference/lifecycle.md'], /Flag-off regression/);
  assert.match(files['acme-qa/reference/platform.md'], /iPhone 15/);
  assert.match(files['acme-qa/skills/pickup/SKILL.md'], /platform-testing/);
  assert.match(files['acme-qa/skills/post/SKILL.md'], /re-test verdicts/);
});

test('a stage that is off leaves no skill, no row and no owner', () => {
  const { files } = render(flatManual());
  assert.equal(files['acme-qa/skills/prework/SKILL.md'], undefined);
  assert.equal(files['acme-qa/skills/signoff/SKILL.md'], undefined);
  assert.equal(files['acme-qa/reference/platform.md'], undefined);
  const cfg = JSON.parse(files['acme-qa/config/pipeline.json']);
  assert.equal(cfg.stageOwners.prework, null);
  assert.equal(cfg.tracker.kind, 'manual');
  assert.equal(cfg.tracker.model, 'flat');
  assert.match(files['acme-qa/reference/lifecycle.md'], /Off for this team: `prework`, `signoff`/);
  assert.match(files['acme-qa/reference/tracker.md'], /no watcher for Linear/);
});

test('the developer mod gets its environments, brief rules and settings from the profile', () => {
  const { files } = render(acme());
  const st = JSON.parse(files['acme-qa-stage/config/stage.json']);
  assert.deepEqual(st.envs.map((e) => e.id), ['local']);
  assert.equal(st.defaultEnv, 'local');
  assert.equal(st.tracker.followReported, true);
  for (const id of ['flag-off', 'third-party', 'questions', 'lean', 'reuse', 'platform']) assert.ok(st.brief.rules.some((r) => r.id === id), `brief rule ${id}`);
  const manifest = JSON.parse(files['acme-qa-stage/.claude-plugin/plugin.json']);
  assert.deepEqual(manifest.userConfig.env.options, ['local']);
  assert.ok(manifest.userConfig.trackerToken.sensitive);
  assert.equal(manifest.userConfig.testPassword, undefined, 'no environment needs an account');
});

test('a rebuild keeps learned conventions, removes files it no longer renders, and is deterministic', () => {
  const out = tmp();
  build(acme(), out);
  const team = join(out, 'acme-qa', 'reference', 'teams', 'payments.md');
  writeFileSync(team, `${readFileSync(team, 'utf8')}\n- Refunds over the invoice total are refused. (Ines Moreau, LED-900, 2026-11-30)\n`);
  const first = readFileSync(join(out, 'acme-qa', 'config', 'pipeline.json'), 'utf8');
  const r = build(variant((p) => { p.product.platforms = ['web', 'api']; delete p.platform; }), out);
  assert.deepEqual(r.removed, ['acme-qa/reference/platform.md']);
  assert.ok(!existsSync(join(out, 'acme-qa', 'reference', 'platform.md')));
  assert.match(readFileSync(team, 'utf8').split(LEARNED)[1], /Refunds over the invoice total/);
  assert.equal(readFileSync(join(out, 'acme-qa', 'config', 'pipeline.json'), 'utf8'), first);
});

test('the command line: init, set with a refusal, rule, open, status, check, build', () => {
  const dir = tmp();
  const file = join(dir, 'profile.json');
  assert.equal(JSON.parse(cli('init', file).stdout).next, 'mod');
  assert.equal(JSON.parse(cli('set', file, 'mod.name', 'acme-qa').stdout).saved, true);
  const refused = cli('set', file, 'mod.roles', '["qa","everyone"]');
  assert.equal(refused.status, 2);
  assert.equal(JSON.parse(refused.stdout).saved, false);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).mod.roles, undefined, 'a refused value is not saved');
  assert.match(cli('set', file, 'mod.colour', 'blue').stderr, /not a profile field/);
  cli('rule', file, '--who', 'Sam Okafor', '--text', 'Questions always go through me first.', '--topic', 'posting');
  cli('open', file, '--text', 'Who owns clean-up of failed runs?', '--topic', 'testData');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.rulings[0].who, 'Sam Okafor');
  assert.equal(saved.open[0].topic, 'testData');
  const topic = JSON.parse(cli('status', file, '--topic', 'mod').stdout);
  assert.deepEqual(topic.ask.map((a) => a.path), ['mod.title', 'mod.owner', 'mod.roles']);
  assert.equal(cli('check', file).status, 2);
  assert.match(cli('build', file, '--out', join(dir, 'out')).stderr, /not ready to build/);
  const full = join(dir, 'acme.json');
  writeFileSync(full, JSON.stringify(acme()));
  const built = cli('build', full, '--out', join(dir, 'out'));
  assert.equal(built.status, 0, built.stdout + built.stderr);
  assert.equal(JSON.parse(built.stdout).verified, true);
  assert.match(execFileSync(process.execPath, [CLI, 'fields', '--topic', 'routing'], { encoding: 'utf8' }), /routing\.blocker/);
});

test('verify catches a broken build', () => {
  const out = tmp();
  build(acme(), out);
  writeFileSync(join(out, 'acme-qa', 'config', 'pipeline.json'), '{ broken');
  writeFileSync(join(out, 'acme-qa', 'README.md'), 'See [setup](docs/nowhere.md) and __MOD__.');
  const v = verify(out, { runTests: false });
  assert.equal(v.ok, false);
  assert.ok(v.problems.some((m) => /not valid JSON/.test(m)) && v.problems.some((m) => /does not resolve/.test(m)) && v.problems.some((m) => /unfilled template token/.test(m)));
});

test('nothing the builder ships names a client', () => {
  const banned = /shiftbase|\bSHB\b|differentlab|\btdms\b|in-test-we-trust|umutayb/i;
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(join(dir, e.name))) : [join(dir, e.name)]));
  const hits = walk(root).filter((f) => f !== fileURLToPath(import.meta.url) && banned.test(readFileSync(f, 'utf8')));
  assert.deepEqual(hits, []);
});
