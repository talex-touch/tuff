import { access, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SearchIndexItem, SearchIndexProviderReplacementSummary } from './search-index-service'
import { SearchIndexCommitHub } from './search-index-commit-hub'
import {
  beginForegroundSearchActivity,
  endForegroundSearchActivity,
  markSearchActivity
} from './search-activity'
import {
  pruneCorruptRecoverySnapshots,
  SearchIndexWriter,
  SourceScopedIndexWriterRouter,
  type SearchIndexPersistAndApplyResult,
  type SearchIndexPhysicalWriter,
  type UpsertFileRecord
} from './search-index-writer'
import type { SearchIndexWorkerClient } from './workers/search-index-worker-client'

const writerLog = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn()
}))

vi.mock('../../../utils/logger', () => ({
  createLogger: () => ({ child: () => writerLog })
}))

function createPhysicalWriter(onCommit: () => void): SearchIndexPhysicalWriter {
  return {
    mode: 'runtime',
    indexItems: vi.fn(async () => {
      onCommit()
      return 1
    }),
    beginSourceReplacement: vi.fn(async () => undefined),
    stageSourceReplacement: vi.fn(async () => 0),
    commitSourceReplacement: vi.fn(
      async (): Promise<SearchIndexProviderReplacementSummary> => ({
        removedItems: 0,
        indexedItems: 0
      })
    ),
    abortSourceReplacement: vi.fn(async () => undefined),
    removeProviderItems: vi.fn(async () => 0),
    clearSource: vi.fn(async () => 0),
    cleanupSource: vi.fn(async () => 0),
    countSource: vi.fn(async () => 0),
    drain: vi.fn(async () => undefined)
  }
}

function indexedItem(itemId: string): SearchIndexItem {
  return { itemId, providerId: 'file-provider', type: 'file', name: itemId }
}

