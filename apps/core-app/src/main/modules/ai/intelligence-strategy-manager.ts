import type {
  IntelligenceInvokeOptions,
  IntelligenceProviderConfig
} from '@talex-touch/tuff-intelligence'
import type { TurnWaterfallTrace } from './turn-waterfall-trace'
import { computeTurnSummary, getRecentTurnTraces } from './turn-waterfall-trace'

export interface StrategySelectionRequest {
  capabilityId: string
  options: IntelligenceInvokeOptions
  availableProviders: IntelligenceProviderConfig[]
}

export interface StrategySelectionResult {
  selectedProvider: IntelligenceProviderConfig
  fallbackProviders: IntelligenceProviderConfig[]
  reasoning?: string
}

export interface StrategyManager {
  setDefaultStrategy: (strategyId: string) => void
  select: (request: StrategySelectionRequest) => Promise<StrategySelectionResult>
}

export interface AdaptiveTelemetryObservation {
  providerId: string
  timestamp?: number
  ok: boolean
  ttftMs?: number | null
  cacheHitRate?: number | null
  toolErrorRate?: number | null
}

export interface AdaptiveParetoPrior {
  passAt1?: number
  costPerPassUsd?: number | null
  isParetoFrontier?: boolean
  harnessTax?: number
}

export interface AdaptiveProviderMetricsSnapshot {
  providerId: string
  sampleCount: number
  errorRate: number
  ttftP95Ms: number | null
  avgCacheHitRate: number | null
  avgToolErrorRate: number | null
  consecutiveFailures: number
  circuitState: 'closed' | 'open' | 'half-open'
  circuitOpenUntil: number | null
  score: number
}

export interface AdaptiveProviderScorerOptions {
  now?: () => number
  windowSize?: number
  windowMs?: number
  circuitErrorRateThreshold?: number
  circuitMinFailures?: number
  circuitCooldownMs?: number
  /** Optional live Layer 1 trace source for passive ingestion. */
  getLiveTraces?: () => TurnWaterfallTrace[]
}

interface StoredObservation {
  timestamp: number
  ok: boolean
  ttftMs: number | null
  cacheHitRate: number | null
  toolErrorRate: number | null
}

interface ProviderHealthState {
  observations: StoredObservation[]
  consecutiveFailures: number
  circuitOpenUntil: number | null
  probeInFlight: boolean
}

const DEFAULT_STRATEGY_ID = 'adaptive-default'
const DEFAULT_WINDOW_SIZE = 50
const DEFAULT_WINDOW_MS = 10 * 60_000
const DEFAULT_CIRCUIT_ERROR_RATE_THRESHOLD = 0.3
const DEFAULT_CIRCUIT_MIN_FAILURES = 3
const DEFAULT_CIRCUIT_COOLDOWN_MS = 30_000

function normalizeStrategyId(strategyId?: string | null): string {
  if (!strategyId) return DEFAULT_STRATEGY_ID
  if (strategyId === 'priority') return 'rule-based-default'
  if (strategyId === 'adaptive') return DEFAULT_STRATEGY_ID
  return strategyId
}

function sortByPriority(
  providers: IntelligenceProviderConfig[],
  allowedProviderIds?: string[]
): IntelligenceProviderConfig[] {
  return [...providers].sort((a, b) => {
    const priorityA = a.priority ?? 999
    const priorityB = b.priority ?? 999
    if (priorityA !== priorityB) return priorityA - priorityB
    if (allowedProviderIds && allowedProviderIds.length > 0) {
      const indexA = allowedProviderIds.indexOf(a.id)
      const indexB = allowedProviderIds.indexOf(b.id)
      if (indexA !== -1 && indexB !== -1 && indexA !== indexB) {
        return indexA - indexB
      }
    }
    return a.id.localeCompare(b.id)
  })
}

export function isLocalCliProvider(
  provider:
    | IntelligenceProviderConfig
    | { metadata?: Record<string, unknown>; id?: string; type?: string }
): boolean {
  return (
    provider.metadata?.isLocalCli === true ||
    (typeof provider.id === 'string' && /-(cli|omp|pi|codex|claude)$/.test(provider.id))
  )
}

function buildFallbackProviders(
  providers: IntelligenceProviderConfig[],
  selectedProviderId: string
): IntelligenceProviderConfig[] {
  const selected = providers.find((provider) => provider.id === selectedProviderId)
  const selectedIsCli = selected ? isLocalCliProvider(selected) : false
  let sawCli = selectedIsCli

  return providers.filter((provider) => {
    if (provider.id === selectedProviderId) return false
    if (isLocalCliProvider(provider)) {
      if (sawCli) return false
      sawCli = true
    }
    return true
  })
}

