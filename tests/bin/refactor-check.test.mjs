// achilles-refactor-check, unit level: what the assertion record reads from code, what the comparison accepts
// and refuses, and what the plan check refuses. The replay on a whole project is refactor-suite.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Extractor, canonSelector, normCss, stripId } from '../../cli/lib/refactor-check/extract.mjs';
import { compareRecords } from '../../cli/lib/refactor-check/compare.mjs';
import { buildLedger } from '../../cli/lib/refactor-check/ledger.mjs';
import { checkPlan } from '../../cli/lib/refactor-check/plan.mjs';
import { REPO } from './spec-lint-helpers.mjs';

const REPOSITORY = JSON.stringify({ pages: [{ name: 'CartPage', elements: [
  { elementName: 'total', selector: { css: "[data-testid='total']" } },
  { elementName: 'rows', selector: { css: '.row' }, list: true },
  { elementName: 'pay', selector: { css: '#pay' } },
  { elementName: 'coupon', selector: { css: "[data-testid='coupon']" } },
  { elementName: 'banner', selector: { css: '.banner' } },
] }] });
const FIXTURES = `import { test as base, expect } from '@playwright/test';
import { baseFixture } from '@civitas-cerebrum/element-interactions';
export const test = baseFixture(base, 'tests/e2e/page-repository.json', { timeout: 1000 });
export { expect };
`;
const HEAD = "import { test, expect } from './fixtures/base';\n";

/** The record of `spec` in a project made of `files` (the fixtures module and the repository are added). */
function record(spec, files = {}) {
  const all = { 'tests/e2e/fixtures/base.ts': FIXTURES, 'tests/e2e/page-repository.json': REPOSITORY, 'tests/e2e/a.spec.ts': spec.startsWith('import') ? spec : HEAD + spec, ...files };
  const x = new Extractor({ root: REPO, read: (rel) => all[rel] ?? null });
  return x.record('tests/e2e/a.spec.ts');
}
const lines = (r, key = null) => (key ? r.tests.find((t) => t.key === key) : r.tests[0]).entries.map((e) => `${e.type === 'check' ? e.text : e.type === 'action' ? `${e.kind}${e.target ? ` ${e.target}` : ''}${e.value !== null && e.value !== undefined ? ` ${e.value}` : ''}` : e.text}${e.guards.length ? ` [${e.guards.join(',')}]` : ''}${e.via.length ? ` via ${e.via.join('>')}` : ''}`);
const cmp = (before, after, opts = {}, files = {}) => compareRecords(record(before, files.before || files), record(after, files.after || files), opts);
const kinds = (r) => r.problems.map((p) => p.kind).sort();
const T = (body, title = 'CRT-0001 · the total is shown', args = '{ page, steps }') => `test('${title}', async (${args}) => {\n${body}\n});\n`;

test('selectors: one canonical form', () => {
  assert.equal(normCss('[data-testid="a"]  >  .b'), "[data-testid='a'] > .b");
  assert.equal(canonSelector('[data-testid=a]'), "css=[data-testid='a']");
  assert.equal(canonSelector('//div[@id="x"]'), 'xpath=//div[@id="x"]');
  assert.equal(stripId('CRT-0001 · The total   is shown @smoke'), 'the total is shown');
});

test('record: a raw test and its Steps rewrite read the same', () => {
  const raw = record(T(`  await page.goto('/cart');
  await page.locator('[data-testid="coupon"]').fill('SAVE10');
  await page.click('#pay');
  await expect(page.locator('[data-testid="total"]')).toHaveText('12.00');
  await expect(page.locator('.row')).toHaveCount(2);
  expect(await page.locator('.banner').isVisible()).toBe(false);`));
  const steps = record(T(`  await steps.navigateTo('/cart');
  await steps.fill('coupon', 'CartPage', 'SAVE10');
  await steps.click('pay', 'CartPage');
  await steps.verifyText('total', 'CartPage', '12.00');
  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });
  await steps.verifyAbsence('banner', 'CartPage');`));
  assert.deepEqual(lines(raw), lines(steps));
  assert.deepEqual(lines(raw), [
    'navigateTo "/cart"', "fill css=[data-testid='coupon'] \"SAVE10\"", 'click css=#pay',
    "text== css=[data-testid='total'] \"12.00\"", 'count== css=.row 2', 'presence? css=.banner "hidden"',
  ]);
  assert.equal(raw.tests[0].key, 'CRT-0001');
});

