import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gate, questions, stripPriority } from '../scripts/lib/outbound.mjs';
import { config } from './fixtures/config.mjs';

const cfg = config();

test('the gate refuses signatures and unreadable paths, and holds in confirm mode', () => {
  assert.deepEqual(gate({ kind: 'ticket-comment', text: 'AC1 passes on staging.', cfg }), { ok: true, problems: [], hold: true, transition: undefined });
  const bad = gate({ kind: 'pr-comment', text: 'See docs/evidence/ACM-1/x.png\n\nCo-Authored-By: Claude <x>', cfg });
  assert.equal(bad.ok, false);
  assert.equal(bad.problems.length, 2);
  for (const text of ['Generated with [Claude Code]', 'As an AI I think', 'see https://claude.ai/code/x', 'done 🤖', 'Claude-Session: abc']) {
    assert.equal(gate({ kind: 'ticket-comment', text, cfg }).ok, false, text);
  }
  assert.equal(gate({ kind: 'ticket-comment', text: 'ok', cfg: config({ posting: { mode: 'auto' } }) }).hold, false);
});

test('writes per role: the qa machine posts every granted kind; a dev machine only PR comments', () => {
  for (const kind of ['pr-comment', 'ticket-comment', 'ticket', 'attachment']) assert.equal(gate({ kind, text: 'ok', cfg }).ok, true, kind);
  assert.match(gate({ kind: 'nonsense', cfg }).problems[0], /--kind must be one of pr-comment, ticket-comment, ticket, attachment, transition/);
  const dev = config({ mod: { role: 'dev' } });
  assert.equal(gate({ kind: 'pr-comment', text: 'ok', cfg: dev }).ok, true);
  assert.match(gate({ kind: 'ticket-comment', text: 'ok', cfg: dev }).problems.join(' '), /the dev machine may not post a ticket-comment \(config writes.dev\)/);
  const none = config({ writes: { qa: null } });
  assert.equal(gate({ kind: 'pr-comment', text: 'ok', cfg: none }).ok, false, 'no writes listed: nothing may be posted');
});

test('only granted transitions pass, citing config/grants.json', () => {
  assert.equal(gate({ kind: 'transition', transition: { type: 'Story', from: 'Awaiting QA', to: 'QA passed' }, cfg }).transition, 'Approve');
  assert.match(gate({ kind: 'transition', transition: { type: 'Task', from: 'Awaiting QA', to: 'QA passed' }, cfg }).problems[0], /Task Awaiting QA → QA passed is not in config\/grants.json/);
  assert.equal(gate({ kind: 'transition', transition: { type: 'Story', from: 'QA passed', to: 'Merged' }, cfg }).ok, false);
  assert.equal(gate({ kind: 'transition', cfg: { ...cfg, grants: { transitions: [] } }, transition: { type: 'Story', from: 'Awaiting QA', to: 'QA passed' } }).ok, false);
});

test('brevity: long comments, long paragraphs, many questions; automation talk only when refused', () => {
  assert.equal(gate({ kind: 'ticket-comment', text: '**Re-test on staging: fixed.** A manager from another department now gets "no permission". 3 of 3.', cfg }).ok, true);
  const long = Array.from({ length: 40 }, (_, i) => `Line ${i} says what we did in some detail.`).join('\n\n');
  assert.match(gate({ kind: 'ticket-comment', text: long, cfg }).problems.join(' '), /words; a ticket-comment stays under 180/);
  const para = Array.from({ length: 70 }, () => 'word').join(' ');
  assert.match(gate({ kind: 'ticket-comment', text: para, cfg }).problems.join(' '), /paragraph\(s\) over 60 words/);
  const qs = ['**Q1.** [high] a?', '**Q2.** [high] b?', '**Q3.** [high] c?', '**Q4.** [high] d?', '**Q5.** [high] e?'].join('\n\n');
  assert.match(gate({ kind: 'ticket-comment', text: qs, cfg }).problems.join(' '), /asks 5 questions/);
  assert.match(gate({ kind: 'pr-comment', text: 'All 11 automated checks passed.', cfg }).problems.join(' '), /test automation/);
  assert.equal(gate({ kind: 'pr-comment', text: 'All 11 automated checks passed.', cfg: config({ outbound: { refuseAutomationTalk: false } }) }).ok, true);
  assert.equal(gate({ kind: 'ticket', text: long, cfg }).problems.some((p) => /words/.test(p)), false, 'a new ticket has no comment brevity');
  const list = ['**Fixed.**', '', ...Array.from({ length: 6 }, (_, i) => `- Item ${i}: a short line of about twelve words that says one clear thing.`)].join('\n');
  assert.equal(gate({ kind: 'ticket-comment', text: list, cfg }).problems.some((p) => /paragraph/.test(p)), false, 'one paragraph per list item');
});

