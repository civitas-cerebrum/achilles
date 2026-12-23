// The honest defect record: whether a reproducer's record supports its own verdict, and what several dispatches on one
// defect add up to. One implementation for the sign-off hook (claude-code/hooks/signoff.ts) and any script that reads
// records. Rule: skills/defect-confirmation/SKILL.md §"Is it the product?" and §"Attempts add up".

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
const RULE = 'skills/defect-confirmation/SKILL.md §"Is it the product?"';

export const CAUSES = ['account', 'test-data', 'environment', 'build'];
export const CAUSE_RESULTS = ['ruled-out', 'not-plausible', 'is-the-cause', 'not-tested'];
export const FAILING_PARTIES = ['product', 'outside-service'];

const SHA = /^[0-9a-f]{7,40}$/;
const sameCommit = (a, b) => a.startsWith(b) || b.startsWith(a);
const changeCommit = (block) => {
  const c = str(obj(obj(block.baseline)['change-build']).commit) || str(obj(block.reproduction).commit);
  return SHA.test(c) ? c : '';
};
export const isBlocked = (block) => obj(block.handover).status === 'blocked';

// ── one record against itself ──

const WHO = '(?:account|user|shopper|buyer|customer|login)s?';
const NOUNS = {
  account: `(?:sandbox|test|staging|shared|demo|second|another|other|different)\\s+(?:[\\w-]+\\s+){0,2}${WHO}\\b`,
  'test-data': '(?:test[- ]data|data ?set|fixture|seed(?:ed)? data)\\b',
  environment: '(?:(?:staging|test|sandbox|preview)\\s+(?:environment|server)|environment (?:issue|problem|fault))\\b',
};
const OTHER = { account: `(?:second|other|another|different)\\s+(?:[\\w-]+\\s+){0,2}${WHO}\\b`, 'test-data': '(?:second|other|another|different)\\s+(?:[\\w-]+\\s+){0,2}(?:data ?set|test[- ]data)\\b', environment: '(?:second|other|another|different)\\s+(?:[\\w-]+\\s+){0,2}environment\\b' };
/** A doubt, not denied ("not likely the test account"), up to four words before what it points at, and not about who is hit. */
const HEDGE = "(?<!\\bnot )(?<!n't )\\b(?:likely|probably|presumably|possibly|perhaps|may be|might be|suspect(?:ed)?|unconfirmed|not confirmed|unverified):?\\s+(?:(?!(?:affect|hit|impact|block)(?:s|ing)?\\b)[\\w'-]+\\s+){0,4}?";
/** A sentence that leaves `cause` open: a doubt that points at it, or a second one that was not there to try. */
const LEAVES_OPEN = Object.fromEntries(Object.keys(NOUNS).map((k) => [k, [
  new RegExp(HEDGE + NOUNS[k], 'i'),
  new RegExp(`\\bno\\s+${OTHER[k]}\\s+(?:to\\s|was\\s|is\\s|available|exists|could\\s)`, 'i'),
  new RegExp(`\\b(?:not|cannot|can't|couldn't|never|didn't)\\s+(?:be\\s+)?(?:try|tried|test|tested|check|checked|use|used)\\s+(?:with\\s+|on\\s+)?(?:an?\\s+)?${OTHER[k]}`, 'i'),
  ...(k === 'environment' ? [] : [new RegExp(`\\b(?:confirm|retest|re-test|repeat|try)\\s+(?:it\\s+|this\\s+|again\\s+)?(?:with|using)\\s+(?:an?\\s+)?(?:[\\w-]+\\s+){0,3}${k === 'account' ? WHO : '(?:data ?set|test[- ]data)'}\\b`, 'i')]),
]]));

