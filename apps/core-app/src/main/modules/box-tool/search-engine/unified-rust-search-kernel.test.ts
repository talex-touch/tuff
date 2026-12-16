import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import type { TuffItem, TuffQuery } from '@talex-touch/utils'
import type { NativeCancelTokenHandle } from '@talex-touch/tuff-native/file-index'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AppSearchCatalogService,
  registerAppSearchCatalogUnifiedSink,
  type AppCatalogRow
} from '../addon/apps/services/app-search-catalog-service'
import type { ScannedAppInfo } from '../addon/apps/app-types'
import {
  SearchKernelClient,
  createSearchKernelRuntime,
  type SearchKernelChildProcess,
  type SearchKernelParentPort
} from './kernel'
import {
  UNIFIED_PROVIDER_BITS,
  UnifiedRustSearchKernel,
  buildDefaultDivisionBoxCommandRecords,
  detectNativeMmapSnapshotSupport,
  inspectSnapshotMagicHeader,
  loadNativeArenaSnapshotWithFallback,
  safeGetOptionalExport,
  saveNativeArenaSnapshotV4WithFallback,
  type NativeFileArenaMmapHandle,
  type NativeMmapArenaStats,
  type UnifiedSearchArenaHandle,
  type UnifiedSearchHit,
  type UnifiedSearchItemInput,
  type UnifiedSearchOptions,
  type UnifiedSearchResult,
  type UnifiedSearchStats
} from './unified-rust-search-kernel'

/**
 * Deterministic in-memory test double matching `@w2-rust-mmap`'s exact #65 `UnifiedSearchArenaHandle`
 * N-API contract so we can test incremental sync, bitmasking, ranking, cancel tokens, and kernel
 * IPC round-trips before and after the rebuilt `.node` lands.
 */
class FakeUnifiedSearchArena implements UnifiedSearchArenaHandle {
  readonly itemsByBit = new Map<number, Map<string, UnifiedSearchItemInput>>()
  replaceCalls = 0
  upsertCalls = 0
  removeCalls = 0
  searchCalls = 0
  clearCalls = 0
  lastSearchOptions: UnifiedSearchOptions | undefined
  lastCancelToken: NativeCancelTokenHandle | null | undefined

  private computeStats(): UnifiedSearchStats {
    let totalItems = 0
    let pinnedCount = 0
    let activeProviderMask = 0
    const providerCounts: Record<string, number> = {}

    for (const [bit, map] of this.itemsByBit.entries()) {
      if (map.size === 0) continue
      activeProviderMask |= bit
      providerCounts[String(bit)] = map.size
      totalItems += map.size
      for (const item of map.values()) {
        if (item.pinned) pinnedCount += 1
      }
    }
    return {
      totalItems,
      pinnedCount,
      providerCounts,
      activeProviderMask,
      memoryBytes: totalItems * 192
    }
  }

  async replaceProviderItemsAsync(
    providerBit: number,
    items: UnifiedSearchItemInput[]
  ): Promise<UnifiedSearchStats> {
    this.replaceCalls += 1
    const bucket = new Map<string, UnifiedSearchItemInput>()
    for (const item of items) {
      bucket.set(item.id, { ...item, providerBit })
    }
    if (bucket.size === 0) this.itemsByBit.delete(providerBit)
    else this.itemsByBit.set(providerBit, bucket)
    return this.computeStats()
  }

  async upsertProviderItemsAsync(
    providerBit: number,
    items: UnifiedSearchItemInput[]
  ): Promise<UnifiedSearchStats> {
    this.upsertCalls += 1
    let bucket = this.itemsByBit.get(providerBit)
    if (!bucket) {
      bucket = new Map<string, UnifiedSearchItemInput>()
      this.itemsByBit.set(providerBit, bucket)
    }
    for (const item of items) {
      bucket.set(item.id, { ...item, providerBit })
    }
    return this.computeStats()
  }

  async removeProviderItemsAsync(providerBit: number, ids: string[]): Promise<UnifiedSearchStats> {
    this.removeCalls += 1
    const bucket = this.itemsByBit.get(providerBit)
    if (bucket) {
      for (const id of ids) bucket.delete(id)
      if (bucket.size === 0) this.itemsByBit.delete(providerBit)
    }
    return this.computeStats()
  }

  async clearProviderAsync(providerBit: number): Promise<UnifiedSearchStats> {
    this.itemsByBit.delete(providerBit)
    return this.computeStats()
  }

  clear(): void {
    this.clearCalls += 1
    this.itemsByBit.clear()
  }

