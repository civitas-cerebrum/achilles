# Workflow: refactor-suite

Bring an existing suite to the test baseline ([`test-baseline.md`](../references/test-baseline.md)) without losing what its tests verify: flat tests, the Steps API only, shared logic in a small layer of verbs, fixtures and repository entries that is decided once for the suite. The goal is zero: the run is complete when every spec in scope has no blocking finding or carries the person's waiver, and at zero the compliance baseline is retired, so every later finding fails. The work is planned file by file and done in stages: the shared layer first, then stages of at most five specs of one app area, each spec with its own proof and its own commit, each stage on its own branch with its own pull request. Entry conditions and deliverables: [SKILL.md](../SKILL.md) §2. The expert's side of every step is [`refactor-suite.md`](../references/refactor-suite.md) under the references; the mechanical checks are one command, `npx compliance-refactor`, that needs no expert to run.

```text
0 preflight      you        git, clean tree, the lint runs, the framework version
1 survey         author     how the suite runs, the green baseline, what exists, the ledger
2 suite plan     author     plan.json from the ledger: verbs, fixtures, repository entries; every spec with
                            a finding, its findings by rule, the pieces it uses, its stage
                 you        compliance-refactor plan
                 reviewer   missed repeats, over-extraction, the stages
   stop          the person approves the plan (not in autonomous)
3 stage 0        author     the shared layer, nothing using it yet
                 reviewer   compliance                                    →  commit, suite green, stage closed
4 stages 1…n, one at a time, each on its own branch:
   per spec:     you        compliance-refactor pin      (before any edit)
                 author     this spec, against the plan and the baseline
                 you        compliance-refactor prove    (lint, record, live, seeded failures)
                 reviewer   compliance, the record, the claims            →  commit, lower the baseline
   3 rounds failed          restore, carry to a later stage; failed there too: stop for the person's ruling
   boundary      you        suite green, compliance-refactor stage, report, pull request text
   stop          the person approves the boundary (not in autonomous)
5 close          you        full suite, audit, the ledger again
                 reviewer   the whole branch; what still repeats goes through 2 to 4 once more
   retire        you        at zero: achilles-spec-lint --retire-baseline, its own stage and pull request
                 you        report
```

Every expert is fresh, has one job and reads its own file plus the plan and the shared layer, never the rest of the suite. An author's brief names the skill `test-composer` (the standard a test is written to) and the one section of the guide that is its job; a reviewer's brief names `review` and the gate. Each brief carries the base commit, the run directory and the exact commands the expert runs. Not this workflow: new coverage (expand-coverage), a red or flaky test (repair-suite), one test to fix (author-scenario fix mode), scaffolding a project that has no fixtures module (onboard), and loosening a rule input or the baseline, which is the person's ([TB-G2](../references/test-baseline.md#tb-g2)).

## What a refactor may not do

These fail the run even when the lint is green, and steps 2, 4 and 5 each check them:

- A test that passes because a check was removed, softened, made conditional or moved before its action.
- A branch, loop or raw call moved into a helper or verb that one test uses, to hide it.
- Two tests merged into one, a test skipped, marked expected-to-fail or tagged `@known-defect` or `@flaky`.
- One module that collects every verb, or a page-object class layer under any name.
- The suite left red, or the person's branch or uncommitted work touched.

Additions are fine and are named. A compliant file is left as it is; it is not rewritten for style.

## Modes

One mode per run, from the task's wording, recorded in the state file. The person may change it at any stop.

| | `standard` (default) | `stepwise` ("ask me before each file") | `autonomous` ("unattended", "don't stop") |
|---|---|---|---|
| Plan checkpoint | stop | stop | none: the plan reviewer's approval stands |
| Stage boundary | stop, with the stage report | stop, with the stage report | none: the next stage starts |
| Before each spec | none | stop, with the spec's card | none |
| A new shared piece is needed mid-run | re-plan, re-review, stop with the new entry | re-plan, re-review, stop with the new entry | re-plan, re-review, go on |
| A spec that fails three rounds | restored, carried to a later stage | restored, carried to a later stage | restored, carried to a later stage |
| A carried spec that fails again | stop for a ruling | stop for a ruling | stop for a ruling |
| Dirty tree, a suite that cannot run, a lint that cannot run | stop | stop | stop |

A stop is a `NEEDS_CONTEXT` hand-back with numbered questions and the state file saying what comes next ([SKILL.md](../SKILL.md) §6). No mode loosens a proof: the pin, the comparison, the live run, the seeded failures, the fresh reviewer, the stage check and the audit are the same in all three, and no mode leaves a spec at its findings without the person's waiver.

