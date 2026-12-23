// The honest defect record: cli/lib/defect-record.mjs. Invented shop, invented defects; the shapes are those of
// real records: a partner's refusal blamed on the product, a crash seen now and then, a missing label, dead code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { addUp, countLine, judgeRecord, rowsOf, settle } from '../../cli/lib/defect-record.mjs';

const ruled = (how) => ({ result: 'not-plausible', how });
const CAUSES = {
  account: ruled('the label is missing for every signed-in user, it is fixed in the template'),
  'test-data': ruled('no stored data is read on this screen'),
  environment: ruled('the text comes from the bundle, not from a service'),
};
const build = (commit) => ({ 'change-build': { id: 'app', commit }, result: 'not-reproduced' });
const bug = (over = {}) => ({
  handover: { role: 'reproducer', status: 'verdict-reached', 'next-action': 'record it' },
  ticket: 'SHOP-7', 'defect-id': 'SHOP-7-D1', verdict: 'bug',
  reproduction: { attempts: 4, observed: 4 }, baseline: { ...build('aaaaaaa'), attempts: 4, observed: 0 },
  'failing-party': 'product', 'other-causes': CAUSES,
  'root-cause': [{ layer: 'frontend', location: 'a.ts:1', explanation: 'the button has no label' }],
  severity: { level: 'low', reason: 'a screen reader user hears an unnamed button' }, steps: ['Open the basket'],
  expected: 'the button is named', actual: 'the button has no name', ...over,
});
/** The partner refuses the one test shopper, and nobody tried another. */
const REFUSED = bug({
  'defect-id': 'SHOP-7-D4', 'failing-party': 'outside-service', reproduction: { attempts: 3, observed: 3 },
  'other-causes': { ...CAUSES, account: { result: 'not-tested', how: 'the brief gives one gift-card shopper', needs: 'a second gift-card shopper' }, 'test-data': { result: 'ruled-out', how: 'two baskets, both refused', tried: { with: 'another basket', attempts: 1, observed: 1 } } },
  'root-cause': [{ layer: 'partner', location: 'source not available', explanation: 'The partner refuses the link; most likely because the sandbox account already holds one. Unconfirmed: no second sandbox account to test with.' }],
});

test('a bug says how account, test data and environment were ruled out; without the fields it is refused', () => {
  assert.deepEqual(judgeRecord(bug()), { gaps: [], open: [] });
  const bare = judgeRecord(bug({ 'other-causes': undefined, 'failing-party': undefined }));
  assert.match(bare.gaps.join('\n'), /failing-party/);
  assert.match(bare.gaps.join('\n'), /other-causes\.account/);
  for (const k of ['account', 'test-data', 'environment']) {
    const { [k]: _, ...rest } = CAUSES;
    assert.match(judgeRecord(bug({ 'other-causes': rest })).gaps.join('\n'), new RegExp(`other-causes\\.${k}`));
    assert.match(judgeRecord(bug({ 'other-causes': { ...CAUSES, [k]: { result: 'not-plausible', how: 'no' } } })).gaps.join('\n'), /says how/);
  }
});

test('the build is a cause of its own only where the baseline does not prove which build ran', () => {
  const unproven = bug({ baseline: { result: 'not-checked', origin: 'undetermined', reason: 'no main build' } });
  assert.match(judgeRecord(unproven).gaps.join('\n'), /other-causes\.build/);
  assert.deepEqual(judgeRecord({ ...unproven, 'other-causes': { ...CAUSES, build: { result: 'ruled-out', how: 'the about screen names the build under test', 'shown-by': 'about.png' } } }).gaps, []);
});

test('an untested cause leaves the defect open: not a gap to repair, an unconfirmed defect with what it needs', () => {
  const r = judgeRecord(REFUSED);
  assert.deepEqual(r.gaps, []);
  assert.deepEqual(r.open, ['account: a second gift-card shopper']);
});

