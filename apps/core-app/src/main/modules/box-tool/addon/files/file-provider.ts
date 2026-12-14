import type {
  IExecuteArgs,
  IProviderActivate,
  ISearchProvider,
  TuffItem,
  TuffQuery,
  TuffSearchResult
} from '@talex-touch/utils'
import type { StreamContext } from '@talex-touch/utils/transport/main'
import type {
  FileIndexAddPathResult,
  FileIndexBatteryStatus,
  FileIndexContentSettings,
  FileIndexFailedFilesResult,
  FileIndexProgress as FileIndexProgressPayload,
  FileIndexRebuildRequest,
  FileIndexRebuildResult,
  FileIndexStats
} from '@talex-touch/utils/transport/events/types'
import type {
  IndexedSourceDelta,
  IndexedSourceEvidence,
  IndexedSourceRecord,
  IndexedSourceRecordBatch,
  IndexedSourceReconcileRequest,
  IndexedSourceReconcileResult,
  IndexedSourceResetRequest,
  IndexedSourceResetResult,
  IndexedSourceScanRequest,
  IndexedSourceWatchEvent,
  IndexedWorkerScheduleResult,
  IndexedWriteDeleteExecutorResult
} from '@talex-touch/utils/search'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import type * as schema from '../../../../db/schema'
import type { DbUtils } from '../../../../db/utils'
import type { SearchIndexService } from '../../search-engine/search-index-service'
import type { ProviderContext } from '../../search-engine/types'
import { executeIndexedFile } from './services/file-provider-execution-service'
import {
  DEFAULT_FILE_INDEX_SETTINGS,
  FILE_CONTENT_INDEX_POLICY_VERSION,
  type FileIndexSettings,
  type ScannedFileInfo
} from './types'
import type { IndexWorkerFileResult } from './workers/file-index-worker-client'
import fs from 'node:fs/promises'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { TuffInputType } from '@talex-touch/utils'
import { fileFilterService } from '@talex-touch/utils/common/file-filter-service'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import {
  IndexedSourceResetReasons,
  IndexedSourceScanReasons,
  resolveIndexedWatchRootSet
} from '@talex-touch/utils/search'
import { app } from 'electron'
import { notificationModule } from '../../../notification'
import { operationalErrorService } from '../../../observability'
import { t } from '../../../../utils/i18n-helper'
import emptyOpenerSvg from '../../../../../renderer/src/assets/svg/EmptyAppPlaceholder.svg?raw'
import { isSqliteBusyError } from '../../../../db/sqlite-retry'
import { deviceIdleService } from '../../../../service/device-idle-service'
import { formatDuration } from '../../../../utils/logger'
import { chunkArray, WHITELISTED_EXTENSIONS } from './constants'
import { normalizeFsPath } from '@talex-touch/utils/common/file-scan-utils'
import { getFileTraversalExclusionReason } from './utils'
import { EmbeddingService } from './embedding-service'
import { iconService } from '../../../../service/icon-service'
import type { FilePersistencePort, UpsertFileRecord } from '../../search-engine/search-index-writer'
import { waitForIndexMaintenanceIdle } from '../../search-engine/search-activity'
import { isIndexingSourceMutationLeaseInvalidError } from '../../search-engine/indexing-source-mutation-gate'
import type { FileProviderWorkerStatusSnapshot } from './services/file-provider-worker-status-service'
import {
  getWatchDepthForPath as resolveWatchDepthForPath,
  normalizeWatchPath
} from './services/file-provider-path-service'
import { FILE_WATCH_SUBTREE_RECONCILE_REASON } from './services/file-watch-subtree-service'
import { registerFileOpenersChannel } from './services/file-provider-openers-channel'
import type {
  FileProviderIncrementalAction,
  FileProviderIncrementalEntry
} from './services/file-provider-incremental-queue-service'
import type { FileProviderIncrementalChangeEntry } from './services/file-provider-incremental-write-service'
import {
  computeFileIndexStats,
  queryFailedFileSummaries
} from './services/file-provider-index-stats'
import {
  buildFileProviderRuntimeEvidence,
  buildIndexWorkerWorkload,
  recordRuntimeWriteFailureSnapshot,
  recordRuntimeWriteSnapshot,
  type FileProviderIndexBacklogSnapshot
} from './services/file-provider-runtime-evidence'
import type { FileProviderIntegritySnapshot } from './services/file-provider-integrity-service'
import { classifyRunFailure, isIndexFullFailure } from './services/file-provider-run-failure'
import {
  fileProviderLog,
  logFileProviderDebug,
  logFileProviderError,
  logFileProviderInfo,
  logFileProviderWarn
} from './file-provider-log'
import { getStartupDegradeWindowRemainingMs } from '../../../../db/runtime-flags'
import type { FileProviderIndexingProgressResult } from './services/file-provider-indexing-progress-service'
import type { FileProviderIndexSchedulerFile } from './services/file-provider-index-scheduler-service'
import { isIndexWorkerFileMissing } from './workers/index-worker-read-failure'
import {
  FILE_MAINTENANCE_ROUND_BUDGET_MS,
  FILE_MAINTENANCE_SLICE_SIZE
} from './services/file-provider-maintenance-service'
import type { FileProviderFullScanPersistResult } from './services/file-provider-full-scan-insert-service'
import type { FileProviderReconciliationDbRecord } from './services/file-provider-reconciliation-run-service'
import {
  streamDirectoryBatchesDirect,
  type DirectoryBatchStream
} from './services/file-provider-scan-stream-service'
import FileSystemWatcher from '../../file-system-watcher'
import {
  createFileIndexSyncStats,
  filterFileIndexCandidatesByProgress,
  type FileIndexedSourceRuntimeMutationDelegate,
  type FileIndexedSourceRuntimeResetDelegate,
  type FileIndexedSourceScanResult,
  type FileIndexRunOptions,
  type FileIndexSyncStats,
  type FileUpdateRecord
} from './file-provider-index-contracts'
import { resolveFileProviderBaseWatchPaths } from './file-provider-watch-paths'
import {
  awaitShutdownTaskWithTimeout,
  awaitWithAbort,
  yieldToEventLoop
} from './services/file-provider-async-utils'
import {
  mapFileToIndexedSourceRecord,
  mapWorkerResultToIndexedSourceRecord
} from './services/file-provider-record-mapper'
import {
  FilePersistenceRouter,
  type FileInsertRow,
  type FileRow
} from './services/file-persistence-router'
import {
  createFileProviderServices,
  type FileProviderServices
} from './services/file-provider-service-container'

const FILE_ICON_WRITE_MAX_QUEUE = 24
/**
 * How long one `getIndexStats()` snapshot serves every caller.
 *
 * Six `COUNT(*)` queries cost ~36 ms against a live index, and each file-system watch event asks
 * for diagnostics — so a burst of watch events used to issue a burst of scans on the main thread.
 * One second is set by the readers (progress, health, evidence), all of which poll slower than
 * that and none of which can act on a sub-second difference in the counts.
 */
const FILE_INDEX_STATS_CACHE_MS = 1_000
/** Extra breathing room after the DB startup degrade window (contracts §7). */

const FILE_PROVIDER_BASE_WATCH_PATHS_ENV = 'TUFF_FILE_PROVIDER_BASE_WATCH_PATHS'

const EMPTY_OPENER_LOGO = `data:image/svg+xml;utf8,${encodeURIComponent(emptyOpenerSvg.trim())}`

const FILE_INDEX_SEARCH_DRAIN_TIMEOUT_MS = 30_000
const FILE_INDEX_SEARCH_DRAIN_INTERVAL_MS = 100

export { resolveFileProviderBaseWatchPaths }

class FileProvider implements ISearchProvider<ProviderContext> {
  readonly id = 'file-provider'
  readonly name = 'File Provider'
  readonly type = 'file' as const
  readonly supportedInputTypes = [TuffInputType.Text, TuffInputType.Files]
  readonly priority = 'deferred' as const

  private dbUtils: DbUtils | null = null
  private isInitializing: Promise<FileIndexSyncStats> | null = null
  private initializationFailed: boolean = false
  /** Stable public failure projection of the last indexing run failure. */
  private initializationFailure: { code: string; retryable: boolean; reportId: string } | null =
    null
  private initializationContext: ProviderContext | null = null
  private readonly baseWatchPaths: string[]
  private watchPaths: string[]
  private databaseFilePath: string | null = null
  private searchIndex: SearchIndexService | null = null
  private embeddingService: EmbeddingService | null = null
  private watchPathsRegistered = false
  private readonly isCaseInsensitiveFs =
    process.platform === 'darwin' || process.platform === 'win32'
  private readonly timestampToleranceMs = 1_000
  private openersChannelRegistered = false
  private backgroundStartupPromise: Promise<void> | null = null
  private backgroundStartupReady = false
  private backgroundStartupError: Error | null = null
  /** Stable public projection of the last background startup failure. */
  private backgroundStartupFailure: { code: string; retryable: boolean; reportId: string } | null =
    null
  private workerDiagnosticsStarted = false
  private readonly pendingIndexWorkerResults = new Map<number, IndexWorkerFileResult>()
  private readonly inflightIndexWorkerResults = new Map<number, IndexWorkerFileResult>()
  private readonly cancelledIndexWorkerMutationLeases = new Set<string>()
  private manualRebuildPendingNotification = false
  private shuttingDown = false
  private indexRunAbortController: AbortController | null = null
  private indexRunSource: 'auto' | 'manual' | null = null
  private lastIntegritySnapshot: FileProviderIntegritySnapshot | null = null
  private indexedSourceRuntimeResetDelegate: FileIndexedSourceRuntimeResetDelegate | null = null
  private indexedSourceRuntimeMutationDelegate: FileIndexedSourceRuntimeMutationDelegate | null =
    null
  private fileIndexSettings: FileIndexSettings = { ...DEFAULT_FILE_INDEX_SETTINGS }
  private readonly enableFileIconExtraction =
    (process.env.TALEX_FILE_PROVIDER_EXTRACT_ICONS ?? 'true').toLowerCase() !== 'false'

  private readonly persistenceRouter: FilePersistenceRouter
  private readonly services: FileProviderServices

  public get assetService(): FileProviderServices['assetService'] {
    return this.services.assetService
  }

  private get maintenanceService(): FileProviderServices['maintenanceService'] {
    return this.services.maintenanceService
  }

  private set maintenanceService(value: FileProviderServices['maintenanceService']) {
    this.services.maintenanceService = value
  }

  private get bootPassService(): FileProviderServices['bootPassService'] {
    return this.services.bootPassService
  }

  private set bootPassService(value: FileProviderServices['bootPassService']) {
    this.services.bootPassService = value
  }

  private get contentIndexPolicyService(): FileProviderServices['contentIndexPolicyService'] {
    return this.services.contentIndexPolicyService
  }

  private set contentIndexPolicyService(value: FileProviderServices['contentIndexPolicyService']) {
    this.services.contentIndexPolicyService = value
  }

  private get watchService(): FileProviderServices['watchService'] {
    return this.services.watchService
  }

  private get fileScanWorker(): FileProviderServices['fileScanWorker'] {
    return this.services.fileScanWorker
  }

  private get reconcileWorker(): FileProviderServices['reconcileWorker'] {
    return this.services.reconcileWorker
  }

