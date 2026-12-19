/**
 * @fileoverview Declarative card body schema and structured-clone safety validators
 * shared across built-in host widgets, CoreBox renderer, Settings Gallery, and Phase 3 plugins.
 *
 * Every body payload MUST be 100% plain JSON / structured-clone safe — zero functions,
 * zero Vue proxies, zero symbols, zero prototype pollution keys, and zero raw HTML/CSS.
 */

export const LAUNCHER_WIDGET_TONES = [
  'default',
  'primary',
  'success',
  'warning',
  'danger',
  'info',
] as const

export type LauncherWidgetTone = (typeof LAUNCHER_WIDGET_TONES)[number]

export const LAUNCHER_WIDGET_BODY_KINDS = [
  'clocks',
  'sparkline',
  'dual-sparkline',
  'session',
  'list',
  'gauge',
  'agenda',
  'media',
  'weather',
  'flight',
  'metric',
  'status',
] as const

export type LauncherWidgetBodyKind = (typeof LAUNCHER_WIDGET_BODY_KINDS)[number]

/** Maximum UTF-8 byte ceiling for any widget snapshot payload crossing IPC. */
export const LAUNCHER_WIDGET_SNAPSHOT_MAX_BYTES = 32 * 1024

/** Maximum nesting depth for structured-clone-safe payloads. */
export const LAUNCHER_WIDGET_MAX_OBJECT_DEPTH = 8

/** Maximum sample points kept in sparkline series (matches 61-sample 1Hz ring). */
export const LAUNCHER_WIDGET_MAX_SPARKLINE_SAMPLES = 61

/** Maximum clock items per clocks body page/snapshot. */
export const LAUNCHER_WIDGET_MAX_CLOCK_ITEMS = 12

/** Maximum list or agenda items per snapshot. */
export const LAUNCHER_WIDGET_MAX_LIST_ITEMS = 8

/** Maximum hourly weather forecast slots per snapshot. */
export const LAUNCHER_WIDGET_MAX_WEATHER_HOURS = 12

const MAX_SHORT_TEXT_CHARS = 120
const MAX_MEDIUM_TEXT_CHARS = 256
const MAX_ARTWORK_URI_CHARS = 16 * 1024

