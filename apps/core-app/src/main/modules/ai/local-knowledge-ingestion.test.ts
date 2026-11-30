import { createClient, type Client } from '@libsql/client'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalKnowledgeEngine } from './intelligence-local-knowledge-engine'
import {
  chunkLocalKnowledgeText,
  ingestContextHygieneArtifact,
  ingestLocalKnowledgeFile,
  readBoundedLocalKnowledgeFile
} from './local-knowledge-ingestion'

const tempDirs: string[] = []
const openClients: Client[] = []

async function createTempRoot(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tuff-knowledge-ingest-'))
  tempDirs.push(dir)
  return dir
}

async function createRealEngineInDir(dir: string): Promise<LocalKnowledgeEngine> {
  const client = createClient({ url: `file:${path.join(dir, 'knowledge.db')}` })
  openClients.push(client)
  const ddl = [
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
      updated_at INTEGER NOT NULL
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
    `CREATE TRIGGER intelligence_knowledge_chunks_ad
      AFTER DELETE ON intelligence_knowledge_chunks
      BEGIN
        DELETE FROM intelligence_knowledge_chunks_fts WHERE chunk_id = OLD.id;
      END`
  ]
  for (const statement of ddl) {
    await client.execute(statement)
  }
  return new LocalKnowledgeEngine({
    getClient: () => client,
    withDbWrite: (_label, op) => op(),
    embeddingPort: {
      isAvailable: () => true,
      embed: vi.fn(async (text) => ({
        vector: text.toLowerCase().includes('architecture') ? [1, 0, 0] : [0, 1, 0],
        model: 'ingest-embed'
      }))
    }
  })
}

