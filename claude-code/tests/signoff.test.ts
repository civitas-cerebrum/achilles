import type { Engine as EngineInterface } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { baselineAttemptsNeeded, baselineGaps, crossPlatformGaps, mergeRefGaps, receiptProblems, videoOptOut } from '../hooks/signoff'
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
/** The same reproduction on the main build: a web environment without the change, where the defect does not show. */
const DRIFT_NONE = { 'merge-base': '9b07e3d', direction: 'same', ahead: 0, behind: 0, days: 0, overlap: { hunks: [] }, checked: 'git rev-list --count both ways' }
const TIP = { against: '2c4e8a1', files: ['src/app/save/save-step.component.html'], 'resolved-by': 'git grep -l SaveStepComponent', hunks: [] }
const MAIN_PROOF = { 'tip-overlap': TIP, 'main-commit': '9b07e3d', 'main-commit-date': '2026-12-10', 'main-commit-source': { kind: 'embedded', ref: 'the version endpoint, field commit' }, 'main-verified': { command: 'git merge-base --is-ancestor 9b07e3d origin/main', exit: 0, against: '2c4e8a1' }, drift: DRIFT_NONE }
const GRANT = { brief: '.achilles/runs/x/briefs/grant.md', line: 'Main build: you may install the main debug build on this device, then reinstall the PR build.', 'granted-by': 'the user, in the delegate context' }
/** The build under test, proven like main: the commit seen in it, where it was read, and the head of the PR it claims to be. */
const CHANGE_WEB = { id: 'https://pr-1.preview.test', commit: '4f2a9c1', source: { kind: 'embedded', ref: 'the version endpoint, field commit' }, 'under-test': 'PR 1', head: '4f2a9c1', 'head-check': 'gh pr view 1 --json headRefOid', target: 'full server-rendered deploy' }
const MAIN_WEB = { id: 'https://main.preview.test', commit: '9b07e3d', target: 'full server-rendered deploy' }
const CHANGE_DEVICE = { ...CHANGE_WEB, id: 'com.example.app 5.12.0 (51203)', source: { kind: 'embedded', ref: 'the about screen, build commit' }, target: 'debug build' }
const MAIN_DEVICE = { id: 'com.example.app 5.12.0 (51190)', commit: '9b07e3d', target: 'debug build' }
const WEB_BASELINE = { result: 'not-reproduced', origin: 'introduced', method: 'live', platform: 'web', 'change-build': CHANGE_WEB, 'main-build': MAIN_WEB, ...MAIN_PROOF, attempts: 4, observed: 0 }
/** Where else the defect happens: a web-only product checks no other platform. */
const SINGLE = { platforms: ['web'], own: 'web', source: 'tests/e2e/docs/app-context.md: a web application, no native clients' }
/** The product returned it, and account, data and environment cannot explain it. */
const HONEST = { 'failing-party': 'product', 'other-causes': { account: { result: 'ruled-out', how: 'the response shows the blank filled before any account is read', 'shown-by': '.achilles/runs/x/repro/04.png' }, 'test-data': { result: 'ruled-out', how: 'a second document shows it', tried: { with: 'a second document', attempts: 1, observed: 1 } }, environment: { result: 'not-plausible', how: 'the value is placed by the page itself' }, build: { result: 'not-plausible', how: 'the about page names the build under test' } } }
const BUG = { ...HONEST, 'cross-platform': SINGLE, ticket: 'ABC-1', 'defect-id': 'ABC-1-D1', verdict: 'bug', surface: 'ui', reproduction: { attempts: 4, observed: 4, 'identified-by': 'paragraph 3 shows the address in the birth-month blank' }, expected: 'the address in its own blank', actual: 'the address in the birth-month blank', evidence: ['.achilles/runs/x/repro/04.png'], video: '.achilles/runs/x/repro/ABC-1-D1.mp4', baseline: WEB_BASELINE }
/** The run searches the tracker, as the duplicate check before a defect filing needs. */
const searched = ($: EngineInterface, agentId: string) => $.tool.call({ tool: 'mcp__atlassian__searchJiraIssuesUsingJql', agentId, jql: 'parent = ABC-1 OR (issuetype in (Bug, Rework) AND text ~ "wrong blank")' } as never)
const file = (agentId: string, fields: Record<string, unknown>, tool = 'mcp__atlassian__createJiraIssue') => ({ tool, agentId, projectKey: 'ABC', ...fields })