describe('SourceScopedIndexWriterRouter visibility publication', () => {
  afterEach(() => {
    vi.useRealTimers()
    writerLog.info.mockClear()
    writerLog.warn.mockClear()
  })

  it('publishes a generation only after the physical commit becomes readable', async () => {
    const sequence: string[] = []
    const commitHub = new SearchIndexCommitHub()
    commitHub.subscribe(() => sequence.push('generation'))
    const writer = createPhysicalWriter(() => sequence.push('physical commit'))
    const visibilityBarrier = {
      waitUntilReadable: vi.fn(async () => {
        sequence.push('barrier')
      })
    }
    const router = new SourceScopedIndexWriterRouter({
      runtime: writer,
      legacy: writer,
      visibilityBarrier,
      commitHub
    })

    const commit = await router.indexItems('file-provider', [indexedItem('file:/tmp/one.txt')])

    expect(sequence).toEqual(['physical commit', 'barrier', 'generation'])
    expect(commit).toMatchObject({
      sourceId: 'file-provider',
      kind: 'index',
      writer: 'runtime',
      affectedItems: 1,
      committed: true,
      revision: 1,
      generation: 1
    })
  })

  it('publishes degraded commits and bounds one deduplicated visibility retry per source', async () => {
    vi.useFakeTimers()
    const commitHub = new SearchIndexCommitHub()
    const committedPayloads: Array<{
      revision: number
      sourceGenerations: Record<string, number>
    }> = []
    commitHub.subscribe((payload) => committedPayloads.push(payload))
    const writer = createPhysicalWriter(() => undefined)
    const visibilityBarrier = {
      waitUntilReadable: vi.fn(async () => {
        throw new Error('reader remains unavailable')
      })
    }
    const router = new SourceScopedIndexWriterRouter({
      runtime: writer,
      legacy: writer,
      visibilityBarrier,
      commitHub
    })

    const first = await router.indexItems('file-provider', [indexedItem('file:/tmp/one.txt')])
    const second = await router.indexItems('file-provider', [indexedItem('file:/tmp/two.txt')])

    expect(first).toMatchObject({ committed: true, revision: 1, generation: 1 })
    expect(second).toMatchObject({ committed: true, revision: 2, generation: 2 })
    expect(committedPayloads).toMatchObject([
      { revision: 1, sourceGenerations: { 'file-provider': 1 } },
      { revision: 2, sourceGenerations: { 'file-provider': 2 } }
    ])
    expect(writerLog.warn).toHaveBeenNthCalledWith(
      1,
      'Search index commit has degraded reader visibility',
      {
        meta: { sourceId: 'file-provider', kind: 'index' }
      }
    )
    expect(writerLog.warn).toHaveBeenNthCalledWith(
      2,
      'Search index commit has degraded reader visibility',
      {
        meta: { sourceId: 'file-provider', kind: 'index' }
      }
    )

    await vi.runAllTimersAsync()

    expect(visibilityBarrier.waitUntilReadable).toHaveBeenCalledTimes(5)
    expect(writerLog.warn).toHaveBeenCalledTimes(5)
  })

  it('persists file rows through the fused writer before publishing reader visibility', async () => {
    const sequence: string[] = []
    const commitHub = new SearchIndexCommitHub()
    commitHub.subscribe(() => sequence.push('generation'))
    const persistAndApplyProviderItems = vi.fn(
      async (): Promise<SearchIndexPersistAndApplyResult> => {
        sequence.push('persist')
        // A count that cannot be derived from the items: the published commit must carry
        // what the physical writer reported, not a recomputed item total.
        return { persistedCount: 12, affectedItems: 5 }
      }
    )
    const runtime: SearchIndexPhysicalWriter = {
      ...createPhysicalWriter(() => sequence.push('physical commit')),
      persistAndApplyProviderItems
    }
    const visibilityBarrier = {
      waitUntilReadable: vi.fn(async () => {
        sequence.push('barrier')
      })
    }
    const router = new SourceScopedIndexWriterRouter({
      runtime,
      legacy: runtime,
      visibilityBarrier,
      commitHub
    })
    const fileRecords: UpsertFileRecord[] = [
      {
        path: '/tmp/one.txt',
        name: 'one.txt',
        mtime: 0,
        ctime: 0,
        lastIndexedAt: 0,
        isDir: false,
        type: 'file'
      }
    ]

    const result = await router.persistAndIndexFiles(
      'file-provider',
      fileRecords,
      [indexedItem('file:/tmp/one.txt')],
      { legacyItemIds: ['legacy:one'] }
    )

    // Records lead and the source id follows: the physical writer's own argument order.
    expect(persistAndApplyProviderItems).toHaveBeenCalledWith(
      fileRecords,
      'file-provider',
      [expect.objectContaining({ itemId: 'file:/tmp/one.txt' })],
      ['legacy:one']
    )
    expect(result.persistedCount).toBe(12)
    expect(result.commit).toMatchObject({
      sourceId: 'file-provider',
      kind: 'index',
      writer: 'runtime',
      affectedItems: 5,
      committed: true,
      revision: 1,
      generation: 1
    })
    // Persistence, then the reader-visibility barrier, then the published generation.
    expect(sequence).toEqual(['persist', 'barrier', 'generation'])
    // The fused call replaces the separate index mutation for the same batch.
    expect(runtime.indexItems).not.toHaveBeenCalled()
  })

  it('fails explicitly when the resolved writer cannot fuse file persistence', async () => {
    const runtime = createPhysicalWriter(() => undefined)
    // The legacy writer exposes no fused capability; that has to surface as a hard
    // failure rather than a silent fallback to the separate index path.
    const legacy: SearchIndexPhysicalWriter = {
      ...createPhysicalWriter(() => undefined),
      mode: 'legacy'
    }
    const router = new SourceScopedIndexWriterRouter({
      runtime,
      legacy,
      visibilityBarrier: { waitUntilReadable: vi.fn(async () => undefined) },
      defaultMode: 'legacy'
    })

    await expect(
      router.persistAndIndexFiles('file-provider', [], [indexedItem('file:/tmp/one.txt')])
    ).rejects.toThrow('SEARCH_INDEX_FUSED_FILE_WRITE_UNAVAILABLE:file-provider:legacy')

    expect(legacy.indexItems).not.toHaveBeenCalled()
  })
})

describe('SearchIndexWriter worker init failure', () => {
  it('marks the writer failed and fails subsequent writes fast with the init error', async () => {
    // Regression (V1 2026-08-04): worker init died on a schema-drifted
    // search-index.db. The rejection must flow to the initialize() caller
    // exactly once, flag the writer unavailable, and make every later write
    // fail fast — never silently reopen another database file.
    const initError = new Error(
      'SQLITE_ERROR: table keyword_mappings has no column named provider_id'
    )
    const client = {
      init: vi.fn<(dbPath: string) => Promise<void>>(async () => {
        throw initError
      }),
      applyProviderItems: vi.fn(),
      getPendingCount: vi.fn(() => 0)
    }
    const writer = new SearchIndexWriter({ client: client as unknown as SearchIndexWorkerClient })

    await expect(writer.initialize('/tmp/search-index.db')).rejects.toBe(initError)
    expect(writer.getStatus().readiness).toBe('failed')

    await expect(
      writer.indexItems('file-provider', [indexedItem('file:/tmp/one.txt')])
    ).rejects.toBe(initError)
    expect(client.init).toHaveBeenCalledTimes(1)
    expect(client.applyProviderItems).not.toHaveBeenCalled()

    // A fresh initialize() (the provider-load retry path) re-attempts the init.
    client.init.mockImplementationOnce(async () => undefined)
    await expect(writer.initialize('/tmp/search-index.db')).resolves.toBeUndefined()
    expect(writer.getStatus().readiness).toBe('ready')
  })
})

