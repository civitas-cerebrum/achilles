#!/usr/bin/env node
// Builds the mini suite (tests/bin/fixtures/mini-suite) as a real project in a directory and commits it:
//   node tests/bin/mini-suite.build.mjs <empty directory>
// Code files are stored with a `.txt` suffix and `gitignore` without its dot; both are restored here.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MINI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'mini-suite');

const walk = (dir, base = dir) => readdirSync(dir).flatMap((f) => {
  const p = path.join(dir, f);
  return statSync(p).isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join('/')];
});

/** Writes the project into `root` and returns it. */
export function buildMini(root) {
  const src = path.join(MINI, 'project');
  for (const f of walk(src)) {
    const to = path.join(root, f === 'gitignore' ? '.gitignore' : f.replace(/\.txt$/, ''));
    mkdirSync(path.dirname(to), { recursive: true });
    cpSync(path.join(src, f), to);
  }
  return root;
}

/** One of the stored edits (changes/<name>.spec.ts.txt), copied to `rel` in the project. */
export function applyChange(root, name, rel) {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  cpSync(path.join(MINI, 'changes', `${name}.spec.ts.txt`), path.join(root, rel));
}

// compared by real path: a script reached through a symbolic link is still this script
const real = (p) => { try { return realpathSync(p); } catch { return path.resolve(p); } };
const isMain = !!process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url));
if (isMain) {
  const root = process.argv[2];
  if (!root) { console.error('usage: node tests/bin/mini-suite.build.mjs <empty directory>'); process.exit(2); }
  mkdirSync(root, { recursive: true });
  buildMini(path.resolve(root));
  const git = (...a) => spawnSync('git', ['-C', root, ...a], { stdio: 'inherit' });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=mini', '-c', 'user.email=mini@example.invalid', 'commit', '-q', '-m', 'base: mini task list suite');
  console.log(`mini suite written to ${root}; next: npm install && npx playwright install chromium`);
}
