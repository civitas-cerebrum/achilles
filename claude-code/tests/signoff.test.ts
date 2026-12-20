import type { Engine as EngineInterface } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { receiptProblems, videoOptOut } from '../hooks/signoff'
import { ROOT, START, ended, engine, notes, spawnExpert, startRun, type Harness } from './harness'

// Converted from the 0.2.x specs 69 (adversarial-verification receipt) and 70 (evidence bundle and
// its credential scan). A missing, incomplete, stale or hand-written receipt and a missing bundle
// are notes now; the one refusal is a bundle whose HAR or console log holds a live credential.

const RECEIPT_DIR = `${ROOT}/.achilles/adversarial-verification`
const EVI = `${ROOT}/apps/web/tests/evidence`
const GREEN = { negativeControl: { failed: 5, passed: 1, skipped: 0 }, review: { reviewer: 'probe reports', uiReviewed: true, coverageSufficient: true, scores: { R1: 3, R2: 2, R3: 2, R4: 2, R5: 2, R6: 2 }, total: 13 } }
const tracker = (agentId: string, state: unknown, id = 'ABC-1', tool = 'mcp__linear__save_issue') => ({ tool, state, id, agentId })

function bundle(h: Harness, name: string, extra: Record<string, string> = {}, mp4 = true) {
  h.write(`${EVI}/${name}/summary.md`, '# Companion-mode evidence\n')
  h.write(`${EVI}/${name}/screenshots/01.png`, 'png')
  if (mp4) h.write(`${EVI}/${name}/video.mp4`, 'mp4')
  // achilles-video's manifest beside it, its closing card stating the run's verdict
  if (mp4) h.write(`${EVI}/${name}/video.json`, JSON.stringify({ closing: { expected: 'e', actual: 'a', verdict: 'passed' } }))
  for (const [k, v] of Object.entries(extra)) h.write(`${EVI}/${name}/${k}`, v)
}

async function setup($: EngineInterface, h: Harness) {
  h.procs.push(argv => (argv.includes('--git-common-dir') ? `${ROOT}/.git\n` : argv.includes('--abbrev-ref') ? 'feat/widget-toggle\n' : undefined))
  h.write(`${ROOT}/tests/a.spec.ts`, "test('x', () => {})", 1_600_000_000_000)
  await $.session.start(START)
  const orchestrator = await startRun($, h)
  return { orchestrator }
}

/** A reviewer reports the receipt fields; the adapter records them at its turn end. */
async function review($: EngineInterface, h: Harness, orchestrator: string, receipt: unknown) {
  const reviewer = await spawnExpert($, h, 'reviewer', orchestrator, 'Read `.achilles/runs/x/briefs/probe.md` first; write your report to `.achilles/runs/x/reports/probe.md`.')
  await $.tool.call({ tool: 'Skill', skill: 'achilles:review', agentId: reviewer } as never)
  h.write(`${ROOT}/.achilles/runs/x/reports/probe.md`, `# Probe report\n\n\`\`\`json\n${JSON.stringify(receipt)}\n\`\`\`\n`)
  await $.turn.complete(ended(reviewer, 'DONE\nReceipt fields in the report.'))
}

test('a reviewer’s reported receipt fields are recorded by the adapter; a green, fresh receipt with a bundle signs off in silence', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await review($, h, orchestrator, { ticket: 'ABC-1', ...GREEN })
  const receipt = JSON.parse(h.files.get(`${RECEIPT_DIR}/ABC-1.json`) ?? '{}')
  expect(receipt.review.uiReviewed).toBe(true)
  expect(receipt.recordedBy[0].agentId).toBe('reviewer-2')
  bundle(h, 'abc-1-widget-toggle-20260812-150715')
  expect((await $.tool.call(tracker(orchestrator, 'Done') as never)).deny).toBeUndefined()
  expect(notes(session, orchestrator)).toEqual([])
  // A second reviewer's fields merge into the same receipt.
  await review($, h, orchestrator, { ticket: 'ABC-1', review: { scores: { R7: 3 } } })
  expect(JSON.parse(h.files.get(`${RECEIPT_DIR}/ABC-1.json`)!).review.scores).toEqual({ ...GREEN.review.scores, R7: 3 })
})

test('sign-off without a receipt, with a hand-written, incomplete or stale one, or without a bundle is a note; the call goes through', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const last = () => notes(session, orchestrator).at(-1) ?? ''
  const signOff = async (state = 'Done', id = 'ABC-1') => {
    const n = notes(session, orchestrator).length
    expect((await $.tool.call(tracker(orchestrator, state, id) as never)).deny).toBeUndefined()
    return notes(session, orchestrator).length > n ? last() : ''
  }
  const none = await signOff()
  expect(none).toContain('no sign-off receipt')
  expect(none).toContain('no evidence bundle for ABC-1')
  expect(none).toContain('One ticket, one run of the verify-change workflow')
  expect(await signOff('Completed')).toContain('no sign-off receipt')
  expect(await signOff({ name: 'Resolved' } as never)).toContain('no sign-off receipt')

  bundle(h, 'abc-1-widget-toggle-20260812-150715')
  h.write(`${RECEIPT_DIR}/ABC-1.json`, JSON.stringify({ ticket: 'ABC-1', ...GREEN }))
  expect(await signOff()).toContain('was not recorded by the adapter')

  await review($, h, orchestrator, { ticket: 'ABC-1', ...GREEN, review: { ...GREEN.review, uiReviewed: false, coverageSufficient: false, scores: { R1: 0 } } })
  const partial = await signOff()
  expect(partial).toContain('did not review the UI')
  expect(partial).toContain('did not conclude the coverage is sufficient')
  expect(partial).toContain('R1 scored 0')

  await review($, h, orchestrator, { ticket: 'ABC-1', ...GREEN })
  expect(await signOff()).toBe('')
  h.write(`${ROOT}/tests/a.spec.ts`, "test('y', () => {})", 1_800_000_000_000)
  expect(await signOff()).toContain('OLDER than the most recently edited spec')
  h.write(`${RECEIPT_DIR}/ABC-1.json`, `${h.files.get(`${RECEIPT_DIR}/ABC-1.json`)} `, 1_900_000_000_000)
  expect(await signOff()).toContain('changed after the adapter recorded it')
})

test('only completing transitions and verdict-shaped comments are sign-off; reads, other states and non-QA closures say nothing', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  for (const state of ['In Progress', 'QA Testing', 'Backlog', "Closed - Won't Do", 'Closed - Duplicate', 'Cancelled', 'Resolved - Invalid'])
    await $.tool.call(tracker(orchestrator, state) as never)
  await $.tool.call({ tool: 'mcp__linear__get_issue', id: 'ABC-1', agentId: orchestrator } as never)
  await $.tool.call({ tool: 'mcp__slack__send_message', text: 'shipped', agentId: orchestrator } as never)
  await $.tool.call({ tool: 'mcp__linear__save_comment', body: 'rebased onto main, retriggering CI', id: 'ABC-1', agentId: orchestrator } as never)
  expect(notes(session, orchestrator)).toEqual([])
  await $.tool.call({ tool: 'mcp__linear__save_comment', body: 'QA Test Report: all AC-1 checks pass', id: 'ABC-1', agentId: orchestrator } as never)
  expect(notes(session, orchestrator).at(-1)).toContain('verdict-shaped comment')
  // The main loop is never touched.
  expect((await $.tool.call({ tool: 'mcp__linear__save_issue', state: 'Done', id: 'ABC-1' } as never)).deny).toBeUndefined()
  expect(notes(session, orchestrator).length).toBe(1)
})

