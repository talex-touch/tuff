import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import credits from '../server/api/credits/summary.get'
import subscription from '../server/api/subscription/status.get'
import attest from '../server/api/v1/devices/attest.post'
import register from '../server/api/v1/keys/register.post'
import list from '../server/api/v1/keys/list.get'
import quotas from '../server/api/v1/quotas/index.get'
import handshake from '../server/api/v1/sync/handshake.post'
import prepareChunked from '../server/api/v1/sync/blobs/prepare-chunked.post'
import pull from '../server/api/v1/sync/pull.get'
import push from '../server/api/v1/sync/push.post'
import cors from '../server/middleware/cors'
import { createAppToken } from '../server/utils/auth'
import { upsertDeviceAttestation } from '../server/utils/deviceAttestStore'
import {
  commitSyncBlobChunks,
  getSyncBlob,
  prepareSyncBlobChunks,
  pushSyncItemsV1,
  reconcileSyncBlobsV1,
  uploadSyncBlob,
  uploadSyncBlobChunk,
} from '../server/utils/syncStoreV1'
import { createMemoryR2, createSqliteD1Database, createTestEvent, seedTestUser } from './helpers/test-runtime'

async function setup() {
  const db = createSqliteD1Database()
  const r2 = createMemoryR2()
  const user = await seedTestUser(db, { email: 'sync@example.test' })
  const deviceId = 'desktop-device'
  const token = await createAppToken(createTestEvent({ db }), user.id, { deviceId })
  const headers = { 'authorization': `Bearer ${token}`, 'x-device-id': deviceId }
  const event = (body?: unknown, syncToken?: string, url?: string) => createTestEvent({
    db,
    r2,
    method: body === undefined ? 'GET' : 'POST',
    url,
    body,
    headers: syncToken ? { ...headers, 'x-sync-token': syncToken } : headers,
  })
  return { db, r2, userId: user.id, deviceId, event }
}

function digest(data: string) {
  return createHash('sha256').update(data).digest('hex')
}

