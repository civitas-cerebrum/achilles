// This team's own config/ (not the fixture): the queries, field mapping, grants, limits, templates and onboarding
// facts it implies must hold together. Every assertion is derived from the config itself, so the same file checks
// any team's build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { configFrom, keyRe, migrateEnv } from '../scripts/lib/config.mjs';
import { checkBrevity, checkIssue, gate, KINDS } from '../scripts/lib/outbound.mjs';
import { validEvent } from '../scripts/lib/listener.mjs';
import { childEventsQuery, childrenQuery, columnQuery, containerChildrenQuery, containerQuery, fenceQuery, fieldRef, reportedQuery, toTicket } from '../scripts/lib/trackers/jira.mjs';

const read = (f) => JSON.parse(readFileSync(new URL(`../config/${f}`, import.meta.url), 'utf8'));
const pipeline = read('pipeline.json');
const grants = read('grants.json');
const onboard = read('onboard.json');
const ME = 'account-under-test';
const cfg = configFrom(pipeline, grants, { __MOD_ENV___WORKSPACE: '/tmp/ws', __MOD_ENV___TESTER: ME });
const t = cfg.tracker;
const jira = t.kind === 'jira';
const work = [...t.types.work, t.types.rework].filter(Boolean);
const quotedIn = (jql, xs) => xs.every((x) => jql.includes(`"${x}"`));
const listed = (jql) => (jql.match(/issuetype in \(([^)]*)\)/)?.[1] ?? '').split(', ').filter(Boolean);
const sentence = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const words = (n, per = 8) => Array.from({ length: Math.ceil(n / per) }, (_, i) => `${sentence(Math.min(per, n - i * per))}.`).join('\n\n');

test('the config loads as a machine would load it', () => {
  assert.equal(cfg.mod.name, '__MOD__');
  assert.equal(cfg.mod.envPrefix ?? '__MOD_ENV__', '__MOD_ENV__');
  assert.ok(['jira', 'manual'].includes(t.kind));
  assert.ok(['split', 'flat'].includes(t.model));
});

test('the key pattern reads this project\'s keys, and the listener accepts them', () => {
  const re = keyRe(cfg);
  const key = `${t.project ?? 'ABC'}-123`;
  assert.ok(re.test(key), `${t.keyPattern} matches ${key}`);
  assert.ok(!re.test('not a key'));
  assert.deepEqual(validEvent({ key, status: t.statuses.merged[0] ?? 'Done', type: t.types.tested[0] }, re)?.key, key);
  assert.equal(validEvent({ key: 'nope', status: 'x' }, re), null);
});

test('statuses do not contradict each other', () => {
  const s = t.statuses;
  assert.ok(s.development.length && s.merged.length, 'development and merged statuses are named');
  assert.deepEqual(s.development.filter((x) => s.merged.includes(x)), [], 'no status is both in development and merged');
  if (s.test) assert.ok(!s.development.includes(s.test) && !s.ignored.includes(s.test), 'the test status is neither development nor ignored');
  if (s.tested) assert.notEqual(s.tested, s.test);
});

test('the watcher queries carry the fence, the types and the fields', { skip: !jira && 'the tracker is not watched' }, () => {
  const fence = fenceQuery(cfg, ME);
  assert.match(fence, new RegExp(`^project = ${t.project}\\b`));
  assert.ok(quotedIn(fence, t.types.tested), fence);
  for (const s of t.statuses.ignored) assert.ok(fence.includes(`"${s}"`), `${s} is left alone: ${fence}`);
  if (cfg.fence.by === 'tester-field') assert.ok(fence.includes(`${fieldRef(t.fields.tester)} = "${ME}"`), fence);
  if (cfg.fence.by !== 'project' && t.fields.team) assert.ok(fence.includes(`${fieldRef(t.fields.team)} = "${t.teamId}"`), fence);
  if (t.types.container && t.fields.tester) {
    assert.match(containerQuery(cfg, ME), new RegExp(`issuetype = "${t.types.container}"`));
    assert.match(containerChildrenQuery(cfg, [`${t.project}-1`]), / is EMPTY/);
  }
  const reported = reportedQuery(cfg);
  assert.ok(quotedIn(reported, [...t.types.tested, ...work]), reported);
  assert.equal(new Set(listed(reported)).size, listed(reported).length, `no type twice: ${reported}`);
  if (t.statuses.test) assert.ok(columnQuery(cfg).includes(`status = "${t.statuses.test}"`));
});

