import type { AppPriorCatalogPackV1 } from '@talex-touch/utils/search'
import type { ScannedAppInfo } from '../app-types'
import type { AppCatalogEntry, AppCatalogRow } from './app-search-catalog-service'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createBuiltinAppPriorCatalogPack,
  normalizeSearchText,
  replaceActiveAppPriorCatalogRegistry,
  resetActiveAppPriorCatalogRegistry
} from '@talex-touch/utils/search'
import {
  APP_PRIOR_RANKING_ENV_KEY,
  AppPriorContextService,
  resetAppPriorContextServiceForTesting
} from './app-prior-context-service'
import {
  AppSearchCatalogService,
  buildAppCatalogEntry,
  buildFtsQueryTokens,
  recallAppCatalogEntries
} from './app-search-catalog-service'

interface FakeApp {
  id: number
  name: string
  displayName?: string
  path?: string
  bundleId?: string
  alternateNames?: string[]
  aliases?: string[]
}

function createRow(app: FakeApp): AppCatalogRow {
  const path = app.path ?? `/Applications/${app.name}.app`
  const extensions: Record<string, string | null> = {
    bundleId: app.bundleId ?? null,
    appIdentity: path,
    alternateNames: app.alternateNames ? JSON.stringify(app.alternateNames) : null,
    aliases: app.aliases ? app.aliases.join(',') : null
  }
  return {
    id: app.id,
    path,
    name: app.name,
    displayName: app.displayName ?? null,
    extension: '.app',
    size: 0,
    mtime: new Date(1000),
    ctime: new Date(1000),
    lastIndexedAt: new Date(1000),
    isDir: false,
    type: 'app',
    content: null,
    embeddingStatus: 'none',
    extensions
  } as unknown as AppCatalogRow
}

function toScannedInfo(row: AppCatalogRow): ScannedAppInfo {
  const alternateNames = row.extensions.alternateNames
    ? (JSON.parse(row.extensions.alternateNames) as string[])
    : []
  return {
    name: row.name,
    displayName: row.displayName ?? undefined,
    fileName: row.name,
    path: row.path,
    icon: '',
    bundleId: row.extensions.bundleId ?? '',
    uniqueId: row.path,
    stableId: row.path,
    launchKind: 'path',
    launchTarget: row.path,
    alternateNames
  } as unknown as ScannedAppInfo
}

/** The provider's generator, minus pinyin: names in full, compact, per word, and as initials. */
async function generateKeywords(info: ScannedAppInfo): Promise<Set<string>> {
  const names = [info.displayName, info.name, info.fileName, ...(info.alternateNames ?? [])]
    .filter((value): value is string => Boolean(value?.trim()))
    .map((value) => value.trim())
  const generated = new Set<string>()
  for (const name of names) {
    const lower = name.toLowerCase()
    generated.add(lower)
    generated.add(lower.replace(/\s/g, ''))
    for (const word of lower.split(/[\s-]/)) if (word) generated.add(word)
    if (name.includes(' ')) {
      generated.add(
        name
          .split(/\s+/)
          .map((word) => word.charAt(0).toLowerCase())
          .join('')
      )
    }
  }
  const aliases = ((info as unknown as { aliases?: string[] }).aliases ?? []).map((alias) =>
    alias.toLowerCase()
  )
  for (const alias of aliases) generated.add(alias)
  const final = new Set<string>()
  for (const keyword of generated) {
    const normalized = normalizeSearchText(keyword)
    if (normalized.length > 1) final.add(normalized)
  }
  return final
}

const deps = {
  toScannedInfo: (row: AppCatalogRow) => {
    const info = toScannedInfo(row)
    const aliases = row.extensions.aliases ? row.extensions.aliases.split(',') : []
    return Object.assign(info, { aliases })
  },
  generateKeywords
}

async function buildEntries(apps: FakeApp[]): Promise<AppCatalogEntry[]> {
  const entries: AppCatalogEntry[] = []
  for (const app of apps) entries.push(await buildAppCatalogEntry(createRow(app), deps))
  return entries
}

