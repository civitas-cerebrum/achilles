import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proofs } from '../scripts/lib/signoff.mjs';

function records(total, parts = { R1: 3, R2: 2 }) {
  const dir = mkdtempSync(join(tmpdir(), 'qa-signoff-'));
  mkdirSync(join(dir, 'adversarial-verification'));
  mkdirSync(join(dir, 'defect-confirmations', 'ACM-1'), { recursive: true });
  writeFileSync(join(dir, 'adversarial-verification', 'ACM-1.json'), JSON.stringify({ review: { coverageSufficient: true, scores: { ...parts, total } } }));
  writeFileSync(join(dir, 'defect-confirmations', 'ACM-1', 'ACM-1-D1.json'), JSON.stringify({ 'defect-id': 'ACM-1-D1', verdict: 'bug' }));
  writeFileSync(join(dir, 'defect-confirmations', 'ACM-1', 'ACM-1-D2.json'), JSON.stringify({ 'defect-id': 'ACM-1-D2', verdict: 'spec-ambiguity' }));
  writeFileSync(join(dir, 'defect-confirmations', 'ACM-1', 'ACM-1-D3.json'), JSON.stringify({ 'defect-id': 'ACM-1-D3', verdict: 'not-a-bug' }));
  return dir;
}

test('sign-off needs a receipt, fixed bugs, a green shared run and answered questions', () => {
  const dir = records(15);
  const state = { stages: [{ env: 'shared', outcome: 'pass', at: 't', subtask: 'ACM-2' }], fixed: [], answered: [] };
  const r = proofs({ achillesDir: dir, ticket: 'ACM-1', state, minScore: 13, sharedName: 'staging' });
  assert.deepEqual(r.proofs.map((p) => p.ok), [true, false, true, false]);
  assert.deepEqual(r.proofs.map((p) => p.proof), ['sign-off receipt', 'every confirmed bug fixed on staging', 'latest staging run green', 'no spec ambiguity unanswered']);
  state.fixed.push('ACM-1-D1');
  state.answered.push('ACM-1-D2');
  assert.equal(proofs({ achillesDir: dir, ticket: 'ACM-1', state }).ok, true);
  assert.equal(proofs({ achillesDir: dir, ticket: 'ACM-9', state }).ok, false, 'no receipt');
  assert.equal(proofs({ achillesDir: dir, ticket: 'ACM-1', state: { ...state, stages: [...state.stages, { env: 'shared', outcome: 'fail', at: 'u', subtask: 'ACM-3' }] } }).ok, false, 'the latest shared run failed');
  assert.equal(proofs({ achillesDir: dir, ticket: 'ACM-1', state: { ...state, stages: [{ env: 'pr', outcome: 'pass' }] } }).proofs[2].detail, 'no run recorded on the shared environment');
});

test('a pre-existing bug (also on main) does not hold the change sign-off; an introduced one does', () => {
  const dir = records(15);
  writeFileSync(join(dir, 'defect-confirmations', 'ACM-1', 'ACM-1-D4.json'), JSON.stringify({ 'defect-id': 'ACM-1-D4', verdict: 'bug', baseline: { origin: 'pre-existing' } }));
  const state = { stages: [{ env: 'shared', outcome: 'pass' }], fixed: ['ACM-1-D1'], answered: ['ACM-1-D2'] };
  const r = proofs({ achillesDir: dir, ticket: 'ACM-1', state });
  assert.equal(r.ok, true);
  assert.equal(r.proofs[1].detail, '1 bug(s), all fixed; 1 pre-existing, reported apart');
  writeFileSync(join(dir, 'defect-confirmations', 'ACM-1', 'ACM-1-D5.json'), JSON.stringify({ 'defect-id': 'ACM-1-D5', verdict: 'bug', baseline: { origin: 'worsened' } }));
  assert.equal(proofs({ achillesDir: dir, ticket: 'ACM-1', state }).proofs[1].detail, 'not fixed: ACM-1-D5; 1 pre-existing, reported apart');
});

test('the receipt threshold is cfg.signoff.minReceiptScore, and a zero part fails it', () => {
  const state = { stages: [{ env: 'shared', outcome: 'pass' }], fixed: ['ACM-1-D1'], answered: ['ACM-1-D2'] };
  assert.equal(proofs({ achillesDir: records(13), ticket: 'ACM-1', state, minScore: 13 }).ok, true, 'reaching the threshold is enough');
  assert.equal(proofs({ achillesDir: records(12), ticket: 'ACM-1', state, minScore: 13 }).ok, false);
  assert.equal(proofs({ achillesDir: records(12), ticket: 'ACM-1', state, minScore: 10 }).ok, true);
  assert.equal(proofs({ achillesDir: records(20, { R1: 0, R2: 3 }), ticket: 'ACM-1', state, minScore: 13 }).ok, false);
});
