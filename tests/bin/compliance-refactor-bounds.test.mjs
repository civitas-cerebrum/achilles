// compliance-refactor: a bound check (`toBeGreaterThan(0)` on a downloaded file's size) was seeded by raising the
// bound by one, which a real value well above it still meets, so the check "survived". A bound is now moved out of
// reach: `Infinity` for a lower bound, `-Infinity` for an upper one. The live tests run each seed with the real runner and require the test red at
// the check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Extractor } from '../../cli/lib/compliance-refactor/extract.mjs';
import { biteCheck, runSpec, standings } from '../../cli/lib/compliance-refactor/live.mjs';
import { REPO, tempRoot } from './spec-lint-helpers.mjs';

const SPEC = 'tests/e2e/bounds.spec.ts';
const REPOSITORY = JSON.stringify({ pages: [{ name: 'ListPage', elements: [
  { elementName: 'items', selector: { css: 'li' } },
] }] });
const FIXTURES = `import { test as base, expect } from '@playwright/test';
import { baseFixture } from '@civitas-cerebrum/element-interactions';
export const test = baseFixture(base, 'tests/e2e/page-repository.json', { timeout: 1000 });
export { expect };
`;
const CONFIG = "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: 'tests/e2e', workers: 1, retries: 0, timeout: 20000, expect: { timeout: 1000 }, reporter: 'list' });\n";

// value bounds: no page, no browser. A downloaded file is far above any bound one more than the written one.
const VALUES = `import { test, expect } from '@playwright/test';
const download = () => Buffer.from('PK'.padEnd(4096, 'x'));
const MIN = 0;
test('BND-0001 · a size above 0', async () => {
  expect(download().length).toBeGreaterThan(0);
});
test('BND-0002 · a size at least 1', async () => {
  expect(download().length).toBeGreaterThanOrEqual(1);
});
test('BND-0003 · a size below a cap', async () => {
  expect(download().length).toBeLessThan(10_000_000);
});
test('BND-0004 · a size at most a cap', async () => {
  expect(download().length).toBeLessThanOrEqual(10_000_000);
});
test('BND-0005 · a bound held in a constant', async () => {
  expect(download().length).toBeGreaterThan(MIN);
});
test('BND-0006 · a bound that is an expression', async () => {
  expect(download().length).toBeGreaterThan(MIN + 1);
});
test('BND-0007 · a negated bound on a value', async () => {
  expect(download().length).not.toBeLessThan(1);
});
test('BND-0008 · a polled bound', async () => {
  await expect.poll(() => download().length, { timeout: 500 }).toBeGreaterThan(0);
});
`;
const HTML = '<ul><li>a</li><li>b</li><li>c</li></ul>';
const PAGES = `import { test, expect } from './fixtures/base';
const HTML = ${JSON.stringify(HTML)};
test('BND-0101 · a read count above 0', async ({ page }) => {
  await page.setContent(HTML);
  expect(await page.locator('li').count()).toBeGreaterThan(0);
});
test('BND-0102 · a Steps count above 0', async ({ page, steps }) => {
  await page.setContent(HTML);
  await steps.expect('items', 'ListPage').count.toBeGreaterThan(0);
});
test('BND-0103 · a Steps count below a cap', async ({ page, steps }) => {
  await page.setContent(HTML);
  await steps.expect('items', 'ListPage').count.toBeLessThan(10);
});
`;

function project(spec) {
  const root = tempRoot();
  const files = { 'playwright.config.ts': CONFIG, 'package.json': '{ "name": "bounds", "private": true, "type": "module" }', 'tests/e2e/fixtures/base.ts': FIXTURES, 'tests/e2e/page-repository.json': REPOSITORY, [SPEC]: spec };
  for (const [rel, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); }
  symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'), 'junction');
  return root;
}
const recordOf = (root) => new Extractor({ root, read: (rel) => { try { return readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } } }).record(SPEC);
const checksOf = (t) => t.entries.filter((e) => e.type === 'check');
const hasChromium = (() => {
  try { return spawnSync(process.execPath, ['-e', "process.exit(require('fs').existsSync(require('@playwright/test').chromium.executablePath())?0:1)"], { cwd: REPO, encoding: 'utf8' }).status === 0; } catch { return false; }
})();

