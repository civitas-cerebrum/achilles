// The rules a built mod carries, as text: each capability the profile gives a team, checked on the fictional example.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from '../scripts/lib/profile.mjs';
import { LEARNED, build, importConventions, render } from '../scripts/lib/build.mjs';
import { code, labelled, lowerFirst, properNouns, unnest } from '../scripts/lib/render/context.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const acme = () => JSON.parse(readFileSync(join(root, 'examples', 'acme.profile.json'), 'utf8'));
const variant = (change) => { const p = acme(); change(p); return p; };
const files = (p = acme()) => render(p).files;
const tmp = () => mkdtempSync(join(tmpdir(), 'mod-builder-rules-'));

test('a run fails on any confirmed bug; the blocker definition only routes', () => {
  const pickup = files()['acme-qa/skills/pickup/SKILL.md'];
  assert.match(pickup, /`pass` when every criterion passes and no confirmed bug is open; `fail` otherwise/);
  assert.doesNotMatch(pickup, /no confirmed blocker/);
});

test('sign-off moves a proven child defect with the ticket, never a work item, and names the transition', () => {
  const f = files();
  const signoff = f['acme-qa/skills/signoff/SKILL.md'];
  assert.match(signoff, /A child Bug this pipeline opened under it moves with it when its own proofs pass .*; an unproven child holds the ticket\./);
  assert.match(signoff, /A Task or Rework is never moved\. Nothing moves to Merged, Released or Closed\./);
  assert.match(signoff, /It answers the transition's name \(`Approve`\)/);
  assert.match(signoff, /Runs on the QA engineer's machine/);
  assert.match(JSON.parse(f['acme-qa/config/grants.json']).note, /No Task or Rework is ever moved; nothing moves to Merged, Released, Closed\. Nothing else is ever moved\./);
});

test('pickup names what it never touches, the claim fields, and the reported ticket rules', () => {
  const pickup = files()['acme-qa/skills/pickup/SKILL.md'];
  assert.match(pickup, /Never touch the person's own uncommitted specs, the local `\.cache\/` folder or running containers\./);
  assert.match(pickup, /`ticket` \(the tested ticket: Story or Bug\), `subtask` \(the Task or Rework; null when a targeted claim tests the ticket as a whole\)/);
  assert.match(pickup, /Everything the person reported \(Story, Bug, Task, Rework\)/);
  assert.match(pickup, /staging runs as its Task or Rework items get there/);
  assert.match(pickup, /every write about it still waits for their yes/);
  assert.match(pickup, /An old claim from before reported tickets were followed by default/);
  assert.match(pickup, /\(the network or VPN down, the environment not up, the account locked\)/);
  assert.match(pickup, /only when running by hand, re-arm/);
  const post = files()['acme-qa/skills/post/SKILL.md'];
  assert.match(post, /\*\*Except\*\* on a ticket followed only because the person reported it/);
  assert.match(post, /not sent to product or design/);
  assert.match(post, /`\[medium\]` under `\*\*Dev notes\*\*` for the developer by name/);
});

test('the portability and reuse rules carry the switch, the id kinds and the team\'s additions', () => {
  const pickup = files()['acme-qa/skills/pickup/SKILL.md'];
  assert.match(pickup, /with only `E2E_ENV` changed\. Its data: each scenario gets an account/);
  assert.match(pickup, /No hard-coded account, invoice or client ids\. No skip on `E2E_ENV`/);
  assert.match(pickup, /home environment where it must be strongest/);
  assert.match(pickup, /List them with `npx playwright test --list` and the `@known-defect` tag\./);
  assert.match(pickup, /\*\*Test style\.\*\* A test written or kept reads like the rest of acme\/e2e: page objects/);
  assert.match(pickup, /state through the data service .*, for example a payment event or a bank transaction\./);
  assert.match(pickup, /Find the ticket's feature flag\(s\) in the ticket's Rollout section\./);
});

test('prose stays out of code spans; a leading path keeps its span', () => {
  assert.equal(code('E2E_ENV'), '`E2E_ENV`');
  assert.equal(code('JOURNEYS.md next to the workspace'), '`JOURNEYS.md` next to the workspace');
  assert.equal(code('the lower-cased key (abc-<n>), then a description'), 'the lower-cased key (abc-<n>), then a description');
  const f = files(variant((p) => { p.code.branchPattern = 'the work item key in lower case, then a description'; }));
  assert.match(f['acme-qa/reference/lifecycle.md'], /Branches: the work item key in lower case, then a description, merged/);
});

test('a ruling in the first person is refused; a named one is cited, with its words, where its rule is stated', () => {
  const bad = variant((p) => { p.rulings[0].text = 'Questions go through me first.'; });
  assert.ok(validate(bad).problems.some((m) => /rulings\[0\]\.text: written in the first person; name Sam Okafor/.test(m)));
  const f = files();
  assert.match(f['acme-qa/skills/post/SKILL.md'], /Posting mode is `confirm` \(Sam Okafor, 2026-11-03: "post the verdicts, keep the questions for me"\)/);
  assert.match(f['acme-qa/reference/routing.md'], /stops the user from going on with the journey\. \(Ines Moreau, 2026-10-14\)/);
  assert.match(f['acme-qa/reference/teams/payments.md'], /## Rulings[\s\S]*go through Sam Okafor first\. "post the verdicts/);
  const r = variant((p) => { p.rulings[0].rule = 'nowhere'; });
  assert.ok(validate(r).problems.some((m) => /rulings\[0\]\.rule/.test(m)));
});

test('defect templates: only the types QA files, only rows with content, the title and what is still allowed', () => {
  const p = variant((x) => { x.reporting.templates.push({ type: 'Task', audience: 'engineers', required: [], allowed: ['Summary', 'Context'], noCodeIdentifiers: false }); delete x.reporting.noTemplate; });
  assert.deepEqual(validate(p).problems, []);
  const d = files(p)['acme-qa/reference/defect-tickets.md'];
  assert.doesNotMatch(d, /## Task/);
  assert.match(d, /\| Title \| yes \| The problem as a client meets it, never the fix location\. \|/);
  assert.match(d, /Allowed: quoted user-visible text and the feature flag key\./);
  assert.match(d, /## Rework: engineers, no word cap/);
  assert.match(d, /Plain words, short lines/);
  const noContent = files(variant((x) => { x.reporting.templates[1].allowed.push('Context'); }))['acme-qa/reference/defect-tickets.md'];
  assert.doesNotMatch(noContent, /## Context/);
  assert.match(files()['acme-qa/skills/pickup/SKILL.md'], /\(Bug: product readers, at most 300 words, no code identifiers; Rework: engineers, no word cap, headings Summary, Root cause, Touchpoints, Test notes, Open questions\)/);
});

test('references: one standing rule said once, tracker facts and fence settings, question examples, report gate', () => {
  const dup = variant((p) => { p.testData.never.push('Never switch the billing plan of a shared account.'); });
  const env = files(dup)['acme-qa/reference/environments.md'];
  assert.equal(env.match(/billing plan of a shared account/g).length, 1);
  assert.match(files()['acme-qa/reference/environments.md'], /read-only \(staging, your own account\)\./, 'read-only is said once');
  const tr = files()['acme-qa/reference/tracker.md'];
  assert.match(tr, /The Component field \(customfield_10070\)/);
  assert.match(tr, /\(`ACME_QA_TESTER`, your Jira account id\); optionally only one developer's tickets \(`ACME_QA_ASSIGNEE`\); never the keys in `ACME_QA_EXCLUDE`/);
  assert.match(tr, /which the connector cannot upload/);
  const q = files()['acme-qa/reference/questions.md'];
  assert.match(q, /## Examples, from real comments[\s\S]*\*\*critical:\*\* "Ines, Tomasz: the currency/);
  const rep = files()['acme-qa/reference/report.md'];
  assert.match(rep, /Several questions or a test request for one person/);
  assert.match(rep, /or talks about test automation is refused/);
});

test('routing: the tracker\'s own priority rule, a comment per run, the lean machine, who the developer is, verdict ids', () => {
  const r = files()['acme-qa/reference/routing.md'];
  assert.match(r, /The Jira automation that changes a priority \(.*\) is Jira's own rule, not this definition\./);
  assert.match(r, /A ticket comment is posted on every `shared`, `shared-fix` run, pass or fail\./);
  assert.match(r, /No \.mp4 or \.webm recording, including in evidence capture/);
  assert.match(r, /Nothing is drafted or posted to Jira\./);
  assert.match(r, /\| the developer \(the work item's assignee, else the ticket's\) \|/);
  assert.match(r, /\| `spec-ambiguity`: a spec ambiguity/);
  assert.match(r, /no root-cause paths on a Story or Bug \(they go on the Task or Rework, or on the PR\)/);
  const l = files()['acme-qa/reference/lifecycle.md'];
  assert.equal((l.match(/read back on afterwards/g) ?? []).length, 1, 'the flag rule says it once');
});

test('pre-work names who to tag, where it may look and whether the PR environment serves the ticket', () => {
  const pw = files()['acme-qa/skills/prework/SKILL.md'];
  assert.match(pw, /each naming and tagging who should answer, per .* \(Design: Tomasz Lind; Product: Ines Moreau;/);
  assert.match(pw, /whether the PR-build environment \(Local stack\) can serve it/);
  assert.match(pw, /read-only \(staging, your own account\)\./);
  assert.match(pw, /Read the journey map \(`tests\/e2e\/docs\/journey-map\.md`\)/);
});

test('the developer brief is self-contained: no file it cannot open, no priority tags, its own machine\'s rules', () => {
  const f = files();
  const st = JSON.parse(f['acme-qa-stage/config/stage.json']);
  const rules = Object.fromEntries(st.brief.rules.map((r) => [r.id, r.text]));
  for (const [id, text] of Object.entries(rules)) assert.doesNotMatch(text, /reference\/|\.md\b/, `${id} names a file the QA session cannot see`);
  assert.equal(rules['negative-control'], undefined, 'the brief has its own negative-control line');
  assert.match(rules.questions, /critical: the answer decides whether the change can ship/);
  assert.match(rules.questions, /Write no priority tag in the comment draft/);
  assert.doesNotMatch(rules.questions, /split off/);
  assert.match(rules.lean, /no video in evidence capture either.*Video and the ticket comment come later, from QA on staging\./);
  assert.match(rules['third-party'], /its real test service: card payments through the payment provider's test mode or bank feeds through the bank aggregator's sandbox\./);
  assert.match(rules.platform, /iPhone 15/);
  assert.equal(st.workspace.specStyle, acme().code.tests.style);
  assert.deepEqual(st.tracker.reportedTypes, ['Story', 'Bug', 'Task', 'Rework']);
  const handover = f['acme-qa-stage/reference/handover.md'];
  assert.match(handover, /## This team's rules/);
  for (const r of st.brief.rules) assert.ok(handover.includes(`**${r.title}.** ${r.text}`), `handover carries ${r.id}`);
});

test('conventions: an existing file is imported once, a same-topic section joins the generated one, every bullet kept', () => {
  const dir = tmp();
  const old = ['# Payments: our conventions', '', 'Old header, replaced by the generated one.', '', '## Who to tag', '', '| The question is about | Tag | Source |', '| --- | --- | --- |',
    '| Payments or bank feeds | Noor Haddad | Ines Moreau, LED-300 |', '| Chargebacks | **Noor Haddad**, and Ines Moreau when it is a product decision | Noor Haddad, LED-302 |', '',
    '- Refunds: Noor Haddad (LED-301).', '', '## Paid invoices', '', '- **A paid invoice is locked.** (Ines Moreau, LED-120)', '  - Its PDF is regenerated from stored data.', '', '### Credit notes', '', '- A credit note never exceeds the invoice.', ''].join('\n');
  writeFileSync(join(dir, 'conventions.md'), old);
  const p = variant((x) => { x.team.conventionsFile = 'conventions.md'; });
  const out = join(dir, 'built');
  build(p, out, { base: dir });
  const file = join(out, 'acme-qa', 'reference', 'teams', 'payments.md');
  const first = readFileSync(file, 'utf8');
  for (const line of old.split('\n').filter((l) => /^\s*- /.test(l))) assert.equal(first.split('\n').filter((l) => l === line).length, 1, `kept once: ${line}`);
  assert.doesNotMatch(first, /Old header|as kept before/);
  assert.equal(first.match(/^#+ Who to tag$/gm).length, 1, 'one who-to-tag section');
  const tagSection = first.split('## Who to tag')[1].split(/^## /m)[0];
  assert.match(tagSection, /<!-- learned under "Who to tag": kept when the mod is built again -->/);
  assert.match(tagSection, /^- Refunds: Noor Haddad \(LED-301\)\.$/m, 'its bullets join the generated section');
  assert.match(tagSection, /^- Chargebacks: \*\*Noor Haddad\*\*, and Ines Moreau when it is a product decision\. Source: Noor Haddad, LED-302$/m, 'a row the table lacks becomes a bullet');
  assert.doesNotMatch(tagSection, /LED-300/, 'a row the generated table already carries is dropped');
  const below = first.split(LEARNED)[1];
  assert.match(below, /^### Paid invoices$/m);
  assert.match(below, /^#### Credit notes$/m);
  writeFileSync(file, first.replace('- Refunds: Noor Haddad (LED-301).', '- Refunds: Noor Haddad (LED-301).\n- Learned under the topic. (Ines Moreau, LED-998, 2026-12-01)') + '- Learned later. (Ines Moreau, LED-999, 2026-12-01)\n');
  build(p, out, { base: dir });
  const again = readFileSync(file, 'utf8');
  assert.equal(again.match(/A paid invoice is locked/g).length, 1, 'imported once');
  assert.equal(again.match(/Refunds: Noor Haddad/g).length, 1);
  assert.match(again, /Learned later/);
  assert.match(again.split('## Who to tag')[1].split(/^## /m)[0], /Learned under the topic/, 'what is learned under a topic stays there');
  build(p, out, { base: dir });
  assert.equal(readFileSync(file, 'utf8'), again, 'a rebuild changes nothing');
  assert.throws(() => build(variant((x) => { x.team.conventionsFile = 'missing.md'; }), join(dir, 'other'), { base: dir }), /team\.conventionsFile: .*missing\.md does not exist/);
  const { under, below: rest } = importConventions('## A\n\n- x\n\n## B\n\n- y\n', 'f.md', '## A\n\ntext\n');
  assert.equal(under.get('A'), '- x');
  assert.match(rest, /### B\n\n- y/);
});

test('conventions: a conventions file that is the built file itself is never imported into it', () => {
  const dir = tmp();
  const out = join(dir, 'built');
  build(acme(), out, { base: dir });
  const file = join(out, 'acme-qa', 'reference', 'teams', 'payments.md');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n- Learned while testing. (Ines Moreau, LED-990, 2026-12-02)\n`);
  const before = readFileSync(file, 'utf8');
  const p = variant((x) => { x.team.conventionsFile = 'built/acme-qa/reference/teams/payments.md'; });
  build(p, out, { base: dir });
  const once = readFileSync(file, 'utf8');
  assert.equal(once, before, 'the first rebuild leaves it as it was');
  build(p, out, { base: dir });
  assert.equal(readFileSync(file, 'utf8'), once, 'and so does the second');
  const bullets = once.split('\n').filter((l) => /^\s*- /.test(l));
  assert.equal(new Set(bullets).size, bullets.length, 'no bullet twice');
  const other = join(dir, 'next');
  build(p, other, { base: dir });
  const imported = readFileSync(join(other, 'acme-qa', 'reference', 'teams', 'payments.md'), 'utf8');
  assert.equal(imported.match(/Learned while testing\. \(Ines Moreau/g).length, 1, 'another build takes only what it learned');
  assert.equal(imported.match(/^## People$/gm).length, 1);
});

test('conventions header: this file wins, a later answer replaces, not a waiver; same-named topics join their section', () => {
  const t = files()['acme-qa/reference/teams/payments.md'];
  assert.match(t, /this file wins for this team/);
  assert.match(t, /A later answer from the same person replaces an earlier one: update the entry rather than adding a second one\./);
  assert.match(t, /not a defect waiver .* spec-versus-build question: tag Ines Moreau, Tomasz Lind and the developer\./);
  assert.match(t, /\(`customfield_10001` = `team-payments`, `tracker\.teamId` in `config\/pipeline\.json`\)/);
  assert.equal(t.match(/^## Who to tag$/gm).length, 1);
  assert.match(t, /When unsure: .*\n\n- Refund questions go to Noor Haddad/);
  assert.match(t, /\| Kofi Mensah \| Developer \| As the developer \(the work item's assignee, else the ticket's\): the implementation; a mismatch between spec, design and build \|/);
  assert.match(t, /\| Ines Moreau \| Product owner \| Product; a mismatch between spec, design and build \|/, 'a later item keeps no capital');
  assert.match(t, /\| The implementation: how it was built, a technical choice \| the developer \(the work item's assignee, else the ticket's\) \|/);
});

test('the command line logs a ruling with its words and the rule it settles', () => {
  const dir = tmp();
  const file = join(dir, 'p.json');
  writeFileSync(file, JSON.stringify(acme()));
  const cli = (...a) => spawnSync(process.execPath, [join(root, 'scripts', 'mod-builder.mjs'), ...a], { encoding: 'utf8' });
  assert.equal(cli('rule', file, '--who', 'Ines Moreau', '--text', 'Refunds are never partial.', '--quote', 'no partial refunds, ever', '--rule', 'never').status, 0);
  const saved = JSON.parse(readFileSync(file, 'utf8')).rulings.at(-1);
  assert.deepEqual([saved.quote, saved.rule], ['no partial refunds, ever', 'never']);
  assert.match(JSON.parse(render(JSON.parse(readFileSync(file, 'utf8'))).files['acme-qa-stage/config/stage.json']).brief.rules.find((r) => r.id === 'never').text, /\(Ines Moreau, \d{4}-\d{2}-\d{2}\)$/);
});

test('wording: no label twice, no capital mid-sentence unless a name, no parentheses inside parentheses', () => {
  const proper = properNouns(acme());
  assert.ok(proper.has('Jira') && proper.has('Noor') && !proper.has('Flag'));
  assert.equal(labelled('Leftovers', 'Test leftovers may be removed.'), 'Test leftovers may be removed.');
  assert.equal(labelled('Severity and priority', 'Severity is proposed; priority is left open.'), 'Severity is proposed; priority is left open.');
  assert.equal(labelled('Clean-up', 'The data service undoes its run.'), 'Clean-up: the data service undoes its run.');
  assert.equal(labelled('Clean-up', 'QDS undoes its run.'), 'Clean-up: QDS undoes its run.', 'an acronym keeps its capitals');
  assert.equal(lowerFirst('Noor Haddad answers.', proper), 'Noor Haddad answers.', 'a name keeps its capital');
  assert.equal(lowerFirst('Flag overrides need a token.', proper), 'flag overrides need a token.');
  assert.equal(lowerFirst('E-signing (a provider)', proper), 'e-signing (a provider)');
  assert.equal(unnest('a video, plus screenshots (none on a laptop)'), 'a video, plus screenshots; none on a laptop');
  assert.equal(unnest('moves it (seen in May) to review'), 'moves it, seen in May, to review');

  const p = variant((x) => {
    x.testData.leftovers = 'Test leftovers may always be removed, once no running test owns them.';
    x.routing.severity = 'Severity is proposed; priority is left to a human.';
    x.reporting.evidence.video = 'a Full HD video for a UI defect, plus screenshots (no video on a developer\'s machine)';
    x.environments[1].rules = ['Flag overrides on staging need a personal token.'];
    x.environments[0].needsAccount = true; x.environments[0].account = 'A staging account of your own (never the demo one)';
    x.tracker.automation = ['Creating a Rework moves the story back, priority raised (seen 2026-11-03).'];
  });
  const f = files(p);
  const all = Object.entries(f).filter(([k]) => /\.(md|json)$/.test(k) && k !== 'profile.json').map(([, v]) => v).join('\n');
  assert.doesNotMatch(all, /Leftovers: Test leftovers|Severity and priority: Severity|read-only \([^)]*read-only/);
  assert.doesNotMatch(all.replace(/\]\([^)]*\)/g, ']'), /\([^()]*\([^()]*\)[^()]*\)/, 'no nested parentheses (links aside)');
  assert.match(f['acme-qa/skills/pickup/SKILL.md'], /for inspection\. Test leftovers may always be removed/);
  assert.match(f['acme-qa/reference/defect-tickets.md'], /- Evidence: a Full HD video for a UI defect, plus screenshots \(no video on a developer's machine\)\.$/m);
  assert.match(f['acme-qa/reference/environments.md'], /- staging: flag overrides on staging need a personal token\./);
  assert.match(f['acme-qa/reference/routing.md'], /changes a priority \(creating a Rework moves the story back, priority raised; seen 2026-11-03\)/);
  assert.match(JSON.parse(f['acme-qa-stage/.claude-plugin/plugin.json']).userConfig.testEmail.description, /^Local stack: a staging account of your own \(never the demo one\)\.$/);
});

test('third parties are named by their integration, the test service as detail', () => {
  const p = variant((x) => { x.product.integrations.push({ name: 'Payroll providers', testService: 'the providers\' test services' }, { name: 'Receipt scan', testService: 'the receipt scan sandbox' }); });
  const f = files(p);
  const brief = JSON.parse(f['acme-qa-stage/config/stage.json']).brief.rules.find((r) => r.id === 'third-party').text;
  assert.match(brief, /payroll providers through the providers' test services/);
  assert.match(brief, /bank feeds through the bank aggregator's sandbox, payroll providers through/);
  assert.match(brief, /or the receipt scan sandbox\./, 'a service that carries the name stands alone');
  assert.match(f['acme-qa/reference/lifecycle.md'], /may call its real third-party test service: card payments through the payment provider's test mode/);
  assert.match(f['acme-qa/reference/test-data.md'], /## Third parties\n\nThird-party test services: integration tests only\.\n\n- Only a test/, 'a section of its own, not an indented aside');
});

test('the post skill and the pickup brief: blank lines around the held rules, the posting line, the connector hint, Achilles sections', () => {
  const f = files();
  const post = f['acme-qa/skills/post/SKILL.md'];
  assert.match(post, /found nothing\.\n\n   \*\*Except\*\*/);
  assert.match(post, /their yes\.\n\n   \*\*Always held:\*\*/);
  assert.match(post, /on their yes\.\n\n   \*\*Never asked:\*\*/);
  assert.match(post, /4\. \*\*Post\.\*\* Find the Atlassian connector's tools by keyword \(ToolSearch: "jira comment"\)\./);
  const pickup = f['acme-qa/skills/pickup/SKILL.md'];
  assert.match(pickup, /Find the Atlassian connector's tools by keyword \(ToolSearch: "jira issue"\)\./);
  assert.match(pickup, /entry A \(ticket-driven\) of Achilles `verify-change`/);
  assert.match(pickup, /findings-routing override \(reporting §9d\)/);
  assert.match(pickup, /\*\*Posting\.\*\* Confirmed and evidenced re-test verdicts .* and their attachments post without a yes; the asked questions wait for it/);
  assert.match(f['acme-qa/reference/report.md'], /Achilles `verify-change` \(reporting §9c\)/);
  assert.match(f['acme-qa/reference/routing.md'], /\(reporting §9d, filing the defects\)/);
  const manual = files(variant((x) => { x.tracker.kind = 'other'; delete x.tracker.site; delete x.tracker.project; }));
  assert.doesNotMatch(manual['acme-qa/skills/pickup/SKILL.md'], /ToolSearch/, 'no connector, no hint');
});

test('readmes and the handover convention: the developer mod is linked where it lives, conventions persist as built, where QA runs in words', () => {
  const f = files();
  assert.match(f['acme-qa/README.md'], /the \[acme-qa-stage\]\(https:\/\/github\.com\/acme\/qa-mods\) mod/);
  const local = files(variant((x) => { delete x.mod.marketplace; }));
  assert.match(local['acme-qa/README.md'], /the acme-qa-stage mod \(a folder next to this one in the marketplace\)/);
  assert.doesNotMatch(local['acme-qa/README.md'], /\]\(\.\.\/acme-qa-stage\)/);
  const root = f['README.md'];
  assert.doesNotMatch(root, /`team\.conventions`/);
  assert.match(root, /`team\.conventionsFile`\) and imported once, on the first build/);
  assert.match(root, /A build keeps both\./);
  const handover = f['acme-qa-stage/reference/handover.md'];
  assert.doesNotMatch(handover, /`workspace\.note`/);
  assert.match(handover, /## Where QA runs\n\nTemporary arrangement, until the team moves its end-to-end tests into the web repository: QA runs in acme\/e2e/);
  assert.match(handover, /When that changes, the handover convention stays the same\./);
});
