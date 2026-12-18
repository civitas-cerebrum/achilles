# Workflow: verify-change

A code change is the unit of QA work: a ticket paired to a PR, a branch awaiting sign-off, or a developer who just finished building something. The run produces verified evidence, durable regression tests, an independent verdict on every suspected defect, a sentinel test per confirmed defect, and a negative-control result. Phase references live under [`../references/verify-change/`](../references/verify-change/).

Core principle: the diff says where to look and what is risky; the live app says what to assert. A test written from the diff binds to one branch's implementation; a test written from observed behaviour survives it.

## Two entry points, one method

| | A: ticket-driven | B: dev-triggered |
|---|---|---|
| Trigger | a tracker issue, a PR awaiting sign-off | "I've finished this, can you test it" |
| 1 | ticket + parent → acceptance criteria verbatim | the change set → criteria derived and confirmed through `NEEDS_CONTEXT` ([entry-b](../references/verify-change/entry-b-dev-triggered.md)) |
| 2 | PR review state is a QA signal | skipped when no PR exists; say so |
| 3 | worktree the branch | uncommitted work is not in a worktree: run against the dev's tree and say so |
| 5 | deployed preview, bypass tokens | the dev's local server |
| 8 | negative control: an environment without the fix | the merge-base: the strongest form and nearly free |

Every ticket gets its own run of steps 1–9; a second ticket in the same session re-enters at step 1 and gets its own bundle, named for its key.

**Every step, every run: no trimmed shortcuts.** A run walks all of steps 1–9 in order, every sub-step included (4b, 5b, 7a, 8b, the compliance review, 8c–8e). Instructions from the person or the delegating coordinator (a named build, pre-checks, extra checks, captioned videos, an order limit) are folded into the step they belong to; they never replace the plan or drop a step, and a numbered list from the person is neither a substitute workflow nor a scope reduction. The plan in `resume.json` always lists every step. A step that cannot run is reported `BLOCKED` or `NEEDS_CONTEXT` with its reason and stays in the plan, never skipped silently or dropped to save time. Three things narrow a run, each by its own rule and each named in the hand-back: step 2 when no PR exists (entry B); a premise that is gone, which stops the run after step 4 until the answer resumes it (4b); and a verbatim scope reduction quoted from the user (SKILL.md §7, rules 1 and 5), which leaves the step it drops in the plan as `skipped` with the quote. How wide each step goes is the depth 4b states, and 5b decides what steps 6, 7a and 7 still have to cover; neither drops a step.

## Prerequisites

