// compliance-refactor: the actions and checks inside a callback handed to a Steps call (`steps.expectNoRequest(matcher,
// action)`) and inside a helper that wraps a callback, nested (`withAppApi(…, async () => { await withAppApi(…, async
// () => { … }) })`), were not read: the Steps call was taken for a plain action, and the nested helper for recursion.
// They are the test's own steps and are recorded where the call stands, so a dropped one is refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Extractor } from '../../cli/lib/compliance-refactor/extract.mjs';
import { compareRecords } from '../../cli/lib/compliance-refactor/compare.mjs';

const REPOSITORY = JSON.stringify({ pages: [{ name: 'P', elements: ['send', 'heading', 'signer', 'toast'].map((n) => ({ elementName: n, selector: { css: `#${n}` } })) }] });
const FIXTURES = "import { test as base, expect } from '@playwright/test';\nimport { baseFixture } from '@civitas-cerebrum/element-interactions';\nexport const test = baseFixture(base, 'tests/e2e/page-repository.json');\nexport { expect };\n";
const API = `import { expect } from '@playwright/test';
export async function withAppApi(steps, run, body) {
  const api = await run.api();
  try { return await body(api); } finally { await api.dispose(); }
}
`;
const record = (spec) => {
  const files = { 'tests/e2e/fixtures/base.ts': FIXTURES, 'tests/e2e/fixtures/app-api.ts': API, 'tests/e2e/page-repository.json': REPOSITORY, 'tests/e2e/a.spec.ts': spec };
  return new Extractor({ root: '/tmp', read: (p) => files[p] ?? null }).record('tests/e2e/a.spec.ts');
};
const HEAD = "import { test, expect } from './fixtures/base';\nimport { withAppApi } from './fixtures/app-api';\n";
const T = (body) => `${HEAD}test('CB-0001 · t', async ({ steps, tdms }) => {\n${body}\n});\n`;
const checks = (r) => r.tests[0].entries.filter((e) => e.type === 'check').map((c) => c.text);
const actions = (r) => r.tests[0].entries.filter((e) => e.type === 'action').map((c) => c.kind);

const NO_REQUEST = `  const action = async () => {
    await steps.click('send', 'P');
    await steps.expect('heading', 'P').visible.toBeTrue();
    await steps.expect('signer', 'P').text.toContain('Ann');
  };
  await steps.expectNoRequest('/api/send', action, { methods: ['POST'] });`;
const NESTED = `  await withAppApi(steps, tdms, async (owner) => {
    await steps.expect('toast', 'P').visible.toBeTrue();
    await withAppApi(steps, tdms, async (api) => {
      const res = await api.get('/api/settings');
      expect(res.status, 'refused').toBe(403);
    });
  });`;

test('the callback of a Steps call is read where the call stands', () => {
  const r = record(T(NO_REQUEST));
  assert.equal(r.problems.length, 0, JSON.stringify(r.problems));
  assert.deepEqual(checks(r), ['visible== css=#heading toBeTrue()', 'text~ css=#signer "Ann"']);
  assert.ok(actions(r).includes('click'));
  // a check dropped from the callback is refused
  const cmp = compareRecords(r, record(T(NO_REQUEST.replace("    await steps.expect('signer', 'P').text.toContain('Ann');\n", ''))), {});
  assert.ok(cmp.problems.some((p) => p.kind === 'check-dropped' && /signer/.test(p.text)), JSON.stringify(cmp.problems));
});

test('a helper that wraps a callback is followed when nested in itself', () => {
  const r = record(T(NESTED));
  assert.equal(r.problems.length, 0, JSON.stringify(r.problems));
  assert.deepEqual(checks(r), ['visible== css=#toast toBeTrue()', 'expect== expr:res.status toBe(403)']);
  assert.ok(!r.tests[0].entries.some((e) => e.type === 'opaque' && /recursive/.test(e.text)));
  const cmp = compareRecords(r, record(T(NESTED.replace("      expect(res.status, 'refused').toBe(403);\n", ''))), {});
  assert.ok(cmp.problems.some((p) => p.kind === 'check-dropped' && /403/.test(p.text)), JSON.stringify(cmp.problems));
  // true recursion is still stopped
  const loop = record(`${HEAD}async function again(steps) { await steps.click('send', 'P'); await again(steps); }\ntest('CB-0001 · t', async ({ steps }) => {\n  await again(steps);\n});\n`);
  assert.ok(loop.tests[0].entries.some((e) => e.type === 'opaque' && /recursive/.test(e.text)));
});

