import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeFsPath } from '@talex-touch/utils/common/file-scan-utils'
import { IndexedSourceScanReasons } from '@talex-touch/utils/search'
import type {
  NativeArenaIndexStats,
  NativeFileArenaHandle
} from '@talex-touch/tuff-native/file-index'

const mockNativeState = vi.hoisted(() => ({
  supported: true,
  hasNativeFsevents: true,
  indexRootsShouldFail: false,
  reconcileShouldFail: false,
  indexRootsCalls: 0,
  reconcileCalls: 0,
  fileCount: 4210,
  indexedPaths: new Set<string>()
}))

function createMockStats(): NativeArenaIndexStats {
  return {
    fileCount: mockNativeState.fileCount,
    dirCount: 312,
    activeCount: mockNativeState.fileCount + 312,
    tombstoneCount: 0,
    arenaBytes: 4096,
    lastScanMs: 12,
    backend: 'mock'
  }
}

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) => `/tmp/tuff-native-bridge-test-${name}`)
  }
}))

vi.mock('@talex-touch/tuff-native/file-index', () => ({
  getFileIndexSupport: () => ({
    supported: mockNativeState.supported,
    platform: process.platform,
    hasBulkScanner: mockNativeState.supported,
    hasNativeFsevents: mockNativeState.supported && mockNativeState.hasNativeFsevents,
    hasNativeSpotlight: false,
    hasNativeFrontmostApp: false
  }),
  getFseventsVolumeCheckpoint: () => ({
    supported: true,
    volumeUuid: 'vol-bridge-test',
    currentEventId: '100'
  }),
  createNativeFileArena: (): NativeFileArenaHandle => ({
    indexRoots: async () => {
      mockNativeState.indexRootsCalls += 1
      if (mockNativeState.indexRootsShouldFail) {
        throw new Error('simulated native indexRoots failure')
      }
      return createMockStats()
    },
    replaceEntries: () => createMockStats(),
    applyDelta: () => createMockStats(),
    applyDeltaAsync: async () => createMockStats(),
    reconcileSubtrees: async () => {
      mockNativeState.reconcileCalls += 1
      if (mockNativeState.reconcileShouldFail) {
        throw new Error('simulated native reconcile failure')
      }
      return {
        stats: createMockStats(),
        scannedCount: 120,
        mutatedCount: 7,
        newRecentFilePaths: [],
        settleCandidatePaths: [],
        walAppended: true,
        persisted: true
      }
    },
    hasPath: (fullPath: string) => mockNativeState.indexedPaths.has(fullPath),
    search: async () => ({
      items: [],
      totalIndexed: mockNativeState.fileCount,
      bitmapRejected: 0,
      evaluatedCandidates: 0,
      durationMs: 0.2
    }),
    saveSnapshot: () => 16,
    saveSnapshotAsync: async (snapshotPath: string) => {
      await fs.mkdir(path.dirname(snapshotPath), { recursive: true })
      await fs.writeFile(snapshotPath, 'mock-snapshot')
      return 16
    },
    loadSnapshot: () => createMockStats(),
    loadSnapshotAsync: async () => createMockStats(),
    getStats: () => createMockStats()
  }),
  createNativeFsEventsWatcher: () => ({
    start: () => ({
      replayingSinceWhen: true,
      checkpoint: { supported: true, volumeUuid: 'vol-bridge-test', currentEventId: '100' }
    }),
    stop: vi.fn(),
    isRunning: () => true
  }),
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

import { getNativeFileArenaCoverage } from '../../native-file-arena-coverage'
import { FileProviderBootPassService } from '../file-provider-boot-pass-service'
import { FileProviderNativeBridge } from './file-provider-native-bridge'

describe('FileProviderNativeBridge dual-index deduplication & lifecycle', () => {
  let tmpRoot = ''
  let watchDir = ''
  let storageDir = ''
  let activeBridge: FileProviderNativeBridge | null = null

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-native-bridge-'))
    watchDir = normalizeFsPath(path.join(tmpRoot, 'watch'))
    storageDir = path.join(tmpRoot, 'storage')
    await fs.mkdir(watchDir, { recursive: true })
    mockNativeState.supported = true
    mockNativeState.hasNativeFsevents = true
    mockNativeState.indexRootsShouldFail = false
    mockNativeState.reconcileShouldFail = false
    mockNativeState.indexRootsCalls = 0
    mockNativeState.reconcileCalls = 0
    mockNativeState.fileCount = 4210
    mockNativeState.indexedPaths.clear()
  })

  afterEach(async () => {
    if (activeBridge) {
      await activeBridge.stop()
      activeBridge = null
    }
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it('owns non-content mode before async warmup, skips SQLite startup/stats/scan/reconcile, and activates SQLite on toggle', async () => {
    let contentIndexingEnabled = false
    const commitHub = { markCommitted: vi.fn() }
    const bridge = new FileProviderNativeBridge({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => [watchDir],
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => contentIndexingEnabled,
      isShuttingDown: () => false,
      isPathAdmitted: (p) => normalizeFsPath(p).startsWith(watchDir),
      normalizePath: (p) => normalizeFsPath(p),
      extractFilters: () => ({ text: '', typeFilters: new Set(), extensionFilters: [] }),
      commitHub,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
    activeBridge = bridge

    // Before async startup completes, ownsNonContentIndex() is ALREADY true (kills startup race),
    // while isActive() stays false until the arena is ready.
    expect(bridge.isSupported()).toBe(true)
    expect(bridge.ownsNonContentIndex()).toBe(true)
    expect(bridge.isActive()).toBe(false)

    const markStartupReady = vi.fn()
    const runSqliteStartup = vi.fn(async () => undefined)
    await bridge.runStartup({
      needsLegacyContentCleanup: () => false,
      runLegacyContentCleanup: vi.fn(async () => undefined),
      markStartupReady,
      runSqliteStartup
    })

    expect(bridge.isActive()).toBe(true)
    expect(markStartupReady).toHaveBeenCalledTimes(1)
    expect(runSqliteStartup).not.toHaveBeenCalled()
    expect(getNativeFileArenaCoverage()?.isActive()).toBe(true)
    expect(getNativeFileArenaCoverage()?.getActiveRoots()).toEqual([watchDir])

    // getIndexStats() returns native arena stats directly with ZERO SQLite COUNT(*) calls.
    const computeBase = vi.fn(async () => ({
      totalFiles: 999,
      failedFiles: 1,
      skippedFiles: 2,
      completedFiles: 996,
      embeddingCompletedFiles: 0,
      embeddingRows: 0
    }))
    const stats = await bridge.computeEnrichedIndexStats(computeBase)
    expect(computeBase).not.toHaveBeenCalled()
    expect(stats).toEqual({
      totalFiles: 4210,
      failedFiles: 0,
      skippedFiles: 0,
      completedFiles: 4210,
      embeddingCompletedFiles: 0,
      embeddingRows: 0
    })

    // tryHandleScan & tryHandleReconcile short-circuit SQLite in non-content mode.
    const scanResult = await bridge.tryHandleScan(
      { sourceId: 'file-provider', reason: IndexedSourceScanReasons.ManualRebuild },
      false
    )
    expect(scanResult?.batches).toHaveLength(1)
    expect(mockNativeState.indexRootsCalls).toBe(2)

    const reconcileResult = await bridge.tryHandleReconcile({
      sourceId: 'file-provider',
      reason: 'periodic'
    })
    expect(mockNativeState.reconcileCalls).toBe(1)
    expect(reconcileResult).toMatchObject({
      sourceId: 'file-provider',
      added: 7,
      skipped: 113,
      errors: 0
    })

    // Toggle contentIndexingEnabled false -> true smoothly activates SQLite pipeline.
    const onContentIndexingEnabled = vi.fn(async () => undefined)
    const onContentIndexingDisabled = vi.fn(async () => undefined)
    await bridge.updateContentIndexing(
      true,
      async (enabled) => {
        contentIndexingEnabled = enabled
        return { contentIndexingEnabled: enabled }
      },
      { onContentIndexingEnabled, onContentIndexingDisabled }
    )
    expect(bridge.ownsNonContentIndex()).toBe(false)
    // NativeFileArena stays always-on for filename/pinyin/fuzzy search even when content indexing is enabled.
    expect(bridge.isActive()).toBe(true)
    expect(onContentIndexingEnabled).toHaveBeenCalledTimes(1)
    expect(onContentIndexingDisabled).not.toHaveBeenCalled()

    // With content indexing enabled, computeEnrichedIndexStats delegates to SQLite base.
    await bridge.computeEnrichedIndexStats(computeBase)
    expect(computeBase).toHaveBeenCalledTimes(1)
  })

  it('falls back cleanly to SQLite startup when native arena startup fails at runtime', async () => {
    mockNativeState.indexRootsShouldFail = true
    const bridge = new FileProviderNativeBridge({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => [watchDir],
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => false,
      isShuttingDown: () => false,
      isPathAdmitted: (p) => normalizeFsPath(p).startsWith(watchDir),
      normalizePath: (p) => normalizeFsPath(p),
      extractFilters: () => ({ text: '', typeFilters: new Set(), extensionFilters: [] }),
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
    activeBridge = bridge

    const markStartupReady = vi.fn()
    const runSqliteStartup = vi.fn(async () => undefined)
    await bridge.runStartup({
      needsLegacyContentCleanup: () => false,
      runLegacyContentCleanup: vi.fn(async () => undefined),
      markStartupReady,
      runSqliteStartup
    })

    expect(bridge.isActive()).toBe(false)
    expect(bridge.ownsNonContentIndex()).toBe(false)
    expect(runSqliteStartup).toHaveBeenCalledTimes(1)
    expect(markStartupReady).not.toHaveBeenCalled()
  })

  it('skips boot-pass SQLite bootstrap & hot-catchup in native non-content mode without latching once-per-boot guards', async () => {
    let nativeNonContent = true
    const countIndexedRows = vi.fn(async () => 0)
    const scanSource = vi.fn(async () => undefined)

    const bootPass = new FileProviderBootPassService({
      sourceId: 'file-provider',
      getDbUtils: () => ({ getFileIndexReadDb: () => ({ select: vi.fn() }) }) as never,
      isShuttingDown: () => false,
      isSearchSplitEnabled: () => true,
      isNativeNonContentMode: () => nativeNonContent,
      isRuntimeReady: () => true,
      getRuntimeMutationDelegate: () =>
        ({
          scanSource,
          applyBatch: vi.fn(),
          cleanupSource: vi.fn(),
          countSource: vi.fn(async () => 0),
          drainSource: vi.fn(),
          withMutationLease: vi.fn()
        }) as never,
      getMaintenance: () => ({}) as never,
      getWatchPaths: () => [watchDir],
      countIndexedRows,
      mapRecord: vi.fn() as never,
      emitRecordBatch: vi.fn(async () => undefined),
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })

    // In native non-content mode, neither bootstrap reindex nor hot-catchup touches SQLite.
    await bootPass.maybeRunBootstrapReindex()
    await bootPass.maybeRunHotCatchup()
    expect(countIndexedRows).not.toHaveBeenCalled()
    expect(scanSource).not.toHaveBeenCalled()

    // Once contentIndexingEnabled flips to true, bootstrap reindex runs cleanly (was not latched!).
    nativeNonContent = false
    await bootPass.maybeRunBootstrapReindex()
    expect(countIndexedRows).toHaveBeenCalled()
  })

  it('does not claim non-content ownership on platforms without native FSEvents and propagates reconcile errors', async () => {
    mockNativeState.hasNativeFsevents = false
    const bridgeNoFsEvents = new FileProviderNativeBridge({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => [watchDir],
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => false,
      isShuttingDown: () => false,
      isPathAdmitted: (p) => normalizeFsPath(p).startsWith(watchDir),
      normalizePath: (p) => normalizeFsPath(p),
      extractFilters: () => ({ text: '', typeFilters: new Set(), extensionFilters: [] }),
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
    expect(bridgeNoFsEvents.isSupported()).toBe(true)
    expect(bridgeNoFsEvents.ownsNonContentIndex()).toBe(false)

    mockNativeState.hasNativeFsevents = true
    mockNativeState.reconcileShouldFail = true
    const bridgeWithError = new FileProviderNativeBridge({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => [watchDir],
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => false,
      isShuttingDown: () => false,
      isPathAdmitted: (p) => normalizeFsPath(p).startsWith(watchDir),
      normalizePath: (p) => normalizeFsPath(p),
      extractFilters: () => ({ text: '', typeFilters: new Set(), extensionFilters: [] }),
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
    activeBridge = bridgeWithError
    await bridgeWithError.startIfSupported()
    await expect(
      bridgeWithError.tryHandleReconcile({ sourceId: 'file-provider', reason: 'manual' })
    ).rejects.toThrow('simulated native reconcile failure')
  })

  it('resolves preview resources under macOS case-folding normalizePath for real-cased and legacy lowercased paths while still rejecting symlinks', async () => {
    const picturesDir = path.join(watchDir, 'Pictures', 'PixPinAutoSave')
    await fs.mkdir(picturesDir, { recursive: true })
    const rawImage = path.join(picturesDir, 'PixPin_2026.png')
    await fs.writeFile(rawImage, 'png-bytes')
    const canonicalImage = normalizeFsPath(await fs.realpath(rawImage))
    const symlinkImage = path.join(picturesDir, 'Link_2026.png')
    await fs.symlink(canonicalImage, symlinkImage)

    // Byte-exact Rust arena stores the real on-disk casing.
    mockNativeState.indexedPaths.add(canonicalImage)

    const caseFoldingNormalize = (rawPath: string) => normalizeFsPath(rawPath).toLowerCase()
    const bridge = new FileProviderNativeBridge({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => [watchDir],
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => false,
      isShuttingDown: () => false,
      isPathAdmitted: (p) => caseFoldingNormalize(p).startsWith(caseFoldingNormalize(watchDir)),
      normalizePath: caseFoldingNormalize,
      extractFilters: () => ({ text: '', typeFilters: new Set(), extensionFilters: [] }),
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
    activeBridge = bridge
    await bridge.startIfSupported()

    // Real-cased path succeeds even though normalizePath lowercases keys.
    await expect(bridge.resolvePreviewResourcePath(canonicalImage)).resolves.toBe(canonicalImage)

    // On case-insensitive filesystems (macOS/Windows), a legacy lowercased path heals to the
    // canonical on-disk path instead of failing `realPath !== candidate`.
    if (process.platform === 'darwin' || process.platform === 'win32') {
      await expect(bridge.resolvePreviewResourcePath(canonicalImage.toLowerCase())).resolves.toBe(
        canonicalImage
      )
    }

    // Symlinks remain strictly rejected.
    await expect(bridge.resolvePreviewResourcePath(symlinkImage)).resolves.toBeNull()
  })
})
