// The retired baseline (achilles-spec-lint --retire-baseline and the strict checks after it), on throwaway git
// repositories. The pre-commit cases commit through git itself, so the installed hook is what runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeAjv } from '../../scripts/lib/ajv.mjs';
import { REPO, tempRoot, writeProject } from './spec-lint-helpers.mjs';
import { CURRENT_RULESET } from '../../cli/lib/spec-lint/rulesets.mjs';

const BIN = path.join(REPO, 'cli', 'spec-lint.mjs');
const BASELINE = 'tests/compliance-baseline.json';
const STRICT = 'tests/compliance-strict.json';
const validateStrict = makeAjv().compile(JSON.parse(readFileSync(path.join(REPO, 'schemas', 'compliance-strict.schema.json'), 'utf8')));
const SANDBOX = tempRoot();
const GLOBAL = path.join(SANDBOX, 'gitconfig');
writeFileSync(GLOBAL, '');
process.on('exit', () => rmSync(SANDBOX, { recursive: true, force: true }));
const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: GLOBAL, HOME: SANDBOX, CIVITAS_TEST_ID_PATTERN: '' };
const env = () => { const e = { ...process.env, ...GIT_ENV }; delete e.CLAUDE_PROJECT_DIR; delete e.GIT_INDEX_FILE; delete e.GIT_DIR; return e; };
const gitRaw = (root, ...a) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', env: env() });
const git = (root, ...a) => { const r = gitRaw(root, ...a); assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`); return r.stdout; };
const run = (root, args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', env: { ...env(), CLAUDE_PROJECT_DIR: root } });
const read = (root, rel) => readFileSync(path.join(root, rel), 'utf8');
const write = (root, rel, text) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); };
const commit = (root, msg, ...extra) => { const r = gitRaw(root, 'commit', '-q', '-m', msg, ...extra); return { status: r.status, out: `${r.stdout}${r.stderr}` }; };
const done = (root) => rmSync(root, { recursive: true, force: true });

const test1 = (n, body) => `test('TCAB-000${n} · case ${n}', { annotation: [{ type: 'step', description: 'Open the page' }, { type: 'expected', description: 'The page shows its heading' }] }, async ({ steps }) => {\n${body}\n});\n`;
const CLEAN = (n) => test1(n, `  await steps.navigateTo('/${n}');\n  await steps.verifyPresence('heading', 'HomePage');`);
const RAW = (n) => test1(n, `  await steps.navigateTo('/${n}');\n  await steps.click('heading', 'HomePage');\n  await new Promise((r) => setTimeout(r, 500));`);
const HEAD_LINE = "import { test } from './fixtures/base';\n\n";
const BASE = "import { test as base } from '@playwright/test';\nexport const test = base;\n";

/** A repository whose second spec has one legacy finding, the baseline recorded and committed as the init says. */
function optedIn() {
  const root = tempRoot();
  writeProject(root, { '.gitignore': 'node_modules/\n', 'tests/e2e/fixtures/base.ts': BASE, 'tests/e2e/a.spec.ts': HEAD_LINE + CLEAN(1), 'tests/e2e/b.spec.ts': HEAD_LINE + RAW(2) });
  mkdirSync(path.join(root, 'node_modules', '@civitas-cerebrum'), { recursive: true });
  symlinkSync(REPO, path.join(root, 'node_modules', '@civitas-cerebrum', 'achilles'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  const r = run(root, ['--init-baseline']);
  assert.equal(r.status, 0, r.stderr);
  git(root, 'add', BASELINE, '.githooks/');
  const c = commit(root, 'chore(test): compliance baseline');
  assert.equal(c.status, 0, c.out);
  assert.ok(JSON.parse(read(root, BASELINE)).totals['TB-F5'] >= 1, 'the legacy spec is counted');
  return root;
}

/** Fixes the legacy spec and lowers the baseline, each in its own commit: the suite is at zero. */
function atZero(root) {
  write(root, 'tests/e2e/b.spec.ts', HEAD_LINE + CLEAN(2));
  git(root, 'add', 'tests/e2e/b.spec.ts');
  assert.equal(commit(root, 'refactor: b to the baseline').status, 0);
  assert.equal(run(root, ['--update-baseline']).status, 0);
  git(root, 'add', BASELINE);
  assert.equal(commit(root, 'chore(test): lower compliance baseline').status, 0);
}

function retired() {
  const root = optedIn();
  atZero(root);
  const r = run(root, ['--retire-baseline']);
  assert.equal(r.status, 0, r.stderr);
  git(root, 'add', BASELINE, STRICT);
  const c = commit(root, 'chore(test): retire compliance baseline at zero');
  assert.equal(c.status, 0, c.out);
  return root;
}

test('--retire-baseline is refused while the suite has a blocking finding, and names the files', () => {
  const root = optedIn();
  try {
    const r = run(root, ['--retire-baseline', '--json']);
    assert.equal(r.status, 1);
    const rep = JSON.parse(r.stdout);
    assert.equal(rep.retired, false);
    assert.ok(rep.blocking >= 1);
    assert.match(rep.files.join(' '), /tests\/e2e\/b\.spec\.ts/);
    assert.match(r.stderr, /retired at zero only/);
    assert.ok(existsSync(path.join(root, BASELINE)));
    assert.ok(!existsSync(path.join(root, STRICT)));
  } finally { done(root); }
});

test('--retire-baseline at zero removes the baseline, records the strict file with the id pattern and hook, and the commit passes the hook', () => {
  const root = optedIn();
  try {
    atZero(root);
    const b = JSON.parse(read(root, BASELINE));
    const head = git(root, 'rev-parse', 'HEAD').trim();
    const r = run(root, ['--retire-baseline']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /chore\(test\): retire compliance baseline at zero/);
    assert.ok(!existsSync(path.join(root, BASELINE)));
    const rec = JSON.parse(read(root, STRICT));
    assert.ok(validateStrict(rec), JSON.stringify(validateStrict.errors));
    assert.deepEqual(rec, { version: 1, strict: true, ruleset: CURRENT_RULESET, engine: rec.engine, retiredFrom: head, idPattern: b.idPattern, hook: b.hook });
    // the change is the two files alone; CI passes it for the owner's review, and the hook lets it through
    git(root, 'checkout', '-q', '-b', 'retire');
    const ci = run(root, ['--ci', '--base', 'main']);
    assert.equal(ci.status, 0, ci.stderr);
    assert.match(ci.stderr, /protected input changed: needs the owner's review/);
    assert.match(ci.stdout, /the change retires the baseline/);
    git(root, 'add', BASELINE, STRICT);
    const c = commit(root, 'chore(test): retire compliance baseline at zero');
    assert.equal(c.status, 0, c.out);
    // once retired: nothing to lower, nothing to record again, nothing to retire twice
    assert.equal(run(root, ['--update-baseline']).status, 2);
    assert.match(run(root, ['--init-baseline']).stderr, /the baseline was retired/);
    assert.match(run(root, ['--retire-baseline']).stderr, /exists already/);
  } finally { done(root); }
});

test('strict: a new blocking finding is refused in a touched test, and also where the change did not touch it', () => {
  const root = retired();
  try {
    // a touched test with a finding
    write(root, 'tests/e2e/c.spec.ts', HEAD_LINE + RAW(3));
    git(root, 'add', 'tests/e2e/c.spec.ts');
    let c = commit(root, 'add a raw test');
    assert.notEqual(c.status, 0);
    assert.match(c.out, /TB-F5/);
    // a finding that got in past the hook is charged to every later commit until it is fixed
    assert.equal(commit(root, 'bypass', '--no-verify').status, 0);
    write(root, 'README.md', 'notes\n');
    git(root, 'add', 'README.md');
    c = commit(root, 'an unrelated change');
    assert.notEqual(c.status, 0);
    assert.match(c.out, /\[ratchet\] tests\/e2e\/c\.spec\.ts test TCAB-0003 TB-F5: 1, and the baseline is retired at HEAD: no blocking finding is allowed/);
    assert.match(c.out, /strict \(the baseline is retired at HEAD\)/);
    // CI on a branch that adds one fails in the same words
    git(root, 'reset', '-q', '--hard', 'HEAD~1');
    git(root, 'checkout', '-q', '-b', 'feature', 'main');
    write(root, 'tests/e2e/d.spec.ts', HEAD_LINE + RAW(4));
    const ci = run(root, ['--ci', '--base', 'main', '--json']);
    assert.equal(ci.status, 1);
    const rep = JSON.parse(ci.stdout);
    assert.equal(rep.baseline.strict, true);
    assert.ok(rep.lint.findings.some((f) => f.file === 'tests/e2e/d.spec.ts' && f.severity === 'blocking'));
  } finally { done(root); }
});

test('strict: removing or editing the record, or recording a baseline again, is refused', () => {
  const root = retired();
  try {
    const rec = read(root, STRICT);
    git(root, 'rm', '-q', STRICT);
    let c = commit(root, 'go back');
    assert.notEqual(c.status, 0);
    assert.match(c.out, /removes the record of the retired baseline/);
    git(root, 'reset', '-q', '--hard', 'HEAD');
    write(root, STRICT, rec.replace(/"idPattern": "[^"]*"/, '"idPattern": "^X-\\\\d+"'));
    git(root, 'add', STRICT);
    c = commit(root, 'loosen');
    assert.notEqual(c.status, 0);
    assert.match(c.out, /record of the retired baseline was changed/);
    git(root, 'reset', '-q', '--hard', 'HEAD');
    write(root, BASELINE, git(root, 'show', `HEAD~1:${BASELINE}`));
    git(root, 'add', BASELINE);
    c = commit(root, 'baseline again');
    assert.notEqual(c.status, 0);
    assert.match(c.out, /records a baseline, but the baseline was retired/);
  } finally { done(root); }
});

test('a retirement written by hand is checked: findings left, mixed with test code, another id pattern, no baseline before', () => {
  const root = optedIn();
  try {
    const b = JSON.parse(read(root, BASELINE));
    const head = git(root, 'rev-parse', 'HEAD').trim();
    const rec = (over = {}) => `${JSON.stringify({ version: 1, strict: true, ruleset: CURRENT_RULESET, engine: '0.0.0', retiredFrom: head, idPattern: b.idPattern, hook: b.hook, ...over }, null, 2)}\n`;
    git(root, 'checkout', '-q', '-b', 'early');
    write(root, STRICT, rec());
    rmSync(path.join(root, BASELINE));
    const kinds = () => { const r = run(root, ['--ci', '--base', 'main', '--json']); return { status: r.status, kinds: JSON.parse(r.stdout).baseline.problems.map((p) => p.kind).sort() }; };
    assert.deepEqual(kinds(), { status: 1, kinds: ['retire-not-zero'] });
    write(root, 'tests/e2e/b.spec.ts', HEAD_LINE + CLEAN(2));
    assert.deepEqual(kinds(), { status: 1, kinds: ['retire-mixed'] });
    git(root, 'add', 'tests/e2e/b.spec.ts');
    assert.equal(commit(root, 'fix b', '--no-verify').status, 0);
    // a record that names another id pattern than the baseline's
    write(root, STRICT, rec({ idPattern: '^Q-\\d+' }));
    assert.ok(kinds().kinds.includes('retire-record'));
    write(root, STRICT, rec());
    assert.equal(run(root, ['--ci', '--base', 'main']).status, 1, 'the fix of b and the retirement in one change are mixed');
  } finally { done(root); }
  // a strict record where no baseline was ever recorded
  const bare = tempRoot();
  try {
    writeProject(bare, { '.gitignore': 'node_modules/\n', 'tests/e2e/fixtures/base.ts': BASE, 'tests/e2e/a.spec.ts': HEAD_LINE + CLEAN(1) });
    git(bare, 'init', '-q', '-b', 'main');
    git(bare, 'add', '-A');
    git(bare, 'commit', '-q', '-m', 'base');
    git(bare, 'checkout', '-q', '-b', 'x');
    write(bare, STRICT, `${JSON.stringify({ version: 1, strict: true, ruleset: CURRENT_RULESET, engine: '0.0.0', retiredFrom: git(bare, 'rev-parse', 'HEAD').trim(), idPattern: 'house-default' })}\n`);
    const r = run(bare, ['--ci', '--base', 'main', '--json']);
    assert.equal(r.status, 1);
    assert.deepEqual(JSON.parse(r.stdout).baseline.problems.map((p) => p.kind), ['strict-unearned']);
  } finally { done(bare); }
});

test('strict: the id pattern the baseline pinned stays pinned, so a test without an id still blocks', () => {
  const root = retired();
  try {
    write(root, 'tests/e2e/e.spec.ts', `${HEAD_LINE}test('no id here', { annotation: [{ type: 'step', description: 'Open the page' }, { type: 'expected', description: 'The page shows its heading' }] }, async ({ steps }) => {\n  await steps.navigateTo('/e');\n  await steps.verifyPresence('heading', 'HomePage');\n});\n`);
    const r = run(root, ['--json', '--quiet', 'tests/e2e/e.spec.ts']);
    const i1 = JSON.parse(r.stdout).findings.find((f) => f.rule === 'TB-I1');
    assert.ok(i1, 'TB-I1 is reported');
    assert.equal(i1.severity, 'blocking');
    assert.match(i1.message, /compliance-strict\.json/);
  } finally { done(root); }
});
