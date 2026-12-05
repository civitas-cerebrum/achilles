import { briefRules } from './skills.mjs';
// Manifests, readmes and setup pages of the generated mods.
import { STAGES } from '../fields.mjs';
import { STAGE_TITLE, bullets, lines, mentionsOn, quoted, table, unnest } from './context.mjs';
import { legacyEnv, onboarding, testProject } from './config.mjs';

const VERSION = '0.1.0';
const market = (c) => c.p.mod.marketplace ?? '<owner>/<repository>';
const uniq = (xs) => [...new Set(xs.filter(Boolean))];
const PROFILE = 'the profile (`profile.json` in the marketplace root, next to this folder; it is not part of the installed mod)';

export function qaManifest(c) {
  const { p } = c;
  const owned = c.stagesOf('qa').map((s) => STAGE_TITLE[s].toLowerCase());
  return {
    $schema: 'https://json.schemastore.org/claude-code-plugin-manifest.json',
    name: c.qaName,
    description: `${p.mod.title}: the ${p.team.name} QA pipeline on the Achilles method (${owned.join(', ')}); every outbound write passes one gate${p.posting.mode === 'confirm' ? ' and waits for a yes' : ''}`,
    version: VERSION,
    author: { name: p.mod.owner },
    types: './types/index.d.ts',
    keywords: ['qa', 'achilles', 'pull-request', p.tracker.kind],
    license: 'UNLICENSED',
    dependencies: ['achilles@achilles'],
  };
}

// The developer's settings, worded for this team: which checkout the workspace is, and which account each
// environment needs.
export function devManifest(c, userConfig) {
  const { p } = c;
  const tp = testProject(c);
  const settings = { ...userConfig };
  if (settings.workspace && !p.code.tests.inRepo) {
    const note = settings.workspace.description.replace(/^Absolute path of the checkout QA runs in\.\s*/, '');
    settings.workspace = { ...settings.workspace, description: `Absolute path of your ${tp.name} checkout, where QA runs and kept tests land.${note ? ` ${note}` : ''}` };
  }
  if (settings.testEmail) {
    const need = c.prEnvs.filter((e) => e.needsAccount && e.machine !== 'qa');
    const none = c.prEnvs.filter((e) => !e.needsAccount && e.machine !== 'qa');
    settings.testEmail = { ...settings.testEmail, description: [...need.map((e) => `${e.name}: ${c.lower(e.account)}.`), ...none.map((e) => `${e.name} needs none (${unnest(e.data)}).`)].join(' ') };
  }
  return {
    name: c.devName,
    version: VERSION,
    description: `The QA stage between a draft PR and ready for review: the development agent hands the PR over, Achilles tests it against the ticket on the developer's machine, and the verdict comes back before the PR is marked ready.`,
    author: { name: p.mod.owner },
    types: './types/index.d.ts',
    dependencies: ['achilles@achilles'],
    userConfig: settings,
  };
}

export function marketplace(c) {
  const { p } = c;
  const plugins = [
    c.hasQa ? { name: c.qaName, source: `./${c.qaName}`, description: `${p.team.name} QA pipeline: ${c.stagesOf('qa').map((s) => STAGE_TITLE[s].toLowerCase()).join(', ')}`, version: VERSION, category: 'workflow' } : null,
    c.hasDev ? { name: c.devName, source: `./${c.devName}`, description: 'The QA stage between draft PR and ready for review', version: VERSION, category: 'workflow' } : null,
  ].filter(Boolean);
  return {
    $schema: 'https://json.schemastore.org/claude-code-marketplace.json',
    name: p.mod.name,
    description: `${p.mod.title}: QA mods for ${p.team.name}, built on Achilles`,
    owner: { name: p.mod.owner },
    plugins,
    allowCrossMarketplaceDependenciesOn: ['achilles'],
  };
}

