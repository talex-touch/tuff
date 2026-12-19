import fs from 'node:fs/promises'
import path from 'node:path'
import type { TuffQuery, TuffSearchResult } from '@talex-touch/utils'
import type {
  FileIndexBatteryStatus,
  FileIndexRebuildResult,
  FileIndexStats
} from '@talex-touch/utils/transport/events/types'
import {
  IndexedSourceScanReasons,
  type IndexedSourceReconcileRequest,
  type IndexedSourceReconcileResult,
  type IndexedSourceScanRequest
} from '@talex-touch/utils/search'
import type { FileIndexedSourceScanResult } from '../../file-provider-index-contracts'
import { normalizeFsPath } from '@talex-touch/utils/common/file-scan-utils'
import { inArray } from 'drizzle-orm'
import { files as filesSchema } from '../../../../../../db/schema'
import type { DbUtils } from '../../../../../../db/utils'
import { chunkArray } from '../../constants'
import type { EmbeddingService } from '../../embedding-service'
import type { IndexWorkerFileResult } from '../../workers/file-index-worker-client'
import {
  createIndexedFileAssetLookup,
  registerFileAssetBridge,
  type IndexedFileRow
} from '../../file-asset-bridge'
import { registerNativeFileArenaCoverage } from '../../native-file-arena-coverage'
import {
  logFileProviderDebug,
  logFileProviderInfo,
  logFileProviderWarn
} from '../../file-provider-log'
import { registerFileRecommendationBridge } from '../../file-recommendation-bridge'
import { mapFileToTuffItem } from '../../utils'
import { FileRecommendationBridgeImpl } from '../file-provider-recommendation-bridge-impl'
import { resolveExtensionsForTypeFilters } from '../file-provider-search-service'
import {
  searchIndexCommitHub,
  type SearchIndexCommitHub
} from '../../../../search-engine/search-index-commit-hub'
import {
  FileProviderNativeIndexService,
  type FileProviderNativeIndexServiceDeps,
  type NativeIndexMutation
} from './file-provider-native-index-service'

export interface FileProviderNativeBridgeOptions {
  providerId: string
  providerName: string
  getWatchPaths: () => string[]
  getStorageDir: () => string | null
  getDbUtils?: () => DbUtils | null
  getEmbeddingService?: () => EmbeddingService | null | undefined
  ensureThumbnail?: (file: IndexedFileRow, extensions: Record<string, string>) => Promise<void>
  getCachedPathThumbnail?: (file: IndexedFileRow) => Record<string, string> | null
  ensurePathThumbnail?: (file: IndexedFileRow) => Promise<Record<string, string> | null>
  isContentIndexingEnabled: () => boolean
  isShuttingDown: () => boolean
  isPathAdmitted: (filePath: string) => boolean
  normalizePath: (rawPath: string) => string
  extractFilters: FileProviderNativeIndexServiceDeps['extractFilters']
  onNativeWatcherFallback?: () => void
  commitHub?: Pick<SearchIndexCommitHub, 'markCommitted'>
  logInfo?: FileProviderNativeIndexServiceDeps['logInfo']
  logDebug?: FileProviderNativeIndexServiceDeps['logDebug']
  logWarn?: FileProviderNativeIndexServiceDeps['logWarn']
}

/**
 * Thin lifecycle/search/preview/registry bridge keeping `file-provider.ts` lean and decoupled
 * from native file-index, asset-bridge, and recommendation-bridge wiring details.
 */
export class FileProviderNativeBridge {
  private readonly service: FileProviderNativeIndexService
  private disposeAssetBridge: (() => void) | null = null
  private disposeRecommendationBridge: (() => void) | null = null
  private disposeCoverageBridge: (() => void) | null = null

