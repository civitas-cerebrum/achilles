// compliance-refactor, unit level: what the assertion record reads from code, what the comparison accepts
// and refuses, and what the plan check refuses. The replay on a whole project is refactor-suite.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Extractor, canonSelector, normCss, stripId } from '../../cli/lib/compliance-refactor/extract.mjs';
import { compareRecords } from '../../cli/lib/compliance-refactor/compare.mjs';
import { buildLedger } from '../../cli/lib/compliance-refactor/ledger.mjs';
import { checkPlan } from '../../cli/lib/compliance-refactor/plan.mjs';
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

test('record: an expectation the reader resolved, in the test body and unconditional, can be seeded', () => {
  const r = record(`${HEAD}const TOTAL = '12.00';\n${T(`  await steps.verifyText('total', 'CartPage', '12.00');
  await steps.verifyText('total', 'CartPage', TOTAL);
  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });
  await steps.verifyPresence('pay', 'CartPage');
  if (process.env.X) await steps.verifyText('total', 'CartPage', '1');`)}`);
  const c = r.tests[0].entries;
  assert.deepEqual(c.map((e) => !!e.bite), [true, true, true, true, false]);
  assert.equal(c[1].bite.text, '"12.00 (seeded wrong)"'); // the use of the constant is replaced by a wrong literal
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

test('compare: a check after a conditional return, in a settled or raced promise, or not awaited, is conditional', () => {
  const rest = `\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`;
  const acts = `  await steps.navigateTo('/cart');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.click('pay', 'CartPage');\n`;
  const variants = [
    `${acts}  if (!(await steps.isVisible('total', 'CartPage'))) return;\n  await steps.verifyText('total', 'CartPage', '12.00');${rest}`,
    `${acts}  await Promise.allSettled([steps.verifyText('total', 'CartPage', '12.00')]);${rest}`,
    `${acts}  await Promise.race([steps.verifyText('total', 'CartPage', '12.00'), steps.pace(1)]);${rest}`,
    `${acts}  steps.verifyText('total', 'CartPage', '12.00');${rest}`,
    `${acts}  for (const r of await steps.getAll('rows', 'CartPage')) { if (!r) continue; await steps.verifyText('total', 'CartPage', '12.00'); }${rest}`,
  ];
  for (const v of variants) assert.ok(kinds(cmp(BEFORE, T(v))).includes('check-now-conditional'), v);
  // an early return in a helper ends with the helper; a synchronous expectation on a read value needs no await
  const helper = `${HEAD}async function open(steps) { if (process.env.SKIP_OPEN) return; await steps.navigateTo('/cart'); }\nasync function again(steps) { await open(steps); }\n${T(`  await open(steps);\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.click('pay', 'CartPage');\n  await steps.verifyText('total', 'CartPage', '12.00');\n  expect(await steps.getCount('rows', 'CartPage')).toBe(2);`)}`;
  assert.deepEqual(kinds(cmp(BEFORE, helper)), ['action-now-conditional']);
});

test('compare: a check moved before the action it followed is refused', () => {
  const r = cmp(BEFORE, T(`  await steps.navigateTo('/cart');\n  await steps.verifyText('total', 'CartPage', '12.00');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.click('pay', 'CartPage');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`));
  assert.deepEqual(kinds(r), ['check-reordered']);
});

test('compare: a title that changed under the same id is listed for review; the same words are not', () => {
  const body = `  await steps.verifyText('total', 'CartPage', '12.00');`;
  const same = cmp(T(body), T(body, 'CRT-0001 · The total  is shown @smoke'));
  assert.deepEqual(same.review.map((v) => v.kind), []);
  const vague = cmp(T(body), T(body, 'CRT-0001 · totals work'));
  assert.deepEqual(kinds(vague), []);
  assert.deepEqual(vague.review.map((v) => `${v.kind}: ${v.text}`), ['test-retitled: "the total is shown" → "totals work"']);
});

