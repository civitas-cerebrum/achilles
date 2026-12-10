# QA handover convention

The QA stage sits between opening a PR (a **draft**, where the team's `handover.requireDraft` is on) and marking it **ready for review**. Development hands over; QA hands back a verdict on the PR's head commit. The team's own values (tracker, environments, rules, limits) are in [`config/stage.json`](../config/stage.json); this page names them by their keys.

## When

1. The development agent pushes the branch and opens the PR, as a draft where the team asks for one.
2. It hands over at once, with the `__DEV_MOD_TOOL___handover` tool (or the developer types `/__DEV_COMMAND__`).
3. It marks the PR ready for review only after QA **passed on the head commit**. A new push means a new handover.

Marking a PR ready without that pass is warned about (when `handover.readyWarning` is on), never blocked: the developer decides.

## What the handover carries

| Field | Required | Default | Meaning |
| --- | --- | --- | --- |
| `pr` | no | the current branch's PR | Number or URL |
| `ticket` | yes | the first key matching `tracker.keyPattern` in the branch, then the PR title | The ticket under test |
| `criteria` | yes | none | The ticket's acceptance criteria, **verbatim**, read by the development agent (through the tracker's connector, or from the developer when `tracker.kind` is `manual`): they are the oracle, and the QA session has no tracker access |
| `summary` | no | none | The ticket's title and a few lines of its description |
| `env` | no | the developer's setting | One of the ids in `envs`; each says where the PR build runs |
| `risk` | no | none | The areas the developer is unsure about: QA looks harder there |
| `out` | no | nothing | What not to test, and why |

```
/__DEV_COMMAND__ #812 --ticket ABC-1234 --env <env id> --risk "bulk edit, permissions" --out "exports: next PR"
```

`/__DEV_COMMAND__` typed by a person goes through their agent, which reads the ticket and calls the handover tool, so both paths carry the same fields.

A handover is refused, with the reason, when the criteria are missing, the PR does not exist, the local branch has unpushed commits, no ticket is found, the QA workspace is not set, or the chosen env lacks its settings (an app URL; a test account where the env has `needsAccount`).

## What the QA session is told

The brief carries the handover's fields, the chosen environment (its name, description, app URL and notes), the team's test-data rule (`brief.dataRule`), the PR comment limits (`comment.maxQuestions`, `comment.maxWords`), and every team rule in `brief.rules`, verbatim. Fixed for every team: an unreachable environment is BLOCKED, never a verdict; nothing is posted, filed, committed or pushed; credentials are never printed; the run's specs are throwaway until the developer decides.

## What comes back

One message in the developer's session, per run:

- **PASS / FAIL**: the verdict per acceptance criterion with its evidence, confirmed defects, then two questions for the developer: post the drafted PR comment? which automated scenarios to keep?
- **NEEDS CONTEXT**: Achilles' questions; the answers go back with `__DEV_MOD_TOOL___answer` (or `/__DEV_COMMAND__ answer <id> <text>`).
- **BLOCKED**: the environment could not be reached. Never a verdict.

Nothing is posted to GitHub or the tracker without the developer's yes. Nothing is committed or pushed by QA. A run survives closing the session: its outcome is delivered the next time a session opens in the same folder.

## Which tests are kept

Every run's specs are throwaway at first. The agent suggests keeping a scenario when the team's `comment.keepPolicy` holds. **The developer makes the call** (`__DEV_MOD_TOOL___keep`, or `/__DEV_COMMAND__ keep <id> S1,S3`, or `none`); kept specs move into the suite, uncommitted, and the rest is deleted.

## Tickets the developer reported

When `tracker.kind` is `jira` and `tracker.followReported` is on, and the developer set their tracker email and token, the mod reads the open tickets of the `tracker.reportedTypes` they reported in `tracker.project`, every `poll.minutes`. The agent asks once per ticket whether QA should follow it (`__DEV_MOD_TOOL___track`, or `/__DEV_COMMAND__ track <KEY> yes|no`). On yes, each open PR in `code.repos` that names the ticket or one of its subtasks is offered for a handover on every new commit. With a `manual` tracker this is off, and the commands say so.

## Where QA runs

__DEV_MOD_WORKSPACE__ Each run's state is under `<workspace>/.achilles/__DEV_MOD__/<run>/`: `brief.md`, `result.json`, `comment.md` (the PR comment draft), `err.log`.
