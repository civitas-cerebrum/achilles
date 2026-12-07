// The QA stage between a PR being opened and ready for review. The developer's agent (or the developer, with
// /__DEV_COMMAND__) hands a PR over; a headless Claude session in the QA workspace runs Achilles on it; the verdict
// comes back to the developer's session, which posts nothing and keeps no test without their yes.
// The team's facts are in config/stage.json; the developer's own are the plugin's userConfig.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { StageConfig, StageReported, StageResult, StageRun } from '../types'
import {
  type Handover, type OpenPr, type TrackerIssue, COMMAND, PLUGIN, TITLE, TOOLS, answerPrompt, appUrlFor, askPrompt, brief, checkStage,
  envIds, envOf, following, myEnv, isDraftCreate, isPrCreate, isPrReady, keepPrompt, mergeReported, offerPrompt, outcomeText, parseArgs,
  parseResult, prRef, prsForTicket, readTicket, readyCheck, readyTarget, reportedJql, reportedText, setupPrompt, startPrompt, ticketOf,
} from './lib'

const PANE = '__DEV_MOD__'
const runsAtom = atom({ plugin: '__DEV_MOD__', key: 'runs' } as const, [], { shape: 'runs-1' })
const reportedAtom = atom({ plugin: '__DEV_MOD__', key: 'reported' } as const, [], { shape: 'reported-1' })
const LIVE: StageRun['status'][] = ['running', 'persisting']
type Options = { workspace: string; env: string; appUrl: string; testEmail: string; testPassword: string; trackerEmail: string; trackerToken: string }

let stage: StageConfig | undefined
let stageError = 'config/stage.json is not loaded yet'
let isChild = false
let isPolling = false
let isFollowing = false
let askedThisSession = false

async function loadStage($: EngineInterface) {
  try {
    const checked = checkStage(JSON.parse(String(await $.fs.read(`${$.plugin.root}/config/stage.json`))))
    if ('stage' in checked) stage = checked.stage
    else stageError = checked.error
  } catch (err) {
    stageError = `config/stage.json could not be read: ${(err as Error).message}`
  }
}

async function loadRuns($: EngineInterface): Promise<StageRun[]> {
  return ((await $.store.get('runs')) as StageRun[] | undefined) ?? []
}
async function saveRuns($: EngineInterface, fn: (runs: StageRun[]) => StageRun[]): Promise<StageRun[]> {
  const runs = fn(await loadRuns($)).slice(-50)
  await $.store.set('runs', runs)
  await update($, runsAtom, () => runs)
  return runs
}
const editRun = ($: EngineInterface, id: string, fn: (r: StageRun) => StageRun) =>
  saveRuns($, runs => runs.map(r => (r.id === id ? fn(r) : r)))

async function run($: EngineInterface, argv: string[], cwd?: string, timeoutMs = 30_000) {
  try {
    return await $.process.run(argv, { cwd, timeoutMs })
  } catch (err) {
    return { exitCode: 127, stdout: '', stderr: (err as Error).message, isStdoutTruncated: false, isStderrTruncated: false }
  }
}
const readText = async ($: EngineInterface, path: string) => ((await $.fs.exists(path)) ? String(await $.fs.read(path)) : undefined)

/** The QA workspace: the setting, or (when QA runs in the product repo) the session's repository. */
async function workspaceOf($: EngineInterface, o: Options, s: StageConfig, cwd?: string): Promise<string> {
  const home = (await $.env.get('HOME')) ?? ''
  const set = o.workspace.trim().replace(/^~(?=\/|$)/, home).replace(/\/$/, '')
  if (set || !s.workspace.inRepo) return set
  return (await run($, ['git', 'rev-parse', '--show-toplevel'], cwd ?? (await $.session.cwd()))).stdout.trim()
}

async function launch($: EngineInterface, o: Options, s: StageConfig, r: StageRun, prompt: string, mode: 'new' | 'resume'): Promise<string | undefined> {
  const ws = await workspaceOf($, o, s, r.devCwd)
  await $.fs.write(`${r.dir}/prompt.md`, prompt)
  const env: Record<string, string> = { QA_ENV: r.env, QA_APP_URL: appUrlFor(s, r.env, o) }
  if (envOf(s, r.env)?.needsAccount) {
    if (o.testEmail) env.QA_TEST_EMAIL = o.testEmail
    if (o.testPassword) env.QA_TEST_PASSWORD = o.testPassword
  }
  let started
  try {
    started = await $.process.run(['node', `${$.plugin.root}/scripts/launch.mjs`, ws, r.dir, r.sessionId, mode], { cwd: ws, env, timeoutMs: 20_000 })
  } catch (err) {
    return (err as Error).message
  }
  if (started.exitCode !== 0) return started.stderr.trim() || `launch exited ${started.exitCode}`
  const pid = Number(started.stdout.trim())
  await editRun($, r.id, x => ({ ...x, pid }))
  return undefined
}