const names = (rows: AppCatalogRow[]): string[] => rows.map((row) => row.name).sort()

const catalog: FakeApp[] = [
  { id: 1, name: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode', aliases: ['vs code'] },
  { id: 2, name: 'Code Notes' },
  { id: 3, name: 'Obsidian', bundleId: 'md.obsidian' },
  { id: 4, name: 'Apple Music' },
  { id: 5, name: 'WeChat', displayName: '微信', alternateNames: ['WeChat'] },
  {
    id: 6,
    name: 'NetEase Cloud Music',
    displayName: '网易云音乐',
    alternateNames: ['NetEase Cloud Music']
  },
  { id: 7, name: 'Übersicht' },
  { id: 8, name: 'Terminal' }
]

describe('recallAppCatalogEntries — the SQL funnel replayed in memory', () => {
  it('exact keyword hits are precise, so fuzzy matching stays off', async () => {
    const entries = await buildEntries(catalog)
    const recall = recallAppCatalogEntries(entries, 'code')
    expect(names(recall.rows)).toEqual(['Code Notes', 'Visual Studio Code'])
    expect(recall.isFuzzySearch).toBe(false)
    expect(recall.stats.precise).toBe(2)
  })

  it('a multi-word query needs every word for a precise hit, and the whole phrase reaches spaced aliases', async () => {
    const entries = await buildEntries(catalog)
    // "visual" and "notes" never share an app: no precise hit, so what comes back arrives through
    // the typo funnel with fuzzy matching on, exactly as the n-gram rows in the index would do.
    const mixed = recallAppCatalogEntries(entries, 'visual notes')
    expect(mixed.stats.precise).toBe(0)
    expect(mixed.isFuzzySearch).toBe(true)
    expect(mixed.stats.ngram).toBeGreaterThan(0)
    const alias = recallAppCatalogEntries(entries, 'vs code')
    expect(names(alias.rows)).toContain('Visual Studio Code')
    expect(alias.stats.precise).toBe(1)
    expect(alias.isFuzzySearch).toBe(false)
  })

  it('short queries recall by keyword prefix and count as precise', async () => {
    const entries = await buildEntries(catalog)
    const recall = recallAppCatalogEntries(entries, 'obs')
    expect(names(recall.rows)).toContain('Obsidian')
    expect(recall.isFuzzySearch).toBe(false)
    expect(recall.stats.prefix).toBe(1)
  })

  it('prefix recall stops at five characters, as the LIKE lookup did', async () => {
    const entries = await buildEntries(catalog)
    const recall = recallAppCatalogEntries(entries, 'obsidi')
    expect(recall.stats.prefix).toBe(0)
    // The FTS shape still finds it: one token, prefix matched.
    expect(names(recall.rows)).toEqual(['Obsidian'])
    expect(recall.isFuzzySearch).toBe(true)
  })

  it('FTS-shaped recall prefix-matches every token when nothing is exact', async () => {
    const entries = await buildEntries(catalog)
    const recall = recallAppCatalogEntries(entries, 'vis stu')
    expect(names(recall.rows)).toEqual(['Visual Studio Code'])
    expect(recall.isFuzzySearch).toBe(true)
    expect(recall.stats.fts).toBe(1)
  })

  it('recovers a typo through 2-gram overlap when nothing else recalls', async () => {
    const entries = await buildEntries(catalog)
    const recall = recallAppCatalogEntries(entries, 'aplpe')
    expect(names(recall.rows)).toContain('Apple Music')
    expect(recall.stats.ngram).toBeGreaterThan(0)
    expect(recall.isFuzzySearch).toBe(true)
  })

  it('falls back to subsequence recall for two-letter queries', async () => {
    const entries = await buildEntries(catalog)
    const recall = recallAppCatalogEntries(entries, 'wc')
    expect(names(recall.rows)).toContain('WeChat')
    expect(recall.stats.subsequence).toBeGreaterThan(0)
  })

  it('reaches accented names however the user types them', async () => {
    const entries = await buildEntries(catalog)
    expect(recallAppCatalogEntries(entries, 'ubersicht').isFuzzySearch).toBe(false)
    expect(names(recallAppCatalogEntries(entries, 'ubersicht').rows)).toEqual(['Übersicht'])
    expect(names(recallAppCatalogEntries(entries, 'Übersicht').rows)).toEqual(['Übersicht'])
  })

  it('treats the record mapper aliases as exact keys, so a bundle id is a precise hit', async () => {
    const entries = await buildEntries(catalog)
    const recall = recallAppCatalogEntries(entries, 'com.microsoft.vscode')
    expect(names(recall.rows)).toEqual(['Visual Studio Code'])
    expect(recall.stats.precise).toBe(1)
    expect(recall.isFuzzySearch).toBe(false)
  })

  it('keeps path pieces as exact keys but out of the typo sources, as the index does', async () => {
    const entries = await buildEntries([
      { id: 40, name: 'Terminal', path: '/Volumes/Workbench/Tools/Terminal.app' }
    ])
    // The index stores the segment at priority 1.0: an exact key, but below the 1.1 line
    // `prepareDocument` requires of an n-gram source.
    expect(recallAppCatalogEntries(entries, 'workbench').stats.precise).toBe(1)
    const typo = recallAppCatalogEntries(entries, 'workbnech')
    expect(typo.stats.ngram).toBe(0)
    expect(typo.rows).toEqual([])
  })

  it('caps FTS-shaped additions at the funnel limit while exact hits are never cut', async () => {
    const many: FakeApp[] = Array.from({ length: 140 }, (_, index) => ({
      id: 100 + index,
      name: `Helper Tool ${index}`
    }))
    const entries = await buildEntries(many)
    // Two prefix tokens, no exact keyword: every row arrives through the FTS shape.
    const fts = recallAppCatalogEntries(entries, 'hel too')
    expect(fts.stats.fts).toBe(140)
    expect(fts.rows.length).toBe(120)
    expect(fts.stats.candidates).toBe(120)
    // An exact keyword hit is precise, and the SQL path never capped those.
    const exact = recallAppCatalogEntries(entries, 'helper')
    expect(exact.stats.precise).toBe(140)
    expect(exact.rows.length).toBe(140)
  })

  it('builds the FTS tokens the way the provider did', () => {
    expect(buildFtsQueryTokens(['7-zip'])).toEqual(['7', 'zip'])
    expect(buildFtsQueryTokens(['a', 'b', 'c', 'd', 'e', 'f'])).toEqual(['a', 'b', 'c', 'd', 'e'])
  })
})

describe('AppSearchCatalogService lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function createService(
    loadRows: () => Promise<AppCatalogRow[]>,
    onSnapshotReplaced?: () => void
  ) {
    let commitListener: ((providerIds: readonly string[]) => void) | null = null
    const unsubscribe = vi.fn()
    const service = new AppSearchCatalogService({
      providerId: 'app-provider',
      loadRows,
      ...deps,
      onSnapshotReplaced,
      subscribeCommits: (listener) => {
        commitListener = listener
        return unsubscribe
      },
      debounceMs: 50,
      staleAfterMs: 1_000
    })
    return {
      service,
      unsubscribe,
      commit: (providerIds: string[]) => commitListener?.(providerIds)
    }
  }

  it('notifies after each successful reload, once the new snapshot is available to recall', async () => {
    const loadRows = vi
      .fn<() => Promise<AppCatalogRow[]>>()
      .mockResolvedValueOnce([createRow(catalog[2]!)])
      .mockResolvedValueOnce([createRow(catalog[7]!)])
    let service: AppSearchCatalogService | undefined
    let callbackCount = 0
    const onSnapshotReplaced = vi.fn(() => {
      callbackCount += 1
      const query = callbackCount === 1 ? 'obs' : 'term'
      const expected = callbackCount === 1 ? ['Obsidian'] : ['Terminal']
      expect(names(service!.recall({ text: query } as never).rows)).toEqual(expected)
    })
    service = createService(loadRows, onSnapshotReplaced).service

    await service.reload('initial-load')
    await service.reload('index-commit')

    expect(onSnapshotReplaced).toHaveBeenCalledTimes(2)
  })

  it('does not notify when loading a replacement snapshot fails', async () => {
    const loadRows = vi
      .fn<() => Promise<AppCatalogRow[]>>()
      .mockResolvedValueOnce([createRow(catalog[2]!)])
      .mockRejectedValueOnce(new Error('db gone'))
    const onSnapshotReplaced = vi.fn()
    const { service } = createService(loadRows, onSnapshotReplaced)

    await service.reload('initial-load')
    await service.reload('failed-reload')

    expect(onSnapshotReplaced).toHaveBeenCalledTimes(1)
    expect(names(service.recall({ text: 'obs' } as never).rows)).toEqual(['Obsidian'])
  })

  it('is not ready before the first load and serves the snapshot after it', async () => {
    const loadRows = vi.fn(async () => [createRow(catalog[2]!)])
    const { service } = createService(loadRows)
    expect(service.isReady()).toBe(false)
    await service.reload('load')
    expect(service.isReady()).toBe(true)
    expect(service.size()).toBe(1)
    expect(names(service.recall({ text: 'obs' } as never).rows)).toEqual(['Obsidian'])
  })

  it('reloads once, debounced, when a commit names this provider and ignores other providers', async () => {
    vi.useFakeTimers()
    const loadRows = vi.fn(async () => [createRow(catalog[2]!)])
    const { service, commit } = createService(loadRows)
    await service.reload('load')
    expect(loadRows).toHaveBeenCalledTimes(1)

    commit(['file-provider'])
    await vi.advanceTimersByTimeAsync(100)
    expect(loadRows).toHaveBeenCalledTimes(1)

    commit(['app-provider'])
    commit(['app-provider'])
    commit(['app-provider', 'file-provider'])
    await vi.advanceTimersByTimeAsync(100)
    expect(loadRows).toHaveBeenCalledTimes(2)
  })

  it('keeps the previous snapshot when a reload fails', async () => {
    let fail = false
    const loadRows = vi.fn(async () => {
      if (fail) throw new Error('db gone')
      return [createRow(catalog[2]!), createRow(catalog[7]!)]
    })
    const { service } = createService(loadRows)
    await service.reload('load')
    expect(service.size()).toBe(2)
    fail = true
    await service.reload('index-commit')
    expect(service.isReady()).toBe(true)
    expect(service.size()).toBe(2)
    expect(names(service.recall({ text: 'term' } as never).rows)).toEqual(['Terminal'])
  })

  it('schedules a background reload when a search finds the snapshot stale', async () => {
    vi.useFakeTimers()
    const loadRows = vi.fn(async () => [createRow(catalog[7]!)])
    const { service } = createService(loadRows)
    await service.reload('load')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(loadRows).toHaveBeenCalledTimes(1)
    service.recall({ text: 'term' } as never)
    await vi.advanceTimersByTimeAsync(100)
    expect(loadRows).toHaveBeenCalledTimes(2)
  })

  it('dispose unsubscribes from commits and drops pending reloads', async () => {
    vi.useFakeTimers()
    const loadRows = vi.fn(async () => [createRow(catalog[7]!)])
    const { service, unsubscribe, commit } = createService(loadRows)
    await service.reload('load')
    commit(['app-provider'])
    service.dispose()
    await vi.advanceTimersByTimeAsync(200)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(loadRows).toHaveBeenCalledTimes(1)
  })

  it('uses feature-detected NativeUnifiedCatalog fast path and falls back seamlessly on error or absence', async () => {
    const obsidianRow = createRow(catalog[2]!)
    const terminalRow = createRow(catalog[7]!)
    const replaceSource = vi.fn(() => 2)
    const clear = vi.fn()
    const search = vi.fn(() => ({
      items: [
        {
          id: '/Applications/Obsidian.app',
          source: 'app-provider',
          title: 'Obsidian',
          score: 0.95,
          matchScore: 0.95,
          frecencyScore: 0,
          completionBoost: 0,
          pinned: false,
          matchKind: 'prefix',
          matchedRanges: [[0, 3]]
        }
      ],
      totalItems: 2,
      evaluated: 2,
      durationMs: 0.1
    }))

    const service = new AppSearchCatalogService({
      providerId: 'app-provider',
      loadRows: async () => [obsidianRow, terminalRow],
      ...deps,
      subscribeCommits: () => () => undefined,
      createNativeCatalog: () => ({
        upsertItems: vi.fn(() => 0),
        replaceSource,
        removeItems: vi.fn(() => 0),
        clearSource: vi.fn(() => 0),
        clear,
        setPinned: vi.fn(() => false),
        updateUsage: vi.fn(() => false),
        recordCompletion: vi.fn(),
        clearCompletions: vi.fn(),
        search
      })
    })

    await service.reload('native-test')
    expect(service.isNativeCatalogActive()).toBe(true)
    expect(replaceSource).toHaveBeenCalledWith(
      'app-provider',
      expect.arrayContaining([
        expect.objectContaining({
          id: '/Applications/Obsidian.app',
          title: 'Obsidian',
          source: 'app-provider'
        })
      ])
    )

    const nativeRecall = service.recall({ text: 'obs' } as never)
    expect(search).toHaveBeenCalledWith(
      'obs',
      expect.objectContaining({ sources: ['app-provider'], enableTypo: true })
    )
    expect(names(nativeRecall.rows)).toEqual(['Obsidian'])
    expect(nativeRecall.isFuzzySearch).toBe(false)
    expect(nativeRecall.stats.prefix).toBe(1)

    // Seamless fallback to JS funnel when native search throws.
    search.mockImplementationOnce(() => {
      throw new Error('native search panic')
    })
    const fallbackRecall = service.recall({ text: 'term' } as never)
    expect(names(fallbackRecall.rows)).toEqual(['Terminal'])

    service.dispose()
    expect(clear).toHaveBeenCalledTimes(1)
    expect(service.isNativeCatalogActive()).toBe(false)
  })

  it('preserves Contract #6 parity with NativeUnifiedCatalog (5-char prefix threshold, folded queries, no path-segment typo leaks, 0-hit fallback)', async () => {
    const syncedItems: Array<{
      id: string
      title: string
      subtitle?: string
      keywords?: string[]
    }> = []
    const searchQueries: string[] = []

    const search = vi.fn((query: string) => {
      searchQueries.push(query)
      if (query === 'obs' || query === 'obsidi') {
        return {
          items: [
            {
              id: '/Applications/Obsidian.app',
              source: 'app-provider',
              title: 'Obsidian',
              score: 0.9,
              matchScore: 0.9,
              frecencyScore: 0,
              completionBoost: 0,
              pinned: false,
              matchKind: 'prefix',
              matchedRanges: [[0, query.length]]
            }
          ],
          totalItems: syncedItems.length,
          evaluated: syncedItems.length,
          durationMs: 0.1
        }
      }
      if (query === 'ubersicht') {
        return {
          items: [
            {
              id: '/Applications/Übersicht.app',
              source: 'app-provider',
              title: 'Übersicht',
              score: 1.0,
              matchScore: 1.0,
              frecencyScore: 0,
              completionBoost: 0,
              pinned: false,
              matchKind: 'exact',
              matchedRanges: [[0, 9]]
            }
          ],
          totalItems: syncedItems.length,
          evaluated: syncedItems.length,
          durationMs: 0.1
        }
      }
      if (query === 'com microsoft vscode') {
        return {
          items: [
            {
              id: '/Applications/Visual Studio Code.app',
              source: 'app-provider',
              title: 'Visual Studio Code',
              score: 1.0,
              matchScore: 1.0,
              frecencyScore: 0,
              completionBoost: 0,
              pinned: false,
              matchKind: 'keyword_exact',
              matchedRanges: []
            }
          ],
          totalItems: syncedItems.length,
          evaluated: syncedItems.length,
          durationMs: 0.1
        }
      }
      // Return 0 hits for multi-token typo, below-the-line path pieces, etc.
      return {
        items: [],
        totalItems: syncedItems.length,
        evaluated: syncedItems.length,
        durationMs: 0.1
      }
    })

    const rows = [
      createRow(catalog[0]!),
      createRow(catalog[1]!),
      createRow(catalog[2]!),
      createRow(catalog[6]!),
      createRow({ id: 40, name: 'Terminal', path: '/Volumes/Workbench/Tools/Terminal.app' })
    ]
    const service = new AppSearchCatalogService({
      providerId: 'app-provider',
      loadRows: async () => rows,
      ...deps,
      subscribeCommits: () => () => undefined,
      createNativeCatalog: () => ({
        upsertItems: vi.fn(() => 0),
        replaceSource: vi.fn((_source, items) => {
          syncedItems.length = 0
          syncedItems.push(...items)
          return items.length
        }),
        removeItems: vi.fn(() => 0),
        clearSource: vi.fn(() => 0),
        clear: vi.fn(),
        setPinned: vi.fn(() => false),
        updateUsage: vi.fn(() => false),
        recordCompletion: vi.fn(),
        clearCompletions: vi.fn(),
        search
      })
    })

    await service.reload('parity-test')

    // 1. Path segments and full paths are excluded from Rust typo-eligible keywords & subtitle.
    const terminalItem = syncedItems.find((item) => item.title === 'Terminal')
    expect(terminalItem).toBeDefined()
    expect(terminalItem?.subtitle).toBeUndefined()
    expect(terminalItem?.keywords).not.toContain('workbench')
    expect(terminalItem?.keywords).not.toContain('volumes workbench tools terminal app')

    // 2. Prefix <= 5 chars is precise (`isFuzzySearch: false`); prefix > 5 chars stays fuzzy (`isFuzzySearch: true`).
    const shortPrefix = service.recall({ text: 'obs' } as never)
    expect(names(shortPrefix.rows)).toEqual(['Obsidian'])
    expect(shortPrefix.isFuzzySearch).toBe(false)
    expect(shortPrefix.stats.prefix).toBe(1)

    const longPrefix = service.recall({ text: 'obsidi' } as never)
    expect(names(longPrefix.rows)).toEqual(['Obsidian'])
    expect(longPrefix.isFuzzySearch).toBe(true)
    expect(longPrefix.stats.prefix).toBe(0)
    expect(longPrefix.stats.fts).toBe(1)

    // 3. Diacritics and punctuation are folded before querying Rust.
    const accented = service.recall({ text: 'Übersicht' } as never)
    expect(names(accented.rows)).toEqual(['Übersicht'])
    expect(accented.isFuzzySearch).toBe(false)
    expect(searchQueries).toContain('ubersicht')

    const bundle = service.recall({ text: 'com.microsoft.vscode' } as never)
    expect(names(bundle.rows)).toEqual(['Visual Studio Code'])
    expect(bundle.isFuzzySearch).toBe(false)
    expect(searchQueries).toContain('com microsoft vscode')

    // 4. 0-hit native queries transparently fall back to JS funnel for path-piece exact & multi-token typo.
    const pathExact = service.recall({ text: 'workbench' } as never)
    expect(names(pathExact.rows)).toEqual(['Terminal'])
    expect(pathExact.stats.precise).toBe(1)
    expect(pathExact.isFuzzySearch).toBe(false)

    const pathTypo = service.recall({ text: 'workbnech' } as never)
    expect(pathTypo.rows).toEqual([])
    expect(pathTypo.stats.ngram).toBe(0)

    const multiTokenTypo = service.recall({ text: 'visual notes' } as never)
    expect(multiTokenTypo.isFuzzySearch).toBe(true)
    expect(multiTokenTypo.stats.ngram).toBeGreaterThan(0)
  })

  it('merges below-the-line path-segment hits even when Rust NativeUnifiedCatalog already returned an above-the-line match (Contract #6)', async () => {
    const soundApp = createRow({
      id: 901,
      name: 'Sound',
      path: '/Applications/Sound.app'
    })
    const zebraInSoundDir = createRow({
      id: 902,
      name: 'Zebra',
      path: '/Applications/Sound/Zebra.app'
    })

    const service = new AppSearchCatalogService({
      providerId: 'app-provider',
      loadRows: async () => [soundApp, zebraInSoundDir],
      ...deps,
      subscribeCommits: () => () => undefined,
      createNativeCatalog: () => ({
        upsertItems: vi.fn(() => 0),
        replaceSource: vi.fn(() => 2),
        removeItems: vi.fn(() => 0),
        clearSource: vi.fn(() => 0),
        clear: vi.fn(),
        setPinned: vi.fn(() => false),
        updateUsage: vi.fn(() => false),
        recordCompletion: vi.fn(),
        clearCompletions: vi.fn(),
        search: (query) =>
          query === 'sound'
            ? {
                items: [
                  {
                    id: '/Applications/Sound.app',
                    source: 'app-provider',
                    title: 'Sound',
                    score: 1.0,
                    matchScore: 1.0,
                    frecencyScore: 0,
                    completionBoost: 0,
                    pinned: false,
                    matchKind: 'exact',
                    matchedRanges: [[0, 5]]
                  }
                ],
                totalItems: 2,
                evaluated: 2,
                durationMs: 0.05
              }
            : { items: [], totalItems: 2, evaluated: 2, durationMs: 0.05 }
      })
    })

    await service.reload('merge-below-line')

    const merged = service.recall({ text: 'sound' } as never)
    expect(names(merged.rows)).toEqual(['Sound', 'Zebra'])
    expect(merged.isFuzzySearch).toBe(false)
    expect(merged.stats.precise).toBe(2)

    // Transposition typo of the path segment still must NOT recall Zebra (below-the-line path pieces are never typo/n-gram sources).
    const typo = service.recall({ text: 'suond' } as never)
    expect(names(typo.rows)).not.toContain('Zebra')
  })
})