  private get fileIndexWorker(): FileProviderServices['fileIndexWorker'] {
    return this.services.fileIndexWorker
  }

  private set fileIndexWorker(value: FileProviderServices['fileIndexWorker']) {
    this.services.fileIndexWorker = value
  }

  private get indexRuntimeService(): FileProviderServices['indexRuntimeService'] {
    return this.services.indexRuntimeService
  }

  private set indexRuntimeService(value: FileProviderServices['indexRuntimeService']) {
    this.services.indexRuntimeService = value
  }

  private get indexSchedulerService(): FileProviderServices['indexSchedulerService'] {
    return this.services.indexSchedulerService
  }

  private set indexSchedulerService(value: FileProviderServices['indexSchedulerService']) {
    this.services.indexSchedulerService = value
  }

  private get incrementalPersistSnapshotService(): FileProviderServices['incrementalPersistSnapshotService'] {
    return this.services.incrementalPersistSnapshotService
  }

  private get ftsWriteSnapshotService(): FileProviderServices['ftsWriteSnapshotService'] {
    return this.services.ftsWriteSnapshotService
  }

  private get ftsDeleteSnapshotService(): FileProviderServices['ftsDeleteSnapshotService'] {
    return this.services.ftsDeleteSnapshotService
  }

  private get progressStream(): FileProviderServices['progressStream'] {
    return this.services.progressStream
  }

  constructor() {
    this.baseWatchPaths = resolveFileProviderBaseWatchPaths({
      envValue: process.env[FILE_PROVIDER_BASE_WATCH_PATHS_ENV],
      getPath: (name) => app.getPath(name),
      onPathError: (name, error) => {
        this.logWarn('Could not resolve system path; skipping', error, {
          pathKey: name
        })
      }
    })
    const rootSet = resolveIndexedWatchRootSet({
      basePaths: this.baseWatchPaths,
      normalizePath: (rawPath) => this.normalizePath(rawPath)
    })
    this.watchPaths = rootSet.paths
    this.persistenceRouter = new FilePersistenceRouter({
      getDatabaseManager: () => this.initializationContext?.databaseManager,
      logWarn: (message, error, meta) => this.logWarn(message, error, meta),
      logError: (message, error, meta) => this.logError(message, error, meta)
    })
    this.services = createFileProviderServices({
      sourceId: this.id,
      providerName: this.name,
      providerType: this.type,
      baseWatchPaths: this.baseWatchPaths,
      timestampToleranceMs: this.timestampToleranceMs,
      enableFileIconExtraction: this.enableFileIconExtraction,
      emptyOpenerLogo: EMPTY_OPENER_LOGO,
      iconWriteMaxQueue: FILE_ICON_WRITE_MAX_QUEUE,
      persistenceRouter: this.persistenceRouter,
      getDbUtils: () => this.dbUtils,
      getSearchIndex: () => this.searchIndex,
      getEmbeddingService: () => this.embeddingService,
      getDatabaseFilePath: () => this.databaseFilePath,
      getWatchPaths: () => this.watchPaths,
      getFileIndexSettings: () => this.fileIndexSettings,
      getContentCapacityDatabaseSource: () => this.initializationContext?.databaseManager,
      getPendingIndexWorkerResults: () => this.pendingIndexWorkerResults,
      getInflightIndexWorkerResults: () => this.inflightIndexWorkerResults,
      isShuttingDown: () => this.shuttingDown,
      isInitializing: () => this.isInitializing !== null,
      isRuntimeMutationDelegateReady: () => Boolean(this.indexedSourceRuntimeMutationDelegate),
      clearIndexFullFailure: () => {
        if (isIndexFullFailure(this.initializationFailure)) this.initializationFailure = null
      },
      requireRuntimeMutationDelegate: () => this.requireRuntimeMutationDelegate(),
      normalizePath: (rawPath) => this.normalizePath(rawPath),
      isWithinWatchRoots: (rawPath) => this.isWithinWatchRoots(rawPath),
      isSearchPathAdmitted: (filePath) => this.isSearchPathAdmitted(filePath),
      isIndexWorkerMutationLeaseCancelled: (leaseId) =>
        this.isIndexWorkerMutationLeaseCancelled(leaseId),
      countSearchIndexByProvider: (providerId, reason, mutationLeaseId) =>
        this.countSearchIndexByProvider(providerId, reason, mutationLeaseId),
      resetFileIndexRuntimeStateViaIndexedRuntime: (request) =>
        this.resetFileIndexRuntimeStateViaIndexedRuntime(request),
      syncWatchServiceState: () => this.syncWatchServiceState(),
      ensureFileSystemWatchers: () => this.ensureFileSystemWatchers(),
      runAutoIndexing: () => this.runAutoIndexing(),
      prepareIncrementalFlush: () => this.prepareIncrementalFlush(),
      processIncrementalEntries: (entries) => this.processIncrementalEntries(entries),
      handleIncrementalDeletes: (paths, options) => this.handleIncrementalDeletes(paths, options),
      handleIncrementalAddsOrChanges: (entries, options) =>
        this.handleIncrementalAddsOrChanges(entries, options),
      insertIncrementalRecords: (records) => this.insertIncrementalRecords(records),
      processFileUpdates: (records, chunkSize) => this._processFileUpdates(records, chunkSize),
      buildFileRecord: (rawPath, options) => this.buildFileRecord(rawPath, options),
      scanDirectoryBatchesWithWorker: (...args) => this.scanDirectoryBatchesWithWorker(...args),
      scanDirectoryBatchesDirectStream: (...args) => this.scanDirectoryBatchesDirectStream(...args),
      getReconciliationDbFilesByPaths: (paths, options) =>
        this.getReconciliationDbFilesByPaths(paths, options),
      persistAndPublishFullScanBatch: (records, options) =>
        this.persistAndPublishFullScanBatch(records, options),
      persistReconciledUpdates: (records, options) =>
        this.persistReconciledUpdates(records, options),
      emitCommittedScanProgress: (count, options, cursor) =>
        this.emitCommittedScanProgress(count, options, cursor),
      emitIndexedSourceRecordBatchFromBatch: (batch, options) =>
        this.emitIndexedSourceRecordBatchFromBatch(batch, options),
      scheduleIndexing: (files, reason, leaseId) => this.scheduleIndexing(files, reason, leaseId),
      waitForSearchIndexDrain: (reason, leaseId) => this.waitForSearchIndexDrain(reason, leaseId),
      clearContentIndexingDataWithLease: () => this.clearContentIndexingDataWithLease(),
      publishCommittedWorkerRecords: (entries) => this.publishCommittedWorkerRecords(entries),
      logInfo: (message, meta) => this.logInfo(message, meta),
      logDebug: (message, meta) => this.logDebug(message, meta),
      logWarn: (message, error, meta) => this.logWarn(message, error, meta),
      logError: (message, error, meta) => this.logError(message, error, meta)
    })
    this.logDebug('Watching paths', {
      count: this.watchPaths.length
    })
  }

  private logInfo(message: string, meta?: Record<string, unknown>): void {
    logFileProviderInfo(message, meta)
  }

  private logWarn(message: string, error?: unknown, meta?: Record<string, unknown>): void {
    logFileProviderWarn(message, error, meta)
  }

  private logDebug(message: string, meta?: Record<string, unknown>): void {
    logFileProviderDebug(message, meta)
  }

  private logError(message: string, error?: unknown, meta?: Record<string, unknown>): void {
    logFileProviderError(message, error, meta)
  }

  public setFilePersistencePort(port: FilePersistencePort | null): void {
    this.persistenceRouter.setPort(port)
  }

  private awaitShutdownProducer(task: Promise<unknown>, label: string): Promise<void> {
    return awaitShutdownTaskWithTimeout(task, label, FILE_INDEX_SEARCH_DRAIN_TIMEOUT_MS)
  }

  public async prepareForSearchIndexShutdown(): Promise<void> {
    this.services.workerStatusService.stopDiagnostics()
    this.shuttingDown = true
    this.contentIndexPolicyService.dispose()
    this.indexRuntimeService.dispose()
    const maintenanceDrain = this.maintenanceService.stop()
    this.indexRunAbortController?.abort(new Error('FILE_PROVIDER_SHUTTING_DOWN'))
    // Content enrichment is durably marked pending before admission. Stop accepting work and
    // terminate its read-only worker now, rather than letting a parser/publication barrier consume
    // the app's entire quit budget. A later launch resumes every unfinished row.
    this.services.enrichmentResumeService.stop()
    this.indexSchedulerService.close()
    this.fileIndexWorker.shutdown()
    this.watchService.dispose()
    this.bootPassService.cancel()
    try {
      const producerDrains: Promise<void>[] = [
        this.awaitShutdownProducer(
          this.services.watchSubtreeReconcileService.stop(),
          'file-watch-subtree'
        ),
        this.awaitShutdownProducer(this.services.nativeIndexBridge.stop(), 'file-native-index'),
        this.awaitShutdownProducer(this.assetService.close(), 'file-assets'),
        this.awaitShutdownProducer(this.services.openerService.close(), 'file-openers'),
        this.awaitShutdownProducer(
          this.embeddingService?.close() ?? Promise.resolve(),
          'file-semantic-reader'
        ),
        this.awaitShutdownProducer(maintenanceDrain, 'file-maintenance')
      ]
      if (this.isInitializing) {
        producerDrains.push(
          this.awaitShutdownProducer(
            this.isInitializing.catch((error) => {
              this.logWarn('File indexing failed while preparing shutdown', error)
            }),
            'indexing'
          )
        )
      }
      if (this.backgroundStartupPromise) {
        producerDrains.push(
          this.awaitShutdownProducer(this.backgroundStartupPromise, 'background-startup')
        )
      }
      await Promise.all(producerDrains)
      if (this.indexedSourceRuntimeMutationDelegate) {
        await this.indexedSourceRuntimeMutationDelegate.drainSource(
          this.id,
          FILE_INDEX_SEARCH_DRAIN_TIMEOUT_MS
        )
      }
      await this.drainIndexedSourceMutations('shutdown')
    } catch (error) {
      await this.resetIndexedSourceRuntimeState({
        sourceId: this.id,
        reason: IndexedSourceResetReasons.HealthRepair,
        clearSearchIndex: false,
        clearScanProgress: true
      }).catch((resetError) => {
        this.logWarn('Failed to clear scan progress after shutdown drain failure', resetError)
      })
      throw error
    } finally {
      this.fileScanWorker.shutdown()
      this.reconcileWorker.shutdown()
    }
  }

  public setIndexedSourceRuntimeMutationDelegate(
    delegate: FileIndexedSourceRuntimeMutationDelegate | null
  ): void {
    this.indexedSourceRuntimeMutationDelegate = delegate
  }

