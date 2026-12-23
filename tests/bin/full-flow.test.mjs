import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const CAPTION = new URL('../../cli/caption-track.mjs', import.meta.url).pathname;

import { FULL_FLOW_RULE, flowProblem, listedSteps, manifestFlowProblem, manifestFlowSteps, optionalSteps, storyboardFlowSteps, captionsFlowSteps, stepActs } from '../../cli/lib/full-flow.mjs';
import { evidenceProblems } from '../../cli/caption-track.mjs';

const fixture = (p) => JSON.parse(readFileSync(new URL(`../../schemas/${p}`, import.meta.url), 'utf8'));

// The owner's rejected video (2026-12-19): it opened an existing unpaid order's page and showed "Paid by PayPal",
// instead of checkout, PayPal, cancel, then the order page. The reproduction it had to show:
const PAYPAL = ['Sign in as the test customer', 'Add the item to the basket and open checkout', 'Choose PayPal and pay', 'Cancel on the PayPal page', 'Open the order page', 'See the payment line'];
const END_STATE_CAPTIONS = { title: 'ABC-9-D1: order shows Paid by PayPal after a cancelled payment', steps: [{ caption: 'Step 1: open the order page of order 1234', atMs: 0 }, { caption: 'Step 2: observe the payment line says Paid by PayPal', atMs: 4000 }], closing: { expected: 'Not paid', actual: 'Paid by PayPal', verdict: 'reproduced' } };
const FULL_CAPTIONS = { ...END_STATE_CAPTIONS, steps: [
  { caption: 'Step 1: open the app signed in as the test account', atMs: 0 },
  { caption: 'Step 2: add the item to the basket and tap Checkout', atMs: 4000 },
  { caption: 'Step 3: choose PayPal and tap Pay', atMs: 8000 },
  { caption: 'Step 4: cancel on the PayPal page', atMs: 12000 },
  { caption: 'Step 5: open the order page', atMs: 16000 },
  { caption: 'Step 6: see the payment line says Paid by PayPal', atMs: 20000 },
] };
// a static-page defect: navigating there from the entry point, as a user does, is its full reproduction
const STATIC = ['Open the site\'s home page', 'Go to About us', 'See the heading'];

test('a full flow passes against its reproduction: a start, every step, the actions that lead to the result, the outcome', () => {
  assert.equal(flowProblem(captionsFlowSteps(FULL_CAPTIONS), PAYPAL), undefined);
  assert.equal(flowProblem(captionsFlowSteps({ ...FULL_CAPTIONS, closing: { ...FULL_CAPTIONS.closing, verdict: 'passed' } }), PAYPAL), undefined);
  // the repo's own valid fixtures, with no reproduction to hold them to
  assert.equal(flowProblem(captionsFlowSteps(fixture('caption-track.fixtures/valid-device-run.json'))), undefined);
  assert.equal(flowProblem(storyboardFlowSteps(fixture('evidence-video.fixtures/valid-reproduction.json'))), undefined);
  const pass = { steps: [{ caption: 'open checkout', goto: '/checkout' }, { caption: 'pay with PayPal', click: { text: 'PayPal' } }, { caption: 'the order is paid', expect: { text: 'Paid' } }] };
  assert.equal(flowProblem(storyboardFlowSteps(pass), ['Open checkout', 'Pay with PayPal', 'See the order is paid']), undefined);
  // a run that stopped on its trigger: the failure is the outcome on screen
  assert.equal(flowProblem([{ caption: 'open checkout', kind: 'open' }, { caption: 'tap Pay', kind: 'act', failed: true }]), undefined);
});

