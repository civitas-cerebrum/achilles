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
export function expectOk(res) { expect(res.status).toBe(200); }
export async function readList(api, path) {
  const res = await api.get(path);
  expect(res.status).toBe(200);
  return res.json?.data;
}
`;
const rec = (body) => {
  const files = {
    'tests/e2e/fixtures/base.ts': FIX, 'tests/e2e/fixtures/h.ts': HELP, 'tests/e2e/page-repository.json': '{"pages":[]}',
    'tests/e2e/a.spec.ts': `import { test, expect } from './fixtures/base';\nimport { expectFirstRow, expectForbidden, readProbes, readList, expectOk } from './fixtures/h';\ntest('A-0001 · t', async ({ api, owner, tdms, page }) => {\n${body}\n});\n`,
  };
  return new Extractor({ root: '/tmp', read: (p) => files[p] ?? null }).record('tests/e2e/a.spec.ts');
};
const problems = (before, after) => compareRecords(rec(before), rec(after), {}).problems.map((p) => `${p.kind} ${p.text ?? ''}`.trim());
const kinds = (before, after) => compareRecords(rec(before), rec(after), {}).problems.map((p) => p.kind).sort();

test('j14-widgets: a helper inlined with its own names kept as locals is the same check', () => {
  const before = "  const list = await readList(api, '/w');\n  const employee = await tdms.employee();\n  expectFirstRow(list, employee);";
  // the refactor inlines the helper and keeps its parameter names
  const kept = "  const list = await readList(api, '/w');\n  const employee = await tdms.employee();\n  const [served, passed] = [list, employee];\n  const row = served.rows[0];\n  expect(served.total).toBe(1);\n  expect(row.employee_id).toBe(passed.id);";
  assert.deepEqual(problems(before, kept), []);
  // and with the caller's names
  const renamed = "  const list = await readList(api, '/w');\n  const employee = await tdms.employee();\n  expect(list.total).toBe(1);\n  expect(list.rows[0].employee_id).toBe(employee.id);";
  assert.deepEqual(problems(before, renamed), []);
  // the suite's own shape: one pair of names reassigned for each row, each time to what the helper was given
  const twoRows = "  const list = await readList(api, '/w');\n  const a = await tdms.employee();\n  const b = await tdms.employee();\n  expectFirstRow(list, a);\n  expectFirstRow(list, b);";
  const reassigned = "  const list = await readList(api, '/w');\n  const a = await tdms.employee();\n  const b = await tdms.employee();\n  let [served, passed] = [list, a];\n  let row = served.rows[0];\n  expect(served.total).toBe(1);\n  expect(row.employee_id).toBe(passed.id);\n  [served, passed] = [list, b];\n  row = served.rows[0];\n  expect(served.total).toBe(1);\n  expect(row.employee_id).toBe(passed.id);";
  assert.deepEqual(problems(twoRows, reassigned), []);
  // reassigned to the other employee for the second row: the second check reads another value
  const swapped = "  const list = await readList(api, '/w');\n  const a = await tdms.employee();\n  const b = await tdms.employee();\n  let [served, passed] = [list, a];\n  let row = served.rows[0];\n  expect(served.total).toBe(1);\n  expect(row.employee_id).toBe(passed.id);\n  [served, passed] = [list, a];\n  row = served.rows[0];\n  expect(served.total).toBe(1);\n  expect(row.employee_id).toBe(passed.id);";
  assert.ok(kinds(twoRows, swapped).some((k) => k === 'check-dropped' || k === 'check-changed'), JSON.stringify(problems(twoRows, swapped)));
  // a changed expected value is still reported, under either name
  const changed = "  const list = await readList(api, '/w');\n  const employee = await tdms.employee();\n  const [served, passed] = [list, employee];\n  expect(served.total).toBe(2);\n  expect(served.rows[0].employee_id).toBe(passed.id);";
  assert.deepEqual(kinds(before, changed).filter((k) => k === 'check-changed' || k === 'check-dropped').length, 1, JSON.stringify(kinds(before, changed)));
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

test('the same reading at another time is another value: a read moved before the action it proved is reported', () => {
  // the delete proof (the writes are page actions here; in a suite the api client's own requests): the 404 is read
  // after the delete; moved to before the create it holds whatever the delete does
  const before = "  const r0 = await api.get('/items/7');\n  await page.click('#create-7');\n  await page.click('#delete-7');\n  const r2 = await api.get('/items/7');\n  expect(r2.status).toBe(404);";
  const moved = "  const a0 = await api.get('/items/7');\n  expect(a0.status).toBe(404);\n  await page.click('#create-7');\n  await page.click('#delete-7');\n  const a2 = await api.get('/items/7');";
  assert.ok(kinds(before, moved).includes('check-dropped'), JSON.stringify(problems(before, moved)));
  // renamed in place it is the same check
  const renamed = "  const a0 = await api.get('/items/7');\n  await page.click('#create-7');\n  await page.click('#delete-7');\n  const gone = await api.get('/items/7');\n  expect(gone.status).toBe(404);";
  assert.deepEqual(problems(before, renamed), []);
  // two reads of one path around a write that swap their expected values
  const two = "  const r1 = await api.get('/items/7');\n  expect(r1.status).toBe(200);\n  await page.click('#delete-7');\n  const r2 = await api.get('/items/7');\n  expect(r2.status).toBe(404);";
  const swapped = "  const x1 = await api.get('/items/7');\n  expect(x1.status).toBe(404);\n  await page.click('#delete-7');\n  const x2 = await api.get('/items/7');\n  expect(x2.status).toBe(200);";
  assert.ok(kinds(two, swapped).length > 0, 'a swap of expected values is reported');
});

test('a helper\'s name read for another response is no partner', () => {
  // the helper is given /x before; the refactor writes the helper's name for /y and checks /x nowhere
  const before = "  const r1 = await api.get('/x');\n  const r2 = await api.get('/y');\n  expectOk(r1);";
  const after = "  const r1 = await api.get('/x');\n  const r2 = await api.get('/y');\n  const res = r2;\n  expect(res.status).toBe(200);";
  assert.ok(kinds(before, after).includes('check-dropped'), JSON.stringify(problems(before, after)));
  // the helper on both responses before; after, /y checked twice and /x never
  const both = "  const r1 = await api.get('/x');\n  const r2 = await api.get('/y');\n  expectOk(r1);\n  expectOk(r2);";
  const twice = "  const r1 = await api.get('/x');\n  const r2 = await api.get('/y');\n  expectOk(r2);\n  const res = r2;\n  expect(res.status).toBe(200);";
  assert.ok(kinds(both, twice).includes('check-dropped'), JSON.stringify(problems(both, twice)));
  // the helper's name kept for the response it was given is the same check
  const kept = "  const r1 = await api.get('/x');\n  const r2 = await api.get('/y');\n  const res = r1;\n  expect(res.status).toBe(200);";
  assert.deepEqual(problems(before, kept), []);
});

test('a write through the api is a write: a read moved before an api delete is reported', () => {
  const before = "  const r0 = await api.get('/items/7');\n  await api.post('/items', { id: 7 });\n  await api.delete('/items/7');\n  const r2 = await api.get('/items/7');\n  expect(r2.status).toBe(404);";
  const moved = "  const a0 = await api.get('/items/7');\n  expect(a0.status).toBe(404);\n  await api.post('/items', { id: 7 });\n  await api.delete('/items/7');\n  const a2 = await api.get('/items/7');";
  assert.ok(kinds(before, moved).includes('check-dropped'), JSON.stringify(problems(before, moved)));
  const renamed = "  const a0 = await api.get('/items/7');\n  await api.post('/items', { id: 7 });\n  await api.delete('/items/7');\n  const gone = await api.get('/items/7');\n  expect(gone.status).toBe(404);";
  assert.deepEqual(problems(before, renamed), []);
});

test('a helper\'s name is no partner where it holds another response in any shape', () => {
  const before = "  const r1 = await api.get('/x');\n  const r2 = await api.get('/y');\n  expectOk(r1);";
  // a fresh read under the helper's name
  const fresh = "  const r1 = await api.get('/x');\n  const res = await api.get('/y');\n  expect(res.status).toBe(200);";
  assert.ok(kinds(before, fresh).includes('check-dropped'), JSON.stringify(problems(before, fresh)));
  // an object built from the other response
  const prop = "  const r1 = await api.get('/x');\n  const r2 = await api.get('/y');\n  const res = { status: r2.status };\n  expect(res.status).toBe(200);";
  assert.ok(kinds(before, prop).includes('check-dropped'), JSON.stringify(problems(before, prop)));
  // a name given another value later
  const rebound = "  const r1 = await api.get('/x');\n  const r2 = await api.get('/y');\n  let res = r1;\n  res = r2;\n  expect(res.status).toBe(200);";
  assert.ok(kinds(before, rebound).includes('check-dropped'), JSON.stringify(problems(before, rebound)));
});

test('another session, another id or writes in another order: the same text is another value', () => {
  const before = "  const r1 = await api.get('/x');\n  const r2 = await owner.get('/x');\n  expectOk(r1);";
  const otherSession = "  const r1 = await api.get('/x');\n  const res = await owner.get('/x');\n  expect(res.status).toBe(200);";
  assert.ok(kinds(before, otherSession).includes('check-dropped'), JSON.stringify(problems(before, otherSession)));
  // two values made by calls written alike are two values
  const ids = "  const a = await tdms.employee();\n  const b = await tdms.employee();\n  const r1 = await api.get('/u/' + a.id);\n  const r2 = await api.get('/u/' + b.id);\n  expectOk(r1);";
  const otherId = "  const a = await tdms.employee();\n  const b = await tdms.employee();\n  const r1 = await api.get('/u/' + a.id);\n  const res = await api.get('/u/' + b.id);\n  expect(res.status).toBe(200);";
  assert.ok(kinds(ids, otherId).includes('check-dropped'), JSON.stringify(problems(ids, otherId)));
  // the state a read saw is the writes before it: a delete moved after the read, with another write still before it
  const writes = "  await api.delete('/items/7');\n  await api.patch('/other');\n  const r = await api.get('/items/7');\n  expect(r.status).toBe(404);";
  const reordered = "  await api.patch('/other');\n  const a = await api.get('/items/7');\n  expect(a.status).toBe(404);\n  await api.delete('/items/7');";
  assert.ok(kinds(writes, reordered).includes('check-dropped'), JSON.stringify(problems(writes, reordered)));
});
