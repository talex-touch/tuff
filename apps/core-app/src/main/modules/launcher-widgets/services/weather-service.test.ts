import type { LauncherWidgetWeatherLocation } from '@talex-touch/utils/core-box/launcher-widgets'
import type { NetworkRequestOptions, NetworkResponse } from '@talex-touch/utils/network'
import { describe, expect, it, vi } from 'vitest'
import {
  convertCelsiusTemperature,
  formatWeatherTemperature,
  mapWmoWeatherCondition,
  OPEN_METEO_FORECAST_URL,
  OPEN_METEO_GEOCODING_URL,
  parseServerCacheTtlMs,
  WEATHER_MIN_CACHE_TTL_MS,
  WeatherService
} from './weather-service'

const TOKYO: LauncherWidgetWeatherLocation = {
  city: 'Tokyo',
  country: 'Japan',
  latitude: 35.6762,
  longitude: 139.6503,
  timeZone: 'Asia/Tokyo'
}

function makeOpenMeteoForecastResponse(
  headers: Record<string, string> = {},
  tempC = 20
): NetworkResponse<unknown> {
  return {
    status: 200,
    statusText: 'OK',
    headers,
    url: OPEN_METEO_FORECAST_URL,
    ok: true,
    data: {
      timezone: 'Asia/Tokyo',
      current: {
        time: '2026-12-19T14:00',
        temperature_2m: tempC,
        apparent_temperature: tempC - 1,
        weather_code: 1,
        is_day: 1
      },
      daily: {
        temperature_2m_max: [tempC + 3],
        temperature_2m_min: [tempC - 5]
      },
      hourly: {
        time: [
          '2026-12-19T13:00',
          '2026-12-19T14:00',
          '2026-12-19T15:00',
          '2026-12-19T16:00',
          '2026-12-19T17:00',
          '2026-12-19T18:00',
          '2026-12-19T19:00',
          '2026-12-19T20:00'
        ],
        temperature_2m: [19, tempC, 21, 20, 18, 17, 16, 15],
        apparent_temperature: [18, tempC - 1, 20, 19, 17, 16, 15, 14],
        weather_code: [0, 1, 2, 3, 61, 61, 0, 0],
        is_day: [1, 1, 1, 1, 0, 0, 0, 0]
      }
    }
  }
}

