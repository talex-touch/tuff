import type {
  IndexedSource,
  IndexedSourceDelta,
  IndexedSourceDescriptor,
  IndexedSourceHealth,
  IndexedSourceRecordBatch,
  IndexedSourceRoot,
  IndexedSourceRuntimeTaskState
} from '@talex-touch/utils/search'
import {
  IndexedSourceReconcileReasons,
  IndexedSourceResetReasons,
  IndexedSourceScanReasons,
  IndexedSourceTaskRunGate
} from '@talex-touch/utils/search'
import type { IndexStoreAdapter } from './indexing-store-adapter'
import type { Mock } from 'vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IndexingRootPolicy } from './indexing-root-policy'
import { IndexingRuntime, type IndexingRuntimeSourceWriterRouter } from './indexing-runtime'
import { IndexingSourceMutationGate } from './indexing-source-mutation-gate'

const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  error: vi.fn()
}))

vi.mock('@talex-touch/utils/common/logger', () => ({
  getLogger: () => loggerMock
}))

const descriptor: IndexedSourceDescriptor = {
  id: 'test-source',
  kind: 'file',
  displayName: 'Test Source',
  platforms: ['darwin', 'win32', 'linux'],
  priority: 'deferred',
  storage: 'sqlite-index',
  privacy: 'low',
  capabilities: {
    scan: true,
    watch: true,
    reconcile: true,
    clear: true,
    open: true
  },
  admission: {
    owner: 'core',
    permissionScopes: ['file-system'],
    defaultState: 'enabled',
    clearable: true,
    rebuildable: true
  }
}

const readyHealth: IndexedSourceHealth = {
  status: 'ready',
  permissionState: 'granted',
  itemCount: 12,
  watchState: 'active',
  reconcileState: 'idle',
  lastIndexedAt: 1700000000000
}

function buildSource(
  overrides: Partial<IndexedSource> & {
    descriptor?: IndexedSourceDescriptor
    health?: IndexedSourceHealth
    roots?: IndexedSourceRoot[]
  } = {}
): IndexedSource {
  const sourceDescriptor = overrides.descriptor ?? descriptor
  const roots =
    overrides.roots ??
    ([
      {
        sourceId: sourceDescriptor.id,
        path: '/tmp/tuff-source',
        permissionState: 'granted',
        watchDepth: 2
      }
    ] satisfies IndexedSourceRoot[])

  return {
    descriptor: sourceDescriptor,
    getHealth: async () => overrides.health ?? readyHealth,
    getRoots: async () => roots,
    async *scan() {},
    ...overrides
  }
}

