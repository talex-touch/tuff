import { createError, defineEventHandler, getQuery } from 'h3'
import { listAdminAudits } from '../../utils/adminAuditStore'
import { requireAdmin } from '../../utils/auth'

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
  const page = Math.max(1, Math.floor(Number(query.page) || 1))
  const limit = Math.min(100, Math.max(1, Math.floor(Number(query.limit) || 20)))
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

  const { audits, total } = await listAdminAudits(event, {
    page,
    limit,
    action,
    targetType,
    adminUserId,
    search,
    from,
    to,
  })

  return {
    audits,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  }
})
