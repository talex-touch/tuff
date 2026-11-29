import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import { requireAdmin } from '../../../../../utils/auth'
import {
  runAdminProviderModelDiscovery,
  type AdminProviderModelsInput,
} from '../../../../../utils/adminAiProviderActions'

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const id = String(getRouterParam(event, 'id') || '').trim()
  if (!id)
    throw createError({ statusCode: 400, statusMessage: 'Provider id is required.' })

  const rawBody = await readBody<AdminProviderModelsInput>(event).catch(() => ({}))
  const body = rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) ? rawBody : {}

  return await runAdminProviderModelDiscovery(event, {
    ...body,
    providerId: id,
  })
})
