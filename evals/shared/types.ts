/**
 * Shared types for Tuff Layer 3 Model-Facing Evals.
 *
 * Modeled on T3 Code's `evals/` layout + Anthropic Agent Eval methodology
 * (`pass@k`, `pass^k`, deterministic code graders, optional LLM judge).
 *
 * Privacy invariant: persisted reports (`TrialResult`, `EvalSuiteReport`,
 * `ComparisonReport`) store only structural evaluation telemetry (case IDs,
 * pass/fail booleans, check IDs, sanitized reasons, latency/token/cost stats)
 * and NEVER persist raw prompt text, assistant text, raw tool outputs, secrets,
 * or local user filesystem paths.
 */

export interface EvalToolDefinition {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

export type EvalMessageRole = 'system' | 'user' | 'assistant' | 'tool'

export interface EvalToolCall {
  readonly id: string
  readonly name: string
  readonly arguments: Record<string, unknown>
}

export interface EvalToolResult {
  readonly toolCallId: string
  readonly toolName: string
  readonly output: string
  readonly isError?: boolean
  readonly errorCode?: string
}

export interface EvalMessage {
  readonly role: EvalMessageRole
  readonly content: string
  readonly toolCalls?: readonly EvalToolCall[]
  readonly toolCallId?: string
  readonly toolName?: string
  readonly isError?: boolean
}

export interface EvalTokenUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens?: number
  readonly cacheCreationInputTokens?: number
  readonly totalTokens?: number
  readonly estimatedCostUsd?: number
}

export interface ModelTurnRequest {
  readonly caseId: string
  readonly turnIndex: number
  readonly systemPrompt: string
  readonly messages: readonly EvalMessage[]
  readonly tools: readonly EvalToolDefinition[]
  readonly temperature?: number
  readonly maxTokens?: number
}

export interface ModelTurnResponse {
  readonly assistantText: string
  readonly toolCalls: readonly EvalToolCall[]
  readonly stopReason?: 'stop' | 'tool_calls' | 'max_tokens' | 'error'
  readonly usage?: EvalTokenUsage
  readonly latencyMs: number
  readonly provider: string
  readonly model: string
}

export interface ModelAdapter {
  readonly provider: string
  readonly model: string
  completeTurn: (request: ModelTurnRequest) => Promise<ModelTurnResponse>
}

export interface ScriptedTurn {
  readonly assistantText?: string
  readonly toolCalls?: readonly Omit<EvalToolCall, 'id'>[]
  readonly stopReason?: ModelTurnResponse['stopReason']
  readonly usage?: EvalTokenUsage
  readonly latencyMs?: number
}

export interface ScriptedCaseResponses {
  readonly pass: readonly ScriptedTurn[]
  readonly fail: readonly ScriptedTurn[]
}

export interface EvalToolExecutionContext {
  readonly turnIndex: number
  readonly priorCalls: readonly EvalToolCall[]
  readonly priorResults: readonly EvalToolResult[]
}

export interface EvalTranscriptTurn {
  readonly turnIndex: number
  readonly response: ModelTurnResponse
  readonly toolResults: readonly EvalToolResult[]
}

export interface EvalTranscript {
  readonly caseId: string
  readonly suiteId: string
  readonly turns: readonly EvalTranscriptTurn[]
  readonly allToolCalls: readonly EvalToolCall[]
  readonly allToolResults: readonly EvalToolResult[]
  readonly finalAssistantText: string
  readonly allAssistantText: string
  readonly totalUsage: EvalTokenUsage
  readonly totalLatencyMs: number
}

export interface GraderCheckResult {
  readonly id: string
  readonly passed: boolean
  /** Normalized score in [0, 1]. */
  readonly score: number
  /** Concise, privacy-safe explanation (never echoes secrets, raw prompts, or user paths). */
  readonly reason: string
  readonly category?: string
}

export interface GraderResult {
  readonly passed: boolean
  /** Aggregate score in [0, 1]. */
  readonly score: number
  readonly checks: readonly GraderCheckResult[]
  readonly summary: string
}

export interface EvalCase<TMeta = Record<string, unknown>> {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly tags: readonly string[]
  readonly systemPrompt: string
  readonly initialMessages: readonly EvalMessage[]
  readonly tools: readonly EvalToolDefinition[]
  readonly maxTurns?: number
  readonly executeTool?: (
    call: EvalToolCall,
    context: EvalToolExecutionContext,
  ) => Promise<EvalToolResult> | EvalToolResult
  readonly metadata: TMeta
  readonly mockScript: ScriptedCaseResponses
}

