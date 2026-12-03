import type { D1Database } from '@cloudflare/workers-types'
import type { H3Event } from 'h3'
import { createError } from 'h3'
import { readCloudflareBindings } from './cloudflare'
import { defineD1Schema, ensureD1Schema } from './d1Schema'
import { hashIpForRateLimit, resolveRequestIp } from './requestIp'
import { enforceRateLimit } from './rateLimit'

const SECURITY_TABLE = 'telemetry_ip_security'

const WINDOW_MS = 60_000
const MAX_EVENTS_PER_WINDOW = 1_000
const BASE_BLOCK_MS = 10 * 60_000
const MAX_BLOCK_MS = 24 * 60 * 60_000
const TELEMETRY_IP_REQUEST_RATE_LIMIT = { limit: 120, windowMs: 60_000 } as const

function getD1Database(event: H3Event): D1Database | null {
  return readCloudflareBindings(event)?.DB ?? null
}

const IP_SECURITY_SCHEMA = defineD1Schema('telemetry-ip-security', {
  statements: [
    `CREATE TABLE IF NOT EXISTS ${SECURITY_TABLE} (
        ip TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        window_count INTEGER NOT NULL DEFAULT 0,
        violation_count INTEGER NOT NULL DEFAULT 0,
        blocked_until INTEGER,
        block_reason TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
    `CREATE INDEX IF NOT EXISTS idx_ip_security_blocked_until ON ${SECURITY_TABLE}(blocked_until)`,
    `CREATE INDEX IF NOT EXISTS idx_ip_security_updated_at ON ${SECURITY_TABLE}(updated_at)`,
  ],
})

async function ensureSecuritySchema(db: D1Database) {
  await ensureD1Schema(db, IP_SECURITY_SCHEMA)
}

export async function guardTelemetryIp(
  event: H3Event,
  options: { weight: number, action: string },
): Promise<{ ip?: string }> {
  const ip = resolveRequestIp(event)
  if (!ip)
    return { ip: undefined }

  await enforceRateLimit(event, {
    key: `telemetry:ip:${hashIpForRateLimit(ip)}`,
    ...TELEMETRY_IP_REQUEST_RATE_LIMIT,
  })

  const db = getD1Database(event)
  if (!db)
    return { ip }

  const now = Date.now()
  const normalizedWeight = Math.max(0, Math.min(Math.round(options.weight), 10_000))
  const actionLabel = String(options.action || 'telemetry').slice(0, 64)

  let row: {
    window_count: number
    violation_count: number
    blocked_until: number | null
    block_reason: string | null
    updated_at: number
  } | null = null

  try {
    await ensureSecuritySchema(db)

    row = await db.prepare(`
      INSERT INTO ${SECURITY_TABLE} (
        ip, window_start, window_count, violation_count, blocked_until, block_reason, created_at, updated_at
      ) VALUES (
        ?1,
        ?2,
        ?3,
        CASE WHEN ?3 > ?4 THEN 1 ELSE 0 END,
        CASE WHEN ?3 > ?4 THEN ?2 + ?5 ELSE NULL END,
        CASE WHEN ?3 > ?4 THEN 'rate_limit:' || ?3 || '/' || ?6 || ' (' || ?7 || ')' ELSE NULL END,
        ?2,
        ?2
      )
      ON CONFLICT(ip) DO UPDATE SET
        window_start = CASE
          WHEN (?2 - ${SECURITY_TABLE}.window_start) >= ?6 THEN ?2
          ELSE ${SECURITY_TABLE}.window_start
        END,
        window_count = CASE
          WHEN (?2 - ${SECURITY_TABLE}.window_start) >= ?6 THEN ?3
          ELSE ${SECURITY_TABLE}.window_count + ?3
        END,
        violation_count = CASE
          WHEN (
            CASE
              WHEN (?2 - ${SECURITY_TABLE}.window_start) >= ?6 THEN ?3
              ELSE ${SECURITY_TABLE}.window_count + ?3
            END
          ) > ?4
            THEN ${SECURITY_TABLE}.violation_count + 1
          ELSE ${SECURITY_TABLE}.violation_count
        END,
        blocked_until = CASE
          WHEN (
            CASE
              WHEN (?2 - ${SECURITY_TABLE}.window_start) >= ?6 THEN ?3
              ELSE ${SECURITY_TABLE}.window_count + ?3
            END
          ) > ?4
            THEN ?2 + MIN(
              ?5 * (1 << MIN(10, MAX(0, ${SECURITY_TABLE}.violation_count))),
              ?8
            )
          ELSE NULL
        END,
        block_reason = CASE
          WHEN (
            CASE
              WHEN (?2 - ${SECURITY_TABLE}.window_start) >= ?6 THEN ?3
              ELSE ${SECURITY_TABLE}.window_count + ?3
            END
          ) > ?4
            THEN 'rate_limit:' || (
              CASE
                WHEN (?2 - ${SECURITY_TABLE}.window_start) >= ?6 THEN ?3
                ELSE ${SECURITY_TABLE}.window_count + ?3
              END
            ) || '/' || ?6 || ' (' || ?7 || ')'
          ELSE NULL
        END,
        updated_at = ?2
      WHERE ${SECURITY_TABLE}.blocked_until IS NULL OR ${SECURITY_TABLE}.blocked_until <= ?2
      RETURNING
        window_count,
        violation_count,
        blocked_until,
        block_reason,
        updated_at;
    `).bind(
      ip,
      now,
      normalizedWeight,
      MAX_EVENTS_PER_WINDOW,
      BASE_BLOCK_MS,
      WINDOW_MS,
      actionLabel,
      MAX_BLOCK_MS,
    ).first<{
      window_count: number
      violation_count: number
      blocked_until: number | null
      block_reason: string | null
      updated_at: number
    }>()
  }
  catch (error) {
    console.warn('[ipSecurityStore] D1 error during telemetry IP check', error)
    throw createError({
      statusCode: 503,
      statusMessage: 'Telemetry security check unavailable.',
    })
  }

  if (!row) {
    throw createError({
      statusCode: 403,
      statusMessage: 'IP blocked.',
    })
  }

  if (row.blocked_until && row.blocked_until > now) {
    console.warn('[ipSecurityStore] Telemetry IP auto-blocked', {
      action: actionLabel,
      windowCount: row.window_count,
      violationCount: row.violation_count,
      blockedUntil: row.blocked_until,
    })
    throw createError({
      statusCode: 429,
      statusMessage: 'Too many requests. IP temporarily blocked.',
    })
  }

  return { ip }
}
