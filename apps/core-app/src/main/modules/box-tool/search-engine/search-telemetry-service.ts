import type { TuffItem, TuffQuery } from '@talex-touch/utils'
import { dbWriteScheduler } from '../../../db/db-write-scheduler'
import { appTaskGate } from '../../../service/app-task-gate'
import { perfMonitor } from '../../../utils/perf-monitor'
import { getSentryService } from '../../sentry'
import {
  buildProviderSummary,
  buildProviderTelemetry,
  resolveProviderCategory,
  resolveSearchScene,
  roundDuration,
  toQueryHash
} from './search-core-utils'
import type { SearchTraceSourceStat } from './search-core-utils'
import { searchLogger } from './search-logger'

export const SEARCH_TRACE_SCHEMA = 'search-trace/v1'

export interface SearchPipelineStageDurations {
  parseDuration: number
  providerAggregationDuration: number
  mergeRankDuration: number
}

export interface SearchFirstResultMetrics {
  firstResultMs: number
  firstResultCount: number
  sortingDuration: number
  usageStatsDuration?: number
  completionDuration?: number
  stageDurations: SearchPipelineStageDurations
}

export type SearchTraceEvent =
  | 'ipc.query.received'
  | 'session.start'
  | 'first.result'
  | 'session.end'
  | 'session.cancel'
  | 'session.error'

export interface SearchTraceParams {
  event: SearchTraceEvent
  sessionId: string
  query: TuffQuery
  timings?: Partial<{
    parseMs: number
    providerSelectMs: number
    mergeRankMs: number
    totalMs: number
  }>
  result?: Partial<{ firstCount: number; totalCount: number }>
  sourceStats?: SearchTraceSourceStat[]
  includeDetails?: boolean
  cancelled?: boolean
  providerFilter?: string
  error?: unknown
}

export interface SearchMetricsRecordParams {
  sessionId: string
  query: TuffQuery
  totalDuration: number
  firstResultMs?: number
  firstResultCount?: number
  sortingDuration: number
  usageStatsDuration?: number
  completionDuration?: number
  stageDurations?: SearchPipelineStageDurations
  sourceStats: SearchTraceSourceStat[]
  resultCount: number
  providerFilter?: string
}

export interface SearchTelemetryLogger {
  debug: (message: string, meta?: Record<string, unknown>) => void
  info: (message: string, meta?: Record<string, unknown>) => void
  warn: (message: string, meta?: Record<string, unknown>) => void
}

export interface SearchTelemetryServiceDeps {
  logger: SearchTelemetryLogger
  firstResultMetrics?: Map<string, SearchFirstResultMetrics>
  isSearchLoggerEnabled?: () => boolean
  getDbQueueStats?: () => ReturnType<typeof dbWriteScheduler.getStats>
  getLoopLagSnapshot?: () => ReturnType<typeof perfMonitor.getRecentEventLoopLagSnapshot>
  getAppTaskGateSnapshot?: () => ReturnType<typeof appTaskGate.getSnapshot>
  getSentryService?: () => ReturnType<typeof getSentryService>
}

const APP_USAGE_CATEGORY_RULES: ReadonlyArray<{ category: string; keywords: readonly string[] }> = [
  {
    category: 'developer_tools',
    keywords: [
      'code',
      'cursor',
      'codex',
      'warp',
      'iterm',
      'terminal',
      'xcode',
      'android-studio',
      'jetbrains',
      'intellij',
      'webstorm',
      'pycharm',
      'clion',
      'goland',
      'dev.',
      'devtools',
      'docker',
      'postman'
    ]
  },
  {
    category: 'browser',
    keywords: ['chrome', 'safari', 'firefox', 'edge', 'brave', 'arc', 'opera', 'browser']
  },
  {
    category: 'communication',
    keywords: [
      'chatapp',
      'qq',
      'telegram',
      'slack',
      'discord',
      'whatsapp',
      'teams',
      'zoom',
      'feishu',
      'lark',
      'im',
      'messenger'
    ]
  },
  {
    category: 'productivity',
    keywords: ['notion', 'obsidian', 'todo', 'evernote', 'calendar', 'notes', 'memo', 'notepad']
  },
  {
    category: 'media',
    keywords: [
      'music',
      'spotify',
      'netease',
      'qqmusic',
      'video',
      'vlc',
      'iina',
      'player',
      'podcast'
    ]
  },
  {
    category: 'design',
    keywords: [
      'figma',
      'sketch',
      'photoshop',
      'illustrator',
      'canva',
      'premiere',
      'finalcut',
      'affinity'
    ]
  },
  {
    category: 'system',
    keywords: [
      'activitymonitor',
      'systempreferences',
      'system settings',
      'finder',
      'explorer',
      'taskmgr'
    ]
  }
]

