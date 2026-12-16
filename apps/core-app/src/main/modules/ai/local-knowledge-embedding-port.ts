import { LOCAL_EMBEDDING_MODEL_KEY } from './local-embedding-model'
import { runWithEmbeddingPriority } from './local-embedding-queue'
import { getLocalEmbeddingRuntime, type LocalEmbeddingRuntime } from './local-embedding-runtime'

/** Distinct `embeddings.source_type` namespace so knowledge chunk vectors never collide with file vectors. */
export const KNOWLEDGE_EMBEDDING_SOURCE_TYPE = 'knowledge_chunk'

/** Default character bound per embedding request (well inside local-embedding-runtime's 32,000 char ceiling). */
export const DEFAULT_KNOWLEDGE_EMBEDDING_MAX_CHARS = 8_000
export const HARD_KNOWLEDGE_EMBEDDING_MAX_CHARS = 32_000

/** Minimum cosine similarity required for a semantic hit to enter hybrid fusion. */
export const MIN_KNOWLEDGE_SEMANTIC_SIMILARITY = 0.2

/** Standard Reciprocal Rank Fusion smoothing constant. */
export const HYBRID_RRF_K = 60

export type KnowledgeEmbeddingPurpose = 'document' | 'query'

export interface KnowledgeEmbeddingRequestOptions {
  readonly purpose?: KnowledgeEmbeddingPurpose
  readonly signal?: AbortSignal
}

export interface RawKnowledgeEmbeddingResult {
  readonly vector: ArrayLike<number>
  readonly model: string
  readonly space?: string
}

export interface KnowledgeEmbeddingResult {
  /** L2-normalized finite float32 vector. */
  readonly vector: Float32Array
  /** Exact model identifier (e.g. LOCAL_EMBEDDING_MODEL_KEY). */
  readonly model: string
  /** Canonical vector space key (model + dimension boundary) stored in `embeddings.model`. */
  readonly space: string
  /** Vector dimension (`vector.length`). */
  readonly dimension: number
}

export interface KnowledgeEmbeddingPort {
  /**
   * Synchronous readiness probe.
   * Must never spawn a helper process, hash weights, download assets, or call a remote provider.
   */
  isAvailable(): boolean
  /** Optional synchronous active vector space key when known. */
  getSpaceKey?(): string | null
  /** Generates an embedding vector for a knowledge chunk or search query. */
  embed(
    text: string,
    options?: KnowledgeEmbeddingRequestOptions
  ): Promise<RawKnowledgeEmbeddingResult>
  /** Optional batched embedding generation for multi-chunk indexing. */
  embedBatch?(
    texts: readonly string[],
    options?: KnowledgeEmbeddingRequestOptions
  ): Promise<RawKnowledgeEmbeddingResult[]>
}

export interface LocalRuntimeKnowledgeEmbeddingPortOptions {
  readonly getRuntime?: () => Pick<LocalEmbeddingRuntime, 'isReady' | 'generate'> &
    Partial<Pick<LocalEmbeddingRuntime, 'generateBatch'>>
  /**
   * Optional host-governed local embedding invoker (for example `tuffIntelligence.embedding.generate`
   * with `metadata: { localEmbeddingRuntime: 'llama.cpp' }`). Must never fall back to cloud providers.
   */
  readonly invokeLocalEmbedding?: (
    text: string,
    signal?: AbortSignal
  ) => Promise<{ vector: ArrayLike<number>; model: string }>
  readonly maxInputChars?: number
}

export interface HybridFtsCandidate<T> {
  readonly id: string
  readonly item: T
  readonly score: number
  readonly updatedAt: number
}

export interface HybridSemanticCandidate<T> {
  readonly id: string
  readonly item: T
  readonly cosine: number
  readonly updatedAt: number
}

export interface FusedHybridCandidate<T> {
  readonly id: string
  readonly item: T
  readonly score: number
  readonly ftsRank: number | null
  readonly semanticRank: number | null
  readonly cosine: number | null
  readonly updatedAt: number
}