/** A reproducer reports its verdict; the adapter records it at its turn end. */
async function reproduce($: EngineInterface, h: Harness, orchestrator: string, verdict: unknown, slug = 'repro-d1') {
  h.write(`${ROOT}/.achilles/runs/x/repro/04.png`, 'png')
  h.write(`${ROOT}/.achilles/runs/x/repro/ABC-1-D1.webm`, 'webm')
  h.write(`${ROOT}/.achilles/runs/x/repro/ABC-1-D1.mp4`, 'mp4')
  if (!h.files.has(`${ROOT}/.achilles/runs/x/repro/ABC-1-D1.json`)) h.write(`${ROOT}/.achilles/runs/x/repro/ABC-1-D1.json`, JSON.stringify({ closing: { expected: 'e', actual: 'a', verdict: 'reproduced' } }))
  // The brief puts a change under test, as phase 7a's brief does; the change build's record names the same PR.
  const brief = `${ROOT}/.achilles/runs/x/briefs/${slug}.md`
  if (!h.files.has(brief)) h.write(brief, '# Brief\n\nLoad the `defect-confirmation` skill.\n\nChange under test: PR 1, its preview build.\n')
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
  // A search on the same line does not let the filing past, and words in a body are no search.
  expect((await bash('gh issue create --title "Address in the wrong blank" --label bug --body "see `gh issue list` and gh search issues"')).deny).toContain('before the run searched the tracker')
  // Words that only name a search are not one.
  expect((await bash('echo "gh issue list" && grep -rn "gh search issues" docs')).deny).toBeUndefined()
  expect((await bash('gh issue create --title "Address in the wrong blank" --label bug --body "steps"')).deny).toContain('before the run searched the tracker')
  expect((await bash('N=$(gh issue list --search "wrong blank" --state all); echo "$N"')).deny).toBeUndefined()
  expect((await bash('gh issue create --title "Address in the wrong blank" --label bug --body "steps"')).deny).toContain('Dispatch an achilles-reproducer')
  expect((await bash('gh issue create --title "Add a dark mode" --label enhancement --body "idea"')).deny).toBeUndefined()
  expect((await bash('gh issue view 12')).deny).toBeUndefined()
  expect((await bash('gh issue list; gh issue create --title "Address in the wrong blank" --label bug --body "steps"')).deny).toContain('Dispatch an achilles-reproducer')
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

  // an API with no screen: achilles-flow's video, whose failed check is the defect, watched step by step
  const API_STEPS = ['Send POST /v1/orders with quantity -1', 'See status 201 and an order with quantity -1']
  h.write(at('D60/flow.mp4'), 'mp4')
  h.write(at('D60/flow.json'), JSON.stringify({ schema: 'achilles/flow-video@1', beats: [{ kind: 'title' }, { kind: 'call', state: 'fail', caption: 'POST /v1/orders 201' }], closing: { verdict: 'failed' } }))
  watched('D60/flow.mp4', API_STEPS)
  await reproduce($, h, orchestrator, { ...BUG, surface: 'api', 'defect-id': 'ABC-1-D60', steps: API_STEPS, video: '.achilles/runs/x/repro/D60/flow.mp4' }, 'repro-d60')
  expect(recorded('ABC-1-D60')).toBe(true)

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
  h.write(`${ROOT}/.achilles/runs/x/briefs/repro-dev.md`, '# Brief\n\nLoad the `defect-confirmation` skill.\n\nChange under test: PR 1.\n\nEvidence video: off (developer machine: screenshots only)\n')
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

test('a bug or real-in-source verdict is recorded only with its baseline on the main build, on the web and on a device', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const recorded = (id: string) => h.files.has(`${CONFIRM_DIR}/ABC-1/${id}.json`)
  const last = () => notes(session, orchestrator).join('\n')
  h.write(`${ROOT}/.achilles/runs/x/briefs/grant.md`, 'brief')
  const DEVICE = { ...WEB_BASELINE, platform: 'android', 'change-build': CHANGE_DEVICE, 'main-build': MAIN_DEVICE, restored: true, 'install-grant': GRANT }
  let n = 20
  const run = async (fields: Record<string, unknown>) => {
    const id = `ABC-1-D${++n}`
    await reproduce($, h, orchestrator, { ...BUG, 'defect-id': id, ...fields }, `repro-d${n}`)
    return id
  }

  // Missing: a bug, and a real-in-source, with no baseline.
  let id = await run({ baseline: undefined })
  expect(recorded(id)).toBe(false)
  expect(last()).toContain('no baseline on the main build')
  id = await run({ verdict: 'real-in-source', reproduction: { attempts: 3, observed: 0 }, baseline: undefined })
  expect(recorded(id)).toBe(false)
  expect(last()).toContain('a real-in-source verdict with no baseline')

  // Web: an origin the result cannot give, an undetermined origin without its reason, a pre-existing one with no main build.
  id = await run({ baseline: { ...WEB_BASELINE, origin: 'pre-existing' } })
  expect(recorded(id)).toBe(false)
  expect(last()).toContain('pre-existing cannot rest on result not-reproduced')
  id = await run({ baseline: { result: 'not-checked', origin: 'undetermined', platform: 'web' } })
  expect(recorded(id)).toBe(false)
  expect(last()).toContain('undetermined with no reason')
  id = await run({ baseline: { result: 'reproduced', origin: 'pre-existing', method: 'live', platform: 'web', attempts: 4, observed: 4 } })
  expect(recorded(id)).toBe(false)
  expect(last()).toContain('names no main build')

  // Flaky: seen 1 in 3 on the change build, four clean runs on main are too few to call it introduced.
  id = await run({ reproduction: { attempts: 3, observed: 1 }, baseline: WEB_BASELINE })
  expect(recorded(id)).toBe(false)
  expect(last()).toContain('it needs at least 9')

  // The change build is the PR the brief put under test, not another one.
  h.write(`${ROOT}/.achilles/runs/x/briefs/repro-other.md`, '# Brief\n\nLoad the `defect-confirmation` skill.\n\nChange under test: PR 2, its preview build.\n')
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D80' }, 'repro-other')
  expect(recorded('ABC-1-D80')).toBe(false)
  expect(last()).toContain('the brief does not name PR 1')

  // Device: the change build must be reinstalled and verified after the swap.
  id = await run({ baseline: { ...DEVICE, restored: undefined } })
  expect(recorded(id)).toBe(false)
  expect(last()).toContain('baseline.restored: true')
  id = await run({ baseline: { ...DEVICE, platform: 'ios', restored: false } })
  expect(recorded(id)).toBe(false)
  expect(last()).toContain('a ios baseline')
  // A swap that started and then failed still has to put the change build back.
  id = await run({ baseline: { result: 'not-checked', origin: 'undetermined', platform: 'android', 'main-build': DEVICE['main-build'], reason: 'baseline not checked: the main build crashed on launch' } })
  expect(recorded(id)).toBe(false)
  expect(last()).toContain('a android baseline that does not confirm')
  // No platform: nobody can tell whether a device was swapped.
  id = await run({ baseline: { ...DEVICE, platform: undefined } })
  expect(recorded(id)).toBe(false)
  expect(last()).toContain('names no platform')
  // A live pre-existing defect shows its capture from main.
  id = await run({ baseline: { ...WEB_BASELINE, result: 'reproduced', origin: 'pre-existing', observed: 4 } })
  expect(recorded(id)).toBe(false)
  expect(last()).toContain('no capture from the main build')

  // Adjacent traffic, each recorded with its origin: web introduced, web pre-existing, device introduced,
  // flaky with enough attempts, not checked with its reason, no change under test, a source baseline,
  // and verdicts that need no baseline.
  const ok = async (fields: Record<string, unknown>, origin?: string) => {
    const got = await run(fields)
    expect(recorded(got)).toBe(true)
    if (origin) expect(JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/${got}.json`) ?? '{}').baseline.origin).toBe(origin)
  }
  await ok({}, 'introduced')
  const MAIN_SHOT = ['.achilles/runs/x/repro/04.png']
  await ok({ baseline: { ...WEB_BASELINE, result: 'reproduced', origin: 'pre-existing', observed: 4, evidence: MAIN_SHOT, criterion: 'none', 'identified-by': 'the same blank on main', 'signature-match': 'full' } }, 'pre-existing')
  await ok({ baseline: { ...WEB_BASELINE, result: 'reproduced', origin: 'worsened', observed: 2, evidence: MAIN_SHOT, criterion: 'none', 'identified-by': 'the same blank on main', 'signature-match': 'full', reason: 'main drops one field; the PR drops two' } }, 'worsened')
  await ok({ baseline: { ...DEVICE, result: 'reproduced', origin: 'pre-existing', observed: 4, evidence: MAIN_SHOT, criterion: 'none', 'identified-by': 'the same blank on main', 'signature-match': 'full' } }, 'pre-existing')
  await ok({ baseline: DEVICE }, 'introduced')
  await ok({ baseline: { ...DEVICE, platform: 'ios', result: 'not-reachable', attempts: 1 } }, 'introduced')
  await ok({ reproduction: { attempts: 3, observed: 1, 'identified-by': 'paragraph 3, the claimed blank' }, baseline: { ...WEB_BASELINE, attempts: 9 } }, 'introduced')
  await ok({ baseline: { result: 'not-checked', origin: 'undetermined', platform: 'android', reason: 'baseline not checked: no main-branch debug build is published' } }, 'undetermined')
  await ok({ baseline: { result: 'not-applicable', origin: 'not-applicable', reason: 'no change under test: exploratory run on staging' } }, 'not-applicable')
  await ok({ baseline: { result: 'not-checked', origin: 'undetermined', platform: 'ios', 'main-build': { ...MAIN_DEVICE, id: 'com.example.app 5.12.0 (409)' }, 'change-build': CHANGE_DEVICE, restored: true, reason: 'baseline not checked: the main build crashed on launch; PR build reinstalled', 'install-grant': GRANT, ...MAIN_PROOF } }, 'undetermined')
  await ok({ verdict: 'real-in-source', reproduction: { attempts: 3, observed: 0 }, baseline: { result: 'reproduced', origin: 'pre-existing', method: 'source', platform: 'web', criterion: 'none', 'main-build': { id: 'origin/main', commit: '9b07e3d' }, attempts: 1, observed: 1 } }, 'pre-existing')
  await ok({ verdict: 'not-a-bug', baseline: undefined })
  await ok({ verdict: 'spec-ambiguity', baseline: undefined, evidence: [], video: undefined })
})

test('baseline attempts: as many as the change build when it always showed, enough for three expected sightings when it did not', () => {
  expect(baselineAttemptsNeeded(4, 4)).toBe(4)
  expect(baselineAttemptsNeeded(1, 1)).toBe(1)
  expect(baselineAttemptsNeeded(3, 1)).toBe(9)
  expect(baselineAttemptsNeeded(3, 2)).toBe(5)
  expect(baselineAttemptsNeeded(3, 0)).toBe(0)
})

test('baselineGaps, called directly: goal not met, the main build proven and close to the merge-base, counts on both builds, the failure identified, the device grant', async () => {
  const exists = async (p: string) => p === '.achilles/runs/x/repro/main-04.png' || p === GRANT.brief
  const SEEN = { ...WEB_BASELINE, result: 'reproduced', observed: 4, criterion: 'none', 'identified-by': 'the same blank on main', 'signature-match': 'full', evidence: ['.achilles/runs/x/repro/main-04.png'] }
  const DEVICE = { ...WEB_BASELINE, platform: 'android', 'change-build': CHANGE_DEVICE, 'main-build': MAIN_DEVICE, restored: true, 'install-grant': GRANT }
  const gaps = (baseline: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) => baselineGaps({ ...BUG, ...extra, baseline }, exists)
  const one = async (baseline: Record<string, unknown> | undefined, needle: string, extra: Record<string, unknown> = {}) => expect((await gaps(baseline, extra)).join('\n')).toContain(needle)

  // The clean cases need nothing more; a cited capture must exist.
  expect(await gaps(WEB_BASELINE)).toEqual([])
  expect(await gaps(DEVICE)).toEqual([])
  expect(await gaps({ ...SEEN, origin: 'goal-not-met', goal: 'AC1: the legacy link no longer opens checkout', criterion: 'AC1', 'criterion-reading': 'change-goal' })).toEqual([])
  expect(await gaps({ ...SEEN, origin: 'pre-existing' })).toEqual([])
  expect(await gaps(undefined, { verdict: 'not-a-bug' })).toEqual([])
  await one({ ...SEEN, origin: 'pre-existing', evidence: ['.achilles/runs/x/repro/gone.png'] }, 'gone.png does not exist')

  // 1. Goal not met: needs the goal it misses, and a main that shows it.
  await one({ ...SEEN, origin: 'goal-not-met' }, 'goal-not-met with no goal')
  await one({ ...WEB_BASELINE, origin: 'goal-not-met', goal: 'AC1' }, 'goal-not-met cannot rest on result not-reproduced')
  // 2. The main build is proven to be main.
  await one({ ...WEB_BASELINE, 'main-commit': undefined }, 'names no commit it was made from')
  await one({ ...WEB_BASELINE, 'main-commit': 'main' }, 'names no commit it was made from')
  await one({ ...WEB_BASELINE, 'main-commit-date': undefined }, 'no date for its commit')
  await one({ ...WEB_BASELINE, 'main-verified': '' }, 'no recorded check that its commit is on the main branch')
  // 3. Drift: recorded, and within limits, else undetermined.
  await one({ ...WEB_BASELINE, drift: undefined }, 'no drift from the merge-base recorded')
  const HUNKS = [{ file: 'app/DetailsViewModel.kt', summary: 'a loyalty FAQ entry' }, { file: 'res/values/strings.xml', summary: 'a plural string' }]
  const AHEAD = { ...DRIFT_NONE, 'merge-base': '5d1f0aa', direction: 'ahead', ahead: 14, days: 2 }
  // Overlap is judged by the code path, not the file: unrelated hunks are recorded and keep the origin; related ones make it undetermined.
  expect(await gaps({ ...SEEN, origin: 'pre-existing', drift: { ...AHEAD, overlap: { hunks: HUNKS, related: false, reason: 'neither hunk touches the status after the tab closes' } } })).toEqual([])
  await one({ ...SEEN, origin: 'pre-existing', drift: { ...AHEAD, overlap: { hunks: HUNKS } } }, 'with no judgement whether they change')
  await one({ ...SEEN, origin: 'pre-existing', drift: { ...AHEAD, overlap: { hunks: [{ file: 'x.kt' }], related: false, reason: 'r' } } }, 'no file or no summary')
  await one({ ...WEB_BASELINE, drift: { ...AHEAD, overlap: { hunks: HUNKS, related: true, reason: 'rewrites the status mapping' } } }, '14 commits ahead of the merge-base, with commits that change')
  // 3 and 4 (live test 3): related overlap at the tip sends the run to the merge-base build, not to undetermined.
  const RELATED = { ...AHEAD, ahead: 52, overlap: { hunks: HUNKS, related: true, reason: 'a later change rewrites the string the defect names' } }
  const STALE_UND = { ...SEEN, origin: 'undetermined', reason: 'baseline not checked: related overlap at the tip', drift: RELATED }
  await one(STALE_UND, 'no word on a build of the merge-base itself')
  await one({ ...STALE_UND, 'merge-base-build': { available: true, reason: 'CI built 5d1f0aa' } }, 'install it and classify on it')
  expect(await gaps({ ...STALE_UND, 'merge-base-build': { available: false, reason: 'no CI artifact for the merge-base and no local build tooling' } })).toEqual([])
  // 2. days are whole, rounded up.
  await one({ ...WEB_BASELINE, drift: { ...AHEAD, days: 3.99 } }, 'not a whole number')
  // Either direction: a build ahead of the merge-base is measured and limited too.
  await one({ ...SEEN, origin: 'pre-existing', drift: { ...AHEAD, days: 45 } }, '45 days and 14 commits ahead of')
  await one({ ...SEEN, origin: 'pre-existing', drift: { ...DRIFT_NONE, 'merge-base': '5d1f0aa', direction: 'behind', behind: 900, days: 912 } }, '912 days and 900 commits behind')
  expect(await gaps({ ...WEB_BASELINE, origin: 'undetermined', reason: 'baseline not checked: build 912 days behind', 'merge-base-build': { available: false, reason: 'the merge-base build is no longer in CI and the app cannot be built locally' }, drift: { ...DRIFT_NONE, 'merge-base': '5d1f0aa', direction: 'behind', behind: 900, days: 912 } })).toEqual([])
  await one({ ...WEB_BASELINE, drift: { ...AHEAD, direction: 'behind' } }, 'drift.direction says behind')
  await one({ ...WEB_BASELINE, drift: { ...AHEAD, behind: 3 } }, 'not on main\'s line')
  await one({ ...WEB_BASELINE, drift: { ...DRIFT_NONE, 'merge-base': '5d1f0aa' } }, 'is not the merge-base 5d1f0aa')
  // 3. Structured values, not mere presence.
  await one({ ...WEB_BASELINE, 'main-verified': 'exited 0' }, 'no recorded check that its commit is on the main branch')
  await one({ ...WEB_BASELINE, 'main-verified': { ...MAIN_PROOF['main-verified'], exit: 1 } }, 'is not on main, so it is not a main build')
  await one({ ...WEB_BASELINE, 'main-verified': { ...MAIN_PROOF['main-verified'], exit: 128 } }, 'an error of the check')
  await one({ ...DEVICE, 'install-grant': 'x' }, 'names no grant for the install')
  await one({ ...DEVICE, 'install-grant': { ...GRANT, brief: '.achilles/runs/x/briefs/none.md' } }, 'none.md, which does not exist')
  // 6. Where the commit was read: CI metadata counts only when its artifact is the installed file.
  const CI = { kind: 'ci-metadata', ref: 'https://ci.example.test/runs/88123', 'artifact-sha256': 'a'.repeat(64), 'installed-sha256': 'a'.repeat(64) }
  expect(await gaps({ ...DEVICE, 'main-commit-source': CI })).toEqual([])
  await one({ ...DEVICE, 'main-commit-source': { ...CI, 'installed-sha256': 'b'.repeat(64) } }, 'is not the file installed')
  await one({ ...DEVICE, 'main-commit-source': { kind: 'ci-metadata', ref: 'run 1' } }, 'no SHA-256 of the CI artifact')
  await one({ ...DEVICE, 'main-commit-source': undefined }, 'does not say where its commit was read')
  // Live test 4: the check of main's tip, made before deploying or installing, is recorded when the merge-base build is used, with the root-cause paths resolved.
  await one({ ...WEB_BASELINE, 'tip-overlap': undefined }, 'no record of the check against main')
  await one({ ...WEB_BASELINE, 'tip-overlap': { ...TIP, files: [] } }, 'names no root-cause file paths')
  await one({ ...WEB_BASELINE, 'tip-overlap': { ...TIP, 'resolved-by': '' } }, 'how the class and resource names were resolved')
  await one({ ...WEB_BASELINE, 'tip-overlap': { ...TIP, hunks: HUNKS } }, 'tip-overlap hunks with no judgement')
  expect(await gaps({ ...WEB_BASELINE, 'tip-overlap': { ...TIP, hunks: HUNKS, related: true, reason: 'a later change rewrites the string the defect names' } })).toEqual([])
  expect(await gaps({ ...SEEN, origin: 'pre-existing', 'tip-overlap': undefined, drift: { ...AHEAD, overlap: { hunks: [] } } })).toEqual([])
  // The CI digest is of the installed binary inside the artifact; the zip's digest is optional and separate.
  expect(await gaps({ ...DEVICE, 'main-commit-source': { ...CI, 'artifact-zip-sha256': 'c'.repeat(64) } })).toEqual([])
  await one({ ...DEVICE, 'main-commit-source': { ...CI, 'artifact-zip-sha256': 'zip' } }, 'artifact-zip-sha256 is not a SHA-256')
  // 1. A local build: its proof is a clean checkout of the commit and the command.
  const LOCAL = { kind: 'local-build', ref: 'a checkout of 9b07e3d', command: './gradlew assembleDebug', clean: true }
  expect(await gaps({ ...DEVICE, 'main-commit-source': LOCAL })).toEqual([])
  await one({ ...DEVICE, 'main-commit-source': { ...LOCAL, clean: false } }, 'a clean checkout of main-commit')
  await one({ ...DEVICE, 'main-commit-source': { ...LOCAL, command: undefined } }, 'does not record its build command')
  // 5. The signature is matched on the claim: partial stays undetermined unless the claim reproduces.
  await one({ ...SEEN, origin: 'pre-existing', 'signature-match': undefined }, 'no signature match')
  await one({ ...SEEN, origin: 'pre-existing', 'signature-match': 'partial', 'signature-diff': 'the body is reworded' }, 'a partial signature match on main classified pre-existing')
  expect(await gaps({ ...SEEN, origin: 'pre-existing', 'signature-match': 'partial', 'signature-diff': 'the body is reworded', 'claim-reproduced': true })).toEqual([])
  expect(await gaps({ ...SEEN, origin: 'undetermined', reason: 'baseline not checked: partial signature', 'signature-match': 'partial', 'signature-diff': 'the body is reworded' })).toEqual([])
  await one({ ...SEEN, origin: 'pre-existing', 'signature-match': 'partial', 'claim-reproduced': true }, 'without the part that differs')
  await one({ ...SEEN, origin: 'pre-existing', 'signature-match': 'none', 'signature-diff': 'another error' }, 'is not this defect')
  // 6. Criterion reading: still-works failing on both is pre-existing with a reason; change-goal is goal-not-met.
  expect(await gaps({ ...SEEN, origin: 'pre-existing', criterion: 'AC2: the cancel path returns to checkout cleanly', 'criterion-reading': 'still-works', 'not-the-goal': 'AC2 is a still-works criterion; the ticket does not set out to fix the cancel path' })).toEqual([])
  await one({ ...SEEN, origin: 'pre-existing', criterion: 'AC2', 'not-the-goal': 'r' }, 'a criterion with no reading')
  await one({ ...SEEN, origin: 'pre-existing', criterion: 'AC1', 'criterion-reading': 'change-goal', 'not-the-goal': 'r' }, 'against a change-goal criterion')
  // 4. A pre-existing defect that maps to a criterion is the change's goal unless said otherwise.
  await one({ ...SEEN, origin: 'pre-existing', criterion: 'AC1: the legacy return link no longer opens checkout' }, 'it is goal-not-met')
  expect(await gaps({ ...SEEN, origin: 'pre-existing', criterion: 'AC3', 'criterion-reading': 'still-works', 'not-the-goal': 'AC3 asks the tab to close; the status after it is not in this ticket' })).toEqual([])
  await one({ ...SEEN, origin: 'pre-existing', criterion: undefined }, 'names no criterion')
  await one({ ...SEEN, origin: 'goal-not-met', goal: 'AC1', criterion: 'none' }, 'goal-not-met with criterion none')
  // 4. Seen on main: as many attempts as the change build, at a comparable rate.
  await one({ ...SEEN, origin: 'pre-existing', attempts: 2, observed: 2 }, 'main needs at least as many')
  await one({ ...SEEN, origin: 'pre-existing', attempts: 9, observed: 1 }, 'under half the rate')
  expect(await gaps({ ...SEEN, origin: 'worsened', attempts: 9, observed: 1 })).toEqual([])
  // 5. The failure is this defect, on both builds.
  await one({ ...SEEN, origin: 'pre-existing', 'identified-by': undefined }, 'baseline.identified-by')
  await one(WEB_BASELINE, 'reproduction.identified-by', { reproduction: { attempts: 4, observed: 4 } })
  // 6. A device swap names its grant.
  await one({ ...DEVICE, 'install-grant': undefined }, 'names no grant for the install')
  expect((await gaps({ ...DEVICE, method: 'source' })).join('\n')).not.toContain('install-grant')
})

// Web live test: the change build is proven to be the PR under test, and the main build is main, not the change build.
// Shaped after the tester's records (a feature host built from the PR merge ref, staging built from main's tip), with the names made generic.
const MAIN_TIP = 'd4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3'
const MERGE_BASE = '7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b'
const MERGE_REF = 'e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0'
const PR_HEAD = '3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d'
const FEATURE_HOST = 'https://abc-1-dialog-stacking.feature.example.test'
const WEB_CI = (version: string, deploy: string, commit: string) => ({ kind: 'ci-metadata', ref: `CI run for ${version}`, 'build-job': `build job: checked out ${commit.slice(0, 8)}, version ${version}`, 'deploy-job': `deploy job: ${deploy}, image tag ${version}`, 'served-version': `the page served ${version} at the start and end of every attempt` })
const FEATURE_BUILD = { id: FEATURE_HOST, commit: MERGE_REF.slice(0, 8), source: WEB_CI(`abc-1-dialog-stacking-${MERGE_REF.slice(0, 8)}`, 'feature environment', MERGE_REF), 'under-test': 'PR 77', head: PR_HEAD, 'head-check': 'gh pr view 77 --json headRefOid', 'merge-ref': MERGE_REF, base: MERGE_BASE, 'merge-ref-parents': [MERGE_BASE, PR_HEAD], 'merge-ref-verified': { command: `git rev-list --parents -n1 ${MERGE_REF}`, exit: 0 }, target: 'full server-rendered deploy' }
const STAGING_BUILD = { id: 'https://staging.example.test', commit: MAIN_TIP, target: 'full server-rendered deploy' }
const WEB_RECORD = {
  ...BUG,
  reproduction: { attempts: 9, observed: 8, 'identified-by': 'the delete control of the second saved method is named after the first, the claimed signature' },
  baseline: {
    result: 'reproduced', origin: 'pre-existing', method: 'live', platform: 'web', 'change-build': FEATURE_BUILD, 'main-build': STAGING_BUILD,
    'main-commit': MAIN_TIP, 'main-commit-date': '2026-12-18T13:50:03Z', 'main-commit-source': WEB_CI('0.1.500', 'staging', MAIN_TIP),
    'main-verified': { command: `git fetch origin +refs/heads/main:refs/remotes/origin/main && git merge-base --is-ancestor ${MAIN_TIP} origin/main`, exit: 0, against: MAIN_TIP },
    drift: { 'merge-base': MERGE_BASE, direction: 'ahead', ahead: 47, behind: 0, days: 8, overlap: { hunks: [] }, checked: 'git rev-list --count both ways; git diff on the root-cause files: no hunks' },
    'outside-git': [{ what: 'the translation dictionary, served by a translations service at runtime', checked: 'fetched the key on both hosts and compared the text', same: 'yes' }],
    criterion: 'none', 'signature-match': 'full', 'identified-by': 'the same misnamed delete control on staging', attempts: 9, observed: 9, evidence: ['.achilles/runs/x/repro/main-01.png'],
  },
}

test('baselineGaps, web: the change build is the PR under test, and the main build is main and not the change build', async () => {
  const exists = async () => true
  const B = WEB_RECORD.baseline
  const gaps = (baseline: Record<string, unknown>, brief?: string) => baselineGaps({ ...WEB_RECORD, baseline }, exists, brief)
  const one = async (baseline: Record<string, unknown>, needle: string, brief?: string) => expect((await gaps(baseline, brief)).join('\n')).toContain(needle)

  // The generic web record passes: a merge-ref build of the PR, staging built from main's tip, CI metadata without binary digests.
  expect(await gaps(B)).toEqual([])
  expect(await gaps(B, 'Change build: the feature host for PR 77.')).toEqual([])

  // Hole 1, as the tester wrote it: a free-text change build is not a build record.
  await one({ ...B, 'change-build': `${FEATURE_HOST} (PR 77 head 9e8d7c6b5a; page version abc-1-dialog-stacking-${MERGE_REF.slice(0, 8)})` }, 'baseline.change-build: id, commit')
  // Hole 1, structured: the commit seen in the build is neither the PR head nor its merge ref.
  await one({ ...B, 'change-build': { ...FEATURE_BUILD, head: '9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d', 'merge-ref': undefined, base: undefined } }, 'is neither the head 9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d of PR 77 nor its merge ref')
  const HEAD_BUILD = { ...FEATURE_BUILD, commit: PR_HEAD.slice(0, 10), source: WEB_CI(`abc-1-dialog-stacking-${PR_HEAD.slice(0, 8)}`, 'feature environment', PR_HEAD), 'merge-ref': undefined, base: undefined, 'merge-ref-parents': undefined, 'merge-ref-verified': undefined }
  expect(await gaps({ ...B, 'change-build': HEAD_BUILD })).toEqual([])
  // Re-check X1: the record says the head was built, the version served names the merge ref.
  await one({ ...B, 'change-build': { ...HEAD_BUILD, source: FEATURE_BUILD.source } }, `the version served names ${MERGE_REF.slice(0, 8)}, not the change build's commit`)
  // A served version with no commit in it (a version number) is tied to the commit through the build job.
  await one({ ...B, 'main-commit-source': { ...WEB_CI('0.1.500', 'staging', MAIN_TIP), 'build-job': 'build job: version 0.1.500' } }, 'the build job does not name')
  // Re-check X2: a merge ref is a merge of the PR head onto its base, checked with git.
  await one({ ...B, 'change-build': { ...FEATURE_BUILD, 'merge-ref-parents': undefined } }, 'no merge-ref-parents')
  await one({ ...B, 'change-build': { ...FEATURE_BUILD, 'merge-ref-parents': [MERGE_BASE, MAIN_TIP] } }, `not base ${MERGE_BASE} and head ${PR_HEAD}`)
  await one({ ...B, 'change-build': { ...FEATURE_BUILD, 'merge-ref-verified': { command: 'looked at it', exit: 0 } } }, 'no recorded check of the merge ref')
  const UNRELATED = 'aa11bb22cc33dd44ee55ff66aa77bb88cc99dd00'
  const parentsOf = async (sha: string) => (sha === MERGE_REF ? [MERGE_BASE, PR_HEAD] : sha === UNRELATED ? [MAIN_TIP] : undefined)
  const X2 = { ...B, 'change-build': { ...FEATURE_BUILD, commit: UNRELATED, 'merge-ref': UNRELATED, source: WEB_CI(`abc-1-dialog-stacking-${UNRELATED.slice(0, 8)}`, 'feature environment', UNRELATED), 'merge-ref-verified': { command: `git rev-list --parents -n1 ${UNRELATED}`, exit: 0 } } }
  expect((await baselineGaps({ ...WEB_RECORD, baseline: X2 }, exists, undefined, parentsOf)).join('\n')).toContain(`git here gives ${UNRELATED} the parents ${MAIN_TIP}`)
  expect(await baselineGaps(WEB_RECORD, exists, undefined, parentsOf)).toEqual([])
  // Re-check L3: the server says no such commit; the merge ref does not exist, and the record is refused.
  expect((await baselineGaps({ ...WEB_RECORD, baseline: X2 }, exists, undefined, async () => null)).join('\n')).toContain(`merge ref ${UNRELATED} does not exist on the server`)
  // Where the repository does not hold the merge ref, recording goes ahead; mergeRefGaps then holds sign-off and filing.
  expect(await baselineGaps({ ...WEB_RECORD, baseline: X2 }, exists, undefined, async () => undefined)).toEqual([])
  // Re-check H2: with a real merge ref, the commit seen in the build is still the head or that merge ref, not a third commit.
  const OTHER = 'beda4e9b1d8c2e0b9ae3535e5cb935e1a3a04c5e'
  await one({ ...B, 'change-build': { ...FEATURE_BUILD, commit: OTHER, source: WEB_CI(`abc-1-dialog-stacking-${OTHER.slice(0, 8)}`, 'feature environment', OTHER) } }, `the change build's commit ${OTHER} is neither the head`)
  // A merge-ref check that could not run says why; it is then judged at sign-off and filing.
  await one({ ...B, 'change-build': { ...FEATURE_BUILD, 'merge-ref-verified': { command: `git rev-list --parents -n1 ${MERGE_REF}`, exit: 128 } } }, 'exited 128 with no reason')
  expect(await gaps({ ...B, 'change-build': { ...FEATURE_BUILD, 'merge-ref-verified': { command: `git rev-list --parents -n1 ${MERGE_REF}`, exit: 128, reason: 'unavailable: the clone lacks the merge ref after git fetch origin' } } })).toEqual([])
  await one({ ...B, 'change-build': { ...FEATURE_BUILD, base: undefined } }, 'a merge-ref build with no base')
  await one({ ...B, 'change-build': { ...FEATURE_BUILD, 'head-check': '' } }, 'how the head of PR 77 was resolved')
  // ...and a mismatch with the PR or branch the brief puts under test.
  await one(B, 'the brief does not name PR 77', 'Change build: the feature host for PR 771.')

  // Hole 2, as the tester wrote it: a free-text main build, here the feature host.
  await one({ ...B, 'main-build': `${FEATURE_HOST} (PR 77, merge ref ${MERGE_REF.slice(0, 8)})` }, 'baseline.main-build: id, commit')
  // Hole 2, structured: the main build is the feature host, at the merge ref.
  await one({ ...B, 'main-build': { id: `${FEATURE_HOST}/checkout`, commit: MERGE_REF, target: 'full server-rendered deploy' } }, 'the main build is the change build')
  await one({ ...B, 'main-build': { ...STAGING_BUILD, id: FEATURE_HOST } }, 'the main build is the change build')
  await one({ ...B, 'main-build': { ...STAGING_BUILD, commit: MERGE_REF } }, `is not main-commit ${MAIN_TIP}`)
  // On a device both builds share a package id; the commit tells them apart.
  expect(await gaps({ ...B, platform: 'android', 'change-build': { ...FEATURE_BUILD, id: 'com.example.app', source: { kind: 'embedded', ref: 'the about screen' } }, 'main-build': { ...STAGING_BUILD, id: 'com.example.app' }, 'main-commit-source': { kind: 'embedded', ref: 'the about screen' }, restored: true, 'install-grant': GRANT })).toEqual([])

  // (c) CI metadata on the web: the build job's version, the deploy job and the version served, not binary digests.
  await one({ ...B, 'main-commit-source': { ...WEB_CI('0.1.500', 'staging', MAIN_TIP), 'deploy-job': undefined } }, 'build-job, deploy-job and served-version')
  await one({ ...B, 'change-build': { ...FEATURE_BUILD, source: { kind: 'ci-metadata', ref: 'run 1' } } }, 'build-job, deploy-job and served-version')
  // (e) Runtime content held outside git: each dependency says how it was checked.
  await one({ ...B, 'outside-git': [{ what: 'feature flags' }] }, 'outside-git')
  await one({ ...B, 'outside-git': [{ what: 'feature flags', checked: 'read both flag sets', same: 'no' }] }, 'outside-git')
  expect(await gaps({ ...B, 'outside-git': [{ what: 'feature flags', checked: 'read both flag sets', same: 'no', reason: 'the differing flag gates another page' }] })).toEqual([])
  // (f) The same kind of target on both builds, or the difference stated.
  await one({ ...B, 'main-build': { ...STAGING_BUILD, target: 'partial server-rendered deploy' } }, 'a different kind of target')
  expect(await gaps({ ...B, 'main-build': { ...STAGING_BUILD, target: 'partial server-rendered deploy' }, 'target-mismatch': 'the defect is in client markup, rendered the same by both' })).toEqual([])
  await one({ ...B, 'main-build': { id: 'https://staging.example.test', commit: MAIN_TIP } }, 'a different kind of target')
})

test('mergeRefGaps: a merge ref git could not check holds sign-off and filing unless CI metadata names its parents', () => {
  const rec = (check: unknown, verified: Record<string, unknown> = FEATURE_BUILD['merge-ref-verified']) => ({ ...WEB_RECORD, mergeRefCheck: check, baseline: { ...WEB_RECORD.baseline, 'change-build': { ...FEATURE_BUILD, 'merge-ref-verified': verified } } })
  expect(mergeRefGaps(rec({ command: 'git rev-list --parents -n1', exit: 0, parents: [MERGE_BASE, PR_HEAD] }))).toEqual([])
  expect(mergeRefGaps(rec({ command: 'git rev-list --parents -n1', exit: 128 })).join('\n')).toContain(`merge ref ${MERGE_REF} could not be checked here (git exit 128)`)
  expect(mergeRefGaps(rec(undefined)).join('\n')).toContain('could not be checked here')
  const elsewhere = { command: 'git rev-list --parents -n1', exit: 128, reason: 'unavailable', elsewhere: `the build job's checkout log: HEAD is now at ${MERGE_REF.slice(0, 8)} Merge ${PR_HEAD.slice(0, 8)} into ${MERGE_BASE.slice(0, 8)}` }
  expect(mergeRefGaps(rec({ exit: 128 }, elsewhere))).toEqual([])
  // Re-check L3: CI metadata that names the parents but not the merge ref itself does not vouch for that merge ref.
  expect(mergeRefGaps(rec({ exit: 128 }, { ...elsewhere, elsewhere: `Merge ${PR_HEAD.slice(0, 8)} into ${MERGE_BASE.slice(0, 8)}` })).join('\n')).toContain('could not be checked here')
  // A server that says the merge ref does not exist is not overridden by any citation.
  expect(mergeRefGaps(rec({ exit: 128, missing: 'not our ref' }, elsewhere)).join('\n')).toContain('does not exist on the server')
  expect(mergeRefGaps(rec({ exit: 128 }, { ...elsewhere, elsewhere: 'the CI run' })).join('\n')).toContain('could not be checked here')
  expect(mergeRefGaps({ ...WEB_RECORD, baseline: { ...WEB_RECORD.baseline, 'change-build': { ...FEATURE_BUILD, 'merge-ref': undefined } } })).toEqual([])
})

test('a merge ref the clone lacks is fetched and checked; when it stays out of reach the bug is recorded and its filing refused', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  h.write(`${ROOT}/.achilles/runs/x/repro/main-01.png`, 'png')
  await searched($, orchestrator)
  let fetched = false
  let asked = 0
  h.procs.unshift((argv, init) => {
    if (argv[0] !== 'git') return undefined
    if (argv.includes('fetch')) {
      // nobody is there to type a password
      expect(init?.env?.GIT_TERMINAL_PROMPT).toBe('0')
      asked += 1
      return fetched ? '' : { exitCode: 128, stderr: 'fatal: unable to access the remote: connection timed out' }
    }
    if (argv.includes('rev-list')) return fetched ? `${MERGE_REF} ${MERGE_BASE} ${PR_HEAD}\n` : { exitCode: 128, stderr: 'bad object' }
    return undefined
  })
  const brief = (slug: string) => h.write(`${ROOT}/.achilles/runs/x/briefs/${slug}.md`, '# Brief\n\nLoad the `defect-confirmation` skill.\n\nChange under test: PR 77, its feature host.\n')
  brief('repro-mr1')
  await reproduce($, h, orchestrator, { ...WEB_RECORD, 'defect-id': 'ABC-1-D1' }, 'repro-mr1')
  const record = JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`) ?? '{}')
  expect(record.mergeRefCheck.exit).toBe(128)
  expect(asked).toBeGreaterThan(0)
  expect(h.ran.some(r => r.argv.join(' ').includes(`fetch origin ${MERGE_REF}`))).toBe(true)
  expect(h.ran.some(r => r.argv.join(' ').includes('refs/pull/77/merge'))).toBe(true)
  expect(notes(session, orchestrator).join('\n')).toContain('could not be checked here')
  const filing = await $.tool.call(file(orchestrator, { issueType: 'Bug', summary: 'ABC-1-D1 delete control misnamed' }) as never)
  expect(filing.deny).toContain(`merge ref ${MERGE_REF} could not be checked here`)

  // Each fetch records how long it took.
  expect(record.mergeRefCheck.fetched[0]).toMatch(/ms\)$/)

  // The fetch reaches it: checked, recorded with its parents, filing goes through.
  fetched = true
  brief('repro-mr2')
  await reproduce($, h, orchestrator, { ...WEB_RECORD, 'defect-id': 'ABC-1-D1' }, 'repro-mr2')
  expect(JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`) ?? '{}').mergeRefCheck.parents).toEqual([MERGE_BASE, PR_HEAD])
  expect((await $.tool.call(file(orchestrator, { issueType: 'Bug', summary: 'ABC-1-D1 delete control misnamed' }) as never)).deny).toBeUndefined()
})

