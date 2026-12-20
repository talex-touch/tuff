import fs from 'node:fs/promises'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import type { OpenerInfo } from '@talex-touch/utils'
import { StorageList } from '@talex-touch/utils'
import { runAdaptiveTaskQueue } from '@talex-touch/utils/common/utils'
import type {
  IndexedSourceRecordBatch,
  IndexedSourceResetRequest,
  IndexedSourceResetResult,
  IndexedWorkerScheduleResult,
  IndexedWriteDeleteExecutorResult
} from '@talex-touch/utils/search'
import {
  IndexedWriteFlushSnapshotService,
  IndexedWriteInsertExecutorService,
  IndexedWriteUpdateExecutorService
} from '@talex-touch/utils/search'
import type { DbUtils } from '../../../../../db/utils'
import { appTaskGate } from '../../../../../service/app-task-gate'
import { iconService } from '../../../../../service/icon-service'
import { formatDuration } from '../../../../../utils/logger'
import { enterPerfContext } from '../../../../../utils/perf-context'
import { getMainConfig, saveMainConfig } from '../../../../storage'
import { AdaptiveBatchScheduler } from '../../../search-engine/adaptive-batch-scheduler'
import { waitForIndexMaintenanceIdle } from '../../../search-engine/search-activity'
import type { SearchIndexService } from '../../../search-engine/search-index-service'
import type { UpsertFileRecord } from '../../../search-engine/search-index-writer'
import type { EmbeddingService } from '../embedding-service'
import { sanitizeIndexedFileExtensions } from '../file-asset-bridge'
import type {
  FileIndexedSourceRuntimeMutationDelegate,
  FileIndexRunOptions,
  FileProviderRuntimeWriteSnapshot,
  FileUpdateRecord
} from '../file-provider-index-contracts'
import { FILE_CONTENT_INDEX_POLICY_VERSION, type FileIndexSettings } from '../types'
import { getScanChildExclusionReason } from '../utils'
import {
  FileIndexWorkerClient,
  type IndexWorkerFileResult
} from '../workers/file-index-worker-client'
import { FileReconcileWorkerClient } from '../workers/file-reconcile-worker-client'
import { FileScanWorkerClient } from '../workers/file-scan-worker-client'
import { ThumbnailWorkerClient } from '../workers/thumbnail-worker-client'
import type { FileInsertRow, FilePersistenceRouter, FileRow } from './file-persistence-router'
import { FileProviderAssetService } from './file-provider-asset-service'
import { sleepWithAbort, yieldToEventLoop } from './file-provider-async-utils'
import { FileProviderBootPassService } from './file-provider-boot-pass-service'
import {
  createDatabaseContentCapacityService,
  type ContentCapacityDatabaseSource
} from './file-provider-content-capacity-service'
import { FileProviderContentIndexPolicyService } from './file-provider-content-index-policy-service'
import { EmbeddingBatchCoordinator } from './embedding-batch-coordinator'
import { FileProviderEmbeddingIndexService } from './file-provider-embedding-index-service'
import { FileProviderEnrichmentResumeService } from './file-provider-enrichment-resume-service'
import {
  FileProviderFullScanCheckpointService,
  listScanChildDirectories
} from './file-provider-full-scan-checkpoint-service'
import {
  FileProviderFullScanInsertService,
  type FileProviderFullScanPersistResult
} from './file-provider-full-scan-insert-service'
import { FileProviderFullScanRunService } from './file-provider-full-scan-run-service'
import {
  FileProviderIncrementalQueueService,
  type FileProviderIncrementalEntry
} from './file-provider-incremental-queue-service'
import { FileProviderIncrementalWritePlannerService } from './file-provider-incremental-write-planner-service'
import { FileProviderIncrementalWriteService } from './file-provider-incremental-write-service'
import { FileProviderIndexRowStore } from './file-provider-index-row-store'
import { FileProviderIndexRuntimeService } from './file-provider-index-runtime-service'
import {
  FileProviderIndexSchedulerService,
  type FileProviderIndexSchedulerFile
} from './file-provider-index-scheduler-service'
import { FileProviderIndexingProgressService } from './file-provider-indexing-progress-service'
import { FileProviderIntegrityService } from './file-provider-integrity-service'
import { FileProviderMaintenanceService } from './file-provider-maintenance-service'
import {
  FileProviderNativeBridge,
  validateDeferredWorkerEntries
} from './file-provider-native-index-service'
import { FileProviderOpenerService } from './file-provider-opener-service'
import { getWatchDepthForPath as resolveWatchDepthForPath } from './file-provider-path-service'
import {
  FileProviderProgressStateService,
  FileProviderProgressStreamPublisher
} from './file-provider-progress-stream-service'
import { FileProviderReconciliationDiffService } from './file-provider-reconciliation-diff-service'
import { FileProviderReconciliationInsertService } from './file-provider-reconciliation-insert-service'
import {
  FileProviderReconciliationRunService,
  getReconciliationFileRecordsPage,
  type FileProviderReconciliationDbRecord
} from './file-provider-reconciliation-run-service'
import { FileProviderReconciliationUpdateService } from './file-provider-reconciliation-update-service'
import { mapFileToIndexedSourceRecord, toFileTimestamp } from './file-provider-record-mapper'
import { FileProviderRuntimeResetService } from './file-provider-runtime-reset-service'
import { FileProviderScanProgressService } from './file-provider-scan-progress-service'
import { FileProviderScanStrategyService } from './file-provider-scan-strategy-service'
import {
  FileProviderScanStreamService,
  type DirectoryBatchStream
} from './file-provider-scan-stream-service'
import { FileProviderSearchItemService } from './file-provider-search-item-service'
import { FileProviderSearchResultService } from './file-provider-search-result-service'
import {
  FileProviderSubtreePersistService,
  readFileRowsByPath
} from './file-provider-subtree-persist-service'
import { FileProviderWatchService } from './file-provider-watch-service'
import { FileProviderWatchSubtreeReconcileService } from './file-provider-watch-subtree-reconcile-service'
import { FileProviderWorkerStatusService } from './file-provider-worker-status-service'

