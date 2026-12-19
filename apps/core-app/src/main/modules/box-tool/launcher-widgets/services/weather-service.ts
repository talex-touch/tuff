import type {
  LauncherWidgetWeatherCityOption,
  LauncherWidgetWeatherLocation
} from '@talex-touch/utils/core-box/launcher-widgets'
import type { NetworkRequestOptions, NetworkResponse } from '@talex-touch/utils/network'
import { normalizeWeatherLocation } from '@talex-touch/utils/core-box/launcher-widgets'
import { getNetworkService } from '../../../network/network-service'
import { sanitizeInlineText } from '../text-utils'

export const OPEN_METEO_FORECAST_URL = 'https://api.open-meteo.com/v1/forecast'
export const OPEN_METEO_GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search'

export const WEATHER_MIN_CACHE_TTL_MS = 15 * 60 * 1000
export const WEATHER_MAX_CACHE_TTL_MS = 60 * 60 * 1000
export const WEATHER_MAX_CACHE_ENTRIES = 16
export const WEATHER_GEOCODE_CACHE_TTL_MS = 10 * 60 * 1000
export const WEATHER_GEOCODE_MAX_CACHE_ENTRIES = 32
export const WEATHER_REQUEST_TIMEOUT_MS = 8_000
export const WEATHER_REFRESH_COOLDOWN_MS = 15_000
export const WEATHER_MAX_HOURLY_SLOTS = 6

export type WeatherTemperatureUnit = 'celsius' | 'fahrenheit'

export interface LauncherWidgetNetworkClient {
  request: (options: NetworkRequestOptions) => Promise<NetworkResponse<unknown>>
}

export interface WeatherHourlySlotData {
  timeIso: string
  timeText: string
  temperatureC: number
  apparentTempC?: number
  weatherCode: number
  isDay: boolean
}

export interface WeatherForecastData {
  city: string
  country?: string
  latitude: number
  longitude: number
  timeZone?: string
  currentTempC: number
  apparentTempC?: number
  weatherCode: number
  isDay: boolean
  highTempC?: number
  lowTempC?: number
  hourly: WeatherHourlySlotData[]
  fetchedAt: number
  expiresAt: number
}

export type WeatherForecastResult =
  | {
      ok: true
      data: WeatherForecastData
      fromCache: boolean
      rateLimited?: boolean
    }
  | {
      ok: false
      code: 'WEATHER_FETCH_FAILED' | 'WEATHER_RESPONSE_INVALID'
      messageKey: string
    }

export interface WeatherCitySearchResult {
  ok: boolean
  items: LauncherWidgetWeatherCityOption[]
  code?: string
  messageKey?: string
}

export interface WeatherServiceDeps {
  networkClient?: LauncherWidgetNetworkClient
  now?: () => number
  minCacheTtlMs?: number
  maxCacheTtlMs?: number
  maxCacheEntries?: number
  refreshCooldownMs?: number
  timeoutMs?: number
}

interface ForecastCacheEntry {
  data: WeatherForecastData
  fetchedAt: number
  expiresAt: number
}

interface GeocodeCacheEntry {
  items: LauncherWidgetWeatherCityOption[]
  expiresAt: number
}

interface OpenMeteoForecastPayload {
  timezone?: unknown
  current?: {
    time?: unknown
    temperature_2m?: unknown
    apparent_temperature?: unknown
    weather_code?: unknown
    is_day?: unknown
  }
  hourly?: {
    time?: unknown
    temperature_2m?: unknown
    apparent_temperature?: unknown
    weather_code?: unknown
    is_day?: unknown
  }
  daily?: {
    temperature_2m_max?: unknown
    temperature_2m_min?: unknown
  }
}

interface OpenMeteoGeocodingItem {
  id?: unknown
  name?: unknown
  country?: unknown
  admin1?: unknown
  latitude?: unknown
  longitude?: unknown
  timezone?: unknown
}

