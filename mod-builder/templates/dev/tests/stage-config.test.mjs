// This team's own config/stage.json, plugin settings and onboarding facts: what the developer mod reads must hold
// together. Every assertion is derived from the files themselves, so the same test checks any team's build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const stage = read('config/stage.json');
const onboard = read('config/onboard.json');
const settings = read('.claude-plugin/plugin.json').userConfig ?? {};

test('the environments are unique, the default is one of them, and each says where it runs', () => {
  const ids = stage.envs.map((e) => e.id);
  assert.ok(ids.length > 0);
  assert.equal(new Set(ids).size, ids.length, 'env ids are unique');
  assert.ok(ids.includes(stage.defaultEnv), `defaultEnv ${stage.defaultEnv} is one of ${ids.join(', ')}`);
  for (const e of stage.envs) assert.ok(e.name && e.description && Array.isArray(e.notes), `${e.id} has a name, a description and notes`);
  assert.deepEqual(settings.env?.options, ids, 'the env setting offers exactly these');
});

test('the ticket key pattern and the reported-ticket search are usable', () => {
  const re = new RegExp(`\\b(${stage.tracker.keyPattern.replace(/^\^/, '').replace(/\$$/, '')})\\b`);
  assert.ok(re.test(`${stage.tracker.project ?? 'ABC'}-12`.toUpperCase()));
  const types = stage.tracker.reportedTypes;
  assert.equal(new Set(types).size, types.length, `no reported type twice: ${types.join(', ')}`);
  if (stage.tracker.followReported) {
    assert.equal(stage.tracker.kind, 'jira');
    assert.ok(stage.tracker.site && stage.tracker.project && types.length, 'following needs a site, a project and types');
    assert.ok(settings.trackerEmail && settings.trackerToken?.sensitive, 'the email and a secret token are settings');
  } else assert.equal(settings.trackerToken, undefined);
});

test('an environment that needs an account has the account settings, the password kept secret', () => {
  const need = stage.envs.filter((e) => e.needsAccount);
  if (!need.length) return assert.equal(settings.testPassword, undefined);
  assert.ok(settings.testEmail, 'a test email setting');
  assert.equal(settings.testPassword?.sensitive, true);
  for (const e of need) assert.ok(settings.testEmail.description.includes(e.name), `the email setting names ${e.name}`);
});

test('the brief rules, limits and workspace note are set', () => {
  assert.ok(stage.brief.rules.every((r) => r.id && r.title && r.text), 'every rule has an id, a title and a text');
  assert.equal(new Set(stage.brief.rules.map((r) => r.id)).size, stage.brief.rules.length, 'rule ids are unique');
  assert.ok(stage.comment.maxQuestions > 0 && stage.comment.maxWords > 0 && stage.comment.keepPolicy);
  assert.ok(stage.poll.minutes > 0);
  if (!stage.workspace.inRepo) {
    assert.ok(stage.workspace.note, 'a separate test project is named');
    assert.ok(stage.workspace.setup, 'the doctor can say how to get it');
  }
  if (stage.workspace.temporary) assert.match(stage.workspace.note, /^Temporary arrangement/);
});

test('onboarding checks every repository the developer needs, and can install this mod', () => {
  assert.match(onboard.minClaudeCode, /^\d+\.\d+\.\d+$/);
  for (const repo of stage.code.repos) assert.ok(onboard.access.includes(repo), `onboarding checks access to ${repo}`);
  if (onboard.marketplace.repo) assert.ok(onboard.access.includes(onboard.marketplace.repo), 'and to the marketplace it installs from');
  assert.match(onboard.marketplace.name, /^[a-z][a-z0-9-]*$/, 'the marketplace name it installs from is configured, not guessed');
  for (const r of onboard.replaces) assert.match(r.plugin, /^[\w.-]+@[\w.-]+$/, 'an earlier plugin is named by its id');
  const clone = onboard.testProject.clone;
  if (clone) {
    assert.ok(onboard.access.includes(clone.repo), 'and to the repository it clones');
    assert.ok(stage.workspace.setup.includes(clone.repo), 'the doctor names the clone');
  }
  for (const id of Object.keys(onboard.accounts ?? {})) assert.ok(stage.envs.some((e) => e.id === id && e.needsAccount), `${id} needs an account`);
});