// Where events come from, where they wait, and what the session does with a claim. Every row hangs off one trunk.
function diagram(c) {
  const t = c.p.tracker.label;
  const sources = [c.watched ? `${t} webhook, ${t} poll` : `${t}: the tickets you name`, c.prWatched ? 'PR poll' : null].filter(Boolean).join(', ');
  const rows = [
    c.owners.prework === 'qa' ? ['prework', 'pre-work at refinement', '(prework)'] : null,
    ['pr', 'pr-fix', 'shared', 'shared-fix'].some((s) => c.owners[s] === 'qa') ? ['env stages', 'Achilles verify-change', '(pickup → delegate_qa)'] : null,
    c.owners.signoff === 'qa' ? ['signoff', 'proofs, then the granted move', '(signoff)'] : null,
  ].filter(Boolean);
  const name = Math.max(...rows.map((r) => r[0].length)) + 2;
  const what = Math.max(...rows.map((r) => r[1].length)) + 2;
  const right = [...rows.map(([a, b, d]) => `${a.padEnd(name)}${b.padEnd(what)}${d}`), `every write ─► post gate ─►${c.p.posting.mode === 'confirm' ? ' your yes ─►' : ''} PR, ${t}`];
  const lead = '   └─► inbox.jsonl (hints) ─► next (re-reads the facts) ─';
  const pad = ' '.repeat(lead.length);
  const mark = (i) => (i === right.length - 1 ? '└' : i === 0 ? '┬' : '├');
  return ['```', ` ${sources}`, ...right.map((r, i) => `${i === 0 ? lead : pad}${mark(i)}─ ${r}`), '```'].join('\n');
}

// The issue types a person may have reported that the pipeline follows.
const followedTypes = (c) => uniq([...c.tested, ...c.work, c.p.tracker.types.rework]);