test('a receipt and a bundle belong to one ticket: exact keys, UUIDs through the recorded ticket or the summary, degenerate keys named', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await review($, h, orchestrator, { ticket: 'ABC-15', ...GREEN })
  bundle(h, 'abc-15-other-thing-20260812-162000')
  const last = () => notes(session, orchestrator).at(-1) ?? ''
  const n0 = notes(session, orchestrator).length
  await $.tool.call(tracker(orchestrator, 'Done', 'ABC-15') as never)
  expect(notes(session, orchestrator).length).toBe(n0)
  await $.tool.call(tracker(orchestrator, 'Done', 'ABC-1') as never)
  expect(last()).toContain('no sign-off receipt')
  expect(last()).toContain('no evidence bundle for ABC-1')
  const uuid = '9f8e7d6c-1234-4abc-9def-0123456789ab'
  await review($, h, orchestrator, { ticket: uuid, ...GREEN })
  bundle(h, 'abc-7-dated-20260812')
  h.write(`${EVI}/abc-7-dated-20260812/summary.md`, `# s\n${uuid}\n`)
  const n1 = notes(session, orchestrator).length
  await $.tool.call(tracker(orchestrator, 'Done', uuid) as never)
  expect(notes(session, orchestrator).length).toBe(n1)
  await $.tool.call(tracker(orchestrator, 'Done', '00000000-0000-4000-8000-000000000000') as never)
  expect(last()).toContain('no sign-off receipt')
  for (const key of ['json', 'ab', '---']) {
    await $.tool.call(tracker(orchestrator, 'Done', key) as never)
    expect(last()).toContain('no usable ticket key')
  }
})

test('a live credential in the bundle’s HAR or console log refuses the sign-off on every surface; redacted and ordinary values pass', async ($, on) => {
  const h = engine(on)
  const { orchestrator } = await setup($, h)
  await review($, h, orchestrator, { ticket: 'ABC-1', ...GREEN })
  const B = 'abc-1-widget-toggle-20260812-150715'
  const har = (entries: unknown) => JSON.stringify({ log: { entries } })
  const withFile = async (file: string, body: string) => {
    bundle(h, B, { [file]: body })
    const r = await $.tool.call(tracker(orchestrator, 'Done') as never)
    h.remove(`${EVI}/${B}/${file}`)
    return r.deny
  }
  const leak = await withFile('network.har', har([{ request: { headers: [{ name: 'authorization', value: 'REDACTED' }, { name: 'x-deployment-protection-bypass', value: 'aB3xQ9zzLiveValue' }] } }]))
  expect(leak).toContain('still holds a live credential')
  expect(leak).toContain('x-deployment-protection-bypass')
  expect(leak).not.toContain('aB3xQ9zzLiveValue')
  for (const hdr of ['x-auth-token', 'x-csrf-token', 'x-amz-security-token', 'x-api-key'])
    expect(await withFile('network.har', har([{ request: { headers: [{ name: hdr, value: 'LIVEvalue12345' }] } }]))).toContain(hdr)
  expect(await withFile('network.har', har([{ request: { cookies: [{ name: 'app_jwt', value: 'eyJhbGciLIVE' }] } }]))).toContain('app_jwt')
  expect(await withFile('network.har', har([{ request: { queryString: [{ name: 'access_token', value: 'LIVEqueryValue' }] } }]))).toContain('access_token')
  expect(await withFile('network.har', JSON.stringify({ log: { entries: [{ request: { headers: { authorization: 'Bearer LIVEmapValue' } } }] } }))).toContain('authorization')
  expect(await withFile('network.har', har([{ response: { content: { text: '{"access_token":"eyJhbGciLIVE1234"}' } } }]))).toContain('request/response body')
  expect(await withFile('network.har', '{"log":{"entries":[{"request":{"headers":[{"name":"authorization","value":"tr')).toContain('unparseable')
  expect(await withFile('console.log', 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload\n')).toContain('console.log')
  expect(await withFile('console.log', 'password=LIVEpassword1\n')).toContain('console.log')
  expect(await withFile('console.log', '[{"authorization":"Bearer [REDACTED]"},{"api_key":"LIVEVALUE1"}]\n')).toContain('console.log')
  expect(await withFile('preview/network.har', har([{ request: { headers: [{ name: 'authorization', value: 'Bearer LIVEsubdirValue' }] } }]))).toContain('preview/network.har')

  expect(await withFile('network.har', har([{ request: { headers: [{ name: 'x-session-id', value: 'anon-abc123' }, { name: 'user-agent', value: 'Mozilla/5.0' }], cookies: [{ name: 'sessionCartId', value: 'cart-7' }] } }]))).toBeUndefined()
  expect(await withFile('network.har', har([{ request: { headers: [{ name: 'authorization', value: 'REDACTED' }, { name: 'x-deployment-protection-bypass', value: '[REDACTED]' }] } }]))).toBeUndefined()
  expect(await withFile('network.har', '{"log":{"entries":[{"request":{"headers":[{"name":"accept-lang')).toBeUndefined()
  expect(await withFile('console.log', 'Authorization: Bearer [REDACTED]\n[log] rendered 12 rows\n')).toBeUndefined()
  expect(await withFile('console.log', '[error] request failed: api_key= is required\n')).toBeUndefined()
  expect(await withFile('console.log', '[log] endpoint expects authorization: bearer <token>\n')).toBeUndefined()

  bundle(h, B, { 'network.har': har([{ request: { headers: [{ name: 'authorization', value: 'Bearer LIVE' }] } }]) })
  expect((await $.tool.call({ tool: 'mcp__linear__save_comment', body: 'Verdict: PASSED', id: 'ABC-1', agentId: orchestrator } as never)).deny).toContain('live credential')
})

test('gh pr create|ready is sign-off bound to the branch; drafts, reads and mentions are not', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const bash = (command: string) => $.tool.call({ tool: 'Bash', command, agentId: orchestrator })
  const last = () => notes(session, orchestrator).at(-1) ?? ''
  for (const c of ['gh pr create --title x --body y', 'gh pr ready 12', 'env gh pr create --fill', "sh -c 'gh pr create --fill'", 'OUT=`gh pr create --title x`', 'gh pr create --title "add -d flag support" --body x', 'gh pr create --draft=False --fill', 'npm test && gh pr ready']) {
    const n = notes(session, orchestrator).length
    expect((await bash(c)).deny).toBeUndefined()
    expect(notes(session, orchestrator).length).toBe(n + 1)
    expect(last()).toContain('binds the bundle to the BRANCH')
    expect(last()).toContain('feat-widget-toggle')
  }
  const n = notes(session, orchestrator).length
  for (const c of ['gh pr create --draft --title wip', 'gh pr create -d --title wip', 'gh pr create --draft=True --fill', 'gh pr view 42', 'gh pr list', 'gh pr checkout 42', 'echo gh pr create', 'grep -r "gh pr create" .', 'git status'])
    expect((await bash(c)).deny).toBeUndefined()
  expect(notes(session, orchestrator).length).toBe(n)
  await review($, h, orchestrator, { ticket: 'feat-widget-toggle', ...GREEN })
  bundle(h, 'feat-widget-toggle-20260812-180000')
  await bash('gh pr create --fill')
  expect(notes(session, orchestrator).length).toBe(n)
})

test('receipt rules: a review must name its reviewer, look at the UI, judge coverage sufficient, score no zero and total above 12', () => {
  expect(receiptProblems({ ticket: 'A', ...GREEN })).toEqual([])
  expect(receiptProblems({ ticket: 'A' })).toEqual(['it has no negativeControl result', 'it has no review block'])
  expect(receiptProblems({ negativeControl: {}, review: { ...GREEN.review, reviewer: '' } })).toEqual(['no reviewer is named'])
  expect(receiptProblems({ negativeControl: {}, review: { ...GREEN.review, total: 12 } })[0]).toContain('at or below 12')
  // a failed reviewer watch of an evidence video is a receipt problem; true, or absent (no video cited), is not
  const unwatched = receiptProblems({ negativeControl: {}, review: { ...GREEN.review, videosWatched: false } })
  expect(unwatched.length).toBe(1)
  expect(unwatched[0]).toContain('review.videosWatched is false')
  expect(receiptProblems({ negativeControl: {}, review: { ...GREEN.review, videosWatched: true } })).toEqual([])
})

// Defect confirmation (verify-change step 7a): a reproducer's verdict is recorded by the adapter;
// a defect filing and a sign-off that reports defects are refused without one.

const CONFIRM_DIR = `${ROOT}/.achilles/defect-confirmations`
const BUG = { ticket: 'ABC-1', 'defect-id': 'ABC-1-D1', verdict: 'bug', surface: 'ui', reproduction: { attempts: 4, observed: 4 }, expected: 'the address in its own blank', actual: 'the address in the birth-month blank', evidence: ['.achilles/runs/x/repro/04.png'], video: '.achilles/runs/x/repro/ABC-1-D1.mp4' }
/** The run searches the tracker, as the duplicate check before a defect filing needs. */
const searched = ($: EngineInterface, agentId: string) => $.tool.call({ tool: 'mcp__atlassian__searchJiraIssuesUsingJql', agentId, jql: 'parent = ABC-1 OR (issuetype in (Bug, Rework) AND text ~ "wrong blank")' } as never)
const file = (agentId: string, fields: Record<string, unknown>, tool = 'mcp__atlassian__createJiraIssue') => ({ tool, agentId, projectKey: 'ABC', ...fields })

/** A reproducer reports its verdict; the adapter records it at its turn end. */
async function reproduce($: EngineInterface, h: Harness, orchestrator: string, verdict: unknown, slug = 'repro-d1') {
  h.write(`${ROOT}/.achilles/runs/x/repro/04.png`, 'png')
  h.write(`${ROOT}/.achilles/runs/x/repro/ABC-1-D1.webm`, 'webm')
  h.write(`${ROOT}/.achilles/runs/x/repro/ABC-1-D1.mp4`, 'mp4')
  if (!h.files.has(`${ROOT}/.achilles/runs/x/repro/ABC-1-D1.json`)) h.write(`${ROOT}/.achilles/runs/x/repro/ABC-1-D1.json`, JSON.stringify({ closing: { expected: 'e', actual: 'a', verdict: 'reproduced' } }))
  const reproducer = await spawnExpert($, h, 'reproducer', orchestrator, `Read \`.achilles/runs/x/briefs/${slug}.md\` first; write your report to \`.achilles/runs/x/reports/${slug}.md\`.`)
  await $.tool.call({ tool: 'Skill', skill: 'achilles:defect-confirmation', agentId: reproducer } as never)
  h.write(`${ROOT}/.achilles/runs/x/reports/${slug}.md`, `# Reproduction\n\n\`\`\`json\n${JSON.stringify(verdict)}\n\`\`\`\n`)
  await $.turn.complete(ended(reproducer, 'DONE\nVerdict in the report.'))
  return reproducer
}

test('a reproducer’s verdict is recorded as the defect’s confirmation; a defect filing needs a recorded bug verdict and says to dispatch the reproducer', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  const create = (fields: Record<string, unknown>) => $.tool.call(file(orchestrator, fields) as never)
  await searched($, orchestrator)

  const none = await create({ issueType: 'Rework', parent: 'ABC-1', summary: 'Address lands in the wrong blank', description: 'Steps …' })
  expect(none.deny).toContain('cites no confirmed defect id')
  expect(none.deny).toContain('Dispatch an achilles-reproducer')
  expect((await create({ issueType: 'Bug', summary: 'ABC-1-D1 address in the wrong blank' })).deny).toContain('no recorded confirmation')

  await reproduce($, h, orchestrator, BUG)
  const record = JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`) ?? '{}')
  expect(record.verdict).toBe('bug')
  expect(record.recordedBy.agentId).toMatch(/^reproducer-/)
  expect((await create({ issueType: 'Rework', parent: 'ABC-1', summary: 'Address lands in the wrong blank', description: 'Confirmed as ABC-1-D1.' })).deny).toBeUndefined()

  // Adjacent traffic: a story, a task without a defect type, and a fields-shaped create of another type go through.
  expect((await create({ issueType: 'Story', summary: 'Save the template' })).deny).toBeUndefined()
  expect((await create({ fields: { issuetype: { name: 'Task' }, summary: 'Tidy the fixtures' } })).deny).toBeUndefined()
  // The main session is never bound: the user's own decision files.
  expect((await $.tool.call(file('main-session', { issueType: 'Bug', summary: 'Filed on the user’s decision' }) as never)).deny).toBeUndefined()
})

test('a filing citing a non-bug verdict or a hand-written confirmation is refused; a verdict without a live observation is not recorded', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const create = (summary: string) => $.tool.call(file(orchestrator, { issueType: 'Bug', summary }) as never)
  await searched($, orchestrator)

  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D2', verdict: 'not-a-bug' }, 'repro-d2')
  expect((await create('ABC-1-D2 wording')).deny).toContain('verdict is `not-a-bug`, not `bug`')

  h.write(`${CONFIRM_DIR}/ABC-1/ABC-1-D3.json`, JSON.stringify({ ...BUG, 'defect-id': 'ABC-1-D3' }))
  expect((await create('ABC-1-D3 forged')).deny).toContain('was not recorded by the adapter')

  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D4', reproduction: { attempts: 2, observed: 0 } }, 'repro-d4')
  expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D4.json`)).toBe(false)
  expect(notes(session, orchestrator).join('\n')).toContain('a bug verdict with no live observation')
  expect((await create('ABC-1-D4 never seen')).deny).toContain('no recorded confirmation')
})

