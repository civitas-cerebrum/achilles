// The suite ledger: every spec's tests as action and check lines, and what repeats across them. It is the
// mechanical input of the suite plan: step sequences that two or more tests share (a verb or a fixture),
// selectors written inline in more than one place (a repository entry), and pairs of tests that do nearly the
// same thing (reported, never merged).
import { entryText } from './compare.mjs';
import { OTHER_SESSION } from './extract.mjs';

export const LEDGER_VERSION = 1;
const MAX_GRAM = 8;

const shape = (e) => `${e.kind}${e.target ? ` ${e.target}` : e.kind === 'navigateTo' ? ` ${e.value}` : ''}`;

/** Builds the ledger from the records of the suite's specs (`records`: Extractor.record results). */
export function buildLedger(records, { repository = null } = {}) {
  const files = [];
  const tests = [];
  for (const r of records) {
    const f = { path: r.file, tests: [], problems: r.problems.map((p) => p.text) };
    for (const t of r.tests) {
      const acts = t.entries.filter((e) => e.type === 'action');
      const row = {
        key: t.key, title: t.title, line: t.line, lines: t.endLine - t.line + 1, generated: t.generated, modifiers: t.modifiers,
        actions: acts.map(entryText), checks: t.entries.filter((e) => e.type === 'check').map((e) => e.text),
        fixedWaits: t.entries.filter((e) => e.type === 'wait' && e.fixed).length,
        conditional: t.entries.filter((e) => e.guards.length).map((e) => `${entryText(e)} [${e.guards.join(', ')}]`),
        opaque: t.entries.filter((e) => e.type === 'opaque').map((e) => e.text),
        helpers: [...new Set(t.entries.flatMap((e) => e.via))],
      };
      f.tests.push(row);
      tests.push({ file: r.file, t, acts, row });
    }
    files.push(f);
  }

  // step sequences shared by two or more tests (values are left out: a differing value is a parameter)
  const grams = new Map();
  for (const x of tests) {
    const body = x.acts; // helpers included: a suite of page objects repeats through them
    const shapes = body.map(shape);
    for (let n = 2; n <= Math.min(MAX_GRAM, shapes.length); n++) for (let i = 0; i + n <= shapes.length; i++) {
      const k = shapes.slice(i, i + n).join(' ; ');
      const g = grams.get(k) || { steps: shapes.slice(i, i + n), occurrences: [] };
      const seen = g.occurrences.find((o) => o.file === x.file && o.test === x.t.key);
      const final = i + n === shapes.length; // the sequence ends in the test's last action
      if (seen) seen.final ||= final;
      else { const vias = new Set(body.slice(i, i + n).map((e) => e.via[e.via.length - 1] || '')); g.occurrences.push({ file: x.file, test: x.t.key, line: body[i].line, start: i === 0, final, via: vias.size === 1 ? [...vias][0] || null : null }); }
      grams.set(k, g);
    }
  }
  let seqs = [...grams.values()].filter((g) => g.occurrences.length >= 2);
  const occKey = (g) => g.occurrences.map((o) => `${o.file}#${o.test}`).sort().join('|');
  const within = (small, big) => { const s = small.steps.join(' ; '); return big.steps.length > small.steps.length && big.steps.join(' ; ').includes(s) && occKey(small) === occKey(big); };
  seqs = seqs.filter((g) => !seqs.some((h) => within(g, h)));
  seqs.sort((a, b) => (b.occurrences.length * b.steps.length - a.occurrences.length * a.steps.length) || a.steps.join().localeCompare(b.steps.join()));
  const sequences = seqs.map((g, i) => ({
    id: `S${i + 1}`, steps: g.steps, tests: g.occurrences.length, files: new Set(g.occurrences.map((o) => o.file)).size,
    setup: g.occurrences.every((o) => o.start), via: g.occurrences.every((o) => o.via && o.via === g.occurrences[0].via) ? g.occurrences[0].via : null, occurrences: g.occurrences.map(({ start, ...o }) => o),
  }));

  // selectors written in the code, not taken from the repository
  const sel = new Map();
  const byRepo = new Map();
  if (repository) for (const [ref, s] of repository) if (s && !byRepo.has(s)) byRepo.set(s, ref);
  for (const x of tests) for (const e of x.t.entries) {
    // the same selector in another browser session is the same repository entry
    const target = e.target && e.target.startsWith(OTHER_SESSION) ? e.target.slice(OTHER_SESSION.length) : e.target;
    if (!target || e.ref || !/^(css|xpath|text|role|label|placeholder|title|alttext)=/.test(target)) continue;
    const s = sel.get(target) || { selector: target, occurrences: [] };
    if (!s.occurrences.some((o) => o.file === x.file && o.test === x.t.key)) s.occurrences.push({ file: x.file, test: x.t.key, line: e.line });
    sel.set(target, s);
  }
  const selectors = [...sel.values()].sort((a, b) => b.occurrences.length - a.occurrences.length || a.selector.localeCompare(b.selector))
    .map((s, i) => ({ id: `R${i + 1}`, selector: s.selector, uses: s.occurrences.length, files: new Set(s.occurrences.map((o) => o.file)).size, repository: byRepo.get(s.selector) || null, occurrences: s.occurrences }));

  // near-duplicate tests: the same actions and checks, values included
  const nearDuplicates = [];
  const bag = (x) => new Set([...x.row.actions, ...x.row.checks]);
  for (let i = 0; i < tests.length; i++) for (let j = i + 1; j < tests.length; j++) {
    const a = bag(tests[i]); const b = bag(tests[j]);
    if (a.size < 3 || b.size < 3) continue;
    let both = 0; for (const k of a) if (b.has(k)) both++;
    const similarity = both / (a.size + b.size - both);
    if (similarity >= 0.8) nearDuplicates.push({ id: `D${nearDuplicates.length + 1}`, a: { file: tests[i].file, test: tests[i].t.key }, b: { file: tests[j].file, test: tests[j].t.key }, similarity: Math.round(similarity * 100) / 100, onlyInA: [...a].filter((k) => !b.has(k)), onlyInB: [...b].filter((k) => !a.has(k)) });
  }

  return {
    'ledger-version': LEDGER_VERSION,
    summary: { files: files.length, tests: tests.length, sequences: sequences.length, inlineSelectors: selectors.length, nearDuplicates: nearDuplicates.length },
    files, repeats: { sequences, selectors, nearDuplicates },
  };
}
