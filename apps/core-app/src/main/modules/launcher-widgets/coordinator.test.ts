import type {
  CoreBoxWidgetsSetting,
  LauncherWidgetAdapter,
  LauncherWidgetSnapshot
} from '@talex-touch/utils/core-box/launcher-widgets'
import type {
  LauncherWidgetLayoutChangedPayload,
  LauncherWidgetSnapshotPushPayload
} from '@talex-touch/utils/transport/sdk/domains/launcher-widgets'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import {
  defineLauncherWidget,
  validateLauncherWidgetSnapshot
} from '@talex-touch/utils/core-box/launcher-widgets'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  assertHostOwnedLauncherWidgets,
  LauncherWidgetCoordinator,
  type LauncherWidgetSettingsStore
} from './coordinator'
import { HostMetricsSampler } from './host-metrics-sampler'
import { createBuiltinLauncherWidgetAdapters } from './adapters'
import type { LauncherWidgetNavigator } from './host-navigation'
import { LocalWidgetConfigStore } from './local-widget-config-store'
import { FlightService } from './services/flight-service'
import {
  OPEN_METEO_FORECAST_URL,
  OPEN_METEO_GEOCODING_URL,
  WeatherService
} from './services/weather-service'

function createMemorySettingsStore(initial: {
  enabled?: boolean
  layout?: CoreBoxWidgetsSetting
  failWrite?: boolean | 'throw'
}): LauncherWidgetSettingsStore & {
  setEnabled: (next: boolean) => void
  setFailWrite: (next: boolean | 'throw') => void
  getState: () => CoreBoxWidgetsSetting
} {
  let enabled = initial.enabled ?? true
  let failWrite: boolean | 'throw' = initial.failWrite ?? false
  let layout: CoreBoxWidgetsSetting = initial.layout ?? {
    hidden: false,
    maskTitles: false,
    cards: []
  }

  return {
    isEnabled: () => enabled,
    readLayout: () => layout,
    writeLayout: (next) => {
      if (failWrite === 'throw') {
        throw new Error('simulated disk full')
      }
      if (failWrite) {
        return false
      }
      layout = next
      return true
    },
    setEnabled: (next) => {
      enabled = next
    },
    setFailWrite: (next) => {
      failWrite = next
    },
    getState: () => layout
  }
}

function createFakeNavigator(): LauncherWidgetNavigator {
  return {
    openDestination: vi.fn(() => true),
    openConversation: vi.fn(() => true),
    openManageWidgets: vi.fn(() => true)
  }
}

function createDeterministicSampler(): HostMetricsSampler {
  return new HostMetricsSampler({
    platform: 'linux',
    readCpus: () => [
      {
        model: 'Test',
        speed: 3000,
        times: { user: 300, nice: 0, sys: 100, idle: 600, irq: 0 }
      }
    ],
    readTotalMem: () => 16 * 1024 ** 3,
    readFreeMem: () => 8 * 1024 ** 3,
    readLoadAvg: () => [1.0, 1.0, 1.0],
    readLocalIps: () => [{ name: 'eth0', family: 'IPv4', address: '10.0.0.2' }],
    readFileFn: async (p) => {
      if (p === '/proc/meminfo') {
        return 'MemTotal: 16777216 kB\nMemAvailable: 8388608 kB\n'
      }
      return 'Inter-|\n face |\n eth0: 1000 10 0 0 0 0 0 0 500 5 0 0 0 0 0 0\n'
    }
  })
}

describe('assertHostOwnedLauncherWidgets', () => {
  it('allows host callers and rejects plugin callers fail-closed', () => {
    expect(() =>
      assertHostOwnedLauncherWidgets({ sender: { id: 1 } } as unknown as HandlerContext)
    ).not.toThrow()

    expect(() =>
      assertHostOwnedLauncherWidgets({
        sender: { id: 2 },
        plugin: { name: 'evil-plugin' }
      } as unknown as HandlerContext)
    ).toThrow(/evil-plugin/)
  })
})

