import type { LauncherWidgetDeclarativeBody } from '../../core-box/launcher-widgets'
import type { CoreBoxLayoutUpdateRequest } from '../../transport/events/types/core-box'
import type { ITuffTransport } from '../../transport/types'
import { describe, expect, it, vi } from 'vitest'
import {
  appSettingOriginData,
  normalizeCoreBoxWidgetsSetting,
} from '../../common/storage/entity/app-settings'
import {
  createStatusWidgetSnapshot,
  defineLauncherWidget,
  LAUNCHER_WIDGET_BODY_KINDS,
  LAUNCHER_WIDGET_MIN_PLUGIN_REFRESH_MS,
  normalizeFlightFeedUrl,
  normalizeFlightNumber,
  normalizeLauncherWidgetLocalConfig,
  normalizeWeatherLocation,
  validateLauncherWidgetBody,
  validateLauncherWidgetSnapshot,
  validateStructuredCloneSafe,
} from '../../core-box/launcher-widgets'
import { createPluginLauncherWidgetsSdk } from '../../plugin/sdk/launcher-widgets'
import {
  createLauncherWidgetsSdk,
  LauncherWidgetEvents,
  PluginLauncherWidgetEvents,
} from '../../transport/sdk/domains/launcher-widgets'
import { isPluginFacingEvent } from '../../transport/security/plugin-facing-events'

