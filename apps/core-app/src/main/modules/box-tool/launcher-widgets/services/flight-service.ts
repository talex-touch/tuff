import type {
  LauncherWidgetFlightLocalConfig,
  LauncherWidgetTone
} from '@talex-touch/utils/core-box/launcher-widgets'
import type { NetworkRequestOptions, NetworkResponse } from '@talex-touch/utils/network'
import type { LauncherWidgetNetworkClient } from './weather-service'
import process from 'node:process'
import {
  normalizeFlightFeedUrl,
  normalizeFlightNumber
} from '@talex-touch/utils/core-box/launcher-widgets'
import { getNetworkService } from '../../../network/network-service'
import { sanitizeInlineText } from '../text-utils'

export const FLIGHT_CACHE_MAX_ENTRIES = 128
export const FLIGHT_MATCH_CACHE_TTL_MS = 5 * 60 * 1000
export const FLIGHT_MISS_CACHE_TTL_MS = 24 * 60 * 60 * 1000
export const FLIGHT_REFRESH_COOLDOWN_MS = 30 * 1000
export const FLIGHT_REQUEST_TIMEOUT_MS = 8_000

export type FlightStatusKind =
  | 'scheduled'
  | 'boarding'
  | 'departed'
  | 'in-flight'
  | 'landed'
  | 'delayed'
  | 'cancelled'
  | 'diverted'

export interface FlightStatusData {
  flightNumber: string
  originCode: string
  destinationCode: string
  originTimeText?: string
  destinationTimeText?: string
  status: FlightStatusKind
  statusKey: string
  tone: LauncherWidgetTone
  gate?: string
  terminal?: string
  etaText?: string
  remainingText?: string
  progress?: number
  fetchedAt: number
}

export type FlightLookupResult =
  | {
      kind: 'found'
      data: FlightStatusData
      fromCache: boolean
      rateLimited?: boolean
    }
  | {
      kind: 'not-found'
      flightNumber: string
      fromCache: boolean
      rateLimited?: boolean
    }
  | {
      kind: 'unavailable'
      flightNumber: string
      reasonCode: 'FLIGHT_FEED_UNCONFIGURED' | 'FLIGHT_FEED_UNAVAILABLE'
      rateLimited?: boolean
    }

export interface FlightServiceDeps {
  networkClient?: LauncherWidgetNetworkClient
  getEnvFeedUrl?: () => string | undefined
  now?: () => number
  maxCacheEntries?: number
  matchCacheTtlMs?: number
  missCacheTtlMs?: number
  refreshCooldownMs?: number
  timeoutMs?: number
}

type FlightCacheEntry =
  | {
      kind: 'found'
      data: FlightStatusData
      fetchedAt: number
      expiresAt: number
    }
  | {
      kind: 'not-found'
      flightNumber: string
      fetchedAt: number
      expiresAt: number
    }

