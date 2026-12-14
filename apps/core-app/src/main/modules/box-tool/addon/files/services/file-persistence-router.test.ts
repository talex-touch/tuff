import { IndexedWriteUpdateExecutorService } from '@talex-touch/utils/search'
import { describe, expect, it, vi } from 'vitest'
import type { FilePersistencePort } from '../../../search-engine/search-index-writer'
import type { FileUpdateRecord } from '../file-provider-index-contracts'
import {
  FilePersistenceRouter,
  type FilePersistenceDatabaseManager
} from './file-persistence-router'
import { FileProviderIndexRowStore } from './file-provider-index-row-store'

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createPort(overrides: Partial<FilePersistencePort> = {}): FilePersistencePort {
  return {
    waitUntilReady: vi.fn(async () => undefined),
    persistEntries: vi.fn(async () => ({
      entries: 0,
      chunks: 0,
      persistedRows: 0,
      fileUpdates: 0,
      progressRows: 0,
      embeddings: 0
    })),
    upsertFiles: vi.fn(async () => []),
    updateFileMetadata: vi.fn(async () => ({ requested: 0, updated: 0, missingFileIds: [] })),
    upsertScanProgress: vi.fn(async () => 0),
    removeFileRecords: vi.fn(async () => ({
      deletedIds: [],
      deletedPaths: [],
      deletedRecords: [],
      removedIndexedItems: 0,
      skippedMissing: 0,
      skippedChanged: 0,
      commitId: null,
      deferred: false
    })),
    removeMissingFileSearchRecords: vi.fn(async () => ({
      deletedIds: [],
      deletedPaths: [],
      deletedRecords: [],
      removedIndexedItems: 0,
      skippedPresent: 0,
      commitId: null,
      deferred: false
    })),
    listPendingFileDeletionCommits: vi.fn(async () => ({ commits: [], deferred: false })),
    acknowledgeFileDeletionCommits: vi.fn(async () => ({ acknowledged: 0, deferred: false })),
    removeFileExtensions: vi.fn(async () => undefined),
    getStatus: vi.fn(async () => ({
      name: 'search-index',
      state: 'idle' as const,
      threadId: 1,
      pending: 0,
      lastTask: null,
      lastError: null,
      uptimeMs: 10,
      metrics: null
    })),
    hasPendingWork: vi.fn(() => false),
    drain: vi.fn(async () => undefined),
    ...overrides
  }
}

