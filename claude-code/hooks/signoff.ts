import type { EngineInterface, On, TurnCompleteInput } from 'claude-code'

import {
  checkoutRoot,
  editRun,
  findDirs,
  firstLine,
  hashText,
  isDisabled,
  listDir,
  isSpecPath,
  newestSpec,
  note,
  readJson,
  readReceiptHashes,
  readRuns,
  readText,
  run,
  slugOf,
  under,
  walk,
  who,
  writeReceiptHash,
  type Who,
} from './context'
import { basename } from './posix'
import { consoleFinding, harFindings } from './secrets'
import { commands, nestedCommand } from './shell'
import { flowProblem as sharedFlowProblem, listedSteps, manifestFlowSteps, stepActs, type FlowStep } from '../../cli/lib/full-flow.mjs'
import { CAUSES, addUp, countLine, isBlocked, explains, isSighting, judgeRecord, notCapturedGaps, rowsOf, settle, type AttemptRow } from '../../cli/lib/defect-record.mjs'

// Hook 3, sign-off: a ticket transition to a completed state and a non-draft `gh pr create|ready`
// are the moments a verdict leaves the run. The adapter records the reviewers' sign-off receipt
// itself (from their reports, keyed on their agent id, so no author writes it) and, at sign-off,
// advises when the receipt or the evidence bundle for that ticket is missing, incomplete or older
// than the newest spec. The refusals: a bundle whose HAR or console log still holds a live
// credential, on every sign-off surface, because a published credential cannot be unpublished; and
// a defect that reaches the tracker without an independent confirmation. A bundle's evidence video that ends on a
// closing card stating no run verdict (closing.verdict in the manifest beside the MP4) is advice, not a refusal: the
// video can be captioned again and re-attached, so it is not irreversible (CONTRIBUTING: advise by default); so is one whose
// steps end on an action with no outcome after it. A reproducer's verdict (the
// standard defect evidence, its defect-repro JSON block) is recorded by the adapter at the
// reproducer's turn end; a bug or rework filing must cite a defect id recorded as `bug`, and a
// sign-off is refused while a sentinel of the ticket, or a verdict comment reporting defects, has
// no recorded confirmation. The main session is never bound, so a user's own decision still files.

const REF = 'skills/achilles-orchestrator/workflows/verify-change.md'
const RECEIPTS = '.achilles/adversarial-verification'
const TRANSITION = /save_issue|transitionJiraIssue|update_issue|editJiraIssue/
const COMMENT = /save_comment|addCommentToJiraIssue|create_comment/
const DONE = /done|complete|closed|resolved|shipped|released|merged|accepted/i
/** The done state of a QA team, as the whole name: "Dev tested", "To be tested" and "Tested: failed" are other states. */
const TESTED = /^(?:.*->)?\s*tested\s*$/i
const NOT_QA = /won'?t ?do|wontfix|duplicate|superseded|abandoned|cancell?ed|obsolete|invalid|not ?a ?bug/i
const VERDICTISH = /qa (test )?report|acceptance criteri|verdict|sign.?off|AC-[0-9]/i
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEGENERATE = new Set(['', '-', '.', '..', 'evidence', 'json', 'head'])
const MAX_READ = 4 * 1024 * 1024
const CONFIRMATIONS = '.achilles/defect-confirmations'
/** Every dispatch on a defect with its attempts and outcome, also the ones that reached no verdict; a confirmation is only ever a verdict. */
const ATTEMPTS = '.achilles/defect-attempts'
const CONFIRM_REF = 'skills/achilles-orchestrator/references/verify-change/phase-7a-defect-confirmation.md'
const CREATE = /createJiraIssue|create_issue|createIssue/
const SEARCH = /search|jql|query|list_?issues|getJiraIssue|get_issue|getIssue/i
const DEDUPE_REF = 'skills/bug-report/SKILL.md'
const DEFECT_TYPE = /\b(bug|rework|defect)\b/i
const DEFECT_ID = /\b([A-Za-z][A-Za-z0-9_]*-[0-9]+-D[0-9]+)\b/g
const REPORTS_DEFECTS = /\bdefects?\b|\bbugs?\b|known.?defect|\brework\b/i
const VERDICTS = new Set(['bug', 'real-in-source', 'spec-ambiguity', 'not-a-bug'])
const BASELINE_REF = 'skills/achilles-orchestrator/references/baseline-reproduction.md'
const BASELINE_RESULTS = new Set(['reproduced', 'not-reproduced', 'not-reachable', 'not-checked', 'not-applicable'])
/** Which results each origin may rest on (the rule's §"The record"). */
const ORIGIN_RESULTS: Record<string, string[]> = {
  introduced: ['not-reproduced', 'not-reachable'],
  worsened: ['reproduced'],
  'goal-not-met': ['reproduced'],
  'pre-existing': ['reproduced'],
  undetermined: ['not-checked', 'not-reproduced', 'reproduced'],
  'not-applicable': ['not-applicable'],
}
/** Days a main build may lag the merge-base before it cannot classify a defect. */
export const MAX_DRIFT_DAYS = 30
const DISPATCH_REPRODUCER = 'Dispatch an achilles-reproducer for it (verify-change step 7a, the defect-confirmation skill): its report ends with the defect-repro JSON block, which the adapter records under'

/** The way back for a record that was refused or lacks something: the orchestrator has no tool to message a reproducer that handed back. */
const COMPLETE_REF = `${CONFIRM_REF} §"When a record is refused or incomplete"`
/** Once per defect: a second refusal, or a lack no dispatch can fill, ends the search. */
const STOP = `do not dispatch for it again. List it in the report as unconfirmed with what is missing and hand back DONE_WITH_CONCERNS. A later run tries once more only when what was missing is there, or when the user asks (${COMPLETE_REF})`
type Refusal = { by: string; at: string; lacks: string[] }
/** What a fresh reproducer cannot supply: a device that is not back on its change build. (A second account nobody has is no refusal: that record is unconfirmed as it is.) */
const NOT_BY_DISPATCH = /\(baseline\.restored: true\)/
/** One record was refused, for something a dispatch can supply, and nobody has reported on the defect since. */
const mayDispatch = (refusals: Refusal[], dispatches: { by: string }[]) => refusals.length === 1 && !refusals[0]!.lacks.every(l => NOT_BY_DISPATCH.test(l)) && (dispatches.length === 0 || dispatches.at(-1)!.by === refusals[0]!.by)

const freshBrief = (report?: string) => `Dispatch a fresh achilles-reproducer to complete it, once. Its brief gives it a report path of its own, never the first one's, names the defect id and what is missing, and takes over from the first report${report ? ` (${report})` : ''} what still holds: the steps word for word, the captures, the video with its watch record and the build proof by path, and the attempts so far (${COMPLETE_REF})`

const VIDEO_REF = 'skills/evidence-capture/references/evidence-video.md'
// The opt-out line as a brief may render it: plain, a list item (`-`, `*`, `1.`), a quote, the label in bold.
const OPT_OUT_LINE = /^[ \t]*(?:>[ \t]*)?(?:[-*+][ \t]+|\d+[.)][ \t]+)?(?:\*\*|__)?evidence video:(?:\*\*|__)?[ \t]*(?:\*\*|__)?off(?![\w-])(?:\*\*|__)?[ \t]*(?:\((.*)\))?[ \t]*$/im
/** What a bundle's summary.md says when its run opted out (bundle-and-summary.md). */
const SUMMARY_SKIPPED = /video:[^\n]*skipped[^\n]*opted out/i

/** The evidence-video opt-out a task, context or brief carries (`Evidence video: off (<reason>)`), as the reason a return records. */
export function videoOptOut(text: string): string | undefined {
  const m = OPT_OUT_LINE.exec(text)
  return m ? `opted out: ${m[1]?.trim() || 'Evidence video: off'}` : undefined
}

/** Whether evidence videos are switched off for this agent's work: ACHILLES_EVIDENCE_VIDEO=off, the run's delegate line, or its brief's. */
export async function videoOptedOut($: EngineInterface, opts: { agentId?: string; brief?: string; run?: { videoOptOut?: string } } = {}): Promise<boolean> {
  const env = String((await $.env.get('ACHILLES_EVIDENCE_VIDEO').catch(() => undefined)) ?? '').trim().toLowerCase()
  if (['off', '0', 'false', 'no'].includes(env)) return true
  if (opts.run?.videoOptOut) return true
  if (opts.agentId) {
    const runs = await readRuns($)
    if (runs.some(r => r.videoOptOut && (r.agentId === opts.agentId || r.experts.some(x => x.agentId === opts.agentId)))) return true
  }
  if (opts.brief && videoOptOut((await readText($, opts.brief)) ?? '')) return true
  return false
}

type Receipt = { ticket?: unknown; negativeControl?: unknown; review?: { reviewer?: unknown; uiReviewed?: unknown; videosWatched?: unknown; coverageSufficient?: unknown; scores?: Record<string, unknown>; total?: unknown } }

const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : typeof v === 'object' && v !== null ? String((v as { name?: unknown; id?: unknown }).name ?? (v as { id?: unknown }).id ?? '') : '')

function statesOf(args: Record<string, unknown>): string[] {
  const f = (args.fields ?? {}) as Record<string, unknown>
  return [args.state, args.status, args.stateId, args.transition, args.targetStatus, f.status, f.state].map(str).filter(Boolean)
}
/** A state given by an id only (Jira's transition: { id: "31" }, Linear's stateId): what it leads to is not in the call. */
const isBareId = (states: string[]) => states.length > 0 && states.every(s => /^\d+$/.test(s) || UUID.test(s))

const keyOf = (args: Record<string, unknown>) => str(args.identifier ?? args.key ?? args.issueIdOrKey ?? args.issue ?? args.issueId ?? args.id)

/** The receipt's own problems, or none. */
export function receiptProblems(r: Receipt): string[] {
  const out: string[] = []
  if (r.negativeControl === undefined) out.push('it has no negativeControl result')
  const rv = r.review
  if (!rv || typeof rv !== 'object') return [...out, 'it has no review block']
  if (typeof rv.reviewer !== 'string' || rv.reviewer === '') out.push('no reviewer is named')
  if (rv.uiReviewed !== true) out.push('the reviewers did not review the UI')
  // probe-visual sets it false when a cited evidence video's reviewer watch failed (achilles-watch --check); absent
  // means no video was cited (the opt-out) or a receipt from before the watch
  if (rv.videosWatched === false) out.push('the reviewer\'s watch of an evidence video failed (review.videosWatched is false): fix and watch it again with npx --no-install achilles-watch')
  if (rv.coverageSufficient !== true) out.push('the reviewers did not conclude the coverage is sufficient')
  const zero = Object.entries(rv.scores ?? {}).filter(([, v]) => v === 0).map(([k]) => k)
  if (zero.length > 0) out.push(`dimension${zero.length > 1 ? 's' : ''} ${zero.join(', ')} scored 0`)
  if (typeof rv.total === 'number' && rv.total <= 12) out.push(`the total (${rv.total}) is at or below 12; rework before the report ships`)
  return out
}

async function findReceipt($: EngineInterface, top: string, key: string): Promise<{ path: string; receipt: Receipt } | undefined> {
  const exact = `${top}/${RECEIPTS}/${key}.json`
  const direct = await readJson<Receipt>($, exact)
  if (direct) return { path: exact, receipt: direct }
  for (const entry of await listDir($, `${top}/${RECEIPTS}`)) {
    if (!entry.name.endsWith('.json')) continue
    const path = `${top}/${RECEIPTS}/${entry.name}`
    const r = await readJson<Receipt>($, path)
    if (r && str(r.ticket) === key) return { path, receipt: r }
  }
  return undefined
}

// Every evidence video ends on a closing card that states the run's verdict (✓ PASSED, ✗ FAILED, ✗ DEFECT REPRODUCED, …),
// recorded in the manifest beside it as closing.verdict: achilles-video's <name>.json, or achilles-caption's
// <base>.captions.json beside <base>.captioned.mp4. The same list as cli/lib/verdict.mjs.
const VIDEO_VERDICTS = ['passed', 'failed', 'skipped', 'blocked', 'reproduced', 'not-reproduced']
const VERDICT_RULE = `${VIDEO_REF} §"The verdict on the closing card"`

/** The manifest an evidence MP4's closing card is recorded in. */
export function videoManifestPath(mp4: string): string {
  return /\.captioned\.mp4$/i.test(mp4) ? mp4.replace(/\.captioned\.mp4$/i, '.captions.json') : mp4.replace(/\.mp4$/i, '.json')
}

/**
 * The bundle's MP4s that are evidence videos, the ones whose closing card is checked: `video.mp4` (a storyboard's or
 * an API flow's), a device `recording.mp4` with no captioned copy beside it, a `.captioned.mp4`, and any MP4 with a
 * manifest beside it (a reproduction's `<defect-id>.mp4`, `flow/flow.mp4`). Any other MP4, such as an achilles-show
 * replay (`<test-folder>.mp4`, no manifest: a watchable run, not evidence), is not checked; nor is a raw recording
 * beside its captioned copy (the forensic original).
 */
export async function evidenceVideos($: EngineInterface, mp4s: string[]): Promise<string[]> {
  const out: string[] = []
  for (const f of mp4s) {
    const name = basename(f)
    if (/\.captioned\.mp4$/i.test(name)) { out.push(f); continue }
    if (mp4s.includes(f.replace(/\.mp4$/i, '.captioned.mp4'))) continue
    if (/^(video|recording)\.mp4$/i.test(name) || (await $.fs.stat(videoManifestPath(f)).catch(() => undefined))) out.push(f)
  }
  return out
}

/** What an evidence MP4's closing card lacks: its manifest, or a verdict in it. Undefined when the card states one. */
export async function videoVerdictProblem($: EngineInterface, mp4: string, shown = mp4): Promise<string | undefined> {
  const manifestPath = videoManifestPath(mp4)
  const m = await readJson<{ closing?: { verdict?: unknown }; checks?: Record<string, unknown> }>($, manifestPath)
  const name = basename(manifestPath)
  if (!m) return `the evidence video ${shown} has no manifest beside it (${name}), so its closing card's verdict cannot be checked: record it with npx --no-install achilles-video, or caption it with npx --no-install achilles-caption, and keep the manifest next to the MP4 (${VERDICT_RULE})`
  const v = m.closing?.verdict
  if (typeof v !== 'string' || v === '') return `the evidence video ${shown} ends on a closing card with no verdict (${name} has no closing.verdict): its reader cannot tell whether the run passed or failed. Caption it again with the run's recorded outcome (closing.verdict: ${VIDEO_VERDICTS.join(', ')}) through npx --no-install achilles-caption, or record the storyboard again with npx --no-install achilles-video (${VERDICT_RULE})`
  if (!VIDEO_VERDICTS.includes(v)) return `the evidence video ${shown}: closing.verdict "${v}" in ${name} is not one of ${VIDEO_VERDICTS.join(', ')} (${VERDICT_RULE})`
  // an achilles-caption copy must show its captions burned into the picture: a subtitle track alone is drawn by no
  // reader's player (Test Lab, Jira), and older manifests recorded only that a track was there (captionTrack)
  if (/\.captioned\.mp4$/i.test(mp4) && m.checks?.captionsBurned !== true)
    return `${shown}: its captions are not shown burned into the picture (${name}: checks.captionsBurned is not true${m.checks && 'captionTrack' in m.checks ? '; it records only the old captionTrack check' : ''}): a subtitle track alone is drawn by no reader's player (Jira, some viewers); render them into the picture with npx --no-install achilles-caption (${VIDEO_REF} §"Device recordings")`
  return undefined
}