function percentile95(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.ceil(0.95 * sorted.length)
  return sorted[Math.max(0, Math.min(sorted.length - 1, rank - 1))]!
}

function average(values: readonly number[]): number | null {
  if (values.length === 0) return null
  let sum = 0
  for (const val of values) sum += val
  return sum / values.length
}

/**
 * Rolling-window adaptive provider scorer powered by Layer 1 TurnWaterfallTrace telemetry
 * and optional Layer 4 Pareto efficiency priors, with circuit-breaker demotion and cooldown probing.
 *
 * Strictly obeys the scheduler-decides-executor invariant: it ONLY scores/reorders endpoints
 * within the same non-CLI executor scope and NEVER promotes a local third-party CLI over an API endpoint.
 */
export class AdaptiveProviderScorer {
  private readonly now: () => number
  private readonly windowSize: number
  private readonly windowMs: number
  private readonly circuitErrorRateThreshold: number
  private readonly circuitMinFailures: number
  private readonly circuitCooldownMs: number
  private readonly getLiveTraces?: () => TurnWaterfallTrace[]
  private readonly states = new Map<string, ProviderHealthState>()
  private readonly paretoPriors = new Map<string, AdaptiveParetoPrior>()
  private readonly ingestedTurnIds = new Set<string>()

  constructor(options: AdaptiveProviderScorerOptions = {}) {
    this.now = options.now ?? Date.now
    this.windowSize = Math.max(3, Math.floor(options.windowSize ?? DEFAULT_WINDOW_SIZE))
    this.windowMs = Math.max(1_000, Math.floor(options.windowMs ?? DEFAULT_WINDOW_MS))
    this.circuitErrorRateThreshold =
      options.circuitErrorRateThreshold ?? DEFAULT_CIRCUIT_ERROR_RATE_THRESHOLD
    this.circuitMinFailures = Math.max(
      1,
      Math.floor(options.circuitMinFailures ?? DEFAULT_CIRCUIT_MIN_FAILURES)
    )
    this.circuitCooldownMs = Math.max(
      1_000,
      Math.floor(options.circuitCooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS)
    )
    this.getLiveTraces = options.getLiveTraces
  }

  recordOutcome(observation: AdaptiveTelemetryObservation): void {
    const providerId = observation.providerId.trim()
    if (!providerId) return
    const ts = observation.timestamp ?? this.now()
    const state = this.getOrCreateState(providerId)
    this.pruneWindow(state, ts)

    state.observations.push({
      timestamp: ts,
      ok: observation.ok,
      ttftMs:
        typeof observation.ttftMs === 'number' && Number.isFinite(observation.ttftMs)
          ? Math.max(0, observation.ttftMs)
          : null,
      cacheHitRate:
        typeof observation.cacheHitRate === 'number' && Number.isFinite(observation.cacheHitRate)
          ? Math.max(0, Math.min(1, observation.cacheHitRate))
          : null,
      toolErrorRate:
        typeof observation.toolErrorRate === 'number' && Number.isFinite(observation.toolErrorRate)
          ? Math.max(0, Math.min(1, observation.toolErrorRate))
          : null
    })
    if (state.observations.length > this.windowSize) {
      state.observations.splice(0, state.observations.length - this.windowSize)
    }

    if (observation.ok) {
      state.consecutiveFailures = 0
      state.circuitOpenUntil = null
      state.probeInFlight = false
    } else {
      state.consecutiveFailures += 1
      const errorCount = state.observations.filter((obs) => !obs.ok).length
      const errorRate = errorCount / state.observations.length
      if (
        state.probeInFlight ||
        state.consecutiveFailures >= this.circuitMinFailures ||
        (state.observations.length >= this.circuitMinFailures &&
          errorRate > this.circuitErrorRateThreshold)
      ) {
        state.circuitOpenUntil = ts + this.circuitCooldownMs
        state.probeInFlight = false
      }
    }
  }

  ingestTurnTraces(traces: readonly TurnWaterfallTrace[]): number {
    let ingested = 0
    for (const trace of traces) {
      if (!trace.provider || this.ingestedTurnIds.has(trace.turnId)) continue
      this.ingestedTurnIds.add(trace.turnId)
      if (this.ingestedTurnIds.size > 2000) {
        const oldest = this.ingestedTurnIds.values().next().value
        if (oldest !== undefined) this.ingestedTurnIds.delete(oldest)
      }
      const summary = computeTurnSummary(trace)
      const toolErrorRate = summary.toolCalls > 0 ? summary.toolErrors / summary.toolCalls : null
      this.recordOutcome({
        providerId: trace.provider,
        timestamp: trace.endedAt,
        ok: trace.status === 'completed',
        ttftMs: trace.ttftMs,
        cacheHitRate: summary.multiStepCacheHitRatio ?? summary.cacheHitRatio,
        toolErrorRate
      })
      ingested += 1
    }
    return ingested
  }