  public async handleIndexedSourceRuntimeRecordsApplied(
    records: readonly IndexedSourceRecord[],
    mutationLeaseId?: string
  ): Promise<void> {
    if (!this.dbUtils) return
    const paths = [
      ...new Set(
        records
          .filter((record) => record.metadata?.runtimePublication === 'base')
          .map((record) => record.path)
          .filter((value): value is string => typeof value === 'string' && value.length > 0)
      )
    ]
    if (paths.length === 0) return
    // Worker-committed rows live in the worker's home; the ids on these rows
    // feed extension/icon writes (which are routed to the same home), so the
    // read must come from it too.
    const files = await this.persistenceRouter.readFileRowsByPaths(this.dbUtils, paths)
    if (files.length === 0) return
    const progressRows = await this.dbUtils.getFileIndexProgressByFileIds(
      files.map((file) => file.id)
    )
    const indexingFiles = filterFileIndexCandidatesByProgress(files, progressRows)
    if (indexingFiles.length > 0) {
      await this.scheduleIndexing(indexingFiles, 'runtime-writer-ack', mutationLeaseId)
    }
  }

  private requireRuntimeMutationDelegate(): FileIndexedSourceRuntimeMutationDelegate {
    if (!this.indexedSourceRuntimeMutationDelegate) {
      throw new Error('INDEXED_SOURCE_RUNTIME_MUTATION_DELEGATE_UNAVAILABLE')
    }
    return this.indexedSourceRuntimeMutationDelegate
  }

  public setIndexedSourceRuntimeResetDelegate(
    delegate: FileIndexedSourceRuntimeResetDelegate | null
  ): void {
    this.indexedSourceRuntimeResetDelegate = delegate
  }

  private async resetFileIndexRuntimeStateViaIndexedRuntime(
    request: IndexedSourceResetRequest
  ): Promise<IndexedSourceResetResult> {
    if (!this.indexedSourceRuntimeResetDelegate) {
      throw new Error('INDEXED_SOURCE_RUNTIME_RESET_DELEGATE_UNAVAILABLE')
    }
    if (request.clearSearchIndex) await this.maintenanceService.capacity.reset()
    const result = await this.indexedSourceRuntimeResetDelegate(request)
    if (request.clearSearchIndex && !result.error)
      void this.contentIndexPolicyService.notifyIndexSpaceFreed()
    return result
  }

  public async resetIndexedSourceRuntimeState(
    request: IndexedSourceResetRequest
  ): Promise<IndexedSourceResetResult> {
    if (
      request.reason === IndexedSourceResetReasons.ManualRebuild ||
      request.reason === IndexedSourceResetReasons.UserClear
    ) {
      await this.preemptBackgroundIndexing(request.reason === IndexedSourceResetReasons.UserClear)
    }
    if (request.clearSearchIndex) {
      const result = await this.resetFileIndexRuntimeStateViaIndexedRuntime(request)
      if (!result.error) {
        this.initializationFailed = false
        this.initializationFailure = null
      }
      return result
    }

    const result = await this.services.runtimeResetService.reset({ request })
    if (!result.error) {
      this.initializationFailed = false
      this.initializationFailure = null
    }
    return {
      ...result,
      clearedSearchIndex: false,
      clearedSearchIndexRows: 0,
      clearedScanProgress: result.clearedScanProgress,
      scanProgressRows: result.scanProgressRows ?? 0
    }
  }

  private async countSearchIndexByProvider(
    providerId: string,
    _reason: string,
    mutationLeaseId?: string
  ): Promise<number> {
    return await this.requireRuntimeMutationDelegate().countSource(providerId, mutationLeaseId)
  }

  private async persistAndPublishFullScanBatch(
    records: UpsertFileRecord[],
    options?: FileIndexRunOptions
  ): Promise<FileProviderFullScanPersistResult> {
    if (records.length === 0) return { insertedCount: 0 }
    if (records.length > 10) throw new Error('FILE_FULL_SCAN_SLICE_TOO_LARGE')
    const startedAt = performance.now()
    try {
      const result = await this.maintenanceService.withFileMutationSlice(
        options,
        async (mutationLeaseId) => {
          const acceptedRecords = await this.maintenanceService.admitScanRecords(records)
          if (acceptedRecords.length === 0) return { persistedCount: 0, metrics: undefined }
          const mutation = this.requireRuntimeMutationDelegate().applyBatchWithPersistence
          return await mutation(
            {
              sourceId: this.id,
              records: acceptedRecords.map((record) =>
                mapFileToIndexedSourceRecord(record, this.id)
              ),
              mutationLeaseId
            },
            acceptedRecords
          )
        }
      )
      const persistedCount = result.persistedCount
      const metrics = result.metrics
      recordRuntimeWriteSnapshot(this.ftsWriteSnapshotService, {
        entries: persistedCount,
        reason: 'full-scan.upsert.fused',
        durationMs: performance.now() - startedAt,
        metadata: {
          writeMode: 'fused',
          requestedRows: records.length,
          persistedRows: persistedCount,
          indexedItems: metrics?.indexedItems,
          removedItems: metrics?.removedItems,
          legacyItemIds: metrics?.legacyItemIds,
          workerDurationMs: metrics?.workerDurationMs,
          persistDurationMs: metrics?.persistDurationMs,
          workerCpuMicros: metrics?.workerCpuMicros,
          applyDurationMs: metrics?.applyDurationMs,
          roundTripDurationMs: metrics?.roundTripDurationMs,
          visibilityDurationMs: metrics?.visibilityDurationMs,
          storeBoundary: 'file-persistence-fts'
        }
      })
      // The source lease has ended. Backpressure from the stream consumer can
      // delay traversal here, but cannot hold watch/reset behind a long lease.
      await this.emitCommittedScanProgress(
        persistedCount,
        options,
        records[records.length - 1].path
      )
      return { insertedCount: persistedCount, workerCpuMicros: metrics?.workerCpuMicros }
    } catch (error) {
      recordRuntimeWriteFailureSnapshot(this.ftsWriteSnapshotService, {
        error,
        reason: 'full-scan.upsert.fused',
        entries: records.length,
        metadata: {
          writeMode: 'fused',
          requestedRows: records.length,
          acceptedRows: records.length,
          storeBoundary: 'file-persistence-fts'
        }
      })
      throw error
    }
  }

  private async persistReconciledUpdates(
    records: FileUpdateRecord[],
    options?: FileIndexRunOptions
  ): Promise<{ updatedCount: number }> {
    if (records.length === 0 || !this.dbUtils) return { updatedCount: 0 }
    const result = await this.maintenanceService.withFileMutationSlice(
      options,
      async (mutationLeaseId) => {
        const rows = await this.persistenceRouter.readRowsByIds(
          this.dbUtils,
          records.map((record) => record.id)
        )
        const byId = new Map(rows.map((row) => [row.id, row]))
        const current = records.flatMap((record) => {
          const existing = byId.get(record.id)
          if (
            !existing ||
            existing.path !== record.path ||
            !this.isWithinWatchRoots(record.path) ||
            this.maintenanceService.isStaleExcludedIndexPath(record.path)
          )
            return []
          return [{ ...existing, ...record, lastIndexedAt: new Date() }]
        })
        if (current.length === 0) return { persistedCount: 0 }
        const mutation = this.requireRuntimeMutationDelegate().applyBatchWithPersistence
        return await mutation(
          {
            sourceId: this.id,
            records: current.map((record) => mapFileToIndexedSourceRecord(record, this.id)),
            mutationLeaseId
          },
          current
        )
      }
    )
    await this.emitCommittedScanProgress(result.persistedCount, options)
    return { updatedCount: result.persistedCount }
  }

  private async emitCommittedScanProgress(
    committedRecordCount: number,
    options?: FileIndexRunOptions,
    cursor?: string
  ): Promise<void> {
    if (!options?.onRecordBatch || committedRecordCount === 0) return
    const signal = options.signal
    signal?.throwIfAborted()
    const publication = Promise.resolve(
      options.onRecordBatch({
        sourceId: this.id,
        records: [],
        committedRecordCount,
        cursor
      })
    )
    await awaitWithAbort(publication, signal)
  }

  private isIndexWorkerMutationLeaseCancelled(mutationLeaseId?: string): boolean {
    return Boolean(mutationLeaseId && this.cancelledIndexWorkerMutationLeases.has(mutationLeaseId))
  }

  private async publishCommittedWorkerRecords(entries: IndexWorkerFileResult[]): Promise<number> {
    if (entries.length === 0) return 0
    const entriesByLease = new Map<string | undefined, IndexWorkerFileResult[]>()
    for (const entry of entries) {
      // A file the worker found gone has nothing to publish; a stale search entry
      // is removed by cleanupStaleSearchCandidates once a search reaches it.
      if (isIndexWorkerFileMissing(entry.progress)) continue
      const group = entriesByLease.get(entry.mutationLeaseId) ?? []
      group.push(entry)
      entriesByLease.set(entry.mutationLeaseId, group)
    }

    let indexedItems = 0
    for (const [mutationLeaseId, group] of entriesByLease) {
      if (!(await this.contentIndexPolicyService.checkAdmission())) {
        throw new Error('FILE_CONTENT_STORAGE_PAUSED')
      }
      if (this.isIndexWorkerMutationLeaseCancelled(mutationLeaseId)) {
        // Persistence may already have marked these rows complete. Without
        // publication they remain recoverable, even when the lease timed out.
        await this.markContentEnrichmentPending(group.map((entry) => ({ id: entry.fileId })))
        this.logWarn('Discarded worker enrichment from a cancelled mutation lease', undefined, {
          mutationLeaseId,
          entries: group.length
        })
        continue
      }
      try {
        const summary = await this.requireRuntimeMutationDelegate().applyBatch({
          sourceId: this.id,
          records: group.map((entry) => mapWorkerResultToIndexedSourceRecord(entry, this.id)),
          mutationLeaseId
        })
        if (summary && typeof summary === 'object' && 'indexedItemCount' in summary) {
          indexedItems += Number(summary.indexedItemCount) || 0
        }
      } catch (error) {
        if (!mutationLeaseId || !isIndexingSourceMutationLeaseInvalidError(error, this.id))
          throw error
        await this.markContentEnrichmentPending(group.map((entry) => ({ id: entry.fileId })))
        this.logWarn('Re-armed worker enrichment after mutation lease expiry', error, {
          mutationLeaseId,
          entries: group.length,
          recoveryReason: 'stale-mutation-lease'
        })
        if (!this.shuttingDown)
          this.services.enrichmentResumeService.resume('recovery.stale-mutation-lease')
      }
    }
    return indexedItems
  }

  private async emitIndexedSourceRecordBatchFromBatch(
    batch: IndexedSourceRecordBatch,
    options?: FileIndexRunOptions
  ): Promise<void> {
    if (batch.records.length === 0) return
    await this.maintenanceService.withFileMutationSlice(options, (mutationLeaseId) =>
      this.requireRuntimeMutationDelegate().applyBatch({ ...batch, mutationLeaseId })
    )
    await this.emitCommittedScanProgress(batch.records.length, options, batch.cursor)
  }

  private syncWatchServiceState(): void {
    this.fileIndexSettings = this.watchService.getCurrentSettings()
    this.watchPaths = this.watchService.getWatchPaths()
    this.watchPathsRegistered = this.watchService.isWatchPathRegistered()
    this.maintenanceService.updateConfiguration(this.watchPaths, this.fileIndexSettings.extraPaths)
  }

  private initializeBackgroundTaskService(): void {
    if (this.shuttingDown) return
    this.watchService.initializeBackgroundTaskService()
    this.syncWatchServiceState()
  }

