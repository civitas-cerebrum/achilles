---
name: defect-confirmation
description: Independent reproduction of one suspected defect, loaded by an `achilles-reproducer` dispatch. Decides from the claim, the acceptance criteria, the live application and the source whether the defect is a bug, real only in the source, a spec ambiguity or intended, and returns that verdict as the standard defect evidence the adapter records. Triggers: verify-change step 7a, "is this really a bug", "reproduce this defect", "confirm before filing", any defect that is about to become a sentinel or a ticket.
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
carry the conclusion you are here to test.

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
   ✗ DEFECT REPRODUCED. Record it, then check the manifest (`status: "ok"`, the expectations,
   `closing.verdict`, `decoded: true`), run `npx --no-install achilles-video --verify <run dir>/<defect-id>.mp4`, then watch it:
   `npx --no-install achilles-watch <run dir>/<defect-id>.mp4 --by reproducer --steps <your defect-repro block as JSON>`,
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
   evidence page. When your brief carries `Evidence video: off (<reason>)`, or the environment has
   `ACHILLES_EVIDENCE_VIDEO=off`, record nothing and return `video: skipped` with
   `video-skipped: "opted out: <reason>"`.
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

A `bug` without reproduction evidence is not recorded: every defect report needs it, and its captioned MP4 (or the opt-out's `video: skipped`).

Never call something a `bug` from the source alone, and never upgrade `real-in-source` because
the code reading is convincing.

## The standard defect evidence (your return)

Write your report to the path in your brief. It ends with one fenced `json` block that validates
against [`schemas/subagent-returns/defect-repro.schema.json`](../../schemas/subagent-returns/defect-repro.schema.json).
That block is the standard defect evidence: the harness records it as the confirmation of this
defect, and sign-off and defect filing read it. Without it the defect counts as unconfirmed.

The block carries:

- `handover` (`role: reproducer`, `status: verdict-reached` or `blocked`, `next-action`);
- `ticket` (the ticket key under test) and `defect-id` (`<TICKET>-D<n>`, from the brief);
- `verdict`;
- `reproduction` (`attempts`, `observed`, and `varied` when it varied);
- `root-cause`: one entry per layer, `file:line` or why that source was unavailable;
- `severity`: `level`, one of `critical`, `high`, `medium`, `low`, `info` by the ordered questions of the severity rubric ([`finding-and-ledger-schema.md`](../achilles-orchestrator/references/finding-and-ledger-schema.md) §"Severity rubric (the single authority)"), and the `reason` in a sentence: what is lost, by whom, whether there is a way round. No ranges, no conditions, no other scale;
- `steps`: one action per step for a reader with no context. Every button and menu by its
  visible label, every file by its path, accounts by `.env` key name. No `→` chains, no "as
  above", no shorthand;
- `expected` and `actual` (required for `bug`), `question` (required for `spec-ambiguity`);
- `surface`: `ui`, `api`, `backend` or `data` (required for `bug`);
- `evidence`: the paths of what you captured (required for `bug`; every path must exist);
- `video`: the captioned reproduction MP4 (required for every `bug`; `.webm` is refused), or `skipped` under the opt-out, with `video-skipped: "opted out: <reason>"`;
- `cleanup`: `created` and `deleted`;
- `budget-spent`.

Never put a credential value in the report or the evidence; redact it and say so.
