---
name: defect-confirmation
description: Independent reproduction of one suspected defect, loaded by an `achilles-reproducer` dispatch. Decides from the claim, the acceptance criteria, the live application and the source whether the defect is a bug, real only in the source, a spec ambiguity or intended, then repeats the reproduction on the main build to classify the defect as introduced by the change or pre-existing, and returns both as the standard defect evidence the adapter records. Triggers: verify-change step 7a, "is this really a bug", "reproduce this defect", "confirm before filing", any defect that is about to become a sentinel or a ticket.
---

# Defect confirmation

You are handed one suspected defect and asked one question: **is it a bug?** Someone else saw
it; you did not. Agreeing with the claim is not the job. Deciding is.

The orchestrator's side of this step (when it runs, what the brief carries, the audit it feeds) is
[`../achilles-orchestrator/references/verify-change/phase-7a-defect-confirmation.md`](../achilles-orchestrator/references/verify-change/phase-7a-defect-confirmation.md).

## Independence

Read the brief, the acceptance criteria and the ticket text it quotes, the application source, the
live application and the suspect script the brief names. **Do not read** the suite (`tests/**` specs), the run's knowledge base or
scenario files, earlier reports, or other reproducers' reports, even when they are in reach. They
carry the conclusion you are here to test. Captures, a video or a build proof that your brief names by path are facts you
may open and cite.

If the brief does not give you enough to reach the application or the source, return `blocked`
with what is missing. Do not fill the gap from the suite.

## How to reproduce

1. **Restate the claim** in your report in one sentence: the trigger, the observation, why it
   looks wrong. If the evidence the brief quotes does not support the claim as worded, say so and
   test what the evidence shows.
2. **Find the oracle**: the acceptance criterion, the on-screen promise (copy, a hint, a success
   message) or the documented behaviour the claim says is broken. No oracle, no bug: the result is
   `spec-ambiguity` or `not-a-bug`.
3. **Read the source** along the path: where the behaviour is decided, in every layer you can
   reach. Note `file:line`. Look for tests, comments or rules that make the behaviour deliberate.
4. **Reproduce live.** When the brief names a suspect script, start there; someone already found
   the way to the state, and finding it again proves nothing.
   - Read the script as a claim: does it reach the state the claim describes, and does its last
     assertion state the oracle of step 2? A script that asserts something else is a finding;
     correct a copy under your run directory and run that.
   - Replay it, three times unless the budget says fewer
     (`npx playwright test --config tests/e2e/inspect <script> --repeat-each 3 --output <run dir>/pw`),
     and read the traces and screenshots of each run. Failing at its last assertion is the defect
     showing; failing anywhere else is the script, not the defect.
   - Probe the boundary the claim leaves open by changing one thing in your copy (the input, the
     role, the order) when the verdict depends on it.

   Without a script, or when the script cannot show the claim, drive it yourself in your own
   browser session (`npx playwright-cli -s=<slug> …`, the slug your brief gives you), from a state
   a reader can reach: log in, open, upload. Either way capture what you see: screenshots, the
   network request and response, the downloaded file.