  private async runSqliteBackgroundStartup(reason: string): Promise<void> {
    const workerReady = await this.persistenceRouter.ensurePortReady(reason)
    if (this.shuttingDown) return
    this.initializeBackgroundTaskService()
    if (workerReady) {
      await this.contentIndexPolicyService.reconcileAtStartup()
      if (this.shuttingDown) return
    }
    await this.ensureFileSystemWatchers()
    if (this.shuttingDown) return

    if (workerReady) {
      this.backgroundStartupReady = true
      void this.bootPassService.maybeRunHotCatchup()
      this.maintenanceService.scheduleFileMaintenance()
      void this.bootPassService.maybeRunBootstrapReindex()
      this.bootPassService.schedulePathNormalizationMigration()
      this.assetService.scheduleLegacyIconMigration(
        Math.max(30_000, getStartupDegradeWindowRemainingMs())
      )
      void this.services.nativeIndexBridge.startIfSupported()
    } else {
      const error = new Error('Search index worker initialization failed')
      this.backgroundStartupError = error
      const report = operationalErrorService.report({
        domain: 'file-index',
        operation: 'background-startup.worker-ready',
        error,
        code: 'FILE_INDEX_STARTUP_WORKER_UNAVAILABLE',
        retryable: true,
        userImpact: 'degraded'
      })
      this.backgroundStartupFailure = {
        code: report.code,
        retryable: report.retryable,
        reportId: report.id
      }
    }
  }

  private scheduleBackgroundStartupTasks(loadStart: number): void {
    if (this.shuttingDown || this.backgroundStartupPromise) return

    this.backgroundStartupReady = false
    this.backgroundStartupError = null
    this.backgroundStartupFailure = null
    this.backgroundStartupPromise = yieldToEventLoop()
      .then(async () => {
        if (this.shuttingDown) return
        await waitForIndexMaintenanceIdle(this.maintenanceService.signal)
        if (this.shuttingDown) return
        this.logDebug('FileProvider background startup running')
        await this.services.nativeIndexBridge.runStartup({
          needsLegacyContentCleanup: () =>
            this.fileIndexSettings.contentIndexCleanupVersion < FILE_CONTENT_INDEX_POLICY_VERSION,
          runLegacyContentCleanup: async () => {
            if (await this.persistenceRouter.ensurePortReady('startup.content-cleanup')) {
              await this.contentIndexPolicyService.reconcileAtStartup()
            }
          },
          markStartupReady: () => {
            this.backgroundStartupReady = true
          },
          runSqliteStartup: () => this.runSqliteBackgroundStartup('startup.background')
        })
      })
      .catch((error) => {
        const normalizedError = error instanceof Error ? error : new Error(String(error))
        this.backgroundStartupError = normalizedError
        const busy = isSqliteBusyError(error)
        const report = operationalErrorService.report({
          domain: 'file-index',
          operation: 'background-startup.initialize',
          error: normalizedError,
          code: busy ? 'FILE_INDEX_DATABASE_BUSY' : 'FILE_INDEX_STARTUP_FAILED',
          retryable: true,
          userImpact: 'degraded'
        })
        this.backgroundStartupFailure = {
          code: report.code,
          retryable: report.retryable,
          reportId: report.id
        }
      })
      .finally(() => {
        this.logDebug('FileProvider background startup finished', {
          duration: formatDuration(performance.now() - loadStart),
          ready: this.backgroundStartupReady,
          error: this.backgroundStartupError?.message ?? null
        })
        this.backgroundStartupPromise = null
      })
  }

  private async shouldRunAutoIndexing(): Promise<{
    allowed: boolean
    reason?: string
    battery?: FileIndexBatteryStatus | null
  }> {
    this.syncWatchServiceState()
    return this.watchService.shouldRunAutoIndexing({
      isInitializing: this.isInitializing !== null,
      hasInitializationContext: this.initializationContext !== null
    })
  }

  private async runAutoIndexing(): Promise<boolean> {
    if (this.shuttingDown || isIndexFullFailure(this.initializationFailure)) return false
    if (this.services.nativeIndexBridge.ownsNonContentIndex()) return true
    const decision = await this.shouldRunAutoIndexing()
    if (!decision.allowed) {
      this.logDebug('Auto index scan skipped', {
        reason: decision.reason,
        batteryLevel: decision.battery?.level ?? null,
        batteryCharging: decision.battery?.charging ?? null
      })
      return false
    }
    if (this.shuttingDown) return false

    await this.ensureFileSystemWatchers()
    if (this.shuttingDown) return false
    try {
      await this.requireRuntimeMutationDelegate().scanSource(IndexedSourceScanReasons.Startup)
      return true
    } catch (error) {
      this.logWarn('Auto index scan aborted', error)
      return false
    }
  }

  private async preemptBackgroundIndexing(includeManual = false): Promise<void> {
    this.indexRuntimeService.cancelDeferredFlush()
    this.pendingIndexWorkerResults.clear()
    const activeScan = includeManual || this.indexRunSource === 'auto' ? this.isInitializing : null
    if (activeScan)
      this.indexRunAbortController?.abort(new Error('FILE_INDEX_BACKGROUND_PREEMPTED'))
    const maintenanceDrain = this.maintenanceService.cancelRun()
    const pending: Promise<unknown>[] = []
    if (activeScan) pending.push(activeScan)
    pending.push(maintenanceDrain)
    await Promise.allSettled(pending)
  }
  private async startIndexing(
    source: 'auto' | 'manual',
    options?: FileIndexRunOptions
  ): Promise<FileIndexSyncStats> {
    if (!(await this.persistenceRouter.ensurePortReady(`indexing.${source}`))) {
      throw new Error('FILE_PERSISTENCE_PORT_UNAVAILABLE')
    }
    if (this.isInitializing) throw new Error('Indexing is already in progress')

    this.initializationFailed = false
    this.initializationFailure = null
    this.services.progressState.resetRun()
    this.services.progressState.emit('idle', 0, 0)
    const controller = new AbortController()
    const signal = AbortSignal.any([
      controller.signal,
      this.maintenanceService.signal,
      ...(options?.signal ? [options.signal] : [])
    ])
    const runOptions: FileIndexRunOptions = { ...options, signal, maintenance: source === 'auto' }
    this.indexRunAbortController = controller
    this.indexRunSource = source
    const run = this._initialize(runOptions)
      .then(async (stats) => {
        if (!runOptions.onRecordBatch) {
          await this.drainIndexedSourceMutations(`indexing.${source}`)
        }
        this.initializationFailed = false
        this.logInfo(`File indexing ${source} run completed successfully`)
        if (source === 'manual' && !stats.pending) this.notifyManualRebuildCompleted()
        return stats
      })
      .catch((error) => {
        if (this.shuttingDown || signal.aborted) {
          this.initializationFailed = false
          this.initializationFailure = null
          this.logDebug(`File indexing ${source} run cancelled`)
          this.services.progressState.emit('idle', 0, 0)
          if (source === 'manual') this.manualRebuildPendingNotification = false
          if (options?.throwOnFailure) throw error
          return createFileIndexSyncStats()
        }

        const failure = classifyRunFailure(error)
        this.initializationFailed = failure.halts
        const report = operationalErrorService.report({
          domain: 'file-index',
          operation: `indexing.${source}`,
          error,
          code: failure.code,
          retryable: failure.retryable,
          userImpact: 'degraded'
        })
        this.initializationFailure = {
          code: report.code,
          retryable: report.retryable,
          reportId: report.id
        }
        void this.maintenanceService.capacity.relieve(error)
        this.logError(`File indexing ${source} run failed`, error)
        this.services.progressState.emit('idle', 0, 0)
        if (source === 'manual') this.manualRebuildPendingNotification = false
        if (options?.throwOnFailure) throw error
        return { ...createFileIndexSyncStats(), errors: 1 }
      })
      .finally(() => {
        if (this.isInitializing === run) {
          this.isInitializing = null
          const snapshot = this.services.progressState.getSnapshot(false)
          if (snapshot.progress.stage !== 'idle' && snapshot.progress.stage !== 'completed') {
            this.services.progressState.emit('idle', 0, 0)
          }
        }
        if (this.indexRunAbortController === controller) {
          this.indexRunAbortController = null
          this.indexRunSource = null
        }
        if (!this.shuttingDown) this.maintenanceService.scheduleFileMaintenance()
      })

    this.isInitializing = run
    return run
  }

  private notifyManualRebuildCompleted(): void {
    if (!this.manualRebuildPendingNotification) return

    this.manualRebuildPendingNotification = false
    notificationModule.showInternalSystemNotification({
      title: t('notifications.fileIndexRebuildCompleteTitle'),
      message: t('notifications.fileIndexRebuildCompleteBody'),
      level: 'success',
      system: { silent: false }
    })
  }

  public getWatchedPaths(): string[] {
    return [...this.watchPaths]
  }

  public getPendingWatchPermissionPaths(): string[] {
    return this.watchService.getPendingPermissionPaths()
  }

  public ownsWatchPath(rawPath: string): boolean {
    return this.isWithinWatchRoots(rawPath)
  }

  public resolvePreviewResourcePath(rawPath: string): Promise<string | null> {
    return this.services.nativeIndexBridge.resolvePreviewWithFallback(rawPath, (candidate) =>
      this.assetService.resolvePreviewResourcePath(candidate)
    )
  }

  public async *streamIndexedSourceSnapshot(
    request: IndexedSourceScanRequest
  ): AsyncIterable<IndexedSourceRecordBatch> {
    if (request.sourceId !== this.id) {
      throw new Error(`Unsupported file index source: ${request.sourceId}`)
    }
    const dbUtils = this.dbUtils
    if (!dbUtils) {
      throw new Error('FILE_PROVIDER_DATABASE_UNAVAILABLE_FOR_SCHEMA_MIGRATION')
    }
    let lastId = 0
    while (true) {
      if (request.signal?.aborted) {
        throw request.signal.reason ?? new Error('file-indexed-source-scan-aborted')
      }
      // File rows live in the worker-owned home under the split — stream the
      // snapshot from the same home the worker writes (primary when off).
      const rows = await this.persistenceRouter.readFileSnapshotPage(dbUtils, lastId, 100)
      if (rows.length === 0) break
      lastId = rows[rows.length - 1]!.id
      yield {
        sourceId: this.id,
        records: rows.map((record) => mapFileToIndexedSourceRecord(record, this.id))
      }
    }
    yield { sourceId: this.id, records: [], done: true }
  }

