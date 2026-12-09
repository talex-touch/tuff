import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeFsPath } from '@talex-touch/utils/common/file-scan-utils'
import type {
  NativeArenaIndexStats,
  NativeFileArenaHandle,
  NativeFsEventItem
} from '@talex-touch/tuff-native/file-index'
import { FileProviderNativeIndexService } from './file-provider-native-index-service'

const mockedState = vi.hoisted(() => ({
  indexRootsImpl: null as ((roots: string[]) => Promise<NativeArenaIndexStats>) | null,
  searchImpl: null as
    | (() => Promise<{
        items: Array<Record<string, unknown>>
        stalePaths?: string[]
        totalIndexed: number
        bitmapRejected: number
        evaluatedCandidates: number
        durationMs: number
      }>)
    | null,
  applyDeltaSpy: vi.fn(),
  applyDeltaAsyncSpy: vi.fn(),
  appendDeltaWalSpy: vi.fn(),
  volumeCheckpoint: {
    supported: true,
    volumeUuid: 'vol-full-scan-seq',
    currentEventId: '500'
  }
}))

function createMockStats(): NativeArenaIndexStats {
  return {
    fileCount: 1,
    dirCount: 1,
    activeCount: 2,
    tombstoneCount: 0,
    arenaBytes: 256,
    lastScanMs: 2,
    backend: 'mock'
  }
}

vi.mock('@talex-touch/tuff-native/file-index', () => ({
  getFileIndexSupport: () => ({
    supported: true,
    platform: process.platform,
    hasBulkScanner: true,
    hasNativeFsevents: true,
    hasNativeSpotlight: false,
    hasNativeFrontmostApp: false
  }),
  getFseventsVolumeCheckpoint: () => mockedState.volumeCheckpoint,
  createNativeFileArena: (): NativeFileArenaHandle =>
    ({
      indexRoots: async (roots: string[]) => {
        if (mockedState.indexRootsImpl) {
          return await mockedState.indexRootsImpl(roots)
        }
        return createMockStats()
      },
      replaceEntries: () => createMockStats(),
      applyDelta: (upserts: unknown[], removedPaths: string[], removedPrefixes: string[]) => {
        mockedState.applyDeltaSpy(upserts, removedPaths, removedPrefixes)
        return createMockStats()
      },
      applyDeltaAsync: async (
        upserts: unknown[],
        removedPaths: string[],
        removedPrefixes: string[]
      ) => {
        mockedState.applyDeltaAsyncSpy(upserts, removedPaths, removedPrefixes)
        return createMockStats()
      },
      reconcileSubtrees: async () => ({
        stats: createMockStats(),
        scannedCount: 1,
        mutatedCount: 0,
        newRecentFilePaths: [],
        settleCandidatePaths: []
      }),
      hasPath: () => false,
      search: async () => {
        if (mockedState.searchImpl) {
          return (await mockedState.searchImpl()) as never
        }
        return {
          items: [],
          totalIndexed: 0,
          bitmapRejected: 0,
          evaluatedCandidates: 0,
          durationMs: 0
        }
      },
      appendDeltaWal: async (
        snapshotPath: string,
        upserts: unknown[],
        removedPaths: string[],
        removedPrefixes: string[]
      ) => {
        mockedState.appendDeltaWalSpy(snapshotPath, upserts, removedPaths, removedPrefixes)
        return {
          walBytes: 64,
          frameCount: 1,
          totalOps: upserts.length + removedPaths.length + removedPrefixes.length,
          snapshotBytes: 16,
          needsCompaction: false
        }
      },
      saveSnapshot: (snapshotPath: string) => {
        void snapshotPath
        return 16
      },
      saveSnapshotAsync: async (snapshotPath: string) => {
        await fs.mkdir(path.dirname(snapshotPath), { recursive: true })
        await fs.writeFile(snapshotPath, 'mock-snapshot')
        return 16
      },
      loadSnapshot: () => createMockStats(),
      loadSnapshotAsync: async () => createMockStats(),
      getStats: () => createMockStats()
    }) as unknown as NativeFileArenaHandle,
  createNativeFsEventsWatcher: () => null,
  scanDirectoryBulk: async () => ({
    entries: [],
    fileCount: 0,
    dirCount: 0,
    skippedCount: 0,
    errorCount: 0,
    durationMs: 1,
    backend: 'mock'
  })
}))