export function qaReadme(c) {
  const { p } = c;
  const t = p.tracker;
  const cmd = `/${c.qaName}`;
  const ob = onboarding(c, 'qa');
  const when = { prework: 'A ticket is refined', pr: 'A PR build is ready', 'pr-fix': 'A fix is pushed to the PR', shared: `The change reaches ${c.sharedName}`, 'shared-fix': `A rework reaches ${c.sharedName}`, signoff: 'Everything passed' };
  const what = { prework: 'Criteria as observable statements, gaps, scenarios, a test-data recipe, one comment of questions', pr: 'The full method on the PR build, against the ticket\'s criteria',
    'pr-fix': 'The open defects and the criteria they touch', shared: `Confirms the PR verdict on ${c.sharedName}, or runs the full method when there was none`, 'shared-fix': 'The defects the rework fixes',
    signoff: t.statuses.tested ? `Proofs pass: ${t.statuses.test ?? 'current status'} → ${t.statuses.tested}, with an audit line` : 'Proofs pass: a sign-off comment' };
  // An installed mod sits alone in the plugin cache: the developer mod is linked where the marketplace lives, if anywhere.
  const repo = onboarding(c, 'qa').marketplace.repo;
  const devMod = repo ? `the [${c.devName}](https://github.com/${repo}) mod` : `the ${c.devName} mod (a folder next to this one in the marketplace)`;
  const where = (s) => (c.owners[s] === 'qa' ? 'here' : c.owners[s] === 'dev' ? `the developer's machine${c.hasDev ? `: ${devMod}` : ''}` : 'off');
  const fence = { 'tester-field': 'Each QA engineer\'s pipeline sees only the tickets they are tester on, so two pipelines never claim the same ticket.',
    team: 'The pipeline sees every ticket of the team. Two machines running it would claim the same tickets: run it on one, or split the work with `--assignee` and `--exclude` (setup).',
    project: 'The pipeline sees every ticket of the project. Two machines running it would claim the same tickets: run it on one, or split the work with `--assignee` and `--exclude` (setup).' }[t.fence];
  const column = t.fields?.team ? 'the team\'s' : 'the project\'s';
  return lines(
    `# ${c.qaName}: ${p.mod.title}`, '',
    `The QA pipeline of team ${p.team.name} for ${p.product.name}, on a QA engineer's own machine. It ${c.watched ? `watches the tickets ${{ 'tester-field': 'you are **tester** on', team: 'of the team', project: 'of the project' }[t.fence]}` : 'takes the tickets you name'} and runs the right stage for each with the Achilles \`verify-change\` method, from refinement to sign-off. ${p.posting.mode === 'confirm' ? 'Every outbound write waits for your yes.' : 'Outbound writes post once they pass the gate.'}`, '',
    diagram(c), '',
    table(['Stage', 'When', 'Runs where', 'What'], STAGES.map((s) => [`\`${s}\` ${STAGE_TITLE[s]}`, when[s], where(s), c.owners[s] ? what[s] : ''])), '',
    c.watched && p.posting.follow.reported ? [`Tickets you reported (${followedTypes(c).join(', ')}) are followed too, whatever their refinement state, without asking: each is tested once it is ready to test, without pre-work (you wrote it) and without sign-off, which stays with the ticket's tester. \`node scripts/qa.mjs reported\` lists them; \`node scripts/qa.mjs track <KEY> no\` leaves one alone (or ask the agent).`, ''] : null,
    c.watched && p.posting.follow.headsUp && t.statuses.test ? [`Every ticket that enters ${column} ${t.statuses.test} column, whoever its tester, gives you a heads-up in the session. It is never a claim.`, ''] : null,
    c.watched && (p.posting.follow.replies || mentionsOn(p)) ? [`${p.posting.follow.replies ? `Replies on tickets the pipeline posted on or filed${mentionsOn(p) ? ', and mentions of you,' : ''}` : 'Mentions of you'} are raised in the session too; an answer is drafted, gated and held for your yes.`, ''] : null,
    c.watched ? [fence, ''] : null,
    '## Install', '', '```', `node scripts/onboard.mjs            # finds the test project${c.watched ? `, asks for your ${t.label} email and API token` : ''}`, '```', '',
    `It checks Claude Code (${ob.minClaudeCode} or later), \`gh\` and your read access to the repositories${ob.connector ? `, and that the ${ob.connector.name} connector is signed in (it offers to sign in when it is not)` : ''}.${c.watched ? ` It reads your ${t.label} account from your token${t.fence === 'tester-field' ? ' (you become the tester the pipeline works for)' : ''},` : ''} writes \`~/.config/${c.qaName}/env\`, installs Achilles from GitHub and this mod, and runs \`doctor\`. Details, the optional filters and the webhook: [\`docs/setup.md\`](docs/setup.md).`, '',
    `Start it: open Claude Code in your test project checkout and type \`${cmd}\`. It checks the setup, starts the watcher in the background (it keeps reading ${c.watched ? `${t.label} and ` : ''}PRs after the session closes) and checks for a claim every 30 seconds; each claim is handed to that session to run, one at a time. \`${cmd} status\` shows where it is, \`${cmd} stop\` ends it. \`${cmd} test <KEY>\` tests one ticket on ${c.sharedName} now: it is claimed at once, outside the fence and without waiting for a ${t.label} change, and runs in that session like any claim (one at a time; it waits for a claim in flight). Asking the agent to test a ticket does the same. Keep the session open while you want stages to run.`, '',
    table(['Part', 'What it is'], [
      ['`hooks/register.ts`', `\`${cmd}\`: the loop itself (background watcher, claim check, hand-over to the session)`],
      ['`scripts/daemon.mjs`', 'Starts, stops and reports the background watcher'],
      ['`skills/pickup`', 'How the agent runs each claimed stage and records it'],
      c.owners.prework === 'qa' || c.owners.signoff === 'qa' ? [[c.owners.prework === 'qa' ? '`skills/prework`' : null, c.owners.signoff === 'qa' ? '`skills/signoff`' : null].filter(Boolean).join(', '), 'The first and the last stage'] : null,
      ['`skills/post`', 'The one path for outbound writes'],
      ['`scripts/qa.mjs`', 'Watchers, queue, stage choice, gate, proofs, attachments (no dependencies)'],
      ['`scripts/onboard.mjs`', 'Installs and updates this machine (`config/onboard.json` holds what it checks)'],
      ['`config/pipeline.json`, `config/grants.json`', 'The team\'s facts and permissions, shared by every QA engineer'],
      ['`reference/`', `Lifecycle, routing, report shape, question priority, environments, test data, product, ${t.label}${c.native.length ? ', native apps' : ''}, the team's conventions`],
    ].filter(Boolean)), '',
    `Change the mod by changing ${PROFILE} and building again. Generic QA rules stay in Achilles and are cited, never restated here. Everything that names a board, field, status, environment or person of this team lives here.`, '',
    'Tests: `npm test` (Node\'s own runner, no install). They include a check of this team\'s own `config/`.',
  );
}

