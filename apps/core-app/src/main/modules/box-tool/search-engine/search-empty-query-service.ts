import {
  TuffSearchResultBuilder,
  type TuffItem,
  type TuffQuery,
  type TuffSearchResult
} from '@talex-touch/utils'
import type { RecommendationEngine } from './recommendation/recommendation-engine'
import type { SearchSession } from './search-session'
import { searchLogger } from './search-logger'

export interface EmptyQueryTracePayload {
  event: 'first.result' | 'session.end' | 'session.error'
  sessionId: string
  query: TuffQuery
  timings: { parseMs: number; totalMs: number }
  result?: { firstCount: number; totalCount: number }
  cancelled?: boolean
  includeDetails?: boolean
  error?: unknown
}

export async function executeEmptyQueryRecommendations(params: {
  query: TuffQuery
  session: SearchSession
  sessionId: string
  startTime: number
  parseDuration: number
  slowThresholdMs: number
  recommendationEngine: RecommendationEngine | null
  flushSearchUsage: () => Promise<void>
  filterCurrentFileScope: (items: TuffItem[]) => TuffItem[]
  logSearchTrace: (payload: EmptyQueryTracePayload) => void
  logError: (message: string, meta?: Record<string, unknown>) => void
}): Promise<TuffSearchResult> {
  const { query, session, sessionId, startTime, parseDuration, recommendationEngine } = params

  if (!recommendationEngine) {
    const emptyResult = new TuffSearchResultBuilder(query)
      .setItems([])
      .setDuration(0)
      .setSources([])
      .build()
    emptyResult.sessionId = sessionId
    params.logSearchTrace({
      event: 'session.end',
      sessionId,
      query,
      timings: { parseMs: parseDuration, totalMs: Date.now() - startTime },
      result: { firstCount: 0, totalCount: 0 },
      includeDetails: false
    })
    emptyResult.activate = session.getActivationState() ?? undefined
    session.complete({ activate: emptyResult.activate, sources: [] })
    return emptyResult
  }

  try {
    await params.flushSearchUsage()
    const recommendationResult = await recommendationEngine.recommend({ limit: 10 })
    const recommendationItems = params.filterCurrentFileScope(recommendationResult.items)

    searchLogger.logSearchPhase(
      'Recommendation',
      `Generated ${recommendationItems.length} recommendations in ${recommendationResult.duration.toFixed(2)}ms`
    )

    if (session.signal.aborted) {
      const cancelledResult = new TuffSearchResultBuilder(query)
        .setItems([])
        .setDuration(0)
        .setSources([])
        .build()
      cancelledResult.sessionId = sessionId
      cancelledResult.activate = session.getActivationState() ?? undefined
      params.logSearchTrace({
        event: 'session.end',
        sessionId,
        query,
        timings: { parseMs: parseDuration, totalMs: 0 },
        result: { firstCount: 0, totalCount: 0 },
        cancelled: true,
        includeDetails: false
      })
      session.complete({
        cancelled: true,
        activate: cancelledResult.activate,
        sources: []
      })
      return cancelledResult
    }

    const result = new TuffSearchResultBuilder(query)
      .setItems(recommendationItems)
      .setDuration(recommendationResult.duration)
      .setSources([])
      .build()
    result.sessionId = sessionId
    result.containerLayout = recommendationResult.containerLayout
    result.activate = session.getActivationState() ?? undefined

    if (recommendationItems.length === 0) {
      session.publishNoResults()
    }

    const totalDuration = Date.now() - startTime
    const detail = totalDuration >= params.slowThresholdMs
    params.logSearchTrace({
      event: 'first.result',
      sessionId,
      query,
      timings: { parseMs: parseDuration, totalMs: totalDuration },
      result: {
        firstCount: recommendationItems.length,
        totalCount: recommendationItems.length
      }
    })
    params.logSearchTrace({
      event: 'session.end',
      sessionId,
      query,
      timings: { parseMs: parseDuration, totalMs: totalDuration },
      result: {
        firstCount: recommendationItems.length,
        totalCount: recommendationItems.length
      },
      includeDetails: detail
    })
    session.complete({ activate: result.activate, sources: result.sources })
    return result
  } catch (error) {
    params.logError('Failed to generate recommendations', { error })
    params.logSearchTrace({
      event: 'session.error',
      sessionId,
      query,
      timings: { parseMs: parseDuration, totalMs: Date.now() - startTime },
      includeDetails: true,
      error
    })

    const fallbackResult = new TuffSearchResultBuilder(query)
      .setItems([])
      .setDuration(0)
      .setSources([])
      .build()
    fallbackResult.sessionId = sessionId
    fallbackResult.activate = session.getActivationState() ?? undefined
    session.complete({ activate: fallbackResult.activate, sources: [] })
    return fallbackResult
  }
}