describe('SearchIndexWriter file persistence port', () => {
  it('routes metadata updates through admission to the worker client', async () => {
    const summary = { requested: 2, updated: 1, missingFileIds: [42] }
    const client: Pick<
      SearchIndexWorkerClient,
      'init' | 'updateFileMetadata' | 'drain' | 'getPendingCount'
    > = {
      init: vi.fn(async () => undefined),
      updateFileMetadata: vi.fn(async () => summary),
      drain: vi.fn(async () => undefined),
      getPendingCount: vi.fn(() => 0)
    }
    const writer = new SearchIndexWriter({ client: client as SearchIndexWorkerClient })
    await writer.initialize('/tmp/search-index-writer-test.db')

    const port = writer.getFilePersistencePort()
    const records = [
      {
        id: 7,
        name: 'canary.md',
        extension: '.md',
        size: 64,
        ctime: new Date(2_000),
        mtime: new Date(3_000),
        lastIndexedAt: new Date(4_000),
        isDir: false,
        type: 'file'
      }
    ]
    await expect(port.updateFileMetadata(records)).resolves.toBe(summary)
    expect(client.updateFileMetadata).toHaveBeenCalledWith(records)
    expect(writer.getStatus().activeAdmissions).toBe(0)
  })

  it('rejects port metadata updates once the writer is closed', async () => {
    const client: Pick<
      SearchIndexWorkerClient,
      'init' | 'updateFileMetadata' | 'drain' | 'getPendingCount' | 'shutdown'
    > = {
      init: vi.fn(async () => undefined),
      updateFileMetadata: vi.fn(async () => ({ requested: 0, updated: 0, missingFileIds: [] })),
      drain: vi.fn(async () => undefined),
      getPendingCount: vi.fn(() => 0),
      shutdown: vi.fn(async () => undefined)
    }
    const writer = new SearchIndexWriter({ client: client as SearchIndexWorkerClient })
    await writer.initialize('/tmp/search-index-writer-test.db')
    await writer.shutdown()

    await expect(
      writer.getFilePersistencePort().updateFileMetadata([
        {
          id: 7,
          name: 'canary.md',
          extension: '.md',
          size: 64,
          ctime: new Date(2_000),
          mtime: new Date(3_000),
          lastIndexedAt: new Date(4_000),
          isDir: false,
          type: 'file'
        }
      ])
    ).rejects.toThrow('SEARCH_INDEX_WRITER_CLOSED')
    expect(client.updateFileMetadata).not.toHaveBeenCalled()
  })
})

