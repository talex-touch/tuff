import YAML from 'yaml'
import type { IntelligenceProviderConfig } from '@talex-touch/tuff-intelligence'
import { IntelligenceProviderType } from '@talex-touch/tuff-intelligence'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import { parseConfig, parseModelProviders } from '../ai-import-config-parser'
import type { IntelligenceProvider } from '../runtime/base-provider'
import { AnthropicProvider } from './anthropic-provider'
import {
  createNetworkServiceFetch,
  type OpenAiClientFetch,
  OpenAiCompatibleLangChainProvider
} from './langchain-openai-compatible-provider'
import { codexDir, ompAgentDir } from './pi-model-catalog'

export type ThirdPartyCli = 'codex' | 'claude' | 'omp' | 'gemini' | 'opencode'

export const CODEX_CONFIG_PROVIDER_ID = 'codex-config'
export const CLAUDE_CONFIG_PROVIDER_ID = 'claude-config'
export const OMP_CONFIG_PROVIDER_ID = 'omp-config'
export const GEMINI_CONFIG_PROVIDER_ID = 'gemini-config'
export const OPENCODE_CONFIG_PROVIDER_ID = 'opencode-config'

/** A model endpoint read from a CLI's own config, callable without starting that CLI. */
export interface ReusedEndpoint {
  /** Reported as the run's provider, so the message meta names the endpoint that answered. */
  providerId: string
  /** The model id the endpoint expects. */
  modelId: string
  provider: IntelligenceProvider
  /** Optional thinking protocol declared by the CLI model record (`adaptive` / `legacy`). */
  thinkingProtocol?: 'adaptive' | 'legacy'
}

interface CachedFileText {
  stamp: string
  content: string | null
}

interface CachedParsedOmp {
  stamp: string
  config: Record<string, unknown> | null
}

interface CachedParsedCodex {
  stamp: string
  config: IntelligenceProviderConfig | null
}

interface CachedParsedClaude {
  stamp: string
  baseUrl: string
  apiKey?: string
}

const MAX_CLI_CONFIG_CACHE_ENTRIES = 64
const fileTextCache = new Map<string, CachedFileText>()
const codexConfigCache = new Map<string, CachedParsedCodex>()
const claudeConfigCache = new Map<string, CachedParsedClaude | null>()
const ompConfigCache = new Map<string, CachedParsedOmp>()
const reusedEndpointCache = new Map<string, ReusedEndpoint | null>()

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V): void {
  if (cache.has(key)) cache.delete(key)
  else if (cache.size >= MAX_CLI_CONFIG_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, value)
}

