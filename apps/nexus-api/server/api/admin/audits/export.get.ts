import { createError, defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { exportAdminAuditsWithHashChain } from '../../../utils/adminAuditStore'
import { requireAdmin } from '../../../utils/auth'

function readOptionalTrimmed(value: unknown): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function parseIsoBoundary(value: unknown, label: 'from' | 'to'): string | undefined {
  const raw = readOptionalTrimmed(value)
  if (!raw)
    return undefined
  const parsed = Date.parse(raw)
  if (!Number.isFinite(parsed)) {
    throw createError({
      statusCode: 400,
      statusMessage: `Invalid ${label} timestamp.`,
    })
  }
  return new Date(parsed).toISOString()
}

export default defineEventHandler(async (event) => {
  await requireAdmin(event)

  const query = getQuery(event)
  const rawFormat = (readOptionalTrimmed(query.format) ?? 'json').toLowerCase()
  if (rawFormat !== 'json' && rawFormat !== 'csv') {
    throw createError({
      statusCode: 400,
      statusMessage: 'Invalid export format. Expected "json" or "csv".',
    })
  }

  const action = readOptionalTrimmed(query.action)
  const targetType = readOptionalTrimmed(query.targetType)
  const adminUserId = readOptionalTrimmed(query.adminUserId)
  const search = readOptionalTrimmed(query.search ?? query.q)
  const from = parseIsoBoundary(query.from, 'from')
  const to = parseIsoBoundary(query.to, 'to')

  if (from && to && from > to) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Invalid time range: from must be less than or equal to to.',
    })
  }

  const rawLimit = Number(query.limit)
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(5000, Math.floor(rawLimit)) : 1000

  const exported = await exportAdminAuditsWithHashChain(event, {
    format: rawFormat,
    action,
    targetType,
    adminUserId,
    search,
    from,
    to,
    limit,
  })

  setResponseHeader(event, 'content-type', exported.contentType)
  setResponseHeader(event, 'content-disposition', `attachment; filename="${exported.filename}"`)
  setResponseHeader(event, 'cache-control', 'no-store')
  setResponseHeader(event, 'x-audit-chain-algorithm', exported.algorithm)
  setResponseHeader(event, 'x-audit-chain-head', exported.headHash)
  setResponseHeader(event, 'x-audit-chain-count', String(exported.total))

  if (rawFormat === 'csv') {
    return exported.content
  }

  return {
    schema: exported.schema,
    algorithm: exported.algorithm,
    genesisHash: exported.genesisHash,
    headHash: exported.headHash,
    exportedAt: exported.exportedAt,
    total: exported.total,
    entries: exported.entries,
  }
})
