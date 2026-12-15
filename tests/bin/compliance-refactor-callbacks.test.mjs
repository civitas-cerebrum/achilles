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
