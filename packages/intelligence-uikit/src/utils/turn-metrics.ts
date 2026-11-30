import type { TxAiMetricMessage, TxAiTurnMetrics } from '../types'

export interface TurnTokenBreakdown {
  hasTokens: boolean
  /** Uncached prompt input tokens. */
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  /** Total prompt tokens (`inputTokens + cacheReadTokens + cacheWriteTokens`). */
  promptTokens: number
  outputTokens: number
  totalTokens: number
  /** Percentage of prompt tokens served from cache (`0..100`), or `null` when promptTokens === 0. */
  cacheHitRate: number | null
  modelCalls: number
}

function positiveCount(value?: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

export function formatMetricLatency(ms?: number): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms)) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function formatTokenCount(count: number): string {
  if (count < 1000) return `${count}`
  if (count < 10000) return `${(count / 1000).toFixed(1)}K`
  if (count < 1000000) return `${Math.round(count / 1000)}K`
  return `${(count / 1000000).toFixed(1)}M`
}

/**
 * Compact token formatter for the metrics card (`59.1K`, `59K`, `201`, `1.2M`).
 * Keeps one decimal place for K/M values while stripping trailing `.0`.
 */
export function formatCompactMetricTokens(count?: number): string {
  if (count === undefined || count === null || !Number.isFinite(count) || count < 0) return '--'
  const rounded = Math.round(count)
  if (rounded < 1000) return String(rounded)
  if (rounded >= 999_950) {
    return `${(rounded / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  }
  return `${(rounded / 1000).toFixed(1).replace(/\.0$/, '')}K`
}

export function formatCacheHitRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '--'
  const clamped = Math.max(0, Math.min(100, rate))
  if (clamped === 0) return '0%'
  if (clamped >= 99.95) return '100%'
  return `${clamped.toFixed(1).replace(/\.0$/, '')}%`
}

/**
 * Normalizes provider token accounting into non-overlapping buckets:
 * `inputTokens` (uncached), `cacheReadTokens`, `cacheWriteTokens`, and `outputTokens`.
 *
 * Handles both inclusive-prompt providers (OpenAI / Codex / Claude CLI, where `promptTokens`
 * includes cached tokens) and exclusive-prompt providers (Pi CLI / raw Anthropic, where
 * `promptTokens` counts only uncached input and `totalTokens` sums all buckets).
 */
export function resolveTurnTokenBreakdown(metrics?: TxAiTurnMetrics): TurnTokenBreakdown {
  const rawPrompt = positiveCount(metrics?.promptTokens)
  const rawOutput = positiveCount(metrics?.completionTokens)
  const cacheReadTokens = positiveCount(metrics?.cacheReadTokens)
  const cacheWriteTokens = positiveCount(metrics?.cacheWriteTokens)
  const rawTotal = positiveCount(metrics?.totalTokens)
  const cacheTotal = cacheReadTokens + cacheWriteTokens

  let inputTokens = 0
  let promptTokens = 0

  if (cacheTotal === 0) {
    if (rawPrompt > 0) {
      inputTokens = rawPrompt
      promptTokens = rawPrompt
    } else if (rawTotal > rawOutput) {
      inputTokens = rawTotal - rawOutput
      promptTokens = inputTokens
    }
  } else if (rawPrompt === 0) {
    promptTokens = Math.max(cacheTotal, rawTotal > rawOutput ? rawTotal - rawOutput : cacheTotal)
    inputTokens = Math.max(0, promptTokens - cacheTotal)
  } else if (rawPrompt < cacheTotal) {
    // `promptTokens` cannot include `cacheTotal`, so it represents uncached input only.
    inputTokens = rawPrompt
    promptTokens = rawPrompt + cacheTotal
  } else {
    const exclusiveTotal = rawPrompt + cacheTotal + rawOutput
    const inclusiveTotal = rawPrompt + rawOutput
    if (rawTotal > 0 && Math.abs(rawTotal - exclusiveTotal) < Math.abs(rawTotal - inclusiveTotal)) {
      inputTokens = rawPrompt
      promptTokens = rawPrompt + cacheTotal
    } else {
      inputTokens = rawPrompt - cacheTotal
      promptTokens = rawPrompt
    }
  }

  const summedTotal = promptTokens + rawOutput
  const totalTokens = rawTotal > 0 ? Math.max(rawTotal, summedTotal) : summedTotal
  const hasTokens = totalTokens > 0 || promptTokens > 0 || rawOutput > 0 || cacheTotal > 0
  const cacheHitRate = promptTokens > 0 ? (cacheReadTokens / promptTokens) * 100 : null

  const explicitCalls = positiveCount(metrics?.modelCalls)
  const hasTurnActivity = hasTokens || Boolean(metrics?.model || metrics?.modelLabel || metrics?.latencyMs)
  const modelCalls = explicitCalls > 0 ? explicitCalls : hasTurnActivity ? 1 : 0

  return {
    hasTokens,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    promptTokens,
    outputTokens: rawOutput,
    totalTokens,
    cacheHitRate,
    modelCalls,
  }
}

export interface TxAiSessionMetricSource {
  role?: string
  status?: string
  meta?: TxAiTurnMetrics | Record<string, unknown>
}

/**
 * Aggregates per-message turn metrics across a conversation into a canonical session summary.
 * Each turn is normalized before summing so mixed inclusive/exclusive providers combine cleanly.
 */
export function aggregateTurnMetrics(
  messages: ReadonlyArray<TxAiSessionMetricSource>,
): TxAiTurnMetrics | undefined {
  let promptTokens = 0
  let completionTokens = 0
  let totalTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let modelCalls = 0
  let latencyMs = 0
  let hasLatency = false
  let compactions = 0

  for (const message of messages) {
    if (message.role !== undefined && message.role !== 'assistant') continue
    if (message.status === 'streaming') continue
    const meta = message.meta as TxAiTurnMetrics | undefined
    if (!meta) continue

    const breakdown = resolveTurnTokenBreakdown(meta)
    if (!breakdown.hasTokens && breakdown.modelCalls === 0) continue

    promptTokens += breakdown.promptTokens
    completionTokens += breakdown.outputTokens
    totalTokens += breakdown.totalTokens
    cacheReadTokens += breakdown.cacheReadTokens
    cacheWriteTokens += breakdown.cacheWriteTokens
    modelCalls += breakdown.modelCalls

    if (typeof meta.latencyMs === 'number' && Number.isFinite(meta.latencyMs) && meta.latencyMs > 0) {
      latencyMs += meta.latencyMs
      hasLatency = true
    }
    compactions += positiveCount(meta.compactions)
  }

  if (modelCalls === 0 && totalTokens === 0) return undefined

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
    modelCalls,
    ...(hasLatency ? { latencyMs } : {}),
    ...(compactions > 0 ? { compactions } : {}),
  }
}

export function calculateTokenSpeed(message: TxAiMetricMessage): number | null {
  const latency = message.meta?.latencyMs
  if (!latency || latency < 200) return null
  const tokens = message.meta?.completionTokens ?? message.meta?.totalTokens
  if (!tokens || tokens <= 0) return null
  const seconds = latency / 1000
  return Math.round(tokens / seconds)
}

export function metricTokensTitle(message: TxAiMetricMessage, labels: Record<string, string> = {}): string {
  const meta = message.meta
  const prompt = meta?.promptTokens ?? 0
  const completion = meta?.completionTokens ?? 0
  const total = meta?.totalTokens ?? 0
  return `${labels.input ?? 'Input'}: ${prompt} · ${labels.output ?? 'Output'}: ${completion} · ${labels.total ?? 'Total'}: ${total}`
}

export function splitTurnModelLabel(model: string): { prefix: string; name: string } {
  const slash = model.indexOf('/')
  if (slash <= 0 || slash === model.length - 1) return { prefix: '', name: model }
  return { prefix: model.slice(0, slash + 1), name: model.slice(slash + 1) }
}

export function metricModelTitle(message: TxAiMetricMessage, labels: Record<string, string> = {}): string {
  const meta = message.meta
  const parts: string[] = []
  const model = meta?.model || meta?.modelLabel
  if (model) {
    parts.push(`${labels.model ?? 'Model'}: ${model}`)
  }
  if (meta?.provider) {
    parts.push(`${labels.provider ?? 'Provider'}: ${meta.provider}`)
  }
  const reasoning = meta?.reasoningTitle || meta?.reasoning
  if (reasoning) {
    parts.push(`${labels.reasoning ?? 'Reasoning'}: ${reasoning}`)
  }
  return parts.join(' · ') || (labels.model ?? 'Model')
}

export function metricLatencyTitle(message: TxAiMetricMessage, labels: Record<string, string> = {}): string {
  const meta = message.meta
  const latency = meta?.latencyMs ? formatMetricLatency(meta.latencyMs) : ''
  const ttft = meta?.ttftMs ? formatMetricLatency(meta.ttftMs) : ''
  if (ttft) {
    return `${labels.totalLatency ?? 'Total latency'}: ${latency} · ${labels.ttft ?? 'First token (TTFT)'}: ${ttft}`
  }
  return `${labels.latency ?? 'Latency'}: ${latency}`
}