// An evidence video shows the full flow it demonstrates, from a clean start through every step to the outcome, never only
// the end state of a flow that acts (a result page opened and looked at) nor the data proving it, held to the
// reproduction's own steps where they are given (a static-page defect is shown by navigating). One implementation with
// the CLIs: cli/lib/full-flow.mjs, read from the steps the manifest records (achilles-video's steps with their action,
// achilles-caption's step cues). An API flow video (achilles-flow) and a manifest that records no steps are not judged.
export { manifestFlowSteps, stepActs }
/** Why a video's steps do not show the full flow, or do not end on its outcome (cli/lib/full-flow.mjs), or undefined. */
export function flowProblem(steps: FlowStep[] | null | undefined, reproduction?: unknown, closing?: { actual?: unknown } | null): string | undefined {
  return sharedFlowProblem(steps, reproduction, closing)?.replace(/^the video /, '')
}

const WATCH_RULE = `${VIDEO_REF} §"Watching a video"`
type WatchRecord = {
  video?: unknown; videoSha256?: unknown; by?: unknown; size?: { durationMs?: unknown }
  frames?: { n?: unknown; atMs?: unknown; frameAtMs?: unknown; frame?: unknown }[]
  reproduction?: { step?: unknown; frame?: unknown; seen?: unknown; note?: unknown; optional?: unknown }[]
}
/**
 * A reproduction video is watched against the reproduction: its reproducer watch record (`<name>.watch-reproducer.json`,
 * written by achilles-watch --by reproducer --steps, never by hand) maps each step (an opening sign-in aside) to the
 * frame that shows it, seen, in order. The record is the watcher's: taken by the reproducer of this video (its name and
 * path, and its hash checked against the cited video by achilles-watch --check --video), its frames inside the video
 * and on disk, and it passes that check. What it lacks, or undefined.
 * What the frames show is the reproducer's word; the review (probe-visual) compares them with the reproduction.
 */