test('compare: an added navigation or repeat and reordered actions are refused; another added action is listed for review', () => {
  const before = T(`  await steps.navigateTo('/cart');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.click('pay', 'CartPage');\n  await steps.verifyText('total', 'CartPage', '12.00');`);
  const reload = T(`  await steps.navigateTo('/cart');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.click('pay', 'CartPage');\n  await steps.refresh();\n  await steps.verifyText('total', 'CartPage', '12.00');`);
  assert.deepEqual(kinds(cmp(before, reload)), ['action-added']);
  const again = T(`  await steps.navigateTo('/cart');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.click('pay', 'CartPage');\n  await steps.navigateTo('/cart');\n  await steps.verifyText('total', 'CartPage', '12.00');`);
  assert.deepEqual(kinds(cmp(before, again)), ['action-added']);
  const claimed = cmp(before, reload, { claims: { actions: [{ test: 'CRT-0001', added: 'refresh', reason: 'the scenario reloads the cart before reading the total' }] } });
  assert.deepEqual(kinds(claimed), []);
  assert.deepEqual(claimed.review.map((v) => v.kind), ['action-added-claim']);
  const swapped = T(`  await steps.navigateTo('/cart');\n  await steps.click('pay', 'CartPage');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.verifyText('total', 'CartPage', '12.00');`);
  assert.deepEqual(kinds(cmp(before, swapped)), ['action-reordered']);
  // identical actions are paired by their place: one added between two of them is added, and the later one keeps its
  // partner (no reorder); a true reorder among identical actions still shows
  const reads = T(`  await steps.navigateTo('/cart');\n  await steps.click('refresh', 'CartPage');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.click('refresh', 'CartPage');\n  await steps.verifyText('total', 'CartPage', '12.00');`);
  const oneMore = T(`  await steps.navigateTo('/cart');\n  await steps.click('refresh', 'CartPage');\n  await steps.click('refresh', 'CartPage');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.click('refresh', 'CartPage');\n  await steps.verifyText('total', 'CartPage', '12.00');`);
  const addedClaim = { claims: { actions: [{ test: 'CRT-0001', added: 'click repo=CartPage.refresh', reason: 'the scenario reads the cart once more before the coupon' }] } };
  const more = cmp(reads, oneMore, addedClaim);
  assert.deepEqual(kinds(more), [], JSON.stringify(more.problems));
  assert.deepEqual(more.review.map((v) => v.kind), ['action-added-claim']);
  const beforeFill = T(`  await steps.navigateTo('/cart');\n  await steps.click('refresh', 'CartPage');\n  await steps.click('refresh', 'CartPage');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.verifyText('total', 'CartPage', '12.00');`);
  assert.deepEqual(kinds(cmp(reads, beforeFill)), ['action-reordered']);
  // the mirror: an identical action dropped before the others keeps them paired; a claim clears the drop
  const N = "  await steps.navigateTo('/cart');"; const R = "  await steps.click('refresh', 'CartPage');"; const X = "  await steps.fill('coupon', 'CartPage', 'SAVE10');";
  const V = "  await steps.verifyText('total', 'CartPage', '12.00');"; const P = "  await steps.click('pay', 'CartPage');"; const GR = "  if (process.env.SLOW) await steps.click('refresh', 'CartPage');";
  const seq = (...l) => T(l.join('\n'));
  assert.deepEqual(kinds(cmp(seq(N, R, X, R, V), seq(N, X, R, V))), ['action-dropped']);
  assert.deepEqual(kinds(cmp(seq(N, R, X, R, V), seq(N, X, R, V), { claims: { actions: [{ test: 'CRT-0001', dropped: 'click repo=CartPage.refresh', reason: 'the cart is read once, after the coupon' }] } })), []);
  // one read made conditional while an identical one stays: only that; a guarded read dropped while the unguarded stays
  assert.deepEqual(kinds(cmp(seq(N, R, X, R, V), seq(N, GR, X, R, V))), ['action-now-conditional']);
  const gDrop = cmp(seq(N, GR, X, R, V), seq(N, X, R, V));
  assert.deepEqual(kinds(gDrop), []);
  assert.deepEqual(gDrop.review.map((v) => v.kind), ['conditional-action-dropped']);
  // two different actions swapped among identical ones is still a reorder
  assert.ok(kinds(cmp(seq(N, R, X, R, P, R, V), seq(N, R, P, R, X, R, V))).includes('action-reordered'));
  // a split whose parts keep the order: identical actions spread over the parts are not reordered
  const A = "  await steps.click('add', 'CartPage');"; const B = "  await steps.click('pay', 'CartPage');"; const W = "  await steps.verifyText('total', 'CartPage', '12.00');";
  const whole = T([A, B, A, W, W.replace('total', 'count')].join('\n'));
  const parts = T([B, W].join('\n'), 'CRT-0001 · the total is shown') + T([A, A, W.replace('total', 'count')].join('\n'), 'CRT-0002 · the count is shown');
  const sp = cmp(whole, parts, { claims: { tests: [{ from: 'CRT-0001', to: ['CRT-0001', 'CRT-0002'], reason: 'the total and the count apart' }] } });
  assert.ok(!kinds(sp).includes('action-reordered'), JSON.stringify(sp.problems));
  // a split whose parts keep the order across different actions: a b c → c | a c b, and a a b → b | a b a
  const C = "  await steps.click('coupon', 'CartPage');";
  const splitOf = (beforeActs, p1, p2) => cmp(T([...beforeActs, W].join('\n')), T([...p1, W].join('\n'), 'CRT-0001 · the total is shown') + T([...p2, W.replace('total', 'count')].join('\n'), 'CRT-0002 · the count is shown'), { claims: { tests: [{ from: 'CRT-0001', to: ['CRT-0001', 'CRT-0002'], reason: 'apart' }] } });
  for (const r of [splitOf([A, B, C], [C], [A, C, B]), splitOf([A, A, B], [B], [A, B, A])]) assert.ok(!kinds(r).includes('action-reordered'), JSON.stringify(r.problems));
  // a value inlined or taken out into a variable, and actions made conditional, are no reorder; a conditional action
  // dropped beside identical ones takes no partner an unconditional one needs
  const E = "  await steps.fill('coupon', 'CartPage', code);"; const F = "  await steps.fill('coupon', 'CartPage', 'SAVE10');";
  const GB = "  if (process.env.SLOW) await steps.click('pay', 'CartPage');"; const CODE = "  const code = String(Date.now());";
  for (const [b, a2] of [[[CODE, E, F], [CODE, F, F]], [[CODE, E, B, F, E], [CODE, E, B, E, E]], [[B, GR, GR, R, GB], [R, A, B, GB, R, GR]]]) {
    const r = cmp(seq(...b, V), seq(...a2, V), { claims: { actions: [{ test: 'CRT-0001', added: 'click repo=CartPage.add', reason: 'the scenario adds an item' }] } });
    assert.ok(!kinds(r).includes('action-reordered'), JSON.stringify(r.problems));
  }
  // a literal and an expression fill swapped is a true reorder: the field ends with the other value
  assert.ok(kinds(cmp(seq(CODE, F, E, V), seq(CODE, E, F, V))).includes('action-reordered'));
  assert.ok(kinds(cmp(seq(CODE, F, R, E, V), seq(CODE, E, R, F, V))).includes('action-reordered'));
  // a swap with a conditional action does not move a reorder onto the checked ones
  assert.ok(!kinds(cmp(seq(GB, B, R, V), seq(B, R, B, V), { claims: { actions: [{ test: 'CRT-0001', added: 'click repo=CartPage.pay', reason: 'pays twice' }] } })).includes('action-reordered'));
  // a moved partner keeps its text: a literal fill made conditional beside an expression fill is no reorder
  assert.ok(!kinds(cmp(seq(CODE, GR, R, GR, F, V), seq(CODE, R, GR, E, R, V), { claims: { actions: [{ test: 'CRT-0001', added: 'click repo=CartPage.refresh', reason: 'once more' }] } })).includes('action-reordered'));
  // a crossing an equally good pairing removes is removed in a long test too, however much tie-break work lies before it
  const fixable = cmp(seq(CODE, ...Array(150).fill(GR), ...Array(150).fill(R), E, F, V), seq(CODE, ...Array(300).fill(R), F, F, V));
  assert.ok(!kinds(fixable).includes('action-reordered'), JSON.stringify(fixable.problems));
  // long tests with many identical and crossing actions, single and split, are compared within a bounded time
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = (n, alphabet) => Array.from({ length: n }, () => alphabet[Math.floor(rnd() * alphabet.length)]);
  for (const shape of ['single', 'split']) {
    const b = pick(800, [R, GR, F, E, B]); const a1 = pick(800, [R, GR, F, E, B]); const a2 = pick(400, [R, F, B]);
    const t1 = Date.now();
    if (shape === 'single') cmp(seq(CODE, ...b, V), seq(CODE, ...a1, V));
    else cmp(T([CODE, ...b, V].join('\n')), T([CODE, ...a1, V].join('\n'), 'CRT-0001 · the total is shown') + T([CODE, ...a2, V.replace('total', 'count')].join('\n'), 'CRT-0002 · the count is shown'), { claims: { tests: [{ from: 'CRT-0001', to: ['CRT-0001', 'CRT-0002'], reason: 'apart' }] } });
    assert.ok(Date.now() - t1 < 8000, `${shape} took ${Date.now() - t1} ms`);
  }
  // a test too long to uncross in the budget is not refused where the plain text pairing keeps the order
  const pairs = []; const pairsAfter = [];
  for (let m = 0; m < 250; m++) { pairs.push(E, F); pairsAfter.push(F, F); }
  const long = cmp(seq(CODE, ...pairs, V), seq(CODE, ...pairsAfter, V));
  assert.ok(!kinds(long).includes('action-reordered'), JSON.stringify(long.problems.slice(0, 3)));
  // the fallback never takes an added or conditional partner: a fill reordered behind the same run is still refused
  const Y = "  await steps.fill('coupon', 'CartPage', 'OTHER');"; const Z = "  if (process.env.SLOW) await steps.fill('coupon', 'CartPage', process.env.W);";
  const hidden = cmp(seq(CODE, ...pairs, E, F, V), seq(CODE, ...pairsAfter, F, Y, Z, V));
  assert.ok(kinds(hidden).some((k) => k === 'action-reordered' || k === 'action-now-conditional'), JSON.stringify(hidden.problems.slice(0, 3)));
  // the fallback does not bring back a crossing the plain reading avoids: E F -> W F J behind the same run
  const J2 = "  if (process.env.SLOW) await steps.fill('coupon', 'CartPage', 'SAVE10');"; const W2 = "  await steps.fill('coupon', 'CartPage', process.env.W);";
  const efw = cmp(seq(CODE, ...pairs, E, F, V), seq(CODE, ...pairsAfter, W2, F, J2, V), { claims: { actions: [{ test: 'CRT-0001', added: "fill repo=CartPage.coupon \"SAVE10\"", reason: 'once more' }] } });
  assert.ok(!kinds(efw).includes('action-reordered'), JSON.stringify(efw.problems.slice(0, 3)));
  // an action that became unconditional behind the same run keeps the fallback (its partner's guard, not its own)
  const madeUnconditional = cmp(seq(CODE, ...pairs, GB, GB, V), seq(CODE, ...pairsAfter, B, GB, V));
  assert.ok(!kinds(madeUnconditional).includes('action-reordered'), JSON.stringify(madeUnconditional.problems.slice(0, 3)));
  // a long test whose crossings the order check does not count is left as it is, quickly
  const many = 200; const t0 = Date.now();
  cmp(seq(...Array(many).fill(GR), ...Array(many).fill(R), V), seq(...Array(2 * many).fill(R), V));
  assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  const gKeep = cmp(seq(GR, R, R, GR, V), seq(R, GR, R, B, V), { claims: { actions: [{ test: 'CRT-0001', added: 'click repo=CartPage.pay', reason: 'the scenario pays' }] } });
  assert.deepEqual(kinds(gKeep), [], JSON.stringify(gKeep.problems));
  assert.ok(gKeep.review.some((v) => v.kind === 'conditional-action-dropped'));
  const hover = T(`  await steps.navigateTo('/cart');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.hover('pay', 'CartPage');\n  await steps.click('pay', 'CartPage');\n  await steps.verifyText('total', 'CartPage', '12.00');`);
  const h = cmp(before, hover);
  assert.deepEqual(kinds(h), []);
  assert.deepEqual(h.review.map((v) => v.kind), ['action-added']);
});

