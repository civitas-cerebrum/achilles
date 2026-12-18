// The four proofs a ticket move needs. Reads the Achilles records of this machine
// (.achilles/adversarial-verification, .achilles/defect-confirmations) and the ticket's pipeline state.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const json = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };

export function confirmations(achillesDir, ticket) {
  const dir = join(achillesDir, 'defect-confirmations', ticket);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json'))
    .map((f) => json(join(dir, f))).filter(Boolean)
    .map((c) => ({ id: c['defect-id'], verdict: c.verdict, origin: c.baseline?.origin }));
}

// minScore: the receipt's total must reach it (cfg.signoff.minReceiptScore); sharedName: envs.shared.name.
export function proofs({ achillesDir, ticket, state, minScore = 13, sharedName = 'the shared environment' }) {
  const receipt = json(join(achillesDir, 'adversarial-verification', `${ticket}.json`));
  const scores = receipt?.review?.scores ?? {};
  const parts = Object.entries(scores).filter(([k]) => k !== 'total').map(([, v]) => v);
  const receiptOk = Boolean(receipt) && receipt.review?.coverageSufficient === true && !parts.includes(0) && (scores.total ?? 0) >= minScore;

  const conf = confirmations(achillesDir, ticket);
  // A pre-existing bug (also on the main build) is an existing issue, filed apart; it does not hold the change's sign-off
  // (Achilles skills/achilles-orchestrator/references/baseline-reproduction.md).
  const owned = conf.filter((c) => c.verdict === 'bug' && c.origin !== 'pre-existing');
  const unfixed = owned.filter((c) => !state.fixed.includes(c.id)).map((c) => c.id);
  const existing = conf.filter((c) => c.verdict === 'bug' && c.origin === 'pre-existing').length;
  const unanswered = conf.filter((c) => c.verdict === 'spec-ambiguity' && !state.answered.includes(c.id)).map((c) => c.id);
  const last = state.stages.filter((s) => s.env === 'shared').at(-1);

  const list = [
    { proof: 'sign-off receipt', ok: receiptOk, detail: receipt ? `scores total ${scores.total ?? '?'} (needs ${minScore}), coverage ${receipt.review?.coverageSufficient ? 'sufficient' : 'not sufficient'}` : 'no receipt for this ticket on this machine' },
    { proof: `every confirmed bug fixed on ${sharedName}`, ok: unfixed.length === 0, detail: (unfixed.length ? `not fixed: ${unfixed.join(', ')}` : `${owned.length} bug(s), all fixed`) + (existing ? `; ${existing} pre-existing, reported apart` : '') },
    { proof: `latest ${sharedName} run green`, ok: last?.outcome === 'pass', detail: last ? `${last.outcome} at ${last.at} (${last.subtask})` : `no run recorded on ${sharedName}` },
    { proof: 'no spec ambiguity unanswered', ok: unanswered.length === 0, detail: unanswered.length ? `unanswered: ${unanswered.join(', ')}` : 'none open' },
  ];
  return { ok: list.every((p) => p.ok), proofs: list };
}