test('a merge ref the server does not have is refused; a shallow clone fetches it with its parents only', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  h.write(`${ROOT}/.achilles/runs/x/repro/main-01.png`, 'png')
  let server = 'missing'
  let got = false
  h.procs.unshift(argv => {
    if (argv[0] !== 'git') return undefined
    if (argv.includes('--is-shallow-repository')) return 'true\n'
    // the clone is the application's own: its origin serves the PR's head
    if (argv.includes('ls-remote')) return `${PR_HEAD}\trefs/pull/77/head\n`
    if (argv.includes('fetch')) {
      if (server === 'missing') return { exitCode: 128, stderr: `fatal: remote error: upload-pack: not our ref ${MERGE_REF}` }
      got = true
      return ''
    }
    if (argv.includes('rev-list')) return got ? `${MERGE_REF} ${MERGE_BASE} ${PR_HEAD}\n` : { exitCode: 128, stderr: 'bad object' }
    return undefined
  })
  const brief = (slug: string) => h.write(`${ROOT}/.achilles/runs/x/briefs/${slug}.md`, '# Brief\n\nLoad the `defect-confirmation` skill.\n\nChange under test: PR 77, its feature host.\n')
  brief('repro-nr1')
  await reproduce($, h, orchestrator, { ...WEB_RECORD, 'defect-id': 'ABC-1-D1', baseline: { ...WEB_RECORD.baseline, 'change-build': { ...FEATURE_BUILD, 'merge-ref-verified': { command: `git rev-list --parents -n1 ${MERGE_REF}`, exit: 128, reason: 'unavailable', elsewhere: `HEAD is now at ${MERGE_REF.slice(0, 8)} Merge ${PR_HEAD.slice(0, 8)} into ${MERGE_BASE.slice(0, 8)}` } } } }, 'repro-nr1')
  expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)).toBe(false)
  expect(notes(session, orchestrator).join('\n')).toContain(`merge ref ${MERGE_REF} does not exist on the server`)

  // L1: on a shallow clone the fetch takes the merge ref and its parents only.
  server = 'has'
  brief('repro-nr2')
  const before = h.ran.length
  await reproduce($, h, orchestrator, { ...WEB_RECORD, 'defect-id': 'ABC-1-D1' }, 'repro-nr2')
  expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)).toBe(true)
  const after = h.ran.slice(before).map(r => r.argv.join(' '))
  expect(after).toContain(`git fetch --depth=2 origin ${MERGE_REF}`)
  // Once the merge ref's commit is fetched, the PR's merge ref is not fetched as well.
  expect(after.some(a => a.includes('refs/pull/77/merge'))).toBe(false)
})

