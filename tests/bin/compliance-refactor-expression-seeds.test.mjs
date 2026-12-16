// compliance-refactor: a check whose expected value is an expression known only at run time (`toHaveText(name)`,
// `verifyText(el, page, name)`) was recorded but never seeded, so a test of such checks could not be proved. It is now
// seeded with a text no real value equals, so it fails where it runs. A literal or a resolved constant keeps its own
// seed; a run-time bound, an object, an array or a function stays unseeded.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Extractor } from '../../cli/lib/compliance-refactor/extract.mjs';
import { biteCheck, runSpec, standings } from '../../cli/lib/compliance-refactor/live.mjs';
import { REPO, tempRoot } from './spec-lint-helpers.mjs';

const SPEC = 'tests/e2e/expr.spec.ts';
const REPOSITORY = JSON.stringify({ pages: [{ name: 'P', elements: [{ elementName: 'title', selector: { css: '#t' } }, { elementName: 'name', selector: { css: '#n' } }] }] });
const FIXTURES = `import { test as base, expect } from '@playwright/test';
import { baseFixture } from '@civitas-cerebrum/element-interactions';
export const test = baseFixture(base, 'tests/e2e/page-repository.json', { timeout: 1000 });
export { expect };
`;
const CONFIG = "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: 'tests/e2e', workers: 1, retries: 0, timeout: 20000, expect: { timeout: 1000 }, reporter: 'list' });\n";
const HTML = '<span id="src">Ready</span><h1 id="t" data-state="Ready">Ready</h1><input id="n" value="Ready">';
const CASES = [
  ['a raw text', "await expect(page.locator('#t')).toHaveText(expected);"],
  ['a raw attribute', "await expect(page.locator('#t')).toHaveAttribute('data-state', expected);"],
  ['a read text', "expect(await page.locator('#t').textContent()).toBe(expected);"],
  ['a value', "expect((await page.locator('#t').getAttribute('data-state')) ?? '').toBe(expected);"],
  ['a Steps text', "await steps.verifyText('title', 'P', expected);"],
  ['a Steps input value', "await steps.verifyInputValue('name', 'P', expected);"],
  ['a Steps matcher text', "await steps.expect('title', 'P').text.toBe(expected);"],
];
const SPEC_TEXT = `import { test, expect } from './fixtures/base';\nconst HTML = ${JSON.stringify(HTML)};\n${CASES.map(([title, body], i) => `test('EXPR-000${i + 1} · ${title}', async ({ page, steps }) => {\n  await page.setContent(HTML);\n  const expected = (await page.locator('#src').textContent()) ?? '';\n  ${body}\n});\n`).join('')}`;

function project(spec) {
  const root = tempRoot();
  const files = { 'playwright.config.ts': CONFIG, 'package.json': '{ "name": "expr", "private": true, "type": "module" }', 'tests/e2e/fixtures/base.ts': FIXTURES, 'tests/e2e/page-repository.json': REPOSITORY, [SPEC]: spec };
  for (const [rel, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); }
  symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'), 'junction');
  return root;
}
const recordOf = (root) => new Extractor({ root, read: (rel) => { try { return readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } } }).record(SPEC);
const checkOf = (t) => t.entries.filter((e) => e.type === 'check').at(-1);
const hasChromium = (() => {
  try { return spawnSync(process.execPath, ['-e', "process.exit(require('fs').existsSync(require('@playwright/test').chromium.executablePath())?0:1)"], { cwd: REPO, encoding: 'utf8' }).status === 0; } catch { return false; }
})();