  public async scanIndexedSource(
    request: IndexedSourceScanRequest,
    options?: Pick<
      FileIndexRunOptions,
      'onRecordBatch' | 'throwOnFailure' | 'signal' | 'mutationLeaseId'
    >
  ): Promise<FileIndexedSourceScanResult> {
    if (this.shuttingDown) throw new Error('FILE_PROVIDER_SHUTTING_DOWN')
    if (request.signal?.aborted) {
      throw request.signal.reason ?? new Error('file-indexed-source-scan-aborted')
    }
    if (request.reason === IndexedSourceScanReasons.SchemaMigration) {
      throw new Error('FILE_SCHEMA_MIGRATION_REQUIRES_STREAMING_SNAPSHOT')
    }
    const nativeScan = await this.services.nativeIndexBridge.tryHandleScan(
      request,
      Boolean(options?.onRecordBatch)
    )
    if (nativeScan) return nativeScan

    const batches: IndexedSourceRecordBatch[] = []
    await this.ensureFileSystemWatchers()
    await this.startIndexing(
      request.reason === IndexedSourceScanReasons.ManualRebuild ? 'manual' : 'auto',
      {
        throwOnFailure: options?.throwOnFailure,
        signal: options?.signal ?? request.signal,
        mutationLeaseId: options?.mutationLeaseId ?? request.mutationLeaseId,
        onRecordBatch: async (batch) => {
          if (options?.onRecordBatch) {
            await options.onRecordBatch(batch)
          } else {
            batches.push(batch)
          }
        }
      }
    )
    return {
      batches: options?.onRecordBatch
        ? []
        : [...batches, { sourceId: this.id, records: [], done: true }]
    }
  }

  public async drainIndexedSourceMutations(
    reason: string,
    mutationLeaseId?: string
  ): Promise<void> {
    if (this.shuttingDown) {
      if (mutationLeaseId !== undefined) {
        this.cancelledIndexWorkerMutationLeases.add(mutationLeaseId)
        this.indexSchedulerService.cancelLease(mutationLeaseId)
        this.fileIndexWorker.cancelLease(mutationLeaseId)
      } else {
        this.indexSchedulerService.cancelPending()
      }
      // These results have not crossed the durable persistence barrier. Their progress rows were
      // set to pending before scheduler admission, so dropping the in-memory copies is recoverable.
      for (const [fileId, result] of this.pendingIndexWorkerResults) {
        if (mutationLeaseId === undefined || result.mutationLeaseId === mutationLeaseId) {
          this.pendingIndexWorkerResults.delete(fileId)
        }
      }
      return
    }

    try {
      await this.waitForSearchIndexDrain(reason, mutationLeaseId)
      if (!this.shuttingDown) this.services.enrichmentResumeService.resume(reason)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const timedOut =
        message.startsWith('file-index-search-drain-timeout:') ||
        message === 'FILE_INDEX_SCHEDULER_DRAIN_TIMEOUT'

      if (!timedOut) throw error

      if (mutationLeaseId !== undefined) {
        this.cancelledIndexWorkerMutationLeases.add(mutationLeaseId)
        this.indexSchedulerService.cancelLease(mutationLeaseId)
        this.fileIndexWorker.cancelLease(mutationLeaseId)
        await this.indexSchedulerService
          .drain(FILE_INDEX_SEARCH_DRAIN_TIMEOUT_MS, mutationLeaseId)
          .catch((cancelError) => {
            this.logWarn('Failed to settle cancelled index worker lease', cancelError, {
              mutationLeaseId
            })
          })
      } else {
        this.indexSchedulerService.cancelPending()
        this.fileIndexWorker.cancelPending()
      }

      const pendingFiles: Array<{ id: number }> = []
      for (const [id, result] of this.pendingIndexWorkerResults) {
        if (mutationLeaseId === undefined || result.mutationLeaseId === mutationLeaseId) {
          pendingFiles.push({ id })
        }
      }
      if (pendingFiles.length > 0) await this.markContentEnrichmentPending(pendingFiles)

      for (const [fileId, result] of this.pendingIndexWorkerResults) {
        if (mutationLeaseId === undefined || result.mutationLeaseId === mutationLeaseId) {
          this.pendingIndexWorkerResults.delete(fileId)
        }
      }
      // The executor still owns inflight payloads until its promise settles.
      // Keeping them accounted also blocks a new parser batch from overtaking it.

      // scan_progress records filesystem coverage and must survive a later
      // content-enrichment timeout. Resume only unfinished file_index_progress
      // rows under a fresh background mutation lease.
      if (!this.shuttingDown) this.services.enrichmentResumeService.resume(`recovery.${reason}`)
      return
    }
  }

  public async reconcileIndexedSource(
    request: IndexedSourceReconcileRequest
  ): Promise<IndexedSourceReconcileResult> {
    if (this.shuttingDown) throw new Error('FILE_PROVIDER_SHUTTING_DOWN')
    const nativeReconcile = await this.services.nativeIndexBridge.tryHandleReconcile(request)
    if (nativeReconcile) return nativeReconcile
    if (request.reason === FILE_WATCH_SUBTREE_RECONCILE_REASON) {
      for (const root of request.roots ?? [])
        await this.maintenanceService.scheduleChangedFilterScope(root.path)
      return await this.services.watchSubtreeReconcileService.reconcile(request)
    }
    const startedAt = Date.now()
    await this.ensureFileSystemWatchers()
    const stats = await this.startIndexing('auto', {
      signal: request.signal,
      throwOnFailure: true,
      mutationLeaseId: request.mutationLeaseId,
      onRecordBatch: request.onRecordBatch
    })

    return {
      sourceId: this.id,
      added: stats.added,
      changed: stats.changed,
      deleted: stats.deleted,
      skipped: stats.skipped,
      errors: stats.errors,
      deltas: [],
      startedAt,
      completedAt: Date.now(),
      reason: request.reason ?? 'file-index-reconciliation'
    }
  }

  public async handleIndexedSourceWatchEvent(
    event: IndexedSourceWatchEvent
  ): Promise<IndexedSourceDelta[]> {
    if (this.services.nativeIndexBridge.ownsNonContentIndex()) return []
    await this.maintenanceService.scheduleChangedFilterScope(event.path)
    return await this.services.watchSubtreeReconcileService.handleWatchEvent(event)
  }

  async onLoad(context: ProviderContext): Promise<void> {
    // 最先赋值 initializationContext，确保即使后续任何步骤失败，rebuildIndex 也能使用
    this.initializationContext = context

    const loadStart = performance.now()

    this.dbUtils = this.persistenceRouter.createDbUtils(context.databaseManager)
    this.searchIndex = context.searchIndex

    try {
      this.embeddingService = new EmbeddingService({
        ...this.persistenceRouter.createEmbeddingRouting(context.databaseManager),
        checkContentCapacity: () => this.contentIndexPolicyService.checkAdmission(),
        recordStorageFailure: (error) => this.contentIndexPolicyService.recordStorageFailure(error),
        onActiveModelChanged: (model) =>
          this.bootPassService.handleActiveEmbeddingModelChanged(
            model,
            this.contentIndexPolicyService.isEnabled()
          )
      })
    } catch (error) {
      this.logWarn('EmbeddingService init failed, semantic search disabled', error)
    }

    // Store the database file path to exclude it from scanning
    // Prefer database module path when available.
    const databaseDir = context.databaseManager.filePath
    this.databaseFilePath = databaseDir
      ? path.join(databaseDir, 'database.db')
      : path.join(app.getPath('userData'), 'database.db')

    this.watchService.loadFileIndexSettings()
    this.syncWatchServiceState()

    this.logDebug('FileProvider.onLoad called', {
      watchPathsCount: this.watchPaths.length,
      watchPaths: JSON.stringify(this.watchPaths.slice(0, 3))
    })

    // 尽早注册 transport 事件，避免前端启动期请求出现 no-handler 警告
    this.registerOpenersChannel(context)

    // 索引 worker、后台索引任务与文件系统监听器延后到首屏空闲后准备。
    this.scheduleBackgroundStartupTasks(loadStart)
    const loadDuration = performance.now() - loadStart
    this.logDebug('Provider onLoad completed (background startup continues)', {
      duration: formatDuration(loadDuration)
    })
  }

  private async ensureFileSystemWatchers(): Promise<void> {
    if (this.shuttingDown) return
    this.startWorkerDiagnostics()
    await this.watchService.ensureFileSystemWatchers({
      subscribeToFileSystemEvents: () => undefined
    })
    if (this.shuttingDown) return
    this.syncWatchServiceState()
  }

  /**
   * Starts the 30s per-isolate memory/backlog journal at the first real provider
   * activity. Idempotent; the snapshot loader is observational (no DB query) and
   * the workload map carries counts only — never paths or file contents.
   */
  private startWorkerDiagnostics(): void {
    if (this.workerDiagnosticsStarted || this.shuttingDown) return
    this.workerDiagnosticsStarted = true
    this.services.workerStatusService.startDiagnostics(
      () => this.getWorkerStatusSnapshot(),
      () =>
        buildIndexWorkerWorkload(
          this.getIndexBacklogSnapshot(),
          iconService.getFileIconCacheStats()
        )
    )
  }

  public registerOpenersChannel(contextOrTransport?: ProviderContext | ITuffTransportMain): void {
    if (this.openersChannelRegistered) return
    this.openersChannelRegistered = registerFileOpenersChannel(
      contextOrTransport,
      (extension) => this.services.openerService.getOpenerForExtension(extension),
      (message, error, meta) => this.logError(message, error, meta)
    )
  }

  public async getContentIndexSettings(): Promise<FileIndexContentSettings> {
    return await this.contentIndexPolicyService.refreshSnapshot()
  }

  public updateContentIndexSettings(contentIndexingEnabled: boolean) {
    return this.services.nativeIndexBridge.updateContentIndexing(
      contentIndexingEnabled,
      (enabled) => this.contentIndexPolicyService.update(enabled),
      {
        onContentIndexingEnabled: async () => {
          this.indexStatsCache = null
          if (!this.shuttingDown) {
            await this.runSqliteBackgroundStartup('content-indexing-enabled')
          }
        },
        onContentIndexingDisabled: async () => {
          this.indexStatsCache = null
          if (this.services.nativeIndexBridge.ownsNonContentIndex())
            await this.watchService.disposeAndReleaseWatchers()
        }
      }
    )
  }

  private async clearContentIndexingDataWithLease(): Promise<void> {
    const delegate = this.requireRuntimeMutationDelegate()
    await delegate.withMutationLease(async () => {
      this.indexSchedulerService.cancelPending()
      await this.indexSchedulerService.drain(this.indexSchedulerService.getDrainTimeoutMs(false))
      await this.indexRuntimeService.waitForInFlight()
      const affectedItems = await this.services.indexRowStore.clearContentIndexingData()
      await delegate.publishContentCleared(affectedItems)
    })
    this.indexStatsCache = null
  }

  /**
   * 获取索引状态。公共边界只暴露稳定分类（errorCode/retryable/reportId）；
   * 原始 Error 保留在主进程本地诊断（logError / operationalErrorService）。
   */
  public getIndexingStatus() {
    const isIndexing =
      this.isInitializing !== null || this.services.nativeIndexBridge.isRebuilding()
    const contentSettings = this.contentIndexPolicyService.getSnapshot()
    return {
      isInitializing: isIndexing,
      initializationFailed: this.initializationFailed,
      errorCode: this.initializationFailure?.code ?? this.backgroundStartupFailure?.code ?? null,
      retryable: this.initializationFailure?.retryable ?? this.backgroundStartupFailure?.retryable,
      reportId:
        this.initializationFailure?.reportId ?? this.backgroundStartupFailure?.reportId ?? null,
      startupReady: this.backgroundStartupReady,
      startupPending: this.backgroundStartupPromise !== null,
      startupErrorCode: this.backgroundStartupFailure?.code ?? null,
      ...this.services.progressState.getSnapshot(isIndexing),
      contentIndexingEnabled: contentSettings.contentIndexingEnabled,
      contentIndexingState: contentSettings.state,
      contentIndexStorage: contentSettings.storage
    }
  }

