import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pollPrs } from '../scripts/lib/poll.mjs';
import { openTracker } from '../scripts/lib/tracker.mjs';
import { keyRe } from '../scripts/lib/config.mjs';
import { store } from '../scripts/lib/store.mjs';
import { config, merge, pipeline, grants } from './fixtures/config.mjs';

const manual = { tracker: { kind: 'manual', label: 'Acme Tracker' }, fence: { by: 'project' } };
const cli = new URL('../scripts/qa.mjs', import.meta.url).pathname;

function setup(over = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'qa-manual-'));
  writeFileSync(join(dir, 'pipeline.json'), JSON.stringify(merge(merge(pipeline, manual), over)));
  writeFileSync(join(dir, 'grants.json'), JSON.stringify(grants));
  const ws = mkdtempSync(join(tmpdir(), 'qa-manual-ws-'));
  // No tracker token and no network: the manual tracker never reads.
  const env = { ...process.env, __MOD_ENV___ENV: '/nonexistent', __MOD_ENV___CONFIG_DIR: dir, __MOD_ENV___WORKSPACE: ws, TRACKER_EMAIL: '', TRACKER_API_TOKEN: '' };
  return (...args) => execFileSync('node', [cli, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
}

test('manual: test <KEY> builds a targeted claim without reading the tracker', () => {
  const qa = setup();
  const claim = JSON.parse(qa('test', 'acm-77'));
  assert.deepEqual([claim.stage, claim.ticket, claim.subtask, claim.env, claim.targeted, claim.summary], ['shared', 'ACM-77', null, 'shared', true, null]);
  assert.match(claim.warning, /ACM-77 was not read \(Acme Tracker has no adapter\): check that its change is on staging/);
  qa('done', '--outcome', 'pass');
  const flat = setup({ tracker: { model: 'flat', types: { work: [], rework: null } } });
  assert.equal(JSON.parse(flat('test', 'ACM-78')).subtask, 'ACM-78');
});

test('manual: reported and attach say the tracker has no adapter and the person does it through the connector', () => {
  const qa = setup();
  assert.throws(() => qa('reported'), (err) => /Acme Tracker has no adapter in this mod \(tracker.kind manual\): list the open tickets you reported through the Acme Tracker connector/.test(err.stderr));
  const f = join(mkdtempSync(join(tmpdir(), 'qa-f-')), 'a.txt');
  writeFileSync(f, 'x');
  assert.throws(() => qa('attach', 'ACM-1', f), (err) => /has no adapter.*attach the files to the ticket through the Acme Tracker connector/.test(err.stderr));
});

test('manual: watch idles with a clear message when PRs are not read either; next stays idle', () => {
  const qa = setup({ code: { host: 'manual' } });
  assert.match(qa('watch', '--once'), /idle: Acme Tracker has no adapter and code.host is manual, so there is nothing to watch/);
  const next = JSON.parse(qa('next'));
  assert.equal(next.idle, true);
  assert.match(next.manual, /claims come only from test <KEY>/);
  assert.match(qa('doctor'), /tracker\s+Acme Tracker: no adapter \(manual\)/);
});

test('manual with a GitHub code host: the watcher polls PRs only, and next shows each new PR once as a notice', () => {
  const cfg = config(manual);
  const st = store(mkdtempSync(join(tmpdir(), 'qa-manual-st-')));
  const listPrs = (repo) => (repo === 'acme/web' ? [{ repo, number: 4, headRefName: 'acm-12-menu', headRefOid: 'a1', isDraft: true }, { repo, number: 5, headRefName: 'chore/deps', headRefOid: 'b', isDraft: false }] : []);
  assert.equal(openTracker(cfg).reads, false);
  const r = pollPrs({ cfg, st, listPrs, keyRe: keyRe(cfg) });
  assert.deepEqual([r.prs, r.events], [1, 1]);
  assert.deepEqual(st.events().map((e) => [e.kind, e.key, e.pr.number]), [['pr', 'ACM-12', 4]]);
  assert.equal(pollPrs({ cfg, st, listPrs, keyRe: keyRe(cfg) }).events, 0, 'an unchanged head is not raised again');
});

test('manual: a PR event in the inbox becomes a one-time notice', () => {
  const qa = setup();
  qa('emit', 'ACM-12', '--kind', 'pr');
  const n = JSON.parse(qa('next'));
  assert.deepEqual([n.notice, n.key, n.hint], ['pr', 'ACM-12', 'test ACM-12 claims it']);
  assert.equal(JSON.parse(qa('next')).idle, true);
});
