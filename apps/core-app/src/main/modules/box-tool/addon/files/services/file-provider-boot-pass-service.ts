import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import {
  IndexedSourceScanReasons,
  type IndexedSourceRecord,
  type IndexedSourceRecordBatch
} from '@talex-touch/utils/search'
import { and, eq, gt, inArray, sql } from 'drizzle-orm'
import { dbWriteScheduler } from '../../../../../db/db-write-scheduler'
import { scheduleDbWrite } from '../../../../../db/db-write'
import { getStartupDegradeWindowRemainingMs } from '../../../../../db/runtime-flags'
import { config as configSchema, files as filesSchema, fileTypeIs } from '../../../../../db/schema'
import type { DbUtils } from '../../../../../db/utils'
import { appTaskGate } from '../../../../../service/app-task-gate'
import { searchIndexWriter } from '../../../search-engine/search-index-writer'
import { sha256Hex } from '../../../search-engine/file-index-persistence-repository'
import {
  chunkArray,
  FILE_CONTENT_HASH_KEY,
  FILE_CONTENT_MAX_CHARS,
  FILE_CONTENT_TOO_LONG_REASON
} from '../constants'
import type { FileIndexedSourceRuntimeMutationDelegate } from '../file-provider-index-contracts'
import {
  findLinkedWorktreeHolding,
  getDirectoryTraversalExclusionReasonBelowRoots
} from '../file-traversal-policy'
import { shouldBootstrapFileReindex } from './file-provider-bootstrap-reindex'
import {
  FileProviderHotCatchupService,
  HOT_CATCHUP_KNOWN_FOLDER_NAMES,
  HOT_CATCHUP_RETRY_DELAYS_MS
} from './file-provider-hot-catchup-service'
import {
  FILE_KEYWORD_BACKFILL_VERSION,
  FileProviderKeywordBackfillService
} from './file-provider-keyword-backfill-service'
import { FileProviderEmbeddingBlobMigrationService } from './file-provider-embedding-blob-migration-service'
import type { FileProviderIconMigrationResult } from './file-provider-icon-migration-service'
import {
  FileProviderLegacyExtensionsCleanupService,
  MAX_LEGACY_PNG_ICON_VALUE_LENGTH,
  type FileLegacyExtensionDeleteTarget,
  type FileLegacyExtensionsWindow
} from './file-provider-legacy-extensions-cleanup-service'
import { FileProviderOverlongContentCleanupService } from './file-provider-overlong-content-cleanup-service'
import {
  FileProviderSingleCopyContentCleanupService,
  type FileSingleCopyContentCandidate,
  type FileSingleCopyContentMigrationRow,
  type FileSingleCopyDocumentLocatorsState
} from './file-provider-single-copy-content-cleanup-service'
import type { EmbeddingService } from '../embedding-service'
import type { FileProviderMaintenanceService } from './file-provider-maintenance-service'
import {
  FileProviderPathNormalizationService,
  shouldDeferReconciliationForPathNormalization,
  shouldRunPathNormalizationOnPlatform,
  type FilePathNormalizationRewrite,
  type FilePathNormalizationRow
} from './file-provider-path-normalization-service'

type FileRecord = typeof filesSchema.$inferSelect

const FILE_PATH_NORMALIZATION_INITIAL_DELAY_MS = 30_000
const FILE_PATH_NORMALIZATION_CONFIG_KEY = 'file_provider_path_normalization_version'
const FILE_KEYWORD_BACKFILL_INITIAL_DELAY_MS = 30_000
const FILE_KEYWORD_BACKFILL_CONFIG_KEY = 'file_provider_keyword_schema_version'
const FILE_EMBEDDING_BLOB_CONFIG_KEY = 'file_provider_embedding_blob_version'
const FILE_OVERLONG_CONTENT_CONFIG_KEY = 'file_provider_overlong_content_cleanup_version'
const FILE_LEGACY_EXTENSIONS_CONFIG_KEY = 'file_provider_legacy_extensions_cleanup_version'
const FILE_SINGLE_COPY_CONTENT_CONFIG_KEY = 'file_provider_single_copy_content_cleanup_version'
const FILE_SINGLE_COPY_LOCATORS_RETRY_DELAY_MS = 60_000
const FILE_SINGLE_COPY_LOCATORS_MAX_RETRIES = 5

export interface FileProviderBootPassServiceDeps {
  sourceId: string
  getDbUtils: () => DbUtils | null
  isShuttingDown: () => boolean
  isSearchSplitEnabled: () => boolean
  /** True when the Rust native arena owns non-content indexing (skip SQLite boot passes). */
  isNativeNonContentMode?: () => boolean
  /** The keyword backfill re-emits through the runtime, so it waits for both. */
  isRuntimeReady: () => boolean
  getRuntimeMutationDelegate: () => FileIndexedSourceRuntimeMutationDelegate
  /** Lazy: tests swap the maintenance service after construction. */
  getMaintenance: () => FileProviderMaintenanceService
  runLegacyIconMigration?: () => Promise<FileProviderIconMigrationResult>
  getEmbeddingService?: () => Pick<EmbeddingService, 'cleanupStaleEmbeddings'> | null
  onStaleEmbeddingsRequeued?: (reason: string) => void
  getWatchPaths: () => readonly string[]
  countIndexedRows: (reason: string) => Promise<number>
  mapRecord: (row: FileRecord) => IndexedSourceRecord
  emitRecordBatch: (batch: IndexedSourceRecordBatch) => Promise<void>
  logInfo: (message: string, meta?: Record<string, unknown>) => void
  logDebug: (message: string, meta?: Record<string, unknown>) => void
  logWarn: (message: string, error?: unknown, meta?: Record<string, unknown>) => void
}

/**
 * The once-per-boot passes of the file index: the bootstrap reindex, the NFC path repair and the
 * keyword schema backfill, which runs queued behind the repair.
 */
export class FileProviderBootPassService {
  /** Once-per-boot guard for the split-topology bootstrap reindex net. */
  private bootstrapReindexChecked = false
  /** Once-per-boot guard for the hot-directory catch-up; its repeats are counted separately. */
  private hotCatchupStarted = false
  private hotCatchup: FileProviderHotCatchupService | null = null
  private hotCatchupPasses = 0
  private hotCatchupRetryTimer: NodeJS.Timeout | null = null
  /** Once-per-boot guard for the NFC path repair pass. */
  private pathNormalizationScheduled = false
  /** Set after the repair's first attempt, successful or not. */
  private pathNormalizationAttempted = false
  private pathNormalizationTimer: NodeJS.Timeout | null = null
  /** Once-per-boot guard for the keyword schema backfill pass. */
  private keywordBackfillScheduled = false
  private keywordBackfillTimer: NodeJS.Timeout | null = null
  private singleCopyLocatorsRetryTimer: NodeJS.Timeout | null = null
  private singleCopyLocatorsRetries = 0
  private bootMaintenanceChainDone = false
  private singleCopyDeferredCompactionReady = false
  private bootMaintenanceCompactionDispatched = false
  private readonly pathNormalizationService: FileProviderPathNormalizationService
  private readonly keywordBackfillService: FileProviderKeywordBackfillService<FileRecord>
  private readonly embeddingBlobMigrationService: FileProviderEmbeddingBlobMigrationService
  private readonly overlongContentCleanupService: FileProviderOverlongContentCleanupService<FileRecord>
  private readonly legacyExtensionsCleanupService: FileProviderLegacyExtensionsCleanupService
  private readonly singleCopyContentCleanupService: FileProviderSingleCopyContentCleanupService