async function handover($: EngineInterface, o: Options, s: StageConfig, h: Handover): Promise<string> {
  const devCwd = await $.session.cwd()
  const ws = await workspaceOf($, o, s, devCwd)
  if (!ws || !(await $.fs.exists(ws))) return `NEEDS_SETUP\nThe QA workspace is not set (workspace = "${o.workspace}"). Run /${COMMAND} setup.`
  const env = h.env ?? myEnv(s, o)
  const e = envOf(s, env)
  if (!e) return `NEEDS_SETUP\nenv "${env}" is not one of ${envIds(s).join(', ')}.`
  if (e.needsAccount && (!o.testEmail || !o.testPassword))
    return `NEEDS_SETUP\n${e.name} needs a test account: set its email and password in /config under ${PLUGIN}.`
  if (!appUrlFor(s, env, o)) return `NEEDS_SETUP\n${e.name} has no app URL: set appUrl in /config under ${PLUGIN}.`

  const view = await run($, ['gh', 'pr', 'view', ...(h.pr ? [h.pr] : []), '--json', 'number,url,headRefName,headRefOid,isDraft,title'], devCwd)
  if (view.exitCode !== 0) return `NEEDS_CONTEXT\nNo PR found ${h.pr ? `for "${h.pr}"` : 'for the current branch'}: ${view.stderr.trim()}`
  const p = JSON.parse(view.stdout) as { number: number; url: string; headRefName: string; headRefOid: string; isDraft: boolean; title: string }
  const repo = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(p.url)?.[1] ?? ''
  const pr = { repo, number: p.number, url: p.url, branch: p.headRefName, headSha: p.headRefOid, isDraft: p.isDraft, title: p.title }

  const branch = (await run($, ['git', 'branch', '--show-current'], devCwd)).stdout.trim()
  if (branch === pr.branch) {
    const head = (await run($, ['git', 'rev-parse', 'HEAD'], devCwd)).stdout.trim()
    if (head && head !== pr.headSha) return `NEEDS_CONTEXT\nThe local branch is at ${head.slice(0, 7)} but the PR head is ${pr.headSha.slice(0, 7)}: push first, so QA tests what reviewers will see.`
  }
  const ticket = ticketOf(s, h.ticket, pr.branch, pr.title)
  if (!ticket) return 'NEEDS_CONTEXT\nNo ticket key in the branch or the PR title: pass the ticket, whose acceptance criteria are the oracle.'
  if (!h.criteria?.trim()) return `NEEDS_CONTEXT\n${readTicket(s, ticket)}, and pass its acceptance criteria verbatim as criteria (the QA session has no ${s.tracker.label} access).`

  const runs = await loadRuns($)
  const live = runs.find(r => r.pr.url === pr.url && LIVE.includes(r.status))
  if (live) return `BLOCKED\nQA run ${live.id} is still working on ${prRef(pr)}; its outcome arrives on its own.`
  if (runs.some(r => r.pr.url === pr.url && r.pr.headSha === pr.headSha && r.result?.status === 'pass'))
    return `PASSED\nQA already passed on ${prRef(pr)} at ${pr.headSha.slice(0, 7)}; hand over again after the next push.`

  const id = `qs-${(await $.clock.now()).toString(36)}`
  const r: StageRun = {
    id, pr, ticket, env, risk: h.risk, out: h.out, criteria: h.criteria, summary: h.summary, devCwd, dir: `${ws}/.achilles/${PLUGIN}/${id}`,
    sessionId: crypto.randomUUID(), status: 'running', startedAt: await $.clock.now(),
  }
  const made = await run($, ['mkdir', '-p', r.dir])
  if (made.exitCode !== 0) return `BLOCKED\nCould not create ${r.dir}: ${made.stderr.trim()}`
  await $.fs.write(`${r.dir}/brief.md`, brief(r, s, appUrlFor(s, env, o)))
  await saveRuns($, rs => [...rs, r])
  const failed = await launch($, o, s, r, startPrompt(r, s), 'new')
  if (failed) {
    await editRun($, id, x => ({ ...x, status: 'error', error: failed, delivered: true }))
    return `BLOCKED\nThe QA session did not start: ${failed}`
  }
  void $.ui.open({ id: PANE, title: TITLE })
  return [
    `RUNNING ${id}`,
    `QA took over ${prRef(pr)} (${ticket}) at ${pr.headSha.slice(0, 7)} on ${e.name}${pr.isDraft || !s.handover.requireDraft ? '' : ' (the PR is no longer a draft: QA came late)'}.`,
    `It runs in the background; the outcome arrives as a message of its own, and /${COMMAND} shows progress. Keep working.`,
    ...(s.workspace.note.trim() ? [s.workspace.note.trim()] : []),
  ].join('\n')
}

