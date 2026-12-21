import type { D1Database } from '@cloudflare/workers-types'
import type { H3Event } from 'h3'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { createError } from 'h3'
import { readCloudflareBindings } from './cloudflare'
import { defineD1Schema, ensureD1Schema } from './d1Schema'
import { resolveRequestIp } from './requestIp'

const AUDITS_TABLE = 'admin_audits'
const EXPORT_SCHEMA_VERSION = 'tuff.nexus.admin-audit-export.v1' as const
export const ADMIN_AUDIT_HASH_CHAIN_GENESIS = '0'.repeat(64)
const DEFAULT_EXPORT_LIMIT = 1000
const MAX_EXPORT_LIMIT = 5000
const DEFAULT_PURGE_BATCH_LIMIT = 10_000
const MAX_PURGE_BATCH_LIMIT = 50_000
const DEFAULT_ALERT_TIMEOUT_MS = 2500
const MIN_ALERT_TIMEOUT_MS = 100
const MAX_ALERT_TIMEOUT_MS = 10_000

export const HIGH_RISK_AUDIT_ACTIONS: ReadonlySet<string> = new Set([
  'user.role.update',
  'user.role.bootstrap',
  'admin.bootstrap.promote',
  'plugin.scan_waiver.create',
  'plugin.scan-waiver.create',
  'user.deletion.request',
  'user.deletion.execute',
  'user.status.update',
])

export function isHighRiskAuditAction(action: string): boolean {
  return HIGH_RISK_AUDIT_ACTIONS.has(action.trim())
}

const SENSITIVE_METADATA_KEY_PATTERN
  = /^(?:api[-_]?key|apiKey|secret|secret[-_]?key|secretKey|password|passwd|passphrase|token|access[-_]?token|accessToken|refresh[-_]?token|refreshToken|private[-_]?key|privateKey|authorization|cookie|cookies|credentials|encrypted[-_]?key|encryptedKey|client[-_]?secret|clientSecret|bootstrap[-_]?secret|bootstrapSecret|admin[-_]?secret|adminSecret)$/i

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/,
  /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
]

function redactSecretString(value: string): string {
  for (const pattern of SECRET_VALUE_PATTERNS) {
    if (pattern.test(value))
      return '[REDACTED]'
  }
  return value
}

function sanitizeAuditValue(value: unknown, depth = 0): unknown {
  if (depth > 8)
    return '[TRUNCATED]'
  if (value === null || value === undefined)
    return value
  if (typeof value === 'string')
    return redactSecretString(value)
  if (typeof value === 'number' || typeof value === 'boolean')
    return value
  if (Array.isArray(value))
    return value.map(item => sanitizeAuditValue(item, depth + 1))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === undefined)
        continue
      if (SENSITIVE_METADATA_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]'
      }
      else {
        out[key] = sanitizeAuditValue(entry, depth + 1)
      }
    }
    return out
  }
  return String(value)
}

export function sanitizeAuditMetadata(
  metadata: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))
    return null
  return sanitizeAuditValue(metadata) as Record<string, unknown>
}

