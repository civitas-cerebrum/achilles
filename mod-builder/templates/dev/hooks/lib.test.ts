import { expect, test } from 'claude-code/testing'

import type { StageConfig, StageRun } from '../types'
import {
  COMMAND, TOOLS, appUrlFor, askPrompt, brief, checkStage, following, isDraftCreate, isPrCreate, isPrReady, keepPrompt, mergeReported, offerPrompt,
  outcomeText, parseArgs, parseResult, prsForTicket, readyCheck, readyTarget, reportedJql, reportedText, setupPrompt, startPrompt, ticketOf,
} from './lib'

// A team's config as config/stage.json carries it; nothing in the module knows these values.
const stage: StageConfig = {
  tracker: { kind: 'jira', label: 'Jira', site: 'example.atlassian.net', project: 'ABC', keyPattern: '^[A-Z][A-Z0-9]+-\\d+$', reportedTypes: ['Story', 'Bug'], followReported: true },
  code: { host: 'github', repos: ['example/web'] },
  envs: [
    { id: 'local', name: 'Local stack', description: 'the e2e stack with the PR branch built', appUrl: 'https://app.local.test', needsAccount: false, notes: ['The run creates its own accounts.'] },
    { id: 'shared', name: 'Shared backend', description: 'your frontend against the shared backend', appUrl: '', needsAccount: true, notes: ['Needs the VPN.'] },
  ],
  defaultEnv: 'local',
  workspace: { note: 'QA runs in the separate test project.', inRepo: false },
  brief: { rules: [{ id: 'no-video', title: 'No video', text: 'Record no videos on a developer machine.' }], dataRule: 'Each run owns its data.' },
  comment: { maxQuestions: 3, maxWords: 150, keepPolicy: 'its failure would hurt users or revenue.' },
  handover: { requireDraft: true, readyWarning: true },
  poll: { minutes: 10 },
}
const manual: StageConfig = { ...stage, tracker: { ...stage.tracker, kind: 'manual', label: 'the team board', site: null, project: null, followReported: false } }

const pr = { repo: 'example/web', number: 812, url: 'https://github.com/example/web/pull/812', branch: 'feature/ABC-1234-bulk-edit', headSha: 'abc1234def5678', isDraft: true, title: 'Bulk edit' }
const runOf = (over: Partial<StageRun> = {}): StageRun => ({ id: 'qs-1', pr, ticket: 'ABC-1234', env: 'local', devCwd: '/dev', dir: '/ws/.achilles/m/qs-1', sessionId: 's', status: 'running', startedAt: 0, ...over })

test('the stage config is checked before use', async () => {
  expect(checkStage(stage)).toEqual({ stage })
  expect(checkStage(manual)).toEqual({ stage: manual })
  expect('error' in checkStage({ ...stage, defaultEnv: 'prod' })).toBe(true)
  expect('error' in checkStage({ ...stage, envs: [] })).toBe(true)
  expect('error' in checkStage({ ...stage, tracker: { ...stage.tracker, keyPattern: '([' } })).toBe(true)
  expect('error' in checkStage({ ...stage, tracker: { ...stage.tracker, site: null } })).toBe(true)
  expect('error' in checkStage(null)).toBe(true)
})

test('the handover command reads the PR, the flags and quoted phrases; envs come from the config', async () => {
  expect(parseArgs('#812 --ticket ABC-1234 --env local --risk "bulk edit, permissions"', stage)).toEqual({
    sub: 'handover', handover: { pr: '812', ticket: 'ABC-1234', env: 'local', risk: 'bulk edit, permissions' },
  })
  expect(parseArgs('', stage)).toEqual({ sub: 'pane' })
  expect(parseArgs('--out "exports"', stage)).toEqual({ sub: 'handover', handover: { out: 'exports' } })
  expect(parseArgs('--env prod', stage)).toEqual({ sub: 'error', message: '--env is one of local, shared' })
  expect(parseArgs('--risk', stage).sub).toBe('error')
  expect(parseArgs('1 2', stage).sub).toBe('error')
  expect(parseArgs('keep qs-1 S1,S3', stage)).toEqual({ sub: 'keep', id: 'qs-1', keep: ['S1', 'S3'] })
  expect(parseArgs('keep qs-1 none', stage)).toEqual({ sub: 'keep', id: 'qs-1', keep: [] })
  expect(parseArgs('answer qs-1 use the admin role', stage)).toEqual({ sub: 'answer', id: 'qs-1', text: 'use the admin role' })
  expect((parseArgs('answer', stage) as { message: string }).message).toContain(`/${COMMAND} answer`)
})

