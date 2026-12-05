// Everything the renderers derive from a valid profile, computed once.
import { MACHINE_LOCAL_PATHS, STAGES, devModName } from '../fields.mjs';

export const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const upper = (s) => s.replace(/-/g, '_').toUpperCase();
const lower = (s) => s.replace(/-/g, '_');

export const table = (head, rows) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`,
  ...rows.map((r) => `| ${r.map((c) => String(c ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} |`)].join('\n');
export const bullets = (list) => list.map((x) => `- ${x}`).join('\n');
export const quoted = (list) => list.map((x) => `\`${x}\``).join(', ');
export const lines = (...parts) => `${parts.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false).join('\n')}\n`;

// A profile value in a code span only when it is a token. Prose stays prose; a leading path keeps its span.
export function code(v) {
  if (!/\s/.test(v)) return `\`${v}\``;
  const [head, ...rest] = v.split(/\s+/);
  return /[./]/.test(head) && !/[()]/.test(head) ? `\`${head}\` ${rest.join(' ')}` : v;
}
// The rulings behind one rule, as a citation: " (Who, date)", with their words when asked for.
export function cite(p, rule, { quote = false } = {}) {
  const rs = (p.rulings ?? []).filter((r) => r.rule === rule);
  if (!rs.length) return '';
  return ` (${rs.map((r) => `${r.who}, ${r.date}${quote && r.quote ? `: "${r.quote}"` : ''}`).join('; ')})`;
}
// The words of the rulings behind one rule, as quote lines; empty when none was quoted.
export const quotes = (p, rule) => (p.rulings ?? []).filter((r) => r.rule === rule && r.quote).map((r) => `> "${r.quote}" (${r.who}, ${r.date})`);
// The team's additions to one brief rule, as sentences.
export const detail = (p, rule) => (p.stages.briefDetail ?? []).filter((d) => d.rule === rule).map((d) => d.text).join(' ');
// "a, b or c"
export const either = (list, word = 'or') => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} ${word} ${list.at(-1)}`);
// What each question priority means: the same words in the question reference and in every brief.
export const QUESTION_MEANING = {
  critical: 'decides whether the change can ship, or whether something is a defect at all: a security or privacy exposure, data loss or a silent data change, a blocked journey, a criterion that contradicts the design or the build',
  high: 'decides the expected behaviour of an acceptance criterion or of a fix, or changes a severity',
  medium: 'refines something or settles a consistency point, and does not change the verdict',
  low: 'is wording, cosmetic or nice to know',
};
// The ticket types QA files, with the template each follows, in one line each.
export function filedTemplates(c) {
  const t = c.p.tracker.types;
  const filed = [...new Set([t.rework, t.bug].filter(Boolean))];
  return c.p.reporting.templates.filter((x) => filed.includes(x.type));
}
export const templateLine = (x) => {
  const headings = x.allowed.filter((h) => x.required.includes(h) || (x.mapping ?? []).some((m) => m.heading === h));
  return `${x.type}: ${x.audience}, ${x.maxWords ? `at most ${x.maxWords} words` : 'no word cap'}${x.noCodeIdentifiers ? ', no code identifiers' : `, headings ${headings.join(', ')}`}`;
};
export const sentence = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
// A profile sentence spliced into another: its first letter lower-cased, unless it starts with an acronym, code or a
// proper noun (a word the profile capitalises mid-sentence somewhere; see properNouns).
export function lowerFirst(s, proper) {
  if (!s || !/^[A-Z](?![A-Z\d_])/.test(s)) return s;
  return proper?.has(s.match(/^[A-Za-z]+/)[0]) ? s : s.charAt(0).toLowerCase() + s.slice(1);
}
// Words a profile writes with a capital where no sentence starts: names of people, products, services, issue types.
export function properNouns(p) {
  const out = new Set();
  const visit = (v) => {
    if (typeof v === 'string') {
      for (const part of v.split(/[.!?;:]\s+|\n|[("“]/)) {
        for (const w of part.trim().split(/\s+/).slice(1)) { const m = w.match(/^[A-Z][a-z]+/); if (m) out.add(m[0]); }
      }
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === 'object') Object.values(v).forEach(visit);
  };
  visit(p);
  return out;
}
const STOP = new Set(['and', 'or', 'the', 'a', 'an', 'of', 'to', 'for', 'on', 'in', 'up']);
const stem = (w) => w.replace(/s$/, '');
// "Label: text", unless the text already opens with the label's word ("Leftovers" before "Test leftovers may …").
export function labelled(label, text, proper) {
  const words = new Set(label.toLowerCase().split(/[^a-z]+/).filter((w) => w && !STOP.has(w)).map(stem));
  const lead = text.toLowerCase().split(/[^a-z]+/).filter(Boolean).slice(0, 2).map(stem);
  return lead.some((w) => words.has(w)) ? text : `${label}: ${lowerFirst(text, proper)}`;
}
// Text that is about to sit inside parentheses, with its own parentheses opened up: a closing aside becomes "; …",
// one in the middle ", …,".
export const unnest = (s) => s.replace(/\s*\(([^()]*)\)(?=\s*[.;,]?\s*$)/, '; $1').replace(/\s*\(([^()]*)\)/g, ', $1,').replace(/,([.;,])/g, '$1');
export const stop = (s) => (/[.!?]$/.test(s.trim()) ? s : `${s}.`);
// Where pre-work may look, without a second "read-only": the sentence it lands in already says so.
export const lookAt = (p) => (p.stages.preworkLook ?? '').replace(/(^|,\s*|\s+)read-only\b\.?/gi, '').replace(/^[,\s]+|[,\s]+$/g, '') || null;

// The container type a ticket without a tester inherits its tester from; null when there is none ("none" answered).
export const containerOf = (p) => (p.tracker.types.container && p.tracker.types.container.toLowerCase() !== 'none' ? p.tracker.types.container : null);
// Whether mentions of the person are raised: its own answer, else the replies answer.
export const mentionsOn = (p) => p.posting.follow.mentions ?? p.posting.follow.replies;
// The fragments the outbound gate refuses: the machine-local ones every team needs, then the team's own.
export const unreadable = (p) => [...new Set([...MACHINE_LOCAL_PATHS, ...(p.reporting.unreadablePaths ?? [])])];

export const STAGE_TITLE ={ prework: 'Pre-work', pr: 'Test the PR build', 'pr-fix': 'Fix on the PR', shared: 'Confirm after merge', 'shared-fix': 'Rework after merge', signoff: 'Sign-off' };

export function context(p) {
  const roles = p.mod.roles;
  const both = roles.includes('qa') && roles.includes('dev');
  const qaName = p.mod.name;
  const devName = devModName(p);
  const t = p.tracker;
  const envOf = (kind) => p.environments.filter((e) => e.kind === kind);
  const sharedEnv = envOf('shared')[0] ?? null;
  const prEnvs = envOf('pr');
  const owners = Object.fromEntries(STAGES.map((s) => [s, p.stages.owners[s] === 'off' ? null : p.stages.owners[s]]));
  const stagesOf = (role) => STAGES.filter((s) => owners[s] === role);
  const split = t.model === 'split';
  const native = p.product.platforms.filter((x) => x === 'ios' || x === 'android');
  const tested = t.types.tested;
  const work = split ? t.types.work : [];
  const workWord = split ? work.join(' or ') : tested.join(' or ');
  const member = (role) => p.team.members.filter((m) => m.role === role).map((m) => m.name);
  const proper = properNouns(p);
  return {
    p, roles, both, proper, lower: (s) => lowerFirst(s, proper), qaName, devName, split, native, tested, work, workWord, owners, stagesOf, member,
    hasQa: roles.includes('qa'), hasDev: roles.includes('dev'),
    watched: t.kind === 'jira', prWatched: p.code.host === 'github',
    sharedEnv, prEnvs, sharedName: sharedEnv?.name ?? 'the shared environment', prName: prEnvs[0]?.name ?? 'the PR build',
    teamSlug: slug(p.team.name),
    devCommand: p.mod.devCommand ?? 'qa',
    testedWord: tested.join(' or '),
    reworkWord: t.types.rework ?? t.types.bug,
    tokens: {
      __MOD__: qaName, __MOD_ENV__: upper(qaName), __MOD_TOOL__: lower(qaName), __MOD_TITLE__: p.mod.title,
      __DEV_MOD__: devName, __DEV_MOD_ENV__: upper(devName), __DEV_MOD_TOOL__: lower(devName),
      __DEV_MOD_TITLE__: both ? `${p.mod.title} stage` : p.mod.title, __DEV_COMMAND__: p.mod.devCommand ?? 'qa',
    },
  };
}

// Token replacement in a template's text. Longer tokens first, so __DEV_MOD_ENV__ is not read as __DEV_MOD__ + ENV__.
export function fill(text, tokens) {
  return Object.keys(tokens).sort((a, b) => b.length - a.length).reduce((s, k) => s.split(k).join(tokens[k]), text);
}
