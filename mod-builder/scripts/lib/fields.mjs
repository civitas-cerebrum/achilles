// The profile's field table: every fact the interview extracts from a team, once.
// It drives validation (`check`), interview progress (`status`), the question guide and the renderers' inputs.
//
//   path      where the value lives in the profile
//   type      string | bool | enum | list (strings) | rows (objects, see cols) | nullable variants via `nullable`
//   required  true, or a function of the profile (a conditional requirement), or absent (optional)
//   ask       the question, as the interviewer would put it
//   discover  where to look before asking (the interviewer proposes what it found; it asks only the rest)
//   lands     what the answer becomes in the generated mod

const has = (p, platform) => (p.product?.platforms ?? []).some((x) => platform.includes(x));
const jira = (p) => p.tracker?.kind === 'jira';
const split = (p) => p.tracker?.model === 'split';
const role = (p, r) => (p.mod?.roles ?? []).includes(r);
const owned = (p, r) => Object.values(p.stages?.owners ?? {}).includes(r);

export const TOPICS = [
  ['mod', 'The mod', 'What is being built, for whom, and under which name.'],
  ['product', 'Product and journeys', 'What the product does, where it runs, and which journeys matter most.'],
  ['team', 'Team', 'Who is on the team, who answers what, and what the team has already decided.'],
  ['tracker', 'Ticket journey', 'How a ticket travels from refinement to done, and what the tracker calls each step.'],
  ['code', 'Development workflow', 'Repositories, branches, pull requests, review and where the tests live.'],
  ['environments', 'Environments and variables', 'Where a change can be tested, how each place is reached, and the settings a run needs.'],
  ['testData', 'Test data', 'Where test data comes from, who creates it, how it is cleaned up and what must never be touched.'],
  ['stages', 'Stages and owners', 'Which QA stages run, on whose machine, and the rules every stage carries.'],
  ['routing', 'Findings routing', 'What counts as a blocker and where each kind of finding goes.'],
  ['reporting', 'Reports and templates', 'How a verdict, a bug and a question are written, and how long they may be.'],
  ['posting', 'Posting and permissions', 'What the mod may send out, what waits for a yes, and which ticket moves it may make.'],
  ['platform', 'Native apps', 'Devices, capabilities and the rules for iOS and Android runs.'],
];

const str = { type: 'string' };
const opt = { type: 'string', required: false };
const PRIORITY = ['critical', 'high', 'normal'];
const MEMBER_ROLES = ['product', 'design', 'developer', 'qa', 'lead', 'domain'];
const OWNER = ['qa', 'dev', 'off'];
export const STAGES = ['prework', 'pr', 'pr-fix', 'shared', 'shared-fix', 'signoff'];
export const WRITE_KINDS = ['pr-comment', 'ticket-comment', 'ticket', 'attachment', 'transition'];
// The rules every brief carries, by id (render/skills.mjs briefRules). Details and rulings attach to them.
export const BRIEF_RULES = ['negative-control', 'third-party', 'flag-off', 'confirmation', 'questions', 'portable', 'data', 'reuse', 'spec-style', 'budgets', 'browsers', 'platform', 'lean', 'never', 'drafts'];
// What a ruling can be cited on: a brief rule, or one of these places in the references and skills.
export const RULING_PLACES = [...BRIEF_RULES, 'blocker', 'tagging', 'posting', 'brevity', 'follow', 'replies'];
const QUESTION_PRIORITY = ['critical', 'high', 'medium', 'low'];
const VERDICTS = ['bug', 'spec-ambiguity', 'real-in-source', 'not-a-bug'];