  constructor(private readonly deps: FileProviderBootPassServiceDeps) {
    this.pathNormalizationService = new FileProviderPathNormalizationService({
      getAppliedVersion: () => this.getPathNormalizationAppliedVersion(),
      setAppliedVersion: (version) => this.setPathNormalizationAppliedVersion(version),
      loadRowsPage: (afterId, limit) => this.loadPathNormalizationRowsPage(afterId, limit),
      loadRowsByPaths: (paths) => this.loadPathNormalizationRowsByPaths(paths),
      rewritePath: (rewrite) => this.rewriteFilePathToNormalizedForm(rewrite),
      removeIndexedFile: async (deletion) => {
        const maintenance = this.deps.getMaintenance()
        const rows = await maintenance.findIncrementalDeleteRecords([deletion.path])
        if (rows.length === 0) return false
        if (rows[0].id !== deletion.id) throw new Error('FILE_PATH_NORMALIZATION_VERSION_CHANGED')
        const result = await maintenance.deleteFileRecords(rows, {
          keptFileId: deletion.keptId
        })
        if (result.deferred || !result.deletedIds.includes(deletion.id)) {
          throw new Error('FILE_PATH_NORMALIZATION_VERSION_CHANGED')
        }
        return true
      },
      removeIndexEntry: (filePath) =>
        this.deps.getMaintenance().enqueueOrphanSearchCandidates([filePath], 'path-rekey'),
      reindexRows: async (ids) => {
        const dbUtils = this.deps.getDbUtils()
        if (!dbUtils || ids.length === 0) return
        const readDb = dbUtils.getFileIndexReadDb()
        const rawRows = await readDb.select().from(filesSchema).where(inArray(filesSchema.id, ids))
        const rows = await this.hydrateMissingContent(readDb, rawRows)
        for (const chunk of chunkArray(rows, 10)) {
          await this.deps.getMaintenance().withFileMutationSlice(undefined, (mutationLeaseId) =>
            this.deps.getRuntimeMutationDelegate().applyBatch({
              sourceId: this.deps.sourceId,
              mutationLeaseId,
              records: chunk.map((record) => this.deps.mapRecord(record))
            })
          )
        }
      },
      yieldBetweenPages: async () => {
        await new Promise<void>((resolve) => setImmediate(resolve))
      },
      logInfo: (message, meta) => this.deps.logInfo(message, meta),
      logWarn: (message, error, meta) => this.deps.logWarn(message, error, meta)
    })
    this.keywordBackfillService = new FileProviderKeywordBackfillService<FileRecord>({
      getAppliedVersion: () => this.getKeywordBackfillAppliedVersion(),
      setAppliedVersion: (version) => this.setKeywordBackfillAppliedVersion(version),
      isReady: () => this.deps.isRuntimeReady(),
      loadRowsPage: (afterId, limit) => this.loadKeywordBackfillRowsPage(afterId, limit),
      emitRows: (rows) => this.emitKeywordBackfillRows(rows),
      waitForWriteCapacity: async () => {
        await appTaskGate.waitForIdle()
        await dbWriteScheduler.waitForCapacity(4)
      },
      logInfo: (message, meta) => this.deps.logInfo(message, meta),
      logWarn: (message, error, meta) => this.deps.logWarn(message, error, meta)
    })
    this.embeddingBlobMigrationService = new FileProviderEmbeddingBlobMigrationService({
      getAppliedVersion: () => this.getEmbeddingBlobMigrationAppliedVersion(),
      setAppliedVersion: (version) => this.setEmbeddingBlobMigrationAppliedVersion(version),
      isReady: () => this.deps.isRuntimeReady(),
      loadPage: (afterId, limit) => this.loadEmbeddingBlobMigrationPage(afterId, limit),
      writePage: (updates) => this.writeEmbeddingBlobMigrationPage(updates),
      waitForWriteCapacity: async () => {
        await appTaskGate.waitForIdle()
        await dbWriteScheduler.waitForCapacity(4)
      },
      logInfo: (message, meta) => this.deps.logInfo(message, meta),
      logWarn: (message, error, meta) => this.deps.logWarn(message, error, meta)
    })
    this.overlongContentCleanupService = new FileProviderOverlongContentCleanupService<FileRecord>({
      getAppliedVersion: () => this.readAppliedVersion(FILE_OVERLONG_CONTENT_CONFIG_KEY),
      setAppliedVersion: (version) =>
        this.writeAppliedVersion(
          FILE_OVERLONG_CONTENT_CONFIG_KEY,
          'file-index.overlong-content-cleanup.version',
          version
        ),
      isReady: () => this.deps.isRuntimeReady(),
      loadPage: (afterId, limit) => this.loadOverlongContentPage(afterId, limit),
      processPage: (rows) => this.clearOverlongContentPage(rows),
      waitForWriteCapacity: async () => {
        await appTaskGate.waitForIdle()
        await dbWriteScheduler.waitForCapacity(4)
      },
      logInfo: (message, meta) => this.deps.logInfo(message, meta),
      logWarn: (message, error, meta) => this.deps.logWarn(message, error, meta)
    })
    this.legacyExtensionsCleanupService = new FileProviderLegacyExtensionsCleanupService({
      getAppliedVersion: () => this.readAppliedVersion(FILE_LEGACY_EXTENSIONS_CONFIG_KEY),
      setAppliedVersion: (version) =>
        this.writeAppliedVersion(
          FILE_LEGACY_EXTENSIONS_CONFIG_KEY,
          'file-index.legacy-extensions-cleanup.version',
          version
        ),
      isReady: () => this.deps.isRuntimeReady(),
      isStopping: () => this.deps.isShuttingDown(),
      ensureLegacyIconsMigrated: async () => {
        if (!this.deps.runLegacyIconMigration) return true
        const migration = await this.deps.runLegacyIconMigration()
        return !migration.stopped
      },
      loadWindow: (afterFileId, windowLimit, dropAllFileDataIcons) =>
        this.loadLegacyExtensionsWindow(afterFileId, windowLimit, dropAllFileDataIcons),
      deleteBatch: (targets) => this.deleteLegacyExtensionsBatch(targets),
      waitForWriteCapacity: async () => {
        await appTaskGate.waitForIdle()
        await dbWriteScheduler.waitForCapacity(4)
      },
      yieldBetweenWindows: async () => {
        await new Promise<void>((resolve) => setImmediate(resolve))
      },
      logInfo: (message, meta) => this.deps.logInfo(message, meta),
      logWarn: (message, error, meta) => this.deps.logWarn(message, error, meta)
    })
    this.singleCopyContentCleanupService = new FileProviderSingleCopyContentCleanupService({
      getAppliedVersion: () => this.readAppliedVersion(FILE_SINGLE_COPY_CONTENT_CONFIG_KEY),
      setAppliedVersion: (version) =>
        this.writeAppliedVersion(
          FILE_SINGLE_COPY_CONTENT_CONFIG_KEY,
          'file-index.single-copy-content-cleanup.version',
          version
        ),
      isReady: () => this.deps.isRuntimeReady(),
      isStopping: () => this.deps.isShuttingDown(),
      getDocumentLocatorsState: () => this.getSingleCopyDocumentLocatorsState(),
      loadPage: (afterId, limit) => this.loadSingleCopyContentPage(afterId, limit),
      migratePage: (rows) => this.migrateSingleCopyContentPage(rows),
      waitForWriteCapacity: async () => {
        await appTaskGate.waitForIdle()
        await dbWriteScheduler.waitForCapacity(4)
      },
      yieldBetweenPages: async () => {
        await new Promise<void>((resolve) => setImmediate(resolve))
      },
      logInfo: (message, meta) => this.deps.logInfo(message, meta),
      logWarn: (message, error, meta) => this.deps.logWarn(message, error, meta)
    })
  }

