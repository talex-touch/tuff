import type {
  IntelligenceMessage,
  IntelligenceUsageInfo,
} from '@talex-touch/tuff-intelligence/light'
import {
  toLangChainAnthropicThinkingFields,
  toLangChainOpenAiReasoningFields,
  toLangChainOpenAiResponsesReasoningFields,
  type ReasoningEffortPlan,
} from '@talex-touch/utils/intelligence/reasoning-effort'
import { networkClient } from '@talex-touch/utils/network'
import { createError } from 'h3'
import {
  isLlmWireProtocol,
  type LlmAdapterKey,
  type LlmWireProtocol,
} from '#shared/provider-registry'
import { isPrivateHost } from './webhookUrlPolicy'

export type { LlmAdapterKey, LlmWireProtocol }

export interface LlmProtocolAttempt {
  protocol: LlmWireProtocol
  endpoint: string
  ok: boolean
  status?: number
  latencyMs: number
  error?: string
}

export interface LlmInvokeOptions {
  adapterKey?: string | null
  vendor?: string | null
  endpoint?: string | null
  apiKey?: string | null
  model: string
  messages: IntelligenceMessage[]
  instructions?: string | null
  maxTokens?: number
  temperature?: number
  timeoutMs?: number
  signal?: AbortSignal
  reasoning?: ReasoningEffortPlan
  resolvedProtocol?: string | null
  transport?: string | null
  autoAdapt?: boolean
}

export interface LlmInvokeResult {
  content: string
  model: string
  protocol: LlmWireProtocol
  endpoint: string
  traceId: string
  status: number
  latency: number
  usage: IntelligenceUsageInfo
  attempts: LlmProtocolAttempt[]
}

export interface LlmStreamChunk {
  delta: string
  done: boolean
  model: string
  protocol: LlmWireProtocol
  traceId: string
  endpoint: string
  status: number
  latency: number
  usage?: IntelligenceUsageInfo
}

export interface LlmProbeOptions {
  adapterKey?: string | null
  vendor?: string | null
  endpoint?: string | null
  apiKey?: string | null
  model: string
  prompt?: string
  timeoutMs?: number
  resolvedProtocol?: string | null
  transport?: string | null
  autoAdapt?: boolean
}

export interface LlmProbeResult {
  success: boolean
  protocol: LlmWireProtocol | null
  model: string
  endpoint: string
  latency: number
  output?: string
  traceId?: string
  attempts: LlmProtocolAttempt[]
  message: string
  error?: {
    code: string
    message: string
    status?: number
  }
}

const DEFAULT_TIMEOUT_MS = 45_000
const DEFAULT_PROBE_TIMEOUT_MS = 25_000
const DEFAULT_OPENAI_TEMPERATURE = 0.2
const DEFAULT_ANTHROPIC_MAX_TOKENS = 1200
const ANTHROPIC_API_VERSION = '2023-06-01'

const DEFAULT_BASE_URLS: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  dashscope: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  siliconflow: 'https://api.siliconflow.cn/v1',
  local: 'http://localhost:11434/v1',
  custom: 'https://api.openai.com/v1',
}

const ENDPOINT_SUFFIX_RULES: Array<{ suffix: string, protocol: LlmWireProtocol | null }> = [
  { suffix: '/chat/completions', protocol: 'openai-compatible' },
  { suffix: '/completions', protocol: 'openai-compatible' },
  { suffix: '/responses', protocol: 'openai-responses' },
  { suffix: '/messages', protocol: 'anthropic-messages' },
  { suffix: '/models', protocol: null },
]

const RESPONSES_MODEL_MARKERS = [
  'codex',
  'gpt-5-pro',
  'o3-pro',
  'o1-pro',
  'computer-use-preview',
]

const PROTOCOL_MISMATCH_PATTERNS = [
  /only supported in.*responses/i,
  /use.*\/responses/i,
  /responses api/i,
  /not a chat model/i,
  /use.*\/chat\/completions/i,
  /use.*\/messages/i,
  /messages api/i,
  /anthropic-version/i,
  /x-api-key/i,
  /invalid url/i,
  /unknown url/i,
  /unknown path/i,
  /unknown endpoint/i,
  /unsupported endpoint/i,
  /unsupported api/i,
  /unrecognized request/i,
  /route not found/i,
  /endpoint not found/i,
  /method not allowed/i,
  /not implemented/i,
  /extra_forbidden/i,
  /unknown parameter/i,
  /unrecognized field/i,
  /missing required parameter.*(?:input|messages|max_tokens)/i,
  /(?:input|messages|max_tokens).*is required/i,
]

const ALL_STATUS_CODES = Array.from({ length: 500 }, (_, index) => index + 100)

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function readString(value: unknown): string | null {
  if (typeof value !== 'string')
    return null
  const trimmed = value.trim()
  return trimmed || null
}

function readFiniteNumber(...candidates: unknown[]): number {
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate))
      return candidate
  }
  return 0
}

