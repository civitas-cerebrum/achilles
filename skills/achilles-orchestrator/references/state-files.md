# State files

Every workflow resumes from a file, never from the conversation. The orchestrator reads the relevant file as its first act, writes it after every landed deliverable, and refuses a file that contradicts the tree.

| File | Owner workflow | Committed? |
|---|---|---|
| `.achilles/runs/<run-id>/resume.json` | every run | no |
| `tests/e2e/docs/coverage-expansion-state.json` | expand-coverage | no |
| `tests/e2e/docs/.phase4-cycle-state.json` | map-journeys | no |
| `tests/e2e/docs/.discovery-draft.json` | author-scenario (onboard Phase 3) → map-journeys | yes |
| `tests/e2e/docs/onboarding-status.json` | onboard | no |
| `tests/perf/docs/perf-onboarding-status.json` | performance pipeline | no |
| `tests/platform/docs/platform-onboarding-status.json` | platform pipeline | no |
| `tests/e2e/docs/flake-quarantine.md` | repair-suite (authors add, the workflow releases) | yes |
| `.achilles/self-repair/<run-id>/` | repair-suite | no |
| `.achilles/runs/<run-id>/refactor/` (`state.json`, the ledger, the plan, pins, claims, proofs, the report) | refactor-suite | no |
| `tests/e2e/docs/.subagent-returns/*.md` | spill files, every workflow | no |
| `.achilles/runs/<run-id>/briefs/<slug>.md` | briefs, every workflow | no |
| `.achilles/runs/<run-id>/reports/<slug>.md` | expert reports, every workflow | no |
| `.achilles/adversarial-verification/<ticket>.json` | verify-change sign-off receipt | no |

## Run resume file

```json
{
  "run-id": "<slug>-<yyyymmdd-hhmmss>",
  "workflow": "expand-coverage",
  "cascade": "None",
  "step": "pass-3",
  "evidence-video": "on",
  "state-file": "tests/e2e/docs/coverage-expansion-state.json",
  "plan": [ { "stage": "Inspect", "status": "completed" }, { "stage": "Author", "status": "in-progress" }, { "stage": "Review", "status": "pending" } ],
  "questions": [ { "n": 1, "question": "…", "answer": null } ],
  "rulings": [ "Ruling: … — … — cost if wrong: …" ],
  "compliance": [ { "unit": "<scenario, journey or round>", "files": [ { "path": "tests/e2e/checkout.spec.ts", "objectId": "<git object id>", "verdict": "pass" } ], "report": ".achilles/runs/<run-id>/reports/<slug>.md", "cycle": 1, "exempt": [] } ],
  "commits": [ "<sha> <subject>" ],
  "updatedAt": "<ISO-8601>"
}
```

`evidence-video` is `on` (the default) or `off: <reason>`, from preflight ([`../SKILL.md`](../SKILL.md) §3; [`../../evidence-capture/references/evidence-video.md`](../../evidence-capture/references/evidence-video.md) §"Always on, and the opt-out"). `compliance` holds one entry per compliance review of test code the run touched ([`test-composition-standards.md`](test-composition-standards.md) §7), written from the reviewer's return; a touched test file with no `pass` entry for its current content is not committed. `questions` holds every open `NEEDS_CONTEXT` question; the main session's re-dispatch fills `answer`. A run whose resume file is missing restarts preflight and says so in its hand-back. `plan` lists the workflow's stages in order with a status each (`pending`, `in-progress`, `completed`, `skipped`, `blocked`, `failed`); a run whose workflow writes a pipeline ledger (`onboarding-status.json`, `perf-onboarding-status.json`, `platform-onboarding-status.json`) leaves it out, since the ledger's phases are its stages. The run directory `.achilles/runs/<run-id>/` holds this file, `briefs/` and `reports/`, and `progress.json`, which the adapter writes from the ledger or the plan, the experts at work and the ones that handed back; no agent writes it. There is no other run-state file.

## Coverage-expansion state