export async function watchRecordGap($: EngineInterface, mp4: string, shown: string, steps: unknown[]): Promise<string | undefined> {
  const file = mp4.replace(/\.mp4$/i, '.watch-reproducer.json')
  const name = basename(file)
  const fix = `run npx --no-install achilles-watch ${shown} --by reproducer --steps <the file that holds the defect-repro block as JSON>, name for each step the frame that shows it (frame, seen, note), then --check (${WATCH_RULE})`
  const w = await readJson<WatchRecord>($, file)
  if (!w) return `the reproduction video ${shown} has no reproducer watch record (${name}) mapping each reproduction step to the frame that shows it: ${fix}`
  // written by achilles-watch for this video, not by hand
  const forged: string[] = []
  if (w.by !== 'reproducer') forged.push(`it was not taken by the reproducer (by: ${JSON.stringify(w.by ?? null)})`)
  // the cited video itself, by its path: a copy of another video under the same name elsewhere is a decoy (live 3)
  const norm = (p: string) => p.replace(/\/\.\//g, '/').replace(/\/{2,}/g, '/')
  if (typeof w.video !== 'string' || norm(w.video) !== norm(mp4)) forged.push(`it names another video (${JSON.stringify(w.video ?? null)})`)
  if (typeof w.videoSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(w.videoSha256)) forged.push('it records no hash of the video (videoSha256)')
  const duration = typeof w.size?.durationMs === 'number' ? w.size.durationMs : undefined
  if (!duration) forged.push('it records no video duration (size.durationMs)')
  const frames = Array.isArray(w.frames) ? w.frames : []
  if (!frames.length) forged.push('it has no frames')
  const dir = file.slice(0, file.lastIndexOf('/') + 1)
  const frameDir = `${mp4.replace(/\.mp4$/i, '')}.watch/reproducer/`
  for (const f of frames) {
    const at = typeof f.frameAtMs === 'number' ? f.frameAtMs : f.atMs
    if (!Number.isInteger(f.n) || typeof at !== 'number' || at < 0 || (duration !== undefined && at > duration)) { forged.push(`frame ${JSON.stringify(f.n ?? null)} is not a frame of the video (its time ${JSON.stringify(at ?? null)} is not inside its ${duration ?? '?'} ms)`); continue }
    const png = typeof f.frame === 'string' ? f.frame : ''
    const where = [png.startsWith('/') ? png : `${dir}${png}`, `${frameDir}${basename(png)}`]
    const found = png && (await Promise.all(where.map(p => $.fs.stat(p).catch(() => undefined)))).some(Boolean)
    if (!found) forged.push(`frame ${f.n}'s picture ${png ? basename(png) : '(none named)'} is not on disk`)
  }
  if (forged.length) return `the reproduction video ${shown}: its watch record ${name} was not written by achilles-watch for this video: ${forged.slice(0, 4).join('; ')}: ${fix}`
  const listed = listedSteps(steps)
  const ns = new Set(frames.map(f => f.n))
  let prev = 0
  const unseen: string[] = []
  for (const step of listed) {
    const r = (w.reproduction ?? []).find(x => x.step === step)
    if (!r || !Number.isInteger(r.frame) || !ns.has(r.frame) || r.seen !== true || !String(r.note ?? '').trim() || (r.frame as number) < prev) { unseen.push(`"${step.slice(0, 80)}"`); continue }
    prev = r.frame as number
  }
  if (unseen.length) return `the reproduction video ${shown}: its watch record ${name} does not show these reproduction steps on a frame, in order: ${unseen.join(', ')}: ${fix}`
  // the watcher's own check: the video unchanged since its frames were taken, a note of its own on every frame
  const r = await run($, ['node', `${$.plugin.root}/cli/watch-video.mjs`, '--check', file, '--video', mp4], { timeoutMs: 60000 })
  if (!r.ok) return `the reproduction video ${shown}: its watch record ${name} could not be checked with achilles-watch --check (${r.reason}): ${fix}`
  if (r.exitCode !== 0) return `the reproduction video ${shown}: its watch record ${name} does not pass achilles-watch --check: ${(r.stderr || r.stdout).trim().split('\n').slice(1, 5).map((l: string) => l.trim().replace(/^- /, '')).join('; ').slice(0, 600) || `exit ${r.exitCode}`}: ${fix}`
  return undefined
}

/** What an evidence MP4's steps lack to show the full flow; undefined when they show it, or record none. */
export async function videoFlowProblem($: EngineInterface, mp4: string, shown = mp4): Promise<string | undefined> {
  const m = await readJson<{ closing?: { actual?: unknown } }>($, videoManifestPath(mp4))
  const p = flowProblem(manifestFlowSteps(m), undefined, m?.closing)
  return p && `${shown} ${p}`
}

async function bundleArtifacts($: EngineInterface, dir: string): Promise<{ har: string[]; console: string[]; any: boolean; mp4: boolean; mp4s: string[] }> {
  const har: string[] = []
  const cons: string[] = []
  const mp4s: string[] = []
  let any = false
  let mp4 = false
  const visit = async (d: string, level: number) => {
    for (const e of await listDir($, d)) {
      const full = `${d}/${e.name}`
      if (e.kind === 'file') {
        if (e.name.endsWith('.har')) (har.push(full), (any = true))
        else if (e.name === 'console.log') (cons.push(full), (any = true))
        else if (e.name.endsWith('.mp4')) (mp4 = true), (any = true), mp4s.push(full)
        else if (e.name === 'video.webm' || e.name === 'run-video.webm' || e.name === 'trace.zip') any = true
      } else if (e.kind === 'dir') {
        if (e.name === 'screenshots') {
          if ((await listDir($, full)).length > 0) any = true
        } else if (level === 0) await visit(full, 1)
      }
    }
  }
  await visit(dir, 0)
  return { har, console: cons, any, mp4, mp4s }
}

async function findBundle($: EngineInterface, top: string, key: string): Promise<string | undefined> {
  const k = key.toLowerCase()
  const extra = await $.env.get('ACHILLES_EVIDENCE_DIR').catch(() => undefined)
  const roots = [...(extra ? [extra] : []), ...(await findDirs($, top, 'evidence'))]
  for (const root of roots) {
    const level1 = (await listDir($, root)).filter(e => e.kind === 'dir').map(e => `${root}/${e.name}`)
    const candidates = [...level1]
    for (const d of level1) for (const e of await listDir($, d)) if (e.kind === 'dir') candidates.push(`${d}/${e.name}`)
    for (const d of candidates) {
      const base = basename(d).toLowerCase()
      const named = base === k || (base.startsWith(k) && /[-_.]/.test(base[k.length] ?? ''))
      const summary = named || UUID.test(key) ? await readText($, `${d}/summary.md`) : undefined
      if (summary === undefined) continue
      if (!named && !summary.toLowerCase().includes(k)) continue
      if ((await bundleArtifacts($, d)).any) return d
    }
  }
  return undefined
}

/** The live credentials a bundle's HARs and console logs hold, by file (values withheld). */
async function bundleSecrets($: EngineInterface, bundle: string): Promise<string[]> {
  const { har, console: cons } = await bundleArtifacts($, bundle)
  const out: string[] = []
  for (const f of [...har, ...cons]) {
    const label = f.slice(bundle.length + 1)
    const st = await $.fs.stat(f).catch(() => undefined)
    if (st && st.size > MAX_READ) {
      out.push(`${label}: ${Math.round(st.size / 1048576)} MB, too large to verify (a HAR that size still carries response bodies)`)
      continue
    }
    const text = (await readText($, f)) ?? ''
    if (f.endsWith('.har')) for (const x of harFindings(text)) out.push(`${label}: ${x}`)
    else {
      const x = consoleFinding(text)
      if (x) out.push(`${label}: ${x}`)
    }
  }
  return out
}

type Surface = { kind: 'transition' | 'comment' | 'pr'; key: string; branchBound: boolean; body?: string }

export type Confirmation = { ticket?: unknown; 'defect-id'?: unknown; verdict?: unknown; recordedBy?: unknown }

/** The adapter-recorded confirmation of one defect id, or why there is none. */
export async function confirmationOf($: EngineInterface, top: string, defectId: string): Promise<{ verdict: string; path: string; record: Record<string, unknown> } | { missing: string }> {
  const ticket = defectId.replace(/-D[0-9]+$/, '')
  const path = `${top}/${CONFIRMATIONS}/${ticket}/${defectId}.json`
  const text = await readText($, path)
  if (text === undefined) return { missing: `${defectId}: no recorded confirmation (${CONFIRMATIONS}/${ticket}/${defectId}.json)` }
  const recorded = (await readReceiptHashes($))[path]
  if (recorded === undefined) return { missing: `${defectId}: the confirmation was not recorded by the adapter from a reproducer's report in this session` }
  if (recorded !== hashText(text)) return { missing: `${defectId}: the confirmation changed after the adapter recorded it` }
  let c: Confirmation = {}
  try {
    c = JSON.parse(text) as Confirmation
  } catch {
    return { missing: `${defectId}: the confirmation is not readable JSON` }
  }
  return { verdict: str(c.verdict), path, record: c as Record<string, unknown> }
}

type Attempts = { ticket: string; 'defect-id': string; refusals?: Refusal[]; dispatches: { by: string; report?: string; at: string; outcome: string; needs?: string[]; record?: string; rows: AttemptRow[] }[] }
const attemptsPath = (top: string, id: string) => `${top}/${ATTEMPTS}/${id.replace(/-D[0-9]+$/, '')}/${id}.json`

/** The dispatches on record for a defect, and whether this session's adapter wrote them; a file changed since then is not read (`broken`), nor one that is not readable. */
async function attemptsOf($: EngineInterface, top: string, id: string): Promise<{ dispatches: Attempts['dispatches']; refusals: Refusal[]; own: boolean; broken?: true }> {
  const path = attemptsPath(top, id)
  const text = await readText($, path)
  const recorded = (await readReceiptHashes($))[path]
  if (text === undefined) return { dispatches: [], refusals: [], own: false }
  if (recorded !== undefined && recorded !== hashText(text)) return { dispatches: [], refusals: [], own: false, broken: true }
  try {
    const { dispatches: d, refusals } = JSON.parse(text) as Attempts
    return Array.isArray(d) ? { dispatches: d, refusals: Array.isArray(refusals) ? refusals : [], own: recorded !== undefined } : { dispatches: [], refusals: [], own: false, broken: true }
  } catch {
    return { dispatches: [], refusals: [], own: false, broken: true }
  }
}

/** Whether a fresh reproducer may still be sent for this defect's record: nobody was yet, or one record was refused for something a dispatch can supply. */
async function dispatchAgain($: EngineInterface, top: string, id: string): Promise<boolean> {
  const { dispatches, refusals } = await attemptsOf($, top, id)
  return refusals.length === 0 ? dispatches.at(-1)?.outcome !== 'unconfirmed' : mayDispatch(refusals, dispatches)
}

/** Who to send for the defects a refusal names: a reproducer, or nobody any more. */
async function dispatchLine($: EngineInterface, top: string, text: string, where: string): Promise<string> {
  const ids = [...new Set([...text.matchAll(DEFECT_ID)].map(m => m[1]!))]
  const spent: string[] = []
  for (const id of ids) if (!(await dispatchAgain($, top, id))) spent.push(id)
  return [ids.length === 0 || spent.length < ids.length ? `${DISPATCH_REPRODUCER} ${where}/<defect-id>.json.` : '', spent.length > 0 ? `${spent.join(', ')}: ${STOP}.` : ''].filter(Boolean).join(' ')
}

/** What an unconfirmed defect needs, when the last dispatch left it without a verdict; undefined otherwise. */
async function unconfirmedNeeds($: EngineInterface, top: string, id: string): Promise<string | undefined> {
  const { dispatches, own } = await attemptsOf($, top, id)
  const last = dispatches.at(-1)
  return own && last?.outcome === 'unconfirmed' ? (last.needs ?? []).join('; ') : undefined
}

/** The ticket's defect ids its sentinels cite: `[SENTINEL <KEY>-D<n>]` in any spec under the checkout. */
async function sentinelIds($: EngineInterface, top: string, key: string): Promise<string[]> {
  const re = new RegExp(`\\[SENTINEL (${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-D[0-9]+)\\]`, 'g')
  const ids = new Set<string>()
  for (const f of await walk($, top, { depth: 8, max: 3000, skip: /^(node_modules|\.git|\.achilles|dist|build)$/ })) {
    if (!isSpecPath(f)) continue
    for (const m of ((await readText($, f)) ?? '').matchAll(re)) ids.add(m[1]!)
  }
  return [...ids]
}

/** The confirmed bugs a sign-off would report whose other client platforms are not accounted for. */
async function crossPlatformForSignoff($: EngineInterface, top: string, key: string, surface: Surface): Promise<{ text: string; id: string; again: boolean }[]> {
  const out: { text: string; id: string; again: boolean }[] = []
  const ids = new Set(await sentinelIds($, top, key))
  if (surface.kind === 'comment' && surface.body && REPORTS_DEFECTS.test(surface.body)) for (const m of surface.body.matchAll(DEFECT_ID)) ids.add(m[1]!)
  const exists = async (p: string) => Boolean(await $.fs.stat(p.startsWith('/') ? p : `${top}/${p}`).catch(() => undefined))
  for (const id of ids) {
    const c = await confirmationOf($, top, id)
    if ('missing' in c || c.verdict !== 'bug') continue
    const gaps = [...(await crossPlatformGaps(c.record, exists)), ...mergeRefGaps(c.record)]
    if (gaps.length > 0) out.push({ text: `the sentinel [SENTINEL ${id}]: ${gaps.join('; ')}`, id, again: await dispatchAgain($, top, id) })
  }
  return out
}

/**
 * The ticket's defects whose last dispatch ended without a verdict and that have none on record, from this session or
 * an earlier one. A verdict other than `bug` or a proven `not-a-bug` does not cover a sighting that came after it.
 */
async function unconfirmedOfTicket($: EngineInterface, top: string, key: string): Promise<{ id: string; needs: string; again: boolean }[]> {
  const out: { id: string; needs: string; again: boolean }[] = []
  for (const d of await listDir($, `${top}/${ATTEMPTS}`)) {
    // the ticket itself, or the one a PR's branch is named after (feat-abc-1-toggle)
    if (d.kind !== 'dir' || !names(key.toLowerCase(), d.name.toLowerCase())) continue
    for (const e of await listDir($, `${top}/${ATTEMPTS}/${d.name}`)) {
      if (!e.name.endsWith('.json')) continue
      const id = e.name.slice(0, -'.json'.length)
      const { dispatches, refusals, broken } = await attemptsOf($, top, id)
      const last = dispatches.at(-1)
      if (!broken && last?.outcome !== 'unconfirmed') continue
      const held = await readJson<Record<string, unknown>>($, `${top}/${CONFIRMATIONS}/${d.name}/${e.name}`)
      if (held === undefined || (held.verdict !== 'bug' && !explains(held, 1) && (broken || last?.rows.some(isSighting)))) out.push({ id, needs: broken ? `its reproducer again: ${ATTEMPTS}/${d.name}/${e.name} is not as the adapter wrote it` : (last?.needs ?? []).join('; ') || 'a verdict', again: broken === true || mayDispatch(refusals, dispatches) })
    }
  }
  return out
}

const unconfirmedDeny = (key: string, left: { id: string; needs: string; again: boolean }[], bareId = false) =>
  `achilles: ${key} has a suspected defect that is not confirmed and not ruled out:\n${left.map(d => `  - ${d.id}: unconfirmed, needs ${d.needs}`).join('\n')}\n${bareId ? 'This call moves the ticket by an id, which does not say where to. When that is not a done state, name it (targetStatus: { name: "<status>" }) and the call goes through. When it is: leave' : 'Leave'} the ticket where it is and hand back DONE_WITH_CONCERNS with these listed first when they lose data, money or access. ${left.some(d => d.again) ? `Before that, dispatch a fresh reproducer once for ${left.filter(d => d.again).map(d => d.id).join(', ')} (${COMPLETE_REF}). ` : ''}${left.some(d => !d.again) ? `For ${left.filter(d => !d.again).map(d => d.id).join(', ')}: ${STOP}. ` : ''}The user may close the ticket with it open, from the main session (${CONFIRM_REF} §"What the orchestrator does with the verdicts").`

/** What makes a sign-off report defects nobody confirmed: sentinels without a `bug` verdict, a defect-reporting comment with no confirmation at all. */
async function unconfirmedForSignoff($: EngineInterface, top: string, key: string, surface: Surface): Promise<string[]> {
  const out: string[] = []
  for (const id of await sentinelIds($, top, key)) {
    const c = await confirmationOf($, top, id)
    const needs = 'missing' in c ? await unconfirmedNeeds($, top, id) : undefined
    if (needs !== undefined) out.push(`the sentinel [SENTINEL ${id}]: ${id} is unconfirmed (it needs ${needs}): remove the sentinel, or keep the test without test.fail`)
    else if ('missing' in c) out.push(`the sentinel [SENTINEL ${id}]: ${c.missing}`)
    else if (c.verdict !== 'bug') out.push(`the sentinel [SENTINEL ${id}]: the reproducer's verdict is \`${c.verdict}\`, not \`bug\``)
  }
  if (surface.kind === 'comment' && surface.body && REPORTS_DEFECTS.test(surface.body)) {
    const cited = [...surface.body.matchAll(DEFECT_ID)].map(m => m[1]!)
    const held = (await listDir($, `${top}/${CONFIRMATIONS}/${key}`)).filter(e => e.name.endsWith('.json'))
    if (cited.length === 0 && held.length === 0) out.push(`this comment reports defects for ${key}, and no defect of ${key} has a recorded confirmation`)
    for (const id of cited) {
      const c = await confirmationOf($, top, id)
      if (!('missing' in c)) continue
      const needs = await unconfirmedNeeds($, top, id)
      if (needs === undefined) out.push(`the comment cites ${c.missing}`)
      // an unconfirmed defect may be reported as what it is
      else if (!surface.body.split('\n').some(l => l.includes(id) && /\b(unconfirmed|not confirmed)\b/i.test(l))) out.push(`${id} is unconfirmed, and the comment does not say so: write "${id}: unconfirmed, needs ${needs}" on its line`)
    }
  }
  return out
}

/** A defect filing (a bug, rework or defect-labelled issue an Achilles agent creates): refused unless it cites a defect id recorded as `bug`. */
export async function judgeFiling($: EngineInterface, text: string, w?: Who): Promise<{ deny?: string }> {
  if (w && (w.run.trackerSearches ?? 0) === 0)
    return { deny: `achilles: this files a defect before the run searched the tracker for an existing one. Search first: the ticket under test's sub-tasks and links, then open and recently closed bugs with the same screen, message or error text. File nothing new for a defect that already has a ticket; comment there with the new evidence (${DEDUPE_REF} §"Step 0b: search for an existing ticket before drafting a new one").` }
  const top = await checkoutRoot($, await $.session.cwd())
  const cited = [...new Set([...text.matchAll(DEFECT_ID)].map(m => m[1]!))]
  if (cited.length === 0)
    return { deny: `achilles: this files a defect that cites no confirmed defect id (<TICKET>-D<n>). ${DISPATCH_REPRODUCER} ${CONFIRMATIONS}/<ticket>/<defect-id>.json; then file it citing that id. A defect the reproducer did not call a bug is filed only on the user's decision, from the main session (${CONFIRM_REF}).` }
  const problems: string[] = []
  const open: string[] = []
  let bug = false
  for (const id of cited) {
    const c = await confirmationOf($, top, id)
    const needs = 'missing' in c ? await unconfirmedNeeds($, top, id) : undefined
    if (needs !== undefined) open.push(`${id} is unconfirmed: it needs ${needs}`)
    else if ('missing' in c) problems.push(c.missing)
    else if (c.verdict !== 'bug') problems.push(`${id}: the reproducer's verdict is \`${c.verdict}\`, not \`bug\``)
    else {
      const gaps = await crossPlatformGaps(c.record, async p => Boolean(await $.fs.stat(p.startsWith('/') ? p : `${top}/${p}`).catch(() => undefined)))
      const refGaps = mergeRefGaps(c.record)
      if (refGaps.length > 0) problems.push(`${id}: ${refGaps.join('; ')}`)
      else if (gaps.length > 0) problems.push(`${id}: ${gaps.join('; ')}; the ticket says where else it happens ("Also reproduced on web (staging main, <commit>): 3/3", or "Android only: not reproduced on web (0/3)") (${BASELINE_REF} §"Other platforms: where else it happens")`)
      else bug = true
    }
  }
  if (bug) return {}
  if (problems.length === 0) return { deny: `achilles: nothing is filed for a defect no reproducer could confirm:\n${open.map(s => `  - ${s}`).join('\n')}\nList it in the report as unconfirmed with what it needs, and go on with the run. An unconfirmed defect is filed only on the user's decision, from the main session (${CONFIRM_REF}).` }
  problems.push(...open)
  return { deny: `achilles: this defect filing has no independently confirmed bug behind it:\n${problems.map(s => `  - ${s}`).join('\n')}\n${await dispatchLine($, top, cited.join(' '), `${CONFIRMATIONS}/<ticket>`)} A defect with another verdict is filed only on the user's decision, from the main session (${CONFIRM_REF}).` }
}

async function judge($: EngineInterface, surface: Surface, agentId: string | undefined): Promise<{ deny?: string }> {
  const cwd = await $.session.cwd()
  const top = await checkoutRoot($, cwd)
  const key = surface.key
  if (DEGENERATE.has(key.toLowerCase()) || key.length < 3 || !/[a-z0-9]/i.test(key)) {
    if (surface.kind !== 'comment') await note($, agentId, `this sign-off names no usable ticket key ("${key}"), so its receipt and evidence bundle cannot be found (${REF}).`)
    return {}
  }
  const bundle = await findBundle($, top, key)
  if (bundle) {
    const secrets = await bundleSecrets($, bundle)
    if (secrets.length > 0)
      return { deny: `achilles: the evidence bundle ${bundle.slice(top.length + 1)} still holds a live credential, so this sign-off would publish it:\n${secrets.map(s => `  - ${s}`).join('\n')}\nRedact each value (keep the field, replace the value with [REDACTED]) or delete the file, record what was removed in the bundle's summary.md under "## Redactions", then sign off again.` }
  }
  if (bundle) {
    // each evidence video must say on its closing card whether the run passed (advice: a video can be captioned again
    // and re-attached after the sign-off, so the call goes through)
    const cited = await evidenceVideos($, (await bundleArtifacts($, bundle)).mp4s)
    const verdicts = (await Promise.all(cited.map(f => videoVerdictProblem($, f, f.slice(top.length + 1))))).filter((s): s is string => Boolean(s))
    if (verdicts.length > 0)
      await note($, agentId, `Caption or record each evidence video below again so its closing card states the run's verdict, replace it in the bundle and on the ticket, and check it with npx --no-install achilles-watch. The evidence bundle ${bundle.slice(top.length + 1)} holds an evidence video whose closing card does not state the run's verdict, so its reader has to compare Expected and Actual:\n${verdicts.map(s => `  - ${s}`).join('\n')}\nReferences:\n- ${VIDEO_REF}`)
    // and each shows the whole flow it demonstrates, not only its end state (advice, for the same reason)
    const flows = (await Promise.all(cited.map(f => videoFlowProblem($, f, f.slice(top.length + 1))))).filter((s): s is string => Boolean(s))
    if (flows.length > 0)
      await note($, agentId, `Record each evidence video below again so it shows the whole flow, from a clean start (the app or page opened, signed in as needed) through every step to the outcome, replace it in the bundle and on the ticket, and check it with npx --no-install achilles-watch. The evidence bundle ${bundle.slice(top.length + 1)} holds an evidence video that shows only the end state:\n${flows.map(s => `  - ${s}`).join('\n')}\nReferences:\n- ${VIDEO_REF}`)
  }
  const unconfirmed = await unconfirmedForSignoff($, top, key, surface)
  const unplaced = unconfirmed.length > 0 ? [] : await crossPlatformForSignoff($, top, key, surface)
  if (unplaced.length > 0)
    return { deny: `achilles: this sign-off reports defects of a product with other client platforms, and does not say where else they happen:\n${unplaced.map(s => `  - ${s.text}`).join('\n')}\n${[...unplaced.filter(u => u.again).map(u => `${u.id}: dispatch a fresh achilles-reproducer to complete it, once (${COMPLETE_REF}).`), ...unplaced.filter(u => !u.again).map(u => `${u.id}: ${STOP}.`)].join('\n')}\nA complete record holds a check of the other platforms' main builds (same claim and oracle, staging only, within the brief's budget), each other platform checked, not applicable with how that was checked, or not checked for a listed reason (${BASELINE_REF} §"Other platforms: where else it happens").` }
  if (unconfirmed.length > 0)
    return { deny: `achilles: this sign-off reports defects that no independent reproducer confirmed:\n${unconfirmed.map(s => `  - ${s}`).join('\n')}\n${await dispatchLine($, top, unconfirmed.join(' '), `${CONFIRMATIONS}/${key}`)} Sign off once every defect has a recorded verdict; remove the sentinel of any defect whose verdict is not \`bug\` (${CONFIRM_REF}).` }
  // A suspected defect nobody could confirm is not a passed ticket: the user decides whether it is done with it open.
  const left = await unconfirmedOfTicket($, top, key)
  if (left.length > 0 && surface.kind === 'transition') return { deny: unconfirmedDeny(key, left) }
  const problems: string[] = []
  const unsaid = left.filter(d => !(surface.body ?? '').includes(d.id))
  if (unsaid.length > 0) problems.push(`it does not name ${unsaid.map(d => `${d.id} (unconfirmed, needs ${d.needs})`).join(', ')}: write "<id>: unconfirmed, needs <what>" for each`)
  const found = await findReceipt($, top, key)
  if (!found) problems.push(`no sign-off receipt ${RECEIPTS}/${key}.json under ${top}`)
  else {
    const own = receiptProblems(found.receipt)
    if (own.length > 0) problems.push(`the receipt ${found.path.slice(top.length + 1)} is incomplete: ${own.join('; ')}`)
    const recorded = (await readReceiptHashes($))[found.path]
    const text = (await readText($, found.path)) ?? ''
    if (recorded === undefined) problems.push('the receipt was not recorded by the adapter from a reviewer’s report in this session')
    else if (recorded !== hashText(text)) problems.push('the receipt changed after the adapter recorded it')
    const st = await $.fs.stat(found.path).catch(() => undefined)
    const newest = await newestSpec($, top)
    if (st && newest > st.mtimeMs) problems.push('the receipt is OLDER than the most recently edited spec')
  }
  if (bundle && !(await bundleArtifacts($, bundle)).mp4 && !SUMMARY_SKIPPED.test((await readText($, `${bundle}/summary.md`)) ?? '') && !(await videoOptedOut($, { agentId })))
    problems.push(`the evidence bundle ${bundle.slice(top.length + 1)} has no captioned MP4 (video.mp4): every verdict carries one unless the run opted out (ACHILLES_EVIDENCE_VIDEO=off, or "Evidence video: off (<reason>)" in the delegate context); record it with npx --no-install achilles-video (${VIDEO_REF})`)
  if (!bundle) problems.push(`no evidence bundle for ${key} (an evidence/<${surface.branchBound ? 'branch' : 'ticket'}>-… directory with summary.md and a screenshot, video, trace or HAR)${surface.branchBound ? '; a PR with no ticket binds the bundle to the BRANCH' : ''}`)
  if (problems.length > 0) {
    const what = surface.kind === 'comment' ? 'this verdict-shaped comment reads as verified, but' : surface.kind === 'pr' ? 'this PR publishes the work as verified, but' : 'this transition signs the ticket off, but'
    await note($, agentId, `${what}:\n- ${problems.join('\n- ')}\nOne ticket, one run of the verify-change workflow: run the adversarial review for ${key} before signing off (${REF}).`)
  }
  return {}
}

function prPublishes(command: string): boolean {
  const lines = [command]
  for (const m of command.matchAll(/\$\(([^)]*)\)|`([^`]*)`/g)) lines.push(m[1] ?? m[2] ?? '')
  for (const line of lines) {
    for (const cmd of commands(line).commands) {
      const inner = nestedCommand(cmd.args)
      const all = inner === undefined ? [cmd] : commands(inner).commands
      for (const c of all) {
        const a = c.args
        if (a[0] !== 'gh') continue
        const words = a.slice(1).flatMap(w => w.split(/\s+/)).filter(Boolean)
        if (words[0] !== 'pr' || (words[1] !== 'create' && words[1] !== 'ready')) continue
        if (words[1] === 'ready') return true
        let draft = false
        for (let i = 2; i < a.length; i++) {
          const t = a[i]!
          if (t === '--title' || t === '-t' || t === '--body' || t === '-b' || t === '--base' || t === '-B') i++
          else if (t === '--draft' || t === '-d') draft = true
          else if (/^(--draft|-d)=/.test(t)) draft = /^(1|t|true)$/i.test(t.slice(t.indexOf('=') + 1))
        }
        if (!draft) return true
      }
    }
  }
  return false
}

async function branchKey($: EngineInterface): Promise<string> {
  const r = await run($, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { timeoutMs: 3000 })
  return r.ok && r.exitCode === 0 ? r.stdout.trim().replace(/\//g, '-') : ''
}

/** A reviewer's report or hand-back may carry the receipt fields as a JSON block with a "ticket" key. */
function receiptBlocks(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const m of text.matchAll(/```json\s*\n([\s\S]*?)```/g)) {
    try {
      const v = JSON.parse(m[1]!) as unknown
      const rec = (v as { signoff?: unknown }).signoff ?? v
      if (rec && typeof rec === 'object' && typeof (rec as { ticket?: unknown }).ticket === 'string') out.push(rec as Record<string, unknown>)
    } catch {
      /* not a receipt block */
    }
  }
  return out
}

/** Called at a reviewer's turn end (hooks.ts): merges the receipt fields it reported into the ticket's receipt. */
export async function recordReceipt($: EngineInterface, w: Who, e: TurnCompleteInput) {
  if (w.role !== 'reviewer' || !w.expert) return
  const cwd = await $.session.cwd()
  const report = w.expert.report ? await readText($, under(cwd, w.expert.report)) : undefined
  const blocks = receiptBlocks(`${e.answer}\n${report ?? ''}`)
  if (blocks.length === 0) return
  const top = await checkoutRoot($, cwd)
  for (const block of blocks) {
    const ticket = String(block.ticket)
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{2,}$/.test(ticket)) continue
    const path = `${top}/${RECEIPTS}/${ticket}.json`
    const held = (await readJson<Record<string, unknown>>($, path)) ?? {}
    const review = { ...((held.review as Record<string, unknown>) ?? {}), ...((block.review as Record<string, unknown>) ?? {}) }
    const scores = { ...(((held.review as { scores?: object })?.scores as object) ?? {}), ...(((block.review as { scores?: object })?.scores as object) ?? {}) }
    const recordedBy = [...((held.recordedBy as unknown[]) ?? []), { agentId: w.expert.agentId, run: w.run.id }]
    const merged = { ...held, ...block, review: { ...review, scores }, ranAt: new Date(await $.clock.now()).toISOString(), recordedBy }
    const text = `${JSON.stringify(merged, null, 2)}\n`
    await $.fs.write(path, text)
    await writeReceiptHash($, path, hashText(text))
  }
}

/** The defect-repro blocks a reproducer's report or hand-back carries: fenced json with a defect-id and a verdict, or a blocked status. */
export function confirmationBlocks(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const m of text.matchAll(/```json\s*\n([\s\S]*?)```/g)) {
    try {
      const v = JSON.parse(m[1]!) as Record<string, unknown>
      if (v && typeof v === 'object' && typeof v['defect-id'] === 'string' && (typeof v.verdict === 'string' || isBlocked(v))) out.push(v)
    } catch {
      /* not a confirmation block */
    }
  }
  return out
}

/** What a bug verdict's reproduction evidence lacks: no evidence, a cited file that does not exist, and no captioned MP4 unless the run opted out. */
export async function evidenceGaps($: EngineInterface, cwd: string, block: Record<string, unknown>, optedOut = false): Promise<string[]> {
  const gaps: string[] = []
  const at = (p: string) => (p.startsWith('/') ? p : `${cwd}/${p}`)
  const evidence = Array.isArray(block.evidence) ? block.evidence.filter((x): x is string => typeof x === 'string') : []
  if (evidence.length === 0) gaps.push('a bug verdict with no reproduction evidence (evidence is empty)')
  for (const f of evidence) if (!(await $.fs.stat(at(f)).catch(() => undefined))) gaps.push(`the evidence ${f} does not exist`)
  if (block.surface === undefined) gaps.push('a bug verdict that names no surface (ui, api, backend, data)')
  const video = typeof block.video === 'string' ? block.video : ''
  const skipped = typeof block['video-skipped'] === 'string' ? block['video-skipped'] : ''
  if (video === 'skipped') {
    if (!optedOut) gaps.push(`a bug with video: skipped, and the run did not opt out of evidence videos (ACHILLES_EVIDENCE_VIDEO=off, or "Evidence video: off (<reason>)" in the brief); record the captioned MP4 with npx --no-install achilles-video (${VIDEO_REF})`)
    else if (!/^opted out/.test(skipped)) gaps.push('a bug with video: skipped and no video-skipped reason ("opted out: <why>")')
  } else if (video === 'not-captured') {
    // the verdict rests on what was seen; a defect that shows rarely may never be on a recording, one that shows every time is recorded
    gaps.push(...notCapturedGaps(block))
  } else if (!/\.mp4$/.test(video)) gaps.push(`a bug with no captioned reproduction MP4 (video: <path>.mp4, recorded with npx --no-install achilles-video; a .webm alone is not one) (${VIDEO_REF})`)
  else {
    const st = await $.fs.stat(at(video)).catch(() => undefined)
    if (!st || st.size === 0) gaps.push(`the reproduction video ${video} does not exist or is empty`)
    else {
      // its closing card states the reproduction's verdict, and a bug's video shows the defect reproduced
      const problem = await videoVerdictProblem($, at(video), video)
      if (problem) gaps.push(problem)
      else {
        const m = await readJson<{ closing?: { verdict?: string } }>($, videoManifestPath(at(video)))
        const v = m?.closing?.verdict
        if (v !== 'reproduced' && v !== 'failed') gaps.push(`the reproduction video ${video} ends on "${v}", but the verdict is bug: a bug's video shows the defect reproduced (✗ DEFECT REPRODUCED), or a verification failing (✗ FAILED) (${VERDICT_RULE})`)
        // it shows every step of the reproduction as written, acting where it acts (a sign-in is off camera, not counted)
        const flow = flowProblem(manifestFlowSteps(m), block.steps, (m as { closing?: { actual?: unknown } } | undefined)?.closing)
        if (flow) gaps.push(`the reproduction video ${video} ${flow}`)
        else if (Array.isArray(block.steps) && block.steps.length) {
          const gap = await watchRecordGap($, at(video), video, block.steps)
          if (gap) gaps.push(gap)
        }
      }
    }
  }
  return gaps
}