function sentences(block) {
  const causes = obj(block['other-causes']);
  return [
    block.summary, obj(block.handover)['next-action'], obj(block.severity).reason, obj(block.reproduction).varied,
    ...(Array.isArray(block['root-cause']) ? block['root-cause'].map((r) => obj(r).explanation) : []),
    ...CAUSES.map((k) => obj(causes[k]).how),
  ].flatMap((t) => str(t).split(/(?<=[.!?])\s+|\n+/)).filter((s) => s && !/\bfix(?:ed)?\b/i.test(s) && !/(?<!not )(?<!n't )(?<!never )\b(?:ruled out|excluded)\b/i.test(s));
}

const plain = (t) => str(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Seen with the cause changed, or shown by a capture: more than a sentence. */
const hasProof = (c) => count(obj(c.tried).observed) > 0 || str(c['shown-by']) !== '';

/**
 * What stands between a record and its verdict. `gaps`: the record contradicts itself or leaves out how a cause was
 * ruled out; its reproducer completes it. `open`: causes that could not be tested, with what they need; the defect is
 * unconfirmed and nothing in the record is wrong.
 */
export function judgeRecord(block) {
  const gaps = [];
  const open = [];
  const rep = obj(block.reproduction);
  const verdict = str(block.verdict);
  if (count(rep.observed) > count(rep.attempts)) gaps.push(`reproduction says observed ${rep.observed} of ${rep.attempts} attempts`);
  if (verdict === 'real-in-source' && count(rep.observed) > 0 && rep.method !== 'source') gaps.push('a real-in-source verdict with a defect seen live (reproduction.observed > 0): seen live is a bug; when it was only read in the source, say so (reproduction.method: source)');
  if (verdict !== 'bug') return { gaps, open };
  if (rep.method === 'source') gaps.push('a bug verdict from the source alone (reproduction.method: source): that is real-in-source');
  if (plain(block.expected) && plain(block.expected) === plain(block.actual)) gaps.push('expected and actual say the same, so the record shows no defect');
  const party = str(block['failing-party']);
  if (!FAILING_PARTIES.includes(party)) gaps.push(`a bug that does not say who returned the wrong result (failing-party: ${FAILING_PARTIES.join(' or ')}) (${RULE})`);
  const causes = obj(block['other-causes']);
  const buildProven = SHA.test(str(obj(obj(block.baseline)['change-build']).commit)) || obj(block.baseline).origin === 'not-applicable';
  for (const k of CAUSES) {
    const at = `other-causes.${k}`;
    const c = obj(causes[k]);
    if (causes[k] === undefined && k === 'build' && buildProven) continue;
    const result = str(c.result);
    if (!CAUSE_RESULTS.includes(result)) { gaps.push(`${at} does not say whether the ${k.replace('-', ' ')} could cause this (result: ${CAUSE_RESULTS.join(', ')}; how) (${RULE})`); continue; }
    if (result === 'not-tested') { open.push(`${k}: ${str(c.needs) || str(c.how) || 'not tested'}`); continue; }
    if (str(c.how).length < 12) gaps.push(`${at} is ${result} with nothing that says how`);
    if (result === 'is-the-cause') gaps.push(`${at} is the cause, so the verdict is not-a-bug, not bug`);
    if (result === 'not-plausible' && party === 'outside-service' && (k === 'account' || k === 'test-data')) gaps.push(`${at} cannot be not-plausible when an outside service refuses: try another one, show it from the service's answer, or return blocked (${RULE})`);
    if (result === 'ruled-out') {
      if (c.tried === undefined && !str(c['shown-by'])) gaps.push(`${at} is ruled-out with neither tried or shown-by (tried: with, attempts, observed; shown-by: a capture)`);
      else if (c.tried !== undefined && !hasProof(c)) gaps.push(`${at} is ruled-out, yet the defect went away with another one (${count(obj(c.tried).observed)} of ${count(obj(c.tried).attempts)} with ${str(obj(c.tried).with) || 'it'}): that points at the ${k.replace('-', ' ')}`);
    }
    if (LEAVES_OPEN[k] && !hasProof(c)) {
      const s = sentences(block).find((x) => LEAVES_OPEN[k].some((re) => re.test(x)));
      if (s) gaps.push(`${at} is ${result}, and its own text leaves it open: "${s.slice(0, 160)}". Try it, or return blocked naming what it needs`);
    }
  }
  return { gaps, open };
}

// ── several dispatches ──

/** The live attempts one record reports: [{ source, build, commit, account?, with?, attempts, observed, report? }]. `with` marks a varied attempt. */
export function rowsOf(block, by) {
  const rep = obj(block.reproduction);
  const b = obj(block.baseline);
  const commit = changeCommit(block);
  const account = str(rep.account);
  const rows = [];
  const add = (r) => { if (count(r.attempts) > 0) rows.push(Object.fromEntries(Object.entries({ ...r, attempts: count(r.attempts), observed: count(r.observed) }).filter(([, v]) => v !== '' && v !== undefined))); };
  for (const e of Array.isArray(rep.earlier) ? rep.earlier : []) add({ source: str(e.source), build: e.build === 'main' ? 'main' : 'change', commit: str(e.commit) || (e.build === 'main' ? '' : commit), account: str(e.account), attempts: e.attempts, observed: e.observed, report: str(e.report) });
  if (rep.method !== 'source') add({ source: by, build: 'change', commit, account, attempts: rep.attempts, observed: rep.observed });
  if (b.method !== 'source') add({ source: by, build: 'main', commit: str(b['main-commit']), account, attempts: b.attempts, observed: b.observed });
  for (const k of CAUSES) {
    const t = obj(obj(obj(block['other-causes'])[k]).tried);
    add({ source: by, build: 'change', commit, with: `${k}: ${str(t.with) || 'another'}`, attempts: t.attempts, observed: t.observed });
  }
  return rows;
}

/** Main is one build here; a change build is the commit it names, and one nobody named is kept apart. */
const sameBuild = (a, b) => (a.commit && b.commit ? sameCommit(a.commit, b.commit) : a.build === 'main' || !a.commit === !b.commit);

/** The attempts of every dispatch, per build and per variation; an attempt two records cite (the walk's) counts once. */
export function addUp(history) {
  const groups = [];
  const cited = new Set();
  for (const h of history) for (const r of h.rows ?? []) {
    if (r.report) {
      const id = JSON.stringify([r.source, r.report, r.build, r.account ?? '', r.attempts, r.observed]);
      if (cited.has(id)) continue;
      cited.add(id);
    }
    const varied = r.with ?? '';
    const g = groups.find((x) => x.build === r.build && (x.varied === varied) && sameBuild(x, r) && (varied !== '' || !x.with || !r.account || x.with === r.account));
    if (g) {
      g.attempts += r.attempts; g.observed += r.observed; g.commit ||= r.commit ?? ''; if (varied === '') g.with ||= r.account ?? '';
      const f = g.from.find((x) => x.source === r.source);
      if (f) { f.attempts += r.attempts; f.observed += r.observed; } else g.from.push({ source: r.source, attempts: r.attempts, observed: r.observed });
    } else groups.push({ build: r.build, commit: r.commit ?? '', with: varied || (r.account ?? ''), varied, attempts: r.attempts, observed: r.observed, from: [{ source: r.source, attempts: r.attempts, observed: r.observed }] });
  }
  return groups;
}

/** "2 of 20 on the change build (4f2a9c1): walk 1/4, … ; 0 of 8 on main: …" */
export function countLine(totals) {
  return totals.map((t) => `${t.observed} of ${t.attempts} on ${t.build === 'main' ? 'main' : 'the change build'}${t.build === 'change' ? ` (${t.commit ? t.commit.slice(0, 7) : 'commit not named'})` : ''}${t.with ? ` with ${t.with}` : ''}: ${t.from.map((f) => `${f.source} ${f.observed}/${f.attempts}`).join(', ')}`).join('; ');
}

/** Clean attempts that would have shown a defect seen `observed` of `attempts` times: three times its expected gap. */
const cleanNeeded = (attempts, observed) => Math.ceil((3 * attempts) / observed);

/**
 * What a new record comes to, given the dispatches before it and whether a confirmed bug is on record. An observation
 * forbids only a later "real only in the source"; `not-a-bug` stands when a varied attempt shows the cause. Blocked and
 * untested are never a verdict, and never replace one.
 */
export function settle(block, by, history, heldBug) {
  const others = history.filter((h) => h.by !== by);
  const verdict = str(block.verdict);
  const open = isBlocked(block) ? judgeRecord({ ...block, verdict: 'bug' }).open : judgeRecord(block).open;
  if (isBlocked(block) || open.length > 0) return heldBug ? { outcome: 'keep-bug', why: 'this dispatch reached no verdict' } : { outcome: 'unconfirmed', needs: open.length ? open : [str(block['blocked-reason']) || 'the reproducer named nothing'] };
  const all = addUp([...others, { rows: rowsOf(block, by) }]);
  const claim = (t) => t.varied === '';
  if (verdict === 'real-in-source') {
    const commit = changeCommit(block);
    const seen = all.filter((t) => claim(t) && t.observed > 0);
    if (seen.length === 0) return { outcome: verdict };
    const here = seen.some((t) => t.build === 'change' && (!t.commit || !commit || sameCommit(t.commit, commit)));
    const attempts = seen.reduce((n, t) => n + t.attempts, 0);
    const observed = seen.reduce((n, t) => n + t.observed, 0);
    const clean = count(obj(block.reproduction).attempts);
    if (!here && clean >= cleanNeeded(attempts, observed)) return { outcome: verdict };
    const why = here ? `it was seen live on this build (${countLine(seen)})` : `it was seen live ${observed} of ${attempts} times on another build, and ${clean} clean attempts are too few to say it is gone (${cleanNeeded(attempts, observed)} needed)`;
    return heldBug ? { outcome: 'keep-bug', why } : { outcome: 'unconfirmed', needs: [`a live observation by a reproducer: ${why}`] };
  }
  if (verdict === 'not-a-bug' && heldBug && !str(block['intended-by'])) {
    const seen = all.filter((t) => claim(t) && t.build === 'change');
    const attempts = seen.reduce((n, t) => n + t.attempts, 0);
    const observed = seen.reduce((n, t) => n + t.observed, 0);
    // a defect that shows most of the time needs one attempt without it; a rare one needs enough to have shown up
    const need = observed > 0 && observed * 2 < attempts ? cleanNeeded(attempts, observed) : 1;
    const shown = CAUSES.some((k) => { const c = obj(obj(block['other-causes'])[k]); const t = obj(c.tried); return c.result === 'is-the-cause' && count(t.attempts) >= need && count(t.observed) === 0; });
    if (!shown) return { outcome: 'keep-bug', why: `a recorded bug is withdrawn by a varied attempt that shows the cause (other-causes.<cause>: is-the-cause, tried at least ${need} time(s), seen 0) or by the rule that makes it intended (intended-by)` };
  }
  return { outcome: verdict };
}

// ── sentinels ──

/** The recorded verdict that makes a sentinel stale (it pins behaviour nobody calls a defect any more), or undefined. */
export const staleVerdict = (record) => (['not-a-bug', 'spec-ambiguity'].includes(str(obj(record).verdict)) ? str(obj(record).verdict) : undefined);

// ── criteria the environment cannot reach ──

const MARKS = '^[ \\t]*(?:[-*+][ \\t]+)?(?:\\*\\*|__)?';
/** `Unreachable: <criterion>: <reason>` and `Reachable: <criterion>` lines of an expert's return. */
export function reachLines(text) {
  const unreachable = [];
  const reachable = [];
  for (const m of String(text).matchAll(new RegExp(`${MARKS}(Unreachable|Reachable):(?:\\*\\*|__)?[ \\t]*(.+?)[ \\t]*$`, 'gm'))) {
    const body = m[2].replace(/\*\*|__/g, '');
    if (m[1] === 'Reachable') { reachable.push(body.split(/:\s/)[0].trim()); continue; }
    const i = body.search(/:\s/);
    if (i > 0 && body.slice(i + 1).trim() && !/^</.test(body)) unreachable.push({ criterion: body.slice(0, i).trim(), reason: body.slice(i + 1).trim().slice(0, 300) });
  }
  return { unreachable, reachable };
}