test('an outside service that refuses needs account and test data tried or shown, never waved away', () => {
  const waved = judgeRecord(bug({ 'failing-party': 'outside-service' }));
  assert.match(waved.gaps.join('\n'), /other-causes\.account.*outside service/);
  assert.match(waved.gaps.join('\n'), /other-causes\.test-data.*outside service/);
  const tried = { result: 'ruled-out', how: 'a second shopper is refused the same way', tried: { with: 'SHOPPER_B', attempts: 2, observed: 2 } };
  assert.deepEqual(judgeRecord(bug({ 'failing-party': 'outside-service', 'other-causes': { ...CAUSES, account: tried, 'test-data': tried } })), { gaps: [], open: [] });
});

test('a cause is ruled out by seeing the defect without it, or by evidence; a record that says otherwise contradicts itself', () => {
  const account = (x) => judgeRecord(bug({ 'other-causes': { ...CAUSES, account: { how: 'tried a second shopper account', ...x } } })).gaps.join('\n');
  assert.match(account({ result: 'ruled-out' }), /tried or shown-by/);
  assert.match(account({ result: 'ruled-out', tried: { with: 'SHOPPER_B', attempts: 2, observed: 0 } }), /went away/);
  assert.match(account({ result: 'is-the-cause', tried: { with: 'SHOPPER_B', attempts: 2, observed: 0 } }), /not-a-bug/);
  // a product fault that needs one kind of account: the product's own error is the evidence
  assert.equal(account({ result: 'ruled-out', tried: { with: 'SHOPPER_B', attempts: 2, observed: 0 }, 'shown-by': 'trace.txt' }), '');
  assert.match(judgeRecord(bug({ reproduction: { attempts: 1, observed: 3 } })).gaps.join('\n'), /observed 3 of 1/);
  assert.match(judgeRecord(bug({ actual: 'The button is  named.' })).gaps.join('\n'), /expected and actual say the same/);
  assert.match(judgeRecord(bug({ reproduction: { attempts: 1, observed: 1, method: 'source' } })).gaps.join('\n'), /source alone/);
  assert.match(judgeRecord(bug({ verdict: 'real-in-source', reproduction: { attempts: 2, observed: 2 } })).gaps.join('\n'), /seen live/);
  assert.deepEqual(judgeRecord(bug({ verdict: 'real-in-source', reproduction: { attempts: 1, observed: 1, method: 'source' } })).gaps, []);
});

test('the text is held against the field of the same cause: a cause waved away while the prose calls it unconfirmed', () => {
  const prose = (explanation, causes = CAUSES, over = {}) => judgeRecord(bug({ 'root-cause': [{ layer: 'x', location: 'y', explanation }], 'other-causes': causes, ...over })).gaps.join('\n');
  for (const s of [
    REFUSED['root-cause'][0].explanation,
    'Unconfirmed: no second sandbox account to test with.',
    'This is probably a test data problem.',
    'Likely the staging environment, not ruled out.',
    'We could not try another account.',
  ]) assert.match(prose(s), /its own text/, s);
  assert.match(prose('fine', CAUSES, { handover: { status: 'verdict-reached', 'next-action': 'Confirm with a second shopper account that has no saved card.' } }), /its own text/);
  // sound records: a doubt about the code, an account named as the actor, a cause the text rules out, a cause tried
  for (const s of [
    'An overlay added to the window is a likely source; unconfirmed.',
    'The account page probably caches the value.',
    'The sandbox account sees a wrong total, likely because the rounding runs twice.',
    'It is unlikely to be test data: every product shows it.',
    'First thought to be the test account; ruled out with a second one.',
    'source not available to this reproducer',
    'The backend probably drops the user id when the session is renewed.',
  ]) assert.equal(prose(s), '', s);
  const tried = { ...CAUSES, account: { result: 'ruled-out', how: 'a second shopper shows it too', tried: { with: 'SHOPPER_B', attempts: 2, observed: 2 } } };
  assert.equal(prose('Likely the sandbox account at first sight.', tried), '');
});

// ── attempts added up ──