function createTraceId(prefix = 'trace'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

function trimTrailingSlashes(value: string): string {
  return value.trim().replace(/\/+$/, '')
}

export function assertHttpBaseUrl(rawUrl: string): string {
  const trimmed = trimTrailingSlashes(rawUrl)
  if (!trimmed) {
    throw createError({ statusCode: 400, statusMessage: 'Provider endpoint URL is required.' })
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  }
  catch {
    throw createError({ statusCode: 400, statusMessage: 'Provider endpoint must be a valid HTTP(S) URL.' })
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw createError({ statusCode: 400, statusMessage: 'Provider endpoint must use http:// or https://.' })
  }
  if (parsed.username || parsed.password) {
    throw createError({ statusCode: 400, statusMessage: 'Provider endpoint must not embed credentials.' })
  }
  if (isPrivateHost(parsed.hostname)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Provider endpoint must not target private, loopback, or link-local addresses.',
    })
  }
  return trimmed
}

export function resolveDefaultLlmBaseUrl(options: {
  adapterKey?: string | null
  vendor?: string | null
  endpoint?: string | null
}): string {
  const explicit = readString(options.endpoint)
  if (explicit)
    return assertHttpBaseUrl(explicit)

  const adapterKey = readString(options.adapterKey)?.toLowerCase()
  if (adapterKey === 'anthropic-messages')
    return DEFAULT_BASE_URLS.anthropic!

  const vendor = readString(options.vendor)?.toLowerCase()
  if (vendor && DEFAULT_BASE_URLS[vendor])
    return DEFAULT_BASE_URLS[vendor]!

  return DEFAULT_BASE_URLS.openai!
}

export function stripLlmEndpointSuffix(rawUrl: string): {
  baseUrl: string
  detectedProtocol: LlmWireProtocol | null
  hadExplicitSuffix: boolean
} {
  const trimmed = trimTrailingSlashes(rawUrl)
  const lower = trimmed.toLowerCase()
  for (const rule of ENDPOINT_SUFFIX_RULES) {
    if (lower.endsWith(rule.suffix)) {
      return {
        baseUrl: trimTrailingSlashes(trimmed.slice(0, -rule.suffix.length)),
        detectedProtocol: rule.protocol,
        hadExplicitSuffix: true,
      }
    }
  }
  return {
    baseUrl: trimmed,
    detectedProtocol: null,
    hadExplicitSuffix: false,
  }
}

export function detectLlmProtocolFromEndpoint(rawUrl?: string | null): LlmWireProtocol | null {
  const trimmed = readString(rawUrl)
  if (!trimmed)
    return null
  const stripped = stripLlmEndpointSuffix(trimmed)
  if (stripped.detectedProtocol)
    return stripped.detectedProtocol
  try {
    const host = new URL(trimmed).hostname.toLowerCase()
    if (host === 'api.anthropic.com' || host.endsWith('.anthropic.com'))
      return 'anthropic-messages'
  }
  catch {
    // Ignore parse error for heuristic detection
  }
  return null
}

export function detectLlmProtocolFromModel(model?: string | null): LlmWireProtocol | null {
  const normalized = readString(model)?.toLowerCase()
  if (!normalized)
    return null
  if (/^claude(?:[-_./:]|$)/.test(normalized) || /\/claude[-_.]/.test(normalized))
    return 'anthropic-messages'
  if (RESPONSES_MODEL_MARKERS.some(marker => normalized.includes(marker)))
    return 'openai-responses'
  return null
}

function hasVersionPathSegment(url: string): boolean {
  return /\/v\d+(?:alpha|beta)?$/i.test(url)
}

export function normalizeLlmApiBaseUrl(rawUrl: string): string {
  const validated = assertHttpBaseUrl(rawUrl)
  const stripped = stripLlmEndpointSuffix(validated)
  if (stripped.hadExplicitSuffix)
    return stripped.baseUrl
  if (hasVersionPathSegment(stripped.baseUrl))
    return stripped.baseUrl
  return `${stripped.baseUrl}/v1`
}

export function buildLlmProtocolEndpoint(rawBaseUrl: string, protocol: LlmWireProtocol): string {
  const apiBase = normalizeLlmApiBaseUrl(rawBaseUrl)
  if (protocol === 'openai-responses')
    return `${apiBase}/responses`
  if (protocol === 'anthropic-messages')
    return `${apiBase}/messages`
  return `${apiBase}/chat/completions`
}

