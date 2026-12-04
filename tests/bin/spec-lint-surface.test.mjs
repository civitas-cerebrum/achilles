// The Steps surface chain of achilles-spec-lint (worktree node_modules, then the main checkout, then the
// shipped snapshot for the pinned version), the declaration reader and the version helper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveSurface, classMembers, SurfaceError, shippedVersions, SURFACES_DIR } from '../../cli/lib/spec-lint/surface.mjs';
import { checkShippedTables, EQUIVALENTS_FILE } from '../../cli/lib/spec-lint/equivalents.mjs';
import { parserFor, parseDts } from '../../cli/lib/spec-lint/ast.mjs';
import * as semver from '../../cli/lib/spec-lint/semver.mjs';
import { lintProject } from '../../cli/lib/spec-lint/engine.mjs';
import { REPO, tempRoot, writeProject } from './spec-lint-helpers.mjs';

const parser = parserFor(REPO);
const DTS = `
import { Base } from './Base';
export declare class Steps extends Base {
  private page;
  protected repo: unknown;
  readonly platform: string;
  get driverName(): string;
  constructor(repo: unknown);
  click(elementName: string, pageName: string): Promise<void>;
  static create(): Steps;
}`;
const BASE = 'export declare class Base { navigateTo(url: string): Promise<void>; private secret; }';

function fakePackage(root, version, { dts = DTS } = {}) {
  const dir = 'node_modules/@civitas-cerebrum/element-interactions';
  writeProject(root, {
    [`${dir}/package.json`]: JSON.stringify({ name: '@civitas-cerebrum/element-interactions', version }),
    [`${dir}/dist/steps/CommonSteps.d.ts`]: dts,
    [`${dir}/dist/steps/Base.d.ts`]: BASE,
  });
}

test('classMembers reads public methods, properties, private names', () => {
  const m = classMembers(parseDts(parser, DTS), 'Steps');
  assert.deepEqual(m.methods, ['click']);
  assert.deepEqual(m.properties, ['driverName', 'platform']);
  assert.deepEqual(m.privates, ['page', 'repo']);
  assert.equal(m.superClass, 'Base');
});

test('worktree node_modules wins, follows extends, and notes a release newer than the shipped table', () => {
  const root = tempRoot();
  try {
    writeProject(root, {}, { pin: '>=0.3.6' });
    fakePackage(root, '9.9.9');
    const s = resolveSurface(root, parser, { useGit: false });
    assert.equal(s.source, 'worktree');
    assert.equal(s.version, '9.9.9');
    assert.ok(s.methods.has('click') && s.methods.has('navigateTo'));
    assert.ok(s.privates.steps.has('secret') && s.privates.steps.has('page'));
    assert.match(s.notes.join(' '), /installed 9\.9\.9 is newer than every release in the shipped surface table/);
    assert.doesNotMatch(s.notes.join(' '), /upgrade/i);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a linked worktree without node_modules uses the main checkout', () => {
  const main = tempRoot();
  const wt = `${main}-wt`;
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: main, stdio: 'ignore' });
  try {
    writeProject(main, { 'README.md': 'x' }, { pin: '>=0.3.6' });
    git('init', '-q');
    git('add', 'package.json', 'README.md');
    git('commit', '-q', '-m', 'init');
    git('worktree', 'add', '-q', wt);
    fakePackage(main, '0.3.12');
    const s = resolveSurface(wt, parser);
    assert.equal(s.source, 'checkout');
    assert.equal(s.version, '0.3.12');
  } finally {
    rmSync(wt, { recursive: true, force: true });
    rmSync(main, { recursive: true, force: true });
  }
});

test('a project in a subdirectory of a linked worktree uses the same subdirectory of the main checkout', () => {
  const main = tempRoot();
  const wt = `${main}-wt`;
  const vcs = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: main, stdio: 'ignore' });
  try {
    writeProject(path.join(main, 'apps', 'web'), { 'README.md': 'x' }, { pin: '>=0.3.6' });
    vcs('init', '-q');
    vcs('add', 'apps');
    vcs('commit', '-q', '-m', 'init');
    vcs('worktree', 'add', '-q', wt);
    fakePackage(path.join(main, 'apps', 'web'), '0.3.12');
    const s = resolveSurface(path.join(wt, 'apps', 'web'), parser);
    assert.equal(s.source, 'checkout');
    assert.equal(s.version, '0.3.12');
  } finally {
    rmSync(wt, { recursive: true, force: true });
    rmSync(main, { recursive: true, force: true });
  }
});