describe('SearchIndexWriter shutdown recovery', () => {
  it('begins client shutdown before a blocked admission drain and settles the same promise for both callers', async () => {
    let releaseAdmission!: () => void
    const admissionGate = new Promise<void>((resolve) => {
      releaseAdmission = resolve
    })
    let resolveShutdown!: () => void
    const clientShutdown = new Promise<void>((resolve) => {
      resolveShutdown = resolve
    })
    const client: Pick<
      SearchIndexWorkerClient,
      'init' | 'applyProviderItems' | 'drain' | 'getPendingCount' | 'shutdown'
    > = {
      init: vi.fn(async () => undefined),
      applyProviderItems: vi.fn(async () => {
        await admissionGate
        return { removedItems: 0, indexedItems: 1 }
      }),
      // The worker is wedged inside a native call, so its own drain never returns.
      drain: vi.fn(() => new Promise<void>(() => undefined)),
      getPendingCount: vi.fn(() => 0),
      shutdown: vi.fn(() => clientShutdown)
    }
    const writer = new SearchIndexWriter({ client: client as unknown as SearchIndexWorkerClient })
    await writer.initialize('/tmp/search-index-writer-test.db')

    const blockedWrite = writer.indexItems('file-provider', [indexedItem('file:/tmp/wedged.txt')])
    await vi.waitFor(() => expect(client.applyProviderItems).toHaveBeenCalledTimes(1))

    const first = writer.beginShutdown()
    // The client teardown is the abort that rejects the in-flight persistence promise; making
    // callers wait on a drain the wedged worker can never satisfy would hang every quit.
    expect(client.shutdown).toHaveBeenCalledTimes(1)
    expect(client.drain).not.toHaveBeenCalled()

    await expect(
      writer.indexItems('file-provider', [indexedItem('file:/tmp/late.txt')])
    ).rejects.toThrow('SEARCH_INDEX_WRITER_CLOSED')

    const second = writer.shutdown()
    expect(second).toBe(first)

    resolveShutdown()
    await expect(first).resolves.toBeUndefined()
    await expect(second).resolves.toBeUndefined()
    expect(client.shutdown).toHaveBeenCalledTimes(1)
    expect(writer.getStatus().readiness).toBe('closed')
    await expect(writer.beginShutdown()).resolves.toBeUndefined()
    expect(client.shutdown).toHaveBeenCalledTimes(1)

    releaseAdmission()
    await blockedWrite.catch(() => undefined)
  })

  it('retries the client shutdown after a rejected attempt instead of caching the failure', async () => {
    const client: Pick<SearchIndexWorkerClient, 'shutdown'> = {
      shutdown: vi
        .fn()
        .mockRejectedValueOnce(new Error('worker termination unconfirmed'))
        .mockResolvedValueOnce(undefined)
    }
    const writer = new SearchIndexWriter({ client: client as unknown as SearchIndexWorkerClient })

    await expect(writer.beginShutdown()).rejects.toThrow('worker termination unconfirmed')
    await expect(writer.beginShutdown()).resolves.toBeUndefined()

    expect(client.shutdown).toHaveBeenCalledTimes(2)
  })
})

describe('SearchIndexWriter admission quiescence', () => {
  it('drains active work, blocks new admissions, and always resumes after the callback', async () => {
    let releaseFirst!: () => void
    let releasePause!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const pauseGate = new Promise<void>((resolve) => {
      releasePause = resolve
    })
    let applyCount = 0
    const client: Pick<
      SearchIndexWorkerClient,
      'init' | 'applyProviderItems' | 'drain' | 'getPendingCount'
    > = {
      init: vi.fn(async () => undefined),
      applyProviderItems: vi.fn(async () => {
        applyCount += 1
        if (applyCount === 1) await firstGate
        return { removedItems: 0, indexedItems: 1 }
      }),
      drain: vi.fn(async () => undefined),
      getPendingCount: vi.fn(() => 0)
    }
    const writer = new SearchIndexWriter({ client: client as SearchIndexWorkerClient })
    await writer.initialize('/tmp/search-index-writer-test.db')

    const firstWrite = writer.indexItems('file-provider', [indexedItem('file:/tmp/first.txt')])
    await vi.waitFor(() => expect(writer.getStatus().activeAdmissions).toBe(1))

    let pausedStatus: ReturnType<SearchIndexWriter['getStatus']> | null = null
    let pauseStarted = false
    const pausedOperation = writer.withPausedAdmission('test-reset', async (status) => {
      pausedStatus = status
      pauseStarted = true
      await pauseGate
      return 'reset-complete'
    })
    await vi.waitFor(() => expect(writer.getStatus().admissionPaused).toBe(true))

    const blockedWrite = writer.indexItems('file-provider', [indexedItem('file:/tmp/blocked.txt')])
    await Promise.resolve()
    expect(client.applyProviderItems).toHaveBeenCalledTimes(1)
    expect(pauseStarted).toBe(false)

    releaseFirst()
    await firstWrite
    await vi.waitFor(() => expect(pauseStarted).toBe(true))
    expect(pausedStatus).toMatchObject({
      admissionPaused: true,
      activeAdmissions: 0,
      pending: 0
    })
    expect(client.drain).toHaveBeenCalledOnce()
    expect(client.applyProviderItems).toHaveBeenCalledTimes(1)

    releasePause()
    await expect(pausedOperation).resolves.toBe('reset-complete')
    await blockedWrite
    expect(client.applyProviderItems).toHaveBeenCalledTimes(2)
    expect(writer.getStatus().admissionPaused).toBe(false)
  })

  it('resumes admissions when the paused callback rejects', async () => {
    const client: Pick<
      SearchIndexWorkerClient,
      'init' | 'applyProviderItems' | 'drain' | 'getPendingCount'
    > = {
      init: vi.fn(async () => undefined),
      applyProviderItems: vi.fn(async () => ({ removedItems: 0, indexedItems: 1 })),
      drain: vi.fn(async () => undefined),
      getPendingCount: vi.fn(() => 0)
    }
    const writer = new SearchIndexWriter({ client: client as SearchIndexWorkerClient })
    await writer.initialize('/tmp/search-index-writer-test.db')

    await expect(
      writer.withPausedAdmission('failing-reset', async () => {
        throw new Error('reset failed')
      })
    ).rejects.toThrow('reset failed')

    expect(writer.getStatus().admissionPaused).toBe(false)
    await expect(
      writer.indexItems('file-provider', [indexedItem('file:/tmp/after-failure.txt')])
    ).resolves.toBe(1)
  })
})

