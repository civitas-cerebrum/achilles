import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, target } from '../scripts/lib/stage.mjs';
import { config, QA } from './fixtures/config.mjs';

const cfg = config({}, { __MOD_ENV___EXCLUDE: 'ACM-99' });
const DEV = 'acc-dev';
const empty = () => ({ ticket: 'ACM-1', stages: [], fixed: [], answered: [], writes: [] });
const story = (over = {}) => ({ key: 'ACM-1', type: 'Story', isWork: false, status: 'Building', readiness: 'Unready', tester: QA, team: 'team-acme', assignee: DEV, work: [], ...over });
const task = (over = {}) => ({ key: 'ACM-2', type: 'Task', isWork: true, status: 'Building', parent: 'ACM-1', assignee: DEV, ...over });
const draft = (over = {}) => ({ repo: 'acme/web', number: 7, headRefOid: 'abc1234def', isDraft: true, ...over });
const run = (input, role = 'qa', c = cfg) => decide({ state: empty(), cfg: c, role, ...input });

// Split model

test('split: prework fires on a ready ticket or one entering the first development status, on the qa machine only', () => {
  assert.equal(run({ issue: story({ status: 'Open', readiness: 'Ready' }) }).stage, 'prework');
  assert.equal(run({ issue: story() }).stage, 'prework', 'not ready, entering Building');
  assert.equal(run({ issue: story({ status: 'Open' }) }).run, false, 'not ready and not started');
  assert.match(run({ issue: story() }, 'dev').reason, /belongs to the qa machine/);
  for (const status of ['Awaiting QA', 'QA passed']) assert.notEqual(run({ issue: story({ status, readiness: 'Ready' }) }).stage, 'prework', status);
  const tested = { ...empty(), stages: [{ stage: 'signoff', outcome: 'fail', env: null }] };
  assert.notEqual(run({ issue: story({ readiness: 'Ready' }), state: tested }).stage, 'prework', 'already tested: no prework again');
});

test('split: with no readiness field, prework starts only at the first development status', () => {
  const c = config({ tracker: { fields: { readiness: null }, readyValue: null } });
  assert.equal(run({ issue: story({ status: 'Open', readiness: 'Ready' }) }, 'qa', c).run, false);
  assert.equal(run({ issue: story({ status: 'Building' }) }, 'qa', c).stage, 'prework');
  assert.equal(run({ issue: story({ status: 'Reviewing' }) }, 'qa', c).run, false, 'only the first development status');
});

test('split: pr on a draft PR in a PR-build repo on the dev machine; other repos wait for the shared environment', () => {
  const d = run({ issue: task(), parent: story(), prs: [draft()] }, 'dev');
  assert.deepEqual([d.stage, d.ticket, d.subtask, d.env, d.late], ['pr', 'ACM-1', 'ACM-2', 'pr', false]);
  assert.match(run({ issue: task(), parent: story(), prs: [draft()] }).reason, /belongs to the dev machine/);
  assert.match(run({ issue: task(), parent: story(), prs: [] }, 'dev').reason, /no open PR for ACM-2/);
  assert.match(run({ issue: task(), parent: story(), prs: [draft({ repo: 'acme/api' })] }, 'dev').reason, /acme\/api has no PR build: tested on staging after the merge/);
});

test('split: a tested commit is not re-run, a push after a failing run is pr-fix, a blocked run does not count', () => {
  const state = empty();
  state.stages.push({ stage: 'pr', subtask: 'ACM-2', env: 'pr', sha: 'abc1234def', outcome: 'fail' });
  assert.match(decide({ issue: task(), parent: story(), prs: [draft()], state, cfg, role: 'dev' }).reason, /already tested/);
  assert.equal(decide({ issue: task(), parent: story(), prs: [draft({ headRefOid: 'fff' })], state, cfg, role: 'dev' }).stage, 'pr-fix');
  assert.equal(run({ issue: task({ type: 'Rework' }), parent: story(), prs: [draft()] }, 'dev').stage, 'pr-fix', 'a rework item\'s PR');
  const blocked = { ...empty(), stages: [{ stage: 'pr', subtask: 'ACM-2', env: 'pr', sha: 'abc1234def', outcome: 'blocked' }] };
  assert.equal(decide({ issue: task(), parent: story(), prs: [draft()], state: blocked, cfg, role: 'dev' }).stage, 'pr');
  const passed = { ...empty(), stages: [{ stage: 'pr', subtask: 'ACM-2', env: 'pr', sha: 'x', outcome: 'pass' }] };
  assert.match(decide({ issue: task(), parent: story(), prs: [draft({ isDraft: false })], state: passed, cfg, role: 'dev' }).reason, /left draft after it was tested; staging confirms/);
});