describe('WeatherService', () => {
  it('fetches via injected NetworkService, enforces >= 15m TTL, respects server cache headers, and honors refresh cooldown', async () => {
    let nowMs = 1_000_000
    const request = vi.fn(async (_opts: NetworkRequestOptions) =>
      makeOpenMeteoForecastResponse({ 'cache-control': 'max-age=60' }, 20)
    )

    const service = new WeatherService({
      networkClient: { request },
      now: () => nowMs
    })

    // Initial fetch calls Open-Meteo Forecast API via NetworkService
    const first = await service.getForecast(TOKYO)
    expect(first.ok).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0]?.[0]?.url).toBe(OPEN_METEO_FORECAST_URL)
    expect(request.mock.calls[0]?.[0]?.query).toMatchObject({
      latitude: '35.6762',
      longitude: '139.6503',
      temperature_unit: 'celsius',
      timezone: 'Asia/Tokyo'
    })

    if (first.ok) {
      expect(first.fromCache).toBe(false)
      expect(first.data.currentTempC).toBe(20)
      expect(first.data.highTempC).toBe(23)
      expect(first.data.lowTempC).toBe(15)
      // Slices 6 upcoming hours starting at 14:00 (skips past 13:00)
      expect(first.data.hourly).toHaveLength(6)
      expect(first.data.hourly[0]?.timeText).toBe('14:00')
      expect(first.data.hourly[5]?.timeText).toBe('19:00')
      // Even though server sent max-age=60, minimum 15-minute TTL floor is enforced
      expect(first.data.expiresAt - first.data.fetchedAt).toBe(WEATHER_MIN_CACHE_TTL_MS)
    }

    // 10 minutes later -> served from cache with 0 network calls
    nowMs += 10 * 60 * 1000
    const cached = await service.getForecast(TOKYO)
    expect(cached.ok && cached.fromCache).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)

    // Server sends longer Cache-Control: max-age=1800 (30 min) -> respected
    nowMs += 6 * 60 * 1000 // total 16 min (> 15 min)
    request.mockResolvedValueOnce(
      makeOpenMeteoForecastResponse({ 'Cache-Control': 'public, max-age=1800' }, 22)
    )
    const refreshed = await service.getForecast(TOKYO)
    expect(refreshed.ok && !refreshed.fromCache).toBe(true)
    expect(request).toHaveBeenCalledTimes(2)
    if (refreshed.ok) {
      expect(refreshed.data.expiresAt - refreshed.data.fetchedAt).toBe(30 * 60 * 1000)
    }

    // 20 minutes later -> still within 30-min server TTL -> cache hit!
    nowMs += 20 * 60 * 1000
    const serverCached = await service.getForecast(TOKYO)
    expect(serverCached.ok && serverCached.fromCache).toBe(true)
    expect(request).toHaveBeenCalledTimes(2)

    // Explicit forceRefresh immediately after fresh fetch hits cooldown; after cooldown it bypasses cache
    request.mockResolvedValueOnce(makeOpenMeteoForecastResponse({}, 25))
    const forcedAfterWait = await service.getForecast(TOKYO, { forceRefresh: true })
    expect(forcedAfterWait.ok && !forcedAfterWait.fromCache).toBe(true)
    expect(request).toHaveBeenCalledTimes(3)

    nowMs += 5_000 // within 15s cooldown
    const rateLimited = await service.getForecast(TOKYO, { forceRefresh: true })
    expect(rateLimited.ok && rateLimited.fromCache && rateLimited.rateLimited).toBe(true)
    expect(request).toHaveBeenCalledTimes(3)

    // invalidateCache forces clean re-fetch
    service.invalidateCache()
    expect(service.getForecastCacheSize()).toBe(0)
  })

  it('bounds forecast cache entries with LRU eviction and handles upstream errors honestly', async () => {
    const request = vi.fn(async () => makeOpenMeteoForecastResponse())
    const service = new WeatherService({
      networkClient: { request },
      maxCacheEntries: 2
    })

    await service.getForecast({ city: 'A', latitude: 1, longitude: 1 })
    await service.getForecast({ city: 'B', latitude: 2, longitude: 2 })
    await service.getForecast({ city: 'C', latitude: 3, longitude: 3 })
    expect(service.getForecastCacheSize()).toBe(2)

    request.mockRejectedValueOnce(new Error('network offline'))
    const failed = await service.getForecast({ city: 'D', latitude: 4, longitude: 4 })
    expect(failed.ok).toBe(false)
    if (!failed.ok) {
      expect(failed.code).toBe('WEATHER_FETCH_FAILED')
      expect(failed.messageKey).toBe('corebox.widgets.degraded.weatherUnavailable')
    }
  })

  it('searches cities via Open-Meteo Geocoding with 0 calls for short queries and caches results', async () => {
    const request = vi.fn(
      async (_opts: NetworkRequestOptions): Promise<NetworkResponse<unknown>> => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        url: OPEN_METEO_GEOCODING_URL,
        ok: true,
        data: {
          results: [
            {
              id: 1850147,
              name: 'Tokyo\n',
              country: 'Japan',
              admin1: 'Tokyo',
              latitude: 35.6895,
              longitude: 139.6917,
              timezone: 'Asia/Tokyo'
            },
            {
              id: 9999999,
              name: 'BadCoords',
              latitude: 999,
              longitude: 0
            }
          ]
        }
      })
    )

    const service = new WeatherService({ networkClient: { request } })

    // Short query (< 2 chars) issues 0 network requests
    const shortRes = await service.searchCities('a')
    expect(shortRes).toEqual({ ok: true, items: [] })
    expect(request).not.toHaveBeenCalled()

    const searchRes = await service.searchCities('Tokyo', { limit: 5, locale: 'en-US' })
    expect(searchRes.ok).toBe(true)
    expect(searchRes.items).toEqual([
      {
        id: '1850147',
        city: 'Tokyo',
        country: 'Japan',
        region: 'Tokyo',
        latitude: 35.6895,
        longitude: 139.6917,
        timeZone: 'Asia/Tokyo'
      }
    ])
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0]?.[0]?.url).toBe(OPEN_METEO_GEOCODING_URL)

    // Repeat query uses geocode cache
    const cachedSearch = await service.searchCities('tokyo', { limit: 5, locale: 'en-US' })
    expect(cachedSearch.ok).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)

    // Failure returns honest error
    request.mockRejectedValueOnce(new Error('timeout'))
    const failedSearch = await service.searchCities('Osaka')
    expect(failedSearch).toEqual({
      ok: false,
      items: [],
      code: 'WEATHER_GEOCODE_FAILED',
      messageKey: 'corebox.widgets.degraded.weatherSearchFailed'
    })
  })

  it('parses Cache-Control/Expires headers, converts temperatures, and maps WMO weather codes to verified icons', () => {
    expect(parseServerCacheTtlMs({ 'Cache-Control': 'max-age=1200' }, 0)).toBe(1_200_000)
    expect(parseServerCacheTtlMs({ expires: new Date(60_000).toUTCString() }, 0)).toBe(60_000)
    expect(parseServerCacheTtlMs({}, 0)).toBeNull()

    expect(convertCelsiusTemperature(0, 'fahrenheit')).toBe(32)
    expect(formatWeatherTemperature(20, 'celsius')).toBe('20°')
    expect(formatWeatherTemperature(20, 'fahrenheit')).toBe('68°')

    expect(mapWmoWeatherCondition(0, true)).toEqual({
      icon: 'i-ri-sun-line',
      conditionKey: 'corebox.widgets.weather.condition.clear'
    })
    expect(mapWmoWeatherCondition(0, false)).toEqual({
      icon: 'i-ri-moon-clear-line',
      conditionKey: 'corebox.widgets.weather.condition.clear'
    })
    expect(mapWmoWeatherCondition(95, true)).toEqual({
      icon: 'i-ri-thunderstorms-line',
      conditionKey: 'corebox.widgets.weather.condition.thunderstorm'
    })
  })
})