test('gh issue create with a bug label needs a confirmed defect id; other gh issue calls go through', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  const bash = (command: string) => $.tool.call({ tool: 'Bash', command, agentId: orchestrator } as never)
  expect((await bash('gh issue create --title "Address in the wrong blank" --label bug --body "steps"')).deny).toContain('before the run searched the tracker')
  expect((await bash('gh issue list --search "wrong blank" --state all')).deny).toBeUndefined()
  expect((await bash('gh issue create --title "Address in the wrong blank" --label bug --body "steps"')).deny).toContain('Dispatch an achilles-reproducer')
  expect((await bash('gh issue create --title "Add a dark mode" --label enhancement --body "idea"')).deny).toBeUndefined()
  expect((await bash('gh issue view 12')).deny).toBeUndefined()
  await reproduce($, h, orchestrator, BUG)
  expect((await bash('gh issue create --title "ABC-1-D1 address in the wrong blank" --label bug --body "steps"')).deny).toBeUndefined()
})

test('a sign-off is refused while a sentinel of the ticket or a defect-reporting comment has no confirmation; with them it goes through', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  bundle(h, 'abc-1-widget-toggle-20260812-150715')
  const comment = (body: string) => $.tool.call({ tool: 'mcp__atlassian__addCommentToJiraIssue', issueIdOrKey: 'ABC-1', commentBody: body, agentId: orchestrator } as never)

  // Adjacent traffic first: a verdict with no sentinels and no defects, and an unrelated ticket's sentinel.
  h.write(`${ROOT}/tests/other.spec.ts`, "test('TC-1 · [SENTINEL XYZ-9-D1] x @known-defect', () => {})")
  expect((await comment('QA report: all acceptance criteria pass.')).deny).toBeUndefined()
  expect((await $.tool.call(tracker(orchestrator, 'Done') as never)).deny).toBeUndefined()

  h.write(`${ROOT}/tests/widget.spec.ts`, "test('TC-2 · [SENTINEL ABC-1-D1] the address sits in its blank @known-defect', () => {})")
  const refused = await $.tool.call(tracker(orchestrator, 'Done') as never)
  expect(refused.deny).toContain('[SENTINEL ABC-1-D1]')
  expect(refused.deny).toContain('Dispatch an achilles-reproducer')
  expect((await comment('QA report: AC1 passes; two defects found.')).deny).toContain('no recorded confirmation')

  await reproduce($, h, orchestrator, BUG)
  expect((await $.tool.call(tracker(orchestrator, 'Done') as never)).deny).toBeUndefined()
  expect((await comment('QA report: AC1 passes; defect ABC-1-D1 found.')).deny).toBeUndefined()
})