function defaultNetworkClient(): LauncherWidgetNetworkClient {
  return {
    request: (options: NetworkRequestOptions) => getNetworkService().request<unknown>(options)
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readHeaderValue(
  headers: Record<string, string> | undefined,
  name: string
): string | undefined {
  if (!headers) return undefined
  const lowerTarget = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerTarget) {
      return value
    }
  }
  return undefined
}

/**
 * Extracts cache TTL hints from HTTP `Cache-Control` (`max-age` / `s-maxage`) or `Expires`.
 */
export function parseServerCacheTtlMs(
  headers: Record<string, string> | undefined,
  nowMs: number
): number | null {
  const cacheControl = readHeaderValue(headers, 'cache-control')
  if (cacheControl) {
    const match = /(?:^|,)\s*(?:s-maxage|max-age)\s*=\s*(\d+)/i.exec(cacheControl)
    if (match?.[1]) {
      const seconds = Number.parseInt(match[1], 10)
      if (Number.isFinite(seconds) && seconds > 0) {
        return seconds * 1000
      }
    }
  }

  const expires = readHeaderValue(headers, 'expires')
  if (expires) {
    const parsedMs = Date.parse(expires)
    if (Number.isFinite(parsedMs) && parsedMs > nowMs) {
      return parsedMs - nowMs
    }
  }

  return null
}

/**
 * Converts a Celsius temperature into the requested display unit.
 */
export function convertCelsiusTemperature(tempC: number, unit: WeatherTemperatureUnit): number {
  return unit === 'fahrenheit' ? (tempC * 9) / 5 + 32 : tempC
}

/**
 * Formats a Celsius reading into a compact display string (e.g. `18°` or `64°`).
 */
export function formatWeatherTemperature(tempC: number, unit: WeatherTemperatureUnit): string {
  return `${Math.round(convertCelsiusTemperature(tempC, unit))}°`
}

/**
 * Maps an Open-Meteo WMO weather interpretation code + day/night flag into a verified
 * Remix Icon token (`@iconify-json/ri`) and canonical `corebox.widgets.weather.condition.*` key.
 */
export function mapWmoWeatherCondition(
  weatherCode: number,
  isDay: boolean
): { icon: string; conditionKey: string } {
  const code = Number.isFinite(weatherCode) ? Math.trunc(weatherCode) : -1
  if (code === 0) {
    return {
      icon: isDay ? 'i-ri-sun-line' : 'i-ri-moon-clear-line',
      conditionKey: 'corebox.widgets.weather.condition.clear'
    }
  }
  if (code === 1 || code === 2) {
    return {
      icon: isDay ? 'i-ri-sun-cloudy-line' : 'i-ri-moon-cloudy-line',
      conditionKey: 'corebox.widgets.weather.condition.partlyCloudy'
    }
  }
  if (code === 3) {
    return {
      icon: 'i-ri-cloudy-line',
      conditionKey: 'corebox.widgets.weather.condition.cloudy'
    }
  }
  if (code === 45 || code === 48) {
    return {
      icon: 'i-ri-mist-line',
      conditionKey: 'corebox.widgets.weather.condition.fog'
    }
  }
  if (code === 51 || code === 53 || code === 55 || code === 56 || code === 57) {
    return {
      icon: 'i-ri-drizzle-line',
      conditionKey: 'corebox.widgets.weather.condition.drizzle'
    }
  }
  if (
    code === 61 ||
    code === 63 ||
    code === 65 ||
    code === 66 ||
    code === 67 ||
    code === 80 ||
    code === 81 ||
    code === 82
  ) {
    return {
      icon: 'i-ri-rainy-line',
      conditionKey: 'corebox.widgets.weather.condition.rain'
    }
  }
  if (code === 71 || code === 73 || code === 75 || code === 77 || code === 85 || code === 86) {
    return {
      icon: 'i-ri-snowy-line',
      conditionKey: 'corebox.widgets.weather.condition.snow'
    }
  }
  if (code === 95 || code === 96 || code === 99) {
    return {
      icon: 'i-ri-thunderstorms-line',
      conditionKey: 'corebox.widgets.weather.condition.thunderstorm'
    }
  }
  return {
    icon: isDay ? 'i-ri-sun-cloudy-line' : 'i-ri-moon-cloudy-line',
    conditionKey: 'corebox.widgets.weather.condition.cloudy'
  }
}

