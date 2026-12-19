import { describe, expect, it } from 'vitest'
import {
  DEFAULT_WORLD_CLOCK_CITIES,
  formatWorldClockEntry,
  isValidIanaTimeZone,
  resolveWorldClockCities,
  WORLD_CLOCKS_MAX_CITIES
} from './world-clocks-utils'

describe('world-clocks-utils', () => {
  it('falls back to 3 default cities when settings.cities is missing or invalid', () => {
    expect(resolveWorldClockCities()).toEqual([...DEFAULT_WORLD_CLOCK_CITIES])
    expect(resolveWorldClockCities({ cities: [] })).toEqual([...DEFAULT_WORLD_CLOCK_CITIES])
    expect(resolveWorldClockCities({ cities: ['Invalid/Timezone', 123, null] })).toEqual([
      ...DEFAULT_WORLD_CLOCK_CITIES
    ])
  })

  it('resolves preset ids, raw IANA timezones, and structured city objects capped at 12 unique cities', () => {
    const cities = resolveWorldClockCities({
      cities: [
        'tokyo',
        'Europe/Zurich',
        { id: 'nyc', city: 'NYC', timeZone: 'America/New_York' },
        { id: 'sf', label: 'SF Bay', timeZone: 'America/Los_Angeles' },
        'tokyo',
        'Invalid/Zone',
        'london',
        'paris',
        'berlin',
        'shanghai',
        'singapore',
        'sydney',
        'dubai',
        'seoul',
        'utc',
        'America/Chicago'
      ]
    })

    expect(cities).toHaveLength(WORLD_CLOCKS_MAX_CITIES)
    expect(cities[0]).toEqual({ id: 'tokyo', city: 'Tokyo', timeZone: 'Asia/Tokyo' })
    expect(cities[1]).toEqual({ id: 'europe-zurich', city: 'Zurich', timeZone: 'Europe/Zurich' })
    expect(cities[2]).toEqual({ id: 'nyc', city: 'NYC', timeZone: 'America/New_York' })
    expect(cities[3]).toEqual({ id: 'sf', city: 'SF Bay', timeZone: 'America/Los_Angeles' })
  })

  it('validates IANA timezones fail-closed', () => {
    expect(isValidIanaTimeZone('Asia/Tokyo')).toBe(true)
    expect(isValidIanaTimeZone('UTC')).toBe(true)
    expect(isValidIanaTimeZone('Not/A_Zone')).toBe(false)
    expect(isValidIanaTimeZone('')).toBe(false)
  })

  it('formats offline time, offset delta, day relation, and night flag deterministically', () => {
    // 2026-12-19T22:30:00Z -> UTC is 22:30 (Dec 19), Tokyo (UTC+9) is 07:30 (Dec 20, tomorrow, +9h, daytime)
    const nowMs = Date.UTC(2026, 11, 19, 22, 30, 0)
    const entry = formatWorldClockEntry(
      { id: 'tokyo', city: 'Tokyo', timeZone: 'Asia/Tokyo' },
      nowMs,
      'en-US',
      'UTC'
    )

    expect(entry.timeText).toBe('07:30')
    expect(entry.offsetText).toBe('+9h')
    expect(entry.dayRelationKey).toBe('tomorrow')
    expect(entry.isNight).toBe(false)
    expect(entry.copyText).toContain('Tokyo')
    expect(entry.copyText).toContain('07:30')
  })
})
