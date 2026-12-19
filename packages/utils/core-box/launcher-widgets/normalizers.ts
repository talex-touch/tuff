/**
 * @fileoverview Strict normalizers and validators for CoreBox Launcher Widgets settings,
 * card configs, and snapshots.
 */

import type { LauncherWidgetConstraintsLookup } from './layout'
import type {
  CoreBoxWidgetsSetting,
  LauncherWidgetActionDescriptor,
  LauncherWidgetCardConfig,
  LauncherWidgetFlightLocalConfig,
  LauncherWidgetLocalConfig,
  LauncherWidgetPrimaryAction,
  LauncherWidgetSnapshot,
  LauncherWidgetSpan,
  LauncherWidgetWeatherLocation,
} from './types'
import {
  LAUNCHER_WIDGET_SNAPSHOT_MAX_BYTES,
  validateLauncherWidgetBody,
  validateStructuredCloneSafe,
} from './body-schema'
import { normalizeWidgetLayout, resolveWidgetConstraints, snapToAllowedSpan } from './layout'
import {
  isLauncherWidgetSpan,
  isLauncherWidgetStatus,
  LAUNCHER_WIDGET_MAX_ACTIONS,
  LAUNCHER_WIDGET_MAX_CARDS,
} from './types'

const MAX_ID_LENGTH = 96
const MAX_WIDGET_TYPE_LENGTH = 96
const MAX_CARD_SETTINGS_BYTES = 4 * 1024
const MAX_WEATHER_CITY_LENGTH = 80
const MAX_WEATHER_COUNTRY_LENGTH = 80
const MAX_WEATHER_TIMEZONE_LENGTH = 80
const MAX_FLIGHT_INPUT_LENGTH = 16
const MAX_FLIGHT_FEED_URL_LENGTH = 512
const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'prototype', 'constructor'])
const SAFE_SLUG_RE = /^[a-z0-9][\w.:/-]{0,95}$/i
const FLIGHT_ALLOWED_RAW_RE = /^[A-Z0-9\s-]+$/i
const FLIGHT_COMPACT_RE = /^(?:[A-Z]{2}|[A-Z]\d|\d[A-Z]|[A-Z]{3})(\d{1,4})[A-Z]?$/

export const DEFAULT_CORE_BOX_WIDGETS_SETTING: Readonly<CoreBoxWidgetsSetting> = Object.freeze({
  hidden: false,
  maskTitles: false,
  cards: Object.freeze([]) as unknown as LauncherWidgetCardConfig[],
})

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F)
      return true
  }
  return false
}

function readBoundedToken(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string')
    return null
  if (hasControlChar(value))
    return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength)
    return null
  return trimmed
}

/**
 * Normalizes any raw span input into a valid discrete `LauncherWidgetSpan`.
 */
export function normalizeLauncherWidgetSpan(
  value: unknown,
  fallback: LauncherWidgetSpan = 4,
): LauncherWidgetSpan {
  if (isLauncherWidgetSpan(value))
    return value
  if (typeof value === 'number' && Number.isFinite(value))
    return snapToAllowedSpan(value, [3, 4, 6, 9, 12])
  return fallback
}

/**
 * Deeply clones and sanitizes a plain structured-clone-safe record, stripping forbidden keys.
 */
function sanitizePlainRecord(
  value: Record<string, unknown>,
  depth = 0,
): Record<string, unknown> | null {
  if (depth > 6)
    return null
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key) || hasControlChar(key))
      continue
    const entry = value[key]
    if (entry === undefined)
      continue
    if (entry === null || typeof entry === 'boolean' || typeof entry === 'string') {
      out[key] = entry
    }
    else if (typeof entry === 'number' && Number.isFinite(entry)) {
      out[key] = entry
    }
    else if (Array.isArray(entry)) {
      const sanitizedArr: unknown[] = []
      for (const item of entry) {
        if (item === null || typeof item === 'boolean' || typeof item === 'string') {
          sanitizedArr.push(item)
        }
        else if (typeof item === 'number' && Number.isFinite(item)) {
          sanitizedArr.push(item)
        }
        else if (isPlainRecord(item)) {
          const nested = sanitizePlainRecord(item, depth + 1)
          if (nested)
            sanitizedArr.push(nested)
        }
      }
      out[key] = sanitizedArr
    }
    else if (isPlainRecord(entry)) {
      const nested = sanitizePlainRecord(entry, depth + 1)
      if (nested)
        out[key] = nested
    }
  }
  return out
}