  /** Capacity mode's horizon in ms: files at or before it are out of a full index. */
  public async getCapacityHorizonMs(): Promise<number | null> {
    return await this.maintenanceService.capacity.readHorizonMs()
  }

  /**
   * 获取索引统计信息
   *
   * Single-flighted: one diagnostics request fans out to `getHealth()` and
   * `getEvidence()` in parallel (indexing-diagnostics-service.ts:36), and both
   * call this. Without sharing the in-flight promise a single poll ran the six
   * COUNT(*) queries twice — 12 scans, measured 8.1s on a 6 GB index. The
   * result is a read-only snapshot, so concurrent callers can safely share it.
   *
   * In-flight sharing only covers callers that overlap. The polls that actually happen are
   * sequential — one per file-system watch event — so the window is capped in time as well; see
   * `FILE_INDEX_STATS_CACHE_MS`.
   */
  private inflightIndexStats: Promise<FileIndexStats> | null = null
  private indexStatsCache: { at: number; value: FileIndexStats } | null = null

  public async getIndexStats(): Promise<FileIndexStats> {
    const cached = this.indexStatsCache
    // Copy out: a served snapshot must not be mutable through one caller into the next.
    if (cached && Date.now() - cached.at < FILE_INDEX_STATS_CACHE_MS) return { ...cached.value }

    if (this.inflightIndexStats) return { ...(await this.inflightIndexStats) }

    const run = this.computeIndexStats().then((value) => {
      this.indexStatsCache = { at: Date.now(), value }
      return value
    })
    this.inflightIndexStats = run
    try {
      return { ...(await run) }
    } finally {
      this.inflightIndexStats = null
    }
  }

  private computeIndexStats(): Promise<FileIndexStats> {
    return this.services.nativeIndexBridge.computeEnrichedIndexStats(() =>
      computeFileIndexStats(this.searchIndex, this.id)
    )
  }

  public async getIndexedSourceEvidence(): Promise<IndexedSourceEvidence[]> {
    const stats = await this.getIndexStats()
    return [
      await this.services.scanProgressService.buildEvidence({
        sourceId: this.id,
        watchPaths: this.watchPaths,
        pendingPermissionPaths: this.getPendingWatchPermissionPaths(),
        stats,
        isIndexingActive: this.isInitializing !== null || this.backgroundStartupPromise !== null
      }),
      ...buildFileProviderRuntimeEvidence({
        sourceId: this.id,
        integrity: this.lastIntegritySnapshot,
        flush: this.indexRuntimeService.getFlushSnapshot(),
        backlog: this.getIndexBacklogSnapshot(),
        incrementalPersist: this.incrementalPersistSnapshotService.getSnapshot(),
        ftsWrite: this.ftsWriteSnapshotService.getSnapshot(),
        ftsDelete: this.ftsDeleteSnapshotService.getSnapshot(),
        embeddingPause: this.embeddingService?.getUsageLimitPause() ?? null
      })
    ]
  }

  /**
   * 获取失败文件的安全摘要：只有 basename 和稳定分类跨越 transport 边界，
   * 绝对路径与原始解析错误仅保留在主进程本地诊断中。
   */
  public getFailedFiles(): Promise<FileIndexFailedFilesResult> {
    return queryFailedFileSummaries(this.dbUtils)
  }

  /**
   * Get battery level and charging status
   */
  public async getBatteryLevel(): Promise<FileIndexBatteryStatus | null> {
    const status = await deviceIdleService.getBatteryStatus()
    if (!status) return null
    return {
      level: status.level,
      charging: status.charging
    }
  }

  /**
   * 手动触发重建索引（清空 scan_progress 强制全量扫描）
   */
  public async rebuildIndex(request?: FileIndexRebuildRequest): Promise<FileIndexRebuildResult> {
    if (
      (this.isInitializing && this.indexRunSource === 'manual') ||
      this.services.nativeIndexBridge.isRebuilding()
    ) {
      return {
        success: false,
        reason: 'initializing'
      }
    }

    if (!this.initializationContext) {
      return {
        success: false,
        reason: 'missing-context'
      }
    }

    const force = request?.force === true
    const batteryStatus = await this.getBatteryLevel()
    const criticalThreshold = deviceIdleService.getSettings().blockBatteryBelowPercent

    if (batteryStatus && batteryStatus.level < criticalThreshold && !force) {
      return {
        success: false,
        requiresConfirm: true,
        reason: 'battery-low',
        battery: batteryStatus,
        threshold: criticalThreshold
      }
    }
    await this.preemptBackgroundIndexing()

    this.logInfo('Manual index rebuild triggered', {
      force,
      batteryLevel: batteryStatus?.level ?? null,
      batteryCharging: batteryStatus?.charging ?? null
    })

    if (this.services.nativeIndexBridge.ownsNonContentIndex()) {
      return this.services.nativeIndexBridge.triggerManualRebuild({
        battery: batteryStatus,
        onStart: () => {
          this.initializationFailed = false
          this.initializationFailure = null
          this.indexStatsCache = null
          this.manualRebuildPendingNotification = true
        },
        onCompleted: () => this.notifyManualRebuildCompleted(),
        onFailed: (error) => {
          this.manualRebuildPendingNotification = false
          this.logWarn('Manual native index rebuild failed', error)
        }
      })
    }

    // 如果 onLoad 中途失败导致 dbUtils 为空，尝试用 initializationContext 重新初始化
    if (!this.dbUtils && this.initializationContext) {
      try {
        this.dbUtils = this.persistenceRouter.createDbUtils(
          this.initializationContext.databaseManager
        )
        this.searchIndex = this.initializationContext.searchIndex
        this.logInfo('Re-initialized dbUtils from saved context')
      } catch (err) {
        this.logError('Failed to re-initialize dbUtils', err)
        return {
          success: false,
          reason: 'missing-context'
        }
      }
    }

    if (this.dbUtils) {
      try {
        const resetResult = await this.resetFileIndexRuntimeStateViaIndexedRuntime({
          sourceId: this.id,
          reason: IndexedSourceResetReasons.ManualRebuild,
          clearScanProgress: true,
          // 手动/强制重建应产出全新索引：清空现有行，避免如今已越界的条目残留
          // （例如旧版本错误索引的 *.photoslibrary bundle 内容），否则重扫不会主动删除它们。
          clearSearchIndex: true
        })
        if (resetResult.error) {
          return {
            success: false,
            errorCode: resetResult.errorCode,
            retryable: resetResult.retryable,
            reportId: resetResult.reportId,
            battery: batteryStatus
          }
        }
      } catch (error) {
        const busy = isSqliteBusyError(error)
        const report = operationalErrorService.report({
          domain: 'file-index',
          operation: 'manual-rebuild',
          error,
          code: busy ? 'FILE_INDEX_DATABASE_BUSY' : 'FILE_INDEX_REBUILD_FAILED',
          retryable: busy,
          userImpact: 'blocked'
        })
        return {
          success: false,
          errorCode: report.code,
          retryable: report.retryable,
          reportId: report.id,
          battery: batteryStatus
        }
      }
    }

    this.initializationFailed = false
    this.initializationFailure = null
    await this.ensureFileSystemWatchers()
    this.manualRebuildPendingNotification = true
    void this.requireRuntimeMutationDelegate()
      .scanSource(IndexedSourceScanReasons.ManualRebuild)
      .then(() => this.notifyManualRebuildCompleted())
      .catch((error) => {
        this.manualRebuildPendingNotification = false
        this.logWarn('Manual index rebuild failed before completion notification', error)
      })

    return {
      success: true,
      battery: batteryStatus
    }
  }

  public async addWatchPath(rawPath: string): Promise<FileIndexAddPathResult> {
    const trimmed = typeof rawPath === 'string' ? rawPath.trim() : ''
    if (!trimmed) {
      return { success: false, status: 'invalid', reason: 'path-empty' }
    }

    // Manual-add ingress: normalize before the path becomes a watch root or an
    // index id (see normalizeFsPath).
    const resolved = normalizeFsPath(path.resolve(trimmed))
    let stats: Awaited<ReturnType<typeof fs.stat>>
    try {
      stats = await fs.stat(resolved)
    } catch (error) {
      this.logWarn('File index addPath failed: path not found', error, { path: resolved })
      return { success: false, status: 'invalid', reason: 'path-not-found' }
    }

    const isFileTarget = stats.isFile()
    const watchPath = stats.isDirectory() ? resolved : path.dirname(resolved)

    if (this.isWithinWatchRoots(watchPath)) {
      if (isFileTarget) {
        if (this.services.nativeIndexBridge.ownsNonContentIndex()) {
          void this.services.nativeIndexBridge.upsertFileIfSupported(resolved)
        } else {
          await this.preemptBackgroundIndexing()
          this.logInfo('File index addPath hit existing watch root; enqueue incremental add', {
            path: resolved,
            watchPath
          })
          this.enqueueIncrementalUpdate(resolved, 'add', { manual: true })
        }
      }
      return { success: true, status: 'exists', path: watchPath }
    }

    const nextExtraPaths = [...this.fileIndexSettings.extraPaths, watchPath]
    try {
      await this.watchService.updateFileIndexSettings({ extraPaths: nextExtraPaths })
      this.syncWatchServiceState()
    } catch (error) {
      const report = operationalErrorService.report({
        domain: 'file-index',
        operation: 'add-watch-path',
        error,
        code: 'FILE_INDEX_SETTINGS_PERSIST_FAILED',
        retryable: true,
        userImpact: 'blocked'
      })
      return {
        success: false,
        status: 'error',
        path: resolved,
        errorCode: report.code,
        reportId: report.id
      }
    }

    if (this.services.nativeIndexBridge.ownsNonContentIndex()) {
      void this.services.nativeIndexBridge.syncWatchRootsIfSupported()
      return { success: true, status: 'added', path: watchPath }
    }

    if (this.watchPathsRegistered) {
      try {
        await FileSystemWatcher.addPath(watchPath, resolveWatchDepthForPath(watchPath))
      } catch (error) {
        this.logWarn('Failed to register extra watch path', error, { path: watchPath })
      }
    } else {
      await this.ensureFileSystemWatchers()
    }

    await this.preemptBackgroundIndexing()
    if (!this.isInitializing) {
      void this.requireRuntimeMutationDelegate()
        .scanSource(IndexedSourceScanReasons.ManualRebuild)
        .catch((error) => {
          this.logWarn('Manual indexing failed after adding watch path', error)
        })
    }

    if (isFileTarget) {
      this.logDebug('addWatchPath added and enqueue incremental add', {
        path: resolved,
        watchPath
      })
      this.logInfo('File index addPath added watch path and enqueued incremental add', {
        path: resolved,
        watchPath
      })
      this.enqueueIncrementalUpdate(resolved, 'add', { manual: true })
    }

    return { success: true, status: 'added', path: watchPath }
  }

  /**
   * The stream the progress throttle publishes to. The publisher owns the subscriptions, the
   * replay for a late subscriber and the flush timer, so this only has to admit one.
   */
  public registerProgressStream(context: StreamContext<FileIndexProgressPayload>): void {
    this.progressStream.register(context)
  }