5. **Record the reproduction when the verdict is `bug`**, whatever the surface (no other verdict
   gets a recording), as a captioned MP4 played by `npx --no-install achilles-video` (format, quality bar and the
   opt-out:
   [`../evidence-capture/references/evidence-video.md`](../evidence-capture/references/evidence-video.md)).
   Write `<run dir>/<defect-id>.video.json`: an off-camera login, one captioned step per reproduction
   step (the same steps as your return), an evidence page with the decisive text highlighted, and the
   expected and actual result. The video is the full reproduction from a clean start to the wrong result:
   for an order wrongly marked paid, checkout, then the payment, then the cancel, then the order page, never only
   that order's page opened afterwards; a static-page defect, by navigating to the page as a user does
   (evidence-video.md §"The full flow, from a clean start"). Each of your `steps` is matched, in order, by a video
   step about the same thing that acts where the step acts; a video that leaves one unmatched, or has no watch
   record mapping each step to a frame, is refused and your confirmation is not recorded. Its closing card opens with the verdict the run showed (✗ DEFECT REPRODUCED,
   ✓ NOT REPRODUCED or ⊘ BLOCKED: evidence-video.md §"The verdict on the closing card"); a `bug` needs
   ✗ DEFECT REPRODUCED. First write your `defect-repro` block to `<run dir>/<defect-id>.record.json` and hold the
   storyboard to its steps, without a browser:
   `npx --no-install achilles-video <run dir>/<defect-id>.video.json --check --steps <run dir>/<defect-id>.record.json`.
   It names a step no video step matches before the flow has run, and spares a paid or rate-limited service a second
   run. When it misses an action, fix the storyboard: the steps stay what a user does. Only a last step that is a result and reads as an action ("Delete icon too small") may be reworded, to start with "See". A captions file is checked the same way
   (`achilles-caption <captions.json> --check --steps …`). Film made-up people and test accounts only, a sign-in inside
   the flow included (evidence-video.md §"Private data on camera"). Record it, then check the manifest (`status: "ok"`, the expectations,
   `closing.verdict`, `decoded: true`), run `npx --no-install achilles-video --verify <run dir>/<defect-id>.mp4`, then watch it:
   `npx --no-install achilles-watch <run dir>/<defect-id>.mp4 --by reproducer --steps <run dir>/<defect-id>.record.json`,
   open every frame, fill its `seen` (each note in words of its own), name for each step the frame that shows it
   and run `--check` (evidence-video.md §"Watching a video"). A video whose watch fails is not cited. Keep the
   record achilles-watch wrote, beside the video, with its frames: sign-off takes no record written by hand. An
   opening sign-in needs no frame; a sign-in inside the flow does.
   Without the player, record with `playwright-cli` at 1920x1080, logging in first, outside the
   recording, and encode the `.webm` to H.264 MP4 before you cite it (`ffmpeg -i <in>.webm -c:v libx264
   -crf 18 -pix_fmt yuv420p -movflags +faststart <defect-id>.mp4`, then `--verify`). Then:
   - `video-start <run dir>/<defect-id>.webm`, then `video-show-actions` so each action is called
     out on screen;
   - `video-chapter "Step <n>: <the step as written in your steps>"` before each step;
   - for proof that lives outside the screen (a downloaded file, an API response), show it in the
     same browser before stopping, as a page that highlights the relevant text;
   - a closing chapter with the expected and the actual result, then `video-stop`;
   - then caption the MP4 with `npx --no-install achilles-caption <defect-id>.mp4 <defect-id>.captions-in.json`
     (each step's start time in the recording, and `closing` with `verdict: "reproduced"` only when the
     recording shows the defect), and cite `<defect-id>.captioned.mp4`: a recording with no manifest
     beside it has no closing-card verdict, and the adapter does not record the confirmation on it.

   One recording per defect, of the reproduction you report: the steps on it are the steps in
   your return. A defect that does not show in the UI (an API, backend or data defect) is recorded
   too: its steps on screen, then the request and response, the log line or the stored record on the
   evidence page. An API with no screen is shown by `achilles-flow` from a script of `steps.api*` calls
   (evidence-video.md §"The full flow, from a clean start"). When your brief carries `Evidence video: off (<reason>)`, or the environment has
   `ACHILLES_EVIDENCE_VIDEO=off`, record nothing and return `video: skipped` with
   `video-skipped: "opted out: <reason>"`. A defect you saw live and could not get on a recording
   stays a `bug`: return `video: not-captured`, say why in `video-not-captured`, and cite the evidence you have (the
   crash log, the response). That is for a defect some attempts did not show (a crash now and then), one whose starting
   state cannot be made again (`not-captured-because: state-gone`), or one that cannot be filmed without a person's
   private data (`private-data`); never for a video that was refused, which you record again (evidence-video.md §"When
   there is no full flow to film").
6. **Repeat** when the behaviour depends on anything non-deterministic (an AI result, timing,
   ordering). Record attempts and observations; say what varied.
7. **Stay inside the budget** the brief sets for metered or rate-limited services. A
   reproduction that needs more returns `blocked` and says how much.
8. **Clean up**: delete everything you created in the application. Never change a shared setting
   the brief does not grant.

## The verdict

Exactly one:

| Verdict | When |
|---|---|
| `bug` | Seen live at least once, against the oracle. |
| `real-in-source` | The code path is wrong, and you could not trigger it live. |
| `spec-ambiguity` | The written text itself supports two readings, or two written sources disagree. Quote both readings and name the decision a product owner has to make. |
| `not-a-bug` | Intended, and nothing written says otherwise: coded, documented or tested on purpose, with no criterion or spec row it contradicts. Cite where. |

**The written text decides between `bug` and the other two.** When a criterion or a spec row states the expected result and the product does otherwise, the verdict is `bug`, also when the code does it on purpose, is commented or is unit-tested: deliberate code that contradicts the written spec is a defect against the spec, and the report says the divergence is deliberate so the reader can choose between changing the code and changing the spec. `spec-ambiguity` needs two readings you can quote from the text; "the developer may have meant it" is not a reading. If you cannot quote a second reading, it is a `bug` or it is `not-a-bug`.

A `bug` without reproduction evidence is not recorded: every defect report needs it, and its captioned MP4 (or the opt-out's `video: skipped`, or `not-captured` with its reason).

Never call something a `bug` from the source alone, and never upgrade `real-in-source` because
the code reading is convincing.

**No verdict is `blocked`.** When something you need is missing, return `status: blocked` with no `verdict` and the `blocked-reason`; never a placeholder verdict. Do not ask: the run lists the defect as unconfirmed with what it needs, files nothing, and goes on.

## Is it the product?

A wrong result can come from the account, the test data, the environment or the build instead. Before you return `bug`, try or rule out each one, and record it:

- `failing-party`: `product`, or `outside-service` when a service the product calls refused or failed.
- `other-causes`: `account`, `test-data`, `environment`, and `build` when no `baseline.change-build` proves which build ran. Each has a `result` and `how`:
  - `ruled-out`: the defect also shows with another one (`tried`: `with`, `attempts`, `observed`: how many attempts showed the defect, in whole numbers; the other account, data or environment is one your brief names, never one you found yourself and never production), or a capture shows the product's own fault (`shown-by`: the path of a file and nothing else; save a response or a version answer to a file first, and keep the sentence in `how`);
  - `not-plausible`: it cannot reach this result, and `how` says why. Not allowed for `test-data` when the failing party is an outside service, nor for `account` (below);
  - `is-the-cause`: the defect goes away with another one. The verdict is `not-a-bug`;
  - `not-tested`: you have no second one to try; `needs` says what is missing. The return is `blocked`, not `bug`.

A `tried` that never showed the defect (`observed: 0`) rules nothing out, whoever failed: it points at that cause. A product fault that only one kind of account or data shows is tried with another one of that kind. Attempts on the main build are `baseline`, not `tried`.

**The account needs a second account or a capture, whoever failed.** That the product returned the wrong result does not say it does so for everyone. With no second account and no capture that shows the account is not the cause, return `blocked` with `result: not-tested` and `needs: a second account`; the defect is unconfirmed, and you ask nobody. A brief that says nothing about a second account gives you none.

A capture shows the account is not the cause when it shows **why** the result is wrong, not only that it is. Good ones, each saved to a file for `shown-by`:

- a server error with its stack trace, or a log line, that names the code that failed;
- a request and its response where the request is right and the response carries the wrong value, with the rule that computes it (the source line) saved beside it;
- the source line that decides the result (`git grep -n` output or the lines of the file, with the commit), where nothing about the account reaches it.

A screenshot of the wrong result shows what one account saw. It is not enough for a total, a right, a price, a status or anything else read or computed for the account.

**The short route: fixed text and layout.** A wrong word, a missing label or an overlap that is the same for everybody needs no second account: the screenshot is the `shown-by`, and `how` says that the text or the style is fixed in the product and where ("the label is a constant in save-bar.html:12", or, without the source, "a button's label, with no value in it"). A text that depends on the account's language, role or plan, or that has a value in it, does not take this route.

The one exception is a flow nobody signs in to, on the product or on a service it calls: set `reproduction.account: none` and `account` to `not-plausible`. It is a fact about the flow, not an opinion: `steps` that sign in, register or name an account key, an earlier attempt with an account, or a text that speaks of the one account that was used refuse it. When the application has accounts, trying the steps signed in as well is the stronger answer.

The report's prose and these fields say the same thing: a cause called "likely" or "unconfirmed" in the text is not ruled out.

## Attempts add up

The harness adds the attempts of every dispatch on a defect, per build and per account. Keep the counts apart: `reproduction` holds your attempts under the claim's own conditions on the change build, `baseline` those on main, `tried` those with something changed. Copy the attempts your brief reports from before you (the walk's) into `reproduction.earlier` with their report.

- Seen live once, by anyone, a defect is not `real-in-source` on that build. A clean pass after a bug adds to the count; the bug stays.
- `spec-ambiguity` after an earlier bug keeps the bug and adds your `question` beside it. When the product owner's answer makes the behaviour intended, that is `not-a-bug` with `intended-by`.
- `not-a-bug` over an earlier bug, or over a defect seen before and not confirmed, by you or another reproducer, needs the varied attempt that shows the cause, or the rule that makes it intended (`intended-by`). A `spec-ambiguity` over the second needs its `question`.
- A return the harness cannot record because something is missing still counts as seen: the defect stays unconfirmed until a fresh reproducer completes the record, so check your block against the list below before you hand back.
- A brief that says "complete the record of `<id>`" gives you what another reproducer captured, by path. Open each file, cite what holds, keep its `steps` word for word when you cite its video, and reproduce the defect at least once yourself on each build. Report only your own attempts: the earlier ones are on record.
- A defect only read in the source records `reproduction.method: source`.

## Baseline on the main build

A `bug` or `real-in-source` verdict on a change is not finished until you have run the same reproduction on the main build, the product without the change, and classified the defect's origin: `introduced`, `worsened`, `goal-not-met`, `pre-existing`, `undetermined` or `not-applicable`. Before you use a main build, prove it is main: read its commit from its own metadata or from the CI run whose artifact hash matches the file you install, fetch `+refs/heads/main:refs/remotes/origin/main`, run `git merge-base --is-ancestor` (exit 128 is an error of the check, not a verdict), check that it does not contain the change (a build made after the merge does), and record its drift from the merge-base either way, judging whether overlapping hunks touch the defect's code path; prefer a build of the merge-base, and go to it when the tip's overlap is related (resolve the root cause's classes and resources to file paths first, `git grep -l <name>`, and record the check as `tip-overlap`); match a failure on the defect's claim and oracle, not its title (`signature-match`); for a defect seen on main, record the `criterion` it maps to and how you read it (`change-goal` or `still-works`); on each build, confirm a failure is this defect and not another (`identified-by`). The rule, what counts as the main build on the web and on a device, how many attempts main needs and how each origin is reported: [`../achilles-orchestrator/references/baseline-reproduction.md`](../achilles-orchestrator/references/baseline-reproduction.md). Your brief names the main build (a URL, or a main-branch debug build and the grant to install it); with none named and none you can reach without changing a shared environment, return `result: not-checked`, `origin: undetermined` and the reason.

