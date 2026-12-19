import { sanitizeInlineText } from './text-utils'

export interface WorldClockCityConfig {
  readonly id: string
  readonly city: string
  readonly timeZone: string
}

export interface FormattedWorldClockEntry {
  readonly id: string
  readonly city: string
  readonly timeZone: string
  readonly timeText: string
  readonly dateText: string
  readonly offsetText: string
  readonly dayRelationKey: 'yesterday' | 'today' | 'tomorrow'
  readonly isNight: boolean
  readonly copyText: string
}

export const WORLD_CLOCKS_MAX_CITIES = 12
export const WORLD_CLOCKS_PAGE_SIZE = 3

export const DEFAULT_WORLD_CLOCK_CITIES: readonly WorldClockCityConfig[] = Object.freeze([
  Object.freeze({ id: 'tokyo', city: 'Tokyo', timeZone: 'Asia/Tokyo' }),
  Object.freeze({ id: 'london', city: 'London', timeZone: 'Europe/London' }),
  Object.freeze({ id: 'new-york', city: 'New York', timeZone: 'America/New_York' })
])

export const PRESET_WORLD_CLOCK_CITIES: readonly WorldClockCityConfig[] = Object.freeze([
  ...DEFAULT_WORLD_CLOCK_CITIES,
  Object.freeze({ id: 'san-francisco', city: 'San Francisco', timeZone: 'America/Los_Angeles' }),
  Object.freeze({ id: 'shanghai', city: 'Shanghai', timeZone: 'Asia/Shanghai' }),
  Object.freeze({ id: 'singapore', city: 'Singapore', timeZone: 'Asia/Singapore' }),
  Object.freeze({ id: 'sydney', city: 'Sydney', timeZone: 'Australia/Sydney' }),
  Object.freeze({ id: 'berlin', city: 'Berlin', timeZone: 'Europe/Berlin' }),
  Object.freeze({ id: 'paris', city: 'Paris', timeZone: 'Europe/Paris' }),
  Object.freeze({ id: 'dubai', city: 'Dubai', timeZone: 'Asia/Dubai' }),
  Object.freeze({ id: 'seoul', city: 'Seoul', timeZone: 'Asia/Seoul' }),
  Object.freeze({ id: 'utc', city: 'UTC', timeZone: 'UTC' })
])

const PRESET_BY_ID = new Map<string, WorldClockCityConfig>(
  PRESET_WORLD_CLOCK_CITIES.map((city) => [city.id, city])
)

const PRESET_BY_TZ = new Map<string, WorldClockCityConfig>(
  PRESET_WORLD_CLOCK_CITIES.map((city) => [city.timeZone.toLowerCase(), city])
)

export function isValidIanaTimeZone(timeZone: string): boolean {
  if (!timeZone || typeof timeZone !== 'string' || timeZone.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0)
    return true
  } catch {
    return false
  }
}

function deriveCityFromTimeZone(timeZone: string): string {
  const segment = timeZone.split('/').pop() ?? timeZone
  return sanitizeInlineText(segment.replace(/_/g, ' '), 48) || sanitizeInlineText(timeZone, 48)
}

