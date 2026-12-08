import { createClient, type Client, type InValue } from '@libsql/client'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeVectorBlob } from '../../../../../../db/embedding-vector-codec'
import type {
  NativeVectorEntryInput,
  NativeVectorSearchHit,
  NativeVectorSearchOptions,
  NativeVectorStoreHandle
} from './native-index-extended-types'
import { NativeSemanticVectorCache } from './native-vector-search'

/**
 * In-memory f32 reference stand-in for Rust `NativeVectorStore` so SIMD cache coherence,
 * `PRAGMA data_version` invalidation, Float64 legacy-JSON refinement, and error fallback are
 * tested deterministically whether or not the native `.node` binary is built.
 */
function createMockNativeVectorStore(dims: number): NativeVectorStoreHandle {
  const entries = new Map<
    string,
    {
      id: string
      sourceId: string
      sourceType: string
      model: string
      contentHash: string | null
      vector: Float32Array
      norm: number
    }
  >()

  const upsertOne = (item: NativeVectorEntryInput): boolean => {
    const vec =
      item.vector instanceof Float32Array
        ? new Float32Array(item.vector)
        : Float32Array.from(item.vector)
    if (vec.length !== dims) return false
    let normSq = 0
    for (let i = 0; i < dims; i++) normSq += vec[i]! * vec[i]!
    const norm = Math.sqrt(normSq)
    if (!Number.isFinite(norm) || norm <= 0) return false
    entries.set(item.id, {
      id: item.id,
      sourceId: item.sourceId,
      sourceType: item.sourceType,
      model: item.model,
      contentHash: item.contentHash ?? null,
      vector: vec,
      norm
    })
    return true
  }

  return {
    upsert: upsertOne,
    upsertBatch: (items) => {
      let inserted = 0
      for (const item of items) {
        if (upsertOne(item)) inserted += 1
      }
      return inserted
    },
    removeById: (id) => entries.delete(id),
    removeBySourceId: (sourceId) => {
      let removed = 0
      for (const [id, entry] of entries) {
        if (entry.sourceId === sourceId) {
          entries.delete(id)
          removed += 1
        }
      }
      return removed
    },
    clear: () => entries.clear(),
    search: (queryVector, options: NativeVectorSearchOptions = {}) => {
      const q = queryVector instanceof Float32Array ? queryVector : Float32Array.from(queryVector)
      let qNormSq = 0
      for (let i = 0; i < dims; i++) qNormSq += q[i]! * q[i]!
      const qNorm = Math.sqrt(qNormSq)
      const minScore = options.minScore ?? -1
      const dedupe = options.dedupeBySourceId ?? true
      const bySource = new Map<string, NativeVectorSearchHit>()
      const rawHits: NativeVectorSearchHit[] = []

      for (const entry of entries.values()) {
        if (options.sourceType && entry.sourceType !== options.sourceType) continue
        if (options.model && entry.model !== options.model) continue
        let dot = 0
        for (let i = 0; i < dims; i++) dot += q[i]! * entry.vector[i]!
        // Deliberately compute f32-rounded score like SIMD f32 lanes in Rust.
        const score = Math.fround(dot / (qNorm * entry.norm))
        if (!Number.isFinite(score) || score < minScore) continue
        const hit: NativeVectorSearchHit = {
          id: entry.id,
          sourceId: entry.sourceId,
          sourceType: entry.sourceType,
          model: entry.model,
          contentHash: entry.contentHash,
          score
        }
        if (dedupe) {
          const prev = bySource.get(entry.sourceId)
          if (!prev || hit.score > prev.score) {
            bySource.set(entry.sourceId, hit)
          }
        } else {
          rawHits.push(hit)
        }
      }

      const items = (dedupe ? [...bySource.values()] : rawHits)
        .sort((a, b) => b.score - a.score)
        .slice(0, options.limit ?? 20)

      return {
        items,
        totalVectors: entries.size,
        evaluated: entries.size,
        durationMs: 0.05
      }
    },
    getStats: () => ({
      totalSlots: entries.size,
      activeCount: entries.size,
      dims,
      slabBytes: entries.size * dims * 4
    })
  }
}