test('a defect filed under a ticket is followed by the poll, and its work list stays its work items', { skip: (!jira || t.model !== 'split') && 'flat model or no watcher' }, () => {
  const k = `${t.project}-1`;
  const events = childEventsQuery(cfg, [k]);
  assert.ok(quotedIn(events, [...work, t.types.bug].filter(Boolean)), events);
  assert.equal(new Set(listed(events)).size, listed(events).length, `no type twice: ${events}`);
  const items = childrenQuery(cfg, [k]);
  assert.ok(quotedIn(items, work), items);
});

test('a ticket read from the tracker maps this team\'s field ids', () => {
  const { tester, team, readiness } = t.fields;
  const raw = (type) => ({ key: `${t.project ?? 'ABC'}-7`, fields: { summary: 's', status: { name: t.statuses.development[0] }, issuetype: { name: type, subtask: false },
    parent: { key: `${t.project ?? 'ABC'}-6`, fields: { issuetype: { name: t.types.tested[0] } } },
    ...(tester ? { [tester]: { accountId: ME } } : {}), ...(team ? { [team]: { id: t.teamId } } : {}), ...(readiness ? { [readiness]: { value: t.readyValue } } : {}) } });
  const ticket = toTicket(raw(t.types.tested[0]), cfg);
  assert.equal(ticket.tester, tester ? ME : null);
  assert.equal(ticket.team, team ? t.teamId : null);
  assert.equal(ticket.readiness, readiness ? t.readyValue : null);
  assert.equal(ticket.isWork, false);
  for (const w of work) assert.equal(toTicket(raw(w), cfg).isWork, t.model === 'split', `${w} is a work item`);
});

test('every granted move is a tested type leaving the test status for the tested one, and only those pass the gate', () => {
  const qa = cfg.writes.qa ?? [];
  assert.deepEqual(qa.filter((k) => !KINDS.includes(k)), [], 'writes are known kinds');
  if (grants.transitions.length) assert.ok(qa.includes('transition'), 'a granted move needs the transition write');
  for (const g of grants.transitions) {
    assert.deepEqual(g.issueTypes.filter((x) => !t.types.tested.includes(x)), [], `${g.transition}: tested types only`);
    if (t.statuses.test) assert.equal(g.from, t.statuses.test);
    if (t.statuses.tested) assert.equal(g.to, t.statuses.tested);
    for (const type of g.issueTypes) {
      const ok = gate({ kind: 'transition', transition: { type, from: g.from, to: g.to }, cfg: { ...cfg, role: 'qa' } });
      assert.equal(ok.ok, true, ok.problems.join('; '));
      assert.equal(ok.transition, g.transition);
      const other = gate({ kind: 'transition', transition: { type, from: g.from, to: t.statuses.merged[0] }, cfg: { ...cfg, role: 'qa' } });
      assert.equal(other.ok, false, `${type} → ${t.statuses.merged[0]} is not granted`);
    }
  }
});

test('the comment limits are coherent and the gate applies them', () => {
  for (const [kind, b] of Object.entries(cfg.outbound.brevity)) {
    assert.ok(b.maxSentenceWords <= b.maxParagraphWords && b.maxParagraphWords <= b.maxWords, `${kind}: sentence ≤ paragraph ≤ comment`);
    assert.deepEqual(checkBrevity(kind, words(Math.min(20, b.maxWords)), cfg), [], `${kind}: a short comment passes`);
    assert.ok(checkBrevity(kind, words(b.maxWords + 1), cfg).some((m) => m.includes(`under ${b.maxWords}`)), `${kind}: ${b.maxWords + 1} words are refused`);
    const asks = Array.from({ length: b.maxQuestions + 1 }, (_, i) => `${i + 1}. [high] Question ${i + 1}?`).join('\n');
    assert.ok(checkBrevity(kind, `Questions\n${asks}`, cfg).some((m) => m.includes(`at most ${b.maxQuestions}`)), `${kind}: ${b.maxQuestions + 1} questions are refused`);
  }
});