describe('LauncherWidgetCoordinator', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('enforces the authoritative native+renderer visibility AND-gate with 0 timers when hidden or searching', async () => {
    const sampler = createDeterministicSampler()
    const store = createMemorySettingsStore({
      enabled: true,
      layout: {
        hidden: false,
        maskTitles: false,
        cards: [
          { id: 'c-cpu', source: 'builtin', widgetType: 'cpu-usage', span: 4 },
          { id: 'c-mem', source: 'builtin', widgetType: 'memory-usage', span: 4 },
          { id: 'c-net', source: 'builtin', widgetType: 'network-speed', span: 4 }
        ]
      }
    })
    const pushes: LauncherWidgetSnapshotPushPayload[] = []
    const coordinator = new LauncherWidgetCoordinator({
      adapters: createBuiltinLauncherWidgetAdapters({
        sampler,
        navigator: createFakeNavigator(),
        writeClipboardText: vi.fn()
      }),
      settingsStore: store,
      metricsSampler: sampler,
      platform: 'linux',
      pushSink: {
        pushSnapshot: (p) => pushes.push(p),
        pushLayoutChanged: vi.fn()
      }
    })

    // 0 startup timers
    expect(coordinator.getActiveTimerCount()).toBe(0)
    expect(coordinator.isEffectiveActive()).toBe(false)

    // Renderer subscribes visible=true while native CoreBox is still hidden -> MUST stay 0 timers
    coordinator.handleSubscribe({
      visible: true,
      activeCardIds: ['c-cpu', 'c-mem', 'c-net']
    })
    expect(coordinator.isEffectiveActive()).toBe(false)
    expect(coordinator.getActiveTimerCount()).toBe(0)

    // Native CoreBox shows -> starts ONLY 1 shared hardware timer across all 3 hardware cards
    coordinator.setNativeVisibility(true)
    expect(coordinator.isEffectiveActive()).toBe(true)
    expect(coordinator.getActiveTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(10)
    expect(pushes.length).toBeGreaterThanOrEqual(3)
    for (let i = 1; i < pushes.length; i += 1) {
      expect(pushes[i]!.generation).toBeGreaterThan(pushes[i - 1]!.generation)
    }

    // User starts typing -> renderer sends visible=false -> IMMEDIATELY 0 timers
    coordinator.handleSubscribe({ visible: false, activeCardIds: [] })
    expect(coordinator.isEffectiveActive()).toBe(false)
    expect(coordinator.getActiveTimerCount()).toBe(0)

    // Re-subscribe when input cleared -> returns cached snapshots immediately (no skeleton flicker)
    const subResp = coordinator.handleSubscribe({
      visible: true,
      activeCardIds: ['c-cpu', 'c-mem', 'c-net']
    })
    expect(Object.keys(subResp.snapshots).sort()).toEqual(['c-cpu', 'c-mem', 'c-net'])
    expect(coordinator.getActiveTimerCount()).toBe(1)

    // Native CoreBox hides -> IMMEDIATELY 0 timers regardless of renderer state
    coordinator.setNativeVisibility(false)
    expect(coordinator.isEffectiveActive()).toBe(false)
    expect(coordinator.getActiveTimerCount()).toBe(0)

    // Toggling beta feature off while visible -> 0 timers
    coordinator.setNativeVisibility(true)
    expect(coordinator.getActiveTimerCount()).toBe(1)
    store.setEnabled(false)
    coordinator.handleSettingsChanged()
    expect(coordinator.isEffectiveActive()).toBe(false)
    expect(coordinator.getActiveTimerCount()).toBe(0)

    await coordinator.dispose()
  })

  it('isolates single-adapter throws and invalid snapshots without breaking healthy siblings', async () => {
    const brokenAdapter: LauncherWidgetAdapter = defineLauncherWidget({
      widgetType: 'cpu-usage',
      refreshIntervalMs: 5_000,
      readSnapshot() {
        throw new Error('simulated hardware read crash')
      }
    })
    const invalidAdapter: LauncherWidgetAdapter = defineLauncherWidget({
      widgetType: 'memory-usage',
      refreshIntervalMs: 5_000,
      readSnapshot(ctx) {
        return {
          cardId: ctx.cardId,
          widgetType: 'memory-usage',
          status: 'ready',
          updatedAt: Date.now(),
          // Malformed body (fails schema validation)
          body: { kind: 'sparkline', primaryValue: '', samples: [Number.NaN] }
        } as unknown as LauncherWidgetSnapshot
      }
    })
    const healthyAdapter: LauncherWidgetAdapter = defineLauncherWidget({
      widgetType: 'world-clocks',
      refreshIntervalMs: 15_000,
      readSnapshot(ctx) {
        return {
          cardId: ctx.cardId,
          widgetType: 'world-clocks',
          status: 'ready',
          updatedAt: 1_000,
          body: {
            kind: 'clocks',
            items: [
              {
                id: 'utc',
                city: 'UTC',
                timeZone: 'UTC',
                timeText: '12:00'
              }
            ]
          }
        }
      }
    })

    const store = createMemorySettingsStore({
      enabled: true,
      layout: {
        hidden: false,
        maskTitles: false,
        cards: [
          { id: 'broken', source: 'builtin', widgetType: 'cpu-usage', span: 3 },
          { id: 'invalid', source: 'builtin', widgetType: 'memory-usage', span: 3 },
          { id: 'healthy', source: 'builtin', widgetType: 'world-clocks', span: 3 },
          { id: 'unknown', source: 'builtin', widgetType: 'future-v9-widget', span: 3 }
        ]
      }
    })

    const pushedByCard = new Map<string, LauncherWidgetSnapshot>()
    const coordinator = new LauncherWidgetCoordinator({
      adapters: [brokenAdapter, invalidAdapter, healthyAdapter],
      settingsStore: store,
      pushSink: {
        pushSnapshot: (p) => pushedByCard.set(p.cardId, p.snapshot),
        pushLayoutChanged: vi.fn()
      }
    })

    coordinator.setNativeVisibility(true)
    coordinator.handleSubscribe({
      visible: true,
      activeCardIds: ['broken', 'invalid', 'healthy', 'unknown']
    })

    await vi.advanceTimersByTimeAsync(10)

    expect(pushedByCard.get('broken')?.status).toBe('degraded')
    expect(pushedByCard.get('broken')?.reasonCode).toBe('ADAPTER_READ_FAILED')
    expect(pushedByCard.get('invalid')?.status).toBe('degraded')
    expect(pushedByCard.get('invalid')?.reasonCode).toBe('ADAPTER_INVALID_SNAPSHOT')
    expect(pushedByCard.get('healthy')?.status).toBe('ready')
    expect(pushedByCard.get('unknown')?.status).toBe('unavailable')
    expect(pushedByCard.get('unknown')?.reasonCode).toBe('UNKNOWN_WIDGET_TYPE')

    for (const snap of pushedByCard.values()) {
      expect(validateLauncherWidgetSnapshot(snap).ok).toBe(true)
    }

    await coordinator.dispose()
  })

  it('drops stale in-flight snapshot reads after CoreBox hides', async () => {
    let resolveSlowRead!: (snap: LauncherWidgetSnapshot) => void
    const slowAdapter: LauncherWidgetAdapter = defineLauncherWidget({
      widgetType: 'world-clocks',
      refreshIntervalMs: 10_000,
      readSnapshot(ctx) {
        return new Promise((resolve) => {
          resolveSlowRead = () =>
            resolve({
              cardId: ctx.cardId,
              widgetType: 'world-clocks',
              status: 'ready',
              updatedAt: 2_000,
              body: {
                kind: 'clocks',
                items: [{ id: 'utc', city: 'UTC', timeZone: 'UTC', timeText: '12:00' }]
              }
            })
        })
      }
    })

    const store = createMemorySettingsStore({
      enabled: true,
      layout: {
        hidden: false,
        maskTitles: false,
        cards: [{ id: 'slow', source: 'builtin', widgetType: 'world-clocks', span: 6 }]
      }
    })
    const pushes: LauncherWidgetSnapshotPushPayload[] = []
    const coordinator = new LauncherWidgetCoordinator({
      adapters: [slowAdapter],
      settingsStore: store,
      pushSink: {
        pushSnapshot: (p) => pushes.push(p),
        pushLayoutChanged: vi.fn()
      }
    })

    coordinator.setNativeVisibility(true)
    coordinator.handleSubscribe({ visible: true, activeCardIds: ['slow'] })

    // Hide CoreBox BEFORE the slow read settles
    coordinator.setNativeVisibility(false)
    resolveSlowRead({} as LauncherWidgetSnapshot)
    await vi.advanceTimersByTimeAsync(10)

    expect(pushes).toHaveLength(0)
    expect(coordinator.getCachedSnapshot('slow')).toBeUndefined()

    await coordinator.dispose()
  })

  it('handles all updateLayout operations atomically and broadcasts layoutChanged', async () => {
    const sampler = createDeterministicSampler()
    const store = createMemorySettingsStore({ enabled: true })
    const layoutEvents: LauncherWidgetLayoutChangedPayload[] = []

    const coordinator = new LauncherWidgetCoordinator({
      adapters: createBuiltinLauncherWidgetAdapters({
        sampler,
        navigator: createFakeNavigator(),
        writeClipboardText: vi.fn()
      }),
      settingsStore: store,
      metricsSampler: sampler,
      platform: 'darwin',
      pushSink: {
        pushSnapshot: vi.fn(),
        pushLayoutChanged: (p) => layoutEvents.push(p)
      }
    })

    const add1 = coordinator.handleUpdateLayout({
      op: 'add',
      id: 'w1',
      widgetType: 'world-clocks'
    })
    expect(add1.ok).toBe(true)
    expect(add1.layout.cards).toHaveLength(1)

    const add2 = coordinator.handleUpdateLayout({
      op: 'add',
      id: 'w2',
      widgetType: 'cpu-usage'
    })
    expect(add2.ok).toBe(true)
    expect(add2.layout.cards.map((c) => c.span)).toEqual([6, 6])

    const add3 = coordinator.handleUpdateLayout({
      op: 'add',
      id: 'w3',
      widgetType: 'floating-notes'
    })
    expect(add3.ok).toBe(true)
    expect(add3.layout.cards.reduce((s, c) => s + c.span, 0)).toBe(12)

    const resized = coordinator.handleUpdateLayout({
      op: 'resize',
      cardId: 'w1',
      delta: 'widen'
    })
    expect(resized.ok).toBe(true)
    expect(resized.layout.cards.find((c) => c.id === 'w1')?.span).toBe(6)

    const reordered = coordinator.handleUpdateLayout({
      op: 'reorder',
      cardId: 'w3',
      toIndex: 0
    })
    expect(reordered.ok).toBe(true)
    expect(reordered.layout.cards[0]?.id).toBe('w3')

    const updatedSettings = coordinator.handleUpdateLayout({
      op: 'update-card-settings',
      cardId: 'w1',
      settings: {
        cities: [{ id: 'Asia/Tokyo', city: 'Tokyo', timeZone: 'Asia/Tokyo' }]
      }
    })
    expect(updatedSettings.ok).toBe(true)
    expect(updatedSettings.layout.cards.find((c) => c.id === 'w1')?.settings).toEqual({
      cities: [{ id: 'Asia/Tokyo', city: 'Tokyo', timeZone: 'Asia/Tokyo' }]
    })

    const masked = coordinator.handleUpdateLayout({
      op: 'set-mask-titles',
      maskTitles: true
    })
    expect(masked.ok).toBe(true)
    expect(masked.layout.maskTitles).toBe(true)

    const hidden = coordinator.handleUpdateLayout({
      op: 'set-hidden',
      hidden: true
    })
    expect(hidden.ok).toBe(true)
    expect(hidden.layout.hidden).toBe(true)
    expect(hidden.layout.cards).toHaveLength(3)

    const replaced = coordinator.handleUpdateLayout({
      op: 'replace',
      targetCardId: 'w2',
      id: 'w2-mem',
      widgetType: 'memory-usage'
    })
    expect(replaced.ok).toBe(true)
    expect(replaced.layout.cards.some((c) => c.id === 'w2-mem')).toBe(true)

    const removed = coordinator.handleUpdateLayout({
      op: 'remove',
      cardId: 'w2-mem'
    })
    expect(removed.ok).toBe(true)
    expect(removed.layout.cards).toHaveLength(2)

    expect(layoutEvents).toHaveLength(10)
    expect(layoutEvents[9]?.revision).toBe(10)

    await coordinator.dispose()
  })

  it('clears stale per-card timer on in-place replace reusing targetCardId (both different interval and hardware widget)', async () => {
    const store = createMemorySettingsStore({
      enabled: true,
      layout: {
        hidden: false,
        maskTitles: false,
        cards: [{ id: 'slot-1', source: 'builtin', widgetType: 'quick-ops-sessions', span: 4 }]
      }
    })
    const sampler = createDeterministicSampler()
    let quickOpsReads = 0
    let worldClocksReads = 0
    let cpuReads = 0

    const quickOpsAdapter = defineLauncherWidget({
      widgetType: 'quick-ops-sessions',
      refreshIntervalMs: 1_000,
      readSnapshot(ctx) {
        quickOpsReads += 1
        return {
          cardId: ctx.cardId,
          widgetType: 'quick-ops-sessions',
          status: 'ready',
          updatedAt: Date.now(),
          body: { kind: 'metric', value: `qo-${quickOpsReads}` },
          actions: []
        }
      }
    })

    const worldClocksAdapter = defineLauncherWidget({
      widgetType: 'world-clocks',
      refreshIntervalMs: 15_000,
      readSnapshot(ctx) {
        worldClocksReads += 1
        return {
          cardId: ctx.cardId,
          widgetType: 'world-clocks',
          status: 'ready',
          updatedAt: Date.now(),
          body: { kind: 'metric', value: `wc-${worldClocksReads}` },
          actions: []
        }
      }
    })

    const cpuAdapter = defineLauncherWidget({
      widgetType: 'cpu-usage',
      refreshIntervalMs: 1_000,
      readSnapshot(ctx) {
        cpuReads += 1
        return {
          cardId: ctx.cardId,
          widgetType: 'cpu-usage',
          status: 'ready',
          updatedAt: Date.now(),
          body: { kind: 'metric', value: `cpu-${cpuReads}` },
          actions: []
        }
      }
    })

    const coordinator = new LauncherWidgetCoordinator({
      settingsStore: store,
      adapters: [quickOpsAdapter, worldClocksAdapter, cpuAdapter],
      metricsSampler: sampler,
      platform: 'darwin',
      getLocale: () => 'en-US'
    })

    // Activate slot-1 as 1s quick-ops-sessions
    coordinator.setNativeVisibility(true)
    coordinator.handleSubscribe({ visible: true, activeCardIds: ['slot-1'] })
    await Promise.resolve()
    expect(coordinator.getActiveTimerCount()).toBe(1)
    expect(sampler.getActiveTimerCount()).toBe(0)
    expect(quickOpsReads).toBe(1)

    // Replace slot-1 IN PLACE with the SAME id='slot-1' -> 15s world-clocks
    const replace1 = coordinator.handleUpdateLayout({
      op: 'replace',
      targetCardId: 'slot-1',
      id: 'slot-1',
      widgetType: 'world-clocks'
    })
    expect(replace1.ok).toBe(true)
    await Promise.resolve()
    expect(coordinator.getActiveTimerCount()).toBe(1)
    expect(sampler.getActiveTimerCount()).toBe(0)
    expect(worldClocksReads).toBe(1)

    // Advance 5 seconds: old 1s timer must NOT fire!
    await vi.advanceTimersByTimeAsync(5_000)
    expect(quickOpsReads).toBe(1)
    expect(worldClocksReads).toBe(1)

    // Advance remaining 10 seconds: new 15s timer fires once
    await vi.advanceTimersByTimeAsync(10_000)
    expect(worldClocksReads).toBe(2)

    // Replace slot-1 IN PLACE with the SAME id='slot-1' -> hardware cpu-usage
    const replace2 = coordinator.handleUpdateLayout({
      op: 'replace',
      targetCardId: 'slot-1',
      id: 'slot-1',
      widgetType: 'cpu-usage'
    })
    expect(replace2.ok).toBe(true)
    await Promise.resolve()
    // Only the 1 shared hardware sampler timer is active (0 leaked per-card timers)
    expect(sampler.getActiveTimerCount()).toBe(1)
    expect(coordinator.getActiveTimerCount()).toBe(1)
    expect(cpuReads).toBe(1)

    // Advance 15 seconds: world-clocks per-card timer must NOT leak or fire
    await vi.advanceTimersByTimeAsync(15_000)
    expect(worldClocksReads).toBe(2)
    expect(coordinator.getActiveTimerCount()).toBe(1)

    await coordinator.dispose()
    expect(coordinator.getActiveTimerCount()).toBe(0)
  })

  it('wires getLocalConfig, setLocalConfig (invalidating weather/flight caches & refreshing active cards), and searchWeatherCities', async () => {
    let rawLocalConfig: unknown = {}
    const localConfigStore = new LocalWidgetConfigStore({
      isReady: () => true,
      readRaw: () => rawLocalConfig,
      writeDurable: async (next) => {
        rawLocalConfig = next
        return true
      }
    })

    const networkRequest = vi.fn(async (opts: { url: string }) => {
      if (opts.url === OPEN_METEO_GEOCODING_URL) {
        return {
          status: 200,
          statusText: 'OK',
          headers: {} as Record<string, string>,
          url: opts.url,
          ok: true,
          data: {
            results: [
              {
                id: 1,
                name: 'Tokyo',
                country: 'Japan',
                admin1: 'Tokyo',
                latitude: 35.6762,
                longitude: 139.6503,
                timezone: 'Asia/Tokyo'
              }
            ]
          } as unknown
        }
      }
      return {
        status: 200,
        statusText: 'OK',
        headers: {} as Record<string, string>,
        url: OPEN_METEO_FORECAST_URL,
        ok: true,
        data: {
          timezone: 'Asia/Tokyo',
          current: {
            time: '2026-12-19T12:00',
            temperature_2m: 16,
            apparent_temperature: 15,
            weather_code: 0,
            is_day: 1
          },
          daily: { temperature_2m_max: [19], temperature_2m_min: [10] },
          hourly: {
            time: ['2026-12-19T12:00', '2026-12-19T13:00'],
            temperature_2m: [16, 17],
            weather_code: [0, 1],
            is_day: [1, 1]
          }
        } as unknown
      }
    })

    const weatherService = new WeatherService({ networkClient: { request: networkRequest } })
    const flightService = new FlightService({
      networkClient: { request: networkRequest },
      getEnvFeedUrl: () => undefined
    })
    const invalidateWeatherSpy = vi.spyOn(weatherService, 'invalidateCache')
    const invalidateFlightSpy = vi.spyOn(flightService, 'invalidateCache')

    const store = createMemorySettingsStore({
      enabled: true,
      layout: {
        hidden: false,
        maskTitles: false,
        cards: [
          { id: 'c-weather', source: 'builtin', widgetType: 'weather', span: 6 },
          { id: 'c-flight', source: 'builtin', widgetType: 'flight-tracker', span: 6 }
        ]
      }
    })

    const pushedByCard = new Map<string, LauncherWidgetSnapshot>()
    const coordinator = new LauncherWidgetCoordinator({
      adapters: createBuiltinLauncherWidgetAdapters({
        sampler: createDeterministicSampler(),
        navigator: createFakeNavigator(),
        localConfigStore,
        weatherService,
        flightService,
        writeClipboardText: vi.fn(),
        openExternal: vi.fn(async () => undefined)
      }),
      settingsStore: store,
      localConfigStore,
      weatherService,
      flightService,
      platform: 'darwin',
      pushSink: {
        pushSnapshot: (p) => pushedByCard.set(p.cardId, p.snapshot),
        pushLayoutChanged: vi.fn()
      }
    })

    expect(coordinator.handleGetLocalConfig()).toEqual({ weather: null, flight: null })

    const searchRes = await coordinator.handleSearchWeatherCities({ query: 'Tokyo', limit: 3 })
    expect(searchRes.ok).toBe(true)
    expect(searchRes.items).toHaveLength(1)
    expect(searchRes.items[0]?.city).toBe('Tokyo')

    // Activate cards before setting local config -> both start empty with 0 forecast/flight calls
    coordinator.setNativeVisibility(true)
    coordinator.handleSubscribe({ visible: true, activeCardIds: ['c-weather', 'c-flight'] })
    await vi.advanceTimersByTimeAsync(10)
    expect(pushedByCard.get('c-weather')?.status).toBe('empty')
    expect(pushedByCard.get('c-flight')?.status).toBe('empty')

    // Save weather city -> invalidates weather cache & refreshes c-weather immediately to ready
    const saveWeather = await coordinator.handleSetLocalConfig({
      weather: {
        city: 'Tokyo',
        country: 'Japan',
        latitude: 35.6762,
        longitude: 139.6503,
        timeZone: 'Asia/Tokyo'
      }
    })
    expect(saveWeather.ok).toBe(true)
    expect(invalidateWeatherSpy).toHaveBeenCalledTimes(1)
    expect(invalidateFlightSpy).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10)
    expect(pushedByCard.get('c-weather')?.status).toBe('ready')

    // Save flight number -> invalidates flight cache & refreshes c-flight to honest unavailable
    const saveFlight = await coordinator.handleSetLocalConfig({
      flight: { flightNumber: 'ba 282' }
    })
    expect(saveFlight.ok).toBe(true)
    expect(saveFlight.config.flight?.flightNumber).toBe('BA282')
    expect(invalidateFlightSpy).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10)
    expect(pushedByCard.get('c-flight')?.status).toBe('unavailable')
    expect(pushedByCard.get('c-flight')?.reasonCode).toBe('FLIGHT_FEED_UNCONFIGURED')

    await coordinator.dispose()
  })

  it('invokes now-playing adapter dispose() on coordinator teardown and lists all 12 real built-in widgets', async () => {
    const disposeMedia = vi.fn()
    const sampler = createDeterministicSampler()
    const coordinator = new LauncherWidgetCoordinator({
      adapters: createBuiltinLauncherWidgetAdapters({
        sampler,
        navigator: createFakeNavigator(),
        writeClipboardText: vi.fn(),
        openExternal: vi.fn(async () => undefined),
        nowPlaying: {
          service: {
            probe: vi.fn(async () => ({
              status: 'empty' as const,
              track: null,
              updatedAt: 1_000
            })),
            executeCommand: vi.fn(async () => ({ ok: true })),
            openPrivacySettings: vi.fn(async () => ({ ok: true })),
            dispose: disposeMedia
          }
        }
      }),
      settingsStore: createMemorySettingsStore({ enabled: true }),
      metricsSampler: sampler,
      platform: 'darwin'
    })

    const catalog = coordinator.listCatalog()
    expect(catalog).toHaveLength(12)
    expect(catalog.find((item) => item.widgetType === 'now-playing')?.availability).toBe(
      'available'
    )
    expect(catalog.find((item) => item.widgetType === 'weather')?.availability).toBe('available')
    expect(catalog.find((item) => item.widgetType === 'flight-tracker')?.availability).toBe(
      'available'
    )

    await coordinator.dispose()
    expect(disposeMedia).toHaveBeenCalledTimes(1)
    expect(coordinator.getActiveTimerCount()).toBe(0)
  })

  it('keeps layout, timers, snapshots, and revision intact when writeLayout fails or throws in handleUpdateLayout and moveCard', async () => {
    const store = createMemorySettingsStore({
      enabled: true,
      layout: {
        hidden: false,
        maskTitles: false,
        cards: [
          { id: 'c1', source: 'builtin', widgetType: 'world-clocks', span: 6 },
          { id: 'c2', source: 'builtin', widgetType: 'floating-notes', span: 6 }
        ]
      }
    })
    const layoutEvents: LauncherWidgetLayoutChangedPayload[] = []
    const clocksAdapter: LauncherWidgetAdapter = defineLauncherWidget({
      widgetType: 'world-clocks',
      refreshIntervalMs: 10_000,
      readSnapshot(ctx) {
        return {
          cardId: ctx.cardId,
          widgetType: 'world-clocks',
          status: 'ready',
          updatedAt: 1_000,
          body: {
            kind: 'clocks',
            items: [{ id: 'utc', city: 'UTC', timeZone: 'UTC', timeText: '12:00' }]
          }
        }
      }
    })
    const notesAdapter: LauncherWidgetAdapter = defineLauncherWidget({
      widgetType: 'floating-notes',
      refreshIntervalMs: 10_000,
      readSnapshot(ctx) {
        return {
          cardId: ctx.cardId,
          widgetType: 'floating-notes',
          status: 'ready',
          updatedAt: 1_000,
          body: {
            kind: 'list',
            items: [{ id: 'n1', title: 'Draft Note' }]
          }
        }
      }
    })

    const coordinator = new LauncherWidgetCoordinator({
      adapters: [clocksAdapter, notesAdapter],
      settingsStore: store,
      pushSink: {
        pushSnapshot: vi.fn(),
        pushLayoutChanged: (p) => layoutEvents.push(p)
      }
    })

    coordinator.setNativeVisibility(true)
    coordinator.handleSubscribe({
      visible: true,
      activeCardIds: ['c1', 'c2'],
      pageIndices: { c1: 1 }
    })
    await vi.advanceTimersByTimeAsync(10)

    expect(coordinator.getActiveTimerCount()).toBe(2)
    expect(coordinator.getCachedSnapshot('c1')).toBeDefined()
    expect(coordinator.getCachedSnapshot('c2')).toBeDefined()

    // 1. Storage write returns false -> remove, replace, set-hidden, and moveCard MUST fail cleanly without mutating state
    store.setFailWrite(true)

    const removeFail = coordinator.handleUpdateLayout({ op: 'remove', cardId: 'c1' })
    expect(removeFail).toEqual({
      ok: false,
      layout: store.getState(),
      reasonCode: 'STORAGE_WRITE_FAILED',
      messageKey: 'corebox.widgets.feedback.actionFailed'
    })
    expect(coordinator.getActiveTimerCount()).toBe(2)
    expect(coordinator.getCachedSnapshot('c1')).toBeDefined()

    const replaceFail = coordinator.handleUpdateLayout({
      op: 'replace',
      targetCardId: 'c1',
      id: 'c1-new',
      widgetType: 'floating-notes'
    })
    expect(replaceFail.ok).toBe(false)
    expect(replaceFail.reasonCode).toBe('STORAGE_WRITE_FAILED')
    expect(coordinator.getActiveTimerCount()).toBe(2)
    expect(coordinator.getCachedSnapshot('c1')).toBeDefined()

    const hideFail = coordinator.handleUpdateLayout({ op: 'set-hidden', hidden: true })
    expect(hideFail.ok).toBe(false)
    expect(hideFail.reasonCode).toBe('STORAGE_WRITE_FAILED')
    expect(coordinator.getActiveTimerCount()).toBe(2)

    const moveFail = coordinator.moveCard('c1', 'right')
    expect(moveFail.ok).toBe(false)
    expect(moveFail.reasonCode).toBe('STORAGE_WRITE_FAILED')
    expect(moveFail.layout.cards.map((c) => c.id)).toEqual(['c1', 'c2'])

    // 2. Storage write throws -> also caught cleanly and returns STORAGE_WRITE_FAILED
    store.setFailWrite('throw')
    const throwFail = coordinator.moveCard('c1', 'right')
    expect(throwFail.ok).toBe(false)
    expect(throwFail.reasonCode).toBe('STORAGE_WRITE_FAILED')
    expect(layoutEvents).toHaveLength(0)

    await coordinator.dispose()
  })
})
