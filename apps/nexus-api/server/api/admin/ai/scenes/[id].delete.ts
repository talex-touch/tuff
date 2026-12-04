import { createError, defineEventHandler, getRouterParam } from 'h3'
import { logAdminAudit } from '../../../../utils/adminAuditStore'
import { requireAdmin } from '../../../../utils/auth'
import { deleteSceneRegistryEntry } from '../../../../utils/sceneRegistryStore'

export default defineEventHandler(async (event) => {
  const { userId } = await requireAdmin(event)
  const id = String(getRouterParam(event, 'id') || '').trim()
  if (!id)
    throw createError({ statusCode: 400, statusMessage: 'Scene id is required.' })

  await deleteSceneRegistryEntry(event, id)
  await logAdminAudit(event, {
    adminUserId: userId,
    action: 'ai.scene.delete',
    targetType: 'ai_scene',
    targetId: id,
    targetLabel: id,
  })
  return { ok: true, id }
})
