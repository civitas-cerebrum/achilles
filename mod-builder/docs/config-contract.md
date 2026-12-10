# The generated mod's config contract

The builder renders a profile into a mod. The mod's engine reads two files, `config/pipeline.json` and `config/grants.json`, and nothing else about the team; both mods' onboarding scripts read `config/onboard.json`. This page is the contract between the renderer (`scripts/lib/render/config.mjs`) and the engine templates (`templates/qa/scripts/**`, `templates/dev/**`). Change one side only together with the other.

## Template tokens

Engine templates are copied file by file: `templates/shared/**` into both mods, then `templates/qa/**` or `templates/dev/**` (a role's own file wins). These tokens are replaced in file contents (never in file names):

| Token | Example | Meaning |
| --- | --- | --- |
| `__MOD__` | `acme-qa` | The mod's plugin name, kebab case; also the state directory `.achilles/__MOD__/` and the slash command |
| `__MOD_ENV__` | `ACME_QA` | Prefix of the machine's own settings (`ACME_QA_WORKSPACE`, `ACME_QA_TESTER`, …) |
| `__MOD_TOOL__` | `acme_qa` | Prefix of the tools the hook module registers (`acme_qa_start`, `acme_qa_test`) |
| `__MOD_TITLE__` | `Acme QA` | Human title |
| `__DEV_MOD__`, `__DEV_MOD_ENV__`, `__DEV_MOD_TOOL__`, `__DEV_MOD_TITLE__` | `acme-qa-stage` … | The same four for the developer mod |
| `__DEV_COMMAND__` | `qa` | The developer mod's slash command |
| `__MOD_SHARED_ENV__` | `the staging environment` | QA templates only: the shared environment's name, in prose and tool descriptions |

## Machine roles

Two roles: `qa` (the QA engineer's machine, the QA mod) and `dev` (a developer's machine, the developer mod). A stage owner is `qa`, `dev`, `any`, or `null` (the stage is off).

## Stages and environments

| Stage id | What | Env id |
| --- | --- | --- |
| `prework` | Read a refined ticket; criteria as observable statements, gaps, scenarios, test-data recipe, questions | none |
| `pr` | Test the PR build before review | `pr` |
| `pr-fix` | Re-test after a failing `pr` run, or a rework item's PR | `pr` |
| `shared` | Confirm on the shared post-merge environment | `shared` |
| `shared-fix` | A rework item confirmed on the shared environment | `shared` |
| `signoff` | Proofs, then the granted ticket move | none |
| `ask` | Legacy claim for a reported ticket awaiting yes or no | none |

Env ids are fixed (`pr`, `shared`); their human names come from `envs.<id>.name`.

## `config/pipeline.json`

```jsonc
{
  "mod": { "name": "acme-qa", "envPrefix": "ACME_QA", "role": "qa", "title": "Acme QA",
           "legacyEnv": { "LEDGER_QA_JIRA_EMAIL": "TRACKER_EMAIL" } },   // setting names an earlier pipeline used → the name read now; {} for none
  "tracker": {
    "kind": "jira",                       // "jira" (watchers implemented) | "manual" (no watcher: targeted claims only)
    "label": "Jira",                      // how prose and messages name the tracker
    "connector": "atlassian",             // case-insensitive pattern of the MCP server names that reach the tracker; null: not checked. Default: "atlassian" for jira, else null
    "site": "acme.atlassian.net",
    "project": "ACM",
    "keyPattern": "^[A-Z][A-Z0-9]+-\\d+$",
    "model": "split",                     // "split": tested parent + work items under it | "flat": the ticket carries its own PR
    "types": {
      "tested": ["Story", "Bug"],         // tickets whose acceptance criteria are tested
      "work": ["Task"],                   // split only: the items developers branch from; [] in flat
      "rework": "Rework",                 // the work type a defect found after merge becomes; null: none
      "bug": "Bug",                       // the type of a defect filed under a tested ticket; the poll follows its status (childEventsQuery), the work list does not (childrenQuery); null: none
      "container": "Epic"                 // a Tester on a container is inherited by its tested tickets; null: off (the profile's "none")
    },
    "fields": { "tester": "customfield_10040", "team": "customfield_10041", "readiness": "customfield_10042" },  // each may be null
    "teamId": "…",                        // value of fields.team for this team; null when fields.team is null
    "readyValue": "Ready",                // value of fields.readiness that starts prework; null: prework starts at statuses.development[0]
    "statuses": {
      "development": ["In development", "In code review"],   // a work item (flat: the ticket) is being built
      "merged": ["In trunk", "In production", "Closed"],     // its change is on the shared environment or later
      "test": "In test",                  // the tested ticket waits for QA; may be null (then signoff triggers on all work items merged)
      "tested": "Tested",                 // where signoff moves it; null: no move
      "ignored": ["Closed", "In production"]
    }
  },
  "code": {
    "host": "github",                     // "github" (gh CLI) | "manual"
    "repos": ["acme/web", "acme/api"],
    "prBuildRepos": ["acme/web"]          // repos whose PR build can be tested before merge; others get their first test on shared
  },
  "envs": { "pr": { "name": "local sandbox" }, "shared": { "name": "staging" } },
  "fence": { "by": "tester-field", "tester": null, "assignee": null, "exclude": [] },   // by: "tester-field" | "team" | "project"; tester/assignee/exclude are filled per machine from the env file
  "stageOwners": { "prework": "qa", "pr": "dev", "pr-fix": "dev", "shared": "qa", "shared-fix": "qa", "signoff": "qa", "ask": "any" },
  "follow": { "reported": true, "headsUp": true, "replies": true, "mentions": true },   // mentions: posting.follow.mentions, else the replies answer
  "writes": { "qa": ["pr-comment", "ticket-comment", "ticket", "attachment", "transition"], "dev": ["pr-comment"] },
  "poll": { "minutes": 20 },
  "listener": { "port": 17091 },
  "posting": { "mode": "confirm" },       // "confirm" | "auto"
  "outbound": {
    "unreadablePaths": ["/Users/", "/home/", "~/", "file://", "C:\\", ".achilles/"],   // always the machine-local six first, then the fragments in reporting.unreadablePaths
    "refuseAutomationTalk": true,
    "brevity": {
      "ticket-comment": { "maxWords": 180, "maxParagraphWords": 60, "maxSentenceWords": 30, "maxQuestions": 4 },
      "pr-comment": { "maxWords": 150, "maxParagraphWords": 60, "maxSentenceWords": 30, "maxQuestions": 3 }
    },
    "templates": {                        // keyed by issue type; a type without an entry is not shape-checked
      "Bug": {
        "required": ["Summary", "Environment", "Evidence"],
        "allowed": ["Summary", "Steps to reproduce", "Environment", "Actual result", "Expected result", "Evidence", "Open questions", "Notes"],
        "maxWords": 300,                  // null: no cap
        "summaryHeading": "Summary",      // null: none
        "summaryMaxWords": 25,
        "noCodeIdentifiers": true         // product audience: no code blocks, endpoints, file paths, function names
      }
    }
  },
  "signoff": { "minReceiptScore": 13 }    // the sign-off receipt's total must reach this (>=)
}
```

Outbound kinds are `pr-comment`, `ticket-comment`, `ticket` (a new ticket; shape-checked with `--type <issue type>`), `attachment`, `transition`.

## `config/grants.json`

```json
{
  "note": "The only ticket moves the mod may make. Delete a line to revoke it.",
  "transitions": [
    { "issueTypes": ["Story", "Bug"], "from": "In test", "to": "Tested", "transition": "Approved" }
  ]
}
```

## The machine's own settings

`~/.config/__MOD__/env`, readable only by its owner, or the same names in the environment:

| Name | Meaning |
| --- | --- |
| `__MOD_ENV___WORKSPACE` | The test project checkout this machine tests from |
| `__MOD_ENV___TESTER` | The person's tracker account id (required when `fence.by` is `tester-field`) |
| `__MOD_ENV___ASSIGNEE`, `__MOD_ENV___EXCLUDE` | Optional fence filters |
| `__MOD_ENV___WEBHOOK_PATH`, `__MOD_ENV___WEBHOOK_TOKEN` | Optional webhook listener |
| `TRACKER_EMAIL`, `TRACKER_API_TOKEN` or `TRACKER_API_TOKEN_FILE` | The person's own tracker token, for the watchers |
| `__MOD_ENV___ENV` | Optional: another path for the env file itself (environment only) |
| `__MOD_ENV___CONFIG_DIR` | Optional: read `pipeline.json` and `grants.json` from this directory instead of the mod's `config/` (tests, trials; environment or env file) |

A name in `mod.legacyEnv` is read as its new name while the new name is unset (`migrateEnv`); `loadConfig` returns the old names it used as `legacyNames`, `doctor` prints a `settings` line naming them, and `onboard.mjs` (first run or `--update`) rewrites them in the file.

## `config/onboard.json` (both mods)

What the onboarding scripts check and install; the engine never reads it.

```jsonc
{
  "minClaudeCode": "2.1.292",              // mod.minClaudeCode; older Claude Code fails the prerequisites
  "achilles": { "name": "achilles", "repo": "civitas-cerebrum/achilles" },   // the only accepted Achilles source; another is replaced on a yes
  "marketplace": { "name": "acme-qa", "repo": "acme/qa-mods" },   // the marketplace's name (mod.name) and where it lives (mod.marketplace; null: the checkout the script runs from)
  "replaces": [                           // mod.replaces rows of this mod's role: earlier plugins onboarding moves a machine off
    { "plugin": "ledger-qa-stage@ledger-pilot", "settings": { "jiraEmail": "trackerEmail" },   // its id; saved settings → the names read now
      "state": { "from": ".achilles/ledger-stage", "to": ".achilles/acme-qa-stage" } }      // where its run state stays, and this mod's; null: none named
  ],
  "connector": { "pattern": "atlassian", "name": "Atlassian" },   // the tracker's MCP server, checked and offered a sign-in; null: not checked
  "token": { "url": "https://…", "where": "…" },   // where a tracker API token is made; null for a manual tracker
  "access": ["acme/web", "acme/api"],     // one gh access line each: code.repos (developer: plus the marketplace and the clone source)
  "testProject": {
    "name": "acme/e2e", "dirName": "e2e",  // code.tests.project and the folder name searched first (code.tests.dirName, default its last segment)
    "clone": { "repo": "acme/quality", "submodule": "e2e", "into": "~/code/acme-quality" },   // code.tests.clone*; null: not offered
    "temporary": "…"                     // code.tests.temporary; null when permanent
  },
  "productRepos": ["acme/web"],
  "accounts": { "local": "…" }           // per PR env id with needsAccount: which account to use
}
```

Onboarding installs `<mod>@<marketplace.name>` from `marketplace.repo` (or `--source`). It first reads the repository's `.claude-plugin/marketplace.json` (`gh api`); when that does not list this mod under that marketplace name, it says so and installs from the checkout it runs from, whose `marketplace.json` must carry the same name. A marketplace of that name already pointing at another source is replaced only on a yes, and the mod is then installed again. Each `replaces` entry that is installed, or has saved settings (the developer mod: `claude plugin configure <id> --json`; the QA mod: `~/.config/<its name>/env`), is offered a move on a yes: the plugin is uninstalled, its settings fill what this mod has not saved yet, under their new names, and its run state is named, never moved or deleted. A secure-storage value cannot be read back and is asked again.

## Engine CLI

`scripts/qa.mjs` in the QA mod. Commands: `doctor`, `watch [--once]`, `next [--wait]`, `done --outcome pass|fail|blocked [--run] [--fixed]`, `status`, `emit <KEY>`, `test <KEY>`, `reported`, `track <KEY> yes|no`, `check-post --kind <k> --file <f> [--type --from --to]`, `record fixed|answered|write|move`, `signoff-check <KEY>`, `attach <KEY> <files…>`.

A claim (stdout of `next` and `test`) carries `stage`, `ticket`, `subtask` (the work item; equals `ticket` in the flat model for stages with an env, else `null`), `env` (`pr`, `shared` or absent), `pr`, `late`, `firstTest`, `targeted`, `summary` (`{ ticket, subtask }`; `null` when the tracker was not read, as with `manual`), and `warning` on a targeted claim whose change may not be on the shared environment.

`next` prints one of: a claim; `{ resume: true, …claim }` (one is in flight); a notice shown once per event and never claimed: `{ headsup: "in-test", key, status }` (a ticket entered `statuses.test`, `follow.headsUp`), `{ reply: KEY, id, author, excerpt, mention }` (`follow.replies`, `follow.mentions`), `{ notice: "pr", key, pr, hint }` (a PR seen while the tracker is `manual`); or `{ idle: true, read, manual? }`.

Stage rules the config cannot show: a stage missing from `stageOwners` is off, like `null`. Flat `shared-fix` fires on a tracker status event (poll or webhook) for the ticket, dated after its failed shared run, while it is in a merged or test status. A passing `signoff` is not repeated until a newer shared run (matters when `statuses.tested` is null). `done --outcome blocked` re-queues nothing: a blocked run is retried on the ticket's next event.

State lives under `<workspace>/.achilles/__MOD__/`.

## `config/stage.json` (developer mod)

The developer mod (`templates/dev/**`) reads its team facts from this one file, and its developer's own values from the plugin's `userConfig`. Its name, title, slash command and tool prefix are not in the file: they arrive as the `__DEV_MOD__`, `__DEV_MOD_TITLE__`, `__DEV_COMMAND__` and `__DEV_MOD_TOOL__` tokens (`__DEV_MOD_ENV__` prefixes the child-session marker `__DEV_MOD_ENV___CHILD`). The mod checks the file at session start (`checkStage` in `hooks/lib.ts`) and, when it is missing or wrong, registers only the command, which answers with the problem.

```jsonc
{
  "tracker": {
    "kind": "jira",                       // "jira" | "manual" (manual: the developer pastes criteria; reported-ticket following is off)
    "label": "Jira",                      // how prose names the tracker ("the team board" for a manual one)
    "site": "acme.atlassian.net",         // jira: REST host for following reported tickets; null for manual
    "project": "ACM",                     // jira: the project the reported-ticket search covers; null for manual
    "keyPattern": "^[A-Z][A-Z0-9]+-\\d+$",// regex source; a leading ^ and trailing $ are dropped, matched with \b on upper-cased branch/title text
    "reportedTypes": ["Story", "Bug"],    // issue types followed when the developer reported them
    "followReported": true                // off: no reported-ticket following even with a jira tracker
  },
  "code": { "host": "github", "repos": ["acme/web", "acme/api"] },   // repos the doctor checks and whose open PRs are matched to followed tickets
  "envs": [                               // where a PR build can run; at least one
    {
      "id": "local",                      // the value of the env setting and of --env
      "name": "Local stack",
      "description": "the e2e stack on your machine with the PR branch built",
      "appUrl": "https://app.acme.localhost:8443",   // default; the developer's appUrl setting replaces it for their own env
      "needsAccount": false,              // true: the developer supplies testEmail/testPassword, passed to QA as QA_TEST_EMAIL/QA_TEST_PASSWORD
      "notes": ["The run creates its own accounts."]   // sentences the brief and the doctor carry verbatim
    },
    { "id": "shared-backend", "name": "Local frontend on staging", "description": "your frontend dev server against the staging backend",
      "appUrl": "https://localhost:4200", "needsAccount": true, "notes": ["Needs the VPN."] }
  ],
  "defaultEnv": "local",                  // one of envs[].id
  "workspace": {
    "note": "QA runs headless in the acme-tests checkout, and kept specs land there, not in the product repo.",   // shown in the brief, the pane, setup and the doctor; "" for none
    "inRepo": false,                      // true: QA runs in the developer's product repo; an empty workspace setting means the session's git root
    "specStyle": "Steps-only bodies, the shared fixtures.",  // how a kept spec is written there, for the keep step; "" for none
    "temporary": "…",                     // optional, code.tests.temporary: the note then starts "Temporary arrangement, until …:" and setup says the convention stays
    "setup": "clone acme/quality with its e2e submodule (…), then set workspace in /config"   // optional: the doctor's fix when the workspace is missing
  },
  "brief": {
    "rules": [                            // every rule goes into the QA brief verbatim as "- <title>: <text>"; the mod knows none by name
      { "id": "no-video", "title": "Developer machine", "text": "Record no videos; screenshots and traces are the evidence." },
      { "id": "reuse-first", "title": "Reuse first", "text": "Run the tests already written for this ticket's journey before writing new ones." }
    ],
    "dataRule": "Each run creates the data it needs and owns it."   // "- Test data: …" in the brief; "" for none
  },
  "comment": {
    "maxQuestions": 3, "maxWords": 150,   // limits of the drafted PR comment, stated in the brief
    "keepPolicy": "its failure would hurt users critically or cost revenue, or the ticket asks for the test."   // when a scenario is suggested for keeping
  },
  "handover": {
    "requireDraft": true,                 // the convention is a draft PR until QA passes: reminders and setup say so; a non-draft PR is still tested, marked "QA came late"
    "readyWarning": true                  // warn after `gh pr ready` without a QA pass on the head commit
  },
  "poll": { "minutes": 10 }               // how often reported tickets are read
}
```

The renderer derives it from the profile: `tracker.*` from the profile's tracker, `followReported` false whenever `kind` is `manual`; `code.repos` from `code.repos`; `envs`/`defaultEnv` from the profile's PR-build environments.

### Plugin `userConfig` (developer mod)

The renderer writes these into `.claude-plugin/plugin.json` (with `"types": "./types/index.d.ts"`):

| Key | Type | Title | Description | Sensitive | Default | Derived from `stage.json` |
| --- | --- | --- | --- | --- | --- | --- |
| `workspace` | string | QA workspace | Absolute path of the checkout QA runs in; `workspace.note` appended. With `inRepo`: "Empty: QA runs in the repository you work in." | no | `""` | description from `workspace` |
| `env` | string | Where the PR build runs | One line per env: `<id>: <description>` | no | `defaultEnv` | `options` = `envs[].id`; description from `envs` |
| `appUrl` | string | App URL of the PR build | Where the browser opens your PR build; empty uses your env's default | no | `""` | (defaults per env live in `envs[].appUrl`) |
| `testEmail` | string | Test account email | Needed for `<names of envs with needsAccount>`: a test account of your own | no | `""` | omit with the password when no env has `needsAccount` |
| `testPassword` | string | Test account password | Kept in secure storage; handed to the QA session as an environment variable and never printed | yes | `""` | as `testEmail` |
| `trackerEmail` | string | `<label>` email | Optional: your `<label>` email, to follow the tickets you reported; QA asks once per ticket whether to test it | no | `""` | omit with the token unless `kind` is `jira` and `followReported` |
| `trackerToken` | string | `<label>` API token | Optional, with the email: your own API token; kept in secure storage, used only to read the tickets you reported | yes | `""` | as `trackerEmail` |

The mod reads exactly these key names; an omitted key reads as empty.
