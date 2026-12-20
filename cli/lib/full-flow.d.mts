// Types for full-flow.mjs, imported by the sign-off hook (claude-code/hooks/signoff.ts).
export type FlowKind = 'open' | 'act' | 'observe' | 'other'
export type FlowStep = { caption: string; kind: FlowKind; failed?: boolean; worded?: boolean; outcome?: boolean }
export declare const FULL_FLOW_RULE: string
export declare function actionKind(action: unknown): FlowKind
export declare function optionalSteps(reproduction: unknown): Set<string>
export declare function listedSteps(reproduction: unknown): string[]
export declare function stepActs(text: string): boolean
export declare function captionKind(caption: string): 'act' | 'observe'
export declare function storyboardFlowSteps(board: unknown): FlowStep[]
export declare function captionsFlowSteps(c: unknown): FlowStep[]
export declare function manifestFlowSteps(m: unknown): FlowStep[] | null
export declare function stepWords(t: string): Set<string>
export declare function outcomeWords(listed: string[], actual?: string): Set<string> | undefined
export declare function unmatchedSteps(steps: FlowStep[], listed: string[], actual?: string): string[]
export declare function actionsAfterOutcome(steps: FlowStep[], listed: string[], actual?: string): { at: number; actions: string[] }
export declare function outcomeProblem(steps: FlowStep[], closing?: { actual?: unknown } | null): string | undefined
export declare function flowProblem(steps: FlowStep[] | null | undefined, reproduction?: unknown, closing?: { actual?: unknown } | null): string | undefined
export declare function manifestFlowProblem(m: unknown, name?: string, reproduction?: unknown): string | undefined
export declare function readSteps(file: string, read: (file: string) => string): string[]