test('the ticket comes from the flag, then the branch, then the title, by the configured pattern', async () => {
  expect(ticketOf(stage, 'ABC-9', 'feature/abc-1234-x', 'ABC-5 title')).toBe('ABC-9')
  expect(ticketOf(stage, undefined, 'feature/abc-1234-x', 'ABC-5 title')).toBe('ABC-1234')
  expect(ticketOf(stage, undefined, 'main', undefined)).toBe(undefined)
  const narrow = { ...stage, tracker: { ...stage.tracker, keyPattern: 'ABC-\\d+' } }
  expect(ticketOf(narrow, undefined, 'xyz-1-and-abc-7')).toBe('ABC-7')
})

test('gh commands the convention watches', async () => {
  expect(isPrCreate('gh pr create --draft --fill')).toBe(true)
  expect(isDraftCreate('gh pr create --draft --fill')).toBe(true)
  expect(isDraftCreate('gh pr create --fill')).toBe(false)
  expect(isPrReady('gh pr ready 812')).toBe(true)
  expect(isPrReady('gh pr ready 812 --undo')).toBe(false)
  expect(readyTarget('gh pr ready --repo example/web 812 && echo ok')).toBe('812')
  expect(readyTarget('gh pr ready')).toBe(undefined)
})

test('ready is clean only with a pass on the head commit', async () => {
  expect(readyCheck([], pr.url, pr.headSha)).toEqual({ ok: false, reason: 'no QA handover on record for this PR' })
  const passed = runOf({ status: 'pass', result: { status: 'pass' } })
  expect(readyCheck([passed], pr.url, pr.headSha)).toEqual({ ok: true })
  expect(readyCheck([{ ...passed, status: 'done' }], pr.url, pr.headSha)).toEqual({ ok: true })
  expect(readyCheck([passed], pr.url, 'fff0000')).toEqual({ ok: false, reason: 'QA last ran on abc1234, the PR head is now fff0000' })
  expect(readyCheck([runOf({ status: 'fail', result: { status: 'fail' } })], pr.url, pr.headSha)).toEqual({ ok: false, reason: 'QA on abc1234 is fail' })
})

test('a half-written result is not read', async () => {
  expect(parseResult('{"status":"pa')).toBe(undefined)
  expect(parseResult('{"status":"maybe"}')).toBe(undefined)
  expect(parseResult('{"status":"pass"}')).toEqual({ status: 'pass' })
})

test('the brief carries the env, the data rule, the comment limits and every team rule verbatim', async () => {
  const b = brief(runOf({ criteria: 'AC1 saves all rows', risk: 'permissions' }), stage, 'https://app.local.test')
  expect(b).toContain('Local stack: the e2e stack with the PR branch built, at https://app.local.test. The run creates its own accounts.')
  expect(b).toContain('- Test data: Each run owns its data.')
  expect(b).toContain('at most 3 questions and 150 words')
  expect(b).toContain('- No video: Record no videos on a developer machine.')
  expect(b).toContain('- QA runs in the separate test project.')
  expect(b).toContain('AC1 saves all rows')
  expect(b).not.toContain('QA_TEST_PASSWORD')
  expect(brief(runOf({ env: 'shared' }), stage, 'https://shared')).toContain('QA_TEST_PASSWORD')
  expect(startPrompt(runOf(), stage)).toContain('its failure would hurt users or revenue.')
})

test('the appUrl setting applies to the developer\'s env only', async () => {
  expect(appUrlFor(stage, 'local', { env: 'local', appUrl: '' })).toBe('https://app.local.test')
  expect(appUrlFor(stage, 'local', { env: 'local', appUrl: 'https://mine' })).toBe('https://mine')
  expect(appUrlFor(stage, 'shared', { env: 'local', appUrl: 'https://mine' })).toBe('')
})

test('the outcome asks the developer before posting and before keeping tests', async () => {
  const text = outcomeText(runOf({ status: 'pass', result: {
    status: 'pass', criteria: [{ id: 'AC1', text: 'Saves | all rows', verdict: 'pass' }],
    scenarios: [{ id: 'S1', title: 'bulk save', impact: 'critical', reason: 'payroll input', suggestPersist: true }, { id: 'S2', title: 'tooltip', impact: 'normal', reason: 'cosmetic', suggestPersist: false }],
  } }), '/c.md')
  expect(text).toContain('only on their yes')
  expect(text).toContain('Suggested: S1.')
  expect(text).toContain(TOOLS.keep)
  expect(text).toContain('Saves \\| all rows')
  expect(text).toContain('can be marked ready for review at abc1234')
  const asks = outcomeText(runOf({ status: 'needs-context', result: { status: 'needs-context', questions: ['Which role?'] } }), '/c.md')
  expect(asks).toContain('1. Which role?')
  expect(asks).toContain(TOOLS.answer)
})

