import type {
  CoreBoxWidgetsSetting,
  LauncherWidgetActionResult,
  LauncherWidgetAdapter,
  LauncherWidgetCardConfig,
  LauncherWidgetCatalogItem,
  LauncherWidgetPlatform,
  LauncherWidgetRuntimeContext,
  LauncherWidgetSnapshot
} from '@talex-touch/utils/core-box/launcher-widgets'
import type {
  LauncherWidgetInvokeActionRequest,
  LauncherWidgetLayoutChangedPayload,
  LauncherWidgetLocalConfig,
  LauncherWidgetSearchWeatherCitiesRequest,
  LauncherWidgetSearchWeatherCitiesResponse,
  LauncherWidgetSetLocalConfigRequest,
  LauncherWidgetSetLocalConfigResponse,
  LauncherWidgetSnapshotPushPayload,
  LauncherWidgetSubscribeRequest,
  LauncherWidgetSubscribeResponse,
  LauncherWidgetUpdateLayoutRequest,
  LauncherWidgetUpdateLayoutResponse
} from '@talex-touch/utils/transport/sdk/domains/launcher-widgets'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type { LauncherWidgetLocalConfigStore } from './local-widget-config-store'
import type { FlightService } from './services/flight-service'
import type { WeatherService } from './services/weather-service'
import { randomBytes } from 'node:crypto'
import process from 'node:process'
import {
  addWidgetCard,
  createStatusWidgetSnapshot,
  getDensityTierForSpan,
  isLauncherWidgetPlatform,
  moveWidgetCard,
  normalizeCoreBoxWidgetsSetting,
  normalizeLauncherWidgetCardSettings,
  removeWidgetCard,
  reorderWidgetCards,
  replaceWidgetCard,
  resizeWidgetCard,
  validateLauncherWidgetSnapshot
} from '@talex-touch/utils/core-box/launcher-widgets'
import { getLocale } from '../../utils/i18n-helper'
import { createLogger } from '../../utils/logger'
import { HostMetricsSampler } from './host-metrics-sampler'

const coordLog = createLogger('LauncherWidgets').child('Coordinator')

const HARDWARE_METRICS_WIDGET_TYPES = new Set<string>([
  'cpu-usage',
  'memory-usage',
  'network-speed'
])

export interface LauncherWidgetSettingsStore {
  isEnabled: () => boolean
  readLayout: () => CoreBoxWidgetsSetting
  writeLayout: (nextLayout: CoreBoxWidgetsSetting) => boolean
}

export interface LauncherWidgetPushSink {
  pushSnapshot: (payload: LauncherWidgetSnapshotPushPayload) => void
  pushLayoutChanged: (payload: LauncherWidgetLayoutChangedPayload) => void
}

export interface LauncherWidgetCoordinatorDeps {
  adapters: readonly LauncherWidgetAdapter[]
  settingsStore: LauncherWidgetSettingsStore
  localConfigStore?: LauncherWidgetLocalConfigStore
  weatherService?: WeatherService
  flightService?: FlightService
  metricsSampler?: HostMetricsSampler
  pushSink?: LauncherWidgetPushSink
  platform?: LauncherWidgetPlatform
  getLocale?: () => string
  now?: () => number
}

/**
 * Host-only control plane guard for all `corebox:widgets:*` handlers.
 * Rejects plugin-originated IPC calls fail-closed.
 */
export function assertHostOwnedLauncherWidgets(context: HandlerContext): void {
  const plugin = context?.plugin
  if (plugin) {
    const label = typeof plugin.name === 'string' && plugin.name ? plugin.name : 'unknown'
    throw Object.assign(
      new Error(`[LauncherWidgets] Plugin '${label}' cannot access host widget control plane`),
      { code: 'HOST_ONLY_CAPABILITY' as const }
    )
  }
}

function resolvePlatform(raw?: LauncherWidgetPlatform | NodeJS.Platform): LauncherWidgetPlatform {
  if (raw && isLauncherWidgetPlatform(raw)) return raw
  if (isLauncherWidgetPlatform(process.platform)) return process.platform
  return 'linux'
}

function createUniqueCardId(widgetType: string, existingIds: ReadonlySet<string>): string {
  const slug = widgetType.replace(/[^a-z0-9-]+/gi, '-').toLowerCase() || 'widget'
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const candidate = `${slug}-${randomBytes(4).toString('hex')}`
    if (!existingIds.has(candidate)) return candidate
  }
  return `${slug}-${Date.now()}`
}

