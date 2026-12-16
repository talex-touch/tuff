import type { Client, InValue } from '@libsql/client'
import type {
  BuildContextInput,
  BuildContextResult,
  IndexChunkInput,
  IndexChunkResult,
  IndexDocumentInput,
  IndexDocumentResult,
  KnowledgeChunk,
  KnowledgeDocument,
  KnowledgeSearchHit,
  KnowledgeSearchInput,
  KnowledgeSearchResult,
  KnowledgeSourceType
} from '@talex-touch/utils/types/intelligence'
import crypto from 'node:crypto'
import { scheduleDbWrite } from '../../db/db-write'
import { encodeVectorBlob, readStoredVector } from '../../db/embedding-vector-codec'
import { withSqliteRetry } from '../../db/sqlite-retry'
import { createLogger } from '../../utils/logger'
import { databaseModule } from '../database'
import { estimateContextTokens, normalizeContextTokenBudget } from './intelligence-token-estimate'
import {
  cosineSimilarity,
  fuseHybridCandidates,
  KNOWLEDGE_EMBEDDING_SOURCE_TYPE,
  MIN_KNOWLEDGE_SEMANTIC_SIMILARITY,
  normalizeEmbeddingResult,
  type HybridFtsCandidate,
  type HybridSemanticCandidate,
  type KnowledgeEmbeddingPort,
  type KnowledgeEmbeddingResult
} from './local-knowledge-embedding-port'
import { chunkLocalKnowledgeText } from './local-knowledge-ingestion'

const log = createLogger('IntelligenceKnowledge')
const DEFAULT_CHUNK_SIZE = 1_600
const DEFAULT_SEARCH_LIMIT = 8
const DEFAULT_CONTEXT_MAX_CHUNKS = 8
const SEMANTIC_SCAN_PAGE_SIZE = 256
const MAX_SEMANTIC_SCAN_PAGES = 40
const QUERY_EMBEDDING_CACHE_MAX_ENTRIES = 256
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04

export interface KnowledgeEmbeddingStatus {
  readonly status: 'indexed' | 'degraded'
  readonly indexedCount: number
  readonly totalCount: number
  readonly model?: string
  readonly space?: string
  readonly degradedReason?: string
}

export interface LocalIndexDocumentInput extends IndexDocumentInput {
  readonly chunkOverlap?: number
  readonly precomputedChunks?: readonly string[]
}

export interface LocalIndexDocumentResult extends IndexDocumentResult {
  readonly status: 'ok' | 'degraded'
  readonly degradedReason?: string
  readonly embeddingStatus: KnowledgeEmbeddingStatus
}

export interface LocalIndexChunkResult extends IndexChunkResult {
  readonly status: 'ok' | 'degraded'
  readonly degradedReason?: string
  readonly embeddingStatus: KnowledgeEmbeddingStatus
}

export interface LocalKnowledgeEngineOptions {
  readonly getClient?: () => Client | null
  readonly withDbWrite?: <T>(label: string, operation: () => Promise<T>) => Promise<T>
  readonly embeddingPort?: KnowledgeEmbeddingPort | null
}

interface KnowledgeRow {
  chunk_id: string
  document_id: string
  chunk_index: number
  content: string
  chunk_hash: string
  token_estimate: number
  chunk_metadata: string | null
  chunk_created_at: number
  chunk_updated_at: number
  source_type: KnowledgeSourceType
  source_uri: string | null
  title: string
  document_hash: string
  permission_scope: string
  document_metadata: string | null
  document_created_at: number
  document_updated_at: number
  score: number
}

interface LeanSemanticRow {
  embedding_row_id: number | bigint
  chunk_id: string
  embedding: unknown
  embedding_content_hash: string | null
  chunk_hash: string
  chunk_updated_at: number
  chunk_metadata?: string | null
  document_metadata?: string | null
}

interface LightweightSemanticHit {
  readonly chunkId: string
  readonly cosine: number
  readonly updatedAt: number
}

/**
 * Computes cosine similarity between an already L2-normalized float32 query vector and a stored
 * SQLite vector payload with zero per-row allocations on aligned little-endian Float32 BLOBs.
 */
function scoreStoredVectorAgainstUnitQuery(
  unitQuery: Float32Array,
  rawStored: unknown
): number {
  const dimension = unitQuery.length
  if (IS_LITTLE_ENDIAN && typeof rawStored !== 'string') {
    const bytes =
      rawStored instanceof ArrayBuffer
        ? new Uint8Array(rawStored)
        : ArrayBuffer.isView(rawStored)
          ? new Uint8Array(rawStored.buffer, rawStored.byteOffset, rawStored.byteLength)
          : null
    if (
      bytes &&
      bytes.byteLength === dimension * Float32Array.BYTES_PER_ELEMENT &&
      bytes.byteOffset % Float32Array.BYTES_PER_ELEMENT === 0
    ) {
      const vec = new Float32Array(bytes.buffer, bytes.byteOffset, dimension)
      let dot = 0
      let normSq = 0
      for (let index = 0; index < dimension; index += 1) {
        const value = vec[index]!
        dot += unitQuery[index]! * value
        normSq += value * value
      }
      if (!Number.isFinite(dot) || !Number.isFinite(normSq) || normSq <= 0) {
        return Number.NaN
      }
      const score = dot / Math.sqrt(normSq)
      return Number.isFinite(score) ? Math.min(1, Math.max(-1, score)) : Number.NaN
    }
  }

  const storedVector = readStoredVector(rawStored, dimension)
  if (!storedVector) return Number.NaN
  return cosineSimilarity(unitQuery, storedVector)
}