const entry = (by, outcome, block) => ({ by, outcome, rows: rowsOf(block, by) });
const crash = (over) => bug({ 'defect-id': 'SHOP-7-D7', ...over });
const WALK = [{ source: 'walk', report: 'reports/walk.md', build: 'change', attempts: 4, observed: 1 }, { source: 'walk', report: 'reports/walk.md', build: 'main', attempts: 2, observed: 0 }];
const FIRST = crash({ reproduction: { attempts: 4, observed: 1, earlier: WALK }, baseline: { ...build('aaaaaaa'), attempts: 6, observed: 0 } });
const LATER = crash({ verdict: 'real-in-source', reproduction: { attempts: 12, observed: 0, earlier: WALK }, baseline: { result: 'not-checked', 'change-build': { commit: 'aaaaaaa' } } });

test('attempts add up over dispatches, per build, each with its source; the walk counts once', () => {
  const history = [entry('r1', 'bug', FIRST), entry('r2', 'real-in-source', LATER)];
  const totals = addUp(history);
  assert.deepEqual(totals.map(({ build, attempts, observed }) => [build, observed, attempts]), [['change', 2, 20], ['main', 0, 8]]);
  assert.match(countLine(totals), /^2 of 20 on the change build \(aaaaaaa\): walk 1\/4, r1 1\/4, r2 0\/12; 0 of 8 on main: walk 0\/2, r1 0\/6$/);
  // the two reproducers alone
  const own = [entry('r1', 'bug', crash({ ...FIRST, reproduction: { attempts: 4, observed: 1 } })), entry('r2', 'real-in-source', crash({ ...LATER, reproduction: { attempts: 12, observed: 0 } }))];
  assert.deepEqual(addUp(own).map((t) => [t.observed, t.attempts]), [[1, 16], [0, 6]]);
});

test('attempts are kept apart by build and by what was varied', () => {
  const a = entry('r1', 'bug', bug({ reproduction: { attempts: 3, observed: 3, account: 'SHOPPER_A' } }));
  const b = entry('r2', 'not-a-bug', bug({ verdict: 'not-a-bug', baseline: undefined, reproduction: { attempts: 1, observed: 1, account: 'SHOPPER_A', commit: 'bbbbbbb' }, 'other-causes': { account: { result: 'is-the-cause', how: 'only this shopper is refused', tried: { with: 'SHOPPER_B', attempts: 2, observed: 0 } } } }));
  assert.deepEqual(addUp([a, b]).map((t) => [t.build, t.commit, t.with ?? '', `${t.observed}/${t.attempts}`]), [
    ['change', 'aaaaaaa', 'SHOPPER_A', '3/3'], ['main', '', 'SHOPPER_A', '0/4'], ['change', 'bbbbbbb', 'SHOPPER_A', '1/1'], ['change', 'bbbbbbb', 'account: SHOPPER_B', '0/2'],
  ]);
});

test('settle: an observation stops a later "real only in the source", and nothing else', () => {
  const held = [entry('r1', 'bug', FIRST)];
  assert.equal(settle(LATER, 'r2', held, true).outcome, 'keep-bug');
  // with no recorded bug to keep, the sighting leaves it unconfirmed
  assert.equal(settle(LATER, 'r2', [], false).outcome, 'unconfirmed');
  assert.equal(settle({ ...LATER, reproduction: { attempts: 12, observed: 0 } }, 'r2', [], false).outcome, 'real-in-source');
  // another build: enough clean attempts for the rate seen so far say it is gone there, fewer do not
  const on = (commit, attempts) => ({ ...LATER, reproduction: { attempts, observed: 0 }, baseline: { result: 'not-checked', 'change-build': { commit } } });
  assert.equal(settle(on('ccccccc', 5), 'r3', held, true).outcome, 'keep-bug');
  assert.equal(settle(on('ccccccc', 12), 'r3', held, true).outcome, 'real-in-source');
  // the same reproducer completing its own report is not a second opinion
  assert.equal(settle({ ...LATER, reproduction: { attempts: 12, observed: 0 } }, 'r1', held, true).outcome, 'real-in-source');
});

