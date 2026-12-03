import type { D1Database } from '@cloudflare/workers-types'
import type { H3Event } from 'h3'
import { createHash, randomUUID } from 'node:crypto'
import { createError, getHeader } from 'h3'
import { readCloudflareBindings } from './cloudflare'
import { defineD1Schema, ensureD1Schema } from './d1Schema'
import { resolveRequestIp } from './requestIp'

const EVENTS_TABLE = 'platform_governance_events'
const JSON_LIMIT_BYTES = 64 * 1024
const MAX_MEMORY_EVENTS = 5000

export interface PlatformGovernanceEvent {
  id: string
  scope: string
  action: string
  actorHash: string | null
  contextHash: string | null
  resourceType: string | null
  resourceId: string | null
  channel: string | null
  unit: string
  quantity: number
  metadata: Record<string, unknown> | null
  occurredAt: string
  createdAt: string
}

export interface RecordPlatformGovernanceEventInput {
  scope: unknown
  action: unknown
  actorId?: unknown
  contextId?: unknown
  resourceType?: unknown
  resourceId?: unknown
  channel?: unknown
  unit?: unknown
  quantity?: unknown
  metadata?: unknown
  occurredAt?: unknown
}

export interface ListGovernanceEventsOptions {
  scope?: string
  action?: string
  resourceType?: string
  resourceId?: string
  limit?: number
}

interface GovernanceEventRow {
  id: string
  scope: string
  action: string
  actor_hash: string | null
  context_hash: string | null
  resource_type: string | null
  resource_id: string | null
  channel: string | null
  unit: string
  quantity: number
  metadata_json: string | null
  occurred_at: string
  created_at: string
}

const memoryEvents: PlatformGovernanceEvent[] = []