async function resume($: EngineInterface, o: Options, s: StageConfig, id: string, kind: 'answer' | 'keep', payload: string | string[]): Promise<string> {
  const r = (await loadRuns($)).find(x => x.id === id)
  if (!r) return `NEEDS_CONTEXT\nNo QA run ${id}. /${COMMAND} status lists them.`
  if (kind === 'answer' && r.status !== 'needs-context') return `BLOCKED\nRun ${id} is ${r.status}, not waiting for answers.`
  if (kind === 'keep') {
    if (r.status !== 'pass' && r.status !== 'fail') return `BLOCKED\nRun ${id} is ${r.status}; scenarios are kept after a pass or fail.`
    const known = new Set((r.result?.scenarios ?? []).map(x => x.id))
    const unknown = (payload as string[]).filter(x => !known.has(x))
    if (unknown.length) return `NEEDS_CONTEXT\nRun ${id} has no scenario ${unknown.join(', ')}; it has ${[...known].join(', ') || 'none'}.`
  }
  if ((await readText($, `${r.dir}/result.json`)) !== undefined) await run($, ['mv', `${r.dir}/result.json`, `${r.dir}/result-${await $.clock.now()}.json`])
  const status = kind === 'answer' ? 'running' : 'persisting'
  await editRun($, id, x => ({ ...x, status, delivered: false, ...(kind === 'keep' ? { kept: payload as string[] } : {}) }))
  const prompt = kind === 'answer' ? answerPrompt(r, s, payload as string) : keepPrompt(r, payload as string[], s)
  const failed = await launch($, o, s, r, prompt, 'resume')
  if (failed) {
    await editRun($, id, x => ({ ...x, status: 'error', error: failed, delivered: true }))
    return `BLOCKED\nThe QA session did not resume: ${failed}`
  }
  return kind === 'answer'
    ? `RUNNING ${id}\nAchilles resumes with the answers; the outcome arrives on its own.`
    : `RUNNING ${id}\nKeeping ${(payload as string[]).join(', ') || 'none'}; the rest is discarded. The specs stay uncommitted in the QA workspace.`
}

async function loadReported($: EngineInterface): Promise<StageReported[]> {
  return ((await $.store.get('reported')) as StageReported[] | undefined) ?? []
}
async function saveReported($: EngineInterface, list: StageReported[]) {
  await $.store.set('reported', list)
  await update($, reportedAtom, () => list)
}

const trackerReady = (o: Options, s: StageConfig) => following(s).on && Boolean(o.trackerEmail?.trim() && o.trackerToken?.trim())

/** One tracker REST read with the developer's own token; the tracker's own error comes back as it was. */
async function tracker($: EngineInterface, o: Options, s: StageConfig, path: string): Promise<unknown> {
  const res = await $.http.fetch(`https://${s.tracker.site}/rest/api/3${path}`, {
    headers: { Authorization: `Basic ${btoa(`${o.trackerEmail.trim()}:${o.trackerToken.trim()}`)}`, Accept: 'application/json' },
  })
  if (!res.ok) throw new Error(`${s.tracker.label} GET ${path.split('?')[0]} answered ${res.status}: ${res.text.slice(0, 300)}`)
  return JSON.parse(res.text)
}

// Tickets the developer reported: asked about once per session while unanswered; on yes, each new head commit of
// an open PR that names the ticket or its subtasks is offered to the developer's agent for a handover.
// A prompt from this mod starts a turn of its own once the session is idle. Awaiting that inside a
// hook the session is waiting on (the typed command, a tool call) never returns: the session cannot
// go idle while the hook runs. So a hook queues the prompt and returns; only the command itself,
// typed by the person, submits with consent, which resolves as the prompt is queued.
function queue($: EngineInterface, text: string) {
  void $.prompt.submit({ text }).catch(() => undefined)
}

