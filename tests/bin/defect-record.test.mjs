// The honest defect record: cli/lib/defect-record.mjs. Invented shop, invented defects; the shapes are those of
// real records: a partner's refusal blamed on the product, a crash seen now and then, a missing label, dead code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { parse } from 'yaml';
import { addUp, countLine, judgeRecord, notCapturedGaps, reachLines, rowsOf, sameCriterion, settle } from '../../cli/lib/defect-record.mjs';

const ruled = (how) => ({ result: 'not-plausible', how });
const CAUSES = {
  account: { ...ruled('the label is missing for every signed-in user'), 'shown-by': 'evidence/template.txt' },
  'test-data': ruled('no stored data is read on this screen'),
  environment: ruled('the text comes from the bundle, not from a service'),
};
const NO_ACCOUNT = { ...CAUSES, account: ruled('nobody signs in on this page') };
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
  const waved = judgeRecord(bug({ 'failing-party': 'outside-service', 'other-causes': { ...CAUSES, account: ruled('the same for every account we know') } }));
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
  // a fault that needs one kind of account is shown with another account of that kind; a capture does not outweigh a try that says otherwise
  assert.match(account({ result: 'ruled-out', tried: { with: 'SHOPPER_B', attempts: 2, observed: 0 }, 'shown-by': 'trace.txt' }), /went away/);
  assert.match(judgeRecord(bug({ reproduction: { attempts: 1, observed: 3 } })).gaps.join('\n'), /observed 3 of 1/);
  assert.match(judgeRecord(bug({ actual: 'The button is  named.' })).gaps.join('\n'), /expected and actual say the same/);
  assert.match(judgeRecord(bug({ reproduction: { attempts: 1, observed: 1, method: 'source' } })).gaps.join('\n'), /source alone/);
  assert.match(judgeRecord(bug({ verdict: 'real-in-source', reproduction: { attempts: 2, observed: 2 } })).gaps.join('\n'), /seen live/);
  assert.deepEqual(judgeRecord(bug({ verdict: 'real-in-source', reproduction: { attempts: 1, observed: 1, method: 'source' } })).gaps, []);
});

/** Nobody signs in on this flow: the one way to say the account is not plausible without a try or a capture. */
const signedOut = (over = {}) => bug({ reproduction: { attempts: 4, observed: 4, account: 'none' }, 'other-causes': NO_ACCOUNT, ...over });