test('record: what runs under a branch, a catch, a loop it cannot unroll, a soft or optional step is conditional', () => {
  const r = record(T(`  if (await page.locator('.banner').isVisible()) {
    await page.locator('.banner').click();
  }
  await page.locator('#pay').click().catch(() => false);
  try { await expect(page.locator('.row')).toHaveCount(1); } catch (e) { console.log(e); }
  for (const row of await page.locator('.row').all()) { await row.click(); }
  await expect.soft(page.locator('#pay')).toBeVisible();
  await steps.click('pay', 'CartPage', { optional: true });
  await steps.clickIfPresent('banner', 'CartPage');
  await page.waitForTimeout(500);`));
  assert.deepEqual(lines(r), [
    'click css=.banner [branch]', 'click css=#pay [catch]', 'count== css=.row 1 [try]', 'click css=.row [loop]',
    'presence? css=#pay "visible" [soft]', 'click css=#pay [optional]', 'click css=.banner [optional]', 'fixed wait 500 ms',
  ]);
});

test('record: a loop over a literal list is unrolled, constants are resolved, templates joined', () => {
  const r = record(`${HEAD}const NAMES = ['a', 'b'];\nconst ROUTE = '/cart';\n${T(`  await page.goto(\`\${ROUTE}?x=1\`);
  for (const n of NAMES) {
    await page.locator('[data-testid="coupon"]').fill(n);
  }
  ['x', 'y'].forEach((v) => { expect(v).toBe(v); });`)}`);
  assert.deepEqual(lines(r).slice(0, 3), ['navigateTo "/cart?x=1"', "fill css=[data-testid='coupon'] \"a\"", "fill css=[data-testid='coupon'] \"b\""]);
});

test('record: helpers, imported verbs, page objects, hooks and fixtures are followed, and say where an entry came from', () => {
  const files = {
    'tests/e2e/flows/cart.ts': `export async function applyCoupon(steps, code) {\n  await steps.fill('coupon', 'CartPage', code);\n  await steps.click('pay', 'CartPage');\n}\n`,
    'tests/e2e/pages/CartPo.ts': `export class CartPo {\n  constructor(private page) { this.total = page.locator('[data-testid="total"]'); }\n  get rows() { return this.page.locator('.row'); }\n  async expectTotal(v) { await expect(this.total).toHaveText(v); }\n}\nimport { expect } from '@playwright/test';\n`,
    'tests/e2e/fixtures/base.ts': `${FIXTURES.replace('export const test = ', 'const withRepo = ')}export const test = withRepo.extend({\n  cart: async ({ steps }, use) => {\n    await steps.navigateTo('/cart');\n    await use({ open: true });\n    await steps.click('banner', 'CartPage');\n  },\n});\n`,
  };
  const r = record(`import { test, expect } from './fixtures/base';
import { applyCoupon } from './flows/cart';
import { CartPo } from './pages/CartPo';
test.beforeEach(async ({ steps }) => { await steps.refresh(); });
async function local(page) { await page.locator('#pay').hover(); }
test('CRT-0002 · coupon', async ({ page, steps, cart }) => {
  const po = new CartPo(page);
  await applyCoupon(steps, 'SAVE10');
  await local(page);
  await po.expectTotal('12.00');
  await expect(po.rows).toHaveCount(2);
});
`, files);
  assert.deepEqual(lines(r), [
    'navigateTo "/cart" via fixture:cart', 'refresh via beforeEach',
    "fill css=[data-testid='coupon'] \"SAVE10\" via applyCoupon", 'click css=#pay via applyCoupon', 'hover css=#pay via local',
    "text== css=[data-testid='total'] \"12.00\" via CartPo.expectTotal", 'count== css=.row 2',
    'click css=.banner via fixture:cart',
  ]);
  assert.deepEqual(r.helpers.applyCoupon, { file: 'tests/e2e/flows/cart.ts', tests: 1 });
  assert.equal(r.helpers.local.file, 'tests/e2e/a.spec.ts');
});

test('record: modifiers, tags, generated tests and unreadable files are named', () => {
  const r = record(`${HEAD}for (const c of ['eur', 'usd']) {\n  test(\`total in \${c}\`, async ({ steps }) => { await steps.verifyText('total', 'CartPage', c); });\n}
test.fixme('CRT-0003 · later @flaky', async ({ steps }) => { await steps.verifyPresence('pay', 'CartPage'); });
test('CRT-0004 · skips', { tag: ['@known-defect'] }, async ({ steps }) => { test.skip(process.env.CI === '1', 'not on CI'); await steps.verifyPresence('pay', 'CartPage'); });
`);
  assert.equal(r.tests[0].generated, true);
  assert.deepEqual(r.tests[1].modifiers, ['fixme']);
  assert.deepEqual(r.tests[1].tags, ['@flaky']);
  assert.deepEqual(r.tests[2].modifiers, ['skip-if']);
  assert.deepEqual(r.tests[2].tags, ['@known-defect']);
  assert.equal(record('import { test } from "./fixtures/base";\ntest(').problems[0].kind, 'unparsable');
});

test('record: only a literal expectation in the test body can be seeded', () => {
  const r = record(`${HEAD}const TOTAL = '12.00';\n${T(`  await steps.verifyText('total', 'CartPage', '12.00');
  await steps.verifyText('total', 'CartPage', TOTAL);
  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });
  await steps.verifyPresence('pay', 'CartPage');
  if (process.env.X) await steps.verifyText('total', 'CartPage', '1');`)}`);
  const c = r.tests[0].entries;
  assert.deepEqual(c.map((e) => !!e.bite), [true, false, true, true, false]);
  assert.equal(c[0].bite.text, '"12.00 (seeded wrong)"');
  assert.equal(c[2].bite.text, '3');
  assert.equal(c[3].bite.text, 'verifyAbsence');
  assert.equal(c[1].expected, '"12.00"'); // resolved through the constant, compared like the literal
});

