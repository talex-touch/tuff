import type { H3Event } from 'h3'
import { Buffer } from 'node:buffer'
import { getHeader } from 'h3'
import { createSyncError } from './syncErrors'

export const MAX_SYNC_CONTROL_JSON_BYTES = 16 * 1024
export const MAX_SYNC_CHUNKED_MANIFEST_BYTES = 256 * 1024
export const MAX_SYNC_CHUNK_UPLOAD_BYTES = 1024 * 1024 + 64 * 1024
export const MAX_SYNC_BLOB_UPLOAD_BYTES = 5 * 1024 * 1024 + 64 * 1024

function rejectTooLarge(): never {
  throw createSyncError('SYNC_INVALID_PAYLOAD', 413, 'Request payload exceeds maximum allowed size')
}

function toBoundedBytes(value: unknown, maxBytes: number): Uint8Array | null {
  if (value === undefined || value === null)
    return null
  let bytes: Uint8Array
  if (value instanceof Uint8Array) {
    bytes = value
  }
  else if (value instanceof ArrayBuffer) {
    bytes = new Uint8Array(value)
  }
  else if (ArrayBuffer.isView(value)) {
    bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  else if (typeof value === 'string') {
    bytes = Buffer.from(value, 'utf8')
  }
  else {
    bytes = Buffer.from(JSON.stringify(value), 'utf8')
  }
  if (bytes.byteLength > maxBytes)
    rejectTooLarge()
  return bytes
}

async function readWebStreamBounded(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      if (!value || value.byteLength === 0)
        continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        rejectTooLarge()
      }
      chunks.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

async function readNodeStreamBounded(req: AsyncIterable<Uint8Array | string>, maxBytes: number): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const raw of req) {
    const chunk = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : Buffer.from(raw)
    total += chunk.byteLength
    if (total > maxBytes) {
      const destroyable = req as unknown as { destroy?: () => void }
      if (typeof destroyable.destroy === 'function')
        destroyable.destroy()
      rejectTooLarge()
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, total)
}

export async function readBoundedRawBody(event: H3Event, maxBytes: number): Promise<Uint8Array> {
  const contentLengthHeader = getHeader(event, 'content-length')
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes)
      rejectTooLarge()
  }

  const cachedBytes = toBoundedBytes((event as { _requestBody?: unknown })._requestBody, maxBytes)
  if (cachedBytes !== null)
    return cachedBytes

  // Nitro's cloudflare-module preset passes the Worker request payload via node-mock-http's
  // `event.node.req.body` (a Buffer) without implementing `Readable.asyncIterator`.
  const nodeReq = event.node?.req as (typeof event.node.req & { body?: unknown }) | undefined
  if (nodeReq && 'body' in nodeReq && nodeReq.body !== undefined) {
    const mockBytes = toBoundedBytes(nodeReq.body, maxBytes)
    if (mockBytes !== null)
      return mockBytes
  }

  const webRequest = (event as { web?: { request?: Request } }).web?.request
  if (webRequest?.body)
    return readWebStreamBounded(webRequest.body, maxBytes)

  if (nodeReq && Symbol.asyncIterator in nodeReq)
    return readNodeStreamBounded(nodeReq as AsyncIterable<Uint8Array | string>, maxBytes)

  return new Uint8Array(0)
}

export async function readBoundedJsonBody<T = Record<string, unknown>>(event: H3Event, maxBytes: number): Promise<T> {
  const bytes = await readBoundedRawBody(event, maxBytes)
  if (bytes.byteLength === 0)
    return {} as T
  try {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    return JSON.parse(text) as T
  }
  catch {
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Invalid JSON payload')
  }
}

export async function readBoundedFormData(event: H3Event, maxBytes: number): Promise<FormData> {
  const contentType = getHeader(event, 'content-type')
  if (!contentType)
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Missing Content-Type header')
  const bytes = await readBoundedRawBody(event, maxBytes)
  try {
    const body = Buffer.from(bytes)
    return await new Response(body, { headers: { 'content-type': contentType } }).formData()
  }
  catch {
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Invalid multipart form payload')
  }
}