function canonicalJsonSerialize(value: unknown): string {
  if (value === null || value === undefined)
    return 'null'
  if (typeof value !== 'object')
    return JSON.stringify(value)
  if (Array.isArray(value))
    return `[${value.map(item => (item === undefined ? 'null' : canonicalJsonSerialize(item))).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJsonSerialize(entry)}`).join(',')}}`
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function getD1Database(event: H3Event): D1Database | null {
  const bindings = readCloudflareBindings(event)
  return bindings?.DB ?? null
}

const ADMIN_AUDIT_SCHEMA = defineD1Schema('admin-audit', {
  statements: [
    `CREATE TABLE IF NOT EXISTS ${AUDITS_TABLE} (
        id TEXT PRIMARY KEY,
        admin_user_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target_type TEXT,
        target_id TEXT,
        target_label TEXT,
        metadata TEXT,
        ip TEXT,
        user_agent TEXT,
        created_at TEXT NOT NULL
      )`,
    `CREATE INDEX IF NOT EXISTS idx_admin_audits_admin_id
      ON ${AUDITS_TABLE}(admin_user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_admin_audits_action
      ON ${AUDITS_TABLE}(action)`,
    `CREATE INDEX IF NOT EXISTS idx_admin_audits_target
      ON ${AUDITS_TABLE}(target_type, target_id)`,
    `CREATE INDEX IF NOT EXISTS idx_admin_audits_created_at
      ON ${AUDITS_TABLE}(created_at)`,
  ],
})

async function ensureSchema(db: D1Database) {
  await ensureD1Schema(db, ADMIN_AUDIT_SCHEMA)
}

function readRequestHeaders(event: H3Event): Record<string, unknown> {
  return event.node?.req?.headers ?? {}
}

function readRequestIp(event: H3Event): string | null {
  try {
    return resolveRequestIp(event) ?? null
  }
  catch {
    return null
  }
}

function readUserAgent(event: H3Event): string | null {
  const ua = readRequestHeaders(event)['user-agent']
  return typeof ua === 'string' ? ua : null
}

export interface AdminAuditRecord {
  id: string
  adminUserId: string
  adminName: string | null
  adminEmail: string | null
  action: string
  targetType: string | null
  targetId: string | null
  targetLabel: string | null
  metadata: Record<string, any> | null
  ip: string | null
  userAgent: string | null
  createdAt: string
}

export interface HashChainedAdminAuditEntry extends AdminAuditRecord {
  chainIndex: number
  prevHash: string
  entryHash: string
}

export interface AdminAuditHashChainExport {
  schema: typeof EXPORT_SCHEMA_VERSION
  format: 'json' | 'csv'
  algorithm: 'SHA-256'
  genesisHash: string
  headHash: string
  exportedAt: string
  total: number
  entries: HashChainedAdminAuditEntry[]
  content: string
  contentType: string
  filename: string
}

export interface AdminAuditHashChainVerification {
  valid: boolean
  checkedCount: number
  headHash: string
  brokenAtIndex?: number
  reason?: string
}

export interface PurgeAdminAuditsResult {
  table: 'admin_audits'
  cutoff: string
  matched: number
  deleted: number
  remainingAfterBatch: number
}

function isAllowedWebhookUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:')
      return false
    if (parsed.username || parsed.password)
      return false
    const host = parsed.hostname.toLowerCase()
    if (
      host === 'localhost'
      || host.endsWith('.localhost')
      || host.endsWith('.local')
      || host.endsWith('.internal')
      || host === '127.0.0.1'
      || host === '::1'
      || host === '[::1]'
      || /^10\./.test(host)
      || /^192\.168\./.test(host)
      || /^169\.254\./.test(host)
      || /^172\.(?:1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false
    }
    return true
  }
  catch {
    return false
  }
}

function resolveAlertTimeoutMs(raw: string | undefined): number {
  const num = Number(raw)
  if (!Number.isFinite(num) || num <= 0)
    return DEFAULT_ALERT_TIMEOUT_MS
  return Math.min(Math.max(Math.floor(num), MIN_ALERT_TIMEOUT_MS), MAX_ALERT_TIMEOUT_MS)
}

async function dispatchHighRiskAuditAlert(
  event: H3Event,
  record: {
    id: string
    adminUserId: string
    action: string
    targetType: string | null
    targetId: string | null
    targetLabel: string | null
    metadata: Record<string, unknown> | null
    ip: string | null
    createdAt: string
  },
): Promise<boolean> {
  if (!isHighRiskAuditAction(record.action))
    return false

  const bindings = readCloudflareBindings(event)
  const webhookUrl = typeof bindings?.ADMIN_AUDIT_ALERT_WEBHOOK_URL === 'string'
    ? bindings.ADMIN_AUDIT_ALERT_WEBHOOK_URL.trim()
    : ''
  if (!webhookUrl || !isAllowedWebhookUrl(webhookUrl))
    return false

  const timeoutMs = resolveAlertTimeoutMs(bindings?.ADMIN_AUDIT_ALERT_TIMEOUT_MS)
  const payload = JSON.stringify({
    event: 'admin.audit.high_risk',
    severity: 'high',
    audit: {
      id: record.id,
      adminUserId: record.adminUserId,
      action: record.action,
      targetType: record.targetType,
      targetId: record.targetId,
      targetLabel: record.targetLabel,
      metadata: sanitizeAuditMetadata(record.metadata),
      ip: record.ip,
      createdAt: record.createdAt,
    },
  })

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-tuff-audit-event': 'admin.audit.high_risk',
    'x-tuff-audit-action': record.action,
  }
  const secret = typeof bindings?.ADMIN_AUDIT_ALERT_WEBHOOK_SECRET === 'string'
    ? bindings.ADMIN_AUDIT_ALERT_WEBHOOK_SECRET.trim()
    : ''
  if (secret) {
    headers['x-tuff-audit-signature'] = `sha256=${createHmac('sha256', secret).update(payload, 'utf8').digest('hex')}`
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers,
      body: payload,
      signal: controller.signal,
    })
    return response.ok
  }
  catch (error) {
    console.warn('[adminAuditStore] High-risk audit alert webhook delivery failed (fail-soft):', error)
    return false
  }
  finally {
    clearTimeout(timer)
  }
}

export async function logAdminAudit(event: H3Event, input: {
  adminUserId: string
  action: string
  targetType?: string | null
  targetId?: string | null
  targetLabel?: string | null
  metadata?: Record<string, any> | null
}) {
  const db = getD1Database(event)
  if (!db) {
    throw createError({ statusCode: 500, statusMessage: 'Database not available' })
  }

  await ensureSchema(db)

  const id = randomUUID()
  const now = new Date().toISOString()
  const sanitizedMetadata = sanitizeAuditMetadata(input.metadata)
  const metadataJson = sanitizedMetadata ? JSON.stringify(sanitizedMetadata) : null
  const ip = readRequestIp(event)
  const userAgent = readUserAgent(event)

  await db.prepare(`
    INSERT INTO ${AUDITS_TABLE} (
      id, admin_user_id, action, target_type, target_id, target_label,
      metadata, ip, user_agent, created_at
    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10);
  `).bind(
    id,
    input.adminUserId,
    input.action,
    input.targetType ?? null,
    input.targetId ?? null,
    input.targetLabel ?? null,
    metadataJson,
    ip,
    userAgent,
    now,
  ).run()

  if (isHighRiskAuditAction(input.action)) {
    const alertTask = dispatchHighRiskAuditAlert(event, {
      id,
      adminUserId: input.adminUserId,
      action: input.action,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      targetLabel: input.targetLabel ?? null,
      metadata: sanitizedMetadata,
      ip,
      createdAt: now,
    })
    const cfCtx = (event.context?.cloudflare as { context?: { waitUntil?: (p: Promise<unknown>) => void } } | undefined)?.context
    if (typeof cfCtx?.waitUntil === 'function') {
      cfCtx.waitUntil(alertTask)
    }
    await alertTask
  }
}

export interface ListAdminAuditsOptions {
  page: number
  limit: number
  search?: string
  action?: string
  targetType?: string
  adminUserId?: string
  from?: string
  to?: string
}

function buildAuditFilterClause(options: {
  search?: string
  action?: string
  targetType?: string
  adminUserId?: string
  from?: string
  to?: string
}): { whereClause: string, params: Array<string | number> } {
  const conditions: string[] = []
  const params: Array<string | number> = []

  const addParam = (value: string | number) => {
    params.push(value)
    return `?${params.length}`
  }

  if (options.action) {
    const actionParam = addParam(options.action)
    conditions.push(`a.action = ${actionParam}`)
  }

  if (options.targetType) {
    const targetParam = addParam(options.targetType)
    conditions.push(`a.target_type = ${targetParam}`)
  }

  if (options.adminUserId) {
    const adminParam = addParam(options.adminUserId)
    conditions.push(`a.admin_user_id = ${adminParam}`)
  }

  if (options.from) {
    const fromParam = addParam(options.from)
    conditions.push(`a.created_at >= ${fromParam}`)
  }

  if (options.to) {
    const toParam = addParam(options.to)
    conditions.push(`a.created_at <= ${toParam}`)
  }

  if (options.search) {
    const term = `%${options.search.toLowerCase()}%`
    const emailParam = addParam(term)
    const nameParam = addParam(term)
    const targetParam = addParam(term)
    const actionSearchParam = addParam(term)
    conditions.push(
      `(LOWER(u.email) LIKE ${emailParam} OR LOWER(u.name) LIKE ${nameParam} OR LOWER(a.target_label) LIKE ${targetParam} OR LOWER(a.target_id) LIKE ${targetParam} OR LOWER(a.action) LIKE ${actionSearchParam})`,
    )
  }

  return {
    whereClause: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  }
}

function mapAuditRow(row: Record<string, any>): AdminAuditRecord {
  const parsed = row.metadata ? safeParseMetadata(row.metadata) : null
  return {
    id: row.id,
    adminUserId: row.admin_user_id,
    adminName: row.admin_name ?? null,
    adminEmail: row.admin_email ?? null,
    action: row.action,
    targetType: row.target_type ?? null,
    targetId: row.target_id ?? null,
    targetLabel: row.target_label ?? null,
    metadata: sanitizeAuditMetadata(parsed),
    ip: row.ip ?? null,
    userAgent: row.user_agent ?? null,
    createdAt: row.created_at,
  }
}

export async function listAdminAudits(event: H3Event, options: ListAdminAuditsOptions) {
  const db = getD1Database(event)
  if (!db) {
    throw createError({ statusCode: 500, statusMessage: 'Database not available' })
  }

  await ensureSchema(db)

  const { whereClause, params } = buildAuditFilterClause(options)

  const countResult = await db.prepare(`
    SELECT COUNT(*) as count
    FROM ${AUDITS_TABLE} a
    LEFT JOIN auth_users u ON u.id = a.admin_user_id
    ${whereClause};
  `).bind(...params).first<{ count: number }>()

  const total = countResult?.count || 0
  const limitParam = `?${params.length + 1}`
  const offsetParam = `?${params.length + 2}`

  const { results } = await db.prepare(`
    SELECT
      a.id as id,
      a.admin_user_id as admin_user_id,
      u.name as admin_name,
      u.email as admin_email,
      a.action as action,
      a.target_type as target_type,
      a.target_id as target_id,
      a.target_label as target_label,
      a.metadata as metadata,
      a.ip as ip,
      a.user_agent as user_agent,
      a.created_at as created_at
    FROM ${AUDITS_TABLE} a
    LEFT JOIN auth_users u ON u.id = a.admin_user_id
    ${whereClause}
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT ${limitParam} OFFSET ${offsetParam};
  `).bind(...params, options.limit, (options.page - 1) * options.limit).all<Record<string, any>>()

  const audits: AdminAuditRecord[] = (results ?? []).map(mapAuditRow)

  return {
    audits,
    total,
  }
}

export function computeAdminAuditEntryHash(
  entry: Omit<HashChainedAdminAuditEntry, 'entryHash'>,
): string {
  const canonical = canonicalJsonSerialize({
    chainIndex: entry.chainIndex,
    prevHash: entry.prevHash,
    id: entry.id,
    adminUserId: entry.adminUserId,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    targetLabel: entry.targetLabel,
    metadata: sanitizeAuditMetadata(entry.metadata),
    ip: entry.ip,
    userAgent: entry.userAgent,
    createdAt: entry.createdAt,
  })
  return sha256Hex(canonical)
}

export function verifyAdminAuditHashChain(
  entries: readonly HashChainedAdminAuditEntry[],
  genesisHash = ADMIN_AUDIT_HASH_CHAIN_GENESIS,
): AdminAuditHashChainVerification {
  let prevHash = genesisHash
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!
    if (entry.chainIndex !== index) {
      return {
        valid: false,
        checkedCount: index,
        headHash: prevHash,
        brokenAtIndex: index,
        reason: `Expected chainIndex ${index}, received ${entry.chainIndex}`,
      }
    }
    if (entry.prevHash !== prevHash) {
      return {
        valid: false,
        checkedCount: index,
        headHash: prevHash,
        brokenAtIndex: index,
        reason: 'Previous hash link mismatch',
      }
    }
    const expectedHash = computeAdminAuditEntryHash({
      chainIndex: entry.chainIndex,
      prevHash: entry.prevHash,
      id: entry.id,
      adminUserId: entry.adminUserId,
      adminName: entry.adminName,
      adminEmail: entry.adminEmail,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      targetLabel: entry.targetLabel,
      metadata: entry.metadata,
      ip: entry.ip,
      userAgent: entry.userAgent,
      createdAt: entry.createdAt,
    })
    if (entry.entryHash !== expectedHash) {
      return {
        valid: false,
        checkedCount: index,
        headHash: prevHash,
        brokenAtIndex: index,
        reason: 'Entry SHA-256 digest mismatch',
      }
    }
    prevHash = entry.entryHash
  }

  return {
    valid: true,
    checkedCount: entries.length,
    headHash: prevHash,
  }
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined)
    return ''
  let text = typeof value === 'string' ? value : String(value)
  // Neutralize spreadsheet formula injection while preserving ISO timestamps and normal tokens.
  if (/^[=+@\t\r]/.test(text) || /^-[A-Za-z=(]/.test(text)) {
    text = `'${text}`
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

function serializeHashChainedCsv(entries: readonly HashChainedAdminAuditEntry[]): string {
  const header = [
    'chain_index',
    'id',
    'created_at',
    'admin_user_id',
    'admin_email',
    'action',
    'target_type',
    'target_id',
    'target_label',
    'ip',
    'metadata_json',
    'prev_hash',
    'entry_hash',
  ].join(',')

  const rows = entries.map(entry => [
    entry.chainIndex,
    entry.id,
    entry.createdAt,
    entry.adminUserId,
    entry.adminEmail ?? '',
    entry.action,
    entry.targetType ?? '',
    entry.targetId ?? '',
    entry.targetLabel ?? '',
    entry.ip ?? '',
    entry.metadata ? JSON.stringify(entry.metadata) : '',
    entry.prevHash,
    entry.entryHash,
  ].map(escapeCsvCell).join(','))

  return [header, ...rows].join('\n')
}

export async function exportAdminAuditsWithHashChain(
  event: H3Event,
  options: {
    format: 'json' | 'csv'
    action?: string
    targetType?: string
    adminUserId?: string
    search?: string
    from?: string
    to?: string
    limit?: number
  },
): Promise<AdminAuditHashChainExport> {
  const db = getD1Database(event)
  if (!db) {
    throw createError({ statusCode: 500, statusMessage: 'Database not available' })
  }

  await ensureSchema(db)

  const limit = Math.min(
    MAX_EXPORT_LIMIT,
    Math.max(1, Number.isFinite(Number(options.limit)) && Number(options.limit) > 0
      ? Math.floor(Number(options.limit))
      : DEFAULT_EXPORT_LIMIT),
  )

  const { whereClause, params } = buildAuditFilterClause(options)
  const limitParam = `?${params.length + 1}`

  const { results } = await db.prepare(`
    SELECT
      a.id as id,
      a.admin_user_id as admin_user_id,
      u.name as admin_name,
      u.email as admin_email,
      a.action as action,
      a.target_type as target_type,
      a.target_id as target_id,
      a.target_label as target_label,
      a.metadata as metadata,
      a.ip as ip,
      a.user_agent as user_agent,
      a.created_at as created_at
    FROM ${AUDITS_TABLE} a
    LEFT JOIN auth_users u ON u.id = a.admin_user_id
    ${whereClause}
    ORDER BY a.created_at ASC, a.id ASC
    LIMIT ${limitParam};
  `).bind(...params, limit).all<Record<string, any>>()

  const records = (results ?? []).map(mapAuditRow)
  const entries: HashChainedAdminAuditEntry[] = []
  let prevHash = ADMIN_AUDIT_HASH_CHAIN_GENESIS

  for (let index = 0; index < records.length; index += 1) {
    const base = {
      ...records[index]!,
      chainIndex: index,
      prevHash,
    }
    const entryHash = computeAdminAuditEntryHash(base)
    entries.push({ ...base, entryHash })
    prevHash = entryHash
  }

  const exportedAt = new Date().toISOString()
  const stamp = exportedAt.slice(0, 10)
  const headHash = prevHash

  if (options.format === 'csv') {
    const content = serializeHashChainedCsv(entries)
    return {
      schema: EXPORT_SCHEMA_VERSION,
      format: 'csv',
      algorithm: 'SHA-256',
      genesisHash: ADMIN_AUDIT_HASH_CHAIN_GENESIS,
      headHash,
      exportedAt,
      total: entries.length,
      entries,
      content,
      contentType: 'text/csv; charset=utf-8',
      filename: `tuff-admin-audits-${stamp}.csv`,
    }
  }

  const jsonPayload = {
    schema: EXPORT_SCHEMA_VERSION,
    algorithm: 'SHA-256' as const,
    genesisHash: ADMIN_AUDIT_HASH_CHAIN_GENESIS,
    headHash,
    exportedAt,
    total: entries.length,
    entries,
  }

  return {
    ...jsonPayload,
    format: 'json',
    content: JSON.stringify(jsonPayload, null, 2),
    contentType: 'application/json; charset=utf-8',
    filename: `tuff-admin-audits-${stamp}.json`,
  }
}

/**
 * Deletes admin audit rows strictly older than `cutoffIso` (`created_at < cutoffIso`).
 * Rows with `created_at === cutoffIso` are preserved.
 */
export async function purgeExpiredAdminAudits(
  event: H3Event,
  cutoffIso: string,
  options?: { dryRun?: boolean, batchLimit?: number },
): Promise<PurgeAdminAuditsResult> {
  const db = getD1Database(event)
  if (!db) {
    throw createError({ statusCode: 500, statusMessage: 'Database not available' })
  }

  const parsedCutoff = Date.parse(cutoffIso)
  if (!Number.isFinite(parsedCutoff)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid audit retention cutoff timestamp.' })
  }
  const canonicalCutoff = new Date(parsedCutoff).toISOString()

  await ensureSchema(db)

  const dryRun = Boolean(options?.dryRun)
  const batchLimit = Math.min(
    MAX_PURGE_BATCH_LIMIT,
    Math.max(1, Number.isFinite(Number(options?.batchLimit)) && Number(options?.batchLimit) > 0
      ? Math.floor(Number(options?.batchLimit))
      : DEFAULT_PURGE_BATCH_LIMIT),
  )

  const countStmt = db.prepare(`
    SELECT COUNT(*) AS count
    FROM ${AUDITS_TABLE}
    WHERE created_at < ?1
  `).bind(canonicalCutoff)

  if (dryRun) {
    const row = await countStmt.first<{ count?: number }>()
    const matched = Number(row?.count ?? 0)
    return {
      table: 'admin_audits',
      cutoff: canonicalCutoff,
      matched,
      deleted: 0,
      remainingAfterBatch: matched,
    }
  }

  const [counted, removed] = await db.batch([
    countStmt,
    db.prepare(`
      DELETE FROM ${AUDITS_TABLE}
      WHERE id IN (
        SELECT id
        FROM ${AUDITS_TABLE}
        WHERE created_at < ?1
        ORDER BY created_at ASC
        LIMIT ?2
      )
    `).bind(canonicalCutoff, batchLimit),
  ])

  const matched = Number((counted?.results?.[0] as { count?: number } | undefined)?.count ?? 0)
  const deleted = Number((removed?.meta as { changes?: number } | undefined)?.changes ?? 0)

  return {
    table: 'admin_audits',
    cutoff: canonicalCutoff,
    matched,
    deleted,
    remainingAfterBatch: Math.max(0, matched - deleted),
  }
}

function safeParseMetadata(raw: string): Record<string, any> | null {
  try {
    return JSON.parse(raw)
  }
  catch {
    return null
  }
}
