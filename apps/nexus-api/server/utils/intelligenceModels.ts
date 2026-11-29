import { networkClient } from '@talex-touch/utils/network'
import {
  assertHttpBaseUrl,
  detectLlmProtocolFromEndpoint,
  normalizeLlmApiBaseUrl,
  resolveDefaultLlmBaseUrl,
  stripLlmEndpointSuffix,
  summarizeUpstreamError,
  type LlmWireProtocol,
} from './llmProtocolAdapter'

const DEFAULT_BASE_URLS: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  dashscope: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  siliconflow: 'https://api.siliconflow.cn/v1',
  local: 'http://localhost:11434',
  custom: 'https://api.openai.com/v1',
}

const OPENAI_COMPATIBLE_TYPES = new Set(['openai', 'deepseek', 'dashscope', 'siliconflow', 'custom'])
const ALL_STATUS_CODES = Array.from({ length: 500 }, (_, index) => index + 100)
const ANTHROPIC_API_VERSION = '2023-06-01'

function trimBaseUrl(value: string): string {
  return value.replace(/\/+$/, '')
}

export function buildOpenAiCompatBaseUrls(baseUrl: string): string[] {
  const normalized = normalizeLlmApiBaseUrl(baseUrl)
  const stripped = stripLlmEndpointSuffix(assertHttpBaseUrl(baseUrl))
  const candidates = [normalized]
  if (stripped.baseUrl && !candidates.includes(stripped.baseUrl))
    candidates.push(stripped.baseUrl)
  return candidates
}

export function resolveProviderBaseUrl(type: string, baseUrl?: string | null): string {
  if (typeof baseUrl === 'string' && baseUrl.trim().length > 0)
    return trimBaseUrl(baseUrl.trim())

  const fallback = DEFAULT_BASE_URLS.openai ?? 'https://api.openai.com/v1'
  return DEFAULT_BASE_URLS[type] ?? fallback
}

function buildModelEndpointCandidates(baseUrl: string): string[] {
  const validated = assertHttpBaseUrl(baseUrl)
  if (/\/models$/i.test(validated))
    return [validated]
  return buildOpenAiCompatBaseUrls(validated).map(candidate => `${candidate}/models`)
}

function extractModelIds(data: unknown): string[] {
  if (!data || typeof data !== 'object')
    return []
  const record = data as Record<string, unknown>
  const rawList = Array.isArray(record.data)
    ? record.data
    : Array.isArray(record.models)
      ? record.models
      : Array.isArray(data)
        ? data
        : []

  const seen = new Set<string>()
  const models: string[] = []
  for (const item of rawList) {
    const id = typeof item === 'string'
      ? item.trim()
      : item && typeof item === 'object'
        ? String((item as Record<string, unknown>).id ?? (item as Record<string, unknown>).name ?? '').trim()
        : ''
    if (id && !seen.has(id)) {
      seen.add(id)
      models.push(id)
    }
  }
  return models
}

export interface DiscoverProviderModelsResult {
  models: string[]
  endpoint: string
  detectedAuthStyle: 'bearer' | 'anthropic'
  detectedProtocolHint: LlmWireProtocol | null
}

export async function discoverProviderModels(options: {
  adapterKey?: string | null
  vendor?: string | null
  baseUrl?: string | null
  apiKey?: string | null
}): Promise<DiscoverProviderModelsResult> {
  const resolvedBaseUrl = resolveDefaultLlmBaseUrl({
    adapterKey: options.adapterKey,
    vendor: options.vendor,
    endpoint: options.baseUrl,
  })
  const endpoints = buildModelEndpointCandidates(resolvedBaseUrl)
  const detectedFromUrl = detectLlmProtocolFromEndpoint(options.baseUrl ?? resolvedBaseUrl)
  const preferAnthropicHeaders = options.adapterKey === 'anthropic-messages'
    || options.vendor === 'anthropic'
    || detectedFromUrl === 'anthropic-messages'

  const authStyles: Array<'bearer' | 'anthropic'> = preferAnthropicHeaders
    ? ['anthropic', 'bearer']
    : ['bearer', 'anthropic']
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : ''

  let lastError: Error | null = null

  for (const endpoint of endpoints) {
    for (let authIndex = 0; authIndex < authStyles.length; authIndex++) {
      const authStyle = authStyles[authIndex]!
      const headers: Record<string, string> = authStyle === 'anthropic'
        ? {
            'anthropic-version': ANTHROPIC_API_VERSION,
            ...(apiKey ? { 'x-api-key': apiKey } : {}),
          }
        : {
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
          }

      try {
        const res = await networkClient.request<Record<string, unknown> | string>({
          method: 'GET',
          url: endpoint,
          headers,
          timeoutMs: 15_000,
          validateStatus: ALL_STATUS_CODES,
        })

        if (res.status >= 200 && res.status < 300) {
          let payload: unknown = res.data
          if (typeof payload === 'string') {
            try {
              payload = JSON.parse(payload)
            }
            catch {
              throw new Error(`Model discovery endpoint returned non-JSON response (${res.status}).`)
            }
          }
          const models = extractModelIds(payload)
          return {
            models,
            endpoint,
            detectedAuthStyle: authStyle,
            detectedProtocolHint: detectedFromUrl ?? (authStyle === 'anthropic' ? 'anthropic-messages' : null),
          }
        }

        const detail = summarizeUpstreamError(res.data)
        const error = new Error(`API returned ${res.status}${detail ? `: ${detail}` : ''}`) as Error & { status?: number }
        error.status = res.status
        lastError = error

        // On 404/405, skip alternate auth style for the same URL and try next URL candidate
        if (res.status === 404 || res.status === 405)
          break
        // On 401/403/400, try the alternate auth header style (e.g. Bearer <-> x-api-key)
        if (res.status === 401 || res.status === 403 || res.status === 400)
          continue
        // On 5xx / 429, stop immediately and surface error
        throw error
      }
      catch (cause) {
        const err = cause instanceof Error ? cause : new Error('Failed to fetch models.')
        lastError = err
        const status = (err as Error & { status?: number }).status
        if (status && status >= 500)
          throw err
      }
    }
  }

  throw lastError ?? new Error('Failed to fetch models.')
}

export async function fetchProviderModels(options: {
  type: string
  baseUrl?: string | null
  apiKey?: string | null
  adapterKey?: string | null
}): Promise<string[]> {
  const resolvedBaseUrl = resolveProviderBaseUrl(options.type, options.baseUrl)

  if (options.type === 'local') {
    const res = await networkClient.request<{ models?: Array<{ name: string }> }>({
      method: 'GET',
      url: `${assertHttpBaseUrl(resolvedBaseUrl)}/api/tags`,
      timeoutMs: 10_000,
      validateStatus: ALL_STATUS_CODES,
    })
    if (res.status < 200 || res.status >= 300)
      throw new Error(`Local server returned ${res.status}`)
    return (res.data.models || []).map(model => model.name)
  }

  if (options.type !== 'anthropic' && !OPENAI_COMPATIBLE_TYPES.has(options.type)) {
    throw new Error(`Unsupported provider type: ${options.type}`)
  }

  const result = await discoverProviderModels({
    adapterKey: options.adapterKey ?? (options.type === 'anthropic' ? 'anthropic-messages' : 'llm-auto'),
    vendor: options.type,
    baseUrl: resolvedBaseUrl,
    apiKey: options.apiKey,
  })
  return result.models
}
