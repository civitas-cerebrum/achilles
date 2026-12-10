# Interview guide

One section per topic of the profile, in the order the session takes them. Each says what the answers are for, where to look before asking, how to open, what to probe, and where teams usually have a gap. The exact fields and their shapes come from `mod-builder fields --topic <id>`; this guide is about how to get good answers. The last section says where a fact goes when no field is named for it.

A topic is done when its required fields are saved, its open questions (`questions` in `MB status`) are settled with the person, the person has heard your summary of it, and nothing in it contradicts an earlier topic.

Pacing: at most three open questions a turn. A proposed table for the person to confirm or correct (a status flow, the environments, a who-answers table) may come in the same turn; it is not counted as a question.

## 1. The mod (`mod`)

**For:** the plugin's name and command, and which mods are built at all.

**Open with:** "Who will run this: you as QA, your developers before review, or both?" Then the name.

**Then read the machine:** `MB machine <profile>` as soon as `mod.name` is set. It reads, without changing anything, the installed plugins and marketplaces and the setting names (never values) in every `~/.config/*/env`, and proposes `mod.replaces` and `mod.legacyEnv` rows. Put the proposal to the person for a yes: "This machine runs `<plugin@marketplace>`; the new mod replaces it and carries over these settings. Right?" Record what they confirm, drop what they do not. The person is never asked for a setting name, a plugin id or a marketplace name: they cannot know the new names, and the old ones are on disk. Run it on a machine where the earlier set-up is installed; when that is not this one, say so and park the rows.

