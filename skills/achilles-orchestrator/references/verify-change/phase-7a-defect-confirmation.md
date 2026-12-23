# 7a. Defect confirmation: an independent reproducer per suspected defect

The diff review (step 4) and the live walk (step 6) produce **suspected** defects. Phase 7 turns a
*confirmed* defect into a `test.fail()` sentinel, and §9 reports it to the developer. This phase is
the step between those two: what turns a suspicion into a confirmation, and who decides.

**The agent that suspected a defect does not confirm it.** The inspector who saw it and the author
who would write its sentinel both have a stake in it being real. Each suspected defect goes to a
fresh `achilles-reproducer`, the expert whose only job is to decide whether it is a bug (it loads
[`../../../defect-confirmation/SKILL.md`](../../../defect-confirmation/SKILL.md)).

This exists because it was skipped and it cost something real. In the run this method comes from,
8 suspected defects went into the suite as `@known-defect` sentinels on the strength of the
inspector's own observation and the run's own knowledge base. When each was handed to an
independent reproducer:

- 5 were bugs;
- 1 was real in the source but never observed live;
- 1 was a spec ambiguity that needed a product decision;
- 1 was intended behaviour, coded and unit-tested on purpose.

Three of eight would have reached a developer as defects. One of the five that were bugs was also
described wrongly in the run's own notes; only reproducing it from scratch corrected the
description.

## When it runs

After step 6 has returned its observations and before phase 7 writes any sentinel. It also runs for
any defect the run "already knows": a defect is known when a tracker issue or an earlier
`defect-audit.md` entry records it, not when the run's own notes or knowledge base mention it. A
defect the run cannot point to either of those for is suspected, and is confirmed here like any other.

## Triage before dispatch

A reproducer decides whether behaviour is a defect; it is not needed to find out that nobody has said what the behaviour should be. Before dispatch, hold each suspicion against the criteria verbatim and the product's stated promises:

- **A criterion or a stated promise says what should happen, or the user loses data, money, access or work**: a suspected defect. It gets a reproducer.
- **Neither**: an observation about copy, layout taste or a behaviour no criterion covers. It goes to the product owner as a question in the report, worded with the evidence, and is listed in the audit as `not triaged as a defect`. It gets no sentinel, no defect id and no verdict; the orchestrator states an absence of a criterion, it does not rule on the behaviour.

When in doubt it is a suspected defect. Triage removes questions from the reproducers' queue; it never removes a defect.

## The brief: one reproducer per suspected defect

Dispatch one fresh reproducer per suspected defect (agent `achilles-reproducer`, skill
`defect-confirmation`), all in one message when the environment allows parallel sessions; a defect whose reproduction
changes account-wide state is dispatched alone, after the others have returned, and so is one whose baseline swaps the build on a device (the main build installed in place of the change build). Suspicions of low
severity on the same screen and in the same state (two at most: a reproduction fills about half of what a reproducer holds) may share one reproducer, which
returns one verdict and one `defect-repro` block per defect id; a defect that loses data, money,
access or work always has a reproducer of its own.

Each brief carries:

1. **The claim, worded exactly**: what was observed, under which conditions, and why it looks
   wrong. Before dispatch, check the wording against the evidence it came from (the screenshot,
   the network response, the source line) and quote that evidence in the brief. A brief that
   describes the wrong trigger sends the reproducer to test a case that always works, and its
   "not a bug" verdict is then about a different claim. This happened once: the claim said the
   defect appeared when the user typed a name; it appeared only when the user left the
   suggested name untouched.
2. **The acceptance criteria verbatim**, and the ticket text they come from.
3. **The environment**: URL, the account and role to use (by `.env` key name, never the value),
   the flags and add-ons that must be on, any fixture file to upload. It names the change under
   test as `Change under test: <PR or branch>`; the reproducer records the same name as
   `change-build.under-test`, and the adapter refuses a change build recorded as another one.
4. **Read access to the application source**, frontend and backend where both exist, and where
   that source lives (a checkout, a branch, a container image and its build date).
5. **What the reproducer must not read**: the suite, the run's knowledge base, the scenario files,
   earlier reports and other reproducers' reports. Independence is the point of the dispatch.
6. **The budget and cleanup rules**: the project's spend caps (for example, at most one call to a
   metered or rate-limited service per reproducer), which shared settings it may not change,
   and that everything it creates is deleted before it hands back. A reproduction that needs
   more budget than the brief grants returns `blocked` and says how much.