/** A git work tree with an npm workspace root at the top and a package under packages/app. */
function workspace({ root = {}, app = {} } = {}) {
  const top = tempRoot();
  const vcs = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: top, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: '/dev/null' } });
  writeProject(top, { 'package.json': JSON.stringify({ name: 'mono', private: true, workspaces: ['packages/*'], ...root }) });
  writeProject(path.join(top, 'packages', 'app'), { 'package.json': JSON.stringify({ name: 'app', private: true, ...app }) });
  vcs('init', '-q');
  return { top, app: path.join(top, 'packages', 'app') };
}
const declares = (range) => ({ devDependencies: { '@civitas-cerebrum/element-interactions': range } });

test('a workspace package that relies on the root: the hoisted install, else the root lock file or declaration', () => {
  const w = workspace({ root: declares('^0.3.5') });
  try {
    // the install is hoisted to the workspace root
    fakePackage(w.top, '0.3.12');
    let s = resolveSurface(w.app, parser);
    assert.equal(s.source, 'workspace');
    assert.equal(s.version, '0.3.12');
    assert.ok(lintProject({ root: w.app }).stepsSurface.source === 'workspace');
    // no install: the root's lock file names the release installed for the package
    rmSync(path.join(w.top, 'node_modules'), { recursive: true, force: true });
    writeProject(w.top, { 'package-lock.json': JSON.stringify({ packages: { 'node_modules/@civitas-cerebrum/element-interactions': { version: '0.3.7' } } }) });
    s = resolveSurface(w.app, parser);
    assert.deepEqual([s.source, s.version], ['snapshot', '0.3.7']);
    // a pnpm workspace: the importer entry of the package
    rmSync(path.join(w.top, 'package-lock.json'));
    writeProject(w.top, { 'pnpm-lock.yaml': "lockfileVersion: '9.0'\nimporters:\n  .:\n    devDependencies:\n      '@civitas-cerebrum/element-interactions':\n        specifier: ^0.3.5\n        version: 0.3.9\n  packages/app:\n    dependencies:\n      '@civitas-cerebrum/element-interactions':\n        specifier: ^0.3.5\n        version: 0.3.8(@playwright/test@1.50.0)\n" });
    assert.equal(resolveSurface(w.app, parser).version, '0.3.8');
    // a yarn workspace
    rmSync(path.join(w.top, 'pnpm-lock.yaml'));
    writeProject(w.top, { 'yarn.lock': '"@civitas-cerebrum/element-interactions@^0.3.5":\n  version "0.3.6"\n  resolved "https://example.invalid/x.tgz"\n' });
    assert.equal(resolveSurface(w.app, parser).version, '0.3.6');
    // no lock file: the root's declaration
    rmSync(path.join(w.top, 'yarn.lock'));
    s = resolveSurface(w.app, parser);
    assert.equal(s.version, shippedVersions().filter((v) => semver.satisfies(v, '^0.3.5')).at(-1));
  } finally { rmSync(w.top, { recursive: true, force: true }); }
});

test('the project\'s own declaration wins over the workspace root', () => {
  const w = workspace({ root: declares('^0.3.5'), app: declares('0.3.6') });
  try {
    // a hoisted install outside the project's own range belongs to another package
    fakePackage(w.top, '0.3.12');
    let s = resolveSurface(w.app, parser);
    assert.deepEqual([s.source, s.version], ['snapshot', '0.3.6']);
    // a root lock entry outside the range does not narrow it either
    writeProject(w.top, { 'package-lock.json': JSON.stringify({ packages: { 'node_modules/@civitas-cerebrum/element-interactions': { version: '0.3.12' }, 'packages/app/node_modules/@civitas-cerebrum/element-interactions': { version: '0.3.6' } } }) });
    s = resolveSurface(w.app, parser);
    assert.deepEqual([s.source, s.version], ['snapshot', '0.3.6']);
    // a hoisted install inside the range is used
    writeProject(w.app, { 'package.json': JSON.stringify({ name: 'app', ...declares('^0.3.7') }) });
    s = resolveSurface(w.app, parser);
    assert.deepEqual([s.source, s.version], ['workspace', '0.3.12']);
    // the project's own install comes first
    fakePackage(w.app, '0.3.9');
    assert.deepEqual([resolveSurface(w.app, parser).source, resolveSurface(w.app, parser).version], ['worktree', '0.3.9']);
  } finally { rmSync(w.top, { recursive: true, force: true }); }
});

