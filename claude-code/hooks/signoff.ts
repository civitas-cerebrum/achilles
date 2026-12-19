import type { EngineInterface, On, TurnCompleteInput } from 'claude-code'

import {
  checkoutRoot,
  editRun,
  findDirs,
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
  under,
  walk,
  who,
  writeReceiptHash,
  type Who,
} from './context'
import { basename } from './posix'
import { consoleFinding, harFindings } from './secrets'
import { commands, nestedCommand } from './shell'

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
const NOT_QA = /won'?t ?do|wontfix|duplicate|superseded|abandoned|cancell?ed|obsolete|invalid|not ?a ?bug/i
const VERDICTISH = /qa (test )?report|acceptance criteri|verdict|sign.?off|AC-[0-9]/i
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEGENERATE = new Set(['', '-', '.', '..', 'evidence', 'json', 'head'])
const MAX_READ = 4 * 1024 * 1024
const CONFIRMATIONS = '.achilles/defect-confirmations'
const CONFIRM_REF = 'skills/achilles-orchestrator/references/verify-change/phase-7a-defect-confirmation.md'
const CREATE = /createJiraIssue|create_issue|createIssue/
const SEARCH = /search|jql|query|list_?issues|getJiraIssue|get_issue|getIssue/i
const DEDUPE_REF = 'skills/bug-report/SKILL.md'
const DEFECT_TYPE = /\b(bug|rework|defect)\b/i
const DEFECT_ID = /\b([A-Za-z][A-Za-z0-9_]*-[0-9]+-D[0-9]+)\b/g
const REPORTS_DEFECTS = /\bdefects?\b|\bbugs?\b|known.?defect|\brework\b/i
const VERDICTS = new Set(['bug', 'real-in-source', 'spec-ambiguity', 'not-a-bug'])
const DISPATCH_REPRODUCER = 'Dispatch an achilles-reproducer for it (verify-change step 7a, the defect-confirmation skill): its report ends with the defect-repro JSON block, which the adapter records under'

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

function stateOf(args: Record<string, unknown>): string {
  const f = (args.fields ?? {}) as Record<string, unknown>
  return [args.state, args.status, args.stateId, args.transition, f.status, f.state].map(str).filter(Boolean).join(' ')
}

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
    return `${shown}: its captions are not shown burned into the picture (${name}: checks.captionsBurned is not true${m.checks && 'captionTrack' in m.checks ? '; it records only the old captionTrack check' : ''}): a subtitle track alone is drawn by no reader's player (Test Lab, Jira); render them into the picture with npx --no-install achilles-caption (${VIDEO_REF} §"Device recordings")`
  return undefined
}

