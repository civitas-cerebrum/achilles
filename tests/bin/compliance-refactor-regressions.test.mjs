// compliance-refactor, the four defects found running refactor-suite on a 486-test suite (0.2.4):
//   A. repeated identical checks paired by helper depth before position: a file compared with itself was refused
//   B. a method of a planned fixture, or a helper reached inside a planned verb, read as an unplanned helper
//   C. a seeded run's failure located by line alone, whatever file the line is in
//   D. checks made through a second browser session's Steps not read at all (ledger and seeding blind to them)
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Extractor } from '../../cli/lib/compliance-refactor/extract.mjs';
import { compareRecords } from '../../cli/lib/compliance-refactor/compare.mjs';
import { buildLedger } from '../../cli/lib/compliance-refactor/ledger.mjs';
import { biteCheck } from '../../cli/lib/compliance-refactor/live.mjs';
import { REPO, tempRoot } from './spec-lint-helpers.mjs';

const REPOSITORY = JSON.stringify({ pages: [{ name: 'CartPage', elements: [
  { elementName: 'total', selector: { css: "[data-testid='total']" } },
  { elementName: 'rows', selector: { css: '.row' }, list: true },
  { elementName: 'pay', selector: { css: '#pay' } },
  { elementName: 'coupon', selector: { css: "[data-testid='coupon']" } },
  { elementName: 'banner', selector: { css: '.banner' } },
] }] });
const FIXTURES = `import { test as base, expect } from '@playwright/test';
import { baseFixture } from '@civitas-cerebrum/element-interactions';
const withRepo = baseFixture(base, 'tests/e2e/page-repository.json', { timeout: 1000 });
export { expect };
`;
const HEAD = "import { test, expect } from './fixtures/base';\n";
const SPEC = 'tests/e2e/a.spec.ts';

function extractor(files) {
  const all = { 'tests/e2e/page-repository.json': REPOSITORY, ...files };
  return new Extractor({ root: REPO, read: (rel) => all[rel] ?? null });
}
const record = (spec, files = {}) => extractor({ 'tests/e2e/fixtures/base.ts': `${FIXTURES}export const test = withRepo;\n`, ...files, [SPEC]: spec }).record(SPEC);
const kinds = (r) => r.problems.map((p) => p.kind).sort();
const T = (body, title = 'CRT-0001 · the total is shown', args = '{ page, steps }') => `test('${title}', async (${args}) => {\n${body}\n});\n`;
const text = (e) => (e.type === 'check' ? e.text : e.type === 'action' ? `${e.kind}${e.target ? ` ${e.target}` : ''}${e.value !== null && e.value !== undefined ? ` ${e.value}` : ''}` : e.text);

// ── A ──

test('A: a file compared with itself passes when the same check repeats at different helper depths', () => {
  const spec = `${HEAD}async function pay(steps) {\n  await steps.click('pay', 'CartPage');\n  await steps.verifyPresence('banner', 'CartPage');\n}\n${T(`  await steps.fill('coupon', 'CartPage', 'A');
  await steps.verifyPresence('banner', 'CartPage');
  await pay(steps);
  await steps.fill('coupon', 'CartPage', 'B');
  await steps.verifyPresence('banner', 'CartPage');`)}`;
  const r = compareRecords(record(spec), record(spec));
  assert.deepEqual(kinds(r), []);
  assert.equal(r.summary.matched, 3);
});

test('A: a file compared with itself passes when the same check repeats under a condition and without one', () => {
  const spec = `${HEAD}${T(`  await steps.fill('coupon', 'CartPage', 'A');
  if (process.env.SLOW) await steps.verifyPresence('banner', 'CartPage');
  await steps.click('pay', 'CartPage');
  await steps.verifyPresence('banner', 'CartPage');`)}`;
  const r = compareRecords(record(spec), record(spec));
  assert.deepEqual(kinds(r), []);
});

test('A: a repeated check that really moved before its action is still refused', () => {
  const before = `${HEAD}${T(`  await steps.fill('coupon', 'CartPage', 'A');
  await steps.verifyPresence('banner', 'CartPage');
  await steps.fill('coupon', 'CartPage', 'B');
  await steps.verifyPresence('banner', 'CartPage');`)}`;
  const after = `${HEAD}${T(`  await steps.verifyPresence('banner', 'CartPage');
  await steps.fill('coupon', 'CartPage', 'A');
  await steps.fill('coupon', 'CartPage', 'B');
  await steps.verifyPresence('banner', 'CartPage');`)}`;
  assert.deepEqual(kinds(compareRecords(record(before), record(after))), ['check-reordered']);
  // and a repeat that became conditional while an unconditional twin stays is still refused
  const cond = `${HEAD}${T(`  await steps.fill('coupon', 'CartPage', 'A');
  await steps.verifyPresence('banner', 'CartPage');
  await steps.fill('coupon', 'CartPage', 'B');
  if (process.env.SLOW) await steps.verifyPresence('banner', 'CartPage');`)}`;
  assert.deepEqual(kinds(compareRecords(record(before), record(cond))), ['check-now-conditional']);
});