test('a check on an expression known only at run time is seeded with a text no real value equals', () => {
  const root = project(SPEC_TEXT);
  try {
    const r = recordOf(root);
    const SEED = JSON.stringify('\u0000 seeded wrong expectation');
    assert.deepEqual(r.tests.map((t) => checkOf(t).bite && checkOf(t).bite.text), CASES.map(() => SEED));
    // a literal keeps its own seed; a run-time bound, an object and a negated retrying check stay unseeded
    const other = project(`import { test, expect } from './fixtures/base';
test('EXPR-0101 · literal', async ({ page }) => { await expect(page.locator('#t')).toHaveText('Ready'); });
test('EXPR-0102 · bound', async ({ page }) => { const n = (await page.locator('#t').count()) - 1; expect(await page.locator('#t').count()).toBeGreaterThan(n); });
test('EXPR-0103 · object', async ({ page }) => { const o = { a: (await page.locator('#t').textContent()) }; expect(o).toEqual({ a: o.a }); });
test('EXPR-0104 · negated', async ({ page }) => { const x = (await page.locator('#src').textContent()) ?? ''; await expect(page.locator('#t')).not.toHaveText(x + '!'); });
test('EXPR-0105 · a list of texts', async ({ page }) => { const names = await page.locator('ol li').allTextContents(); await expect(page.locator('ul li')).toHaveText(names); });
`);
    try {
      const o = recordOf(other).tests.map((t) => checkOf(t));
      assert.equal(o[0].bite.text, '"Ready (seeded wrong)"');
      assert.equal(o[1].bite, undefined);
      assert.equal(o[2].bite, undefined);
      assert.equal(o[3].bite, undefined);
      // a list read at run time is seeded as a list, so several elements fail as an assertion
      assert.equal(o[4].bite.text, JSON.stringify(['\u0000 seeded wrong expectation']));
    } finally { rmSync(other, { recursive: true, force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a circular oracle (the expected value read from the checked element) is not seeded, with the reason', () => {
  const circ = project(`import { test, expect } from './fixtures/base';
test('EXPR-0201 · raw, through a variable', async ({ page }) => { const v = await page.locator('#t').textContent(); await expect(page.locator('#t')).toHaveText(v); });
test('EXPR-0202 · a read checked against itself', async ({ page }) => { const v = await page.locator('#t').textContent(); expect(await page.locator('#t').textContent()).toBe(v); });
test('EXPR-0203 · Steps, through a variable', async ({ steps }) => { const v = await steps.getText('title', 'P'); await steps.verifyText('title', 'P', v); });
test('EXPR-0204 · inline', async ({ page }) => { await expect(page.locator('#t')).toHaveText(await page.locator('#t').textContent()); });
test('EXPR-0205 · another element is a genuine oracle', async ({ page }) => { const v = await page.locator('#src').textContent(); await expect(page.locator('#t')).toHaveText(v); });
test('EXPR-0206 · through a default', async ({ page }) => { const v = (await page.locator('#t').textContent()) ?? ''; await expect(page.locator('#t')).toHaveText(v); });
test('EXPR-0207 · through String()', async ({ page }) => { const v = String(await page.locator('#t').textContent()); await expect(page.locator('#t')).toHaveText(v); });
test('EXPR-0208 · another property is a genuine oracle', async ({ page }) => { const v = await page.locator('#t').getAttribute('data-state'); await expect(page.locator('#t')).toHaveText(v); });
test('EXPR-0209 · read before an action is a genuine oracle', async ({ page }) => { const v = await page.locator('#t').textContent(); await page.click('#go'); await expect(page.locator('#t')).toHaveText(v); });
test('EXPR-0210 · statements that are no action keep it circular', async ({ page }) => { const v = await page.locator('#t').textContent(); const other = await page.locator('#src').textContent(); const n = 1 + 1; await expect(page.locator('#t')).toHaveText(v); });
`);
  try {
    const cs = recordOf(circ).tests.map((t) => checkOf(t));
    for (const c of cs.slice(0, 4)) { assert.equal(c.bite, undefined, c.text); assert.equal(c.noSeed, 'circular oracle: expected value comes from the checked element', c.text); }
    assert.equal(cs[4].bite.text, JSON.stringify('\u0000 seeded wrong expectation'));
    for (const c of cs.slice(5, 7)) { assert.equal(c.bite, undefined, c.text); assert.equal(c.noSeed, 'circular oracle: expected value comes from the checked element', c.text); }
    { const c = cs[cs.length - 1]; assert.equal(c.bite, undefined, c.text); assert.equal(c.noSeed, 'circular oracle: expected value comes from the checked element', c.text); }
    for (const c of cs.slice(7, -1)) assert.equal(c.bite && c.bite.text, JSON.stringify('\u0000 seeded wrong expectation'), c.text);
  } finally { rmSync(circ, { recursive: true, force: true }); }
});

test('live: each expression seed turns its test red at the check', { skip: !hasChromium && 'no Playwright Chromium installed', timeout: 600000 }, () => {
  const root = project(SPEC_TEXT);
  try {
    const r = recordOf(root);
    const run = runSpec({ root, target: SPEC });
    const st = standings(r, run);
    assert.deepEqual(st.filter((s) => s.standing !== 'green'), [], `every test passes as written: ${run.error || ''}`);
    const res = biteCheck({ root, rel: SPEC, record: r, green: new Set(st.map((s) => s.key)), backupDir: path.join(root, '.seed-backup') });
    const bad = res.tests.filter((t) => !t.checks.some((c) => c.result === 'bites') || t.checks.some((c) => ['survives', 'red-elsewhere', 'no-result'].includes(c.result))).map((t) => `${t.title}: ${JSON.stringify(t.checks)}`);
    assert.deepEqual(bad, []);
    assert.equal(readFileSync(path.join(root, SPEC), 'utf8'), SPEC_TEXT, 'the spec is put back');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