function defaultNetworkClient(): LauncherWidgetNetworkClient {
  return {
    request: (options: NetworkRequestOptions) => getNetworkService().request<unknown>(options)
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sanitizeAirportCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = sanitizeInlineText(raw, 8)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
  if (cleaned.length < 3 || cleaned.length > 4) return null
  return cleaned
}

function normalizeFlightStatusKind(raw: unknown): FlightStatusKind {
  const token =
    typeof raw === 'string'
      ? raw
          .trim()
          .toLowerCase()
          .replace(/[\s_]+/g, '-')
      : ''
  switch (token) {
    case 'scheduled':
    case 'on-time':
    case 'ontime':
      return 'scheduled'
    case 'boarding':
      return 'boarding'
    case 'departed':
    case 'taxiing':
      return 'departed'
    case 'in-flight':
    case 'en-route':
    case 'enroute':
    case 'airborne':
    case 'active':
      return 'in-flight'
    case 'landed':
    case 'arrived':
      return 'landed'
    case 'delayed':
      return 'delayed'
    case 'cancelled':
    case 'canceled':
      return 'cancelled'
    case 'diverted':
      return 'diverted'
    default:
      return 'scheduled'
  }
}

function mapFlightStatusMeta(status: FlightStatusKind): {
  statusKey: string
  tone: LauncherWidgetTone
} {
  switch (status) {
    case 'boarding':
      return { statusKey: 'corebox.widgets.flight.status.boarding', tone: 'primary' }
    case 'departed':
      return { statusKey: 'corebox.widgets.flight.status.departed', tone: 'info' }
    case 'in-flight':
      return { statusKey: 'corebox.widgets.flight.status.inFlight', tone: 'success' }
    case 'landed':
      return { statusKey: 'corebox.widgets.flight.status.landed', tone: 'success' }
    case 'delayed':
      return { statusKey: 'corebox.widgets.flight.status.delayed', tone: 'warning' }
    case 'cancelled':
      return { statusKey: 'corebox.widgets.flight.status.cancelled', tone: 'danger' }
    case 'diverted':
      return { statusKey: 'corebox.widgets.flight.status.diverted', tone: 'danger' }
    case 'scheduled':
    default:
      return { statusKey: 'corebox.widgets.flight.status.scheduled', tone: 'info' }
  }
}

function formatAirportClock(
  rawTime: unknown,
  rawTimeZone: unknown
): {
  text?: string
  epochMs?: number
} {
  if (typeof rawTime !== 'string') return {}
  const trimmed = sanitizeInlineText(rawTime, 64)
  if (!trimmed) return {}

  if (/^\d{1,2}:\d{2}(?:\s?[AP]M)?$/i.test(trimmed)) {
    return { text: trimmed }
  }

  const epochMs = Date.parse(trimmed)
  if (!Number.isFinite(epochMs)) {
    return {}
  }

  const tzCandidate =
    typeof rawTimeZone === 'string' ? sanitizeInlineText(rawTimeZone, 80) : undefined
  let timeZone = 'UTC'
  if (tzCandidate) {
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: tzCandidate })
      timeZone = tzCandidate
    } catch {
      timeZone = 'UTC'
    }
  }

  try {
    const formatted = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone
    }).format(new Date(epochMs))
    return { text: formatted, epochMs }
  } catch {
    return { epochMs }
  }
}

function formatRemainingDuration(remainingMs: number): string | undefined {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return undefined
  const totalMinutes = Math.max(1, Math.round(remainingMs / 60_000))
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours === 0) return `${minutes}m`
  if (minutes === 0) return `${hours}h`
  return `${hours}h ${minutes}m`
}

function buildFlightFeedRequest(
  feedUrl: string,
  flightNumber: string
): { url: string; query?: Record<string, string> } {
  const placeholderRe = /(?:\{flight\}|%7Bflight%7D)/gi
  if (placeholderRe.test(feedUrl)) {
    return {
      url: feedUrl.replace(placeholderRe, encodeURIComponent(flightNumber))
    }
  }
  return {
    url: feedUrl,
    query: { flight: flightNumber }
  }
}

/**
 * Builds the canonical external FlightAware tracking URL for a normalized flight number.
 */
export function buildFlightTrackerWebUrl(flightNumber: string): string | null {
  const normalized = normalizeFlightNumber(flightNumber)
  if (!normalized) return null
  return `https://www.flightaware.com/live/flight/${encodeURIComponent(normalized)}`
}