  constructor(private readonly options: FileProviderNativeBridgeOptions) {
    const logInfo = options.logInfo ?? logFileProviderInfo
    const logDebug = options.logDebug ?? logFileProviderDebug
    const logWarn = options.logWarn ?? logFileProviderWarn
    this.service = new FileProviderNativeIndexService({
      providerId: options.providerId,
      providerName: options.providerName,
      getWatchPaths: options.getWatchPaths,
      getStorageDir: options.getStorageDir,
      isContentIndexingEnabled: options.isContentIndexingEnabled,
      isPathAdmitted: options.isPathAdmitted,
      normalizePath: options.normalizePath,
      buildItem: (file, extensions) => {
        const effectiveExtensions =
          Object.keys(extensions).length > 0
            ? extensions
            : (options.getCachedPathThumbnail?.(file) ?? extensions)
        return mapFileToTuffItem(
          file,
          effectiveExtensions,
          options.providerId,
          options.providerName
        )
      },
      extractFilters: options.extractFilters,
      resolveExtensionsForTypeFilters,
      onIndexMutated: (mutation) => this.handleIndexMutated(mutation),
      onWatcherStartFailed: () => options.onNativeWatcherFallback?.(),
      logInfo,
      logDebug,
      logWarn
    })

    if (options.getDbUtils && options.ensureThumbnail) {
      const lookupIndexedFiles = createIndexedFileAssetLookup({
        getDbUtils: options.getDbUtils,
        logWarn: (message, error, meta) => logWarn(message, error, meta)
      })
      this.disposeAssetBridge = registerFileAssetBridge({
        lookupIndexedFiles,
        ensureThumbnail: options.ensureThumbnail,
        ...(options.getCachedPathThumbnail
          ? { getCachedPathThumbnail: options.getCachedPathThumbnail }
          : {}),
        ...(options.ensurePathThumbnail ? { ensurePathThumbnail: options.ensurePathThumbnail } : {})
      })
    }

    if (options.getDbUtils) {
      this.disposeRecommendationBridge = registerFileRecommendationBridge(
        new FileRecommendationBridgeImpl({
          getNativeIndexService: () => this.service,
          getEmbeddingService: () => options.getEmbeddingService?.() ?? null,
          getDbUtils: options.getDbUtils,
          isPathAdmitted: options.isPathAdmitted,
          normalizePath: options.normalizePath,
          logWarn
        })
      )
    }
    this.ensureCoverageBridgeRegistered()
  }

  private ensureCoverageBridgeRegistered(): void {
    if (this.disposeCoverageBridge) return
    this.disposeCoverageBridge = registerNativeFileArenaCoverage({
      isActive: () => this.isActive(),
      getActiveRoots: () => this.service.getActiveRoots(),
      getUncoveredSubtreeRoots: () => this.service.getUncoveredSpotlightSubtrees()
    })
  }

  public isSupported(): boolean {
    return this.service.isSupported()
  }

  public isActive(): boolean {
    return this.service.isReady()
  }

  /**
   * True whenever the Rust native arena owns non-content file indexing AND live native incremental
   * watching (macOS FSEvents) with content indexing disabled, so SQLite full scans, boot passes,
   * and JS `FileSystemWatcher` streams stay off. When content indexing is enabled (or on platforms
   * without native FSEvents), `NativeFileArena` stays active for fast filename/pinyin/fuzzy search
   * while SQLite/JS watcher pipelines handle content enrichment and live deltas.
   */
  public ownsNonContentIndex(): boolean {
    return !this.options.isContentIndexingEnabled() && this.service.canOwnNonContentIndex()
  }

  public isRebuilding(): boolean {
    return this.service.isRebuilding()
  }

  public startIfSupported(): Promise<boolean> {
    if (!this.options.isShuttingDown() && this.service.isSupported()) {
      this.ensureCoverageBridgeRegistered()
      return this.service.start()
    }
    return Promise.resolve(false)
  }

  public rebuildIfSupported(): Promise<boolean> {
    if (!this.options.isShuttingDown() && this.service.isSupported()) {
      this.ensureCoverageBridgeRegistered()
      return this.service.rebuild()
    }
    return Promise.resolve(false)
  }

  public syncWatchRootsIfSupported(): Promise<boolean> {
    if (!this.options.isShuttingDown() && this.service.isSupported()) {
      this.ensureCoverageBridgeRegistered()
      return this.service.syncWatchRoots()
    }
    return Promise.resolve(false)
  }

  public upsertFileIfSupported(rawPath: string): Promise<boolean> {
    if (!this.options.isShuttingDown() && this.service.isSupported()) {
      return this.service.upsertFile(rawPath)
    }
    return Promise.resolve(false)
  }

  public removePathsIfSupported(
    rawPaths: readonly string[],
    removedPrefixes: readonly string[] = []
  ): Promise<boolean> {
    if (!this.options.isShuttingDown() && this.service.isSupported()) {
      return this.service.removePaths(rawPaths, removedPrefixes)
    }
    return Promise.resolve(false)
  }

  public async syncContentIndexingSetting(_contentIndexingEnabled: boolean): Promise<void> {
    // Rust NativeFileArena stays always-on for filename/pinyin/fuzzy search regardless of whether
    // SQLite content & vector indexing is toggled on or off.
    if (!this.options.isShuttingDown() && this.service.isSupported() && !this.service.isReady()) {
      this.ensureCoverageBridgeRegistered()
      void this.service.start()
    }
  }

