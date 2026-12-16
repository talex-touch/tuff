import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) => `/tmp/tuff-service-container-${name}`),
    getVersion: vi.fn(() => '0.0.0-test'),
    getAppPath: vi.fn(() => '/tmp/tuff-service-container-app'),
    isPackaged: false
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
    getFocusedWindow: vi.fn(() => null)
  },
  ipcMain: {
    on: vi.fn(),
    handle: vi.fn(),
    removeHandler: vi.fn()
  },
  MessageChannelMain: vi.fn(),
  shell: {
    openPath: vi.fn()
  }
}))

vi.mock('@sentry/electron/main', () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  setTag: vi.fn(),
  setContext: vi.fn(),
  setUser: vi.fn(),
  flush: vi.fn(async () => true)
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

import { DEFAULT_FILE_INDEX_SETTINGS } from '../types'
import {
  FilePersistenceRouter,
  type FilePersistenceDatabaseManager
} from './file-persistence-router'
import {
  createFileProviderServices,
  type FileProviderServiceContainerDeps
} from './file-provider-service-container'
import type { FileProviderIndexSchedulerDeps } from './file-provider-index-scheduler-service'

function createTestDeps(overrides: Partial<FileProviderServiceContainerDeps> = {}) {
  let splitEnabled = false
  const schedulePrimaryDbWrite = vi.fn(
    async <T>(_label: string, operation: () => Promise<T>) => await operation()
  )
  const waitForPrimaryDbCapacity = vi.fn(async () => undefined)
  const execSearchIndexWrite = vi.fn(async () => [])
  const persistenceRouter = new FilePersistenceRouter({
    getDatabaseManager: () => ({
      getDb: vi.fn() as unknown as FilePersistenceDatabaseManager['getDb'],
      getSearchDb: vi.fn() as unknown as FilePersistenceDatabaseManager['getSearchDb'],
      getSearchDatabaseFilePath: () => '/tmp/search-index.db',
      isSearchSplitEnabled: () => splitEnabled
    }),
    logWarn: vi.fn(),
    logError: vi.fn(),
    execSearchIndexWrite,
    schedulePrimaryDbWrite: async <T>(label: string, operation: () => Promise<T>): Promise<T> =>
      (await schedulePrimaryDbWrite(label, operation)) as T,
    waitForPrimaryDbCapacity
  })
  const pendingResults = new Map()
  const inflightResults = new Map()
  const deps: FileProviderServiceContainerDeps = {
    sourceId: 'file-provider',
    providerName: 'File Provider',
    providerType: 'file',
    baseWatchPaths: ['/tmp/watch-root'],
    timestampToleranceMs: 1_000,
    enableFileIconExtraction: false,
    emptyOpenerLogo: 'data:image/svg+xml;utf8,',
    iconWriteMaxQueue: 24,
    persistenceRouter,
    getDbUtils: () => null,
    getSearchIndex: () => null,
    getEmbeddingService: () => null,
    getDatabaseFilePath: () => '/tmp/database.db',
    getWatchPaths: () => ['/tmp/watch-root'],
    getFileIndexSettings: () => ({ ...DEFAULT_FILE_INDEX_SETTINGS }),
    getContentCapacityDatabaseSource: () => null,
    getPendingIndexWorkerResults: () => pendingResults,
    getInflightIndexWorkerResults: () => inflightResults,
    isShuttingDown: () => false,
    isInitializing: () => false,
    isRuntimeMutationDelegateReady: () => false,
    clearIndexFullFailure: vi.fn(),
    requireRuntimeMutationDelegate: () => {
      throw new Error('INDEXED_SOURCE_RUNTIME_MUTATION_DELEGATE_UNAVAILABLE')
    },
    normalizePath: (rawPath) => rawPath.toLowerCase(),
    isWithinWatchRoots: () => true,
    isSearchPathAdmitted: () => true,
    isIndexWorkerMutationLeaseCancelled: () => false,
    countSearchIndexByProvider: vi.fn(async () => 0),
    resetFileIndexRuntimeStateViaIndexedRuntime: vi.fn(async (request) => ({
      sourceId: 'file-provider',
      reason: request.reason,
      clearedSearchIndex: false,
      clearedSearchIndexRows: 0,
      clearedScanProgress: false,
      scanProgressRows: 0,
      startedAt: 0,
      completedAt: 0
    })),
    syncWatchServiceState: vi.fn(),
    ensureFileSystemWatchers: vi.fn(async () => undefined),
    runAutoIndexing: vi.fn(async () => true),
    prepareIncrementalFlush: vi.fn(async () => true),
    processIncrementalEntries: vi.fn(async () => undefined),
    handleIncrementalDeletes: vi.fn(async () => ({
      deleted: [],
      deletedIds: [],
      deletedPaths: []
    })),
    handleIncrementalAddsOrChanges: vi.fn(async () => undefined),
    insertIncrementalRecords: vi.fn(async () => []),
    processFileUpdates: vi.fn(async () => []),
    buildFileRecord: vi.fn(async () => null),
    scanDirectoryBatchesWithWorker: async function* () {},
    scanDirectoryBatchesDirectStream: async function* () {},
    getReconciliationDbFilesByPaths: vi.fn(async () => []),
    persistAndPublishFullScanBatch: vi.fn(async () => ({ insertedCount: 0 })),
    persistReconciledUpdates: vi.fn(async () => ({ updatedCount: 0 })),
    emitCommittedScanProgress: vi.fn(async () => undefined),
    emitIndexedSourceRecordBatchFromBatch: vi.fn(async () => undefined),
    scheduleIndexing: vi.fn(async () => ({ accepted: 0, deferred: 0 })),
    waitForSearchIndexDrain: vi.fn(async () => undefined),
    clearContentIndexingDataWithLease: vi.fn(async () => undefined),
    publishCommittedWorkerRecords: vi.fn(async () => 0),
    logInfo: vi.fn(),
    logDebug: vi.fn(),
    logWarn: vi.fn(),
    logError: vi.fn(),
    ...overrides
  }

  return {
    deps,
    persistenceRouter,
    setSplitEnabled: (value: boolean) => {
      splitEnabled = value
    },
    schedulePrimaryDbWrite,
    waitForPrimaryDbCapacity,
    execSearchIndexWrite
  }
}

describe('createFileProviderServices', () => {
  it('preserves AIMD upsertBatchScheduler (maxSize: 500) and flushBatchScheduler (maxSize: 200) invariants', () => {
    const { deps } = createTestDeps()
    const services = createFileProviderServices(deps)

    try {
      expect(services.upsertBatchScheduler.currentSize).toBe(250)
      for (let i = 0; i < 300; i += 1) {
        services.upsertBatchScheduler.recordDuration(10)
      }
      expect(services.upsertBatchScheduler.currentSize).toBe(500)

      expect(services.flushBatchScheduler.currentSize).toBe(50)
      for (let i = 0; i < 200; i += 1) {
        services.flushBatchScheduler.recordDuration(10)
      }
      expect(services.flushBatchScheduler.currentSize).toBe(200)
    } finally {
      services.contentIndexPolicyService.dispose()
      services.indexRuntimeService.dispose()
      void services.embeddingBatchCoordinator.stop()
      services.indexSchedulerService.close()
      services.watchService.dispose()
    }
  })

  it('routes split-aware checks dynamically through FilePersistenceRouter instead of capturing booleans', async () => {
    const { deps, setSplitEnabled, schedulePrimaryDbWrite, waitForPrimaryDbCapacity } =
      createTestDeps()
    const services = createFileProviderServices(deps)

    try {
      const watchSplit = (
        services.watchService as unknown as {
          isSearchSplitEnabled: () => boolean
        }
      ).isSearchSplitEnabled
      const resetSplit = (
        services.runtimeResetService as unknown as {
          isSearchSplitEnabled: () => boolean
        }
      ).isSearchSplitEnabled
      const rowStoreSplit = (
        services.indexRowStore as unknown as {
          deps: { isSearchSplitEnabled: () => boolean }
        }
      ).deps.isSearchSplitEnabled
      const assetDeps = (
        services.assetService as unknown as {
          deps: {
            withDbWrite: (label: string, op: () => Promise<string>) => Promise<string>
            waitForWriteCapacity: (maxQueued: number, label: string) => Promise<boolean>
          }
        }
      ).deps

      expect(watchSplit()).toBe(false)
      expect(resetSplit()).toBe(false)
      expect(rowStoreSplit()).toBe(false)
      await assetDeps.withDbWrite('icon-write', async () => 'ok')
      await assetDeps.waitForWriteCapacity(24, 'icon-write')
      expect(schedulePrimaryDbWrite).toHaveBeenCalledTimes(1)
      expect(waitForPrimaryDbCapacity).toHaveBeenCalledTimes(1)

      setSplitEnabled(true)
      expect(watchSplit()).toBe(true)
      expect(resetSplit()).toBe(true)
      expect(rowStoreSplit()).toBe(true)
      await assetDeps.withDbWrite('icon-write', async () => 'ok')
      await assetDeps.waitForWriteCapacity(24, 'icon-write')
      expect(schedulePrimaryDbWrite).toHaveBeenCalledTimes(1)
      expect(waitForPrimaryDbCapacity).toHaveBeenCalledTimes(1)
    } finally {
      services.contentIndexPolicyService.dispose()
      services.indexRuntimeService.dispose()
      services.indexSchedulerService.close()
      services.watchService.dispose()
    }
  })

  it('resolves cross-service overrides dynamically through the container and preserves lease gating', async () => {
    const { deps } = createTestDeps()
    const services = createFileProviderServices(deps)

    try {
      const schedulerDispatch = (
        services.indexSchedulerService as unknown as {
          indexFiles: FileProviderIndexSchedulerDeps['indexFiles']
        }
      ).indexFiles

      await expect(
        schedulerDispatch('/tmp/db', 'file-provider', 'file', [
          { id: 1, path: '/tmp/a.txt', name: 'a.txt', mtime: 0, ctime: 0 }
        ])
      ).rejects.toThrow('FILE_INDEX_MUTATION_LEASE_REQUIRED')

      const mockIndexFiles = vi.fn(async () => ({ processed: 1, failed: 0 }))
      const mockCancelPending = vi.fn(() => 1)
      services.fileIndexWorker = {
        indexFiles: mockIndexFiles,
        cancelPending: mockCancelPending
      } as unknown as typeof services.fileIndexWorker
      services.indexRuntimeService = {
        waitForPersisted: vi.fn(async () => true),
        cancelDeferredFlush: vi.fn(),
        dispose: vi.fn()
      } as unknown as typeof services.indexRuntimeService
      services.contentIndexPolicyService = {
        checkAdmission: vi.fn(async () => true),
        dispose: vi.fn()
      } as unknown as typeof services.contentIndexPolicyService

      await expect(
        schedulerDispatch('/tmp/db', 'file-provider', 'file', [
          {
            id: 1,
            path: '/tmp/a.txt',
            name: 'a.txt',
            mtime: 0,
            ctime: 0,
            mutationLeaseId: 'lease-1'
          }
        ])
      ).resolves.toEqual({ processed: 1, failed: 0 })
      expect(mockIndexFiles).toHaveBeenCalledTimes(1)
    } finally {
      services.contentIndexPolicyService.dispose()
      services.indexRuntimeService.dispose()
      services.indexSchedulerService.close()
      services.watchService.dispose()
    }
  })
})