describe('AppSearchCatalogService Stage-1 prior precomputation & live refresh', () => {
  afterEach(() => {
    vi.useRealTimers()
    delete process.env[APP_PRIOR_RANKING_ENV_KEY]
    resetActiveAppPriorCatalogRegistry()
    resetAppPriorContextServiceForTesting()
  })

  it('precomputes priorScore and primaryCategory per context and recomputes in memory without reloading DB rows', async () => {
    const priorContext = new AppPriorContextService({
      getPlatform: () => 'darwin',
      getCountryCode: () => 'CN',
      getTimeZone: () => 'Asia/Shanghai',
      getLocale: () => 'zh-CN',
      getEnv: () => undefined
    })
    priorContext.setPreferences({ priorEnabled: true, region: 'CN', personas: ['general'] })

    const rows = [
      createRow({ id: 1, name: 'WeChat', bundleId: 'com.tencent.xinWeChat' }),
      createRow({ id: 2, name: 'Slack', bundleId: 'com.tinyspeck.slackmacgap' }),
      createRow({ id: 3, name: 'Visual Studio Code', bundleId: 'com.microsoft.VSCode' }),
      createRow({ id: 4, name: 'Figma', bundleId: 'com.figma.Desktop' })
    ]
    const loadRows = vi.fn(async () => rows)
    const onSnapshotReplaced = vi.fn()
    const service = new AppSearchCatalogService({
      providerId: 'app-provider',
      loadRows,
      ...deps,
      priorContextService: priorContext,
      onSnapshotReplaced,
      subscribeCommits: () => () => undefined,
      createNativeCatalog: () => null,
      debounceMs: 25
    })

    try {
      await service.reload('initial-prior')
      expect(loadRows).toHaveBeenCalledTimes(1)
      expect(onSnapshotReplaced).toHaveBeenCalledTimes(1)

      const cnByName = new Map(service.getCurrentEntries().map((e) => [e.row.name, e]))
      expect(cnByName.get('WeChat')?.primaryCategory).toBe('im')
      expect(cnByName.get('Visual Studio Code')?.primaryCategory).toBe('dev.ide')
      expect(cnByName.get('Figma')?.primaryCategory).toBe('design.ui')
      expect(cnByName.get('WeChat')!.priorScore).toBeGreaterThan(cnByName.get('Slack')!.priorScore)

      // Switching region/persona to US_GLOBAL + designer updates priorScore in memory (0 DB reload!)
      // and fires onSnapshotReplaced immediately to invalidate downstream search caches.
      priorContext.setPreferences({ region: 'US_GLOBAL', personas: ['designer'] })
      expect(loadRows).toHaveBeenCalledTimes(1)
      expect(onSnapshotReplaced).toHaveBeenCalledTimes(2)

      const usDesignerByName = new Map(service.getCurrentEntries().map((e) => [e.row.name, e]))
      expect(usDesignerByName.get('Slack')!.priorScore).toBeGreaterThan(
        usDesignerByName.get('WeChat')!.priorScore
      )
      expect(usDesignerByName.get('Figma')!.priorScore).toBeGreaterThan(
        usDesignerByName.get('Visual Studio Code')!.priorScore
      )

      // Disabling prior zeroes all precomputed priorScores in memory.
      priorContext.setPreferences({ priorEnabled: false })
      expect(loadRows).toHaveBeenCalledTimes(1)
      expect(onSnapshotReplaced).toHaveBeenCalledTimes(3)
      for (const entry of service.getCurrentEntries()) {
        expect(entry.priorScore).toBe(0)
      }
    } finally {
      service.dispose()
    }
  })

  it('schedules a debounced catalog reload on active catalog hot-swap and unsubscribes on dispose', async () => {
    vi.useFakeTimers()
    const priorContext = new AppPriorContextService({
      getPlatform: () => 'darwin',
      getCountryCode: () => 'CN',
      getEnv: () => undefined
    })
    const loadRows = vi.fn(async () => [
      createRow({ id: 1, name: 'WeChat', bundleId: 'com.tencent.xinWeChat' })
    ])
    const onSnapshotReplaced = vi.fn()
    const service = new AppSearchCatalogService({
      providerId: 'app-provider',
      loadRows,
      ...deps,
      priorContextService: priorContext,
      onSnapshotReplaced,
      subscribeCommits: () => () => undefined,
      createNativeCatalog: () => null,
      debounceMs: 40
    })

    await service.reload('load')
    expect(loadRows).toHaveBeenCalledTimes(1)

    const builtinPack = createBuiltinAppPriorCatalogPack()
    const hotPack: AppPriorCatalogPackV1 = {
      ...builtinPack,
      packId: 'hot-swap-catalog-service-v2',
      version: '2026-12.2',
      catalogVersion: builtinPack.catalogVersion + 1
    }
    replaceActiveAppPriorCatalogRegistry(hotPack, 'remote')

    await vi.advanceTimersByTimeAsync(100)
    expect(loadRows).toHaveBeenCalledTimes(2)
    expect(onSnapshotReplaced).toHaveBeenCalledTimes(2)

    service.dispose()
    resetActiveAppPriorCatalogRegistry()
    await vi.advanceTimersByTimeAsync(100)
    expect(loadRows).toHaveBeenCalledTimes(2)
  })
})