test('a static-page defect passes: its reproduction is navigation and looking, and the video shows that navigation', () => {
  const board = { steps: [{ caption: 'Open the home page', goto: '/' }, { caption: 'Go to About us', click: { text: 'About us' } }, { caption: 'The heading reads "Abuot us"', expect: { text: 'Abuot us' } }] };
  assert.equal(flowProblem(storyboardFlowSteps(board), STATIC), undefined);
  // a one-step reproduction ("open the page; the label is missing") is shown by opening the page
  assert.equal(flowProblem(storyboardFlowSteps({ steps: [{ caption: 'Open the settings page; the Save button has no label', goto: '/settings' }] }), ['Open the settings page and look at the Save button']), undefined);
  assert.equal(flowProblem(captionsFlowSteps({ steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'open Settings', atMs: 3000 }, { caption: 'see the Save button has no label', atMs: 6000 }], closing: {} }), ['Open the app', 'Open Settings', 'See the Save button']), undefined);
  // ... but not by fewer steps than it lists
  assert.match(flowProblem(storyboardFlowSteps({ steps: [{ caption: 'Open About us', goto: '/about' }, { caption: 'The heading is misspelt', expect: { text: 'Abuot' } }] }), STATIC), /shows no step for these steps of the reproduction, in order: "Open the site's home page"/);
});

test('a reproduction that acts is refused a video that only opens the result: an order page after checkout opened by its address', () => {
  const p = flowProblem(captionsFlowSteps(END_STATE_CAPTIONS), PAYPAL);
  assert.match(p, /does not show the full flow/);
  assert.match(p, /a video of only the end state, or of data or an API response proving it, is refused/);
  assert.ok(p.includes(FULL_FLOW_RULE));
  // as many steps as the reproduction, but the actions skipped: the order page opened by its address, then looked at
  const deep = { steps: [{ caption: 'Open the shop', goto: '/' }, { caption: 'Open the basket', goto: '/basket' }, { caption: 'Open checkout', goto: '/checkout' }, { caption: 'Open the PayPal return page', goto: '/paypal/cancel' }, { caption: 'Open the order page', goto: '/orders/1234' }, { caption: 'It says Paid by PayPal', expect: { text: 'Paid by PayPal' } }] };
  assert.match(flowProblem(storyboardFlowSteps(deep), PAYPAL), /shows no step for these steps of the reproduction, in order: "Add the item to the basket and open checkout" \(an action\), "Choose PayPal and pay" \(an action\), "Cancel on the PayPal page" \(an action\)/);
  // a pass video likewise, against its scenario's steps
  assert.match(flowProblem(storyboardFlowSteps({ steps: [{ caption: 'Open the confirmation page', goto: '/thanks' }, { caption: 'It says Thank you', expect: { text: 'Thank you' } }] }), ['Open the shop', 'Pay with a card', 'See Thank you']), /shows no step for these steps of the reproduction, in order: "Open the shop", "Pay with a card" \(an action\)/);
  // the reproduction's own steps: which ones act
  assert.deepEqual(PAYPAL.map(stepActs), [false, true, true, true, false, false]);
  assert.deepEqual(STATIC.map(stepActs), [false, false, false]);
});

test('a video that stops on its trigger, with no outcome step after it, is refused, with or without its reproduction', () => {
  const board = { steps: [{ caption: 'open checkout', goto: '/checkout' }, { caption: 'tap Pay', click: { text: 'Pay' } }] };
  assert.match(flowProblem(storyboardFlowSteps(board)), /ends on the step that triggers the outcome \("Step 2: tap Pay"\) and shows no step after it/);
  // a caption may name its outcome with its action: a device video's last step is not refused for it
  assert.equal(flowProblem(captionsFlowSteps({ steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'tap Pay; the order shows Paid', atMs: 3000 }], closing: {} })), undefined);
});