const BEFORE = T(`  await page.goto('/cart');
  await page.locator('[data-testid="coupon"]').fill('SAVE10');
  await page.locator('#pay').click();
  await expect(page.locator('[data-testid="total"]')).toHaveText('12.00');
  await expect(page.locator('.row')).toHaveCount(2);`);
const after = (checks, acts = `  await steps.navigateTo('/cart');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.click('pay', 'CartPage');`) => T(`${acts}\n${checks}`);
const GOOD = `  await steps.verifyText('total', 'CartPage', '12.00');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`;

test('compare: an equal rewrite passes; an addition is named, not refused', () => {
  const r = cmp(BEFORE, after(`${GOOD}\n  await steps.verifyPresence('pay', 'CartPage');`));
  assert.equal(r.ok, true);
  assert.equal(r.summary.matched, 2);
  assert.deepEqual(r.tests[0].added, ['presence? css=#pay "visible"']);
});

test('compare: a dropped, softened, vaguer or changed check is refused', () => {
  assert.deepEqual(kinds(cmp(BEFORE, after(`  await steps.verifyText('total', 'CartPage', '12.00');`))), ['check-dropped']);
  assert.deepEqual(kinds(cmp(BEFORE, after(`  await steps.verifyTextContains('total', 'CartPage', '12');\n  await steps.verifyCount('rows', 'CartPage', { greaterThan: 0 });`))), ['check-softened', 'check-softened']);
  assert.deepEqual(kinds(cmp(BEFORE, after(`  await steps.verifyText('total', 'CartPage');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`))), ['check-softened']);
  assert.deepEqual(kinds(cmp(BEFORE, after(`  await steps.verifyPresence('total', 'CartPage');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`))), ['check-softened']);
  assert.deepEqual(kinds(cmp(BEFORE, after(`  await steps.verifyText('total', 'CartPage', '13.00');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`))), ['check-changed']);
  assert.deepEqual(kinds(cmp(BEFORE, after(`  await steps.verifyText('pay', 'CartPage', '12.00');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`))), ['check-dropped']);
});

test('compare: a stronger check passes and is named', () => {
  const r = cmp(T(`  await expect(page.locator('[data-testid="total"]')).toContainText('12.00');\n  expect(await page.locator('.row').count()).toBeGreaterThan(1);`), T(`  await steps.verifyText('total', 'CartPage', '12.00');\n  await steps.verifyCount('rows', 'CartPage', { greaterThan: 1 });`));
  assert.equal(r.ok, true);
  assert.equal(r.summary.strengthened, 1);
});