const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'prototype', 'constructor'])
const VALID_TONES = new Set<string>(LAUNCHER_WIDGET_TONES)
const VALID_BODY_KINDS = new Set<string>(LAUNCHER_WIDGET_BODY_KINDS)
const VALID_DAY_RELATIONS = new Set<string>(['today', 'tomorrow', 'yesterday'])
const VALID_SESSION_KINDS = new Set<string>(['pomodoro', 'timer', 'keep-awake', 'idle'])
const VALID_SESSION_STATES = new Set<string>(['running', 'paused', 'idle', 'completed'])
const VALID_MEETING_PROVIDERS = new Set<string>(['zoom', 'meet', 'teams', 'feishu', 'webex', 'other'])
const VALID_WEATHER_UNITS = new Set<string>(['C', 'F'])
const VALID_METRIC_TRENDS = new Set<string>(['up', 'down', 'flat'])
const VALID_STATUS_STATES = new Set<string>([
  'loading',
  'empty',
  'degraded',
  'unavailable',
  'permission-required',
  'info',
])
const SAFE_ICON_TOKEN_RE = /^[\w:-]{1,80}$/
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[a-z0-9+/=]+$/i
const SAFE_TFILE_URI_RE = /^tfile:\/\/[^\s"'<>]+$/i

// ==================== Declarative Body Interfaces ====================

export interface LauncherWidgetClockItem {
  id: string
  city: string
  timeZone: string
  timeText: string
  periodText?: string
  offsetText?: string
  dayRelationKey?: 'today' | 'tomorrow' | 'yesterday'
  dateText?: string
  isNight?: boolean
}

export interface LauncherWidgetClocksBody {
  kind: 'clocks'
  items: LauncherWidgetClockItem[]
}

export interface LauncherWidgetSparklineBody {
  kind: 'sparkline'
  primaryValue: string
  secondaryText?: string
  detailText?: string
  detailKey?: string
  detailParams?: Record<string, string | number>
  samples: number[]
  min?: number
  max?: number
  tone?: LauncherWidgetTone
}

export interface LauncherWidgetDualSparklineSeries {
  labelKey?: string
  label?: string
  valueText: string
  samples: number[]
  tone?: LauncherWidgetTone
}

export interface LauncherWidgetDualSparklineBody {
  kind: 'dual-sparkline'
  primary: LauncherWidgetDualSparklineSeries
  secondary: LauncherWidgetDualSparklineSeries
  interfaceSummary?: string
}

export interface LauncherWidgetSessionBody {
  kind: 'session'
  sessionId?: string
  sessionKind: 'pomodoro' | 'timer' | 'keep-awake' | 'idle'
  state: 'running' | 'paused' | 'idle' | 'completed'
  timeText: string
  phaseLabelKey?: string
  phaseLabel?: string
  progress?: number
  activeCount?: number
  toggleActionId?: string
  tone?: LauncherWidgetTone
}

export interface LauncherWidgetListItem {
  id: string
  title: string
  maskedTitleKey?: string
  subtitle?: string
  subtitleKey?: string
  subtitleParams?: Record<string, string | number>
  metaText?: string
  icon?: string
  badgeText?: string
  badgeKey?: string
  badgeTone?: LauncherWidgetTone
  actionId?: string
  actionPayload?: Record<string, unknown>
}

export interface LauncherWidgetListBody {
  kind: 'list'
  items: LauncherWidgetListItem[]
  headerBadgeCount?: number
  headerBadgeKey?: string
  headerBadgeTone?: LauncherWidgetTone
  emptyMessageKey?: string
}

export interface LauncherWidgetGaugeBody {
  kind: 'gauge'
  /** `null` when no limit is configured — never fabricate a fake percentage. */
  percent: number | null
  valueText: string
  periodLabelKey?: string
  periodLabel?: string
  detailText?: string
  detailKey?: string
  detailParams?: Record<string, string | number>
  resetText?: string
  tone?: LauncherWidgetTone
}

export interface LauncherWidgetAgendaItem {
  id: string
  title: string
  maskedTitleKey?: string
  timeText: string
  countdownText?: string
  calendarName?: string
  calendarTone?: LauncherWidgetTone
  meetingProvider?: 'zoom' | 'meet' | 'teams' | 'feishu' | 'webex' | 'other'
  hasMeetingLink?: boolean
  inProgress?: boolean
}

export interface LauncherWidgetAgendaBody {
  kind: 'agenda'
  items: LauncherWidgetAgendaItem[]
  emptyMessageKey?: string
}

export interface LauncherWidgetMediaBody {
  kind: 'media'
  playing: boolean
  title: string
  artist?: string
  album?: string
  appName?: string
  artworkUrl?: string
  progress?: number
  positionSec?: number
  durationSec?: number
  canPrevious?: boolean
  canNext?: boolean
}

export interface LauncherWidgetWeatherHour {
  timeText: string
  tempText: string
  conditionIcon: string
}

export interface LauncherWidgetWeatherBody {
  kind: 'weather'
  city: string
  tempText: string
  conditionIcon: string
  conditionKey?: string
  conditionText?: string
  highLowText?: string
  feelsLikeText?: string
  unit: 'C' | 'F'
  hourly?: LauncherWidgetWeatherHour[]
  activeHourIndex?: number
}

export interface LauncherWidgetFlightBody {
  kind: 'flight'
  flightNumber: string
  originCode: string
  destinationCode: string
  originTimeText?: string
  destinationTimeText?: string
  statusKey?: string
  statusText?: string
  gate?: string
  terminal?: string
  etaText?: string
  remainingText?: string
  progress?: number
  tone?: LauncherWidgetTone
}

export interface LauncherWidgetMetricBody {
  kind: 'metric'
  value: string
  unit?: string
  labelKey?: string
  label?: string
  sublabel?: string
  sublabelKey?: string
  sublabelParams?: Record<string, string | number>
  trend?: 'up' | 'down' | 'flat'
  trendText?: string
  progress?: number
  tone?: LauncherWidgetTone
}

export interface LauncherWidgetStatusBody {
  kind: 'status'
  state: 'loading' | 'empty' | 'degraded' | 'unavailable' | 'permission-required' | 'info'
  titleKey?: string
  title?: string
  messageKey?: string
  messageParams?: Record<string, string | number>
  message?: string
  icon?: string
  ctaActionId?: string
  ctaLabelKey?: string
  ctaLabel?: string
  tone?: LauncherWidgetTone
}

export type LauncherWidgetDeclarativeBody
  = | LauncherWidgetClocksBody
    | LauncherWidgetSparklineBody
    | LauncherWidgetDualSparklineBody
    | LauncherWidgetSessionBody
    | LauncherWidgetListBody
    | LauncherWidgetGaugeBody
    | LauncherWidgetAgendaBody
    | LauncherWidgetMediaBody
    | LauncherWidgetWeatherBody
    | LauncherWidgetFlightBody
    | LauncherWidgetMetricBody
    | LauncherWidgetStatusBody

export type StructuredCloneValidationResult
  = | { ok: true, byteLength: number }
    | { ok: false, reason: string }

export type LauncherWidgetBodyValidationResult
  = | { ok: true, body: LauncherWidgetDeclarativeBody }
    | { ok: false, reason: string }

// ==================== Validation Helpers ====================

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F)
      return true
  }
  return false
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function measureUtf8Bytes(value: string): number {
  if (typeof TextEncoder !== 'undefined')
    return new TextEncoder().encode(value).byteLength
  let bytes = 0
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x80) {
      bytes += 1
    }
    else if (code < 0x800) {
      bytes += 2
    }
    else if (code >= 0xD800 && code <= 0xDBFF) {
      bytes += 4
      i += 1
    }
    else {
      bytes += 3
    }
  }
  return bytes
}

function readRequiredString(value: unknown, maxLength = MAX_SHORT_TEXT_CHARS): string | null {
  if (typeof value !== 'string')
    return null
  if (hasControlChar(value))
    return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength)
    return null
  return trimmed
}

function readOptionalString(value: unknown, maxLength = MAX_SHORT_TEXT_CHARS): string | undefined | null {
  if (value === undefined)
    return undefined
  if (typeof value !== 'string')
    return null
  if (hasControlChar(value))
    return null
  const trimmed = value.trim()
  if (trimmed.length > maxLength)
    return null
  return trimmed || undefined
}

