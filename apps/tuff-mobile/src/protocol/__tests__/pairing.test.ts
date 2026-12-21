import type { PairingPayload } from '@/protocol/types'
import { describe, expect, it } from 'vitest'
import {
  buildRelayWebSocketUrl,
  computeKeyFingerprint,
  encodePairingUri,
  extractPairingUriFromUrl,
  isPairingExpired,
  parsePairingUri,
} from '@/protocol/pairing'
import { CompanionProtocolError } from '@/protocol/types'

function createSamplePayload(overrides: Partial<PairingPayload> = {}): PairingPayload {
  return {
    v: 1,
    hostId: 'host-mac-01',
    hostName: 'Studio MacBook Pro',
    platform: 'darwin',
    lanUrl: 'ws://192.168.1.24:43120/companion',
    relayUrl: 'wss://relay.tuff.tagzxia.com',
    relayToken: 'mobile-relay-token-123456',
    roomId: 'room-abc-123',
    hostPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    pairingCode: '482910',
    expiresAt: Date.now() + 300_000,
    ...overrides,
  }
}

describe('pairing URI codec & strict validation', () => {
  it('encodes and decodes tuff://pair?d=<base64url(JSON)> and official universal link cleanly', () => {
    const payload = createSamplePayload()
    const uri = encodePairingUri(payload)
    expect(uri.startsWith('tuff://pair?d=')).toBe(true)

    const decoded = parsePairingUri(uri)
    expect(decoded).toEqual(payload)

    const token = uri.split('?d=')[1]!
    expect(parsePairingUri(`https://tuff.tagzxia.com/pair?d=${token}`)).toEqual(payload)
  })

  it('rejects raw JSON, raw base64, untrusted https origins, insecure relay URLs, and public LAN URLs', () => {
    const payload = createSamplePayload()
    const uri = encodePairingUri(payload)
    const token = uri.split('?d=')[1]!

    expect(() => parsePairingUri('')).toThrowError(CompanionProtocolError)
    expect(() => parsePairingUri('tuff://other?d=abc')).toThrowError(CompanionProtocolError)
    expect(() => parsePairingUri('tuff://pair?x=1')).toThrowError(CompanionProtocolError)
    expect(() => parsePairingUri(`https://evil.example/pair?d=${token}`)).toThrowError(CompanionProtocolError)
    expect(() => parsePairingUri(token)).toThrowError(CompanionProtocolError)
    expect(() => parsePairingUri(JSON.stringify(payload))).toThrowError(CompanionProtocolError)

    const noEndpoints = createSamplePayload({ lanUrl: undefined, relayUrl: undefined })
    expect(() => encodePairingUri(noEndpoints)).toThrowError(/lanUrl or relayUrl/)

    const publicLan = createSamplePayload({ lanUrl: 'ws://8.8.8.8:43120/companion' })
    expect(() => encodePairingUri(publicLan)).toThrowError(CompanionProtocolError)

    const insecureRelay = createSamplePayload({ relayUrl: 'http://relay.tuff.tagzxia.com' })
    expect(() => encodePairingUri(insecureRelay)).toThrowError(CompanionProtocolError)
  })

  it('evaluates expiry accurately and blocks expired URIs by default', () => {
    const now = 1_700_000_000_000
    expect(isPairingExpired(createSamplePayload({ expiresAt: now - 1 }), now)).toBe(true)
    expect(isPairingExpired(createSamplePayload({ expiresAt: now + 1000 }), now)).toBe(false)
  })

  it('strictly validates wss:// relay URLs and appends role=mobile&token=... without rewriting http://', () => {
    expect(() => buildRelayWebSocketUrl('http://relay.tuff.tagzxia.com/', 'room-42', 'tok-1'))
      .toThrowError(CompanionProtocolError)
    expect(() => buildRelayWebSocketUrl('https://relay.tuff.tagzxia.com/', 'room-42', 'tok-1'))
      .toThrowError(CompanionProtocolError)

    expect(buildRelayWebSocketUrl('wss://relay.tuff.tagzxia.com', 'room-42', 'tok-1'))
      .toBe('wss://relay.tuff.tagzxia.com/api/v1/companion/relay/room-42?role=mobile&token=tok-1')
    expect(buildRelayWebSocketUrl('wss://relay.tuff.tagzxia.com/api/v1/companion/relay', 'room-42', 'tok-1'))
      .toBe('wss://relay.tuff.tagzxia.com/api/v1/companion/relay/room-42?role=mobile&token=tok-1')
    expect(buildRelayWebSocketUrl('ws://127.0.0.1:8787/api/v1/companion/relay/room-42', 'room-42', 'tok-1'))
      .toBe('ws://127.0.0.1:8787/api/v1/companion/relay/room-42?role=mobile&token=tok-1')
  })

  it('produces a deterministic formatted SHA-256 key fingerprint', async () => {
    const fp1 = await computeKeyFingerprint('test-host-public-key-1')
    const fp2 = await computeKeyFingerprint('test-host-public-key-1')
    const fp3 = await computeKeyFingerprint('test-host-public-key-2')

    expect(fp1).toBe(fp2)
    expect(fp1).not.toBe(fp3)
    expect(fp1).toMatch(/^[0-9A-F]{4} · [0-9A-F]{4} · [0-9A-F]{4} · [0-9A-F]{4}$/)
  })

  it('extracts pairing URIs from ?d=, ?pairUri=, tuff://pair?d=, and https://tuff.tagzxia.com/pair?d=', () => {
    const uri = encodePairingUri(createSamplePayload())
    const token = uri.split('?d=')[1]!

    expect(extractPairingUriFromUrl(uri)).toEqual({ uri, autoConnect: true })
    expect(extractPairingUriFromUrl(`https://tuff.tagzxia.com/pair?d=${token}`)).toEqual({
      uri: `https://tuff.tagzxia.com/pair?d=${token}`,
      autoConnect: true,
    })
    expect(extractPairingUriFromUrl(`http://localhost:3430/pair?d=${token}`)).toEqual({
      uri,
      autoConnect: true,
    })
    expect(extractPairingUriFromUrl(`http://localhost:3430/pair?d=${token}&autoConnect=0`)).toEqual({
      uri,
      autoConnect: false,
    })
    expect(extractPairingUriFromUrl(`http://localhost:3430/?pairUri=${encodeURIComponent(uri)}`)).toEqual({
      uri,
      autoConnect: false,
    })
    expect(extractPairingUriFromUrl(`http://localhost:3430/?pairUri=${encodeURIComponent(uri)}&autoConnect=1`)).toEqual({
      uri,
      autoConnect: true,
    })
    expect(extractPairingUriFromUrl('http://localhost:3430/?demo=1')).toBeNull()
  })
})
