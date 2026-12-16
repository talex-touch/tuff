import { createClient, type Client } from '@libsql/client'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeVectorBlob, readStoredVector } from '../../db/embedding-vector-codec'
import { LocalKnowledgeEngine } from './intelligence-local-knowledge-engine'
import {
  KNOWLEDGE_EMBEDDING_SOURCE_TYPE,
  type KnowledgeEmbeddingPort
} from './local-knowledge-embedding-port'

const SCHEMA_STATEMENTS = [
  `CREATE TABLE embeddings (
    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    source_id TEXT NOT NULL,
    source_type TEXT NOT NULL,
    embedding TEXT NOT NULL,
    model TEXT NOT NULL,
    content_hash TEXT,
    created_at INTEGER DEFAULT (strftime('%s', 'now')) NOT NULL
  )`,
  `CREATE TABLE intelligence_knowledge_documents (
    id TEXT PRIMARY KEY NOT NULL,
    source_type TEXT NOT NULL,
    source_uri TEXT,
    title TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    permission_scope TEXT DEFAULT 'default' NOT NULL,
    metadata TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE intelligence_knowledge_chunks (
    id TEXT PRIMARY KEY NOT NULL,
    document_id TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    token_estimate INTEGER DEFAULT 0 NOT NULL,
    metadata TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (document_id) REFERENCES intelligence_knowledge_documents(id) ON DELETE CASCADE
  )`,
  `CREATE VIRTUAL TABLE intelligence_knowledge_chunks_fts USING fts5(
    chunk_id UNINDEXED,
    document_id UNINDEXED,
    title,
    content,
    tokenize = 'unicode61'
  )`,
  `CREATE TRIGGER intelligence_knowledge_chunks_ai
    AFTER INSERT ON intelligence_knowledge_chunks
    BEGIN
      INSERT INTO intelligence_knowledge_chunks_fts (chunk_id, document_id, title, content)
      SELECT NEW.id, NEW.document_id, d.title, NEW.content
      FROM intelligence_knowledge_documents d
      WHERE d.id = NEW.document_id;
    END`,
  `CREATE TRIGGER intelligence_knowledge_chunks_au
    AFTER UPDATE ON intelligence_knowledge_chunks
    BEGIN
      DELETE FROM intelligence_knowledge_chunks_fts WHERE chunk_id = OLD.id;
      INSERT INTO intelligence_knowledge_chunks_fts (chunk_id, document_id, title, content)
      SELECT NEW.id, NEW.document_id, d.title, NEW.content
      FROM intelligence_knowledge_documents d
      WHERE d.id = NEW.document_id;
    END`,
  `CREATE TRIGGER intelligence_knowledge_chunks_ad
    AFTER DELETE ON intelligence_knowledge_chunks
    BEGIN
      DELETE FROM intelligence_knowledge_chunks_fts WHERE chunk_id = OLD.id;
    END`
]

interface IsolatedDb {
  dir: string
  dbPath: string
  client: Client
  reopen: () => Promise<Client>
  cleanup: () => Promise<void>
}

const activeCleanups: Array<() => Promise<void>> = []

async function createIsolatedKnowledgeDb(): Promise<IsolatedDb> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tuff-knowledge-hybrid-'))
  const dbPath = path.join(dir, 'knowledge.db')
  let client = createClient({ url: `file:${dbPath}` })
  await client.execute('PRAGMA foreign_keys = ON')
  for (const sql of SCHEMA_STATEMENTS) {
    await client.execute(sql)
  }

  const cleanup = async () => {
    try {
      client.close()
    } catch {
      // Ignore already-closed test clients.
    }
    await rm(dir, { recursive: true, force: true })
  }
  activeCleanups.push(cleanup)

  return {
    dir,
    dbPath,
    get client() {
      return client
    },
    reopen: async () => {
      client.close()
      client = createClient({ url: `file:${dbPath}` })
      await client.execute('PRAGMA foreign_keys = ON')
      return client
    },
    cleanup
  }
}

function createFakeEmbedder(
  resolveVector: (text: string, purpose: 'document' | 'query') => number[],
  options: { model?: string; space?: string; available?: () => boolean } = {}
): KnowledgeEmbeddingPort {
  const model = options.model ?? 'local-test-embedding'
  return {
    isAvailable: () => (options.available ? options.available() : true),
    embed: vi.fn(async (text, req) => ({
      vector: resolveVector(text, req?.purpose ?? 'document'),
      model,
      ...(options.space ? { space: options.space } : {})
    }))
  }
}

