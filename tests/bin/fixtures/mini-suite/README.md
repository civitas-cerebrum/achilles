# Mini suite: a small project that replays the test-baseline checks

A one-page task list (`project/app/`), a page repository, a fixtures module and three spec files. `tasks-add.spec.ts`
is written to the test baseline; `tasks-complete.spec.ts` (raw locators, web-first assertions, a branch in the test
body) and `tasks-filter.spec.ts` (a fixed wait, a swallowed failure) are deliberately not. `changes/` holds three
edits a workflow could make: a compliant new scenario, a compliant rewrite of `tasks-complete.spec.ts`, and a new
spec with blocking findings.

Code files are stored with a `.txt` suffix and `gitignore` without its dot, so no tooling run over this repository
picks them up; the test drops the suffix when it builds the project.

## Replay without an AI in the loop

    node --test tests/bin/mini-suite.test.mjs

builds the project in a temporary git repository and checks: what the lint reports for each spec; that a commit of
the compliant new scenario and of the compliant rewrite would be let through by the commit gate's simulation; that a
commit of the blocking spec, or of an edit inside a legacy non-compliant test, would be refused with its findings;
that a legacy file nobody touched is not charged; and that a project whose lint cannot run is reported as not
checked. The refusals that depend on the command line (unreadable commits, commit objects made around
`git commit`, the lint's owner-only commands, test code with no compliance review on record) are data cases in
`claude-code/tests/baseline-gate.test.ts`.

## Run it by hand

    mkdir /tmp/mini && node tests/bin/mini-suite.build.mjs /tmp/mini   # writes the project and commits it
    cd /tmp/mini && npm install && npm install --no-save @civitas-cerebrum/achilles && npx playwright install chromium
    npx playwright test                                # 4 green against the app the config starts
    npx --no-install achilles-spec-lint                             # 17 blocking findings in the two legacy specs
    npx --no-install achilles-spec-lint --staged                    # after staging an edit: only the touched tests are charged

The live sessions recorded in the pull request that added this fixture (an orchestrator composing a scenario and
refactoring `tasks-complete.spec.ts`, the compliance review, the commit gate's refusals) ran on a copy of this
project.
