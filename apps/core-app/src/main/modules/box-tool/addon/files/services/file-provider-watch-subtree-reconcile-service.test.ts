import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { IndexedSourceRoot } from '@talex-touch/utils/search'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileScanRunStats } from '../workers/file-scan-worker-client'
import {
  FileProviderWatchSubtreeReconcileService,
  type FileProviderWatchSubtreeReconcileDeps
} from './file-provider-watch-subtree-reconcile-service'
import { FILE_WATCH_SUBTREE_ROOT_COOLDOWN_MS } from './file-watch-subtree-service'

const SHOT = 'shot.png'

const root = (scope: string): IndexedSourceRoot => ({
  sourceId: 'file-provider',
  path: scope,
  permissionState: 'granted'
})

function readFailure(code: string): Error {
  return Object.assign(new Error(`${code}:fixture`), { code })
}

describe('watched subtree reconcile against the search index reader', () => {
  let parent: string

  beforeEach(async () => {
    parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'subtree-reconcile-')))
  })

  afterEach(async () => {
    await fs.rm(parent, { recursive: true, force: true })
  })

  async function makeScope(name: string): Promise<string> {
    const scope = path.join(parent, name)
    await fs.mkdir(scope)
    return scope
  }

  function createHarness(
    reads: {
      bound?: (scope: string) => Promise<{ highWaterMark: number; small: boolean }>
      page?: (scope: string, small: boolean) => Promise<unknown[]>
    } = {},
    overrides: Partial<FileProviderWatchSubtreeReconcileDeps> = {}
  ) {
    const unsupported = (): never => {
      throw new Error('unsupported in this test')
    }
    const readFileSubtreeBound = vi.fn(
      async (scope: string, _signal?: AbortSignal) =>
        await (reads.bound?.(scope) ?? Promise.resolve({ highWaterMark: 0, small: true }))
    )
    const readFileSubtreePage = vi.fn(
      async (
        scope: string,
        small: boolean,
        _afterId: number,
        _throughId: number,
        _limit: number,
        _signal?: AbortSignal
      ) => await (reads.page?.(scope, small) ?? Promise.resolve([]))
    )
    const persistSubtreeRecords = vi.fn(async (records: unknown[]) => ({
      added: records.length,
      changed: 0
    }))
    const persistMissingScope = vi.fn(async () => undefined)
    const finishMissingScope = vi.fn(async () => undefined)
    const saveMissingCursor = vi.fn(async () => undefined)
    const resumeMaintenance = vi.fn()
    const deps: FileProviderWatchSubtreeReconcileDeps = {
      sourceId: 'file-provider',
      getSearchIndex: () => ({ readFileSubtreeBound, readFileSubtreePage }) as never,
      getWatchPaths: () => [parent],
      isShuttingDown: () => false,
      ensureFileSystemWatchers: async () => undefined,
      isWithinWatchRoots: () => true,
      isStaleIndexPath: () => false,
      getWatchDepthForPath: () => 8,
      mapFileToIndexedSourceRecord: unsupported,
      scanDirectoryBatchesWithWorker: async function* (dir, _exclude, _signal, onStats) {
        yield [{ path: path.join(dir, SHOT) }] as never
        onStats?.({ errorCount: 0 } as FileScanRunStats)
      },
      buildFileRecord: unsupported,
      handleIncrementalDeletes: unsupported,
      handleIncrementalAddsOrChanges: unsupported,
      persistSubtreeRecords: persistSubtreeRecords as never,
      deleteReconciledRecords: unsupported,
      pathAbsenceEvidence: async () => 'present',
      canContinue: () => true,
      persistMissingScope,
      getMissingCursor: async () => 0,
      saveMissingCursor,
      finishMissingScope,
      resumeMaintenance,
      isLinkedWorktreeRoot: async () => false,
      ...overrides
    }
    return {
      service: new FileProviderWatchSubtreeReconcileService(deps),
      readFileSubtreeBound,
      readFileSubtreePage,
      persistSubtreeRecords,
      persistMissingScope,
      finishMissingScope,
      saveMissingCursor,
      resumeMaintenance
    }
  }

  const reconcile = (harness: ReturnType<typeof createHarness>, ...scopes: string[]) =>
    harness.service.reconcile({
      sourceId: 'file-provider',
      roots: scopes.map(root)
    })

  const pageRow = (scope: string, id: number) => ({
    id,
    path: path.join(scope, SHOT),
    mtime: null,
    ctime: null,
    size: null,
    lastIndexedAt: null
  })

  it('pages each scope with the strategy its own bound chose, not the one before', async () => {
    const small = await makeScope('small')
    const large = await makeScope('large')
    const harness = createHarness({
      bound: async (scope) => ({ highWaterMark: 7, small: scope === small }),
      page: async (scope) => [pageRow(scope, 7)]
    })

    await reconcile(harness, small, large)

    expect(harness.readFileSubtreeBound).toHaveBeenCalledTimes(2)
    expect(harness.readFileSubtreePage).toHaveBeenCalledTimes(2)
    const [first, second] = harness.readFileSubtreePage.mock.calls
    expect(first).toEqual([small, true, 0, 7, 64, undefined])
    expect(second).toEqual([large, false, 0, 7, 64, undefined])
  })

  it('reads the bound before the scan writes anything, and the pages only after it', async () => {
    const scope = await makeScope('order')
    const order: string[] = []
    const harness = createHarness({
      bound: async () => {
        order.push('bound')
        return { highWaterMark: 3, small: true }
      },
      page: async () => {
        order.push('page')
        return [pageRow(scope, 3)]
      }
    })
    harness.persistSubtreeRecords.mockImplementation(async (records: unknown[]) => {
      order.push('persist')
      return { added: records.length, changed: 0 }
    })

    await reconcile(harness, scope)

    expect(order).toEqual(['bound', 'persist', 'page'])
  })

  it.each([
    'SEARCH_INDEX_READ_WORKER_UNAVAILABLE',
    'SEARCH_INDEX_READ_QUEUE_FULL',
    'SEARCH_INDEX_READ_TIMEOUT'
  ])(
    'still indexes the folder and leaves the sweep when the reader fails with %s',
    async (code) => {
      const scope = await makeScope('busy')
      const harness = createHarness({
        bound: async () => {
          throw readFailure(code)
        }
      })

      const result = await reconcile(harness, scope)

      expect(result).toMatchObject({ added: 1, deleted: 0, errors: 0 })
      expect(harness.persistSubtreeRecords).toHaveBeenCalledTimes(1)
      expect(harness.persistMissingScope).not.toHaveBeenCalled()
      expect(harness.readFileSubtreePage).not.toHaveBeenCalled()
      expect(harness.resumeMaintenance).toHaveBeenCalledTimes(1)
    }
  )

  it('keeps the opened sweep and its cursor when a page read finds the reader unavailable', async () => {
    const scope = await makeScope('midway')
    const harness = createHarness({
      bound: async () => ({ highWaterMark: 5, small: true }),
      page: async () => {
        throw readFailure('SEARCH_INDEX_READ_WORKER_UNAVAILABLE')
      }
    })

    const result = await reconcile(harness, scope)

    expect(result).toMatchObject({ added: 1, errors: 0 })
    expect(harness.persistMissingScope).toHaveBeenCalledTimes(1)
    expect(harness.saveMissingCursor).not.toHaveBeenCalled()
    expect(harness.finishMissingScope).not.toHaveBeenCalled()
    expect(harness.resumeMaintenance).toHaveBeenCalledTimes(1)
  })

  it('fails the reconcile on a read failure that is not about the reader being busy', async () => {
    const scope = await makeScope('corrupt')
    const harness = createHarness({
      bound: async () => {
        throw readFailure('SQLITE_CORRUPT')
      }
    })

    await expect(reconcile(harness, scope)).rejects.toThrow('SQLITE_CORRUPT')
    expect(harness.persistSubtreeRecords).not.toHaveBeenCalled()
  })

  it('completes the sweep and reports nothing deferred when every read answers', async () => {
    const scope = await makeScope('healthy')
    const harness = createHarness({
      bound: async () => ({ highWaterMark: 4, small: true }),
      page: async () => [pageRow(scope, 4)]
    })

    await reconcile(harness, scope)

    expect(harness.finishMissingScope).toHaveBeenCalledTimes(1)
    expect(harness.resumeMaintenance).not.toHaveBeenCalled()
  })

  it('skips Gradle and project build output scopes before querying the read worker or scanning', async () => {
    const projectApp = path.join(parent, 'android-app')
    const buildTestResults = path.join(projectApp, 'build', 'test-results', 'testDebugUnitTest')
    const buildReports = path.join(projectApp, 'build', 'reports')
    const personalBuild = path.join(parent, 'Documents', 'build')
    await fs.mkdir(buildTestResults, { recursive: true })
    await fs.mkdir(buildReports, { recursive: true })
    await fs.writeFile(path.join(projectApp, 'build.gradle'), '')
    await fs.mkdir(personalBuild, { recursive: true })

    const harness = createHarness()
    const result = await reconcile(harness, buildTestResults, buildReports, personalBuild)

    expect(result.skipped).toBe(2)
    expect(result.added).toBe(1)
    expect(harness.readFileSubtreeBound).toHaveBeenCalledTimes(1)
    expect(harness.readFileSubtreeBound).toHaveBeenCalledWith(personalBuild, undefined)
  })

  it('coalesces repeated broad-root reconciles within cooldown and executes once on cooldown expiry while keeping nested subtrees immediate', async () => {
    const nested = await makeScope('Desktop')
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_765_000_000_000)
      const scanScopes: string[] = []
      const harness = createHarness(
        {},
        {
          isWatchRoot: (scope) => scope === parent,
          rootCooldownMs: FILE_WATCH_SUBTREE_ROOT_COOLDOWN_MS,
          scanDirectoryBatchesWithWorker: async function* (dir, _exclude, _signal, onStats) {
            scanScopes.push(dir)
            yield [{ path: path.join(dir, SHOT) }] as never
            onStats?.({ errorCount: 0 } as FileScanRunStats)
          }
        }
      )

      // 1. First broad-root reconcile executes immediately.
      const first = await reconcile(harness, parent)
      expect(first.added).toBe(1)
      expect(scanScopes).toEqual([parent])
      expect(harness.service.getDeferredRootCount()).toBe(0)

      // 2. Repeated broad-root event-losses within cooldown coalesce into a single deferred request
      //    and do not invoke resumeMaintenance() or re-scan immediately.
      vi.advanceTimersByTime(15_000)
      const deferred1 = await reconcile(harness, parent)
      vi.advanceTimersByTime(30_000)
      const deferred2 = await reconcile(harness, parent)
      vi.advanceTimersByTime(45_000)
      const deferred3 = await reconcile(harness, parent)
      expect(deferred1.skipped).toBe(1)
      expect(deferred2.skipped).toBe(1)
      expect(deferred3.skipped).toBe(1)
      expect(scanScopes).toEqual([parent])
      expect(harness.service.getDeferredRootCount()).toBe(1)
      expect(harness.resumeMaintenance).not.toHaveBeenCalled()

      // 3. Nested subtree reconciles stay immediate during root cooldown.
      const nestedRes = await reconcile(harness, nested)
      expect(nestedRes.added).toBe(1)
      expect(scanScopes).toEqual([parent, nested])
      expect(harness.service.getDeferredRootCount()).toBe(1)

      // 4. Advancing just before expiry does not fire the deferred root reconcile yet.
      await vi.advanceTimersByTimeAsync(FILE_WATCH_SUBTREE_ROOT_COOLDOWN_MS - 90_000 - 1_000)
      expect(scanScopes).toEqual([parent, nested])
      expect(harness.service.getDeferredRootCount()).toBe(1)

      // 5. Advancing across cooldown expiry executes exactly ONE deferred root reconcile.
      await vi.advanceTimersByTimeAsync(1_000)
      await harness.service.waitForDeferredReconciles()
      expect(scanScopes).toEqual([parent, nested, parent])
      expect(harness.service.getDeferredRootCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)

      await harness.service.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels pending deferred broad-root reconciles cleanly on stop()/dispose() and shutdown', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_765_000_000_000)
      const scanScopes: string[] = []
      let shuttingDown = false
      const harness = createHarness(
        {},
        {
          isWatchRoot: (scope) => scope === parent,
          isShuttingDown: () => shuttingDown,
          rootCooldownMs: FILE_WATCH_SUBTREE_ROOT_COOLDOWN_MS,
          scanDirectoryBatchesWithWorker: async function* (dir, _exclude, _signal, onStats) {
            scanScopes.push(dir)
            yield [{ path: path.join(dir, SHOT) }] as never
            onStats?.({ errorCount: 0 } as FileScanRunStats)
          }
        }
      )

      // Prime cooldown then defer a broad-root reconcile.
      await reconcile(harness, parent)
      vi.advanceTimersByTime(10_000)
      await reconcile(harness, parent)
      expect(harness.service.getDeferredRootCount()).toBe(1)
      expect(vi.getTimerCount()).toBe(1)

      // Explicit stop() clears timers and pending deferred roots immediately.
      await harness.service.stop()
      expect(harness.service.getDeferredRootCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(FILE_WATCH_SUBTREE_ROOT_COOLDOWN_MS * 2)
      expect(scanScopes).toEqual([parent])

      // Also verify passive shutdown via isShuttingDown() prevents firing on a separate instance.
      const passiveScopes: string[] = []
      const passiveHarness = createHarness(
        {},
        {
          isWatchRoot: (scope) => scope === parent,
          isShuttingDown: () => shuttingDown,
          rootCooldownMs: FILE_WATCH_SUBTREE_ROOT_COOLDOWN_MS,
          scanDirectoryBatchesWithWorker: async function* (dir, _exclude, _signal, onStats) {
            passiveScopes.push(dir)
            yield [{ path: path.join(dir, SHOT) }] as never
            onStats?.({ errorCount: 0 } as FileScanRunStats)
          }
        }
      )
      await reconcile(passiveHarness, parent)
      vi.advanceTimersByTime(10_000)
      await reconcile(passiveHarness, parent)
      expect(passiveHarness.service.getDeferredRootCount()).toBe(1)

      shuttingDown = true
      await vi.advanceTimersByTimeAsync(FILE_WATCH_SUBTREE_ROOT_COOLDOWN_MS)
      expect(passiveScopes).toEqual([parent])
      expect(passiveHarness.service.getDeferredRootCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts and awaits an in-flight deferred broad-root reconcile when stop() is called', async () => {
    const realSetTimeout = globalThis.setTimeout
    const realClearTimeout = globalThis.clearTimeout
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const secondScanGate: { release: (() => void) | null } = { release: null }
    let harness: ReturnType<typeof createHarness> | null = null
    try {
      vi.setSystemTime(1_765_000_000_000)
      let scanCount = 0
      let resolveSecondScanStarted!: () => void
      const secondScanStartedPromise = new Promise<void>((resolve) => {
        resolveSecondScanStarted = resolve
      })
      let secondScanAborted = false
      let secondScanExited = false

      harness = createHarness(
        {},
        {
          isWatchRoot: (scope) => scope === parent,
          rootCooldownMs: FILE_WATCH_SUBTREE_ROOT_COOLDOWN_MS,
          scanDirectoryBatchesWithWorker: async function* (dir, _exclude, signal, onStats) {
            scanCount += 1
            if (scanCount === 1) {
              yield [{ path: path.join(dir, SHOT) }] as never
              onStats?.({ errorCount: 0 } as FileScanRunStats)
              return
            }
            resolveSecondScanStarted()
            try {
              await new Promise<void>((resolve) => {
                secondScanGate.release = resolve
                signal?.addEventListener(
                  'abort',
                  () => {
                    secondScanAborted = true
                  },
                  { once: true }
                )
              })
              signal?.throwIfAborted()
            } finally {
              secondScanExited = true
            }
          }
        }
      )

      await reconcile(harness, parent)
      vi.advanceTimersByTime(10_000)
      await reconcile(harness, parent)
      expect(harness.service.getDeferredRootCount()).toBe(1)

      // Trigger the deferred reconcile and wait until the scan starts (real fs.lstat runs before scan).
      await vi.advanceTimersByTimeAsync(FILE_WATCH_SUBTREE_ROOT_COOLDOWN_MS)
      await new Promise<void>((resolve, reject) => {
        const timer = realSetTimeout(
          () =>
            reject(new Error('Timed out waiting for deferred broad-root reconcile scan to start')),
          3_000
        )
        void secondScanStartedPromise.then(() => {
          realClearTimeout(timer)
          resolve()
        })
      })

      // Calling stop() immediately aborts the in-flight deferred reconcile and waits until it drains.
      let stopResolved = false
      const stopPromise = harness.service.stop().then(() => {
        stopResolved = true
      })
      await Promise.resolve()
      expect(secondScanAborted).toBe(true)
      expect(stopResolved).toBe(false)

      secondScanGate.release!()
      secondScanGate.release = null
      await stopPromise
      expect(secondScanExited).toBe(true)
      expect(stopResolved).toBe(true)
      expect(harness.service.getDeferredRootCount()).toBe(0)
    } finally {
      secondScanGate.release?.()
      await harness?.service.stop()
      vi.useRealTimers()
    }
  })

  it('re-queues a deferred broad-root reconcile with bounded backoff on transient failure and succeeds on retry', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_765_000_000_000)
      let scanCalls = 0
      const logWarn = vi.fn()
      const harness = createHarness(
        {},
        {
          isWatchRoot: (scope) => scope === parent,
          rootCooldownMs: 10_000,
          deferredRootRetryBaseMs: 2_000,
          deferredRootMaxRetries: 3,
          logWarn,
          scanDirectoryBatchesWithWorker: async function* (dir, _exclude, _signal, onStats) {
            scanCalls += 1
            if (scanCalls === 2) {
              throw new Error('EIO: transient worker failure')
            }
            yield [{ path: path.join(dir, SHOT) }] as never
            onStats?.({ errorCount: 0 } as FileScanRunStats)
          }
        }
      )

      // 1. Prime cooldown, then queue a deferred broad-root reconcile.
      await reconcile(harness, parent)
      vi.advanceTimersByTime(1_000)
      await reconcile(harness, parent)
      expect(scanCalls).toBe(1)
      expect(harness.service.getDeferredRootCount()).toBe(1)

      // 2. Cooldown expires -> first deferred attempt fails with transient error -> re-queued with 2s backoff.
      await vi.advanceTimersByTimeAsync(9_000)
      await harness.service.waitForDeferredReconciles()
      expect(scanCalls).toBe(2)
      expect(harness.service.getDeferredRootCount()).toBe(1)
      expect(vi.getTimerCount()).toBe(1)
      expect(logWarn).toHaveBeenCalledWith(
        expect.stringContaining('scheduling bounded retry'),
        expect.any(Error),
        expect.objectContaining({ attempt: 1, maxRetries: 3, delayMs: 2_000 })
      )

      // 3. Before backoff expires, retry does not fire.
      await vi.advanceTimersByTimeAsync(1_999)
      expect(scanCalls).toBe(2)
      expect(harness.service.getDeferredRootCount()).toBe(1)

      // 4. Crossing backoff delay executes retry #1 and succeeds cleanly.
      await vi.advanceTimersByTimeAsync(1)
      await harness.service.waitForDeferredReconciles()
      expect(scanCalls).toBe(3)
      expect(harness.service.getDeferredRootCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)

      await harness.service.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('caps deferred broad-root retries at maxAttempts with cooldown-bounded exponential backoff and warns once exhausted', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_765_000_000_000)
      let scanCalls = 0
      const logWarn = vi.fn()
      const harness = createHarness(
        {},
        {
          isWatchRoot: (scope) => scope === parent,
          rootCooldownMs: 5_000,
          deferredRootRetryBaseMs: 2_000,
          deferredRootMaxRetries: 3,
          logWarn,
          scanDirectoryBatchesWithWorker: async function* (dir, _exclude, _signal, onStats) {
            scanCalls += 1
            if (scanCalls === 1) {
              yield [{ path: path.join(dir, SHOT) }] as never
              onStats?.({ errorCount: 0 } as FileScanRunStats)
              return
            }
            throw new Error(`persistent failure #${scanCalls}`)
          }
        }
      )

      // Prime cooldown and defer.
      await reconcile(harness, parent)
      vi.advanceTimersByTime(1_000)
      await reconcile(harness, parent)
      expect(scanCalls).toBe(1)

      // Initial deferred attempt fails -> retry 1 scheduled at min(2_000 * 2^0, 5_000) = 2_000ms.
      await vi.advanceTimersByTimeAsync(4_000)
      await harness.service.waitForDeferredReconciles()
      expect(scanCalls).toBe(2)
      expect(harness.service.getDeferredRootCount()).toBe(1)
      expect(logWarn).toHaveBeenLastCalledWith(
        expect.stringContaining('scheduling bounded retry'),
        expect.any(Error),
        expect.objectContaining({ attempt: 1, delayMs: 2_000 })
      )

      // Retry 1 fails -> retry 2 scheduled at min(2_000 * 2^1, 5_000) = 4_000ms.
      await vi.advanceTimersByTimeAsync(2_000)
      await harness.service.waitForDeferredReconciles()
      expect(scanCalls).toBe(3)
      expect(harness.service.getDeferredRootCount()).toBe(1)
      expect(logWarn).toHaveBeenLastCalledWith(
        expect.stringContaining('scheduling bounded retry'),
        expect.any(Error),
        expect.objectContaining({ attempt: 2, delayMs: 4_000 })
      )

      // Retry 2 fails -> retry 3 scheduled at min(2_000 * 2^2, 5_000) = 5_000ms (capped by rootCooldownMs).
      await vi.advanceTimersByTimeAsync(4_000)
      await harness.service.waitForDeferredReconciles()
      expect(scanCalls).toBe(4)
      expect(harness.service.getDeferredRootCount()).toBe(1)
      expect(logWarn).toHaveBeenLastCalledWith(
        expect.stringContaining('scheduling bounded retry'),
        expect.any(Error),
        expect.objectContaining({ attempt: 3, delayMs: 5_000 })
      )

      // Retry 3 fails -> retries exhausted (4 total deferred runs: 1 initial + 3 retries), warning logged, no more timers.
      await vi.advanceTimersByTimeAsync(5_000)
      await harness.service.waitForDeferredReconciles()
      expect(scanCalls).toBe(5)
      expect(harness.service.getDeferredRootCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
      expect(logWarn).toHaveBeenLastCalledWith(
        expect.stringContaining('exhausted retry attempts'),
        expect.any(Error),
        expect.objectContaining({ attempts: 4, maxRetries: 3 })
      )

      // Further time advancement triggers no additional attempts.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(scanCalls).toBe(5)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not re-queue deferred broad-root reconciles on AbortError or shutdown and merges concurrent fresh requests cleanly', async () => {
    const realSetTimeout = globalThis.setTimeout
    const realClearTimeout = globalThis.clearTimeout
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      vi.setSystemTime(1_765_000_000_000)

      // Case A: AbortError does not re-queue.
      const abortWarn = vi.fn()
      let abortScanCalls = 0
      const abortHarness = createHarness(
        {},
        {
          isWatchRoot: (scope) => scope === parent,
          rootCooldownMs: 5_000,
          deferredRootRetryBaseMs: 1_000,
          logWarn: abortWarn,
          scanDirectoryBatchesWithWorker: async function* (dir, _exclude, _signal, onStats) {
            abortScanCalls += 1
            if (abortScanCalls === 1) {
              yield [{ path: path.join(dir, SHOT) }] as never
              onStats?.({ errorCount: 0 } as FileScanRunStats)
              return
            }
            throw Object.assign(new Error('aborted by worker'), { name: 'AbortError' })
          }
        }
      )
      await reconcile(abortHarness, parent)
      vi.advanceTimersByTime(1_000)
      await reconcile(abortHarness, parent)
      await vi.advanceTimersByTimeAsync(4_000)
      await abortHarness.service.waitForDeferredReconciles()
      expect(abortScanCalls).toBe(2)
      expect(abortHarness.service.getDeferredRootCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
      expect(abortWarn).not.toHaveBeenCalled()

      // Case B: Shutdown becoming true mid-flight suppresses re-queueing even on a non-abort error.
      let shuttingDown = false
      const shutdownWarn = vi.fn()
      let shutdownScanCalls = 0
      const shutdownHarness = createHarness(
        {},
        {
          isWatchRoot: (scope) => scope === parent,
          isShuttingDown: () => shuttingDown,
          rootCooldownMs: 5_000,
          deferredRootRetryBaseMs: 1_000,
          logWarn: shutdownWarn,
          scanDirectoryBatchesWithWorker: async function* (dir, _exclude, _signal, onStats) {
            shutdownScanCalls += 1
            if (shutdownScanCalls === 1) {
              yield [{ path: path.join(dir, SHOT) }] as never
              onStats?.({ errorCount: 0 } as FileScanRunStats)
              return
            }
            shuttingDown = true
            throw new Error('FILE_PROVIDER_PERSISTENCE_UNAVAILABLE')
          }
        }
      )
      await reconcile(shutdownHarness, parent)
      vi.advanceTimersByTime(1_000)
      await reconcile(shutdownHarness, parent)
      await vi.advanceTimersByTimeAsync(4_000)
      await shutdownHarness.service.waitForDeferredReconciles()
      expect(shutdownScanCalls).toBe(2)
      expect(shutdownHarness.service.getDeferredRootCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
      expect(shutdownWarn).not.toHaveBeenCalled()

      // Case C: Fresh request arriving for the same root while a failing retry is in flight merges cleanly.
      let mergeScanCalls = 0
      const failingSweepGate: { release: (() => void) | null } = { release: null }
      let resolveFailingSweepEntered!: () => void
      const failingSweepEnteredPromise = new Promise<void>((resolve) => {
        resolveFailingSweepEntered = resolve
      })
      const mergeReasons: Array<string | undefined> = []
      const mergeWarn = vi.fn()
      const mergeHarness = createHarness(
        {
          bound: async () => ({ highWaterMark: 1, small: true }),
          page: async () => []
        },
        {
          isWatchRoot: (scope) => scope === parent,
          rootCooldownMs: 10_000,
          deferredRootRetryBaseMs: 2_000,
          deferredRootMaxRetries: 3,
          logWarn: mergeWarn,
          persistMissingScope: async () => {
            if (mergeScanCalls === 2) {
              resolveFailingSweepEntered()
              await new Promise<void>((resolve) => {
                failingSweepGate.release = resolve
              })
              throw new Error('transient sweep persistence failure')
            }
          },
          scanDirectoryBatchesWithWorker: async function* (dir, _exclude, _signal, onStats) {
            mergeScanCalls += 1
            yield [{ path: path.join(dir, SHOT) }] as never
            onStats?.({ errorCount: 0 } as FileScanRunStats)
          }
        }
      )
      const originalReconcile = mergeHarness.service.reconcile.bind(mergeHarness.service)
      vi.spyOn(mergeHarness.service, 'reconcile').mockImplementation(async (request) => {
        mergeReasons.push(request.reason)
        return await originalReconcile(request)
      })

      await mergeHarness.service.reconcile({
        sourceId: 'file-provider',
        roots: [root(parent)],
        reason: 'initial-root'
      })
      vi.advanceTimersByTime(1_000)
      await mergeHarness.service.reconcile({
        sourceId: 'file-provider',
        roots: [root(parent)],
        reason: 'first-deferred'
      })

      // Fire deferred reconcile #1; its scan updates cooldown, then persistMissingScope pauses before throwing.
      try {
        await vi.advanceTimersByTimeAsync(9_000)
        await new Promise<void>((resolve, reject) => {
          const timer = realSetTimeout(
            () => reject(new Error('Timed out waiting for failing deferred sweep to enter')),
            3_000
          )
          void failingSweepEnteredPromise.then(() => {
            realClearTimeout(timer)
            resolve()
          })
        })

        // While deferred reconcile #1 is still in flight, a fresh request arrives and hits cooldown.
        await mergeHarness.service.reconcile({
          sourceId: 'file-provider',
          roots: [root(parent)],
          reason: 'fresh-inflight-reason'
        })
        expect(mergeHarness.service.getDeferredRootCount()).toBe(1)

        // Now deferred reconcile #1 throws; retry merges cleanly into the existing fresh entry (count remains 1).
        failingSweepGate.release!()
        failingSweepGate.release = null
        await mergeHarness.service.waitForDeferredReconciles()
        expect(mergeHarness.service.getDeferredRootCount()).toBe(1)
        expect(mergeWarn).toHaveBeenCalledTimes(1)

        // Advance across retry/cooldown -> merged request executes carrying the fresher reason and clears cleanly.
        await vi.advanceTimersByTimeAsync(10_000)
        await mergeHarness.service.waitForDeferredReconciles()
        expect(mergeScanCalls).toBe(3)
        expect(mergeReasons).toContain('fresh-inflight-reason')
        expect(mergeHarness.service.getDeferredRootCount()).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        failingSweepGate.release?.()
        await mergeHarness.service.stop()
      }
    } finally {
      vi.useRealTimers()
    }
  })
})