  async search(
    query: string,
    options: UnifiedSearchOptions = {},
    cancelToken?: NativeCancelTokenHandle | null
  ): Promise<UnifiedSearchResult> {
    const startedAt = performance.now()
    this.searchCalls += 1
    this.lastSearchOptions = options
    this.lastCancelToken = cancelToken

    if (cancelToken?.isCancelled()) {
      return {
        items: [],
        totalIndexed: this.computeStats().totalItems,
        evaluatedCandidates: 0,
        bitmapRejected: 0,
        durationMs: performance.now() - startedAt,
        cancelled: true
      }
    }

    const q = query.trim().toLowerCase()
    const mask = options.providerMask
    const limit = options.limit ?? 50
    const minScore = options.minScore ?? 0
    const pinFirst = options.pinFirst !== false
    const hits: UnifiedSearchHit[] = []
    let totalIndexed = 0
    let evaluatedCandidates = 0
    let bitmapRejected = 0

    for (const [bit, bucket] of this.itemsByBit.entries()) {
      totalIndexed += bucket.size
      if (mask !== undefined && (mask & bit) === 0) continue
      for (const item of bucket.values()) {
        evaluatedCandidates += 1
        const titleLower = item.title.toLowerCase()
        const haystacks = [
          titleLower,
          ...(item.aliases ?? []).map((a) => a.toLowerCase()),
          ...(item.keywords ?? []).map((k) => k.toLowerCase())
        ]
        let matchScore = 0
        let matchKind = ''
        if (titleLower === q) {
          matchScore = 1000
          matchKind = 'exact'
        } else if (titleLower.startsWith(q)) {
          matchScore = 750
          matchKind = 'prefix'
        } else if (haystacks.some((h) => h === q)) {
          matchScore = 850
          matchKind = 'keyword_exact'
        } else if (haystacks.some((h) => h.startsWith(q))) {
          matchScore = 620
          matchKind = 'keyword_prefix'
        } else if (haystacks.some((h) => h.includes(q))) {
          matchScore = 400
          matchKind = 'substring'
        } else {
          bitmapRejected += 1
          continue
        }

        const kindBias = item.kindBias ?? 0
        const usageScore = item.usageScore ?? 0
        const score = matchScore + kindBias + usageScore * 10 + (item.completionCount ?? 0) * 15
        if (score < minScore) continue
        hits.push({
          id: item.id,
          providerBit: bit,
          title: item.title,
          subtitle: item.subtitle ?? '',
          score,
          matchScore,
          matchKind,
          matchedRanges: [[0, Math.min(q.length, item.title.length)]],
          pinned: item.pinned === true,
          kindBias,
          usageScore,
          recencyMs: item.recencyMs ?? 0
        })
      }
    }

    hits.sort((left, right) => {
      if (pinFirst && left.pinned !== right.pinned) return left.pinned ? -1 : 1
      if (right.score !== left.score) return right.score - left.score
      return left.id.localeCompare(right.id)
    })

    return {
      items: hits.slice(0, limit),
      totalIndexed,
      evaluatedCandidates,
      bitmapRejected,
      durationMs: performance.now() - startedAt,
      cancelled: false
    }
  }

  getStats(): UnifiedSearchStats {
    return this.computeStats()
  }
}

function createFakeCancelToken(): NativeCancelTokenHandle {
  let cancelled = false
  return {
    cancel: () => {
      cancelled = true
    },
    isCancelled: () => cancelled,
    reset: () => {
      cancelled = false
    }
  }
}

function buildStubItem(
  id: string,
  providerId: string,
  title: string,
  kind: TuffItem['kind']
): TuffItem {
  return {
    id,
    kind,
    source: {
      id: providerId,
      name: providerId,
      type: kind === 'app' ? 'application' : kind === 'file' ? 'file' : 'plugin'
    },
    render: {
      mode: 'default',
      basic: { title }
    }
  }
}

function createWiredKernelHarness(options: {
  unifiedArena?: UnifiedSearchArenaHandle | null
  fileArena?: NativeFileArenaMmapHandle | null
  createCancelToken?: () => NativeCancelTokenHandle | null
}): { kernelClient: SearchKernelClient } {
  const kernelClient = new SearchKernelClient({
    resolveEntryPath: () => '/virtual/out/main/search-kernel-process.js',
    registerBeforeQuit: () => () => {},
    autoRestart: false,
    fork: () => {
      const childListeners = new Map<string, Set<(...args: unknown[]) => void>>()
      const portListeners = new Set<(event: { data: unknown }) => void>()
      const emit = (event: string, ...args: unknown[]): void => {
        for (const listener of Array.from(childListeners.get(event) ?? [])) {
          listener(...args)
        }
      }
      const child: SearchKernelChildProcess = {
        pid: 9801,
        stdout: { on: () => {} },
        stderr: { on: () => {} },
        on(event, listener) {
          const bucket = childListeners.get(event) ?? new Set<(...args: unknown[]) => void>()
          bucket.add(listener as (...args: unknown[]) => void)
          childListeners.set(event, bucket)
          return this
        },
        off(event, listener) {
          childListeners.get(event)?.delete(listener as (...args: unknown[]) => void)
          return this
        },
        postMessage(message) {
          queueMicrotask(() => {
            for (const listener of Array.from(portListeners)) {
              listener({ data: message })
            }
          })
        },
        kill() {
          queueMicrotask(() => emit('exit', 1))
          return true
        }
      }
      const parentPort: SearchKernelParentPort = {
        on(_event, listener) {
          portListeners.add(listener)
        },
        off(_event, listener) {
          portListeners.delete(listener)
        },
        postMessage(message) {
          queueMicrotask(() => emit('message', message))
        }
      }

      createSearchKernelRuntime({
        port: parentPort,
        pid: 9801,
        exit: (code) => queueMicrotask(() => emit('exit', code)),
        scheduleExit: (cb) => queueMicrotask(cb),
        workerHandlersOptions: {
          createUnifiedSearchArena: () => options.unifiedArena ?? null,
          createFileArena: () => options.fileArena ?? null,
          createCancelToken: options.createCancelToken ?? createFakeCancelToken
        }
      })
      return child
    }
  })

  return { kernelClient }
}

