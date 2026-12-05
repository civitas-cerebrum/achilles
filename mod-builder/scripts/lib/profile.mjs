// Reads, writes and judges a profile against the field table. Pure except load/save.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { FIELDS, TOPICS, devModName } from './fields.mjs';

export const SCHEMA = 'mod-profile-1';

export const load = (file) => JSON.parse(readFileSync(file, 'utf8'));
export function save(file, profile) {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(profile, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

export const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
export function set(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) {
    if (o[k] == null || typeof o[k] !== 'object' || Array.isArray(o[k])) o[k] = {};
    o = o[k];
  }
  if (value === undefined) delete o[keys.at(-1)];
  else o[keys.at(-1)] = value;
  return obj;
}

export const empty = () => ({ schema: SCHEMA, rulings: [], open: [] });
const blank = (v) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
const needed = (f, profile) => (typeof f.required === 'function' ? Boolean(f.required(profile)) : f.required === true);

// Problems with one value against one field spec. `where` names it in messages.
function judge(spec, v, where) {
  const bad = (msg) => [`${where}: ${msg}`];
  switch (spec.type) {
    case 'string':
      if (typeof v !== 'string') return bad('expected text');
      return spec.pattern && !spec.pattern.test(v) ? bad(`"${v}" does not match ${spec.pattern}`) : [];
    case 'bool': return typeof v === 'boolean' ? [] : bad('expected true or false');
    case 'number': return typeof v === 'number' && Number.isFinite(v) && v > 0 ? [] : bad('expected a positive number');
    case 'enum': return spec.of.includes(v) ? [] : bad(`"${v}" is not one of ${spec.of.join(', ')}`);
    case 'map': {
      const ok = v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([k, x]) => k.trim() && typeof x === 'string' && x.trim());
      return ok ? [] : bad('expected { "old name": "new name", … }');
    }
    case 'limits': {
      if (!v || typeof v !== 'object') return bad('expected { maxWords, maxParagraphWords, maxSentenceWords, maxQuestions }');
      return ['maxWords', 'maxParagraphWords', 'maxSentenceWords', 'maxQuestions'].flatMap((k) => judge({ type: 'number' }, v[k], `${where}.${k}`));
    }
    case 'list': {
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) return bad('expected a list of text values');
      if (spec.min && v.length < spec.min) return bad(`needs at least ${spec.min}`);
      const off = spec.of ? v.filter((x) => !spec.of.includes(x)) : [];
      if (off.length) return bad(`${off.map((x) => `"${x}"`).join(', ')} not in ${spec.of.join(', ')}`);
      const odd = spec.item ? v.filter((x) => !spec.item.test(x)) : [];
      return odd.length ? bad(`${odd.map((x) => `"${x}"`).join(', ')}: each entry must be ${spec.itemHint ?? `like ${spec.item}`}`) : [];
    }
    case 'rows': {
      if (!Array.isArray(v)) return bad('expected a list of rows');
      if (spec.min && v.length < spec.min) return bad(`needs at least ${spec.min} row(s)`);
      return v.flatMap((row, i) => {
        if (!row || typeof row !== 'object') return bad(`row ${i + 1} is not an object`);
        return Object.entries(spec.cols).flatMap(([name, col]) => {
          if (blank(row[name])) return col.required === false ? [] : [`${where}[${i}].${name}: missing`];
          return judge(col, row[name], `${where}[${i}].${name}`);
        });
      });
    }
    default: return bad(`unknown field type ${spec.type}`);
  }
}

