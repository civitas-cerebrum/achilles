// compliance-refactor: a check written with `.not` passes because its subject lacks what the matcher looks for, so
// a wrong expected value (a pattern that matches nothing, a text no page shows) leaves it passing and the seeded run
// stays green. A negated check on a value (read once, not retried) is seeded with the `.not` dropped. A negated check
// that retries (a locator, the page, a poll, a Step) is not seeded, with that reason: it may be a wait for a state to
// end, and dropping the negation passes at once while the state still lasts.
// The live tests run each seed with the real runner and require the test to go red at the check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Extractor } from '../../cli/lib/compliance-refactor/extract.mjs';
import { biteCheck, runSpec, standings } from '../../cli/lib/compliance-refactor/live.mjs';
import { REPO, tempRoot } from './spec-lint-helpers.mjs';

const SPEC = 'tests/e2e/neg.spec.ts';
const REPOSITORY = JSON.stringify({ pages: [{ name: 'TasksPage', elements: [
  { elementName: 'heading', selector: { css: "[data-testid='heading']" } },
  { elementName: 'gone', selector: { css: '#gone' } },
] }] });
const FIXTURES = `import { test as base, expect } from '@playwright/test';
import { baseFixture } from '@civitas-cerebrum/element-interactions';
export const test = baseFixture(base, 'tests/e2e/page-repository.json', { timeout: 1000 });
export { expect };
`;
const CONFIG = "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: 'tests/e2e', workers: 1, retries: 0, timeout: 20000, expect: { timeout: 1000 }, reporter: 'list' });\n";

// value checks: no page, no browser
const VALUES = `import { test, expect } from '@playwright/test';
const contract = () => ({ text: 'Employment contract for Qa Candidate, position Bartender' });
test('NEG-0001 · not.toMatch', async () => {
  const c = contract();
  expect(c.text, 'no placeholder is left unrendered').not.toMatch(/\\{(first_name|last_name|position)\\}/);
});
test('NEG-0002 · not.toContain on a string', async () => {
  expect(contract().text).not.toContain('{first_name}');
});
test('NEG-0003 · not.toBe on a number', async () => {
  expect(contract().text.length).not.toBe(3);
});
test('NEG-0004 · not.toEqual', async () => {
  expect(contract().text.split(' ').slice(0, 2)).not.toEqual(['contract', 'Employment']);
});
test('NEG-0005 · not.toStrictEqual', async () => {
  expect({ role: contract().text.split(' ').pop() }).not.toStrictEqual({ role: 'Cook' });
});
test('NEG-0006 · not.toBe on a boolean', async () => {
  expect(contract().text.startsWith('Employment')).not.toBe(false);
});
test('NEG-0007 · not.toBeNull', async () => {
  expect(contract().text).not.toBeNull();
});
test('NEG-0008 · a polled not.toBe', async () => {
  await expect.poll(() => contract().text.length, { timeout: 500 }).not.toBe(0);
});
test('NEG-0009 · resolves.not.toContain', async () => {
  await expect(Promise.resolve(contract().text)).resolves.not.toContain('{');
});
test('NEG-0010 · not.toContain on a list', async () => {
  expect(contract().text.split(' ')).not.toContain('{first_name}');
});
test('NEG-0011 · not.toHaveLength', async () => {
  expect(contract().text.split(' ')).not.toHaveLength(0);
});
test('NEG-0012 · a .not on its own line', async () => {
  expect(contract().text)
    .not
    .toMatch(/\\{\\w+\\}/);
});
test('NEG-0013 · a parenthesised expectation', async () => {
  (expect(contract().text)).not.toContain('{');
});
`;
// the page checks a seed may un-negate: values read once from the page
const SEEDED_PAGE = /a read with|a visibility read|a Steps visibility read/;
const WAITS = /can be a wait for a state to end/;
/** A negated check that retries is not seeded: every page check but the reads, and a poll. */
const retries = (spec, title) => (spec === PAGES ? !SEEDED_PAGE.test(title) : /polled/.test(title));