export function resolveAppUsageCategory(
  bundleId: string,
  title?: string,
  sourceId?: string
): string {
  const fingerprint = `${bundleId}|${title || ''}|${sourceId || ''}`.toLowerCase()
  if (!fingerprint.trim()) {
    return 'others'
  }

  for (const rule of APP_USAGE_CATEGORY_RULES) {
    if (rule.keywords.some((keyword) => fingerprint.includes(keyword))) {
      return rule.category
    }
  }

  return 'others'
}

export function resolveTelemetryCategory(
  item: TuffItem,
  meta?: Record<string, unknown>
): { level1: string; level2: string } {
  if (item.kind === 'app') {
    const appMeta = meta?.app as { bundleId?: string } | undefined
    const bundleId = typeof appMeta?.bundleId === 'string' ? appMeta.bundleId : ''
    const level2 = resolveAppUsageCategory(bundleId, item.render?.basic?.title, item.source.id)
    return { level1: 'app', level2 }
  }

  if (item.source.type === 'plugin') {
    return { level1: 'plugin', level2: 'others' }
  }

  if (item.kind === 'feature') {
    return { level1: 'feature', level2: 'others' }
  }

  const level1 =
    typeof item.source.type === 'string' && item.source.type ? item.source.type : 'others'

  return { level1, level2: 'others' }
}

/**
 * Owns structured search trace emission, Sentry/Nexus search metrics, and execute telemetry
 * formatting so SearchEngineCore remains focused on search orchestration.
 */
export class SearchTelemetryService {
  private readonly logger: SearchTelemetryLogger
  private readonly firstResultMetrics: Map<string, SearchFirstResultMetrics>
  private readonly isSearchLoggerEnabled: () => boolean
  private readonly getDbQueueStats: () => ReturnType<typeof dbWriteScheduler.getStats>
  private readonly getLoopLagSnapshot: () => ReturnType<
    typeof perfMonitor.getRecentEventLoopLagSnapshot
  >
  private readonly getAppTaskGateSnapshot: () => ReturnType<typeof appTaskGate.getSnapshot>
  private readonly resolveSentryService: () => ReturnType<typeof getSentryService>

  constructor(deps: SearchTelemetryServiceDeps) {
    this.logger = deps.logger
    this.firstResultMetrics = deps.firstResultMetrics ?? new Map<string, SearchFirstResultMetrics>()
    this.isSearchLoggerEnabled = deps.isSearchLoggerEnabled ?? (() => searchLogger.isEnabled())
    this.getDbQueueStats = deps.getDbQueueStats ?? (() => dbWriteScheduler.getStats())
    this.getLoopLagSnapshot =
      deps.getLoopLagSnapshot ?? (() => perfMonitor.getRecentEventLoopLagSnapshot())
    this.getAppTaskGateSnapshot = deps.getAppTaskGateSnapshot ?? (() => appTaskGate.getSnapshot())
    this.resolveSentryService = deps.getSentryService ?? (() => getSentryService())
  }

  public logSearchTrace(params: SearchTraceParams): void {
    if (!this.isSearchLoggerEnabled()) return

    const queryText = params.query.text || ''
    const inputTypes = (params.query.inputs ?? []).map((input) => String(input.type))
    const providerSummary = buildProviderSummary(params.sourceStats ?? [])
    const dbQueue = this.getDbQueueStats()
    const loopLag = this.getLoopLagSnapshot()
    const appTaskSnapshot = this.getAppTaskGateSnapshot()

    const payload: Record<string, unknown> = {
      schema: SEARCH_TRACE_SCHEMA,
      event: params.event,
      sessionId: params.sessionId,
      ts: Date.now(),
      query: {
        len: queryText.length,
        hash: toQueryHash(queryText)
      },
      inputCount: (params.query.inputs ?? []).length,
      inputTypes,
      timing: {
        parseMs: roundDuration(params.timings?.parseMs),
        providerSelectMs: roundDuration(params.timings?.providerSelectMs),
        mergeRankMs: roundDuration(params.timings?.mergeRankMs),
        totalMs: roundDuration(params.timings?.totalMs)
      },
      result: {
        firstCount: params.result?.firstCount,
        totalCount: params.result?.totalCount
      },
      providers: {
        summary: params.includeDetails
          ? providerSummary
          : { total: providerSummary.total, byStatus: providerSummary.byStatus }
      },
      contention: {
        dbQueue: {
          queued: dbQueue.queued,
          processing: dbQueue.processing,
          currentTaskLabel: dbQueue.currentTaskLabel ?? undefined
        },
        loopLag:
          loopLag === null
            ? null
            : {
                lagMs: loopLag.lagMs,
                severity: loopLag.severity,
                at: loopLag.at
              },
        appTaskGate: appTaskSnapshot
      },
      cancelled: params.cancelled === true ? true : undefined,
      providerFilter: params.providerFilter ?? undefined
    }

    if (params.error) {
      payload.error =
        params.error instanceof Error ? params.error.message : String(params.error ?? 'unknown')
    }

    try {
      this.logger.info(`[${SEARCH_TRACE_SCHEMA}] ${JSON.stringify(payload)}`)
    } catch (error) {
      this.logger.warn('Failed to serialize search trace payload', {
        meta: { event: params.event, sessionId: params.sessionId, error: String(error) }
      })
    }
  }

