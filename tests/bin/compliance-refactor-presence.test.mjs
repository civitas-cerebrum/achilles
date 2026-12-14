// compliance-refactor: a presence check used to be seeded by swapping it for its opposite. For an element that shows
// only for a while (a success toast that closes itself) the opposite waits until the element is gone and passes, so
// the check "survived" and the proof failed with no way through. A presence check that finds its element by a text
// is now seeded by changing that text: it waits for an element that never shows and fails at the check. One with no
// text keeps the swap, and a swap that passes too is recorded as not seeded with the reason: the element came and
// went, which says nothing of the check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Extractor, TRANSIENT } from '../../cli/lib/compliance-refactor/extract.mjs';
import { biteCheck, runSpec, standings, transientClaims } from '../../cli/lib/compliance-refactor/live.mjs';
import { REPO, tempRoot } from './spec-lint-helpers.mjs';

const SPEC = 'tests/e2e/toast.spec.ts';
const REPOSITORY = JSON.stringify({ pages: [{ name: 'TasksPage', elements: [
  { elementName: 'heading', selector: { css: "[data-testid='heading']" } },
  { elementName: 'toast', selector: { css: '#toast' } },
  { elementName: 'save', selector: { css: '#save' } },
  { elementName: 'late', selector: { css: '#late' } },
] }] });
const FIXTURES = `import { test as base, expect } from '@playwright/test';
import { baseFixture } from '@civitas-cerebrum/element-interactions';
export const test = baseFixture(base, 'tests/e2e/page-repository.json', { timeout: 1000 });
export { expect };
`;
const CONFIG = "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: 'tests/e2e', workers: 1, retries: 0, timeout: 20000, expect: { timeout: 1000 }, reporter: 'list' });\n";
// a toast that shows on save and closes itself after 600 ms, well inside the 1000 ms the checks wait
const HTML = '<h1 data-testid="heading">Tasks</h1><button id="save">save</button><div id="toast" style="display:none">Template uploaded</div><div id="late" style="display:none">error</div><script>document.getElementById("save").onclick = () => { const t = document.getElementById("toast"); t.style.display = "block"; setTimeout(() => { t.style.display = "none"; }, 600); setTimeout(() => { document.getElementById("late").style.display = "block"; }, 300); };</script>';
const TESTS = [
  ['a toast found by its text', "await steps.verifyPresence('toast', 'TasksPage', { strategy: 'text', text: 'Template uploaded' });", 'bites'],
  ['a toast found by a text held in a constant', "const MSG = 'Template uploaded';\n  await steps.verifyPresence('toast', 'TasksPage', { strategy: 'text', text: MSG });", 'bites'],
  ['a fluent toast found by its text', "await steps.on('toast', 'TasksPage').byText('Template uploaded').verifyPresence();", 'bites'],
  ['a toast with no text', "await steps.verifyPresence('toast', 'TasksPage');", 'not-seeded'],
  ['a raw toast toBeVisible', "await expect(page.locator('#toast')).toBeVisible();", 'not-seeded'],
  ['a heading that stays', "await steps.verifyPresence('heading', 'TasksPage');", 'bites'],
  ['a toast found by options held in a constant', "const FOUND = { strategy: 'text' as const, text: 'Template uploaded' };\n  await steps.verifyPresence('toast', 'TasksPage', FOUND);", 'bites'],
  ['a fluent toast found by its text, checked visible', "await steps.on('toast', 'TasksPage').byText('Template uploaded').verifyState('visible');", 'bites'],
  ['a heading found by an attribute value', "await steps.verifyPresence('heading', 'TasksPage', { strategy: 'attribute', attribute: 'data-testid', value: 'heading' });", 'bites'],
  // a text no strategy reads is no finder: the check is swapped, and a heading that stays turns it red
  ['a heading with a text but no text strategy', "await steps.verifyPresence('heading', 'TasksPage', { text: 'Tasks' });", 'bites'],
  ['a heading with a value under the index strategy', "await steps.verifyPresence('heading', 'TasksPage', { strategy: 'index', index: 0, value: 'x' });", 'bites'],
  ['a heading under the attribute strategy with a text it ignores', "await steps.verifyPresence('heading', 'TasksPage', { strategy: 'attribute', attribute: 'data-testid', value: 'heading', text: 'zzz' });", 'bites'],
  // an absence that passed before the element showed is a weak check: its swap that passes still survives
  ['an absence checked before the element shows', "await steps.verifyAbsence('late', 'TasksPage');", 'survives'],
  ['a toast found by a text written as a shorthand', "const text = 'Template uploaded';\n  await steps.verifyPresence('toast', 'TasksPage', { strategy: 'text', text });", 'bites'],
  // first() and nth() reset the library's resolution options: the text no longer finds the element
  ['a fluent toast whose text first() sets aside', "await steps.on('toast', 'TasksPage').byText('Template uploaded').first().verifyPresence();", 'not-seeded'],
  ['a toast found by its value, the text left undefined', "await steps.verifyPresence('toast', 'TasksPage', { strategy: 'text', text: undefined, value: 'Template uploaded' });", 'bites'],
];
/** What the seed of each check is: the finder changed, or a swap for the opposite (transient for presence). */
const SEED = ['finder', 'finder', 'finder', 'transient', 'transient', 'transient', 'finder', 'finder', 'finder', 'transient', 'transient', 'finder', 'swap', 'finder', 'transient', 'finder'];
const SPEC_TEXT = `import { test, expect } from './fixtures/base';
const HTML = ${JSON.stringify(HTML)};
${TESTS.map(([title, body], i) => `test('TOAST-${String(1 + i).padStart(4, '0')} · ${title}', async ({ page, steps }) => {\n  await page.setContent(HTML);\n  await page.click('#save');\n  ${body}\n});\n`).join('')}`;