describe('SearchIndexWriter paused-window self writes', () => {
  function createClient(): Pick<
    SearchIndexWorkerClient,
    'init' | 'applyProviderItems' | 'execWrite' | 'drain' | 'getPendingCount'
  > {
    return {
      init: vi.fn(async () => undefined),
      applyProviderItems: vi.fn(async () => ({ removedItems: 0, indexedItems: 1 })),
      execWrite: vi.fn(async () => [{ rowsAffected: 1, lastInsertRowid: null, rows: [] }]),
      drain: vi.fn(async () => undefined),
      getPendingCount: vi.fn(() => 0)
    }
  }

  /**
   * The manual rebuild clears scan_progress from INSIDE the paused window (reset →
   * clearScanProgress → execWrite → withAdmission). Before the fix that write waited on the
   * admission gate its own caller was holding, so the rebuild never completed and the reset
   * task gate stayed running for the rest of the session.
   */
  it('lets the pausing operation write through the writer it paused', async () => {
    const client = createClient()
    const writer = new SearchIndexWriter({ client: client as SearchIndexWorkerClient })
    await writer.initialize('/tmp/search-index-writer-test.db')

    const outcome = await Promise.race([
      writer.withPausedAdmission('indexed-source.reset.file-provider', async () => {
        await writer.execWrite([{ sql: 'DELETE FROM scan_progress', args: [] }], 'single')
        return 'completed'
      }),
      new Promise<string>((resolve) => setTimeout(() => resolve('self-deadlock'), 1_000))
    ])

    expect(outcome).toBe('completed')
    expect(client.execWrite).toHaveBeenCalledOnce()
    expect(writer.getStatus().admissionPaused).toBe(false)
  })

  it('still holds foreign writes until the pausing operation resumes', async () => {
    let releasePause!: () => void
    const pauseGate = new Promise<void>((resolve) => {
      releasePause = resolve
    })
    const client = createClient()
    const writer = new SearchIndexWriter({ client: client as SearchIndexWorkerClient })
    await writer.initialize('/tmp/search-index-writer-test.db')

    const order: string[] = []
    const paused = writer.withPausedAdmission('indexed-source.reset.file-provider', async () => {
      await writer.execWrite([{ sql: 'DELETE FROM scan_progress', args: [] }], 'single')
      order.push('own-write')
      await pauseGate
      order.push('resume')
      return 'completed'
    })
    await vi.waitFor(() => expect(order).toContain('own-write'))

    const foreign = writer
      .indexItems('file-provider', [indexedItem('file:/tmp/foreign.txt')])
      .then(() => order.push('foreign-write'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(client.applyProviderItems).not.toHaveBeenCalled()

    releasePause()
    await expect(paused).resolves.toBe('completed')
    await foreign

    expect(order).toEqual(['own-write', 'resume', 'foreign-write'])
    expect(writer.getStatus().admissionPaused).toBe(false)
  })

  it('routes the reset shape through withPausedSelectedAdmission without deadlocking', async () => {
    const client = createClient()
    const writer = new SearchIndexWriter({ client: client as SearchIndexWorkerClient })
    await writer.initialize('/tmp/search-index-writer-test.db')
    const router = new SourceScopedIndexWriterRouter({
      runtime: writer,
      legacy: writer,
      visibilityBarrier: { waitUntilReadable: async () => undefined },
      commitHub: new SearchIndexCommitHub()
    })

    const outcome = await Promise.race([
      router.withPausedSelectedAdmission(
        'file-provider',
        async () => {
          // What FileProviderRuntimeResetService.clearScanProgress does when the split is on.
          await writer.execWrite([{ sql: 'DELETE FROM scan_progress', args: [] }], 'single')
          return 'reset-done'
        },
        1_000
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve('self-deadlock'), 1_500))
    ])

    expect(outcome).toBe('reset-done')
  })
})

/**
 * Admission barrier probe: the first physical request parks on a gate the test holds, every
 * later request runs to completion synchronously, and the probe records how many requests the
 * client saw *inside* one call at the same time (`maxActive`). That is the only place the
 * "one physical write at a time" contract can be observed.
 */
function createBoundedAdmissionProbe() {
  const calls: string[] = []
  let active = 0
  let maxActive = 0
  let releaseFirst!: () => void
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })

  const enter = async (label: string): Promise<void> => {
    calls.push(label)
    active += 1
    maxActive = Math.max(maxActive, active)
    if (calls.length === 1) await firstGate
    active -= 1
  }

  const client = {
    init: vi.fn(async () => undefined),
    applyProviderItems: vi.fn(async (_sourceId: string, items: SearchIndexItem[]) => {
      await enter(`normal:${items[0]?.itemId ?? ''}`)
      return { removedItems: 0, indexedItems: 1 }
    }),
    persistAndApplyProviderItems: vi.fn(async () => {
      await enter('background')
      return { persistedCount: 0, summary: { removedItems: 0, indexedItems: 0 } }
    }),
    drain: vi.fn(async () => undefined),
    getPendingCount: vi.fn(() => 0),
    shutdown: vi.fn(async () => undefined)
  }

  return {
    client,
    calls,
    releaseFirst,
    get maxActive(): number {
      return maxActive
    }
  }
}