test('compare: a check or action that became conditional, in the test or in a verb, is refused', () => {
  assert.deepEqual(kinds(cmp(BEFORE, after(`  if (await steps.isVisible('total', 'CartPage')) await steps.verifyText('total', 'CartPage', '12.00');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`))), ['check-now-conditional']);
  assert.deepEqual(kinds(cmp(BEFORE, after(`  await steps.verifyText('total', 'CartPage', '12.00').catch(() => {});\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`))), ['check-now-conditional']);
  const verb = { 'tests/e2e/flows/pay.ts': `export async function payIfShown(steps) {\n  if (await steps.isVisible('pay', 'CartPage')) {\n    await steps.click('pay', 'CartPage');\n    await steps.verifyText('total', 'CartPage', '12.00');\n  }\n}\n` };
  const hidden = `import { test } from './fixtures/base';\nimport { payIfShown } from './flows/pay';\n${T(`  await steps.navigateTo('/cart');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await payIfShown(steps);\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`)}`;
  assert.deepEqual(kinds(cmp(BEFORE, hidden, {}, verb)), ['action-now-conditional', 'check-now-conditional']);
});

test('compare: a check that left the test body for a verb is refused, even unconditional', () => {
  const verb = { 'tests/e2e/flows/pay.ts': `export async function payAndCheck(steps) {\n  await steps.click('pay', 'CartPage');\n  await steps.verifyText('total', 'CartPage', '12.00');\n}\n` };
  const moved = `import { test } from './fixtures/base';\nimport { payAndCheck } from './flows/pay';\n${T(`  await steps.navigateTo('/cart');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await payAndCheck(steps);\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`)}`;
  assert.deepEqual(kinds(cmp(BEFORE, moved, {}, verb)), ['check-moved']);
});

test('compare: a check moved before the action it followed is refused', () => {
  const r = cmp(BEFORE, T(`  await steps.navigateTo('/cart');\n  await steps.verifyText('total', 'CartPage', '12.00');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.click('pay', 'CartPage');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`));
  assert.deepEqual(kinds(r), ['check-reordered']);
});

test('compare: an unconditional action that went missing needs a claim; a conditional one is listed for review', () => {
  const noFill = after(GOOD, `  await steps.navigateTo('/cart');\n  await steps.click('pay', 'CartPage');`);
  assert.deepEqual(kinds(cmp(BEFORE, noFill)), ['action-dropped']);
  const claimed = cmp(BEFORE, noFill, { claims: { actions: [{ test: 'CRT-0001', dropped: "fill css=[data-testid='coupon'] \"SAVE10\"", reason: 'the coupon field is prefilled now' }] } });
  assert.equal(claimed.ok, true);
  assert.deepEqual(claimed.review.map((v) => v.kind), ['action-dropped-claim']);
  const branchy = T(`  await page.goto('/cart');\n  if (await page.locator('.banner').isVisible()) await page.locator('.banner').click();\n  await expect(page.locator('[data-testid="total"]')).toHaveText('12.00');`);
  const flat = cmp(branchy, T(`  await steps.navigateTo('/cart');\n  await steps.verifyText('total', 'CartPage', '12.00');`));
  assert.equal(flat.ok, true);
  assert.deepEqual(flat.review.map((v) => v.kind), ['conditional-action-dropped']);
});

test('compare: tests are neither dropped, merged, skipped, tagged nor generated', () => {
  const two = `${T(`  await steps.verifyText('total', 'CartPage', '1');`, 'CRT-0001 · one')}${T(`  await steps.verifyText('total', 'CartPage', '2');`, 'CRT-0002 · two')}`;
  const one = T(`  await steps.verifyText('total', 'CartPage', '1');\n  await steps.verifyText('total', 'CartPage', '2');`, 'CRT-0001 · one and two');
  assert.deepEqual(kinds(cmp(two, one)), ['test-dropped']);
  assert.deepEqual(kinds(cmp(two, one, { claims: { tests: [{ from: 'CRT-0001', to: ['CRT-0001'] }, { from: 'CRT-0002', to: ['CRT-0001'] }] } })), ['test-dropped', 'tests-merged']);
  assert.deepEqual(kinds(cmp(two, two.replace("test('CRT-0002", "test.skip('CRT-0002"))), ['test-disabled']);
  assert.deepEqual(kinds(cmp(two, two.replace("'CRT-0002 · two', async", "'CRT-0002 · two', { tag: ['@known-defect'] }, async"))), ['test-requalified']);
  assert.deepEqual(kinds(cmp(two, two.replace("await steps.verifyText('total', 'CartPage', '2');", "test.fail(); await steps.verifyText('total', 'CartPage', '2');"))), ['test-disabled']);
  assert.deepEqual(kinds(cmp(two, `${HEAD}test.describe.configure({ retries: 2 });\n${two}`)), ['test-disabled', 'test-disabled']);
});

