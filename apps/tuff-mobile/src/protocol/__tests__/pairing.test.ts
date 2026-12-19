import type { PairingPayload } from '@/protocol/types'
import { describe, expect, it } from 'vitest'
import {
  buildRelayWebSocketUrl,
  computeKeyFingerprint,
  encodePairingUri,
  isPairingExpired,
  parsePairingUri,
} from '@/protocol/pairing'
import { CompanionProtocolError } from '@/protocol/types'

function createSamplePayload(overrides: Partial<PairingPayload> = {}): PairingPayload {
  return {
    v: 1,
    hostId: 'host-mac-01',
    hostName: 'Studio MacBook Pro',
    platform: 'macos',
    lanUrl: 'ws://192.168.1.24:47921',
    relayUrl: 'wss://relay.tuff.tagzxia.com',
    roomId: 'room-abc-123',
    hostPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    pairingCode: '482910',
    expiresAt: Date.now() + 300_000,
    ...overrides,
  }
}

describe('pairing URI codec & helpers', () => {
  it('encodes and decodes tuff://pair?d=<base64url(JSON)> cleanly', () => {
    const payload = createSamplePayload()
    const uri = encodePairingUri(payload)
    expect(uri.startsWith('tuff://pair?d=')).toBe(true)

    const decoded = parsePairingUri(uri)
    expect(decoded).toEqual(payload)
  })

  it('also accepts raw JSON and https universal link ?d= forms', () => {
    const payload = createSamplePayload()
    const uri = encodePairingUri(payload)
    const token = uri.split('?d=')[1]!

    expect(parsePairingUri(`https://tuff.tagzxia.com/pair?d=${token}`)).toEqual(payload)
    expect(parsePairingUri(token)).toEqual(payload)
    expect(parsePairingUri(JSON.stringify(payload))).toEqual(payload)
  })

  it('rejects unsupported version, missing endpoints, and malformed URIs', () => {
    expect(() => parsePairingUri('')).toThrowError(CompanionProtocolError)
    expect(() => parsePairingUri('tuff://other?d=abc')).toThrowError(CompanionProtocolError)
    expect(() => parsePairingUri('tuff://pair?x=1')).toThrowError(CompanionProtocolError)

    const noEndpoints = createSamplePayload({ lanUrl: undefined, relayUrl: undefined })
    expect(() => parsePairingUri(JSON.stringify(noEndpoints))).toThrowError(/lanUrl or relayUrl/)

    const badVersion = { ...createSamplePayload(), v: 2 }
    expect(() => parsePairingUri(JSON.stringify(badVersion))).toThrowError(/Unsupported pairing version/)
  })

  it('evaluates expiry accurately', () => {
    const now = 1_700_000_000_000
    expect(isPairingExpired(createSamplePayload({ expiresAt: now - 1 }), now)).toBe(true)
    expect(isPairingExpired(createSamplePayload({ expiresAt: now + 1000 }), now)).toBe(false)
  })

  it('normalizes relay WebSocket URLs to /api/v1/companion/relay/<roomId>', () => {
    expect(buildRelayWebSocketUrl('https://relay.tuff.tagzxia.com/', 'room-42'))
      .toBe('wss://relay.tuff.tagzxia.com/api/v1/companion/relay/room-42')
    expect(buildRelayWebSocketUrl('wss://relay.tuff.tagzxia.com/api/v1/companion/relay', 'room-42'))
      .toBe('wss://relay.tuff.tagzxia.com/api/v1/companion/relay/room-42')
    expect(buildRelayWebSocketUrl('wss://relay.tuff.tagzxia.com/api/v1/companion/relay/room-42', 'room-42'))
      .toBe('wss://relay.tuff.tagzxia.com/api/v1/companion/relay/room-42')
  })

  it('produces a deterministic formatted SHA-256 key fingerprint', async () => {
    const fp1 = await computeKeyFingerprint('test-host-public-key-1')
    const fp2 = await computeKeyFingerprint('test-host-public-key-1')
    const fp3 = await computeKeyFingerprint('test-host-public-key-2')

    expect(fp1).toBe(fp2)
    expect(fp1).not.toBe(fp3)
    expect(fp1).toMatch(/^[0-9A-F]{4} · [0-9A-F]{4} · [0-9A-F]{4} · [0-9A-F]{4}$/)
  })
})