  /** Stops the passes that have not started; reconciliation must not stay parked waiting on them. */
  cancel(): void {
    if (this.pathNormalizationTimer) {
      clearTimeout(this.pathNormalizationTimer)
      this.pathNormalizationTimer = null
      // The pass will not run this boot, so reconciliation must not stay
      // parked waiting for it.
      this.pathNormalizationAttempted = true
    }
    if (this.keywordBackfillTimer) {
      clearTimeout(this.keywordBackfillTimer)
      this.keywordBackfillTimer = null
    }
    if (this.hotCatchupRetryTimer) {
      clearTimeout(this.hotCatchupRetryTimer)
      this.hotCatchupRetryTimer = null
    }
    if (this.singleCopyLocatorsRetryTimer) {
      clearTimeout(this.singleCopyLocatorsRetryTimer)
      this.singleCopyLocatorsRetryTimer = null
    }
    this.singleCopyDeferredCompactionReady = false
  }

  getReconciliationDeferralReason(): string | null {
    return shouldDeferReconciliationForPathNormalization({
      scheduled: this.pathNormalizationScheduled,
      attempted: this.pathNormalizationAttempted
    })
      ? 'path-normalization-pending'
      : null
  }

  /**
   * Layer-2 bootstrap/self-heal reindex for the split topology (V1
   * ship-blocker #3). The primary trigger for a fresh search-index.db is
   * scan-progress emptiness (empty file → full scan); this net additionally
   * covers "index rows lost but scan_progress survived", where the eligibility
   * gate would otherwise stay closed forever. At most once per boot; the runtime
   * applies the same source eligibility in development and production. It is
   * deliberately NOT deferred by the startup degrade window because an empty
   * index is missing user-visible search capability, not background maintenance.
   */
  async maybeRunBootstrapReindex(): Promise<void> {
    if (
      this.deps.isShuttingDown() ||
      this.bootstrapReindexChecked ||
      this.deps.isNativeNonContentMode?.()
    ) {
      return
    }
    this.bootstrapReindexChecked = true

    try {
      const splitEnabled = this.deps.isSearchSplitEnabled()
      let indexedCount: number | null = null
      if (splitEnabled) {
        indexedCount = await this.deps.countIndexedRows('bootstrap.emptiness-check')
      }
      const watchRootCount = this.deps.getWatchPaths().length
      const decision = shouldBootstrapFileReindex({
        splitEnabled,
        indexedCount,
        watchRootCount,
        alreadyChecked: false
      })
      if (!decision.run) {
        this.deps.logDebug('Search index bootstrap reindex not needed', {
          reason: decision.reason,
          indexedCount,
          watchRoots: watchRootCount
        })
        return
      }

      this.deps.logInfo(
        `Search index bootstrap reindex scheduled: search_index empty for '${this.deps.sourceId}' with ${watchRootCount} watch root(s)`
      )
      await this.deps.getRuntimeMutationDelegate().scanSource(IndexedSourceScanReasons.Startup)
      this.deps.logInfo('Search index bootstrap reindex completed', {
        indexedCount: await this.deps.countIndexedRows('bootstrap.completion-check')
      })
    } catch (error) {
      // Contained: the runtime serializes concurrent scans, so "already in
      // progress" style failures here mean the normal path took over.
      this.deps.logWarn('Search index bootstrap reindex failed', error)
    }
  }

  /**
   * Catches the folders most likely to have changed while the app was down up to date before the
   * whole-home reconcile gets to them, so a screenshot taken meanwhile is searchable seconds after
   * launch. Planned once per boot; bounded in scopes and time and run on the router's hot lane, so
   * it neither stalls startup nor waits behind queued resume work. A scope the pass could not
   * finish (a whole-source reconcile holding the run gate, or maintenance busy past the scope's
   * time budget) is repeated after 1 and again after 5 minutes, then left to the broad scan.
   * Contained: a failure here must never reject the startup chain.
   */
  async maybeRunHotCatchup(): Promise<void> {
    if (
      this.deps.isShuttingDown() ||
      this.hotCatchupStarted ||
      !this.deps.isRuntimeReady() ||
      this.deps.isNativeNonContentMode?.()
    ) {
      return
    }
    try {
      const delegate = this.deps.getRuntimeMutationDelegate()
      const withLane = delegate.withHotSubtreeLane?.bind(delegate)
      if (!withLane) return
      this.hotCatchupStarted = true
      this.hotCatchup = new FileProviderHotCatchupService({
        isShuttingDown: () => this.deps.isShuttingDown(),
        getWatchPaths: () => this.deps.getWatchPaths(),
        getHomeDirectory: () => os.homedir(),
        getKnownFolders: () =>
          HOT_CATCHUP_KNOWN_FOLDER_NAMES.map((name) => path.join(os.homedir(), name)),
        readRecentFiles: async (sinceMs, limit) => {
          const rows =
            (await this.deps.getDbUtils()?.getRecentlyCreatedFiles(new Date(sinceMs), limit)) ?? []
          return rows.map((row) => ({ path: row.path, createdAtMs: row.ctime.getTime() }))
        },
        readDirectoryMtimeMs: async (directoryPath) => {
          try {
            const stats = await fs.lstat(directoryPath)
            return stats.isDirectory() ? stats.mtimeMs : null
          } catch {
            return null
          }
        },
        isAdmitted: async (directoryPath) =>
          !this.deps.getMaintenance().isStaleExcludedIndexPath(directoryPath) &&
          (await getDirectoryTraversalExclusionReasonBelowRoots(
            directoryPath,
            this.deps.getWatchPaths()
          )) === null &&
          (await findLinkedWorktreeHolding(directoryPath, this.deps.getWatchPaths())) === null,
        withLane,
        logInfo: (message, meta) => this.deps.logInfo(message, meta),
        logDebug: (message, meta) => this.deps.logDebug(message, meta)
      })
    } catch (error) {
      this.deps.logWarn('Hot-directory catch-up failed', error)
      return
    }
    await this.runHotCatchupPass(undefined)
  }

