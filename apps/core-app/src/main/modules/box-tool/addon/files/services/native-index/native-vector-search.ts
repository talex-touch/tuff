import type { Client, InValue } from '@libsql/client'
import type {
  SearchIndexReadWorkerSemanticMessage,
  SearchIndexSemanticMatch
} from '../../../../search-engine/workers/search-index-read-worker-types'
import type {
  ExtendedFileIndexModule,
  NativeVectorEntryInput,
  NativeVectorStoreHandle
} from './native-index-extended-types'
import { readStoredVector } from '../../../../../../db/embedding-vector-codec'

const SEMANTIC_SOURCE_TYPE = 'file'
const SEMANTIC_PAGE_SIZE = 128
const SEMANTIC_MIN_SCORE = 0.3
const LEGACY_JSON_MIN_SCORE_SLACK = 0.299
const LEGACY_JSON_CANDIDATE_BUFFER = 8
const MAX_CACHED_STORES = 2
const MAX_NATIVE_VECTOR_CACHE_BYTES = 256 * 1024 * 1024
const VECTOR_META_OVERHEAD_BYTES = 128
const NATIVE_FILE_INDEX_SPECIFIER = '@talex-touch/tuff-native/file-index'

interface CachedVectorStoreEntry {
  store: NativeVectorStoreHandle
  dataVersion: number
  model: string
  dims: number
  estimatedBytes: number
  legacyJsonIds: Set<string>
}

export interface NativeSemanticVectorCacheOptions {
  /** Optional native vector store factory override (primarily for testing). */
  createVectorStore?: (
    dims: number
  ) => Promise<NativeVectorStoreHandle | null> | NativeVectorStoreHandle | null
  maxCachedStores?: number
  /** Hard byte ceiling across all cached native slabs; over-budget models fall back to paged JS scan. */
  maxNativeBytes?: number
}

export interface NativeSemanticVectorCacheStats {
  cacheHits: number
  rebuilds: number
  jsFallbacks: number
  cachedKeys: string[]
}

let cachedNativeModulePromise: Promise<ExtendedFileIndexModule | null> | null = null

async function loadNativeFileIndexModule(): Promise<ExtendedFileIndexModule | null> {
  if (!cachedNativeModulePromise) {
    cachedNativeModulePromise = (async () => {
      try {
        // Variable specifier keeps optional native bindings external to esbuild test worker bundles.
        const specifier = NATIVE_FILE_INDEX_SPECIFIER
        const mod = (await import(specifier)) as unknown as ExtendedFileIndexModule & {
          default?: ExtendedFileIndexModule
        }
        if (typeof mod?.createNativeVectorStore === 'function') {
          return mod
        }
        if (typeof mod?.default?.createNativeVectorStore === 'function') {
          return mod.default
        }
        return null
      } catch {
        return null
      }
    })()
  }
  return await cachedNativeModulePromise
}

async function defaultCreateNativeVectorStore(
  dims: number
): Promise<NativeVectorStoreHandle | null> {
  const mod = await loadNativeFileIndexModule()
  if (!mod || typeof mod.createNativeVectorStore !== 'function') {
    return null
  }
  try {
    return mod.createNativeVectorStore(dims) ?? null
  } catch {
    return null
  }
}

function computeVectorNorm(vector: ArrayLike<number>): number {
  let sum = 0
  for (let index = 0; index < vector.length; index++) {
    const value = vector[index]!
    sum += value * value
  }
  if (!Number.isFinite(sum) || sum <= 0) {
    return 0
  }
  return Math.sqrt(sum)
}

function computeCosineSimilarity(
  query: readonly number[],
  queryNorm: number,
  candidate: ArrayLike<number>
): number {
  let dot = 0
  let norm = 0
  for (let index = 0; index < query.length; index++) {
    const value = candidate[index]!
    dot += query[index]! * value
    norm += value * value
  }
  if (!Number.isFinite(norm) || norm <= 0) {
    return Number.NaN
  }
  return dot / (queryNorm * Math.sqrt(norm))
}