/**
 * Validates and L2-normalizes a vector into float32 precision.
 * Returns `null` for empty, zero-norm, or non-finite vectors.
 */
export function normalizeEmbeddingVector(raw: ArrayLike<number>): Float32Array | null {
  const length = raw?.length ?? 0
  if (!Number.isSafeInteger(length) || length <= 0) return null

  let normSquared = 0
  for (let index = 0; index < length; index += 1) {
    const value = raw[index]
    if (typeof value !== 'number' || !Number.isFinite(value)) return null
    normSquared += value * value
  }
  if (!Number.isFinite(normSquared) || normSquared <= 0) return null

  const norm = Math.sqrt(normSquared)
  if (!Number.isFinite(norm) || norm <= 0) return null

  const normalized = new Float32Array(length)
  let floatNormSquared = 0
  for (let index = 0; index < length; index += 1) {
    const unit = raw[index]! / norm
    if (!Number.isFinite(unit)) return null
    normalized[index] = unit
    floatNormSquared += normalized[index]! * normalized[index]!
  }
  if (!Number.isFinite(floatNormSquared) || floatNormSquared <= 0) return null
  return normalized
}

/**
 * Builds a canonical vector space identifier combining model identity and dimension
 * so vectors from mismatched models or dimensions can never be scored against each other.
 */
export function resolveEmbeddingSpaceKey(
  model: string,
  dimension: number,
  explicitSpace?: string
): string {
  const normalizedSpace = explicitSpace?.trim()
  if (normalizedSpace) return normalizedSpace

  const normalizedModel = model.trim()
  if (!normalizedModel) {
    throw new Error('INVALID_KNOWLEDGE_EMBEDDING_MODEL')
  }
  if (!Number.isSafeInteger(dimension) || dimension <= 0) {
    throw new Error('INVALID_KNOWLEDGE_EMBEDDING_DIMENSION')
  }

  const dimSuffixPattern = new RegExp(`(?:/|:|::)dim${dimension}$`)
  return dimSuffixPattern.test(normalizedModel)
    ? normalizedModel
    : `${normalizedModel}::dim${dimension}`
}

/** Validates and normalizes an embedding port response into a unit float32 vector + space metadata. */
export function normalizeEmbeddingResult(
  raw: RawKnowledgeEmbeddingResult
): KnowledgeEmbeddingResult {
  const model = typeof raw?.model === 'string' ? raw.model.trim() : ''
  if (!model) {
    throw new Error('INVALID_KNOWLEDGE_EMBEDDING_MODEL')
  }
  const vector = normalizeEmbeddingVector(raw.vector)
  if (!vector) {
    throw new Error('INVALID_KNOWLEDGE_EMBEDDING_VECTOR')
  }
  const space = resolveEmbeddingSpaceKey(model, vector.length, raw.space)
  return {
    vector,
    model,
    space,
    dimension: vector.length
  }
}

/**
 * Computes cosine similarity in `[-1, 1]` between two equal-length finite vectors.
 * Returns `NaN` if dimensions mismatch, vectors are empty, or norms are non-positive/non-finite.
 */
export function cosineSimilarity(left: ArrayLike<number>, right: ArrayLike<number>): number {
  if (left.length === 0 || left.length !== right.length) return Number.NaN

  let dot = 0
  let leftNormSq = 0
  let rightNormSq = 0
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!
    const b = right[index]!
    if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN
    dot += a * b
    leftNormSq += a * a
    rightNormSq += b * b
  }
  const denom = Math.sqrt(leftNormSq) * Math.sqrt(rightNormSq)
  if (!Number.isFinite(denom) || denom <= 0) return Number.NaN

  const score = dot / denom
  if (!Number.isFinite(score)) return Number.NaN
  return Math.min(1, Math.max(-1, score))
}