// The tunnel and the tracker's automation rule that feed the listener. Jira only: the other trackers are not watched.
function webhook(c) {
  const { p } = c;
  const t = p.tracker;
  const E = c.tokens.__MOD_ENV__;
  const tunnel = `${c.qaName}-<you>`;
  return ['## 2. Optional: the webhook', '',
    `The poll alone works (every ${p.posting.pollMinutes} minutes); the webhook makes a stage start within seconds of a ticket move (for example to ${t.statuses.merged[0]}).`, '',
    `1. **Shared secret**, kept in the env file and in the ${t.label} rule only: \`node scripts/onboard.mjs --webhook\` adds \`${E}_WEBHOOK_PATH\` and \`${E}_WEBHOOK_TOKEN\`.`,
    `2. **Tunnel.** The listener binds to \`127.0.0.1:17091\` (\`listener.port\`) and ${t.label} Cloud needs a public HTTPS address that forwards to it. A VPN is not one. A named cloudflared tunnel gives a stable URL and needs a hostname in a Cloudflare-managed domain:`,
    '   ```', '   cloudflared tunnel login', `   cloudflared tunnel create ${tunnel}`, `   cloudflared tunnel route dns ${tunnel} <host>`, `   cloudflared tunnel run --url http://127.0.0.1:17091 ${tunnel}`, '   ```',
    `3. **${t.label} Automation rule** on project ${t.project} (needs project admin), one per QA engineer: *Project settings → Automation → Create rule*.`,
    '   - Trigger: **Work item transitioned** (any status).',
    `   - Condition: **Work item fields condition**, Issue type is one of ${followedTypes(c).join(', ')}. Your machine applies the fence; it re-reads every ticket before it acts.`,
    `   - Action: **Send web request**. URL \`https://<host>/<${E}_WEBHOOK_PATH>\`, method POST, headers \`X-QA-Token: <${E}_WEBHOOK_TOKEN>\` and \`Content-Type: application/json\`, body *Custom data*:`,
    '     ```json', '     {"key":"{{issue.key}}","status":"{{issue.status.name}}","type":"{{issue.issueType.name}}","parent":"{{issue.parent.key}}"}', '     ```',
    '   The listener answers 204 to a valid request and a bodyless 404 to anything else.', ''];
}

