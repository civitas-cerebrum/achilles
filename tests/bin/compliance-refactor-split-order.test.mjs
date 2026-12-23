// compliance-refactor: an order claim names what moved in a split test and the read it moved past, and covers that move
// only. The rule these tests hold: without a claim the comparison reports what it reported before order claims (a copy of
// it is kept in tests/fixtures), and a claim never hides a move past anything that writes or may write. Also: a check
// that passes the same value under another name is claimed as a check, never another call, value or property.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Extractor } from '../../cli/lib/compliance-refactor/extract.mjs';
import { compareRecords, sameShape } from '../../cli/lib/compliance-refactor/compare.mjs';
import { compareRecords as compareBefore } from '../fixtures/compare-before-order-claims.mjs';

const FIX = "import { test as base, expect } from '@playwright/test';\nimport { baseFixture } from '@civitas-cerebrum/element-interactions';\nexport const test = baseFixture(base, 'tests/e2e/page-repository.json');\nexport { expect };\n";
const HELP = `export async function contractOf(api, id) { return (await api.get('/contracts/' + id)).json?.data; }
export async function otherContractOf(api, id) { return (await api.get('/other/' + id)).json?.data; }
`;
// tests: [[title, body], …]
const rec = (tests) => {
  const body = tests.map(([t, b]) => `test('${t}', async ({ api, steps, tdms }) => {\n${b}\n});\n`).join('');
  const files = {
    'tests/e2e/fixtures/base.ts': FIX, 'tests/e2e/fixtures/h.ts': HELP, 'tests/e2e/page-repository.json': '{"pages":[]}',
    'tests/e2e/a.spec.ts': `import { test, expect } from './fixtures/base';\nimport { contractOf, otherContractOf } from './fixtures/h';\nimport { settle } from 'some-lib';\n${body}`,
  };
  return new Extractor({ root: '/tmp', read: (p) => files[p] ?? null }).record('tests/e2e/a.spec.ts');
};
const SPLIT = { tests: [{ from: 'A-0001', to: ['A-0001', 'A-0002'], reason: 'split' }] };
const cmp = (before, after, claims = {}) => compareRecords(rec(before), rec(after), { claims });
const kinds = (r) => r.problems.map((p) => p.kind).sort();
const reordered = (r) => r.problems.filter((p) => /reordered/.test(p.kind));

// the forms a write takes in a spec: an action, a conditional one, a request, a call on the api, a helper not followed
const WRITES = {
  action: (n) => `  await steps.click('${n}', 'Form');`, conditional: (n) => `  if (process.env.SLOW) await steps.click('${n}', 'Form');`,
  request: (n) => `  await steps.requestPost('/${n}', {});`, call: (n) => `  await api.post('/${n}', {});`, helper: (n) => `  await settle('${n}');`,
};
const VISIT = "  await steps.navigateTo('/dashboard');"; const LIST = "  await steps.navigateTo('/items');"; const TITLE = "  await steps.verifyText('title', 'Dash', 'Overview');";
const READ = "  const r = await steps.requestGet('/count');"; const HELD = '  expect(r.body.count).toBe(1);';
const one = (id, ...l) => [`${id} · t`, l.join('\n')];
const PAST = 'navigateTo "/dashboard"';
/** Every reorder found is claimed as a move past the visit: the widest claim an author could write. */
const claimAll = (before, after, past = [PAST]) => {
  const moved = [...new Set(reordered(cmp(before, after, SPLIT)).map((p) => p.text))];
  return { ...SPLIT, order: past.map((t) => ({ test: 'A-0001', past: t, moved, reason: 'a visit writes nothing' })) };
};

test('a read and its check that no longer follow a visit are claimed by name; each is listed for the reviewer', () => {
  const before = [one('A-0001', VISIT, TITLE, READ, HELD)]; const after = [one('A-0001', VISIT, TITLE), one('A-0002', READ, HELD)];
  const plain = cmp(before, after, SPLIT);
  assert.deepEqual(kinds(plain), ['check-reordered'], JSON.stringify(plain.problems));
  const claims = claimAll(before, after); const r = cmp(before, after, claims);
  assert.deepEqual(kinds(r), [], JSON.stringify(r.problems));
  assert.deepEqual(r.review.filter((v) => v.kind === 'order-claim').map((v) => v.text), [`${plain.problems[0].text} no longer runs after ${PAST}`]);
  assert.ok(r.claims.used.some((u) => u.kind === 'order' && u.past === PAST)); assert.deepEqual(r.claims.unused, []);
  // the claim covers what it names, and nothing else; one that covers nothing is unused
  const other = cmp(before, after, { ...SPLIT, order: [{ ...claims.order[0], moved: ['requestGet "/other"'] }] });
  assert.deepEqual(kinds(other), ['check-reordered']); assert.deepEqual(other.claims.unused, [`order ${PAST}`]);
  // the same claims object read again gives the same report
  assert.deepEqual(cmp(before, after, claims), r);
});

