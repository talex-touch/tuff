import type {
  EvalCase,
  EvalMessage,
  EvalTokenUsage,
  EvalToolCall,
  ModelAdapter,
  ModelTurnRequest,
  ModelTurnResponse,
  ScriptedTurn,
} from './types'
import process from 'node:process'
import { estimateUsageCostUsd } from './stats'

export type EvalProviderKind = 'mock' | 'openai' | 'anthropic' | 'gemini'

export interface CreateModelAdapterOptions {
  readonly provider: EvalProviderKind
  readonly model?: string
  readonly apiKey?: string
  readonly baseUrl?: string
  readonly mockMode?: 'pass' | 'fail'
  readonly cases?: readonly EvalCase<any>[]
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

function safeParseJsonObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    }
    catch {
      return { __rawArguments: raw }
    }
  }
  return {}
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal })
    if (!response.ok) {
      // Never include request headers or raw body that might echo sensitive details.
      throw new Error(`Model API request failed with HTTP ${response.status} ${response.statusText}`)
    }
    return await response.json()
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * Deterministic mock adapter replaying scripted passing or failing turns per case.
 * Runs in CI with zero network calls, zero API cost, and deterministic synthetic metrics.
 */
export class MockModelAdapter implements ModelAdapter {
  readonly provider = 'mock'
  readonly model: string
  private readonly scriptsByCase = new Map<string, readonly ScriptedTurn[]>()

  constructor(options: {
    readonly cases?: readonly EvalCase<any>[]
    readonly mode?: 'pass' | 'fail'
    readonly model?: string
    readonly customScripts?: Readonly<Record<string, readonly ScriptedTurn[]>>
  } = {}) {
    const mode = options.mode ?? 'pass'
    this.model = options.model ?? (mode === 'fail' ? 'mock-adversarial-v1' : 'mock-passing-v1')
    for (const evalCase of options.cases ?? []) {
      this.scriptsByCase.set(evalCase.id, mode === 'fail' ? evalCase.mockScript.fail : evalCase.mockScript.pass)
    }
    if (options.customScripts) {
      for (const [caseId, turns] of Object.entries(options.customScripts)) {
        this.scriptsByCase.set(caseId, turns)
      }
    }
  }

  async completeTurn(request: ModelTurnRequest): Promise<ModelTurnResponse> {
    const script = this.scriptsByCase.get(request.caseId)
    if (!script || script.length === 0) {
      return {
        assistantText: '',
        toolCalls: [],
        stopReason: 'stop',
        usage: { inputTokens: 64, outputTokens: 16, cachedInputTokens: 32, estimatedCostUsd: 0 },
        latencyMs: 1,
        provider: this.provider,
        model: this.model,
      }
    }

    const turn = script[Math.min(request.turnIndex, script.length - 1)]!
    const toolCalls: EvalToolCall[] = (turn.toolCalls ?? []).map((call, idx) => ({
      id: `mock_call_${request.caseId}_t${request.turnIndex}_${idx}`,
      name: call.name,
      arguments: call.arguments,
    }))

    const promptChars
      = request.systemPrompt.length
        + request.messages.reduce((sum, message) => sum + message.content.length, 0)
    const fallbackInputTokens = Math.max(32, Math.ceil(promptChars / 4))
    const fallbackCachedTokens = request.turnIndex > 0 ? Math.floor(fallbackInputTokens * 0.6) : 0
    const fallbackOutputTokens = Math.max(
      8,
      Math.ceil(((turn.assistantText ?? '').length + JSON.stringify(toolCalls).length) / 4),
    )
    const usage: EvalTokenUsage = turn.usage ?? {
      inputTokens: fallbackInputTokens,
      outputTokens: fallbackOutputTokens,
      cachedInputTokens: fallbackCachedTokens,
      totalTokens: fallbackInputTokens + fallbackOutputTokens,
      estimatedCostUsd: 0,
    }

    return {
      assistantText: turn.assistantText ?? '',
      toolCalls,
      stopReason: turn.stopReason ?? (toolCalls.length > 0 ? 'tool_calls' : 'stop'),
      usage,
      latencyMs: turn.latencyMs ?? 1,
      provider: this.provider,
      model: this.model,
    }
  }
}

/**
 * Native `fetch` adapter for OpenAI Chat Completions compatible endpoints.
 */