/**
 * Fuses FTS5 and semantic candidate lists using Reciprocal Rank Fusion blended with
 * bounded cosine similarity, producing deterministic scores strictly in `(0, 1]`.
 *
 * Weights (0.45 * normFts + 0.40 * normSemantic + 0.15 * clamp01(cosine)) satisfy:
 * - Dual lexical+semantic matches always rank highest (~0.85–1.0).
 * - Strong semantic-only hits (cosine > 0.333) lift above unrelated FTS-only hits (0.45).
 * - Borderline weak semantic-only hits (0.2 < cosine <= 0.333) stay below exact FTS #1.
 */
export function fuseHybridCandidates<T>(
  ftsCandidates: readonly HybridFtsCandidate<T>[],
  semanticCandidates: readonly HybridSemanticCandidate<T>[],
  limit: number
): FusedHybridCandidate<T>[] {
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0
  if (safeLimit === 0) return []

  interface Entry {
    id: string
    item: T
    updatedAt: number
    ftsRank: number | null
    semanticRank: number | null
    cosine: number | null
  }

  const byId = new Map<string, Entry>()

  let ftsRank = 0
  for (const candidate of ftsCandidates) {
    if (byId.has(candidate.id)) continue
    ftsRank += 1
    byId.set(candidate.id, {
      id: candidate.id,
      item: candidate.item,
      updatedAt: candidate.updatedAt,
      ftsRank,
      semanticRank: null,
      cosine: null
    })
  }

  let semanticRank = 0
  for (const candidate of semanticCandidates) {
    if (!Number.isFinite(candidate.cosine)) continue
    const existing = byId.get(candidate.id)
    if (existing?.semanticRank !== null && existing?.semanticRank !== undefined) continue
    semanticRank += 1
    if (existing) {
      existing.semanticRank = semanticRank
      existing.cosine = candidate.cosine
    } else {
      byId.set(candidate.id, {
        id: candidate.id,
        item: candidate.item,
        updatedAt: candidate.updatedAt,
        ftsRank: null,
        semanticRank,
        cosine: candidate.cosine
      })
    }
  }

  const maxRrf = 1 / (HYBRID_RRF_K + 1)
  const fused: FusedHybridCandidate<T>[] = []

  for (const entry of byId.values()) {
    const normFts = entry.ftsRank !== null ? 1 / (HYBRID_RRF_K + entry.ftsRank) / maxRrf : 0
    const normSemantic =
      entry.semanticRank !== null ? 1 / (HYBRID_RRF_K + entry.semanticRank) / maxRrf : 0
    const boundedCosine =
      entry.cosine !== null && Number.isFinite(entry.cosine)
        ? Math.min(1, Math.max(0, entry.cosine))
        : 0
    const score = Math.min(
      1,
      Math.max(0, 0.45 * normFts + 0.4 * normSemantic + 0.15 * boundedCosine)
    )
    fused.push({
      id: entry.id,
      item: entry.item,
      score,
      ftsRank: entry.ftsRank,
      semanticRank: entry.semanticRank,
      cosine: entry.cosine,
      updatedAt: entry.updatedAt
    })
  }

  fused.sort(
    (left, right) =>
      right.score - left.score ||
      right.updatedAt - left.updatedAt ||
      left.id.localeCompare(right.id)
  )

  return fused.slice(0, safeLimit)
}

function normalizeMaxInputChars(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    return DEFAULT_KNOWLEDGE_EMBEDDING_MAX_CHARS
  }
  return Math.min(Math.floor(value), HARD_KNOWLEDGE_EMBEDDING_MAX_CHARS)
}

/**
 * Default host adapter backed by the local EmbeddingGemma 2 llama.cpp runtime.
 * Never calls any cloud provider implicitly and fails closed when local assets are absent.
 */