function formatHourLabel(timeIso: string): string {
  const match = /T(\d{2}:\d{2})/.exec(timeIso)
  if (match?.[1]) {
    return match[1]
  }
  return sanitizeInlineText(timeIso, 16) || '--:--'
}

function extractUpcomingHourlySlots(
  payload: OpenMeteoForecastPayload,
  currentTimeIso: string | undefined,
  defaultIsDay: boolean
): WeatherHourlySlotData[] {
  const hourly = payload.hourly
  if (!hourly || !Array.isArray(hourly.time) || !Array.isArray(hourly.temperature_2m)) {
    return []
  }

  const times = hourly.time
  const temps = hourly.temperature_2m
  const apparents = Array.isArray(hourly.apparent_temperature) ? hourly.apparent_temperature : []
  const codes = Array.isArray(hourly.weather_code) ? hourly.weather_code : []
  const isDays = Array.isArray(hourly.is_day) ? hourly.is_day : []

  const currentHourPrefix =
    typeof currentTimeIso === 'string' && currentTimeIso.length >= 13
      ? currentTimeIso.slice(0, 13)
      : ''

  let startIndex = 0
  if (currentHourPrefix) {
    const matchedIndex = times.findIndex(
      (entry) => typeof entry === 'string' && entry.slice(0, 13) >= currentHourPrefix
    )
    if (matchedIndex >= 0) {
      startIndex = matchedIndex
    }
  }

  const slots: WeatherHourlySlotData[] = []
  for (let i = startIndex; i < times.length && slots.length < WEATHER_MAX_HOURLY_SLOTS; i += 1) {
    const timeRaw = times[i]
    const tempRaw = readFiniteNumber(temps[i])
    if (typeof timeRaw !== 'string' || tempRaw === undefined) {
      continue
    }
    const timeIso = sanitizeInlineText(timeRaw, 32)
    if (!timeIso) continue
    const apparentTempC = readFiniteNumber(apparents[i])
    const weatherCode = readFiniteNumber(codes[i]) ?? 0
    const isDayVal = isDays[i]
    const isDay =
      typeof isDayVal === 'number'
        ? isDayVal !== 0
        : typeof isDayVal === 'boolean'
          ? isDayVal
          : defaultIsDay

    slots.push({
      timeIso,
      timeText: formatHourLabel(timeIso),
      temperatureC: tempRaw,
      ...(apparentTempC !== undefined ? { apparentTempC } : {}),
      weatherCode,
      isDay
    })
  }

  return slots
}

function buildLocationCacheKey(location: LauncherWidgetWeatherLocation): string {
  return `${location.latitude.toFixed(4)},${location.longitude.toFixed(4)},${location.timeZone ?? 'auto'}`
}

function setBoundedLru<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  if (map.has(key)) {
    map.delete(key)
  }
  while (map.size >= maxEntries) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
  map.set(key, value)
}

/**
 * Main-process Open-Meteo weather forecast and city geocoding service.
 *
 * Compliance invariants:
 * - Uses `getNetworkService().request(...)` exclusively (ZERO direct `fetch`/`axios`).
 * - ZERO IP/GPS geolocation: fetches ONLY for an explicitly provided `LauncherWidgetWeatherLocation`.
 * - Enforces >= 15-minute forecast cache TTL, respects server cache headers up to 60m,
 *   and bounds memory caches with LRU eviction.
 */
export class WeatherService {
  private readonly networkClient: LauncherWidgetNetworkClient
  private readonly now: () => number
  private readonly minCacheTtlMs: number
  private readonly maxCacheTtlMs: number
  private readonly maxCacheEntries: number
  private readonly refreshCooldownMs: number
  private readonly timeoutMs: number