export function qaSetup(c) {
  const { p } = c;
  const E = c.tokens.__MOD_ENV__;
  const t = p.tracker;
  const ob = onboarding(c, 'qa');
  const tp = testProject(c);
  const vars = (p.variables ?? []).map((v) => `\`${v.name}\` (${v.where})`);
  const shared = c.sharedEnv;
  const key = (n) => (t.project ? `${t.project}-${n}` : `KEY-${n}`);
  const old = Object.keys(legacyEnv(p));
  const clone = tp.clone ? `; without one, onboarding offers to clone it (\`gh repo clone ${tp.clone.repo}\`${tp.clone.submodule ? `, then \`git submodule update --init ${tp.clone.submodule}\` in it` : ''})` : '';
  return lines(
    '# Setup', '',
    `${c.qaName} runs on a QA engineer's machine${c.watched ? ` and works on ${{ 'tester-field': 'the tickets whose **tester** is that engineer', team: 'the tickets of the team', project: 'the tickets of the project' }[t.fence]}` : ''}.${c.stagesOf('dev').length ? ` The developer's side (${quoted(c.stagesOf('dev'))}), testing their draft PR before review, is ${c.hasDev ? `the ${c.devName} mod on their machine` : 'not part of this mod'}.` : ''}`, '',
    '## 1. Install', '',
    `Prerequisites: Node 20 or later, \`git\`${c.prWatched ? `, \`gh\` signed in with access to ${quoted(p.code.repos.map((r) => r.name))}` : ''}, Claude Code ${ob.minClaudeCode} or later${ob.connector ? ` with the ${ob.connector.name} connector signed in (onboarding checks \`claude mcp list\` and offers \`claude mcp login\` when it is not)` : ''}, a checkout of the test project \`${tp.name}\` with \`npm ci\` done${clone}${c.watched ? `, a ${t.label} API token for your own account${ob.token ? ` (${ob.token.url})` : ''}` : ''}${shared ? `, and on ${shared.name}: ${c.lower(shared.account)}` : ''}.${vars.length ? ` Settings a run needs: ${vars.join(', ')}.` : ''}`, '',
    shared?.rules?.length ? [`On ${shared.name}:`, '', bullets(shared.rules), ''] : null,
    '```', `node scripts/onboard.mjs                      # finds the test project; asks for ${c.watched ? 'your email and token' : 'what this machine needs'}`,
    'node scripts/onboard.mjs --dry-run            # shows what it would change, changes nothing',
    'node scripts/onboard.mjs --update             # later: latest Achilles and this mod', '```', '',
    'Optional filters:', '',
    '```', `node scripts/onboard.mjs --assignee <${t.label} account id>   # only one developer's tickets (a pilot)`,
    `node scripts/onboard.mjs --exclude ${key(1)},${key(2)}${' '.repeat(Math.max(1, 21 - key(1).length * 2))}# tickets the pipeline never touches (tested by hand)`, '```', '',
    `Then run \`/reload-plugins\` in any open Claude Code session, open Claude Code in the test project and type \`/${c.qaName}\`. Leave that session open: the watcher keeps running in the background without it (log: \`.achilles/${c.qaName}/watch.log\`), but stages run in the session. \`/${c.qaName} stop\` ends both.`, '',
    `The settings file, if you write it by hand (\`~/.config/${c.qaName}/env\`, readable only by you):`, '',
    '```', `${E}_WORKSPACE=<absolute path of the ${tp.name} checkout>`,
    t.fence === 'tester-field' ? `${E}_TESTER=<your ${t.label} account id>          # onboard reads it from your token` : null,
    `${E}_ASSIGNEE=                              # optional: one developer's account id`,
    `${E}_EXCLUDE=                               # optional: ${key(1)},${key(2)}`,
    c.watched ? 'TRACKER_EMAIL=<you>\nTRACKER_API_TOKEN_FILE=~/.config/tracker-token    # a file holding only the token; or TRACKER_API_TOKEN=<token>' : null,
    '```', '',
    old.length ? [`A settings file from an earlier version still works: ${quoted(old)} ${old.length === 1 ? 'is' : 'are'} read as ${quoted(old.map((k) => legacyEnv(p)[k]))}. \`node scripts/onboard.mjs --update\` rewrites ${old.length === 1 ? 'it' : 'them'}, and \`doctor\` says when old names are in use.`, ''] : null,
    c.watched ? webhook(c) : null,
    '## Switches', '', 'In `config/pipeline.json`, shared by everyone who runs the mod:', '',
    table(['Key', 'Does'], [
      ['`posting.mode`', '`confirm` holds writes for your yes; `auto` posts after the gate'],
      ['`writes.qa`', 'What this pipeline may post'],
      ['`stageOwners`', 'Which machine runs each stage; `null` switches a stage off'],
      ['`follow`', 'Reported tickets, heads-ups, replies and mentions'],
      ['`poll.minutes`', 'Poll interval'],
      ['`outbound`', 'Paths the gate refuses, comment limits, ticket templates'],
    ]), '',
    '`config/grants.json` lists the only ticket moves the mod may make. `config/onboard.json` is what onboarding checks and installs.', '',
    `These files are rendered from ${PROFILE}. A lasting change goes into the profile, then the mod is built again; a hand edit here is overwritten by the next build.`, '',
    '## State', '',
    `Everything the pipeline remembers is under \`<workspace>/.achilles/${c.qaName}/\` (keep it out of version control): \`inbox.jsonl\`, \`cursor.json\`, \`watch.pid\`, \`watch.log\`, \`current.json\`, \`watch.json\`, \`headsups.json\`, \`reported.json\`, \`tickets/<KEY>.json\`, \`log.jsonl\`, \`moves.md\`, \`drafts/\`. Deleting \`current.json\` abandons the stage in flight; deleting \`watch.json\` makes the next poll re-announce every ticket, which is harmless.`,
  );
}