export function createLocalRuntimeKnowledgeEmbeddingPort(
  options: LocalRuntimeKnowledgeEmbeddingPortOptions = {}
): KnowledgeEmbeddingPort {
  const resolveRuntime = options.getRuntime ?? getLocalEmbeddingRuntime
  const maxInputChars = normalizeMaxInputChars(options.maxInputChars)

  const isAvailable = (): boolean => {
    try {
      return Boolean(resolveRuntime().isReady())
    } catch {
      return false
    }
  }

  return {
    isAvailable,
    getSpaceKey(): string | null {
      return isAvailable() ? LOCAL_EMBEDDING_MODEL_KEY : null
    },
    async embed(
      text: string,
      requestOptions: KnowledgeEmbeddingRequestOptions = {}
    ): Promise<KnowledgeEmbeddingResult> {
      if (!isAvailable()) {
        throw new Error('LOCAL_KNOWLEDGE_EMBEDDING_UNAVAILABLE')
      }
      const trimmed = String(text || '').trim()
      if (!trimmed) {
        throw new Error('LOCAL_KNOWLEDGE_EMBEDDING_EMPTY_TEXT')
      }

      const purpose = requestOptions.purpose ?? 'document'
      const priority = purpose === 'query' ? 'interactive' : 'background'
      // EmbeddingGemma's retrieval task prompt applies to queries, matching file semantic search.
      const prefix = purpose === 'query' ? 'task: search result | query: ' : ''
      const maxBodyChars = Math.max(1, maxInputChars - prefix.length)
      const promptInput = `${prefix}${trimmed.slice(0, maxBodyChars)}`

      const generated = await runWithEmbeddingPriority(priority, async () => {
        if (options.invokeLocalEmbedding) {
          return await options.invokeLocalEmbedding(promptInput, requestOptions.signal)
        }
        const raw = await resolveRuntime().generate(promptInput, requestOptions.signal)
        return { vector: raw.vector, model: raw.modelKey }
      })

      return normalizeEmbeddingResult({
        vector: generated.vector,
        model: generated.model || LOCAL_EMBEDDING_MODEL_KEY
      })
    },
    async embedBatch(
      texts: readonly string[],
      requestOptions: KnowledgeEmbeddingRequestOptions = {}
    ): Promise<KnowledgeEmbeddingResult[]> {
      if (!isAvailable()) {
        throw new Error('LOCAL_KNOWLEDGE_EMBEDDING_UNAVAILABLE')
      }
      if (texts.length === 0) return []
      const purpose = requestOptions.purpose ?? 'document'
      const priority = purpose === 'query' ? 'interactive' : 'background'
      const prefix = purpose === 'query' ? 'task: search result | query: ' : ''
      const maxBodyChars = Math.max(1, maxInputChars - prefix.length)
      const promptInputs = texts.map((text) => {
        const trimmed = String(text || '').trim()
        if (!trimmed) {
          throw new Error('LOCAL_KNOWLEDGE_EMBEDDING_EMPTY_TEXT')
        }
        return `${prefix}${trimmed.slice(0, maxBodyChars)}`
      })

      const runtime = resolveRuntime()
      if (!options.invokeLocalEmbedding && typeof runtime.generateBatch === 'function') {
        const batch = await runWithEmbeddingPriority(priority, async () =>
          runtime.generateBatch!(promptInputs, requestOptions.signal)
        )
        return batch.map((raw) =>
          normalizeEmbeddingResult({
            vector: raw.vectorFloat32 ?? raw.vector,
            model: raw.modelKey || LOCAL_EMBEDDING_MODEL_KEY
          })
        )
      }

      const results: KnowledgeEmbeddingResult[] = []
      for (const promptInput of promptInputs) {
        const generated = await runWithEmbeddingPriority(priority, async () => {
          if (options.invokeLocalEmbedding) {
            return await options.invokeLocalEmbedding(promptInput, requestOptions.signal)
          }
          const raw = await runtime.generate(promptInput, requestOptions.signal)
          return { vector: raw.vectorFloat32 ?? raw.vector, model: raw.modelKey }
        })
        results.push(
          normalizeEmbeddingResult({
            vector: generated.vector,
            model: generated.model || LOCAL_EMBEDDING_MODEL_KEY
          })
        )
      }
      return results
    }
  }
}