  private readonly forecastCache = new Map<string, ForecastCacheEntry>()
  private readonly inFlightForecasts = new Map<string, Promise<WeatherForecastResult>>()
  private readonly geocodeCache = new Map<string, GeocodeCacheEntry>()

  constructor(deps: WeatherServiceDeps = {}) {
    this.networkClient = deps.networkClient ?? defaultNetworkClient()
    this.now = deps.now ?? Date.now
    this.minCacheTtlMs = Math.max(
      WEATHER_MIN_CACHE_TTL_MS,
      Math.floor(deps.minCacheTtlMs ?? WEATHER_MIN_CACHE_TTL_MS)
    )
    this.maxCacheTtlMs = Math.max(
      this.minCacheTtlMs,
      Math.floor(deps.maxCacheTtlMs ?? WEATHER_MAX_CACHE_TTL_MS)
    )
    this.maxCacheEntries = Math.max(
      1,
      Math.floor(deps.maxCacheEntries ?? WEATHER_MAX_CACHE_ENTRIES)
    )
    this.refreshCooldownMs = Math.max(
      0,
      Math.floor(deps.refreshCooldownMs ?? WEATHER_REFRESH_COOLDOWN_MS)
    )
    this.timeoutMs = Math.max(1_000, Math.floor(deps.timeoutMs ?? WEATHER_REQUEST_TIMEOUT_MS))
  }

  invalidateCache(): void {
    this.forecastCache.clear()
    this.inFlightForecasts.clear()
  }

  getForecastCacheSize(): number {
    return this.forecastCache.size
  }

  async getForecast(
    location: LauncherWidgetWeatherLocation,
    options: { forceRefresh?: boolean; signal?: AbortSignal } = {}
  ): Promise<WeatherForecastResult> {
    const normalized = normalizeWeatherLocation(location)
    if (!normalized) {
      return {
        ok: false,
        code: 'WEATHER_RESPONSE_INVALID',
        messageKey: 'corebox.widgets.degraded.weatherUnavailable'
      }
    }

    const cacheKey = buildLocationCacheKey(normalized)
    const nowMs = this.now()
    const cached = this.forecastCache.get(cacheKey)

    if (cached) {
      // Touch LRU ordering
      this.forecastCache.delete(cacheKey)
      this.forecastCache.set(cacheKey, cached)

      const isFresh = nowMs < cached.expiresAt
      if (!options.forceRefresh && isFresh) {
        return {
          ok: true,
          data: {
            ...cached.data,
            city: normalized.city,
            ...(normalized.country !== undefined ? { country: normalized.country } : {})
          },
          fromCache: true
        }
      }

      if (options.forceRefresh && nowMs - cached.fetchedAt < this.refreshCooldownMs) {
        return {
          ok: true,
          data: {
            ...cached.data,
            city: normalized.city,
            ...(normalized.country !== undefined ? { country: normalized.country } : {})
          },
          fromCache: true,
          rateLimited: true
        }
      }
    }

    const existingInFlight = this.inFlightForecasts.get(cacheKey)
    if (existingInFlight && !options.forceRefresh) {
      return await existingInFlight
    }

    const fetchPromise = this.fetchForecastFromUpstream(normalized, cacheKey, options.signal)
    this.inFlightForecasts.set(cacheKey, fetchPromise)
    try {
      return await fetchPromise
    } finally {
      if (this.inFlightForecasts.get(cacheKey) === fetchPromise) {
        this.inFlightForecasts.delete(cacheKey)
      }
    }
  }

