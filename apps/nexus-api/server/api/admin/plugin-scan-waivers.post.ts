import type { PluginSecurityFindingCode } from '@talex-touch/utils/plugin'
import { defineEventHandler, readBody } from 'h3'
import { logAdminAudit } from '../../utils/adminAuditStore'
import { requireAdmin } from '../../utils/auth'
import { createPluginSecurityScanWaiver } from '../../utils/pluginSecurityScanWaiverStore'

interface CreateWaiverBody {
  artifactSha256: string
  ruleId: PluginSecurityFindingCode
  reason: string
  expiresAt: string
  ticket?: string
}

export default defineEventHandler(async (event) => {
  const { userId } = await requireAdmin(event)
  const body = await readBody<CreateWaiverBody>(event)
  const waiver = await createPluginSecurityScanWaiver(event, userId, body)
  await logAdminAudit(event, {
    adminUserId: userId,
    action: 'plugin.scan_waiver.create',
    targetType: 'plugin_scan_waiver',
    targetId: waiver.id,
    targetLabel: `${waiver.ruleId}:${(waiver.artifactSha256 ?? '').slice(0, 12)}`,
    metadata: {
      ruleId: waiver.ruleId,
      expiresAt: waiver.expiresAt,
      ...(waiver.ticket ? { ticket: waiver.ticket } : {}),
    },
  })
  return { waiver }
})