// Cross-platform: a defect of a product with other client platforms is also checked on their main builds.
const WEB_CHECK = { platform: 'web', status: 'checked', build: { id: 'https://staging.example.test', commit: '9b07e3d', source: { kind: 'deployment-record', ref: 'staging deployment history, entry 412' }, verified: { command: 'git merge-base --is-ancestor 9b07e3d origin/main', exit: 0, against: '2c4e8a1' } }, attempts: 3, observed: 3, 'signature-match': 'full', evidence: ['.achilles/runs/x/repro/web-04.png'] }
/** The defect's own baseline on android, for a record whose own platform is android. */
const ANDROID_BASELINE = { ...WEB_BASELINE, platform: 'android', 'change-build': CHANGE_DEVICE, 'main-build': MAIN_DEVICE, restored: true, 'install-grant': GRANT }
const MULTI = { platforms: ['android', 'web', 'ios'], own: 'android', source: 'tests/capabilities/*.json and app-context.md', checks: [WEB_CHECK, { platform: 'ios', status: 'not-checked', 'reason-kind': 'build-unavailable', reason: 'no iOS main build is published to CI' }] }

test('crossPlatformGaps, called directly: every other platform of the product is checked, not applicable with how it was checked, or not checked for a listed reason', async () => {
  const exists = async (p: string) => p === '.achilles/runs/x/repro/web-04.png'
  const gaps = (cp: unknown, extra: Record<string, unknown> = {}) => crossPlatformGaps({ ...BUG, baseline: ANDROID_BASELINE, ...extra, 'cross-platform': cp }, exists)
  const one = async (cp: unknown, needle: string) => expect((await gaps(cp)).join('\n')).toContain(needle)

  expect(await gaps(SINGLE, { baseline: WEB_BASELINE })).toEqual([])
  expect(await gaps(MULTI)).toEqual([])
  // The record's own platform is the platform the defect was reproduced on.
  expect((await gaps(MULTI, { baseline: WEB_BASELINE })).join('\n')).toContain('own platform android is not the baseline\'s platform web')
  expect(await gaps(undefined, { verdict: 'not-a-bug' })).toEqual([])
  expect(await gaps({ ...MULTI, checks: [WEB_CHECK, { platform: 'ios', status: 'not-applicable', reason: 'the iOS app has no saved cards screen', 'checked-how': 'app-context.md lists no saved cards screen for ios; the ios repository has no such page' }] })).toEqual([])

  await one(undefined, 'no cross-platform record')
  await one({ ...MULTI, platforms: undefined }, "names no client platforms of the product")
  await one({ ...MULTI, own: 'web' }, 'own platform web is checked as another platform')
  await one({ ...MULTI, own: 'macos' }, 'own platform macos is not in platforms')
  await one({ ...MULTI, source: '' }, 'does not say how the platforms were learned')
  await one({ ...MULTI, checks: [WEB_CHECK] }, 'ios has no cross-platform entry')
  // A check: the build and its proof, counts, the signature on the claim, evidence that exists.
  await one({ ...MULTI, checks: [{ ...WEB_CHECK, build: { id: 'staging' } }, MULTI.checks[1]] }, 'web: the build does not say where its commit or version was read')
  // The other platform's main build carries the main build's proof: its commit, where it was read, and that it is on main.
  await one({ ...MULTI, checks: [{ ...WEB_CHECK, build: { ...WEB_CHECK.build, commit: undefined } }, MULTI.checks[1]] }, 'web: the build names no commit')
  await one({ ...MULTI, checks: [{ ...WEB_CHECK, build: { ...WEB_CHECK.build, verified: undefined } }, MULTI.checks[1]] }, 'web: no recorded check that the build')
  await one({ ...MULTI, checks: [{ ...WEB_CHECK, build: { ...WEB_CHECK.build, source: { kind: 'ci-metadata', ref: 'run 9' } } }, MULTI.checks[1]] }, 'build-job, deploy-job and served-version')
  expect(await gaps({ ...MULTI, checks: [{ ...WEB_CHECK, build: { ...WEB_CHECK.build, source: { kind: 'ci-metadata', ref: 'run 9', 'build-job': 'build job: checked out 9b07e3d, version 0.1.500', 'deploy-job': 'staging deploy, tag 0.1.500', 'served-version': 'the page served 0.1.500' } } }, MULTI.checks[1]] })).toEqual([])
  await one({ ...MULTI, checks: [{ ...WEB_CHECK, attempts: 0 }, MULTI.checks[1]] }, 'web: no attempts')
  await one({ ...MULTI, checks: [{ ...WEB_CHECK, observed: 4 }, MULTI.checks[1]] }, 'web: observed 4 of 3 attempts')
  await one({ ...MULTI, checks: [{ ...WEB_CHECK, 'signature-match': undefined }, MULTI.checks[1]] }, 'web: no signature-match')
  await one({ ...MULTI, checks: [{ ...WEB_CHECK, 'signature-match': 'none', observed: 3 }, MULTI.checks[1]] }, 'web: signature-match none, yet observed 3')
  await one({ ...MULTI, checks: [{ ...WEB_CHECK, evidence: [] }, MULTI.checks[1]] }, 'web: no evidence')
  await one({ ...MULTI, checks: [{ ...WEB_CHECK, evidence: ['gone.png'] }, MULTI.checks[1]] }, 'web: the evidence gone.png does not exist')
  // Not applicable needs how it was checked; not checked needs a listed reason.
  await one({ ...MULTI, checks: [WEB_CHECK, { platform: 'ios', status: 'not-applicable', reason: 'no such screen' }] }, 'ios: not-applicable without how it was checked')
  await one({ ...MULTI, checks: [WEB_CHECK, { platform: 'ios', status: 'not-checked', 'reason-kind': 'no time', reason: 'later' }] }, 'ios: not-checked for "no time"')
  await one({ ...MULTI, checks: [WEB_CHECK, { platform: 'ios', status: 'not-checked', 'reason-kind': 'budget' }] }, 'ios: not-checked with no reason')
  await one({ ...MULTI, checks: [WEB_CHECK, WEB_CHECK, MULTI.checks[1]] }, 'web has more than one entry')
})