async function follow($: EngineInterface, o: Options, s: StageConfig) {
  if (isChild || isFollowing || !trackerReady(o, s)) return
  isFollowing = true
  try {
    const q = new URLSearchParams({ jql: reportedJql(s), fields: 'summary,status,issuetype,parent,subtasks', maxResults: '100' })
    const found = (await tracker($, o, s, `/search/jql?${q}`)) as { issues?: TrackerIssue[] }
    const { list, fresh } = mergeReported(await loadReported($), found.issues ?? [])
    const ask = (askedThisSession ? fresh : list).filter(t => !t.answer)
    const now = await $.clock.now()
    const marked = list.map(t => (ask.includes(t) ? { ...t, askedAt: now } : t))
    await saveReported($, marked)
    if (ask.length) {
      askedThisSession = true
      await $.ui.notify(`${ask.length} ticket${ask.length === 1 ? '' : 's'} you reported: test ${ask.length === 1 ? 'it' : 'them'}?`, { title: TITLE }).catch(() => undefined)
      queue($, askPrompt(s, ask))
    }

    const followed = marked.filter(t => t.answer === 'yes')
    if (!followed.length) return
    const prs: OpenPr[] = []
    for (const repo of s.code.repos) {
      const listed = await run($, ['gh', 'pr', 'list', '--repo', repo, '--state', 'open', '--limit', '200', '--json', 'url,number,title,headRefName,headRefOid,isDraft'], undefined, 60_000)
      if (listed.exitCode === 0) prs.push(...(JSON.parse(listed.stdout) as OpenPr[]))
    }
    const runs = await loadRuns($)
    let offered = marked
    for (const t of followed) {
      for (const pr of prsForTicket(s, t, prs)) {
        if (t.offered?.[pr.url] === pr.headRefOid) continue
        offered = offered.map(x => (x.key === t.key ? { ...x, offered: { ...x.offered, [pr.url]: pr.headRefOid } } : x))
        if (runs.some(r => r.pr.url === pr.url && r.pr.headSha === pr.headRefOid)) continue
        queue($, offerPrompt(s, t, pr))
      }
    }
    if (offered !== marked) await saveReported($, offered)
  } catch (err) {
    $.ui.status(`${TITLE}: following reported tickets failed: ${(err as Error).message.slice(0, 120)}`)
  } finally {
    isFollowing = false
  }
}

async function track($: EngineInterface, o: Options, s: StageConfig, key: string, answer: 'yes' | 'no'): Promise<string> {
  const f = following(s)
  if (!f.on) return f.why
  const list = await loadReported($)
  if (!list.some(t => t.key === key)) return `NEEDS_CONTEXT\n${key} is not an open ticket you reported (as last read from ${s.tracker.label}). /${COMMAND} reported lists them.`
  await saveReported($, list.map(t => (t.key === key ? { ...t, answer } : t)))
  if (answer === 'yes') void follow($, o, s)
  return answer === 'yes'
    ? `QA follows ${key}: each open PR that works on it (or its subtasks) is offered for a handover, on every new commit.`
    : `QA leaves ${key} alone. /${COMMAND} track ${key} yes changes that.`
}

async function isAlive($: EngineInterface, pid?: number) {
  return pid !== undefined && (await run($, ['kill', '-0', String(pid)])).exitCode === 0
}

async function deliver($: EngineInterface, r: StageRun) {
  await editRun($, r.id, x => ({ ...x, delivered: true }))
  const commentFile = `${r.dir}/comment.md`
  await $.ui.notify(`${prRef(r.pr)} ${r.ticket}: ${r.result?.status ?? r.status}`, { title: TITLE }).catch(() => undefined)
  await $.prompt.submit({ text: `${PLUGIN}:\n${outcomeText(r, commentFile)}` })
}

