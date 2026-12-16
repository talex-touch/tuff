import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import * as schema from '../../../../db/schema'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileIndexProgress as FileIndexProgressPayload } from '@talex-touch/utils/transport/events/types'
import type {
  IndexedSourceResetReason,
  IndexedWriteFlushSnapshotService
} from '@talex-touch/utils/search'
import type { FilePersistencePort } from '../../search-engine/search-index-writer'
import {
  beginForegroundSearchActivity,
  endForegroundSearchActivity,
  hasActiveForegroundSearches,
  markSearchActivity
} from '../../search-engine/search-activity'
import type {
  FileIndexedSourceRuntimeMutationDelegate,
  FileProviderRuntimeWriteSnapshot
} from './file-provider-index-contracts'
import type { FileIndexSettings } from './types'
import { DEFAULT_FILE_INDEX_SETTINGS } from './types'
import { mapFileToIndexedSourceRecord } from './services/file-provider-record-mapper'
import { IndexedSourceResetReasons, IndexedSourceScanReasons } from '@talex-touch/utils/search'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import type * as SqliteRetryModule from '../../../../db/sqlite-retry'
import type * as DbUtilsModule from '../../../../db/utils'

const {
  transportOn,
  appTaskWaitForIdle,
  watchServiceInitialize,
  watchServiceEnsure,
  filePersistenceWaitUntilReady,
  filePersistencePersistEntries,
  filePersistenceUpsertFiles,
  filePersistenceUpdateFileMetadata,
  filePersistenceUpsertScanProgress,
  filePersistenceRemoveFileRecords,
  filePersistenceRemoveMissingFileSearchRecords,
  filePersistenceRemoveFileExtensions,
  filePersistenceGetStatus,
  filePersistenceHasPendingWork,
  filePersistenceDrain,
  runtimeApplyBatch,
  runtimeCleanupSource,
  runtimeCountSource,
  runtimePublishContentCleared,
  runtimePublishFileDeletionCommit,
  runtimeDrainSource,
  runtimeScanSource,
  runtimeWithMutationLease,
  fileScanBatches
} = vi.hoisted(() => {
  // Stands in for IndexingRuntime.withSourceMutationLease: every call owns its
  // own lease id, so tests can tell which work a runtime-gated job was admitted
  // under.
  let fixtureLeaseSequence = 0
  return {
    transportOn: vi.fn(),
    appTaskWaitForIdle: vi.fn(async () => true),
    watchServiceInitialize: vi.fn(),
    watchServiceEnsure: vi.fn(async () => undefined),
    filePersistenceWaitUntilReady: vi.fn(async () => undefined),
    filePersistencePersistEntries: vi.fn(async () => ({})),
    filePersistenceUpsertFiles: vi.fn(async () => []),
    filePersistenceUpdateFileMetadata: vi.fn(async (records: Array<Record<string, unknown>>) => ({
      requested: records.length,
      updated: records.length,
      missingFileIds: [] as number[]
    })),
    filePersistenceUpsertScanProgress: vi.fn(async () => 0),
    filePersistenceRemoveFileRecords: vi.fn(async () => ({
      deletedRecords: [],
      removedIndexedItems: 0,
      commitId: null,
      deferred: false
    })),
    filePersistenceRemoveMissingFileSearchRecords: vi.fn(async () => ({
      deletedRecords: [],
      removedIndexedItems: 0,
      commitId: null,
      deferred: false
    })),
    filePersistenceRemoveFileExtensions: vi.fn(async () => undefined),
    filePersistenceGetStatus: vi.fn(async () => null),
    filePersistenceHasPendingWork: vi.fn(() => false),
    filePersistenceDrain: vi.fn(async () => undefined),
    runtimeApplyBatch: vi.fn<() => Promise<{ indexedItemCount?: number } | undefined>>(
      async () => undefined
    ),
    runtimeCleanupSource: vi.fn(async () => 0),
    runtimeCountSource: vi.fn(async () => 0),
    runtimePublishContentCleared: vi.fn(async () => undefined),
    runtimePublishFileDeletionCommit: vi.fn(async () => undefined),
    runtimeDrainSource: vi.fn(async () => undefined),
    runtimeScanSource: vi.fn(async () => undefined),
    runtimeWithMutationLease: vi.fn(
      async (operation: (leaseId: string) => Promise<unknown>): Promise<unknown> => {
        fixtureLeaseSequence += 1
        return await operation(`fixture-lease-${fixtureLeaseSequence}`)
      }
    ),
    fileScanBatches: vi.fn()
  }
})

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) => `/tmp/tuff-file-provider-${name}`)
  },
  shell: {
    openPath: vi.fn()
  }
}))

vi.mock('@talex-touch/tuff-native/file-index', () => ({
  getFileIndexSupport: vi.fn(() => ({
    supported: false,
    platform: process.platform,
    hasBulkScanner: false,
    hasNativeFsevents: false,
    hasNativeSpotlight: false,
    hasNativeFrontmostApp: false,
    reason: 'mocked-sqlite-startup-suite'
  })),
  getFseventsVolumeCheckpoint: vi.fn(() => ({
    supported: false,
    volumeUuid: null,
    currentEventId: null
  })),
  createNativeFileArena: vi.fn(() => null),
  createNativeFsEventsWatcher: vi.fn(() => null),
  scanDirectoryBulk: vi.fn(async () => ({
    entries: [],
    fileCount: 0,
    dirCount: 0,
    skippedCount: 0,
    errorCount: 0,
    durationMs: 0,
    backend: 'mock'
  }))
}))

vi.mock('@talex-touch/utils/common/logger', () => ({
  loggerManager: {
    getLogger: vi.fn(() => ({
      setEnabled: vi.fn()
    }))
  },
  getLogger: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn()
  }))
}))

vi.mock('@talex-touch/utils/transport/main', () => ({
  getTuffTransportMain: vi.fn(() => ({
    on: transportOn,
    broadcast: vi.fn()
  }))
}))

vi.mock('../../../../db/utils', () => ({
  createDbUtils: vi.fn((db) => {
    // With the split off the real util's file-index read home is the primary handle. Startup
    // reads content residue through it, and these fixtures own no content: answer "none".
    const fileIndexReadHome = { all: vi.fn(async () => []) }
    return {
      getDb: () => db,
      getAuxDb: () => db,
      getFileIndexReadDb: () => fileIndexReadHome
    }
  })
}))

vi.mock('../../../../service/app-task-gate', () => ({
  appTaskGate: {
    waitForIdle: appTaskWaitForIdle,
    isActive: vi.fn(() => false)
  }
}))

vi.mock('../../../../db/db-write-scheduler', () => ({
  dbWriteScheduler: {
    schedule: vi.fn((_label: string, operation: () => Promise<unknown>) => operation()),
    waitForCapacity: vi.fn(async () => undefined),
    hasInteractiveWrites: vi.fn(() => false)
  }
}))

vi.mock('../../../../db/sqlite-retry', async (importOriginal) => {
  const actual = await importOriginal<typeof SqliteRetryModule>()
  return {
    ...actual,
    isSqliteBusyError: vi.fn((error: unknown) => actual.isSqliteBusyError(error)),
    withSqliteRetry: vi.fn((operation: () => Promise<unknown>) => operation())
  }
})

vi.mock('./embedding-service', () => ({
  EmbeddingService: vi.fn(function () {
    return {
      semanticSearch: vi.fn(async () => []),
      close: vi.fn(async () => undefined),
      // Read by the indexed-source evidence: null while embedding runs.
      getUsageLimitPause: vi.fn(() => null)
    }
  })
}))

vi.mock('./services/file-provider-watch-service', () => ({
  FileProviderWatchService: vi.fn().mockImplementation(function (deps) {
    return {
      // Constructor deps stash: the provider singleton constructs its services
      // once at import, and afterEach's vi.clearAllMocks() wipes the
      // constructor's mock.calls — the instance field survives.
      __deps: deps,
      loadFileIndexSettings: vi.fn(),
      // A profile that never changed the file-index settings: derive from the real defaults so a
      // new settings field cannot be silently missing from this fixture.
      getCurrentSettings: vi.fn(() => ({ ...DEFAULT_FILE_INDEX_SETTINGS })),
      getWatchPaths: vi.fn(() => deps.baseWatchPaths),
      getNormalizedWatchPaths: vi.fn(() => deps.baseWatchPaths),
      getPendingPermissionPaths: vi.fn(() => []),
      isWatchPathRegistered: vi.fn(() => false),
      isFileSystemSubscribed: vi.fn(() => false),
      initializeBackgroundTaskService: watchServiceInitialize,
      ensureFileSystemWatchers: watchServiceEnsure,
      shouldRunAutoIndexing: vi.fn(async () => ({ allowed: false, reason: 'test' })),
      applyWatchPaths: vi.fn(),
      // The provider awaits the durable settings write; the mock mirrors the class API so a path
      // that updates the setting cannot fall through to "not a function".
      updateFileIndexSettings: vi.fn(async (patch: Partial<FileIndexSettings>) => ({
        ...DEFAULT_FILE_INDEX_SETTINGS,
        ...patch
      })),
      dispose: vi.fn()
    }
  })
}))

vi.mock('./services/file-provider-opener-service', () => ({
  FileProviderOpenerService: vi.fn(function () {
    return {
      getOpenerForExtension: vi.fn(async () => null),
      // Shutdown drains the opener's own in-flight writes before it resolves; the provider awaits it.
      close: vi.fn(async () => undefined)
    }
  })
}))

vi.mock('./workers/file-reconcile-worker-client', () => ({
  FileReconcileWorkerClient: vi.fn(function () {
    return {
      getStatus: vi.fn(async () => null),
      shutdown: vi.fn()
    }
  })
}))

vi.mock('./workers/file-scan-worker-client', () => ({
  FileScanWorkerClient: vi.fn(function () {
    return {
      scanBatches: fileScanBatches,
      getStatus: vi.fn(async () => null),
      shutdown: vi.fn()
    }
  })
}))

vi.mock('./workers/icon-worker-client', () => ({
  IconWorkerClient: vi.fn(function () {
    return {
      getStatus: vi.fn(async () => null),
      shutdown: vi.fn(),
      extract: vi.fn(async () => null)
    }
  })
}))

vi.mock('./workers/thumbnail-worker-client', () => ({
  ThumbnailWorkerClient: vi.fn(function () {
    return {
      getStatus: vi.fn(async () => null),
      shutdown: vi.fn(),
      generate: vi.fn(async () => ({ status: 'unsupported', reason: 'test', durationMs: 0 }))
    }
  })
}))

import { operationalErrorService } from '../../../observability'
import { FileProviderEnrichmentResumeService } from './services/file-provider-enrichment-resume-service'
import {
  FileProviderIndexSchedulerService,
  type FileProviderIndexSchedulerDeps,
  type FileProviderIndexSchedulerFile
} from './services/file-provider-index-scheduler-service'
import { fileProvider, resolveFileProviderBaseWatchPaths } from './file-provider'
import { recordRuntimeWriteSnapshot } from './services/file-provider-runtime-evidence'
import {
  FileProviderMaintenanceService,
  type FileProviderMaintenanceDeps
} from './services/file-provider-maintenance-service'
import { FileProviderContentCapacityService } from './services/file-provider-content-capacity-service'
import { FileProviderContentIndexPolicyService } from './services/file-provider-content-index-policy-service'
import { FileProviderIndexRuntimeService } from './services/file-provider-index-runtime-service'
import {
  FileProviderBootPassService,
  type FileProviderBootPassServiceDeps
} from './services/file-provider-boot-pass-service'
import type { FileProviderIndexRuntimeServiceDeps } from './services/file-provider-index-runtime-service'

const capacityFixture = fileProvider as unknown as {
  contentIndexPolicyService: FileProviderContentIndexPolicyService
  initializationContext: FileProviderIndexingLifecycleTestApi['initializationContext']
  fileIndexSettings: FileIndexSettings
}
// These provider-owned instances were built with named constructor DI contracts.
const policyConstruction = capacityFixture.contentIndexPolicyService as unknown as {
  deps: ConstructorParameters<typeof FileProviderContentIndexPolicyService>[0]
}
const contentPolicyDependencies = policyConstruction.deps
const capacityConstruction = contentPolicyDependencies.capacity as unknown as {
  deps: ConstructorParameters<typeof FileProviderContentCapacityService>[0]
}
const capacityDependencies = capacityConstruction.deps
const initialContentSettings = { ...capacityFixture.fileIndexSettings }

async function admitContentFixture(): Promise<void> {
  capacityFixture.fileIndexSettings = {
    ...capacityFixture.fileIndexSettings,
    contentIndexingEnabled: true
  }
  // Use the actual provider writer-volume resolver with an explicit healthy statfs
  // boundary, not the workstation's nearly-full disk or a bypassed admission check.
  await expect(capacityFixture.contentIndexPolicyService.checkAdmission(true)).resolves.toBe(true)
}

// Production shutdown is terminal. This singleton-based suite owns a fresh maintenance
// instance per case rather than reviving an aborted production controller or stale timers.
const maintenanceFixture = fileProvider as unknown as {
  maintenanceService: FileProviderMaintenanceService
}
// The provider-owned instance was built with this named DI contract; TS hides its private slot.
const maintenanceConstruction = maintenanceFixture.maintenanceService as unknown as {
  deps: FileProviderMaintenanceDeps
}
const maintenanceDependencies = maintenanceConstruction.deps
const ownedDeferredReleases = new Set<() => void>()

interface MutableFileProvider {
  prepareForSearchIndexShutdown: () => Promise<void>
  isInitializing: Promise<unknown> | null
  shuttingDown: boolean
  onLoad: (context: {
    touchApp: { channel: unknown }
    databaseManager: { getDb: () => unknown; filePath: string }
    searchIndex: unknown
  }) => Promise<void>
  onSearch: (
    query: { text: string; inputs: unknown[] },
    signal: AbortSignal
  ) => Promise<{ items: unknown[] }>
  backgroundStartupPromise: Promise<void> | null
  backgroundStartupReady: boolean
  backgroundStartupError: Error | null
  backgroundStartupFailure: { code: string; retryable: boolean; reportId: string } | null
  openersChannelRegistered: boolean
  getIndexingStatus: () => {
    startupReady?: boolean
    startupPending?: boolean
    startupErrorCode?: string | null
  }
  setFilePersistencePort: (port: FilePersistencePort | null) => void
  setIndexedSourceRuntimeMutationDelegate: (delegate: unknown | null) => void
  bootPassService: FileProviderBootPassService
}

interface FileProviderShutdownTestApi extends MutableFileProvider {
  fileScanWorker: { shutdown: () => void }
  fileIndexWorker: { shutdown: () => void }
  reconcileWorker: { shutdown: () => void }
}