function project(spec) {
  const root = tempRoot();
  const files = { 'playwright.config.ts': CONFIG, 'package.json': '{ "name": "toast", "private": true, "type": "module" }', 'tests/e2e/fixtures/base.ts': FIXTURES, 'tests/e2e/page-repository.json': REPOSITORY, [SPEC]: spec };
  for (const [rel, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); }
  symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'), 'junction');
  return root;
}
const recordOf = (root) => new Extractor({ root, read: (rel) => { try { return readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } } }).record(SPEC);
const checksOf = (t) => t.entries.filter((e) => e.type === 'check');
const hasChromium = (() => {
  try { return spawnSync(process.execPath, ['-e', "process.exit(require('fs').existsSync(require('@playwright/test').chromium.executablePath())?0:1)"], { cwd: REPO, encoding: 'utf8' }).status === 0; } catch { return false; }
})();

test('a presence check found by a text is seeded by changing the text; one with no text is swapped for its opposite, marked transient', () => {
  const root = project(SPEC_TEXT);
  try {
    const r = recordOf(root);
    assert.equal(r.problems.length, 0, JSON.stringify(r.problems));
    for (const [i, t] of r.tests.entries()) {
      const [c] = checksOf(t);
      assert.ok(c && c.bite, `${t.title}: the check is seeded`);
      if (SEED[i] === 'finder') {
        assert.match(c.bite.text, /(Template uploaded|heading) \(seeded wrong\)/, t.title);
        assert.equal(c.bite.transient, undefined, t.title);
        assert.match(c.bite.what, /the text or attribute value the element is found by changed/, t.title);
      } else {
        assert.equal(c.bite.transient, SEED[i] === 'transient' ? true : undefined, t.title);
        assert.match(c.bite.text, /^(verifyAbsence|verifyPresence|toBeHidden|"hidden")$/, t.title);
      }
    }
    // an absence check is swapped for presence, not transient (an absence that passed before the element showed is
    // weak); changing a text would pass it at once
    const abs = project("import { test } from './fixtures/base';\ntest('TOAST-0101 · gone', async ({ steps }) => {\n  await steps.verifyAbsence('toast', 'TasksPage', { strategy: 'text', text: 'Template uploaded' });\n});\n");
    try {
      const [c] = checksOf(recordOf(abs).tests[0]);
      assert.equal(c.bite.text, 'verifyPresence');
      assert.equal(c.bite.transient, undefined);
    } finally { rmSync(abs, { recursive: true, force: true }); }
    // nth, last, random and byAttribute set a byText aside too; findByText finds; a spread after the text may reset it;
    // verifyState('hidden') is an absence, not transient
    const more = project(`import { test } from './fixtures/base';
${[
    "await steps.on('toast', 'TasksPage').byText('Template uploaded').nth(1).verifyPresence();",
    "await steps.on('toast', 'TasksPage').byText('Template uploaded').last().verifyPresence();",
    "await steps.on('toast', 'TasksPage').byText('Template uploaded').random().verifyPresence();",
    "await steps.on('toast', 'TasksPage').byText('Template uploaded').byAttribute('role', 'status').verifyPresence();",
    "await steps.on('toast', 'TasksPage').findByText('Template uploaded').verifyPresence();",
    "const OVR = {};\n  await steps.verifyPresence('toast', 'TasksPage', { strategy: 'text', text: 'Template uploaded', ...OVR });",
    "await steps.verifyState('toast', 'TasksPage', 'hidden');",
    "await steps.on('toast', 'TasksPage').byText('Template uploaded').selectVisible().verifyPresence();",
    "await steps.on('toast', 'TasksPage').findByText('Template uploaded').first().verifyPresence();",
    // a chain kept in a variable is shared with the steps before the check: its text is not changed
    "const toast = steps.on('toast', 'TasksPage').byText('Template uploaded');\n  await toast.verifyPresence();",
  ].map((body, i) => `test('TOAST-${String(201 + i).padStart(4, '0')} · more ${i}', async ({ steps }) => {\n  ${body}\n});\n`).join('')}`);
    try {
      const bites = recordOf(more).tests.map((t) => checksOf(t)[0].bite);
      assert.deepEqual(bites.map((b) => (b.transient ? 'transient' : /found by changed/.test(b.what) ? 'finder' : 'swap')), ['transient', 'transient', 'transient', 'transient', 'finder', 'transient', 'swap', 'transient', 'finder', 'transient']);
    } finally { rmSync(more, { recursive: true, force: true }); }
    // a negated Step is not seeded (it may be a wait for a state to end), text or no text
    const neg = project("import { test } from './fixtures/base';\ntest('TOAST-0102 · negated', async ({ steps }) => {\n  await steps.verifyPresence('toast', 'TasksPage', { strategy: 'text', text: 'Template uploaded', negated: true });\n});\n");
    try {
      const [c] = checksOf(recordOf(neg).tests[0]);
      assert.equal(c.bite, undefined);
      assert.match(c.noSeed, /can be a wait for a state to end/);
    } finally { rmSync(neg, { recursive: true, force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live: a toast check found by its text seeds red at the check; a swap that passes by waiting is not seeded, with the reason', { skip: !hasChromium && 'no Playwright Chromium installed', timeout: 600000 }, () => {
  const root = project(SPEC_TEXT);
  try {
    const r = recordOf(root);
    const run = runSpec({ root, target: SPEC });
    const st = standings(r, run);
    assert.deepEqual(st.filter((s) => s.standing !== 'green'), [], `every test passes as written: ${run.error || ''}`);
    const res = biteCheck({ root, rel: SPEC, record: r, green: new Set(st.map((s) => s.key)), backupDir: path.join(root, '.seed-backup') });
    assert.deepEqual(res.tests.map((t) => [t.title, t.checks.map((c) => c.result)]), TESTS.map(([title, , want], i) => [`TOAST-${String(1 + i).padStart(4, '0')} · ${title}`, [want]]));
    for (const t of res.tests) for (const c of t.checks) if (c.result === 'not-seeded') assert.equal(c.what, TRANSIENT);
    // the racy absence fails the proof; the toasts with no text are not shown, so prove asks for an unseeded claim
    assert.equal(res.ok, false);
    assert.deepEqual(res.summary.notShown.map((k) => r.tests.find((t) => t.key === k).title), TESTS.filter(([, , w]) => w !== 'bites').map(([title], i) => title).map((title) => `TOAST-${String(TESTS.findIndex(([x]) => x === title) + 1).padStart(4, '0')} · ${title}`));
    assert.equal(readFileSync(path.join(root, SPEC), 'utf8'), SPEC_TEXT, 'the spec is put back');
    // each transient survivor needs its own claim, also in a test another check turned red
    const transients = res.tests.flatMap((t) => t.checks.filter((c) => c.transient).map((c) => ({ test: t.key, line: c.line })));
    assert.equal(transients.length, TESTS.filter(([, , w], i) => w === 'not-seeded').length);
    const green = new Set(r.tests.map((t) => t.key));
    assert.equal(transientClaims(res, green, {}).failures.length, transients.length);
    const claims = { unseeded: transients.map((x) => ({ ...x, reason: 'the success toast closes itself after a few seconds' })) };
    const ok = transientClaims(res, green, claims);
    assert.deepEqual([ok.failures, ok.waived.length], [[], transients.length]);
    // a claim for the test but not the line, or with no reason, does not cover it
    assert.equal(transientClaims(res, green, { unseeded: transients.map((x) => ({ test: x.test, reason: 'the success toast closes itself' })) }).failures.length, transients.length);
    assert.equal(transientClaims(res, green, { unseeded: transients.map((x) => ({ ...x, reason: 'toast' })) }).failures.length, transients.length);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