async function poll($: EngineInterface) {
  if (isPolling) return
  isPolling = true
  try {
    const cwd = await $.session.cwd()
    for (const r of await loadRuns($)) {
      if (r.devCwd !== cwd) continue
      if (!LIVE.includes(r.status)) {
        if (!r.delivered && r.status !== 'done') await deliver($, r)
        continue
      }
      if (r.status === 'persisting') {
        if ((await readText($, `${r.dir}/persist.json`)) !== undefined) {
          const [x] = (await editRun($, r.id, y => ({ ...y, status: 'done', delivered: true }))).filter(y => y.id === r.id)
          await $.prompt.submit({ text: `${PLUGIN}: run ${r.id} kept ${x?.kept?.join(', ') || 'no scenarios'} in the QA workspace (uncommitted) and discarded the rest. Tell the developer in one line.` })
        } else if (!(await isAlive($, r.pid))) {
          await editRun($, r.id, y => ({ ...y, status: 'error', error: 'the QA session ended before it recorded which scenarios it kept' }))
        }
        continue
      }
      const result: StageResult | undefined = parseResult((await readText($, `${r.dir}/result.json`)) ?? '')
      if (result) {
        if (result.comment) await $.fs.write(`${r.dir}/comment.md`, result.comment)
        const [x] = (await editRun($, r.id, y => ({ ...y, status: result.status, result, endedAt: Date.now() }))).filter(y => y.id === r.id)
        if (x) await deliver($, x)
      } else if (!(await isAlive($, r.pid))) {
        const log = ((await readText($, `${r.dir}/err.log`)) ?? '').trim().slice(-400)
        const [x] = (await editRun($, r.id, y => ({ ...y, status: 'error', endedAt: Date.now(), error: log || 'the QA session exited without writing result.json' }))).filter(y => y.id === r.id)
        if (x) await deliver($, x)
      }
    }
  } finally {
    isPolling = false
  }
}

async function doctor($: EngineInterface, o: Options, s: StageConfig): Promise<string> {
  const lines: string[] = []
  const ok = (good: boolean, what: string, fix = '') => lines.push(`${good ? 'OK     ' : 'MISSING'} ${what}${good || !fix ? '' : `: ${fix}`}`)
  const version = (await run($, ['claude', '--version'])).stdout.trim()
  ok(version !== '', `Claude Code ${version}`, 'claude is not on PATH')
  const plugins = (await run($, ['claude', 'plugin', 'list'], undefined, 60_000)).stdout
  ok(/achilles@\S+[\s\S]*?Status:\s*✔ enabled/.test(plugins.split('❯').find(b => b.includes('achilles@')) ?? ''), 'Achilles plugin enabled', 'claude plugin install achilles@achilles --scope user')
  ok((await run($, ['gh', 'auth', 'status'])).exitCode === 0, 'gh signed in', 'gh auth login')
  for (const repo of s.code.repos)
    ok((await run($, ['gh', 'repo', 'view', repo, '--json', 'name'])).exitCode === 0, `gh reads ${repo}`, 'ask for access')
  const ws = await workspaceOf($, o, s)
  const hasWs = ws !== '' && (await $.fs.exists(ws))
  ok(hasWs, `QA workspace ${ws || '(not set)'}`, s.workspace.setup?.trim() || 'set workspace in /config')
  if (hasWs) {
    ok((await $.fs.list(ws)).some(e => /^playwright\.config\.[cm]?[jt]s$/.test(e.name)), 'playwright config in the workspace')
    ok(await $.fs.exists(`${ws}/node_modules`), 'dependencies installed', `npm ci in ${ws}`)
    ok((await run($, ['git', 'check-ignore', '-q', `.achilles/${PLUGIN}`], ws)).exitCode === 0, '.achilles/ is git-ignored there', 'add .achilles/ to its .gitignore')
  }
  const env = envOf(s, myEnv(s, o))
  ok(env !== undefined, `env ${myEnv(s, o)}`, `one of ${envIds(s).join(', ')}`)
  if (env) {
    const url = appUrlFor(s, env.id, o)
    const code = url ? (await run($, ['curl', '-sk', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '8', url], undefined, 15_000)).stdout.trim() : ''
    ok(/^[23]\d\d$/.test(code), `app answers at ${url || '(no URL)'} (${code || 'no answer'})`, [`start ${env.name} with the PR build (${env.description})`, ...env.notes].join('. '))
    if (env.needsAccount) {
      ok(o.testEmail !== '', 'test account email', 'set it in /config')
      ok(o.testPassword !== '', 'test account password (not shown)', 'set it in /config')
    }
  }
  const f = following(s)
  if (!f.on) lines.push(`OFF     ${f.why}`)
  else if (trackerReady(o, s)) {
    const me = await tracker($, o, s, '/myself').then(m => (m as { displayName?: string }).displayName ?? '?', (err: Error) => `FAILED ${err.message}`)
    ok(!me.startsWith('FAILED'), `${s.tracker.label} token for tickets you reported (${me})`, 'check trackerEmail and trackerToken in /config')
  } else lines.push(`OFF     following tickets you reported: set trackerEmail and trackerToken in /config (or run the onboarding script)`)
  if (s.tracker.kind === 'jira')
    lines.push(`CHECK   the ${s.tracker.label} connector in Claude Code reads ${s.tracker.project ?? 'your'} tickets (your agent reads acceptance criteria through it before a handover)`)
  return lines.join('\n')
}

