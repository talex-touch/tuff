/**
 * @fileoverview Canonical shared data model for CoreBox Launcher Widgets.
 * Shared across built-in host widgets, CoreBox renderer UI, Settings Gallery, and Phase 3 plugins.
 */

import type { LauncherWidgetDeclarativeBody } from './body-schema'

export const LAUNCHER_WIDGET_TOTAL_COLUMNS = 12 as const
export const LAUNCHER_WIDGET_MAX_CARDS = 4 as const
export const LAUNCHER_WIDGET_CARD_HEIGHT = 76 as const
export const LAUNCHER_WIDGET_ROW_PADDING_Y = 8 as const
export const LAUNCHER_WIDGET_ROW_HEIGHT = 92 as const

export const LAUNCHER_WIDGET_MAX_ACTIONS = 16 as const
export const LAUNCHER_WIDGET_MIN_PLUGIN_REFRESH_MS = 5000 as const

export const LAUNCHER_WIDGET_SPANS = [3, 4, 6, 9, 12] as const
export type LauncherWidgetSpan = (typeof LAUNCHER_WIDGET_SPANS)[number]

export const LAUNCHER_WIDGET_DENSITY_TIERS = [
  'compact',
  'medium',
  'wide',
  'hero',
  'full',
] as const
export type LauncherWidgetDensityTier = (typeof LAUNCHER_WIDGET_DENSITY_TIERS)[number]
export type DensityTier = LauncherWidgetDensityTier

export const BUILTIN_LAUNCHER_WIDGET_TYPES = [
  'world-clocks',
  'cpu-usage',
  'memory-usage',
  'network-speed',
  'quick-ops-sessions',
  'floating-notes',
  'ai-sessions',
  'ai-usage',
  'agenda',
  'now-playing',
  'weather',
  'flight-tracker',
] as const
export type BuiltinLauncherWidgetType = (typeof BUILTIN_LAUNCHER_WIDGET_TYPES)[number]

export const LAUNCHER_WIDGET_SOURCES = ['builtin', 'plugin'] as const
export type LauncherWidgetSource = (typeof LAUNCHER_WIDGET_SOURCES)[number]

export const LAUNCHER_WIDGET_CATEGORIES = [
  'time',
  'system',
  'productivity',
  'ai',
  'media',
  'network',
  'plugin',
] as const
export type LauncherWidgetCategory = (typeof LAUNCHER_WIDGET_CATEGORIES)[number]

export const LAUNCHER_WIDGET_STATUSES = [
  'ready',
  'loading',
  'empty',
  'degraded',
  'unavailable',
  'permission-required',
] as const
export type LauncherWidgetStatus = (typeof LAUNCHER_WIDGET_STATUSES)[number]

export const LAUNCHER_WIDGET_AVAILABILITIES = [
  'available',
  'degraded',
  'unsupported',
] as const
export type LauncherWidgetAvailability = (typeof LAUNCHER_WIDGET_AVAILABILITIES)[number]

export const LAUNCHER_WIDGET_PLATFORMS = ['darwin', 'win32', 'linux'] as const
export type LauncherWidgetPlatform = (typeof LAUNCHER_WIDGET_PLATFORMS)[number]

export type LauncherWidgetPhase = 'phase1' | 'phase2' | 'plugin'

export type LauncherWidgetResizeDelta = 'widen' | 'shrink'

export type LauncherWidgetLayoutReasonCode
  = | 'ROW_FULL'
    | 'AT_MAX_SPAN'
    | 'AT_MIN_SPAN'
    | 'NO_EXPANDABLE_SIBLING'
    | 'MAX_CARDS_REACHED'
    | 'CARD_NOT_FOUND'
    | 'DUPLICATE_CARD_ID'
    | 'AT_BOUNDARY'
    | 'INVALID_SETTINGS'
    | 'STORAGE_WRITE_FAILED'

