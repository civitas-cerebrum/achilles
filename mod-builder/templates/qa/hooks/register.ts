// /__MOD__ runs the continuous loop: the watcher as a background process (it outlives the session), and a claim
// check every 30 seconds that hands each claim to this session's agent, one at a time, until the CLI settles it.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { QaLoop } from '../types'

const loopAtom = atom({ plugin: '__MOD__', key: 'loop' } as const, { on: false }, { shape: 'loop-1' })
const TICK_MS = 30_000

type Daemon = { workspace: string; log: string; running: boolean; pid: number | null; started?: boolean }
type Claim = { stage: string; ticket: string; subtask?: string | null; reported?: string; resume?: boolean; event?: { id: string } }
type Next = Claim & { idle?: boolean; headsup?: string; reply?: string; notice?: string; key?: string }

let ticking = false
let workspace = ''

async function cli($: EngineInterface, args: string[], timeoutMs = 120_000) {
  try {
    return await $.process.run(['node', `${$.plugin.root}/scripts/${args[0]}`, ...args.slice(1)], { ...(workspace ? { cwd: workspace } : {}), timeoutMs })
  } catch (err) {
    return { exitCode: 127, stdout: '', stderr: (err as Error).message, isStdoutTruncated: false, isStderrTruncated: false }
  }
}
const qa = ($: EngineInterface, ...args: string[]) => cli($, ['qa.mjs', ...args])
const fail = (r: { stderr: string; stdout: string }) => (r.stderr || r.stdout).trim()

async function daemon($: EngineInterface, action: 'start' | 'stop' | 'status'): Promise<Daemon | string> {
  const r = await cli($, ['daemon.mjs', action], 20_000)
  if (r.exitCode !== 0) return fail(r)
  const d = JSON.parse(r.stdout) as Daemon
  workspace = d.workspace
  return d
}

const claimId = (c: Claim) => `${c.event?.id ?? c.ticket}:${c.stage}`
const label = (c: Claim) => `${c.subtask ?? c.reported ?? c.ticket} stage ${c.stage}`

function claimPrompt(c: Claim, raw: string): string {
  return [
    `__MOD__ claimed a stage${c.resume ? ' (resumed: it was in flight before)' : ''}:`,
    '```json', raw.trim(), '```',
    'Run it with the __MOD__ pickup skill, from "When `next` exits": the stage table, then `QA done` (or `QA track` for an ask claim).',
    'Do not start the watcher or `QA next --wait`: the /__MOD__ loop runs both and hands over the next claim once this one is settled.',
  ].join('\n')
}

// A heads-up, reply or PR notice is not a claim: it is shown to the agent once and nothing waits on it.
function noticePrompt(raw: string): string {
  return ['__MOD__ has a notice for the person (not a claim):', '```json', raw.trim(), '```',
    'Handle it with the __MOD__ pickup skill, section "Heads-ups and replies" (a PR notice: tell the person in one line; `/__MOD__ test <KEY>` claims it). Any answer goes through the post gate.',
    'Do not start the watcher or `QA next --wait`, and do not re-arm: the /__MOD__ loop runs both and hands over the next notice or claim by itself.'].join('\n')
}

async function show($: EngineInterface, l: QaLoop) {
  $.ui.status(l.on ? `__MOD__: ${l.label ? `working ${l.label}` : 'watching'}` : undefined)
}

async function tick($: EngineInterface) {
  const l = await read($, loopAtom)
  if (!l.on || ticking) return
  ticking = true
  try {
    const d = await daemon($, 'start')
    if (typeof d === 'string') {
      $.ui.toast(`__MOD__ watcher: ${d}`)
      return
    }
    if (l.claim) {
      // The agent is working a claim: wait until `done` or `track` clears it.
      const s = await qa($, 'status')
      if (s.exitCode !== 0) return
      if ((JSON.parse(s.stdout) as { current: unknown }).current) return
      await update($, loopAtom, x => ({ on: x.on }))
    }
    const n = await qa($, 'next')
    if (n.exitCode !== 0) {
      $.ui.toast(`__MOD__ next failed: ${fail(n).split('\n')[0]}`)
      return
    }
    const c = JSON.parse(n.stdout) as Next
    if (c.idle) return
    if (c.headsup || c.reply || c.notice) {
      $.ui.toast(`__MOD__: ${c.headsup ? `${c.key} entered test` : c.reply ? `reply on ${c.reply}` : `PR for ${c.key}`}`)
      await $.prompt.submit({ text: noticePrompt(n.stdout) })
      return
    }
    const next: QaLoop = { on: true, claim: claimId(c), label: label(c) }
    await update($, loopAtom, () => next)
    $.ui.toast(`__MOD__ claimed ${next.label}`)
    await $.prompt.submit({ text: claimPrompt(c, n.stdout) })
  } finally {
    ticking = false
    await show($, await read($, loopAtom))
  }
}

