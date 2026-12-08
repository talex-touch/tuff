import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type {
  NativeArenaIndexStats,
  NativeBulkScanResult,
  NativeFileArenaHandle,
  NativeFsEventItem,
  NativeScanFilterOptions
} from '@talex-touch/tuff-native/file-index'
import {
  NATIVE_FSEVENTS_RECONCILE_MAX_WORKERS,
  NATIVE_ROOT_MUST_SCAN_COOLDOWN_MS,
  NativeIndexFsEventsController,
  collapseSubtreePaths,
  collapseSubtreesToDepthOneChildren
} from './native-index-fsevents'
import { NativeScanPolicy, buildNativeScanFilterOptions } from './native-scan-policy'

function createEvent(
  eventPath: string,
  overrides: Partial<NativeFsEventItem> = {}
): NativeFsEventItem {
  return {
    eventId: '100',
    path: eventPath,
    kind: 'file',
    action: 'modified',
    flags: 0,
    isHistoryDone: false,
    ...overrides
  }
}

function createStats(): NativeArenaIndexStats {
  return {
    fileCount: 0,
    dirCount: 0,
    activeCount: 0,
    tombstoneCount: 0,
    arenaBytes: 0,
    lastScanMs: 0,
    backend: 'delta'
  }
}

describe('native-index-fsevents', () => {
  it('collapses nested must-scan subtrees accurately', () => {
    expect(
      collapseSubtreePaths([
        '/watch/src/nested/deep',
        '/watch/src',
        '/watch/src/nested',
        '/watch/docs',
        '/watch/docs-extra/sub'
      ])
    ).toEqual(['/watch/src', '/watch/docs', '/watch/docs-extra/sub'])
  })

  it('batches lstat concurrently instead of awaiting sequentially', async () => {
    const applyDelta = vi.fn<NativeFileArenaHandle['applyDelta']>(() => createStats())
    let activeLstats = 0
    let maxConcurrentLstats = 0

    const controller = new NativeIndexFsEventsController({
      getArena: () => ({ applyDelta }) as unknown as NativeFileArenaHandle,
      getActiveRoots: () => ['/watch'],
      getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
      getCheckpoint: () => null,
      setCheckpoint: vi.fn(),
      isPathAdmitted: (p) => p.startsWith('/watch'),
      normalizePath: (p) => p,
      scanPolicy: new NativeScanPolicy({
        readdir: async () => [],
        readFile: async () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
      }),
      onDeltaApplied: vi.fn(),
      onReplayUnavailable: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn(),
      lstatConcurrency: 8,
      lstat: async () => {
        activeLstats += 1
        maxConcurrentLstats = Math.max(maxConcurrentLstats, activeLstats)
        await new Promise((resolve) => setTimeout(resolve, 15))
        activeLstats -= 1
        return {
          isSymbolicLink: () => false,
          isDirectory: () => false,
          mtimeMs: 1_700_000_000_000
        }
      }
    })

    const events = Array.from({ length: 16 }, (_, idx) =>
      createEvent(`/watch/docs/file-${idx}.md`, { action: 'created' })
    )
    controller.handleFsEvents(events)
    await controller.flushPendingEvents()

    expect(maxConcurrentLstats).toBeGreaterThan(1)
    expect(maxConcurrentLstats).toBeLessThanOrEqual(8)
    expect(applyDelta).toHaveBeenCalledTimes(1)
    expect(applyDelta.mock.calls[0]?.[0]).toHaveLength(16)
  })

  it('dedupes nested must-scan subtrees, preserves must-scan on coalescing, and skips covered item lstats', async () => {
    const applyDelta = vi.fn<NativeFileArenaHandle['applyDelta']>(() => createStats())
    const lstat = vi.fn(async (_filePath: string) => ({
      isSymbolicLink: () => false,
      isDirectory: () => true,
      mtimeMs: 1_700_000_000_000
    }))
    const scanBulk = vi.fn(
      async (roots: string[]): Promise<NativeBulkScanResult> => ({
        entries: roots.map((dir) => ({
          dir,
          name: 'scanned.md',
          isDir: false,
          mtimeSec: 123
        })),
        fileCount: 1,
        dirCount: 0,
        skippedCount: 0,
        errorCount: 0,
        durationMs: 1,
        backend: 'test'
      })
    )

    const controller = new NativeIndexFsEventsController({
      getArena: () => ({ applyDelta }) as unknown as NativeFileArenaHandle,
      getActiveRoots: () => ['/watch'],
      getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
      getCheckpoint: () => null,
      setCheckpoint: vi.fn(),
      isPathAdmitted: (p) => p.startsWith('/watch'),
      normalizePath: (p) => p,
      scanPolicy: new NativeScanPolicy({
        readdir: async () => [],
        readFile: async () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
      }),
      onDeltaApplied: vi.fn(),
      onReplayUnavailable: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn(),
      scanBulk,
      lstat
    })

    controller.handleFsEvents([
      createEvent('/watch/src', { kind: 'dir', action: 'must-scan' }),
      // A later 'modified' on the same dir must NOT overwrite 'must-scan'
      createEvent('/watch/src', { kind: 'dir', action: 'modified' }),
      createEvent('/watch/src/nested', { kind: 'dir', action: 'must-scan' }),
      createEvent('/watch/src/nested/child.ts', { kind: 'file', action: 'created' }),
      createEvent('/watch/other.md', { kind: 'file', action: 'created' })
    ])
    await controller.flushPendingEvents()

    expect(scanBulk).toHaveBeenCalledTimes(1)
    expect(scanBulk.mock.calls[0]?.[0]).toEqual(['/watch/src'])
    // Only '/watch/other.md' and the non-root must-scan dir '/watch/src' itself are lstat'ed;
    // '/watch/src/nested/child.ts' is covered by '/watch/src' must-scan and skipped.
    const lstatPaths = lstat.mock.calls.map((call) => call[0])
    expect(lstatPaths).not.toContain('/watch/src/nested/child.ts')
    expect(lstatPaths).toContain('/watch/other.md')
  })

  it('bounds event storms into collapsed must-scan subtrees instead of unbounded map growth', async () => {
    const applyDelta = vi.fn<NativeFileArenaHandle['applyDelta']>(() => createStats())
    const scanBulk = vi.fn(
      async (_roots: string[]): Promise<NativeBulkScanResult> => ({
        entries: [],
        fileCount: 0,
        dirCount: 0,
        skippedCount: 0,
        errorCount: 0,
        durationMs: 1,
        backend: 'test'
      })
    )
    const lstat = vi.fn(async (_filePath: string) => ({
      isSymbolicLink: () => false,
      isDirectory: () => true,
      mtimeMs: 1_700_000_000_000
    }))

    const controller = new NativeIndexFsEventsController({
      getArena: () => ({ applyDelta }) as unknown as NativeFileArenaHandle,
      getActiveRoots: () => ['/watch'],
      getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
      getCheckpoint: () => null,
      setCheckpoint: vi.fn(),
      isPathAdmitted: (p) => p.startsWith('/watch'),
      normalizePath: (p) => p,
      scanPolicy: new NativeScanPolicy({
        readdir: async () => [],
        readFile: async () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
      }),
      onDeltaApplied: vi.fn(),
      onReplayUnavailable: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn(),
      maxPendingEvents: 16,
      scanBulk,
      lstat
    })

    const stormEvents = Array.from({ length: 120 }, (_, i) =>
      createEvent(path.join('/watch', `dir-${i % 40}`, `file-${i}.txt`), { action: 'created' })
    )
    controller.handleFsEvents(stormEvents)

    expect(controller.getPendingCount()).toBeLessThanOrEqual(16)
    await controller.flushPendingEvents()

    expect(scanBulk).toHaveBeenCalledTimes(1)
    // Collapsed into watch root '/watch' when distinct subtrees exceed 32.
    expect(scanBulk.mock.calls[0]?.[0]).toEqual(['/watch'])
  })

  describe('NativeFsDeltaSummary recommendation classification', () => {
    const FIXED_NOW = 1_765_000_000_000
    const DAY_MS = 24 * 60 * 60 * 1000

    function createHarness(options: {
      indexedPaths?: Set<string>
      lstat: NonNullable<ConstructorParameters<typeof NativeIndexFsEventsController>[0]['lstat']>
      scanBulk?: ConstructorParameters<typeof NativeIndexFsEventsController>[0]['scanBulk']
      maxPendingEvents?: number
    }) {
      const indexedPaths = options.indexedPaths ?? new Set<string>()
      const applyDelta = vi.fn<NativeFileArenaHandle['applyDelta']>((upserts) => {
        for (const entry of upserts) {
          indexedPaths.add(path.join(entry.dir, entry.name))
        }
        return createStats()
      })
      const onDeltaApplied = vi.fn()
      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta,
            hasPath: (p: string) => indexedPaths.has(p)
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getCheckpoint: () => null,
        setCheckpoint: vi.fn(),
        isPathAdmitted: (p) => p.startsWith('/watch'),
        normalizePath: (p) => p,
        scanPolicy: new NativeScanPolicy({
          readdir: async () => [],
          readFile: async () => {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
        }),
        onDeltaApplied,
        onReplayUnavailable: vi.fn(),
        logDebug: vi.fn(),
        logWarn: vi.fn(),
        now: () => FIXED_NOW,
        lstat: options.lstat,
        scanBulk: options.scanBulk,
        maxPendingEvents: options.maxPendingEvents
      })
      return { controller, onDeltaApplied, indexedPaths }
    }

    it('marks a freshly created recommendable PNG as hasFreshRecommendableFile', async () => {
      const { controller, onDeltaApplied } = createHarness({
        lstat: async () => ({
          isSymbolicLink: () => false,
          isDirectory: () => false,
          size: 40_960,
          birthtimeMs: FIXED_NOW - 2_000,
          ctimeMs: FIXED_NOW - 2_000,
          mtimeMs: FIXED_NOW - 2_000
        })
      })

      controller.handleFsEvents([
        createEvent('/watch/Desktop/Screenshot.png', { action: 'created' })
      ])
      await controller.flushPendingEvents()

      expect(onDeltaApplied).toHaveBeenCalledWith(
        expect.objectContaining({
          upserts: 1,
          hasFreshRecommendableFile: true,
          hasSubtreeRecommendableFile: false,
          stormCollapsed: false
        })
      )
    })

    it('handles two-step 0-byte screenshot creation followed by non-empty data flush', async () => {
      let currentSize = 0
      const { controller, onDeltaApplied } = createHarness({
        lstat: async () => ({
          isSymbolicLink: () => false,
          isDirectory: () => false,
          size: currentSize,
          birthtimeMs: FIXED_NOW - 2_000,
          ctimeMs: FIXED_NOW - 2_000,
          mtimeMs: FIXED_NOW - 1_000
        })
      })

      // Step 1: macOS creates 0-byte placeholder.
      controller.handleFsEvents([createEvent('/watch/Desktop/Capture.png', { action: 'created' })])
      await controller.flushPendingEvents()
      expect(onDeltaApplied).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          upserts: 1,
          hasFreshRecommendableFile: false
        })
      )

      // Step 2: payload flushes 2s after creation while path is already in arena.
      currentSize = 40_960
      controller.handleFsEvents([createEvent('/watch/Desktop/Capture.png', { action: 'modified' })])
      await controller.flushPendingEvents()
      expect(onDeltaApplied).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          upserts: 1,
          hasFreshRecommendableFile: true
        })
      )
    })

    it('does not mark old edits or repeated edits to already-indexed files past the 60s settle window', async () => {
      const indexedPaths = new Set(['/watch/docs/notes.md', '/watch/docs/yesterday.md'])
      const { controller, onDeltaApplied } = createHarness({
        indexedPaths,
        lstat: async (filePath) => ({
          isSymbolicLink: () => false,
          isDirectory: () => false,
          size: 4_096,
          birthtimeMs: filePath.endsWith('notes.md') ? FIXED_NOW - 30 * DAY_MS : FIXED_NOW - DAY_MS,
          ctimeMs: FIXED_NOW - 1_000,
          mtimeMs: FIXED_NOW - 1_000
        })
      })

      controller.handleFsEvents([
        createEvent('/watch/docs/notes.md', { action: 'modified' }),
        createEvent('/watch/docs/yesterday.md', { action: 'modified' })
      ])
      await controller.flushPendingEvents()

      expect(onDeltaApplied).toHaveBeenCalledWith(
        expect.objectContaining({
          upserts: 2,
          hasFreshRecommendableFile: false,
          hasSubtreeRecommendableFile: false
        })
      )
    })

    it('suppresses non-recommendable files, directories, and pure deletes', async () => {
      const { controller, onDeltaApplied } = createHarness({
        lstat: async (filePath) => {
          if (filePath.endsWith('/deleted.png')) {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
          return {
            isSymbolicLink: () => false,
            isDirectory: () => filePath.endsWith('/NewFolder'),
            size: 1_024,
            birthtimeMs: FIXED_NOW - 1_000,
            ctimeMs: FIXED_NOW - 1_000,
            mtimeMs: FIXED_NOW - 1_000
          }
        }
      })

      controller.handleFsEvents([
        createEvent('/watch/app.log', { action: 'created' }),
        createEvent('/watch/download.crdownload', { action: 'created' }),
        createEvent('/watch/scratch.tmp', { action: 'created' }),
        createEvent('/watch/.env', { action: 'created' }),
        createEvent('/watch/dist/bundle.js', { action: 'created' }),
        createEvent('/watch/NewFolder', { kind: 'dir', action: 'created' }),
        createEvent('/watch/deleted.png', { action: 'removed' })
      ])
      await controller.flushPendingEvents()

      expect(onDeltaApplied).toHaveBeenCalledWith(
        expect.objectContaining({
          hasFreshRecommendableFile: false,
          hasSubtreeRecommendableFile: false,
          removedPaths: expect.any(Number)
        })
      )
      const summary = onDeltaApplied.mock.calls[0]?.[0] as { removedPaths: number }
      expect(summary.removedPaths).toBeGreaterThanOrEqual(1)
    })

    it('flags non-storm must-scan fresh files as hasSubtreeRecommendableFile and suppresses storm collapse', async () => {
      const freshMtimeSec = Math.floor((FIXED_NOW - 5_000) / 1000)
      const scanBulk = vi.fn(
        async (roots: string[]): Promise<NativeBulkScanResult> => ({
          entries: [
            {
              dir: roots[0] ?? '/watch/Desktop',
              name: 'ScannedShot.png',
              isDir: false,
              mtimeSec: freshMtimeSec
            }
          ],
          fileCount: 1,
          dirCount: 0,
          skippedCount: 0,
          errorCount: 0,
          durationMs: 1,
          backend: 'test'
        })
      )

      const normalHarness = createHarness({
        lstat: async () => ({
          isSymbolicLink: () => false,
          isDirectory: () => true,
          mtimeMs: FIXED_NOW
        }),
        scanBulk
      })
      normalHarness.controller.handleFsEvents([
        createEvent('/watch/Desktop', { kind: 'dir', action: 'must-scan' })
      ])
      await normalHarness.controller.flushPendingEvents()
      expect(normalHarness.onDeltaApplied).toHaveBeenCalledWith(
        expect.objectContaining({
          hasFreshRecommendableFile: false,
          hasSubtreeRecommendableFile: true,
          stormCollapsed: false
        })
      )

      const stormHarness = createHarness({
        maxPendingEvents: 16,
        lstat: async () => ({
          isSymbolicLink: () => false,
          isDirectory: () => true,
          mtimeMs: FIXED_NOW
        }),
        scanBulk
      })
      const stormEvents = Array.from({ length: 120 }, (_, i) =>
        createEvent(path.join('/watch', `dir-${i % 40}`, `file-${i}.png`), { action: 'created' })
      )
      stormHarness.controller.handleFsEvents(stormEvents)
      await stormHarness.controller.flushPendingEvents()
      expect(stormHarness.onDeltaApplied).toHaveBeenCalledWith(
        expect.objectContaining({
          hasFreshRecommendableFile: false,
          hasSubtreeRecommendableFile: false,
          stormCollapsed: true
        })
      )
    })

    it('detects an already-indexed 0-byte screenshot settling under must-scan while suppressing old edits and bounding lstats', async () => {
      const recentMtimeSec = Math.floor((FIXED_NOW - 2_000) / 1000)

      // 1. Already-indexed screenshot flushes from 0B to 40KB while covered by a subtree must-scan.
      const settledHarness = createHarness({
        indexedPaths: new Set(['/watch/Desktop/Capture.png']),
        lstat: async (filePath) => ({
          isSymbolicLink: () => false,
          isDirectory: () => filePath === '/watch/Desktop',
          size: filePath.endsWith('Capture.png') ? 40_960 : 0,
          birthtimeMs: FIXED_NOW - 2_000,
          ctimeMs: FIXED_NOW - 2_000,
          mtimeMs: FIXED_NOW - 2_000
        }),
        scanBulk: async () => ({
          entries: [
            {
              dir: '/watch/Desktop',
              name: 'Capture.png',
              isDir: false,
              mtimeSec: recentMtimeSec
            }
          ],
          fileCount: 1,
          dirCount: 0,
          skippedCount: 0,
          errorCount: 0,
          durationMs: 1,
          backend: 'test'
        })
      })
      settledHarness.controller.handleFsEvents([
        createEvent('/watch/Desktop', { kind: 'dir', action: 'must-scan' }),
        createEvent('/watch/Desktop/Capture.png', { kind: 'file', action: 'modified' })
      ])
      await settledHarness.controller.flushPendingEvents()
      expect(settledHarness.onDeltaApplied).toHaveBeenCalledWith(
        expect.objectContaining({
          hasFreshRecommendableFile: false,
          hasSubtreeRecommendableFile: true,
          stormCollapsed: false
        })
      )

      // 2. Still-0-byte indexed screenshot under must-scan does NOT trigger invalidation.
      const zeroByteHarness = createHarness({
        indexedPaths: new Set(['/watch/Desktop/StillZero.png']),
        lstat: async (filePath) => ({
          isSymbolicLink: () => false,
          isDirectory: () => filePath === '/watch/Desktop',
          size: 0,
          birthtimeMs: FIXED_NOW - 2_000,
          ctimeMs: FIXED_NOW - 2_000,
          mtimeMs: FIXED_NOW - 2_000
        }),
        scanBulk: async () => ({
          entries: [
            {
              dir: '/watch/Desktop',
              name: 'StillZero.png',
              isDir: false,
              mtimeSec: recentMtimeSec
            }
          ],
          fileCount: 1,
          dirCount: 0,
          skippedCount: 0,
          errorCount: 0,
          durationMs: 1,
          backend: 'test'
        })
      })
      zeroByteHarness.controller.handleFsEvents([
        createEvent('/watch/Desktop', { kind: 'dir', action: 'must-scan' })
      ])
      await zeroByteHarness.controller.flushPendingEvents()
      expect(zeroByteHarness.onDeltaApplied).toHaveBeenCalledWith(
        expect.objectContaining({
          hasFreshRecommendableFile: false,
          hasSubtreeRecommendableFile: false,
          stormCollapsed: false
        })
      )

      // 3. Burst of 30 recently-modified already-indexed old files stays false and caps settle lstats <= 16.
      const oldEntries = Array.from({ length: 30 }, (_, i) => ({
        dir: '/watch/docs',
        name: `old-${i}.md`,
        isDir: false,
        mtimeSec: recentMtimeSec
      }))
      let fileLstatCount = 0
      const oldEditHarness = createHarness({
        indexedPaths: new Set(oldEntries.map((entry) => path.join(entry.dir, entry.name))),
        lstat: async (filePath) => {
          if (filePath !== '/watch/docs') fileLstatCount += 1
          return {
            isSymbolicLink: () => false,
            isDirectory: () => filePath === '/watch/docs',
            size: 4_096,
            birthtimeMs: FIXED_NOW - 30 * DAY_MS,
            ctimeMs: FIXED_NOW - 2_000,
            mtimeMs: FIXED_NOW - 2_000
          }
        },
        scanBulk: async () => ({
          entries: oldEntries,
          fileCount: oldEntries.length,
          dirCount: 0,
          skippedCount: 0,
          errorCount: 0,
          durationMs: 1,
          backend: 'test'
        })
      })
      oldEditHarness.controller.handleFsEvents([
        createEvent('/watch/docs', { kind: 'dir', action: 'must-scan' })
      ])
      await oldEditHarness.controller.flushPendingEvents()
      expect(oldEditHarness.onDeltaApplied).toHaveBeenCalledWith(
        expect.objectContaining({
          hasFreshRecommendableFile: false,
          hasSubtreeRecommendableFile: false,
          stormCollapsed: false
        })
      )
      expect(fileLstatCount).toBeLessThanOrEqual(16)
    })
  })

  it('reconciles must-scan subtrees in-arena via reconcileSubtrees without JS bulk materialization and prefers applyDeltaAsync', async () => {
    const applyDelta = vi.fn<NativeFileArenaHandle['applyDelta']>(() => createStats())
    const applyDeltaAsync = vi.fn<NonNullable<NativeFileArenaHandle['applyDeltaAsync']>>(async () =>
      createStats()
    )
    const reconcileSubtrees = vi.fn<NonNullable<NativeFileArenaHandle['reconcileSubtrees']>>(
      async () => ({
        stats: { ...createStats(), activeCount: 500 },
        scannedCount: 500,
        newRecentFilePaths: ['/watch/docs/brand-new.pdf'],
        settleCandidatePaths: []
      })
    )
    const onDeltaApplied = vi.fn()

    const controller = new NativeIndexFsEventsController({
      getArena: () =>
        ({
          applyDelta,
          applyDeltaAsync,
          reconcileSubtrees,
          hasPath: () => false
        }) as unknown as NativeFileArenaHandle,
      getActiveRoots: () => ['/watch'],
      getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
      getCheckpoint: () => null,
      setCheckpoint: vi.fn(),
      isPathAdmitted: (p) => p.startsWith('/watch'),
      normalizePath: (p) => p,
      scanPolicy: new NativeScanPolicy({
        readdir: async () => [],
        readFile: async () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
      }),
      onDeltaApplied,
      onReplayUnavailable: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn(),
      lstat: async () => ({
        isSymbolicLink: () => false,
        isDirectory: () => false,
        mtimeMs: Date.now()
      })
    })

    // 1. Root-level must-scan routes through reconcileSubtrees off the main thread
    controller.handleFsEvents([
      createEvent('/watch', { kind: 'dir', action: 'must-scan' }),
      createEvent('/watch/sub/deep', { kind: 'dir', action: 'must-scan' })
    ])
    await controller.flushPendingEvents()

    expect(reconcileSubtrees).toHaveBeenCalledTimes(1)
    expect(reconcileSubtrees.mock.calls[0]?.[0]).toEqual(['/watch'])
    expect(applyDelta).not.toHaveBeenCalled()
    expect(onDeltaApplied).toHaveBeenCalledWith(
      expect.objectContaining({
        upserts: 500,
        hasSubtreeRecommendableFile: true
      })
    )

    // 2. Normal incremental file event uses applyDeltaAsync instead of sync applyDelta
    controller.handleFsEvents([createEvent('/watch/single.md', { action: 'modified' })])
    await controller.flushPendingEvents()

    expect(applyDeltaAsync).toHaveBeenCalledTimes(1)
    expect(applyDelta).not.toHaveBeenCalled()
  })

  describe('P0 CPU/RAM hot-loop guards (ingress filtering, depth-1 storm collapse, root cooldown, no-op skip)', () => {
    it('drops removed/renamed atomic-write storms in ~/Library, .git, node_modules, .t3, and Tuff storageDir at ingress', async () => {
      const home = os.homedir()
      const storageDir = path.join(home, 'TuffStorage')
      const applyDelta = vi.fn<NativeFileArenaHandle['applyDelta']>(() => createStats())
      const applyDeltaAsync = vi.fn<NonNullable<NativeFileArenaHandle['applyDeltaAsync']>>(
        async () => createStats()
      )
      const reconcileSubtrees = vi.fn<NonNullable<NativeFileArenaHandle['reconcileSubtrees']>>(
        async () => ({
          stats: createStats(),
          scannedCount: 0,
          mutatedCount: 0,
          newRecentFilePaths: [],
          settleCandidatePaths: []
        })
      )
      const onDeltaApplied = vi.fn()
      const lstat = vi.fn()

      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta,
            applyDeltaAsync,
            reconcileSubtrees,
            hasPath: () => false
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => [home],
        getFilterOptions: () => buildNativeScanFilterOptions([home]),
        getStorageDir: () => storageDir,
        getCheckpoint: () => null,
        setCheckpoint: vi.fn(),
        isPathAdmitted: (p) => p.startsWith(home) && !p.startsWith(path.join(home, 'Library')),
        normalizePath: (p) => p,
        scanPolicy: new NativeScanPolicy({
          readdir: async () => [],
          readFile: async () => {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
        }),
        onDeltaApplied,
        onReplayUnavailable: vi.fn(),
        logDebug: vi.fn(),
        logWarn: vi.fn(),
        maxPendingEvents: 16,
        lstat
      })

      const storm: NativeFsEventItem[] = []
      for (let i = 0; i < 600; i += 1) {
        storm.push(
          createEvent(
            path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', `Cache-${i}.tmp`),
            { action: 'renamed' }
          ),
          createEvent(path.join(home, 'Library', 'Caches', `wal-${i}.sqlite-wal`), {
            action: 'removed'
          }),
          createEvent(path.join(home, 'Workspace', 'repo', '.git', 'objects', `obj-${i}`), {
            action: 'renamed'
          }),
          createEvent(path.join(home, 'Workspace', 'repo', 'node_modules', 'pkg', `f-${i}.js`), {
            action: 'removed'
          }),
          createEvent(path.join(home, '.t3', 'userdata', `session-${i}.jsonl`), {
            action: 'renamed'
          }),
          createEvent(path.join(storageDir, `file-index.arena.bin.tmp`), {
            action: 'renamed'
          }),
          createEvent(path.join(storageDir, 'file-index.checkpoint.json.tmp'), {
            action: 'removed'
          })
        )
      }

      controller.handleFsEvents(storm)
      expect(controller.getPendingCount()).toBe(0)
      await controller.flushPendingEvents()

      expect(lstat).not.toHaveBeenCalled()
      expect(reconcileSubtrees).not.toHaveBeenCalled()
      expect(applyDelta).not.toHaveBeenCalled()
      expect(applyDeltaAsync).not.toHaveBeenCalled()
      expect(onDeltaApplied).not.toHaveBeenCalled()
    })

    it('handles admitted->excluded, excluded->admitted, and previously-indexed excluded renames accurately', async () => {
      const indexedPaths = new Set<string>([
        '/watch/docs',
        '/watch/docs/plan.md',
        '/watch/report.pdf',
        '/watch/.stale-indexed'
      ])
      const applyDelta = vi.fn<NativeFileArenaHandle['applyDelta']>(() => createStats())
      const scanBulk = vi.fn(
        async (
          roots: string[],
          _options?: NativeScanFilterOptions
        ): Promise<NativeBulkScanResult> => ({
          entries: roots.map((dir) => ({
            dir,
            name: 'inside-visible.md',
            isDir: false,
            mtimeSec: 1_700_000_000
          })),
          fileCount: 1,
          dirCount: 0,
          skippedCount: 0,
          errorCount: 0,
          durationMs: 1,
          backend: 'test'
        })
      )
      const lstat = vi.fn(
        async (
          target: string
        ): Promise<{
          isSymbolicLink: () => boolean
          isDirectory: () => boolean
          size?: number
          mtimeMs: number
        }> => {
          if (target === '/watch/visible-dir') {
            return {
              isSymbolicLink: () => false,
              isDirectory: () => true,
              mtimeMs: 1_700_000_000_000
            }
          }
          if (target === '/watch/final.pdf') {
            return {
              isSymbolicLink: () => false,
              isDirectory: () => false,
              size: 2_048,
              mtimeMs: 1_700_000_000_000
            }
          }
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
      )

      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta,
            hasPath: (p: string) => indexedPaths.has(p)
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getCheckpoint: () => null,
        setCheckpoint: vi.fn(),
        isPathAdmitted: (p) => p.startsWith('/watch'),
        normalizePath: (p) => p,
        scanPolicy: new NativeScanPolicy({
          readdir: async () => [],
          readFile: async () => {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
        }),
        onDeltaApplied: vi.fn(),
        onReplayUnavailable: vi.fn(),
        logDebug: vi.fn(),
        logWarn: vi.fn(),
        scanBulk,
        lstat
      })

      controller.handleFsEvents([
        // Direction 1: Admitted -> Excluded (source passes & evicted; excluded dest dropped at ingress)
        createEvent('/watch/docs', { kind: 'dir', action: 'renamed' }),
        createEvent('/watch/.docs', { kind: 'dir', action: 'renamed' }),
        createEvent('/watch/report.pdf', { kind: 'file', action: 'renamed' }),
        createEvent('/watch/.report.pdf', { kind: 'file', action: 'renamed' }),
        // Direction 2: Excluded -> Admitted (excluded src dropped; admitted dest indexed/scanned)
        createEvent('/watch/.hidden-dir', { kind: 'dir', action: 'renamed' }),
        createEvent('/watch/visible-dir', { kind: 'dir', action: 'renamed' }),
        createEvent('/watch/.draft.pdf', { kind: 'file', action: 'renamed' }),
        createEvent('/watch/final.pdf', { kind: 'file', action: 'renamed' }),
        // Direction 3: Excluded path that WAS previously indexed still evicts
        createEvent('/watch/.stale-indexed', { kind: 'file', action: 'removed' })
      ])
      await controller.flushPendingEvents()

      const lstatPaths = lstat.mock.calls.map((call) => call[0])
      expect(lstatPaths).not.toContain('/watch/.docs')
      expect(lstatPaths).not.toContain('/watch/.report.pdf')
      expect(lstatPaths).not.toContain('/watch/.hidden-dir')
      expect(lstatPaths).not.toContain('/watch/.draft.pdf')
      expect(scanBulk).toHaveBeenCalledTimes(1)
      expect(scanBulk.mock.calls[0]?.[0]).toEqual(['/watch/visible-dir'])
      expect(scanBulk.mock.calls[0]?.[1]?.maxWorkers).toBe(NATIVE_FSEVENTS_RECONCILE_MAX_WORKERS)

      expect(applyDelta).toHaveBeenCalledTimes(1)
      const [upserts, removedPaths, removedPrefixes] = applyDelta.mock.calls[0]!
      expect(removedPrefixes).toContain('/watch/docs')
      expect(removedPaths).toContain('/watch/report.pdf')
      expect(removedPaths).toContain('/watch/.stale-indexed')
      expect(upserts.map((e) => path.join(e.dir, e.name))).toEqual(
        expect.arrayContaining(['/watch/final.pdf', '/watch/visible-dir/inside-visible.md'])
      )
    })

    it('collapses deep bursts to depth-1 children of active roots before falling back to watch roots', async () => {
      expect(
        collapseSubtreesToDepthOneChildren(
          [
            '/Users/demo/Workspace/repo-a/src/components',
            '/Users/demo/Workspace/repo-b/packages/core',
            '/Users/demo/Downloads/archive/nested',
            '/Users/demo/Library/Mobile Documents/Notes/sub/deep'
          ],
          ['/Users/demo', '/Users/demo/Library/Mobile Documents']
        )
      ).toEqual([
        '/Users/demo/Workspace',
        '/Users/demo/Downloads',
        '/Users/demo/Library/Mobile Documents/Notes'
      ])

      const applyDelta = vi.fn<NativeFileArenaHandle['applyDelta']>(() => createStats())
      const scanBulk = vi.fn(
        async (_roots: string[]): Promise<NativeBulkScanResult> => ({
          entries: [],
          fileCount: 0,
          dirCount: 0,
          skippedCount: 0,
          errorCount: 0,
          durationMs: 1,
          backend: 'test'
        })
      )
      const controller = new NativeIndexFsEventsController({
        getArena: () => ({ applyDelta }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getCheckpoint: () => null,
        setCheckpoint: vi.fn(),
        isPathAdmitted: (p) => p.startsWith('/watch'),
        normalizePath: (p) => p,
        scanPolicy: new NativeScanPolicy({
          readdir: async () => [],
          readFile: async () => {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
        }),
        onDeltaApplied: vi.fn(),
        onReplayUnavailable: vi.fn(),
        logDebug: vi.fn(),
        logWarn: vi.fn(),
        maxPendingEvents: 16,
        scanBulk,
        lstat: async () => ({
          isSymbolicLink: () => false,
          isDirectory: () => true,
          mtimeMs: 1_700_000_000_000
        })
      })

      // 45 distinct deep subdirs under only 2 depth-1 folders -> collapses to those 2 folders, NOT '/watch'.
      const events = Array.from({ length: 90 }, (_, i) => {
        const top = i % 2 === 0 ? 'Workspace' : 'Downloads'
        return createEvent(path.join('/watch', top, `sub-${i % 45}`, `file-${i}.ts`), {
          action: 'created'
        })
      })
      controller.handleFsEvents(events)
      await controller.flushPendingEvents()

      expect(scanBulk).toHaveBeenCalledTimes(1)
      expect(scanBulk.mock.calls[0]?.[0]?.slice().sort()).toEqual([
        '/watch/Downloads',
        '/watch/Workspace'
      ])
    })

    it('coalesces watch-root must-scans within cooldown onto a single deferred timer while keeping non-root fast-lane instant', async () => {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(1_765_000_000_000)
        const reconcileSubtrees = vi.fn<NonNullable<NativeFileArenaHandle['reconcileSubtrees']>>(
          async (dirs) => ({
            stats: { ...createStats(), activeCount: 10 },
            scannedCount: dirs.length,
            mutatedCount: dirs.length,
            newRecentFilePaths: [],
            settleCandidatePaths: []
          })
        )
        const onDeltaApplied = vi.fn()

        const controller = new NativeIndexFsEventsController({
          getArena: () =>
            ({
              applyDelta: vi.fn(() => createStats()),
              applyDeltaAsync: vi.fn(async () => createStats()),
              reconcileSubtrees,
              hasPath: () => false
            }) as unknown as NativeFileArenaHandle,
          getActiveRoots: () => ['/watch'],
          getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
          getCheckpoint: () => null,
          setCheckpoint: vi.fn(),
          isPathAdmitted: (p) => p.startsWith('/watch'),
          normalizePath: (p) => p,
          scanPolicy: new NativeScanPolicy({
            readdir: async () => [],
            readFile: async () => {
              throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
            }
          }),
          onDeltaApplied,
          onReplayUnavailable: vi.fn(),
          logDebug: vi.fn(),
          logWarn: vi.fn(),
          lstat: async (filePath) => ({
            isSymbolicLink: () => false,
            isDirectory: () => !filePath.endsWith('.png'),
            size: filePath.endsWith('.png') ? 40_960 : 0,
            birthtimeMs: Date.now() - 1_000,
            ctimeMs: Date.now() - 1_000,
            mtimeMs: Date.now() - 1_000
          })
        })

        // Startup restore / full scan anchors cooldown for '/watch'.
        controller.recordRootScanCompleted(['/watch'])

        // 10s later: watch-root must-scan arrives together with a non-root subtree & fresh screenshot.
        vi.advanceTimersByTime(10_000)
        controller.handleFsEvents([
          createEvent('/watch', { kind: 'dir', action: 'must-scan' }),
          createEvent('/watch/Downloads', { kind: 'dir', action: 'must-scan' }),
          createEvent('/watch/Desktop/Screenshot.png', { kind: 'file', action: 'created' })
        ])
        await controller.flushPendingEvents()

        // '/watch' was deferred, while '/watch/Downloads' and the fresh screenshot ran immediately!
        expect(controller.getDeferredRootCount()).toBe(1)
        expect(reconcileSubtrees).toHaveBeenCalledTimes(1)
        expect(reconcileSubtrees.mock.calls[0]?.[0]).toEqual(['/watch/Downloads'])
        expect(reconcileSubtrees.mock.calls[0]?.[4]?.scanOptions?.maxWorkers).toBe(
          NATIVE_FSEVENTS_RECONCILE_MAX_WORKERS
        )
        expect(onDeltaApplied).toHaveBeenCalledWith(
          expect.objectContaining({ hasFreshRecommendableFile: true })
        )

        // Repeated root must-scans during cooldown coalesce without launching extra scans.
        for (let i = 0; i < 5; i += 1) {
          vi.advanceTimersByTime(15_000)
          controller.handleFsEvents([createEvent('/watch', { kind: 'dir', action: 'must-scan' })])
          await controller.flushPendingEvents()
        }
        expect(reconcileSubtrees).toHaveBeenCalledTimes(1)
        expect(controller.getDeferredRootCount()).toBe(1)

        // Advance past the 10-minute cooldown -> exactly ONE deferred root scan executes.
        await vi.advanceTimersByTimeAsync(NATIVE_ROOT_MUST_SCAN_COOLDOWN_MS)
        expect(reconcileSubtrees).toHaveBeenCalledTimes(2)
        expect(reconcileSubtrees.mock.calls[1]?.[0]).toEqual(['/watch'])
        expect(controller.getDeferredRootCount()).toBe(0)

        // Defer another root scan and verify stop() clears the timer cleanly.
        vi.advanceTimersByTime(5_000)
        controller.handleFsEvents([createEvent('/watch', { kind: 'dir', action: 'must-scan' })])
        await controller.flushPendingEvents()
        expect(controller.getDeferredRootCount()).toBe(1)

        await controller.stop()
        expect(controller.getDeferredRootCount()).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        vi.useRealTimers()
      }
    })

    it('skips onDeltaApplied when reconcileSubtrees reports zero actual mutations', async () => {
      const reconcileSubtrees = vi.fn<NonNullable<NativeFileArenaHandle['reconcileSubtrees']>>(
        async () => ({
          stats: { ...createStats(), activeCount: 2_233_160 },
          scannedCount: 2_233_160,
          mutatedCount: 0,
          newRecentFilePaths: [],
          settleCandidatePaths: []
        })
      )
      const onDeltaApplied = vi.fn()

      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta: vi.fn(() => createStats()),
            reconcileSubtrees,
            hasPath: () => true
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getCheckpoint: () => null,
        setCheckpoint: vi.fn(),
        isPathAdmitted: (p) => p.startsWith('/watch'),
        normalizePath: (p) => p,
        scanPolicy: new NativeScanPolicy({
          readdir: async () => [],
          readFile: async () => {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
        }),
        onDeltaApplied,
        onReplayUnavailable: vi.fn(),
        logDebug: vi.fn(),
        logWarn: vi.fn(),
        lstat: async () => ({
          isSymbolicLink: () => false,
          isDirectory: () => true,
          mtimeMs: Date.now()
        })
      })

      controller.handleFsEvents([createEvent('/watch', { kind: 'dir', action: 'must-scan' })])
      await controller.flushPendingEvents()

      expect(reconcileSubtrees).toHaveBeenCalledTimes(1)
      expect(onDeltaApplied).not.toHaveBeenCalled()
    })

    it('still notifies recommendation settle when mutatedCount is 0 while signaling mutated: false so snapshot stays clean', async () => {
      const fixedNow = 1_765_000_000_000
      const reconcileSubtrees = vi.fn<NonNullable<NativeFileArenaHandle['reconcileSubtrees']>>(
        async () => ({
          stats: { ...createStats(), activeCount: 50 },
          scannedCount: 50,
          mutatedCount: 0,
          newRecentFilePaths: [],
          settleCandidatePaths: ['/watch/Desktop/SettledShot.png']
        })
      )
      const onDeltaApplied = vi.fn()

      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta: vi.fn(() => createStats()),
            reconcileSubtrees,
            hasPath: () => true
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getCheckpoint: () => null,
        setCheckpoint: vi.fn(),
        isPathAdmitted: (p) => p.startsWith('/watch'),
        normalizePath: (p) => p,
        scanPolicy: new NativeScanPolicy({
          readdir: async () => [],
          readFile: async () => {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
        }),
        onDeltaApplied,
        onReplayUnavailable: vi.fn(),
        logDebug: vi.fn(),
        logWarn: vi.fn(),
        now: () => fixedNow,
        lstat: async (filePath) => ({
          isSymbolicLink: () => false,
          isDirectory: () => !filePath.endsWith('.png'),
          size: filePath.endsWith('.png') ? 40_960 : 0,
          birthtimeMs: fixedNow - 1_500,
          ctimeMs: fixedNow - 1_500,
          mtimeMs: fixedNow - 1_500
        })
      })

      controller.handleFsEvents([
        createEvent('/watch/Desktop', { kind: 'dir', action: 'must-scan' })
      ])
      await controller.flushPendingEvents()

      expect(onDeltaApplied).toHaveBeenCalledWith(
        expect.objectContaining({
          mutated: false,
          hasSubtreeRecommendableFile: true
        })
      )
    })
  })
})
