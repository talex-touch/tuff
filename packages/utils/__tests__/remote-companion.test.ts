import { describe, expect, it } from 'vitest'
import {
  buildHandshakeAuthMessage,
  CompanionReplayGuard,
  decryptCompanionFrame,
  deriveCompanionSessionKey,
  encryptCompanionFrame,
  exportDeviceIdentityKeyPair,
  formatKeyFingerprint,
  generateAuthNonce,
  generateCompanionKeyPair,
  generateDeviceIdentityKeyPair,
  importDeviceIdentityKeyPair,
  signDeviceChallenge,
  verifyDeviceChallenge
} from '../remote-companion/crypto'
import {
  buildCompanionRelayUrl,
  encodePairingUri,
  parsePairingUri
} from '../remote-companion/protocol'

describe('remote companion protocol', () => {
  it('round-trips a strict pairing URI', () => {
    const payload = {
      v: 1 as const,
      hostId: 'host-1',
      hostName: 'Tuff Desktop',
      platform: 'darwin' as const,
      lanUrl: 'ws://127.0.0.1:43120/companion',
      relayUrl: 'wss://relay.example/room/room-1',
      roomId: 'room-1',
      hostPublicKeyB64: 'AQIDBA',
      pairingCode: '482913',
      expiresAt: Date.now() + 60_000
    }
    const uri = encodePairingUri(payload)
    expect(uri.startsWith('tuff://pair?d=')).toBe(true)
    expect(parsePairingUri(uri)).toMatchObject(payload)
  })

  it('derives the same session key and authenticates encrypted frames', async () => {
    const host = await generateCompanionKeyPair()
    const mobile = await generateCompanionKeyPair()
    expect(host.curve).toBe(mobile.curve)
    const hostKey = await deriveCompanionSessionKey(
      host.privateKey,
      mobile.publicKeyB64,
      host.curve,
      'room-1',
      '482913'
    )
    const mobileKey = await deriveCompanionSessionKey(
      mobile.privateKey,
      host.publicKeyB64,
      mobile.curve,
      'room-1',
      '482913'
    )
    const frame = await encryptCompanionFrame(
      mobileKey,
      { kind: 'rpc_request', method: 'host.info', params: {} },
      1,
      'mobile'
    )
    const guard = new CompanionReplayGuard()
    await expect(decryptCompanionFrame(hostKey, frame, guard)).resolves.toEqual({
      kind: 'rpc_request',
      method: 'host.info',
      params: {}
    })
    await expect(decryptCompanionFrame(hostKey, frame, guard)).rejects.toThrow('COMPANION_REPLAY_REJECTED')
    expect(formatKeyFingerprint(host.publicKeyB64)).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/)
  })

  it('rejects expired pairing payloads and frame tampering', async () => {
    const payload = {
      v: 1 as const,
      hostId: 'host-1',
      hostName: 'Tuff Desktop',
      platform: 'linux' as const,
      roomId: 'room-1',
      hostPublicKeyB64: 'AQIDBA',
      pairingCode: '482913',
      expiresAt: Date.now() - 1
    }
    expect(() => encodePairingUri(payload)).toThrow('PAIRING_PAYLOAD_EXPIRED')

    const host = await generateCompanionKeyPair()
    const mobile = await generateCompanionKeyPair()
    const key = await deriveCompanionSessionKey(
      host.privateKey,
      mobile.publicKeyB64,
      host.curve,
      'room-1',
      '482913'
    )
    const frame = await encryptCompanionFrame(key, { ok: true }, 1, 'host')
    frame.ct = `${frame.ct.slice(0, -1)}${frame.ct.endsWith('A') ? 'B' : 'A'}`
    await expect(decryptCompanionFrame(key, frame)).rejects.toThrow('COMPANION_FRAME_AUTH_FAILED')
  })

  it('keeps replay guard transactional so forged high-seq frames cannot DoS subsequent valid frames', async () => {
    const host = await generateCompanionKeyPair()
    const mobile = await generateCompanionKeyPair()
    const key = await deriveCompanionSessionKey(
      host.privateKey,
      mobile.publicKeyB64,
      host.curve,
      'room-tx',
      '123456'
    )
    const guard = new CompanionReplayGuard()

    // Forge an invalid frame with seq=1_000_000 (invalid ciphertext/auth tag)
    const forged = await encryptCompanionFrame(key, { evil: true }, 1_000_000, 'mobile')
    forged.ct = `${forged.ct.slice(0, -2)}AA`
    await expect(decryptCompanionFrame(key, forged, guard)).rejects.toThrow('COMPANION_FRAME_AUTH_FAILED')
    expect(guard.getLastSeen('mobile')).toBe(0)

    // Subsequent legitimate frames seq=1, 2, 3 must still decrypt and commit cleanly
    for (const seq of [1, 2, 3]) {
      const valid = await encryptCompanionFrame(key, { seq }, seq, 'mobile')
      await expect(decryptCompanionFrame(key, valid, guard)).resolves.toEqual({ seq })
      expect(guard.getLastSeen('mobile')).toBe(seq)
    }

    // Replaying seq=2 is still rejected
    const replay = await encryptCompanionFrame(key, { seq: 2 }, 2, 'mobile')
    await expect(decryptCompanionFrame(key, replay, guard)).rejects.toThrow('COMPANION_REPLAY_REJECTED')
  })

  it('enforces strict pairing schemes, relay wss://, and authenticated relay URLs', () => {
    const valid = {
      v: 1 as const,
      hostId: 'host-1',
      hostName: 'Tuff Desktop',
      platform: 'darwin' as const,
      lanUrl: 'ws://192.168.1.42:43120/companion',
      relayUrl: 'wss://nexus.tuff.tagzxia.com/api/v1/companion/relay/room_1',
      relayToken: 'tok-mobile-123456',
      roomId: 'room_1',
      hostPublicKeyB64: 'AQIDBA',
      pairingCode: '482913',
      expiresAt: Date.now() + 60_000
    }
    const uri = encodePairingUri(valid)
    const token = uri.split('?d=')[1]!
    expect(parsePairingUri(`https://tuff.tagzxia.com/pair?d=${token}`)).toMatchObject(valid)
    expect(() => parsePairingUri(`https://evil.example/pair?d=${token}`)).toThrow('PAIRING_URI_INVALID_SCHEME')
    expect(() => encodePairingUri({ ...valid, relayUrl: 'http://nexus.example/relay' })).toThrow(
      'PAIRING_PAYLOAD_INVALID_RELAYURL'
    )
    expect(() => encodePairingUri({ ...valid, lanUrl: 'ws://8.8.8.8:43120/companion' })).toThrow(
      'PAIRING_PAYLOAD_INVALID_LANURL'
    )
    expect(buildCompanionRelayUrl('wss://nexus.tuff.tagzxia.com', 'room_1', 'mobile', 'tok-abc')).toBe(
      'wss://nexus.tuff.tagzxia.com/api/v1/companion/relay/room_1?role=mobile&token=tok-abc'
    )
    expect(
      buildCompanionRelayUrl('wss://nexus.tuff.tagzxia.com', 'room_1', 'mobile', 'tok-abc', 'dev-iphone-1')
    ).toBe(
      'wss://nexus.tuff.tagzxia.com/api/v1/companion/relay/room_1?role=mobile&token=tok-abc&deviceId=dev-iphone-1'
    )
  })

  it('signs and verifies persistent ECDSA-P256 device identity challenges and rejects tampering (L075)', async () => {
    const idPair = await generateDeviceIdentityKeyPair()
    const exported = await exportDeviceIdentityKeyPair(idPair)
    const reimported = await importDeviceIdentityKeyPair(exported)
    expect(reimported.publicKeyB64).toBe(idPair.publicKeyB64)

    const nonce = generateAuthNonce()
    const ts = Date.now()
    const authPayload = {
      hostId: 'host-studio-1',
      roomId: 'room-persist',
      ephemeralPublicKeyB64: 'MOBILE_EPH_PUB_B64',
      deviceId: 'dev-ios-01',
      timestamp: ts,
      nonce
    }
    expect(buildHandshakeAuthMessage(authPayload)).toContain('tuff:remote-companion:auth:v1|host-studio-1')
    const sig = await signDeviceChallenge(reimported.privateKey, authPayload)
    await expect(verifyDeviceChallenge(reimported.publicKeyB64, authPayload, sig)).resolves.toBe(true)

    // Tampering with roomId or ephemeral public key fails verification
    const tampered = { ...authPayload, roomId: 'room-other' }
    await expect(verifyDeviceChallenge(reimported.publicKeyB64, tampered, sig)).resolves.toBe(false)
  })
})
