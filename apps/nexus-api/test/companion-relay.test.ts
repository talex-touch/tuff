import { describe, expect, it } from 'vitest'
import {
  COMPANION_RELAY_MAX_FRAME_BYTES,
  CompanionRelayRateLimiter,
  OpaqueCompanionFrameRing,
  validateOpaqueRelayFrame
} from '../server/utils/companionRelay'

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