test('compare: a test with no id is matched by its title; a generated test is split by claim', () => {
  const legacy = T(`  await expect(page.locator('[data-testid="total"]')).toHaveText('1');`, 'the total is shown');
  assert.equal(cmp(legacy, T(`  await steps.verifyText('total', 'CartPage', '1');`, 'CRT-0009 · the total is shown')).ok, true);
  const gen = `${HEAD}for (const c of ['eur', 'usd']) {\n  test(\`total in \${c}\`, async ({ page }) => { await expect(page.locator('[data-testid="total"]')).toHaveText(c); });\n}\n`;
  const split = `${T(`  await steps.verifyText('total', 'CartPage', 'eur');`, 'CRT-0010 · total in eur')}${T(`  await steps.verifyText('total', 'CartPage', 'usd');`, 'CRT-0011 · total in usd')}`;
  assert.deepEqual(kinds(cmp(gen, split)), ['test-dropped']);
  const r = cmp(gen, split, { claims: { tests: [{ from: 'title:total in ${}', to: ['CRT-0010', 'CRT-0011'], reason: 'one test per currency' }], checks: [{ test: 'title:total in ${}', before: "text== css=[data-testid='total'] expr:c", after: ["text== css=[data-testid='total'] \"eur\"", "text== css=[data-testid='total'] \"usd\""], reason: 'the loop variable took these two values' }] } });
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  assert.deepEqual(r.review.map((v) => v.kind).sort(), ['check-claim', 'generated-test', 'test-split']);
});

test('compare: a selector claim bridges an old selector and a repository entry; a check claim never excuses what the code shows', () => {
  const old = T(`  await expect(page.locator('.cart-total')).toHaveText('12.00');`);
  const neu = T(`  await steps.verifyText('total', 'CartPage', '12.00');`);
  assert.deepEqual(kinds(cmp(old, neu)), ['check-dropped']);
  const claims = { targets: [{ from: 'css=.cart-total', to: 'CartPage.total', reason: 'same element' }] };
  const ok = compareRecords(record(old), record(neu), { claims, resolveRef: (ref) => (ref === 'CartPage.total' ? "css=[data-testid='total']" : null) });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.claims.used, [{ kind: 'target', from: 'css=.cart-total', to: 'CartPage.total', reason: 'same element' }]);
  // softening by claim: both sides are readable, so the claim is refused
  const soft = cmp(BEFORE, after(`  await steps.verifyTextContains('total', 'CartPage', '12');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`), { claims: { checks: [{ test: 'CRT-0001', before: "text== css=[data-testid='total'] \"12.00\"", after: ["text~ css=[data-testid='total'] \"12\""], reason: 'close enough' }] } });
  assert.deepEqual(kinds(soft), ['check-softened']);
  // a readable check claimed onto an unreadable one: refused, the expected value has to be readable
  const hidden = cmp(BEFORE, after(`  await steps.verifyText('total', 'CartPage', process.env.TOTAL);\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`), { claims: { checks: [{ test: 'CRT-0001', before: "text== css=[data-testid='total'] \"12.00\"", after: ["text== css=[data-testid='total'] expr:process.env.TOTAL"], reason: 'the total comes from the environment now' }] } });
  assert.deepEqual(kinds(hidden), ['claim-refused']);
  const dropped = cmp(BEFORE, after(`  await steps.verifyPresence('pay', 'CartPage');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`), { claims: { checks: [{ test: 'CRT-0001', before: "text== css=[data-testid='total'] \"12.00\"", after: ['presence? css=#pay "visible"'], reason: 'the button shows the total' }] } });
  assert.deepEqual(kinds(dropped), ['claim-refused']);
});

