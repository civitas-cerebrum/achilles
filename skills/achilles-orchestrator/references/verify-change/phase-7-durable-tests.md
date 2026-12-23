# 7. Durable tests and sentinels

Regression tests go in the project's suite, not the bundle. One test per AC, plus edge cases and close-regression cover for what the diff touched nearby.

**Start from the flow scripts.** The walk left a runnable script per criterion flow (phase 6, 6f) and the reproducers confirmed the suspect scripts. The author's brief names them. Turn each into a suite test (Steps API, page repository, test ID); do not walk the flow again. Drive the application by hand only for a state no script reaches, and say which.

**Every test states its scenario in plain language** ([TB-I5](../test-baseline.md#tb-i5)): in its details, one `{ type: 'step', description }` annotation per step in order, written as the tracker comment would list it ("Choose PayPal on checkout", "Press back on the PayPal page"), and one `{ type: 'expected', description }`; a sentinel's expected result is the correct behaviour, and its `actual` annotation names the defect. No selector, element key or code in either. They are what a reader sees next to the result in a run viewer, a report or the comment, so write them for someone who will not open the spec; on a platform test the captions follow the same steps.

**Every case the inspector checked by hand in §6 ends up in a test.** A case that belongs to an AC becomes an assertion in that AC's test, not a test of its own. A re-verification round re-checks behaviour by running these tests and does not drive the app again ([`../../workflows/verify-change.md`](../../workflows/verify-change.md) §"Re-verification rounds"), so a case left out here is either re-checked by hand on every round or never checked again.

**Written is not committed.** Whether these tests land in the suite or stay in the evidence
bundle is §8d's decision, made after they have proven themselves in §8–8c, and the default is
that they stay. Write them to committable standard either way; a test that would embarrass the
suite proves nothing as evidence either.

For each defect whose verdict in [phase-7a-defect-confirmation](phase-7a-defect-confirmation.md) is `bug`, write a **sentinel**: assert the *correct* behaviour and mark it `test.fail()`. It fails today, keeps the suite green, and flips to a loud "expected to fail but passed" the moment someone fixes the bug, which is the signal to delete it.

**A sentinel cites where the defect is recorded** in its own `// defect: <ref>` line: the tracker issue key once filed, and until then its defect id or its entry in `docs/evidence/<ticket>/defect-audit.md` (pointer grammar: [`../test-baseline.md`](../test-baseline.md#defect-pointers-and-sentinels)). The run's own notes or knowledge base are not a record. A `real-in-source`, `spec-ambiguity` or `not-a-bug` verdict never gets a sentinel; an existing sentinel whose defect gets one of those verdicts is removed in the same pass. A `bug` whose baseline origin is `pre-existing` gets its sentinel too, and its `test.fail()` message says it is also on main, so no reader takes it for the change's ([`../baseline-reproduction.md`](../baseline-reproduction.md)).

**Scope of the `test.fail()` licence.** A sentinel written here takes form (a) of the two accepted sentinel forms ([TB-F6](../test-baseline.md#tb-f6)), **tied to a resolvable defect record**, with a removed-when-fixed lifecycle (the "flips loud → delete" mechanism above IS the lifecycle). Where no defect record owns the marker it is banned: coverage-expansion and its adversarial passes never commit `test.fail()`; their suspected bugs stay ledger-only (see `../../workflows/expand-coverage.md` §"Not this workflow"; resolution record: `../test-composition-standards.md` §3.2).

```ts
// defect: <TICKET>-D1
test('TCSG-000110 · [SENTINEL <TICKET>-D1] <correct behaviour> @known-defect', {
  annotation: [
    { type: 'step', description: '<what the tester does, in user language>' },
    { type: 'step', description: '<the next step>' },
    { type: 'expected', description: '<the correct behaviour the user should see>' },
    { type: 'actual', description: '<TICKET>-D1: <what the app does instead>' },
  ],
}, async ({ steps }) => {
  test.fail(true, '<TICKET>-D1: <what is wrong>. Delete this sentinel once fixed.')
  await steps.verifyCount('stateMarker', 'SomePage', { exactly: 0 })
})
```

Sentinels carry the `@known-defect` tag (canonical: `../test-identity.md` §2) so the repair-suite workflow and `failure-diagnosis` exempt them from heal and rerun cycles; the tag marks the intentional relationship to a filed defect; `test.fail()` only inverts the reporting. The title's leading test ID follows [TB-I1](../test-baseline.md#tb-i1).

**Pick a durable observable.** A sentinel is worthless if the app erases its own evidence; see the session-storage trap below.

**Feature gates must ask the ENVIRONMENT, never the page.** A gate that probes the feature's own
selector and skips when it is missing cannot distinguish "not deployed yet" from "regressed":
they look identical. Measured: with the feature's root element hidden, a page-probing gate turned a
total AC regression into `2 skipped` instead of `2 failed`. The gate that keeps the nightly green
also blinds the suite to the thing it exists to catch.

Have the environment declare expectation instead, and default to fail-closed (the gate below).

**Every absence assertion needs a positive control in the same test.** `count === 0`,
`toBeHidden` (which passes on ZERO matches) and "element not present" all pass on a 404, an
unhydrated page, a challenge page, and an environment where the feature never existed. Assert the
page is alive first, then absence means something.

If the suite runs against an environment where the feature is not deployed yet, gate it: with
**this** implementation, not one of your own. Copy it verbatim; §8's negative control depends on
the `GATE_OFF` escape being present.

```ts
// ONE gate. Env-declared, fail-closed, with all four outcomes in code.
// Ticket keys contain hyphens, which are illegal in env identifiers — normalise to underscores:
//   ABC-450 -> E2E_FEATURE_ABC_450
const FEATURE_ENV = 'E2E_FEATURE_ABC_450'          // <- your normalised ticket key
const GATE_OFF = process.env.E2E_FEATURE_GATE === 'off'   // §8 negative control uses this
// Legal values: 'expected' (default) | 'absent'. Anything else is a config error, not a silent pass.
const raw = process.env[FEATURE_ENV] ?? 'expected'
if (!['expected', 'absent'].includes(raw)) throw new Error(`${FEATURE_ENV} must be 'expected' or 'absent', got '${raw}'`)
const FEATURE_EXPECTED = raw === 'expected'

test.beforeEach(async ({ steps }, testInfo) => {
  // POSITIVE CONTROL FIRST. Absence assertions below are meaningless on a dead page.
  await steps.verifyState('pageRoot', 'SomePage', 'visible')

  const present = await steps.isVisible('featureRoot', 'SomePage', { timeout: 5000 })
  testInfo.annotations.push({ type: 'feature-gate', description: `expected=${FEATURE_EXPECTED} present=${present}` })

  if (GATE_OFF) return                                   // §8: run regardless, expect failures
  if (FEATURE_EXPECTED && !present) {
    throw new Error('feature expected on this environment but absent — this IS the regression')
  }
  if (!FEATURE_EXPECTED && present) {
    throw new Error('feature not expected here but rendered anyway')
  }
  if (!FEATURE_EXPECTED) test.skip(true, `not deployed here (${FEATURE_ENV}=absent)`)
})
```

| `FEATURE_EXPECTED` | feature present | outcome |
|---|---|---|
| true | yes | run |
| true | **no** | **FAIL**: the regression |
| false | no | skip, annotated |
| false | **yes** | **FAIL**: shipped where it should not have |

The environment lacking the feature sets `E2E_FEATURE_<KEY>=absent` explicitly. **Removing that one
line is what arms the tests at release**: no spec edits.