test('split: merged work items get shared (or shared-fix for rework) once each', () => {
  assert.equal(run({ issue: task({ status: 'Merged' }), parent: story() }).stage, 'shared');
  assert.equal(run({ issue: task({ status: 'Merged' }), parent: story() }).firstTest, true);
  assert.equal(run({ issue: task({ status: 'Merged', type: 'Rework' }), parent: story() }).stage, 'shared-fix');
  const state = { ...empty(), stages: [{ stage: 'shared', subtask: 'ACM-2', env: 'shared', outcome: 'pass' }] };
  assert.match(decide({ issue: task({ status: 'Merged' }), parent: story(), state, cfg, role: 'qa' }).reason, /already confirmed on staging/);
});

test('split: with no rework type, a rework-named item is plain work', () => {
  const c = config({ tracker: { types: { rework: null, work: ['Task', 'Rework'] } } });
  assert.equal(run({ issue: task({ status: 'Merged', type: 'Rework' }), parent: story() }, 'qa', c).stage, 'shared');
});

test('split: signoff only when every work item passed on shared; untested merged items are claimed one at a time', () => {
  const parent = story({ status: 'Awaiting QA', work: [{ key: 'ACM-2', status: 'Merged', type: 'Task' }, { key: 'ACM-3', status: 'Merged', type: 'Task' }] });
  const first = run({ issue: parent });
  assert.deepEqual([first.stage, first.subtask, first.env, first.firstTest], ['shared', 'ACM-2', 'shared', true]);
  const state = { ...empty(), stages: [{ stage: 'prework' }, { stage: 'shared', subtask: 'ACM-2', env: 'shared', outcome: 'pass' }] };
  assert.equal(decide({ issue: parent, state, cfg, role: 'qa' }).subtask, 'ACM-3');
  state.stages.push({ stage: 'shared', subtask: 'ACM-3', env: 'shared', outcome: 'pass' });
  assert.equal(decide({ issue: parent, state, cfg, role: 'qa' }).stage, 'signoff');
  state.stages.push({ stage: 'signoff', outcome: 'pass' });
  assert.match(decide({ issue: parent, state, cfg, role: 'qa' }).reason, /already signed off/, 'not repeated when the ticket does not move');
  const blocked = { ...empty(), stages: [{ stage: 'shared', subtask: 'ACM-2', env: 'shared', outcome: 'blocked' }, { stage: 'shared', subtask: 'ACM-3', env: 'shared', outcome: 'pass' }] };
  assert.equal(decide({ issue: parent, state: blocked, cfg, role: 'qa' }).run, false, 'a blocked item is not re-claimed in a loop');
});

test('split: with no test status, signoff triggers once every work item passed', () => {
  const c = config({ tracker: { statuses: { test: null, tested: null } } });
  const parent = story({ status: 'Building', work: [{ key: 'ACM-2', status: 'Merged', type: 'Task' }] });
  const state = { ...empty(), stages: [{ stage: 'prework' }, { stage: 'shared', subtask: 'ACM-2', env: 'shared', outcome: 'pass' }] };
  assert.equal(decide({ issue: parent, state, cfg: c, role: 'qa' }).stage, 'signoff');
  assert.equal(decide({ issue: { ...parent, status: 'Done' }, state, cfg: c, role: 'qa' }).run, false, 'not on an ignored status');
});

test('a stage whose owner is null is off', () => {
  const c = config({ stageOwners: { prework: null } });
  assert.match(run({ issue: story() }, 'qa', c).reason, /stage prework is off/);
  const missing = config({ stageOwners: { 'shared-fix': null } });
  assert.match(run({ issue: task({ status: 'Merged', type: 'Rework' }), parent: story() }, 'qa', missing).reason, /stage shared-fix is off/);
});

// Fence variants