test('manifests: a storyboard manifest by its recorded actions, a captioned manifest by its step cues; an API flow video and a manifest with no steps are not judged', () => {
  const story = { steps: [{ n: 1, caption: 'Step 1: open checkout', action: 'goto', atMs: 0 }, { n: 2, caption: 'Step 2: pay', action: 'click', atMs: 3000 }], video: {}, closing: { verdict: 'reproduced' } };
  assert.match(manifestFlowProblem(story, 'ABC-9-D1.json'), /^ABC-9-D1\.json: the video does not show the full flow: it ends on the step that triggers/);
  const full = { ...story, steps: [...story.steps, { n: 3, caption: 'Step 3: it says Paid', action: 'expect', atMs: 6000 }] };
  assert.equal(manifestFlowProblem(full, 'x.json'), undefined);
  // achilles-caption: two steps noted at the same moment share one cue, and both count
  const cues = { cues: [{ kind: 'title', text: 't' }, { kind: 'step', text: 'Step 1: open the app' }, { kind: 'step', text: 'Step 2: tap Checkout\nStep 3: cancel the payment' }, { kind: 'closing', text: 'c' }] };
  assert.deepEqual(manifestFlowSteps(cues).map((s) => s.caption), ['Step 1: open the app', 'Step 2: tap Checkout', 'Step 3: cancel the payment']);
  assert.equal(manifestFlowProblem(cues, 'r.captions.json'), undefined);
  assert.equal(manifestFlowSteps({ schema: 'achilles/flow-video@1', beats: [] }), null);
  assert.equal(manifestFlowProblem({ closing: { verdict: 'passed' } }, 'video.json'), undefined);
});

test('achilles-caption: captions that end on a trigger with no outcome are not evidence; a full flow is', () => {
  assert.deepEqual(evidenceProblems(FULL_CAPTIONS), []);
  assert.deepEqual(evidenceProblems(END_STATE_CAPTIONS), [], 'with no reproduction to compare, opening a page and looking is a static flow');
});

test('a step whose several actions repeat its caption counts as one step that acts, and as showing its outcome when it checks it', () => {
  const pay = 'Step 2: choose PayPal and pay';
  const board = { steps: [{ caption: 'Step 1: open checkout', goto: '/checkout' }, { caption: pay, waitFor: { text: 'PayPal' } }, { caption: pay, click: { text: 'Pay' } }, { caption: 'Step 3: the order says Paid', expect: { text: 'Paid' } }] };
  assert.equal(flowProblem(storyboardFlowSteps(board), ['Open checkout', 'Choose PayPal and pay', 'See the order']), undefined);
  // the last step clicks, then checks its result under the same caption: it shows its outcome
  const last = { steps: [{ caption: 'Step 1: open checkout', goto: '/checkout' }, { caption: pay, click: { text: 'Pay' } }, { caption: pay, expect: { text: 'Paid' } }] };
  assert.equal(flowProblem(storyboardFlowSteps(last)), undefined);
});

test('a step acts unless worded as opening or looking: "check out" and "check the box" act, "check that" looks', () => {
  for (const acts of ['Step 2: check out with PayPal', 'tick the Save card box', 'view basket and tap Pay', 'read the code from the SMS and enter it', 'Open the basket and tap Checkout', 'Submit the form']) assert.equal(stepActs(acts), true, acts);
  for (const looks of ['Step 2: check that the order is listed', 'observe the order line', 'see the total', 'verify the total', 'Open the order page', 'Go to Settings', 'Navigate to About us', 'Launch the app', 'Sign in as the test user']) assert.equal(stepActs(looks), false, looks);
});

// Live test of the gate (2026-12-20): real captions files (client terms removed) and the tester's sneak cases.
const live = (f) => JSON.parse(readFileSync(new URL(`./fixtures/full-flow/${f}`, import.meta.url), 'utf8'));
const REAL = ['Sign in on the shop\'s staging with the test account', 'Pick a restaurant, add an item to the basket and go to checkout', 'At checkout, choose PayPal as the payment method', 'Click "Order and pay": PayPal opens', 'On PayPal, click "Cancel and return to the shop"', 'Open the order\'s page /orders/<id>', 'See "Paid by PayPal" on the order page'];
const D3 = ['Open Checkout with PayPal (not a saved account) as the payment method', 'Tap "Pay with PayPal": the PayPal sign-in page opens', 'Leave PayPal without signing in (Android back, or close the tab with X)', 'See "Payment Pending - Your payment might have been processed" on Checkout'];