const SHA = /^[0-9a-f]{7,40}$/
/** Two abbreviations of one commit name the same commit. */
const sameCommit = (a: string, b: string) => SHA.test(a) && SHA.test(b) && (a.startsWith(b) || b.startsWith(a))

const PROOF_KINDS = ['embedded', 'ci-metadata', 'deployment-record', 'local-build']
const WEB_LIKE = new Set(['web', 'api'])

const changeBuildOf = (block: Record<string, unknown>): Record<string, unknown> => {
  const cb = (block.baseline as Record<string, unknown> | undefined)?.['change-build']
  return typeof cb === 'object' && cb !== null ? (cb as Record<string, unknown>) : {}
}
/** The PR number in a change build's under-test name ("PR 77", "#77"), for fetching its merge ref. */
const prNumber = (block: Record<string, unknown>) => /(?:PR|pull)\s*#?\s*(\d+)|#(\d+)/i.exec(str(changeBuildOf(block)['under-test']))?.slice(1).find(Boolean) ?? ''

/** Commit-like tokens in a text: 7 to 40 hex characters with a letter and a digit, standing alone. */
const commitTokens = (text: string) => (text.toLowerCase().match(/(?<![0-9a-z])[0-9a-f]{7,40}(?![0-9a-z])/g) ?? []).filter(t => /[a-f]/.test(t) && /[0-9]/.test(t))

/** Whether a text names this commit: also by an abbreviation of digits only, which is not taken for a commit unless it is this one. */
const namesCommit = (text: string, commit: string) => (text.toLowerCase().match(/(?<![0-9a-z])[0-9a-f]{7,40}(?![0-9a-z])/g) ?? []).some(t => sameCommit(t, commit))

/** What a build's commit source lacks. CI metadata is proven on a device by the digest of the binary installed, and on the web by the build job, the job that deployed it and the version the page served, which ties the build to its commit; a local build by its command on a clean checkout. */
export function sourceGaps(src: Record<string, unknown>, platform: string, label: string, field: string, commit: string): string[] {
  const kind = str(src.kind)
  if (!PROOF_KINDS.includes(kind) || !str(src.ref).trim()) return [`the ${label} build does not say where its commit was read (${field}: kind embedded, ci-metadata, deployment-record or local-build, and ref) (${BASELINE_REF} §"The main build")`]
  // the developer's uncommitted work is a change build too: the commit it stands on, and what is changed on top of it
  if (kind === 'local-build' && label === 'change' && str(src.command).trim() && src.clean === false && str(src.uncommitted).trim()) return []
  if (kind === 'local-build' && (!str(src.command).trim() || src.clean !== true)) return [`a local build of the ${label} build that does not record its build command and a clean checkout of ${label === 'main' ? 'main-commit' : 'its commit'} (${field}.command, clean: true: git status --porcelain empty, git rev-parse HEAD equal to the commit${label === 'change' ? '; for work not committed yet, clean: false and uncommitted: the files git status --porcelain lists' : ''})`]
  if (kind !== 'ci-metadata') return []
  if (WEB_LIKE.has(platform)) {
    if (!str(src['build-job']).trim() || !str(src['deploy-job']).trim() || !str(src['served-version']).trim()) return [`a ${label} commit read from CI metadata on the web with no build-job, deploy-job and served-version (${field}: the CI job that built that commit and printed its version, the job that deployed that version to the host, and the version the page served during the attempts) (${BASELINE_REF} §"The main build")`]
    if (!SHA.test(commit)) return []
    // The version served is the build's own word: a commit in it is the commit; a version number is tied to the commit by the build job that printed it.
    if (namesCommit(str(src['served-version']), commit)) return []
    const served = commitTokens(str(src['served-version']))
    if (served.length > 0) {
      return [`the version served names ${served[0]}, not the ${label} build's commit ${commit}: the host serves another build (${field}.served-version)`]
    } else if (!namesCommit(str(src['build-job']), commit)) return [`the version served names no commit, and the build job does not name ${commit}, so nothing ties the ${label} build served to that commit (${field}.build-job: the commit it checked out)`]
    return []
  }
  const art = str(src['artifact-sha256']).toLowerCase()
  const inst = str(src['installed-sha256']).toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(art) || !/^[0-9a-f]{64}$/.test(inst)) return [`a ${label} commit read from CI metadata with no SHA-256 of the CI artifact and of the installed file (${field}.artifact-sha256, installed-sha256)`]
  if (src['artifact-zip-sha256'] !== undefined && !/^[0-9a-f]{64}$/.test(str(src['artifact-zip-sha256']).toLowerCase())) return [`${field}.artifact-zip-sha256 is not a SHA-256 (the downloaded CI archive; artifact-sha256 is the app binary inside it)`]
  if (art !== inst) return ['the CI artifact the commit was read from is not the file installed (artifact-sha256 differs from installed-sha256), so the commit says nothing about the build under test']
  return []
}

/** A change build of work the developer has not committed yet. */
const uncommittedWork = (change: Record<string, unknown>) => ((change.source ?? {}) as Record<string, unknown>).kind === 'local-build' && ((change.source ?? {}) as Record<string, unknown>).clean === false

