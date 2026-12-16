import type { TuffItem, TuffQuery, TuffSearchResult } from '@talex-touch/utils'
import { classifySearchCacheLookup, type SearchCacheTelemetry } from './search-cache-telemetry'
import {
  createCachedSearchResultSnapshot,
  materializeCachedSearchResult,
  type CachedSearchResultSnapshot,
  type SearchCallerIdentity
} from './search-session'

export interface SearchCachePrefixMeta {
  normalizedText: string
  scopeSignature: string
  providerIds: string[]
  monotonicOnly: boolean
  truncated: boolean
}

export interface SearchCacheEntry {
  result: CachedSearchResultSnapshot
  timestamp: number
  revision: number
  sourceGenerations?: Record<string, number>
  globalAnonymousRevision?: number
  prefixMeta?: SearchCachePrefixMeta
}

export const MONOTONIC_PREFIX_PROVIDERS: ReadonlySet<string> = new Set([
  'app-provider',
  'file-provider',
  'conversation-provider'
])
export const MONOTONIC_PREFIX_MIN_PARENT_LENGTH = 3
export const MONOTONIC_PREFIX_TRUNCATION_THRESHOLD = 40
export const INTERACTIVE_AUTO_CANCEL_CALLERS: ReadonlySet<SearchCallerIdentity['kind']> = new Set([
  'core-box',
  'division-box',
  'application-index'
])

export function isPlainPrefixNarrowableText(text: string): boolean {
  return text.length > MONOTONIC_PREFIX_MIN_PARENT_LENGTH && !/[\s:*?/\\]/.test(text)
}

function isPureAscii(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) > 0x7f) return false
  }
  return true
}

export function canSafelyNarrowCachedItems(
  items: readonly TuffItem[],
  needleLower: string
): boolean {
  const asciiQuery = isPureAscii(needleLower)
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (!item) continue
    if (item.kind === 'preview') return false
    if (item.scoring?.match_details?.type === 'semantic') return false
    if (item.meta?.deepMatch) return false
    const searchMeta = item.meta?.extension?.search as { matchKind?: unknown } | undefined
    const matchKind =
      typeof searchMeta?.matchKind === 'string' ? searchMeta.matchKind.toLowerCase() : ''
    if (
      matchKind === 'pinyin' ||
      matchKind === 'pinyin-initial' ||
      matchKind === 'pinyin_initial' ||
      matchKind === 'fuzzy' ||
      matchKind === 'typo'
    ) {
      return false
    }
    if (asciiQuery) {
      const title = item.render.basic?.title ?? ''
      const hasSearchTokens =
        Array.isArray(item.meta?.extension?.searchTokens) &&
        item.meta.extension.searchTokens.length > 0
      if (title && !isPureAscii(title) && !hasSearchTokens) {
        return false
      }
    }
  }
  return true
}

export function matchesNarrowedLiteralItem(item: TuffItem, needleLower: string): boolean {
  const title = item.render.basic?.title
  if (typeof title === 'string' && title.toLowerCase().includes(needleLower)) return true
  const subtitle = item.render.basic?.subtitle
  if (typeof subtitle === 'string' && subtitle.toLowerCase().includes(needleLower)) return true
  const filePath = item.meta?.file?.path
  if (typeof filePath === 'string' && filePath.toLowerCase().includes(needleLower)) return true
  const tokens = item.meta?.extension?.searchTokens
  if (Array.isArray(tokens)) {
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]
      const value =
        typeof token === 'string'
          ? token
          : token && typeof token === 'object'
            ? (token as { value?: unknown }).value
            : undefined
      if (typeof value === 'string' && value.toLowerCase().includes(needleLower)) {
        return true
      }
    }
  }
  return false
}

export function isCacheWriteStillFresh(params: {
  revision: number
  currentRevision: number
  sourceGenerations?: Record<string, number>
  globalAnonymousRevision?: number
  currentGlobalAnonymousRevision: number
  getSourceGeneration: (providerId: string) => number
}): boolean {
  if (params.sourceGenerations) {
    if (
      params.globalAnonymousRevision !== undefined &&
      params.globalAnonymousRevision !== params.currentGlobalAnonymousRevision
    ) {
      return false
    }
    for (const [providerId, capturedGeneration] of Object.entries(params.sourceGenerations)) {
      if (params.getSourceGeneration(providerId) !== capturedGeneration) {
        return false
      }
    }
    return true
  }
  return params.revision === params.currentRevision
}

