# Refactor-suite: the expert's guide

What each expert of the [refactor-suite workflow](../workflows/refactor-suite.md) does. The workflow plans the suite file by file, works it in stages (the shared layer, then at most five specs of one app area at a time, each stage its own pull request) and ends at zero blocking findings, or at the person's waiver. Your brief names one section; read that section, the plan and the files the brief lists, and nothing else of the suite. The rules a refactored test meets are [`test-baseline.md`](test-baseline.md); the shape it takes is [`spec-shape.md`](spec-shape.md); the calls it may make are [`api-reference.md`](api-reference.md). This file adds only what is particular to changing tests that already exist.

## The one rule

A refactor changes how a test is written, never what it verifies. Each test keeps its scenario, its actions and every outcome it checks, at the same strength or stronger. You do not add coverage, fix the application, retitle a test into another scenario, merge two tests, skip one or tag one. When the old test and the baseline cannot both be kept, you stop and say so; you do not choose for the person.

`npx --no-install compliance-refactor` holds you to this. Its record of a test is read from the code: actions (the Steps method name, the element, the value) and checks (what is compared, with which element, against which expected value, how strictly), with everything marked conditional that runs under a branch, after a conditional `return`, in a loop it cannot unroll, in a `try` with a `catch`, behind a `.catch(…)`, inside `Promise.allSettled` or `Promise.race`, in a call that is not awaited, or as a soft expectation or an optional step. Raw Playwright calls and Steps calls are reduced to the same words, so `expect(page.locator('[data-testid="total"]')).toHaveText('12.00')` and `steps.verifyText('total', 'CartPage', '12.00')` are the same check when the repository entry has that selector.

## Survey

You edit nothing under `tests/`. Write `survey.md` and the ledger where the brief says.

1. **How the suite runs.** The command (`npx playwright test`, a package script, the platform run form), its config, the environment it needs. Run `--list` first; a suite that cannot list is reported, not worked around.
2. **The baseline.** One full run with the suite's own settings and the JSON reporter. Run every red test twice more: red three times is known red, mixed is flaky. Give the counts and the ids; you diagnose nothing.
3. **What exists.** Flow modules and their exported verbs, fixtures of the fixtures module, pages of the page repository, each with the number of specs that use it. A page-object class layer is named as such.
4. **The lint.** `npx --no-install achilles-spec-lint --json`: blocking findings per file and per rule, the total, and the files with none.
5. **The ledger.** `npx --no-install compliance-refactor ledger --out <path>`. Report its summary line, and any spec it could not read.
6. **The areas.** The app area of each spec: the feature it exercises, or the folder it lives in where the suite is laid out by feature. Name a handful, not one per file.
7. **The order.** Specs with no blocking finding first (they are left), then the others by area, simplest first, a flaky file last in its area.

## Plan

You read the ledger, the survey and the support files that exist; you open no spec. Write `plan.json` (`schemas/refactor-plan.schema.json`) and run `npx --no-install compliance-refactor plan <plan> --ledger <ledger>` until it passes.

- **A verb** takes a step sequence (`S<n>`) that two or more tests share and that is a chore around their scenarios: reaching the start state, creating the thing the test is about. Name it for what the user does (`addTask`, `signIn`), give it `steps` first and data parameters after, and put it in a flow module named for the activity. List the tests that will call it; the check compares your list with the ledger.
- **Not a verb:** a sequence that ends in or contains the action a test is about (decline it, with that reason; the check lists every test whose last action a planned verb would hold, and you leave those tests out of its users or say why the step is a chore there); a single step; a sequence one test has; anything that would need a flag, a mode or a callback to serve its callers. A sequence that needs a branch, a bounded retry or a poll around one scenario may be a single-use verb only when you name what it holds and why.
- **A fixture** takes start state several tests need before their first step and its teardown. Prefer a verb when the tests read better seeing the chore.
- **A repository entry** takes a selector the ledger found written inline (`R<n>`), every one of them: a spec author may not add entries, so a selector the plan misses stops that spec. One that already resolves to an entry needs no plan line; one that is the same element as an existing entry under another selector is declined naming that entry, and the spec states it as a claim. Name new ones `Page.element`.
- **Near-duplicate pairs** (`D<n>`) are listed with `"decision": "report"` and a note on what differs. You never plan a merge or a deletion.
- **Every other repeat** is declined with a reason a reviewer can check against the ledger.
- **Specs:** `leave` for a file with no blocking finding, `refactor` for the rest, in the survey's order, each with the pieces it will use, its `area`, and its `findings` by rule exactly as `npx --no-install achilles-spec-lint --json <spec>` counts the blocking ones (`{ "TB-A1": 6, "TB-F5": 1 }`). Every spec with a finding is planned; none is left for later in silence.
- **Stages:** stage 0 is the shared layer. Then group the specs to refactor into stages of at most five (`stageSize`) of one app area, numbered 1, 2, … in the order they run, the `order` running through them; an area larger than five takes several stages, and a few leftovers of small areas may share one when you say so. Put the simplest specs first, so the first stage proves the shared layer on easy ground, and a flaky file last in its area. Each stage becomes one pull request: a reviewer should be able to read it in one sitting.
- **What you never write:** `carried`, `waiver`, `withdrawn`. The commands write them, the first when a spec is given up in its stage, the others only with the person's words.

