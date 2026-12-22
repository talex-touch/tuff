/**
 * Content-addressed two-phase attachment staging store and non-image model payload
 * projector (`L046`, aligned with T3 `t3_attachment_prepare_upload`,
 * `t3_attachment_discard`, and `t3_thread_send_attachments`).
 *
 * Guarantees:
 *   - Exact T3 bounds: images (gif/jpeg/png/webp) <= 10 MiB, files <= 50 MiB,
 *     max 8 attachments/message, pasted-text folding threshold > 4000 chars.
 *   - Atomic content-addressed SHA-256 writes with reference counting & exact-byte check.
 *   - Zero idle timers when no pending uploads exist; clean TTL GC + explicit `sweepExpired()`.
 *   - Non-image attachments (text, code, CSV, Markdown, JSON, PDF, binaries) are NEVER
 *     silently dropped when projecting to model payloads.
 */

import { Buffer } from 'node:buffer'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { detectRasterImageMime } from './html-preview-service'

export const ATTACHMENT_ALLOWED_IMAGE_MIMES = [
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp'
] as const

export const ATTACHMENT_MAX_IMAGE_BYTES = 10 * 1024 * 1024 // 10,485,760
export const ATTACHMENT_MAX_FILE_BYTES = 50 * 1024 * 1024 // 52,428,800
export const ATTACHMENT_MAX_PER_MESSAGE = 8
export const ATTACHMENT_MAX_MESSAGE_CHARS = 120_000
export const ATTACHMENT_PASTED_TEXT_FOLD_CHARS = 4_000
export const ATTACHMENT_DEFAULT_TTL_MS = 15 * 60 * 1000
export const ATTACHMENT_MODEL_TEXT_PREVIEW_MAX_BYTES = 64 * 1024

export type AttachmentKind = 'image' | 'file'
export type AttachmentState = 'pending' | 'uploaded' | 'sent' | 'discarded' | 'expired'

export interface AttachmentSourceTag {
  _tag: 'pasted-text'
}

export interface PrepareUploadInput {
  upload: {
    type: AttachmentKind
    name: string
    mimeType: string
    sizeBytes: number
  }
  threadId?: string
}

export interface PrepareUploadResult {
  ok: boolean
  attachmentId?: string
  uploadUrl?: string
  relativeUrl?: string
  uploadToken?: string
  expiresAt?: number
  maxBytes?: number
  expectedSizeBytes?: number
  errorCode?: string
  error?: string
}

export interface WriteUploadBytesResult {
  ok: boolean
  attachmentId?: string
  digest?: string
  sizeBytes?: number
  state?: AttachmentState
  errorCode?: string
  error?: string
}

export interface DiscardUploadResult {
  ok: boolean
  attachmentId?: string
  discarded: boolean
  errorCode?: string
  error?: string
}

export interface SendAttachmentDescriptor {
  type: AttachmentKind
  id: string
  name: string
  mimeType: string
  sizeBytes: number
  source?: AttachmentSourceTag
}

export interface SendAttachmentsRequest {
  threadId?: string
  message?: string
  attachments: SendAttachmentDescriptor[]
}

export type ModelAttachmentPayload =
  | {
      kind: 'image'
      attachmentId: string
      name: string
      mimeType: string
      sizeBytes: number
      dataUrl: string
      sha256: string
    }
  | {
      kind: 'text'
      attachmentId: string
      name: string
      mimeType: string
      sizeBytes: number
      textContent: string
      lineCount: number
      truncated: boolean
      sha256: string
      source?: AttachmentSourceTag
    }
  | {
      kind: 'pdf'
      attachmentId: string
      name: string
      mimeType: string
      sizeBytes: number
      pdfVersion: string
      estimatedPageCount: number
      title?: string
      author?: string
      textPreview: string
      truncated: boolean
      sha256: string
    }
  | {
      kind: 'binary'
      attachmentId: string
      name: string
      mimeType: string
      sizeBytes: number
      sha256: string
      summary: string
    }

export interface SendAttachmentsResult {
  ok: boolean
  messageId?: string
  threadId?: string
  attachmentIds?: string[]
  modelPayloads?: ModelAttachmentPayload[]
  errorCode?: string
  error?: string
}

export interface StagedAttachmentRecord {
  id: string
  type: AttachmentKind
  name: string
  mimeType: string
  sizeBytes: number
  state: AttachmentState
  createdAt: number
  expiresAt: number | null
  threadId?: string
  digest?: string
  source?: AttachmentSourceTag
}

