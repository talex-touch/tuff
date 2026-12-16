import type {
  IGatherController,
  IProviderActivate,
  IExecuteOutcome,
  ISearchEngine,
  ISearchProvider,
  TalexTouch,
  TuffQuery,
  TuffSearchResult
} from '@talex-touch/utils'
import type { ModuleInitContext } from 'packages/utils/types/modules'
import type { TouchApp } from '../../../core/touch-app'
import type { DbUtils } from '../../../db/utils'
import type { ProviderContext } from './types'
import type { StreamContext } from '@talex-touch/utils/transport/main'
import type { CoreBoxSearchIndexCommitPayload } from '@talex-touch/utils/transport/events/types'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { StorageList, TuffSearchResultBuilder, type TuffItem } from '@talex-touch/utils'
import { getLogger } from '@talex-touch/utils/common/logger'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { IndexedSourceScanReasons } from '@talex-touch/utils/search'
import {
  ProviderDeactivatedEvent,
  TalexEvents,
  touchEventBus
} from '../../../core/eventbus/touch-event'
import { createDbUtils } from '../../../db/utils'
import { enterPerfContext } from '../../../utils/perf-context'
import { databaseModule } from '../../database'
import { getBoxToolDefaultPluginSearchProviders } from '../ports/plugin-host-port'
import {
  getMainConfig,
  isMainStorageReady,
  OnboardingGateError,
  onboardingGate
} from '../../storage'
import {
  describeDarwinRunningApps,
  ForegroundAppActivityTracker,
  subscribeDarwinForegroundActivations
} from '../../system/foreground-app-activity'
import { foregroundAppSnapshotStore } from '../../system/foreground-app-snapshot'
import { resolveRecommendationContextSources } from './recommendation/context-provider'
import { appProvider } from '../addon/apps/app-provider'
import { conversationProvider } from '../addon/conversations/conversation-provider'
import { everythingProvider } from '../addon/files/everything-provider'
import { fileProvider } from '../addon/files/file-provider'
import { APP_INDEXED_SOURCE_ID } from './app-indexed-source'
import { FILE_INDEXED_SOURCE_ID } from './file-indexed-source'
import {
  linuxNativeFileProvider,
  macSpotlightFileProvider
} from '../addon/files/native-file-search-provider'
import { previewProvider } from '../addon/preview'
import { appDestinationProvider } from '../addon/system/app-destination-provider'
import { systemActionsProvider } from '../addon/system/system-actions-provider'
import { contextActionsProvider } from '../addon/context-actions/context-actions-provider'
import { windowsShellFileProvider } from '../addon/system/windows-shell-file-provider'
import { getCoreBoxWindow } from '../core-box/window'
import { indexingRuntime, type IndexingRuntime } from './indexing-runtime'
import { registerCoreIndexedSources } from './indexing-runtime-sources'
import { SearchIndexStoreAdapter } from './indexing-store-adapter'
import { SqliteIndexingTaskStateStore } from './indexing-task-state-store'
import { QueryCompletionService } from './query-completion-service'
import { RecommendationEngine } from './recommendation/recommendation-engine'
import { recommendationSourceRegistry } from './recommendation/recommendation-source-registry'
import {
  FILE_RECOMMENDATION_ALIASES,
  FILE_RECOMMENDATION_SOURCE_ID
} from './recommendation/file-recommendation-source'
import { recommendationExposureService } from './recommendation/recommendation-exposure-service'
import { gatherAggregator } from './search-gather'
import { isIndexMaintenanceIdle } from './search-activity'
import { IndexMaintenanceRunner } from './index-maintenance-runner'
import { SearchIndexService } from './search-index-service'
import { searchIndexCommitHub } from './search-index-commit-hub'
import { SearchIndexCommitDispatcher } from './search-index-commit-dispatcher'
import {
  SearchTelemetryService,
  type SearchFirstResultMetrics,
  type SearchMetricsRecordParams,
  type SearchPipelineStageDurations,
  type SearchTraceParams
} from './search-telemetry-service'
import {
  LegacySearchIndexWriter,
  SourceScopedIndexWriterRouter,
  searchIndexWriter
} from './search-index-writer'
import { SearchIndexReadWorkerClient } from './workers/search-index-read-worker-client'
import { searchLogger } from './search-logger'
import { Sorter } from './sort/sorter'
import { tuffSorter } from './sort/tuff-sorter'
import { TimeStatsAggregator } from './time-stats-aggregator'
import { UsageSummaryService } from './usage-summary-service'
import { IndexedSourceEventRouter } from './indexed-source-event-router'
import { SearchProviderRegistry } from './search-provider-registry'
import { SearchQueryOrchestrator } from './search-query-orchestrator'
import { ProviderHealthService } from './provider-health-service'
import { SearchUsageService } from './search-usage-service'
import { setExecuteRecorder } from './execute-recorder'
import { resolvePreviousAppContext, withPreviousAppContext } from './app-launch-recorder'
import type { UsageEntryPoint } from './usage-entry-point'
import { resolveUsageIdentity } from './usage-identity'
import {
  dropMissingIndexedFilesAsync,
  filterSearchItemsOnce,
  isDeferredSemanticQueryEligible,
  isIndexOwnedFileItem,
  toQueryHash
} from './search-core-utils'
import type { SearchTraceSourceStat } from './search-core-utils'
import {
  SearchSessionRegistry,
  createCachedSearchResultSnapshot,
  materializeCachedSearchResult,
  type CachedSearchResultSnapshot,
  type SearchCallerIdentity,
  type SearchExecution,
  type SearchRequestContext,
  type SearchSession
} from './search-session'
import type { SearchCacheTelemetrySnapshot } from './search-cache-telemetry'
import { classifySearchCacheLookup, SearchCacheTelemetry } from './search-cache-telemetry'
import {
  hydrateWireTuffItemForExecute,
  projectWireSearchResult,
  projectWireTuffItems
} from './wire-item-projector'
import { registerAppSearchCatalogUnifiedSink } from '../addon/apps/services/app-search-catalog-service'
import {
  UNIFIED_PROVIDER_BITS,
  UnifiedRustSearchKernel,
  buildDefaultDivisionBoxCommandRecords,
  resolveUnifiedProviderBit,
  type AppCatalogUnifiedSyncRecord
} from './unified-rust-search-kernel'

interface SearchCachePrefixMeta {
  normalizedText: string
  scopeSignature: string
  providerIds: string[]
  monotonicOnly: boolean
  truncated: boolean
}

interface SearchCacheEntry {
  result: CachedSearchResultSnapshot
  timestamp: number
  revision: number
  sourceGenerations?: Record<string, number>
  globalAnonymousRevision?: number
  prefixMeta?: SearchCachePrefixMeta
}

const MONOTONIC_PREFIX_PROVIDERS: ReadonlySet<string> = new Set([
  'app-provider',
  'file-provider',
  'conversation-provider'
])
const MONOTONIC_PREFIX_MIN_PARENT_LENGTH = 3
const MONOTONIC_PREFIX_TRUNCATION_THRESHOLD = 40
const INTERACTIVE_AUTO_CANCEL_CALLERS: ReadonlySet<SearchCallerIdentity['kind']> = new Set([
  'core-box',
  'division-box',
  'application-index'
])

function isPlainPrefixNarrowableText(text: string): boolean {
  return text.length > MONOTONIC_PREFIX_MIN_PARENT_LENGTH && !/[\s:*?/\\]/.test(text)
}

function isPureAscii(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) > 0x7f) return false
  }
  return true
}

function canSafelyNarrowCachedItems(items: readonly TuffItem[], needleLower: string): boolean {
  const asciiQuery = isPureAscii(needleLower)
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (!item) continue
    if (item.kind === 'preview') return false
    if (item.scoring?.match_details?.type === 'semantic') return false
    if (item.meta?.deepMatch) return false
    const searchMeta = item.meta?.extension?.search as { matchKind?: unknown } | undefined
    const matchKind =
      typeof searchMeta?.matchKind === 'string' ? searchMeta.matchKind.toLowerCase() : ''
    if (
      matchKind === 'pinyin' ||
      matchKind === 'pinyin-initial' ||
      matchKind === 'pinyin_initial' ||
      matchKind === 'fuzzy' ||
      matchKind === 'typo'
    ) {
      return false
    }
    if (asciiQuery) {
      const title = item.render.basic?.title ?? ''
      const hasSearchTokens =
        Array.isArray(item.meta?.extension?.searchTokens) &&
        item.meta.extension.searchTokens.length > 0
      if (title && !isPureAscii(title) && !hasSearchTokens) {
        return false
      }
    }
  }
  return true
}

function matchesNarrowedLiteralItem(item: TuffItem, needleLower: string): boolean {
  const title = item.render.basic?.title
  if (typeof title === 'string' && title.toLowerCase().includes(needleLower)) return true
  const subtitle = item.render.basic?.subtitle
  if (typeof subtitle === 'string' && subtitle.toLowerCase().includes(needleLower)) return true
  const filePath = item.meta?.file?.path
  if (typeof filePath === 'string' && filePath.toLowerCase().includes(needleLower)) return true
  const tokens = item.meta?.extension?.searchTokens
  if (Array.isArray(tokens)) {
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]
      const value =
        typeof token === 'string'
          ? token
          : token && typeof token === 'object'
            ? (token as { value?: unknown }).value
            : undefined
      if (typeof value === 'string' && value.toLowerCase().includes(needleLower)) {
        return true
      }
    }
  }
  return false
}

const SEARCH_CACHE_TTL_MS = 5_000
const SEARCH_CACHE_MAX_SIZE = 100
const SEARCH_FRONTEND_ITEM_LIMIT = 80
// Later batches (deferred file layer) merge with rows on screen; semantic rows
// may insert by score while no result is selected. The renderer then applies
// source quotas, so cutting batches to the visible 80 here would drop a tail
// source before it can claim its floor. This is a safety cap, not a display cap.
const SEARCH_UPDATE_ITEM_LIMIT = 200
const SEARCH_CACHE_ITEM_LIMIT = 200
/**
 * Fast-lane reads give up at the gather's per-provider budget (`taskTimeoutMs`, 3s) instead of the
 * reader default of 15s: a fast provider whose read is still pending after 3s has already been
 * timed out by the gather, so a longer wait would only keep the lane's single slot occupied.
 */
const FAST_READ_LANE_TIMEOUT_MS = 3000
const SEARCH_TRACE_SLOW_THRESHOLD_MS = 800

const searchEngineLog = getLogger('search-engine')
const resolveKeyManager = (channel: { keyManager?: unknown }): unknown =>
  channel.keyManager ?? channel
const SEARCH_MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000
const SEARCH_MAINTENANCE_JITTER_MS = 10 * 60 * 1000
/** Every id the file index commits under; the per-platform providers are one logical source. */
const FILE_RECOMMENDATION_SOURCE_IDS: ReadonlySet<string> = new Set([
  FILE_RECOMMENDATION_SOURCE_ID,
  ...FILE_RECOMMENDATION_ALIASES
])
const INITIAL_APP_SCAN_MAX_ATTEMPTS = 3
const INITIAL_APP_SCAN_RETRY_BASE_MS = 1_000
const INITIAL_APP_SCAN_RETRY_MAX_MS = 5_000

function hasConcreteActivationFeature(activation: IProviderActivate): boolean {
  const meta = activation.meta
  return Boolean(meta && typeof meta === 'object' && 'feature' in meta && meta.feature)
}

/** Foreground recording follows the recommendation switches: 智能推荐 and 推荐分析：前台应用. */
function isForegroundActivityTrackingEnabled(): boolean {
  if (!isMainStorageReady()) return false
  try {
    const recommendation = getMainConfig(StorageList.APP_SETTING)?.recommendation
    return (
      recommendation?.enabled !== false &&
      resolveRecommendationContextSources(recommendation?.contextSources).foregroundApp
    )
  } catch {
    return false
  }
}

interface QueryOrchestrationResult {
  providerFilter?: string
  cacheKey: string
  providerConfigSignature: string
}