test('a bound every value meets keeps the seed one past it, so the weak check shows; a bound known at run time is not seeded', () => {
  const root = project(`import { test, expect } from '@playwright/test';
const size = () => 4096;
test('BND-0201 · at least 0', async () => {
  expect(size()).toBeGreaterThanOrEqual(0);
});
test('BND-0202 · above -1', async () => {
  expect(size()).toBeGreaterThan(-1);
});
test('BND-0203 · above a value read at run time', async () => {
  const before = size() - 1;
  expect(size()).toBeGreaterThan(before);
});
`);
  try {
    assert.deepEqual(recordOf(root).tests.map((t) => checksOf(t)[0].bite && checksOf(t)[0].bite.text), ['1', '0', undefined]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a bound is seeded out of reach: Infinity for a lower bound, -Infinity for an upper one', () => {
  const want = ['Infinity', 'Infinity', '-Infinity', '-Infinity', 'Infinity', 'Infinity', '', 'Infinity'];
  const root = project(VALUES);
  try {
    const r = recordOf(root);
    assert.equal(r.problems.length, 0, JSON.stringify(r.problems));
    assert.deepEqual(r.tests.map((t) => checksOf(t)[0].bite && checksOf(t)[0].bite.text), want);
    // the negated bound keeps #132's seed: the .not is dropped
    assert.match(checksOf(r.tests[6])[0].bite.what, /\.not` dropped/);
  } finally { rmSync(root, { recursive: true, force: true }); }
  const pages = project(PAGES);
  try {
    const cs = recordOf(pages).tests.map((t) => checksOf(t)[0]);
    // a Steps count takes only a finite bound: a lower one moves to the largest safe integer, an upper one is not seeded
    assert.deepEqual(cs.map((c) => c.bite && c.bite.text), ['Infinity', 'Number.MAX_SAFE_INTEGER', undefined]);
    assert.match(cs[2].noSeed, /no valid bound is out of reach/);
  } finally { rmSync(pages, { recursive: true, force: true }); }
});

for (const [name, spec, skip] of [['value', VALUES, false], ['page and Steps', PAGES, !hasChromium && 'no Playwright Chromium installed']]) {
  test(`live: each seeded ${name} bound turns its test red at the check`, { skip, timeout: 600000 }, () => {
    const root = project(spec);
    try {
      const r = recordOf(root);
      const run = runSpec({ root, target: SPEC });
      const st = standings(r, run);
      assert.deepEqual(st.filter((s) => s.standing !== 'green'), [], `every test passes as written: ${run.error || ''}`);
      const res = biteCheck({ root, rel: SPEC, record: r, green: new Set(st.map((s) => s.key)), backupDir: path.join(root, '.seed-backup') });
      const want = (t) => (/below a cap/.test(t.title) && /Steps/.test(t.title) ? 'not-seeded' : 'bites');
      const bad = res.tests.filter((t) => t.checks.some((c) => c.result !== want(t))).map((t) => `${t.title}: ${JSON.stringify(t.checks)}`);
      assert.deepEqual(bad, []);
      assert.ok(res.tests.length > 0 && res.tests.every((t) => t.checks.length === 1), JSON.stringify(res.tests));
      assert.equal(res.ok, true);
      assert.equal(readFileSync(path.join(root, SPEC), 'utf8'), spec, 'the spec is put back');
      if (spec === PAGES) {
        // the Steps seed fails as an assertion on the count, not as a bound the library refuses
        const c = checksOf(r.tests.find((t) => /Steps count above/.test(t.title)))[0];
        writeFileSync(path.join(root, SPEC), spec.slice(0, c.bite.start) + c.bite.text + spec.slice(c.bite.end));
        const out = spawnSync(process.execPath, [path.join(REPO, 'node_modules', '@playwright', 'test', 'cli.js'), 'test', `${SPEC}:${c.line}`], { cwd: root, encoding: 'utf8' });
        assert.notEqual(out.status, 0);
        assert.doesNotMatch(out.stdout + out.stderr, /must be a finite number/);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