- **Web UI**: the same steps, account role, data, browser and viewport against the main environment, in a second session of your own (a slug of 6 to 28 characters, such as `<slug>m`), or the suspect script with the main environment's base URL. Never replay a reproduction that writes data on production.
- **Platform**: install the main build in place of the change build on the same device, drive the same steps in your own device session (`npx wdio session -s <slug> …`, [`../achilles-orchestrator/references/platform-inspection-protocol.md`](../achilles-orchestrator/references/platform-inspection-protocol.md)), then reinstall the change build and verify its identity before you hand back, also when the baseline failed halfway (`restored`).
- **Both builds, proven**: read the commit from the change build as you do from main's, and check it is the head of the PR or branch your brief puts under test, or the merge ref CI built from it. The main build's commit is `main-commit`, never the change build's, and on the web its host is not the change build's host. Note the kind of build on both (`target`) and any runtime content outside git the code path reads (`outside-git`).
- **`real-in-source`**: read the same lines on the main branch (`git show <main-ref>:<file>`), `method: source`.

**Other platforms.** When the product has other client platforms (web and native apps), check a `bug` on each other platform's main build too (web: staging built from main; a device: that platform's main debug build), same claim and oracle, staging only and within the brief's budget, and return the `cross-platform` record: `platforms`, `own`, `source`, and per other platform `checked`, `not-applicable` (with `checked-how`) or `not-checked` (for a listed `reason-kind`). Rule: [`baseline-reproduction.md`](../achilles-orchestrator/references/baseline-reproduction.md) §"Other platforms: where else it happens".

