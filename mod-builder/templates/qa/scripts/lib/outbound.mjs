// The gate every outbound write passes: no AI signature or agent framing, no path a reader cannot open, brevity,
// question priorities, the team's ticket templates, only granted transitions, what this machine may write, and the
// posting mode. Limits and templates come from config/pipeline.json outbound; transitions from config/grants.json.

const SIGNATURES = [
  [/co-authored-by:\s*claude/i, 'a Co-Authored-By: Claude trailer'],
  [/claude-session:/i, 'a Claude-Session trailer'],
  [/generated (with|by) \[?claude/i, 'a "Generated with Claude" footer'],
  [/claude\.ai\/(code|chat|artifact)/i, 'a claude.ai link'],
  [/🤖/u, 'a robot emoji'],
  [/\b(as an ai|i am an ai|language model)\b/i, 'agent framing'],
  [/\b(anthropic|claude code)\b/i, 'a tool or vendor name'],
];

export function checkText(text, cfg) {
  const problems = [];
  for (const [re, what] of SIGNATURES) if (re.test(text)) problems.push(`carries ${what}`);
  for (const p of cfg.outbound.unreadablePaths ?? []) if (text.includes(p)) problems.push(`cites "${p}", which no reader can open`);
  return problems;
}

// Brevity: a comment says the verdict, what failed and what is asked, and nothing else. Limits per kind are in
// outbound.brevity; prose is counted after markup and code are stripped. With outbound.refuseAutomationTalk, a
// comment that talks about how it was tested (automation, suites, flakiness) is refused: readers need the result.
const AUTOMATION_TALK = /\b(automated (tests?|checks?)|test suite|spec files?|mutation|tracker tests?|known-defect|flak(y|iness)|playwright|stability runs?)\b/i;

export function checkBrevity(kind, text, cfg, qs = questions(text).filter(asked).length) {
  const b = cfg.outbound?.brevity?.[kind];
  const prose = text.replace(/```[\s\S]*?```/g, ' ').replace(/<[^>]+>/g, ' ').replace(/`[^`]*`/g, 'x').replace(/[|*#>_-]+/g, ' ');
  const problems = [];
  if (b) {
    const words = prose.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
    if (b.maxWords && words.length > b.maxWords) problems.push(`is ${words.length} words; a ${kind} stays under ${b.maxWords}. Keep the verdict, what failed and what is asked; move detail to the attachments or a new ticket`);
    // A blank line, a list item or a block tag starts a new paragraph: a bulleted list is one point per line.
    const paras = text.replace(/<\/(p|li|h\d)>/g, '\n\n').replace(/```[\s\S]*?```/g, ' ').replace(/<[^>]+>/g, ' ')
      .split(/\n\s*\n|\n(?=\s*(?:[-*•]|\d+[.)])\s)/).map((x) => x.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length);
    const long = b.maxParagraphWords ? paras.filter((n) => n > b.maxParagraphWords).length : 0;
    if (long) problems.push(`has ${long} paragraph(s) over ${b.maxParagraphWords} words; one point per short line`);
    const sentences = b.maxSentenceWords ? prose.split(/(?<=[.!?])\s+/).filter((x) => x.split(/\s+/).filter(Boolean).length > b.maxSentenceWords) : [];
    if (sentences.length) problems.push(`has ${sentences.length} sentence(s) over ${b.maxSentenceWords} words; split or cut them`);
    if (b.maxQuestions && qs > b.maxQuestions) problems.push(`asks ${qs} questions; keep at most ${b.maxQuestions}, merge or drop the rest, or offer a short call`);
  }
  if (cfg.outbound?.refuseAutomationTalk && ['pr-comment', 'ticket-comment'].includes(kind) && AUTOMATION_TALK.test(prose)) {
    problems.push(`talks about test automation ("${prose.match(AUTOMATION_TALK)[0]}"); readers need the product result, not how it was tested`);
  }
  return problems;
}

// Question priority (reference/questions.md). Each priority has one home:
//   [critical], [high]  asked: a numbered item under Questions (or Open questions), tagged after its number;
//   [medium]            for the developer, non-blocking: a line under Dev notes;
//   [low]               a plain statement under Notes: no question, nobody tagged.
// A line labelled Q1, Q2, … counts as a question wherever it stands. Tags are stripped from the posted text.
const HOME = { critical: 'questions', high: 'questions', medium: 'dev notes', low: 'notes' };
const WHERE = { questions: 'Questions, tagged [critical] or [high]', 'dev notes': 'Dev notes, addressed to the developer by name', notes: 'Notes, as a plain statement' };
const SECTION = /^(?:(?:open )?question|(dev(?:eloper)? )?note)s?:?$/i;
const HEADING = /^\s*(?:#{1,6}\s|<h\d|(?:<p>)?(?:<strong>|\*\*)[^*<]+(?:<\/strong>|\*\*):?\s*(?:<\/p>)?\s*$)/;
const MARK = /^\s*(?:<(?:p|li)>)?\s*(?:([-*•]\s+|\d+[.)])|(?:<strong>|\*\*)?(Q\d+)\b[.):]?(?:<\/strong>|\*\*)?)?[ \t]*/;
const TAG = /^\[(critical|high|medium|low)\][ \t]*/i;

export function questions(text) {
  let section = null;
  return text.split('\n').flatMap((line) => {
    const title = line.replace(/<[^>]+>|[*#]/g, '').trim();
    const s = title.match(SECTION);
    if (s || HEADING.test(line)) { section = s ? (s[1] ? 'dev notes' : /note/i.test(title) ? 'notes' : 'questions') : null; return []; }
    const m = line.match(MARK);
    const rest = line.slice(m[0].length);
    const priority = rest.match(TAG)?.[1].toLowerCase();
    const at = m[2] ? 'questions' : section;
    if (!title || !at || (at === 'questions' && !m[1] && !m[2] && !priority)) return [];
    return [{ section: at, priority, text: rest.replace(TAG, '').replace(/<[^>]+>/g, '').trim() }];
  });
}

const asked = (q) => q.section === 'questions' && HOME[q.priority] === 'questions';

export function checkQuestions(text) {
  return questions(text).flatMap((q) => {
    const name = `"${q.text.slice(0, 50)}${q.text.length > 50 ? '…' : ''}"`;
    if (q.priority && HOME[q.priority] !== q.section) return [`${name} is [${q.priority}] under ${q.section}; a [${q.priority}] item goes under ${WHERE[HOME[q.priority]]} (reference/questions.md)`];
    if (q.section === 'questions' && !q.priority) return [`the question ${name} has no priority; tag it [critical] or [high] after its number if the answer decides the verdict, a criterion or a severity. Otherwise move it to ${WHERE['dev notes']} (medium), or to ${WHERE.notes} (low) (reference/questions.md)`];
    if (q.section === 'notes' && /\?|@\[|@\p{Lu}|\{[A-Z]+\}/u.test(q.text)) return [`the note ${name} asks something or tags someone; a Notes line is a plain statement. A point for the developer goes under Dev notes`];
    return [];
  });
}

// The text as posted: readers never see the priority tags.
export const stripPriority = (text) => text.split('\n').map((line) => {
  const m = line.match(MARK);
  return m[0] + line.slice(m[0].length).replace(TAG, '');
}).join('\n');

// The team's ticket templates (outbound.templates, keyed by issue type): required and allowed headings, a word cap,
// a capped summary section, and for a product-audience type no code identifiers. A type without an entry is not
// shape-checked.
const IDENTIFIER = [
  [/```/, 'a code block'],
  [/(?:^|[\s(`])\/api\/[\w/{}<>-]+/m, 'an API endpoint'],
  [/\b[\w-]+\/[\w./-]+\.(?:php|ts|js|mjs|tsx|py|sql|json|ya?ml)\b/, 'a file path'],
  [/\b(?:GET|POST|PUT|PATCH|DELETE) \//, 'an HTTP call'],
  [/\b[a-z]+[A-Z]\w*\(\)/, 'a function name'],
];
const countWords = (s) => s.replace(/<[^>]+>/g, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function checkIssue(type, text, templates = {}) {
  const t = type ? templates[type] : null;
  if (!t) return [];
  const headings = [...text.matchAll(/^#{1,3}\s+(.+?)\s*$/gm)].map((m) => m[1].replace(/\*/g, '').trim());
  const required = t.required ?? [];
  const allowed = t.allowed ? [...new Set([...required, ...t.allowed])] : null;
  const where = `ticket template for ${type} in config/pipeline.json`;
  const problems = [];
  for (const h of required) if (!headings.includes(h)) problems.push(`a ${type} needs the heading "## ${h}" (${where})`);
  if (allowed && !required.length && !headings.length) problems.push(`a ${type} uses the template headings (${allowed.join(', ')})`);
  if (allowed) for (const h of headings) if (!allowed.includes(h)) problems.push(`"## ${h}" is not a ${type} heading (${where}: ${allowed.join(', ')})`);
  const words = countWords(text);
  if (t.maxWords && words > t.maxWords) problems.push(`a ${type} is ${words} words; the template cap is ${t.maxWords}`);
  if (t.summaryHeading && t.summaryMaxWords) {
    const section = (text.split(new RegExp(`^#{1,3}\\s+${escape(t.summaryHeading)}\\s*$`, 'm'))[1] ?? '').split(/^#{1,3}\s/m)[0];
    const n = section.split(/\s+/).filter(Boolean).length;
    if (n > t.summaryMaxWords) problems.push(`the ${t.summaryHeading} is ${n} words; the template cap is ${t.summaryMaxWords}`);
  }
  if (t.noCodeIdentifiers) for (const [re, what] of IDENTIFIER) if (re.test(text)) problems.push(`a ${type} is product-audience and carries ${what}; that belongs on a work item or the PR`);
  return problems;
}

export function checkTransition({ type, from, to }, grants) {
  const g = (grants?.transitions ?? []).find((t) => t.issueTypes.includes(type) && t.from === from && t.to === to);
  return g ? { ok: true, transition: g.transition } : { ok: false, problem: `${type} ${from} → ${to} is not in config/grants.json` };
}

export const KINDS = ['pr-comment', 'ticket-comment', 'ticket', 'attachment', 'transition'];
const ASKS = ['pr-comment', 'ticket-comment', 'ticket'];

export function gate({ kind, text = '', transition, cfg }) {
  if (!KINDS.includes(kind)) return { ok: false, problems: [`--kind must be one of ${KINDS.join(', ')}`], hold: true };
  const asks = ASKS.includes(kind);
  const posted = asks ? stripPriority(text) : text;
  const problems = [
    ...checkText(posted, cfg),
    ...checkBrevity(kind, posted, cfg, questions(text).filter(asked).length),
    ...(asks ? checkQuestions(text) : []),
    ...(kind === 'ticket' ? checkIssue(transition?.type, posted, cfg.outbound.templates) : []),
  ];
  if (!(cfg.writes?.[cfg.role] ?? []).includes(kind)) problems.push(`the ${cfg.role} machine may not post a ${kind} (config writes.${cfg.role})`);
  let granted;
  if (kind === 'transition') {
    const t = checkTransition(transition ?? {}, cfg.grants);
    if (t.ok) granted = t.transition;
    else problems.push(t.problem);
  }
  return { ok: problems.length === 0, problems, hold: cfg.posting.mode !== 'auto', transition: granted };
}
