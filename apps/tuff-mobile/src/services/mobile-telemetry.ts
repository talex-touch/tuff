/**
 * Zero-PII Mobile Crash & Connection Quality Telemetry Reporter (L098).
 *
 * Strictly enforces PRD §7 observability & privacy boundary:
 * ONLY whitelisted operational metadata (`eventType`, `errorCode`, `transportMode`, `latencyMs`,
 * `protocolVersion`, `hostIdHash`, `appVersion`, `buildNumber`, `channel`, `platform`, `timestamp`)
 * is recorded or exported. Never captures pairingCode, relayToken, private keys, message bodies,
 * prompts, diffs, commands, or file paths.
 */

export type MobileTelemetryEventType =
  | 'connect_success'
  | 'connect_error'
  | 'reconnect'
  | 'cursor_resync'
  | 'rpc_error'
  | 'unhandled_error'
  | 'unhandled_rejection'
  | 'biometric_gate'
  | 'push_registered'

export interface SanitizedTelemetryEvent {
  eventType: MobileTelemetryEventType
  timestamp: number
  appVersion: string
  buildNumber: string
  channel: string
  platform: string
  protocolVersion: 1
  errorCode?: string
  transportMode?: 'lan' | 'relay' | 'none'
  latencyMs?: number
  hostIdHash?: string
}

const MAX_TELEMETRY_RING = 100
const SAFE_ERROR_CODE_RE = /^[A-Z0-9_.:-]{1,64}$/i
const SECRET_LIKE_PATTERN = /(?:tuff:\/\/pair\?d=|Bearer\s+\S+|sk-[A-Za-z0-9_-]{8,}|pairingCode|relayToken|privateKey)/i

function resolveBuildMeta(): { appVersion: string, buildNumber: string, channel: string } {
  return {
    appVersion: typeof __TUFF_MOBILE_VERSION__ !== 'undefined' ? __TUFF_MOBILE_VERSION__ : '1.0.0',
    buildNumber: typeof __TUFF_MOBILE_BUILD__ !== 'undefined' ? __TUFF_MOBILE_BUILD__ : '1',
    channel: typeof __TUFF_MOBILE_CHANNEL__ !== 'undefined' ? __TUFF_MOBILE_CHANNEL__ : 'pwa',
  }
}

export function sanitizeErrorCode(raw: unknown): string {
  const str = typeof raw === 'string'
    ? raw
    : raw instanceof Error
      ? ((raw as Error & { code?: string }).code || raw.name || 'UNKNOWN_ERROR')
      : 'UNKNOWN_ERROR'
  if (SECRET_LIKE_PATTERN.test(str)) {
    SECRET_LIKE_PATTERN.lastIndex = 0
    return 'REDACTED_ERROR'
  }
  const token = str.trim().split(/[\s:]+/, 1)[0] ?? 'UNKNOWN_ERROR'
  return SAFE_ERROR_CODE_RE.test(token) ? token.toUpperCase() : 'GENERIC_RUNTIME_ERROR'
}

export function hashIdentifierSync(raw: string): string {
  // Fast non-reversible FNV-1a 64-bit hex digest for anonymized telemetry grouping.
  let h1 = 0x811C9DC5
  let h2 = 0x9E3779B9
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= ch
    h2 = Math.imul(h2, 0x85EBCA6B)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

export class MobileTelemetryCollector {
  private readonly ring: SanitizedTelemetryEvent[] = []
  private readonly platform: string

  constructor(platform = 'web') {
    this.platform = platform
  }

  record(input: {
    eventType: MobileTelemetryEventType
    errorCode?: unknown
    transportMode?: 'lan' | 'relay' | 'none'
    latencyMs?: number
    hostId?: string
  }): SanitizedTelemetryEvent {
    const meta = resolveBuildMeta()
    const event: SanitizedTelemetryEvent = {
      eventType: input.eventType,
      timestamp: Date.now(),
      appVersion: meta.appVersion,
      buildNumber: meta.buildNumber,
      channel: meta.channel,
      platform: this.platform,
      protocolVersion: 1,
      ...(input.errorCode !== undefined ? { errorCode: sanitizeErrorCode(input.errorCode) } : {}),
      ...(input.transportMode ? { transportMode: input.transportMode } : {}),
      ...(typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs)
        ? { latencyMs: Math.max(0, Math.round(input.latencyMs)) }
        : {}),
      ...(input.hostId ? { hostIdHash: hashIdentifierSync(input.hostId) } : {}),
    }
    this.ring.push(event)
    while (this.ring.length > MAX_TELEMETRY_RING)
      this.ring.shift()
    return event
  }

  list(): SanitizedTelemetryEvent[] {
    return this.ring.map(e => ({ ...e }))
  }

  exportRedactedDiagnosticBundle(): string {
    const latencies = this.ring
      .map(e => e.latencyMs)
      .filter((v): v is number => typeof v === 'number')
      .sort((a, b) => a - b)
    const p50 = latencies.length ? latencies[Math.floor(latencies.length * 0.5)] : null
    const p95 = latencies.length ? latencies[Math.floor(latencies.length * 0.95)] : null
    return JSON.stringify(
      {
        schema: 'tuff-mobile-diagnostics-v1',
        privacyGuarantee: 'zero-pii-allowlist-only',
        generatedAt: new Date().toISOString(),
        build: resolveBuildMeta(),
        summary: {
          totalEvents: this.ring.length,
          errorCount: this.ring.filter(e => e.eventType.includes('error') || e.eventType.includes('rejection')).length,
          latencyP50Ms: p50,
          latencyP95Ms: p95,
        },
        events: this.ring,
      },
      null,
      2,
    )
  }

  async flushToNexus(
    endpoint = '/api/telemetry/ingest',
    fetchImpl: typeof fetch = globalThis.fetch,
  ): Promise<{ sent: number, ok: boolean }> {
    if (this.ring.length === 0 || typeof fetchImpl !== 'function')
      return { sent: 0, ok: true }
    const batch = this.list()
    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          source: 'tuff-mobile',
          events: batch,
        }),
      })
      return { sent: res.ok ? batch.length : 0, ok: res.ok }
    }
    catch {
      return { sent: 0, ok: false }
    }
  }

  clear(): void {
    this.ring.length = 0
  }
}

export const mobileTelemetry = new MobileTelemetryCollector()