afterEach(async () => {
  while (openClients.length > 0) {
    try {
      openClients.pop()?.close()
    } catch {
      // Ignore already closed client.
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe('chunkLocalKnowledgeText boundaries (L1)', () => {
  it('handles 0/empty, small, exact n-1 / n / n+1 boundaries with deterministic overlap', () => {
    expect(chunkLocalKnowledgeText('', { chunkSize: 10, overlap: 2 })).toEqual([])
    expect(chunkLocalKnowledgeText('   \n\t  ', { chunkSize: 10, overlap: 2 })).toEqual([])

    const small = chunkLocalKnowledgeText('abc', { chunkSize: 10, overlap: 2 })
    expect(small).toEqual(['abc'])

    // n - 1 = 9 -> 1 chunk
    const nMinus1 = chunkLocalKnowledgeText('012345678', { chunkSize: 10, overlap: 2 })
    expect(nMinus1).toEqual(['012345678'])

    // n = 10 -> 1 chunk
    const exactN = chunkLocalKnowledgeText('0123456789', { chunkSize: 10, overlap: 2 })
    expect(exactN).toEqual(['0123456789'])

    // n + 1 = 11 -> 2 chunks sharing exact 2-char overlap ('89')
    const nPlus1 = chunkLocalKnowledgeText('0123456789A', { chunkSize: 10, overlap: 2 })
    expect(nPlus1).toEqual(['0123456789', '89A'])
    expect(nPlus1.every((chunk) => chunk.length >= 1 && chunk.length <= 10)).toBe(true)
  })

  it('packs paragraphs with overlap and enforces chunkSize cap on every chunk', () => {
    const text = 'Alpha paragraph one.\n\nBeta paragraph two.\n\nGamma paragraph three.'
    const chunks = chunkLocalKnowledgeText(text, { chunkSize: 32, overlap: 6 })
    expect(chunks.length).toBeGreaterThanOrEqual(2)
    for (const chunk of chunks) {
      expect(chunk.length).toBeGreaterThan(0)
      expect(chunk.length).toBeLessThanOrEqual(32)
    }
    // Second chunk carries trailing overlap from first chunk.
    const firstTail = chunks[0]!.slice(-6)
    expect(chunks[1]!.startsWith(firstTail)).toBe(true)
  })

  it('rejects invalid chunkSize or overlap >= chunkSize to prevent infinite loops', () => {
    expect(() => chunkLocalKnowledgeText('hello', { chunkSize: 0 })).toThrow(RangeError)
    expect(() => chunkLocalKnowledgeText('hello', { chunkSize: Number.NaN })).toThrow(RangeError)
    expect(() => chunkLocalKnowledgeText('hello', { chunkSize: 10, overlap: 10 })).toThrow(
      RangeError
    )
    expect(() => chunkLocalKnowledgeText('hello', { chunkSize: 10, overlap: -1 })).toThrow(
      RangeError
    )
  })
})

describe('readBoundedLocalKnowledgeFile & ingestion security boundaries (L2)', () => {
  it('enforces max file size n-1 / n / n+1 and skips 0-byte empty notes cleanly', async () => {
    const root = await createTempRoot()
    const dbDir = await createTempRoot()
    const engine = await createRealEngineInDir(dbDir)
    const maxBytes = 64

    const emptyPath = path.join(root, 'empty.md')
    const minusOnePath = path.join(root, 'n-minus-1.md')
    const exactPath = path.join(root, 'n-exact.md')
    const plusOnePath = path.join(root, 'n-plus-1.md')

    await writeFile(emptyPath, '', 'utf8')
    await writeFile(minusOnePath, 'a'.repeat(maxBytes - 1), 'utf8')
    await writeFile(exactPath, 'b'.repeat(maxBytes), 'utf8')
    await writeFile(plusOnePath, 'c'.repeat(maxBytes + 1), 'utf8')

    const emptyResult = await ingestLocalKnowledgeFile(engine, {
      rootDir: root,
      filePath: emptyPath,
      maxFileBytes: maxBytes
    })
    expect(emptyResult).toMatchObject({
      status: 'skipped',
      reason: 'empty-content',
      bytesRead: 0,
      chunksIndexed: 0
    })

    const minusOne = await readBoundedLocalKnowledgeFile(root, minusOnePath, {
      maxFileBytes: maxBytes
    })
    expect(minusOne.bytesRead).toBe(maxBytes - 1)

    const exact = await readBoundedLocalKnowledgeFile(root, exactPath, {
      maxFileBytes: maxBytes
    })
    expect(exact.bytesRead).toBe(maxBytes)

    await expect(
      readBoundedLocalKnowledgeFile(root, plusOnePath, { maxFileBytes: maxBytes })
    ).rejects.toThrow('LOCAL_KNOWLEDGE_FILE_TOO_LARGE')
  })

  it('rejects path traversal, file symlinks, symlinked directories, disallowed extensions, and binary data', async () => {
    const root = await createTempRoot()
    const outside = await createTempRoot()

    const outsideSecret = path.join(outside, 'secret.md')
    const insideTarget = path.join(root, 'real.md')
    const symlinkOutside = path.join(root, 'escape-link.md')
    const symlinkInside = path.join(root, 'local-link.md')
    const symlinkDir = path.join(root, 'linked-dir')
    const binaryNote = path.join(root, 'binary.txt')
    const disallowedBin = path.join(root, 'payload.exe')

    await writeFile(outsideSecret, '# Secret\noutside root', 'utf8')
    await writeFile(insideTarget, '# Real\ninside root', 'utf8')
    await symlink(outsideSecret, symlinkOutside)
    await symlink(insideTarget, symlinkInside)
    await symlink(outside, symlinkDir)
    await writeFile(binaryNote, Buffer.from([0x68, 0x69, 0x00, 0x21]))
    await writeFile(disallowedBin, 'echo nope', 'utf8')

    await expect(readBoundedLocalKnowledgeFile(root, '../secret.md')).rejects.toThrow(
      'LOCAL_KNOWLEDGE_PATH_OUTSIDE_ROOT'
    )
    await expect(readBoundedLocalKnowledgeFile(root, outsideSecret)).rejects.toThrow(
      'LOCAL_KNOWLEDGE_PATH_OUTSIDE_ROOT'
    )
    await expect(readBoundedLocalKnowledgeFile(root, symlinkOutside)).rejects.toThrow(
      'LOCAL_KNOWLEDGE_SYMLINK_REJECTED'
    )
    await expect(readBoundedLocalKnowledgeFile(root, symlinkInside)).rejects.toThrow(
      'LOCAL_KNOWLEDGE_SYMLINK_REJECTED'
    )
    await expect(
      readBoundedLocalKnowledgeFile(root, path.join(symlinkDir, 'secret.md'))
    ).rejects.toThrow('LOCAL_KNOWLEDGE_SYMLINK_REJECTED')
    await expect(readBoundedLocalKnowledgeFile(root, binaryNote)).rejects.toThrow(
      'LOCAL_KNOWLEDGE_BINARY_FILE_REJECTED'
    )
    await expect(readBoundedLocalKnowledgeFile(root, disallowedBin)).rejects.toThrow(
      'LOCAL_KNOWLEDGE_UNSUPPORTED_EXTENSION'
    )
  })

  it('ingests local Markdown notes and ContextHygiene artifacts end-to-end into LocalKnowledgeEngine', async () => {
    const root = await createTempRoot()
    const dbDir = await createTempRoot()
    const engine = await createRealEngineInDir(dbDir)

    await mkdir(path.join(root, 'notes'), { recursive: true })
    const notePath = path.join(root, 'notes', 'hybrid-arch.md')
    await writeFile(
      notePath,
      '# Hybrid Retrieval Architecture\n\nParagraph one explains SQLite FTS5 indexing.\n\nParagraph two explains local EmbeddingGemma float32 vectors.',
      'utf8'
    )

    const fileIngest = await ingestLocalKnowledgeFile(engine, {
      rootDir: root,
      filePath: 'notes/hybrid-arch.md',
      chunkSize: 80,
      chunkOverlap: 16
    })
    expect(fileIngest.status).toBe('indexed')
    if (fileIngest.status !== 'indexed') throw new Error('expected indexed result')
    expect(fileIngest.indexResult.document.title).toBe('Hybrid Retrieval Architecture')
    expect(fileIngest.chunksIndexed).toBeGreaterThanOrEqual(2)

    const recalled = await engine.search({
      query: 'architecture overview',
      permissionScope: 'host:local-notes'
    })
    expect(recalled.status).toBe('ok')
    expect(recalled.hits.length).toBeGreaterThan(0)
    expect(recalled.hits[0]?.document.title).toBe('Hybrid Retrieval Architecture')

    // ContextHygiene artifact ingestion: boundary + recall.
    const emptyArtifact = await ingestContextHygieneArtifact(engine, {
      sessionId: 'sess-1',
      title: 'Empty Summary',
      content: '   '
    })
    expect(emptyArtifact).toEqual({
      status: 'skipped',
      reason: 'empty-content',
      bytesRead: 3,
      chunksIndexed: 0
    })

    await expect(
      ingestContextHygieneArtifact(engine, {
        sessionId: 'sess-1',
        title: 'Oversized Summary',
        content: 'x'.repeat(33),
        maxBytes: 32
      })
    ).rejects.toThrow('LOCAL_KNOWLEDGE_CONTENT_TOO_LARGE')

    const artifactIngest = await ingestContextHygieneArtifact(engine, {
      sessionId: 'sess-1',
      artifactId: 'compression-1',
      title: 'Session Architecture Summary',
      content: 'Decided to reuse primary SQLite embeddings table for architecture notes.',
      maxBytes: 128
    })
    expect(artifactIngest.status).toBe('indexed')

    const artifactSearch = await engine.search({
      query: 'SQLite embeddings',
      permissionScope: 'host:context-hygiene',
      sourceType: 'session'
    })
    expect(artifactSearch.status).toBe('ok')
    expect(artifactSearch.hits).toHaveLength(1)
    expect(artifactSearch.hits[0]?.document.sourceType).toBe('session')
  })
})
