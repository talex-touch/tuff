import { createHash, randomUUID } from 'node:crypto'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Buffer } from 'node:buffer'
import { createLogger } from '../../utils/logger'

const attachmentLog = createLogger('RemoteCompanion:AttachmentStore')

export const COMPANION_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const COMPANION_FILE_MAX_BYTES = 50 * 1024 * 1024
export const COMPANION_ATTACHMENT_CHUNK_MAX_BYTES = 160 * 1024
export const COMPANION_MAX_STAGED_ATTACHMENTS = 64

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const ALLOWED_FILE_MIMES = new Set([
  ...IMAGE_MIMES,
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/xml',
  'text/html',
  'audio/webm',
  'audio/mp4',
  'audio/wav',
  'audio/ogg',
  'application/octet-stream'
])

export interface CompanionPreparedAttachment {
  uploadId: string
  attachmentId: string
  chunkSizeBytes: number
  expiresAt: number
}

export interface CompanionCommittedAttachment {
  attachmentId: string
  name: string
  mimeType: string
  sizeBytes: number
  sha256: string
  filePath: string
  kind: 'image' | 'file'
  createdAt: number
}

interface PendingUpload {
  uploadId: string
  attachmentId: string
  name: string
  mimeType: string
  kind: 'image' | 'file'
  expectedSizeBytes: number
  expectedSha256?: string
  chunks: Map<number, Buffer>
  receivedBytes: number
  createdAt: number
  expiresAt: number
}

function sanitizeFileName(raw: string): string {
  const base = path.basename(raw || 'attachment.bin').replace(/[^A-Za-z0-9._-]/g, '_')
  return base.slice(0, 120) || 'attachment.bin'
}

function decodeBase64(input: string): Buffer {
  const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/')
  return Buffer.from(normalized, 'base64')
}

/**
 * E2EE chunked binary attachment staging store (L092).
 *
 * Accepts 160 KiB encrypted-transport chunks (strictly under the 256 KiB WebSocket frame cap),
 * verifies SHA-256 digest and T3 size bounds (10 MiB images / 50 MiB files), and writes files to
 * an isolated staging directory for desktop multimodal sessions & Floating Notes.
 */
export class CompanionAttachmentStore {
  private readonly stagingDir: string
  private readonly pending = new Map<string, PendingUpload>()
  private readonly committed = new Map<string, CompanionCommittedAttachment>()

  constructor(stagingDir?: string) {
    this.stagingDir = stagingDir ?? path.join(os.tmpdir(), 'tuff-remote-companion-attachments')
  }

  prepare(input: {
    name: string
    mimeType: string
    sizeBytes: number
    sha256?: string
  }): CompanionPreparedAttachment {
    this.pruneExpired()
    const mimeType = (input.mimeType || 'application/octet-stream').trim().toLowerCase()
    const kind: 'image' | 'file' = IMAGE_MIMES.has(mimeType) ? 'image' : 'file'
    if (!ALLOWED_FILE_MIMES.has(mimeType) && !mimeType.startsWith('text/')) {
      throw new Error('COMPANION_ATTACHMENT_MIME_NOT_ALLOWED')
    }
    const maxBytes = kind === 'image' ? COMPANION_IMAGE_MAX_BYTES : COMPANION_FILE_MAX_BYTES
    if (
      !Number.isSafeInteger(input.sizeBytes) ||
      input.sizeBytes <= 0 ||
      input.sizeBytes > maxBytes
    ) {
      throw new Error('COMPANION_ATTACHMENT_SIZE_OUT_OF_RANGE')
    }
    const uploadId = `upl_${randomUUID()}`
    const attachmentId = `att_${randomUUID()}`
    const now = Date.now()
    const expiresAt = now + 10 * 60 * 1000
    this.pending.set(uploadId, {
      uploadId,
      attachmentId,
      name: sanitizeFileName(input.name),
      mimeType,
      kind,
      expectedSizeBytes: input.sizeBytes,
      expectedSha256: input.sha256?.trim().toLowerCase(),
      chunks: new Map(),
      receivedBytes: 0,
      createdAt: now,
      expiresAt
    })
    return {
      uploadId,
      attachmentId,
      chunkSizeBytes: COMPANION_ATTACHMENT_CHUNK_MAX_BYTES,
      expiresAt
    }
  }

