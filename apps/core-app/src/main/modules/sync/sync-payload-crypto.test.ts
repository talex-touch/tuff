import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import {
  SyncPayloadCrypto,
  SyncPayloadCryptoError,
  SYNC_PAYLOAD_CRYPTO_VERSION,
  type SyncPayloadCryptoStore
} from './sync-payload-crypto'

function createMemoryStore(): SyncPayloadCryptoStore {
  const values = new Map<string, string>()
  return {
    isAvailable: () => true,
    getValue: async (key) => values.get(key) ?? null,
    setValue: async (key, value) => {
      if (value === null) {
        values.delete(key)
      } else {
        values.set(key, value)
      }
      return true
    },
    wrapValue: (value) => ({
      backend: 'test-backend',
      value: `wrapped:${Buffer.from(value, 'utf-8').toString('base64')}`
    })
  }
}

function decodeEnvelope(payloadEnc: string): Record<string, unknown> {
  const encoded = payloadEnc.slice(`${SYNC_PAYLOAD_CRYPTO_VERSION}:`.length)
  return JSON.parse(Buffer.from(encoded, 'base64').toString('utf-8')) as Record<string, unknown>
}

function encodeEnvelope(envelope: Record<string, unknown>): string {
  return `${SYNC_PAYLOAD_CRYPTO_VERSION}:${Buffer.from(JSON.stringify(envelope), 'utf-8').toString('base64')}`
}

async function expectDecryptFailure(crypto: SyncPayloadCrypto, payloadEnc: string): Promise<void> {
  await expect(crypto.decrypt(payloadEnc)).rejects.toMatchObject({
    code: expect.stringMatching(/^SYNC_PAYLOAD_/)
  })
}

