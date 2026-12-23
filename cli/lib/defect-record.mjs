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
/** What is wrong with the numbers of a `tried`, or '' (also when nothing was tried). */
const triedFault = (c) => {
  if (c.tried === undefined) return '';
  const { attempts, observed } = obj(c.tried);
  if (!Number.isInteger(attempts) || !Number.isInteger(observed) || attempts < 1 || observed < 0) return `needs whole numbers, attempts of at least 1 and observed of at least 0 (attempts ${JSON.stringify(attempts)}, observed ${JSON.stringify(observed)})`;
  return observed > attempts ? `says observed ${observed} of ${attempts} attempts` : '';
};
/** Seen with the cause changed, or shown by a capture: more than a sentence. */
const hasProof = (c) => (!triedFault(c) && count(obj(c.tried).observed) > 0) || str(c['shown-by']) !== '';

// ── a flow nobody signs in to ──

/** `reproduction.account` of a flow nobody signs in to: "none", "guest (no account)", "none (signed out)"; anything else in it names an account. */
const NOBODY = /^(?=none|nobody|guest|anonymous|signed out|logged out|no|not)(?:(?:none|nobody|guest|anonymous|(?:signed|logged) out|not (?:signed|logged) in|no (?:env )?(?:account|login)|order|basket|checkout|shopper|visitor|session)(?: |$))+$/;
const DENIED = "(?<!(?:\\b(?:not|never|without|before|nobody|no one)|n['’]t)\\s+(?:\\w+\\s+)?)";
const SIGN_IN = '(?:(?:sign|log)(?:s|ed|ing|ged|ging)?[\\s-]?in|sign(?:ing)?[\\s-]?up|register(?:s|ing|ed)?)\\b';
const SIGNS_IN = new RegExp(`${DENIED}\\b${SIGN_IN}(?!\\s+(?:page|form|screen|dialog|link|button|heading|label)\\b)`, 'i');
const PRESSES_SIGN_IN = new RegExp(`\\b(?:click|tap|press|select|choose|hit)\\b[^.;]*?${DENIED}\\b${SIGN_IN}(?!\\s+(?:page|form|screen|dialog)\\b)`, 'i');
const ACCOUNT_KEY = /\b(?=[A-Z0-9]*_)[A-Z0-9_]*(?:EMAIL|USER|LOGIN|PASSW|ACCOUNT)[A-Z0-9_]*\b/;
const ONLY_ONE = new RegExp(`\\b(?:only|just)\\s+(?:one|1|a single|this|the)\\s+(?:[\\w-]+\\s+){0,2}${WHO}\\b`, 'i');
const WORKS_WITH_ANOTHER = new RegExp(`(?<!\\b(?:not|never|neither|no longer)\\s+)\\bwork(?:s|ed)?\\s+(?:fine\\s+)?(?:with|for|on)\\s+(?:an?\\s+|the\\s+)?(?:other|another|second|different|new)\\s+(?:[\\w-]+\\s+){0,2}${WHO}\\b`, 'i');
const nobody = (account) => NOBODY.test(plain(account));

/**
 * Whether the record says nobody signs in, and what in it says otherwise: { said, against? }. It is a claim about the
 * flow that the record's own steps bear out (the adapter holds those against the video), never a reason in words.
 */
