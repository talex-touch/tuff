import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EMBEDDING_MODEL, LOCAL_EMBEDDING_MODEL_KEY } from './local-embedding-model'
import { currentEmbeddingPriority, type EmbeddingPriority } from './local-embedding-queue'
import {
  cosineSimilarity,
  createLocalRuntimeKnowledgeEmbeddingPort,
  fuseHybridCandidates,
  normalizeEmbeddingResult,
  normalizeEmbeddingVector,
  resolveEmbeddingSpaceKey
} from './local-knowledge-embedding-port'

describe('local-knowledge-embedding-port L1 helpers', () => {
  it('L2-normalizes valid vectors into Float32Array and rejects degenerate inputs', () => {
    const unit = normalizeEmbeddingVector([3, 4, 0])
    expect(unit).toBeInstanceOf(Float32Array)
    expect(unit?.length).toBe(3)
    expect(unit?.[0]).toBeCloseTo(0.6, 5)
    expect(unit?.[1]).toBeCloseTo(0.8, 5)
    expect(unit?.[2]).toBe(0)

    expect(normalizeEmbeddingVector([])).toBeNull()
    expect(normalizeEmbeddingVector([0, 0, 0])).toBeNull()
    expect(normalizeEmbeddingVector([1, Number.NaN, 0])).toBeNull()
    expect(normalizeEmbeddingVector([1, Number.POSITIVE_INFINITY])).toBeNull()
  })

  it('builds canonical model space keys preserving pinned dim suffix and isolating mismatched dims', () => {
    expect(resolveEmbeddingSpaceKey(LOCAL_EMBEDDING_MODEL_KEY, 768)).toBe(LOCAL_EMBEDDING_MODEL_KEY)
    expect(resolveEmbeddingSpaceKey('custom-model', 384)).toBe('custom-model::dim384')
    expect(resolveEmbeddingSpaceKey('custom-model', 768)).toBe('custom-model::dim768')
    expect(resolveEmbeddingSpaceKey('custom-model', 384, 'explicit-space')).toBe('explicit-space')
  })

  it('computes bounded cosine similarity and rejects mismatched or non-finite vectors', () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBeCloseTo(1, 6)
    expect(cosineSimilarity([1, 0, 0], [0, 1, 0])).toBeCloseTo(0, 6)
    expect(cosineSimilarity([1, 0, 0], [-1, 0, 0])).toBeCloseTo(-1, 6)
    expect(Number.isNaN(cosineSimilarity([1, 0], [1, 0, 0]))).toBe(true)
    expect(Number.isNaN(cosineSimilarity([0, 0], [1, 0]))).toBe(true)
    expect(Number.isNaN(cosineSimilarity([Number.NaN, 1], [1, 0]))).toBe(true)
  })

  it('fuses hybrid candidates with bounded scores: dual > strong semantic > FTS-only > weak semantic', () => {
    const fused = fuseHybridCandidates(
      [
        { id: 'fts-only', item: 'fts-only', score: 10, updatedAt: 100 },
        { id: 'dual', item: 'dual', score: 8, updatedAt: 100 }
      ],
      [
        { id: 'strong-semantic', item: 'strong-semantic', cosine: 0.92, updatedAt: 100 },
        { id: 'dual', item: 'dual', cosine: 0.85, updatedAt: 100 },
        { id: 'weak-semantic', item: 'weak-semantic', cosine: 0.22, updatedAt: 100 }
      ],
      10
    )

    expect(fused.map((entry) => entry.id)).toEqual([
      'dual',
      'strong-semantic',
      'fts-only',
      'weak-semantic'
    ])
    for (const entry of fused) {
      expect(entry.score).toBeGreaterThan(0)
      expect(entry.score).toBeLessThanOrEqual(1)
    }
  })

  it('normalizes raw embedding responses and rejects invalid model or vector payloads', () => {
    const ok = normalizeEmbeddingResult({ vector: [0, 5], model: 'm1' })
    expect(ok.dimension).toBe(2)
    expect(ok.space).toBe('m1::dim2')
    expect(ok.vector[1]).toBeCloseTo(1, 6)

    expect(() => normalizeEmbeddingResult({ vector: [1, 0], model: '   ' })).toThrow(
      'INVALID_KNOWLEDGE_EMBEDDING_MODEL'
    )
    expect(() => normalizeEmbeddingResult({ vector: [0, 0], model: 'm1' })).toThrow(
      'INVALID_KNOWLEDGE_EMBEDDING_VECTOR'
    )
  })
})

