import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findWorkspaces } from '../scripts/lib/workspace.mjs';

const suite = (dir, deps = { '@civitas-cerebrum/achilles': '0.1.8' }) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ devDependencies: deps }));
  writeFileSync(join(dir, 'playwright.config.ts'), '');
};

test('a project depending on Achilles comes ahead of a plain Playwright one, at any name; node_modules is skipped', () => {
  const root = mkdtempSync(join(tmpdir(), 'qa-ws-'));
  suite(join(root, 'e2e'), { '@playwright/test': '1' });
  suite(join(root, 'quality', 'checks'));
  suite(join(root, 'quality', 'checks', 'node_modules', 'pkg'));
  mkdirSync(join(root, 'plugin'));
  writeFileSync(join(root, 'not-a-suite.json'), '{}');
  const found = findWorkspaces([join(root, 'plugin'), root]);
  assert.deepEqual(found, [join(root, 'quality', 'checks'), join(root, 'e2e')]);
});

test('a folder without a Playwright config or test dependency is not a suite', () => {
  const root = mkdtempSync(join(tmpdir(), 'qa-ws-'));
  suite(join(root, 'service'), { express: '4' });
  mkdirSync(join(root, 'docs'));
  mkdirSync(join(root, 'noconfig'));
  writeFileSync(join(root, 'noconfig', 'package.json'), JSON.stringify({ dependencies: { '@civitas-cerebrum/achilles': '1' } }));
  assert.deepEqual(findWorkspaces([root]), []);
});

test('the team\'s usual folder name comes first, ahead of a shorter path', () => {
  const root = mkdtempSync(join(tmpdir(), 'qa-ws-'));
  suite(join(root, 'e2e'));
  suite(join(root, 'umbrella', 'browser-tests'));
  assert.deepEqual(findWorkspaces([root]), [join(root, 'e2e'), join(root, 'umbrella', 'browser-tests')]);
  assert.deepEqual(findWorkspaces([root], 'browser-tests'), [join(root, 'umbrella', 'browser-tests'), join(root, 'e2e')]);
});
