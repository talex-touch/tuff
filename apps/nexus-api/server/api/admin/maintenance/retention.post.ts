import { defineEventHandler, getQuery, readBody } from 'h3'
import { logAdminAudit, purgeExpiredAdminAudits } from '../../../utils/adminAuditStore'
import { requireAdminOrApiKey } from '../../../utils/auth'
import { runTelemetryRetention } from '../../../utils/telemetryRetentionStore'

const DEFAULT_AUDIT_RETENTION_DAYS = 90
const MAX_AUDIT_RETENTION_DAYS = 3650

function readBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean')
    return value
  if (typeof value === 'string') {
    const normalized = value.toLowerCase()
    if (['1', 'true', 'yes'].includes(normalized))
      return true
    if (['0', 'false', 'no'].includes(normalized))
      return false
  }
  return fallback
}

function readNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '')
    return undefined
  const numberValue = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(numberValue) ? numberValue : undefined
}

export default defineEventHandler(async (event) => {
  const { userId, authType } = await requireAdminOrApiKey(event, ['maintenance:write'])

  const query = getQuery(event)
  const body = await readBody(event).catch(() => ({}))
  const payload = body && typeof body === 'object' ? body as Record<string, unknown> : {}

  const result = await runTelemetryRetention(event, {
    telemetryRetentionDays: readNumber(payload.telemetryRetentionDays ?? query.telemetryRetentionDays),
    governanceRetentionDays: readNumber(payload.governanceRetentionDays ?? query.governanceRetentionDays),
    batchLimit: readNumber(payload.batchLimit ?? query.batchLimit),
    dryRun: readBoolean(payload.dryRun ?? query.dryRun, true),
  })

  const rawAuditRetentionDays = readNumber(payload.auditRetentionDays ?? query.auditRetentionDays)
  const auditRetentionDays = rawAuditRetentionDays && rawAuditRetentionDays > 0
    ? Math.min(Math.floor(rawAuditRetentionDays), MAX_AUDIT_RETENTION_DAYS)
    : DEFAULT_AUDIT_RETENTION_DAYS
  const auditCutoffIso = new Date(
    Date.now() - auditRetentionDays * 24 * 60 * 60 * 1000,
  ).toISOString()
  const adminAudits = await purgeExpiredAdminAudits(event, auditCutoffIso, {
    dryRun: result.dryRun,
    batchLimit: result.batchLimit,
  })

  const deletedTotal = result.tables.reduce((sum, table) => sum + table.deleted, 0)
    + (result.receipts?.deleted ?? 0)
    + adminAudits.deleted
  await logAdminAudit(event, {
    adminUserId: userId,
    action: 'maintenance.telemetry_retention.run',
    targetType: 'telemetry_retention',
    targetId: null,
    targetLabel: result.dryRun ? 'dry-run' : `delete ${deletedTotal} row(s)`,
    metadata: {
      authType,
      dryRun: result.dryRun,
      deletedTotal,
      telemetryRetentionDays: result.telemetryRetentionDays,
      governanceRetentionDays: result.governanceRetentionDays,
      auditRetentionDays,
      batchLimit: result.batchLimit,
      tables: result.tables.map(table => ({
        table: table.table,
        cutoff: table.cutoff,
        matched: table.matched,
        deleted: table.deleted,
      })),
      adminAudits,
      ...(result.receipts
        ? {
            receipts: {
              table: result.receipts.table,
              cutoff: result.receipts.cutoff,
              matched: result.receipts.matched,
              deleted: result.receipts.deleted,
            },
          }
        : {}),
    },
  })

  return {
    result: {
      ...result,
      auditRetentionDays,
      adminAudits,
    },
  }
})
