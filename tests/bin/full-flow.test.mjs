import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { FULL_FLOW_RULE, flowProblem, manifestFlowProblem, manifestFlowSteps, storyboardFlowSteps, captionsFlowSteps, stepActs } from '../../cli/lib/full-flow.mjs';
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
  assert.match(flowProblem(storyboardFlowSteps({ steps: [{ caption: 'Open About us', goto: '/about' }, { caption: 'The heading is misspelt', expect: { text: 'Abuot' } }] }), STATIC), /it shows 2 steps, but the reproduction lists 3/);
});

test('a reproduction that acts is refused a video that only opens the result: an order page after checkout opened by its address', () => {
  const p = flowProblem(captionsFlowSteps(END_STATE_CAPTIONS), PAYPAL);
  assert.match(p, /does not show the full flow/);
  assert.match(p, /a video of only the end state, or of data or an API response proving it, is refused/);
  assert.ok(p.includes(FULL_FLOW_RULE));
  // as many steps as the reproduction, but the actions skipped: the order page opened by its address, then looked at
  const deep = { steps: [{ caption: 'Open the shop', goto: '/' }, { caption: 'Open the basket', goto: '/basket' }, { caption: 'Open checkout', goto: '/checkout' }, { caption: 'Open the PayPal return page', goto: '/paypal/cancel' }, { caption: 'Open the order page', goto: '/orders/1234' }, { caption: 'It says Paid by PayPal', expect: { text: 'Paid by PayPal' } }] };
  assert.match(flowProblem(storyboardFlowSteps(deep), PAYPAL), /the reproduction acts in 3 steps \("Add the item to the basket and open checkout", "Choose PayPal and pay", "Cancel on the PayPal page"\), but the video acts in 0: it skips the actions that bring the result about/);
  // a pass video likewise, against its scenario's steps
  assert.match(flowProblem(storyboardFlowSteps({ steps: [{ caption: 'Open the confirmation page', goto: '/thanks' }, { caption: 'It says Thank you', expect: { text: 'Thank you' } }] }), ['Open the shop', 'Pay with a card', 'See Thank you']), /the reproduction acts in 1 step/);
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
  for (const acts of ['Step 2: check out with PayPal', 'check the Save card box', 'view basket and tap Pay', 'read the code from the SMS and enter it', 'Open the basket and tap Checkout', 'Submit the form']) assert.equal(stepActs(acts), true, acts);
  for (const looks of ['Step 2: check that the order is listed', 'observe the order line', 'see the total', 'verify the total', 'Open the order page', 'Go to Settings', 'Navigate to About us', 'Launch the app', 'Sign in as the test user']) assert.equal(stepActs(looks), false, looks);
});