export class SearchEngineCore
  implements ISearchEngine<ProviderContext>, TalexTouch.IModule<TalexEvents>
{
  private static _instance: SearchEngineCore

  readonly name = Symbol('search-engine-core')

  private sorter: Sorter
  private readonly providerRegistry: SearchProviderRegistry
  private readonly indexedSourceEventRouter: IndexedSourceEventRouter
  private readonly queryOrchestrator: SearchQueryOrchestrator
  private readonly searchUsageService: SearchUsageService
  private readonly sessionRegistry = new SearchSessionRegistry({
    onDeliveryError: (error, session) => {
      searchEngineLog.warn('Search session delivery failed', {
        error,
        meta: { sessionId: session.id, caller: session.caller.id }
      })
    }
  })
  private dbUtils: DbUtils | null = null
  private indexWriterRouter: SourceScopedIndexWriterRouter | null = null
  private readonly indexMaintenanceRunner = new IndexMaintenanceRunner({
    sourceId: FILE_INDEXED_SOURCE_ID,
    getWriter: () => this.indexWriterRouter,
    isAllowed: () => !this.destroying && onboardingGate.evaluate().state === 'allowed',
    onFailure: (error) =>
      searchEngineLog.warn('Index maintenance slice failed; durable work remains pending', {
        error
      })
  })
  private searchIndexService: SearchIndexService | null = null
  private searchIndexReadWorker: SearchIndexReadWorkerClient | null = null
  /**
   * Reader for fast-layer providers. The deferred file queries take 0.5–1.2s each on a large
   * index and the read worker is a single FIFO slot, so without a lane of their own the fast
   * providers' 1ms lookups queued behind the previous keystroke's file query and missed the
   * 80ms fast window. Same worker script, same database, separate queue.
   */
  private searchIndexFastService: SearchIndexService | null = null
  private searchIndexFastReadWorker: SearchIndexReadWorkerClient | null = null
  private usageSummaryService: UsageSummaryService | null = null
  private queryCompletionService: QueryCompletionService | null = null
  private recommendationEngine: RecommendationEngine | null = null
  /** Dates "last used" for apps reached by ⌘Tab or the Dock; see foreground-app-activity.ts. */
  private foregroundActivity: ForegroundAppActivityTracker | null = null
  private timeStatsAggregator: TimeStatsAggregator | null = null
  private indexingRuntime: IndexingRuntime | null = null
  private readonly pollingService = PollingService.getInstance()
  private readonly maintenanceTaskId = 'search-engine.maintenance'
  private readonly providerHealthService = new ProviderHealthService()
  private searchCache = new Map<string, SearchCacheEntry>()
  /**
   * Counts what the cache actually does, so #346's keep-or-remove decision has a number.
   *
   * Nothing measured a lookup before this. The reason breakdown matters more than the hit rate:
   * entries here are thrown away by any index commit, including from providers the query never
   * reached, so a low hit rate may say more about the invalidation policy than about users.
   */
  private readonly cacheTelemetry = new SearchCacheTelemetry()
  private searchFirstResultMetrics = new Map<string, SearchFirstResultMetrics>()
  private readonly telemetryService: SearchTelemetryService
  private readonly indexCommitDispatcher: SearchIndexCommitDispatcher
  private indexCommitUnsubscribe: (() => void) | null = null

  private usageChangedUnsubscribe: (() => void) | null = null
  private appCatalogUnifiedSinkUnsubscribe: (() => void) | null = null
  private unifiedRustKernel = new UnifiedRustSearchKernel()
  private touchApp: TouchApp | null = null
  private transport: ReturnType<typeof getTuffTransportMain> | null = null
  private startupServicesStarted = false
  private destroying = false
  private initialAppScanController: AbortController | null = null
  private initialAppScanPromise: Promise<void> | null = null

  private cacheSearchResult(
    cacheKey: string,
    result: TuffSearchResult,
    revision: number,
    meta?: {
      sourceGenerations?: Record<string, number>
      globalAnonymousRevision?: number
      prefixMeta?: SearchCachePrefixMeta
    }
  ): void {
    let snapshot: CachedSearchResultSnapshot
    try {
      snapshot = createCachedSearchResultSnapshot(result)
    } catch (error) {
      searchEngineLog.warn('Search result is not cacheable', {
        error,
        meta: { sessionId: result.sessionId }
      })
      return
    }

    if (meta?.sourceGenerations) {
      if (
        meta.globalAnonymousRevision !== undefined &&
        meta.globalAnonymousRevision !== searchIndexCommitHub.getGlobalAnonymousRevision()
      ) {
        return
      }
      for (const [providerId, capturedGeneration] of Object.entries(meta.sourceGenerations)) {
        if (searchIndexCommitHub.getSourceGeneration(providerId) !== capturedGeneration) {
          return
        }
      }
    } else if (revision !== searchIndexCommitHub.getRevision()) {
      return
    }

    if (this.searchCache.size >= SEARCH_CACHE_MAX_SIZE) {
      let oldestKey: string | null = null
      let oldestTime = Infinity
      for (const [key, entry] of this.searchCache) {
        if (entry.timestamp < oldestTime) {
          oldestTime = entry.timestamp
          oldestKey = key
        }
      }
      if (oldestKey) {
        this.searchCache.delete(oldestKey)
        this.cacheTelemetry.recordInvalidation('lru-evict', 1)
      }
    }

    this.searchCache.set(cacheKey, {
      result: snapshot,
      timestamp: Date.now(),
      revision,
      ...(meta?.sourceGenerations ? { sourceGenerations: meta.sourceGenerations } : {}),
      ...(meta?.globalAnonymousRevision !== undefined
        ? { globalAnonymousRevision: meta.globalAnonymousRevision }
        : {}),
      ...(meta?.prefixMeta ? { prefixMeta: meta.prefixMeta } : {})
    })
  }

  private tryNarrowFromPrefixCache(params: {
    query: TuffQuery
    normalizedText: string
    scopeSignature: string
    sessionId: string
    signal: AbortSignal
    now: number
    currentRevision: number
    currentGlobalAnonymousRevision: number
  }): { entry: SearchCacheEntry; result: TuffSearchResult } | null {
    const { normalizedText, scopeSignature, query, sessionId, signal, now } = params
    if (!isPlainPrefixNarrowableText(normalizedText)) return null
    if (Array.isArray(query.inputs) && query.inputs.length > 0) return null

    let bestEntry: SearchCacheEntry | null = null
    let bestPrefixLen = -1

    for (const entry of this.searchCache.values()) {
      const meta = entry.prefixMeta
      if (!meta || !meta.monotonicOnly || meta.truncated) continue
      if (meta.scopeSignature !== scopeSignature) continue
      if (
        meta.normalizedText.length < MONOTONIC_PREFIX_MIN_PARENT_LENGTH ||
        meta.normalizedText.length >= normalizedText.length ||
        meta.normalizedText.length <= bestPrefixLen
      ) {
        continue
      }
      if (!normalizedText.startsWith(meta.normalizedText)) continue

      const outcome = classifySearchCacheLookup({
        entry,
        currentRevision: params.currentRevision,
        getSourceGeneration: (id) => searchIndexCommitHub.getSourceGeneration(id),
        currentGlobalAnonymousRevision: params.currentGlobalAnonymousRevision,
        now,
        ttlMs: SEARCH_CACHE_TTL_MS
      })
      if (outcome !== 'hit') continue

      bestEntry = entry
      bestPrefixLen = meta.normalizedText.length
    }

    if (!bestEntry) return null
    if (!canSafelyNarrowCachedItems(bestEntry.result.items, normalizedText)) return null

    const materialized = materializeCachedSearchResult(bestEntry.result, sessionId)
    const narrowedItems = materialized.items.filter((item) =>
      matchesNarrowedLiteralItem(item, normalizedText)
    )
    const { sortedItems } = this.sorter.sort(narrowedItems, query, signal)
    materialized.query = query
    materialized.items = sortedItems
    return { entry: bestEntry, result: materialized }
  }

  private limitFrontendItems(items: TuffItem[], limit = SEARCH_FRONTEND_ITEM_LIMIT): TuffItem[] {
    const visibleItems = this.filterCurrentFileScope(items)
    return visibleItems.length > limit ? visibleItems.slice(0, limit) : visibleItems
  }

  private filterCurrentFileScope(items: TuffItem[]): TuffItem[] {
    const filtered = filterSearchItemsOnce(items)
    let accepted: TuffItem[] | null = null
    for (let index = 0; index < filtered.length; index += 1) {
      const item = filtered[index]
      const filePath = item.meta?.file?.path
      if (
        isIndexOwnedFileItem(item, FILE_INDEXED_SOURCE_ID) &&
        filePath &&
        !fileProvider.isSearchPathAdmitted(filePath)
      ) {
        if (!accepted) accepted = filtered.slice(0, index)
        continue
      }
      if (accepted) accepted.push(item)
    }
    return accepted ?? filtered
  }

  /**
   * Cache what the session actually ended with, not what its first batch looked
   * like: a repeat query inside the TTL has to return the deferred (file) layer
   * too, otherwise re-typing the same text within 5s silently loses results.
   */
  private cacheAccumulatedSearchResult(params: {
    cacheKey: string
    query: TuffQuery
    items: TuffItem[]
    signal: AbortSignal
    duration: number
    sources: TuffSearchResult['sources']
    activate?: IProviderActivate[]
    revision: number
    batchCount?: number
    sourceGenerations?: Record<string, number>
    globalAnonymousRevision?: number
    prefixMeta?: SearchCachePrefixMeta
  }): void {
    // An aborted session never reaches a trustworthy final state; a genuinely
    // empty one still does, and caching it keeps repeat misses cheap.
    if (params.signal.aborted) return

    let sortedItems: TuffItem[]
    if ((params.batchCount ?? 0) <= 1) {
      // Single-batch sessions were already ranked by `mergeAndRankItems` -> `sorter.sort`.
      sortedItems = params.items
    } else if (
      params.items.every(
        (item) => typeof item.scoring?.final === 'number' && Number.isFinite(item.scoring.final)
      )
    ) {
      // Multi-batch sessions already stamped `scoring.final` and `scoring.pinned` per batch;
      // merge by score directly instead of recomputing match/token scans from scratch.
      sortedItems = [...params.items].sort((left, right) => {
        const leftPinned = Boolean(left.scoring?.pinned ?? left.meta?.pinned?.isPinned)
        const rightPinned = Boolean(right.scoring?.pinned ?? right.meta?.pinned?.isPinned)
        if (leftPinned !== rightPinned) return leftPinned ? -1 : 1
        return (right.scoring?.final ?? 0) - (left.scoring?.final ?? 0)
      })
    } else {
      ;({ sortedItems } = this.sorter.sort(params.items, params.query, params.signal))
    }

    const result = new TuffSearchResultBuilder(params.query)
      .setItems(sortedItems.slice(0, SEARCH_CACHE_ITEM_LIMIT))
      .setDuration(params.duration)
      .setSources(params.sources ?? [])
      .build()
    result.activate = params.activate
    this.cacheSearchResult(params.cacheKey, result, params.revision, {
      sourceGenerations: params.sourceGenerations,
      globalAnonymousRevision: params.globalAnonymousRevision,
      prefixMeta: params.prefixMeta
    })
  }

  private getSearchProviderConfigSignature(): string {
    return this.providerRegistry.getConfigSignature()
  }
  constructor() {
    if (SearchEngineCore._instance) {
      throw new Error('[SearchEngineCore] Singleton class cannot be instantiated more than once.')
    }

    SearchEngineCore._instance = this
    this.sorter = new Sorter()
    this.providerRegistry = new SearchProviderRegistry({
      getTouchApp: () => this.touchApp,
      getSearchIndexService: (provider) =>
        provider?.priority === 'fast'
          ? (this.searchIndexFastService ?? this.searchIndexService)
          : this.searchIndexService,
      beforeProvidersLoad: async () => {
        await searchIndexWriter.initialize(databaseModule.getSearchDatabaseFilePath())
        await this.searchIndexService?.warmup()
        await this.searchIndexService?.waitUntilReadable()
        // Spawns the fast lane's worker before the first keystroke needs it; the read itself is
        // the same one-row probe the deferred lane just answered.
        await this.searchIndexFastService?.waitUntilReadable()
      },
      onProvidersReady: () => this.startRuntimeServicesOnce(),
      onProviderDeactivated: (key, isPluginFeature, allDeactivated) => {
        touchEventBus.emit(
          TalexEvents.PROVIDER_DEACTIVATED,
          new ProviderDeactivatedEvent(key, isPluginFeature, allDeactivated)
        )
      }
    })
    this.indexedSourceEventRouter = new IndexedSourceEventRouter(() => this.indexingRuntime, {
      getAppWatchRoots: () => appProvider.getIndexedSourceRoots().map((root) => root.path)
    })
    this.queryOrchestrator = new SearchQueryOrchestrator({
      getProviderConfigSignature: () => this.getSearchProviderConfigSignature(),
      getActivations: () => this.providerRegistry.getActivationMap(),
      shouldSkipProvider: (providerId) => this.shouldSkipProvider(providerId)
    })
    this.searchUsageService = new SearchUsageService({
      getDbUtils: () => this.dbUtils
    })
    this.telemetryService = new SearchTelemetryService({
      logger: searchEngineLog,
      firstResultMetrics: this.searchFirstResultMetrics
    })
    this.indexCommitDispatcher = new SearchIndexCommitDispatcher({
      appSourceId: APP_INDEXED_SOURCE_ID,
      fileRecommendationSourceIds: FILE_RECOMMENDATION_SOURCE_IDS,
      isBulkIndexing: () => fileProvider.getIndexingStatus().isInitializing,
      getRevision: () => searchIndexCommitHub.getRevision(),
      invalidateRecommendations: () => {
        if (!this.recommendationEngine) return false
        this.recommendationEngine.invalidateCache()
        return true
      },
      onWarn: (message, error) => {
        searchEngineLog.warn(message, { error })
      }
    })
  }

  private getTransport(): ReturnType<typeof getTuffTransportMain> {
    if (!this.touchApp) {
      throw new Error('[SearchEngineCore] TouchApp not initialized')
    }
    if (!this.transport) {
      const channel = this.touchApp.channel
      const keyManager = resolveKeyManager(channel as { keyManager?: unknown })
      this.transport = getTuffTransportMain(channel, keyManager)
    }
    return this.transport
  }

  private registerDefaults(): void {
    this.sorter.register(tuffSorter)

    this.registerProvider(appDestinationProvider)
    this.registerProvider(systemActionsProvider)
    this.registerProvider(contextActionsProvider)
    this.registerProvider(appProvider)
    this.registerProvider(conversationProvider)

    // Native providers provide fast first-frame candidates; file-provider remains the index/enrichment layer.
    if (process.platform === 'win32') {
      this.registerProvider(windowsShellFileProvider)
      this.registerProvider(everythingProvider)
    } else if (process.platform === 'darwin') {
      this.registerProvider(macSpotlightFileProvider)
    } else if (process.platform === 'linux') {
      this.registerProvider(linuxNativeFileProvider)
    }
    this.registerProvider(fileProvider)

    const { featuresAdapter, entityProvider } = getBoxToolDefaultPluginSearchProviders()
    if (featuresAdapter) {
      featuresAdapter.attach(this)
      this.registerProvider(featuresAdapter)
    }
    if (entityProvider) this.registerProvider(entityProvider)
    this.registerProvider(previewProvider)
  }

  private async waitForInitialAppScanRetry(signal: AbortSignal, delayMs: number): Promise<void> {
    if (signal.aborted) return

    await new Promise<void>((resolve) => {
      const finish = (): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      const timer = setTimeout(finish, delayMs)
      signal.addEventListener('abort', finish, { once: true })
    })
  }

  private async runInitialAppScan(controller: AbortController): Promise<void> {
    const runtime = this.indexingRuntime
    if (!runtime) return

    for (let attempt = 1; attempt <= INITIAL_APP_SCAN_MAX_ATTEMPTS; attempt += 1) {
      if (controller.signal.aborted || this.destroying) return

      try {
        await runtime.scanSource(APP_INDEXED_SOURCE_ID, IndexedSourceScanReasons.Startup, {
          signal: controller.signal
        })
        return
      } catch (error) {
        if (controller.signal.aborted || this.destroying) return

        const retryScheduled = attempt < INITIAL_APP_SCAN_MAX_ATTEMPTS
        searchEngineLog.error('Initial App indexed-source scan failed', {
          error,
          meta: { attempt, maxAttempts: INITIAL_APP_SCAN_MAX_ATTEMPTS, retryScheduled }
        })
        if (!retryScheduled) return

        const delayMs = Math.min(
          INITIAL_APP_SCAN_RETRY_MAX_MS,
          INITIAL_APP_SCAN_RETRY_BASE_MS * 2 ** (attempt - 1)
        )
        await this.waitForInitialAppScanRetry(controller.signal, delayMs)
      }
    }
  }

  private startRuntimeServicesOnce(): void {
    if (this.destroying) return
    if (this.startupServicesStarted) return
    this.startupServicesStarted = true
    this.usageSummaryService?.start()
    void this.queryCompletionService?.warmup?.()
    if (this.indexingRuntime) {
      const controller = new AbortController()
      this.initialAppScanController = controller
      const scanPromise = this.runInitialAppScan(controller).finally(() => {
        if (this.initialAppScanPromise === scanPromise) this.initialAppScanPromise = null
        if (this.initialAppScanController === controller) this.initialAppScanController = null
      })
      this.initialAppScanPromise = scanPromise
    }
    this.startMaintenance()
  }

  static getInstance(): SearchEngineCore {
    if (!this._instance) this._instance = new SearchEngineCore()
    return this._instance
  }

  /** Expose RecommendationEngine for plugin SDK integration */
  public getRecommendationEngine(): RecommendationEngine | null {
    return this.recommendationEngine
  }

  /** Expose Wave-2 Unified Rust Search Kernel coordinator for incremental catalog sync & diagnostics. */
  public getUnifiedRustSearchKernel(): UnifiedRustSearchKernel {
    return this.unifiedRustKernel
  }

  /**
   * When the Wave-2 native `UnifiedSearchArena` is active and covers one or more eligible local
   * providers (synced with item materializers), collapses them into a single `<2ms` fast-layer
   * recall+ranking provider while keeping uncovered providers (async content-FTS5, dynamic plugins,
   * preview) and deferred semantic recall streaming cleanly. Falls back 100% cleanly to Wave-1
   * providers whenever inactive or on any native fallback condition.
   */
  private resolveProvidersWithUnifiedFastPath(
    providers: ISearchProvider<ProviderContext>[],
    query: TuffQuery,
    session: SearchSession
  ): ISearchProvider<ProviderContext>[] {
    if (
      !this.unifiedRustKernel.isActive() ||
      session.activationMap !== null ||
      (Array.isArray(query.inputs) && query.inputs.length > 0) ||
      !query.text?.trim()
    ) {
      return providers
    }

    const status = this.unifiedRustKernel.getStatus()
    if (status.materializableProviderMask === 0) {
      return providers
    }

    const coveredProviders: ISearchProvider<ProviderContext>[] = []
    const uncoveredProviders: ISearchProvider<ProviderContext>[] = []
    let deferredFileProvider: ISearchProvider<ProviderContext> | null = null
    for (const provider of providers) {
      if (this.unifiedRustKernel.hasMaterializableProvider(provider.id)) {
        coveredProviders.push(provider)
        if (provider.id === 'file-provider') {
          deferredFileProvider = provider
        }
      } else {
        uncoveredProviders.push(provider)
      }
    }

    if (coveredProviders.length === 0) {
      return providers
    }

    const coveredIds = coveredProviders.map((provider) => provider.id)
    const kernel = this.unifiedRustKernel
    const unifiedEmittedIds = new Set<string>()
    let fileProviderHandledByFallback = false
    const unifiedProvider: ISearchProvider<ProviderContext> = {
      id: 'unified-rust-search-kernel',
      name: 'Unified Rust Search Kernel',
      type: 'system',
      priority: 'fast',
      onSearch: async (searchQuery, signal) => {
        const startedAt = performance.now()
        const fastResult = await kernel.searchUnifiedItems(
          searchQuery,
          { eligibleProviderIds: coveredIds },
          signal
        )
        if (fastResult && !fastResult.cancelled) {
          for (const item of fastResult.items) {
            unifiedEmittedIds.add(item.id)
          }
          return new TuffSearchResultBuilder(searchQuery)
            .setItems(fastResult.items)
            .setDuration(fastResult.durationMs)
            .setSources([
              {
                providerId: 'unified-rust-search-kernel',
                providerName: 'Unified Rust Search Kernel',
                duration: fastResult.durationMs,
                resultCount: fastResult.items.length,
                status: 'success'
              }
            ])
            .build()
        }

        // Lossless Wave-1 fallback if unified search returned null or degraded mid-query.
        if (signal.aborted) {
          return new TuffSearchResultBuilder(searchQuery)
            .setItems([])
            .setDuration(performance.now() - startedAt)
            .setSources([])
            .build()
        }
        if (deferredFileProvider) {
          fileProviderHandledByFallback = true
        }
        const fallbackResults = await Promise.allSettled(
          coveredProviders.map((provider) => provider.onSearch(searchQuery, signal))
        )
        const fallbackItems: TuffItem[] = []
        for (const outcome of fallbackResults) {
          if (outcome.status === 'fulfilled' && Array.isArray(outcome.value?.items)) {
            fallbackItems.push(...outcome.value.items)
          }
        }
        const duration = performance.now() - startedAt
        return new TuffSearchResultBuilder(searchQuery)
          .setItems(fallbackItems)
          .setDuration(duration)
          .setSources([
            {
              providerId: 'unified-rust-search-kernel',
              providerName: 'Unified Rust Search Kernel',
              duration,
              resultCount: fallbackItems.length,
              status: 'success'
            }
          ])
          .build()
      }
    }

    if (deferredFileProvider) {
      const targetFileProvider = deferredFileProvider
      // Keep async content-FTS5 recall streaming in the deferred layer while the unified
      // fast pass serves `<2ms` local filename/path hits on the first frame.
      const deferredContentCompanion: ISearchProvider<ProviderContext> = {
        id: targetFileProvider.id,
        name: targetFileProvider.name,
        type: targetFileProvider.type,
        supportedInputTypes: targetFileProvider.supportedInputTypes,
        priority: 'deferred',
        onSearch: async (searchQuery, signal) => {
          if (fileProviderHandledByFallback || signal.aborted) {
            return new TuffSearchResultBuilder(searchQuery).setItems([]).setDuration(0).build()
          }
          const result = await targetFileProvider.onSearch(searchQuery, signal)
          if (unifiedEmittedIds.size === 0 || !Array.isArray(result.items)) {
            return result
          }
          const streamedItems = result.items.filter((item) => {
            if (!unifiedEmittedIds.has(item.id)) return true
            const ftsScore = item.meta?.extension?.search?.ftsScore
            return typeof ftsScore === 'number' && ftsScore > 0
          })
          return {
            ...result,
            items: streamedItems
          }
        }
      }
      uncoveredProviders.push(deferredContentCompanion)
    }

    return [unifiedProvider, ...uncoveredProviders]
  }

  public async preparePrivacyRetentionCleanup(): Promise<void> {
    await this.searchUsageService.flush()
    // Pending foreground instants land first, so the cutoff applies to them like every other row.
    await this.foregroundActivity?.flush()
  }

  /**
   * Read-only counters for the query cache (#346).
   *
   * Counts and durations only -- no query text, no cache key, no item content -- so a report
   * built from this cannot reconstruct what anyone searched for.
   */
  public getSearchCacheTelemetry(): SearchCacheTelemetrySnapshot {
    return this.cacheTelemetry.snapshot()
  }

  public completePrivacyRetentionCleanup(): void {
    this.searchUsageService.invalidateRetentionCaches()
    this.queryCompletionService?.invalidateCache?.()
    this.cacheTelemetry.recordInvalidation('privacy-cleanup', this.searchCache.size)
    this.searchCache.clear()
    // Clears the in-memory instants synchronously, then reloads only what survived the cutoff.
    void this.foregroundActivity?.resetFromStore()
    this.recommendationEngine?.invalidateCache()
  }

  registerIndexCommitStream(context: StreamContext<CoreBoxSearchIndexCommitPayload>): void {
    this.indexCommitDispatcher.registerStream(context)
  }

  /**
   * A hydrated app icon changes only presentation: application search-index records, their
   * revision, and search-result cache entries remain valid. The existing commit stream is the
   * renderer's bounded empty-query refresh channel, so use it for this explicit metadata-only
   * invalidation rather than inventing an icon-only index mutation.
   */
  public invalidateAppRecommendationPresentation(): void {
    this.indexCommitDispatcher.refreshRecommendationGrid()
  }

  /**
   * Starts the OS foreground tracker the recommendation engine dates "last used" with, and hands
   * CoreBox's source-app snapshot the app it already knows is in front. Inert off macOS; nothing is
   * recorded while either recommendation switch is off.
   */
  private startForegroundActivityTracking(dbUtils: DbUtils): ForegroundAppActivityTracker {
    void this.foregroundActivity?.stop()
    const tracker = new ForegroundAppActivityTracker({
      subscribe: subscribeDarwinForegroundActivations,
      isEnabled: isForegroundActivityTrackingEnabled,
      describe: describeDarwinRunningApps
    })
    foregroundAppSnapshotStore.setInstantSource(tracker)
    void tracker
      .start({
        load: (since) => dbUtils.getAppForegroundActivity(since),
        save: (entries) => dbUtils.saveAppForegroundActivity(entries)
      })
      .catch((error) => {
        searchEngineLog.warn('Failed to start foreground app activity tracking', { error })
      })
    return tracker
  }

  registerProvider(provider: ISearchProvider<ProviderContext>): void {
    if (!this.providerRegistry.register(provider)) return
    // Providers that can rebuild recommendation items opt in by implementing the capability;
    // the rest return null here and never appear in the empty-state grid. Registration is pushed
    // from this side on purpose — the recommendation registry must not import providers, or the
    // cycle that `item-rebuilder`'s dynamic imports currently absorb becomes a static one.
    recommendationSourceRegistry.registerProviderSource(provider)
  }

  unregisterProvider(providerId: string): void {
    if (!this.providerRegistry.unregister(providerId)) return
    recommendationSourceRegistry.unregister(providerId)
  }

  activateProviders(activations: IProviderActivate[] | null): Promise<void> {
    return this.providerRegistry.activate(activations)
  }

  deactivateProvider(uniqueKey: string): Promise<void> {
    return this.providerRegistry.deactivate(uniqueKey)
  }

  deactivateProviders(): Promise<void> {
    return this.providerRegistry.deactivateAll()
  }

  getActiveProviders(
    activations: ReadonlyMap<
      string,
      IProviderActivate
    > | null = this.providerRegistry.getActivationMap()
  ): ISearchProvider<ProviderContext>[] {
    return this.providerRegistry.getActiveFor(activations)
  }

  public getActivationState(): IProviderActivate[] | null {
    return this.providerRegistry.getActivationState()
  }

  public getProvidersByIds(ids: string[]): ISearchProvider<ProviderContext>[] {
    return this.providerRegistry.getByIds(ids)
  }
  private logSearchTrace(params: SearchTraceParams): void {
    this.telemetryService.logSearchTrace(params)
  }

  public cancelSearch(searchId: string, caller?: SearchCallerIdentity): boolean {
    const session = this.sessionRegistry.get(searchId)
    if (!session || (caller && !session.owns(caller))) return false
    if (!this.sessionRegistry.cancel(searchId, caller)) return false

    if (searchLogger.isEnabled()) {
      searchLogger.logSearchPhase('Cancel Search', `Cancelling search with ID: ${searchId}`)
    }
    this.logSearchTrace({
      event: 'session.cancel',
      sessionId: searchId,
      query: session.query,
      cancelled: true,
      includeDetails: true
    })
    return true
  }

  public cancelSearchFromSender(searchId: string, senderId: number): boolean {
    const session = this.sessionRegistry.get(searchId)
    if (!session || session.caller.senderId !== senderId) return false
    return this.cancelSearch(searchId, session.caller)
  }

  private async orchestrateSearchQuery(
    query: TuffQuery,
    activations: ReadonlyMap<
      string,
      IProviderActivate
    > | null = this.providerRegistry.getActivationMap()
  ): Promise<QueryOrchestrationResult & { durationMs: number }> {
    return await this.queryOrchestrator.orchestrate(query, activations)
  }

  private aggregateProvidersForQuery(
    providers: ISearchProvider<ProviderContext>[],
    query: TuffQuery,
    options: { providerFilter?: string }
  ): { providers: ISearchProvider<ProviderContext>[]; durationMs: number } {
    return this.queryOrchestrator.aggregate(providers, query, options)
  }

  private appendCompatibilityNotice(
    items: TuffItem[],
    query: TuffQuery,
    providerFilter?: string
  ): TuffItem[] {
    return this.queryOrchestrator.appendCompatibilityNotice(items, query, providerFilter)
  }

  private async mergeAndRankItems({
    sessionId,
    query,
    items,
    signal,
    includeCompletion
  }: {
    sessionId: string
    query: TuffQuery
    items: TuffItem[]
    signal: AbortSignal
    includeCompletion: boolean
  }): Promise<{
    sortedItems: TuffItem[]
    sortingDuration: number
    usageStatsDuration: number
    completionDuration: number
    mergeRankDuration: number
  }> {
    const startedAt = performance.now()
    const mergeRankContext = enterPerfContext('Search.pipeline.merge-rank', {
      sessionId,
      itemCount: items.length,
      includeCompletion
    })

    try {
      let usageStatsDuration = 0
      let completionDuration = 0

      const usageStatsStartedAt = performance.now()
      const usageStatsContext = enterPerfContext('Search.usageStats', {
        sessionId,
        itemCount: items.length
      })
      const usageAndPinnedPromise = this._enrichUsageAndPinned(items).finally(() => {
        usageStatsDuration = performance.now() - usageStatsStartedAt
        usageStatsContext()
      })

      let completionPromise: Promise<void> = Promise.resolve()
      if (includeCompletion && this.queryCompletionService) {
        const completionStartedAt = performance.now()
        const completionContext = enterPerfContext('Search.completion', {
          sessionId,
          queryLength: (query.text || '').length
        })
        completionPromise = this.queryCompletionService
          .injectCompletionWeights(query.text || '', items)
          .finally(() => {
            completionDuration = performance.now() - completionStartedAt
            completionContext()
          })
      }

      await Promise.all([usageAndPinnedPromise, completionPromise])

      const sortingContext = enterPerfContext(
        'Search.sort',
        {
          sessionId,
          itemCount: items.length
        },
        { mode: 'blocking' }
      )
      const sortingStartedAt = performance.now()
      let sortedItems: TuffItem[] = []
      try {
        ;({ sortedItems } = this.sorter.sort(items, query, signal))
      } finally {
        sortingContext()
      }
      const sortingDuration = performance.now() - sortingStartedAt

      return {
        sortedItems,
        sortingDuration,
        usageStatsDuration,
        completionDuration,
        mergeRankDuration: performance.now() - startedAt
      }
    } finally {
      mergeRankContext()
    }
  }

  /**
   * After first results render, asynchronously surface files that are
   * semantically related to the query but were missed by the keyword/FTS pass,
   * and merge them into the still-active session using the shared enriched rank.
   * Runs off the hot search path; an aborted session drops the recall silently.
   * The renderer preserves existing row order and inserts recalled rows by score
   * only while no result is selected; otherwise recalled rows append.
   */
  private async scheduleDeferredSemanticRecall(
    sessionId: string,
    query: TuffQuery,
    providerFilter: string | undefined,
    baseItems: TuffItem[],
    signal: AbortSignal,
    sendUpdateToFrontend: (itemsToSend: TuffItem[]) => void
  ): Promise<void> {
    const text = query.text?.trim()
    if (!text || !isDeferredSemanticQueryEligible(text)) return
    if (providerFilter) return
    if (signal.aborted) return

    try {
      const excludeIds = new Set(baseItems.map((item) => item.id))
      const recallCandidates = await new Promise<TuffItem[]>((resolve, reject) => {
        const onAbort = (): void => {
          signal.removeEventListener('abort', onAbort)
          resolve([])
        }
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) {
          onAbort()
          return
        }
        void fileProvider.semanticRecall(query, excludeIds, signal).then(
          (items) => {
            signal.removeEventListener('abort', onAbort)
            resolve(items)
          },
          (error) => {
            signal.removeEventListener('abort', onAbort)
            reject(error)
          }
        )
      })
      const recallItems = this.filterCurrentFileScope(recallCandidates)
      if (recallItems.length === 0 || signal.aborted) return
      const { sortedItems } = await this.mergeAndRankItems({
        sessionId,
        query,
        items: recallItems,
        signal,
        includeCompletion: true
      })
      if (signal.aborted) return
      sendUpdateToFrontend(sortedItems)
    } catch (error) {
      searchEngineLog.debug('Deferred semantic recall skipped', {
        error,
        meta: { sessionId }
      })
    }
  }

  startSearch(query: TuffQuery, context?: SearchRequestContext): SearchExecution {
    // The CoreBox window outlives module teardown ordering, so a renderer search
    // stream can arrive after destroy(). Without this it built a live session
    // against dbUtils/indexWriter handles that were already closed (#678).
    if (this.destroying) {
      throw new Error('Search engine is shutting down')
    }

    const onboardingDecision = onboardingGate.evaluate()
    if (onboardingDecision.state !== 'allowed') {
      throw new OnboardingGateError(onboardingDecision)
    }

    const caller: SearchCallerIdentity = context?.caller ?? {
      kind: 'background',
      id: `background:${crypto.randomUUID()}`
    }
    // Automatically supersede any earlier in-flight session from the same interactive UI surface so
    // rapid keystrokes cancel redundant native, worker, and semantic work immediately.
    if (INTERACTIVE_AUTO_CANCEL_CALLERS.has(caller.kind)) {
      this.sessionRegistry.cancelByCaller(caller)
    }
    const activations =
      context?.activations === undefined
        ? this.providerRegistry.getActivationState()
        : context.activations
    const session = this.sessionRegistry.create({
      caller,
      query,
      activations,
      sink: context?.sink,
      sourceAppContext: caller.kind === 'core-box' ? resolvePreviousAppContext() : undefined
    })
    const executionQuery: TuffQuery =
      session.query.inputs && session.query.inputs.length > 0
        ? {
            ...session.query,
            inputs: session.query.inputs.map((input) => ({ ...input }))
          }
        : { ...session.query }
    const result = this.executeSearch(executionQuery, session)
      .then(async (initialResult) => {
        const wireResult = projectWireSearchResult(initialResult, caller.kind)
        await session.publishSnapshot(wireResult)
        return wireResult
      })
      .catch((error) => {
        session.fail(error)
        throw error
      })

    return {
      sessionId: session.id,
      result,
      completed: session.completed,
      cancel: () => this.sessionRegistry.cancel(session.id, caller)
    }
  }

  async search(query: TuffQuery, context?: SearchRequestContext): Promise<TuffSearchResult> {
    return await this.startSearch(query, context).result
  }

  private async executeSearch(query: TuffQuery, session: SearchSession): Promise<TuffSearchResult> {
    const sessionId = session.id
    const pipelineDurations: SearchPipelineStageDurations = {
      parseDuration: 0,
      providerAggregationDuration: 0,
      mergeRankDuration: 0
    }
    const { providerFilter, cacheKey, providerConfigSignature, durationMs } =
      await this.orchestrateSearchQuery(query, session.activationMap)
    session.associateCache(cacheKey)
    pipelineDurations.parseDuration = durationMs
    const normalizedQueryText = (query.text || '').trim().toLowerCase()
    const activationKeys = session.activationMap
      ? Array.from(session.activationMap.keys()).sort().join(',')
      : ''
    const scopeSignature = `${providerFilter ?? ''}|${providerConfigSignature}|${activationKeys}`

    searchLogger.searchSessionStart(query.text, sessionId)
    searchLogger.logSearchPhase(
      'Query Received',
      `len=${query.text?.length ?? 0}, hash=${toQueryHash(query.text || '')}, inputs=${query.inputs?.length || 0}`
    )
    this.logSearchTrace({
      event: 'ipc.query.received',
      sessionId,
      query,
      timings: { parseMs: pipelineDurations.parseDuration }
    })
    this.logSearchTrace({
      event: 'session.start',
      sessionId,
      query,
      timings: { parseMs: pipelineDurations.parseDuration }
    })

    if (session.signal.aborted) {
      const cancelledResult = new TuffSearchResultBuilder(query)
        .setItems([])
        .setDuration(Date.now() - session.startedAt)
        .setSources([])
        .build()
      cancelledResult.sessionId = sessionId
      cancelledResult.activate = session.getActivationState() ?? undefined
      this.logSearchTrace({
        event: 'session.end',
        sessionId,
        query,
        timings: {
          parseMs: pipelineDurations.parseDuration,
          totalMs: Date.now() - session.startedAt
        },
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

    const searchRevision = searchIndexCommitHub.getRevision()
    const currentGlobalAnonymousRevision = searchIndexCommitHub.getGlobalAnonymousRevision()
    const cachedEntry = this.searchCache.get(cacheKey)
    const cacheCheckedAt = Date.now()
    const cachedAgeMs = cachedEntry ? cacheCheckedAt - cachedEntry.timestamp : 0
    // Per-provider revision tracking (#346 / Wave-1): unrelated provider commits (e.g. background
    // file-provider writes) no longer evict app/plugin query cache entries.
    const cacheOutcome = classifySearchCacheLookup({
      entry: cachedEntry,
      currentRevision: searchRevision,
      getSourceGeneration: (providerId) => searchIndexCommitHub.getSourceGeneration(providerId),
      currentGlobalAnonymousRevision,
      now: cacheCheckedAt,
      ttlMs: SEARCH_CACHE_TTL_MS
    })
    let servedCachedEntry: SearchCacheEntry | undefined
    let servedCachedResult: TuffSearchResult | null = null
    if (cacheOutcome === 'hit' && cachedEntry) {
      servedCachedEntry = cachedEntry
      servedCachedResult = materializeCachedSearchResult(cachedEntry.result, sessionId)
    } else {
      const missReason = cacheOutcome === 'hit' ? 'absent' : cacheOutcome
      // Dropped here rather than at commit time, so the reason survives to be counted.
      if (cachedEntry && missReason !== 'absent') {
        this.searchCache.delete(cacheKey)
        this.cacheTelemetry.recordInvalidation(
          missReason === 'revision-mismatch' ? 'index-commit' : 'lru-evict',
          1
        )
      }
      const narrowed =
        missReason === 'absent'
          ? this.tryNarrowFromPrefixCache({
              query,
              normalizedText: normalizedQueryText,
              scopeSignature,
              sessionId,
              signal: session.signal,
              now: cacheCheckedAt,
              currentRevision: searchRevision,
              currentGlobalAnonymousRevision
            })
          : null
      if (narrowed) {
        servedCachedEntry = narrowed.entry
        servedCachedResult = narrowed.result
      } else {
        this.cacheTelemetry.recordMiss(missReason)
      }
    }
    if (servedCachedEntry && servedCachedResult) {
      const effectiveAgeMs =
        servedCachedEntry === cachedEntry
          ? cachedAgeMs
          : cacheCheckedAt - servedCachedEntry.timestamp
      this.cacheTelemetry.recordHit(effectiveAgeMs, servedCachedEntry.result.duration)
      servedCachedResult.items = await dropMissingIndexedFilesAsync(
        this.filterCurrentFileScope(servedCachedResult.items ?? []),
        FILE_INDEXED_SOURCE_ID
      )
      const cachedItems = servedCachedResult.items.length
      this.logSearchTrace({
        event: 'first.result',
        sessionId,
        query,
        timings: {
          parseMs: pipelineDurations.parseDuration,
          totalMs: pipelineDurations.parseDuration
        },
        result: { firstCount: cachedItems, totalCount: cachedItems }
      })
      this.logSearchTrace({
        event: 'session.end',
        sessionId,
        query,
        timings: {
          parseMs: pipelineDurations.parseDuration,
          totalMs: pipelineDurations.parseDuration
        },
        result: { firstCount: cachedItems, totalCount: cachedItems },
        sourceStats: (servedCachedResult.sources as SearchTraceSourceStat[] | undefined) ?? [],
        providerFilter,
        includeDetails: false
      })
      searchEngineLog.debug(
        `Cache hit for query len=${query.text?.length ?? 0}, hash=${toQueryHash(query.text || '')}`
      )
      session.complete({
        activate: servedCachedResult.activate,
        sources: servedCachedResult.sources
      })
      return servedCachedResult
    }

    searchEngineLog.debug(`Starting search session ${sessionId}`)
    const startTime = session.startedAt

    // Empty query detection: return recommendations
    if ((!query.text || query.text === '') && (!query.inputs || query.inputs.length === 0)) {
      searchEngineLog.debug('Empty query detected, generating recommendations')

      if (this.recommendationEngine) {
        try {
          // Accepted executes may still be in flight (a provider counted one and returned): settle
          // them before reading, so the first grid after a use reflects the committed row rather
          // than the database as it was before the action.
          await this.searchUsageService.flush()
          const recommendationResult = await this.recommendationEngine.recommend({ limit: 10 })
          const recommendationItems = this.filterCurrentFileScope(recommendationResult.items)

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
            this.logSearchTrace({
              event: 'session.end',
              sessionId,
              query,
              timings: { parseMs: pipelineDurations.parseDuration, totalMs: 0 },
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
          const detail = totalDuration >= SEARCH_TRACE_SLOW_THRESHOLD_MS
          this.logSearchTrace({
            event: 'first.result',
            sessionId,
            query,
            timings: {
              parseMs: pipelineDurations.parseDuration,
              totalMs: totalDuration
            },
            result: {
              firstCount: recommendationItems.length,
              totalCount: recommendationItems.length
            }
          })
          this.logSearchTrace({
            event: 'session.end',
            sessionId,
            query,
            timings: {
              parseMs: pipelineDurations.parseDuration,
              totalMs: totalDuration
            },
            result: {
              firstCount: recommendationItems.length,
              totalCount: recommendationItems.length
            },
            includeDetails: detail
          })
          session.complete({ activate: result.activate, sources: result.sources })
          return result
        } catch (error) {
          searchEngineLog.error('Failed to generate recommendations', { error })
          this.logSearchTrace({
            event: 'session.error',
            sessionId,
            query,
            timings: {
              parseMs: pipelineDurations.parseDuration,
              totalMs: Date.now() - startTime
            },
            includeDetails: true,
            error
          })

          // fallback to empty result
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
      } else {
        const emptyResult = new TuffSearchResultBuilder(query)
          .setItems([])
          .setDuration(0)
          .setSources([])
          .build()
        emptyResult.sessionId = sessionId
        this.logSearchTrace({
          event: 'session.end',
          sessionId,
          query,
          timings: { parseMs: pipelineDurations.parseDuration, totalMs: Date.now() - startTime },
          result: { firstCount: 0, totalCount: 0 },
          includeDetails: false
        })
        emptyResult.activate = session.getActivationState() ?? undefined
        session.complete({ activate: emptyResult.activate, sources: [] })
        return emptyResult
      }
    }

    this._recordSearchUsage(sessionId, query)

    return new Promise((resolve) => {
      let isFirstUpdate = true
      let didResolveInitial = false
      let providersToSearch = this.getActiveProviders(session.activationMap)
      let gatherController: IGatherController | null = null
      // Everything this session published, keyed by id, so completion can cache
      // the accumulated set instead of the first batch alone.
      const publishedItems = new Map<string, TuffItem>()
      let publishedBatchCount = 0
      const trackPublishedItems = (items: TuffItem[]): void => {
        if (items.length === 0) return
        publishedBatchCount += 1
        for (const item of items) publishedItems.set(item.id, item)
      }

      const finalizeWithError = (error: unknown): void => {
        searchEngineLog.error('Search gather pipeline failed', {
          error,
          meta: {
            sessionId,
            queryLen: query.text?.length ?? 0,
            queryHash: toQueryHash(query.text || '')
          }
        })

        try {
          gatherController?.abort()
        } catch {
          // ignore
        }

        // A failed gather never reaches the normal completion path, so without
        // this the session's entry stayed in the map for the process lifetime —
        // one per keystroke for a provider that throws on every query (#669).
        this.searchFirstResultMetrics.delete(sessionId)

        const totalDuration = Date.now() - startTime
        this.logSearchTrace({
          event: 'session.error',
          sessionId,
          query,
          timings: {
            parseMs: pipelineDurations.parseDuration,
            providerSelectMs: pipelineDurations.providerAggregationDuration,
            mergeRankMs: pipelineDurations.mergeRankDuration,
            totalMs: totalDuration
          },
          includeDetails: true,
          providerFilter,
          error
        })
        const failedResult = new TuffSearchResultBuilder(query)
          .setItems([])
          .setDuration(totalDuration)
          .setSources([])
          .build()
        failedResult.sessionId = sessionId
        failedResult.activate = session.getActivationState() ?? undefined

        if (!didResolveInitial) {
          didResolveInitial = true
          resolve(failedResult)
        }

        session.complete({ activate: failedResult.activate, sources: [] })
      }

      const providerAggregation = this.aggregateProvidersForQuery(providersToSearch, query, {
        providerFilter
      })
      providersToSearch = providerAggregation.providers
      pipelineDurations.providerAggregationDuration = providerAggregation.durationMs
      const participatingProviderIds = providersToSearch.map((provider) => provider.id)
      const capturedSourceGenerations =
        searchIndexCommitHub.getSourceGenerations(participatingProviderIds)
      const capturedGlobalAnonymousRevision = searchIndexCommitHub.getGlobalAnonymousRevision()

      searchLogger.searchProviders(participatingProviderIds)
      const gatherProviders = this.resolveProvidersWithUnifiedFastPath(
        providersToSearch,
        query,
        session
      )

      const sendUpdateToFrontend = (itemsToSend: TuffItem[]): void => {
        if (gatherController?.signal.aborted || session.signal.aborted) return

        const frontendItems = this.limitFrontendItems(itemsToSend, SEARCH_UPDATE_ITEM_LIMIT)
        trackPublishedItems(frontendItems)
        session.publishUpdate(projectWireTuffItems(frontendItems, session.caller.kind))
      }

      let semanticRecall: Promise<void> | undefined
      const startSemanticRecall = (): Promise<void> => {
        semanticRecall ??= this.scheduleDeferredSemanticRecall(
          sessionId,
          query,
          providerFilter,
          [...publishedItems.values()],
          AbortSignal.any([gatherController!.signal, session.signal]),
          (items) => sendUpdateToFrontend(items.filter((item) => !publishedItems.has(item.id)))
        )
        return semanticRecall
      }

      searchLogger.logSearchPhase('Initialization', 'Setting up search aggregator')

      gatherController = gatherAggregator(gatherProviders, query, async (update) => {
        try {
          searchLogger.searchUpdate(update.isDone, update.newResults.length)
          if (update.isDone && update.cancelled) {
            this.updateProviderHealth(update.sourceStats || [])
            const totalDuration = Date.now() - startTime

            if (!didResolveInitial) {
              didResolveInitial = true
              isFirstUpdate = false
              const cancelledResult = new TuffSearchResultBuilder(query)
                .setItems([])
                .setDuration(totalDuration)
                .setSources(update.sourceStats || [])
                .build()
              cancelledResult.sessionId = sessionId
              cancelledResult.activate = session.getActivationState() ?? undefined
              resolve(cancelledResult)
            }

            searchLogger.searchSessionEnd(sessionId, update.totalCount)
            this.searchFirstResultMetrics.delete(sessionId)
            this.logSearchTrace({
              event: 'session.end',
              sessionId,
              query,
              timings: {
                parseMs: pipelineDurations.parseDuration,
                providerSelectMs: pipelineDurations.providerAggregationDuration,
                mergeRankMs: pipelineDurations.mergeRankDuration,
                totalMs: totalDuration
              },
              result: { totalCount: update.totalCount },
              sourceStats: (update.sourceStats ?? []) as SearchTraceSourceStat[],
              providerFilter,
              cancelled: true,
              includeDetails: totalDuration >= SEARCH_TRACE_SLOW_THRESHOLD_MS
            })

            const finalActivationState = session.getActivationState() ?? undefined
            session.complete({
              cancelled: true,
              activate: finalActivationState,
              sources: update.sourceStats ?? []
            })
            searchLogger.logSearchPhase(
              'Search End',
              `Cancelled with activation state: ${JSON.stringify(finalActivationState)}`
            )
            return
          }

          if (update.isDone) {
            this.updateProviderHealth(update.sourceStats || [])
            if (!didResolveInitial) {
              didResolveInitial = true

              if (isFirstUpdate) {
                isFirstUpdate = false
                const initialItems = update.newResults.flatMap((res) => res.items)

                const {
                  sortedItems: rawSortedItems,
                  sortingDuration,
                  usageStatsDuration,
                  completionDuration,
                  mergeRankDuration
                } = await this.mergeAndRankItems({
                  sessionId,
                  query,
                  items: initialItems,
                  signal: gatherController!.signal,
                  includeCompletion: true
                })
                if (gatherController!.signal.aborted || session.signal.aborted) {
                  // Cancelled while merging. The sibling branches simply return, but this one
                  // has already claimed `didResolveInitial` and the gather has delivered its
                  // last update, so nothing else will ever settle `result`: publish the same
                  // empty cancelled outcome the cancelled-terminal branch does.
                  const cancelledDuration = Date.now() - startTime
                  const cancelledResult = new TuffSearchResultBuilder(query)
                    .setItems([])
                    .setDuration(cancelledDuration)
                    .setSources(update.sourceStats || [])
                    .build()
                  cancelledResult.sessionId = sessionId
                  cancelledResult.activate = session.getActivationState() ?? undefined
                  this.searchFirstResultMetrics.delete(sessionId)
                  resolve(cancelledResult)
                  session.complete({
                    cancelled: true,
                    activate: cancelledResult.activate,
                    sources: update.sourceStats ?? []
                  })
                  return
                }
                pipelineDurations.mergeRankDuration = mergeRankDuration
                const sortedItems = this.appendCompatibilityNotice(
                  rawSortedItems,
                  query,
                  providerFilter
                )

                session.mergeActivations(update.newResults)

                const totalDuration = Date.now() - startTime
                const frontendItems = this.limitFrontendItems(sortedItems)
                const initialResult = new TuffSearchResultBuilder(query)
                  .setItems(frontendItems)
                  .setDuration(totalDuration)
                  .setSources(update.sourceStats || [])
                  .build()
                initialResult.sessionId = sessionId
                initialResult.activate = session.getActivationState() ?? undefined
                trackPublishedItems(frontendItems)

                this.searchFirstResultMetrics.set(sessionId, {
                  firstResultMs: totalDuration,
                  firstResultCount: sortedItems.length,
                  sortingDuration,
                  usageStatsDuration,
                  completionDuration,
                  stageDurations: { ...pipelineDurations }
                })

                this.logSearchTrace({
                  event: 'first.result',
                  sessionId,
                  query,
                  timings: {
                    parseMs: pipelineDurations.parseDuration,
                    providerSelectMs: pipelineDurations.providerAggregationDuration,
                    mergeRankMs: pipelineDurations.mergeRankDuration,
                    totalMs: totalDuration
                  },
                  result: { firstCount: sortedItems.length, totalCount: sortedItems.length },
                  sourceStats: (update.sourceStats ?? []) as SearchTraceSourceStat[],
                  providerFilter
                })

                resolve(initialResult)
              } else {
                const totalDuration = Date.now() - startTime
                const resolvedResult = new TuffSearchResultBuilder(query)
                  .setItems([])
                  .setDuration(totalDuration)
                  .setSources(update.sourceStats || [])
                  .build()
                resolvedResult.sessionId = sessionId
                resolvedResult.activate = session.getActivationState() ?? undefined
                resolve(resolvedResult)
              }
            }

            session.mergeActivations(update.newResults)
            const preSemanticActivationState = session.getActivationState() ?? undefined
            const preSemanticDuration = Date.now() - startTime
            const sourceStatsList = update.sourceStats ?? []
            const isMonotonicOnly =
              participatingProviderIds.length > 0 &&
              participatingProviderIds.every((id) => MONOTONIC_PREFIX_PROVIDERS.has(id))
            const isTruncated =
              publishedItems.size >= SEARCH_FRONTEND_ITEM_LIMIT ||
              sourceStatsList.some(
                (stat) =>
                  stat.status !== 'success' ||
                  (typeof stat.resultCount === 'number' &&
                    stat.resultCount >= MONOTONIC_PREFIX_TRUNCATION_THRESHOLD)
              )
            const cachePrefixMeta: SearchCachePrefixMeta | undefined =
              normalizedQueryText.length >= MONOTONIC_PREFIX_MIN_PARENT_LENGTH &&
              !/[\s:*?/\\]/.test(normalizedQueryText) &&
              !(query.inputs && query.inputs.length > 0)
                ? {
                    normalizedText: normalizedQueryText,
                    scopeSignature,
                    providerIds: participatingProviderIds,
                    monotonicOnly: isMonotonicOnly,
                    truncated: isTruncated
                  }
                : undefined

            // Cache non-semantic gather results immediately when gather finishes so repeat
            // keystrokes hit cache right away without waiting for deferred semantic inference.
            if (!session.signal.aborted) {
              this.cacheAccumulatedSearchResult({
                cacheKey,
                query,
                items: [...publishedItems.values()],
                signal: gatherController!.signal,
                duration: preSemanticDuration,
                sources: sourceStatsList,
                activate: preSemanticActivationState,
                revision: searchRevision,
                batchCount: publishedBatchCount,
                sourceGenerations: capturedSourceGenerations,
                globalAnonymousRevision: capturedGlobalAnonymousRevision,
                prefixMeta: cachePrefixMeta
              })
            }

            const preSemanticCount = publishedItems.size
            await startSemanticRecall()

            // Handle final state and notify frontend
            const totalResults =
              typeof update.totalCount === 'number'
                ? update.totalCount
                : update.newResults.reduce((acc, res) => acc + res.items.length, 0)
            searchLogger.searchSessionEnd(sessionId, totalResults)
            const totalDuration = Date.now() - startTime
            const firstResultMetrics = this.searchFirstResultMetrics.get(sessionId)
            this.searchFirstResultMetrics.delete(sessionId)
            if (firstResultMetrics) {
              this._recordSearchMetrics({
                sessionId,
                query,
                totalDuration,
                firstResultMs: firstResultMetrics.firstResultMs,
                firstResultCount: firstResultMetrics.firstResultCount,
                sortingDuration: firstResultMetrics.sortingDuration,
                usageStatsDuration: firstResultMetrics.usageStatsDuration,
                completionDuration: firstResultMetrics.completionDuration,
                stageDurations: firstResultMetrics.stageDurations,
                sourceStats: update.sourceStats || [],
                resultCount: totalResults,
                providerFilter
              })
            }
            this.logSearchTrace({
              event: 'session.end',
              sessionId,
              query,
              timings: {
                parseMs: pipelineDurations.parseDuration,
                providerSelectMs: pipelineDurations.providerAggregationDuration,
                mergeRankMs: pipelineDurations.mergeRankDuration,
                totalMs: totalDuration
              },
              result: { totalCount: totalResults },
              sourceStats: (update.sourceStats ?? []) as SearchTraceSourceStat[],
              providerFilter,
              includeDetails: totalDuration >= SEARCH_TRACE_SLOW_THRESHOLD_MS
            })
            const finalActivationState = session.getActivationState() ?? undefined
            if (publishedItems.size > preSemanticCount && !session.signal.aborted) {
              this.cacheAccumulatedSearchResult({
                cacheKey,
                query,
                items: [...publishedItems.values()],
                signal: gatherController!.signal,
                duration: totalDuration,
                sources: sourceStatsList,
                activate: finalActivationState,
                revision: searchRevision,
                batchCount: publishedBatchCount,
                sourceGenerations: capturedSourceGenerations,
                globalAnonymousRevision: capturedGlobalAnonymousRevision,
                prefixMeta: cachePrefixMeta
              })
            }
            session.complete({
              activate: finalActivationState,
              sources: update.sourceStats
            })
            searchLogger.logSearchPhase(
              'Search End',
              `Final activation state: ${JSON.stringify(finalActivationState)}`
            )
            return
          }

          if (isFirstUpdate) {
            isFirstUpdate = false
            const initialItems = update.newResults.flatMap((res) => res.items)

            const {
              sortedItems: rawSortedItems,
              sortingDuration,
              usageStatsDuration,
              completionDuration,
              mergeRankDuration
            } = await this.mergeAndRankItems({
              sessionId,
              query,
              items: initialItems,
              signal: gatherController!.signal,
              includeCompletion: true
            })
            if (gatherController!.signal.aborted || session.signal.aborted) return
            pipelineDurations.mergeRankDuration = mergeRankDuration
            const sortedItems = this.appendCompatibilityNotice(
              rawSortedItems,
              query,
              providerFilter
            )

            session.mergeActivations(update.newResults)

            const totalDuration = Date.now() - startTime
            const frontendItems = this.limitFrontendItems(sortedItems)
            const initialResult = new TuffSearchResultBuilder(query)
              .setItems(frontendItems)
              .setDuration(totalDuration)
              .setSources(update.sourceStats || [])
              .build()
            initialResult.sessionId = sessionId
            initialResult.activate = session.getActivationState() ?? undefined
            trackPublishedItems(frontendItems)

            this.searchFirstResultMetrics.set(sessionId, {
              firstResultMs: totalDuration,
              firstResultCount: sortedItems.length,
              sortingDuration,
              usageStatsDuration,
              completionDuration,
              stageDurations: { ...pipelineDurations }
            })

            this.logSearchTrace({
              event: 'first.result',
              sessionId,
              query,
              timings: {
                parseMs: pipelineDurations.parseDuration,
                providerSelectMs: pipelineDurations.providerAggregationDuration,
                mergeRankMs: pipelineDurations.mergeRankDuration,
                totalMs: totalDuration
              },
              result: { firstCount: sortedItems.length, totalCount: sortedItems.length },
              sourceStats: (update.sourceStats ?? []) as SearchTraceSourceStat[],
              providerFilter
            })

            resolve(initialResult)
            didResolveInitial = true
            void startSemanticRecall()
          } else if (update.newResults.length > 0) {
            // This is a subsequent update
            const subsequentItems = update.newResults.flatMap((res) => res.items)

            const { sortedItems } = await this.mergeAndRankItems({
              sessionId,
              query,
              items: subsequentItems,
              signal: gatherController!.signal,
              includeCompletion: true
            })
            if (gatherController!.signal.aborted || session.signal.aborted) return
            session.mergeActivations(update.newResults)
            sendUpdateToFrontend(sortedItems)
          }
        } catch (error) {
          finalizeWithError(error)
        }
      })

      session.attachGather(gatherController)
    })
  }

  private async _recordSearchUsage(sessionId: string, query: TuffQuery): Promise<void> {
    await this.searchUsageService.recordSearch(sessionId, query)
  }

  private async _enrichUsageAndPinned(items: TuffItem[]): Promise<void> {
    await this.searchUsageService.enrichUsageAndPinned(items)
  }

  private invalidatePinnedCache(): void {
    this.searchUsageService.invalidatePinnedCache()
  }

  private _recordSearchMetrics(params: SearchMetricsRecordParams): void {
    this.telemetryService.recordSearchMetrics(params)
  }

  private async withExecuteSourceApp<T>(
    sessionId: string | undefined,
    operation: () => Promise<T>
  ): Promise<T> {
    const trace = sessionId ? this.sessionRegistry.getTrace(sessionId) : undefined
    const sourceContext = trace?.sourceAppContext
      ? await trace.sourceAppContext
      : await resolvePreviousAppContext()
    return withPreviousAppContext(sourceContext, operation)
  }

  /**
   * Counts one accepted major action, whichever entry asked for it.
   *
   * The identity is resolved the same way here for every caller (registry aliases plus the
   * rebuilder's `_original*` fields), so a rebuilt display id and its catalogue id share one row.
   * `eventId` is the action's identity and the database dedupes on it: a retry or a duplicate
   * notification reuses it and is counted once, while a genuinely new user action carries a new id.
   *
   * A statistics failure never fails the user's already-accepted action: the engine swallows it and
   * the caller's operation stands.
   *
   * @param previousApp Foreground app the caller captured before scheduling the launch this
   * execute stands for. Omitting it makes this capture it itself, which is only safe when no launch
   * is racing the read.
   */
  public async recordExecute(
    sessionId: string | null,
    item: TuffItem,
    eventId: string,
    options?: { entryPoint?: UsageEntryPoint; previousApp?: string | null }
  ): Promise<void> {
    const trace = sessionId ? this.sessionRegistry.getTrace(sessionId) : undefined
    if (!this.dbUtils) {
      if (sessionId) {
        this.queueExecuteTelemetry(sessionId, item, trace?.startedAt)
        this.sessionRegistry.forgetTrace(sessionId)
      }
      return
    }

    const { sourceId, itemId } = resolveUsageIdentity(item)

    try {
      await this.searchUsageService.recordExecute(sessionId, item, itemId, {
        eventId,
        entryPoint: options?.entryPoint,
        previousApp: options?.previousApp
      })

      const queryText = trace?.query.text
      if (queryText && this.queryCompletionService) {
        await this.queryCompletionService.recordCompletion(queryText, item)
      }

      if (this.unifiedRustKernel.isActive()) {
        const providerBit = resolveUnifiedProviderBit(sourceId)
        if (providerBit !== null) {
          void this.unifiedRustKernel
            .updateItemSignals(providerBit, [
              {
                id: itemId,
                recencyMs: Date.now(),
                usageScore: (item.meta?.usageStats?.executeCount ?? 0) + 1,
                completionCount: (item.meta?.completion?.count ?? 0) + (queryText ? 1 : 0)
              }
            ])
            .catch(() => undefined)
        }
      }

      if (searchLogger.isEnabled()) {
        searchLogger.logSearchPhase(
          'Usage Recording',
          `Recorded execute for item ${itemId} (source: ${sourceId}) in session ${sessionId ?? 'none'}`
        )
      }
    } catch (error) {
      searchEngineLog.error(`Failed to record execute usage for item ${itemId}`, { error })
    }

    if (sessionId) {
      this.queueExecuteTelemetry(sessionId, item, trace?.startedAt)
      this.sessionRegistry.forgetTrace(sessionId)
    }
  }

  private queueExecuteTelemetry(sessionId: string, item: TuffItem, startedAt?: number): void {
    this.telemetryService.queueExecuteTelemetry(sessionId, item, startedAt)
  }

  maintain(): void {
    this.providerHealthService.prune()
    if (isIndexMaintenanceIdle()) {
      void searchIndexWriter.runIdleMaintenance?.('periodic-maintain')?.catch((error) => {
        searchEngineLog.debug('Idle search-index WAL/FTS5 maintenance skipped or failed', { error })
      })
    }
  }

  private startMaintenance(): void {
    if (this.pollingService.isRegistered(this.maintenanceTaskId)) {
      this.pollingService.unregister(this.maintenanceTaskId)
    }

    const initialDelayMs = 60_000 + Math.floor(Math.random() * SEARCH_MAINTENANCE_JITTER_MS)
    this.pollingService.register(
      this.maintenanceTaskId,
      () => {
        try {
          this.maintain()
        } catch (error) {
          searchEngineLog.error('SearchEngine maintenance failed', { error })
        }
      },
      { interval: SEARCH_MAINTENANCE_INTERVAL_MS, unit: 'milliseconds', initialDelayMs }
    )
    this.pollingService.start()
  }

  private stopMaintenance(): void {
    if (this.pollingService.isRegistered(this.maintenanceTaskId)) {
      this.pollingService.unregister(this.maintenanceTaskId)
    }
  }

  private shouldSkipProvider(providerId: string): boolean {
    return this.providerHealthService.shouldSkip(providerId)
  }

  private updateProviderHealth(sourceStats: SearchTraceSourceStat[]): void {
    this.providerHealthService.update(sourceStats)
  }

  init(ctx: ModuleInitContext<TalexEvents>): void {
    const instance = SearchEngineCore.getInstance()
    if (instance.destroying) throw new Error('SEARCH_CORE_DESTROYED')

    instance.touchApp = ctx.app as TouchApp
    instance.registerDefaults()

    const db = databaseModule.getDb()
    const auxDb = databaseModule.getAuxDb()
    // When the search split is enabled, the reader-mode index service reads the
    // FTS / keyword tables from search-index.db (the worker's file); falls back
    // to the primary db when the split is off. See issue #295.
    const searchDb = databaseModule.getSearchDb()
    instance.dbUtils = createDbUtils(db, auxDb, {
      enabled: databaseModule.isSearchSplitEnabled(),
      searchDb,
      writer: searchIndexWriter
    })
    instance.indexCommitUnsubscribe?.()
    instance.indexCommitUnsubscribe = searchIndexCommitHub.subscribe((payload, options) => {
      instance.indexCommitDispatcher.handleCommit(payload, options)
    })
    instance.searchIndexReadWorker = new SearchIndexReadWorkerClient(
      databaseModule.getSearchDatabaseFilePath(),
      { lane: 'deferred', poolSize: 2 }
    )
    void instance.unifiedRustKernel.dispose().catch(() => undefined)
    instance.unifiedRustKernel = new UnifiedRustSearchKernel()
    instance.appCatalogUnifiedSinkUnsubscribe?.()
    instance.appCatalogUnifiedSinkUnsubscribe = registerAppSearchCatalogUnifiedSink({
      onAppCatalogReplaced: (providerId, entriesByCatalogId) => {
        const records: AppCatalogUnifiedSyncRecord[] = []
        for (const [catalogId, entry] of entriesByCatalogId) {
          records.push({
            catalogId,
            providerId,
            title: entry.title,
            nativeKeywords: entry.nativeKeywords,
            path: entry.row.path,
            subtitle: entry.row.extensions.bundleId ?? undefined
          })
        }
        void instance.unifiedRustKernel.syncAppCatalogEntries(records).catch((error) => {
          searchEngineLog.debug('UnifiedRustSearchKernel app catalog sync failed', { error })
        })
      },
      onAppCatalogDisposed: () => {
        void instance.unifiedRustKernel
          .clearProvider(UNIFIED_PROVIDER_BITS.APP)
          .catch(() => undefined)
      }
    })
    void instance.unifiedRustKernel
      .syncDivisionBoxCommands(buildDefaultDivisionBoxCommandRecords())
      .catch(() => undefined)
    void instance.unifiedRustKernel.initialize().catch(() => undefined)
    const splitSearch = databaseModule.isSearchSplitEnabled()
    instance.searchIndexService = new SearchIndexService(searchDb, {
      logger: searchLogger,
      initializationMode: splitSearch ? 'reader' : 'writer',
      readiness: splitSearch ? searchIndexWriter : undefined,
      readExecutor: instance.searchIndexReadWorker,
      canRunMaintenance: isIndexMaintenanceIdle
    })
    instance.searchIndexService.preloadPinyin()
    // The fast lane skips preloadPinyin: pinyin is only used by the write path's prepareDocument,
    // and the legacy writer plus the commit visibility barrier stay on the deferred instance.
    instance.searchIndexFastReadWorker = new SearchIndexReadWorkerClient(
      databaseModule.getSearchDatabaseFilePath(),
      { lane: 'fast', timeoutMs: FAST_READ_LANE_TIMEOUT_MS }
    )
    instance.searchIndexFastService = new SearchIndexService(searchDb, {
      logger: searchLogger,
      initializationMode: 'reader',
      readiness: splitSearch
        ? searchIndexWriter
        : {
            waitUntilReady: async () => await instance.searchIndexService!.warmup()
          },
      readExecutor: instance.searchIndexFastReadWorker
    })
    instance.indexWriterRouter = new SourceScopedIndexWriterRouter({
      runtime: searchIndexWriter,
      legacy: new LegacySearchIndexWriter(instance.searchIndexService),
      defaultMode: splitSearch ? 'runtime' : 'legacy',
      visibilityBarrier: {
        waitUntilReadable: async () => await instance.searchIndexService!.waitUntilReadable()
      }
    })
    indexingRuntime.setSourceWriterRouter(instance.indexWriterRouter)
    indexingRuntime.setStore(
      new SearchIndexStoreAdapter(instance.indexWriterRouter, {
        onBatchApplied: async (_summary, batch) => {
          if (batch?.sourceId === FILE_INDEXED_SOURCE_ID) {
            await fileProvider.handleIndexedSourceRuntimeRecordsApplied(
              batch.records,
              batch.mutationLeaseId
            )
          }
        },
        onDeltaApplied: async (_summary, delta) => {
          if (delta.sourceId === FILE_INDEXED_SOURCE_ID && delta.record) {
            await fileProvider.handleIndexedSourceRuntimeRecordsApplied(
              [delta.record],
              delta.mutationLeaseId
            )
          }
        }
      })
    )
    fileProvider.setFilePersistencePort(searchIndexWriter.getFilePersistencePort())
    indexingRuntime.setTaskStateStore(new SqliteIndexingTaskStateStore(db))
    instance.queryCompletionService = new QueryCompletionService(instance.dbUtils)
    instance.searchUsageService.initialize(db)
    searchEngineLog.debug('Initializing RecommendationEngine')
    instance.foregroundActivity = instance.startForegroundActivityTracking(instance.dbUtils)
    // Second handle: app-catalog reads (primary db) for rebuilding app
    // recommendation items — the app catalog does not move into the search
    // file under the split. Split off → both handles read the primary.
    instance.recommendationEngine = new RecommendationEngine(
      instance.dbUtils,
      createDbUtils(db, auxDb),
      instance.foregroundActivity
    )
    instance.timeStatsAggregator = new TimeStatsAggregator(instance.dbUtils)
    instance.indexingRuntime = indexingRuntime
    registerCoreIndexedSources(instance.indexingRuntime)
    appProvider.setIndexedSourceRuntimeDelegate({
      scan: async (reason) => await indexingRuntime.scanSource(APP_INDEXED_SOURCE_ID, reason),
      reconcile: async (reason) =>
        await indexingRuntime.reconcileSource(APP_INDEXED_SOURCE_ID, { reason }),
      applyDelta: async (delta) => await indexingRuntime.applySourceDelta(delta),
      reset: async (request) =>
        await indexingRuntime.resetSourceRuntimeState(APP_INDEXED_SOURCE_ID, request),
      invalidateRecommendations: () => instance.invalidateAppRecommendationPresentation()
    })
    fileProvider.setIndexedSourceRuntimeMutationDelegate({
      withMutationLease: async (operation, options) =>
        await indexingRuntime.withSourceMutationLease(FILE_INDEXED_SOURCE_ID, operation, options),
      publishFileDeletionCommit: async (commit) => {
        if (commit.sourceId !== FILE_INDEXED_SOURCE_ID)
          throw new Error('FILE_DELETE_COMMIT_SOURCE_MISMATCH')
        if (commit.deletedRecords.length === 0) return
        await indexingRuntime.withSourceMutationLease(
          commit.sourceId,
          async (leaseId) => {
            const itemIds = commit.deletedRecords.flatMap((record) => [
              record.itemId,
              ...('legacyItemIds' in record ? (record.legacyItemIds ?? []) : [])
            ])
            await instance.indexWriterRouter!.publishExternalCommit(
              commit.sourceId,
              'remove',
              Math.max(commit.deletedRecords.length, commit.removedIndexedItems),
              itemIds
            )
            indexingRuntime.recordSourceCommittedRecords(
              commit.sourceId,
              leaseId,
              commit.deletedRecords.length
            )
          },
          { mutationLeaseId: commit.mutationLeaseId }
        )
      },
      applyBatch: async (batch) => await indexingRuntime.applySourceBatch(batch),
      applyBatchWithPersistence: async (batch, records) => {
        const result = await indexingRuntime.applySourceBatchWithPersistence(batch, records)
        if (!result) throw new Error(`INDEX_RUNTIME_FUSED_BATCH_EMPTY:${batch.sourceId}`)
        return result
      },
      cleanupSource: async (sourceId, mutationLeaseId) =>
        await indexingRuntime.cleanupSource(sourceId, mutationLeaseId),
      countSource: async (sourceId, mutationLeaseId) =>
        await indexingRuntime.countSource(sourceId, mutationLeaseId),
      drainSource: async (sourceId, timeoutMs) =>
        await indexingRuntime.drainSourceMutations(sourceId, timeoutMs),
      publishContentCleared: async (affectedItems) => {
        await instance.indexWriterRouter!.publishExternalCommit(
          FILE_INDEXED_SOURCE_ID,
          'clear',
          affectedItems
        )
      },
      scanSource: async (reason) =>
        await indexingRuntime.scanSource(FILE_INDEXED_SOURCE_ID, reason),
      withHotSubtreeLane: (run) => instance.indexedSourceEventRouter.withHotSubtreeLane(run)
    })
    fileProvider.setIndexedSourceRuntimeResetDelegate(
      async (request) =>
        await instance.indexingRuntime!.resetSourceRuntimeState(FILE_INDEXED_SOURCE_ID, request)
    )
    instance.indexedSourceEventRouter.subscribe()
    instance.indexMaintenanceRunner.start()

    // 初始化并启动使用统计汇总服务
    instance.usageSummaryService = new UsageSummaryService(instance.dbUtils, {
      retentionDays: 30,
      autoCleanup: false,
      summaryInterval: 24 * 60 * 60 * 1000 // 24 小时
    })

    touchEventBus.on(TalexEvents.ALL_MODULES_LOADED, async () => {
      await instance.providerRegistry.loadWhenOnboardingAllows('all-modules-loaded')
    })

    // Register IPC handlers
    // NOTE: CoreBoxEvents.search.query is registered in core-box/ipc.ts via coreBoxManager.search()
    // Do NOT register it here to avoid duplicate handlers causing race conditions
    const transport = this.getTransport()

    transport.on(CoreBoxEvents.search.indexingDiagnostics, async () => {
      return await instance.indexingRuntime!.getDiagnostics()
    })

    // The counters had no reader at all: `getSearchCacheTelemetry` was referenced only by its own
    // declaration, so the measurement #346 asks for could not be taken from a real session.
    transport.on(CoreBoxEvents.search.cacheTelemetry, async () => {
      return instance.getSearchCacheTelemetry()
    })

    transport.on(CoreBoxEvents.item.execute, (payload) => {
      const {
        item: rawItem,
        searchResult,
        actionId
      } = payload as {
        item: TuffItem
        searchResult?: TuffSearchResult
        actionId?: string
        eventId?: string
      }
      // Lazily hydrate boilerplate file actions stripped by the wire DTO projector before dispatch.
      const item = hydrateWireTuffItemForExecute(rawItem)
      return instance.withExecuteSourceApp(searchResult?.sessionId, async () => {
        const provider = instance.providerRegistry.get(item.source.id)

        // One user action, one id: the entry minted it (renderer) or this default does. It is
        // reused verbatim for any retry/duplicate of the same action, and the database dedupes on it,
        // so a second notification cannot add a second count.
        const eventId =
          typeof payload.eventId === 'string' && payload.eventId ? payload.eventId : randomUUID()

        // A source with no search provider (plugin recommendation candidates) still declares whether
        // it can execute its own item. It is dispatched to instead of being dropped, and it reports
        // acceptance; the count is recorded on the same path and under the same eventId as any other
        // execute. The source never writes statistics itself.
        if (!provider || !provider.onExecute) {
          const sourceEntry = recommendationSourceRegistry.resolve(item.source.id)
          if (!sourceEntry?.execute) {
            return instance.getActivationState()
          }

          let outcome: IExecuteOutcome
          try {
            outcome = await sourceEntry.execute({ item, searchResult, actionId, eventId })
          } catch (error) {
            searchEngineLog.warn('Recommendation source execute failed', {
              error,
              meta: { sourceId: item.source.id, itemId: item.id }
            })
            return instance.getActivationState()
          }

          if (outcome.accepted) {
            await instance.recordExecute(searchResult?.sessionId ?? null, item, eventId, {
              entryPoint: 'recommendation'
            })
          }

          if (outcome.activation) {
            await instance.activateProviders([outcome.activation])
            if (!hasConcreteActivationFeature(outcome.activation)) {
              const query: TuffQuery = { text: '' }
              await instance.search(query)
            }
          }

          return instance.getActivationState()
        }

        const activationResult = await provider.onExecute({ item, searchResult, actionId, eventId })

        if (activationResult) {
          let activation: IProviderActivate
          if (typeof activationResult === 'object') {
            activation = activationResult
          } else {
            activation = {
              id: provider.id,
              name: provider.name,
              icon: provider.icon,
              meta: item.meta?.extension || {}
            }
          }
          await instance.activateProviders([activation])

          if (!hasConcreteActivationFeature(activation)) {
            const query: TuffQuery = { text: '' }
            await instance.search(query)
          }
        }

        return instance.getActivationState()
      })
    })

    const handleGetRecommendations = async (data?: { limit?: number; forceRefresh?: boolean }) => {
      if (!instance.recommendationEngine) {
        return { items: [], duration: 0, fromCache: false }
      }

      try {
        const options = {
          limit: data?.limit || 10,
          forceRefresh: data?.forceRefresh || false
        }
        // Same barrier as the empty-query path: settle accepted-but-uncommitted executes so this
        // read cannot serve a pre-execute snapshot.
        await instance.searchUsageService.flush()
        const result = await instance.recommendationEngine.recommend(options)

        return {
          items: projectWireTuffItems(result.items, 'core-box'),
          duration: result.duration,
          fromCache: result.fromCache,
          containerLayout: result.containerLayout
        }
      } catch (error) {
        searchEngineLog.error('Failed to get recommendations', { error })
        return { items: [], duration: 0, fromCache: false, error: String(error) }
      }
    }

    transport.on(CoreBoxEvents.recommendation.get, handleGetRecommendations)

    const handleAggregateTimeStats = async () => {
      if (!instance.timeStatsAggregator) {
        return { success: false, error: 'TimeStatsAggregator not initialized' }
      }

      try {
        // Explicit, user-triggered repair: forced past the flag that keeps the
        // destructive rebuild off the scheduled path.
        await instance.timeStatsAggregator.aggregateTimeStats({ force: true })
        return { success: true }
      } catch (error) {
        searchEngineLog.error('Failed to aggregate time stats', { error })
        return { success: false, error: String(error) }
      }
    }

    transport.on(CoreBoxEvents.recommendation.aggregateTimeStats, handleAggregateTimeStats)

    // Visibility is the renderer telling us what became visible in a native-window session; a
    // malformed report (missing session or items) is dropped rather than thrown, so one buggy
    // renderer cannot take the transport handler down.
    transport.on(CoreBoxEvents.recommendation.reportExposure, async (data) => {
      const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : ''
      const items = Array.isArray(data?.items) ? data.items : []
      if (!sessionId || items.length === 0) return

      const visible = items.map((entry) => ({
        sourceId: entry.sourceId,
        itemId: entry.itemId,
        sourceType: entry.sourceType
      }))
      // Display counts cover every really-visible item, pinned included; those are still items the
      // user saw. Hit-rate is recommendation quality and excludes fixed entries.
      void instance.searchUsageService.recordVisibleResults(visible, sessionId).catch((error) => {
        searchEngineLog.warn('Failed to record visible results', { error })
      })
      if (data?.kind === 'recommendation') {
        recommendationExposureService.recordExposure({
          sessionId,
          itemKeys: items
            .filter((entry) => !entry.pinned)
            .map((entry) => `${entry.sourceId}:${entry.itemId}`),
          surface: data?.surface
        })
      }
    })

    // A committed execute pushes the new row metadata to the visible list. Registered here so the
    // engine owns both the subscription and its teardown; the listener only forwards.
    instance.usageChangedUnsubscribe?.()
    instance.usageChangedUnsubscribe = instance.searchUsageService.onExecuteAccepted((event) => {
      if (!event.usageStats) {
        // Pre-commit notification: the earliest moment the next recommendation cannot be served a
        // pre-execution ranking. Dropping the generation here (not only after the commit) means a
        // compute that started before this action is discarded before it publishes, so the first
        // empty-query read after an execute reflects the accepted write rather than the prior grid.
        instance.recommendationEngine?.invalidateCache()
        return
      }
      try {
        const payload = {
          sourceId: event.sourceId,
          itemId: event.itemId,
          usageStats: event.usageStats
        }
        const transport = instance.getTransport()
        transport.broadcast(CoreBoxEvents.item.usageChanged, payload)
        const coreBoxWindow = getCoreBoxWindow()?.window
        if (coreBoxWindow && !coreBoxWindow.isDestroyed()) {
          transport.broadcastToWindow(coreBoxWindow.id, CoreBoxEvents.item.usageChanged, payload)
        }
      } catch (error) {
        searchEngineLog.warn('Failed to broadcast usage change', {
          error,
          meta: { eventId: event.eventId }
        })
      }
    })

    transport.on(CoreBoxEvents.item.togglePin, async (data) => {
      if (!instance.dbUtils) {
        return { success: false, error: 'Database not initialized' }
      }

      try {
        const { sourceId, itemId, sourceType } = data
        const isPinned = await instance.dbUtils.togglePin(sourceId, itemId, sourceType)
        instance.invalidatePinnedCache()
        if (instance.unifiedRustKernel.isActive()) {
          const providerBit = resolveUnifiedProviderBit(sourceId)
          if (providerBit !== null) {
            void instance.unifiedRustKernel
              .updateItemSignals(providerBit, [{ id: itemId, pinned: isPinned }])
              .catch(() => undefined)
          }
        }
        instance.cacheTelemetry.recordInvalidation('pin-toggle', instance.searchCache.size)
        instance.searchCache.clear()
        instance.recommendationEngine?.invalidateCache()
        return { success: true, isPinned }
      } catch (error) {
        searchEngineLog.error('Failed to toggle pin', { error })
        return { success: false, error: String(error) }
      }
    })

    const handleIsPinned = async (data?: { sourceId?: string; itemId?: string }) => {
      if (!instance.dbUtils) {
        return { success: false, isPinned: false }
      }

      try {
        const sourceId = data?.sourceId
        const itemId = data?.itemId
        if (!sourceId || !itemId) {
          return { success: false, isPinned: false }
        }
        const isPinned = await instance.dbUtils.isPinned(sourceId, itemId)
        return { success: true, isPinned }
      } catch (error) {
        searchEngineLog.error('Failed to check pin status', { error })
        return { success: false, isPinned: false }
      }
    }

    transport.on(CoreBoxEvents.recommendation.isPinned, handleIsPinned)
  }

  async destroy(): Promise<void> {
    this.destroying = true
    this.indexCommitDispatcher.disposeThrottle()
    this.indexMaintenanceRunner.stop()
    const drainFailures: Error[] = []
    try {
      const runtime = this.indexingRuntime
      runtime?.beginShutdown()
      if (searchLogger.isEnabled()) {
        searchLogger.logSearchPhase(
          'Destroy',
          'Destroying SearchEngineCore and aborting live search sessions'
        )
      }
      const recordDrainFailure = (message: string, error: unknown): void => {
        searchEngineLog.error(message, { error })
        drainFailures.push(error instanceof Error ? error : new Error(String(error)))
      }
      // Rejection handlers attach the moment a drain starts, not when its turn comes up in the
      // sequence: these drains run concurrently and a later one can reject while an earlier await
      // is still pending, which would surface as an unhandled rejection first.
      const trackDrain = (
        drain: Promise<void> | null | undefined,
        message: string
      ): Promise<void> =>
        drain
          ? drain.then(
              () => undefined,
              (error) => {
                recordDrainFailure(message, error)
              }
            )
          : Promise.resolve()
      // The worker may be blocked inside a synchronous SQLite call. Begin its bounded graceful
      // close before waiting for scans: terminating that writer is what rejects the in-flight
      // persistence promise and lets the scan release its source-mutation lease.
      const writerShutdownDrain = trackDrain(
        searchIndexWriter.beginShutdown(),
        'Failed to stop search index writer during destroy'
      )
      // Cancellation and producer shutdown all start here, synchronously, before this method
      // awaits anything. A coalesced watcher delta already being routed holds the per-source
      // mutation gate that an in-flight scan owns, so awaiting the router drain (or search session
      // destruction) first would wait on a gate only the aborts below can release — a cycle that
      // otherwise stands until the outer quit timer fires.
      const appProducerDrain = trackDrain(
        appProvider.prepareForSearchIndexShutdown(),
        'Failed to stop AppProvider producers before writer shutdown'
      )
      const initialAppScanDrain = trackDrain(
        this.initialAppScanPromise,
        'Failed to drain initial AppProvider scan retry'
      )
      this.initialAppScanController?.abort(new Error('SEARCH_CORE_DESTROYED'))
      const appRuntimeDrain = trackDrain(
        runtime?.abortAndDrainSourceScans(APP_INDEXED_SOURCE_ID),
        'Failed to drain active Runtime AppProvider scans'
      )
      const fileRuntimeDrain = trackDrain(
        runtime?.abortAndDrainSourceScans(FILE_INDEXED_SOURCE_ID),
        'Failed to drain active Runtime FileProvider scans'
      )
      const fileDrain = trackDrain(
        fileProvider.prepareForSearchIndexShutdown(),
        'Failed to drain FileProvider before writer shutdown'
      )
      const admittedTaskDrainPromise = runtime?.drainAdmittedTasks() ?? Promise.resolve()
      const admittedTaskDrain = trackDrain(
        admittedTaskDrainPromise,
        'Failed to drain admitted Runtime indexing tasks'
      )
      const drainTaskStateWrites = async (): Promise<void> => {
        await runtime?.drainTaskStateWrites()
      }
      const taskStateDrain = trackDrain(
        admittedTaskDrainPromise.then(drainTaskStateWrites, drainTaskStateWrites),
        'Failed to drain deferred indexed source task state writes'
      )
      this.usageSummaryService?.stop()
      this.stopMaintenance()
      // Both of these wait on work the aborts above are already cancelling: search sessions settle
      // against Runtime tasks, and the router drain routes coalesced watcher deltas through the
      // same per-source mutation gate.
      const sessionDrain = trackDrain(
        this.sessionRegistry.destroy(),
        'Failed to destroy active search sessions'
      )
      const eventRouterDrain = trackDrain(
        this.indexedSourceEventRouter.unsubscribe(),
        'Failed to drain coalesced indexed-source watcher events'
      )
      await Promise.all([
        writerShutdownDrain,
        appProducerDrain,
        appRuntimeDrain,
        initialAppScanDrain,
        taskStateDrain,
        fileRuntimeDrain,
        admittedTaskDrain,
        fileDrain,
        sessionDrain,
        eventRouterDrain
      ])
      const appMutationDrain = trackDrain(
        runtime?.drainSourceMutations(APP_INDEXED_SOURCE_ID),
        'Failed to drain AppProvider Runtime mutations before writer shutdown'
      )
      const fileMutationDrain = trackDrain(
        runtime?.drainSourceMutations(FILE_INDEXED_SOURCE_ID),
        'Failed to drain FileProvider Runtime mutations before writer shutdown'
      )
      await Promise.all([appMutationDrain, fileMutationDrain])
      if (drainFailures.length > 0) {
        throw new AggregateError(drainFailures, 'SEARCH_CORE_INDEX_DRAIN_FAILED')
      }
      await this.providerRegistry.destroy()
      appProvider.setIndexedSourceRuntimeDelegate(null)
      fileProvider.setIndexedSourceRuntimeResetDelegate(null)
      fileProvider.setIndexedSourceRuntimeMutationDelegate(null)
      fileProvider.setFilePersistencePort(null)
      await this.indexingRuntime?.clear()
      this.indexingRuntime = null
      this.indexWriterRouter = null
    } finally {
      this.indexCommitUnsubscribe?.()
      this.indexCommitUnsubscribe = null
      this.usageChangedUnsubscribe?.()
      this.usageChangedUnsubscribe = null
      this.appCatalogUnifiedSinkUnsubscribe?.()
      this.appCatalogUnifiedSinkUnsubscribe = null
      await this.unifiedRustKernel.dispose().catch((error) => {
        searchEngineLog.debug('Failed to dispose UnifiedRustSearchKernel on destroy', { error })
      })
      this.indexCommitDispatcher.disposeStreams()

      foregroundAppSnapshotStore.setInstantSource(null)
      await this.foregroundActivity?.stop().catch((error) => {
        searchEngineLog.error('Failed to flush foreground app activity on destroy', { error })
      })
      this.foregroundActivity = null
      await this.searchUsageService.flush().catch((error) => {
        searchEngineLog.error('Failed to flush usage stats queue on destroy', { error })
      })
      await this.searchIndexReadWorker?.close()
      this.searchIndexReadWorker = null
      await this.searchIndexFastReadWorker?.close()
      this.searchIndexFastReadWorker = null
    }
  }
}

const searchEngineCore = SearchEngineCore.getInstance()

// Providers under `addon/` report accepted major actions through this leaf seam instead of
// importing search-core, which would close the module-scope cycle documented in
// `execute-recorder.ts` (#712/#523). Registered synchronously at module evaluation so the writer
// exists before any provider can publish.
setExecuteRecorder((record) =>
  searchEngineCore.recordExecute(record.sessionId ?? null, record.item, record.eventId, {
    entryPoint: record.entryPoint,
    previousApp: record.previousApp
  })
)

export default searchEngineCore