describe('createLocalRuntimeKnowledgeEmbeddingPort', () => {
  it('fails closed without invoking runtime or fallback when local runtime is not ready', async () => {
    const generate = vi.fn(async () => ({ vector: [1, 0], modelKey: LOCAL_EMBEDDING_MODEL_KEY }))
    const invokeLocalEmbedding = vi.fn(async () => ({
      vector: [1, 0],
      model: LOCAL_EMBEDDING_MODEL_KEY
    }))
    const port = createLocalRuntimeKnowledgeEmbeddingPort({
      getRuntime: () => ({ isReady: () => false, generate }),
      invokeLocalEmbedding
    })

    expect(port.isAvailable()).toBe(false)
    expect(port.getSpaceKey?.()).toBeNull()
    await expect(port.embed('hello world', { purpose: 'query' })).rejects.toThrow(
      'LOCAL_KNOWLEDGE_EMBEDDING_UNAVAILABLE'
    )
    expect(generate).not.toHaveBeenCalled()
    expect(invokeLocalEmbedding).not.toHaveBeenCalled()
  })

  it('routes query vs document embeddings with proper priority lane, query prompt, and unit float32 normalization', async () => {
    const observed: Array<{ text: string; priority: EmbeddingPriority }> = []
    const invokeLocalEmbedding = vi.fn(async (text: string) => {
      observed.push({ text, priority: currentEmbeddingPriority() })
      return { vector: [3, 4], model: LOCAL_EMBEDDING_MODEL_KEY }
    })

    const port = createLocalRuntimeKnowledgeEmbeddingPort({
      getRuntime: () => ({
        isReady: () => true,
        generate: vi.fn()
      }),
      invokeLocalEmbedding,
      maxInputChars: 48
    })

    expect(port.isAvailable()).toBe(true)
    expect(port.getSpaceKey?.()).toBe(LOCAL_EMBEDDING_MODEL_KEY)

    const docRes = await port.embed('document content body', { purpose: 'document' })
    expect(docRes.vector).toBeInstanceOf(Float32Array)
    expect(docRes.vector[0]).toBeCloseTo(0.6, 5)
    expect(docRes.vector[1]).toBeCloseTo(0.8, 5)
    expect(docRes.model).toBe(LOCAL_EMBEDDING_MODEL_KEY)

    const queryRes = await port.embed('a'.repeat(100), { purpose: 'query' })
    expect(queryRes.vector).toBeInstanceOf(Float32Array)
    expect(observed[0]).toEqual({ text: 'document content body', priority: 'background' })
    expect(observed[1]?.priority).toBe('interactive')
    expect(observed[1]?.text.startsWith('task: search result | query: ')).toBe(true)
    expect(observed[1]?.text.length).toBeLessThanOrEqual(48)
  })

  it('uses runtime.generate directly when invokeLocalEmbedding is omitted and rejects blank text', async () => {
    const controller = new AbortController()
    const vec768 = new Array<number>(LOCAL_EMBEDDING_MODEL.dimension).fill(0)
    vec768[1] = 2
    const generate = vi.fn(async (_text: string, _signal?: AbortSignal) => ({
      vector: vec768,
      modelKey: LOCAL_EMBEDDING_MODEL_KEY
    }))
    const port = createLocalRuntimeKnowledgeEmbeddingPort({
      getRuntime: () => ({ isReady: () => true, generate })
    })

    const result = await port.embed('local note', {
      purpose: 'document',
      signal: controller.signal
    })
    expect(generate).toHaveBeenCalledWith('local note', controller.signal)
    expect(result.vector[1]).toBeCloseTo(1, 5)
    expect(result.space).toBe(LOCAL_EMBEDDING_MODEL_KEY)

    await expect(port.embed('   ')).rejects.toThrow('LOCAL_KNOWLEDGE_EMBEDDING_EMPTY_TEXT')
  })
})