interface CardTimerEntry {
  readonly timer: ReturnType<typeof setInterval>
  readonly widgetType: string
  readonly intervalMs: number
}

/**
 * Main-process Launcher Widgets lifecycle & polling coordinator.
 *
 * Resource & isolation invariants:
 * - Lazy init: constructor allocates ZERO timers, ZERO I/O, ZERO DB reads.
 * - Authoritative visibility AND-gate: active ONLY when `enabled && nativeVisible && rendererVisible && !layout.hidden && activeCards.length > 0`.
 * - Guaranteed 0 Hz (0 active timers) whenever CoreBox is hidden, searching, or feature disabled.
 * - Hardware widgets share a single ref-counted 1 Hz `HostMetricsSampler`.
 * - In-memory last-snapshot cache eliminates re-open skeleton flicker; monotonic `generation` prevents stale frame overwrites.
 * - Single-adapter fault isolation: any throw or schema violation degrades ONLY that card.
 */
export class LauncherWidgetCoordinator {
  private readonly adapters = new Map<string, LauncherWidgetAdapter>()
  private readonly adapterOrder: string[] = []
  private readonly settingsStore: LauncherWidgetSettingsStore
  private readonly localConfigStore: LauncherWidgetLocalConfigStore | null
  private readonly weatherService: WeatherService | null
  private readonly flightService: FlightService | null
  private readonly metricsSampler: HostMetricsSampler
  private readonly ownsMetricsSampler: boolean
  private readonly platform: LauncherWidgetPlatform
  private readonly getLocaleFn: () => string
  private readonly now: () => number

  private pushSink: LauncherWidgetPushSink | null
  private nativeVisible = false
  private rendererVisible = false
  private subscribedCardIds = new Set<string>()
  private pageIndices = new Map<string, number>()

  private readonly lastSnapshots = new Map<string, LauncherWidgetSnapshot>()
  private readonly cardTimers = new Map<string, CardTimerEntry>()
  private readonly cardReadEpochs = new Map<string, number>()
  private metricsLeaseRelease: (() => void) | null = null

  private generation = 0
  private layoutRevision = 0
  private visibilityEpoch = 0
  private lastMaskTitles: boolean | null = null
  private disposed = false

  constructor(deps: LauncherWidgetCoordinatorDeps) {
    this.settingsStore = deps.settingsStore
    this.localConfigStore = deps.localConfigStore ?? null
    this.weatherService = deps.weatherService ?? null
    this.flightService = deps.flightService ?? null
    this.metricsSampler = deps.metricsSampler ?? new HostMetricsSampler()
    this.ownsMetricsSampler = !deps.metricsSampler
    this.pushSink = deps.pushSink ?? null
    this.platform = resolvePlatform(deps.platform)
    this.getLocaleFn = deps.getLocale ?? getLocale
    this.now = deps.now ?? Date.now

    for (const adapter of deps.adapters) {
      this.registerAdapter(adapter)
    }
  }

  setPushSink(sink: LauncherWidgetPushSink | null): void {
    this.pushSink = sink
  }

  registerAdapter(adapter: LauncherWidgetAdapter): void {
    if (!this.adapters.has(adapter.widgetType)) {
      this.adapterOrder.push(adapter.widgetType)
    }
    this.adapters.set(adapter.widgetType, adapter)
  }

  getAdapter(widgetType: string): LauncherWidgetAdapter | undefined {
    return this.adapters.get(widgetType)
  }

  getPlatform(): LauncherWidgetPlatform {
    return this.platform
  }

  getGeneration(): number {
    return this.generation
  }

  getActiveTimerCount(): number {
    return this.cardTimers.size + this.metricsSampler.getActiveTimerCount()
  }

  getCachedSnapshot(cardId: string): LauncherWidgetSnapshot | undefined {
    return this.lastSnapshots.get(cardId)
  }

  isEffectiveActive(): boolean {
    if (this.disposed) return false
    if (!this.nativeVisible || !this.rendererVisible) return false
    if (!this.settingsStore.isEnabled()) return false
    const layout = this.readNormalizedLayout()
    if (layout.hidden) return false
    return this.resolveActiveCards(layout).length > 0
  }

  listCatalog(): LauncherWidgetCatalogItem[] {
    return this.adapterOrder
      .map((widgetType) => this.adapters.get(widgetType))
      .filter((adapter): adapter is LauncherWidgetAdapter => Boolean(adapter))
      .map((adapter) => adapter.getCatalogItem(this.platform))
  }