test('a recursive helper that passes its callback on stays one level; a browser function is not the test', () => {
  const retry = `${HEAD}async function retry(steps, fn, n) { try { await fn(); } catch { if (n > 0) await retry(steps, fn, n - 1); } }
test('CB-0001 · t', async ({ steps }) => {
  await retry(steps, async () => { await steps.click('send', 'P'); await steps.expect('heading', 'P').visible.toBeTrue(); }, 3);
});
`;
  const r = record(retry);
  assert.equal(r.tests[0].entries.filter((e) => e.type === 'check').length, 1);
  assert.equal(r.tests[0].entries.filter((e) => e.type === 'action' && e.kind === 'click').length, 1);
  // mutual recursion through callbacks does not multiply
  const mutual = record(`${HEAD}async function a(steps, fn) { await fn(); await b(steps, fn); await b(steps, fn); }
async function b(steps, fn) { await steps.click('send', 'P'); await a(steps, fn); await a(steps, fn); }
test('CB-0001 · t', async ({ steps }) => {
  await a(steps, async () => { await steps.click('heading', 'P'); });
});
`);
  assert.ok(mutual.tests[0].entries.length < 50, String(mutual.tests[0].entries.length));
  // a helper that wraps its callback and recurses (`() => cb()`) is recursion too
  const wrapped = record(`${HEAD}async function a(steps, cb) { await cb(); await b(steps, () => cb()); await b(steps, () => cb()); await b(steps, () => cb()); }
async function b(steps, cb) { await steps.click('send', 'P'); await a(steps, () => cb()); await a(steps, () => cb()); await a(steps, () => cb()); }
test('CB-0001 · t', async ({ steps }) => {
  await a(steps, async () => { await steps.click('heading', 'P'); });
});
`);
  assert.ok(wrapped.tests[0].entries.length < 2000, String(wrapped.tests[0].entries.length));
  // a nested withAppApi reached through a helper is followed
  const viaHelper = record(`${HEAD}async function poll(steps, tdms) { await withAppApi(steps, tdms, async (api) => { await steps.expect('heading', 'P').visible.toBeTrue(); }); }
test('CB-0001 · t', async ({ steps, tdms }) => {
  await withAppApi(steps, tdms, async (owner) => { await poll(steps, tdms); });
});
`);
  assert.deepEqual(checks(viaHelper), ['visible== css=#heading toBeTrue()']);
  // sqlTransaction's callback runs against the database: its SQL stays in the call
  const sql = (q) => record(T(`  await steps.sqlTransaction(async (tx) => { await tx.query('${q}'); });`));
  const sq = sql('delete from users').tests[0].entries;
  assert.deepEqual(sq.map((e) => e.kind), ['sqlTransaction']);
  assert.match(sq[0].value, /delete from users/);
  // evaluateScript's function runs in the browser
  const browser = record(T("  await steps.evaluateScript((sel) => { const b = document.querySelector(sel); expect(b).toBeTruthy(); }, '#send');"));
  assert.deepEqual(checks(browser), []);
});

test('the action of a wait and the verification of a retry are read; a callback source is no part of the call', () => {
  const wait = T("  await steps.waitForResponse('/api/save', async () => { await steps.click('send', 'P'); });\n  await steps.expect('heading', 'P').visible.toBeTrue();");
  const r = record(wait);
  assert.ok(actions(r).includes('click'));
  const dropped = compareRecords(r, record(wait.replace("await steps.click('send', 'P'); ", '')), {});
  assert.ok(dropped.problems.some((p) => p.kind === 'action-dropped' && /send/.test(p.text)), JSON.stringify(dropped.problems));
  // a predicate is not run
  assert.ok(!actions(record(T("  await steps.waitForUrl((u) => { steps.click('send', 'P'); return true; });"))).includes('click'));
  // retryUntil's verification runs after each try, under the retry
  const retried = record(T("  await steps.retryUntil(async () => { await steps.click('send', 'P'); }, async () => { await steps.expect('heading', 'P').visible.toBeTrue(); });"));
  const v = retried.tests[0].entries.find((e) => e.type === 'check');
  assert.ok(v && v.guards.includes('retry'), JSON.stringify(retried.tests[0].entries));
  // moving the callback's steps into a helper, or renaming its variable, is a refactor
  const named = T(NO_REQUEST);
  const renamed = T(NO_REQUEST.replace(/action/g, 'go'));
  assert.deepEqual(compareRecords(record(named), record(renamed), {}).problems, []);
  // a step moved out of the callback empties it: refused
  const out = T(`  await steps.click('send', 'P');\n  await steps.expect('heading', 'P').visible.toBeTrue();\n  await steps.expect('signer', 'P').text.toContain('Ann');\n  await steps.expectNoRequest('/api/send', async () => {}, { methods: ['POST'] });`);
  assert.ok(compareRecords(record(named), record(out), {}).problems.length > 0);
});