function fileRecords(paths: string[]): UpsertFileRecord[] {
  return paths.map((filePath) => ({
    path: filePath,
    name: filePath.split('/').at(-1) ?? filePath,
    mtime: 0,
    ctime: 0,
    lastIndexedAt: 0,
    isDir: false,
    type: 'file'
  }))
}

describe('SearchIndexWriter bounded admission capacity', () => {
  it('runs one physical request at a time and admits only two waiters ahead of the rest', async () => {
    const probe = createBoundedAdmissionProbe()
    const writer = new SearchIndexWriter({
      client: probe.client as unknown as SearchIndexWorkerClient
    })
    await writer.initialize('/tmp/search-index-writer-test.db')

    const writes = Array.from({ length: 6 }, (_unused, index) =>
      writer.indexItems('file-provider', [indexedItem(`file:/tmp/queued-${index}.txt`)])
    )

    // Six simultaneous producers: exactly one runs, two hold a queue slot, and the remaining
    // three wait outside the queue for a capacity pulse instead of piling into the worker.
    await vi.waitFor(() => {
      const status = writer.getStatus()
      expect(status.activeAdmissions).toBe(1)
      expect(status.waitingAdmissions).toBe(2)
      expect(status.capacityWaiters).toBe(3)
    })

    probe.releaseFirst()
    await expect(Promise.all(writes)).resolves.toEqual([1, 1, 1, 1, 1, 1])

    // Every request reached the client, and the client never saw two of them at once.
    expect(probe.client.applyProviderItems).toHaveBeenCalledTimes(6)
    expect(probe.maxActive).toBe(1)
    expect(probe.calls).toHaveLength(6)
    expect(writer.getStatus()).toMatchObject({
      activeAdmissions: 0,
      waitingAdmissions: 0,
      capacityWaiters: 0
    })
  })

  it('lets queued normal work overtake queued background work without letting background fill the queue', async () => {
    const probe = createBoundedAdmissionProbe()
    const writer = new SearchIndexWriter({
      client: probe.client as unknown as SearchIndexWorkerClient
    })
    await writer.initialize('/tmp/search-index-writer-test.db')

    const inFlight = writer.indexItems('file-provider', [indexedItem('file:/tmp/normal-1.txt')])
    const queuedBackground = writer.persistAndApplyProviderItems(
      fileRecords(['/tmp/background-1.txt']),
      'file-provider',
      [indexedItem('file:/tmp/background-1.txt')]
    )
    // Second background producer: the reserved-for-foreground slot cannot be spent on it.
    const capacityWaitingBackground = writer.persistAndApplyProviderItems(
      fileRecords(['/tmp/background-2.txt']),
      'file-provider',
      [indexedItem('file:/tmp/background-2.txt')]
    )
    const queuedNormal = writer.indexItems('file-provider', [indexedItem('file:/tmp/normal-2.txt')])

    await vi.waitFor(() => {
      const status = writer.getStatus()
      expect(status.waitingAdmissions).toBe(2)
      expect(status.capacityWaiters).toBe(1)
    })

    probe.releaseFirst()
    await Promise.all([inFlight, queuedBackground, capacityWaitingBackground, queuedNormal])

    // The normal producer that arrived LAST still runs before both background producers.
    expect(probe.calls).toEqual([
      'normal:file:/tmp/normal-1.txt',
      'normal:file:/tmp/normal-2.txt',
      'background',
      'background'
    ])
    expect(probe.maxActive).toBe(1)
  })

  it('rejects queued waiters and capacity waiters on shutdown instead of leaving them pending', async () => {
    const probe = createBoundedAdmissionProbe()
    const writer = new SearchIndexWriter({
      client: probe.client as unknown as SearchIndexWorkerClient
    })
    await writer.initialize('/tmp/search-index-writer-test.db')

    const inFlight = writer.indexItems('file-provider', [indexedItem('file:/tmp/in-flight.txt')])
    const queuedBackground = writer.persistAndApplyProviderItems(
      fileRecords(['/tmp/background-1.txt']),
      'file-provider',
      [indexedItem('file:/tmp/background-1.txt')]
    )
    const capacityWaitingBackground = writer.persistAndApplyProviderItems(
      fileRecords(['/tmp/background-2.txt']),
      'file-provider',
      [indexedItem('file:/tmp/background-2.txt')]
    )
    const queuedNormal = writer.indexItems('file-provider', [indexedItem('file:/tmp/normal-2.txt')])

    await vi.waitFor(() => {
      const status = writer.getStatus()
      expect(status.waitingAdmissions).toBe(2)
      expect(status.capacityWaiters).toBe(1)
    })

    const shutdown = writer.beginShutdown()
    expect(probe.client.shutdown).toHaveBeenCalledTimes(1)

    await expect(queuedNormal).rejects.toThrow('SEARCH_INDEX_WRITER_CLOSED')
    await expect(queuedBackground).rejects.toThrow('SEARCH_INDEX_WRITER_CLOSED')
    await expect(capacityWaitingBackground).rejects.toThrow('SEARCH_INDEX_WRITER_CLOSED')
    // Only the request that was already running reached the client.
    expect(probe.client.applyProviderItems).toHaveBeenCalledTimes(1)
    expect(probe.client.persistAndApplyProviderItems).not.toHaveBeenCalled()

    probe.releaseFirst()
    await expect(inFlight).resolves.toBe(1)
    await expect(shutdown).resolves.toBeUndefined()
    expect(writer.getStatus().readiness).toBe('closed')
  })
})

