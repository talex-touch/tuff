import { describe, expect, it } from 'vitest'
import {
  CompanionReplayGuard,
  decryptCompanionFrame,
  deriveCompanionSessionKey,
  encryptCompanionFrame,
  formatKeyFingerprint,
  generateCompanionKeyPair
} from '../remote-companion/crypto'
import { encodePairingUri, parsePairingUri } from '../remote-companion/protocol'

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
})