test('fence tester-field keeps out another Tester, another assignee and excluded tickets', () => {
  assert.match(run({ issue: story({ tester: 'someone' }) }).reason, /outside the fence/);
  const oneDev = { ...cfg, fence: { ...cfg.fence, assignee: DEV } };
  assert.match(run({ issue: story({ assignee: 'someone' }) }, 'qa', oneDev).reason, /fence/, 'fence on one assignee');
  assert.equal(run({ issue: story({ assignee: 'someone' }) }).stage, 'prework', 'open fence takes any assignee');
  assert.match(run({ issue: task({ status: 'Merged' }), parent: story({ key: 'ACM-99' }) }).reason, /fence/, 'excluded ticket');
  assert.equal(run({ issue: task(), parent: story({ assignee: null }), prs: [draft()] }, 'dev', oneDev).stage, 'pr', 'the work item\'s assignee satisfies the fence');
});

test('fence team takes every tested ticket of the team; fence project every ticket of the project', () => {
  const team = config({ fence: { by: 'team' } }, { __MOD_ENV___TESTER: '' });
  assert.equal(team.fence.tester, null, 'no Tester needed');
  assert.equal(run({ issue: story({ tester: null }) }, 'qa', team).stage, 'prework');
  assert.match(run({ issue: story({ team: 'other-team' }) }, 'qa', team).reason, /outside the fence \(fence.by team/);
  const project = config({ fence: { by: 'project' }, tracker: { fields: { tester: null, team: null } } }, { __MOD_ENV___TESTER: '' });
  assert.equal(run({ issue: story({ tester: null, team: null }) }, 'qa', project).stage, 'prework');
  assert.match(run({ issue: story({ key: 'OTH-1' }) }, 'qa', project).reason, /fence/);
});

test('a ticket you reported outside the fence is followed, without prework or signoff; follow.reported off drops it', () => {
  const ME = 'acc-me';
  const bug = (over = {}) => story({ type: 'Bug', status: 'Open', tester: null, reporter: ME, ...over });
  const parent = bug({ status: 'Awaiting QA', work: [{ key: 'ACM-2', status: 'Merged', type: 'Rework' }] });
  const rework = task({ type: 'Rework', status: 'Merged', reporter: ME });
  assert.equal(decide({ issue: rework, parent, state: empty(), cfg, role: 'qa', me: ME }).stage, 'shared-fix');
  assert.match(decide({ issue: bug({ status: 'Building' }), state: empty(), cfg, role: 'qa', me: ME }).reason, /no pre-work/);
  assert.match(decide({ issue: bug(), state: empty(), cfg, role: 'qa', me: ME, reported: { 'ACM-1': 'no' } }).reason, /chose not to test/);
  assert.match(decide({ issue: bug({ reporter: 'someone' }), state: empty(), cfg, role: 'qa', me: ME }).reason, /fence/);
  const confirmed = { ...empty(), stages: [{ stage: 'shared-fix', subtask: 'ACM-2', env: 'shared', outcome: 'pass' }] };
  assert.match(decide({ issue: parent, state: confirmed, cfg, role: 'qa', me: ME }).reason, /sign-off belongs/);
  assert.match(decide({ issue: rework, parent: bug({ type: 'Epic', status: 'Awaiting QA' }), state: empty(), cfg, role: 'qa', me: ME }).reason, /fence/, 'not product work');
  const off = config({ follow: { reported: false } });
  assert.match(decide({ issue: rework, parent, state: empty(), cfg: off, role: 'qa', me: ME }).reason, /fence/);
});

// Flat model

const flat = config({ tracker: { model: 'flat', types: { work: [], rework: null } } });
const ticket = (over = {}) => story({ key: 'ACM-5', ...over });
const at = (t) => new Date(Date.parse('2026-01-01T00:00:00Z') + t * 60_000).toISOString();
const flatRun = (input, role = 'qa') => decide({ state: empty(), cfg: flat, role, ...input });

test('flat: prework first on the qa machine; the dev machine goes on to the ticket\'s own PR', () => {
  assert.equal(flatRun({ issue: ticket(), prs: [draft()] }).stage, 'prework');
  const d = flatRun({ issue: ticket(), prs: [draft()] }, 'dev');
  assert.deepEqual([d.stage, d.ticket, d.subtask, d.env], ['pr', 'ACM-5', 'ACM-5', 'pr']);
  const done = { ...empty(), stages: [{ stage: 'pr', subtask: 'ACM-5', env: 'pr', sha: 'abc1234def', outcome: 'fail' }] };
  assert.equal(decide({ issue: ticket(), prs: [draft({ headRefOid: 'new' })], state: done, cfg: flat, role: 'dev' }).stage, 'pr-fix');
  assert.match(flatRun({ issue: ticket({ status: 'Reviewing' }), prs: [draft({ repo: 'acme/api' })] }, 'dev').reason, /no PR build/);
});

test('flat: shared when merged or awaiting QA, shared-fix when it comes back after a failed run, then signoff', () => {
  const s = flatRun({ issue: ticket({ status: 'Merged' }) });
  assert.deepEqual([s.stage, s.subtask, s.env, s.firstTest], ['shared', 'ACM-5', 'shared', true]);
  assert.equal(flatRun({ issue: ticket({ status: 'Awaiting QA' }) }).stage, 'shared');
  const failed = { ...empty(), stages: [{ stage: 'shared', subtask: 'ACM-5', env: 'shared', outcome: 'fail', at: at(1) }] };
  const again = (event) => decide({ issue: ticket({ status: 'Merged' }), state: failed, cfg: flat, role: 'qa', event });
  assert.match(again({ kind: 'status', source: 'internal', at: at(2) }).reason, /waits for the fix/);
  assert.match(again({ kind: 'status', source: 'poll', status: 'Merged', at: at(0) }).reason, /waits for the fix/, 'an older event');
  const fix = again({ kind: 'status', source: 'poll', status: 'Merged', at: at(5) });
  assert.deepEqual([fix.stage, fix.subtask, fix.env], ['shared-fix', 'ACM-5', 'shared']);
  const passed = { ...empty(), stages: [...failed.stages, { stage: 'shared-fix', subtask: 'ACM-5', env: 'shared', outcome: 'pass', at: at(6) }] };
  assert.match(decide({ issue: ticket({ status: 'Merged' }), state: passed, cfg: flat, role: 'qa' }).reason, /sign-off waits for Awaiting QA/);
  assert.equal(decide({ issue: ticket({ status: 'Awaiting QA' }), state: passed, cfg: flat, role: 'qa' }).stage, 'signoff');
  passed.stages.push({ stage: 'signoff', outcome: 'pass' });
  assert.equal(decide({ issue: ticket({ status: 'Awaiting QA' }), state: passed, cfg: flat, role: 'qa' }).run, false);
});

test('flat: with no test status, signoff follows a passing shared run in a merged status', () => {
  const c = config({ tracker: { model: 'flat', types: { work: [], rework: null }, statuses: { test: null, tested: null } } });
  const passed = { ...empty(), stages: [{ stage: 'shared', subtask: 'ACM-5', env: 'shared', outcome: 'pass', at: at(1) }] };
  assert.equal(decide({ issue: ticket({ status: 'Merged' }), state: passed, cfg: c, role: 'qa' }).stage, 'signoff');
  assert.equal(decide({ issue: ticket({ status: null }), state: empty(), cfg: c, role: 'qa' }).run, false, 'no status never matches a null test status');
});

// Targeted claims

test('a targeted ticket is tested on the shared environment now, outside the fence and whatever ran before', () => {
  const aim = (input, role = 'qa', c = cfg) => target({ state: empty(), cfg: c, role, ...input });
  const s = aim({ issue: task({ status: 'Merged' }), parent: story({ tester: 'someone-else' }) });
  assert.deepEqual([s.run, s.stage, s.ticket, s.subtask, s.env, s.targeted, s.warning], [true, 'shared', 'ACM-1', 'ACM-2', 'shared', true, undefined]);
  assert.equal(aim({ issue: task({ type: 'Rework', status: 'Merged' }), parent: story() }).stage, 'shared-fix');
  const p = aim({ issue: story({ status: 'Awaiting QA', work: [{ key: 'ACM-2', status: 'Merged' }] }) });
  assert.deepEqual([p.stage, p.ticket, p.subtask, p.warning], ['shared', 'ACM-1', null, undefined], 'a tested ticket as a whole');
  assert.match(aim({ issue: task(), parent: story() }).warning, /ACM-2 is Building: its change may not be on staging yet/);
  assert.match(aim({ issue: story({ type: 'Epic' }) }).reason, /Epic is not tested/);
  assert.match(aim({ issue: task({ status: 'Merged' }), parent: story() }, 'dev').reason, /belongs to the qa machine/);
  const f = aim({ issue: ticket({ status: 'Merged' }) }, 'qa', flat);
  assert.deepEqual([f.stage, f.subtask], ['shared', 'ACM-5'], 'flat: the ticket is its own subtask');
  assert.match(aim({ issue: { key: 'ACM-7', unread: true, isWork: false, work: [] } }).warning, /ACM-7 was not read \(Jira has no adapter\)/);
});