describe('SearchIndexWriter redundant index retirement', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function createRetirementClient() {
    return {
      init: vi.fn(async () => undefined),
      execWrite: vi.fn(async () => []),
      shutdown: vi.fn(async () => undefined),
      drain: vi.fn(async () => undefined),
      getPendingCount: vi.fn(() => 0)
    }
  }

  it('drops the redundant keyword and meta indexes in the background a minute after the worker is ready', async () => {
    vi.useFakeTimers()
    const client = createRetirementClient()
    const writer = new SearchIndexWriter({ client: client as unknown as SearchIndexWorkerClient })
    await writer.initialize('/tmp/search-index-writer-test.db')

    // Never on the readiness path: the drop reads every page it frees.
    expect(client.execWrite).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(client.execWrite).toHaveBeenCalledWith(
      [
        { sql: 'DROP INDEX IF EXISTS idx_keyword_mappings_provider_item', args: [] },
        { sql: 'DROP INDEX IF EXISTS idx_keyword_mappings_keyword', args: [] },
        { sql: 'DROP INDEX IF EXISTS idx_keyword_mappings_provider_cursor', args: [] },
        { sql: 'DROP INDEX IF EXISTS idx_search_index_meta_updated_at', args: [] }
      ],
      'single'
    )
  })

  it('leaves the index for the next session while index maintenance is busy', async () => {
    const client = createRetirementClient()
    const writer = new SearchIndexWriter({ client: client as unknown as SearchIndexWorkerClient })
    await writer.initialize('/tmp/search-index-writer-test.db')

    beginForegroundSearchActivity('index-retirement-test')
    try {
      await expect(writer.retireRedundantIndexes()).resolves.toBe(false)
    } finally {
      endForegroundSearchActivity('index-retirement-test')
      markSearchActivity(0)
    }
    expect(client.execWrite).not.toHaveBeenCalled()
  })

  it('does not drop once shutdown has begun', async () => {
    vi.useFakeTimers()
    const client = createRetirementClient()
    const writer = new SearchIndexWriter({ client: client as unknown as SearchIndexWorkerClient })
    await writer.initialize('/tmp/search-index-writer-test.db')

    await writer.beginShutdown()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(client.execWrite).not.toHaveBeenCalled()
  })
})

