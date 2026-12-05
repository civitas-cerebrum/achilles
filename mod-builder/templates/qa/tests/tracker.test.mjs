import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changes, mentionsOf, pollOnce, replies } from '../scripts/lib/poll.mjs';
import { branchKey, prsFor } from '../scripts/lib/github.mjs';
import { childEventsQuery, childrenQuery, columnQuery, containerChildrenQuery, containerQuery, fenceQuery, inheritTester, jiraClient, open, reportedQuery, toComment, toTicket } from '../scripts/lib/trackers/jira.mjs';
import { openTracker } from '../scripts/lib/tracker.mjs';
import { store } from '../scripts/lib/store.mjs';
import { config, QA } from './fixtures/config.mjs';

const cfg = config();

test('the poll emits one event per changed status, readiness or PR head', () => {
  const tickets = [{ key: 'ACM-1', status: 'Building' }, { key: 'ACM-2', status: 'Building' }];
  const prs = [{ key: 'ACM-2', repo: 'r', number: 1, headRefOid: 'a', isDraft: true }];
  const first = changes({ statuses: {}, heads: {} }, tickets, prs, 'Ready');
  assert.equal(first.events.length, 3);
  assert.equal(changes(first.snapshot, tickets, prs, 'Ready').events.length, 0);
  assert.deepEqual(changes(first.snapshot, tickets, [{ ...prs[0], headRefOid: 'b' }], 'Ready').events.map((e) => e.kind), ['pr']);
  const t = (readiness) => [{ key: 'ACM-1', isWork: false, status: 'Open', readiness }];
  const before = changes({ statuses: {}, heads: {} }, t('Unready'), [], 'Ready').snapshot;
  const ready = changes(before, t('Ready'), [], 'Ready');
  assert.deepEqual(ready.events.map((e) => e.kind), ['readiness']);
  assert.equal(changes(ready.snapshot, t('Ready'), [], 'Ready').events.length, 0, 'announced once');
  assert.equal(changes(before, t('Ready'), [], null).events.length, 0, 'no readyValue: no readiness events');
});

test('branches map to ticket keys', () => {
  assert.equal(branchKey('acm-28170'), 'ACM-28170');
  assert.equal(branchKey('acm-28170-fix-menu'), 'ACM-28170');
  assert.equal(branchKey('main'), null);
  assert.equal(prsFor([{ headRefName: 'acm-123' }, { headRefName: 'acm-1234' }], 'ACM-123').length, 1);
});