async function status($: EngineInterface): Promise<string> {
  const runs = await loadRuns($)
  if (!runs.length) return 'No QA runs yet.'
  return runs.slice(-10).reverse().map(r => `${r.id}  ${prRef(r.pr)}  ${r.ticket}  ${r.pr.headSha.slice(0, 7)}  ${r.result?.status ?? r.status}`).join('\n')
}

const FIELDS = ['workspace', 'env', 'appUrl', 'testEmail'] as const

export const register: Register = (on, options) => {
  const o: Options = { workspace: '', env: '', appUrl: '', testEmail: '', testPassword: '', trackerEmail: '', trackerToken: '', ...(options as Partial<Options>) }
  const need = (fn: (s: StageConfig) => Promise<string>) => (stage ? fn(stage) : Promise.resolve(`BLOCKED\n${stageError}`))

  on('session.start', async ($, e, next) => {
    isChild = (await $.env.get('__DEV_MOD_ENV___CHILD')) === '1'
    if (isChild) return next(e)
    await loadStage($)
    const envs = stage ? envIds(stage).join('|') : '…'
    await $.command.register({ name: COMMAND, description: `${TITLE}: /${COMMAND} opens the pane; /${COMMAND} [PR] [--ticket KEY] [--env ${envs}] [--risk "…"] [--out "…"] hands a PR over; /${COMMAND} setup; /${COMMAND} answer <id> <text>; /${COMMAND} keep <id> <ids|none>; /${COMMAND} status; /${COMMAND} reported; /${COMMAND} track <KEY> yes|no`, argumentHint: '[PR] [--ticket KEY] [--env …] [--risk "…"] [--out "…"] | setup | status | answer | keep | reported | track' })
    if (!stage) {
      $.ui.status(`${TITLE}: ${stageError}`)
      return next(e)
    }
    const s = stage
    const label = s.tracker.label
    await saveRuns($, rs => rs)
    const handoverProps = {
      pr: { type: 'string', description: 'PR number or URL; the current branch\'s PR when left out.' },
      ticket: { type: 'string', description: 'Ticket key; read from the branch or PR title when left out.' },
      env: { type: 'string', enum: envIds(s), description: `Where the PR build runs (${s.envs.map(x => `${x.id}: ${x.name}`).join('; ')}); the developer's setting when left out.` },
      risk: { type: 'string', description: 'Areas the developer is unsure about.' },
      out: { type: 'string', description: 'What not to test.' },
      criteria: { type: 'string', description: `The ticket's acceptance criteria, verbatim${s.tracker.kind === 'jira' ? `, read through the ${label} connector` : ', as the developer gives them'}. Required: the QA session has no ${label} access.` },
      summary: { type: 'string', description: 'The ticket\'s title and, in a few lines, its description.' },
    }
    await $.tool.register({ name: '__DEV_MOD_TOOL___handover', description: `Hand a ${s.handover.requireDraft ? 'draft ' : ''}PR over to the QA stage, after it is pushed and before it is marked ready for review. Returns at once; the outcome arrives as a message of its own.`, inputSchema: { type: 'object', properties: handoverProps, required: ['criteria'] }, isDeferred: false })
    await $.tool.register({ name: '__DEV_MOD_TOOL___answer', description: 'Answer the questions a QA run asked (needs-context), with the developer\'s words.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, answers: { type: 'string' } }, required: ['id', 'answers'] }, isDeferred: false })
    await $.tool.register({ name: '__DEV_MOD_TOOL___keep', description: 'Record the developer\'s call on which scenarios of a finished QA run stay in the test suite; an empty list discards all.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, keep: { type: 'array', items: { type: 'string' } } }, required: ['id', 'keep'] }, isDeferred: false })
    if (following(s).on)
      await $.tool.register({ name: '__DEV_MOD_TOOL___track', description: 'Record the developer\'s answer for a ticket they reported: yes, QA follows it (each PR that works on it is offered for a handover); no, it is left alone.', inputSchema: { type: 'object', properties: { key: { type: 'string', description: 'Ticket key' }, answer: { type: 'string', enum: ['yes', 'no'] } }, required: ['key', 'answer'] }, isDeferred: false })
    await $.tool.register({ name: '__DEV_MOD_TOOL___status', description: 'List the QA stage runs and their state.', inputSchema: { type: 'object', properties: {} } })
    await $.tool.register({ name: '__DEV_MOD_TOOL___doctor', description: 'Check the QA stage prerequisites on this machine.', inputSchema: { type: 'object', properties: {} } })
    await $.tool.register({ name: '__DEV_MOD_TOOL___configure', description: 'Save one QA stage setting the developer gave (never a password or token).', inputSchema: { type: 'object', properties: { field: { type: 'string', enum: [...FIELDS] }, value: { type: 'string' } }, required: ['field', 'value'] } })
    $.clock.every(20_000, () => void poll($).catch(() => undefined))
    if (following(s).on) {
      void loadReported($).then(l => update($, reportedAtom, () => l))
      $.clock.every(Math.max(1, s.poll.minutes) * 60_000, () => void follow($, o, s))
      void $.clock.sleep(30_000).then(() => follow($, o, s))
    }
    return next(e)
  })

  on('tool.call', { tool: 'mcp____DEV_MOD______DEV_MOD_TOOL___handover' }, async ($, e) => {
    const h = e as unknown as Handover
    return { result: await need(s => handover($, o, s, { pr: h.pr, ticket: h.ticket, env: h.env, risk: h.risk, out: h.out, criteria: h.criteria, summary: h.summary })) }
  }).catch(($, e, next) => (next.called ? next(e) : { result: `BLOCKED\nThe handover failed: ${next.error?.message ?? 'unknown error'}` }))
  on('tool.call', { tool: 'mcp____DEV_MOD______DEV_MOD_TOOL___answer' }, async ($, e) => {
    const a = e as unknown as { id: string; answers: string }
    return { result: await need(s => resume($, o, s, a.id, 'answer', a.answers)) }
  })
  on('tool.call', { tool: 'mcp____DEV_MOD______DEV_MOD_TOOL___keep' }, async ($, e) => {
    const k = e as unknown as { id: string; keep: string[] }
    return { result: await need(s => resume($, o, s, k.id, 'keep', k.keep ?? [])) }
  })
  on('tool.call', { tool: 'mcp____DEV_MOD______DEV_MOD_TOOL___track' }, async ($, e) => {
    const t = e as unknown as { key: string; answer: 'yes' | 'no' }
    return { result: await need(s => track($, o, s, String(t.key).toUpperCase(), t.answer)) }
  })
  on('tool.call', { tool: 'mcp____DEV_MOD______DEV_MOD_TOOL___status' }, async $ => ({ result: await status($) }))
  on('tool.call', { tool: 'mcp____DEV_MOD______DEV_MOD_TOOL___doctor' }, async $ => ({ result: await need(s => doctor($, o, s)) }))
  on('tool.call', { tool: 'mcp____DEV_MOD______DEV_MOD_TOOL___configure' }, async ($, e) => {
    const c = e as unknown as { field: string; value: string }
    if (!(FIELDS as readonly string[]).includes(c.field)) return { result: `Only ${FIELDS.join(', ')} are set here; passwords and tokens are set in /config.` }
    const set = await $.config.set({ key: `${PLUGIN}.${c.field}`, value: c.value })
    return { result: set.deny ? `Not saved: ${set.deny}` : `Saved ${c.field}.` }
  })

  on('command.run', { command: '__DEV_COMMAND__' }, async ($, e) => {
    if (!stage) return { text: stageError }
    const s = stage
    const p = parseArgs(e.args, s)
    switch (p.sub) {
      case 'pane':
        await $.ui.open({ id: PANE, title: TITLE })
        return { text: `${TITLE} pane opened.` }
      case 'status':
        return { text: await status($) }
      case 'reported': {
        const f = following(s)
        if (!f.on) return { text: f.why }
        if (!trackerReady(o, s)) return { text: `Following tickets you reported needs trackerEmail and trackerToken (your ${s.tracker.label} email and API token) in /config, or the onboarding script.` }
        await follow($, o, s)
        return { text: reportedText(s, await loadReported($)) }
      }
      case 'track':
        return { text: await track($, o, s, p.key, p.answer) }
      case 'setup': {
        const current: Record<string, string> = { workspace: o.workspace || (s.workspace.inRepo ? '(not set: this repository)' : '(not set)'), env: myEnv(s, o), appUrl: o.appUrl || `(the env's default: ${envOf(s, myEnv(s, o))?.appUrl || 'none'})`, testEmail: o.testEmail || '(not set)', testPassword: o.testPassword ? '(set)' : '(not set)' }
        if (following(s).on) Object.assign(current, { trackerEmail: o.trackerEmail || '(not set)', trackerToken: o.trackerToken ? '(set)' : '(not set)' })
        await $.prompt.submit({ text: setupPrompt($.plugin.root, current, s), consent: `Typed /${COMMAND} setup` })
        return { text: `${TITLE} setup started.` }
      }
      case 'answer':
        return { text: await resume($, o, s, p.id, 'answer', p.text) }
      case 'keep':
        return { text: await resume($, o, s, p.id, 'keep', p.keep) }
      case 'error':
        return { text: p.message }
      case 'handover': {
        // The person's command goes through their agent, which reads the ticket's criteria and calls the tool.
        const h = p.handover
        const fields = Object.entries(h).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${v}`).join('; ')
        await $.prompt.submit({ text: `${PLUGIN}: the developer typed /${COMMAND}${fields ? ` (${fields})` : ''}. Find the ticket (${h.ticket ?? 'the ticket key in the branch or PR title'}), ${readTicket(s, h.ticket ?? 'it')}, and call the ${TOOLS.handover} tool with these fields plus criteria (its acceptance criteria, verbatim) and summary (its title and a few lines of description).`, consent: `Typed /${COMMAND}` })
        return { text: 'Handing over: reading the ticket first.' }
      }
    }
  })

  // The convention's two edges in any session: a new PR is reminded to hand over; a PR marked ready
  // without a QA pass on its head commit is warned about, never blocked.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const cmd = e.command
    const s = stage
    if (isChild || !s || !(isPrCreate(cmd) || (s.handover.readyWarning && isPrReady(cmd)))) return next(e)
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError === true) return ran
    const say = (text: string) =>
      $.session.append({ ...(e.agentId === undefined ? {} : { agentId: e.agentId }), message: { type: 'user', content: [{ type: 'text', text: `${PLUGIN}: ${text}` }] } }).catch(() => undefined)
    if (isPrCreate(cmd)) {
      await say(`a PR was opened. Hand it over to QA with the ${TOOLS.handover} tool (PR, ticket, criteria, env, risk, out) before it is marked ready for review.${!s.handover.requireDraft || isDraftCreate(cmd) ? '' : ' It was not opened as a draft; the convention is a draft PR until QA passes.'}`)
      return ran
    }
    const target = readyTarget(cmd)
    const repo = /(?:--repo|-R)\s+(\S+)/.exec(cmd)?.[1]
    const view = await run($, ['gh', 'pr', 'view', ...(target ? [target] : []), ...(repo ? ['--repo', repo] : []), '--json', 'url,headRefOid'], await $.session.cwd())
    if (view.exitCode !== 0) return ran
    const p = JSON.parse(view.stdout) as { url: string; headRefOid: string }
    const check = readyCheck(await loadRuns($), p.url, p.headRefOid)
    if (!check.ok) {
      $.ui.toast(`Marked ready without a QA pass: ${check.reason}`)
      await say(`this PR was marked ready for review without a QA pass on its head commit (${check.reason}). Tell the developer; if they want QA, hand it over with the ${TOOLS.handover} tool.`)
    }
    return ran
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const runs = (await read($, runsAtom)).slice().reverse()
    const reported = await read($, reportedAtom)
    const color = (s: string) => (s === 'pass' ? 'green' : s === 'fail' || s === 'error' ? 'red' : s === 'blocked' || s === 'needs-context' ? 'yellow' : undefined)
    const room = Math.max(1, (e.viewport?.rows ?? 24) - 4)
    const note = stage?.workspace.note.trim()
    return (
      <Box flexDirection="column">
        {!stage && <Text color="red">{stageError}</Text>}
        {runs.length === 0 && <Text dimColor>No handovers yet. /{COMMAND} [PR] hands the current PR over.</Text>}
        {runs.slice(0, room).map(r => {
          const s = r.result?.status ?? r.status
          return (
            <Text>
              <Text color={color(s)}>{s.padEnd(13)}</Text> {prRef(r.pr)} {r.ticket} {r.pr.headSha.slice(0, 7)} <Text dimColor>{r.id}</Text>
            </Text>
          )
        })}
        {reported.length > 0 && <Text bold>Reported by you</Text>}
        {reported.slice(0, 8).map(t => (
          <Text>
            <Text color={t.answer === 'yes' ? 'green' : t.answer === 'no' ? undefined : 'yellow'}>{(t.answer === 'yes' ? 'following' : t.answer === 'no' ? 'left alone' : 'answer?').padEnd(13)}</Text> {t.key} <Text dimColor>{t.status} · {t.summary.slice(0, 60)}</Text>
          </Text>
        ))}
        {note && <Text dimColor>{note}</Text>}
      </Box>
    )
  })
}
