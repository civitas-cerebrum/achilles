#!/usr/bin/env node
// Builds the refactor-suite fixture as a real project in a directory and commits it:
//   node tests/bin/refactor-suite.build.mjs <empty directory> [--refactored]
// It is the mini suite (tests/bin/fixtures/mini-suite: the one-page task list, its repository and fixtures module)
// with seven more legacy specs laid over it, so the suite has what a refactor has to find: the same setup in
// several specs, the same inline selectors in several files, a near-duplicate pair of tests, a branch, a loop, a
// swallowed failure, fixed waits, raw locators and raw assertions. `--refactored` also lays the reference
// refactor over it (the shared layer and every rewritten spec), as one commit on top.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMini } from './mini-suite.build.mjs';

export const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'refactor-suite');

const walk = (dir, base = dir) => (statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(dir).flatMap((f) => {
  const p = path.join(dir, f);
  return statSync(p).isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join('/')];
}) : []);

/** Lays one stored tree (`project`, `refactored`, `bad/<name>`) over the project in `root`; returns the paths written. */
export function overlay(root, name) {
  const src = path.join(FIXTURE, name);
  const out = [];
  for (const f of walk(src)) {
    const rel = f.replace(/\.txt$/, '');
    const to = path.join(root, rel);
    mkdirSync(path.dirname(to), { recursive: true });
    cpSync(path.join(src, f), to);
    out.push(rel);
  }
  return out;
}

/** The repository entries the reference refactor adds, merged into the project's page repository. */
export function addEntries(root) {
  const file = path.join(root, 'tests/e2e/page-repository.json');
  const repo = JSON.parse(readFileSync(file, 'utf8'));
  const extra = JSON.parse(readFileSync(path.join(FIXTURE, 'repository-entries.json'), 'utf8'));
  const page = repo.pages.find((p) => p.name === 'TasksPage');
  for (const e of extra) if (!page.elements.some((x) => x.elementName === e.elementName)) page.elements.push(e);
  writeFileSync(file, `${JSON.stringify(repo, null, 2)}\n`);
}

/** Writes the legacy project into `root` and returns it. */
export function buildRefactorSuite(root) {
  buildMini(root);
  overlay(root, 'project');
  return root;
}

/** The reference refactor on top of the legacy project: the shared layer, the repository entries, the specs. */
export function applyRefactor(root) {
  addEntries(root);
  return overlay(root, 'refactored');
}

const real = (p) => { try { return realpathSync(p); } catch { return path.resolve(p); } };
const isMain = !!process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url));
if (isMain) {
  const root = process.argv[2];
  if (!root || root.startsWith('-')) { console.error('usage: node tests/bin/refactor-suite.build.mjs <empty directory> [--refactored]'); process.exit(2); }
  mkdirSync(root, { recursive: true });
  buildRefactorSuite(path.resolve(root));
  const git = (...a) => spawnSync('git', ['-C', root, ...a], { stdio: 'inherit' });
  const commit = (m) => { git('add', '-A'); git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', m); };
  git('init', '-q', '-b', 'main');
  commit('base: task list suite with legacy specs');
  if (process.argv.includes('--refactored')) { applyRefactor(path.resolve(root)); commit('refactor: reference refactor of the legacy specs'); }
  console.log(`refactor-suite fixture written to ${root}; next: npm install && npx playwright install chromium`);
}