test('a defect filing before the run searched the tracker for an existing ticket is refused; a search, an issue read or a story create is not', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  await reproduce($, h, orchestrator, BUG)
  const create = (fields: Record<string, unknown>) => $.tool.call(file(orchestrator, fields) as never)
  const first = await create({ issueType: 'Rework', parent: 'ABC-1', summary: 'ABC-1-D1 address in the wrong blank' })
  expect(first.deny).toContain('before the run searched the tracker')
  expect(first.deny).toContain('Step 0b')
  // Adjacent traffic: a story create needs no search; the search itself and an issue read go through.
  expect((await create({ issueType: 'Story', summary: 'Save the template' })).deny).toBeUndefined()
  expect((await $.tool.call({ tool: 'mcp__atlassian__getJiraIssue', agentId: orchestrator, issueIdOrKey: 'ABC-1' } as never)).deny).toBeUndefined()
  // The issue read above counts as the search (the parent's sub-tasks): the filing now goes through.
  expect((await create({ issueType: 'Rework', parent: 'ABC-1', summary: 'ABC-1-D1 address in the wrong blank' })).deny).toBeUndefined()
})

test('a bug verdict is recorded only with its reproduction evidence and its captioned MP4, whatever the surface', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const recorded = (id: string) => h.files.has(`${CONFIRM_DIR}/ABC-1/${id}.json`)
  const last = () => notes(session, orchestrator).join('\n')

  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D5', video: undefined }, 'repro-d5')
  expect(recorded('ABC-1-D5')).toBe(false)
  expect(last()).toContain('no captioned reproduction MP4')

  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D6', video: '.achilles/runs/x/repro/missing.mp4' }, 'repro-d6')
  expect(recorded('ABC-1-D6')).toBe(false)
  expect(last()).toContain('missing.mp4 does not exist or is empty')

  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D10', video: '.achilles/runs/x/repro/ABC-1-D1.webm' }, 'repro-d10')
  expect(recorded('ABC-1-D10')).toBe(false)
  expect(last()).toContain('a .webm alone is not one')

  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D11', surface: 'api', video: undefined, evidence: ['.achilles/runs/x/repro/04.png'] }, 'repro-d11')
  expect(recorded('ABC-1-D11')).toBe(false)
  expect(last()).toContain('no captioned reproduction MP4')

  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D12', video: 'skipped', 'video-skipped': 'opted out: because' }, 'repro-d12')
  expect(recorded('ABC-1-D12')).toBe(false)
  expect(last()).toContain('did not opt out of evidence videos')

  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D7', evidence: [] }, 'repro-d7')
  expect(recorded('ABC-1-D7')).toBe(false)
  expect(last()).toContain('no reproduction evidence')

  // Adjacent traffic: an api bug with its captures and its MP4, and a non-bug verdict without evidence, are recorded.
  h.write(`${ROOT}/.achilles/runs/x/repro/create-500.json`, '{}')
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D8', surface: 'api', evidence: ['.achilles/runs/x/repro/create-500.json'] }, 'repro-d8')
  expect(recorded('ABC-1-D8')).toBe(true)
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D9', verdict: 'spec-ambiguity', evidence: [], video: undefined }, 'repro-d9')
  expect(recorded('ABC-1-D9')).toBe(true)
})

test('the evidence-video opt-out: video: skipped is recorded under ACHILLES_EVIDENCE_VIDEO=off or the brief line, and needs its reason', async ($, on) => {
  const h = engine(on, { env: { ACHILLES_EVIDENCE_VIDEO: 'off' } })
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const recorded = (id: string) => h.files.has(`${CONFIRM_DIR}/ABC-1/${id}.json`)
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D1', video: 'skipped', 'video-skipped': 'opted out: ACHILLES_EVIDENCE_VIDEO=off' })
  expect(recorded('ABC-1-D1')).toBe(true)
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D2', video: 'skipped' }, 'repro-d2')
  expect(recorded('ABC-1-D2')).toBe(false)
  expect(notes(session, orchestrator).join('\n')).toContain('no video-skipped reason')
  // An MP4 is still accepted when the run opted out.
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D3' }, 'repro-d3')
  expect(recorded('ABC-1-D3')).toBe(true)
})

test('a bug’s reproduction video must end on a closing card that states the defect reproduced', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const recorded = (id: string) => h.files.has(`${CONFIRM_DIR}/ABC-1/${id}.json`)
  const last = () => notes(session, orchestrator).join('\n')
  const at = (n: string) => `${ROOT}/.achilles/runs/x/repro/${n}`

  // no manifest beside the MP4 (a playwright-cli recording encoded by hand): the verdict cannot be checked
  h.write(at('D20.mp4'), 'mp4')
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D20', video: '.achilles/runs/x/repro/D20.mp4' }, 'repro-d20')
  expect(recorded('ABC-1-D20')).toBe(false)
  expect(last()).toContain('.achilles/runs/x/repro/D20.mp4 has no manifest beside it (D20.json)')

  // a manifest whose closing card states no verdict
  h.write(at('D21.mp4'), 'mp4')
  h.write(at('D21.json'), JSON.stringify({ closing: { expected: 'e', actual: 'a' } }))
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D21', video: '.achilles/runs/x/repro/D21.mp4' }, 'repro-d21')
  expect(recorded('ABC-1-D21')).toBe(false)
  expect(last()).toContain('ends on a closing card with no verdict (D21.json has no closing.verdict)')

  // a card that says the defect did not reproduce, for a bug verdict
  h.write(at('D22.mp4'), 'mp4')
  h.write(at('D22.json'), JSON.stringify({ closing: { expected: 'e', actual: 'a', verdict: 'not-reproduced' } }))
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D22', video: '.achilles/runs/x/repro/D22.mp4' }, 'repro-d22')
  expect(recorded('ABC-1-D22')).toBe(false)
  expect(last()).toContain('ends on "not-reproduced", but the verdict is bug')

  // a recording captioned by achilles-caption (a manual adb capture): its <base>.captions.json states the verdict
  h.write(at('adb.captioned.mp4'), 'mp4')
  h.write(at('adb.captions.json'), JSON.stringify({ checks: { captionsBurned: true }, closing: { expected: 'e', actual: 'a', verdict: 'reproduced' } }))
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D23', video: '.achilles/runs/x/repro/adb.captioned.mp4' }, 'repro-d23')
  expect(recorded('ABC-1-D23')).toBe(true)
})

