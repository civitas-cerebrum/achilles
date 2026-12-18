# Baseline reproduction: introduced by the change, or pre-existing

The one home of this rule. Every other file links here and does not restate it.

**Every defect found while testing a change is reproduced on the main build before it is classified and reported.** The change build is the build under test (a PR, a ticket's branch, a dev's local work); the main build is the same product without the change. The same steps, the same account role, the same data and the same device or browser run on both. The result decides where the defect is reported:

- seen on the change build and not on main: **introduced by the change**, reported with the ticket's testing and its verdict;
- seen on both: **pre-existing**, reported as an existing issue, apart from the ticket's verdict, and the report says it is also on main;
- not checked on main: said in so many words, with the reason (`baseline not checked: <reason>`). The origin is never guessed.

The rule exists so a ticket is not failed for a bug its change did not cause, and a bug the change did cause is not waved through as "always been like that".

## Who runs it, and when

The reproducer that confirms the defect runs the baseline, in the same dispatch, after it has reached its verdict on the change build ([`../../defect-confirmation/SKILL.md`](../../defect-confirmation/SKILL.md) §"Baseline on the main build"). It has the steps in hand; a second expert would have to find them again. It runs for every `bug` and every `real-in-source` verdict; `spec-ambiguity` and `not-a-bug` get none.

A `real-in-source` defect has no live reproduction to repeat, so its baseline is read in the source: the same lines on the main branch (`git show <main-ref>:<file>`), `method: source`.

## Not applicable: runs without a change

A run that tests no change (an exploratory bug hunt on one environment, a suite repair, a nightly failure, a coverage pass) has no change build and so no main build to compare with. Its report says the baseline is not applicable, and a defect a reproducer confirms in it carries `origin: not-applicable` with the reason (`no change under test: exploratory run on <environment>`). The rule applies again the moment a run is about a change, whatever the workflow.

## The main build