describe('indexingRuntime', () => {
  let runtime: IndexingRuntime
  let store: {
    applyBatch: Mock<IndexStoreAdapter['applyBatch']>
    applyDelta: Mock<IndexStoreAdapter['applyDelta']>
    clearSource: Mock<IndexStoreAdapter['clearSource']>
    replaceSource: Mock<IndexStoreAdapter['replaceSource']>
    beginSourceReplacement: Mock<IndexStoreAdapter['beginSourceReplacement']>
    stageSourceReplacement: Mock<IndexStoreAdapter['stageSourceReplacement']>
    commitSourceReplacement: Mock<IndexStoreAdapter['commitSourceReplacement']>
    abortSourceReplacement: Mock<IndexStoreAdapter['abortSourceReplacement']>
    cleanupSource: Mock<IndexStoreAdapter['cleanupSource']>
    countSource: Mock<IndexStoreAdapter['countSource']>
  }

  beforeEach(() => {
    vi.clearAllMocks()
    store = {
      applyBatch: vi.fn(async () => {}),
      applyDelta: vi.fn(async () => {}),
      clearSource: vi.fn(async () => ({ sourceId: 'test-source', removedIndexedItems: 0 })),
      replaceSource: vi.fn(async () => ({
        sourceId: 'test-source',
        recordCount: 0,
        indexedItemCount: 0,
        removedIndexedItems: 0
      })),
      beginSourceReplacement: vi.fn(async (sourceId) => ({
        sourceId,
        replacementId: 'replacement'
      })),
      stageSourceReplacement: vi.fn(async (_session, records) => records.length),
      commitSourceReplacement: vi.fn(async (session, totals) => ({
        sourceId: session.sourceId,
        ...totals,
        removedIndexedItems: 0
      })),
      abortSourceReplacement: vi.fn(async () => {}),
      cleanupSource: vi.fn(async () => ({ sourceId: 'test-source', removedOrphanedKeywords: 0 })),
      countSource: vi.fn(async () => 0)
    }
    runtime = new IndexingRuntime({ store: store })
  })
  it('registers sources once and returns descriptors', () => {
    const source = buildSource()

    expect(runtime.registerSource(source)).toBe(true)
    expect(runtime.registerSource(source)).toBe(false)
    expect(runtime.listDescriptors()).toEqual([descriptor])
  })

  it('warns when descriptor capabilities do not match source handlers', () => {
    runtime.registerSource(buildSource())

    expect(loggerMock.warn).toHaveBeenCalledWith(
      "Indexed source 'test-source' has lifecycle contract issues",
      {
        meta: {
          issues:
            'watch-capability-missing-handler, reconcile-capability-missing-handler, clear-capability-missing-handler, open-capability-missing-handler'
        }
      }
    )
  })

  it('warns when descriptor admission policy is not ready', () => {
    runtime.registerSource(
      buildSource({
        descriptor: {
          ...descriptor,
          id: 'unsafe-browser-bookmarks',
          kind: 'browser-bookmark',
          privacy: 'high',
          admission: {
            owner: 'official-plugin',
            permissionScopes: ['browser-data', 'file-system'],
            defaultState: 'enabled',
            requiresUserConsent: false,
            clearable: true,
            rebuildable: true
          }
        }
      })
    )

    expect(loggerMock.warn).toHaveBeenCalledWith(
      "Indexed source 'unsafe-browser-bookmarks' has admission contract issues",
      {
        meta: {
          issues: 'high-privacy-requires-explicit-enable'
        }
      }
    )
  })

  it('aggregates source health diagnostics', async () => {
    runtime.registerSource(buildSource())
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'browser-bookmarks', kind: 'browser-bookmark' },
        health: {
          status: 'degraded',
          permissionState: 'promptable',
          itemCount: 0,
          watchState: 'pending-permission',
          reconcileState: 'scheduled',
          reason: 'Bookmarks file not found'
        }
      })
    )

    const diagnostics = await runtime.getDiagnostics()

    expect(diagnostics.summary.total).toBe(2)
    expect(diagnostics.summary.ready).toBe(1)
    expect(diagnostics.summary.degraded).toBe(1)
    expect(diagnostics.summary.byStatus.ready).toBe(1)
    expect(diagnostics.sources.map((source) => source.descriptor.id)).toEqual([
      'test-source',
      'browser-bookmarks'
    ])
    expect(diagnostics.sources[0].lifecycleIssues).toEqual([
      'watch-capability-missing-handler',
      'reconcile-capability-missing-handler',
      'clear-capability-missing-handler',
      'open-capability-missing-handler'
    ])
    expect(diagnostics.sources[0].admissionIssues).toEqual([])
  })

  it('exposes source admission issues in diagnostics', async () => {
    runtime.registerSource(
      buildSource({
        descriptor: {
          ...descriptor,
          id: 'unsafe-browser-bookmarks',
          kind: 'browser-bookmark',
          privacy: 'high',
          admission: {
            owner: 'third-party-plugin',
            permissionScopes: ['browser-data'],
            defaultState: 'enabled',
            requiresUserConsent: false,
            clearable: true,
            rebuildable: true
          }
        }
      })
    )

    const diagnostics = await runtime.getDiagnostics()

    expect(diagnostics.sources[0].admissionIssues).toEqual([
      'high-privacy-requires-explicit-enable',
      'browser-data-requires-official-plugin'
    ])
  })

  it('aggregates optional source evidence diagnostics', async () => {
    runtime.registerSource(
      buildSource({
        getEvidence: async () => [
          {
            id: 'test-source:sub-source',
            label: 'Sub source',
            status: 'ready',
            itemCount: 3
          }
        ]
      })
    )

    const diagnostics = await runtime.getDiagnostics()

    expect(diagnostics.sources[0].evidence).toEqual([
      expect.objectContaining({
        id: 'test-source:sub-source',
        itemCount: 3
      })
    ])
  })

  it('aggregates optional source progress diagnostics', async () => {
    runtime.registerSource(
      buildSource({
        getProgress: async () => ({
          sourceId: 'test-source',
          stage: 'indexing',
          status: 'estimated',
          current: 20,
          total: 100,
          progress: 20,
          startedAt: 1,
          updatedAt: 2,
          estimatedRemainingMs: 4000,
          estimatedCompletionAt: 6000,
          averageItemsPerSecond: 20,
          speedSampleCount: 2,
          estimateBasis: 'stage-speed'
        })
      })
    )

    const diagnostics = await runtime.getDiagnostics()

    expect(diagnostics.sources[0].progress).toMatchObject({
      sourceId: 'test-source',
      stage: 'indexing',
      status: 'estimated',
      progress: 20,
      estimatedRemainingMs: 4000,
      estimateBasis: 'stage-speed'
    })
  })

  it('updates root policy from source diagnostics', async () => {
    const rootPolicy = new IndexingRootPolicy()
    runtime = new IndexingRuntime({ store: store, rootPolicy })
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'file-provider' },
        roots: [
          {
            sourceId: 'file-provider',
            path: '/tmp/files',
            permissionState: 'granted'
          }
        ]
      })
    )

    await runtime.getDiagnostics()

    expect(rootPolicy.resolveFileSearchRoots().roots).toEqual([
      expect.objectContaining({
        sourceId: 'file-provider',
        path: '/tmp/files'
      })
    ])
  })

  it('scopes source diagnostics and root policy to the requested source only', async () => {
    const rootPolicy = new IndexingRootPolicy()
    runtime = new IndexingRuntime({ store: store, rootPolicy })
    const unrelatedGetHealth = vi.fn(async () => readyHealth)
    const targetRoots: IndexedSourceRoot[] = [
      {
        sourceId: 'file-provider',
        path: '/tmp/target',
        permissionState: 'granted'
      }
    ]
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'file-provider' },
        health: {
          status: 'degraded',
          permissionState: 'promptable',
          itemCount: 3,
          watchState: 'pending-permission',
          reconcileState: 'scheduled',
          reason: 'target-needs-permission'
        },
        roots: targetRoots,
        getEvidence: async () => [
          {
            id: 'target:sub-source',
            label: 'Target sub source',
            status: 'ready',
            itemCount: 3
          }
        ]
      })
    )
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'browser-bookmarks', kind: 'browser-bookmark' },
        getHealth: unrelatedGetHealth,
        roots: [
          {
            sourceId: 'browser-bookmarks',
            path: '/tmp/unrelated',
            permissionState: 'granted'
          }
        ]
      })
    )

    const diagnostics = await runtime.getSourceDiagnostics('file-provider')

    expect(diagnostics?.descriptor.id).toBe('file-provider')
    expect(diagnostics?.health).toMatchObject({
      status: 'degraded',
      reason: 'target-needs-permission'
    })
    expect(diagnostics?.roots).toEqual(targetRoots)
    expect(diagnostics?.evidence).toEqual([
      expect.objectContaining({ id: 'target:sub-source', itemCount: 3 })
    ])
    // The point of a scoped request: no other source is read at all.
    expect(unrelatedGetHealth).not.toHaveBeenCalled()
    // Only the requested source's roots may reach the shared search-root policy.
    expect(rootPolicy.resolveFileSearchRoots().roots).toEqual([
      expect.objectContaining({
        sourceId: 'file-provider',
        path: '/tmp/target'
      })
    ])
    expect(rootPolicy.resolveSourceRoots('browser-bookmarks').roots).toEqual([])
  })

  it('returns nothing for an unregistered source without reading the registered ones', async () => {
    const getHealth = vi.fn(async () => readyHealth)
    runtime.registerSource(buildSource({ getHealth }))

    await expect(runtime.getSourceDiagnostics('missing-source')).resolves.toBeUndefined()

    expect(getHealth).not.toHaveBeenCalled()
  })

  it('hydrates scoped source diagnostics with the requested source task state', async () => {
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'target' },
        async *scan() {
          throw new Error('target-scan-failure')
        }
      })
    )
    runtime.registerSource(buildSource({ descriptor: { ...descriptor, id: 'unrelated' } }))

    await expect(
      runtime.scanSource('target', IndexedSourceScanReasons.ManualRebuild)
    ).rejects.toThrow('target-scan-failure')

    const diagnostics = await runtime.getSourceDiagnostics('target')

    expect(diagnostics?.lastScan).toMatchObject({ error: 'target-scan-failure' })
    expect(diagnostics?.recentTasks?.[0]).toMatchObject({
      kind: 'scan',
      status: 'failed',
      error: 'target-scan-failure'
    })
  })

  it('carries the requested source run-gate state into scoped diagnostics', async () => {
    let releaseReset!: () => void
    const resetBlocked = new Promise<void>((resolve) => {
      releaseReset = resolve
    })
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'target' },
        resetIndex: async () => {
          await resetBlocked
          return {
            sourceId: 'target',
            reason: IndexedSourceResetReasons.HealthRepair,
            clearedSearchIndex: false,
            clearedScanProgress: true,
            startedAt: 1700000000000,
            completedAt: 1700000000100
          }
        }
      })
    )

    const inFlight = runtime.resetSourceRuntimeState('target', {
      reason: IndexedSourceResetReasons.HealthRepair,
      clearScanProgress: true
    })
    const gated = await runtime.resetSourceRuntimeState('target', {
      reason: IndexedSourceResetReasons.UserClear,
      clearSearchIndex: true
    })

    expect(gated).toMatchObject({ error: 'reset-already-running' })

    const diagnostics = await runtime.getSourceDiagnostics('target')

    expect(diagnostics?.taskRunGate).toEqual([
      expect.objectContaining({
        sourceId: 'target',
        kind: 'reset',
        blockedCount: 1,
        lastBlockedReason: 'already-running'
      })
    ])

    releaseReset()
    await inFlight
  })

  it('converts health failures into source-level error diagnostics', async () => {
    runtime.registerSource(
      buildSource({
        getHealth: async () => {
          throw new Error('health failed')
        }
      })
    )

    const diagnostics = await runtime.getDiagnostics()

    expect(diagnostics.summary.unavailable).toBe(1)
    expect(diagnostics.sources[0].health.status).toBe('error')
    expect(diagnostics.sources[0].health.lastError).toBe('health failed')
  })

  it('routes watch events by source id when provided', async () => {
    const handleWatchEvent = vi.fn(async () => [
      { sourceId: 'test-source', action: 'change' as const, path: '/tmp/tuff-source/a.txt' }
    ])
    runtime.registerSource(buildSource({ handleWatchEvent }))

    const deltas = await runtime.routeWatchEvent({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt',
      occurredAt: 1700000000000
    })

    expect(handleWatchEvent).toHaveBeenCalledTimes(1)
    expect(deltas).toHaveLength(1)
  })

  it('skips source-id watch routing when the source ownership filter rejects the path', async () => {
    const handleWatchEvent = vi.fn(async () => [
      { sourceId: 'test-source', action: 'change' as const, path: '/tmp/tuff-source/a.txt' }
    ])
    runtime.registerSource(
      buildSource({
        handleWatchEvent,
        shouldHandleWatchEvent: (event) => event.path.startsWith('/tmp/tuff-source/')
      })
    )

    const result = await runtime.routeWatchEventWithResult({
      sourceId: 'test-source',
      action: 'change',
      path: '/Applications/App.app',
      occurredAt: 1700000000000
    })

    expect(handleWatchEvent).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      matchedSources: 1,
      handledSources: 0,
      skippedSources: 1,
      skipped: [
        {
          sourceId: 'test-source',
          reason: 'source-watch-filtered'
        }
      ],
      deltas: []
    })
  })

  it('decides root ownership before reading health or writing task state for a scoped watch event', async () => {
    // The app source's health read is a full FTS count on the single read worker. Every file event
    // used to buy one — plus a task-history write — before the root check turned it away, which
    // a single tuffex build (~2,700 dist paths) turned into ~14 minutes of a saturated worker.
    const getHealth = vi.fn(async () => readyHealth)
    const getRoots = vi.fn(
      async (): Promise<IndexedSourceRoot[]> => [
        { sourceId: 'apps', path: '/Applications', permissionState: 'not-required' }
      ]
    )
    const handleWatchEvent = vi.fn(async (event: { path: string }) => [
      { sourceId: 'apps', action: 'change' as const, path: event.path }
    ])
    const taskStateStore = {
      load: vi.fn(async () => undefined),
      save: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
      clear: vi.fn(async () => undefined)
    }
    runtime = new IndexingRuntime({ store: store, taskStateStore: taskStateStore as never })
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'apps', kind: 'app' },
        getHealth,
        getRoots,
        handleWatchEvent
      })
    )

    const outside = await runtime.routeWatchEventWithResult({
      sourceId: 'apps',
      action: 'change',
      path: '/Users/demo/Workspace/tuffex/dist/index.mjs',
      occurredAt: 1700000000000
    })

    // Same answer the full route gives for a path outside the roots...
    expect(outside).toEqual({
      deltas: [],
      matchedSources: 1,
      handledSources: 0,
      failedSources: 0,
      skippedSources: 1,
      appliedDeltas: 0,
      failedDeltas: 0,
      skippedDeltas: 0,
      errors: [],
      skipped: [{ sourceId: 'apps', reason: 'source-watch-filtered' }],
      deltaSummaries: []
    })
    // ...reached from the current roots alone.
    expect(getRoots).toHaveBeenCalledTimes(1)
    expect(getHealth).not.toHaveBeenCalled()
    expect(handleWatchEvent).not.toHaveBeenCalled()
    expect(taskStateStore.save).not.toHaveBeenCalled()

    // An event inside the root still reads current health and records its outcome in memory, but a
    // watch result no longer writes task history inline: the durable write is coalesced and shows
    // up only once the runtime drains its deferred task-state writes.
    await runtime.routeWatchEventWithResult({
      sourceId: 'apps',
      action: 'change',
      path: '/Applications/Probe.app',
      occurredAt: 1700000000001
    })

    expect(getHealth).toHaveBeenCalledTimes(1)
    expect(handleWatchEvent).toHaveBeenCalledTimes(1)
    expect(taskStateStore.save).not.toHaveBeenCalled()
    await runtime.drainTaskStateWrites()
    expect(taskStateStore.save).toHaveBeenCalledTimes(1)
  })

  it('falls through to the full route when the roots cannot be read', async () => {
    const getHealth = vi.fn(async () => readyHealth)
    runtime.registerSource(
      buildSource({
        getHealth,
        getRoots: async () => {
          throw new Error('roots unavailable')
        },
        handleWatchEvent: vi.fn(async () => [])
      })
    )

    const result = await runtime.routeWatchEventWithResult({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt',
      occurredAt: 1700000000000
    })

    // The diagnostic path owns the failure: it reads health and reports the event as filtered,
    // exactly as before the root pre-check existed.
    expect(getHealth).toHaveBeenCalledTimes(1)
    expect(result.skipped).toEqual([{ sourceId: 'test-source', reason: 'source-watch-filtered' }])
  })

  it('skips watch routing for disabled or admission-invalid sources', async () => {
    const handleWatchEvent = vi.fn(async () => [
      {
        sourceId: 'disabled-browser-bookmarks',
        action: 'change' as const,
        path: '/browser/Bookmarks'
      }
    ])
    runtime.registerSource(
      buildSource({
        descriptor: {
          ...descriptor,
          id: 'disabled-browser-bookmarks',
          kind: 'browser-bookmark',
          privacy: 'high',
          admission: {
            owner: 'official-plugin',
            permissionScopes: ['browser-data', 'file-system'],
            defaultState: 'disabled',
            requiresUserConsent: true,
            clearable: true,
            rebuildable: true
          }
        },
        health: {
          status: 'disabled',
          permissionState: 'promptable',
          itemCount: 0,
          watchState: 'pending-permission',
          reconcileState: 'idle'
        },
        roots: [
          {
            sourceId: 'disabled-browser-bookmarks',
            path: '/browser',
            permissionState: 'promptable'
          }
        ],
        handleWatchEvent
      })
    )

    const result = await runtime.routeWatchEventWithResult({
      sourceId: 'disabled-browser-bookmarks',
      action: 'change',
      path: '/browser/Default/Bookmarks',
      occurredAt: 1700000000000
    })

    expect(handleWatchEvent).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      matchedSources: 1,
      handledSources: 0,
      skippedSources: 1,
      skipped: [
        {
          sourceId: 'disabled-browser-bookmarks',
          reason: 'health:disabled'
        }
      ],
      deltas: []
    })

    const diagnostics = await runtime.getDiagnostics()
    expect(
      diagnostics.sources.find((source) => source.descriptor.id === 'disabled-browser-bookmarks')
    ).toMatchObject({
      lastWatch: {
        action: 'change',
        path: '/browser/Default/Bookmarks',
        jobId: 'disabled-browser-bookmarks:watch:1',
        queuedAt: expect.any(Number),
        deltas: 0,
        appliedDeltas: 0,
        failedDeltas: 0,
        error: 'skipped:health:disabled'
      }
    })
  })

  it('routes root-matched watch events only to matching sources', async () => {
    const fileWatch = vi.fn(async () => [
      { sourceId: 'files', action: 'change' as const, path: '/tmp/files/report.md' }
    ])
    const appWatch = vi.fn(async () => [
      { sourceId: 'apps', action: 'change' as const, path: '/Applications/App.app' }
    ])

    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'files' },
        roots: [{ sourceId: 'files', path: '/tmp/files', permissionState: 'granted' }],
        handleWatchEvent: fileWatch
      })
    )
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'apps', kind: 'app' },
        roots: [{ sourceId: 'apps', path: '/Applications', permissionState: 'granted' }],
        handleWatchEvent: appWatch
      })
    )

    const deltas = await runtime.routeWatchEvent({
      action: 'change',
      path: '/tmp/files/report.md',
      occurredAt: 1700000000000
    })

    expect(fileWatch).toHaveBeenCalledTimes(1)
    expect(appWatch).not.toHaveBeenCalled()
    expect(deltas[0].sourceId).toBe('files')
  })

  it('skips root-matched watch events when the matched root is not granted', async () => {
    const handleWatchEvent = vi.fn(async () => [
      { sourceId: 'restricted-files', action: 'change' as const, path: '/restricted/report.md' }
    ])
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'restricted-files' },
        roots: [
          {
            sourceId: 'restricted-files',
            path: '/restricted',
            permissionState: 'denied'
          }
        ],
        handleWatchEvent
      })
    )

    const result = await runtime.routeWatchEventWithResult({
      action: 'change',
      path: '/restricted/report.md',
      occurredAt: 1700000000000
    })

    expect(handleWatchEvent).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      matchedSources: 1,
      handledSources: 0,
      skippedSources: 1,
      skipped: [
        {
          sourceId: 'restricted-files',
          reason: 'root-permission:denied'
        }
      ],
      deltas: []
    })

    const diagnostics = await runtime.getDiagnostics()
    expect(
      diagnostics.sources.find((source) => source.descriptor.id === 'restricted-files')
    ).toMatchObject({
      lastWatch: {
        path: '/restricted/report.md',
        jobId: 'restricted-files:watch:1',
        queuedAt: expect.any(Number),
        error: 'skipped:root-permission:denied'
      }
    })
  })

  it('resolves a source-scoped watch event against its own root before global health filtering', async () => {
    const handleWatchEvent = vi.fn(async () => [
      { sourceId: 'partial-permission', action: 'change' as const, path: '/tmp/granted/report.md' }
    ])
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'partial-permission' },
        health: {
          status: 'permission-required',
          permissionState: 'promptable',
          itemCount: 0,
          watchState: 'pending-permission',
          reconcileState: 'idle'
        },
        roots: [
          {
            sourceId: 'partial-permission',
            path: '/tmp/granted',
            permissionState: 'granted'
          },
          {
            sourceId: 'partial-permission',
            path: '/tmp/pending',
            permissionState: 'promptable'
          }
        ],
        handleWatchEvent
      })
    )

    const granted = await runtime.routeWatchEventWithResult({
      sourceId: 'partial-permission',
      action: 'change',
      path: '/tmp/granted/report.md',
      occurredAt: 1700000000000
    })

    expect(handleWatchEvent).toHaveBeenCalledTimes(1)
    expect(store.applyDelta).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: 'partial-permission',
        path: '/tmp/granted/report.md'
      })
    )
    expect(granted).toMatchObject({
      handledSources: 1,
      appliedDeltas: 1,
      skippedSources: 0,
      skipped: [],
      deltas: [{ sourceId: 'partial-permission', path: '/tmp/granted/report.md' }]
    })

    handleWatchEvent.mockClear()
    store.applyDelta.mockClear()

    const pending = await runtime.routeWatchEventWithResult({
      sourceId: 'partial-permission',
      action: 'change',
      path: '/tmp/pending/report.md',
      occurredAt: 1700000000000
    })

    expect(handleWatchEvent).not.toHaveBeenCalled()
    expect(store.applyDelta).not.toHaveBeenCalled()
    expect(pending).toMatchObject({
      handledSources: 0,
      skippedSources: 1,
      skipped: [
        {
          sourceId: 'partial-permission',
          reason: 'root-permission:promptable'
        }
      ],
      deltas: []
    })
  })

  it('applies a source-scoped watch delta without touching unrelated sources or optional evidence and progress', async () => {
    const delta: IndexedSourceDelta = {
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt'
    }
    const handleWatchEvent = vi.fn(async () => [delta])
    // A source-scoped route needs only the target source's CURRENT health and roots. Each getter
    // below represents a path the route must not read: the unrelated source's diagnostics (that
    // source may be stuck behind a permission prompt) and the optional evidence/progress hooks
    // (progress estimators and evidence collection must stay off the watch hot path). They throw
    // so that touching any of them fails the route outright instead of merely slowing it down.
    const unrelatedHealth = vi.fn<IndexedSource['getHealth']>(() => {
      throw new Error('scoped watch route must not read unrelated source health')
    })
    const unrelatedRoots = vi.fn<IndexedSource['getRoots']>(() => {
      throw new Error('scoped watch route must not read unrelated source roots')
    })
    const targetEvidence = vi.fn<NonNullable<IndexedSource['getEvidence']>>(() => {
      throw new Error('scoped watch route must not read target evidence')
    })
    const targetProgress = vi.fn<NonNullable<IndexedSource['getProgress']>>(() => {
      throw new Error('scoped watch route must not read target progress')
    })

    runtime.registerSource(
      buildSource({
        handleWatchEvent,
        getEvidence: targetEvidence,
        getProgress: targetProgress
      })
    )
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'unrelated-source' },
        roots: [
          { sourceId: 'unrelated-source', path: '/tmp/unrelated', permissionState: 'granted' }
        ],
        getHealth: unrelatedHealth,
        getRoots: unrelatedRoots,
        handleWatchEvent: vi.fn(async () => [])
      })
    )

    const result = await runtime.routeWatchEventWithResult({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt',
      occurredAt: 1700000000000
    })

    expect(result).toMatchObject({
      handledSources: 1,
      appliedDeltas: 1,
      deltas: [delta]
    })
    expect(store.applyDelta).toHaveBeenCalledWith(
      expect.objectContaining({ ...delta, mutationLeaseId: expect.any(String) })
    )
    expect(unrelatedHealth).not.toHaveBeenCalled()
    expect(unrelatedRoots).not.toHaveBeenCalled()
    expect(targetEvidence).not.toHaveBeenCalled()
    expect(targetProgress).not.toHaveBeenCalled()
  })

  it('routes an unscoped watch event across matching sources without reading optional evidence or progress', async () => {
    const delta: IndexedSourceDelta = {
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt'
    }
    const handleWatchEvent = vi.fn(async () => [delta])
    // Unscoped routing still evaluates every source's health and roots, but the per-source
    // evidence/progress hooks are diagnostic detail, not routing input: reading them here made an
    // estimator that never settles silently park the whole watch path.
    const targetEvidence = vi.fn<NonNullable<IndexedSource['getEvidence']>>(() => {
      throw new Error('unscoped watch route must not read optional evidence')
    })
    const targetProgress = vi.fn<NonNullable<IndexedSource['getProgress']>>(() => {
      throw new Error('unscoped watch route must not read optional progress')
    })

    runtime.registerSource(
      buildSource({
        handleWatchEvent,
        getEvidence: targetEvidence,
        getProgress: targetProgress
      })
    )

    const result = await runtime.routeWatchEventWithResult({
      action: 'change',
      path: '/tmp/tuff-source/a.txt',
      occurredAt: 1700000000000
    })

    expect(result).toMatchObject({
      matchedSources: 1,
      handledSources: 1,
      appliedDeltas: 1,
      deltas: [delta]
    })
    expect(targetEvidence).not.toHaveBeenCalled()
    expect(targetProgress).not.toHaveBeenCalled()
  })

  it('re-reads target health and roots on every scoped watch event so revoked access blocks the next mutation immediately', async () => {
    const delta: IndexedSourceDelta = {
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt'
    }
    const handleWatchEvent = vi.fn(async () => [delta])
    let health: IndexedSourceHealth = readyHealth
    let roots: IndexedSourceRoot[] = [
      {
        sourceId: 'test-source',
        path: '/tmp/tuff-source',
        permissionState: 'granted',
        watchDepth: 2
      }
    ]

    runtime.registerSource(
      buildSource({
        getHealth: async () => health,
        getRoots: async () => roots,
        handleWatchEvent
      })
    )

    await runtime.routeWatchEvent({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt',
      occurredAt: 1700000000000
    })
    expect(handleWatchEvent).toHaveBeenCalledTimes(1)
    expect(store.applyDelta).toHaveBeenCalledTimes(1)

    health = {
      status: 'disabled',
      permissionState: 'promptable',
      itemCount: 0,
      watchState: 'pending-permission',
      reconcileState: 'idle'
    }
    const disabled = await runtime.routeWatchEventWithResult({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt',
      occurredAt: 1700000000001
    })

    expect(handleWatchEvent).toHaveBeenCalledTimes(1)
    expect(store.applyDelta).toHaveBeenCalledTimes(1)
    expect(disabled.skipped).toEqual([{ sourceId: 'test-source', reason: 'health:disabled' }])

    health = readyHealth
    roots = [{ sourceId: 'test-source', path: '/tmp/tuff-source', permissionState: 'denied' }]
    const denied = await runtime.routeWatchEventWithResult({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt',
      occurredAt: 1700000000002
    })

    expect(handleWatchEvent).toHaveBeenCalledTimes(1)
    expect(store.applyDelta).toHaveBeenCalledTimes(1)
    expect(denied.skipped).toEqual([{ sourceId: 'test-source', reason: 'root-permission:denied' }])

    roots = [{ sourceId: 'test-source', path: '/tmp/tuff-source', permissionState: 'granted' }]
    await runtime.routeWatchEvent({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt',
      occurredAt: 1700000000003
    })
    expect(handleWatchEvent).toHaveBeenCalledTimes(2)
    expect(store.applyDelta).toHaveBeenCalledTimes(2)
  })

  it('applies watch deltas and drains the same mutation lease through the index store adapter', async () => {
    const delta: IndexedSourceDelta = {
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt'
    }
    const drainMutations = vi.fn(async () => undefined)
    runtime.registerSource(
      buildSource({
        handleWatchEvent: vi.fn(async () => [delta]),
        drainMutations
      })
    )

    await runtime.routeWatchEvent({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt',
      occurredAt: 1700000000000
    })

    const appliedDelta = store.applyDelta.mock.calls[0]?.[0]
    expect(appliedDelta).toMatchObject({ ...delta, mutationLeaseId: expect.any(String) })
    expect(drainMutations).toHaveBeenCalledWith({
      leaseId: appliedDelta?.mutationLeaseId,
      reason: 'watch'
    })
  })

  it('isolates failing watch handlers and still applies healthy source deltas', async () => {
    const delta: IndexedSourceDelta = {
      sourceId: 'files',
      action: 'change',
      path: '/tmp/shared/report.md'
    }
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'files' },
        roots: [{ sourceId: 'files', path: '/tmp/shared', permissionState: 'granted' }],
        handleWatchEvent: vi.fn(async () => [delta])
      })
    )
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'broken' },
        roots: [{ sourceId: 'broken', path: '/tmp/shared', permissionState: 'granted' }],
        handleWatchEvent: vi.fn(async () => {
          throw new Error('watch failed')
        })
      })
    )

    const result = await runtime.routeWatchEventWithResult({
      action: 'change',
      path: '/tmp/shared/report.md',
      occurredAt: 1700000000000
    })

    expect(result).toMatchObject({
      matchedSources: 2,
      handledSources: 1,
      failedSources: 1,
      appliedDeltas: 1,
      failedDeltas: 0,
      deltas: [delta],
      errors: [
        {
          sourceId: 'broken',
          phase: 'handle',
          message: 'watch failed'
        }
      ]
    })
    expect(store.applyDelta).toHaveBeenCalledWith(
      expect.objectContaining({ ...delta, mutationLeaseId: expect.any(String) })
    )
  })

  it('reports store delta failures without failing the entire watch route', async () => {
    const firstDelta: IndexedSourceDelta = {
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt'
    }
    const secondDelta: IndexedSourceDelta = {
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/b.txt'
    }
    store.applyDelta.mockImplementation(async (delta: IndexedSourceDelta) => {
      if (delta.path === secondDelta.path) {
        throw new Error('store failed')
      }
    })
    runtime.registerSource(
      buildSource({
        handleWatchEvent: vi.fn(async () => [firstDelta, secondDelta])
      })
    )

    const result = await runtime.routeWatchEventWithResult({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt',
      occurredAt: 1700000000000
    })

    expect(result).toMatchObject({
      matchedSources: 1,
      handledSources: 1,
      failedSources: 0,
      appliedDeltas: 1,
      failedDeltas: 1,
      errors: [
        {
          phase: 'store',
          message: 'store failed'
        }
      ]
    })
    expect(result.deltas).toEqual([firstDelta, secondDelta])
  })

  it('tracks watch store no-op deltas as skipped instead of applied', async () => {
    const delta: IndexedSourceDelta = {
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/unindexable.txt'
    }
    store.applyDelta.mockResolvedValueOnce({
      sourceId: 'test-source',
      action: 'change',
      indexedItemCount: 0,
      removedItemCount: 0,
      applied: false,
      reason: 'unindexable-record'
    })
    runtime.registerSource(
      buildSource({
        handleWatchEvent: vi.fn(async () => [delta])
      })
    )

    const result = await runtime.routeWatchEventWithResult({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/unindexable.txt',
      occurredAt: 1700000000000
    })

    expect(result).toMatchObject({
      appliedDeltas: 0,
      failedDeltas: 0,
      skippedDeltas: 1,
      deltaSummaries: [
        {
          sourceId: 'test-source',
          deltas: 1,
          appliedDeltas: 0,
          failedDeltas: 0,
          skippedDeltas: 1
        }
      ]
    })

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0]).toMatchObject({
      lastWatch: {
        deltas: 1,
        appliedDeltas: 0,
        failedDeltas: 0,
        skippedDeltas: 1
      },
      recentTasks: [
        {
          kind: 'watch',
          status: 'succeeded',
          summary: {
            deltas: 1,
            appliedDeltas: 0,
            failedDeltas: 0,
            skippedDeltas: 1
          }
        }
      ]
    })
  })

  it('passes one scan mutation lease and delta callback through the scan scheduler', async () => {
    const batch: IndexedSourceRecordBatch = {
      sourceId: 'test-source',
      records: [
        {
          sourceId: 'test-source',
          recordId: 'record-1',
          stableKey: 'record-1',
          kind: 'file',
          title: 'Record 1'
        }
      ],
      done: true
    }
    const streamedDelta: IndexedSourceDelta = {
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/record-1'
    }
    const scan = vi.fn(async function* (request) {
      await request.onDelta?.(streamedDelta)
      yield batch
    })
    runtime.registerSource(buildSource({ scan }))

    const result = await runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)

    expect(result).toMatchObject({
      sourceId: 'test-source',
      batches: 1,
      records: 1
    })
    expect(scan).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: 'test-source',
        reason: IndexedSourceScanReasons.Scheduled,
        mutationLeaseId: expect.any(String),
        onDelta: expect.any(Function)
      })
    )
    const appliedBatch = store.applyBatch.mock.calls[0]?.[0]
    expect(appliedBatch).toMatchObject({ ...batch, mutationLeaseId: expect.any(String) })
    expect(store.applyDelta).toHaveBeenCalledWith(
      expect.objectContaining({ ...streamedDelta, mutationLeaseId: appliedBatch?.mutationLeaseId })
    )
    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].lastScan).toMatchObject({
      jobId: 'test-source:scan:1',
      queuedAt: expect.any(Number),
      batches: 1,
      records: 1,
      indexedRecords: 1
    })
  })

  it('holds one outer lease through ManualRebuild snapshot commit and enrichment drain', async () => {
    const gate = new IndexingSourceMutationGate()
    runtime = new IndexingRuntime({ store, sourceMutationGate: gate })
    const order: string[] = []
    const drainStarted = Promise.withResolvers<void>()
    const releaseDrain = Promise.withResolvers<void>()
    let scanLeaseId: string | undefined
    store.beginSourceReplacement = vi.fn(async (sourceId) => {
      order.push('begin')
      return { sourceId, replacementId: 'manual-rebuild' }
    })
    store.stageSourceReplacement = vi.fn(async (_session, records) => {
      order.push('stage')
      return records.length
    })
    store.commitSourceReplacement = vi.fn(async (session, totals) => {
      order.push('commit')
      return { sourceId: session.sourceId, ...totals, removedIndexedItems: 0 }
    })
    const source = buildSource({
      async *scan(request) {
        scanLeaseId = request.mutationLeaseId
        order.push('snapshot')
        yield { sourceId: 'test-source', records: [], done: true }
      },
      drainMutations: vi.fn(async ({ leaseId }) => {
        expect(leaseId).toBe(scanLeaseId)
        order.push('drain')
        drainStarted.resolve()
        await releaseDrain.promise
      })
    })
    runtime.registerSource(source)

    const rebuild = runtime.scanSource('test-source', IndexedSourceScanReasons.ManualRebuild)
    await drainStarted.promise
    const exclusive = gate.runExclusive('test-source', async () => {
      order.push('exclusive')
    })
    expect(order).toEqual(['begin', 'snapshot', 'stage', 'commit', 'drain'])

    releaseDrain.resolve()
    await rebuild
    await exclusive

    expect(scanLeaseId).toEqual(expect.any(String))
    expect(source.drainMutations).toHaveBeenCalledWith({ leaseId: scanLeaseId, reason: 'scan' })
    expect(order).toEqual(['begin', 'snapshot', 'stage', 'commit', 'drain', 'exclusive'])
  })

  it('skips single source scans when runtime eligibility blocks the source', async () => {
    const scan = vi.fn(async function* () {})
    runtime.registerSource(
      buildSource({
        health: {
          status: 'disabled',
          permissionState: 'promptable',
          itemCount: 0,
          watchState: 'pending-permission',
          reconcileState: 'idle'
        },
        scan
      })
    )

    const result = await runtime.scanSource('test-source', IndexedSourceScanReasons.ManualRebuild)

    expect(scan).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      sourceId: 'test-source',
      batches: 0,
      records: 0
    })
    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0]).toMatchObject({
      lastScan: {
        batches: 0,
        records: 0,
        indexedRecords: 0,
        error: 'skipped:health:disabled'
      }
    })
  })

  it('records search-index drain timeout as failed durable scan history', async () => {
    runtime.registerSource(
      buildSource({
        async *scan() {
          throw new Error('file-index-search-drain-timeout:indexed-source.scan')
        }
      })
    )

    await expect(
      runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled, {
        reason: 'manual-rebuild'
      })
    ).rejects.toThrow('file-index-search-drain-timeout:indexed-source.scan')

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].lastScan).toMatchObject({
      error: 'file-index-search-drain-timeout:indexed-source.scan'
    })
    expect(diagnostics.sources[0].recentTasks?.[0]).toMatchObject({
      kind: 'scan',
      status: 'failed',
      trigger: 'manual-rebuild',
      errorCode: 'runtime',
      error: 'file-index-search-drain-timeout:indexed-source.scan'
    })
  })

  it('records store-applied indexed item counts in scan diagnostics', async () => {
    const batch: IndexedSourceRecordBatch = {
      sourceId: 'test-source',
      records: [
        {
          sourceId: 'test-source',
          recordId: 'record-without-id',
          stableKey: '',
          kind: 'file',
          title: 'Unindexable'
        }
      ],
      done: true
    }
    store.applyBatch.mockResolvedValueOnce({
      sourceId: 'test-source',
      recordCount: 1,
      indexedItemCount: 0,
      done: true
    })
    runtime.registerSource(
      buildSource({
        async *scan() {
          yield batch
        }
      })
    )

    const result = await runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)

    expect(result).toMatchObject({
      sourceId: 'test-source',
      batches: 1,
      records: 1,
      indexedRecords: 0
    })
    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].lastScan).toMatchObject({
      batches: 1,
      records: 1,
      indexedRecords: 0
    })
    expect(diagnostics.sources[0].recentTasks?.[0]).toMatchObject({
      kind: 'scan',
      summary: {
        batches: 1,
        records: 1,
        indexedRecords: 0
      }
    })
  })

  it('isolates failing source scans in batch scan results', async () => {
    const batch: IndexedSourceRecordBatch = {
      sourceId: 'healthy',
      records: [
        {
          sourceId: 'healthy',
          recordId: 'record-1',
          stableKey: 'record-1',
          kind: 'file',
          title: 'Record 1'
        }
      ],
      done: true
    }
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'healthy' },
        async *scan() {
          yield batch
        }
      })
    )
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'broken' },
        async *scan() {
          throw new Error('scan failed')
        }
      })
    )

    const result = await runtime.scanSourcesWithResult(IndexedSourceScanReasons.Scheduled)

    expect(result).toMatchObject({
      totalSources: 2,
      scannedSources: 1,
      failedSources: 1,
      batches: 1,
      records: 1,
      errors: [
        {
          sourceId: 'broken',
          message: 'scan failed'
        }
      ]
    })
    expect(result.results).toHaveLength(1)
    expect(result.results[0]).toMatchObject({ sourceId: 'healthy', batches: 1, records: 1 })
    expect(store.applyBatch).toHaveBeenCalledWith(
      expect.objectContaining({ ...batch, mutationLeaseId: expect.any(String) })
    )
  })

  it('records store-phase scan failures in runtime diagnostics', async () => {
    const batch: IndexedSourceRecordBatch = {
      sourceId: 'test-source',
      records: [
        {
          sourceId: 'test-source',
          recordId: 'record-1',
          stableKey: 'record-1',
          kind: 'file',
          title: 'Record 1'
        }
      ],
      done: true
    }
    store.applyBatch.mockRejectedValueOnce(new Error('sqlite busy'))
    runtime.registerSource(
      buildSource({
        async *scan() {
          yield batch
        }
      })
    )

    const result = await runtime.scanSourcesWithResult(IndexedSourceScanReasons.Scheduled)

    expect(result).toMatchObject({
      failedSources: 1,
      errors: [
        {
          sourceId: 'test-source',
          message: 'sqlite busy',
          phase: 'store',
          batches: 0,
          records: 0,
          indexedRecords: 0
        }
      ]
    })
    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0]).toMatchObject({
      lastScan: {
        jobId: 'test-source:scan:1',
        batches: 0,
        records: 0,
        indexedRecords: 0,
        phase: 'store',
        error: 'sqlite busy'
      },
      recentTasks: [
        {
          kind: 'scan',
          status: 'failed',
          error: 'sqlite busy',
          summary: {
            phase: 'store',
            batches: 0,
            records: 0,
            indexedRecords: 0
          }
        }
      ]
    })
  })

  it('records partial source-phase scan failures in runtime diagnostics', async () => {
    const batch: IndexedSourceRecordBatch = {
      sourceId: 'test-source',
      records: [
        {
          sourceId: 'test-source',
          recordId: 'record-1',
          stableKey: 'record-1',
          kind: 'file',
          title: 'Record 1'
        },
        {
          sourceId: 'test-source',
          recordId: 'record-2',
          stableKey: 'record-2',
          kind: 'file',
          title: 'Record 2'
        }
      ]
    }
    store.applyBatch.mockResolvedValueOnce({
      sourceId: 'test-source',
      recordCount: 2,
      indexedItemCount: 1,
      done: false
    })
    runtime.registerSource(
      buildSource({
        async *scan() {
          yield batch
          throw new Error('scanner crashed')
        }
      })
    )

    const result = await runtime.scanSourcesWithResult(IndexedSourceScanReasons.Scheduled)

    expect(result).toMatchObject({
      failedSources: 1,
      errors: [
        {
          sourceId: 'test-source',
          message: 'scanner crashed',
          phase: 'source',
          batches: 1,
          records: 2,
          indexedRecords: 1
        }
      ]
    })
    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0]).toMatchObject({
      lastScan: {
        jobId: 'test-source:scan:1',
        batches: 1,
        records: 2,
        indexedRecords: 1,
        phase: 'source',
        error: 'scanner crashed'
      },
      recentTasks: [
        {
          kind: 'scan',
          status: 'failed',
          error: 'scanner crashed',
          summary: {
            phase: 'source',
            batches: 1,
            records: 2,
            indexedRecords: 1
          }
        }
      ]
    })
  })

  it('skips automatic batch scans while the retry window is open', async () => {
    const scan = vi.fn(async function* () {
      throw new Error('scanner crashed')
    })
    runtime.registerSource(buildSource({ scan }))
    await runtime.scanSourcesWithResult(IndexedSourceScanReasons.Scheduled)

    const result = await runtime.scanSourcesWithResult(IndexedSourceScanReasons.Scheduled)

    expect(scan).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      totalSources: 1,
      scannedSources: 0,
      skippedSources: 1,
      skipped: [
        {
          sourceId: 'test-source',
          reason: expect.stringMatching(/^retry-window:scan:/)
        }
      ]
    })
    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].recentTasks?.[0]).toMatchObject({
      kind: 'scan',
      status: 'skipped',
      error: expect.stringMatching(/^skipped:retry-window:scan:/)
    })
  })

  it('skips disabled or admission-invalid sources during batch scans', async () => {
    const scan = vi.fn(async function* () {})
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'healthy' },
        scan
      })
    )
    runtime.registerSource(
      buildSource({
        descriptor: {
          ...descriptor,
          id: 'disabled-browser-bookmarks',
          kind: 'browser-bookmark',
          privacy: 'high',
          admission: {
            owner: 'official-plugin',
            permissionScopes: ['browser-data', 'file-system'],
            defaultState: 'disabled',
            requiresUserConsent: true,
            clearable: true,
            rebuildable: true
          }
        },
        health: {
          status: 'disabled',
          permissionState: 'promptable',
          itemCount: 0,
          watchState: 'pending-permission',
          reconcileState: 'idle'
        },
        scan: vi.fn(async function* () {})
      })
    )
    runtime.registerSource(
      buildSource({
        descriptor: {
          ...descriptor,
          id: 'invalid-high-privacy',
          privacy: 'high',
          admission: {
            owner: 'core',
            permissionScopes: ['file-system'],
            defaultState: 'enabled',
            clearable: true,
            rebuildable: true
          }
        },
        scan: vi.fn(async function* () {})
      })
    )

    const result = await runtime.scanSourcesWithResult(IndexedSourceScanReasons.Scheduled)

    expect(scan).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      totalSources: 3,
      scannedSources: 1,
      skippedSources: 2,
      skipped: [
        {
          sourceId: 'disabled-browser-bookmarks',
          reason: 'health:disabled'
        },
        {
          sourceId: 'invalid-high-privacy',
          reason: 'admission:high-privacy-requires-explicit-enable'
        }
      ]
    })

    const diagnostics = await runtime.getDiagnostics()
    expect(
      diagnostics.sources.find((source) => source.descriptor.id === 'disabled-browser-bookmarks')
    ).toMatchObject({
      lastScan: {
        jobId: 'disabled-browser-bookmarks:scan:2',
        queuedAt: expect.any(Number),
        batches: 0,
        records: 0,
        error: 'skipped:health:disabled'
      }
    })
  })

  it('keeps scanSources compatibility by returning successful batch scan results', async () => {
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'healthy' },
        async *scan() {}
      })
    )
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'broken' },
        async *scan() {
          throw new Error('scan failed')
        }
      })
    )

    await expect(runtime.scanSources(IndexedSourceScanReasons.Scheduled)).resolves.toEqual([
      expect.objectContaining({ sourceId: 'healthy' })
    ])
  })

  it('routes future scan and watch writes through a replaced store adapter', async () => {
    const nextStore = {
      applyBatch: vi.fn(async () => {}),
      applyDelta: vi.fn(async () => {}),
      clearSource: vi.fn(async () => ({ sourceId: 'test-source', removedIndexedItems: 0 })),
      replaceSource: vi.fn(async () => ({
        sourceId: 'test-source',
        recordCount: 0,
        indexedItemCount: 0,
        removedIndexedItems: 0
      })),
      beginSourceReplacement: vi.fn(async (sourceId) => ({
        sourceId,
        replacementId: 'replacement'
      })),
      stageSourceReplacement: vi.fn(async (_session, records) => records.length),
      commitSourceReplacement: vi.fn(async (session, totals) => ({
        sourceId: session.sourceId,
        ...totals,
        removedIndexedItems: 0
      })),
      abortSourceReplacement: vi.fn(async () => {}),
      cleanupSource: vi.fn(async () => ({ sourceId: 'test-source', removedOrphanedKeywords: 0 })),
      countSource: vi.fn(async () => 0)
    }
    const batch: IndexedSourceRecordBatch = {
      sourceId: 'test-source',
      records: [
        {
          sourceId: 'test-source',
          recordId: 'record-1',
          stableKey: 'record-1',
          kind: 'file',
          title: 'Record 1'
        }
      ],
      done: true
    }
    const delta: IndexedSourceDelta = {
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt'
    }
    runtime.registerSource(
      buildSource({
        async *scan() {
          yield batch
        },
        handleWatchEvent: vi.fn(async () => [delta])
      })
    )

    runtime.setStore(nextStore)
    await runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)
    await runtime.routeWatchEvent({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt',
      occurredAt: 1700000000000
    })

    expect(store.applyBatch).not.toHaveBeenCalled()
    expect(store.applyDelta).not.toHaveBeenCalled()
    expect(nextStore.applyBatch).toHaveBeenCalledWith(
      expect.objectContaining({ ...batch, mutationLeaseId: expect.any(String) })
    )
    expect(nextStore.applyDelta).toHaveBeenCalledWith(
      expect.objectContaining({ ...delta, mutationLeaseId: expect.any(String) })
    )
  })

  it('runs reconcile tasks through the reconcile engine', async () => {
    const delta: IndexedSourceDelta = {
      sourceId: 'test-source',
      action: 'change',
      record: {
        sourceId: 'test-source',
        recordId: 'record-1',
        stableKey: 'record-1',
        kind: 'file',
        title: 'Record 1'
      }
    }
    const reconcile = vi.fn(async () => ({
      sourceId: 'test-source',
      added: 1,
      changed: 2,
      deleted: 3,
      skipped: 4,
      errors: 0,
      deltas: [delta],
      startedAt: 1700000000000,
      completedAt: 1700000000100
    }))
    const drainMutations = vi.fn(async () => undefined)
    runtime.registerSource(buildSource({ reconcile, drainMutations }))

    const result = await runtime.reconcileSource('test-source', { limit: 10 })

    expect(reconcile).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: 'test-source',
        limit: 10,
        mutationLeaseId: expect.any(String),
        onRecordBatch: expect.any(Function),
        onDelta: expect.any(Function)
      })
    )
    expect(result.changed).toBe(2)
    expect(result.appliedDeltas).toBe(1)
    const appliedDelta = store.applyDelta.mock.calls[0]?.[0]
    expect(appliedDelta).toMatchObject({ ...delta, mutationLeaseId: expect.any(String) })
    expect(drainMutations).toHaveBeenCalledWith({
      leaseId: appliedDelta?.mutationLeaseId,
      reason: 'reconcile'
    })
  })

  it('skips single source reconcile when runtime eligibility blocks the source', async () => {
    const reconcile = vi.fn(async () => ({
      sourceId: 'test-source',
      added: 0,
      changed: 1,
      deleted: 0,
      skipped: 0,
      errors: 0,
      startedAt: 1700000000000,
      completedAt: 1700000000100
    }))
    runtime.registerSource(
      buildSource({
        health: {
          status: 'permission-required',
          permissionState: 'denied',
          itemCount: 0,
          watchState: 'pending-permission',
          reconcileState: 'idle'
        },
        reconcile
      })
    )

    const result = await runtime.reconcileSource('test-source', {
      reason: IndexedSourceReconcileReasons.ManualRepair
    })

    expect(reconcile).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      sourceId: 'test-source',
      added: 0,
      changed: 0,
      deleted: 0,
      skipped: 1,
      errors: 0,
      reason: 'health:permission-required'
    })
    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0]).toMatchObject({
      lastReconcile: {
        skipped: 1,
        errors: 0,
        error: 'skipped:health:permission-required'
      }
    })
  })

  it('keeps reconcile delta store failures isolated in diagnostics', async () => {
    const failedStore = {
      ...store,
      applyDelta: vi.fn(async () => {
        throw new Error('store failed')
      })
    }
    runtime = new IndexingRuntime({ store: failedStore })
    runtime.registerSource(
      buildSource({
        reconcile: vi.fn(async () => ({
          sourceId: 'test-source',
          added: 0,
          changed: 1,
          deleted: 0,
          skipped: 0,
          errors: 0,
          deltas: [
            {
              sourceId: 'test-source',
              action: 'change',
              path: '/tmp/tuff-source/a.txt'
            } satisfies IndexedSourceDelta
          ],
          startedAt: 1700000000000,
          completedAt: 1700000000100
        }))
      })
    )

    const result = await runtime.reconcileSource('test-source')

    expect(result).toMatchObject({
      appliedDeltas: 0,
      failedDeltas: 1,
      deltaErrors: ['test-source:store failed']
    })

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0]).toMatchObject({
      lastReconcile: {
        changed: 1,
        deltas: 1,
        appliedDeltas: 0,
        failedDeltas: 1,
        error: 'test-source:store failed'
      }
    })
  })

  it('tracks reconcile store no-op deltas as skipped instead of applied', async () => {
    store.applyDelta.mockResolvedValueOnce({
      sourceId: 'test-source',
      action: 'change',
      indexedItemCount: 0,
      removedItemCount: 0,
      applied: false,
      reason: 'missing-record'
    })
    runtime.registerSource(
      buildSource({
        reconcile: vi.fn(async () => ({
          sourceId: 'test-source',
          added: 0,
          changed: 1,
          deleted: 0,
          skipped: 0,
          errors: 0,
          deltas: [
            {
              sourceId: 'test-source',
              action: 'change',
              path: '/tmp/tuff-source/missing.txt'
            } satisfies IndexedSourceDelta
          ],
          startedAt: 1700000000000,
          completedAt: 1700000000100
        }))
      })
    )

    const result = await runtime.reconcileSource('test-source')

    expect(result).toMatchObject({
      appliedDeltas: 0,
      failedDeltas: 0,
      skippedDeltas: 1
    })

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0]).toMatchObject({
      lastReconcile: {
        changed: 1,
        deltas: 1,
        appliedDeltas: 0,
        failedDeltas: 0,
        skippedDeltas: 1
      },
      recentTasks: [
        {
          kind: 'reconcile',
          status: 'succeeded',
          summary: {
            deltas: 1,
            appliedDeltas: 0,
            failedDeltas: 0,
            skippedDeltas: 1
          }
        }
      ]
    })
  })

  it('isolates failing source reconciles in batch reconcile results', async () => {
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'healthy' },
        reconcile: vi.fn(async () => ({
          sourceId: 'healthy',
          added: 1,
          changed: 2,
          deleted: 3,
          skipped: 4,
          errors: 5,
          startedAt: 1700000000000,
          completedAt: 1700000000100
        }))
      })
    )
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'broken' },
        reconcile: vi.fn(async () => {
          throw new Error('reconcile failed')
        })
      })
    )

    const result = await runtime.reconcileSourcesWithResult()

    expect(result).toMatchObject({
      totalSources: 2,
      reconciledSources: 1,
      failedSources: 1,
      added: 1,
      changed: 2,
      deleted: 3,
      skipped: 4,
      errors: 5,
      failures: [
        {
          sourceId: 'broken',
          message: 'reconcile failed'
        }
      ]
    })
    expect(result.results).toHaveLength(1)
    expect(result.results[0]).toMatchObject({ sourceId: 'healthy', changed: 2 })
  })

  it('skips automatic batch reconcile while the retry window is open', async () => {
    const reconcile = vi.fn(async () => {
      throw new Error('reconcile failed')
    })
    runtime.registerSource(buildSource({ reconcile }))
    await runtime.reconcileSourcesWithResult()

    const result = await runtime.reconcileSourcesWithResult()

    expect(reconcile).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      totalSources: 1,
      reconciledSources: 0,
      skippedSources: 1,
      skippedDetails: [
        {
          sourceId: 'test-source',
          reason: expect.stringMatching(/^retry-window:reconcile:/)
        }
      ]
    })
    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].recentTasks?.[0]).toMatchObject({
      kind: 'reconcile',
      status: 'skipped',
      error: expect.stringMatching(/^skipped:retry-window:reconcile:/)
    })
  })

  it('skips disabled or admission-invalid sources during batch reconcile', async () => {
    const reconcile = vi.fn(async () => ({
      sourceId: 'healthy',
      added: 0,
      changed: 1,
      deleted: 0,
      skipped: 0,
      errors: 0,
      startedAt: 1700000000000,
      completedAt: 1700000000100
    }))
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'healthy' },
        reconcile
      })
    )
    runtime.registerSource(
      buildSource({
        descriptor: {
          ...descriptor,
          id: 'permission-required',
          admission: {
            owner: 'core',
            permissionScopes: ['file-system'],
            defaultState: 'enabled',
            clearable: true,
            rebuildable: true
          }
        },
        health: {
          status: 'permission-required',
          permissionState: 'denied',
          itemCount: 0,
          watchState: 'pending-permission',
          reconcileState: 'idle'
        },
        reconcile: vi.fn(async () => ({
          sourceId: 'permission-required',
          added: 0,
          changed: 0,
          deleted: 0,
          skipped: 0,
          errors: 0,
          startedAt: 1700000000000,
          completedAt: 1700000000100
        }))
      })
    )

    const result = await runtime.reconcileSourcesWithResult()

    expect(reconcile).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      totalSources: 2,
      reconciledSources: 1,
      skippedSources: 1,
      skippedDetails: [
        {
          sourceId: 'permission-required',
          reason: 'health:permission-required'
        }
      ]
    })

    const diagnostics = await runtime.getDiagnostics()
    expect(
      diagnostics.sources.find((source) => source.descriptor.id === 'permission-required')
    ).toMatchObject({
      lastReconcile: {
        skipped: 1,
        errors: 0,
        error: 'skipped:health:permission-required'
      }
    })
  })

  it('keeps reconcileSources compatibility by returning successful reconcile results', async () => {
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'healthy' },
        reconcile: vi.fn(async () => ({
          sourceId: 'healthy',
          added: 0,
          changed: 1,
          deleted: 0,
          skipped: 0,
          errors: 0,
          startedAt: 1700000000000,
          completedAt: 1700000000100
        }))
      })
    )
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'broken' },
        reconcile: vi.fn(async () => {
          throw new Error('reconcile failed')
        })
      })
    )

    await expect(runtime.reconcileSources()).resolves.toEqual([
      expect.objectContaining({ sourceId: 'healthy', changed: 1 })
    ])
  })

  it('runs source runtime reset and exposes reset state in diagnostics', async () => {
    const resetIndex = vi.fn(async () => ({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.HealthRepair,
      clearedSearchIndex: false,
      clearedScanProgress: true,
      scanProgressRows: 3,
      startedAt: 1700000000000,
      completedAt: 1700000000100
    }))
    runtime.registerSource(buildSource({ resetIndex }))

    const result = await runtime.resetSourceRuntimeState('test-source', {
      reason: IndexedSourceResetReasons.HealthRepair,
      clearScanProgress: true
    })

    expect(resetIndex).toHaveBeenCalledWith({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.HealthRepair,
      clearSearchIndex: false,
      clearScanProgress: true
    })
    expect(result).toMatchObject({
      sourceId: 'test-source',
      clearedScanProgress: true,
      scanProgressRows: 3
    })

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0]).toMatchObject({
      lastReset: {
        reason: IndexedSourceResetReasons.HealthRepair,
        jobId: 'test-source:reset:1',
        queuedAt: expect.any(Number),
        clearedSearchIndex: false,
        clearedScanProgress: true,
        scanProgressRows: 3
      }
    })
  })

  it('records integrity-triggered reset in durable task history', async () => {
    const save = vi.fn(async () => {})
    runtime = new IndexingRuntime({
      store: store,
      taskStateStore: {
        load: vi.fn(async () => undefined),
        save,
        delete: vi.fn(async () => {}),
        clear: vi.fn(async () => {})
      }
    })
    const resetIndex = vi.fn(async () => ({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.IntegrityRepair,
      clearedSearchIndex: true,
      clearedSearchIndexRows: 7,
      clearedScanProgress: true,
      scanProgressRows: 3,
      startedAt: 1700000000000,
      completedAt: 1700000000100
    }))
    runtime.registerSource(
      buildSource({
        resetIndex,
        async *scan() {
          yield { sourceId: 'test-source', records: [], done: true }
        }
      })
    )

    const result = await runtime.resetSourceRuntimeState('test-source', {
      reason: IndexedSourceResetReasons.IntegrityRepair,
      clearSearchIndex: true,
      clearScanProgress: true
    })

    expect(resetIndex).toHaveBeenCalledWith({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.IntegrityRepair,
      clearSearchIndex: false,
      clearScanProgress: true
    })
    expect(result).toMatchObject({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.IntegrityRepair,
      clearedSearchIndex: true,
      clearedScanProgress: true,
      scanProgressRows: 3
    })
    expect(save).toHaveBeenLastCalledWith(
      'test-source',
      expect.objectContaining({
        lastReset: expect.objectContaining({
          reason: IndexedSourceResetReasons.IntegrityRepair,
          jobId: 'test-source:reset:1',
          clearedSearchIndex: true,
          clearedSearchIndexRows: 7,
          clearedScanProgress: true,
          scanProgressRows: 3
        }),
        recentTasks: expect.arrayContaining([
          expect.objectContaining({
            kind: 'reset',
            status: 'succeeded',
            jobId: 'test-source:reset:1',
            summary: expect.objectContaining({
              reason: IndexedSourceResetReasons.IntegrityRepair,
              clearedSearchIndex: true,
              clearedSearchIndexRows: 7,
              clearedScanProgress: true,
              scanProgressRows: 3
            })
          })
        ])
      })
    )

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].lastReset).toMatchObject({
      reason: IndexedSourceResetReasons.IntegrityRepair,
      jobId: 'test-source:reset:1',
      clearedSearchIndexRows: 7,
      scanProgressRows: 3
    })
    expect(diagnostics.sources[0].recentTasks?.[0]).toMatchObject({
      kind: 'reset',
      status: 'succeeded',
      summary: {
        reason: IndexedSourceResetReasons.IntegrityRepair,
        clearedSearchIndex: true,
        clearedSearchIndexRows: 7,
        clearedScanProgress: true,
        scanProgressRows: 3
      }
    })
  })

  it('waits for durable task-state save before returning reset maintenance results', async () => {
    let resolveSaveStarted!: () => void
    let resolveSave!: () => void
    const saveStarted = new Promise<void>((resolve) => {
      resolveSaveStarted = resolve
    })
    const saveReleased = new Promise<void>((resolve) => {
      resolveSave = resolve
    })
    const save = vi.fn(async () => {
      resolveSaveStarted()
      await saveReleased
    })
    runtime = new IndexingRuntime({
      store: store,
      taskStateStore: {
        load: vi.fn(async () => undefined),
        save,
        delete: vi.fn(async () => {}),
        clear: vi.fn(async () => {})
      }
    })
    const resetIndex = vi.fn(async () => ({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.IntegrityRepair,
      clearedSearchIndex: false,
      clearedScanProgress: true,
      scanProgressRows: 2,
      startedAt: 1700000000000,
      completedAt: 1700000000100
    }))
    runtime.registerSource(buildSource({ resetIndex }))

    let returned = false
    const resultPromise = runtime
      .resetSourceRuntimeState('test-source', {
        reason: IndexedSourceResetReasons.IntegrityRepair,
        clearScanProgress: true
      })
      .then((result) => {
        returned = true
        return result
      })

    await saveStarted
    expect(returned).toBe(false)

    resolveSave()
    await expect(resultPromise).resolves.toMatchObject({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.IntegrityRepair,
      clearedScanProgress: true,
      scanProgressRows: 2
    })
  })

  it('preserves persisted task history when reset is the first runtime action after hydrate', async () => {
    const save = vi.fn(async () => {})
    const persistedState: IndexedSourceRuntimeTaskState = {
      lastScan: {
        startedAt: 1700000000000,
        completedAt: 1700000000100,
        jobId: 'test-source:scan:persisted',
        batches: 1,
        records: 2,
        indexedRecords: 2
      },
      recentTasks: [
        {
          kind: 'scan',
          status: 'succeeded',
          startedAt: 1700000000000,
          completedAt: 1700000000100,
          jobId: 'test-source:scan:persisted'
        }
      ]
    }
    const resetIndex = vi.fn(async () => ({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.HealthRepair,
      clearedSearchIndex: false,
      clearedScanProgress: true,
      scanProgressRows: 3,
      startedAt: 1700000000200,
      completedAt: 1700000000300
    }))
    runtime = new IndexingRuntime({
      store: store,
      taskStateStore: {
        load: vi.fn(async () => persistedState),
        save,
        delete: vi.fn(async () => {}),
        clear: vi.fn(async () => {})
      }
    })
    runtime.registerSource(buildSource({ resetIndex }))

    await runtime.resetSourceRuntimeState('test-source', {
      reason: IndexedSourceResetReasons.HealthRepair,
      clearScanProgress: true
    })

    expect(save).toHaveBeenCalledWith(
      'test-source',
      expect.objectContaining({
        lastScan: expect.objectContaining({
          jobId: 'test-source:scan:persisted'
        }),
        lastReset: expect.objectContaining({
          scanProgressRows: 3
        }),
        recentTasks: [
          expect.objectContaining({
            kind: 'reset',
            status: 'succeeded'
          }),
          expect.objectContaining({
            kind: 'scan',
            status: 'succeeded',
            jobId: 'test-source:scan:persisted'
          })
        ]
      })
    )

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].lastScan).toMatchObject({
      jobId: 'test-source:scan:persisted'
    })
    expect(diagnostics.sources[0].lastReset).toMatchObject({
      scanProgressRows: 3
    })
    expect(diagnostics.sources[0].recentTasks).toMatchObject([
      {
        kind: 'reset',
        status: 'succeeded'
      },
      {
        kind: 'scan',
        status: 'succeeded',
        jobId: 'test-source:scan:persisted'
      }
    ])
  })

  it('preserves persisted task history when a source-scoped watch is the first runtime action after hydrate', async () => {
    const save = vi.fn(async () => {})
    const persistedState: IndexedSourceRuntimeTaskState = {
      lastScan: {
        startedAt: 1700000000000,
        completedAt: 1700000000100,
        jobId: 'test-source:scan:persisted',
        batches: 1,
        records: 2,
        indexedRecords: 2
      },
      recentTasks: [
        {
          kind: 'scan',
          status: 'succeeded',
          startedAt: 1700000000000,
          completedAt: 1700000000100,
          jobId: 'test-source:scan:persisted'
        }
      ]
    }
    runtime = new IndexingRuntime({
      store: store,
      taskStateStore: {
        load: vi.fn(async () => persistedState),
        save,
        delete: vi.fn(async () => {}),
        clear: vi.fn(async () => {})
      }
    })
    runtime.registerSource(
      buildSource({
        handleWatchEvent: vi.fn(async () => [
          { sourceId: 'test-source', action: 'change' as const, path: '/tmp/tuff-source/a.txt' }
        ])
      })
    )

    await runtime.routeWatchEvent({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt',
      occurredAt: 1700000000200
    })
    await runtime.drainTaskStateWrites()

    // The scoped watch path must hydrate prior scan history before recording the watch; otherwise the
    // first watcher event after a restart overwrites the persisted state with only its own entry.
    // Watch persistence is coalesced, so the merged history reaches the store at drain time.
    expect(save).toHaveBeenCalledWith(
      'test-source',
      expect.objectContaining({
        lastScan: expect.objectContaining({
          jobId: 'test-source:scan:persisted'
        }),
        lastWatch: expect.objectContaining({
          jobId: 'test-source:watch:1',
          action: 'change'
        }),
        recentTasks: [
          expect.objectContaining({
            kind: 'watch',
            status: 'succeeded'
          }),
          expect.objectContaining({
            kind: 'scan',
            status: 'succeeded',
            jobId: 'test-source:scan:persisted'
          })
        ]
      })
    )

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].lastScan).toMatchObject({
      jobId: 'test-source:scan:persisted'
    })
    expect(diagnostics.sources[0].recentTasks).toMatchObject([
      {
        kind: 'watch',
        status: 'succeeded'
      },
      {
        kind: 'scan',
        status: 'succeeded',
        jobId: 'test-source:scan:persisted'
      }
    ])
  })

  it('coalesces a burst of watch task-state writes while diagnostics follow the latest event', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(1700000010000))
    try {
      const save = vi.fn(async () => {})
      runtime = new IndexingRuntime({
        store: store,
        taskStateStore: {
          load: vi.fn(async () => undefined),
          save,
          delete: vi.fn(async () => {}),
          clear: vi.fn(async () => {})
        }
      })
      runtime.registerSource(
        buildSource({
          handleWatchEvent: vi.fn(async (event: { path: string }) => [
            { sourceId: 'test-source', action: 'change' as const, path: event.path }
          ])
        })
      )

      for (const index of [1, 2, 3, 4, 5]) {
        await runtime.routeWatchEvent({
          sourceId: 'test-source',
          action: 'change',
          path: `/tmp/tuff-source/file-${index}.txt`,
          occurredAt: 1700000000000 + index
        })
      }

      // Every event lands in in-memory diagnostics immediately...
      const diagnostics = await runtime.getDiagnostics()
      expect(diagnostics.sources[0].lastWatch).toMatchObject({
        jobId: 'test-source:watch:5',
        path: '/tmp/tuff-source/file-5.txt',
        occurredAt: 1700000000005
      })
      expect(
        diagnostics.sources[0].recentTasks?.filter((task) => task.kind === 'watch')
      ).toHaveLength(5)
      // ...while the burst buys no durable write until the coalescing window closes. The window
      // length is deliberately not pinned here (no source-text coupling): any sane window is far
      // below this advance, and the contract is "one coalesced write carrying the latest state".
      expect(save).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(5_000)

      expect(save).toHaveBeenCalledTimes(1)
      expect(save).toHaveBeenCalledWith(
        'test-source',
        expect.objectContaining({
          lastWatch: expect.objectContaining({
            jobId: 'test-source:watch:5',
            path: '/tmp/tuff-source/file-5.txt',
            occurredAt: 1700000000005
          }),
          recentTasks: expect.arrayContaining([
            expect.objectContaining({ kind: 'watch', jobId: 'test-source:watch:5' })
          ])
        })
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('bounds durable watch task-state writes by coalescing window rather than by event count', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(1700000010000))
    try {
      const save = vi.fn(async () => {})
      runtime = new IndexingRuntime({
        store: store,
        taskStateStore: {
          load: vi.fn(async () => undefined),
          save,
          delete: vi.fn(async () => {}),
          clear: vi.fn(async () => {})
        }
      })
      runtime.registerSource(
        buildSource({
          handleWatchEvent: vi.fn(async (event: { path: string }) => [
            { sourceId: 'test-source', action: 'change' as const, path: event.path }
          ])
        })
      )

      let index = 0
      for (let window = 0; window < 3; window += 1) {
        for (let burst = 0; burst < 4; burst += 1) {
          index += 1
          await runtime.routeWatchEvent({
            sourceId: 'test-source',
            action: 'change',
            path: `/tmp/tuff-source/file-${index}.txt`,
            occurredAt: 1700000000000 + index
          })
        }
        await vi.advanceTimersByTimeAsync(5_000)
      }

      // Twelve watch results across three windows buy three durable writes: the rate is bounded by
      // time, so a sustained watch storm cannot write once per event.
      expect(save).toHaveBeenCalledTimes(3)
      expect(save).toHaveBeenLastCalledWith(
        'test-source',
        expect.objectContaining({
          lastWatch: expect.objectContaining({ jobId: 'test-source:watch:12' })
        })
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('survives shutdown by flushing the latest coalesced watch state through drainTaskStateWrites', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(1700000010000))
    try {
      const saveStarted = Promise.withResolvers<void>()
      const saveReleased = Promise.withResolvers<void>()
      const save = vi.fn(async () => {
        saveStarted.resolve()
        await saveReleased.promise
      })
      runtime = new IndexingRuntime({
        store: store,
        taskStateStore: {
          load: vi.fn(async () => undefined),
          save,
          delete: vi.fn(async () => {}),
          clear: vi.fn(async () => {})
        }
      })
      runtime.registerSource(
        buildSource({
          handleWatchEvent: vi.fn(async (event: { path: string }) => [
            { sourceId: 'test-source', action: 'change' as const, path: event.path }
          ])
        })
      )

      for (const index of [1, 2, 3]) {
        await runtime.routeWatchEvent({
          sourceId: 'test-source',
          action: 'change',
          path: `/tmp/tuff-source/file-${index}.txt`,
          occurredAt: 1700000000000 + index
        })
      }
      expect(save).not.toHaveBeenCalled()

      let drained = false
      const drain = runtime.drainTaskStateWrites().then(() => {
        drained = true
      })
      await saveStarted.promise
      // Shutdown must be able to wait for the coalesced history to reach the store.
      expect(drained).toBe(false)

      saveReleased.resolve()
      await drain

      expect(save).toHaveBeenCalledTimes(1)
      expect(save).toHaveBeenCalledWith(
        'test-source',
        expect.objectContaining({
          lastWatch: expect.objectContaining({
            jobId: 'test-source:watch:3',
            path: '/tmp/tuff-source/file-3.txt',
            occurredAt: 1700000000003
          })
        })
      )
      // Draining clears the coalescing timer instead of rescheduling it: nothing fires after.
      await vi.advanceTimersByTimeAsync(5_000)
      expect(save).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
  it('does not recreate task state after unregistering a source with an admitted watch', async () => {
    const watchStarted = Promise.withResolvers<void>()
    const releaseWatch = Promise.withResolvers<void>()
    const save = vi.fn(async () => {})
    const deleteTaskState = vi.fn(async () => {})
    runtime = new IndexingRuntime({
      store,
      taskStateStore: {
        load: vi.fn(async () => undefined),
        save,
        delete: deleteTaskState,
        clear: vi.fn(async () => {})
      }
    })
    runtime.registerSource(
      buildSource({
        handleWatchEvent: vi.fn(async (event: { path: string }) => {
          watchStarted.resolve()
          await releaseWatch.promise
          return [{ sourceId: 'test-source', action: 'change' as const, path: event.path }]
        })
      })
    )

    const routed = runtime.routeWatchEvent({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/deferred.txt',
      occurredAt: 1700000000000
    })
    await watchStarted.promise
    const unregister = runtime.unregisterSource('test-source')

    releaseWatch.resolve()
    await routed
    await expect(unregister).resolves.toBe(true)

    expect(save).not.toHaveBeenCalled()
    expect(deleteTaskState).toHaveBeenCalledOnce()
  })

  it('awaits an in-flight deferred save before clearing the task state store', async () => {
    vi.useFakeTimers()
    try {
      const saveStarted = Promise.withResolvers<void>()
      const releaseSave = Promise.withResolvers<void>()
      const save = vi.fn(async () => {
        saveStarted.resolve()
        await releaseSave.promise
      })
      const clearTaskState = vi.fn(async () => {})
      runtime = new IndexingRuntime({
        store,
        taskStateStore: {
          load: vi.fn(async () => undefined),
          save,
          delete: vi.fn(async () => {}),
          clear: clearTaskState
        }
      })
      runtime.registerSource(
        buildSource({
          handleWatchEvent: vi.fn(async (event: { path: string }) => [
            { sourceId: 'test-source', action: 'change' as const, path: event.path }
          ])
        })
      )
      await runtime.routeWatchEvent({
        sourceId: 'test-source',
        action: 'change',
        path: '/tmp/tuff-source/in-flight.txt',
        occurredAt: 1700000000000
      })

      const timerAdvance = vi.advanceTimersByTimeAsync(1_000)
      await saveStarted.promise
      const clearing = runtime.clear({ clearTaskStateStore: true })
      expect(clearTaskState).not.toHaveBeenCalled()

      releaseSave.resolve()
      await timerAdvance
      await clearing

      expect(save).toHaveBeenCalledOnce()
      expect(clearTaskState).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(save).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    {
      task: 'scan',
      setup: () => runtime.registerSource(buildSource()),
      run: () => runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)
    },
    {
      task: 'reconcile',
      setup: () =>
        runtime.registerSource(
          buildSource({
            reconcile: vi.fn(async () => ({
              sourceId: 'test-source',
              added: 0,
              changed: 0,
              deleted: 0,
              skipped: 0,
              errors: 0,
              startedAt: 1700000000000,
              completedAt: 1700000000100
            }))
          })
        ),
      run: () => runtime.reconcileSource('test-source')
    }
  ])(
    'awaits the durable $task task-state write instead of deferring it',
    async ({ setup, run }) => {
      const saveStarted = Promise.withResolvers<void>()
      const saveReleased = Promise.withResolvers<void>()
      const save = vi.fn(async () => {
        saveStarted.resolve()
        await saveReleased.promise
      })
      runtime = new IndexingRuntime({
        store: store,
        taskStateStore: {
          load: vi.fn(async () => undefined),
          save,
          delete: vi.fn(async () => {}),
          clear: vi.fn(async () => {})
        }
      })
      setup()

      let returned = false
      const task = (async () => {
        const result = await run()
        returned = true
        return result
      })()

      // A scan or reconcile result owns durable history before its runtime call returns; only the
      // watch hot path coalesces.
      await saveStarted.promise
      expect(returned).toBe(false)

      saveReleased.resolve()
      const result = await task
      expect(result).toMatchObject({ sourceId: 'test-source' })
    }
  )

  it('collects a SchemaMigration snapshot through one staged replacement transaction', async () => {
    const order: string[] = []
    const replacement = { sourceId: 'test-source', replacementId: 'snapshot-replacement' }
    let selectedMode: 'runtime' | 'legacy' = 'runtime'
    const router = {
      getMode: vi.fn(() => selectedMode),
      setMode: vi.fn((_sourceId: string, mode: 'runtime' | 'legacy') => {
        order.push(`set:${mode}`)
        selectedMode = mode
      }),
      drainSelected: vi.fn(async () => {
        order.push(`drain:${selectedMode}`)
      })
    }
    store.beginSourceReplacement = vi.fn(async (sourceId) => {
      order.push('begin')
      return { ...replacement, sourceId }
    })
    store.stageSourceReplacement = vi.fn(async (session, records) => {
      expect(session).toEqual(replacement)
      expect(records).toEqual([])
      order.push('stage')
      return records.length
    })
    store.commitSourceReplacement = vi.fn(async (session, totals) => {
      expect(session).toEqual(replacement)
      expect(totals).toEqual({ recordCount: 0, indexedItemCount: 0 })
      order.push('commit')
      return { sourceId: session.sourceId, ...totals, removedIndexedItems: 2 }
    })
    runtime.setSourceWriterRouter(router)
    runtime.registerSource(
      buildSource({
        async *scan(request) {
          expect(request).toMatchObject({
            sourceId: 'test-source',
            reason: IndexedSourceScanReasons.SchemaMigration
          })
          order.push('snapshot')
          yield { sourceId: 'test-source', records: [], done: true }
        }
      })
    )

    const result = await runtime.switchSourceWriter('test-source', 'legacy')

    expect(order).toEqual([
      'drain:runtime',
      'set:legacy',
      'begin',
      'snapshot',
      'stage',
      'commit',
      'drain:legacy'
    ])
    expect(store.beginSourceReplacement).toHaveBeenCalledWith('test-source')
    expect(store.abortSourceReplacement).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      sourceId: 'test-source',
      previousMode: 'runtime',
      mode: 'legacy',
      snapshot: { batches: 1, records: 0, indexedRecords: 0 }
    })
  })

  it('rehearses isolated runtime-to-legacy-to-runtime source writer rollback', async () => {
    const order: string[] = []
    const replacements = [
      { sourceId: 'test-source', replacementId: 'legacy-replacement' },
      { sourceId: 'test-source', replacementId: 'runtime-replacement' }
    ]
    const mutationModes = new Map<string, Set<'runtime' | 'legacy'>>()
    const committedReplacements: Array<{
      replacementId: string
      mode: 'runtime' | 'legacy'
      summary: { recordCount: number; indexedItemCount: number; removedIndexedItems: number }
    }> = []
    let selectedMode: 'runtime' | 'legacy' = 'runtime'
    let replacementIndex = 0
    const router = {
      getMode: vi.fn(() => selectedMode),
      setMode: vi.fn((_sourceId: string, mode: 'runtime' | 'legacy') => {
        selectedMode = mode
        order.push(`set:${mode}`)
      }),
      drainSelected: vi.fn(async () => {
        order.push(`drain:${selectedMode}`)
      })
    }
    const recordMutationMode = (replacementId: string) => {
      mutationModes.get(replacementId)?.add(selectedMode)
    }
    store.beginSourceReplacement = vi.fn(async () => {
      const replacement = replacements[replacementIndex++]
      mutationModes.set(replacement.replacementId, new Set([selectedMode]))
      order.push(`begin:${replacement.replacementId}:${selectedMode}`)
      return replacement
    })
    store.stageSourceReplacement = vi.fn(async (session, records) => {
      recordMutationMode(session.replacementId)
      order.push(`stage:${session.replacementId}:${selectedMode}`)
      return records.length
    })
    store.commitSourceReplacement = vi.fn(async (session, totals) => {
      recordMutationMode(session.replacementId)
      const summary = {
        ...totals,
        removedIndexedItems: session.replacementId === 'legacy-replacement' ? 2 : 3
      }
      committedReplacements.push({
        replacementId: session.replacementId,
        mode: selectedMode,
        summary
      })
      order.push(`commit:${session.replacementId}:${selectedMode}`)
      return { sourceId: session.sourceId, ...summary }
    })
    runtime.setSourceWriterRouter(router)
    runtime.registerSource(
      buildSource({
        async *scan() {
          order.push(`snapshot:${selectedMode}`)
          yield {
            sourceId: 'test-source',
            records: [
              {
                sourceId: 'test-source',
                recordId: `snapshot-${selectedMode}`,
                stableKey: `snapshot-${selectedMode}`,
                kind: 'file',
                title: `Snapshot ${selectedMode}`
              }
            ],
            done: true
          }
        }
      })
    )

    const legacyResult = await runtime.switchSourceWriter('test-source', 'legacy')
    const runtimeResult = await runtime.switchSourceWriter('test-source', 'runtime')

    expect(order).toEqual([
      'drain:runtime',
      'set:legacy',
      'begin:legacy-replacement:legacy',
      'snapshot:legacy',
      'stage:legacy-replacement:legacy',
      'commit:legacy-replacement:legacy',
      'drain:legacy',
      'drain:legacy',
      'set:runtime',
      'begin:runtime-replacement:runtime',
      'snapshot:runtime',
      'stage:runtime-replacement:runtime',
      'commit:runtime-replacement:runtime',
      'drain:runtime'
    ])
    expect(committedReplacements).toEqual([
      {
        replacementId: 'legacy-replacement',
        mode: 'legacy',
        summary: { recordCount: 1, indexedItemCount: 1, removedIndexedItems: 2 }
      },
      {
        replacementId: 'runtime-replacement',
        mode: 'runtime',
        summary: { recordCount: 1, indexedItemCount: 1, removedIndexedItems: 3 }
      }
    ])
    expect(
      [...mutationModes.entries()].map(([replacementId, modes]) => [replacementId, [...modes]])
    ).toEqual([
      ['legacy-replacement', ['legacy']],
      ['runtime-replacement', ['runtime']]
    ])
    expect([legacyResult, runtimeResult]).toMatchObject([
      {
        sourceId: 'test-source',
        previousMode: 'runtime',
        mode: 'legacy',
        snapshot: { batches: 1, records: 1, indexedRecords: 1 }
      },
      {
        sourceId: 'test-source',
        previousMode: 'legacy',
        mode: 'runtime',
        snapshot: { batches: 1, records: 1, indexedRecords: 1 }
      }
    ])
  })

  it('aborts the staged replacement and restores the selected writer when snapshot collection fails', async () => {
    const replacement = { sourceId: 'test-source', replacementId: 'snapshot-replacement' }
    const router = {
      getMode: vi.fn(() => 'runtime' as const),
      setMode: vi.fn(),
      drainSelected: vi.fn(async () => undefined)
    }
    store.beginSourceReplacement = vi.fn(async () => replacement)
    runtime.setSourceWriterRouter(router)
    runtime.registerSource(
      buildSource({
        async *scan() {
          throw new Error('snapshot failed')
        }
      })
    )

    await expect(runtime.switchSourceWriter('test-source', 'legacy')).rejects.toThrow(
      'snapshot failed'
    )

    expect(store.beginSourceReplacement).toHaveBeenCalledWith('test-source')
    expect(store.stageSourceReplacement).not.toHaveBeenCalled()
    expect(store.commitSourceReplacement).not.toHaveBeenCalled()
    expect(store.abortSourceReplacement).toHaveBeenCalledWith(replacement)
    expect(router.setMode).toHaveBeenNthCalledWith(1, 'test-source', 'legacy')
    expect(router.setMode).toHaveBeenNthCalledWith(2, 'test-source', 'runtime')
  })

  it('aborts the staged replacement without clearing the selected writer when staging rejects', async () => {
    const replacement = { sourceId: 'test-source', replacementId: 'snapshot-replacement' }
    const router = {
      getMode: vi.fn(() => 'runtime' as const),
      setMode: vi.fn(),
      drainSelected: vi.fn(async () => undefined)
    }
    store.beginSourceReplacement = vi.fn(async () => replacement)
    store.stageSourceReplacement.mockRejectedValueOnce(new Error('writer unavailable'))
    runtime.setSourceWriterRouter(router)
    runtime.registerSource(
      buildSource({
        async *scan() {
          yield { sourceId: 'test-source', records: [], done: true }
        }
      })
    )

    await expect(runtime.switchSourceWriter('test-source', 'legacy')).rejects.toThrow(
      'writer unavailable'
    )

    expect(store.beginSourceReplacement).toHaveBeenCalledWith('test-source')
    expect(store.stageSourceReplacement).toHaveBeenCalledWith(replacement, [])
    expect(store.commitSourceReplacement).not.toHaveBeenCalled()
    expect(store.abortSourceReplacement).toHaveBeenCalledWith(replacement)
    expect(router.setMode).toHaveBeenNthCalledWith(1, 'test-source', 'legacy')
    expect(router.setMode).toHaveBeenNthCalledWith(2, 'test-source', 'runtime')
  })
  it('rebuilds the search index through a staged snapshot after local reset succeeds', async () => {
    const order: string[] = []
    const replacement = { sourceId: 'test-source', replacementId: 'reset-replacement' }
    store.beginSourceReplacement = vi.fn(async () => {
      order.push('begin')
      return replacement
    })
    store.stageSourceReplacement = vi.fn(async (session, records) => {
      expect(session).toEqual(replacement)
      expect(records).toEqual([])
      order.push('stage')
      return records.length
    })
    store.commitSourceReplacement = vi.fn(async (session, totals) => {
      expect(session).toEqual(replacement)
      expect(totals).toEqual({ recordCount: 0, indexedItemCount: 0 })
      order.push('commit')
      return { sourceId: session.sourceId, ...totals, removedIndexedItems: 4 }
    })
    const resetIndex = vi.fn(async () => {
      order.push('local-reset')
      return {
        sourceId: 'test-source',
        reason: IndexedSourceResetReasons.UserClear,
        clearedSearchIndex: false,
        clearedScanProgress: false,
        startedAt: 1700000000000,
        completedAt: 1700000000100
      }
    })
    runtime.registerSource(
      buildSource({
        resetIndex,
        async *scan() {
          yield { sourceId: 'test-source', records: [], done: true }
        }
      })
    )

    const result = await runtime.resetSourceRuntimeState('test-source', {
      reason: IndexedSourceResetReasons.UserClear,
      clearSearchIndex: true
    })

    expect(resetIndex).toHaveBeenCalledWith({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.UserClear,
      clearSearchIndex: false
    })
    expect(order).toEqual(['local-reset', 'begin', 'stage', 'commit'])
    expect(store.beginSourceReplacement).toHaveBeenCalledWith('test-source')
    expect(store.abortSourceReplacement).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.UserClear,
      clearedSearchIndex: true,
      clearedSearchIndexRows: 4,
      clearedScanProgress: false
    })

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].lastReset).toMatchObject({
      jobId: 'test-source:reset:1',
      queuedAt: expect.any(Number),
      clearedSearchIndexRows: 4
    })
    expect(diagnostics.sources[0].recentTasks?.[0]).toMatchObject({
      kind: 'reset',
      summary: {
        clearedSearchIndexRows: 4
      }
    })
  })

  it('resumes file writer admission before rebuilding the search snapshot', async () => {
    const order: string[] = []
    const fileDescriptor: IndexedSourceDescriptor = {
      ...descriptor,
      id: 'file-provider',
      displayName: 'File Index'
    }
    let pauseInvocation: { sourceId: string; timeoutMs?: number } | null = null
    const router: IndexingRuntimeSourceWriterRouter = {
      getMode: vi.fn(() => 'runtime' as const),
      setMode: vi.fn(),
      drainSelected: vi.fn(async () => undefined),
      async withPausedSelectedAdmission<T>(
        sourceId: string,
        operation: () => Promise<T>,
        timeoutMs?: number
      ): Promise<T> {
        pauseInvocation = { sourceId, timeoutMs }
        order.push('pause')
        const result = await operation()
        order.push('resume')
        return result
      }
    }
    runtime.setSourceWriterRouter(router)
    store.beginSourceReplacement = vi.fn(async (sourceId) => {
      order.push('begin-rebuild')
      return { sourceId, replacementId: 'file-reset' }
    })
    store.stageSourceReplacement = vi.fn(async (_session, records) => {
      order.push('stage-rebuild')
      return records.length
    })
    store.commitSourceReplacement = vi.fn(async (session, totals) => {
      order.push('commit-rebuild')
      return { sourceId: session.sourceId, ...totals, removedIndexedItems: 0 }
    })
    const resetIndex = vi.fn(async () => {
      order.push('local-reset')
      return {
        sourceId: 'file-provider',
        reason: IndexedSourceResetReasons.UserClear,
        clearedSearchIndex: false,
        clearedScanProgress: true,
        startedAt: 1700000000000,
        completedAt: 1700000000100
      }
    })
    runtime.registerSource(
      buildSource({
        descriptor: fileDescriptor,
        resetIndex,
        async *scan() {
          yield { sourceId: 'file-provider', records: [], done: true }
        }
      })
    )

    const result = await runtime.resetSourceRuntimeState('file-provider', {
      reason: IndexedSourceResetReasons.UserClear,
      clearSearchIndex: true,
      clearScanProgress: true
    })

    expect(pauseInvocation).toEqual({ sourceId: 'file-provider', timeoutMs: 10_000 })
    expect(order).toEqual([
      'pause',
      'local-reset',
      'resume',
      'begin-rebuild',
      'stage-rebuild',
      'commit-rebuild'
    ])
    expect(result).toMatchObject({
      sourceId: 'file-provider',
      clearedScanProgress: true,
      clearedSearchIndex: true
    })
  })

  it('supports search-index-only reset through a staged snapshot without a local reset hook', async () => {
    const replacement = { sourceId: 'test-source', replacementId: 'reset-replacement' }
    store.beginSourceReplacement = vi.fn(async () => replacement)
    store.stageSourceReplacement = vi.fn(async (session, records) => {
      expect(session).toEqual(replacement)
      expect(records).toEqual([])
      return records.length
    })
    store.commitSourceReplacement = vi.fn(async (session, totals) => ({
      sourceId: session.sourceId,
      ...totals,
      removedIndexedItems: 2
    }))
    runtime.registerSource(
      buildSource({
        async *scan() {
          yield { sourceId: 'test-source', records: [], done: true }
        }
      })
    )

    const result = await runtime.resetSourceRuntimeState('test-source', {
      reason: IndexedSourceResetReasons.UserClear,
      clearSearchIndex: true
    })

    expect(store.beginSourceReplacement).toHaveBeenCalledWith('test-source')
    expect(store.commitSourceReplacement).toHaveBeenCalledWith(replacement, {
      recordCount: 0,
      indexedItemCount: 0
    })
    expect(store.abortSourceReplacement).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.UserClear,
      clearedSearchIndex: true,
      clearedSearchIndexRows: 2,
      clearedScanProgress: false
    })
  })
  it('reports unsupported source runtime reset without throwing', async () => {
    runtime.registerSource(buildSource())

    const result = await runtime.resetSourceRuntimeState('test-source', {
      reason: IndexedSourceResetReasons.HealthRepair
    })

    expect(result).toMatchObject({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.HealthRepair,
      clearedSearchIndex: false,
      clearedScanProgress: false,
      error: 'reset-not-supported'
    })

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].lastReset).toMatchObject({
      error: 'skipped:not-supported'
    })
    expect(diagnostics.sources[0].recentTasks?.[0]).toMatchObject({
      kind: 'reset',
      status: 'skipped',
      error: 'skipped:not-supported'
    })
  })

  it('waits for an active source mutation before taking the reset exclusive lease', async () => {
    const order: string[] = []
    const scanStarted = Promise.withResolvers<void>()
    const releaseScan = Promise.withResolvers<void>()
    const resetIndex = vi.fn(async () => {
      order.push('reset')
      return {
        sourceId: 'test-source',
        reason: IndexedSourceResetReasons.HealthRepair,
        clearedSearchIndex: false,
        clearedScanProgress: true,
        startedAt: 1,
        completedAt: 2
      }
    })
    runtime.registerSource(
      buildSource({
        resetIndex,
        async *scan() {
          order.push('scan:start')
          scanStarted.resolve()
          await releaseScan.promise
          order.push('scan:end')
          yield { sourceId: 'test-source', records: [], done: true }
        }
      })
    )

    const scan = runtime.scanSource('test-source', IndexedSourceScanReasons.ManualRebuild)
    await scanStarted.promise
    const reset = runtime.resetSourceRuntimeState('test-source', {
      reason: IndexedSourceResetReasons.HealthRepair,
      clearScanProgress: true
    })

    expect(resetIndex).not.toHaveBeenCalled()
    releaseScan.resolve()
    await scan
    await reset

    expect(order).toEqual(['scan:start', 'scan:end', 'reset'])
  })

  it('guards concurrent reset tasks for the same source', async () => {
    let releaseReset!: () => void
    const blocked = new Promise<void>((resolve) => {
      releaseReset = resolve
    })
    const resetIndex = vi.fn(async () => {
      await blocked
      return {
        sourceId: 'test-source',
        reason: IndexedSourceResetReasons.HealthRepair,
        clearedSearchIndex: false,
        clearedScanProgress: true,
        scanProgressRows: 1,
        startedAt: 1700000000000,
        completedAt: 1700000000100
      }
    })
    runtime.registerSource(buildSource({ resetIndex }))

    const first = runtime.resetSourceRuntimeState('test-source', {
      reason: IndexedSourceResetReasons.HealthRepair,
      clearScanProgress: true
    })
    const second = await runtime.resetSourceRuntimeState('test-source', {
      reason: IndexedSourceResetReasons.UserClear,
      clearSearchIndex: true
    })

    expect(second).toMatchObject({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.UserClear,
      clearedSearchIndex: false,
      clearedScanProgress: false,
      error: 'reset-already-running'
    })

    const diagnosticsAfterSkipped = await runtime.getDiagnostics()
    expect(diagnosticsAfterSkipped.taskRunGate).toMatchObject({
      totalEntries: 1,
      runningEntries: 1,
      blockedEntries: 1,
      entries: [
        {
          sourceId: 'test-source',
          kind: 'reset',
          blockedCount: 1,
          lastBlockedReason: 'already-running'
        }
      ]
    })
    expect(diagnosticsAfterSkipped.sources[0].taskRunGate).toMatchObject([
      {
        sourceId: 'test-source',
        kind: 'reset',
        blockedCount: 1,
        lastBlockedReason: 'already-running'
      }
    ])
    expect(diagnosticsAfterSkipped.sources[0].lastReset).toMatchObject({
      reason: IndexedSourceResetReasons.UserClear,
      error: 'skipped:already-running'
    })
    expect(diagnosticsAfterSkipped.sources[0].recentTasks?.[0]).toMatchObject({
      kind: 'reset',
      status: 'skipped',
      error: 'skipped:already-running'
    })

    releaseReset()
    await expect(first).resolves.toMatchObject({
      sourceId: 'test-source',
      reason: IndexedSourceResetReasons.HealthRepair,
      clearedScanProgress: true
    })
    expect(resetIndex).toHaveBeenCalledTimes(1)
  })

  it('exposes latest scan, watch, and reconcile task state in diagnostics', async () => {
    const batch: IndexedSourceRecordBatch = {
      sourceId: 'test-source',
      records: [
        {
          sourceId: 'test-source',
          recordId: 'record-1',
          stableKey: 'record-1',
          kind: 'file',
          title: 'Record 1'
        }
      ],
      done: true
    }
    const delta: IndexedSourceDelta = {
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt'
    }
    runtime.registerSource(
      buildSource({
        async *scan() {
          yield batch
        },
        handleWatchEvent: vi.fn(async () => [delta]),
        reconcile: vi.fn(async () => ({
          sourceId: 'test-source',
          added: 1,
          changed: 2,
          deleted: 3,
          skipped: 4,
          errors: 0,
          startedAt: 1700000000000,
          completedAt: 1700000000100
        }))
      })
    )

    await runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)
    await runtime.routeWatchEvent({
      sourceId: 'test-source',
      action: 'change',
      path: '/tmp/tuff-source/a.txt',
      occurredAt: 1700000000200
    })
    await runtime.reconcileSource('test-source')

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0]).toMatchObject({
      lastScan: {
        jobId: 'test-source:scan:1',
        queuedAt: expect.any(Number),
        batches: 1,
        records: 1
      },
      lastWatch: {
        occurredAt: 1700000000200,
        jobId: 'test-source:watch:1',
        queuedAt: expect.any(Number),
        action: 'change',
        path: '/tmp/tuff-source/a.txt',
        deltas: 1,
        appliedDeltas: 1,
        failedDeltas: 0
      },
      lastReconcile: {
        added: 1,
        changed: 2,
        deleted: 3,
        skipped: 4,
        errors: 0
      }
    })
    expect(diagnostics.sources[0].recentTasks).toMatchObject([
      {
        kind: 'reconcile',
        status: 'succeeded',
        jobId: 'test-source:reconcile:1',
        summary: {
          added: 1,
          changed: 2,
          deleted: 3
        }
      },
      {
        kind: 'watch',
        status: 'succeeded',
        jobId: 'test-source:watch:1',
        summary: {
          action: 'change',
          appliedDeltas: 1,
          failedDeltas: 0
        }
      },
      {
        kind: 'scan',
        status: 'succeeded',
        jobId: 'test-source:scan:1',
        summary: {
          batches: 1,
          records: 1
        }
      }
    ])
  })

  it('clears durable task state only when clearTaskStateStore is explicitly requested', async () => {
    const clear = vi.fn(async () => {})
    runtime = new IndexingRuntime({
      store: store,
      taskStateStore: {
        load: vi.fn(async () => undefined),
        save: vi.fn(async () => {}),
        delete: vi.fn(async () => {}),
        clear
      }
    })

    await runtime.clear({ clearTaskStateStore: false })
    expect(clear).not.toHaveBeenCalled()

    await runtime.clear({ clearTaskStateStore: true })
    expect(clear).toHaveBeenCalledTimes(1)
  })

  it('keeps bounded recent runtime task history per source', async () => {
    runtime.registerSource(buildSource())

    for (let index = 0; index < 10; index += 1) {
      await runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)
    }

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].recentTasks).toHaveLength(8)
    expect(diagnostics.sources[0].recentTasks?.[0]).toMatchObject({
      kind: 'scan',
      jobId: 'test-source:scan:10'
    })
    expect(diagnostics.sources[0].recentTasks?.[7]).toMatchObject({
      kind: 'scan',
      jobId: 'test-source:scan:3'
    })
  })

  it('hydrates runtime task history from the injected task state store', async () => {
    const persistedState: IndexedSourceRuntimeTaskState = {
      lastScan: {
        startedAt: 1700000000000,
        completedAt: 1700000000100,
        jobId: 'test-source:scan:persisted',
        batches: 1,
        records: 2,
        indexedRecords: 2
      },
      recentTasks: [
        {
          kind: 'scan',
          status: 'succeeded',
          startedAt: 1700000000000,
          completedAt: 1700000000100,
          jobId: 'test-source:scan:persisted'
        }
      ]
    }
    runtime = new IndexingRuntime({
      store: store,
      taskStateStore: {
        load: vi.fn(async () => persistedState),
        save: vi.fn(async () => {}),
        delete: vi.fn(async () => {}),
        clear: vi.fn(async () => {})
      }
    })
    runtime.registerSource(buildSource())

    const diagnostics = await runtime.getDiagnostics()

    expect(diagnostics.sources[0].lastScan).toMatchObject({
      jobId: 'test-source:scan:persisted',
      records: 2
    })
    expect(diagnostics.sources[0].recentTasks?.[0]).toMatchObject({
      kind: 'scan',
      status: 'succeeded',
      jobId: 'test-source:scan:persisted'
    })
  })

  it('isolates diagnostics task-state snapshots from runtime cache mutation', async () => {
    const persistedState: IndexedSourceRuntimeTaskState = {
      lastScan: {
        startedAt: 1700000000000,
        completedAt: 1700000000100,
        jobId: 'test-source:scan:persisted',
        batches: 1,
        records: 2,
        indexedRecords: 2
      },
      recentTasks: [
        {
          kind: 'scan',
          status: 'succeeded',
          startedAt: 1700000000000,
          completedAt: 1700000000100,
          jobId: 'test-source:scan:persisted',
          summary: {
            records: 2,
            phase: 'source'
          }
        }
      ]
    }
    runtime = new IndexingRuntime({
      store: store,
      taskStateStore: {
        load: vi.fn(async () => persistedState),
        save: vi.fn(async () => {}),
        delete: vi.fn(async () => {}),
        clear: vi.fn(async () => {})
      }
    })
    runtime.registerSource(buildSource())

    const firstDiagnostics = await runtime.getDiagnostics()
    if (!firstDiagnostics.sources[0].lastScan || !firstDiagnostics.sources[0].recentTasks?.[0])
      throw new Error('Expected hydrated task state')

    firstDiagnostics.sources[0].lastScan.records = 999
    firstDiagnostics.sources[0].recentTasks[0].jobId = 'mutated'
    firstDiagnostics.sources[0].recentTasks[0].summary = {
      records: 999,
      phase: 'mutated'
    }

    const secondDiagnostics = await runtime.getDiagnostics()

    expect(secondDiagnostics.sources[0].lastScan).toMatchObject({
      jobId: 'test-source:scan:persisted',
      records: 2
    })
    expect(secondDiagnostics.sources[0].recentTasks?.[0]).toMatchObject({
      kind: 'scan',
      status: 'succeeded',
      jobId: 'test-source:scan:persisted',
      summary: {
        records: 2,
        phase: 'source'
      }
    })
  })

  it('hydrates scan debounce state from persisted task history', async () => {
    const completedAt = Date.now() - 100
    const save = vi.fn(async () => {})
    const scan = vi.fn(async function* () {})
    const persistedState: IndexedSourceRuntimeTaskState = {
      recentTasks: [
        {
          kind: 'scan',
          status: 'succeeded',
          startedAt: completedAt - 100,
          completedAt,
          jobId: 'test-source:scan:persisted-success'
        }
      ]
    }
    runtime = new IndexingRuntime({
      store: store,
      runGate: new IndexedSourceTaskRunGate({ debounceMs: 60_000 }),
      taskStateStore: {
        load: vi.fn(async () => persistedState),
        save,
        delete: vi.fn(async () => {}),
        clear: vi.fn(async () => {})
      }
    })
    runtime.registerSource(buildSource({ scan }))

    const result = await runtime.scanSourcesWithResult(IndexedSourceScanReasons.Scheduled)

    expect(scan).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      totalSources: 1,
      scannedSources: 0,
      skippedSources: 1,
      skipped: [
        {
          sourceId: 'test-source',
          reason: expect.stringMatching(/^scan-debounced$/)
        }
      ]
    })
    expect(save).toHaveBeenCalledWith(
      'test-source',
      expect.objectContaining({
        lastScan: expect.objectContaining({
          error: 'skipped:scan-debounced'
        }),
        recentTasks: [
          expect.objectContaining({
            kind: 'scan',
            status: 'skipped',
            error: 'skipped:scan-debounced'
          }),
          expect.objectContaining({
            kind: 'scan',
            status: 'succeeded',
            jobId: 'test-source:scan:persisted-success'
          })
        ]
      })
    )

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].taskRunGate).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: 'test-source',
          kind: 'scan',
          lastCompletedAt: completedAt,
          lastBlockedReason: 'debounced'
        })
      ])
    )
  })

  it('hydrates reconcile debounce state from persisted task history', async () => {
    const completedAt = Date.now() - 100
    const save = vi.fn(async () => {})
    const reconcile = vi.fn(async () => ({
      sourceId: 'test-source',
      added: 0,
      changed: 1,
      deleted: 0,
      skipped: 0,
      errors: 0,
      startedAt: completedAt + 100,
      completedAt: completedAt + 200
    }))
    const persistedState: IndexedSourceRuntimeTaskState = {
      recentTasks: [
        {
          kind: 'reconcile',
          status: 'succeeded',
          startedAt: completedAt - 100,
          completedAt,
          jobId: 'test-source:reconcile:persisted-success'
        }
      ]
    }
    runtime = new IndexingRuntime({
      store: store,
      runGate: new IndexedSourceTaskRunGate({ debounceMs: 60_000 }),
      taskStateStore: {
        load: vi.fn(async () => persistedState),
        save,
        delete: vi.fn(async () => {}),
        clear: vi.fn(async () => {})
      }
    })
    runtime.registerSource(buildSource({ reconcile }))

    const result = await runtime.reconcileSourcesWithResult()

    expect(reconcile).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      totalSources: 1,
      reconciledSources: 0,
      skippedSources: 1,
      skippedDetails: [
        {
          sourceId: 'test-source',
          reason: expect.stringMatching(/^reconcile-debounced$/)
        }
      ]
    })
    expect(save).toHaveBeenCalledWith(
      'test-source',
      expect.objectContaining({
        lastReconcile: expect.objectContaining({
          error: 'skipped:reconcile-debounced'
        }),
        recentTasks: [
          expect.objectContaining({
            kind: 'reconcile',
            status: 'skipped',
            error: 'skipped:reconcile-debounced'
          }),
          expect.objectContaining({
            kind: 'reconcile',
            status: 'succeeded',
            jobId: 'test-source:reconcile:persisted-success'
          })
        ]
      })
    )

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].taskRunGate).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: 'test-source',
          kind: 'reconcile',
          lastCompletedAt: completedAt,
          lastBlockedReason: 'debounced'
        })
      ])
    )
  })

  it('uses persisted scan failures to gate automatic scans after hydrate', async () => {
    const failedAt = Date.now() - 1_000
    const save = vi.fn(async () => {})
    const scan = vi.fn(async function* () {})
    const persistedState: IndexedSourceRuntimeTaskState = {
      lastScan: {
        startedAt: failedAt - 100,
        completedAt: failedAt,
        jobId: 'test-source:scan:persisted-failure',
        batches: 0,
        records: 0,
        indexedRecords: 0,
        error: 'scanner crashed'
      },
      recentTasks: [
        {
          kind: 'scan',
          status: 'failed',
          startedAt: failedAt - 100,
          completedAt: failedAt,
          jobId: 'test-source:scan:persisted-failure',
          error: 'scanner crashed'
        }
      ]
    }
    runtime = new IndexingRuntime({
      store: store,
      taskStateStore: {
        load: vi.fn(async () => persistedState),
        save,
        delete: vi.fn(async () => {}),
        clear: vi.fn(async () => {})
      }
    })
    runtime.registerSource(buildSource({ scan }))

    const result = await runtime.scanSourcesWithResult(IndexedSourceScanReasons.Scheduled)

    expect(scan).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      totalSources: 1,
      scannedSources: 0,
      skippedSources: 1,
      skipped: [
        {
          sourceId: 'test-source',
          reason: expect.stringMatching(/^retry-window:scan:/)
        }
      ]
    })
    expect(save).toHaveBeenCalledWith(
      'test-source',
      expect.objectContaining({
        lastScan: expect.objectContaining({
          error: expect.stringMatching(/^skipped:retry-window:scan:/)
        }),
        recentTasks: [
          expect.objectContaining({
            kind: 'scan',
            status: 'skipped',
            error: expect.stringMatching(/^skipped:retry-window:scan:/)
          }),
          expect.objectContaining({
            kind: 'scan',
            status: 'failed',
            jobId: 'test-source:scan:persisted-failure'
          })
        ]
      })
    )
  })

  it('allows automatic scans after a newer persisted same-kind success resets retry backoff', async () => {
    const now = Date.now()
    const failedAt = now - 1_000
    const succeededAt = now - 500
    const save = vi.fn(async () => {})
    const batch: IndexedSourceRecordBatch = {
      sourceId: 'test-source',
      records: [
        {
          sourceId: 'test-source',
          recordId: 'record-1',
          stableKey: 'record-1',
          kind: 'file',
          title: 'Record 1'
        }
      ],
      done: true
    }
    const scan = vi.fn(async function* () {
      yield batch
    })
    const persistedState: IndexedSourceRuntimeTaskState = {
      lastScan: {
        startedAt: succeededAt - 100,
        completedAt: succeededAt,
        jobId: 'test-source:scan:persisted-success',
        batches: 1,
        records: 1,
        indexedRecords: 1
      },
      recentTasks: [
        {
          kind: 'scan',
          status: 'succeeded',
          startedAt: succeededAt - 100,
          completedAt: succeededAt,
          jobId: 'test-source:scan:persisted-success'
        },
        {
          kind: 'scan',
          status: 'failed',
          startedAt: failedAt - 100,
          completedAt: failedAt,
          jobId: 'test-source:scan:persisted-failure',
          error: 'scanner crashed'
        }
      ]
    }
    runtime = new IndexingRuntime({
      store: store,
      taskStateStore: {
        load: vi.fn(async () => persistedState),
        save,
        delete: vi.fn(async () => {}),
        clear: vi.fn(async () => {})
      }
    })
    runtime.registerSource(buildSource({ scan }))

    const result = await runtime.scanSourcesWithResult(IndexedSourceScanReasons.Scheduled)

    expect(scan).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      totalSources: 1,
      scannedSources: 1,
      skippedSources: 0,
      skipped: [],
      batches: 1,
      records: 1
    })
    expect(save).toHaveBeenCalledWith(
      'test-source',
      expect.objectContaining({
        lastScan: expect.objectContaining({
          jobId: 'test-source:scan:1',
          batches: 1,
          records: 1,
          indexedRecords: 1
        }),
        recentTasks: [
          expect.objectContaining({
            kind: 'scan',
            status: 'succeeded',
            jobId: 'test-source:scan:1'
          }),
          expect.objectContaining({
            kind: 'scan',
            status: 'succeeded',
            jobId: 'test-source:scan:persisted-success'
          }),
          expect.objectContaining({
            kind: 'scan',
            status: 'failed',
            jobId: 'test-source:scan:persisted-failure'
          })
        ]
      })
    )
  })

  it('uses persisted reconcile failures to gate automatic reconciles after hydrate', async () => {
    const failedAt = Date.now() - 1_000
    const save = vi.fn(async () => {})
    const reconcile = vi.fn(async () => ({
      sourceId: 'test-source',
      added: 0,
      changed: 1,
      deleted: 0,
      skipped: 0,
      errors: 0,
      startedAt: failedAt + 100,
      completedAt: failedAt + 200
    }))
    const persistedState: IndexedSourceRuntimeTaskState = {
      lastReconcile: {
        startedAt: failedAt - 100,
        completedAt: failedAt,
        jobId: 'test-source:reconcile:persisted-failure',
        added: 0,
        changed: 0,
        deleted: 0,
        skipped: 0,
        errors: 1,
        error: 'reconcile failed'
      },
      recentTasks: [
        {
          kind: 'reconcile',
          status: 'failed',
          startedAt: failedAt - 100,
          completedAt: failedAt,
          jobId: 'test-source:reconcile:persisted-failure',
          error: 'reconcile failed'
        }
      ]
    }
    runtime = new IndexingRuntime({
      store: store,
      taskStateStore: {
        load: vi.fn(async () => persistedState),
        save,
        delete: vi.fn(async () => {}),
        clear: vi.fn(async () => {})
      }
    })
    runtime.registerSource(buildSource({ reconcile }))

    const result = await runtime.reconcileSourcesWithResult()

    expect(reconcile).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      totalSources: 1,
      reconciledSources: 0,
      skippedSources: 1,
      skippedDetails: [
        {
          sourceId: 'test-source',
          reason: expect.stringMatching(/^retry-window:reconcile:/)
        }
      ]
    })
    expect(save).toHaveBeenCalledWith(
      'test-source',
      expect.objectContaining({
        lastReconcile: expect.objectContaining({
          error: expect.stringMatching(/^skipped:retry-window:reconcile:/)
        }),
        recentTasks: [
          expect.objectContaining({
            kind: 'reconcile',
            status: 'skipped',
            error: expect.stringMatching(/^skipped:retry-window:reconcile:/)
          }),
          expect.objectContaining({
            kind: 'reconcile',
            status: 'failed',
            jobId: 'test-source:reconcile:persisted-failure'
          })
        ]
      })
    )
  })

  it('allows automatic reconciles after a newer persisted same-kind success resets retry backoff', async () => {
    const now = Date.now()
    const failedAt = now - 1_000
    const succeededAt = now - 500
    const save = vi.fn(async () => {})
    const reconcile = vi.fn(async () => ({
      sourceId: 'test-source',
      added: 0,
      changed: 2,
      deleted: 0,
      skipped: 0,
      errors: 0,
      startedAt: succeededAt + 100,
      completedAt: succeededAt + 200
    }))
    const persistedState: IndexedSourceRuntimeTaskState = {
      lastReconcile: {
        startedAt: succeededAt - 100,
        completedAt: succeededAt,
        jobId: 'test-source:reconcile:persisted-success',
        added: 1,
        changed: 0,
        deleted: 0,
        skipped: 0,
        errors: 0
      },
      recentTasks: [
        {
          kind: 'reconcile',
          status: 'succeeded',
          startedAt: succeededAt - 100,
          completedAt: succeededAt,
          jobId: 'test-source:reconcile:persisted-success'
        },
        {
          kind: 'reconcile',
          status: 'failed',
          startedAt: failedAt - 100,
          completedAt: failedAt,
          jobId: 'test-source:reconcile:persisted-failure',
          error: 'reconcile failed'
        }
      ]
    }
    runtime = new IndexingRuntime({
      store: store,
      taskStateStore: {
        load: vi.fn(async () => persistedState),
        save,
        delete: vi.fn(async () => {}),
        clear: vi.fn(async () => {})
      }
    })
    runtime.registerSource(buildSource({ reconcile }))

    const result = await runtime.reconcileSourcesWithResult()

    expect(reconcile).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      totalSources: 1,
      reconciledSources: 1,
      skippedSources: 0,
      skippedDetails: [],
      changed: 2,
      errors: 0
    })
    expect(save).toHaveBeenCalledWith(
      'test-source',
      expect.objectContaining({
        lastReconcile: expect.objectContaining({
          added: 0,
          changed: 2,
          deleted: 0,
          errors: 0
        }),
        recentTasks: [
          expect.objectContaining({
            kind: 'reconcile',
            status: 'succeeded'
          }),
          expect.objectContaining({
            kind: 'reconcile',
            status: 'succeeded',
            jobId: 'test-source:reconcile:persisted-success'
          }),
          expect.objectContaining({
            kind: 'reconcile',
            status: 'failed',
            jobId: 'test-source:reconcile:persisted-failure'
          })
        ]
      })
    )
  })

  it('records reconcile request reason and root count in diagnostics', async () => {
    const reconcile = vi.fn(async () => ({
      sourceId: 'test-source',
      added: 1,
      changed: 0,
      deleted: 0,
      skipped: 0,
      errors: 0,
      startedAt: 1700000000000,
      completedAt: 1700000000100,
      reason: IndexedSourceReconcileReasons.WatchRootRecovered
    }))
    runtime.registerSource(buildSource({ reconcile }))

    await runtime.reconcileSource('test-source', {
      reason: IndexedSourceReconcileReasons.WatchRootRecovered,
      roots: [
        {
          sourceId: 'test-source',
          path: '/tmp/tuff-source',
          permissionState: 'granted',
          reason: IndexedSourceReconcileReasons.WatchRootRecovered
        }
      ]
    })

    expect(reconcile).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: IndexedSourceReconcileReasons.WatchRootRecovered,
        roots: [
          expect.objectContaining({
            path: '/tmp/tuff-source',
            reason: IndexedSourceReconcileReasons.WatchRootRecovered
          })
        ]
      })
    )

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0].lastReconcile).toMatchObject({
      added: 1,
      reason: IndexedSourceReconcileReasons.WatchRootRecovered,
      rootCount: 1,
      jobId: 'test-source:reconcile:1',
      queuedAt: expect.any(Number)
    })
  })

  it('guards concurrent reconcile tasks for the same source', async () => {
    let releaseReconcile!: () => void
    const blocked = new Promise<void>((resolve) => {
      releaseReconcile = resolve
    })
    const reconcile = vi.fn(async () => {
      await blocked
      return {
        sourceId: 'test-source',
        added: 0,
        changed: 1,
        deleted: 0,
        skipped: 0,
        errors: 0,
        startedAt: 1700000000000,
        completedAt: 1700000000100
      }
    })
    runtime.registerSource(buildSource({ reconcile }))

    const first = runtime.reconcileSource('test-source', {
      reason: IndexedSourceReconcileReasons.Scheduled
    })
    await expect(
      runtime.reconcileSource('test-source', {
        reason: IndexedSourceReconcileReasons.ManualRepair
      })
    ).rejects.toThrow("Indexed source 'test-source' reconcile is already running")

    releaseReconcile()
    await expect(first).resolves.toMatchObject({ changed: 1 })
    expect(reconcile).toHaveBeenCalledTimes(1)
  })

  it('exposes failed batch scan and reconcile state in diagnostics', async () => {
    runtime.registerSource(
      buildSource({
        descriptor: { ...descriptor, id: 'broken' },
        async *scan() {
          throw new Error('scan failed')
        },
        reconcile: vi.fn(async () => {
          throw new Error('reconcile failed')
        })
      })
    )

    await runtime.scanSourcesWithResult(IndexedSourceScanReasons.Scheduled)
    await runtime.reconcileSourcesWithResult()

    const diagnostics = await runtime.getDiagnostics()
    expect(diagnostics.sources[0]).toMatchObject({
      lastScan: {
        jobId: 'broken:scan:1',
        queuedAt: expect.any(Number),
        batches: 0,
        records: 0,
        error: 'scan failed'
      },
      lastReconcile: {
        added: 0,
        changed: 0,
        deleted: 0,
        skipped: 0,
        errors: 1,
        error: 'reconcile failed'
      }
    })
  })

  it('returns unsupported reconcile results for sources without reconcile support', async () => {
    runtime.registerSource(buildSource())

    const result = await runtime.reconcileSource('test-source')

    expect(result).toMatchObject({
      sourceId: 'test-source',
      reason: 'reconcile-not-supported',
      added: 0,
      changed: 0,
      deleted: 0
    })
  })
  it('clears registered sources and persisted task state during explicit runtime cleanup', async () => {
    const clearTaskState = vi.fn(async () => undefined)
    runtime = new IndexingRuntime({
      store: store,
      taskStateStore: { clear: clearTaskState } as never
    })
    runtime.registerSource(buildSource())

    await runtime.clear({ clearTaskStateStore: true })

    expect(runtime.listDescriptors()).toEqual([])
    expect(clearTaskState).toHaveBeenCalledTimes(1)
  })

  it('allows an active lease to continue while an exclusive switch waits, then rejects it after release', async () => {
    const gate = new IndexingSourceMutationGate()
    const started = Promise.withResolvers<string>()
    const releaseLease = Promise.withResolvers<void>()
    const active = gate.run('file-provider', async (lease) => {
      started.resolve(lease.id)
      await releaseLease.promise
    })
    const leaseId = await started.promise
    const exclusive = gate.runExclusive('file-provider', async () => undefined)

    await expect(
      gate.runWithinLease('file-provider', leaseId, async (lease) => lease.id)
    ).resolves.toBe(leaseId)

    releaseLease.resolve()
    await active
    await exclusive

    await expect(
      gate.runWithinLease('file-provider', leaseId, async () => undefined)
    ).rejects.toThrow('INDEXING_SOURCE_MUTATION_LEASE_INVALID:file-provider')
  })

  it('serializes normal leases per source while allowing another source to progress', async () => {
    const gate = new IndexingSourceMutationGate()
    const firstStarted = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()
    const order: string[] = []
    const first = gate.run('file-provider', async () => {
      order.push('file:first:start')
      firstStarted.resolve()
      await releaseFirst.promise
      order.push('file:first:end')
    })
    await firstStarted.promise
    const second = gate.run('file-provider', async () => {
      order.push('file:second')
    })
    const otherSource = gate.run('app-provider', async () => {
      order.push('app:independent')
    })

    await otherSource
    expect(order).toEqual(['file:first:start', 'app:independent'])

    releaseFirst.resolve()
    await Promise.all([first, second])

    expect(order).toEqual(['file:first:start', 'app:independent', 'file:first:end', 'file:second'])
  })

  it('holds a late nested apply ahead of the next same-source delete after its outer lease settles', async () => {
    const gate = new IndexingSourceMutationGate()
    const lateApplyStarted = Promise.withResolvers<void>()
    const releaseLateApply = Promise.withResolvers<void>()
    const order: string[] = []
    let lateApply!: Promise<void>
    const outer = gate.run('file-provider', async (lease) => {
      lateApply = gate.runWithinLease('file-provider', lease.id, async () => {
        order.push('late-apply:start')
        lateApplyStarted.resolve()
        await releaseLateApply.promise
        order.push('late-apply:end')
      })
      await lateApplyStarted.promise
    })

    await outer
    const nextDelete = gate.run('file-provider', async () => {
      order.push('next-delete')
    })
    const exclusive = gate.runExclusive('file-provider', async () => {
      order.push('exclusive')
    })

    await Promise.resolve()
    expect(order).toEqual(['late-apply:start'])

    releaseLateApply.resolve()
    await Promise.all([lateApply, nextDelete, exclusive])

    expect(order).toEqual(['late-apply:start', 'late-apply:end', 'next-delete', 'exclusive'])
  })
  it('keeps an exclusive transition behind writer apply and source drain in one ordinary lease', async () => {
    const gate = new IndexingSourceMutationGate()
    const order: string[] = []
    const sourceDrainStarted = Promise.withResolvers<void>()
    const drainRelease = Promise.withResolvers<void>()
    const ordinary = gate.run('file-provider', async (lease) => {
      await gate.runWithinLease('file-provider', lease.id, async () => {
        order.push('writer-apply')
      })
      order.push('source-drain')
      sourceDrainStarted.resolve()
      await drainRelease.promise
    })
    const exclusive = gate.runExclusive('file-provider', async () => {
      order.push('exclusive')
    })

    await sourceDrainStarted.promise
    expect(order).toEqual(['writer-apply', 'source-drain'])
    drainRelease.resolve()
    await ordinary
    await exclusive

    expect(order).toEqual(['writer-apply', 'source-drain', 'exclusive'])
  })

  it('holds the recovery lease through delayed publication while a queued scan and reset wait', async () => {
    const gate = new IndexingSourceMutationGate()
    runtime = new IndexingRuntime({ store, sourceMutationGate: gate })
    const batch: IndexedSourceRecordBatch = {
      sourceId: 'test-source',
      records: [
        {
          sourceId: 'test-source',
          recordId: 'recovered-record',
          stableKey: 'recovered-record',
          kind: 'file',
          title: 'Recovered record'
        }
      ],
      done: false
    }
    const order: string[] = []
    const recoveryStarted = Promise.withResolvers<string>()
    const persistenceReleased = Promise.withResolvers<void>()
    const publicationSettled = Promise.withResolvers<void>()
    let resetSettled = false
    const scan = vi.fn(async function* () {
      order.push('scan:source')
      yield { sourceId: 'test-source', records: [], done: true }
    })
    runtime.registerSource(buildSource({ scan }))

    const recovery = runtime.withSourceMutationLease('test-source', async (leaseId) => {
      order.push('recovery:start')
      recoveryStarted.resolve(leaseId)
      // Standing in for the page's delayed persistence: the lease is still held here.
      await persistenceReleased.promise
      await runtime.applySourceBatch({ ...batch, mutationLeaseId: leaseId })
      order.push('recovery:published')
      publicationSettled.resolve()
      return leaseId
    })
    const leaseId = await recoveryStarted.promise

    const scanRun = runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)
    const resetRun = runtime
      .resetSourceRuntimeState('test-source', { reason: IndexedSourceResetReasons.HealthRepair })
      .then((result) => {
        resetSettled = true
        return result
      })
    // Let the queued scan and reset reach the recovery lease and stop there.
    for (let index = 0; index < 8; index += 1) await Promise.resolve()

    // Neither a scan's source work nor an exclusive reset may start under the recovery lease;
    // waiting for that lease must never admit parser/scan work early.
    expect(order).toEqual(['recovery:start'])
    expect(scan).not.toHaveBeenCalled()
    expect(resetSettled).toBe(false)

    // The page's own publication must complete on the held lease rather than queue behind the
    // successor scan (the deadlock the lease-per-page change removes).
    persistenceReleased.resolve()
    await publicationSettled.promise
    expect(store.applyBatch).toHaveBeenCalledWith(
      expect.objectContaining({ ...batch, mutationLeaseId: leaseId })
    )
    expect(order).toEqual(['recovery:start', 'recovery:published'])

    await expect(recovery).resolves.toBe(leaseId)
    await scanRun
    await expect(resetRun).resolves.toMatchObject({
      sourceId: 'test-source',
      error: 'reset-not-supported'
    })

    expect(order).toEqual(['recovery:start', 'recovery:published', 'scan:source'])
    expect(resetSettled).toBe(true)
  })

  it('releases the recovery lease and drains proven mutations when its callback fails', async () => {
    const gate = new IndexingSourceMutationGate()
    runtime = new IndexingRuntime({ store, sourceMutationGate: gate })
    const batch: IndexedSourceRecordBatch = {
      sourceId: 'test-source',
      records: [
        {
          sourceId: 'test-source',
          recordId: 'recovered-record',
          stableKey: 'recovered-record',
          kind: 'file',
          title: 'Recovered record'
        }
      ],
      done: false
    }
    const drainMutations = vi.fn(async () => undefined)
    runtime.registerSource(buildSource({ drainMutations }))
    const failure = new Error('enrichment publication failed')
    let leaseId: string | undefined

    const recovery = runtime.withSourceMutationLease('test-source', async (lease) => {
      leaseId = lease
      await runtime.applySourceBatch({ ...batch, mutationLeaseId: lease })
      throw failure
    })

    await expect(recovery).rejects.toBe(failure)
    expect(drainMutations).toHaveBeenCalledWith({ leaseId, reason: 'mutation' })
    // A failed callback must not leak the gate: the next owner takes the same source lease.
    await expect(
      runtime.withSourceMutationLease('test-source', async () => 'recovered')
    ).resolves.toBe('recovered')
  })

  it('rejects a deferred publication that carries an expired recovery lease', async () => {
    const gate = new IndexingSourceMutationGate()
    runtime = new IndexingRuntime({ store, sourceMutationGate: gate })
    runtime.registerSource(buildSource())
    const batch: IndexedSourceRecordBatch = {
      sourceId: 'test-source',
      records: [],
      done: false
    }

    const expiredLeaseId = await runtime.withSourceMutationLease(
      'test-source',
      async (lease) => lease
    )
    const currentLeaseId = await runtime.withSourceMutationLease(
      'test-source',
      async (lease) => lease
    )

    expect(currentLeaseId).not.toBe(expiredLeaseId)
    await expect(
      runtime.applySourceBatch({ ...batch, mutationLeaseId: expiredLeaseId })
    ).rejects.toThrow('INDEXING_SOURCE_MUTATION_LEASE_INVALID:test-source')
    expect(store.applyBatch).not.toHaveBeenCalled()
  })

  it('drains applied reconcile mutations before releasing the lease after source failure', async () => {
    const sourceError = new Error('reconcile source failed')
    const order: string[] = []
    const applyStarted = Promise.withResolvers<void>()
    const gate = new IndexingSourceMutationGate()
    store.applyDelta = vi.fn(async () => {
      order.push('apply')
      applyStarted.resolve()
      return {
        sourceId: 'test-source',
        action: 'change',
        indexedItemCount: 1,
        removedItemCount: 0,
        applied: true
      }
    })
    runtime = new IndexingRuntime({ store, sourceMutationGate: gate })
    runtime.registerSource(
      buildSource({
        reconcile: async (request) => {
          await request.onDelta?.({
            sourceId: 'test-source',
            action: 'change',
            record: {
              sourceId: 'test-source',
              recordId: 'one',
              stableKey: 'one',
              kind: 'file',
              title: 'One'
            }
          })
          throw sourceError
        },
        drainMutations: async () => {
          order.push('drain')
        }
      })
    )
    const reconcile = runtime.reconcileSource('test-source')
    await applyStarted.promise
    const exclusive = gate.runExclusive('test-source', async () => {
      order.push('exclusive')
    })

    await expect(reconcile).rejects.toBe(sourceError)
    await exclusive

    expect(order).toEqual(['apply', 'drain', 'exclusive'])
  })

  it('allows in-scan integrity count to continue on the outer lease while an exclusive switch waits', async () => {
    const gate = new IndexingSourceMutationGate()
    const countReached = Promise.withResolvers<void>()
    const releaseScan = Promise.withResolvers<void>()
    const order: string[] = []
    store.countSource = vi.fn(async () => {
      order.push('count')
      countReached.resolve()
      return 1
    })
    runtime = new IndexingRuntime({ store, sourceMutationGate: gate })
    runtime.registerSource(
      buildSource({
        async *scan(request) {
          await runtime.countSource('test-source', request.mutationLeaseId)
          await releaseScan.promise
          yield { sourceId: 'test-source', records: [], done: true }
        }
      })
    )

    const scan = runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)
    await countReached.promise
    const exclusive = gate.runExclusive('test-source', async () => {
      order.push('exclusive')
    })

    expect(order).toEqual(['count'])
    releaseScan.resolve()
    await scan
    await exclusive

    expect(order).toEqual(['count', 'exclusive'])
  })

  it('aborts and drains an active source scan through the public runtime API', async () => {
    const scanStarted = Promise.withResolvers<void>()
    let receivedSignal: AbortSignal | undefined
    let scanFinalized = false
    runtime.registerSource(
      buildSource({
        async *scan(request) {
          receivedSignal = request.signal
          scanStarted.resolve()
          try {
            await new Promise<void>((_resolve, reject) => {
              request.signal?.addEventListener(
                'abort',
                () => reject(request.signal?.reason ?? new Error('scan aborted')),
                { once: true }
              )
            })
          } finally {
            scanFinalized = true
          }
        }
      })
    )

    const scan = runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)
    await scanStarted.promise
    const draining = runtime.abortAndDrainSourceScans('test-source')

    expect(receivedSignal?.aborted).toBe(true)
    await expect(scan).rejects.toBeInstanceOf(Error)
    await draining
    expect(scanFinalized).toBe(true)
  })

  it('bounds abort-ignoring source scans and keeps them admitted until released', async () => {
    vi.useFakeTimers()
    try {
      const scanStarted = Promise.withResolvers<void>()
      const releaseScan = Promise.withResolvers<void>()
      let receivedSignal: AbortSignal | undefined
      runtime.registerSource(
        buildSource({
          async *scan(request) {
            receivedSignal = request.signal
            scanStarted.resolve()
            await releaseScan.promise
            yield { sourceId: 'test-source', records: [], done: true }
          }
        })
      )

      const scan = runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)
      await scanStarted.promise
      const draining = runtime.abortAndDrainSourceScans('test-source', 1)
      const timeout = expect(draining).rejects.toThrow(
        'INDEXED_SOURCE_SCAN_DRAIN_TIMEOUT:test-source'
      )

      expect(receivedSignal?.aborted).toBe(true)
      await vi.advanceTimersByTimeAsync(1)
      await timeout

      let admittedDrainSettled = false
      const admittedDrain = runtime.drainAdmittedTasks().then(() => {
        admittedDrainSettled = true
      })
      await Promise.resolve()
      expect(admittedDrainSettled).toBe(false)

      releaseScan.resolve()
      await Promise.all([scan, admittedDrain])
      await expect(runtime.abortAndDrainSourceScans('test-source', 1)).resolves.toBeUndefined()
      expect(admittedDrainSettled).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    {
      name: 'watch',
      operation: () =>
        runtime.routeWatchEvent({
          sourceId: 'test-source',
          action: 'change',
          path: '/tmp/tuff-source/after-close.txt',
          occurredAt: 1700000000000
        })
    },
    {
      name: 'scan',
      operation: () => runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)
    },
    {
      name: 'batch scan',
      operation: () => runtime.scanSourcesWithResult(IndexedSourceScanReasons.Scheduled)
    },
    {
      name: 'reconcile',
      operation: () => runtime.reconcileSource('test-source')
    },
    {
      name: 'batch reconcile',
      operation: () => runtime.reconcileSourcesWithResult()
    },
    {
      name: 'reset',
      operation: () => runtime.resetSourceRuntimeState('test-source')
    },
    {
      name: 'writer switch',
      operation: () => runtime.switchSourceWriter('test-source', 'legacy')
    }
  ])(
    'rejects new $name maintenance after shutdown before source or store work',
    async ({ operation }) => {
      const sourceCalls: string[] = []
      runtime.registerSource(
        buildSource({
          getHealth: async () => {
            sourceCalls.push('health')
            return readyHealth
          },
          getRoots: async () => {
            sourceCalls.push('roots')
            return []
          },
          async *scan() {
            sourceCalls.push('scan')
          },
          handleWatchEvent: async () => {
            sourceCalls.push('watch')
            return []
          },
          reconcile: async () => {
            sourceCalls.push('reconcile')
            return {
              sourceId: 'test-source',
              added: 0,
              changed: 0,
              deleted: 0,
              skipped: 0,
              errors: 0,
              startedAt: 1700000000000,
              completedAt: 1700000000000
            }
          },
          resetIndex: async () => {
            sourceCalls.push('reset')
            return {
              sourceId: 'test-source',
              reason: IndexedSourceResetReasons.HealthRepair,
              clearedSearchIndex: false,
              clearedScanProgress: false,
              startedAt: 1700000000000,
              completedAt: 1700000000000
            }
          }
        })
      )

      runtime.beginShutdown()

      await expect(operation()).rejects.toThrow('INDEXING_RUNTIME_SHUTTING_DOWN')

      expect(sourceCalls).toEqual([])
      expect(store.applyBatch).not.toHaveBeenCalled()
      expect(store.applyDelta).not.toHaveBeenCalled()
      expect(store.clearSource).not.toHaveBeenCalled()
      expect(store.replaceSource).not.toHaveBeenCalled()
      expect(store.beginSourceReplacement).not.toHaveBeenCalled()
      expect(store.stageSourceReplacement).not.toHaveBeenCalled()
      expect(store.commitSourceReplacement).not.toHaveBeenCalled()
      expect(store.abortSourceReplacement).not.toHaveBeenCalled()
      expect(store.cleanupSource).not.toHaveBeenCalled()
      expect(store.countSource).not.toHaveBeenCalled()
    }
  )

  it('drains reset admitted during task-state preflight only after the reset source work settles', async () => {
    const taskStateLoadStarted = Promise.withResolvers<void>()
    const releaseTaskStateLoad = Promise.withResolvers<void>()
    const resetStarted = Promise.withResolvers<void>()
    const releaseReset = Promise.withResolvers<void>()
    const load = vi.fn(async () => {
      taskStateLoadStarted.resolve()
      await releaseTaskStateLoad.promise
      return undefined
    })
    const resetIndex = vi.fn(async () => {
      resetStarted.resolve()
      await releaseReset.promise
      return {
        sourceId: 'test-source',
        reason: IndexedSourceResetReasons.HealthRepair,
        clearedSearchIndex: false,
        clearedScanProgress: false,
        startedAt: 1700000000000,
        completedAt: 1700000000000
      }
    })
    runtime = new IndexingRuntime({
      store,
      taskStateStore: {
        load,
        save: vi.fn(async () => {}),
        delete: vi.fn(async () => {}),
        clear: vi.fn(async () => {})
      }
    })
    runtime.registerSource(buildSource({ resetIndex }))

    const reset = runtime.resetSourceRuntimeState('test-source')
    await taskStateLoadStarted.promise

    runtime.beginShutdown()
    let drainSettled = false
    const drain = runtime.drainAdmittedTasks().then(() => {
      drainSettled = true
    })

    await Promise.resolve()
    expect(resetIndex).not.toHaveBeenCalled()
    expect(drainSettled).toBe(false)

    releaseTaskStateLoad.resolve()
    await resetStarted.promise
    await Promise.resolve()

    expect(drainSettled).toBe(false)
    releaseReset.resolve()
    await Promise.all([reset, drain])

    expect(resetIndex).toHaveBeenCalledTimes(1)
    expect(drainSettled).toBe(true)
  })

  it('drains reconcile admitted during diagnostics preflight only after source reconciliation settles', async () => {
    const diagnosticsStarted = Promise.withResolvers<void>()
    const releaseDiagnostics = Promise.withResolvers<void>()
    const reconcileStarted = Promise.withResolvers<void>()
    const releaseReconcile = Promise.withResolvers<void>()
    const reconcile = vi.fn(async () => {
      reconcileStarted.resolve()
      await releaseReconcile.promise
      return {
        sourceId: 'test-source',
        added: 0,
        changed: 0,
        deleted: 0,
        skipped: 0,
        errors: 0,
        startedAt: 1700000000000,
        completedAt: 1700000000000
      }
    })
    runtime.registerSource(
      buildSource({
        getHealth: async () => {
          diagnosticsStarted.resolve()
          await releaseDiagnostics.promise
          return readyHealth
        },
        reconcile
      })
    )

    const reconciliation = runtime.reconcileSource('test-source')
    await diagnosticsStarted.promise

    runtime.beginShutdown()
    let drainSettled = false
    const drain = runtime.drainAdmittedTasks().then(() => {
      drainSettled = true
    })

    await Promise.resolve()
    expect(reconcile).not.toHaveBeenCalled()
    expect(drainSettled).toBe(false)

    releaseDiagnostics.resolve()
    await reconcileStarted.promise
    await Promise.resolve()

    expect(drainSettled).toBe(false)
    releaseReconcile.resolve()
    await Promise.all([reconciliation, drain])

    expect(reconcile).toHaveBeenCalledTimes(1)
    expect(drainSettled).toBe(true)
  })

  it('allows an admitted scan to apply batch and delta through its existing lease after shutdown closes admission', async () => {
    const scanStarted = Promise.withResolvers<string>()
    const allowLeasedApplies = Promise.withResolvers<void>()
    const batch: IndexedSourceRecordBatch = {
      sourceId: 'test-source',
      mutationLeaseId: '',
      records: [
        {
          sourceId: 'test-source',
          recordId: 'leased-record',
          stableKey: 'leased-record',
          kind: 'file',
          title: 'Leased record'
        }
      ],
      done: false
    }
    const delta: IndexedSourceDelta = {
      sourceId: 'test-source',
      mutationLeaseId: '',
      action: 'change',
      record: {
        sourceId: 'test-source',
        recordId: 'leased-record',
        stableKey: 'leased-record',
        kind: 'file',
        title: 'Leased record'
      }
    }
    runtime.registerSource(
      buildSource({
        async *scan(request) {
          const leaseId = request.mutationLeaseId
          if (!leaseId) throw new Error('Expected scan mutation lease')
          batch.mutationLeaseId = leaseId
          delta.mutationLeaseId = leaseId
          scanStarted.resolve(leaseId)
          await allowLeasedApplies.promise
          await runtime.applySourceBatch(batch)
          await runtime.applySourceDelta(delta)
        }
      })
    )

    const scan = runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)
    const leaseId = await scanStarted.promise

    runtime.beginShutdown()
    let drainSettled = false
    const drain = runtime.drainAdmittedTasks().then(() => {
      drainSettled = true
    })

    await expect(
      runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)
    ).rejects.toThrow('INDEXING_RUNTIME_SHUTTING_DOWN')
    expect(drainSettled).toBe(false)

    allowLeasedApplies.resolve()
    await Promise.all([scan, drain])

    expect(store.applyBatch).toHaveBeenCalledWith(
      expect.objectContaining({ ...batch, mutationLeaseId: leaseId })
    )
    expect(store.applyDelta).toHaveBeenCalledWith(
      expect.objectContaining({ ...delta, mutationLeaseId: leaseId })
    )
    expect(drainSettled).toBe(true)
  })

  it('keeps shutdown admission closed permanently after runtime clear', async () => {
    runtime.registerSource(buildSource())
    runtime.beginShutdown()
    await runtime.clear()

    expect(runtime.listDescriptors()).toEqual([])
    await expect(
      runtime.scanSource('test-source', IndexedSourceScanReasons.Scheduled)
    ).rejects.toThrow('INDEXING_RUNTIME_SHUTTING_DOWN')
  })
})