describe('NativeSemanticVectorCache (SIMD VectorStore + PRAGMA data_version coherence)', () => {
  let tmpDir = ''
  let dbPath = ''
  let writer: Client | null = null
  let reader: Client | null = null

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-native-vector-search-'))
    dbPath = path.join(tmpDir, 'search-index.sqlite')
    writer = createClient({ url: `file:${dbPath}` })
    await writer.execute(`CREATE TABLE embeddings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      embedding TEXT NOT NULL,
      model TEXT NOT NULL,
      content_hash TEXT
    )`)
    reader = createClient({ url: `file:${dbPath}`, concurrency: 1 })
    await reader.execute('PRAGMA query_only = ON')
  })

  afterEach(async () => {
    reader?.close()
    writer?.close()
    reader = null
    writer = null
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  function createRequest(
    vector: number[],
    model: string,
    limit: number,
    cancelFlag = new SharedArrayBuffer(4)
  ) {
    return {
      type: 'semantic-search' as const,
      requestId: 'req-1',
      vector,
      model,
      limit,
      cancelFlag
    }
  }

  it('caches the native SIMD store across searches and invalidates automatically on cross-connection writes via PRAGMA data_version', async () => {
    const model = 'b1-simd/dim3'
    await writer!.batch(
      [
        ['file-a', 'file', encodeVectorBlob([0.9, 0.1, 0]), model, 'hash-a'],
        ['file-b', 'file', encodeVectorBlob([0.7, 0.7, 0]), model, 'hash-b'],
        ['file-foreign', 'note', encodeVectorBlob([1, 0, 0]), model, 'hash-foreign'],
        ['file-other-model', 'file', encodeVectorBlob([1, 0, 0]), 'other-model', 'hash-other']
      ].map((args) => ({
        sql: 'INSERT INTO embeddings (source_id, source_type, embedding, model, content_hash) VALUES (?, ?, ?, ?, ?)',
        args: args as InValue[]
      })),
      'write'
    )

    const cache = new NativeSemanticVectorCache({
      createVectorStore: (dims) => createMockNativeVectorStore(dims)
    })

    // 1. Cold query populates cache (1 rebuild, 0 hits).
    const first = await cache.rankSemanticFiles(reader!, createRequest([1, 0, 0], model, 5))
    expect(first.map((m) => m.sourceId)).toEqual(['file-a', 'file-b'])
    expect(cache.getStats()).toMatchObject({ rebuilds: 1, cacheHits: 0, jsFallbacks: 0 })

    // 2. Warm query hits cached SIMD store without rebuilding.
    const second = await cache.rankSemanticFiles(reader!, createRequest([1, 0, 0], model, 5))
    expect(second.map((m) => m.sourceId)).toEqual(['file-a', 'file-b'])
    expect(cache.getStats()).toMatchObject({ rebuilds: 1, cacheHits: 1, jsFallbacks: 0 })

    // 3. External writer inserts a better file & deletes file-b -> PRAGMA data_version bumps -> rebuilds cleanly.
    await writer!.batch(
      [
        {
          sql: 'INSERT INTO embeddings (source_id, source_type, embedding, model, content_hash) VALUES (?, ?, ?, ?, ?)',
          args: ['file-c', 'file', encodeVectorBlob([1, 0, 0]), model, 'hash-c'] as InValue[]
        },
        {
          sql: 'DELETE FROM embeddings WHERE source_id = ?',
          args: ['file-b']
        }
      ],
      'write'
    )

    const third = await cache.rankSemanticFiles(reader!, createRequest([1, 0, 0], model, 5))
    expect(third.map((m) => m.sourceId)).toEqual(['file-c', 'file-a'])
    expect(cache.getStats()).toMatchObject({ rebuilds: 2, cacheHits: 1, jsFallbacks: 0 })

    cache.clear()
    expect(cache.getStats().cachedKeys).toEqual([])
  })

  it('preserves exact B1 Float64 parity for legacy JSON vectors and skips malformed/zero/wrong-dim rows', async () => {
    const model = 'b1-parity/dim3'
    await writer!.batch(
      [
        ['bad-json', 'file', '{broken', model, 'bad'],
        ['zero', 'file', '[0,0,0]', model, 'zero'],
        ['wrong-dim', 'file', '[1,0]', model, 'short'],
        ['best', 'file', '[1,0,0]', model, 'best-win'],
        ['runner-up', 'file', '[0.8,0.6,0]', model, 'runner-up-hash'],
        ['third', 'file', '[0.6,0.8,0]', model, 'third-hash'],
        ['blob-match', 'file', encodeVectorBlob([0.5, 0.8660254, 0]), model, 'blob-hash']
      ].map((args) => ({
        sql: 'INSERT INTO embeddings (source_id, source_type, embedding, model, content_hash) VALUES (?, ?, ?, ?, ?)',
        args: args as InValue[]
      })),
      'write'
    )

    const cache = new NativeSemanticVectorCache({
      createVectorStore: (dims) => createMockNativeVectorStore(dims)
    })

    const matches = await cache.rankSemanticFiles(reader!, createRequest([1, 0, 0], model, 10))
    expect(matches.slice(0, 3)).toEqual([
      { sourceId: 'best', score: 1, contentHash: 'best-win' },
      { sourceId: 'runner-up', score: 0.8, contentHash: 'runner-up-hash' },
      { sourceId: 'third', score: 0.6, contentHash: 'third-hash' }
    ])
    expect(matches[3]?.sourceId).toBe('blob-match')
    expect(matches[3]?.score).toBeCloseTo(0.5, 4)
  })

  it('honors SharedArrayBuffer cancellation without caching a partial store', async () => {
    const model = 'cancel/dim3'
    await writer!.execute({
      sql: 'INSERT INTO embeddings (source_id, source_type, embedding, model, content_hash) VALUES (?, ?, ?, ?, ?)',
      args: ['file-1', 'file', encodeVectorBlob([1, 0, 0]), model, 'h1'] as InValue[]
    })

    const cancelFlag = new SharedArrayBuffer(4)
    Atomics.store(new Int32Array(cancelFlag), 0, 1)

    const cache = new NativeSemanticVectorCache({
      createVectorStore: (dims) => createMockNativeVectorStore(dims)
    })

    const cancelled = await cache.rankSemanticFiles(
      reader!,
      createRequest([1, 0, 0], model, 5, cancelFlag)
    )
    expect(cancelled).toEqual([])
    expect(cache.getStats().cachedKeys).toEqual([])
  })

  it('falls back seamlessly to the paged JS cosine loop when NativeVectorStore is absent or throws', async () => {
    const model = 'fallback/dim3'
    await writer!.batch(
      [
        ['best', 'file', '[1,0,0]', model, 'best-hash'],
        ['runner-up', 'file', '[0.8,0.6,0]', model, 'runner-hash']
      ].map((args) => ({
        sql: 'INSERT INTO embeddings (source_id, source_type, embedding, model, content_hash) VALUES (?, ?, ?, ?, ?)',
        args: args as InValue[]
      })),
      'write'
    )

    // 1. Absent factory (returns null).
    const nullCache = new NativeSemanticVectorCache({
      createVectorStore: () => null
    })
    await expect(
      nullCache.rankSemanticFiles(reader!, createRequest([1, 0, 0], model, 5))
    ).resolves.toEqual([
      { sourceId: 'best', score: 1, contentHash: 'best-hash' },
      { sourceId: 'runner-up', score: 0.8, contentHash: 'runner-hash' }
    ])
    expect(nullCache.getStats().jsFallbacks).toBe(1)

    // 2. Runtime throw inside native store.search() evicts broken store and falls back cleanly.
    const throwingStore = createMockNativeVectorStore(3)
    const searchSpy = vi.spyOn(throwingStore, 'search').mockImplementation(() => {
      throw new Error('simulated native SIMD error')
    })
    const errorCache = new NativeSemanticVectorCache({
      createVectorStore: () => throwingStore
    })
    await expect(
      errorCache.rankSemanticFiles(reader!, createRequest([1, 0, 0], model, 5))
    ).resolves.toEqual([
      { sourceId: 'best', score: 1, contentHash: 'best-hash' },
      { sourceId: 'runner-up', score: 0.8, contentHash: 'runner-hash' }
    ])
    expect(searchSpy).toHaveBeenCalledTimes(1)
    expect(errorCache.getStats().jsFallbacks).toBe(1)
    expect(errorCache.getStats().cachedKeys).toEqual([])
  })

  it('enforces maxNativeBytes budget and falls back to bounded paged JS scan when model exceeds cap', async () => {
    const model = 'over-budget/dim8'
    const rows: InValue[][] = []
    for (let i = 0; i < 16; i += 1) {
      const vec = [i === 0 ? 1 : 0.4, i === 0 ? 0 : 0.9, 0, 0, 0, 0, 0, 0]
      rows.push([`file-${i}`, 'file', encodeVectorBlob(vec), model, `h-${i}`])
    }
    await writer!.batch(
      rows.map((args) => ({
        sql: 'INSERT INTO embeddings (source_id, source_type, embedding, model, content_hash) VALUES (?, ?, ?, ?, ?)',
        args
      })),
      'write'
    )

    const createVectorStore = vi.fn((dims: number) => createMockNativeVectorStore(dims))
    // 16 vectors * (8*4 + 128) = 2560 bytes > 1024 byte cap.
    const cappedCache = new NativeSemanticVectorCache({
      createVectorStore,
      maxNativeBytes: 1024
    })

    const matches = await cappedCache.rankSemanticFiles(
      reader!,
      createRequest([1, 0, 0, 0, 0, 0, 0, 0], model, 3)
    )
    expect(matches[0]?.sourceId).toBe('file-0')
    expect(createVectorStore).not.toHaveBeenCalled()
    expect(cappedCache.getStats().jsFallbacks).toBe(1)
    expect(cappedCache.getStats().cachedKeys).toEqual([])
  })
})