interface GeneratedChunkEmbedding {
  readonly chunk: KnowledgeChunk
  readonly embedding: KnowledgeEmbeddingResult
}

function stableId(prefix: string, value: string): string {
  return `${prefix}_${crypto.createHash('sha256').update(value).digest('hex').slice(0, 20)}`
}

function hashContent(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex')
}

function parseJsonRecord(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function stringifyJson(value: Record<string, unknown> | undefined): string | null {
  if (!value || Object.keys(value).length === 0) return null
  return JSON.stringify(value)
}

function chunkText(content: string, chunkSize: number): string[] {
  const normalized = content.trim()
  if (!normalized) return []

  const paragraphs = normalized.split(/\n{2,}/)
  const chunks: string[] = []
  let current = ''

  for (const paragraph of paragraphs) {
    const next = current ? `${current}\n\n${paragraph}` : paragraph
    if (next.length <= chunkSize) {
      current = next
      continue
    }
    if (current) chunks.push(current)
    if (paragraph.length <= chunkSize) {
      current = paragraph
      continue
    }
    for (let index = 0; index < paragraph.length; index += chunkSize) {
      chunks.push(paragraph.slice(index, index + chunkSize))
    }
    current = ''
  }

  if (current) chunks.push(current)
  return chunks
}

function normalizeLimit(limit: number | undefined, fallback: number): number {
  if (!Number.isFinite(limit)) return fallback
  return Math.min(Math.max(Math.floor(Number(limit)), 1), 50)
}

function normalizeSourceTypes(
  sourceType: KnowledgeSearchInput['sourceType']
): KnowledgeSourceType[] {
  if (!sourceType) return []
  return Array.isArray(sourceType) ? sourceType : [sourceType]
}

function normalizeScopes(permissionScope: KnowledgeSearchInput['permissionScope']): string[] {
  if (!permissionScope) return []
  return Array.isArray(permissionScope) ? permissionScope : [permissionScope]
}

function buildFtsQuery(query: string): string {
  const terms = query.trim().match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []
  return terms.map((term) => `"${term}"*`).join(' OR ')
}

function rowToHit(row: Omit<KnowledgeRow, 'score'> & { score?: number }): KnowledgeSearchHit {
  const document: KnowledgeDocument = {
    id: row.document_id,
    sourceType: row.source_type,
    sourceUri: row.source_uri ?? undefined,
    title: row.title,
    contentHash: row.document_hash,
    permissionScope: row.permission_scope,
    metadata: parseJsonRecord(row.document_metadata),
    createdAt: row.document_created_at,
    updatedAt: row.document_updated_at
  }
  const chunk: KnowledgeChunk = {
    id: row.chunk_id,
    documentId: row.document_id,
    chunkIndex: row.chunk_index,
    content: row.content,
    contentHash: row.chunk_hash,
    tokenEstimate: Math.max(Number(row.token_estimate) || 0, estimateContextTokens(row.content)),
    metadata: parseJsonRecord(row.chunk_metadata),
    createdAt: row.chunk_created_at,
    updatedAt: row.chunk_updated_at
  }
  return {
    document,
    chunk,
    score: Number(row.score || 0),
    citation: {
      documentId: document.id,
      chunkId: chunk.id,
      title: document.title,
      sourceUri: document.sourceUri,
      sourceType: document.sourceType,
      updatedAt: document.updatedAt
    }
  }
}

function metadataValueMatches(actual: unknown, expected: string | number | boolean): boolean {
  if (Array.isArray(actual)) {
    return actual.some((item) => metadataValueMatches(item, expected))
  }

  return (
    (typeof actual === 'string' || typeof actual === 'number' || typeof actual === 'boolean') &&
    actual === expected
  )
}

function readMetadataValue(metadata: Record<string, unknown>, key: string): unknown {
  if (Object.prototype.hasOwnProperty.call(metadata, key)) {
    return metadata[key]
  }

  const parts = key.split('.').filter(Boolean)
  if (parts.length <= 1) {
    return undefined
  }

  let current: unknown = metadata
  for (const part of parts) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) {
      return undefined
    }
    current = (current as Record<string, unknown>)[part]
  }

  return current
}

function matchesMetadataFilters(
  row: Pick<KnowledgeRow, 'document_metadata' | 'chunk_metadata'>,
  metadata?: Record<string, string | number | boolean>
): boolean {
  const entries = Object.entries(metadata ?? {})
  if (entries.length === 0) return true

  const documentMetadata = parseJsonRecord(row.document_metadata)
  const chunkMetadata = parseJsonRecord(row.chunk_metadata)
  return entries.every(
    ([key, expected]) =>
      metadataValueMatches(readMetadataValue(chunkMetadata, key), expected) ||
      metadataValueMatches(readMetadataValue(documentMetadata, key), expected)
  )
}