test('no claim hides a read or a check that moved before a write, in any form a write takes', () => {
  for (const [form, w] of Object.entries(WRITES)) {
    const W = w('save'); const before = [one('A-0001', W, VISIT, READ, HELD, TITLE)]; const rest = one('A-0002', W, VISIT, TITLE);
    const cases = {
      'the read before the write, its check after it': one('A-0001', READ, W, VISIT, HELD),
      'the read and its check before the write': one('A-0001', READ, HELD, W, VISIT),
      'the write gone from their part': one('A-0001', READ, HELD),
    };
    for (const [name, part] of Object.entries(cases)) {
      const plain = reordered(cmp(before, [part, rest], SPLIT));
      assert.ok(plain.length, `${form}, ${name}: reported without a claim`);
      assert.deepEqual(reordered(cmp(before, [part, rest], claimAll(before, [part, rest]))), plain, `${form}, ${name}`);
    }
    // still after the write, before the visit alone: covered
    const fine = [one('A-0001', W, READ, HELD, VISIT), rest];
    assert.ok(reordered(cmp(before, fine, SPLIT)).length, form);
    assert.deepEqual(reordered(cmp(before, fine, claimAll(before, fine))), [], form);
    // a write that ran after them and now runs before them lies between the old place and the new one
    const later = [one('A-0001', VISIT, READ, HELD, W, TITLE)]; const between = [one('A-0001', W, READ, HELD), one('A-0002', VISIT, W, TITLE)];
    const found = reordered(cmp(later, between, SPLIT));
    assert.ok(found.length, form);
    assert.deepEqual(reordered(cmp(later, between, claimAll(later, between))), found, form);
  }
});

test('two writes the record cannot tell apart are not taken for each other', () => {
  // call:api.post twice: the read ran after the first and now runs after the second alone
  const [P1, P2] = ['a', 'b'].map(WRITES.call);
  const before = [one('A-0001', P1, VISIT, READ, HELD, P2, TITLE)]; const after = [one('A-0001', P2, READ, HELD, P1, VISIT), one('A-0002', P1, VISIT, P2, TITLE)];
  const plain = reordered(cmp(before, after, SPLIT));
  assert.ok(plain.length); assert.deepEqual(reordered(cmp(before, after, claimAll(before, after))), plain);
});

test('a part that reads before the save it followed is reported, also where another part keeps the order', () => {
  const W = WRITES.action('save');
  const r = cmp([one('A-0001', W, READ, HELD, TITLE)], [one('A-0001', READ, W, HELD), one('A-0002', W, READ, TITLE)], SPLIT);
  assert.ok(kinds(r).includes('action-reordered'), JSON.stringify(r.problems));
});

test('a move past two reads needs both named; a check that reads the page is never covered', () => {
  const before = [one('A-0001', LIST, VISIT, READ, HELD, TITLE)]; const after = [one('A-0001', READ, HELD, LIST, VISIT), one('A-0002', LIST, VISIT, TITLE)];
  assert.ok(reordered(cmp(before, after, claimAll(before, after))).length);
  assert.deepEqual(reordered(cmp(before, after, claimAll(before, after, [PAST, 'navigateTo "/items"']))), []);
  const page = [one('A-0001', VISIT, READ, HELD), one('A-0002', TITLE)]; const b2 = [one('A-0001', VISIT, TITLE, READ, HELD)];
  assert.ok(reordered(cmp(b2, page, claimAll(b2, page))).some((p) => p.text.includes('Dash.title')));
});

test('an order claim is refused on a write, a test that is not split, an unknown action, or without what moved', () => {
  const W = WRITES.action('save'); const before = [one('A-0001', W, VISIT, TITLE, READ, HELD)]; const after = [one('A-0001', W, VISIT, TITLE), one('A-0002', READ, HELD)];
  const moved = [reordered(cmp(before, after, SPLIT))[0].text];
  const refused = (claim, a = after, base = SPLIT) => { const r = cmp(before, a, { ...base, order: [{ test: 'A-0001', past: PAST, moved, reason: 'x', ...claim }] }); return kinds(r).includes('claim-refused') && (a !== after || reordered(r).length > 0); };
  assert.ok(refused({ past: 'click repo=Form.save' })); assert.ok(refused({ past: 'navigateTo "/nowhere"' }));
  assert.ok(refused({ moved: undefined })); assert.ok(refused({ moved: [] }));
  assert.ok(refused({}, [one('A-0001', W, READ, HELD, VISIT, TITLE)], {}));
});

