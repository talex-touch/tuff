import type {
  LauncherWidgetLocalConfig,
  LauncherWidgetRuntimeContext
} from '@talex-touch/utils/core-box/launcher-widgets'
import type { NetworkResponse } from '@talex-touch/utils/network'
import { validateLauncherWidgetSnapshot } from '@talex-touch/utils/core-box/launcher-widgets'
import { describe, expect, it, vi } from 'vitest'
import type { LauncherWidgetNavigator } from '../host-navigation'
import type { LauncherWidgetLocalConfigStore } from '../local-widget-config-store'
import { OPEN_METEO_FORECAST_URL, WeatherService } from '../services/weather-service'
import { createWeatherAdapter } from './weather'

function makeCtx(
  overrides: Partial<LauncherWidgetRuntimeContext> = {}
): LauncherWidgetRuntimeContext {
  return {
    cardId: 'card-weather',
    widgetType: 'weather',
    span: 6,
    density: 'wide',
    pageIndex: 0,
    maskTitles: false,
    settings: { unit: 'celsius' },
    platform: 'darwin',
    locale: 'en-US',
    ...overrides
  }
}

function makeLocalStore(initial: LauncherWidgetLocalConfig): LauncherWidgetLocalConfigStore {
  let state = initial
  return {
    read: () => state,
    applyPatch: async (patch) => {
      state = {
        weather: patch.weather !== undefined ? patch.weather : state.weather,
        flight: patch.flight !== undefined ? patch.flight : state.flight
      }
      return { ok: true, config: state }
    }
  }
}

function makeNavigator(): LauncherWidgetNavigator & {
  openManageWidgets: ReturnType<typeof vi.fn>
} {
  return {
    openDestination: vi.fn(() => true),
    openConversation: vi.fn(() => true),
    openManageWidgets: vi.fn(() => true)
  }
}

function makeForecastResponse(): NetworkResponse<unknown> {
  return {
    status: 200,
    statusText: 'OK',
    headers: {},
    url: OPEN_METEO_FORECAST_URL,
    ok: true,
    data: {
      timezone: 'America/Los_Angeles',
      current: {
        time: '2026-12-19T10:00',
        temperature_2m: 18,
        apparent_temperature: 17,
        weather_code: 2,
        is_day: 1
      },
      daily: {
        temperature_2m_max: [21],
        temperature_2m_min: [13]
      },
      hourly: {
        time: [
          '2026-12-19T10:00',
          '2026-12-19T11:00',
          '2026-12-19T12:00',
          '2026-12-19T13:00',
          '2026-12-19T14:00',
          '2026-12-19T15:00'
        ],
        temperature_2m: [18, 19, 20, 21, 20, 19],
        apparent_temperature: [17, 18, 19, 20, 19, 18],
        weather_code: [2, 0, 0, 1, 3, 61],
        is_day: [1, 1, 1, 1, 1, 1]
      }
    }
  }
}