// ── B ──

const SESSION_FIXTURE = `${FIXTURES}function cartOf(steps) {
  const open = async (code) => { await steps.navigateTo('/cart'); await steps.fill('coupon', 'CartPage', code); };
  return { open, pay: async () => { await steps.click('pay', 'CartPage'); } };
}
export const test = withRepo.extend({
  cart: async ({ steps }, use) => { await use(cartOf(steps)); },
});
`;
const BEFORE_B = `${HEAD}${T(`  await steps.navigateTo('/cart');
  await steps.fill('coupon', 'CartPage', 'SAVE10');
  await steps.click('pay', 'CartPage');
  await steps.verifyText('total', 'CartPage', '12.00');`)}`;

test('B: a method of a planned fixture is the fixture, not an unplanned helper', () => {
  const files = { 'tests/e2e/fixtures/base.ts': SESSION_FIXTURE };
  const after = `${HEAD}${T(`  await cart.open('SAVE10');
  await cart.pay();
  await steps.verifyText('total', 'CartPage', '12.00');`, undefined, '{ steps, cart }')}`;
  const b = record(BEFORE_B, files); const a = record(after, files);
  const planned = { shared: [{ kind: 'fixture', name: 'cart' }] };
  assert.deepEqual(kinds(compareRecords(b, a, { plan: planned })), []);
  // without the fixture in the plan, the methods are still refused, named for the fixture
  const r = compareRecords(b, a, { plan: { shared: [] } });
  assert.deepEqual(kinds(r), ['unplanned-helper', 'unplanned-helper']);
  assert.deepEqual(r.problems.map((p) => p.text).sort(), ['fixture:cart.open', 'fixture:cart.pay']);
});

test('B: a fixture method or helper reached inside a planned verb is the verb', () => {
  const files = {
    'tests/e2e/fixtures/base.ts': SESSION_FIXTURE,
    'tests/e2e/flows/cart.ts': `async function apply(steps, code) { await steps.fill('coupon', 'CartPage', code); }\nexport async function checkout(steps, cart, code) {\n  await steps.navigateTo('/cart');\n  await apply(steps, code);\n  await cart.pay();\n}\n`,
  };
  const after = `import { test } from './fixtures/base';\nimport { checkout } from './flows/cart';\n${T(`  await checkout(steps, cart, 'SAVE10');
  await steps.verifyText('total', 'CartPage', '12.00');`, undefined, '{ steps, cart }')}`;
  const b = record(BEFORE_B, files); const a = record(after, files);
  assert.deepEqual(kinds(compareRecords(b, a, { plan: { shared: [{ kind: 'verb', name: 'checkout' }] } })), []);
  // the verb itself is still decided in the plan
  assert.deepEqual(kinds(compareRecords(b, a, { plan: { shared: [] } })), ['unplanned-helper', 'unplanned-helper', 'unplanned-helper']);
});

// ── C ──

/** A runner that fails the one test it is given at `FAKE_FAIL_AT` (file:line[,file:line…]), with `FAKE_STACK` as the stack. */
function locatingRunner(root) {
  const script = path.join(root, 'runner.mjs');
  writeFileSync(script, `import { writeFileSync } from 'node:fs';
const target = process.argv.slice(2).find((a) => !a.startsWith('-'));
const [file, line] = target.split(/:(?=\\d+$)/);
const errors = (process.env.FAKE_FAIL_AT || '').split(',').filter(Boolean).map((at) => { const [f, l] = at.split(/:(?=\\d+$)/); return { message: 'seeded', location: { file: f, line: Number(l), column: 3 }, stack: process.env.FAKE_STACK || '' }; });
writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify({ suites: [{ title: file, specs: [{ title: 'CRT-0001 · the total is shown', file, line: Number(line), tests: [{ expectedStatus: 'passed', results: [{ status: 'failed', error: errors[0], errors }] }] }], suites: [] }], errors: [] }));
process.exit(1);
`);
  return `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`;
}

function seedOne(env) {
  const root = tempRoot();
  const spec = `${HEAD}${T(`  await steps.click('pay', 'CartPage');
  await steps.verifyText('total', 'CartPage', '12.00');`)}`;
  mkdirSync(path.join(root, 'tests/e2e/fixtures'), { recursive: true });
  writeFileSync(path.join(root, SPEC), spec);
  const rec = record(spec);
  const check = rec.tests[0].entries.find((e) => e.type === 'check');
  const vars = env(root, check.line);
  Object.assign(process.env, vars);
  try {
    return { check, out: biteCheck({ root, rel: SPEC, record: rec, green: new Set(['CRT-0001']), runner: locatingRunner(root), backupDir: path.join(root, 'backup') }) };
  } finally { for (const k of Object.keys(vars)) delete process.env[k]; }
}