export function resolveLlmProtocolCandidates(options: {
  adapterKey?: string | null
  vendor?: string | null
  endpoint?: string | null
  model?: string | null
  resolvedProtocol?: string | null
  transport?: string | null
  autoAdapt?: boolean
}): LlmWireProtocol[] {
  const normalizedAdapterKey = readString(options.adapterKey)?.toLowerCase() ?? 'llm-auto'
  const explicitProtocol = isLlmWireProtocol(normalizedAdapterKey) ? normalizedAdapterKey : null

  if (explicitProtocol && options.autoAdapt === false)
    return [explicitProtocol]

  const ordered: LlmWireProtocol[] = []
  const push = (candidate: LlmWireProtocol | null | undefined) => {
    if (candidate && !ordered.includes(candidate))
      ordered.push(candidate)
  }

  // 1. Explicit adapterKey always runs first if specified
  if (explicitProtocol)
    push(explicitProtocol)

  // 2. Endpoint suffix or host hint
  push(detectLlmProtocolFromEndpoint(options.endpoint))

  // 3. Previously probed / resolved protocol hint (for llm-auto)
  const resolved = readString(options.resolvedProtocol)?.toLowerCase()
  if (isLlmWireProtocol(resolved))
    push(resolved)

  // 4. Transport or vendor hints
  const transport = readString(options.transport)?.toLowerCase()
  if (transport === 'responses')
    push('openai-responses')
  else if (transport === 'messages' || transport === 'anthropic')
    push('anthropic-messages')

  const vendor = readString(options.vendor)?.toLowerCase()
  if (vendor === 'anthropic')
    push('anthropic-messages')

  // 5. Model-name heuristics
  push(detectLlmProtocolFromModel(options.model))

  // 6. Standard fallback order covering all three interfaces
  push('openai-compatible')
  push('openai-responses')
  push('anthropic-messages')

  return ordered
}

export function summarizeUpstreamError(data: unknown): string {
  if (typeof data === 'string')
    return data.trim().slice(0, 260)

  if (!isRecord(data))
    return ''

  const nestedError = isRecord(data.error) ? data.error : null
  const message = readString(nestedError?.message)
    ?? readString(data.message)
    ?? readString(data.detail)
    ?? readString(data.error)
  if (message)
    return message.slice(0, 260)

  try {
    return JSON.stringify(data).slice(0, 260)
  }
  catch {
    return ''
  }
}

function createProtocolHttpError(
  message: string,
  meta: {
    status?: number
    endpoint: string
    protocol: LlmWireProtocol
    emptyResponse?: boolean
  },
): Error & { status?: number, endpoint: string, protocol: LlmWireProtocol, emptyResponse?: boolean } {
  const error = new Error(message) as Error & {
    status?: number
    endpoint: string
    protocol: LlmWireProtocol
    emptyResponse?: boolean
  }
  error.status = meta.status
  error.endpoint = meta.endpoint
  error.protocol = meta.protocol
  if (meta.emptyResponse)
    error.emptyResponse = true
  return error
}

function isProtocolFallbackCandidateError(
  error: unknown,
  options: { isAutoMode: boolean, currentProtocol: LlmWireProtocol, nextProtocol: LlmWireProtocol },
): boolean {
  if (!(error instanceof Error))
    return options.isAutoMode

  const detail = error as Error & { status?: number, emptyResponse?: boolean }
  const status = typeof detail.status === 'number' ? detail.status : undefined
  const message = error.message || ''

  if (detail.emptyResponse)
    return true

  // Never mask transient overload, timeouts, or 5xx internal upstream failures
  if (status === 429 || (status !== undefined && status >= 500 && status !== 501))
    return false
  if (/timeout|timed\s*out|aborted/i.test(message))
    return false

  // Endpoint / method / media-type / unimplemented protocol mismatches
  if (status === 404 || status === 405 || status === 415 || status === 501)
    return true

  // Explicit protocol/schema mismatch message on 400/422 (works in both auto and explicit modes)
  if ((status === 400 || status === 422) && PROTOCOL_MISMATCH_PATTERNS.some(pattern => pattern.test(message)))
    return true

  // In auto mode, 400/422 payload incompatibilities or auth-header differences warrant trying the next wire protocol
  if (options.isAutoMode) {
    if (status === 400 || status === 422)
      return true
    if (status === 401 || status === 403) {
      const switchingAuthStyle = (options.currentProtocol === 'anthropic-messages') !== (options.nextProtocol === 'anthropic-messages')
      if (switchingAuthStyle || /not allowed|unsupported|path|endpoint|x-api-key|bearer/i.test(message))
        return true
    }
  }

  return false
}

function extractTextPart(value: unknown): string {
  if (typeof value === 'string')
    return value
  if (Array.isArray(value))
    return value.map(extractTextPart).join('')
  if (!isRecord(value))
    return ''
  return (
    extractTextPart(value.text)
    || extractTextPart(value.content)
    || extractTextPart(value.output_text)
    || extractTextPart(value.reasoning_content)
    || extractTextPart(value.reasoning)
  )
}

function extractOpenAiChatText(data: unknown): string {
  if (!isRecord(data))
    return ''
  const choices = Array.isArray(data.choices) ? data.choices : []
  for (const choice of choices) {
    if (!isRecord(choice))
      continue
    const message = isRecord(choice.message) ? choice.message : null
    const content = extractTextPart(message?.content)
      || extractTextPart(message?.reasoning_content)
      || extractTextPart(choice.text)
    if (content.trim())
      return content.trim()
  }
  return ''
}

