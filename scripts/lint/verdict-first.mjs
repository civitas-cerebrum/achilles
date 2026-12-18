// Check 18: the ticket comment's verdict line (verify-change reporting §9c, "The verdict comes first") is
// stated once, in reporting.md, and the adapter's check (claude-code/hooks/verdict-line.ts) holds the same
// five verdicts. The table's Line 1 column names the five forms in order, the example shape opens with one,
// and the adapter's pattern names each verdict word with its glyph.
import { existsSync, readFileSync } from 'node:fs';

export const REPORTING = 'skills/achilles-orchestrator/references/verify-change/reporting.md';
export const CHECK = 'claude-code/hooks/verdict-line.ts';
export const FORMS = ['✓ Passed', '✓ Passed with notes', '✗ Failed', '⊘ Blocked', '⊘ Needs context'];
const LINE = /^(✓ Passed|✓ Passed with notes|✗ Failed|⊘ Blocked|⊘ Needs context): \S/;

export function check(doc, adapter) {
  const detail = [];
  const head = doc.indexOf('**The verdict comes first.**');
  if (head < 0) detail.push(`${REPORTING}: no "**The verdict comes first.**" rule`);
  const rows = [...doc.slice(Math.max(head, 0)).matchAll(/^\| [^|]+ \| `([^`]+)` \|$/gm)].map((m) => m[1]);
  const forms = rows.map((r) => r.split(':')[0]);
  if (JSON.stringify(forms) !== JSON.stringify(FORMS)) detail.push(`${REPORTING}: the Line 1 column reads ${JSON.stringify(forms)}, not ${JSON.stringify(FORMS)}`);
  for (const r of rows) if (!LINE.test(r)) detail.push(`${REPORTING}: "${r}" is not a verdict line`);
  const example = /\*\*Example shape:\*\*\s*```\n([\s\S]*?)```/.exec(doc)?.[1];
  const first = example?.split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
  if (!LINE.test(first)) detail.push(`${REPORTING}: the example shape opens with "${first}", not a verdict line`);
  if (adapter !== undefined) {
    for (const f of FORMS) {
      const [glyph, ...word] = f.split(' ');
      const w = word.join(' ').toLowerCase();
      if (!adapter.includes(`'${w}': '${glyph}'`) && !adapter.includes(`${w}: '${glyph}'`)) detail.push(`${CHECK}: "${w}" is not paired with ${glyph}`);
    }
  }
  return detail;
}

export function run(report) {
  const doc = existsSync(REPORTING) ? readFileSync(REPORTING, 'utf8') : '';
  const adapter = existsSync(CHECK) ? readFileSync(CHECK, 'utf8') : undefined;
  report(`ticket comment verdict line: ${REPORTING} table and example ↔ ${CHECK}`, check(doc, adapter).length === 0, check(doc, adapter));
}