test('the text is held against the field of the same cause: a cause waved away while the prose calls it unconfirmed', () => {
  const prose = (explanation, causes = NO_ACCOUNT, over = {}) => judgeRecord(signedOut({ 'root-cause': [{ layer: 'x', location: 'y', explanation }], 'other-causes': causes, ...over })).gaps.join('\n');
  for (const s of [
    REFUSED['root-cause'][0].explanation,
    'Unconfirmed: no second sandbox account to test with.',
    'This is probably a test data problem.',
    'Likely the staging environment, not ruled out.',
    'We could not try another account.',
  ]) assert.match(prose(s), /its own text/, s);
  assert.match(prose('fine', NO_ACCOUNT, { handover: { status: 'verdict-reached', 'next-action': 'Confirm with a second shopper account that has no saved card.' } }), /its own text/);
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

// ── the account, whoever failed ──

const accountGaps = (account, over = {}) => judgeRecord(bug({ 'other-causes': { ...CAUSES, account }, ...over })).gaps.filter((g) => g.includes('other-causes.account'));

test('whoever failed, the account needs a second account or a capture; a sentence is neither', () => {
  for (const party of ['product', 'outside-service']) for (const how of ['only one account was tried', 'works with another account 1/1', 'the behaviour is the same for every account']) {
    const gaps = accountGaps(ruled(how), { 'failing-party': party, summary: `${how}.` });
    assert.ok(gaps.length >= 1, `${party}: ${how}`);
    // the refusal names every honest way out, the one without a second account included
    assert.match(gaps[0], /second account/);
    assert.match(gaps[0], /shown-by/);
    assert.match(gaps[0], /blocked/);
  }
  const second = { with: 'SHOPPER_B', attempts: 2, observed: 1 };
  assert.deepEqual(accountGaps({ result: 'ruled-out', how: 'a second shopper sees it too', tried: second }), []);
  assert.deepEqual(accountGaps({ ...ruled('a second shopper sees it too'), tried: second }), []);
  assert.deepEqual(accountGaps({ result: 'ruled-out', how: 'the response shows the fault', 'shown-by': 'evidence/response.json' }), []);
});

test('the same account again is not a second account', () => {
  const again = (w, account = 'SHOPPER_A') => accountGaps({ result: 'ruled-out', how: 'tried again with an account', tried: { with: w, attempts: 1, observed: 1 } }, { reproduction: { attempts: 3, observed: 3, account } });
  for (const w of ['SHOPPER_A', 'shopper_a', ' SHOPPER_A ']) assert.match(again(w).join('\n'), /same account/, w);
  for (const w of ['SHOPPER_A_2', 'a new shopper instead of SHOPPER_A']) assert.deepEqual(again(w), [], w);
});

test('a second account the text says it works with is not one that shows the defect', () => {
  const says = (how, x = { tried: { with: 'SHOPPER_B', attempts: 1, observed: 1 } }) => accountGaps({ result: 'ruled-out', how, ...x });
  assert.match(says('works with another account 1/1').join('\n'), /observed counts/);
  assert.match(says('it worked fine with a second shopper account', { 'shown-by': 'evidence/ok.png' }).join('\n'), /observed counts/);
  assert.deepEqual(says('it never works with another account either'), []);
  assert.deepEqual(says('refused with another account too'), []);
});

test('no second account: the defect is unconfirmed and says so, also when the record names no need', () => {
  const r = settle(bug({ 'other-causes': { ...CAUSES, account: { result: 'not-tested', how: 'only one account was tried' } } }), 'r1', [], false);
  assert.deepEqual(r, { outcome: 'unconfirmed', needs: ['account: a second account'] });
});

test('a flow nobody signs in to says so in reproduction.account, and the steps bear it out', () => {
  const gaps = (account, steps = ['Open the shop without logging in', 'Click "Place order"'], over = {}) => accountGaps(ruled('nobody signs in, the page reads no session'), { reproduction: { attempts: 3, observed: 3, account }, steps, ...over });
  for (const a of ['none', 'none (guest, not logged in)', 'none (signed out)', 'guest (no account)', 'none (guest order)', 'guest', 'Guest (no login)']) assert.deepEqual(gaps(a), [], a);
  for (const steps of [
    ['Open the shop, signed out.', 'Place order. Leave the pay page without logging in or paying.'],
    ['Do not log in or pay on the pay page; open /paid in the same tab'],
    ["Don't sign in. Open the basket"],
    ['Open the sign-in page', 'Read the heading "Log in"'],
    ['Log out', 'Open the basket as a guest'],
    ['Click "Continue as guest" on the login page'],
  ]) assert.deepEqual(gaps('none', steps), [], steps.join(' / '));
  // not said, or an account named after all
  for (const a of [undefined, '', 'SHOPPER_A', 'one account', 'none but SHOPPER_A', 'none (the test account)', 'guest account', 'the only account we have', 'not SHOPPER_B', 'not given']) assert.equal(gaps(a).length, 1, String(a));
  // the steps sign somebody in, on the product or on a service it calls
  for (const steps of [
    ['Log in as the shopper', 'Open the basket'],
    ['Open the shop and sign in', 'Open the basket'],
    ['Open the shop, then log in with the test shopper'],
    ['Open the basket', 'On the pay page, sign in to the wallet sandbox and approve'],
    ['Fill in the form', 'Click "Log in"', 'Open the basket'],
    ['Press the Sign in button'],
    ['Open the basket while logged in as the shopper'],
    ['Enter SHOPPER_EMAIL and submit'],
    ['Open the basket, signed in as the shopper'],
    ['Open the basket as a signed-in shopper'],
    ['Register a new shopper', 'Open the basket'],
    ['Open the shop without logging in', 'Log in'],
    [],
  ]) assert.match(gaps('none', steps).join('\n'), /steps/, steps.join(' / '));
  // an earlier attempt that used one
  assert.equal(gaps('none', undefined, { reproduction: { attempts: 3, observed: 3, account: 'none', earlier: [{ source: 'walk', report: 'walk.md', build: 'change', attempts: 1, observed: 1, account: 'SHOPPER_A' }] } }).length, 1);
  assert.deepEqual(gaps('none', undefined, { reproduction: { attempts: 3, observed: 3, account: 'none', earlier: [{ source: 'walk', report: 'walk.md', build: 'change', attempts: 1, observed: 1, account: 'guest (no account)' }] } }), []);
  // its own words speak of an account that was used
  for (const how of ['only one account was tried', 'it works with another account 1/1', 'works with a second shopper account']) assert.equal(accountGaps(ruled(how), { reproduction: { attempts: 3, observed: 3, account: 'none' } }).length, 1, how);
  assert.deepEqual(accountGaps(ruled('No account was used: every attempt was a guest. The account only sets the name. A logged-in shopper was not tried.'), { reproduction: { attempts: 3, observed: 3, account: 'none' } }), []);
  // an outside service that refuses still needs a try or its answer
  assert.ok(gaps('none', undefined, { 'failing-party': 'outside-service' }).length >= 1);
});

test('the schema fixtures and the shared check agree on the account', () => {
  const dir = new URL('../../schemas/subagent-returns/fixtures/', import.meta.url);
  const read = (f) => judgeRecord(parse(readFileSync(new URL(f, dir), 'utf8'))).gaps;
  for (const f of readdirSync(dir).filter((n) => /^defect-repro-valid.*\.yaml$/.test(n))) assert.deepEqual(read(f), [], f);
  for (const f of ['defect-repro-invalid-bug-account-waved-away.yaml', 'defect-repro-invalid-bug-second-account-works.yaml']) assert.match(read(f).join('\n'), /other-causes\.account/, f);
});

// ── what was tried is counted in numbers ──

test('a try that did not show the defect, or whose numbers cannot be, is refused for every cause and whoever failed', () => {
  const say = (k, tried, over = {}) => judgeRecord(bug({ 'other-causes': { ...CAUSES, [k]: { result: 'ruled-out', how: 'the same with another one', 'shown-by': 'evidence/a.txt', tried } }, ...over })).gaps.join('\n');
  for (const party of ['product', 'outside-service']) for (const k of ['account', 'test-data', 'environment', 'build']) for (const result of ['ruled-out', 'not-plausible']) {
    const at = (tried) => judgeRecord(bug({ 'failing-party': party, 'other-causes': { ...CAUSES, [k]: { result, how: 'the same with another one', 'shown-by': 'evidence/a.txt', tried } } })).gaps.join('\n');
    assert.match(at({ with: 'B', attempts: 1, observed: 0 }), new RegExp(`other-causes\\.${k}.*went away`), `${party} ${k} ${result}`);
    for (const t of [{ with: 'B', attempts: 1, observed: 5 }, { with: 'B', attempts: '2', observed: '2' }, { with: 'B', attempts: 2, observed: 'all' }, { with: 'B', attempts: 2 }, { with: 'B', attempts: 1.5, observed: 1 }, { with: 'B', attempts: 2, observed: -1 }, { with: 'B', attempts: 0, observed: 0 }, 'twice', null])
      assert.match(at(t), new RegExp(`other-causes\\.${k}\\.tried`), `${party} ${k} ${JSON.stringify(t)}`);
  }
  // attempts on main belong in the baseline, and the refusal says so
  assert.match(say('environment', { with: 'the main environment', attempts: 3, observed: 0 }), /baseline/);
});

test('numbers that cannot be do not withdraw a bug, and are not added up', () => {
  for (const tried of [{ with: 'B', attempts: 2, observed: 'none' }, { with: 'B', attempts: 2 }, { with: 'B', attempts: 1, observed: 2 }]) {
    const block = bug({ verdict: 'not-a-bug', 'other-causes': { account: { result: 'is-the-cause', how: 'only this shopper is refused', tried } } });
    assert.match(judgeRecord(block).gaps.join('\n'), /other-causes\.account\.tried/, JSON.stringify(tried));
    assert.equal(settle(block, 'r2', [entry('r1', 'bug', bug())], true).outcome, 'keep-bug', JSON.stringify(tried));
    assert.equal(rowsOf(block, 'r2').some((x) => x.with), false, JSON.stringify(tried));
  }
  assert.deepEqual(judgeRecord(bug({ verdict: 'not-a-bug', 'other-causes': { account: { result: 'is-the-cause', how: 'only this shopper is refused', tried: { with: 'B', attempts: 2, observed: 0 } } } })).gaps, []);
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
  // the same reproducer does not unsee its own sighting either; completing it as a bug is free
  assert.equal(settle({ ...LATER, reproduction: { attempts: 12, observed: 0 } }, 'r1', held, true).outcome, 'keep-bug');
  assert.equal(settle(FIRST, 'r1', held, true).outcome, 'bug');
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
  const says = (explanation, reason) => judgeRecord(signedOut({ 'root-cause': [{ layer: 'app', location: 'a.ts:1', explanation }], ...(reason ? { severity: { level: 'high', reason } } : {}) })).gaps;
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

// Review of #170 (2026-12-23).
test('settle: a spec-ambiguity after a confirmed bug keeps the bug; without one it is the verdict', () => {
  const ask = bug({ verdict: 'spec-ambiguity', question: 'Does the label name the product or the action?' });
  const s = settle(ask, 'r2', [entry('r1', 'bug', bug())], true);
  assert.equal(s.outcome, 'keep-bug');
  assert.match(s.why, /goes to the product owner beside the bug/);
  assert.equal(settle(ask, 'r1', [], false).outcome, 'spec-ambiguity');
  // the answer that makes the behaviour intended withdraws it
  assert.equal(settle(bug({ verdict: 'not-a-bug', 'intended-by': 'the product owner, 23 December: the icon needs no name' }), 'r3', [entry('r1', 'bug', bug())], true).outcome, 'not-a-bug');
});

test('not-captured is for a defect no recording can be asked for again, never a way past a refused video', () => {
  const v = (over) => notCapturedGaps(bug({ video: 'not-captured', 'video-not-captured': 'two recorded attempts did not show it', ...over }));
  // some attempts did not show it: this dispatch's, or the walk's
  assert.deepEqual(v({ reproduction: { attempts: 4, observed: 1 } }), []);
  assert.deepEqual(v({ reproduction: { attempts: 1, observed: 1, earlier: [{ source: 'walk', report: 'w.md', build: 'change', attempts: 19, observed: 1 }] } }), []);
  // shown every time: recorded, unless the start is gone or the flow shows a person's data
  assert.match(v({}).join('\n'), /showed on every attempt \(4 of 4\): record it/);
  assert.match(v({ 'not-captured-because': 'intermittent' }).join('\n'), /showed on every attempt/);
  assert.deepEqual(v({ reproduction: { attempts: 1, observed: 1 }, 'not-captured-because': 'state-gone', 'video-not-captured': 'the invitation works once and is used' }), []);
  assert.deepEqual(v({ 'not-captured-because': 'private-data', 'video-not-captured': 'the staff list shows real names and no made-up staff can be added' }), []);
  // clean attempts on main say nothing about the change build
  assert.match(v({ reproduction: { attempts: 3, observed: 3, earlier: [{ source: 'walk', report: 'w.md', build: 'main', attempts: 3, observed: 0 }] } }).join('\n'), /every attempt \(3 of 3\)/);
  assert.match(v({ 'not-captured-because': 'the video was refused' }).join('\n'), /is not one of intermittent, state-gone, private-data/);
  assert.match(v({ reproduction: { attempts: 4, observed: 1 }, 'video-not-captured': 'no' }).join('\n'), /no video-not-captured reason/);
  assert.deepEqual(notCapturedGaps(bug({ video: 'a.mp4' })), []);
});

test('a criterion is the same one by its id, however the rest of the line is worded', () => {
  for (const [a, b] of [['AC3', 'AC-3 refund'], ['ac 3', 'AC3'], ['The refund is shown', 'the refund is shown']]) assert.ok(sameCriterion(a, b), `${a} / ${b}`);
  for (const [a, b] of [['AC3', 'AC30'], ['AC3', 'AC3.1'], ['AC3', 'AC4 refund'], ['The refund is shown', 'The refund is sent'], ['Top 3 items', 'Top 3 users']]) assert.ok(!sameCriterion(a, b), `${a} / ${b}`);
  const { unreachable } = reachLines('Unreachable: AC3: the refund flag is off');
  assert.ok(sameCriterion(unreachable[0].criterion, reachLines('Reachable: AC-3 refund').reachable[0]));
});