test('kept specs follow the team\'s spec style, or the workspace\'s own when none is set', async () => {
  const run = runOf({ result: { outcome: 'pass', scenarios: [{ id: 'S1' }, { id: 'S2' }] } as unknown as StageRun['result'] })
  const styled = keepPrompt(run, ['S1'], { ...stage, workspace: { ...stage.workspace, specStyle: 'Steps-only bodies, the shared fixtures.' } })
  expect(styled).toContain('keep S1; discard S2')
  expect(styled).toContain('(Steps-only bodies, the shared fixtures.)')
  expect(keepPrompt(run, [], stage)).toContain('(its existing fixtures and step style)')
})

test('setup proposes the hand-over lines with the team\'s envs and tracker', async () => {
  const p = setupPrompt('/root', { env: 'local' }, stage)
  expect(p).toContain(TOOLS.handover)
  expect(p).toContain('env (local | shared)')
  expect(p).toContain('gh pr create --draft')
  expect(p).toContain('First tell them: QA runs in the separate test project.')
  expect(setupPrompt('/root', {}, { ...manual, handover: { requireDraft: false, readyWarning: false } })).not.toContain('--draft')
})

test('tickets you reported: asked once, answers kept, PRs matched by the ticket or its subtasks', async () => {
  expect(parseArgs('track abc-28407 yes', stage)).toEqual({ sub: 'track', key: 'ABC-28407', answer: 'yes' })
  expect(parseArgs('track ABC-1 maybe', stage).sub).toBe('error')
  expect(parseArgs('reported', stage)).toEqual({ sub: 'reported' })
  expect(reportedJql(stage)).toBe('project = "ABC" AND reporter = currentUser() AND statusCategory != Done AND issuetype in ("Story", "Bug") ORDER BY created DESC')

  const issue = (key: string, status = 'Open', subtasks: string[] = []) => ({ key, fields: { summary: `s ${key}`, status: { name: status }, issuetype: { name: 'Bug' }, subtasks: subtasks.map(k => ({ key: k })) } })
  const first = mergeReported([], [issue('ABC-1'), issue('ABC-2')])
  expect(first.fresh.map(t => t.key)).toEqual(['ABC-1', 'ABC-2'])
  const answered = first.list.map(t => (t.key === 'ABC-1' ? { ...t, answer: 'yes' as const, offered: { u: 'a' } } : t))
  const second = mergeReported(answered, [issue('ABC-1', 'In development', ['ABC-9']), issue('ABC-3')])
  expect(second.fresh.map(t => t.key)).toEqual(['ABC-3'])
  expect(second.list[0]).toMatchObject({ key: 'ABC-1', answer: 'yes', status: 'In development', subtasks: ['ABC-9'], offered: { u: 'a' } })
  expect(second.list.map(t => t.key)).toEqual(['ABC-1', 'ABC-3'])

  const prOf = (headRefName: string, title = 'x') => ({ url: headRefName, number: 1, title, headRefName, headRefOid: 'abc1234', isDraft: true })
  const prs = [prOf('abc-9-fix-menu'), prOf('feature/x', 'ABC-1: handle e-sign'), prOf('abc-19'), prOf('abc-91')]
  expect(prsForTicket(stage, second.list[0]!, prs).map(p => p.url)).toEqual(['abc-9-fix-menu', 'feature/x'])
  expect(askPrompt(stage, second.fresh)).toContain(TOOLS.track)
  expect(offerPrompt(stage, second.list[0]!, prs[0]!)).toContain('through your Jira connector')
})

test('a manual tracker turns following off and says so plainly', async () => {
  expect(following(manual).on).toBe(false)
  expect(reportedText(manual, [])).toContain('Following tickets you reported is off')
  expect(reportedText({ ...stage, tracker: { ...stage.tracker, followReported: false } }, [])).toContain('off in this team\'s config')
  expect(offerPrompt(manual, { key: 'ABC-1', type: 'Bug', status: 'Open', summary: '', subtasks: [] }, { url: 'u', number: 1, title: '', headRefName: '', headRefOid: 'abc1234', isDraft: true })).toContain('ask the developer for ABC-1\'s acceptance criteria')
})