describe('FilePersistenceRouter', () => {
  it('resolves split topology per call without capturing construction-time state', async () => {
    let splitEnabled = false
    const schedulePrimaryDbWrite = vi.fn(
      async <T>(_label: string, operation: () => Promise<T>) => await operation()
    )
    const waitForPrimaryDbCapacity = vi.fn(async () => undefined)
    const router = new FilePersistenceRouter({
      getDatabaseManager: () => ({
        getDb: vi.fn() as unknown as FilePersistenceDatabaseManager['getDb'],
        getSearchDb: vi.fn() as unknown as FilePersistenceDatabaseManager['getSearchDb'],
        getSearchDatabaseFilePath: () => '/tmp/search-index.db',
        isSearchSplitEnabled: () => splitEnabled
      }),
      logWarn: vi.fn(),
      logError: vi.fn(),
      schedulePrimaryDbWrite: async <T>(label: string, operation: () => Promise<T>): Promise<T> =>
        (await schedulePrimaryDbWrite(label, operation)) as T,
      waitForPrimaryDbCapacity
    })

    expect(router.isSearchSplitEnabled()).toBe(false)
    await router.runSplitAwareDbWrite('split-off', async () => 'primary')
    await router.waitForPrimaryWriteCapacity(4)
    expect(await router.waitForCacheWriteCapacity(24, 'icon')).toBe(true)
    expect(schedulePrimaryDbWrite).toHaveBeenCalledTimes(1)
    expect(waitForPrimaryDbCapacity).toHaveBeenCalledTimes(2)

    splitEnabled = true
    expect(router.isSearchSplitEnabled()).toBe(true)
    await router.runSplitAwareDbWrite('split-on', async () => 'worker')
    await router.waitForPrimaryWriteCapacity(4)
    expect(await router.waitForCacheWriteCapacity(24, 'icon')).toBe(true)
    expect(schedulePrimaryDbWrite).toHaveBeenCalledTimes(1)
    expect(waitForPrimaryDbCapacity).toHaveBeenCalledTimes(2)
  })

  it('catches primary backpressure failures in waitForCacheWriteCapacity when split is off', async () => {
    const logWarn = vi.fn()
    const error = new Error('DB_WRITE_BACKPRESSURE')
    const router = new FilePersistenceRouter({
      getDatabaseManager: () => null,
      logWarn,
      logError: vi.fn(),
      waitForPrimaryDbCapacity: vi.fn(async () => {
        throw error
      })
    })

    await expect(router.waitForCacheWriteCapacity(24, 'icon-cache')).resolves.toBe(false)
    expect(logWarn).toHaveBeenCalledWith(
      'Skipped cache write after DB backpressure failure',
      error,
      {
        label: 'icon-cache'
      }
    )
  })

  it('manages FilePersistencePort readiness caching, failure reset, and port lifecycle', async () => {
    const logWarn = vi.fn()
    const logError = vi.fn()
    const router = new FilePersistenceRouter({
      getDatabaseManager: () => null,
      logWarn,
      logError
    })

    expect(router.getPort()).toBeNull()
    expect(() => router.requirePort()).toThrow('FILE_PERSISTENCE_PORT_UNAVAILABLE')
    await expect(router.ensurePortReady('startup')).resolves.toBe(false)
    expect(logWarn).toHaveBeenCalledWith(
      'File persistence port operation skipped: port unavailable',
      undefined,
      { reason: 'startup' }
    )

    const waitUntilReady = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('worker boot failed'))
      .mockResolvedValueOnce(undefined)
    const port = createPort({ waitUntilReady, hasPendingWork: vi.fn(() => true) })
    router.setPort(port)

    await expect(router.ensurePortReady('first')).resolves.toBe(false)
    expect(logError).toHaveBeenCalledTimes(1)
    expect(logWarn).toHaveBeenCalledWith(
      'File persistence port operation skipped: readiness unavailable',
      undefined,
      { reason: 'first' }
    )

    // Failure cleared the cached promise so a subsequent attempt retries and caches success.
    await expect(router.ensurePortReady('second')).resolves.toBe(true)
    await expect(router.ensurePortReady('third')).resolves.toBe(true)
    expect(waitUntilReady).toHaveBeenCalledTimes(2)
    expect(router.hasPendingWork()).toBe(true)
    await router.drainPort(5_000)
    expect(port.drain).toHaveBeenCalledWith(5_000)

    router.setPort(null)
    expect(router.hasPendingWork()).toBe(false)
    expect(await router.getPortStatus()).toBeNull()
  })

  it('builds split-aware embedding routing that resolves split state per call and forwards execWrite', async () => {
    let split = false
    const primaryDb = { kind: 'primary' } as unknown as ReturnType<
      FilePersistenceDatabaseManager['getDb']
    >
    const searchDb = { kind: 'search' } as unknown as ReturnType<
      FilePersistenceDatabaseManager['getSearchDb']
    >
    const execSearchIndexWrite = vi.fn(async () => [
      { rowsAffected: 1, lastInsertRowid: null, rows: [] }
    ])
    const router = new FilePersistenceRouter({
      getDatabaseManager: () => null,
      logWarn: vi.fn(),
      logError: vi.fn(),
      execSearchIndexWrite
    })
    const routing = router.createEmbeddingRouting({
      getDb: () => primaryDb,
      getSearchDb: () => searchDb,
      getSearchDatabaseFilePath: () => '/tmp/search-index.db',
      isSearchSplitEnabled: () => split
    })

    expect(routing.isSplitEnabled()).toBe(false)
    split = true
    expect(routing.isSplitEnabled()).toBe(true)
    expect(routing.getPrimaryDb()).toBe(primaryDb)
    expect(routing.getReadDb()).toBe(searchDb)
    expect(routing.getDatabasePath()).toBe('/tmp/search-index.db')

    await routing.execWrite([{ sql: 'DELETE FROM embeddings', args: [] }], 'transaction')
    expect(execSearchIndexWrite).toHaveBeenCalledWith(
      [{ sql: 'DELETE FROM embeddings', args: [] }],
      'transaction'
    )
  })

  it('reads file rows exclusively from getFileIndexReadDb() to enforce split-DB row ID isolation', async () => {
    const searchRows = [{ id: 901, path: '/tmp/a.txt' }]
    const where = vi.fn(async () => searchRows)
    const from = vi.fn(() => ({ where }))
    const select = vi.fn(() => ({ from }))
    const getFileIndexReadDb = vi.fn(() => ({ select }))
    const getDb = vi.fn(() => {
      throw new Error('primary DB must never be read for search-home row IDs')
    })
    const dbUtils = { getFileIndexReadDb, getDb } as unknown as Parameters<
      FilePersistenceRouter['readExistingRowsByPaths']
    >[0]
    const router = new FilePersistenceRouter({
      getDatabaseManager: () => null,
      logWarn: vi.fn(),
      logError: vi.fn()
    })

    await expect(router.readExistingRowsByPaths(dbUtils, ['/tmp/a.txt'])).resolves.toEqual(
      searchRows
    )
    await expect(router.readFileRowsByPaths(dbUtils, ['/tmp/a.txt'])).resolves.toEqual(searchRows)
    await expect(router.readRowsByIds(dbUtils, [901])).resolves.toEqual(searchRows)
    await expect(router.readReconciliationFilesByPaths(dbUtils!, ['/tmp/a.txt'])).resolves.toEqual(
      searchRows
    )

    expect(getFileIndexReadDb).toHaveBeenCalledTimes(4)
    expect(getDb).not.toHaveBeenCalled()
    expect(await router.readExistingRowsByPaths(null, ['/tmp/a.txt'])).toEqual([])
    expect(await router.readRowsByIds(dbUtils, [])).toEqual([])
  })

  it('rejects stale readiness across port replacement and never writes Port A row IDs to Port B', async () => {
    const portADeferred = createDeferred<void>()
    const portA = createPort({
      waitUntilReady: vi.fn(() => portADeferred.promise),
      updateFileMetadata: vi.fn(async () => ({ requested: 1, updated: 1, missingFileIds: [] }))
    })
    const portB = createPort({
      waitUntilReady: vi.fn(async () => undefined),
      updateFileMetadata: vi.fn(async () => ({ requested: 1, updated: 1, missingFileIds: [] }))
    })

    const router = new FilePersistenceRouter({
      getDatabaseManager: () => null,
      logWarn: vi.fn(),
      logError: vi.fn()
    })
    router.setPort(portA)

    const rowStore = new FileProviderIndexRowStore({
      sourceId: 'file-provider',
      getDbUtils: () => null,
      isSearchSplitEnabled: () => true,
      ensurePortReady: (reason) => router.ensurePortReady(reason),
      getPort: () => router.requirePort(),
      acquireReadyPort: (reason) => router.acquireReadyPort(reason),
      logDebug: vi.fn()
    })

    const writePromise = rowStore.updateFileMetadataChunk([
      {
        id: 77,
        path: '/tmp/report.txt',
        name: 'report.txt',
        extension: '.txt',
        size: 128,
        ctime: new Date(1000),
        mtime: new Date(2000),
        isDir: false,
        type: 'file'
      }
    ])
    const readyPromise = router.ensurePortReady('concurrent-check')

    // Replace port A with port B while port A readiness is still pending.
    router.setPort(portB)
    portADeferred.resolve()

    await expect(readyPromise).resolves.toBe(false)
    await expect(writePromise).rejects.toThrow('FILE_PERSISTENCE_PORT_UNAVAILABLE')
    expect(portB.waitUntilReady).not.toHaveBeenCalled()
    expect(portB.updateFileMetadata).not.toHaveBeenCalled()
    expect(portA.updateFileMetadata).not.toHaveBeenCalled()

    // A fresh operation after replacement validates port B cleanly.
    const freshPort = await router.acquireReadyPort('fresh-after-replace')
    expect(freshPort).toBe(portB)
    expect(portB.waitUntilReady).toHaveBeenCalledTimes(1)
  })

  it('invalidates pending readiness on port detach and ignores late rejections from replaced ports', async () => {
    const portADeferred = createDeferred<void>()
    const portA = createPort({
      waitUntilReady: vi.fn(() => portADeferred.promise)
    })
    const portB = createPort({
      waitUntilReady: vi.fn(async () => undefined)
    })

    const router = new FilePersistenceRouter({
      getDatabaseManager: () => null,
      logWarn: vi.fn(),
      logError: vi.fn()
    })

    // Detach while pending: resolves false/null instead of authorizing writes.
    const detachDeferred = createDeferred<void>()
    const detachedPort = createPort({
      waitUntilReady: vi.fn(() => detachDeferred.promise)
    })
    router.setPort(detachedPort)
    const detachAcquire = router.acquireReadyPort('before-detach')
    router.setPort(null)
    detachDeferred.resolve()
    await expect(detachAcquire).resolves.toBeNull()

    // Late rejection from replaced port A must not clear port B's cached readiness promise.
    router.setPort(portA)
    const portAAcquire = router.acquireReadyPort('port-a-pending')
    router.setPort(portB)
    await expect(router.acquireReadyPort('port-b-first')).resolves.toBe(portB)
    expect(portB.waitUntilReady).toHaveBeenCalledTimes(1)

    portADeferred.reject(new Error('stale port A failure'))
    await expect(portAAcquire).resolves.toBeNull()

    // Port B's cached readiness remains intact (waitUntilReady is not re-invoked).
    await expect(router.acquireReadyPort('port-b-cached')).resolves.toBe(portB)
    expect(portB.waitUntilReady).toHaveBeenCalledTimes(1)
  })

  it('rejects queued update chunks when the port is replaced before acquireReadyPort during capacity wait', async () => {
    const capacityDeferred = createDeferred<void>()
    const portA = createPort({
      waitUntilReady: vi.fn(async () => undefined),
      updateFileMetadata: vi.fn(async () => ({ requested: 1, updated: 1, missingFileIds: [] }))
    })
    const portB = createPort({
      waitUntilReady: vi.fn(async () => undefined),
      updateFileMetadata: vi.fn(async () => ({ requested: 1, updated: 1, missingFileIds: [] }))
    })

    const router = new FilePersistenceRouter({
      getDatabaseManager: () => null,
      logWarn: vi.fn(),
      logError: vi.fn()
    })
    router.setPort(portA)
    const plannedGeneration = router.getPortGeneration()

    const rowStore = new FileProviderIndexRowStore({
      sourceId: 'file-provider',
      getDbUtils: () => null,
      isSearchSplitEnabled: () => true,
      ensurePortReady: (reason) => router.ensurePortReady(reason),
      getPort: () => router.requirePort(),
      acquireReadyPort: (reason, expectedGeneration) =>
        router.acquireReadyPort(reason, expectedGeneration),
      logDebug: vi.fn()
    })

    const updateExecutor = new IndexedWriteUpdateExecutorService<FileUpdateRecord, never>({
      waitBeforeChunk: () => capacityDeferred.promise,
      updateChunk: (records) => rowStore.updateFileMetadataChunk(records),
      refreshUpdated: async () => [],
      dispatchUpdated: async () => undefined,
      runQueue: async (chunks, handler) => {
        for (const chunk of chunks) {
          await handler(chunk)
        }
      },
      now: () => 0,
      formatDuration: () => '0ms',
      logDebug: vi.fn(),
      label: 'FileProvider::testPreAcquisitionReplacement'
    })

    const queuedRecord: FileUpdateRecord = {
      id: 77,
      path: '/tmp/queued-under-a.txt',
      name: 'queued-under-a.txt',
      extension: '.txt',
      size: 64,
      ctime: new Date(1000),
      mtime: new Date(2000),
      isDir: false,
      type: 'file',
      portGeneration: plannedGeneration
    }

    const executePromise = updateExecutor.execute([queuedRecord], 10, {
      dispatchSideEffects: false
    })

    // Replace port A with port B while the update executor is paused awaiting write capacity.
    router.setPort(portB)
    capacityDeferred.resolve()

    await expect(executePromise).rejects.toThrow('FILE_PERSISTENCE_PORT_UNAVAILABLE')
    expect(portB.waitUntilReady).not.toHaveBeenCalled()
    expect(portB.updateFileMetadata).not.toHaveBeenCalled()
    expect(portA.updateFileMetadata).not.toHaveBeenCalled()
  })
})