describe('CoreApp cloud API', () => {
  it('accepts sync preflight and exposes the download checksum', async () => {
    const event = createTestEvent({ method: 'OPTIONS', url: '/api/v1/sync/push' })
    await cors(event)
    expect(event.node.res.statusCode).toBe(204)
    expect(event.node.res.getHeader('access-control-allow-headers')).toContain('X-Sync-Token')
    expect(event.node.res.getHeader('access-control-expose-headers')).toContain('X-Content-Sha256')
  })

  it('binds attestation and keys to the app JWT and serves both account reads', async () => {
    const { event, deviceId, userId } = await setup()
    const wrongDevice = event({ machine_code_hash: 'hash' })
    wrongDevice.node.req.headers['x-device-id'] = 'another-device'
    await expect(attest(wrongDevice)).rejects.toMatchObject({ statusCode: 403 })
    await expect(attest(event({ machine_code_hash: 'hash' }))).resolves.toMatchObject({ ok: true, device_id: deviceId })
    await register(event({ key_type: 'uk', encrypted_key: 'encrypted' }))
    await expect(list(event())).resolves.toMatchObject({ keyrings: [{ device_id: deviceId }] })
    await expect(subscription(event())).resolves.toMatchObject({ plan: 'FREE', team: { id: `team_${userId}` } })
    await expect(credits(event())).resolves.toMatchObject({ teamContext: { id: `team_${userId}` } })
  })

  it('rotates one device session, rejects invalid pages and charges inline bytes', async () => {
    const { event } = await setup()
    const first = await handshake(event({}))
    const { sync_token: token } = await handshake(event({}))
    await expect(pull(event(undefined, first.sync_token))).rejects.toMatchObject({ data: { errorCode: 'SYNC_INVALID_TOKEN' } })
    await expect(pull(event(undefined, token, '/api/v1/sync/pull?limit=NaN'))).rejects.toMatchObject({ statusCode: 400 })
    const item = {
      item_id: 'note', type: 'note', schema_version: 1, updated_at: new Date().toISOString(),
      op_seq: 1, op_hash: 'op1', op_type: 'upsert', payload_size: 0, payload_enc: 'encrypted',
    }
    await expect(push(event({ items: [{ ...item, payload_size: -1 }] }, token))).rejects.toMatchObject({ statusCode: 400 })
    await expect(push(event({ items: [{ ...item, payload_enc: null, payload_ref: 'blob:missing' }] }, token))).rejects.toMatchObject({ statusCode: 400 })
    await expect(push(event({ items: [item] }, token))).resolves.toMatchObject({ ack_cursor: 1 })
    await expect(pull(event(undefined, token))).resolves.toMatchObject({ next_cursor: 1, items: [{ payload_size: 9 }] })
  })

  it('reserves one quota delta under concurrent uploads and handles re-encrypted versions', async () => {
    const { event, userId, r2 } = await setup()
    await Promise.all([quotas(event()), quotas(event())])
    const file = new File(['hello'], 'note')
    const options = { itemId: 'note', logicalVersion: 'v1', sha256: digest('hello') }
    const upload = () => uploadSyncBlob(event(), userId, file, options)
    const [first, second] = await Promise.all([upload(), upload()])
    expect(first.blobId).toBe(second.blobId)
    expect(r2.objects.size).toBe(1)
    await expect(quotas(event())).resolves.toMatchObject({ usage: { used_storage_bytes: 5, used_objects: 1 } })
    const next = await uploadSyncBlob(event(), userId, new File(['world'], 'note'), { ...options, sha256: digest('world') })
    expect(next.blobId).not.toBe(first.blobId)
    expect(next.sha256).toBe(digest('world'))
  })

  it('resumes a single concurrent chunk session, streams it and keeps pending shared chunks during GC', async () => {
    const { db, event, userId } = await setup()
    const { sync_token: token } = await handshake(event({}))
    const parts = ['abc', 'def']
    const chunks = parts.map((part, index) => ({ index, sha256: digest(part), sizeBytes: part.length }))
    const manifest = { itemId: 'note', logicalVersion: 'v1', sha256: digest('abcdef'), sizeBytes: 6, chunkSize: 1024 * 1024, chunks }
    const prepare = () => prepareSyncBlobChunks(event(), userId, manifest)
    const [first, second] = await Promise.all([prepare(), prepare()])
    expect(first.sessionId).toBe(second.sessionId)
    for (const chunk of first.missing)
      await uploadSyncBlobChunk(event(), userId, first.sessionId!, chunk, new File([parts[chunk.index]], 'chunk'))
    expect((await prepare()).missing).toEqual([])
    const blob = await commitSyncBlobChunks(event(), userId, first.sessionId!)
    const stored = await getSyncBlob(event(), userId, blob.blobId)
    expect(await new Response(stored!.body).text()).toBe('abcdef')
    const pending = await prepareSyncBlobChunks(event(), userId, { ...manifest, itemId: 'other' })
    db.sqlite.exec(`UPDATE sync_blobs_v1 SET created_at = '2001-01-01'; UPDATE sync_blob_chunks_v1 SET created_at = '2001-01-01'`)
    await reconcileSyncBlobsV1(event(), userId)
    const reused = await commitSyncBlobChunks(event(), userId, pending.sessionId!)
    const item = {
      item_id: 'other', type: 'note', schema_version: 1, updated_at: new Date().toISOString(),
      op_seq: 1, op_hash: 'op1', op_type: 'upsert', payload_size: 6, payload_ref: `blob:${reused.blobId}`,
    }
    await push(event({ items: [item] }, token))
    await expect(quotas(event())).resolves.toMatchObject({ usage: { used_storage_bytes: 6, used_objects: 1 } })
  })

  it('normalizes offset timestamps, empty deleted_at, staged object reservations, pending chunk quotas, and body limits', async () => {
    const { event, userId, deviceId } = await setup()
    const { sync_token: token } = await handshake(event({}))

    // Preserves persisted fingerprint_hash when omitted on subsequent attestations.
    await expect(upsertDeviceAttestation(event(), userId, deviceId, 'mc-1', 'fp-1')).resolves.toMatchObject({
      fingerprintHash: 'fp-1',
    })
    await expect(upsertDeviceAttestation(event(), userId, deviceId, 'mc-2')).resolves.toMatchObject({
      fingerprintHash: 'fp-1',
    })

    // Offset timestamp 09:30-01:00 (= 10:30Z) beats 10:00Z, and empty deleted_at normalizes to updated_at.
    await push(event({
      items: [{
        item_id: 'tz-note', type: 'note', schema_version: 1, updated_at: '2026-10-01T10:00:00Z',
        op_seq: 1, op_hash: 'tz-1', op_type: 'upsert', payload_size: 1, payload_enc: 'a',
      }],
    }, token))
    const tzRes = await push(event({
      items: [{
        item_id: 'tz-note', type: 'note', schema_version: 1, updated_at: '2026-10-01T09:30:00-01:00',
        deleted_at: '', op_seq: 2, op_hash: 'tz-2', op_type: 'delete',
      }],
    }, token))
    expect(tzRes.conflicts).toEqual([])
    const pulled = await pull(event(undefined, token))
    expect(pulled.items.find((i: any) => i.item_id === 'tz-note')).toMatchObject({
      updated_at: '2026-10-01T10:30:00.000Z',
      deleted_at: '2026-10-01T10:30:00.000Z',
    })

    // Oversized inline payload (> 1.9 MB) rejected before D1 bind even on a paid 5 MiB item_limit.
    await expect(pushSyncItemsV1(event(), userId, deviceId, [{
      item_id: 'huge-inline', type: 'note', schema_version: 1, updated_at: '2026-10-02T00:00:00Z',
      op_seq: 3, op_hash: 'huge', op_type: 'upsert', payload_enc: 'x'.repeat(1_950_000),
    }], {
      quota: {
        plan_tier: 'PRO',
        limits: { storage_limit_bytes: 100 * 1024 * 1024, object_limit: 50_000, item_limit: 5 * 1024 * 1024, device_limit: 3 },
        usage: { used_storage_bytes: 0, used_objects: 0, used_devices: 1 },
      },
    })).resolves.toMatchObject({ errorCode: 'SYNC_INVALID_PAYLOAD' })

    // Staged blob object reservation survives unrelated inline item push.
    const stagedBlob = await uploadSyncBlob(event(), userId, new File(['blob-data'], 'b'), {
      itemId: 'blob-item', logicalVersion: 'v1', sha256: digest('blob-data'),
    })
    await push(event({
      items: [{
        item_id: 'inline-other', type: 'note', schema_version: 1, updated_at: '2026-10-02T00:00:01Z',
        op_seq: 4, op_hash: 'inline-other', op_type: 'upsert', payload_enc: 'ok',
      }],
    }, token))
    await expect(quotas(event())).resolves.toMatchObject({ usage: { used_objects: 2 } })

    // Attaching the staged blob counts the blob-backed item only once.
    await push(event({
      items: [{
        item_id: 'blob-item', type: 'note', schema_version: 1, updated_at: '2026-10-02T00:00:02Z',
        op_seq: 5, op_hash: 'attach-blob', op_type: 'upsert', payload_ref: `blob:${stagedBlob.blobId}`,
      }],
    }, token))
    await expect(quotas(event())).resolves.toMatchObject({ usage: { used_objects: 2 } })

    // Pending uncommitted chunk storage is enforced against FREE 1 MiB limit before R2 write.
    const chunkA = 'a'.repeat(600 * 1024)
    const chunkB = 'b'.repeat(600 * 1024)
    const prepA = await prepareSyncBlobChunks(event(), userId, {
      itemId: 'chunk-a', logicalVersion: 'v1', sha256: digest(chunkA), sizeBytes: chunkA.length,
      chunkSize: 1024 * 1024, chunks: [{ index: 0, sha256: digest(chunkA), sizeBytes: chunkA.length }],
    })
    await uploadSyncBlobChunk(event(), userId, prepA.sessionId!, prepA.missing[0]!, new File([chunkA], 'a'))
    await expect(prepareSyncBlobChunks(event(), userId, {
      itemId: 'chunk-b', logicalVersion: 'v1', sha256: digest(chunkB), sizeBytes: chunkB.length,
      chunkSize: 1024 * 1024, chunks: [{ index: 0, sha256: digest(chunkB), sizeBytes: chunkB.length }],
    })).rejects.toMatchObject({ statusCode: 403, data: { errorCode: 'QUOTA_STORAGE_EXCEEDED' } })

    // Oversized JSON body to prepare-chunked is rejected with 413 even when Content-Length is absent.
    const oversizedNoLength = event({ padding: 'z'.repeat(300 * 1024) }, token)
    delete oversizedNoLength.node.req.headers['content-length']
    await expect(prepareChunked(oversizedNoLength)).rejects.toMatchObject({
      statusCode: 413,
      data: { errorCode: 'SYNC_INVALID_PAYLOAD' },
    })

    // Nitro cloudflare-module style `node.req.body` Buffer is read cleanly without asyncIterator.
    const cfMockEvent = event(undefined, token)
    cfMockEvent.node.req.method = 'POST'
    ;(cfMockEvent.node.req as unknown as { body: Buffer }).body = Buffer.from(JSON.stringify({}), 'utf8')
    await expect(prepareChunked(cfMockEvent)).rejects.toMatchObject({
      statusCode: 400,
      data: { errorCode: 'SYNC_INVALID_PAYLOAD' },
    })
  })
})