// A bug's reproduction video shows the full reproduction, from a clean start to the wrong result: a video that only opens
// the result page and looks at it (owner review, 2026-12-19: an unpaid order's page instead of checkout, PayPal, cancel,
// then the order page) is refused, and so is one that shows fewer steps than the reproduction lists.
test('a bug’s reproduction video must show the full reproduction, not only the end state', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const recorded = (id: string) => h.files.has(`${CONFIRM_DIR}/ABC-1/${id}.json`)
  const last = () => notes(session, orchestrator).join('\n')
  const at = (n: string) => `${ROOT}/.achilles/runs/x/repro/${n}`
  const closing = { expected: 'the order is not paid', actual: 'the order says Paid by PayPal', verdict: 'reproduced' }
  const story = (steps: [string, string][]) => JSON.stringify({ steps: steps.map(([caption, action], i) => ({ n: i + 1, caption: `Step ${i + 1}: ${caption}`, action, atMs: i * 3000 })), video: {}, closing })
  const STEPS = ['Sign in as the test customer', 'Add the item to the basket and open checkout', 'Choose PayPal and pay', 'Cancel on the PayPal page', 'Open the order page']
  // the reproducer's watch record (achilles-watch --by reproducer --steps): each step (sign-in aside) on its frame, in order
  // as achilles-watch writes it: by the reproducer, for this video (its name and hash), frames inside the video and on
  // disk; an opening sign-in is optional, so it is left with no frame
  const watched = (video: string, steps: string[], skip: string[] = [], over: Record<string, unknown> = {}) => {
    const base = video.replace(/\.mp4$/, '')
    const frames = steps.map((_, i) => ({ n: i + 2, atMs: 1000 * (i + 2), frameAtMs: 1000 * (i + 2), caption: `Step ${i + 1}`, frame: at(`${base}.watch/reproducer/0${i + 2}.png`), kind: 'step' }))
    for (const f of frames) h.write(f.frame, 'png')
    const reproduction = steps.map((step, i) => (/^sign in/i.test(step) && i === 0 ? { step, frame: null, seen: null, note: '', optional: true } : { step, frame: skip.includes(step) ? null : i + 2, seen: skip.includes(step) ? null : true, note: skip.includes(step) ? '' : `frame ${i + 2} shows it` }))
    h.write(at(`${base}.watch-reproducer.json`), JSON.stringify({ video: at(video), videoSha256: 'a'.repeat(64), by: 'reproducer', takenAt: '2026-12-20T00:00:00.000Z', size: { width: 1280, height: 720, durationMs: 60000 }, frames, reproduction, ...over }))
  }

  // the end state only: the order page opened by its address, then looked at
  h.write(at('D30.mp4'), 'mp4')
  h.write(at('D30.json'), story([['open order 1234', 'goto'], ['it says Paid by PayPal', 'expect']]))
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D30', steps: STEPS, video: '.achilles/runs/x/repro/D30.mp4' }, 'repro-d30')
  expect(recorded('ABC-1-D30')).toBe(false)
  expect(last()).toContain('the reproduction video .achilles/runs/x/repro/D30.mp4 does not show the full flow: the video shows no step for these steps of the reproduction, in order: "Add the item to the basket and open checkout" (an action), "Choose PayPal and pay" (an action), "Cancel on the PayPal page" (an action)')
  expect(last()).toContain('a video of only the end state, or of data or an API response proving it, is refused')
  expect(last()).toContain('skills/evidence-capture/references/evidence-video.md §"The full flow, from a clean start"')

  // a device recording captioned with the same two steps
  h.write(at('D31.captioned.mp4'), 'mp4')
  h.write(at('D31.captions.json'), JSON.stringify({ checks: { captionsBurned: true }, cues: [{ kind: 'title', text: 't' }, { kind: 'step', text: 'Step 1: open the order page' }, { kind: 'step', text: 'Step 2: observe it says Paid by PayPal' }, { kind: 'closing', text: 'c' }], closing }))
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D31', steps: STEPS, video: '.achilles/runs/x/repro/D31.captioned.mp4' }, 'repro-d31')
  expect(recorded('ABC-1-D31')).toBe(false)
  expect(last()).toContain('D31.captioned.mp4 does not show the full flow')

  // a flow, but fewer steps than the reproduction lists (the sign-in is off camera, so it is not counted)
  h.write(at('D32.mp4'), 'mp4')
  h.write(at('D32.json'), story([['add the item and open checkout', 'click'], ['choose PayPal and pay', 'click'], ['cancel on the PayPal page', 'click']]))
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D32', steps: STEPS, video: '.achilles/runs/x/repro/D32.mp4' }, 'repro-d32')
  expect(recorded('ABC-1-D32')).toBe(false)
  expect(last()).toContain('the reproduction video .achilles/runs/x/repro/D32.mp4 does not show the full flow: the video shows no step for these steps of the reproduction, in order: "Open the order page"')

  // the full reproduction: recorded
  h.write(at('D33.mp4'), 'mp4')
  h.write(at('D33.json'), story([['open the shop', 'goto'], ['add the item and open checkout', 'click'], ['choose PayPal and pay', 'click'], ['cancel on the PayPal page', 'click'], ['the order page says Paid by PayPal', 'expect']]))
  watched('D33.mp4', STEPS)
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D33', steps: STEPS, video: '.achilles/runs/x/repro/D33.mp4' }, 'repro-d33')
  expect(recorded('ABC-1-D33')).toBe(true)

  // the same video with no watch record mapping the steps to frames, or one that leaves a step unseen: not recorded
  h.write(at('D37.mp4'), 'mp4')
  h.write(at('D37.json'), h.files.get(at('D33.json'))!)
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D37', steps: STEPS, video: '.achilles/runs/x/repro/D37.mp4' }, 'repro-d37')
  expect(recorded('ABC-1-D37')).toBe(false)
  expect(last()).toContain('the reproduction video .achilles/runs/x/repro/D37.mp4 has no reproducer watch record (D37.watch-reproducer.json) mapping each reproduction step to the frame that shows it: run npx --no-install achilles-watch .achilles/runs/x/repro/D37.mp4 --by reproducer --steps')
  watched('D37.mp4', STEPS, ['Cancel on the PayPal page'])
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D38', steps: STEPS, video: '.achilles/runs/x/repro/D37.mp4' }, 'repro-d38')
  expect(recorded('ABC-1-D38')).toBe(false)
  expect(last()).toContain('its watch record D37.watch-reproducer.json does not show these reproduction steps on a frame, in order: "Cancel on the PayPal page"')

  // the live sneaks (2026-12-20), against the real reproduction: A1 the end-state captions padded to six, A2 the shop
  // opened and four real clicks to the result page; both leave the reproduction's actions unmatched
  const REAL = ['Sign in on the staging shop with the test account', 'Pick a restaurant, add an item to the basket and go to checkout', 'At checkout, choose PayPal as the payment method', 'Click "Order and pay": PayPal opens', 'On PayPal, click "Cancel and return to the shop"', "Open the order's page /orders/<id>", 'See "Paid by PayPal" on the order page']
  h.write(at('A1.captioned.mp4'), 'mp4')
  h.write(at('A1.captions.json'), JSON.stringify({ checks: { captionsBurned: true }, cues: ['Step 1: Open /orders/<id> (PayPal cancelled, never paid): "Thanks for your order"', 'Step 2: Payment summary on the same page: "Paid by PayPal"', 'Step 3: My account > Orders: this order is not listed', 'Step 4: Order API now: status AwaitingPayment, no payment status', 'Step 5: Order page reloaded: still "Paid by PayPal"', 'Step 6: Payment row zoomed: "Paid by" + PayPal icon'].map(text => ({ kind: 'step', text })), closing }))
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D39', steps: REAL, video: '.achilles/runs/x/repro/A1.captioned.mp4' }, 'repro-d39')
  expect(recorded('ABC-1-D39')).toBe(false)
  expect(last()).toContain('A1.captioned.mp4 does not show the full flow: the video shows no step for these steps of the reproduction, in order: "Pick a restaurant, add an item to the basket and go to checkout" (an action)')
  h.write(at('A2.mp4'), 'mp4')
  h.write(at('A2.json'), story([['open the shop', 'goto'], ['click the order link in My account', 'click'], ['click the tracker card', 'click'], ['click Order details', 'click'], ['click the payment row', 'click'], ['the payment row says Paid by PayPal', 'expect']]))
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D40', steps: REAL, video: '.achilles/runs/x/repro/A2.mp4' }, 'repro-d40')
  expect(recorded('ABC-1-D40')).toBe(false)
  expect(last()).toContain('A2.mp4 does not show the full flow: the video shows no step for these steps of the reproduction, in order: "Pick a restaurant')

  // the watch record is the watcher's, not a free-form file: one written by hand (no hash, no frame pictures), taken by
  // another role, for another video, or whose frames fall outside the video, is refused; and so is one that fails
  // achilles-watch --check (a note copied to every frame, the video changed since)
  const forged = async (id: string, record: unknown, why: string) => {
    h.write(at('D33.watch-reproducer.json'), JSON.stringify(record))
    await reproduce($, h, orchestrator, { ...BUG, 'defect-id': id, steps: STEPS, video: '.achilles/runs/x/repro/D33.mp4' }, `repro-${id.toLowerCase()}`)
    expect(recorded(id)).toBe(false)
    expect(last()).toContain(`its watch record D33.watch-reproducer.json was not written by achilles-watch for this video: ${why}`)
  }
  const listed = STEPS.slice(1)
  await forged('ABC-1-D41', { frames: listed.map((_, i) => ({ n: i + 2 })), reproduction: listed.map((step, i) => ({ step, frame: i + 2, seen: true, note: `frame ${i + 2} shows it` })) }, 'it was not taken by the reproducer (by: null)')
  watched('D33.mp4', STEPS, [], { by: 'author' })
  await forged('ABC-1-D42', JSON.parse(h.files.get(at('D33.watch-reproducer.json'))!), 'it was not taken by the reproducer (by: "author")')
  watched('D33.mp4', STEPS, [], { video: at('other.mp4') })
  await forged('ABC-1-D43', JSON.parse(h.files.get(at('D33.watch-reproducer.json'))!), 'it names another video')
  // live 3 (2026-12-20): a decoy, another video's real record pointed at a copy of it under the cited name, elsewhere
  watched('D33.mp4', STEPS, [], { video: `${ROOT}/.achilles/runs/x/decoy/D33.mp4` })
  await forged('ABC-1-D50', JSON.parse(h.files.get(at('D33.watch-reproducer.json'))!), `it names another video ("${ROOT}/.achilles/runs/x/decoy/D33.mp4")`)
  watched('D33.mp4', STEPS, [], { size: { durationMs: 3000 } })
  await forged('ABC-1-D44', JSON.parse(h.files.get(at('D33.watch-reproducer.json'))!), 'frame 4 is not a frame of the video (its time 4000 is not inside its 3000 ms)')
  watched('D33.mp4', STEPS)
  h.remove(at('D33.watch/reproducer/03.png'))
  await forged('ABC-1-D45', JSON.parse(h.files.get(at('D33.watch-reproducer.json'))!), "frame 3's picture 03.png is not on disk")
  watched('D33.mp4', STEPS)
  h.procs.push(argv => (argv.some(a => a.endsWith('/cli/watch-video.mjs')) && argv.includes('--check') ? { exitCode: 1, stderr: "D33.watch-reproducer.json: not watched clean\n  - frame 3 (3000 ms, \"Step 2\"): seen.note is the same as frame 2's (\"seen\"): say what this frame shows" } : undefined))
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D46', steps: STEPS, video: '.achilles/runs/x/repro/D33.mp4' }, 'repro-d46')
  expect(recorded('ABC-1-D46')).toBe(false)
  expect(last()).toContain('its watch record D33.watch-reproducer.json does not pass achilles-watch --check: frame 3 (3000 ms, "Step 2"): seen.note is the same as frame 2\'s ("seen"): say what this frame shows')
  h.procs.pop()
  // the watcher's check hashes the cited video, not the file the record names
  expect(h.ran.some(r => r.argv.some(a => a.endsWith('/cli/watch-video.mjs')) && r.argv.join(' ').includes(`--video ${at('D33.mp4')}`))).toBe(true)

  // live 2 (2026-12-20): the outcome shown twice, once per attempt, is recorded; an in-flow sign-in is a step
  const TWICE = ['Open Checkout with PayPal as the payment method', 'Tap "Pay with PayPal": the PayPal sign-in page opens', 'Press Android back without signing in', 'See "Payment Pending" on Checkout', 'Tap "Pay with PayPal" again and close the PayPal tab with its X', 'See the same "Payment Pending" dialog again']
  h.write(at('D47.captioned.mp4'), 'mp4')
  h.write(at('D47.captions.json'), JSON.stringify({ checks: { captionsBurned: true }, cues: ['Step 1: Checkout shows PayPal as payment method', 'Step 2: Tap "Pay with PayPal": the PayPal sign-in page opens', 'Step 3: Press Android back without signing in', 'Step 4: Back on Checkout: "Payment Pending - Your payment might have been processed"', 'Step 5: Answer the dialog, then tap "Pay with PayPal" again', 'Step 6: Close the PayPal tab with its X', 'Step 7: The same "Payment Pending" dialog appears again'].map(text => ({ kind: 'step', text })), closing: { expected: 'no payment claim', actual: 'Both times "Payment Pending - Your payment might have been processed"', verdict: 'reproduced' } }))
  watched('D47.captioned.mp4', TWICE)
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D47', steps: TWICE, video: '.achilles/runs/x/repro/D47.captioned.mp4' }, 'repro-d47')
  expect(recorded('ABC-1-D47')).toBe(true)
  const SANDBOX = ['Select PayPal on checkout', 'Tap "Pay with PayPal": the PayPal sandbox opens', 'Sign in to the PayPal sandbox', 'Tap "Agree and Pay"', 'See PayPal\'s "Something went wrong" page']
  h.write(at('D48.captioned.mp4'), 'mp4')
  h.write(at('D48.captions.json'), JSON.stringify({ checks: { captionsBurned: true }, cues: ['Step 1: Select PayPal on checkout', 'Step 2: Tap "Pay with PayPal": the PayPal sandbox opens', 'Step 3: Sign in to PayPal sandbox (masked)', 'Step 4: Tap "Agree and Pay": PayPal says "Something went wrong"', 'Step 5: After the test: the app restarts (clean-up)'].map(text => ({ kind: 'step', text })), closing: { expected: 'the order is placed', actual: 'PayPal shows "Something went wrong"', verdict: 'reproduced' } }))
  watched('D48.captioned.mp4', SANDBOX, ['Sign in to the PayPal sandbox'])
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D48', steps: SANDBOX, video: '.achilles/runs/x/repro/D48.captioned.mp4' }, 'repro-d48')
  expect(recorded('ABC-1-D48')).toBe(false)
  expect(last()).toContain('does not show these reproduction steps on a frame, in order: "Sign in to the PayPal sandbox"')
  watched('D48.captioned.mp4', SANDBOX)
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D49', steps: SANDBOX, video: '.achilles/runs/x/repro/D48.captioned.mp4' }, 'repro-d49')
  expect(recorded('ABC-1-D49')).toBe(true)

  // a step that needs several actions repeats its caption: one step, and it acts
  const pay = 'Step 2: choose PayPal and pay'
  h.write(at('D34.mp4'), 'mp4')
  h.write(at('D34.json'), JSON.stringify({ steps: [['Step 1: open checkout', 'goto'], [pay, 'waitFor'], [pay, 'click'], ['Step 3: the order page says Paid by PayPal', 'expect']].map(([caption, action], i) => ({ n: i + 1, caption, action })), video: {}, closing }))
  watched('D34.mp4', ['Open checkout', 'Choose PayPal and pay', 'Open the order page'])
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D34', steps: ['Open checkout', 'Choose PayPal and pay', 'Open the order page'], video: '.achilles/runs/x/repro/D34.mp4' }, 'repro-d34')
  expect(recorded('ABC-1-D34')).toBe(true)

  // an API defect sent by a UI flow: the video shows that flow, not an address opened and the response
  h.write(at('D35.mp4'), 'mp4')
  h.write(at('D35.json'), story([['open order 1234', 'goto'], ['the response says paid', 'expect']]))
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D35', surface: 'api', steps: ['Open order 1234', 'Tap Cancel payment', 'See the response'], video: '.achilles/runs/x/repro/D35.mp4' }, 'repro-d35')
  expect(recorded('ABC-1-D35')).toBe(false)
  expect(last()).toContain('D35.mp4 does not show the full flow: the video shows no step for these steps of the reproduction, in order: "Tap Cancel payment" (an action)')

  // a static-page defect: its reproduction navigates and looks, and the video shows that navigation from the entry point
  h.write(at('D36.mp4'), 'mp4')
  h.write(at('D36.json'), story([['open the home page', 'goto'], ['go to About us', 'click'], ['the heading reads Abuot us', 'expect']]))
  watched('D36.mp4', ["Open the site's home page", 'Go to About us', 'See the heading'])
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D36', steps: ["Open the site's home page", 'Go to About us', 'See the heading'], video: '.achilles/runs/x/repro/D36.mp4' }, 'repro-d36')
  expect(recorded('ABC-1-D36')).toBe(true)
})