/**
 * Strictly sanitizes sync-safe widget card preferences.
 */
export function normalizeLauncherWidgetCardSettings(
  raw: unknown,
): Record<string, unknown> | undefined {
  if (!isPlainRecord(raw))
    return undefined
  const check = validateStructuredCloneSafe(raw, { maxBytes: MAX_CARD_SETTINGS_BYTES, maxDepth: 6 })
  if (!check.ok)
    return undefined
  const sanitized = sanitizePlainRecord(raw)
  if (!sanitized || Object.keys(sanitized).length === 0)
    return undefined
  return sanitized
}

/**
 * Normalizes a single widget card configuration entry.
 * Unknown `widgetType` values are safely preserved so cross-version rollbacks never destroy config.
 */
export function normalizeLauncherWidgetCard(
  raw: unknown,
  catalog?: LauncherWidgetConstraintsLookup,
): LauncherWidgetCardConfig | null {
  if (!isPlainRecord(raw))
    return null

  const id = readBoundedToken(raw.id, MAX_ID_LENGTH)
  const widgetType = readBoundedToken(raw.widgetType, MAX_WIDGET_TYPE_LENGTH)
  if (!id || !widgetType || !SAFE_SLUG_RE.test(widgetType))
    return null

  const source: LauncherWidgetCardConfig['source'] = raw.source === 'plugin' ? 'plugin' : 'builtin'
  const constraints = resolveWidgetConstraints(widgetType, catalog)
  const rawSpan = normalizeLauncherWidgetSpan(raw.span, constraints.defaultSpan)
  const span = snapToAllowedSpan(rawSpan, constraints.allowedSpans)
  const settings = normalizeLauncherWidgetCardSettings(raw.settings)

  return {
    id,
    source,
    widgetType,
    span,
    ...(settings ? { settings } : {}),
  }
}

/**
 * Strictly normalizes `appSetting.coreBox.widgets`.
 *
 * Guarantees:
 * - Missing or malformed values safely fall back to `{ hidden: false, maskTitles: false, cards: [] }`.
 * - Deduplicates card IDs and caps at `LAUNCHER_WIDGET_MAX_CARDS` (4).
 * - Preserves unknown `widgetType` entries without crashing or corrupting valid siblings.
 * - Produces a valid 12-column A-mode span layout across all surviving cards.
 */
export function normalizeCoreBoxWidgetsSetting(
  value: unknown,
  catalog?: LauncherWidgetConstraintsLookup,
): CoreBoxWidgetsSetting {
  const source = isPlainRecord(value) ? value : {}
  const hidden = source.hidden === true
  const maskTitles = source.maskTitles === true

  const cards: LauncherWidgetCardConfig[] = []
  const seenIds = new Set<string>()
  if (Array.isArray(source.cards)) {
    for (const rawCard of source.cards) {
      if (cards.length >= LAUNCHER_WIDGET_MAX_CARDS)
        break
      const card = normalizeLauncherWidgetCard(rawCard, catalog)
      if (!card || seenIds.has(card.id))
        continue
      seenIds.add(card.id)
      cards.push(card)
    }
  }

  return {
    hidden,
    maskTitles,
    cards: normalizeWidgetLayout(cards, catalog),
  }
}

// ==================== Device-Local Config Normalizers ====================

function isValidIanaTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > MAX_WEATHER_TIMEZONE_LENGTH || hasControlChar(timeZone))
    return false
  try {
    // eslint-disable-next-line no-new
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  }
  catch {
    return false
  }
}

/**
 * Validates and normalizes an IATA/ICAO flight number (e.g. `ba 282` -> `BA282`, `UA-934` -> `UA934`).
 * Rejects control characters, non-alphanumeric punctuation, all-zero numbers, and invalid lengths.
 */
export function normalizeFlightNumber(raw: unknown): string | null {
  if (typeof raw !== 'string')
    return null
  if (hasControlChar(raw))
    return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_FLIGHT_INPUT_LENGTH || !FLIGHT_ALLOWED_RAW_RE.test(trimmed))
    return null
  const compact = trimmed.replace(/[\s-]+/g, '').toUpperCase()
  const match = FLIGHT_COMPACT_RE.exec(compact)
  if (!match)
    return null
  const digits = match[1] ?? ''
  if (!digits || /^0+$/.test(digits))
    return null
  return compact
}

