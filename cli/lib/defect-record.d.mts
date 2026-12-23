// Types for defect-record.mjs, imported by the sign-off and progress hooks.
type Block = Record<string, unknown>
export type AttemptRow = { source: string; build: 'change' | 'main'; commit?: string; account?: string; with?: string; attempts: number; observed: number; report?: string }
export type AttemptTotal = { build: 'change' | 'main'; commit: string; with: string; varied: string; attempts: number; observed: number; from: { source: string; attempts: number; observed: number }[] }
export type Dispatch = { by: string; outcome?: string; report?: string; rows?: AttemptRow[] }
export type Settled = { outcome: string; why?: string; needs?: string[] }
export declare const CAUSES: string[]
export declare const CAUSE_RESULTS: string[]
export declare const FAILING_PARTIES: string[]
export declare function isBlocked(block: Block): boolean
export declare function judgeRecord(block: Block): { gaps: string[]; open: string[] }
export declare const NOT_CAPTURED_BECAUSE: string[]
export declare function notCapturedGaps(block: Block): string[]
export declare function rowsOf(block: Block, by: string): AttemptRow[]
export declare function addUp(history: { report?: string; rows?: AttemptRow[] }[]): AttemptTotal[]
export declare function countLine(totals: AttemptTotal[]): string
export declare function isSighting(row: AttemptRow): boolean
export declare function explains(block: Block, need: number): boolean
export declare function settle(block: Block, by: string, history: Dispatch[], heldBug: boolean): Settled
export declare function staleVerdict(record: unknown): string | undefined
export declare function sameCriterion(a: string, b: string): boolean
export declare function reachLines(text: string): { unreachable: { criterion: string; reason: string }[]; reachable: string[] }