describe('createWeatherAdapter', () => {
  it('returns empty configure prompt and makes 0 network calls when no city is saved locally', async () => {
    const request = vi.fn(async () => makeForecastResponse())
    const weatherService = new WeatherService({ networkClient: { request } })
    const navigator = makeNavigator()
    const adapter = createWeatherAdapter({
      localConfigStore: makeLocalStore({ weather: null, flight: null }),
      weatherService,
      navigator
    })

    const snap = await adapter.readSnapshot(makeCtx())
    expect(validateLauncherWidgetSnapshot(snap).ok).toBe(true)
    expect(snap.status).toBe('empty')
    expect(snap.reasonCode).toBe('WEATHER_NOT_CONFIGURED')
    expect(snap.reasonMessageKey).toBe('corebox.widgets.empty.weatherUnconfigured')
    expect(snap.primaryAction?.id).toBe('configure-weather')
    expect(request).not.toHaveBeenCalled()

    const configRes = await adapter.invokeAction(makeCtx(), 'configure-weather')
    expect(configRes).toEqual({ ok: true, closeCoreBox: true })
    expect(navigator.openManageWidgets).toHaveBeenCalledTimes(1)
  })

  it('renders valid weather forecast, cycles hourly slots via next-hour and pageIndex, and toggles °C/°F without extra network calls', async () => {
    let nowMs = 5_000_000
    const request = vi.fn(async () => makeForecastResponse())
    const weatherService = new WeatherService({
      networkClient: { request },
      now: () => nowMs
    })
    const navigator = makeNavigator()
    const updateCardUnit = vi.fn(() => true)

    const adapter = createWeatherAdapter({
      localConfigStore: makeLocalStore({
        weather: {
          city: 'San\nFrancisco',
          country: 'United States',
          latitude: 37.7749,
          longitude: -122.4194,
          timeZone: 'America/Los_Angeles'
        },
        flight: null
      }),
      weatherService,
      navigator,
      updateCardUnit,
      now: () => nowMs
    })

    const snap = await adapter.readSnapshot(makeCtx())
    expect(validateLauncherWidgetSnapshot(snap).ok).toBe(true)
    expect(snap.status).toBe('ready')
    expect(snap.pageIndex).toBe(0)
    expect(snap.pageCount).toBe(6)
    expect(snap.primaryAction?.id).toBe('next-hour')
    expect(snap.actions?.map((a) => a.id)).toEqual([
      'next-hour',
      'toggle-unit',
      'refresh',
      'configure-weather'
    ])
    expect(snap.body.kind).toBe('weather')
    if (snap.body.kind === 'weather') {
      expect(snap.body.city).toBe('San Francisco')
      expect(snap.body.tempText).toBe('18°')
      expect(snap.body.feelsLikeText).toBe('17°')
      expect(snap.body.highLowText).toBe('21° / 13°')
      expect(snap.body.unit).toBe('C')
      expect(snap.body.hourly).toHaveLength(6)
      expect(snap.body.activeHourIndex).toBe(0)
    }

    // Enter -> next-hour cycles activeHourIndex to 1 without another network call
    const nextRes = await adapter.invokeAction(makeCtx(), 'next-hour')
    expect(nextRes.ok).toBe(true)
    expect(nextRes.snapshot && validateLauncherWidgetSnapshot(nextRes.snapshot).ok).toBe(true)
    expect(nextRes.snapshot?.pageIndex).toBe(1)
    if (nextRes.snapshot?.body.kind === 'weather') {
      expect(nextRes.snapshot.body.activeHourIndex).toBe(1)
      expect(nextRes.snapshot.body.tempText).toBe('19°')
    }
    expect(request).toHaveBeenCalledTimes(1)

    // ⇧⌘↓ -> renderer advances pageIndex to 3 -> aligns cleanly
    const pagedSnap = await adapter.readSnapshot(makeCtx({ pageIndex: 3 }))
    expect(validateLauncherWidgetSnapshot(pagedSnap).ok).toBe(true)
    expect(pagedSnap.pageIndex).toBe(3)
    if (pagedSnap.body.kind === 'weather') {
      expect(pagedSnap.body.activeHourIndex).toBe(3)
      expect(pagedSnap.body.tempText).toBe('21°')
    }

    // ⌘K -> toggle-unit converts to Fahrenheit with 0 extra network calls
    const toggleRes = await adapter.invokeAction(
      makeCtx({ settings: { unit: 'celsius' } }),
      'toggle-unit'
    )
    expect(toggleRes.ok).toBe(true)
    expect(toggleRes.messageKey).toBe('corebox.widgets.feedback.weatherUnitToggled')
    expect(toggleRes.messageParams).toEqual({ unit: '°F' })
    expect(updateCardUnit).toHaveBeenCalledWith('card-weather', 'fahrenheit')
    expect(toggleRes.snapshot?.body.kind === 'weather' && toggleRes.snapshot.body.unit).toBe('F')
    expect(toggleRes.snapshot?.body.kind === 'weather' && toggleRes.snapshot.body.tempText).toBe(
      '64°'
    )
    expect(request).toHaveBeenCalledTimes(1)

    // ⌘K -> refresh after cooldown forces upstream refresh
    nowMs += 20_000
    const refreshRes = await adapter.invokeAction(makeCtx(), 'refresh')
    expect(refreshRes.ok).toBe(true)
    expect(refreshRes.messageKey).toBe('corebox.widgets.feedback.refreshed')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('degrades honestly when Open-Meteo forecast fetch fails', async () => {
    const request = vi.fn(async () => {
      throw new Error('offline')
    })
    const adapter = createWeatherAdapter({
      localConfigStore: makeLocalStore({
        weather: { city: 'London', latitude: 51.5072, longitude: -0.1276 },
        flight: null
      }),
      weatherService: new WeatherService({ networkClient: { request } }),
      navigator: makeNavigator()
    })

    const snap = await adapter.readSnapshot(makeCtx())
    expect(validateLauncherWidgetSnapshot(snap).ok).toBe(true)
    expect(snap.status).toBe('degraded')
    expect(snap.reasonCode).toBe('WEATHER_FETCH_FAILED')
    expect(snap.actions?.map((a) => a.id)).toEqual(['refresh', 'configure-weather'])
  })
})