7. **The suspect script** the walk left for this suspicion (`tests/e2e/inspect/<ticket>/suspect-<n>.spec.ts`, phase 6 §6f) and the command that runs it. It shows how to trigger the claim; it does not decide it. A suspicion without a script is reproduced by hand.
8. **The main build** for the baseline ([`../baseline-reproduction.md`](../baseline-reproduction.md)): on the web the URL of the environment without the change and the commit it serves; on a device the main-branch debug build (its path or CI artifact, app id and build number), the change build to reinstall afterwards, and the grant for a main baseline on that device (any main-branch build, tip or merge-base, as many swaps as the baseline needs, and the reinstall), on a line of its own that names who granted it (the reproducer returns it as `install-grant`); the reproducer still proves the build is main and records its drift before using it, and for a defect seen on main names the criterion it maps to; for source, the main ref. When none can be had, the brief says so and why, and the reproducer returns `baseline not checked` with that reason.
9. **The product's client platforms** (web, android, ios, from the app context, the capabilities files or the user) and, for each other than the defect's, where its main build is: the staging URL built from main, or the platform's main debug build and device, with the budget that applies there ([`../baseline-reproduction.md`](../baseline-reproduction.md) §"Other platforms: where else it happens").
10. **What was tried before**: the walk's attempts on each build (how many, how many showed it, in which report), and the second account or data set the reproducer may use, by `.env` key name, or that there is none, or that nobody signs in on this flow. Say it every time: a brief that is silent is read as "none". Name every environment the reproducer may use as well; it uses no other, and never production.
11. **The defect id** `<TICKET>-D<n>`, which the sentinel, the audit and any filed ticket cite.
12. **The return schema** `schemas/subagent-returns/defect-repro.schema.json`.

## The verdicts

The reproducer decides for itself and returns exactly one verdict:

| Verdict | Meaning | What happens next |
|---|---|---|
| `bug` | Reproduced live, against the ACs or a stated product promise, also when the code diverges from them on purpose. | Sentinel in phase 7; filed per §9d. |
| `real-in-source` | The code path is wrong, but the reproducer could not trigger it live. | No sentinel. Reported as a code finding with its source lines; filed only if the user decides to. |
| `spec-ambiguity` | The written text supports two readings, both quoted in the verdict, or two written sources disagree. | No sentinel. A question for the product owner in the report. After an earlier `bug` the bug stays, with the question beside it. |
| `not-a-bug` | Intended, and no criterion or spec row says otherwise. | No sentinel. The run's notes are corrected. At most a copy or UX remark. |

A reproducer that could not test another cause (no second account, no second data set) returns `status: blocked` and no verdict. The defect is **unconfirmed**: listed with what it needs, not filed by an agent, no sentinel, no question to anyone, and the run goes on and ends in `DONE_WITH_CONCERNS` ([`../../../defect-confirmation/SKILL.md`](../../../defect-confirmation/SKILL.md) §"Is it the product?").

Every verdict carries:

- **The reproduction count**: how many times the reproducer tried and how many times it saw the
  defect (`4/4`, `1/3`). A non-deterministic defect says so, with what varied between runs.
- **The root cause with `file:line`**, in each layer it reached (frontend, backend), or the
  statement that the source was not available for that layer.
- **A severity with its reason**: one value of the severity rubric ([`finding-and-ledger-schema.md`](../finding-and-ledger-schema.md) §"Severity rubric (the single authority)"), reached by its ordered questions, and what is lost, by whom, and whether there is a way round.
- **Reproduction steps written for someone with no context**: one action per numbered step,
  starting from a state the reader can reach (log in as, open, upload). No shorthand: no `→`
  chains, no "as above", no "upload the fixture → Continue". Every button and menu by its visible
  label, every file by its path.
- **The reproduction evidence**: the captures behind the verdict (the script's runs, traces and
  screenshots), and for every `bug`, whatever its surface, the captioned reproduction MP4 (one
  caption per step, ending on a closing card that states ✗ DEFECT REPRODUCED, recorded in its manifest; [`../../../evidence-capture/references/evidence-video.md`](../../../evidence-capture/references/evidence-video.md)),
  or `video: skipped` with its reason under the opt-out, or `not-captured` with its reason (some attempts did not show it, its starting state is gone, or it shows private data: evidence-video.md §"When there is no full flow to film"). Other verdicts get no recording. A `bug`
  without evidence is not recorded as confirmed.
- **The baseline on the main build** for `bug` and `real-in-source`: what happened there, the counts, both build identities, the main build's commit and the proof it is on main, its drift from the merge-base, how each failure was confirmed to be this defect, and the defect's `origin` (`introduced`, `worsened`, `goal-not-met`, `pre-existing`, `undetermined` with its reason). The verdict stays the change build's; the origin decides where the defect is reported ([`../baseline-reproduction.md`](../baseline-reproduction.md) §"The record").
- **What it created and deleted.**

A verdict without a reproduction count, `bug` with no live reproduction, or `bug` or
`real-in-source` with no baseline, is an incomplete return, and is completed as below. A verdict is never re-run to change it.

### When a record is refused or incomplete