interface FileProviderIndexingLifecycleTestApi extends MutableFileProvider {
  ensureFileSystemWatchers: () => Promise<void>
  startIndexing: (
    source: 'auto' | 'manual',
    options?: {
      onRecordBatch?: (batch: {
        sourceId: string
        records: unknown[]
        done?: boolean
      }) => void | Promise<void>
      onDelta?: (delta: unknown) => void | Promise<void>
    }
  ) => Promise<{
    added: number
    changed: number
    deleted: number
    skipped: number
    errors: number
  }>
  scanIndexedSource: (request: { sourceId: string; reason: string }) => Promise<{
    batches: Array<{
      sourceId: string
      records: unknown[]
      done?: boolean
    }>
  } | null>
  reconcileIndexedSource: (request: { sourceId: string }) => Promise<{
    sourceId: string
    added: number
    changed: number
    deleted: number
    skipped: number
    errors: number
    startedAt: number
    completedAt: number
    reason?: string
  }>
  rebuildIndex: (request?: { force?: boolean }) => Promise<{
    success: boolean
    reason?: string
    error?: string
  }>
  isInitializing: Promise<unknown> | null
  initializationContext: {
    databaseManager: {
      getDb: () => unknown
      getSearchDatabaseFilePath: () => string
      filePath: string
    }
    searchIndex: unknown
    touchApp: { channel: unknown }
  } | null
  dbUtils: unknown | null
  searchIndex: unknown | null
  databaseFilePath: string | null
  embeddingService: { semanticSearch: (query: string, limit: number) => Promise<unknown[]> } | null
  getBatteryLevel: () => Promise<null>
  getIndexedSourceEvidence: () => Promise<
    Array<{
      id: string
      label: string
      status: string
      itemCount?: number
      lastCheckedAt?: number
      reason?: string
      metadata?: Record<string, unknown>
    }>
  >
  incrementalPersistSnapshotService: IndexedWriteFlushSnapshotService<FileProviderRuntimeWriteSnapshot>
  ftsWriteSnapshotService: IndexedWriteFlushSnapshotService<FileProviderRuntimeWriteSnapshot>
  ftsDeleteSnapshotService: IndexedWriteFlushSnapshotService<FileProviderRuntimeWriteSnapshot>
  setIndexedSourceRuntimeResetDelegate: (
    delegate:
      | null
      | ((request: {
          sourceId: string
          reason: Extract<
            IndexedSourceResetReason,
            | typeof IndexedSourceResetReasons.ManualRebuild
            | typeof IndexedSourceResetReasons.SchemaMigration
            | typeof IndexedSourceResetReasons.IntegrityRepair
          >
          clearSearchIndex?: boolean
          clearScanProgress?: boolean
        }) => Promise<{
          sourceId: string
          reason: Extract<
            IndexedSourceResetReason,
            | typeof IndexedSourceResetReasons.ManualRebuild
            | typeof IndexedSourceResetReasons.SchemaMigration
            | typeof IndexedSourceResetReasons.IntegrityRepair
          >
          clearedSearchIndex: boolean
          clearedScanProgress: boolean
          scanProgressRows?: number
          startedAt: number
          completedAt: number
        }>)
  ) => void
  runIntegrityCheck: (db: {
    select: (selection: unknown) => {
      from: (table: unknown) => {
        where: (condition: unknown) => Promise<Array<{ cnt: number }>>
      }
    }
    all: (query: unknown) => Promise<Array<{ cnt: number }>>
  }) => Promise<void>
  countSearchIndexByProvider: (providerId: string, reason: string) => Promise<number>
  lastIntegritySnapshot: {
    needsRebuild: boolean
    clearedSearchIndex: boolean
    clearedScanProgress: boolean
    resetReason?: string | null
    resetScanProgressRows?: number
  } | null
  isWithinWatchRoots: (rawPath: string) => boolean
  buildFileRecord: (rawPath: string) => Promise<{
    path: string
    name: string
    displayName?: string | null
    extension?: string | null
    size?: number | null
    mtime: Date | number | string
    ctime: Date | number | string
    lastIndexedAt?: Date | number | string
    type: string
    isDir: boolean
  } | null>
  handleIndexedSourceWatchEvent: (event: {
    sourceId?: string
    action: 'add' | 'change' | 'delete'
    path: string
    occurredAt: number
  }) => Promise<
    Array<{
      sourceId: string
      action: 'add' | 'change' | 'delete'
      record?: unknown
      stableKey?: string
      path?: string
      reason?: string
    }>
  >
}