test('compare: with the plan, a helper the plan lacks, a single-use helper and an undeclared branch are refused', () => {
  const files = { 'tests/e2e/flows/cart.ts': `export async function fillCoupon(steps, code) {\n  await steps.fill('coupon', 'CartPage', code);\n}\nexport async function maybePay(steps) {\n  if (await steps.isVisible('banner', 'CartPage')) await steps.click('banner', 'CartPage');\n  await steps.click('pay', 'CartPage');\n}\n` };
  const withVerb = `import { test } from './fixtures/base';\nimport { fillCoupon } from './flows/cart';\n${T(`  await steps.navigateTo('/cart');\n  await fillCoupon(steps, 'SAVE10');\n  await steps.click('pay', 'CartPage');\n${GOOD}`)}`;
  const plan = (shared) => ({ shared });
  assert.deepEqual(kinds(cmp(BEFORE, withVerb, { plan: plan([]) }, files)), ['unplanned-helper']);
  assert.equal(cmp(BEFORE, withVerb, { plan: plan([{ kind: 'verb', name: 'fillCoupon' }]) }, files).ok, true);
  const local = `${HEAD}async function fillIt(steps) { await steps.fill('coupon', 'CartPage', 'SAVE10'); }\n${T(`  await steps.navigateTo('/cart');\n  await fillIt(steps);\n  await steps.click('pay', 'CartPage');\n${GOOD}`)}`;
  assert.deepEqual(kinds(cmp(BEFORE, local, { plan: plan([]) })), ['single-use-helper']);
  const branchy = `import { test } from './fixtures/base';\nimport { maybePay } from './flows/cart';\n${T(`  await steps.navigateTo('/cart');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await maybePay(steps);\n${GOOD}`)}`;
  assert.deepEqual(kinds(cmp(BEFORE, branchy, { plan: plan([{ kind: 'verb', name: 'maybePay', holds: null }]) }, files)), ['undeclared-branch']);
  assert.equal(cmp(BEFORE, branchy, { plan: plan([{ kind: 'verb', name: 'maybePay', holds: 'branch' }]) }, files).ok, true);
});

// ── the ledger and the plan ──

const SPEC = (n, extra = '') => `${HEAD}test('CRT-000${n} · t${n}', async ({ page }) => {\n  await page.goto('/cart');\n  await page.locator('[data-testid="coupon"]').fill('C${n}');\n  await page.locator('#pay').click();\n${extra}  await expect(page.locator('[data-testid="total"]')).toHaveText('${n}');\n});\n`;
function ledgerOf(specs) {
  const all = { 'tests/e2e/fixtures/base.ts': FIXTURES, 'tests/e2e/page-repository.json': REPOSITORY, ...specs };
  const x = new Extractor({ root: REPO, read: (rel) => all[rel] ?? null });
  return buildLedger(Object.keys(specs).map((f) => x.record(f)), { repository: x.repository(null) });
}

test('ledger: shared step sequences, inline selectors and near-duplicate tests are found', () => {
  const l = ledgerOf({ 'tests/e2e/a.spec.ts': SPEC(1), 'tests/e2e/b.spec.ts': SPEC(2, "  await page.locator('.promo').click();\n"), 'tests/e2e/c.spec.ts': SPEC(1).replace('CRT-0001 · t1', 'CRT-0003 · t1 again') });
  assert.deepEqual(l.summary, { files: 3, tests: 3, sequences: 1, inlineSelectors: 4, nearDuplicates: 1 });
  assert.deepEqual(l.repeats.sequences[0].steps, ['navigateTo "/cart"', "fill css=[data-testid='coupon']", 'click css=#pay']);
  assert.equal(l.repeats.sequences[0].tests, 3);
  assert.equal(l.repeats.sequences[0].setup, true);
  assert.equal(l.repeats.selectors.find((s) => s.selector === 'css=#pay').repository, 'CartPage.pay');
  assert.equal(l.repeats.selectors.find((s) => s.selector === 'css=.promo').repository, null);
  assert.deepEqual([l.repeats.nearDuplicates[0].a.test, l.repeats.nearDuplicates[0].b.test], ['CRT-0001', 'CRT-0003']);
});