export interface EvalSuiteDefinition<TMeta = Record<string, unknown>> {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly cases: readonly EvalCase<TMeta>[]
  readonly grade: (
    evalCase: EvalCase<TMeta>,
    transcript: EvalTranscript,
  ) => GraderResult | Promise<GraderResult>
}

export interface TrialResult {
  readonly caseId: string
  readonly trialIndex: number
  readonly passed: boolean
  readonly score: number
  readonly checks: readonly GraderCheckResult[]
  readonly toolCallNames: readonly string[]
  readonly toolCallCount: number
  readonly turnCount: number
  readonly latencyMs: number
  readonly usage: EvalTokenUsage
  readonly error?: string
}

export interface CaseMetrics {
  readonly caseId: string
  readonly title: string
  readonly tags: readonly string[]
  readonly trials: number
  readonly passes: number
  readonly passRate: number
  readonly passAt1: number
  readonly passAtK: number
  readonly passPowK: number
  readonly k: number
  readonly avgScore: number
  readonly avgLatencyMs: number
  readonly avgInputTokens: number
  readonly avgOutputTokens: number
  readonly cacheHitRate: number
  readonly totalCostUsd: number
  /** Null when passes === 0 (never NaN or Infinity in JSON). */
  readonly costPerPassUsd: number | null
  readonly failedCheckIds: readonly string[]
}

export interface SuiteSummaryMetrics {
  readonly totalCases: number
  readonly casesPassingAllTrials: number
  readonly totalTrials: number
  readonly totalPasses: number
  readonly overallPassRate: number
  readonly meanPassAt1: number
  readonly meanPassAtK: number
  readonly meanPassPowK: number
  readonly k: number
  readonly avgScore: number
  readonly avgLatencyMs: number
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
  readonly totalCachedInputTokens: number
  readonly cacheHitRate: number
  readonly totalCostUsd: number
  /** Null when totalPasses === 0 (never NaN or Infinity in JSON). */
  readonly costPerPassUsd: number | null
}

export interface EvalSuiteReport {
  readonly schemaVersion: 1
  readonly suiteId: string
  readonly suiteTitle: string
  readonly generatedAt: string
  readonly provider: string
  readonly model: string
  readonly mode: 'mock' | 'live'
  readonly trialsPerCase: number
  readonly summary: SuiteSummaryMetrics
  readonly cases: readonly CaseMetrics[]
  readonly trials: readonly TrialResult[]
}

export interface CaseRegressionDiff {
  readonly caseId: string
  readonly baselinePassRate: number | null
  readonly candidatePassRate: number | null
  readonly passRateDelta: number | null
  readonly baselinePassAtK: number | null
  readonly candidatePassAtK: number | null
  readonly passAtKDelta: number | null
  readonly baselinePassPowK: number | null
  readonly candidatePassPowK: number | null
  readonly passPowKDelta: number | null
  readonly baselineAvgScore: number | null
  readonly candidateAvgScore: number | null
  readonly avgScoreDelta: number | null
  readonly status: 'regressed' | 'improved' | 'unchanged' | 'added' | 'removed'
}

export interface ComparisonReport {
  readonly suiteId: string
  readonly baselineModel: string
  readonly candidateModel: string
  readonly passRateDelta: number
  readonly passAtKDelta: number
  readonly passPowKDelta: number
  readonly avgScoreDelta: number
  readonly latencyDeltaMs: number
  readonly costPerPassDeltaUsd: number | null
  readonly regressions: readonly CaseRegressionDiff[]
  readonly improvements: readonly CaseRegressionDiff[]
  readonly unchanged: readonly CaseRegressionDiff[]
  readonly added: readonly CaseRegressionDiff[]
  readonly removed: readonly CaseRegressionDiff[]
  readonly hasRegression: boolean
}

export interface CombinedEvalSummaryReport {
  readonly schemaVersion: 1
  readonly generatedAt: string
  readonly provider: string
  readonly model: string
  readonly mode: 'mock' | 'live'
  readonly trialsPerCase: number
  readonly suites: readonly EvalSuiteReport[]
  readonly totals: SuiteSummaryMetrics
}
