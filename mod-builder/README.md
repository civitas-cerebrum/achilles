# Achilles mod builder

Builds a team's own QA mod on the Achilles method. An interview extracts how the team works into one profile file; a build with no AI in it renders that profile into installable Claude Code mods.

| You get | For whom | What it does |
|---|---|---|
| A **QA mod** | QA engineers | Watches the tracker and the pull requests, picks the stage a ticket calls for (pre-work, PR build, re-test, shared environment, sign-off), runs it with Achilles, and sends every comment, ticket and ticket move through one gate. |
| A **developer mod** | Developers | A QA stage between draft PR and ready for review: one command hands the branch to a headless Achilles run, the findings come back as tasks, and the PR leaves draft once the stage passes on the head commit. |

Both are built from the same profile, so they share the team's rules. A team can build one of them or both.

## Install

```
claude plugin marketplace add civitas-cerebrum/achilles
claude plugin install achilles@achilles
claude plugin install achilles-mod-builder@achilles
```

Then, in the repository the team works in, ask: **"build our QA mod"**.

## How it goes

1. **Sweep.** The builder reads what it is allowed to read first (the repository, the CI files, the tracker through its connector, an existing test project) and proposes what it found.
2. **Interview.** Twelve topics, one at a time, at most three questions a turn: the mod, product and journeys, the team and who to tag, the tracker and the ticket journey, code and pull requests, environments, test data, the stages and who owns each, where findings go, reporting and defect templates, posting and following, native platforms. It proposes rather than interrogates, and asks for the story of one recent ticket where a list would miss the real flow.
3. **Play back.** The whole profile is read back as the workflow it describes. Open questions are parked, never guessed.
4. **Build.** `mod-builder build` renders the mods, checks them and runs the generated mod's own tests.
5. **Prove.** One real ticket goes through the built mod before it is handed over.

Every answer lands in `profile.json`. A decision someone makes during the interview is logged with their name and the date. Secrets are never stored: the profile records where a secret lives, not its value.

## What a profile holds

`node scripts/mod-builder.mjs fields` prints the full table: every field, whether it is needed, the question that fills it, where to look before asking, and what it becomes in the mod.

| Topic | Examples |
|---|---|
| Product and journeys | Platforms, the journeys that cost revenue when they break, third parties and their test services, feature flags, metered resources and their budgets |
| Team | Product owner, designer, developers, QA, domain owners; who is tagged about what, and who when unsure; conventions the team has agreed |
| Tracker | Ticket types, the status flow, the fields, whose tickets the mod works on, what the tracker automates |
| Code | Repositories, which have a PR build, branch naming, the draft-first flow, where the test project lives |
| Environments | The PR build, local variants, the shared environment; access, accounts, standing rules; variables and where each is set |
| Test data | The service or recipe, who creates and who cleans up, what is never touched, how third parties are prepared |
| Stages | Who owns pre-work, the PR build, re-tests, the shared run and sign-off; the negative control; what a developer's machine leaves out |
| Routing | What a blocker is; where a finding goes by where it was found and what it touches |
| Reporting | Word, sentence and question limits per surface; the defect templates heading by heading; evidence; what never appears in a post |
| Posting | What is held for a yes and what posts on evidence; the ticket moves the mod may make; what it follows |

## What gets built

```
<out>/
  .claude-plugin/marketplace.json     both mods, installable from one repository
  profile.json                        the source; edit it and build again
  <name>/                             the QA mod
    config/pipeline.json, grants.json   the team's facts, read by the engine
    skills/                             pickup, prework, post, signoff
    reference/                          lifecycle, routing, environments, tracker, questions,
                                        report, defect tickets, test data, product, team conventions
    scripts/                            the engine: stage choice, watcher, outbound gate, onboarding
    hooks/                              commands, tools, the watch loop
    tests/                              the engine's own tests
  <name>-stage/                       the developer mod (mod.devName, when the profile names it)
    config/stage.json                   the team's facts for the handover
    hooks/, scripts/, reference/
```

Building again is safe. What the pipeline learned in the team conventions file is kept: text below its learned marker, and blocks marked as learned under a generated heading. A team's existing conventions file, named in `team.conventionsFile`, is imported once, every entry as written: a section on a topic the build renders joins that section, the rest goes below the marker; a conventions file that is the built file itself is never imported into it. Files a previous build wrote and this one does not are removed, and the same profile always gives the same bytes.

## Commands

| Command | What it does |
|---|---|
| `init <profile>` | A new, empty profile |
| `status <profile> [--topic t]` | Progress per topic and the next thing to ask |
| `set <profile> <path> <value>` / `unset` | Record or clear one answer |
| `rule <profile> --who --text [--topic --date --quote --rule]` | Log a decision someone made; `--rule` cites it where that rule is stated |
| `open <profile> --text` / `--close n` | Park or close an open question |
| `check <profile>` | Everything missing or inconsistent, and the open questions the answers raise (a container type under a tester fence, a ticket type without a template); the build waits for them |
| `machine <profile>` | Read-only: installed plugins and marketplaces, and the setting names (never values) in `~/.config/*/env`; proposes `mod.replaces` and `mod.legacyEnv` rows |
| `preview <profile>` | The files a build would write |
| `build <profile> --out <dir> [--no-tests]` | Render, verify and test the mods |
| `verify <dir>` | Check a built folder again |
| `fields [--topic t]` | The field table |

## What it does not do

- It builds on Achilles and does not replace it: the testing itself (inspection, authoring, review, evidence) is the Achilles method, called through `delegate_qa`.
- Only Jira is watched. With another tracker the mod is driven by naming a ticket, and posts go through that tracker's own connector.
- Pull requests are watched on GitHub only.
- It never stores a secret, and it never posts: a built mod posts, through its own gate, on the machine of the person who installed it.

The contract between the renderers and the engine templates is in [docs/config-contract.md](docs/config-contract.md). A complete fictional profile is in [examples/acme.profile.json](examples/acme.profile.json).