describe('FileProviderNativeIndexService mid-full-scan root invalidation sequencing', () => {
  let tmpRoot = ''
  let watchDir = ''
  let storageDir = ''
  let activeService: FileProviderNativeIndexService | null = null

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-native-fullscan-seq-'))
    watchDir = normalizeFsPath(path.join(tmpRoot, 'watch'))
    storageDir = path.join(tmpRoot, 'storage')
    await fs.mkdir(watchDir, { recursive: true })
    await fs.writeFile(path.join(watchDir, 'seed.md'), '# seed\n')
    mockedState.indexRootsImpl = null
    mockedState.searchImpl = null
    mockedState.applyDeltaSpy.mockClear()
    mockedState.applyDeltaAsyncSpy.mockClear()
    mockedState.appendDeltaWalSpy.mockClear()
  })

  afterEach(async () => {
    if (activeService) {
      await activeService.stop()
      activeService = null
    }
    mockedState.indexRootsImpl = null
    mockedState.searchImpl = null
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  function createService(onWatcherEvents?: (cb: (events: NativeFsEventItem[]) => void) => void) {
    return new FileProviderNativeIndexService({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => [watchDir],
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => false,
      isPathAdmitted: (p) => normalizeFsPath(p).startsWith(watchDir),
      normalizePath: (p) => normalizeFsPath(p),
      buildItem: vi.fn() as never,
      extractFilters: (rawText) => ({
        text: rawText,
        extensionFilters: [],
        typeFilters: new Set()
      }),
      resolveExtensionsForTypeFilters: () => [],
      rootMustScanCooldownMs: 10 * 60 * 1000,
      createWatcher: () => ({
        start: (_opts, cb) => {
          onWatcherEvents?.(cb)
          return {
            replayingSinceWhen: true,
            checkpoint: {
              supported: true,
              volumeUuid: 'vol-full-scan-seq',
              currentEventId: '500'
            }
          }
        },
        stop: vi.fn(),
        isRunning: () => true
      }),
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
  }

  it('preserves a newer watch-root must-scan arriving during performFullScan() while clearing older pre-scan deferrals', async () => {
    let deliverEvents: ((events: NativeFsEventItem[]) => void) | null = null
    const service = createService((cb) => {
      deliverEvents = cb
    })
    activeService = service

    // 1. Initial startup full scan completes cleanly.
    await expect(service.start()).resolves.toBe(true)
    expect(deliverEvents).toBeTypeOf('function')

    const fsEvents = (
      service as unknown as {
        fsEvents: {
          flushPendingEvents: () => Promise<void>
          getDeferredRootCount: () => number
          getPendingCount: () => number
        }
      }
    ).fsEvents

    // 2. Defer a watch-root must-scan BEFORE triggering a full scan (rebuild).
    deliverEvents!([
      {
        eventId: '510',
        path: watchDir,
        kind: 'dir',
        action: 'must-scan',
        flags: 0,
        isHistoryDone: false
      }
    ])
    await fsEvents.flushPendingEvents()
    expect(fsEvents.getDeferredRootCount()).toBe(1)

    // 3. Run rebuild() with NO mid-scan invalidations -> older pre-scan deferral IS cleared cleanly.
    await expect(service.rebuild()).resolves.toBe(true)
    expect(fsEvents.getDeferredRootCount()).toBe(0)
    const cleanCheckpoint = JSON.parse(
      await fs.readFile(path.join(storageDir, 'file-index.checkpoint.json'), 'utf8')
    ) as { deferredMustScanRoots?: string[] }
    expect(cleanCheckpoint.deferredMustScanRoots).toBeUndefined()

    // 4. Pause a second full scan inside arena.indexRoots() and deliver a NEWER root must-scan
    //    (flushed into cooldown deferral) while indexRoots() is still in flight.
    let markIndexEntered!: () => void
    const indexEntered = new Promise<void>((resolve) => {
      markIndexEntered = resolve
    })
    let indexReleased = false
    const indexGate: { resolve: ((stats: NativeArenaIndexStats) => void) | null } = {
      resolve: null
    }
    mockedState.indexRootsImpl = () => {
      markIndexEntered()
      if (indexReleased) {
        return Promise.resolve(createMockStats())
      }
      return new Promise<NativeArenaIndexStats>((resolve) => {
        indexGate.resolve = resolve
      })
    }

    const rebuildPromise = service.rebuild()
    try {
      await indexEntered
      expect(indexGate.resolve).toBeTypeOf('function')

      deliverEvents!([
        {
          eventId: '520',
          path: watchDir,
          kind: 'dir',
          action: 'must-scan',
          flags: 0,
          isHistoryDone: false
        }
      ])
      await fsEvents.flushPendingEvents()
      expect(fsEvents.getDeferredRootCount()).toBe(1)

      // Complete the older full scan -> newer mid-scan root invalidation MUST stay preserved in
      // memory and in the persisted checkpoint!
      indexReleased = true
      indexGate.resolve!(createMockStats())
      indexGate.resolve = null
      await expect(rebuildPromise).resolves.toBe(true)
    } finally {
      indexReleased = true
      indexGate.resolve?.(createMockStats())
      await rebuildPromise.catch(() => undefined)
    }

    const preservedCheckpoint = JSON.parse(
      await fs.readFile(path.join(storageDir, 'file-index.checkpoint.json'), 'utf8')
    ) as { deferredMustScanRoots?: string[] }
    expect(preservedCheckpoint.deferredMustScanRoots).toEqual([watchDir])
    expect(fsEvents.getPendingCount()).toBe(1)

    // 5. Also verify an UNFLUSHED watch-root must-scan arriving during performFullScan() is not wiped.
    mockedState.indexRootsImpl = null
    await fsEvents.flushPendingEvents()
    // Re-trigger via performFullScan directly (as scheduleCatchupScan does, without calling fsEvents.start).
    let markCatchupEntered!: () => void
    const catchupEntered = new Promise<void>((resolve) => {
      markCatchupEntered = resolve
    })
    let catchupReleased = false
    const catchupGate: { resolve: ((stats: NativeArenaIndexStats) => void) | null } = {
      resolve: null
    }
    mockedState.indexRootsImpl = () => {
      markCatchupEntered()
      if (catchupReleased) {
        return Promise.resolve(createMockStats())
      }
      return new Promise<NativeArenaIndexStats>((resolve) => {
        catchupGate.resolve = resolve
      })
    }
    const performFullScan = (
      service as unknown as { performFullScan: (roots: string[]) => Promise<void> }
    ).performFullScan.bind(service)
    const catchupPromise = performFullScan([watchDir])
    try {
      await catchupEntered
      expect(catchupGate.resolve).toBeTypeOf('function')

      deliverEvents!([
        {
          eventId: '530',
          path: watchDir,
          kind: 'dir',
          action: 'must-scan',
          flags: 0,
          isHistoryDone: false
        }
      ])
      expect(fsEvents.getPendingCount()).toBe(1)

      catchupReleased = true
      catchupGate.resolve!(createMockStats())
      catchupGate.resolve = null
      await catchupPromise
    } finally {
      catchupReleased = true
      catchupGate.resolve?.(createMockStats())
      await catchupPromise.catch(() => undefined)
    }

    const persistedAfterUnflushed = JSON.parse(
      await fs.readFile(path.join(storageDir, 'file-index.checkpoint.json'), 'utf8')
    ) as { deferredMustScanRoots?: string[] }
    expect(persistedAfterUnflushed.deferredMustScanRoots).toEqual([watchDir])
    expect(fsEvents.getPendingCount()).toBe(1)
  })

  it('evicts stale search paths via async applyDeltaAsync + Delta WAL without blocking main thread on sync applyDelta', async () => {
    const service = createService()
    activeService = service
    await expect(service.start()).resolves.toBe(true)

    const stalePath = path.join(watchDir, 'deleted-on-disk.md')
    mockedState.searchImpl = async () => ({
      items: [],
      stalePaths: [stalePath],
      totalIndexed: 1,
      bitmapRejected: 0,
      evaluatedCandidates: 1,
      durationMs: 0.2
    })

    await service.search({ text: 'deleted' }, new AbortController().signal)
    await (service as unknown as { store: { flush: () => Promise<void> } }).store.flush()

    expect(mockedState.applyDeltaSpy).not.toHaveBeenCalled()
    expect(mockedState.applyDeltaAsyncSpy).toHaveBeenCalledWith([], [stalePath], [])
    expect(mockedState.appendDeltaWalSpy).toHaveBeenCalledWith(
      path.join(storageDir, 'file-index.arena.bin'),
      [],
      [stalePath],
      []
    )
  })
})