  public async updateContentIndexing<T extends { contentIndexingEnabled: boolean }>(
    contentIndexingEnabled: boolean,
    applyPolicy: (enabled: boolean) => Promise<T>,
    hooks?: {
      onContentIndexingEnabled?: () => Promise<void> | void
      onContentIndexingDisabled?: () => Promise<void> | void
    }
  ): Promise<T> {
    const updated = await applyPolicy(contentIndexingEnabled)
    await this.syncContentIndexingSetting(updated.contentIndexingEnabled)
    if (updated.contentIndexingEnabled) {
      await hooks?.onContentIndexingEnabled?.()
    } else {
      await hooks?.onContentIndexingDisabled?.()
    }
    return updated
  }

  /**
   * Coordinates native-first startup so macOS non-content mode never registers dual FSEvents
   * watchers or launches SQLite auto-scan/bootstrap/hot-catchup passes while the arena warms up.
   * Falls back seamlessly to `runSqliteStartup()` if native startup fails at runtime.
   */
  public async runStartup(hooks: {
    needsLegacyContentCleanup: () => boolean
    runLegacyContentCleanup: () => Promise<void>
    markStartupReady: () => void
    runSqliteStartup: () => Promise<void>
  }): Promise<void> {
    if (this.ownsNonContentIndex()) {
      const started = await this.startIfSupported()
      if (this.options.isShuttingDown()) return
      if (!this.options.isContentIndexingEnabled() && started && this.ownsNonContentIndex()) {
        if (hooks.needsLegacyContentCleanup()) {
          await hooks.runLegacyContentCleanup()
          if (this.options.isShuttingDown()) return
        }
        hooks.markStartupReady()
        return
      }
    } else if (this.service.isSupported()) {
      // Content indexing enabled or non-FSEvents platform: keep NativeFileArena warm in parallel
      // so filename/pinyin/fuzzy search stays always-on while SQLite handles content/watcher sync.
      void this.startIfSupported()
    }
    await hooks.runSqliteStartup()
  }

  public async tryHandleScan(
    request: IndexedSourceScanRequest,
    hasBatchCallback: boolean
  ): Promise<FileIndexedSourceScanResult | null> {
    if (
      !this.ownsNonContentIndex() ||
      request.reason === IndexedSourceScanReasons.SchemaMigration
    ) {
      return null
    }
    if (request.reason === IndexedSourceScanReasons.ManualRebuild) {
      await this.rebuildIfSupported()
    }
    return {
      batches: hasBatchCallback
        ? []
        : [{ sourceId: this.options.providerId, records: [], done: true }]
    }
  }

  public async tryHandleReconcile(
    request: IndexedSourceReconcileRequest
  ): Promise<IndexedSourceReconcileResult | null> {
    if (!this.ownsNonContentIndex()) return null
    const startedAt = Date.now()
    const targetRoots = request.roots?.map((root) => root.path).filter(Boolean)
    const outcome = await this.service.reconcileNow(targetRoots)
    return {
      sourceId: this.options.providerId,
      added: outcome.mutated,
      changed: 0,
      deleted: 0,
      skipped: Math.max(0, outcome.scanned - outcome.mutated),
      errors: outcome.persisted ? 0 : 1,
      deltas: [],
      startedAt,
      completedAt: Date.now(),
      reason: request.reason ?? 'native-index-reconcile'
    }
  }

  public triggerManualRebuild(hooks: {
    battery: FileIndexBatteryStatus | null
    onStart: () => void
    onCompleted: () => void
    onFailed: (error: unknown) => void
  }): FileIndexRebuildResult {
    hooks.onStart()
    void this.rebuildIfSupported()
      .then((rebuilt) => {
        if (rebuilt) {
          hooks.onCompleted()
        } else {
          hooks.onFailed(new Error('Native file index rebuild did not complete'))
        }
      })
      .catch((error) => hooks.onFailed(error))
    return { success: true, battery: hooks.battery }
  }

  public stop(): Promise<void> {
    this.disposeAssetBridge?.()
    this.disposeAssetBridge = null
    this.disposeRecommendationBridge?.()
    this.disposeRecommendationBridge = null
    this.disposeCoverageBridge?.()
    this.disposeCoverageBridge = null
    return this.service.stop()
  }

  public async resolvePreviewResourcePath(rawPath: string): Promise<string | null> {
    if (!this.isActive() || typeof rawPath !== 'string') {
      return null
    }
    const candidate = normalizeFsPath(rawPath.trim())
    if (!candidate || !path.isAbsolute(candidate)) return null
    try {
      const linkStat = await fs.lstat(candidate)
      if (linkStat.isSymbolicLink() || !linkStat.isFile()) return null
      const realPath = normalizeFsPath(await fs.realpath(candidate))
      if (this.options.normalizePath(realPath) !== this.options.normalizePath(candidate)) {
        return null
      }
      return (await this.service.checkIndexedFile(realPath)) ? realPath : null
    } catch {
      return null
    }
  }

