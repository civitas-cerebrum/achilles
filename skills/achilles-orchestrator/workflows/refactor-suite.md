# Workflow: refactor-suite

Bring an existing suite to the test baseline ([`test-baseline.md`](../references/test-baseline.md)) without losing what its tests verify: flat tests, the Steps API only, shared logic in a small layer of verbs, fixtures and repository entries that is decided once for the suite. Two passes: the suite plan and the shared layer first, then one spec at a time, each with its own proof and its own commit. Entry conditions and deliverables: [SKILL.md](../SKILL.md) §2. The expert's side of every stage is [`refactor-suite.md`](../references/refactor-suite.md) under the references; the mechanical checks are one command, `npx achilles-refactor-check`, that needs no expert to run.

```text
0 preflight      you        git, clean tree, work branch, the lint runs, the framework version
1 survey         author     how the suite runs, the green baseline, what exists, the ledger
2 suite plan     author     plan.json from the ledger: verbs, fixtures, repository entries, order
                 you        achilles-refactor-check plan
                 reviewer   missed repeats, over-extraction
   stop          the person approves the plan (not in autonomous)
3 shared layer   author     the planned pieces, nothing using them yet
                 reviewer   compliance                                    →  commit, suite still green
4 per spec, in plan order:
   pin           you        achilles-refactor-check pin      (before any edit)
   refactor      author     this spec, against the plan and the baseline
   prove         you        achilles-refactor-check prove    (lint, record, live, seeded failures)
   review        reviewer   compliance, the record, the claims            →  commit, lower the baseline
5 close          you        full suite, audit, the ledger again
                 reviewer   the whole branch; what still repeats goes through 2 to 4 once more
                 you        report
```

Every expert is fresh, has one job and reads its own file plus the plan and the shared layer, never the rest of the suite. An author's brief names the skill `test-composer` (the standard a test is written to) and the one section of the guide that is its job; a reviewer's brief names `review` and the gate. Each brief carries the base commit, the run directory and the exact commands the expert runs. Not this workflow: new coverage (expand-coverage), a red or flaky test (repair-suite), one test to fix (author-scenario fix mode), scaffolding a project that has no fixtures module (onboard), and loosening a rule input or the baseline, which is the person's ([TB-G2](../references/test-baseline.md#tb-g2)).

## What a refactor may not do

These fail the run even when the lint is green, and stages 2, 4 and 5 each check them:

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
| Before each spec | none | stop, with the spec's card | none |
| A new shared piece is needed mid-run | re-plan, re-review, stop with the new entry | re-plan, re-review, stop with the new entry | re-plan, re-review, go on |
| A spec that fails three rounds | restored, reported at the end | restored, reported at the next stop | restored, reported at the end |
| Dirty tree, a suite that cannot run, a lint that cannot run | stop | stop | stop |

A stop is a `NEEDS_CONTEXT` hand-back with numbered questions and the state file saying what comes next ([SKILL.md](../SKILL.md) §6). No mode loosens a proof: the pin, the comparison, the live run, the seeded failures, the fresh reviewer and the audit are the same in all three.

## State

`<run>` is `.achilles/runs/<run-id>`. The workflow's files live in `<run>/refactor/`: `state.json` (the authoritative file; shape and lifecycle in [`state-files.md`](../references/state-files.md) §"Refactor-suite state"), `survey.md`, `ledger.json`, `plan.json` and `plan.md`, `pins/<slug>.json`, `claims/<slug>.json`, `proofs/<slug>.json`, `report.md`. `<slug>` is the spec's file name without its extension. `resume.json` names `state.json` as its `state-file`. Write the state after every landed step. On a resume read it first, then run `npx achilles-refactor-check audit <run>/refactor/state.json`: a file the state calls done that the audit cannot re-derive from its commit is not done, and the run stops `BLOCKED` on a state that contradicts the tree.

## Stage 0: preflight (you)