  /**
   * Reads device-local non-sync widget config (`weather` city/coords, `flight` number/feedUrl).
   */
  handleGetLocalConfig(): LauncherWidgetLocalConfig {
    if (!this.localConfigStore) {
      return { weather: null, flight: null }
    }
    return this.localConfigStore.read()
  }

  /**
   * Updates device-local non-sync widget config, invalidates affected weather/flight caches,
   * and triggers immediate snapshot refresh for active cards of the affected widget types.
   */
  async handleSetLocalConfig(
    request: LauncherWidgetSetLocalConfigRequest
  ): Promise<LauncherWidgetSetLocalConfigResponse> {
    if (!this.localConfigStore) {
      return {
        ok: false,
        config: { weather: null, flight: null },
        code: 'LOCAL_CONFIG_UNAVAILABLE',
        messageKey: 'corebox.widgets.feedback.actionFailed'
      }
    }

    const result = await this.localConfigStore.applyPatch(request)
    if (!result.ok) {
      return result
    }

    const affectedTypes = new Set<string>()
    if (request && typeof request === 'object') {
      if (Object.hasOwn(request, 'weather') && request.weather !== undefined) {
        this.weatherService?.invalidateCache()
        affectedTypes.add('weather')
      }
      if (Object.hasOwn(request, 'flight') && request.flight !== undefined) {
        this.flightService?.invalidateCache()
        affectedTypes.add('flight-tracker')
      }
    }

    if (affectedTypes.size > 0) {
      const layout = this.readNormalizedLayout()
      const affectedCardIds = new Set<string>()
      for (const card of layout.cards) {
        if (affectedTypes.has(card.widgetType)) {
          this.lastSnapshots.delete(card.id)
          affectedCardIds.add(card.id)
        }
      }
      if (affectedCardIds.size > 0 && this.isEffectiveActive()) {
        this.reconcilePolling(false, affectedCardIds)
      }
    }

    return result
  }

  /**
   * Searches cities via Open-Meteo geocoding (through WeatherService / NetworkService).
   */
  async handleSearchWeatherCities(
    request: LauncherWidgetSearchWeatherCitiesRequest
  ): Promise<LauncherWidgetSearchWeatherCitiesResponse> {
    if (!this.weatherService) {
      return {
        ok: false,
        items: [],
        code: 'WEATHER_SERVICE_UNAVAILABLE',
        messageKey: 'corebox.widgets.degraded.weatherSearchFailed'
      }
    }
    const query = typeof request?.query === 'string' ? request.query : ''
    return await this.weatherService.searchCities(query, {
      limit: request?.limit,
      locale: request?.locale || this.getLocaleFn()
    })
  }

  /**
   * Authoritative native CoreBox window show/hide hook.
   * Hiding CoreBox IMMEDIATELY suspends all timers & hardware sampling regardless of renderer state.
   */
  setNativeVisibility(visible: boolean): void {
    const next = Boolean(visible)
    if (this.nativeVisible === next) return
    this.nativeVisible = next
    this.visibilityEpoch += 1
    if (!next) {
      this.suspendAllPolling()
      return
    }
    this.reconcilePolling(true)
  }

  /**
   * Called when `appSetting` changes externally (e.g. toggling `betaFeatures.coreBoxWidgets` off).
   */
  handleSettingsChanged(): void {
    if (this.disposed) return
    if (!this.settingsStore.isEnabled()) {
      this.visibilityEpoch += 1
      this.suspendAllPolling()
      return
    }
    const layout = this.readNormalizedLayout()
    const nextMask = layout.maskTitles === true
    const forceRefreshIds = new Set<string>()
    if (this.lastMaskTitles !== null && this.lastMaskTitles !== nextMask) {
      for (const card of layout.cards) {
        if (this.adapters.get(card.widgetType)?.supportsPrivacyMask) {
          this.lastSnapshots.delete(card.id)
          forceRefreshIds.add(card.id)
        }
      }
    }
    this.lastMaskTitles = nextMask
    this.pruneSnapshotsForLayout(layout)
    this.reconcilePolling(false, forceRefreshIds.size > 0 ? forceRefreshIds : undefined)
  }

