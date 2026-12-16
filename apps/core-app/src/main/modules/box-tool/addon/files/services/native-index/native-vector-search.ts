import type { Client, InValue } from '@libsql/client'
import type {
  SearchIndexReadWorkerSemanticMessage,
  SearchIndexSemanticMatch
} from '../../../../search-engine/workers/search-index-read-worker-types'
import type {
  ExtendedFileIndexModule,
  NativeCancelTokenHandle,
  NativeVectorEntryInput,
  NativeVectorIndexHandle,
  NativeVectorSearchOptions,
  NativeVectorSearchResult,
  NativeVectorStats,
  NativeVectorStoreHandle
} from './native-index-extended-types'
import { readStoredVector } from '../../../../../../db/embedding-vector-codec'

const SEMANTIC_SOURCE_TYPE = 'file'
const SEMANTIC_PAGE_SIZE = 512
const SEMANTIC_MIN_SCORE = 0.3
const LEGACY_JSON_MIN_SCORE_SLACK = 0.299
const LEGACY_JSON_CANDIDATE_BUFFER = 8
const MAX_CACHED_STORES = 2
const MAX_NATIVE_VECTOR_CACHE_BYTES = 256 * 1024 * 1024
const VECTOR_META_OVERHEAD_BYTES = 128

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44

/**
 * Zero-copy Float32Array view over an aligned little-endian SQLite BLOB embedding,
 * avoiding per-row heap allocation and DataView loops on both native-store hydration and JS fallback.
 * Falls back cleanly to `readStoredVector` for legacy JSON strings or unaligned byte buffers.
 */
function readStoredVectorZeroCopy(
  value: unknown,
  dimension: number
): Float32Array | ArrayLike<number> | null {
  if (IS_LITTLE_ENDIAN && typeof value !== 'string') {
    const expectedBytes = dimension * Float32Array.BYTES_PER_ELEMENT
    let buffer: ArrayBufferLike | null = null
    let byteOffset = 0
    let byteLength = 0
    if (value instanceof ArrayBuffer) {
      buffer = value
      byteLength = value.byteLength
    } else if (ArrayBuffer.isView(value)) {
      buffer = value.buffer
      byteOffset = value.byteOffset
      byteLength = value.byteLength
    }
    if (
      buffer &&
      byteLength === expectedBytes &&
      byteOffset % Float32Array.BYTES_PER_ELEMENT === 0
    ) {
      const view = new Float32Array(buffer, byteOffset, dimension)
      // Validate finiteness in a tight linear scan without copying.
      for (let i = 0; i < dimension; i++) {
        if (!Number.isFinite(view[i]!)) return null
      }
      return view
    }
  }
  return readStoredVector(value, dimension)
}

interface UnifiedNativeVectorEngine {
  upsertBatch: (items: NativeVectorEntryInput[]) => Promise<number> | number
  search: (
    queryVector: Float32Array | number[],
    options: NativeVectorSearchOptions,
    cancelToken?: NativeCancelTokenHandle | null
  ) => Promise<NativeVectorSearchResult> | NativeVectorSearchResult
  clear: () => void
  getStats?: () => NativeVectorStats
}

function adaptVectorIndexHandle(handle: NativeVectorIndexHandle): UnifiedNativeVectorEngine {
  return {
    upsertBatch: (items) => handle.upsertBatch(items),
    search: (queryVector, options, cancelToken) =>
      cancelToken
        ? handle.search(queryVector, options, cancelToken)
        : handle.search(queryVector, options),
    clear: () => handle.clear(),
    getStats: () => handle.getStats()
  }
}

function adaptVectorStoreHandle(handle: NativeVectorStoreHandle): UnifiedNativeVectorEngine {
  return {
    upsertBatch: (items) =>
      typeof handle.upsertBatchAsync === 'function'
        ? handle.upsertBatchAsync(items)
        : handle.upsertBatch(items),
    search: (queryVector, options, cancelToken) => {
      if (typeof handle.searchAsync === 'function') {
        return cancelToken
          ? handle.searchAsync(queryVector, options, cancelToken)
          : handle.searchAsync(queryVector, options)
      }
      return handle.search(queryVector, options)
    },
    clear: () => handle.clear(),
    getStats: typeof handle.getStats === 'function' ? () => handle.getStats() : undefined
  }
}