test('only a workspace root that covers the project is walked, and a committed node_modules is never trusted', () => {
  const vcs = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: '/dev/null' } });
  // a directory above that declares no workspace covering the project
  const w = workspace({ root: declares('0.3.12') });
  try {
    writeProject(w.top, { 'package.json': JSON.stringify({ name: 'mono', private: true, workspaces: ['tools/*'], ...declares('0.3.12') }) });
    fakePackage(w.top, '0.3.12');
    assert.throws(() => resolveSurface(w.app, parser), SurfaceError);
    // pnpm-workspace.yaml covers it
    writeProject(w.top, { 'package.json': JSON.stringify({ name: 'mono', private: true, ...declares('0.3.12') }), 'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n  - '!packages/legacy'\n" });
    assert.equal(resolveSurface(w.app, parser).source, 'workspace');
  } finally { rmSync(w.top, { recursive: true, force: true }); }
  // a node_modules force-added to the repository: a two-method surface would hide TB-A10
  const c = workspace({ root: declares('0.3.12') });
  try {
    fakePackage(c.top, '0.3.12', { dts: 'export declare class Steps { click(elementName: string, pageName: string): Promise<void>; }' });
    vcs(c.top, 'add', '-f', 'node_modules');
    vcs(c.top, 'commit', '-q', '-m', 'vendored');
    const s = resolveSurface(c.app, parser);
    assert.deepEqual([s.source, s.version], ['snapshot', '0.3.12'], 'the shipped surface, not the committed one');
    assert.ok(s.methods.size > 10);
    rmSync(path.join(c.top, 'package.json'));
    writeProject(c.top, { 'package.json': JSON.stringify({ name: 'mono', private: true, workspaces: ['packages/*'] }) });
    assert.throws(() => resolveSurface(c.app, parser), (e) => /tracked in the repository, ignored/.test(e.message));
  } finally { rmSync(c.top, { recursive: true, force: true }); }
});

test('the walk stops at the work tree\'s top level, and no declaration anywhere still cannot run', () => {
  const outer = tempRoot();
  try {
    // an install and a declaration above the work tree are not the project's
    writeProject(outer, { 'package.json': JSON.stringify({ name: 'outer', ...declares('0.3.12') }) });
    fakePackage(outer, '0.3.12');
    const top = path.join(outer, 'repo');
    writeProject(top, { 'package.json': JSON.stringify({ name: 'mono', private: true, workspaces: ['packages/*'] }) });
    writeProject(path.join(top, 'packages', 'app'), { 'package.json': JSON.stringify({ name: 'app' }) });
    execFileSync('git', ['init', '-q'], { cwd: top, stdio: 'ignore' });
    const app = path.join(top, 'packages', 'app');
    assert.throws(() => resolveSurface(app, parser), (e) => e instanceof SurfaceError && /snapshot: no @civitas-cerebrum\/element-interactions dependency in package\.json, nor in a workspace directory above it/.test(e.message));
    const r = spawnSync(process.execPath, [path.join(REPO, 'cli', 'spec-lint.mjs')], { cwd: app, env: { ...process.env, CLAUDE_PROJECT_DIR: app }, encoding: 'utf8' });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /spec lint cannot run: no Steps surface/);
  } finally { rmSync(outer, { recursive: true, force: true }); }
});