function buildSharedDocumentFilters(input: KnowledgeSearchInput): {
  clause: string
  args: InValue[]
} {
  const sourceTypes = normalizeSourceTypes(input.sourceType)
  const scopes = normalizeScopes(input.permissionScope)
  const filters: string[] = []
  const args: InValue[] = []

  if (sourceTypes.length > 0) {
    filters.push(`d.source_type IN (${sourceTypes.map(() => '?').join(', ')})`)
    args.push(...sourceTypes)
  }
  if (scopes.length > 0) {
    filters.push(`d.permission_scope IN (${scopes.map(() => '?').join(', ')})`)
    args.push(...scopes)
  }
  if (typeof input.timeRange?.from === 'number' && Number.isFinite(input.timeRange.from)) {
    filters.push('d.updated_at >= ?')
    args.push(input.timeRange.from)
  }
  if (typeof input.timeRange?.to === 'number' && Number.isFinite(input.timeRange.to)) {
    filters.push('d.updated_at <= ?')
    args.push(input.timeRange.to)
  }

  return {
    clause: filters.length > 0 ? `AND ${filters.join(' AND ')}` : '',
    args
  }
}

function safeIsPortAvailable(port: KnowledgeEmbeddingPort | null): boolean {
  if (!port) return false
  try {
    return Boolean(port.isAvailable())
  } catch {
    return false
  }
}

function isMissingEmbeddingsTableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /no such table:\s*["'`]?embeddings["'`]?/i.test(message)
}

function buildChunkEmbeddingText(title: string | undefined, content: string): string {
  const trimmedTitle = title?.trim()
  return trimmedTitle ? `${trimmedTitle}\n\n${content}` : content
}

export class LocalKnowledgeEngine {
  private readonly resolveClient: () => Client | null
  private readonly runDbWrite: <T>(label: string, operation: () => Promise<T>) => Promise<T>
  private embeddingPort: KnowledgeEmbeddingPort | null
  private readonly queryEmbeddingCache = new Map<string, KnowledgeEmbeddingResult>()

  constructor(options: LocalKnowledgeEngineOptions = {}) {
    this.resolveClient = options.getClient ?? (() => databaseModule.getClient())
    this.runDbWrite =
      options.withDbWrite ??
      ((label, operation) =>
        scheduleDbWrite(label, operation, {
          priority: 'background',
          maxQueueWaitMs: 8_000
        }))
    this.embeddingPort = options.embeddingPort ?? null
  }

  setEmbeddingPort(port: KnowledgeEmbeddingPort | null): void {
    this.embeddingPort = port
    this.queryEmbeddingCache.clear()
  }

  getEmbeddingPort(): KnowledgeEmbeddingPort | null {
    return this.embeddingPort
  }

  private getQueryCacheKey(port: KnowledgeEmbeddingPort, query: string): string {
    let spaceKey = 'default'
    try {
      const resolved = port.getSpaceKey?.()
      if (resolved) spaceKey = resolved
    } catch {
      // Keep default cache namespace when port cannot synchronously disclose its space.
    }
    return `${spaceKey}\0${query}`
  }

  private async resolveQueryEmbedding(
    port: KnowledgeEmbeddingPort,
    query: string
  ): Promise<KnowledgeEmbeddingResult> {
    const cacheKey = this.getQueryCacheKey(port, query)
    const cached = this.queryEmbeddingCache.get(cacheKey)
    if (cached) {
      this.queryEmbeddingCache.delete(cacheKey)
      this.queryEmbeddingCache.set(cacheKey, cached)
      return cached
    }
    const raw = await port.embed(query, { purpose: 'query' })
    const normalized = normalizeEmbeddingResult(raw)
    if (this.queryEmbeddingCache.size >= QUERY_EMBEDDING_CACHE_MAX_ENTRIES) {
      const oldestKey = this.queryEmbeddingCache.keys().next().value
      if (oldestKey !== undefined) this.queryEmbeddingCache.delete(oldestKey)
    }
    this.queryEmbeddingCache.set(cacheKey, normalized)
    return normalized
  }

  private getClient(): Client | null {
    return this.resolveClient()
  }

  private requireClient(): Client {
    const client = this.getClient()
    if (!client) {
      throw new Error('LOCAL_KNOWLEDGE_UNAVAILABLE: database client is not ready')
    }
    return client
  }

  // Option-bundling wrapper only: busy retry is scheduler-owned.
  private async withDbWrite<T>(label: string, operation: () => Promise<T>): Promise<T> {
    return this.runDbWrite(label, operation)
  }

  private async deleteEmbeddingsForDocument(client: Client, documentId: string): Promise<void> {
    try {
      await client.execute({
        sql: `
          DELETE FROM embeddings
          WHERE source_type = ?
            AND source_id IN (SELECT id FROM intelligence_knowledge_chunks WHERE document_id = ?)
        `,
        args: [KNOWLEDGE_EMBEDDING_SOURCE_TYPE, documentId]
      })
    } catch (error) {
      if (isMissingEmbeddingsTableError(error)) return
      throw error
    }
  }

  private async deleteEmbeddingForChunk(client: Client, chunkId: string): Promise<void> {
    try {
      await client.execute({
        sql: 'DELETE FROM embeddings WHERE source_type = ? AND source_id = ?',
        args: [KNOWLEDGE_EMBEDDING_SOURCE_TYPE, chunkId]
      })
    } catch (error) {
      if (isMissingEmbeddingsTableError(error)) return
      throw error
    }
  }

