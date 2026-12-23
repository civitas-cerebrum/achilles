// compliance-refactor: what a split test may change in its order, and how a refactor that only renames a value it
// passes is claimed. Found by a suite's close audit: a part that replays a run of the old test in order was paired
// with copies of identical actions in another part and read as reordered; identical checks before and after an action
// were paired the other way round by position; the checks of a part that no longer visits a page the old test visited
// (a read) had no claim to say so; and a check that passes the same value under another name was refused as another
// element. Each still reports what it should: a reorder across a write, a write claimed as a read, a claim outside a
// split, another call or another expected value claimed as a rename.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Extractor } from '../../cli/lib/compliance-refactor/extract.mjs';
import { compareRecords, sameShape } from '../../cli/lib/compliance-refactor/compare.mjs';

const FIX = "import { test as base, expect } from '@playwright/test';\nimport { baseFixture } from '@civitas-cerebrum/element-interactions';\nexport const test = baseFixture(base, 'tests/e2e/page-repository.json');\nexport { expect };\n";
const HELP = `export async function contractOf(api, id) { return (await api.get('/contracts/' + id)).json?.data; }
export async function otherContractOf(api, id) { return (await api.get('/other/' + id)).json?.data; }
`;
// tests: [[title, body], …]
const rec = (tests) => {
  const body = tests.map(([t, b]) => `test('${t}', async ({ api, steps, tdms }) => {\n${b}\n});\n`).join('');
  const files = {
    'tests/e2e/fixtures/base.ts': FIX, 'tests/e2e/fixtures/h.ts': HELP, 'tests/e2e/page-repository.json': '{"pages":[]}',
    'tests/e2e/a.spec.ts': `import { test, expect } from './fixtures/base';\nimport { contractOf, otherContractOf } from './fixtures/h';\n${body}`,
  };
  return new Extractor({ root: '/tmp', read: (p) => files[p] ?? null }).record('tests/e2e/a.spec.ts');
};
const SPLIT = { tests: [{ from: 'A-0001', to: ['A-0001', 'A-0002'], reason: 'split' }] };
const cmp = (before, after, claims = {}) => compareRecords(rec(before), rec(after), { claims });
const kinds = (r) => r.problems.map((p) => p.kind).sort();

// the old test: set-up, a save, a check of it, a second save and the checks of both
const SETUP = "  await steps.navigateTo('/files');\n  await steps.click('upload', 'Files');";
const OLD = [['A-0001 · t', `${SETUP}\n  await steps.click('approve', 'Files');\n  await steps.verifyText('state', 'Files', 'approved');\n  await steps.click('upload', 'Files');\n  await steps.click('sendBack', 'Files');\n  await steps.verifyText('state', 'Files', 'sent back');`]];

test('a split whose parts each replay a run of the old test in order shows no reorder', () => {
  const after = [
    ['A-0001 · approve', `${SETUP}\n  await steps.click('approve', 'Files');\n  await steps.verifyText('state', 'Files', 'approved');`],
    ['A-0002 · send back', `${SETUP}\n  await steps.click('approve', 'Files');\n  await steps.click('upload', 'Files');\n  await steps.click('sendBack', 'Files');\n  await steps.verifyText('state', 'Files', 'sent back');`],
  ];
  assert.deepEqual(kinds(cmp(OLD, after, SPLIT)), []);
  // identical reads, checks and writes spread over the parts (found by a random search over in-order splits; the
  // pairing by text read each as reordered)
  const L = { G: "  await steps.navigateTo('/f');", W: "  await steps.click('save', 'F');", X: "  await steps.click('other', 'F');", V: "  await steps.verifyText('row', 'F', 'due');" };
  const txt = (s) => (s[0] === 'C' ? `  await steps.verifyText('c${s.slice(1)}', 'F', 'x');` : L[s]);
  const lines = (w) => w.split(' ').map(txt).join('\n');
  for (const [b, p1, p2] of [['V C0 G V G X C1', 'G V G X C1', 'V C0'], ['C0 W C1 W X V W W C2', 'W C1', 'C0 W W X V W W C2'], ['V V G C0 C1 G V C2 C3', 'V G C0 C1 G V C2', 'V G G C3']]) {
    const r = cmp([['A-0001 · t', lines(b)]], [['A-0001 · a', lines(p1)], ['A-0002 · b', lines(p2)]], SPLIT);
    assert.ok(!r.problems.some((p) => /reordered/.test(p.kind)), `${b} | ${p1} | ${p2}: ${JSON.stringify(r.problems)}`);
  }
});