  setParetoPriors(priors: Record<string, AdaptiveParetoPrior>): void {
    this.paretoPriors.clear()
    for (const [providerId, prior] of Object.entries(priors)) {
      if (providerId.trim()) {
        this.paretoPriors.set(providerId.trim(), { ...prior })
      }
    }
  }

  ingestParetoReport(report: {
    harnesses?: Array<{
      harness?: string
      provider?: string
      passAt1?: number
      costPerPassUsd?: number | null
      isParetoFrontier?: boolean
      harnessTax?: number
    }>
  }): void {
    if (!Array.isArray(report?.harnesses)) return
    for (const entry of report.harnesses) {
      const id = (entry.provider ?? entry.harness ?? '').trim()
      if (!id) continue
      this.paretoPriors.set(id, {
        passAt1: entry.passAt1,
        costPerPassUsd: entry.costPerPassUsd,
        isParetoFrontier: entry.isParetoFrontier,
        harnessTax: entry.harnessTax
      })
    }
  }

  syncLiveTraces(): void {
    if (!this.getLiveTraces) return
    try {
      const recent = this.getLiveTraces()
      if (recent.length > 0) this.ingestTurnTraces(recent)
    } catch {
      // Telemetry read is strictly best-effort and never blocks routing.
    }
  }

  getMetrics(providerId: string): AdaptiveProviderMetricsSnapshot {
    const now = this.now()
    const state = this.states.get(providerId)
    if (state) this.pruneWindow(state, now)

    const obs = state?.observations ?? []
    const sampleCount = obs.length
    const errorCount = obs.filter((o) => !o.ok).length
    const errorRate = sampleCount > 0 ? errorCount / sampleCount : 0
    const ttfts = obs.map((o) => o.ttftMs).filter((v): v is number => v !== null)
    const cacheHits = obs.map((o) => o.cacheHitRate).filter((v): v is number => v !== null)
    const toolErrors = obs.map((o) => o.toolErrorRate).filter((v): v is number => v !== null)

    const ttftP95Ms = percentile95(ttfts)
    const avgCacheHitRate = average(cacheHits)
    const avgToolErrorRate = average(toolErrors)
    const circuitState = this.resolveCircuitState(state, now)
    const score = this.computeCompositeScore(
      providerId,
      sampleCount,
      errorRate,
      ttftP95Ms,
      avgCacheHitRate,
      avgToolErrorRate,
      circuitState
    )

    return {
      providerId,
      sampleCount,
      errorRate,
      ttftP95Ms,
      avgCacheHitRate,
      avgToolErrorRate,
      consecutiveFailures: state?.consecutiveFailures ?? 0,
      circuitState,
      circuitOpenUntil: state?.circuitOpenUntil ?? null,
      score
    }
  }