export interface FileProviderServiceContainerDeps {
  sourceId: string
  providerName: string
  providerType: 'file'
  baseWatchPaths: string[]
  timestampToleranceMs: number
  enableFileIconExtraction: boolean
  emptyOpenerLogo: string
  iconWriteMaxQueue: number
  persistenceRouter: FilePersistenceRouter
  getDbUtils: () => DbUtils | null
  getSearchIndex: () => SearchIndexService | null
  getEmbeddingService: () => EmbeddingService | null
  getDatabaseFilePath: () => string | null
  getWatchPaths: () => string[]
  getFileIndexSettings: () => FileIndexSettings
  getContentCapacityDatabaseSource: () => ContentCapacityDatabaseSource | null | undefined
  getPendingIndexWorkerResults: () => Map<number, IndexWorkerFileResult>
  getInflightIndexWorkerResults: () => Map<number, IndexWorkerFileResult>
  isShuttingDown: () => boolean
  isInitializing: () => boolean
  isRuntimeMutationDelegateReady: () => boolean
  clearIndexFullFailure: () => void
  requireRuntimeMutationDelegate: () => FileIndexedSourceRuntimeMutationDelegate
  normalizePath: (rawPath: string) => string
  isWithinWatchRoots: (rawPath: string) => boolean
  isSearchPathAdmitted: (filePath: string) => boolean
  isIndexWorkerMutationLeaseCancelled: (mutationLeaseId?: string) => boolean
  countSearchIndexByProvider: (
    providerId: string,
    reason: string,
    mutationLeaseId?: string
  ) => Promise<number>
  resetFileIndexRuntimeStateViaIndexedRuntime: (
    request: IndexedSourceResetRequest
  ) => Promise<IndexedSourceResetResult>
  syncWatchServiceState: () => void
  ensureFileSystemWatchers: () => Promise<void>
  runAutoIndexing: () => Promise<boolean>
  prepareIncrementalFlush: () => Promise<boolean>
  processIncrementalEntries: (entries: FileProviderIncrementalEntry[]) => Promise<void>
  handleIncrementalDeletes: (
    paths: string[],
    options?: FileIndexRunOptions
  ) => Promise<IndexedWriteDeleteExecutorResult<FileProviderReconciliationDbRecord>>
  handleIncrementalAddsOrChanges: (
    entries: Array<[string, { action: 'add' | 'change'; rawPath: string; manual?: boolean }]>,
    options?: { dispatchSideEffects?: boolean }
  ) => Promise<void>
  insertIncrementalRecords: (records: FileInsertRow[]) => Promise<FileRow[]>
  processFileUpdates: (records: FileUpdateRecord[], chunkSize?: number) => Promise<FileRow[]>
  buildFileRecord: (
    rawPath: string,
    options?: { manualForce?: boolean }
  ) => Promise<FileInsertRow | null>
  scanDirectoryBatchesWithWorker: DirectoryBatchStream
  scanDirectoryBatchesDirectStream: DirectoryBatchStream
  getReconciliationDbFilesByPaths: (
    paths: string[],
    options?: FileIndexRunOptions
  ) => Promise<FileProviderReconciliationDbRecord[]>
  persistAndPublishFullScanBatch: (
    records: UpsertFileRecord[],
    options?: FileIndexRunOptions
  ) => Promise<FileProviderFullScanPersistResult>
  persistReconciledUpdates: (
    records: FileUpdateRecord[],
    options?: FileIndexRunOptions
  ) => Promise<{ updatedCount: number }>
  emitCommittedScanProgress: (
    committedRecordCount: number,
    options?: FileIndexRunOptions,
    cursor?: string
  ) => Promise<void>
  emitIndexedSourceRecordBatchFromBatch: (
    batch: IndexedSourceRecordBatch,
    options?: FileIndexRunOptions
  ) => Promise<void>
  scheduleIndexing: (
    files: FileProviderIndexSchedulerFile[],
    reason: string,
    mutationLeaseId?: string
  ) => Promise<IndexedWorkerScheduleResult>
  waitForSearchIndexDrain: (reason: string, mutationLeaseId?: string) => Promise<void>
  clearContentIndexingDataWithLease: () => Promise<void>
  publishCommittedWorkerRecords: (entries: IndexWorkerFileResult[]) => Promise<number>
  markContentEnrichmentPending?: (files: Array<{ id: number }>) => Promise<void>
  logInfo: (message: string, meta?: Record<string, unknown>) => void
  logDebug: (message: string, meta?: Record<string, unknown>) => void
  logWarn: (message: string, error?: unknown, meta?: Record<string, unknown>) => void
  logError: (message: string, error?: unknown, meta?: Record<string, unknown>) => void
}

