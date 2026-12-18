import type { Engine as EngineInterface } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { verdictLineProblem } from '../hooks/verdict-line'
import { ROOT, START, engine, spawnExpert, startRun, type Harness } from './harness'

// A ticket comment opens with its verdict line (skills/achilles-orchestrator/references/verify-change/reporting.md
// §9c): a draft that does not is refused at Write and Edit. Every deny carries adjacent-traffic allows.

async function setup($: EngineInterface, h: Harness, role = 'doc-writer') {
  await $.session.start(START)
  const orchestrator = await startRun($, h)
  const agentId = await spawnExpert($, h, role, orchestrator)
  return { orchestrator, agentId }
}

const DRAFT = `${ROOT}/docs/evidence/ABC-12/ticket-comment-draft.md`
const REST = '## QA: ABC-12\n\n**PR:** #4821 | **Build:** 2.14.0-rc3 | **Device:** Pixel 8\n\n### What was tested\n\n- AC1: met.\n\n### Verdict\n\nNeeds fixes before merge.\n'
const OLD_SHAPE = `${REST}\n**Pass with notes. Recommendation: needs fixes before merge.**\n`

test('the verdict line: five verdicts with their glyphs pass; a title, a heading, a late verdict, a wrong glyph or a bare word do not', () => {
  for (const line of [
    '✓ Passed: all three ACs pass; ready to merge.',
    '✓ Passed with notes: the removal works; rebase and remove the leftover redirect before merge.',
    '✗ Failed: AC2 fails on the PR build; needs fixes.',
    '⊘ Blocked: the PR build does not install on the device; waiting on a new build.',
    '⊘ Needs context: AC3 can be read two ways; the product owner decides which.',
    '**Passed with notes**: bold around the verdict is fine.',
    '✓ **Passed:** so is bold that takes the colon.',
    'Failed: a missing glyph is tolerated.',
    '\n\n  ✓ Passed: leading blank lines are skipped.',
  ]) expect(verdictLineProblem(`${line}\n\n${REST}`)).toBeUndefined()
  expect(verdictLineProblem(REST)).toContain('"## QA: ABC-12", not the verdict')
  expect(verdictLineProblem(OLD_SHAPE)).toContain('not the verdict')
  expect(verdictLineProblem(`## ✓ Passed: as a heading\n\n${REST}`)).toContain('not the verdict')
  expect(verdictLineProblem(`✗ Passed: wrong glyph\n\n${REST}`)).toContain('"Passed" takes ✓')
  expect(verdictLineProblem(`✓ Blocked: wrong glyph\n\n${REST}`)).toContain('"Blocked" takes ⊘')
  expect(verdictLineProblem(`✓ Passed\n\n${REST}`)).toContain('not the verdict')
  expect(verdictLineProblem(`✓ Passed:\n\n${REST}`)).toContain('not the verdict')
  expect(verdictLineProblem(`Pass with notes: the old wording\n\n${REST}`)).toContain('not the verdict')
  expect(verdictLineProblem('  \n')).toBe('it is empty')
})

test('a ticket comment draft that does not open with its verdict line is refused; a verdict-first draft, other reports and the main loop pass', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { agentId } = await setup($, h)
  const write = (file_path: string, content: string) => $.tool.call({ tool: 'Write', file_path, content, agentId } as never)
  const denied = (await write(DRAFT, OLD_SHAPE)).deny
  expect(denied).toContain('docs/evidence/ABC-12/ticket-comment-draft.md must open with its verdict line')
  expect(denied).toContain('"## QA: ABC-12"')
  expect(denied).toContain('reporting.md')
  expect((await write(`${ROOT}/docs/evidence/ABC-1/ticket-comment-draft.md`, `✗ Passed: x\n\n${REST}`)).deny).toContain('takes ✓')
  // Adjacent traffic: the same draft verdict-first, the report and the audit (not comments), a scratch file, the main loop.
  expect((await write(DRAFT, `✓ Passed with notes: the removal works; needs fixes before merge.\n\n${REST}`)).deny).toBeUndefined()
  expect((await write(`${ROOT}/docs/evidence/ABC-12/report.md`, REST)).deny).toBeUndefined()
  expect((await write(`${ROOT}/docs/evidence/ABC-12/defect-audit.md`, REST)).deny).toBeUndefined()
  expect((await write(`${ROOT}/.achilles/runs/x/reports/ticket-comment-draft.md`, REST)).deny).toBeUndefined()
  // a comment for an existing defect ticket (new evidence) is not the verdict comment
  expect((await write(`${ROOT}/docs/evidence/ABC-12/ABC-7-ticket-comment.md`, 'Reproduced again on 2.14.0-rc3; video attached.')).deny).toBeUndefined()
  expect((await $.tool.call({ tool: 'Write', file_path: DRAFT, content: REST } as never)).deny).toBeUndefined()
})

test('an Edit of a comment draft is judged on the text it lands: moving the verdict down is refused, editing below it passes', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { agentId } = await setup($, h)
  h.write(DRAFT, `✓ Passed with notes: the removal works; needs fixes before merge.\n\n${REST}`)
  const edit = (old_string: string, new_string: string) => $.tool.call({ tool: 'Edit', file_path: DRAFT, old_string, new_string, agentId } as never)
  expect((await edit('✓ Passed with notes: the removal works; needs fixes before merge.\n\n', '')).deny).toContain('must open with its verdict line')
  expect((await edit('✓ Passed with notes', '✗ Passed with notes')).deny).toContain('takes ✓')
  expect((await edit('- AC1: met.', '- AC1: met, with two leftovers.')).deny).toBeUndefined()
  expect((await edit('✓ Passed with notes: the removal works', '✗ Failed: the removal leaves the leftover redirect')).deny).toBeUndefined()
})