  async searchCities(
    rawQuery: string,
    options: { limit?: number; locale?: string; signal?: AbortSignal } = {}
  ): Promise<WeatherCitySearchResult> {
    const query = sanitizeInlineText(rawQuery, 80)
    if (query.length < 2) {
      return { ok: true, items: [] }
    }

    const limit = Math.max(1, Math.min(10, Math.floor(options.limit ?? 6)))
    const language =
      typeof options.locale === 'string' && options.locale.toLowerCase().startsWith('zh')
        ? 'zh'
        : 'en'
    const cacheKey = `${language}:${limit}:${query.toLowerCase()}`
    const nowMs = this.now()

    const cached = this.geocodeCache.get(cacheKey)
    if (cached && nowMs < cached.expiresAt) {
      this.geocodeCache.delete(cacheKey)
      this.geocodeCache.set(cacheKey, cached)
      return {
        ok: true,
        items: cached.items.map((item) => ({ ...item }))
      }
    }

    let response: NetworkResponse<unknown>
    try {
      response = await this.networkClient.request({
        method: 'GET',
        url: OPEN_METEO_GEOCODING_URL,
        query: {
          name: query,
          count: limit,
          language,
          format: 'json'
        },
        timeoutMs: this.timeoutMs,
        signal: options.signal,
        responseType: 'json',
        retryPolicy: {
          maxRetries: 1,
          baseDelayMs: 300,
          maxDelayMs: 1_000,
          retryOnNetworkError: true,
          retryOnTimeout: true
        },
        cooldownPolicy: {
          key: 'launcher-widgets:weather-geocode',
          failureThreshold: 2,
          cooldownMs: 15_000,
          autoResetOnSuccess: true
        }
      })
    } catch {
      return {
        ok: false,
        items: [],
        code: 'WEATHER_GEOCODE_FAILED',
        messageKey: 'corebox.widgets.degraded.weatherSearchFailed'
      }
    }

    const rawResults = isPlainRecord(response.data) ? response.data.results : undefined
    if (!Array.isArray(rawResults)) {
      setBoundedLru(
        this.geocodeCache,
        cacheKey,
        { items: [], expiresAt: nowMs + WEATHER_GEOCODE_CACHE_TTL_MS },
        WEATHER_GEOCODE_MAX_CACHE_ENTRIES
      )
      return { ok: true, items: [] }
    }

    const items: LauncherWidgetWeatherCityOption[] = []
    const seenIds = new Set<string>()
    for (let i = 0; i < rawResults.length && items.length < limit; i += 1) {
      const entry = rawResults[i] as OpenMeteoGeocodingItem
      if (!isPlainRecord(entry)) continue

      const normalizedLoc = normalizeWeatherLocation({
        city: typeof entry.name === 'string' ? sanitizeInlineText(entry.name, 80) : '',
        country:
          typeof entry.country === 'string' ? sanitizeInlineText(entry.country, 80) : undefined,
        latitude: entry.latitude,
        longitude: entry.longitude,
        timeZone:
          typeof entry.timezone === 'string' ? sanitizeInlineText(entry.timezone, 80) : undefined
      })
      if (!normalizedLoc) continue

      const rawId =
        typeof entry.id === 'number' && Number.isFinite(entry.id)
          ? String(Math.trunc(entry.id))
          : `${normalizedLoc.latitude},${normalizedLoc.longitude}`
      if (seenIds.has(rawId)) continue
      seenIds.add(rawId)

      const region =
        typeof entry.admin1 === 'string'
          ? sanitizeInlineText(entry.admin1, 80) || undefined
          : undefined

      items.push({
        id: rawId,
        ...normalizedLoc,
        ...(region !== undefined ? { region } : {})
      })
    }

    setBoundedLru(
      this.geocodeCache,
      cacheKey,
      { items, expiresAt: nowMs + WEATHER_GEOCODE_CACHE_TTL_MS },
      WEATHER_GEOCODE_MAX_CACHE_ENTRIES
    )

    return {
      ok: true,
      items: items.map((item) => ({ ...item }))
    }
  }