test('a confirmed bug with no cross-platform record is recorded with a note; sign-off and filing are refused until the reproducer completes it', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  bundle(h, 'abc-1-widget-toggle-20260812-150715')
  h.write(`${ROOT}/.achilles/runs/x/repro/web-04.png`, 'png')
  h.write(`${ROOT}/tests/widget.spec.ts`, "test('TC-2 · [SENTINEL ABC-1-D1] the address sits in its blank @known-defect', () => {})")
  await searched($, orchestrator)

  await reproduce($, h, orchestrator, { ...BUG, 'cross-platform': undefined })
  expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)).toBe(true)
  expect(notes(session, orchestrator).join('\n')).toContain('no cross-platform record')
  const signoff = await $.tool.call(tracker(orchestrator, 'Done') as never)
  expect(signoff.deny).toContain('[SENTINEL ABC-1-D1]: no cross-platform record')
  const filing = await $.tool.call(file(orchestrator, { issueType: 'Bug', summary: 'ABC-1-D1 address in the wrong blank' }) as never)
  expect(filing.deny).toContain('ABC-1-D1: no cross-platform record')

  // The same reproducer completes its report: a multi-platform record with each other platform accounted for.
  h.write(`${ROOT}/${GRANT.brief}`, 'brief')
  await reproduce($, h, orchestrator, { ...BUG, baseline: ANDROID_BASELINE, 'cross-platform': MULTI })
  expect(JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`) ?? '{}')['cross-platform'].checks[0].observed).toBe(3)
  expect((await $.tool.call(tracker(orchestrator, 'Done') as never)).deny).toBeUndefined()
  expect((await $.tool.call(file(orchestrator, { issueType: 'Bug', summary: 'ABC-1-D1 address in the wrong blank' }) as never)).deny).toBeUndefined()
})

// Honest records: what the adapter does with a verdict that is not earned, a blocked return, and several dispatches on
// one defect. Invented shop; the shapes are those of real records.
const ATTEMPTS_DIR = `${ROOT}/.achilles/defect-attempts`
const OPEN_ACCOUNT = { ...HONEST['other-causes'], account: { result: 'not-tested', how: 'the brief gives one gift-card shopper', needs: 'a second gift-card shopper' } }
const without = (o: Record<string, unknown>, ...keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)))
const BLOCKED = { ...without(BUG, 'verdict', 'video', 'evidence', 'baseline', 'cross-platform'), handover: { role: 'reproducer', status: 'blocked' }, 'defect-id': 'ABC-1-D4', 'failing-party': 'outside-service', 'other-causes': OPEN_ACCOUNT, reproduction: { attempts: 3, observed: 3 }, 'blocked-reason': 'one shopper account' }
const comment = ($: EngineInterface, agentId: string, body: string) => $.tool.call({ tool: 'mcp__atlassian__addCommentToJiraIssue', issueIdOrKey: 'ABC-1', commentBody: body, agentId } as never)

test('a bug whose other causes were not tried is unconfirmed: nothing is filed, nobody is asked, and the run may report it as unconfirmed', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await searched($, orchestrator)
  bundle(h, 'abc-1-widget-toggle-20260812-150715')
  // the false bug as it was handed in: verdict bug, one account, a partner's refusal
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D4', 'failing-party': 'outside-service', 'other-causes': OPEN_ACCOUNT }, 'repro-d4')
  expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D4.json`)).toBe(false)
  const said = notes(session, orchestrator).at(-1)!
  expect(said).toContain('ABC-1-D4 is unconfirmed: it needs account: a second gift-card shopper')
  expect(said).toContain('ask nobody')
  expect(said).not.toContain('message this reproducer')
  const filing = await $.tool.call(file(orchestrator, { issueType: 'Bug', summary: 'ABC-1-D4 gift card refused' }) as never)
  expect(filing.deny).toContain('ABC-1-D4 is unconfirmed')
  expect(filing.deny).not.toContain('Dispatch an achilles-reproducer')
  expect((await comment($, orchestrator, 'QA report: AC1 passes. Defect ABC-1-D4 breaks AC2.')).deny).toContain('ABC-1-D4 is unconfirmed')
  expect((await comment($, orchestrator, 'QA report: AC1 passes. Possible defect ABC-1-D4: unconfirmed, needs a second gift-card shopper.')).deny).toBeUndefined()
  // a sentinel on it still refuses the sign-off
  h.write(`${ROOT}/tests/w.spec.ts`, "test('TC-2 · [SENTINEL ABC-1-D4] gift card @known-defect', () => {})")
  expect((await $.tool.call(tracker(orchestrator, 'Done') as never)).deny).toContain('[SENTINEL ABC-1-D4]')
})

test('a blocked return is not a verdict: its placeholder is not recorded, and the verdict on record stays', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  const path = (id: string) => `${CONFIRM_DIR}/ABC-1/${id}.json`
  await reproduce($, h, orchestrator, { ...BLOCKED, verdict: 'not-a-bug' }, 'repro-d4')
  expect(h.files.has(path('ABC-1-D4'))).toBe(false)
  await reproduce($, h, orchestrator, { ...BLOCKED, 'defect-id': 'ABC-1-D5' }, 'repro-d5')
  expect(JSON.parse(h.files.get(`${ATTEMPTS_DIR}/ABC-1/ABC-1-D5.json`)!).dispatches[0]).toMatchObject({ outcome: 'unconfirmed', needs: ['account: a second gift-card shopper'] })
  await reproduce($, h, orchestrator, BUG)
  await reproduce($, h, orchestrator, { ...BLOCKED, 'defect-id': 'ABC-1-D1' }, 'repro-d1b')
  expect(JSON.parse(h.files.get(path('ABC-1-D1'))!)).toMatchObject({ verdict: 'bug' })
})

test('attempts add up across reproducers: a crash seen now and then stays a bug without a video, and a later clean pass does not downgrade it', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await searched($, orchestrator)
  h.write(`${ROOT}/.achilles/runs/x/reports/walk.md`, '# Walk')
  const earlier = [{ source: 'walk', report: '.achilles/runs/x/reports/walk.md', build: 'change', attempts: 4, observed: 1 }, { source: 'walk', report: '.achilles/runs/x/reports/walk.md', build: 'main', attempts: 2, observed: 0 }]
  const rare = { ...WEB_BASELINE, origin: 'undetermined', reason: 'too few attempts on main for a rare crash', attempts: 6 }
  const crash = { ...BUG, 'defect-id': 'ABC-1-D7', reproduction: { attempts: 4, observed: 1, 'identified-by': 'the crash log names the pay screen', earlier }, baseline: rare, video: 'not-captured', 'video-not-captured': 'seen once with no recording running' }
  await reproduce($, h, orchestrator, crash, 'crash-a')
  const read = () => JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D7.json`)!)
  expect(read().verdict).toBe('bug')
  expect(notes(session, orchestrator).join('\n')).toContain('has no video')
  await reproduce($, h, orchestrator, { ...crash, verdict: 'real-in-source', reproduction: { attempts: 12, observed: 0, earlier }, baseline: { ...rare, result: 'not-checked', attempts: 0, evidence: [] } }, 'crash-b')
  expect(read()).toMatchObject({ verdict: 'bug', 'attempts-total': expect.stringContaining('2 of 20 on the change build (4f2a9c1): walk 1/4, crash-a 1/4, crash-b 0/12; 0 of 8 on main') })
  expect(notes(session, orchestrator).at(-1)).toContain('stays `bug`')
  // still the adapter's record: it files
  expect((await $.tool.call(file(orchestrator, { issueType: 'Bug', summary: 'ABC-1-D7 crash' }) as never)).deny).toBeUndefined()
  // a missing reason, and a walk report that is not there, are gaps
  await reproduce($, h, orchestrator, { ...crash, 'defect-id': 'ABC-1-D8', 'video-not-captured': undefined }, 'crash-c')
  expect(notes(session, orchestrator).at(-1)).toContain('video-not-captured')
  await reproduce($, h, orchestrator, { ...crash, 'defect-id': 'ABC-1-D9', reproduction: { ...crash.reproduction, earlier: [{ ...earlier[0], report: 'nowhere.md' }] } }, 'crash-d')
  expect(notes(session, orchestrator).at(-1)).toContain('nowhere.md does not exist')
})

test('a bug is withdrawn when a varied attempt shows the cause, and its sentinel is named as stale', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const read = () => JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)!)
  await reproduce($, h, orchestrator, BUG)
  h.write(`${ROOT}/tests/w.spec.ts`, "test('TC-2 · [SENTINEL ABC-1-D1] blank @known-defect', () => {})")
  await reproduce($, h, orchestrator, { ...BUG, verdict: 'not-a-bug', 'other-causes': {} }, 'second')
  expect(read().verdict).toBe('bug')
  await reproduce($, h, orchestrator, { ...BUG, verdict: 'not-a-bug', reproduction: { attempts: 1, observed: 1 }, 'other-causes': { account: { result: 'is-the-cause', how: 'only the first shopper is refused', tried: { with: 'SHOPPER_B', attempts: 2, observed: 0 } } } }, 'third')
  expect(read().verdict).toBe('not-a-bug')
  expect(notes(session, orchestrator).at(-1)).toContain('stale: [SENTINEL ABC-1-D1]')
})

test('a record that contradicts itself is refused, and evidence it names for a ruled-out cause must exist', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const refused = async (over: Record<string, unknown>, says: string) => {
    await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D3', ...over }, 'repro-d3')
    expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D3.json`)).toBe(false)
    expect(notes(session, orchestrator).at(-1)).toContain(says)
  }
  const noAccount = { reproduction: { ...BUG.reproduction, account: 'none' }, steps: ['Open the document'], 'other-causes': { ...HONEST['other-causes'], account: { result: 'not-plausible', how: 'nobody signs in on this page' } } }
  await refused({ ...noAccount, 'root-cause': [{ layer: 'partner', location: 'n/a', explanation: 'Most likely the sandbox account. Unconfirmed: no second sandbox account to test with.' }] }, 'its own text leaves it open')
  await refused({ 'failing-party': undefined }, 'failing-party')
  await refused({ 'other-causes': { ...HONEST['other-causes'], account: { result: 'ruled-out', how: 'the response shows the fault', 'shown-by': 'gone.json' } } }, 'gone.json does not exist')
  // the product returned it, and only one account was tried
  await refused({ 'other-causes': { ...HONEST['other-causes'], account: { result: 'not-plausible', how: 'only one account was tried' } } }, 'second account')
  // a sentence where a file belongs: the note says what to write instead
  const sentence = 'https://pr-1204.preview.test/version returned 4f2a9c1, equal to the head commit'
  await refused({ 'other-causes': { ...HONEST['other-causes'], build: { result: 'ruled-out', how: 'the version page names the head', 'shown-by': sentence } } }, `other-causes.build.shown-by is not the path of a file: "${sentence}"`)
  expect(notes(session, orchestrator).at(-1)).toContain('Save what it says to a file in your evidence folder and write only that path here')
})

test('a record from an earlier session is counted but not vouched for: a later clean pass neither replaces it nor makes it fileable', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  await searched($, orchestrator)
  const old = JSON.stringify({ ...BUG, recordedBy: { agentId: 'earlier', run: 'qa-old' } })
  h.write(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`, old)
  await reproduce($, h, orchestrator, { ...BUG, verdict: 'real-in-source', reproduction: { attempts: 3, observed: 0 } }, 'later')
  expect(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)).toBe(old)
  expect((await $.tool.call(file(orchestrator, { issueType: 'Bug', summary: 'ABC-1-D1 blank' }) as never)).deny).toContain('was not recorded by the adapter')
})

test('two reproducers of one defect finishing at once: every attempt is kept, and a bug is not turned into not-a-bug', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  const attempts = (id: string) => JSON.parse(h.files.get(`${ATTEMPTS_DIR}/ABC-1/${id}.json`)!).dispatches as { outcome: string }[]
  const recorded = (id: string) => JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/${id}.json`)!)
  const rare = (attempts: number, observed: number) => ({ ...BUG, 'defect-id': 'ABC-1-D7', baseline: { ...WEB_BASELINE, attempts: 40 }, reproduction: { ...BUG.reproduction, attempts, observed } })
  await Promise.all([reproduce($, h, orchestrator, rare(10, 1), 'crash-a'), reproduce($, h, orchestrator, rare(7, 2), 'crash-b')])
  expect(attempts('ABC-1-D7').length).toBe(2)
  expect(recorded('ABC-1-D7')['attempts-total']).toContain('3 of 17 on the change build')
  const quiet = { ...BUG, verdict: 'not-a-bug', 'other-causes': {} }
  await Promise.all([reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D8' }, 'a'), reproduce($, h, orchestrator, { ...quiet, 'defect-id': 'ABC-1-D8' }, 'b')])
  expect(recorded('ABC-1-D8').verdict).toBe('bug')
  await Promise.all([reproduce($, h, orchestrator, { ...quiet, 'defect-id': 'ABC-1-D9' }, 'c'), reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D9' }, 'd')])
  expect(recorded('ABC-1-D9').verdict).toBe('bug')
  expect(attempts('ABC-1-D9').length).toBe(2)
})

// Review of #165 (2026-12-23).
test('a suite in its own repository: the application\'s merge ref is unknown there, so the bug is recorded and waits for the CI metadata', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  h.write(`${ROOT}/.achilles/runs/x/repro/main-01.png`, 'png')
  await searched($, orchestrator)
  h.procs.unshift(argv => {
    if (argv[0] !== 'git') return undefined
    // GitHub's answer for a commit of another repository, and this repository's own PR 77
    if (argv.includes('fetch')) return { exitCode: 128, stderr: `fatal: remote error: upload-pack: not our ref ${MERGE_REF}` }
    if (argv.includes('ls-remote')) return 'aaaabbbbccccddddeeeeffff0000111122223333\trefs/pull/77/head\n'
    if (argv.includes('rev-list') || argv.includes('cat-file')) return { exitCode: 128, stderr: 'bad object' }
    return undefined
  })
  const brief = (slug: string) => h.write(`${ROOT}/.achilles/runs/x/briefs/${slug}.md`, '# Brief\n\nLoad the `defect-confirmation` skill.\n\nChange under test: PR 77, its feature host.\n')
  const checked = (elsewhere?: string) => ({ ...WEB_RECORD, 'defect-id': 'ABC-1-D1', baseline: { ...WEB_RECORD.baseline, 'change-build': { ...FEATURE_BUILD, 'merge-ref-verified': { command: `git rev-list --parents -n1 ${MERGE_REF}`, exit: 128, reason: 'the suite is in its own repository', ...(elsewhere ? { elsewhere } : {}) } } } })
  const filing = () => $.tool.call(file(orchestrator, { issueType: 'Bug', summary: 'ABC-1-D1 delete control misnamed' }) as never)
  brief('repro-sr1')
  await reproduce($, h, orchestrator, checked(), 'repro-sr1')
  expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)).toBe(true)
  expect(notes(session, orchestrator).join('\n')).toContain('not shown to be the application\'s repository')
  expect((await filing()).deny).toContain('cite the CI metadata that names the merge ref')
  // this repository's own PR of the same number is not fetched for it
  expect(h.ran.some(r => r.argv.includes('refs/pull/77/merge'))).toBe(false)
  brief('repro-sr2')
  await reproduce($, h, orchestrator, checked(`HEAD is now at ${MERGE_REF.slice(0, 8)} Merge ${PR_HEAD.slice(0, 8)} into ${MERGE_BASE.slice(0, 8)}`), 'repro-sr2')
  expect((await filing()).deny).toBeUndefined()
})