export interface FileProviderServices {
  flushBatchScheduler: AdaptiveBatchScheduler
  upsertBatchScheduler: AdaptiveBatchScheduler
  progressStream: FileProviderProgressStreamPublisher
  progressState: FileProviderProgressStateService
  fileScanWorker: FileScanWorkerClient
  reconcileWorker: FileReconcileWorkerClient
  scanStreamService: FileProviderScanStreamService
  indexRowStore: FileProviderIndexRowStore
  thumbnailWorker: ThumbnailWorkerClient
  workerStatusService: FileProviderWorkerStatusService
  incrementalPersistSnapshotService: IndexedWriteFlushSnapshotService<FileProviderRuntimeWriteSnapshot>
  ftsWriteSnapshotService: IndexedWriteFlushSnapshotService<FileProviderRuntimeWriteSnapshot>
  ftsDeleteSnapshotService: IndexedWriteFlushSnapshotService<FileProviderRuntimeWriteSnapshot>
  embeddingBatchCoordinator: EmbeddingBatchCoordinator
  embeddingIndexService: FileProviderEmbeddingIndexService
  maintenanceService: FileProviderMaintenanceService
  bootPassService: FileProviderBootPassService
  watchService: FileProviderWatchService
  assetService: FileProviderAssetService
  openerService: FileProviderOpenerService
  runtimeResetService: FileProviderRuntimeResetService
  integrityService: FileProviderIntegrityService
  scanProgressService: FileProviderScanProgressService
  scanStrategyService: FileProviderScanStrategyService
  incrementalQueueService: FileProviderIncrementalQueueService
  incrementalWritePlanner: FileProviderIncrementalWritePlannerService
  incrementalWriteService: FileProviderIncrementalWriteService<
    FileInsertRow,
    FileRow,
    FileRow,
    FileRow
  >
  subtreePersistService: FileProviderSubtreePersistService
  watchSubtreeReconcileService: FileProviderWatchSubtreeReconcileService
  indexingProgressService: FileProviderIndexingProgressService
  fileUpdateExecutor: IndexedWriteUpdateExecutorService<FileUpdateRecord, FileRow>
  incrementalInsertExecutor: IndexedWriteInsertExecutorService<FileInsertRow, FileRow>
  fullScanCheckpointService: FileProviderFullScanCheckpointService
  fullScanRunService: FileProviderFullScanRunService<FileIndexRunOptions | undefined>
  fullScanInsertService: FileProviderFullScanInsertService<FileIndexRunOptions | undefined>
  reconciliationDiffService: FileProviderReconciliationDiffService
  reconciliationUpdateService: FileProviderReconciliationUpdateService<
    FileUpdateRecord,
    FileIndexRunOptions | undefined
  >
  reconciliationInsertService: FileProviderReconciliationInsertService<
    FileIndexRunOptions | undefined
  >
  reconciliationRunService: FileProviderReconciliationRunService<FileIndexRunOptions | undefined>
  indexSchedulerService: FileProviderIndexSchedulerService
  enrichmentResumeService: FileProviderEnrichmentResumeService
  contentIndexPolicyService: FileProviderContentIndexPolicyService
  indexRuntimeService: FileProviderIndexRuntimeService
  fileIndexWorker: FileIndexWorkerClient
  searchItemService: FileProviderSearchItemService
  searchResultService: FileProviderSearchResultService
  nativeIndexBridge: FileProviderNativeBridge
}

/**
 * Dependency-injection factory that constructs and wires every sub-service owned by
 * `FileProvider` in the exact original initialization order.
 *
 * Cross-service callbacks resolve targets dynamically through the returned `services`
 * container so runtime or test overrides on `FileProvider` remain visible across the graph.
 */