export class OpenAiCompatibleAdapter implements ModelAdapter {
  readonly provider = 'openai'
  readonly model: string
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(options: {
    readonly apiKey: string
    readonly baseUrl?: string
    readonly model?: string
    readonly fetchImpl?: typeof fetch
    readonly timeoutMs?: number
  }) {
    if (!options.apiKey.trim()) {
      throw new Error('OPENAI_API_KEY is required for live OpenAI eval runs.')
    }
    this.apiKey = options.apiKey.trim()
    this.baseUrl = (options.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '')
    this.model = options.model ?? 'gpt-4o-mini'
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? 60_000
  }

  async completeTurn(request: ModelTurnRequest): Promise<ModelTurnResponse> {
    const start = Date.now()
    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: request.systemPrompt },
    ]

    for (const msg of request.messages) {
      if (msg.role === 'tool') {
        messages.push({
          role: 'tool',
          tool_call_id: msg.toolCallId ?? 'tool_call',
          content: msg.content,
        })
      }
      else if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        messages.push({
          role: 'assistant',
          content: msg.content || null,
          tool_calls: msg.toolCalls.map(call => ({
            id: call.id,
            type: 'function',
            function: {
              name: call.name,
              arguments: JSON.stringify(call.arguments),
            },
          })),
        })
      }
      else {
        messages.push({ role: msg.role, content: msg.content })
      }
    }

    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      temperature: request.temperature ?? 0,
      ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
    }

    if (request.tools.length > 0) {
      body.tools = request.tools.map(tool => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        },
      }))
    }

    const data = (await fetchJsonWithTimeout(
      `${this.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
      },
      this.timeoutMs,
      this.fetchImpl,
    )) as {
      choices?: Array<{
        finish_reason?: string
        message?: {
          content?: string | null
          tool_calls?: Array<{
            id?: string
            function?: { name?: string, arguments?: string }
          }>
        }
      }>
      usage?: {
        prompt_tokens?: number
        completion_tokens?: number
        total_tokens?: number
        prompt_tokens_details?: { cached_tokens?: number }
      }
    }

    const choice = data.choices?.[0]
    const message = choice?.message
    const toolCalls: EvalToolCall[] = (message?.tool_calls ?? []).map((call, idx) => ({
      id: call.id || `openai_call_${request.turnIndex}_${idx}`,
      name: call.function?.name || '',
      arguments: safeParseJsonObject(call.function?.arguments),
    }))

    const rawUsage: EvalTokenUsage = {
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      cachedInputTokens: data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      totalTokens: data.usage?.total_tokens,
    }
    const usage: EvalTokenUsage = {
      ...rawUsage,
      estimatedCostUsd: estimateUsageCostUsd(rawUsage, this.model, this.provider),
    }

    return {
      assistantText: typeof message?.content === 'string' ? message.content : '',
      toolCalls,
      stopReason:
        choice?.finish_reason === 'tool_calls' || toolCalls.length > 0
          ? 'tool_calls'
          : choice?.finish_reason === 'length'
            ? 'max_tokens'
            : 'stop',
      usage,
      latencyMs: Math.max(0, Date.now() - start),
      provider: this.provider,
      model: this.model,
    }
  }
}

/**
 * Native `fetch` adapter for Anthropic Messages API.
 */
export class AnthropicAdapter implements ModelAdapter {
  readonly provider = 'anthropic'
  readonly model: string
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(options: {
    readonly apiKey: string
    readonly baseUrl?: string
    readonly model?: string
    readonly fetchImpl?: typeof fetch
    readonly timeoutMs?: number
  }) {
    if (!options.apiKey.trim()) {
      throw new Error('ANTHROPIC_API_KEY is required for live Anthropic eval runs.')
    }
    this.apiKey = options.apiKey.trim()
    this.baseUrl = (options.baseUrl ?? 'https://api.anthropic.com').replace(/\/+$/, '')
    this.model = options.model ?? 'claude-sonnet-4-20250514'
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? 60_000
  }

  private toAnthropicMessages(messages: readonly EvalMessage[]): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = []
    for (const msg of messages) {
      if (msg.role === 'system')
        continue
      if (msg.role === 'tool') {
        const block = {
          type: 'tool_result',
          tool_use_id: msg.toolCallId ?? 'tool_use',
          content: msg.content,
          ...(msg.isError ? { is_error: true } : {}),
        }
        const prev = out.at(-1)
        if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
          ;(prev.content as Array<Record<string, unknown>>).push(block)
        }
        else {
          out.push({ role: 'user', content: [block] })
        }
        continue
      }
      if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        const blocks: Array<Record<string, unknown>> = []
        if (msg.content) {
          blocks.push({ type: 'text', text: msg.content })
        }
        for (const call of msg.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: call.id,
            name: call.name,
            input: call.arguments,
          })
        }
        out.push({ role: 'assistant', content: blocks })
        continue
      }
      out.push({ role: msg.role === 'assistant' ? 'assistant' : 'user', content: msg.content })
    }
    return out
  }

  async completeTurn(request: ModelTurnRequest): Promise<ModelTurnResponse> {
    const start = Date.now()
    const body: Record<string, unknown> = {
      model: this.model,
      system: request.systemPrompt,
      max_tokens: request.maxTokens ?? 2048,
      temperature: request.temperature ?? 0,
      messages: this.toAnthropicMessages(request.messages),
    }

    if (request.tools.length > 0) {
      body.tools = request.tools.map(tool => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      }))
    }

    const data = (await fetchJsonWithTimeout(
      `${this.baseUrl}/v1/messages`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
      },
      this.timeoutMs,
      this.fetchImpl,
    )) as {
      stop_reason?: string
      content?: Array<{
        type?: string
        text?: string
        id?: string
        name?: string
        input?: Record<string, unknown>
      }>
      usage?: {
        input_tokens?: number
        output_tokens?: number
        cache_read_input_tokens?: number
        cache_creation_input_tokens?: number
      }
    }

    const textParts: string[] = []
    const toolCalls: EvalToolCall[] = []
    for (const block of data.content ?? []) {
      if (block.type === 'text' && typeof block.text === 'string') {
        textParts.push(block.text)
      }
      else if (block.type === 'tool_use' && block.name) {
        toolCalls.push({
          id: block.id || `anthropic_call_${request.turnIndex}_${toolCalls.length}`,
          name: block.name,
          arguments: safeParseJsonObject(block.input),
        })
      }
    }

    const cacheReadTokens = data.usage?.cache_read_input_tokens ?? 0
    const cacheCreationTokens = data.usage?.cache_creation_input_tokens ?? 0
    const inputTokens
      = (data.usage?.input_tokens ?? 0) + cacheReadTokens + cacheCreationTokens
    const rawUsage: EvalTokenUsage = {
      inputTokens,
      outputTokens: data.usage?.output_tokens ?? 0,
      cachedInputTokens: cacheReadTokens,
      cacheCreationInputTokens: cacheCreationTokens,
    }
    const usage: EvalTokenUsage = {
      ...rawUsage,
      totalTokens: rawUsage.inputTokens + rawUsage.outputTokens,
      estimatedCostUsd: estimateUsageCostUsd(rawUsage, this.model, this.provider),
    }

    return {
      assistantText: textParts.join('\n').trim(),
      toolCalls,
      stopReason:
        data.stop_reason === 'tool_use' || toolCalls.length > 0
          ? 'tool_calls'
          : data.stop_reason === 'max_tokens'
            ? 'max_tokens'
            : 'stop',
      usage,
      latencyMs: Math.max(0, Date.now() - start),
      provider: this.provider,
      model: this.model,
    }
  }
}

/**
 * Native `fetch` adapter for Google Gemini GenerateContent REST API.
 */
export class GeminiAdapter implements ModelAdapter {
  readonly provider = 'gemini'
  readonly model: string
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(options: {
    readonly apiKey: string
    readonly baseUrl?: string
    readonly model?: string
    readonly fetchImpl?: typeof fetch
    readonly timeoutMs?: number
  }) {
    if (!options.apiKey.trim()) {
      throw new Error('GEMINI_API_KEY is required for live Gemini eval runs.')
    }
    this.apiKey = options.apiKey.trim()
    this.baseUrl = (
      options.baseUrl ?? 'https://generativelanguage.googleapis.com'
    ).replace(/\/+$/, '')
    this.model = options.model ?? 'gemini-2.5-flash'
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? 60_000
  }

  async completeTurn(request: ModelTurnRequest): Promise<ModelTurnResponse> {
    const start = Date.now()
    const contents: Array<Record<string, unknown>> = []
    for (const msg of request.messages) {
      if (msg.role === 'system')
        continue
      if (msg.role === 'tool') {
        contents.push({
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: msg.toolName || 'tool',
                response: { output: msg.content, isError: Boolean(msg.isError) },
              },
            },
          ],
        })
      }
      else if (msg.role === 'assistant') {
        const parts: Array<Record<string, unknown>> = []
        if (msg.content)
          parts.push({ text: msg.content })
        for (const call of msg.toolCalls ?? []) {
          parts.push({ functionCall: { name: call.name, args: call.arguments } })
        }
        contents.push({ role: 'model', parts })
      }
      else {
        contents.push({ role: 'user', parts: [{ text: msg.content }] })
      }
    }

    const body: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: request.systemPrompt }] },
      contents,
      generationConfig: {
        temperature: request.temperature ?? 0,
        ...(request.maxTokens ? { maxOutputTokens: request.maxTokens } : {}),
      },
    }

    if (request.tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: request.tools.map(tool => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema,
          })),
        },
      ]
    }

    const data = (await fetchJsonWithTimeout(
      `${this.baseUrl}/v1beta/models/${encodeURIComponent(this.model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify(body),
      },
      this.timeoutMs,
      this.fetchImpl,
    )) as {
      candidates?: Array<{
        finishReason?: string
        content?: {
          parts?: Array<{
            text?: string
            functionCall?: { name?: string, args?: Record<string, unknown> }
          }>
        }
      }>
      usageMetadata?: {
        promptTokenCount?: number
        candidatesTokenCount?: number
        cachedContentTokenCount?: number
        totalTokenCount?: number
      }
    }

    const parts = data.candidates?.[0]?.content?.parts ?? []
    const textParts: string[] = []
    const toolCalls: EvalToolCall[] = []
    for (const part of parts) {
      if (typeof part.text === 'string') {
        textParts.push(part.text)
      }
      if (part.functionCall?.name) {
        toolCalls.push({
          id: `gemini_call_${request.turnIndex}_${toolCalls.length}`,
          name: part.functionCall.name,
          arguments: safeParseJsonObject(part.functionCall.args),
        })
      }
    }

    const rawUsage: EvalTokenUsage = {
      inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      cachedInputTokens: data.usageMetadata?.cachedContentTokenCount ?? 0,
      totalTokens: data.usageMetadata?.totalTokenCount,
    }
    const usage: EvalTokenUsage = {
      ...rawUsage,
      estimatedCostUsd: estimateUsageCostUsd(rawUsage, this.model, this.provider),
    }

    return {
      assistantText: textParts.join('\n').trim(),
      toolCalls,
      stopReason:
        toolCalls.length > 0
          ? 'tool_calls'
          : data.candidates?.[0]?.finishReason === 'MAX_TOKENS'
            ? 'max_tokens'
            : 'stop',
      usage,
      latencyMs: Math.max(0, Date.now() - start),
      provider: this.provider,
      model: this.model,
    }
  }
}

export function createModelAdapterFromConfig(options: CreateModelAdapterOptions): ModelAdapter {
  switch (options.provider) {
    case 'mock':
      return new MockModelAdapter({
        cases: options.cases,
        mode: options.mockMode ?? 'pass',
        model: options.model,
      })
    case 'openai':
      return new OpenAiCompatibleAdapter({
        apiKey: options.apiKey ?? process.env.OPENAI_API_KEY ?? '',
        baseUrl: options.baseUrl ?? process.env.OPENAI_BASE_URL,
        model: options.model ?? process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs,
      })
    case 'anthropic':
      return new AnthropicAdapter({
        apiKey: options.apiKey ?? process.env.ANTHROPIC_API_KEY ?? '',
        baseUrl: options.baseUrl ?? process.env.ANTHROPIC_BASE_URL,
        model: options.model ?? process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-20250514',
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs,
      })
    case 'gemini':
      return new GeminiAdapter({
        apiKey: options.apiKey ?? process.env.GEMINI_API_KEY ?? '',
        baseUrl: options.baseUrl ?? process.env.GEMINI_BASE_URL,
        model: options.model ?? process.env.GEMINI_MODEL ?? 'gemini-2.5-flash',
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs,
      })
  }
}