test('a main build that already contains the change is not main without it', async ($, on) => {
  const exists = async () => true
  const has = (yes: boolean | undefined) => baselineGaps(WEB_RECORD, exists, undefined, undefined, async (commit, build) => (commit === PR_HEAD && build === MAIN_TIP ? yes : undefined))
  expect((await has(true)).join('\n')).toContain(`the main build ${MAIN_TIP} already contains the change`)
  expect(await has(false)).toEqual([])
  expect(await has(undefined)).toEqual([])

  // The adapter asks git, where the clone holds both commits.
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  let merged = true
  h.procs.unshift(argv => (argv[0] !== 'git' ? undefined : argv.includes('cat-file') ? '' : argv.includes('--is-ancestor') ? { exitCode: merged ? 0 : 1 } : undefined))
  await reproduce($, h, orchestrator, BUG)
  expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)).toBe(false)
  expect(notes(session, orchestrator).at(-1)).toContain('already contains the change')
  merged = false
  await reproduce($, h, orchestrator, BUG, 'repro-again')
  expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)).toBe(true)
})

test('baselineGaps: ways of naming a PR, a commit of digits only and work not committed yet are not refused', async () => {
  const exists = async () => true
  const B = WEB_RECORD.baseline
  const gaps = (baseline: Record<string, unknown>, brief?: string) => baselineGaps({ ...WEB_RECORD, baseline }, exists, brief)
  for (const brief of ['Change under test: PR #77.', 'Change under test: #77', 'Change under test: https://example.test/shop/pull/77', 'pull request 77', 'PR-77']) expect(await gaps(B, brief)).toEqual([])
  for (const brief of ['PR #771', 'PR 177', 'the 77 open tickets', 'pull/770']) expect((await gaps(B, brief)).join('\n')).toContain('the brief does not name PR 77')

  // git shortens a commit to seven characters, and those can all be digits
  const digits = '4071935b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f'
  const D = { ...B, 'main-commit': digits, 'main-build': { ...STAGING_BUILD, commit: digits }, 'main-commit-source': { kind: 'ci-metadata', ref: 'run 9', 'build-job': 'checked out 4071935, version 0.1.500', 'deploy-job': 'staging deploy', 'served-version': '0.1.500' } }
  expect(await gaps(D)).toEqual([])
  expect(await gaps({ ...D, 'main-commit-source': { ...D['main-commit-source'], 'served-version': 'shop-4071935' } })).toEqual([])
  expect((await gaps({ ...D, 'main-commit-source': { ...D['main-commit-source'], 'build-job': 'checked out 4071936' } })).join('\n')).toContain('the build job does not name')

  // a developer's own checkout: main's commit, with changes on top that are not committed
  const work = { id: 'http://localhost:4200', commit: MAIN_TIP, source: { kind: 'local-build', ref: 'git rev-parse HEAD', command: 'npm run build', clean: false, uncommitted: 'M src/save.ts' }, 'under-test': 'feat/save', head: MAIN_TIP, 'head-check': 'git rev-parse HEAD', target: 'full server-rendered deploy' }
  expect(await baselineGaps({ ...WEB_RECORD, baseline: { ...B, 'change-build': work } }, exists, 'Change under test: feat/save', undefined, async () => true)).toEqual([])
  expect((await gaps({ ...B, 'change-build': { ...work, source: { ...work.source, uncommitted: '' } } })).join('\n')).toContain('for work not committed yet')
  // main itself is still built from a clean checkout
  expect((await gaps({ ...B, 'main-commit-source': work.source })).join('\n')).toContain('a clean checkout of main-commit')
})

test('crossPlatformGaps: an API with no client of its own names itself, and one with clients accounts for each', async () => {
  const api = { ...BUG, surface: 'api', baseline: { ...WEB_BASELINE, platform: 'api' } }
  const gaps = (cp: unknown) => crossPlatformGaps({ ...api, 'cross-platform': cp }, async () => true)
  const own = { platforms: ['api'], own: 'api', source: 'app-context.md: an HTTP API, no client' }
  expect(await gaps(own)).toEqual([])
  expect((await gaps({ ...own, platforms: ['api', 'web'] })).join('\n')).toContain('web has no cross-platform entry')
  expect(await gaps({ ...own, platforms: ['api', 'web'], checks: [WEB_CHECK] })).toEqual([])
  // a client's defect is not filed under the API
  expect((await crossPlatformGaps({ ...BUG, 'cross-platform': own }, async () => true)).join('\n')).toContain('own platform api is not the baseline\'s platform web')
  expect((await gaps({ platforms: ['web', 'api'], own: 'web', source: 's' })).join('\n')).toContain('names no client platforms')
})

// Review of #170 (2026-12-23).
test('a ticket with an unconfirmed defect is not moved to done by an agent, and a verdict names the defect', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await searched($, orchestrator)
  bundle(h, 'abc-1-widget-toggle-20260812-150715')
  const done = (agent = orchestrator) => $.tool.call(tracker(agent, 'Done') as never)
  expect((await done()).deny).toBeUndefined()
  await reproduce($, h, orchestrator, { ...BLOCKED, 'defect-id': 'ABC-1-D4' }, 'repro-d4')
  expect((await done()).deny).toContain('ABC-1-D4: unconfirmed, needs account: a second gift-card shopper')
  expect((await done()).deny).toContain('DONE_WITH_CONCERNS')
  // the user's own decision, from the main session, is never bound
  expect((await done('main-session')).deny).toBeUndefined()
  // a verdict that leaves it out goes through with a note; one that names it says nothing about it
  expect((await comment($, orchestrator, 'QA report: all criteria pass.')).deny).toBeUndefined()
  expect(notes(session, orchestrator).at(-1)).toContain('it does not name ABC-1-D4')
  expect((await comment($, orchestrator, 'QA report: all criteria pass. ABC-1-D4: unconfirmed, needs a second gift-card shopper.')).deny).toBeUndefined()
  expect(notes(session, orchestrator).filter(n => n.includes('it does not name ABC-1-D4')).length).toBe(1)
  // the filing refusal says who may still file it
  expect((await $.tool.call(file(orchestrator, { issueType: 'Bug', summary: 'ABC-1-D4 gift card refused' }) as never)).deny).toContain('only on the user\'s decision, from the main session')
  // another ticket is not held by it, and a verdict on the defect releases this one
  expect((await $.tool.call({ ...tracker(orchestrator, 'Done'), issueIdOrKey: 'ABC-12' } as never)).deny).toBeUndefined()
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D4' }, 'repro-d4b')
  expect((await done()).deny).toBeUndefined()
})

test('a spec-ambiguity after a confirmed bug keeps the bug, with its question beside it', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await searched($, orchestrator)
  await reproduce($, h, orchestrator, BUG)
  h.write(`${ROOT}/tests/w.spec.ts`, "test('TC-2 · [SENTINEL ABC-1-D1] blank @known-defect', () => {})")
  await reproduce($, h, orchestrator, { ...BUG, verdict: 'spec-ambiguity', question: 'Does AC2 ask for the birth month or the birth date?' }, 'second')
  const record = JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)!)
  expect(record).toMatchObject({ verdict: 'bug', 'open-question': 'Does AC2 ask for the birth month or the birth date?' })
  expect(notes(session, orchestrator).at(-1)).toContain('Put its question in the report beside the bug')
  expect(notes(session, orchestrator).at(-1)).not.toContain('stale')
  expect((await $.tool.call(file(orchestrator, { issueType: 'Bug', summary: 'ABC-1-D1 blank' }) as never)).deny).toBeUndefined()
})

test('video: not-captured is refused for a bug that showed on every attempt, unless its start is gone or it shows private data', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const at = `${CONFIRM_DIR}/ABC-1/ABC-1-D6.json`
  const none = { ...BUG, 'defect-id': 'ABC-1-D6', video: 'not-captured', 'video-not-captured': 'the video was refused, so none is given' }
  await reproduce($, h, orchestrator, none, 'repro-d6a')
  expect(h.files.has(at)).toBe(false)
  expect(notes(session, orchestrator).at(-1)).toContain('showed on every attempt (4 of 4): record it')
  await reproduce($, h, orchestrator, { ...none, 'video-not-captured': 'the month is closed and cannot be opened again', 'not-captured-because': 'state-gone' }, 'repro-d6b')
  expect(h.files.has(at)).toBe(true)
  expect(notes(session, orchestrator).at(-1)).toContain('has no video (the month is closed and cannot be opened again)')
})

// Review of #172 (2026-12-23): a bug that was seen leaves a trace, whatever its record lacks.
const jira = (agentId: string, args: Record<string, unknown>) => ({ tool: 'mcp__claude_ai_Atlassian_MCP__transitionJiraIssue', cloudId: 'acme', issueIdOrKey: 'ABC-1', agentId, ...args })
const WRONG_PATH = { ...BUG, video: '.achilles/runs/x/repro/not-there.mp4' }

test('a refused record of a defect that was seen keeps its sightings: the ticket is not done, and the report may say what it needs', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await searched($, orchestrator)
  bundle(h, 'abc-1-widget-toggle-20260812-150715')
  const at = (id: string) => `${CONFIRM_DIR}/ABC-1/${id}.json`
  const done = () => $.tool.call(jira(orchestrator, { targetStatus: { name: 'Done' } }) as never)
  // seen 4 of 4, with a wrong path to its video
  await reproduce($, h, orchestrator, WRONG_PATH)
  expect(h.files.has(at('ABC-1-D1'))).toBe(false)
  expect(notes(session, orchestrator).at(-1)).toContain('does not exist or is empty')
  expect(notes(session, orchestrator).at(-1)).toContain('ABC-1-D1 was seen 4 of 4')
  expect((await done()).deny).toContain('ABC-1-D1: unconfirmed, needs a complete record')
  // the honest comment goes through; one that calls it a defect does not
  expect((await comment($, orchestrator, 'QA report: AC1 passes. Possible defect ABC-1-D1: unconfirmed, needs a video.')).deny).toBeUndefined()
  expect((await comment($, orchestrator, 'QA report: AC1 passes. Defect ABC-1-D1 breaks AC2.')).deny).toContain('ABC-1-D1 is unconfirmed')
  // the record completed: a bug, and the ticket is as free as with any other
  await reproduce($, h, orchestrator, BUG, 'repro-d1b')
  expect(h.files.has(at('ABC-1-D1'))).toBe(true)
  expect((await done()).deny).toBeUndefined()

  // seen 4 of 4 on a device that could not get its build back; one clean attempt by another does not make it source only
  h.write(`${ROOT}/${GRANT.brief}`, 'brief')
  const device = { ...BUG, 'defect-id': 'ABC-1-D2', baseline: { ...ANDROID_BASELINE, restored: false } }
  await reproduce($, h, orchestrator, device, 'repro-d2')
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D2', verdict: 'real-in-source', reproduction: { attempts: 1, observed: 0 } }, 'repro-d2b')
  expect(h.files.has(at('ABC-1-D2'))).toBe(false)
  expect((await done()).deny).toContain('ABC-1-D2: unconfirmed')

  // refused with nothing seen: no sighting on record and the ticket not held by it; only that one record lacked something
  await reproduce($, h, orchestrator, { ...WRONG_PATH, 'defect-id': 'ABC-1-D3', reproduction: { ...BUG.reproduction, observed: 0 } }, 'repro-d3')
  expect(JSON.parse(h.files.get(`${ATTEMPTS_DIR}/ABC-1/ABC-1-D3.json`)!)).toMatchObject({ dispatches: [], refusals: [{ by: expect.any(String) }] })
  expect((await done()).deny).not.toContain('ABC-1-D3')
})

test('the same reproducer completing its refused record replaces what was kept', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  const agent = await reproduce($, h, orchestrator, WRONG_PATH)
  h.write(`${ROOT}/.achilles/runs/x/reports/repro-d1.md`, `\`\`\`json\n${JSON.stringify(BUG)}\n\`\`\`\n`)
  await $.turn.complete(ended(agent, 'DONE\nThe path is corrected.'))
  expect(JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)!)['attempts-total']).toContain('4 of 4 on the change build')
  expect(JSON.parse(h.files.get(`${ATTEMPTS_DIR}/ABC-1/ABC-1-D1.json`)!).dispatches.length).toBe(1)
})

test('a sighting after a verdict that called it no live bug opens the defect again', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  const done = () => $.tool.call(jira(orchestrator, { targetStatus: { name: 'Done' } }) as never)
  await reproduce($, h, orchestrator, { ...BUG, verdict: 'real-in-source', reproduction: { attempts: 3, observed: 0 } }, 'a')
  expect((await done()).deny).toBeUndefined()
  await reproduce($, h, orchestrator, WRONG_PATH, 'b')
  expect((await done()).deny).toContain('ABC-1-D1: unconfirmed')
  // blocked with nothing seen leaves a verdict as it is
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D2', verdict: 'real-in-source', reproduction: { attempts: 3, observed: 0 } }, 'c')
  await reproduce($, h, orchestrator, { ...BLOCKED, 'defect-id': 'ABC-1-D2', reproduction: { attempts: 1, observed: 0 } }, 'd')
  expect((await done()).deny).not.toContain('ABC-1-D2')
})

test('an unconfirmed defect that was seen is not cleared by a bare not-a-bug or a spec-ambiguity with no question', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const at = (id: string) => `${CONFIRM_DIR}/ABC-1/${id}.json`
  const done = () => $.tool.call(jira(orchestrator, { targetStatus: { name: 'Done' } }) as never)
  const clear = (over: Record<string, unknown>, slug: string) => reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D4', verdict: 'not-a-bug', reproduction: { attempts: 1, observed: 0 }, 'other-causes': {}, ...over }, slug)
  await reproduce($, h, orchestrator, { ...BLOCKED, 'defect-id': 'ABC-1-D4' }, 'repro-d4')
  await clear({}, 'bare')
  expect(h.files.has(at('ABC-1-D4'))).toBe(false)
  expect(notes(session, orchestrator).at(-1)).toContain('intended-by')
  await clear({ verdict: 'spec-ambiguity' }, 'no-question')
  expect(h.files.has(at('ABC-1-D4'))).toBe(false)
  expect((await done()).deny).toContain('ABC-1-D4: unconfirmed')
  // the second account it needed, which shows the account is the cause: cleared, and the ticket is free
  await clear({ 'other-causes': { account: { result: 'is-the-cause', how: 'only the first shopper is refused', tried: { with: 'SHOPPER_B', attempts: 2, observed: 0 } } } }, 'shown')
  expect(JSON.parse(h.files.get(at('ABC-1-D4'))!).verdict).toBe('not-a-bug')
  expect((await done()).deny).toBeUndefined()
})