describe('core-box launcher widgets unified SDK & contracts', () => {
  describe('declarative card body validation & structured-clone safety', () => {
    const validBodies: LauncherWidgetDeclarativeBody[] = [
      {
        kind: 'clocks',
        items: [
          {
            id: 'Asia/Shanghai',
            city: 'Shanghai',
            timeZone: 'Asia/Shanghai',
            timeText: '17:30',
            offsetText: '+8h',
            dayRelationKey: 'today',
          },
        ],
      },
      {
        kind: 'sparkline',
        primaryValue: '32%',
        secondaryText: '10 cores',
        samples: [10, 20, 32],
        min: 0,
        max: 100,
        tone: 'primary',
      },
      {
        kind: 'dual-sparkline',
        primary: { labelKey: 'corebox.widgets.body.download', valueText: '12 MB/s', samples: [1, 5, 12], tone: 'success' },
        secondary: { labelKey: 'corebox.widgets.body.upload', valueText: '2 MB/s', samples: [1, 2, 2], tone: 'primary' },
        interfaceSummary: 'en0 · Wi-Fi',
      },
      {
        kind: 'session',
        sessionId: 'pom-1',
        sessionKind: 'pomodoro',
        state: 'running',
        timeText: '21:10',
        phaseLabelKey: 'corebox.widgets.labels.focusPhase',
        progress: 0.35,
        activeCount: 1,
        toggleActionId: 'toggle',
      },
      {
        kind: 'list',
        items: [
          { id: 'n1', title: 'Sprint plan', metaText: '3m', badgeTone: 'info' },
        ],
        headerBadgeCount: 2,
      },
      {
        kind: 'gauge',
        percent: null,
        valueText: '45K tok',
        periodLabelKey: 'corebox.widgets.labels.today',
        detailText: '$0.12',
      },
      {
        kind: 'agenda',
        items: [
          {
            id: 'evt-1',
            title: 'Weekly Sync',
            timeText: '15:00',
            countdownText: '15m',
            meetingProvider: 'meet',
            hasMeetingLink: true,
          },
        ],
      },
      {
        kind: 'media',
        playing: true,
        title: 'Clair de Lune',
        artist: 'Debussy',
        artworkUrl: 'data:image/png;base64,iVBORw0KGgo=',
        progress: 0.5,
      },
      {
        kind: 'weather',
        city: 'Tokyo',
        tempText: '19°',
        conditionIcon: 'i-ri-sun-line',
        unit: 'C',
        hourly: [{ timeText: '18:00', tempText: '18°', conditionIcon: 'i-ri-moon-line' }],
      },
      {
        kind: 'flight',
        flightNumber: 'NH 8',
        originCode: 'NRT',
        destinationCode: 'SFO',
        gate: '52',
        progress: 0.4,
      },
      {
        kind: 'metric',
        value: '99.9%',
        label: 'Uptime',
        trend: 'up',
        tone: 'success',
      },
      {
        kind: 'status',
        state: 'unavailable',
        messageKey: 'corebox.widgets.status.unavailable',
        icon: 'i-ri-information-line',
      },
    ]

    it('accepts all 12 canonical declarative body kinds', () => {
      expect(validBodies.map(b => b.kind)).toEqual([...LAUNCHER_WIDGET_BODY_KINDS])
      for (const body of validBodies) {
        const result = validateLauncherWidgetBody(body)
        expect(result.ok).toBe(true)
      }
    })

    it('fails closed on functions, reactive proxies, circular refs, unsafe URIs, prototype keys, and oversized payloads', () => {
      expect(validateStructuredCloneSafe({ fn: () => {} }).ok).toBe(false)
      expect(validateStructuredCloneSafe({ sym: Symbol('x') }).ok).toBe(false)
      expect(validateStructuredCloneSafe({ __v_isReactive: true, value: '1' }).ok).toBe(false)
      expect(validateStructuredCloneSafe(JSON.parse('{"__proto__":{"polluted":true}}')).ok).toBe(false)

      const circular: Record<string, unknown> = {}
      circular.self = circular
      expect(validateStructuredCloneSafe(circular).ok).toBe(false)

      // Oversized payload
      expect(
        validateStructuredCloneSafe({ text: 'a'.repeat(40_000) }, { maxBytes: 1024 }).ok,
      ).toBe(false)

      // Unsafe media artwork URL
      expect(
        validateLauncherWidgetBody({
          kind: 'media',
          playing: true,
          title: 'Track',
          artworkUrl: 'javascript:alert(1)',
        }).ok,
      ).toBe(false)

      expect(
        validateLauncherWidgetBody({
          kind: 'media',
          playing: true,
          title: 'Track',
          artworkUrl: 'https://evil.example/img.png',
        }).ok,
      ).toBe(false)

      // Overlong sparkline sample buffer (> 61 samples)
      expect(
        validateLauncherWidgetBody({
          kind: 'sparkline',
          primaryValue: '50%',
          samples: Array.from({ length: 62 }, () => 10),
        }).ok,
      ).toBe(false)

      // Non-finite numbers rejected
      expect(
        validateLauncherWidgetBody({
          kind: 'sparkline',
          primaryValue: 'NaN',
          samples: [Number.NaN],
        }).ok,
      ).toBe(false)
    })

    it('validates complete snapshots cleanly', () => {
      const snap = createStatusWidgetSnapshot({
        cardId: 'card-1',
        widgetType: 'agenda',
        status: 'unavailable',
        reasonCode: 'PLATFORM_UNSUPPORTED',
        reasonMessageKey: 'corebox.widgets.unavailable.agendaUnsupportedPlatform',
        updatedAt: 1700000000000,
      })
      const checked = validateLauncherWidgetSnapshot(snap)
      expect(checked.ok).toBe(true)
      if (checked.ok) {
        expect(checked.snapshot.body.kind).toBe('status')
        expect(checked.snapshot.status).toBe('unavailable')
      }
    })
  })

  describe('defineLauncherWidget adapter SDK', () => {
    it('inherits built-in metadata, enforces platform availability, privacy mask, action fallback, and idempotent dispose', async () => {
      const onDispose = vi.fn()
      const agendaAdapter = defineLauncherWidget({
        widgetType: 'agenda',
        readSnapshot: ctx => ({
          cardId: ctx.cardId,
          widgetType: ctx.widgetType,
          status: 'ready',
          updatedAt: 1700000000000,
          body: {
            kind: 'agenda',
            items: [
              {
                id: 'e1',
                title: ctx.maskTitles ? 'Masked' : '1:1 Review',
                timeText: '16:00',
              },
            ],
          },
        }),
        dispose: onDispose,
      })

      expect(agendaAdapter.minSpan).toBe(3)
      expect(agendaAdapter.defaultSpan).toBe(4)
      expect(agendaAdapter.maxSpan).toBe(6)
      expect(agendaAdapter.supportsPrivacyMask).toBe(true)
      expect(agendaAdapter.getCatalogItem('darwin').availability).toBe('available')
      expect(agendaAdapter.getCatalogItem('win32').availability).toBe('unsupported')
      expect(agendaAdapter.getCatalogItem('linux').availability).toBe('unsupported')

      const maskedSnapshot = await agendaAdapter.readSnapshot({
        cardId: 'ag-1',
        widgetType: 'agenda',
        span: 4,
        density: 'medium',
        pageIndex: 0,
        maskTitles: true,
        settings: {},
        platform: 'darwin',
        locale: 'en-US',
      })
      expect(maskedSnapshot.masked).toBe(true)
      expect(maskedSnapshot.body.kind).toBe('agenda')
      if (maskedSnapshot.body.kind === 'agenda') {
        expect(maskedSnapshot.body.items[0]?.title).toBe('Masked')
      }

      const actionRes = await agendaAdapter.invokeAction(
        {
          cardId: 'ag-1',
          widgetType: 'agenda',
          span: 4,
          density: 'medium',
          pageIndex: 0,
          maskTitles: false,
          settings: {},
          platform: 'darwin',
          locale: 'en-US',
        },
        'missing-action',
      )
      expect(actionRes.ok).toBe(false)
      expect(actionRes.code).toBe('ACTION_UNAVAILABLE')

      await agendaAdapter.dispose()
      await agendaAdapter.dispose()
      expect(onDispose).toHaveBeenCalledTimes(1)
    })

    it('clamps plugin adapter refreshIntervalMs to minimum plugin floor', () => {
      const pluginAdapter = defineLauncherWidget({
        widgetType: 'my-plugin:build-status',
        source: 'plugin',
        category: 'plugin',
        titleKey: 'corebox.widgets.unknownWidget',
        descriptionKey: 'corebox.widgets.unknownWidget',
        icon: 'i-ri-hammer-line',
        refreshIntervalMs: 500,
        readSnapshot: ctx => ({
          cardId: ctx.cardId,
          widgetType: ctx.widgetType,
          status: 'ready',
          updatedAt: Date.now(),
          body: { kind: 'metric', value: 'PASS' },
        }),
      })
      expect(pluginAdapter.refreshIntervalMs).toBe(LAUNCHER_WIDGET_MIN_PLUGIN_REFRESH_MS)
    })
  })

  describe('appSetting defaults & strict normalizeCoreBoxWidgetsSetting', () => {
    it('defaults betaFeatures.coreBoxWidgets to false and coreBox.widgets to empty visible config', () => {
      expect(appSettingOriginData.betaFeatures.coreBoxWidgets).toBe(false)
      expect(appSettingOriginData.coreBox.widgets).toEqual({
        hidden: false,
        maskTitles: false,
        cards: [],
      })
    })

    it('normalizes malformed configs, deduplicates IDs, caps at 4 cards, and preserves unknown widgetTypes', () => {
      expect(normalizeCoreBoxWidgetsSetting(undefined)).toEqual({
        hidden: false,
        maskTitles: false,
        cards: [],
      })

      const normalized = normalizeCoreBoxWidgetsSetting({
        hidden: 'yes',
        maskTitles: true,
        cards: [
          null,
          { id: '', widgetType: 'cpu-usage', span: 4 },
          { id: 'c1', widgetType: 'world-clocks', span: 99, settings: { cities: ['UTC'], badFn: () => {} } },
          { id: 'c1', widgetType: 'cpu-usage', span: 4 }, // duplicate id dropped
          { id: 'c2', widgetType: 'future-plugin:v9', source: 'plugin', span: 4 },
          { id: 'c3', widgetType: 'memory-usage', span: 4 },
          { id: 'c4', widgetType: 'network-speed', span: 4 },
          { id: 'c5', widgetType: 'floating-notes', span: 4 }, // 5th card dropped
        ],
      })

      expect(normalized.hidden).toBe(false)
      expect(normalized.maskTitles).toBe(true)
      expect(normalized.cards).toHaveLength(4)
      expect(normalized.cards.map(c => c.id)).toEqual(['c1', 'c2', 'c3', 'c4'])
      expect(normalized.cards[1]?.widgetType).toBe('future-plugin:v9')
      expect(normalized.cards[1]?.source).toBe('plugin')
      // Non-cloneable settings object fails closed to undefined instead of crashing
      expect(normalized.cards[0]?.settings).toBeUndefined()
      expect(normalized.cards.reduce((acc, c) => acc + c.span, 0)).toBe(12)
    })
  })

  describe('typed transport domain SDK & CoreBox layout extension', () => {
    it('uses typed builder event names and wires all RPC + push methods cleanly', async () => {
      expect(LauncherWidgetEvents.listCatalog.toEventName()).toBe('corebox:widgets:list-catalog')
      expect(LauncherWidgetEvents.subscribe.toEventName()).toBe('corebox:widgets:subscribe')
      expect(LauncherWidgetEvents.snapshotPush.toEventName()).toBe('corebox:widgets:snapshot-push')
      expect(LauncherWidgetEvents.layoutChanged.toEventName()).toBe('corebox:widgets:layout-changed')
      expect(LauncherWidgetEvents.invokeAction.toEventName()).toBe('corebox:widgets:invoke-action')
      expect(LauncherWidgetEvents.updateLayout.toEventName()).toBe('corebox:widgets:update-layout')
      expect(LauncherWidgetEvents.getLocalConfig.toEventName()).toBe('corebox:widgets:get-local-config')
      expect(LauncherWidgetEvents.setLocalConfig.toEventName()).toBe('corebox:widgets:set-local-config')
      expect(LauncherWidgetEvents.searchWeatherCities.toEventName()).toBe('corebox:widgets:search-weather-cities')

      expect(PluginLauncherWidgetEvents.register.toEventName()).toBe('plugin:launcher-widgets:register')
      expect(PluginLauncherWidgetEvents.unregister.toEventName()).toBe('plugin:launcher-widgets:unregister')
      expect(PluginLauncherWidgetEvents.pushSnapshot.toEventName()).toBe('plugin:launcher-widgets:push-snapshot')
      expect(PluginLauncherWidgetEvents.actionRequested.toEventName()).toBe('plugin:launcher-widgets:action-requested')
      expect(PluginLauncherWidgetEvents.visibilityChanged.toEventName()).toBe('plugin:launcher-widgets:visibility-changed')

      // Security boundary: PluginLauncherWidgetEvents are plugin-facing, host LauncherWidgetEvents are strictly host-only
      for (const event of Object.values(PluginLauncherWidgetEvents)) {
        expect(isPluginFacingEvent(event.toEventName())).toBe(true)
      }
      for (const event of Object.values(LauncherWidgetEvents)) {
        expect(isPluginFacingEvent(event.toEventName())).toBe(false)
      }

      const send = vi.fn(async () => ({}))
      const on = vi.fn(() => vi.fn())
      const transport: Pick<ITuffTransport, 'send' | 'on'> = {
        send: send as unknown as ITuffTransport['send'],
        on: on as unknown as ITuffTransport['on'],
      }

      const sdk = createLauncherWidgetsSdk(transport)
      await sdk.listCatalog()
      expect(send).toHaveBeenLastCalledWith(LauncherWidgetEvents.listCatalog)

      await sdk.subscribe({ visible: true, activeCardIds: ['c1'] })
      expect(send).toHaveBeenLastCalledWith(LauncherWidgetEvents.subscribe, {
        visible: true,
        activeCardIds: ['c1'],
      })

      await sdk.invokeAction({ cardId: 'c1', actionId: 'refresh' })
      expect(send).toHaveBeenLastCalledWith(LauncherWidgetEvents.invokeAction, {
        cardId: 'c1',
        actionId: 'refresh',
      })

      await sdk.updateLayout({ op: 'resize', cardId: 'c1', delta: 'widen' })
      expect(send).toHaveBeenLastCalledWith(LauncherWidgetEvents.updateLayout, {
        op: 'resize',
        cardId: 'c1',
        delta: 'widen',
      })

      await sdk.getLocalConfig()
      expect(send).toHaveBeenLastCalledWith(LauncherWidgetEvents.getLocalConfig)

      await sdk.setLocalConfig({
        weather: { city: 'Tokyo', country: 'Japan', latitude: 35.6762, longitude: 139.6503, timeZone: 'Asia/Tokyo' },
      })
      expect(send).toHaveBeenLastCalledWith(LauncherWidgetEvents.setLocalConfig, {
        weather: { city: 'Tokyo', country: 'Japan', latitude: 35.6762, longitude: 139.6503, timeZone: 'Asia/Tokyo' },
      })

      await sdk.searchWeatherCities({ query: 'Tokyo', limit: 5, locale: 'en-US' })
      expect(send).toHaveBeenLastCalledWith(LauncherWidgetEvents.searchWeatherCities, {
        query: 'Tokyo',
        limit: 5,
        locale: 'en-US',
      })

      const noop = () => {}
      sdk.onSnapshotPush(noop)
      expect(on).toHaveBeenLastCalledWith(LauncherWidgetEvents.snapshotPush, noop)
      sdk.onLayoutChanged(noop)
      expect(on).toHaveBeenLastCalledWith(LauncherWidgetEvents.layoutChanged, noop)

      // Type & shape verification for CoreBoxLayoutUpdateRequest.widgetRowHeight
      const layoutReq: CoreBoxLayoutUpdateRequest = {
        height: 180,
        resultCount: 0,
        loading: false,
        recommendationPending: false,
        activationCount: 0,
        widgetRowHeight: 92,
      }
      expect(layoutReq.widgetRowHeight).toBe(92)
    })
  })

  describe('device-local config validators (weather & flight)', () => {
    it('normalizes valid IATA/ICAO flight numbers and fails closed on malformed values', () => {
      expect(normalizeFlightNumber('ba 282')).toBe('BA282')
      expect(normalizeFlightNumber('UA-934')).toBe('UA934')
      expect(normalizeFlightNumber('NH 8')).toBe('NH8')
      expect(normalizeFlightNumber('9c8888')).toBe('9C8888')
      expect(normalizeFlightNumber('U2841')).toBe('U2841')
      expect(normalizeFlightNumber('SWA1234')).toBe('SWA1234')
      expect(normalizeFlightNumber('CX880A')).toBe('CX880A')

      expect(normalizeFlightNumber('')).toBeNull()
      expect(normalizeFlightNumber('   ')).toBeNull()
      expect(normalizeFlightNumber('BA000')).toBeNull()
      expect(normalizeFlightNumber('12345')).toBeNull()
      expect(normalizeFlightNumber('BA282\n')).toBeNull()
      expect(normalizeFlightNumber('BA282/../../etc')).toBeNull()
      expect(normalizeFlightNumber('A'.repeat(20))).toBeNull()
      expect(normalizeFlightNumber(12345)).toBeNull()
    })

    it('validates HTTPS flight feed URLs fail-closed', () => {
      expect(normalizeFlightFeedUrl(undefined)).toBeUndefined()
      expect(normalizeFlightFeedUrl('')).toBeUndefined()
      expect(normalizeFlightFeedUrl('https://flights.example.com/api/status')).toBe(
        'https://flights.example.com/api/status',
      )

      expect(normalizeFlightFeedUrl('http://flights.example.com/api')).toBeNull()
      expect(normalizeFlightFeedUrl('javascript:alert(1)')).toBeNull()
      expect(normalizeFlightFeedUrl('file:///etc/passwd')).toBeNull()
      expect(normalizeFlightFeedUrl('https://user:pass@flights.example.com/api')).toBeNull()
      expect(normalizeFlightFeedUrl('https://flights.example.com/\nfoo')).toBeNull()
      expect(normalizeFlightFeedUrl(123)).toBeNull()
    })

    it('validates weather locations and normalizes combined local config documents', () => {
      expect(
        normalizeWeatherLocation({
          city: '  San Francisco ',
          country: ' United States ',
          latitude: 37.774929,
          longitude: -122.419416,
          timeZone: 'America/Los_Angeles',
        }),
      ).toEqual({
        city: 'San Francisco',
        country: 'United States',
        latitude: 37.7749,
        longitude: -122.4194,
        timeZone: 'America/Los_Angeles',
      })

      expect(normalizeWeatherLocation({ city: '', latitude: 0, longitude: 0 })).toBeNull()
      expect(normalizeWeatherLocation({ city: 'Nowhere', latitude: 91, longitude: 0 })).toBeNull()
      expect(normalizeWeatherLocation({ city: 'Nowhere', latitude: 0, longitude: -181 })).toBeNull()
      expect(normalizeWeatherLocation({ city: 'Bad\nCity', latitude: 10, longitude: 10 })).toBeNull()
      expect(
        normalizeWeatherLocation({ city: 'Mars', latitude: 10, longitude: 10, timeZone: 'Mars/Olympus' }),
      ).toBeNull()

      expect(normalizeLauncherWidgetLocalConfig(null)).toEqual({ weather: null, flight: null })
      expect(
        normalizeLauncherWidgetLocalConfig({
          weather: { city: 'Tokyo', latitude: 35.6762, longitude: 139.6503, timeZone: 'Asia/Tokyo' },
          flight: { flightNumber: 'ba 282', feedUrl: 'https://flights.example.com/v1/status' },
        }),
      ).toEqual({
        weather: { city: 'Tokyo', latitude: 35.6762, longitude: 139.6503, timeZone: 'Asia/Tokyo' },
        flight: { flightNumber: 'BA282', feedUrl: 'https://flights.example.com/v1/status' },
      })

      // Invalid feedUrl drops the malformed flight record cleanly
      expect(
        normalizeLauncherWidgetLocalConfig({
          weather: { city: 'Invalid', latitude: Number.NaN, longitude: 0 },
          flight: { flightNumber: 'BA282', feedUrl: 'http://insecure.example.com' },
        }),
      ).toEqual({ weather: null, flight: null })
    })
  })

  describe('plugin launcher widgets fail-closed SDK facade', () => {
    it('fails closed on invalid registration & snapshots without invoking transport', async () => {
      const send = vi.fn(async () => ({ ok: true }))
      const on = vi.fn(() => vi.fn())
      const transport: Pick<ITuffTransport, 'send' | 'on'> = {
        send: send as unknown as ITuffTransport['send'],
        on: on as unknown as ITuffTransport['on'],
      }
      const sdk = createPluginLauncherWidgetsSdk(transport, { sdkapi: 260713, maxSnapshotBytes: 2048 })

      // Rejects refreshIntervalMs below 5000ms floor
      const fastRefresh = await sdk.registerWidget({
        widgetId: 'ci-status',
        title: 'CI Status',
        icon: 'i-ri-git-branch-line',
        refreshIntervalMs: 1000,
      })
      expect(fastRefresh.ok).toBe(false)
      expect(fastRefresh.code).toBe('INVALID_REFRESH_INTERVAL')
      expect(send).not.toHaveBeenCalled()

      // Rejects invalid widgetId slug
      const badId = await sdk.registerWidget({
        widgetId: '../escape',
        title: 'Bad',
        icon: 'i-ri-bug-line',
      })
      expect(badId.ok).toBe(false)
      expect(badId.code).toBe('INVALID_WIDGET_ID')
      expect(send).not.toHaveBeenCalled()

      // Rejects allowedSpans containing spans outside [minSpan, maxSpan]
      const badSpans = await sdk.registerWidget({
        widgetId: 'bad-spans',
        title: 'Bad Spans',
        icon: 'i-ri-layout-line',
        minSpan: 4,
        defaultSpan: 4,
        maxSpan: 6,
        allowedSpans: [3, 4, 6],
      })
      expect(badSpans.ok).toBe(false)
      expect(badSpans.code).toBe('INVALID_SPANS')
      expect(send).not.toHaveBeenCalled()

      // Valid registration sends with _sdkapi
      const okReg = await sdk.registerWidget({
        widgetId: 'ci-status',
        title: 'CI Status',
        icon: 'i-ri-git-branch-line',
        refreshIntervalMs: 10_000,
        previewBody: { kind: 'metric', value: 'Green' },
      })
      expect(okReg.ok).toBe(true)
      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenLastCalledWith(
        PluginLauncherWidgetEvents.register,
        expect.objectContaining({ widgetId: 'ci-status', _sdkapi: 260713 }),
      )

      // Snapshot containing Vue proxy or oversized data fails closed before transport
      const proxySnap = await sdk.pushSnapshot({
        widgetId: 'ci-status',
        status: 'ready',
        body: { kind: 'metric', value: 'Green' },
        data: { __v_isReactive: true, leak: 1 },
      })
      expect(proxySnap.ok).toBe(false)
      expect(proxySnap.code).toBe('INVALID_SNAPSHOT')
      expect(send).toHaveBeenCalledTimes(1)

      const hugeSnap = await sdk.pushSnapshot({
        widgetId: 'ci-status',
        status: 'ready',
        body: { kind: 'metric', value: 'Green' },
        data: { blob: 'x'.repeat(4000) },
      })
      expect(hugeSnap.ok).toBe(false)
      expect(hugeSnap.code).toBe('INVALID_SNAPSHOT')
      expect(send).toHaveBeenCalledTimes(1)

      // Valid declarative snapshot passes through cleanly
      const okSnap = await sdk.pushSnapshot({
        widgetId: 'ci-status',
        status: 'ready',
        body: { kind: 'metric', value: '12/12', label: 'Checks passing', tone: 'success' },
        primaryAction: { id: 'open-ci', labelKey: 'corebox.widgets.footer.primaryDefault' },
      })
      expect(okSnap.ok).toBe(true)
      expect(send).toHaveBeenCalledTimes(2)
      expect(send).toHaveBeenLastCalledWith(
        PluginLauncherWidgetEvents.pushSnapshot,
        expect.objectContaining({
          widgetId: 'ci-status',
          status: 'ready',
          body: { kind: 'metric', value: '12/12', label: 'Checks passing', tone: 'success' },
          _sdkapi: 260713,
        }),
      )
    })

    it('multiplexes per-widget action handlers, isolates errors, and tears down transport listener when idle', async () => {
      let registeredActionListener: ((payload: any) => Promise<any>) | null = null
      const disposeSpy = vi.fn()
      const transport: Pick<ITuffTransport, 'send' | 'on'> = {
        send: vi.fn(async () => ({ ok: true })) as unknown as ITuffTransport['send'],
        on: vi.fn((event, handler) => {
          if (event === PluginLauncherWidgetEvents.actionRequested) {
            registeredActionListener = handler as (payload: any) => Promise<any>
          }
          return disposeSpy
        }) as unknown as ITuffTransport['on'],
      }

      const sdk = createPluginLauncherWidgetsSdk(transport)
      const offA = sdk.onAction('widget-a', async () => ({
        ok: true,
        code: 'A_DONE',
        messageKey: 'corebox.widgets.feedback.copied',
        messageParams: { city: 'Tokyo', count: 1 },
      }))
      const offCtrl = sdk.onAction('widget-ctrl', async () => ({
        ok: true,
        code: 'BAD\nCODE',
        messageKey: 'bad\u0000key',
        messageParams: { bad: 'x\n' },
      }))
      const offB = sdk.onAction('widget-b', async () => {
        throw new Error('boom')
      })

      expect(registeredActionListener).not.toBeNull()
      const resA = await registeredActionListener!({
        widgetId: 'widget-a',
        cardId: 'c-a',
        actionId: 'run',
      })
      expect(resA).toEqual({
        ok: true,
        code: 'A_DONE',
        messageKey: 'corebox.widgets.feedback.copied',
        messageParams: { city: 'Tokyo', count: 1 },
      })

      // Strips control-char code/messageKey and invalid messageParams
      const resCtrl = await registeredActionListener!({
        widgetId: 'widget-ctrl',
        cardId: 'c-ctrl',
        actionId: 'run',
      })
      expect(resCtrl).toEqual({ ok: true })

      // Error in plugin handler is isolated into fail-closed result
      const resB = await registeredActionListener!({
        widgetId: 'widget-b',
        cardId: 'c-b',
        actionId: 'run',
      })
      expect(resB).toEqual({
        ok: false,
        code: 'PLUGIN_ACTION_ERROR',
        messageKey: 'corebox.widgets.feedback.actionFailed',
      })

      // Unmatched widget fails closed
      const resOther = await registeredActionListener!({
        widgetId: 'widget-c',
        cardId: 'c-c',
        actionId: 'run',
      })
      expect(resOther.ok).toBe(false)
      expect(resOther.code).toBe('ACTION_UNAVAILABLE')

      offA()
      offCtrl()
      expect(disposeSpy).not.toHaveBeenCalled()
      offB()
      expect(disposeSpy).toHaveBeenCalledTimes(1)
    })
  })
})