  public async resolvePreviewWithFallback(
    rawPath: string,
    resolveFromDb: (rawPath: string) => Promise<string | null>
  ): Promise<string | null> {
    const dbResolved = await resolveFromDb(rawPath)
    return dbResolved ?? (await this.resolvePreviewResourcePath(rawPath))
  }

  public enrichIndexStats(stats: FileIndexStats): FileIndexStats {
    if (stats.totalFiles === 0 && this.isActive()) {
      const nativeStats = this.service.getStats()
      if (nativeStats && nativeStats.fileCount > 0) {
        return {
          ...stats,
          totalFiles: nativeStats.fileCount,
          completedFiles: nativeStats.fileCount
        }
      }
    }
    return stats
  }

  public async computeEnrichedIndexStats(
    computeBase: () => Promise<FileIndexStats>
  ): Promise<FileIndexStats> {
    if (this.isActive() && !this.options.isContentIndexingEnabled()) {
      const nativeStats = this.service.getStats()
      if (nativeStats) {
        return {
          totalFiles: nativeStats.fileCount,
          failedFiles: 0,
          skippedFiles: 0,
          completedFiles: nativeStats.fileCount,
          embeddingCompletedFiles: 0,
          embeddingRows: 0
        }
      }
    }
    const base = await computeBase()
    if (this.isActive()) {
      const nativeStats = this.service.getStats()
      if (nativeStats && nativeStats.fileCount > base.totalFiles) {
        return {
          ...base,
          totalFiles: nativeStats.fileCount
        }
      }
    }
    return this.enrichIndexStats(base)
  }

  public async searchIfActive(
    query: TuffQuery,
    signal: AbortSignal
  ): Promise<TuffSearchResult | null> {
    if (!this.isActive()) return null
    return await this.service.search(query, signal)
  }

  public async searchOrFallback(
    query: TuffQuery,
    signal: AbortSignal,
    fallback: (query: TuffQuery, signal: AbortSignal) => Promise<TuffSearchResult>
  ): Promise<TuffSearchResult> {
    return (await this.searchIfActive(query, signal)) ?? (await fallback(query, signal))
  }

  /** Exposed for `FileRecommendationBridgeImpl` — read-only access to the underlying service. */
  public getIndexService(): FileProviderNativeIndexService {
    return this.service
  }

  private handleIndexMutated(mutation: NativeIndexMutation): void {
    if (this.options.isShuttingDown()) return
    const commitHub = this.options.commitHub ?? searchIndexCommitHub

    if (mutation.kind === 'full-scan') {
      commitHub.markCommitted([this.options.providerId])
      return
    }
    if (mutation.summary.hasFreshRecommendableFile) {
      commitHub.markCommitted([this.options.providerId], { freshRecommendableFile: true })
      return
    }
    if (mutation.summary.hasSubtreeRecommendableFile) {
      commitHub.markCommitted([this.options.providerId])
      return
    }
    commitHub.markCommitted([])
  }
}

export async function validateDeferredWorkerEntries(params: {
  dbUtils: DbUtils | null
  shuttingDown: boolean
  entries: IndexWorkerFileResult[]
  leaseId: string
  isLeaseCancelled: (leaseId: string) => boolean
  isPathEligible: (filePath: string) => boolean
  toTimestamp: (value: Date | number | null | undefined) => number | null
}): Promise<boolean> {
  const { dbUtils, shuttingDown, entries, leaseId, isLeaseCancelled, isPathEligible, toTimestamp } =
    params
  if (!dbUtils || shuttingDown) return false
  const current = new Map<number, typeof filesSchema.$inferSelect>()
  for (const batch of chunkArray(entries, 100)) {
    const rows = await dbUtils
      .getFileIndexReadDb()
      .select()
      .from(filesSchema)
      .where(
        inArray(
          filesSchema.id,
          batch.map((entry) => entry.fileId)
        )
      )
    for (const row of rows) current.set(row.id, row)
  }
  return entries.every((entry) => {
    const row = current.get(entry.fileId)
    return (
      row &&
      leaseId &&
      !isLeaseCancelled(leaseId) &&
      isPathEligible(row.path) &&
      (entry.fileVersion == null ||
        (toTimestamp(row.mtime) === entry.fileVersion && row.size === entry.fileSize))
    )
  })
}