test('C: a failure in another file at the line of the check is not the check biting', () => {
  const { check, out } = seedOne((root, line) => ({ FAKE_FAIL_AT: `${path.join(root, 'tests/e2e/fixtures/base.ts')}:${line}` }));
  const row = out.tests[0].checks.find((c) => c.line === check.line);
  assert.equal(row.result, 'red-elsewhere');
  assert.match(row.detail, /tests\/e2e\/fixtures\/base\.ts:\d+/); // the file is named with the line
});

test('C: a failure at the check in the spec bites; the stack names the spec when the location is a helper', () => {
  const at = seedOne((root, line) => ({ FAKE_FAIL_AT: `${path.join(root, SPEC)}:${line}` }));
  assert.equal(at.out.tests[0].checks[0].result, 'bites');
  const viaStack = seedOne((root, line) => ({ FAKE_FAIL_AT: `${path.join(root, 'node_modules/lib/expect.js')}:109`, FAKE_STACK: `Error: seeded\n    at wrapped (${path.join(root, 'node_modules/lib/expect.js')}:109:7)\n    at ${path.join(root, SPEC)}:${line}:11` }));
  assert.equal(viaStack.out.tests[0].checks[0].result, 'bites');
  const elsewhere = seedOne((root) => ({ FAKE_FAIL_AT: `${path.join(root, 'tests/e2e/fixtures/app-api.ts')}:109`, FAKE_STACK: `Error: seeded\n    at poll (${path.join(root, 'tests/e2e/fixtures/app-api.ts')}:109:7)\n    at ${path.join(root, SPEC)}:3:11` }));
  assert.equal(elsewhere.out.tests[0].checks[0].result, 'red-elsewhere');
  assert.match(elsewhere.out.tests[0].checks[0].detail, /tests\/e2e\/fixtures\/app-api\.ts:109/);
});

// ── D ──

const SECOND = `${FIXTURES}import { Steps } from '@civitas-cerebrum/element-interactions';
import { ElementRepository } from '@civitas-cerebrum/element-repository';
export const test = withRepo;
export async function asGuest(browser, body) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const steps = new Steps(new ElementRepository(page, 'tests/e2e/page-repository.json', 1000), { timeout: 1000 });
    return await body({ steps, page });
  } finally {
    await context.close();
  }
}
`;
const GUEST = `import { test, expect, asGuest } from './fixtures/base';\n${T(`  await steps.click('pay', 'CartPage');
  await asGuest(browser, async (guest) => {
    await guest.steps.navigateTo('/cart');
    await guest.steps.verifyText('total', 'CartPage', '12.00');
    await expect(guest.page.locator('.row')).toHaveCount(2);
  });
  await steps.verifyText('total', 'CartPage', '12.00');`, undefined, '{ steps, browser }')}`;

test('D: checks made through a second session are read, and told apart from the test page', () => {
  const r = record(GUEST, { 'tests/e2e/fixtures/base.ts': SECOND });
  const entries = r.tests[0].entries.filter((e) => e.type !== 'opaque');
  assert.deepEqual(entries.map(text), [
    'click css=#pay',
    'navigateTo [other session] page "/cart"',
    "text== [other session] css=[data-testid='total'] \"12.00\"",
    'count== [other session] css=.row 2',
    "text== css=[data-testid='total'] \"12.00\"",
  ]);
  // a check moved from the second session to the test page is not the same check
  const moved = GUEST.replace("await guest.steps.verifyText('total', 'CartPage', '12.00');", "await steps.verifyText('total', 'CartPage', '12.00');");
  assert.deepEqual(kinds(compareRecords(r, record(moved, { 'tests/e2e/fixtures/base.ts': SECOND }))), ['check-dropped']);
});

test('D: the ledger lists the second session\'s checks, and the ones written in the test can be seeded', () => {
  const x = extractor({ 'tests/e2e/fixtures/base.ts': SECOND, [SPEC]: GUEST });
  const rec = x.record(SPEC);
  const l = buildLedger([rec], { repository: x.repository(null) });
  assert.deepEqual(l.files[0].tests[0].checks, ["text== [other session] css=[data-testid='total'] \"12.00\"", 'count== [other session] css=.row 2', "text== css=[data-testid='total'] \"12.00\""]);
  assert.deepEqual(l.repeats.selectors.map((s) => s.selector), ['css=.row']); // the inline selector, whichever session
  const checks = rec.tests[0].entries.filter((e) => e.type === 'check');
  assert.deepEqual(checks.map((c) => !!c.bite), [true, true, true]);
  // the seeded line is the check's own line, not the line of the call that ran the callback
  const lines = GUEST.split('\n');
  assert.match(lines[checks[0].bite.line - 1], /guest\.steps\.verifyText/);
  assert.match(lines[checks[1].bite.line - 1], /toHaveCount\(2\)/);
});