`tests/e2e/docs/coverage-expansion-state.json`. Read first; if absent or `status == "complete"`, start pass 1; if `currentPass` is set, resume that pass's roster, skipping journeys already recorded for it.

```json
{
  "status": "in-progress",
  "runMode": "standard",
  "currentPass": 3,
  "journeyRoster": ["j-…"],
  "completedJourneys": ["j-…"],
  "inFlightJourneys": ["j-…"],
  "dispatches": [
    { "journey": "j-<slug>", "stage_a_cycles": 2, "stage_b_cycles": 2,
      "review_status": "greenlight", "final_must_fix": [],
      "compliance_status": "pass", "compliance_report": ".achilles/runs/<run-id>/reports/<slug>.md",
      "result": "new-tests-landed", "authorizer": null, "batch_id": null }
  ],
  "adversarialTotals": { "probes": 0, "boundaries": 0, "suspected": { "critical": 0, "high": 0, "medium": 0, "low": 0 }, "regressions": 0 },
  "adversarialSkippedJourneys": [
    { "journey": "j-logout", "rationale": "<specific>", "criteria": ["priority-p3", "page-subset-covered", "zero-prior-findings", "low-surface-shape"] }
  ],
  "passes": {
    "pass-1": { "kind": "compositional", "dispatches": [ ... ] },
    "pass-2": { "kind": "compositional", "dispatches": [ ... ] }
  },
  "deferredJourneys": [ { "journey": "j-…", "reason": "blocked-on-app-bug:<id>", "authorizer": null } ],
  "updatedAt": "<ISO-8601>"
}
```

- `passes`: one record per pass that has run, keyed `"pass-<N>"` (the bare `"<N>"` is accepted). Each is a non-empty object with `kind` (`compositional` | `adversarial`) and the pass's journey entries as `dispatches[]`, or `dispatched-journeys[]` / `returned-journeys[]`, or both. Phase 5 is complete when pass 1 exists (passes 1-5 and the cross-pass `cleanup` in standard and depth mode) and pass 1's journeys plus `deferredJourneys[]` (top level or in the pass-1 record) cover the journey map's roster.