  private scanDirectoryBatchesWithWorker(
    ...args: Parameters<DirectoryBatchStream>
  ): AsyncIterable<ScannedFileInfo[]> {
    return this.services.scanStreamService.scanWithWorker(...args)
  }

  private scanDirectoryBatchesDirectStream(
    ...args: Parameters<DirectoryBatchStream>
  ): AsyncIterable<ScannedFileInfo[]> {
    return streamDirectoryBatchesDirect(...args)
  }

  private async getReconciliationDbFilesByPaths(
    paths: string[],
    options?: FileIndexRunOptions
  ): Promise<FileProviderReconciliationDbRecord[]> {
    if (paths.length === 0) return []
    options?.signal?.throwIfAborted()
    if (!this.dbUtils) throw new Error('FILE_PROVIDER_PERSISTENCE_UNAVAILABLE')
    // Ids feed reconciliation update/delete records — same-home read (2d.3).
    return await this.persistenceRouter.readReconciliationFilesByPaths(this.dbUtils, paths)
  }

  private scheduleIndexing(
    files: FileProviderIndexSchedulerFile[],
    reason: string,
    mutationLeaseId?: string
  ): Promise<IndexedWorkerScheduleResult> {
    if (!this.contentIndexPolicyService.isEnabled() || !this.searchIndex || files.length === 0) {
      return Promise.resolve({ accepted: 0, deferred: 0 })
    }
    if (this.shuttingDown && !this.isInitializing && !mutationLeaseId) {
      return Promise.resolve({ accepted: 0, deferred: 0 })
    }
    return this.enqueueContentIndexing(files, reason, mutationLeaseId)
  }

  /**
   * Marks the dirty enrichment status durably BEFORE the bounded scheduler can
   * defer the batch, then admits what capacity allows. Records the scheduler
   * could not admit (`result.deferred`) stay pending in file_index_progress for
   * the enrichment-resume service; they are never buffered in memory.
   */
  private async enqueueContentIndexing(
    files: FileProviderIndexSchedulerFile[],
    reason: string,
    mutationLeaseId?: string
  ): Promise<IndexedWorkerScheduleResult> {
    if (!(await this.contentIndexPolicyService.checkAdmission())) {
      return { accepted: 0, deferred: files.length }
    }
    try {
      await this.markContentEnrichmentPending(files, mutationLeaseId)
    } catch (error) {
      if (this.contentIndexPolicyService.recordStorageFailure(error)) {
        return { accepted: 0, deferred: files.length }
      }
      throw error
    }
    if (
      !this.contentIndexPolicyService.isAdmissionEnabled() ||
      this.isInitializing ||
      this.maintenanceService.isBaseMutationSliceActive
    ) {
      return { accepted: 0, deferred: files.length }
    }
    if (this.shuttingDown && !this.isInitializing && !mutationLeaseId) {
      return { accepted: 0, deferred: 0 }
    }
    if (!mutationLeaseId) {
      this.services.enrichmentResumeService.resume(reason)
      return { accepted: 0, deferred: files.length }
    }
    return this.indexSchedulerService.schedule(files, reason, mutationLeaseId)
  }

  private async markContentEnrichmentPending(
    files: ReadonlyArray<{ id?: number | null }>,
    mutationLeaseId?: string
  ): Promise<void> {
    const dbUtils = this.dbUtils
    if (!dbUtils) return
    const fileIds = files
      .map((file) => file.id)
      .filter((fileId): fileId is number => typeof fileId === 'number')
    if (fileIds.length === 0) return
    // New files have no progress row and are covered by the resume query's
    // IS NULL branch; this flips any existing non-pending row (including a stale
    // `processing` row from a previous version) back to pending.
    await this.persistenceRouter.runSplitAwareDbWrite('file-index.enrichment.pending', () =>
      dbUtils.markFileEnrichmentPending(fileIds)
    )
    if (mutationLeaseId) {
      this.logDebug('Marked file enrichment pending', {
        count: fileIds.length,
        mutationLeaseId
      })
    }
  }

  private normalizePath(p: string): string {
    // NFC first: comparison keys have to agree with the NFC-normalized paths
    // that scan/watch ingress writes into the index.
    return normalizeWatchPath(normalizeFsPath(p), this.isCaseInsensitiveFs)
  }

  private isWithinWatchRoots(rawPath: string): boolean {
    return Boolean(this.watchService?.ownsWatchPath?.(rawPath))
  }

  /** Current file-source scope; native providers keep their own admission rules. */
  public isSearchPathAdmitted(filePath: string): boolean {
    return this.maintenanceService.isSearchPathAdmitted(filePath)
  }

  /**
   * Single ingress for every non-scan path that reaches the index: watcher
   * events and manual adds both land here, and macOS hands them over
   * decomposed (NFD). Normalizing once here is what lets DB lookups compare
   * like with like — see normalizeFsPath.
   */
  private enqueueIncrementalUpdate(
    rawPath: string,
    action: FileProviderIncrementalAction,
    options?: { manual?: boolean }
  ): void {
    if (this.shuttingDown) return
    this.services.incrementalQueueService.enqueue(normalizeFsPath(rawPath), action, options)
  }

  private async prepareIncrementalFlush(): Promise<boolean> {
    if (this.shuttingDown) return false

    if (!this.dbUtils) {
      this.logWarn('flushIncrementalQueue skipped: dbUtils not ready.')
      return false
    }

    return true
  }

  private async processIncrementalEntries(entries: FileProviderIncrementalEntry[]): Promise<void> {
    let offset = 0
    while (offset < entries.length) {
      const deleting = entries[offset][1].action === 'delete'
      let end = offset + 1
      while (
        end < entries.length &&
        end - offset < FILE_MAINTENANCE_SLICE_SIZE &&
        (entries[end][1].action === 'delete') === deleting
      )
        end += 1
      const chunk = entries.slice(offset, end)
      if (deleting) await this.handleIncrementalDeletes(chunk.map(([, payload]) => payload.rawPath))
      else await this.handleIncrementalAddsOrChanges(chunk as FileProviderIncrementalChangeEntry[])
      offset = end
    }
  }

  private async handleIncrementalDeletes(
    paths: string[],
    options: FileIndexRunOptions = { maintenance: false }
  ): Promise<IndexedWriteDeleteExecutorResult<FileProviderReconciliationDbRecord>> {
    const deleted: FileProviderReconciliationDbRecord[] = []
    for (const chunk of chunkArray(paths, FILE_MAINTENANCE_SLICE_SIZE)) {
      options.signal?.throwIfAborted()
      const records = await this.maintenanceService.findIncrementalDeleteRecords(chunk)
      const result = await this.maintenanceService.deleteFileRecords(records, 'watch', {
        ...options,
        maintenance: false
      })
      deleted.push(...result.deleted)
    }
    return {
      deleted,
      deletedIds: deleted.map((record) => record.id),
      deletedPaths: deleted.map((record) => record.path)
    }
  }

  private async handleIncrementalAddsOrChanges(
    entries: Array<[string, { action: 'add' | 'change'; rawPath: string; manual?: boolean }]>,
    options: { dispatchSideEffects?: boolean } = {}
  ): Promise<void> {
    if (!this.dbUtils) return

    const startedAt = performance.now()
    try {
      const result = await this.services.incrementalWriteService.execute(
        entries as FileProviderIncrementalChangeEntry[],
        options
      )
      if (options.dispatchSideEffects !== false) {
        const records = [...result.inserted, ...result.updated, ...result.refreshed].map((record) =>
          mapFileToIndexedSourceRecord(record, this.id)
        )
        if (records.length > 0) {
          const delegate = this.requireRuntimeMutationDelegate()
          if (result.refreshed.length > 0) {
            await delegate.withMutationLease(async (leaseId) => {
              if (this.contentIndexPolicyService.isEnabled()) {
                await this.markContentEnrichmentPending(result.refreshed, leaseId)
              }
              await delegate.applyBatch({ sourceId: this.id, records, mutationLeaseId: leaseId })
              await this.drainIndexedSourceMutations('mutation', leaseId)
            })
          } else {
            await delegate.applyBatch({ sourceId: this.id, records })
          }
        }
      }
      recordRuntimeWriteSnapshot(this.incrementalPersistSnapshotService, {
        entries: result.inserted.length + result.updated.length,
        reason: 'incremental.add-change',
        durationMs: performance.now() - startedAt,
        metadata: {
          requestedRows: entries.length,
          insertedRows: result.inserted.length,
          updatedRows: result.updated.length,
          unchangedRows: result.unchangedCount,
          manual: result.manual,
          storeBoundary: 'incremental-db-persist'
        }
      })
    } catch (error) {
      recordRuntimeWriteFailureSnapshot(this.incrementalPersistSnapshotService, {
        error,
        reason: 'incremental.add-change',
        entries: entries.length,
        metadata: {
          requestedRows: entries.length,
          storeBoundary: 'incremental-db-persist'
        }
      })
      throw error
    }
  }

  private async insertIncrementalRecords(records: FileInsertRow[]): Promise<FileRow[]> {
    return await this.services.incrementalInsertExecutor.execute(records, {
      dispatchSideEffects: false
    })
  }

  private async buildFileRecord(
    rawPath: string,
    options?: { manualForce?: boolean }
  ): Promise<FileInsertRow | null> {
    try {
      const stats = await fs.lstat(rawPath)
      if (stats.isSymbolicLink() || !stats.isFile()) return null

      const manualForce = options?.manualForce === true
      const name = path.basename(rawPath)
      const extension = path.extname(name).toLowerCase()
      const target = { path: rawPath, name, extension }
      const exclusionReason = manualForce
        ? fileFilterService.getManualIndexExclusionReason(target)
        : !WHITELISTED_EXTENSIONS.has(extension)
          ? 'unsupported-extension'
          : (fileFilterService.getManualIndexExclusionReason(target) ??
            (await getFileTraversalExclusionReason(rawPath, undefined, this.watchPaths)))

      if (exclusionReason) {
        this.logDebug('Skipped incremental file by unified filter', {
          path: rawPath,
          extension,
          reason: exclusionReason,
          manualForce
        })
        return null
      }

      if (manualForce && !WHITELISTED_EXTENSIONS.has(extension)) {
        this.logDebug('Accepted manual incremental file outside automatic whitelist', {
          path: rawPath,
          extension
        })
      }

      const record = {
        path: rawPath,
        name,
        extension,
        size: stats.size,
        mtime: stats.mtime,
        ctime: stats.birthtime ?? stats.ctime,
        lastIndexedAt: new Date(),
        isDir: false,
        type: 'file'
      }
      if (manualForce) return record
      return (await this.maintenanceService.capacity.admit([record]))[0] ?? null
    } catch (error) {
      const err = error as NodeJS.ErrnoException
      if (err?.code !== 'ENOENT') {
        this.logError('Failed to read file metadata', error, { path: rawPath })
      }
      return null
    }
  }

