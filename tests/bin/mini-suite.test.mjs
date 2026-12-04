// The mini suite (tests/bin/fixtures/mini-suite): a small real project that replays, without an AI in the loop,
// what the test baseline promises: the lint's verdict on each spec, and what the commit gate's simulation says
// about the commits a workflow could make on it. The same project was the target of the live sessions.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO, tempRoot } from './spec-lint-helpers.mjs';
import { applyChange, buildMini } from './mini-suite.build.mjs';

const SIM = path.join(REPO, 'claude-code', 'lib', 'commit-sim.mjs');
const LINT = path.join(REPO, 'bin', 'spec-lint.mjs');
const SANDBOX = tempRoot();
const GLOBAL = path.join(SANDBOX, 'gitconfig');
writeFileSync(GLOBAL, '');
process.on('exit', () => rmSync(SANDBOX, { recursive: true, force: true }));
const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_GLOBAL: GLOBAL, HOME: SANDBOX };
const env = () => { const e = { ...process.env, ...GIT_ENV }; delete e.CLAUDE_PROJECT_DIR; delete e.GIT_INDEX_FILE; delete e.GIT_DIR; return e; };
const git = (root, ...a) => { const r = spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', env: env() }); assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`); return r.stdout; };

function project() {
  const root = buildMini(tempRoot());
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}
const lint = (root, ...args) => {
  const r = spawnSync(process.execPath, [LINT, '--json', '--quiet', ...args], { cwd: root, encoding: 'utf8', env: { ...env(), CLAUDE_PROJECT_DIR: root } });
  return { status: r.status, report: JSON.parse(r.stdout) };
};
/** What the commit gate's simulation says about committing what is staged in `root`. */
const gate = (root) => {
  const input = { cwd: root, git: [], steps: [], commit: { all: false, include: false, paths: [], cwd: root }, root, lint: LINT, budgetMs: 5000, timeoutMs: 900000 };
  const r = spawnSync(process.execPath, [SIM], { input: JSON.stringify(input), encoding: 'utf8', env: env() });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const blockingBy = (report) => {
  const out = {};
  for (const f of report.findings) if (f.severity === 'blocking' && !f.waived) (out[f.file] ??= new Set()).add(f.rule);
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v].sort()]));
};

test('mini suite: the lint passes the compliant spec and names what the two legacy specs break', () => {
  const root = project();
  const { status, report } = lint(root);
  assert.equal(status, 1);
  assert.deepEqual(blockingBy(report), {
    'tests/e2e/tasks-complete.spec.ts': ['TB-A1', 'TB-A2', 'TB-A3', 'TB-A5', 'TB-F1'],
    'tests/e2e/tasks-filter.spec.ts': ['TB-F3', 'TB-F5'],
  });
  assert.equal(report.summary.blocking, 17);
});

test('mini suite: a compliant new scenario and a compliant rewrite would be committed; nobody is charged for the legacy spec they did not touch', () => {
  const root = project();
  applyChange(root, 'tasks-delete', 'tests/e2e/tasks-delete.spec.ts');
  applyChange(root, 'tasks-complete.refactored', 'tests/e2e/tasks-complete.spec.ts');
  git(root, 'add', '-A');
  const r = gate(root);
  assert.equal(r.ran, true);
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.staged.map((f) => f.rel).sort(), ['tests/e2e/tasks-complete.spec.ts', 'tests/e2e/tasks-delete.spec.ts']);
  // the whole suite is left with the one legacy spec's findings
  git(root, 'commit', '-q', '-m', 'test: delete scenario, completing spec to the baseline');
  assert.deepEqual(blockingBy(lint(root).report), { 'tests/e2e/tasks-filter.spec.ts': ['TB-F3', 'TB-F5'] });
});

test('mini suite: a new spec with blocking findings, and an edit inside a legacy test, would be refused with their findings', () => {
  const root = project();
  applyChange(root, 'tasks-clear.blocking', 'tests/e2e/tasks-clear.spec.ts');
  git(root, 'add', '-A');
  const added = gate(root);
  assert.equal(added.ran, true);
  assert.deepEqual([...new Set(added.findings.map((f) => f.rule))].sort(), ['TB-A1', 'TB-A3', 'TB-A5', 'TB-F1']);
  assert.ok(added.findings.every((f) => f.file === 'tests/e2e/tasks-clear.spec.ts' && f.test === 'TCTK-0006' && f.do && f.why));
  git(root, 'reset', '-q', '--hard');
  rmSync(path.join(root, 'tests/e2e/tasks-clear.spec.ts'), { force: true });

  // touching the legacy test makes its findings the change's own
  const spec = path.join(root, 'tests/e2e/tasks-filter.spec.ts');
  writeFileSync(spec, readFileSync(spec, 'utf8').replace("'Call plumber'", "'Call the plumber'"));
  git(root, 'add', '-A');
  const touched = gate(root);
  assert.deepEqual([...new Set(touched.findings.map((f) => f.rule))].sort(), ['TB-F3', 'TB-F5']);
});

test('mini suite: a project whose lint cannot run is reported as not checked', () => {
  const root = buildMini(tempRoot());
  // the person's own state: no framework pin, committed as it is
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  delete pkg.devDependencies['@civitas-cerebrum/element-interactions'];
  writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg, null, 2));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  applyChange(root, 'tasks-clear.blocking', 'tests/e2e/tasks-clear.spec.ts');
  git(root, 'add', '-A');
  const r = gate(root);
  assert.equal(r.ran, false);
  assert.match(r.reason, /Steps surface|element-interactions/);
  assert.equal(r.pinChanged, undefined);
});