describe('SyncPayloadCrypto', () => {
  it('encrypts payloads with non-deterministic enc:v1 envelopes', async () => {
    const crypto = new SyncPayloadCrypto(createMemoryStore())
    const rawText = JSON.stringify({ secret: 'business-json', count: 1 })

    const first = await crypto.encrypt(rawText)
    const second = await crypto.encrypt(rawText)

    expect(first.payloadEnc).toMatch(/^enc:v1:/)
    expect(second.payloadEnc).toMatch(/^enc:v1:/)
    expect(first.payloadEnc).not.toBe(second.payloadEnc)
    expect(first.payloadEnc).not.toContain('business-json')
    expect(second.payloadEnc).not.toContain('business-json')
  })

  it('decrypts encrypted and empty payloads', async () => {
    const crypto = new SyncPayloadCrypto(createMemoryStore())

    const encrypted = await crypto.encrypt('hello sync')
    await expect(crypto.decrypt(encrypted.payloadEnc)).resolves.toEqual({
      rawText: 'hello sync',
      requiresMigrationRewrite: false
    })

    const empty = await crypto.encrypt('')
    await expect(crypto.decrypt(empty.payloadEnc)).resolves.toEqual({
      rawText: '',
      requiresMigrationRewrite: false
    })
  })

  it('rejects ciphertext, nonce, and tag tampering', async () => {
    const crypto = new SyncPayloadCrypto(createMemoryStore())
    const encrypted = await crypto.encrypt(JSON.stringify({ secret: 'tamper-me' }))
    const envelope = decodeEnvelope(encrypted.payloadEnc)

    await expectDecryptFailure(
      crypto,
      encodeEnvelope({
        ...envelope,
        c: Buffer.from('tampered-ciphertext', 'utf-8').toString('base64')
      })
    )
    await expectDecryptFailure(
      crypto,
      encodeEnvelope({
        ...envelope,
        n: Buffer.from('bad-nonce', 'utf-8').toString('base64')
      })
    )
    await expectDecryptFailure(
      crypto,
      encodeEnvelope({
        ...envelope,
        t: Buffer.from('bad-tag', 'utf-8').toString('base64')
      })
    )
  })

  it('keeps b64 as a read-only migration fallback before E2EE initialization and rejects downgrade after', async () => {
    const crypto = new SyncPayloadCrypto(createMemoryStore())
    const migrationPayload = `b64:${Buffer.from('migration text', 'utf-8').toString('base64')}`

    await expect(crypto.decrypt(migrationPayload)).resolves.toEqual({
      rawText: 'migration text',
      requiresMigrationRewrite: true
    })

    // Once E2EE key is initialized via encrypt(), plaintext b64 downgrade is rejected
    await crypto.encrypt('initialized')
    await expect(crypto.decrypt(migrationPayload)).rejects.toMatchObject({
      code: 'SYNC_PAYLOAD_PLAINTEXT_DOWNGRADE_REJECTED'
    })
  })

  it('rejects unsupported plain payload formats', async () => {
    const crypto = new SyncPayloadCrypto(createMemoryStore())

    await expect(crypto.decrypt('{"secret":"plain"}')).rejects.toBeInstanceOf(
      SyncPayloadCryptoError
    )
    await expect(crypto.decrypt('{"secret":"plain"}')).rejects.toMatchObject({
      code: 'SYNC_PAYLOAD_UNSUPPORTED_FORMAT'
    })
  })

  it('fails closed on b64 payloads when secure storage is unavailable', async () => {
    const unavailableStore = {
      ...createMemoryStore(),
      isAvailable: () => false
    }
    const crypto = new SyncPayloadCrypto(unavailableStore)
    const legacy = `b64:${Buffer.from('{"theme":"dark"}', 'utf-8').toString('base64')}`

    await expect(crypto.decrypt(legacy)).rejects.toMatchObject({
      code: 'SYNC_SECURE_STORE_UNAVAILABLE'
    })
  })

  it('registers payload keys with the wrapping backend marker', async () => {
    const crypto = new SyncPayloadCrypto(createMemoryStore())

    const registration = await crypto.getRegistration()

    expect(registration).toMatchObject({
      keyType: 'sync-payload.v1',
      encryptedKey: expect.stringMatching(/^enc:v1:test-backend:wrapped:/)
    })
    await crypto.markRegistered(registration!.keyId)
    await expect(crypto.getRegistration()).resolves.toBeNull()
  })

  it('rotates active kid, keeps historical kid decryptable, and writes new envelopes with rotated kid', async () => {
    const crypto = new SyncPayloadCrypto(createMemoryStore())

    const initialEnc = await crypto.encrypt('before-rotation')
    const initialReg = await crypto.getRegistration()
    expect(initialReg?.keyId).toBe(initialEnc.keyId)
    await crypto.markRegistered(initialEnc.keyId)
    await expect(crypto.getRegistration()).resolves.toBeNull()

    const rotated = await crypto.rotateSyncPayloadKey()
    expect(rotated.previousKeyId).toBe(initialEnc.keyId)
    expect(rotated.activeKeyId).not.toBe(initialEnc.keyId)
    expect(rotated.retiredKeyIds).toContain(initialEnc.keyId)

    // Rotation invalidates the registration marker so the rotated key gets uploaded
    const nextReg = await crypto.getRegistration()
    expect(nextReg?.keyId).toBe(rotated.activeKeyId)

    // Historical kid still decrypts cleanly and signals migration rewrite
    await expect(crypto.decrypt(initialEnc.payloadEnc)).resolves.toEqual({
      rawText: 'before-rotation',
      requiresMigrationRewrite: true
    })

    // All new encryptions use the rotated active kid
    const afterEnc = await crypto.encrypt('after-rotation')
    expect(afterEnc.keyId).toBe(rotated.activeKeyId)
    expect(decodeEnvelope(afterEnc.payloadEnc).kid).toBe(rotated.activeKeyId)
    await expect(crypto.decrypt(afterEnc.payloadEnc)).resolves.toEqual({
      rawText: 'after-rotation',
      requiresMigrationRewrite: false
    })
  })

  it('permanently revokes compromised kid (and auto-rotates when active kid is revoked)', async () => {
    const crypto = new SyncPayloadCrypto(createMemoryStore())

    const first = await crypto.encrypt('legacy-secret-payload')
    const rotated = await crypto.rotateSyncPayloadKey()
    const second = await crypto.encrypt('fresh-payload')

    // Revoke retired old kid
    const revokeRetired = await crypto.revokeCompromisedKeyId(first.keyId)
    expect(revokeRetired.autoRotated).toBe(false)
    expect(revokeRetired.revokedKeyId).toBe(first.keyId)
    expect(revokeRetired.activeKeyId).toBe(rotated.activeKeyId)

    await expect(crypto.decrypt(first.payloadEnc)).rejects.toMatchObject({
      code: 'SYNC_PAYLOAD_KEY_REVOKED'
    })
    await expect(crypto.decrypt(second.payloadEnc)).resolves.toEqual({
      rawText: 'fresh-payload',
      requiresMigrationRewrite: false
    })

    // Revoking the currently active kid auto-rotates to a brand-new key immediately
    const revokeActive = await crypto.revokeCompromisedKeyId(rotated.activeKeyId)
    expect(revokeActive.autoRotated).toBe(true)
    expect(revokeActive.activeKeyId).not.toBe(rotated.activeKeyId)
    await expect(crypto.decrypt(second.payloadEnc)).rejects.toMatchObject({
      code: 'SYNC_PAYLOAD_KEY_REVOKED'
    })

    const third = await crypto.encrypt('post-compromise-payload')
    expect(third.keyId).toBe(revokeActive.activeKeyId)
    await expect(crypto.decrypt(third.payloadEnc)).resolves.toEqual({
      rawText: 'post-compromise-payload',
      requiresMigrationRewrite: false
    })
  })

  it('re-encrypts historical envelopes incrementally while skipping already-active ones', async () => {
    const crypto = new SyncPayloadCrypto(createMemoryStore())

    const oldOne = await crypto.encrypt('payload-1')
    const oldTwo = await crypto.encrypt('payload-2')
    const rotated = await crypto.rotateSyncPayloadKey()
    const alreadyNew = await crypto.encrypt('payload-3')

    const single = await crypto.reencryptSnapshotWithActiveKey({
      itemId: 'storage::app-setting.ini',
      qualifiedName: 'app-setting.ini',
      payloadEnc: oldOne.payloadEnc
    })
    expect(single.reencrypted).toBe(true)
    expect(single.previousKeyId).toBe(oldOne.keyId)
    expect(single.keyId).toBe(rotated.activeKeyId)
    await expect(crypto.decrypt(single.payloadEnc)).resolves.toEqual({
      rawText: 'payload-1',
      requiresMigrationRewrite: false
    })

    // Revoke a different compromised key to verify batch isolates failures cleanly
    const batch = await crypto.reencryptSnapshotsBatchWithActiveKey(
      [
        { itemId: 'storage::a', payloadEnc: oldTwo.payloadEnc },
        { itemId: 'storage::b', payloadEnc: alreadyNew.payloadEnc },
        { itemId: 'storage::bad', payloadEnc: 'enc:v1:invalid-base64-envelope' }
      ],
      { batchSize: 2 }
    )
    expect(batch.reencryptedCount).toBe(1)
    expect(batch.skippedCount).toBe(1)
    expect(batch.failed).toHaveLength(1)
    expect(batch.failed[0]?.itemId).toBe('storage::bad')
    expect(batch.items.find((item) => item.itemId === 'storage::a')?.keyId).toBe(
      rotated.activeKeyId
    )
    expect(batch.items.find((item) => item.itemId === 'storage::b')?.reencrypted).toBe(false)
  })
})