/**
 * Validates an optional custom HTTPS flight feed URL.
 * Returns `undefined` when empty/omitted, normalized URL string when valid HTTPS, or `null` when invalid.
 */
export function normalizeFlightFeedUrl(raw: unknown): string | undefined | null {
  if (raw === undefined || raw === null)
    return undefined
  if (typeof raw !== 'string')
    return null
  if (hasControlChar(raw))
    return null
  const trimmed = raw.trim()
  if (!trimmed)
    return undefined
  if (trimmed.length > MAX_FLIGHT_FEED_URL_LENGTH)
    return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  }
  catch {
    return null
  }
  if (parsed.protocol !== 'https:')
    return null
  if (!parsed.hostname || parsed.username || parsed.password)
    return null
  return parsed.toString()
}

/**
 * Validates and normalizes a device-local weather city + coordinate entry.
 */
export function normalizeWeatherLocation(raw: unknown): LauncherWidgetWeatherLocation | null {
  if (!isPlainRecord(raw))
    return null
  const city = readBoundedToken(raw.city, MAX_WEATHER_CITY_LENGTH)
  if (!city)
    return null
  if (typeof raw.latitude !== 'number' || !Number.isFinite(raw.latitude) || raw.latitude < -90 || raw.latitude > 90)
    return null
  if (typeof raw.longitude !== 'number' || !Number.isFinite(raw.longitude) || raw.longitude < -180 || raw.longitude > 180)
    return null

  let country: string | undefined
  if (raw.country !== undefined && raw.country !== null) {
    if (typeof raw.country !== 'string' || hasControlChar(raw.country))
      return null
    const trimmedCountry = raw.country.trim()
    if (trimmedCountry.length > MAX_WEATHER_COUNTRY_LENGTH)
      return null
    if (trimmedCountry)
      country = trimmedCountry
  }

  let timeZone: string | undefined
  if (raw.timeZone !== undefined && raw.timeZone !== null) {
    if (typeof raw.timeZone !== 'string' || hasControlChar(raw.timeZone))
      return null
    const trimmedTz = raw.timeZone.trim()
    if (trimmedTz) {
      if (!isValidIanaTimeZone(trimmedTz))
        return null
      timeZone = trimmedTz
    }
  }

  return {
    city,
    ...(country !== undefined ? { country } : {}),
    latitude: Number(raw.latitude.toFixed(4)),
    longitude: Number(raw.longitude.toFixed(4)),
    ...(timeZone !== undefined ? { timeZone } : {}),
  }
}

/**
 * Normalizes the device-local non-sync `LauncherWidgetLocalConfig` document.
 * Malformed or missing entries safely normalize to `null`.
 */
export function normalizeLauncherWidgetLocalConfig(raw: unknown): LauncherWidgetLocalConfig {
  if (!isPlainRecord(raw)) {
    return { weather: null, flight: null }
  }

  const weather = raw.weather !== undefined && raw.weather !== null
    ? normalizeWeatherLocation(raw.weather)
    : null

  let flight: LauncherWidgetFlightLocalConfig | null = null
  if (isPlainRecord(raw.flight)) {
    const flightNumber = normalizeFlightNumber(raw.flight.flightNumber)
    const feedUrl = normalizeFlightFeedUrl(raw.flight.feedUrl)
    if (flightNumber && feedUrl !== null) {
      flight = {
        flightNumber,
        ...(feedUrl !== undefined ? { feedUrl } : {}),
      }
    }
  }

  return {
    weather,
    flight,
  }
}

// ==================== Snapshot & Action Validators ====================

export type LauncherWidgetSnapshotValidationResult
  = | { ok: true, snapshot: LauncherWidgetSnapshot }
    | { ok: false, reason: string }

function validateOptionalParams(
  raw: unknown,
): Record<string, string | number> | undefined | null {
  if (raw === undefined)
    return undefined
  if (!isPlainRecord(raw))
    return null
  const out: Record<string, string | number> = {}
  const keys = Object.keys(raw)
  if (keys.length > 16)
    return null
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key) || hasControlChar(key) || key.length > 64)
      return null
    const val = raw[key]
    if (typeof val === 'string' && !hasControlChar(val) && val.length <= 120)
      out[key] = val
    else if (typeof val === 'number' && Number.isFinite(val))
      out[key] = val
    else
      return null
  }
  return out
}