// /__MOD__ test <KEY>: the person names a ticket; it is claimed now and handed to this session like any claim.
async function testTicket($: EngineInterface, key: string): Promise<string> {
  if (!key) return 'Usage: /__MOD__ test <KEY>'
  const l = await read($, loopAtom)
  if (l.claim) return `__MOD__ is working ${l.label}; /__MOD__ test ${key} once it is settled.`
  if (!workspace) {
    const d = await daemon($, 'status')
    if (typeof d === 'string') return `__MOD__ could not find its workspace: ${d}`
  }
  const r = await qa($, 'test', key)
  if (r.exitCode !== 0) return `__MOD__ did not claim ${key}: ${fail(r)}`
  const c = JSON.parse(r.stdout) as Claim
  await update($, loopAtom, x => ({ on: x.on, claim: claimId(c), label: label(c) }))
  await show($, await read($, loopAtom))
  // Not awaited: the prompt starts its turn once the session is idle, which it cannot be while the
  // command or the tool call that brought us here is still running.
  void $.prompt.submit({ text: claimPrompt(c, r.stdout) }).catch(() => undefined)
  return `__MOD__ claimed ${label(c)} for a test on __MOD_SHARED_ENV__; it runs in this session now.`
}

async function start($: EngineInterface): Promise<string> {
  const doc = await qa($, 'doctor')
  const problems = doc.stdout.split('\n').filter(x => /FAILED|MISSING/.test(x))
  if (doc.exitCode !== 0 || problems.length) return `__MOD__ did not start:\n${problems.join('\n') || fail(doc)}\nSetup: ${$.plugin.root}/docs/setup.md`
  const d = await daemon($, 'start')
  if (typeof d === 'string') return `__MOD__ did not start the watcher: ${d}`
  await update($, loopAtom, l => ({ ...l, on: true }))
  void tick($)
  return [
    `__MOD__ is running. Watcher ${d.started ? 'started' : 'already running'} (pid ${d.pid}, log ${d.log}); it keeps reading the tracker and PRs after this session closes.`,
    'Claims are checked every 30 seconds and handed to this session one at a time. /__MOD__ stop ends both; /__MOD__ status shows where it is.',
  ].join('\n')
}

async function stop($: EngineInterface): Promise<string> {
  const l = await read($, loopAtom)
  await update($, loopAtom, () => ({ on: false }))
  const d = await daemon($, 'stop')
  await show($, { on: false })
  const watcher = typeof d === 'string' ? `the watcher: ${d}` : 'watcher stopped'
  return `__MOD__ stopped: ${watcher}.${l.claim ? ` ${l.label} is still claimed; the next /__MOD__ resumes it.` : ''}`
}

async function status($: EngineInterface): Promise<string> {
  const l = await read($, loopAtom)
  const d = await daemon($, 'status')
  const s = await qa($, 'status')
  const q = s.exitCode === 0 ? (JSON.parse(s.stdout) as { current: Claim | null; queued: number; lastPoll: string | null }) : null
  return [
    `loop       ${l.on ? 'on in this session' : 'off (/__MOD__ starts it)'}`,
    `watcher    ${typeof d === 'string' ? d : d.running ? `running, pid ${d.pid}, log ${d.log}` : 'not running'}`,
    `last poll  ${q?.lastPoll ?? 'unknown'}`,
    `claim      ${q?.current ? label(q.current) : 'none'}`,
    `queued     ${q ? `${q.queued} event(s)` : fail(s)}`,
  ].join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: '__MOD__', description: '__MOD_TITLE__: /__MOD__ starts the continuous QA loop (watcher + claims); /__MOD__ test <KEY> tests one ticket on __MOD_SHARED_ENV__ now; /__MOD__ stop; /__MOD__ status', argumentHint: '[test <KEY> | stop | status]' })
    await $.tool.register({ name: '__MOD_TOOL___start', description: 'Start the __MOD_TITLE__ loop: the background watcher and the claim check that hands each claim to this session. Same as /__MOD__.', inputSchema: { type: 'object', properties: {} }, isDeferred: false })
    await $.tool.register({ name: '__MOD_TOOL___test', description: 'Test one ticket on __MOD_SHARED_ENV__ now: __MOD__ claims it (outside the fence and its tracker triggers) and hands the claim to this session. Same as /__MOD__ test <KEY>. Use when the person asks to test a specific ticket.', inputSchema: { type: 'object', properties: { key: { type: 'string', description: 'The ticket key' } }, required: ['key'] }, isDeferred: false })
    $.clock.every(TICK_MS, () => void tick($).catch(() => undefined))
    await show($, await read($, loopAtom))
    return next(e)
  })

  on('command.run', { command: '__MOD__' }, async ($, e) => {
    const [first, second] = String(e.args ?? '').trim().split(/\s+/)
    const sub = first || 'start'
    if (sub === 'test') return { text: await testTicket($, second ?? '') }
    if (sub === 'stop') return { text: await stop($) }
    if (sub === 'status') return { text: await status($) }
    if (sub === 'start') return { text: await start($) }
    return { text: 'Usage: /__MOD__ [test <KEY> | stop | status]' }
  })

  on('tool.call', { tool: 'mcp____MOD______MOD_TOOL___start' }, async $ => ({ result: await start($) }))
  on('tool.call', { tool: 'mcp____MOD______MOD_TOOL___test' }, async ($, e) => ({ result: await testTicket($, String((e as unknown as { key: string }).key ?? '').trim()) }))
}