function normalizeCityId(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

/**
 * Normalizes `settings.cities` (canonical `{ id?, city, timeZone }`, also accepting `label`,
 * preset ids, raw IANA strings, or `settings.timeZones`) into 1..12 valid unique cities.
 */
export function resolveWorldClockCities(
  settings?: Record<string, unknown>
): WorldClockCityConfig[] {
  const raw = Array.isArray(settings?.cities)
    ? settings.cities
    : Array.isArray(settings?.timeZones)
      ? settings.timeZones
      : null
  if (!raw || raw.length === 0) {
    return [...DEFAULT_WORLD_CLOCK_CITIES]
  }

  const resolved: WorldClockCityConfig[] = []
  const seen = new Set<string>()
  const usedIds = new Set<string>()

  for (const entry of raw) {
    if (resolved.length >= WORLD_CLOCKS_MAX_CITIES) break

    let candidate: WorldClockCityConfig | null = null
    if (typeof entry === 'string') {
      const trimmed = sanitizeInlineText(entry, 64)
      if (!trimmed) continue
      const byId = PRESET_BY_ID.get(trimmed.toLowerCase())
      if (byId) {
        candidate = byId
      } else if (isValidIanaTimeZone(trimmed)) {
        const byTz = PRESET_BY_TZ.get(trimmed.toLowerCase())
        candidate = byTz ?? {
          id: normalizeCityId(trimmed) || `tz-${resolved.length}`,
          city: deriveCityFromTimeZone(trimmed),
          timeZone: trimmed
        }
      }
    } else if (entry && typeof entry === 'object') {
      const record = entry as Record<string, unknown>
      const rawTz = sanitizeInlineText(record.timeZone, 64)
      const rawId = sanitizeInlineText(record.id, 64)
      const rawName = sanitizeInlineText(record.city, 48) || sanitizeInlineText(record.label, 48)
      const preset =
        (rawId ? PRESET_BY_ID.get(rawId.toLowerCase()) : undefined) ??
        (rawTz ? PRESET_BY_TZ.get(rawTz.toLowerCase()) : undefined)

      if (rawTz && isValidIanaTimeZone(rawTz)) {
        const city = rawName || preset?.city || deriveCityFromTimeZone(rawTz)
        candidate = {
          id: normalizeCityId(rawId || preset?.id || rawTz) || `city-${resolved.length}`,
          city,
          timeZone: rawTz
        }
      } else if (preset) {
        candidate = {
          id: preset.id,
          city: rawName || preset.city,
          timeZone: preset.timeZone
        }
      }
    }

    if (!candidate) continue
    const dedupeKey = `${candidate.id}:${candidate.timeZone.toLowerCase()}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    let uniqueId = candidate.id
    if (usedIds.has(uniqueId)) {
      const suffix = `-${resolved.length}`
      uniqueId = `${uniqueId.slice(0, Math.max(1, 48 - suffix.length))}${suffix}`
    }
    usedIds.add(uniqueId)
    resolved.push(uniqueId === candidate.id ? candidate : { ...candidate, id: uniqueId })
  }

  return resolved.length > 0 ? resolved : [...DEFAULT_WORLD_CLOCK_CITIES]
}

function readTimeZoneParts(
  date: Date,
  timeZone: string
): {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
} {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  })
  const parts = formatter.formatToParts(date)
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? 0)
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second')
  }
}

function getTimeZoneOffsetMinutes(date: Date, timeZone: string): number {
  const p = readTimeZoneParts(date, timeZone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return Math.round((asUtc - date.getTime()) / 60_000)
}

function formatOffsetDelta(deltaMinutes: number): string {
  if (deltaMinutes === 0) return '0h'
  const sign = deltaMinutes > 0 ? '+' : '-'
  const abs = Math.abs(deltaMinutes)
  const hours = Math.floor(abs / 60)
  const minutes = abs % 60
  if (minutes === 0) return `${sign}${hours}h`
  return `${sign}${hours}h${String(minutes).padStart(2, '0')}m`
}

export function formatWorldClockEntry(
  city: WorldClockCityConfig,
  nowMs: number,
  locale: string,
  localTimeZone?: string
): FormattedWorldClockEntry {
  const date = new Date(nowMs)
  const safeLocale = locale || 'en-US'
  const referenceTz = localTimeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

  const targetParts = readTimeZoneParts(date, city.timeZone)
  const localParts = readTimeZoneParts(date, referenceTz)

  const safeCity = sanitizeInlineText(city.city, 48) || deriveCityFromTimeZone(city.timeZone)
  const timeText = `${String(targetParts.hour).padStart(2, '0')}:${String(targetParts.minute).padStart(2, '0')}`
  const dateText =
    sanitizeInlineText(
      new Intl.DateTimeFormat(safeLocale, {
        timeZone: city.timeZone,
        month: 'short',
        day: 'numeric'
      }).format(date),
      48
    ) || `${targetParts.month}/${targetParts.day}`

  const targetOffsetMin = getTimeZoneOffsetMinutes(date, city.timeZone)
  const localOffsetMin = getTimeZoneOffsetMinutes(date, referenceTz)
  const deltaMin = targetOffsetMin - localOffsetMin

  const targetDay = Date.UTC(targetParts.year, targetParts.month - 1, targetParts.day)
  const localDay = Date.UTC(localParts.year, localParts.month - 1, localParts.day)
  const dayRelationKey: FormattedWorldClockEntry['dayRelationKey'] =
    targetDay > localDay ? 'tomorrow' : targetDay < localDay ? 'yesterday' : 'today'

  return {
    id: city.id,
    city: safeCity,
    timeZone: city.timeZone,
    timeText,
    dateText,
    offsetText: formatOffsetDelta(deltaMin),
    dayRelationKey,
    isNight: targetParts.hour < 6 || targetParts.hour >= 18,
    copyText: `${safeCity} ${timeText} (${dateText})`
  }
}