function statFileStamp(filePath: string): string {
  try {
    const stats = statSync(filePath, { bigint: true })
    return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`
  } catch {
    return 'missing'
  }
}

export function clearCliConfigEndpointCache(): void {
  fileTextCache.clear()
  codexConfigCache.clear()
  claudeConfigCache.clear()
  ompConfigCache.clear()
  reusedEndpointCache.clear()
}

export function resolveCliConfigEndpoint(
  cli: ThirdPartyCli,
  requestedModel: string | undefined
): ReusedEndpoint | null {
  if (cli === 'codex') {
    const filePath = join(codexDir(), 'config.toml')
    const stamp = statFileStamp(filePath)
    const endpointKey = `codex:${filePath}:${stamp}:${requestedModel ?? ''}`
    if (reusedEndpointCache.has(endpointKey)) {
      return reusedEndpointCache.get(endpointKey) ?? null
    }
    const cachedParsed = codexConfigCache.get(filePath)
    let config: IntelligenceProviderConfig | null
    if (cachedParsed && cachedParsed.stamp === stamp) {
      config = cachedParsed.config
    } else {
      config = buildCodexEndpointConfig(readFileCached(filePath, stamp))
      setBoundedCache(codexConfigCache, filePath, { stamp, config })
    }
    const modelId = requestedModel || config?.defaultModel
    const resolved =
      config && modelId
        ? { providerId: config.id, modelId, provider: endpointProvider(config) }
        : null
    setBoundedCache(reusedEndpointCache, endpointKey, resolved)
    return resolved
  }
  if (!requestedModel) return null
  if (cli === 'claude') {
    const filePath = join(claudeConfigDir(), 'settings.json')
    const stamp = statFileStamp(filePath)
    const endpointKey = `claude:${filePath}:${stamp}:${requestedModel}`
    if (reusedEndpointCache.has(endpointKey)) {
      return reusedEndpointCache.get(endpointKey) ?? null
    }
    const config = buildClaudeEndpointConfigCached(filePath, stamp, requestedModel)
    const resolved = config
      ? { providerId: config.id, modelId: requestedModel, provider: endpointProvider(config) }
      : null
    setBoundedCache(reusedEndpointCache, endpointKey, resolved)
    return resolved
  }
  if (cli === 'gemini') {
    const filePath = join(geminiConfigDir(), 'settings.json')
    const stamp = statFileStamp(filePath)
    const envKey = process.env.GEMINI_API_KEY?.trim() || ''
    const endpointKey = `gemini:${filePath}:${stamp}:${envKey ? 'env' : 'noenv'}:${requestedModel}`
    if (reusedEndpointCache.has(endpointKey)) {
      return reusedEndpointCache.get(endpointKey) ?? null
    }
    const config = buildGeminiEndpointConfig(readFileCached(filePath, stamp), requestedModel)
    const resolved = config
      ? { providerId: config.id, modelId: requestedModel, provider: endpointProvider(config) }
      : null
    setBoundedCache(reusedEndpointCache, endpointKey, resolved)
    return resolved
  }
  if (cli === 'opencode') {
    const filePath = join(opencodeConfigDir(), 'opencode.json')
    const stamp = statFileStamp(filePath)
    const endpointKey = `opencode:${filePath}:${stamp}:${requestedModel}`
    if (reusedEndpointCache.has(endpointKey)) {
      return reusedEndpointCache.get(endpointKey) ?? null
    }
    const found = buildOpencodeEndpoint(readFileCached(filePath, stamp), requestedModel)
    const resolved = found
      ? {
          providerId: found.config.id,
          modelId: found.modelId,
          provider: endpointProvider(found.config)
        }
      : null
    setBoundedCache(reusedEndpointCache, endpointKey, resolved)
    return resolved
  }
  const { stamp, config: ompModelConfig } = readOmpModelConfigCached()
  const endpointKey = `omp:${stamp}:${requestedModel}`
  if (reusedEndpointCache.has(endpointKey)) {
    return reusedEndpointCache.get(endpointKey) ?? null
  }
  const found = buildOmpEndpoint(ompModelConfig, requestedModel)
  const resolved = found
    ? {
        providerId: found.config.id,
        modelId: found.modelId,
        provider: endpointProvider(found.config),
        ...(found.thinkingProtocol ? { thinkingProtocol: found.thinkingProtocol } : {})
      }
    : null
  setBoundedCache(reusedEndpointCache, endpointKey, resolved)
  return resolved
}

function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
}

function geminiConfigDir(): string {
  return process.env.GEMINI_CONFIG_DIR || join(homedir(), '.gemini')
}

function opencodeConfigDir(): string {
  return process.env.OPENCODE_CONFIG_DIR || join(homedir(), '.config', 'opencode')
}

const DEFAULT_GEMINI_OPENAI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai'

function buildGeminiEndpointConfig(
  content: string | null,
  model: string
): IntelligenceProviderConfig | null {
  const parsed = content ? parseConfig(content, '.json') : null
  const envRecord =
    parsed?.env && typeof parsed.env === 'object' ? (parsed.env as Record<string, unknown>) : {}
  const apiKeyCandidate =
    (typeof envRecord.GEMINI_API_KEY === 'string' && envRecord.GEMINI_API_KEY.trim()) ||
    (typeof parsed?.apiKey === 'string' && parsed.apiKey.trim()) ||
    process.env.GEMINI_API_KEY?.trim() ||
    ''
  const baseUrlCandidate =
    (typeof envRecord.GEMINI_BASE_URL === 'string' && envRecord.GEMINI_BASE_URL.trim()) ||
    (typeof parsed?.baseUrl === 'string' && parsed.baseUrl.trim()) ||
    DEFAULT_GEMINI_OPENAI_BASE_URL
  if (!apiKeyCandidate) return null
  return {
    id: GEMINI_CONFIG_PROVIDER_ID,
    type: IntelligenceProviderType.CUSTOM,
    name: 'Gemini CLI config',
    enabled: true,
    priority: 5,
    apiKey: apiKeyCandidate,
    baseUrl: baseUrlCandidate,
    models: [{ id: model }],
    defaultModel: model,
    timeout: 120000,
    capabilities: ['text.chat']
  }
}

function buildOpencodeEndpoint(
  content: string | null,
  requestedModel: string
): { config: IntelligenceProviderConfig; modelId: string } | null {
  const parsed = content ? parseConfig(content, '.json') : null
  const providerMap =
    parsed?.provider && typeof parsed.provider === 'object'
      ? (parsed.provider as Record<string, unknown>)
      : null
  if (!providerMap) return null
  const slash = requestedModel.indexOf('/')
  const providerKey = slash > 0 ? requestedModel.slice(0, slash) : Object.keys(providerMap)[0]
  const modelId = slash > 0 ? requestedModel.slice(slash + 1) : requestedModel
  if (!providerKey || !modelId) return null
  const entry = providerMap[providerKey]
  if (!entry || typeof entry !== 'object') return null
  const entryRec = entry as Record<string, unknown>
  const opts =
    entryRec.options && typeof entryRec.options === 'object'
      ? (entryRec.options as Record<string, unknown>)
      : entryRec
  const baseUrl =
    (typeof opts.baseURL === 'string' && opts.baseURL.trim()) ||
    (typeof opts.baseUrl === 'string' && opts.baseUrl.trim()) ||
    ''
  if (!baseUrl) return null
  const apiKey =
    typeof opts.apiKey === 'string' && opts.apiKey.trim() ? opts.apiKey.trim() : undefined
  const npm = typeof entryRec.npm === 'string' ? entryRec.npm : ''
  const isAnthropic = npm.includes('anthropic') || providerKey.toLowerCase().includes('anthropic')
  return {
    modelId,
    config: {
      id: OPENCODE_CONFIG_PROVIDER_ID,
      type: isAnthropic ? IntelligenceProviderType.ANTHROPIC : IntelligenceProviderType.CUSTOM,
      name: `OpenCode ${providerKey}`,
      enabled: true,
      priority: 5,
      apiKey,
      baseUrl,
      models: [{ id: modelId }],
      defaultModel: modelId,
      timeout: 120000,
      capabilities: ['text.chat']
    }
  }
}

function readFileCached(path: string, stamp: string): string | null {
  if (stamp === 'missing') {
    fileTextCache.delete(path)
    return null
  }
  const cached = fileTextCache.get(path)
  if (cached && cached.stamp === stamp) {
    return cached.content
  }
  try {
    const content = readFileSync(path, 'utf8')
    setBoundedCache(fileTextCache, path, { stamp, content })
    return content
  } catch {
    return null
  }
}

/** The same files, in the same order, that the OMP model catalog reads. */
const OMP_MODEL_FILES = ['models.yml', 'models.yaml', 'models.json'] as const

function readOmpModelConfigCached(): { stamp: string; config: Record<string, unknown> | null } {
  const dir = ompAgentDir()
  const stamps: string[] = []
  for (const name of OMP_MODEL_FILES) {
    const filePath = join(dir, name)
    const fileStamp = statFileStamp(filePath)
    stamps.push(`${name}=${fileStamp}`)
    if (fileStamp === 'missing') continue
    const cached = ompConfigCache.get(filePath)
    if (cached && cached.stamp === fileStamp) {
      if (cached.config) {
        return { stamp: `${dir}|${stamps.join(';')}`, config: cached.config }
      }
      continue
    }
    const content = readFileCached(filePath, fileStamp)
    const config = content === null ? null : parseOmpModelFile(content, extname(name))
    setBoundedCache(ompConfigCache, filePath, { stamp: fileStamp, config })
    if (config) {
      return { stamp: `${dir}|${stamps.join(';')}`, config }
    }
  }
  return { stamp: `${dir}|${stamps.join(';')}`, config: null }
}

function buildClaudeEndpointConfigCached(
  filePath: string,
  stamp: string,
  model: string
): IntelligenceProviderConfig | null {
  const cacheKey = `${filePath}:${stamp}`
  let parsed = claudeConfigCache.get(cacheKey)
  if (parsed === undefined) {
    const content = readFileCached(filePath, stamp)
    const env = content ? parseConfig(content, '.json')?.env : undefined
    if (!env || typeof env !== 'object') {
      parsed = null
    } else {
      const { ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: token } = env as Record<
        string,
        unknown
      >
      parsed =
        typeof baseUrl === 'string' && baseUrl.trim()
          ? {
              stamp,
              baseUrl: baseUrl.trim(),
              apiKey: typeof token === 'string' && token.trim() ? token.trim() : undefined
            }
          : null
    }
    setBoundedCache(claudeConfigCache, cacheKey, parsed)
  }
  if (!parsed) return null
  return {
    id: CLAUDE_CONFIG_PROVIDER_ID,
    type: IntelligenceProviderType.ANTHROPIC,
    name: 'Claude settings',
    enabled: true,
    priority: 5,
    apiKey: parsed.apiKey,
    baseUrl: parsed.baseUrl,
    models: [{ id: model }],
    defaultModel: model,
    timeout: 120000,
    capabilities: ['text.chat']
  }
}

// parseConfig falls back to a permissive YAML reader that accepts broken files; the catalog skips them.
function parseOmpModelFile(content: string, extension: string): Record<string, unknown> | null {
  if (extension === '.json') return parseConfig(content, extension)
  try {
    const parsed: unknown = YAML.parse(content)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function buildCodexEndpointConfig(content: string | null): IntelligenceProviderConfig | null {
  const parsed = content ? parseConfig(content, '.toml') : null
  if (!parsed || typeof parsed.model_provider !== 'string') return null
  const activeId = `codex-${parsed.model_provider.trim()}`
  const active = parseModelProviders(parsed).find(
    (provider) => provider.source === 'codex' && provider.id === activeId
  )
  if (!active?.baseUrl) return null
  const configuredModel = typeof parsed.model === 'string' ? parsed.model.trim() : ''
  return {
    id: CODEX_CONFIG_PROVIDER_ID,
    type: IntelligenceProviderType.CUSTOM,
    name: active.name,
    enabled: true,
    priority: 5,
    apiKey: active.apiKey,
    baseUrl: active.baseUrl,
    models: active.models.map((model) => ({ id: model.id, alias: model.name })),
    defaultModel: configuredModel || undefined,
    timeout: 120000,
    capabilities: ['text.chat'],
    metadata: {
      headers: active.headers,
      ...(active.api === 'openai-responses' ? { transport: 'responses' } : {})
    }
  }
}

/** OMP names a model `provider/model`; the endpoint expects the part after the first slash. */
function buildOmpEndpoint(
  modelConfig: Record<string, unknown> | null,
  requestedModel: string
): {
  config: IntelligenceProviderConfig
  modelId: string
  thinkingProtocol?: 'adaptive' | 'legacy'
} | null {
  const providers = modelConfig?.providers
  if (!providers || typeof providers !== 'object') return null
  const slash = requestedModel.indexOf('/')
  if (slash <= 0) return null
  const providerKey = requestedModel.slice(0, slash)
  const modelId = requestedModel.slice(slash + 1)
  const entry = (providers as Record<string, unknown>)[providerKey]
  if (!modelId || !entry || typeof entry !== 'object') return null
  const { baseUrl, api, apiKey, headers, models } = entry as Record<string, unknown>
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) return null
  const matchedModel = Array.isArray(models)
    ? models.find(
        (candidate): candidate is Record<string, unknown> =>
          Boolean(candidate) &&
          typeof candidate === 'object' &&
          !Array.isArray(candidate) &&
          typeof (candidate as Record<string, unknown>).id === 'string' &&
          ((candidate as Record<string, unknown>).id as string).trim() === modelId
      )
    : undefined
  const modelApi =
    matchedModel && typeof matchedModel.api === 'string' && matchedModel.api.trim()
      ? matchedModel.api.trim()
      : undefined
  const rawApi =
    modelApi || (typeof api === 'string' && api.trim() ? api.trim() : 'openai-completions')
  let thinkingProtocol: 'adaptive' | 'legacy' | undefined
  const rawThinking = matchedModel?.thinking
  if (rawThinking && typeof rawThinking === 'object' && !Array.isArray(rawThinking)) {
    const mode = (rawThinking as Record<string, unknown>).mode
    if (typeof mode === 'string') {
      const normalized = mode.trim().toLowerCase()
      if (normalized === 'adaptive') thinkingProtocol = 'adaptive'
      else if (normalized === 'budget') thinkingProtocol = 'legacy'
    }
  }
  if (
    !thinkingProtocol &&
    (matchedModel?.thinkingProtocol === 'adaptive' || matchedModel?.thinkingProtocol === 'legacy')
  ) {
    thinkingProtocol = matchedModel.thinkingProtocol
  }
  return {
    modelId,
    ...(thinkingProtocol ? { thinkingProtocol } : {}),
    config: {
      id: OMP_CONFIG_PROVIDER_ID,
      type:
        rawApi === 'anthropic-messages'
          ? IntelligenceProviderType.ANTHROPIC
          : IntelligenceProviderType.CUSTOM,
      name: `OMP ${providerKey}`,
      enabled: true,
      priority: 5,
      apiKey: typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : undefined,
      baseUrl: baseUrl.trim(),
      models: [{ id: modelId }],
      defaultModel: modelId,
      timeout: 120000,
      capabilities: ['text.chat'],
      metadata: {
        headers: headers && typeof headers === 'object' ? headers : {},
        ...(rawApi === 'openai-responses' ? { transport: 'responses' } : {})
      }
    }
  }
}

function endpointProvider(config: IntelligenceProviderConfig): IntelligenceProvider {
  return config.type === IntelligenceProviderType.ANTHROPIC
    ? new AnthropicProvider(config)
    : new CliConfigProvider(config)
}

export function withExtraHeaders(
  base: OpenAiClientFetch,
  extra: Record<string, string>,
  options: { replaceAuthorization?: boolean } = {}
): OpenAiClientFetch {
  const entries = Object.entries(extra)
  if (entries.length === 0) return base
  return (url, init) => {
    const headers = new Headers(init?.headers)
    for (const [name, value] of entries) {
      const replace =
        options.replaceAuthorization === true && name.toLowerCase() === 'authorization'
      if (replace || !headers.has(name)) headers.set(name, value)
    }
    return base(url, { ...init, headers })
  }
}

export class CliConfigProvider extends OpenAiCompatibleLangChainProvider {
  readonly type = IntelligenceProviderType.CUSTOM
  protected readonly defaultBaseUrl = 'https://api.openai.com/v1'
  protected readonly defaultChatModel = 'gpt-4o-mini'
  /** These endpoints answer without the key the SDK asks for. */
  protected readonly requireApiKey = false

  protected override resolveFetchCacheKey(): string {
    const headers = this.config.metadata?.headers
    if (!headers || typeof headers !== 'object') return 'cli:none'
    const sortedEntries = Object.entries(headers as Record<string, string>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    )
    return `cli:${JSON.stringify(sortedEntries)}`
  }

  protected override resolveFetch(timeoutMs?: number): OpenAiClientFetch {
    const headers = this.config.metadata?.headers
    // The SDK's placeholder bearer stands in only when no key is configured.
    return withExtraHeaders(
      createNetworkServiceFetch(timeoutMs !== undefined ? { timeoutMs } : undefined),
      headers && typeof headers === 'object' ? (headers as Record<string, string>) : {},
      { replaceAuthorization: !this.config.apiKey }
    )
  }
}