function createDeferred<T>(): {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
} {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type FileProviderLeaseRecoveryTestApi = FileProviderIndexingLifecycleTestApi & {
  drainIndexedSourceMutations: (reason: string, mutationLeaseId?: string) => Promise<void>
  waitForSearchIndexDrain: (reason: string, mutationLeaseId?: string) => Promise<void>
  fileIndexSettings: FileIndexSettings
  scheduleIndexing: (
    files: Array<{ id?: number | null; path: string; name: string }>,
    reason: string,
    mutationLeaseId?: string
  ) => Promise<{ accepted: number; deferred: number }>
  indexRuntimeService: {
    scheduleFlush: (delayMs: number, reason: string) => void
  }
  enqueueContentIndexing: (
    files: Array<{ id?: number | null; path: string; name: string }>,
    reason: string,
    mutationLeaseId?: string
  ) => Promise<{ accepted: number; deferred: number }>
  markContentEnrichmentPending: (
    files: Array<{ id?: number | null; path: string; name: string }>,
    mutationLeaseId?: string
  ) => Promise<void>
  publishCommittedWorkerRecords: (entries: unknown[]) => Promise<number>
  indexSchedulerService: {
    drain: (timeoutMs?: number, mutationLeaseId?: string) => Promise<void>
    getDrainTimeoutMs: (scoped: boolean) => number
    cancelLease: (mutationLeaseId: string) => void
    schedule: (
      files: FileProviderIndexSchedulerFile[],
      reason: string,
      mutationLeaseId?: string
    ) => { accepted: number; deferred: number }
  }
  fileIndexWorker: {
    cancelLease: (mutationLeaseId: string) => number
  }
  pendingIndexWorkerResults: Map<number, { mutationLeaseId?: string }>
  inflightIndexWorkerResults: Map<number, { mutationLeaseId?: string }>
  cancelledIndexWorkerMutationLeases: Set<string>
  resetIndexedSourceRuntimeState: (request: unknown) => Promise<unknown>
}

function createWorkerResult(fileId: number, mutationLeaseId: string) {
  return {
    type: 'file' as const,
    taskId: `task-${fileId}`,
    fileId,
    mutationLeaseId,
    fileUpdate: null,
    progress: {
      status: 'completed',
      progress: 1,
      startedAt: 1,
      updatedAt: 2,
      processedBytes: 1,
      totalBytes: 1,
      lastError: null
    },
    indexItem: {
      itemId: `/tmp/lease-${fileId}.txt`,
      providerId: 'file-provider',
      type: 'file',
      name: `lease-${fileId}.txt`,
      displayName: `Lease ${fileId}`,
      path: `/tmp/lease-${fileId}.txt`,
      extension: '.txt',
      keywords: [],
      tags: []
    }
  }
}

function createContext() {
  return {
    touchApp: { channel: {} },
    databaseManager: {
      getDb: () => ({}),
      getSearchDb: () => ({}),
      isSearchSplitEnabled: () => false,
      getSearchDatabaseFilePath: () => '/tmp/tuff-file-provider-search-index.db',
      filePath: '/tmp/tuff-file-provider-db'
    },
    searchIndex: {}
  }
}

function createFilePersistencePort(): FilePersistencePort {
  return {
    waitUntilReady: filePersistenceWaitUntilReady,
    persistEntries: filePersistencePersistEntries,
    upsertFiles: filePersistenceUpsertFiles,
    updateFileMetadata: filePersistenceUpdateFileMetadata,
    upsertScanProgress: filePersistenceUpsertScanProgress,
    removeFileRecords: filePersistenceRemoveFileRecords,
    removeMissingFileSearchRecords: filePersistenceRemoveMissingFileSearchRecords,
    listPendingFileDeletionCommits: async () => ({ commits: [], deferred: false }),
    acknowledgeFileDeletionCommits: async () => ({ acknowledged: 0, deferred: false }),
    removeFileExtensions: filePersistenceRemoveFileExtensions,
    getStatus: filePersistenceGetStatus,
    hasPendingWork: filePersistenceHasPendingWork,
    drain: filePersistenceDrain
  } as unknown as FilePersistencePort
}

function installRuntimeDependencies(provider: FileProviderIndexingLifecycleTestApi): void {
  provider.setFilePersistencePort(createFilePersistencePort())
  provider.setIndexedSourceRuntimeMutationDelegate({
    withMutationLease: runtimeWithMutationLease,
    publishFileDeletionCommit: runtimePublishFileDeletionCommit,
    applyBatch: runtimeApplyBatch,
    applyBatchWithPersistence: async () => ({ persistedCount: 0 }),
    cleanupSource: runtimeCleanupSource,
    countSource: runtimeCountSource,
    publishContentCleared: runtimePublishContentCleared,
    drainSource: runtimeDrainSource,
    scanSource: runtimeScanSource
  })
  provider.setIndexedSourceRuntimeResetDelegate(async (request) => ({
    sourceId: request.sourceId,
    reason: request.reason,
    clearedSearchIndex: request.clearSearchIndex === true,
    clearedScanProgress: request.clearScanProgress === true,
    scanProgressRows: 0,
    startedAt: 1,
    completedAt: 2
  }))
}

/**
 * Deferred work that a previous test scheduled on the provider singleton survives
 * `vi.clearAllMocks()`: the index runtime's flush timer and the asset service's legacy icon
 * migration timer both live in private fields.
 *
 * A leaked flush timer is not merely noise. While one is pending every later `scheduleFlush()`
 * is ignored, so the batch-completion barrier can never drive its own flush; and once a
 * fake-timer test has run, the field holds a dead handle from the discarded clock, which keeps
 * `scheduleFlush()` a no-op for the rest of the file. A leaked migration timer would run a real
 * startup task during an unrelated later test.
 */
function cancelScheduledProviderWork(provider: MutableFileProvider): void {
  const internals = provider as unknown as {
    indexRuntimeService?: {
      flushRuntime?: { flushTimer?: unknown; flushing?: boolean; retryCount?: number }
      activeFlushes?: number
      explicitFlushNotBefore?: number
    }
    assetService?: { iconMigrationScheduled?: boolean; iconMigrationTimer?: unknown }
  }

  const flushRuntime = internals.indexRuntimeService?.flushRuntime
  if (flushRuntime) {
    if (flushRuntime.flushTimer) clearTimeout(flushRuntime.flushTimer as NodeJS.Timeout)
    flushRuntime.flushTimer = null
    flushRuntime.flushing = false
    flushRuntime.retryCount = 0
  }
  if (internals.indexRuntimeService) {
    internals.indexRuntimeService.activeFlushes = 0
    internals.indexRuntimeService.explicitFlushNotBefore = 0
  }

  const assetService = internals.assetService
  if (assetService) {
    if (assetService.iconMigrationTimer)
      clearTimeout(assetService.iconMigrationTimer as NodeJS.Timeout)
    assetService.iconMigrationTimer = null
    // The once-per-boot guard must be re-armed, not just cancelled, or only the first startup
    // test in the file would ever schedule the migration.
    assetService.iconMigrationScheduled = false
  }
}

function resetProviderState(provider: MutableFileProvider): void {
  cancelScheduledProviderWork(provider)
  provider.backgroundStartupPromise = null
  provider.backgroundStartupReady = false
  provider.backgroundStartupError = null
  provider.backgroundStartupFailure = null
  provider.isInitializing = null
  provider.shuttingDown = false
  provider.openersChannelRegistered = false
  // The boot passes are once-per-boot, and the provider is a module singleton: without a fresh
  // service every later startup test would inherit the first one's timers and flags.
  provider.bootPassService.cancel()
  provider.bootPassService = new FileProviderBootPassService(
    (provider.bootPassService as unknown as { deps: FileProviderBootPassServiceDeps }).deps
  )
}

beforeEach(async () => {
  capacityFixture.contentIndexPolicyService.dispose()
  capacityFixture.initializationContext = createContext()
  capacityFixture.fileIndexSettings = { ...initialContentSettings }
  const capacity = new FileProviderContentCapacityService({
    ...capacityDependencies,
    statfs: async (directory) => {
      if (directory !== path.dirname(createContext().databaseManager.getSearchDatabaseFilePath())) {
        throw new Error('Unexpected fixture index volume')
      }
      return { bavail: 8n * 1024n ** 3n, bsize: 1n }
    }
  })
  capacityFixture.contentIndexPolicyService = new FileProviderContentIndexPolicyService({
    ...contentPolicyDependencies,
    capacity
  })
  await capacity.check(true)
  await maintenanceFixture.maintenanceService.stop()
  resetProviderState(fileProvider as unknown as FileProviderIndexingLifecycleTestApi)
  maintenanceFixture.maintenanceService = new FileProviderMaintenanceService(
    maintenanceDependencies
  )
  installRuntimeDependencies(fileProvider as unknown as FileProviderIndexingLifecycleTestApi)
})

afterEach(async () => {
  capacityFixture.contentIndexPolicyService.dispose()
  const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi
  for (const release of ownedDeferredReleases) release()
  ownedDeferredReleases.clear()
  markSearchActivity(0)
  provider.shuttingDown = true
  await maintenanceFixture.maintenanceService.stop()
  await provider.backgroundStartupPromise?.catch(() => undefined)
  resetProviderState(provider)
  vi.useRealTimers()
  provider.setFilePersistencePort(null)
  provider.setIndexedSourceRuntimeMutationDelegate(null)
  provider.setIndexedSourceRuntimeResetDelegate(null)
  vi.clearAllMocks()
  appTaskWaitForIdle.mockResolvedValue(true)
  filePersistenceWaitUntilReady.mockResolvedValue(undefined)
  filePersistencePersistEntries.mockResolvedValue({})
  filePersistenceUpsertFiles.mockResolvedValue([])
  filePersistenceUpdateFileMetadata.mockImplementation(
    async (records: Array<Record<string, unknown>>) => ({
      requested: records.length,
      updated: records.length,
      missingFileIds: [] as number[]
    })
  )
  filePersistenceUpsertScanProgress.mockResolvedValue(0)
  filePersistenceRemoveFileRecords.mockResolvedValue({
    deletedRecords: [],
    removedIndexedItems: 0,
    commitId: null,
    deferred: false
  })
  filePersistenceRemoveMissingFileSearchRecords.mockResolvedValue({
    deletedRecords: [],
    removedIndexedItems: 0,
    commitId: null,
    deferred: false
  })
  filePersistenceRemoveFileExtensions.mockResolvedValue(undefined)
  filePersistenceGetStatus.mockResolvedValue(null)
  filePersistenceHasPendingWork.mockReturnValue(false)
  filePersistenceDrain.mockResolvedValue(undefined)
  runtimeApplyBatch.mockResolvedValue(undefined)
  runtimeCleanupSource.mockResolvedValue(0)
  runtimeCountSource.mockResolvedValue(0)
  runtimePublishContentCleared.mockResolvedValue(undefined)
  runtimePublishFileDeletionCommit.mockResolvedValue(undefined)
  runtimeDrainSource.mockResolvedValue(undefined)
  runtimeScanSource.mockResolvedValue(undefined)
})

describe('file-provider startup readiness', () => {
  it('can override base watch roots for isolated packaged evidence', () => {
    const roots = resolveFileProviderBaseWatchPaths({
      envValue: ['/tmp/tuff-r3-fixture', ' /tmp/tuff-r3-fixture ', '/tmp/tuff-r3-other'].join(
        path.delimiter
      ),
      getPath: vi.fn(() => {
        throw new Error('default paths should not be read')
      })
    })

    expect(roots).toEqual([
      path.resolve('/tmp/tuff-r3-fixture'),
      path.resolve('/tmp/tuff-r3-other')
    ])
  })

  it('matches the full scan when a personal build directory gains a project marker', async () => {
    // Deliberately not os.tmpdir(): /tmp and /var are unconditional system paths, so a temp fixture
    // would be rejected for the wrong reason and never exercise the context-dependent `build` rule
    // that the realtime record builder must share with the snapshot scanner.
    const fixtureRoot = await fs.mkdtemp(path.join(os.homedir(), 'tuff-file-record-parity-'))
    const buildDir = path.join(fixtureRoot, 'build')
    const filePath = path.join(buildDir, 'note.txt')
    const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi

    try {
      await fs.mkdir(buildDir, { recursive: true })
      await fs.writeFile(filePath, 'meeting notes')

      // No project marker beside `build`: the file is ordinary user content and must be indexed.
      expect(await provider.buildFileRecord(filePath)).toMatchObject({
        path: filePath,
        name: 'note.txt'
      })

      await fs.writeFile(path.join(fixtureRoot, 'package.json'), '{}')

      // Same file, same automatic path: `build` is now a project directory and must be excluded.
      expect(await provider.buildFileRecord(filePath)).toBeNull()
    } finally {
      await fs.rm(fixtureRoot, { recursive: true, force: true })
    }
  })

  it('registers channels without blocking on search-index worker or filesystem watcher roots', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const provider = fileProvider as unknown as MutableFileProvider
    const activityId = 'startup:readiness-foreground'
    const release = (): void => {
      endForegroundSearchActivity(activityId)
      markSearchActivity(0)
    }
    ownedDeferredReleases.add(release)
    beginForegroundSearchActivity(activityId)
    let startup: Promise<void> | null = null
    try {
      await provider.onLoad(createContext())
      startup = provider.backgroundStartupPromise
      expect(transportOn).toHaveBeenCalledTimes(1)
      // Startup's cooperative hop remains real; Date and its idle polling timer are controlled.
      await new Promise<void>((resolve) => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(3000)
      expect(filePersistenceWaitUntilReady).not.toHaveBeenCalled()
      expect(watchServiceInitialize).not.toHaveBeenCalled()
      expect(watchServiceEnsure).not.toHaveBeenCalled()
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({
          startupReady: false,
          startupPending: true,
          startupErrorCode: null
        })
      )
      endForegroundSearchActivity(activityId)
      await vi.advanceTimersByTimeAsync(100)
      await startup
      expect(filePersistenceWaitUntilReady).toHaveBeenCalledTimes(1)
      expect(watchServiceInitialize).toHaveBeenCalledTimes(1)
      expect(watchServiceEnsure).toHaveBeenCalledTimes(1)
      expect(transportOn).toHaveBeenCalledTimes(1)
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({
          startupReady: true,
          startupPending: false,
          startupErrorCode: null
        })
      )
    } finally {
      release()
      await vi.advanceTimersByTimeAsync(100)
      await startup?.catch(() => undefined)
      ownedDeferredReleases.delete(release)
    }
  })

  it('stops auto indexing when shutdown starts during watcher setup', async () => {
    const provider = fileProvider as unknown as FileProviderShutdownTestApi & {
      runAutoIndexing: () => Promise<boolean>
      watchService: {
        shouldRunAutoIndexing: () => Promise<{ allowed: boolean }>
        dispose?: () => void
      }
    }
    const watcherSetup = createDeferred<void>()
    const originalShouldRunAutoIndexing = provider.watchService.shouldRunAutoIndexing
    const originalDispose = provider.watchService.dispose
    let autoIndexing: Promise<boolean> | null = null

    resetProviderState(provider)
    provider.watchService.shouldRunAutoIndexing = vi.fn(async () => ({ allowed: true }))
    provider.watchService.dispose = vi.fn()
    watchServiceEnsure.mockImplementationOnce(() => watcherSetup.promise as never)

    try {
      autoIndexing = provider.runAutoIndexing()
      await vi.waitFor(() => expect(watchServiceEnsure).toHaveBeenCalledTimes(1))

      await provider.prepareForSearchIndexShutdown()
      watcherSetup.resolve(undefined)

      await expect(autoIndexing).resolves.toBe(false)
      expect(runtimeScanSource).not.toHaveBeenCalled()
    } finally {
      watcherSetup.resolve(undefined)
      await autoIndexing?.catch(() => undefined)
      provider.watchService.shouldRunAutoIndexing = originalShouldRunAutoIndexing
      provider.watchService.dispose = originalDispose
    }
  })

  it('cancels deferred startup at shutdown without waiting for a live foreground search or initializing workers/watchers', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const provider = fileProvider as unknown as FileProviderShutdownTestApi
    const activityId = 'startup:shutdown-foreground'
    const release = (): void => {
      endForegroundSearchActivity(activityId)
      markSearchActivity(0)
    }
    ownedDeferredReleases.add(release)
    beginForegroundSearchActivity(activityId)
    const scanWorkerShutdown = vi.spyOn(provider.fileScanWorker, 'shutdown')
    const indexWorkerShutdown = vi.spyOn(provider.fileIndexWorker, 'shutdown')
    const reconcileWorkerShutdown = vi.spyOn(provider.reconcileWorker, 'shutdown')
    let startup: Promise<void> | null = null
    let prepare: Promise<void> | null = null
    try {
      await provider.onLoad(createContext())
      startup = provider.backgroundStartupPromise
      await new Promise<void>((resolve) => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(3000)
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({ startupPending: true, startupReady: false })
      )
      prepare = provider.prepareForSearchIndexShutdown()
      await prepare
      expect(hasActiveForegroundSearches()).toBe(true)
      expect(filePersistenceWaitUntilReady).not.toHaveBeenCalled()
      expect(watchServiceInitialize).not.toHaveBeenCalled()
      expect(watchServiceEnsure).not.toHaveBeenCalled()
      expect(scanWorkerShutdown).toHaveBeenCalledTimes(1)
      expect(indexWorkerShutdown).toHaveBeenCalledTimes(1)
      expect(reconcileWorkerShutdown).toHaveBeenCalledTimes(1)
    } finally {
      release()
      await startup?.catch(() => undefined)
      await prepare?.catch(() => undefined)
      scanWorkerShutdown.mockRestore()
      indexWorkerShutdown.mockRestore()
      reconcileWorkerShutdown.mockRestore()
      ownedDeferredReleases.delete(release)
    }
  })

  /**
   * Shutdown must stop admitting content enrichment BEFORE it waits on any producer. A blocked
   * indexing run (a parser/publication barrier) is the worst case: on beta.47 the enrichment
   * scheduler and its read-only worker stayed alive behind that barrier, and admission only closed
   * in the `finally`, i.e. after the wait resolved. The durable pending markers written before
   * admission make closing early recoverable — the next launch resumes every unfinished row — so
   * this asserts the gate is already shut while the producer is still blocked.
   */
  it('closes enrichment admission and its worker before waiting on a blocked indexing producer', async () => {
    const provider = fileProvider as unknown as FileProviderShutdownTestApi &
      FileProviderLeaseRecoveryTestApi
    const originalScheduler = provider.indexSchedulerService
    const originalWorker = provider.fileIndexWorker
    const originalIsInitializing = provider.isInitializing
    const indexing = createDeferred<void>()
    const workerShutdown = vi.fn()
    const indexFiles = vi.fn(
      async (
        _dbPath: string,
        _providerId: string,
        _providerType: string,
        files: Array<{ id: number; path: string; name: string }>
      ) => ({ processed: files.length, failed: 0 })
    )
    // Driven through a fresh scheduler carrying the production dispatch closure, so this proves the
    // gate the provider closes at shutdown rather than leftover state from an earlier test.
    const scheduler = new FileProviderIndexSchedulerService({
      getDatabaseFilePath: () => '/tmp/tuff-file-provider-admission-db',
      getProviderId: () => 'file-provider',
      getProviderType: () => 'file',
      getWatchPaths: () => ['/tmp'],
      indexFiles: dispatchClosureOf(originalScheduler),
      logWarn: vi.fn()
    })

    resetProviderState(provider)
    provider.indexSchedulerService = scheduler
    provider.fileIndexWorker = {
      indexFiles,
      shutdown: workerShutdown,
      cancelLease: vi.fn(() => 0)
    } as unknown as typeof provider.fileIndexWorker
    provider.isInitializing = indexing.promise

    let prepared = false
    const probeFiles = [{ id: 1, path: '/tmp/admission-probe.txt', name: 'admission-probe.txt' }]
    try {
      // Calibration: this exact probe is admitted while the gate is open, so the rejection below can
      // only be the shutdown gate closing — not path filtering or an exhausted capacity budget.
      expect(scheduler.schedule(probeFiles, 'probe', 'lease-before-shutdown')).toEqual({
        accepted: 1,
        deferred: 0
      })

      const prepare = provider.prepareForSearchIndexShutdown().then(() => {
        prepared = true
      })

      // prepareForSearchIndexShutdown's prologue is synchronous: the gates must already be down even
      // though the producer it waits on has not settled.
      expect(prepared).toBe(false)
      expect(workerShutdown).toHaveBeenCalledTimes(1)
      expect(scheduler.schedule(probeFiles, 'probe', 'lease-after-shutdown')).toEqual({
        accepted: 0,
        deferred: 0
      })

      indexing.resolve(undefined)
      await prepare
      expect(prepared).toBe(true)
      // The drain that follows prepare's producer wait must not reopen admission.
      expect(scheduler.schedule(probeFiles, 'probe', 'lease-after-drain')).toEqual({
        accepted: 0,
        deferred: 0
      })
    } finally {
      indexing.resolve(undefined)
      provider.indexSchedulerService = originalScheduler
      provider.fileIndexWorker = originalWorker
      provider.isInitializing = originalIsInitializing
    }
  })

  it('does not report or retain an indexing failure that shutdown cancelled', async () => {
    const provider = fileProvider as unknown as FileProviderShutdownTestApi & {
      startIndexing: (
        source: 'auto' | 'manual',
        runOptions?: { throwOnFailure?: boolean }
      ) => Promise<{ errors: number }>
      dbUtils: unknown
    }
    const originalDbUtils = provider.dbUtils
    const reportSpy = vi.spyOn(operationalErrorService, 'report')
    const failure = new Error('Failed query: UPDATE files SET name = ? params: /tmp/private.txt')

    resetProviderState(provider)
    // The run is genuinely failing; only the shutdown state decides how that failure is treated.
    provider.dbUtils = {
      getFileIndexReadDb: () => {
        throw failure
      }
    }
    provider.shuttingDown = true

    try {
      await expect(provider.startIndexing('auto')).resolves.toEqual(
        expect.objectContaining({ errors: 0 })
      )
      // A cancelled run is recoverable, not a degraded startup: nothing may be reported and no
      // failure may be left behind for the next status poll.
      expect(reportSpy).not.toHaveBeenCalled()
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({ initializationFailed: false, errorCode: null, reportId: null })
      )

      // The runtime path passes throwOnFailure, and it must still observe the cancellation.
      await expect(provider.startIndexing('auto', { throwOnFailure: true })).rejects.toBe(failure)
      expect(reportSpy).not.toHaveBeenCalled()
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({ initializationFailed: false, errorCode: null })
      )
    } finally {
      provider.dbUtils = originalDbUtils
      reportSpy.mockRestore()
    }
  })

  it('does not report or retain an indexing failure cancelled by an aborted scan signal', async () => {
    const provider = fileProvider as unknown as FileProviderShutdownTestApi & {
      startIndexing: (
        source: 'auto' | 'manual',
        runOptions?: { throwOnFailure?: boolean; signal?: AbortSignal }
      ) => Promise<{ errors: number }>
    }
    const reportSpy = vi.spyOn(operationalErrorService, 'report')
    const controller = new AbortController()
    const abortReason = new Error('INDEXED_SOURCE_SCAN_ABORTED:file-provider')
    controller.abort(abortReason)

    resetProviderState(provider)

    try {
      await expect(provider.startIndexing('auto', { signal: controller.signal })).resolves.toEqual(
        expect.objectContaining({ errors: 0 })
      )
      expect(reportSpy).not.toHaveBeenCalled()
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({ initializationFailed: false, errorCode: null })
      )

      await expect(
        provider.startIndexing('auto', { signal: controller.signal, throwOnFailure: true })
      ).rejects.toBe(abortReason)
      expect(reportSpy).not.toHaveBeenCalled()
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({ initializationFailed: false, errorCode: null })
      )
    } finally {
      reportSpy.mockRestore()
    }
  })

  it('keeps a source whose scan filled the index serving watch deltas, and stops rescanning it', async () => {
    const provider = fileProvider as unknown as FileProviderShutdownTestApi & {
      startIndexing: (source: 'auto' | 'manual') => Promise<{ errors: number }>
      runAutoIndexing: () => Promise<boolean>
      dbUtils: unknown
      initializationFailed: boolean
      initializationFailure: unknown
      watchService: { shouldRunAutoIndexing: () => Promise<{ allowed: boolean }> }
    }
    const originalDbUtils = provider.dbUtils
    const originalShouldRunAutoIndexing = provider.watchService.shouldRunAutoIndexing
    const reportSpy = vi.spyOn(operationalErrorService, 'report')
    let failure: Error = new Error('Failed query: INSERT INTO files')
    const full = Object.assign(new Error('SQLITE_FULL: database or disk is full'), {
      code: 'SQLITE_FULL'
    })

    resetProviderState(provider)
    provider.dbUtils = {
      getFileIndexReadDb: () => {
        throw failure
      }
    }
    provider.watchService.shouldRunAutoIndexing = vi.fn(async () => ({ allowed: true }))

    try {
      // Any other failure still stops the source.
      await provider.startIndexing('auto')
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({ initializationFailed: true, errorCode: 'FILE_INDEX_SCAN_FAILED' })
      )

      // `initializationFailed` turns the source's health to `error`, and the runtime then skips its
      // watch events; a full index has to keep applying deletions, which free its pages.
      failure = full
      await provider.startIndexing('auto')
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({
          initializationFailed: false,
          errorCode: 'FILE_INDEX_STORAGE_FULL'
        })
      )
      expect(reportSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ code: 'FILE_INDEX_STORAGE_FULL', retryable: false })
      )

      await expect(provider.runAutoIndexing()).resolves.toBe(false)
      expect(runtimeScanSource).not.toHaveBeenCalled()
    } finally {
      provider.dbUtils = originalDbUtils
      provider.watchService.shouldRunAutoIndexing = originalShouldRunAutoIndexing
      provider.initializationFailed = false
      provider.initializationFailure = null
      reportSpy.mockRestore()
    }
  })

  it('treats transient SQLITE_BUSY scan failures as retryable without latching initializationFailed, and clears prior errors on reset or manual rebuild', async () => {
    const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi & {
      rebuildIndex: (request?: { force?: boolean }) => Promise<{ success: boolean }>
      runAutoIndexing: () => Promise<boolean>
      resetIndexedSourceRuntimeState: (request: {
        sourceId: string
        reason: IndexedSourceResetReason
        clearSearchIndex?: boolean
        clearScanProgress?: boolean
      }) => Promise<{ clearedScanProgress: boolean }>
      dbUtils: unknown
      initializationFailed: boolean
      initializationFailure: unknown
      watchService: { shouldRunAutoIndexing: () => Promise<{ allowed: boolean }> }
    }
    const originalDbUtils = provider.dbUtils
    const originalContext = provider.initializationContext
    const originalShouldRunAutoIndexing = provider.watchService.shouldRunAutoIndexing
    const reportSpy = vi.spyOn(operationalErrorService, 'report')
    const runtimeReset = vi.fn<
      NonNullable<Parameters<typeof provider.setIndexedSourceRuntimeResetDelegate>[0]>
    >(async (request) => ({
      sourceId: request.sourceId,
      reason: request.reason,
      clearedSearchIndex: request.clearSearchIndex === true,
      clearedScanProgress: request.clearScanProgress === true,
      scanProgressRows: 0,
      startedAt: 1,
      completedAt: 2
    }))
    const busyError = Object.assign(new Error('SQLITE_BUSY: database is locked'), {
      code: 'SQLITE_BUSY'
    })
    let shouldFail: Error | null = busyError

    resetProviderState(provider)
    provider.setIndexedSourceRuntimeResetDelegate(runtimeReset)
    provider.watchService.shouldRunAutoIndexing = vi.fn(async () => ({ allowed: true }))
    provider.dbUtils = {
      getFileIndexReadDb: () => {
        if (shouldFail) throw shouldFail
        return {}
      }
    }

    try {
      // 1. Transient SQLITE_BUSY does NOT latch initializationFailed (watch & retry stay alive).
      await expect(provider.startIndexing('auto')).resolves.toEqual(
        expect.objectContaining({ errors: 1 })
      )
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({
          initializationFailed: false,
          errorCode: 'FILE_INDEX_DATABASE_BUSY',
          retryable: true
        })
      )
      expect(reportSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ code: 'FILE_INDEX_DATABASE_BUSY', retryable: true })
      )
      await expect(provider.runAutoIndexing()).resolves.toBe(true)
      expect(runtimeScanSource).toHaveBeenCalledWith(IndexedSourceScanReasons.Startup)
      runtimeScanSource.mockClear()

      // 2. Once contention clears, the next scan succeeds and clears the degraded errorCode.
      shouldFail = null
      provider.dbUtils = null
      await expect(provider.startIndexing('auto')).resolves.toEqual(
        expect.objectContaining({ errors: 0 })
      )
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({
          initializationFailed: false,
          errorCode: null,
          reportId: null
        })
      )

      // 3. After a genuine halting failure (`initializationFailed: true`), manual rebuild clears
      // `initializationFailed` BEFORE invoking `scanSource(ManualRebuild)` so the runtime eligibility
      // check sees a healthy source instead of skipping the rebuild scan with `health:error`.
      shouldFail = new Error('Fatal scan query error')
      provider.dbUtils = {
        getFileIndexReadDb: () => {
          if (shouldFail) throw shouldFail
          return {}
        }
      }
      await provider.startIndexing('auto')
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({
          initializationFailed: true,
          errorCode: 'FILE_INDEX_SCAN_FAILED'
        })
      )

      shouldFail = null
      provider.initializationContext = createContext()
      let statusAtScanIngress: ReturnType<typeof provider.getIndexingStatus> | null = null
      runtimeScanSource.mockImplementationOnce(async () => {
        statusAtScanIngress = provider.getIndexingStatus()
      })

      await expect(provider.rebuildIndex({ force: true })).resolves.toEqual(
        expect.objectContaining({ success: true })
      )
      expect(runtimeReset).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceId: 'file-provider',
          reason: IndexedSourceResetReasons.ManualRebuild,
          clearSearchIndex: true,
          clearScanProgress: true
        })
      )
      expect(runtimeScanSource).toHaveBeenCalledWith(IndexedSourceScanReasons.ManualRebuild)
      expect(statusAtScanIngress).toEqual(
        expect.objectContaining({
          initializationFailed: false,
          errorCode: null,
          reportId: null
        })
      )

      // 4. `resetIndexedSourceRuntimeState` (called by `cleanupFileIndex({ rebuild: true })` via
      // `IndexingRuntime.resetSource` -> `scanSource`) also clears a prior halting failure.
      shouldFail = new Error('Fatal scan query error before cleanup reset')
      await provider.startIndexing('auto')
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({ initializationFailed: true })
      )
      await provider.resetIndexedSourceRuntimeState({
        sourceId: 'file-provider',
        reason: IndexedSourceResetReasons.UserClear,
        clearSearchIndex: true,
        clearScanProgress: true
      })
      expect(provider.getIndexingStatus()).toEqual(
        expect.objectContaining({
          initializationFailed: false,
          errorCode: null,
          reportId: null
        })
      )
    } finally {
      provider.dbUtils = originalDbUtils
      provider.initializationContext = originalContext
      provider.watchService.shouldRunAutoIndexing = originalShouldRunAutoIndexing
      provider.initializationFailed = false
      provider.initializationFailure = null
      reportSpy.mockRestore()
    }
  })

  it('streams SchemaMigration file rows in bounded pages followed by one terminal batch', async () => {
    const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi & {
      dbUtils: {
        getDb: () => {
          select: () => {
            from: () => {
              where: () => {
                orderBy: () => { limit: (count: number) => Promise<unknown[]> }
              }
            }
          }
        }
        getFileIndexReadDb?: () => unknown
      } | null
      streamIndexedSourceSnapshot: (request: {
        sourceId: string
        reason: string
      }) => AsyncIterable<{ sourceId: string; records: unknown[]; done?: boolean }>
    }
    const originalDbUtils = provider.dbUtils
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      id: index + 1,
      path: `/tmp/${index + 1}.txt`,
      name: `${index + 1}.txt`,
      displayName: null,
      extension: '.txt',
      size: index + 1,
      mtime: new Date(1_000 + index),
      type: 'file',
      isDir: false
    }))
    const secondPage = [
      {
        id: 101,
        path: '/tmp/101.txt',
        name: '101.txt',
        displayName: null,
        extension: '.txt',
        size: 101,
        mtime: new Date(1_101),
        type: 'file',
        isDir: false
      }
    ]
    const limit = vi
      .fn<(count: number) => Promise<unknown[]>>()
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(secondPage)
      .mockResolvedValueOnce([])
    const pagedHandle = {
      select: () => ({
        from: () => ({
          where: () => ({ orderBy: () => ({ limit }) })
        })
      })
    }
    provider.dbUtils = {
      getDb: () => pagedHandle,
      // Migration streaming reads through the split-aware read home (same
      // handle as the primary with the split off).
      getFileIndexReadDb: () => pagedHandle
    }

    try {
      const batches: Array<{ sourceId: string; records: unknown[]; done?: boolean }> = []
      for await (const batch of provider.streamIndexedSourceSnapshot({
        sourceId: 'file-provider',
        reason: IndexedSourceScanReasons.SchemaMigration
      })) {
        batches.push(batch)
      }

      expect(batches.map((batch) => ({ records: batch.records.length, done: batch.done }))).toEqual(
        [
          { records: 100, done: undefined },
          { records: 1, done: undefined },
          { records: 0, done: true }
        ]
      )
      expect(limit).toHaveBeenCalledTimes(3)
      expect(limit).toHaveBeenCalledWith(100)
    } finally {
      provider.dbUtils = originalDbUtils
    }
  })
  it('falls back to direct scanning only when the worker fails before its first batch', async () => {
    const provider = fileProvider as unknown as {
      scanDirectoryBatchesWithWorker: (
        path: string,
        excludePaths?: Set<string>
      ) => AsyncIterable<Array<{ path: string }>>
      scanDirectoryBatchesDirectStream: (
        path: string,
        excludePaths?: Set<string>
      ) => AsyncIterable<Array<{ path: string }>>
    }
    const originalDirect = provider.scanDirectoryBatchesDirectStream
    const direct = vi.fn(async function* () {
      yield [{ path: '/tmp/direct.txt' }]
    })
    provider.scanDirectoryBatchesDirectStream = direct
    fileScanBatches.mockImplementation(async function* () {
      throw new Error('worker unavailable')
    })

    try {
      const batches: Array<Array<{ path: string }>> = []
      for await (const batch of provider.scanDirectoryBatchesWithWorker('/tmp')) batches.push(batch)

      expect(batches).toEqual([[{ path: '/tmp/direct.txt' }]])
    } finally {
      provider.scanDirectoryBatchesDirectStream = originalDirect
      fileScanBatches.mockReset()
    }
  })

  it('propagates a worker failure after a yielded batch without replaying direct scan data', async () => {
    const provider = fileProvider as unknown as {
      scanDirectoryBatchesWithWorker: (path: string) => AsyncIterable<Array<{ path: string }>>
      scanDirectoryBatchesDirectStream: (path: string) => AsyncIterable<Array<{ path: string }>>
    }
    const originalDirect = provider.scanDirectoryBatchesDirectStream
    const direct = vi.fn(async function* () {
      yield [{ path: '/tmp/direct.txt' }]
    })
    provider.scanDirectoryBatchesDirectStream = direct
    fileScanBatches.mockImplementation(async function* () {
      yield [{ path: '/tmp/worker.txt' }]
      throw new Error('worker failed after batch')
    })

    try {
      const iterator = provider.scanDirectoryBatchesWithWorker('/tmp')[Symbol.asyncIterator]()
      await expect(iterator.next()).resolves.toEqual({
        value: [{ path: '/tmp/worker.txt' }],
        done: false
      })
      await expect(iterator.next()).rejects.toThrow('worker failed after batch')
      expect(direct).not.toHaveBeenCalled()
    } finally {
      provider.scanDirectoryBatchesDirectStream = originalDirect
      fileScanBatches.mockReset()
    }
  })

  it('closes the worker stream when a direct consumer throws after its first batch', async () => {
    const provider = fileProvider as unknown as {
      scanDirectoryBatchesWithWorker: (path: string) => AsyncIterable<Array<{ path: string }>>
    }
    let workerClosed = false
    fileScanBatches.mockImplementation(async function* () {
      try {
        yield [{ path: '/tmp/worker.txt' }]
        await new Promise<void>(() => {})
      } finally {
        workerClosed = true
      }
    })

    try {
      const iterator = provider.scanDirectoryBatchesWithWorker('/tmp')[Symbol.asyncIterator]()
      await expect(iterator.next()).resolves.toMatchObject({ value: [{ path: '/tmp/worker.txt' }] })
      const consumerError = new Error('consumer failed')
      await expect(iterator.throw?.(consumerError)).rejects.toBe(consumerError)
      expect(workerClosed).toBe(true)
    } finally {
      fileScanBatches.mockReset()
    }
  })

  it('returns a terminal done batch after file indexed source scan', async () => {
    const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi
    const originalEnsureFileSystemWatchers = provider.ensureFileSystemWatchers
    const originalStartIndexing = provider.startIndexing
    const runtimeBatch = {
      sourceId: 'file-provider',
      records: [
        {
          sourceId: 'file-provider',
          recordId: '/tmp/a.txt',
          stableKey: '/tmp/a.txt',
          kind: 'file',
          title: 'a.txt'
        }
      ]
    }

    provider.ensureFileSystemWatchers = vi.fn(async () => undefined)
    provider.startIndexing = vi.fn(async (_source, options) => {
      await options?.onRecordBatch?.(runtimeBatch)
      return {
        added: 1,
        changed: 0,
        deleted: 0,
        skipped: 0,
        errors: 0
      }
    })

    try {
      await expect(
        provider.scanIndexedSource({
          sourceId: 'file-provider',
          reason: IndexedSourceScanReasons.Scheduled
        })
      ).resolves.toEqual({
        batches: [
          runtimeBatch,
          {
            sourceId: 'file-provider',
            records: [],
            done: true
          }
        ]
      })
      expect(provider.startIndexing).toHaveBeenCalledWith(
        'auto',
        expect.objectContaining({
          onRecordBatch: expect.any(Function)
        })
      )
    } finally {
      provider.ensureFileSystemWatchers = originalEnsureFileSystemWatchers
      provider.startIndexing = originalStartIndexing
    }
  })

  it('returns a terminal done batch even when file indexed source scan emits no records', async () => {
    const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi
    const originalEnsureFileSystemWatchers = provider.ensureFileSystemWatchers
    const originalStartIndexing = provider.startIndexing

    provider.ensureFileSystemWatchers = vi.fn(async () => undefined)
    provider.startIndexing = vi.fn(async () => ({
      added: 0,
      changed: 0,
      deleted: 0,
      skipped: 0,
      errors: 0
    }))

    try {
      await expect(
        provider.scanIndexedSource({
          sourceId: 'file-provider',
          reason: IndexedSourceScanReasons.Scheduled
        })
      ).resolves.toEqual({
        batches: [
          {
            sourceId: 'file-provider',
            records: [],
            done: true
          }
        ]
      })
    } finally {
      provider.ensureFileSystemWatchers = originalEnsureFileSystemWatchers
      provider.startIndexing = originalStartIndexing
    }
  })

  it('reports integrity mismatch without mutating Runtime state', async () => {
    const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi
    const originalCountSearchIndexByProvider = provider.countSearchIndexByProvider
    const resetDelegate = vi.fn(async () => ({
      sourceId: 'file-provider',
      reason: IndexedSourceResetReasons.IntegrityRepair,
      clearedSearchIndex: true,
      clearedScanProgress: true,
      scanProgressRows: 2,
      startedAt: 1,
      completedAt: 2
    }))
    const db = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(async () => [{ cnt: 10 }])
        }))
      })),
      all: vi.fn(async () => [])
    }

    provider.countSearchIndexByProvider = vi.fn(async () => 1)
    provider.setIndexedSourceRuntimeResetDelegate(resetDelegate)

    try {
      await provider.runIntegrityCheck(db)

      expect(resetDelegate).not.toHaveBeenCalled()
      expect(provider.lastIntegritySnapshot).toMatchObject({
        needsRebuild: true,
        clearedSearchIndex: false,
        clearedScanProgress: false
      })
    } finally {
      provider.countSearchIndexByProvider = originalCountSearchIndexByProvider
      provider.setIndexedSourceRuntimeResetDelegate(null)
    }
  })

  it('routes manual rebuild reset and scan through Runtime delegates', async () => {
    const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi
    const originalIsInitializing = provider.isInitializing
    const originalInitializationContext = provider.initializationContext
    const originalDbUtils = provider.dbUtils
    const originalGetBatteryLevel = provider.getBatteryLevel
    const originalEnsureFileSystemWatchers = provider.ensureFileSystemWatchers
    const resetDelegate = vi.fn(async () => ({
      sourceId: 'file-provider',
      reason: IndexedSourceResetReasons.ManualRebuild,
      clearedSearchIndex: true,
      clearedScanProgress: true,
      scanProgressRows: 2,
      startedAt: 1,
      completedAt: 2
    }))

    provider.isInitializing = null
    provider.initializationContext = createContext()
    provider.dbUtils = { getDb: () => ({}) }
    provider.getBatteryLevel = vi.fn(async () => null)
    provider.ensureFileSystemWatchers = vi.fn(async () => undefined)
    provider.setIndexedSourceRuntimeResetDelegate(resetDelegate)

    try {
      await expect(provider.rebuildIndex({ force: true })).resolves.toMatchObject({ success: true })

      expect(resetDelegate).toHaveBeenCalledWith({
        sourceId: 'file-provider',
        reason: IndexedSourceResetReasons.ManualRebuild,
        clearScanProgress: true,
        clearSearchIndex: true
      })
      expect(runtimeScanSource).toHaveBeenCalledWith(IndexedSourceScanReasons.ManualRebuild)
    } finally {
      provider.isInitializing = originalIsInitializing
      provider.initializationContext = originalInitializationContext
      provider.dbUtils = originalDbUtils
      provider.getBatteryLevel = originalGetBatteryLevel
      provider.ensureFileSystemWatchers = originalEnsureFileSystemWatchers
      provider.setIndexedSourceRuntimeResetDelegate(null)
    }
  })

  it('adds runtime write summaries to indexed source evidence', async () => {
    const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi
    const originalDbUtils = provider.dbUtils
    const originalSearchIndex = provider.searchIndex

    provider.dbUtils = null
    provider.searchIndex = null
    recordRuntimeWriteSnapshot(provider.incrementalPersistSnapshotService, {
      entries: 3,
      reason: 'incremental.add-change',
      durationMs: 12,
      metadata: {
        requestedRows: 5,
        insertedRows: 2,
        updatedRows: 1,
        unchangedRows: 2,
        storeBoundary: 'incremental-db-persist'
      }
    })
    recordRuntimeWriteSnapshot(provider.ftsWriteSnapshotService, {
      entries: 4,
      reason: 'full-scan',
      durationMs: 8,
      metadata: {
        requestedRows: 4,
        persistedRows: 4,
        storeBoundary: 'fts-write'
      }
    })
    recordRuntimeWriteSnapshot(provider.ftsDeleteSnapshotService, {
      entries: 2,
      reason: 'incremental.delete',
      durationMs: 5,
      metadata: {
        requestedRows: 2,
        removedItems: 2,
        storeBoundary: 'fts-delete'
      }
    })

    try {
      const evidence = await provider.getIndexedSourceEvidence()

      expect(evidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'file-provider:incremental-persist',
            label: 'File incremental DB persist',
            status: 'ready',
            itemCount: 3,
            reason: 'incremental.add-change',
            metadata: expect.objectContaining({
              status: 'flushed',
              entries: 3,
              requestedRows: 5,
              insertedRows: 2,
              updatedRows: 1,
              unchangedRows: 2,
              storeBoundary: 'incremental-db-persist',
              durationMs: 12
            })
          }),
          expect.objectContaining({
            id: 'file-provider:fts-write',
            label: 'File FTS write',
            status: 'ready',
            itemCount: 4,
            reason: 'full-scan',
            metadata: expect.objectContaining({
              status: 'flushed',
              entries: 4,
              requestedRows: 4,
              persistedRows: 4,
              storeBoundary: 'fts-write',
              durationMs: 8
            })
          }),
          expect.objectContaining({
            id: 'file-provider:fts-delete',
            label: 'File FTS delete',
            status: 'ready',
            itemCount: 2,
            reason: 'incremental.delete',
            metadata: expect.objectContaining({
              status: 'flushed',
              entries: 2,
              requestedRows: 2,
              removedItems: 2,
              storeBoundary: 'fts-delete',
              durationMs: 5
            })
          })
        ])
      )
    } finally {
      provider.dbUtils = originalDbUtils
      provider.searchIndex = originalSearchIndex
    }
  })

  it('says in the diagnostics that the AI usage limit paused embedding, and until when', async () => {
    const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi
    const internals = fileProvider as unknown as { embeddingService: unknown }
    const originalDbUtils = provider.dbUtils
    const originalSearchIndex = provider.searchIndex
    const originalEmbedding = internals.embeddingService
    const pausedUntil = Date.parse('2026-10-04T07:00:00.000Z')

    provider.dbUtils = null
    provider.searchIndex = null
    try {
      internals.embeddingService = { getUsageLimitPause: () => null }
      const running = await provider.getIndexedSourceEvidence()
      expect(running.map((row) => row.id)).not.toContain('file-provider:embedding-pause')

      internals.embeddingService = {
        getUsageLimitPause: () => ({
          reason: 'USAGE_LIMIT_REACHED',
          limitKey: 'requestsPerDay',
          pausedUntil
        })
      }
      const paused = await provider.getIndexedSourceEvidence()
      expect(paused).toContainEqual(
        expect.objectContaining({
          id: 'file-provider:embedding-pause',
          label: 'File embedding',
          status: 'degraded',
          reason: 'USAGE_LIMIT_REACHED',
          metadata: { limitKey: 'requestsPerDay', pausedUntil }
        })
      )
    } finally {
      provider.dbUtils = originalDbUtils
      provider.searchIndex = originalSearchIndex
      internals.embeddingService = originalEmbedding
    }
  })

  it('maps file rows into indexed source records', () => {
    const mtime = new Date('2026-05-30T00:00:00.000Z')

    expect(
      mapFileToIndexedSourceRecord(
        {
          path: '/Users/demo/Documents/a.md',
          name: 'a.md',
          displayName: null,
          extension: '.md',
          size: 128,
          mtime,
          type: 'file',
          isDir: false
        },
        fileProvider.id
      )
    ).toEqual({
      sourceId: 'file-provider',
      recordId: '/Users/demo/Documents/a.md',
      stableKey: '/Users/demo/Documents/a.md',
      kind: 'file',
      title: 'a.md',
      subtitle: '/Users/demo/Documents/a.md',
      path: '/Users/demo/Documents/a.md',
      mtime: mtime.getTime(),
      size: 128,
      metadata: {
        extension: '.md',
        type: 'file',
        isDir: false,
        runtimePublication: 'base'
      },
      keywords: ['markdown', 'document', 'note'],
      tags: ['text', 'document', 'code', 'md'],
      search: {
        keywords: [
          { value: 'markdown', priority: 1.05 },
          { value: 'document', priority: 1.05 },
          { value: 'note', priority: 1.05 }
        ]
      }
    })
  })

  it('ignores watch events outside configured roots', async () => {
    const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi
    const originalIsWithinWatchRoots = provider.isWithinWatchRoots

    provider.isWithinWatchRoots = vi.fn(() => false)

    try {
      await expect(
        provider.handleIndexedSourceWatchEvent({
          sourceId: 'file-provider',
          action: 'change',
          path: '/tmp/outside.md',
          occurredAt: 1700000000000
        })
      ).resolves.toEqual([])
    } finally {
      provider.isWithinWatchRoots = originalIsWithinWatchRoots
    }
  })

  it('resolves preview resources only for currently indexed ordinary files', async () => {
    const provider = fileProvider as unknown as {
      dbUtils: unknown
      isWithinWatchRoots: (rawPath: string) => boolean
      resolvePreviewResourcePath: (rawPath: string) => Promise<string | null>
    }
    const originalDbUtils = provider.dbUtils
    const originalIsWithinWatchRoots = provider.isWithinWatchRoots
    const fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-preview-resource-'))
    const indexedFile = path.join(fixtureDir, 'indexed.txt')
    const indexedDirectory = path.join(fixtureDir, 'indexed-directory')
    const rows: Array<{ path: string; type: string }> = []
    const limit = vi.fn(async () => rows)
    const select = vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({ limit }))
      }))
    }))

    await fs.writeFile(indexedFile, 'fixture')
    await fs.mkdir(indexedDirectory)
    provider.dbUtils = {
      getFileIndexReadDb: () => ({ select })
    }
    provider.isWithinWatchRoots = (candidate) => candidate.startsWith(fixtureDir)

    try {
      await expect(provider.resolvePreviewResourcePath(indexedFile)).resolves.toBeNull()

      rows.splice(0, rows.length, { path: indexedDirectory, type: 'file' })
      await expect(provider.resolvePreviewResourcePath(indexedDirectory)).resolves.toBeNull()

      rows.splice(0, rows.length, { path: indexedFile, type: 'file' })
      await expect(provider.resolvePreviewResourcePath(indexedFile)).resolves.toBe(
        await fs.realpath(indexedFile)
      )
    } finally {
      provider.dbUtils = originalDbUtils
      provider.isWithinWatchRoots = originalIsWithinWatchRoots
      await fs.rm(fixtureDir, { recursive: true, force: true })
    }
  })

  it('rejects an indexed symlink when its canonical target is absent from the index', async () => {
    const provider = fileProvider as unknown as {
      dbUtils: unknown
      isWithinWatchRoots: (rawPath: string) => boolean
      resolvePreviewResourcePath: (rawPath: string) => Promise<string | null>
    }
    const originalDbUtils = provider.dbUtils
    const originalIsWithinWatchRoots = provider.isWithinWatchRoots
    const fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-preview-symlink-'))
    const canonicalTarget = path.join(fixtureDir, 'canonical-target.txt')
    const indexedSymlink = path.join(fixtureDir, 'indexed-link.txt')
    const limit = vi
      .fn()
      .mockResolvedValueOnce([{ path: indexedSymlink, type: 'file' }])
      .mockResolvedValueOnce([])
    const select = vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({ limit }))
      }))
    }))

    await fs.writeFile(canonicalTarget, 'fixture')
    await fs.symlink(canonicalTarget, indexedSymlink)
    provider.dbUtils = {
      getFileIndexReadDb: () => ({ select })
    }
    provider.isWithinWatchRoots = (candidate) => candidate.startsWith(fixtureDir)

    try {
      await expect(provider.resolvePreviewResourcePath(indexedSymlink)).resolves.toBeNull()
    } finally {
      provider.dbUtils = originalDbUtils
      provider.isWithinWatchRoots = originalIsWithinWatchRoots
      await fs.rm(fixtureDir, { recursive: true, force: true })
    }
  })

  it('keeps startup degraded with a correlated safe report when file persistence cannot initialize', async () => {
    const provider = fileProvider as unknown as MutableFileProvider
    resetProviderState(provider)
    const reportSpy = vi.spyOn(operationalErrorService, 'report')
    filePersistenceWaitUntilReady.mockRejectedValueOnce(
      new Error('Failed query: UPDATE files SET name = ? params: /Users/alice/Private/report.txt')
    )

    try {
      await provider.onLoad(createContext())
      await provider.backgroundStartupPromise

      expect(watchServiceInitialize).toHaveBeenCalledTimes(1)
      expect(watchServiceEnsure).toHaveBeenCalledTimes(1)
      expect(reportSpy).toHaveBeenCalledTimes(1)
      expect(reportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          domain: 'file-index',
          operation: 'background-startup.worker-ready',
          code: 'FILE_INDEX_STARTUP_WORKER_UNAVAILABLE',
          retryable: true,
          userImpact: 'degraded'
        })
      )
      const status = provider.getIndexingStatus()
      expect(status).toEqual(
        expect.objectContaining({
          startupReady: false,
          startupPending: false,
          startupErrorCode: 'FILE_INDEX_STARTUP_WORKER_UNAVAILABLE',
          errorCode: 'FILE_INDEX_STARTUP_WORKER_UNAVAILABLE',
          retryable: true,
          reportId: expect.stringMatching(/^[a-zA-Z0-9_.:-]{1,96}$/)
        })
      )
      expect(JSON.stringify(status)).not.toContain('Failed query:')
      expect(JSON.stringify(status)).not.toContain('params:')
      expect(JSON.stringify(status)).not.toContain('/Users/alice/Private/report.txt')
    } finally {
      reportSpy.mockRestore()
    }
  })

  it('reports caught background startup failures once without public raw text', async () => {
    const provider = fileProvider as unknown as MutableFileProvider
    resetProviderState(provider)
    const reportSpy = vi.spyOn(operationalErrorService, 'report')
    watchServiceInitialize.mockImplementationOnce(() => {
      throw new Error('params: C:\\Users\\alice\\Private\\report.txt')
    })

    try {
      await provider.onLoad(createContext())
      await provider.backgroundStartupPromise

      expect(reportSpy).toHaveBeenCalledTimes(1)
      expect(reportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          domain: 'file-index',
          operation: 'background-startup.initialize',
          code: 'FILE_INDEX_STARTUP_FAILED',
          retryable: true,
          userImpact: 'degraded'
        })
      )
      const status = provider.getIndexingStatus()
      expect(status).toEqual(
        expect.objectContaining({
          startupErrorCode: 'FILE_INDEX_STARTUP_FAILED',
          errorCode: 'FILE_INDEX_STARTUP_FAILED',
          retryable: true,
          reportId: expect.stringMatching(/^[a-zA-Z0-9_.:-]{1,96}$/)
        })
      )
      expect(JSON.stringify(status)).not.toContain('params:')
      expect(JSON.stringify(status)).not.toContain('C:\\Users')
    } finally {
      reportSpy.mockRestore()
    }
  })

  it('starts the hot-directory catch-up as soon as startup is ready, ahead of file maintenance', async () => {
    const provider = fileProvider as unknown as MutableFileProvider
    resetProviderState(provider)
    const maintenance = (
      provider as unknown as { maintenanceService: { scheduleFileMaintenance: () => void } }
    ).maintenanceService
    const hotCatchup = vi.spyOn(provider.bootPassService, 'maybeRunHotCatchup').mockResolvedValue()
    const scheduleMaintenance = vi
      .spyOn(maintenance, 'scheduleFileMaintenance')
      .mockImplementation(() => undefined)

    try {
      await provider.onLoad(createContext())
      await provider.backgroundStartupPromise

      expect(hotCatchup).toHaveBeenCalledTimes(1)
      // The startup chain's own call is the last one; the hot pass claims the lane before it.
      const maintenanceOrder = scheduleMaintenance.mock.invocationCallOrder
      expect(hotCatchup.mock.invocationCallOrder[0]).toBeLessThan(
        maintenanceOrder[maintenanceOrder.length - 1]
      )
    } finally {
      hotCatchup.mockRestore()
      scheduleMaintenance.mockRestore()
    }
  })

  it('does not start the hot-directory catch-up while the search index worker is unavailable', async () => {
    const provider = fileProvider as unknown as MutableFileProvider
    resetProviderState(provider)
    const hotCatchup = vi.spyOn(provider.bootPassService, 'maybeRunHotCatchup').mockResolvedValue()
    filePersistenceWaitUntilReady.mockRejectedValueOnce(new Error('worker unavailable'))

    try {
      await provider.onLoad(createContext())
      await provider.backgroundStartupPromise

      expect(hotCatchup).not.toHaveBeenCalled()
    } finally {
      hotCatchup.mockRestore()
    }
  })

  it('returns a stale search result without waiting for background candidate enumeration', async () => {
    vi.useFakeTimers()
    const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi
    const originalDbUtils = provider.dbUtils
    const originalSearchIndex = provider.searchIndex
    const originalEmbeddingService = provider.embeddingService
    const originalContext = provider.initializationContext
    const stalePath = '/Users/demo/Documents/stale-report.pdf'
    const admitted = vi
      .spyOn(fileProvider, 'isSearchPathAdmitted')
      .mockImplementation((candidate) => candidate.startsWith('/Users/demo/Documents/'))
    const enumerationStarted = Promise.withResolvers<void>()
    const enumerationRelease = Promise.withResolvers<void>()
    ownedDeferredReleases.add(() => enumerationRelease.resolve())
    const workStored = Promise.withResolvers<void>()
    const queued: Array<{ sourceId: string; reason: string; filePath: string }> = []
    const searchDbHandle = {
      select: () => ({ from: () => ({ leftJoin: () => ({ where: async () => [] }) }) }),
      all: async () => {
        enumerationStarted.resolve()
        await enumerationRelease.promise
        return []
      },
      insert: () => ({
        values: (entries: Array<{ sourceId: string; reason: string; filePath: string }>) => ({
          onConflictDoNothing: async () => {
            queued.push(...entries)
            workStored.resolve()
          }
        })
      })
    }
    provider.initializationContext = createContext()
    provider.dbUtils = { getDb: () => searchDbHandle, getFileIndexReadDb: () => searchDbHandle }
    provider.searchIndex = {
      lookupByKeywords: async () => new Map([['report', [{ itemId: stalePath, priority: 100 }]]]),
      lookupByKeywordPrefix: async () => [],
      search: async () => [],
      lookupBySubsequence: async () => [],
      lookupByNgrams: async () => []
    }
    provider.embeddingService = null
    const result = provider.onSearch({ text: 'report', inputs: [] }, new AbortController().signal)
    try {
      await enumerationStarted.promise
      expect((await result).items).toEqual([])
      expect(queued).toEqual([])
    } finally {
      enumerationRelease.resolve()
      try {
        await vi.advanceTimersByTimeAsync(1)
        await workStored.promise
        await maintenanceFixture.maintenanceService.cancelRun()
        expect(queued).toEqual([
          expect.objectContaining({
            sourceId: 'file-provider',
            reason: 'orphan-search',
            filePath: stalePath
          })
        ])
      } finally {
        cancelScheduledProviderWork(provider)
        admitted.mockRestore()
        provider.dbUtils = originalDbUtils
        provider.searchIndex = originalSearchIndex
        provider.embeddingService = originalEmbeddingService
        provider.initializationContext = originalContext
        await result
      }
    }
  })

  it('returns immediately when aborted before file search work starts', async () => {
    const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi
    const originalDbUtils = provider.dbUtils
    const originalSearchIndex = provider.searchIndex
    const originalEmbeddingService = provider.embeddingService

    const getDbMock = vi.fn(() => ({ select: vi.fn() }))
    const lookupByKeywordsMock = vi.fn()
    const lookupByKeywordPrefixMock = vi.fn()
    const ftsSearchMock = vi.fn()
    const controller = new AbortController()
    controller.abort()

    provider.dbUtils = { getDb: getDbMock }
    provider.searchIndex = {
      lookupByKeywords: lookupByKeywordsMock,
      lookupByKeywordPrefix: lookupByKeywordPrefixMock,
      search: ftsSearchMock
    }
    provider.embeddingService = null

    try {
      const result = await provider.onSearch({ text: 'repo', inputs: [] }, controller.signal)

      expect(result.items).toEqual([])
      expect(getDbMock).not.toHaveBeenCalled()
      expect(lookupByKeywordsMock).not.toHaveBeenCalled()
      expect(lookupByKeywordPrefixMock).not.toHaveBeenCalled()
      expect(ftsSearchMock).not.toHaveBeenCalled()
    } finally {
      provider.dbUtils = originalDbUtils
      provider.searchIndex = originalSearchIndex
      provider.embeddingService = originalEmbeddingService
    }
  })

  it('returns no file result or fetched rows when cancellation follows candidate reads', async () => {
    const provider = fileProvider as unknown as FileProviderIndexingLifecycleTestApi
    const originalDbUtils = provider.dbUtils
    const originalSearchIndex = provider.searchIndex
    const originalEmbeddingService = provider.embeddingService

    const controller = new AbortController()
    const selectMock = vi.fn(() => ({
      from: vi.fn(() => ({
        leftJoin: vi.fn(() => ({
          where: vi.fn(async () => [])
        }))
      }))
    }))
    const lookupByKeywordsMock = vi.fn(async () => {
      controller.abort()
      return new Map([['repo', [{ itemId: '/tmp/repo.txt', priority: 1 }]]])
    })
    const lookupByKeywordPrefixMock = vi.fn(async () => [])
    const ftsSearchMock = vi.fn(async () => [])

    provider.dbUtils = {
      getDb: () => ({ select: selectMock }),
      getFileIndexReadDb: () => ({ select: selectMock })
    }
    provider.searchIndex = {
      lookupByKeywords: lookupByKeywordsMock,
      lookupByKeywordPrefix: lookupByKeywordPrefixMock,
      search: ftsSearchMock,
      lookupBySubsequence: vi.fn(async () => []),
      lookupByNgrams: vi.fn(async () => [])
    }
    provider.embeddingService = null

    try {
      const result = await provider.onSearch({ text: 'repo', inputs: [] }, controller.signal)

      expect(result.items).toEqual([])
      expect(selectMock).not.toHaveBeenCalled()
    } finally {
      provider.dbUtils = originalDbUtils
      provider.searchIndex = originalSearchIndex
      provider.embeddingService = originalEmbeddingService
    }
  })

  it('cancels a timed-out lease, waits its active dispatch, and requeues its late publication as pending', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    await admitContentFixture()
    const originalScheduler = provider.indexSchedulerService
    const originalWorker = provider.fileIndexWorker
    const originalReset = provider.resetIndexedSourceRuntimeState
    const originalPending = provider.pendingIndexWorkerResults
    const originalInflight = provider.inflightIndexWorkerResults
    const originalCancelledLeases = provider.cancelledIndexWorkerMutationLeases
    const originalDbUtils = provider.dbUtils
    const activeDispatchSettled = createDeferred<void>()
    const cancellationBegan = createDeferred<void>()
    const timeout = new Error('file-index-search-drain-timeout:indexed-source.scan')
    const events: string[] = []
    const reset = vi.fn(async () => {
      events.push('reset-progress')
      return { clearedScanProgress: true }
    })
    const markPending = vi.fn(async () => undefined)

    provider.indexSchedulerService = {
      drain: vi
        .fn()
        .mockRejectedValueOnce(timeout)
        .mockImplementationOnce(async () => {
          cancellationBegan.resolve(undefined)
          await activeDispatchSettled.promise
        }),
      getDrainTimeoutMs: vi.fn(() => 60_000),
      cancelLease: vi.fn((leaseId: string) => events.push(`scheduler-cancel:${leaseId}`))
    } as unknown as typeof provider.indexSchedulerService
    provider.fileIndexWorker = {
      cancelLease: vi.fn((leaseId: string) => {
        events.push(`worker-cancel:${leaseId}`)
        return 1
      })
    } as unknown as typeof provider.fileIndexWorker
    provider.resetIndexedSourceRuntimeState = reset
    const resume = vi
      .spyOn(FileProviderEnrichmentResumeService.prototype, 'resume')
      .mockImplementation((reason) => {
        events.push(`resume-enrichment:${reason}`)
      })
    provider.pendingIndexWorkerResults = new Map([
      [1, { mutationLeaseId: 'lease-A' }],
      [2, { mutationLeaseId: 'lease-B' }]
    ])
    provider.inflightIndexWorkerResults = new Map([
      [3, { mutationLeaseId: 'lease-A' }],
      [4, { mutationLeaseId: 'lease-B' }]
    ])
    provider.cancelledIndexWorkerMutationLeases = new Set()
    // The durable rearm a cancelled publication performs is an observable write.
    provider.dbUtils = { markFileEnrichmentPending: markPending }

    try {
      const drain = provider.drainIndexedSourceMutations('indexed-source.scan', 'lease-A')
      await cancellationBegan.promise

      expect(events).toEqual(['scheduler-cancel:lease-A', 'worker-cancel:lease-A'])
      expect(reset).not.toHaveBeenCalled()
      expect(provider.cancelledIndexWorkerMutationLeases.has('lease-A')).toBe(true)

      activeDispatchSettled.resolve(undefined)
      events.push('active-dispatch-settled')
      await expect(drain).resolves.toBeUndefined()

      expect(events).toEqual([
        'scheduler-cancel:lease-A',
        'worker-cancel:lease-A',
        'active-dispatch-settled',
        'resume-enrichment:recovery.indexed-source.scan'
      ])
      expect(reset).not.toHaveBeenCalled()
      expect(resume).toHaveBeenCalledWith('recovery.indexed-source.scan')
      // The cancelled lease's queued result was durably re-armed before its map entry was
      // dropped, so the next resume round can retry it under a fresh lease.
      expect(markPending).toHaveBeenCalledWith([1])
      // The cancelled lease's queued results are gone; its inflight payload is still
      // owned by the running executor, so it stays accounted until that promise settles.
      expect(provider.pendingIndexWorkerResults.has(1)).toBe(false)
      expect(provider.inflightIndexWorkerResults.get(3)).toEqual({ mutationLeaseId: 'lease-A' })
      expect(provider.pendingIndexWorkerResults.get(2)).toEqual({ mutationLeaseId: 'lease-B' })
      expect(provider.inflightIndexWorkerResults.get(4)).toEqual({ mutationLeaseId: 'lease-B' })

      const rearmCallsBeforeLatePublication = markPending.mock.calls.length
      await expect(
        provider.publishCommittedWorkerRecords([createWorkerResult(1, 'lease-A')])
      ).resolves.toBe(0)
      // Nothing was published, but the dropped result is not lost: its row is flipped
      // back to pending again so the next resume round enriches it under a fresh lease.
      expect(runtimeApplyBatch).not.toHaveBeenCalled()
      expect(markPending.mock.calls.length).toBeGreaterThan(rearmCallsBeforeLatePublication)
      expect(markPending).toHaveBeenLastCalledWith([1])
    } finally {
      provider.indexSchedulerService = originalScheduler
      provider.fileIndexWorker = originalWorker
      provider.resetIndexedSourceRuntimeState = originalReset
      provider.dbUtils = originalDbUtils
      resume.mockRestore()
      provider.pendingIndexWorkerResults = originalPending
      provider.inflightIndexWorkerResults = originalInflight
      provider.cancelledIndexWorkerMutationLeases = originalCancelledLeases
    }
  })

  it('propagates a drain failure that is not an enrichment timeout', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    const originalScheduler = provider.indexSchedulerService
    const unexpected = new Error('SQLITE_BUSY: unrelated drain failure')
    const cancelLease = vi.fn()
    provider.indexSchedulerService = {
      drain: vi.fn().mockRejectedValue(unexpected),
      getDrainTimeoutMs: vi.fn(() => 60_000),
      cancelLease
    } as unknown as typeof provider.indexSchedulerService

    try {
      await expect(
        provider.drainIndexedSourceMutations('indexed-source.scan', 'lease-unexpected')
      ).rejects.toBe(unexpected)
      expect(cancelLease).not.toHaveBeenCalled()
    } finally {
      provider.indexSchedulerService = originalScheduler
    }
  })

  it('returns from a scoped drain that owns no work without entering the source-wide flush', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    const originalScheduler = provider.indexSchedulerService
    const originalPending = provider.pendingIndexWorkerResults
    const originalInflight = provider.inflightIndexWorkerResults
    const originalShuttingDown = provider.shuttingDown
    const resume = vi
      .spyOn(FileProviderEnrichmentResumeService.prototype, 'resume')
      .mockImplementation(() => undefined)
    // The other lease still owns the source-wide flush: in issue #1964 the scan's
    // drain waited here while a background publication waited on the scan.
    const unscopedDrain = vi.fn(async () => {
      throw new Error('scoped drain entered the source-wide flush')
    })
    const drain = vi.fn(async (_timeoutMs?: number, leaseId?: string) => {
      await (leaseId === undefined ? unscopedDrain() : Promise.resolve())
    })
    const scheduleFlush = vi
      .spyOn(provider.indexRuntimeService, 'scheduleFlush')
      .mockImplementation(() => undefined)

    provider.indexSchedulerService = {
      drain,
      getDrainTimeoutMs: vi.fn(() => 60_000),
      hasPendingWork: vi.fn((leaseId?: string) => leaseId === undefined),
      cancelLease: vi.fn(),
      cancelPending: vi.fn()
    } as unknown as typeof provider.indexSchedulerService
    provider.pendingIndexWorkerResults = new Map([[1, { mutationLeaseId: 'lease-foreign' }]])
    provider.inflightIndexWorkerResults = new Map([[2, { mutationLeaseId: 'lease-foreign' }]])
    provider.shuttingDown = false

    try {
      await expect(
        provider.drainIndexedSourceMutations('indexed-source.scan', 'lease-scoped')
      ).resolves.toBeUndefined()

      // This lease owns nothing, so the drain neither waits on the global scheduler
      // flush nor enters the flush loop; the foreign lease's results stay its own.
      expect(drain.mock.calls.every((call) => call[1] === 'lease-scoped')).toBe(true)
      expect(drain).toHaveBeenCalledWith(60_000, 'lease-scoped')
      expect(unscopedDrain).not.toHaveBeenCalled()
      expect(scheduleFlush).not.toHaveBeenCalled()
      expect(provider.pendingIndexWorkerResults.get(1)).toEqual({
        mutationLeaseId: 'lease-foreign'
      })
      expect(provider.inflightIndexWorkerResults.get(2)).toEqual({
        mutationLeaseId: 'lease-foreign'
      })
      expect(resume).toHaveBeenCalledWith('indexed-source.scan')
    } finally {
      provider.indexSchedulerService = originalScheduler
      provider.pendingIndexWorkerResults = originalPending
      provider.inflightIndexWorkerResults = originalInflight
      provider.shuttingDown = originalShuttingDown
      scheduleFlush.mockRestore()
      resume.mockRestore()
    }
  })

  it('keeps a scoped drain waiting while its own lease still owns pending results', async () => {
    vi.useFakeTimers()
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    const originalScheduler = provider.indexSchedulerService
    const originalPending = provider.pendingIndexWorkerResults
    const originalInflight = provider.inflightIndexWorkerResults
    const originalShuttingDown = provider.shuttingDown
    const resume = vi
      .spyOn(FileProviderEnrichmentResumeService.prototype, 'resume')
      .mockImplementation(() => undefined)
    // The runtime's flush would claim the synthetic owned entry; keep this test on
    // the ownership boundary the drain itself is responsible for.
    const scheduleFlush = vi
      .spyOn(provider.indexRuntimeService, 'scheduleFlush')
      .mockImplementation(() => undefined)
    let settled = false
    const markSettled = (): void => {
      settled = true
    }

    provider.indexSchedulerService = {
      drain: vi.fn(async (_timeoutMs?: number, _leaseId?: string) => undefined),
      getDrainTimeoutMs: vi.fn(() => 60_000),
      hasPendingWork: vi.fn(() => false),
      cancelLease: vi.fn(),
      cancelPending: vi.fn()
    } as unknown as typeof provider.indexSchedulerService
    provider.pendingIndexWorkerResults = new Map([[1, { mutationLeaseId: 'lease-owned' }]])
    provider.inflightIndexWorkerResults = new Map<number, { mutationLeaseId?: string }>()
    provider.shuttingDown = false

    try {
      const drain = provider.drainIndexedSourceMutations('indexed-source.scan', 'lease-owned')
      void drain.then(markSettled, markSettled)

      // Its own result is still unpublished, so the source is not drained yet and
      // the drain has asked the source-wide flush to make progress before polling.
      await vi.advanceTimersByTimeAsync(250)
      expect(scheduleFlush).toHaveBeenCalled()
      expect(settled).toBe(false)

      provider.pendingIndexWorkerResults.delete(1)
      await vi.advanceTimersByTimeAsync(60_000)
      await expect(drain).resolves.toBeUndefined()
      expect(resume).toHaveBeenCalledWith('indexed-source.scan')
    } finally {
      provider.indexSchedulerService = originalScheduler
      provider.pendingIndexWorkerResults = originalPending
      provider.inflightIndexWorkerResults = originalInflight
      provider.shuttingDown = originalShuttingDown
      scheduleFlush.mockRestore()
      resume.mockRestore()
    }
  })

  it('does not admit content indexing when the durable pending marker cannot be written', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    await admitContentFixture()
    const originalMark = provider.markContentEnrichmentPending
    const originalScheduler = provider.indexSchedulerService
    const originalShuttingDown = provider.shuttingDown
    const failure = new Error('file_index_progress write failed')
    const markPending = vi.fn(async () => {
      throw failure
    })
    const schedule = vi.fn(() => ({ accepted: 1, deferred: 0 }))

    provider.markContentEnrichmentPending = markPending
    provider.indexSchedulerService = {
      schedule,
      cancelPending: vi.fn()
    } as unknown as typeof provider.indexSchedulerService
    provider.shuttingDown = false

    try {
      await expect(
        provider.enqueueContentIndexing([{ id: 7, path: '/tmp/a.txt', name: 'a.txt' }], 'watch')
      ).rejects.toBe(failure)

      // The durable marker IS the recovery contract: if it cannot be written, admitting the batch
      // would risk losing it with no file_index_progress row to resume. Nothing may be scheduled.
      expect(markPending).toHaveBeenCalledTimes(1)
      expect(schedule).not.toHaveBeenCalled()
    } finally {
      provider.markContentEnrichmentPending = originalMark
      provider.indexSchedulerService = originalScheduler
      provider.shuttingDown = originalShuttingDown
    }
  })

  function dispatchClosureOf(scheduler: unknown): FileProviderIndexSchedulerDeps['indexFiles'] {
    if (
      !scheduler ||
      typeof scheduler !== 'object' ||
      !('indexFiles' in scheduler) ||
      typeof scheduler.indexFiles !== 'function'
    ) {
      throw new Error('scheduler dispatch closure unavailable')
    }
    // The service keeps its dispatch closure in a private field; its signature is fixed by the
    // deps type the provider constructed the service with.
    const dispatch = scheduler.indexFiles as FileProviderIndexSchedulerDeps['indexFiles']
    return dispatch
  }

  it('never parses the next index batch while the previous results are still unreleased', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    await admitContentFixture()
    const originalWorker = provider.fileIndexWorker
    const originalDbUtils = provider.dbUtils
    const originalSearchIndex = provider.searchIndex
    const runtimeFixture = fileProvider as unknown as {
      indexRuntimeService: FileProviderIndexRuntimeService
    }
    const originalRuntime = runtimeFixture.indexRuntimeService
    // Shutdown is terminal: own a fresh real runtime with the production DI
    // closures instead of reviving disposed private state on the singleton.
    const runtimeConstruction = originalRuntime as unknown as {
      deps: FileProviderIndexRuntimeServiceDeps
    }
    const pendingResults = provider.pendingIndexWorkerResults
    const pendingSnapshot = new Map(pendingResults)
    const inflightResults = provider.inflightIndexWorkerResults
    const inflightSnapshot = new Map(inflightResults)
    pendingResults.clear()
    inflightResults.clear()
    const runtime = new FileProviderIndexRuntimeService(runtimeConstruction.deps)
    runtimeFixture.indexRuntimeService = runtime
    const persistGate = createDeferred<void>()
    const persistStarted = createDeferred<void>()
    let settledDrain: Promise<{ error: unknown | null }> | null = null
    const indexFiles = vi.fn(
      async (
        _dbPath: string,
        _providerId: string,
        _providerType: string,
        files: Array<{ id: number; path: string; name: string }>
      ) => ({ processed: files.length, failed: 0 })
    )
    // A shutdown earlier in this file closes the module singleton's scheduler, so drive a fresh
    // scheduler with the same production dispatch closure the provider hands to its own.
    const productionIndexFiles = dispatchClosureOf(provider.indexSchedulerService)
    const scheduler = new FileProviderIndexSchedulerService({
      getDatabaseFilePath: () => '/tmp/tuff-file-provider-barrier-db',
      getProviderId: () => 'file-provider',
      getProviderType: () => 'file',
      getWatchPaths: () => ['/tmp'],
      indexFiles: productionIndexFiles,
      logWarn: vi.fn()
    })

    provider.dbUtils = { getDb: () => ({}) }
    provider.searchIndex = {}
    provider.fileIndexWorker = {
      indexFiles
    } as unknown as typeof provider.fileIndexWorker
    // This case's fresh runtime owns the exact provider maps below: the retained
    // result crosses its real persistence/publication barrier before the next parse.
    pendingResults.set(1, createWorkerResult(1, 'lease-barrier'))
    filePersistencePersistEntries.mockImplementation(async () => {
      persistStarted.resolve(undefined)
      await persistGate.promise
      return {}
    })

    try {
      const scheduled = scheduler.schedule(
        [{ id: 1, path: '/tmp/barrier-next.txt', name: 'barrier-next.txt' }],
        'barrier-test',
        'lease-barrier'
      )
      expect(scheduled.accepted).toBe(1)

      // Attach both settlement handlers immediately: an early dispatch failure must
      // be asserted here, never become an unhandled rejection while awaiting persist.
      settledDrain = scheduler.drain(5_000).then(
        () => ({ error: null }),
        (error: unknown) => ({ error })
      )

      // The owned batch has reached persistence, so the completion barrier is holding the
      // dispatch: the parser must never be asked for the next batch while results are unreleased.
      await Promise.race([
        persistStarted.promise,
        settledDrain.then((result) => {
          if (result.error) throw result.error
          throw new Error('Scheduler drained before retained results reached persistence')
        })
      ])
      expect(indexFiles).not.toHaveBeenCalled()

      persistGate.resolve(undefined)
      const result = await settledDrain
      if (result.error) throw result.error

      expect(indexFiles).toHaveBeenCalledTimes(1)
      expect(indexFiles.mock.calls[0]?.[3]).toEqual([
        expect.objectContaining({ id: 1, path: '/tmp/barrier-next.txt' })
      ])
      // The awaited drain leaves no scheduled work behind for the restored fixture.
      expect(scheduler.getSnapshot()).toMatchObject({
        activeBatches: 0,
        queuedBatches: 0,
        pendingRecords: 0
      })
    } finally {
      persistGate.resolve(undefined)
      await settledDrain
      scheduler.cancelPending()
      scheduler.close()
      runtime.dispose()
      runtimeFixture.indexRuntimeService = originalRuntime
      provider.fileIndexWorker = originalWorker
      provider.dbUtils = originalDbUtils
      provider.searchIndex = originalSearchIndex
      pendingResults.clear()
      for (const [fileId, result] of pendingSnapshot) {
        pendingResults.set(fileId, result)
      }
      inflightResults.clear()
      for (const [fileId, result] of inflightSnapshot) {
        inflightResults.set(fileId, result)
      }
    }
  })

  it('drops only cancelled worker publication groups while applying healthy leases', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    await admitContentFixture()
    const originalCancelledLeases = provider.cancelledIndexWorkerMutationLeases
    const originalDbUtils = provider.dbUtils
    const markPending = vi.fn(async () => undefined)
    provider.cancelledIndexWorkerMutationLeases = new Set(['lease-A'])
    // The cancelled group's publication performs a durable rearm through this writer.
    provider.dbUtils = { markFileEnrichmentPending: markPending }
    runtimeApplyBatch.mockResolvedValue({ indexedItemCount: 1 })

    try {
      await expect(
        provider.publishCommittedWorkerRecords([
          createWorkerResult(1, 'lease-A'),
          createWorkerResult(2, 'lease-B')
        ])
      ).resolves.toBe(1)

      expect(runtimeApplyBatch).toHaveBeenCalledTimes(1)
      expect(runtimeApplyBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceId: 'file-provider',
          mutationLeaseId: 'lease-B',
          records: [expect.objectContaining({ recordId: '/tmp/lease-2.txt' })]
        })
      )
      // The dropped group is not lost: its row is re-armed for the next resume round.
      expect(markPending).toHaveBeenCalledWith([1])
    } finally {
      provider.cancelledIndexWorkerMutationLeases = originalCancelledLeases
      provider.dbUtils = originalDbUtils
    }
  })

  it('does not publish worker results for files the worker found missing', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    await admitContentFixture()
    const skippedResult = (fileId: number, lastError: string) => {
      const result = createWorkerResult(fileId, 'lease-publish')
      return { ...result, progress: { ...result.progress, status: 'skipped', lastError } }
    }
    runtimeApplyBatch.mockResolvedValue({ indexedItemCount: 1 })

    await expect(
      provider.publishCommittedWorkerRecords([
        skippedResult(1, 'file-missing'),
        skippedResult(2, 'permission-denied'),
        createWorkerResult(3, 'lease-publish')
      ])
    ).resolves.toBe(1)
    // The unreadable file still exists and stays searchable by name; only the missing one is
    // left to the stale-candidate cleanup.
    expect(runtimeApplyBatch).toHaveBeenCalledTimes(1)
    expect(runtimeApplyBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        mutationLeaseId: 'lease-publish',
        records: [
          expect.objectContaining({ recordId: '/tmp/lease-2.txt' }),
          expect.objectContaining({ recordId: '/tmp/lease-3.txt' })
        ]
      })
    )

    runtimeApplyBatch.mockClear()
    // A flush of nothing but missing files applies no batch, so it commits nothing.
    await expect(
      provider.publishCommittedWorkerRecords([skippedResult(4, 'file-missing')])
    ).resolves.toBe(0)
    expect(runtimeApplyBatch).not.toHaveBeenCalled()
  })

  it('re-arms a stale mutation lease publication instead of retrying it forever', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    await admitContentFixture()
    const originalDbUtils = provider.dbUtils
    const originalShuttingDown = provider.shuttingDown
    const markPending = vi.fn(async () => undefined)
    const resume = vi
      .spyOn(FileProviderEnrichmentResumeService.prototype, 'resume')
      .mockImplementation(() => undefined)
    // The durable rearm the recovery performs is an observable write.
    provider.dbUtils = { markFileEnrichmentPending: markPending }
    provider.shuttingDown = false
    runtimeApplyBatch.mockRejectedValue(
      new Error('INDEXING_SOURCE_MUTATION_LEASE_INVALID:file-provider')
    )

    try {
      // The lease the worker enriched under is already gone, so the runtime refuses the batch.
      // A flush that kept the group would re-dispatch it under the same dead lease forever:
      // the publication has to absorb the rejection, resolve, and hand the group back for a
      // fresh lease while the rest of the index keeps moving.
      const committed = await provider.publishCommittedWorkerRecords([
        createWorkerResult(1, 'lease-expired')
      ])
      expect(committed).toBe(0)
      expect(runtimeApplyBatch).toHaveBeenCalledTimes(1)

      // Re-armed before the resume: the row the worker had completed is flipped back to pending
      // so the next recovery round can find it.
      expect(markPending).toHaveBeenCalledWith([1])
      expect(resume).toHaveBeenCalledWith('recovery.stale-mutation-lease')
    } finally {
      provider.dbUtils = originalDbUtils
      provider.shuttingDown = originalShuttingDown
      resume.mockRestore()
    }
  })

  it('re-arms only the expired lease group while publishing a healthy group in the same flush', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    await admitContentFixture()
    const originalDbUtils = provider.dbUtils
    const originalShuttingDown = provider.shuttingDown
    const markPending = vi.fn(async () => undefined)
    const resume = vi
      .spyOn(FileProviderEnrichmentResumeService.prototype, 'resume')
      .mockImplementation(() => undefined)
    provider.dbUtils = { markFileEnrichmentPending: markPending }
    provider.shuttingDown = false
    // The lease a group was enriched under decides its outcome, not the order the groups are
    // visited in.
    runtimeApplyBatch.mockImplementation(async (batch?: { mutationLeaseId?: string }) => {
      if (batch?.mutationLeaseId === 'lease-expired') {
        throw new Error('INDEXING_SOURCE_MUTATION_LEASE_INVALID:file-provider')
      }
      return { indexedItemCount: 1 }
    })

    try {
      const committed = await provider.publishCommittedWorkerRecords([
        createWorkerResult(1, 'lease-expired'),
        createWorkerResult(2, 'lease-healthy')
      ])
      // Recovery is scoped to the expired group: the healthy lease still commits, and only its
      // count is what the flush reports.
      expect(committed).toBe(1)
      expect(runtimeApplyBatch).toHaveBeenCalledTimes(2)
      expect(runtimeApplyBatch).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceId: 'file-provider',
          mutationLeaseId: 'lease-healthy',
          records: [expect.objectContaining({ recordId: '/tmp/lease-2.txt' })]
        })
      )

      // Exactly the expired group is re-armed, and nothing is lost with it.
      expect(markPending).toHaveBeenCalledTimes(1)
      expect(markPending).toHaveBeenCalledWith([1])
      expect(resume).toHaveBeenCalledWith('recovery.stale-mutation-lease')
    } finally {
      provider.dbUtils = originalDbUtils
      provider.shuttingDown = originalShuttingDown
      resume.mockRestore()
    }
  })

  it('propagates publication errors that are not a stale mutation lease of this source', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    await admitContentFixture()
    const originalDbUtils = provider.dbUtils
    const originalShuttingDown = provider.shuttingDown
    const markPending = vi.fn(async () => undefined)
    const resume = vi
      .spyOn(FileProviderEnrichmentResumeService.prototype, 'resume')
      .mockImplementation(() => undefined)
    provider.dbUtils = { markFileEnrichmentPending: markPending }
    // Not shutting down, so a recovered publication WOULD resume: the assertions below only
    // hold if the failure really propagates.
    provider.shuttingDown = false

    try {
      // A real write failure is not recoverable enrichment: laundering it into a recovery round
      // would leave the row marked as the worker left it and hide the failure from the flush.
      const failure = new Error('SQLITE_BUSY: unrelated publish failure')
      runtimeApplyBatch.mockRejectedValue(failure)
      await expect(
        provider.publishCommittedWorkerRecords([createWorkerResult(1, 'lease-busy')])
      ).rejects.toBe(failure)
      expect(markPending).not.toHaveBeenCalled()
      expect(resume).not.toHaveBeenCalled()

      // The recovery guard is source-scoped; another source's expired lease is not this
      // source's to re-arm.
      const foreignLease = new Error('INDEXING_SOURCE_MUTATION_LEASE_INVALID:search-engine')
      runtimeApplyBatch.mockRejectedValue(foreignLease)
      await expect(
        provider.publishCommittedWorkerRecords([createWorkerResult(2, 'lease-foreign')])
      ).rejects.toBe(foreignLease)
      expect(markPending).not.toHaveBeenCalled()
      expect(resume).not.toHaveBeenCalled()
    } finally {
      provider.dbUtils = originalDbUtils
      provider.shuttingDown = originalShuttingDown
      resume.mockRestore()
    }
  })

  it('keeps an unscoped content request durably pending and deferred instead of dispatching it', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    await admitContentFixture()
    const originalScheduler = provider.indexSchedulerService
    const originalDbUtils = provider.dbUtils
    const originalShuttingDown = provider.shuttingDown
    const originalSettings = provider.fileIndexSettings
    const markPending = vi.fn(async () => undefined)
    const schedule = vi.fn(() => ({ accepted: 1, deferred: 0 }))
    const resume = vi
      .spyOn(FileProviderEnrichmentResumeService.prototype, 'resume')
      .mockImplementation(() => undefined)

    // Content indexing is off by default and gates intake, so this queueing path has to opt in.
    provider.fileIndexSettings = { ...originalSettings, contentIndexingEnabled: true }
    provider.dbUtils = { markFileEnrichmentPending: markPending }
    provider.indexSchedulerService = {
      schedule,
      cancelPending: vi.fn(),
      hasPendingWork: vi.fn(() => false)
    } as unknown as typeof provider.indexSchedulerService
    provider.shuttingDown = false

    try {
      await expect(
        provider.enqueueContentIndexing(
          [{ id: 7, path: '/tmp/unscoped-pending.txt', name: 'unscoped-pending.txt' }],
          'watch-event'
        )
      ).resolves.toEqual({ accepted: 0, deferred: 1 })

      // Durable first: the row is marked pending so the recovery round can find it.
      expect(markPending).toHaveBeenCalledWith([7])
      // Nothing reaches the parser without a lease this batch owns.
      expect(schedule).not.toHaveBeenCalled()
      // The deferred work is handed to recovery, which acquires its own lease.
      expect(resume).toHaveBeenCalledWith('watch-event')
    } finally {
      provider.indexSchedulerService = originalScheduler
      provider.dbUtils = originalDbUtils
      provider.shuttingDown = originalShuttingDown
      provider.fileIndexSettings = originalSettings
      resume.mockRestore()
    }
  })

  it('dispatches content indexing under the lease its owner acquired, without a recovery round', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    await admitContentFixture()
    const originalScheduler = provider.indexSchedulerService
    const originalDbUtils = provider.dbUtils
    const originalShuttingDown = provider.shuttingDown
    const originalSettings = provider.fileIndexSettings
    const files = [{ id: 9, path: '/tmp/scoped-owned.txt', name: 'scoped-owned.txt' }]
    const markPending = vi.fn(async () => undefined)
    const schedule = vi.fn(() => ({ accepted: 1, deferred: 0 }))
    const resume = vi
      .spyOn(FileProviderEnrichmentResumeService.prototype, 'resume')
      .mockImplementation(() => undefined)

    provider.fileIndexSettings = { ...originalSettings, contentIndexingEnabled: true }
    provider.dbUtils = { markFileEnrichmentPending: markPending }
    provider.indexSchedulerService = {
      schedule,
      cancelPending: vi.fn(),
      hasPendingWork: vi.fn(() => false)
    } as unknown as typeof provider.indexSchedulerService
    provider.shuttingDown = false

    try {
      await expect(
        provider.enqueueContentIndexing(files, 'watch-event', 'lease-owner')
      ).resolves.toEqual({ accepted: 1, deferred: 0 })

      // The owner's lease rides the dispatch, so its results stay fenceable and
      // its own drain can wait for exactly this work.
      expect(schedule).toHaveBeenCalledWith(files, 'watch-event', 'lease-owner')
      expect(markPending).toHaveBeenCalledWith([9])
      expect(resume).not.toHaveBeenCalled()
    } finally {
      provider.indexSchedulerService = originalScheduler
      provider.dbUtils = originalDbUtils
      provider.shuttingDown = originalShuttingDown
      provider.fileIndexSettings = originalSettings
      resume.mockRestore()
    }
  })

  it('never marks pending or dispatches content work while the content setting is off', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi
    const originalScheduler = provider.indexSchedulerService
    const originalDbUtils = provider.dbUtils
    const originalSettings = provider.fileIndexSettings
    const markPending = vi.fn(async () => undefined)
    const schedule = vi.fn(() => ({ accepted: 1, deferred: 0 }))
    const resume = vi
      .spyOn(FileProviderEnrichmentResumeService.prototype, 'resume')
      .mockImplementation(() => undefined)

    provider.fileIndexSettings = { ...originalSettings, contentIndexingEnabled: false }
    provider.dbUtils = { markFileEnrichmentPending: markPending }
    provider.indexSchedulerService = {
      schedule,
      cancelPending: vi.fn(),
      hasPendingWork: vi.fn(() => false)
    } as unknown as typeof provider.indexSchedulerService

    try {
      await expect(
        provider.scheduleIndexing(
          [{ id: 11, path: '/tmp/disabled.txt', name: 'disabled.txt' }],
          'watch-event',
          'lease-owner'
        )
      ).resolves.toEqual({ accepted: 0, deferred: 0 })

      // The gate sits before every downstream effect: no durable marker, no parser dispatch,
      // and no recovery round asked to look at the batch.
      expect(markPending).not.toHaveBeenCalled()
      expect(schedule).not.toHaveBeenCalled()
      expect(resume).not.toHaveBeenCalled()
    } finally {
      provider.indexSchedulerService = originalScheduler
      provider.dbUtils = originalDbUtils
      provider.fileIndexSettings = originalSettings
      resume.mockRestore()
    }
  })

  it('never lets a throttled indexing payload overwrite completed or idle state, including for late subscribers', () => {
    type ProgressStream = {
      emit: (payload: FileIndexProgressPayload) => void
      isCancelled: () => boolean
    }
    // The publisher is the only thing that holds stream state now, so a test drives it directly
    // through its own seams and resets it afterwards instead of reaching for the provider's fields.
    const publisher = (
      fileProvider as unknown as {
        progressStream: {
          register: (context: ProgressStream) => void
          emit: (payload: FileIndexProgressPayload) => void
          reset: () => void
        }
      }
    ).progressStream
    const now = new Date('2026-09-03T00:00:00.000Z')
    PollingService.getInstance().stop('test setup')
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate']
    })
    vi.setSystemTime(now)

    const payload = (
      stage: FileIndexProgressPayload['stage'],
      current: number,
      progress: number
    ) => ({
      stage,
      current,
      total: 100,
      progress,
      startTime: now.getTime(),
      estimatedRemainingMs: null,
      averageItemsPerSecond: 0
    })

    try {
      for (const terminalStage of ['completed', 'idle'] as const) {
        publisher.reset()

        const subscriber: ProgressStream = { emit: vi.fn(), isCancelled: vi.fn(() => false) }
        publisher.register(subscriber)
        publisher.emit(payload('indexing', 10, 0.1))
        publisher.emit(payload('indexing', 11, 0.1))
        publisher.emit(payload(terminalStage, 100, 1))

        expect(vi.mocked(subscriber.emit).mock.calls.map(([update]) => update.stage)).toEqual([
          'indexing',
          terminalStage
        ])
        vi.advanceTimersByTime(1_000)
        expect(vi.mocked(subscriber.emit).mock.calls.map(([update]) => update.stage)).toEqual([
          'indexing',
          terminalStage
        ])

        // A subscriber that arrives after the run ended replays the last payload, whatever it was.
        const lateSubscriber: ProgressStream = { emit: vi.fn(), isCancelled: vi.fn(() => false) }
        publisher.register(lateSubscriber)
        vi.advanceTimersByTime(0)
        expect(vi.mocked(lateSubscriber.emit)).toHaveBeenCalledWith(
          expect.objectContaining({ stage: terminalStage, progress: 1 })
        )
      }
    } finally {
      publisher.reset()
      PollingService.getInstance().stop('test cleanup')
      vi.useRealTimers()
    }
  })
})