test('a split still reports an action moved before a write it followed', () => {
  const before = [['A-0001 · t', "  await steps.navigateTo('/items');\n  await steps.click('create', 'Items');\n  await steps.click('delete', 'Items');\n  await steps.verifyText('count', 'Items', '0');"]];
  const after = [
    ['A-0001 · lists', "  await steps.navigateTo('/items');\n  await steps.verifyText('count', 'Items', '0');"],
    ['A-0002 · delete', "  await steps.navigateTo('/items');\n  await steps.click('delete', 'Items');\n  await steps.click('create', 'Items');\n  await steps.verifyText('count', 'Items', '0');"],
  ];
  const r = cmp(before, after, SPLIT);
  assert.ok(kinds(r).includes('action-reordered'), JSON.stringify(r.problems));
  // the same move claimed as a read is refused: create is a write
  const past = r.problems.find((p) => p.kind === 'action-reordered').detail.match(/after "(.*)" before the edit/)[1];
  const r2 = cmp(before, after, { ...SPLIT, order: [{ test: 'A-0001', past, reason: 'claimed' }] });
  assert.ok(kinds(r2).includes('claim-refused') && kinds(r2).includes('action-reordered'), JSON.stringify(r2.problems));
});

// the old test visits the dashboard in another flow, then reads; the split moves the visit into its own part
const REFUSED = "  const refused = await api.get('/admin');\n  expect(refused.status).toBe(403);";
const VISIT = [['A-0001 · t', `  await steps.navigateTo('/dashboard');\n  await steps.verifyText('title', 'Dash', 'Overview');\n${REFUSED}`]];
const MOVED = [['A-0001 · dashboard', "  await steps.navigateTo('/dashboard');\n  await steps.verifyText('title', 'Dash', 'Overview');"], ['A-0002 · refusals', REFUSED]];
const NAV = 'navigateTo /dashboard';

test('a read a split no longer performs before its checks is claimed (order), and the claim is listed', () => {
  const plain = cmp(VISIT, MOVED, SPLIT);
  assert.deepEqual(kinds(plain), ['check-reordered'], JSON.stringify(plain.problems));
  const past = plain.problems[0].detail.match(/after "(.*)" before the edit/)[1];
  const r = cmp(VISIT, MOVED, { ...SPLIT, order: [{ test: 'A-0001', past, reason: 'a page visit writes nothing' }] });
  assert.deepEqual(kinds(r), [], JSON.stringify(r.problems));
  assert.ok(r.claims.used.some((u) => u.kind === 'order' && u.past === past));
  assert.ok(r.review.some((v) => v.kind === 'order-claim'));
  assert.ok(past.startsWith('navigateTo'), past);
});

