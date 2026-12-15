// compliance-refactor: a Steps attribute check (`steps.expect(el, page).attributes.toHaveKey('href')`), its `.not`
// form, and a check chained after another matcher (`.visible.toBeTrue().attributes.toHaveKey('href')`) were not
// recorded, so pin, compare and prove never saw them and a dropped or softened one passed. They are recorded now, as
// the same check as `toHaveAttribute(key)`, and seeded with a key the element does not have.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Extractor } from '../../cli/lib/compliance-refactor/extract.mjs';
import { compareRecords } from '../../cli/lib/compliance-refactor/compare.mjs';
import { biteCheck, runSpec, standings } from '../../cli/lib/compliance-refactor/live.mjs';
import { REPO, tempRoot } from './spec-lint-helpers.mjs';

const SPEC = 'tests/e2e/attr.spec.ts';
const REPOSITORY = JSON.stringify({ pages: [{ name: 'NavPage', elements: [
  { elementName: 'hiringLink', selector: { css: '#hiring' } },
  { elementName: 'plainText', selector: { css: '#plain' } },
] }] });
const FIXTURES = `import { test as base, expect } from '@playwright/test';
import { baseFixture } from '@civitas-cerebrum/element-interactions';
export const test = baseFixture(base, 'tests/e2e/page-repository.json', { timeout: 1000 });
export { expect };
`;
const CONFIG = "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: 'tests/e2e', workers: 1, retries: 0, timeout: 20000, expect: { timeout: 1000 }, reporter: 'list' });\n";
const HTML = '<a id="hiring" href="/hiring">Hiring</a><span id="plain">no link</span>';
const T = (title, body) => `test('${title}', async ({ page, steps }) => {\n  await page.setContent(${JSON.stringify(HTML)});\n  ${body}\n});\n`;
const head = "import { test, expect } from './fixtures/base';\n";

function project(spec) {
  const root = tempRoot();
  const files = { 'playwright.config.ts': CONFIG, 'package.json': '{ "name": "attr", "private": true, "type": "module" }', 'tests/e2e/fixtures/base.ts': FIXTURES, 'tests/e2e/page-repository.json': REPOSITORY, [SPEC]: spec };
  for (const [rel, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); }
  symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'), 'junction');
  return root;
}
const recordOf = (root) => new Extractor({ root, read: (rel) => { try { return readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } } }).record(SPEC);
const checksOf = (t) => t.entries.filter((e) => e.type === 'check');
const hasChromium = (() => {
  try { return spawnSync(process.execPath, ['-e', "process.exit(require('fs').existsSync(require('@playwright/test').chromium.executablePath())?0:1)"], { cwd: REPO, encoding: 'utf8' }).status === 0; } catch { return false; }
})();

const SPEC_TEXT = head
  + T('ATTR-0001 · the link has an href', "await steps.expect('hiringLink', 'NavPage').attributes.toHaveKey('href');")
  + T('ATTR-0002 · the link shows, then has an href', "await steps.expect('hiringLink', 'NavPage').visible.toBeTrue().attributes.toHaveKey('href');")
  + T('ATTR-0003 · the link shows, then its href is the list', "await steps.expect('hiringLink', 'NavPage').visible.toBeTrue().attributes.get('href').toBe('/hiring');")
  + T('ATTR-0004 · the text has no href', "await steps.expect('plainText', 'NavPage').visible.toBeTrue().not.attributes.toHaveKey('href');");