interface FileUpdateRecordLike {
  id: number
  path: string
  name: string
  extension: string | null
  size: number | null
  ctime: Date
  mtime: Date
  type: string
  isDir: boolean
}

interface FileProviderUpdateExecutorTestApi extends FileProviderIndexingLifecycleTestApi {
  _processFileUpdates: (
    records: FileUpdateRecordLike[],
    chunkSize?: number
  ) => Promise<Array<Record<string, unknown>>>
  dbUtils: unknown
}

function buildUpdateRecords(count: number): FileUpdateRecordLike[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    path: `/tmp/canary-update-${index + 1}.txt`,
    name: `canary-update-${index + 1}.txt`,
    extension: '.txt',
    size: 16,
    ctime: new Date(2_000),
    mtime: new Date(3_000),
    type: 'file',
    isDir: false
  }))
}

describe('file-provider metadata update writer ownership (issue #476)', () => {
  function installDbUtils(provider: FileProviderUpdateExecutorTestApi) {
    const mainDbUpdate = vi.fn()
    const selectWhere = vi.fn()
    // One shared handle for both accessors (split off ⇒ read home === primary):
    // update-refresh reads go through getFileIndexReadDb, while mainDbUpdate
    // proves no UPDATE ever runs on a main-thread connection via either handle.
    const handle = {
      select: () => ({ from: () => ({ where: selectWhere }) }),
      update: mainDbUpdate
    }
    provider.dbUtils = {
      getDb: () => handle,
      getFileIndexReadDb: () => handle
    }
    return { mainDbUpdate, selectWhere }
  }

  it('routes update chunks through the worker persistence port, never main db.update', async () => {
    const provider = fileProvider as unknown as FileProviderUpdateExecutorTestApi
    const { mainDbUpdate, selectWhere } = installDbUtils(provider)
    const records = buildUpdateRecords(11)
    const firstChunkRows = records.slice(0, 10).map((record) => ({ ...record, refreshed: true }))
    const secondChunkRows = records.slice(10).map((record) => ({ ...record, refreshed: true }))
    selectWhere.mockResolvedValueOnce(firstChunkRows).mockResolvedValueOnce(secondChunkRows)

    const updated = await provider._processFileUpdates(records, 10)

    expect(filePersistenceUpdateFileMetadata).toHaveBeenCalledTimes(2)
    const firstChunk = filePersistenceUpdateFileMetadata.mock.calls[0][0]
    const secondChunk = filePersistenceUpdateFileMetadata.mock.calls[1][0]
    expect(firstChunk).toHaveLength(10)
    expect(secondChunk).toHaveLength(1)
    expect(firstChunk[0]).toMatchObject({
      id: 1,
      name: 'canary-update-1.txt',
      extension: '.txt',
      size: 16,
      isDir: false,
      type: 'file'
    })
    expect(firstChunk[0].lastIndexedAt).toBeInstanceOf(Date)
    expect(firstChunk[0]).not.toHaveProperty('path')
    expect(secondChunk[0]).toMatchObject({ id: 11, name: 'canary-update-11.txt' })
    expect(mainDbUpdate).not.toHaveBeenCalled()
    expect(updated).toEqual([...firstChunkRows, ...secondChunkRows])
  })

  it('commits earlier chunks and propagates a later chunk failure without main writes', async () => {
    const provider = fileProvider as unknown as FileProviderUpdateExecutorTestApi
    const { mainDbUpdate, selectWhere } = installDbUtils(provider)
    const records = buildUpdateRecords(11)
    selectWhere.mockResolvedValue(records.slice(0, 10))
    filePersistenceUpdateFileMetadata
      .mockResolvedValueOnce({ requested: 10, updated: 10, missingFileIds: [] })
      .mockRejectedValueOnce(new Error('SQLITE_BUSY: database is locked'))

    await expect(provider._processFileUpdates(records, 10)).rejects.toThrow('SQLITE_BUSY')

    expect(filePersistenceUpdateFileMetadata).toHaveBeenCalledTimes(2)
    expect(mainDbUpdate).not.toHaveBeenCalled()
    // Refresh ran only for the committed chunk; the failed chunk never reached refresh.
    expect(selectWhere).toHaveBeenCalledTimes(1)
  })

  it('fails without touching main db when the persistence port is unavailable', async () => {
    const provider = fileProvider as unknown as FileProviderUpdateExecutorTestApi
    const { mainDbUpdate, selectWhere } = installDbUtils(provider)
    provider.setFilePersistencePort(null)

    await expect(provider._processFileUpdates(buildUpdateRecords(3), 10)).rejects.toThrow(
      'FILE_PERSISTENCE_PORT_UNAVAILABLE'
    )
    expect(filePersistenceUpdateFileMetadata).not.toHaveBeenCalled()
    expect(mainDbUpdate).not.toHaveBeenCalled()
    expect(selectWhere).not.toHaveBeenCalled()
  })
})

