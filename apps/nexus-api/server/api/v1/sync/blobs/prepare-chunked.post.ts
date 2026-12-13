import { defineEventHandler, getHeader } from 'h3'
import { requireAppAuth } from '../../../../utils/auth'
import { resolveBoundAppDeviceId } from '../../../../utils/syncDeviceAuth'
import { createSyncError } from '../../../../utils/syncErrors'
import { MAX_SYNC_CHUNKED_MANIFEST_BYTES, readBoundedJsonBody } from '../../../../utils/syncRequestLimits'
import {
  getSyncSession,
  MAX_CHUNKED_BLOB_BYTES,
  MAX_CHUNKED_BLOB_CHUNKS,
  prepareSyncBlobChunks,
  reconcileSyncBlobsV1,
  type SyncBlobChunkDescriptor
} from '../../../../utils/syncStoreV1'

const CHUNK_SIZE = 1024 * 1024

export default defineEventHandler(async (event) => {
  const { userId, deviceId: tokenDeviceId } = await requireAppAuth(event)
  const deviceId = resolveBoundAppDeviceId(event, tokenDeviceId)
  const syncToken = getHeader(event, 'x-sync-token')
  if (!syncToken)
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Missing sync session identity')
  await getSyncSession(event, userId, deviceId, syncToken)

  const body = await readBoundedJsonBody<Record<string, unknown>>(event, MAX_SYNC_CHUNKED_MANIFEST_BYTES)
  const itemId = typeof body?.item_id === 'string' ? body.item_id.trim() : ''
  const logicalVersion = typeof body?.logical_version === 'string' ? body.logical_version.trim() : ''
  const sha256 = typeof body?.sha256 === 'string' ? body.sha256.trim().toLowerCase() : ''
  const sizeBytes = Number(body?.size_bytes)
  const chunkSize = Number(body?.chunk_size)
  const rawChunks = Array.isArray(body?.chunks) ? body.chunks : []
  if (rawChunks.length > MAX_CHUNKED_BLOB_CHUNKS)
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Too many chunks')
  const chunks: SyncBlobChunkDescriptor[] = rawChunks.map((value) => {
    const row = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    return {
      index: Number(row.index),
      sha256: typeof row.sha256 === 'string' ? row.sha256.trim().toLowerCase() : '',
      sizeBytes: Number(row.size_bytes)
    }
  })
  const validChunks = chunks.length > 0
    && chunks.every((chunk, index) => (
      chunk.index === index
      && /^[a-f0-9]{64}$/.test(chunk.sha256)
      && Number.isSafeInteger(chunk.sizeBytes)
      && chunk.sizeBytes > 0
      && chunk.sizeBytes <= chunkSize
    ))
  if (
    !itemId
    || !logicalVersion
    || itemId.length > 512
    || logicalVersion.length > 256
    || !/^[a-f0-9]{64}$/.test(sha256)
    || !Number.isSafeInteger(sizeBytes)
    || sizeBytes <= 0
    || sizeBytes > MAX_CHUNKED_BLOB_BYTES
    || chunkSize !== CHUNK_SIZE
    || !validChunks
    || chunks.reduce((sum, chunk) => sum + chunk.sizeBytes, 0) !== sizeBytes
  ) {
    throw createSyncError('SYNC_INVALID_PAYLOAD', 400, 'Invalid chunked Blob preparation payload')
  }

  try {
    await reconcileSyncBlobsV1(event, userId)
  } catch {
    // Cleanup is best-effort; quota enforcement inside prepareSyncBlobChunks remains mandatory.
  }

  const result = await prepareSyncBlobChunks(event, userId, {
    itemId,
    logicalVersion,
    sha256,
    sizeBytes,
    chunkSize,
    chunks
  })
  return {
    action: result.action,
    blob_id: result.blob?.blobId,
    object_key: result.blob?.objectKey,
    sha256: result.blob?.sha256,
    size_bytes: result.blob?.sizeBytes,
    session_id: result.sessionId,
    missing: result.missing.map(chunk => ({
      index: chunk.index,
      sha256: chunk.sha256,
      size_bytes: chunk.sizeBytes
    }))
  }
})
