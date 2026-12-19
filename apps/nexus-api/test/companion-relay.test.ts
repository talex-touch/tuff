import { describe, expect, it } from 'vitest'
import pairingPost from '../server/api/v1/companion/pairing.post'
import { createAppToken } from '../server/utils/auth'
import {
  COMPANION_RELAY_MAX_FRAME_BYTES,
  CompanionRelayRateLimiter,
  OpaqueCompanionFrameRing,
  validateOpaqueRelayFrame
} from '../server/utils/companionRelay'
import { createSqliteD1Database, createTestEvent, seedTestUser } from './helpers/test-runtime'

describe('companion blind relay primitives', () => {
  it('bounds opaque frames before forwarding', () => {
    expect(() => validateOpaqueRelayFrame(new Uint8Array(COMPANION_RELAY_MAX_FRAME_BYTES))).not.toThrow()
    expect(() => validateOpaqueRelayFrame(new Uint8Array(COMPANION_RELAY_MAX_FRAME_BYTES + 1))).toThrow('COMPANION_RELAY_FRAME_TOO_LARGE')
  })

  it('keeps only recent bounded ciphertext frames in memory', () => {
    const ring = new OpaqueCompanionFrameRing()
    for (let index = 0; index < 70; index += 1) ring.push(`frame-${index}`, 'host', 10_000 + index)
    expect(ring.recent(10_070)).toHaveLength(64)
    expect(ring.recent(10_070)[0]?.data).toBe('frame-6')
    expect(ring.recent(200_000)).toEqual([])
  })

  it('does not replay frames sent by the reconnecting role', () => {
    const ring = new OpaqueCompanionFrameRing()
    ring.push('host-frame', 'host', 10_000)
    ring.push('mobile-frame', 'mobile', 10_001)
    expect(ring.recent(10_001, 'mobile').map((frame) => frame.data)).toEqual(['host-frame'])
    expect(ring.recent(10_001, 'host').map((frame) => frame.data)).toEqual(['mobile-frame'])
  })

  it('rate limits each membership token independently', () => {
    const limiter = new CompanionRelayRateLimiter()
    let allowed = 0
    for (let index = 0; index < 130; index += 1) if (limiter.allow('token-a', 1_000 + index)) allowed += 1
    expect(allowed).toBe(120)
    expect(limiter.allow('token-b', 1_000)).toBe(true)
  })
})

describe('POST /api/v1/companion/pairing room hijack & auth hardening', () => {
  function createFakeRelayBinding() {
    const requestedRoomIds: string[] = []
    const memberships: Array<{ roomId: string; role: string; token: string }> = []
    const binding = {
      idFromName(name: string) {
        requestedRoomIds.push(name)
        return { name } as unknown as DurableObjectId
      },
      get(id: DurableObjectId) {
        const roomId = (id as unknown as { name: string }).name
        return {
          async fetch(_url: string, init?: RequestInit) {
            const payload = JSON.parse(String(init?.body ?? '{}')) as { role: string; token: string }
            memberships.push({ roomId, role: payload.role, token: payload.token })
            return Response.json({ ok: true })
          }
        }
      }
    } as unknown as DurableObjectNamespace
    return { binding, requestedRoomIds, memberships }
  }

  it('rejects unauthenticated pairing requests with 401', async () => {
    const db = createSqliteD1Database()
    const { binding, requestedRoomIds } = createFakeRelayBinding()
    const event = createTestEvent({
      db,
      method: 'POST',
      url: '/api/v1/companion/pairing',
      body: { roomId: 'victim-room-001' },
      env: { COMPANION_RELAY: binding } as never
    })

    await expect(pairingPost(event)).rejects.toMatchObject({ statusCode: 401 })
    expect(requestedRoomIds).toEqual([])
  })

  it('always server-generates roomId and ignores caller-supplied roomId to prevent room hijacking', async () => {
    const db = createSqliteD1Database()
    const user = await seedTestUser(db, { email: 'companion-host@example.test' })
    const token = await createAppToken(createTestEvent({ db }), user.id, { deviceId: 'host-mac-1' })
    const { binding, requestedRoomIds, memberships } = createFakeRelayBinding()

    const makeAuthedEvent = (body: unknown) =>
      createTestEvent({
        db,
        method: 'POST',
        url: '/api/v1/companion/pairing',
        headers: { authorization: `Bearer ${token}` },
        body,
        env: { COMPANION_RELAY: binding } as never
      })

    const first = await pairingPost(makeAuthedEvent({ roomId: 'victim-room-001' }))
    const second = await pairingPost(makeAuthedEvent({ roomId: 'victim-room-001' }))

    expect(first.roomId).toMatch(/^room_[0-9a-f-]{36}$/)
    expect(second.roomId).toMatch(/^room_[0-9a-f-]{36}$/)
    expect(first.roomId).not.toBe('victim-room-001')
    expect(second.roomId).not.toBe('victim-room-001')
    expect(first.roomId).not.toBe(second.roomId)
    expect(first.hostToken).not.toBe(first.mobileToken)
    expect(first.relayUrl).toBe(`/api/v1/companion/relay/${encodeURIComponent(first.roomId)}`)

    expect(requestedRoomIds).toEqual([first.roomId, second.roomId])
    expect(requestedRoomIds).not.toContain('victim-room-001')
    expect(memberships.filter((m) => m.roomId === first.roomId).map((m) => m.role)).toEqual([
      'host',
      'mobile'
    ])
  })
})