  private async generateChunkEmbeddingsFailSoft(
    chunks: readonly KnowledgeChunk[],
    title?: string
  ): Promise<{
    generated: GeneratedChunkEmbedding[]
    degradedReason?: string
  }> {
    const port = this.embeddingPort
    if (!safeIsPortAvailable(port)) {
      return { generated: [], degradedReason: 'semantic-unavailable' }
    }

    if (chunks.length > 1 && typeof port!.embedBatch === 'function') {
      try {
        const inputs = chunks.map((chunk) => buildChunkEmbeddingText(title, chunk.content))
        const rawBatch = await port!.embedBatch(inputs, { purpose: 'document' })
        if (rawBatch.length === chunks.length) {
          const generated: GeneratedChunkEmbedding[] = chunks.map((chunk, index) => ({
            chunk,
            embedding: normalizeEmbeddingResult(rawBatch[index]!)
          }))
          return { generated }
        }
      } catch (error) {
        log.warn('Local knowledge batch embedding failed; retrying per-chunk fail-soft', {
          meta: {
            chunkCount: chunks.length,
            error: error instanceof Error ? error.message : String(error)
          }
        })
      }
    }

    const generated: GeneratedChunkEmbedding[] = []
    let degradedReason: string | undefined

    for (const chunk of chunks) {
      if (!safeIsPortAvailable(port)) {
        degradedReason = 'semantic-unavailable'
        break
      }
      try {
        const raw = await port!.embed(buildChunkEmbeddingText(title, chunk.content), {
          purpose: 'document'
        })
        const embedding = normalizeEmbeddingResult(raw)
        generated.push({ chunk, embedding })
      } catch (error) {
        log.warn('Local knowledge chunk embedding failed; retaining FTS5 index', {
          meta: {
            documentId: chunk.documentId,
            chunkId: chunk.id,
            error: error instanceof Error ? error.message : String(error)
          }
        })
        degradedReason = 'semantic-embedding-failed'
      }
    }

    return { generated, degradedReason }
  }

  private async persistChunkEmbeddingsFailSoft(
    client: Client,
    generated: readonly GeneratedChunkEmbedding[],
    nowMs: number,
    totalCount: number,
    priorDegradedReason?: string
  ): Promise<KnowledgeEmbeddingStatus> {
    if (generated.length === 0) {
      const reason = priorDegradedReason ?? 'semantic-unavailable'
      return {
        status: 'degraded',
        indexedCount: 0,
        totalCount,
        degradedReason: reason
      }
    }

    const createdAtSeconds = Math.floor(nowMs / 1000)
    let persistedCount = 0
    let lastModel: string | undefined
    let lastSpace: string | undefined

    try {
      await this.withDbWrite('intelligence.knowledge.persistEmbeddings', async () => {
        for (const item of generated) {
          await client.execute({
            sql: 'DELETE FROM embeddings WHERE source_type = ? AND source_id = ?',
            args: [KNOWLEDGE_EMBEDDING_SOURCE_TYPE, item.chunk.id]
          })
          const writeResult = await client.execute({
            sql: `
              INSERT INTO embeddings (source_id, source_type, embedding, model, content_hash, created_at)
              SELECT c.id, ?, ?, ?, ?, ?
              FROM intelligence_knowledge_chunks c
              WHERE c.id = ? AND c.content_hash = ?
            `,
            args: [
              KNOWLEDGE_EMBEDDING_SOURCE_TYPE,
              encodeVectorBlob(item.embedding.vector),
              item.embedding.space,
              item.chunk.contentHash,
              createdAtSeconds,
              item.chunk.id,
              item.chunk.contentHash
            ]
          })
          if (writeResult.rowsAffected === undefined || writeResult.rowsAffected > 0) {
            persistedCount += 1
            lastModel = item.embedding.model
            lastSpace = item.embedding.space
          }
        }
      })
    } catch (error) {
      log.warn('Local knowledge embedding persistence failed; retaining FTS5 index', {
        meta: {
          chunkCount: generated.length,
          error: error instanceof Error ? error.message : String(error)
        }
      })
      const reason = isMissingEmbeddingsTableError(error)
        ? 'semantic-storage-unavailable'
        : 'semantic-persist-failed'
      return {
        status: 'degraded',
        indexedCount: persistedCount,
        totalCount,
        model: lastModel,
        space: lastSpace,
        degradedReason: reason
      }
    }

    if (!priorDegradedReason && persistedCount === totalCount) {
      return {
        status: 'indexed',
        indexedCount: persistedCount,
        totalCount,
        model: lastModel,
        space: lastSpace
      }
    }

    return {
      status: 'degraded',
      indexedCount: persistedCount,
      totalCount,
      model: lastModel,
      space: lastSpace,
      degradedReason: priorDegradedReason ?? 'semantic-chunk-stale'
    }
  }