test('plan: a plan that takes every repeat passes; what a reader would refuse is refused', () => {
  const l = ledgerOf({ 'tests/e2e/a.spec.ts': SPEC(1), 'tests/e2e/b.spec.ts': SPEC(2), 'tests/e2e/c.spec.ts': SPEC(1).replace('CRT-0001 · t1', 'CRT-0003 · t1 again') });
  const users = [{ file: 'tests/e2e/a.spec.ts', tests: ['CRT-0001'] }, { file: 'tests/e2e/b.spec.ts', tests: ['CRT-0002'] }, { file: 'tests/e2e/c.spec.ts', tests: ['CRT-0003'] }];
  const good = {
    'refactor-plan-version': 1,
    shared: [{ id: 'V1', kind: 'verb', name: 'applyCoupon', home: 'tests/e2e/flows/cart.ts', replaces: ['S1'], usedBy: users, holds: null }],
    specs: ['a', 'b', 'c'].map((n, i) => ({ path: `tests/e2e/${n}.spec.ts`, order: i + 1, action: 'refactor', uses: ['V1'] })),
    nearDuplicates: [{ id: 'D1', decision: 'report' }], declined: [],
  };
  const found = (p) => checkPlan(p, l).findings.map((f) => f.kind).sort();
  assert.deepEqual(found(good), []);
  assert.deepEqual(found({ ...good, shared: [] }).filter((k) => k !== 'uses-unknown'), ['repeat-unaddressed']);
  assert.deepEqual(found({ ...good, shared: [{ ...good.shared[0], usedBy: [users[0]] }] }), ['single-use']);
  assert.deepEqual(found({ ...good, shared: [{ ...good.shared[0], usedBy: [...users, { file: 'tests/e2e/a.spec.ts', tests: ['CRT-0404'] }] }] }), ['user-not-in-repeat', 'user-unknown']);
  assert.deepEqual(found({ ...good, shared: [{ ...good.shared[0], name: 'CartPage', home: 'tests/e2e/pages/cart.ts' }] }), ['page-object']);
  assert.deepEqual(found({ ...good, nearDuplicates: [] }), ['duplicate-unreported']);
  assert.deepEqual(found({ ...good, nearDuplicates: [{ id: 'D1', decision: 'merge' }] }), ['duplicate-decision']);
  assert.deepEqual(found({ ...good, specs: good.specs.slice(0, 2) }), ['spec-missing']);
  const many = Array.from({ length: 8 }, (_, i) => ({ ...good.shared[0], id: `V${i + 1}`, name: `verb${i}` }));
  assert.deepEqual(found({ ...good, shared: many }), ['module-too-large']);
  // a verb for one test is allowed only when it holds what a spec may not, and it is listed for review
  const held = checkPlan({ ...good, shared: [good.shared[0], { id: 'V2', kind: 'verb', name: 'dismissBanner', home: 'tests/e2e/flows/chrome.ts', usedBy: [users[0]], holds: 'branch', why: 'the banner shows on the first visit only' }] }, l);
  assert.equal(held.ok, true);
  assert.deepEqual(held.review.map((v) => v.kind).sort(), ['single-use-held', 'takes-last-action']);
  // a verb that would take a test's last action is listed for the reviewer
  const l2 = ledgerOf({ 'tests/e2e/a.spec.ts': SPEC(1), 'tests/e2e/b.spec.ts': SPEC(2, "  await page.locator('.promo').click();\n") });
  const p2 = { ...good, shared: [{ ...good.shared[0], usedBy: users.slice(0, 2) }], specs: good.specs.slice(0, 2), nearDuplicates: [] };
  assert.deepEqual(checkPlan(p2, l2).review.map((v) => `${v.kind}: ${v.text}`), ['takes-last-action: applyCoupon would hold the last action of CRT-0001']);
  // the tree: a planned piece that is not built, one built as a class, an extra export, a verb that ended single-use
  const tree = (exports, helpers, final = false) => ({ exportsOf: () => new Map(exports), fixtures: new Set(), repository: new Map(), helpers, final, existing: new Map() });
  const kindsOf = (t) => checkPlan(good, l, { tree: t }).findings.map((f) => f.kind).sort();
  assert.deepEqual(kindsOf(tree([], {})), ['not-built']);
  assert.deepEqual(kindsOf(tree([['applyCoupon', 'class']], {})), ['page-object']);
  assert.deepEqual(kindsOf(tree([['applyCoupon', 'fn'], ['doEverything', 'fn']], {})), ['unplanned']);
  assert.deepEqual(kindsOf(tree([['applyCoupon', 'fn']], { applyCoupon: { tests: 1 } }, true)), ['single-use']);
  assert.deepEqual(kindsOf(tree([['applyCoupon', 'fn']], { applyCoupon: { tests: 3 } }, true)), []);
});
