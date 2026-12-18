// The verdict line a ticket comment opens with (skills/achilles-orchestrator/references/verify-change/reporting.md
// §9c, "The verdict comes first"): the first non-empty line is `<glyph> <Verdict>: <one sentence>`, the verdict
// one of five words, its glyph the one that word takes. Bold around the verdict is tolerated, a missing glyph too;
// a heading, a title, a wrong glyph or a verdict with nothing after it is not a verdict line.

export const VERDICT_REF = 'skills/achilles-orchestrator/references/verify-change/reporting.md §9c "The verdict comes first"'

const GLYPH: Record<string, string> = { passed: '✓', 'passed with notes': '✓', failed: '✗', blocked: '⊘', 'needs context': '⊘' }
const LINE = /^(?:([✓✗⊘])\s*)?(\*\*)?(passed with notes|passed|failed|blocked|needs context)(?::\*\*|\*\*:|:)\s*(\S.*)$/i

/** The ticket's verdict comment draft a verify-change run writes: docs/evidence/<ticket>/ticket-comment-draft.md. A comment for another ticket (new evidence on an existing defect) is named otherwise and is not held to it. */
export const isCommentDraft = (rel: string) => /(^|\/)ticket-comment-draft\.md$/.test(rel)

/** Why a comment does not open with its verdict line, or undefined when it does. */
export function verdictLineProblem(text: string): string | undefined {
  const first = text.split('\n').find(l => l.trim() !== '')?.trim()
  if (!first) return 'it is empty'
  const m = LINE.exec(first)
  if (!m) return `its first line is "${first.length > 80 ? `${first.slice(0, 80)}…` : first}", not the verdict`
  const want = GLYPH[m[3].toLowerCase()]
  if (m[1] && m[1] !== want) return `its verdict line pairs ${m[1]} with "${m[3]}"; "${m[3]}" takes ${want}`
  return undefined
}

export const VERDICT_FORMAT = '"✓ Passed: …", "✓ Passed with notes: …", "✗ Failed: …", "⊘ Blocked: …" or "⊘ Needs context: …", the verdict and one sentence saying why and what happens next, then a blank line and the rest'