describe('SearchIndexWriter A8 bounded .corrupt recovery snapshots', () => {
  const tempDirs: string[] = []

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'search-index-a8-corrupt-'))
    tempDirs.push(dir)
    return dir
  }

  async function exists(filePath: string): Promise<boolean> {
    try {
      await access(filePath)
      return true
    } catch {
      return false
    }
  }

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps at most one newest corrupt snapshot group and deletes older backups without touching active or sibling files', async () => {
    const dir = await makeTempDir()
    const dbPath = join(dir, 'search-index.db')
    const activeWal = join(dir, 'search-index.db-wal')
    const otherDbCorrupt = join(dir, 'database.db.corrupt')

    const oldMain = join(dir, 'search-index.db.corrupt.1')
    const oldWal = join(dir, 'search-index.db-wal.corrupt.1')
    const midMain = join(dir, 'search-index.db.corrupt.2')
    const newMain = join(dir, 'search-index.db.corrupt.3')
    const newWal = join(dir, 'search-index.db-wal.corrupt.3')

    await writeFile(dbPath, Buffer.alloc(1024))
    await writeFile(activeWal, Buffer.alloc(256))
    await writeFile(otherDbCorrupt, Buffer.alloc(512))
    await writeFile(oldMain, Buffer.alloc(2048))
    await writeFile(oldWal, Buffer.alloc(512))
    await writeFile(midMain, Buffer.alloc(2048))
    await writeFile(newMain, Buffer.alloc(2048))
    await writeFile(newWal, Buffer.alloc(512))

    await utimes(oldMain, new Date(1_000_000), new Date(1_000_000))
    await utimes(oldWal, new Date(1_000_000), new Date(1_000_000))
    await utimes(midMain, new Date(2_000_000), new Date(2_000_000))
    await utimes(newMain, new Date(3_000_000), new Date(3_000_000))
    await utimes(newWal, new Date(3_000_000), new Date(3_000_000))

    const summary = await pruneCorruptRecoverySnapshots(dbPath, { maxBytes: 1024 * 1024 })
    expect(summary).toEqual({
      kept: 1,
      removed: 2,
      removedFiles: 3,
      reclaimedBytes: 4608
    })

    expect(await exists(newMain)).toBe(true)
    expect(await exists(newWal)).toBe(true)
    expect(await exists(oldMain)).toBe(false)
    expect(await exists(oldWal)).toBe(false)
    expect(await exists(midMain)).toBe(false)
    expect(await exists(dbPath)).toBe(true)
    expect(await exists(activeWal)).toBe(true)
    expect(await exists(otherDbCorrupt)).toBe(true)
  })

  it('drops even the newest corrupt snapshot when retaining it would exceed the storage cap', async () => {
    const dir = await makeTempDir()
    const dbPath = join(dir, 'search-index.db')
    const newest = join(dir, 'search-index.db.corrupt')
    const older = join(dir, 'search-index.db.corrupt.prev')

    await writeFile(dbPath, Buffer.alloc(6_000))
    await writeFile(newest, Buffer.alloc(5_000))
    await writeFile(older, Buffer.alloc(4_000))
    await utimes(older, new Date(1_000_000), new Date(1_000_000))
    await utimes(newest, new Date(2_000_000), new Date(2_000_000))

    const summary = await pruneCorruptRecoverySnapshots(dbPath, { maxBytes: 10_000 })
    expect(summary).toEqual({
      kept: 0,
      removed: 2,
      removedFiles: 2,
      reclaimedBytes: 9_000
    })
    expect(await exists(newest)).toBe(false)
    expect(await exists(older)).toBe(false)
    expect(await exists(dbPath)).toBe(true)
  })

  it('prunes stale corrupt snapshots during SearchIndexWriter.initialize', async () => {
    const dir = await makeTempDir()
    const dbPath = join(dir, 'search-index.db')
    const stale = join(dir, 'search-index.db.corrupt.stale')
    const latest = join(dir, 'search-index.db.corrupt.latest')

    await writeFile(dbPath, Buffer.alloc(512))
    await writeFile(stale, Buffer.alloc(1024))
    await writeFile(latest, Buffer.alloc(1024))
    await utimes(stale, new Date(1_000_000), new Date(1_000_000))
    await utimes(latest, new Date(2_000_000), new Date(2_000_000))

    const client: Pick<SearchIndexWorkerClient, 'init' | 'execWrite' | 'getPendingCount'> = {
      init: vi.fn(async () => undefined),
      execWrite: vi.fn(async () => []),
      getPendingCount: vi.fn(() => 0)
    }
    const writer = new SearchIndexWriter({ client: client as unknown as SearchIndexWorkerClient })
    await writer.initialize(dbPath)

    expect(client.init).toHaveBeenCalledWith(dbPath)
    expect(await exists(stale)).toBe(false)
    expect(await exists(latest)).toBe(true)
  })
})