test('an order claim never excuses a write, a test that is not split, or an action the test did not perform', () => {
  const WRITE = [['A-0001 · t', "  await steps.click('save', 'Form');\n  await steps.verifyText('refused', 'Api', '403');"]];
  const SPLITW = [['A-0001 · save', "  await steps.click('save', 'Form');"], ['A-0002 · refusals', "  await steps.verifyText('refused', 'Api', '403');"]];
  const plain = cmp(WRITE, SPLITW, SPLIT);
  const past = plain.problems.find((p) => p.kind === 'check-reordered').detail.match(/after "(.*)" before the edit/)[1];
  const r = cmp(WRITE, SPLITW, { ...SPLIT, order: [{ test: 'A-0001', past, reason: 'claimed as a read' }] });
  assert.ok(kinds(r).includes('claim-refused') && kinds(r).includes('check-reordered'), JSON.stringify(r.problems));
  // not split: the same test, the visit dropped before the read
  const one = [['A-0001 · t', `${REFUSED}\n  await steps.navigateTo('/dashboard');\n  await steps.verifyText('title', 'Dash', 'Overview');`]];
  const pastNav = cmp(VISIT, MOVED, SPLIT).problems[0].detail.match(/after "(.*)" before the edit/)[1];
  const r1 = cmp(VISIT, one, { order: [{ test: 'A-0001', past: pastNav, reason: 'not split' }] });
  assert.ok(kinds(r1).includes('claim-refused') && kinds(r1).includes('check-reordered'), JSON.stringify(r1.problems));
  // an action the old test never performed
  const r2 = cmp(VISIT, MOVED, { ...SPLIT, order: [{ test: 'A-0001', past: `${NAV}/nowhere`, reason: 'x' }] });
  assert.ok(kinds(r2).includes('claim-refused'), JSON.stringify(r2.problems));
});

test('identical checks before and after an action pair with the copies on the right side of it in a split', () => {
  const before = [['A-0001 · t', "  await steps.navigateTo('/w');\n  await steps.verifyText('row', 'W', 'due');\n  await steps.click('link', 'W');\n  await steps.verifyText('row', 'W', 'due');"]];
  // the part that follows the link comes first in the split: by position its two copies were taken in the wrong order
  const after = [
    ['A-0001 · follows the link', "  await steps.navigateTo('/w');\n  await steps.verifyText('row', 'W', 'due');\n  await steps.click('link', 'W');\n  await steps.verifyText('row', 'W', 'due');"],
    ['A-0002 · lists', "  await steps.navigateTo('/w');\n  await steps.verifyText('row', 'W', 'due');"],
  ];
  const r = cmp(before, after, SPLIT);
  assert.deepEqual(kinds(r), [], JSON.stringify(r.problems));
  // the copy a later check needs taken by an earlier identical check that a copy in the other part also serves (found
  // by a random search; without the exchange the later check was read as reordered)
  const L = { G: "  await steps.navigateTo('/f');", V: "  await steps.verifyText('row', 'F', 'due');" };
  const lines = (w) => w.split(' ').map((s) => (s[0] === 'C' ? `  await steps.verifyText('c${s.slice(1)}', 'F', 'x');` : L[s])).join('\n');
  const ex = cmp([['A-0001 · t', lines('V G V C0 G C1 C2')]], [['A-0001 · a', lines('G V G C2')], ['A-0002 · b', lines('V G C0 G C1')]], SPLIT);
  assert.deepEqual(kinds(ex), [], JSON.stringify(ex.problems));
  // the only copy after the click gone: the check that followed it is reported
  const gone = [
    ['A-0001 · follows the link', "  await steps.navigateTo('/w');\n  await steps.verifyText('row', 'W', 'due');\n  await steps.click('link', 'W');"],
    ['A-0002 · lists', "  await steps.navigateTo('/w');\n  await steps.verifyText('row', 'W', 'due');"],
  ];
  const r2 = cmp(before, gone, SPLIT);
  assert.ok(kinds(r2).some((k) => k === 'check-reordered' || k === 'check-dropped'), JSON.stringify(r2.problems));
});