function extractOpenAiChatUsage(data: unknown): IntelligenceUsageInfo {
  const usage = isRecord(data) && isRecord(data.usage) ? data.usage : {}
  const promptTokens = readFiniteNumber(usage.prompt_tokens, usage.input_tokens)
  const completionTokens = readFiniteNumber(usage.completion_tokens, usage.output_tokens)
  const totalTokens = readFiniteNumber(usage.total_tokens, promptTokens + completionTokens)
  return { promptTokens, completionTokens, totalTokens }
}

function extractOpenAiResponsesText(data: unknown): string {
  if (!isRecord(data))
    return ''
  const outputText = readString(data.output_text)
  if (outputText)
    return outputText

  const output = Array.isArray(data.output) ? data.output : []
  const parts: string[] = []
  for (const item of output) {
    if (!isRecord(item))
      continue
    if (typeof item.text === 'string' && item.text.trim()) {
      parts.push(item.text)
      continue
    }
    const content = Array.isArray(item.content) ? item.content : []
    for (const part of content) {
      if (!isRecord(part))
        continue
      const text = readString(part.text) ?? readString(part.output_text) ?? readString(part.content)
      if (text)
        parts.push(text)
    }
  }
  return parts.join('\n').trim()
}

function extractOpenAiResponsesUsage(data: unknown): IntelligenceUsageInfo {
  const usage = isRecord(data) && isRecord(data.usage) ? data.usage : {}
  const promptTokens = readFiniteNumber(usage.input_tokens, usage.prompt_tokens)
  const completionTokens = readFiniteNumber(usage.output_tokens, usage.completion_tokens)
  const totalTokens = readFiniteNumber(usage.total_tokens, promptTokens + completionTokens)
  return { promptTokens, completionTokens, totalTokens }
}

function extractAnthropicMessagesText(data: unknown): string {
  if (!isRecord(data))
    return ''
  if (typeof data.content === 'string')
    return data.content.trim()
  const contentBlocks = Array.isArray(data.content) ? data.content : []
  const parts: string[] = []
  for (const block of contentBlocks) {
    if (!isRecord(block))
      continue
    if (block.type === 'text' && typeof block.text === 'string')
      parts.push(block.text)
    else if (typeof block.text === 'string' && block.type !== 'thinking')
      parts.push(block.text)
  }
  return parts.join('').trim()
}

function extractAnthropicMessagesUsage(data: unknown): IntelligenceUsageInfo {
  const usage = isRecord(data) && isRecord(data.usage) ? data.usage : {}
  const promptTokens = readFiniteNumber(usage.input_tokens)
  const completionTokens = readFiniteNumber(usage.output_tokens)
  const totalTokens = readFiniteNumber(usage.total_tokens, promptTokens + completionTokens)
  return { promptTokens, completionTokens, totalTokens }
}

function splitSystemAndConversationMessages(
  messages: IntelligenceMessage[],
  explicitInstructions?: string | null,
): { system: string | null, conversation: Array<{ role: 'user' | 'assistant', content: string }> } {
  const systemParts: string[] = []
  const explicit = readString(explicitInstructions)
  if (explicit)
    systemParts.push(explicit)

  const conversation: Array<{ role: 'user' | 'assistant', content: string }> = []
  for (const message of messages) {
    if (message.role === 'system') {
      if (message.content.trim())
        systemParts.push(message.content.trim())
      continue
    }
    const role: 'user' | 'assistant' = message.role === 'assistant' ? 'assistant' : 'user'
    conversation.push({ role, content: message.content })
  }

  if (conversation.length === 0)
    conversation.push({ role: 'user', content: systemParts.join('\n\n') || 'Hello' })

  return {
    system: systemParts.length > 0 ? systemParts.join('\n\n') : null,
    conversation,
  }
}

function buildOpenAiResponsesInput(
  conversation: Array<{ role: 'user' | 'assistant', content: string }>,
): string | Array<{ role: 'user' | 'assistant', content: string }> {
  if (conversation.length === 1 && conversation[0]?.role === 'user')
    return conversation[0].content
  return conversation.map(item => ({ role: item.role, content: item.content }))
}

