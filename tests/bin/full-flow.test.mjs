import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { FULL_FLOW_RULE, flowProblem, manifestFlowProblem, manifestFlowSteps, storyboardFlowSteps, captionsFlowSteps } from '../../cli/lib/full-flow.mjs';
import { evidenceProblems } from '../../cli/caption-track.mjs';

const fixture = (p) => JSON.parse(readFileSync(new URL(`../../schemas/${p}`, import.meta.url), 'utf8'));

// The owner's rejected video (2026-12-19): it opened an existing unpaid order's page and showed "Paid by PayPal",
// instead of checkout, PayPal, cancel, then the order page.
const END_STATE_CAPTIONS = { title: 'ABC-9-D1: order shows Paid by PayPal after a cancelled payment', steps: [{ caption: 'Step 1: open the order page of order 1234', atMs: 0 }, { caption: 'Step 2: observe the payment line says Paid by PayPal', atMs: 4000 }], closing: { expected: 'Not paid', actual: 'Paid by PayPal', verdict: 'reproduced' } };
const FULL_CAPTIONS = { ...END_STATE_CAPTIONS, steps: [
  { caption: 'Step 1: open the app signed in as the test account', atMs: 0 },
  { caption: 'Step 2: add the item to the basket and tap Checkout', atMs: 4000 },
  { caption: 'Step 3: choose PayPal and tap Pay', atMs: 8000 },
  { caption: 'Step 4: cancel on the PayPal page', atMs: 12000 },
  { caption: 'Step 5: open the order page; it says Paid by PayPal', atMs: 16000 },
] };

test('a full flow passes: a start, the actions that lead to the result, and the outcome (defect and pass alike)', () => {
  assert.equal(flowProblem(captionsFlowSteps(FULL_CAPTIONS)), undefined);
  assert.equal(flowProblem(captionsFlowSteps({ ...FULL_CAPTIONS, closing: { ...FULL_CAPTIONS.closing, verdict: 'passed' } })), undefined);
  // the repo's own valid fixtures: a device pass run, a storyboard reproduction
  assert.equal(flowProblem(captionsFlowSteps(fixture('caption-track.fixtures/valid-device-run.json'))), undefined);
  assert.equal(flowProblem(storyboardFlowSteps(fixture('evidence-video.fixtures/valid-reproduction.json'))), undefined);
  // a storyboard verification: open, act, check the result
  const pass = { steps: [{ caption: 'open checkout', goto: '/checkout' }, { caption: 'pay with PayPal', click: { text: 'PayPal' } }, { caption: 'the order is paid', expect: { text: 'Paid' } }] };
  assert.equal(flowProblem(storyboardFlowSteps(pass)), undefined);
  // a run that stopped on its trigger: the failure is the outcome on screen
  assert.equal(flowProblem([{ caption: 'open checkout', kind: 'open' }, { caption: 'tap Pay', kind: 'act', failed: true }]), undefined);
});

test('an end-state-only video is refused with the rule named: opening the result page and observing it', () => {
  const p = flowProblem(captionsFlowSteps(END_STATE_CAPTIONS));
  assert.match(p, /does not show the full flow/);
  assert.match(p, /after its first step \("Step 1: open the order page of order 1234"\) it only observes/);
  assert.match(p, /a video of only the end state, or of data or an API response proving it, is refused/);
  assert.ok(p.includes(FULL_FLOW_RULE));
  // a storyboard: goto the result page by its address, then expect; a second goto is not a step of the flow
  const board = { steps: [{ caption: 'open the order', goto: '/orders/1234' }, { caption: 'open its payment tab', goto: '/orders/1234/payment' }, { caption: 'it says Paid by PayPal', expect: { text: 'Paid by PayPal' } }] };
  assert.match(flowProblem(storyboardFlowSteps(board)), /it only observes/);
  // one step alone
  assert.match(flowProblem(storyboardFlowSteps({ steps: [{ caption: 'open the order', goto: '/orders/1234' }] })), /it shows only its first step/);
  // a pass video likewise: the success screen opened by its address and looked at
  const passEnd = { ...END_STATE_CAPTIONS, steps: [{ caption: 'open the confirmation page', atMs: 0 }, { caption: 'verify it says Thank you', atMs: 3000 }], closing: { expected: 'Thank you', actual: 'Thank you', verdict: 'passed' } };
  assert.match(flowProblem(captionsFlowSteps(passEnd)), /does not show the full flow/);
});

test('a video that stops on its trigger, with no outcome step after it, is refused', () => {
  const board = { steps: [{ caption: 'open checkout', goto: '/checkout' }, { caption: 'tap Pay', click: { text: 'Pay' } }] };
  assert.match(flowProblem(storyboardFlowSteps(board)), /ends on the step that triggers the outcome \("Step 2: tap Pay"\) and shows no step after it/);
  // a caption may name its outcome with its action: a device video's last step is not refused for it
  assert.equal(flowProblem(captionsFlowSteps({ steps: [{ caption: 'open the app', atMs: 0 }, { caption: 'tap Pay; the order shows Paid', atMs: 3000 }], closing: {} })), undefined);
});

