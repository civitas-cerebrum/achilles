# Spec shape — the flat test architecture

A spec is read far more often than it is written: by the reviewer, by whoever triages it red at night, and by the
person who wrote the scenario and wants to know whether the test does what the block says. This reference shows the
one shape every UI spec takes so that a reader can put the scenario block next to the test and check them line by
line. It is linked from `test-composer` (Step 3) and the author-scenario workflow; the scenario block it implements is
defined by [`scenario-block.md`](scenario-block.md). The rules themselves live in
[`test-baseline.md`](test-baseline.md); this file is their worked example.

## The shape, rule by rule

1. **One scenario per `test()`**, titled `'<ID> · <title>'` from its scenario block, tags from the block's Type:
   `test('CHK-03 · …', { tag: ['@e2e', '@checkout'] }, async ({ … }) => { … })`
   ([TB-S1](test-baseline.md#tb-s1), [TB-I1](test-baseline.md#tb-i1), [TB-I3](test-baseline.md#tb-i3),
   [TB-S4](test-baseline.md#tb-s4)).
2. **Steps inline, in reading order**, by repository name: a reader finds step 3 of the block by reading down to the
   third step of the test ([TB-R1](test-baseline.md#tb-r1)).
3. **Verbs only for shared chores, or for what a spec may not hold.** A verb is a function over `steps` in a flow
   module, or a project fixture; it does its chore and checks its own effect, never the scenario's outcome
   ([TB-R2](test-baseline.md#tb-r2), [TB-R3](test-baseline.md#tb-r3), [TB-X1](test-baseline.md#tb-x1)).
4. **No page-object layers**: the element repository is the page model ([TB-S3](test-baseline.md#tb-s3)).
5. **The oracle is visible**: present, tied to the action, and able to fail; guard checks may follow it. An
   order-placing test attaches its evidence in the spec ([TB-R4](test-baseline.md#tb-r4),
   [TB-R5](test-baseline.md#tb-r5), [TB-R7](test-baseline.md#tb-r7)).
6. **Branching, retries and optional actions live in verbs and fixtures**, never in the spec
   ([TB-F1](test-baseline.md#tb-f1) to [TB-F7](test-baseline.md#tb-f7), [TB-X4](test-baseline.md#tb-x4)). Can-fail
   hooks are honoured by fixtures only (`test-data-conventions`, data engine).
7. **One family per file**; contexts are projects in the config, not branches in the file
   ([TB-S6](test-baseline.md#tb-s6), [TB-P3](test-baseline.md#tb-p3)).
8. **Short tests**: past the length hint a test is usually two scenarios, or a chore two tests already share
   ([TB-S5](test-baseline.md#tb-s5)).

## Before / after: the neutral example application

Scenario block `CHK-03 — Cancelling the payment modal returns to checkout without an order` (see
[`scenario-block.md`](scenario-block.md)).

**Before**: layered, generated, oracle hidden:

```ts
// tests/e2e/payments.spec.ts
for (const region of ['region-1', 'region-2']) {
  test.describe(`wallet ${region}`, () => {
    test('wallet cancel', async ({ page }) => {
      const shop = new ShopFlow(page);                  // page-object layer over the Steps API
      await shop.buyFirstItemAndPayWithWallet(region);   // five scenario steps hidden in one call
      if (region === 'region-2') {                       // branching on context in the spec
        await shop.modal().cancel();
      } else {
        await shop.cancelRedirect();
      }
      for (let i = 0; i < 3; i++) {                      // retry loop in the spec
        if (await shop.isOnCheckout()) break;
      }
      await shop.assertNoOrder();                        // which layer confirms? the reader cannot tell
    });
  });
}
```

**After**: flat, one scenario, oracle and evidence visible:

```ts
// tests/e2e/wallet-payments.spec.ts (family: wallet payments)
test('CHK-03 · Cancelling the payment modal returns to checkout without an order', {
  tag: ['@e2e', '@checkout', '@negative'],
  annotation: [                                                             // the block's Steps and Expected (TB-I5)
    { type: 'step', description: 'Add one item to the basket and go to checkout' },
    { type: 'step', description: 'Choose the wallet provider and continue to payment' },
    { type: 'step', description: 'In the payment modal, choose "Cancel and return"' },
    { type: 'expected', description: 'Checkout is shown again with the basket unchanged, and the order is not placed' },
  ],
}, async ({ steps, checkout, orders }) => {
  const req: Requirements = { payment: 'wallet', items: { count: 1 } };
  const { order } = await checkout.arriveWithPlannedBasket(req);          // step 1: chore shared by 6 scenarios → verb

  await steps.click('continueToPayment', 'CheckoutPage');                  // step 2
  await steps.click('payOption', 'PayPage');
  const modal = await checkout.paymentModal();                             // Steps bound to the modal (fixture)
  await modal.click('cancelAndReturn', 'PaymentModal');                    // step 3
  await steps.verifyUrlContains('/checkout');                              // step 4: checkout shown again
  await steps.verifyOrder('basketItems', 'CheckoutPage', order.plannedItemNames);

  await orders.expectStatus(order, 'pending');                             // oracle: api, never `placed`
  await checkout.attachEvidence(order, 'after-cancel');                    // evidence in the report
});
```

The `region-2` modal and the `region-1` same-tab redirect are two blocks (or one block with two contexts and a verb that
knows the difference); either way the spec does not branch.

## Where things go

A test body holds the scenario and nothing else. Everything else has one place:

| What you are about to write | Where it goes | Rule |
|---|---|---|
| A click, a fill, a navigation, a wait, a check | a `steps.*` call in the test body, element by repository name | [TB-A1](test-baseline.md#tb-a1) to [TB-A5](test-baseline.md#tb-a5) |
| A chore two or more tests of this file repeat (sign in and open the cart) | a helper in the spec file, not exported, with no outcome assertion | [TB-S2](test-baseline.md#tb-s2), [TB-S2a](test-baseline.md#tb-s2a) |
| A chore two or more spec files repeat, or a chore around the scenario (reaching the start state, dismissing optional chrome) that needs a branch, a bounded retry or a poll | a verb: an exported function taking `steps` first, in a flow module under `flows/` | [TB-R2](test-baseline.md#tb-r2), [TB-X1](test-baseline.md#tb-x1), [TB-X4](test-baseline.md#tb-x4) |
| State the test starts from (a signed-in session, a seeded record, a second browser context) and its teardown | a fixture in the fixtures module, or a hook that arranges and never checks the outcome | [TB-X1](test-baseline.md#tb-x1), [TB-S9](test-baseline.md#tb-s9) |
| Test data | built inside the test or a hook on every attempt; durable identities from the environment | [TB-D4](test-baseline.md#tb-d4), [TB-D2](test-baseline.md#tb-d2) |
| A selector | an entry of the page repository, never a string in the test | [TB-A5](test-baseline.md#tb-a5) |
| The outcome check of the scenario | the test body, after the action, where the reader sees it | [TB-R3](test-baseline.md#tb-r3), [TB-R4](test-baseline.md#tb-r4) |
| A raw driver call the Steps API cannot replace | a verb or fixture, citing its framework-gap row | [TB-A2b](test-baseline.md#tb-a2b), [TB-A12](test-baseline.md#tb-a12) |

## When the scenario seems to need more

The moment a test seems to need one of these, the scenario is telling you something. Do what the right-hand column says instead of writing it.

| You are about to write | Do this instead |
|---|---|
| `if` / `switch` / `? :` / `&&` around an action or a check, because the app may be in either of two states | Make the state certain before the test runs: a fixture or seeding verb puts the data in one known state, or the test skips by name on a premise the suite cannot create. Two outcomes that are both worth checking are two tests ([TB-F1](test-baseline.md#tb-f1), [TB-D5](test-baseline.md#tb-d5)) |
| `if (await steps.isVisible(…))`, `clickIfPresent`, `{ optional: true }` for a banner or dialog that may appear | A verb owns the optional chore and checks its own effect (`dismissBanners(steps)`), or a fixture removes the cause; the spec calls it unconditionally ([TB-F7](test-baseline.md#tb-f7), [TB-X4](test-baseline.md#tb-x4)) |
| A loop over rows, roles or inputs that declares tests, or one test walking a data table | One hand-written test per case, each with its own id and title; shared setup goes to a helper or verb ([TB-S1](test-baseline.md#tb-s1)) |
| A loop inside a test | A Steps call that already covers the collection (`verifyCount`, `verifyOrder`, a list-aware step), or `steps.repeat` with a named count the scenario itself defines ([TB-F2](test-baseline.md#tb-f2)) |
| A retry (`for` with `break`, `retryUntil`, `try` / `catch` and again) | A condition wait (`steps.waitFor…`, `expect.poll`, `toPass`); a bounded retry of a flaky chore lives in a verb and ends in a hard check ([TB-F4](test-baseline.md#tb-f4), [TB-F3](test-baseline.md#tb-f3)) |
| `waitForTimeout`, a sleep helper | Wait on the condition the sleep was standing in for ([TB-F5](test-baseline.md#tb-f5)) |
| `page.…`, `page.locator(…)`, `expect(page…)`, `page.evaluate(…)` | Look the action up in [`api-reference.md`](api-reference.md) and use its `steps.*` form. When the installed framework is too old for it, the framework is upgraded first ([TB-A13](test-baseline.md#tb-a13)). When no release has it, the call goes to a verb or fixture with its framework-gap row ([`framework-gap.md`](framework-gap.md)); it never stays in the test |
| A class, a `XxxPage` object, a helper that wraps one Steps call | Nothing: call the step in the test ([TB-S3](test-baseline.md#tb-s3), [TB-X2](test-baseline.md#tb-x2)) |
| A helper call that hides the steps of the scenario (`await completeCheckout(steps)` as the whole test) | Write the scenario's own steps inline, in order; only the chore before the scenario starts is a verb ([TB-R1](test-baseline.md#tb-r1)) |
| The check moved into the helper so the test is "short" | The check comes back into the test body ([TB-R3](test-baseline.md#tb-r3), [TB-S2a](test-baseline.md#tb-s2a)) |

| The action under test behaves in one of two ways depending on the build or a defect, so the test would branch on which it sees | Assert the one correct behaviour. While the application shows the other, the test is red and tagged `@known-defect` with its pointer; it is never a verb that takes whichever path it finds ([TB-R2](test-baseline.md#tb-r2), [TB-I4](test-baseline.md#tb-i4)) |
| The same block of checks pasted into several tests | A list step where the API has one (`verifyAllPresent`), or a file-local helper for the chore; the outcome check itself stays in each test ([TB-S2](test-baseline.md#tb-s2), [TB-S2a](test-baseline.md#tb-s2a)) |
| `expect.poll` or `toPass` around several steps | A condition wait on the one thing awaited; a `toPass` body holds a single read and its expectation, never actions or a branch ([TB-F4](test-baseline.md#tb-f4)) |

Moving a banned construct out of the test body into a helper, a fixture or another file does not clear it: the helper's body is held to the same flow rules ([TB-S2](test-baseline.md#tb-s2)), a driver binding may not leave the spec ([TB-A11](test-baseline.md#tb-a11)), and support code is checked too ([TB-A12](test-baseline.md#tb-a12), [TB-X1](test-baseline.md#tb-x1)).

## How a readable test looks

Beyond the rules, the tests the baseline was derived from share a look, and a new test takes it:

- Short: one behaviour, usually under thirty lines. A test that also measures something else (a render budget, a second journey) is two tests.
- Blank lines separate arrange, act and check, so the action under test stands out.
- Routes, messages and repeated values are named constants from one module, not literals scattered through the tests.
- A list of similar checks is one list step where the API has one; one assertion style for one kind of check (a status is always checked the same way).
- A comment says why, where the reason is not obvious from the step; it never restates the step.
- Verbs and helpers live where the suite already keeps them; a new directory for one function is not opened.

## The readability check

The author performs this check on every test it wrote or edited, after the lint is clean ([`stages-protocol.md`](stages-protocol.md) §"Stage 4b: API compliance review"); the compliance reviewer performs it again from the code and the scenario and records it ([`test-composition-standards.md`](test-composition-standards.md) §7). Put the scenario next to the test and read down both:

- [ ] One scenario per test, titled and tagged from its block: [TB-S1](test-baseline.md#tb-s1), [TB-I1](test-baseline.md#tb-i1), [TB-I3](test-baseline.md#tb-i3).
- [ ] Its steps and expected result in plain language, as `step` and `expected` annotations that match what the body does: [TB-I5](test-baseline.md#tb-i5).
- [ ] The test follows the scenario's steps in order, and a reader who knows the app but not the suite can say what each line does without opening another file: [TB-R1](test-baseline.md#tb-r1).
- [ ] Every helper and verb is shared or holds what a spec may not, and none holds the outcome check: [TB-R2](test-baseline.md#tb-r2), [TB-R3](test-baseline.md#tb-r3), [TB-S2a](test-baseline.md#tb-s2a).
- [ ] No page object, inline selector, sleep, `.only`, retry, loop or branch in the spec, and none moved into a helper to hide it: [TB-S3](test-baseline.md#tb-s3), [TB-A5](test-baseline.md#tb-a5), [TB-F5](test-baseline.md#tb-f5), [TB-F6](test-baseline.md#tb-f6), [TB-F4](test-baseline.md#tb-f4), [TB-F2](test-baseline.md#tb-f2), [TB-F1](test-baseline.md#tb-f1).
- [ ] The oracle is present, tied to the action, able to fail, and shows what the user is shown; order-placing tests attach evidence: [TB-R4](test-baseline.md#tb-r4), [TB-R5](test-baseline.md#tb-r5), [TB-R6](test-baseline.md#tb-r6), [TB-R7](test-baseline.md#tb-r7).
- [ ] Hooks arrange and clean; they hold no step of the scenario and no outcome check: [TB-S9](test-baseline.md#tb-s9).
- [ ] One family per file; tests within the length hint: [TB-S6](test-baseline.md#tb-s6), [TB-S5](test-baseline.md#tb-s5).

A test that fails the check is a must-fix finding of the compliance review, not a style comment.