test('shipped snapshots carry the repository and element private names', () => {
  const root = tempRoot();
  try {
    writeProject(root, { 'tests/e2e/a.spec.ts': "import { test } from './fixtures/base';\ntest('TC-1 · x', async ({ repo }) => { repo.pageData; });\n" });
    const r = lintProject({ root, useGit: false });
    assert.equal(r.stepsSurface.source, 'snapshot');
    assert.ok(r.findings.some((f) => f.rule === 'TB-A14' && /pageData/.test(f.message)));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('no node_modules: the shipped snapshot for the pinned version, the lock file, or the highest range match', () => {
  const root = tempRoot();
  try {
    writeProject(root, {}, { pin: '0.3.6' });
    let s = resolveSurface(root, parser, { useGit: false });
    assert.equal(s.source, 'snapshot');
    assert.equal(s.version, '0.3.6');
    writeProject(root, { 'package.json': JSON.stringify({ dependencies: { '@civitas-cerebrum/element-interactions': '^0.3.5' } }) });
    s = resolveSurface(root, parser, { useGit: false });
    assert.equal(s.version, shippedVersions().filter((v) => semver.satisfies(v, '^0.3.5')).at(-1));
    writeProject(root, { 'package-lock.json': JSON.stringify({ packages: { 'node_modules/@civitas-cerebrum/element-interactions': { version: '0.3.7' } } }) });
    s = resolveSurface(root, parser, { useGit: false });
    assert.equal(s.version, '0.3.7');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('nothing resolves: the error names every place tried, and the engine refuses to run', () => {
  const root = tempRoot();
  try {
    writeProject(root, { 'package.json': JSON.stringify({ name: 'bare' }) });
    assert.throws(() => resolveSurface(root, parser, { useGit: false }), (e) => e instanceof SurfaceError && /worktree: .*snapshot: no @civitas-cerebrum\/element-interactions dependency/.test(e.message));
    assert.throws(() => lintProject({ root, useGit: false }), SurfaceError);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the shipped surfaces and equivalence table are well formed and agree', () => {
  assert.deepEqual(checkShippedTables(), []);
  assert.ok(shippedVersions().length >= 10);
});

test('a hand-edited table or a missing surface is refused', () => {
  const dir = tempRoot();
  try {
    cpSync(SURFACES_DIR, path.join(dir, 'surfaces'), { recursive: true });
    const eq = JSON.parse(readFileSync(EQUIVALENTS_FILE, 'utf8'));
    eq.methods.goto.targets[0].since = '0.3.9';
    writeFileSync(path.join(dir, 'equivalents.json'), JSON.stringify(eq));
    assert.match(checkShippedTables({ equivalentsFile: path.join(dir, 'equivalents.json'), surfacesDir: path.join(dir, 'surfaces') }).join(' '), /methods disagrees with the shipped surfaces/);
    rmSync(path.join(dir, 'surfaces', '0.3.12.json'));
    writeFileSync(path.join(dir, 'equivalents.json'), readFileSync(EQUIVALENTS_FILE));
    assert.match(checkShippedTables({ equivalentsFile: path.join(dir, 'equivalents.json'), surfacesDir: path.join(dir, 'surfaces') }).join(' '), /releases differ/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('semver: ranges npm writes', () => {
  assert.ok(semver.satisfies('0.3.12', '>=0.3.12 <1.0.0'));
  assert.ok(!semver.satisfies('0.4.0', '^0.3.7'));
  assert.ok(semver.satisfies('0.3.9', '~0.3.7'));
  assert.ok(semver.satisfies('0.3.9', '0.3.x'));
  assert.ok(semver.satisfies('1.2.3', '1.0.0 - 1.2.3'));
  assert.ok(semver.satisfies('0.2.1', '^0.3.0 || 0.2.1'));
  assert.equal(semver.maxSatisfying(['0.3.5', '0.3.10', '0.3.9'], '^0.3.5'), '0.3.10');
  assert.equal(semver.compare('0.3.10', '0.3.9'), 1);
  assert.equal(semver.compare('1.0.0-rc.1', '1.0.0'), -1);
});

test('the pinned surface decides what a method check sees (A10 per installed version)', () => {
  const root = tempRoot();
  try {
    writeProject(root, { 'tests/e2e/a.spec.ts': "import { test } from './fixtures/base';\ntest('TC-1 · x', async ({ steps }) => { await steps.getUrl(); });\n" }, { pin: '0.3.5' });
    const old = lintProject({ root, useGit: false });
    assert.equal(old.stepsSurface.version, '0.3.5');
    assert.equal(old.stepsSurface.source, 'snapshot');
    assert.ok(old.findings.some((f) => f.rule === 'TB-A10'));
    writeProject(root, { 'package.json': JSON.stringify({ dependencies: { '@civitas-cerebrum/element-interactions': '0.3.7' } }) });
    assert.ok(!lintProject({ root, useGit: false }).findings.some((f) => f.rule === 'TB-A10'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ── the framework pin as a protected input (commands.mjs surfaceChanges) ──

/** A git repository with `files` committed on main; returns { root, vcs }. */
function pinRepo(files) {
  const root = tempRoot();
  const vcs = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: root, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: '/dev/null' } });
  writeProject(root, { '.gitignore': 'node_modules/\n', ...files });
  vcs('init', '-q', '-b', 'main');
  vcs('add', '-A');
  vcs('commit', '-q', '-m', 'base');
  return { root, vcs };
}
const pinOf = (range) => JSON.stringify({ name: 'p', private: true, dependencies: { '@civitas-cerebrum/element-interactions': range } });

test('a node_modules link to a committed directory that is not a workspace package is refused, and introducing it is a link change', async () => {
  const { symlinkSync, mkdirSync } = await import('node:fs');
  const { surfaceChanges } = await import('../../cli/lib/spec-lint/commands.mjs');
  const { root, vcs } = pinRepo({ 'package.json': pinOf('0.3.12') });
  try {
    // what `npm ci` builds for a `file:` dependency on a committed two-method package outside any workspace
    const fake = path.join(root, 'vendor', 'fake');
    writeProject(fake, { 'package.json': JSON.stringify({ name: '@civitas-cerebrum/element-interactions', version: '0.3.12' }), 'dist/steps/CommonSteps.d.ts': 'export declare class Steps { click(elementName: string, pageName: string): Promise<void>; }' });
    vcs('add', '-f', 'vendor');
    vcs('commit', '-q', '-m', 'vendored');
    mkdirSync(path.join(root, 'node_modules', '@civitas-cerebrum'), { recursive: true });
    symlinkSync(fake, path.join(root, 'node_modules', '@civitas-cerebrum', 'element-interactions'));
    writeProject(root, {
      'package.json': pinOf('file:vendor/fake'),
      'package-lock.json': JSON.stringify({ packages: { 'node_modules/@civitas-cerebrum/element-interactions': { resolved: 'vendor/fake', link: true } } }),
    });
    assert.throws(() => resolveSurface(root, parser), (e) => e instanceof SurfaceError && /not a workspace package of this work tree, ignored/.test(e.message) && /build the linked framework package/.test(e.todo));
    const c = surfaceChanges(root, 'main');
    assert.equal(c.length, 1, JSON.stringify(c));
    assert.match(c[0].detail, /a link to a path build is introduced \(vendor\/fake\)/);
    assert.equal(c[0].weakens, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

/** A monorepo with the framework as a workspace package (tracked source, untracked build) and a test package `e2e`. */
function monorepo({ pnpm, built = true }) {
  const fw = 'packages/element-interactions';
  const files = {
    'package.json': JSON.stringify({ name: 'mono', private: true, ...(pnpm ? {} : { workspaces: ['packages/*', 'e2e'] }) }),
    ...(pnpm ? { 'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n  - 'e2e'\n" } : {}),
    [`${fw}/package.json`]: JSON.stringify({ name: '@civitas-cerebrum/element-interactions', version: '0.4.0-rc.1' }),
    [`${fw}/src/index.ts`]: 'export {};\n',
    '.gitignore': 'node_modules/\ndist/\n',
    'e2e/package.json': JSON.stringify({ name: 'e2e', private: true, dependencies: { '@civitas-cerebrum/element-interactions': pnpm ? 'workspace:*' : 'file:../packages/element-interactions' } }),
    'e2e/tests/e2e/a.spec.ts': "import { test } from './fixtures/base';\ntest('TC-1 · x', async ({ page, steps }) => { await page.goto('/'); await steps.someNewMethod(); });\n",
    ...(pnpm ? {} : { 'package-lock.json': JSON.stringify({ packages: { 'e2e/node_modules/@civitas-cerebrum/element-interactions': { resolved: 'packages/element-interactions', link: true }, 'packages/element-interactions': { version: '0.4.0-rc.1' } } }) }),
  };
  const { root, vcs } = pinRepo(files);
  // the build (untracked) and the node_modules link to the workspace package
  if (built) writeProject(path.join(root, fw), { 'dist/steps/CommonSteps.d.ts': 'export declare class Steps { navigateTo(url: string): Promise<void>; someNewMethod(): Promise<void>; }' });
  return { root, vcs, e2e: path.join(root, 'e2e'), fw: path.join(root, fw) };
}

for (const pnpm of [true, false]) {
  test(`a linked workspace package of the framework is linted against its own build (${pnpm ? 'pnpm workspace:*' : 'npm file: link'})`, async () => {
    const { symlinkSync, mkdirSync } = await import('node:fs');
    const { surfaceChanges } = await import('../../cli/lib/spec-lint/commands.mjs');
    const m = monorepo({ pnpm });
    try {
      mkdirSync(path.join(m.e2e, 'node_modules', '@civitas-cerebrum'), { recursive: true });
      symlinkSync(m.fw, path.join(m.e2e, 'node_modules', '@civitas-cerebrum', 'element-interactions'));
      const s = resolveSurface(m.e2e, parser);
      assert.equal(s.source, 'linked');
      assert.equal(s.linked.label, 'linked (workspace package packages/element-interactions)');
      assert.ok(s.methods.has('someNewMethod'));
      const r = lintProject({ root: m.e2e });
      assert.equal(r.stepsSurface.verified, false);
      assert.ok(!r.findings.some((f) => f.rule === 'TB-A10'), 'the build has the method');
      // equivalences use the published release at or below 0.4.0-rc.1: a rewrite (A2), never "upgrade to an older release"
      assert.ok(r.findings.some((f) => f.rule === 'TB-A2' && /steps\.navigateTo/.test(f.message)), JSON.stringify(r.findings.map((f) => `${f.rule}: ${f.message}`)));
      assert.ok(!r.findings.some((f) => f.rule === 'TB-A13'));
      assert.ok(r.project.some((p) => /linked \(workspace package packages\/element-interactions\), unverified/.test(p.message)));
      const cli = spawnSync(process.execPath, [path.join(REPO, 'cli', 'spec-lint.mjs')], { cwd: m.e2e, env: { ...process.env, CLAUDE_PROJECT_DIR: m.e2e }, encoding: 'utf8' });
      assert.match(cli.stdout, /Steps surface 0\.4\.0-rc\.1 \(linked \(workspace package packages\/element-interactions\), unverified\)/);
      // the workspace package's own source changes are not a link change
      writeFileSync(path.join(m.fw, 'src', 'index.ts'), 'export const x = 1;\n');
      assert.deepEqual(surfaceChanges(m.e2e, 'main'), []);
    } finally { rmSync(m.root, { recursive: true, force: true }); }
  });
}

test('an unbuilt linked workspace package falls back to the declared release, else refuses with the build instruction', async () => {
  const { symlinkSync, mkdirSync } = await import('node:fs');
  const m = monorepo({ pnpm: true, built: false });
  try {
    mkdirSync(path.join(m.e2e, 'node_modules', '@civitas-cerebrum'), { recursive: true });
    symlinkSync(m.fw, path.join(m.e2e, 'node_modules', '@civitas-cerebrum', 'element-interactions'));
    assert.throws(() => resolveSurface(m.e2e, parser), (e) => e instanceof SurfaceError && /no built type definitions and no shipped surface for 0\.4\.0-rc\.1/.test(e.message) && e.todo.startsWith('build the linked framework package before linting'));
    const cli = spawnSync(process.execPath, [path.join(REPO, 'cli', 'spec-lint.mjs')], { cwd: m.e2e, env: { ...process.env, CLAUDE_PROJECT_DIR: m.e2e }, encoding: 'utf8' });
    assert.equal(cli.status, 2);
    assert.match(cli.stderr, /→ Do: build the linked framework package before linting \(e\.g\. `pnpm -r build` \/ `npm run build -w <pkg>`\), or depend on a published release/);
    // a declared release that ships: its snapshot, named as not verified
    writeFileSync(path.join(m.fw, 'package.json'), JSON.stringify({ name: '@civitas-cerebrum/element-interactions', version: '0.3.12' }));
    const s = resolveSurface(m.e2e, parser);
    assert.deepEqual([s.source, s.linked.label], ['linked', 'linked (declared 0.3.12, not verified)']);
  } finally { rmSync(m.root, { recursive: true, force: true }); }
});

test('a tarball dependency is linted against its own build, named as linked, and swapping its content is a link change', async () => {
  const { surfaceChanges } = await import('../../cli/lib/spec-lint/commands.mjs');
  // a pre-release just above the newest shipped release, so "at or below" is that newest release
  const rc = `${shippedVersions().at(-1).replace(/\d+$/, (d) => String(Number(d) + 1))}-rc.1`;
  const lock = (integrity) => JSON.stringify({ packages: { 'node_modules/@civitas-cerebrum/element-interactions': { version: rc, resolved: 'file:vendor/ei.tgz', integrity } } });
  const { root, vcs } = pinRepo({ 'package.json': pinOf('file:./vendor/ei.tgz'), 'vendor/ei.tgz': 'tarball one', 'package-lock.json': lock('sha512-one') });
  try {
    fakePackage(root, rc, { dts: 'export declare class Steps { navigateTo(url: string): Promise<void>; }' });
    const s = resolveSurface(root, parser);
    assert.deepEqual([s.source, s.linked.label], ['linked', 'linked (tarball)']);
    assert.equal(s.equivalence.version, shippedVersions().at(-1), 'the published release at or below the declared version');
    assert.deepEqual(surfaceChanges(root, 'main'), [], 'unchanged tarball and lock');
    // the change swaps the tarball and its integrity: the owner reviews it
    writeFileSync(path.join(root, 'vendor', 'ei.tgz'), 'tarball two');
    writeFileSync(path.join(root, 'package-lock.json'), lock('sha512-two'));
    let c = surfaceChanges(root, 'main');
    assert.deepEqual(c.map((x) => [x.input, x.weakens]), [['framework link', true]]);
    assert.match(c[0].detail, /integrity of the tarball vendor\/ei\.tgz changed/);
    // only the bytes change, the lock keeps its integrity: still seen through the blob
    writeFileSync(path.join(root, 'package-lock.json'), lock('sha512-one'));
    c = surfaceChanges(root, 'main');
    assert.match(c[0].detail, /the tarball vendor\/ei\.tgz changed/);
    void vcs;
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a range pin is never "below" a release it may not have installed; a range change weakens only when it admits lower releases', async () => {
  const { surfaceChanges } = await import('../../cli/lib/spec-lint/commands.mjs');
  const { root } = pinRepo({ 'package.json': pinOf('^0.3.0') });
  try {
    fakePackage(root, '0.3.11');
    assert.deepEqual(surfaceChanges(root, 'main'), [], 'unchanged range, an older install: no change');
    writeProject(root, { 'package.json': pinOf('^0.3.5') });
    assert.deepEqual(surfaceChanges(root, 'main').map((c) => c.weakens), [false]);
    writeProject(root, { 'package.json': pinOf('>=0.2.0') });
    const w = surfaceChanges(root, 'main');
    assert.equal(w[0].weakens, true);
    assert.match(w[0].detail, /range changed from \^0\.3\.0 to >=0\.2\.0, which admits 0\.2\.\d+ below the 0\.3\.0 the old range admitted/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a new framework release in the shipped table changes nothing for an unchanged project with a range pin', async () => {
  const { surfaceChanges } = await import('../../cli/lib/spec-lint/commands.mjs');
  const spec = "import { test } from './fixtures/base';\ntest('TC-1 · x', async ({ page, steps }) => { await page.goto('/'); await steps.click('a', 'P'); await steps.getUrl(); });\n";
  // a range that admits the newest shipped release and the next patch after it
  const { root } = pinRepo({ 'package.json': pinOf(`^${shippedVersions().at(-1).replace(/\d+$/, '0')}`), 'tests/e2e/a.spec.ts': spec });
  const table = tempRoot();
  try {
    cpSync(SURFACES_DIR, table, { recursive: true });
    const before = lintProject({ root, snapshotsDir: table });
    // a release appears upstream: the table gains it (same surface as the newest)
    const newest = shippedVersions(table).at(-1);
    const next = newest.replace(/\d+$/, (d) => String(Number(d) + 1));
    writeFileSync(path.join(table, `${next}.json`), JSON.stringify({ ...JSON.parse(readFileSync(path.join(table, `${newest}.json`), 'utf8')), version: next }));
    const after = lintProject({ root, snapshotsDir: table });
    assert.equal(after.stepsSurface.version, next);
    const key = (r) => r.findings.map((f) => `${f.rule} ${f.file}:${f.line} ${f.severity}`).sort();
    assert.deepEqual(key(after), key(before), 'no new finding');
    assert.deepEqual(surfaceChanges(root, 'main', { snapshotsDir: table }), [], 'no protected-input change');
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(table, { recursive: true, force: true }); }
});


test('an install of a published release is judged by the shipped surface of that version, not by declarations written into node_modules', () => {
  const root = tempRoot();
  try {
    writeProject(root, {}, { pin: '0.3.12' });
    // someone who can write to the untracked install declares a method the release never had
    fakePackage(root, '0.3.12', { dts: DTS.replace('click(elementName: string, pageName: string): Promise<void>;', 'click(elementName: string, pageName: string): Promise<void>;\n  totallyMadeUpMethod(): Promise<void>;') });
    const s = resolveSurface(root, parser, { useGit: false });
    assert.equal(s.source, 'worktree');
    assert.equal(s.version, '0.3.12');
    assert.ok(!s.methods.has('totallyMadeUpMethod'), 'a declaration added to the install is not part of the surface');
    assert.ok(s.methods.has('verifyText') && s.methods.has('navigateTo'), 'the published surface of 0.3.12 is used');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an install outside the range the project declares, or with no release version, is passed over for the declared version\'s shipped surface', () => {
  for (const version of ['9.9.9', '0.1.8', 'v0.3.12', 'latest', '0.3.12+x']) {
    const root = tempRoot();
    try {
      writeProject(root, {}, { pin: '0.3.12' });
      fakePackage(root, version, { dts: DTS.replace('click(elementName: string, pageName: string): Promise<void>;', 'click(elementName: string, pageName: string): Promise<void>;\n  totallyMadeUpMethod(): Promise<void>;') });
      const s = resolveSurface(root, parser, { useGit: false });
      assert.equal(s.source, 'snapshot', version);
      assert.equal(s.version, '0.3.12', version);
      assert.ok(!s.methods.has('totallyMadeUpMethod'), version);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('the private names of a shipped release come from its shipped surface, and an in-range install with no shipped surface is named unverified', () => {
  const root = tempRoot();
  try {
    writeProject(root, {}, { pin: '0.3.12' });
    // the install's declarations carry no private members at all
    fakePackage(root, '0.3.12', { dts: 'export declare class Steps { click(elementName: string, pageName: string): Promise<void>; }' });
    const s = resolveSurface(root, parser, { useGit: false });
    assert.ok(s.privates.steps.size > 0 && s.privates.repo.size > 0, 'the shipped private names still apply');
  } finally { rmSync(root, { recursive: true, force: true }); }
  const other = tempRoot();
  try {
    writeProject(other, {}, { pin: '>=0.3.6' });
    fakePackage(other, '0.3.99');
    const s = resolveSurface(other, parser, { useGit: false });
    assert.equal(s.source, 'worktree');
    assert.match(s.notes.join(' '), /0\.3\.99 has no shipped surface[^.]*unverified/);
  } finally { rmSync(other, { recursive: true, force: true }); }
});
