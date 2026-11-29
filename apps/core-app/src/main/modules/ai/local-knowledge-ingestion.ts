import type { KnowledgeSourceType } from '@talex-touch/utils/types/intelligence'
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  LocalIndexDocumentInput,
  LocalIndexDocumentResult,
  LocalKnowledgeEngine
} from './intelligence-local-knowledge-engine'

/** Default bounded file size limit for host local knowledge ingestion (1 MiB). */
export const DEFAULT_INGEST_MAX_FILE_BYTES = 1024 * 1024
/** Hard ceiling for host local knowledge ingestion regardless of caller override (4 MiB). */
export const HARD_MAX_INGEST_FILE_BYTES = 4 * 1024 * 1024
/** Default target chunk length in characters. */
export const DEFAULT_INGEST_CHUNK_SIZE = 1_600
/** Default overlap in characters between adjacent ingested chunks. */
export const DEFAULT_INGEST_CHUNK_OVERLAP = 200

export const DEFAULT_INGEST_ALLOWED_EXTENSIONS: readonly string[] = [
  '.md',
  '.markdown',
  '.mdx',
  '.txt',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.csv',
  '.log'
]

export interface KnowledgeChunkingOptions {
  readonly chunkSize?: number
  readonly overlap?: number
}

export interface BoundedLocalKnowledgeFile {
  readonly canonicalRoot: string
  readonly canonicalPath: string
  readonly relativePath: string
  readonly extension: string
  readonly bytesRead: number
  readonly content: string
  readonly updatedAt: number
}

export interface ReadBoundedLocalKnowledgeFileOptions {
  readonly maxFileBytes?: number
  readonly allowedExtensions?: readonly string[]
}

export interface IngestLocalFileInput {
  readonly rootDir: string
  readonly filePath: string
  readonly id?: string
  readonly title?: string
  readonly sourceType?: KnowledgeSourceType
  readonly sourceUri?: string
  readonly permissionScope?: string
  readonly metadata?: Record<string, unknown>
  readonly maxFileBytes?: number
  readonly allowedExtensions?: readonly string[]
  readonly chunkSize?: number
  readonly chunkOverlap?: number
}

export interface IngestContextArtifactInput {
  readonly sessionId: string
  readonly artifactId?: string
  readonly title: string
  readonly content: string
  readonly sourceUri?: string
  readonly permissionScope?: string
  readonly metadata?: Record<string, unknown>
  readonly maxBytes?: number
  readonly chunkSize?: number
  readonly chunkOverlap?: number
}

export type IngestLocalDocumentResult =
  | {
      readonly status: 'indexed' | 'degraded'
      readonly degradedReason?: string
      readonly canonicalPath?: string
      readonly bytesRead: number
      readonly chunksIndexed: number
      readonly indexResult: LocalIndexDocumentResult
    }
  | {
      readonly status: 'skipped'
      readonly reason: 'empty-content'
      readonly canonicalPath?: string
      readonly bytesRead: number
      readonly chunksIndexed: 0
    }

function resolveMaxBytes(value: number | undefined): number {
  if (value === undefined) return DEFAULT_INGEST_MAX_FILE_BYTES
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError('LOCAL_KNOWLEDGE_INVALID_MAX_BYTES')
  }
  return Math.min(Math.floor(value), HARD_MAX_INGEST_FILE_BYTES)
}

function resolveChunkSize(value: number | undefined): number {
  if (value === undefined) return DEFAULT_INGEST_CHUNK_SIZE
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new RangeError('LOCAL_KNOWLEDGE_INVALID_CHUNK_SIZE')
  }
  return Math.floor(value)
}

function resolveChunkOverlap(
  value: number | undefined,
  chunkSize: number,
  defaultZero: boolean
): number {
  if (value === undefined) {
    return defaultZero ? 0 : Math.min(DEFAULT_INGEST_CHUNK_OVERLAP, Math.floor(chunkSize / 4))
  }
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    Math.floor(value) >= chunkSize
  ) {
    throw new RangeError('LOCAL_KNOWLEDGE_INVALID_CHUNK_OVERLAP')
  }
  return Math.floor(value)
}

function sliceWithOverlap(text: string, chunkSize: number, overlap: number): string[] {
  const chunks: string[] = []
  const step = chunkSize - overlap
  let start = 0
  while (start < text.length) {
    const end = Math.min(text.length, start + chunkSize)
    const slice = text.slice(start, end)
    if (slice.length > 0) chunks.push(slice)
    if (end >= text.length) break
    start += step
  }
  return chunks
}