  /**
   * Handles `corebox:widgets:subscribe`. Updates renderer visibility & active card list, returns
   * instant in-memory cached snapshots to avoid flicker, and starts/stops polling cleanly.
   */
  handleSubscribe(request: LauncherWidgetSubscribeRequest): LauncherWidgetSubscribeResponse {
    const layout = this.readNormalizedLayout()
    const visible = request?.visible === true
    const incomingIds = Array.isArray(request?.activeCardIds)
      ? request.activeCardIds.filter(
          (id): id is string => typeof id === 'string' && id.trim().length > 0
        )
      : []

    this.rendererVisible = visible
    this.subscribedCardIds = new Set(incomingIds)

    const changedPageCards = new Set<string>()
    if (request?.pageIndices && typeof request.pageIndices === 'object') {
      for (const [cardId, rawPage] of Object.entries(request.pageIndices)) {
        if (typeof rawPage === 'number' && Number.isInteger(rawPage) && rawPage >= 0) {
          const prev = this.pageIndices.get(cardId)
          if (prev !== rawPage) {
            this.pageIndices.set(cardId, rawPage)
            changedPageCards.add(cardId)
          }
        }
      }
    }

    this.visibilityEpoch += 1

    if (!visible || !this.nativeVisible || !this.settingsStore.isEnabled() || layout.hidden) {
      this.suspendAllPolling()
    } else {
      this.reconcilePolling(true, changedPageCards)
    }

    const snapshots: Record<string, LauncherWidgetSnapshot> = {}
    const activeCards = this.resolveActiveCards(layout)
    const maskTitles = layout.maskTitles === true
    this.lastMaskTitles = maskTitles
    for (const card of activeCards) {
      const cached = this.lastSnapshots.get(card.id)
      if (!cached || cached.widgetType !== card.widgetType) continue
      if (
        maskTitles &&
        this.adapters.get(card.widgetType)?.supportsPrivacyMask &&
        cached.masked !== true
      ) {
        this.lastSnapshots.delete(card.id)
        continue
      }
      snapshots[card.id] = cached
    }

    return {
      snapshots,
      generation: this.generation,
      layout
    }
  }

  async handleInvokeAction(
    request: LauncherWidgetInvokeActionRequest
  ): Promise<LauncherWidgetActionResult> {
    if (this.disposed) {
      return {
        ok: false,
        code: 'COORDINATOR_DISPOSED',
        messageKey: 'corebox.widgets.feedback.actionUnavailable'
      }
    }

    if (!this.settingsStore.isEnabled()) {
      return {
        ok: false,
        code: 'FEATURE_DISABLED',
        messageKey: 'corebox.widgets.feedback.actionUnavailable'
      }
    }

    const cardId = typeof request?.cardId === 'string' ? request.cardId.trim() : ''
    const actionId = typeof request?.actionId === 'string' ? request.actionId.trim() : ''
    if (!cardId || !actionId) {
      return {
        ok: false,
        code: 'INVALID_ACTION_REQUEST',
        messageKey: 'corebox.widgets.feedback.actionUnavailable'
      }
    }

    const layout = this.readNormalizedLayout()
    const card = layout.cards.find((item) => item.id === cardId)
    if (!card) {
      return {
        ok: false,
        code: 'CARD_NOT_FOUND',
        messageKey: 'corebox.widgets.feedback.actionUnavailable'
      }
    }

    const adapter = this.adapters.get(card.widgetType)
    if (!adapter) {
      return {
        ok: false,
        code: 'ADAPTER_NOT_FOUND',
        messageKey: 'corebox.widgets.feedback.actionUnavailable'
      }
    }

    if (
      typeof request.pageIndex === 'number' &&
      Number.isInteger(request.pageIndex) &&
      request.pageIndex >= 0
    ) {
      this.pageIndices.set(card.id, request.pageIndex)
    }

    const ctx = this.buildRuntimeContext(card, layout)
    let result: LauncherWidgetActionResult
    try {
      result = await adapter.invokeAction(ctx, actionId, request.payload)
    } catch (error) {
      coordLog.warn('Launcher widget invokeAction failed', {
        meta: { cardId: card.id, widgetType: card.widgetType, actionId },
        error
      })
      return {
        ok: false,
        code: 'ADAPTER_ACTION_ERROR',
        messageKey: 'corebox.widgets.feedback.actionFailed'
      }
    }

    if (result.snapshot) {
      const validated = this.validateOrDegradeSnapshot(card, result.snapshot)
      this.cacheAndPushSnapshot(card.id, validated)
      return { ...result, snapshot: validated }
    }

    if (result.ok && this.isEffectiveActive()) {
      const refreshed = await this.refreshCard(card, layout)
      if (refreshed) {
        return { ...result, snapshot: refreshed }
      }
    }

    return result
  }