Small beats clever: the plan for a suite of fifty specs is usually a handful of verbs. A module with more than seven verbs, a name ending in `Page`, and a verb that wraps one Steps call are refused.

## Shared layer

Build what the plan lists, where it says, and nothing else. No spec changes in this step.

- A verb is an exported function over `steps` that does its chore and checks its own effect where the next step would otherwise fail unclearly; it never holds a test's outcome check ([TB-R3](test-baseline.md#tb-r3), [TB-X1](test-baseline.md#tb-x1)). A branch or retry in a verb is bounded and ends in a hard check ([TB-X4](test-baseline.md#tb-x4)).
- A new repository entry follows the evidence sequence ([`selector-evidence.md`](selector-evidence.md)); an entry you could not verify live stays provisional and is named in your report.
- Run the lint on the files you wrote, the type check, and `npx --no-install compliance-refactor plan <plan> --ledger <ledger> --tree`. Stage the files; report the three results.

## One spec

Your brief names one spec, its pin, the plan and the shared layer. You edit that spec and write at most one other file, the claims file the brief names. A spec carried from an earlier stage comes with the findings it was given up with: read them first, and when the same obstacle stands (a check that is red once it is flat, a scenario you cannot tell), return it at once with the evidence instead of trying the same rewrite again.

1. **Read the pin** before the code: it lists each test's actions and checks as the comparison will read them, and each test's result on the live application. That list is what must survive.
2. **Rewrite each test** to the baseline, in place, and touch no other file (the proof refuses a tree in which anything but this spec differs from `HEAD`): the same title (add the id and the tags the baseline asks for; do not reword what the test claims), the scenario's steps inline in order, repository names, the planned verbs for the chores the plan gave them, the outcome checks in the test body.
3. **What to do with what the baseline bans:**

   | The old test has | The refactored test |
   |---|---|
   | a fixed wait | nothing, or a condition wait on what the wait stood in for |
   | a swallowed failure (`.catch(() => …)`, `try` with a `catch` that goes on) | the step, unconditional. If it then fails, that is a finding: return it, do not hide it again |
   | a branch on what the page shows | the one path the scenario describes. A conditional action you drop is listed for the reviewer; an unconditional one needs a claim |
   | a loop over a literal list | one line per item, or the list step the API has |
   | a loop or table that declares tests | one hand-written test per case, each claimed as a split of the generated one |
   | a page-object call | the Steps calls it made, inline, or the planned verb when the plan took that sequence |
   | a weaker check than the Steps API offers | the equal or stronger form; the comparison names it as strengthened |
   | a check the Steps API has no equal form for | a plain `expect` on a value a step returned, or the gap procedure ([`framework-gap.md`](framework-gap.md)); never a weaker check |