const SPAN_SET = new Set<number>(LAUNCHER_WIDGET_SPANS)
const BUILTIN_TYPE_SET = new Set<string>(BUILTIN_LAUNCHER_WIDGET_TYPES)
const STATUS_SET = new Set<string>(LAUNCHER_WIDGET_STATUSES)
const PLATFORM_SET = new Set<string>(LAUNCHER_WIDGET_PLATFORMS)
const CATEGORY_SET = new Set<string>(LAUNCHER_WIDGET_CATEGORIES)

export function isLauncherWidgetSpan(value: unknown): value is LauncherWidgetSpan {
  return typeof value === 'number' && Number.isInteger(value) && SPAN_SET.has(value)
}

export function isBuiltinLauncherWidgetType(value: unknown): value is BuiltinLauncherWidgetType {
  return typeof value === 'string' && BUILTIN_TYPE_SET.has(value)
}

export function isLauncherWidgetStatus(value: unknown): value is LauncherWidgetStatus {
  return typeof value === 'string' && STATUS_SET.has(value)
}

export function isLauncherWidgetPlatform(value: unknown): value is LauncherWidgetPlatform {
  return typeof value === 'string' && PLATFORM_SET.has(value)
}

export function isLauncherWidgetCategory(value: unknown): value is LauncherWidgetCategory {
  return typeof value === 'string' && CATEGORY_SET.has(value)
}

/**
 * Maps a 12-column card span to its canonical density breakpoint tier.
 */
export function getDensityTierForSpan(span: number): LauncherWidgetDensityTier {
  if (span <= 3)
    return 'compact'
  if (span <= 4)
    return 'medium'
  if (span <= 6)
    return 'wide'
  if (span <= 9)
    return 'hero'
  return 'full'
}

/**
 * Maps a layout engine rejection code to its canonical i18n feedback key.
 */
export function getLayoutReasonMessageKey(reasonCode: LauncherWidgetLayoutReasonCode): string {
  switch (reasonCode) {
    case 'ROW_FULL':
      return 'corebox.widgets.feedback.rowFull'
    case 'AT_MAX_SPAN':
      return 'corebox.widgets.feedback.maxWidth'
    case 'AT_MIN_SPAN':
    case 'NO_EXPANDABLE_SIBLING':
      return 'corebox.widgets.feedback.minWidth'
    case 'MAX_CARDS_REACHED':
      return 'corebox.widgets.feedback.rowFull'
    default:
      return 'corebox.widgets.feedback.actionFailed'
  }
}

// ==================== Configuration Contracts ====================

export interface LauncherWidgetCardConfig {
  /** Stable card instance ID (keeps keyboard focus & slot replacement deterministic). */
  id: string
  /** Widget source: host built-in or Phase 3 plugin. */
  source: LauncherWidgetSource
  /** Built-in widget ID or namespaced plugin widget ID. */
  widgetType: BuiltinLauncherWidgetType | string
  /** 12-column grid span (`3 | 4 | 6 | 9 | 12`). */
  span: LauncherWidgetSpan
  /** Non-sensitive, sync-safe widget preferences (e.g. world clock cities, display units). */
  settings?: Record<string, unknown>
}

export interface CoreBoxWidgetsSetting {
  /** Hide the widget row in CoreBox while preserving configured cards and spans. */
  hidden: boolean
  /** Privacy mode: mask sensitive titles (notes, AI sessions, agenda). */
  maskTitles: boolean
  /** Ordered configured cards (`0..4`, strictly normalized). */
  cards: LauncherWidgetCardConfig[]
}

/**
 * Device-local weather location saved ONLY in main-only `launcher-widgets-local` storage.
 * Strictly excluded from cloud sync, generic renderer storage, and logs.
 */
export interface LauncherWidgetWeatherLocation {
  city: string
  country?: string
  latitude: number
  longitude: number
  timeZone?: string
}

/**
 * Geocoding search candidate returned by `LauncherWidgetEvents.searchWeatherCities`.
 */
export interface LauncherWidgetWeatherCityOption extends LauncherWidgetWeatherLocation {
  id: string
  region?: string
}

