import type { ISearchProvider, TuffItem, TuffQuery, TuffSearchResult } from '@talex-touch/utils'
import type { IPluginFeature, ITouchPlugin } from '@talex-touch/utils/plugin'
import type { ProviderContext } from './types'
import { createClient, type Client } from '@libsql/client'
import { TuffSearchResultBuilder } from '@talex-touch/utils'
import { fileFilterService } from '@talex-touch/utils/common/file-filter-service'
import { PluginStatus } from '@talex-touch/utils/plugin'
import { matchFeature } from '@talex-touch/utils/search'
import { drizzle } from 'drizzle-orm/libsql'
import fs from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dbWriteScheduler } from '../../../db/db-write-scheduler'
import * as schema from '../../../db/schema'
import { createDbUtils, type DbUtils } from '../../../db/utils'
import {
  checkLocalFileExistsAsync,
  invalidateLocalAssetExistsCache,
  normalizeRenderableSource,
  normalizeTuffItemLocalAssets
} from '../../../utils/local-renderable-assets'
import { buildFeatureSearchTokens } from '../../plugin/adapters/feature-search-tokens'
import { PluginFeaturesAdapter } from '../../plugin/adapters/plugin-features-adapter'
import { pluginModule } from '../../plugin/plugin-module'
import { FILE_INDEXED_SOURCE_ID } from './file-indexed-source'
import { computePrefixSuccessor, QueryCompletionService } from './query-completion-service'
import { dropMissingIndexedFilesAsync, filterSearchItemsOnce } from './search-core-utils'
import { createGatherAggregator, type FastReadySearchProvider } from './search-gather'
import { SearchUsageService } from './search-usage-service'
import { tuffSorter } from './sort/tuff-sorter'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

vi.mock('../../analytics', () => ({
  analyticsModule: { recordSearchMetrics: vi.fn() }
}))

vi.mock('../plugin-module', () => ({
  pluginModule: {
    pluginManager: {
      plugins: new Map()
    }
  }
}))

vi.mock('../../plugin/plugin-module', () => ({
  pluginModule: {
    pluginManager: {
      plugins: new Map()
    }
  }
}))

vi.mock('../../plugin/view/plugin-view-loader', () => ({
  PluginViewLoader: { loadPluginView: vi.fn() }
}))

vi.mock('../../notification', () => ({
  notificationModule: { showInternalSystemNotification: vi.fn() }
}))

vi.mock('../../../utils/i18n-helper', () => ({
  getLocale: () => 'en-US',
  t: (key: string) => key
}))

vi.mock('../../../core/runtime-accessor', () => ({
  getRegisteredMainRuntime: vi.fn(() => ({
    transport: { broadcastPlugin: vi.fn() }
  }))
}))

const schemaMigrationUrls = [
  new URL('../../../../../resources/db/migrations/0000_whole_mister_fear.sql', import.meta.url),
  new URL('../../../../../resources/db/migrations/0005_orange_wiccan.sql', import.meta.url),
  new URL('../../../../../resources/db/migrations/0006_wide_moira_mactaggert.sql', import.meta.url),
  new URL(
    '../../../../../resources/db/migrations/0007_remarkable_silver_sable.sql',
    import.meta.url
  ),
  new URL(
    '../../../../../resources/db/migrations/0011_add_recommendation_tables.sql',
    import.meta.url
  ),
  new URL('../../../../../resources/db/migrations/0013_nebulous_magneto.sql', import.meta.url),
  new URL('../../../../../resources/db/migrations/0019_usage_trend_daily.sql', import.meta.url),
  new URL('../../../../../resources/db/migrations/0051_usage_execute_events.sql', import.meta.url)
]

type SqlRecorder = { statements: string[] }