  /**
   * Ranks non-CLI providers using rolling telemetry & Pareto priors while keeping
   * priority-1 local CLI providers and scheduler-executor boundaries intact.
   */
  rankProviders(prioritySorted: IntelligenceProviderConfig[]): {
    ordered: IntelligenceProviderConfig[]
    usedAdaptive: boolean
    reasonDetail: string
  } {
    this.syncLiveTraces()
    if (prioritySorted.length <= 1) {
      return {
        ordered: [...prioritySorted],
        usedAdaptive: false,
        reasonDetail: 'single-provider'
      }
    }

    // Scheduler-decides-executor invariant: if a local CLI provider is explicitly priority-1,
    // never silently replace it with another executor; if API providers are ahead of local CLI
    // providers, never promote a local CLI provider ahead of API providers.
    const apiProviders = prioritySorted.filter((provider) => !isLocalCliProvider(provider))
    const hasRelevantSignals = apiProviders.some((provider) => {
      const state = this.states.get(provider.id)
      return (state && state.observations.length > 0) || this.paretoPriors.has(provider.id)
    })

    if (!hasRelevantSignals || apiProviders.length <= 1) {
      return {
        ordered: [...prioritySorted],
        usedAdaptive: false,
        reasonDetail: 'deterministic-priority'
      }
    }

    const now = this.now()
    const priorityRank = new Map<string, number>()
    prioritySorted.forEach((provider, index) => priorityRank.set(provider.id, index))

    const scoredApi = apiProviders.map((provider) => {
      const metrics = this.getMetrics(provider.id)
      const rank = priorityRank.get(provider.id) ?? 999
      // Small priority bias ensures ties preserve user-configured priority order.
      const tieBreakBonus = Math.max(0, 0.05 - rank * 0.005)
      return {
        provider,
        metrics,
        effectiveScore: metrics.score + tieBreakBonus,
        rank
      }
    })

    // If a degraded primary has reached half-open cooldown, allow one probe attempt.
    const topPriorityApi = scoredApi[0]
    if (topPriorityApi && topPriorityApi.metrics.circuitState === 'half-open') {
      const state = this.states.get(topPriorityApi.provider.id)
      if (state && !state.probeInFlight) {
        state.probeInFlight = true
        // Give half-open probe a fair chance to recover without leaving permanently stuck.
        topPriorityApi.effectiveScore = Math.max(
          topPriorityApi.effectiveScore,
          Math.max(...scoredApi.map((entry) => entry.effectiveScore)) + 0.01
        )
      }
    }

    scoredApi.sort((a, b) => {
      if (a.metrics.circuitState === 'open' && b.metrics.circuitState !== 'open') return 1
      if (b.metrics.circuitState === 'open' && a.metrics.circuitState !== 'open') return -1
      if (Math.abs(b.effectiveScore - a.effectiveScore) > 1e-6) {
        return b.effectiveScore - a.effectiveScore
      }
      return a.rank - b.rank
    })

    // Re-insert ranked API providers into the exact slots originally occupied by API providers,
    // leaving every local CLI provider in its original slot so CLI executors are never promoted.
    let apiCursor = 0
    const ordered = prioritySorted.map((provider) =>
      isLocalCliProvider(provider) ? provider : scoredApi[apiCursor++]!.provider
    )

    const winner = ordered[0]!
    const winnerMetrics = this.getMetrics(winner.id)
    return {
      ordered,
      usedAdaptive: true,
      reasonDetail: `adaptive-telemetry(provider=${winner.id},score=${winnerMetrics.score.toFixed(3)},circuit=${winnerMetrics.circuitState},at=${now})`
    }
  }

  reset(): void {
    this.states.clear()
    this.paretoPriors.clear()
    this.ingestedTurnIds.clear()
  }

  private getOrCreateState(providerId: string): ProviderHealthState {
    let state = this.states.get(providerId)
    if (!state) {
      state = {
        observations: [],
        consecutiveFailures: 0,
        circuitOpenUntil: null,
        probeInFlight: false
      }
      this.states.set(providerId, state)
    }
    return state
  }

  private pruneWindow(state: ProviderHealthState, now: number): void {
    const cutoff = now - this.windowMs
    while (state.observations.length > 0 && state.observations[0]!.timestamp < cutoff) {
      state.observations.shift()
    }
  }

  private resolveCircuitState(
    state: ProviderHealthState | undefined,
    now: number
  ): 'closed' | 'open' | 'half-open' {
    if (!state || state.circuitOpenUntil === null) return 'closed'
    if (now < state.circuitOpenUntil) return 'open'
    return 'half-open'
  }

  private computeCompositeScore(
    providerId: string,
    sampleCount: number,
    errorRate: number,
    ttftP95Ms: number | null,
    avgCacheHitRate: number | null,
    avgToolErrorRate: number | null,
    circuitState: 'closed' | 'open' | 'half-open'
  ): number {
    if (circuitState === 'open') return -10

    // Neutral healthy baseline when a provider has no observations yet.
    const reliabilityScore = sampleCount > 0 ? Math.max(0, 1 - errorRate * 2) : 0.85
    const latencyScore =
      ttftP95Ms !== null ? Math.max(0, 1 - Math.min(ttftP95Ms, 6000) / 6000) : 0.7
    const cacheScore = avgCacheHitRate !== null ? avgCacheHitRate : 0.7
    const toolHealthScore = avgToolErrorRate !== null ? Math.max(0, 1 - avgToolErrorRate) : 0.9

    let paretoBonus = 0
    const prior = this.paretoPriors.get(providerId)
    if (prior) {
      if (prior.isParetoFrontier) paretoBonus += 0.12
      if (typeof prior.passAt1 === 'number' && Number.isFinite(prior.passAt1)) {
        paretoBonus += Math.max(0, Math.min(1, prior.passAt1)) * 0.08
      }
      if (
        typeof prior.costPerPassUsd === 'number' &&
        Number.isFinite(prior.costPerPassUsd) &&
        prior.costPerPassUsd > 0
      ) {
        paretoBonus += Math.max(0, 0.08 / (1 + prior.costPerPassUsd))
      }
    }

    const weighted =
      reliabilityScore * 0.45 +
      latencyScore * 0.25 +
      cacheScore * 0.15 +
      toolHealthScore * 0.15 +
      paretoBonus

    return circuitState === 'half-open' ? weighted * 0.5 : weighted
  }
}