function validatePrimaryAction(raw: unknown): LauncherWidgetPrimaryAction | undefined | null {
  if (raw === undefined)
    return undefined
  if (!isPlainRecord(raw))
    return null
  const id = readBoundedToken(raw.id, 64)
  const labelKey = readBoundedToken(raw.labelKey, 120)
  const label = raw.label === undefined ? undefined : readBoundedToken(raw.label, 80)
  const labelParams = validateOptionalParams(raw.labelParams)
  const disabledReasonKey = raw.disabledReasonKey === undefined
    ? undefined
    : readBoundedToken(raw.disabledReasonKey, 120)
  if (!id || !labelKey || label === null || labelParams === null || disabledReasonKey === null)
    return null
  if (raw.disabled !== undefined && typeof raw.disabled !== 'boolean')
    return null
  let payload: Record<string, unknown> | undefined
  if (raw.payload !== undefined) {
    if (!isPlainRecord(raw.payload))
      return null
    payload = sanitizePlainRecord(raw.payload) ?? undefined
  }
  return {
    id,
    labelKey,
    ...(label !== undefined ? { label } : {}),
    ...(labelParams !== undefined ? { labelParams } : {}),
    ...(raw.disabled !== undefined ? { disabled: raw.disabled } : {}),
    ...(disabledReasonKey !== undefined ? { disabledReasonKey } : {}),
    ...(payload ? { payload } : {}),
  }
}

