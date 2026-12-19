/**
 * @fileoverview Typed TuffTransport domain SDK for CoreBox Launcher Widgets.
 * @module @talex-touch/utils/transport/sdk/domains/launcher-widgets
 *
 * Host control plane events (`corebox:widgets:*`) are strictly host-owned (`assertHostOwned` in main).
 * Plugin declarative widget events (`plugin:launcher-widgets:*`) are verified & fail-closed in main.
 */

import type {
  CoreBoxWidgetsSetting,
  LauncherWidgetActionDescriptor,
  LauncherWidgetActionResult,
  LauncherWidgetCatalogItem,
  LauncherWidgetCategory,
  LauncherWidgetDeclarativeBody,
  LauncherWidgetFlightLocalConfig,
  LauncherWidgetLayoutReasonCode,
  LauncherWidgetLocalConfig,
  LauncherWidgetPrimaryAction,
  LauncherWidgetResizeDelta,
  LauncherWidgetSnapshot,
  LauncherWidgetSource,
  LauncherWidgetSpan,
  LauncherWidgetStatus,
  LauncherWidgetWeatherCityOption,
  LauncherWidgetWeatherLocation,
} from '../../../core-box/launcher-widgets'
import type { ITuffTransport } from '../../types'
import { defineEvent } from '../../event/builder'

export {
  normalizeFlightFeedUrl,
  normalizeFlightNumber,
  normalizeLauncherWidgetLocalConfig,
  normalizeWeatherLocation,
} from '../../../core-box/launcher-widgets'

export type {
  BuiltinLauncherWidgetType,
  CoreBoxWidgetsSetting,
  DensityTier,
  LauncherWidgetActionDescriptor,
  LauncherWidgetActionResult,
  LauncherWidgetAvailability,
  LauncherWidgetBodyKind,
  LauncherWidgetCardConfig,
  LauncherWidgetCatalogItem,
  LauncherWidgetCategory,
  LauncherWidgetDeclarativeBody,
  LauncherWidgetDensityTier,
  LauncherWidgetFlightLocalConfig,
  LauncherWidgetLayoutConstraints,
  LauncherWidgetLayoutReasonCode,
  LauncherWidgetLocalConfig,
  LauncherWidgetPhase,
  LauncherWidgetPlatform,
  LauncherWidgetPrimaryAction,
  LauncherWidgetResizeDelta,
  LauncherWidgetSnapshot,
  LauncherWidgetSource,
  LauncherWidgetSpan,
  LauncherWidgetStatus,
  LauncherWidgetTone,
  LauncherWidgetWeatherCityOption,
  LauncherWidgetWeatherLocation,
} from '../../../core-box/launcher-widgets'

// ==================== Host Control Plane Payloads ====================

export interface LauncherWidgetSubscribeRequest {
  visible: boolean
  activeCardIds: string[]
  /** Optional current 0-based page index per card ID. */
  pageIndices?: Record<string, number>
}

export interface LauncherWidgetSubscribeResponse {
  snapshots: Record<string, LauncherWidgetSnapshot>
  generation: number
  layout?: CoreBoxWidgetsSetting
}

export interface LauncherWidgetSnapshotPushPayload {
  generation: number
  cardId: string
  snapshot: LauncherWidgetSnapshot
}

export interface LauncherWidgetLayoutChangedPayload {
  layout: CoreBoxWidgetsSetting
  revision: number
}

export interface LauncherWidgetInvokeActionRequest {
  cardId: string
  actionId: string
  payload?: Record<string, unknown>
  pageIndex?: number
}

export type LauncherWidgetUpdateLayoutRequest
  = | {
    op: 'add'
    widgetType: string
    source?: LauncherWidgetSource
    id?: string
    span?: LauncherWidgetSpan
    settings?: Record<string, unknown>
  }
  | {
    op: 'replace'
    targetCardId: string
    widgetType: string
    source?: LauncherWidgetSource
    id?: string
    span?: LauncherWidgetSpan
    settings?: Record<string, unknown>
  }
  | {
    op: 'remove'
    cardId: string
  }
  | {
    op: 'resize'
    cardId: string
    delta: LauncherWidgetResizeDelta
  }
  | {
    op: 'reorder'
    cardId?: string
    fromIndex?: number
    toIndex: number
  }
  | {
      op: 'set-hidden'
      hidden: boolean
    }
    | {
      op: 'set-mask-titles'
      maskTitles: boolean
    }
    | {
      op: 'update-card-settings'
      cardId: string
      settings: Record<string, unknown>
    }

