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
export function reassign(probe) { probe = probe.body; expect(probe.status).toBe(200); }
export function reassignFor(probe) { for (probe in {}) {} expect(probe.status).toBe(200); }
export function pollNested(probe) { return expect.poll(() => [1].filter((probe) => probe).length + probe.status).toBe(1); }
export function pollNamed(probe) { return expect.poll(function probe() { return probe.name; }).toBe('probe'); }
export function shorthand(probe) { expect({ probe }).toEqual({ probe }); }
export function nested(name) { expect([1].map((name) => name + 1)).toEqual([2]); expect(name.length).toBe(3); }
export async function withApi(api, body) { const client = { token: api.token }; return body(client); }
export function spreadh(x, y) { expect(y.status).toBe(201); }
export function pollh(r) { return expect.poll((r) => r.status).toBe(200); }
export function destructure(probe) { [probe] = [probe.body]; expect(probe.status).toBe(204); }
export function pollLocal(probe) { return expect.poll(() => { const probe = mk(); return probe.status; }).toBe(1); }
`;
const rec = (body) => {
  const files = { 'tests/e2e/fixtures/base.ts': FIX, 'tests/e2e/fixtures/h.ts': HELP, 'tests/e2e/page-repository.json': '{"pages":[]}', 'tests/e2e/a.spec.ts': `import { test, expect } from './fixtures/base';\nimport { expectForbidden, expectStatus, shadow, reassign, reassignFor, pollNested, pollNamed, shorthand, nested, withApi, spreadh, pollh, destructure, pollLocal } from './fixtures/h';\ntest('A-0001 · t', async ({ api }) => {\n  const res = await api.get('/x');\n${body}\n});\n` };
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
  // a property chain is written in place; an expression argument keeps the parameter's name (a refactor extracts it
  // into a variable before inlining)
  assert.deepEqual(checks(rec('  expectForbidden(res.body);')).slice(0, 1), ['expect== expr:res.body.status toBe(403)']);
  assert.deepEqual(checks(rec("  expectForbidden(await api.get('/y'));")).slice(0, 1), ['expect== expr:probe.status toBe(403)']);
  // a literal argument is a value, not an alias; a shadowing parameter of an inner function keeps its own name
  assert.deepEqual(checks(rec('  expectStatus(res, 200);')), ['expect== expr:res.status toBe(200)']);
  assert.deepEqual(checks(rec('  shadow(res);')), ['expect== true toBe(true)']);
  // a reassigned parameter keeps its name; a shorthand property keeps its key; a nested function's own parameter is not
  // written over
  assert.deepEqual(checks(rec('  reassign(res);')), ['expect== expr:probe.status toBe(200)']);
  assert.deepEqual(checks(rec('  reassignFor(res);')), ['expect== expr:probe.status toBe(200)']);
  assert.match(checks(rec('  shorthand(res);'))[0], /\{ probe: res \}/);
  assert.deepEqual(checks(rec('  nested(res);')), ['expect== [2] toEqual([2])', 'expect== expr:res.length toBe(3)']);
  // a callback the test hands a helper keeps its own parameter names, and a callback the reader runs itself is not
  // written as its own source
  assert.deepEqual(checks(rec('  await withApi(api, async (c) => { expect(c.token).toBe(1); });')), ['expect== expr:c.token toBe(1)']);
  assert.deepEqual(checks(rec("  await api.get('/z').then((r) => expect(r.status).toBe(200));")), ['expect== expr:r.status toBe(200)']);
  // a callback passed by name to a call the reader runs itself is no direct call either
  assert.deepEqual(checks(rec("  const chk = (r) => expect(r.status).toBe(200);\n  await api.get('/z').then(chk);")), ['expect== expr:r.status toBe(200)']);
  assert.deepEqual(checks(rec("  await api.get('/z').then(expectForbidden);")).slice(0, 1), ['expect== expr:probe.status toBe(403)']);
  // after a spread, arguments and parameters no longer line up: no alias
  assert.deepEqual(checks(rec('  const xs = [res, res];\n  spreadh(...xs, res.body);')), ['expect== expr:y.status toBe(201)']);
  // a function given whole keeps its own parameter's name
  assert.match(checks(rec('  pollh(res);'))[0], /\(r\) => r\.status/);
  // a parameter reassigned through a pattern keeps its name; a name a whole function declares for itself is its own
  assert.deepEqual(checks(rec('  destructure(res);')), ['expect== expr:probe.status toBe(204)']);
  assert.match(checks(rec('  pollLocal(res);'))[0], /const probe = mk\(\); return probe\.status;/);
  // a nested function's own parameter does not hide the outer name, and a named function expression owns its name
  assert.match(checks(rec('  pollNested(res);'))[0], /\+ res\.status/);
  assert.match(checks(rec('  pollNamed(res);'))[0], /return probe\.name;/);
});