export function devReadme(c, st) {
  const { p } = c;
  const cmd = `/${c.devCommand}`;
  const envs = c.prEnvs.length ? c.prEnvs : [];
  const ob = onboarding(c, 'dev');
  const tp = testProject(c);
  const t = p.tracker;
  const repo = ob.marketplace.repo;
  const script = repo ? `${repo.split('/')[1]}/${c.devName}/scripts/onboard.mjs` : `${c.devName}/scripts/onboard.mjs`;
  const tool = (n) => `\`${c.tokens.__DEV_MOD_TOOL__}_${n}\``;
  const needs = envs.filter((e) => e.needsAccount).map((e) => `\`${e.id}\``);
  const follow = st?.tracker.followReported;
  return lines(
    `# ${c.devName}`, '',
    `A QA stage for ${p.team.name} developers, between opening a **draft PR** and marking it **ready for review**. Your development agent hands the PR over; Achilles tests it against the ticket's acceptance criteria on your machine, with its own orchestrator and experts, in the background; the verdict comes back into your session. You decide what gets posted and which tests are kept.`, '',
    p.code.tests.inRepo ? `Tests live in \`${tp.name}\`, in your product repository.`
      : tp.temporary ? `> **Temporary arrangement.** Until ${tp.temporary.replace(/\.$/, '')}, QA runs in a headless Claude session in the \`${tp.name}\` checkout, and kept specs land there, not in your product repository. The handover convention stays the same when that changes.`
        : `Tests live in \`${tp.name}\`, a project of its own: QA runs there and kept tests land there, not in your product repository.`, '',
    '## Install', '',
    `You need Claude Code ${ob.minClaudeCode} or later${ob.connector ? ` with the ${ob.connector.name} connector (the onboarding script checks it is signed in and offers to sign in when it is not)` : ''}, and read access on GitHub to ${quoted(ob.access)}.`, '',
    '1. Run the onboarding script in a terminal:', '',
    '   ```', `   ${repo ? `gh repo clone ${repo} && ` : ''}node ${script}`, '   ```', '',
    `   It checks your tools (\`node\`, \`git\`, \`gh\` signed in, the Claude Code version), finds the test project checkout${tp.clone ? ` or clones \`${tp.clone.repo}\`${tp.clone.submodule ? ` with its \`${tp.clone.submodule}\` submodule` : ''}` : ''} and runs \`npm ci\`, installs Achilles from GitHub, installs this mod, and asks where your PR build runs${envs.length ? ` (${envs.map((e) => `\`${e.id}\``).join(' or ')})` : ''} and the app URL${needs.length ? `, and, for ${needs.join(' or ')}, a test account of your own` : ''}. The password goes to secure storage, never to a file. It asks before replacing anything; \`--dry-run\` shows what it would do. Later, \`node ${script} --update\` pulls the latest Achilles and this mod.`,
    `2. In a Claude session in your product repository, run \`${cmd} setup\`. It checks the prerequisites again, reads how you work${p.code.devAgents ? ` (${p.code.devAgents})` : ''} and proposes the few lines that make your development agent hand over after the draft PR. It writes them only on your yes.`, '',
    `Without the script: \`/plugin marketplace add ${market(c)}\`, \`/plugin install ${c.devName}@${p.mod.name}\`, then \`/plugin configure ${c.devName}@${p.mod.name}\` for the settings (Achilles, the checkout and \`npm ci\` are then up to you).`, '',
    '## Use', '',
    table(['You', 'Does'], [
      [`\`${cmd}\``, 'Opens the QA pane: runs, PRs, commits, verdicts'],
      [`\`${cmd} [PR] [--ticket KEY] [--env …] [--risk "…"] [--out "…"]\``, 'Hands a draft PR over by hand: your agent reads the ticket\'s criteria and hands over'],
      [`\`${cmd} answer <run> <text>\``, 'Answers a run\'s questions'],
      [`\`${cmd} keep <run> S1,S3\` or \`none\``, 'Your call on which scenarios stay in the suite'],
      [`\`${cmd} status\``, 'Lists runs'],
      follow ? [`\`${cmd} reported\``, 'The open tickets you reported, and whether QA follows each'] : null,
      follow ? [`\`${cmd} track <KEY> yes|no\``, 'Your answer for one of them'] : null,
    ].filter(Boolean)), '',
    follow ? [`**Tickets you report.** With your ${t.label} email and token set (the onboarding script asks; both optional), the mod reads the open ${st.tracker.reportedTypes.join(', ')} tickets you reported, whatever their refinement state, every ${st.poll.minutes} minutes. Your agent asks you once per ticket whether QA should test it. On yes, each open PR that names the ticket or one of its work items is offered for a handover on every new commit, whoever opened it.`, ''] : null,
    `Your development agent uses the same through the ${tool('handover')}, ${tool('answer')} and ${tool('keep')} tools. The convention is in [\`reference/handover.md\`](reference/handover.md).`, '',
    envs.length ? ['## Where your PR build runs', '', table(['Environment', 'What', 'Data', 'Account'], envs.map((e) => [`\`${e.id}\` ${e.name}`, e.access ?? e.url ?? '', e.data, e.account])), ''] : null,
    '## Rules every run carries', '',
    bullets(briefRules(c, { machine: 'dev' }).map((r) => `**${r.title}.** ${r.text}`)), '',
    '## What it does on its own', '',
    bullets(['After a PR is created, it reminds the agent to hand over.', 'After a PR is marked ready without a QA pass on the head commit, it warns you. It never blocks.']), '',
    '## Why the handover carries the criteria', '',
    `The QA session runs headless, where Claude's ${t.label} connector is not available, and with only the test project's settings, so your own session hooks cannot stall it. ${c.watched ? `Your development agent reads the ticket and passes its acceptance criteria verbatim` : 'You paste the ticket\'s acceptance criteria and your agent passes them verbatim'}; anything missing comes back as a question.`, '',
    '## Where things are', '',
    `Each run's state is under \`<workspace>/.achilles/${c.devName}/<run>/\`: \`brief.md\` (what QA was told), \`result.json\`, \`comment.md\` (the PR comment draft), \`err.log\`. Runs survive closing your session; the outcome is delivered the next time a session opens in the same folder.`, '',
    `Nothing is posted without your yes. Nothing is committed or pushed by QA. The team's values are in \`config/stage.json\`, rendered from ${PROFILE}.`,
  );
}