export const FIELDS = [
  // ── mod
  { path: 'mod.name', topic: 'mod', type: 'string', pattern: /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, required: true,
    ask: 'What should the mod be called? A short kebab-case name; it becomes the plugin name and the slash command.',
    discover: 'The team or product name; an existing plugin marketplace of the organisation.', lands: 'Plugin name, command, state directory, settings prefix' },
  { path: 'mod.title', topic: 'mod', type: 'string', required: true, ask: 'And its title in plain words?', lands: 'Readme, manifest' },
  { path: 'mod.owner', topic: 'mod', type: 'string', required: true, ask: 'Who owns the mod (a team or a person, as the manifest author)?', lands: 'Manifest author' },
  { path: 'mod.roles', topic: 'mod', type: 'list', of: ['qa', 'dev'], min: 1, required: true,
    ask: 'Who will run it: QA engineers (the pipeline from refinement to sign-off), developers (a QA stage between draft PR and ready for review), or both?',
    lands: 'Which mods are built: the QA mod, the developer mod' },
  { path: 'mod.devCommand', topic: 'mod', type: 'string', pattern: /^[a-z][a-z0-9-]*$/, required: (p) => role(p, 'dev'),
    ask: 'Which slash command should developers type to hand a PR over? (`qa` is the usual one.)', lands: 'The developer mod\'s command' },
  { path: 'mod.marketplace', topic: 'mod', ...opt, ask: 'Where will the mod be hosted (an owner/repository the team can install from)?', lands: 'Install lines in the readme and onboarding; the developer onboarding installs from it and checks read access to it' },
  { path: 'mod.minClaudeCode', topic: 'mod', type: 'string', pattern: /^\d+\.\d+\.\d+$/, required: false,
    ask: 'Which Claude Code version is the oldest the mods may run on (x.y.z)?', discover: '`claude --version` on a machine where the team\'s plugins work; the version Achilles asks for.',
    lands: 'Onboarding refuses an older Claude Code; setup prerequisites. Default: the version the mod templates were proven on' },
  { path: 'mod.legacyEnv', topic: 'mod', type: 'rows', required: false,
    cols: { from: { type: 'string', pattern: /^[A-Z][A-Z0-9_]*$/ }, to: { type: 'string', pattern: /^[A-Z][A-Z0-9_]*$/ } },
    ask: 'Does this mod replace an earlier pipeline whose machines already have a settings file? Which setting names did it use, and what is each called now?',
    discover: 'The earlier pipeline\'s settings file (`~/.config/<name>/env`) and its onboarding script.',
    lands: 'The engine reads an old name while the new one is unset; onboarding rewrites the file to the new names' },
  { path: 'mod.replaces', topic: 'mod', type: 'rows', required: false,
    cols: { plugin: { type: 'string', pattern: /^[\w.-]+@[\w.-]+$/ }, role: { type: 'enum', of: ['qa', 'dev'] },
      settings: { type: 'map', required: false }, state: { type: 'string', pattern: /^[\w.-]+$/, required: false } },
    ask: 'Do people already run an earlier plugin that this mod replaces? For each: its id (plugin@marketplace), whether QA engineers or developers run it, which of its saved settings now have another name (old name to new name), and the folder under .achilles/ where it kept its run state.',
    discover: 'The earlier plugin\'s .claude-plugin/plugin.json (its name and userConfig keys), its marketplace.json (the marketplace name), its onboarding script (the settings file and the keys it writes), and where its engine writes run state.',
    lands: 'Onboarding, on a yes, uninstalls the earlier plugin, carries its saved settings over under their new names and says where its run state stays (never moved, never deleted)' },

  // ── product
  { path: 'product.name', topic: 'product', type: 'string', required: true, ask: 'What is the product called?', discover: 'Readme, package manifest, the app itself.', lands: 'Product reference, briefs' },
  { path: 'product.summary', topic: 'product', type: 'string', required: true, ask: 'In two or three sentences: what does it do, and for whom?', discover: 'Readme, marketing page, onboarding docs.', lands: 'Product reference' },
  { path: 'product.platforms', topic: 'product', type: 'list', of: ['web', 'ios', 'android', 'api'], min: 1, required: true,
    ask: 'Where does it run: web, a native iOS app, a native Android app, an API others consume?', discover: 'Repositories, app-store links, mobile folders, an OpenAPI file.', lands: 'Environments, the platform reference, which Achilles skills the briefs name' },
  { path: 'product.journeys', topic: 'product', type: 'rows', min: 1, required: true,
    cols: { id: str, name: str, priority: { type: 'enum', of: PRIORITY }, revenue: { type: 'bool', required: false }, note: opt },
    ask: 'Which user journeys does the product live on? Name each, and say which ones cost money or lock users out when they break.',
    discover: 'An existing journey map, the navigation of the app, the test suite\'s folders, analytics.', lands: 'Product reference; which existing tests a regression pass picks; which scenarios are worth keeping' },
  { path: 'product.journeyMap', topic: 'product', ...opt, ask: 'Is there a journey map already (a path or a link)?', discover: '`tests/e2e/docs/journey-map.md`, a wiki page.', lands: 'Pre-work reads it to place a ticket in a journey' },
  { path: 'product.integrations', topic: 'product', type: 'rows', required: false,
    cols: { name: str, testService: opt, owner: opt, note: opt, state: opt },
    ask: 'Which third parties does the product depend on (payments, e-signing, identity, AI services), which have a test service, and who knows each best? For each: what state does a test prepare instead of calling it (a signed request, a payment event)?',
    discover: 'Environment variables, SDK dependencies, webhook handlers.', lands: 'Third-party rule in the lifecycle and every brief (the test services by name, the prepared states as examples); who to tag per domain' },
  { path: 'product.flags.system', topic: 'product', ...opt, ask: 'How are feature flags managed (the system)?', discover: 'Flag SDK in the dependencies.', lands: 'Flag-off regression rule, product reference' },
  { path: 'product.flags.where', topic: 'product', ...opt, ask: 'Where does a ticket name the flag it sits behind (a section of the ticket, the PR)?', discover: 'A Rollout section in tickets; flag keys in PR descriptions.', lands: 'The flag-off rule in every brief: where to find the flag' },
  { path: 'product.flags.perRunOverride', topic: 'product', ...opt, ask: 'How can a test switch a flag for its own account only, and switch it back?', lands: 'Flag-off regression rule' },
  { path: 'product.flags.flagOffRegression', topic: 'product', type: 'bool', required: true,
    ask: 'When work sits behind a flag, should every run also prove the journeys it touches are unchanged with the flag off?', lands: 'Lifecycle rule, brief line, one line in each verdict' },
  { path: 'product.metered', topic: 'product', type: 'rows', required: false, cols: { name: str, budgetPerRun: str, cap: opt, note: opt },
    ask: 'Is anything a test consumes metered or capped (AI calls, SMS, paid API calls)? What budget may one run spend?', lands: 'Budgets every brief carries; the hand-back reports the spend' },

  // ── team
  { path: 'team.name', topic: 'team', type: 'string', required: true, ask: 'What is the team called?', discover: 'The board name, the tracker\'s team field.', lands: 'Conventions file name, references' },
  { path: 'team.members', topic: 'team', type: 'rows', min: 1, required: true,
    cols: { name: str, role: { type: 'enum', of: MEMBER_ROLES }, domain: opt },
    ask: 'Who is on the team? For each: name and role (product owner, designer, developer, QA, lead), and any domain they own.',
    discover: 'Recent tickets\' assignees and reporters, the board\'s people, CODEOWNERS.', lands: 'Who-to-tag table; mentions are resolved by name at post time, never from a guessed account id' },
  { path: 'team.tagging', topic: 'team', type: 'rows', min: 1, required: true, cols: { about: str, tag: { type: 'list' } },
    ask: 'When QA has a question, who answers it? One line per kind: design, product behaviour, the implementation, a mismatch between spec, design and build, and any domain with its own owner.',
    lands: 'The who-answers table in routing; every asked question tags its answerer' },
  { path: 'team.whenUnsure', topic: 'team', type: 'list', min: 1, required: true, ask: 'And when it is unclear which kind a question is, who gets tagged?', lands: 'Routing fallback' },
  { path: 'team.conventions', topic: 'team', type: 'rows', required: false, cols: { topic: str, text: str, who: opt, ticket: opt, date: opt },
    ask: 'What has the team already decided that a tester must know: accepted behaviour, things that look like bugs and are not, how something is meant to work? Each with who said it.',
    discover: 'Answered questions in ticket comments, decision logs, a QA wiki.', lands: 'The team conventions file, read before pre-work, before deciding an oracle and before routing' },
  { path: 'team.conventionsFile', topic: 'team', ...opt,
    ask: 'Does the team already keep its conventions in a file (a hand-written conventions page from an earlier QA set-up)? Its path, relative to the profile.',
    discover: 'A teams/ or conventions folder next to an earlier QA mod; a QA wiki page exported to markdown.',
    lands: 'Imported once into the conventions file, every bullet as written: a section on a topic the build renders joins it, the rest goes below the learned marker; the built file is where they are kept afterwards' },
  { path: 'team.developerResolution', topic: 'team', ...opt, ask: 'When a question is for "the developer", who exactly is that (the work item\'s assignee, else the ticket\'s)?', discover: 'Who answered implementation questions on recent tickets.', lands: 'The who-answers table: how "the developer" is resolved' },

  // ── tracker
  { path: 'tracker.kind', topic: 'tracker', type: 'enum', of: ['jira', 'github', 'linear', 'other'], required: true,
    ask: 'Which tracker holds the tickets?', discover: 'Ticket keys in branch names and PR titles; connected tracker tools.', lands: 'The watcher (Jira is watched; others are driven by naming a ticket)' },
  { path: 'tracker.label', topic: 'tracker', type: 'string', required: true, ask: 'What does the team call it in conversation?', lands: 'Prose in skills and messages' },
  { path: 'tracker.site', topic: 'tracker', type: 'string', required: jira, ask: 'Its site address?', discover: 'Ticket links in PRs.', lands: 'Watcher config' },
  { path: 'tracker.project', topic: 'tracker', type: 'string', required: jira, ask: 'The project key?', discover: 'Ticket keys.', lands: 'Watcher queries' },
  { path: 'tracker.keyPattern', topic: 'tracker', type: 'string', required: true, ask: 'What does a ticket key look like (for example ABC-123)?', discover: 'Branch names, PR titles.', lands: 'Ticket detection in branches, PRs and text' },
  { path: 'tracker.model', topic: 'tracker', type: 'enum', of: ['split', 'flat'], required: true,
    ask: 'Does one ticket carry both the acceptance criteria and the pull request (flat), or do criteria sit on a parent (a story) and developers work on items under it (split)?',
    discover: 'A recent finished ticket: where the criteria are, what the branch is named after.', lands: 'Stage choice' },
  { path: 'tracker.types.tested', topic: 'tracker', type: 'list', min: 1, required: true, ask: 'Which issue types carry acceptance criteria that QA tests?', discover: 'The project\'s issue types.', lands: 'Watcher queries, stage choice' },
  { path: 'tracker.types.work', topic: 'tracker', type: 'list', min: 1, required: split, ask: 'Which issue types do developers branch from, under those?', lands: 'Stage choice' },
  { path: 'tracker.types.rework', topic: 'tracker', ...opt, ask: 'When QA finds a defect in a ticket after merge, which issue type does it become (a rework item under the ticket)?', lands: 'Routing, stage choice' },
  { path: 'tracker.types.bug', topic: 'tracker', type: 'string', required: true, ask: 'And a defect outside the ticket\'s feature: which type is filed?', lands: 'Routing, templates' },
  { path: 'tracker.types.container', topic: 'tracker', ...opt, ask: 'Is a tester ever set on a larger item (an epic) and meant for everything under it?', lands: 'Tester inheritance' },
  { path: 'tracker.flow.tested', topic: 'tracker', type: 'list', min: 2, required: true, ask: 'Walk a tested ticket through its statuses, first to last.', discover: 'The board\'s columns; the workflow of a recent ticket.', lands: 'Lifecycle reference' },
  { path: 'tracker.flow.work', topic: 'tracker', type: 'list', min: 2, required: split, ask: 'And a work item under it?', lands: 'Lifecycle reference' },
  { path: 'tracker.statuses.development', topic: 'tracker', type: 'list', min: 1, required: true, ask: 'Which statuses mean the change is being built or reviewed (a PR may be open)?', lands: 'PR-stage trigger' },
  { path: 'tracker.statuses.merged', topic: 'tracker', type: 'list', min: 1, required: true, ask: 'Which statuses mean the change is merged and on the shared environment, or later?', lands: 'Shared-stage trigger' },
  { path: 'tracker.statuses.test', topic: 'tracker', ...opt, ask: 'Is there a status where the ticket waits for QA?', lands: 'Sign-off trigger, heads-up' },
  { path: 'tracker.statuses.tested', topic: 'tracker', ...opt, ask: 'And the status QA moves it to when it passes?', lands: 'The granted move' },
  { path: 'tracker.statuses.ignored', topic: 'tracker', type: 'list', required: true, ask: 'Which statuses mean the mod should leave a ticket alone?', lands: 'Watcher queries' },
  { path: 'tracker.fields.tester', topic: 'tracker', ...opt, ask: 'Is there a field naming the ticket\'s tester? (Its id, if the tracker has custom fields.)', discover: 'A recent ticket\'s fields through the tracker connector.', lands: 'The fence: each QA engineer sees only their tickets' },
  { path: 'tracker.fields.team', topic: 'tracker', ...opt, ask: 'Is there a team field, and what is this team\'s value in it?', lands: 'Watcher queries' },
  { path: 'tracker.teamId', topic: 'tracker', type: 'string', required: (p) => Boolean(p.tracker?.fields?.team), ask: 'This team\'s value in the team field?', lands: 'Watcher queries' },
  { path: 'tracker.fields.readiness', topic: 'tracker', ...opt, ask: 'How does refinement mark a ticket ready: a field, a status, a label?', lands: 'Pre-work trigger' },
  { path: 'tracker.readyValue', topic: 'tracker', type: 'string', required: (p) => Boolean(p.tracker?.fields?.readiness), ask: 'Which value of that field means ready?', lands: 'Pre-work trigger' },
  { path: 'tracker.fence', topic: 'tracker', type: 'enum', of: ['tester-field', 'team', 'project'], required: true,
    ask: 'Which tickets belong to one QA engineer\'s pipeline: those naming them as tester, every ticket of the team, or the whole project?', lands: 'The fence' },
  { path: 'tracker.automation', topic: 'tracker', type: 'list', required: false, ask: 'Does the tracker move or change tickets by itself (automation rules)? What have you seen it do?', lands: 'Tracker reference; the mod never fights an automation' },
  { path: 'tracker.notes', topic: 'tracker', type: 'list', required: false, ask: 'Any other tracker facts a tester should know (another field and its values, a board quirk)?', discover: 'The project\'s custom fields and their values.', lands: 'Tracker reference' },
  { path: 'tracker.connector', topic: 'tracker', type: 'string', required: true, ask: 'How does an agent read and write tickets here (a connector, a CLI, an API token)?', discover: 'Connected tools in the session.', lands: 'Skills name it for reads and writes' },

  // ── code
  { path: 'code.host', topic: 'code', type: 'enum', of: ['github', 'gitlab', 'other'], required: true, ask: 'Where is the code hosted?', discover: '`git remote -v`.', lands: 'PR watcher (GitHub is watched; others are driven by hand)' },
  { path: 'code.repos', topic: 'code', type: 'rows', min: 1, required: true, cols: { name: str, role: str, prBuild: { type: 'bool' } },
    ask: 'Which repositories make up the product? For each: what it is, and whether its pull-request build can be run and tested before merge.',
    discover: 'Remotes, the organisation\'s repositories, compose files.', lands: 'PR watcher; changes in a repository without a PR build get their first test on the shared environment' },
  { path: 'code.branchPattern', topic: 'code', type: 'string', required: true, ask: 'How are branches named, and where does the ticket key appear?', discover: '`git branch -r`, recent PRs.', lands: 'PR-to-ticket matching' },
  { path: 'code.mainBranch', topic: 'code', type: 'string', required: true, ask: 'Which branch is merged into?', discover: 'The default branch.', lands: 'Negative control (the merge-base)' },
  { path: 'code.prFlow.draftFirst', topic: 'code', type: 'bool', required: true, ask: 'Do pull requests start as drafts?', lands: 'Where the developer QA stage sits' },
  { path: 'code.prFlow.review', topic: 'code', type: 'string', required: true, ask: 'What must happen before a PR merges (reviews, checks, QA)?', discover: 'Branch protection, PR template, CI config.', lands: 'Lifecycle reference' },
  { path: 'code.ci', topic: 'code', ...opt, ask: 'What runs in CI, and which tests gate a merge?', discover: 'Workflow files.', lands: 'Lifecycle reference' },
  { path: 'code.devAgents', topic: 'code', ...opt, ask: 'How do developers work with coding agents (instructions files, PR skills, commands)?', discover: 'CLAUDE.md, AGENTS.md, skills folders.', lands: 'The developer mod\'s setup proposes its hand-over lines there' },
  { path: 'code.tests.project', topic: 'code', type: 'string', required: true, ask: 'Where do the end-to-end tests live: in the product repository, or a project of their own?', discover: 'A Playwright config, a tests folder.', lands: 'The workspace the mod runs from' },
  { path: 'code.tests.inRepo', topic: 'code', type: 'bool', required: true, ask: 'Is that the product repository itself?', lands: 'Developer mod wording; outbound paths a reader can open' },
  { path: 'code.tests.commits', topic: 'code', type: 'enum', of: ['person', 'mod'], required: true, ask: 'Who commits test code the mod writes: the person, or the mod?', lands: 'Pickup rules' },
  { path: 'code.tests.dirName', topic: 'code', ...opt, ask: 'What is the test project\'s folder called on a machine? Onboarding prefers a folder of that name when it finds several projects.',
    discover: 'The last part of the test project\'s path.', lands: 'Onboarding\'s workspace discovery. Default: the last part of `code.tests.project` when that is a path' },
  { path: 'code.tests.cloneRepo', topic: 'code', type: 'string', pattern: /^[\w.-]+\/[\w.-]+$/, required: false,
    ask: 'When a machine has no checkout of the test project, which repository should onboarding clone (owner/repository)?', discover: '`git remote -v` in the test project, or in the repository that holds it as a submodule.',
    lands: 'Onboarding offers the clone and checks read access to it; setup and readme carry the command; the developer mod\'s doctor names it' },
  { path: 'code.tests.cloneSubmodule', topic: 'code', ...opt, ask: 'Is the test project a submodule of that repository? Its path inside it.', discover: '`.gitmodules` of that repository.', lands: 'Onboarding initialises it after the clone' },
  { path: 'code.tests.cloneInto', topic: 'code', ...opt, ask: 'Where should onboarding clone it by default (a path; ~ is the home folder)?', lands: 'The clone step\'s proposed folder. Default: ~/<repository name>' },
  { path: 'code.tests.temporary', topic: 'code', ...opt,
    ask: 'Is running QA from that test project a temporary arrangement? If so, until what (for example "the team aligns on a testing framework")?',
    lands: 'The developer mod says so in its brief, pane, setup, readme and onboarding, and that the handover stays the same when it changes' },
  { path: 'code.tests.style', topic: 'code', ...opt, ask: 'How is a test written in that project (its step style, its fixtures), so a kept test reads like the rest?', discover: 'Three existing specs; the fixtures folder; a contributing guide.', lands: 'The spec-style rule in every brief; where a kept test lands' },
  { path: 'code.tests.protected', topic: 'code', type: 'list', required: false, ask: 'What on a tester\'s machine must the mod never touch (their own uncommitted work, local folders, containers)?', discover: 'Untracked folders in the test project; local tooling folders; running containers.', lands: 'Pickup rules' },

  // ── environments
  { path: 'environments', topic: 'environments', type: 'rows', min: 1, required: true,
    cols: { id: str, kind: { type: 'enum', of: ['pr', 'shared', 'other'] }, name: str, url: opt, access: opt, machine: { type: 'enum', of: ['qa', 'dev', 'both'] }, data: str, account: str,
      appUrlDefault: opt, needsAccount: { type: 'bool', required: false }, rules: { type: 'list', required: false } },
    ask: 'Where can a change be tested? For each place: what it is (a PR build, the shared post-merge environment, anything else), its address, how it is reached (VPN, certificates), whose machine uses it, where its data comes from and which account a run uses.',
    discover: 'Environment files, compose files, deploy config, the readme.', lands: 'Environments reference; the slice every brief carries; the developer mod\'s environment choice' },
  { path: 'variables', topic: 'environments', type: 'rows', required: false, cols: { name: str, where: str, purpose: str, secret: { type: 'bool' } },
    ask: 'Which settings does a test run need (addresses, logins, tokens), and where does each live? Names only; never a value.',
    discover: '`.env.example`, CI secrets\' names.', lands: 'Environments reference; onboarding checks; logins are never printed' },

  // ── test data
  { path: 'testData.service', topic: 'testData', ...opt, ask: 'Is there a service or script that prepares test data (accounts, records, states)? How is it reached?', discover: 'Seed scripts, factories, fixtures folders, a data service.', lands: 'Test-data reference; pre-work\'s recipe' },
  { path: 'testData.strategy', topic: 'testData', type: 'string', required: true, ask: 'Where does a scenario\'s data come from: an account created per run, a shared account, seeded data?', lands: 'Test-data reference; the data rule in every brief' },
  { path: 'testData.create', topic: 'testData', type: 'string', required: true, ask: 'How does a test create what it needs (through the app, an API, the data service)?', lands: 'Test-data reference' },
  { path: 'testData.cleanup', topic: 'testData', type: 'string', required: true, ask: 'How is test data cleaned up, and when: by the test, by a job, never?', lands: 'Test-data reference; pickup rules' },
  { path: 'testData.leftovers', topic: 'testData', type: 'string', required: true, ask: 'May the mod remove leftovers it finds from earlier runs without asking? What must it check first?', lands: 'Pickup rules' },
  { path: 'testData.never', topic: 'testData', type: 'list', required: true, ask: 'What must a test never do: accounts it must not use, switches it must not flip, data it must not touch?', lands: 'Standing rules every brief carries' },
  { path: 'testData.thirdParty', topic: 'testData', type: 'enum', of: ['integration-only', 'allowed', 'never'], required: true,
    ask: 'May tests call third-party test services? The careful default: only a test of the integration itself does; every other test gets that state prepared or mocked.', lands: 'Lifecycle rule, brief line' },
  { path: 'testData.portable', topic: 'testData', type: 'bool', required: true, ask: 'Must every test run on every environment with only a switch changed (no hard-coded accounts or ids, no skip per environment)?', lands: 'Brief line' },
  { path: 'testData.envSwitch', topic: 'testData', ...opt, ask: 'Which setting switches a test run from one environment to another?', discover: 'The test config: an environment variable read at start-up.', lands: 'The portability rule names it' },
  { path: 'testData.idKinds', topic: 'testData', type: 'list', required: false, ask: 'Which kinds of ids tend to get hard-coded in tests here (accounts, users, templates)?', discover: 'Literal ids in existing specs and fixtures.', lands: 'The portability rule names them' },

  // ── stages
  ...STAGES.map((s) => ({ path: `stages.owners.${s}`, topic: 'stages', type: 'enum', of: OWNER, required: true,
    ask: { prework: 'Pre-work at refinement (criteria as observable statements, gaps, scenarios, a data recipe, questions): who runs it, or is it off?',
      pr: 'Testing the pull-request build before review: on the developer\'s machine, on QA\'s, or off?',
      'pr-fix': 'Re-testing a fix pushed to that PR: same owner?',
      shared: 'Confirming on the shared environment after merge: who?',
      'shared-fix': 'Confirming a rework there: who?',
      signoff: 'Sign-off (the proofs, then the ticket move): who, or off?' }[s],
    lands: 'Stage owners' })),
  { path: 'stages.negativeControl', topic: 'stages', type: 'string', required: true, ask: 'What is the negative control: which build shows the behaviour before the change (usually the merge-base), and where does none exist?', lands: 'Lifecycle rule, brief line' },
  { path: 'stages.devMachineLean', topic: 'stages', type: 'bool', required: (p) => owned(p, 'dev'), ask: 'On a developer\'s machine, should runs stay lean: screenshots and traces only, no video, no ticket comment?', lands: 'Routing section, brief line' },
  { path: 'stages.reuseFirst', topic: 'stages', type: 'bool', required: true, ask: 'Should existing tests that answer a criterion be run before anything is explored or written (re-tests and browser passes run existing tests only)?', lands: 'Brief line' },
  { path: 'stages.keepPolicy', topic: 'stages', type: 'string', required: true, ask: 'Which tests written during a ticket are worth keeping in the suite, and who decides?', lands: 'Developer mod, pickup' },
  { path: 'stages.browsers', topic: 'stages', type: 'list', required: false, ask: 'Which browsers and viewports must a verdict cover?', lands: 'Brief line' },
  { path: 'stages.preworkLook', topic: 'stages', ...opt, ask: 'Where may pre-work look at the current UI, read-only (an environment and an account)?', lands: 'Pre-work skill, environments reference' },
  { path: 'stages.briefDetail', topic: 'stages', type: 'rows', required: false, cols: { rule: { type: 'enum', of: BRIEF_RULES }, text: str },
    ask: 'Anything the team adds to one of the brief\'s rules: the command that lists existing tests, where each kind of test must be strongest, an example that makes a rule concrete? One line per addition, naming the rule.',
    lands: 'Appended to that rule in every brief, the QA and the developer one alike' },

  // ── routing
  { path: 'routing.blocker', topic: 'routing', type: 'string', required: true, ask: 'What makes a defect a blocker for this team: what holds a ticket back from done?', lands: 'Routing, sign-off' },
  { path: 'routing.rows', topic: 'routing', type: 'rows', min: 1, required: true, cols: { foundAt: str, finding: str, destination: str, also: opt, verdict: { type: 'enum', of: VERDICTS, required: false } },
    ask: 'Where does each finding go? Walk through: a defect found on the PR inside the change; one outside it; a defect found after merge inside the feature; one outside the feature; a question about the spec.',
    lands: 'The routing table (the override of Achilles\' default findings routing)' },
  { path: 'routing.severity', topic: 'routing', type: 'string', required: true, ask: 'Who sets severity and priority on a defect QA files?', lands: 'Routing, templates' },

  // ── reporting
  { path: 'reporting.language', topic: 'reporting', type: 'string', required: true, ask: 'Which language are tickets and comments written in?', lands: 'Report reference' },
  { path: 'reporting.brevity.ticketComment', topic: 'reporting', type: 'limits', required: true, ask: 'How long may a ticket comment be, and how many questions may it ask? (A reader should finish it in under a minute.)', lands: 'The outbound gate' },
  { path: 'reporting.brevity.prComment', topic: 'reporting', type: 'limits', required: true, ask: 'And a PR comment?', lands: 'The outbound gate' },
  { path: 'reporting.refuseAutomationTalk', topic: 'reporting', type: 'bool', required: true, ask: 'Should comments leave out how something was tested (suites, specs, tooling) and carry only the product result?', lands: 'The outbound gate' },
  { path: 'reporting.templates', topic: 'reporting', type: 'rows', min: 1, required: true,
    cols: { type: str, audience: str, required: { type: 'list' }, allowed: { type: 'list' }, maxWords: { type: 'number', required: false }, summaryHeading: opt, summaryMaxWords: { type: 'number', required: false },
      noCodeIdentifiers: { type: 'bool' }, allowedIdentifiers: { type: 'list', required: false }, title: opt, mapping: { type: 'rows', required: false, cols: { heading: str, content: str } } },
    ask: 'Show me the template a bug follows here, and a rework item: headings, which are required, any length cap, who reads it, and how the title is written. For each heading, what should QA put there? Where code identifiers are banned, is anything still allowed (quoted UI text, a flag key)?',
    discover: 'Issue templates, a ticket-writing skill, three well-written recent bugs.', lands: 'Defect-tickets reference; the gate checks every new ticket against it' },
  { path: 'reporting.questionExamples', topic: 'reporting', type: 'rows', required: false, cols: { priority: { type: 'enum', of: QUESTION_PRIORITY }, text: str, why: opt },
    ask: 'Show me one real question per priority (critical, high, medium, low) from past comments, with why it sits there. They calibrate the classification.',
    discover: 'QA questions in recent ticket and PR comments, and what happened to each.', lands: 'Question-priority reference: the examples' },
  { path: 'reporting.templateSource', topic: 'reporting', ...opt, ask: 'Where do the house templates live (a skill, a wiki page)?', lands: 'Defect-tickets reference, post skill' },
  { path: 'reporting.evidence.video', topic: 'reporting', type: 'string', required: true, ask: 'What evidence does a defect need: a video (which resolution), screenshots, traces?', lands: 'Routing, post skill' },
  { path: 'reporting.evidence.where', topic: 'reporting', type: 'string', required: true, ask: 'Where does evidence go so every reader can open it?', lands: 'Report reference, post skill' },
  { path: 'reporting.never', topic: 'reporting', type: 'list', required: true, ask: 'What must never appear in anything sent out (credentials, customer data, local paths, tool signatures)?', lands: 'Report reference' },
  { path: 'reporting.unreadablePaths', topic: 'reporting', type: 'list', required: true, ask: 'Which paths can no reader open (local folders, a repository without a remote)?', lands: 'The outbound gate refuses them' },

  // ── posting
  { path: 'posting.mode', topic: 'posting', type: 'enum', of: ['confirm', 'auto'], required: true, ask: 'Should every outbound write wait for the person\'s yes (confirm), or post once it passes the gate (auto)?', lands: 'Posting mode' },
  { path: 'posting.withoutYes', topic: 'posting', type: 'list', required: true, ask: 'In confirm mode, what may still post without a yes once it is confirmed and evidenced: verdicts, re-test results, new defects, attachments?', lands: 'Post skill, step "hold"' },
  { path: 'posting.writes.qa', topic: 'posting', type: 'list', of: WRITE_KINDS, required: (p) => role(p, 'qa'), ask: 'What may a QA engineer\'s machine send: PR comments, ticket comments, new tickets, attachments, ticket moves?', lands: 'Writes per machine' },
  { path: 'posting.writes.dev', topic: 'posting', type: 'list', of: WRITE_KINDS, required: (p) => role(p, 'dev'), ask: 'And a developer\'s machine?', lands: 'Writes per machine' },
  { path: 'posting.grants', topic: 'posting', type: 'rows', required: true, cols: { issueTypes: { type: 'list' }, from: str, to: str, transition: str },
    ask: 'Which ticket moves may the mod make by itself? Each as: issue types, from status, to status, and the transition\'s name in the tracker.', lands: 'The grants file; any other move is refused' },
  { path: 'posting.follow.reported', topic: 'posting', type: 'bool', required: true, ask: 'Should tickets a person reported be followed and tested too, outside their fence?', lands: 'Follow switches' },
  { path: 'posting.follow.reportedHold', topic: 'posting', type: 'bool', required: false, ask: 'On a ticket followed only because the person reported it, should every write wait for their yes, whatever posts without one elsewhere?', lands: 'Pickup and post skills' },
  { path: 'posting.follow.headsUp', topic: 'posting', type: 'bool', required: true, ask: 'Should the person get a heads-up for every ticket entering the test column?', lands: 'Follow switches' },
  { path: 'posting.follow.replies', topic: 'posting', type: 'bool', required: true, ask: 'Should replies on tickets the mod wrote on, and mentions of the person, be raised in the session?', lands: 'Follow switches' },
  { path: 'posting.pollMinutes', topic: 'posting', type: 'number', required: true, ask: 'How often should the watcher look (minutes)?', lands: 'Poll interval' },

  // ── rulings (logged with `rule`; shown here so they are validated and cited)
  { path: 'rulings', topic: 'team', type: 'rows', required: false,
    cols: { date: str, who: str, topic: opt, text: str, quote: opt, rule: { type: 'enum', of: RULING_PLACES, required: false } },
    ask: 'Which decisions were made in this session or earlier, by whom and when? Name the person in the text (never "me"); keep their words as the quote; name the rule it settles, if one.',
    lands: 'The conventions file; cited, with the quote, where the rule it settles is stated' },

  // ── platform
  { path: 'platform.targets', topic: 'platform', type: 'rows', min: 1, required: (p) => has(p, ['ios', 'android']),
    cols: { platform: { type: 'enum', of: ['ios', 'android'] }, device: str, real: { type: 'bool' }, os: str, capabilities: str, app: str },
    ask: 'Which devices do native-app runs use? For each: platform, device, real or virtual, OS version, its capabilities file, and the app id or the command that builds it.',
    discover: '`tests/capabilities/`, Appium config, the mobile repository\'s build scripts.', lands: 'Platform reference; the target every platform brief names' },
  { path: 'platform.server', topic: 'platform', type: 'string', required: (p) => has(p, ['ios', 'android']), ask: 'Where does the Appium server run? (Name the setting that holds its address; never the address itself.)', lands: 'Platform reference' },
  { path: 'platform.rules', topic: 'platform', type: 'list', required: false, ask: 'Any device rules: who may use which device and when, what a run must reset, which system prompts it may accept?', lands: 'Platform reference' },
];

export const DEFAULT_LIMITS = {
  ticketComment: { maxWords: 180, maxParagraphWords: 60, maxSentenceWords: 30, maxQuestions: 4 },
  prComment: { maxWords: 150, maxParagraphWords: 60, maxSentenceWords: 30, maxQuestions: 3 },
};