test('each ticket template is for a known type, and a draft that follows it passes', () => {
  const types = new Set([...t.types.tested, ...work, t.types.bug].filter(Boolean));
  for (const [type, tpl] of Object.entries(cfg.outbound.templates)) {
    assert.ok(types.has(type), `${type} is a type this team files or tests`);
    if (tpl.allowed) assert.deepEqual(tpl.required.filter((h) => !tpl.allowed.includes(h)), [], `${type}: required headings are allowed`);
    if (tpl.summaryHeading && tpl.allowed) assert.ok(tpl.allowed.includes(tpl.summaryHeading), `${type}: the summary heading is a heading`);
    const headings = tpl.required.length ? tpl.required : (tpl.allowed ?? []).slice(0, 1);
    const draft = headings.map((h) => `## ${h}\n\n${sentence(3)}.`).join('\n\n');
    assert.deepEqual(checkIssue(type, draft, cfg.outbound.templates), [], `${type}: a draft with its headings passes`);
    if (tpl.required.length) assert.ok(checkIssue(type, draft.replace(`## ${tpl.required[0]}`, '## Something else'), cfg.outbound.templates).length, `${type}: a missing heading is refused`);
    if (tpl.maxWords) assert.ok(checkIssue(type, `${draft}\n\n${words(tpl.maxWords)}`, cfg.outbound.templates).some((m) => m.includes(`cap is ${tpl.maxWords}`)), `${type}: over ${tpl.maxWords} words is refused`);
  }
});

test('stage owners, the poll, the listener and sign-off have usable values', () => {
  for (const [stage, owner] of Object.entries(cfg.stageOwners)) assert.ok(['qa', 'dev', 'any', null].includes(owner), `${stage}: ${owner}`);
  assert.ok(Object.values(cfg.stageOwners).some((o) => o === 'qa' || o === 'any'), 'this machine owns a stage');
  assert.ok(cfg.poll.minutes > 0);
  assert.ok(Number.isInteger(cfg.listener.port) && cfg.listener.port > 1023 && cfg.listener.port < 65536);
  assert.ok(cfg.signoff.minReceiptScore > 0);
  assert.ok(cfg.envs.pr.name && cfg.envs.shared.name);
});

test('settings an earlier version named differently are read under the names the engine uses', () => {
  const legacy = pipeline.mod?.legacyEnv ?? {};
  const engine = ['TRACKER_EMAIL', 'TRACKER_API_TOKEN', 'TRACKER_API_TOKEN_FILE'];
  for (const [from, to] of Object.entries(legacy)) {
    assert.ok(engine.includes(to) || to.startsWith('__MOD_ENV___'), `${from} → ${to}: a name the engine reads`);
    assert.equal(migrateEnv({ [from]: 'v' }, legacy).env[to], 'v');
  }
});

test('onboarding checks this team\'s repositories, version and connector', () => {
  assert.match(onboard.minClaudeCode, /^\d+\.\d+\.\d+$/);
  for (const repo of cfg.code.repos) assert.ok(onboard.access.includes(repo), `onboarding checks access to ${repo}`);
  if (onboard.connector) assert.doesNotThrow(() => new RegExp(onboard.connector.pattern, 'i'));
  assert.match(onboard.marketplace.name, /^[a-z][a-z0-9-]*$/, 'the marketplace name it installs from is configured, not guessed');
  for (const r of onboard.replaces) assert.match(r.plugin, /^[\w.-]+@[\w.-]+$/, 'an earlier plugin is named by its id');
  if (onboard.connector && t.connector) assert.equal(onboard.connector.pattern, t.connector);
  if (jira) assert.ok(onboard.token?.url.startsWith('https://'), 'a watched tracker names where a token is made');
  const clone = onboard.testProject.clone;
  if (clone) assert.match(clone.repo, /^[\w.-]+\/[\w.-]+$/);
});