test('attribute checks are recorded, also after another matcher and under .not, as toHaveAttribute is', () => {
  const root = project(SPEC_TEXT);
  try {
    const r = recordOf(root);
    assert.equal(r.problems.length, 0, JSON.stringify(r.problems));
    const texts = r.tests.map((t) => checksOf(t).map((c) => c.text));
    assert.deepEqual(texts, [
      ['attribute:href? css=#hiring *'],
      ['visible== css=#hiring toBeTrue()', 'attribute:href? css=#hiring *'],
      ['visible== css=#hiring toBeTrue()', 'attribute:href== css=#hiring "/hiring"'],
      ['visible== css=#plain toBeTrue()', 'attribute:href!? css=#plain *'],
    ]);
    // the same check as the raw form, so a refactor from one to the other pairs
    const raw = project(head + T('ATTR-0001 · the link has an href', "await expect(page.locator('#hiring')).toHaveAttribute('href');"));
    try { assert.deepEqual(checksOf(recordOf(raw).tests[0]).map((c) => c.text), texts[0]); } finally { rmSync(raw, { recursive: true, force: true }); }
    // a key's seed is a key the element does not have; the negated check may be a wait and is not seeded
    assert.equal(checksOf(r.tests[0])[0].bite.text, '"href (seeded wrong)"');
    assert.equal(checksOf(r.tests[3])[1].bite, undefined);
    // a .throws() message and a matcher's own timeout are no action; css(property) keeps the chain; .not does not leak
    const more = project(head
      + T('ATTR-0101 · a check with its message', "await steps.expect('hiringLink', 'NavPage').attributes.get('href').toContain('/hir').throws('the link leads to hiring');")
      + T('ATTR-0102 · a matcher with its own timeout', "await steps.expect('hiringLink', 'NavPage').visible.timeout(500).toBeTrue();")
      + T('ATTR-0103 · a css check in a chain', "await steps.expect('hiringLink', 'NavPage').visible.toBeTrue().css('display').toBe('inline').attributes.toHaveKey('href');")
      + T('ATTR-0104 · a negation ends with its matcher', "await steps.expect('hiringLink', 'NavPage').not.text.toBe('Off').text.toBe('Hiring');")
      + T('ATTR-0105 · double negation', "await steps.on('hiringLink', 'NavPage').not.attributes.not.toHaveKey('href');"));
    try {
      const m = recordOf(more);
      assert.deepEqual(m.tests.map((t) => t.entries.filter((e) => e.type === 'action').length), [0, 0, 0, 0, 0]);
      assert.deepEqual(m.tests.map((t) => checksOf(t).map((c) => c.text)), [
        ['attribute:href~ css=#hiring "/hir"'],
        ['visible== css=#hiring toBeTrue()'],
        ['visible== css=#hiring toBeTrue()', 'css:display== css=#hiring "inline"', 'attribute:href? css=#hiring *'],
        ['text!== css=#hiring "Off"', 'text== css=#hiring "Hiring"'],
        ['attribute:href? css=#hiring *'],
      ]);
    } finally { rmSync(more, { recursive: true, force: true }); }
    // compare refuses a chained attribute check that is dropped
    const dropped = project(SPEC_TEXT.replace(".visible.toBeTrue().attributes.toHaveKey('href');", '.visible.toBeTrue();'));
    try {
      const cmp = compareRecords(r, recordOf(dropped), {});
      assert.ok(cmp.problems.some((p) => p.kind === 'check-dropped' && /attribute:href/.test(p.text)), JSON.stringify(cmp.problems));
    } finally { rmSync(dropped, { recursive: true, force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live: a seeded attribute check turns its test red at the check', { skip: !hasChromium && 'no Playwright Chromium installed', timeout: 600000 }, () => {
  const root = project(SPEC_TEXT);
  try {
    const r = recordOf(root);
    const run = runSpec({ root, target: SPEC });
    const st = standings(r, run);
    assert.deepEqual(st.filter((s) => s.standing !== 'green'), [], `every test passes as written: ${run.error || ''}`);
    const res = biteCheck({ root, rel: SPEC, record: r, green: new Set(st.map((s) => s.key)), backupDir: path.join(root, '.seed-backup') });
    const attr = res.tests.flatMap((t) => t.checks.filter((c) => /attribute:/.test(c.text)).map((c) => [t.key, c.result]));
    assert.deepEqual(attr, [['ATTR-0001', 'bites'], ['ATTR-0002', 'bites'], ['ATTR-0003', 'bites'], ['ATTR-0004', 'not-seeded']]);
    assert.equal(readFileSync(path.join(root, SPEC), 'utf8'), SPEC_TEXT, 'the spec is put back');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
