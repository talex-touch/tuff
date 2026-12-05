import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { logAdminAudit } from '../../../../../utils/adminAuditStore'
import { requireAdmin } from '../../../../../utils/auth'
import { setPluginReviewStatus } from '../../../../../utils/pluginReviewStore'

const ALLOWED_STATUSES = ['approved', 'rejected'] as const

export default defineEventHandler(async (event) => {
  const { userId } = await requireAdmin(event)
  const id = (getRouterParam(event, 'id') ?? event.context.params?.id ?? '').trim()

  if (!id) {
    throw createError({ statusCode: 400, statusMessage: 'Review id is required.' })
  }

  const body = await readBody<{ status?: string }>(event)
  const status = body?.status?.trim()

  if (!status || !(ALLOWED_STATUSES as readonly string[]).includes(status)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid status.' })
  }

  const review = await setPluginReviewStatus(event, id, status as (typeof ALLOWED_STATUSES)[number])

  if (!review) {
    throw createError({ statusCode: 404, statusMessage: 'Review not found.' })
  }

  await logAdminAudit(event, {
    adminUserId: userId,
    action: 'store.review.status.update',
    targetType: 'plugin_review',
    targetId: review.id,
    targetLabel: review.pluginId,
    metadata: { status },
  })

  return { review }
})