- `runMode` ∈ `standard | depth`; omitted for breadth. Written on the first write of the run from the mode the brief named.
- Per dispatch: `stage_a_cycles`, `stage_b_cycles` (1..7), `review_status` ∈ `greenlight | blocked-cycle-stalled | blocked-cycle-exhausted | blocked-dispatch-failure`, `final_must_fix` (finding ids, carried to the next pass's author brief), `compliance_status` ∈ `pass | fail | exempt` with `compliance_report` on every dispatch that wrote or edited test code ([`test-composition-standards.md`](test-composition-standards.md) §7), `result` ∈ `new-tests-landed | covered-exhaustively | blocked | skipped`, `authorizer` non-null only for `skipped`, `batch_id` shared by the members of one grouped dispatch (null once a journey breaks out at cycle 2).
- Gated-skip entry (passes 2 and 3 only): `{ "journey", "gated_skip": true, "result": "covered-exhaustively", "review_status": "greenlight", "triggers_checked": { "map_delta": false, "sibling_ledger_update": false, "must_fix_carry_over": false } }`. All three booleans must be false; any `true` means the journey should have been dispatched.
- `deferredJourneys[]`: `reason` starts with `blocked-on-app-bug:<id>`, `test-data-prerequisite:<thing>` or `user-authorised:<quote>`, or the entry carries a non-empty `authorizer` quote. `budget-cap`, `session-length`, `auto-mode`, `inferred-pref` are invalid without one.
- `adversarialSkippedJourneys[]` entries land only at a user-authorised commit before pass 4 and need all four criteria strings.
- The roster is frozen at the start of a pass; journeys discovered mid-pass join the next pass's roster at the reconciliation commit.
- Lifecycle: rewritten after every per-pass commit; recorded complete (all five passes + cleanup) at the cross-pass cleanup commit; deleted only after the phase-5 review approves, as the final act.
- Corrupt: a dispatched journey without `stage_a_cycles`/`stage_b_cycles`/`review_status`; a journey not in the map; `completedJourneys` larger than `journeyRoster`; a pass marked complete whose commit is absent from history. Stop with `BLOCKED`; never self-repair.

## Journey-mapping cycle state

`tests/e2e/docs/.phase4-cycle-state.json`.

```json
{
  "phase4-cycle-state-version": 1,
  "started-at": "<ISO-8601>",
  "cycleStrictness": "standard",
  "draft-path": "tests/e2e/docs/.discovery-draft.json",
  "cycles": {
    "1": { "kind": "discovery", "dispatched-sections": ["catalog", "auth"], "returned-sections": ["catalog", "auth"],
           "new-sections-discovered": ["cart"], "duplicates-merged": [], "completed-at": "<ISO-8601>" },
    "2": { "kind": "edge-probe", "…": "…" }
  },
  "convergence-status": "converged",
  "author-dispatched": false,
  "author-attempts": 0,
  "unvalidated-sections-flagged": []
}
```

Cycles are contiguous `1..N`, at most 5, at least one `discovery` and exactly one `edge-probe`. `author-attempts` caps at 3. Deleted after the journey-map review approves. The concurrency log `tests/e2e/docs/.phase4-concurrency-log.jsonl` is transient and discarded with it.

## Discovery draft

`tests/e2e/docs/.discovery-draft.json`, written by the author at the end of a happy-path scenario (onboard Phase 3) and consumed by map-journeys cycle 1. First key `"discovery-draft-version": 1`; then `generated-at`, `app-url`, `visited-routes[]` (`url`, `role-as`, `kind-guess`, `interactive-elements[]`, `links-out[]`), `unvisited-but-linked[]` (`url`, `seen-from`, `section-guess`), `sections-inferred[]` (`id`, `routes-visited[]`, `routes-suggested[]`, `role-required`, `seed-data-needed`), `handover-to-phase4` (`cycle-1-targets[]`, `credentials-discovered { signup-open, signup-endpoint, demo-credentials, admin-path }`). An author that cannot infer at least one section returns `blocked: discovery-draft-empty` rather than writing an empty draft. Section ids come from the vocabulary in [`../../journey-mapping/SKILL.md`](../../journey-mapping/SKILL.md) §"Section vocabulary".

## Pipeline ledgers

A phase that wrote or edited test code carries `"compliance": { "status": "pass" | "fail" | "exempt", "report": "<path>", "files": <n> }` on its row ([`test-composition-standards.md`](test-composition-standards.md) §7), written by the orchestrator from the compliance reviewer's return and separate from the phase gate's verdict fields.

`tests/e2e/docs/onboarding-status.json` and `tests/perf/docs/perf-onboarding-status.json` follow `schemas/onboarding-status.schema.json` and `schemas/perf-onboarding-status.schema.json`. One row per phase with `status` (`pending → in-progress → completed`, or `skipped` with an `approvedDeviations[]` entry whose `authorizer` is a verbatim quote), `reviewerVerdict` (`pending | approved | rejected | escalated-to-user`), `reviewerCycles` (0..3), `handoverEnvelope` (the closing expert's envelope, required for `approved`), and `runMode` with its `modeAuthorizer`. The pipeline `status` says `complete`; a phase says `completed`. The third rejection is `escalated-to-user` and the pipeline `status` becomes `blocked`.

`tests/platform/docs/platform-onboarding-status.json` follows `schemas/platform-onboarding-status.schema.json` with the same row semantics as the perf ledger, `runMode` (and its `modeAuthorizer`) required as there. Its seven phases carry a numeric `id` 1-7 and a fixed Title-Case `name` (`Preflight`, `Scaffold`, `Inspect`, `Selectors`, `Compose`, `Review`, `Report`), and it adds `devices[]`: one entry per capabilities file (`capabilities`, `platform`, `osVersion`, `real`, optional `model`), recorded at preflight. Ownership: the orchestrator writes phase `status`, `handoverEnvelope` and `devices[]`; the reviewer writes only the reviewer fields (`reviewerVerdict`, `reviewerCycles`, `reviewerFindings`) from its platform phase-gate return (`schemas/subagent-returns/platform-reviewer.schema.json`); no other expert writes it.

## Refactor-suite state

`.achilles/runs/<run-id>/refactor/state.json` (`schemas/refactor-suite-state.schema.json`), written by the orchestrator after every landed step of a [refactor-suite](../workflows/refactor-suite.md) run and named as `state-file` in the run's `resume.json`.

```json
{
  "refactor-suite-state-version": 1,
  "run-id": "<run-id>",
  "mode": "standard",
  "status": "files",
  "pass": 1,
  "base": { "branch": "main", "commit": "<sha>" },
  "branch": "achilles/refactor-<run-id>-stage-1",
  "runner": "npx playwright test",
  "baseline": { "recorded": true, "before": { "blocking": 163, "files": 8 }, "after": null, "retired": null },
  "knownRed": ["CHK-0031"],
  "ledger": ".achilles/runs/<run-id>/refactor/ledger.json",
  "plan": ".achilles/runs/<run-id>/refactor/plan.json",
  "planStatus": "approved",
  "planReview": { "verdict": "approve", "report": ".achilles/runs/<run-id>/reports/plan-review-1.md", "cycle": 1 },
  "stage": 1,
  "stages": [
    { "n": 0, "kind": "shared", "status": "closed", "branch": "achilles/refactor-<run-id>-stage-0", "base": "<sha>", "head": "<sha>",
      "report": ".achilles/runs/<run-id>/refactor/stages/0/report.md", "pr": ".achilles/runs/<run-id>/refactor/stages/0/pr.md", "approved": "go on" },
    { "n": 1, "kind": "specs", "area": "cart", "specs": ["tests/e2e/cart.spec.ts", "tests/e2e/search.spec.ts"], "status": "in-progress", "branch": "achilles/refactor-<run-id>-stage-1", "base": "<sha>" },
    { "n": 2, "kind": "specs", "area": "checkout", "specs": ["tests/e2e/pay.spec.ts", "tests/e2e/search.spec.ts"], "status": "pending", "branch": "achilles/refactor-<run-id>-stage-2" }
  ],
  "shared": [ { "id": "V1", "kind": "verb", "name": "addTask", "home": "tests/e2e/flows/tasks.ts", "status": "committed", "commit": "<sha>" } ],
  "files": [
    { "path": "tests/e2e/cart.spec.ts", "order": 2, "stage": 1, "status": "done", "rounds": 1,
      "pin": ".achilles/runs/<run-id>/refactor/pins/cart.spec.json",
      "claims": ".achilles/runs/<run-id>/refactor/claims/cart.spec.json",
      "proof": ".achilles/runs/<run-id>/refactor/proofs/cart.spec.json",
      "review": { "verdict": "pass", "objectId": "<git object id>", "report": ".achilles/runs/<run-id>/reports/cart-review-1.md", "cycle": 1 },
      "commit": "<sha>", "baselineCommit": "<sha>", "blocking": { "before": 17, "after": 0 } },
    { "path": "tests/e2e/search.spec.ts", "order": 3, "stage": 2, "status": "pending", "rounds": 0,
      "attempts": [ { "stage": 1, "rounds": 3, "outcome": "restored", "reason": "the check on the result count is red once its swallowed failure is gone", "openFindings": ["search-c3-C-01"] } ] }
  ],
  "suiteRuns": [ { "after": "stage-0", "green": true, "passed": 41, "failed": [] } ],
  "updatedAt": "<ISO-8601>"
}
```

- `mode` ∈ `standard | stepwise | autonomous`; `status` is the step in flight (`preflight`, `survey`, `plan`, `plan-checkpoint`, `shared-layer`, `files`, `stage-checkpoint`, `needs-ruling`, `retire`, `close`, `complete`, `blocked`); `pass` is 1, or 2 for the one second pass; `stage` is the stage in flight and `branch` its branch.
- `stages`: 0 is the shared layer (`kind: shared`), then the plan's stages (`kind: specs`, with their area and specs), then, at zero, the retirement of the baseline (`kind: retire`). Each moves `pending → in-progress → closed`, has its own branch `achilles/refactor-<run-id>-stage-<n>` started from the tip of the stage before (`base`), and closes with its `head`, its `report` and its pull request text (`pr`) under `stages/<n>/`, and a green suite run recorded as `{ "after": "stage-<n>", "head": "<sha>" }` at the stage's last commit; the report names that commit. A shared home changed on a stage of specs is listed in the stage's `homes` with the reviewer's verdict on the content at the tip. In `standard` and `stepwise` the person's go-ahead at the boundary is quoted in `approved` before the next stage starts. `npx --no-install compliance-refactor stage <state.json> <n>` checks one boundary; `carry` adds a stage when a spec moves past the last one.
- Per file, `status` moves `pending → pinned → refactored → proved → reviewed → done`, or ends `restored` (three rounds failed; the file is as it was), `skipped` (not attempted), `left` (already at the baseline) or `withdrawn` (the person took it out of the suite; `commit` deletes it), each with a `reason`. `rounds` counts 0 to 3 in the current stage. A file given up in a stage is carried (`compliance-refactor carry`): it goes back to `pending` in a later stage, and the stage it was given up in is kept in `attempts`. A `done` file carries its pin, its proof, its review verdict with the object id of the committed content, and its commit.
- The plan, not the state, holds the person's settlements: a `waiver` (reason, who granted it, their words, when) and a `withdrawn` entry per spec. A file `restored` or `skipped` at the end needs a waiver in the plan.
- `baseline.retired` is the commit that removed `tests/compliance-baseline.json` and added `tests/compliance-strict.json`, made in the retire stage.
- A status is a claim. `npx --no-install compliance-refactor audit <state.json>` re-derives every `done` file from its commit (the commit touches that spec alone, the pin is of the content it replaced, the comparison recomputed between the commit and its parent still holds, the proof and the verdict are of the content committed), checks that every file that was not refactored is unchanged, that every closed stage still holds at its boundary and that no stage started before the one before it closed (or, outside `autonomous`, before the person approved it). On a `complete` run it lints every spec at `HEAD` and refuses one left at its findings without the person's waiver (whatever the state file and the plan list), a stage that is not closed, a run with no stages, and a baseline the base commit holds that was not retired when nothing is waived. The orchestrator runs it on every resume and at the close.
- Resume: read the file, run the audit, switch to the branch of the stage in flight, continue with the first file of that stage that is not `done`, `restored`, `skipped`, `left` or `withdrawn`. A file left `pinned`, `refactored`, `proved` or `reviewed` with uncommitted edits in the tree is restored and started again from its pin. `needs-ruling`: the hand-back's question is asked again until the person rules.
- The audit also checks the run as a whole: every file that differs from the base commit is a done or withdrawn spec, a planned home, the baseline or its strict record, the id index, selector evidence or a path in `removed`. A config, a fixture or a repository change outside the plan fails it. The base branch may move on as the person merges stage pull requests; it may not be rewritten.
- Corrupt: a `done` file whose commit is absent from the history of `HEAD`; a pin that does not match the content its commit replaced; a file in the plan with no entry; a stage branch missing. Stop with `BLOCKED`; never self-repair.
- Lifecycle: kept with the run directory; nothing under `.achilles/` is committed.

## Quarantine ledger

`tests/e2e/docs/flake-quarantine.md`: one entry per `@flaky` test with `Status: quarantined | unquarantined (<date> — <evidence>)`, the heal strategies already tried, and dated `Observations:` lines that are appended, never rewritten. Authors add entries; only the repair-suite workflow's quarantine review releases them.