export function rootReadme(c) {
  const { p } = c;
  return lines(
    `# ${p.mod.title}`, '',
    `QA mods for team ${p.team.name} (${p.product.name}), built with the Achilles mod builder from \`profile.json\`. They carry the team's workflow; the QA method itself is [Achilles](https://github.com/civitas-cerebrum/achilles).`, '',
    table(['Folder', 'For', 'Start'], [
      c.hasQa ? [`[\`${c.qaName}/\`](${c.qaName})`, `QA engineers: ${c.stagesOf('qa').map((s) => STAGE_TITLE[s].toLowerCase()).join(', ')}`, `\`node ${c.qaName}/scripts/onboard.mjs\`, then \`/${c.qaName}\``] : null,
      c.hasDev ? [`[\`${c.devName}/\`](${c.devName})`, 'Developers: the QA stage between draft PR and ready for review', `\`node ${c.devName}/scripts/onboard.mjs\`, then \`/${c.devCommand} setup\``] : null,
    ].filter(Boolean)), '',
    `Install from a marketplace once this folder is pushed: \`/plugin marketplace add ${market(c)}\`, then \`/plugin install <name>@${p.mod.name}\`.`, '',
    '## Changing the mods', '',
    'The profile is the source. To change a rule, a person, an environment or a template: edit `profile.json` (or run the builder\'s interview again on it), then build again into this folder. Files the build renders are listed in `.mod-builder.json`; the engine and its tests come from the builder\'s templates and are replaced on every build.', '',
    c.hasQa ? `Team answers collected while testing (accepted behaviour, who owns a domain) are added by the pipeline to the conventions file (\`${c.qaName}/reference/teams/${c.teamSlug}.md\`), below its learned marker or in a block marked as learned under a topic. A build keeps both. A conventions file the team kept before is named in the profile (\`team.conventionsFile\`) and imported once, on the first build; after that the built file is where conventions are kept.` : null,
  );
}
