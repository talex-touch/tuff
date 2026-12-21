import type { CompanionRpcMethod } from '@/protocol/types'

export const MOBILE_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const MOBILE_FILE_MAX_BYTES = 50 * 1024 * 1024
export const DEFAULT_UPLOAD_CHUNK_BYTES = 160 * 1024

export interface AttachmentRpcTransport {
  request: <TResult = unknown>(method: CompanionRpcMethod, params?: Record<string, unknown>) => Promise<TResult>
}

export interface UploadedAttachmentReceipt {
  attachmentId: string
  name: string
  mimeType: string
  sizeBytes: number
  sha256: string
  filePath?: string
  kind: 'image' | 'file'
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(binary)
}

async function readBlobBuffer(file: Blob): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') {
    return await file.arrayBuffer()
  }
  if (typeof FileReader !== 'undefined') {
    return await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = () => reject(new Error('ATTACHMENT_READ_FAILED'))
      reader.readAsArrayBuffer(file)
    })
  }
  return await new Response(file).arrayBuffer()
}

export async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('WEBCRYPTO_UNAVAILABLE')
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Chunked E2EE binary attachment uploader (L092):
 * Slices real `File`/`Blob` bytes into <=160 KiB chunks (strictly under the 256 KiB E2EE frame cap),
 * verifies SHA-256 end-to-end on the desktop host, and returns the staged `attachmentId`.
 */
export async function uploadEncryptedAttachment(
  transport: AttachmentRpcTransport,
  file: Blob & { name?: string },
  options: {
    name?: string
    mimeType?: string
    onProgress?: (ratio: number) => void
  } = {},
): Promise<UploadedAttachmentReceipt> {
  const name = options.name || file.name || `upload-${Date.now()}.bin`
  const mimeType = (options.mimeType || file.type || 'application/octet-stream').toLowerCase()
  const isImage = /^image\/(?:png|jpeg|webp|gif)$/.test(mimeType)
  const maxBytes = isImage ? MOBILE_IMAGE_MAX_BYTES : MOBILE_FILE_MAX_BYTES
  if (file.size <= 0 || file.size > maxBytes) {
    throw new Error(`Attachment "${name}" exceeds limit (${Math.round(maxBytes / (1024 * 1024))} MiB).`)
  }

  const buffer = await readBlobBuffer(file)
  const bytes = new Uint8Array(buffer)
  const sha256 = await computeSha256Hex(buffer)

  options.onProgress?.(0.05)

  const prepared = await transport.request<{
    uploadId: string
    attachmentId: string
    chunkSizeBytes?: number
  }>('attachments.prepare', {
    name,
    mimeType,
    sizeBytes: bytes.byteLength,
    sha256,
  })

  const chunkSize = Math.min(prepared.chunkSizeBytes || DEFAULT_UPLOAD_CHUNK_BYTES, DEFAULT_UPLOAD_CHUNK_BYTES)
  const totalChunks = Math.max(1, Math.ceil(bytes.byteLength / chunkSize))

  for (let index = 0; index < totalChunks; index += 1) {
    const slice = bytes.subarray(index * chunkSize, (index + 1) * chunkSize)
    await transport.request('attachments.chunk', {
      uploadId: prepared.uploadId,
      index,
      dataB64: bytesToBase64(slice),
    })
    options.onProgress?.(0.1 + 0.8 * ((index + 1) / totalChunks))
  }

  const committed = await transport.request<UploadedAttachmentReceipt>('attachments.commit', {
    uploadId: prepared.uploadId,
    sha256,
  })
  options.onProgress?.(1)
  return committed
}
