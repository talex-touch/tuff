import type {
  LauncherWidgetLocalConfig,
  LauncherWidgetRuntimeContext
} from '@talex-touch/utils/core-box/launcher-widgets'
import type { NetworkResponse } from '@talex-touch/utils/network'
import { validateLauncherWidgetSnapshot } from '@talex-touch/utils/core-box/launcher-widgets'
import { describe, expect, it, vi } from 'vitest'
import type { LauncherWidgetNavigator } from '../host-navigation'
import type { LauncherWidgetLocalConfigStore } from '../local-widget-config-store'
import { FlightService } from '../services/flight-service'
import { createFlightTrackerAdapter } from './flight-tracker'

function makeCtx(
  overrides: Partial<LauncherWidgetRuntimeContext> = {}
): LauncherWidgetRuntimeContext {
  return {
    cardId: 'card-flight',
    widgetType: 'flight-tracker',
    span: 6,
    density: 'wide',
    pageIndex: 0,
    maskTitles: false,
    settings: {},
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

describe('createFlightTrackerAdapter', () => {
  it('returns empty configure prompt with 0 network calls when no flight number is saved', async () => {
    const request = vi.fn()
    const navigator = makeNavigator()
    const adapter = createFlightTrackerAdapter({
      localConfigStore: makeLocalStore({ weather: null, flight: null }),
      flightService: new FlightService({
        networkClient: { request },
        getEnvFeedUrl: () => 'https://flights.example.com/status'
      }),
      navigator,
      writeClipboardText: vi.fn(),
      openExternal: vi.fn(async () => undefined)
    })

    const snap = await adapter.readSnapshot(makeCtx())
    expect(validateLauncherWidgetSnapshot(snap).ok).toBe(true)
    expect(snap.status).toBe('empty')
    expect(snap.reasonCode).toBe('FLIGHT_NOT_CONFIGURED')
    expect(snap.reasonMessageKey).toBe('corebox.widgets.empty.flightUnconfigured')
    expect(snap.primaryAction?.id).toBe('configure-flight')
    expect(request).not.toHaveBeenCalled()

    const configRes = await adapter.invokeAction(makeCtx(), 'configure-flight')
    expect(configRes).toEqual({ ok: true, closeCoreBox: true })
    expect(navigator.openManageWidgets).toHaveBeenCalledTimes(1)
  })

  it('honestly returns unavailable (NEVER fabricates mock flight data) when flight is saved without a configured feed, with working open-tracker & copy actions', async () => {
    const request = vi.fn()
    const openedUrls: string[] = []
    const copied: string[] = []
    const navigator = makeNavigator()

    const adapter = createFlightTrackerAdapter({
      localConfigStore: makeLocalStore({
        weather: null,
        flight: { flightNumber: 'BA282' }
      }),
      flightService: new FlightService({
        networkClient: { request },
        getEnvFeedUrl: () => undefined
      }),
      navigator,
      writeClipboardText: (text) => copied.push(text),
      openExternal: async (url) => {
        openedUrls.push(url)
      }
    })

    const snap = await adapter.readSnapshot(makeCtx())
    expect(validateLauncherWidgetSnapshot(snap).ok).toBe(true)
    expect(snap.status).toBe('unavailable')
    expect(snap.reasonCode).toBe('FLIGHT_FEED_UNCONFIGURED')
    expect(snap.reasonMessageKey).toBe('corebox.widgets.unavailable.flightFeedUnconfigured')
    expect(snap.reasonMessageParams).toEqual({ flight: 'BA282' })
    expect(snap.body.kind).toBe('status')
    if (snap.body.kind === 'status') {
      expect(snap.body.title).toBe('BA282')
      expect(snap.body.ctaActionId).toBe('open-tracker')
    }
    expect(snap.primaryAction).toEqual({
      id: 'open-tracker',
      labelKey: 'corebox.widgets.actions.openFlightTracker',
      labelParams: { flight: 'BA282' }
    })
    expect(snap.actions?.map((a) => a.id)).toEqual([
      'open-tracker',
      'copy-flight-number',
      'refresh',
      'configure-flight'
    ])
    expect(request).not.toHaveBeenCalled()

    // Enter / ⌘K -> open-tracker opens validated FlightAware URL
    const openRes = await adapter.invokeAction(makeCtx(), 'open-tracker')
    expect(openRes).toEqual({ ok: true, closeCoreBox: true })
    expect(openedUrls).toEqual(['https://www.flightaware.com/live/flight/BA282'])

    // ⌘K -> copy-flight-number copies normalized flight number
    const copyRes = await adapter.invokeAction(makeCtx(), 'copy-flight-number')
    expect(copyRes).toEqual({ ok: true, messageKey: 'corebox.widgets.feedback.copied' })
    expect(copied).toEqual(['BA282'])

    // ⌘K -> refresh honestly reports feed unconfigured (never fake ok)
    const refreshRes = await adapter.invokeAction(makeCtx(), 'refresh')
    expect(refreshRes.ok).toBe(false)
    expect(refreshRes.code).toBe('FLIGHT_FEED_UNCONFIGURED')
  })

  it('renders live flight body from a configured HTTPS feed and supports refresh + unavailable degradation', async () => {
    let nowMs = Date.UTC(2026, 11, 19, 21, 0, 0)
    const request = vi.fn(
      async (): Promise<NetworkResponse<unknown>> => ({
        status: 200,
        statusText: 'OK',
        headers: {},
        url: 'https://flights.example.com/status',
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
          arrivalTimeZone: 'Europe/London'
        }
      })
    )

    const adapter = createFlightTrackerAdapter({
      localConfigStore: makeLocalStore({
        weather: null,
        flight: { flightNumber: 'BA282', feedUrl: 'https://flights.example.com/status' }
      }),
      flightService: new FlightService({
        networkClient: { request },
        now: () => nowMs
      }),
      navigator: makeNavigator(),
      writeClipboardText: vi.fn(),
      openExternal: vi.fn(async () => undefined),
      now: () => nowMs
    })

    const snap = await adapter.readSnapshot(makeCtx())
    expect(validateLauncherWidgetSnapshot(snap).ok).toBe(true)
    expect(snap.status).toBe('ready')
    expect(snap.body.kind).toBe('flight')
    if (snap.body.kind === 'flight') {
      expect(snap.body.flightNumber).toBe('BA282')
      expect(snap.body.originCode).toBe('LAX')
      expect(snap.body.destinationCode).toBe('LHR')
      expect(snap.body.gate).toBe('B14')
      expect(snap.body.progress).toBeCloseTo(0.3, 4)
      expect(snap.body.remainingText).toBe('7h')
    }

    // Explicit refresh succeeds once, then immediately rate-limits on second call
    const refresh1 = await adapter.invokeAction(makeCtx(), 'refresh')
    expect(refresh1.ok).toBe(true)
    expect(refresh1.messageKey).toBe('corebox.widgets.feedback.refreshed')

    nowMs += 5_000
    const refresh2 = await adapter.invokeAction(makeCtx(), 'refresh')
    expect(refresh2.ok).toBe(false)
    expect(refresh2.code).toBe('FLIGHT_REFRESH_RATE_LIMITED')
    expect(refresh2.messageKey).toBe('corebox.widgets.feedback.rateLimited')

    // After cooldown, upstream failure degrades honestly to FLIGHT_FEED_UNAVAILABLE
    nowMs += 35_000
    request.mockRejectedValueOnce(new Error('upstream down'))
    const refresh3 = await adapter.invokeAction(makeCtx(), 'refresh')
    expect(refresh3.ok).toBe(false)
    expect(refresh3.code).toBe('FLIGHT_FEED_UNAVAILABLE')
    expect(refresh3.snapshot?.status).toBe('unavailable')
    expect(refresh3.snapshot && validateLauncherWidgetSnapshot(refresh3.snapshot).ok).toBe(true)
  })
})
