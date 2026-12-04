import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import type { H3Event } from 'h3'
import { createHash } from 'node:crypto'
import { createError } from 'h3'
import { ensureApiKeySchema, listApiKeys } from './apiKeyStore'
import {
  AUTH_DELETION_RECOVERY_WINDOW_MS,
  type AuthUser,
  ensureAuthSchema,
  getUserById,
  listDevices,
  listPasskeys,
  listUserLinkedAccounts,
} from './authStore'
import { readCloudflareBindings } from './cloudflare'
import { defineD1Schema, ensureD1Schema } from './d1Schema'

export const ACCOUNT_DELETION_CONFIRM_PHRASE = 'DELETE_MY_DATA'
export const ACCOUNT_DELETION_TERMS_VERSION = '2026-11-28'
export const ACCOUNT_DELETION_RECENT_AUTH_WINDOW_SECONDS = 15 * 60

const DELETION_AUDITS_TABLE = 'privacy_deletion_audits'
const PRIVATE_EXPORT_FIELD_PATTERN = /(secret|token|hash|password|credential)/i

const FINALIZATION_DELETE_TABLES = [
  'auth_accounts',
  'auth_passkeys',
  'auth_devices',
  'auth_login_tokens',
  'auth_webauthn_challenges',
  'auth_device_auth_requests',
  'auth_login_history',
  'user_api_keys',
  'telemetry_events',
  'intelligence_audits',
  'asr_transcription_requests',
  'privacy_export_jobs',
] as const

const PRIVACY_DELETION_AUDIT_SCHEMA = defineD1Schema('privacy-deletion-audits', {
  statements: [
    `CREATE TABLE IF NOT EXISTS ${DELETION_AUDITS_TABLE} (
      user_id TEXT PRIMARY KEY,
      user_id_hash TEXT NOT NULL,
      status TEXT NOT NULL,
      requested_at TEXT,
      scheduled_at TEXT,
      finalized_at TEXT NOT NULL,
      summary_json TEXT NOT NULL
    )`,
  ],
})

async function ensurePrivacyDeletionAuditSchema(db: D1Database) {
  await ensureD1Schema(db, PRIVACY_DELETION_AUDIT_SCHEMA)
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function isUniqueConstraintError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /UNIQUE constraint failed/i.test(message)
}