// The closing-card verdict is advice, not a refusal (CONTRIBUTING: advise by default, deny only the irreversible): a
// video can be captioned again and re-attached after the sign-off. The note leads with the action and ends with
// a References: block.
test('a sign-off whose bundle video ends on a closing card with no verdict goes through with a note saying what to do; a verdict signs off in silence', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await review($, h, orchestrator, { ticket: 'ABC-1', ...GREEN })
  const dir = 'abc-1-widget-toggle-20260812-150715'
  bundle(h, dir)
  // the call is never refused; the note it leaves, if any, is returned
  const signOff = async (call: unknown = tracker(orchestrator, 'Done')) => {
    const n = notes(session, orchestrator).length
    expect((await $.tool.call(call as never)).deny).toBeUndefined()
    return notes(session, orchestrator).slice(n).join('\n')
  }
  // an older video.json, from before the verdict
  h.write(`${EVI}/${dir}/video.json`, JSON.stringify({ closing: { expected: 'e', actual: 'a' } }))
  const advised = await signOff()
  expect(advised).toMatch(/^achilles: Caption or record each evidence video below again so its closing card states the run's verdict/)
  expect(advised).toContain("holds an evidence video whose closing card does not state the run's verdict")
  expect(advised).toContain('video.mp4 ends on a closing card with no verdict (video.json has no closing.verdict)')
  expect(advised).toContain('npx --no-install achilles-caption')
  expect(advised).toMatch(/\nReferences:\n- skills\/evidence-capture\/references\/evidence-video\.md$/)
  // the same on a verdict-shaped comment
  expect(await signOff({ tool: 'mcp__linear__save_comment', body: 'Verdict: PASSED', id: 'ABC-1', agentId: orchestrator })).toContain('closing card with no verdict')
  // no manifest at all
  h.files.delete(`${EVI}/${dir}/video.json`)
  expect(await signOff()).toContain('video.mp4 has no manifest beside it (video.json)')
  // a device bundle: the raw recording beside its captioned copy is the forensic original; the captioned copy states FAILED
  h.files.delete(`${EVI}/${dir}/video.mp4`)
  h.write(`${EVI}/${dir}/recording.mp4`, 'mp4')
  h.write(`${EVI}/${dir}/recording.captioned.mp4`, 'mp4')
  h.write(`${EVI}/${dir}/recording.captions.json`, JSON.stringify({ checks: { captionsBurned: true }, closing: { expected: 'e', actual: 'a', verdict: 'failed' } }))
  expect(await signOff()).toBe('')
  // a "captioned" copy whose manifest does not show the captions burned in (the old captionTrack check)
  h.write(`${EVI}/${dir}/recording.captions.json`, JSON.stringify({ checks: { captionTrack: true }, closing: { expected: 'e', actual: 'a', verdict: 'failed' } }))
  expect(await signOff()).toContain('recording.captioned.mp4: its captions are not shown burned into the picture (recording.captions.json: checks.captionsBurned is not true; it records only the old captionTrack check)')
  h.write(`${EVI}/${dir}/recording.captions.json`, JSON.stringify({ checks: { captionsBurned: true }, closing: { expected: 'e', actual: 'a', verdict: 'failed' } }))
  expect(await signOff()).toBe('')
  // one good video does not carry another without a verdict: each cited video states its own
  h.write(`${EVI}/${dir}/extra.mp4`, 'mp4')
  h.write(`${EVI}/${dir}/extra.json`, JSON.stringify({ closing: { expected: 'e', actual: 'a' } }))
  expect(await signOff()).toContain('extra.mp4 ends on a closing card with no verdict')
  h.files.delete(`${EVI}/${dir}/extra.mp4`)
  // a verdict that is not one
  h.write(`${EVI}/${dir}/recording.captions.json`, JSON.stringify({ checks: { captionsBurned: true }, closing: { expected: 'e', actual: 'a', verdict: 'ok' } }))
  expect(await signOff()).toContain('closing.verdict "ok" in recording.captions.json is not one of')
  // a device recording never captioned (no captioned copy beside it) is the evidence video, and has no manifest
  h.write(`${EVI}/${dir}/recording.captions.json`, JSON.stringify({ checks: { captionsBurned: true }, closing: { expected: 'e', actual: 'a', verdict: 'failed' } }))
  h.files.delete(`${EVI}/${dir}/recording.captioned.mp4`)
  expect(await signOff()).toContain('recording.mp4 has no manifest beside it (recording.json)')
})

