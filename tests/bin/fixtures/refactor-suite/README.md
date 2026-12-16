# Refactor suite: a small project that replays the refactor-suite checks

The mini suite's one-page task list (`../mini-suite/project`) with seven more legacy specs laid over it (`project/`),
so the suite has what a refactor has to find: the same setup at the start of eleven tests, the same inline selectors
in up to seven files, a near-duplicate pair of tests, a branch, a loop, two swallowed failures, two fixed waits, raw
locators and raw assertions, and one test with no id. Nine spec files, thirteen tests; `tasks-add.spec.ts` is the only
one written to the test baseline.

| Directory or file | What it holds |
|---|---|
| `project/` | the legacy specs and the scenario list, laid over the mini suite |
| `refactored/` | the reference refactor: the shared layer (`flows/tasks.ts`, one verb) and the eight specs rewritten |
| `repository-entries.json` | the two repository entries the reference refactor adds |
| `plan.json` | the suite plan the reference refactor follows (`schemas/refactor-plan.schema.json`): two app areas, `list` (stage 1, five specs) and `entry` (stage 2, three), each spec with its findings by rule as the lint counts them without a recorded baseline |
| `claims/` | the one claim the reference refactor needs: the old `h1` selector is the repository's `heading` |
| `bad/<name>/` | seven seeded bad refactors, each replacing one good spec: a dropped assertion, a softened check, a specific check turned into a presence check, two tests merged, a branch hidden in a single-use verb, a check moved before its action, a test marked `fixme` |
| `fake-runner.mjs` | a stand-in for the test runner in the replay: no browser, no application |

Code files are stored with a `.txt` suffix, as in the mini suite; the builder drops it.

## Replay without an AI in the loop

    node --test tests/bin/refactor-suite.test.mjs

builds the project in a temporary git repository and checks, with `compliance-refactor` and the lint: the 163
blocking findings in the eight legacy specs and none after the reference refactor; what the ledger finds repeated; that
the plan check passes the reference plan and refuses a single-use verb, an invented user, a page object, a module with
eight verbs, a repeat passed over in silence and unreported or merged near-duplicates; that the comparison accepts the
reference refactor of every spec and refuses each of the seven bad ones, none of which the lint alone would stop; that a
whole run (pin, prove, one commit per spec) is re-derived by the audit, and that a file marked done without its pin,
its proof, its review or its own commit is not; that a staged run (the baseline recorded, the shared layer and each
stage on its own stacked branch, a spec given up in stage 2, carried to a new stage 3, given up again and stopped for
the person's ruling, waived, then withdrawn, the baseline retired in stage 4) passes each stage boundary and the audit,
and that each shortcut on the way is refused; that a check that cannot fail is found by the seeded run; and that the
spec is always put back after seeding. The replay's runner is `fake-runner.mjs`: the live half of the proof (a real
browser against the application) is not replayed here.

## Run it by hand

    mkdir /tmp/tasks && node tests/bin/refactor-suite.build.mjs /tmp/tasks       # the legacy project, committed
    cd /tmp/tasks && npm install && npm install --no-save @civitas-cerebrum/achilles && npx playwright install chromium
    npx playwright test                                           # 13 green against the app the config starts
    npx --no-install achilles-spec-lint                                        # 163 blocking findings in eight specs
    npx --no-install compliance-refactor ledger                            # the repeats a plan has to take or decline
    npx --no-install compliance-refactor pin tests/e2e/tasks-delete.spec.ts --out /tmp/pin.json
    # … refactor the spec, then:
    npx --no-install compliance-refactor prove tests/e2e/tasks-delete.spec.ts --pin /tmp/pin.json --out /tmp/proof.json

`node tests/bin/refactor-suite.build.mjs <dir> --refactored` adds the reference refactor as a second commit.