// locator, page and Steps checks: a page set from HTML
const HTML = "<title></title><h1 data-testid=\"heading\">Tasks</h1><input id=\"name\" value=\"Ann\"><a id=\"link\" class=\"btn primary\" href=\"/x\" style=\"color: rgb(255, 0, 0)\">go</a><div id=\"gone\" style=\"display:none\">x</div><input type=\"checkbox\" id=\"box\"><button id=\"off\" disabled>off</button><input id=\"ro\" readonly value=\"fixed\"><ul><li>a</li><li>b</li></ul><p id=\"far\" style=\"position:absolute;top:9000px\">far</p>";
const PAGE_TESTS = [
  ["not.toBeVisible", "await expect(page.locator('#gone')).not.toBeVisible();"],
  ["not.toBeHidden", "await expect(page.locator('h1')).not.toBeHidden();"],
  ["not.toBeAttached", "await expect(page.locator('#missing')).not.toBeAttached();"],
  ["not.toHaveText", "await expect(page.locator('h1')).not.toHaveText('Done');"],
  ["not.toHaveText with a pattern", "await expect(page.locator('h1')).not.toHaveText(/^Done/);"],
  ["not.toContainText", "await expect(page.locator('h1')).not.toContainText('Done');"],
  ["not.toHaveValue", "await expect(page.locator('#name')).not.toHaveValue('Bob');"],
  ["not.toHaveAttribute", "await expect(page.locator('#link')).not.toHaveAttribute('href', '/y');"],
  ["not.toHaveClass", "await expect(page.locator('#link')).not.toHaveClass('secondary');"],
  ["not.toHaveCSS", "await expect(page.locator('#link')).not.toHaveCSS('color', 'rgb(0, 0, 0)');"],
  ["not.toHaveCount", "await expect(page.locator('li')).not.toHaveCount(3);"],
  ["not.toBeChecked", "await expect(page.locator('#box')).not.toBeChecked();"],
  ["not.toBeEnabled", "await expect(page.locator('#off')).not.toBeEnabled();"],
  ["not.toBeDisabled", "await expect(page.locator('#name')).not.toBeDisabled();"],
  ["not.toBeEditable", "await expect(page.locator('#ro')).not.toBeEditable();"],
  ["not.toBeFocused", "await expect(page.locator('#name')).not.toBeFocused();"],
  ["not.toBeEmpty", "await expect(page.locator('h1')).not.toBeEmpty();"],
  ["not.toBeInViewport", "await expect(page.locator('#far')).not.toBeInViewport();"],
  ["not.toHaveURL", "await expect(page).not.toHaveURL(/tasks/);"],
  ["not.toHaveTitle", "await expect(page).not.toHaveTitle('Tasks');"],
  ["a read with not.toContain", "expect(await page.locator('h1').textContent()).not.toContain('Done');"],
  ["a visibility read with not.toBe", "expect(await page.locator('#gone').isVisible()).not.toBe(true);"],
  ["a Steps visibility read with not.toBe", "expect(await steps.isVisible('heading', 'TasksPage')).not.toBe(false);"],
  ["a Steps text matcher with .not", "await steps.expect('heading', 'TasksPage').text.not.toContain('Done');"],
  ["verifyPageNotContainsText", "await steps.verifyPageNotContainsText('Done');"],
  ["a Step with negated: true", "await steps.verifyPageHtmlContains('<b>Done</b>', { negated: true });"],
  ["a Step pattern with negated: true", "await steps.verifyPageHtmlMatches(/Done/, { negated: true, timeout: 1000 });"],
  ["a Step with negated: true held in a constant", "const ESCAPED = true;\n  await steps.verifyPageHtmlContains('<i>Done</i>', { negated: ESCAPED });"],
  ["a visibility read with toBeFalsy", "expect(await page.locator('#gone').isVisible()).toBeFalsy();"],
];
const PAGES = `import { test, expect } from './fixtures/base';
const HTML = ${JSON.stringify(HTML)};
${PAGE_TESTS.map(([title, body], i) => `test('NEG-${String(101 + i).padStart(4, '0')} · ${title}', async ({ page, steps }) => {\n  await page.setContent(HTML);\n  ${body}\n});\n`).join('')}`;

function project(spec) {
  const root = tempRoot();
  const files = { 'playwright.config.ts': CONFIG, 'package.json': '{ "name": "neg", "private": true, "type": "module" }', 'tests/e2e/fixtures/base.ts': FIXTURES, 'tests/e2e/page-repository.json': REPOSITORY, [SPEC]: spec };
  for (const [rel, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); }
  symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'), 'junction');
  return root;
}
const recordOf = (root) => new Extractor({ root, read: (rel) => { try { return readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } } }).record(SPEC);
const checksOf = (t) => t.entries.filter((e) => e.type === 'check');
/** The spec with one check's seed applied. */
const seeded = (text, bite) => text.slice(0, bite.start) + bite.text + text.slice(bite.end);

const hasChromium = (() => {
  try { return spawnSync(process.execPath, ['-e', "process.exit(require('fs').existsSync(require('@playwright/test').chromium.executablePath())?0:1)"], { cwd: REPO, encoding: 'utf8' }).status === 0; } catch { return false; }
})();