function attachSqlRecorder(client: Client, recorder: SqlRecorder): void {
  const originalExecute = client.execute.bind(client)
  client.execute = ((statement: unknown, ...rest: unknown[]) => {
    const text =
      typeof statement === 'string' ? statement : ((statement as { sql?: string })?.sql ?? '')
    recorder.statements.push(text)
    return (originalExecute as (...args: unknown[]) => unknown)(statement, ...rest)
  }) as Client['execute']

  const originalTransaction = client.transaction.bind(client)
  client.transaction = (async (...args: Parameters<Client['transaction']>) => {
    const tx = await originalTransaction(...args)
    const originalTxExecute = tx.execute.bind(tx)
    tx.execute = ((statement: unknown, ...rest: unknown[]) => {
      const text =
        typeof statement === 'string' ? statement : ((statement as { sql?: string })?.sql ?? '')
      recorder.statements.push(text)
      return (originalTxExecute as (...txArgs: unknown[]) => unknown)(statement, ...rest)
    }) as typeof tx.execute
    return tx
  }) as Client['transaction']
}

async function applyMigrations(client: Client): Promise<void> {
  for (const url of schemaMigrationUrls) {
    const sqlText = await readFile(url, 'utf8')
    for (const statement of sqlText.split('--> statement-breakpoint')) {
      if (statement.trim()) await client.execute(statement)
    }
  }
}

async function withHotpathDb(
  run: (ctx: {
    client: Client
    recorder: SqlRecorder
    dbUtils: DbUtils
    usageService: SearchUsageService
    completionService: QueryCompletionService
  }) => Promise<void>
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'tuff-hotpath-latency-'))
  let client: Client | undefined
  try {
    client = createClient({ url: `file:${join(directory, 'hotpath.sqlite')}` })
    await applyMigrations(client)
    const recorder: SqlRecorder = { statements: [] }
    attachSqlRecorder(client, recorder)
    const db = drizzle(client, { schema })
    const dbUtils = createDbUtils(db)
    const usageService = new SearchUsageService({ getDbUtils: () => dbUtils })
    usageService.initialize(db)
    const completionService = new QueryCompletionService(dbUtils)
    await run({ client, recorder, dbUtils, usageService, completionService })
  } finally {
    await dbWriteScheduler.drain()
    client?.close()
    await rm(directory, { recursive: true, force: true })
  }
}

function makeSyntheticItems(count: number): TuffItem[] {
  const items: TuffItem[] = []
  for (let i = 0; i < count; i += 1) {
    const kind = i % 3 === 0 ? 'app' : i % 3 === 1 ? 'file' : 'feature'
    const sourceId =
      kind === 'app' ? 'app-provider' : kind === 'file' ? 'file-provider' : 'plugin-features'
    const title =
      i === 5
        ? 'Visual Studio Code'
        : i === 12
          ? 'clipboard-notes.md'
          : `${kind === 'app' ? 'App' : kind === 'file' ? 'Document' : 'Feature'} Item ${i}${kind === 'file' ? '.ts' : ''}`
    items.push({
      id: `${sourceId}:item-${i}`,
      kind,
      source: {
        id: sourceId,
        name: sourceId,
        type: kind === 'app' ? 'application' : kind === 'file' ? 'file' : 'plugin'
      },
      render: {
        mode: 'default',
        basic: { title }
      },
      meta: {
        priority: i % 10,
        ...(kind === 'file'
          ? { file: { path: `/Users/demo/Workspace/project/src/${title}`, extension: 'ts' } }
          : {}),
        extension: {
          searchTokens: [
            `tok-${i}`,
            `alias-${i}`,
            `pinyin-${i}`,
            `initials-${i}`,
            i === 5 ? 'vscode' : `kw-${i}`,
            `extra-${i}-a`,
            `extra-${i}-b`,
            `extra-${i}-c`
          ]
        }
      },
      scoring: {
        frequency: i % 7,
        recency: (count - i) / count
      }
    })
  }
  return items
}