function validateActionDescriptor(raw: unknown): LauncherWidgetActionDescriptor | null {
  if (!isPlainRecord(raw))
    return null
  const id = readBoundedToken(raw.id, 64)
  const labelKey = raw.labelKey === undefined ? undefined : readBoundedToken(raw.labelKey, 120)
  const label = raw.label === undefined ? undefined : readBoundedToken(raw.label, 120)
  const labelParams = validateOptionalParams(raw.labelParams)
  const icon = raw.icon === undefined ? undefined : readBoundedToken(raw.icon, 80)
  const shortcut = raw.shortcut === undefined ? undefined : readBoundedToken(raw.shortcut, 32)
  const disabledReasonKey = raw.disabledReasonKey === undefined
    ? undefined
    : readBoundedToken(raw.disabledReasonKey, 120)
  if (
    !id
    || (!labelKey && !label)
    || labelKey === null
    || label === null
    || labelParams === null
    || icon === null
    || shortcut === null
    || disabledReasonKey === null
  ) {
    return null
  }
  if (raw.disabled !== undefined && typeof raw.disabled !== 'boolean')
    return null
  if (raw.destructive !== undefined && typeof raw.destructive !== 'boolean')
    return null
  let payload: Record<string, unknown> | undefined
  if (raw.payload !== undefined) {
    if (!isPlainRecord(raw.payload))
      return null
    payload = sanitizePlainRecord(raw.payload) ?? undefined
  }
  return {
    id,
    ...(labelKey !== undefined ? { labelKey } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(labelParams !== undefined ? { labelParams } : {}),
    ...(icon !== undefined ? { icon } : {}),
    ...(shortcut !== undefined ? { shortcut } : {}),
    ...(raw.disabled !== undefined ? { disabled: raw.disabled } : {}),
    ...(disabledReasonKey !== undefined ? { disabledReasonKey } : {}),
    ...(raw.destructive !== undefined ? { destructive: raw.destructive } : {}),
    ...(payload ? { payload } : {}),
  }
}

/**
 * Strictly validates an entire `LauncherWidgetSnapshot` for structured-clone safety, byte ceiling,
 * declarative body compliance, and bounded actions.
 */
export function validateLauncherWidgetSnapshot(
  raw: unknown,
  options: { maxBytes?: number } = {},
): LauncherWidgetSnapshotValidationResult {
  const maxBytes = options.maxBytes ?? LAUNCHER_WIDGET_SNAPSHOT_MAX_BYTES
  const cloneCheck = validateStructuredCloneSafe(raw, { maxBytes })
  if (!cloneCheck.ok)
    return { ok: false, reason: cloneCheck.reason }
  if (!isPlainRecord(raw))
    return { ok: false, reason: 'snapshot-not-object' }

  const cardId = readBoundedToken(raw.cardId, MAX_ID_LENGTH)
  const widgetType = readBoundedToken(raw.widgetType, MAX_WIDGET_TYPE_LENGTH)
  if (!cardId || !widgetType || !SAFE_SLUG_RE.test(widgetType))
    return { ok: false, reason: 'invalid-snapshot-identity' }
  if (!isLauncherWidgetStatus(raw.status))
    return { ok: false, reason: 'invalid-snapshot-status' }
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt) || raw.updatedAt < 0)
    return { ok: false, reason: 'invalid-snapshot-timestamp' }

  const bodyResult = validateLauncherWidgetBody(raw.body)
  if (!bodyResult.ok)
    return { ok: false, reason: `invalid-body:${bodyResult.reason}` }

  const reasonCode = raw.reasonCode === undefined ? undefined : readBoundedToken(raw.reasonCode, 64)
  const reasonMessageKey = raw.reasonMessageKey === undefined ? undefined : readBoundedToken(raw.reasonMessageKey, 120)
  const reasonMessageParams = validateOptionalParams(raw.reasonMessageParams)
  const titleKey = raw.titleKey === undefined ? undefined : readBoundedToken(raw.titleKey, 120)
  const title = raw.title === undefined ? undefined : readBoundedToken(raw.title, 80)
  const icon = raw.icon === undefined ? undefined : readBoundedToken(raw.icon, 80)
  const pageHintKey = raw.pageHintKey === undefined ? undefined : readBoundedToken(raw.pageHintKey, 120)
  const primaryAction = validatePrimaryAction(raw.primaryAction)

  if (
    reasonCode === null
    || reasonMessageKey === null
    || reasonMessageParams === null
    || titleKey === null
    || title === null
    || icon === null
    || pageHintKey === null
    || primaryAction === null
  ) {
    return { ok: false, reason: 'invalid-snapshot-metadata' }
  }

  let pageIndex: number | undefined
  if (raw.pageIndex !== undefined) {
    if (typeof raw.pageIndex !== 'number' || !Number.isInteger(raw.pageIndex) || raw.pageIndex < 0)
      return { ok: false, reason: 'invalid-page-index' }
    pageIndex = raw.pageIndex
  }

  let pageCount: number | undefined
  if (raw.pageCount !== undefined) {
    if (typeof raw.pageCount !== 'number' || !Number.isInteger(raw.pageCount) || raw.pageCount < 1)
      return { ok: false, reason: 'invalid-page-count' }
    pageCount = raw.pageCount
  }

  if (raw.masked !== undefined && typeof raw.masked !== 'boolean')
    return { ok: false, reason: 'invalid-masked-flag' }

  let actions: LauncherWidgetActionDescriptor[] | undefined
  if (raw.actions !== undefined) {
    if (!Array.isArray(raw.actions) || raw.actions.length > LAUNCHER_WIDGET_MAX_ACTIONS)
      return { ok: false, reason: 'invalid-actions-list' }
    actions = []
    for (const item of raw.actions) {
      const parsed = validateActionDescriptor(item)
      if (!parsed)
        return { ok: false, reason: 'invalid-action-item' }
      actions.push(parsed)
    }
  }

  let data: Record<string, unknown> | undefined
  if (raw.data !== undefined) {
    if (!isPlainRecord(raw.data))
      return { ok: false, reason: 'invalid-snapshot-data' }
    data = sanitizePlainRecord(raw.data) ?? undefined
  }

  const source: LauncherWidgetSnapshot['source'] = raw.source === 'plugin'
    ? 'plugin'
    : raw.source === 'builtin'
      ? 'builtin'
      : undefined

  return {
    ok: true,
    snapshot: {
      cardId,
      widgetType,
      ...(source !== undefined ? { source } : {}),
      status: raw.status,
      ...(reasonCode !== undefined ? { reasonCode } : {}),
      ...(reasonMessageKey !== undefined ? { reasonMessageKey } : {}),
      ...(reasonMessageParams !== undefined ? { reasonMessageParams } : {}),
      updatedAt: Math.floor(raw.updatedAt),
      ...(titleKey !== undefined ? { titleKey } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(icon !== undefined ? { icon } : {}),
      body: bodyResult.body,
      ...(data !== undefined ? { data } : {}),
      ...(pageIndex !== undefined ? { pageIndex } : {}),
      ...(pageCount !== undefined ? { pageCount } : {}),
      ...(pageHintKey !== undefined ? { pageHintKey } : {}),
      ...(raw.masked !== undefined ? { masked: raw.masked } : {}),
      ...(primaryAction !== undefined ? { primaryAction } : {}),
      ...(actions !== undefined ? { actions } : {}),
    },
  }
}
