import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configFrom, loadConfig, migrateEnv, parseEnv } from '../scripts/lib/config.mjs';
import { decide } from '../scripts/lib/stage.mjs';
import { gate } from '../scripts/lib/outbound.mjs';
import { config, fixtureDir, pipeline } from './fixtures/config.mjs';

test('env files parse; the machine\'s fence and secrets come from the environment', () => {
  assert.deepEqual(parseEnv('# c\nexport A="1"\nB=two\n'), { A: '1', B: 'two' });
  const cfg = loadConfig({ __MOD_ENV___ENV: '/nonexistent', __MOD_ENV___CONFIG_DIR: fixtureDir, __MOD_ENV___WORKSPACE: '/tmp/ws', __MOD_ENV___TESTER: 'user-qa', __MOD_ENV___ASSIGNEE: '', __MOD_ENV___EXCLUDE: 'ACM-1, ACM-2', TRACKER_EMAIL: 'a@b', TRACKER_API_TOKEN: 't' });
  assert.deepEqual(cfg.fence.exclude, ['ACM-1', 'ACM-2']);
  assert.equal(cfg.fence.assignee, null, 'an empty assignee means any');
  assert.equal(cfg.fence.tester, 'user-qa');
  assert.equal(cfg.dir, '/tmp/ws/.achilles/__MOD__', 'state apart from other pipelines in the same checkout');
  assert.equal(cfg.role, 'qa');
  assert.equal(cfg.grants.transitions.length, 1);
  assert.deepEqual([cfg.secrets.trackerEmail, cfg.secrets.trackerToken], ['a@b', 't']);
  assert.equal(cfg.tracker.connector, 'atlassian', 'a Jira tracker defaults to the Atlassian connector');
});

test('the token can come from a file; the env file is read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-cfg-'));
  writeFileSync(join(dir, 'token'), 'from-file\n');
  writeFileSync(join(dir, 'env'), `__MOD_ENV___WORKSPACE=/tmp/w\n__MOD_ENV___TESTER=acc-x\nTRACKER_API_TOKEN_FILE=${join(dir, 'token')}\n`);
  const cfg = loadConfig({ __MOD_ENV___ENV: join(dir, 'env'), __MOD_ENV___CONFIG_DIR: fixtureDir });
  assert.equal(cfg.secrets.trackerToken, 'from-file');
  assert.equal(cfg.fence.tester, 'acc-x');
});

test('a settings file with an earlier version\'s names still loads; the new name wins when both are set', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-cfg-'));
  writeFileSync(join(dir, 'token'), 'old-token\n');
  writeFileSync(join(dir, 'env'), `__MOD_ENV___WORKSPACE=/tmp/w\n__MOD_ENV___TESTER=acc-x\nOLD_TRACKER_EMAIL=old@acme.example\nOLD_TRACKER_TOKEN_FILE=${join(dir, 'token')}\n`);
  const cfg = loadConfig({ __MOD_ENV___ENV: join(dir, 'env'), __MOD_ENV___CONFIG_DIR: fixtureDir });
  assert.deepEqual([cfg.secrets.trackerEmail, cfg.secrets.trackerToken], ['old@acme.example', 'old-token']);
  assert.deepEqual(cfg.legacyNames, ['OLD_TRACKER_EMAIL', 'OLD_TRACKER_TOKEN_FILE']);
  const both = migrateEnv({ OLD_TRACKER_EMAIL: 'old', TRACKER_EMAIL: 'new' }, pipeline.mod.legacyEnv);
  assert.equal(both.env.TRACKER_EMAIL, 'new');
  assert.deepEqual(migrateEnv({ A: '1' }, undefined), { env: { A: '1' }, used: [] });
});

test('the Tester is required only for fence.by tester-field; a fence needs its fields', () => {
  assert.throws(() => config({}, { __MOD_ENV___TESTER: '' }), /__MOD_ENV___TESTER is not set/);
  assert.equal(config({ fence: { by: 'team' } }, { __MOD_ENV___TESTER: '' }).fence.tester, null);
  assert.equal(config({ fence: { by: 'project' } }, { __MOD_ENV___TESTER: 'ignored' }).fence.tester, null);
  assert.throws(() => config({ tracker: { fields: { tester: null } } }), /tracker.fields.tester/);
  assert.throws(() => config({ fence: { by: 'team' }, tracker: { teamId: null } }), /teamId/);
  assert.throws(() => config({ fence: { by: 'nobody' } }), /fence.by must be/);
  assert.throws(() => config({}, { __MOD_ENV___WORKSPACE: '' }), /__MOD_ENV___WORKSPACE is not set/);
});

test('a minimal config loads with defaults, and the engine never meets a missing key', () => {
  const cfg = configFrom({ tracker: { kind: 'manual', project: 'ACM', types: { tested: ['Story'] } } }, undefined, { __MOD_ENV___WORKSPACE: '/tmp/ws' });
  assert.equal(cfg.fence.by, 'project');
  assert.equal(cfg.tracker.model, 'split');
  assert.equal(cfg.tracker.connector, null);
  assert.equal(cfg.signoff.minReceiptScore, 13);
  const story = { key: 'ACM-1', type: 'Story', isWork: false, status: 'Open', work: [] };
  assert.match(decide({ issue: story, state: { stages: [] }, cfg, role: 'qa' }).reason, /nothing to do/);
  assert.equal(gate({ kind: 'ticket-comment', text: 'ok', cfg }).ok, false, 'no writes configured');
  assert.match(gate({ kind: 'transition', transition: { type: 'Story', from: 'a', to: 'b' }, cfg }).problems.join(' '), /config\/grants.json/);
});

test('the fixture team is fictional', () => {
  assert.equal(pipeline.tracker.project, 'ACM');
  assert.equal(pipeline.tracker.site, 'acme.example');
});