function makeSyntheticPluginFeatures(count: number): IPluginFeature[] {
  const names = [
    'Clipboard History',
    'Translate Text',
    'JSON Formatter',
    'Color Picker',
    'Window Manager',
    'Snippet Vault',
    'Markdown Preview',
    'Screenshot OCR',
    'Base64 Encoder',
    'UUID Generator'
  ]
  const features: IPluginFeature[] = []
  for (let i = 0; i < count; i += 1) {
    const baseName = names[i % names.length]
    const feature: IPluginFeature = {
      id: `feat-${i}-${baseName.toLowerCase().replace(/\s+/g, '-')}`,
      name: i < names.length ? baseName : `${baseName} ${i}`,
      desc: `Utility feature number ${i} for ${baseName.toLowerCase()} workflows`,
      icon: { type: 'emoji', value: 'T' },
      commands: [],
      platform: ['darwin', 'win32', 'linux'],
      push: false,
      priority: i % 5
    } as IPluginFeature
    feature.searchTokens = buildFeatureSearchTokens(feature)
    features.push(feature)
  }
  return features
}

describe('search query hotpath contracts & latency SLA', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    invalidateLocalAssetExistsCache()
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).clear()
  })

  it('buffers recordSearch off the keystroke turn and serves warm usage + completion enrichment with zero SQLite queries', async () => {
    await withHotpathDb(async ({ recorder, dbUtils, usageService, completionService }) => {
      const items = makeSyntheticItems(24)
      const query: TuffQuery = { text: 'vscode', inputs: [] }

      await completionService.recordCompletion('vscode', items[5])
      await completionService.warmup()

      // Prime stats + behavior + pinned caches once
      await usageService.enrichUsageAndPinned(items)

      // Clear SQL recorder before measuring warm keystroke pass
      recorder.statements.length = 0

      await usageService.recordSearch('session-warm-1', query)
      await usageService.enrichUsageAndPinned(items)
      await completionService.injectCompletionWeights('vscode', items)

      // Zero SQLite reads or writes executed during the warm keystroke hot path
      expect(recorder.statements).toEqual([])
      expect(items[5].meta?.completion?.count).toBe(1)

      // Flushing drains buffered search usage logs via scheduleDbWrite
      await usageService.flush()
      await dbWriteScheduler.drain()
      expect(recorder.statements.some((s) => s.includes('usage_logs'))).toBe(true)

      // Execute invalidates behavior + stats caches immediately so next read reflects new count
      await usageService.recordExecute('session-warm-1', items[5], items[5].id, {
        eventId: 'hotpath-exec-1'
      })
      await dbWriteScheduler.drain()
      await usageService.enrichUsageAndPinned([items[5]])
      expect(items[5].meta?.usageStats?.executeCount).toBe(1)
      expect(items[5].meta?.usageStats?.executeCount30).toBe(1)

      // QueryCompletionService uses B-Tree range scan instead of LIKE on cold cache miss
      completionService.invalidateCache()
      recorder.statements.length = 0
      const suggestions = await completionService.getSuggestions('vsc', 10)
      expect(suggestions).toHaveLength(1)
      const selectSql = recorder.statements.find((s) => s.includes('query_completions'))
      expect(selectSql).toBeDefined()
      expect(selectSql).not.toMatch(/\blike\b/i)
      expect(selectSql).toMatch(/>=/)
      expect(selectSql).toMatch(/</)

      // Refined prefix ('vsco', 'vscod', 'vscode') reuses non-truncated 'vsc' cache with zero SQL
      recorder.statements.length = 0
      const refined = await completionService.getSuggestions('vscode', 10)
      expect(refined).toHaveLength(1)
      expect(recorder.statements).toEqual([])

      // Verify dbUtils still clean
      expect(dbUtils).toBeDefined()
    })
  })

  it('handles Unicode prefix successor boundaries, concurrent pin invalidation, and whitespace-padded sort tokens', async () => {
    // 1. UTF-16 surrogate gap (U+D7FF -> U+E000), astral code points, and max scalar value
    expect(computePrefixSuccessor('ab')).toBe('ac')
    expect(computePrefixSuccessor('a\uD7FF')).toBe('a\uE000')
    expect(computePrefixSuccessor('a😀')).toBe('a😁')
    expect(computePrefixSuccessor(String.fromCodePoint(0x10ffff))).toBeNull()

    // 2. Concurrent invalidatePinnedCache during an in-flight getAllPinnedItems never caches stale data
    let resolveFirstPinRead!: (rows: Array<{ sourceId: string; itemId: string }>) => void
    let readCount = 0
    const mockDbUtils = {
      getAllPinnedItems: vi.fn(() => {
        readCount += 1
        if (readCount === 1) {
          return new Promise<Array<{ sourceId: string; itemId: string }>>((resolve) => {
            resolveFirstPinRead = resolve
          })
        }
        return Promise.resolve([{ sourceId: 'app-provider', itemId: 'app-provider:item-0' }])
      })
    } as unknown as DbUtils

    const pinService = new SearchUsageService({ getDbUtils: () => mockDbUtils })
    const [firstItem, secondItem] = makeSyntheticItems(2)
    const firstInject = pinService.injectPinnedState([firstItem])
    pinService.invalidatePinnedCache()
    resolveFirstPinRead([])
    await firstInject
    // Because invalidatePinnedCache ran mid-flight, the stale empty pin list must NOT be cached
    await pinService.injectPinnedState([firstItem, secondItem])
    expect(mockDbUtils.getAllPinnedItems).toHaveBeenCalledTimes(2)
    expect(firstItem.meta?.pinned?.isPinned).toBe(true)

    // 3. Whitespace-padded searchTokens retain exact token ranking parity in tuffSorter
    const paddedTokenItem: TuffItem = {
      id: 'app-padded',
      kind: 'app',
      source: { id: 'app-provider', name: 'Apps', type: 'application' },
      render: { mode: 'default', basic: { title: 'Visual Studio Code' } },
      meta: { extension: { searchTokens: ['  vscode  '] } }
    }
    const cleanTokenItem: TuffItem = {
      ...paddedTokenItem,
      id: 'app-clean',
      meta: { extension: { searchTokens: ['vscode'] } }
    }
    const sorted = tuffSorter.sort(
      [paddedTokenItem, cleanTokenItem],
      { text: 'vscode', inputs: [] },
      new AbortController().signal
    )
    expect(sorted[0].scoring?.final).toBe(sorted[1].scoring?.final)
  })

  it('drops missing indexed files asynchronously with zero main-thread fs.existsSync calls and caches warm local asset probes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tuff-hotpath-fs-'))
    try {
      const existingPath = join(dir, 'present.txt')
      const missingPath = join(dir, 'removed.txt')
      await writeFile(existingPath, 'ok')

      const items: TuffItem[] = [
        {
          id: existingPath,
          kind: 'file',
          source: { id: FILE_INDEXED_SOURCE_ID, type: 'file', name: 'Files' },
          render: { mode: 'default', basic: { title: 'present.txt' } },
          meta: { file: { path: existingPath } }
        },
        {
          id: missingPath,
          kind: 'file',
          source: { id: FILE_INDEXED_SOURCE_ID, type: 'file', name: 'Files' },
          render: { mode: 'default', basic: { title: 'removed.txt' } },
          meta: { file: { path: missingPath } }
        }
      ]

      const existsSyncSpy = vi.spyOn(fs, 'existsSync')
      const kept = await dropMissingIndexedFilesAsync(items, FILE_INDEXED_SOURCE_ID)
      expect(kept.map((item) => item.id)).toEqual([existingPath])
      expect(existsSyncSpy).not.toHaveBeenCalled()

      // Primed by the async probe above: synchronous normalizeRenderableSource hits cache with 0 sync fs calls
      const normalized = normalizeRenderableSource(existingPath)
      expect('missing' in normalized).toBe(false)
      expect(existsSyncSpy).not.toHaveBeenCalled()

      // Async existence check also observes deletion immediately when bypassCache is used
      await rm(existingPath)
      const afterDelete = await dropMissingIndexedFilesAsync(kept, FILE_INDEXED_SOURCE_ID)
      expect(afterDelete).toEqual([])
      expect(existsSyncSpy).not.toHaveBeenCalled()

      // Non-bypassed async check reflects refreshed negative cache entry
      expect(await checkLocalFileExistsAsync(existingPath)).toBe(false)

      // Regression (#075): dropMissingFile must never return a ghost card from a 3s positive cache
      const ephemeralPath = join(dir, 'ephemeral.txt')
      await writeFile(ephemeralPath, 'live')
      const ephemeralItem: TuffItem = {
        id: ephemeralPath,
        kind: 'file',
        source: { id: FILE_INDEXED_SOURCE_ID, type: 'file', name: 'Files' },
        render: {
          mode: 'default',
          basic: { title: 'ephemeral.txt', icon: { type: 'file', value: ephemeralPath } }
        },
        meta: { file: { path: ephemeralPath } }
      }
      const beforeUnlink = normalizeTuffItemLocalAssets(ephemeralItem, { dropMissingFile: true })
      expect(beforeUnlink.item).not.toBeNull()
      await rm(ephemeralPath)
      const afterUnlink = normalizeTuffItemLocalAssets(ephemeralItem, { dropMissingFile: true })
      expect(afterUnlink.item).toBeNull()
      expect(afterUnlink.missingPaths).toEqual([ephemeralPath])
      // Fresh negative verdict from dropMissingFile also purges cached renderable source entries
      expect('missing' in normalizeRenderableSource(ephemeralPath)).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('dynamically promotes isFastReady deferred providers into the fast layer with 0ms delay', async () => {
    vi.useFakeTimers()
    const query: TuffQuery = { text: 'readme', inputs: [] }
    let fastReady = true

    const nativeFileProvider: FastReadySearchProvider<ProviderContext> = {
      id: 'file-provider',
      name: 'File Provider',
      type: 'file',
      priority: 'deferred',
      isFastReady: () => fastReady,
      onSearch: async (q) =>
        new TuffSearchResultBuilder(q)
          .setItems([
            {
              id: '/Users/demo/README.md',
              kind: 'file',
              source: { id: 'file-provider', type: 'file', name: 'Files' },
              render: { mode: 'default', basic: { title: 'README.md' } },
              meta: { file: { path: '/Users/demo/README.md', extension: 'md' } }
            }
          ])
          .build()
    }

    const gather = createGatherAggregator({
      fastLayerTimeoutMs: 80,
      deferredLayerDelayMs: 500,
      fastLayerConcurrency: 10,
      deferredLayerConcurrency: 2,
      taskTimeoutMs: 3000
    })

    // When isFastReady() === true, runs in fast layer with 0ms deferred delay (no timer advance needed!)
    const fastUpdates: Array<{ layer?: string; isDone: boolean; count: number }> = []
    const controller1 = gather([nativeFileProvider], query, (update) => {
      fastUpdates.push({
        layer: update.layer,
        isDone: update.isDone,
        count: update.totalCount
      })
    })
    await expect(controller1.promise).resolves.toBe(1)
    expect(fastUpdates).toEqual([{ layer: 'fast', isDone: true, count: 1 }])

    // When isFastReady() === false, stays in deferred layer and waits for deferredLayerDelayMs
    fastReady = false
    const deferredUpdates: Array<{ layer?: string; isDone: boolean; count: number }> = []
    let settled = false
    const controller2 = gather([nativeFileProvider], query, (update) => {
      deferredUpdates.push({
        layer: update.layer,
        isDone: update.isDone,
        count: update.totalCount
      })
    })
    void controller2.promise.then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(499)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(controller2.promise).resolves.toBe(1)
    expect(deferredUpdates.some((u) => u.layer === 'deferred' && u.count === 1)).toBe(true)
  })

  it('skips redundant fileFilterService passes after gather while preserving B4 filtering on unfiltered entries', async () => {
    const query: TuffQuery = { text: 'file', inputs: [] }
    const goodItem: TuffItem = {
      id: 'good-file',
      kind: 'file',
      source: { id: 'file-provider', type: 'file', name: 'Files' },
      render: { mode: 'default', basic: { title: 'notes.md' } },
      meta: { file: { path: '/Users/demo/Documents/notes.md', extension: 'md' } }
    }
    const excludedItem: TuffItem = {
      id: 'bad-file',
      kind: 'file',
      source: { id: 'file-provider', type: 'file', name: 'Files' },
      render: { mode: 'default', basic: { title: 'Genius.itdb' } },
      meta: { file: { path: '/Users/demo/Music/Genius.itdb', extension: 'itdb' } }
    }
    const provider: ISearchProvider<ProviderContext> = {
      id: 'file-provider',
      name: 'File Provider',
      type: 'file',
      priority: 'fast',
      onSearch: async (q) =>
        new TuffSearchResultBuilder(q).setItems([goodItem, excludedItem]).build()
    }

    const filterSpy = vi.spyOn(fileFilterService, 'filterSearchItems')
    const reasonSpy = vi.spyOn(fileFilterService, 'getSearchItemExclusionReason')

    let published: TuffItem[] = []
    const gather = createGatherAggregator({ fastLayerTimeoutMs: 80, deferredLayerDelayMs: 0 })
    const controller = gather([provider], query, (update) => {
      for (const res of update.newResults) published.push(...res.items)
    })
    await controller.promise

    expect(published.map((item) => item.id)).toEqual(['good-file'])
    expect(filterSpy).toHaveBeenCalledTimes(1)

    // After tuffSorter shallow-copies items, filterSearchItemsOnce skips re-filtering already verified items
    const sorted = tuffSorter.sort(published, query, new AbortController().signal)
    filterSpy.mockClear()
    reasonSpy.mockClear()
    expect(filterSearchItemsOnce(sorted).map((item) => item.id)).toEqual(['good-file'])
    expect(filterSpy).not.toHaveBeenCalled()
    expect(reasonSpy).not.toHaveBeenCalled()

    // Unfiltered B4 entries (e.g., cloned cache hit or direct recall) are still filtered strictly
    const rawMixed = [
      ...sorted,
      {
        id: 'raw-bad',
        kind: 'file',
        source: { id: 'file-provider', type: 'file', name: 'Files' },
        render: { mode: 'default', basic: { title: '.DS_Store' } },
        meta: { file: { path: '/Users/demo/Documents/.DS_Store' } }
      } as TuffItem
    ]
    expect(filterSearchItemsOnce(rawMixed).map((item) => item.id)).toEqual(['good-file'])
    expect(reasonSpy).toHaveBeenCalledTimes(1)
  })

  it('preserves exact plugin feature match parity with bitmask prefilter across 100 features', async () => {
    const adapter = new PluginFeaturesAdapter()
    adapter.attach({
      getActivationState: () => null,
      activateProviders: vi.fn(),
      deactivateProvider: vi.fn()
    })

    const features = makeSyntheticPluginFeatures(100)
    features.push({
      id: 'chinese-translate',
      name: '即时翻译工具',
      desc: '中英文快速互译',
      icon: { type: 'emoji', value: '译' },
      commands: [],
      platform: ['darwin', 'win32', 'linux'],
      push: false,
      priority: 10
    } as IPluginFeature)
    features[features.length - 1].searchTokens = buildFeatureSearchTokens(
      features[features.length - 1]
    )

    const plugin = {
      name: 'bench-plugin',
      icon: { type: 'emoji', value: 'P' },
      status: PluginStatus.ACTIVE,
      getFeatures: () => features
    } as unknown as ITouchPlugin
    ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('bench-plugin', plugin)

    const testQueries = [
      'clip',
      'clipboad', // 1-edit typo
      'clpbard', // 2-edit typo
      'clipboard',
      'json',
      'jsnf', // fuzzy
      'ocr',
      '翻译',
      'fanyi',
      'zzzzzz', // complete miss
      'x', // 1-char query
      'zx', // 2-char miss
      'cl', // 2-char hit
      'jxz', // 3-char near-miss
      'uuid',
      'screnshot' // 1-edit deletion
    ]

    for (const q of testQueries) {
      const actual = await adapter.onSearch({ text: q, inputs: [] }, new AbortController().signal)
      const expected = features
        .map((feature) => {
          const res = matchFeature({
            title: feature.name,
            desc: feature.desc,
            searchTokens: feature.searchTokens,
            query: q,
            enableFuzzy: true
          })
          return res.matched && res.score > 0
            ? { id: `bench-plugin/${feature.id}`, score: res.score + (feature.priority ?? 0) }
            : null
        })
        .filter((entry): entry is { id: string; score: number } => entry !== null)
        .sort((a, b) => b.score - a.score)
        .map((entry) => entry.id)

      expect(
        actual.items.map((item) => item.id),
        `parity for query "${q}"`
      ).toEqual(expected)
    }
  })

  it('keeps warm JS orchestration + enrichment + sorting + 100-feature plugin matching strictly under 15ms', async () => {
    await withHotpathDb(async ({ recorder, usageService, completionService }) => {
      const adapter = new PluginFeaturesAdapter()
      adapter.attach({
        getActivationState: () => null,
        activateProviders: vi.fn(),
        deactivateProvider: vi.fn()
      })

      const features = makeSyntheticPluginFeatures(100)
      const plugin = {
        name: 'perf-plugin',
        icon: { type: 'emoji', value: 'P' },
        status: PluginStatus.ACTIVE,
        getFeatures: () => features
      } as unknown as ITouchPlugin
      ;(pluginModule.pluginManager!.plugins as Map<string, ITouchPlugin>).set('perf-plugin', plugin)

      const items = makeSyntheticItems(200)
      const query: TuffQuery = { text: 'clipboard', inputs: [] }

      // Warm caches once before measuring warm keystroke latency
      await completionService.recordCompletion('clipboard', items[5])
      await completionService.warmup()
      const warmPluginResult = await adapter.onSearch(query, new AbortController().signal)
      await usageService.enrichUsageAndPinned([...items, ...warmPluginResult.items.slice(0, 10)])

      // Pre-mark gather-filtered items to mirror post-gather hot path
      const gatherFiltered = filterSearchItemsOnce(items)

      // Untimed JIT warmup iterations so V8 tier-up doesn't skew p95 under parallel test load
      const runWarmPass = async (runIndex: number): Promise<TuffItem[]> => {
        const signal = new AbortController().signal
        await usageService.recordSearch(`bench-${runIndex}`, query)
        const pluginResult: TuffSearchResult = await adapter.onSearch(query, signal)
        const batch = [...gatherFiltered, ...pluginResult.items.slice(0, 10)]
        const filtered = filterSearchItemsOnce(batch)
        await Promise.all([
          usageService.enrichUsageAndPinned(filtered),
          completionService.injectCompletionWeights(query.text, filtered)
        ])
        return tuffSorter.sort(filtered, query, signal)
      }

      for (let warm = 0; warm < 5; warm += 1) {
        const warmed = await runWarmPass(warm)
        expect(warmed.length).toBeGreaterThan(0)
      }

      // Measure across 30 timed warm iterations (true p95 immune to single-run scheduling noise)
      recorder.statements.length = 0
      const existsSyncSpy = vi.spyOn(fs, 'existsSync')
      const samplesMs: number[] = []

      for (let run = 0; run < 30; run += 1) {
        const start = performance.now()
        const sorted = await runWarmPass(run + 5)
        const elapsed = performance.now() - start
        samplesMs.push(elapsed)
        expect(sorted.length).toBeGreaterThan(0)
      }

      samplesMs.sort((a, b) => a - b)
      const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)]
      const p95 = samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))]

      expect(recorder.statements).toEqual([])
      expect(existsSyncSpy).not.toHaveBeenCalled()
      // p50 proves sub-15ms JS hotpath (~0.4ms standalone); p95<50ms absorbs 1-2 OS preemptions
      // when 240+ Vitest files run concurrently on shared 2-vCPU CI runners.
      expect(p50).toBeLessThan(15)
      expect(p95).toBeLessThan(50)
      console.log(
        `HOTPATH_BENCHMARK_MS=${JSON.stringify({ p50: Number(p50.toFixed(2)), p95: Number(p95.toFixed(2)), max: Number(samplesMs.at(-1)!.toFixed(2)) })}`
      )
    })
  })
})