function parseFlightFeedPayload(
  raw: unknown,
  flightNumber: string,
  nowMs: number
): { kind: 'found'; data: FlightStatusData } | { kind: 'not-found' } | { kind: 'invalid' } {
  if (!isPlainRecord(raw)) {
    return { kind: 'invalid' }
  }

  if (raw.found === false || raw.notFound === true) {
    return { kind: 'not-found' }
  }
  if ('flight' in raw && raw.flight === null) {
    return { kind: 'not-found' }
  }

  const record = isPlainRecord(raw.flight) ? raw.flight : isPlainRecord(raw.data) ? raw.data : raw

  const dep = isPlainRecord(record.departure) ? record.departure : undefined
  const arr = isPlainRecord(record.arrival) ? record.arrival : undefined

  const originCode =
    sanitizeAirportCode(record.originCode) ??
    sanitizeAirportCode(record.origin) ??
    sanitizeAirportCode(dep?.iata) ??
    sanitizeAirportCode(dep?.airportCode) ??
    sanitizeAirportCode(dep?.code)
  const destinationCode =
    sanitizeAirportCode(record.destinationCode) ??
    sanitizeAirportCode(record.destination) ??
    sanitizeAirportCode(arr?.iata) ??
    sanitizeAirportCode(arr?.airportCode) ??
    sanitizeAirportCode(arr?.code)

  if (!originCode || !destinationCode) {
    return { kind: 'invalid' }
  }

  const status = normalizeFlightStatusKind(record.status)
  const statusMeta = mapFlightStatusMeta(status)

  const depTz = record.departureTimeZone ?? dep?.timeZone ?? dep?.timezone
  const arrTz = record.arrivalTimeZone ?? arr?.timeZone ?? arr?.timezone

  const depClock = formatAirportClock(
    record.revisedDepartureTime ??
      record.actualDepartureTime ??
      record.estimatedDepartureTime ??
      record.departureTime ??
      dep?.actual ??
      dep?.revised ??
      dep?.estimated ??
      dep?.scheduled,
    depTz
  )
  const arrClock = formatAirportClock(
    record.revisedArrivalTime ??
      record.actualArrivalTime ??
      record.estimatedArrivalTime ??
      record.arrivalTime ??
      arr?.actual ??
      arr?.revised ??
      arr?.estimated ??
      arr?.scheduled,
    arrTz
  )

  const gate = sanitizeInlineText(record.gate ?? dep?.gate ?? arr?.gate, 16) || undefined
  const terminal =
    sanitizeInlineText(record.terminal ?? dep?.terminal ?? arr?.terminal, 16) || undefined

  let progress: number | undefined
  if (typeof record.progress === 'number' && Number.isFinite(record.progress)) {
    progress = Math.max(0, Math.min(1, record.progress))
  } else if (status === 'landed') {
    progress = 1
  } else if (status === 'scheduled' || status === 'boarding') {
    progress = 0
  } else if (
    depClock.epochMs !== undefined &&
    arrClock.epochMs !== undefined &&
    arrClock.epochMs > depClock.epochMs
  ) {
    progress = Math.max(
      0,
      Math.min(1, (nowMs - depClock.epochMs) / (arrClock.epochMs - depClock.epochMs))
    )
  }

  let remainingText = sanitizeInlineText(record.remainingText, 32) || undefined
  if (
    !remainingText &&
    arrClock.epochMs !== undefined &&
    status !== 'landed' &&
    status !== 'cancelled' &&
    arrClock.epochMs > nowMs
  ) {
    remainingText = formatRemainingDuration(arrClock.epochMs - nowMs)
  }

  const etaText = sanitizeInlineText(record.etaText, 32) || arrClock.text || undefined

  const resolvedFlightNumber = normalizeFlightNumber(record.flightNumber) ?? flightNumber

  return {
    kind: 'found',
    data: {
      flightNumber: resolvedFlightNumber,
      originCode,
      destinationCode,
      ...(depClock.text ? { originTimeText: depClock.text } : {}),
      ...(arrClock.text ? { destinationTimeText: arrClock.text } : {}),
      status,
      statusKey: statusMeta.statusKey,
      tone: statusMeta.tone,
      ...(gate ? { gate } : {}),
      ...(terminal ? { terminal } : {}),
      ...(etaText ? { etaText } : {}),
      ...(remainingText ? { remainingText } : {}),
      ...(progress !== undefined ? { progress } : {}),
      fetchedAt: nowMs
    }
  }
}

