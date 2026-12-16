// compliance-refactor: a check that an element is gone (count 0) on a dialog that closes was seeded with a count of 1,
// which passes at once while the dialog is still closing, so the check "survived". A retrying count-0 check is seeded
// with a count nothing reaches (Number.MAX_SAFE_INTEGER, which the library takes), so it fails at the check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Extractor } from '../../cli/lib/compliance-refactor/extract.mjs';
import { biteCheck, runSpec, standings } from '../../cli/lib/compliance-refactor/live.mjs';
import { REPO, tempRoot } from './spec-lint-helpers.mjs';

const SPEC = 'tests/e2e/zero.spec.ts';
const REPOSITORY = JSON.stringify({ pages: [{ name: 'P', elements: [
  { elementName: 'dialog', selector: { css: '#dialog' } },
  { elementName: 'close', selector: { css: '#close' } },
] }] });
const FIXTURES = `import { test as base, expect } from '@playwright/test';
import { baseFixture } from '@civitas-cerebrum/element-interactions';
export const test = baseFixture(base, 'tests/e2e/page-repository.json', { timeout: 1500 });
export { expect };
`;
const CONFIG = "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: 'tests/e2e', workers: 1, retries: 0, timeout: 20000, expect: { timeout: 1500 }, reporter: 'list' });\n";
// the dialog closes 400 ms after the click, well inside the time the checks wait
const HTML = '<div id="dialog">Saved <button id="close">close</button></div><script>document.getElementById("close").onclick = () => setTimeout(() => document.getElementById("dialog").remove(), 400);</script>';
const CASES = [
  ['a raw count of 0', "await expect(page.locator('#dialog')).toHaveCount(0);"],
  ['a Steps count of 0', "await steps.expect('dialog', 'P').count.toBe(0);"],
  ['verifyCount exactly 0', "await steps.verifyCount('dialog', 'P', { exactly: 0 });"],
  ['a polled count of 0', "await expect.poll(() => page.locator('#dialog').count()).toBe(0);"],
];
const SPEC_TEXT = `import { test, expect } from './fixtures/base';\nconst HTML = ${JSON.stringify(HTML)};\n${CASES.map(([title, body], i) => `test('ZERO-000${i + 1} · ${title}', async ({ page, steps }) => {\n  await page.setContent(HTML);\n  await page.click('#close');\n  ${body}\n});\n`).join('')}`;

function project(spec) {
  const root = tempRoot();
  const files = { 'playwright.config.ts': CONFIG, 'package.json': '{ "name": "zero", "private": true, "type": "module" }', 'tests/e2e/fixtures/base.ts': FIXTURES, 'tests/e2e/page-repository.json': REPOSITORY, [SPEC]: spec };
  for (const [rel, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); }
  symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'), 'junction');
  return root;
}
const recordOf = (root) => new Extractor({ root, read: (rel) => { try { return readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } } }).record(SPEC);
const hasChromium = (() => {
  try { return spawnSync(process.execPath, ['-e', "process.exit(require('fs').existsSync(require('@playwright/test').chromium.executablePath())?0:1)"], { cwd: REPO, encoding: 'utf8' }).status === 0; } catch { return false; }
})();

test('a retrying count-0 check is seeded with a count nothing reaches', () => {
  const root = project(SPEC_TEXT);
  try {
    const r = recordOf(root);
    assert.deepEqual(r.tests.map((t) => t.entries.find((e) => e.type === 'check').bite.text), Array(CASES.length).fill('Number.MAX_SAFE_INTEGER'));
    // a negated count-0 check may be a wait and is not seeded; a count read once keeps the seed one more
    const more = project(`import { test, expect } from './fixtures/base';
test('ZERO-0101 · negated', async ({ page }) => { await expect(page.locator('#dialog')).not.toHaveCount(0); });
test('ZERO-0102 · negated matcher', async ({ steps }) => { await steps.expect('dialog', 'P').count.not.toBe(0); });
test('ZERO-0103 · read once', async ({ page }) => { expect(await page.locator('#dialog').count()).toBe(0); });
`);
    try {
      const b = recordOf(more).tests.map((t) => t.entries.find((e) => e.type === 'check').bite);
      assert.deepEqual([b[0], b[1], b[2] && b[2].text], [undefined, undefined, '1']);
    } finally { rmSync(more, { recursive: true, force: true }); }
    // a count of 2 keeps its seed one more
    const two = project(SPEC_TEXT.replace("toHaveCount(0)", 'toHaveCount(2)'));
    try { assert.equal(recordOf(two).tests[0].entries.find((e) => e.type === 'check').bite.text, '3'); } finally { rmSync(two, { recursive: true, force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live: a closing dialog\'s count-0 check seeds red at the check', { skip: !hasChromium && 'no Playwright Chromium installed', timeout: 600000 }, () => {
  const root = project(SPEC_TEXT);
  try {
    const r = recordOf(root);
    const run = runSpec({ root, target: SPEC });
    const st = standings(r, run);
    assert.deepEqual(st.filter((s) => s.standing !== 'green'), [], `every test passes as written: ${run.error || ''}`);
    const res = biteCheck({ root, rel: SPEC, record: r, green: new Set(st.map((s) => s.key)), backupDir: path.join(root, '.seed-backup') });
    assert.deepEqual(res.tests.map((t) => t.checks.map((c) => c.result)), Array(CASES.length).fill(['bites']));
    assert.equal(readFileSync(path.join(root, SPEC), 'utf8'), SPEC_TEXT, 'the spec is put back');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