test('compare: an option that sets the expectation aside, a count of the first match and an async forEach weaken a check', () => {
  const before = T(`  await steps.verifyText('total', 'CartPage', '12.00');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 1 });`);
  const loose = T(`  await steps.verifyText('total', 'CartPage', '12.00', { notEmpty: true });\n  await steps.verifyCount('rows', 'CartPage', { exactly: 1 });`);
  assert.deepEqual(kinds(cmp(before, loose)), ['check-softened']);
  const first = T(`  await steps.verifyText('total', 'CartPage', '12.00');\n  await steps.on('rows', 'CartPage').first().verifyCount({ exactly: 1 });`);
  assert.notDeepEqual(kinds(cmp(before, first)), []);
  const each = T(`  ['12.00'].forEach(async (t) => { await steps.verifyText('total', 'CartPage', t); });\n  await steps.verifyCount('rows', 'CartPage', { exactly: 1 });`);
  assert.deepEqual(kinds(cmp(before, each)), ['check-now-conditional']);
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
  // an unreadable old check may be claimed, but not onto a mere presence check
  const dyn = T(`  const want = await page.locator('#pay').getAttribute('data-total');\n  await expect(page.locator('[data-testid="total"]')).toHaveText(want);`);
  const dynClaim = (afterText) => ({ claims: { checks: [{ test: 'CRT-0001', before: "text== css=[data-testid='total'] expr:want", after: [afterText], reason: 'the total is fixed in the seed data' }] } });
  assert.equal(cmp(dyn, T(`  await steps.verifyText('total', 'CartPage', '12.00');`), dynClaim("text== css=[data-testid='total'] \"12.00\"")).ok, true);
  assert.deepEqual(kinds(cmp(dyn, T(`  await steps.verifyPresence('total', 'CartPage');`), dynClaim("presence? css=[data-testid='total'] \"visible\""))), ['check-softened']);
  assert.deepEqual(kinds(cmp(dyn, T(`  await steps.verifyPresence('pay', 'CartPage');`), dynClaim('presence? css=#pay "visible"'))), ['claim-refused']);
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

test('compare: a recursive helper the reader stops in is no branch of the piece, unless the recursion performs an action', () => {
  // a client's recursive masking under a planned verb (the suite's `maskSecrets` inside its api client)
  const files = { 'tests/e2e/flows/cart.ts': `function mask(o) {\n  for (const k of Object.keys(o)) if (o[k] && typeof o[k] === 'object') mask(o[k]);\n  return o;\n}\nexport async function payMasked(steps) {\n  mask({ a: { b: 1 } });\n  await steps.click('pay', 'CartPage');\n}\nexport async function payRetry(steps, n = 2) {\n  await steps.click('pay', 'CartPage');\n  if (n > 0 && await steps.isVisible('banner', 'CartPage')) return payRetry(steps, n - 1);\n}\n` };
  const using = (name) => `import { test } from './fixtures/base';\nimport { ${name} } from './flows/cart';\n${T(`  await steps.navigateTo('/cart');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await ${name}(steps);\n${GOOD}`)}`;
  const plan = (name) => ({ plan: { shared: [{ kind: 'verb', name, holds: null }] } });
  const masked = cmp(BEFORE, using('payMasked'), plan('payMasked'), files);
  assert.ok(record(using('payMasked'), files).tests[0].entries.some((e) => /not followed/.test(e.text) && e.guards.length), 'the masking is recorded as a guarded call the reader stopped in');
  assert.equal(masked.ok, true, JSON.stringify(masked.problems));
  // a retry that calls itself is a branch the plan must declare, though its own recursion is where the reader stops
  assert.deepEqual(kinds(cmp(BEFORE, using('payRetry'), plan('payRetry'), files)), ['undeclared-branch']);
  // a call the reader stops at for depth, not recursion, was never read: a guarded one is still a branch
  const deep = Array.from({ length: 20 }, (_, i) => `export async function d${i}(steps, go) {\n  if (go) await d${i + 1}(steps, go);\n}\n`).join('') + 'export async function d20(steps) { await steps.click(\'pay\', \'CartPage\'); }\nexport async function payDeep(steps) { await d0(steps, true); }\n';
  const deepFiles = { 'tests/e2e/flows/cart.ts': deep };
  assert.ok(record(using('payDeep'), deepFiles).tests[0].entries.some((e) => /not followed/.test(e.text) && !e.recursive), 'the depth limit is reached');
  assert.ok(kinds(cmp(BEFORE, using('payDeep'), plan('payDeep'), deepFiles)).includes('undeclared-branch'));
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
    specs: ['a', 'b', 'c'].map((n, i) => ({ path: `tests/e2e/${n}.spec.ts`, order: i + 1, action: 'refactor', stage: 1, area: 'cart', findings: { 'TB-A1': 1 }, uses: ['V1'] })),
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

// ── forms an adversarial review found: each must read as conditional, disabled or another element ──

test('compare: swallowed, dead and self-comparing checks are not read as plain checks', () => {
  const acts = `  await steps.navigateTo('/cart');\n  await steps.fill('coupon', 'CartPage', 'SAVE10');\n  await steps.click('pay', 'CartPage');\n`;
  const count = `\n  await steps.verifyCount('rows', 'CartPage', { exactly: 2 });`;
  const total = `await steps.verifyText('total', 'CartPage', '12.00');`;
  const weak = {
    'a return in finally': `${acts}  try { ${total}${count} } finally { return; }`,
    'void': `${acts}  void steps.verifyText('total', 'CartPage', '12.00');${count}`,
    'a promise kept in a variable': `${acts}  const p = steps.verifyText('total', 'CartPage', '12.00');${count}`,
    'then with a rejection handler': `${acts}  await steps.verifyText('total', 'CartPage', '12.00').then(undefined, () => undefined);${count}`,
    'an unconditional return first': `${acts}  return;\n  ${total}${count}`,
    'a labelled break': `${acts}  skip: { break skip; ${total} }${count}`,
    'promises mapped to settle': `${acts}  await Promise.all([steps.verifyText('total', 'CartPage', '12.00')].map((p) => p.then(() => true, () => false)));${count}`,
  };
  for (const [name, body] of Object.entries(weak)) {
    const k = kinds(cmp(BEFORE, T(body)));
    assert.ok(k.includes('check-now-conditional'), `${name}: ${k}`);
  }
  // awaited directly through Promise.all is a plain check
  assert.equal(cmp(BEFORE, T(`${acts}  await Promise.all([steps.verifyText('total', 'CartPage', '12.00'), steps.verifyCount('rows', 'CartPage', { exactly: 2 })]);`)).ok, true);
  // the page compared with itself: a reassigned variable has no value the reader relies on
  const self = T(`${acts}  let want = '12.00';\n  [want] = [await steps.getText('total', 'CartPage')];\n  await steps.verifyText('total', 'CartPage', want);${count}`);
  assert.deepEqual(kinds(cmp(BEFORE, self)), ['check-changed']);
  const closure = T(`${acts}  let want = '12.00';\n  await new Promise((done) => { want = 'x'; done(); });\n  await steps.verifyText('total', 'CartPage', want);${count}`);
  assert.deepEqual(kinds(cmp(BEFORE, closure)), ['check-changed']);
  // a trimmed or lower-cased read is not the exact text
  assert.deepEqual(kinds(cmp(BEFORE, T(`${acts}  expect((await steps.getText('total', 'CartPage')).toLowerCase()).toBe('12.00');${count}`))), ['check-dropped']);
});

test('compare: a test skipped through testInfo, test.info() or a step is disabled', () => {
  const body = `  await steps.verifyText('total', 'CartPage', '1');`;
  const before = T(body);
  assert.deepEqual(kinds(cmp(before, `${HEAD}test('CRT-0001 · the total is shown', async ({ steps }, testInfo) => {\n  testInfo.skip();\n${body}\n});\n`)), ['test-disabled']);
  assert.deepEqual(kinds(cmp(before, `${HEAD}test.beforeEach(async () => { test.info().fixme(true, 'later'); });\n${before}`)), ['test-disabled']);
  assert.ok(kinds(cmp(before, T(`  await test.step('check', async (step) => { step.skip();\n${body} });`))).includes('test-disabled'));
});

test('compare: another element of a list is another target', () => {
  const first = T(`  await expect(page.locator('.row').first()).toHaveText('a');`);
  assert.equal(cmp(first, T(`  await expect(page.locator('.row').nth(0)).toHaveText('a');`)).ok, true);
  for (const pick of ['.nth(5)', '.last()', ".or(page.locator('body'))"]) assert.deepEqual(kinds(cmp(first, T(`  await expect(page.locator('.row')${pick}).toHaveText('a');`))), ['check-dropped'], pick);
  assert.deepEqual(kinds(cmp(T(`  await steps.on('rows', 'CartPage').verifyText('a');`), T(`  await steps.on('rows', 'CartPage').random().verifyText('a');`))), ['check-dropped']);
});

test('compare: a split keeps each check after its actions, and a part without a check is refused', () => {
  const one = T(`  await steps.navigateTo('/cart');\n  await steps.click('pay', 'CartPage');\n  await steps.verifyText('total', 'CartPage', '1');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 0 });`);
  const claims = { tests: [{ from: 'CRT-0001', to: ['CRT-0001', 'CRT-0002'], reason: 'two cases' }] };
  const good = `${T(`  await steps.navigateTo('/cart');\n  await steps.click('pay', 'CartPage');\n  await steps.verifyText('total', 'CartPage', '1');`)}${T(`  await steps.navigateTo('/cart');\n  await steps.click('pay', 'CartPage');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 0 });`, 'CRT-0002 · no rows')}`;
  assert.equal(cmp(one, good, { claims }).ok, true);
  const hollow = `${T(`  await steps.navigateTo('/cart');\n  await steps.verifyText('total', 'CartPage', '1');\n  await steps.verifyCount('rows', 'CartPage', { exactly: 0 });`)}${T(`  await steps.navigateTo('/cart');\n  await steps.click('pay', 'CartPage');`, 'CRT-0002 · no rows')}`;
  assert.deepEqual(kinds(cmp(one, hollow, { claims })), ['check-reordered', 'check-reordered', 'split-without-check']);
});

test('compare: a check claim names a check of the same element and of a value', () => {
  const dyn = T(`  const want = await page.locator('#pay').getAttribute('data-total');\n  await expect(page.locator('[data-testid="total"]')).toHaveText(want);`);
  const claim = (afterText) => ({ claims: { checks: [{ test: 'CRT-0001', before: "text== css=[data-testid='total'] expr:want", after: [afterText], reason: 'the total is fixed in the seed data' }] } });
  assert.deepEqual(kinds(cmp(dyn, T(`  await steps.verifyTextContains('pay', 'CartPage', 'Pay');`), claim('text~ css=#pay "Pay"'))), ['claim-refused']);
});

test('ledger: steps repeated through a page object are still repeats; the plan takes every inline selector', () => {
  const po = { 'tests/e2e/pages/po.ts': `export class Po {\n  constructor(private page) {}\n  async open() { await this.page.goto('/cart'); }\n  async pay() { await this.page.locator('.pay-now').click(); }\n}\n` };
  const spec = (n) => `import { test } from './fixtures/base';\nimport { Po } from './pages/po';\ntest('CRT-000${n} · t', async ({ page, steps }) => {\n  const po = new Po(page);\n  await po.open();\n  await po.pay();\n  await steps.verifyText('total', 'CartPage', '${n}');\n});\n`;
  const all = { 'tests/e2e/fixtures/base.ts': FIXTURES, 'tests/e2e/page-repository.json': REPOSITORY, ...po, 'tests/e2e/a.spec.ts': spec(1), 'tests/e2e/b.spec.ts': spec(2) };
  const x = new Extractor({ root: REPO, read: (rel) => all[rel] ?? null });
  const l = buildLedger(['tests/e2e/a.spec.ts', 'tests/e2e/b.spec.ts'].map((f) => x.record(f)), { repository: x.repository(null) });
  assert.equal(l.repeats.sequences.length, 1);
  assert.deepEqual(l.repeats.sequences[0].steps, ['navigateTo "/cart"', 'click css=.pay-now']);
  const plan = { shared: [{ id: 'V1', kind: 'verb', name: 'openAndPay', home: 'tests/e2e/flows/cart.ts', replaces: ['S1'], usedBy: [{ file: 'tests/e2e/a.spec.ts', tests: ['CRT-0001'] }, { file: 'tests/e2e/b.spec.ts', tests: ['CRT-0002'] }] }], specs: [{ path: 'tests/e2e/a.spec.ts', order: 1, action: 'refactor', stage: 1, area: 'cart', findings: {} }, { path: 'tests/e2e/b.spec.ts', order: 2, action: 'refactor', stage: 1, area: 'cart', findings: {} }], nearDuplicates: l.repeats.nearDuplicates.map((d) => ({ id: d.id, decision: 'report' })), declined: [] };
  assert.deepEqual(checkPlan(plan, l).findings.map((k) => k.kind), ['selector-unaddressed']);
  // the tree: an object that groups verbs, and a flag parameter
  const tree = (kind) => ({ exportsOf: () => new Map([['openAndPay', kind]]), fixtures: new Set(), repository: new Map(), helpers: {}, final: false, existing: new Map() });
  const built = (kind) => checkPlan({ ...plan, declined: [{ repeat: 'R1', why: 'covered for this check of the tree' }] }, l, { tree: tree(kind) }).findings.map((k) => k.kind);
  assert.deepEqual(built('object'), ['not-a-function']);
  assert.deepEqual(built('fn-flag'), ['flag-parameter']);
  assert.deepEqual(built('fn'), []);
});

// ── the route to zero: stages, findings by rule, carried specs, the person's waivers ──

test('plan: every spec with a finding is in a stage of at most five, with the lint\'s findings by rule; waivers and second carries are the person\'s', () => {
  const paths = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => `tests/e2e/${n}.spec.ts`);
  const l = { files: paths.map((p) => ({ path: p, tests: [{ key: 'T' }] })), repeats: { sequences: [], selectors: [], nearDuplicates: [] } };
  const lint = new Map(paths.map((p, i) => [p, i === 0 ? {} : { 'TB-A1': i }]));
  const spec = (p, i, stage, area = 'cart') => ({ path: p, order: i + 1, action: 'refactor', stage, area, findings: { 'TB-A1': i } });
  const good = { 'refactor-plan-version': 1, shared: [], nearDuplicates: [], declined: [], specs: [{ path: paths[0], order: 1, action: 'leave' }, ...paths.slice(1, 6).map((p, i) => spec(p, i + 1, 1)), spec(paths[6], 6, 2, 'checkout')] };
  const run = (p, opts = {}) => checkPlan(p, l, { lint, ...opts });
  const found = (p, opts) => [...new Set(run(p, opts).findings.map((f) => f.kind))].sort();
  const set = (i, f) => ({ ...good, specs: good.specs.map((x, j) => (j === i ? f(x) : x)) });
  assert.deepEqual(found(good), []);
  assert.equal(run(good).summary.stages, 2);
  assert.equal(run(good).summary.blocking, 21);
  // a spec with a finding left as it is, or with no stage, or with findings that are not the lint's
  assert.deepEqual(found(set(1, (x) => ({ path: x.path, order: x.order, action: 'leave' }))), ['leave-with-findings']);
  assert.deepEqual(found(set(1, ({ stage, ...x }) => x)), ['stage-missing']);
  assert.deepEqual(found(set(2, (x) => ({ ...x, findings: { 'TB-A1': 1 } }))), ['findings-mismatch']);
  assert.deepEqual(found(set(2, (x) => ({ ...x, findings: { 'TB-A1': 2, 'TB-F5': 1 } }))), ['findings-mismatch']);
  // once the spec changed since the ledger read it, fewer findings than planned is progress; more is not
  assert.deepEqual(found(set(2, (x) => ({ ...x, findings: { 'TB-A1': 5 } })), { changed: new Set([paths[2]]) }), []);
  assert.deepEqual(found(set(2, (x) => ({ ...x, findings: { 'TB-A1': 1 } })), { changed: new Set([paths[2]]) }), ['findings-mismatch']);
  // six in one stage; a gap in the numbers; an order that does not run through the stages
  assert.deepEqual(found(set(6, (x) => ({ ...x, stage: 1 }))), ['stage-too-large']);
  assert.deepEqual(found({ ...good, stageSize: 6, specs: good.specs.map((x, j) => (j === 6 ? { ...x, stage: 1 } : x)) }), []);
  assert.deepEqual(found(set(6, (x) => ({ ...x, stage: 3 }))), ['stage-gap']);
  assert.deepEqual(found(set(1, (x) => ({ ...x, stage: 2 }))), ['stage-order']);
  // a stage that mixes areas is the reviewer's to judge
  assert.deepEqual(run(set(5, (x) => ({ ...x, area: 'checkout' }))).review.map((v) => v.kind), ['stage-mixed-area']);
  // carried once to a later stage is the command's; a second carry needs the person's words
  const carried = (c) => set(1, (x) => ({ ...x, stage: 2, carried: c }));
  assert.deepEqual(found(carried([{ from: 1, findings: ['x'], at: '2026-12-05T00:00:00Z' }])), []);
  assert.deepEqual(found(carried([{ from: 2, findings: [], at: '2026-12-05T00:00:00Z' }])), ['carried-backwards']);
  const twice = [{ from: 1, findings: [], at: '2026-12-05T00:00:00Z' }, { from: 2, findings: [], at: '2026-12-05T00:00:00Z' }];
  assert.deepEqual(found(set(1, (x) => ({ ...x, stage: 3, carried: twice }))), ['carried-twice']);
  const ruled = (by) => set(1, (x) => ({ ...x, stage: 3, carried: [twice[0], { ...twice[1], ruling: 'yes, once more: the gap FG-3 is filed now', ...(by ? { by } : {}) }] }));
  assert.deepEqual(found(ruled(null)), ['carried-twice']);
  assert.deepEqual(found(ruled('Dana Smit')), []);
  assert.deepEqual(found(ruled('the orchestrator')), ['waiver-not-person']);
  // a stage a spec was carried out of ran: it is no gap when nothing is left in it
  const moved = { ...good, specs: good.specs.map((x, j) => (j === 6 ? { ...x, stage: 3, carried: [{ from: 2, findings: [], at: '2026-12-05T00:00:00Z' }] } : x)) };
  assert.deepEqual(found(moved), []);
  // a waiver settles a spec with findings, and only a person grants it
  const waiver = (by) => ({ reason: 'the legacy total is gone from the app', grantedBy: by, ruling: 'waive it, I will delete the test', at: '2026-12-05T00:00:00Z' });
  assert.deepEqual(found(set(1, (x) => ({ path: x.path, order: x.order, action: 'leave', waiver: waiver('Dana Smit') }))), []);
  assert.deepEqual(found(set(1, (x) => ({ ...x, waiver: waiver('the orchestrator') }))), ['waiver-not-person']);
  assert.deepEqual(found(set(1, (x) => ({ ...x, waiver: waiver('reviewer') }))), ['waiver-not-person']);
});

test('compare: two identical old checks take two claims, one each; a claim may name the old check\'s line', () => {
  const old = T("  const name = process.env.N;\n  await steps.click('pay', 'CartPage');\n  await expect(page.locator('[data-testid=\"total\"]')).toHaveText(name);\n  await steps.click('pay', 'CartPage');\n  await expect(page.locator('[data-testid=\"total\"]')).toHaveText(name);");
  const neu = T("  await steps.click('pay', 'CartPage');\n  await steps.verifyText('total', 'CartPage', '12.00');\n  await steps.click('pay', 'CartPage');\n  await steps.verifyText('total', 'CartPage', '24.00');");
  const before = record(old).tests[0].entries.filter((e) => e.type === 'check');
  assert.equal(before.length, 2);
  assert.equal(before[0].text, before[1].text);
  const after = record(neu).tests[0].entries.filter((e) => e.type === 'check').map((c) => c.text);
  const claim = (to, extra = {}) => ({ test: 'CRT-0001', before: before[0].text, after: [to], reason: 'the total after each payment', ...extra });
  const two = cmp(old, neu, { claims: { checks: [claim(after[0]), claim(after[1])] } });
  assert.deepEqual(kinds(two), [], JSON.stringify(two.problems));
  assert.equal(two.claims.used.filter((u) => u.kind === 'check').length, 2);
  // with lines, each claim answers for its own line, whatever order the claims are written in
  const lined = cmp(old, neu, { claims: { checks: [claim(after[1], { line: before[1].line }), claim(after[0], { line: before[0].line })] } });
  assert.deepEqual(kinds(lined), [], JSON.stringify(lined.problems));
  // one claim still answers for one check only: the other old check is told it needs its own
  assert.deepEqual(kinds(cmp(old, neu, { claims: { checks: [claim(after[0])] } })), ['claim-refused']);
  // where the new checks are identical too, the second old check is told it needs its own claim
  const same = T("  await steps.click('pay', 'CartPage');\n  await steps.verifyText('total', 'CartPage', '12.00');\n  await steps.click('pay', 'CartPage');\n  await steps.verifyText('total', 'CartPage', '12.00');");
  const sameAfter = record(same).tests[0].entries.filter((e) => e.type === 'check').map((c) => c.text);
  const one = cmp(old, same, { claims: { checks: [claim(sameAfter[0])] } });
  assert.deepEqual(kinds(one), ['claim-refused']);
  assert.match(one.problems[0].detail, /needs its own claim/);
  // an extra claim, or one with a wrong line, answers no old check and is reported unused
  const extra = cmp(old, neu, { claims: { checks: [claim(after[0]), claim(after[1]), claim(after[1], { line: 999 })] } });
  assert.deepEqual(kinds(extra), [], JSON.stringify(extra.problems));
  assert.equal(extra.claims.unused.length, 1, JSON.stringify(extra.claims.unused));
  assert.match(extra.claims.unused[0], /line 999/);
});
