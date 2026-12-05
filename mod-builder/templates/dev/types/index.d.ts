/** One environment a PR build can run on, from config/stage.json. */
export type StageEnv = {
  id: string
  name: string
  description: string
  /** The default app URL; the developer's appUrl setting replaces it for their chosen env. */
  appUrl: string
  /** The developer supplies a test account (testEmail, testPassword) for this env. */
  needsAccount: boolean
  notes: string[]
}

/** The team's facts, rendered into config/stage.json from the team profile. */
export type StageConfig = {
  tracker: {
    kind: 'jira' | 'manual'
    label: string
    site: string | null
    project: string | null
    /** Regex source of a ticket key; a leading ^ and trailing $ are ignored. Matched against upper-cased text. */
    keyPattern: string
    reportedTypes: string[]
    followReported: boolean
  }
  code: { host: 'github'; repos: string[] }
  envs: StageEnv[]
  defaultEnv: string
  /** specStyle: how a kept spec is written in the workspace ("" or absent: its own fixtures and step style); temporary: until when running QA there is the arrangement ("" when it is not temporary); setup: how a machine without a checkout gets one */
  workspace: { note: string; inRepo: boolean; specStyle?: string; temporary?: string; setup?: string }
  brief: { rules: { id: string; title: string; text: string }[]; dataRule: string }
  comment: { maxQuestions: number; maxWords: number; keepPolicy: string }
  handover: { requireDraft: boolean; readyWarning: boolean }
  poll: { minutes: number }
}

/** The draft PR a QA run tests. */
export type StagePr = { repo: string; number: number; url: string; branch: string; headSha: string; isDraft: boolean; title: string }

/** One criterion's verdict as the QA session reported it. */
export type StageCriterion = { id: string; text: string; verdict: 'pass' | 'fail' | 'untested'; evidence?: string }

/** A scenario the run automated, with the agent's persistence suggestion; the developer decides. */
export type StageScenario = { id: string; title: string; spec?: string; impact: 'critical' | 'normal'; reason: string; suggestPersist: boolean }

/** What the headless QA session writes to result.json when Achilles hands back. */
export type StageResult = {
  status: 'pass' | 'fail' | 'blocked' | 'needs-context'
  achillesRun?: string
  criteria?: StageCriterion[]
  defects?: { id: string; title: string; verdict: string }[]
  scenarios?: StageScenario[]
  questions?: string[]
  comment?: string
  notes?: string
}

/** One QA stage run: a handover, the headless session working it, and its outcome. */
export type StageRun = {
  id: string
  pr: StagePr
  ticket: string
  env: string
  risk?: string
  out?: string
  /** The ticket's acceptance criteria, verbatim, as the developer's session read them. */
  criteria?: string
  summary?: string
  /** The developer's session folder: hand-backs are delivered to a session opened there. */
  devCwd: string
  /** The run's state folder, under the QA workspace. */
  dir: string
  sessionId: string
  pid?: number
  status: 'running' | 'needs-context' | 'pass' | 'fail' | 'blocked' | 'error' | 'persisting' | 'done'
  startedAt: number
  endedAt?: number
  result?: StageResult
  kept?: string[]
  /** True once the outcome was delivered to the developer's session. */
  delivered?: boolean
  error?: string
}

/** A ticket the developer reported, followed once they say yes: QA tests each PR that works on it. */
export type StageReported = {
  key: string
  type: string
  status: string
  summary: string
  parent?: string | null
  /** Its subtasks' keys: a PR naming one of them works on this ticket too. */
  subtasks: string[]
  /** Unset until the developer answers. */
  answer?: 'yes' | 'no'
  /** When the developer was first asked. */
  askedAt?: number
  /** PR url → the head commit already offered for QA. */
  offered?: Record<string, string>
}

declare module 'claude-code' {
  interface PluginState {
    '__DEV_MOD__': { runs: Shaped<StageRun[]>; reported: Shaped<StageReported[]> }
  }
}