test('ticket templates come from config: required and allowed headings, word caps, summary cap, no code identifiers', () => {
  const bug = ['## Summary', 'Managers cannot send a document-only addendum.', '## Environment', 'Staging.', '## Evidence', 'repro.mp4 attached.'].join('\n');
  const issue = (type, text, c = cfg) => gate({ kind: 'ticket', text, transition: { type }, cfg: c }).problems;
  assert.deepEqual(issue('Bug', bug), []);
  assert.match(issue('Bug', `${bug}\n## Steps\nx`).join(' '), /"## Steps" is not a Bug heading \(ticket template for Bug in config\/pipeline.json/);
  assert.match(issue('Bug', `${bug}\nIt calls \`POST /api/orders/1\`.`).join(' '), /API endpoint|HTTP call/);
  assert.match(issue('Bug', `${bug}\nSee src/orders/send.ts for it.`).join(' '), /a file path/);
  assert.match(issue('Bug', '## Summary\nx').join(' '), /needs the heading "## Environment"/);
  assert.match(issue('Bug', bug.replace('Managers cannot', Array.from({ length: 30 }, () => 'w').join(' '))).join(' '), /the Summary is \d+ words; the template cap is 25/);
  assert.match(issue('Bug', `${bug}\n${Array.from({ length: 320 }, () => 'word').join(' ')}`).join(' '), /the template cap is 300/);
  assert.deepEqual(issue('Rework', '## Root cause\n`OrderBuilder.ts:80`\n## Test notes\nsteps'), [], 'engineer audience: identifiers allowed');
  assert.match(issue('Rework', '**Description:** x').join(' '), /a Rework uses the template headings/);
  assert.deepEqual(issue('Story', 'anything at all\n```code```'), [], 'a type without a template is not shape-checked');
  assert.deepEqual(issue(undefined, 'no type given'), []);
  const loose = config({ outbound: { templates: { Bug: { required: ['Summary'], allowed: null } } } });
  assert.deepEqual(issue('Bug', '## Summary\nx\n## Anything\ny', loose), [], 'no allowed list: any extra heading passes');
});

test('questions carry a priority: critical and high are asked, medium goes to Dev notes, low to Notes', () => {
  const problems = (text, kind = 'ticket-comment') => gate({ kind, text, cfg }).problems;
  const draft = (...lines) => ['**Fails on AC3, no blocker.**', '', ...lines].join('\n');
  assert.match(problems(draft('**Questions**', '1. Dana: should step 2 show hours and minutes?')).join(' '), /has no priority; tag it \[critical\] or \[high\].*reference\/questions.md/);
  assert.match(problems(draft('**Questions**', '1. [medium] Lee: should the server refuse a second Generate?')).join(' '), /is \[medium\] under questions; a \[medium\] item goes under Dev notes/);
  assert.match(problems(draft('### Questions', '- [low] The PR links the wrong ticket.')).join(' '), /a \[low\] item goes under Notes/);
  assert.match(problems('Q1 @Robin Day: should the notice stay?').join(' '), /has no priority/, 'a Q-labelled line is a question wherever it stands');
  assert.deepEqual(problems(draft('**Questions**', '1. [high] Dana: should step 2 show hours and minutes?', '2. [critical] Robin: may a candidate change country?')), []);
  assert.deepEqual(problems(draft('**Dev notes**', '- [medium] Lee: should the server refuse a second Generate? To discuss.', '- Lee: the hidden older draft was not tested.', '', '**Notes**', '- [low] The PR description links ACM-12.', '- The header shows the first balance.')), []);
  assert.match(problems(draft('**Dev notes**', '- [high] Lee: is data lost here?')).join(' '), /a \[high\] item goes under Questions/);
  assert.match(problems(draft('**Notes**', '- [medium] Lee: to discuss.')).join(' '), /a \[medium\] item goes under Dev notes/);
  assert.match(problems(draft('**Notes**', '- Is the header intended?')).join(' '), /a Notes line is a plain statement/);
  assert.match(problems(draft('**Notes**', '- @[Dana Fox](abc) the header shows the first balance.')).join(' '), /tags someone/);
  assert.deepEqual(problems(draft('1. Log in.', '2. Open the page.', '', '**Next step**', '- Re-test on staging.')), [], 'numbered steps and other sections are not questions');
  const bug = ['## Summary', 'Managers cannot send an addendum.', '## Environment', 'Staging.', '## Evidence', 'repro.mp4 attached.', '## Open questions'].join('\n');
  assert.match(gate({ kind: 'ticket', text: `${bug}\n1. Robin: is this intended?`, transition: { type: 'Bug' }, cfg }).problems.join(' '), /has no priority/);
  assert.deepEqual(gate({ kind: 'ticket', text: `${bug}\n1. [high] Robin: is this intended?\n## Notes\n[low] Seen 3 of 3.`, transition: { type: 'Bug' }, cfg }).problems, []);
});

test('the posted text carries no priority tags, and only asked questions count against the limit', () => {
  const draft = ['**Questions**', '1. [high] Dana: a?', '**Q2.** [critical] Robin: b?', '', '**Dev notes**', '- [medium] Lee: c?', '', '**Notes**', '[low] d.', '', 'The label "[high]" in the app stays.'].join('\n');
  assert.equal(stripPriority(draft), ['**Questions**', '1. Dana: a?', '**Q2.** Robin: b?', '', '**Dev notes**', '- Lee: c?', '', '**Notes**', 'd.', '', 'The label "[high]" in the app stays.'].join('\n'));
  assert.deepEqual(questions(draft).map((q) => [q.section, q.priority]), [['questions', 'high'], ['questions', 'critical'], ['dev notes', 'medium'], ['notes', 'low'], ['notes', undefined]]);
  const many = ['**Questions**', '1. [high] a?', '2. [high] b?', '3. [high] c?', '4. [critical] d?', '', '**Dev notes**', '- [medium] Lee: e?', '- [medium] Lee: f?'].join('\n');
  assert.deepEqual(gate({ kind: 'ticket-comment', text: many, cfg }).problems, []);
  assert.match(gate({ kind: 'pr-comment', text: many, cfg }).problems.join(' '), /asks 4 questions; keep at most 3/);
});