async function readDataVersion(client: Client): Promise<number | null> {
  try {
    const result = await client.execute('PRAGMA data_version')
    const row = result.rows[0] as Record<string, unknown> | undefined
    if (!row) return null
    const raw = 'data_version' in row ? row.data_version : Object.values(row)[0]
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * Baseline paged JS cosine loop. Always kept intact as the lossless fallback when Rust
 * `NativeVectorStore` is unavailable or fails at runtime.
 */
export async function rankSemanticFilesJs(
  client: Client,
  request: SearchIndexReadWorkerSemanticMessage
): Promise<SearchIndexSemanticMatch[]> {
  const { vector, model } = request
  const limit = Number.isFinite(request.limit) ? Math.max(0, Math.floor(request.limit)) : 0
  if (!limit || !model || !vector.length || !vector.every(Number.isFinite)) return []
  const cancelled = new Int32Array(request.cancelFlag)
  const queryNorm = computeVectorNorm(vector)
  if (queryNorm <= 0) return []
  const bestByFile = new Map<string, SearchIndexSemanticMatch>()
  let cursor = 0
  for (;;) {
    if (Atomics.load(cancelled, 0)) return []
    const result = await client.execute({
      sql: 'SELECT id, source_id, embedding, content_hash FROM embeddings WHERE source_type = ? AND model = ? AND id > ? ORDER BY id LIMIT 128',
      args: [SEMANTIC_SOURCE_TYPE, model, cursor]
    })
    for (const row of result.rows) {
      if (Atomics.load(cancelled, 0)) return []
      cursor = Number(row.id)
      if (typeof row.source_id !== 'string') continue
      const candidate = readStoredVector(row.embedding, vector.length)
      if (!candidate) continue
      const score = computeCosineSimilarity(vector, queryNorm, candidate)
      if (
        !Number.isFinite(score) ||
        score <= SEMANTIC_MIN_SCORE ||
        score <= (bestByFile.get(row.source_id)?.score ?? -1)
      ) {
        continue
      }
      bestByFile.set(row.source_id, {
        sourceId: row.source_id,
        score,
        contentHash: typeof row.content_hash === 'string' ? row.content_hash : null
      })
      if (bestByFile.size > limit) {
        let worst: SearchIndexSemanticMatch | undefined
        for (const entry of bestByFile.values()) {
          if (!worst || entry.score < worst.score) worst = entry
        }
        if (worst) bestByFile.delete(worst.sourceId)
      }
    }
    if (result.rows.length < SEMANTIC_PAGE_SIZE) break
    // Let graceful shutdown and queued port messages run between bounded pages.
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  return [...bestByFile.values()].sort((left, right) => right.score - left.score)
}

/**
 * Worker-side SIMD cosine cache backed by Rust `NativeVectorStore`.
 *
 * Coherence: compares SQLite `PRAGMA data_version` before every search so any commit from the
 * writer connection invalidates the cached slab automatically without keeping vectors on the
 * main thread.
 */
export class NativeSemanticVectorCache {
  private readonly cache = new Map<string, CachedVectorStoreEntry>()
  private readonly createVectorStore: (
    dims: number
  ) => Promise<NativeVectorStoreHandle | null> | NativeVectorStoreHandle | null
  private readonly maxCachedStores: number
  private readonly maxNativeBytes: number
  private readonly isDefaultFactory: boolean
  private defaultNativeUnavailable = false
  private totalCachedBytes = 0
  private cacheHits = 0
  private rebuilds = 0
  private jsFallbacks = 0

  constructor(options: NativeSemanticVectorCacheOptions = {}) {
    this.isDefaultFactory = !options.createVectorStore
    this.createVectorStore = options.createVectorStore ?? defaultCreateNativeVectorStore
    this.maxCachedStores = Math.max(1, options.maxCachedStores ?? MAX_CACHED_STORES)
    this.maxNativeBytes = Math.max(1024, options.maxNativeBytes ?? MAX_NATIVE_VECTOR_CACHE_BYTES)
  }

  getStats(): NativeSemanticVectorCacheStats {
    return {
      cacheHits: this.cacheHits,
      rebuilds: this.rebuilds,
      jsFallbacks: this.jsFallbacks,
      cachedKeys: Array.from(this.cache.keys())
    }
  }

  clear(): void {
    for (const entry of this.cache.values()) {
      try {
        entry.store.clear()
      } catch {
        // Ignore native cleanup errors on shutdown.
      }
    }
    this.cache.clear()
    this.totalCachedBytes = 0
  }

  async rankSemanticFiles(
    client: Client,
    request: SearchIndexReadWorkerSemanticMessage
  ): Promise<SearchIndexSemanticMatch[]> {
    const { vector, model } = request
    const limit = Number.isFinite(request.limit) ? Math.max(0, Math.floor(request.limit)) : 0
    if (!limit || !model || !vector.length || !vector.every(Number.isFinite)) return []
    const cancelled = new Int32Array(request.cancelFlag)
    if (Atomics.load(cancelled, 0)) return []
    const queryNorm = computeVectorNorm(vector)
    if (queryNorm <= 0) return []

    if (this.isDefaultFactory && this.defaultNativeUnavailable) {
      this.jsFallbacks += 1
      return await rankSemanticFilesJs(client, request)
    }

    const dataVersion = await readDataVersion(client)
    if (dataVersion === null) {
      this.jsFallbacks += 1
      return await rankSemanticFilesJs(client, request)
    }

    const cacheKey = `${model}\0${vector.length}`
    let entry = this.cache.get(cacheKey)
    let entryReusable = false

    if (entry && entry.dataVersion === dataVersion) {
      // Touch LRU order.
      this.cache.delete(cacheKey)
      this.cache.set(cacheKey, entry)
      this.cacheHits += 1
      entryReusable = true
    } else {
      if (entry) {
        this.evictKey(cacheKey)
        entry = undefined
      }
      const built = await this.buildStoreForModel(
        client,
        model,
        vector.length,
        dataVersion,
        cancelled
      )
      if (built === 'cancelled') {
        return []
      }
      if (built === 'over-budget') {
        this.jsFallbacks += 1
        return await rankSemanticFilesJs(client, request)
      }
      if (built === 'unavailable') {
        if (this.isDefaultFactory) {
          this.defaultNativeUnavailable = true
        }
        this.jsFallbacks += 1
        return await rankSemanticFilesJs(client, request)
      }
      entry = built.entry
      entryReusable = built.cacheable
      if (built.cacheable) {
        this.insertIntoCache(cacheKey, entry)
      }
    }

    if (Atomics.load(cancelled, 0)) {
      if (!entryReusable) {
        try {
          entry.store.clear()
        } catch {
          // Ignore cleanup errors on cancellation.
        }
      }
      return []
    }

    try {
      const matches = await this.searchStore(client, entry, vector, queryNorm, limit, cancelled)
      if (!entryReusable) {
        try {
          entry.store.clear()
        } catch {
          // Ignore cleanup errors on one-shot uncacheable store.
        }
      }
      return matches
    } catch {
      if (entryReusable) {
        this.evictKey(cacheKey)
      } else {
        try {
          entry.store.clear()
        } catch {
          // Ignore cleanup errors.
        }
      }
      this.jsFallbacks += 1
      return await rankSemanticFilesJs(client, request)
    }
  }

  private async buildStoreForModel(
    client: Client,
    model: string,
    dims: number,
    versionBefore: number,
    cancelled: Int32Array
  ): Promise<
    | { entry: CachedVectorStoreEntry; cacheable: boolean }
    | 'cancelled'
    | 'unavailable'
    | 'over-budget'
  > {
    const bytesPerVector = dims * Float32Array.BYTES_PER_ELEMENT + VECTOR_META_OVERHEAD_BYTES
    try {
      const countRes = await client.execute({
        sql: 'SELECT COUNT(*) AS cnt FROM embeddings WHERE source_type = ? AND model = ?',
        args: [SEMANTIC_SOURCE_TYPE, model]
      })
      const rowCount = Number(countRes.rows[0]?.cnt ?? countRes.rows[0]?.[0] ?? 0)
      if (
        Number.isFinite(rowCount) &&
        rowCount > 0 &&
        rowCount * bytesPerVector > this.maxNativeBytes
      ) {
        return 'over-budget'
      }
    } catch {
      // If COUNT(*) fails on a minimal mock client, proceed with streaming byte guard below.
    }

    let store: NativeVectorStoreHandle | null = null
    try {
      store = await this.createVectorStore(dims)
    } catch {
      store = null
    }
    if (!store) {
      return 'unavailable'
    }

    const legacyJsonIds = new Set<string>()
    let loadedVectors = 0
    let cursor = 0
    try {
      for (;;) {
        if (Atomics.load(cancelled, 0)) {
          try {
            store.clear()
          } catch {
            // Ignore cleanup errors.
          }
          return 'cancelled'
        }
        const result = await client.execute({
          sql: 'SELECT id, source_id, embedding, content_hash FROM embeddings WHERE source_type = ? AND model = ? AND id > ? ORDER BY id LIMIT 128',
          args: [SEMANTIC_SOURCE_TYPE, model, cursor]
        })
        const batch: NativeVectorEntryInput[] = []
        for (const row of result.rows) {
          if (Atomics.load(cancelled, 0)) {
            try {
              store.clear()
            } catch {
              // Ignore cleanup errors.
            }
            return 'cancelled'
          }
          cursor = Number(row.id)
          if (typeof row.source_id !== 'string') continue
          const candidate = readStoredVector(row.embedding, dims)
          if (!candidate || computeVectorNorm(candidate) <= 0) continue
          if ((loadedVectors + batch.length + 1) * bytesPerVector > this.maxNativeBytes) {
            try {
              store.clear()
            } catch {
              // Ignore cleanup errors.
            }
            return 'over-budget'
          }
          const id = String(row.id)
          if (typeof row.embedding === 'string') {
            legacyJsonIds.add(id)
          }
          batch.push({
            id,
            sourceId: row.source_id,
            sourceType: SEMANTIC_SOURCE_TYPE,
            model,
            contentHash: typeof row.content_hash === 'string' ? row.content_hash : null,
            vector: candidate instanceof Float32Array ? candidate : Float32Array.from(candidate)
          })
        }
        if (batch.length > 0) {
          store.upsertBatch(batch)
          loadedVectors += batch.length
        }
        if (result.rows.length < SEMANTIC_PAGE_SIZE) break
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    } catch {
      try {
        store.clear()
      } catch {
        // Ignore cleanup errors.
      }
      return 'unavailable'
    }

    const versionAfter = await readDataVersion(client)
    this.rebuilds += 1
    const stats = typeof store.getStats === 'function' ? store.getStats() : null
    const estimatedBytes = Math.max(loadedVectors * bytesPerVector, stats?.slabBytes ?? 0)
    return {
      entry: {
        store,
        dataVersion: versionBefore,
        model,
        dims,
        estimatedBytes,
        legacyJsonIds
      },
      cacheable: versionAfter === versionBefore
    }
  }

  private async searchStore(
    client: Client,
    entry: CachedVectorStoreEntry,
    vector: readonly number[],
    queryNorm: number,
    limit: number,
    cancelled: Int32Array
  ): Promise<SearchIndexSemanticMatch[]> {
    const hasLegacyJson = entry.legacyJsonIds.size > 0
    const queryF32 = Float32Array.from(vector)
    const result = entry.store.search(queryF32, {
      limit: hasLegacyJson ? limit + LEGACY_JSON_CANDIDATE_BUFFER : limit,
      minScore: hasLegacyJson ? LEGACY_JSON_MIN_SCORE_SLACK : SEMANTIC_MIN_SCORE,
      sourceType: SEMANTIC_SOURCE_TYPE,
      model: entry.model,
      dedupeBySourceId: true
    })

    if (Atomics.load(cancelled, 0)) return []

    const legacyHitNumericIds: number[] = []
    if (hasLegacyJson) {
      for (const hit of result.items) {
        if (!entry.legacyJsonIds.has(hit.id)) continue
        const parsedId = Number(hit.id)
        if (Number.isSafeInteger(parsedId)) {
          legacyHitNumericIds.push(parsedId)
        }
      }
    }

    const refinedScoresById = new Map<string, number>()
    if (legacyHitNumericIds.length > 0) {
      const placeholders = legacyHitNumericIds.map(() => '?').join(', ')
      const rowsResult = await client.execute({
        sql: `SELECT id, embedding FROM embeddings WHERE id IN (${placeholders})`,
        args: legacyHitNumericIds as InValue[]
      })
      if (Atomics.load(cancelled, 0)) return []
      for (const row of rowsResult.rows) {
        const candidate = readStoredVector(row.embedding, entry.dims)
        if (!candidate) continue
        const refined = computeCosineSimilarity(vector, queryNorm, candidate)
        if (Number.isFinite(refined)) {
          refinedScoresById.set(String(row.id), refined)
        }
      }
    }

    const bestByFile = new Map<string, SearchIndexSemanticMatch>()
    for (const hit of result.items) {
      const score = refinedScoresById.get(hit.id) ?? hit.score
      if (!Number.isFinite(score) || score <= SEMANTIC_MIN_SCORE) continue
      const existing = bestByFile.get(hit.sourceId)
      if (existing && score <= existing.score) continue
      bestByFile.set(hit.sourceId, {
        sourceId: hit.sourceId,
        score,
        contentHash: typeof hit.contentHash === 'string' ? hit.contentHash : null
      })
    }

    return [...bestByFile.values()].sort((left, right) => right.score - left.score).slice(0, limit)
  }

  private insertIntoCache(cacheKey: string, entry: CachedVectorStoreEntry): void {
    if (this.cache.has(cacheKey)) {
      this.evictKey(cacheKey)
    }
    this.cache.set(cacheKey, entry)
    this.totalCachedBytes += entry.estimatedBytes
    while (
      this.cache.size > this.maxCachedStores ||
      (this.cache.size > 1 && this.totalCachedBytes > this.maxNativeBytes)
    ) {
      const oldestKey = this.cache.keys().next().value
      if (oldestKey === undefined) break
      this.evictKey(oldestKey)
    }
  }

  private evictKey(cacheKey: string): void {
    const existing = this.cache.get(cacheKey)
    if (!existing) return
    this.cache.delete(cacheKey)
    this.totalCachedBytes = Math.max(0, this.totalCachedBytes - existing.estimatedBytes)
    try {
      existing.store.clear()
    } catch {
      // Ignore native cleanup errors during eviction.
    }
  }
}