test('property: without a claim every reorder is reported as before order claims; no claim hides one past a write', () => {
  let seed = 20261223; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const forms = Object.keys(WRITES); const seen = { reported: 0, covered: 0, held: Object.fromEntries(forms.map((f) => [f, 0])) };
  const shuffle = (l) => { const o = [...l]; for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [o[i], o[j]] = [o[j], o[i]]; } return o; };
  const line = (t) => (t.k === 'w' ? WRITES[t.form](t.n) : t.k === 'v' ? `  await steps.navigateTo('/${t.n}');` : t.k === 'r' ? `  const ${t.n} = await steps.requestGet('/${t.n}');` : t.k === 'h' ? `  expect(${t.n}.body.count).toBe(1);` : TITLE);
  // a check never comes before the read whose answer it holds
  const valid = (l) => l.every((t, i) => t.k !== 'h' || l.slice(0, i).some((u) => u.k === 'r' && u.n === t.n));
  const draw = (l) => { for (let i = 0; i < 40; i++) { const o = shuffle(l); if (valid(o)) return o; } return l; };
  for (let n = 0; n < 1200; n++) {
    const w = Array.from({ length: 1 + Math.floor(rnd() * 2) }, (_, i) => ({ k: 'w', n: `w${i}`, form: forms[Math.floor(rnd() * forms.length)] }));
    const v = Array.from({ length: 1 + Math.floor(rnd() * 2) }, (_, i) => ({ k: 'v', n: `v${i}` }));
    const reads = ['rowA', 'rowB'].map((r) => [{ k: 'r', n: r }, { k: 'h', n: r }]);
    const old = [...draw([...w, ...v, ...reads.flat()]), { k: 't', n: 't' }];
    const mine = rnd() < 0.5 ? reads.flat() : reads[0];
    const a = draw([...[...w, ...v].filter(() => rnd() < 0.85), ...mine]);
    const b = old.filter((t) => !mine.includes(t) && (!'wv'.includes(t.k) || rnd() < 0.85));
    const parts = rnd() < 0.5 ? [a, b] : [b, a];
    const text = (l) => l.map(line).join('\n');
    const before = () => rec([['A-0001 · t', text(old)]]); const after = () => rec([['A-0001 · a', text(parts[0])], ['A-0002 · b', text(parts[1])]]);
    const ref = compareBefore(before(), after(), { claims: SPLIT }); const now = compareRecords(before(), after(), { claims: SPLIT });
    const label = `${n}: ${text(old)}\n--\n${text(parts[0])}\n--\n${text(parts[1])}`;
    assert.deepEqual(now, ref, label);
    const found = reordered(ref); seen.reported += found.length;
    if (!found.length) continue;
    // the widest claim: every reorder found, past every visit
    const claims = { ...SPLIT, order: v.map((t) => ({ test: 'A-0001', past: `navigateTo "/${t.n}"`, moved: [...new Set(found.map((p) => p.text))], reason: 'a visit writes nothing' })) };
    const left = reordered(compareRecords(before(), after(), { claims })).map((p) => `${p.kind} ${p.text}`);
    for (const p of found) {
      const i = left.indexOf(`${p.kind} ${p.text}`);
      const name = (p.text.match(/row[AB]/) || [])[0];
      const is = (t) => t.n === name && t.k === (p.kind === 'check-reordered' ? 'h' : 'r');
      const home = parts.find((l) => l.some(is));
      const writesBefore = (l) => l.slice(0, l.findIndex(is)).filter((t) => t.k === 'w');
      const same = !!name && !!home && JSON.stringify(writesBefore(old)) === JSON.stringify(writesBefore(home));
      if (i >= 0) { left.splice(i, 1); if (name && home && !same) for (const t of w) if (writesBefore(old).includes(t) !== writesBefore(home).includes(t)) seen.held[t.form]++; continue; }
      seen.covered++;
      assert.ok(same, `a claim hid ${p.kind} ${p.text}\n${label}`);
    }
    assert.deepEqual(left, [], label);
  }
  // the search met what it is about: reorders reported, moves covered, and each form of write holding one back
  assert.ok(seen.reported > 200 && seen.covered > 20 && Object.values(seen.held).every((c) => c > 10), JSON.stringify(seen));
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
  assert.equal(sameShape('f(a, a)', 'f(a, b)'), false);
  assert.equal(sameShape('f(a, b)', 'f(c, c)'), false);
  assert.equal(sameShape('f(a, a)', 'f(b, b)'), true);
  assert.equal(sameShape('f(api, NaN)', 'f(api, id)'), false);
  const before = [['A-0001 · t', "  const on = { former: await tdms.employee() };\n  expect(await contractOf(api, on.former.id)).toEqual(null);"]];
  const after = [['A-0001 · t', "  const former = await tdms.employee();\n  expect(await contractOf(api, former.id)).toEqual(null);"]];
  const plain = cmp(before, after);
  const x = plain.problems.find((p) => p.kind === 'check-dropped');
  assert.ok(x, 'the record reads the two as different values: the claim is what pairs them');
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