async function listExistingTables(db: D1Database, candidates: readonly string[]): Promise<Set<string>> {
  if (!candidates.length)
    return new Set()
  const placeholders = candidates.map((_, index) => `?${index + 1}`).join(', ')
  const { results } = await db.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table' AND name IN (${placeholders})
  `).bind(...candidates).all<{ name?: string }>()
  return new Set((results ?? []).map(row => row.name).filter((name): name is string => Boolean(name)))
}

function getD1Database(event: H3Event): D1Database {
  const db = readCloudflareBindings(event)?.DB
  if (!db)
    throw createError({ statusCode: 500, statusMessage: 'Database not available' })
  return db
}

function nowIso(): string {
  return new Date().toISOString()
}

function safeJsonParse(value: unknown, fallback: unknown) {
  if (typeof value !== 'string')
    return fallback
  try {
    return JSON.parse(value)
  }
  catch {
    return fallback
  }
}

function isMissingTableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /no such table/i.test(message)
}

export function redactPrivateExportFields(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map(item => redactPrivateExportFields(item))

  if (!value || typeof value !== 'object')
    return value

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !PRIVATE_EXPORT_FIELD_PATTERN.test(key))
      .map(([key, item]) => [key, redactPrivateExportFields(item)]),
  )
}

function sanitizePasskeys(rows: any[]) {
  return rows.map(row => ({
    id: row.id,
    transports: safeJsonParse(row.transports, []),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at ?? null,
  }))
}

function sanitizeDevices(rows: Awaited<ReturnType<typeof listDevices>>) {
  return rows.map(row => ({
    id: row.id,
    userId: row.userId,
    deviceName: row.deviceName,
    platform: row.platform,
    clientType: row.clientType,
    trustedAt: row.trustedAt,
    trusted: row.trusted,
    userAgent: row.userAgent,
    lastSeenAt: row.lastSeenAt,
    lastSeenIpMasked: row.lastSeenIpMasked,
    lastLoginIpMasked: row.lastLoginIpMasked,
    lastLoginAt: row.lastLoginAt,
    lastLocation: row.lastLocation,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt,
  }))
}

async function readUserTelemetryExport(db: D1Database, userId: string) {
  try {
    const [countRow, rows] = await Promise.all([
      db.prepare(`
        SELECT COUNT(*) AS total
        FROM telemetry_events
        WHERE user_id = ?1
      `).bind(userId).first<{ total?: number }>(),
      db.prepare(`
        SELECT id, event_type, platform, version, region, country_code, is_anonymous, created_at
        FROM telemetry_events
        WHERE user_id = ?1
        ORDER BY created_at DESC
        LIMIT 200
      `).bind(userId).all<{
        id: string
        event_type: string
        platform: string | null
        version: string | null
        region: string | null
        country_code: string | null
        is_anonymous: number
        created_at: string
      }>(),
    ])
    return {
      totalCount: Number(countRow?.total ?? 0),
      recentEvents: (rows.results ?? []).map(row => ({
        id: row.id,
        eventType: row.event_type,
        platform: row.platform,
        version: row.version,
        region: row.country_code || row.region,
        isAnonymous: row.is_anonymous === 1,
        createdAt: row.created_at,
      })),
    }
  }
  catch (error) {
    if (isMissingTableError(error))
      return { totalCount: 0, recentEvents: [] }
    throw error
  }
}

async function readUserProviderUsageExport(db: D1Database, userId: string) {
  let intelligenceAudits: Array<Record<string, unknown>> = []
  let asrRequests: Array<Record<string, unknown>> = []

  try {
    const { results } = await db.prepare(`
      SELECT id, provider_id, provider_type, model, status, latency, success, trace_id, created_at
      FROM intelligence_audits
      WHERE user_id = ?1
      ORDER BY created_at DESC
      LIMIT 200
    `).bind(userId).all<{
      id: string
      provider_id: string
      provider_type: string
      model: string
      status: number | null
      latency: number | null
      success: number
      trace_id: string | null
      created_at: string
    }>()
    intelligenceAudits = (results ?? []).map(row => ({
      id: row.id,
      providerId: row.provider_id,
      providerType: row.provider_type,
      model: row.model,
      status: row.status,
      latency: row.latency,
      success: row.success === 1,
      traceId: row.trace_id,
      createdAt: row.created_at,
    }))
  }
  catch (error) {
    if (!isMissingTableError(error))
      throw error
  }

  try {
    const { results } = await db.prepare(`
      SELECT id, provider_id, capability, status, duration_seconds, billed_seconds, created_at, updated_at
      FROM asr_transcription_requests
      WHERE user_id = ?1
      ORDER BY created_at DESC
      LIMIT 200
    `).bind(userId).all<{
      id: string
      provider_id: string
      capability: string
      status: string
      duration_seconds: number
      billed_seconds: number | null
      created_at: string
      updated_at: string
    }>()
    asrRequests = (results ?? []).map(row => ({
      id: row.id,
      providerId: row.provider_id,
      capability: row.capability,
      status: row.status,
      durationSeconds: row.duration_seconds,
      billedSeconds: row.billed_seconds,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }
  catch (error) {
    if (!isMissingTableError(error))
      throw error
  }

  return { intelligenceAudits, asrRequests }
}

export async function buildUserPrivacyExport(event: H3Event, userId: string): Promise<Record<string, unknown>> {
  const db = getD1Database(event)
  const user = await getUserById(event, userId)
  if (!user)
    throw createError({ statusCode: 404, statusMessage: 'User not found' })

  const [
    devices,
    passkeys,
    apiKeys,
    linkedAccounts,
    telemetry,
    providerUsage,
  ] = await Promise.all([
    listDevices(event, userId),
    listPasskeys(event, userId),
    listApiKeys(event, userId),
    listUserLinkedAccounts(event, userId),
    readUserTelemetryExport(db, userId),
    readUserProviderUsageExport(db, userId),
  ])

  return redactPrivateExportFields({
    exportedAt: nowIso(),
    account: {
      id: user.id,
      email: user.email,
      name: user.name,
      image: user.image,
      emailVerified: user.emailVerified,
      emailState: user.emailState,
      role: user.role,
      locale: user.locale,
      status: user.status,
      createdAt: user.createdAt,
      deletionRequestedAt: user.deletionRequestedAt,
      deletionScheduledAt: user.deletionScheduledAt,
      deletionCancelledAt: user.deletionCancelledAt,
    },
    privacySettings: user.privacySettings,
    securitySettings: {
      allowCliIpMismatch: user.allowCliIpMismatch,
    },
    devices: sanitizeDevices(devices),
    passkeys: sanitizePasskeys(passkeys as any[]),
    apiKeys,
    linkedAccounts,
    telemetry,
    providerUsage,
  }) as Record<string, unknown>
}

export interface SingleStepAccountDeletionResult {
  ok: true
  status: 'deletion_pending'
  deletionRequestedAt: string
  deletionScheduledAt: string
}

function buildPendingDeletionGuardSql(userIdParam: string, requestedAtParam: string): string {
  return `EXISTS (
    SELECT 1 FROM auth_users
    WHERE id = ${userIdParam}
      AND status = 'deletion_pending'
      AND deletion_requested_at = ${requestedAtParam}
  )`
}

/**
 * Single-step account deletion transition (replaces legacy 2-step terms-session flow).
 * Atomically transitions the user to `deletion_pending`, revokes all active devices,
 * and deletes login tokens, WebAuthn challenges, device auth requests, and personal API keys.
 */
export async function deleteUserAccountSingleStep(
  event: H3Event,
  input: {
    userId: string
    confirm: string
  },
): Promise<SingleStepAccountDeletionResult> {
  if (input.confirm !== ACCOUNT_DELETION_CONFIRM_PHRASE) {
    throw createError({
      statusCode: 400,
      statusMessage: `Confirmation phrase must equal ${ACCOUNT_DELETION_CONFIRM_PHRASE}.`,
    })
  }

  const db = getD1Database(event)
  await Promise.all([
    ensureAuthSchema(db),
    ensureApiKeySchema(db),
  ])

  const existing = await getUserById(event, input.userId)
  if (!existing)
    throw createError({ statusCode: 404, statusMessage: 'User not found.' })
  if (existing.status === 'deletion_pending') {
    return {
      ok: true,
      status: 'deletion_pending',
      deletionRequestedAt: existing.deletionRequestedAt ?? nowIso(),
      deletionScheduledAt: existing.deletionScheduledAt ?? new Date(Date.now() + AUTH_DELETION_RECOVERY_WINDOW_MS).toISOString(),
    }
  }
  if (existing.status !== 'active')
    throw createError({ statusCode: 409, statusMessage: 'Account is not active.' })

  const nowMs = Date.now()
  const requestedAt = new Date(nowMs).toISOString()
  const scheduledAt = new Date(nowMs + AUTH_DELETION_RECOVERY_WINDOW_MS).toISOString()
  const guardUserFirst = buildPendingDeletionGuardSql('?1', '?2')
  const guardTimeFirst = buildPendingDeletionGuardSql('?2', '?1')

  const statements: D1PreparedStatement[] = [
    db.prepare(`
      UPDATE auth_users
      SET status = 'deletion_pending',
          disabled_at = NULL,
          deletion_requested_at = ?1,
          deletion_scheduled_at = ?2,
          deletion_cancelled_at = NULL,
          deletion_terms_version = ?3
      WHERE id = ?4 AND status = 'active'
    `).bind(requestedAt, scheduledAt, ACCOUNT_DELETION_TERMS_VERSION, input.userId),
    db.prepare(`
      DELETE FROM auth_login_tokens
      WHERE user_id = ?1 AND ${guardUserFirst}
    `).bind(input.userId, requestedAt),
    db.prepare(`
      DELETE FROM auth_webauthn_challenges
      WHERE user_id = ?1 AND ${guardUserFirst}
    `).bind(input.userId, requestedAt),
    db.prepare(`
      DELETE FROM auth_device_auth_requests
      WHERE user_id = ?1 AND ${guardUserFirst}
    `).bind(input.userId, requestedAt),
    db.prepare(`
      UPDATE auth_devices
      SET revoked_at = ?1,
          token_version = token_version + 1
      WHERE user_id = ?2
        AND revoked_at IS NULL
        AND ${guardTimeFirst}
    `).bind(requestedAt, input.userId),
    db.prepare(`
      DELETE FROM user_api_keys
      WHERE user_id = ?1 AND ${guardUserFirst}
    `).bind(input.userId, requestedAt),
  ]

  const results = await db.batch(statements)
  const changed = Number(results[0]?.meta?.changes ?? 0)
  if (changed <= 0) {
    const refreshed = await getUserById(event, input.userId)
    if (refreshed?.status === 'deletion_pending') {
      return {
        ok: true,
        status: 'deletion_pending',
        deletionRequestedAt: refreshed.deletionRequestedAt ?? requestedAt,
        deletionScheduledAt: refreshed.deletionScheduledAt ?? scheduledAt,
      }
    }
    throw createError({ statusCode: 409, statusMessage: 'Account state changed; deletion could not be completed.' })
  }

  return {
    ok: true,
    status: 'deletion_pending',
    deletionRequestedAt: requestedAt,
    deletionScheduledAt: scheduledAt,
  }
}

export interface RequestAccountDeletionWithCleanupResult {
  success: boolean
  user: AuthUser | null
  revokedDevices: number
  deletedApiKeys: number
}

export interface AccountDeletionFinalizationAudit {
  userId: string
  userIdHash: string
  status: 'finalized'
  requestedAt: string | null
  scheduledAt: string | null
  finalizedAt: string
  summary: {
    financialRecordsPreserved: true
    coveredTables: string[]
  }
}

export interface AccountDeletionFinalizationResult {
  userId: string
  status: 'finalized' | 'already_finalized'
  finalizedAt: string
  audit: AccountDeletionFinalizationAudit
  counts: Record<string, number>
}

export interface ExpiredAccountDeletionBatchResult {
  scanned: number
  finalized: number
  alreadyFinalized: number
  failed: number
  errors: Array<{ userIdHash: string, message: string }>
}

/**
 * Starts the recoverable account deletion lifecycle and atomically revokes active devices,
 * one-time tokens, challenges, and personal API keys inside one D1 `db.batch()`.
 * Durable financial / credit ledger records are preserved.
 */
export async function requestAccountDeletionWithCleanup(
  event: H3Event,
  userId: string,
  termsVersion: string,
): Promise<RequestAccountDeletionWithCleanupResult> {
  const db = getD1Database(event)
  await Promise.all([
    ensurePrivacyDeletionAuditSchema(db),
    ensureAuthSchema(db),
    ensureApiKeySchema(db),
  ])

  const nowMs = Date.now()
  const requestedAt = new Date(nowMs).toISOString()
  const scheduledAt = new Date(nowMs + AUTH_DELETION_RECOVERY_WINDOW_MS).toISOString()
  const guardUserFirst = buildPendingDeletionGuardSql('?1', '?2')
  const guardTimeFirst = buildPendingDeletionGuardSql('?2', '?1')

  const results = await db.batch([
    db.prepare(`
      UPDATE auth_users
      SET status = 'deletion_pending',
          disabled_at = NULL,
          deletion_requested_at = ?1,
          deletion_scheduled_at = ?2,
          deletion_cancelled_at = NULL,
          deletion_terms_version = ?3
      WHERE id = ?4 AND status = 'active'
    `).bind(requestedAt, scheduledAt, termsVersion, userId),
    db.prepare(`
      DELETE FROM auth_login_tokens
      WHERE user_id = ?1 AND ${guardUserFirst}
    `).bind(userId, requestedAt),
    db.prepare(`
      DELETE FROM auth_webauthn_challenges
      WHERE user_id = ?1 AND ${guardUserFirst}
    `).bind(userId, requestedAt),
    db.prepare(`
      DELETE FROM auth_device_auth_requests
      WHERE user_id = ?1 AND ${guardUserFirst}
    `).bind(userId, requestedAt),
    db.prepare(`
      UPDATE auth_devices
      SET revoked_at = ?1,
          token_version = token_version + 1
      WHERE user_id = ?2
        AND revoked_at IS NULL
        AND ${guardTimeFirst}
    `).bind(requestedAt, userId),
    db.prepare(`
      DELETE FROM user_api_keys
      WHERE user_id = ?1 AND ${guardUserFirst}
    `).bind(userId, requestedAt),
  ])

  const userUpdated = Number((results[0]?.meta as { changes?: number } | undefined)?.changes ?? 0)
  const revokedDevices = userUpdated >= 1
    ? Number((results[results.length - 2]?.meta as { changes?: number } | undefined)?.changes ?? 0)
    : 0
  const deletedApiKeys = userUpdated >= 1
    ? Number((results[results.length - 1]?.meta as { changes?: number } | undefined)?.changes ?? 0)
    : 0
  const user = await getUserById(event, userId)

  if (userUpdated < 1 || !user || user.status !== 'deletion_pending') {
    return {
      success: false,
      user,
      revokedDevices: 0,
      deletedApiKeys: 0,
    }
  }

  return {
    success: true,
    user,
    revokedDevices,
    deletedApiKeys,
  }
}

function mapDeletionAudit(row: Record<string, any> | null | undefined): AccountDeletionFinalizationAudit | null {
  if (!row)
    return null
  const parsed = safeJsonParse(row.summary_json, { financialRecordsPreserved: true, coveredTables: [] }) as {
    financialRecordsPreserved?: boolean
    coveredTables?: string[]
  }
  return {
    userId: String(row.user_id),
    userIdHash: String(row.user_id_hash),
    status: 'finalized',
    requestedAt: row.requested_at ?? null,
    scheduledAt: row.scheduled_at ?? null,
    finalizedAt: String(row.finalized_at),
    summary: {
      financialRecordsPreserved: true,
      coveredTables: Array.isArray(parsed.coveredTables) ? parsed.coveredTables.map(String) : [],
    },
  }
}

export async function getAccountDeletionAudit(
  event: H3Event,
  userId: string,
): Promise<AccountDeletionFinalizationAudit | null> {
  const db = getD1Database(event)
  await ensurePrivacyDeletionAuditSchema(db)
  const row = await db.prepare(`
    SELECT user_id, user_id_hash, status, requested_at, scheduled_at, finalized_at, summary_json
    FROM ${DELETION_AUDITS_TABLE}
    WHERE user_id = ?1
    LIMIT 1
  `).bind(userId).first<Record<string, any>>()
  return mapDeletionAudit(row)
}

/**
 * Atomically and idempotently finalizes an expired `deletion_pending` account once its
 * recovery window has elapsed. Anonymizes `auth_users`, removes credentials/API keys/telemetry/
 * provider usage records, preserves durable financial accounting tables, and records a hashed
 * audit row in `privacy_deletion_audits` within one `db.batch()`.
 */
export async function finalizeAccountDeletion(
  event: H3Event,
  userId: string,
  options: { now?: Date } = {},
): Promise<AccountDeletionFinalizationResult> {
  const db = getD1Database(event)
  await Promise.all([
    ensurePrivacyDeletionAuditSchema(db),
    ensureAuthSchema(db),
    ensureApiKeySchema(db),
  ])

  const existingAudit = await getAccountDeletionAudit(event, userId)
  if (existingAudit) {
    return {
      userId,
      status: 'already_finalized',
      finalizedAt: existingAudit.finalizedAt,
      audit: existingAudit,
      counts: {},
    }
  }

  const nowIsoString = (options.now ?? new Date()).toISOString()
  const user = await getUserById(event, userId)
  if (!user)
    throw createError({ statusCode: 404, statusMessage: 'User not found.' })
  if (user.status !== 'deletion_pending')
    throw createError({ statusCode: 409, statusMessage: 'User is not pending deletion.' })
  if (!user.deletionScheduledAt || Date.parse(user.deletionScheduledAt) > Date.parse(nowIsoString))
    throw createError({ statusCode: 409, statusMessage: 'Account deletion recovery window has not elapsed.' })

  const existingTables = await listExistingTables(db, [
    ...FINALIZATION_DELETE_TABLES,
    'auth_device_auth_audits',
  ])

  const userIdHash = sha256Hex(userId)
  const anonymizedEmail = `deleted+${userIdHash.slice(0, 24)}@deleted.invalid`
  const deleteTables = FINALIZATION_DELETE_TABLES.filter(table => existingTables.has(table))
  const hasDeviceAudits = existingTables.has('auth_device_auth_audits')
  const coveredTables = [
    'auth_users',
    ...deleteTables,
    ...(hasDeviceAudits ? ['auth_device_auth_audits'] : []),
  ]
  const summary = {
    financialRecordsPreserved: true as const,
    coveredTables,
  }
  const auditGuard = `EXISTS (
    SELECT 1 FROM ${DELETION_AUDITS_TABLE}
    WHERE user_id = ?1 AND finalized_at = ?2
  )`

  const statements: D1PreparedStatement[] = [
    db.prepare(`
      UPDATE auth_users
      SET status = 'disabled',
          disabled_at = ?1,
          email = ?2,
          pending_email = NULL,
          name = NULL,
          image = NULL,
          email_verified = NULL,
          email_state = 'missing',
          locale = NULL,
          privacy_analytics = 0,
          privacy_crash_reports = 0,
          privacy_usage_data = 0,
          privacy_personalization = 0,
          allow_cli_ip_mismatch = 0,
          deletion_cancelled_at = NULL
      WHERE id = ?3
        AND status = 'deletion_pending'
        AND deletion_scheduled_at IS NOT NULL
        AND deletion_scheduled_at <= ?1
    `).bind(nowIsoString, anonymizedEmail, userId),
    db.prepare(`
      INSERT INTO ${DELETION_AUDITS_TABLE} (
        user_id, user_id_hash, status, requested_at, scheduled_at, finalized_at, summary_json
      )
      SELECT id, ?1, 'finalized', deletion_requested_at, deletion_scheduled_at, ?2, ?3
      FROM auth_users
      WHERE id = ?4 AND status = 'disabled' AND disabled_at = ?2
    `).bind(userIdHash, nowIsoString, JSON.stringify(summary), userId),
  ]

  const trackedLabels: string[] = ['auth_users', DELETION_AUDITS_TABLE]
  for (const table of deleteTables) {
    statements.push(db.prepare(`
      DELETE FROM ${table}
      WHERE user_id = ?1 AND ${auditGuard}
    `).bind(userId, nowIsoString))
    trackedLabels.push(table)
  }

  if (hasDeviceAudits) {
    statements.push(db.prepare(`
      UPDATE auth_device_auth_audits
      SET user_id = NULL,
          actor_user_id = CASE WHEN actor_user_id = ?1 THEN NULL ELSE actor_user_id END,
          ip = NULL,
          user_agent = NULL
      WHERE (user_id = ?1 OR actor_user_id = ?1) AND ${auditGuard}
    `).bind(userId, nowIsoString))
    trackedLabels.push('auth_device_auth_audits')
  }

  let batchResults: Awaited<ReturnType<D1Database['batch']>>
  try {
    batchResults = await db.batch(statements)
  }
  catch (error) {
    if (isUniqueConstraintError(error)) {
      const winner = await getAccountDeletionAudit(event, userId)
      if (winner) {
        return {
          userId,
          status: 'already_finalized',
          finalizedAt: winner.finalizedAt,
          audit: winner,
          counts: {},
        }
      }
    }
    throw error
  }

  const userChanged = Number((batchResults[0]?.meta as { changes?: number } | undefined)?.changes ?? 0)
  const auditInserted = Number((batchResults[1]?.meta as { changes?: number } | undefined)?.changes ?? 0)
  if (userChanged < 1 || auditInserted < 1) {
    const winner = await getAccountDeletionAudit(event, userId)
    if (winner) {
      return {
        userId,
        status: 'already_finalized',
        finalizedAt: winner.finalizedAt,
        audit: winner,
        counts: {},
      }
    }
    throw createError({ statusCode: 409, statusMessage: 'Account deletion could not be finalized.' })
  }

  const counts: Record<string, number> = {}
  for (let index = 0; index < trackedLabels.length; index += 1) {
    counts[trackedLabels[index]!] = Number((batchResults[index]?.meta as { changes?: number } | undefined)?.changes ?? 0)
  }

  const audit: AccountDeletionFinalizationAudit = {
    userId,
    userIdHash,
    status: 'finalized',
    requestedAt: user.deletionRequestedAt,
    scheduledAt: user.deletionScheduledAt,
    finalizedAt: nowIsoString,
    summary,
  }

  return {
    userId,
    status: 'finalized',
    finalizedAt: nowIsoString,
    audit,
    counts,
  }
}

export async function finalizeExpiredAccountDeletions(
  event: H3Event,
  options: { now?: Date, limit?: number } = {},
): Promise<ExpiredAccountDeletionBatchResult> {
  const db = getD1Database(event)
  await Promise.all([
    ensurePrivacyDeletionAuditSchema(db),
    ensureAuthSchema(db),
    ensureApiKeySchema(db),
  ])

  const now = options.now ?? new Date()
  const nowIsoString = now.toISOString()
  const limit = Number.isFinite(options.limit) && options.limit && options.limit > 0
    ? Math.min(Math.floor(options.limit), 200)
    : 50

  const { results } = await db.prepare(`
    SELECT id
    FROM auth_users
    WHERE status = 'deletion_pending'
      AND deletion_scheduled_at IS NOT NULL
      AND deletion_scheduled_at <= ?1
    ORDER BY deletion_scheduled_at ASC
    LIMIT ?2
  `).bind(nowIsoString, limit).all<{ id?: string }>()

  const dueUserIds = (results ?? []).map(row => row.id).filter((id): id is string => Boolean(id))
  const summary: ExpiredAccountDeletionBatchResult = {
    scanned: dueUserIds.length,
    finalized: 0,
    alreadyFinalized: 0,
    failed: 0,
    errors: [],
  }

  for (const userId of dueUserIds) {
    try {
      const outcome = await finalizeAccountDeletion(event, userId, { now })
      if (outcome.status === 'finalized')
        summary.finalized += 1
      else
        summary.alreadyFinalized += 1
    }
    catch (error) {
      summary.failed += 1
      summary.errors.push({
        userIdHash: sha256Hex(userId).slice(0, 16),
        message: error instanceof Error ? error.message : 'Account deletion finalization failed.',
      })
    }
  }

  return summary
}
