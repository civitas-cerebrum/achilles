// Checks a suite plan against the ledger it was made from, and against the tree once the shared layer exists.
// The plan decides, once for the suite, which repeated step sequences become verbs or fixtures and which
// selectors become repository entries. The checks are the ones a reader would otherwise do by eye: nothing
// that repeats is passed over in silence, no verb is planned for a single test, no module collects every verb,
// no page-object layer comes back under another name, and near-duplicate tests are reported, not merged.
export const PLAN_VERSION = 1;
export const MAX_VERBS_PER_MODULE = 7;

const PAGE_OBJECT = /(Page|PageObject|Screen|View|Panel|Widget|Component|PO|UI|Ui)$/;
const PAGE_OBJECT_HOME = /(^|\/)(page-?objects?|pages|pom|screens)\//i;
const CATCH_ALL_HOME = /(^|\/)(helpers?|utils?|common|shared|misc|lib)\.[cm]?[jt]sx?$/i;

/**
 * `plan` is the plan document, `ledger` the suite ledger. `tree` (optional) describes the code as it is now:
 * `{ exportsOf(home) → Map(name → kind), fixtures: Set, repository: Map, helpers: { name → { file, tests } }, final }`.
 */
export function checkPlan(plan, ledger, { tree = null, maxVerbs = MAX_VERBS_PER_MODULE } = {}) {
  const findings = [];
  const review = [];
  const bad = (kind, id, text, detail) => findings.push({ kind, id, text, detail });
  const shared = plan.shared || [];
  const specs = plan.specs || [];

  // the specs: every file of the ledger, once, in an order
  const ledgerFiles = new Map(ledger.files.map((f) => [f.path, f]));
  const seenSpec = new Set();
  const orders = new Set();
  for (const s of specs) {
    if (seenSpec.has(s.path)) bad('spec-twice', s.path, s.path, 'a spec has one entry');
    seenSpec.add(s.path);
    if (!ledgerFiles.has(s.path)) bad('spec-unknown', s.path, s.path, 'the plan names a file the ledger does not have');
    if (orders.has(s.order)) bad('order-twice', s.path, `order ${s.order}`, 'each spec has its own place in the order');
    orders.add(s.order);
  }
  for (const p of ledgerFiles.keys()) if (!seenSpec.has(p)) bad('spec-missing', p, p, 'every spec of the ledger has an entry: "refactor", or "leave" for a file that already meets the baseline');

  const ids = new Set();
  const testsOf = new Map(ledger.files.map((f) => [f.path, new Set(f.tests.map((t) => t.key))]));
  const seqById = new Map(ledger.repeats.sequences.map((s) => [s.id, s]));
  const selById = new Map(ledger.repeats.selectors.map((s) => [s.id, s]));
  const replaced = new Set();
  const perHome = new Map();
  for (const s of shared) {
    if (ids.has(s.id)) bad('id-twice', s.id, s.id, 'shared pieces have unique ids');
    ids.add(s.id);
    const users = new Set();
    for (const u of s.usedBy || []) for (const t of u.tests || []) {
      if (!testsOf.get(u.file)?.has(t)) bad('user-unknown', s.id, `${u.file} ${t}`, 'the plan says a test will use this piece, and the ledger has no such test');
      users.add(`${u.file}#${t}`);
    }
    for (const r of s.replaces || []) {
      const seq = seqById.get(r); const sel = selById.get(r);
      if (!seq && !sel) { bad('repeat-unknown', s.id, r, 'the piece replaces a repeat the ledger does not have'); continue; }
      replaced.add(r);
      const occ = new Set((seq || sel).occurrences.map((o) => `${o.file}#${o.test}`));
      for (const u of users) if (!occ.has(u)) bad('user-not-in-repeat', s.id, `${u} for ${r}`, 'the plan counts a test as a user of this piece, and that test does not contain the repeat the piece replaces');
      if (seq && (s.kind === 'verb' || s.kind === 'fixture')) {
        const acts = seq.occurrences.filter((o) => o.final && users.has(`${o.file}#${o.test}`)).map((o) => o.test);
        if (acts.length) review.push({ kind: 'takes-last-action', id: s.id, text: `${s.name} would hold the last action of ${acts.join(', ')}`, reason: 'the last action before a test\'s checks is usually the action it is about: that step stays in the test body, so check each of these tests' });
      }
      if (seq && s.kind === 'repository-entry') bad('kind-mismatch', s.id, r, 'a step sequence becomes a verb or a fixture, not a repository entry');
      if (sel && s.kind !== 'repository-entry') bad('kind-mismatch', s.id, r, 'a selector becomes a repository entry');
    }
    if (s.kind === 'verb' || s.kind === 'fixture') {
      if (users.size < 2) {
        if (s.kind === 'verb' && s.holds && s.why) review.push({ kind: 'single-use-held', id: s.id, text: `${s.name} is planned for one test because it holds a ${s.holds}`, reason: s.why });
        else bad('single-use', s.id, `${s.name} (${users.size} test${users.size === 1 ? '' : 's'})`, 'a verb or fixture is shared by two or more tests; a chore around one scenario that needs a branch, a retry or a poll is the only exception, and the plan then names what it holds and why');
      }
      if (PAGE_OBJECT.test(s.name) || PAGE_OBJECT_HOME.test(s.home || '') || /^\s*class\b/.test(s.signature || '')) bad('page-object', s.id, `${s.name} in ${s.home}`, 'the page repository is the page model: plan a function over steps named for the user action, not a page class');
      if (s.kind === 'verb') perHome.set(s.home, (perHome.get(s.home) || 0) + 1);
      if (s.kind === 'verb' && CATCH_ALL_HOME.test(s.home || '')) review.push({ kind: 'catch-all-home', id: s.id, text: `${s.name} in ${s.home}`, reason: 'a module named for everything collects everything: name the flow module for the user activity it serves' });
    }
    if (s.kind === 'repository-entry' && !/^[\w$]+\.[\w$]+$/.test(s.name)) bad('entry-name', s.id, s.name, 'a repository entry is named Page.element');
  }
  for (const [home, n] of perHome) if (n > maxVerbs) bad('module-too-large', home, `${n} verbs in ${home}`, `one module holds at most ${maxVerbs} verbs: split it by user activity`);
  for (const s of specs) for (const u of s.uses || []) if (!ids.has(u)) bad('uses-unknown', s.path, u, 'the spec uses a shared piece the plan does not define');

  // nothing that repeats is passed over in silence
  const declined = new Map((plan.declined || []).map((d) => [d.repeat, d]));
  const replacedSteps = new Set();
  for (const r of replaced) for (const st of seqById.get(r)?.steps || []) replacedSteps.add(st);
  for (const seq of ledger.repeats.sequences) {
    if (replaced.has(seq.id)) continue;
    if (declined.has(seq.id)) { review.push({ kind: 'repeat-declined', id: seq.id, text: seq.steps.join(' ; '), reason: declined.get(seq.id).why || '' }); continue; }
    if (seq.steps.every((st) => replacedSteps.has(st))) continue; // made of steps a planned piece already takes
    if (seq.via && shared.some((s) => (s.kind === 'verb' ? s.name : `fixture:${s.name}`) === seq.via)) continue; // the repeat is the planned piece itself, in use
    bad('repeat-unaddressed', seq.id, `${seq.steps.join(' ; ')} (${seq.tests} tests, ${seq.files} file${seq.files === 1 ? '' : 's'})`, 'a step sequence two or more tests share is taken by a shared piece or declined with a reason');
  }
  for (const sel of ledger.repeats.selectors) {
    if (replaced.has(sel.id) || sel.repository) continue;
    if (declined.has(sel.id)) { review.push({ kind: 'repeat-declined', id: sel.id, text: sel.selector, reason: declined.get(sel.id).why || '' }); continue; }
    bad('selector-unaddressed', sel.id, `${sel.selector} (${sel.uses} use${sel.uses === 1 ? '' : 's'}, ${sel.files} file${sel.files === 1 ? '' : 's'})`, 'every selector written inline becomes a repository entry in the plan, or is declined with the entry it already is (a spec author may not add entries)');
  }
  const dupes = new Map((plan.nearDuplicates || []).map((d) => [d.id, d]));
  for (const d of ledger.repeats.nearDuplicates) {
    if (!dupes.has(d.id)) bad('duplicate-unreported', d.id, `${d.a.file} ${d.a.test} ~ ${d.b.file} ${d.b.test}`, 'near-duplicate tests are listed in the plan and reported to the person; they are never merged or deleted by the refactor');
  }
  for (const d of plan.nearDuplicates || []) if (d.decision !== 'report') bad('duplicate-decision', d.id, String(d.decision), 'the only decision a refactor takes on near-duplicate tests is to report them');

  // the tree, once the shared layer is built
  if (tree) {
    for (const s of shared) {
      if (s.kind === 'verb' || s.kind === 'constant') {
        const kind = tree.exportsOf(s.home)?.get(s.name);
        if (!kind) bad('not-built', s.id, `${s.name} in ${s.home}`, 'the planned piece is not exported from its home');
        else if (s.kind === 'verb' && kind === 'class') bad('page-object', s.id, `${s.name} in ${s.home}`, 'the planned verb was built as a class');
        else if (s.kind === 'verb' && (kind === 'value' || kind === 'object')) bad('not-a-function', s.id, `${s.name} in ${s.home}`, 'a verb is one exported function over steps, not an object that groups several');
        else if (s.kind === 'verb' && kind === 'fn-flag') bad('flag-parameter', s.id, `${s.name} in ${s.home}`, 'a verb takes data, not a flag or a mode that makes one call site behave differently from another');
      } else if (s.kind === 'fixture' && !tree.fixtures.has(s.name)) bad('not-built', s.id, `fixture ${s.name}`, 'the planned fixture is not defined in the fixtures module');
      else if (s.kind === 'repository-entry' && !tree.repository?.has(s.name)) bad('not-built', s.id, s.name, 'the planned repository entry is not in the page repository');
    }
    const plannedByHome = new Map();
    for (const s of shared) if (s.kind === 'verb' || s.kind === 'constant') (plannedByHome.get(s.home) || plannedByHome.set(s.home, new Set()).get(s.home)).add(s.name);
    for (const [home, names] of plannedByHome) for (const [name, kind] of tree.exportsOf(home) || []) {
      if (!names.has(name) && ['fn', 'fn-flag', 'class', 'object'].includes(kind) && !(tree.existing?.get(home)?.has(name))) bad('unplanned', home, `${name} in ${home}`, 'the shared layer holds a function or class the plan does not have');
    }
    if (tree.final) for (const s of shared) {
      if (s.kind !== 'verb' && s.kind !== 'fixture') continue;
      const used = tree.helpers[s.kind === 'fixture' ? `fixture:${s.name}` : s.name]?.tests || 0;
      if (used < 2 && !(s.kind === 'verb' && s.holds)) bad('single-use', s.id, `${s.name} is used by ${used} test${used === 1 ? '' : 's'} after the refactor`, 'a verb or fixture that one test uses goes back into that test');
    }
  }

  return {
    ok: findings.length === 0,
    summary: { shared: shared.length, verbs: shared.filter((s) => s.kind === 'verb').length, fixtures: shared.filter((s) => s.kind === 'fixture').length, entries: shared.filter((s) => s.kind === 'repository-entry').length, specs: specs.length, refactor: specs.filter((s) => s.action === 'refactor').length, findings: findings.length, review: review.length },
    findings, review,
  };
}