## State

`<run>` is `.achilles/runs/<run-id>`. The workflow's files live in `<run>/refactor/`: `state.json` (the authoritative file; shape and lifecycle in [`state-files.md`](../references/state-files.md) §"Refactor-suite state"), `survey.md`, `ledger.json`, `plan.json` and `plan.md`, `pins/<slug>.json`, `claims/<slug>.json`, `proofs/<slug>.json`, `stages/<n>/report.md` and `stages/<n>/pr.md`, `report.md`. `<slug>` is the spec's file name without its extension. `resume.json` names `state.json` as its `state-file`. Write the state after every landed step. On a resume read it first, then run `npx compliance-refactor audit <run>/refactor/state.json`: a file the state calls done that the audit cannot re-derive from its commit is not done, and the run stops `BLOCKED` on a state that contradicts the tree. A resume continues in the stage in flight, on its branch.

## Step 0: preflight (you)

1. `git rev-parse --is-inside-work-tree`, then `git status --porcelain`. Uncommitted changes: `NEEDS_CONTEXT` ("The working tree has <n> uncommitted files. Commit or stash them and resume."). You never stash, commit or discard the person's work.
2. Record the branch and commit as `base`. Every stage has its own branch, `achilles/refactor-<run-id>-stage-<n>`, and every commit of the run lands on one of them; you never commit on the person's branch, push or merge. The run starts on `achilles/refactor-<run-id>-stage-0`. `.achilles/` missing from `.gitignore`: add it and commit that alone there (`chore: ignore achilles run state`).
3. Cascade ([`cascade.md`](../references/cascade.md)): level A or B (no framework, no fixtures module) is `NEEDS_CONTEXT` offering the onboard scaffold first. Record the installed framework version.
4. `npx achilles-spec-lint --json`. Exit 2 (it cannot run) is `BLOCKED` with its message. A version gap ([TB-A13](../references/test-baseline.md#tb-a13)) is `NEEDS_CONTEXT`: the upgrade comes first and is the person's. Record the blocking count and the number of files with findings as `baseline.before`, and whether `tests/compliance-baseline.json` exists. Without a recorded baseline the run goes on, the counts come from the lint, and the hand-back names `achilles-spec-lint --init-baseline` as the person's next step (the retirement at the end needs a recorded baseline). A project whose baseline is already retired (`tests/compliance-strict.json`) has no legacy finding to pay down: a run there refactors for the shared layer only, and says so.
5. Record the mode, the scope (the whole suite, or the paths the task named) and the authorisation in `resume.json`; write `state.json`.

## Step 1: survey

One author, on a brief that edits nothing under `tests/`. It writes `<run>/refactor/survey.md` and `ledger.json` (guide §"Survey"): the command that runs the suite and its environment; the result of one full run with the suite's own settings, red tests run twice more; the verbs, fixtures and repository pages that exist, with who uses them; the lint's blocking findings per file and rule; the ledger (`npx compliance-refactor ledger --out <run>/refactor/ledger.json`); the app areas (the features or folders the specs fall into); the specs in dependency order.

| Baseline | Action |
|---|---|
| green | go on |
| some tests red on every run | go on; record them in `knownRed`, exclude them from "the suite is green", say so in the hand-back |
| a test red on some runs | go on; record it as flaky in the survey; its file is refactored last in its area and its live result is judged over five runs. A suite run in which it fails is recorded with `green: false` and run again; a run is `green` only when every test outside `knownRed` passed in it |
| 30% of the tests or more red, or the suite cannot start | `BLOCKED`, naming [repair-suite](repair-suite.md) or the missing environment: nothing can be proven on a suite that does not run |
| a spec the ledger cannot read (it does not parse) | that file is `skipped` with the reason; it is a leftover the person rules on before the run can end |

## Step 2: suite plan (pass 1)

1. One author (guide §"Plan") writes `<run>/refactor/plan.json` (`schemas/refactor-plan.schema.json`) from the ledger and the survey. It reads no spec body: the ledger is the suite. One entry per shared piece (a verb used by two or more tests and named for the user action, a fixture for shared start state, a repository entry for a selector, with the tests that will use each), the near-duplicate pairs as `report`, every repeat it leaves alone with the reason, and one entry per spec: `leave` for a file with no blocking finding, else `refactor` with its findings by rule as the lint counts them, the shared pieces it will use, its app area and its stage. A stage holds at most five specs (`stageSize`) of one area, simplest first; stages are numbered 1, 2, … in the order they run; the shared layer is stage 0.
2. Run `npx compliance-refactor plan <run>/refactor/plan.json --ledger <run>/refactor/ledger.json --render <run>/refactor/plan.md` yourself. It refuses a repeat passed over in silence, a verb or fixture planned for one test (unless it holds a branch, a retry or a poll around the scenario and says why), a user the ledger does not confirm, a module with more than seven verbs, a page-object name or class, any decision on near-duplicates other than reporting them, a spec with a blocking finding that is left or has no stage, findings that are not the lint's, a stage of more than five, a gap in the stage numbers, an order that does not run through the stages, and a waiver that is not the person's. Findings go back to the planning author; you do not edit the plan's design.
3. A fresh reviewer in phase-gate mode ([`../../review/SKILL.md`](../../review/SKILL.md) §"Refactor-suite gates") reads the ledger, the plan and the check's output: every declined repeat's reason, every single-use verb the plan holds, each verb for a step the scenario itself lists or a parameter that switches behaviour, the stages (one area each, small first, a flaky file last in its area). `reject` sends the named entries back to the planning author and then to a new reviewer; the third `reject` is `escalate`.
4. **Plan checkpoint** (`standard`, `stepwise`). The hand-back holds, in this order: one line (specs, tests, blocking findings, shared pieces, stages); the stages table of `plan.md` (stage, area, specs, findings), at most fifteen lines; the path of `plan.md`; the questions. Q1: "Approve the plan? Reply `all`, or the ids to drop." One question per near-duplicate pair is not asked: they are listed, and the person decides after the run. A piece the person drops is `dropped` in the state and the planning author re-plans the specs that named it. An edit that changes only a name, a home or a stage you apply to `plan.json` and check again; anything else goes to the planning author. In `autonomous` the reviewer's `approve` stands, recorded as a ruling.
5. Write the stages into the state: stage 0 (`shared`), one entry per stage of the plan (`specs`, with its area and specs), all `pending`, each with its branch name. The retirement is added as the last stage when the run reaches zero.

## Step 3: stage 0, the shared layer

On `achilles/refactor-<run-id>-stage-0`. One author (guide §"Shared layer") builds every planned piece and nothing else; no spec uses them yet. A new repository entry follows the evidence sequence ([`selector-evidence.md`](../references/selector-evidence.md)). Then, in order:

1. `npx compliance-refactor plan … --tree` passes: every planned piece exists at its home, and the homes hold nothing the plan does not have.
2. A fresh reviewer in compliance mode over the support files and the repository ([`test-composition-standards.md`](../references/test-composition-standards.md) §7), with the plan: each verb does its chore and checks its own effect, holds no outcome check, takes no flag. The brief names the return schema (`compliance-review.schema.json`) and its two status words, `greenlight` and `improvements-needed`.
3. The whole suite, run by you with the survey's command: every test that was green is green. Red where it was green goes back to the author with the failing ids.
4. Commit the layer alone: `refactor(suite): shared layer — <n> verbs, <m> fixtures, <k> repository entries`. Record the reviewer's verdict in the state's `sharedReview` (`verdict`, the object id, the report) and the suite run in `suiteRuns` as `{ "after": "stage-0", … }`: the audit refuses a committed layer with no passing review on record.
5. Close the stage as every stage closes (§"Stage boundary").

## Step 4: stages 1 to n

One stage at a time, in the plan's order. A stage starts from the tip of the stage before: `git switch -c achilles/refactor-<run-id>-stage-<n> <tip of stage n-1>`, recorded as the stage's `branch` and `base`, status `in-progress`. Its specs run serially, in the plan's order, a fresh author per spec. In `stepwise` the stop before a spec shows its card: the path, its blocking findings by rule, the shared pieces it will use, its tests with their pinned results, and for a carried spec the findings of the stage it was given up in.

**a. Pin (you).** `npx compliance-refactor pin <spec> --out <run>/refactor/pins/<slug>.json --runner "<the survey's command>"` (add `--repeat 5` for a file the survey recorded as flaky, and prove it with the same). It refuses a file that differs from `HEAD`, so the record is of the spec before any edit: per test, the actions it performs, every outcome it checks, and its result on the live application (`green`, `known-red`, `sentinel`, `skipped`). Record the path in the state, status `pinned`. A pin without a live result (`--no-run`) is not a start either: the audit refuses a done file whose tests did not run before the edit. A test the survey recorded green that the pin shows `known-red` is not a start: pin again with `--repeat 5`; when it is red again, set the file `skipped` with that reason (a test that starts red proves nothing by turning green, and why it is red is `repair-suite` work); a skipped file is carried like a restored one.

**b. Refactor (author).** The brief (guide §"One spec") gives the spec path, `plan.json`, the homes of the shared layer, the pin, the scenario source (the scenario document where the suite has one; otherwise the pinned test is the scenario), the base commit, the run command, and for a carried spec the findings it was given up with. The author edits this spec and nothing else. What the code cannot show (an old selector that is the same element as a repository entry, a retitled or split test, an action dropped on purpose) it states in `<run>/refactor/claims/<slug>.json` with the reason. A shared piece the plan lacks is a `NEEDS_CONTEXT` return: the planning author amends the plan, it is checked and reviewed as in step 2, the person approves the new entry unless the run is autonomous, the layer author builds it on the stage's branch in a commit of its own, and this spec starts again from a new pin. A re-plan counts as one of the spec's three rounds. A check that only passed because its failure was swallowed, and is red once the test is flat, is returned as it is with the evidence; the file is `restored` and carried with that finding, never tagged or skipped.

**c. Prove (you).** `npx compliance-refactor prove <spec> --pin <pin> --plan <run>/refactor/plan.json --claims <claims> --out <run>/refactor/proofs/<slug>.json --runner "<command>"`. Five parts, each must hold:

- the lint: no blocking finding left in the file;
- nothing but this spec differs from `HEAD`: a shared piece or a repository entry the spec turned out to need is a change of the plan, never a side effect of one spec;
- the assertion record after the edit against the commit the pin names: every test still there, every check with a counterpart at least as strong and still in the test body, no check or action made conditional, no check moved before an action it used to follow, no unconditional action gone without a claim, no helper the plan does not have;
- the live run, three times: a test that was `green` is green, a `known-red` test keeps its result or turns green (named in the proof: the reviewer says which check failed and where it is now), a sentinel still fails, nothing ends skipped;
- a seeded wrong expectation per check whose expected value the command can read in the test body (a literal, or a constant it resolves): it changes the value in place, runs that one test, requires it red at that check, and restores the file. A check that stays green cannot fail and is a finding ([TB-R5](../references/test-baseline.md#tb-r5)). A green test none of whose checks turned it red is not proved: the author writes the expectation where it can be seeded, or states in the claims file (`unseeded`) why no failure can be induced, which the reviewer decides and the report names. Where the source of a locally runnable application is in reach, a mutation brief (`achilles-mutate`, an author's work) covers such a test instead.

Run it as written: `--no-seed`, `--seed-max` and a `--repeat` below 3 are recorded in the proof and fail the audit. The command edits the spec only to seed and restores it; when a run is cut off mid-seed the next `prove` of that spec restores it from the backup it kept, so after an interrupted call run `prove` again before anything else. You edit no spec. It runs the spec three times and once more per seeded check, so it is a long call: run it alone, in the foreground, with the minutes it needs. A failed proof goes back to the author with the command's output quoted. One exception: when the only failures are a live run that was red or a seeded run that failed elsewhere, and the content is unchanged, you may run `prove` again once (an application that was slow to answer; the command already repeats a seeded run that fails before its check). Record the re-run as a ruling. A second failure is a round. Every attempt is kept in `proofs/attempts.jsonl`, and the audit names a file whose committed content failed before it passed and refuses one that failed twice.

What the audit can re-derive and what it cannot: the commit, the pin, the comparison and the lint are recomputed from git; the live results, the seeded runs and the review verdict are read from the records you and the reviewer wrote. Say so in the report, in those words. A file entry's `seedingWaived` (a reason) stands in for a seeded run that could not be made, never for `--repeat` or `--seed-max`, and only with the reviewer's ruling on the same reason.

**d. Review (reviewer).** A fresh reviewer in compliance mode with the refactor additions ([`../../review/SKILL.md`](../../review/SKILL.md) §"Refactor-suite gates"): the lint and `compliance-refactor compare` run by itself, the test read beside `git show <base>:<path>` and the scenario, a ruling on every item the comparison lists for review and on every claim (a selector claim is checked on the live application), and the proof file's object id against the file. Record the verdict in `state.json` and in `resume.json` `compliance[]`.

**e. Commit and lower the baseline (you).** On `pass`: stage the spec by its literal path and commit it alone (`refactor(<area>): <spec name> to the test baseline`). Where a compliance baseline is recorded, run `npx achilles-spec-lint --update-baseline` (it only lowers counts), stage `tests/compliance-baseline.json` and commit it (`chore(test): lower compliance baseline after <spec name>`). Set the file `done` with the commit, the pin, the proof and the verdict.

**Rounds.** A failed proof or a `fail` verdict is one round: a new author dispatch for the same spec with the findings quoted, then prove and review again. After the third round put the spec back with `npx compliance-refactor restore <spec> --pin <its pin>` (the spec as pinned, every other file the rounds changed restored, every file they added moved to `<run>/refactor/restored/`: a file left behind would fail the proof of every later spec; the command works on the run's branches only and leaves alone what already differed from `HEAD` when the spec was pinned), set it `restored` with the open findings, and go on with the next spec. An author that hands the same content back (the proof's `objectId` is the one of the round before) still used a round. A commit refused by the harness's commit gate is a round too; you never edit the test or a rule input to pass it.

**f. Carry, or stop for a ruling (you).** A spec `restored` or `skipped` in its stage goes on: `npx compliance-refactor carry <spec> --plan <run>/refactor/plan.json --state <run>/refactor/state.json`. It moves the spec to the first later stage of its area that has room and has not started, or to a new last stage, with the findings it was given up with written into the plan, and sets the file `pending` there with its rounds at zero (the stage it was given up in is kept in `attempts`). The second time a spec is given up the command refuses (exit 1): finish the stage's other specs, then stop with `NEEDS_CONTEXT` (status `needs-ruling`), whatever the mode; the stage closes once the ruling is recorded. The hand-back names the spec, the two stages, the open findings and the evidence, and asks for one ruling:

1. a waiver: the spec keeps its findings, and the run may end without it at zero. Record it with `npx compliance-refactor waive <spec> --plan <plan> --by "<the person's name>" --reason "<why>" --ruling "<their reply, quoted>"`;
2. the spec out of the suite: `npx compliance-refactor withdraw <spec> --plan <plan> --by "<name>" --ruling "<their reply>"`, then `git rm <spec>` and a commit of its own (`test: withdraw <spec name> on the person's ruling`) on the current stage's branch; the file is `withdrawn` with that commit;
3. the context for one more stage (a framework gap now filed, a scenario the person states, an application defect now fixed): `carry … --by "<name>" --ruling "<their reply>"` moves it to the next stage once more.

Only the person grants a ruling. You never write one on your own, never word it for them, and never take silence for one; a ruling in an earlier reply that names the spec counts, quoted from that reply. The commands refuse a role or an agent's name in `--by`; that check is a list of names, not proof of a person, so the ruling is quoted from the person's own reply.

## Stage boundary

A stage closes when each of its specs is `done`, carried to a later stage, or settled by the person (a waiver or a withdrawal). Then, in order:

1. Run the whole suite with the survey's command at the stage's last commit and record it as `{ "after": "stage-<n>", "head": "<that commit>", … }`; a commit added to the stage later (a withdrawal) needs the run again. Every test not in `knownRed` passes. Red where it was green: revert the commit of the red test's own file and, first, the baseline commit that followed it (`git revert --no-edit <baseline commit>`, then `<commit>`: new commits, so the recorded counts go back up with the file), set the file `restored` and carry it, run again; red in a file the stage did not touch is `BLOCKED` with the evidence.
2. Write `<run>/refactor/stages/<n>/report.md`: the specs done, carried (with their findings) and settled, the blocking count before and after the stage, the suite run, the claims a reviewer accepted.
3. Write `<run>/refactor/stages/<n>/pr.md`, the pull request the person opens: a title (`refactor(<area>): stage <n> of the suite to the test baseline`), the base branch (the person's branch for stage 0, else the branch of the stage before, until that one is merged) and the head branch, what changed (the specs and their findings by rule, before and after), how each was proved, what was carried and why. The text follows [`outbound-text.md`](../references/outbound-text.md): no tool attribution.
4. `npx compliance-refactor stage <run>/refactor/state.json <n>` passes: the stage's specs settled, its commits on its own branch on top of the stage before, nothing else changed there, the baseline lowered for every spec done, the suite run green, the report and the pull request text written. Record the stage `closed` with its `head` commit.
5. **Stage checkpoint** (`standard`, `stepwise`): stop with the stage report's first lines, the branch, the path of `pr.md`, and Q1: "Go on with stage <n+1>?". Record the person's reply in the stage's `approved`. In `autonomous` the next stage starts. You never push, open the pull request or merge: the hand-back gives the person the two commands (`git push -u origin <branch>`, `gh pr create --base <base> --head <branch> --title "<title>" --body-file <pr.md>`). A stage the person merged stays merged; the next stage keeps stacking on the run's branches.

## Step 5: close

1. Set the state `close`. The last stage's boundary holds, then `npx compliance-refactor audit <run>/refactor/state.json` passes: every `done` file has its own commit, the pin of the content that commit replaced, a comparison that still holds when recomputed from the commit, a proof and a review verdict of the content committed; every other file is named with its reason and is unchanged; every closed stage still holds at its boundary; the run is on its own branches and the branch it started from was not rewritten; the last suite run is green. An audit finding is fixed through the step that owns it, never by editing the state.
2. `npx compliance-refactor plan … --tree --final`: a verb or fixture one test ends up using goes back into that test (one author dispatch, then prove and review for that spec, on the last stage's branch).
3. **What the refactor left unused.** Page objects, helpers and fixtures no spec imports any more are listed by one author on a read-only brief (the survey's inventory against the imports that remain). Deleting them is one author dispatch and one commit (`refactor(suite): remove support files no spec uses`) on the last stage's branch, followed by the whole suite; record the paths in the state's `removed`. A support file a waived spec still uses stays.
4. Write the ledger again (`ledger --out <run>/refactor/ledger-close.json`) and dispatch a fresh reviewer in phase-gate mode over `<base>..HEAD` with both ledgers, the plan and the audit: what still repeats, copies of what was extracted, verbs that grew flags or outcome checks, every touched file's verdict.
5. **Second pass, once.** Repeats the closing ledger still holds that the plan did not decline, and review findings that name files, go through steps 2 to 4 once more as `pass: 2`, planned from that list only, as one more stage. There is no third pass: what remains goes in the report.
6. **Retire the baseline at zero.** `npx achilles-spec-lint --json` for `baseline.after`. When it is zero and a baseline is recorded, the retirement is its own stage (`kind: retire`) on its own branch: `npx achilles-spec-lint --retire-baseline` (it refuses while any blocking finding is left) removes `tests/compliance-baseline.json` and writes `tests/compliance-strict.json`; stage both by their literal paths and commit them alone (`chore(test): retire compliance baseline at zero`), record the commit in the state's `baseline.retired`, run the suite, write the stage's report and pull request text, and close it with `compliance-refactor stage`. From that commit on the pre-commit check and CI fail on any blocking finding, touched or not ([`test-baseline.md`](../references/test-baseline.md#baseline-and-ratchet)); CI names the pull request "protected input changed: needs the owner's review", and merging it is the person's. This is the one change of a rule input you make: it only tightens, and the command refuses it above zero. A waived spec keeps its count, so the baseline stays until the person settles it; say so. Without a recorded baseline there is nothing to retire: the hand-back names `--init-baseline` and then `--retire-baseline` as the person's two commands.
7. Set the state `complete` and run the audit once more: it also refuses a spec left at its findings without the person's waiver, and a recorded baseline not retired when nothing is waived. Write `<run>/refactor/report.md`: the stages with their branches and pull request texts; specs done, carried, waived (with who and why) and withdrawn; the baseline counts before and after, and whether it was retired; each shared piece with its users; tests whose oracle was strengthened; near-duplicate pairs for the person's decision; every claim a reviewer accepted; tests for which no failure could be induced.

## Hand-back

`DONE` when every spec in scope is `done` or `left`, the baseline is retired (or none was recorded) and the audit passes. `DONE_WITH_CONCERNS` when every spec is `done`, `left`, waived or withdrawn by the person, with one entry per waiver (the person, the reason, the findings it keeps), per near-duplicate pair, per test with no seeded failure, and per accepted claim. `NEEDS_CONTEXT` at a plan or stage checkpoint, and for a spec given up in two stages (the ruling it needs). `BLOCKED` for a suite or a lint that cannot run. A run never ends `DONE` or `DONE_WITH_CONCERNS` with a spec at its findings that the person did not waive. Every hand-back carries the compliance line of [`test-composition-standards.md`](../references/test-composition-standards.md) §7, the baseline counts before and after, the stages with their branches and pull request texts, and one sentence: the work is on the `achilles/refactor-<run-id>-stage-<n>` branches, nothing was merged or pushed, and the person's branch is as it was.