test('the move to done is read from Jira\'s own arguments; a bare transition id is refused only while a defect is unconfirmed', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  const move = async (args: Record<string, unknown>) => (await $.tool.call(jira(orchestrator, args) as never)).deny
  const moves = [{ targetStatus: { name: 'Done' } }, { targetStatus: { name: 'Tested' } }, { transition: { name: 'Review->Done' } }, { transition: { id: '31' } }, { targetStatus: { id: '31' } }, { transition: '31' }]
  // an ordinary ticket never notices
  for (const m of moves) expect(await move(m)).toBeUndefined()
  await reproduce($, h, orchestrator, { ...BLOCKED, 'defect-id': 'ABC-1-D4' }, 'repro-d4')
  for (const m of moves) expect(await move(m)).toContain('ABC-1-D4: unconfirmed')
  // a bare id says how to go on, and naming the state does
  expect(await move({ transition: { id: '31' } })).toContain('targetStatus: { name:')
  for (const state of ['In Progress', 'In Test', 'Ready for test', 'To be tested', 'Not tested', 'Rework']) expect(await move({ targetStatus: { name: state } })).toBeUndefined()
  expect(await move({ transition: { name: 'Start Progress' } })).toBeUndefined()
  // a sprint move or a closure that is no sign-off changes nothing
  expect(await move({ assignToBacklog: true })).toBeUndefined()
  expect(await move({ targetStatus: { name: "Won't do" } })).toBeUndefined()
})

test('an unconfirmed defect of an earlier session still holds the move to done', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  h.write(`${ATTEMPTS_DIR}/ABC-1/ABC-1-D4.json`, JSON.stringify({ ticket: 'ABC-1', 'defect-id': 'ABC-1-D4', dispatches: [{ by: 'earlier', at: '2026-12-22T10:00:00.000Z', outcome: 'unconfirmed', needs: ['account: a second shopper'], rows: [{ source: 'repro', build: 'change', attempts: 3, observed: 3 }] }] }))
  expect((await $.tool.call(jira(orchestrator, { targetStatus: { name: 'Done' } }) as never)).deny).toContain('ABC-1-D4: unconfirmed, needs account: a second shopper')
})

test('a squash-merged change is found in the main build by the commit it was merged as', async () => {
  const squash = 'b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6'
  const B = WEB_RECORD.baseline
  const gaps = (mergedAs?: string) => baselineGaps({ ...WEB_RECORD, baseline: { ...B, 'change-build': { ...FEATURE_BUILD, ...(mergedAs ? { 'merged-as': mergedAs } : {}) } } }, async () => true, undefined, undefined, async (commit, build) => build === MAIN_TIP && commit === squash)
  expect((await gaps(squash)).join('\n')).toContain(`already contains the change (git merge-base --is-ancestor ${squash}`)
  expect(await gaps()).toEqual([])
  expect((await gaps('main')).join('\n')).toContain('merged-as')
})

// Second review of #172 (2026-12-23).
/** A reproducer that handed back answers again, with its report as it is or with a new record. */
async function answers($: EngineInterface, h: Harness, agent: string, slug: string, verdict?: unknown) {
  if (verdict !== undefined) h.write(`${ROOT}/.achilles/runs/x/reports/${slug}.md`, `\`\`\`json\n${JSON.stringify(verdict)}\n\`\`\`\n`)
  await $.turn.complete(ended(agent, 'DONE\nSee the report.'))
}
const BARE = { ...BUG, verdict: 'not-a-bug', reproduction: { attempts: 1, observed: 0 }, 'other-causes': {} }

test('a reproducer does not take back its own sighting without proof, whether its record was refused or confirmed', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  const read = (id: string) => JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/${id}.json`) ?? '{}').verdict
  const done = async () => (await $.tool.call(jira(orchestrator, { targetStatus: { name: 'Done' } }) as never)).deny
  // refused with 4 of 4, then a bare not-a-bug, twice; a real-in-source; a spec-ambiguity with no question
  const a = await reproduce($, h, orchestrator, WRONG_PATH, 'a')
  for (const over of [{}, {}, { verdict: 'real-in-source' }, { verdict: 'spec-ambiguity' }]) {
    await answers($, h, a, 'a', { ...BARE, ...over })
    expect(read('ABC-1-D1')).toBeUndefined()
    expect(await done()).toContain('ABC-1-D1: unconfirmed')
  }
  // completing it as a bug stays free
  await answers($, h, a, 'a', BUG)
  expect(read('ABC-1-D1')).toBe('bug')
  expect(await done()).toBeUndefined()
  // confirmed with 4 of 4, then the same three
  for (const over of [{}, { verdict: 'real-in-source' }, { verdict: 'spec-ambiguity', question: 'Which blank?' }]) {
    await answers($, h, a, 'a', { ...BARE, ...over })
    expect(read('ABC-1-D1')).toBe('bug')
  }
  // with proof it withdraws its own bug
  await answers($, h, a, 'a', { ...BARE, 'intended-by': 'AC2: the address goes in that blank' })
  expect(read('ABC-1-D1')).toBe('not-a-bug')
  expect(await done()).toBeUndefined()
})

test('an old record read again does not overwrite a newer verdict; one that is still the last word is read again', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  const read = () => JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`) ?? '{}').verdict
  const a = await reproduce($, h, orchestrator, BUG, 'a')
  await reproduce($, h, orchestrator, { ...BARE, 'other-causes': { account: { result: 'is-the-cause', how: 'only the first shopper is refused', tried: { with: 'SHOPPER_B', attempts: 2, observed: 0 } } } }, 'b')
  expect(read()).toBe('not-a-bug')
  // messaged about something else, its report unchanged
  await answers($, h, a, 'a')
  expect(read()).toBe('not-a-bug')
  // a new record of the same reproducer is read
  await answers($, h, a, 'a', { ...BUG, summary: 'seen again with SHOPPER_B' })
  expect(read()).toBe('bug')
  // refused for a file that was missing, which is there now: the same record is taken
  const c = await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D2', evidence: ['.achilles/runs/x/repro/late.png'] }, 'c')
  expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D2.json`)).toBe(false)
  h.write(`${ROOT}/.achilles/runs/x/repro/late.png`, 'png')
  await answers($, h, c, 'c')
  expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D2.json`)).toBe(true)
})

test('an attempts file changed or broken after the adapter wrote it holds the ticket', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  const done = async () => (await $.tool.call(jira(orchestrator, { targetStatus: { name: 'Done' } }) as never)).deny
  await reproduce($, h, orchestrator, { ...BLOCKED, 'defect-id': 'ABC-1-D4' }, 'repro-d4')
  const path = `${ATTEMPTS_DIR}/ABC-1/ABC-1-D4.json`
  for (const text of [h.files.get(path)!.replace('"unconfirmed"', '"not-a-bug"'), '{}', 'not json']) {
    h.write(path, text)
    expect(await done()).toContain('ABC-1-D4: unconfirmed, needs its reproducer again')
  }
  // a refused record that saw nothing does not write it clean
  await reproduce($, h, orchestrator, { ...WRONG_PATH, 'defect-id': 'ABC-1-D4', reproduction: { ...BUG.reproduction, observed: 0 } }, 'repro-d4a')
  expect(await done()).toContain('ABC-1-D4: unconfirmed, needs its reproducer again')
  // a fresh dispatch writes it anew
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D4' }, 'repro-d4b')
  expect(await done()).toBeUndefined()
})

test('Tested is a done state only as the whole name; what main reads as done still is', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  await reproduce($, h, orchestrator, { ...BLOCKED, 'defect-id': 'ABC-1-D4' }, 'repro-d4')
  const move = async (args: Record<string, unknown>) => (await $.tool.call(jira(orchestrator, args) as never)).deny
  for (const name of ['Tested', 'tested', ' TESTED ', 'Done', 'QA complete', 'Closed', 'Resolved - fixed', 'Accepted', 'Released']) expect(await move({ targetStatus: { name } })).toContain('ABC-1-D4')
  expect(await move({ transition: { name: 'In test->Tested' } })).toContain('ABC-1-D4')
  for (const name of ['Not yet tested', 'To be QA tested', 'Needs to be fully tested', 'Ready to get tested', 'Dev tested', 'Tested: failed', 'Untested']) expect(await move({ targetStatus: { name } })).toBeUndefined()
})

test('what holds a ticket and what frees it: a proven not-a-bug, a state given by its id, a record with no usable id', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const done = async () => (await $.tool.call(jira(orchestrator, { targetStatus: { name: 'Done' } }) as never)).deny
  const byId = async () => (await $.tool.call({ tool: 'mcp__linear__save_issue', id: 'ABC-1', stateId: '3f2a9b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c', agentId: orchestrator } as never)).deny
  // refused, seen 4 of 4, with an id that belongs to no ticket: named in the note, and nothing is kept under this ticket
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1' }, 'bad-id')
  expect(notes(session, orchestrator).at(-1)).toContain('the defect id must be <ticket>-D<n>')
  expect([...h.files.keys()].some(p => p.startsWith(`${ATTEMPTS_DIR}/`))).toBe(false)
  expect(await byId()).toBeUndefined()
  // explained by a rule; a later sighting whose record is refused does not open it again
  await reproduce($, h, orchestrator, { ...BARE, 'intended-by': 'AC2: the address goes in that blank' }, 'a')
  await reproduce($, h, orchestrator, WRONG_PATH, 'b')
  expect(await done()).toBeUndefined()
  // an open one holds a move by id too
  await reproduce($, h, orchestrator, { ...BLOCKED, 'defect-id': 'ABC-1-D4' }, 'c')
  expect(await byId()).toContain('ABC-1-D4: unconfirmed')
})

// The way back for a record that was refused or incomplete: a fresh reproducer. The orchestrator has no tool to message one that handed back.
const COMPLETION = (slug: string, change = 'PR 1, its preview build') => `# Brief\n\nLoad the \`defect-confirmation\` skill. Complete the record of ABC-1-D1 (schemas/subagent-returns/defect-repro.schema.json).\n\nChange under test: ${change}.\n\nMissing: the captioned video. Earlier: 4 of 4 on the change build (.achilles/runs/x/reports/${slug}.md); captures .achilles/runs/x/repro/04.png.\n`

test('a refused record is completed by a fresh reproducer: its attempts are added to the first ones, and the ticket is free', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await searched($, orchestrator)
  bundle(h, 'abc-1-widget-toggle-20260812-150715')
  const done = async () => (await $.tool.call(jira(orchestrator, { targetStatus: { name: 'Done' } }) as never)).deny
  await reproduce($, h, orchestrator, WRONG_PATH, 'first')
  // the note names a way the orchestrator has
  const said = notes(session, orchestrator).at(-1)!
  expect(said).toContain('Dispatch a fresh achilles-reproducer')
  expect(said).toContain('.achilles/runs/x/reports/first.md')
  expect(said).not.toMatch(/message (this|the same|the) reproducer/i)
  expect(await done()).toContain('dispatch a fresh reproducer once for ABC-1-D1')

  h.write(`${ROOT}/.achilles/runs/x/briefs/second.md`, COMPLETION('first'))
  // it copied the first one's attempts from its brief as well: they count once
  const earlier = [{ source: 'first', report: './.achilles/runs/x/reports/first.md', build: 'change', attempts: 4, observed: 4 }]
  const second = await reproduce($, h, orchestrator, { ...BUG, reproduction: { ...BUG.reproduction, attempts: 1, observed: 1, earlier }, baseline: { ...WEB_BASELINE, attempts: 1 } }, 'second')
  const record = JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)!)
  expect(record.recordedBy.agentId).toBe(second)
  expect(record['attempts-total']).toContain('5 of 5 on the change build (4f2a9c1): first 4/4, second 1/1')
  expect(await done()).toBeUndefined()
  expect((await $.tool.call(file(orchestrator, { issueType: 'Bug', summary: 'ABC-1-D1 blank' }) as never)).deny).toBeUndefined()
})

test('a fresh reproducer may cite the first one\'s video, watch record and captures by path', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  const at = (n: string) => `${ROOT}/.achilles/runs/x/repro/${n}`
  const steps = ['Open the document', 'Click Save', 'See the address in the birth-month blank']
  h.write(at('D1.mp4'), 'mp4')
  h.write(at('D1.json'), JSON.stringify({ steps: [['Open the document', 'goto'], ['Click Save', 'click'], ['The address is in the birth-month blank', 'expect']].map(([caption, action], i) => ({ n: i + 1, caption, action, atMs: i * 3000 })), video: {}, closing: { expected: 'e', actual: 'the address in the birth-month blank', verdict: 'reproduced' } }))
  const frames = steps.map((_, i) => ({ n: i + 1, atMs: 1000 * i, frameAtMs: 1000 * i, frame: at(`D1.watch/reproducer/0${i + 1}.png`), kind: 'step' }))
  for (const f of frames) h.write(f.frame, 'png')
  h.write(at('D1.watch-reproducer.json'), JSON.stringify({ video: at('D1.mp4'), videoSha256: 'a'.repeat(64), by: 'reproducer', size: { durationMs: 60000 }, frames, reproduction: steps.map((step, i) => ({ step, frame: i + 1, seen: true, note: `frame ${i + 1} shows this step` })) }))
  const filmed = { ...BUG, steps, video: '.achilles/runs/x/repro/D1.mp4' }
  await reproduce($, h, orchestrator, { ...filmed, 'failing-party': undefined }, 'first')
  expect(h.files.has(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)).toBe(false)
  await reproduce($, h, orchestrator, { ...filmed, reproduction: { ...BUG.reproduction, attempts: 1, observed: 1 }, baseline: { ...WEB_BASELINE, attempts: 1 } }, 'second')
  expect(JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)!).video).toBe('.achilles/runs/x/repro/D1.mp4')
})