export function tryNarrowSearchCacheByPrefix(params: {
  cache: ReadonlyMap<string, SearchCacheEntry>
  query: TuffQuery
  normalizedText: string
  scopeSignature: string
  sessionId: string
  signal: AbortSignal
  now: number
  ttlMs: number
  currentRevision: number
  currentGlobalAnonymousRevision: number
  getSourceGeneration: (providerId: string) => number
  sortItems: (items: TuffItem[], query: TuffQuery, signal: AbortSignal) => TuffItem[]
}): { entry: SearchCacheEntry; result: TuffSearchResult } | null {
  const { normalizedText, scopeSignature, query, sessionId, signal, now } = params
  if (!isPlainPrefixNarrowableText(normalizedText)) return null
  if (Array.isArray(query.inputs) && query.inputs.length > 0) return null

  let bestEntry: SearchCacheEntry | null = null
  let bestPrefixLen = -1

  for (const entry of params.cache.values()) {
    const meta = entry.prefixMeta
    if (!meta || !meta.monotonicOnly || meta.truncated) continue
    if (meta.scopeSignature !== scopeSignature) continue
    if (
      meta.normalizedText.length < MONOTONIC_PREFIX_MIN_PARENT_LENGTH ||
      meta.normalizedText.length >= normalizedText.length ||
      meta.normalizedText.length <= bestPrefixLen
    ) {
      continue
    }
    if (!normalizedText.startsWith(meta.normalizedText)) continue

    const outcome = classifySearchCacheLookup({
      entry,
      currentRevision: params.currentRevision,
      getSourceGeneration: params.getSourceGeneration,
      currentGlobalAnonymousRevision: params.currentGlobalAnonymousRevision,
      now,
      ttlMs: params.ttlMs
    })
    if (outcome !== 'hit') continue

    bestEntry = entry
    bestPrefixLen = meta.normalizedText.length
  }

  if (!bestEntry) return null
  if (!canSafelyNarrowCachedItems(bestEntry.result.items, normalizedText)) return null

  const materialized = materializeCachedSearchResult(bestEntry.result, sessionId)
  const narrowedItems = materialized.items.filter((item) =>
    matchesNarrowedLiteralItem(item, normalizedText)
  )
  materialized.query = query
  materialized.items = params.sortItems(narrowedItems, query, signal)
  return { entry: bestEntry, result: materialized }
}

export function sortAccumulatedItemsForCache(params: {
  items: TuffItem[]
  batchCount?: number
  query: TuffQuery
  signal: AbortSignal
  fallbackSort: (items: TuffItem[], query: TuffQuery, signal: AbortSignal) => TuffItem[]
}): TuffItem[] {
  if ((params.batchCount ?? 0) <= 1) {
    return params.items
  }
  if (
    params.items.every(
      (item) => typeof item.scoring?.final === 'number' && Number.isFinite(item.scoring.final)
    )
  ) {
    return [...params.items].sort((left, right) => {
      const leftPinned = Boolean(left.scoring?.pinned ?? left.meta?.pinned?.isPinned)
      const rightPinned = Boolean(right.scoring?.pinned ?? right.meta?.pinned?.isPinned)
      if (leftPinned !== rightPinned) return leftPinned ? -1 : 1
      return (right.scoring?.final ?? 0) - (left.scoring?.final ?? 0)
    })
  }
  return params.fallbackSort(params.items, params.query, params.signal)
}

export function buildSearchCachePrefixMeta(params: {
  normalizedQueryText: string
  scopeSignature: string
  query: TuffQuery
  participatingProviderIds: string[]
  publishedCount: number
  frontendLimit: number
  sourceStatsList: NonNullable<TuffSearchResult['sources']>
}): SearchCachePrefixMeta | undefined {
  const { normalizedQueryText, query, participatingProviderIds, sourceStatsList } = params
  if (
    normalizedQueryText.length < MONOTONIC_PREFIX_MIN_PARENT_LENGTH ||
    /[\s:*?/\\]/.test(normalizedQueryText) ||
    (query.inputs && query.inputs.length > 0)
  ) {
    return undefined
  }
  const monotonicOnly =
    participatingProviderIds.length > 0 &&
    participatingProviderIds.every((id) => MONOTONIC_PREFIX_PROVIDERS.has(id))
  const truncated =
    params.publishedCount >= params.frontendLimit ||
    sourceStatsList.some(
      (stat) =>
        stat.status !== 'success' ||
        (typeof stat.resultCount === 'number' &&
          stat.resultCount >= MONOTONIC_PREFIX_TRUNCATION_THRESHOLD)
    )
  return {
    normalizedText: normalizedQueryText,
    scopeSignature: params.scopeSignature,
    providerIds: participatingProviderIds,
    monotonicOnly,
    truncated
  }
}