/**
 * Device-local flight tracker configuration saved ONLY in main-only `launcher-widgets-local` storage.
 * Strictly excluded from cloud sync, generic renderer storage, and logs.
 */
export interface LauncherWidgetFlightLocalConfig {
  flightNumber: string
  feedUrl?: string
}

/**
 * Combined device-local non-sync configuration for privacy-sensitive Phase 2 launcher widgets.
 */
export interface LauncherWidgetLocalConfig {
  weather?: LauncherWidgetWeatherLocation | null
  flight?: LauncherWidgetFlightLocalConfig | null
}

export interface LauncherWidgetLayoutConstraints {
  minSpan: LauncherWidgetSpan
  defaultSpan: LauncherWidgetSpan
  maxSpan: LauncherWidgetSpan
  allowedSpans: readonly LauncherWidgetSpan[]
}

// ==================== Action & Snapshot Contracts ====================

export interface LauncherWidgetActionDescriptor {
  id: string
  /** i18n message key for the action label. */
  labelKey?: string
  /** Interpolation params passed to `useI18n().t(labelKey, labelParams)`. */
  labelParams?: Record<string, string | number>
  /** Dynamic plain-text label (e.g. note/session title or plugin-supplied localized text). */
  label?: string
  icon?: string
  shortcut?: string
  disabled?: boolean
  disabledReasonKey?: string
  destructive?: boolean
  payload?: Record<string, unknown>
}

export interface LauncherWidgetPrimaryAction {
  id: string
  labelKey: string
  labelParams?: Record<string, string | number>
  label?: string
  disabled?: boolean
  disabledReasonKey?: string
  payload?: Record<string, unknown>
}

export interface LauncherWidgetSnapshot {
  cardId: string
  widgetType: string
  source?: LauncherWidgetSource
  status: LauncherWidgetStatus
  reasonCode?: string
  reasonMessageKey?: string
  reasonMessageParams?: Record<string, string | number>
  updatedAt: number
  /** Optional card title override (defaults to catalog `titleKey`). */
  titleKey?: string
  title?: string
  icon?: string
  /** Canonical declarative card body rendered natively by CoreBoxWidgetCard. */
  body: LauncherWidgetDeclarativeBody
  /**
   * Optional plain structured-clone JSON bag for adapter-specific metadata.
   * Must never contain functions, symbols, or Vue reactive proxies.
   */
  data?: Record<string, unknown>
  /** Active 0-based page index when the widget supports paging. */
  pageIndex?: number
  /** Total available pages via `⇧⌘↓` / `⇧⌘↑`. */
  pageCount?: number
  /** Optional footer page hint i18n key. */
  pageHintKey?: string
  /** Whether sensitive titles in this snapshot are currently masked. */
  masked?: boolean
  primaryAction?: LauncherWidgetPrimaryAction
  actions?: LauncherWidgetActionDescriptor[]
}

export interface LauncherWidgetActionResult {
  ok: boolean
  code?: string
  messageKey?: string
  messageParams?: Record<string, string | number>
  /** Whether CoreBox should dismiss after executing this action (e.g. navigated to main window). */
  closeCoreBox?: boolean
  /** Optional refreshed snapshot immediately produced by the action. */
  snapshot?: LauncherWidgetSnapshot
}

export interface LauncherWidgetCatalogItem extends LauncherWidgetLayoutConstraints {
  widgetType: BuiltinLauncherWidgetType | string
  source: LauncherWidgetSource
  category: LauncherWidgetCategory
  titleKey: string
  descriptionKey: string
  title?: string
  description?: string
  icon: string
  supportsPaging: boolean
  supportsPrivacyMask: boolean
  configurable: boolean
  availability: LauncherWidgetAvailability
  availabilityReasonKey?: string
  platforms: readonly LauncherWidgetPlatform[]
  refreshIntervalMs: number
  phase: LauncherWidgetPhase
  pluginId?: string
  allowMultiple?: boolean
  previewBody?: LauncherWidgetDeclarativeBody
}