/**
 * Main-process flight lookup service with bounded 128-entry LRU cache (5m match / 24h miss),
 * explicit-refresh rate-limit cooldown guard, and honest fail-closed unconfigured behavior.
 *
 * Compliance invariants:
 * - Uses `getNetworkService().request(...)` exclusively (ZERO direct `fetch`/`axios`).
 * - NEVER fabricates mock flights when no HTTPS flight feed is configured or reachable.
 * - NEVER logs flight numbers or feed URLs.
 */
export class FlightService {
  private readonly networkClient: LauncherWidgetNetworkClient
  private readonly getEnvFeedUrl: () => string | undefined
  private readonly now: () => number
  private readonly maxCacheEntries: number
  private readonly matchCacheTtlMs: number
  private readonly missCacheTtlMs: number
  private readonly refreshCooldownMs: number
  private readonly timeoutMs: number

  private readonly lruCache = new Map<string, FlightCacheEntry>()
  private readonly lastExplicitRefreshAt = new Map<string, number>()

  constructor(deps: FlightServiceDeps = {}) {
    this.networkClient = deps.networkClient ?? defaultNetworkClient()
    this.getEnvFeedUrl = deps.getEnvFeedUrl ?? (() => process.env.TUFF_FLIGHT_API_URL)
    this.now = deps.now ?? Date.now
    this.maxCacheEntries = Math.max(1, Math.floor(deps.maxCacheEntries ?? FLIGHT_CACHE_MAX_ENTRIES))
    this.matchCacheTtlMs = Math.max(
      1_000,
      Math.floor(deps.matchCacheTtlMs ?? FLIGHT_MATCH_CACHE_TTL_MS)
    )
    this.missCacheTtlMs = Math.max(
      1_000,
      Math.floor(deps.missCacheTtlMs ?? FLIGHT_MISS_CACHE_TTL_MS)
    )
    this.refreshCooldownMs = Math.max(
      0,
      Math.floor(deps.refreshCooldownMs ?? FLIGHT_REFRESH_COOLDOWN_MS)
    )
    this.timeoutMs = Math.max(1_000, Math.floor(deps.timeoutMs ?? FLIGHT_REQUEST_TIMEOUT_MS))
  }

  invalidateCache(): void {
    this.lruCache.clear()
    this.lastExplicitRefreshAt.clear()
  }

  getCacheSize(): number {
    return this.lruCache.size
  }

  resolveFeedUrl(flightConfig: LauncherWidgetFlightLocalConfig): string | null {
    const explicit = normalizeFlightFeedUrl(flightConfig.feedUrl)
    if (typeof explicit === 'string') {
      return explicit
    }
    const envRaw = this.getEnvFeedUrl()
    const fromEnv = normalizeFlightFeedUrl(envRaw)
    if (typeof fromEnv === 'string') {
      return fromEnv
    }
    return null
  }