interface RuntimeAckFileRow {
  id: number
  path: string
  name: string
  type: string
}

interface FileProviderRuntimeAckTestApi extends FileProviderIndexingLifecycleTestApi {
  handleIndexedSourceRuntimeRecordsApplied: (
    records: ReadonlyArray<{ path: string; metadata?: Record<string, unknown> }>,
    mutationLeaseId?: string
  ) => Promise<void>
  scheduleIndexing: (
    files: RuntimeAckFileRow[],
    reason: string,
    mutationLeaseId?: string
  ) => Promise<unknown>
}

function runtimeAckFile(id: number, filePath: string): RuntimeAckFileRow {
  return { id, path: filePath, name: path.basename(filePath), type: 'file' }
}

function createRuntimeAckDbUtils(
  files: RuntimeAckFileRow[],
  progress: Array<{ fileId: number; status: string }>
) {
  const addFileExtensions = vi.fn(async () => undefined)
  return {
    addFileExtensions,
    getFileIndexReadDb: () => ({
      select: () => ({ from: () => ({ where: vi.fn(async () => files) }) })
    }),
    getFileIndexProgressByFileIds: vi.fn(async () => progress)
  }
}

/**
 * The runtime writer's ack fires for a committed base batch, and it decides
 * re-admission from the durable `file_index_progress` rows: a file that already
 * reached a terminal status must not be flipped back to pending by the ack, or
 * every ack re-queues work the worker already finished (the re-admission loop).
 * Per A15, base acknowledgements also write zero `file_extensions.keywords` rows.
 */