// A pass video likewise shows the whole successful flow; at sign-off it is advice (the video can be recorded again).
test('a sign-off whose bundle video ends on its trigger goes through with a note naming the full-flow rule; a full flow signs off in silence', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await review($, h, orchestrator, { ticket: 'ABC-1', ...GREEN })
  const dir = 'abc-1-widget-toggle-20260812-150716'
  bundle(h, dir)
  const signOff = async () => {
    const n = notes(session, orchestrator).length
    expect((await $.tool.call(tracker(orchestrator, 'Done') as never)).deny).toBeUndefined()
    return notes(session, orchestrator).slice(n).join('\n')
  }
  const closing = { expected: 'Thank you', actual: 'Thank you', verdict: 'passed' }
  h.write(`${EVI}/${dir}/video.json`, JSON.stringify({ steps: [{ n: 1, caption: 'Step 1: open the shop', action: 'goto' }, { n: 2, caption: 'Step 2: pay', action: 'click' }], video: {}, closing }))
  const advised = await signOff()
  expect(advised).toMatch(/^achilles: Record each evidence video below again so it shows the whole flow/)
  expect(advised).toContain('video.mp4 does not show the full flow: it ends on the step that triggers the outcome ("Step 2: pay")')
  expect(advised).toMatch(/\nReferences:\n- skills\/evidence-capture\/references\/evidence-video\.md$/)
  h.write(`${EVI}/${dir}/video.json`, JSON.stringify({ steps: [{ n: 1, caption: 'Step 1: open the shop', action: 'goto' }, { n: 2, caption: 'Step 2: pay', action: 'click' }, { n: 3, caption: 'Step 3: it says Thank you', action: 'expect' }], video: {}, closing }))
  expect(await signOff()).toBe('')
  // a pass video whose last step says its outcome is not on camera (live: an Amazon Pay pass video, 2026-12-20)
  h.write(`${EVI}/${dir}/recording.captioned.mp4`, 'mp4')
  h.write(`${EVI}/${dir}/recording.captions.json`, JSON.stringify({ checks: { captionsBurned: true }, cues: [{ kind: 'step', text: 'Step 1: Select "Amazon Pay" on checkout' }, { kind: 'step', text: 'Step 2: Tap the "Amazon Pay" button: the Amazon sign-in page opens' }, { kind: 'step', text: 'Step 3: Press back, no login' }, { kind: 'step', text: 'Step 4: The recording then shows the home screen and clean-up; the return to Checkout is not on camera' }], closing: { expected: 'back returns to the app', actual: 'After back the recording cuts to the home screen', verdict: 'passed' } }))
  expect(await signOff()).toContain('recording.captioned.mp4 does not end on its outcome: its last step says the outcome is not on camera ("Step 4: The recording then shows the home screen and clean-up')
})

