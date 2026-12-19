import type { NetworkRequestOptions, NetworkResponse } from '@talex-touch/utils/network'
import { describe, expect, it, vi } from 'vitest'
import {
  buildFlightTrackerWebUrl,
  FLIGHT_CACHE_MAX_ENTRIES,
  FLIGHT_MATCH_CACHE_TTL_MS,
  FLIGHT_MISS_CACHE_TTL_MS,
  FlightService
} from './flight-service'

function makeFlightResponse(overrides: Record<string, unknown> = {}): NetworkResponse<unknown> {
  return {
    status: 200,
    statusText: 'OK',
    headers: {},
    url: 'https://flights.example.com/v1/status',
    ok: true,
    data: {
      flightNumber: 'BA282',
      originCode: 'LAX',
      destinationCode: 'LHR',
      status: 'in-flight',
      gate: 'B14',
      terminal: 'T5',
      revisedDepartureTime: '2026-12-19T18:00:00Z',
      revisedArrivalTime: '2026-12-20T04:00:00Z',
      departureTimeZone: 'America/Los_Angeles',
      arrivalTimeZone: 'Europe/London',
      ...overrides
    }
  }
}

describe('FlightService', () => {
  it('fails closed as FLIGHT_FEED_UNCONFIGURED with 0 network calls when no HTTPS feed is configured', async () => {
    const request = vi.fn(async () => makeFlightResponse())
    const service = new FlightService({
      networkClient: { request },
      getEnvFeedUrl: () => undefined
    })

    const result = await service.lookupFlight({ flightNumber: 'BA282' })
    expect(result).toEqual({
      kind: 'unavailable',
      flightNumber: 'BA282',
      reasonCode: 'FLIGHT_FEED_UNCONFIGURED'
    })
    expect(request).not.toHaveBeenCalled()

    // Non-HTTPS env URL is also rejected fail-closed with 0 network calls
    const insecureService = new FlightService({
      networkClient: { request },
      getEnvFeedUrl: () => 'http://insecure.example.com/flights'
    })
    const insecureRes = await insecureService.lookupFlight({ flightNumber: 'BA282' })
    expect(insecureRes).toEqual({
      kind: 'unavailable',
      flightNumber: 'BA282',
      reasonCode: 'FLIGHT_FEED_UNCONFIGURED'
    })
    expect(request).not.toHaveBeenCalled()
  })

  it('parses route, gate, revised airport clocks, elapsed progress, and caches matches for 5m / misses for 24h', async () => {
    // 5 hours into a 10-hour flight (18:00Z -> 04:00Z next day) => progress = 0.5, remaining = 5h
    let nowMs = Date.UTC(2026, 11, 19, 23, 0, 0)
    const request = vi.fn(async (_opts: NetworkRequestOptions) => makeFlightResponse())

    const service = new FlightService({
      networkClient: { request },
      getEnvFeedUrl: () => 'https://flights.example.com/v1/flights/{flight}',
      now: () => nowMs
    })

    const res = await service.lookupFlight({ flightNumber: 'ba 282' })
    expect(res.kind).toBe('found')
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0]?.[0]?.url).toBe('https://flights.example.com/v1/flights/BA282')
    if (res.kind === 'found') {
      expect(res.fromCache).toBe(false)
      expect(res.data.flightNumber).toBe('BA282')
      expect(res.data.originCode).toBe('LAX')
      expect(res.data.destinationCode).toBe('LHR')
      expect(res.data.originTimeText).toBe('10:00') // 18:00Z in America/Los_Angeles (UTC-8 in Dec)
      expect(res.data.destinationTimeText).toBe('04:00') // 04:00Z in Europe/London (UTC+0 in Dec)
      expect(res.data.gate).toBe('B14')
      expect(res.data.terminal).toBe('T5')
      expect(res.data.status).toBe('in-flight')
      expect(res.data.statusKey).toBe('corebox.widgets.flight.status.inFlight')
      expect(res.data.progress).toBeCloseTo(0.5, 4)
      expect(res.data.remainingText).toBe('5h')
    }

    // 4 minutes later -> 5m match cache hit
    nowMs += FLIGHT_MATCH_CACHE_TTL_MS - 60_000
    const cachedHit = await service.lookupFlight({ flightNumber: 'BA282' })
    expect(cachedHit.kind === 'found' && cachedHit.fromCache).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)

    // After 5m -> cache expires and re-fetches
    nowMs += 61_000
    const refreshed = await service.lookupFlight({ flightNumber: 'BA282' })
    expect(refreshed.kind === 'found' && !refreshed.fromCache).toBe(true)
    expect(request).toHaveBeenCalledTimes(2)

    // Confirmed 404 miss is cached for 24h
    request.mockResolvedValueOnce({
      status: 404,
      statusText: 'Not Found',
      headers: {},
      url: 'https://flights.example.com/v1/flights/XX404',
      ok: false,
      data: null
    })
    const miss1 = await service.lookupFlight({ flightNumber: 'XX404' })
    expect(miss1).toEqual({ kind: 'not-found', flightNumber: 'XX404', fromCache: false })
    expect(request).toHaveBeenCalledTimes(3)

    // 12 hours later -> still cached as miss
    nowMs += 12 * 60 * 60 * 1000
    const missCached = await service.lookupFlight({ flightNumber: 'XX404' })
    expect(missCached).toEqual({ kind: 'not-found', flightNumber: 'XX404', fromCache: true })
    expect(request).toHaveBeenCalledTimes(3)

    // Explicit forceRefresh bypasses 24h miss cache once cooldown permits, then enforces cooldown
    request.mockResolvedValueOnce(makeFlightResponse({ flightNumber: 'XX404' }))
    const missBypassed = await service.lookupFlight(
      { flightNumber: 'XX404' },
      { forceRefresh: true }
    )
    expect(missBypassed.kind === 'found' && !missBypassed.fromCache).toBe(true)
    expect(request).toHaveBeenCalledTimes(4)

    // Immediate second explicit refresh hits cooldown guard (0 network calls)
    nowMs += 5_000
    const rateLimited = await service.lookupFlight(
      { flightNumber: 'XX404' },
      { forceRefresh: true }
    )
    expect(rateLimited.kind === 'found' && rateLimited.fromCache && rateLimited.rateLimited).toBe(
      true
    )
    expect(request).toHaveBeenCalledTimes(4)

    // 24h TTL expiry for a fresh miss
    request.mockResolvedValueOnce({
      status: 404,
      statusText: 'Not Found',
      headers: {},
      url: 'https://flights.example.com/v1/flights/YY404',
      ok: false,
      data: null
    })
    await service.lookupFlight({ flightNumber: 'YY404' })
    nowMs += FLIGHT_MISS_CACHE_TTL_MS + 1_000
    request.mockResolvedValueOnce(makeFlightResponse({ flightNumber: 'YY404' }))
    const after24h = await service.lookupFlight({ flightNumber: 'YY404' })
    expect(after24h.kind === 'found' && !after24h.fromCache).toBe(true)
  })

  it('enforces bounded 128-entry LRU cache eviction and does not cache transient network failures as 24h misses', async () => {
    expect(FLIGHT_CACHE_MAX_ENTRIES).toBe(128)
    const request = vi.fn(async (opts: NetworkRequestOptions) => {
      const flight = String(opts.query?.flight ?? 'BA1')
      return makeFlightResponse({ flightNumber: flight })
    })
    const service = new FlightService({
      networkClient: { request },
      getEnvFeedUrl: () => 'https://flights.example.com/v1/status',
      maxCacheEntries: 2
    })

    await service.lookupFlight({ flightNumber: 'BA1' })
    await service.lookupFlight({ flightNumber: 'BA2' })
    // Touch BA1 so BA2 becomes LRU
    await service.lookupFlight({ flightNumber: 'BA1' })
    expect(request).toHaveBeenCalledTimes(2)

    // Insert BA3 -> evicts BA2 (LRU), keeping BA1 and BA3
    await service.lookupFlight({ flightNumber: 'BA3' })
    expect(service.getCacheSize()).toBe(2)

    await service.lookupFlight({ flightNumber: 'BA1' }) // still cached
    expect(request).toHaveBeenCalledTimes(3)
    await service.lookupFlight({ flightNumber: 'BA2' }) // evicted -> re-fetched
    expect(request).toHaveBeenCalledTimes(4)

    // Transient network error returns unavailable and is NOT cached
    request.mockRejectedValueOnce(new Error('503'))
    const err1 = await service.lookupFlight({ flightNumber: 'DL99' })
    expect(err1).toEqual({
      kind: 'unavailable',
      flightNumber: 'DL99',
      reasonCode: 'FLIGHT_FEED_UNAVAILABLE'
    })
    request.mockResolvedValueOnce(makeFlightResponse({ flightNumber: 'DL99' }))
    const recovered = await service.lookupFlight({ flightNumber: 'DL99' })
    expect(recovered.kind).toBe('found')

    expect(buildFlightTrackerWebUrl('ba 282')).toBe('https://www.flightaware.com/live/flight/BA282')
    expect(buildFlightTrackerWebUrl('invalid!!')).toBeNull()
  })
})