  public recordSearchMetrics({
    sessionId,
    query,
    totalDuration,
    firstResultMs,
    firstResultCount,
    sortingDuration,
    usageStatsDuration,
    completionDuration,
    stageDurations,
    sourceStats,
    resultCount,
    providerFilter
  }: SearchMetricsRecordParams): void {
    try {
      const sentryService = this.resolveSentryService()
      if (!sentryService.isTelemetryEnabled()) {
        return
      }

      const {
        providerTimings,
        providerResults,
        providerStatus,
        providerErrorCount,
        providerTimeoutCount
      } = buildProviderTelemetry(sourceStats)

      const inputTypes = query.inputs
        ? query.inputs.map((input) => input.type).filter(Boolean)
        : ['text']

      const queryLength = (query.text || '').length
      const queryType = query.type || 'text'
      const hasFilters = Boolean(
        query.filters?.kinds?.length || query.filters?.sources?.length || query.filters?.date_range
      )
      const filterKinds = query.filters?.kinds?.length ? query.filters.kinds : undefined
      const filterSources = query.filters?.sources?.length ? query.filters.sources : undefined
      const searchScene = resolveSearchScene(query, inputTypes)
      const resultCategories = Object.entries(providerResults).reduce<Record<string, number>>(
        (acc, [providerId, count]) => {
          const category = resolveProviderCategory(providerId)
          acc[category] = (acc[category] ?? 0) + count
          return acc
        },
        {}
      )

      if (stageDurations) {
        this.logger.debug('Search pipeline stage timings', {
          meta: {
            sessionId,
            parseDuration: Math.round(stageDurations.parseDuration),
            providerAggregationDuration: Math.round(stageDurations.providerAggregationDuration),
            mergeRankDuration: Math.round(stageDurations.mergeRankDuration)
          }
        })
      }

      try {
        sentryService.queueNexusTelemetry({
          eventType: 'search',
          searchQuery: undefined,
          searchDurationMs: Math.round(totalDuration),
          searchResultCount: resultCount,
          providerTimings,
          inputTypes,
          metadata: {
            sessionId,
            firstResultMs:
              typeof firstResultMs === 'number' ? Math.round(firstResultMs) : undefined,
            firstResultCount,
            totalDurationMs: Math.round(totalDuration),
            sortingDuration: Math.round(sortingDuration),
            usageStatsDuration: usageStatsDuration ? Math.round(usageStatsDuration) : undefined,
            completionDuration: completionDuration ? Math.round(completionDuration) : undefined,
            parseDuration: stageDurations ? Math.round(stageDurations.parseDuration) : undefined,
            providerAggregationDuration: stageDurations
              ? Math.round(stageDurations.providerAggregationDuration)
              : undefined,
            mergeRankDuration: stageDurations
              ? Math.round(stageDurations.mergeRankDuration)
              : undefined,
            queryLength,
            queryType,
            searchScene,
            hasFilters,
            filterKinds,
            filterSources,
            providerResults,
            providerStatus,
            providerErrorCount,
            providerTimeoutCount,
            resultCategories,
            providerFilter: providerFilter || undefined
          }
        })
      } catch {}
    } catch (error) {
      // Silently fail to not disrupt search flow
      this.logger.debug('Failed to record search metrics for Sentry', { error })
    }
  }

  public queueExecuteTelemetry(sessionId: string, item: TuffItem, startedAt?: number): void {
    try {
      // Released before the telemetry check, not after: with telemetry off (the
      // privacy default) the early return used to skip the cleanup entirely.
      this.firstResultMetrics.delete(sessionId)

      const sentryService = this.resolveSentryService()
      if (!sentryService.isTelemetryEnabled()) {
        return
      }

      const meta = item.meta as Record<string, unknown> | undefined
      const metadata: Record<string, unknown> = {
        sessionId,
        action: 'execute',
        sourceType: item.source.type,
        sourceId: item.source.id,
        sourceName: item.source.name,
        sourceVersion: item.source.version,
        itemKind: item.kind
      }

      if (startedAt) {
        metadata.executeLatencyMs = Math.max(0, Math.round(Date.now() - startedAt))
      }

      const pluginName = typeof meta?.pluginName === 'string' ? meta.pluginName : undefined
      const featureId = typeof meta?.featureId === 'string' ? meta.featureId : undefined
      if (pluginName) metadata.pluginName = pluginName
      if (featureId) metadata.featureId = featureId

      const usageCategory = resolveTelemetryCategory(item, meta)
      metadata.usageCategoryL1 = usageCategory.level1
      metadata.usageCategoryL2 = usageCategory.level2

      sentryService.queueNexusTelemetry({
        eventType: 'feature_use',
        metadata
      })
    } catch {
      // ignore telemetry errors
    }
  }
}