test('a negated value check is seeded by dropping its .not, on its own lines; a negated check that retries is not seeded, as it may be a wait', () => {
  for (const spec of [VALUES, PAGES]) {
    const root = project(spec);
    try {
      const r = recordOf(root);
      assert.equal(r.problems.length, 0, JSON.stringify(r.problems));
      for (const t of r.tests) {
        const cs = checksOf(t);
        assert.equal(cs.length, 1, `${t.title}: one check`);
        const c = cs[0];
        if (retries(spec, t.title)) {
          assert.equal(c.bite, undefined, `${t.title}: a retrying negated check is not seeded`);
          assert.match(c.noSeed, WAITS, t.title);
          continue;
        }
        assert.ok(c.bite, `${t.title}: the check is seeded`);
        const after = seeded(spec, c.bite).split('\n').slice(c.bite.line - 1, c.bite.endLine).join('\n');
        if (t.title.includes('toBeFalsy')) assert.match(after, /\)\.toBeTruthy\(\)/);
        else {
          assert.equal(c.bite.text, '', `${t.title}: the seed drops text`);
          assert.equal(spec.slice(c.bite.start, c.bite.end).replace(/\s+/g, ''), '.not', `${t.title}: the seed drops the .not`);
          assert.doesNotMatch(after, /\.not\b/, `${t.title}: no .not is left`);
        }
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('a negated check no seed can un-negate is not seeded, and says why', () => {
  const spec = "import { test, expect } from './fixtures/base';\ntest('NEG-0201 · kept in a variable', async () => {\n  const forbidden = expect('abc').not;\n  forbidden.toContain('z');\n});\ntest('NEG-0202 · negated by a variable', async ({ steps }) => {\n  await steps.verifyPageHtmlContains('<b>', { negated: process.env.ESCAPED !== '0' });\n});\ntest('NEG-0203 · options held in a constant', async ({ steps }) => {\n  const NOT = { negated: true };\n  await steps.verifyTextContains('heading', 'TasksPage', 'Done', NOT);\n});\n";
  const root = project(spec);
  try {
    const r = recordOf(root);
    const [kept, flag, constant] = r.tests.map((t) => checksOf(t)[0]);
    assert.equal(kept.bite, undefined);
    assert.match(kept.noSeed, /`\.not` is not written in the check call/);
    for (const c of [flag, constant]) { assert.equal(c.bite, undefined); assert.match(c.noSeed, WAITS); }
    // the seeded run carries the reason into the proof, and a test with nothing seeded is not shown
    const res = biteCheck({ root, rel: SPEC, record: r, green: new Set(r.tests.map((t) => t.key)), runner: 'false', backupDir: path.join(root, '.seed-backup') });
    assert.deepEqual(res.tests.map((t) => t.checks.map((c) => [c.result, c.what])), [[['not-seeded', kept.noSeed]], [['not-seeded', flag.noSeed]], [['not-seeded', constant.noSeed]]]);
    assert.equal(res.ok, true);
    assert.deepEqual(res.summary.notShown, r.tests.map((t) => t.key));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live: a negated check that waits out a state is not seeded, so a proof of it is not failed by a seed that passes at once', { skip: !hasChromium && 'no Playwright Chromium installed', timeout: 600000 }, () => {
  const spec = `import { test, expect } from './fixtures/base';
const HTML = '<div id="spin">loading</div><button id="b" disabled>go</button><p id="t">-</p><script>setTimeout(() => { document.getElementById("spin").style.display = "none"; document.getElementById("b").disabled = false; document.getElementById("t").textContent = "Ready"; }, 1500)</script>';
test('NEG-0301 · the spinner goes away, then the text is read', async ({ page }) => {
  await page.setContent(HTML);
  await expect(page.locator('#spin')).not.toBeVisible({ timeout: 5000 });
  await expect(page.locator('#b')).not.toBeDisabled();
  expect(await page.locator('#t').textContent()).toBe('Ready');
});
`;
  const root = project(spec);
  try {
    const r = recordOf(root);
    const st = standings(r, runSpec({ root, target: SPEC }));
    assert.deepEqual(st.map((s) => s.standing), ['green']);
    const res = biteCheck({ root, rel: SPEC, record: r, green: new Set(st.map((s) => s.key)), backupDir: path.join(root, '.seed-backup') });
    assert.deepEqual(res.tests[0].checks.map((c) => c.result), ['not-seeded', 'not-seeded', 'bites']);
    assert.match(res.tests[0].checks[0].what, WAITS);
    assert.equal(res.ok, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const [name, spec, skip] of [['value', VALUES, false], ['locator, page and Steps', PAGES, !hasChromium && 'no Playwright Chromium installed']]) {
  test(`live: each seeded negated ${name} check turns its test red at the check; the retrying ones are not seeded`, { skip, timeout: 600000 }, () => {
    const root = project(spec);
    try {
      const r = recordOf(root);
      const run = runSpec({ root, target: SPEC });
      const st = standings(r, run);
      assert.deepEqual(st.filter((s) => s.standing !== 'green'), [], `every test passes as written: ${run.error || ''}`);
      const res = biteCheck({ root, rel: SPEC, record: r, green: new Set(st.map((s) => s.key)), backupDir: path.join(root, '.seed-backup') });
      const want = (t) => (retries(spec, t.title) ? 'not-seeded' : 'bites');
      const bad = res.tests.filter((t) => t.checks.some((c) => c.result !== want(t)) || t.shown !== (want(t) === 'bites')).map((t) => `${t.title}: ${JSON.stringify(t.checks)}`);
      assert.deepEqual(bad, []);
      assert.equal(res.ok, true);
      assert.equal(readFileSync(path.join(root, SPEC), 'utf8'), spec, 'the spec is put back');
      assert.equal(existsSync(path.join(root, '.seed-backup', `${SPEC.replace(/[\\/]/g, '__')}.before-seeding`)), false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