/** The name of a PR or branch appears in a text as itself, not as part of a longer name (PR 77 is not PR 771). */
const names = (text: string, name: string) => new RegExp(`(^|[^A-Za-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`).test(text)
/** The brief puts this PR or branch under test: "PR 77", "PR #77", "#77" and a link to pull/77 are one PR. */
const briefNames = (brief: string, ut: string) => {
  const n = /^(?:PR|pull request|pull|MR)?[\s/#!-]*(\d+)$/i.exec(ut.trim())?.[1]
  return names(brief, ut) || (n !== undefined && new RegExp(`(?:\\b(?:PR|pull request|MR)[\\s#!-]*|\\bpull/|#)${n}(?![0-9])`, 'i').test(brief))
}
const hostOf = (id: string) => {
  try {
    return new URL(id).host.toLowerCase()
  } catch {
    return id.trim().toLowerCase()
  }
}

/** What the two build records lack: the change build proven to be the PR or branch under test (the commit seen in it is that head or its merge ref), the main build tied to main-commit and not the change build, the same kind of target on both, and runtime content outside git said to be checked. */
export function buildGaps(b: Record<string, unknown>, live: boolean, brief?: string): string[] {
  const gaps: string[] = []
  const platform = str(b.platform)
  const mainCommit = str(b['main-commit'])
  const mb = b['main-build'] as Record<string, unknown> | string | undefined
  const main = typeof mb === 'object' && mb !== null ? mb : undefined
  if (!main || !str(main.id).trim() || !SHA.test(str(main.commit))) gaps.push(`the main build is not recorded as a build (baseline.main-build: id, commit, target: the host or package opened, the commit read from it, the kind of build), so nothing ties it to main-commit (${BASELINE_REF} §"The record")`)
  else if (SHA.test(mainCommit) && !sameCommit(str(main.commit), mainCommit)) gaps.push(`the main build's commit ${str(main.commit)} is not main-commit ${mainCommit}: the build opened is not the one proven to be on main`)
  if (!live) return gaps
  const cb = b['change-build'] as Record<string, unknown> | string | undefined
  const change = typeof cb === 'object' && cb !== null ? cb : undefined
  if (!change || !str(change.id).trim() || !SHA.test(str(change.commit))) {
    gaps.push(`the change build is not recorded as a build (baseline.change-build: id, commit, source, under-test, head, head-check, target), so nothing shows it is the PR or branch under test (${BASELINE_REF} §"The record")`)
  } else {
    const commit = str(change.commit)
    const ut = str(change['under-test']).trim()
    const head = str(change.head)
    const mergeRef = change['merge-ref'] === undefined ? '' : str(change['merge-ref'])
    gaps.push(...sourceGaps((change.source ?? {}) as Record<string, unknown>, platform, 'change', 'baseline.change-build.source', commit))
    if (!ut || !SHA.test(head) || !str(change['head-check']).trim()) gaps.push(`the change build does not say how the head of ${ut || 'the PR or branch under test'} was resolved (change-build.under-test as the brief names it, head, head-check: git ls-remote origin <branch>, or gh pr view <n> --json headRefOid)`)
    else if (change['merge-ref'] !== undefined && (!SHA.test(mergeRef) || !SHA.test(str(change.base)))) gaps.push(`a merge-ref build with no base (change-build.merge-ref and base: the commit CI built, the PR head merged onto the main commit base)`)
    else if (mergeRef) {
      // A merge ref is a merge of the PR head onto its base: its two parents say so.
      const parents = Array.isArray(change['merge-ref-parents']) ? (change['merge-ref-parents'] as unknown[]).map(str) : []
      const mv = (change['merge-ref-verified'] ?? {}) as Record<string, unknown>
      if (parents.length !== 2 || !parents.every(x => SHA.test(x))) gaps.push(`a merge-ref build with no merge-ref-parents (change-build.merge-ref-parents: [base, head], as git rev-list --parents -n1 ${mergeRef} prints them after the merge commit) (${BASELINE_REF} §"The main build")`)
      else if (!sameCommit(parents[0]!, str(change.base)) || !sameCommit(parents[1]!, head)) gaps.push(`merge-ref ${mergeRef} has the parents ${parents.join(' ')}, not base ${str(change.base)} and head ${head}: it is not a merge of the PR or branch under test`)
      if (!/rev-list\s+--parents|%P/.test(str(mv.command)) || typeof mv.exit !== 'number') gaps.push(`no recorded check of the merge ref's parents (change-build.merge-ref-verified: command git rev-list --parents -n1 ${mergeRef}, exit 0)`)
      else if (mv.exit !== 0 && !str(mv.reason).trim()) gaps.push(`the merge ref's parent check exited ${mv.exit} with no reason (change-build.merge-ref-verified.reason: unavailable after git fetch, and elsewhere: the CI metadata that names its parents)`)
    }
    // Always: the commit seen in the build is the head or the merge ref, never a third commit.
    if (SHA.test(head) && !sameCommit(commit, head) && !(SHA.test(mergeRef) && sameCommit(commit, mergeRef))) gaps.push(`the change build's commit ${commit} is neither the head ${head} of ${ut} nor its merge ref${mergeRef ? ` ${mergeRef}` : ''}: it is not a build of the PR or branch under test`)
    if (change['merged-as'] !== undefined && !SHA.test(str(change['merged-as']))) gaps.push('change-build.merged-as is not a commit (the commit a merged PR became on main: gh pr view <n> --json mergeCommit)')
    if (ut && brief !== undefined && !briefNames(brief, ut)) gaps.push(`the brief does not name ${ut}, the PR or branch the change build is recorded as`)
    if (main && SHA.test(str(main.commit))) {
      // work not committed yet stands on a commit that may be main's own: the difference is the files changed, not the commit
      const same = uncommittedWork(change) ? undefined : [commit, head, mergeRef].find(c => SHA.test(c) && sameCommit(c, str(main.commit)))
      if (same) gaps.push(`the main build is the change build: its commit ${str(main.commit)} is the change build's ${same}`)
      else if (WEB_LIKE.has(platform) && hostOf(str(main.id)) === hostOf(str(change.id))) gaps.push(`the main build is the change build: both are ${hostOf(str(main.id))}`)
      const mt = str(main.target).trim().toLowerCase()
      const ct = str(change.target).trim().toLowerCase()
      if ((!mt || !ct || mt !== ct) && !str(b['target-mismatch']).trim()) gaps.push(`a different kind of target cannot be ruled out: main build ${mt || '(no target)'}, change build ${ct || '(no target)'}; record the same kind on both (main-build.target, change-build.target: the deploy variant or build type), or say why the difference cannot matter to this defect (baseline.target-mismatch) (${BASELINE_REF} §"The record")`)
    }
  }
  if (b['outside-git'] !== undefined) {
    const entries = Array.isArray(b['outside-git']) ? (b['outside-git'] as Record<string, unknown>[]) : []
    if (entries.length === 0) gaps.push('baseline.outside-git is not a list of runtime dependencies (what, checked, same)')
    for (const e of entries) {
      const what = str(e?.what).trim() || '(unnamed)'
      const same = str(e?.same)
      if (!str(e?.checked).trim() || !['yes', 'no', 'unknown'].includes(same)) gaps.push(`an outside-git dependency, ${what}, that does not say how it was compared on both builds (outside-git: what, checked, same yes, no or unknown) (${BASELINE_REF} §"The main build")`)
      else if (same !== 'yes' && !str(e.reason).trim()) gaps.push(`an outside-git dependency, ${what}, that differs or could not be compared, with no reason it cannot change this defect (outside-git.reason)`)
    }
  }
  return gaps
}

/** What the proof that a main build is main lacks: its commit, from a named source (a CI artifact's hash matching the installed file), an is-ancestor check that exited 0 against origin/main, and its drift from the merge-base in either direction, with any overlap judged. */
export function mainProofGaps(b: Record<string, unknown>, origin: string): string[] {
  const gaps: string[] = []
  const num = (v: unknown) => (typeof v === 'number' ? v : Number.NaN)
  const commit = str(b['main-commit'])
  if (!SHA.test(commit)) gaps.push(`the main build names no commit it was made from (baseline.main-commit), so nothing shows the tool resolved "main" to main (${BASELINE_REF} §"The main build")`)
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}/.test(str(b['main-commit-date']))) gaps.push('the main build gives no date for its commit (baseline.main-commit-date)')
  gaps.push(...sourceGaps((b['main-commit-source'] ?? {}) as Record<string, unknown>, str(b.platform), 'main', 'baseline.main-commit-source', commit))
  const v = (b['main-verified'] ?? {}) as Record<string, unknown>
  if (typeof b['main-verified'] !== 'object' || !/--is-ancestor/.test(str(v.command)) || typeof v.exit !== 'number' || !SHA.test(str(v.against)))
    gaps.push(`the main build has no recorded check that its commit is on the main branch (baseline.main-verified: command with git merge-base --is-ancestor, exit, and the origin/main commit it ran against, after git fetch origin +refs/heads/main:refs/remotes/origin/main) (${BASELINE_REF} §"The main build")`)
  else if (v.exit === 1) gaps.push('the is-ancestor check exited 1: the main build\'s commit is not on main, so it is not a main build; install nothing and return not-checked with what the tool resolved to')
  else if (v.exit !== 0) gaps.push(`the is-ancestor check exited ${String(v.exit)}: an error of the check (128 is usually a ref the clone lacks; fetch +refs/heads/main:refs/remotes/origin/main), not a verdict; run it again or return not-checked with the error`)
  const d = (b.drift ?? {}) as Record<string, unknown>
  const ahead = num(d.ahead)
  const behind = num(d.behind)
  const days = num(d.days)
  const ov = (d.overlap ?? {}) as Record<string, unknown>
  const hunks = Array.isArray(ov.hunks) ? ov.hunks : undefined
  if (typeof b.drift !== 'object' || !SHA.test(str(d['merge-base'])) || !(ahead >= 0) || !(behind >= 0) || !(days >= 0) || !['same', 'ahead', 'behind'].includes(str(d.direction)) || hunks === undefined || !str(d.checked).trim()) {
    gaps.push(`the main build has no drift from the merge-base recorded (baseline.drift: merge-base, direction, ahead, behind, days, overlap.hunks, checked); a build at an unknown distance is never used (${BASELINE_REF} §"The main build")`)
    return gaps
  }
  const direction = ahead === 0 && behind === 0 ? 'same' : ahead > 0 && behind === 0 ? 'ahead' : behind > 0 && ahead === 0 ? 'behind' : 'diverged'
  if (direction === 'diverged') gaps.push(`a main build ${ahead} ahead of and ${behind} behind the merge-base is not on main's line: a commit on main is either an ancestor of the merge-base or descends from it`)
  else if (direction !== str(d.direction)) gaps.push(`drift.direction says ${str(d.direction)}, and ahead ${ahead}, behind ${behind} say ${direction}`)
  if (direction === 'same' && SHA.test(commit) && !sameCommit(commit, str(d['merge-base']))) gaps.push(`drift counts 0 commits either way, yet the main commit ${commit} is not the merge-base ${str(d['merge-base'])}: recount (git rev-list --count both ways) or explain`)
  const bad = hunks.filter(h => !h || typeof h !== 'object' || !str((h as Record<string, unknown>).file).trim() || !str((h as Record<string, unknown>).summary).trim())
  if (bad.length > 0) gaps.push('an overlap hunk with no file or no summary (drift.overlap.hunks: file and a one-line summary each)')
  if (hunks.length > 0 && (typeof ov.related !== 'boolean' || !str(ov.reason).trim())) gaps.push(`${hunks.length} hunk(s) between the build and the merge-base touch the root-cause files, with no judgement whether they change the defect's code path (drift.overlap.related and reason) (${BASELINE_REF} §"The main build")`)
  if (direction === 'same') {
    // The merge-base build is in use: the check of main's tip before any build is deployed or installed (step 1) is part of the record.
    const t = (b['tip-overlap'] ?? {}) as Record<string, unknown>
    const files = Array.isArray(t.files) ? t.files.filter((f): f is string => typeof f === 'string' && f.trim() !== '') : []
    const th = Array.isArray(t.hunks) ? t.hunks : undefined
    if (typeof b['tip-overlap'] !== 'object' || !SHA.test(str(t.against)) || th === undefined)
      gaps.push(`a merge-base build with no record of the check against main's tip made before deploying or installing (baseline.tip-overlap: against, files, resolved-by, hunks, and related with its reason when there are hunks) (${BASELINE_REF} §"Which build, in order")`)
    else {
      if (files.length === 0) gaps.push('tip-overlap names no root-cause file paths (tip-overlap.files: resolve the classes and resources the root cause names to paths)')
      if (!str(t['resolved-by']).trim()) gaps.push('tip-overlap does not say how the class and resource names were resolved to paths (tip-overlap.resolved-by: e.g. git grep -l <name>)')
      if (th.length > 0 && (typeof t.related !== 'boolean' || !str(t.reason).trim())) gaps.push(`tip-overlap hunks with no judgement whether they change the defect's code path (tip-overlap.related and reason)`)
    }
  }
  if (!Number.isInteger(days)) gaps.push(`drift.days ${days} is not a whole number: round the time between the two commit dates up (3.01 is 4)`)
  const far = days > MAX_DRIFT_DAYS
  const where = direction === 'ahead' ? `${ahead} commits ahead of` : `${behind} commits behind`
  if (origin !== 'undetermined' && (far || ov.related === true))
    gaps.push(`a main build ${days} days and ${where} the merge-base${ov.related === true ? ', with commits that change the defect\'s code path,' : ''} cannot classify it: install a build of the merge-base instead, or the origin is undetermined (${BASELINE_REF} §"Which build, in order")`)
  else if (origin === 'undetermined' && (far || ov.related === true) && direction !== 'same') {
    const mb = (b['merge-base-build'] ?? {}) as Record<string, unknown>
    if (typeof b['merge-base-build'] !== 'object' || typeof mb.available !== 'boolean' || !str(mb.reason).trim())
      gaps.push(`undetermined on a main build ${where} the merge-base, with no word on a build of the merge-base itself (baseline.merge-base-build: available, reason); the next step is that build, not stopping (${BASELINE_REF} §"Which build, in order")`)
    else if (mb.available === true) gaps.push(`a build of the merge-base is available: install it and classify on it rather than stopping at undetermined on a build ${where} the merge-base (${BASELINE_REF} §"Which build, in order")`)
  }
  return gaps
}

/** What a recorded bug's merge ref lacks before sign-off and filing: the adapter's own git check of its parents (mergeRefCheck, exit 0), or, where the clone could not reach it, CI metadata that names both parents (change-build.merge-ref-verified.elsewhere). */
export function mergeRefGaps(record: Record<string, unknown>): string[] {
  const b = (record.baseline ?? {}) as Record<string, unknown>
  const cb = (typeof b['change-build'] === 'object' && b['change-build'] !== null ? b['change-build'] : {}) as Record<string, unknown>
  const mergeRef = str(cb['merge-ref'])
  if (b.method === 'source' || !SHA.test(mergeRef)) return []
  const check = (record.mergeRefCheck ?? {}) as Record<string, unknown>
  if (check.exit === 0) return []
  if (str(check.missing).trim()) return [`merge ref ${mergeRef} does not exist on the server (${str(check.missing)}); no citation stands in for it`]
  const elsewhere = str(((cb['merge-ref-verified'] ?? {}) as Record<string, unknown>).elsewhere)
  const named = (c: string) => namesCommit(elsewhere, c)
  // The citation vouches for this merge ref only when it names the merge ref itself as well as both parents.
  if (SHA.test(str(cb.base)) && SHA.test(str(cb.head)) && named(mergeRef) && named(str(cb.base)) && named(str(cb.head))) return []
  return [`merge ref ${mergeRef} could not be checked here (git exit ${typeof check.exit === 'number' ? check.exit : 'none'}) after fetching it${str(check.repository) ? ` (${str(check.repository)})` : ''}, and nothing else names its parents: ${str(check.repository) ? 'cite' : 'fetch it into the project\'s clone and confirm again, or cite'} the CI metadata that names the merge ref ${mergeRef} and its parents, base ${str(cb.base)} and head ${str(cb.head)} (change-build.merge-ref-verified.elsewhere) (${BASELINE_REF} §"The main build")`]
}

