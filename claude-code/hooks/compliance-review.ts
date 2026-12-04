import type { EngineInterface } from 'claude-code'

import { firstLine, run } from './io'
import { resolve } from './posix'
import { objectIdOf, placeInTree } from './spec-lint-child'

// The compliance verdicts of a run: what a reviewer in compliance mode returned for each spec and support
// file, by the content it read. A verdict is taken only from a reviewer's own return, only when the return
// validates against schemas/subagent-returns/compliance-review.schema.json (alone, or as the `compliance`
// block of a combined judge or Stage B return), only for a file whose content on disk is the content the
// reviewer names, and never for a file the reviewer itself wrote. The commit gate reads the records; the
// adapter that holds them (Claude Code's run state, the pi orchestrator's process) is the only writer. No
// run state is touched here, so both adapters use it.

export const REVIEW_REF = 'skills/achilles-orchestrator/references/test-composition-standards.md'

export type ReviewRecord = { objectId: string; verdict: 'pass' | 'fail'; rules: string[]; by: string; at: number }
/** By the absolute path of the file. */
export type ReviewRecords = Record<string, ReviewRecord>

type FileVerdict = { path?: unknown; objectId?: unknown; verdict?: unknown; judgment?: unknown }
type Emitted = { ok?: boolean; has?: boolean; parse?: string; errors?: string[]; compliance?: { status?: unknown; files?: unknown } }

export const NO_BLOCK =
  'if this was a compliance review, no verdict is recorded: its report speaks of compliance and carries no fenced json or yaml block with a `compliance` object that validates against schemas/subagent-returns/compliance-review.schema.json (per file: path, objectId, kind, verdict, judgment). Re-dispatch a reviewer with that schema named in the brief; until a verdict is recorded the files cannot be committed'

/**
 * The recorded verdicts of one review, written into the run's resume file (`compliance[]`, one entry per
 * report, replaced when the same report is recorded again): where the workflows say a compliance verdict is
 * recorded. The adapter writes it because it holds the records; a resume file that is missing or not JSON
 * is left alone. Returns true when it was written.
 */
export async function landInResume($: EngineInterface, cwd: string, runDir: string, report: string | undefined, records: ReviewRecords): Promise<boolean> {
  const files = Object.entries(records).map(([abs, r]) => ({ path: abs.startsWith(`${cwd}/`) ? abs.slice(cwd.length + 1) : abs, objectId: r.objectId, verdict: r.verdict, ...(r.rules.length ? { rules: r.rules } : {}) }))
  if (files.length === 0) return false
  const path = `${resolve(cwd, runDir)}/resume.json`
  let doc: Record<string, unknown>
  try {
    doc = JSON.parse(await $.fs.read(path)) as Record<string, unknown>
    if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return false
  } catch {
    return false
  }
  const rel = report === undefined ? undefined : report.startsWith(`${cwd}/`) ? report.slice(cwd.length + 1) : report
  const entry = { unit: (rel ?? 'review').replace(/^.*\//, '').replace(/\.md$/, ''), files, ...(rel ? { report: rel } : {}), recordedBy: 'adapter' }
  const held = Array.isArray(doc.compliance) ? (doc.compliance as { report?: unknown }[]).filter(x => !(x && typeof x === 'object' && rel !== undefined && x.report === rel)) : []
  doc.compliance = [...held, entry]
  try {
    await $.fs.write(path, `${JSON.stringify(doc, null, 2)}\n`)
    return true
  } catch {
    return false
  }
}

export type ReviewRead = { records: ReviewRecords; problems: string[]; summary?: string }

/**
 * The compliance verdicts in a reviewer's return, checked: undefined when the return carries no compliance
 * block at all. `wrote` holds the absolute paths the reviewer itself wrote during its dispatch.
 */
export async function readReview($: EngineInterface, cwd: string, text: string, by: string, at: number, wrote: ReadonlySet<string> = new Set()): Promise<ReviewRead | undefined> {
  if (!/\bcompliance\b/i.test(text)) return undefined
  const r = await run($, ['node', `${$.plugin.root}/claude-code/lib/validate.mjs`, 'subagent-returns/compliance-review', '--emit', 'compliance'], { stdin: text, timeoutMs: 30000 })
  if (!r.ok) return { records: {}, problems: [`its compliance verdict could not be read (${r.reason}); no verdict is recorded`] }
  let v: Emitted
  try {
    v = JSON.parse(r.stdout) as Emitted
  } catch {
    return { records: {}, problems: [`its compliance verdict could not be read (${firstLine(r.stderr) || `exit ${r.exitCode}`}); no verdict is recorded`] }
  }
  // A reviewer that speaks of a compliance review and returns no block has returned no verdict: say so.
  if (v.has !== true) return /\bcompliance (mode|review|verdict)\b/i.test(text) ? { records: {}, problems: [NO_BLOCK] } : undefined
  if (v.ok !== true)
    return { records: {}, problems: [`its compliance block does not validate against schemas/subagent-returns/compliance-review.schema.json (${v.parse ? `not parseable: ${v.parse}` : (v.errors ?? []).slice(0, 4).join('; ')}); no verdict is recorded`] }
  const files = Array.isArray(v.compliance?.files) ? (v.compliance!.files as FileVerdict[]) : []
  const records: ReviewRecords = {}
  const problems: string[] = []
  let pass = 0
  let fail = 0
  for (const f of files) {
    if (typeof f.path !== 'string' || typeof f.objectId !== 'string' || (f.verdict !== 'pass' && f.verdict !== 'fail')) continue
    const abs = resolve(cwd, f.path)
    const place = await placeInTree($, abs, cwd)
    // the touched list names a file by its git top-level, which may be the real path behind a link
    if (wrote.has(abs) || (place && wrote.has(`${place.top}/${place.rel}`))) {
      problems.push(`it reviewed ${f.path}, a file it wrote itself during the review; that verdict is not recorded (a reviewer changes nothing it reviews)`)
      continue
    }
    const now = place ? await objectIdOf($, place.top, place.rel) : undefined
    if (now === undefined) {
      problems.push(`it names ${f.path}, which is not a file in a git work tree; that verdict is not recorded`)
      continue
    }
    if (now !== f.objectId) {
      problems.push(`its verdict on ${f.path} names content ${f.objectId.slice(0, 10)}, and the file on disk is ${now.slice(0, 10)} (edited since, or not the content it read); that verdict is not recorded`)
      continue
    }
    const rules = Array.isArray(f.judgment) ? (f.judgment as { rule?: unknown; result?: unknown }[]).filter(x => x.result === 'fail' && typeof x.rule === 'string').map(x => x.rule as string) : []
    records[abs] = { objectId: f.objectId, verdict: f.verdict, rules: [...new Set(rules)], by, at }
    if (f.verdict === 'pass') pass++
    else fail++
  }
  return { records, problems, summary: `compliance review recorded: ${pass} file${pass === 1 ? '' : 's'} passed, ${fail} failed` }
}