  handleUpdateLayout(
    request: LauncherWidgetUpdateLayoutRequest
  ): LauncherWidgetUpdateLayoutResponse {
    const current = this.readNormalizedLayout()
    const catalog = this.buildConstraintsLookup()

    if (!request || typeof request !== 'object' || typeof request.op !== 'string') {
      return {
        ok: false,
        layout: current,
        reasonCode: 'INVALID_SETTINGS',
        messageKey: 'corebox.widgets.feedback.actionFailed'
      }
    }

    let nextLayout: CoreBoxWidgetsSetting
    const cardsToInvalidate = new Set<string>()
    const timersToClear = new Set<string>()
    const stateToDelete = new Set<string>()
    let invalidatePrivacyCards = false

    switch (request.op) {
      case 'add': {
        const existingIds = new Set(current.cards.map((c) => c.id))
        const id =
          typeof request.id === 'string' && request.id.trim()
            ? request.id.trim()
            : createUniqueCardId(request.widgetType, existingIds)
        const settings =
          request.settings !== undefined
            ? normalizeLauncherWidgetCardSettings(request.settings)
            : undefined
        const mutation = addWidgetCard(
          current.cards,
          {
            id,
            source: request.source === 'plugin' ? 'plugin' : 'builtin',
            widgetType: request.widgetType,
            ...(request.span !== undefined ? { span: request.span } : {}),
            ...(settings ? { settings } : {})
          },
          catalog
        )
        if (!mutation.ok) {
          return {
            ok: false,
            layout: current,
            reasonCode: mutation.reasonCode,
            messageKey: mutation.messageKey
          }
        }
        nextLayout = { ...current, cards: mutation.cards }
        cardsToInvalidate.add(id)
        break
      }

      case 'replace': {
        const existingIds = new Set(current.cards.map((c) => c.id))
        const id =
          typeof request.id === 'string' && request.id.trim()
            ? request.id.trim()
            : createUniqueCardId(request.widgetType, existingIds)
        const settings =
          request.settings !== undefined
            ? normalizeLauncherWidgetCardSettings(request.settings)
            : undefined
        const mutation = replaceWidgetCard(
          current.cards,
          request.targetCardId,
          {
            id,
            source: request.source === 'plugin' ? 'plugin' : 'builtin',
            widgetType: request.widgetType,
            ...(request.span !== undefined ? { span: request.span } : {}),
            ...(settings ? { settings } : {})
          },
          catalog
        )
        if (!mutation.ok) {
          return {
            ok: false,
            layout: current,
            reasonCode: mutation.reasonCode,
            messageKey: mutation.messageKey
          }
        }
        timersToClear.add(request.targetCardId)
        if (id !== request.targetCardId) {
          timersToClear.add(id)
        }
        stateToDelete.add(request.targetCardId)
        nextLayout = { ...current, cards: mutation.cards }
        cardsToInvalidate.add(id)
        break
      }

      case 'remove': {
        const mutation = removeWidgetCard(current.cards, request.cardId, catalog)
        if (!mutation.ok) {
          return {
            ok: false,
            layout: current,
            reasonCode: mutation.reasonCode,
            messageKey: mutation.messageKey
          }
        }
        timersToClear.add(request.cardId)
        stateToDelete.add(request.cardId)
        nextLayout = { ...current, cards: mutation.cards }
        break
      }

      case 'resize': {
        const mutation = resizeWidgetCard(current.cards, request.cardId, request.delta, catalog)
        if (!mutation.ok) {
          return {
            ok: false,
            layout: current,
            reasonCode: mutation.reasonCode,
            messageKey: mutation.messageKey
          }
        }
        nextLayout = { ...current, cards: mutation.cards }
        break
      }

      case 'reorder': {
        const target = request.cardId ?? request.fromIndex ?? -1
        const mutation = reorderWidgetCards(current.cards, target, request.toIndex, catalog)
        if (!mutation.ok) {
          return {
            ok: false,
            layout: current,
            reasonCode: mutation.reasonCode,
            messageKey: mutation.messageKey
          }
        }
        nextLayout = { ...current, cards: mutation.cards }
        break
      }

      case 'set-hidden': {
        nextLayout = { ...current, hidden: Boolean(request.hidden) }
        break
      }

      case 'set-mask-titles': {
        const nextMask = Boolean(request.maskTitles)
        if (nextMask !== current.maskTitles) {
          invalidatePrivacyCards = true
        }
        nextLayout = { ...current, maskTitles: nextMask }
        break
      }

      case 'update-card-settings': {
        const idx = current.cards.findIndex((c) => c.id === request.cardId)
        if (idx === -1) {
          return {
            ok: false,
            layout: current,
            reasonCode: 'CARD_NOT_FOUND',
            messageKey: 'corebox.widgets.feedback.actionFailed'
          }
        }
        const isEmptyObj =
          request.settings &&
          typeof request.settings === 'object' &&
          !Array.isArray(request.settings) &&
          Object.keys(request.settings).length === 0
        const sanitized = isEmptyObj
          ? undefined
          : normalizeLauncherWidgetCardSettings(request.settings)
        if (!isEmptyObj && !sanitized) {
          return {
            ok: false,
            layout: current,
            reasonCode: 'INVALID_SETTINGS',
            messageKey: 'corebox.widgets.feedback.actionFailed'
          }
        }
        const updatedCards = current.cards.map((card, cardIdx) => {
          if (cardIdx !== idx) return card
          const copy: LauncherWidgetCardConfig = {
            id: card.id,
            source: card.source,
            widgetType: card.widgetType,
            span: card.span,
            ...(sanitized ? { settings: sanitized } : {})
          }
          return copy
        })
        nextLayout = { ...current, cards: updatedCards }
        cardsToInvalidate.add(request.cardId)
        break
      }

      default:
        return {
          ok: false,
          layout: current,
          reasonCode: 'INVALID_SETTINGS',
          messageKey: 'corebox.widgets.feedback.actionFailed'
        }
    }

    const normalized = normalizeCoreBoxWidgetsSetting(nextLayout, catalog)
    if (!this.persistLayout(normalized)) {
      return {
        ok: false,
        layout: current,
        reasonCode: 'STORAGE_WRITE_FAILED',
        messageKey: 'corebox.widgets.feedback.actionFailed'
      }
    }

    for (const timerId of timersToClear) {
      this.clearCardTimer(timerId)
    }
    for (const deletedId of stateToDelete) {
      this.lastSnapshots.delete(deletedId)
      this.pageIndices.delete(deletedId)
    }
    for (const cardId of cardsToInvalidate) {
      this.lastSnapshots.delete(cardId)
    }
    if (invalidatePrivacyCards) {
      for (const card of normalized.cards) {
        if (this.adapters.get(card.widgetType)?.supportsPrivacyMask) {
          this.lastSnapshots.delete(card.id)
          cardsToInvalidate.add(card.id)
        }
      }
    }
    this.lastMaskTitles = normalized.maskTitles === true
    this.pruneSnapshotsForLayout(normalized)

    this.layoutRevision += 1
    this.pushSink?.pushLayoutChanged({
      layout: normalized,
      revision: this.layoutRevision
    })

    if (normalized.hidden || normalized.cards.length === 0) {
      this.visibilityEpoch += 1
      this.suspendAllPolling()
    } else {
      this.reconcilePolling(false, cardsToInvalidate)
    }

    return {
      ok: true,
      layout: normalized
    }
  }