/**
 * Deterministic bounded text chunker supporting paragraph packing and character overlap.
 * Guarantees every emitted chunk satisfies `1 <= chunk.length <= chunkSize`.
 */
export function chunkLocalKnowledgeText(
  content: string,
  options: KnowledgeChunkingOptions = {}
): string[] {
  const chunkSize = resolveChunkSize(options.chunkSize)
  const overlap = resolveChunkOverlap(options.overlap, chunkSize, false)

  const normalized = String(content || '')
    .replace(/\r\n?/g, '\n')
    .trim()
  if (!normalized) return []
  if (normalized.length <= chunkSize) return [normalized]

  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)

  const chunks: string[] = []
  let current = ''

  for (const paragraph of paragraphs) {
    if (!current) {
      if (paragraph.length <= chunkSize) {
        current = paragraph
        continue
      }
      const pieces = sliceWithOverlap(paragraph, chunkSize, overlap)
      for (let index = 0; index < pieces.length - 1; index += 1) {
        chunks.push(pieces[index]!)
      }
      current = pieces[pieces.length - 1] ?? ''
      continue
    }

    const joined = `${current}\n\n${paragraph}`
    if (joined.length <= chunkSize) {
      current = joined
      continue
    }

    const completed = current
    chunks.push(completed)
    const tail = overlap > 0 ? completed.slice(-Math.min(overlap, completed.length)) : ''

    if (paragraph.length > chunkSize) {
      const combined = tail ? `${tail}\n\n${paragraph}` : paragraph
      const pieces = sliceWithOverlap(combined, chunkSize, overlap)
      for (let index = 0; index < pieces.length - 1; index += 1) {
        chunks.push(pieces[index]!)
      }
      current = pieces[pieces.length - 1] ?? ''
      continue
    }

    if (tail) {
      const maxTailLen = chunkSize - paragraph.length - 2
      if (maxTailLen > 0) {
        current = `${tail.slice(-maxTailLen)}\n\n${paragraph}`
        continue
      }
    }
    current = paragraph
  }

  if (current) {
    chunks.push(current)
  }

  return chunks
}

