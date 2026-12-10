import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureDir, merge, pipeline, grants } from './fixtures/config.mjs';

const cli = new URL('../scripts/qa.mjs', import.meta.url).pathname;
const fake = new URL('./fixtures/fake-tracker.mjs', import.meta.url).pathname;
const QA = 'user-qa';
const story = (over = {}) => ({ key: 'ACM-500', fields: { summary: 'A story', status: { name: 'Open' }, issuetype: { name: 'Story', subtask: false }, assignee: { accountId: 'acc-dev' }, customfield_20001: { accountId: QA }, customfield_20003: { value: 'Ready' }, subtasks: [], ...over } });
const stateDir = (ws) => join(ws, '.achilles', '__MOD__');

function configDir(over) {
  const dir = mkdtempSync(join(tmpdir(), 'qa-conf-'));
  writeFileSync(join(dir, 'pipeline.json'), JSON.stringify(merge(pipeline, over)));
  writeFileSync(join(dir, 'grants.json'), JSON.stringify(grants));
  return dir;
}

function qa(ws, args, extra = {}, issues = { 'ACM-500': story() }) {
  return execFileSync('node', ['--import', fake, cli, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, __MOD_ENV___ENV: '/nonexistent', __MOD_ENV___CONFIG_DIR: fixtureDir, __MOD_ENV___TESTER: QA, __MOD_ENV___WORKSPACE: ws, TRACKER_EMAIL: 'a@b', TRACKER_API_TOKEN: 't', FAKE_TRACKER: JSON.stringify(issues), ...extra },
  });
}
const ws = () => mkdtempSync(join(tmpdir(), 'qa-cli-'));

test('next claims prework for a ready story, done records it, a second claim finds nothing', () => {
  const w = ws();
  qa(w, ['emit', 'ACM-500']);
  qa(w, ['emit', 'acm-500']); // a duplicate hint is superseded; the key is upper-cased
  const claim = JSON.parse(qa(w, ['next']));
  assert.deepEqual([claim.stage, claim.ticket, claim.machine, claim.summary.ticket], ['prework', 'ACM-500', 'qa', 'A story']);
  assert.equal(JSON.parse(qa(w, ['next'])).resume, true, 'the claim survives until done');
  qa(w, ['done', '--outcome', 'pass', '--run', 'qa-1']);
  qa(w, ['emit', 'ACM-500']);
  assert.equal(JSON.parse(qa(w, ['next'])).idle, true, 'prework is not repeated');
  const state = JSON.parse(readFileSync(join(stateDir(w), 'tickets', 'ACM-500.json'), 'utf8'));
  assert.deepEqual(state.stages.map((s) => [s.stage, s.outcome, s.runId]), [['prework', 'pass', 'qa-1']]);
});

test('another QA\'s ticket is skipped, and a tracker error surfaces as it came', () => {
  const w = ws();
  qa(w, ['emit', 'ACM-500']);
  assert.equal(JSON.parse(qa(w, ['next'], { __MOD_ENV___TESTER: 'acc-other' })).idle, true);
  qa(w, ['emit', 'ACM-404']);
  assert.throws(() => qa(w, ['next']), (err) => /Jira GET \/issue\/ACM-404 answered 404 Not Found: .*does not exist/.test(err.stderr));
});

test('test <KEY> claims another Tester\'s ticket now, without the queue; it waits for a claim in flight', () => {
  const w = ws();
  const env = { __MOD_ENV___TESTER: 'acc-other' };
  const claim = JSON.parse(qa(w, ['test', 'ACM-500'], env));
  assert.deepEqual([claim.stage, claim.ticket, claim.subtask, claim.env, claim.targeted], ['shared', 'ACM-500', null, 'shared', true]);
  assert.match(claim.warning, /Open: its change may not be on staging yet/);
  assert.equal(JSON.parse(qa(w, ['next'], env)).resume, true, 'the targeted claim is the one in flight');
  assert.throws(() => qa(w, ['test', 'ACM-500'], env), (err) => /stage shared is in flight; settle it/.test(err.stderr));
  qa(w, ['done', '--outcome', 'pass', '--run', 'qa-9'], env);
  assert.equal(JSON.parse(qa(w, ['next'], env)).idle, true, 'nothing was added to the queue');
  const state = JSON.parse(readFileSync(join(stateDir(w), 'tickets', 'ACM-500.json'), 'utf8'));
  assert.deepEqual(state.stages.map((s) => [s.stage, s.env, s.outcome, s.runId]), [['shared', 'shared', 'pass', 'qa-9']]);
  assert.throws(() => qa(w, ['test', 'nonsense']), (err) => /Expected a ticket key/.test(err.stderr));
});

test('split: a merged work item is claimed on its tested ticket, and the tested ticket is looked at again after done', () => {
  const w = ws();
  const issues = {
    'ACM-500': story({ status: { name: 'Awaiting QA' } }),
    'ACM-501': { key: 'ACM-501', fields: { summary: 'The change', status: { name: 'Merged' }, issuetype: { name: 'Task', subtask: true }, parent: { key: 'ACM-500' }, assignee: { accountId: 'acc-dev' } } },
  };
  qa(w, ['emit', 'ACM-501'], {}, issues);
  const claim = JSON.parse(qa(w, ['next'], {}, issues));
  assert.deepEqual([claim.stage, claim.ticket, claim.subtask, claim.env, claim.summary.subtask], ['shared', 'ACM-500', 'ACM-501', 'shared', 'The change']);
  qa(w, ['done', '--outcome', 'pass', '--run', 'qa-2'], {}, issues);
  assert.equal(JSON.parse(qa(w, ['next'], {}, issues)).stage, 'signoff', 'every work item passed: sign-off');
});

