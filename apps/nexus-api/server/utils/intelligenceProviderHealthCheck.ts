import type { H3Event } from 'h3'
import type { ProviderCheckOptions, ProviderCheckResult } from './providerCheck'
import type { ProviderRegistryRecord } from './providerRegistryStore'
import { isLlmAdapterKey } from '#shared/provider-registry'
import { invokeIntelligenceVisionOcr } from './intelligenceVisionOcrProvider'
import { probeLlmProviderDirect } from './llmProtocolAdapter'
import { getProviderCredential } from './providerCredentialStore'
import { resolveProviderSceneAdapterKey } from './sceneCapabilityAdapterRegistry'

const DEFAULT_CHECK_CAPABILITY = 'text.chat'
const VISION_OCR_CAPABILITY = 'vision.ocr'
const DEFAULT_OCR_HEALTHCHECK_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l5IaKQAAAABJRU5ErkJggg=='

interface IntelligenceProviderCheckOptions extends ProviderCheckOptions {
  model?: string
  prompt?: string
  timeoutMs?: number
  imageDataUrl?: string
  imageBase64?: string
  language?: string
}


function normalizeCapability(value: string | undefined): string {
  return value?.trim() || DEFAULT_CHECK_CAPABILITY
}

function providerHasCapability(provider: ProviderRegistryRecord, capability: string) {
  return provider.capabilities.some(item => item.capability === capability)
}

function readOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed || undefined
}

function errorCodeForMessage(message: string): string {
  const normalized = message.toLowerCase()
  if (normalized.includes('api key') || normalized.includes('credential') || normalized.includes('auth'))
    return 'AUTH_REQUIRED'
  if (normalized.includes('not found'))
    return 'PROVIDER_NOT_FOUND'
  if (normalized.includes('timeout'))
    return 'PROVIDER_TIMEOUT'
  return 'PROVIDER_REQUEST_FAILED'
}

function normalizeErrorDetail(error: unknown) {
  if (!(error instanceof Error)) {
    return {
      message: 'Intelligence provider check failed.',
      endpoint: '',
      status: undefined,
    }
  }

  const detail = error as Error & {
    endpoint?: unknown
    status?: unknown
  }

  return {
    message: error.message || 'Intelligence provider check failed.',
    endpoint: typeof detail.endpoint === 'string' ? detail.endpoint : '',
    status: typeof detail.status === 'number' ? detail.status : undefined,
  }
}

export function isIntelligenceProviderRegistryEntry(provider: ProviderRegistryRecord): boolean {
  const adapterKey = resolveProviderSceneAdapterKey(provider)
  return isLlmAdapterKey(adapterKey)
}

function resolveProviderDefaultModel(provider: ProviderRegistryRecord, override?: string): string {
  const explicit = readOptionalString(override)
  if (explicit)
    return explicit
  const defaultModel = typeof provider.metadata?.defaultModel === 'string'
    ? provider.metadata.defaultModel.trim()
    : ''
  if (defaultModel)
    return defaultModel
  const models = Array.isArray(provider.metadata?.models)
    ? provider.metadata.models.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []
  return models[0]?.trim() || ''
}

async function resolveProviderApiKeyForCheck(event: H3Event, provider: ProviderRegistryRecord): Promise<string | null> {
  if (provider.authType === 'none')
    return null
  if (provider.authType !== 'api_key' || !provider.authRef)
    return null
  const credential = await getProviderCredential(event, provider.authRef)
  return credential && 'apiKey' in credential && credential.apiKey ? credential.apiKey : null
}

