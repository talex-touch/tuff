import { createError, defineEventHandler, getRouterParam } from 'h3'
import { logAdminAudit } from '../../../utils/adminAuditStore'
import { requireAdmin } from '../../../utils/auth'
import { revokePluginSecurityScanWaiver } from '../../../utils/pluginSecurityScanWaiverStore'

export default defineEventHandler(async (event) => {
  const { userId } = await requireAdmin(event)
  const id = (getRouterParam(event, 'id') ?? event.context.params?.id ?? '').trim()
  if (!id)
    throw createError({ statusCode: 400, statusMessage: 'Waiver id is required.' })
  const waiver = await revokePluginSecurityScanWaiver(event, id, userId)
  await logAdminAudit(event, {
    adminUserId: userId,
    action: 'plugin.scan_waiver.revoke',
    targetType: 'plugin_scan_waiver',
    targetId: waiver.id,
    targetLabel: `${waiver.ruleId}:${(waiver.artifactSha256 ?? '').slice(0, 12)}`,
    metadata: { ruleId: waiver.ruleId },
  })
  return { waiver }
})
