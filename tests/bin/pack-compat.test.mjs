// The commands live in cli/; the published tarball still carries bin/spec-lint.mjs, a forwarder, because a
// pre-commit hook installed by 0.2.1 or earlier runs the lint by that path and lets every commit through
// when it does not find it. These cases cover the forwarder (scripts/pack-compat.mjs), the hook script's own
// lookup (cli/ first, bin/ for an older install), and an old-style hook being rewritten by --install-hook.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO, tempRoot, writeProject } from './spec-lint-helpers.mjs';
import { FORWARDER_TEXT } from '../../scripts/pack-compat.mjs';
import { hookScript } from '../../cli/lib/spec-lint/hooks.mjs';

const SANDBOX = tempRoot();
const GLOBAL = path.join(SANDBOX, 'gitconfig');
writeFileSync(GLOBAL, '');
process.on('exit', () => rmSync(SANDBOX, { recursive: true, force: true }));
const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: GLOBAL, HOME: SANDBOX };
const env = () => { const e = { ...process.env, ...GIT_ENV }; delete e.CLAUDE_PROJECT_DIR; delete e.GIT_INDEX_FILE; delete e.GIT_DIR; return e; };
const gitRaw = (root, ...a) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', env: env() });
const git = (root, ...a) => { const r = gitRaw(root, ...a); assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`); return r.stdout; };

const BASE = "import { test as base } from '@playwright/test';\nexport const test = base;\n";
const HEAD = "import { test } from './fixtures/base';\n";
const CLEAN = `${HEAD}\ntest('TCAB-0001 · first', async ({ steps }) => {\n  await steps.navigateTo('/one');\n  await steps.verifyPresence('heading', 'HomePage');\n});\n`;
const BAD = "\ntest('TCAB-0002 · second', async ({ page, steps }) => {\n  await page.goto('/two');\n  await steps.verifyPresence('heading', 'HomePage');\n});\n";

/** A copy of this package as an install would hold it: cli/ and, when asked, the forwarder under bin/. */
function packageCopy({ forwarder }) {
  const dir = tempRoot();
  for (const d of ['cli', 'schemas', 'claude-code']) cpSync(path.join(REPO, d), path.join(dir, d), { recursive: true });
  cpSync(path.join(REPO, 'package.json'), path.join(dir, 'package.json'));
  symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  if (forwarder) { mkdirSync(path.join(dir, 'bin')); writeFileSync(path.join(dir, 'bin', 'spec-lint.mjs'), FORWARDER_TEXT); }
  return dir;
}

function repo(pkgDir) {
  const root = tempRoot();
  writeProject(root, { '.gitignore': 'node_modules/\n', 'tests/e2e/fixtures/base.ts': BASE, 'tests/e2e/a.spec.ts': CLEAN });
  mkdirSync(path.join(root, 'node_modules', '@civitas-cerebrum'), { recursive: true });
  symlinkSync(pkgDir, path.join(root, 'node_modules', '@civitas-cerebrum', 'achilles'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}

/** The hook as 0.2.1 wrote it: the same script, looking only under bin/. */
const oldHook = () => hookScript('').replace(/  # cli\/ since[^\n]*\n  for f in [^\n]*\n    if \[ -f "\$f" \]; then lint="\$f"; break; fi\n  done\n  \[ -n "\$lint" \] && break\n/, '  if [ -f "$d/node_modules/@civitas-cerebrum/achilles/bin/spec-lint.mjs" ]; then lint="$d/node_modules/@civitas-cerebrum/achilles/bin/spec-lint.mjs"; break; fi\n');

function installOldHook(root) {
  const text = oldHook();
  assert.ok(!text.includes('/cli/spec-lint.mjs'), 'the old hook knows only bin/');
  mkdirSync(path.join(root, '.githooks'), { recursive: true });
  writeFileSync(path.join(root, '.githooks', 'pre-commit'), text, { mode: 0o755 });
  git(root, 'config', 'core.hooksPath', '.githooks');
}
const commitBad = (root) => {
  writeFileSync(path.join(root, 'tests/e2e/a.spec.ts'), `${CLEAN}${BAD}`);
  git(root, 'add', '-A');
  const r = gitRaw(root, 'commit', '-q', '-m', 'test: second');
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

test('the forwarder runs the lint in cli/ with the same arguments and exit code', () => {
  const pkg = packageCopy({ forwarder: true });
  const root = repo(pkg);
  const run = (args) => spawnSync(process.execPath, [path.join(pkg, 'bin', 'spec-lint.mjs'), ...args], { cwd: root, encoding: 'utf8', env: { ...env(), CLAUDE_PROJECT_DIR: root } });
  assert.equal(run(['--no-such-option']).status, 2);
  const clean = run(['--quiet']);
  assert.equal(clean.status, 0, clean.stderr);
  writeFileSync(path.join(root, 'tests/e2e/a.spec.ts'), `${CLEAN}${BAD}`);
  const bad = run([]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /\[TB-A2\] tests\/e2e\/a\.spec\.ts/);
});

test('a hook installed by 0.2.1 still checks commits after the upgrade, through the forwarder', () => {
  const root = repo(packageCopy({ forwarder: true }));
  installOldHook(root);
  const r = commitBad(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /TB-A2/);
});

test('without the forwarder the same old hook lets the commit through with its warning: what the tarball must never be', () => {
  const root = repo(packageCopy({ forwarder: false }));
  installOldHook(root);
  const r = commitBad(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /did not run/);
});

test('the hook this version writes finds the lint in cli/, and --install-hook rewrites an old-style hook in place', () => {
  const pkg = packageCopy({ forwarder: false });
  const root = repo(pkg);
  installOldHook(root);
  const install = spawnSync(process.execPath, [path.join(pkg, 'cli', 'spec-lint.mjs'), '--install-hook'], { cwd: root, encoding: 'utf8', env: { ...env(), CLAUDE_PROJECT_DIR: root } });
  assert.equal(install.status, 0, install.stderr + install.stdout);
  const now = readFileSync(path.join(root, '.githooks', 'pre-commit'), 'utf8');
  assert.equal(now, hookScript(''));
  assert.ok(now.indexOf('/cli/spec-lint.mjs') > 0 && now.indexOf('/cli/spec-lint.mjs') < now.indexOf('/bin/spec-lint.mjs'), 'cli/ first, bin/ for an older install');
  const r = commitBad(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /TB-A2/);
});

test('the repository keeps no bin/ folder, and the package lists both folders', () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('cli') && pkg.files.includes('bin'));
  for (const target of Object.values(pkg.bin)) assert.ok(target.startsWith('cli/') && existsSync(path.join(REPO, target)), target);
  assert.match(readFileSync(path.join(REPO, '.gitignore'), 'utf8'), /^\/bin\/$/m);
  assert.match(pkg.scripts.prepack, /pack-compat\.mjs write$/);
  assert.match(pkg.scripts.postpack, /pack-compat\.mjs clean/);
});

test('the pack script and the mini-suite builder run when they are reached through a symbolic link', () => {
  const link = path.join(tempRoot(), 'repo');
  symlinkSync(REPO, link);
  const usage = spawnSync(process.execPath, [path.join(link, 'scripts', 'pack-compat.mjs'), 'no-such-mode'], { encoding: 'utf8' });
  assert.equal(usage.status, 2, 'a silent exit 0 would mean the script did nothing');
  const out = tempRoot();
  const built = spawnSync(process.execPath, [path.join(link, 'tests', 'bin', 'mini-suite.build.mjs'), out], { encoding: 'utf8', env: env() });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(existsSync(path.join(out, 'tests', 'e2e', 'tasks-add.spec.ts')));
});