  /** Never rejects. `retryScopes` is the `unfinished` list of the pass before; none plans afresh. */
  private async runHotCatchupPass(retryScopes: readonly string[] | undefined): Promise<void> {
    const catchup = this.hotCatchup
    if (!catchup) return
    this.hotCatchupPasses += 1
    try {
      const outcome = await catchup.run(retryScopes)
      this.scheduleHotCatchupRetry(outcome.stoppedBy === 'shutdown' ? [] : outcome.unfinished)
    } catch (error) {
      this.deps.logWarn('Hot-directory catch-up failed', error)
      // A pass that threw has no verdict on its scopes (or never planned any): same input again.
      this.scheduleHotCatchupRetry(retryScopes)
    }
  }

  private scheduleHotCatchupRetry(scopes: readonly string[] | undefined): void {
    const delay = HOT_CATCHUP_RETRY_DELAYS_MS[this.hotCatchupPasses - 1]
    if (delay === undefined || scopes?.length === 0 || this.deps.isShuttingDown()) return
    this.hotCatchupRetryTimer = setTimeout(() => {
      this.hotCatchupRetryTimer = null
      if (!this.deps.isShuttingDown()) void this.runHotCatchupPass(scopes)
    }, delay)
    this.hotCatchupRetryTimer.unref?.()
  }

  /**
   * Boot-time maintenance writer (database-write-contracts §7): the one-time
   * NFC path repair only starts after the DB startup degrade window, so its
   * writes never join the startup write storm. The pass itself is idempotent
   * and self-gated on a config version, so a re-schedule is harmless.
   */
  schedulePathNormalizationMigration(): void {
    if (this.deps.isShuttingDown() || this.pathNormalizationScheduled) return
    if (!shouldRunPathNormalizationOnPlatform(process.platform)) {
      // Byte-exact filesystem: the two unicode forms are two different files,
      // so there is nothing to merge and no id to rewrite.
      this.deps.logDebug('File path normalization migration not applicable on this platform', {
        platform: process.platform
      })
      this.scheduleKeywordSchemaBackfill()
      return
    }
    this.pathNormalizationScheduled = true
    const delayMs = Math.max(
      FILE_PATH_NORMALIZATION_INITIAL_DELAY_MS,
      getStartupDegradeWindowRemainingMs()
    )
    this.deps.logInfo('Scheduling file path normalization migration', {
      deferredMs: Math.round(delayMs)
    })
    this.pathNormalizationTimer = setTimeout(() => {
      this.pathNormalizationTimer = null
      if (this.deps.isShuttingDown()) {
        // Nothing will attempt the pass this boot; release reconciliation.
        this.pathNormalizationAttempted = true
        return
      }
      void this.pathNormalizationService
        .run()
        .then((result) => {
          if (result.status === 'skipped') {
            this.deps.logDebug('File path normalization migration skipped', {
              reason: result.reason
            })
          }
        })
        .catch((error) => {
          this.deps.logWarn('File path normalization migration failed', error)
        })
        .finally(() => {
          // Attempted, not necessarily successful: reconciliation resumes
          // either way (see shouldDeferReconciliationForPathNormalization).
          this.pathNormalizationAttempted = true
          // Queued behind the repair rather than run alongside it: both walk
          // the whole files table, and the repair rewrites the very ids the
          // backfill would re-emit under.
          this.scheduleKeywordSchemaBackfill()
        })
    }, delayMs)
  }

  /**
   * Boot-time maintenance writer (database-write-contracts §7): the one-time
   * keyword rewrite for rows indexed under the previous charset rules. Reads
   * no files — the keywords come from the indexed row — and is self-gated on a
   * config version, so a re-schedule is harmless.
   */
  private scheduleKeywordSchemaBackfill(): void {
    if (this.deps.isShuttingDown() || this.keywordBackfillScheduled) return
    this.keywordBackfillScheduled = true
    const delayMs = Math.max(
      FILE_KEYWORD_BACKFILL_INITIAL_DELAY_MS,
      getStartupDegradeWindowRemainingMs()
    )
    this.deps.logInfo('Scheduling file keyword schema backfill', {
      version: FILE_KEYWORD_BACKFILL_VERSION,
      deferredMs: Math.round(delayMs)
    })
    this.keywordBackfillTimer = setTimeout(() => {
      this.keywordBackfillTimer = null
      if (this.deps.isShuttingDown()) return
      void this.keywordBackfillService
        .run()
        .then((result) => {
          if (result.status === 'skipped') {
            this.deps.logDebug('File keyword schema backfill skipped', {
              reason: result.reason
            })
          }
        })
        .catch((error) => {
          this.deps.logWarn('File keyword schema backfill failed', error)
        })
        .finally(() => {
          // The backfill rewrites every file's keyword rows. Over-long bodies, legacy unread
          // extensions, and orphan/stale-model vectors go before the BLOB pass so we never convert
          // vectors that are about to be deleted, and compaction runs once after all of them.
          if (this.deps.isShuttingDown()) return
          this.bootMaintenanceChainDone = false
          this.singleCopyDeferredCompactionReady = false
          this.bootMaintenanceCompactionDispatched = false
          let deferredForLocators = false
          void this.runOverlongContentCleanup()
            .then(() =>
              this.deps.isShuttingDown() ? undefined : this.runLegacyExtensionsCleanup()
            )
            .then(async () => {
              if (this.deps.isShuttingDown()) return
              deferredForLocators = await this.runSingleCopyContentCleanup()
            })
            .then(() => (this.deps.isShuttingDown() ? undefined : this.runStaleEmbeddingCleanup()))
            .then(() => (this.deps.isShuttingDown() ? undefined : this.runEmbeddingBlobMigration()))
            .finally(() => {
              this.bootMaintenanceChainDone = true
              if (!deferredForLocators) {
                this.singleCopyDeferredCompactionReady = true
              }
              this.maybeTriggerDeferredBootCompaction()
            })
        })
    }, delayMs)
  }

