import type { PairingPayload } from '@/protocol/types'
import {
  decryptCompanionFrame,
  deriveCompanionSessionKey,
  encryptCompanionFrame,
  formatKeyFingerprint,
  generateCompanionKeyPair,
  type CompanionEncryptedFrame,
  type CompanionHello,
} from '@talex-touch/utils/remote-companion'
import { describe, expect, it, vi } from 'vitest'
import { LiveCompanionClient } from '@/services/companion-client'

describe('LiveCompanionClient real E2EE transport failover & foreground resume', () => {
  it('fails over from LAN to authenticated E2EE Relay (?role=mobile&token=...) and resumes with afterSeq cursor', async () => {
    const hostKeyPair = await generateCompanionKeyPair()
    const roomId = 'room-failover'
    const pairingCode = '123456'
    const relayToken = 'relay-mobile-token-xyz'
    const openedUrls: string[] = []
    const decryptedMethods: string[] = []
    let capturedHello: CompanionHello | null = null

    class FakeEncryptedRelaySocket {
      static readonly OPEN = 1
      readyState = 0
      onopen: (() => void) | null = null
      onerror: (() => void) | null = null
      onmessage: ((e: { data: string }) => void) | null = null
      onclose: (() => void) | null = null
      private sessionKey: CryptoKey | null = null
      private hostSeq = 0
      private chain: Promise<void> = Promise.resolve()

      constructor(public url: string) {
        openedUrls.push(url)
        setTimeout(() => {
          if (url.startsWith('ws://192.168.')) {
            this.onerror?.()
          }
          else {
            this.readyState = FakeEncryptedRelaySocket.OPEN
            this.onopen?.()
          }
        }, 5)
      }

      send(data: string): void {
        this.chain = this.chain.then(async () => {
          const parsed = JSON.parse(data) as Record<string, unknown>
          if (parsed.kind === 'hello') {
            const hello = parsed as unknown as CompanionHello
            capturedHello = hello
            this.sessionKey = await deriveCompanionSessionKey(
              hostKeyPair.privateKey,
              hello.publicKeyB64,
              hello.curve,
              roomId,
              pairingCode,
            )
            this.onmessage?.({
              data: JSON.stringify({
                kind: 'hello_ack',
                v: 1,
                curve: hostKeyPair.curve,
                publicKeyB64: hostKeyPair.publicKeyB64,
              }),
            })
            return
          }

          if (!this.sessionKey)
            return
          const req = await decryptCompanionFrame(this.sessionKey, parsed as unknown as CompanionEncryptedFrame)
          decryptedMethods.push(String(req.method))

          const sendHostEncrypted = async (payload: Record<string, unknown>) => {
            this.hostSeq += 1
            const frame = await encryptCompanionFrame(this.sessionKey!, payload, this.hostSeq, 'host')
            this.onmessage?.({ data: JSON.stringify(frame) })
          }

          if (req.method === 'host.info') {
            await sendHostEncrypted({
              kind: 'rpc_response',
              id: req.id,
              ok: true,
              result: {
                hostId: 'h1',
                hostName: 'Desktop Host',
                platform: 'darwin',
                protocolVersion: 1,
                publicKeyFingerprint: formatKeyFingerprint(hostKeyPair.publicKeyB64),
              },
            })
          }
          else if (req.method === 'sessions.subscribe') {
            const afterSeq = Number((req.params as Record<string, unknown> | undefined)?.afterSeq ?? 0)
            if (afterSeq > 0) {
              await sendHostEncrypted({
                kind: 'stream_event',
                event: {
                  seq: 55,
                  sessionId: 's1',
                  timestamp: Date.now(),
                  type: 'message_delta',
                  payload: { messageId: 'm1', delta: 'resumed' },
                },
              })
            }
            await sendHostEncrypted({
              kind: 'rpc_response',
              id: req.id,
              ok: true,
              result: {
                subscribed: true,
                afterSeq,
                latestSeq: afterSeq > 0 ? 55 : 0,
              },
            })
          }
        })
      }

      close(): void {
        this.readyState = 3
      }
    }

    vi.stubGlobal('WebSocket', FakeEncryptedRelaySocket)

    const payload: PairingPayload = {
      v: 1,
      hostId: 'h1',
      hostName: 'Desktop Host',
      platform: 'darwin',
      lanUrl: 'ws://192.168.1.99:43120/companion',
      relayUrl: 'wss://relay.tuff.tagzxia.com',
      relayToken,
      roomId,
      hostPublicKeyB64: hostKeyPair.publicKeyB64,
      pairingCode,
      expiresAt: Date.now() + 60_000,
    }

    const client = new LiveCompanionClient({
      payload,
      deviceName: 'Tuff Mobile QA',
      devicePlatform: 'ios',
      webSocketFactory: url => new FakeEncryptedRelaySocket(url) as unknown as WebSocket,
    })

    const info = await client.connect()
    expect(info.transportMode).toBe('relay')
    expect(info.keyFingerprint).toBe(formatKeyFingerprint(hostKeyPair.publicKeyB64))
    expect(capturedHello?.deviceName).toBe('Tuff Mobile QA')
    expect(capturedHello?.devicePlatform).toBe('ios')
    expect(openedUrls[0]).toBe('ws://192.168.1.99:43120/companion')
    expect(openedUrls[1]).toBe(
      `wss://relay.tuff.tagzxia.com/api/v1/companion/relay/${roomId}?role=mobile&token=${relayToken}`,
    )

    // Secret vault resolve must be rejected client-side before sending any wire frame
    await expect(client.request('inbox.resolve', {
      itemId: 'vault-1',
      kind: 'secret_vault_handoff',
      decision: 'approve',
    })).rejects.toThrowError(/DESKTOP_ONLY_SECRET_VAULT/)

    const resumed = await client.resumeForeground(42)
    expect(resumed.replayed).toBe(1)
    expect(resumed.events[0]?.seq).toBe(55)
    expect(decryptedMethods).toEqual(['host.info', 'sessions.subscribe', 'sessions.subscribe'])

    client.disconnect()
    vi.unstubAllGlobals()
  })

  it('fails clearly with COMPANION_RELAY_TOKEN_MISSING when relay endpoint has no relayToken', async () => {
    const hostKeyPair = await generateCompanionKeyPair()
    const client = new LiveCompanionClient({
      payload: {
        v: 1,
        hostId: 'h1',
        hostName: 'Desktop Host',
        platform: 'darwin',
        relayUrl: 'wss://relay.tuff.tagzxia.com/api/v1/companion/relay/room-no-tok',
        roomId: 'room-no-tok',
        hostPublicKeyB64: hostKeyPair.publicKeyB64,
        pairingCode: '123456',
        expiresAt: Date.now() + 60_000,
      },
      transportPreference: 'relay',
    })

    await expect(client.connect()).rejects.toMatchObject({
      code: 'COMPANION_RELAY_TOKEN_MISSING',
    })
  })
})