test('a check that passes the same value under another name is claimed; another call or expected value is not', () => {
  assert.equal(sameShape('await contractById(api, on.former.id, x.id)', 'await contractById(api, former.id, x.id)'), true);
  assert.equal(sameShape('await readA(api, id)', 'await readB(api, id)'), false);
  assert.equal(sameShape('res.status', 'res.ok'), false);
  assert.equal(sameShape('probe.status', 'answer.status'), false);
  assert.equal(sameShape("f('/a', id)", "f('/b', id)"), false);
  assert.equal(sameShape('f(api, employee.id)', 'f(api, employeeId)'), true);
  assert.equal(sameShape('f(api, emp.id)', 'f(api, emp.managerId)'), false);
  assert.equal(sameShape('transfer(api, from, to)', 'transfer(api, to, from)'), false);
  assert.equal(sameShape('f(a, a)', 'f(b, c)'), false);
  assert.equal(sameShape('f(api, NaN)', 'f(api, id)'), false);
  const before = [['A-0001 · t', "  const on = { former: await tdms.employee() };\n  expect(await contractOf(api, on.former.id)).toEqual(null);"]];
  const after = [['A-0001 · t', "  const former = await tdms.employee();\n  expect(await contractOf(api, former.id)).toEqual(null);"]];
  const plain = cmp(before, after);
  const x = plain.problems.find((p) => p.kind === 'check-dropped');
  if (!x) return; // the reading by value pairs them already
  const aText = (r) => r.tests[0].added[0];
  const claim = (afterText) => ({ checks: [{ test: 'A-0001', before: x.text, after: [afterText], reason: 'the same former employee under the name the test gave it' }] });
  const ok = cmp(before, after, claim(aText(plain)));
  assert.deepEqual(kinds(ok), [], JSON.stringify(ok.problems));
  // another call
  const other = [['A-0001 · t', "  const former = await tdms.employee();\n  expect(await otherContractOf(api, former.id)).toEqual(null);"]];
  const p2 = cmp(before, other);
  const r2 = cmp(before, other, claim(aText(p2)));
  assert.ok(kinds(r2).includes('claim-refused'), JSON.stringify(r2.problems));
  // another expected value
  const exp = [['A-0001 · t', "  const former = await tdms.employee();\n  expect(await contractOf(api, former.id)).toEqual(undefined);"]];
  const p3 = cmp(before, exp);
  const r3 = cmp(before, exp, claim(aText(p3)));
  assert.ok(kinds(r3).includes('claim-refused') || kinds(r3).includes('check-changed'), JSON.stringify(r3.problems));
});

test('an order claim never excuses a check that reads the page the action opened', () => {
  // the dashboard title moved into the part that never opens the dashboard
  const away = [['A-0001 · dashboard', "  await steps.navigateTo('/dashboard');"], ['A-0002 · title', `  await steps.verifyText('title', 'Dash', 'Overview');\n${REFUSED}`]];
  const plain = cmp(VISIT, away, SPLIT);
  const past = plain.problems.find((p) => p.kind === 'check-reordered').detail.match(/after "(.*)" before the edit/)[1];
  const r = cmp(VISIT, away, { ...SPLIT, order: [{ test: 'A-0001', past, reason: 'claimed' }] });
  assert.ok(r.problems.some((p) => p.kind === 'check-reordered' && p.text.includes('Dash.title')), JSON.stringify(r.problems));
});

test('identical reads on both sides of a write: a read and its check moved before the write still show', () => {
  const N = "  await steps.navigateTo('/items');"; const W = "  await steps.click('add', 'Items');";
  const V1 = "  await steps.verifyText('count', 'Items', '1');"; const V2 = "  await steps.verifyText('count', 'Items', '2');";
  const before = [['A-0001 · t', [N, V1, W, N, V2].join('\n')]];
  const moved = [['A-0001 · a', [N, V1, N, V2, W].join('\n')], ['A-0002 · b', [N, V1, W].join('\n')]];
  const r = cmp(before, moved, SPLIT);
  assert.ok(r.problems.some((p) => /reordered/.test(p.kind)), JSON.stringify(r.problems));
  // kept in order: nothing to report
  const kept = [['A-0001 · a', [N, V1, W, N, V2].join('\n')], ['A-0002 · b', [N, V1, W].join('\n')]];
  assert.deepEqual(kinds(cmp(before, kept, SPLIT)), []);
});