export interface LauncherWidgetUpdateLayoutResponse {
  ok: boolean
  layout: CoreBoxWidgetsSetting
  reasonCode?: LauncherWidgetLayoutReasonCode
  messageKey?: string
}

export interface LauncherWidgetSetLocalConfigRequest {
  /** Omit to preserve existing weather config; pass `null` to clear; pass location object to set. */
  weather?: LauncherWidgetWeatherLocation | null
  /** Omit to preserve existing flight config; pass `null` to clear; pass flight entry to set. */
  flight?: LauncherWidgetFlightLocalConfig | null
}

export interface LauncherWidgetSetLocalConfigResponse {
  ok: boolean
  config: LauncherWidgetLocalConfig
  code?: string
  messageKey?: string
}

export interface LauncherWidgetSearchWeatherCitiesRequest {
  query: string
  limit?: number
  locale?: string
}

export interface LauncherWidgetSearchWeatherCitiesResponse {
  ok: boolean
  items: LauncherWidgetWeatherCityOption[]
  code?: string
  messageKey?: string
}

// ==================== Plugin Declarative Widget Payloads ====================

export interface PluginLauncherWidgetRegisterRequest {
  widgetId: string
  title: string
  description?: string
  icon: string
  category?: LauncherWidgetCategory
  minSpan?: LauncherWidgetSpan
  defaultSpan?: LauncherWidgetSpan
  maxSpan?: LauncherWidgetSpan
  allowedSpans?: readonly LauncherWidgetSpan[]
  supportsPaging?: boolean
  supportsPrivacyMask?: boolean
  configurable?: boolean
  refreshIntervalMs?: number
  previewBody?: LauncherWidgetDeclarativeBody
  _sdkapi?: number
}

export interface PluginLauncherWidgetUnregisterRequest {
  widgetId: string
  _sdkapi?: number
}

export interface PluginLauncherWidgetPushSnapshotRequest {
  widgetId: string
  cardId?: string
  status: LauncherWidgetStatus
  body: LauncherWidgetDeclarativeBody
  reasonCode?: string
  reasonMessageKey?: string
  title?: string
  icon?: string
  pageIndex?: number
  pageCount?: number
  masked?: boolean
  primaryAction?: LauncherWidgetPrimaryAction
  actions?: LauncherWidgetActionDescriptor[]
  data?: Record<string, unknown>
  updatedAt?: number
  _sdkapi?: number
}

export interface PluginLauncherWidgetOperationResult {
  ok: boolean
  code?: string
  reason?: string
}

export interface PluginLauncherWidgetActionPayload {
  widgetId: string
  cardId: string
  actionId: string
  payload?: Record<string, unknown>
  pageIndex?: number
}

export interface PluginLauncherWidgetVisibilityPayload {
  widgetId: string
  cardId: string
  visible: boolean
  span: LauncherWidgetSpan
  pageIndex: number
  maskTitles: boolean
}

// ==================== Typed Event Definitions ====================

const hostWidgetsApi = defineEvent('corebox').module('widgets')

/**
 * Host-only CoreBox Launcher Widgets control plane (`corebox:widgets:*`).
 *
 * Every handler registered in main MUST enforce `assertHostOwned(context)`.
 */