1. `git rev-parse --is-inside-work-tree`, then `git status --porcelain`. Uncommitted changes: `NEEDS_CONTEXT` ("The working tree has <n> uncommitted files. Commit or stash them and resume."). You never stash, commit or discard the person's work.
2. Record the branch and commit as `base`. Create and switch to `achilles/refactor-<run-id>`; every commit of the run lands there. You never commit on the person's branch, push or merge. `.achilles/` missing from `.gitignore`: add it and commit that alone (`chore: ignore achilles run state`).
3. Cascade ([`cascade.md`](../references/cascade.md)): level A or B (no framework, no fixtures module) is `NEEDS_CONTEXT` offering the onboard scaffold first. Record the installed framework version.
4. `npx achilles-spec-lint --json`. Exit 2 (it cannot run) is `BLOCKED` with its message. A version gap ([TB-A13](../references/test-baseline.md#tb-a13)) is `NEEDS_CONTEXT`: the upgrade comes first and is the person's. Record the blocking count and the number of files with findings as `baseline.before`, and whether `tests/compliance-baseline.json` exists. Without a recorded baseline the run goes on, the counts come from the lint, and the hand-back names `achilles-spec-lint --init-baseline` as the person's next step.
5. Record the mode, the scope (the whole suite, or the paths the task named) and the authorisation in `resume.json`; write `state.json`.

## Stage 1: survey

One author, on a brief that edits nothing under `tests/`. It writes `<run>/refactor/survey.md` and `ledger.json` (guide §"Survey"): the command that runs the suite and its environment; the result of one full run with the suite's own settings, red tests run twice more; the verbs, fixtures and repository pages that exist, with who uses them; the lint's blocking findings per file and rule; the ledger (`npx achilles-refactor-check ledger --out <run>/refactor/ledger.json`); the specs in dependency order.

| Baseline | Action |
|---|---|
| green | go on |
| some tests red on every run | go on; record them in `knownRed`, exclude them from "the suite is green", say so in the hand-back |
| a test red on some runs | go on; record it as flaky in the survey; its file is refactored last and its live result is judged over five runs. A suite run in which it fails is recorded with `green: false` and run again; a run is `green` only when every test outside `knownRed` passed in it |
| 30% of the tests or more red, or the suite cannot start | `BLOCKED`, naming [repair-suite](repair-suite.md) or the missing environment: nothing can be proven on a suite that does not run |
| a spec the ledger cannot read (it does not parse) | that file is `skipped` with the reason; the run goes on |

## Stage 2: suite plan (pass 1)

1. One author (guide §"Plan") writes `<run>/refactor/plan.json` (`schemas/refactor-plan.schema.json`) from the ledger and the survey. It reads no spec body: the ledger is the suite. One entry per shared piece (a verb used by two or more tests and named for the user action, a fixture for shared start state, a repository entry for a selector, with the tests that will use each) and one per spec (`refactor`, or `leave` for a file with no blocking finding), the near-duplicate pairs as `report`, and every repeat it leaves alone with the reason.
2. Run `npx achilles-refactor-check plan <run>/refactor/plan.json --ledger <run>/refactor/ledger.json --render <run>/refactor/plan.md` yourself. It refuses a repeat passed over in silence, a verb or fixture planned for one test (unless it holds a branch, a retry or a poll around the scenario and says why), a user the ledger does not confirm, a module with more than seven verbs, a page-object name or class, and any decision on near-duplicates other than reporting them. Findings go back to the planning author; you do not edit the plan's design.
3. A fresh reviewer in phase-gate mode ([`../../review/SKILL.md`](../../review/SKILL.md) §"Refactor-suite gates") reads the ledger, the plan and the check's output: every declined repeat's reason, every single-use verb the plan holds, each verb for a step the scenario itself lists or a parameter that switches behaviour, the order. `reject` sends the named entries back to the planning author and then to a new reviewer; the third `reject` is `escalate`.
4. **Plan checkpoint** (`standard`, `stepwise`). The hand-back holds, in this order: one line (specs, tests, shared pieces, specs to refactor); the shared-pieces table of `plan.md`, at most fifteen lines; the path of `plan.md`; the questions. Q1: "Approve the plan? Reply `all`, or the ids to drop." One question per near-duplicate pair is not asked: they are listed, and the person decides after the run. A piece the person drops is `dropped` in the state and the planning author re-plans the specs that named it. An edit that changes only a name or a home you apply to `plan.json` and check again; anything else goes to the planning author. In `autonomous` the reviewer's `approve` stands, recorded as a ruling.

## Stage 3: shared layer

One author (guide §"Shared layer") builds every planned piece and nothing else; no spec uses them yet. A new repository entry follows the evidence sequence ([`selector-evidence.md`](../references/selector-evidence.md)). Then, in order:

1. `npx achilles-refactor-check plan … --tree` passes: every planned piece exists at its home, and the homes hold nothing the plan does not have.
2. A fresh reviewer in compliance mode over the support files and the repository ([`test-composition-standards.md`](../references/test-composition-standards.md) §7), with the plan: each verb does its chore and checks its own effect, holds no outcome check, takes no flag. The brief names the return schema (`compliance-review.schema.json`) and its two status words, `greenlight` and `improvements-needed`.
3. The whole suite, run by you with the survey's command: every test that was green is green. Red where it was green goes back to the author with the failing ids.
4. Commit the layer alone: `refactor(suite): shared layer — <n> verbs, <m> fixtures, <k> repository entries`. Record the reviewer's verdict in the state's `sharedReview` (`verdict`, the object id, the report) and the suite run in `suiteRuns`: the audit refuses a committed layer with no passing review on record.

## Stage 4: one spec at a time (pass 2)

In the plan's order, serially, a fresh author per spec. In `stepwise` the stop before a spec shows its card: the path, its blocking findings by rule, the shared pieces it will use, its tests with their pinned results.

**a. Pin (you).** `npx achilles-refactor-check pin <spec> --out <run>/refactor/pins/<slug>.json --runner "<the survey's command>"` (add `--repeat 5` for a file the survey recorded as flaky, and prove it with the same). It refuses a file that differs from `HEAD`, so the record is of the spec before any edit: per test, the actions it performs, every outcome it checks, and its result on the live application (`green`, `known-red`, `sentinel`, `skipped`). Record the path in the state, status `pinned`. A pin without a live result (`--no-run`) is not a start either: the audit refuses a done file whose tests did not run before the edit. A test the survey recorded green that the pin shows `known-red` is not a start: pin again with `--repeat 5`; when it is red again, set the file `skipped` with that reason and go on (a test that starts red proves nothing by turning green, and why it is red is `repair-suite` work).

**b. Refactor (author).** The brief (guide §"One spec") gives the spec path, `plan.json`, the homes of the shared layer, the pin, the scenario source (the scenario document where the suite has one; otherwise the pinned test is the scenario), the base commit and the run command. The author edits this spec and nothing else. What the code cannot show (an old selector that is the same element as a repository entry, a retitled or split test, an action dropped on purpose) it states in `<run>/refactor/claims/<slug>.json` with the reason. A shared piece the plan lacks is a `NEEDS_CONTEXT` return: the planning author amends the plan, it is checked and reviewed as in stage 2, the person approves the new entry unless the run is autonomous, the layer author builds it, and this spec starts again from a new pin. A re-plan counts as one of the spec's three rounds. A check that only passed because its failure was swallowed, and is red once the test is flat, is returned as it is with the evidence; the file is `restored` and reported, never tagged or skipped.

**c. Prove (you).** `npx achilles-refactor-check prove <spec> --pin <pin> --plan <run>/refactor/plan.json --claims <claims> --out <run>/refactor/proofs/<slug>.json --runner "<command>"`. Five parts, each must hold:

- the lint: no blocking finding left in the file;
- nothing but this spec differs from `HEAD`: a shared piece or a repository entry the spec turned out to need is a change of the plan, never a side effect of one spec;
- the assertion record after the edit against the commit the pin names: every test still there, every check with a counterpart at least as strong and still in the test body, no check or action made conditional, no check moved before an action it used to follow, no unconditional action gone without a claim, no helper the plan does not have;
- the live run, three times: a test that was `green` is green, a `known-red` test keeps its result or turns green (named in the proof: the reviewer says which check failed and where it is now), a sentinel still fails, nothing ends skipped;
- a seeded wrong expectation per check whose expected value the command can read in the test body (a literal, or a constant it resolves): it changes the value in place, runs that one test, requires it red at that check, and restores the file. A check that stays green cannot fail and is a finding ([TB-R5](../references/test-baseline.md#tb-r5)). A green test none of whose checks turned it red is not proved: the author writes the expectation where it can be seeded, or states in the claims file (`unseeded`) why no failure can be induced, which the reviewer decides and the report names. Where the source of a locally runnable application is in reach, a mutation brief (`achilles-mutate`, an author's work) covers such a test instead.

Run it as written: `--no-seed`, `--seed-max` and a `--repeat` below 3 are recorded in the proof and fail the audit. The command edits the spec only to seed and restores it; when a run is cut off mid-seed the next `prove` of that spec restores it from the backup it kept, so after an interrupted call run `prove` again before anything else. You edit no spec. It runs the spec three times and once more per seeded check, so it is a long call: run it alone, in the foreground, with the minutes it needs. A failed proof goes back to the author with the command's output quoted. One exception: when the only failures are a live run that was red or a seeded run that failed elsewhere, and the content is unchanged, you may run `prove` again once (an application that was slow to answer; the command already repeats a seeded run that fails before its check). Record the re-run as a ruling. A second failure is a round. Every attempt is kept in `proofs/attempts.jsonl`, and the audit names a file whose committed content failed before it passed and refuses one that failed twice.

What the audit can re-derive and what it cannot: the commit, the pin, the comparison and the lint are recomputed from git; the live results, the seeded runs and the review verdict are read from the records you and the reviewer wrote. Say so in the report, in those words. A file entry's `seedingWaived` (a reason) stands in for a seeded run that could not be made, never for `--repeat` or `--seed-max`, and only with the reviewer's ruling on the same reason.

**d. Review (reviewer).** A fresh reviewer in compliance mode with the refactor additions ([`../../review/SKILL.md`](../../review/SKILL.md) §"Refactor-suite gates"): the lint and `achilles-refactor-check compare` run by itself, the test read beside `git show <base>:<path>` and the scenario, a ruling on every item the comparison lists for review and on every claim (a selector claim is checked on the live application), and the proof file's object id against the file. Record the verdict in `state.json` and in `resume.json` `compliance[]`.

**e. Commit and lower the baseline (you).** On `pass`: stage the spec by its literal path and commit it alone (`refactor(<area>): <spec name> to the test baseline`). Where a compliance baseline is recorded, run `npx achilles-spec-lint --update-baseline` (it only lowers counts), stage `tests/compliance-baseline.json` and commit it (`chore(test): lower compliance baseline after <spec name>`). Set the file `done` with the commit, the pin, the proof and the verdict.

**Rounds.** A failed proof or a `fail` verdict is one round: a new author dispatch for the same spec with the findings quoted, then prove and review again. After the third round put the spec back with `npx achilles-refactor-check restore <spec> --pin <its pin>` (the spec as pinned, every other file the rounds changed restored, every file they added moved to `<run>/refactor/restored/`: a file left behind would fail the proof of every later spec; the command works on the run's branch only and leaves alone what already differed from `HEAD` when the spec was pinned), set it `restored` with the open findings, and go on with the next spec. An author that hands the same content back (the proof's `objectId` is the one of the round before) still used a round. A commit refused by the harness's commit gate is a round too; you never edit the test or a rule input to pass it.

## Stage 5: close

1. Run the whole suite with the survey's command. Every test not in `knownRed` passes. Red where it was green: revert the commit of the red test's own file and, first, the baseline commit that followed it (`git revert --no-edit <baseline commit>`, then `<commit>`: new commits, so the recorded counts go back up with the file), set the file `restored`, run again; red in a file the run did not touch is `BLOCKED` with the evidence.
2. Set the state `complete` with the closing suite run recorded, then `npx achilles-refactor-check audit <run>/refactor/state.json` passes: every `done` file has its own commit, the pin of the content that commit replaced, a comparison that still holds when recomputed from the commit, a proof and a review verdict of the content committed; every other file is named with its reason and is unchanged; the run is on its own branch and the branch it started from has not moved; the last suite run is the closing one and green. An audit finding is fixed through the stage that owns it, never by editing the state.
3. `npx achilles-refactor-check plan … --tree --final`: a verb or fixture one test ends up using goes back into that test (one author dispatch, then prove and review for that spec).
3a. **What the refactor left unused.** Page objects, helpers and fixtures no spec imports any more are listed by one author on a read-only brief (the survey's inventory against the imports that remain). Deleting them is one author dispatch and one commit (`refactor(suite): remove support files no spec uses`), followed by the whole suite; record the paths in the state's `removed`. A support file a `restored` or `skipped` spec still uses stays.
4. `npx achilles-spec-lint --json` for `baseline.after`; with a recorded baseline also `npx achilles-spec-lint --ratchet --base <base commit>`.
5. Write the ledger again (`ledger --out <run>/refactor/ledger-close.json`) and dispatch a fresh reviewer in phase-gate mode over `<base>..HEAD` with both ledgers, the plan and the audit: what still repeats, copies of what was extracted, verbs that grew flags or outcome checks, every touched file's verdict.
6. **Second pass, once.** Repeats the closing ledger still holds that the plan did not decline, and review findings that name files, go through stages 2 to 4 once more as `pass: 2`, planned from that list only. There is no third pass: what remains goes in the report.
7. Write `<run>/refactor/report.md`: specs done, restored and skipped with the reason and the open findings; the baseline counts before and after; each shared piece with its users; tests whose oracle was strengthened; near-duplicate pairs for the person's decision; every claim a reviewer accepted; tests for which no failure could be induced.

## Hand-back

`DONE` when every spec in scope is `done` or `left` and the audit passes. `DONE_WITH_CONCERNS` with one entry per restored or skipped spec (the open findings and the ruling it needs), per near-duplicate pair, per test with no seeded failure, and per accepted claim. `BLOCKED` for a suite or a lint that cannot run. Every hand-back carries the compliance line of [`test-composition-standards.md`](../references/test-composition-standards.md) §7, the baseline counts before and after, and one sentence: the work is on `achilles/refactor-<run-id>`, nothing was merged or pushed, and the person's branch is as it was.