function readOptionalIcon(value: unknown): string | undefined | null {
  if (value === undefined)
    return undefined
  if (typeof value !== 'string')
    return null
  const trimmed = value.trim()
  if (!trimmed)
    return undefined
  if (!SAFE_ICON_TOKEN_RE.test(trimmed))
    return null
  return trimmed
}

function readOptionalTone(value: unknown): LauncherWidgetTone | undefined | null {
  if (value === undefined)
    return undefined
  if (typeof value !== 'string' || !VALID_TONES.has(value))
    return null
  return value as LauncherWidgetTone
}

function readOptionalProgress(value: unknown): number | undefined | null {
  if (value === undefined)
    return undefined
  if (typeof value !== 'number' || !Number.isFinite(value))
    return null
  return Math.max(0, Math.min(1, value))
}

function readOptionalFiniteNumber(value: unknown): number | undefined | null {
  if (value === undefined)
    return undefined
  if (typeof value !== 'number' || !Number.isFinite(value))
    return null
  return value
}

function readOptionalParams(value: unknown): Record<string, string | number> | undefined | null {
  if (value === undefined)
    return undefined
  if (!isPlainObject(value))
    return null
  const out: Record<string, string | number> = {}
  const keys = Object.keys(value)
  if (keys.length > 16)
    return null
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key) || hasControlChar(key) || key.length > 64)
      return null
    const entry = value[key]
    if (typeof entry === 'string') {
      if (hasControlChar(entry) || entry.length > MAX_SHORT_TEXT_CHARS)
        return null
      out[key] = entry
    }
    else if (typeof entry === 'number' && Number.isFinite(entry)) {
      out[key] = entry
    }
    else {
      return null
    }
  }
  return out
}

function readSamplesArray(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length > LAUNCHER_WIDGET_MAX_SPARKLINE_SAMPLES)
    return null
  const out: number[] = []
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isFinite(item))
      return null
    out.push(item)
  }
  return out
}

function isSafeArtworkUrl(value: string): boolean {
  if (value.length > MAX_ARTWORK_URI_CHARS || hasControlChar(value))
    return false
  return SAFE_DATA_IMAGE_RE.test(value) || SAFE_TFILE_URI_RE.test(value)
}

/**
 * Verifies that an arbitrary value is plain JSON / structured-clone safe:
 * - Rejects functions, symbols, bigints, non-finite numbers, class instances, Vue reactive proxies,
 *   circular references, prototype-pollution keys, excessive depth, and payloads above `maxBytes`.
 */
export function validateStructuredCloneSafe(
  value: unknown,
  options: { maxBytes?: number, maxDepth?: number } = {},
): StructuredCloneValidationResult {
  const maxBytes = options.maxBytes ?? LAUNCHER_WIDGET_SNAPSHOT_MAX_BYTES
  const maxDepth = options.maxDepth ?? LAUNCHER_WIDGET_MAX_OBJECT_DEPTH
  const seen = new Set<object>()

  const inspect = (node: unknown, depth: number): string | null => {
    if (depth > maxDepth)
      return 'max-depth-exceeded'
    if (node === null || node === undefined)
      return null
    const type = typeof node
    if (type === 'boolean' || type === 'string')
      return null
    if (type === 'number')
      return Number.isFinite(node) ? null : 'non-finite-number'
    if (type === 'function')
      return 'disallowed-function'
    if (type === 'symbol')
      return 'disallowed-symbol'
    if (type === 'bigint')
      return 'disallowed-bigint'

    if (typeof node !== 'object')
      return 'unsupported-value'

    if (seen.has(node))
      return 'circular-reference'

    // Reject Vue reactive proxies explicitly (they carry __v_isReactive / __v_isRef / __v_raw).
    const maybeProxy = node as Record<string, unknown>
    if (
      maybeProxy.__v_isReactive === true
      || maybeProxy.__v_isReadonly === true
      || maybeProxy.__v_isRef === true
      || '__v_raw' in maybeProxy
    ) {
      return 'disallowed-reactive-proxy'
    }

    if (Array.isArray(node)) {
      seen.add(node)
      for (let i = 0; i < node.length; i += 1) {
        const err = inspect(node[i], depth + 1)
        if (err)
          return err
      }
      seen.delete(node)
      return null
    }

    if (!isPlainObject(node))
      return 'non-plain-object'

    seen.add(node)
    for (const key of Object.keys(node)) {
      if (FORBIDDEN_KEYS.has(key))
        return `forbidden-key:${key}`
      const err = inspect(node[key], depth + 1)
      if (err)
        return err
    }
    seen.delete(node)
    return null
  }

  const structuralError = inspect(value, 0)
  if (structuralError)
    return { ok: false, reason: structuralError }

  let serialized: string
  try {
    serialized = JSON.stringify(value) ?? 'null'
  }
  catch {
    return { ok: false, reason: 'json-serialization-failed' }
  }

  const byteLength = measureUtf8Bytes(serialized)
  if (byteLength > maxBytes)
    return { ok: false, reason: `payload-too-large:${byteLength}>${maxBytes}` }

  return { ok: true, byteLength }
}

export function isLauncherWidgetBodyKind(value: unknown): value is LauncherWidgetBodyKind {
  return typeof value === 'string' && VALID_BODY_KINDS.has(value)
}

/**
 * Strictly validates and returns a clean, plain-object copy of a `LauncherWidgetDeclarativeBody`.
 * Fails closed on any malformed shape, unsafe URI, non-finite sample, or disallowed key.
 */