function isWithinDirectory(rootPath: string, candidatePath: string): boolean {
  const rel = path.relative(rootPath, candidatePath)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

function resolveRelativePathWithinRoot(
  providedRoot: string,
  canonicalRoot: string,
  filePath: string
): string {
  if (!filePath || typeof filePath !== 'string' || filePath.includes('\0')) {
    throw new Error('LOCAL_KNOWLEDGE_INVALID_FILE_PATH')
  }

  if (!path.isAbsolute(filePath)) {
    const resolved = path.resolve(canonicalRoot, filePath)
    if (!isWithinDirectory(canonicalRoot, resolved)) {
      throw new Error('LOCAL_KNOWLEDGE_PATH_OUTSIDE_ROOT')
    }
    return path.relative(canonicalRoot, resolved)
  }

  const resolvedFile = path.resolve(filePath)
  if (isWithinDirectory(canonicalRoot, resolvedFile)) {
    return path.relative(canonicalRoot, resolvedFile)
  }

  const resolvedProvidedRoot = path.resolve(providedRoot)
  if (isWithinDirectory(resolvedProvidedRoot, resolvedFile)) {
    return path.relative(resolvedProvidedRoot, resolvedFile)
  }

  throw new Error('LOCAL_KNOWLEDGE_PATH_OUTSIDE_ROOT')
}

async function assertNoSymlinkSegments(canonicalRoot: string, relativePath: string): Promise<void> {
  const segments = relativePath.split(path.sep).filter(Boolean)
  if (segments.length === 0) {
    throw new Error('LOCAL_KNOWLEDGE_INVALID_FILE_PATH')
  }
  let current = canonicalRoot
  for (const segment of segments) {
    current = path.join(current, segment)
    const details = await lstat(current)
    if (details.isSymbolicLink()) {
      throw new Error('LOCAL_KNOWLEDGE_SYMLINK_REJECTED')
    }
  }
}

function deriveTitleFromMarkdownOrFile(content: string, canonicalPath: string): string {
  const headingMatch = content.match(/^\s*#\s+(.+?)\s*$/m)
  if (headingMatch?.[1]) {
    const heading = headingMatch[1].replace(/\s+#*$/, '').trim()
    if (heading) return heading
  }
  const base = path.basename(canonicalPath, path.extname(canonicalPath)).trim()
  return base || path.basename(canonicalPath)
}

function stableIngestionId(prefix: string, seed: string): string {
  return `${prefix}_${crypto.createHash('sha256').update(seed).digest('hex').slice(0, 20)}`
}

/**
 * Host-only bounded reader for local Markdown/text knowledge files.
 * Enforces canonical root containment, rejects symlink segments and O_NOFOLLOW escapes,
 * checks extension allowlist, rejects NUL-containing binary data, and caps bytes read.
 */
export async function readBoundedLocalKnowledgeFile(
  rootDir: string,
  filePath: string,
  options: ReadBoundedLocalKnowledgeFileOptions = {}
): Promise<BoundedLocalKnowledgeFile> {
  if (!rootDir || typeof rootDir !== 'string' || rootDir.includes('\0')) {
    throw new Error('LOCAL_KNOWLEDGE_INVALID_ROOT_DIR')
  }

  const maxFileBytes = resolveMaxBytes(options.maxFileBytes)
  const allowedExtensions = new Set(
    (options.allowedExtensions ?? DEFAULT_INGEST_ALLOWED_EXTENSIONS).map((ext) =>
      ext.trim().toLowerCase()
    )
  )

  const canonicalRoot = await realpath(rootDir)
  const rootStats = await lstat(canonicalRoot)
  if (!rootStats.isDirectory()) {
    throw new Error('LOCAL_KNOWLEDGE_ROOT_NOT_DIRECTORY')
  }

  const relativePath = resolveRelativePathWithinRoot(rootDir, canonicalRoot, filePath)
  const targetPath = path.join(canonicalRoot, relativePath)
  const extension = path.extname(targetPath).toLowerCase()
  if (allowedExtensions.size > 0 && !allowedExtensions.has(extension)) {
    throw new Error(`LOCAL_KNOWLEDGE_UNSUPPORTED_EXTENSION: ${extension || '(none)'}`)
  }

  await assertNoSymlinkSegments(canonicalRoot, relativePath)

  const canonicalPath = await realpath(targetPath)
  if (!isWithinDirectory(canonicalRoot, canonicalPath)) {
    throw new Error('LOCAL_KNOWLEDGE_PATH_OUTSIDE_ROOT')
  }

  const handle = await open(canonicalPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const before = await handle.stat()
    if (!before.isFile()) {
      throw new Error('LOCAL_KNOWLEDGE_NOT_REGULAR_FILE')
    }
    if (before.size > maxFileBytes) {
      throw new Error(`LOCAL_KNOWLEDGE_FILE_TOO_LARGE: exceeds ${maxFileBytes} bytes`)
    }

    const chunks: Buffer[] = []
    let bytesRead = 0
    const scratch = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(1, maxFileBytes + 1)))

    for (;;) {
      const remainingAllowance = maxFileBytes + 1 - bytesRead
      const toRead = Math.min(scratch.length, remainingAllowance)
      if (toRead <= 0) break
      const result = await handle.read(scratch, 0, toRead, bytesRead)
      if (result.bytesRead === 0) break
      bytesRead += result.bytesRead
      if (bytesRead > maxFileBytes) {
        throw new Error(`LOCAL_KNOWLEDGE_FILE_TOO_LARGE: exceeds ${maxFileBytes} bytes`)
      }
      chunks.push(Buffer.from(scratch.subarray(0, result.bytesRead)))
    }

    const after = await handle.stat()
    if (after.dev !== before.dev || after.ino !== before.ino) {
      throw new Error('LOCAL_KNOWLEDGE_FILE_CHANGED')
    }

    const buffer = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, bytesRead)
    if (buffer.includes(0)) {
      throw new Error('LOCAL_KNOWLEDGE_BINARY_FILE_REJECTED')
    }

    return {
      canonicalRoot,
      canonicalPath,
      relativePath,
      extension,
      bytesRead,
      content: buffer.toString('utf8'),
      updatedAt: after.mtimeMs
    }
  } finally {
    await handle.close()
  }
}

/**
 * Host-only ingestion helper for indexing a bounded local Markdown/text note into `LocalKnowledgeEngine`.
 */
