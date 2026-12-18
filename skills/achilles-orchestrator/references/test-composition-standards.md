# Test composition standards: single source of truth

The cross-skill standard for every composing exit: the citation contract that keeps composing rules single-homed, the canon index naming each rule's one home, the record of resolved contradictions, the Stage 4c judge loop, the smoke-versus-e2e depth doctrine, and the compliance review every touched test gets before it is committed (§7).

## §1 Citation contract

Restated rules drift into contradictions (inline-selector policy, `test.fail()`, stability counts, serial-mode annotations, test-data shape; see §3). Every rule shared by two or more composing skills has exactly one canonical home, named in §2.

1. **Cite, never fork.** A skill that needs a shared rule links to its home; it does not re-paste the text.
2. **No one-extra-clause extensions.** A clause, exception or qualifier added inside another skill is a fork; extend the home in its own change.
3. **Short mirrors are allowed** where a rule's violation produces broken state (a one-line restatement with a citation); a change to the rule updates mirror and home together.
4. **Conflicts resolve toward the canon**; the disagreeing text is a bug, and a normative disagreement is recorded in §3.

## §2 Canon index

| Concern | Canonical home |
|---|---|
| Test-code rules (every `TB-<id>`: framework surface, flow control, structure, identity, oracle, data, timeouts, support files, waivers, framework-gap register) | [`test-baseline.md`](test-baseline.md) |
| Stage 2 inspection, Stage 3 authoring, Stage 4a/4b review, fix mode | [`stages-protocol.md`](stages-protocol.md) |
| Steps API surface (signatures, options, selector formats) | [`api-reference.md`](api-reference.md) |
| Causal verification ("would this assertion pass under a no-op?") | [`test-baseline.md`](test-baseline.md#tb-r5) (oracle presence: [TB-R4](test-baseline.md#tb-r4)) |
| No inline selectors + the one scope exception | [`test-baseline.md`](test-baseline.md#tb-a5); exception in `../../evidence-capture/SKILL.md` (§3.1 below) |
| App bugs reported, never worked around | [`../SKILL.md`](../SKILL.md) §7 rule 7; classification in `../../failure-diagnosis/SKILL.md` |
| App-context write-back on every page visit | [`stages-protocol.md`](stages-protocol.md) §"App context" |
| Visual-regression variants (`verifyVisualMatch` + masks) | `../../test-composer/SKILL.md` §"Visual regression" |
| Secrets in `.env`, durable identities in a fixture, created identities per attempt | `../../test-data-conventions/SKILL.md`; extraction in `../../secrets-sweep/SKILL.md` |
| Test-data doctrine (discovery, strategy ladder, generation, cleanup, premises, data plan) | `../../test-data-conventions/SKILL.md` |
| Stability counts (3× new or edited, 5× flaky heal; §3.3) | `../../failure-diagnosis/SKILL.md` §"Stability Validation Protocol" |
| State isolation, shared resources, per-run uniqueness | [`test-optimization.md`](test-optimization.md) §1–§3 |
| Volatile-value assertion forms (round-trip / delta / shape) | [`test-optimization.md`](test-optimization.md) §3b |
| API shortcuts for tested prerequisites (two-of-two gate) | [`test-optimization.md`](test-optimization.md) §4 |
| Serial-mode discipline + `// serial-deliberate:` | `../../test-composer/SKILL.md` Step 3 (mandate); [`test-optimization.md`](test-optimization.md) §6 (review) |
| Whole-suite re-run gate | [`test-optimization.md`](test-optimization.md) §7 |
| Per-journey portfolio (variant order, P0–P3 depth) | `../../test-composer/SKILL.md` Steps 1 and 3 |
| Oracle strength ladder L0–L3 | `../../test-composer/SKILL.md` §"Oracle strength ladder" |
| UI outcome oracle (a UI test asserts what the user is shown, refusals included) | `../../test-composer/SKILL.md` §"UI outcome oracle" |
| Deliberate-failure bite check | `../../test-composer/SKILL.md` §"Oracle strength ladder" (UI); `../../contract-testing/SKILL.md` Rule 8 (API); `../../performance-testing/SKILL.md` rule 9 (k6) |
| Input-domain / partition analysis | `../../test-composer/references/input-domain-analysis.md` |
| Tenant cleanup contract (`cleanupViaApiBackdoor`, `cleanup: done \| blocked \| not-needed`) | `../../test-composer/SKILL.md` §"Tenant cleanup" |
| Finding block, severities, evidence rule, return envelope, ledger | [`finding-and-ledger-schema.md`](finding-and-ledger-schema.md) |
| Fresh-eyes reviewer independence | `../../review/SKILL.md` §"Hard constraints" |
| Selector conventions and inertness | `../../selector-development/references/selector-convention.md`, `inertness-contract.md` |
| Selector evidence notes and standing authorisation | [`selector-evidence.md`](selector-evidence.md) |
| Scenario block as the requirement, and the lint | [`scenario-block.md`](scenario-block.md) |
| `test.fail()` policy (two defect-sentinel forms; §3.2) | [`test-baseline.md`](test-baseline.md#tb-f6) (forms and pointer grammar); sentinel lifecycle in [`verify-change/phase-7-durable-tests.md`](verify-change/phase-7-durable-tests.md) |
| Style-interaction verification (mock-DOM styling tests) | [`verify-change/style-interaction-verification.md`](verify-change/style-interaction-verification.md) |
| Commit-or-discard gate | [`verify-change/phase-8c-8e-scoring-and-commit.md`](verify-change/phase-8c-8e-scoring-and-commit.md) |
| Deck print-safety rules | `../../qa-reporting/SKILL.md` §"Print-safety rules" |
| Test identity (ids on every case; `@known-defect`; the scenario in plain language) | [`test-baseline.md`](test-baseline.md#tb-i1) (TB-I1 to TB-I5); consumers and the no-rerun contract in [`test-identity.md`](test-identity.md) |
| Stage 4b compliance sweep as every mode's exit gate | rules checked: [`test-baseline.md`](test-baseline.md); when it runs: [`stages-protocol.md`](stages-protocol.md) §"Stage 4b is every mode's exit gate" |
| Smoke-versus-e2e depth doctrine | §5 of this file |
| Stage 4c judge loop | §4 of this file |
| Compliance review of every touched test (when, by whom, where the verdict is recorded) | §7 of this file; how it is run: `../../review/SKILL.md` §"Mode 5: compliance (every touched test, every workflow)" |
| The author's own exit check (the lint, then the read) | [`stages-protocol.md`](stages-protocol.md) §"Stage 4b: API compliance review" |
| Flat spec shape, where things go, what to do when a test seems to need a branch, a loop or a raw call | [`spec-shape.md`](spec-shape.md) |
| Refactoring existing tests without weakening them (the assertion record, claims, the seeded-failure check) | [`refactor-suite.md`](refactor-suite.md); the workflow in [`../workflows/refactor-suite.md`](../workflows/refactor-suite.md) |
| Commit subjects | [`commit-conventions.md`](commit-conventions.md) |

## §3 Contradiction resolutions (normative record)

**3.1 Inline selectors.** Durable suite specs: hard ban ([TB-A5](test-baseline.md#tb-a5)). The one exception: `evidence-capture` bundles may carry bundle-scoped inline selector proposals (the bundle is not the suite); they become repository entries when the scenario is authored as a durable test.

**3.2 `test.fail()`.** Legal only as a defect sentinel tied to a resolvable defect record, in one of two forms ([`test-baseline.md`](test-baseline.md#defect-pointers-and-sentinels)): (a) the verify-change sentinel, titled `<id> · [SENTINEL <KEY>-D<n>] …`; (b) `test.fail(true, '<register key>: <reason>')` with `@known-defect` and a per-test `// defect:` pointer resolving to that key. Both follow the removed-when-fixed lifecycle (verify-change phase 7). Banned everywhere no defect record owns the marker: coverage passes and bug hunts keep suspected bugs ledger-only.

**3.3 Stability runs.** Two numbers: 3 consecutive greens for any new or edited test; 5 consecutive, in suite order, for a heal of a previously flaky test. Home: `failure-diagnosis`.

**3.4 Serial mode.** Tenant-mutating specs use file-level serial mode annotated per [TB-S7](test-baseline.md#tb-s7); the annotation satisfies the Stage 4a §6 review.

**3.5 Test-data shape.** `tests/fixtures/test-data.ts` may hold env-sourced durable identities (accounts that exist by design). Any identity a test creates is generated per attempt inside the test body; module-scope generation collides on retry.

**3.6 Oracle taxonomies.** L0–L3 is the strength ladder (which layer confirms the effect). `test-optimization.md` §3b's round-trip / delta / shape oracles are assertion forms within a rung. Pick the rung the priority demands, then the form that keeps the assertion stable there.

**3.7 Spec shape against the rulebook.** Settled in [`test-baseline.md`](test-baseline.md): test titles use the middle-dot separator `<ID> · <behaviour>` ([TB-I1](test-baseline.md#tb-i1)); no describe needs its own timeout ([TB-W2](test-baseline.md#tb-w2)); a test whose data may be in either of two states does not branch: a fixture resolves the state, or the test skips by name ([TB-F1](test-baseline.md#tb-f1)); the conditional Steps members (`retryUntil`, `isVisible` and `isPresent` feeding a branch, `clickIfPresent`, `ifVisible()`, `{ optional: true }`) are flow control in a spec ([TB-F4](test-baseline.md#tb-f4), [TB-F7](test-baseline.md#tb-f7)); verbs live in flow modules, or in fixtures that hand out a verb and are then held to the verb rules ([TB-R2](test-baseline.md#tb-r2), [TB-X1](test-baseline.md#tb-x1)); the oracle must be present and tied to the action, and guard checks may follow it ([TB-R4](test-baseline.md#tb-r4)); the escape hatch wraps a repository selector in `new WebElement(…)` and cites a register row ([framework gaps](test-baseline.md#framework-gaps-and-version-gaps)); the verify-change mutation hooks are a sanctioned wiring shape ([TB-X2](test-baseline.md#tb-x2)).

**3.8 Scaffold prerequisites.** `test-optimization.md`'s HELPER SLOT markers in `base.ts` and the infrastructure audit tags resolve to the onboard workflow's Phase 1 scaffold and the journey-mapping test-infrastructure probe.

## §4 Stage 4c: composition judge (mandatory at every composing exit)

Stages 4a and 4b are author-side self-review. Stage 4c adds the reader the author cannot be: an independent reviewer with an adversarial charter. No composing exit is complete until the judge returns SATISFIED or the escalation bound fires.

**Dispatch.** After 4a + 4b are clean. A fresh `achilles-reviewer` loading `../../review/SKILL.md` in judge mode; never the author, never a reused judge. The brief gives it the specs, the scenario source (approved scenario, journey block, or ticket criteria), the `page-repository.json` slice, `tests/e2e/docs/test-data-plan.md`, and the return schema `schemas/subagent-returns/reviewer-inloop.schema.json`.

**Dimensions.** (1) Intent coverage: every criterion maps to ≥1 test and back. (2) Oracle strength: causal verification on every test; the ladder per priority (an L0-only oracle on a P0 mutating step is a miss); the UI outcome oracle on every UI test (a `proxy-only` UI test, whose user-facing checks are all URLs, absences or API statuses, is a miss). (3) API compliance: the compliance review of §7, run by the same reviewer in the same dispatch. (4) Test-data feasibility per `test-data-conventions`, including a test data plan that reflects the specs (a missing plan is a must-fix for the author, never grounds to fail a fresh project).

**Verdict and loop.** `greenlight` ⇔ SATISFIED; `improvements-needed` + `[must-fix]` findings ⇔ NOT SATISFIED. The author fixes, re-runs 4a/4b when code changed, and a new judge is dispatched. Three consecutive NOT SATISFIED → the orchestrator hands back `DONE_WITH_CONCERNS` with the three lists.

**Where it applies.**

| Composing exit | How the judge lands |
|---|---|
| author-scenario | after 4a/4b, before commit |
| `test-composer` Step 6 | Step 6c, unless the invocation runs inside a coverage pass, where the Stage B reviewer (whose calibration includes dimension 4) is the judge; never both |
| onboard Phase 3 | each happy-path spec's cycle ends with the judge |
| verify-change | its phase 8/8b machinery (six probe missions + negative control) counts as the judge loop |
| `evidence-capture` graduation | the durable spec goes through author-scenario, judge included; a bundle itself is not a composing exit |
| `bug-discovery` phase 6 | reproduction specs are judged before the phase 7 report cites them |
| repair-suite whole-rewrite heals | the rewrite goes through `test-composer` and its judge; incremental heals are gated by the stability bar instead |
| `contract-testing`, `database-testing`, `agents-vs-agents` standalone | a judge after their 4b sweep; inside a composer or verify-change flow that flow's judge covers them |
| `performance-testing` pipeline | the perf phase-gate reviews count as the judge for k6 scenarios |

## §5 Smoke versus e2e depth

- **e2e spec: the journey is the subject.** Walk it through the UI end to end, no state-injection shortcuts on the path under test. A journey's full UI walk is the subject of exactly one e2e test.
- **smoke or derivative spec: a surface is the subject.** Reach the target view by API or state injection (`test-optimization.md` §4's gate; `signInViaApi`, seed verbs) and assert only the surface under test.
- **Auth** is a precondition, not a step of the journeys it unlocks: inject it everywhere except in the tests whose subject is login or signup.
- **Organisation:** one spec file per journey or feature area; e2e and smoke suites split so the depth choice is visible.

Duplicated UI walks multiply run time and flake surface without multiplying signal.

## §6 Dispatch discipline

Specialist work runs as dedicated expert dispatches; the orchestrator routes, gates and integrates. UI inspection → inspector (Stage 2); composing → author with `test-composer`; probing → author with `bug-discovery`; diagnosis and repair → author with `failure-diagnosis`; judging and phase gates → reviewer with `review`; map authoring and reports → doc-writer. An orchestrator that catches itself opening a browser session, writing a spec body, probing a boundary or judging a composition stops and dispatches ([`../SKILL.md`](../SKILL.md) §7 rule 10). Why: context discipline (DOM, spec source and stabilisation transcripts live in worker contexts), separation of duties (an orchestrator that composes has no independent reviewer), and parallelism (absorbed work is serial by construction; if parallel dispatch feels unsafe, fix the cause per `test-optimization.md` §1.A).

## §7 Compliance review: every touched test, in every workflow

The judge asks whether this is the right test. The compliance review asks whether it is written to the test baseline: flat, readable, through the Steps API only. It is a separate question with its own verdict, and no workflow is exempt: a test written to reproduce a bug, to heal a red or to close a ticket is copied by the next author like any other.

**The rule.** No spec or support file that an Achilles workflow wrote or edited is committed, handed to the person as finished, or cited by a verdict until a fresh reviewer in compliance mode (`../../review/SKILL.md` Mode 5) has returned `pass` for the content being committed. The author's own Stage 4b sweep comes first and does not replace it.

**Dispatch.** You (the orchestrator) collect the touched files from the author's report and from `git status --porcelain` and `git diff --name-only <base>` (the author's list is a claim; the tree is the fact), and write the brief: the base commit, the files, each touched test's scenario source, the repository slice, and the return schema by name (`compliance-review.schema.json`, or `reviewer-inloop.schema.json` with its `compliance` block in a combined dispatch), with the reminder that the verdict is the fenced `json` block in the report. Where the workflow already dispatches a judge or a Stage B reviewer for the same unit, one reviewer runs both modes in one dispatch and returns both verdicts; where it does not (heals, scaffolds, sweeps), the compliance reviewer is dispatched on its own. Several units may share one compliance reviewer when their files are disjoint (a repair round, a batch of regression specs).

**Verdict and loop.** `greenlight`: record it and commit. `improvements-needed`: re-dispatch the author with the must-fix list, then a new compliance reviewer over the files whose content changed. In a combined dispatch the other mode's verdict stands only for files whose content did not change; a file edited to satisfy either reviewer is read again in both modes. The loop is bounded like the review it rides with: the retry loop's own cap inside a coverage pass or a bug hunt ([`dual-stage-retry-loop.md`](dual-stage-retry-loop.md)), three consecutive `improvements-needed` everywhere else. At the bound the loop ends: the files stay uncommitted and the hand-back is `DONE_WITH_CONCERNS` with the three finding lists. You never commit a file whose last verdict is `fail`, never edit the file yourself to pass it, and never re-word a finding away; a rule that seems wrong for the project is a rule-input question for the person ([TB-G2](test-baseline.md#tb-g2)).

**The verdict belongs to one content.** A verdict names each file's object id. Any later edit of the file (a heal, an optimisation, a formatter run, a fix for another reviewer's finding) makes the file unreviewed again; only an exempt change does not (the exemptions are listed in the review skill's Mode 5).

**Where it lands, and where the verdict is recorded.**

| Workflow or mode | Test code it touches | How the compliance review lands | The verdict is recorded in |
|---|---|---|---|
| author-scenario (new scenario, bundle graduation, fix mode) | spec, repository-backed helpers, fixtures | combined with the Stage 4c judge; fix mode, which has no judge, dispatches it alone before the `fix` commit | the run's resume file, `compliance[]` |
| `test-composer` standalone | journey specs, verbs | combined with the Step 6c judge | the run's resume file, `compliance[]` |
| expand-coverage passes 1 to 3 | journey specs, verbs | combined with the Stage B reviewer of every cycle (batch mode included: the batch reviewer returns one compliance block for the pass's files) | the coverage state file, `compliance_status` beside `review_status` in the journey's dispatch entry |
| expand-coverage pass 5 | regression specs | combined with the Stage B reviewer | the same |
| expand-coverage dedup and cleanup | deletions, merged specs | deletion-only is exempt (the deleted ids are listed in the hand-back); a merged or edited spec is reviewed before the dedup commit | the pass record of the coverage state file |
| hunt-bugs, `bug-discovery` phase 6 | reproduction specs | combined with the per-return Stage B reviewer | the run's resume file, `compliance[]` |
| repair-suite and `failure-diagnosis` heals | edited specs, verbs, fixtures | one compliance reviewer per round over every file the round's heals touched, before any heal of the round is committed; a single-test heal gets its own | `report.json` and `report.md` of the repair run (`compliance` per healed file), and the run's resume file |
| repair-suite whole rewrites | via `test-composer` | as `test-composer` | as `test-composer` |
| refactor-suite | the shared layer (verbs, fixtures, repository entries), then each refactored spec | a standalone compliance reviewer over the shared layer before its commit, then one per spec before that spec's commit, each with the refactor additions of the review skill (the assertion-record comparison, the claims) | the refactor state file, the file's `review` object, and the run's resume file, `compliance[]` |
| verify-change phase 7 | durable tests, sentinels | a standalone compliance reviewer after the 8b loop closes and before 8d proposes the commit; a re-verification round reviews what it changed | the run's resume file, `compliance[]`, when the reviewer returns (before 8d proposes anything), and then the verify note's Readability line |
| onboard Phase 1 and Phase 2 | fixtures, setup, `auth.ts` | a standalone compliance reviewer over the code files, before the phase's commit; the phase-gate reviewer checks the verdict exists | the pipeline ledger, the phase row's `compliance` object |
| onboard Phase 3, 5, 6 | via author-scenario, expand-coverage, hunt-bugs | as those workflows | as those workflows, and cited by the phase-gate verdict |
| onboard Phase 7, `secrets-sweep` | rewritten literals in specs and fixtures | a standalone compliance reviewer over the rewritten files, before the sweep commit | the pipeline ledger, the phase row's `compliance` object |
| `contract-testing`, `database-testing`, `agents-vs-agents` | API, database and AI specs | combined with their judge, or with the calling flow's | where the calling workflow records it |
| `performance-testing` | k6 scripts and libraries | the perf phase-gate brief adds compliance mode (the k6 rules) | the perf ledger, the phase row's `compliance` object |
| the platform pipeline (`platform-testing`): its scaffold, compose and review phases | fixtures, platform specs, verbs | the phase gate's brief adds compliance mode over the code files the phase wrote, before the phase's commit | the platform ledger, the phase row's `compliance` object |
| `test-data-conventions` data modules | data and fixture modules | with the calling workflow's review | where the calling workflow records it |
| `evidence-capture` | a bundle's `spec.ts` | none: a bundle is not suite code; graduation goes through author-scenario | n/a |
| inspector and reproducer scripts | `tests/e2e/inspect/**` | none: throwaway, never committed ([TB-S8](test-baseline.md#tb-s8)) | n/a |
| `achilles-self-repair` run from a script | heals by unattended workers | the workers follow the author's exit check (the lint on the healed file) and no reviewer runs in that process: the heals are unreviewed, and whoever commits them runs the compliance review first | where that commit's workflow records it |

**The `compliance[]` entry** of a resume file, one per review (a harness adapter that records verdicts writes this entry itself from the reviewer's return and tells you; you keep it, and you copy the verdict to the workflow's own state file where the table names one): `{ "unit": "<scenario, journey or round>", "files": [{ "path": "…", "objectId": "…", "verdict": "pass" }], "report": ".achilles/runs/<run>/reports/<slug>.md", "cycle": 1, "exempt": [] }`. In the coverage state file the dispatch entry carries `"compliance_status": "pass" | "fail" | "exempt"` and `"compliance_report"`. A pipeline ledger's phase row carries `"compliance": { "status": "pass" | "fail" | "exempt", "report": "<path>", "files": <n> }`, written by you from the reviewer's return; it is a field of its own, apart from the phase gate's verdict fields. The repair run's `report.json` carries the same object per healed file.

**The hand-back** of every workflow that touched test code carries one line: `Compliance: <n> test files touched, <k> passed review, <m> not reviewed or failed (paths)`. A file in the last group is a concern, and the status is never `DONE` while it is non-empty.

**What stops a skipped or invented verdict.** The reviewer's return is schema-shaped and names object ids, so a verdict cannot be carried over to different content; the phase gate and pass review check the verdict for every touched file from the commit history, not from the list they were given; the harness adapter records verdicts from reviewers' own returns and, where it has a commit gate, refuses a commit of test code that has no `pass` on record for the staged content. You never write a compliance verdict yourself, and an author's report that contains one is not a verdict.