**Probe:**
- If QA only: who tests a pull request before it merges today? If nobody, the PR stages are simply off; do not sell a developer mod they did not ask for.
- If both: are developers willing to wait for a verdict before marking a PR ready? The developer mod warns, it never blocks; say so.
- Where will the mod live so the team can install it? An organisation repository is the usual answer.
- Which Claude Code version is the oldest the mods may run on (`mod.minClaudeCode`)? Take the version of the person's own install unless they know of a floor; onboarding refuses anything older.
- When both mods are built, the developer mod's name (`mod.devName`): propose the derived `<name>-stage` and record what the person settles on. The play-back names it.
- Earlier plugins (`mod.replaces`) and old setting names (`mod.legacyEnv`) come from `MB machine`, above. `state` (the earlier plugin's folder under `.achilles/`) is read from its engine, not asked. An earlier mod with this mod's own id is not a `mod.replaces` row: onboarding replaces it in place, and its settings file is this mod's own, so its old names carry over through `mod.legacyEnv`, which `MB machine` proposes.

**Gap to expect:** a name that collides with an existing command. Check the commands the session already has.

## 2. Product and journeys (`product`)

**For:** the product reference every brief links, which existing tests a regression pass picks, and which scenarios are worth keeping.

**Look first:** the readme, the app's navigation, an existing journey map, the test suite's folders.

**Open with:** "If one thing in the product broke tonight, which would hurt most tomorrow morning?" Then build the journey list outward from that answer.

**Probe:**
- For each journey: does a failure cost money, lock a user out, or only annoy? That is the priority and the revenue mark.
- Platforms: is "mobile" a phone-sized browser, or a native app? They are different things here: the first is a viewport of the web suite, the second needs the native-apps topic.
- Third parties: which have a test service, and is it reliable enough to depend on in a nightly run? Who is the person who knows each? What state would a test prepare instead of calling it (a signed request, a payment event)? Those become the examples every brief carries.
- Flags: which system, and where does a ticket say which flag it sits behind (a Rollout section, the PR)? Can a test switch a flag for one account? If work ships behind flags, propose the flag-off regression and explain it: the flow customers keep until the flag goes on is proven unchanged on every run.
- Anything metered: AI calls, text messages, paid lookups. What may one run spend?

**Gap to expect:** no journey map. Five to twelve named journeys from the person's head are enough to build; Achilles' journey mapping can produce the full map later, and the profile then points at it.

## 3. Team (`team`)

**For:** the who-answers table, the conventions file, and every tag on every question the mod asks.

**Look first:** assignees, reporters and commenters on recent tickets; who answered QA's questions in the past.

**Open with:** "When you have a question about how something should look, who do you ask? And about what it should do?"

**Probe:**
- Roles: one role per person. Someone who sets how QA works or makes team rulings without a product, design or development role is `lead`; put what they do in their own words in `about`. Never guess a title the person did not give.
- The mismatch case: the spec says one thing, the design another, the build a third. Who is told? The careful default is everyone involved.
- Domains with an owner: payments, permissions, an integration, a legacy area. Each becomes a tagging row.
- Who should never be tagged for routine questions (a head of product, a client)?
- Conventions: "What do new testers always report as a bug that is not one?" Each answer is a convention, with who decided it. Read recent ticket comments for answers the team already gave; those are conventions too.
- An existing conventions file (from an earlier QA set-up or a wiki export): record its path as `team.conventionsFile`. The build imports it once, every bullet as written: a section on a topic the build already renders (its who-to-tag table, say) joins that section, its table rows turned into bullets and any row the generated table carries dropped; every other section goes below the learned marker. From then on the built file is where the team's conventions live. Do not retype it into `team.conventions`. Before the build, read its who-to-tag lines against `team.tagging`: a fact the file has and the profile lacks (a second person for one kind of question) becomes its own tagging row, so the two never disagree.
- "The developer": who exactly is tagged for an implementation question (the work item's assignee, else the ticket's)? That is `team.developerResolution`.
- Rulings: log each with the person's name in the text (never "me": the check refuses it), their own words as `--quote`, and the rule it settles as `--rule` (a brief rule id, or `blocker`, `tagging`, `posting`, `brevity`, `follow`, `replies`). It is then cited, with the quote, wherever that rule is stated.

**Gap to expect:** roles nobody holds (no designer, a product owner shared with another team). Record who answers in practice, by name.

## 4. Ticket journey (`tracker`)

**For:** stage choice. This topic decides what the mod does and when, so it deserves the most care.

**Look first:** the project's issue types and workflow, and the full history of two finished tickets: every status, who moved it, what was linked.

**Open with:** a ticket's story, before any single question. With the tracker readable, tell the history you read: "This one went Open, In development, In test, Tested, Closed, and its code lived on two tasks under it. Is that the normal shape?" Without it, ask for one: "Take one ticket QA tested recently, start to finish: its type, its statuses in order, where the code lived, and what happened when QA found a defect." One story settles the model, the types, both flows and the rework path; ask afterwards only what it left open, and play the status flow back as a table to confirm.

**Probe:**
- **Flat or split.** Where are the acceptance criteria, and what is the branch named after? If criteria sit on a story and the branch is named after a task under it, the model is split.
- **Ready.** How does anyone know a ticket is refined: a field, a status, a label, a meeting? That is the pre-work trigger. If there is no signal, pre-work starts when development starts.
- **Merged.** Which status means "this is on the shared environment now"? Who or what sets it: a person, or the merge itself?
- **Waiting for QA and passed.** Is there a column for it? What exactly does moving a ticket to "passed" promise the rest of the team?
- **Rework.** When QA finds a defect in a merged ticket, what is created, under what, and what happens to the parent? Ask what the tracker does by itself: automations that reopen, reassign or reprioritise must be known so the mod never fights them.
- **Ticket keys.** Record an example key as the person writes it (`ABC-123`); `set` stores an anchored pattern of its shape and shows two keys it matches. Read them back. The project's own prefix is fixed in the pattern only when the person asks for it (then record the pattern itself).
- **Whose tickets.** Is there a tester field? With more than one QA engineer the fence must be per person, or two pipelines claim the same ticket.
- **Container.** With the fence on the tester field, ask it directly: "When a ticket has no tester of its own, does it take the tester of its parent container, an epic say?" Record the container's issue type, or `none`. Until it is answered the check holds it as an open question.
- **Left alone.** Which statuses and issue types should the mod ignore completely?
- **Other facts.** A field nobody reads yet, the values of the readiness field, a board quirk: `tracker.notes`, one line each.

**Gap to expect:** a tracker the builder does not watch. Say so plainly: the mod is then driven by naming a ticket, and everything else still applies.

## 5. Development workflow (`code`)

**For:** matching a pull request to a ticket, the negative control, where the developer stage sits, and where test code lives.

**Look first:** remotes, branch names, the PR template, branch protection, CI workflows, agent instruction files.

**Open with:** what you read. "Branches look like `abc-123-short-name` and PRs start as drafts. Right?"

**Probe:**
- Per repository: can its pull-request build be run and tested before merge? A backend without a preview gets its first test after merge; the mod needs to know which is which.
- What must be true before a merge, and who can waive it?
- Where do end-to-end tests live, and who commits them? If the person commits, the mod never does.
- How do developers work with agents: an instructions file, a PR skill, a command? The developer mod's setup proposes its hand-over lines there, so it must know the place.
- How is a test written in the test project (its step style, its fixtures)? Read three specs and propose it; a kept test must read like the rest.
- When a machine has no checkout of the test project, what should onboarding do? Record the folder's usual name (`code.tests.dirName`), the repository to clone (`code.tests.cloneRepo`), the path inside it when the test project is a submodule (`code.tests.cloneSubmodule`) and the default place to clone to (`code.tests.cloneInto`).
- Is running QA from that project a temporary arrangement (`code.tests.temporary`)? If so, until what; the developer mod then says so and says the hand-over stays the same afterwards.
- What on a tester's machine must the mod never touch: their own uncommitted specs, local tool folders, containers?

**Gap to expect:** tests in a separate project the developers do not have checked out. The developer mod's onboarding finds or asks for it; record its repository.

## 6. Environments and variables (`environments`, `variables`)

**For:** the environment slice every brief carries, the developer's choice of where a PR build runs, and onboarding checks.

**Look first:** environment example files, compose files, deploy config, the test project's config.

**Open with:** "Where can I see a change before it merges? And after?"

**Probe, per environment:**
- How is it reached: a VPN, a certificate, an allow-list? An unreachable environment is reported as blocked, never as a verdict; the person should hear that.
- Whose machine uses it, and can two people use it at once without stepping on each other?
- Which account does a run use? A shared account across machines is the classic source of flaky verdicts; propose one account per person or per run.
- Rules that sound odd but are real: a switch that locks for an hour, an account nobody may touch, a nightly reset.
- Settings: names and where they live only. Never a value.

**Gap to expect:** no way to test before merge. Then the PR stages are off, and the first test is on the shared environment.

## 7. Test data (`testData`)

**For:** the data rule in every brief, the pre-work recipe, clean-up, and the standing "never" list.

**Look first:** seed scripts, factories, fixtures, a data service, how existing tests log in.

**Open with:** "When a test needs a customer with three invoices, where do they come from today?"

**Probe:**
- Per run or shared: does a scenario own its data, or lean on what happens to exist? The method's position is that a scenario owns its data; ask what stops that here, and record the stopper as an open question if there is one.
- Clean-up: who removes what, and when? What happens to data from a failed run?
- Leftovers: may the mod remove debris from earlier runs without asking, and what must it check first (that no running test owns it)?
- Never: accounts that must not be used, switches that must not be flipped, real people who must not be emailed.
- Third parties: the careful default is that only a test of the integration itself calls a third-party test service, and every other test gets that state prepared or mocked. Ask whether the team can prepare such state today; if not, the mod records each missing capability as a request instead of calling the real thing.
- Portability: must the same test run everywhere with one switch changed? If yes, which setting is the switch, which kinds of ids tend to get hard-coded (read the specs for literal ids), no skip per environment.

**Gap to expect:** "we clean up by hand sometimes". Record it as it is, and park a question on who owns clean-up.

## 8. Stages and owners (`stages`)

**For:** which machine runs each stage, and the rules every run carries.

**Open with:** a picture of the six stages against their ticket journey, as a table to confirm, using their status names: pre-work when a ticket is ready; the PR build tested before review; a fix re-tested on the PR; confirmation after merge; a rework confirmed; sign-off. "Which of these do you want, and who should run each?"

**Probe:**
- Pre-work: would the product owner welcome questions at refinement, or is that too early for this team?
- PR stages on a developer's machine: lean by default (screenshots and traces, no video, no ticket comment), since the developer is waiting.
- The negative control: can the build before the change be run, to show the test fails without the fix? Usually the merge-base on a PR; often impossible after merge. Record both cases honestly.
- Reuse first: existing tests that answer a criterion run before anything new is written. Almost every team wants it.
- Keeping tests: who decides which tests written for a ticket stay in the suite, and by what rule? The careful default: keep what guards revenue or access, or what the ticket asks for.
- Browsers and viewports a verdict must cover.
- Pre-work: may it look at the current UI, and where (an environment and an account, read-only)?
- Additions to a brief rule: the command that lists existing tests, a sentinel tag, where each kind of test must be strongest. Each is one `stages.briefDetail` line naming the rule; it reaches the QA and the developer brief alike, so it must make sense without the reference files.
- What starts each stage: see the last section. The triggers follow from the tracker statuses and the developer's hand-over; play them back, do not record them.

**Gap to expect:** a stage owned by a role the mod is not built for. The check refuses it; either add the role or switch the stage off.

## 9. Findings routing (`routing`)

**For:** the routing table, which overrides Achilles' default for this team.

**Open with a story:** "Tell me about the last bug found after a merge. Where was it written down? What happened to the ticket?"

**Probe, one row at a time:**
- Found on the PR, inside the change. (Usually a PR comment.)
- Found on the PR, outside the change. (A comment marked as outside, or a ticket?)
- Found after merge, inside the feature. (A rework under the ticket?)
- Found after merge, outside the feature. (A standalone bug, linked?)
- A spec ambiguity. (A question, never a ticket.) Rows that match an Achilles verdict (`spec-ambiguity`, `real-in-source`) name it in `verdict`, so the routing table uses the label the hand-back uses.
- **Blocker.** What actually holds a ticket back? The careful definition: only a defect that stops the user from going on with the journey. Everything else is filed and listed as a known issue.
- Severity and priority: QA usually proposes a severity and leaves priority to a human.

**Gap to expect:** "it depends who finds it". Push for the rule; a table with "it depends" in it produces arguments on every ticket.

## 10. Reports and templates (`reporting`)

**For:** the defect-tickets reference, the report shape, and the gate that checks every draft.

**Look first:** issue templates, a ticket-writing skill, three well-written recent bugs and one rework. For every type, propose the headings from what you read; do not infer which are required.

**Open with:** "Show me a bug report you were glad to receive."

**Probe:**
- Which types: one template for every ticket type the mod files or developers file under the tested ticket (the defect type, the rework type, each work type). Read the team's template for each (or two real tickets of the type) and propose its headings from it.
- Per template, two questions, asked apart. "Which headings must a ticket of this type have, so that the mod refuses to file it without them?" (`required`). "Which may it have?" (`allowed`, the required ones included). A heading marked "only if …" is allowed, not required. Then who reads it, any word cap, and the title. A bug read by product people carries no code identifiers; the technical analysis goes on the work item or the PR.
- Per heading: what should QA put there (`mapping`, rows of `{ "heading", "content" }`)? That mapping is what makes a generated ticket read like one of theirs. A cap on one heading ("at most 60 words", "six steps at most") goes at the start of that heading's content. Where code identifiers are banned, what is still allowed (quoted UI text, a flag key)?
- A type the person says has no template: record it in `reporting.noTemplate`. A work or rework type with neither is an open question in the check, so no type is left silently unchecked.
- Length: comments a reader finishes in under a minute. Bring the defaults (180 words for a ticket comment, 150 for a PR comment, four and three questions) and ask whether theirs should be tighter.
- Questions: explain the four priorities. Only critical and high questions are asked; medium ones become notes for the developer; low ones plain notes. Ask whether that matches how much the product owner wants to be asked, and collect one real question per priority from past comments: those examples calibrate every later classification.
- Evidence: what a defect needs, and where it goes so every reader can open it.
- Never: credentials, customer data, local paths, tool signatures.
- Paths no reader can open: the gate always refuses the machine-local ones (`/Users/`, `/home/`, `~/`, `file://`, `C:\`, `.achilles/`). Ask only for the team's additions, as literal fragments: "Which folders of the test project can readers not open? For example `tests/e2e/` or `docs/evidence/`." A sentence is refused.

**Gap to expect:** no template at all. Offer a plain one (summary, steps, environment, actual, expected, evidence, open questions, notes) and record that the team accepted it.

## 11. Posting and permissions (`posting`)

**For:** what leaves the machine, when, and which ticket moves the mod may make.

**Open with:** "Should anything be posted in your name without you reading it first?"

**Probe:**
- Start in confirm mode. After the first week teams usually let confirmed, evidenced verdicts and defects post without a yes, and keep questions held. Record whatever they choose as a ruling, with the name.
- What each machine may send: a developer's machine usually posts PR comments only.
- Ticket moves: name each one exactly (issue types, from, to, the transition's name in the tracker). Anything not listed is refused. Sub-items are normally never moved.
- Following: tickets the person reported, a heads-up for everything entering the test column, replies on tickets the mod wrote on (`posting.follow.replies`), and mentions of the person anywhere else (`posting.follow.mentions`). Replies and mentions are two decisions: ask both; an unanswered mentions follows replies. On a ticket followed only because the person reported it, should every write still wait for their yes (`posting.follow.reportedHold`)?
- How often the watcher looks.

**Gap to expect:** a wish for full automation on day one. Say what the gate does and does not check; let them widen it after they have read a week of drafts.

## 12. Native apps (`platform`)

Only when the product has an iOS or Android app.

**For:** the target every native brief names. The discipline itself is Achilles' `platform-testing`.

**Look first:** a capabilities folder, Appium config, the mobile repository's build scripts.

**Probe:**
- Which devices, real or virtual, which OS versions, and who else uses them. A device is scarce: one run, one expert, one session.
- Where the capabilities live (one file per device) and how the app is installed or built.
- The server's address is named by its setting, never written down.
- Device rules: what a run resets, which system prompts it may accept (none by default), who may use a real device and when.

**Gap to expect:** no device at hand. Record the target the team intends, and say in the hand-over that native runs were not proven.

## Said, with no field of its own

People say things the profile has no field for. Each has a place; use it rather than inventing one.

| What was said | Where it goes |
| --- | --- |
| What starts each stage ("the PR test starts when the developer hands over", "sign-off needs every work item merged") | Nowhere new: the triggers follow from `tracker.statuses`, the readiness field and the developer's hand-over. Play them back as a table. A trigger the statuses cannot express goes in `tracker.notes`, with an open question (`MB open`) saying how the mod will behave instead. |
| The shape of a verdict comment ("verdict first, one line per failure with its key, everything else passes") | Nowhere: it is the report shape the mod already enforces (`reference/report.md`, "Brief and to the point"). Confirm it. A rule the team adds to it is one `stages.briefDetail` row on the `drafts` rule. |
| A word cap on one heading of a template ("at most 60 words", "six steps") | The start of that heading's `mapping` content. Only the summary heading's cap is enforced by the gate (`summaryHeading`, `summaryMaxWords`); say so. |
| Rules about the conventions file itself ("a later answer replaces an earlier one", "it overrides the routing table", "a convention never waives a criterion") | Nowhere: every built conventions file states these three. Confirm them. Any other rule about it is a ruling (`MB rule`) on `tagging`. |
| A definition the team uses ("confirmed means…", "the test when unsure is…") | A ruling with the person's words as `--quote`, cited on the rule it settles. |
| How an integration is used beyond its test service ("we read it as an oracle") | That integration's `note`. |
| A per-person filter (keys someone tests by hand) | Nowhere: every QA engineer sets their own exclude list at onboarding. |