test('settle: not-a-bug stands over a recorded bug when a varied attempt shows the cause, or a written rule does', () => {
  const seen = [entry('r1', 'bug', bug({ reproduction: { attempts: 4, observed: 3 } }))];
  const cause = (tried) => bug({ verdict: 'not-a-bug', reproduction: { attempts: 1, observed: 1 }, 'other-causes': { account: { result: 'is-the-cause', how: 'only this shopper is refused', tried } } });
  assert.equal(settle(cause({ with: 'SHOPPER_B', attempts: 2, observed: 0 }), 'r2', seen, true).outcome, 'not-a-bug');
  assert.equal(settle(cause({ with: 'SHOPPER_B', attempts: 2, observed: 2 }), 'r2', seen, true).outcome, 'keep-bug');
  assert.equal(settle(bug({ verdict: 'not-a-bug' }), 'r2', seen, true).outcome, 'keep-bug');
  assert.equal(settle(bug({ verdict: 'not-a-bug', 'intended-by': 'docs/rules.md: buttons without text are allowed here' }), 'r2', seen, true).outcome, 'not-a-bug');
  assert.equal(settle(bug({ verdict: 'not-a-bug' }), 'r2', [], false).outcome, 'not-a-bug');
  // a rare crash is not explained away by two quiet attempts with another account
  assert.equal(settle(cause({ with: 'SHOPPER_B', attempts: 2, observed: 0 }), 'r3', [entry('r1', 'bug', FIRST)], true).outcome, 'keep-bug');
});

test('settle: blocked is never a verdict, whatever placeholder the record carries, and keeps the verdict there is', () => {
  const blocked = { ...REFUSED, handover: { status: 'blocked' }, 'blocked-reason': 'one shopper account', verdict: 'not-a-bug' };
  assert.deepEqual(settle(blocked, 'r1', [], false), { outcome: 'unconfirmed', needs: ['account: a second gift-card shopper'] });
  assert.deepEqual(settle({ ...blocked, 'other-causes': undefined }, 'r1', [], false).needs, ['one shopper account']);
  assert.equal(settle(blocked, 'r2', [entry('r1', 'bug', FIRST)], true).outcome, 'keep-bug');
  assert.equal(settle(REFUSED, 'r1', [], false).outcome, 'unconfirmed');
});

test('the text check speaks about one cause at a time, and only about a doubt in the cause', () => {
  const says = (explanation, reason) => judgeRecord(bug({ 'root-cause': [{ layer: 'app', location: 'a.ts:1', explanation }], ...(reason ? { severity: { level: 'high', reason } } : {}) })).gaps;
  const account = says('The link is refused. Confirm with a sandbox account that holds no gift card.');
  assert.equal(account.length, 1, account.join('\n'));
  assert.match(account[0], /other-causes\.account/);
  const data = says('The total is wrong. Repeat it with another data set.');
  assert.equal(data.length, 1, data.join('\n'));
  assert.match(data[0], /other-causes\.test-data/);
  for (const [cause, severity] of [
    ['The handler drops the id.', 'Likely affects every other user who pays by card.'],
    ['The handler drops the id.', 'This probably hits all other customers too.'],
    ['Not likely a test account problem: the handler drops the id.'],
    ['It is not possibly the test data: the handler never reads any.'],
    ['Unlikely the test account: the handler drops the id for everyone.'],
    ['The handler drops the id; the same with a second account.'],
  ]) assert.deepEqual(says(cause, severity), [], `${cause} ${severity ?? ''}`);
});

test('attempts on a change build nobody named are not counted for a build that was named', () => {
  const later = bug({ verdict: 'not-a-bug', baseline: undefined, reproduction: { attempts: 3, observed: 1 } });
  const line = countLine(addUp([{ by: 'first', rows: rowsOf(bug(), 'first') }, { by: 'later', rows: rowsOf(later, 'later') }]));
  assert.match(line, /4 of 4 on the change build \(aaaaaaa\): first 4\/4/);
  assert.match(line, /1 of 3 on the change build \(commit not named\): later 1\/3/);
});