// An evidence video shows the full flow it demonstrates, from a clean start through every step to the outcome, never only
// the end state of a flow that acts (a result page opened and looked at) nor the data proving it, held to the
// reproduction's own steps where they are given (a static-page defect is shown by navigating). The same rule and words as
// cli/lib/full-flow.mjs, read from the steps the manifest records: achilles-video's steps (with their action), or
// achilles-caption's step cues. An API flow video (achilles-flow) and a manifest that records no steps are not judged.
const FLOW_RULE = `${VIDEO_REF} §"The full flow, from a clean start"`
const FLOW_TEXT = "an evidence video shows the whole flow it demonstrates, from a clean start (the app or page opened, signed in as needed) through every step to the outcome: a defect's full reproduction ending on the wrong result, a pass's full flow ending on the expected result; a video of only the end state, or of data or an API response proving it, is refused. Record the flow again from its first step"
const FLOW_ACTS = new Set(['click', 'fill', 'press', 'select', 'check', 'uncheck', 'upload', 'download'])
const FLOW_OBSERVES = /^(verify|verifies|observe|observes|see|sees|expect|expects|assert|asserts|note|notice|look|inspect|compare|wait|confirm that|checks? that)\b/i
type FlowStep = { caption: string; kind: 'open' | 'act' | 'observe' | 'other'; failed?: boolean; worded?: boolean; outcome?: boolean }
/** One step per caption: a run of the same caption (a step with several actions) acts when any action does. */
function distinctSteps(steps: FlowStep[]): FlowStep[] {
  const out: FlowStep[] = []
  for (const s of steps) {
    const prev = out[out.length - 1]
    if (!prev || prev.caption !== s.caption) { out.push({ ...s }); continue }
    if (prev.kind === 'act' && s.kind === 'observe') prev.outcome = true
    if (s.kind === 'act') prev.kind = 'act'
    if (s.failed) prev.failed = true
    if (!s.worded) delete prev.worded
  }
  return out
}
const FLOW_SIGN_IN = /^(sign|log)[ -]?in\b|^login\b/i
// an explicit action as the first word of a clause (cli/lib/full-flow.mjs ACT_VERBS): only such a step acts
const FLOW_ACT_VERBS = /^(check out|click|clicks|tap|taps|double-tap|long-press|press|presses|fill|fills|type|types|enter|enters|select|selects|choose|chooses|pick|picks|add|adds|remove|removes|submit|submits|drag|drags|drop|swipe|swipes|toggle|toggles|tick|ticks|untick|uncheck|upload|uploads|download|downloads|pay|pays|cancel|cancels|confirm|confirms|place|places|buy|apply|applies|save|saves|delete|deletes|edit|edits|change|changes|set|sets|accept|accepts|decline|declines|approve|approves|reject|rejects|send|sends|search|searches|sort|scan|close|closes|dismiss|dismisses|expand|collapse|answer|answers|leave|leaves|reload|refresh|log out|sign out|go back)\b/i
const stripStep = (t: string) => t.replace(/^step\s*\d+\s*[:.)-]?\s*/i, '').trim()
/** Whether a step acts: some clause of it starts with an explicit action and is not worded as looking (cli/lib/full-flow.mjs stepActs). */
export function stepActs(text: string): boolean {
  return stripStep(text).split(/\s*(?:\band\b|\bthen\b|[;,:(])\s*/i).map(c => c.trim()).filter(Boolean)
    .some(c => FLOW_ACT_VERBS.test(c) && !FLOW_OBSERVES.test(c))
}
const worded = (caption: string): FlowStep => ({ caption, kind: stepActs(caption) ? 'act' : 'observe', worded: true })
const FLOW_STOP = new Set('the a an and or then to on of in at with as for from by it its this that these those is are was be been not no without into onto over under after before again same now still only just your you our their his her my me we via one page step click clicks tap taps press select choose pick add enter type fill submit open opens opened go goes navigate visit launch load see sees shows show says verify check observe look find read view inspect'.split(' '))
const stem = (w: string) => w.replace(/ies$/, 'y').replace(/(?<=[a-z]{3})(es|s)$/, '')
const stepWords = (t: string) => new Set(stripStep(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(w => w.length > 2 && !FLOW_STOP.has(w)).map(stem))
type FlowMatch = { step: string; acts: boolean; at: number }
/** Each reproduction step matched in order by a video step sharing a word of what it is about, acting where it acts. */
function matchSteps(steps: FlowStep[], listed: string[]): FlowMatch[] {
  const out: FlowMatch[] = []
  let j = 0
  for (const r of listed) {
    const words = stepWords(r)
    if (!words.size) continue
    const acts = stepActs(r)
    let k = j
    while (k < steps.length && !([...stepWords(steps[k]!.caption)].some(w => words.has(w)) && (!acts || steps[k]!.kind === 'act'))) k += 1
    out.push({ step: r, acts, at: k === steps.length ? -1 : k })
    if (k < steps.length) j = k
  }
  return out
}
// a caption or closing card that says the outcome is not in the video
const OFF_CAMERA = /\bnot (?:shown |visible )?on camera\b|\bnot (?:shown |visible )?in the (?:recording|video)\b|\bnot recorded\b|\b(?:recording|video) (?:then )?cuts to\b/i
const actionKind = (a: string): FlowStep['kind'] => (a === 'goto' ? 'open' : FLOW_ACTS.has(a) ? 'act' : a === 'expect' || a === 'waitFor' ? 'observe' : 'other')

/** The steps a video manifest records, as the flow sees them; undefined when it records none or is an API flow video. */
export function manifestFlowSteps(m: unknown): FlowStep[] | undefined {
  const v = m as { schema?: unknown; steps?: { caption?: unknown; action?: unknown; error?: unknown }[]; cues?: { kind?: unknown; text?: unknown; failedCheck?: unknown }[] } | undefined
  if (!v || v.schema === 'achilles/flow-video@1') return undefined
  let out: FlowStep[] = []
  if (Array.isArray(v.steps) && v.steps.length) {
    out = v.steps.filter(s => typeof s.caption === 'string' && s.caption).map(s => ({ ...(typeof s.action === 'string' ? { caption: String(s.caption), kind: actionKind(s.action) } : worded(String(s.caption))), ...(s.error ? { failed: true } : {}) }))
  } else if (Array.isArray(v.cues)) {
    for (const q of v.cues.filter(x => (x.kind ?? 'step') === 'step')) {
      const parts: string[] = []
      for (const l of String(q.text ?? '').split('\n')) if (!parts.length || /^step\s+\d+/i.test(l)) parts.push(l); else parts[parts.length - 1] += `\n${l}`
      parts.forEach((p, i) => out.push({ ...worded(p), ...(q.failedCheck && i === parts.length - 1 ? { failed: true } : {}) }))
    }
  }
  out = distinctSteps(out)
  return out.length ? out : undefined
}

/** Why a video's steps do not show the full flow, or do not end on its outcome (cli/lib/full-flow.mjs flowProblem), or undefined. */
export function flowProblem(steps: FlowStep[] | undefined, reproduction?: unknown, closing?: { actual?: unknown }): string | undefined {
  if (!steps?.length) return undefined
  const short = (s: string) => `"${s.split('\n')[0]!.slice(0, 100)}"`
  const first = steps.findIndex((s, i) => i > 0 && s.kind === 'act')
  const listed = Array.isArray(reproduction) ? reproduction.filter((x): x is string => typeof x === 'string' && !FLOW_SIGN_IN.test(stripStep(x))) : []
  const matches = matchSteps(steps, listed)
  const missing = matches.filter(m => m.at < 0).map(m => m.step)
  // the first step that observes the reproduction's outcome: the actions come before it
  const last = listed[listed.length - 1]
  let outcomeAt = -1
  if (last && !stepActs(last)) {
    const words = stepWords(last)
    const need = Math.max(Math.min(2, words.size), Math.ceil(words.size / 2))
    outcomeAt = steps.findIndex(s => s.kind !== 'act' && [...stepWords(s.caption)].filter(w => words.has(w)).length >= need)
  }
  const late = outcomeAt < 0 ? [] : matches.filter(m => m.acts && m.at > outcomeAt).map(m => m.step)
  let why: string | undefined
  if (missing.length) why = `the video shows no step for these steps of the reproduction, in order: ${missing.map(r => `${short(r)}${stepActs(r) ? ' (an action)' : ''}`).join(', ')}: each step appears, in order, and an action as an action, before the outcome`
  else if (late.length) why = `it shows the outcome (${short(steps[outcomeAt]!.caption)}) before the actions that lead to it: ${late.map(short).join(', ')}`
  else if (steps.length < listed.length) why = `it shows ${steps.length} step${steps.length > 1 ? 's' : ''}, but the reproduction lists ${listed.length} (sign-in aside): every step of the reproduction appears in its video, one caption each`
  else if (first > 0 && first === steps.length - 1 && !steps[first]!.failed && !steps[first]!.worded && !steps[first]!.outcome) why = `it ends on the step that triggers the outcome (${short(steps[first]!.caption)}) and shows no step after it with the outcome`
  if (why) return `does not show the full flow: ${why}. ${FLOW_TEXT} (${FLOW_RULE})`
  const end = steps[steps.length - 1]!.caption
  const actual = typeof closing?.actual === 'string' ? closing.actual : ''
  const where = OFF_CAMERA.test(end) ? `its last step says the outcome is not on camera (${short(end).slice(0, 142)})` : OFF_CAMERA.test(actual) ? `its closing card says the outcome is not on camera ("${actual.slice(0, 140)}")` : undefined
  return where && `does not end on its outcome: ${where}. A pass video ends on the expected result, a defect's on the wrong result, on camera: record it again through to the outcome (${FLOW_RULE})`
}

const WATCH_RULE = `${VIDEO_REF} §"Watching a video"`
/**
 * A reproduction video is watched against the reproduction: its reproducer watch record (`<name>.watch-reproducer.json`,
 * written by achilles-watch --by reproducer --steps) maps each step (a sign-in aside) to the frame that shows it, seen,
 * in order. What it lacks, or undefined.
 */
export async function watchRecordGap($: EngineInterface, mp4: string, shown: string, steps: unknown[]): Promise<string | undefined> {
  const file = mp4.replace(/\.mp4$/i, '.watch-reproducer.json')
  const name = basename(file)
  const fix = `run npx --no-install achilles-watch ${shown} --by reproducer --steps <the defect-repro block as JSON>, name for each step the frame that shows it (frame, seen, note), then --check (${WATCH_RULE})`
  const w = await readJson<{ frames?: { n?: unknown }[]; reproduction?: { step?: unknown; frame?: unknown; seen?: unknown }[] }>($, file)
  if (!w) return `the reproduction video ${shown} has no reproducer watch record (${name}) mapping each reproduction step to the frame that shows it: ${fix}`
  const listed = steps.filter((x): x is string => typeof x === 'string' && !FLOW_SIGN_IN.test(stripStep(x)))
  const frames = new Set((w.frames ?? []).map(f => f.n))
  let prev = 0
  const unseen: string[] = []
  for (const step of listed) {
    const r = (w.reproduction ?? []).find(x => x.step === step)
    if (!r || !Number.isInteger(r.frame) || !frames.has(r.frame) || r.seen !== true || (r.frame as number) < prev) { unseen.push(`"${step.slice(0, 80)}"`); continue }
    prev = r.frame as number
  }
  return unseen.length ? `the reproduction video ${shown}: its watch record ${name} does not show these reproduction steps on a frame, in order: ${unseen.join(', ')}: ${fix}` : undefined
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
export async function confirmationOf($: EngineInterface, top: string, defectId: string): Promise<{ verdict: string; path: string } | { missing: string }> {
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
  return { verdict: str(c.verdict), path }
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

/** What makes a sign-off report defects nobody confirmed: sentinels without a `bug` verdict, a defect-reporting comment with no confirmation at all. */
async function unconfirmedForSignoff($: EngineInterface, top: string, key: string, surface: Surface): Promise<string[]> {
  const out: string[] = []
  for (const id of await sentinelIds($, top, key)) {
    const c = await confirmationOf($, top, id)
    if ('missing' in c) out.push(`the sentinel [SENTINEL ${id}]: ${c.missing}`)
    else if (c.verdict !== 'bug') out.push(`the sentinel [SENTINEL ${id}]: the reproducer's verdict is \`${c.verdict}\`, not \`bug\``)
  }
  if (surface.kind === 'comment' && surface.body && REPORTS_DEFECTS.test(surface.body)) {
    const cited = [...surface.body.matchAll(DEFECT_ID)].map(m => m[1]!)
    const held = (await listDir($, `${top}/${CONFIRMATIONS}/${key}`)).filter(e => e.name.endsWith('.json'))
    if (cited.length === 0 && held.length === 0) out.push(`this comment reports defects for ${key}, and no defect of ${key} has a recorded confirmation`)
    for (const id of cited) {
      const c = await confirmationOf($, top, id)
      if ('missing' in c) out.push(`the comment cites ${c.missing}`)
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
  let bug = false
  for (const id of cited) {
    const c = await confirmationOf($, top, id)
    if ('missing' in c) problems.push(c.missing)
    else if (c.verdict === 'bug') bug = true
    else problems.push(`${id}: the reproducer's verdict is \`${c.verdict}\`, not \`bug\``)
  }
  if (bug) return {}
  return { deny: `achilles: this defect filing has no independently confirmed bug behind it:\n${problems.map(s => `  - ${s}`).join('\n')}\n${DISPATCH_REPRODUCER} ${CONFIRMATIONS}/<ticket>/<defect-id>.json. A defect with another verdict is filed only on the user's decision, from the main session (${CONFIRM_REF}).` }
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
  if (unconfirmed.length > 0)
    return { deny: `achilles: this sign-off reports defects that no independent reproducer confirmed:\n${unconfirmed.map(s => `  - ${s}`).join('\n')}\n${DISPATCH_REPRODUCER} ${CONFIRMATIONS}/${key}/<defect-id>.json. Sign off once every defect has a recorded verdict; remove the sentinel of any defect whose verdict is not \`bug\` (${CONFIRM_REF}).` }
  const problems: string[] = []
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

/** The defect-repro blocks a reproducer's report or hand-back carries: fenced json with a defect-id and a verdict. */
export function confirmationBlocks(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const m of text.matchAll(/```json\s*\n([\s\S]*?)```/g)) {
    try {
      const v = JSON.parse(m[1]!) as Record<string, unknown>
      if (v && typeof v === 'object' && typeof v['defect-id'] === 'string' && typeof v.verdict === 'string') out.push(v)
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

/** Called at a reproducer's turn end (hooks.ts): records each verdict it reported as the defect's confirmation. */
export async function recordConfirmation($: EngineInterface, w: Who, e: TurnCompleteInput) {
  if (w.role !== 'reproducer' || !w.expert) return
  const cwd = await $.session.cwd()
  const report = w.expert.report ? await readText($, under(cwd, w.expert.report)) : undefined
  const blocks = confirmationBlocks(`${e.answer}\n${report ?? ''}`)
  const top = await checkoutRoot($, cwd)
  const refused: string[] = []
  const optedOut = await videoOptedOut($, { agentId: w.expert.agentId, run: w.run, brief: w.expert.brief ? under(cwd, w.expert.brief) : undefined })
  let gaps: string[] = []
  for (const block of blocks) {
    const id = String(block['defect-id'])
    const ticket = String(block.ticket ?? '')
    const verdict = String(block.verdict)
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*-D[0-9]+$/.test(id) || id.replace(/-D[0-9]+$/, '') !== ticket) refused.push(`"${id}": the defect id must be <ticket>-D<n> for its ticket ("${ticket}")`)
    else if (!VERDICTS.has(verdict)) refused.push(`${id}: "${verdict}" is not a verdict (bug, real-in-source, spec-ambiguity, not-a-bug)`)
    else if (verdict === 'bug' && !(Number((block.reproduction as { observed?: unknown })?.observed) >= 1)) refused.push(`${id}: a bug verdict with no live observation (reproduction.observed < 1)`)
    else if (verdict === 'bug' && (gaps = await evidenceGaps($, cwd, block, optedOut)).length > 0) refused.push(...gaps.map(g => `${id}: ${g}`))
    else {
      const path = `${top}/${CONFIRMATIONS}/${ticket}/${id}.json`
      const record = { ...block, report: w.expert.report, recordedBy: { agentId: w.expert.agentId, run: w.run.id }, recordedAt: new Date(await $.clock.now()).toISOString() }
      const text = `${JSON.stringify(record, null, 2)}\n`
      await $.fs.write(path, text)
      await writeReceiptHash($, path, hashText(text))
    }
  }
  if (blocks.length === 0) refused.push('its return carries no defect-repro JSON block (defect-id, verdict)')
  if (refused.length > 0) await note($, w.run.agentId, `the reproducer ${w.expert.agentId} handed back a confirmation the adapter could not record:\n- ${refused.join('\n- ')}\nThe defect stays unconfirmed; message this reproducer with the gap quoted so it completes its report, and dispatch a fresh one only if that answer is still incomplete (${CONFIRM_REF}).`)
}

/** The issue type, labels and text a create call carries, for the defect-filing check. */
function filingOf(args: Record<string, unknown>): { defect: boolean; text: string } {
  const f = (args.fields ?? args.additional_fields ?? {}) as Record<string, unknown>
  const type = [args.issueType, args.issueTypeName, args.type, args.issuetype, f.issuetype, f.issueType].map(str).join(' ')
  const labels = [args.labels, f.labels].flatMap(l => (Array.isArray(l) ? l.map(str) : typeof l === 'string' ? [l] : [])).join(' ')
  const text = [args.summary, args.title, args.description, args.body, f.summary, f.description].filter((x): x is string => typeof x === 'string').join('\n')
  return { defect: DEFECT_TYPE.test(type) || DEFECT_TYPE.test(labels), text }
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
    if (w && /\bgh\s+issue\s+(list|search|view)\b|\bgh\s+search\s+issues\b/.test(e.command)) {
      await editRun($, w.run.id, r => ({ ...r, trackerSearches: (r.trackerSearches ?? 0) + 1 }))
      return next(e)
    }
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
      const state = stateOf(args)
      if (NOT_QA.test(state) || !DONE.test(state)) return next(e)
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