const CLIENT_PLATFORMS = new Set(['web', 'android', 'ios'])
/** Where a defect can be found: a client, or the API itself, which a product with no client has alone. */
const OWN_PLATFORMS = new Set([...CLIENT_PLATFORMS, 'api'])
/** The reasons a platform of the product may go unchecked: what the brief forbids, or what cannot be had. */
export const CROSS_PLATFORM_SKIP = new Set(['budget', 'safety', 'build-unavailable', 'environment-unavailable', 'device-unavailable'])

/** What a bug verdict's record of the product's other client platforms lacks: the platform list and where it came from, and for each other platform a check (its main build and proof, counts, the signature on the claim, evidence), not-applicable with how that was checked, or not-checked for a listed reason. */
export async function crossPlatformGaps(block: Record<string, unknown>, exists: (path: string) => Promise<boolean> = async () => true): Promise<string[]> {
  if (String(block.verdict) !== 'bug') return []
  const cp = block['cross-platform'] as Record<string, unknown> | undefined
  if (!cp || typeof cp !== 'object') return [`no cross-platform record: say which client platforms the product has (web, android, ios) and, for each one other than the defect's, whether the defect reproduces on its main build (cross-platform: platforms, own, source, checks) (${BASELINE_REF} §"Other platforms: where else it happens")`]
  const gaps: string[] = []
  const platforms = Array.isArray(cp.platforms) ? cp.platforms.map(String) : []
  const own = str(cp.own)
  if (platforms.length === 0 || platforms.some(p => !OWN_PLATFORMS.has(p)) || (platforms.includes('api') && own !== 'api')) gaps.push('cross-platform names no client platforms of the product (platforms: web, android, ios; api with own: api for a defect found on the API itself)')
  else if (!platforms.includes(own)) gaps.push(`cross-platform: own platform ${own} is not in platforms (${platforms.join(', ')})`)
  const basePlatform = str(((block.baseline ?? {}) as Record<string, unknown>).platform)
  if (OWN_PLATFORMS.has(basePlatform) && own && own !== basePlatform && !(basePlatform === 'api' && CLIENT_PLATFORMS.has(own))) gaps.push(`cross-platform: own platform ${own} is not the baseline's platform ${basePlatform}, where the defect was reproduced`)
  if (!str(cp.source).trim()) gaps.push('cross-platform does not say how the platforms were learned (source: the app context, the capabilities files, the brief)')
  const checks = Array.isArray(cp.checks) ? (cp.checks as Record<string, unknown>[]) : []
  const seen = new Map<string, number>()
  for (const c of checks) seen.set(str(c?.platform), (seen.get(str(c?.platform)) ?? 0) + 1)
  if (seen.has(own)) gaps.push(`cross-platform: own platform ${own} is checked as another platform`)
  for (const [p, n] of seen) if (n > 1) gaps.push(`cross-platform: ${p} has more than one entry`)
  for (const p of platforms) if (p !== own && !seen.has(p)) gaps.push(`cross-platform: ${p} has no cross-platform entry (checked, not-applicable with how it was checked, or not-checked for a listed reason)`)
  for (const c of checks) {
    if (!c || typeof c !== 'object') continue
    const p = str(c.platform)
    const status = str(c.status)
    if (status === 'checked') {
      const build = (c.build ?? {}) as Record<string, unknown>
      const src = (build.source ?? {}) as Record<string, unknown>
      if (!str(build.id).trim() || !PROOF_KINDS.includes(str(src.kind)) || !str(src.ref).trim()) gaps.push(`${p}: the build does not say where its commit or version was read (build: id, source: kind, ref, as main-commit-source)`)
      else {
        // That platform's main build carries the main build's proof: its commit, read from a named source, and on main.
        const bc = str(build.commit)
        if (!SHA.test(bc)) gaps.push(`${p}: the build names no commit (build.commit, read from the build as main-commit is)`)
        else gaps.push(...sourceGaps(src, p, `${p} main`, `cross-platform ${p} build.source`, bc).map(g => `${p}: ${g}`))
        const v = (build.verified ?? {}) as Record<string, unknown>
        if (!/--is-ancestor/.test(str(v.command)) || v.exit !== 0 || !SHA.test(str(v.against))) gaps.push(`${p}: no recorded check that the build's commit is on main (build.verified: command with git merge-base --is-ancestor, exit 0, against)`)
      }
      const a = typeof c.attempts === 'number' ? c.attempts : 0
      const o = typeof c.observed === 'number' ? c.observed : Number.NaN
      if (!(a >= 1)) gaps.push(`${p}: no attempts`)
      else if (!(o >= 0) || o > a) gaps.push(`${p}: observed ${String(c.observed)} of ${a} attempts`)
      const sig = str(c['signature-match'])
      if (!['full', 'partial', 'none'].includes(sig)) gaps.push(`${p}: no signature-match (full, partial or none, on the claim and its oracle)`)
      else if (sig === 'none' && o > 0) gaps.push(`${p}: signature-match none, yet observed ${o}: what failed there is not this defect`)
      const ev = Array.isArray(c.evidence) ? c.evidence.filter((x): x is string => typeof x === 'string') : []
      if (ev.length === 0) gaps.push(`${p}: no evidence from that platform's build`)
      for (const f of ev) if (!(await exists(f))) gaps.push(`${p}: the evidence ${f} does not exist`)
    } else if (status === 'not-applicable') {
      if (!str(c.reason).trim() || !str(c['checked-how']).trim()) gaps.push(`${p}: not-applicable without how it was checked (reason and checked-how: the feature is absent there, and where that was seen)`)
    } else if (status === 'not-checked') {
      const kind = str(c['reason-kind'])
      if (!CROSS_PLATFORM_SKIP.has(kind)) gaps.push(`${p}: not-checked for "${kind}", which is not a listed reason (${[...CROSS_PLATFORM_SKIP].join(', ')})`)
      else if (!str(c.reason).trim()) gaps.push(`${p}: not-checked with no reason`)
    } else gaps.push(`${p}: status "${status}" is not checked, not-applicable or not-checked`)
  }
  return gaps
}

/** Attempts on main a clean baseline needs: as many as on the change build, or, for a defect seen only some of the time, enough to expect it three times at that rate. */
export function baselineAttemptsNeeded(attempts: number, observed: number): number {
  if (!(attempts > 0) || !(observed > 0)) return 0
  return observed >= attempts ? attempts : Math.ceil((3 * attempts) / observed)
}

/** What a bug or real-in-source verdict's baseline on the main build lacks: none, an origin its result cannot give, no reason where one is due, too few attempts on main, a main build not proven to be main or too far from the merge-base, a failure not identified as this defect, a device swap with no grant or left on the main build. */
export async function baselineGaps(
  block: Record<string, unknown>,
  exists: (path: string) => Promise<boolean> = async () => true,
  brief?: string,
  parentsOf?: (sha: string) => Promise<string[] | undefined | null>,
  contains?: (commit: string, build: string) => Promise<boolean | undefined>,
): Promise<string[]> {
  const verdict = String(block.verdict)
  if (verdict !== 'bug' && verdict !== 'real-in-source') return []
  const gaps: string[] = []
  const rep = (block.reproduction ?? {}) as Record<string, unknown>
  if (verdict === 'bug' && !str(rep['identified-by']).trim()) gaps.push(`a bug whose reproduction does not say how each failure was confirmed to be this defect and not another (reproduction.identified-by: the assertion and message, the screen text, the response) (${BASELINE_REF} §"Is it this defect?")`)
  const b = block.baseline as Record<string, unknown> | undefined
  if (!b || typeof b !== 'object') return [...gaps, `a ${verdict} verdict with no baseline on the main build (baseline.result, baseline.origin: introduced, worsened, goal-not-met, pre-existing, undetermined with its reason, or not-applicable when no change is under test) (${BASELINE_REF})`]
  const result = str(b.result)
  const origin = str(b.origin)
  const reason = str(b.reason).trim()
  const live = b.method !== 'source'
  // Named at all: a main-build object with no id still names one, and is refused for its shape rather than skipped.
  const mainBuild = b['main-build'] !== undefined && b['main-build'] !== null && b['main-build'] !== ''
  const num = (v: unknown) => (typeof v === 'number' ? v : Number.NaN)
  const seen = ['worsened', 'goal-not-met', 'pre-existing'].includes(origin)
  if (!BASELINE_RESULTS.has(result)) gaps.push(`baseline.result "${result}" is not one of ${[...BASELINE_RESULTS].join(', ')}`)
  if (!Object.hasOwn(ORIGIN_RESULTS, origin)) gaps.push(`baseline.origin "${origin}" is not one of ${Object.keys(ORIGIN_RESULTS).join(', ')}`)
  else if (BASELINE_RESULTS.has(result) && !ORIGIN_RESULTS[origin]!.includes(result)) gaps.push(`baseline.origin ${origin} cannot rest on result ${result} (it needs ${ORIGIN_RESULTS[origin]!.join(' or ')})`)
  if ((origin === 'undetermined' || origin === 'not-applicable') && !reason) gaps.push(`baseline.origin ${origin} with no reason (say "baseline not checked: <why>", or which change is not under test)`)
  if (origin === 'goal-not-met' && !str(b.goal).trim()) gaps.push('baseline.origin goal-not-met with no goal (quote the criterion or ticket text that says what the change was to do)')
  const criterion = str(b.criterion).trim()
  if (seen && !criterion) gaps.push(`baseline.origin ${origin} names no criterion it maps to (baseline.criterion: the criterion or ticket goal, or none)`)
  if (origin === 'goal-not-met' && criterion.toLowerCase() === 'none') gaps.push('baseline.origin goal-not-met with criterion none: a goal not met maps to the criterion or ticket goal it misses')
  const reading = str(b['criterion-reading'])
  if (criterion && criterion.toLowerCase() !== 'none' && !['change-goal', 'still-works'].includes(reading)) gaps.push(`a criterion with no reading (baseline.criterion-reading: change-goal, what this change is to do; still-works, behaviour it must keep) (${BASELINE_REF} §"The record")`)
  if (origin === 'pre-existing' && reading === 'change-goal') gaps.push(`baseline.origin pre-existing against a change-goal criterion (${criterion}): a goal the change set out to meet that fails on both builds is goal-not-met (${BASELINE_REF} §"The record")`)
  if (origin === 'pre-existing' && criterion && criterion.toLowerCase() !== 'none' && !str(b['not-the-goal']).trim())
    gaps.push(`baseline.origin pre-existing for a defect that maps to ${criterion}: when the change set out to do this, it is goal-not-met; otherwise say why that criterion is not this change's to meet (baseline.not-the-goal) (${BASELINE_REF} §"The record")`)
  if ((origin === 'introduced' || seen) && !mainBuild) gaps.push(`baseline.origin ${origin} names no main build (baseline.main-build: id, commit, target)`)
  if (origin !== 'not-applicable' && !['web', 'android', 'ios', 'api'].includes(str(b.platform))) gaps.push(`a baseline that names no platform (baseline.platform: web, android, ios or api), so nobody can tell whether a device was swapped (${BASELINE_REF} §"The record")`)

  // The main build is main: its own commit read from a named source, the check that it is on main, and its drift either way.
  if (live && mainBuild) gaps.push(...mainProofGaps(b, origin))
  // Which builds they are: the change build is the PR under test, the main build is main-commit and not the change build.
  if (mainBuild) gaps.push(...buildGaps(b, live, brief))
  // Where the repository holds the merge ref, git says what it merged; the record does not get the last word.
  const cbRec = (typeof b['change-build'] === 'object' && b['change-build'] !== null ? b['change-build'] : {}) as Record<string, unknown>
  const mergeRef = str(cbRec['merge-ref'])
  if (live && mainBuild && parentsOf && SHA.test(mergeRef)) {
    const actual = await parentsOf(mergeRef)
    if (actual === null) gaps.push(`merge ref ${mergeRef} does not exist on the server (it answered that it has no such commit): the change build cannot be a merge of the PR or branch under test (${BASELINE_REF} §"The main build")`)
    else if (actual && (actual.length !== 2 || !sameCommit(actual[0]!, str(cbRec.base)) || !sameCommit(actual[1]!, str(cbRec.head))))
      gaps.push(`git here gives ${mergeRef} the parents ${actual.join(' ') || '(none)'}, not base ${str(cbRec.base)} and head ${str(cbRec.head)}: the merge ref is not a merge of the PR or branch under test`)
  }

  // The product without the change: a build of main made after the change was merged has the change in it, and shows what it introduced.
  const mainBuilt = str(b['main-commit']) || str((b['main-build'] as Record<string, unknown> | undefined)?.commit)
  if (mainBuild && contains && !uncommittedWork(cbRec) && SHA.test(mainBuilt)) for (const c of [str(cbRec.head), str(cbRec['merged-as'])]) {
    if (!SHA.test(c) || (await contains(c, mainBuilt)) !== true) continue
    gaps.push(`the main build ${mainBuilt} already contains the change (git merge-base --is-ancestor ${c} ${mainBuilt} exits 0), so it cannot show what the product does without it: use a build of the merge-base, or return result: not-checked, origin: undetermined with that reason and no main build (${BASELINE_REF} §"The main build")`)
    break
  }

  // Counts: a clean main needs enough attempts to have seen it; a main that shows it needs as many attempts as the change build, at a comparable rate.
  const ra = num(rep.attempts)
  const ro = num(rep.observed)
  const ba = num(b.attempts)
  const bo = num(b.observed)
  if (seen && !(bo >= 1)) gaps.push(`baseline.origin ${origin} with no observation on main (baseline.observed < 1)`)
  if (origin === 'introduced' && result === 'not-reproduced' && live) {
    const need = baselineAttemptsNeeded(ra, ro)
    if (!(ba >= need)) gaps.push(`baseline.origin introduced on ${Number.isNaN(ba) ? 'no' : ba} clean attempt(s) on main; seen ${ro}/${ra} on the change build, it needs at least ${need}, else the origin is undetermined (${BASELINE_REF} §"Attempts on main")`)
  }
  if (seen && live && verdict === 'bug') {
    if (!(ba >= ra)) gaps.push(`baseline.origin ${origin} on ${Number.isNaN(ba) ? 'no' : ba} attempt(s) on main against ${ra} on the change build; main needs at least as many for the rates to compare (${BASELINE_REF} §"Attempts on main")`)
    else if (origin === 'pre-existing' && ra > 0 && ba > 0 && bo / ba < ro / ra / 2) gaps.push(`baseline.origin pre-existing at ${bo}/${ba} on main against ${ro}/${ra} on the change build: under half the rate, so the change made it more frequent (worsened), or the counts cannot tell (undetermined) (${BASELINE_REF} §"Attempts on main")`)
  }
  const sig = str(b['signature-match'])
  if (live && result === 'reproduced') {
    if (!['full', 'partial', 'none'].includes(sig)) gaps.push(`a reproduction on main with no signature match (baseline.signature-match: full, partial or none, matched on the claim and its oracle, not the title) (${BASELINE_REF} §"Is it this defect?")`)
    else if (sig === 'none') gaps.push('signature-match none: what failed on main is not this defect, so the result is not reproduced')
    else if (sig === 'partial' && origin !== 'undetermined' && b['claim-reproduced'] !== true) gaps.push(`a partial signature match on main classified ${origin}: undetermined, unless the claim itself reproduces against its oracle (claim-reproduced: true) (${BASELINE_REF} §"Is it this defect?")`)
    if ((sig === 'partial' || sig === 'none') && !str(b['signature-diff']).trim()) gaps.push(`signature-match ${sig} without the part that differs (baseline.signature-diff)`)
  }
  if (live && result === 'reproduced' && !str(b['identified-by']).trim()) gaps.push(`a reproduction on main that does not say how the failure was confirmed to be this defect (baseline.identified-by) (${BASELINE_REF} §"Is it this defect?")`)

  const evidence = Array.isArray(b.evidence) ? b.evidence.filter((x): x is string => typeof x === 'string') : []
  if ((origin === 'pre-existing' || origin === 'worsened' || origin === 'goal-not-met') && live && evidence.length === 0) gaps.push(`baseline.origin ${origin} with no capture from the main build (baseline.evidence)`)

  // A device swap: granted, and undone.
  const onDevice = b.platform === 'android' || b.platform === 'ios'
  if (onDevice && live && mainBuild) {
    const g = (b['install-grant'] ?? {}) as Record<string, unknown>
    if (typeof b['install-grant'] !== 'object' || !str(g.brief).trim() || str(g.line).trim().length < 10 || !str(g['granted-by']).trim())
      gaps.push(`a ${str(b.platform)} baseline that swapped builds names no grant for the install (baseline.install-grant: brief, the line that grants it quoted, granted-by) (${BASELINE_REF} §"The main build")`)
    else if (!(await exists(str(g.brief)))) gaps.push(`the install grant cites the brief ${str(g.brief)}, which does not exist`)
  }
  if (onDevice && live && (mainBuild || ['reproduced', 'not-reproduced', 'not-reachable'].includes(result)) && b.restored !== true)
    gaps.push(`a ${str(b.platform)} baseline that does not confirm the change build was reinstalled and verified afterwards (baseline.restored: true); reinstall the PR build before handing back (${BASELINE_REF} §"The main build")`)
  for (const f of evidence) if (!(await exists(f))) gaps.push(`the baseline evidence ${f} does not exist`)
  return gaps
}