function buildProtocolRequest(
  protocol: LlmWireProtocol,
  options: LlmInvokeOptions,
  streaming: boolean,
  authOverride?: 'bearer' | 'anthropic',
): {
  endpoint: string
  headers: Record<string, string>
  body: Record<string, unknown>
} {
  const baseUrl = resolveDefaultLlmBaseUrl({
    adapterKey: options.adapterKey ?? protocol,
    vendor: options.vendor,
    endpoint: options.endpoint,
  })
  const endpoint = buildLlmProtocolEndpoint(baseUrl, protocol)
  const apiKey = readString(options.apiKey) ?? ''

  if (protocol === 'openai-responses') {
    const { system, conversation } = splitSystemAndConversationMessages(options.messages, options.instructions)
    const reasoning = toLangChainOpenAiResponsesReasoningFields(options.reasoning)
    const body: Record<string, unknown> = {
      model: options.model,
      input: buildOpenAiResponsesInput(conversation),
      store: false,
      ...(system ? { instructions: system } : {}),
      ...(options.maxTokens ? { max_output_tokens: options.maxTokens } : {}),
      ...(streaming ? { stream: true } : {}),
      ...(reasoning?.modelKwargs ?? {}),
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    }
    return { endpoint, headers, body }
  }

  if (protocol === 'anthropic-messages') {
    const { system, conversation } = splitSystemAndConversationMessages(options.messages, options.instructions)
    // Anthropic Messages requires alternating turns starting with user
    const normalizedMessages: Array<{ role: 'user' | 'assistant', content: string }> = []
    for (const msg of conversation) {
      if (normalizedMessages.length === 0 && msg.role !== 'user')
        normalizedMessages.push({ role: 'user', content: 'Continue.' })
      const prev = normalizedMessages.at(-1)
      if (prev && prev.role === msg.role)
        prev.content = `${prev.content}\n\n${msg.content}`
      else
        normalizedMessages.push({ ...msg })
    }
    const answerTokens = options.maxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS
    const thinking = toLangChainAnthropicThinkingFields(options.reasoning, {
      answerTokens,
      streaming,
    })
    const body: Record<string, unknown> = {
      model: options.model,
      max_tokens: thinking?.maxTokens ?? answerTokens,
      messages: normalizedMessages,
      ...(system ? { system } : {}),
      ...(thinking?.temperature !== undefined ? { temperature: thinking.temperature } : {}),
      ...(thinking?.thinking ? { thinking: thinking.thinking } : {}),
      ...(streaming ? { stream: true } : {}),
    }
    const useBearer = authOverride === 'bearer'
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': ANTHROPIC_API_VERSION,
      ...(apiKey
        ? useBearer
          ? { Authorization: `Bearer ${apiKey}` }
          : { 'x-api-key': apiKey }
        : {}),
    }
    return { endpoint, headers, body }
  }

  // Default: openai-compatible (/chat/completions)
  const reasoning = toLangChainOpenAiReasoningFields(options.reasoning)
  const messages = options.instructions
    ? [{ role: 'system' as const, content: options.instructions }, ...options.messages]
    : options.messages
  const body: Record<string, unknown> = {
    model: options.model,
    messages: messages.map(msg => ({ role: msg.role, content: msg.content })),
    ...(reasoning?.modelKwargs
      ? reasoning.modelKwargs
      : { temperature: options.temperature ?? DEFAULT_OPENAI_TEMPERATURE }),
    ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
    ...(streaming ? { stream: true, stream_options: { include_usage: true } } : {}),
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  }
  return { endpoint, headers, body }
}

async function invokeSingleProtocol(
  protocol: LlmWireProtocol,
  options: LlmInvokeOptions,
  authOverride?: 'bearer' | 'anthropic',
): Promise<{
  content: string
  model: string
  endpoint: string
  traceId: string
  status: number
  latency: number
  usage: IntelligenceUsageInfo
}> {
  const { endpoint, headers, body } = buildProtocolRequest(protocol, options, false, authOverride)
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const startedAt = Date.now()
  const response = await networkClient.request<Record<string, unknown> | string>({
    method: 'POST',
    url: endpoint,
    headers,
    body,
    timeoutMs,
    signal: options.signal,
    validateStatus: ALL_STATUS_CODES,
  })
  const latency = Date.now() - startedAt

  if (response.status < 200 || response.status >= 300) {
    const detail = summarizeUpstreamError(response.data)
    // Some Anthropic-compatible relays expect Authorization: Bearer instead of x-api-key
    if (
      protocol === 'anthropic-messages'
      && authOverride !== 'bearer'
      && (response.status === 401 || response.status === 403)
      && /bearer|authorization/i.test(detail)
    ) {
      return await invokeSingleProtocol(protocol, options, 'bearer')
    }
    throw createProtocolHttpError(
      `${protocol} returned ${response.status}${detail ? `: ${detail}` : ''}`,
      { status: response.status, endpoint, protocol },
    )
  }

  let parsedData: unknown = response.data
  if (typeof parsedData === 'string') {
    try {
      parsedData = JSON.parse(parsedData)
    }
    catch {
      throw createProtocolHttpError(`${protocol} returned non-JSON response.`, {
        status: 502,
        endpoint,
        protocol,
        emptyResponse: true,
      })
    }
  }

  const content = protocol === 'openai-responses'
    ? extractOpenAiResponsesText(parsedData)
    : protocol === 'anthropic-messages'
      ? extractAnthropicMessagesText(parsedData)
      : extractOpenAiChatText(parsedData)

  if (!content) {
    throw createProtocolHttpError(`${protocol} returned empty content.`, {
      status: 502,
      endpoint,
      protocol,
      emptyResponse: true,
    })
  }

  const usage = protocol === 'openai-responses'
    ? extractOpenAiResponsesUsage(parsedData)
    : protocol === 'anthropic-messages'
      ? extractAnthropicMessagesUsage(parsedData)
      : extractOpenAiChatUsage(parsedData)

  const record = isRecord(parsedData) ? parsedData : {}
  const responseModel = readString(record.model) ?? options.model
  const traceId = readString(record.id) ?? createTraceId(protocol)

  return {
    content,
    model: responseModel,
    endpoint,
    traceId,
    status: response.status,
    latency,
    usage,
  }
}