interface CachedVectorStoreEntry {
  store: UnifiedNativeVectorEngine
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

function safeGetOptionalExport<T>(mod: unknown, key: string): T | undefined {
  if (!mod || typeof mod !== 'object') return undefined
  try {
    if (!Object.prototype.hasOwnProperty.call(mod, key)) return undefined
    return (mod as Record<string, unknown>)[key] as T
  } catch {
    return undefined
  }
}

let cachedNativeModulePromise: Promise<ExtendedFileIndexModule | null> | null = null

async function loadNativeFileIndexModule(): Promise<ExtendedFileIndexModule | null> {
  if (!cachedNativeModulePromise) {
    cachedNativeModulePromise = (async () => {
      try {
        const mod =
          (await import('@talex-touch/tuff-native/file-index')) as unknown as ExtendedFileIndexModule & {
            default?: ExtendedFileIndexModule
          }
        const defaultExport = safeGetOptionalExport<ExtendedFileIndexModule>(mod, 'default')
        const resolved =
          typeof safeGetOptionalExport(mod, 'createNativeVectorIndex') === 'function' ||
          typeof safeGetOptionalExport(mod, 'createNativeVectorStore') === 'function'
            ? mod
            : typeof safeGetOptionalExport(defaultExport, 'createNativeVectorIndex') ===
                  'function' ||
                typeof safeGetOptionalExport(defaultExport, 'createNativeVectorStore') ===
                  'function'
              ? (defaultExport ?? null)
              : null
        return resolved
      } catch {
        return null
      }
    })()
  }
  return await cachedNativeModulePromise
}

async function defaultCreateNativeVectorEngine(
  dims: number
): Promise<UnifiedNativeVectorEngine | null> {
  const mod = await loadNativeFileIndexModule()
  if (!mod) return null
  try {
    const createVectorIndex = safeGetOptionalExport<
      ExtendedFileIndexModule['createNativeVectorIndex']
    >(mod, 'createNativeVectorIndex')
    if (typeof createVectorIndex === 'function') {
      const idx = createVectorIndex(dims)
      if (idx) return adaptVectorIndexHandle(idx)
    }
    const createVectorStore = safeGetOptionalExport<
      ExtendedFileIndexModule['createNativeVectorStore']
    >(mod, 'createNativeVectorStore')
    if (typeof createVectorStore === 'function') {
      const store = createVectorStore(dims)
      if (store) return adaptVectorStoreHandle(store)
    }
    return null
  } catch {
    return null
  }
}

function computeCosineSimilarityFast(
  query: Float32Array | readonly number[],
  queryNorm: number,
  candidate: ArrayLike<number>
): number {
  const len = query.length
  let dot0 = 0
  let dot1 = 0
  let dot2 = 0
  let dot3 = 0
  let norm0 = 0
  let norm1 = 0
  let norm2 = 0
  let norm3 = 0
  let index = 0
  const unrolledEnd = len - (len % 4)
  for (; index < unrolledEnd; index += 4) {
    const c0 = candidate[index]!
    const c1 = candidate[index + 1]!
    const c2 = candidate[index + 2]!
    const c3 = candidate[index + 3]!
    dot0 += query[index]! * c0
    dot1 += query[index + 1]! * c1
    dot2 += query[index + 2]! * c2
    dot3 += query[index + 3]! * c3
    norm0 += c0 * c0
    norm1 += c1 * c1
    norm2 += c2 * c2
    norm3 += c3 * c3
  }
  let dot = dot0 + dot1 + dot2 + dot3
  let norm = norm0 + norm1 + norm2 + norm3
  for (; index < len; index++) {
    const c = candidate[index]!
    dot += query[index]! * c
    norm += c * c
  }
  if (!Number.isFinite(norm) || norm <= 0) {
    return Number.NaN
  }
  return dot / (queryNorm * Math.sqrt(norm))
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
  const queryF32 = Float32Array.from(vector)
  const queryNorm = computeVectorNorm(queryF32)
  if (queryNorm <= 0) return []
  const bestByFile = new Map<string, SearchIndexSemanticMatch>()
  let cursor = 0
  for (;;) {
    if (Atomics.load(cancelled, 0)) return []
    const result = await client.execute({
      sql: 'SELECT id, source_id, embedding, content_hash FROM embeddings WHERE source_type = ? AND model = ? AND id > ? ORDER BY id LIMIT ?',
      args: [SEMANTIC_SOURCE_TYPE, model, cursor, SEMANTIC_PAGE_SIZE]
    })
    for (const row of result.rows) {
      if (Atomics.load(cancelled, 0)) return []
      cursor = Number(row.id)
      if (typeof row.source_id !== 'string') continue
      const candidate = readStoredVectorZeroCopy(row.embedding, vector.length)
      if (!candidate) continue
      const score = computeCosineSimilarityFast(queryF32, queryNorm, candidate)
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
  private readonly createEngine: (dims: number) => Promise<UnifiedNativeVectorEngine | null>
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
    this.createEngine = options.createVectorStore
      ? async (dims) => {
          const store = await options.createVectorStore!(dims)
          return store ? adaptVectorStoreHandle(store) : null
        }
      : defaultCreateNativeVectorEngine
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

    let store: UnifiedNativeVectorEngine | null = null
    try {
      store = await this.createEngine(dims)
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
          sql: 'SELECT id, source_id, embedding, content_hash FROM embeddings WHERE source_type = ? AND model = ? AND id > ? ORDER BY id LIMIT ?',
          args: [SEMANTIC_SOURCE_TYPE, model, cursor, SEMANTIC_PAGE_SIZE]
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
          const candidate = readStoredVectorZeroCopy(row.embedding, dims)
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
          await store.upsertBatch(batch)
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
    const mod = await loadNativeFileIndexModule()
    const createCancelToken = safeGetOptionalExport<
      ExtendedFileIndexModule['createNativeCancelToken']
    >(mod, 'createNativeCancelToken')
    const cancelToken: NativeCancelTokenHandle | null =
      typeof createCancelToken === 'function' ? createCancelToken() : null
    if (cancelToken && Atomics.load(cancelled, 0)) {
      cancelToken.cancel()
      return []
    }
    const result = await entry.store.search(
      queryF32,
      {
        limit: hasLegacyJson ? limit + LEGACY_JSON_CANDIDATE_BUFFER : limit,
        minScore: hasLegacyJson ? LEGACY_JSON_MIN_SCORE_SLACK : SEMANTIC_MIN_SCORE,
        sourceType: SEMANTIC_SOURCE_TYPE,
        model: entry.model,
        dedupeBySourceId: true
      },
      cancelToken
    )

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
