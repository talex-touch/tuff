// @vitest-environment jsdom
import type {
  CoreBoxWidgetsSetting,
  LauncherWidgetCatalogItem,
  LauncherWidgetLocalConfig,
  LauncherWidgetWeatherCityOption
} from '@talex-touch/utils/core-box/launcher-widgets'
import type {
  LauncherWidgetLayoutChangedPayload,
  LauncherWidgetsSdk,
  LauncherWidgetSearchWeatherCitiesRequest,
  LauncherWidgetSearchWeatherCitiesResponse,
  LauncherWidgetSetLocalConfigRequest,
  LauncherWidgetSetLocalConfigResponse,
  LauncherWidgetUpdateLayoutRequest,
  LauncherWidgetUpdateLayoutResponse
} from '@talex-touch/utils/transport/sdk/domains/launcher-widgets'
import {
  addWidgetCard,
  BUILTIN_LAUNCHER_WIDGET_CATALOG_SPECS,
  BUILTIN_LAUNCHER_WIDGET_TYPES,
  normalizeCoreBoxWidgetsSetting,
  normalizeFlightNumber,
  normalizeWeatherLocation,
  removeWidgetCard,
  reorderWidgetCards,
  replaceWidgetCard,
  resizeWidgetCard
} from '@talex-touch/utils/core-box/launcher-widgets'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'

enableAutoUnmount(afterEach)

vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true)
  }))
})

const appSettingMock = vi.hoisted(() => ({
  betaFeatures: {
    screenshot: false,
    voiceDictation: false,
    voiceQuickEdit: false,
    omniPanel: false,
    browserWorkspace: false,
    herdrRuntime: true,
    secretVault: false,
    sessionOrchestration: false,
    coreBoxWidgets: true
  },
  coreBox: {
    customPlaceholder: '',
    quickSelectAction: 'execute' as const,
    widgets: {
      hidden: false,
      maskTitles: false,
      cards: [] as CoreBoxWidgetsSetting['cards']
    }
  }
}))

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn()
}))

const platformState = vi.hoisted(() => ({
  isMac: true,
  isWindows: false,
  isLinux: false
}))

vi.mock('~/modules/storage/app-storage', () => ({
  appSetting: reactive(appSettingMock)
}))

