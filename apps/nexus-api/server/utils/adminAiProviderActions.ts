import type { H3Event } from 'h3'
import { createError } from 'h3'
import { isLlmAdapterKey } from '#shared/provider-registry'
import { discoverProviderModels, type DiscoverProviderModelsResult } from './intelligenceModels'
import {
  assertHttpBaseUrl,
  probeLlmProviderDirect,
  resolveDefaultLlmBaseUrl,
  type LlmProtocolAttempt,
  type LlmWireProtocol,
} from './llmProtocolAdapter'
import { getProviderCredential } from './providerCredentialStore'
import {
  getProviderRegistryEntry,
  type ProviderRegistryRecord,
} from './providerRegistryStore'
import { resolveProviderSceneAdapterKey } from './sceneCapabilityAdapterRegistry'
import { checkTencentMachineTranslationProvider } from './tencentMachineTranslationProvider'

export interface AdminProviderModelsInput {
  providerId?: unknown
  adapterKey?: unknown
  protocol?: unknown
  vendor?: unknown
  endpoint?: unknown
  baseUrl?: unknown
  apiKey?: unknown
  credentials?: unknown
}

export interface AdminProviderTestInput {
  providerId?: unknown
  adapterKey?: unknown
  protocol?: unknown
  vendor?: unknown
  authType?: unknown
  endpoint?: unknown
  baseUrl?: unknown
  apiKey?: unknown
  credentials?: unknown
  model?: unknown
  defaultModel?: unknown
  models?: unknown
  prompt?: unknown
  capability?: unknown
  resolvedProtocol?: unknown
  timeoutMs?: unknown
}

export interface AdminProviderTestResponse {
  success: boolean
  providerId?: string
  adapterKey: string
  protocol: LlmWireProtocol | null
  model: string
  endpoint: string
  latency: number
  output?: string
  traceId?: string
  attempts: LlmProtocolAttempt[]
  message: string
  error?: {
    code?: string
    message: string
    status?: number
  }
}

function readOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function extractDraftApiKey(apiKeyField: unknown, credentialsField: unknown): string | undefined {
  const direct = readOptionalString(apiKeyField)
  if (direct)
    return direct
  if (credentialsField && typeof credentialsField === 'object' && !Array.isArray(credentialsField)) {
    const rec = credentialsField as Record<string, unknown>
    return readOptionalString(rec.apiKey)
  }
  return undefined
}

function extractFirstModel(modelsField: unknown): string | undefined {
  if (Array.isArray(modelsField)) {
    for (const item of modelsField) {
      const value = readOptionalString(item)
      if (value)
        return value
    }
    return undefined
  }
  if (typeof modelsField === 'string') {
    for (const part of modelsField.split(/[\n,]/)) {
      const value = part.trim()
      if (value)
        return value
    }
  }
  return undefined
}

async function resolveExistingApiKey(event: H3Event, provider: ProviderRegistryRecord | null): Promise<string | null> {
  if (!provider || provider.authType !== 'api_key' || !provider.authRef)
    return null
  const credential = await getProviderCredential(event, provider.authRef)
  return credential && 'apiKey' in credential && credential.apiKey ? credential.apiKey : null
}

function resolveProviderEndpoint(
  draftEndpoint: string | undefined,
  draftBaseUrl: string | undefined,
  existing: ProviderRegistryRecord | null,
): string | undefined {
  return draftEndpoint
    ?? draftBaseUrl
    ?? readOptionalString(existing?.endpoint)
    ?? readOptionalString(existing?.metadata?.baseUrl)
}

function resolveNormalizedOrigin(rawUrl: string): string {
  const validated = assertHttpBaseUrl(rawUrl)
  return new URL(validated).origin
}

function assertStoredKeyOriginMatches(options: {
  existing: ProviderRegistryRecord | null
  targetAdapterKey: string
  targetVendor: string
  targetEndpoint: string | undefined
}): void {
  const { existing } = options
  if (!existing)
    return

  const storedEndpoint = readOptionalString(existing.endpoint)
    ?? readOptionalString(existing.metadata?.baseUrl)
  const storedEffectiveUrl = resolveDefaultLlmBaseUrl({
    adapterKey: resolveProviderSceneAdapterKey(existing) ?? undefined,
    vendor: existing.vendor,
    endpoint: storedEndpoint,
  })
  const targetEffectiveUrl = resolveDefaultLlmBaseUrl({
    adapterKey: options.targetAdapterKey,
    vendor: options.targetVendor,
    endpoint: options.targetEndpoint,
  })

  if (resolveNormalizedOrigin(targetEffectiveUrl) !== resolveNormalizedOrigin(storedEffectiveUrl)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'An explicit API key is required when the endpoint origin differs from the saved provider.',
    })
  }
}

