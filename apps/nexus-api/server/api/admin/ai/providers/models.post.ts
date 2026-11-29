import { createError, defineEventHandler, readBody } from 'h3'
import { requireAdmin } from '../../../../utils/auth'
import {
  runAdminProviderModelDiscovery,
  type AdminProviderModelsInput,
} from '../../../../utils/adminAiProviderActions'

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const rawBody = await readBody<AdminProviderModelsInput>(event)
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw createError({ statusCode: 400, statusMessage: 'Request body must be a JSON object.' })
  }

  return await runAdminProviderModelDiscovery(event, rawBody)
})