test('queries follow the fence kind and skip clauses whose config is null', () => {
  assert.equal(fenceQuery(cfg, QA), 'project = ACM AND cf[20002] = "team-acme" AND cf[20001] = "user-qa" AND issuetype in ("Story", "Bug") AND status not in ("Done", "Released")');
  assert.equal(fenceQuery(config({ fence: { by: 'team' } }), null), 'project = ACM AND cf[20002] = "team-acme" AND issuetype in ("Story", "Bug") AND status not in ("Done", "Released")');
  assert.equal(fenceQuery(config({ fence: { by: 'project' }, tracker: { statuses: { ignored: [] } } }), null), 'project = ACM AND issuetype in ("Story", "Bug")');
  assert.match(containerQuery(cfg, QA), /issuetype = "Epic"/);
  assert.match(containerChildrenQuery(cfg, ['ACM-E']), /parent in \(ACM-E\) AND cf\[20001\] is EMPTY/);
  const reported = reportedQuery(cfg);
  assert.match(reported, /reporter = currentUser\(\) AND statusCategory != Done/);
  assert.match(reported, /"Story", "Bug", "Task", "Rework"/);
  assert.doesNotMatch(reported, /cf\[/, 'no Tester, team or readiness filter');
  assert.equal(columnQuery(cfg), 'project = ACM AND cf[20002] = "team-acme" AND status = "Awaiting QA"');
  assert.equal(columnQuery(config({ tracker: { fields: { team: null } } })), 'project = ACM AND status = "Awaiting QA"');
});

test('the poll follows a defect filed under a tested ticket; a ticket\'s work list stays its work items', () => {
  assert.equal(childEventsQuery(cfg, ['ACM-1', 'ACM-2']), 'parent in (ACM-1, ACM-2) AND issuetype in ("Task", "Rework", "Bug")');
  assert.equal(childrenQuery(cfg, ['ACM-1']), 'parent in (ACM-1) AND issuetype in ("Task", "Rework")');
  assert.equal(childEventsQuery(config({ tracker: { types: { bug: null } } }), ['ACM-1']), 'parent in (ACM-1) AND issuetype in ("Task", "Rework")');
  assert.equal(childEventsQuery(config({ tracker: { types: { bug: 'Rework' } } }), ['ACM-1']), 'parent in (ACM-1) AND issuetype in ("Task", "Rework")', 'no type twice');
});

test('toTicket reads the configured fields; a work item is a sub-task or a work type, only in the split model', () => {
  const raw = (type, subtask = false) => ({ key: 'ACM-3', fields: { summary: 's', status: { name: 'Merged' }, issuetype: { name: type, subtask },
    parent: { key: 'ACM-9', fields: { issuetype: { name: 'Story' } } }, customfield_20001: { accountId: QA }, customfield_20002: { id: 'team-acme', name: 'Acme' }, customfield_20003: { value: 'Ready' } } });
  const t = toTicket(raw('Task'), cfg);
  assert.deepEqual([t.isWork, t.parent, t.parentType, t.tester, t.team, t.readiness], [true, 'ACM-9', 'Story', QA, 'team-acme', 'Ready']);
  assert.equal(toTicket(raw('Sub-item', true), cfg).isWork, true);
  assert.equal(toTicket(raw('Story'), cfg).isWork, false);
  assert.equal(toTicket(raw('Task'), config({ tracker: { model: 'flat' } })).isWork, false);
  assert.equal(toTicket(raw('Story'), config({ tracker: { fields: { tester: null, team: null, readiness: null } }, fence: { by: 'project' } })).tester, null);
});

test('a tested ticket with no Tester takes its container\'s Tester; its own wins; off without container or tester field', async () => {
  const epic = { key: 'ACM-E', type: 'Epic', tester: QA };
  const get = async (k) => (k === 'ACM-E' ? epic : { key: k, type: 'Story' });
  const story = { key: 'ACM-S', type: 'Story', isWork: false, parent: 'ACM-E', tester: null };
  assert.equal((await inheritTester(story, get, cfg)).tester, QA);
  assert.equal((await inheritTester({ ...story, tester: 'qa-2' }, get, cfg)).tester, 'qa-2', 'own Tester wins');
  assert.equal((await inheritTester({ ...story, parent: null }, get, cfg)).tester, null);
  assert.equal((await inheritTester(story, get, config({ tracker: { types: { container: null } } }))).tester, null, 'no container type: off');
});

test('the Jira client passes upstream errors through, and needs the tracker token', async () => {
  assert.throws(() => jiraClient({ site: 'acme.example' }), /TRACKER_EMAIL and TRACKER_API_TOKEN/);
  const api = jiraClient({ site: 'acme.example', email: 'a', token: 'b' }, async () => ({ ok: false, status: 403, statusText: 'Forbidden', text: async () => 'no access' }));
  await assert.rejects(api.issue('ACM-1', ['summary']), /Jira GET \/issue\/ACM-1 answered 403 Forbidden: no access/);
  assert.throws(() => openTracker(config({ tracker: { kind: 'linear' } })), /tracker.kind "linear" has no adapter/);
});

test('comments are read into text and mentioned account ids', () => {
  const c = toComment({ id: '1', created: 't', author: { accountId: 'x', displayName: 'X' }, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: QA, text: '@Q' } }, { type: 'text', text: ' is this right?' }] }] } });
  assert.deepEqual([c.authorId, c.author, c.text, c.mentions], ['x', 'X', '@Q is this right?', [QA]]);
});

const comment = (id, created, authorId, mentions = []) => ({ id, created, authorId, author: authorId, parentId: null, text: `comment ${id}`, mentions });

test('replies: others\' comments after the last pass become events; mine and older ones do not; new tickets are baselined', async () => {
  const list = { 'ACM-1': [comment('3', '2026-01-05T10:00:00.000+0100', 'acc-dev'), comment('2', '2026-01-05T09:30:00.000+0100', QA), comment('1', '2026-01-04T09:00:00.000+0100', 'acc-po')] };
  const tracker = { comments: async (k) => { if (k === 'ACM-404') throw new Error('Jira GET /x answered 404 Not Found: gone'); return list[k] ?? []; } };
  const r = await replies({ cfg, tracker, me: QA, keys: ['ACM-1', 'ACM-2', 'OTH-1', 'ACM-404'], previous: { 'ACM-1': '2026-01-05T08:00:00.000Z', 'ACM-404': '2026-01-01T00:00:00.000Z' }, nowIso: '2026-01-05T12:00:00.000Z' });
  assert.deepEqual(r.events.map((e) => [e.key, e.comment.id, e.comment.excerpt]), [['ACM-1', '3', 'comment 3']]);
  assert.equal(r.seen['ACM-1'], '2026-01-05T09:00:00.000Z');
  assert.equal(r.seen['ACM-2'], '2026-01-05T12:00:00.000Z');
  assert.equal(r.seen['OTH-1'], undefined, 'another project is not tracked');
  assert.equal(r.seen['ACM-404'], undefined, 'an unreadable ticket is dropped');
  assert.equal((await replies({ cfg, tracker, me: QA, keys: ['ACM-1'], previous: r.seen })).events.length, 0);
});