The main build is the product at the main branch (the merge-base of the change, or the main branch's head when the merge-base is not deployable), on the same kind of target as the change build.

**Web UI.** The environment or deployment without the change, chosen down the ladder of [`verify-change/phase-8-negative-control.md`](verify-change/phase-8-negative-control.md) (a preview of the merge-base, a local build of main, production, the change's feature flag off). Production is used only when the reproduction writes nothing: a reproduction that creates, edits or deletes data is never replayed on production, and with no other main environment the result is `not-checked` with that reason. Same browser, same viewport, same account role (another account of the same role where the environments do not share accounts), same fixture files. Record the main build by URL and the commit or build id it serves (a version endpoint, a build footer, the deployment record).

**Platform (iOS, Android).** A debug build of the main branch, installed on the same device in place of the change build:

1. Record the change build's identity first: app id, version name and build number (`adb shell dumpsys package <appPackage>` on Android; the app's `Info.plist` values or `xcrun simctl appinfo` on iOS).
2. Obtain the main build: the CI artifact of the main branch's latest debug build, or a local debug build of the merge-base with the project's build command. Same app id and same signing as the change build, so it installs in place.
3. Install it over the change build (`adb install -r -d <main>.apk` on Android, where `-d` allows a lower build number; `xcrun simctl install <udid> <main>.app` on a simulator, the project's device install command on a real iOS device). When the signatures differ, uninstall first; that clears the app's data, so log in again and say so.
4. Verify the installed identity is the main build's, then run the same steps, `attempts` times.
5. **Reinstall the change build and verify its identity**, also when the baseline was blocked or failed halfway. A device left on the main build makes every later run test the wrong app.

A build swap is device-wide state: no other expert uses the device while it runs, so the orchestrator dispatches that reproducer alone ([`verify-change/phase-7a-defect-confirmation.md`](verify-change/phase-7a-defect-confirmation.md) §"The brief: one reproducer per suspected defect"). Installing apps is otherwise forbidden to a device session ([`platform-inspection-protocol.md`](platform-inspection-protocol.md) §7.2); the brief that names the main build grants it for this swap and nothing else.

**API, backend or data defects.** The main build of the service that serves the request: a main deployment of it, or a local run of the main branch, with the same request and the same data.

When none of these can be had (no main build, the environment is down, the data the steps need does not exist there, the budget does not cover it), the result is `not-checked` and the reason names which.

## Attempts on main

A defect that showed every time on the change build needs as many attempts on main as on the change build. A defect that showed some of the time needs enough attempts on main that, at the change build's rate, it would be expected at least three times: `ceil(3 × attempts / observed)` (seen 1 in 3: nine attempts on main; seen 2 in 3: five). Fewer than that, and a clean main run proves nothing: the origin is `undetermined`, with the counts in the reason. Record what varied, as on the change build.

## The record

The reproducer's return carries a `baseline` object ([`schemas/subagent-returns/defect-repro.schema.json`](../../../schemas/subagent-returns/defect-repro.schema.json)):

| Field | Holds |
|---|---|
| `result` | what happened on main: `reproduced`, `not-reproduced`, `not-reachable` (the steps cannot be taken on main because the change adds the screen, field or endpoint they go through), `not-checked`, `not-applicable` |
| `origin` | the classification, below |
| `method` | `live` (the steps on the main build) or `source` (the main branch's code, for `real-in-source`) |
| `platform` | `web`, `android`, `ios`, `api` (the target the steps ran on); required unless the origin is `not-applicable` |
| `change-build`, `main-build` | the identity of each: URL and commit, or app id, version and build number |
| `attempts`, `observed` | the counts on main |
| `restored` | android and ios: `true` once the change build is reinstalled and its identity verified; required whenever a main build was named for a device, also when the baseline then failed |
| `reason` | required for `undetermined` and `not-applicable`; what the classification rests on otherwise |
| `evidence` | the captures from the main build (a screenshot, the response), paths that exist; at least one for a live `pre-existing` or `worsened` |

| `origin` | When | Reported |
|---|---|---|
| `introduced` | `not-reproduced` with the attempts above, or `not-reachable` | with the ticket: in its defect list and its verdict; filed against the ticket |
| `worsened` | `reproduced`, and the change build makes it worse: more severe, on more inputs or screens, or more often | with the ticket, naming the part that exists on main and what the change added |
| `pre-existing` | `reproduced`, and the change does not make it worse (also when the change makes it milder without fixing it; say so) | as an existing issue, apart from the ticket's verdict; never counts against the change |
| `undetermined` | `not-checked`, or too few attempts on main | with the ticket, labelled `baseline not checked: <reason>`; never moved to existing issues without a check |
| `not-applicable` | the run tests no change | as the run reports defects, with the reason |

**Origin never changes an acceptance criterion's verdict.** A criterion the change was meant to satisfy and that fails on both builds is a failed criterion of the ticket: the change did not do what it promised. The defect behind it is `pre-existing` in origin and the criterion is still `fail`.

## Where it is reported

[`verify-change/reporting.md`](verify-change/reporting.md) §"9c. Reporting" (the defect list and the existing-issues list), §"9d. Filing the defects" (a pre-existing defect is a standalone bug, never a rework sub-task of the ticket), the defect audit ([`verify-change/phase-7a-defect-confirmation.md`](verify-change/phase-7a-defect-confirmation.md) §"The audit: `docs/evidence/<ticket>/defect-audit.md`"), and the ticket text ([`../../bug-report/SKILL.md`](../../bug-report/SKILL.md) §"Step 0: a confirmed verdict, or no ticket"). A reviewer refuses a defect classified without a baseline ([`../../review/SKILL.md`](../../review/SKILL.md) §"Mode 4: adversarial probe (verify-change)"), and the harness refuses to record such a confirmation ([`docs/harness/claude-code.md`](../../../docs/harness/claude-code.md), hook 3).