/** The plan as a table a person can approve. */
export function renderPlan(plan, ledger) {
  const users = (s) => new Set((s.usedBy || []).flatMap((u) => u.tests.map((t) => `${u.file}#${t}`))).size;
  const files = (s) => new Set((s.usedBy || []).map((u) => u.file)).size;
  const out = ['# Suite plan', '', `${ledger.summary.files} spec file(s), ${ledger.summary.tests} test(s); ${ledger.summary.sequences} repeated step sequence(s), ${ledger.summary.inlineSelectors} inline selector(s), ${ledger.summary.nearDuplicates} near-duplicate pair(s).`, '', '## Shared pieces', '', '| Id | Kind | Name | Home | Tests | Files | Replaces | Holds |', '|---|---|---|---|---|---|---|---|'];
  for (const s of plan.shared || []) out.push(`| ${s.id} | ${s.kind} | \`${s.signature || s.name}\` | ${s.home || ''} | ${users(s)} | ${files(s)} | ${(s.replaces || []).join(', ')} | ${s.holds || ''} |`);
  out.push('', '## Specs, in order', '', '| # | Spec | Action | Uses | Blocking findings |', '|---|---|---|---|---|');
  for (const s of [...(plan.specs || [])].sort((a, b) => a.order - b.order)) out.push(`| ${s.order} | ${s.path} | ${s.action} | ${(s.uses || []).join(', ')} | ${s.blocking ?? ''} |`);
  if ((plan.nearDuplicates || []).length) {
    out.push('', '## Near-duplicate tests (reported, not merged)', '');
    for (const d of plan.nearDuplicates) { const l = ledger.repeats.nearDuplicates.find((x) => x.id === d.id); out.push(`- ${d.id}: ${l ? `${l.a.file} ${l.a.test} ~ ${l.b.file} ${l.b.test} (${l.similarity})` : ''}${d.note ? `: ${d.note}` : ''}`); }
  }
  if ((plan.declined || []).length) { out.push('', '## Repeats left as they are', ''); for (const d of plan.declined) out.push(`- ${d.repeat}: ${d.why}`); }
  return `${out.join('\n')}\n`;
}
