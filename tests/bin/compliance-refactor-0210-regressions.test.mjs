// compliance-refactor: the 0.2.10 regressions found by a suite's close audit. #147 wrote a helper's checks with the
// caller's names (`row.employee_id` became `served.rows[0].employee_id`); a refactor that inlines the helper and keeps
// its names read as dropped and added checks. And since 0.2.9 follows callbacks, checks a refactor reaches another way
// (`probe.status` of a helper given `await api.get(PATH)`, `reads.list.status` of a helper that returns the answers)
// were read as dropped. Both are recording artefacts: the comparison reads such checks as the same check, and still
// reports one whose value, session or expected value changed. Minimised from the suite's j14-widgets and j12 files.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Extractor } from '../../cli/lib/compliance-refactor/extract.mjs';
import { compareRecords } from '../../cli/lib/compliance-refactor/compare.mjs';

const FIX = "import { test as base, expect } from '@playwright/test';\nimport { baseFixture } from '@civitas-cerebrum/element-interactions';\nexport const test = baseFixture(base, 'tests/e2e/page-repository.json');\nexport { expect };\n";
const HELP = `import { expect } from '@playwright/test';
export function expectFirstRow(served, passed) {
  const row = served.rows[0];
  expect(served.total).toBe(1);
  expect(row.employee_id).toBe(passed.id);
}
export function expectForbidden(probe) {
  expect(probe.status).toBe(403);
  expect(probe.json?.meta.status_message).toBe('Forbidden');
}
export async function readProbes(api, hires) {
  const list = await api.get('/api/hire');
  const other = await api.get('/api/hire/' + hires.other.id);
  return { list, other };
}
export async function readList(api, path) {
  const res = await api.get(path);
  expect(res.status).toBe(200);
  return res.json?.data;
}
`;
const rec = (body) => {
  const files = {
    'tests/e2e/fixtures/base.ts': FIX, 'tests/e2e/fixtures/h.ts': HELP, 'tests/e2e/page-repository.json': '{"pages":[]}',
    'tests/e2e/a.spec.ts': `import { test, expect } from './fixtures/base';\nimport { expectFirstRow, expectForbidden, readProbes, readList } from './fixtures/h';\ntest('A-0001 · t', async ({ api, owner, tdms }) => {\n${body}\n});\n`,
  };
  return new Extractor({ root: '/tmp', read: (p) => files[p] ?? null }).record('tests/e2e/a.spec.ts');
};
const problems = (before, after) => compareRecords(rec(before), rec(after), {}).problems.map((p) => `${p.kind} ${p.subject ?? p.entry ?? ''}`.trim());
const kinds = (before, after) => compareRecords(rec(before), rec(after), {}).problems.map((p) => p.kind).sort();

test('j14-widgets: a helper inlined with its own names kept as locals is the same check', () => {
  const before = "  const list = await readList(api, '/w');\n  const employee = await tdms.employee();\n  expectFirstRow(list, employee);";
  // the refactor inlines the helper and keeps its parameter names
  const kept = "  const list = await readList(api, '/w');\n  const employee = await tdms.employee();\n  const [served, passed] = [list, employee];\n  const row = served.rows[0];\n  expect(served.total).toBe(1);\n  expect(row.employee_id).toBe(passed.id);";
  assert.deepEqual(problems(before, kept), []);
  // and with the caller's names
  const renamed = "  const list = await readList(api, '/w');\n  const employee = await tdms.employee();\n  expect(list.total).toBe(1);\n  expect(list.rows[0].employee_id).toBe(employee.id);";
  assert.deepEqual(problems(before, renamed), []);
  // a changed expected value is still reported, under either name
  const changed = "  const list = await readList(api, '/w');\n  const employee = await tdms.employee();\n  const [served, passed] = [list, employee];\n  expect(served.total).toBe(2);\n  expect(served.rows[0].employee_id).toBe(passed.id);";
  assert.ok(['check-changed', 'check-dropped'].includes(kinds(before, changed)[0]), JSON.stringify(kinds(before, changed)));
  // a check of another value is no partner
  const other = "  const list = await readList(api, '/w');\n  const employee = await tdms.employee();\n  const [served, passed] = [list, employee];\n  expect(served.total).toBe(1);\n  expect(served.rows[0].hire_id).toBe(passed.id);";
  assert.ok(kinds(before, other).includes('check-dropped'), JSON.stringify(kinds(before, other)));
});

test('j12: a check a helper made of `await api.get(PATH)` and the same answer returned by another helper are the same check', () => {
  const before = "  expectForbidden(await api.get('/api/hire'));";
  const after = "  const reads = await readProbes(api, { other: { id: 'x' } });\n  expect(reads.list.status).toBe(403);\n  expect(reads.list.json?.meta.status_message).toBe('Forbidden');";
  const r = compareRecords(rec(before), rec(after), {});
  assert.deepEqual(r.problems.filter((p) => p.kind.startsWith('check')), [], JSON.stringify(r.problems));
  // the answer of another path is another value
  const otherPath = "  const reads = await readProbes(api, { other: { id: 'x' } });\n  expect(reads.other.status).toBe(403);\n  expect(reads.other.json?.meta.status_message).toBe('Forbidden');";
  assert.ok(kinds(before, otherPath).includes('check-dropped'));
  // the same path asked by another session is another value
  const otherUser = "  const reads = await readProbes(owner, { other: { id: 'x' } });\n  expect(reads.list.status).toBe(403);\n  expect(reads.list.json?.meta.status_message).toBe('Forbidden');";
  assert.ok(kinds(before, otherUser).includes('check-dropped'));
  // the same value with another expected status is reported
  const weaker = "  const reads = await readProbes(api, { other: { id: 'x' } });\n  expect(reads.list.status).toBe(200);\n  expect(reads.list.json?.meta.status_message).toBe('Forbidden');";
  assert.ok(kinds(before, weaker).some((k) => k === 'check-dropped' || k === 'check-changed'), JSON.stringify(kinds(before, weaker)));
});

test('j12: a property read from a helper\'s answer is read as the call that made it', () => {
  const before = "  const data = await readList(api, '/r');\n  expect(data.state).toBe('in_review');";
  const after = "  const res = await api.get('/r');\n  expect(res.status).toBe(200);\n  const answer = res.json?.data;\n  expect(answer.state).toBe('in_review');";
  assert.deepEqual(problems(before, after), []);
});