  private async loadKeywordBackfillRowsPage(afterId: number, limit: number): Promise<FileRecord[]> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return []
    // Split-aware home: the re-emit writes into the index the worker owns, so
    // the rows must come from that same home (contracts §6).
    const readDb = dbUtils.getFileIndexReadDb()
    const rows = await readDb
      .select()
      .from(filesSchema)
      .where(and(eq(filesSchema.type, 'file'), gt(filesSchema.id, afterId)))
      .orderBy(filesSchema.id)
      .limit(limit)
    return await this.hydrateMissingContent(readDb, rows)
  }

  /** Restores FTS body text for Plan C rows (`files.content IS NULL`) before re-emitting items. */
  private async hydrateMissingContent(
    readDb: ReturnType<DbUtils['getFileIndexReadDb']>,
    rows: FileRecord[]
  ): Promise<FileRecord[]> {
    const missingPaths = Array.from(
      new Set(rows.filter((row) => row.content == null).map((row) => row.path))
    )
    if (missingPaths.length === 0 || typeof readDb.all !== 'function') return rows
    const ftsRows = await readDb.all<{ path: string; content: string | null }>(sql`
      SELECT sim.item_id AS path, NULLIF(si.content, '') AS content
      FROM search_index_meta sim
      INNER JOIN search_index si ON si.rowid = sim.fts_rowid
      WHERE sim.provider_id = ${this.deps.sourceId}
        AND sim.item_id IN (${sql.join(
          missingPaths.map((filePath) => sql`${filePath}`),
          sql`, `
        )})
        AND si.content IS NOT NULL
        AND si.content != ''
    `)
    if (ftsRows.length === 0) return rows
    const contentByPath = new Map(ftsRows.map((row) => [row.path, row.content]))
    return rows.map((row) =>
      row.content == null && contentByPath.has(row.path)
        ? { ...row, content: contentByPath.get(row.path) ?? null }
        : row
    )
  }

  /**
   * Re-emit indexed rows through the normal indexed-source write path. The
   * writer compares each item's keyword hash before touching keyword_mappings,
   * so rows already carrying current keywords cost a hash comparison and
   * nothing else.
   */
  private async emitKeywordBackfillRows(rows: FileRecord[]): Promise<void> {
    if (rows.length === 0) return
    await this.deps.emitRecordBatch({
      sourceId: this.deps.sourceId,
      records: rows.map((row) => this.deps.mapRecord(row))
    })
  }

  private async runOverlongContentCleanup(): Promise<void> {
    try {
      const result = await this.overlongContentCleanupService.run()
      if (result.status === 'skipped') {
        this.deps.logDebug('Over-long content cleanup skipped', { reason: result.reason })
      }
    } catch (error) {
      this.deps.logWarn('Over-long content cleanup failed', error)
    }
  }

  /**
   * Rows still holding a body above the cap, or recorded `truncated` (a cut prefix of an even longer
   * file). Both predicates are read from the worker's home, the one the clear below writes to.
   */
  private async loadOverlongContentPage(afterId: number, limit: number): Promise<FileRecord[]> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return []
    return await dbUtils
      .getFileIndexReadDb()
      .select()
      .from(filesSchema)
      .where(
        and(
          fileTypeIs('file'),
          gt(filesSchema.id, afterId),
          sql`(length(${filesSchema.content}) > ${FILE_CONTENT_MAX_CHARS}
            OR ${filesSchema.id} IN (SELECT file_id FROM file_index_progress WHERE status = 'truncated')
            OR EXISTS (
              SELECT 1 FROM search_index_meta sim
              INNER JOIN search_index si ON si.rowid = sim.fts_rowid
              WHERE sim.provider_id = ${this.deps.sourceId}
                AND sim.item_id = ${filesSchema.path}
                AND length(si.content) > ${FILE_CONTENT_MAX_CHARS}
            ))`
        )
      )
      .orderBy(filesSchema.id)
      .limit(limit)
  }

  /**
   * Publishes the emptied search documents first, then clears the rows. Re-emitting the record with
   * `content: null` replaces the FTS `content` column through the normal write path (the document
   * hash covers it). A failure between the two leaves `files.content` in place, so the page is
   * selected again on the next boot.
   */
  private async clearOverlongContentPage(rows: FileRecord[]): Promise<void> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils || rows.length === 0) return
    await this.deps.emitRecordBatch({
      sourceId: this.deps.sourceId,
      records: rows.map((row) => this.deps.mapRecord({ ...row, content: null }))
    })

    const ids = rows.map((row) => row.id)
    const reason = FILE_CONTENT_TOO_LONG_REASON
    if (this.deps.isSearchSplitEnabled()) {
      const marks = ids.map(() => '?').join(', ')
      await searchIndexWriter.execWrite(
        [
          {
            sql: `UPDATE files SET content = NULL, embedding_status = 'none' WHERE id IN (${marks})`,
            args: ids
          },
          {
            sql: `DELETE FROM embeddings WHERE source_type = 'file' AND source_id IN (${marks})`,
            args: ids.map(String)
          },
          {
            sql: `DELETE FROM file_extensions WHERE key IN ('content_chunks', '${FILE_CONTENT_HASH_KEY}') AND file_id IN (${marks})`,
            args: ids
          },
          {
            sql: `INSERT INTO file_index_progress (file_id, status, progress, last_error, updated_at)
              SELECT id, 'skipped', 100, ?, strftime('%s', 'now') FROM files WHERE id IN (${marks})
              ON CONFLICT(file_id) DO UPDATE SET status = 'skipped', progress = 100,
                last_error = excluded.last_error, updated_at = excluded.updated_at`,
            args: [reason, ...ids]
          }
        ],
        'transaction'
      )
      return
    }
    const fileIds = sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `
    )
    const sourceIds = sql.join(
      ids.map((id) => sql`${String(id)}`),
      sql`, `
    )
    const db = dbUtils.getDb()
    await scheduleDbWrite('file-index.overlong-content-cleanup', async () => {
      await db.transaction(async (tx) => {
        await tx.run(
          sql`UPDATE files SET content = NULL, embedding_status = 'none' WHERE id IN (${fileIds})`
        )
        await tx.run(
          sql`DELETE FROM embeddings WHERE source_type = 'file' AND source_id IN (${sourceIds})`
        )
        await tx.run(
          sql`DELETE FROM file_extensions WHERE key IN ('content_chunks', ${FILE_CONTENT_HASH_KEY}) AND file_id IN (${fileIds})`
        )
        await tx.run(sql`INSERT INTO file_index_progress (file_id, status, progress, last_error, updated_at)
          SELECT id, 'skipped', 100, ${reason}, strftime('%s', 'now') FROM files WHERE id IN (${fileIds})
          ON CONFLICT(file_id) DO UPDATE SET status = 'skipped', progress = 100,
            last_error = excluded.last_error, updated_at = excluded.updated_at`)
      })
    })
  }

  private async runLegacyExtensionsCleanup(): Promise<void> {
    try {
      const result = await this.legacyExtensionsCleanupService.run()
      if (result.status === 'skipped') {
        this.deps.logDebug('Legacy file_extensions cleanup skipped', { reason: result.reason })
      }
    } catch (error) {
      this.deps.logWarn('Legacy file_extensions cleanup failed', error)
    }
  }

  private async runSingleCopyContentCleanup(): Promise<boolean> {
    try {
      const result = await this.singleCopyContentCleanupService.run()
      if (result.status === 'skipped') {
        this.deps.logDebug('Single-copy file content cleanup skipped', { reason: result.reason })
        if (result.reason === 'locators-pending') {
          return this.scheduleSingleCopyLocatorsRetry()
        }
      }
    } catch (error) {
      this.deps.logWarn('Single-copy file content cleanup failed', error)
    }
    return false
  }

  private maybeTriggerDeferredBootCompaction(): void {
    if (
      this.deps.isShuttingDown() ||
      this.bootMaintenanceCompactionDispatched ||
      !this.bootMaintenanceChainDone ||
      !this.singleCopyDeferredCompactionReady
    ) {
      return
    }
    this.bootMaintenanceCompactionDispatched = true
    void this.deps.getMaintenance().compactSearchIndex('boot-check')
  }

  private scheduleSingleCopyLocatorsRetry(): boolean {
    if (
      this.deps.isShuttingDown() ||
      this.singleCopyLocatorsRetryTimer !== null ||
      this.singleCopyLocatorsRetries >= FILE_SINGLE_COPY_LOCATORS_MAX_RETRIES
    ) {
      return false
    }
    this.singleCopyLocatorsRetries += 1
    this.singleCopyLocatorsRetryTimer = setTimeout(() => {
      this.singleCopyLocatorsRetryTimer = null
      if (this.deps.isShuttingDown()) return
      void this.runSingleCopyContentCleanup().then((deferredAgain) => {
        if (!deferredAgain && !this.deps.isShuttingDown()) {
          this.singleCopyDeferredCompactionReady = true
          this.maybeTriggerDeferredBootCompaction()
        }
      })
    }, FILE_SINGLE_COPY_LOCATORS_RETRY_DELAY_MS)
    this.singleCopyLocatorsRetryTimer.unref?.()
    return true
  }

  private isMissingTableError(error: unknown): boolean {
    let current: unknown = error
    for (let depth = 0; depth < 4 && current != null; depth += 1) {
      const message =
        current instanceof Error
          ? current.message
          : typeof current === 'object' && 'message' in current
            ? String((current as { message?: unknown }).message ?? '')
            : String(current)
      if (/no such table/i.test(message)) {
        return true
      }
      current =
        typeof current === 'object' && 'cause' in current
          ? (current as { cause?: unknown }).cause
          : null
    }
    return false
  }

  private async getSingleCopyDocumentLocatorsState(): Promise<FileSingleCopyDocumentLocatorsState> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return 'ready'
    const readDb = dbUtils.getFileIndexReadDb()
    try {
      const progress = await readDb.all<{ cursor: number }>(sql`
        SELECT cursor FROM search_index_maintenance_progress WHERE task = 'document-locators'
      `)
      if (progress.length > 0 && Number(progress[0]?.cursor) === -1) {
        return 'complete'
      }
    } catch (error) {
      if (this.isMissingTableError(error)) {
        return 'ready'
      }
      this.deps.logWarn(
        'Failed to read document-locators progress for single-copy content cleanup; deferring',
        error
      )
      return 'pending'
    }
    try {
      const [missingLocator, hasFtsRows] = await Promise.all([
        readDb.all<{ found: number }>(sql`
          SELECT 1 AS found
          FROM files f
          LEFT JOIN search_index_meta sim
            ON sim.provider_id = ${this.deps.sourceId}
            AND sim.item_id = f.path
          WHERE +f.type = 'file'
            AND f.content IS NOT NULL
            AND sim.fts_rowid IS NULL
          LIMIT 1
        `),
        readDb.all<{ found: number }>(sql`
          SELECT 1 AS found
          FROM search_index
          WHERE provider = ${this.deps.sourceId}
          LIMIT 1
        `)
      ])
      if (missingLocator.length > 0 && hasFtsRows.length > 0) {
        return 'pending'
      }
    } catch (error) {
      if (this.isMissingTableError(error)) {
        return 'ready'
      }
      this.deps.logWarn(
        'Failed to probe document-locators readiness for single-copy content cleanup; deferring',
        error
      )
      return 'pending'
    }
    return 'ready'
  }

  private async loadSingleCopyContentPage(
    afterId: number,
    limit: number
  ): Promise<FileSingleCopyContentCandidate[]> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return []
    const rows = await dbUtils.getFileIndexReadDb().all<{
      id: number
      contentHex: string
      hasFtsCopy: number
    }>(sql`
      SELECT
        f.id AS id,
        hex(CAST(f.content AS BLOB)) AS contentHex,
        CASE WHEN sim.fts_rowid IS NOT NULL THEN 1 ELSE 0 END AS hasFtsCopy
      FROM files f
      LEFT JOIN search_index_meta sim
        ON sim.provider_id = ${this.deps.sourceId}
        AND sim.item_id = f.path
      WHERE +f.type = 'file'
        AND f.content IS NOT NULL
        AND f.id > ${afterId}
      ORDER BY f.id ASC
      LIMIT ${limit}
    `)
    return rows.map((row) => ({
      id: Number(row.id),
      contentHex: String(row.contentHex ?? ''),
      hasFtsCopy: Number(row.hasFtsCopy) === 1
    }))
  }

  private async migrateSingleCopyContentPage(
    rows: FileSingleCopyContentMigrationRow[]
  ): Promise<number> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils || rows.length === 0) return 0

    const sourceId = this.deps.sourceId
    const normalizedRows = rows.map((row) => {
      const contentHex =
        typeof row.contentHex === 'string'
          ? row.contentHex.toUpperCase()
          : Buffer.from(row.content ?? '', 'utf8')
              .toString('hex')
              .toUpperCase()
      const digest = sha256Hex(Buffer.from(contentHex, 'hex'))
      return { id: row.id, contentHex, digest }
    })

    const statements: Array<{ sql: string; args: Array<string | number> }> = []
    for (const row of normalizedRows) {
      statements.push(
        {
          sql: `INSERT INTO file_extensions (file_id, key, value)
                SELECT f.id, ?, ?
                FROM files f
                INNER JOIN search_index_meta sim
                  ON sim.provider_id = ?
                  AND sim.item_id = f.path
                  AND sim.fts_rowid IS NOT NULL
                WHERE f.id = ?
                  AND f.content IS NOT NULL
                  AND hex(CAST(f.content AS BLOB)) = ?
                ON CONFLICT(file_id, key) DO UPDATE SET value = excluded.value`,
          args: [FILE_CONTENT_HASH_KEY, row.digest, sourceId, row.id, row.contentHex]
        },
        {
          sql: `UPDATE files
                SET content = NULL
                WHERE id = ?
                  AND content IS NOT NULL
                  AND hex(CAST(content AS BLOB)) = ?
                  AND EXISTS (
                    SELECT 1 FROM search_index_meta sim
                    WHERE sim.provider_id = ?
                      AND sim.item_id = files.path
                      AND sim.fts_rowid IS NOT NULL
                  )
                  AND EXISTS (
                    SELECT 1 FROM file_extensions fe
                    WHERE fe.file_id = files.id
                      AND fe.key = ?
                      AND fe.value = ?
                  )`,
          args: [row.id, row.contentHex, sourceId, FILE_CONTENT_HASH_KEY, row.digest]
        }
      )
    }

    if (this.deps.isSearchSplitEnabled()) {
      const results = await searchIndexWriter.execWrite(statements, 'transaction')
      let migrated = 0
      for (let i = 1; i < results.length; i += 2) {
        migrated += Number(results[i]?.rowsAffected ?? 0)
      }
      return migrated
    }

    const db = dbUtils.getDb()
    return await scheduleDbWrite('file-index.single-copy-content-cleanup', async () => {
      return await db.transaction(async (tx) => {
        let migrated = 0
        for (const row of normalizedRows) {
          await tx.run(sql`
            INSERT INTO file_extensions (file_id, key, value)
            SELECT f.id, ${FILE_CONTENT_HASH_KEY}, ${row.digest}
            FROM files f
            INNER JOIN search_index_meta sim
              ON sim.provider_id = ${sourceId}
              AND sim.item_id = f.path
              AND sim.fts_rowid IS NOT NULL
            WHERE f.id = ${row.id}
              AND f.content IS NOT NULL
              AND hex(CAST(f.content AS BLOB)) = ${row.contentHex}
            ON CONFLICT(file_id, key) DO UPDATE SET value = excluded.value
          `)
          const updated = await tx.run(sql`
            UPDATE files
            SET content = NULL
            WHERE id = ${row.id}
              AND content IS NOT NULL
              AND hex(CAST(content AS BLOB)) = ${row.contentHex}
              AND EXISTS (
                SELECT 1 FROM search_index_meta sim
                WHERE sim.provider_id = ${sourceId}
                  AND sim.item_id = files.path
                  AND sim.fts_rowid IS NOT NULL
              )
              AND EXISTS (
                SELECT 1 FROM file_extensions fe
                WHERE fe.file_id = files.id
                  AND fe.key = ${FILE_CONTENT_HASH_KEY}
                  AND fe.value = ${row.digest}
              )
          `)
          migrated += Number(updated.rowsAffected ?? 0)
        }
        return migrated
      })
    })
  }

  private async loadLegacyExtensionsWindow(
    afterFileId: number,
    windowLimit: number,
    dropAllFileDataIcons: boolean
  ): Promise<FileLegacyExtensionsWindow> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return { maxFileId: null, deletes: [] }
    const readDb = dbUtils.getFileIndexReadDb()
    const indexRows = await readDb.all<{ fileId: number }>(sql`
      SELECT file_id AS fileId
      FROM file_extensions
      WHERE file_id > ${afterFileId}
      ORDER BY file_id ASC, key ASC
      LIMIT ${windowLimit}
    `)
    if (indexRows.length === 0) return { maxFileId: null, deletes: [] }
    const maxFileId = Number(indexRows[indexRows.length - 1]!.fileId)

    const dropAllFlag = dropAllFileDataIcons ? 1 : 0
    const deletes = await readDb.all<FileLegacyExtensionDeleteTarget>(sql`
      SELECT fe.file_id AS fileId, fe.key AS key
      FROM file_extensions fe
      LEFT JOIN files f ON f.id = fe.file_id
      WHERE fe.file_id > ${afterFileId}
        AND fe.file_id <= ${maxFileId}
        AND (
          f.id IS NULL
          OR (
            (+f.type = 'file' OR +f.type = 'directory')
            AND (
              fe.key = 'keywords'
              OR (fe.key = 'thumbnail' AND substr(fe.value, 1, 5) = 'data:')
              OR (
                fe.key = 'icon'
                AND substr(fe.value, 1, 5) = 'data:'
                AND (
                  ${dropAllFlag} = 1
                  OR substr(fe.value, 1, 22) != 'data:image/png;base64,'
                  OR length(fe.value) > ${MAX_LEGACY_PNG_ICON_VALUE_LENGTH}
                )
              )
            )
          )
        )
      ORDER BY fe.file_id ASC, fe.key ASC
    `)
    return {
      maxFileId,
      deletes: deletes.map((row) => ({ fileId: Number(row.fileId), key: row.key }))
    }
  }

  private async deleteLegacyExtensionsBatch(
    targets: FileLegacyExtensionDeleteTarget[]
  ): Promise<void> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils || targets.length === 0) return
    if (this.deps.isSearchSplitEnabled()) {
      await searchIndexWriter.execWrite(
        targets.map((target) => ({
          sql: 'DELETE FROM file_extensions WHERE file_id = ? AND key = ?',
          args: [target.fileId, target.key]
        })),
        'transaction'
      )
      return
    }
    const db = dbUtils.getDb()
    await scheduleDbWrite('file-index.legacy-extensions-cleanup', async () => {
      await db.transaction(async (tx) => {
        for (const target of targets) {
          await tx.run(
            sql`DELETE FROM file_extensions WHERE file_id = ${target.fileId} AND key = ${target.key}`
          )
        }
      })
    })
  }

  public handleActiveEmbeddingModelChanged(model: string, contentEnabled: boolean): void {
    if (this.deps.isShuttingDown() || !contentEnabled) return
    void this.runStaleEmbeddingCleanup(model, 'embedding-model-changed')
  }

  private async runStaleEmbeddingCleanup(
    activeTextModel?: string,
    requeueReason = 'embedding-model-cleanup'
  ): Promise<void> {
    const embeddingService = this.deps.getEmbeddingService?.()
    if (!embeddingService) return
    try {
      const summary = await embeddingService.cleanupStaleEmbeddings({
        ...(activeTextModel !== undefined ? { activeTextModel } : {}),
        signal: this.deps.getMaintenance().signal,
        yieldBetweenWindows: async () => {
          await appTaskGate.waitForIdle()
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
      })
      if (summary.orphanedRemoved > 0 || summary.staleModelRemoved > 0) {
        this.deps.logInfo('Cleaned orphan and stale-model file embeddings', { ...summary })
      }
      if (summary.requeuedFiles > 0 && !this.deps.isShuttingDown()) {
        this.deps.onStaleEmbeddingsRequeued?.(requeueReason)
      }
    } catch (error) {
      this.deps.logWarn('Stale file embedding cleanup failed', error)
    }
  }

  private async runEmbeddingBlobMigration(): Promise<void> {
    try {
      const result = await this.embeddingBlobMigrationService.run()
      if (result.status === 'skipped') {
        this.deps.logDebug('Embedding BLOB migration skipped', { reason: result.reason })
      }
    } catch (error) {
      this.deps.logWarn('Embedding BLOB migration failed', error)
    }
  }

  private async loadEmbeddingBlobMigrationPage(
    afterId: number,
    limit: number
  ): Promise<Array<{ id: number; embedding: string }>> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return []
    // Split-aware home: the rewrite lands in the index file the worker owns (contracts §6).
    const rows = await dbUtils.getFileIndexReadDb().all<{ id: number; embedding: string }>(sql`
      SELECT id, embedding FROM embeddings
      WHERE id > ${afterId} AND typeof(embedding) = 'text'
      ORDER BY id LIMIT ${limit}`)
    return rows.map((row) => ({ id: Number(row.id), embedding: row.embedding }))
  }

  private async writeEmbeddingBlobMigrationPage(
    updates: Array<{ id: number; blob: Uint8Array }>
  ): Promise<void> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return
    // `typeof(...) = 'text'` keeps a vector the embedding service rewrote in the meantime.
    const statements = updates.map((update) => ({
      sql: "UPDATE embeddings SET embedding = ? WHERE id = ? AND typeof(embedding) = 'text'",
      args: [update.blob, update.id]
    }))
    if (this.deps.isSearchSplitEnabled()) {
      await searchIndexWriter.execWrite(statements, 'transaction')
      return
    }
    const db = dbUtils.getDb()
    await scheduleDbWrite('file-index.embedding-blob-migration', async () => {
      await db.transaction(async (tx) => {
        for (const update of updates) {
          await tx.run(
            sql`UPDATE embeddings SET embedding = ${update.blob} WHERE id = ${update.id} AND typeof(embedding) = 'text'`
          )
        }
      })
    })
  }

  private async getEmbeddingBlobMigrationAppliedVersion(): Promise<number | null> {
    return await this.readAppliedVersion(FILE_EMBEDDING_BLOB_CONFIG_KEY)
  }

  private async setEmbeddingBlobMigrationAppliedVersion(version: number): Promise<void> {
    await this.writeAppliedVersion(
      FILE_EMBEDDING_BLOB_CONFIG_KEY,
      'file-index.embedding-blob-migration.version',
      version
    )
  }

  private async getKeywordBackfillAppliedVersion(): Promise<number | null> {
    return await this.readAppliedVersion(FILE_KEYWORD_BACKFILL_CONFIG_KEY)
  }

  private async setKeywordBackfillAppliedVersion(version: number): Promise<void> {
    await this.writeAppliedVersion(
      FILE_KEYWORD_BACKFILL_CONFIG_KEY,
      'file-index.keyword-backfill.version',
      version
    )
  }

  private async loadPathNormalizationRowsPage(
    afterId: number,
    limit: number
  ): Promise<FilePathNormalizationRow[]> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return []
    // Split-aware home: the rewrite/delete this feeds targets the file the
    // worker owns, so the ids must come from that same home (2d.3).
    return await dbUtils
      .getFileIndexReadDb()
      .select({
        id: filesSchema.id,
        path: filesSchema.path,
        lastIndexedAt: filesSchema.lastIndexedAt
      })
      .from(filesSchema)
      .where(and(eq(filesSchema.type, 'file'), gt(filesSchema.id, afterId)))
      .orderBy(filesSchema.id)
      .limit(limit)
  }

  private async loadPathNormalizationRowsByPaths(
    paths: string[]
  ): Promise<FilePathNormalizationRow[]> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils || paths.length === 0) return []
    return await dbUtils
      .getFileIndexReadDb()
      .select({
        id: filesSchema.id,
        path: filesSchema.path,
        lastIndexedAt: filesSchema.lastIndexedAt
      })
      .from(filesSchema)
      .where(and(fileTypeIs('file'), inArray(filesSchema.path, paths)))
  }

  /**
   * `UPDATE files SET path` on whichever home owns the table: forwarded to the
   * search-index worker under the split (sole writer of that file), otherwise
   * queued on the primary lane. Never both.
   */
  private async rewriteFilePathToNormalizedForm(
    rewrite: FilePathNormalizationRewrite
  ): Promise<void> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) throw new Error('FILE_PROVIDER_PERSISTENCE_UNAVAILABLE')
    // Persist both sides of the rekey before metadata moves. A failed base
    // publication can then recover from the canonical row without a disk scan.
    await this.deps.getMaintenance().enqueueOrphanSearchCandidates([rewrite.fromPath], 'path-rekey')
    const statement = dbUtils
      .getFileIndexReadDb()
      .update(filesSchema)
      .set({ path: rewrite.toPath })
      .where(
        and(
          eq(filesSchema.id, rewrite.id),
          eq(filesSchema.path, rewrite.fromPath),
          eq(filesSchema.type, 'file')
        )
      )
      .toSQL()
    if (this.deps.isSearchSplitEnabled()) {
      await searchIndexWriter.execWrite([{ sql: statement.sql, args: statement.params }], 'single')
      return
    }
    const db = dbUtils.getDb()
    await scheduleDbWrite('file-index.path-normalization.rewrite', async () => {
      await db
        .update(filesSchema)
        .set({ path: rewrite.toPath })
        .where(
          and(
            eq(filesSchema.id, rewrite.id),
            eq(filesSchema.path, rewrite.fromPath),
            eq(filesSchema.type, 'file')
          )
        )
    })
  }

  private async getPathNormalizationAppliedVersion(): Promise<number | null> {
    return await this.readAppliedVersion(FILE_PATH_NORMALIZATION_CONFIG_KEY)
  }

  private async setPathNormalizationAppliedVersion(version: number): Promise<void> {
    await this.writeAppliedVersion(
      FILE_PATH_NORMALIZATION_CONFIG_KEY,
      'file-index.path-normalization.version',
      version
    )
  }

  private async readAppliedVersion(key: string): Promise<number | null> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return null
    const rows = await dbUtils
      .getDb()
      .select({ value: configSchema.value })
      .from(configSchema)
      .where(eq(configSchema.key, key))
    const raw = rows[0]?.value
    if (!raw) return null
    const parsed = Number.parseInt(raw, 10)
    return Number.isNaN(parsed) ? null : parsed
  }

  private async writeAppliedVersion(key: string, label: string, version: number): Promise<void> {
    const dbUtils = this.deps.getDbUtils()
    if (!dbUtils) return
    const db = dbUtils.getDb()
    await scheduleDbWrite(label, async () => {
      await db
        .insert(configSchema)
        .values({ key, value: String(version) })
        .onConflictDoUpdate({
          target: configSchema.key,
          set: { value: String(version) }
        })
    })
  }
}