export const adaptiveProviderScorer = new AdaptiveProviderScorer({
  getLiveTraces: () => getRecentTurnTraces(50)
})

export class DefaultStrategyManager implements StrategyManager {
  private defaultStrategyId = DEFAULT_STRATEGY_ID
  private roundRobinCursor = new Map<string, number>()

  constructor(private readonly scorer: AdaptiveProviderScorer = adaptiveProviderScorer) {}

  setDefaultStrategy(strategyId: string): void {
    const normalized = normalizeStrategyId(strategyId)
    if (normalized !== this.defaultStrategyId) {
      this.roundRobinCursor.clear()
    }
    this.defaultStrategyId = normalized
  }

  async select(request: StrategySelectionRequest): Promise<StrategySelectionResult> {
    const { options, availableProviders } = request

    if (availableProviders.length === 0) {
      throw new Error('No providers available for selection')
    }

    const sortedProviders = sortByPriority(availableProviders, options.allowedProviderIds)

    // Handle explicit provider preference.
    if (options.preferredProviderId) {
      const preferred = sortedProviders.find(
        (provider) => provider.id === options.preferredProviderId
      )
      if (preferred) {
        return {
          selectedProvider: preferred,
          fallbackProviders: buildFallbackProviders(sortedProviders, preferred.id),
          reasoning: `Explicit preference for ${options.preferredProviderId}`
        }
      }
    }

    // Handle model preference.
    if (options.modelPreference && options.modelPreference.length > 0) {
      for (const preferredModel of options.modelPreference) {
        const providerWithModel = sortedProviders.find(
          (provider) =>
            provider.models?.some((binding) => binding.id === preferredModel) ||
            provider.defaultModel === preferredModel
        )
        if (providerWithModel) {
          return {
            selectedProvider: providerWithModel,
            fallbackProviders: buildFallbackProviders(sortedProviders, providerWithModel.id),
            reasoning: `Model preference for ${preferredModel}`
          }
        }
      }
    }

    const strategyId = normalizeStrategyId(options.strategy || this.defaultStrategyId)
    if (strategyId === 'round-robin') {
      const cursorKey = request.capabilityId
      const cursor = this.roundRobinCursor.get(cursorKey) ?? 0
      const selectedIndex = cursor % sortedProviders.length
      const selectedProvider = sortedProviders[selectedIndex]
      this.roundRobinCursor.set(cursorKey, (selectedIndex + 1) % sortedProviders.length)

      return {
        selectedProvider,
        fallbackProviders: (() => {
          const rawFallbacks = [
            ...sortedProviders.slice(selectedIndex + 1),
            ...sortedProviders.slice(0, selectedIndex)
          ]
          const selectedIsCli = isLocalCliProvider(selectedProvider)
          let sawCli = selectedIsCli
          return rawFallbacks.filter((provider) => {
            if (isLocalCliProvider(provider)) {
              if (sawCli) return false
              sawCli = true
            }
            return true
          })
        })(),
        reasoning: 'Round-robin provider selection'
      }
    }

    if (strategyId === DEFAULT_STRATEGY_ID) {
      const ranked = this.scorer.rankProviders(sortedProviders)
      const [selected, ...rawFallbacks] = ranked.ordered
      const selectedIsCli = isLocalCliProvider(selected)
      let sawCli = selectedIsCli
      const fallbacks = rawFallbacks.filter((provider) => {
        if (isLocalCliProvider(provider)) {
          if (sawCli) return false
          sawCli = true
        }
        return true
      })
      return {
        selectedProvider: selected,
        fallbackProviders: fallbacks,
        reasoning: ranked.usedAdaptive
          ? `${strategyId} ${ranked.reasonDetail}`
          : `${strategyId} priority-based selection`
      }
    }

    const [selected, ...rawFallbacks] = sortedProviders
    const selectedIsCli = isLocalCliProvider(selected)
    let sawCli = selectedIsCli
    const fallbacks = rawFallbacks.filter((provider) => {
      if (isLocalCliProvider(provider)) {
        if (sawCli) return false
        sawCli = true
      }
      return true
    })

    return {
      selectedProvider: selected,
      fallbackProviders: fallbacks,
      reasoning: `${strategyId} priority-based selection`
    }
  }
}

export const strategyManager: StrategyManager = new DefaultStrategyManager(adaptiveProviderScorer)