test('mentions: a comment mentioning me on any ticket since the last pass is raised once', async () => {
  const tracker = {
    updatedSince: async () => ['ACM-9'],
    comments: async () => [comment('11', '2026-01-05T14:43:00.000+0100', 'acc-po', [QA]), comment('10', '2026-01-05T14:40:00.000+0100', 'x', ['other']), comment('9', '2026-01-05T12:00:00.000+0100', 'acc-po', [QA])],
  };
  assert.equal((await mentionsOf({ tracker, me: QA, since: undefined, nowIso: 'T' })).events.length, 0);
  const r = await mentionsOf({ tracker, me: QA, since: '2026-01-05T13:30:00.000Z' });
  assert.deepEqual(r.events.map((e) => [e.comment.id, e.mention]), [['11', true]]);
  assert.equal((await mentionsOf({ tracker, me: QA, since: '2026-01-05T13:30:00.000Z', skip: new Set(['11']) })).events.length, 0);
});

function fakeTracker(over = {}) {
  const calls = [];
  const rec = (name, value) => async (...a) => { calls.push([name, ...a]); return typeof value === 'function' ? value(...a) : value; };
  return { calls, reads: true, myself: rec('myself', { id: 'acc-me' }), fenced: rec('fenced', { tickets: [], containers: 0 }), reported: rec('reported', []),
    children: rec('children', []), column: rec('column', []), comments: rec('comments', []), updatedSince: rec('updatedSince', []), ...over };
}

test('pollOnce: follow switches gate reported, heads-up, replies and mentions; flat tickets carry their own PRs', async () => {
  const st = store(mkdtempSync(join(tmpdir(), 'qa-poll-')));
  const off = config({ follow: { reported: false, headsUp: false, replies: false, mentions: false } });
  const t = fakeTracker();
  await pollOnce({ cfg: off, tracker: t, st, listPrs: () => [] });
  assert.deepEqual(t.calls.map((c) => c[0]), ['fenced', 'children'], 'nothing followed beyond the fence');

  const flat = config({ tracker: { model: 'flat', types: { work: [], rework: null } }, fence: { by: 'team' } }, { __MOD_ENV___TESTER: '' });
  const own = { key: 'ACM-5', isWork: false, status: 'Building', type: 'Story' };
  const ft = fakeTracker({ fenced: async () => ({ tickets: [own], containers: 0 }) });
  const st2 = store(mkdtempSync(join(tmpdir(), 'qa-poll-')));
  const r = await pollOnce({ cfg: flat, tracker: ft, st: st2, listPrs: (repo) => (repo === 'acme/web' ? [{ repo, number: 3, headRefName: 'acm-5-x', headRefOid: 'h', isDraft: true }] : []) });
  assert.equal(r.prs, 1);
  assert.deepEqual(st2.events().map((e) => [e.kind, e.key]), [['status', 'ACM-5'], ['pr', 'ACM-5']]);
  assert.ok(ft.calls.some((c) => c[0] === 'myself'), 'no Tester field: the person\'s id comes from the tracker');
  assert.ok(!ft.calls.some((c) => c[0] === 'children'), 'flat: no work items');
});

test('open(): reading a split tested ticket fills its work items from the tracker', async () => {
  const issues = {
    'ACM-1': { key: 'ACM-1', fields: { summary: 'S', status: { name: 'Awaiting QA' }, issuetype: { name: 'Story' }, subtasks: [] } },
    'ACM-2': { key: 'ACM-2', fields: { summary: 'T', status: { name: 'Merged' }, issuetype: { name: 'Task' }, parent: { key: 'ACM-1' } } },
  };
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/search/jql')) return { ok: true, status: 200, json: async () => ({ issues: [issues['ACM-2']], isLast: true }) };
    const key = u.pathname.split('/issue/')[1];
    return { ok: true, status: 200, json: async () => issues[key] };
  };
  const t = open({ ...cfg, secrets: { trackerEmail: 'a', trackerToken: 'b' } }, fetchImpl);
  const s = await t.read('ACM-1');
  assert.deepEqual(s.work, [{ key: 'ACM-2', status: 'Merged', type: 'Task' }]);
});