// Cross-field rules the table cannot say.
function crossChecks(p) {
  const out = [];
  const roles = p.mod?.roles ?? [];
  const owners = p.stages?.owners ?? {};
  for (const [stage, owner] of Object.entries(owners)) {
    if (owner !== 'off' && !roles.includes(owner)) out.push(`stages.owners.${stage}: owned by "${owner}", but mod.roles does not build a ${owner} mod`);
  }
  const envs = Array.isArray(p.environments) ? p.environments : [];
  const kinds = new Set(envs.map((e) => e?.kind));
  const on = (s) => owners[s] && owners[s] !== 'off';
  if ((on('pr') || on('pr-fix')) && !kinds.has('pr')) out.push('environments: a PR stage is on, but no environment of kind "pr" is described');
  if ((on('shared') || on('shared-fix')) && !kinds.has('shared')) out.push('environments: a shared stage is on, but no environment of kind "shared" is described');
  if (envs.filter((e) => e?.kind === 'shared').length > 1) out.push('environments: more than one environment of kind "shared"; the one tested after merge is "shared", the others are "other"');
  const ids = envs.map((e) => e?.id);
  if (new Set(ids).size !== ids.length) out.push('environments: ids must be unique');
  if (p.tracker?.fence === 'tester-field' && !p.tracker?.fields?.tester) out.push('tracker.fence: "tester-field" needs tracker.fields.tester');
  if (p.tracker?.fence === 'team' && !p.tracker?.fields?.team) out.push('tracker.fence: "team" needs tracker.fields.team and tracker.teamId');
  if (p.tracker?.model === 'flat' && (p.tracker?.types?.work ?? []).length) out.push('tracker.types.work: a flat model has no work items under the tested ticket; leave it empty');
  if (p.tracker?.keyPattern) { try { new RegExp(p.tracker.keyPattern); } catch { out.push('tracker.keyPattern: not a valid regular expression'); } }
  const names = new Set((p.team?.members ?? []).map((m) => m?.name));
  const known = (n) => names.has(n) || /^(the )?(developer|reporter|tester|product owner|designer)$/i.test(n);
  for (const [i, row] of (p.team?.tagging ?? []).entries()) for (const n of row?.tag ?? []) if (!known(n)) out.push(`team.tagging[${i}].tag: "${n}" is not a team member (team.members) nor a role such as "the developer"`);
  for (const n of p.team?.whenUnsure ?? []) if (!known(n)) out.push(`team.whenUnsure: "${n}" is not a team member nor a role`);
  const tested = p.tracker?.types?.tested ?? [];
  for (const [i, g] of (p.posting?.grants ?? []).entries()) {
    for (const t of g?.issueTypes ?? []) if (!tested.includes(t)) out.push(`posting.grants[${i}]: "${t}" is not a tested issue type (tracker.types.tested)`);
  }
  if (on('signoff') && p.tracker?.statuses?.tested && !(p.posting?.grants ?? []).length) out.push('posting.grants: sign-off is on and a tested status exists, but no ticket move is granted; grant it or leave tracker.statuses.tested empty');
  const types = new Set([...(tested), ...(p.tracker?.types?.work ?? []), p.tracker?.types?.rework, p.tracker?.types?.bug].filter(Boolean));
  for (const [i, t] of (p.reporting?.templates ?? []).entries()) if (t?.type && !types.has(t.type)) out.push(`reporting.templates[${i}].type: "${t.type}" is not an issue type named under tracker.types`);
  if (!(p.reporting?.templates ?? []).some((t) => t?.type === p.tracker?.types?.bug) && p.tracker?.types?.bug) out.push(`reporting.templates: no template for the defect type "${p.tracker.types.bug}"`);
  if (roles.includes('qa') && roles.includes('dev') && p.mod?.devName && p.mod.devName === p.mod.name) out.push('mod.devName: the developer mod needs a name of its own beside the QA mod');
  for (const [i, r] of (p.mod?.replaces ?? []).entries()) {
    if (r?.role && !roles.includes(r.role)) out.push(`mod.replaces[${i}].role: "${r.role}", but mod.roles does not build a ${r.role} mod`);
    const own = r?.role === 'dev' ? devModName(p) : p.mod?.name;
    if (r?.plugin === `${own}@${p.mod?.name}`) out.push(`mod.replaces[${i}].plugin: "${r.plugin}" is this mod's own id: leave it out. Onboarding's source check replaces a marketplace of that name, and the earlier version's settings file is this mod's own (~/.config/${p.mod?.name}/env): its old names carry over through mod.legacyEnv, which \`mod-builder machine\` proposes`);
  }
  // A ruling is read by everyone who runs the mod: "me" would mean the reader. Its own words go in `quote`.
  for (const [i, r] of (p.rulings ?? []).entries()) if (/\b(me|my|mine|myself)\b|\bI\b/.test(r?.text ?? '')) out.push(`rulings[${i}].text: written in the first person; name ${r.who ?? 'the person'} instead, and keep their own words in "quote"`);
  return out;
}