export async function invokeLlmWithAutoAdapt(options: LlmInvokeOptions): Promise<LlmInvokeResult> {
  const candidates = resolveLlmProtocolCandidates({
    adapterKey: options.adapterKey,
    vendor: options.vendor,
    endpoint: options.endpoint,
    model: options.model,
    resolvedProtocol: options.resolvedProtocol,
    transport: options.transport,
    autoAdapt: options.autoAdapt,
  })
  const isAutoMode = (readString(options.adapterKey)?.toLowerCase() ?? 'llm-auto') === 'llm-auto'
  const attempts: LlmProtocolAttempt[] = []
  let primaryError: Error | null = null

  for (let index = 0; index < candidates.length; index++) {
    const protocol = candidates[index]!
    const startedAt = Date.now()
    const targetEndpoint = buildLlmProtocolEndpoint(
      resolveDefaultLlmBaseUrl({
        adapterKey: options.adapterKey ?? protocol,
        vendor: options.vendor,
        endpoint: options.endpoint,
      }),
      protocol,
    )
    try {
      const result = await invokeSingleProtocol(protocol, options)
      attempts.push({
        protocol,
        endpoint: result.endpoint,
        ok: true,
        status: result.status,
        latencyMs: result.latency,
      })
      return {
        ...result,
        protocol,
        attempts,
      }
    }
    catch (cause) {
      const err = cause instanceof Error ? cause : new Error(String(cause))
      const detail = err as Error & { status?: number, endpoint?: string }
      attempts.push({
        protocol,
        endpoint: detail.endpoint || targetEndpoint,
        ok: false,
        status: typeof detail.status === 'number' ? detail.status : undefined,
        latencyMs: Date.now() - startedAt,
        error: err.message,
      })
      if (!primaryError)
        primaryError = err

      const nextProtocol = candidates[index + 1]
      if (
        !nextProtocol
        || options.signal?.aborted
        || !isProtocolFallbackCandidateError(err, { isAutoMode, currentProtocol: protocol, nextProtocol })
      ) {
        const finalError = err as Error & { attempts?: LlmProtocolAttempt[] }
        finalError.attempts = attempts
        throw finalError
      }
    }
  }

  const fallbackError = (primaryError ?? new Error('All LLM protocol attempts failed.')) as Error & {
    attempts?: LlmProtocolAttempt[]
  }
  fallbackError.attempts = attempts
  throw fallbackError
}

function mergeUsage(
  current: IntelligenceUsageInfo | undefined,
  next: IntelligenceUsageInfo | undefined,
): IntelligenceUsageInfo | undefined {
  if (!next)
    return current
  if (!current)
    return next
  const promptTokens = Math.max(current.promptTokens, next.promptTokens)
  const completionTokens = Math.max(current.completionTokens, next.completionTokens)
  const totalTokens = Math.max(current.totalTokens, next.totalTokens, promptTokens + completionTokens)
  return { promptTokens, completionTokens, totalTokens }
}

function parseSseDataEvent(
  protocol: LlmWireProtocol,
  eventName: string | null,
  rawData: string,
): { delta: string, usage?: IntelligenceUsageInfo, model?: string, traceId?: string, done?: boolean } {
  const trimmed = rawData.trim()
  if (!trimmed)
    return { delta: '' }
  if (trimmed === '[DONE]')
    return { delta: '', done: true }

  let payload: unknown
  try {
    payload = JSON.parse(trimmed)
  }
  catch {
    return { delta: '' }
  }
  if (!isRecord(payload))
    return { delta: '' }

  if (protocol === 'openai-responses') {
    const type = readString(payload.type) ?? eventName ?? ''
    if (type === 'response.output_text.delta') {
      return { delta: typeof payload.delta === 'string' ? payload.delta : '' }
    }
    if (type === 'response.completed' || type === 'response.done') {
      const responseObj = isRecord(payload.response) ? payload.response : payload
      return {
        delta: '',
        done: true,
        model: readString(responseObj.model) ?? undefined,
        traceId: readString(responseObj.id) ?? undefined,
        usage: extractOpenAiResponsesUsage(responseObj),
      }
    }
    return { delta: '' }
  }

  if (protocol === 'anthropic-messages') {
    const type = readString(payload.type) ?? eventName ?? ''
    if (type === 'message_start') {
      const message = isRecord(payload.message) ? payload.message : {}
      return {
        delta: '',
        model: readString(message.model) ?? undefined,
        traceId: readString(message.id) ?? undefined,
        usage: extractAnthropicMessagesUsage(message),
      }
    }
    if (type === 'content_block_delta') {
      const deltaObj = isRecord(payload.delta) ? payload.delta : {}
      const delta = deltaObj.type === 'text_delta' && typeof deltaObj.text === 'string'
        ? deltaObj.text
        : ''
      return { delta }
    }
    if (type === 'message_delta') {
      return {
        delta: '',
        usage: extractAnthropicMessagesUsage(payload),
      }
    }
    if (type === 'message_stop') {
      return { delta: '', done: true }
    }
    return { delta: '' }
  }

  // openai-compatible chat/completions SSE
  const choices = Array.isArray(payload.choices) ? payload.choices : []
  let delta = ''
  for (const choice of choices) {
    if (!isRecord(choice))
      continue
    const deltaObj = isRecord(choice.delta) ? choice.delta : null
    if (deltaObj) {
      delta += extractTextPart(deltaObj.content)
    }
  }
  const usage = isRecord(payload.usage) ? extractOpenAiChatUsage(payload) : undefined
  return {
    delta,
    usage,
    model: readString(payload.model) ?? undefined,
    traceId: readString(payload.id) ?? undefined,
  }
}

