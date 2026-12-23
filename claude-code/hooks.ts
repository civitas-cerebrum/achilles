import type { EngineInterface, Register } from 'claude-code'

import type { AchillesExpert, AchillesRun } from './types'
import { registerBashJudge } from './hooks/bash-hook'
import { dispatchAdvice } from './hooks/dispatch'
import { registerOutbound } from './hooks/outbound'
import { complianceReturn, registerComplianceNotes } from './hooks/compliance-notes'
import { headOf } from './hooks/spec-lint-child'
import { registerHygiene } from './hooks/hygiene'
import { registerLedger } from './hooks/ledger'
import { PANE, registerPane, rememberHandback } from './hooks/pane'
import { closeProgress, recordFinished, refreshProgress, registerProgress } from './hooks/progress'
import { closeSessions, registerReporting } from './hooks/reporting'
import { registerReturnTracking, reviewReturn } from './hooks/returns'
import { closeSelectorScope, registerSelector } from './hooks/selector'
import { recordConfirmation, recordReceipt, registerSignoff, videoOptOut } from './hooks/signoff'
import { ORCHESTRATOR, checkoutRoot, editRun, exists, expertLabel, hashText, isDisabled, isExpert, note, readJson, readRuns, readText, roleOf, setDisabled, under, whoIs, writeRuns } from './hooks/context'

const CONTRACT_REF = 'skills/achilles-orchestrator/references/controller-contract.md'

// The Claude Code adapter of the Achilles methodology. The main session is never bound:
// QA work enters through delegate_qa or /achilles, which start the orchestrator agent in
// the background and answer at once; the orchestrator dispatches its experts with the
// Agent tool and waits for them as any Agent call does; its hand-back reaches the main
// session as a prompt of its own. The agent types are the plugin's agents/*.md, the one
// source for every harness; this module registers them from those files at session start
// (a hooks-module reload does not re-read a plugin's agents folder; a registration does).
// The guards live under hooks/, one file each; this file is registration, runs and hand-back.

// The bare spelling the agent definitions use ("the Agent tool's type achilles-author"),
// rewritten at agent.spawn to the plugin-qualified name the engine dispatches. Filled from agents/*.md
// at session.start, so a new achilles-<role> needs only its file.
const OURS = new Set<string>()
const DELEGATE = 'mcp__achilles__delegate_qa'
const OFF = 'BLOCKED\nAchilles is switched off in this session (ACHILLES_DISABLE=1).'

// The orchestrator's prompt opens with this line and the agent.spawn hook reads it back, so
// the run learns its loop's id whether the plugin's own spawn answered it (the engine does)
// or only the hook chain saw it (the test kit).
const MARK = /^\[achilles run=([\w-]+)\]/
// A turn of the orchestrator's is its hand-back only when it opens with a status word: a
// turn that ended while a background expert still ran is not.
const TERMINAL = /^(DONE|DONE_WITH_CONCERNS|NEEDS_CONTEXT|BLOCKED)\b/

const ROUTE_NOTE =
  'Note from the Achilles orchestration: that agent is one of the Achilles experts, which the Achilles orchestrator briefs and reads back. QA work is better routed through delegate_qa (or /achilles): the orchestrator preflights, writes the brief, dispatches the right experts and hands back one verdict.'
const HANDBACK_LEAD = (id: string) =>
  `Achilles hand-back (run ${id}). Relay this to the person. If it is NEEDS_CONTEXT, ask them the numbered questions and re-delegate only with their answers and run ${id}.`

const text = (t: string) => ({ type: 'text', text: t })

// ── agents/*.md: frontmatter (name, description, tools, skills, model, effort) and the prompt ──

type AgentFile = { name: string; description: string; prompt: string; tools?: string[]; skills?: string[]; model?: string; effort?: string }