test('a check a helper made on its parameter, inlined into the test, is claimed under the test\'s name', () => {
  // the response held in one name the test assigns twice: the record cannot read its value, so pairing by value does not
  const H = `import { expect } from './base';\nexport function expectRefused(probe, status) { expect(probe.status).toBe(status); }\n`;
  const recH = (body) => {
    const files = {
      'tests/e2e/fixtures/base.ts': FIX, 'tests/e2e/fixtures/h.ts': H, 'tests/e2e/page-repository.json': '{"pages":[]}',
      'tests/e2e/a.spec.ts': `import { test, expect } from './fixtures/base';\nimport { expectRefused } from './fixtures/h';\ntest('A-0001 · t', async ({ api }) => {\n${body}\n});\n`,
    };
    return new Extractor({ root: '/tmp', read: (p) => files[p] ?? null }).record('tests/e2e/a.spec.ts');
  };
  const before = recH("  expectRefused(await api.get('/s'), 403);\n  expectRefused(await api.put('/s', {}), 403);");
  const inline = (read) => recH(`  let answer = await api.get('/s');\n  expect(${read}).toBe(403);\n  answer = await api.put('/s', {});\n  expect(${read}).toBe(403);`);
  const claim = (after) => ({ checks: [0, 1].map(() => ({ test: 'A-0001', before: 'expect== expr:probe.status toBe(403)', after: [after], reason: 'the helper inlined' })) });
  const plain = compareRecords(before, inline('answer.status'), { claims: {} });
  assert.deepEqual(kinds(plain), ['check-dropped', 'check-dropped'], JSON.stringify(plain.problems));
  const ok = compareRecords(before, inline('answer.status'), { claims: claim('expect== expr:answer.status toBe(403)') });
  assert.deepEqual(kinds(ok), [], JSON.stringify(ok.problems));
  // another property read is not the same check
  const r1 = compareRecords(before, inline('answer.ok'), { claims: claim('expect== expr:answer.ok toBe(403)') });
  assert.ok(kinds(r1).includes('claim-refused'), JSON.stringify(r1.problems));
  // a check the test made itself (no helper) is not renamed this way
  const own = recH("  let probe = await api.get('/s');\n  expect(probe.status).toBe(403);\n  probe = await api.put('/s', {});\n  expect(probe.status).toBe(403);");
  const r2 = compareRecords(own, inline('answer.status'), { claims: claim('expect== expr:answer.status toBe(403)') });
  assert.ok(kinds(r2).includes('claim-refused'), JSON.stringify(r2.problems));
});

test('an order claim on a read never excuses a read that also moved before a write, or before an unclaimed read', () => {
  const W = "  await steps.click('save', 'Form');"; const N = "  await steps.navigateTo('/dashboard');"; const M = "  await steps.navigateTo('/items');";
  const G = "  const r = await steps.requestGet('/items');"; const E = '  expect(r.body.count).toBe(1);';
  const other = ['A-0002 · b', [N, "  await steps.verifyText('title', 'Dash', 'Overview');"].join('\n')];
  const run = (b, a) => cmp([['A-0001 · t', b.join('\n')]], [['A-0001 · a', a.join('\n')], other], { ...SPLIT, order: [{ test: 'A-0001', past: 'navigateTo "/dashboard"', reason: 'a visit writes nothing' }] });
  const moved = (r) => r.problems.filter((p) => p.kind === 'action-reordered').map((p) => p.detail);
  // the count read before the save, checked after it
  const stale = moved(run([W, N, G, E], [G, W, N, E]));
  assert.equal(stale.length, 1); assert.match(stale[0], /click/);
  const unclaimed = moved(run([M, N, G, E], [G, M, N, E]));
  assert.equal(unclaimed.length, 1); assert.match(unclaimed[0], /"\/items"/);
  // past the claimed visit alone, still after the save
  assert.deepEqual(moved(run([W, N, G, E], [W, G, N, E])), []);
});