4. **Claims.** Write `claims/<slug>.json` only for what the code cannot show, each entry with a `reason` a reviewer can verify:

   ```json
   { "file": "tests/e2e/cart.spec.ts",
     "targets": [ { "from": "css=.total", "to": "CartPage.total", "reason": "…" } ],
     "tests":   [ { "from": "title:totals for each currency", "to": ["CRT-0007", "CRT-0008"], "reason": "…" } ],
     "actions": [ { "test": "CRT-0003", "dropped": "click css=.cookie-ok", "reason": "…" } ],
     "checks":  [ { "test": "CRT-0004", "before": "<check line>", "after": ["<check line>"], "reason": "…" } ],
     "order":   [ { "test": "CRT-0006", "past": "<action line>", "moved": ["<check or read line>"], "reason": "…" } ],
     "unseeded": [ { "test": "CRT-0005", "reason": "its only check is a visual comparison: no expected value to change" } ] }
   ```

   The lines are the ones `compare` prints. Each `checks` claim answers for one old check in a test; where the same old check appears twice, write one claim for each, and give `"line"` (the old check's line) to say which is which. A `checks` claim is accepted only where the old check could not be read (its value or target is an expression, or it compares with a pattern); it never excuses a check the comparison can read, the new check is on the same element and checks a value, and it is written with a literal or a constant so that it can be read and seeded. The new check may name its value under another name only where the two expressions are the same call with the same literals and the same expected value, and differ only in a whole argument that is a name or a property chain, never another property of the same object or two arguments swapped (`contractById(api, former.id)` for `contractById(api, on.former.id)`); the reason says why the two names hold one value. An `order` claim is for a split test only: it names a read (`past`: a navigation, a GET) that a part no longer performs first, and each check on a held value (`expect`) and each read that moved past it (`moved`). It covers that move only, and only where the writes before the moved line are the same ones in the same order, and none of them is written the same as a later one. A conditional write counts, and so does every call the record does not follow, unless it is a plain `get` or `head`. A check that reads the page is never covered. The record cannot tell a page value that such a call returned (`const s = await headline(page)`) from a value of the test: the reviewer refuses a claim that covers a check on one. A check the refactor inlined from a helper may name its subject as the test does (`answer.status` for the helper's `probe.status`), with the rest of the target the same text. `unseeded` is for a test whose checks have no expected value the proof can change; the reviewer decides it. An entry with a `line` names one presence check whose seeded absence passed too (a toast that closes itself, found by no text): each such check needs its own entry, `{ "test", "line", "reason" }` with the line the proof names, even when another check turned the test red, and such an entry excuses only that check, never the test: a test whose only check is such a check needs both that entry and one with no `line`. For a message the action brings up and that closes itself, finding it by its text (`{ strategy: 'text', text }`, `.byText(…)`, `.findByText(…)`) lets the seed change the text instead; if the action takes the element away, the check reads the page before the action and is rewritten, not claimed. Two old tests claimed onto one new test are refused.
5. **Your own check before you hand back:** `npx --no-install achilles-spec-lint <spec>` with no blocking finding; `npx --no-install compliance-refactor compare <spec> --base <base> --plan <plan> --claims <claims>` exits 0; the spec passes (`<run command> <spec>`). The orchestrator runs the full proof, seeded failures included; a comparison you could not get to pass is reported with its output, never argued away.
6. **When you cannot:** a needed shared piece the plan lacks, a test whose scenario you cannot tell from the code and the pin, a check that is red once its swallowed failure is gone. Return `NEEDS_CONTEXT` or `DONE_WITH_CONCERNS` with the evidence; leave the spec as far as it is correct, and say which tests are untouched.

## Reading the comparison

| Line | Meaning | What clears it |
|---|---|---|
| `check-dropped`, `check-softened`, `check-changed` | a check is gone, weaker, or expects something else | put the check back at its strength |
| `check-now-conditional`, `action-now-conditional`, `check-branch-moved` | something that always ran now runs under a branch, after a `return`, behind a swallowed rejection, or without an `await`, in the test or in a verb | make it unconditional and awaited in the test body |
| `check-reordered` | a check now runs before an action it used to follow | restore the order; in a split test, a read (a navigation, a GET) a part no longer performs before its checks is claimed (`order: [{ test, past, moved, reason }]`) |
| `check-moved` | a check the test body held is now only inside a helper, a verb, a hook or a fixture | put it back in the test body; a verb may check its own effect as well, never instead |
| `test-dropped`, `tests-merged`, `test-disabled`, `test-requalified`, `test-generated`, `split-without-check` | a test is gone, folded into another, skipped (by any route: a modifier, `testInfo`, a step, retries), tagged, generated, or split into a part that checks nothing | one hand-written, running test per old test, each with its own actions and checks |
| `action-dropped`, `call-dropped` | an unconditional action or helper call is gone | put it back, or claim it with the reason |
| `action-added`, `action-reordered` | the test navigates or reloads where it did not, performs an action once more, or performs its actions in another order: a check can then pass whatever the action under test did | take the action out or restore the order; a navigation the scenario does have is claimed (`actions: [{ test, added, reason }]`); in a split test, a read the action no longer follows is claimed (`order`), never a write |
| `unplanned-helper`, `single-use-helper`, `undeclared-branch` | the test reaches a helper or verb the plan does not have, one only it uses, or a planned verb that branches without saying so | inline it, or return for a re-plan |
| `claim-refused` | a claim names something not in the record, or tries to excuse what the code shows | remove the claim and fix the test |
| `to review` lines | a dropped conditional action, a conditional action that moved into a verb, an added test, a test whose title changed under the same id, an action the test did not perform before, a test that was generated, each used claim | the reviewer rules on each: an added test and a changed title are a `fail` unless the claims give a reason the reviewer accepts; an `order-claim` line is a `fail` where its check holds a page value a helper returned |
