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
  NATIVE_FSEVENTS_FLAG_USER_DROPPED,
  NATIVE_FSEVENTS_RECONCILE_MAX_WORKERS,
  NATIVE_ROOT_MUST_SCAN_COOLDOWN_MS,
  NativeIndexFsEventsController,
  collapseSubtreePaths,
  collapseSubtreesToDepthOneChildren,
  maxFsEventId
} from './native-index-fsevents'
import { NativeScanPolicy, buildNativeScanFilterOptions } from './native-scan-policy'
import type { NativeFsCheckpointState } from './native-index-store'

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

    it('invalidates cached project-marker verdicts before dropping excluded marker removals/renames without queueing indexing work', async () => {
      const tree: Record<string, string[]> = {
        '/watch': ['project'],
        '/watch/project': ['.git', 'dist'],
        '/watch/project/dist': ['report.pdf']
      }
      const readdir = vi.fn(async (dirPath: string) => {
        const entries = tree[dirPath]
        if (!entries) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        return entries
      })
      const scanPolicy = new NativeScanPolicy({
        ttlMs: 60_000,
        readdir,
        readFile: async () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
      })
      const applyDelta = vi.fn<NativeFileArenaHandle['applyDelta']>(() => createStats())
      const lstat = vi.fn(async (target: string) => ({
        isSymbolicLink: () => false,
        isDirectory: () => !target.endsWith('.pdf'),
        size: 4_096,
        mtimeMs: 1_765_000_000_000
      }))
      const invalidateSpy = vi.spyOn(scanPolicy, 'invalidatePaths')

      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta,
            hasPath: () => false
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getCheckpoint: () => null,
        setCheckpoint: vi.fn(),
        isPathAdmitted: (p) => p.startsWith('/watch'),
        normalizePath: (p) => p,
        scanPolicy,
        onDeltaApplied: vi.fn(),
        onReplayUnavailable: vi.fn(),
        logDebug: vi.fn(),
        logWarn: vi.fn(),
        lstat
      })

      // Warm the 60s directory/ancestor verdict cache while `.git` is present under `/watch/project`.
      await expect(
        scanPolicy.hasExcludedAncestorDirectory('/watch/project/dist/report.pdf', ['/watch'])
      ).resolves.toBe(true)
      expect(readdir).toHaveBeenCalledTimes(1)

      // Nested `.git/objects/...` and `node_modules/.../.git` churn must not invalidate policy or queue work.
      invalidateSpy.mockClear()
      controller.handleFsEvents([
        createEvent('/watch/project/.git/objects/ab/cd123', { kind: 'file', action: 'removed' }),
        createEvent('/watch/project/node_modules/pkg/.git', { kind: 'dir', action: 'removed' })
      ])
      expect(controller.getPendingCount()).toBe(0)
      expect(invalidateSpy).not.toHaveBeenCalled()

      // Remove `/watch/project/.git`: dropped at ingress (0 pending events, no lstat/delta),
      // yet `/watch/project` policy cache is invalidated immediately.
      tree['/watch/project'] = ['dist']
      controller.handleFsEvents([
        createEvent('/watch/project/.git', { kind: 'dir', action: 'removed' })
      ])
      expect(controller.getPendingCount()).toBe(0)
      expect(invalidateSpy).toHaveBeenCalledTimes(1)
      expect(invalidateSpy).toHaveBeenCalledWith(['/watch/project/.git'])
      expect(lstat).not.toHaveBeenCalled()
      expect(applyDelta).not.toHaveBeenCalled()

      // Immediately adding `/watch/project/dist/report.pdf` is now admitted instead of rejected for 60s.
      controller.handleFsEvents([
        createEvent('/watch/project/dist/report.pdf', { kind: 'file', action: 'created' })
      ])
      await controller.flushPendingEvents()

      expect(applyDelta).toHaveBeenCalledTimes(1)
      const [upserts, removedPaths] = applyDelta.mock.calls[0]!
      expect(upserts.map((entry) => path.join(entry.dir, entry.name))).toContain(
        '/watch/project/dist/report.pdf'
      )
      expect(removedPaths).not.toContain('/watch/project/dist/report.pdf')
    })

    it('persists unresolved deferred root must-scans in checkpoint across independent deltas, stop, and restart recovery', async () => {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(1_765_000_000_000)
        let checkpoint: NativeFsCheckpointState | null = {
          version: 1,
          watchRootsKey: '/watch',
          volumeUuid: 'vol-1',
          lastEventId: '100',
          updatedAt: Date.now()
        }
        const onDeferredRootsCheckpointChanged = vi.fn()
        const reconcileSubtrees1 = vi.fn<NonNullable<NativeFileArenaHandle['reconcileSubtrees']>>(
          async () => ({
            stats: createStats(),
            scannedCount: 1,
            mutatedCount: 1,
            newRecentFilePaths: [],
            settleCandidatePaths: []
          })
        )
        const applyDeltaAsync1 = vi.fn<NonNullable<NativeFileArenaHandle['applyDeltaAsync']>>(
          async () => createStats()
        )

        const controller1 = new NativeIndexFsEventsController({
          getArena: () =>
            ({
              applyDelta: vi.fn(() => createStats()),
              applyDeltaAsync: applyDeltaAsync1,
              reconcileSubtrees: reconcileSubtrees1,
              hasPath: () => false
            }) as unknown as NativeFileArenaHandle,
          getActiveRoots: () => ['/watch'],
          getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
          getCheckpoint: () => checkpoint,
          setCheckpoint: (next) => {
            checkpoint = next
          },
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
          onDeferredRootsCheckpointChanged,
          logDebug: vi.fn(),
          logWarn: vi.fn(),
          lstat: async () => ({
            isSymbolicLink: () => false,
            isDirectory: () => false,
            size: 128,
            mtimeMs: Date.now()
          })
        })

        // 1. Anchor cooldown, then defer a watch-root must-scan at eventId 105.
        controller1.recordRootScanCompleted(['/watch'])
        vi.advanceTimersByTime(10_000)
        controller1.handleFsEvents([
          createEvent('/watch', { eventId: '105', kind: 'dir', action: 'must-scan' })
        ])
        await controller1.flushPendingEvents()

        expect(reconcileSubtrees1).not.toHaveBeenCalled()
        expect(controller1.getDeferredRootCount()).toBe(1)
        expect(checkpoint?.lastEventId).toBe('105')
        expect(checkpoint?.deferredMustScanRoots).toEqual(['/watch'])
        expect(onDeferredRootsCheckpointChanged).toHaveBeenCalledTimes(1)

        // 2. An independent file delta advances lastEventId to 110 without dropping deferredMustScanRoots.
        controller1.handleFsEvents([
          createEvent('/watch/note.txt', { eventId: '110', kind: 'file', action: 'created' })
        ])
        await controller1.flushPendingEvents()

        expect(applyDeltaAsync1).toHaveBeenCalledTimes(1)
        expect(checkpoint?.lastEventId).toBe('110')
        expect(checkpoint?.deferredMustScanRoots).toEqual(['/watch'])

        // 3. Stop before cooldown expires: timers clear, yet persisted checkpoint preserves deferredMustScanRoots.
        await controller1.stop()
        expect(controller1.getDeferredRootCount()).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
        expect(checkpoint?.lastEventId).toBe('110')
        expect(checkpoint?.deferredMustScanRoots).toEqual(['/watch'])

        // 4. Fresh controller starts from restored checkpoint: watcher resumes from 110 AND
        //    persisted deferred root is immediately queued and reconciled, clearing checkpoint.
        const persistedCheckpointCopy: NativeFsCheckpointState = { ...checkpoint! }
        let checkpoint2: NativeFsCheckpointState | null = persistedCheckpointCopy
        const onDeferredRootsCheckpointChanged2 = vi.fn()
        const reconcileSubtrees2 = vi.fn<NonNullable<NativeFileArenaHandle['reconcileSubtrees']>>(
          async () => ({
            stats: createStats(),
            scannedCount: 5,
            mutatedCount: 0,
            newRecentFilePaths: [],
            settleCandidatePaths: []
          })
        )
        const watcherStart = vi.fn(() => ({
          replayingSinceWhen: true,
          checkpoint: { volumeUuid: 'vol-1', currentEventId: '110' }
        }))
        const controller2 = new NativeIndexFsEventsController({
          getArena: () =>
            ({
              applyDelta: vi.fn(() => createStats()),
              reconcileSubtrees: reconcileSubtrees2,
              hasPath: () => true
            }) as unknown as NativeFileArenaHandle,
          getActiveRoots: () => ['/watch'],
          getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
          getCheckpoint: () => checkpoint2,
          setCheckpoint: (next) => {
            checkpoint2 = next
          },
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
          onDeferredRootsCheckpointChanged: onDeferredRootsCheckpointChanged2,
          createWatcher: () => ({
            start: watcherStart as never,
            stop: vi.fn(),
            isRunning: () => true
          }),
          logDebug: vi.fn(),
          logWarn: vi.fn(),
          lstat: async () => ({
            isSymbolicLink: () => false,
            isDirectory: () => true,
            mtimeMs: Date.now()
          })
        })

        controller2.start(['/watch'], true)
        expect(watcherStart).toHaveBeenCalledWith(
          expect.objectContaining({ sinceEventId: '110' }),
          expect.any(Function)
        )
        expect(controller2.getPendingCount()).toBe(1)

        await controller2.flushPendingEvents()
        expect(reconcileSubtrees2).toHaveBeenCalledTimes(1)
        expect(reconcileSubtrees2.mock.calls[0]?.[0]).toEqual(['/watch'])
        expect(checkpoint2?.deferredMustScanRoots).toBeUndefined()
        expect(onDeferredRootsCheckpointChanged2).toHaveBeenCalledWith(
          expect.not.objectContaining({ deferredMustScanRoots: expect.anything() })
        )
        await controller2.stop()
      } finally {
        vi.useRealTimers()
      }
    })

    it('preserves persisted deferredMustScanRoots when stop() runs before start() or interrupts !replayingSinceWhen catch-up', async () => {
      // Case A: stop() called before start() on a restored checkpoint with deferredMustScanRoots.
      let checkpointBeforeStart: NativeFsCheckpointState | null = {
        version: 1,
        watchRootsKey: '/watch',
        volumeUuid: 'vol-1',
        lastEventId: '200',
        updatedAt: 1_765_000_000_000,
        deferredMustScanRoots: ['/watch']
      }
      const onChangedBeforeStart = vi.fn()
      const controllerBeforeStart = new NativeIndexFsEventsController({
        getArena: () =>
          ({ applyDelta: vi.fn(() => createStats()) }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getCheckpoint: () => checkpointBeforeStart,
        setCheckpoint: (next) => {
          checkpointBeforeStart = next
        },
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
        onDeferredRootsCheckpointChanged: onChangedBeforeStart,
        logDebug: vi.fn(),
        logWarn: vi.fn()
      })

      await controllerBeforeStart.stop()
      expect(checkpointBeforeStart?.deferredMustScanRoots).toEqual(['/watch'])
      expect(onChangedBeforeStart).not.toHaveBeenCalled()

      // Case B: start() enters !replayingSinceWhen (triggers onReplayUnavailable), then stop()
      // interrupts before catch-up full scan finishes -> deferredMustScanRoots must remain intact.
      let checkpointReplayGap: NativeFsCheckpointState | null = {
        version: 1,
        watchRootsKey: '/watch',
        volumeUuid: 'vol-1',
        lastEventId: '200',
        updatedAt: 1_765_000_000_000,
        deferredMustScanRoots: ['/watch']
      }
      const onReplayUnavailable = vi.fn()
      const onChangedReplayGap = vi.fn()
      const controllerReplayGap = new NativeIndexFsEventsController({
        getArena: () =>
          ({ applyDelta: vi.fn(() => createStats()) }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getCheckpoint: () => checkpointReplayGap,
        setCheckpoint: (next) => {
          checkpointReplayGap = next
        },
        isPathAdmitted: (p) => p.startsWith('/watch'),
        normalizePath: (p) => p,
        scanPolicy: new NativeScanPolicy({
          readdir: async () => [],
          readFile: async () => {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
        }),
        onDeltaApplied: vi.fn(),
        onReplayUnavailable,
        onDeferredRootsCheckpointChanged: onChangedReplayGap,
        createWatcher: () => ({
          start: vi.fn(() => ({
            replayingSinceWhen: false,
            checkpoint: { volumeUuid: 'vol-2', currentEventId: '300' }
          })) as never,
          stop: vi.fn(),
          isRunning: () => true
        }),
        logDebug: vi.fn(),
        logWarn: vi.fn()
      })

      controllerReplayGap.start(['/watch'], true)
      expect(onReplayUnavailable).toHaveBeenCalledTimes(1)
      await controllerReplayGap.stop()
      expect(checkpointReplayGap?.deferredMustScanRoots).toEqual(['/watch'])
      expect(onChangedReplayGap).not.toHaveBeenCalled()
    })

    it('preserves watch-root must-scan in checkpoint when stop() interrupts mid-flight or fallback applyDelta fails', async () => {
      // Case A: Mid-flight scanBulk interrupted by stop() before applyDelta runs.
      let checkpointMidFlight: NativeFsCheckpointState | null = {
        version: 1,
        watchRootsKey: '/watch',
        volumeUuid: 'vol-1',
        lastEventId: '300',
        updatedAt: 1_765_000_000_000
      }
      const scanBulkGate: { resolve: ((value: NativeBulkScanResult) => void) | null } = {
        resolve: null
      }
      const applyDeltaAsyncMidFlight = vi.fn(async () => createStats())
      const onChangedMidFlight = vi.fn()
      const controllerMidFlight = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta: vi.fn(() => createStats()),
            applyDeltaAsync: applyDeltaAsyncMidFlight,
            hasPath: () => false
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getCheckpoint: () => checkpointMidFlight,
        setCheckpoint: (next) => {
          checkpointMidFlight = next
        },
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
        onDeferredRootsCheckpointChanged: onChangedMidFlight,
        scanBulk: () =>
          new Promise<NativeBulkScanResult>((resolve) => {
            scanBulkGate.resolve = resolve
          }),
        logDebug: vi.fn(),
        logWarn: vi.fn()
      })

      controllerMidFlight.handleFsEvents([
        createEvent('/watch', { eventId: '305', kind: 'dir', action: 'must-scan' })
      ])
      const flushPromise = controllerMidFlight.flushPendingEvents()
      while (!scanBulkGate.resolve) {
        await Promise.resolve()
      }

      const stopPromise = controllerMidFlight.stop()
      scanBulkGate.resolve({
        entries: [],
        fileCount: 0,
        dirCount: 0,
        skippedCount: 0,
        errorCount: 0,
        durationMs: 1,
        backend: 'test'
      })
      await Promise.all([flushPromise, stopPromise])

      expect(applyDeltaAsyncMidFlight).not.toHaveBeenCalled()
      expect(checkpointMidFlight?.deferredMustScanRoots).toEqual(['/watch'])
      expect(onChangedMidFlight).toHaveBeenCalledWith(
        expect.objectContaining({ deferredMustScanRoots: ['/watch'] })
      )

      // Case B: JS scanBulk fallback succeeds, then applyDeltaAsync rejects -> root is NOT marked complete.
      let checkpointDeltaError: NativeFsCheckpointState | null = {
        version: 1,
        watchRootsKey: '/watch',
        volumeUuid: 'vol-1',
        lastEventId: '400',
        updatedAt: 1_765_000_000_000,
        deferredMustScanRoots: ['/watch']
      }
      const controllerDeltaError = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta: vi.fn(() => createStats()),
            applyDeltaAsync: vi.fn(async () => {
              throw new Error('delta failed')
            }),
            hasPath: () => false
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getCheckpoint: () => checkpointDeltaError,
        setCheckpoint: (next) => {
          checkpointDeltaError = next
        },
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
        scanBulk: async () => ({
          entries: [],
          fileCount: 0,
          dirCount: 0,
          skippedCount: 0,
          errorCount: 0,
          durationMs: 1,
          backend: 'test'
        }),
        logDebug: vi.fn(),
        logWarn: vi.fn()
      })

      controllerDeltaError.start(['/watch'], false)
      await expect(controllerDeltaError.flushPendingEvents()).rejects.toThrow('delta failed')
      await controllerDeltaError.stop()
      expect(checkpointDeltaError?.deferredMustScanRoots).toEqual(['/watch'])
    })

    it('compares 64-bit unsigned FSEvents IDs safely and ignores zero/invalid values', () => {
      expect(maxFsEventId('9', '10')).toBe('10')
      expect(maxFsEventId('10', '9')).toBe('10')
      expect(maxFsEventId('0', '42')).toBe('42')
      expect(maxFsEventId('42', '0')).toBe('42')
      expect(maxFsEventId('0', null)).toBeNull()
      expect(maxFsEventId('not-a-number', '7')).toBe('7')
      expect(maxFsEventId('18446744073709551614', '18446744073709551615')).toBe(
        '18446744073709551615'
      )
    })

    it('preserves replay cursor before unflushed pending events across two-root deferral, stop, and restart', async () => {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(1_765_000_000_000)
        const roots = ['/watch-a', '/watch-b']
        let checkpoint1: NativeFsCheckpointState | null = {
          version: 1,
          watchRootsKey: roots.join('|'),
          volumeUuid: 'vol-two-roots',
          lastEventId: '100',
          updatedAt: Date.now()
        }
        const applyDeltaAsync1 = vi.fn<NonNullable<NativeFileArenaHandle['applyDeltaAsync']>>(
          async () => createStats()
        )
        const reconcileSubtrees1 = vi.fn<NonNullable<NativeFileArenaHandle['reconcileSubtrees']>>(
          async () => ({
            stats: createStats(),
            scannedCount: 0,
            mutatedCount: 0,
            newRecentFilePaths: [],
            settleCandidatePaths: []
          })
        )
        const onDeferredChanged1 = vi.fn()

        const controller1 = new NativeIndexFsEventsController({
          getArena: () =>
            ({
              applyDelta: vi.fn(() => createStats()),
              applyDeltaAsync: applyDeltaAsync1,
              reconcileSubtrees: reconcileSubtrees1,
              hasPath: () => false
            }) as unknown as NativeFileArenaHandle,
          getActiveRoots: () => roots,
          getFilterOptions: () => buildNativeScanFilterOptions(roots),
          getCheckpoint: () => checkpoint1,
          setCheckpoint: (next) => {
            checkpoint1 = next
          },
          isPathAdmitted: (p) => roots.some((r) => p === r || p.startsWith(`${r}/`)),
          normalizePath: (p) => p,
          scanPolicy: new NativeScanPolicy({
            readdir: async () => [],
            readFile: async () => {
              throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
            }
          }),
          onDeltaApplied: vi.fn(),
          onReplayUnavailable: vi.fn(),
          onDeferredRootsCheckpointChanged: onDeferredChanged1,
          logDebug: vi.fn(),
          logWarn: vi.fn(),
          lstat: async () => ({
            isSymbolicLink: () => false,
            isDirectory: () => false,
            size: 128,
            mtimeMs: Date.now()
          })
        })

        // 1. Anchor cooldown for both roots, then defer watch-root A must-scan (eventId 105).
        controller1.recordRootScanCompleted(roots)
        vi.advanceTimersByTime(10_000)
        controller1.handleFsEvents([
          createEvent('/watch-a', { eventId: '105', kind: 'dir', action: 'must-scan' })
        ])
        // Cursor must NOT advance before pendingEvents is flushed.
        expect(checkpoint1?.lastEventId).toBe('100')

        await controller1.flushPendingEvents()
        expect(controller1.getDeferredRootCount()).toBe(1)
        expect(checkpoint1?.deferredMustScanRoots).toEqual(['/watch-a'])
        expect(checkpoint1?.lastEventId).toBe('105')
        expect(onDeferredChanged1).toHaveBeenCalledTimes(1)

        // 2. A file event under root B (eventId 110) arrives and remains UNFLUSHED, followed by
        //    an excluded-only event (eventId 115) while root B's delta is still pending.
        controller1.handleFsEvents([
          createEvent('/watch-b/new-file.md', {
            eventId: '110',
            kind: 'file',
            action: 'created'
          })
        ])
        controller1.handleFsEvents([
          createEvent('/watch-b/.git/index', {
            eventId: '115',
            kind: 'file',
            action: 'modified'
          })
        ])
        expect(controller1.getPendingCount()).toBe(1)
        expect(checkpoint1?.lastEventId).toBe('105')

        // 3. stop() runs before the debounce flush discards pendingEvents: persisted checkpoint
        //    retains deferredMustScanRoots: ['/watch-a'] AND keeps lastEventId strictly before 110.
        await controller1.stop()
        expect(applyDeltaAsync1).not.toHaveBeenCalled()
        expect(checkpoint1?.deferredMustScanRoots).toEqual(['/watch-a'])
        expect(checkpoint1?.lastEventId).toBe('105')

        // 4. Fresh controller restarts from persisted checkpoint: replays from 105 (receiving 110)
        //    AND reconciles deferred root A.
        let checkpoint2: NativeFsCheckpointState | null = { ...checkpoint1! }
        let deliverReplay: ((events: NativeFsEventItem[]) => void) | null = null
        const watcherStart2 = vi.fn((_opts: unknown, cb: (events: NativeFsEventItem[]) => void) => {
          deliverReplay = cb
          return {
            replayingSinceWhen: true,
            checkpoint: { volumeUuid: 'vol-two-roots', currentEventId: '115' }
          }
        })
        const reconcileSubtrees2 = vi.fn<NonNullable<NativeFileArenaHandle['reconcileSubtrees']>>(
          async () => ({
            stats: createStats(),
            scannedCount: 2,
            mutatedCount: 2,
            newRecentFilePaths: [],
            settleCandidatePaths: []
          })
        )
        const controller2 = new NativeIndexFsEventsController({
          getArena: () =>
            ({
              applyDelta: vi.fn(() => createStats()),
              applyDeltaAsync: vi.fn(async () => createStats()),
              reconcileSubtrees: reconcileSubtrees2,
              hasPath: () => false
            }) as unknown as NativeFileArenaHandle,
          getActiveRoots: () => roots,
          getFilterOptions: () => buildNativeScanFilterOptions(roots),
          getCheckpoint: () => checkpoint2,
          setCheckpoint: (next) => {
            checkpoint2 = next
          },
          isPathAdmitted: (p) => roots.some((r) => p === r || p.startsWith(`${r}/`)),
          normalizePath: (p) => p,
          scanPolicy: new NativeScanPolicy({
            readdir: async () => [],
            readFile: async () => {
              throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
            }
          }),
          onDeltaApplied: vi.fn(),
          onReplayUnavailable: vi.fn(),
          createWatcher: () => ({
            start: watcherStart2 as never,
            stop: vi.fn(),
            isRunning: () => true
          }),
          logDebug: vi.fn(),
          logWarn: vi.fn(),
          lstat: async () => ({
            isSymbolicLink: () => false,
            isDirectory: () => false,
            size: 128,
            mtimeMs: Date.now()
          })
        })

        controller2.start(roots, true)
        expect(watcherStart2).toHaveBeenCalledWith(
          expect.objectContaining({ sinceEventId: '105' }),
          expect.any(Function)
        )
        deliverReplay!([
          createEvent('/watch-b/new-file.md', {
            eventId: '110',
            kind: 'file',
            action: 'created'
          })
        ])
        await controller2.flushPendingEvents()

        expect(reconcileSubtrees2).toHaveBeenCalledTimes(1)
        expect(reconcileSubtrees2.mock.calls[0]?.[0]).toEqual(['/watch-a'])
        expect(
          reconcileSubtrees2.mock.calls[0]?.[1]?.map((e) => path.join(e.dir, e.name))
        ).toContain('/watch-b/new-file.md')
        expect(checkpoint2?.deferredMustScanRoots).toBeUndefined()
        expect(checkpoint2?.lastEventId).toBe('110')
        await controller2.stop()
      } finally {
        vi.useRealTimers()
      }
    })

    it('advances cursor on idle skipped-only batches, holds it during in-flight batches, and never advances past failed or stopped batches', async () => {
      let checkpoint: NativeFsCheckpointState | null = {
        version: 1,
        watchRootsKey: '/watch',
        volumeUuid: 'vol-cursor',
        lastEventId: '18446744073709551600',
        updatedAt: 1_765_000_000_000
      }
      const lstatGate: { resolve: (() => void) | null } = { resolve: null }
      const waitForLstatGate = async (): Promise<() => void> => {
        while (!lstatGate.resolve) {
          await Promise.resolve()
        }
        const release = lstatGate.resolve
        lstatGate.resolve = null
        return release
      }
      let blockLstat = false
      let failApplyDelta = false
      let failReconcileSubtrees = false

      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta: vi.fn(() => createStats()),
            applyDeltaAsync: vi.fn(async () => {
              if (failApplyDelta) throw new Error('applyDelta boom')
              return createStats()
            }),
            reconcileSubtrees: vi.fn(async () => {
              if (failReconcileSubtrees) throw new Error('reconcile boom')
              return {
                stats: createStats(),
                scannedCount: 1,
                mutatedCount: 1,
                newRecentFilePaths: [],
                settleCandidatePaths: []
              }
            }),
            hasPath: () => false
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getCheckpoint: () => checkpoint,
        setCheckpoint: (next) => {
          checkpoint = next
        },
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
        lstat: async () => {
          if (blockLstat) {
            await new Promise<void>((resolve) => {
              lstatGate.resolve = resolve
            })
          }
          return {
            isSymbolicLink: () => false,
            isDirectory: () => false,
            size: 64,
            mtimeMs: 1_765_000_000_000
          }
        }
      })

      // 1. Idle skipped-only batch advances lastEventId immediately (with 64-bit unsigned comparison).
      controller.handleFsEvents([
        createEvent('/watch/.git/HEAD', {
          eventId: '18446744073709551605',
          kind: 'file',
          action: 'modified'
        })
      ])
      expect(checkpoint?.lastEventId).toBe('18446744073709551605')

      // 2. While a batch is in flight, skipped-only events do NOT leapfrog it; once the batch
      //    succeeds with empty pendingEvents, cursor catches up to the higher skipped eventId.
      blockLstat = true
      controller.handleFsEvents([
        createEvent('/watch/inflight.txt', {
          eventId: '18446744073709551610',
          kind: 'file',
          action: 'created'
        })
      ])
      const flushPromise = controller.flushPendingEvents()
      const releaseInFlightLstat = await waitForLstatGate()
      controller.handleFsEvents([
        createEvent('/watch/.git/objects/ab', {
          eventId: '18446744073709551612',
          kind: 'file',
          action: 'modified'
        })
      ])
      expect(checkpoint?.lastEventId).toBe('18446744073709551605')

      blockLstat = false
      releaseInFlightLstat()
      await flushPromise
      expect(checkpoint?.lastEventId).toBe('18446744073709551612')

      // 3. Failed reconcileSubtrees that re-queues the subtree does NOT advance lastEventId until retry succeeds.
      failReconcileSubtrees = true
      controller.handleFsEvents([
        createEvent('/watch/sub', {
          eventId: '18446744073709551613',
          kind: 'dir',
          action: 'must-scan'
        })
      ])
      await controller.flushPendingEvents()
      expect(controller.getPendingCount()).toBe(1)
      expect(checkpoint?.lastEventId).toBe('18446744073709551612')

      failReconcileSubtrees = false
      await controller.flushPendingEvents()
      expect(controller.getPendingCount()).toBe(0)
      expect(checkpoint?.lastEventId).toBe('18446744073709551613')

      // 4. Failed applyDeltaAsync does NOT advance lastEventId.
      failApplyDelta = true
      controller.handleFsEvents([
        createEvent('/watch/fail.txt', {
          eventId: '18446744073709551614',
          kind: 'file',
          action: 'created'
        })
      ])
      await expect(controller.flushPendingEvents()).rejects.toThrow('applyDelta boom')
      expect(checkpoint?.lastEventId).toBe('18446744073709551613')

      // 5. In-flight batch interrupted by stop() before applyDeltaAsync does NOT advance lastEventId.
      failApplyDelta = false
      blockLstat = true
      controller.handleFsEvents([
        createEvent('/watch/stopped.txt', {
          eventId: '18446744073709551615',
          kind: 'file',
          action: 'created'
        })
      ])
      const interruptedFlush = controller.flushPendingEvents()
      const releaseStoppedLstat = await waitForLstatGate()
      const stopPromise = controller.stop()
      releaseStoppedLstat()
      await Promise.all([interruptedFlush, stopPromise])
      expect(checkpoint?.lastEventId).toBe('18446744073709551613')
    })

    it('preserves POSIX directory names containing backslashes when collapsing deep storm paths', () => {
      if (path.sep !== '/') return
      expect(
        collapseSubtreesToDepthOneChildren(
          ['/watch/team\\archive/sub', '/watch/team\\archive/other/deep'],
          ['/watch']
        )
      ).toEqual(['/watch/team\\archive'])
    })

    it('preserves newer mid-reconcile watch-root must-scans across both native reconcile and JS fallback scans', async () => {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(1_765_000_000_000)

        // Case A: Native reconcileSubtrees in flight when a newer must-scan arrives for the same root.
        let checkpointNative: NativeFsCheckpointState | null = {
          version: 1,
          watchRootsKey: '/watch',
          volumeUuid: 'vol-mid-reconcile',
          lastEventId: '100',
          updatedAt: Date.now()
        }
        const reconcileGate: { resolve: (() => void) | null } = { resolve: null }
        let reconcileCalls = 0
        const reconcileSubtrees = vi.fn<NonNullable<NativeFileArenaHandle['reconcileSubtrees']>>(
          async () => {
            reconcileCalls += 1
            if (reconcileCalls === 1) {
              await new Promise<void>((resolve) => {
                reconcileGate.resolve = resolve
              })
            }
            return {
              stats: createStats(),
              scannedCount: 1,
              mutatedCount: 1,
              newRecentFilePaths: [],
              settleCandidatePaths: []
            }
          }
        )
        const controllerNative = new NativeIndexFsEventsController({
          getArena: () =>
            ({
              applyDelta: vi.fn(() => createStats()),
              reconcileSubtrees,
              hasPath: () => false
            }) as unknown as NativeFileArenaHandle,
          getActiveRoots: () => ['/watch'],
          getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
          getCheckpoint: () => checkpointNative,
          setCheckpoint: (next) => {
            checkpointNative = next
          },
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
          rootMustScanCooldownMs: 10_000,
          logDebug: vi.fn(),
          logWarn: vi.fn(),
          lstat: async () => ({
            isSymbolicLink: () => false,
            isDirectory: () => true,
            mtimeMs: Date.now()
          })
        })

        controllerNative.handleFsEvents([
          createEvent('/watch', { eventId: '105', kind: 'dir', action: 'must-scan' })
        ])
        const firstFlush = controllerNative.flushPendingEvents()
        for (let i = 0; i < 50 && !reconcileGate.resolve; i += 1) {
          await Promise.resolve()
        }
        expect(reconcileGate.resolve).toBeTypeOf('function')

        // Newer watch-root must-scan arrives AFTER reconcileSubtrees started.
        controllerNative.handleFsEvents([
          createEvent('/watch', { eventId: '110', kind: 'dir', action: 'must-scan' })
        ])

        // Finish the older scan: must NOT clear the newer mid-scan root invalidation.
        reconcileGate.resolve!()
        await firstFlush
        expect(checkpointNative?.deferredMustScanRoots).toEqual(['/watch'])
        expect(controllerNative.getPendingCount()).toBe(1)

        // Flushing the newer must-scan during cooldown defers it and preserves checkpoint state.
        await controllerNative.flushPendingEvents()
        expect(controllerNative.getDeferredRootCount()).toBe(1)
        expect(checkpointNative?.deferredMustScanRoots).toEqual(['/watch'])

        // Crossing cooldown reconciles the newer invalidation and clears checkpoint cleanly.
        await vi.advanceTimersByTimeAsync(10_000)
        expect(reconcileCalls).toBe(2)
        expect(controllerNative.getDeferredRootCount()).toBe(0)
        expect(checkpointNative?.deferredMustScanRoots).toBeUndefined()
        await controllerNative.stop()

        // Case B: JS fallback scanBulk in flight when a newer must-scan arrives for the same root.
        let checkpointFallback: NativeFsCheckpointState | null = {
          version: 1,
          watchRootsKey: '/watch',
          volumeUuid: 'vol-mid-fallback',
          lastEventId: '200',
          updatedAt: Date.now()
        }
        const fallbackGate: { resolve: (() => void) | null } = { resolve: null }
        let fallbackCalls = 0
        const controllerFallback = new NativeIndexFsEventsController({
          getArena: () =>
            ({
              applyDelta: vi.fn(() => createStats()),
              applyDeltaAsync: vi.fn(async () => createStats()),
              hasPath: () => false
            }) as unknown as NativeFileArenaHandle,
          getActiveRoots: () => ['/watch'],
          getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
          getCheckpoint: () => checkpointFallback,
          setCheckpoint: (next) => {
            checkpointFallback = next
          },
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
          rootMustScanCooldownMs: 10_000,
          scanBulk: async () => {
            fallbackCalls += 1
            if (fallbackCalls === 1) {
              await new Promise<void>((resolve) => {
                fallbackGate.resolve = resolve
              })
            }
            return {
              entries: [],
              fileCount: 0,
              dirCount: 0,
              skippedCount: 0,
              errorCount: 0,
              durationMs: 1,
              backend: 'test'
            }
          },
          logDebug: vi.fn(),
          logWarn: vi.fn()
        })

        controllerFallback.handleFsEvents([
          createEvent('/watch', { eventId: '205', kind: 'dir', action: 'must-scan' })
        ])
        const fallbackFlush = controllerFallback.flushPendingEvents()
        for (let i = 0; i < 50 && !fallbackGate.resolve; i += 1) {
          await Promise.resolve()
        }
        expect(fallbackGate.resolve).toBeTypeOf('function')

        controllerFallback.handleFsEvents([
          createEvent('/watch', { eventId: '210', kind: 'dir', action: 'must-scan' })
        ])
        fallbackGate.resolve!()
        await fallbackFlush

        expect(checkpointFallback?.deferredMustScanRoots).toEqual(['/watch'])
        await controllerFallback.stop()
        expect(checkpointFallback?.deferredMustScanRoots).toEqual(['/watch'])
      } finally {
        vi.useRealTimers()
      }
    })

    it('catches rejections from deferred cooldown root flushes, retries with bounded backoff, and stops cleanly on stop()', async () => {
      vi.useFakeTimers()
      const unhandledRejections: unknown[] = []
      const onUnhandledRejection = (reason: unknown) => {
        unhandledRejections.push(reason)
      }
      process.on('unhandledRejection', onUnhandledRejection)
      try {
        vi.setSystemTime(1_765_000_000_000)

        // Case A: applyDeltaAsync rejects twice during deferred cooldown flush, then succeeds on retry #2.
        let checkpoint: NativeFsCheckpointState | null = {
          version: 1,
          watchRootsKey: '/watch',
          volumeUuid: 'vol-retry',
          lastEventId: '100',
          updatedAt: Date.now()
        }
        let applyCalls = 0
        const logWarn = vi.fn()
        const controller = new NativeIndexFsEventsController({
          getArena: () =>
            ({
              applyDelta: vi.fn(() => createStats()),
              applyDeltaAsync: vi.fn(async () => {
                applyCalls += 1
                if (applyCalls <= 2) {
                  throw new Error(`delta failure #${applyCalls}`)
                }
                return createStats()
              }),
              hasPath: () => false
            }) as unknown as NativeFileArenaHandle,
          getActiveRoots: () => ['/watch'],
          getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
          getCheckpoint: () => checkpoint,
          setCheckpoint: (next) => {
            checkpoint = next
          },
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
          rootMustScanCooldownMs: 10_000,
          deferredRootRetryBaseMs: 2_000,
          deferredRootMaxRetries: 3,
          scanBulk: async () => ({
            entries: [],
            fileCount: 0,
            dirCount: 0,
            skippedCount: 0,
            errorCount: 0,
            durationMs: 1,
            backend: 'test'
          }),
          logDebug: vi.fn(),
          logWarn
        })

        controller.recordRootScanCompleted(['/watch'])
        vi.advanceTimersByTime(1_000)
        controller.handleFsEvents([
          createEvent('/watch', { eventId: '105', kind: 'dir', action: 'must-scan' })
        ])
        await controller.flushPendingEvents()
        expect(controller.getDeferredRootCount()).toBe(1)

        // Cooldown expires -> attempt #1 fails -> re-queued at 2_000ms backoff without unhandled rejection.
        await vi.advanceTimersByTimeAsync(9_000)
        expect(applyCalls).toBe(1)
        expect(controller.getDeferredRootCount()).toBe(1)
        expect(checkpoint?.deferredMustScanRoots).toEqual(['/watch'])
        expect(logWarn).toHaveBeenLastCalledWith(
          expect.stringContaining('scheduling bounded retry'),
          expect.any(Error),
          expect.objectContaining({ dir: '/watch', attempt: 1, maxRetries: 3, delayMs: 2_000 })
        )

        // Retry #1 fails -> re-queued at 4_000ms backoff.
        await vi.advanceTimersByTimeAsync(2_000)
        expect(applyCalls).toBe(2)
        expect(controller.getDeferredRootCount()).toBe(1)
        expect(logWarn).toHaveBeenLastCalledWith(
          expect.stringContaining('scheduling bounded retry'),
          expect.any(Error),
          expect.objectContaining({ dir: '/watch', attempt: 2, maxRetries: 3, delayMs: 4_000 })
        )

        // Before 4_000ms elapses, retry #2 has not fired yet.
        await vi.advanceTimersByTimeAsync(3_999)
        expect(applyCalls).toBe(2)

        // Crossing 4_000ms succeeds cleanly and clears deferred state.
        await vi.advanceTimersByTimeAsync(1)
        expect(applyCalls).toBe(3)
        expect(controller.getDeferredRootCount()).toBe(0)
        expect(checkpoint?.deferredMustScanRoots).toBeUndefined()
        expect(vi.getTimerCount()).toBe(0)
        await controller.stop()

        // Case B: Persistent failures cap at deferredRootMaxRetries and preserve checkpoint for recovery.
        let exhaustedCheckpoint: NativeFsCheckpointState | null = {
          version: 1,
          watchRootsKey: '/watch',
          volumeUuid: 'vol-exhausted',
          lastEventId: '200',
          updatedAt: Date.now()
        }
        let exhaustedCalls = 0
        const exhaustedWarn = vi.fn()
        const exhaustedController = new NativeIndexFsEventsController({
          getArena: () =>
            ({
              applyDelta: vi.fn(() => createStats()),
              applyDeltaAsync: vi.fn(async () => {
                exhaustedCalls += 1
                throw new Error('persistent delta error')
              }),
              hasPath: () => false
            }) as unknown as NativeFileArenaHandle,
          getActiveRoots: () => ['/watch'],
          getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
          getCheckpoint: () => exhaustedCheckpoint,
          setCheckpoint: (next) => {
            exhaustedCheckpoint = next
          },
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
          rootMustScanCooldownMs: 5_000,
          deferredRootRetryBaseMs: 2_000,
          deferredRootMaxRetries: 2,
          scanBulk: async () => ({
            entries: [],
            fileCount: 0,
            dirCount: 0,
            skippedCount: 0,
            errorCount: 0,
            durationMs: 1,
            backend: 'test'
          }),
          logDebug: vi.fn(),
          logWarn: exhaustedWarn
        })

        exhaustedController.recordRootScanCompleted(['/watch'])
        vi.advanceTimersByTime(1_000)
        exhaustedController.handleFsEvents([
          createEvent('/watch', { eventId: '205', kind: 'dir', action: 'must-scan' })
        ])
        await exhaustedController.flushPendingEvents()

        await vi.advanceTimersByTimeAsync(4_000) // initial fail -> retry 1 @ 2_000ms
        await vi.advanceTimersByTimeAsync(2_000) // retry 1 fail -> retry 2 @ 4_000ms
        await vi.advanceTimersByTimeAsync(4_000) // retry 2 fail -> exhausted
        expect(exhaustedCalls).toBe(3)
        expect(exhaustedController.getDeferredRootCount()).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
        expect(exhaustedCheckpoint?.deferredMustScanRoots).toEqual(['/watch'])
        expect(exhaustedWarn).toHaveBeenLastCalledWith(
          expect.stringContaining('exhausted retry attempts'),
          expect.any(Error),
          expect.objectContaining({ dir: '/watch', attempts: 3, maxRetries: 2 })
        )
        await exhaustedController.stop()

        // Case C: Stopping mid-flight suppresses re-queueing on rejection.
        let stopCheckpoint: NativeFsCheckpointState | null = {
          version: 1,
          watchRootsKey: '/watch',
          volumeUuid: 'vol-stop',
          lastEventId: '300',
          updatedAt: Date.now()
        }
        const deltaRejectGate: { reject: ((err: Error) => void) | null } = { reject: null }
        const stopWarn = vi.fn()
        const stopController = new NativeIndexFsEventsController({
          getArena: () =>
            ({
              applyDelta: vi.fn(() => createStats()),
              applyDeltaAsync: vi.fn(
                () =>
                  new Promise<NativeArenaIndexStats>((_resolve, reject) => {
                    deltaRejectGate.reject = reject
                  })
              ),
              hasPath: () => false
            }) as unknown as NativeFileArenaHandle,
          getActiveRoots: () => ['/watch'],
          getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
          getCheckpoint: () => stopCheckpoint,
          setCheckpoint: (next) => {
            stopCheckpoint = next
          },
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
          rootMustScanCooldownMs: 5_000,
          deferredRootRetryBaseMs: 1_000,
          scanBulk: async () => ({
            entries: [],
            fileCount: 0,
            dirCount: 0,
            skippedCount: 0,
            errorCount: 0,
            durationMs: 1,
            backend: 'test'
          }),
          logDebug: vi.fn(),
          logWarn: stopWarn
        })

        stopController.recordRootScanCompleted(['/watch'])
        vi.advanceTimersByTime(1_000)
        stopController.handleFsEvents([
          createEvent('/watch', { eventId: '305', kind: 'dir', action: 'must-scan' })
        ])
        await stopController.flushPendingEvents()

        await vi.advanceTimersByTimeAsync(4_000)
        for (let i = 0; i < 50 && !deltaRejectGate.reject; i += 1) {
          await Promise.resolve()
        }
        expect(deltaRejectGate.reject).toBeTypeOf('function')

        const stopPromise = stopController.stop()
        deltaRejectGate.reject!(new Error('aborted during stop'))
        await stopPromise

        expect(stopController.getDeferredRootCount()).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
        expect(stopWarn).not.toHaveBeenCalled()
        expect(stopCheckpoint?.deferredMustScanRoots).toEqual(['/watch'])
        expect(unhandledRejections).toEqual([])
      } finally {
        process.off('unhandledRejection', onUnhandledRejection)
        vi.useRealTimers()
      }
    })

    it('attributes JS fallback scanBulk errors per root, preserves errored existing roots, and still removes absent dirs', async () => {
      const roots = ['/watch-ok', '/watch-err']
      let checkpoint: NativeFsCheckpointState | null = {
        version: 1,
        watchRootsKey: roots.join('|'),
        volumeUuid: 'vol-fallback-err',
        lastEventId: '100',
        updatedAt: 1_765_000_000_000,
        deferredMustScanRoots: ['/watch-ok', '/watch-err']
      }
      const applyDeltaAsync = vi.fn<NonNullable<NativeFileArenaHandle['applyDeltaAsync']>>(
        async () => createStats()
      )
      const logWarn = vi.fn()
      const scanBulk = vi.fn(async (dirs: string[]): Promise<NativeBulkScanResult> => {
        if (dirs.length > 1) {
          return {
            entries: [
              { dir: '/watch-ok', name: 'fresh.md', isDir: false, mtimeSec: 1_700_000_000 },
              { dir: '/watch-err', name: 'partial.md', isDir: false, mtimeSec: 1_700_000_000 }
            ],
            fileCount: 2,
            dirCount: 0,
            skippedCount: 0,
            errorCount: 1,
            durationMs: 1,
            backend: 'test'
          }
        }
        if (dirs[0] === '/watch-ok') {
          return {
            entries: [
              { dir: '/watch-ok', name: 'fresh.md', isDir: false, mtimeSec: 1_700_000_000 }
            ],
            fileCount: 1,
            dirCount: 0,
            skippedCount: 0,
            errorCount: 0,
            durationMs: 1,
            backend: 'test'
          }
        }
        return {
          entries: [
            { dir: '/watch-err', name: 'partial.md', isDir: false, mtimeSec: 1_700_000_000 }
          ],
          fileCount: 1,
          dirCount: 0,
          skippedCount: 0,
          errorCount: 1,
          durationMs: 1,
          backend: 'test'
        }
      })

      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta: vi.fn(() => createStats()),
            applyDeltaAsync,
            hasPath: () => false
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => roots,
        getFilterOptions: () => buildNativeScanFilterOptions(roots),
        getCheckpoint: () => checkpoint,
        setCheckpoint: (next) => {
          checkpoint = next
        },
        isPathAdmitted: (p) => roots.some((r) => p === r || p.startsWith(`${r}/`)),
        normalizePath: (p) => p,
        scanPolicy: new NativeScanPolicy({
          readdir: async () => [],
          readFile: async () => {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
        }),
        onDeltaApplied: vi.fn(),
        onReplayUnavailable: vi.fn(),
        scanBulk,
        lstat: async (target) => {
          if (target === '/watch-ok/deleted-sub') {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
          return {
            isSymbolicLink: () => false,
            isDirectory: () => true,
            mtimeMs: 1_700_000_000_000
          }
        },
        logDebug: vi.fn(),
        logWarn
      })

      // 1. Multi-root fallback scan where /watch-ok succeeds and existing /watch-err reports errorCount: 1.
      controller.start(roots, false)
      controller.handleFsEvents([
        createEvent('/watch-ok', { eventId: '105', kind: 'dir', action: 'must-scan' }),
        createEvent('/watch-err', { eventId: '106', kind: 'dir', action: 'must-scan' })
      ])
      await controller.flushPendingEvents()

      expect(scanBulk).toHaveBeenCalledTimes(3)
      expect(applyDeltaAsync).toHaveBeenCalledTimes(1)
      const [upserts, _removedPaths, removedPrefixes] = applyDeltaAsync.mock.calls[0]!
      expect(removedPrefixes).toEqual(['/watch-ok'])
      expect(upserts.map((entry) => path.join(entry.dir, entry.name))).toEqual([
        '/watch-ok/fresh.md'
      ])
      // Only /watch-ok was acknowledged; /watch-err stays pending in checkpoint and cursor holds.
      expect(checkpoint?.deferredMustScanRoots).toEqual(['/watch-err'])
      expect(checkpoint?.lastEventId).toBe('100')
      expect(logWarn).toHaveBeenCalledWith(
        expect.stringContaining('preserving indexed entries for recovery'),
        undefined,
        expect.objectContaining({ dir: '/watch-err', errorCount: 1 })
      )

      // 2. Single existing root with errorCount > 0 does not wipe its indexed prefix at all.
      applyDeltaAsync.mockClear()
      controller.handleFsEvents([
        createEvent('/watch-err', { eventId: '108', kind: 'dir', action: 'must-scan' })
      ])
      await controller.flushPendingEvents()
      expect(applyDeltaAsync).not.toHaveBeenCalled()
      expect(checkpoint?.deferredMustScanRoots).toEqual(['/watch-err'])
      expect(checkpoint?.lastEventId).toBe('100')

      // 3. A directory that genuinely no longer exists on disk (ENOENT) is still removed via removedPrefixes.
      applyDeltaAsync.mockClear()
      controller.handleFsEvents([
        createEvent('/watch-ok/deleted-sub', { eventId: '112', kind: 'dir', action: 'must-scan' })
      ])
      await controller.flushPendingEvents()
      expect(applyDeltaAsync).toHaveBeenCalledTimes(1)
      expect(applyDeltaAsync.mock.calls[0]?.[2]).toEqual(['/watch-ok/deleted-sub'])
      expect(checkpoint?.lastEventId).toBe('112')
      expect(checkpoint?.deferredMustScanRoots).toEqual(['/watch-err'])
      await controller.stop()
    })
  })

  describe('Delta WAL handoff and FSEvents overflow recovery', () => {
    it('passes walSnapshotPath to reconcileSubtrees, sets walAppended, and attaches deltaPayload on applyDeltaAsync', async () => {
      const applyDeltaAsync = vi.fn<NonNullable<NativeFileArenaHandle['applyDeltaAsync']>>(
        async () => createStats()
      )
      const reconcileSubtrees = vi.fn(async () => ({
        stats: { ...createStats(), activeCount: 10 },
        scannedCount: 10,
        mutatedCount: 3,
        newRecentFilePaths: [],
        settleCandidatePaths: []
      }))
      const onDeltaApplied = vi.fn()
      const persistenceRuns: string[] = []

      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta: () => createStats(),
            applyDeltaAsync,
            reconcileSubtrees,
            hasPath: () => false
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getCheckpoint: () => null,
        setCheckpoint: vi.fn(),
        getWalSnapshotPath: () => '/tmp/storage/file-index.arena.bin',
        runExclusivePersistence: async (fn) => {
          persistenceRuns.push('begin')
          const out = await fn()
          persistenceRuns.push('end')
          return out
        },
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
          mtimeMs: 1_700_000_000_000
        })
      })

      // 1. Subtree reconcile passes walSnapshotPath under exclusive persistence and marks walAppended=true.
      controller.handleFsEvents([createEvent('/watch/sub', { kind: 'dir', action: 'must-scan' })])
      await controller.flushPendingEvents()

      expect(reconcileSubtrees).toHaveBeenCalledWith(
        ['/watch/sub'],
        [],
        [],
        [],
        expect.objectContaining({
          walSnapshotPath: '/tmp/storage/file-index.arena.bin'
        })
      )
      expect(persistenceRuns).toEqual(['begin', 'end'])
      expect(onDeltaApplied).toHaveBeenLastCalledWith(
        expect.objectContaining({
          walAppended: true
        })
      )

      // 2. Incremental applyDeltaAsync emits deltaPayload so the service appends to Delta WAL.
      controller.handleFsEvents([createEvent('/watch/docs/readme.md', { action: 'modified' })])
      await controller.flushPendingEvents()

      expect(applyDeltaAsync).toHaveBeenCalledTimes(1)
      expect(onDeltaApplied).toHaveBeenLastCalledWith(
        expect.objectContaining({
          walAppended: false,
          deltaPayload: expect.objectContaining({
            upserts: [expect.objectContaining({ dir: '/watch/docs', name: 'readme.md' })]
          })
        })
      )
    })

    it('runs applyDeltaAsync and appendDeltaWal atomically inside a single runExclusivePersistence turn', async () => {
      const order: string[] = []
      const applyDeltaAsync = vi.fn(async () => {
        order.push('applyDeltaAsync')
        return createStats()
      })
      const appendDeltaWal = vi.fn(async () => {
        order.push('appendDeltaWal')
        return {
          walBytes: 256,
          frameCount: 1,
          totalOps: 1,
          snapshotBytes: 1024,
          needsCompaction: true
        }
      })
      const onDeltaApplied = vi.fn()

      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta: () => createStats(),
            applyDeltaAsync,
            appendDeltaWal,
            hasPath: () => false
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getCheckpoint: () => null,
        setCheckpoint: vi.fn(),
        getWalSnapshotPath: () => '/tmp/storage/file-index.arena.bin',
        runExclusivePersistence: async (fn) => {
          order.push('exclusive:enter')
          const out = await fn()
          order.push('exclusive:exit')
          return out
        },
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
          mtimeMs: 1_700_000_000_000
        })
      })

      controller.handleFsEvents([createEvent('/watch/docs/inline-wal.md', { action: 'modified' })])
      await controller.flushPendingEvents()

      expect(order).toEqual([
        'exclusive:enter',
        'applyDeltaAsync',
        'appendDeltaWal',
        'exclusive:exit'
      ])
      expect(onDeltaApplied).toHaveBeenCalledWith(
        expect.objectContaining({
          walAppended: true,
          walStats: expect.objectContaining({ needsCompaction: true })
        })
      )
      expect(onDeltaApplied.mock.calls[0]?.[0]?.deltaPayload).toBeUndefined()
    })

    it('recovers from Rust FSEvents dropped-event counter and FLAG_USER_DROPPED via bounded subtree catch-up', async () => {
      let dropped = 42
      const takeDroppedEventCount = vi.fn(() => {
        const current = dropped
        dropped = 0
        return current
      })
      const reconcileSubtrees = vi.fn(async () => ({
        stats: { ...createStats(), activeCount: 5 },
        scannedCount: 5,
        mutatedCount: 2,
        newRecentFilePaths: [],
        settleCandidatePaths: []
      }))
      const logWarn = vi.fn()
      let watcherCallback: ((events: NativeFsEventItem[]) => void) | null = null

      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta: () => createStats(),
            applyDeltaAsync: async () => createStats(),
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
        onDeltaApplied: vi.fn(),
        onReplayUnavailable: vi.fn(),
        logDebug: vi.fn(),
        logWarn,
        createWatcher: () => ({
          start: (_opts, cb) => {
            watcherCallback = cb
            return {
              replayingSinceWhen: false,
              checkpoint: { supported: true, volumeUuid: 'vol-overflow', currentEventId: '10' }
            }
          },
          stop: vi.fn(),
          isRunning: () => true,
          takeDroppedEventCount
        }),
        lstat: async () => ({
          isSymbolicLink: () => false,
          isDirectory: () => true,
          mtimeMs: 1_700_000_000_000
        })
      })

      controller.start(['/watch'], true)
      expect(watcherCallback).toBeTypeOf('function')

      // Simulate overflow signal: Rust reports 42 dropped events alongside a synthetic FLAG_USER_DROPPED event.
      watcherCallback!([
        createEvent('/watch/hot', {
          eventId: '15',
          kind: 'dir',
          action: 'must-scan',
          flags: NATIVE_FSEVENTS_FLAG_USER_DROPPED
        })
      ])
      await controller.flushPendingEvents()

      expect(takeDroppedEventCount).toHaveBeenCalled()
      expect(reconcileSubtrees).toHaveBeenCalledTimes(1)
      expect(logWarn).toHaveBeenCalledWith(
        expect.stringContaining('dropped events'),
        undefined,
        expect.objectContaining({ newlyDropped: 42, totalDroppedEvents: 42 })
      )
      await controller.stop()
    })

    it('holds back FSEvents checkpoint and marks dirty when reconcileSubtrees reports persisted: false', async () => {
      let checkpoint: NativeFsCheckpointState = {
        version: 1,
        watchRootsKey: '/watch',
        volumeUuid: 'vol-persist-fail',
        lastEventId: '100',
        updatedAt: 1_700_000_000_000
      }
      const onDeltaApplied = vi.fn()
      const logWarn = vi.fn()
      const reconcileSubtrees = vi.fn(async () => ({
        stats: { ...createStats(), activeCount: 51 },
        scannedCount: 1,
        mutatedCount: 1,
        newRecentFilePaths: [],
        settleCandidatePaths: [],
        walAppended: false,
        persisted: false,
        persistError: 'EACCES: read-only snapshot path'
      }))

      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta: vi.fn(() => createStats()),
            reconcileSubtrees,
            hasPath: () => false
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => ['/watch'],
        getFilterOptions: () => buildNativeScanFilterOptions(['/watch']),
        getWalSnapshotPath: () => '/readonly/arena.tuffidx4',
        getCheckpoint: () => checkpoint,
        setCheckpoint: (next) => {
          checkpoint = next
        },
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
        logWarn,
        lstat: async () => ({
          isSymbolicLink: () => false,
          isDirectory: () => true,
          mtimeMs: 1_700_000_000_000
        })
      })

      controller.handleFsEvents([
        createEvent('/watch/sub', {
          eventId: '150',
          kind: 'dir',
          action: 'must-scan'
        })
      ])
      await controller.flushPendingEvents()

      // Checkpoint MUST stay at 100 (NOT advance to 150) when WAL write failed!
      expect(checkpoint.lastEventId).toBe('100')
      expect(onDeltaApplied).toHaveBeenCalledWith(
        expect.objectContaining({
          mutated: true
        })
      )
      expect(onDeltaApplied.mock.calls[0]?.[0]?.walAppended).toBeUndefined()
      expect(logWarn).toHaveBeenCalledWith(
        expect.stringContaining('checkpoint held back'),
        'EACCES: read-only snapshot path',
        expect.any(Object)
      )
    })

    it('preserves real path casing under macOS case-folding normalizePath, heals legacy lowercased arena entries, and tracks fresh downloads with old server mtime', async () => {
      const now = 1_765_000_000_000
      const oldServerMtimeMs = now - 60 * 24 * 60 * 60 * 1000 // 60 days old HTTP Last-Modified
      const root = '/Users/DevUser'
      const screenshotPath = '/Users/DevUser/Pictures/PixPinAutoSave/PixPin_2026-12-19.png'
      const legacyLowerScreenshot = screenshotPath.toLowerCase()
      const downloadPath = '/Users/DevUser/Downloads/Q4_Report.pdf'
      const tempCrdownload = '/Users/DevUser/Downloads/Q4_Report.pdf.crdownload'
      const indexedPaths = new Set<string>([legacyLowerScreenshot])

      const applyDeltaAsync = vi.fn(
        async (
          upserts: Array<{ dir: string; name: string; size?: number; ctimeSec?: number }>,
          removedPaths: string[]
        ) => {
          for (const removed of removedPaths) indexedPaths.delete(removed)
          for (const entry of upserts) indexedPaths.add(path.join(entry.dir, entry.name))
          return createStats()
        }
      )
      const onDeltaApplied = vi.fn()
      const caseFoldingNormalize = (p: string) => p.toLowerCase()

      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta: vi.fn(() => createStats()),
            applyDeltaAsync,
            hasPath: (p: string) => indexedPaths.has(p)
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => [root],
        getFilterOptions: () => buildNativeScanFilterOptions([root]),
        getCheckpoint: () => null,
        setCheckpoint: vi.fn(),
        isPathAdmitted: (p) => caseFoldingNormalize(p).startsWith(caseFoldingNormalize(root)),
        normalizePath: caseFoldingNormalize,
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
        now: () => now,
        lstat: async (target) => {
          if (target === tempCrdownload) {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
          if (target === downloadPath) {
            return {
              isSymbolicLink: () => false,
              isDirectory: () => false,
              size: 409_600,
              mtimeMs: oldServerMtimeMs,
              birthtimeMs: now - 1_500,
              ctimeMs: now - 1_500
            }
          }
          return {
            isSymbolicLink: () => false,
            isDirectory: () => false,
            size: 102_859,
            mtimeMs: now - 500,
            birthtimeMs: now - 500,
            ctimeMs: now - 500
          }
        }
      })

      controller.handleFsEvents([
        createEvent(screenshotPath, { eventId: '201', kind: 'file', action: 'created' }),
        createEvent(tempCrdownload, { eventId: '202', kind: 'file', action: 'renamed' }),
        createEvent(downloadPath, { eventId: '203', kind: 'file', action: 'renamed' })
      ])
      await controller.flushPendingEvents()

      expect(applyDeltaAsync).toHaveBeenCalledTimes(1)
      const [upserts, removedPaths] = applyDeltaAsync.mock.calls[0]!
      expect(upserts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            dir: '/Users/DevUser/Pictures/PixPinAutoSave',
            name: 'PixPin_2026-12-19.png',
            size: 102_859
          }),
          expect.objectContaining({
            dir: '/Users/DevUser/Downloads',
            name: 'Q4_Report.pdf',
            size: 409_600
          })
        ])
      )
      // Legacy lowercased duplicate is cleaned up alongside the finished .crdownload temp file.
      expect(removedPaths).toContain(legacyLowerScreenshot)
      expect(removedPaths).toContain(tempCrdownload)
      expect(indexedPaths.has(screenshotPath)).toBe(true)
      expect(indexedPaths.has(legacyLowerScreenshot)).toBe(false)
      expect(indexedPaths.has(downloadPath)).toBe(true)

      expect(onDeltaApplied).toHaveBeenCalledWith(
        expect.objectContaining({
          hasFreshRecommendableFile: true
        })
      )

      // Both the fresh screenshot and the downloaded PDF with 60-day-old server mtime are
      // tracked in real-cased live observed recent files, ordered newest birthtime first.
      const observed = controller.getRecentObservedFiles()
      expect(observed.map((entry) => entry.path)).toEqual([screenshotPath, downloadPath])

      // Depth-1 collapse also preserves original casing when normalizePath folds case.
      expect(
        collapseSubtreesToDepthOneChildren(
          ['/Users/DevUser/Workspace/Projects/App/src'],
          [root],
          caseFoldingNormalize
        )
      ).toEqual(['/Users/DevUser/Workspace'])
    })

    it('removes both real-cased and legacy lowercased directory prefixes on deletion and fallback subtree replacement', async () => {
      const now = 1_765_000_000_000
      const root = '/Users/DevUser'
      const deletedDir = '/Users/DevUser/RemovedFolder'
      const fallbackDir = '/Users/DevUser/FallbackFolder'
      const caseFoldingNormalize = (p: string) => p.toLowerCase()
      const applyDeltaAsync = vi.fn<NonNullable<NativeFileArenaHandle['applyDeltaAsync']>>(
        async () => createStats()
      )
      const onDeltaApplied = vi.fn()

      const controller = new NativeIndexFsEventsController({
        getArena: () =>
          ({
            applyDelta: vi.fn(() => createStats()),
            applyDeltaAsync,
            hasPath: () => false
          }) as unknown as NativeFileArenaHandle,
        getActiveRoots: () => [root],
        getFilterOptions: () => buildNativeScanFilterOptions([root]),
        getCheckpoint: () => null,
        setCheckpoint: vi.fn(),
        isPathAdmitted: (p) => caseFoldingNormalize(p).startsWith(caseFoldingNormalize(root)),
        normalizePath: caseFoldingNormalize,
        scanPolicy: new NativeScanPolicy({
          readdir: async () => [],
          readFile: async () => {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
        }),
        scanBulk: async (dirs) => ({
          entries: dirs.map((dir) => ({
            dir,
            name: 'Fresh.md',
            isDir: false,
            mtimeSec: Math.floor(now / 1000)
          })),
          fileCount: dirs.length,
          dirCount: 0,
          skippedCount: 0,
          errorCount: 0,
          durationMs: 1,
          backend: 'test'
        }),
        onDeltaApplied,
        onReplayUnavailable: vi.fn(),
        logDebug: vi.fn(),
        logWarn: vi.fn(),
        now: () => now,
        lstat: async (target) => {
          if (target === deletedDir) {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
          return {
            isSymbolicLink: () => false,
            isDirectory: () => true,
            size: 0,
            mtimeMs: now,
            birthtimeMs: now,
            ctimeMs: now
          }
        }
      })

      controller.handleFsEvents([
        createEvent(deletedDir, { eventId: '301', kind: 'dir', action: 'removed' }),
        createEvent(fallbackDir, { eventId: '302', kind: 'dir', action: 'must-scan' })
      ])
      await controller.flushPendingEvents()

      expect(applyDeltaAsync).toHaveBeenCalledTimes(1)
      const [, , removedPrefixes] = applyDeltaAsync.mock.calls[0]!
      expect(removedPrefixes).toContain(deletedDir)
      expect(removedPrefixes).toContain(deletedDir.toLowerCase())
      expect(removedPrefixes).toContain(fallbackDir)
      expect(removedPrefixes).toContain(fallbackDir.toLowerCase())
      // Fallback delta WAL payload also includes expanded legacy prefixes, while summary counts logical roots.
      expect(onDeltaApplied).toHaveBeenCalledWith(
        expect.objectContaining({
          removedPrefixes: 2,
          deltaPayload: expect.objectContaining({
            removedPrefixes: expect.arrayContaining([
              deletedDir,
              deletedDir.toLowerCase(),
              fallbackDir,
              fallbackDir.toLowerCase()
            ])
          })
        })
      )
    })
  })
})