  async lookupFlight(
    flightConfig: LauncherWidgetFlightLocalConfig,
    options: { forceRefresh?: boolean; signal?: AbortSignal } = {}
  ): Promise<FlightLookupResult> {
    const flightNumber = normalizeFlightNumber(flightConfig.flightNumber)
    if (!flightNumber) {
      return {
        kind: 'unavailable',
        flightNumber: '',
        reasonCode: 'FLIGHT_FEED_UNCONFIGURED'
      }
    }

    const feedUrl = this.resolveFeedUrl(flightConfig)
    if (!feedUrl) {
      return {
        kind: 'unavailable',
        flightNumber,
        reasonCode: 'FLIGHT_FEED_UNCONFIGURED'
      }
    }

    const cacheKey = `${feedUrl}::${flightNumber}`
    const nowMs = this.now()
    const cached = this.getLruEntry(cacheKey)

    if (!options.forceRefresh && cached && nowMs < cached.expiresAt) {
      if (cached.kind === 'found') {
        return { kind: 'found', data: cached.data, fromCache: true }
      }
      return { kind: 'not-found', flightNumber: cached.flightNumber, fromCache: true }
    }

    if (options.forceRefresh) {
      const lastRefresh = this.lastExplicitRefreshAt.get(cacheKey)
      if (lastRefresh !== undefined && nowMs - lastRefresh < this.refreshCooldownMs) {
        if (cached && nowMs < cached.expiresAt) {
          if (cached.kind === 'found') {
            return { kind: 'found', data: cached.data, fromCache: true, rateLimited: true }
          }
          return {
            kind: 'not-found',
            flightNumber: cached.flightNumber,
            fromCache: true,
            rateLimited: true
          }
        }
        return {
          kind: 'unavailable',
          flightNumber,
          reasonCode: 'FLIGHT_FEED_UNAVAILABLE',
          rateLimited: true
        }
      }
      this.setBoundedRefreshTimestamp(cacheKey, nowMs)
    }

    const req = buildFlightFeedRequest(feedUrl, flightNumber)
    let response: NetworkResponse<unknown>
    try {
      response = await this.networkClient.request({
        method: 'GET',
        url: req.url,
        ...(req.query ? { query: req.query } : {}),
        timeoutMs: this.timeoutMs,
        signal: options.signal,
        responseType: 'json',
        validateStatus: [200, 404],
        retryPolicy: {
          maxRetries: 1,
          baseDelayMs: 400,
          maxDelayMs: 1_500,
          retryOnNetworkError: true,
          retryOnTimeout: true
        },
        cooldownPolicy: {
          key: 'launcher-widgets:flight-feed',
          failureThreshold: 2,
          cooldownMs: 30_000,
          autoResetOnSuccess: true
        }
      })
    } catch {
      return {
        kind: 'unavailable',
        flightNumber,
        reasonCode: 'FLIGHT_FEED_UNAVAILABLE'
      }
    }

    if (response.status === 404) {
      this.setLruEntry(cacheKey, {
        kind: 'not-found',
        flightNumber,
        fetchedAt: nowMs,
        expiresAt: nowMs + this.missCacheTtlMs
      })
      return { kind: 'not-found', flightNumber, fromCache: false }
    }

    const parsed = parseFlightFeedPayload(response.data, flightNumber, nowMs)
    if (parsed.kind === 'not-found') {
      this.setLruEntry(cacheKey, {
        kind: 'not-found',
        flightNumber,
        fetchedAt: nowMs,
        expiresAt: nowMs + this.missCacheTtlMs
      })
      return { kind: 'not-found', flightNumber, fromCache: false }
    }

    if (parsed.kind === 'invalid') {
      return {
        kind: 'unavailable',
        flightNumber,
        reasonCode: 'FLIGHT_FEED_UNAVAILABLE'
      }
    }

    this.setLruEntry(cacheKey, {
      kind: 'found',
      data: parsed.data,
      fetchedAt: nowMs,
      expiresAt: nowMs + this.matchCacheTtlMs
    })

    return { kind: 'found', data: parsed.data, fromCache: false }
  }

  private getLruEntry(key: string): FlightCacheEntry | undefined {
    const entry = this.lruCache.get(key)
    if (!entry) return undefined
    // Promote to most-recently-used tail
    this.lruCache.delete(key)
    this.lruCache.set(key, entry)
    return entry
  }

  private setLruEntry(key: string, entry: FlightCacheEntry): void {
    if (this.lruCache.has(key)) {
      this.lruCache.delete(key)
    }
    while (this.lruCache.size >= this.maxCacheEntries) {
      const oldest = this.lruCache.keys().next().value
      if (oldest === undefined) break
      this.lruCache.delete(oldest)
    }
    this.lruCache.set(key, entry)
  }

  private setBoundedRefreshTimestamp(key: string, timestamp: number): void {
    if (this.lastExplicitRefreshAt.has(key)) {
      this.lastExplicitRefreshAt.delete(key)
    }
    while (this.lastExplicitRefreshAt.size >= this.maxCacheEntries) {
      const oldest = this.lastExplicitRefreshAt.keys().next().value
      if (oldest === undefined) break
      this.lastExplicitRefreshAt.delete(oldest)
    }
    this.lastExplicitRefreshAt.set(key, timestamp)
  }
}