async function* streamSingleProtocol(
  protocol: LlmWireProtocol,
  options: LlmInvokeOptions,
  authOverride?: 'bearer' | 'anthropic',
): AsyncGenerator<LlmStreamChunk> {
  const { endpoint, headers, body } = buildProtocolRequest(protocol, options, true, authOverride)
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const startedAt = Date.now()
  const controller = new AbortController()
  const onCallerAbort = () => controller.abort(options.signal?.reason)
  if (options.signal?.aborted)
    onCallerAbort()
  else
    options.signal?.addEventListener('abort', onCallerAbort, { once: true })

  const timer = setTimeout(
    () => controller.abort(new Error(`Request timeout after ${timeoutMs}ms`)),
    timeoutMs,
  )

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    })

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      let detail = text.slice(0, 260)
      try {
        detail = summarizeUpstreamError(JSON.parse(text))
      }
      catch {
        // Keep text snippet
      }
      if (
        protocol === 'anthropic-messages'
        && authOverride !== 'bearer'
        && (response.status === 401 || response.status === 403)
        && /bearer|authorization/i.test(detail)
      ) {
        yield* streamSingleProtocol(protocol, options, 'bearer')
        return
      }
      throw createProtocolHttpError(
        `${protocol} stream returned ${response.status}${detail ? `: ${detail}` : ''}`,
        { status: response.status, endpoint, protocol },
      )
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase()
    if (!response.body || contentType.includes('application/json')) {
      // Some upstreams ignore stream:true and return a plain JSON payload
      const rawJson = await response.text()
      let parsed: unknown
      try {
        parsed = JSON.parse(rawJson)
      }
      catch {
        throw createProtocolHttpError(`${protocol} stream returned unreadable response.`, {
          status: 502,
          endpoint,
          protocol,
          emptyResponse: true,
        })
      }
      const content = protocol === 'openai-responses'
        ? extractOpenAiResponsesText(parsed)
        : protocol === 'anthropic-messages'
          ? extractAnthropicMessagesText(parsed)
          : extractOpenAiChatText(parsed)
      if (!content) {
        throw createProtocolHttpError(`${protocol} stream returned empty content.`, {
          status: 502,
          endpoint,
          protocol,
          emptyResponse: true,
        })
      }
      const usage = protocol === 'openai-responses'
        ? extractOpenAiResponsesUsage(parsed)
        : protocol === 'anthropic-messages'
          ? extractAnthropicMessagesUsage(parsed)
          : extractOpenAiChatUsage(parsed)
      const traceId = createTraceId(protocol)
      yield {
        delta: content,
        done: false,
        model: options.model,
        protocol,
        traceId,
        endpoint,
        status: response.status,
        latency: Date.now() - startedAt,
      }
      yield {
        delta: '',
        done: true,
        model: options.model,
        protocol,
        traceId,
        endpoint,
        status: response.status,
        latency: Date.now() - startedAt,
        usage,
      }
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let currentEvent: string | null = null
    let traceId = createTraceId(protocol)
    let resolvedModel = options.model
    let accumulated = ''
    let usage: IntelligenceUsageInfo | undefined

    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''

      for (const line of lines) {
        if (!line.trim()) {
          currentEvent = null
          continue
        }
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim()
          continue
        }
        if (!line.startsWith('data:'))
          continue

        const parsed = parseSseDataEvent(protocol, currentEvent, line.slice(5))
        if (parsed.traceId)
          traceId = parsed.traceId
        if (parsed.model)
          resolvedModel = parsed.model
        if (parsed.usage)
          usage = mergeUsage(usage, parsed.usage)
        if (parsed.delta) {
          accumulated += parsed.delta
          yield {
            delta: parsed.delta,
            done: false,
            model: resolvedModel,
            protocol,
            traceId,
            endpoint,
            status: response.status,
            latency: Date.now() - startedAt,
          }
        }
      }
    }

    if (!accumulated.trim()) {
      throw createProtocolHttpError(`${protocol} stream returned empty content.`, {
        status: 502,
        endpoint,
        protocol,
        emptyResponse: true,
      })
    }

    yield {
      delta: '',
      done: true,
      model: resolvedModel,
      protocol,
      traceId,
      endpoint,
      status: response.status,
      latency: Date.now() - startedAt,
      usage,
    }
  }
  finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onCallerAbort)
  }
}