export function validateLauncherWidgetBody(raw: unknown): LauncherWidgetBodyValidationResult {
  const cloneCheck = validateStructuredCloneSafe(raw)
  if (!cloneCheck.ok)
    return { ok: false, reason: cloneCheck.reason }
  if (!isPlainObject(raw))
    return { ok: false, reason: 'body-not-object' }
  if (!isLauncherWidgetBodyKind(raw.kind))
    return { ok: false, reason: 'invalid-body-kind' }

  switch (raw.kind) {
    case 'clocks': {
      if (!Array.isArray(raw.items) || raw.items.length > LAUNCHER_WIDGET_MAX_CLOCK_ITEMS)
        return { ok: false, reason: 'invalid-clocks-items' }
      const items: LauncherWidgetClockItem[] = []
      for (const item of raw.items) {
        if (!isPlainObject(item))
          return { ok: false, reason: 'invalid-clock-item' }
        const id = readRequiredString(item.id, 64)
        const city = readRequiredString(item.city, 80)
        const timeZone = readRequiredString(item.timeZone, 80)
        const timeText = readRequiredString(item.timeText, 32)
        const periodText = readOptionalString(item.periodText, 16)
        const offsetText = readOptionalString(item.offsetText, 32)
        const dateText = readOptionalString(item.dateText, 48)
        if (!id || !city || !timeZone || !timeText || periodText === null || offsetText === null || dateText === null)
          return { ok: false, reason: 'invalid-clock-item-fields' }
        if (item.dayRelationKey !== undefined && (typeof item.dayRelationKey !== 'string' || !VALID_DAY_RELATIONS.has(item.dayRelationKey)))
          return { ok: false, reason: 'invalid-clock-day-relation' }
        if (item.isNight !== undefined && typeof item.isNight !== 'boolean')
          return { ok: false, reason: 'invalid-clock-night-flag' }
        items.push({
          id,
          city,
          timeZone,
          timeText,
          ...(periodText !== undefined ? { periodText } : {}),
          ...(offsetText !== undefined ? { offsetText } : {}),
          ...(item.dayRelationKey !== undefined ? { dayRelationKey: item.dayRelationKey as LauncherWidgetClockItem['dayRelationKey'] } : {}),
          ...(dateText !== undefined ? { dateText } : {}),
          ...(item.isNight !== undefined ? { isNight: item.isNight } : {}),
        })
      }
      return { ok: true, body: { kind: 'clocks', items } }
    }

    case 'sparkline': {
      const primaryValue = readRequiredString(raw.primaryValue, 64)
      const secondaryText = readOptionalString(raw.secondaryText, MAX_SHORT_TEXT_CHARS)
      const detailText = readOptionalString(raw.detailText, MAX_MEDIUM_TEXT_CHARS)
      const detailKey = readOptionalString(raw.detailKey, MAX_SHORT_TEXT_CHARS)
      const detailParams = readOptionalParams(raw.detailParams)
      const samples = readSamplesArray(raw.samples)
      const min = readOptionalFiniteNumber(raw.min)
      const max = readOptionalFiniteNumber(raw.max)
      const tone = readOptionalTone(raw.tone)
      if (
        !primaryValue
        || secondaryText === null
        || detailText === null
        || detailKey === null
        || detailParams === null
        || !samples
        || min === null
        || max === null
        || tone === null
      ) {
        return { ok: false, reason: 'invalid-sparkline-fields' }
      }
      return {
        ok: true,
        body: {
          kind: 'sparkline',
          primaryValue,
          samples,
          ...(secondaryText !== undefined ? { secondaryText } : {}),
          ...(detailText !== undefined ? { detailText } : {}),
          ...(detailKey !== undefined ? { detailKey } : {}),
          ...(detailParams !== undefined ? { detailParams } : {}),
          ...(min !== undefined ? { min } : {}),
          ...(max !== undefined ? { max } : {}),
          ...(tone !== undefined ? { tone } : {}),
        },
      }
    }

    case 'dual-sparkline': {
      const parseSeries = (series: unknown): LauncherWidgetDualSparklineSeries | null => {
        if (!isPlainObject(series))
          return null
        const labelKey = readOptionalString(series.labelKey, MAX_SHORT_TEXT_CHARS)
        const label = readOptionalString(series.label, 64)
        const valueText = readRequiredString(series.valueText, 64)
        const samples = readSamplesArray(series.samples)
        const tone = readOptionalTone(series.tone)
        if (!valueText || !samples || labelKey === null || label === null || tone === null)
          return null
        return {
          valueText,
          samples,
          ...(labelKey !== undefined ? { labelKey } : {}),
          ...(label !== undefined ? { label } : {}),
          ...(tone !== undefined ? { tone } : {}),
        }
      }
      const primary = parseSeries(raw.primary)
      const secondary = parseSeries(raw.secondary)
      const interfaceSummary = readOptionalString(raw.interfaceSummary, MAX_SHORT_TEXT_CHARS)
      if (!primary || !secondary || interfaceSummary === null)
        return { ok: false, reason: 'invalid-dual-sparkline-fields' }
      return {
        ok: true,
        body: {
          kind: 'dual-sparkline',
          primary,
          secondary,
          ...(interfaceSummary !== undefined ? { interfaceSummary } : {}),
        },
      }
    }

    case 'session': {
      const sessionId = readOptionalString(raw.sessionId, 128)
      const timeText = readRequiredString(raw.timeText, 64)
      const phaseLabelKey = readOptionalString(raw.phaseLabelKey, MAX_SHORT_TEXT_CHARS)
      const phaseLabel = readOptionalString(raw.phaseLabel, MAX_SHORT_TEXT_CHARS)
      const progress = readOptionalProgress(raw.progress)
      const activeCount = readOptionalFiniteNumber(raw.activeCount)
      const toggleActionId = readOptionalString(raw.toggleActionId, 64)
      const tone = readOptionalTone(raw.tone)
      if (
        typeof raw.sessionKind !== 'string'
        || !VALID_SESSION_KINDS.has(raw.sessionKind)
        || typeof raw.state !== 'string'
        || !VALID_SESSION_STATES.has(raw.state)
        || !timeText
        || sessionId === null
        || phaseLabelKey === null
        || phaseLabel === null
        || progress === null
        || activeCount === null
        || toggleActionId === null
        || tone === null
      ) {
        return { ok: false, reason: 'invalid-session-fields' }
      }
      return {
        ok: true,
        body: {
          kind: 'session',
          sessionKind: raw.sessionKind as LauncherWidgetSessionBody['sessionKind'],
          state: raw.state as LauncherWidgetSessionBody['state'],
          timeText,
          ...(sessionId !== undefined ? { sessionId } : {}),
          ...(phaseLabelKey !== undefined ? { phaseLabelKey } : {}),
          ...(phaseLabel !== undefined ? { phaseLabel } : {}),
          ...(progress !== undefined ? { progress } : {}),
          ...(activeCount !== undefined ? { activeCount: Math.max(0, Math.floor(activeCount)) } : {}),
          ...(toggleActionId !== undefined ? { toggleActionId } : {}),
          ...(tone !== undefined ? { tone } : {}),
        },
      }
    }

    case 'list': {
      if (!Array.isArray(raw.items) || raw.items.length > LAUNCHER_WIDGET_MAX_LIST_ITEMS)
        return { ok: false, reason: 'invalid-list-items' }
      const headerBadgeCount = readOptionalFiniteNumber(raw.headerBadgeCount)
      const headerBadgeKey = readOptionalString(raw.headerBadgeKey, MAX_SHORT_TEXT_CHARS)
      const headerBadgeTone = readOptionalTone(raw.headerBadgeTone)
      const emptyMessageKey = readOptionalString(raw.emptyMessageKey, MAX_SHORT_TEXT_CHARS)
      if (headerBadgeCount === null || headerBadgeKey === null || headerBadgeTone === null || emptyMessageKey === null)
        return { ok: false, reason: 'invalid-list-header-fields' }

      const items: LauncherWidgetListItem[] = []
      for (const item of raw.items) {
        if (!isPlainObject(item))
          return { ok: false, reason: 'invalid-list-item' }
        const id = readRequiredString(item.id, 128)
        const title = readRequiredString(item.title, MAX_MEDIUM_TEXT_CHARS)
        const maskedTitleKey = readOptionalString(item.maskedTitleKey, MAX_SHORT_TEXT_CHARS)
        const subtitle = readOptionalString(item.subtitle, MAX_MEDIUM_TEXT_CHARS)
        const subtitleKey = readOptionalString(item.subtitleKey, MAX_SHORT_TEXT_CHARS)
        const subtitleParams = readOptionalParams(item.subtitleParams)
        const metaText = readOptionalString(item.metaText, 64)
        const icon = readOptionalIcon(item.icon)
        const badgeText = readOptionalString(item.badgeText, 48)
        const badgeKey = readOptionalString(item.badgeKey, MAX_SHORT_TEXT_CHARS)
        const badgeTone = readOptionalTone(item.badgeTone)
        const actionId = readOptionalString(item.actionId, 64)
        if (
          !id
          || !title
          || maskedTitleKey === null
          || subtitle === null
          || subtitleKey === null
          || subtitleParams === null
          || metaText === null
          || icon === null
          || badgeText === null
          || badgeKey === null
          || badgeTone === null
          || actionId === null
        ) {
          return { ok: false, reason: 'invalid-list-item-fields' }
        }
        let actionPayload: Record<string, unknown> | undefined
        if (item.actionPayload !== undefined) {
          if (!isPlainObject(item.actionPayload))
            return { ok: false, reason: 'invalid-list-item-payload' }
          actionPayload = { ...item.actionPayload }
        }
        items.push({
          id,
          title,
          ...(maskedTitleKey !== undefined ? { maskedTitleKey } : {}),
          ...(subtitle !== undefined ? { subtitle } : {}),
          ...(subtitleKey !== undefined ? { subtitleKey } : {}),
          ...(subtitleParams !== undefined ? { subtitleParams } : {}),
          ...(metaText !== undefined ? { metaText } : {}),
          ...(icon !== undefined ? { icon } : {}),
          ...(badgeText !== undefined ? { badgeText } : {}),
          ...(badgeKey !== undefined ? { badgeKey } : {}),
          ...(badgeTone !== undefined ? { badgeTone } : {}),
          ...(actionId !== undefined ? { actionId } : {}),
          ...(actionPayload !== undefined ? { actionPayload } : {}),
        })
      }

      return {
        ok: true,
        body: {
          kind: 'list',
          items,
          ...(headerBadgeCount !== undefined ? { headerBadgeCount: Math.max(0, Math.floor(headerBadgeCount)) } : {}),
          ...(headerBadgeKey !== undefined ? { headerBadgeKey } : {}),
          ...(headerBadgeTone !== undefined ? { headerBadgeTone } : {}),
          ...(emptyMessageKey !== undefined ? { emptyMessageKey } : {}),
        },
      }
    }

    case 'gauge': {
      let percent: number | null
      if (raw.percent === null) {
        percent = null
      }
      else if (typeof raw.percent === 'number' && Number.isFinite(raw.percent)) {
        percent = Math.max(0, Math.min(100, raw.percent))
      }
      else {
        return { ok: false, reason: 'invalid-gauge-percent' }
      }
      const valueText = readRequiredString(raw.valueText, 64)
      const periodLabelKey = readOptionalString(raw.periodLabelKey, MAX_SHORT_TEXT_CHARS)
      const periodLabel = readOptionalString(raw.periodLabel, 64)
      const detailText = readOptionalString(raw.detailText, MAX_MEDIUM_TEXT_CHARS)
      const detailKey = readOptionalString(raw.detailKey, MAX_SHORT_TEXT_CHARS)
      const detailParams = readOptionalParams(raw.detailParams)
      const resetText = readOptionalString(raw.resetText, 64)
      const tone = readOptionalTone(raw.tone)
      if (
        !valueText
        || periodLabelKey === null
        || periodLabel === null
        || detailText === null
        || detailKey === null
        || detailParams === null
        || resetText === null
        || tone === null
      ) {
        return { ok: false, reason: 'invalid-gauge-fields' }
      }
      return {
        ok: true,
        body: {
          kind: 'gauge',
          percent,
          valueText,
          ...(periodLabelKey !== undefined ? { periodLabelKey } : {}),
          ...(periodLabel !== undefined ? { periodLabel } : {}),
          ...(detailText !== undefined ? { detailText } : {}),
          ...(detailKey !== undefined ? { detailKey } : {}),
          ...(detailParams !== undefined ? { detailParams } : {}),
          ...(resetText !== undefined ? { resetText } : {}),
          ...(tone !== undefined ? { tone } : {}),
        },
      }
    }

    case 'agenda': {
      if (!Array.isArray(raw.items) || raw.items.length > LAUNCHER_WIDGET_MAX_LIST_ITEMS)
        return { ok: false, reason: 'invalid-agenda-items' }
      const emptyMessageKey = readOptionalString(raw.emptyMessageKey, MAX_SHORT_TEXT_CHARS)
      if (emptyMessageKey === null)
        return { ok: false, reason: 'invalid-agenda-empty-key' }
      const items: LauncherWidgetAgendaItem[] = []
      for (const item of raw.items) {
        if (!isPlainObject(item))
          return { ok: false, reason: 'invalid-agenda-item' }
        const id = readRequiredString(item.id, 128)
        const title = readRequiredString(item.title, MAX_MEDIUM_TEXT_CHARS)
        const maskedTitleKey = readOptionalString(item.maskedTitleKey, MAX_SHORT_TEXT_CHARS)
        const timeText = readRequiredString(item.timeText, 64)
        const countdownText = readOptionalString(item.countdownText, 48)
        const calendarName = readOptionalString(item.calendarName, 80)
        const calendarTone = readOptionalTone(item.calendarTone)
        if (
          !id
          || !title
          || !timeText
          || maskedTitleKey === null
          || countdownText === null
          || calendarName === null
          || calendarTone === null
        ) {
          return { ok: false, reason: 'invalid-agenda-item-fields' }
        }
        if (item.meetingProvider !== undefined && (typeof item.meetingProvider !== 'string' || !VALID_MEETING_PROVIDERS.has(item.meetingProvider)))
          return { ok: false, reason: 'invalid-agenda-provider' }
        if (item.hasMeetingLink !== undefined && typeof item.hasMeetingLink !== 'boolean')
          return { ok: false, reason: 'invalid-agenda-link-flag' }
        if (item.inProgress !== undefined && typeof item.inProgress !== 'boolean')
          return { ok: false, reason: 'invalid-agenda-in-progress' }
        items.push({
          id,
          title,
          timeText,
          ...(maskedTitleKey !== undefined ? { maskedTitleKey } : {}),
          ...(countdownText !== undefined ? { countdownText } : {}),
          ...(calendarName !== undefined ? { calendarName } : {}),
          ...(calendarTone !== undefined ? { calendarTone } : {}),
          ...(item.meetingProvider !== undefined ? { meetingProvider: item.meetingProvider as LauncherWidgetAgendaItem['meetingProvider'] } : {}),
          ...(item.hasMeetingLink !== undefined ? { hasMeetingLink: item.hasMeetingLink } : {}),
          ...(item.inProgress !== undefined ? { inProgress: item.inProgress } : {}),
        })
      }
      return {
        ok: true,
        body: {
          kind: 'agenda',
          items,
          ...(emptyMessageKey !== undefined ? { emptyMessageKey } : {}),
        },
      }
    }

    case 'media': {
      if (typeof raw.playing !== 'boolean')
        return { ok: false, reason: 'invalid-media-playing' }
      const title = readRequiredString(raw.title, MAX_MEDIUM_TEXT_CHARS)
      const artist = readOptionalString(raw.artist, MAX_SHORT_TEXT_CHARS)
      const album = readOptionalString(raw.album, MAX_SHORT_TEXT_CHARS)
      const appName = readOptionalString(raw.appName, 80)
      const progress = readOptionalProgress(raw.progress)
      const positionSec = readOptionalFiniteNumber(raw.positionSec)
      const durationSec = readOptionalFiniteNumber(raw.durationSec)
      if (!title || artist === null || album === null || appName === null || progress === null || positionSec === null || durationSec === null)
        return { ok: false, reason: 'invalid-media-fields' }
      if (raw.canPrevious !== undefined && typeof raw.canPrevious !== 'boolean')
        return { ok: false, reason: 'invalid-media-can-previous' }
      if (raw.canNext !== undefined && typeof raw.canNext !== 'boolean')
        return { ok: false, reason: 'invalid-media-can-next' }
      let artworkUrl: string | undefined
      if (raw.artworkUrl !== undefined) {
        if (typeof raw.artworkUrl !== 'string' || !isSafeArtworkUrl(raw.artworkUrl))
          return { ok: false, reason: 'unsafe-media-artwork-url' }
        artworkUrl = raw.artworkUrl
      }
      return {
        ok: true,
        body: {
          kind: 'media',
          playing: raw.playing,
          title,
          ...(artist !== undefined ? { artist } : {}),
          ...(album !== undefined ? { album } : {}),
          ...(appName !== undefined ? { appName } : {}),
          ...(artworkUrl !== undefined ? { artworkUrl } : {}),
          ...(progress !== undefined ? { progress } : {}),
          ...(positionSec !== undefined ? { positionSec: Math.max(0, positionSec) } : {}),
          ...(durationSec !== undefined ? { durationSec: Math.max(0, durationSec) } : {}),
          ...(raw.canPrevious !== undefined ? { canPrevious: raw.canPrevious } : {}),
          ...(raw.canNext !== undefined ? { canNext: raw.canNext } : {}),
        },
      }
    }

    case 'weather': {
      const city = readRequiredString(raw.city, 80)
      const tempText = readRequiredString(raw.tempText, 32)
      const conditionIcon = readOptionalIcon(raw.conditionIcon)
      const conditionKey = readOptionalString(raw.conditionKey, MAX_SHORT_TEXT_CHARS)
      const conditionText = readOptionalString(raw.conditionText, 80)
      const highLowText = readOptionalString(raw.highLowText, 64)
      const feelsLikeText = readOptionalString(raw.feelsLikeText, 64)
      const activeHourIndex = readOptionalFiniteNumber(raw.activeHourIndex)
      if (
        !city
        || !tempText
        || !conditionIcon
        || typeof raw.unit !== 'string'
        || !VALID_WEATHER_UNITS.has(raw.unit)
        || conditionKey === null
        || conditionText === null
        || highLowText === null
        || feelsLikeText === null
        || activeHourIndex === null
      ) {
        return { ok: false, reason: 'invalid-weather-fields' }
      }
      let hourly: LauncherWidgetWeatherHour[] | undefined
      if (raw.hourly !== undefined) {
        if (!Array.isArray(raw.hourly) || raw.hourly.length > LAUNCHER_WIDGET_MAX_WEATHER_HOURS)
          return { ok: false, reason: 'invalid-weather-hourly' }
        hourly = []
        for (const slot of raw.hourly) {
          if (!isPlainObject(slot))
            return { ok: false, reason: 'invalid-weather-hour-slot' }
          const slotTime = readRequiredString(slot.timeText, 32)
          const slotTemp = readRequiredString(slot.tempText, 32)
          const slotIcon = readOptionalIcon(slot.conditionIcon)
          if (!slotTime || !slotTemp || !slotIcon)
            return { ok: false, reason: 'invalid-weather-hour-fields' }
          hourly.push({ timeText: slotTime, tempText: slotTemp, conditionIcon: slotIcon })
        }
      }
      return {
        ok: true,
        body: {
          kind: 'weather',
          city,
          tempText,
          conditionIcon,
          unit: raw.unit as 'C' | 'F',
          ...(conditionKey !== undefined ? { conditionKey } : {}),
          ...(conditionText !== undefined ? { conditionText } : {}),
          ...(highLowText !== undefined ? { highLowText } : {}),
          ...(feelsLikeText !== undefined ? { feelsLikeText } : {}),
          ...(hourly !== undefined ? { hourly } : {}),
          ...(activeHourIndex !== undefined ? { activeHourIndex: Math.max(0, Math.floor(activeHourIndex)) } : {}),
        },
      }
    }

    case 'flight': {
      const flightNumber = readRequiredString(raw.flightNumber, 32)
      const originCode = readRequiredString(raw.originCode, 16)
      const destinationCode = readRequiredString(raw.destinationCode, 16)
      const originTimeText = readOptionalString(raw.originTimeText, 32)
      const destinationTimeText = readOptionalString(raw.destinationTimeText, 32)
      const statusKey = readOptionalString(raw.statusKey, MAX_SHORT_TEXT_CHARS)
      const statusText = readOptionalString(raw.statusText, 64)
      const gate = readOptionalString(raw.gate, 32)
      const terminal = readOptionalString(raw.terminal, 32)
      const etaText = readOptionalString(raw.etaText, 48)
      const remainingText = readOptionalString(raw.remainingText, 48)
      const progress = readOptionalProgress(raw.progress)
      const tone = readOptionalTone(raw.tone)
      if (
        !flightNumber
        || !originCode
        || !destinationCode
        || originTimeText === null
        || destinationTimeText === null
        || statusKey === null
        || statusText === null
        || gate === null
        || terminal === null
        || etaText === null
        || remainingText === null
        || progress === null
        || tone === null
      ) {
        return { ok: false, reason: 'invalid-flight-fields' }
      }
      return {
        ok: true,
        body: {
          kind: 'flight',
          flightNumber,
          originCode,
          destinationCode,
          ...(originTimeText !== undefined ? { originTimeText } : {}),
          ...(destinationTimeText !== undefined ? { destinationTimeText } : {}),
          ...(statusKey !== undefined ? { statusKey } : {}),
          ...(statusText !== undefined ? { statusText } : {}),
          ...(gate !== undefined ? { gate } : {}),
          ...(terminal !== undefined ? { terminal } : {}),
          ...(etaText !== undefined ? { etaText } : {}),
          ...(remainingText !== undefined ? { remainingText } : {}),
          ...(progress !== undefined ? { progress } : {}),
          ...(tone !== undefined ? { tone } : {}),
        },
      }
    }

    case 'metric': {
      const value = readRequiredString(raw.value, 64)
      const unit = readOptionalString(raw.unit, 32)
      const labelKey = readOptionalString(raw.labelKey, MAX_SHORT_TEXT_CHARS)
      const label = readOptionalString(raw.label, MAX_SHORT_TEXT_CHARS)
      const sublabel = readOptionalString(raw.sublabel, MAX_MEDIUM_TEXT_CHARS)
      const sublabelKey = readOptionalString(raw.sublabelKey, MAX_SHORT_TEXT_CHARS)
      const sublabelParams = readOptionalParams(raw.sublabelParams)
      const trendText = readOptionalString(raw.trendText, 48)
      const progress = readOptionalProgress(raw.progress)
      const tone = readOptionalTone(raw.tone)
      if (
        !value
        || unit === null
        || labelKey === null
        || label === null
        || sublabel === null
        || sublabelKey === null
        || sublabelParams === null
        || trendText === null
        || progress === null
        || tone === null
      ) {
        return { ok: false, reason: 'invalid-metric-fields' }
      }
      if (raw.trend !== undefined && (typeof raw.trend !== 'string' || !VALID_METRIC_TRENDS.has(raw.trend)))
        return { ok: false, reason: 'invalid-metric-trend' }
      return {
        ok: true,
        body: {
          kind: 'metric',
          value,
          ...(unit !== undefined ? { unit } : {}),
          ...(labelKey !== undefined ? { labelKey } : {}),
          ...(label !== undefined ? { label } : {}),
          ...(sublabel !== undefined ? { sublabel } : {}),
          ...(sublabelKey !== undefined ? { sublabelKey } : {}),
          ...(sublabelParams !== undefined ? { sublabelParams } : {}),
          ...(raw.trend !== undefined ? { trend: raw.trend as LauncherWidgetMetricBody['trend'] } : {}),
          ...(trendText !== undefined ? { trendText } : {}),
          ...(progress !== undefined ? { progress } : {}),
          ...(tone !== undefined ? { tone } : {}),
        },
      }
    }

    case 'status': {
      if (typeof raw.state !== 'string' || !VALID_STATUS_STATES.has(raw.state))
        return { ok: false, reason: 'invalid-status-state' }
      const titleKey = readOptionalString(raw.titleKey, MAX_SHORT_TEXT_CHARS)
      const title = readOptionalString(raw.title, MAX_SHORT_TEXT_CHARS)
      const messageKey = readOptionalString(raw.messageKey, MAX_SHORT_TEXT_CHARS)
      const messageParams = readOptionalParams(raw.messageParams)
      const message = readOptionalString(raw.message, MAX_MEDIUM_TEXT_CHARS)
      const icon = readOptionalIcon(raw.icon)
      const ctaActionId = readOptionalString(raw.ctaActionId, 64)
      const ctaLabelKey = readOptionalString(raw.ctaLabelKey, MAX_SHORT_TEXT_CHARS)
      const ctaLabel = readOptionalString(raw.ctaLabel, 64)
      const tone = readOptionalTone(raw.tone)
      if (
        titleKey === null
        || title === null
        || messageKey === null
        || messageParams === null
        || message === null
        || icon === null
        || ctaActionId === null
        || ctaLabelKey === null
        || ctaLabel === null
        || tone === null
      ) {
        return { ok: false, reason: 'invalid-status-fields' }
      }
      return {
        ok: true,
        body: {
          kind: 'status',
          state: raw.state as LauncherWidgetStatusBody['state'],
          ...(titleKey !== undefined ? { titleKey } : {}),
          ...(title !== undefined ? { title } : {}),
          ...(messageKey !== undefined ? { messageKey } : {}),
          ...(messageParams !== undefined ? { messageParams } : {}),
          ...(message !== undefined ? { message } : {}),
          ...(icon !== undefined ? { icon } : {}),
          ...(ctaActionId !== undefined ? { ctaActionId } : {}),
          ...(ctaLabelKey !== undefined ? { ctaLabelKey } : {}),
          ...(ctaLabel !== undefined ? { ctaLabel } : {}),
          ...(tone !== undefined ? { tone } : {}),
        },
      }
    }
  }
}
