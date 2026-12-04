import { randomUUID } from 'node:crypto'
import { createError, defineEventHandler, readBody } from 'h3'
import { resolveProviderProtocol } from '#shared/provider-registry'
import { logAdminAudit } from '../../../../utils/adminAuditStore'
import { requireAdmin } from '../../../../utils/auth'
import { storeProviderCredential } from '../../../../utils/providerCredentialStore'
import { extractProviderQuotaConfig } from '../../../../utils/providerQuota'
import {
  assertNoPlainProviderSecrets,
  createProviderRegistryEntry,
  type CreateProviderRegistryInput,
} from '../../../../utils/providerRegistryStore'

function toSlug(value: unknown): string {
  const base = typeof value === 'string'
    ? value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
    : ''
  return (base || randomUUID().slice(0, 12)).slice(0, 60)
}

export default defineEventHandler(async (event) => {
  const { userId } = await requireAdmin(event)
  const rawBody = await readBody<Record<string, unknown>>(event)
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw createError({ statusCode: 400, statusMessage: 'Request body must be a JSON object.' })
  }

  const { credentials, quota, protocol, baseUrl, models, ...rest } = rawBody
  const baseMetadata = rest.metadata && typeof rest.metadata === 'object' && !Array.isArray(rest.metadata)
    ? { ...(rest.metadata as Record<string, unknown>) }
    : {}
  if (typeof protocol === 'string' && protocol.trim() && !baseMetadata.adapterKey)
    baseMetadata.adapterKey = protocol.trim()

  const resolvedProtocolDef = typeof baseMetadata.adapterKey === 'string'
    ? resolveProviderProtocol(baseMetadata.adapterKey.trim())
    : undefined
  const authType = typeof rest.authType === 'string' && rest.authType.trim()
    ? rest.authType.trim()
    : (resolvedProtocolDef?.authType ?? 'api_key')
  const vendor = typeof rest.vendor === 'string' && rest.vendor.trim()
    ? rest.vendor.trim()
    : (resolvedProtocolDef?.vendor ?? 'custom')
  let authRef = typeof rest.authRef === 'string' && rest.authRef.trim() ? rest.authRef.trim() : undefined

  if (authType !== 'none' && !authRef) {
    authRef = `secure://providers/${toSlug(rest.name)}-${randomUUID().slice(0, 6)}`
  }

  if (typeof baseUrl === 'string' && baseUrl.trim() && !baseMetadata.baseUrl)
    baseMetadata.baseUrl = baseUrl.trim()
  if (Array.isArray(models) && !baseMetadata.models)
    baseMetadata.models = models
  if (quota !== undefined) {
    if (quota === null)
      delete baseMetadata.quota
    else
      baseMetadata.quota = quota
  }

  const endpoint = rest.endpoint !== undefined
    ? rest.endpoint
    : (typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : undefined)

  const sanitizedInput: CreateProviderRegistryInput = {
    ...(rest as unknown as CreateProviderRegistryInput),
    vendor,
    authType,
    authRef,
    ...(endpoint !== undefined ? { endpoint } : {}),
    metadata: Object.keys(baseMetadata).length > 0 ? baseMetadata : rest.metadata,
  }

  // Ensure no plaintext secrets leak into provider_registry metadata or fields.
  assertNoPlainProviderSecrets(sanitizedInput)

  const created = await createProviderRegistryEntry(event, sanitizedInput, userId)

  let hasCredential = created.authType === 'none'
  if (credentials !== undefined && created.authType !== 'none' && created.authRef) {
    await storeProviderCredential(event, {
      authRef: created.authRef,
      authType: created.authType,
      credentials,
    }, userId)
    hasCredential = true
  }

  await logAdminAudit(event, {
    adminUserId: userId,
    action: 'ai.provider.create',
    targetType: 'ai_provider',
    targetId: created.id,
    targetLabel: created.name,
    metadata: {
      vendor: created.vendor,
      authType: created.authType,
      status: created.status,
      hasCredential,
    },
  })

  return {
    provider: {
      ...created,
      hasCredential,
      quota: extractProviderQuotaConfig(created.metadata),
    },
  }
})