// Decisions the profile leaves unmade although the answers so far make them matter. Not wrong, not missing: open
// questions the session must settle with the person before the build, so nothing is left silently unchecked.
function openQuestions(p) {
  const out = [];
  const t = p.tracker ?? {};
  if (t.fence === 'tester-field' && blank(t.types?.container)) out.push('tracker.types.container: the fence is by tester field, but nobody said whether a ticket without a tester takes the tester of its parent container (an epic, say). Record the container type, or "none"');
  if (t.kind === 'jira' && p.posting?.follow?.headsUp === true && !(t.fields?.team && t.teamId) && t.wholeProject !== true) out.push('tracker.fields.team: the heads-up for tickets entering the test column is on, but no team field and value are recorded, so it would fire for every ticket of the project. Record tracker.fields.team and tracker.teamId (the id is readable on any of the team\'s tickets), or set tracker.wholeProject to true when the project is this team\'s alone');
  const templates = new Set((p.reporting?.templates ?? []).map((x) => x?.type));
  const none = new Set(p.reporting?.noTemplate ?? []);
  const filed = [...(t.model === 'flat' ? [] : t.types?.work ?? []), t.types?.rework].filter(Boolean);
  for (const type of new Set(filed)) if (!templates.has(type) && !none.has(type)) out.push(`reporting.templates: no template for "${type}", which developers or the mod file under the tested ticket. Add its template, or record "${type}" in reporting.noTemplate when the person says it has none`);
  for (const type of none) if (templates.has(type)) out.push(`reporting.noTemplate: "${type}" has a template; take it out of one of the two`);
  return out;
}

export function validate(profile) {
  const problems = [];
  const missing = [];
  if (profile.schema !== SCHEMA) problems.push(`schema: expected "${SCHEMA}"`);
  for (const f of FIELDS) {
    const v = get(profile, f.path);
    if (blank(v)) { if (needed(f, profile)) missing.push(f); continue; }
    problems.push(...judge(f, v, f.path));
  }
  const known = new Set(['schema', 'rulings', 'open', ...FIELDS.map((f) => f.path.split('.')[0])]);
  for (const k of Object.keys(profile)) if (!known.has(k)) problems.push(`${k}: not a profile section`);
  if (!missing.length) problems.push(...crossChecks(profile));
  const questions = missing.length ? [] : openQuestions(profile);
  return { ok: !problems.length && !missing.length && !questions.length, problems, missing, questions };
}

// Interview progress: per topic, what is answered and what is still to ask, in the table's order.
export function status(profile) {
  const { problems, missing, questions } = validate(profile);
  const topics = TOPICS.map(([id, title, about]) => {
    const fields = FIELDS.filter((f) => f.topic === id);
    const required = fields.filter((f) => needed(f, profile));
    const todo = required.filter((f) => missing.includes(f));
    const optional = fields.filter((f) => !needed(f, profile) && blank(get(profile, f.path)));
    const mine = (m) => fields.some((f) => m.startsWith(f.path)) || m.startsWith(`${id}.`) || m.startsWith(`${id}:`) || m.startsWith(`${id}[`);
    const wrong = problems.filter(mine);
    const asked = questions.filter(mine);
    return {
      id, title, about, applies: required.length > 0 || fields.some((f) => !blank(get(profile, f.path))),
      answered: required.length - todo.length, required: required.length, done: !todo.length && !wrong.length && !asked.length,
      ask: todo.map((f) => ({ path: f.path, ask: f.ask, discover: f.discover ?? null, type: describe(f) })),
      optional: optional.map((f) => ({ path: f.path, ask: f.ask, discover: f.discover ?? null, type: describe(f) })),
      problems: wrong,
      questions: asked,
    };
  }).filter((t) => t.applies || t.id !== 'platform');
  const next = topics.find((t) => !t.done) ?? null;
  return { ready: !problems.length && !missing.length && !questions.length, next: next?.id ?? null, open: profile.open ?? [], topics, problems, questions };
}

export function describe(f) {
  if (f.type === 'enum') return `one of: ${f.of.join(' | ')}`;
  if (f.type === 'list') return f.of ? `list of: ${f.of.join(' | ')}` : f.itemHint ? `list of text, each ${f.itemHint}` : 'list of text';
  if (f.type === 'rows') return `rows of { ${Object.entries(f.cols).map(([k, c]) => `${k}${c.required === false ? '?' : ''}: ${c.type === 'enum' ? c.of.join('|') : c.type === 'rows' ? describe(c) : c.type}`).join(', ')} }`;
  if (f.type === 'map') return '{ "old": "new", … }';
  if (f.type === 'limits') return '{ maxWords, maxParagraphWords, maxSentenceWords, maxQuestions }';
  return f.type === 'string' ? 'text' : f.type;
}

export const field = (path) => FIELDS.find((f) => f.path === path);