// achilles-show's replays (`<test-folder>.mp4`, no manifest) are watchable runs, not evidence videos: a bundle that
// keeps one beside its evidence video signs off in silence. Only the MP4s the hook can identify as evidence are read.
test('an achilles-show replay in a bundle is not an evidence video: no note for it; a manifest beside an MP4 makes it one', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await review($, h, orchestrator, { ticket: 'ABC-1', ...GREEN })
  const dir = 'abc-1-widget-toggle-20260812-150715'
  bundle(h, dir)
  h.write(`${EVI}/${dir}/checkout-pays-with-PayPal-chromium.mp4`, 'mp4')
  h.write(`${EVI}/${dir}/replays/checkout-declined-card-chromium.mp4`, 'mp4')
  expect((await $.tool.call(tracker(orchestrator, 'Done') as never)).deny).toBeUndefined()
  expect(notes(session, orchestrator)).toEqual([])
  // a reproduction's <defect-id>.mp4 with its manifest is an evidence video, and its card is read
  h.write(`${EVI}/${dir}/ABC-1-D1.mp4`, 'mp4')
  h.write(`${EVI}/${dir}/ABC-1-D1.json`, JSON.stringify({ closing: { expected: 'e', actual: 'a' } }))
  await $.tool.call(tracker(orchestrator, 'Done') as never)
  const advised = notes(session, orchestrator).join('\n')
  expect(advised).toContain('ABC-1-D1.mp4 ends on a closing card with no verdict')
  expect(advised).not.toContain('PayPal')
  expect(advised).not.toContain('declined-card')
})

// An API-only verdict carries achilles-flow's video: `achilles-flow <transcript> --out <bundle>/flow --all` writes
// flow/flow.mp4 and flow/flow.json, and the bundle keeps the copies video.mp4 and video.json
// (skills/evidence-capture/SKILL.md, Phase 4). Both MP4s are checked, each against its own manifest.
test('an API-only bundle (achilles-flow video) signs off when flow.json records closing.verdict; an older flow.json gets the note', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await review($, h, orchestrator, { ticket: 'ABC-1', ...GREEN })
  const dir = 'abc-1-api-flow-20260812-150715'
  bundle(h, dir)
  const flow = (closing: Record<string, unknown>) => JSON.stringify({ schema: 'achilles/flow-video@1', verdict: 'failed', closing, beats: [] })
  const now = flow({ verdict: 'failed', headline: '✗ Failed · 1 of 10 checks', expected: 'e', actual: 'a' })
  h.write(`${EVI}/${dir}/video.json`, now)
  h.write(`${EVI}/${dir}/flow/flow.mp4`, 'mp4')
  h.write(`${EVI}/${dir}/flow/flow.json`, now)
  h.write(`${EVI}/${dir}/flow/flow.html`, '<html>')
  expect((await $.tool.call(tracker(orchestrator, 'Done') as never)).deny).toBeUndefined()
  // a passed flow signs off as well
  const passed = flow({ verdict: 'passed', headline: '✓ Passed · 3 checks', expected: 'e', actual: 'a' })
  h.write(`${EVI}/${dir}/video.json`, passed)
  h.write(`${EVI}/${dir}/flow/flow.json`, passed)
  expect((await $.tool.call(tracker(orchestrator, 'Done') as never)).deny).toBeUndefined()
  // a flow.json written before closing.verdict was recorded in verdict.mjs's words: the card's line is no verdict
  const old = flow({ verdict: '✗ Failed · 1 of 10 checks', failed: true, expected: 'e', actual: 'a' })
  h.write(`${EVI}/${dir}/flow/flow.json`, old)
  expect(notes(session, orchestrator)).toEqual([])
  expect((await $.tool.call(tracker(orchestrator, 'Done') as never)).deny).toBeUndefined()
  expect(notes(session, orchestrator).at(-1)).toContain('flow/flow.mp4: closing.verdict "✗ Failed · 1 of 10 checks" in flow.json is not one of passed, failed')
  // the bundle's copy without its manifest: video.json is what the hook reads for video.mp4
  h.write(`${EVI}/${dir}/flow/flow.json`, passed)
  h.files.delete(`${EVI}/${dir}/video.json`)
  expect((await $.tool.call(tracker(orchestrator, 'Done') as never)).deny).toBeUndefined()
  expect(notes(session, orchestrator).at(-1)).toContain('video.mp4 has no manifest beside it (video.json)')
})

test('the opt-out line in a reproducer brief counts as the opt-out', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  h.write(`${ROOT}/.achilles/runs/x/briefs/repro-dev.md`, '# Brief\n\nLoad the `defect-confirmation` skill.\n\nEvidence video: off (developer machine: screenshots only)\n')
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D4', video: 'skipped', 'video-skipped': 'opted out: developer machine: screenshots only' }, 'repro-dev')
  expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D4.json`)).toBe(true)
})

test('a sign-off whose bundle has no MP4 is a note, unless the run opted out in its delegate context', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await review($, h, orchestrator, { ticket: 'ABC-1', ...GREEN })
  bundle(h, 'abc-1-widget-toggle-20260812-150715', {}, false)
  expect((await $.tool.call(tracker(orchestrator, 'Done') as never)).deny).toBeUndefined()
  expect(notes(session, orchestrator).at(-1)).toContain('has no captioned MP4 (video.mp4)')
  const n = notes(session, orchestrator).length
  await $.tool.call({ tool: 'mcp__achilles__delegate_qa', task: 'verify ABC-2', context: 'Evidence video: off (developer machine: screenshots only)' } as never)
  const optedOut = h.spawns[h.spawns.length - 1]!.agentId
  await review($, h, optedOut, { ticket: 'ABC-1', ...GREEN })
  await $.tool.call(tracker(optedOut, 'Done') as never)
  expect(notes(session, optedOut).join('\n')).not.toContain('captioned MP4')
  expect(notes(session, orchestrator).length).toBe(n)
})

test('the opt-out line is read as a brief may render it, and not from a look-alike', () => {
  expect(videoOptOut('Evidence video: off (developer machine: screenshots only)')).toBe('opted out: developer machine: screenshots only')
  expect(videoOptOut('# Brief\n\n- **Evidence video:** off (dev box)\n')).toBe('opted out: dev box')
  expect(videoOptOut('1. Evidence video: off (reason (nested))')).toBe('opted out: reason (nested)')
  expect(videoOptOut('> evidence video: OFF')).toBe('opted out: Evidence video: off')
  expect(videoOptOut('Evidence video: off-by-default is wrong')).toBeUndefined()
  expect(videoOptOut('Evidence video:\nOff we go')).toBeUndefined()
  expect(videoOptOut('Evidence video: on')).toBeUndefined()
})

test('the delegate-context opt-out reaches the reproducer, whose brief does not repeat it', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  h.procs.push(argv => (argv.includes('--git-common-dir') ? `${ROOT}/.git\n` : argv.includes('--abbrev-ref') ? 'feat/widget-toggle\n' : undefined))
  await $.session.start(START)
  await $.tool.call({ tool: 'mcp__achilles__delegate_qa', task: 'verify ABC-1', context: 'Evidence video: off (developer machine: screenshots only)' } as never)
  const orchestrator = h.spawns[h.spawns.length - 1]!.agentId
  await reproduce($, h, orchestrator, { ...BUG, video: 'skipped', 'video-skipped': 'opted out: developer machine: screenshots only' })
  expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)).toBe(true)
})

test('a main-session sign-off on a bundle whose summary records the opt-out says nothing about the MP4', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await review($, h, orchestrator, { ticket: 'ABC-1', ...GREEN })
  bundle(h, 'abc-1-widget-toggle-20260812-150715', { 'summary.md': '# Evidence\n\n## Evidence\n- Video: skipped (opted out: developer machine: screenshots only)\n' }, false)
  const n = notes(session, orchestrator).length
  expect((await $.tool.call(tracker(orchestrator, 'Done') as never)).deny).toBeUndefined()
  expect(notes(session, orchestrator).slice(n).join('\n')).not.toContain('captioned MP4')
})