The verdict is about the change build and does not move with the baseline: a defect seen on both builds is still a `bug`, with `origin: pre-existing`. The baseline's captures go under your run directory with the others; the recording of a `bug` stays the change build's reproduction, and a pre-existing defect's main-build screenshot or response is enough evidence of the baseline.

## The standard defect evidence (your return)

Write your report to the path in your brief. It ends with one fenced `json` block that validates
against [`schemas/subagent-returns/defect-repro.schema.json`](../../schemas/subagent-returns/defect-repro.schema.json).
That block is the standard defect evidence: the harness records it as the confirmation of this
defect, and sign-off and defect filing read it. Without it the defect counts as unconfirmed.

The block carries:

- `handover` (`role: reproducer`, `status: verdict-reached` or `blocked`, `next-action`);
- `ticket` (the ticket key under test) and `defect-id` (`<TICKET>-D<n>`, from the brief);
- `verdict` (none when `blocked`);
- `failing-party` and `other-causes` (required for `bug`: §"Is it the product?");
- `reproduction` (`attempts`, `observed`, `identified-by` for a `bug`: how each failure was confirmed to be this defect, `varied` when it varied, the `account` by its `.env` key name or `none`, and `earlier`);
- `cross-platform` (required for `bug`): the product's client platforms and, for each one other than the defect's, its check, as [`baseline-reproduction.md`](../achilles-orchestrator/references/baseline-reproduction.md) §"Other platforms: where else it happens" defines it;
- `baseline` (required for `bug` and `real-in-source`): `result`, `origin`, `method`, `platform`, `change-build` and `main-build` (records, not free text: §"The main build"), `target-mismatch`, `outside-git`, `main-commit`, `main-commit-date`, `main-commit-source`, `main-verified`, `drift`, `tip-overlap`, `merge-base-build`, `criterion`, `criterion-reading`, `not-the-goal`, `signature-match`, `signature-diff`, `claim-reproduced`, `attempts`, `observed`, `identified-by`, `goal`, `restored` and `install-grant` on a device, `reason`, `evidence`, as [`baseline-reproduction.md`](../achilles-orchestrator/references/baseline-reproduction.md) §"The record" defines them;
- `root-cause`: one entry per layer, `file:line` or why that source was unavailable;
- `severity`: `level`, one of `critical`, `high`, `medium`, `low`, `info` by the ordered questions of the severity rubric ([`finding-and-ledger-schema.md`](../achilles-orchestrator/references/finding-and-ledger-schema.md) §"Severity rubric (the single authority)"), and the `reason` in a sentence: what is lost, by whom, whether there is a way round. No ranges, no conditions, no other scale;
- `steps`: one action per step for a reader with no context. Every button and menu by its
  visible label, every file by its path, accounts by `.env` key name. No `→` chains, no "as
  above", no shorthand;
- `expected` and `actual` (required for `bug`), `question` (required for `spec-ambiguity`);
- `surface`: `ui`, `api`, `backend` or `data` (required for `bug`);
- `evidence`: the paths of what you captured (required for `bug`; every path must exist);
- `video`: the captioned reproduction MP4 (required for every `bug`; `.webm` is refused), `skipped` under the opt-out, with `video-skipped: "opted out: <reason>"`, or `not-captured` with `video-not-captured` and, for a defect that showed on every attempt, `not-captured-because`;
- `cleanup`: `created` and `deleted`;
- `budget-spent`.

Never put a credential value in the report or the evidence; redact it and say so.