A reachable app; a Playwright project with installed browsers; `git` worktree support; a tracker or pasted criteria; a second environment without the fix (or the merge-base); `E2E_MUTATION_CSS`/`E2E_MUTATION_INIT` hooks in the page fixture for the mutation probe (a sanctioned wiring shape, [TB-X2](../references/test-baseline.md#tb-x2)), or source-level mutation when the app runs locally. Missing items are one `NEEDS_CONTEXT`; a run without a negative control is reported as unverified, never as regression cover.

Cost: one three-criteria ticket is roughly six full suite runs and twenty or more dispatches; budget for it. No step is scoped down to save cost: a step's breadth follows the depth of 4b ([phase-4b](../references/verify-change/phase-4b-premise-and-depth.md) §"The depth"), and a light run still walks every step. The loops are bounded: 8b ends at zero must-fix and at two fix cycles, a document is written once and reviewed once ([reporting](../references/verify-change/reporting.md) §"Write once, after the evidence is final"), and an author brief is one slice (SKILL.md §4).

## Steps

1. **Intake** ([intake-and-isolation](../references/verify-change/intake-and-isolation.md)): read the ticket and its parent; criteria verbatim; branch; PR; write the ticket brief `docs/evidence/<ticket>/brief.md`. You read a tracker only through what your own tools reach (`gh issue view`, `gh pr view`); for any other tracker the ticket and parent text arrive in the delegation's context, else one `NEEDS_CONTEXT` asks for them.
2. **PR review state**: unresolved `CHANGES_REQUESTED` is itself a finding.
3. **Worktree** the branch; never switch a shared checkout.
4. **Diff review** (inspector, read-only: `git diff`, the changed source, config): findings ranked by severity, each a sentinel candidate; where to look, not what to assert.
   - **4b Premise and depth** ([phase-4b](../references/verify-change/phase-4b-premise-and-depth.md)): from the diff review, decide whether the behaviour the criteria describe is still what the environment is meant to do (a later change may have superseded or reverted it) and how deep the run goes. Premise gone, confirmed by one live look: stop, and hand back `NEEDS_CONTEXT` with the one question that decides the ticket. Otherwise state `light` or `full` with the reason.
5. **Environment**: preview auth, bypass tokens; record them for redaction.
   - **5b Reuse first**: before anything is explored or written, list the tests that already exist for the ticket, its journey and its defects (`npx playwright test --list`, the ticket's spec, the `@known-defect` sentinels, an earlier run's bundle) and map them to the criteria. An existing test that answers a criterion is run, not re-explored and not rewritten; its result is the evidence. Steps 6, 7a and 7 then cover only what no existing test answers, and the brief of each names that remainder. A re-test after a fix, a browser or viewport pass and a regression check run existing tests only: no inspector, no reproducer, no new test, unless a run fails for a reason the existing tests cannot explain.
6. **Build understanding by interacting** ([phase-6-understanding](../references/verify-change/phase-6-understanding.md)): an inspector drives the flow (`companion-<key>` session), observes sequence and timing, derives cases, evaluates what is undesirable, and returns the observed behaviour that becomes the assertions, together with a runnable flow script per criterion and per suspicion (§6f). Every later expert replays those scripts instead of finding the flow again.
   - **7a Defect confirmation**, before step 7 ([phase-7a-defect-confirmation](../references/verify-change/phase-7a-defect-confirmation.md)): every suspected defect from steps 4 and 6, and every defect the run believes is "known" without a tracker issue or audit entry to point to, goes to its own fresh reproducer (`achilles-reproducer`, loading [`../../defect-confirmation/SKILL.md`](../../defect-confirmation/SKILL.md)). The reproducer gets the claim worded exactly, the evidence it rests on, the criteria, the source and the suspicion's flow script, but not the suite, the knowledge base or earlier reports. It judges the script, replays it and records a captioned MP4 for every `bug` (none for the other verdicts, none under the evidence-video opt-out). It decides `bug` / `real-in-source` / `spec-ambiguity` / `not-a-bug`, with a reproduction count, the root cause by `file:line` and steps written for a reader with no context. Its report ends with the standard defect evidence (`defect-repro` JSON), which the harness records as the defect's confirmation; filing a defect and signing off are refused without it. A doc-writer consolidates the verdicts into `docs/evidence/<ticket>/defect-audit.md`; `spec-ambiguity` verdicts go upward as `NEEDS_CONTEXT`.
7. **Durable tests + sentinels** ([phase-7-durable-tests](../references/verify-change/phase-7-durable-tests.md)): an author, starting from the flow scripts rather than from a walk of its own, writes one test per criterion, covering every case step 6 checked by hand so a re-verification round can run it instead of repeating the check, plus a `test.fail()` sentinel per defect whose 7a verdict is `bug` (sentinel form (a) of [TB-F6](../references/test-baseline.md#tb-f6): tied to a resolvable defect record, removed when fixed, tagged `@known-defect`), then runs the evidence capture of [`../../evidence-capture/SKILL.md`](../../evidence-capture/SKILL.md) against the branch to produce the ticket's bundle, its captioned `video.mp4` included whatever the verdict.
8. **Negative control** ([phase-8-negative-control](../references/verify-change/phase-8-negative-control.md)): you create the without-fix worktree when the control is the merge-base (`git merge-base`, `git worktree add`); the same author runs the new suite where the fix is absent. It must fail there; read the result per test: a test that passes on both sides either covers pre-existing behaviour (fine) or does not discriminate the feature (worthless as criterion cover).
   - **8b Adversarial review** ([phase-8b](../references/verify-change/phase-8b-adversarial-review.md)): first an author runs the mutation set (`.achilles/mutations.mjs`, `npx --no-install achilles-mutate --calibrate`, then the run; every source-level mutation reverted) and writes the mutation report. Then fresh reviewers (review skill, Mode 4) attack the tests in parallel, scoped to the diff and the criteria: six missions, with coverage and outcome sharing one reviewer and assertions and value another:
     `probe-mutation` (for each criterion, does any test catch the one-line change that breaks it: judges the mutation report's survivors and voids),
     `probe-coverage` (which criterion clauses and diff hunks have no assertion pointing at them),
     `probe-assertions` (per assertion: structural guarantee or one passing render observed; test-data conformance),
     `probe-value` (per test: keep, merge or delete, with evidence),
     `probe-outcome` (per criterion: user-visible outcome asserted, or a proxy standing in for it),
     `probe-visual` (every evidence screenshot reviewed as a designer would).
     You do not self-assess. `[must-fix]` findings go back to the author, then to a fresh reviewer for the missions that raised them; the loop ends at zero must-fix and is capped at two fix cycles ([phase-8b](../references/verify-change/phase-8b-adversarial-review.md) §"After the probes").
   - **Compliance review** ([`test-composition-standards.md`](../references/test-composition-standards.md) §7): when the 8b loop has closed, a fresh reviewer in compliance mode reviews every durable test, sentinel and support file phase 7 and the fix cycles wrote; `improvements-needed` goes back to the author, and a file that changed is reviewed again. The verdict is recorded in the resume file's `compliance[]` when the reviewer returns and repeated in the verify note's Readability line; no test is proposed for commit in 8d without it.
   - **8c Score** ([phase-8c-8e](../references/verify-change/phase-8c-8e-scoring-and-commit.md)): one more reviewer (`probe-rigour`) scores the testing itself 0–3 on six axes with the blocking floor; a 0 anywhere or a total ≤ 12 blocks sign-off.
   - **8d Commit or discard**: CX/revenue impact proposes; the user confirms through `NEEDS_CONTEXT`; discard into the bundle is the default.
   - **8e Verify note** ([`verification-record.md`](../references/verification-record.md)): a reviewer that neither wrote nor reviewed the tests (the `probe-rigour` reviewer, in the same dispatch as 8c) records stable = N greens in the reporter history + a can-fail proof per family in `docs/evidence/<ticket>/verify.md`.
9. **Report** ([reporting](../references/verify-change/reporting.md)): the compliance sweep over the tests that back the verdict, the brief tracker comment (what was tested, inline screenshots, negative-control result, verdict; drafted by a doc-writer, posted with `gh` for a GitHub issue or PR, otherwise carried in the hand-back for the main session to post), then one more reviewer (`probe-verdict`, Mode 4) attacks the claims in the report itself.

## Re-verification rounds

A run that resumes from its resume file to re-verify fixes (a new head commit for findings the run already reported) is a round, not a new run. The fix diff is the commit range from the head the run last verified to the new head.

The first run pays for the manual work once: step 7 turns every criterion and every case step 6 observed into a test, so the suite holds what the inspector checked by hand. A round runs that suite instead of repeating the checks. Behaviour that passed before is re-verified by its test going green, not by driving the app again. Scope each step to the fix diff:

| Step | On a round |
|---|---|
| 4, 7a | the fix diff and the findings it claims to fix; earlier findings outside it keep their verdicts |
| 6 | no manual pass over behaviour a test already covers; the inspector drives the app only for behaviour the fix diff adds or changes that no test covers yet, and step 7 turns what it finds into a test |
| 7 | reuse the run's tests; flip or remove the sentinel of each fixed finding, or update it when the user accepted the defect |
| 8 | the negative control is the head the run last verified, so the fixed sentinels must fail there |
| 8b | mutations for the fix diff's hunks only ([phase-8b](../references/verify-change/phase-8b-adversarial-review.md) §"The mutation run (an author brief, before the probes)"); probes re-run only where the fix diff or a must-fix changed what they judged |
| Stability | 3 consecutive greens for tests the round added or edited; one run of every other test, to catch regressions |

Before each dispatch that drives the app, check that the target responds. A target that stopped mid-round is `BLOCKED` with the time it went down; the round does not wait on it.

The table is the round's scope: a brief does not scope a round tighter than it, and a round still walks every step. Only a verbatim scope reduction quoted from the user narrows it further (SKILL.md §7, rule 1), and the hand-back says what it left out.

## The contract

Six deliverables per ticket: the ticket brief (`docs/evidence/<ticket>/brief.md`, written at intake); the diff review; the defect audit (`docs/evidence/<ticket>/defect-audit.md`, step 7a; a run with no suspected defects says so in one line); the evidence bundle named for this ticket, redacted; verified tests (one per criterion, one sentinel per defect), committed or discarded per 8d; the negative-control result. The sign-off receipt `.achilles/adversarial-verification/<ticket>.json` records the reviewers' verdicts (`negativeControl`, `mutations`, `review { reviewer, uiReviewed, coverageSufficient, scores }`; shape in [phase-8b](../references/verify-change/phase-8b-adversarial-review.md) §"After the probes"). The orchestrator records it from the reviewers' reports, or the harness adapter does so on its behalf; no expert writes it, and it is never written by hand without the probes having run. It lives in the session checkout's `.achilles/`, not in the ticket's worktree. A harness with a sign-off hook refuses a ticket transition to done or a published PR without it and the bundle ([`docs/harness/claude-code.md`](../../../docs/harness/claude-code.md)).

No QA verdict before the negative control has run and its result is stated; no verdict for a ticket without its own bundle, and no `DONE` on a bundle or a defect without its captioned MP4, ending on a closing card that states the run's verdict, unless the run opted out (SKILL.md §8 "Evidence video"; the sign-off hook refuses a bundle whose videos state none). An unevidenced run is labelled unevidenced. For entry B the sign-off boundary is opening the PR.

Reference files also in use: [style-interaction-verification](../references/verify-change/style-interaction-verification.md) (mock-DOM styling tests as a documented fallback), [traps-and-instruments](../references/verify-change/traps-and-instruments.md) ("show me" runs: headed, `slowMo` ≥ 1500 ms, serial, recorded; instrument controls; framework gaps).

## Hand-back

`DONE` with the verdict, the bundle path, the tests committed or discarded, the negative-control table (which tests failed without the fix), the 8c scores, and the tracker comment text when a tracker is wired. `DONE_WITH_CONCERNS` for defects found (each with its 7a verdict, sentinel, audit entry and evidence; the filing plan of [reporting](../references/verify-change/reporting.md) §9d, unfiled until the user says so). `NEEDS_CONTEXT` for a premise that is gone (4b), criteria confirmation (entry B), `spec-ambiguity` verdicts from 7a, the commit-or-discard ruling, and any environment you cannot reach.