/** The files a record names outside its evidence list, that do not exist: a ruled-out cause's capture, the report of an earlier attempt. A sentence or a URL where a capture belongs is told what to write. */
async function namedFileGaps(block: Record<string, unknown>, isFile: (p: string) => Promise<boolean>): Promise<string[]> {
  const causes = (block['other-causes'] ?? {}) as Record<string, { 'shown-by'?: unknown } | undefined>
  const earlier = (block.reproduction as { earlier?: { report?: unknown }[] } | undefined)?.earlier
  const named = [...CAUSES.map(k => [`other-causes.${k}.shown-by`, str(causes[k]?.['shown-by'])]), ...(Array.isArray(earlier) ? earlier.map(e => ['reproduction.earlier.report', str(e?.report) || '(none)']) : [])]
  const out: string[] = []
  for (const [at, f] of named) if (f && !(await isFile(f)))
    out.push(at.endsWith('.shown-by') && /\s|:\/\//.test(f)
      ? `${at} is not the path of a file: "${f}". Save what it says to a file in your evidence folder and write only that path here (shown-by: .achilles/runs/<run>/…/<name>.txt); the sentence belongs in how`
      : `${at}: ${f} does not exist, or is not a file`)
  return out
}

// Two reproducers of one defect may end their turns at the same moment. A session's experts share this module, so reading
// what is on record, settling and writing run one after the other per defect; the checks before them stay parallel.
const settling = new Map<string, Promise<unknown>>()
async function inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
  const mine = (settling.get(id) ?? Promise.resolve()).then(work)
  const done = mine.catch(() => undefined)
  settling.set(id, done)
  try {
    return await mine
  } finally {
    if (settling.get(id) === done) settling.delete(id)
  }
}

/** Called at a reproducer's turn end (hooks.ts): records each verdict it reported as the defect's confirmation. */
export async function recordConfirmation($: EngineInterface, w: Who, e: TurnCompleteInput) {
  if (w.role !== 'reproducer' || !w.expert) return
  const cwd = await $.session.cwd()
  const onDisk = w.expert.report ? await readText($, under(cwd, w.expert.report)) : undefined
  // a report that was there when the dispatch started, and still reads the same, is another reproducer's
  const report = onDisk !== undefined && hashText(onDisk) === w.expert.oldReport ? undefined : onDisk
  const blocks = confirmationBlocks(`${e.answer}\n${report ?? ''}`)
  const top = await checkoutRoot($, cwd)
  const refused: string[] = []
  const incomplete: string[] = []
  const unverified: string[] = []
  const told: string[] = []
  const kept: string[] = []
  const lacksMore: [string, string[]][] = []
  const at = new Date(await $.clock.now()).toISOString()
  const label = slugOf(w.expert.report ?? w.expert.brief) ?? w.expert.agentId
  const here = (p: string) => $.fs.stat(p.startsWith('/') ? p : `${cwd}/${p}`).then(Boolean, () => false)
  const isFile = (p: string) => $.fs.stat(p.startsWith('/') ? p : `${cwd}/${p}`).then(st => Boolean(st) && st.kind !== 'dir', () => false)
  const optedOut = await videoOptedOut($, { agentId: w.expert.agentId, run: w.run, brief: w.expert.brief ? under(cwd, w.expert.brief) : undefined })
  // The PR or branch the change build claims to be is the one the brief put under test.
  const brief = w.expert.brief ? await readText($, under(cwd, w.expert.brief)) : undefined
  // The merge ref's parents, from the project's own clone: fetched when missing (the commit itself, then the PR's merge ref), undefined when it stays out of reach.
  // A shallow clone fetches the merge ref with its parents only (--depth=2); a full one fetches it whole, which on a large repository takes tens of seconds.
  // A server that answers "not our ref" or "no such commit" has no such commit: null, a refusal, not an unreachable ref.
  // Only the change's own repository can say so. A suite often lives apart from the application, and there every commit of
  // the application is unknown: the bug is recorded, and sign-off waits for the CI metadata that names the merge.
  const known = async (sha: string) => {
    const r = await run($, ['git', 'cat-file', '-e', `${sha}^{commit}`], { timeoutMs: 3000 })
    return r.ok && r.exitCode === 0
  }
  const changeRepository = async (pr: string, change: Record<string, unknown>): Promise<boolean> => {
    const own = [str(change.head), str(change.base)].filter(c => SHA.test(c))
    for (const c of own) if (await known(c)) return true
    const refs = await run($, ['git', 'ls-remote', 'origin', ...(pr ? [`refs/pull/${pr}/head`] : ['refs/heads/*'])], { timeoutMs: 30000, env: { GIT_TERMINAL_PROMPT: '0' } })
    return refs.ok && refs.exitCode === 0 && refs.stdout.split('\n').some(l => own.some(c => sameCommit(l.split(/\s/)[0] ?? '', c)))
  }
  const contains = async (commit: string, build: string) => {
    if (!(await known(commit)) || !(await known(build))) return undefined
    const r = await run($, ['git', 'merge-base', '--is-ancestor', commit, build], { timeoutMs: 10000 })
    return r.ok && r.exitCode <= 1 ? r.exitCode === 0 : undefined
  }
  const checks = new Map<string, Record<string, unknown>>()
  const parentsOf = (pr: string, change: Record<string, unknown>) => async (sha: string): Promise<string[] | undefined | null> => {
    const command = ['git', 'rev-list', '--parents', '-n1', sha]
    let r = await run($, command, { timeoutMs: 3000 })
    const fetched: string[] = []
    let missing = ''
    let foreign = false
    if (!(r.ok && r.exitCode === 0)) {
      const shallow = await run($, ['git', 'rev-parse', '--is-shallow-repository'], { timeoutMs: 3000 })
      const depth = shallow.ok && shallow.exitCode === 0 && shallow.stdout.trim() === 'true' ? ['--depth=2'] : []
      for (const ref of [sha, ...(pr ? [`refs/pull/${pr}/merge`] : [])]) {
        const argv = ['git', 'fetch', ...depth, 'origin', ref]
        const t0 = await $.clock.now()
        const f = await run($, argv, { timeoutMs: 120000, env: { GIT_TERMINAL_PROMPT: '0' } })
        fetched.push(`${argv.join(' ')} (exit ${f.ok ? f.exitCode : 'error'}, ${(await $.clock.now()) - t0} ms)`)
        if (ref === sha && f.ok && f.exitCode !== 0 && /not our ref|no such commit/i.test(f.stderr)) {
          if (await changeRepository(pr, change)) missing = firstLine(f.stderr.split('\n').find(l => /not our ref|no such commit/i.test(l)) ?? '')
          // another repository: its own PR of that number is not this one
          else foreign = true
          if (foreign) break
        }
        r = await run($, command, { timeoutMs: 3000 })
        // The commit is here: the PR's merge ref need not be fetched as well.
        if (r.ok && r.exitCode === 0) break
      }
    }
    const ok = r.ok && r.exitCode === 0
    const parents = ok ? r.stdout.trim().split(/\s+/).slice(1) : undefined
    checks.set(sha, { command: command.join(' '), exit: r.ok ? r.exitCode : -1, ...(parents ? { parents } : {}), ...(fetched.length ? { fetched } : {}), ...(!ok && missing ? { missing } : {}), ...(!ok && foreign ? { repository: 'the project\'s clone is not shown to be the application\'s repository' } : {}) })
    return parents ?? (missing ? null : undefined)
  }
  // What is on record for a defect: every earlier dispatch, and a bug this session's adapter vouches for or an earlier session wrote.
  const onRecord = async (id: string, path: string) => {
    const c = await confirmationOf($, top, id)
    const vouched = !('missing' in c)
    const known = (await readReceiptHashes($))[path] !== undefined
    // a record changed since the adapter wrote it is nobody's word; one from an earlier session counts, and is not vouched for
    const held = vouched ? c.record : known ? undefined : await readJson<Record<string, unknown>>($, path)
    const { dispatches } = await attemptsOf($, top, id)
    const by = str((held?.recordedBy as { agentId?: unknown } | undefined)?.agentId) || 'an earlier record'
    const history = held && !dispatches.some(d => d.by === by) ? [{ by, report: str(held.report), at: str(held.recordedAt), outcome: str(held.verdict), rows: rowsOf(held, slugOf(str(held.report)) ?? by) }, ...dispatches] : dispatches
    return { history, held, vouched, heldBug: held?.verdict === 'bug' }
  }
  const writeAttempts = async (a: Attempts) => {
    const text = `${JSON.stringify({ ...a, refusals: a.refusals?.length ? a.refusals : undefined }, null, 2)}\n`
    await $.fs.write(attemptsPath(top, a['defect-id']), text)
    await writeReceiptHash($, attemptsPath(top, a['defect-id']), hashText(text))
  }
  const addAttempts = async (id: string, ticket: string, block: Record<string, unknown>, outcome: string, history: Attempts['dispatches'], needs?: string[]): Promise<string> => {
    const rows = rowsOf(block, label)
    // the same reproducer completing its report replaces it; what it saw before stays when it now says it saw nothing
    const dispatches = [...history.filter(d => d.by !== w.expert!.agentId || (!rows.some(isSighting) && d.rows.some(isSighting))), { by: w.expert!.agentId, ...(w.expert!.report ? { report: w.expert!.report } : {}), at, outcome, ...(needs ? { needs } : {}), record: hashText(JSON.stringify(block)), rows }]
    await writeAttempts({ ticket, 'defect-id': id, refusals: (await attemptsOf($, top, id)).refusals, dispatches })
    return countLine(addUp(dispatches))
  }
  // One fresh dispatch per defect: who returned a record that lacked something, kept beside the attempts so a restart does not start the count again.
  const ways: string[] = []
  const lacking = async (id: string, lacks: string[]) => inTurn(`${top}/${id}`, async () => {
    const { dispatches, refusals, broken } = await attemptsOf($, top, id)
    const now = [...refusals.filter(r => r.by !== w.expert!.agentId), { by: w.expert!.agentId, at, lacks: lacks.map(l => l.slice(0, 400)) }]
    // a file that is not as the adapter wrote it holds the ticket; a record with nothing seen does not write it clean
    if (!broken) await writeAttempts({ ticket: id.replace(/-D[0-9]+$/, ''), 'defect-id': id, refusals: now, dispatches })
    ways.push(mayDispatch(now, dispatches) ? `${id}: ${freshBrief(w.expert!.report)}.` : `${id}: ${now.length > 1 ? `${now.length} records lacked something` : 'what is missing cannot come from another dispatch'}: ${STOP}.`)
  })
  const complete = async (id: string) => {
    const { dispatches, refusals } = await attemptsOf($, top, id)
    if (refusals.length > 0) await writeAttempts({ ticket: id.replace(/-D[0-9]+$/, ''), 'defect-id': id, dispatches })
  }
  // A dispatch that changes no verdict: its attempts are added, a recorded bug stays, and without one the defect is unconfirmed.
  const settleOpen = async (id: string, ticket: string, block: Record<string, unknown>): Promise<string> => {
    const path = `${top}/${CONFIRMATIONS}/${ticket}/${id}.json`
    const { history, held, vouched, heldBug } = await onRecord(id, path)
    const s = settle(block, w.expert!.agentId, history, heldBug)
    if (s.outcome !== 'keep-bug') {
      const line = await addAttempts(id, ticket, block, 'unconfirmed', history, s.needs)
      const stands = vouched && held && held.verdict !== 'bug' ? ` The recorded verdict stays \`${str(held.verdict)}\`.` : ''
      return `${id} is unconfirmed: it needs ${(s.needs ?? []).join('; ')}${line ? ` (seen ${line})` : ''}.${stands} List it in the report as "unconfirmed, needs …", file nothing, write no sentinel, ask nobody, and go on with the run; the run ends in DONE_WITH_CONCERNS, and the ticket is not moved to done.`
    }
    const line = await addAttempts(id, ticket, block, isBlocked(block) ? 'blocked' : str(block.verdict), history)
    const asks = !isBlocked(block) && str(block.verdict) === 'spec-ambiguity' ? str(block.question).trim() : ''
    if (vouched) {
      const text = `${JSON.stringify({ ...held, 'attempts-total': line, ...(asks ? { 'open-question': asks } : {}) }, null, 2)}\n`
      await $.fs.write(path, text)
      await writeReceiptHash($, path, hashText(text))
    }
    return `${id} stays \`bug\`${isBlocked(block) ? '' : `, not \`${str(block.verdict)}\``}: ${s.why}.${asks ? ` Put its question in the report beside the bug: "${asks.slice(0, 300)}"` : ''} Attempts so far: ${line}.${vouched ? '' : ' The bug was recorded in an earlier session: filing it needs a reproduction in this one.'}`
  }
  let gaps: string[] = []
  for (const block of blocks) {
    const id = String(block['defect-id'])
    const ticket = String(block.ticket ?? '')
    const verdict = String(block.verdict)
    const before = refused.length
    // its report is read again with every answer: a record it gave before is no news once another dispatch has reported since
    const { dispatches: reported } = await attemptsOf($, top, id)
    if (reported.at(-1)?.by !== w.expert.agentId && reported.findLast(d => d.by === w.expert!.agentId)?.record === hashText(JSON.stringify(block))) continue
    const judged = judgeRecord(block)
    const seen = Number((block.reproduction as { observed?: unknown })?.observed) >= 1
    // no verdict: blocked, or a bug with a cause nobody could test
    const open = isBlocked(block) || (verdict === 'bug' && seen && judged.open.length > 0)
    const validId = /^[A-Za-z0-9][A-Za-z0-9_.-]*-D[0-9]+$/.test(id) && id.replace(/-D[0-9]+$/, '') === ticket
    if (!validId) refused.push(`"${id}": the defect id must be <ticket>-D<n> for its ticket ("${ticket}")`)
    else if (open) told.push(await inTurn(`${top}/${id}`, () => settleOpen(id, ticket, block)))
    else if (!VERDICTS.has(verdict)) refused.push(`${id}: "${verdict}" is not a verdict (bug, real-in-source, spec-ambiguity, not-a-bug)`)
    else if (verdict === 'bug' && !seen) refused.push(`${id}: a bug verdict with no live observation (reproduction.observed < 1)`)
    // every gap at once, so the reproducer completes its record in one answer
    else if ((gaps = [...judged.gaps, ...(await namedFileGaps(block, isFile)), ...(verdict === 'bug' ? await evidenceGaps($, cwd, block, optedOut) : []), ...(await baselineGaps(block, here, brief, parentsOf(prNumber(block), changeBuildOf(block)), contains))]).length > 0) refused.push(...gaps.map(g => `${id}: ${g}`))
    else await inTurn(`${top}/${id}`, async () => {
      const path = `${top}/${CONFIRMATIONS}/${ticket}/${id}.json`
      const { history, held, heldBug } = await onRecord(id, path)
      const s = settle(block, w.expert!.agentId, history, heldBug)
      if (s.outcome === 'keep-bug' || s.outcome === 'unconfirmed') {
        told.push(await settleOpen(id, ticket, block))
        return
      }
      const line = await addAttempts(id, ticket, block, verdict, history)
      if (verdict !== 'bug' && (await sentinelIds($, top, ticket)).includes(id)) told.push(`${id} is \`${verdict}\`${held ? ', no longer a bug' : ''}; stale: [SENTINEL ${id}] still expects it to fail. Remove the sentinel, or keep the test without test.fail, and correct the known-defect notes.`)
      if (block.video === 'not-captured') told.push(`${id} is a bug and has no video (${str(block['video-not-captured'])}). The verdict stands on its other evidence; say so in the report.`)
      const mergeRefCheck = checks.get(str(((block.baseline as Record<string, unknown> | undefined)?.['change-build'] as Record<string, unknown> | undefined)?.['merge-ref']))
      const record: Record<string, unknown> = { ...block, 'attempts-total': line, ...(mergeRefCheck ? { mergeRefCheck } : {}), report: w.expert!.report, recordedBy: { agentId: w.expert!.agentId, run: w.run.id }, recordedAt: new Date(await $.clock.now()).toISOString() }
      const text = `${JSON.stringify(record, null, 2)}\n`
      await $.fs.write(path, text)
      await writeReceiptHash($, path, hashText(text))
      // Where else it happens is a separate axis: the confirmation stands, and sign-off and filing wait for the record.
      const cross = await crossPlatformGaps(block, async p => Boolean(await $.fs.stat(p.startsWith('/') ? p : `${cwd}/${p}`).catch(() => undefined)))
      if (cross.length > 0) incomplete.push(...cross.map(g => `${id}: ${g}`))
      const refGaps = mergeRefGaps(record)
      if (refGaps.length > 0) unverified.push(...refGaps.map(g => `${id}: ${g}`))
      if (cross.length + refGaps.length === 0) await complete(id)
      else lacksMore.push([id, [...cross, ...refGaps]])
    })
    for (const [d, l] of lacksMore.splice(0)) await lacking(d, l)
    // a record that cannot be taken yet is still a sighting: kept as unconfirmed, with what the record lacks, until a complete one replaces it
    if (refused.length > before && seen && validId) {
      const lacks = refused.slice(before).map(g => g.slice(id.length + 2))
      const needs = `a complete record (${lacks.slice(0, 2).map(g => (g.length > 160 ? `${g.slice(0, 157)}...` : g)).join('; ')}${lacks.length > 2 ? `; and ${lacks.length - 2} more` : ''})`
      await inTurn(`${top}/${id}`, async () => {
        const { history } = await onRecord(id, `${top}/${CONFIRMATIONS}/${ticket}/${id}.json`)
        const line = await addAttempts(id, ticket, block, 'unconfirmed', history, [needs])
        kept.push(`${id} was seen ${line}`)
      })
    }
    if (refused.length > before && validId) await lacking(id, refused.slice(before).map(g => g.slice(id.length + 2)))
  }
  // no usable block at all: the defects its brief names are the ones it was sent for
  if (!blocks.some(b => new RegExp(`^${DEFECT_ID.source}$`).test(String(b['defect-id'])))) for (const id of new Set([...(brief ?? '').matchAll(DEFECT_ID)].map(m => m[1]!))) await lacking(id, ['a defect-repro JSON block with this defect id'])
  const way = ways.length > 0 ? ways.join('\n') : `${freshBrief(w.expert.report)}.`
  if (incomplete.length > 0) await note($, w.run.agentId, `the reproducer ${w.expert.agentId} confirmed a defect without saying where else it happens:\n- ${incomplete.join('\n- ')}\nThe confirmation is recorded; sign-off and filing are refused until a complete record is returned (${BASELINE_REF} §"Other platforms: where else it happens").\n${way}`)
  if (unverified.length > 0) await note($, w.run.agentId, `the reproducer ${w.expert.agentId} confirmed a defect on a merge-ref build whose parents could not be checked:\n- ${unverified.join('\n- ')}\nThe confirmation is recorded; sign-off and filing are refused until the merge ref is checked or its parents are cited from CI metadata.\n${way}`)
  if (told.length > 0) await note($, w.run.agentId, `the reproducer ${w.expert.agentId}'s return is recorded:\n- ${told.join('\n- ')}\n(${CONFIRM_REF} §"What the orchestrator does with the verdicts")`)
  if (blocks.length === 0) refused.push('its return carries no defect-repro JSON block (defect-id, verdict)')
  if (refused.length > 0) await note($, w.run.agentId, `the reproducer ${w.expert.agentId} handed back a confirmation the adapter could not record:\n- ${refused.join('\n- ')}\n${kept.length > 0 ? `What was seen is kept, and the ticket is not moved to done until the record is complete: ${kept.join('; ')}.\n` : ''}The defect stays unconfirmed until then.\n${way}`)
}