export async function ingestLocalKnowledgeFile(
  engine: Pick<LocalKnowledgeEngine, 'indexDocument'>,
  input: IngestLocalFileInput
): Promise<IngestLocalDocumentResult> {
  const file = await readBoundedLocalKnowledgeFile(input.rootDir, input.filePath, {
    maxFileBytes: input.maxFileBytes,
    allowedExtensions: input.allowedExtensions
  })

  const chunkSize = resolveChunkSize(input.chunkSize)
  const chunkOverlap = resolveChunkOverlap(input.chunkOverlap, chunkSize, false)
  const chunks = chunkLocalKnowledgeText(file.content, {
    chunkSize,
    overlap: chunkOverlap
  })

  if (chunks.length === 0) {
    return {
      status: 'skipped',
      reason: 'empty-content',
      canonicalPath: file.canonicalPath,
      bytesRead: file.bytesRead,
      chunksIndexed: 0
    }
  }

  const permissionScope = input.permissionScope ?? 'host:local-notes'
  const sourceType = input.sourceType ?? 'file'
  const sourceUri = input.sourceUri ?? pathToFileURL(file.canonicalPath).href
  const documentId =
    input.id ?? stableIngestionId('kfile', `${permissionScope}:${file.canonicalPath}`)
  const title =
    input.title?.trim() || deriveTitleFromMarkdownOrFile(file.content, file.canonicalPath)

  const docInput: LocalIndexDocumentInput = {
    id: documentId,
    sourceType,
    sourceUri,
    title,
    content: file.content,
    permissionScope,
    chunkSize,
    chunkOverlap,
    precomputedChunks: chunks,
    metadata: {
      ...(input.metadata ?? {}),
      ingestedFrom: 'local-file',
      relativePath: file.relativePath,
      extension: file.extension,
      bytesRead: file.bytesRead,
      fileUpdatedAt: file.updatedAt
    }
  }

  const indexResult = await engine.indexDocument(docInput)
  return {
    status: indexResult.status === 'ok' ? 'indexed' : 'degraded',
    degradedReason: indexResult.degradedReason,
    canonicalPath: file.canonicalPath,
    bytesRead: file.bytesRead,
    chunksIndexed: indexResult.chunks.length,
    indexResult
  }
}

/**
 * Host-only ingestion helper for indexing ContextHygiene session summaries or artifacts
 * into `LocalKnowledgeEngine` with bounded size and deterministic overlap chunking.
 */
export async function ingestContextHygieneArtifact(
  engine: Pick<LocalKnowledgeEngine, 'indexDocument'>,
  input: IngestContextArtifactInput
): Promise<IngestLocalDocumentResult> {
  const sessionId = String(input.sessionId || '').trim()
  if (!sessionId) {
    throw new Error('LOCAL_KNOWLEDGE_SESSION_ID_REQUIRED')
  }
  const title = String(input.title || '').trim()
  if (!title) {
    throw new Error('LOCAL_KNOWLEDGE_TITLE_REQUIRED')
  }

  const maxBytes = resolveMaxBytes(input.maxBytes)
  const rawContent = String(input.content || '')
  const bytesRead = Buffer.byteLength(rawContent, 'utf8')
  if (bytesRead > maxBytes) {
    throw new Error(`LOCAL_KNOWLEDGE_CONTENT_TOO_LARGE: exceeds ${maxBytes} bytes`)
  }
  if (rawContent.includes('\0')) {
    throw new Error('LOCAL_KNOWLEDGE_BINARY_CONTENT_REJECTED')
  }

  const chunkSize = resolveChunkSize(input.chunkSize)
  const chunkOverlap = resolveChunkOverlap(input.chunkOverlap, chunkSize, false)
  const chunks = chunkLocalKnowledgeText(rawContent, {
    chunkSize,
    overlap: chunkOverlap
  })

  if (chunks.length === 0) {
    return {
      status: 'skipped',
      reason: 'empty-content',
      bytesRead,
      chunksIndexed: 0
    }
  }

  const permissionScope = input.permissionScope ?? 'host:context-hygiene'
  const artifactKey = input.artifactId?.trim() || 'summary'
  const documentId = stableIngestionId('kctx', `${permissionScope}:${sessionId}:${artifactKey}`)

  const docInput: LocalIndexDocumentInput = {
    id: documentId,
    sourceType: 'session',
    sourceUri:
      input.sourceUri ??
      `context-hygiene://session/${encodeURIComponent(sessionId)}/${encodeURIComponent(artifactKey)}`,
    title,
    content: rawContent,
    permissionScope,
    chunkSize,
    chunkOverlap,
    precomputedChunks: chunks,
    metadata: {
      ...(input.metadata ?? {}),
      ingestedFrom: 'context-hygiene',
      sessionId,
      artifactId: artifactKey,
      bytesRead
    }
  }

  const indexResult = await engine.indexDocument(docInput)
  return {
    status: indexResult.status === 'ok' ? 'indexed' : 'degraded',
    degradedReason: indexResult.degradedReason,
    bytesRead,
    chunksIndexed: indexResult.chunks.length,
    indexResult
  }
}