  /**
   * Convenience helper used by MetaDrawer / tests to move a card by 1 slot.
   */
  moveCard(cardId: string, direction: 'left' | 'right'): LauncherWidgetUpdateLayoutResponse {
    const current = this.readNormalizedLayout()
    const catalog = this.buildConstraintsLookup()
    const mutation = moveWidgetCard(current.cards, cardId, direction, catalog)
    if (!mutation.ok) {
      return {
        ok: false,
        layout: current,
        reasonCode: mutation.reasonCode,
        messageKey: mutation.messageKey
      }
    }
    const normalized = normalizeCoreBoxWidgetsSetting(
      { ...current, cards: mutation.cards },
      catalog
    )
    if (!this.persistLayout(normalized)) {
      return {
        ok: false,
        layout: current,
        reasonCode: 'STORAGE_WRITE_FAILED',
        messageKey: 'corebox.widgets.feedback.actionFailed'
      }
    }
    this.layoutRevision += 1
    this.pushSink?.pushLayoutChanged({ layout: normalized, revision: this.layoutRevision })
    return { ok: true, layout: normalized }
  }

  private persistLayout(nextLayout: CoreBoxWidgetsSetting): boolean {
    try {
      return this.settingsStore.writeLayout(nextLayout) === true
    } catch (error) {
      coordLog.warn('Launcher widget layout writeLayout threw', { error })
      return false
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.visibilityEpoch += 1
    this.suspendAllPolling()
    this.lastSnapshots.clear()
    this.subscribedCardIds.clear()
    this.pageIndices.clear()

    if (this.ownsMetricsSampler) {
      this.metricsSampler.dispose()
    }

    const adapters = Array.from(this.adapters.values())
    await Promise.allSettled(adapters.map((adapter) => adapter.dispose()))
  }

  private readNormalizedLayout(): CoreBoxWidgetsSetting {
    return normalizeCoreBoxWidgetsSetting(
      this.settingsStore.readLayout(),
      this.buildConstraintsLookup()
    )
  }

  private buildConstraintsLookup(): Map<string, LauncherWidgetAdapter> {
    return this.adapters
  }

  private resolveActiveCards(layout: CoreBoxWidgetsSetting): LauncherWidgetCardConfig[] {
    if (this.subscribedCardIds.size === 0) return []
    return layout.cards.filter((card) => this.subscribedCardIds.has(card.id))
  }

  private pruneSnapshotsForLayout(layout: CoreBoxWidgetsSetting): void {
    const validIds = new Set(layout.cards.map((c) => c.id))
    for (const cardId of Array.from(this.lastSnapshots.keys())) {
      if (!validIds.has(cardId)) {
        this.lastSnapshots.delete(cardId)
      }
    }
  }

  private clearCardTimer(cardId: string): void {
    const existing = this.cardTimers.get(cardId)
    if (!existing) return
    clearInterval(existing.timer)
    this.cardTimers.delete(cardId)
  }

  private suspendAllPolling(): void {
    for (const entry of this.cardTimers.values()) {
      clearInterval(entry.timer)
    }
    this.cardTimers.clear()

    if (this.metricsLeaseRelease) {
      this.metricsLeaseRelease()
      this.metricsLeaseRelease = null
    }
  }

  private reconcilePolling(refreshAll: boolean, forceRefreshIds?: ReadonlySet<string>): void {
    if (this.disposed) {
      this.suspendAllPolling()
      return
    }
    if (!this.nativeVisible || !this.rendererVisible || !this.settingsStore.isEnabled()) {
      this.suspendAllPolling()
      return
    }

    const layout = this.readNormalizedLayout()
    if (layout.hidden) {
      this.suspendAllPolling()
      return
    }

    const activeCards = this.resolveActiveCards(layout)
    if (activeCards.length === 0) {
      this.suspendAllPolling()
      return
    }

    const activeCardIdSet = new Set(activeCards.map((c) => c.id))

    // Tear down timers for cards no longer active
    for (const cardId of Array.from(this.cardTimers.keys())) {
      if (!activeCardIdSet.has(cardId)) {
        this.clearCardTimer(cardId)
      }
    }

    // Shared HostMetricsSampler ref-count lease (1 shared 1Hz timer for all active hardware cards)
    const hasHardwareCard = activeCards.some((card) =>
      HARDWARE_METRICS_WIDGET_TYPES.has(card.widgetType)
    )
    if (hasHardwareCard && !this.metricsLeaseRelease) {
      this.metricsLeaseRelease = this.metricsSampler.acquire(() => {
        if (!this.isEffectiveActive()) return
        const latestLayout = this.readNormalizedLayout()
        for (const card of this.resolveActiveCards(latestLayout)) {
          if (HARDWARE_METRICS_WIDGET_TYPES.has(card.widgetType)) {
            void this.refreshCard(card, latestLayout)
          }
        }
      })
    } else if (!hasHardwareCard && this.metricsLeaseRelease) {
      this.metricsLeaseRelease()
      this.metricsLeaseRelease = null
    }

    // Per-card timers for non-hardware cards with refreshIntervalMs > 0
    for (const card of activeCards) {
      const adapter = this.adapters.get(card.widgetType)
      const isHardware = HARDWARE_METRICS_WIDGET_TYPES.has(card.widgetType)
      const intervalMs = adapter?.refreshIntervalMs ?? 0
      const existingTimer = this.cardTimers.get(card.id)

      if (isHardware || intervalMs <= 0) {
        if (existingTimer) {
          this.clearCardTimer(card.id)
        }
      } else if (
        !existingTimer ||
        existingTimer.widgetType !== card.widgetType ||
        existingTimer.intervalMs !== intervalMs
      ) {
        if (existingTimer) {
          this.clearCardTimer(card.id)
        }
        const scheduledWidgetType = card.widgetType
        const timer = setInterval(() => {
          if (!this.isEffectiveActive()) {
            this.suspendAllPolling()
            return
          }
          const latestLayout = this.readNormalizedLayout()
          const latestCard = latestLayout.cards.find((item) => item.id === card.id)
          if (
            !latestCard ||
            latestCard.widgetType !== scheduledWidgetType ||
            !this.subscribedCardIds.has(latestCard.id)
          ) {
            this.clearCardTimer(card.id)
            return
          }
          void this.refreshCard(latestCard, latestLayout)
        }, intervalMs)
        timer.unref?.()
        this.cardTimers.set(card.id, {
          timer,
          widgetType: scheduledWidgetType,
          intervalMs
        })
      }

      const shouldRefreshNow =
        refreshAll || forceRefreshIds?.has(card.id) || !this.lastSnapshots.has(card.id)
      if (shouldRefreshNow) {
        void this.refreshCard(card, layout)
      }
    }
  }

  private buildRuntimeContext(
    card: LauncherWidgetCardConfig,
    layout: CoreBoxWidgetsSetting
  ): LauncherWidgetRuntimeContext {
    return {
      cardId: card.id,
      widgetType: card.widgetType,
      span: card.span,
      density: getDensityTierForSpan(card.span),
      pageIndex: this.pageIndices.get(card.id) ?? 0,
      maskTitles: layout.maskTitles === true,
      settings: card.settings ? { ...card.settings } : {},
      platform: this.platform,
      locale: this.getLocaleFn()
    }
  }

  private async refreshCard(
    card: LauncherWidgetCardConfig,
    layout: CoreBoxWidgetsSetting
  ): Promise<LauncherWidgetSnapshot | null> {
    if (this.disposed) return null
    const captureVisibilityEpoch = this.visibilityEpoch
    const nextCardEpoch = (this.cardReadEpochs.get(card.id) ?? 0) + 1
    this.cardReadEpochs.set(card.id, nextCardEpoch)

    const adapter = this.adapters.get(card.widgetType)
    let snapshot: LauncherWidgetSnapshot
    if (!adapter) {
      snapshot = createStatusWidgetSnapshot({
        cardId: card.id,
        widgetType: card.widgetType,
        source: card.source,
        status: 'unavailable',
        reasonCode: 'UNKNOWN_WIDGET_TYPE',
        reasonMessageKey: 'corebox.widgets.unknownWidget',
        updatedAt: this.now()
      })
    } else {
      const ctx = this.buildRuntimeContext(card, layout)
      try {
        const raw = await adapter.readSnapshot(ctx)
        snapshot = this.validateOrDegradeSnapshot(card, raw)
      } catch (error) {
        coordLog.warn('Launcher widget adapter readSnapshot threw', {
          meta: { cardId: card.id, widgetType: card.widgetType },
          error
        })
        snapshot = createStatusWidgetSnapshot({
          cardId: card.id,
          widgetType: card.widgetType,
          source: card.source,
          status: 'degraded',
          reasonCode: 'ADAPTER_READ_FAILED',
          reasonMessageKey: 'corebox.widgets.degraded.adapterError',
          updatedAt: this.now()
        })
      }
    }

    // Drop stale result if visibility changed, card had a newer read, or coordinator disposed.
    if (
      this.disposed ||
      this.visibilityEpoch !== captureVisibilityEpoch ||
      this.cardReadEpochs.get(card.id) !== nextCardEpoch
    ) {
      return null
    }

    this.cacheAndPushSnapshot(card.id, snapshot)
    return snapshot
  }

  private validateOrDegradeSnapshot(
    card: LauncherWidgetCardConfig,
    raw: LauncherWidgetSnapshot
  ): LauncherWidgetSnapshot {
    const validated = validateLauncherWidgetSnapshot(raw)
    if (validated.ok) {
      return validated.snapshot
    }
    coordLog.warn('Launcher widget adapter emitted invalid snapshot', {
      meta: {
        cardId: card.id,
        widgetType: card.widgetType,
        reason: validated.reason
      }
    })
    return createStatusWidgetSnapshot({
      cardId: card.id,
      widgetType: card.widgetType,
      source: card.source,
      status: 'degraded',
      reasonCode: 'ADAPTER_INVALID_SNAPSHOT',
      reasonMessageKey: 'corebox.widgets.degraded.adapterError',
      updatedAt: this.now()
    })
  }

  private cacheAndPushSnapshot(cardId: string, snapshot: LauncherWidgetSnapshot): void {
    this.lastSnapshots.set(cardId, snapshot)
    this.generation += 1
    this.pushSink?.pushSnapshot({
      generation: this.generation,
      cardId,
      snapshot
    })
  }
}