test('live: a step acts only when it says an explicit action; look-only captions observe', () => {
  for (const s of live('end-state.captions.json').steps) assert.equal(stepActs(s.caption), false, s.caption);
  for (const acts of ['Step 4: Pick a restaurant, add 3 x an item to the basket and go to checkout', 'Step 6: Choose PayPal as the payment method', 'Step 9: Click it: back on checkout', 'Press Android back without signing in', 'Close the PayPal tab with X', 'Signed in; set the delivery address']) assert.equal(stepActs(acts), true, acts);
  for (const looks of ['Payment summary on the same page: "Paid by PayPal"', 'My account > Orders: this order is not listed', 'Order API now: status AwaitingPayment', 'Check Checkout for no "Payment Pending" claim']) assert.equal(stepActs(looks), false, looks);
});

test('live: each reproduction step is matched, in order, by a video step about the same thing that acts where the step acts', () => {
  assert.equal(flowProblem(captionsFlowSteps(live('full-repro.captions.json')), REAL), undefined);
  assert.equal(flowProblem(captionsFlowSteps(live('d3-repro.captions.json')), D3), undefined);
  assert.equal(flowProblem(captionsFlowSteps(live('d3-sentinel.captions.json')), D3), undefined);
  // the real end-state video: refused for the unmatched steps, named
  const c1 = flowProblem(captionsFlowSteps(live('end-state.captions.json')), REAL);
  assert.match(c1, /the video shows no step for these steps of the reproduction, in order: "Pick a restaurant, add an item to the basket and go to checkout" \(an action\), "At checkout, choose PayPal as the payment method" \(an action\), "Click "Order and pay": PayPal opens" \(an action\), "On PayPal, click "Cancel and return to the shop"" \(an action\)/);
  // A1: the same, padded with two more captions in its own style
  const a1 = live('end-state.captions.json');
  a1.steps.push({ caption: 'Step 5: Order page reloaded: still "Paid by PayPal"', atMs: 40000 }, { caption: 'Step 6: Payment row zoomed: "Paid by" + PayPal icon', atMs: 45000 });
  assert.match(flowProblem(captionsFlowSteps(a1), REAL), /shows no step for these steps of the reproduction/);
  // A2: the shop opened, then four real clicks on the way to the result page: none of them is the reproduction's
  const a2 = storyboardFlowSteps({ steps: [['open the shop', 'goto'], ['click the order link in My account', 'click'], ['click the tracker card', 'click'], ['click Order details', 'click'], ['click the payment row', 'click'], ['the payment row says Paid by PayPal', 'expect']].map(([caption, verb]) => ({ caption, [verb]: verb === 'goto' ? '/' : { text: 'x' } })) });
  assert.match(flowProblem(a2, REAL), /shows no step for these steps of the reproduction, in order: "Pick a restaurant/);
  // the actions come before the outcome: the checkout shown after the result page does not count
  const late = captionsFlowSteps({ steps: [{ caption: 'Open the order page; it says Paid by PayPal', atMs: 0 }, { caption: 'Pick a restaurant, add an item to the basket and go to checkout', atMs: 1 }, { caption: 'At checkout, choose PayPal', atMs: 2 }, { caption: 'Click "Order and pay": PayPal opens', atMs: 3 }, { caption: 'On PayPal, click "Cancel and return to the shop"', atMs: 4 }, { caption: 'Open the order page again', atMs: 5 }, { caption: 'See "Paid by PayPal" on the order page', atMs: 6 }], closing: {} });
  assert.match(flowProblem(late, REAL), /it shows the outcome \("Open the order page; it says Paid by PayPal"\) before the actions that lead to it: "Pick a restaurant/);
});

test('live: a video whose captions or closing card say the outcome is not on camera does not end on its outcome', () => {
  const c = live('pass-outcome-off-camera.captions.json');
  assert.match(flowProblem(captionsFlowSteps(c), undefined, c.closing), /the video does not end on its outcome: its last step says the outcome is not on camera \("Step 4: The recording then shows the home screen and clean-up/);
  assert.match(evidenceProblems(c).join('\n'), /does not end on its outcome/);
  assert.equal(flowProblem(captionsFlowSteps(live('full-repro.captions.json')), undefined, live('full-repro.captions.json').closing), undefined);
});

test('achilles-caption: captions held to the reproduction (--steps) refuse the end-state video', () => {
  assert.match(evidenceProblems(live('end-state.captions.json'), REAL).join('\n'), /shows no step for these steps of the reproduction/);
  assert.deepEqual(evidenceProblems(live('full-repro.captions.json'), REAL), []);
});

test('--steps on achilles-caption --check: the real end-state captions are refused against the reproduction, the full one passes', () => {
  const d = mkdtempSync(join(tmpdir(), 'ff-steps-'));
  writeFileSync(join(d, 'record.json'), JSON.stringify({ steps: REAL }));
  const cap = (f) => spawnSync(process.execPath, [CAPTION, new URL(`./fixtures/full-flow/${f}`, import.meta.url).pathname, '--check', '--steps', join(d, 'record.json')], { encoding: 'utf8' });
  const end = cap('end-state.captions.json');
  assert.equal(end.status, 1);
  assert.match(end.stderr, /but not evidence:\n  - \/steps: the video does not show the full flow: the video shows no step for these steps of the reproduction/);
  assert.equal(cap('full-repro.captions.json').status, 0);
  writeFileSync(join(d, 'bad.json'), '{"steps": []}');
  assert.equal(spawnSync(process.execPath, [CAPTION, new URL('./fixtures/full-flow/full-repro.captions.json', import.meta.url).pathname, '--check', '--steps', join(d, 'bad.json')], { encoding: 'utf8' }).status, 2);
});


// Live test 2 (2026-12-20): the tester's records and sneaks against the real captions (client terms removed).
const D3_TWICE = ['Open Checkout with PayPal (not a saved account) as the payment method', 'Tap "Pay with PayPal": the PayPal sign-in page opens', 'Press Android back without signing in', 'See "Payment Pending - Your payment might have been processed" on Checkout', 'Tap "Pay with PayPal" again and close the PayPal tab with its X', 'See the same "Payment Pending" dialog again'];
const D4_SENTINEL = ['Select PayPal on checkout with "Remember my information" ticked', 'Tap "Pay with PayPal": the PayPal sandbox opens', 'Sign in to the PayPal sandbox', 'Tap "Agree and Pay"', 'See PayPal\'s "Something went wrong" page'];
const D4D5 = ['Open the basket and tap "Go to checkout"', 'Tap the payment row, choose new PayPal with "Remember my information" ticked and tap "Confirm"', 'Tap "Pay with PayPal": the PayPal sandbox opens on Link PayPal to the shop', 'Tap "Agree and Pay"', 'See PayPal\'s "Something went wrong" page, then tap "Return to Merchant"', 'See "Payment cancelled" in the app and no order placed'];
const PAID = { expected: 'An order whose PayPal payment was cancelled is not shown as paid', actual: 'Order page says Paid by PayPal', verdict: 'reproduced' };
const board = (rows) => storyboardFlowSteps({ steps: rows.map(([caption, verb], i) => ({ caption: `Step ${i + 1}: ${caption}`, [verb]: verb === 'goto' ? '/' : { text: 'x' } })) });
const withCaptions = (lines) => captionsFlowSteps({ steps: lines.map((caption, i) => ({ caption: `Step ${i + 1}: ${caption}`, atMs: i })) });

test('live 2: a reproduction shown twice (act, outcome, act again, outcome again) passes, each attempt in order', () => {
  const d3 = live('d3-repro.captions.json');
  assert.equal(flowProblem(captionsFlowSteps(d3), D3_TWICE, d3.closing), undefined);
  assert.equal(flowProblem(captionsFlowSteps(d3), D3_TWICE), undefined);
  // the outcome shown first, before any of the actions, is still refused, though the video ends on it again
  const first = board([['open the order page: it says Paid by PayPal', 'goto'], ['see "Paid by PayPal" on the order page', 'expect'], ['pick a restaurant, add an item to the basket and go to checkout', 'click'], ['choose PayPal as the payment method at checkout', 'click'], ['click "Order and pay"', 'click'], ['click "Cancel and return to the shop" on PayPal', 'click'], ['open the order page', 'goto'], ['see "Paid by PayPal" on the order page', 'expect']]);
  assert.match(flowProblem(first, REAL, PAID), /it shows the outcome \("Step 1: open the order page: it says Paid by PayPal"\) before the actions that lead to it: "Pick a restaurant/);
});

test('live 2: one video step shows one reproduction step: a caption naming every action shows only the first', () => {
  const n2 = withCaptions(['Pick a restaurant, add an item to the basket, go to checkout, choose PayPal as the payment method, click "Order and pay" and cancel on PayPal to return to the shop', 'Order page opened', 'Tracker card on the order page', 'Order details on the order page', 'Payment row on the order page', 'See "Paid by PayPal" on the order page']);
  assert.match(flowProblem(n2, REAL, PAID), /shows no step for these steps of the reproduction, in order: "At checkout, choose PayPal as the payment method" \(an action\), "Click "Order and pay": PayPal opens" \(an action\), "On PayPal, click "Cancel and return to the shop"" \(an action\): each step appears, in order, one video step each/);
  // the outcome may be shown by the caption of the action just before it ("Tap Agree and Pay: PayPal says ...")
  const d4 = live('d4-sentinel.captions.json');
  assert.equal(flowProblem(captionsFlowSteps(d4), D4_SENTINEL, d4.closing), undefined);
  const d45 = live('d4d5-repro.captions.json');
  assert.equal(flowProblem(captionsFlowSteps(d45), D4D5, d45.closing), undefined);
});

test('live 2: the outcome step names what the defect is about, never only a generic word ("the order total is shown")', () => {
  const n3 = board([['open the order page', 'goto'], ['click the restaurant name on the order page', 'click'], ['click the basket summary: checkout receipt', 'click'], ['click the PayPal payment method row', 'click'], ['click the Order and pay help icon', 'click'], ['click the PayPal logo: Cancel and return to the shop tooltip', 'click'], ['the order total is shown', 'expect']]);
  assert.match(flowProblem(n3, REAL, PAID), /shows no step for these steps of the reproduction, in order: "See "Paid by PayPal" on the order page" \(the outcome, named by paid, paypal\)/);
  // without the claim, the step's own words, generic ones aside
  assert.match(flowProblem(n3, REAL), /\(the outcome, named by paid, paypal\)/);
  assert.equal(flowProblem(captionsFlowSteps(live('full-repro.captions.json')), REAL, PAID), undefined);
});

test('live 2: a sign-in opening the reproduction is optional on camera; a sign-in inside the flow is a step', () => {
  assert.deepEqual([...optionalSteps(REAL)], [REAL[0]]);
  assert.deepEqual(listedSteps(REAL), REAL.slice(1));
  assert.deepEqual([...optionalSteps(D4_SENTINEL)], []);
  assert.deepEqual(listedSteps(D4_SENTINEL), D4_SENTINEL);
  // the PayPal sandbox sign-in, after checkout, must be shown
  const skipped = withCaptions(['Select PayPal on checkout and keep "Remember my information" ticked', 'Tap "Pay with PayPal": the PayPal sandbox opens', 'Tap "Agree and Pay": PayPal says "Something went wrong"', 'The basket is emptied (clean-up)', 'The app restarts']);
  assert.match(flowProblem(skipped, D4_SENTINEL, live('d4-sentinel.captions.json').closing), /does not show the full flow: the video shows no step for these steps of the reproduction, in order: "Tap "Agree and Pay"" \(an action\)/);
  // and an opening sign-in, shown or not, is not asked for
  const full = live('full-repro.captions.json');
  assert.equal(flowProblem(captionsFlowSteps(full), REAL.slice(1), PAID), flowProblem(captionsFlowSteps(full), REAL, PAID));
});

test('live 2: a claim sharing one word with the outcome step does not narrow it to that word (a look-only PayPal page mid-flow is not the outcome)', () => {
  const v = withCaptions(['Pick a restaurant, add an item to the basket and go to checkout', 'At checkout, choose PayPal as the payment method', 'Click "Order and pay": the PayPal page opens', 'The PayPal login page is shown', 'On PayPal, click "Cancel and return to the shop"', 'Open the order page', 'The order page says Paid by PayPal']);
  assert.equal(flowProblem(v, REAL, { actual: 'The PayPal payment shows as complete' }), undefined);
});

// Review of #166 (2026-12-23): correct videos that were refused, and what must still be.
const story = (rows) => storyboardFlowSteps({ steps: rows.map(([caption, verb]) => ({ caption, [verb]: verb === 'goto' ? '/' : { text: 'x' } })) });

test('a product fault worded "not recorded" is not a video that leaves its outcome off camera', () => {
  const steps = ['Open the timesheet', 'Click Clock out', 'The timesheet has no end time'];
  const v = story([['Open the timesheet', 'goto'], ['Click Clock out', 'click'], ['The timesheet has no end time', 'expect']]);
  for (const actual of ['The clock-out time is not recorded', 'The payment was not recorded in the log']) assert.equal(flowProblem(v, steps, { actual }), undefined, actual);
  assert.equal(flowProblem([...v.slice(0, 2), { caption: 'Step 3: the timesheet has no end time: it is not recorded', kind: 'observe' }], steps), undefined);
  // the video itself said to miss the outcome is still refused
  for (const actual of ['The return to Checkout is not recorded on camera', 'The error is not in the recording', 'The final screen is not shown in the video', 'The list was not captured in the video', 'Paid by PayPal, not on camera']) assert.match(flowProblem(v, steps, { actual }), /closing card says the outcome is not on camera/, actual);
});

test('reloading, going back and leaving a page are a storyboard\'s goto; every other action is not', () => {
  const draft = ['Open the note', 'Type a note', 'Reload the page', 'The Draft field is empty'];
  assert.equal(flowProblem(story([['Open the note', 'goto'], ['Type a note', 'fill'], ['Reload the page', 'goto'], ['The Draft field is empty', 'expect']]), draft), undefined);
  const back = ['Open the product list', 'Choose the red filter', 'Open the first product', 'Go back to the product list', 'See that the red filter is gone'];
  assert.equal(flowProblem(story([['Open the product list', 'goto'], ['Choose the red filter', 'click'], ['Open the first product', 'click'], ['Go back to the product list', 'goto'], ['The red filter is gone', 'expect']]), back), undefined);
  const leave = ['Open Profile', 'Fill in the nickname', 'Leave the page and open Profile again', 'See the old nickname'];
  assert.equal(flowProblem(story([['Open Profile', 'goto'], ['Fill in the nickname', 'fill'], ['Leave the page and open Profile again', 'goto'], ['The old nickname is back', 'expect']]), leave), undefined);
  // the step that reloads is still a step: a video without it is refused
  assert.match(flowProblem(story([['Open the note', 'goto'], ['Type a note', 'fill'], ['The Draft field is empty', 'expect'], ['The Draft field is still empty', 'expect']]), draft), /"Reload the page" \(an action\)/);
  // an address never stands in for another action, nor for one named beside a reload
  for (const act of ['Cancel on the PayPal page', 'Leave a review for the product', 'Reload the page and click Save', 'Click Back on the product page'])
    assert.match(flowProblem(story([['Open the shop', 'goto'], [act, 'goto'], ['The total is wrong', 'expect']]), ['Open the shop', act, 'See the total is wrong']), /\(an action\)/, act);
});

test('a result that starts with the name of a control is what the screen shows, not an action', () => {
  for (const shown of ['Save button stays enabled', 'Search results are empty', 'Cancel button overlaps the total', 'Close button has no label', 'Search results empty', 'Save button disabled', 'Confirm dialog stays open']) {
    assert.equal(stepActs(shown), false, shown);
    assert.equal(flowProblem(story([['Open the form', 'goto'], ['Click Clear', 'click'], [shown, 'expect']]), ['Open the form', 'Click Clear', shown]), undefined, shown);
  }
  for (const acts of ['Save the form', 'Save changes', 'Click Save button that is disabled', 'Click the button that is disabled', 'Tap Pay shows an error', 'Select item 3 that has a label', 'Remove item that is sold out', 'Add button to the page', 'Search for shoes', 'Cancel order 12', 'Submit form', 'Close tab', 'Delete button']) assert.equal(stepActs(acts), true, acts);
  // an action that ends the steps still has to be shown acting, and the refusal says how a result is worded
  assert.match(flowProblem(story([['Open checkout', 'goto'], ['The Pay button', 'expect']]), ['Open checkout', 'Tap Pay']), /"Tap Pay" \(an action\): .*; when the last step is what the screen shows, not an action, start it with "See"/);
});

// Review of #172 (2026-12-23).
test('results worded as a failure or a missing control, and a reload by its key, are read as what they are', () => {
  for (const shown of ['Save fails with a 500 error', 'Delete option missing from the menu', 'Send message fails', 'Edit link greyed out', 'Search field is empty', 'Submit button does nothing']) {
    assert.equal(stepActs(shown), false, shown);
    assert.equal(flowProblem(story([['Open the form', 'goto'], ['Click Clear', 'click'], [shown, 'expect']]), ['Open the form', 'Click Clear', shown]), undefined, shown);
  }
  for (const acts of ['Set status to open', 'Set the status to disabled', 'Select enabled items', 'Delete empty rows', 'Remove hidden column', 'Leave the quantity empty', 'Select all visible', 'Click Save and it fails', 'Tap Pay fails', 'Change view to list']) assert.equal(stepActs(acts), true, acts);
  const draft = ['Open the note', 'Type a note', 'Press F5 to reload the page', 'The Draft field is empty'];
  assert.equal(flowProblem(story([['Open the note', 'goto'], ['Type a note', 'fill'], ['Press F5 to reload the page', 'goto'], ['The Draft field is empty', 'expect']]), draft), undefined);
  // a key that is not a reload is pressed
  assert.match(flowProblem(story([['Open the note', 'goto'], ['Type a note', 'fill'], ['Press Enter on the note', 'goto'], ['The Draft field is empty', 'expect']]), [draft[0], draft[1], 'Press Enter on the note', draft[3]]), /"Press Enter on the note" \(an action\)/);
});

test('a video that says it cuts away from the outcome is refused', () => {
  const v = story([['Open checkout', 'goto'], ['Click Pay', 'click'], ['The order is paid', 'expect']]);
  for (const actual of ['The recording cuts to the home screen', 'The video then cuts to the order list']) assert.match(flowProblem(v, undefined, { actual }), /closing card says the outcome is not on camera/, actual);
});