describe('runtime writer ack re-admission', () => {
  it('schedules only files without terminal progress and writes no unread file_extensions.keywords rows', async () => {
    const provider = fileProvider as unknown as FileProviderRuntimeAckTestApi
    const originalDbUtils = provider.dbUtils
    const originalScheduleIndexing = provider.scheduleIndexing
    const records = [
      { path: '/tmp/ack-completed.txt', metadata: { runtimePublication: 'base' } },
      { path: '/tmp/ack-skipped.txt', metadata: { runtimePublication: 'base' } },
      { path: '/tmp/ack-failed.txt', metadata: { runtimePublication: 'base' } },
      { path: '/tmp/ack-pending.txt', metadata: { runtimePublication: 'base' } },
      { path: '/tmp/ack-processing.txt', metadata: { runtimePublication: 'base' } },
      // No progress row at all: never enriched, so it is a candidate.
      { path: '/tmp/ack-unenriched.txt', metadata: { runtimePublication: 'base' } }
    ]
    const files = records.map((record, index) => runtimeAckFile(index + 1, record.path))
    const ackDbUtils = createRuntimeAckDbUtils(files, [
      { fileId: 1, status: 'completed' },
      { fileId: 2, status: 'skipped' },
      { fileId: 3, status: 'failed' },
      { fileId: 4, status: 'pending' },
      { fileId: 5, status: 'processing' }
    ])
    provider.dbUtils = ackDbUtils
    const scheduledCalls: Array<{ ids: number[]; reason: string; mutationLeaseId?: string }> = []
    provider.scheduleIndexing = vi.fn(
      async (batch: RuntimeAckFileRow[], reason: string, mutationLeaseId?: string) => {
        scheduledCalls.push({ ids: batch.map((file) => file.id), reason, mutationLeaseId })
      }
    )

    try {
      await provider.handleIndexedSourceRuntimeRecordsApplied(records, 'lease-ack')
    } finally {
      provider.dbUtils = originalDbUtils
      provider.scheduleIndexing = originalScheduleIndexing
    }

    expect(scheduledCalls).toEqual([
      { ids: [4, 5, 6], reason: 'runtime-writer-ack', mutationLeaseId: 'lease-ack' }
    ])
    expect(ackDbUtils.addFileExtensions).not.toHaveBeenCalled()
  })

  it('keeps an all-terminal batch out of the scheduler without writing file_extensions', async () => {
    const provider = fileProvider as unknown as FileProviderRuntimeAckTestApi
    const originalDbUtils = provider.dbUtils
    const originalScheduleIndexing = provider.scheduleIndexing
    const records = [
      { path: '/tmp/ack-completed.txt', metadata: { runtimePublication: 'base' } },
      { path: '/tmp/ack-skipped.txt', metadata: { runtimePublication: 'base' } },
      { path: '/tmp/ack-failed.txt', metadata: { runtimePublication: 'base' } }
    ]
    const files = records.map((record, index) => runtimeAckFile(index + 1, record.path))
    const ackDbUtils = createRuntimeAckDbUtils(files, [
      { fileId: 1, status: 'completed' },
      { fileId: 2, status: 'skipped' },
      { fileId: 3, status: 'failed' }
    ])
    provider.dbUtils = ackDbUtils
    const scheduleIndexing = vi.fn(async () => undefined)
    provider.scheduleIndexing = scheduleIndexing

    try {
      await provider.handleIndexedSourceRuntimeRecordsApplied(records, 'lease-ack')
    } finally {
      provider.dbUtils = originalDbUtils
      provider.scheduleIndexing = originalScheduleIndexing
    }

    expect(scheduleIndexing).not.toHaveBeenCalled()
    expect(ackDbUtils.addFileExtensions).not.toHaveBeenCalled()
  })

  it('ignores records that were not published as the base batch', async () => {
    const provider = fileProvider as unknown as FileProviderRuntimeAckTestApi
    const originalDbUtils = provider.dbUtils
    const originalScheduleIndexing = provider.scheduleIndexing
    const records = [
      { path: '/tmp/ack-enriched.txt', metadata: { runtimePublication: 'worker-enrichment' } }
    ]
    const files = [runtimeAckFile(1, records[0].path)]
    const ackDbUtils = createRuntimeAckDbUtils(files, [])
    provider.dbUtils = ackDbUtils
    const scheduleIndexing = vi.fn(async () => undefined)
    provider.scheduleIndexing = scheduleIndexing

    try {
      await provider.handleIndexedSourceRuntimeRecordsApplied(records)
    } finally {
      provider.dbUtils = originalDbUtils
      provider.scheduleIndexing = originalScheduleIndexing
    }

    expect(scheduleIndexing).not.toHaveBeenCalled()
    expect(ackDbUtils.addFileExtensions).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'enabled', enabled: true, expectedStatus: 'pending', expectedError: null },
    {
      name: 'disabled',
      enabled: false,
      expectedStatus: 'skipped',
      expectedError: 'content-indexing-disabled'
    }
  ])(
    're-admits a metadata-unchanged manual file only with content policy $name',
    async ({ enabled, expectedStatus, expectedError }) => {
      const provider = fileProvider as unknown as FileProviderRuntimeAckTestApi & {
        handleIncrementalAddsOrChanges: (
          entries: Array<[string, { action: 'add'; rawPath: string; manual: boolean }]>
        ) => Promise<void>
        indexSchedulerService: FileProviderLeaseRecoveryTestApi['indexSchedulerService']
        drainIndexedSourceMutations: FileProviderLeaseRecoveryTestApi['drainIndexedSourceMutations']
      }
      const fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-manual-content-refresh-'))
      const backingFilePath = path.join(fixtureDir, 'unchanged.txt')
      // Manual admission correctly excludes the OS temporary root. Map only this fixture's
      // logical document path to its private backing file at the filesystem boundary.
      const filePath = '/Users/tuff-manual-refresh-fixture/Documents/unchanged.txt'
      const actualLstat = fs.lstat.bind(fs)
      const fileMetadata = vi
        .spyOn(fs, 'lstat')
        .mockImplementation(async (candidate) =>
          actualLstat(candidate === filePath ? backingFilePath : candidate)
        )
      const client = createClient({ url: ':memory:' })
      const originalDbUtils = provider.dbUtils
      const originalSearchIndex = provider.searchIndex
      const originalScheduler = provider.indexSchedulerService
      const originalSettings = capacityFixture.fileIndexSettings
      // The background drain is outside this admission contract; the actual progress write,
      // writer acknowledgement filter and policy-controlled scheduler ingress remain intact.
      const drain = vi.spyOn(provider, 'drainIndexedSourceMutations').mockResolvedValue(undefined)
      const queuedFileIds: number[] = []

      try {
        await client.execute(`CREATE TABLE files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        display_name TEXT,
        extension TEXT,
        size INTEGER,
        mtime INTEGER NOT NULL,
        ctime INTEGER NOT NULL,
        last_indexed_at INTEGER NOT NULL,
        is_dir INTEGER NOT NULL,
        type TEXT NOT NULL,
        content TEXT,
        embedding_status TEXT NOT NULL
      )`)
        await client.execute(`CREATE TABLE file_index_progress (
        file_id INTEGER PRIMARY KEY,
        status TEXT NOT NULL,
        progress INTEGER NOT NULL,
        processed_bytes INTEGER,
        total_bytes INTEGER,
        last_error TEXT,
        started_at INTEGER,
        updated_at INTEGER NOT NULL
      )`)
        await fs.writeFile(backingFilePath, 'content waiting for the first authorized parse')
        const details = await fs.lstat(backingFilePath)
        const db = drizzle(client, { schema })
        const [file] = await db
          .insert(schema.files)
          .values({
            path: filePath,
            name: path.basename(filePath),
            extension: '.txt',
            size: details.size,
            mtime: details.mtime,
            ctime: details.birthtime,
            lastIndexedAt: new Date(0),
            isDir: false,
            type: 'file',
            content: null,
            embeddingStatus: 'none'
          })
          .returning()
        await db.insert(schema.fileIndexProgress).values({
          fileId: file.id,
          status: 'skipped',
          progress: 0,
          lastError: 'content-indexing-disabled',
          updatedAt: new Date(1_000)
        })
        const { createDbUtils } =
          await vi.importActual<typeof DbUtilsModule>('../../../../db/utils')
        provider.dbUtils = createDbUtils(db)
        provider.searchIndex = {}
        capacityFixture.fileIndexSettings = {
          ...originalSettings,
          contentIndexingEnabled: enabled
        }
        if (enabled) await admitContentFixture()
        provider.indexSchedulerService = {
          schedule: (batch: Parameters<typeof provider.indexSchedulerService.schedule>[0]) => {
            queuedFileIds.push(...batch.map((entry) => entry.id!))
            return { accepted: batch.length, deferred: 0 }
          }
        } as unknown as typeof provider.indexSchedulerService
        const delegate: FileIndexedSourceRuntimeMutationDelegate = {
          withMutationLease: async (operation) => operation('lease-manual-refresh'),
          applyBatch: async ({ records, mutationLeaseId }) => {
            await provider.handleIndexedSourceRuntimeRecordsApplied(
              records.map((record) => ({ path: record.path!, metadata: record.metadata })),
              mutationLeaseId
            )
          },
          applyBatchWithPersistence: async () => ({ persistedCount: 0 }),
          publishFileDeletionCommit: runtimePublishFileDeletionCommit,
          cleanupSource: runtimeCleanupSource,
          countSource: runtimeCountSource,
          publishContentCleared: runtimePublishContentCleared,
          drainSource: runtimeDrainSource,
          scanSource: runtimeScanSource
        }
        provider.setIndexedSourceRuntimeMutationDelegate(delegate)
        await provider.handleIndexedSourceRuntimeRecordsApplied(
          [{ path: filePath, metadata: { runtimePublication: 'base' } }],
          'lease-before-manual-refresh'
        )
        expect(queuedFileIds).toEqual([])

        await provider.handleIncrementalAddsOrChanges([
          ['', { action: 'add', rawPath: filePath, manual: true }]
        ])

        const [progress] = await db.select().from(schema.fileIndexProgress)
        expect({ status: progress.status, lastError: progress.lastError }).toEqual({
          status: expectedStatus,
          lastError: expectedError
        })
        expect(queuedFileIds).toEqual(enabled ? [file.id] : [])
        expect(await db.select().from(schema.files)).toEqual([file])
      } finally {
        provider.dbUtils = originalDbUtils
        provider.searchIndex = originalSearchIndex
        provider.indexSchedulerService = originalScheduler
        capacityFixture.fileIndexSettings = originalSettings
        installRuntimeDependencies(provider)
        drain.mockRestore()
        fileMetadata.mockRestore()
        client.close()
        await fs.rm(fixtureDir, { recursive: true, force: true })
      }
    }
  )

  it('cancels the index worker recoverably on storage pause instead of permanently closing it', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi & {
      contentIndexPolicyService: FileProviderContentIndexPolicyService
      embeddingService: { cancelPending?: () => void } | null
      fileIndexWorker: {
        cancelPending: () => number
        shutdown: () => void
        isClosed: () => boolean
      }
    }
    const originalWorker = provider.fileIndexWorker
    const originalEmbeddingService = provider.embeddingService
    let closed = false
    const cancelPending = vi.fn(() => 1)
    const shutdown = vi.fn(() => {
      closed = true
    })
    provider.embeddingService = {
      semanticSearch: vi.fn(async () => []),
      cancelPending: vi.fn()
    }
    provider.fileIndexWorker = {
      cancelLease: vi.fn(() => 0),
      cancelPending,
      shutdown,
      isClosed: () => closed
    }
    const policyDeps = (
      provider.contentIndexPolicyService as unknown as {
        deps: { cancelPending: () => void }
      }
    ).deps

    try {
      policyDeps.cancelPending()
      expect(cancelPending).toHaveBeenCalledTimes(1)
      expect(shutdown).not.toHaveBeenCalled()
      expect(provider.fileIndexWorker.isClosed()).toBe(false)
    } finally {
      provider.fileIndexWorker = originalWorker
      provider.embeddingService = originalEmbeddingService
    }
  })

  it('cancels the index worker recoverably on unscoped drain timeout so recovery can respawn', async () => {
    const provider = fileProvider as unknown as FileProviderLeaseRecoveryTestApi & {
      fileIndexWorker: {
        cancelPending: () => number
        shutdown: () => void
      }
    }
    const originalScheduler = provider.indexSchedulerService
    const originalWorker = provider.fileIndexWorker
    const cancelPending = vi.fn(() => 1)
    const shutdown = vi.fn()
    const resume = vi
      .spyOn(FileProviderEnrichmentResumeService.prototype, 'resume')
      .mockImplementation(() => undefined)

    provider.indexSchedulerService = {
      drain: vi.fn().mockRejectedValueOnce(new Error('file-index-search-drain-timeout:unscoped')),
      getDrainTimeoutMs: vi.fn(() => 60_000),
      cancelPending: vi.fn()
    } as unknown as typeof provider.indexSchedulerService
    provider.fileIndexWorker = {
      cancelPending,
      shutdown
    } as unknown as typeof provider.fileIndexWorker

    try {
      await provider.drainIndexedSourceMutations('unscoped-timeout')
      expect(cancelPending).toHaveBeenCalledTimes(1)
      expect(shutdown).not.toHaveBeenCalled()
      expect(resume).toHaveBeenCalledWith('recovery.unscoped-timeout')
    } finally {
      provider.indexSchedulerService = originalScheduler
      provider.fileIndexWorker = originalWorker
      resume.mockRestore()
    }
  })
})