function signedOut(block, c) {
  const rep = obj(block.reproduction);
  if (!nobody(rep.account)) return { said: false };
  const steps = (Array.isArray(block.steps) ? block.steps : []).map(str).filter(Boolean);
  if (steps.length === 0) return { said: true, against: 'the record has no steps that show it' };
  const step = steps.find((s) => ACCOUNT_KEY.test(s) || PRESSES_SIGN_IN.test(s) || SIGNS_IN.test(s.replace(/"[^"]*"|“[^”]*”|`[^`]*`/g, '""')));
  if (step) return { said: true, against: `its steps use one: "${step.slice(0, 160)}"` };
  const earlier = (Array.isArray(rep.earlier) ? rep.earlier : []).map((e) => str(obj(e).account)).find((a) => a && !nobody(a));
  if (earlier) return { said: true, against: `an earlier attempt used ${earlier}` };
  const words = [str(c.how), str(block.summary)].find((t) => ONLY_ONE.test(t) || WORKS_WITH_ANOTHER.test(t));
  return { said: true, ...(words ? { against: `its own text speaks of one: "${words.slice(0, 160)}"` } : {}) };
}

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
  const causes = obj(block['other-causes']);
  const faulty = new Set(CAUSES.filter((k) => str(obj(causes[k]).result) !== 'not-tested' && triedFault(obj(causes[k]))));
  for (const k of faulty) gaps.push(`other-causes.${k}.tried ${triedFault(obj(causes[k]))}`);
  if (count(rep.observed) > count(rep.attempts)) gaps.push(`reproduction says observed ${rep.observed} of ${rep.attempts} attempts`);
  if (verdict === 'real-in-source' && count(rep.observed) > 0 && rep.method !== 'source') gaps.push('a real-in-source verdict with a defect seen live (reproduction.observed > 0): seen live is a bug; when it was only read in the source, say so (reproduction.method: source)');
  if (verdict !== 'bug') return { gaps, open };
  if (rep.method === 'source') gaps.push('a bug verdict from the source alone (reproduction.method: source): that is real-in-source');
  if (plain(block.expected) && plain(block.expected) === plain(block.actual)) gaps.push('expected and actual say the same, so the record shows no defect');
  const party = str(block['failing-party']);
  if (!FAILING_PARTIES.includes(party)) gaps.push(`a bug that does not say who returned the wrong result (failing-party: ${FAILING_PARTIES.join(' or ')}) (${RULE})`);
  const buildProven = SHA.test(str(obj(obj(block.baseline)['change-build']).commit)) || obj(block.baseline).origin === 'not-applicable';
  for (const k of CAUSES) {
    const at = `other-causes.${k}`;
    const c = obj(causes[k]);
    if (causes[k] === undefined && k === 'build' && buildProven) continue;
    const result = str(c.result);
    if (!CAUSE_RESULTS.includes(result)) { gaps.push(`${at} does not say whether the ${k.replace('-', ' ')} could cause this (result: ${CAUSE_RESULTS.join(', ')}; how) (${RULE})`); continue; }
    if (result === 'not-tested') { open.push(`${k}: ${str(c.needs) || (k === 'account' ? 'a second account' : str(c.how)) || 'not tested'}`); continue; }
    if (str(c.how).length < 12) gaps.push(`${at} is ${result} with nothing that says how`);
    if (result === 'is-the-cause') gaps.push(`${at} is the cause, so the verdict is not-a-bug, not bug`);
    if (result === 'not-plausible' && party === 'outside-service' && k === 'test-data') gaps.push(`${at} cannot be not-plausible when an outside service refuses: try another one, show it from the service's answer, or return blocked (${RULE})`);
    const seenWithout = result !== 'is-the-cause' && !faulty.has(k) && c.tried !== undefined && count(obj(c.tried).observed) === 0;
    if (seenWithout) gaps.push(`${at} is ${result}, yet the defect went away with another one (0 of ${obj(c.tried).attempts} with ${str(obj(c.tried).with) || 'it'}): that points at the ${k.replace('-', ' ')}. When only one kind of it shows a product fault, try another one of that kind; attempts on the main build belong in baseline, not here`);
    else if (result === 'ruled-out' && !faulty.has(k) && !hasProof(c)) gaps.push(`${at} is ruled-out with neither tried or shown-by (tried: with, attempts, observed; shown-by: the path of a capture)`);
    if (k === 'account' && result !== 'is-the-cause' && !faulty.has(k) && !seenWithout) {
      const own = plain(rep.account);
      if (hasProof(c) && WORKS_WITH_ANOTHER.test(str(c.how))) gaps.push(`${at}.how says it works with another account, and the record says the defect shows without it: tried.observed counts the attempts that showed the defect, not those that went well`);
      else if (c.tried !== undefined && own && !nobody(rep.account) && plain(obj(c.tried).with) === own) gaps.push(`${at}.tried is with the same account as the reproduction (${str(rep.account)}): that is no second account`);
      else if (result === 'not-plausible' && !hasProof(c)) {
        const flow = party === 'outside-service' ? { said: false } : signedOut(block, c);
        if (flow.against) gaps.push(`${at}: reproduction.account says nobody signs in, and ${flow.against}. Try a second account (tried), or show it (shown-by)`);
        else if (!flow.said) gaps.push(`${at} is not-plausible in words only, and ${party === 'outside-service' ? 'an outside service refused' : 'words do not rule an account out, whoever failed'}. Give one: a second account that shows it too (tried: with, attempts, observed), or a capture that shows the account is not the cause (shown-by: its path)${party === 'outside-service' ? '' : ', or, when nobody signs in on this flow, reproduction.account: none'}. With no second account, return status: blocked with result: not-tested and needs: a second account, and ask nobody (${RULE})`);
      }
    }
    if (LEAVES_OPEN[k] && !hasProof(c)) {
      const s = sentences(block).find((x) => LEAVES_OPEN[k].some((re) => re.test(x)));
      if (s) gaps.push(`${at} is ${result}, and its own text leaves it open: "${s.slice(0, 160)}". Try it, or return blocked naming what it needs`);
    }
  }
  return { gaps, open };
}

// ── a bug with no video ──

export const NOT_CAPTURED_BECAUSE = ['intermittent', 'state-gone', 'private-data'];
/**
 * What `video: not-captured` lacks. It is for a defect no recording can be asked for again, never a way past a refused
 * video: some attempts did not show it (`intermittent`, read from the counts), its starting state cannot be made again
 * (`state-gone`), or the flow cannot be filmed without a person's private data (`private-data`). A defect that showed on
 * every attempt names which of the last two (`not-captured-because`).
 */
export function notCapturedGaps(block) {
  if (str(block.video) !== 'not-captured') return [];
  const out = [];
  if (str(block['video-not-captured']).length < 12) out.push('a bug with video: not-captured and no video-not-captured reason (when it was seen without a recording, and how many recorded attempts did not show it)');
  const rep = obj(block.reproduction);
  const rows = [rep, ...(Array.isArray(rep.earlier) ? rep.earlier : []).map(obj).filter((e) => e.build !== 'main')];
  const attempts = rows.reduce((n, r) => n + count(r.attempts), 0);
  const observed = rows.reduce((n, r) => n + count(r.observed), 0);
  const because = str(block['not-captured-because']);
  if (because && !NOT_CAPTURED_BECAUSE.includes(because)) out.push(`not-captured-because "${because}" is not one of ${NOT_CAPTURED_BECAUSE.join(', ')}`);
  else if (observed >= attempts && !['state-gone', 'private-data'].includes(because)) out.push(`a bug with video: not-captured that showed on every attempt (${observed} of ${attempts}): record it. A recording that did not show it is an attempt too, so count it; when the starting state cannot be made again, or the flow cannot be filmed without a person's private data, say so (not-captured-because: state-gone or private-data, and video-not-captured names the state or the data)`);
  return out;
}

// ── several dispatches ──

/** The live attempts one record reports: [{ source, build, commit, account?, with?, attempts, observed, report? }]. `with` marks a varied attempt. */
export function rowsOf(block, by) {
  // numbers that cannot be (seen 3 of 1) still say it was seen: never more often than it was tried
  const claimed = obj(block.reproduction);
  const rep = count(claimed.observed) > count(claimed.attempts) ? { ...claimed, attempts: Math.max(1, count(claimed.attempts)), observed: Math.max(1, count(claimed.attempts)) } : claimed;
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
    if (!triedFault({ tried: t })) add({ source: by, build: 'change', commit, with: `${k}: ${str(t.with) || 'another'}`, attempts: t.attempts, observed: t.observed });
  }
  return rows;
}