export async function runAdminProviderModelDiscovery(
  event: H3Event,
  input: AdminProviderModelsInput,
): Promise<DiscoverProviderModelsResult> {
  const providerId = readOptionalString(input.providerId)
  const existing = providerId ? await getProviderRegistryEntry(event, providerId) : null
  if (providerId && !existing) {
    throw createError({ statusCode: 404, statusMessage: 'Provider not found.' })
  }

  const adapterKey = (
    readOptionalString(input.adapterKey)
    ?? readOptionalString(input.protocol)
    ?? (existing ? resolveProviderSceneAdapterKey(existing) ?? undefined : undefined)
    ?? 'llm-auto'
  ).toLowerCase()

  if (!isLlmAdapterKey(adapterKey)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Model discovery is not supported for this adapter.',
    })
  }

  const endpoint = resolveProviderEndpoint(
    readOptionalString(input.endpoint),
    readOptionalString(input.baseUrl),
    existing,
  )
  const vendor = readOptionalString(input.vendor) ?? existing?.vendor ?? 'custom'
  const draftApiKey = extractDraftApiKey(input.apiKey, input.credentials)
  if (!draftApiKey && existing) {
    assertStoredKeyOriginMatches({
      existing,
      targetAdapterKey: adapterKey,
      targetVendor: vendor,
      targetEndpoint: endpoint,
    })
  }
  const apiKey = draftApiKey ?? await resolveExistingApiKey(event, existing)

  const authType = existing?.authType ?? 'api_key'
  if (authType !== 'none' && !apiKey) {
    throw createError({
      statusCode: 400,
      statusMessage: 'API key is required to fetch models.',
    })
  }

  return await discoverProviderModels({
    adapterKey,
    vendor,
    baseUrl: endpoint,
    apiKey,
  })
}

export async function runAdminProviderLiveTest(
  event: H3Event,
  input: AdminProviderTestInput,
): Promise<AdminProviderTestResponse> {
  const providerId = readOptionalString(input.providerId)
  const existing = providerId ? await getProviderRegistryEntry(event, providerId) : null
  if (providerId && !existing) {
    throw createError({ statusCode: 404, statusMessage: 'Provider not found.' })
  }

  const adapterKey = (
    readOptionalString(input.adapterKey)
    ?? readOptionalString(input.protocol)
    ?? (existing ? resolveProviderSceneAdapterKey(existing) ?? undefined : undefined)
    ?? 'llm-auto'
  ).toLowerCase()

  const endpoint = resolveProviderEndpoint(
    readOptionalString(input.endpoint),
    readOptionalString(input.baseUrl),
    existing,
  ) ?? ''
  const vendor = readOptionalString(input.vendor) ?? existing?.vendor ?? 'custom'
  const authType = readOptionalString(input.authType) ?? existing?.authType ?? 'api_key'

  if (isLlmAdapterKey(adapterKey)) {
    const draftApiKey = extractDraftApiKey(input.apiKey, input.credentials)
    if (!draftApiKey && existing) {
      assertStoredKeyOriginMatches({
        existing,
        targetAdapterKey: adapterKey,
        targetVendor: vendor,
        targetEndpoint: endpoint || undefined,
      })
    }
    const apiKey = draftApiKey ?? await resolveExistingApiKey(event, existing)
    const model = readOptionalString(input.model)
      ?? readOptionalString(input.defaultModel)
      ?? extractFirstModel(input.models)
      ?? readOptionalString(existing?.metadata?.defaultModel)
      ?? extractFirstModel(existing?.metadata?.models)
      ?? ''

    if (authType !== 'none' && !apiKey) {
      return {
        success: false,
        ...(providerId ? { providerId } : {}),
        adapterKey,
        protocol: null,
        model,
        endpoint,
        latency: 0,
        attempts: [],
        message: 'API key is required to test this provider.',
        error: {
          code: 'AUTH_REQUIRED',
          message: 'API key is required to test this provider.',
        },
      }
    }

    const timeoutMs = typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs)
      ? Math.max(5000, Math.min(60_000, Math.floor(input.timeoutMs)))
      : undefined

    const probe = await probeLlmProviderDirect({
      adapterKey,
      vendor,
      endpoint: endpoint || undefined,
      apiKey,
      model,
      prompt: readOptionalString(input.prompt),
      timeoutMs,
      resolvedProtocol: readOptionalString(input.resolvedProtocol)
        ?? readOptionalString(existing?.metadata?.resolvedProtocol)
        ?? null,
      transport: readOptionalString(existing?.metadata?.transport) ?? null,
    })

    return {
      success: probe.success,
      ...(providerId ? { providerId } : {}),
      adapterKey,
      protocol: probe.protocol,
      model: probe.model,
      endpoint: probe.endpoint || endpoint,
      latency: probe.latency,
      output: probe.output,
      traceId: probe.traceId,
      attempts: probe.attempts,
      message: probe.message,
      ...(probe.error ? { error: probe.error } : {}),
    }
  }

  if (adapterKey === 'tencent-translation' && existing) {
    const result = await checkTencentMachineTranslationProvider(event, existing, {
      capability: readOptionalString(input.capability),
    })
    return {
      success: result.success,
      providerId: existing.id,
      adapterKey,
      protocol: null,
      model: '',
      endpoint: result.endpoint || endpoint,
      latency: result.latency,
      traceId: result.requestId,
      attempts: [],
      message: result.message,
      ...(result.error ? { error: result.error } : {}),
    }
  }

  return {
    success: false,
    ...(providerId ? { providerId } : {}),
    adapterKey,
    protocol: null,
    model: '',
    endpoint,
    latency: 0,
    attempts: [],
    message: adapterKey === 'tencent-translation'
      ? 'Save this provider first before running a Tencent Cloud connectivity test.'
      : 'Connectivity test is not supported for this adapter.',
    error: {
      code: 'PROVIDER_CHECK_UNSUPPORTED',
      message: adapterKey === 'tencent-translation'
        ? 'Save this provider first before running a Tencent Cloud connectivity test.'
        : 'Connectivity test is not supported for this adapter.',
    },
  }
}