describe('UnifiedRustSearchKernel & TUFFIDX4 mmap lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('uses safeGetOptionalExport feature detection and falls back cleanly when Wave-2 N-API exports are absent', async () => {
    const throwingProxy = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error('proxy trap boom')
        }
      }
    )
    expect(safeGetOptionalExport(throwingProxy, 'createUnifiedSearchArena')).toBeUndefined()
    expect(safeGetOptionalExport(null, 'createUnifiedSearchArena')).toBeUndefined()

    // Pre-Wave-2 module lacking `createUnifiedSearchArena`: initializes to clean fallback with 0 throws.
    const kernel = new UnifiedRustSearchKernel({
      useKernelProcess: false,
      loadNativeModule: async () => ({
        getFileIndexSupport: () => ({
          supported: true,
          platform: 'darwin',
          hasBulkScanner: true,
          hasNativeFsevents: true,
          hasNativeSpotlight: true,
          hasNativeFrontmostApp: true
        })
      })
    })

    await expect(kernel.initialize()).resolves.toBe(false)
    expect(kernel.isActive()).toBe(false)
    expect(kernel.getStatus().backend).toBe('fallback')
    await expect(
      kernel.searchUnifiedItems(
        { text: 'vscode', inputs: [] },
        { eligibleProviderIds: ['app-provider'] }
      )
    ).resolves.toBeNull()
    await kernel.dispose()
  })

  it('syncs apps, plugin features, plugin entities, DivisionBox commands, and files incrementally into a single-pass unified fast path', async () => {
    const fakeArena = new FakeUnifiedSearchArena()
    const cancelTokens: NativeCancelTokenHandle[] = []
    const kernel = new UnifiedRustSearchKernel({
      useKernelProcess: false,
      createArena: () => fakeArena,
      createCancelToken: () => {
        const token = createFakeCancelToken()
        cancelTokens.push(token)
        return token
      }
    })

    // Sync before initialize() buffers cleanly and replays atomically once initialize() runs.
    const buffered = await kernel.syncDivisionBoxCommands(
      buildDefaultDivisionBoxCommandRecords().map((cmd) => ({
        ...cmd,
        materialize: (hit) => buildStubItem(hit.id, 'division-box', hit.title, 'command')
      }))
    )
    expect(buffered.mode).toBe('buffered')

    await expect(kernel.initialize()).resolves.toBe(true)
    expect(kernel.isActive()).toBe(true)
    expect(fakeArena.replaceCalls).toBe(1)

    // Sync Apps (bit 2), PluginFeatures (bit 4), PluginEntities (bit 8), Files (bit 1)
    const appSync1 = await kernel.syncAppCatalogEntries([
      {
        catalogId: 'app:vscode',
        title: 'Visual Studio Code',
        nativeKeywords: new Set(['vscode', 'code']),
        materialize: (hit) => buildStubItem(hit.id, 'app-provider', hit.title, 'app')
      },
      {
        catalogId: 'app:obsidian',
        title: 'Obsidian',
        nativeKeywords: new Set(['obsidian', 'notes']),
        materialize: (hit) => buildStubItem(hit.id, 'app-provider', hit.title, 'app')
      },
      {
        catalogId: 'app:slack',
        title: 'Slack',
        nativeKeywords: new Set(['slack', 'chat']),
        materialize: (hit) => buildStubItem(hit.id, 'app-provider', hit.title, 'app')
      }
    ])
    expect(appSync1.mode).toBe('replace')

    // Identical re-sync is a 0-N-API-call noop!
    const callsBeforeNoop = fakeArena.replaceCalls + fakeArena.upsertCalls + fakeArena.removeCalls
    const appNoop = await kernel.syncAppCatalogEntries([
      {
        catalogId: 'app:vscode',
        title: 'Visual Studio Code',
        nativeKeywords: new Set(['vscode', 'code']),
        materialize: (hit) => buildStubItem(hit.id, 'app-provider', hit.title, 'app')
      },
      {
        catalogId: 'app:obsidian',
        title: 'Obsidian',
        nativeKeywords: new Set(['obsidian', 'notes']),
        materialize: (hit) => buildStubItem(hit.id, 'app-provider', hit.title, 'app')
      },
      {
        catalogId: 'app:slack',
        title: 'Slack',
        nativeKeywords: new Set(['slack', 'chat']),
        materialize: (hit) => buildStubItem(hit.id, 'app-provider', hit.title, 'app')
      }
    ])
    expect(appNoop.mode).toBe('noop')
    expect(fakeArena.replaceCalls + fakeArena.upsertCalls + fakeArena.removeCalls).toBe(
      callsBeforeNoop
    )

    // Small diff (1 of 3 apps changed) uses incremental upsert, NOT full replace!
    const appIncremental = await kernel.syncAppCatalogEntries([
      {
        catalogId: 'app:vscode',
        title: 'Visual Studio Code Insiders',
        nativeKeywords: new Set(['vscode', 'code', 'insiders']),
        materialize: (hit) => buildStubItem(hit.id, 'app-provider', hit.title, 'app')
      },
      {
        catalogId: 'app:obsidian',
        title: 'Obsidian',
        nativeKeywords: new Set(['obsidian', 'notes']),
        materialize: (hit) => buildStubItem(hit.id, 'app-provider', hit.title, 'app')
      },
      {
        catalogId: 'app:slack',
        title: 'Slack',
        nativeKeywords: new Set(['slack', 'chat']),
        materialize: (hit) => buildStubItem(hit.id, 'app-provider', hit.title, 'app')
      }
    ])
    expect(appIncremental.mode).toBe('incremental')
    expect(appIncremental.upserted).toBe(1)
    expect(appIncremental.removed).toBe(0)
    expect(fakeArena.upsertCalls).toBe(1)

    await kernel.syncPluginFeatures([
      {
        id: 'json-formatter/format',
        pluginName: 'json-formatter',
        title: 'JSON Code Formatter',
        keywords: ['json', 'code', 'format'],
        materialize: (hit) => buildStubItem(hit.id, 'plugin-features', hit.title, 'feature')
      }
    ])
    await kernel.syncPluginEntities([
      {
        id: 'plugin-entity:code-runner',
        pluginName: 'code-runner',
        title: 'Code Runner Plugin',
        keywords: ['code', 'runner'],
        materialize: (hit) => buildStubItem(hit.id, 'plugin-entities', hit.title, 'plugin')
      }
    ])
    await kernel.syncFileEntries([
      {
        id: '/Users/demo/code-notes.md',
        title: 'code-notes.md',
        path: '/Users/demo/code-notes.md',
        keywords: ['code', 'notes'],
        materialize: (hit) => buildStubItem(hit.id, 'file-provider', hit.title, 'file')
      }
    ])

    // Single-pass unified search across APP | PLUGIN_FEATURE | PLUGIN_ENTITY | COMMAND | FILE!
    const query: TuffQuery = { text: 'code', inputs: [] }
    const unified = await kernel.searchUnifiedItems(query, {
      eligibleProviderIds: [
        'app-provider',
        'plugin-features',
        'plugin-entities',
        'division-box',
        'file-provider'
      ]
    })

    expect(unified).not.toBeNull()
    expect(fakeArena.searchCalls).toBe(1)
    expect(fakeArena.lastSearchOptions?.providerMask).toBe(
      UNIFIED_PROVIDER_BITS.APP |
        UNIFIED_PROVIDER_BITS.PLUGIN_FEATURE |
        UNIFIED_PROVIDER_BITS.PLUGIN_ENTITY |
        UNIFIED_PROVIDER_BITS.COMMAND |
        UNIFIED_PROVIDER_BITS.FILE
    )
    expect(unified!.items.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        'app:vscode',
        'json-formatter/format',
        'plugin-entity:code-runner',
        '/Users/demo/code-notes.md'
      ])
    )
    expect(
      (unified!.items[0]?.meta?.extension?.search as { unifiedKernel?: boolean })?.unifiedKernel
    ).toBe(true)

    // Pinning an item updates ranking signals incrementally and floats it to rank #1!
    await kernel.updateItemSignals(UNIFIED_PROVIDER_BITS.PLUGIN_FEATURE, [
      { id: 'json-formatter/format', pinned: true, usageScore: 5 }
    ])
    const afterPin = await kernel.searchUnifiedItems(query, {
      eligibleProviderIds: ['app-provider', 'plugin-features']
    })
    expect(afterPin?.items[0]?.id).toBe('json-formatter/format')
    expect(afterPin?.items[0]?.scoring?.pinned).toBe(true)

    // Shared COMMAND provider bit isolation: division-box never swallows system-actions-provider
    expect(kernel.hasMaterializableProvider('division-box')).toBe(true)
    expect(kernel.hasMaterializableProvider('system-actions-provider')).toBe(false)
    expect(kernel.getStatus().materializableProviderIds).toEqual([
      'app-provider',
      'division-box',
      'file-provider',
      'plugin-entities',
      'plugin-features'
    ])

    // DivisionBox command recall works in single pass too
    const divBox = await kernel.searchUnifiedItems(
      { text: 'detach', inputs: [] },
      { eligibleProviderIds: ['division-box', 'app-provider'] }
    )
    expect(divBox?.items[0]?.id).toBe('division-box:detach-current')
    expect(
      await kernel.searchUnifiedItems(
        { text: 'detach', inputs: [] },
        { eligibleProviderIds: ['system-actions-provider'] }
      )
    ).toBeNull()

    // Non-text inputs bypass unified text fast path cleanly (fallback to specialized providers)
    const withImageInput = await kernel.searchUnifiedItems(
      { text: 'code', inputs: [{ type: 'image' as never, content: 'data:image/png;base64,AA==' }] },
      { eligibleProviderIds: ['app-provider'] }
    )
    expect(withImageInput).toBeNull()

    // AbortSignal propagates into NativeCancelToken
    const controller = new AbortController()
    controller.abort()
    const aborted = await kernel.searchRaw('code', {}, controller.signal)
    expect(aborted).toBeNull()

    await kernel.dispose()
    expect(fakeArena.clearCalls).toBe(1)
  })

  it('bridges AppSearchCatalogService reloads into UnifiedRustSearchKernel while preserving Contract #6 nativeKeywords isolation', async () => {
    const fakeArena = new FakeUnifiedSearchArena()
    const kernel = new UnifiedRustSearchKernel({
      useKernelProcess: false,
      createArena: () => fakeArena
    })
    await kernel.initialize()

    const unsubscribe = registerAppSearchCatalogUnifiedSink({
      onAppCatalogReplaced: (providerId, entriesByCatalogId) => {
        const records = Array.from(entriesByCatalogId.entries(), ([catalogId, entry]) => ({
          catalogId,
          providerId,
          title: entry.title,
          nativeKeywords: entry.nativeKeywords,
          path: entry.row.path
        }))
        void kernel.syncAppCatalogEntries(records)
      },
      onAppCatalogDisposed: () => {
        void kernel.clearProvider(UNIFIED_PROVIDER_BITS.APP)
      }
    })

    const row = {
      id: 42,
      path: '/Applications/SoundDir/Zebra.app',
      name: 'Zebra',
      displayName: 'Zebra',
      extension: '.app',
      size: 0,
      mtime: new Date(1000),
      ctime: new Date(1000),
      lastIndexedAt: new Date(1000),
      isDir: false,
      type: 'app',
      content: null,
      embeddingStatus: 'none',
      extensions: {
        bundleId: 'com.example.zebra',
        appIdentity: '/Applications/SoundDir/Zebra.app'
      }
    } as unknown as AppCatalogRow

    const catalog = new AppSearchCatalogService({
      providerId: 'app-provider',
      loadRows: async () => [row],
      toScannedInfo: (r) =>
        ({
          name: r.name,
          displayName: r.displayName ?? undefined,
          fileName: r.name,
          path: r.path,
          icon: '',
          bundleId: r.extensions.bundleId ?? '',
          uniqueId: r.path,
          stableId: r.path,
          launchKind: 'path',
          launchTarget: r.path,
          description: 'secret-description-only'
        }) as unknown as ScannedAppInfo,
      generateKeywords: async () => new Set(['zebra', 'zbr']),
      subscribeCommits: () => () => {},
      createNativeCatalog: () => null
    })

    try {
      await catalog.reload('test-init')
      await kernel.flushSync()

      const syncedApp = fakeArena.itemsByBit
        .get(UNIFIED_PROVIDER_BITS.APP)
        ?.get('/Applications/SoundDir/Zebra.app')
      expect(syncedApp).toBeDefined()
      expect(syncedApp?.title).toBe('Zebra')
      expect(syncedApp?.keywords).toEqual(
        expect.arrayContaining(['zebra', 'zbr', 'com example zebra'])
      )
      // Contract #6: filesystem path segments & descriptions MUST NOT enter Rust typo keywords!
      expect(syncedApp?.keywords).not.toContain('sounddir')
      expect(syncedApp?.keywords).not.toContain('applications')
      expect(syncedApp?.keywords).not.toContain('secret-description-only')

      catalog.dispose()
      await kernel.flushSync()
      expect(fakeArena.itemsByBit.has(UNIFIED_PROVIDER_BITS.APP)).toBe(false)
    } finally {
      unsubscribe()
      await kernel.dispose()
    }
  })

  it('wires TUFFIDX4 mmap snapshot load/save with automatic TUFFIDX3 fallback and fail-closed corruption handling', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tuff-idx4-lifecycle-'))
    try {
      const v4Path = join(dir, 'index-v4.bin')
      const v3Path = join(dir, 'index-v3.bin')
      const v2Path = join(dir, 'index-v2.bin')

      const v4Header = Buffer.alloc(64)
      v4Header.write('TUFFIDX4', 0, 'ascii')
      v4Header.writeUInt32LE(2, 8)
      await writeFile(v4Path, v4Header)

      const v3Header = Buffer.alloc(32)
      v3Header.write('TUFFIDX3', 0, 'ascii')
      await writeFile(v3Path, v3Header)

      const v2Header = Buffer.alloc(32)
      v2Header.write('TUFFIDX2', 0, 'ascii')
      await writeFile(v2Path, v2Header)

      expect(await inspectSnapshotMagicHeader(v4Path)).toBe('tuffidx4-mmap')
      expect(await inspectSnapshotMagicHeader(v3Path)).toBe('tuffidx3')
      expect(await inspectSnapshotMagicHeader(v2Path)).toBe('tuffidx2')
      expect(await inspectSnapshotMagicHeader(join(dir, 'absent.bin'))).toBe('missing')

      const baseStats: NativeMmapArenaStats = {
        fileCount: 262_000,
        dirCount: 18_000,
        activeCount: 280_000,
        tombstoneCount: 0,
        arenaBytes: 42_000_000,
        lastScanMs: 120,
        backend: 'snapshot-mmap',
        mmapBacked: true,
        mmapBytes: 42_000_000,
        overlayCount: 0,
        snapshotFormat: 'tuffidx4-mmap'
      }

      // 1. Wave-2 arena with `loadSnapshotMmapAsync` & `saveSnapshotV4Async`
      const wave2Arena = {
        loadSnapshotMmapAsync: vi.fn(async (p: string) => {
          if (p === v3Path) {
            throw new Error('unsupported mmap format: TUFFIDX3')
          }
          if (p === v2Path) {
            throw new Error('CORRUPT_SNAPSHOT: obsolete TUFFIDX2')
          }
          return baseStats
        }),
        loadSnapshotAsync: vi.fn(async (p: string) => {
          if (p === v2Path) throw new Error('CORRUPT_SNAPSHOT: obsolete TUFFIDX2')
          return {
            ...baseStats,
            backend: 'snapshot',
            mmapBacked: false,
            snapshotFormat: 'tuffidx3'
          }
        }),
        loadSnapshot: vi.fn(() => baseStats),
        saveSnapshotV4Async: vi.fn(async () => 42_000_000),
        saveSnapshotAsync: vi.fn(async () => 39_000_000),
        saveSnapshot: vi.fn(() => 39_000_000),
        getStats: () => baseStats
      } as unknown as NativeFileArenaMmapHandle

      expect(detectNativeMmapSnapshotSupport(wave2Arena).mmapSupported).toBe(true)

      const loadedV4 = await loadNativeArenaSnapshotWithFallback(wave2Arena, v4Path)
      expect(loadedV4.loadMode).toBe('mmap-async')
      expect(loadedV4.mmapBacked).toBe(true)
      expect(loadedV4.snapshotFormat).toBe('tuffidx4-mmap')
      expect(loadedV4.fallbackUsed).toBe(false)

      // Automatic fallback from TUFFIDX4 mmap loader to TUFFIDX3 legacy loader
      const loadedV3 = await loadNativeArenaSnapshotWithFallback(wave2Arena, v3Path)
      expect(loadedV3.loadMode).toBe('legacy-async')
      expect(loadedV3.mmapBacked).toBe(false)
      expect(loadedV3.snapshotFormat).toBe('tuffidx3')
      expect(loadedV3.fallbackUsed).toBe(true)

      // Corrupt / obsolete TUFFIDX2 fails closed without swallowing error
      await expect(loadNativeArenaSnapshotWithFallback(wave2Arena, v2Path)).rejects.toThrow(
        'CORRUPT_SNAPSHOT'
      )

      const savedV4 = await saveNativeArenaSnapshotV4WithFallback(wave2Arena, v4Path)
      expect(savedV4.saveMode).toBe('v4-async')
      expect(savedV4.format).toBe('tuffidx4-mmap')
      expect(savedV4.bytesWritten).toBe(42_000_000)

      // 2. Pre-Wave-2 legacy arena (no mmap/v4 methods) transparently falls back to TUFFIDX3
      const legacyArena = {
        loadSnapshotAsync: vi.fn(async () => ({
          ...baseStats,
          backend: 'snapshot',
          mmapBacked: false,
          snapshotFormat: undefined
        })),
        loadSnapshot: vi.fn(() => baseStats),
        saveSnapshotAsync: vi.fn(async () => 38_000_000),
        saveSnapshot: vi.fn(() => 38_000_000),
        getStats: () => baseStats
      } as unknown as NativeFileArenaMmapHandle

      expect(detectNativeMmapSnapshotSupport(legacyArena).mmapSupported).toBe(false)
      const legacyLoaded = await loadNativeArenaSnapshotWithFallback(legacyArena, v3Path)
      expect(legacyLoaded.loadMode).toBe('legacy-async')
      expect(legacyLoaded.mmapBacked).toBe(false)
      expect(legacyLoaded.snapshotFormat).toBe('tuffidx3')

      const legacySaved = await saveNativeArenaSnapshotV4WithFallback(legacyArena, v3Path)
      expect(legacySaved.saveMode).toBe('legacy-async')
      expect(legacySaved.format).toBe('tuffidx3-legacy')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('achieves full TUFF_SEARCH_KERNEL_UTILITY_PROCESS=1 parity for UnifiedSearchArena and TUFFIDX4 snapshots', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tuff-kernel-unified-'))
    const snapPath = join(dir, 'kernel-index.bin')
    const header = Buffer.alloc(64)
    header.write('TUFFIDX4', 0, 'ascii')
    header.writeUInt32LE(2, 8)
    await writeFile(snapPath, header)

    const fakeArena = new FakeUnifiedSearchArena()
    const fileStats: NativeMmapArenaStats = {
      fileCount: 50_000,
      dirCount: 4_000,
      activeCount: 54_000,
      tombstoneCount: 0,
      arenaBytes: 8_000_000,
      lastScanMs: 45,
      backend: 'snapshot-mmap',
      mmapBacked: true,
      snapshotFormat: 'tuffidx4-mmap'
    }
    const fakeFileArena = {
      loadSnapshotMmapAsync: vi.fn(async () => fileStats),
      loadSnapshotAsync: vi.fn(async () => fileStats),
      loadSnapshot: vi.fn(() => fileStats),
      saveSnapshotV4Async: vi.fn(async () => 8_000_000),
      saveSnapshotAsync: vi.fn(async () => 8_000_000),
      saveSnapshot: vi.fn(() => 8_000_000),
      getStats: () => fileStats
    } as unknown as NativeFileArenaMmapHandle

    const { kernelClient } = createWiredKernelHarness({
      unifiedArena: fakeArena,
      fileArena: fakeFileArena
    })
    const kernel = new UnifiedRustSearchKernel({
      kernelClient,
      useKernelProcess: true
    })

    try {
      await expect(kernel.initialize()).resolves.toBe(true)
      expect(kernel.getStatus().backend).toBe('kernel-utility-process')

      await kernel.syncAppCatalogEntries([
        {
          catalogId: 'app:finder',
          title: 'Finder',
          nativeKeywords: new Set(['finder', 'files']),
          materialize: (hit) => buildStubItem(hit.id, 'app-provider', hit.title, 'app')
        }
      ])
      await kernel.syncDivisionBoxCommands(
        buildDefaultDivisionBoxCommandRecords().map((cmd) => ({
          ...cmd,
          materialize: (hit) => buildStubItem(hit.id, 'division-box', hit.title, 'command')
        }))
      )

      const res = await kernel.searchUnifiedItems(
        { text: 'finder', inputs: [] },
        { eligibleProviderIds: ['app-provider', 'division-box'] }
      )
      expect(res?.items[0]?.id).toBe('app:finder')

      const loaded = await kernel.loadFileArenaSnapshot(snapPath)
      expect(loaded?.loadMode).toBe('mmap-async')
      expect(loaded?.mmapBacked).toBe(true)

      const saved = await kernel.saveFileArenaSnapshotV4(snapPath)
      expect(saved?.saveMode).toBe('v4-async')
      expect(saved?.format).toBe('tuffidx4-mmap')

      const fileStatus = await kernel.getFileArenaSnapshotStatus()
      expect(fileStatus.available).toBe(true)
      expect(fileStatus.mmapSupported).toBe(true)
    } finally {
      await kernel.dispose()
      await kernelClient.shutdown()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps single-pass unified coordinator dispatch + materialization strictly under 2ms across 1,000 items', async () => {
    const fakeArena = new FakeUnifiedSearchArena()
    const kernel = new UnifiedRustSearchKernel({
      useKernelProcess: false,
      createArena: () => fakeArena
    })
    await kernel.initialize()

    const apps = Array.from({ length: 400 }, (_, i) => ({
      catalogId: `app:${i}`,
      title: i === 17 ? 'Visual Studio Code' : `Application ${i}`,
      nativeKeywords: new Set(i === 17 ? ['vscode', 'code'] : [`app${i}`, `tool${i}`]),
      materialize: (hit: UnifiedSearchHit) =>
        buildStubItem(hit.id, 'app-provider', hit.title, 'app')
    }))
    const features = Array.from({ length: 400 }, (_, i) => ({
      id: `feat:${i}`,
      pluginName: `plugin-${i % 10}`,
      title: i === 23 ? 'Code Formatter' : `Plugin Feature ${i}`,
      keywords: i === 23 ? ['code', 'format'] : [`feat${i}`],
      materialize: (hit: UnifiedSearchHit) =>
        buildStubItem(hit.id, 'plugin-features', hit.title, 'feature')
    }))
    const commands = Array.from({ length: 200 }, (_, i) => ({
      id: `cmd:${i}`,
      title: i === 5 ? 'Detach Code View to DivisionBox' : `Command ${i}`,
      keywords: i === 5 ? ['code', 'divisionbox', 'detach'] : [`cmd${i}`],
      materialize: (hit: UnifiedSearchHit) =>
        buildStubItem(hit.id, 'division-box', hit.title, 'command')
    }))

    await Promise.all([
      kernel.syncAppCatalogEntries(apps),
      kernel.syncPluginFeatures(features),
      kernel.syncDivisionBoxCommands(commands)
    ])

    const query: TuffQuery = { text: 'code', inputs: [] }
    const eligibleProviderIds = ['app-provider', 'plugin-features', 'division-box']

    // Warm JIT
    for (let i = 0; i < 5; i += 1) {
      await kernel.searchUnifiedItems(query, { eligibleProviderIds })
    }

    const samplesMs: number[] = []
    for (let i = 0; i < 40; i += 1) {
      const t0 = performance.now()
      const res = await kernel.searchUnifiedItems(query, { eligibleProviderIds })
      samplesMs.push(performance.now() - t0)
      expect(res?.items.length).toBe(3)
    }

    samplesMs.sort((a, b) => a - b)
    const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)]!
    const p95 = samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))]!
    console.log(
      `UNIFIED_KERNEL_BENCHMARK_MS=${JSON.stringify({ p50: Number(p50.toFixed(3)), p95: Number(p95.toFixed(3)), max: Number(samplesMs.at(-1)!.toFixed(3)) })}`
    )
    expect(p50).toBeLessThan(2)
    await kernel.dispose()
  })

  it('never emits JS null optional fields across N-API replace/upsert calls (napi-rs v3 Option<String> contract)', async () => {
    const observedReplacePayloads: UnifiedSearchItemInput[][] = []
    const observedUpsertPayloads: UnifiedSearchItemInput[][] = []
    const baseArena = new FakeUnifiedSearchArena()
    const strictNapiArena: UnifiedSearchArenaHandle = {
      replaceProviderItemsAsync: async (providerBit, items) => {
        for (const item of items) {
          for (const [key, value] of Object.entries(item)) {
            if (value === null) {
              throw new Error(
                `Failed to convert JavaScript value 'Null' into rust type 'String' on JsUnifiedItemInput.${key}`
              )
            }
          }
        }
        observedReplacePayloads.push(items)
        return await baseArena.replaceProviderItemsAsync(providerBit, items)
      },
      upsertProviderItemsAsync: async (providerBit, items) => {
        for (const item of items) {
          for (const [key, value] of Object.entries(item)) {
            if (value === null) {
              throw new Error(
                `Failed to convert JavaScript value 'Null' into rust type 'String' on JsUnifiedItemInput.${key}`
              )
            }
          }
        }
        observedUpsertPayloads.push(items)
        return await baseArena.upsertProviderItemsAsync(providerBit, items)
      },
      removeProviderItemsAsync: (providerBit, ids) =>
        baseArena.removeProviderItemsAsync(providerBit, ids),
      clearProviderAsync: (providerBit) => baseArena.clearProviderAsync(providerBit),
      clear: () => baseArena.clear(),
      search: (query, options, cancelToken) => baseArena.search(query, options, cancelToken),
      getStats: () => baseArena.getStats()
    }

    const kernel = new UnifiedRustSearchKernel({
      createArena: () => strictNapiArena
    })
    await kernel.initialize()

    // 1. Initial replace with explicit null & omitted subtitle/path (apps, commands, files)
    await kernel.syncAppCatalogEntries([
      {
        catalogId: 'app:no-bundle',
        title: 'Standalone App',
        subtitle: null,
        path: null,
        nativeKeywords: ['standalone']
      },
      {
        catalogId: 'app:omitted',
        title: 'Omitted Fields App',
        nativeKeywords: ['omitted']
      },
      {
        catalogId: 'app:populated',
        title: 'Populated App',
        subtitle: 'com.example.populated',
        path: '/Applications/Populated.app',
        nativeKeywords: ['populated']
      }
    ])

    await kernel.syncDivisionBoxCommands([
      {
        id: 'division-box:no-sub',
        title: 'No Subtitle Command',
        subtitle: null,
        keywords: ['nosub']
      },
      {
        id: 'division-box:omitted-sub',
        title: 'Omitted Subtitle Command',
        keywords: ['omitted']
      }
    ])

    // 2. Incremental upsert (delta < 50% churn) with explicit null & omitted subtitle/path
    await kernel.syncAppCatalogEntries([
      {
        catalogId: 'app:no-bundle',
        title: 'Standalone App Updated',
        subtitle: null,
        path: null,
        nativeKeywords: ['standalone']
      },
      {
        catalogId: 'app:omitted',
        title: 'Omitted Fields App',
        nativeKeywords: ['omitted']
      },
      {
        catalogId: 'app:populated',
        title: 'Populated App',
        subtitle: 'com.example.populated',
        path: '/Applications/Populated.app',
        nativeKeywords: ['populated']
      }
    ])

    // 3. File delta upsert + signal patch
    await kernel.syncFileEntries([
      {
        id: 'file:null-meta',
        title: 'readme.md',
        subtitle: null,
        path: null,
        keywords: ['readme']
      }
    ])
    await kernel.updateItemSignals(UNIFIED_PROVIDER_BITS.APP, [
      { id: 'app:no-bundle', pinned: true, usageScore: 2 }
    ])

    expect(observedReplacePayloads.length).toBeGreaterThanOrEqual(2)
    expect(observedUpsertPayloads.length).toBeGreaterThanOrEqual(3)

    const allEmitted = [...observedReplacePayloads.flat(), ...observedUpsertPayloads.flat()]
    for (const item of allEmitted) {
      expect(Object.values(item)).not.toContain(null)
    }

    const noBundle = observedReplacePayloads[0]!.find((item) => item.id === 'app:no-bundle')
    expect(noBundle).toBeDefined()
    expect('subtitle' in noBundle!).toBe(false)
    expect('path' in noBundle!).toBe(false)

    const populated = observedReplacePayloads[0]!.find((item) => item.id === 'app:populated')
    expect(populated?.subtitle).toBe('com.example.populated')
    expect(populated?.path).toBe('/Applications/Populated.app')

    const updatedNoBundle = observedUpsertPayloads[0]!.find((item) => item.id === 'app:no-bundle')
    expect(updatedNoBundle).toBeDefined()
    expect('subtitle' in updatedNoBundle!).toBe(false)
    expect('path' in updatedNoBundle!).toBe(false)

    await kernel.dispose()
  })
})