export const LauncherWidgetEvents = {
  listCatalog: hostWidgetsApi
    .event('list-catalog')
    .define<void, LauncherWidgetCatalogItem[]>(),
  subscribe: hostWidgetsApi
    .event('subscribe')
    .define<LauncherWidgetSubscribeRequest, LauncherWidgetSubscribeResponse>(),
  snapshotPush: hostWidgetsApi
    .event('snapshot-push')
    .define<LauncherWidgetSnapshotPushPayload, void>(),
  layoutChanged: hostWidgetsApi
    .event('layout-changed')
    .define<LauncherWidgetLayoutChangedPayload, void>(),
  invokeAction: hostWidgetsApi
    .event('invoke-action')
    .define<LauncherWidgetInvokeActionRequest, LauncherWidgetActionResult>(),
  updateLayout: hostWidgetsApi
    .event('update-layout')
    .define<LauncherWidgetUpdateLayoutRequest, LauncherWidgetUpdateLayoutResponse>(),
  getLocalConfig: hostWidgetsApi
    .event('get-local-config')
    .define<void, LauncherWidgetLocalConfig>(),
  setLocalConfig: hostWidgetsApi
    .event('set-local-config')
    .define<LauncherWidgetSetLocalConfigRequest, LauncherWidgetSetLocalConfigResponse>(),
  searchWeatherCities: hostWidgetsApi
    .event('search-weather-cities')
    .define<LauncherWidgetSearchWeatherCitiesRequest, LauncherWidgetSearchWeatherCitiesResponse>(),
} as const

const pluginWidgetsApi = defineEvent('plugin').module('launcher-widgets')

/**
 * Plugin-facing declarative Launcher Widgets events (`plugin:launcher-widgets:*`).
 */
export const PluginLauncherWidgetEvents = {
  register: pluginWidgetsApi
    .event('register')
    .define<PluginLauncherWidgetRegisterRequest, PluginLauncherWidgetOperationResult>(),
  unregister: pluginWidgetsApi
    .event('unregister')
    .define<PluginLauncherWidgetUnregisterRequest, PluginLauncherWidgetOperationResult>(),
  pushSnapshot: pluginWidgetsApi
    .event('push-snapshot')
    .define<PluginLauncherWidgetPushSnapshotRequest, PluginLauncherWidgetOperationResult>(),
  actionRequested: pluginWidgetsApi
    .event('action-requested')
    .define<PluginLauncherWidgetActionPayload, LauncherWidgetActionResult>(),
  visibilityChanged: pluginWidgetsApi
    .event('visibility-changed')
    .define<PluginLauncherWidgetVisibilityPayload, void>(),
} as const

// ==================== Client SDK Facade ====================

export interface LauncherWidgetsSdk {
  listCatalog: () => Promise<LauncherWidgetCatalogItem[]>
  subscribe: (request: LauncherWidgetSubscribeRequest) => Promise<LauncherWidgetSubscribeResponse>
  invokeAction: (request: LauncherWidgetInvokeActionRequest) => Promise<LauncherWidgetActionResult>
  updateLayout: (request: LauncherWidgetUpdateLayoutRequest) => Promise<LauncherWidgetUpdateLayoutResponse>
  getLocalConfig: () => Promise<LauncherWidgetLocalConfig>
  setLocalConfig: (request: LauncherWidgetSetLocalConfigRequest) => Promise<LauncherWidgetSetLocalConfigResponse>
  searchWeatherCities: (
    request: LauncherWidgetSearchWeatherCitiesRequest,
  ) => Promise<LauncherWidgetSearchWeatherCitiesResponse>
  onSnapshotPush: (listener: (payload: LauncherWidgetSnapshotPushPayload) => void) => () => void
  onLayoutChanged: (listener: (payload: LauncherWidgetLayoutChangedPayload) => void) => () => void
}

export function createLauncherWidgetsSdk(
  transport: Pick<ITuffTransport, 'send' | 'on'>,
): LauncherWidgetsSdk {
  return {
    listCatalog: () => transport.send(LauncherWidgetEvents.listCatalog),
    subscribe: request => transport.send(LauncherWidgetEvents.subscribe, request),
    invokeAction: request => transport.send(LauncherWidgetEvents.invokeAction, request),
    updateLayout: request => transport.send(LauncherWidgetEvents.updateLayout, request),
    getLocalConfig: () => transport.send(LauncherWidgetEvents.getLocalConfig),
    setLocalConfig: request => transport.send(LauncherWidgetEvents.setLocalConfig, request),
    searchWeatherCities: request => transport.send(LauncherWidgetEvents.searchWeatherCities, request),
    onSnapshotPush: listener => transport.on(LauncherWidgetEvents.snapshotPush, listener),
    onLayoutChanged: listener => transport.on(LauncherWidgetEvents.layoutChanged, listener),
  }
}
