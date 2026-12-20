import {
  decryptCompanionFrame,
  deriveCompanionSessionKey,
  encryptCompanionFrame,
  generateCompanionKeyPair,
} from '@talex-touch/utils/remote-companion'
import { describe, expect, it } from 'vitest'
import {
  CompanionE2EESession,
  deriveSharedAesKey,
  detectCurveFromPublicKey,
  generateE2EEKeyPair,
  isE2EEFrame,
} from '@/services/e2ee'

describe('companion E2EE transport crypto', () => {
  it('interoperates byte-for-byte with @talex-touch/utils/remote-companion HKDF + JSON AAD', async () => {
    const hostKeys = await generateCompanionKeyPair()
    const mobileKeys = await generateE2EEKeyPair(hostKeys.curve)
    expect(detectCurveFromPublicKey(hostKeys.publicKeyB64)).toBe(hostKeys.curve)

    const roomId = 'room-interop-01'
    const pairingCode = '424242'
    const hostAes = await deriveCompanionSessionKey(
      hostKeys.privateKey,
      mobileKeys.publicKeyB64,
      hostKeys.curve,
      roomId,
      pairingCode,
    )
    const mobileAes = await deriveSharedAesKey(mobileKeys, hostKeys.publicKeyB64, roomId, pairingCode)

    const mobileSession = new CompanionE2EESession(mobileAes, 'mobile')
    const outbound = await mobileSession.encryptJson({ kind: 'rpc_request', id: '1', method: 'host.info', params: {} })
    expect(await decryptCompanionFrame(hostAes, outbound)).toEqual({
      kind: 'rpc_request',
      id: '1',
      method: 'host.info',
      params: {},
    })

    const hostFrame = await encryptCompanionFrame(
      hostAes,
      { kind: 'rpc_response', id: '1', ok: true, result: { hostName: 'Tuff Desktop' } },
      1,
      'host',
    )
    expect(await mobileSession.decryptJson(hostFrame)).toEqual({
      kind: 'rpc_response',
      id: '1',
      ok: true,
      result: { hostName: 'Tuff Desktop' },
    })
  })
  it('completes bidirectional X25519/P-256 + HKDF-SHA256 + AES-256-GCM encryption', async () => {
    const hostKeys = await generateE2EEKeyPair()
    const mobileKeys = await generateE2EEKeyPair(hostKeys.curve)
    expect(detectCurveFromPublicKey(hostKeys.publicKeyB64)).toBe(hostKeys.curve)

    const roomId = 'room-e2ee-test-01'
    const hostAes = await deriveSharedAesKey(hostKeys, mobileKeys.publicKeyB64, roomId)
    const mobileAes = await deriveSharedAesKey(mobileKeys, hostKeys.publicKeyB64, roomId)

    const hostSession = new CompanionE2EESession(hostAes, 'host')
    const mobileSession = new CompanionE2EESession(mobileAes, 'mobile')

    const outbound = await mobileSession.encryptJson({ id: 'rpc-1', method: 'host.info' })
    expect(isE2EEFrame(outbound)).toBe(true)
    expect(outbound.v).toBe(1)
    expect(outbound.sender).toBe('mobile')
    expect(outbound.seq).toBe(1)

    const decryptedOnHost = await hostSession.decryptJson<{ id: string, method: string }>(outbound)
    expect(decryptedOnHost).toEqual({ id: 'rpc-1', method: 'host.info' })

    const reply = await hostSession.encryptJson({ id: 'rpc-1', ok: true, result: { hostName: 'Mac' } })
    const decryptedOnMobile = await mobileSession.decryptJson<{ id: string, ok: boolean }>(reply)
    expect(decryptedOnMobile).toEqual({ id: 'rpc-1', ok: true, result: { hostName: 'Mac' } })
  })

  it('supports explicit P-256 ECDH fallback curve', async () => {
    const hostKeys = await generateE2EEKeyPair('P-256')
    const mobileKeys = await generateE2EEKeyPair('P-256')
    expect(hostKeys.curve).toBe('P-256')
    expect(detectCurveFromPublicKey(hostKeys.publicKeyB64)).toBe('P-256')

    const hostAes = await deriveSharedAesKey(hostKeys, mobileKeys.publicKeyB64, 'room-p256')
    const mobileAes = await deriveSharedAesKey(mobileKeys, hostKeys.publicKeyB64, 'room-p256')

    const hostSession = new CompanionE2EESession(hostAes, 'host')
    const mobileSession = new CompanionE2EESession(mobileAes, 'mobile')

    const frame = await mobileSession.encryptJson({ hello: 'p256' })
    expect(await hostSession.decryptJson(frame)).toEqual({ hello: 'p256' })
  })

  it('rejects replayed seq, reflected frames, and tampered ciphertext', async () => {
    const hostKeys = await generateE2EEKeyPair()
    const mobileKeys = await generateE2EEKeyPair(hostKeys.curve)
    const hostAes = await deriveSharedAesKey(hostKeys, mobileKeys.publicKeyB64, 'room-sec')
    const mobileAes = await deriveSharedAesKey(mobileKeys, hostKeys.publicKeyB64, 'room-sec')

    const hostSession = new CompanionE2EESession(hostAes, 'host')
    const mobileSession = new CompanionE2EESession(mobileAes, 'mobile')

    const frame1 = await mobileSession.encryptJson({ n: 1 })
    expect(await hostSession.decryptJson(frame1)).toEqual({ n: 1 })

    // Replay same frame -> rejected
    await expect(hostSession.decryptJson(frame1)).rejects.toThrowError(/replayed|out-of-order/i)

    // Reflected frame from own role -> rejected
    await expect(mobileSession.decryptJson(frame1)).rejects.toThrowError(/reflected/i)

    // Tampered ciphertext -> rejected
    const frame2 = await mobileSession.encryptJson({ n: 2 })
    const tampered = { ...frame2, ct: `${frame2.ct.slice(0, -2)}AA` }
    await expect(hostSession.decryptJson(tampered)).rejects.toThrowError(/decrypt/i)
  })
})