/** Main is one build here; a change build is the commit it names, and one nobody named is kept apart. */
const sameBuild = (a, b) => (a.commit && b.commit ? sameCommit(a.commit, b.commit) : a.build === 'main' || !a.commit === !b.commit);

/** The attempts of every dispatch, per build and per variation; an attempt two records cite (the walk's) counts once. */
export function addUp(history) {
  const groups = [];
  const cited = new Set();
  // the attempts of a dispatch on record are counted from it, also when a later one copied them from its brief
  const path = (p) => str(p).replace(/^\.\//, '');
  const own = history.map((h) => path(h.report)).filter(Boolean);
  for (const h of history) for (const r of h.rows ?? []) {
    if (r.report) {
      if (own.some((p) => path(r.report) === p || path(r.report).endsWith(`/${p}`))) continue;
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

/** A dispatch's own sighting of the claim on the change build; a row with a report is copied from the walk. */
export const isSighting = (row) => row.build === 'change' && !row.with && !row.report && count(row.observed) > 0;

/** Whether a `not-a-bug` explains what was seen: a varied attempt that shows the cause, tried `need` times, or the rule that makes it intended. */
export const explains = (block, need) => str(block.verdict) === 'not-a-bug' && (str(block['intended-by']) !== '' || CAUSES.some((k) => {
  const c = obj(obj(block['other-causes'])[k]);
  return c.result === 'is-the-cause' && !triedFault(c) && count(obj(c.tried).attempts) >= need && count(obj(c.tried).observed) === 0;
}));

/**
 * What a new record comes to, given the dispatches before it and whether a confirmed bug is on record. An observation
 * forbids only a later "real only in the source"; `not-a-bug` stands when a varied attempt shows the cause. A
 * `spec-ambiguity` over a confirmed bug keeps the bug and adds its question. A defect that was seen and could not be
 * confirmed, by this reproducer or another, is cleared by the same proof, or by a `spec-ambiguity` with its question. Blocked and untested are never a verdict,
 * and never replace one.
 */
export function settle(block, by, history, heldBug) {
  const verdict = str(block.verdict);
  const now = rowsOf(block, by);
  const saw = (h) => (h.rows ?? []).some(isSighting);
  // a reproducer completing its own record as a bug replaces it; one that now says it saw nothing is held to what it saw
  const others = history.filter((h) => h.by !== by || (verdict !== 'bug' && saw(h) && !now.some(isSighting)));
  const open = isBlocked(block) ? judgeRecord({ ...block, verdict: 'bug' }).open : judgeRecord(block).open;
  if (isBlocked(block) || open.length > 0) return heldBug ? { outcome: 'keep-bug', why: 'this dispatch reached no verdict' } : { outcome: 'unconfirmed', needs: open.length ? open : [str(block['blocked-reason']) || 'the reproducer named nothing'] };
  const all = addUp([...others, { rows: now }]);
  const claim = (t) => t.varied === '';
  if (verdict === 'spec-ambiguity' && heldBug) return { outcome: 'keep-bug', why: 'a question about the written text does not withdraw a confirmed bug: it goes to the product owner beside the bug, and an answer that makes the behaviour intended is recorded as not-a-bug with intended-by' };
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
  const doubted = history.some((h) => h.outcome === 'unconfirmed' && saw(h));
  if (verdict === 'spec-ambiguity' && doubted && !str(block.question)) return { outcome: 'unconfirmed', needs: ['the question the product owner has to answer (question): this defect was seen'] };
  if (verdict === 'not-a-bug' && (heldBug || doubted)) {
    const seen = all.filter((t) => claim(t) && t.build === 'change');
    const attempts = seen.reduce((n, t) => n + t.attempts, 0);
    const observed = seen.reduce((n, t) => n + t.observed, 0);
    // a defect that shows most of the time needs one attempt without it; a rare one needs enough to have shown up
    const need = observed > 0 && observed * 2 < attempts ? cleanNeeded(attempts, observed) : 1;
    const proof = `a varied attempt that shows the cause (other-causes.<cause>: is-the-cause, tried at least ${need} time(s), seen 0) or the rule that makes it intended (intended-by)`;
    if (!explains(block, need)) return heldBug ? { outcome: 'keep-bug', why: `a recorded bug is withdrawn by ${proof}` } : { outcome: 'unconfirmed', needs: [`what explains the ${observed} of ${attempts} attempts that showed it: ${proof}`] };
  }
  return { outcome: verdict };
}

// ── sentinels ──

/** The recorded verdict that makes a sentinel stale (it pins behaviour nobody calls a defect any more), or undefined. */
export const staleVerdict = (record) => (['not-a-bug', 'spec-ambiguity'].includes(str(obj(record).verdict)) ? str(obj(record).verdict) : undefined);

// ── criteria the environment cannot reach ──

/** Whether two experts name the same criterion: by its id when both open with one ("AC3", "AC-3 refund"), else word for word. */
export function sameCriterion(a, b) {
  const id = (t) => /^(ac|cr|req|tc|us)[\s_-]?(\d+(?:\.\d+)*[a-z]?)\b/i.exec(str(t))?.slice(1).join('').toLowerCase();
  const x = id(a);
  return x && id(b) ? x === id(b) : str(a).toLowerCase() === str(b).toLowerCase();
}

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
