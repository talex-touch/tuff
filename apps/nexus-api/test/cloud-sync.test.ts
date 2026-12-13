import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import credits from '../server/api/credits/summary.get'
import subscription from '../server/api/subscription/status.get'
import attest from '../server/api/v1/devices/attest.post'
import register from '../server/api/v1/keys/register.post'
import list from '../server/api/v1/keys/list.get'
import quotas from '../server/api/v1/quotas/index.get'
import handshake from '../server/api/v1/sync/handshake.post'
import pull from '../server/api/v1/sync/pull.get'
import push from '../server/api/v1/sync/push.post'
import cors from '../server/middleware/cors'
import { createAppToken } from '../server/utils/auth'
import {
  commitSyncBlobChunks,
  getSyncBlob,
  prepareSyncBlobChunks,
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
})