vi.mock('~/modules/platform/renderer-platform', () => ({
  useRendererPlatform: () => ({
    isMac: ref(platformState.isMac),
    isWindows: ref(platformState.isWindows),
    isLinux: ref(platformState.isLinux)
  })
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    locale: ref('en-US'),
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

vi.mock('vue-sonner', () => ({
  toast: toastMock
}))

vi.mock('~/utils/renderer-log', () => ({
  createRendererLogger: () => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  })
}))

import LauncherWidgetGallery from './LauncherWidgetGallery.vue'
import SettingCoreBoxWidgets from './SettingCoreBoxWidgets.vue'

function makeCatalog(
  options: { macOS?: boolean; comingSoonTypes?: readonly string[] } = {}
): LauncherWidgetCatalogItem[] {
  const isMac = options.macOS ?? true
  const comingSoonSet = new Set(options.comingSoonTypes ?? [])
  return BUILTIN_LAUNCHER_WIDGET_TYPES.map((widgetType) => {
    const spec = BUILTIN_LAUNCHER_WIDGET_CATALOG_SPECS[widgetType]
    const isComingSoon = comingSoonSet.has(widgetType)
    const isUnsupportedAgenda = widgetType === 'agenda' && !isMac
    return {
      widgetType: spec.widgetType,
      source: 'builtin',
      category: spec.category,
      titleKey: spec.titleKey,
      descriptionKey: spec.descriptionKey,
      icon: spec.icon,
      minSpan: spec.minSpan,
      defaultSpan: spec.defaultSpan,
      maxSpan: spec.maxSpan,
      allowedSpans: [...spec.allowedSpans],
      supportsPaging: spec.supportsPaging,
      supportsPrivacyMask: spec.supportsPrivacyMask,
      configurable: spec.configurable,
      availability:
        isComingSoon || isUnsupportedAgenda
          ? 'unsupported'
          : widgetType === 'network-speed'
            ? 'degraded'
            : 'available',
      availabilityReasonKey: isComingSoon
        ? 'corebox.widgets.unavailable.comingSoon'
        : isUnsupportedAgenda
          ? 'corebox.widgets.unavailable.agendaUnsupportedPlatform'
          : widgetType === 'network-speed'
            ? 'corebox.widgets.degraded.networkCountersUnavailable'
            : undefined,
      platforms: [...spec.platforms],
      refreshIntervalMs: spec.refreshIntervalMs,
      phase: spec.phase,
      previewBody: spec.previewBody
    }
  })
}

const galleryStubs = {
  TxDropdownMenu: {
    template:
      '<div class="stub-dropdown"><slot name="trigger" /><div class="stub-menu"><slot /></div></div>'
  },
  TxDropdownItem: {
    emits: ['select'],
    template:
      '<button type="button" class="stub-dropdown-item" @click="$emit(\'select\')"><slot /></button>'
  },
  TxSelect: {
    props: {
      modelValue: { type: [String, Number], default: '' },
      disabled: { type: Boolean, default: false },
      placeholder: { type: String, default: '' }
    },
    emits: ['update:modelValue'],
    template:
      '<select :value="modelValue" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.value)"><slot /></select>'
  },
  TxSelectItem: {
    props: {
      value: { type: [String, Number], required: true },
      label: { type: String, default: '' }
    },
    template: '<option :value="value">{{ label || value }}</option>'
  }
}

function createFakeSdk(
  catalogItems: LauncherWidgetCatalogItem[],
  options: {
    initialLocalConfig?: LauncherWidgetLocalConfig
    weatherSearchItems?: LauncherWidgetWeatherCityOption[]
  } = {}
): {
  sdk: LauncherWidgetsSdk
  layoutListeners: Set<(payload: LauncherWidgetLayoutChangedPayload) => void>
  updateLayoutSpy: ReturnType<typeof vi.fn>
  listCatalogSpy: ReturnType<typeof vi.fn>
  getLocalConfigSpy: ReturnType<typeof vi.fn>
  setLocalConfigSpy: ReturnType<typeof vi.fn>
  searchWeatherCitiesSpy: ReturnType<typeof vi.fn>
  unsubSpy: ReturnType<typeof vi.fn>
  localConfigState: LauncherWidgetLocalConfig
} {
  let idSeq = 1
  const layoutListeners = new Set<(payload: LauncherWidgetLayoutChangedPayload) => void>()
  const unsubSpy = vi.fn()
  const localConfigState: LauncherWidgetLocalConfig = {
    weather: options.initialLocalConfig?.weather ?? null,
    flight: options.initialLocalConfig?.flight ?? null
  }

  const listCatalogSpy = vi.fn(async () => catalogItems)
  const getLocalConfigSpy = vi.fn(
    async (): Promise<LauncherWidgetLocalConfig> => ({
      weather: localConfigState.weather ? { ...localConfigState.weather } : null,
      flight: localConfigState.flight ? { ...localConfigState.flight } : null
    })
  )
  const setLocalConfigSpy = vi.fn(
    async (
      req: LauncherWidgetSetLocalConfigRequest
    ): Promise<LauncherWidgetSetLocalConfigResponse> => {
      if ('weather' in req) {
        if (req.weather === null) {
          localConfigState.weather = null
        } else if (req.weather !== undefined) {
          const normalized = normalizeWeatherLocation(req.weather)
          if (!normalized) {
            return {
              ok: false,
              config: { ...localConfigState },
              code: 'INVALID_WEATHER_LOCATION',
              messageKey: 'corebox.widgets.feedback.invalidWeatherLocation'
            }
          }
          localConfigState.weather = normalized
        }
      }
      if ('flight' in req) {
        if (req.flight === null) {
          localConfigState.flight = null
        } else if (req.flight !== undefined) {
          const normalizedNumber = normalizeFlightNumber(req.flight.flightNumber)
          if (!normalizedNumber) {
            return {
              ok: false,
              config: { ...localConfigState },
              code: 'INVALID_FLIGHT_NUMBER',
              messageKey: 'corebox.widgets.feedback.invalidFlightNumber'
            }
          }
          localConfigState.flight = {
            flightNumber: normalizedNumber,
            ...(req.flight.feedUrl ? { feedUrl: req.flight.feedUrl } : {})
          }
        }
      }
      return {
        ok: true,
        config: {
          weather: localConfigState.weather ? { ...localConfigState.weather } : null,
          flight: localConfigState.flight ? { ...localConfigState.flight } : null
        }
      }
    }
  )
  const searchWeatherCitiesSpy = vi.fn(
    async (
      _req: LauncherWidgetSearchWeatherCitiesRequest
    ): Promise<LauncherWidgetSearchWeatherCitiesResponse> => ({
      ok: true,
      items: options.weatherSearchItems ?? [
        {
          id: 'geo-sf',
          city: 'San Francisco',
          region: 'California',
          country: 'United States',
          latitude: 37.7749,
          longitude: -122.4194,
          timeZone: 'America/Los_Angeles'
        },
        {
          id: 'geo-tokyo',
          city: 'Tokyo',
          region: 'Tokyo',
          country: 'Japan',
          latitude: 35.6762,
          longitude: 139.6503,
          timeZone: 'Asia/Tokyo'
        }
      ]
    })
  )
  const updateLayoutSpy = vi.fn(
    async (req: LauncherWidgetUpdateLayoutRequest): Promise<LauncherWidgetUpdateLayoutResponse> => {
      const current = normalizeCoreBoxWidgetsSetting(appSettingMock.coreBox.widgets, catalogItems)

      if (req.op === 'set-hidden') {
        const next: CoreBoxWidgetsSetting = { ...current, hidden: req.hidden }
        return { ok: true, layout: next }
      }
      if (req.op === 'set-mask-titles') {
        const next: CoreBoxWidgetsSetting = { ...current, maskTitles: req.maskTitles }
        return { ok: true, layout: next }
      }
      if (req.op === 'add') {
        const res = addWidgetCard(
          current.cards,
          {
            id: req.id ?? `card-${idSeq++}`,
            source: req.source ?? 'builtin',
            widgetType: req.widgetType,
            span: req.span,
            settings: req.settings
          },
          catalogItems
        )
        return {
          ok: res.ok,
          layout: { ...current, cards: res.cards },
          reasonCode: res.reasonCode,
          messageKey: res.messageKey
        }
      }
      if (req.op === 'replace') {
        const res = replaceWidgetCard(
          current.cards,
          req.targetCardId,
          {
            id: req.id ?? `card-${idSeq++}`,
            source: req.source ?? 'builtin',
            widgetType: req.widgetType,
            span: req.span,
            settings: req.settings
          },
          catalogItems
        )
        return {
          ok: res.ok,
          layout: { ...current, cards: res.cards },
          reasonCode: res.reasonCode,
          messageKey: res.messageKey
        }
      }
      if (req.op === 'remove') {
        const res = removeWidgetCard(current.cards, req.cardId, catalogItems)
        return {
          ok: res.ok,
          layout: { ...current, cards: res.cards },
          reasonCode: res.reasonCode,
          messageKey: res.messageKey
        }
      }
      if (req.op === 'resize') {
        const res = resizeWidgetCard(current.cards, req.cardId, req.delta, catalogItems)
        return {
          ok: res.ok,
          layout: { ...current, cards: res.cards },
          reasonCode: res.reasonCode,
          messageKey: res.messageKey
        }
      }
      if (req.op === 'reorder') {
        const fromIdx =
          typeof req.fromIndex === 'number'
            ? req.fromIndex
            : current.cards.findIndex((c) => c.id === req.cardId)
        const res = reorderWidgetCards(current.cards, fromIdx, req.toIndex, catalogItems)
        return {
          ok: res.ok,
          layout: { ...current, cards: res.cards },
          reasonCode: res.reasonCode,
          messageKey: res.messageKey
        }
      }
      if (req.op === 'update-card-settings') {
        const cards = current.cards.map((card) =>
          card.id === req.cardId ? { ...card, settings: { ...req.settings } } : card
        )
        return { ok: true, layout: { ...current, cards } }
      }
      return { ok: false, layout: current }
    }
  )

  const sdk: LauncherWidgetsSdk = {
    listCatalog: listCatalogSpy,
    subscribe: vi.fn(async () => ({ snapshots: {}, generation: 1 })),
    invokeAction: vi.fn(async () => ({ ok: true })),
    updateLayout: updateLayoutSpy,
    getLocalConfig: getLocalConfigSpy,
    setLocalConfig: setLocalConfigSpy,
    searchWeatherCities: searchWeatherCitiesSpy,
    onSnapshotPush: vi.fn(() => () => {}),
    onLayoutChanged: vi.fn((listener) => {
      layoutListeners.add(listener)
      return () => {
        layoutListeners.delete(listener)
        unsubSpy()
      }
    })
  }

  return {
    sdk,
    layoutListeners,
    updateLayoutSpy,
    listCatalogSpy,
    getLocalConfigSpy,
    setLocalConfigSpy,
    searchWeatherCitiesSpy,
    unsubSpy,
    localConfigState
  }
}

describe('SettingCoreBoxWidgets', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    appSettingMock.betaFeatures.coreBoxWidgets = false
    appSettingMock.coreBox.widgets = { hidden: false, maskTitles: false, cards: [] }
  })

  it('renders nothing and calls zero SDK methods when betaFeatures.coreBoxWidgets is false and not deep-linked', async () => {
    const { sdk, listCatalogSpy } = createFakeSdk(makeCatalog())
    const wrapper = mount(SettingCoreBoxWidgets, {
      props: { sdk, deepLinked: false },
      global: { stubs: galleryStubs }
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="corebox-widgets-section"]').exists()).toBe(false)
    expect(listCatalogSpy).not.toHaveBeenCalled()
  })

  it('renders 1-click opt-in card when deep-linked while beta is off, and mounts gallery once enabled', async () => {
    const { sdk, listCatalogSpy } = createFakeSdk(makeCatalog())
    const wrapper = mount(SettingCoreBoxWidgets, {
      props: { sdk, deepLinked: true },
      global: { stubs: galleryStubs }
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="corebox-widgets-opt-in"]').exists()).toBe(true)
    expect(listCatalogSpy).not.toHaveBeenCalled()

    await wrapper.find('[data-testid="corebox-widgets-enable-btn"]').trigger('click')
    await flushPromises()

    expect(appSettingMock.betaFeatures.coreBoxWidgets).toBe(true)
    expect(wrapper.find('[data-testid="launcher-widget-gallery"]').exists()).toBe(true)
    expect(listCatalogSpy).toHaveBeenCalledTimes(1)
  })
})