export async function* streamLlmWithAutoAdapt(options: LlmInvokeOptions): AsyncGenerator<LlmStreamChunk> {
  const candidates = resolveLlmProtocolCandidates({
    adapterKey: options.adapterKey,
    vendor: options.vendor,
    endpoint: options.endpoint,
    model: options.model,
    resolvedProtocol: options.resolvedProtocol,
    transport: options.transport,
    autoAdapt: options.autoAdapt,
  })
  const isAutoMode = (readString(options.adapterKey)?.toLowerCase() ?? 'llm-auto') === 'llm-auto'
  let lastError: Error | null = null

  for (let index = 0; index < candidates.length; index++) {
    const protocol = candidates[index]!
    let emitted = false
    try {
      for await (const chunk of streamSingleProtocol(protocol, options)) {
        if (chunk.delta)
          emitted = true
        yield chunk
      }
      return
    }
    catch (cause) {
      const err = cause instanceof Error ? cause : new Error(String(cause))
      lastError = err
      const nextProtocol = candidates[index + 1]
      if (
        emitted
        || !nextProtocol
        || options.signal?.aborted
        || !isProtocolFallbackCandidateError(err, { isAutoMode, currentProtocol: protocol, nextProtocol })
      ) {
        throw err
      }
    }
  }

  throw lastError ?? new Error('All LLM streaming protocol attempts failed.')
}

function classifyProbeErrorCode(message: string, status?: number): string {
  const lower = message.toLowerCase()
  if (status === 401 || status === 403 || lower.includes('api key') || lower.includes('credential') || lower.includes('auth'))
    return 'AUTH_REQUIRED'
  if (status === 404 || lower.includes('not found'))
    return 'ENDPOINT_NOT_FOUND'
  if (status === 429 || lower.includes('rate limit'))
    return 'RATE_LIMITED'
  if (lower.includes('timeout'))
    return 'PROVIDER_TIMEOUT'
  return 'PROVIDER_REQUEST_FAILED'
}

export async function probeLlmProviderDirect(options: LlmProbeOptions): Promise<LlmProbeResult> {
  const startedAt = Date.now()
  const model = readString(options.model)
  if (!model) {
    return {
      success: false,
      protocol: null,
      model: '',
      endpoint: readString(options.endpoint) ?? '',
      latency: 0,
      attempts: [],
      message: 'Model is required to test this provider. Fetch or enter a model ID first.',
      error: {
        code: 'MODEL_REQUIRED',
        message: 'Model is required to test this provider. Fetch or enter a model ID first.',
      },
    }
  }

  const prompt = readString(options.prompt)
    ?? 'Reply with "pong" and nothing else.'

  try {
    const result = await invokeLlmWithAutoAdapt({
      adapterKey: options.adapterKey ?? 'llm-auto',
      vendor: options.vendor,
      endpoint: options.endpoint,
      apiKey: options.apiKey,
      model,
      messages: [
        { role: 'system', content: 'You are a connectivity probe assistant. Keep the response under 20 words.' },
        { role: 'user', content: prompt },
      ],
      maxTokens: 64,
      timeoutMs: options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
      resolvedProtocol: options.resolvedProtocol,
      transport: options.transport,
      autoAdapt: options.autoAdapt ?? true,
    })

    return {
      success: true,
      protocol: result.protocol,
      model: result.model,
      endpoint: result.endpoint,
      latency: result.latency,
      output: result.content.slice(0, 240),
      traceId: result.traceId,
      attempts: result.attempts,
      message: `Connected via ${result.protocol} (${result.latency} ms).`,
    }
  }
  catch (cause) {
    const err = cause instanceof Error ? cause : new Error(String(cause))
    const detail = err as Error & {
      status?: number
      endpoint?: string
      attempts?: LlmProtocolAttempt[]
    }
    const attempts = Array.isArray(detail.attempts) ? detail.attempts : []
    const lastAttempt = attempts.at(-1)
    const status = typeof detail.status === 'number' ? detail.status : lastAttempt?.status
    const endpoint = detail.endpoint || lastAttempt?.endpoint || readString(options.endpoint) || ''
    const message = err.message || 'Provider connectivity test failed.'

    return {
      success: false,
      protocol: null,
      model,
      endpoint,
      latency: Date.now() - startedAt,
      attempts,
      message,
      error: {
        code: classifyProbeErrorCode(message, status),
        message,
        status,
      },
    }
  }
}