export async function checkIntelligenceProviderRegistryEntry(
  event: H3Event,
  _userId: string,
  provider: ProviderRegistryRecord,
  options: IntelligenceProviderCheckOptions = {},
): Promise<ProviderCheckResult> {
  const capability = normalizeCapability(options.capability)
  const endpoint = provider.endpoint?.trim()
    || (typeof provider.metadata?.baseUrl === 'string' ? provider.metadata.baseUrl.trim() : '')

  if (provider.status === 'disabled') {
    return {
      success: false,
      providerId: provider.id,
      capability,
      latency: 0,
      endpoint,
      message: 'Provider is disabled.',
      error: { code: 'PROVIDER_DISABLED', message: 'Provider is disabled.' },
    }
  }

  if (!isIntelligenceProviderRegistryEntry(provider)) {
    return {
      success: false,
      providerId: provider.id,
      capability,
      latency: 0,
      endpoint,
      message: 'Provider check is not supported for this adapter.',
      error: { code: 'PROVIDER_CHECK_UNSUPPORTED', message: 'Provider check is not supported for this adapter.' },
    }
  }

  const hasRequestedCapability = options.capability
    ? providerHasCapability(provider, capability)
    : provider.capabilities.length === 0 || providerHasCapability(provider, capability) || providerHasCapability(provider, 'chat.completion')

  if (!hasRequestedCapability) {
    return {
      success: false,
      providerId: provider.id,
      capability,
      latency: 0,
      endpoint,
      message: 'Provider capability is not supported.',
      error: { code: 'CAPABILITY_UNSUPPORTED', message: 'Provider capability is not supported.' },
    }
  }

  const startedAt = Date.now()

  if (capability === VISION_OCR_CAPABILITY) {
    try {
      const imageDataUrl = readOptionalString(options.imageDataUrl)
      const imageBase64 = readOptionalString(options.imageBase64)
      const result = await invokeIntelligenceVisionOcr(event, provider, {
        source: imageDataUrl
          ? { type: 'data-url', dataUrl: imageDataUrl }
          : imageBase64
            ? { type: 'base64', base64: imageBase64 }
            : { type: 'data-url', dataUrl: DEFAULT_OCR_HEALTHCHECK_DATA_URL },
        language: readOptionalString(options.language),
        prompt: readOptionalString(options.prompt)
          ?? 'Extract OCR text from this image and return compact JSON. If no readable text is visible, return {"text":"no visible text","confidence":0,"language":"unknown","keywords":[],"blocks":[]}.',
        includeLayout: true,
        includeKeywords: true,
      })

      return {
        success: true,
        providerId: provider.id,
        capability,
        latency: result.latencyMs,
        endpoint,
        model: result.model,
        requestId: result.providerRequestId,
        message: 'Intelligence vision OCR check succeeded.',
      }
    }
    catch (error) {
      const detail = normalizeErrorDetail(error)
      const message = detail.message || 'Intelligence vision OCR check failed.'
      return {
        success: false,
        providerId: provider.id,
        capability,
        latency: Date.now() - startedAt,
        endpoint: detail.endpoint || endpoint,
        message,
        error: {
          code: errorCodeForMessage(message),
          message,
          status: detail.status,
        },
      }
    }
  }

  const apiKey = await resolveProviderApiKeyForCheck(event, provider)
  if (provider.authType !== 'none' && !apiKey) {
    return {
      success: false,
      providerId: provider.id,
      capability,
      latency: 0,
      endpoint,
      message: 'Provider API key credential is missing.',
      error: {
        code: 'AUTH_REQUIRED',
        message: 'Provider API key credential is missing.',
      },
    }
  }

  const model = resolveProviderDefaultModel(provider, options.model)
  const adapterKey = resolveProviderSceneAdapterKey(provider) ?? 'llm-auto'
  const probe = await probeLlmProviderDirect({
    adapterKey,
    vendor: provider.vendor,
    endpoint,
    apiKey,
    model,
    prompt: options.prompt,
    timeoutMs: options.timeoutMs,
    resolvedProtocol: typeof provider.metadata?.resolvedProtocol === 'string'
      ? provider.metadata.resolvedProtocol
      : null,
    transport: typeof provider.metadata?.transport === 'string'
      ? provider.metadata.transport
      : null,
  })

  return {
    success: probe.success,
    providerId: provider.id,
    capability,
    latency: probe.latency,
    endpoint: probe.endpoint || endpoint,
    requestId: probe.traceId,
    protocol: probe.protocol,
    model: probe.model,
    output: probe.output,
    attempts: probe.attempts,
    message: probe.message,
    ...(probe.error ? { error: probe.error } : {}),
  }
}