/** The issue type, labels and text a create call carries, for the defect-filing check. */
function filingOf(args: Record<string, unknown>): { defect: boolean; text: string } {
  const f = (args.fields ?? args.additional_fields ?? {}) as Record<string, unknown>
  const type = [args.issueType, args.issueTypeName, args.type, args.issuetype, f.issuetype, f.issueType].map(str).join(' ')
  const labels = [args.labels, f.labels].flatMap(l => (Array.isArray(l) ? l.map(str) : typeof l === 'string' ? [l] : [])).join(' ')
  const text = [args.summary, args.title, args.description, args.body, f.summary, f.description].filter((x): x is string => typeof x === 'string').join('\n')
  return { defect: DEFECT_TYPE.test(type) || DEFECT_TYPE.test(labels), text }
}

const isIssueSearch = (a: readonly string[]) => a[0] === 'gh' && ((a[1] === 'issue' && ['list', 'search', 'view'].includes(a[2] ?? '')) || (a[1] === 'search' && a[2] === 'issues'))

/** True when the line runs a tracker search (`gh issue list|search|view`, `gh search issues`), also as `N=$(…)`, in `sh -c` or under sudo. The words in an echo, a message or a --body are not one. */
function ghIssueSearch(command: string): boolean {
  const runs = commands(command).commands.flatMap(c => {
    const inner = [nestedCommand(c.args), ...c.assign.map(x => /^\w+=\$\(([\s\S]*)\)$/.exec(x)?.[1])].filter((x): x is string => x !== undefined)
    return [c, ...inner.flatMap(x => commands(x).commands)]
  })
  return runs.some(({ args }) => isIssueSearch(args[0] === 'sudo' ? args.slice(args.indexOf('gh')) : args))
}

/** `gh issue create` with a bug, rework or defect label, and the title and body it carries. */
function ghFiling(command: string): { defect: boolean; text: string } | undefined {
  for (const cmd of commands(command).commands) {
    const a = cmd.args
    if (a[0] !== 'gh' || a[1] !== 'issue' || a[2] !== 'create') continue
    const val = (names: string[]) => a.flatMap((t, i) => (names.includes(t) ? [a[i + 1] ?? ''] : names.flatMap(n => (t.startsWith(`${n}=`) ? [t.slice(n.length + 1)] : []))))
    return { defect: val(['--label', '-l']).some(l => DEFECT_TYPE.test(l)), text: [...val(['--title', '-t']), ...val(['--body', '-b'])].join('\n') }
  }
  return undefined
}

export function registerSignoff(on: On) {
  on('tool.call', { tool: /^mcp__/ }, async ($, e, next) => {
    if (isDisabled()) return next(e)
    const name = e.tool.split('__').pop() ?? e.tool
    if (SEARCH.test(name) && !CREATE.test(name)) {
      const w = await who($, e.agentId)
      if (w) await editRun($, w.run.id, r => ({ ...r, trackerSearches: (r.trackerSearches ?? 0) + 1 }))
      return next(e)
    }
    if (!CREATE.test(e.tool)) return next(e)
    const w = await who($, e.agentId)
    if (!w) return next(e)
    const filing = filingOf(e as unknown as Record<string, unknown>)
    if (!filing.defect) return next(e)
    const r = await judgeFiling($, filing.text, w)
    return r.deny ? { deny: r.deny } : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'achilles: its defect-filing check failed, so the tracker call is refused.' }))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (isDisabled() || !/\bgh\b/.test(e.command) || !/\bissue\b/.test(e.command)) return next(e)
    const w = await who($, e.agentId)
    // A filing on the same line is still judged, against the searches made before it: this one's result is not read yet.
    if (w && ghIssueSearch(e.command)) await editRun($, w.run.id, r => ({ ...r, trackerSearches: (r.trackerSearches ?? 0) + 1 }))
    const filing = w ? ghFiling(e.command) : undefined
    if (!filing?.defect) return next(e)
    const r = await judgeFiling($, filing.text, w)
    return r.deny ? { deny: r.deny } : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'achilles: its defect-filing check failed, so the issue call is refused.' }))

  on('tool.call', { tool: /^mcp__/ }, async ($, e, next) => {
    if (isDisabled()) return next(e)
    const isTransition = TRANSITION.test(e.tool)
    const isComment = COMMENT.test(e.tool)
    if (!isTransition && !isComment) return next(e)
    const w = await who($, e.agentId)
    if (!w) return next(e)
    const args = e as unknown as Record<string, unknown>
    if (isTransition) {
      const states = statesOf(args)
      const state = states.join(' ')
      // an id alone says nothing about the state, so it is stopped only when moving to done would be: an open unconfirmed defect
      if (isBareId(states)) {
        const top = await checkoutRoot($, await $.session.cwd())
        const left = DEGENERATE.has(keyOf(args).toLowerCase()) ? [] : await unconfirmedOfTicket($, top, keyOf(args))
        return left.length > 0 ? { deny: unconfirmedDeny(keyOf(args), left, true) } : next(e)
      }
      if (NOT_QA.test(state) || !(DONE.test(state) || states.some(s => TESTED.test(s)))) return next(e)
    } else {
      const body = [args.body, args.commentBody, args.comment, args.text].filter((x): x is string => typeof x === 'string').join('\n')
      if (!VERDICTISH.test(body)) return next(e)
    }
    const body = [args.body, args.commentBody, args.comment, args.text].filter((x): x is string => typeof x === 'string').join('\n')
    const r = await judge($, { kind: isTransition ? 'transition' : 'comment', key: keyOf(args), branchBound: false, body }, e.agentId)
    return r.deny ? { deny: r.deny } : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'achilles: its sign-off check failed, so the tracker call is refused.' }))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (isDisabled()) return next(e)
    if (!/\bgh\b/.test(e.command) || !/\bpr\b/.test(e.command)) return next(e)
    const w = await who($, e.agentId)
    if (!w || !prPublishes(e.command)) return next(e)
    const r = await judge($, { kind: 'pr', key: await branchKey($), branchBound: true }, e.agentId)
    return r.deny ? { deny: r.deny } : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'achilles: its sign-off check failed, so the PR call is refused.' }))
}