test('manifests: a storyboard manifest by its recorded actions, a captioned manifest by its step cues; an API flow video and a manifest with no steps are not judged', () => {
  const story = { steps: [{ n: 1, caption: 'Step 1: open the order', action: 'goto', atMs: 0 }, { n: 2, caption: 'Step 2: it says Paid', action: 'expect', atMs: 3000 }], video: {}, closing: { verdict: 'reproduced' } };
  assert.match(manifestFlowProblem(story, 'ABC-9-D1.json'), /^ABC-9-D1\.json: the video does not show the full flow/);
  const full = { ...story, steps: [story.steps[0], { n: 2, caption: 'Step 2: pay and cancel', action: 'click', atMs: 2000 }, { ...story.steps[1], n: 3 }] };
  assert.equal(manifestFlowProblem(full, 'x.json'), undefined);
  // achilles-caption: two steps noted at the same moment share one cue, and both count
  const cues = { cues: [{ kind: 'title', text: 't' }, { kind: 'step', text: 'Step 1: open the app' }, { kind: 'step', text: 'Step 2: tap Checkout\nStep 3: cancel the payment' }, { kind: 'closing', text: 'c' }] };
  assert.deepEqual(manifestFlowSteps(cues).map((s) => s.caption), ['Step 1: open the app', 'Step 2: tap Checkout', 'Step 3: cancel the payment']);
  assert.equal(manifestFlowProblem(cues, 'r.captions.json'), undefined);
  assert.match(manifestFlowProblem({ cues: [{ kind: 'step', text: 'Step 1: open the order' }, { kind: 'step', text: 'Step 2: see Paid by PayPal' }] }, 'r.captions.json'), /it only observes/);
  assert.equal(manifestFlowSteps({ schema: 'achilles/flow-video@1', beats: [] }), null);
  assert.equal(manifestFlowProblem({ closing: { verdict: 'passed' } }, 'video.json'), undefined);
});

test('achilles-caption: captions that show only the end state are not evidence', () => {
  assert.match(evidenceProblems(END_STATE_CAPTIONS).join('\n'), /does not show the full flow/);
  assert.deepEqual(evidenceProblems(FULL_CAPTIONS), []);
});

test('a step whose several actions repeat its caption counts as one step that acts, and as showing its outcome when it checks it', () => {
  // evidence-video.md: a step that needs several actions repeats its caption exactly, so it is held once
  const pay = 'Step 2: choose PayPal and pay';
  const board = { steps: [{ caption: 'Step 1: open checkout', goto: '/checkout' }, { caption: pay, waitFor: { text: 'PayPal' } }, { caption: pay, click: { text: 'Pay' } }, { caption: 'Step 3: the order says Paid', expect: { text: 'Paid' } }] };
  assert.equal(flowProblem(storyboardFlowSteps(board)), undefined);
  const manifest = { steps: board.steps.map((s, i) => ({ n: i + 1, caption: s.caption, action: Object.keys(s).find((k) => k !== 'caption') })), video: {} };
  assert.equal(manifestFlowProblem(manifest, 'm.json'), undefined);
  // the last step clicks, then checks its result under the same caption: it shows its outcome
  const last = { steps: [{ caption: 'Step 1: open checkout', goto: '/checkout' }, { caption: pay, click: { text: 'Pay' } }, { caption: pay, expect: { text: 'Paid' } }] };
  assert.equal(flowProblem(storyboardFlowSteps(last)), undefined);
  // repeating a caption over opening and looking still acts nowhere
  const look = { steps: [{ caption: 'Step 1: open the order', goto: '/orders/1' }, { caption: 'Step 2: it says Paid', goto: '/orders/1/payment' }, { caption: 'Step 2: it says Paid', expect: { text: 'Paid' } }] };
  assert.match(flowProblem(storyboardFlowSteps(look)), /it only observes/);
});

test('a caption is an observation only when worded as one: "check out" and "check the box" act, "check that" looks', () => {
  const caps = (second) => captionsFlowSteps({ steps: [{ caption: 'Step 1: open the app', atMs: 0 }, { caption: second, atMs: 3000 }, { caption: 'Step 3: verify the order says Paid', atMs: 6000 }], closing: {} });
  for (const acts of ['Step 2: check out with PayPal', 'Step 2: check the Save card box', 'Step 2: view basket and tap Pay', 'Step 2: read the code from the SMS and enter it']) assert.equal(flowProblem(caps(acts)), undefined, acts);
  for (const looks of ['Step 2: check that the order is listed', 'Step 2: observe the order line', 'Step 2: see that the order is there', 'Step 2: verify the total']) assert.match(flowProblem(caps(looks)), /it only observes/, looks);
});