  appendChunk(input: { uploadId: string; index: number; dataB64: string }): {
    uploadId: string
    index: number
    receivedBytes: number
    expectedSizeBytes: number
  } {
    const entry = this.pending.get(input.uploadId)
    if (!entry || entry.expiresAt <= Date.now()) {
      this.pending.delete(input.uploadId)
      throw new Error('COMPANION_ATTACHMENT_UPLOAD_NOT_FOUND')
    }
    if (!Number.isSafeInteger(input.index) || input.index < 0) {
      throw new Error('COMPANION_ATTACHMENT_INVALID_CHUNK_INDEX')
    }
    const bytes = decodeBase64(input.dataB64)
    if (bytes.byteLength === 0 || bytes.byteLength > COMPANION_ATTACHMENT_CHUNK_MAX_BYTES) {
      throw new Error('COMPANION_ATTACHMENT_CHUNK_TOO_LARGE')
    }
    const prev = entry.chunks.get(input.index)
    const nextTotal = entry.receivedBytes - (prev?.byteLength ?? 0) + bytes.byteLength
    if (nextTotal > entry.expectedSizeBytes) {
      throw new Error('COMPANION_ATTACHMENT_SIZE_MISMATCH')
    }
    entry.chunks.set(input.index, bytes)
    entry.receivedBytes = nextTotal
    return {
      uploadId: entry.uploadId,
      index: input.index,
      receivedBytes: entry.receivedBytes,
      expectedSizeBytes: entry.expectedSizeBytes
    }
  }

  async commit(input: {
    uploadId: string
    sha256?: string
  }): Promise<CompanionCommittedAttachment> {
    const entry = this.pending.get(input.uploadId)
    if (!entry) throw new Error('COMPANION_ATTACHMENT_UPLOAD_NOT_FOUND')
    if (entry.expiresAt <= Date.now()) {
      this.pending.delete(input.uploadId)
      throw new Error('COMPANION_ATTACHMENT_UPLOAD_EXPIRED')
    }
    const orderedKeys = [...entry.chunks.keys()].sort((a, b) => a - b)
    for (let i = 0; i < orderedKeys.length; i += 1) {
      if (orderedKeys[i] !== i) throw new Error('COMPANION_ATTACHMENT_MISSING_CHUNK')
    }
    const fullBuffer = Buffer.concat(
      orderedKeys.map((k) => entry.chunks.get(k)!),
      entry.receivedBytes
    )
    if (fullBuffer.byteLength !== entry.expectedSizeBytes) {
      throw new Error('COMPANION_ATTACHMENT_SIZE_MISMATCH')
    }
    const actualSha256 = createHash('sha256').update(fullBuffer).digest('hex')
    const expectedHash = (input.sha256 || entry.expectedSha256 || '').trim().toLowerCase()
    if (expectedHash && expectedHash !== actualSha256) {
      throw new Error('COMPANION_ATTACHMENT_SHA256_MISMATCH')
    }

    await mkdir(this.stagingDir, { recursive: true })
    const filePath = path.join(this.stagingDir, `${entry.attachmentId}_${entry.name}`)
    await writeFile(filePath, fullBuffer)

    this.pending.delete(entry.uploadId)
    const record: CompanionCommittedAttachment = {
      attachmentId: entry.attachmentId,
      name: entry.name,
      mimeType: entry.mimeType,
      sizeBytes: fullBuffer.byteLength,
      sha256: actualSha256,
      filePath,
      kind: entry.kind,
      createdAt: Date.now()
    }
    this.committed.set(record.attachmentId, record)
    await this.evictOverflow()
    return record
  }

  getCommitted(attachmentId: string): CompanionCommittedAttachment | undefined {
    return this.committed.get(attachmentId)
  }

  resolveMany(attachmentIds: readonly string[]): CompanionCommittedAttachment[] {
    const out: CompanionCommittedAttachment[] = []
    for (const id of attachmentIds) {
      const hit = this.committed.get(id)
      if (hit) out.push(hit)
    }
    return out
  }

  async dispose(): Promise<void> {
    this.pending.clear()
    for (const record of this.committed.values()) {
      await unlink(record.filePath).catch((error: NodeJS.ErrnoException) => {
        if (error?.code !== 'ENOENT') {
          attachmentLog.warn('Failed to unlink staged attachment on dispose', {
            meta: { code: error?.code ?? 'UNKNOWN' }
          })
        }
      })
    }
    this.committed.clear()
  }

  private pruneExpired(): void {
    const now = Date.now()
    for (const [id, item] of this.pending) {
      if (item.expiresAt <= now) this.pending.delete(id)
    }
  }

  private async evictOverflow(): Promise<void> {
    while (this.committed.size > COMPANION_MAX_STAGED_ATTACHMENTS) {
      const oldestKey = this.committed.keys().next().value
      if (!oldestKey) break
      const oldest = this.committed.get(oldestKey)
      this.committed.delete(oldestKey)
      if (oldest) {
        await unlink(oldest.filePath).catch((error: NodeJS.ErrnoException) => {
          if (error?.code !== 'ENOENT') {
            attachmentLog.warn('Failed to unlink evicted staged attachment', {
              meta: { code: error?.code ?? 'UNKNOWN' }
            })
          }
        })
      }
    }
  }
}
