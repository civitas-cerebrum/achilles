// The commit simulation of the test-baseline commit gate (claude-code/lib/commit-sim.mjs), on throwaway git
// repositories with the real lint: what an Achilles agent's `git commit` would record is built in a
// temporary index (the line's own staging commands, then -a or the commit's pathspecs), linted as the
// pre-commit check lints it, and reported. The real index is never changed and the temporary one is removed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO, tempRoot, writeProject } from './spec-lint-helpers.mjs';

const SIM = path.join(REPO, 'claude-code', 'lib', 'commit-sim.mjs');
const LINT = path.join(REPO, 'cli', 'spec-lint.mjs');
const SANDBOX = tempRoot();
const GLOBAL = path.join(SANDBOX, 'gitconfig');
writeFileSync(GLOBAL, '');
process.on('exit', () => rmSync(SANDBOX, { recursive: true, force: true }));
const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: GLOBAL, HOME: SANDBOX };
const env = () => { const e = { ...process.env, ...GIT_ENV }; delete e.CLAUDE_PROJECT_DIR; delete e.GIT_INDEX_FILE; delete e.GIT_DIR; return e; };
const git = (root, ...a) => { const r = spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', env: env() }); assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`); return r.stdout; };
const write = (root, rel, text) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); };

/** Runs the simulation for a commit made in `cwd` and returns its report. */
function sim(cwd, { steps = [], commit = {}, root = cwd, git: gitOpts = [] } = {}) {
  const input = { cwd, git: gitOpts, steps, commit: { all: false, include: false, paths: [], cwd, ...commit }, root, lint: LINT, budgetMs: 5000, timeoutMs: 900000 };
  const r = spawnSync(process.execPath, [SIM], { input: JSON.stringify(input), encoding: 'utf8', env: env() });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const LEGACY = [
  "import { test } from './fixtures/base';",
  '',
  "test('TCAB-0001 · first', { annotation: [{ type: 'step', description: 'Open the page' }, { type: 'expected', description: 'The page shows its heading' }] }, async ({ page, steps }) => {",
  "  await page.goto('/one');",
  "  await steps.verifyPresence('heading', 'HomePage');",
  '});',
  '',
].join('\n');
const CLEAN_TEST = "\ntest('TCAB-0003 · third', { annotation: [{ type: 'step', description: 'Open the page' }, { type: 'expected', description: 'The page shows its heading' }] }, async ({ steps }) => {\n  await steps.navigateTo('/three');\n  await steps.verifyPresence('heading', 'HomePage');\n});\n";
const BAD_TEST = "\ntest('TCAB-0004 · fourth', { annotation: [{ type: 'step', description: 'Open the page' }, { type: 'expected', description: 'The page shows its heading' }] }, async ({ page, steps }) => {\n  await page.goto('/four');\n  await steps.verifyPresence('heading', 'HomePage');\n});\n";
const HEAD = "import { test } from './fixtures/base';\n";
const BASE = "import { test as base } from '@playwright/test';\nexport const test = base;\n";

function repo(files = {}) {
  const root = tempRoot();
  writeProject(root, { '.gitignore': 'node_modules/\n', 'tests/e2e/fixtures/base.ts': BASE, 'tests/e2e/a.spec.ts': LEGACY, ...files });
  mkdirSync(path.join(root, 'node_modules', '@civitas-cerebrum'), { recursive: true });
  symlinkSync(REPO, path.join(root, 'node_modules', '@civitas-cerebrum', 'achilles'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}
const leftovers = (root) => readdirSync(path.join(root, '.git')).filter((f) => f.startsWith('achilles-gate-'));
const rules = (r) => r.findings.map((f) => f.rule);

test('a staged clean test passes; a staged test with a raw call is reported with its rule, file and line', () => {
  const root = repo();
  write(root, 'tests/e2e/b.spec.ts', `${HEAD}${CLEAN_TEST}`);
  git(root, 'add', 'tests/e2e/b.spec.ts');
  const clean = sim(root);
  assert.equal(clean.ran, true);
  assert.deepEqual(clean.findings, []);
  assert.deepEqual(clean.staged.map((f) => [f.rel, f.kind]), [['tests/e2e/b.spec.ts', 'spec']]);
  assert.match(clean.staged[0].blob, /^[0-9a-f]{40}$/);
  assert.equal(clean.staged[0].abs, path.join(root, 'tests/e2e/b.spec.ts'));

  write(root, 'tests/e2e/b.spec.ts', `${HEAD}${BAD_TEST}`);
  git(root, 'add', 'tests/e2e/b.spec.ts');
  const bad = sim(root);
  assert.equal(bad.ran, true);
  assert.ok(rules(bad).includes('TB-A2'), JSON.stringify(bad.findings));
  const f = bad.findings.find((x) => x.rule === 'TB-A2');
  assert.equal(f.file, 'tests/e2e/b.spec.ts');
  assert.equal(f.line, 4);
  assert.ok(f.do && f.why);
  assert.deepEqual(leftovers(root), []);
});

test('only the touched test is charged: a clean test added to a file with a legacy finding passes', () => {
  const root = repo();
  write(root, 'tests/e2e/a.spec.ts', `${LEGACY}${CLEAN_TEST}`);
  git(root, 'add', '-A');
  const r = sim(root);
  assert.equal(r.ran, true);
  assert.deepEqual(r.findings, []);
});

test('the content the commit would record is linted, not the index as it stands: -a, pathspecs and the line\'s own staging', () => {
  const root = repo();
  // the index holds a clean version, the working tree a violating one
  write(root, 'tests/e2e/b.spec.ts', `${HEAD}${CLEAN_TEST}`);
  git(root, 'add', 'tests/e2e/b.spec.ts');
  git(root, 'commit', '-q', '-m', 'b');
  write(root, 'tests/e2e/b.spec.ts', `${HEAD}${CLEAN_TEST}${BAD_TEST}`);
  assert.deepEqual(sim(root).findings, [], 'nothing staged: nothing to charge');
  assert.ok(rules(sim(root, { commit: { all: true } })).includes('TB-A2'), 'commit -a');
  assert.ok(rules(sim(root, { commit: { paths: ['tests/e2e/b.spec.ts'] } })).includes('TB-A2'), 'commit <path>');
  assert.ok(rules(sim(root, { steps: [{ cwd: root, args: ['add', 'tests/e2e/b.spec.ts'] }] })).includes('TB-A2'), 'git add on the same line');
  assert.ok(rules(sim(path.join(root, 'tests'), { root, commit: { paths: ['e2e/b.spec.ts'], cwd: path.join(root, 'tests') } })).includes('TB-A2'), 'a pathspec relative to a subdirectory');
  // a path-limited commit records only its paths: another staged file is not part of it
  write(root, 'tests/e2e/c.spec.ts', `${HEAD}${BAD_TEST.replace('0004', '0005')}`);
  git(root, 'add', 'tests/e2e/c.spec.ts');
  write(root, 'README.md', 'x\n');
  const only = sim(root, { steps: [{ cwd: root, args: ['add', 'README.md'] }], commit: { paths: ['README.md'] } });
  assert.deepEqual(only.findings, []);
  const include = sim(root, { commit: { paths: ['README.md'], include: true } });
  assert.ok(rules(include).includes('TB-A2'), 'commit -i keeps what is staged');
  // the real index is as it was, and no temporary index is left behind
  assert.equal(git(root, 'diff', '--cached', '--name-only').trim(), 'tests/e2e/c.spec.ts');
  assert.deepEqual(leftovers(root), []);
});

test('a directory that is no git repository, and a lint that cannot run, are reported as not run', () => {
  const dir = tempRoot();
  const none = sim(dir);
  assert.equal(none.ran, false);
  assert.equal(none.reason, 'not-a-repository');

  // no framework pin and no installed framework: the lint has no Steps surface
  const root = tempRoot();
  writeProject(root, { 'package.json': JSON.stringify({ name: 'p', private: true }), 'tests/e2e/a.spec.ts': LEGACY });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  write(root, 'tests/e2e/a.spec.ts', `${LEGACY}${BAD_TEST}`);
  git(root, 'add', '-A');
  const r = sim(root);
  assert.equal(r.ran, false);
  assert.notEqual(r.reason, 'not-a-repository');
  assert.ok(r.reason.length > 0);
  assert.equal(r.pinChanged, undefined, 'the pin is as HEAD holds it: nothing to restore');

  // a lint that stops running because the working tree dropped the framework pin names the file
  const pinned = repo();
  write(pinned, 'tests/e2e/b.spec.ts', `${HEAD}${BAD_TEST}`);
  git(pinned, 'add', 'tests/e2e/b.spec.ts');
  rmSync(path.join(pinned, 'node_modules'), { recursive: true, force: true });
  write(pinned, 'package.json', JSON.stringify({ name: 'p', private: true }));
  const forced = sim(pinned);
  if (forced.ran) assert.ok(rules(forced).includes('TB-A2'), 'the lint still ran: the finding is reported');
  else assert.deepEqual(forced.pinChanged, ['package.json']);
  assert.deepEqual(leftovers(root), []);
});

test('a merge commit is charged only for content that differs from the merged branch', () => {
  const root = repo();
  git(root, 'checkout', '-q', '-b', 'other');
  write(root, 'tests/e2e/b.spec.ts', `${HEAD}${BAD_TEST}`);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'other');
  git(root, 'checkout', '-q', 'main');
  write(root, 'README.md', 'x\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'main');
  git(root, 'merge', '--no-commit', '--no-ff', '-q', 'other');
  const merged = sim(root);
  assert.equal(merged.ran, true);
  assert.equal(merged.merge, true);
  assert.deepEqual(merged.findings, [], 'the merged branch\'s own content is not this commit\'s');
  // content edited during the merge is this commit's
  write(root, 'tests/e2e/b.spec.ts', `${HEAD}${BAD_TEST}${BAD_TEST.replace('0004', '0006').replace('/four', '/six')}`);
  git(root, 'add', '-A');
  assert.ok(rules(sim(root)).includes('TB-A2'));
});

test('a weakened rule input and a changed hook file are named', () => {
  const root = repo({ 'playwright.config.ts': "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests/e2e' });\n", '.githooks/pre-commit': '#!/bin/sh\nexit 0\n' });
  write(root, 'playwright.config.ts', "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests/e2e', testIgnore: ['**/a.spec.ts'] });\n");
  write(root, '.githooks/pre-commit', '#!/bin/sh\nexit 0\n# edited\n');
  git(root, 'add', '-A');
  const r = sim(root);
  assert.equal(r.ran, true);
  assert.ok(r.inputs.length >= 1, JSON.stringify(r));
  assert.match(r.inputs.join('\n'), /playwright\.config\.ts|testIgnore|selection/);
  assert.deepEqual(r.hooks, ['.githooks/pre-commit']);
});

test('a baseline raised by hand is a baseline problem', () => {
  const root = repo();
  const init = spawnSync(process.execPath, [LINT, '--init-baseline'], { cwd: root, encoding: 'utf8', env: { ...env(), CLAUDE_PROJECT_DIR: root } });
  assert.equal(init.status, 0, init.stderr);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'chore(test): compliance baseline', '--no-verify');
  assert.ok(existsSync(path.join(root, 'tests/compliance-baseline.json')));
  // an untouched test gains a finding through a second raw call: the ratchet holds it
  write(root, 'tests/e2e/a.spec.ts', LEGACY.replace("  await page.goto('/one');", "  await page.goto('/one');\n  await page.reload();"));
  git(root, 'add', '-A');
  const touched = sim(root);
  assert.equal(touched.ran, true);
  assert.ok(touched.findings.length > 0, 'the edited test is touched and charged');
  // deleting the baseline is a baseline problem
  git(root, 'reset', '-q', '--hard');
  git(root, 'rm', '-q', 'tests/compliance-baseline.json');
  const gone = sim(root);
  assert.ok(gone.baseline.length > 0, JSON.stringify(gone));
});

test('validate.mjs --emit hands the compliance block of a return to a caller that cannot parse YAML', () => {
  const VALIDATE = path.join(REPO, 'claude-code', 'lib', 'validate.mjs');
  const fixture = (name) => path.join(REPO, 'schemas', 'subagent-returns', 'fixtures', name);
  const emit = (file) => JSON.parse(spawnSync(process.execPath, [VALIDATE, 'subagent-returns/compliance-review', '--emit', 'compliance'], { input: readFileSync(file, 'utf8'), encoding: 'utf8' }).stdout);
  const ok = emit(fixture('compliance-review-valid.yaml'));
  assert.equal(ok.ok, true);
  assert.equal(ok.has, true);
  assert.deepEqual(ok.compliance.files.map((f) => [f.path, f.verdict]), [['tests/e2e/checkout.spec.ts', 'fail'], ['tests/e2e/flows/cart.ts', 'pass']]);
  // a pass that skips the minimum set of judged rules does not validate, so nothing is handed over
  const thin = emit(fixture('compliance-review-invalid.yaml'));
  assert.equal(thin.ok, false);
  assert.equal(thin.has, true);
  assert.equal(thin.compliance, undefined);
  // a return with no compliance block is not a compliance return
  const other = emit(fixture('reviewer-inloop-valid.yaml'));
  assert.equal(other.has, false);
  // without --emit the verdict is what it always was
  const plain = JSON.parse(spawnSync(process.execPath, [VALIDATE, 'subagent-returns/reviewer-inloop'], { input: readFileSync(fixture('reviewer-inloop-valid.yaml'), 'utf8'), encoding: 'utf8' }).stdout);
  assert.deepEqual(plain, { ok: true });
});

test('a hook file in the active hooks directory that differs from HEAD is named even when it is not staged', () => {
  const root = repo({ '.githooks/pre-commit': '#!/bin/sh\nexit 0\n' });
  git(root, 'config', 'core.hooksPath', '.githooks');
  assert.deepEqual(sim(root).hooks, []);
  // an unstaged edit that would stage another file from inside the commit
  write(root, '.githooks/pre-commit', '#!/bin/sh\ngit add tests/e2e/bad.spec.ts\n');
  write(root, 'README.md', 'x\n');
  git(root, 'add', 'README.md');
  const r = sim(root);
  assert.equal(r.ran, true);
  assert.deepEqual(r.hooks, ['.githooks/pre-commit']);
  // and with nothing staged at all
  git(root, 'reset', '-q');
  assert.deepEqual(sim(root).hooks, ['.githooks/pre-commit']);
  // a new, untracked hook beside it counts too
  git(root, 'checkout', '-q', '--', '.githooks/pre-commit');
  write(root, '.githooks/post-commit', '#!/bin/sh\nexit 0\n');
  assert.deepEqual(sim(root).hooks, ['.githooks/post-commit']);
});