export interface AttachmentBlobStorage {
  write: (digest: string, data: Buffer) => Promise<void>
  read: (digest: string) => Promise<Buffer | null>
  remove: (digest: string) => Promise<void>
}

export function createMemoryAttachmentBlobStorage(): AttachmentBlobStorage {
  const blobs = new Map<string, Buffer>()
  return {
    async write(digest, data) {
      blobs.set(digest, Buffer.from(data))
    },
    async read(digest) {
      const hit = blobs.get(digest)
      return hit ? Buffer.from(hit) : null
    },
    async remove(digest) {
      blobs.delete(digest)
    }
  }
}

export function createDiskAttachmentBlobStorage(rootDir: string): AttachmentBlobStorage {
  const pathFor = (digest: string): string => {
    if (!/^[0-9a-f]{64}$/.test(digest)) {
      throw new Error('ATTACHMENT_INVALID_DIGEST')
    }
    return join(rootDir, `${digest}.blob`)
  }
  return {
    async write(digest, data) {
      await mkdir(rootDir, { recursive: true })
      const finalPath = pathFor(digest)
      const tempPath = `${finalPath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
      await writeFile(tempPath, data)
      await rename(tempPath, finalPath)
    },
    async read(digest) {
      try {
        return await readFile(pathFor(digest))
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        if (code === 'ENOENT') return null
        throw error
      }
    },
    async remove(digest) {
      try {
        await unlink(pathFor(digest))
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        if (code !== 'ENOENT') throw error
      }
    }
  }
}

export interface AttachmentTimers {
  setTimeout: (cb: () => void, ms: number) => ReturnType<typeof globalThis.setTimeout>
  clearTimeout: (handle: ReturnType<typeof globalThis.setTimeout>) => void
}

const defaultAttachmentTimers: AttachmentTimers = {
  setTimeout: (cb, ms) => {
    const handle = globalThis.setTimeout(cb, ms)
    handle.unref?.()
    return handle
  },
  clearTimeout: (handle) => globalThis.clearTimeout(handle)
}

export interface AttachmentStagingServiceOptions {
  storage?: AttachmentBlobStorage
  storageDir?: string
  uploadBaseUrl?: string
  ttlMs?: number
  now?: () => number
  timers?: AttachmentTimers
  onDeliverMessage?: (delivery: {
    messageId: string
    threadId: string
    message?: string
    attachments: StagedAttachmentRecord[]
    modelPayloads: ModelAttachmentPayload[]
  }) => Promise<void> | void
}

const ALLOWED_IMAGE_MIME_SET = new Set<string>(ATTACHMENT_ALLOWED_IMAGE_MIMES)

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.less',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.vue',
  '.py',
  '.rb',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.swift',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.sh',
  '.bash',
  '.zsh',
  '.sql',
  '.graphql',
  '.log',
  '.ini',
  '.conf',
  '.env',
  '.diff',
  '.patch',
  '.svg'
])

const TEXT_MIME_PREFIXES = ['text/']
const TEXT_EXACT_MIMES = new Set([
  'application/json',
  'application/ld+json',
  'application/xml',
  'application/xhtml+xml',
  'application/javascript',
  'application/typescript',
  'application/x-yaml',
  'application/yaml',
  'application/toml',
  'application/sql',
  'application/x-sh',
  'image/svg+xml'
])

function stripControlChars(input: string, keepWhitespace: boolean): string {
  let out = ''
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    const isWhitespace = code === 0x09 || code === 0x0a || code === 0x0d
    const isControl = code <= 0x1f || (!keepWhitespace && code === 0x7f)
    if (isControl && !(keepWhitespace && isWhitespace)) continue
    out += input[i]
  }
  return out
}

function sanitizeAttachmentName(rawName: string): string {
  const base = basename(rawName.replace(/\\/g, '/').trim())
  const cleaned = stripControlChars(base, false).slice(0, 255)
  return cleaned
}

function truncateUtf8Safe(input: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(input, 'utf8') <= maxBytes) {
    return { text: input, truncated: false }
  }
  let bytes = 0
  let cutIndex = 0
  for (let i = 0; i < input.length; ) {
    const cp = input.codePointAt(i)!
    const step = cp > 0xffff ? 2 : 1
    const charBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4
    if (bytes + charBytes > maxBytes) break
    bytes += charBytes
    i += step
    cutIndex = i
  }
  return { text: input.slice(0, cutIndex), truncated: true }
}

function looksLikeUtf8Text(buffer: Buffer): boolean {
  const sampleLen = Math.min(buffer.byteLength, 4096)
  if (sampleLen === 0) return true
  let nonPrintable = 0
  for (let i = 0; i < sampleLen; i += 1) {
    const b = buffer[i]!
    if (b === 0) return false
    if (b < 0x09 || (b > 0x0d && b < 0x20)) {
      nonPrintable += 1
    }
  }
  return nonPrintable / sampleLen < 0.05
}

function isPdfBuffer(mimeType: string, name: string, bytes: Buffer): boolean {
  if (mimeType.toLowerCase() === 'application/pdf' || extname(name).toLowerCase() === '.pdf') {
    return true
  }
  return bytes.byteLength >= 5 && bytes.subarray(0, 5).toString('ascii') === '%PDF-'
}

function unescapePdfLiteral(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\([()\\])/g, '$1')
}

function extractPdfInfoField(latin1: string, field: 'Title' | 'Author'): string | undefined {
  const pattern = new RegExp(`/${field}\\s*\\(([^)]{1,256})\\)`)
  const match = pattern.exec(latin1)
  if (!match) return undefined
  const decoded = stripControlChars(unescapePdfLiteral(match[1] ?? ''), true).trim()
  return decoded || undefined
}

function extractStructuredPdfMetadataAndPreview(bytes: Buffer): {
  pdfVersion: string
  estimatedPageCount: number
  title?: string
  author?: string
  textPreview: string
  truncated: boolean
} {
  // Inspect up to 512 KiB of raw PDF structure to stay fast & bounded
  const scanLimit = Math.min(bytes.byteLength, 512 * 1024)
  const latin1 = bytes.subarray(0, scanLimit).toString('latin1')

  const versionMatch = /^%PDF-(\d+\.\d+)/.exec(latin1)
  const pdfVersion = versionMatch?.[1] ?? 'unknown'

  const pageMatches = latin1.match(/\/Type\s*\/Page\b(?!s)/g)
  const estimatedPageCount = Math.max(pageMatches ? pageMatches.length : 0, 1)

  const title = extractPdfInfoField(latin1, 'Title')
  const author = extractPdfInfoField(latin1, 'Author')

  // Extract readable text literals from PDF Tj / TJ text operators inside BT...ET blocks
  const textFragments: string[] = []
  const btBlockRe = /BT\b([\s\S]*?)ET\b/g
  for (const block of latin1.matchAll(btBlockRe)) {
    const inner = block[1] ?? ''
    const literalRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*(?:Tj|'|")/g
    for (const m of inner.matchAll(literalRe)) {
      const cleaned = unescapePdfLiteral(m[1] ?? '').trim()
      if (cleaned) textFragments.push(cleaned)
    }
    const tjArrayRe = /\[([^\]]+)\]\s*TJ/g
    for (const arr of inner.matchAll(tjArrayRe)) {
      const items: string[] = []
      for (const m of (arr[1] ?? '').matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)) {
        const chunk = unescapePdfLiteral(m[1] ?? '')
        if (chunk) items.push(chunk)
      }
      if (items.length > 0) textFragments.push(items.join(''))
    }
    if (textFragments.join('\n').length > ATTACHMENT_MODEL_TEXT_PREVIEW_MAX_BYTES) break
  }

  const rawPreview = textFragments.join('\n').trim()
  const preview = truncateUtf8Safe(rawPreview, ATTACHMENT_MODEL_TEXT_PREVIEW_MAX_BYTES)

  return {
    pdfVersion,
    estimatedPageCount,
    ...(title ? { title } : {}),
    ...(author ? { author } : {}),
    textPreview: preview.text,
    truncated: preview.truncated || scanLimit < bytes.byteLength
  }
}

export function shouldFoldPastedText(text: string): boolean {
  return typeof text === 'string' && text.length > ATTACHMENT_PASTED_TEXT_FOLD_CHARS
}

/**
 * Projects any staged attachment (image, text/code/CSV/Markdown/JSON, PDF, or binary)
 * into a structured model-ready payload. Never drops non-image attachments!
 */
export function buildModelAttachmentPayload(
  record: Pick<
    StagedAttachmentRecord,
    'id' | 'type' | 'name' | 'mimeType' | 'sizeBytes' | 'source' | 'digest'
  >,
  bytes: Buffer
): ModelAttachmentPayload {
  const sha256 = record.digest ?? createHash('sha256').update(bytes).digest('hex')
  const normalizedMime = record.mimeType.trim().toLowerCase()

  if (record.type === 'image' && ALLOWED_IMAGE_MIME_SET.has(normalizedMime)) {
    return {
      kind: 'image',
      attachmentId: record.id,
      name: record.name,
      mimeType: normalizedMime,
      sizeBytes: bytes.byteLength,
      dataUrl: `data:${normalizedMime};base64,${bytes.toString('base64')}`,
      sha256
    }
  }

  if (isPdfBuffer(normalizedMime, record.name, bytes)) {
    const pdf = extractStructuredPdfMetadataAndPreview(bytes)
    return {
      kind: 'pdf',
      attachmentId: record.id,
      name: record.name,
      mimeType: 'application/pdf',
      sizeBytes: bytes.byteLength,
      ...pdf,
      sha256
    }
  }

  const ext = extname(record.name).toLowerCase()
  const isTextDeclared =
    TEXT_MIME_PREFIXES.some((prefix) => normalizedMime.startsWith(prefix)) ||
    TEXT_EXACT_MIMES.has(normalizedMime) ||
    TEXT_EXTENSIONS.has(ext) ||
    record.source?._tag === 'pasted-text'

  if (isTextDeclared || looksLikeUtf8Text(bytes)) {
    const decoded = bytes.toString('utf8')
    const bounded = truncateUtf8Safe(decoded, ATTACHMENT_MODEL_TEXT_PREVIEW_MAX_BYTES)
    const lineCount = decoded.length === 0 ? 0 : decoded.split(/\r?\n/).length
    return {
      kind: 'text',
      attachmentId: record.id,
      name: record.name,
      mimeType: normalizedMime || 'text/plain',
      sizeBytes: bytes.byteLength,
      textContent: bounded.text,
      lineCount,
      truncated: bounded.truncated,
      sha256,
      ...(record.source ? { source: record.source } : {})
    }
  }

  return {
    kind: 'binary',
    attachmentId: record.id,
    name: record.name,
    mimeType: normalizedMime || 'application/octet-stream',
    sizeBytes: bytes.byteLength,
    sha256,
    summary: `Binary file "${record.name}" (${normalizedMime || 'application/octet-stream'}, ${bytes.byteLength} bytes, sha256=${sha256.slice(0, 12)})`
  }
}

interface InternalAttachmentEntry {
  record: StagedAttachmentRecord
  uploadToken: string
}

export class AttachmentStagingService {
  private readonly storage: AttachmentBlobStorage
  private readonly uploadBaseUrl: string
  private readonly ttlMs: number
  private readonly now: () => number
  private readonly timers: AttachmentTimers
  private readonly onDeliverMessage?: AttachmentStagingServiceOptions['onDeliverMessage']

  private readonly entries = new Map<string, InternalAttachmentEntry>()
  private readonly digestRefCount = new Map<string, number>()
  private gcTimer: ReturnType<typeof globalThis.setTimeout> | null = null
  private disposed = false

  constructor(options: AttachmentStagingServiceOptions = {}) {
    this.storage =
      options.storage ??
      (options.storageDir
        ? createDiskAttachmentBlobStorage(options.storageDir)
        : createDiskAttachmentBlobStorage(join(tmpdir(), 'tuff-attachments-staging')))
    this.uploadBaseUrl = (
      options.uploadBaseUrl ?? 'http://127.0.0.1/api/attachments/upload'
    ).replace(/\/+$/, '')
    this.ttlMs = Math.max(1_000, Math.floor(options.ttlMs ?? ATTACHMENT_DEFAULT_TTL_MS))
    this.now = options.now ?? (() => Date.now())
    this.timers = options.timers ?? defaultAttachmentTimers
    this.onDeliverMessage = options.onDeliverMessage
  }

  prepareUpload(input: PrepareUploadInput): PrepareUploadResult {
    if (this.disposed) {
      return {
        ok: false,
        errorCode: 'ATTACHMENT_SERVICE_DISPOSED',
        error: 'ATTACHMENT_SERVICE_DISPOSED: attachment staging service has been disposed.'
      }
    }

    const upload = input?.upload
    if (!upload || (upload.type !== 'image' && upload.type !== 'file')) {
      return {
        ok: false,
        errorCode: 'ATTACHMENT_INVALID_TYPE',
        error: 'ATTACHMENT_INVALID_TYPE: upload.type must be "image" or "file".'
      }
    }

    const name = typeof upload.name === 'string' ? sanitizeAttachmentName(upload.name) : ''
    if (!name) {
      return {
        ok: false,
        errorCode: 'ATTACHMENT_INVALID_NAME',
        error: 'ATTACHMENT_INVALID_NAME: upload.name must be a non-empty file name.'
      }
    }

    const mimeType = typeof upload.mimeType === 'string' ? upload.mimeType.trim().toLowerCase() : ''
    if (!mimeType) {
      return {
        ok: false,
        errorCode: 'ATTACHMENT_INVALID_MIME',
        error: 'ATTACHMENT_INVALID_MIME: upload.mimeType is required.'
      }
    }

    const maxBytes =
      upload.type === 'image' ? ATTACHMENT_MAX_IMAGE_BYTES : ATTACHMENT_MAX_FILE_BYTES

    if (upload.type === 'image' && !ALLOWED_IMAGE_MIME_SET.has(mimeType)) {
      return {
        ok: false,
        errorCode: 'ATTACHMENT_UNSUPPORTED_IMAGE_MIME',
        error: `ATTACHMENT_UNSUPPORTED_IMAGE_MIME: image mimeType must be one of ${ATTACHMENT_ALLOWED_IMAGE_MIMES.join(', ')}.`
      }
    }

    if (
      typeof upload.sizeBytes !== 'number' ||
      !Number.isInteger(upload.sizeBytes) ||
      upload.sizeBytes < 1 ||
      upload.sizeBytes > maxBytes
    ) {
      return {
        ok: false,
        errorCode: 'ATTACHMENT_SIZE_OUT_OF_RANGE',
        error: `ATTACHMENT_SIZE_OUT_OF_RANGE: ${upload.type} sizeBytes must be an integer between 1 and ${maxBytes}.`
      }
    }

    const id = `att_${randomBytes(12).toString('hex')}`
    const uploadToken = randomBytes(16).toString('hex')
    const nowMs = this.now()
    const expiresAt = nowMs + this.ttlMs

    const record: StagedAttachmentRecord = {
      id,
      type: upload.type,
      name,
      mimeType,
      sizeBytes: upload.sizeBytes,
      state: 'pending',
      createdAt: nowMs,
      expiresAt,
      ...(input.threadId ? { threadId: input.threadId } : {})
    }

    this.entries.set(id, { record, uploadToken })
    this.scheduleNextSweep()

    const relativeUrl = `/api/attachments/upload/${id}?token=${uploadToken}`
    return {
      ok: true,
      attachmentId: id,
      uploadUrl: `${this.uploadBaseUrl}/${id}?token=${uploadToken}`,
      relativeUrl,
      uploadToken,
      expiresAt,
      maxBytes,
      expectedSizeBytes: upload.sizeBytes
    }
  }

  async writeUploadBytes(
    attachmentId: string,
    bytes: Buffer | Uint8Array,
    options?: { uploadToken?: string }
  ): Promise<WriteUploadBytesResult> {
    const entry = this.entries.get(attachmentId)
    if (!entry) {
      return {
        ok: false,
        errorCode: 'ATTACHMENT_NOT_FOUND',
        error: `ATTACHMENT_NOT_FOUND: unknown attachment "${attachmentId}".`
      }
    }

    if (entry.record.expiresAt !== null && this.now() >= entry.record.expiresAt) {
      await this.expireEntry(attachmentId)
      return {
        ok: false,
        errorCode: 'ATTACHMENT_EXPIRED',
        error: `ATTACHMENT_EXPIRED: upload window for "${attachmentId}" has expired.`
      }
    }

    if (entry.record.state !== 'pending') {
      return {
        ok: false,
        errorCode: 'ATTACHMENT_INVALID_STATE',
        error: `ATTACHMENT_INVALID_STATE: cannot write bytes while attachment is in state "${entry.record.state}".`
      }
    }

    if (options?.uploadToken !== undefined) {
      const provided = Buffer.from(options.uploadToken, 'utf8')
      const expected = Buffer.from(entry.uploadToken, 'utf8')
      if (provided.byteLength !== expected.byteLength || !timingSafeEqual(provided, expected)) {
        return {
          ok: false,
          errorCode: 'ATTACHMENT_TOKEN_INVALID',
          error: 'ATTACHMENT_TOKEN_INVALID: upload token does not match.'
        }
      }
    }

    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
    if (buffer.byteLength !== entry.record.sizeBytes) {
      return {
        ok: false,
        errorCode: 'ATTACHMENT_SIZE_MISMATCH',
        error: `ATTACHMENT_SIZE_MISMATCH: expected exactly ${entry.record.sizeBytes} bytes, received ${buffer.byteLength} bytes.`
      }
    }

    if (entry.record.type === 'image') {
      const detectedMime = detectRasterImageMime(buffer)
      if (!detectedMime || detectedMime !== entry.record.mimeType) {
        return {
          ok: false,
          errorCode: 'ATTACHMENT_MIME_MISMATCH',
          error: `ATTACHMENT_MIME_MISMATCH: image magic bytes (${detectedMime ?? 'unknown'}) do not match declared "${entry.record.mimeType}".`
        }
      }
    }

    const digest = createHash('sha256').update(buffer).digest('hex')
    await this.storage.write(digest, buffer)
    this.digestRefCount.set(digest, (this.digestRefCount.get(digest) ?? 0) + 1)

    entry.record.digest = digest
    entry.record.state = 'uploaded'

    return {
      ok: true,
      attachmentId,
      digest,
      sizeBytes: buffer.byteLength,
      state: 'uploaded'
    }
  }

  /**
   * Convenience helper for folding large pasted text (> 4000 chars) into a staged
   * content-addressed attachment tagged with `source: { _tag: 'pasted-text' }`.
   */
  async stagePastedText(
    text: string,
    options?: { name?: string; threadId?: string }
  ): Promise<{
    ok: boolean
    folded: boolean
    descriptor?: SendAttachmentDescriptor
    error?: string
  }> {
    const buffer = Buffer.from(text, 'utf8')
    if (buffer.byteLength === 0 || buffer.byteLength > ATTACHMENT_MAX_FILE_BYTES) {
      return {
        ok: false,
        folded: false,
        error: 'ATTACHMENT_SIZE_OUT_OF_RANGE: pasted text size is out of bounds.'
      }
    }
    const folded = shouldFoldPastedText(text)
    const name = sanitizeAttachmentName(options?.name ?? `pasted-text-${this.now()}.txt`)
    const prepared = this.prepareUpload({
      upload: {
        type: 'file',
        name,
        mimeType: 'text/plain',
        sizeBytes: buffer.byteLength
      },
      threadId: options?.threadId
    })
    if (!prepared.ok || !prepared.attachmentId) {
      return { ok: false, folded, error: prepared.error }
    }
    const written = await this.writeUploadBytes(prepared.attachmentId, buffer, {
      uploadToken: prepared.uploadToken
    })
    if (!written.ok) {
      return { ok: false, folded, error: written.error }
    }
    const entry = this.entries.get(prepared.attachmentId)
    if (entry) {
      entry.record.source = { _tag: 'pasted-text' }
    }
    return {
      ok: true,
      folded,
      descriptor: {
        type: 'file',
        id: prepared.attachmentId,
        name,
        mimeType: 'text/plain',
        sizeBytes: buffer.byteLength,
        source: { _tag: 'pasted-text' }
      }
    }
  }

  async discardUpload(attachmentId: string): Promise<DiscardUploadResult> {
    const entry = this.entries.get(attachmentId)
    if (!entry) {
      return {
        ok: false,
        discarded: false,
        errorCode: 'ATTACHMENT_NOT_FOUND',
        error: `ATTACHMENT_NOT_FOUND: unknown attachment "${attachmentId}".`
      }
    }

    if (entry.record.state === 'sent') {
      return {
        ok: false,
        attachmentId,
        discarded: false,
        errorCode: 'ATTACHMENT_ALREADY_SENT',
        error: `ATTACHMENT_ALREADY_SENT: cannot discard already-sent attachment "${attachmentId}".`
      }
    }

    if (entry.record.state === 'discarded' || entry.record.state === 'expired') {
      return {
        ok: false,
        attachmentId,
        discarded: false,
        errorCode: 'ATTACHMENT_INVALID_STATE',
        error: `ATTACHMENT_INVALID_STATE: attachment "${attachmentId}" is already ${entry.record.state}.`
      }
    }

    const digest = entry.record.digest
    entry.record.state = 'discarded'
    entry.record.expiresAt = null
    this.entries.delete(attachmentId)

    if (digest) {
      await this.releaseDigestRef(digest)
    }
    this.scheduleNextSweep()

    return {
      ok: true,
      attachmentId,
      discarded: true
    }
  }

  async sendAttachments(request: SendAttachmentsRequest): Promise<SendAttachmentsResult> {
    if (this.disposed) {
      return {
        ok: false,
        errorCode: 'ATTACHMENT_SERVICE_DISPOSED',
        error: 'ATTACHMENT_SERVICE_DISPOSED: attachment staging service has been disposed.'
      }
    }

    if (!Array.isArray(request.attachments) || request.attachments.length === 0) {
      return {
        ok: false,
        errorCode: 'ATTACHMENT_EMPTY_LIST',
        error: 'ATTACHMENT_EMPTY_LIST: attachments must contain 1..8 items.'
      }
    }
    if (request.attachments.length > ATTACHMENT_MAX_PER_MESSAGE) {
      return {
        ok: false,
        errorCode: 'ATTACHMENT_TOO_MANY',
        error: `ATTACHMENT_TOO_MANY: maximum of ${ATTACHMENT_MAX_PER_MESSAGE} attachments per message.`
      }
    }
    if (
      request.message !== undefined &&
      (typeof request.message !== 'string' || request.message.length > ATTACHMENT_MAX_MESSAGE_CHARS)
    ) {
      return {
        ok: false,
        errorCode: 'ATTACHMENT_MESSAGE_TOO_LARGE',
        error: `ATTACHMENT_MESSAGE_TOO_LARGE: message must be <= ${ATTACHMENT_MAX_MESSAGE_CHARS} characters.`
      }
    }

    const seenIds = new Set<string>()
    const resolvedEntries: Array<{
      entry: InternalAttachmentEntry
      descriptor: SendAttachmentDescriptor
      bytes: Buffer
    }> = []

    for (const item of request.attachments) {
      if (!item || typeof item.id !== 'string' || !item.id.trim()) {
        return {
          ok: false,
          errorCode: 'ATTACHMENT_INVALID_ITEM',
          error: 'ATTACHMENT_INVALID_ITEM: attachment id is required.'
        }
      }
      if (seenIds.has(item.id)) {
        return {
          ok: false,
          errorCode: 'ATTACHMENT_DUPLICATE_ID',
          error: `ATTACHMENT_DUPLICATE_ID: duplicate attachment "${item.id}" in single message.`
        }
      }
      seenIds.add(item.id)

      const maxBytes =
        item.type === 'image' ? ATTACHMENT_MAX_IMAGE_BYTES : ATTACHMENT_MAX_FILE_BYTES
      if (
        typeof item.sizeBytes !== 'number' ||
        !Number.isInteger(item.sizeBytes) ||
        item.sizeBytes < 0 ||
        item.sizeBytes > maxBytes
      ) {
        return {
          ok: false,
          errorCode: 'ATTACHMENT_SIZE_OUT_OF_RANGE',
          error: `ATTACHMENT_SIZE_OUT_OF_RANGE: attachment "${item.id}" sizeBytes exceeds limit.`
        }
      }

      const entry = this.entries.get(item.id)
      if (!entry) {
        return {
          ok: false,
          errorCode: 'ATTACHMENT_NOT_FOUND',
          error: `ATTACHMENT_NOT_FOUND: attachment "${item.id}" does not exist.`
        }
      }

      if (entry.record.expiresAt !== null && this.now() >= entry.record.expiresAt) {
        await this.expireEntry(item.id)
        return {
          ok: false,
          errorCode: 'ATTACHMENT_EXPIRED',
          error: `ATTACHMENT_EXPIRED: attachment "${item.id}" has expired.`
        }
      }

      if (entry.record.state === 'pending' || !entry.record.digest) {
        return {
          ok: false,
          errorCode: 'ATTACHMENT_NOT_UPLOADED',
          error: `ATTACHMENT_NOT_UPLOADED: attachment "${item.id}" has not received uploaded bytes yet.`
        }
      }

      if (entry.record.state !== 'uploaded') {
        return {
          ok: false,
          errorCode: 'ATTACHMENT_INVALID_STATE',
          error: `ATTACHMENT_INVALID_STATE: attachment "${item.id}" is in state "${entry.record.state}".`
        }
      }

      if (entry.record.sizeBytes !== item.sizeBytes) {
        return {
          ok: false,
          errorCode: 'ATTACHMENT_SIZE_MISMATCH',
          error: `ATTACHMENT_SIZE_MISMATCH: attachment "${item.id}" sizeBytes mismatch.`
        }
      }

      const bytes = await this.storage.read(entry.record.digest)
      if (!bytes) {
        return {
          ok: false,
          errorCode: 'ATTACHMENT_BLOB_MISSING',
          error: `ATTACHMENT_BLOB_MISSING: stored bytes for "${item.id}" are missing.`
        }
      }

      resolvedEntries.push({ entry, descriptor: item, bytes })
    }

    const threadId = request.threadId?.trim() || 'default'
    const messageId = `msg_${randomBytes(10).toString('hex')}`
    const modelPayloads: ModelAttachmentPayload[] = []
    const committedRecords: StagedAttachmentRecord[] = []

    for (const { entry, descriptor, bytes } of resolvedEntries) {
      entry.record.state = 'sent'
      entry.record.expiresAt = null
      entry.record.threadId = threadId
      if (descriptor.source?._tag === 'pasted-text') {
        entry.record.source = { _tag: 'pasted-text' }
      }
      committedRecords.push({ ...entry.record })
      modelPayloads.push(buildModelAttachmentPayload(entry.record, bytes))
    }

    this.scheduleNextSweep()

    if (this.onDeliverMessage) {
      await this.onDeliverMessage({
        messageId,
        threadId,
        ...(request.message !== undefined ? { message: request.message } : {}),
        attachments: committedRecords,
        modelPayloads
      })
    }

    return {
      ok: true,
      messageId,
      threadId,
      attachmentIds: committedRecords.map((r) => r.id),
      modelPayloads
    }
  }

  async getAttachment(attachmentId: string): Promise<{
    record: StagedAttachmentRecord
    bytes: Buffer | null
    modelPayload: ModelAttachmentPayload | null
  } | null> {
    const entry = this.entries.get(attachmentId)
    if (!entry) return null
    const bytes = entry.record.digest ? await this.storage.read(entry.record.digest) : null
    const modelPayload = bytes ? buildModelAttachmentPayload(entry.record, bytes) : null
    return {
      record: { ...entry.record },
      bytes,
      modelPayload
    }
  }

  async sweepExpired(): Promise<{ sweptCount: number; freedBytes: number }> {
    const nowMs = this.now()
    let sweptCount = 0
    let freedBytes = 0

    for (const [id, entry] of [...this.entries.entries()]) {
      if (entry.record.expiresAt !== null && nowMs >= entry.record.expiresAt) {
        const freed = await this.expireEntry(id)
        sweptCount += 1
        freedBytes += freed
      }
    }

    this.scheduleNextSweep()
    return { sweptCount, freedBytes }
  }

  hasActiveGcTimer(): boolean {
    return this.gcTimer !== null
  }

  getPendingCount(): number {
    let count = 0
    for (const entry of this.entries.values()) {
      if (entry.record.expiresAt !== null) count += 1
    }
    return count
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.gcTimer !== null) {
      this.timers.clearTimeout(this.gcTimer)
      this.gcTimer = null
    }
  }

  private async expireEntry(attachmentId: string): Promise<number> {
    const entry = this.entries.get(attachmentId)
    if (!entry) return 0
    const digest = entry.record.digest
    const size = entry.record.sizeBytes
    entry.record.state = 'expired'
    entry.record.expiresAt = null
    this.entries.delete(attachmentId)
    if (digest) {
      const removed = await this.releaseDigestRef(digest)
      return removed ? size : 0
    }
    return 0
  }

  private async releaseDigestRef(digest: string): Promise<boolean> {
    const current = this.digestRefCount.get(digest) ?? 0
    if (current <= 1) {
      this.digestRefCount.delete(digest)
      await this.storage.remove(digest)
      return true
    }
    this.digestRefCount.set(digest, current - 1)
    return false
  }

  private scheduleNextSweep(): void {
    if (this.gcTimer !== null) {
      this.timers.clearTimeout(this.gcTimer)
      this.gcTimer = null
    }
    if (this.disposed) return

    let earliestExpiry = Number.POSITIVE_INFINITY
    for (const entry of this.entries.values()) {
      if (entry.record.expiresAt !== null && entry.record.expiresAt < earliestExpiry) {
        earliestExpiry = entry.record.expiresAt
      }
    }

    if (!Number.isFinite(earliestExpiry)) {
      // Zero idle timer when no pending/uncommitted uploads remain.
      return
    }

    const delayMs = Math.max(10, earliestExpiry - this.now())
    this.gcTimer = this.timers.setTimeout(() => {
      this.gcTimer = null
      void this.sweepExpired()
    }, delayMs)
  }
}