test('a bug recorded without where else it happens, or with a merge ref nobody could check, is completed by a fresh reproducer too', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await searched($, orchestrator)
  h.write(`${ROOT}/.achilles/runs/x/repro/main-01.png`, 'png')
  h.write(`${ROOT}/tests/w.spec.ts`, "test('TC-2 · [SENTINEL ABC-1-D1] blank @known-defect', () => {})")
  const total = () => JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)!)['attempts-total']
  const signoff = async () => (await $.tool.call(tracker(orchestrator, 'Done') as never)).deny
  const way = (text: string) => {
    expect(text).toMatch(/dispatch a fresh/i)
    expect(text).not.toMatch(/message (this|the same|the) reproducer|the same reproducer returns/i)
  }
  await reproduce($, h, orchestrator, { ...BUG, 'cross-platform': undefined }, 'a')
  way(notes(session, orchestrator).find(n => n.includes('without saying where else it happens'))!)
  way((await signoff())!)
  await reproduce($, h, orchestrator, { ...BUG, reproduction: { ...BUG.reproduction, attempts: 1, observed: 1 }, baseline: { ...WEB_BASELINE, attempts: 1 } }, 'b')
  expect(total()).toContain('5 of 5 on the change build')
  expect(await signoff()).toBeUndefined()

  // the merge ref: out of reach for the first, cited from CI by the fresh one
  const mr = (elsewhere?: string) => ({ ...WEB_RECORD, 'defect-id': 'ABC-1-D2', baseline: { ...WEB_RECORD.baseline, 'change-build': { ...FEATURE_BUILD, 'merge-ref-verified': { command: `git rev-list --parents -n1 ${MERGE_REF}`, exit: 128, reason: 'no network', ...(elsewhere ? { elsewhere } : {}) } } } })
  for (const slug of ['c', 'd']) h.write(`${ROOT}/.achilles/runs/x/briefs/${slug}.md`, '# Brief\n\nLoad the `defect-confirmation` skill.\n\nChange under test: PR 77.\n')
  await reproduce($, h, orchestrator, mr(), 'c')
  way(notes(session, orchestrator).find(n => n.includes('whose parents could not be checked'))!)
  const filing = async () => (await $.tool.call(file(orchestrator, { issueType: 'Bug', summary: 'ABC-1-D2 misnamed' }) as never)).deny
  expect(await filing()).toContain('could not be checked here')
  await reproduce($, h, orchestrator, mr(`HEAD is now at ${MERGE_REF} Merge ${PR_HEAD} into ${MERGE_BASE}`), 'd')
  expect(await filing()).toBeUndefined()
})

test('a hand-back waits for the fresh reproducer, and is delivered with its record in place', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  await reproduce($, h, orchestrator, WRONG_PATH, 'first')
  h.write(`${ROOT}/.achilles/runs/x/briefs/second.md`, COMPLETION('first'))
  const second = await spawnExpert($, h, 'reproducer', orchestrator, 'Read `.achilles/runs/x/briefs/second.md` first; write your report to `.achilles/runs/x/reports/second.md`.')
  const before = h.prompts.length
  await $.turn.complete(ended(orchestrator, 'DONE_WITH_CONCERNS\nDefect ABC-1-D1: its record is being completed.'))
  expect(h.prompts.length).toBe(before)
  h.write(`${ROOT}/.achilles/runs/x/reports/second.md`, `\`\`\`json\n${JSON.stringify(BUG)}\n\`\`\`\n`)
  await $.turn.complete(ended(second, 'DONE\nSee the report.'))
  expect(JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)!).verdict).toBe('bug')
  expect(h.prompts.length).toBe(before + 1)
  expect(h.prompts.at(-1)).not.toContain('Unconfirmed defects: ABC-1-D1')
})

test('a run that ends with a refused record leaves the way open: a later run\'s reproducer completes it', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator } = await setup($, h)
  await reproduce($, h, orchestrator, WRONG_PATH, 'first')
  await $.turn.complete(ended(orchestrator, 'DONE_WITH_CONCERNS\nDefect ABC-1-D1: unconfirmed, needs its video.'))
  expect(h.prompts.at(-1)).toContain('Unconfirmed defects: ABC-1-D1')
  const next = await startRun($, h)
  expect((await $.tool.call(jira(next, { targetStatus: { name: 'Done' } }) as never)).deny).toContain('ABC-1-D1: unconfirmed')
  await reproduce($, h, next, BUG, 'second')
  expect((await $.tool.call(jira(next, { targetStatus: { name: 'Done' } }) as never)).deny).toBeUndefined()
})

const STOPS = 'do not dispatch for it again'
const SENDS = /dispatch a fresh/i
test('one fresh dispatch per defect: from the second record that lacks something the notes say stop, also after a restart', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await searched($, orchestrator)
  const last = () => notes(session, orchestrator).at(-1)!
  const done = async (agent = orchestrator) => (await $.tool.call(jira(agent, { targetStatus: { name: 'Done' } }) as never)).deny!
  const filing = async () => (await $.tool.call(file(orchestrator, { issueType: 'Bug', summary: 'ABC-1-D1 blank' }) as never)).deny!
  const stopped = (text: string) => {
    expect(text).toContain(STOPS)
    expect(text).toContain('DONE_WITH_CONCERNS')
    expect(text).not.toMatch(SENDS)
  }
  await reproduce($, h, orchestrator, WRONG_PATH, 'r1')
  expect(last()).toMatch(SENDS)
  expect(await done()).toMatch(SENDS)
  for (const slug of ['r2', 'r3', 'r4']) {
    await reproduce($, h, orchestrator, WRONG_PATH, slug)
    stopped(last())
    stopped(await done())
    expect(await filing()).not.toMatch(SENDS)
  }
  // the count is on disk: another run, and another session that kept no hashes, go on from it
  await $.turn.complete(ended(orchestrator, 'DONE_WITH_CONCERNS\nDefect ABC-1-D1: unconfirmed, needs its video.'))
  const next = await startRun($, h)
  stopped(await done(next))
  await reproduce($, h, next, WRONG_PATH, 'r5')
  stopped(notes(session, next).at(-1)!)
  // what was missing is there: that one try is recorded, the ticket is free and the count is gone
  await reproduce($, h, next, BUG, 'r6')
  expect((await $.tool.call(jira(next, { targetStatus: { name: 'Done' } }) as never)).deny).toBeUndefined()
  expect(JSON.parse(h.files.get(`${ATTEMPTS_DIR}/ABC-1/ABC-1-D1.json`)!).refusals).toBeUndefined()
})

test('the count of an earlier session is read from its file', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  h.write(`${ATTEMPTS_DIR}/ABC-1/ABC-1-D1.json`, JSON.stringify({ ticket: 'ABC-1', 'defect-id': 'ABC-1-D1', refusals: [{ by: 'earlier', at: '2026-12-22T10:00:00.000Z', lacks: ['no video'] }], dispatches: [{ by: 'earlier', at: '2026-12-22T10:00:00.000Z', outcome: 'unconfirmed', needs: ['a complete record (no video)'], rows: [{ source: 'x', build: 'change', attempts: 3, observed: 3 }] }] }))
  await reproduce($, h, orchestrator, WRONG_PATH, 'r2')
  expect(notes(session, orchestrator).at(-1)).toContain(STOPS)
})

test('nobody is sent for what a dispatch cannot supply, nor after a return that was no refusal', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const last = () => notes(session, orchestrator).at(-1)!
  const done = async () => (await $.tool.call(jira(orchestrator, { targetStatus: { name: 'Done' } }) as never)).deny!
  // a device that is not back on its build
  h.write(`${ROOT}/${GRANT.brief}`, 'brief')
  const stuck = { ...BUG, 'cross-platform': MULTI, baseline: { ...ANDROID_BASELINE, restored: false } }
  await reproduce($, h, orchestrator, stuck, 'a')
  expect(last()).toContain('cannot come from another dispatch')
  expect(last()).not.toMatch(SENDS)
  expect(await done()).not.toMatch(SENDS)
  // the same with a video missing as well: that part can be filmed
  await reproduce($, h, orchestrator, { ...stuck, 'defect-id': 'ABC-1-D2', video: WRONG_PATH.video }, 'b')
  expect(last()).toMatch(SENDS)
  // a second account nobody has
  await reproduce($, h, orchestrator, { ...BLOCKED, 'defect-id': 'ABC-1-D4' }, 'c')
  expect(await done()).toContain(`ABC-1-D1, ABC-1-D4: ${STOPS}`)
  // refused once, then a fresh one that clears nothing: nobody is sent a third time
  await reproduce($, h, orchestrator, { ...BARE, 'defect-id': 'ABC-1-D2' }, 'd')
  expect(await done()).toContain(`ABC-1-D1, ABC-1-D2, ABC-1-D4: ${STOPS}`)
  expect(await done()).not.toMatch(SENDS)
})

test('records with no block, and bugs recorded without where else they happen, are counted too', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  const last = () => notes(session, orchestrator).at(-1)!
  for (const slug of ['a', 'b']) h.write(`${ROOT}/.achilles/runs/x/briefs/${slug}.md`, COMPLETION('x'))
  await reproduce($, h, orchestrator, { nothing: true }, 'a')
  expect(last()).toMatch(SENDS)
  await reproduce($, h, orchestrator, { nothing: true }, 'b')
  expect(last()).toContain(STOPS)

  h.write(`${ROOT}/tests/w.spec.ts`, "test('TC-2 · [SENTINEL ABC-1-D2] blank @known-defect', () => {})")
  const signoff = async () => (await $.tool.call(tracker(orchestrator, 'Done') as never)).deny!
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D2', 'cross-platform': undefined }, 'c')
  expect(last()).toMatch(SENDS)
  expect(await signoff()).toMatch(SENDS)
  await reproduce($, h, orchestrator, { ...BUG, 'defect-id': 'ABC-1-D2', 'cross-platform': undefined }, 'd')
  expect(last()).toContain(STOPS)
  expect(await signoff()).not.toMatch(SENDS)
  expect(await signoff()).toContain(`ABC-1-D2: ${STOPS}`)
})

test('a report that was there before the dispatch is not the fresh reproducer\'s own', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  await reproduce($, h, orchestrator, WRONG_PATH, 'first')
  h.write(`${ROOT}/.achilles/runs/x/briefs/second.md`, COMPLETION('first'))
  const second = await spawnExpert($, h, 'reproducer', orchestrator, 'Read `.achilles/runs/x/briefs/second.md` first; write your report to `.achilles/runs/x/reports/first.md`.')
  expect(notes(session, orchestrator).at(-1)).toContain('already holds a report')
  const attempts = () => JSON.parse(h.files.get(`${ATTEMPTS_DIR}/ABC-1/ABC-1-D1.json`)!).dispatches
  // a turn with no status word: it is still at work, whatever that file holds
  await $.turn.complete(ended(second, 'Waiting for my spec run.'))
  await $.turn.complete(ended(second, 'DONE\nNothing written.'))
  expect(attempts().length).toBe(1)
  expect(notes(session, orchestrator).at(-1)).toContain('carries no defect-repro JSON block')
  // one that writes its own over it is read
  const third = await spawnExpert($, h, 'reproducer', orchestrator, 'Read `.achilles/runs/x/briefs/second.md` first; write your report to `.achilles/runs/x/reports/first.md`.')
  h.write(`${ROOT}/.achilles/runs/x/reports/first.md`, `\`\`\`json\n${JSON.stringify(BUG)}\n\`\`\`\n`)
  await $.turn.complete(ended(third, 'DONE\nSee the report.'))
  expect(JSON.parse(h.files.get(`${CONFIRM_DIR}/ABC-1/ABC-1-D1.json`)!).recordedBy.agentId).toBe(third)
})

test('a held hand-back does not wait for a record that takes too long, nor fall with one that fails', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  let { orchestrator } = await setup($, h)
  const held = async (slug: string) => {
    const agent = await spawnExpert($, h, 'reproducer', orchestrator, `Read \`.achilles/runs/x/briefs/${slug}.md\` first; write your report to \`.achilles/runs/x/reports/${slug}.md\`.`)
    await $.turn.complete(ended(orchestrator, 'DONE_WITH_CONCERNS\nStill completing ABC-1-D1.'))
    h.write(`${ROOT}/.achilles/runs/x/reports/${slug}.md`, `\`\`\`json\n${JSON.stringify({ ...WEB_RECORD, 'defect-id': 'ABC-1-D1' })}\n\`\`\`\n`)
    return agent
  }
  // git hangs: the hand-back goes out after 20 seconds, not before
  let release = () => {}
  const hang = new Promise<void>(done => (release = done))
  h.world.hang = argv => (argv[0] === 'git' && argv.includes('rev-list') ? hang : undefined)
  const slow = await held('slow')
  const before = h.prompts.length
  const turn = $.turn.complete(ended(slow, 'DONE\nSee the report.'))
  await h.clock.advance(19_000)
  expect(h.prompts.length).toBe(before)
  await h.clock.advance(2_000)
  expect(h.prompts.length).toBe(before + 1)
  release()
  h.world.hang = undefined
  await turn

  // the record cannot be written: the hand-back goes out all the same
  orchestrator = await startRun($, h)
  h.world.full = /\/\.achilles\/defect-/
  const failing = await held('failing')
  const sent = h.prompts.length
  await $.turn.complete(ended(failing, 'DONE\nSee the report.')).catch(() => undefined)
  expect(h.prompts.length).toBe(sent + 1)
})