  /**
   * Lightweight cross-table integrity check.
   *
   * When an inconsistency is detected (e.g. FTS5 was dropped/emptied but
   * files table still has data), we only:
   *   1. Clear scan_progress  — forces the normal worker-based scan pipeline
   *      to do a full re-scan and naturally re-index everything into FTS5.
   *   2. Clear stale FTS5/keyword_mappings entries for this provider so the
   *      re-scan starts from a clean slate.
   *
   * This avoids doing a heavy rebuild on the main thread which
   * previously caused the app to freeze.
   */
  private async runIntegrityCheck(
    db: LibSQLDatabase<typeof schema>,
    mutationLeaseId?: string
  ): Promise<FileProviderIntegritySnapshot> {
    const snapshot = await this.services.integrityService.check(db, {
      repair: false,
      mutationLeaseId
    })
    this.lastIntegritySnapshot = snapshot
    return snapshot
  }

  private async _initialize(options?: FileIndexRunOptions): Promise<FileIndexSyncStats> {
    options?.signal?.throwIfAborted()
    const initStart = performance.now()
    const stats = createFileIndexSyncStats()
    this.logDebug('Starting index process')
    if (!this.dbUtils) return stats

    // Integrity compares FTS rows (worker home) against files rows — both
    // counts must come from the SAME home or the check flags phantom
    // inconsistencies (primary's stale file rows vs the search file's index).
    const db = this.dbUtils.getFileIndexReadDb()
    // file_index_progress 表由数据库迁移自动创建，无需手动创建
    const excludePathsSet = this.databaseFilePath ? new Set([this.databaseFilePath]) : undefined

    // If FTS5 table was recreated (schema migration), clear scan_progress
    // so all watch paths go through full scan and content gets re-indexed.
    if (this.searchIndex?.didMigrate) {
      this.logInfo('FTS5 table was migrated — clearing scan_progress for full re-index')
      await this.resetIndexedSourceRuntimeState({
        sourceId: this.id,
        reason: IndexedSourceResetReasons.SchemaMigration,
        clearSearchIndex: false,
        clearScanProgress: true
      })
    }

    // --- Cross-table integrity check ---
    // Detects inconsistencies between files table, FTS5 index, keyword_mappings,
    // and scan_progress. These can arise from interrupted migrations, crashes,
    // or previous schema changes that dropped the FTS5 table.
    if (this.searchIndex) {
      const integrity = await this.runIntegrityCheck(db, options?.mutationLeaseId)
      if (integrity.needsRebuild) {
        await this.resetIndexedSourceRuntimeState({
          sourceId: this.id,
          reason: IndexedSourceResetReasons.IntegrityRepair,
          clearSearchIndex: false,
          clearScanProgress: true
        })
      }
    }
    // Yield after heavy integrity check queries
    await yieldToEventLoop()
    options?.signal?.throwIfAborted()

    // --- 1. Index Cleanup (FR-IX-4) ---
    if (
      options?.maintenance !== false &&
      !(await this.maintenanceService.replayPendingFileDeletionCommits({
        ...options,
        maintenanceDeadlineAt: performance.now() + FILE_MAINTENANCE_ROUND_BUDGET_MS
      }))
    ) {
      stats.pending = true
      this.maintenanceService.scheduleFileMaintenance()
      this.services.progressState.emit('idle', 0, 0)
      return stats
    }
    const cleanupResult = await this.maintenanceService.runConfigurationCleanup(options)
    stats.deleted += cleanupResult.deletedCount
    stats.pending = !cleanupResult.done
    if (!cleanupResult.done) this.maintenanceService.scheduleFileMaintenance()
    options?.signal?.throwIfAborted()

    // --- 2. Determine Scan Strategy (FR-IX-3: Resumable Indexing) ---
    const { newPathsToScan, reconciliationPaths } = await this.services.scanStrategyService.resolve(
      this.watchPaths
    )
    options?.signal?.throwIfAborted()
    const completedScanProgressPaths = new Set<string>()
    const fullScanCheckpointsToClear = new Map<string, string[]>()

    // --- 3. Full Scan for New Paths ---
    if (newPathsToScan.length > 0) {
      const fullScanResult = await this.services.fullScanRunService.execute(
        newPathsToScan,
        options,
        {
          excludePathsSet
        }
      )
      stats.added += fullScanResult.added
      if (fullScanResult.completedPaths.length < newPathsToScan.length) stats.pending = true
      for (const scannedPath of fullScanResult.completedPaths) {
        completedScanProgressPaths.add(scannedPath)
      }
      for (const [rootPath, children] of fullScanResult.checkpointsToClear) {
        fullScanCheckpointsToClear.set(rootPath, children)
      }
    }
    options?.signal?.throwIfAborted()

    // --- 4. Reconciliation Scan for Existing Paths (FR-IX-2) ---
    if (reconciliationPaths.length > 0) {
      const reconciliationResult = await this.services.reconciliationRunService.execute(
        reconciliationPaths,
        options,
        {
          excludePathsSet
        }
      )
      stats.added += reconciliationResult.added
      stats.changed += reconciliationResult.changed
      stats.deleted += reconciliationResult.deleted
      stats.skipped += reconciliationResult.skipped
      if (reconciliationResult.completedPaths.length < reconciliationPaths.length)
        stats.pending = true
      for (const reconciledPath of reconciliationResult.completedPaths) {
        completedScanProgressPaths.add(reconciledPath)
      }
    }
    options?.signal?.throwIfAborted()

    if (completedScanProgressPaths.size > 0) {
      const scanTime = new Date()
      await this.services.scanProgressService.upsertCompletedPaths(
        Array.from(completedScanProgressPaths),
        scanTime.toISOString(),
        'scan-progress.upsert'
      )
      // Only once the root's own record exists: a root that is both unrecorded and stripped of
      // its child checkpoints would be rescanned from zero on the next boot.
      for (const [rootPath, children] of fullScanCheckpointsToClear) {
        if (!completedScanProgressPaths.has(rootPath)) continue
        await this.services.fullScanCheckpointService.clearRootCheckpoints(children)
      }
    }

    this.services.progressState.emit(
      stats.pending ? 'idle' : 'completed',
      stats.pending ? 0 : 1,
      stats.pending ? 0 : 1
    )
    this.logInfo(
      stats.pending ? 'Index round paused with durable remaining work' : 'Index process complete',
      {
        duration: formatDuration(performance.now() - initStart)
      }
    )

    // Schedule deferred thumbnail generation (low-priority, non-blocking)
    void this.assetService.generateMissingThumbnails()
    return stats
  }

  private async _processFileUpdates(
    filesToUpdate: FileUpdateRecord[],
    chunkSize = 10
  ): Promise<FileRow[]> {
    if (!this.dbUtils) return []
    const currentGeneration = this.persistenceRouter.getPortGeneration()
    const boundRecords = filesToUpdate.map((record) =>
      record.portGeneration === undefined
        ? { ...record, portGeneration: currentGeneration }
        : record
    )
    return await this.services.fileUpdateExecutor.execute(boundRecords, chunkSize, {
      dispatchSideEffects: false
    })
  }

  public async getIndexingProgress(paths?: string[]): Promise<FileProviderIndexingProgressResult> {
    return this.services.indexingProgressService.getIndexingProgress(paths)
  }

  public async getWorkerStatusSnapshot(): Promise<FileProviderWorkerStatusSnapshot> {
    return this.services.workerStatusService.getSnapshot(async () => {
      const persistenceStatus = await this.persistenceRouter.getPortStatus()
      return [
        await this.fileScanWorker.getStatus(),
        await this.fileIndexWorker.getStatus(),
        await this.reconcileWorker.getStatus(),
        ...(await Promise.all(this.assetService.getWorkerStatuses())),
        ...(persistenceStatus ? [persistenceStatus] : [])
      ]
    })
  }

  /** Numeric, content-free backlog diagnostics; see {@link FileProviderIndexBacklogSnapshot}. */
  public getIndexBacklogSnapshot(): FileProviderIndexBacklogSnapshot {
    return {
      scheduler: this.indexSchedulerService.getSnapshot(),
      buffer: this.indexRuntimeService.getBufferSnapshot()
    }
  }

  public isSearchIndexWorkerBusy(mutationLeaseId?: string): boolean {
    if (mutationLeaseId !== undefined) {
      if (this.indexSchedulerService.hasPendingWork(mutationLeaseId)) return true
      if (this.indexRuntimeService.isMutationLeaseDetached(mutationLeaseId)) return false
      for (const result of this.pendingIndexWorkerResults.values()) {
        if (result.mutationLeaseId === mutationLeaseId) return true
      }
      for (const result of this.inflightIndexWorkerResults.values()) {
        if (result.mutationLeaseId === mutationLeaseId) return true
      }
      return false
    }
    return (
      this.indexSchedulerService.hasPendingWork() ||
      this.fileIndexWorker.hasPendingWork() ||
      this.pendingIndexWorkerResults.size > 0 ||
      this.inflightIndexWorkerResults.size > 0 ||
      this.persistenceRouter.hasPendingWork()
    )
  }

  private async waitForSearchIndexDrain(reason: string, mutationLeaseId?: string): Promise<void> {
    const timeoutMs = this.indexSchedulerService.getDrainTimeoutMs(mutationLeaseId !== undefined)
    const deadline = Date.now() + timeoutMs
    await this.indexSchedulerService.drain(Math.max(1, deadline - Date.now()), mutationLeaseId)

    while (true) {
      // Do not await a foreign publication while holding this source's gate.
      if (mutationLeaseId !== undefined && !this.isSearchIndexWorkerBusy(mutationLeaseId)) return
      this.indexRuntimeService.scheduleFlush(0, 'source-drain')
      if (!this.isSearchIndexWorkerBusy(mutationLeaseId)) {
        if (mutationLeaseId === undefined) {
          await this.persistenceRouter.drainPort(Math.max(1, deadline - Date.now()))
        }
        return
      }
      if (Date.now() >= deadline) break
      await new Promise<void>((resolve) => setTimeout(resolve, FILE_INDEX_SEARCH_DRAIN_INTERVAL_MS))
    }

    this.logWarn('Search index drain timed out after indexed-source scan', undefined, {
      reason,
      timeoutMs,
      busy: this.isSearchIndexWorkerBusy(mutationLeaseId),
      mutationLeaseId
    })
    throw new Error(`file-index-search-drain-timeout:${reason}`)
  }

  /**
   * Deferred semantic recall entry point used by the search engine after first results render.
   * Returns brand-new semantically-related items only (ids in `excludeIds` are filtered out),
   * so the caller can append them to the active session without duplicates.
   */
  public async semanticRecall(
    query: TuffQuery,
    excludeIds: Set<string>,
    signal: AbortSignal
  ): Promise<TuffItem[]> {
    if (!this.embeddingService) return []
    return this.services.searchResultService.semanticRecall(query, excludeIds, signal)
  }

  public hasSearchFilters(rawText: string): boolean {
    return this.services.searchResultService.hasFilters(rawText)
  }

  public isFastReady(): boolean {
    return this.services.nativeIndexBridge.isActive()
  }

  onSearch(query: TuffQuery, signal: AbortSignal): Promise<TuffSearchResult> {
    return this.services.nativeIndexBridge.searchOrFallback(query, signal, (q, s) =>
      this.services.searchResultService.search(q, s)
    )
  }

  onExecute(args: IExecuteArgs): Promise<IProviderActivate | null> {
    return executeIndexedFile(args, fileProviderLog)
  }
}

export const fileProvider = new FileProvider()