export function createFileProviderServices(
  deps: FileProviderServiceContainerDeps
): FileProviderServices {
  const { persistenceRouter } = deps
  const services = {} as FileProviderServices

  // AIMD adaptive batch schedulers — persist across flushes and full scans.
  services.flushBatchScheduler = new AdaptiveBatchScheduler({
    initialSize: 50,
    maxSize: 200,
    targetMs: 120,
    minSize: 10,
    ssthresh: 100
  })
  services.upsertBatchScheduler = new AdaptiveBatchScheduler({
    initialSize: 250,
    maxSize: 500,
    targetMs: 150,
    minSize: 20,
    ssthresh: 250
  })

  services.progressStream = new FileProviderProgressStreamPublisher()
  services.progressState = new FileProviderProgressStateService(services.progressStream)
  services.fileScanWorker = new FileScanWorkerClient()
  services.reconcileWorker = new FileReconcileWorkerClient()
  services.scanStreamService = new FileProviderScanStreamService({
    scanBatches: (...args) => services.fileScanWorker.scanBatches(...args),
    waitForIdle: () => appTaskGate.waitForIdle(),
    scanDirect: (...args) => deps.scanDirectoryBatchesDirectStream(...args),
    logInfo: (message, meta) => deps.logInfo(message, meta),
    logWarn: (message, error, meta) => deps.logWarn(message, error, meta)
  })
  services.indexRowStore = new FileProviderIndexRowStore({
    sourceId: deps.sourceId,
    getDbUtils: () => deps.getDbUtils(),
    isSearchSplitEnabled: () => persistenceRouter.isSearchSplitEnabled(),
    ensurePortReady: (reason) => persistenceRouter.ensurePortReady(reason),
    getPort: () => persistenceRouter.requirePort(),
    acquireReadyPort: (reason, expectedGeneration) =>
      persistenceRouter.acquireReadyPort(reason, expectedGeneration),
    execSearchIndexWrite: (statements, mode) =>
      persistenceRouter.execSearchIndexWrite(statements, mode),
    logDebug: (message, meta) => deps.logDebug(message, meta)
  })
  services.thumbnailWorker = new ThumbnailWorkerClient()
  services.workerStatusService = new FileProviderWorkerStatusService()
  services.incrementalPersistSnapshotService =
    new IndexedWriteFlushSnapshotService<FileProviderRuntimeWriteSnapshot>()
  services.ftsWriteSnapshotService =
    new IndexedWriteFlushSnapshotService<FileProviderRuntimeWriteSnapshot>()
  services.ftsDeleteSnapshotService =
    new IndexedWriteFlushSnapshotService<FileProviderRuntimeWriteSnapshot>()
  services.embeddingIndexService = new FileProviderEmbeddingIndexService({
    checkContentCapacity: () => services.contentIndexPolicyService.checkAdmission(),
    isPathAdmitted: (filePath) => deps.isSearchPathAdmitted(filePath),
    getEmbeddingService: () => deps.getEmbeddingService() ?? null,
    logDebug: (message, meta) => deps.logDebug(message, meta)
  })
  services.embeddingBatchCoordinator = new EmbeddingBatchCoordinator({
    isEnabled: () => services.contentIndexPolicyService.isEnabled(),
    isShuttingDown: () => deps.isShuttingDown(),
    indexEmbeddings: (entries) => services.embeddingIndexService.indexCommittedEntries(entries),
    onRetryFileIds: (fileIds) =>
      deps.markContentEnrichmentPending
        ? deps.markContentEnrichmentPending(fileIds.map((id) => ({ id })))
        : Promise.resolve(),
    recordStorageFailure: (error) => services.contentIndexPolicyService.recordStorageFailure(error),
    logDebug: (message, meta) => deps.logDebug(message, meta)
  })
  services.maintenanceService = new FileProviderMaintenanceService({
    sourceId: deps.sourceId,
    getDbUtils: () => deps.getDbUtils(),
    getSearchIndex: () => deps.getSearchIndex(),
    getFilePersistencePort: () => persistenceRouter.requirePort(),
    getRuntimeMutationDelegate: () => deps.requireRuntimeMutationDelegate(),
    isSplitEnabled: () => persistenceRouter.isSearchSplitEnabled(),
    isShuttingDown: () => deps.isShuttingDown(),
    isInitializing: () => deps.isInitializing(),
    isWithinWatchRoots: (filePath) => deps.isWithinWatchRoots(filePath),
    normalizePath: (filePath) => deps.normalizePath(filePath),
    mapRecord: (record) => mapFileToIndexedSourceRecord(record, deps.sourceId),
    onBaseCommitReady: () => services.enrichmentResumeService.resume('base-maintenance-commit'),
    onCapacityEvicted: () => {
      deps.clearIndexFullFailure()
      void services.contentIndexPolicyService.notifyIndexSpaceFreed()
      void deps.runAutoIndexing()
    },
    onIndexSpaceFreed: () => void services.contentIndexPolicyService.notifyIndexSpaceFreed(),
    emitCleanupProgress: (current, total) => {
      if (deps.isInitializing()) {
        services.progressState.emit('cleanup', current, total)
      }
    },
    logInfo: (message, metadata) => deps.logInfo(message, metadata),
    logDebug: (message, metadata) => deps.logDebug(message, metadata),
    logWarn: (message, error, metadata) => deps.logWarn(message, error, metadata)
  })
  services.bootPassService = new FileProviderBootPassService({
    sourceId: deps.sourceId,
    getDbUtils: () => deps.getDbUtils(),
    isShuttingDown: () => deps.isShuttingDown(),
    isSearchSplitEnabled: () => persistenceRouter.isSearchSplitEnabled(),
    isNativeNonContentMode: () => Boolean(services.nativeIndexBridge?.ownsNonContentIndex()),
    isRuntimeReady: () => Boolean(deps.getDbUtils() && deps.isRuntimeMutationDelegateReady()),
    getRuntimeMutationDelegate: () => deps.requireRuntimeMutationDelegate(),
    getMaintenance: () => services.maintenanceService,
    runLegacyIconMigration: () => services.assetService.runLegacyIconMigration(),
    getEmbeddingService: () => deps.getEmbeddingService(),
    onStaleEmbeddingsRequeued: (reason) => services.enrichmentResumeService.resume(reason),
    getWatchPaths: () => deps.getWatchPaths(),
    countIndexedRows: (reason) => deps.countSearchIndexByProvider(deps.sourceId, reason),
    mapRecord: (row) => mapFileToIndexedSourceRecord(row, deps.sourceId),
    emitRecordBatch: (batch) => deps.emitIndexedSourceRecordBatchFromBatch(batch),
    logInfo: (message, meta) => deps.logInfo(message, meta),
    logDebug: (message, meta) => deps.logDebug(message, meta),
    logWarn: (message, error, meta) => deps.logWarn(message, error, meta)
  })

  services.watchService = new FileProviderWatchService({
    baseWatchPaths: deps.baseWatchPaths,
    getDbUtils: () => deps.getDbUtils(),
    getWatchDepthForPath: resolveWatchDepthForPath,
    normalizePath: (rawPath) => deps.normalizePath(rawPath),
    runAutoIndexing: () => deps.runAutoIndexing(),
    logDebug: (message, meta) => deps.logDebug(message, meta),
    logWarn: (message, error, meta) => deps.logWarn(message, error, meta),
    logError: (message, error, meta) => deps.logError(message, error, meta),
    // Resolved per call via FilePersistenceRouter so failed-files cleanup targets the same home.
    isSearchSplitEnabled: () => persistenceRouter.isSearchSplitEnabled(),
    execSearchIndexWrite: (statements, mode) =>
      persistenceRouter.execSearchIndexWrite(statements, mode),
    isNativeNonContentMode: () => Boolean(services.nativeIndexBridge?.ownsNonContentIndex())
  })
  services.assetService = new FileProviderAssetService({
    getDbUtils: () => deps.getDbUtils(),
    withDbWrite: (label, operation) => persistenceRouter.runSplitAwareDbWrite(label, operation),
    waitForWriteCapacity: (maxQueued, label) =>
      persistenceRouter.waitForCacheWriteCapacity(maxQueued, label),
    waitForIdle: async () => {
      await appTaskGate.waitForIdle()
    },
    yieldToEventLoop,
    toTimestamp: toFileTimestamp,
    logDebug: (message, meta) => deps.logDebug(message, meta),
    logWarn: (message, error, meta) => deps.logWarn(message, error, meta),
    iconService,
    thumbnailWorker: services.thumbnailWorker,
    enableIconExtraction: deps.enableFileIconExtraction,
    iconWriteMaxQueue: deps.iconWriteMaxQueue
  })
  services.openerService = new FileProviderOpenerService({
    emptyLogo: deps.emptyOpenerLogo,
    enableFileIconExtraction: deps.enableFileIconExtraction,
    getDbUtils: () => deps.getDbUtils(),
    withDbWrite: (label, operation) => persistenceRouter.schedulePrimaryDbWrite(label, operation),
    getStoredOpeners: () => {
      const raw = getMainConfig(StorageList.OPENERS) as unknown
      return raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, OpenerInfo>)
        : {}
    },
    saveStoredOpeners: (next) => saveMainConfig(StorageList.OPENERS, next),
    getFileIconPath: (filePath) => iconService.getFileIconPath(filePath),
    logWarn: (message, error, meta) => deps.logWarn(message, error, meta),
    logError: (message, error, meta) => deps.logError(message, error, meta)
  })
  services.runtimeResetService = new FileProviderRuntimeResetService({
    sourceId: deps.sourceId,
    getDbUtils: () => deps.getDbUtils(),
    normalizePath: (rawPath) => deps.normalizePath(rawPath),
    getScanProgressPaths: () => [...deps.getWatchPaths()],
    withDbWrite: (label, operation) =>
      persistenceRouter.schedulePrimaryDbWrite(label, operation, {
        priority: 'interactive',
        dropPolicy: 'none'
      }),
    logInfo: (message, meta) => deps.logInfo(message, meta),
    isSearchSplitEnabled: () => persistenceRouter.isSearchSplitEnabled(),
    execSearchIndexWrite: (statements, mode) =>
      persistenceRouter.execSearchIndexWrite(statements, mode)
  })
  services.integrityService = new FileProviderIntegrityService({
    sourceId: deps.sourceId,
    countSearchIndexByProvider: (providerId, reason, mutationLeaseId) =>
      deps.countSearchIndexByProvider(providerId, reason, mutationLeaseId),
    resetRuntimeState: async (request) => {
      return await deps.resetFileIndexRuntimeStateViaIndexedRuntime({
        sourceId: deps.sourceId,
        reason: request.reason,
        clearSearchIndex: request.clearSearchIndex,
        clearScanProgress: request.clearScanProgress
      })
    },
    logInfo: (message, meta) => deps.logInfo(message, meta),
    cleanupSource: async (sourceId, mutationLeaseId) =>
      await deps.requireRuntimeMutationDelegate().cleanupSource(sourceId, mutationLeaseId)
  })
  services.scanProgressService = new FileProviderScanProgressService({
    getDbUtils: () => deps.getDbUtils(),
    normalizePath: (rawPath) => deps.normalizePath(rawPath),
    ensureSearchIndexWorkerReady: (reason) => persistenceRouter.ensurePortReady(reason),
    getSearchIndexWorker: () => persistenceRouter.requirePort(),
    isSearchSplitEnabled: () => persistenceRouter.isSearchSplitEnabled(),
    execSearchIndexWrite: (statements, mode) =>
      persistenceRouter.execSearchIndexWrite(statements, mode)
  })
  services.scanStrategyService = new FileProviderScanStrategyService({
    getCompletedPaths: (watchPaths) => services.scanProgressService.getCompletedPaths(watchPaths),
    normalizePath: (rawPath) => deps.normalizePath(rawPath),
    yieldAfterRead: yieldToEventLoop,
    now: () => performance.now(),
    formatDuration,
    logDebug: (message, meta) => deps.logDebug(message, meta),
    logInfo: (message, meta) => deps.logInfo(message, meta)
  })
  services.incrementalQueueService = new FileProviderIncrementalQueueService({
    normalizePath: (rawPath) => deps.normalizePath(rawPath),
    isWithinWatchRoots: (rawPath) => deps.isWithinWatchRoots(rawPath),
    prepareFlush: () => deps.prepareIncrementalFlush(),
    processEntries: (entries) => deps.processIncrementalEntries(entries),
    logError: (message, error, meta) => deps.logError(message, error, meta)
  })
  services.incrementalWritePlanner = new FileProviderIncrementalWritePlannerService({
    normalizePath: (filePath) => deps.normalizePath(filePath),
    timestampToleranceMs: deps.timestampToleranceMs
  })
  services.incrementalWriteService = new FileProviderIncrementalWriteService({
    planner: services.incrementalWritePlanner,
    normalizePath: (filePath) => deps.normalizePath(filePath),
    buildRecord: (rawPath, options) => deps.buildFileRecord(rawPath, options),
    getExistingRows: (paths) => persistenceRouter.readExistingRowsByPaths(deps.getDbUtils(), paths),
    getPortGeneration: () => persistenceRouter.getPortGeneration(),
    insertRecords: (records) => deps.insertIncrementalRecords(records),
    updateRecords: (records) => deps.processFileUpdates(records, 10),
    logDebug: (message, meta) => deps.logDebug(message, meta),
    logInfo: (message, meta) => deps.logInfo(message, meta)
  })
  services.subtreePersistService = new FileProviderSubtreePersistService({
    sourceId: deps.sourceId,
    maintenance: services.maintenanceService,
    planner: services.incrementalWritePlanner,
    readRows: (paths) => readFileRowsByPath(deps.getDbUtils(), paths),
    mapRecord: (row) => mapFileToIndexedSourceRecord(row, deps.sourceId),
    applyBatchWithPersistence: (batch, records) =>
      deps.requireRuntimeMutationDelegate().applyBatchWithPersistence(batch, records),
    emitCommittedScanProgress: (count, options) => deps.emitCommittedScanProgress(count, options)
  })
  services.watchSubtreeReconcileService = new FileProviderWatchSubtreeReconcileService({
    sourceId: deps.sourceId,
    getSearchIndex: () => deps.getSearchIndex(),
    getWatchPaths: () => deps.getWatchPaths(),
    isShuttingDown: () => deps.isShuttingDown(),
    ensureFileSystemWatchers: () => deps.ensureFileSystemWatchers(),
    isWithinWatchRoots: (rawPath) => deps.isWithinWatchRoots(rawPath),
    getWatchDepthForPath: resolveWatchDepthForPath,
    mapFileToIndexedSourceRecord: (record) => mapFileToIndexedSourceRecord(record, deps.sourceId),
    scanDirectoryBatchesWithWorker: (dirPath, excludePathsSet, signal, onStats, options) =>
      deps.scanDirectoryBatchesWithWorker(dirPath, excludePathsSet, signal, onStats, options),
    buildFileRecord: (rawPath, options) => deps.buildFileRecord(rawPath, options),
    handleIncrementalDeletes: (paths, options) => deps.handleIncrementalDeletes(paths, options),
    handleIncrementalAddsOrChanges: (entries, options) =>
      deps.handleIncrementalAddsOrChanges(entries, options),
    deleteReconciledRecords: (records, options) =>
      services.maintenanceService.deleteFileRecords(records, 'missing', options),
    persistSubtreeRecords: (records, options) =>
      services.subtreePersistService.persist(records, options),
    pathAbsenceEvidence: (filePath) => services.maintenanceService.getFileAbsenceEvidence(filePath),
    isStaleIndexPath: (filePath) => services.maintenanceService.isStaleExcludedIndexPath(filePath),
    canContinue: (options) => services.maintenanceService.canContinueFileMaintenance(options),
    persistMissingScope: (scope) =>
      services.maintenanceService.enqueueFileMaintenanceWork([
        { reason: 'missing-root', filePath: scope }
      ]),
    getMissingCursor: (scope) =>
      services.maintenanceService.getFileMaintenanceCursor(
        services.maintenanceService.fileMaintenanceTaskId('missing-root', scope, null)
      ),
    saveMissingCursor: (scope, cursor) =>
      services.maintenanceService.setFileMaintenanceCursor(
        services.maintenanceService.fileMaintenanceTaskId('missing-root', scope, null),
        cursor
      ),
    finishMissingScope: (scope) =>
      services.maintenanceService.removeFileMaintenanceWork([
        services.maintenanceService.fileMaintenanceTaskId('missing-root', scope, null)
      ]),
    resumeMaintenance: () => services.maintenanceService.scheduleFileMaintenance()
  })
  services.indexingProgressService = new FileProviderIndexingProgressService(() =>
    deps.getDbUtils()
  )
  services.fileUpdateExecutor = new IndexedWriteUpdateExecutorService({
    waitBeforeChunk: () => persistenceRouter.waitForPrimaryWriteCapacity(4),
    updateChunk: (records) => services.indexRowStore.updateFileMetadataChunk(records),
    refreshUpdated: (records) => services.indexRowStore.refreshFileUpdateRecords(records),
    dispatchUpdated: async (records) => {
      await deps.scheduleIndexing(records, 'file-update')
    },
    runQueue: (chunks, handler, options) => runAdaptiveTaskQueue(chunks, handler, options),
    now: () => performance.now(),
    formatDuration,
    logDebug: (message, meta) => deps.logDebug(message, meta),
    label: 'FileProvider::processFileUpdates'
  })
  services.incrementalInsertExecutor = new IndexedWriteInsertExecutorService({
    persist: (records) => services.indexRowStore.persistIncrementalRecords(records),
    dispatchInserted: async (records) => {
      await deps.scheduleIndexing(records, 'incremental-insert')
    },
    logDebug: (message, meta) => deps.logDebug(message, meta),
    successMessage: 'Incremental index completed'
  })
  services.fullScanCheckpointService = new FileProviderFullScanCheckpointService({
    listChildDirectories: (rootPath, excludePathsSet) =>
      listScanChildDirectories(rootPath, {
        readdir: (directoryPath) => fs.readdir(directoryPath, { withFileTypes: true }),
        join: (root, name) => path.join(root, name),
        hooks: { getTraversalExclusionReason: getScanChildExclusionReason },
        excludePathsSet
      }),
    getCompletedPaths: (paths) => services.scanProgressService.getCompletedPaths(paths),
    recordCompleted: async (checkpointPath, reason) => {
      await services.scanProgressService.upsertCompletedPaths(
        [checkpointPath],
        new Date().toISOString(),
        reason
      )
    },
    clearCompleted: async (paths) => {
      const dbUtils = deps.getDbUtils()
      if (!dbUtils) return
      await services.scanProgressService.deletePaths(dbUtils.getFileIndexReadDb(), paths)
    },
    normalizePath: (rawPath) => deps.normalizePath(rawPath),
    logDebug: (message, meta) => deps.logDebug(message, meta)
  })
  services.fullScanRunService = new FileProviderFullScanRunService({
    enterPerfContext: (label, metadata) => enterPerfContext(label, metadata),
    scanDirectory: (rootPath, currentExcludePathsSet, runOptions, onStats) =>
      deps.scanDirectoryBatchesWithWorker(
        rootPath,
        currentExcludePathsSet,
        runOptions?.signal,
        onStats
      ),
    // Admitted before the paced chunks, so the files a full index refuses cost no pauses.
    insertRecords: async (rootPath, records, runOptions) =>
      services.fullScanInsertService.execute(
        rootPath,
        await services.maintenanceService.capacity.admit(records),
        runOptions
      ),
    emitProgress: (current, total) => services.progressState.emit('scanning', current, total),
    yieldAfterScan: yieldToEventLoop,
    now: () => performance.now(),
    formatDuration,
    logDebug: (message, meta) => deps.logDebug(message, meta),
    checkpoints: services.fullScanCheckpointService
  })
  services.fullScanInsertService = new FileProviderFullScanInsertService({
    getBatchSize: () => services.upsertBatchScheduler.currentSize,
    recordBatchDuration: (durationMs) => services.upsertBatchScheduler.recordDuration(durationMs),
    waitForIdle: async (runOptions) => {
      if (runOptions?.maintenance !== false) {
        await waitForIndexMaintenanceIdle(runOptions?.signal ?? services.maintenanceService.signal)
      }
    },
    persistAndEmitBatch: (records, runOptions) =>
      deps.persistAndPublishFullScanBatch(records, runOptions),
    emitProgress: (current, total) => services.progressState.emit('indexing', current, total),
    sleep: (durationMs, runOptions) =>
      sleepWithAbort(durationMs, runOptions?.signal ?? services.maintenanceService.signal),
    now: () => performance.now(),
    formatDuration,
    logInfo: (message, meta) => deps.logInfo(message, meta),
    logDebug: (message, meta) => deps.logDebug(message, meta)
  })
  services.reconciliationDiffService = new FileProviderReconciliationDiffService({
    reconcileWithWorker: (diskFiles, dbFiles, reconciliationPaths) =>
      services.reconcileWorker.reconcile(diskFiles, dbFiles, reconciliationPaths),
    logWarn: (message, error, meta) => deps.logWarn(message, error, meta)
  })
  services.reconciliationUpdateService = new FileProviderReconciliationUpdateService({
    persistAndPublish: (records, runOptions) => deps.persistReconciledUpdates(records, runOptions)
  })
  services.reconciliationInsertService = new FileProviderReconciliationInsertService({
    persistAndPublish: (records, runOptions) =>
      deps.persistAndPublishFullScanBatch(records, runOptions),
    emitProgress: (current, total) => services.progressState.emit('indexing', current, total)
  })
  services.reconciliationRunService = new FileProviderReconciliationRunService({
    enterPerfContext: (label, metadata) => enterPerfContext(label, metadata),
    waitForIdle: async (runOptions) => {
      if (runOptions?.maintenance !== false) {
        await waitForIndexMaintenanceIdle(runOptions?.signal ?? services.maintenanceService.signal)
      }
    },
    assertActive: (runOptions) => runOptions?.signal?.throwIfAborted(),
    getDbFilesByPaths: (paths, runOptions) =>
      deps.getReconciliationDbFilesByPaths(paths, runOptions),
    hasRootRows: async (rootPath, runOptions) => {
      runOptions?.signal?.throwIfAborted()
      const dbUtils = deps.getDbUtils()
      if (!dbUtils) throw new Error('FILE_PROVIDER_PERSISTENCE_UNAVAILABLE')
      return (await getReconciliationFileRecordsPage(dbUtils, rootPath, 0, 1)).length > 0
    },
    getDeferralReason: () => services.bootPassService.getReconciliationDeferralReason(),
    scanDirectory: (rootPath, currentExcludePathsSet, runOptions, onStats) =>
      deps.scanDirectoryBatchesWithWorker(
        rootPath,
        currentExcludePathsSet,
        runOptions?.signal,
        onStats
      ),
    reconcile: (diskFiles, dbFiles, paths) =>
      services.reconciliationDiffService.reconcile(diskFiles, dbFiles, paths),
    finishMissingScan: async (rootPath, runOptions, deadlineAt) => {
      const taskId = services.maintenanceService.fileMaintenanceTaskId(
        'missing-root',
        rootPath,
        null
      )
      await services.maintenanceService.enqueueFileMaintenanceWork([
        { reason: 'missing-root', filePath: rootPath }
      ])
      const result = await services.maintenanceService.runMissingFileMaintenance(taskId, rootPath, {
        ...runOptions,
        maintenanceDeadlineAt: Math.min(runOptions?.maintenanceDeadlineAt ?? deadlineAt, deadlineAt)
      })
      if (!result.done) services.maintenanceService.scheduleFileMaintenance()
      return result
    },
    updateRecords: (records, runOptions) =>
      services.reconciliationUpdateService.execute(records, runOptions),
    insertRecords: (records, runOptions) =>
      services.reconciliationInsertService.execute(records, runOptions),
    emitProgress: (current, total) => services.progressState.emit('reconciliation', current, total),
    yieldAfterDbRead: yieldToEventLoop,
    yieldAfterPathScan: yieldToEventLoop,
    now: () => performance.now(),
    formatDuration,
    logDebug: (message, meta) => deps.logDebug(message, meta),
    logWarn: (message, error, meta) => deps.logWarn(message, error, meta)
  })
  services.indexSchedulerService = new FileProviderIndexSchedulerService({
    getDatabaseFilePath: () => deps.getDatabaseFilePath(),
    getProviderId: () => deps.sourceId,
    getProviderType: () => deps.providerType,
    getWatchPaths: () => deps.getWatchPaths(),
    normalizePath: (rawPath) => deps.normalizePath(rawPath),
    indexFiles: async (dbPath, providerId, providerType, files) => {
      if (files.some((file) => !file.mutationLeaseId)) {
        throw new Error('FILE_INDEX_MUTATION_LEASE_REQUIRED')
      }
      // Deferred payloads own the next idle continuation, not another parser batch.
      if (!(await services.indexRuntimeService.waitForPersisted())) {
        for (const file of files) {
          if (file.mutationLeaseId) services.indexSchedulerService.cancelLease(file.mutationLeaseId)
        }
        return { processed: 0, failed: 0 }
      }
      if (!(await services.contentIndexPolicyService.checkAdmission())) {
        throw new Error('FILE_CONTENT_STORAGE_PAUSED')
      }
      return await services.fileIndexWorker.indexFiles(dbPath, providerId, providerType, files)
    },
    logWarn: (message, error, meta) => deps.logWarn(message, error, meta)
  })
  services.enrichmentResumeService = new FileProviderEnrichmentResumeService({
    getSearchIndex: () => deps.getSearchIndex(),
    isShuttingDown: () => deps.isShuttingDown() || services.indexSchedulerService.isClosed(),
    isEnabled: () => services.contentIndexPolicyService.isAdmissionEnabled(),
    isImageEmbeddingReady: () => deps.getEmbeddingService()?.isImageReady() ?? false,
    withMutationLease: async (operation) =>
      await deps.requireRuntimeMutationDelegate().withMutationLease(operation, {
        maintenance: true,
        signal: services.maintenanceService.signal
      }),
    scheduleIndexing: (files, reason, leaseId) => deps.scheduleIndexing(files, reason, leaseId),
    waitForSearchIndexDrain: (reason, leaseId) => deps.waitForSearchIndexDrain(reason, leaseId),
    yieldToEventLoop,
    logInfo: (message, meta) => deps.logInfo(message, meta),
    logWarn: (message, error, meta) => deps.logWarn(message, error, meta)
  })
  services.contentIndexPolicyService = new FileProviderContentIndexPolicyService({
    capacity: createDatabaseContentCapacityService(
      () => deps.getContentCapacityDatabaseSource(),
      () => services.contentIndexPolicyService.handleStorageChange()
    ),
    cleanupVersion: FILE_CONTENT_INDEX_POLICY_VERSION,
    getSettings: () => deps.getFileIndexSettings(),
    updateSettings: (patch) => services.watchService.updateFileIndexSettings(patch),
    syncSettings: () => deps.syncWatchServiceState(),
    getSchedulerSnapshot: () => services.indexSchedulerService.getSnapshot(),
    isResumeActive: () => services.enrichmentResumeService.isActive(),
    resume: (reason) => services.enrichmentResumeService.resume(reason),
    stop: () => services.enrichmentResumeService.stop(),
    cancelPending: () => {
      deps.getEmbeddingService()?.cancelPending()
      services.indexRuntimeService?.cancelDeferredFlush()
      services.indexSchedulerService.cancelPending()
      services.fileIndexWorker?.cancelPending?.()
      deps.getPendingIndexWorkerResults().clear()
    },
    clearData: () => deps.clearContentIndexingDataWithLease(),
    compact: (reason) => services.maintenanceService.compactSearchIndex(reason)
  })
  services.indexRuntimeService = new FileProviderIndexRuntimeService({
    checkContentCapacity: () => services.contentIndexPolicyService.checkAdmission(true),
    isContentAdmissionEnabled: () => services.contentIndexPolicyService.isAdmissionEnabled(),
    recordStorageFailure: (error) => services.contentIndexPolicyService.recordStorageFailure(error),
    resumeDeferredFlush: async (operation, signal) => {
      await deps.requireRuntimeMutationDelegate().withMutationLease(operation, {
        maintenance: true,
        signal: AbortSignal.any([signal, services.maintenanceService.signal])
      })
    },
    prepareDeferredEntries: (entries, leaseId) =>
      validateDeferredWorkerEntries({
        dbUtils: deps.getDbUtils(),
        shuttingDown: deps.isShuttingDown(),
        entries,
        leaseId,
        isLeaseCancelled: (id) => deps.isIndexWorkerMutationLeaseCancelled(id),
        isPathEligible: (p) =>
          deps.isWithinWatchRoots(p) && !services.maintenanceService.isStaleExcludedIndexPath(p),
        toTimestamp: toFileTimestamp
      }),
    isMutationLeaseCancelled: (leaseId) => deps.isIndexWorkerMutationLeaseCancelled(leaseId),
    flushBatchScheduler: services.flushBatchScheduler,
    getDbUtils: () => deps.getDbUtils(),
    getSearchIndex: () => deps.getSearchIndex(),
    getPendingResults: () => deps.getPendingIndexWorkerResults(),
    getInflightResults: () => deps.getInflightIndexWorkerResults(),
    ensureSearchIndexWorkerReady: (reason) => persistenceRouter.ensurePortReady(reason),
    getSearchIndexWorker: () => persistenceRouter.requirePort(),
    buildPersistEntries: (entries) =>
      services.contentIndexPolicyService.buildPersistEntries(entries),
    publishRecords: (entries) => deps.publishCommittedWorkerRecords(entries),
    enqueueEmbeddings: (entries) => services.embeddingBatchCoordinator.enqueue(entries),
    logDebug: (message, meta) => deps.logDebug(message, meta),
    logWarn: (message, error, meta) => deps.logWarn(message, error, meta)
  })
  services.fileIndexWorker = new FileIndexWorkerClient(
    (payload) => {
      if (deps.isIndexWorkerMutationLeaseCancelled(payload.mutationLeaseId)) return
      services.indexRuntimeService.handleIndexWorkerFile(payload)
    },
    async () => {
      // A foreground handoff retains durable payloads but releases parser/source credit.
      if (!(await services.indexRuntimeService.waitForPersisted())) {
        for (const entry of [
          ...deps.getPendingIndexWorkerResults().values(),
          ...deps.getInflightIndexWorkerResults().values()
        ]) {
          if (entry.mutationLeaseId)
            services.indexSchedulerService.cancelLease(entry.mutationLeaseId)
        }
      }
    }
  )
  services.searchItemService = new FileProviderSearchItemService({
    providerId: deps.sourceId,
    providerName: deps.providerName,
    getAssetService: () => services.assetService,
    cleanupStaleFileResult: (file, reason) =>
      services.maintenanceService.cleanupStaleFileResult(file, reason),
    ensurePersistenceReady: (reason) => persistenceRouter.ensurePortReady(reason),
    removeFileExtensions: (fileId, keys) =>
      persistenceRouter.requirePort().removeFileExtensions(fileId, keys),
    logDebug: (message, meta) => deps.logDebug(message, meta),
    logWarn: (message, error, meta) => deps.logWarn(message, error, meta)
  })
  services.searchResultService = new FileProviderSearchResultService({
    providerId: deps.sourceId,
    getDbUtils: () => deps.getDbUtils(),
    getSearchIndex: () => deps.getSearchIndex(),
    isContentIndexingEnabled: () => services.contentIndexPolicyService.isEnabled(),
    isPathAdmitted: (filePath) => deps.isSearchPathAdmitted(filePath),
    buildItem: (file, extensions) => services.searchItemService.createItem(file, extensions),
    normalizeItem: (item, file, extensions, reason) =>
      services.searchItemService.normalizeItem(item, file, extensions, { reason }),
    sanitizeExtensions: sanitizeIndexedFileExtensions,
    cleanupStaleCandidates: (paths) =>
      services.maintenanceService.cleanupStaleSearchCandidates(paths),
    semanticSearch: (semanticQuery, limit, signal) =>
      deps.getEmbeddingService()?.semanticSearch(semanticQuery, limit, signal) ??
      Promise.resolve([]),
    logDebug: (message, meta) => deps.logDebug(message, meta),
    formatDuration,
    now: () => performance.now()
  })
  services.nativeIndexBridge = new FileProviderNativeBridge({
    providerId: deps.sourceId,
    providerName: deps.providerName,
    getWatchPaths: () => deps.getWatchPaths(),
    getStorageDir: () => {
      const databaseFilePath = deps.getDatabaseFilePath()
      return databaseFilePath ? path.dirname(databaseFilePath) : null
    },
    getDbUtils: () => deps.getDbUtils(),
    getEmbeddingService: () => deps.getEmbeddingService(),
    ensureThumbnail: (file, exts) =>
      services.assetService.ensureThumbnail(file.id, file.path, file, exts),
    getCachedPathThumbnail: (file) => services.assetService.getCachedPathThumbnail(file),
    ensurePathThumbnail: (file) => services.assetService.ensurePathThumbnail(file),
    isContentIndexingEnabled: () => services.contentIndexPolicyService.isEnabled(),
    isShuttingDown: () => deps.isShuttingDown(),
    isPathAdmitted: (filePath) => deps.isSearchPathAdmitted(filePath),
    normalizePath: (rawPath) => deps.normalizePath(rawPath),
    extractFilters: (rawText) => services.searchResultService.extractFilters(rawText),
    onNativeWatcherFallback: () => !deps.isShuttingDown() && void deps.ensureFileSystemWatchers()
  })

  return services
}