  private async fetchForecastFromUpstream(
    location: LauncherWidgetWeatherLocation,
    cacheKey: string,
    signal?: AbortSignal
  ): Promise<WeatherForecastResult> {
    let response: NetworkResponse<unknown>
    try {
      response = await this.networkClient.request({
        method: 'GET',
        url: OPEN_METEO_FORECAST_URL,
        query: {
          latitude: location.latitude.toFixed(4),
          longitude: location.longitude.toFixed(4),
          current: 'temperature_2m,apparent_temperature,weather_code,is_day',
          hourly: 'temperature_2m,apparent_temperature,weather_code,is_day',
          daily: 'temperature_2m_max,temperature_2m_min',
          temperature_unit: 'celsius',
          forecast_days: 2,
          timezone: location.timeZone ?? 'auto'
        },
        timeoutMs: this.timeoutMs,
        signal,
        responseType: 'json',
        retryPolicy: {
          maxRetries: 1,
          baseDelayMs: 400,
          maxDelayMs: 1_500,
          retryOnNetworkError: true,
          retryOnTimeout: true
        },
        cooldownPolicy: {
          key: 'launcher-widgets:weather-forecast',
          failureThreshold: 2,
          cooldownMs: 30_000,
          autoResetOnSuccess: true
        }
      })
    } catch {
      return {
        ok: false,
        code: 'WEATHER_FETCH_FAILED',
        messageKey: 'corebox.widgets.degraded.weatherUnavailable'
      }
    }

    const payload = response.data as OpenMeteoForecastPayload | undefined
    if (!isPlainRecord(payload) || !isPlainRecord(payload.current)) {
      return {
        ok: false,
        code: 'WEATHER_RESPONSE_INVALID',
        messageKey: 'corebox.widgets.degraded.weatherUnavailable'
      }
    }

    const currentTempC = readFiniteNumber(payload.current.temperature_2m)
    if (currentTempC === undefined) {
      return {
        ok: false,
        code: 'WEATHER_RESPONSE_INVALID',
        messageKey: 'corebox.widgets.degraded.weatherUnavailable'
      }
    }

    const nowMs = this.now()
    const apparentTempC = readFiniteNumber(payload.current.apparent_temperature)
    const weatherCode = readFiniteNumber(payload.current.weather_code) ?? 0
    const rawIsDay = payload.current.is_day
    const isDay = typeof rawIsDay === 'number' ? rawIsDay !== 0 : rawIsDay !== false
    const currentTimeIso =
      typeof payload.current.time === 'string' ? payload.current.time : undefined

    const dailyMax =
      isPlainRecord(payload.daily) && Array.isArray(payload.daily.temperature_2m_max)
        ? readFiniteNumber(payload.daily.temperature_2m_max[0])
        : undefined
    const dailyMin =
      isPlainRecord(payload.daily) && Array.isArray(payload.daily.temperature_2m_min)
        ? readFiniteNumber(payload.daily.temperature_2m_min[0])
        : undefined

    const hourly = extractUpcomingHourlySlots(payload, currentTimeIso, isDay)
    const serverTtlMs = parseServerCacheTtlMs(response.headers, nowMs)
    const effectiveTtlMs = Math.min(
      this.maxCacheTtlMs,
      Math.max(this.minCacheTtlMs, serverTtlMs ?? this.minCacheTtlMs)
    )
    const expiresAt = nowMs + effectiveTtlMs

    const resolvedTz =
      location.timeZone ??
      (typeof payload.timezone === 'string'
        ? sanitizeInlineText(payload.timezone, 80) || undefined
        : undefined)

    const data: WeatherForecastData = {
      city: location.city,
      ...(location.country !== undefined ? { country: location.country } : {}),
      latitude: location.latitude,
      longitude: location.longitude,
      ...(resolvedTz !== undefined ? { timeZone: resolvedTz } : {}),
      currentTempC,
      ...(apparentTempC !== undefined ? { apparentTempC } : {}),
      weatherCode,
      isDay,
      ...(dailyMax !== undefined ? { highTempC: dailyMax } : {}),
      ...(dailyMin !== undefined ? { lowTempC: dailyMin } : {}),
      hourly,
      fetchedAt: nowMs,
      expiresAt
    }

    setBoundedLru(
      this.forecastCache,
      cacheKey,
      { data, fetchedAt: nowMs, expiresAt },
      this.maxCacheEntries
    )

    return {
      ok: true,
      data,
      fromCache: false
    }
  }
}