  async indexDocument(input: LocalIndexDocumentInput): Promise<LocalIndexDocumentResult> {
    const content = String(input.content || '').trim()
    if (!content) {
      throw new Error('Invalid knowledge document: content is required')
    }
    const title = String(input.title || '').trim()
    if (!title) {
      throw new Error('Invalid knowledge document: title is required')
    }

    const now = Date.now()
    const contentHash = hashContent(content)
    const documentId =
      input.id || stableId('kdoc', `${input.sourceType}:${input.sourceUri ?? title}:${contentHash}`)
    const normalizedChunkSize =
      typeof input.chunkSize === 'number' &&
      Number.isFinite(input.chunkSize) &&
      input.chunkSize >= 1
        ? Math.floor(input.chunkSize)
        : DEFAULT_CHUNK_SIZE
    const chunkTexts = input.precomputedChunks
      ? input.precomputedChunks.map((piece) => String(piece || '').trim()).filter(Boolean)
      : input.chunkOverlap !== undefined && input.chunkOverlap > 0
        ? chunkLocalKnowledgeText(content, {
            chunkSize: normalizedChunkSize,
            overlap: input.chunkOverlap
          })
        : chunkText(content, normalizedChunkSize)
    if (chunkTexts.length === 0) {
      throw new Error('Invalid knowledge document: content is required')
    }

    const builtChunks: KnowledgeChunk[] = chunkTexts.map((chunk, index) => {
      const chunkHash = hashContent(chunk)
      return {
        id: stableId('kchunk', `${documentId}:${index}:${chunkHash}`),
        documentId,
        chunkIndex: index,
        content: chunk,
        contentHash: chunkHash,
        tokenEstimate: estimateContextTokens(chunk),
        createdAt: now,
        updatedAt: now
      }
    })
    const client = this.requireClient()

    await this.withDbWrite('intelligence.knowledge.indexDocument', async () => {
      await client.execute({
        sql: `
          INSERT INTO intelligence_knowledge_documents
            (id, source_type, source_uri, title, content_hash, permission_scope, metadata, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            source_type = excluded.source_type,
            source_uri = excluded.source_uri,
            title = excluded.title,
            content_hash = excluded.content_hash,
            permission_scope = excluded.permission_scope,
            metadata = excluded.metadata,
            updated_at = excluded.updated_at
        `,
        args: [
          documentId,
          input.sourceType,
          input.sourceUri ?? null,
          title,
          contentHash,
          input.permissionScope ?? 'default',
          stringifyJson(input.metadata),
          now,
          now
        ]
      })
      await this.deleteEmbeddingsForDocument(client, documentId)
      await client.execute({
        sql: 'DELETE FROM intelligence_knowledge_chunks WHERE document_id = ?',
        args: [documentId]
      })
      for (const chunk of builtChunks) {
        await client.execute({
          sql: `
            INSERT INTO intelligence_knowledge_chunks
              (id, document_id, chunk_index, content, content_hash, token_estimate, metadata, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
          args: [
            chunk.id,
            chunk.documentId,
            chunk.chunkIndex,
            chunk.content,
            chunk.contentHash,
            chunk.tokenEstimate,
            null,
            chunk.createdAt,
            chunk.updatedAt
          ]
        })
      }
    })

    // Generate embeddings outside the DB write lock so inference never stalls unrelated SQLite writes.
    const { generated, degradedReason } = await this.generateChunkEmbeddingsFailSoft(
      builtChunks,
      title
    )
    const embeddingStatus = await this.persistChunkEmbeddingsFailSoft(
      client,
      generated,
      now,
      builtChunks.length,
      degradedReason
    )

    const document: KnowledgeDocument = {
      id: documentId,
      sourceType: input.sourceType,
      sourceUri: input.sourceUri,
      title,
      contentHash,
      permissionScope: input.permissionScope ?? 'default',
      metadata: input.metadata,
      createdAt: now,
      updatedAt: now
    }

    return {
      document,
      chunks: builtChunks,
      status: embeddingStatus.status === 'indexed' ? 'ok' : 'degraded',
      ...(embeddingStatus.degradedReason ? { degradedReason: embeddingStatus.degradedReason } : {}),
      embeddingStatus
    }
  }

  async indexChunk(input: IndexChunkInput): Promise<LocalIndexChunkResult> {
    const content = String(input.content || '').trim()
    if (!content) {
      throw new Error('Invalid knowledge chunk: content is required')
    }
    const now = Date.now()
    const contentHash = hashContent(content)
    const chunkIndex = Number.isFinite(input.chunkIndex) ? Number(input.chunkIndex) : 0
    const id = input.id || stableId('kchunk', `${input.documentId}:${chunkIndex}:${contentHash}`)
    const client = this.requireClient()

    const chunk: KnowledgeChunk = {
      id,
      documentId: input.documentId,
      chunkIndex,
      content,
      contentHash,
      tokenEstimate: estimateContextTokens(content),
      metadata: input.metadata,
      createdAt: now,
      updatedAt: now
    }

    await this.withDbWrite('intelligence.knowledge.indexChunk', async () => {
      await client.execute({
        sql: `
          INSERT INTO intelligence_knowledge_chunks
            (id, document_id, chunk_index, content, content_hash, token_estimate, metadata, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            chunk_index = excluded.chunk_index,
            content = excluded.content,
            content_hash = excluded.content_hash,
            token_estimate = excluded.token_estimate,
            metadata = excluded.metadata,
            updated_at = excluded.updated_at
        `,
        args: [
          chunk.id,
          chunk.documentId,
          chunk.chunkIndex,
          chunk.content,
          chunk.contentHash,
          chunk.tokenEstimate,
          stringifyJson(input.metadata),
          chunk.createdAt,
          chunk.updatedAt
        ]
      })
      await this.deleteEmbeddingForChunk(client, chunk.id)
    })

    const { generated, degradedReason } = await this.generateChunkEmbeddingsFailSoft([chunk])
    const embeddingStatus = await this.persistChunkEmbeddingsFailSoft(
      client,
      generated,
      now,
      1,
      degradedReason
    )

    return {
      chunk,
      status: embeddingStatus.status === 'indexed' ? 'ok' : 'degraded',
      ...(embeddingStatus.degradedReason ? { degradedReason: embeddingStatus.degradedReason } : {}),
      embeddingStatus
    }
  }

  async deleteDocument(documentId: string): Promise<void> {
    const normalizedId = String(documentId || '').trim()
    if (!normalizedId) {
      throw new Error('Invalid knowledge document: id is required')
    }
    const client = this.requireClient()
    await this.withDbWrite('intelligence.knowledge.deleteDocument', async () => {
      await this.deleteEmbeddingsForDocument(client, normalizedId)
      await client.execute({
        sql: 'DELETE FROM intelligence_knowledge_chunks WHERE document_id = ?',
        args: [normalizedId]
      })
      await client.execute({
        sql: 'DELETE FROM intelligence_knowledge_documents WHERE id = ?',
        args: [normalizedId]
      })
    })
  }

  async deleteChunk(chunkId: string): Promise<void> {
    const normalizedId = String(chunkId || '').trim()
    if (!normalizedId) {
      throw new Error('Invalid knowledge chunk: id is required')
    }
    const client = this.requireClient()
    await this.withDbWrite('intelligence.knowledge.deleteChunk', async () => {
      await this.deleteEmbeddingForChunk(client, normalizedId)
      await client.execute({
        sql: 'DELETE FROM intelligence_knowledge_chunks WHERE id = ?',
        args: [normalizedId]
      })
    })
  }

  private async hydrateChunksByIds(
    client: Client,
    chunkIds: readonly string[]
  ): Promise<Map<string, KnowledgeSearchHit>> {
    const byId = new Map<string, KnowledgeSearchHit>()
    if (chunkIds.length === 0) return byId
    const placeholders = chunkIds.map(() => '?').join(', ')
    const result = await withSqliteRetry(
      () =>
        client.execute({
          sql: `
            SELECT
              c.id AS chunk_id,
              c.document_id,
              c.chunk_index,
              c.content,
              c.content_hash AS chunk_hash,
              c.token_estimate,
              c.metadata AS chunk_metadata,
              c.created_at AS chunk_created_at,
              c.updated_at AS chunk_updated_at,
              d.source_type,
              d.source_uri,
              d.title,
              d.content_hash AS document_hash,
              d.permission_scope,
              d.metadata AS document_metadata,
              d.created_at AS document_created_at,
              d.updated_at AS document_updated_at
            FROM intelligence_knowledge_chunks c
            JOIN intelligence_knowledge_documents d ON d.id = c.document_id
            WHERE c.id IN (${placeholders})
          `,
          args: [...chunkIds]
        }),
      { label: 'intelligence.knowledge.search.hydrate' }
    )
    for (const row of result.rows as unknown as Omit<KnowledgeRow, 'score'>[]) {
      byId.set(row.chunk_id, rowToHit(row))
    }
    return byId
  }

  private async scanSemanticCandidates(
    client: Client,
    queryEmbedding: KnowledgeEmbeddingResult,
    input: KnowledgeSearchInput,
    sharedFilters: { clause: string; args: InValue[] },
    candidateLimit: number
  ): Promise<HybridSemanticCandidate<LightweightSemanticHit>[]> {
    const hasMetadataFilters = Boolean(input.metadata && Object.keys(input.metadata).length > 0)
    const needsDocJoin = sharedFilters.clause.length > 0 || hasMetadataFilters
    const bestByChunk = new Map<string, HybridSemanticCandidate<LightweightSemanticHit>>()
    let cursor = -1

    for (let page = 0; page < MAX_SEMANTIC_SCAN_PAGES; page += 1) {
      const result = await withSqliteRetry(
        () =>
          client.execute({
            sql: `
              SELECT
                e.id AS embedding_row_id,
                e.source_id AS chunk_id,
                e.embedding,
                e.content_hash AS embedding_content_hash,
                c.content_hash AS chunk_hash,
                c.updated_at AS chunk_updated_at
                ${hasMetadataFilters ? ', c.metadata AS chunk_metadata, d.metadata AS document_metadata' : ''}
              FROM embeddings e
              JOIN intelligence_knowledge_chunks c ON c.id = e.source_id
              ${needsDocJoin ? 'JOIN intelligence_knowledge_documents d ON d.id = c.document_id' : ''}
              WHERE e.source_type = ?
                AND e.model = ?
                AND e.id > ?
                ${sharedFilters.clause}
              ORDER BY e.id ASC
              LIMIT ?
            `,
            args: [
              KNOWLEDGE_EMBEDDING_SOURCE_TYPE,
              queryEmbedding.space,
              cursor,
              ...sharedFilters.args,
              SEMANTIC_SCAN_PAGE_SIZE
            ]
          }),
        { label: 'intelligence.knowledge.search.semantic' }
      )

      const rows = result.rows as unknown as LeanSemanticRow[]
      let progressed = false

      for (const row of rows) {
        const rowId = Number(row.embedding_row_id)
        if (!Number.isFinite(rowId) || rowId <= cursor) continue
        cursor = rowId
        progressed = true

        if (row.embedding_content_hash && row.embedding_content_hash !== row.chunk_hash) {
          continue
        }
        if (
          hasMetadataFilters &&
          !matchesMetadataFilters(
            {
              document_metadata: row.document_metadata ?? null,
              chunk_metadata: row.chunk_metadata ?? null
            },
            input.metadata
          )
        ) {
          continue
        }

        const cosine = scoreStoredVectorAgainstUnitQuery(queryEmbedding.vector, row.embedding)
        if (!Number.isFinite(cosine) || cosine <= MIN_KNOWLEDGE_SEMANTIC_SIMILARITY) {
          continue
        }

        const existing = bestByChunk.get(row.chunk_id)
        if (existing && cosine <= existing.cosine) continue

        const updatedAt = Number(row.chunk_updated_at) || 0
        bestByChunk.set(row.chunk_id, {
          id: row.chunk_id,
          item: { chunkId: row.chunk_id, cosine, updatedAt },
          cosine,
          updatedAt
        })

        if (bestByChunk.size > candidateLimit) {
          let worstKey: string | undefined
          let worstCosine = Number.POSITIVE_INFINITY
          for (const [key, entry] of bestByChunk.entries()) {
            if (entry.cosine < worstCosine) {
              worstCosine = entry.cosine
              worstKey = key
            }
          }
          if (worstKey) bestByChunk.delete(worstKey)
        }
      }

      if (rows.length < SEMANTIC_SCAN_PAGE_SIZE || !progressed) {
        break
      }
      await new Promise<void>((resolve) => setImmediate(resolve))
    }

    return [...bestByChunk.values()].sort(
      (left, right) =>
        right.cosine - left.cosine ||
        right.updatedAt - left.updatedAt ||
        left.id.localeCompare(right.id)
    )
  }

  async search(input: KnowledgeSearchInput): Promise<KnowledgeSearchResult> {
    const query = String(input.query || '').trim()
    if (!query) {
      return { status: 'unavailable', hits: [], degradedReason: 'empty-query' }
    }

    const client = this.getClient()
    if (!client) {
      return { status: 'unavailable', hits: [], degradedReason: 'database-unavailable' }
    }

    const port = this.embeddingPort
    const semanticAvailable = safeIsPortAvailable(port)
    const ftsQuery = buildFtsQuery(query)
    if (!ftsQuery && !semanticAvailable) {
      return { status: 'unavailable', hits: [], degradedReason: 'empty-fts-query' }
    }

    const limit = normalizeLimit(input.limit, DEFAULT_SEARCH_LIMIT)
    const sharedFilters = buildSharedDocumentFilters(input)
    const hasMetadataFilters = Boolean(input.metadata && Object.keys(input.metadata).length > 0)
    const queryLimit = hasMetadataFilters || semanticAvailable ? Math.min(50, limit * 4) : limit

    const ftsTask: Promise<{ hits: KnowledgeSearchHit[]; failed: boolean }> = ftsQuery
      ? withSqliteRetry(
          () =>
            client.execute({
              sql: `
                SELECT
                  c.id AS chunk_id,
                  c.document_id,
                  c.chunk_index,
                  c.content,
                  c.content_hash AS chunk_hash,
                  c.token_estimate,
                  c.metadata AS chunk_metadata,
                  c.created_at AS chunk_created_at,
                  c.updated_at AS chunk_updated_at,
                  d.source_type,
                  d.source_uri,
                  d.title,
                  d.content_hash AS document_hash,
                  d.permission_scope,
                  d.metadata AS document_metadata,
                  d.created_at AS document_created_at,
                  d.updated_at AS document_updated_at,
                  bm25(intelligence_knowledge_chunks_fts) * -1 AS score
                FROM intelligence_knowledge_chunks_fts
                JOIN intelligence_knowledge_chunks c ON c.id = intelligence_knowledge_chunks_fts.chunk_id
                JOIN intelligence_knowledge_documents d ON d.id = c.document_id
                WHERE intelligence_knowledge_chunks_fts MATCH ?
                ${sharedFilters.clause}
                ORDER BY score DESC, c.updated_at DESC
                LIMIT ?
              `,
              args: [ftsQuery, ...sharedFilters.args, queryLimit]
            }),
          { label: 'intelligence.knowledge.search' }
        )
          .then((result) => ({
            hits: (result.rows as unknown as KnowledgeRow[])
              .filter((row) => matchesMetadataFilters(row, input.metadata))
              .slice(0, semanticAvailable ? queryLimit : limit)
              .map(rowToHit),
            failed: false
          }))
          .catch((error) => {
            log.warn('Local knowledge FTS search degraded', {
              meta: { error: error instanceof Error ? error.message : String(error) }
            })
            return { hits: [], failed: true }
          })
      : Promise.resolve({ hits: [], failed: false })

    const embedTask: Promise<{ embedding: KnowledgeEmbeddingResult | null; failed: boolean }> =
      semanticAvailable
        ? this.resolveQueryEmbedding(port!, query)
            .then((embedding) => ({ embedding, failed: false }))
            .catch((error) => {
              log.warn('Local knowledge query embedding failed; degrading to FTS5', {
                meta: { error: error instanceof Error ? error.message : String(error) }
              })
              return { embedding: null, failed: true }
            })
        : Promise.resolve({ embedding: null, failed: false })

    // Run FTS5 query and query embedding concurrently instead of serially.
    const [ftsOutcome, embedOutcome] = await Promise.all([ftsTask, embedTask])
    const ftsHits = ftsOutcome.hits
    const ftsFailed = ftsOutcome.failed

    if (!semanticAvailable) {
      if (ftsFailed) {
        return { status: 'degraded', hits: [], degradedReason: 'fts-search-failed' }
      }
      return {
        status: 'degraded',
        hits: ftsHits.slice(0, limit),
        degradedReason: 'semantic-unavailable'
      }
    }

    if (embedOutcome.failed || !embedOutcome.embedding) {
      if (ftsFailed) {
        return { status: 'degraded', hits: [], degradedReason: 'fts-search-failed' }
      }
      return {
        status: 'degraded',
        hits: ftsHits.slice(0, limit),
        degradedReason: 'semantic-embedding-failed'
      }
    }

    const queryEmbedding = embedOutcome.embedding

    let semanticCandidates: HybridSemanticCandidate<LightweightSemanticHit>[]
    try {
      semanticCandidates = await this.scanSemanticCandidates(
        client,
        queryEmbedding,
        input,
        sharedFilters,
        queryLimit
      )
    } catch (error) {
      log.warn('Local knowledge semantic scan failed; degrading to FTS5', {
        meta: { error: error instanceof Error ? error.message : String(error) }
      })
      if (ftsFailed) {
        return { status: 'degraded', hits: [], degradedReason: 'fts-search-failed' }
      }
      return {
        status: 'degraded',
        hits: ftsHits.slice(0, limit),
        degradedReason: 'semantic-search-failed'
      }
    }

    const ftsHitsById = new Map<string, KnowledgeSearchHit>()
    const ftsCandidates: HybridFtsCandidate<{ chunkId: string }>[] = ftsHits.map((hit) => {
      ftsHitsById.set(hit.chunk.id, hit)
      return {
        id: hit.chunk.id,
        item: { chunkId: hit.chunk.id },
        score: hit.score,
        updatedAt: hit.chunk.updatedAt
      }
    })

    const fused = fuseHybridCandidates(ftsCandidates, semanticCandidates, limit)
    const missingChunkIds = fused
      .map((entry) => entry.id)
      .filter((chunkId) => !ftsHitsById.has(chunkId))
    const hydratedById =
      missingChunkIds.length > 0
        ? await this.hydrateChunksByIds(client, missingChunkIds)
        : new Map<string, KnowledgeSearchHit>()

    const hits: KnowledgeSearchHit[] = []
    for (const entry of fused) {
      const base = ftsHitsById.get(entry.id) ?? hydratedById.get(entry.id)
      if (!base) continue
      hits.push({
        ...base,
        score: entry.score
      })
    }

    if (ftsFailed) {
      return { status: 'degraded', hits, degradedReason: 'fts-search-failed' }
    }

    return { status: 'ok', hits }
  }

  async buildContext(input: BuildContextInput): Promise<BuildContextResult> {
    const searchResult = await this.search({
      ...input,
      limit: input.maxChunks ?? input.limit ?? DEFAULT_CONTEXT_MAX_CHUNKS
    })
    if (searchResult.status === 'unavailable') {
      return {
        status: 'unavailable',
        contextText: '',
        chunks: [],
        tokenEstimate: 0,
        citations: [],
        degradedReason: searchResult.degradedReason
      }
    }

    const budget = normalizeContextTokenBudget(input.tokenBudget, 1)
    const selected: KnowledgeSearchHit[] = []
    const seenDocuments = new Set<string>()
    let tokenEstimate = 0

    for (const hit of searchResult.hits) {
      if (input.dedupe !== false && seenDocuments.has(hit.document.id)) continue
      const nextEstimate = tokenEstimate + hit.chunk.tokenEstimate
      if (nextEstimate > budget) continue
      selected.push(hit)
      seenDocuments.add(hit.document.id)
      tokenEstimate += hit.chunk.tokenEstimate
      if (selected.length >= (input.maxChunks ?? DEFAULT_CONTEXT_MAX_CHUNKS)) break
    }
    const tokenBudgetExhausted = searchResult.hits.length > 0 && selected.length === 0

    return {
      status: tokenBudgetExhausted ? 'degraded' : searchResult.status,
      contextText: selected
        .map((hit, index) => `[${index + 1}] ${hit.document.title}\n${hit.chunk.content}`)
        .join('\n\n'),
      chunks: selected,
      tokenEstimate,
      citations: selected.map((hit) => hit.citation),
      degradedReason: tokenBudgetExhausted ? 'token-budget-exhausted' : searchResult.degradedReason
    }
  }
}

export const localKnowledgeEngine = new LocalKnowledgeEngine()
