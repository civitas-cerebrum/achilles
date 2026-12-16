// compliance-refactor: a check inside a helper was recorded with the helper's parameter names (`probe.status` in
// `expectForbidden(probe)`), so inlining the helper (`res.status` in the test) read as a dropped check and an added one.
// A helper's parameter given an expression is now written as the caller wrote it, so the two are the same check.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Extractor } from '../../cli/lib/compliance-refactor/extract.mjs';
import { compareRecords } from '../../cli/lib/compliance-refactor/compare.mjs';

const FIX = "import { test as base, expect } from '@playwright/test';\nimport { baseFixture } from '@civitas-cerebrum/element-interactions';\nexport const test = baseFixture(base, 'tests/e2e/page-repository.json');\nexport { expect };\n";
const HELP = `import { expect } from '@playwright/test';
export function expectForbidden(probe, what = 'refused') {
  expect(probe.status, what).toBe(403);
  expect(probe.json?.meta.status_message).toBe('Forbidden');
}
export function expectStatus(res, code) { expect(res.status).toBe(code); }
export function shadow(probe) { const inner = (probe) => expect(probe.ok).toBe(true); inner({ ok: true }); }
`;
const rec = (body) => {
  const files = { 'tests/e2e/fixtures/base.ts': FIX, 'tests/e2e/fixtures/h.ts': HELP, 'tests/e2e/page-repository.json': '{"pages":[]}', 'tests/e2e/a.spec.ts': `import { test, expect } from './fixtures/base';\nimport { expectForbidden, expectStatus, shadow } from './fixtures/h';\ntest('A-0001 · t', async ({ api }) => {\n  const res = await api.get('/x');\n${body}\n});\n` };
  return new Extractor({ root: '/tmp', read: (p) => files[p] ?? null }).record('tests/e2e/a.spec.ts');
};
const checks = (r) => r.tests[0].entries.filter((e) => e.type === 'check').map((c) => c.text);

test('a helper parameter given an expression reads as the caller wrote it', () => {
  const inline = rec("  expect(res.status, 'refused').toBe(403);\n  expect(res.json?.meta.status_message).toBe('Forbidden');");
  const helped = rec('  expectForbidden(res);');
  assert.deepEqual(checks(helped), checks(inline));
  assert.deepEqual(checks(helped), ['expect== expr:res.status toBe(403)', 'expect== expr:res.json?.meta.status_message toBe("Forbidden")']);
  // inlining the helper is no drop and no add
  assert.deepEqual(compareRecords(helped, inline, {}).problems, []);
  // a whole expression as the argument is written in place, parenthesised as the caller wrote it
  assert.deepEqual(checks(rec("  expectForbidden(await api.get('/y'));")).slice(0, 1), ["expect== expr:(await api.get('/y')).status toBe(403)"]);
  // a literal argument is a value, not an alias; a shadowing parameter of an inner function keeps its own name
  assert.deepEqual(checks(rec('  expectStatus(res, 200);')), ['expect== expr:res.status toBe(200)']);
  assert.deepEqual(checks(rec('  shadow(res);')), ['expect== true toBe(true)']);
});