test('flat: the ticket carries its own statuses; shared then signoff', () => {
  const w = ws();
  const dir = configDir({ tracker: { model: 'flat', types: { work: [], rework: null } } });
  const issues = { 'ACM-600': story({ summary: 'Flat', status: { name: 'Awaiting QA' } }) };
  issues['ACM-600'].key = 'ACM-600';
  qa(w, ['emit', 'ACM-600'], { __MOD_ENV___CONFIG_DIR: dir }, issues);
  const claim = JSON.parse(qa(w, ['next'], { __MOD_ENV___CONFIG_DIR: dir }, issues));
  assert.deepEqual([claim.stage, claim.ticket, claim.subtask, claim.env], ['shared', 'ACM-600', 'ACM-600', 'shared']);
  qa(w, ['done', '--outcome', 'pass'], { __MOD_ENV___CONFIG_DIR: dir }, issues);
  assert.equal(JSON.parse(qa(w, ['next'], { __MOD_ENV___CONFIG_DIR: dir }, issues)).stage, 'signoff');
});

test('next gives a heads-up once for a ticket entering the test status; track no leaves a reported ticket alone', () => {
  const w = ws();
  const issues = { 'ACM-1': { key: 'ACM-1', fields: { summary: 'A bug I filed', status: { name: 'Open' }, issuetype: { name: 'Bug', subtask: false }, reporter: { accountId: 'acc-me' }, subtasks: [] } } };
  const env = { __MOD_ENV___TESTER: 'acc-other', FAKE_ME: 'acc-me' };
  qa(w, ['emit', 'ACM-1'], env, issues);
  assert.equal(JSON.parse(qa(w, ['next'], env, issues)).idle, true, 'an open Bug you reported waits until it is ready to test');
  mkdirSync(stateDir(w), { recursive: true });
  appendFileSync(join(stateDir(w), 'inbox.jsonl'), `${JSON.stringify({ id: 'e-intest', at: 'now', source: 'poll', kind: 'status', key: 'ACM-1', status: 'Awaiting QA' })}\n`);
  const heads = JSON.parse(qa(w, ['next'], env, issues));
  assert.deepEqual([heads.headsup, heads.key, heads.status], ['in-test', 'ACM-1', 'Awaiting QA']);
  assert.notEqual(JSON.parse(qa(w, ['next'], env, issues)).headsup, 'in-test', 'once per event');
  assert.equal(JSON.parse(qa(w, ['track', 'ACM-1', 'no'], env, issues)).answer, 'no');
  const quiet = configDir({ follow: { headsUp: false } });
  const w2 = ws();
  mkdirSync(stateDir(w2), { recursive: true });
  appendFileSync(join(stateDir(w2), 'inbox.jsonl'), `${JSON.stringify({ id: 'e2', at: 'now', source: 'poll', kind: 'status', key: 'ACM-1', status: 'Awaiting QA' })}\n`);
  assert.equal(JSON.parse(qa(w2, ['next'], { ...env, __MOD_ENV___CONFIG_DIR: quiet }, issues)).headsup, undefined, 'follow.headsUp off');
});

test('check-post writes the text to post without priority tags, and refuses an untagged question', () => {
  const w = ws();
  const draft = join(w, 'ACM-500-shared-comment.md');
  writeFileSync(draft, '**Fails on AC3.**\n\n**Questions**\n1. [high] Dana: should step 2 show hours and minutes?\n\n**Notes**\n[low] The PR links the wrong ticket.\n');
  const checked = JSON.parse(qa(w, ['check-post', '--kind', 'ticket-comment', '--file', draft]));
  assert.equal(readFileSync(checked.post, 'utf8'), '**Fails on AC3.**\n\n**Questions**\n1. Dana: should step 2 show hours and minutes?\n\n**Notes**\nThe PR links the wrong ticket.\n');
  writeFileSync(draft, '**Questions**\n1. Dana: should step 2 show hours and minutes?\n');
  assert.throws(() => qa(w, ['check-post', '--kind', 'ticket-comment', '--file', draft]), (err) => err.status === 2 && /has no priority/.test(err.stdout));
  const transition = JSON.parse(qa(w, ['check-post', '--kind', 'transition', '--type', 'Story', '--from', 'Awaiting QA', '--to', 'QA passed']));
  assert.equal(transition.transition, 'Approve');
});

test('record, signoff-check, attach and doctor', () => {
  const w = ws();
  qa(w, ['record', 'write', 'ACM-500', '--what', 'shared verdict', '--where', 'https://acme.example/browse/ACM-500']);
  qa(w, ['record', 'move', 'ACM-500', '--from', 'Awaiting QA', '--to', 'QA passed', '--run', 'r1']);
  assert.match(readFileSync(join(stateDir(w), 'moves.md'), 'utf8'), /\| ACM-500 \| Awaiting QA \| QA passed \| r1 \| none \|/);
  assert.throws(() => qa(w, ['signoff-check', 'ACM-500']), (err) => err.status === 2 && /FAIL sign-off receipt/.test(err.stdout) && /latest staging run green/.test(err.stdout));
  const file = join(w, 'shot.png');
  writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]));
  assert.deepEqual(JSON.parse(qa(w, ['attach', 'ACM-500', file])), [{ id: '1', filename: 'shot.png', size: 5 }]);
  const doctor = qa(w, ['doctor']);
  assert.match(doctor, /fence\s+tester-field \(Tester user-qa\)/);
  assert.match(doctor, /tracker\s+Jira: signed in as Fake Person/);
  assert.match(doctor, /stages owned\s+prework, shared, shared-fix, signoff, ask/);
});