describe('LocalKnowledgeEngine L2 SQLite hybrid retrieval', () => {
  afterEach(async () => {
    while (activeCleanups.length > 0) {
      const fn = activeCleanups.pop()
      await fn?.()
    }
  })

  it('lifts semantically matching chunks that miss exact FTS keywords and ranks dual matches highest', async () => {
    const db = await createIsolatedKnowledgeDb()
    const embedder = createFakeEmbedder((text) => {
      const lower = text.toLowerCase()
      if (lower.includes('feline') || lower.includes('kitten') || lower.includes('cat')) {
        return [0.96, 0.28, 0, 0]
      }
      if (lower.includes('deployment')) {
        return [0, 0, 1, 0]
      }
      return [0, 0, 0, 1]
    })

    const engine = new LocalKnowledgeEngine({
      getClient: () => db.client,
      withDbWrite: (_label, op) => op(),
      embeddingPort: embedder
    })

    const docSemanticOnly = await engine.indexDocument({
      id: 'doc-feline',
      sourceType: 'manual',
      title: 'Feline Hydration Handbook',
      content: 'Domestic feline companions need fresh water fountains and balanced wet food.',
      permissionScope: 'workspace:home'
    })
    const docWeakFts = await engine.indexDocument({
      id: 'doc-deploy',
      sourceType: 'manual',
      title: 'Deployment Plan',
      content: 'Rollout plan for server deployment pipelines and canary checks.',
      permissionScope: 'workspace:home'
    })
    const docDual = await engine.indexDocument({
      id: 'doc-cat-plan',
      sourceType: 'manual',
      title: 'Cat Care Plan',
      content: 'Weekly cat nutrition plan and veterinary vaccination schedule.',
      permissionScope: 'workspace:home'
    })

    expect(docSemanticOnly.status).toBe('ok')
    expect(docWeakFts.status).toBe('ok')
    expect(docDual.status).toBe('ok')

    const hybrid = await engine.search({
      query: 'cat care plan',
      permissionScope: 'workspace:home',
      limit: 5
    })

    expect(hybrid.status).toBe('ok')
    expect(hybrid.degradedReason).toBeUndefined()
    expect(hybrid.hits.map((hit) => hit.document.id)).toEqual([
      'doc-cat-plan',
      'doc-feline',
      'doc-deploy'
    ])
    expect(hybrid.hits[0]!.score).toBeGreaterThan(hybrid.hits[1]!.score)
    expect(hybrid.hits[1]!.score).toBeGreaterThan(hybrid.hits[2]!.score)
    expect(hybrid.hits[0]!.score).toBeLessThanOrEqual(1)

    // Pure semantic query with ZERO FTS keyword overlap still recalls feline & cat docs.
    const semanticOnly = await engine.search({
      query: 'kitten wellness',
      permissionScope: 'workspace:home',
      limit: 5
    })
    expect(semanticOnly.status).toBe('ok')
    expect(semanticOnly.hits.map((hit) => hit.document.id).sort()).toEqual([
      'doc-cat-plan',
      'doc-feline'
    ])
  })

  it('enforces permissionScope, sourceType, timeRange, and dotted metadata filters on BOTH FTS and semantic vectors', async () => {
    const db = await createIsolatedKnowledgeDb()
    // Every chunk and query maps to the exact same vector so only filters can separate them.
    const embedder = createFakeEmbedder(() => [1, 0, 0, 0])
    const engine = new LocalKnowledgeEngine({
      getClient: () => db.client,
      withDbWrite: (_label, op) => op(),
      embeddingPort: embedder
    })

    await engine.indexDocument({
      id: 'doc-plugin-a',
      sourceType: 'plugin',
      title: 'Alpha Secret Runbook',
      content: 'Confidential alpha runbook procedures.',
      permissionScope: 'plugin:alpha',
      metadata: { area: { team: 'core' }, tags: ['runbook', 'alpha'] }
    })
    await engine.indexDocument({
      id: 'doc-plugin-b',
      sourceType: 'plugin',
      title: 'Beta Secret Runbook',
      content: 'Confidential beta runbook procedures and credentials.',
      permissionScope: 'plugin:beta',
      metadata: { area: { team: 'core' }, tags: ['runbook', 'beta'] }
    })
    await engine.indexDocument({
      id: 'doc-plugin-a-other-team',
      sourceType: 'manual',
      title: 'Alpha Other Team',
      content: 'Unrelated semantic neighbor.',
      permissionScope: 'plugin:alpha',
      metadata: { area: { team: 'design' }, tags: ['notes'] }
    })

    // Query misses FTS keywords completely so recall relies purely on semantic vectors.
    const alphaSearch = await engine.search({
      query: 'completely different semantic wording',
      permissionScope: 'plugin:alpha',
      sourceType: 'plugin',
      metadata: { 'area.team': 'core', tags: 'runbook' },
      limit: 10
    })

    expect(alphaSearch.status).toBe('ok')
    expect(alphaSearch.hits).toHaveLength(1)
    expect(alphaSearch.hits[0]?.document.id).toBe('doc-plugin-a')
    expect(alphaSearch.hits[0]?.document.permissionScope).toBe('plugin:alpha')

    const alphaContext = await engine.buildContext({
      query: 'completely different semantic wording',
      permissionScope: 'plugin:alpha',
      tokenBudget: 500
    })
    expect(alphaContext.status).toBe('ok')
    expect(
      alphaContext.chunks.every((hit) => hit.document.permissionScope === 'plugin:alpha')
    ).toBe(true)
    expect(alphaContext.contextText).not.toContain('Beta Secret Runbook')

    // Time range exclusion applies to semantic vectors too.
    const futureOnly = await engine.search({
      query: 'completely different semantic wording',
      permissionScope: 'plugin:alpha',
      timeRange: { from: Date.now() + 60_000 }
    })
    expect(futureOnly.status).toBe('ok')
    expect(futureOnly.hits).toEqual([])
  })

  it('degrades cleanly to FTS5 with explicit degradedReason when embedder is unavailable or throws', async () => {
    const db = await createIsolatedKnowledgeDb()
    let available = false
    let shouldThrow = false

    const embedder: KnowledgeEmbeddingPort = {
      isAvailable: () => available,
      embed: vi.fn(async () => {
        if (shouldThrow) throw new Error('LOCAL_HELPER_CRASHED')
        return { vector: [1, 0, 0, 0], model: 'local-test' }
      })
    }

    const engine = new LocalKnowledgeEngine({
      getClient: () => db.client,
      withDbWrite: (_label, op) => op(),
      embeddingPort: embedder
    })

    // 1. Unavailable embedder: FTS5 indexing succeeds, 0 vectors persisted, degraded status explicit.
    const idxUnavailable = await engine.indexDocument({
      id: 'doc-fts-1',
      sourceType: 'manual',
      title: 'Offline SQLite Guide',
      content: 'FTS5 search continues working offline when local vectors are unavailable.',
      permissionScope: 'default'
    })
    expect(idxUnavailable.status).toBe('degraded')
    expect(idxUnavailable.degradedReason).toBe('semantic-unavailable')
    expect(idxUnavailable.embeddingStatus).toEqual({
      status: 'degraded',
      indexedCount: 0,
      totalCount: 1,
      degradedReason: 'semantic-unavailable'
    })

    const countRows = await db.client.execute(
      `SELECT count(*) AS cnt FROM embeddings WHERE source_type = '${KNOWLEDGE_EMBEDDING_SOURCE_TYPE}'`
    )
    expect(Number(countRows.rows[0]?.cnt)).toBe(0)

    const searchUnavailable = await engine.search({ query: 'offline FTS5' })
    expect(searchUnavailable.status).toBe('degraded')
    expect(searchUnavailable.degradedReason).toBe('semantic-unavailable')
    expect(searchUnavailable.hits).toHaveLength(1)
    expect(searchUnavailable.hits[0]?.document.id).toBe('doc-fts-1')

    const contextUnavailable = await engine.buildContext({
      query: 'offline FTS5',
      tokenBudget: 200
    })
    expect(contextUnavailable.status).toBe('degraded')
    expect(contextUnavailable.degradedReason).toBe('semantic-unavailable')
    expect(contextUnavailable.chunks).toHaveLength(1)

    // 2. Embedder reports available but throws at runtime: still commits FTS5 and degrades cleanly.
    available = true
    shouldThrow = true

    const idxThrowing = await engine.indexChunk({
      id: 'chunk-throw-1',
      documentId: 'doc-fts-1',
      chunkIndex: 1,
      content: 'Additional troubleshooting fallback chunk.'
    })
    expect(idxThrowing.status).toBe('degraded')
    expect(idxThrowing.degradedReason).toBe('semantic-embedding-failed')
    expect(idxThrowing.embeddingStatus.indexedCount).toBe(0)

    const searchThrowing = await engine.search({ query: 'troubleshooting fallback' })
    expect(searchThrowing.status).toBe('degraded')
    expect(searchThrowing.degradedReason).toBe('semantic-embedding-failed')
    expect(searchThrowing.hits).toHaveLength(1)
    expect(searchThrowing.hits[0]?.chunk.id).toBe('chunk-throw-1')
  })

  it('persists float32 BLOB vectors, isolates model spaces, preserves file embeddings, and cleans up on re-index/delete', async () => {
    const db = await createIsolatedKnowledgeDb()

    // Seed an unrelated file embedding row to ensure zero cross-table collision.
    await db.client.execute({
      sql: 'INSERT INTO embeddings (source_id, source_type, embedding, model, content_hash) VALUES (?, ?, ?, ?, ?)',
      args: ['file-42', 'file', encodeVectorBlob([1, 0, 0, 0]), 'model-v1::dim4', 'file-hash']
    })

    const embedderV1 = createFakeEmbedder(() => [3, 4, 0, 0], { model: 'model-v1' })
    const engine = new LocalKnowledgeEngine({
      getClient: () => db.client,
      withDbWrite: (_label, op) => op(),
      embeddingPort: embedderV1
    })

    const indexed = await engine.indexDocument({
      id: 'doc-roundtrip',
      sourceType: 'manual',
      title: 'Vector Codec Doc',
      content: 'Stored as little-endian float32 BLOB.',
      permissionScope: 'default'
    })
    expect(indexed.status).toBe('ok')
    expect(indexed.embeddingStatus).toMatchObject({
      status: 'indexed',
      indexedCount: 1,
      totalCount: 1,
      model: 'model-v1',
      space: 'model-v1::dim4'
    })

    // Verify raw SQLite storage format is float32 BLOB (4 dims * 4 bytes = 16 bytes) and normalized [0.6, 0.8, 0, 0].
    const storedRows = await db.client.execute({
      sql: 'SELECT source_id, source_type, typeof(embedding) AS col_type, length(embedding) AS byte_len, embedding, model, content_hash FROM embeddings WHERE source_type = ?',
      args: [KNOWLEDGE_EMBEDDING_SOURCE_TYPE]
    })
    expect(storedRows.rows).toHaveLength(1)
    const storedRow = storedRows.rows[0]!
    expect(storedRow.source_id).toBe(indexed.chunks[0]!.id)
    expect(storedRow.col_type).toBe('blob')
    expect(Number(storedRow.byte_len)).toBe(16)
    expect(storedRow.model).toBe('model-v1::dim4')
    expect(storedRow.content_hash).toBe(indexed.chunks[0]!.contentHash)
    const decoded = readStoredVector(storedRow.embedding, 4)!
    expect(decoded[0]).toBeCloseTo(0.6, 5)
    expect(decoded[1]).toBeCloseTo(0.8, 5)
    expect(decoded[2]).toBeCloseTo(0, 5)
    expect(decoded[3]).toBeCloseTo(0, 5)

    // Reopen SQLite file and verify persisted float32 BLOB still recalls semantically.
    await db.reopen()
    const recalledV1 = await engine.search({ query: 'unmatched lexical query' })
    expect(recalledV1.status).toBe('ok')
    expect(recalledV1.hits.map((hit) => hit.document.id)).toEqual(['doc-roundtrip'])

    // Model-space mismatch isolation: embedderV2 in a different model space must NOT score model-v1 vectors.
    engine.setEmbeddingPort(createFakeEmbedder(() => [3, 4, 0, 0], { model: 'model-v2' }))
    const mismatchedModel = await engine.search({ query: 'unmatched lexical query' })
    expect(mismatchedModel.status).toBe('ok')
    expect(mismatchedModel.hits).toEqual([])

    // Dimension mismatch isolation (same model name, 3 dims instead of 4 -> model-v1::dim3 != model-v1::dim4).
    engine.setEmbeddingPort(createFakeEmbedder(() => [0.6, 0.8, 0], { model: 'model-v1' }))
    const mismatchedDim = await engine.search({ query: 'unmatched lexical query' })
    expect(mismatchedDim.status).toBe('ok')
    expect(mismatchedDim.hits).toEqual([])

    // Re-index same document while embedder is unavailable -> purges stale vectors cleanly.
    engine.setEmbeddingPort({
      isAvailable: () => false,
      embed: vi.fn()
    })
    const reindexedOffline = await engine.indexDocument({
      id: 'doc-roundtrip',
      sourceType: 'manual',
      title: 'Vector Codec Doc v3',
      content: 'Offline updated document content.',
      permissionScope: 'default'
    })
    expect(reindexedOffline.status).toBe('degraded')
    expect(reindexedOffline.degradedReason).toBe('semantic-unavailable')
    const afterOfflineReindex = await db.client.execute({
      sql: 'SELECT count(*) AS cnt FROM embeddings WHERE source_type = ?',
      args: [KNOWLEDGE_EMBEDDING_SOURCE_TYPE]
    })
    expect(Number(afterOfflineReindex.rows[0]?.cnt)).toBe(0)

    // Restore embedder and re-index again to verify deleteChunk and deleteDocument cleanup.
    engine.setEmbeddingPort(embedderV1)
    const reindexed = await engine.indexDocument({
      id: 'doc-roundtrip',
      sourceType: 'manual',
      title: 'Vector Codec Doc v2',
      content: 'Completely replaced chunk content.',
      permissionScope: 'default'
    })
    expect(reindexed.status).toBe('ok')
    const afterReindex = await db.client.execute({
      sql: 'SELECT source_id FROM embeddings WHERE source_type = ?',
      args: [KNOWLEDGE_EMBEDDING_SOURCE_TYPE]
    })
    expect(afterReindex.rows.map((r) => r.source_id)).toEqual([reindexed.chunks[0]!.id])

    // indexChunk + deleteChunk cleans up chunk embedding cleanly.
    const extraChunk = await engine.indexChunk({
      id: 'chunk-extra',
      documentId: 'doc-roundtrip',
      chunkIndex: 1,
      content: 'Temporary standalone chunk.'
    })
    expect(extraChunk.status).toBe('ok')
    await engine.deleteChunk('chunk-extra')
    const afterChunkDelete = await db.client.execute({
      sql: 'SELECT source_id FROM embeddings WHERE source_type = ? ORDER BY source_id',
      args: [KNOWLEDGE_EMBEDDING_SOURCE_TYPE]
    })
    expect(afterChunkDelete.rows.map((r) => r.source_id)).toEqual([reindexed.chunks[0]!.id])

    // deleteDocument removes knowledge chunks, FTS rows, and knowledge embeddings while keeping file embeddings intact!
    await engine.deleteDocument('doc-roundtrip')
    const remainingKnowledgeEmbeddings = await db.client.execute({
      sql: 'SELECT count(*) AS cnt FROM embeddings WHERE source_type = ?',
      args: [KNOWLEDGE_EMBEDDING_SOURCE_TYPE]
    })
    expect(Number(remainingKnowledgeEmbeddings.rows[0]?.cnt)).toBe(0)

    const remainingFileEmbeddings = await db.client.execute({
      sql: "SELECT source_id FROM embeddings WHERE source_type = 'file'"
    })
    expect(remainingFileEmbeddings.rows.map((r) => r.source_id)).toEqual(['file-42'])

    const afterDeleteSearch = await engine.search({ query: 'Completely replaced' })
    expect(afterDeleteSearch.hits).toEqual([])
  })

  it('caches repeated query embeddings in the 256-entry LRU cache without re-invoking port.embed', async () => {
    const db = await createIsolatedKnowledgeDb()
    const embedder = createFakeEmbedder(() => [0.6, 0.8, 0, 0], { model: 'lru-test' })
    const engine = new LocalKnowledgeEngine({
      getClient: () => db.client,
      withDbWrite: (_label, op) => op(),
      embeddingPort: embedder
    })

    await engine.indexDocument({
      id: 'doc-lru',
      sourceType: 'manual',
      title: 'Cache Guide',
      content: 'Query embedding caching accelerates repeat hybrid search.',
      permissionScope: 'default'
    })
    vi.mocked(embedder.embed).mockClear()

    const first = await engine.search({ query: 'repeat hybrid search', limit: 3 })
    const second = await engine.search({ query: 'repeat hybrid search', limit: 3 })

    expect(first.status).toBe('ok')
    expect(second.status).toBe('ok')
    expect(first.hits.map((h) => h.chunk.id)).toEqual(second.hits.map((h) => h.chunk.id))
    expect(embedder.embed).toHaveBeenCalledTimes(1)
  })
})