function parseAgent(source: string): AgentFile | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source)
  if (!m) return undefined
  const fields: Record<string, string | string[]> = {}
  let last: string | undefined
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (kv) {
      last = kv[1]!
      fields[last] = kv[2]!.trim().replace(/^(["'])(.*)\1$/, '$2')
      continue
    }
    const item = /^\s*-\s+(.*)$/.exec(line)
    if (item && last !== undefined) {
      const held = fields[last]
      fields[last] = [...(Array.isArray(held) ? held : held ? [held] : []), item[1]!.trim().replace(/^(["'])(.*)\1$/, '$2')]
    }
  }
  const list = (v: string | string[] | undefined) =>
    v === undefined ? undefined : (Array.isArray(v) ? v : v.replace(/^\[|\]$/g, '').split(',')).map(s => s.trim()).filter(Boolean)
  const name = fields.name
  const description = fields.description
  if (typeof name !== 'string' || name === '' || typeof description !== 'string' || description === '') return undefined
  const model = fields.model
  const effort = fields.effort
  return {
    name,
    description,
    prompt: m[2]!.trim(),
    tools: list(fields.tools),
    skills: list(fields.skills),
    ...(typeof model === 'string' && model !== '' ? { model } : {}),
    ...(typeof effort === 'string' && effort !== '' ? { effort } : {}),
  }
}

async function registerAgents($: EngineInterface) {
  const dir = `${$.plugin.root}/agents`
  for (const entry of await $.fs.list(dir)) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.md')) continue
    const agent = parseAgent(String(await $.fs.read(`${dir}/${entry.name}`)))
    if (!agent) continue
    const { tools, skills, ...spec } = agent
    OURS.add(agent.name)
    // An operator's model pin beats the frontmatter: one switch for the orchestrator, one for the five experts.
    const pin = ORCHESTRATOR.endsWith(`:${agent.name}`)
      ? await $.env.get('ACHILLES_MODEL_ORCHESTRATOR').catch(() => undefined)
      : await $.env.get('ACHILLES_MODEL_EXPERTS').catch(() => undefined)
    await $.agent.register({ ...spec, ...(pin ? { model: pin } : {}), ...(tools ? { tools } : {}), ...(skills ? { skills } : {}) })
  }
}

// ── runs: delegate, hand back ──

// A resumed run keeps its id and directory: the orchestrator reads its resume.json first.
const RUN_ID = /^[A-Za-z0-9][\w-]{0,63}$/

/** The criteria a resumed run already showed unreachable, from the progress file its last segment left. */
async function blockedBefore($: EngineInterface, id: string): Promise<NonNullable<AchillesRun['blocked']>> {
  const held = await readJson<{ blocked?: { criterion: string; reason: string; by: string; at: string }[] }>($, `${await $.session.cwd()}/.achilles/runs/${id}/progress.json`)
  return (Array.isArray(held?.blocked) ? held!.blocked! : []).map(b => ({ ...b, at: Date.parse(b.at) || 0 }))
}

async function delegate($: EngineInterface, task: string, context?: string, fromAgent?: string, resume?: string): Promise<string> {
  if (task.trim() === '' && !resume) return 'NEEDS_CONTEXT\nNo task was given.'
  const runs = await readRuns($)
  if (whoIs(runs, fromAgent)) return 'BLOCKED\ndelegate_qa is the main session’s door; inside a run the orchestrator dispatches experts with the Agent tool.'
  if (resume !== undefined) {
    if (!RUN_ID.test(resume)) return `NEEDS_CONTEXT\n"${resume}" is not a run id; pass the qa-… id a hand-back names.`
    const live = runs.find(r => r.id === resume)
    // A run whose hand-back is held with no expert left is not running: it is waiting for nobody.
    if (live && live.held !== undefined && live.experts.length === 0) await writeRuns($, rs => rs.filter(r => r.id !== resume))
    else if (live) return `BLOCKED\nRun ${resume} is still running; its hand-back arrives on its own.`
    // The orchestrator writes its state under the session directory; in a worktree session that is not the main work tree.
    const cwd = await $.session.cwd()
    const root = await checkoutRoot($, cwd)
    const file = `.achilles/runs/${resume}/resume.json`
    if (!(await exists($, `${root}/${file}`)) && !(await exists($, `${cwd}/${file}`))) return `NEEDS_CONTEXT\nRun ${resume} has no .achilles/runs/${resume}/resume.json to resume from.`
  }
  const id = resume ?? `qa-${(await $.clock.now()).toString(36)}`
  const optOut = videoOptOut(`${task}\n${context ?? ''}`)
  const run: AchillesRun = { id, task: task.trim() === '' ? `resume run ${id}` : task, dir: `.achilles/runs/${id}`, experts: [], startedAt: await $.clock.now(), ...(optOut ? { videoOptOut: optOut } : {}), ...(resume ? { blocked: await blockedBefore($, id) } : {}) }
  await writeRuns($, runs => [...runs, run])
  const lead = resume ? `Resume run ${id}: read ${run.dir}/resume.json before anything else and continue from where it stopped, in the same state directory.\n` : ''
  const prompt = `[achilles run=${id}]\n${lead}Run ${id}. State directory: ${run.dir}/ (briefs/<slug>.md, reports/<slug>.md, resume.json).\n\nTask: ${run.task}${context ? `\n\nContext:\n${context}` : ''}`
  const spawned = await $.agent.spawn({ subagentType: ORCHESTRATOR, prompt, description: `achilles ${id}` })
  if (spawned.deny !== undefined) {
    await writeRuns($, runs => runs.filter(r => r.id !== id))
    return `BLOCKED\nThe Achilles orchestrator could not start: ${spawned.deny}`
  }
  if (spawned.agentId !== undefined) await editRun($, id, r => ({ ...r, agentId: r.agentId ?? spawned.agentId }))
  await refreshProgress($, id)
  return `RUNNING ${id}\nThe Achilles orchestrator is working in the background (state under ${run.dir}/). Its hand-back arrives as a message of its own; there is nothing to wait on. Each stage it ends arrives as a short progress message to relay; for its progress meanwhile (stages done, current and to go, experts at work) read ${run.dir}/progress.json.`
}

function summary(run: AchillesRun): string {
  const dispatched = Object.entries(run.dispatched ?? {})
  const parts = [
    dispatched.length === 0 ? 'no experts dispatched' : `experts dispatched: ${dispatched.map(([role, n]) => `${role} ×${n}`).join(', ')}`,
    run.archived ? `playwright runs archived under .achilles/runs/: ${run.archived}` : '',
    run.judge && run.judge.consecutive > 0 ? `judge loop left open (${run.judge.consecutive} consecutive improvements-needed)` : '',
    run.selector ? `selector scope ${run.selector.scope} left at step ${run.selector.steps.length}/8` : '',
  ].filter(Boolean)
  return `Run summary: ${parts.join('; ')}.`
}

/** A hand-back that reports defects while the run dispatched no reproducer says so at its top. */
/** The defect ids a hand-back names: <KEY>-D<n>, and a bare D<n> when the run concerns exactly one ticket. */
export function defectIdsOf(run: AchillesRun, body: string): string[] {
  const keys = [...new Set([...`${run.task}\n${body}`.matchAll(/\b([A-Z][A-Z0-9]+-[0-9]+)\b(?!-D[0-9])/g)].map(m => m[1]!))]
  const ids = new Set([...body.matchAll(/\b([A-Z][A-Z0-9]+-[0-9]+-D[0-9]+)\b/g)].map(m => m[1]!))
  if (keys.length === 1) for (const m of body.matchAll(/(?<![A-Za-z0-9-])D([0-9]+)\b/g)) ids.add(`${keys[0]}-D${m[1]}`)
  return [...ids]
}

/**
 * The warning a hand-back gets when it reports defects nobody confirmed independently, or undefined.
 * `recorded` holds the defect ids with an adapter-recorded confirmation (.achilles/defect-confirmations/),
 * which may come from an earlier segment of the run: a resumed run dispatches no reproducer for defects
 * that already have a verdict, so the dispatch count alone is not the evidence.
 */
export function unconfirmedDefectsLine(run: AchillesRun, body: string, recorded: ReadonlySet<string> = new Set()): string | undefined {
  const first = body.split('\n').find(l => l.trim() !== '')?.trim() ?? ''
  if (!/^DONE_WITH_CONCERNS\b/.test(first) && !/@known-defect|\[SENTINEL /.test(body)) return undefined
  if (!/\bdefects?\b|\bbugs?\b|@known-defect|\[SENTINEL /i.test(body)) return undefined
  const ids = defectIdsOf(run, body)
  if (ids.length > 0) {
    const missing = ids.filter(id => !recorded.has(id))
    if (missing.length === 0) return undefined
    return `Unconfirmed defects: ${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} no independently recorded verdict (verify-change step 7a). Treat ${missing.length === 1 ? 'it' : 'them'} as suspected; do not file ${missing.length === 1 ? 'it' : 'them'} before a reproducer has confirmed ${missing.length === 1 ? 'it' : 'them'}.`
  }
  if ((run.dispatched?.reproducer ?? 0) > 0) return undefined
  return 'Unconfirmed defects: this hand-back reports defects, and the run dispatched no achilles-reproducer, so none was independently confirmed (verify-change step 7a). Treat them as suspected; do not file them before a reproducer has confirmed them.'
}

/** Every defect id with an adapter-recorded confirmation, for the tickets this run concerns. */
async function recordedDefects($: EngineInterface, run: AchillesRun, body: string): Promise<Set<string>> {
  const top = await checkoutRoot($, await $.session.cwd())
  const keys = new Set(defectIdsOf(run, body).map(id => id.replace(/-D[0-9]+$/, '')))
  const out = new Set<string>()
  for (const key of keys)
    for (const e of await $.fs.list(`${top}/.achilles/defect-confirmations/${key}`).catch(() => []))
      if (e.kind === 'file' && e.name.endsWith('.json')) out.add(e.name.replace(/\.json$/, ''))
  return out
}

/** Whether the expert's report is on disk, and is not the one that was there before it started. */
async function ownReport($: EngineInterface, x: AchillesExpert): Promise<boolean> {
  const text = x.report ? await readText($, under(await $.session.cwd(), x.report)) : undefined
  return text !== undefined && (x.oldReport === undefined || hashText(text) !== x.oldReport)
}

async function handBack($: EngineInterface, run: AchillesRun, body: string) {
  const blocked = run.blocked?.length ? `Blocked, not passed: ${run.blocked.map(b => `${b.criterion}: ${b.reason}`).join('; ')}.` : ''
  const warn = [unconfirmedDefectsLine(run, body, await recordedDefects($, run, body)), blocked].filter(Boolean).join('\n')
  await closeProgress($, run, body.split('\n').find(l => l.trim() !== '')?.trim().split(/\s/)[0] ?? 'ended')
  await writeRuns($, runs => runs.filter(r => r.id !== run.id))
  await rememberHandback($, run.id, run.task, body)
  await $.prompt.submit({ text: `${HANDBACK_LEAD(run.id)}\n\nTask: ${run.task}\n\n${warn ? `${warn}\n\n` : ''}${body}\n\n${summary(run)}` })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'delegate_qa',
      description: 'Delegate a quality-assurance task (verify, test, audit, repair, document) to the Achilles orchestrator. Returns at once; the hand-back arrives as a message of its own.',
      inputSchema: {
        type: 'object',
        properties: {
          task: { type: 'string', description: 'The QA task, in one or two sentences.' },
          context: { type: 'string', description: 'Optional background: files, tickets, constraints, answers to earlier NEEDS_CONTEXT questions.' },
          run: { type: 'string', description: 'Optional: resume an earlier run by the id its hand-back names (qa-…); its state under .achilles/runs/<id>/ is reused.' },
        },
        required: ['task'],
      },
      isDeferred: false,
    })
    await $.command.register({ name: 'achilles', description: 'Delegate a QA task to the Achilles orchestrator, or resume a run (resume <run-id>); with no task, open the Achilles pane.', argumentHint: '[task | resume <run-id> [notes]]' })
    await registerAgents($)
    setDisabled((await $.env.get('ACHILLES_DISABLE')) === '1')
    const runs = await readRuns($)
    await writeRuns($, () => runs)
    return next(e)
  })

  on('tool.call', { tool: DELEGATE }, async ($, e) => {
    if (isDisabled()) return { result: OFF }
    const { task, context, run } = e as unknown as { task?: unknown; context?: unknown; run?: unknown }
    return { result: await delegate($, typeof task === 'string' ? task : '', typeof context === 'string' ? context : undefined, e.agentId, typeof run === 'string' && run !== '' ? run : undefined) }
  }).catch(($, e, next) => (next.called ? next(e) : { result: `BLOCKED\nThe delegate_qa hook failed before the orchestrator started: ${next.error?.message ?? 'unknown error'}.` }))

  // `/achilles <task>` delegates, `/achilles resume <run-id> [notes]` resumes a run; `/achilles` alone opens the pane.
  on('command.run', { command: 'achilles' }, async ($, e) => {
    if (e.args.trim() === '') {
      await $.ui.open({ id: PANE, title: 'Achilles' })
      return { text: 'Achilles pane opened: runs in flight, their experts and the last hand-back.' }
    }
    if (isDisabled()) return { text: OFF }
    const resume = /^resume\s+(\S+)\s*([\s\S]*)$/.exec(e.args.trim())
    return { text: resume ? await delegate($, resume[2]!, undefined, undefined, resume[1]) : await delegate($, e.args) }
  })

  // Every spawn goes through. A bare achilles-<role> type of this plugin is rewritten to the plugin's name;
  // the orchestrator's own spawn (marked prompt) is tied to its run; an expert spawned from
  // an orchestrator's loop (parentAgentId, absent on the main loop) is counted in that run;
  // an expert spawned from anywhere else gets a note about the door.
  on('agent.spawn', async ($, e, next) => {
    if (isDisabled()) return next(e)
    const subagentType = OURS.has(e.subagentType) ? `achilles:${e.subagentType}` : e.subagentType
    const parent = isExpert(subagentType) ? whoIs(await readRuns($), e.parentAgentId) : undefined
    const advice = parent?.role === 'orchestrator' ? await dispatchAdvice($, e, roleOf(subagentType), parent) : undefined
    const rewritten = { ...e, subagentType, ...(advice ? { prompt: advice.prompt } : {}), ...(advice?.background === false ? { background: false } : {}) }
    // The commit the dispatch starts from, read before the expert starts: its first write and any commit it makes come after.
    const dispatchHead = parent?.role === 'orchestrator' ? headOf($, await $.session.cwd()).catch(() => undefined) : undefined
    const started = await next(advice || subagentType !== e.subagentType ? rewritten : e)
    for (const n of advice?.notes ?? []) await note($, e.parentAgentId, n)
    const m = MARK.exec(e.prompt)
    if (m && started.agentId !== undefined) {
      const agentId = started.agentId
      await editRun($, m[1]!, r => ({ ...r, agentId: r.agentId ?? agentId }))
      return started
    }
    if (!isExpert(subagentType)) return started
    if (parent?.role === 'orchestrator') {
      if (started.agentId !== undefined) {
        const role = roleOf(subagentType)
        // The author's hand-back is linted against the dispatch's commit, so its own commits count.
        const head = await dispatchHead
        const expert = { agentId: started.agentId, role, ...advice?.fields, since: await $.clock.now(), ...(head ? { head } : {}) }
        await editRun($, parent.run.id, r => ({ ...r, experts: [...r.experts, expert], dispatched: { ...r.dispatched, [role]: (r.dispatched?.[role] ?? 0) + 1 } }))
        await refreshProgress($, parent.run.id)
      }
    } else if (started.deny === undefined) {
      await $.session.append({ ...(e.parentAgentId === undefined ? {} : { agentId: e.parentAgentId }), message: { type: 'user', content: [text(ROUTE_NOTE)] } })
    }
    return started
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (isDisabled()) return next(e)
    const live = await readRuns($)
    const w = whoIs(live, e.agentId)
    if (!w) {
      // a reproducer that handed back and answers again (a person can message it from the main session): its answer is recorded like its first
      for (const run of live) {
        const expert = run.returned?.find(x => x.agentId === e.agentId)
        if (expert && e.reason === 'answer') await recordConfirmation($, { run, role: expert.role, expert }, e)
      }
      return next(e)
    }
    if (w.role === 'orchestrator') {
      if (e.reason === 'answer') {
        const first = e.answer.split('\n').find(l => l.trim() !== '')?.trim() ?? ''
        if (!TERMINAL.test(first)) {
          await writeRuns($, runs => runs)
          return next(e)
        }
        // A hand-back while its own experts still run is held: the harness may run a foreground
        // dispatch in the background, and an expert that reports after the hand-back has nowhere to
        // go. The run stays registered, the orchestrator resumes when they report, and its next
        // status-word turn is the hand-back.
        // Held once: a second status-word turn is delivered, so an expert that never reports
        // cannot hold a run forever.
        if (w.run.experts.length > 0 && w.run.held === undefined) {
          await editRun($, w.run.id, r => ({ ...r, held: e.answer }))
          await note($, w.run.agentId, `your hand-back is held: ${w.run.experts.length} expert${w.run.experts.length === 1 ? ' is' : 's are'} still running (${w.run.experts.map(expertLabel).join(', ')}). You resume when ${w.run.experts.length === 1 ? 'it reports' : 'they report'}; read the report${w.run.experts.length === 1 ? '' : 's'}, finish the run, then hand back. While waiting, end a turn without a status word (${CONTRACT_REF}).`)
          return next(e)
        }
        await handBack($, w.run, e.answer)
      } else {
        await handBack($, w.run, `BLOCKED\nThe orchestrator's run ended by ${e.reason === 'aborted' ? 'an interruption' : e.reason === 'error' ? 'an API error' : 'a model refusal'} before it handed back; its state is under ${w.run.dir}/.`)
      }
    } else {
      // An expert that ends a turn with no status word and no report on disk is waiting on its own
      // background work (a spec run, a sub-step): it is still at work, so it stays counted and
      // nothing is read yet. A written report means it has finished, status word or not.
      const interim = e.reason === 'answer' && !TERMINAL.test(e.answer.split('\n').find(l => l.trim() !== '')?.trim() ?? '')
      if (interim && !(w.expert && (await ownReport($, w.expert)))) return next(e)
      // An expert's end: it leaves the run first, so a slow guard below can never keep it
      // counted; then the guards read its hand-back side by side, inside one budget.
      const runs = await editRun($, w.run.id, r => ({ ...r, experts: r.experts.filter(x => x.agentId !== e.agentId), ...(w.expert?.role === 'reproducer' ? { returned: [...(r.returned ?? []).filter(x => x.agentId !== e.agentId), w.expert] } : {}) }))
      const after = runs.find(r => r.id === w.run.id)
      // The last expert of a held run has reported. The harness does not reliably wake an
      // orchestrator whose turn already ended, so the held hand-back is delivered now, naming the
      // reports that arrived after it; a resume picks the run up from there.
      // A reproducer's verdict is recorded first, so the hand-back does not call its defect unconfirmed; a check that takes long is not waited for.
      const recording = e.reason === 'answer' ? recordConfirmation($, w, e) : undefined
      if (after?.held !== undefined && after.experts.length === 0 && recording)
        await Promise.race([recording.catch(() => undefined), new Promise<void>(done => void $.clock.after(20_000, () => done()))])
      if (after?.held !== undefined && after.experts.length === 0)
        await handBack($, after, `${after.held}\n\nNote: the experts still at work when this hand-back was written have since reported; read ${after.dir}/reports/ before resuming.`)
      await Promise.all([
        ...(e.reason === 'answer' ? [reviewReturn($, w, e), recordReceipt($, w, e), recording, complianceReturn($, w, e).catch(() => undefined)] : []),
        closeSelectorScope($, w, e),
        closeSessions($, w),
        recordFinished($, w, e),
      ])
    }
    return next(e)
  })

  registerBashJudge(on)
  registerLedger(on)
  registerSignoff(on)
  registerOutbound(on)
  registerReturnTracking(on)
  registerHygiene(on)
  registerComplianceNotes(on)
  registerSelector(on)
  registerReporting(on)
  registerProgress(on)
  registerPane(on)
}