const GOVERNANCE_EVENTS_SCHEMA = defineD1Schema('platform-governance-events', {
  statements: [
    `CREATE TABLE IF NOT EXISTS ${EVENTS_TABLE} (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        action TEXT NOT NULL,
        actor_hash TEXT,
        context_hash TEXT,
        resource_type TEXT,
        resource_id TEXT,
        channel TEXT,
        unit TEXT NOT NULL DEFAULT 'count',
        quantity REAL NOT NULL DEFAULT 1,
        metadata_json TEXT,
        occurred_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
    `CREATE INDEX IF NOT EXISTS idx_${EVENTS_TABLE}_scope_action_at ON ${EVENTS_TABLE}(scope, action, occurred_at)`,
    `CREATE INDEX IF NOT EXISTS idx_${EVENTS_TABLE}_resource_at ON ${EVENTS_TABLE}(resource_type, resource_id, occurred_at)`,
    `CREATE INDEX IF NOT EXISTS idx_${EVENTS_TABLE}_channel_at ON ${EVENTS_TABLE}(channel, occurred_at)`,
    `CREATE INDEX IF NOT EXISTS idx_${EVENTS_TABLE}_occurred_at ON ${EVENTS_TABLE}(occurred_at)`,
    `CREATE INDEX IF NOT EXISTS idx_${EVENTS_TABLE}_scope_at ON ${EVENTS_TABLE}(scope, occurred_at)`,
  ],
})

function getD1Database(event?: H3Event | null): D1Database | null {
  return event ? readCloudflareBindings(event)?.DB ?? null : null
}

function normalizeString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string')
    return null
  const trimmed = value.trim()
  if (!trimmed)
    return null
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed
}

function assertString(value: unknown, field: string, maxLength: number): string {
  const normalized = normalizeString(value, maxLength)
  if (!normalized) {
    throw createError({ statusCode: 400, statusMessage: `${field} is required.` })
  }
  return normalized
}

function hashIdentifier(value: unknown): string | null {
  const normalized = normalizeString(value, 256)
  if (!normalized)
    return null
  return createHash('sha256').update(normalized).digest('hex').slice(0, 32)
}

function resolveRequestContextHash(event?: H3Event | null): string | null {
  if (!event)
    return null
  try {
    const ip = resolveRequestIp(event) ?? ''
    const ua = getHeader(event, 'user-agent') ?? ''
    if (!ip && !ua)
      return null
    return createHash('sha256').update(`${ip}|${ua}`).digest('hex').slice(0, 32)
  }
  catch {
    return null
  }
}

function normalizeQuantity(value: unknown): number {
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? num : 1
}

function normalizeIso(value: unknown): string {
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value)
    if (Number.isFinite(ms))
      return new Date(ms).toISOString()
  }
  return new Date().toISOString()
}

function normalizeJsonObject(value: unknown): { data: Record<string, unknown> | null, json: string | null } {
  if (value == null)
    return { data: null, json: null }
  if (typeof value !== 'object' || Array.isArray(value))
    return { data: null, json: null }
  const json = JSON.stringify(value)
  if (json.length > JSON_LIMIT_BYTES)
    return { data: { truncated: true }, json: '{"truncated":true}' }
  return { data: value as Record<string, unknown>, json }
}

function mapEventRow(row: GovernanceEventRow): PlatformGovernanceEvent {
  let metadata: Record<string, unknown> | null = null
  if (row.metadata_json) {
    try {
      const parsed = JSON.parse(row.metadata_json)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        metadata = parsed as Record<string, unknown>
    }
    catch {
      metadata = null
    }
  }
  return {
    id: row.id,
    scope: row.scope,
    action: row.action,
    actorHash: row.actor_hash ?? null,
    contextHash: row.context_hash ?? null,
    resourceType: row.resource_type ?? null,
    resourceId: row.resource_id ?? null,
    channel: row.channel ?? null,
    unit: row.unit,
    quantity: Number(row.quantity ?? 0),
    metadata,
    occurredAt: row.occurred_at,
    createdAt: row.created_at,
  }
}

export async function ensurePlatformGovernanceSchema(db: D1Database): Promise<void> {
  await ensureD1Schema(db, GOVERNANCE_EVENTS_SCHEMA)
}

export async function recordPlatformGovernanceEvent(
  event: H3Event | undefined,
  input: RecordPlatformGovernanceEventInput,
): Promise<PlatformGovernanceEvent> {
  const now = new Date().toISOString()
  const scope = assertString(input.scope, 'scope', 80)
  const action = assertString(input.action, 'action', 120)
  const metadata = normalizeJsonObject(input.metadata)

  const record: PlatformGovernanceEvent = {
    id: randomUUID(),
    scope,
    action,
    actorHash: hashIdentifier(input.actorId),
    contextHash: hashIdentifier(input.contextId) ?? resolveRequestContextHash(event),
    resourceType: input.resourceType == null ? null : assertString(input.resourceType, 'resourceType', 80),
    resourceId: input.resourceId == null ? null : assertString(input.resourceId, 'resourceId', 180),
    channel: input.channel == null ? null : assertString(input.channel, 'channel', 120),
    unit: input.unit == null ? 'count' : assertString(input.unit, 'unit', 60),
    quantity: normalizeQuantity(input.quantity),
    metadata: metadata.data,
    occurredAt: normalizeIso(input.occurredAt),
    createdAt: now,
  }

  const db = getD1Database(event)
  if (!db) {
    memoryEvents.push(record)
    if (memoryEvents.length > MAX_MEMORY_EVENTS)
      memoryEvents.splice(0, memoryEvents.length - MAX_MEMORY_EVENTS)
    return record
  }

  await ensurePlatformGovernanceSchema(db)
  await db.prepare(`
    INSERT INTO ${EVENTS_TABLE} (
      id, scope, action, actor_hash, context_hash, resource_type, resource_id,
      channel, unit, quantity, metadata_json, occurred_at, created_at
    )
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13);
  `).bind(
    record.id,
    record.scope,
    record.action,
    record.actorHash,
    record.contextHash,
    record.resourceType,
    record.resourceId,
    record.channel,
    record.unit,
    record.quantity,
    metadata.json,
    record.occurredAt,
    record.createdAt,
  ).run()

  return record
}

export async function listPlatformGovernanceEvents(
  event: H3Event | undefined,
  options: ListGovernanceEventsOptions = {},
): Promise<PlatformGovernanceEvent[]> {
  const limit = Number.isFinite(options.limit) && options.limit && options.limit > 0
    ? Math.min(Math.floor(options.limit), 5000)
    : 100
  const db = getD1Database(event)
  if (!db) {
    return memoryEvents
      .filter(item => (!options.scope || item.scope === options.scope)
        && (!options.action || item.action === options.action)
        && (!options.resourceType || item.resourceType === options.resourceType)
        && (!options.resourceId || item.resourceId === options.resourceId))
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
      .slice(0, limit)
  }

  await ensurePlatformGovernanceSchema(db)
  const clauses: string[] = []
  const values: unknown[] = []
  if (options.scope) {
    clauses.push('scope = ?')
    values.push(options.scope)
  }
  if (options.action) {
    clauses.push('action = ?')
    values.push(options.action)
  }
  if (options.resourceType) {
    clauses.push('resource_type = ?')
    values.push(options.resourceType)
  }
  if (options.resourceId) {
    clauses.push('resource_id = ?')
    values.push(options.resourceId)
  }
  const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const { results } = await db.prepare(`
    SELECT id, scope, action, actor_hash, context_hash, resource_type, resource_id,
      channel, unit, quantity, metadata_json, occurred_at, created_at
    FROM ${EVENTS_TABLE}
    ${whereClause}
    ORDER BY occurred_at DESC
    LIMIT ?;
  `).bind(...values, limit).all<GovernanceEventRow>()

  return (results ?? []).map(mapEventRow)
}

export function clearPlatformGovernanceEventsMemoryForTest(): void {
  memoryEvents.length = 0
}
