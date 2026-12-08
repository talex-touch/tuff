import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  NativeArenaIndexStats,
  NativeFileArenaHandle
} from '@talex-touch/tuff-native/file-index'
import {
  NATIVE_ARENA_SNAPSHOT_FILE,
  NATIVE_FSEVENTS_CHECKPOINT_FILE,
  NativeIndexStore,
  buildWatchRootsKey
} from './native-index-store'

describe('native-index-store', () => {
  let tmpDir = ''

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-native-store-'))
  })

  afterEach(async () => {
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('wipes incompatible or corrupt snapshot files cleanly so startup falls back to bulk scan', async () => {
    const store = new NativeIndexStore({
      getStorageDir: () => tmpDir,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })

    const snapshotPath = path.join(tmpDir, NATIVE_ARENA_SNAPSHOT_FILE)
    const checkpointPath = path.join(tmpDir, NATIVE_FSEVENTS_CHECKPOINT_FILE)
    await fs.writeFile(snapshotPath, 'TUFFIDX2-stale-magic')
    await fs.writeFile(
      checkpointPath,
      JSON.stringify({
        version: 1,
        watchRootsKey: buildWatchRootsKey(['/watch']),
        volumeUuid: 'vol-1',
        lastEventId: '42',
        updatedAt: Date.now()
      })
    )

    const fakeArena = {
      loadSnapshot: vi.fn(() => {
        throw new Error('Invalid TUFFIDX3 snapshot header')
      })
    } as unknown as NativeFileArenaHandle

    const result = await store.restore(fakeArena, ['/watch'])
    expect(result.restored).toBe(false)
    expect(result.wipedReason).toBe('snapshot-incompatible-or-corrupt')
    await expect(fs.stat(snapshotPath)).rejects.toThrow()
    await expect(fs.stat(checkpointPath)).rejects.toThrow()
  })

  it('persists and restores valid snapshot + checkpoint atomically even with overlapping saves', async () => {
    const store = new NativeIndexStore({
      getStorageDir: () => tmpDir,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })

    const stats: NativeArenaIndexStats = {
      fileCount: 3,
      dirCount: 1,
      activeCount: 4,
      tombstoneCount: 0,
      arenaBytes: 256,
      lastScanMs: 2,
      backend: 'snapshot'
    }

    const arena = {
      saveSnapshot: vi.fn((targetPath: string) => {
        // Synchronous write mirroring N-API behavior.
        require('node:fs').writeFileSync(targetPath, 'TUFFIDX3-mock-data')
        return 18
      }),
      loadSnapshot: vi.fn(() => stats)
    } as unknown as NativeFileArenaHandle

    const checkpoint = {
      version: 1 as const,
      watchRootsKey: buildWatchRootsKey(['/watch']),
      volumeUuid: 'vol-1',
      lastEventId: '99',
      updatedAt: 1_700_000_000_000
    }

    const saves = await Promise.all([
      store.persist(arena, checkpoint),
      store.persist(arena, checkpoint),
      store.persist(arena, checkpoint)
    ])
    expect(saves).toEqual([true, true, true])

    const restored = await store.restore(arena, ['/watch'])
    expect(restored.restored).toBe(true)
    expect(restored.checkpoint?.lastEventId).toBe('99')
    expect(restored.stats?.fileCount).toBe(3)
  })

  it('prefers async snapshot save and load methods when provided by the native arena', async () => {
    const store = new NativeIndexStore({
      getStorageDir: () => tmpDir,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })

    const stats: NativeArenaIndexStats = {
      fileCount: 7,
      dirCount: 2,
      activeCount: 9,
      tombstoneCount: 0,
      arenaBytes: 512,
      lastScanMs: 1,
      backend: 'snapshot'
    }

    const saveSnapshot = vi.fn()
    const loadSnapshot = vi.fn()
    const saveSnapshotAsync = vi.fn(async (targetPath: string) => {
      await fs.writeFile(targetPath, 'TUFFIDX3-async-mock')
      return 19
    })
    const loadSnapshotAsync = vi.fn(async () => stats)

    const arena = {
      saveSnapshot,
      loadSnapshot,
      saveSnapshotAsync,
      loadSnapshotAsync
    } as unknown as NativeFileArenaHandle

    const checkpoint = {
      version: 1 as const,
      watchRootsKey: buildWatchRootsKey(['/watch']),
      volumeUuid: 'vol-async',
      lastEventId: '101',
      updatedAt: 1_700_000_000_000
    }

    expect(await store.persist(arena, checkpoint)).toBe(true)
    expect(saveSnapshotAsync).toHaveBeenCalledTimes(1)
    expect(saveSnapshot).not.toHaveBeenCalled()

    const restored = await store.restore(arena, ['/watch'])
    expect(restored.restored).toBe(true)
    expect(loadSnapshotAsync).toHaveBeenCalledTimes(1)
    expect(loadSnapshot).not.toHaveBeenCalled()
    expect(restored.stats?.fileCount).toBe(7)
  })

  it('persists and restores optional deferredMustScanRoots backward-compatibly and supports checkpoint-only updates', async () => {
    const store = new NativeIndexStore({
      getStorageDir: () => tmpDir,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })

    const stats: NativeArenaIndexStats = {
      fileCount: 2,
      dirCount: 1,
      activeCount: 3,
      tombstoneCount: 0,
      arenaBytes: 128,
      lastScanMs: 1,
      backend: 'snapshot'
    }

    const saveSnapshotAsync = vi.fn(async (targetPath: string) => {
      await fs.writeFile(targetPath, 'TUFFIDX3-deferred-test')
      return 22
    })
    const loadSnapshotAsync = vi.fn(async () => stats)
    const arena = {
      saveSnapshotAsync,
      loadSnapshotAsync
    } as unknown as NativeFileArenaHandle

    // 1. Persisting with deferredMustScanRoots preserves deduplicated roots across restore.
    expect(
      await store.persist(arena, {
        version: 1,
        watchRootsKey: buildWatchRootsKey(['/watch']),
        volumeUuid: 'vol-deferred',
        lastEventId: '250',
        updatedAt: 1_700_000_000_000,
        deferredMustScanRoots: ['/watch', '/watch', '']
      })
    ).toBe(true)

    const restoredDeferred = await store.restore(arena, ['/watch'])
    expect(restoredDeferred.restored).toBe(true)
    expect(restoredDeferred.checkpoint?.lastEventId).toBe('250')
    expect(restoredDeferred.checkpoint?.deferredMustScanRoots).toEqual(['/watch'])

    // 2. Checkpoint-only persistence updates checkpoint without rewriting the binary arena snapshot.
    expect(
      await store.persistCheckpoint({
        version: 1,
        watchRootsKey: buildWatchRootsKey(['/watch']),
        volumeUuid: 'vol-deferred',
        lastEventId: '255',
        updatedAt: 1_700_000_001_000
      })
    ).toBe(true)
    expect(saveSnapshotAsync).toHaveBeenCalledTimes(1)

    const restoredCleared = await store.restore(arena, ['/watch'])
    expect(restoredCleared.restored).toBe(true)
    expect(restoredCleared.checkpoint?.lastEventId).toBe('255')
    expect(restoredCleared.checkpoint?.deferredMustScanRoots).toBeUndefined()

    // 3. Rejects malformed non-array deferredMustScanRoots cleanly.
    const checkpointPath = path.join(tmpDir, NATIVE_FSEVENTS_CHECKPOINT_FILE)
    await fs.writeFile(
      checkpointPath,
      JSON.stringify({
        version: 1,
        watchRootsKey: buildWatchRootsKey(['/watch']),
        volumeUuid: 'vol-deferred',
        lastEventId: '256',
        updatedAt: 1_700_000_002_000,
        deferredMustScanRoots: '/watch'
      })
    )
    const malformed = await store.restore(arena, ['/watch'])
    expect(malformed.restored).toBe(false)
    expect(malformed.wipedReason).toBe('checkpoint-invalid-or-roots-changed')
  })

  it('appends incremental deltas to Delta WAL without rewriting full snapshot, compacts on threshold, and wipes WAL files', async () => {
    const store = new NativeIndexStore({
      getStorageDir: () => tmpDir,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })

    const saveSnapshotAsync = vi.fn(async (targetPath: string) => {
      await fs.writeFile(targetPath, 'TUFFIDX3-base')
      return 13
    })
    const appendDeltaWal = vi.fn(async (snapshotPath: string) => {
      await fs.writeFile(`${snapshotPath}.wal`, 'wal-frame-1')
      return {
        walBytes: 128,
        frameCount: 1,
        totalOps: 2,
        snapshotBytes: 13,
        needsCompaction: false
      }
    })
    const compactSnapshotIfNeeded = vi.fn(async () => ({
      compacted: true,
      snapshotBytes: 256,
      previousWalBytes: 128,
      previousWalFrames: 1
    }))

    const arena = {
      saveSnapshotAsync,
      appendDeltaWal,
      compactSnapshotIfNeeded
    } as unknown as NativeFileArenaHandle

    expect(store.supportsDeltaWal(arena)).toBe(true)

    const checkpoint = {
      version: 1 as const,
      watchRootsKey: buildWatchRootsKey(['/watch']),
      volumeUuid: 'vol-wal',
      lastEventId: '300',
      updatedAt: 1_700_000_000_000
    }
    expect(await store.persist(arena, checkpoint)).toBe(true)
    expect(saveSnapshotAsync).toHaveBeenCalledTimes(1)

    // Delta append writes WAL + checkpoint without rewriting full snapshot.
    const walResult = await store.appendDeltaWal(
      arena,
      [{ dir: '/watch', name: 'note.md', isDir: false, mtimeSec: 1_700_000_001 }],
      ['/watch/old.md'],
      [],
      { ...checkpoint, lastEventId: '301' }
    )
    expect(walResult.supported).toBe(true)
    expect(walResult.persisted).toBe(true)
    expect(walResult.walStats?.walBytes).toBe(128)
    expect(appendDeltaWal).toHaveBeenCalledTimes(1)
    expect(saveSnapshotAsync).toHaveBeenCalledTimes(1)
    expect(compactSnapshotIfNeeded).not.toHaveBeenCalled()

    // Compaction runs via compactSnapshotIfNeeded when Rust reports needsCompaction: true.
    appendDeltaWal.mockResolvedValueOnce({
      walBytes: 8 * 1024 * 1024,
      frameCount: 512,
      totalOps: 4000,
      snapshotBytes: 256,
      needsCompaction: true
    })
    const secondWalResult = await store.appendDeltaWal(
      arena,
      [{ dir: '/watch', name: 'note2.md', isDir: false, mtimeSec: 1_700_000_002 }],
      [],
      [],
      { ...checkpoint, lastEventId: '302' }
    )
    expect(secondWalResult.walStats?.needsCompaction).toBe(true)
    const compactResult = await store.compactSnapshotIfNeeded(arena, {
      ...checkpoint,
      lastEventId: '302'
    })
    expect(compactResult?.compacted).toBe(true)
    expect(compactSnapshotIfNeeded).toHaveBeenCalledTimes(1)
    expect(saveSnapshotAsync).toHaveBeenCalledTimes(1)

    // Full persist() clears any stale WAL and advances snapshotEpoch so superseded WAL appends are skipped.
    const paths = store.getPaths()!
    const epochBeforeFullPersist = store.getSnapshotEpoch()
    await fs.writeFile(paths.walPath, 'stale-wal-before-full-save')
    expect(await store.persist(arena, checkpoint)).toBe(true)
    await expect(fs.stat(paths.walPath)).rejects.toThrow()
    expect(store.getSnapshotEpoch()).toBe(epochBeforeFullPersist + 1)

    appendDeltaWal.mockClear()
    const staleResult = await store.appendDeltaWal(
      arena,
      [{ dir: '/watch', name: 'stale-before-rebuild.md', isDir: false, mtimeSec: 1_700_000_000 }],
      [],
      [],
      checkpoint,
      { expectedEpoch: epochBeforeFullPersist }
    )
    expect(staleResult).toEqual({ supported: true, persisted: false, skippedStaleEpoch: true })
    expect(appendDeltaWal).not.toHaveBeenCalled()

    // wipe() cleans up .wal alongside snapshot & checkpoint.
    await fs.writeFile(paths.walPath, 'wal-leftover')
    await store.wipe()
    await expect(fs.stat(paths.walPath)).rejects.toThrow()
    await expect(fs.stat(paths.snapshotPath)).rejects.toThrow()
  })
})