The harness says what a record lacks: it could not be recorded, it does not say where else the defect happens, or its
merge ref could not be checked. An expert that has handed back cannot be reached, so **a fresh reproducer completes it, once**.
What the first one saw stays on record, and the attempts of both are added up. Its brief carries the parts above, and:

1. **The same defect id**, and "complete the record of `<id>`", with a report path of its own, never the first one's.
2. **What is missing**, quoted from the note.
3. **What is taken over by path**: the captures, the video with its manifest and watch record (the brief gives the
   `steps` word for word, because the watch record names them), and the proof of both builds. The reproducer opens each
   file it cites, and replaces what does not hold. When the change build has moved on since, the video and the change
   build's proof are of another build: film again and prove it again.
4. **The attempts so far**, per build and account, with the first report's path. They are on record: the reproducer
   does not add them to its own numbers.

The brief gives the first one's facts, not its opinion, and the reproducer does not read the first report. **What it
costs:** at least one live attempt of its own on the change build, and as many on main as the counts ask for (one
against one; a device needs its build swapped again). Nothing is filmed again when the video holds. When the claim itself was
worded wrong, the brief words it right and takes nothing over.

**Once per defect.** When the second record lacks something too, stop: list the defect as `unconfirmed, needs <what is
missing>` and end in `DONE_WITH_CONCERNS`. Stop at once when all that is missing cannot come from a dispatch: a second
account the brief does not have, a device that cannot get its change build back. The harness counts, across runs, and
its note says which it is. A later run tries once more only when what was missing is there now, or when the user asks.

For a defect that shows now and then, the counts of both decide. It may not show for the fresh one. It then returns `blocked` with its counts; the defect stays
unconfirmed with both, and the run ends in `DONE_WITH_CONCERNS`.

## The standard defect evidence

The reproducer's report ends with one fenced `json` block in the `defect-repro` shape. A harness
that records returns keeps it as the defect's confirmation, written by the harness and not by any
expert, so the agent that wants the defect to be real cannot forge it. On Claude Code the record is
`.achilles/defect-confirmations/<ticket>/<defect-id>.json`
([`docs/harness/claude-code.md`](../../../../docs/harness/claude-code.md), hook 3). Two moments read it:

- **Filing a defect.** A bug or rework ticket an Achilles agent files must cite a `defect-id` whose
  recorded verdict is `bug`. Without one, the filing is refused, and the refusal says to dispatch
  the reproducer.
- **Sign-off.** Every `[SENTINEL <TICKET>-D<n>]` in the suite needs a recorded `bug` verdict for
  `<TICKET>-D<n>`, and a verdict comment that reports defects needs at least one recorded
  confirmation for the ticket. Without them the sign-off is refused the same way.

A user who decides to file a defect the reproducer did not call a `bug` files it from the main
session, which the harness never binds; the ticket records that decision.

## The audit: `docs/evidence/<ticket>/defect-audit.md`

A doc-writer consolidates the recorded confirmations (and the reproducers' reports they point to)
into one file per ticket:

1. A verdict table: id, ticket and AC, verdict, origin (`introduced`, `worsened`, `goal-not-met`, `pre-existing`, `undetermined: <reason>`), other platforms (one line each: reproduced n/m, not reproduced, not applicable, not checked), severity, one line.
2. One section per defect: the evidence, the root cause with `file:line`, the reproduction
   steps as the reproducer wrote them, and the baseline (main build, counts, origin).
3. The source versions read (commit or image build date), and the total budget spent.

The audit is what phase 7, §8c and §9 read. A sentinel cites its audit entry, R5 is scored from it,
and the report's defect list is drawn from it.

## What the orchestrator does with the verdicts

- List an unconfirmed defect in the report as `<id>: unconfirmed, needs <what>`, the ones that lose data, money or access first, and hand back `DONE_WITH_CONCERNS`. The ticket is not moved to done with it open; the user may close it, or have it filed, from the main session. Do not dispatch again for it unless what it needs is there. A defect whose record was refused is one of these, and what it needs is a complete record: dispatch a fresh reproducer for it, once (§"When a record is refused or incomplete").
- Move a ticket by the name of its target state, not by a transition's id: while a defect is unconfirmed, a call with only an id is refused, since it does not say where it leads.
- A withdrawn defect (`not-a-bug` after a `bug`) leaves a stale sentinel: remove it or keep the test as an ordinary one, and correct the known-defect notes, in the same pass.
- Correct the run's own notes, knowledge base and scenario files wherever they called a
  non-`bug` verdict a defect, in the same pass.
- Carry `spec-ambiguity` verdicts upward as `NEEDS_CONTEXT` questions for the product owner; do
  not choose a reading.
- Never upgrade a verdict. A reproducer's `real-in-source` stays `real-in-source` until a live
  reproduction exists, however convincing the code reading is.
