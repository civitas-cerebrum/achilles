// The verdict-first check of lint-doc-drift (scripts/lint/verdict-first.mjs): reporting §9c states the ticket
// comment's verdict line once, its example opens with one, and the adapter's check pairs the same five verdicts
// with the same glyphs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, CHECK, REPORTING } from '../../scripts/lint/verdict-first.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const doc = readFileSync(join(REPO, REPORTING), 'utf8');
const adapter = readFileSync(join(REPO, CHECK), 'utf8');

test('the shipped rule, example and adapter check agree', () => {
  assert.deepEqual(check(doc, adapter), []);
});

test('an example that opens with its title, a lost table row, a changed glyph or a missing rule is drift', () => {
  const late = doc.replace(/(\*\*Example shape:\*\*\s*```\n)✓ Passed: [^\n]*\n\n/, '$1');
  assert.match(check(late, adapter).join('\n'), /example shape opens with "## QA: PEDX-XXXXX"/);
  const lost = doc.replace(/^\| fail \| [^\n]*\n/m, '');
  assert.match(check(lost, adapter).join('\n'), /Line 1 column reads/);
  const glyph = doc.replace('`⊘ Blocked: <one sentence>`', '`✗ Blocked: <one sentence>`');
  assert.match(check(glyph, adapter).join('\n'), /Line 1 column reads/);
  assert.match(check(doc, adapter.replace("blocked: '⊘'", "blocked: '✗'")).join('\n'), /"blocked" is not paired with ⊘/);
  assert.match(check(doc.replace('**The verdict comes first.**', '**Verdict.**'), adapter).join('\n'), /no "\*\*The verdict comes first\.\*\*" rule/);
});