export function resolveSearchCacheHitOrNarrow(params: {
  cache: Map<string, SearchCacheEntry>
  cacheTelemetry: SearchCacheTelemetry
  cacheKey: string
  query: TuffQuery
  normalizedQueryText: string
  scopeSignature: string
  sessionId: string
  signal: AbortSignal
  now: number
  ttlMs: number
  currentRevision: number
  currentGlobalAnonymousRevision: number
  getSourceGeneration: (providerId: string) => number
  sortItems: (items: TuffItem[], query: TuffQuery, signal: AbortSignal) => TuffItem[]
}): { entry: SearchCacheEntry; result: TuffSearchResult; effectiveAgeMs: number } | null {
  const cachedEntry = params.cache.get(params.cacheKey)
  const cachedAgeMs = cachedEntry ? params.now - cachedEntry.timestamp : 0
  const cacheOutcome = classifySearchCacheLookup({
    entry: cachedEntry,
    currentRevision: params.currentRevision,
    getSourceGeneration: params.getSourceGeneration,
    currentGlobalAnonymousRevision: params.currentGlobalAnonymousRevision,
    now: params.now,
    ttlMs: params.ttlMs
  })

  if (cacheOutcome === 'hit' && cachedEntry) {
    return {
      entry: cachedEntry,
      result: materializeCachedSearchResult(cachedEntry.result, params.sessionId),
      effectiveAgeMs: cachedAgeMs
    }
  }

  const missReason = cacheOutcome === 'hit' ? 'absent' : cacheOutcome
  if (cachedEntry && missReason !== 'absent') {
    params.cache.delete(params.cacheKey)
    params.cacheTelemetry.recordInvalidation(
      missReason === 'revision-mismatch' ? 'index-commit' : 'lru-evict',
      1
    )
  }

  if (missReason === 'absent') {
    const narrowed = tryNarrowSearchCacheByPrefix({
      cache: params.cache,
      query: params.query,
      normalizedText: params.normalizedQueryText,
      scopeSignature: params.scopeSignature,
      sessionId: params.sessionId,
      signal: params.signal,
      now: params.now,
      ttlMs: params.ttlMs,
      currentRevision: params.currentRevision,
      currentGlobalAnonymousRevision: params.currentGlobalAnonymousRevision,
      getSourceGeneration: params.getSourceGeneration,
      sortItems: params.sortItems
    })
    if (narrowed) {
      return {
        entry: narrowed.entry,
        result: narrowed.result,
        effectiveAgeMs: params.now - narrowed.entry.timestamp
      }
    }
  }

  params.cacheTelemetry.recordMiss(missReason)
  return null
}

export function storeSearchCacheEntry(params: {
  cache: Map<string, SearchCacheEntry>
  cacheTelemetry: SearchCacheTelemetry
  maxSize: number
  cacheKey: string
  result: TuffSearchResult
  revision: number
  currentRevision: number
  currentGlobalAnonymousRevision: number
  getSourceGeneration: (providerId: string) => number
  meta?: {
    sourceGenerations?: Record<string, number>
    globalAnonymousRevision?: number
    prefixMeta?: SearchCachePrefixMeta
  }
  logWarn: (message: string, details: Record<string, unknown>) => void
}): void {
  let snapshot: CachedSearchResultSnapshot
  try {
    snapshot = createCachedSearchResultSnapshot(params.result)
  } catch (error) {
    params.logWarn('Search result is not cacheable', {
      error,
      meta: { sessionId: params.result.sessionId }
    })
    return
  }

  if (
    !isCacheWriteStillFresh({
      revision: params.revision,
      currentRevision: params.currentRevision,
      sourceGenerations: params.meta?.sourceGenerations,
      globalAnonymousRevision: params.meta?.globalAnonymousRevision,
      currentGlobalAnonymousRevision: params.currentGlobalAnonymousRevision,
      getSourceGeneration: params.getSourceGeneration
    })
  ) {
    return
  }

  if (params.cache.size >= params.maxSize) {
    let oldestKey: string | null = null
    let oldestTime = Infinity
    for (const [key, entry] of params.cache) {
      if (entry.timestamp < oldestTime) {
        oldestTime = entry.timestamp
        oldestKey = key
      }
    }
    if (oldestKey) {
      params.cache.delete(oldestKey)
      params.cacheTelemetry.recordInvalidation('lru-evict', 1)
    }
  }

  params.cache.set(params.cacheKey, {
    result: snapshot,
    timestamp: Date.now(),
    revision: params.revision,
    ...(params.meta?.sourceGenerations ? { sourceGenerations: params.meta.sourceGenerations } : {}),
    ...(params.meta?.globalAnonymousRevision !== undefined
      ? { globalAnonymousRevision: params.meta.globalAnonymousRevision }
      : {}),
    ...(params.meta?.prefixMeta ? { prefixMeta: params.meta.prefixMeta } : {})
  })
}