describe('LauncherWidgetGallery', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    platformState.isMac = true
    platformState.isWindows = false
    platformState.isLinux = false
    appSettingMock.betaFeatures.coreBoxWidgets = true
    appSettingMock.coreBox.widgets = { hidden: false, maskTitles: false, cards: [] }
  })

  it('adds, resizes, reorders, and removes cards in the live 12-column preview bar', async () => {
    const { sdk, updateLayoutSpy } = createFakeSdk(makeCatalog())
    const wrapper = mount(LauncherWidgetGallery, {
      props: { sdk },
      global: { stubs: galleryStubs }
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="widget-gallery-preview-empty"]').exists()).toBe(true)

    // Add 3 cards -> 12 columns automatically distributed (4 + 4 + 4)
    await wrapper.find('[data-testid="widget-add-world-clocks"]').trigger('click')
    await flushPromises()
    await wrapper.find('[data-testid="widget-add-cpu-usage"]').trigger('click')
    await flushPromises()
    await wrapper.find('[data-testid="widget-add-memory-usage"]').trigger('click')
    await flushPromises()

    expect(appSettingMock.coreBox.widgets.cards).toHaveLength(3)
    const [card1, card2] = appSettingMock.coreBox.widgets.cards
    expect(wrapper.find(`[data-testid="widget-slot-${card1!.id}"]`).attributes('data-span')).toBe(
      '4'
    )

    // Widen card1 (4 -> 6, takes columns from siblings)
    await wrapper.find(`[data-testid="widget-slot-widen-${card1!.id}"]`).trigger('click')
    await flushPromises()
    expect(updateLayoutSpy).toHaveBeenCalledWith({
      op: 'resize',
      cardId: card1!.id,
      delta: 'widen'
    })
    expect(appSettingMock.coreBox.widgets.cards[0]!.span).toBe(6)

    // Move card1 right (index 0 -> 1)
    await wrapper.find(`[data-testid="widget-slot-move-right-${card1!.id}"]`).trigger('click')
    await flushPromises()
    expect(appSettingMock.coreBox.widgets.cards[0]!.id).toBe(card2!.id)
    expect(appSettingMock.coreBox.widgets.cards[1]!.id).toBe(card1!.id)

    // Remove card2
    await wrapper.find(`[data-testid="widget-slot-remove-${card2!.id}"]`).trigger('click')
    await flushPromises()
    expect(appSettingMock.coreBox.widgets.cards).toHaveLength(2)
  })

  it('switches Add to Replace dropdown when 4 cards are active and replaces the selected slot', async () => {
    const catalog = makeCatalog()
    appSettingMock.coreBox.widgets = normalizeCoreBoxWidgetsSetting(
      {
        hidden: false,
        maskTitles: false,
        cards: [
          { id: 'c1', source: 'builtin', widgetType: 'world-clocks', span: 3 },
          { id: 'c2', source: 'builtin', widgetType: 'cpu-usage', span: 3 },
          { id: 'c3', source: 'builtin', widgetType: 'memory-usage', span: 3 },
          { id: 'c4', source: 'builtin', widgetType: 'floating-notes', span: 3 }
        ]
      },
      catalog
    )

    const { sdk, updateLayoutSpy } = createFakeSdk(catalog)
    const wrapper = mount(LauncherWidgetGallery, {
      props: { sdk },
      global: { stubs: galleryStubs }
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="widget-add-ai-sessions"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="widget-replace-dropdown-ai-sessions"]').exists()).toBe(true)

    await wrapper.find('[data-testid="widget-replace-option-ai-sessions-c2"]').trigger('click')
    await flushPromises()

    expect(updateLayoutSpy).toHaveBeenCalledWith({
      op: 'replace',
      targetCardId: 'c2',
      widgetType: 'ai-sessions',
      source: 'builtin'
    })
    expect(appSettingMock.coreBox.widgets.cards.map((c) => c.widgetType)).toEqual([
      'world-clocks',
      'ai-sessions',
      'memory-usage',
      'floating-notes'
    ])
  })

  it('toggles hide-row (preserving layout) and mask-titles switches via SDK', async () => {
    const catalog = makeCatalog()
    appSettingMock.coreBox.widgets = {
      hidden: false,
      maskTitles: false,
      cards: [{ id: 'c1', source: 'builtin', widgetType: 'floating-notes', span: 6 }]
    }
    const { sdk, updateLayoutSpy } = createFakeSdk(catalog)
    const wrapper = mount(LauncherWidgetGallery, {
      props: { sdk },
      global: { stubs: galleryStubs }
    })
    await flushPromises()

    await wrapper.find('[data-testid="widget-gallery-hide-row-switch"]').trigger('click')
    await flushPromises()
    expect(updateLayoutSpy).toHaveBeenCalledWith({ op: 'set-hidden', hidden: true })
    expect(appSettingMock.coreBox.widgets.hidden).toBe(true)
    expect(appSettingMock.coreBox.widgets.cards).toHaveLength(1)

    await wrapper.find('[data-testid="widget-gallery-mask-titles-switch"]').trigger('click')
    await flushPromises()
    expect(updateLayoutSpy).toHaveBeenCalledWith({ op: 'set-mask-titles', maskTitles: true })
    expect(appSettingMock.coreBox.widgets.maskTitles).toBe(true)
  })

  it('configures world-clocks cities with validation and saves canonical settings payload', async () => {
    const catalog = makeCatalog()
    appSettingMock.coreBox.widgets = {
      hidden: false,
      maskTitles: false,
      cards: [{ id: 'wc-1', source: 'builtin', widgetType: 'world-clocks', span: 6 }]
    }
    const { sdk, updateLayoutSpy } = createFakeSdk(catalog)
    const wrapper = mount(LauncherWidgetGallery, {
      props: { sdk },
      global: { stubs: galleryStubs }
    })
    await flushPromises()

    await wrapper.find('[data-testid="widget-slot-configure-wc-1"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="world-clocks-configurator"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="world-clock-city-Asia/Tokyo"]').exists()).toBe(true)

    // Invalid custom IANA timezone shows inline error
    await wrapper.find('[data-testid="world-clocks-custom-city-input"]').setValue('Mars')
    await wrapper.find('[data-testid="world-clocks-custom-zone-input"]').setValue('Mars/Olympus')
    await wrapper.find('[data-testid="world-clocks-add-custom-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="world-clocks-error"]').text()).toContain(
      'corebox.widgets.gallery.worldClocks.invalidTimezone'
    )

    // Valid custom IANA timezone adds cleanly
    await wrapper.find('[data-testid="world-clocks-custom-city-input"]').setValue('Zurich')
    await wrapper.find('[data-testid="world-clocks-custom-zone-input"]').setValue('Europe/Zurich')
    await wrapper.find('[data-testid="world-clocks-add-custom-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="world-clock-city-Europe/Zurich"]').exists()).toBe(true)

    // Save persists canonical `{ cities: [{ id, city, timeZone }, ...] }`
    await wrapper.find('[data-testid="world-clocks-save-btn"]').trigger('click')
    await flushPromises()

    expect(updateLayoutSpy).toHaveBeenCalledWith({
      op: 'update-card-settings',
      cardId: 'wc-1',
      settings: {
        cities: [
          { id: 'Asia/Tokyo', city: 'Tokyo', timeZone: 'Asia/Tokyo' },
          { id: 'Europe/London', city: 'London', timeZone: 'Europe/London' },
          { id: 'America/New_York', city: 'New York', timeZone: 'America/New_York' },
          { id: 'Europe/Zurich', city: 'Zurich', timeZone: 'Europe/Zurich' }
        ]
      }
    })
    expect(wrapper.find('[data-testid="world-clocks-configurator"]').exists()).toBe(false)
  })

  it('closes the World Clocks configurator if the card is removed externally or replaced', async () => {
    const catalog = makeCatalog()
    appSettingMock.coreBox.widgets = {
      hidden: false,
      maskTitles: false,
      cards: [{ id: 'wc-1', source: 'builtin', widgetType: 'world-clocks', span: 6 }]
    }
    const { sdk, layoutListeners } = createFakeSdk(catalog)
    const wrapper = mount(LauncherWidgetGallery, {
      props: { sdk },
      global: { stubs: galleryStubs }
    })
    await flushPromises()

    await wrapper.find('[data-testid="widget-slot-configure-wc-1"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="world-clocks-configurator"]').exists()).toBe(true)

    // External layout push replaces wc-1 with cpu-usage -> configurator must close immediately
    for (const listener of layoutListeners) {
      listener({
        revision: 3,
        layout: {
          hidden: false,
          maskTitles: false,
          cards: [{ id: 'wc-1', source: 'builtin', widgetType: 'cpu-usage', span: 6 }]
        }
      })
    }
    await flushPromises()
    expect(wrapper.find('[data-testid="world-clocks-configurator"]').exists()).toBe(false)
  })

  it('displays honest platform status badges, disables unsupported widgets, filters categories, and handles catalog errors', async () => {
    const catalog = makeCatalog({ macOS: false, comingSoonTypes: ['now-playing'] })
    const { sdk, listCatalogSpy, layoutListeners, unsubSpy } = createFakeSdk(catalog)
    const wrapper = mount(LauncherWidgetGallery, {
      props: { sdk },
      global: { stubs: galleryStubs }
    })
    await flushPromises()

    // Agenda is unsupported on non-macOS with visible reason and disabled button
    expect(wrapper.find('[data-testid="widget-status-agenda"]').text()).toContain(
      'corebox.widgets.status.unsupported'
    )
    expect(wrapper.find('[data-testid="widget-reason-agenda"]').text()).toContain(
      'corebox.widgets.unavailable.agendaUnsupportedPlatform'
    )
    expect(
      wrapper.find('[data-testid="widget-unavailable-btn-agenda"]').attributes('disabled')
    ).toBeDefined()

    // Coming-soon catalog items cannot be added
    expect(wrapper.find('[data-testid="widget-status-now-playing"]').text()).toContain(
      'corebox.widgets.status.comingSoon'
    )
    expect(
      wrapper.find('[data-testid="widget-unavailable-btn-now-playing"]').attributes('disabled')
    ).toBeDefined()

    // Network speed degraded badge shows reason
    expect(wrapper.find('[data-testid="widget-status-network-speed"]').text()).toContain(
      'corebox.widgets.status.degraded'
    )

    // Category filter narrows catalog grid
    await wrapper.find('[data-testid="widget-category-ai"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="widget-catalog-card-ai-sessions"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="widget-catalog-card-world-clocks"]').exists()).toBe(false)

    // Receives broadcast layout changes from host
    for (const listener of layoutListeners) {
      listener({
        revision: 2,
        layout: {
          hidden: false,
          maskTitles: true,
          cards: [{ id: 'pushed-1', source: 'builtin', widgetType: 'cpu-usage', span: 6 }]
        }
      })
    }
    await flushPromises()
    expect(appSettingMock.coreBox.widgets.maskTitles).toBe(true)
    expect(wrapper.find('[data-testid="widget-slot-pushed-1"]').exists()).toBe(true)

    wrapper.unmount()
    expect(unsubSpy).toHaveBeenCalledTimes(1)

    // Catalog failure shows non-blocking error banner while still listing fallback widgets
    listCatalogSpy.mockRejectedValueOnce(new Error('offline'))
    const errWrapper = mount(LauncherWidgetGallery, {
      props: { sdk },
      global: { stubs: galleryStubs }
    })
    await flushPromises()
    expect(errWrapper.find('[data-testid="widget-gallery-error"]').exists()).toBe(true)
    expect(errWrapper.find('[data-testid="widget-catalog-card-world-clocks"]').exists()).toBe(true)
  })

  it('applies one-click preset templates cleanly, preserves sync-safe settings, and adapts to platform availability', async () => {
    const catalog = makeCatalog({ macOS: true })
    appSettingMock.coreBox.widgets = {
      hidden: false,
      maskTitles: false,
      cards: [
        {
          id: 'old-weather',
          source: 'builtin',
          widgetType: 'weather',
          span: 6,
          settings: { unit: 'fahrenheit' }
        }
      ]
    }
    const { sdk } = createFakeSdk(catalog)
    const wrapper = mount(LauncherWidgetGallery, {
      props: { sdk },
      global: { stubs: galleryStubs }
    })
    await flushPromises()

    // Apply Travel & Media preset -> flight-tracker (6) + now-playing (3) + weather (3)
    await wrapper.find('[data-testid="widget-preset-apply-travel-media"]').trigger('click')
    await flushPromises()

    expect(appSettingMock.coreBox.widgets.cards.map((c) => c.widgetType)).toEqual([
      'flight-tracker',
      'now-playing',
      'weather'
    ])
    expect(appSettingMock.coreBox.widgets.cards.map((c) => c.span)).toEqual([6, 3, 3])
    expect(appSettingMock.coreBox.widgets.cards[2]?.settings).toEqual({ unit: 'fahrenheit' })
    expect(wrapper.find('[data-testid="widget-preset-active-travel-media"]').exists()).toBe(true)

    // Apply Developer Monitor preset -> 4 cards x 3 cols
    await wrapper.find('[data-testid="widget-preset-apply-developer-monitor"]').trigger('click')
    await flushPromises()
    expect(appSettingMock.coreBox.widgets.cards.map((c) => c.widgetType)).toEqual([
      'cpu-usage',
      'memory-usage',
      'network-speed',
      'world-clocks'
    ])
    expect(appSettingMock.coreBox.widgets.cards.map((c) => c.span)).toEqual([3, 3, 3, 3])

    // On non-macOS, Daily Focus skips unsupported agenda cleanly -> 2 cards x 6 cols
    const nonMacCatalog = makeCatalog({ macOS: false })
    const nonMacSdk = createFakeSdk(nonMacCatalog)
    appSettingMock.coreBox.widgets = { hidden: false, maskTitles: false, cards: [] }
    const nonMacWrapper = mount(LauncherWidgetGallery, {
      props: { sdk: nonMacSdk.sdk },
      global: { stubs: galleryStubs }
    })
    await flushPromises()

    await nonMacWrapper.find('[data-testid="widget-preset-apply-daily-focus"]').trigger('click')
    await flushPromises()
    expect(appSettingMock.coreBox.widgets.cards.map((c) => c.widgetType)).toEqual([
      'quick-ops-sessions',
      'floating-notes'
    ])
    expect(appSettingMock.coreBox.widgets.cards.map((c) => c.span)).toEqual([6, 6])
  })

  it('supports HTML5 drag-and-drop card reorder with drop-target ring while preserving arrow buttons', async () => {
    const catalog = makeCatalog()
    appSettingMock.coreBox.widgets = normalizeCoreBoxWidgetsSetting(
      {
        hidden: false,
        maskTitles: false,
        cards: [
          { id: 'c1', source: 'builtin', widgetType: 'cpu-usage', span: 4 },
          { id: 'c2', source: 'builtin', widgetType: 'memory-usage', span: 4 },
          { id: 'c3', source: 'builtin', widgetType: 'world-clocks', span: 4 }
        ]
      },
      catalog
    )

    const { sdk, updateLayoutSpy } = createFakeSdk(catalog)
    const wrapper = mount(LauncherWidgetGallery, {
      props: { sdk },
      global: { stubs: galleryStubs }
    })
    await flushPromises()

    const slot1 = wrapper.find('[data-testid="widget-slot-c1"]')
    const slot3 = wrapper.find('[data-testid="widget-slot-c3"]')
    expect(slot1.attributes('draggable')).toBe('true')
    expect(wrapper.find('[data-testid="widget-slot-move-left-c2"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="widget-slot-move-right-c2"]').exists()).toBe(true)

    const store = new Map<string, string>()
    const dataTransfer = {
      effectAllowed: 'none',
      dropEffect: 'none',
      setData: (k: string, v: string) => store.set(k, v),
      getData: (k: string) => store.get(k) ?? ''
    }

    await slot1.trigger('dragstart', { dataTransfer })
    expect(slot1.attributes('data-dragging')).toBe('true')

    await slot3.trigger('dragover', { dataTransfer })
    expect(slot3.attributes('data-drop-target')).toBe('true')
    expect(slot3.classes()).toContain('is-drop-target')

    await slot3.trigger('drop', { dataTransfer })
    await flushPromises()

    expect(updateLayoutSpy).toHaveBeenCalledWith({
      op: 'reorder',
      cardId: 'c1',
      fromIndex: 0,
      toIndex: 2
    })
    expect(appSettingMock.coreBox.widgets.cards.map((c) => c.id)).toEqual(['c2', 'c3', 'c1'])
    expect(slot3.attributes('data-drop-target')).toBeUndefined()
  })

  it('configures Weather city via device-local config (never appSetting) and temperature unit via card settings', async () => {
    const catalog = makeCatalog()
    appSettingMock.coreBox.widgets = {
      hidden: false,
      maskTitles: false,
      cards: [{ id: 'w-1', source: 'builtin', widgetType: 'weather', span: 6 }]
    }
    const { sdk, updateLayoutSpy, setLocalConfigSpy, searchWeatherCitiesSpy, localConfigState } =
      createFakeSdk(catalog)
    const wrapper = mount(LauncherWidgetGallery, {
      props: { sdk },
      global: { stubs: galleryStubs }
    })
    await flushPromises()

    await wrapper.find('[data-testid="widget-slot-configure-w-1"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="weather-configurator"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="weather-local-only-note"]').text()).toContain(
      'corebox.widgets.gallery.weather.localOnlyNote'
    )

    // Search cities via SDK
    await wrapper.find('[data-testid="weather-city-search-input"]').setValue('San Francisco')
    await wrapper.find('[data-testid="weather-city-search-btn"]').trigger('click')
    await flushPromises()

    expect(searchWeatherCitiesSpy).toHaveBeenCalledWith({
      query: 'San Francisco',
      limit: 6,
      locale: 'en-US'
    })
    expect(wrapper.find('[data-testid="weather-city-option-geo-sf"]').exists()).toBe(true)

    // Select city -> saves device-local location via sdk.setLocalConfig (never in appSetting)
    await wrapper.find('[data-testid="weather-city-option-geo-sf"]').trigger('click')
    await flushPromises()

    expect(setLocalConfigSpy).toHaveBeenCalledWith({
      weather: {
        city: 'San Francisco',
        country: 'United States',
        latitude: 37.7749,
        longitude: -122.4194,
        timeZone: 'America/Los_Angeles'
      }
    })
    expect(localConfigState.weather?.city).toBe('San Francisco')
    expect(wrapper.find('[data-testid="weather-selected-city-label"]').text()).toContain(
      'San Francisco, United States'
    )
    // Verify coordinates / city were NOT persisted into synced appSetting
    expect(JSON.stringify(appSettingMock.coreBox.widgets)).not.toContain('San Francisco')
    expect(JSON.stringify(appSettingMock.coreBox.widgets)).not.toContain('37.7749')

    // Toggle unit to °F -> saves via updateLayout('update-card-settings')
    await wrapper.find('[data-testid="weather-unit-fahrenheit"]').trigger('click')
    await flushPromises()
    expect(updateLayoutSpy).toHaveBeenCalledWith({
      op: 'update-card-settings',
      cardId: 'w-1',
      settings: { unit: 'fahrenheit' }
    })

    // Clear weather city -> calls sdk.setLocalConfig({ weather: null })
    await wrapper.find('[data-testid="weather-clear-btn"]').trigger('click')
    await flushPromises()
    expect(setLocalConfigSpy).toHaveBeenLastCalledWith({ weather: null })
    expect(localConfigState.weather).toBeNull()
  })

  it('configures Flight Tracker IATA flight number with client-side validation and device-local save/clear', async () => {
    const catalog = makeCatalog()
    appSettingMock.coreBox.widgets = {
      hidden: false,
      maskTitles: false,
      cards: [{ id: 'fl-1', source: 'builtin', widgetType: 'flight-tracker', span: 6 }]
    }
    const { sdk, setLocalConfigSpy, localConfigState } = createFakeSdk(catalog)
    const wrapper = mount(LauncherWidgetGallery, {
      props: { sdk },
      global: { stubs: galleryStubs }
    })
    await flushPromises()

    await wrapper.find('[data-testid="widget-slot-configure-fl-1"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="flight-configurator"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="flight-local-only-note"]').text()).toContain(
      'corebox.widgets.gallery.flight.localOnlyNote'
    )

    // Invalid IATA format shows inline error & keeps Save disabled
    await wrapper.find('[data-testid="flight-number-input"]').setValue('INVALID!!!')
    await flushPromises()
    expect(wrapper.find('[data-testid="flight-format-error"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="flight-save-btn"]').attributes('disabled')).toBeDefined()

    // Valid IATA format normalizes preview & saves via sdk.setLocalConfig (never appSetting)
    await wrapper.find('[data-testid="flight-number-input"]').setValue('ba 282')
    await flushPromises()
    expect(wrapper.find('[data-testid="flight-format-valid"]').text()).toContain('BA282')
    expect(wrapper.find('[data-testid="flight-save-btn"]').attributes('disabled')).toBeUndefined()

    await wrapper.find('[data-testid="flight-save-btn"]').trigger('click')
    await flushPromises()
    expect(setLocalConfigSpy).toHaveBeenCalledWith({
      flight: { flightNumber: 'BA282' }
    })
    expect(localConfigState.flight?.flightNumber).toBe('BA282')
    expect(wrapper.find('[data-testid="flight-current-chip"]').text()).toContain('BA282')
    expect(JSON.stringify(appSettingMock.coreBox.widgets)).not.toContain('BA282')

    // Clear flight -> calls sdk.setLocalConfig({ flight: null })
    await wrapper.find('[data-testid="flight-clear-btn"]').trigger('click')
    await flushPromises()
    expect(setLocalConfigSpy).toHaveBeenLastCalledWith({ flight: null })
    expect(localConfigState.flight).toBeNull()
  })
})
