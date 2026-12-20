import type { BaseMessage } from '@langchain/core/messages'
import type {
  IntelligenceChatPayload,
  IntelligenceEmbeddingPayload,
  IntelligenceImageAnalyzePayload,
  IntelligenceImageAnalyzeResult,
  IntelligenceImageCaptionPayload,
  IntelligenceImageCaptionResult,
  IntelligenceInvokeOptions,
  IntelligenceInvokeResult,
  IntelligenceMessage,
  IntelligenceStreamChunk,
  IntelligenceUsageInfo,
  IntelligenceVisionImageSource,
  IntelligenceVisionOcrPayload,
  IntelligenceVisionOcrResult
} from '@talex-touch/tuff-intelligence'
import { ChatAnthropic } from '@langchain/anthropic'
import { AIMessage, HumanMessage, SystemMessage } from '@langchain/core/messages'
import { IntelligenceProviderType } from '@talex-touch/tuff-intelligence'
import { toLangChainAnthropicThinkingFields } from '@talex-touch/utils/intelligence/reasoning-effort'
import { readModelPlan } from '../model-request-plan'
import { readReasoningPlan } from '../reasoning-effort-runtime'
import { IntelligenceProvider } from '../runtime/base-provider'
import { readSafeVisionImageFile } from './vision-image-file'
import {
  extractReasoningContent,
  extractTextContent,
  hasReportedUsage,
  toLangChainUserMessage
} from './langchain-openai-compatible-provider'
import {
  ToolCallAssembler,
  toLangChainAssistantMessage,
  toLangChainToolMessage,
  toLangChainTools
} from './native-tools'
import {
  ANTHROPIC_EPHEMERAL_CACHE_CONTROL,
  hashSecretForPoolKey,
  normalizePrefixConversation
} from './prompt-cache'

const DEFAULT_BASE_URL = 'https://api.anthropic.com/v1'

/** Output ceiling when the caller names none; with thinking on it is the answer's share. */
const DEFAULT_MAX_TOKENS = 1024

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function numberFrom(...candidates: unknown[]): number {
  for (const item of candidates) {
    if (typeof item === 'number' && Number.isFinite(item)) {
      return item
    }
  }
  return 0
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

type AnthropicThinkingContentBlock =
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string }

function toAnthropicAssistantMessage(message: IntelligenceMessage): AIMessage {
  const base = toLangChainAssistantMessage(message)
  const rawThinkingBlocks = asRecord(message.metadata).piThinkingBlocks
  if (!Array.isArray(rawThinkingBlocks) || rawThinkingBlocks.length === 0) {
    return base
  }

  const thinkingBlocks: AnthropicThinkingContentBlock[] = []
  for (const entry of rawThinkingBlocks) {
    const block = asRecord(entry)
    if (block.redacted === true || block.type === 'redacted_thinking') {
      const data =
        readNonEmptyString(block.thinkingSignature) ??
        readNonEmptyString(block.data) ??
        readNonEmptyString(block.encrypted_content)
      if (data) {
        thinkingBlocks.push({ type: 'redacted_thinking', data })
      }
      continue
    }
    if (block.type === 'thinking') {
      const signature =
        readNonEmptyString(block.thinkingSignature) ?? readNonEmptyString(block.signature)
      if (typeof block.thinking === 'string' && signature) {
        thinkingBlocks.push({
          type: 'thinking',
          thinking: block.thinking,
          signature
        })
      }
    }
  }

  if (thinkingBlocks.length === 0) {
    return base
  }

  const contentBlocks: Array<AnthropicThinkingContentBlock | { type: 'text'; text: string }> = [
    ...thinkingBlocks,
    ...(message.content ? [{ type: 'text' as const, text: message.content }] : [])
  ]
  return base.tool_calls?.length
    ? new AIMessage({ content: contentBlocks, tool_calls: base.tool_calls })
    : new AIMessage({ content: contentBlocks })
}

/**
 * Anthropic takes one leading system prompt at prefix 0. Leading stacked system messages are folded
 * in order into one cacheable `SystemMessage` carrying `cache_control: { type: 'ephemeral' }`.
 * Any mid-conversation `role: 'system'` message is NEVER hoisted into prefix 0 (which would bust
 * the KV/prompt cache on every turn); `normalizePrefixConversation` attaches it as a structured
 * `<context>` block on the next/latest user turn instead.
 */
function toLangChainMessages(messages: IntelligenceMessage[]): {
  messages: BaseMessage[]
  hasLeadingSystem: boolean
} {
  const { leadingSystem, turns } = normalizePrefixConversation(messages)
  const convertedTurns = turns.map((message) => {
    if (message.role === 'assistant') return toAnthropicAssistantMessage(message)
    if (message.role === 'tool') return toLangChainToolMessage(message)
    return toLangChainUserMessage(message)
  })
  if (leadingSystem === null) {
    return { messages: convertedTurns, hasLeadingSystem: false }
  }
  return {
    messages: [
      new SystemMessage({
        content: [
          {
            type: 'text',
            text: leadingSystem,
            cache_control: ANTHROPIC_EPHEMERAL_CACHE_CONTROL
          }
        ]
      }),
      ...convertedTurns
    ],
    hasLeadingSystem: true
  }
}

function normalizeAnthropicBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  if (trimmed.toLowerCase().endsWith('/v1')) {
    return trimmed.slice(0, -3)
  }
  return trimmed
}

function resolveUsageInfo(rawMessage: Record<string, unknown>): IntelligenceUsageInfo {
  const usageMetadata = asRecord(rawMessage.usage_metadata)
  const responseMetadata = asRecord(rawMessage.response_metadata)
  const usage = asRecord(responseMetadata.usage)

  const promptTokens = numberFrom(
    usageMetadata.input_tokens,
    usageMetadata.prompt_tokens,
    usageMetadata.promptTokens,
    usage.input_tokens,
    usage.prompt_tokens,
    usage.promptTokens
  )
  const completionTokens = numberFrom(
    usageMetadata.output_tokens,
    usageMetadata.completion_tokens,
    usageMetadata.completionTokens,
    usage.output_tokens,
    usage.completion_tokens,
    usage.completionTokens
  )

  const totalTokens = numberFrom(
    usageMetadata.total_tokens,
    usageMetadata.totalTokens,
    usage.total_tokens,
    usage.totalTokens,
    promptTokens + completionTokens
  )
  const cacheReadTokens = numberFrom(
    asRecord(usageMetadata.input_token_details).cache_read,
    usage.cache_read_input_tokens
  )

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    ...(cacheReadTokens > 0 ? { cacheReadTokens } : {})
  }
}

function parseDataUrl(input: string): { mimeType: string; base64: string } | null {
  const matched = input.match(/^data:(.+?);base64,(.+)$/)
  if (!matched) return null
  return {
    mimeType: matched[1] || 'image/png',
    base64: matched[2] || ''
  }
}

async function toAnthropicImageSource(
  source: IntelligenceVisionImageSource,
  options?: IntelligenceInvokeOptions
): Promise<{ mimeType: string; base64: string }> {
  if (source.type === 'data-url' && source.dataUrl) {
    const parsed = parseDataUrl(source.dataUrl)
    if (!parsed) throw new Error('[AnthropicProvider] Invalid data URL image source')
    return parsed
  }

  if (source.type === 'base64' && source.base64) {
    const parsed = source.base64.startsWith('data:') ? parseDataUrl(source.base64) : null
    if (parsed) return parsed
    return {
      mimeType: 'image/png',
      base64: source.base64
    }
  }

  if (source.type === 'file' && source.filePath) {
    const image = await readSafeVisionImageFile(source.filePath, options)
    return {
      mimeType: image.mimeType,
      base64: image.buffer.toString('base64')
    }
  }

  throw new Error('[AnthropicProvider] Invalid vision image source')
}

/**
 * Models LangChain's Anthropic client runs on adaptive thinking alone; its own list, which it does not
 * export. It sends no sampling knob to them and throws on any temperature but 1, so none is set here.
 */
const ADAPTIVE_ONLY_MODEL_PREFIXES = [
  'claude-opus-4-7',
  'claude-opus-4-8',
  'claude-opus-5',
  'claude-sonnet-5',
  'claude-fable-5',
  'claude-mythos-5',
  'claude-mythos-preview'
]

const MODEL_POOL_MAX_SIZE = 32

export class AnthropicProvider extends IntelligenceProvider {
  readonly type = IntelligenceProviderType.ANTHROPIC

  /** Sends `payload.tools` as Anthropic tools (ChatAnthropic converts the function-tool shape). */
  readonly supportsNativeTools = true

  private readonly modelPool = new Map<string, ChatAnthropic>()

  private createModel(params: {
    model: string
    options: IntelligenceInvokeOptions
    temperature?: number
    maxTokens?: number
    streaming?: boolean
  }): ChatAnthropic {
    this.validateApiKey()

    const rawBaseUrl = this.config.baseUrl || DEFAULT_BASE_URL
    const baseUrl = normalizeAnthropicBaseUrl(rawBaseUrl)
    // Main's plan for this provider, translated and nothing more. Without one the model is built
    // with no `thinking` field, which LangChain 1.x leaves off the request.
    const thinking = toLangChainAnthropicThinkingFields(readReasoningPlan(params.options), {
      answerTokens: params.maxTokens ?? DEFAULT_MAX_TOKENS,
      streaming: params.streaming === true
    })

    // The model's known output cap (its binding) bounds the whole ceiling, thinking included; the
    // thinking budget then shrinks so it stays below that ceiling as the API requires.
    const modelCap = readModelPlan(params.options)?.maxOutputTokens.value
    const requestedMaxTokens = thinking?.maxTokens ?? params.maxTokens ?? DEFAULT_MAX_TOKENS
    const maxTokens = Math.min(
      requestedMaxTokens,
      modelCap ?? Infinity,
      params.maxTokens ?? Infinity
    )
    if (thinking && !thinking.invocationKwargs && maxTokens <= 1024) {
      throw Object.assign(
        new Error(
          'MODEL_REASONING_OUTPUT_BUDGET: extended thinking requires an output limit above 1024 tokens'
        ),
        { code: 'MODEL_UNSUPPORTED', reason: 'MODEL_REASONING_OUTPUT_BUDGET' }
      )
    }
    const thinkingConfig =
      thinking && thinking.thinking.budget_tokens >= maxTokens
        ? {
            ...thinking.thinking,
            budget_tokens: Math.max(1024, maxTokens - 1024)
          }
        : thinking?.thinking

    const temperature = ADAPTIVE_ONLY_MODEL_PREFIXES.some((prefix) =>
      params.model.startsWith(prefix)
    )
      ? undefined
      : (thinking?.temperature ?? params.temperature ?? 0.7)
    const timeout = params.options.timeout ?? this.config.timeout ?? 30_000
    const poolKey = JSON.stringify([
      baseUrl,
      hashSecretForPoolKey(this.config.apiKey),
      params.model,
      temperature ?? null,
      maxTokens,
      Boolean(params.streaming),
      timeout,
      thinkingConfig ?? null,
      thinking?.invocationKwargs ?? null
    ])
    const pooled = this.modelPool.get(poolKey)
    if (pooled) {
      this.modelPool.delete(poolKey)
      this.modelPool.set(poolKey, pooled)
      return pooled
    }

    const modelConfig = {
      anthropicApiKey: this.config.apiKey,
      model: params.model,
      temperature,
      maxTokens,
      streaming: params.streaming,
      timeout,
      anthropicApiUrl: baseUrl,
      clientOptions: {
        baseURL: baseUrl
      },
      ...(thinking
        ? {
            thinking: thinkingConfig,
            ...(thinking.invocationKwargs ? { invocationKwargs: thinking.invocationKwargs } : {})
          }
        : {})
    }

    const created = new ChatAnthropic(modelConfig as ConstructorParameters<typeof ChatAnthropic>[0])
    if (this.modelPool.size >= MODEL_POOL_MAX_SIZE) {
      const oldestKey = this.modelPool.keys().next().value
      if (oldestKey !== undefined) this.modelPool.delete(oldestKey)
    }
    this.modelPool.set(poolKey, created)
    return created
  }

  private resolveChatModel(options: IntelligenceInvokeOptions): string {
    const model =
      options.modelPreference?.[0] || this.config.defaultModel || 'claude-3-5-sonnet-20241022'

    this.validateModel(model, {
      capabilityId: options.metadata?.capabilityId as string | undefined,
      endpoint: '/langchain/chat'
    })

    return model
  }

  async chat(
    payload: IntelligenceChatPayload,
    options: IntelligenceInvokeOptions
  ): Promise<IntelligenceInvokeResult<string>> {
    const startTime = Date.now()
    const traceId = this.generateTraceId()
    const modelName = this.resolveChatModel(options)

    const model = this.createModel({
      model: modelName,
      options,
      temperature: payload.temperature,
      maxTokens: payload.maxTokens
    })

    const { messages, hasLeadingSystem } = toLangChainMessages(payload.messages)
    const response = hasLeadingSystem
      ? await model.invoke(messages, { cache_control: ANTHROPIC_EPHEMERAL_CACHE_CONTROL })
      : await model.invoke(messages)
    const rawMessage = asRecord(response)
    const content = extractTextContent(rawMessage.content)

    return {
      result: content,
      usage: resolveUsageInfo(rawMessage),
      usageReported: hasReportedUsage(rawMessage),
      model: modelName,
      latency: Date.now() - startTime,
      traceId,
      provider: this.type,
      reasoning: extractReasoningContent(rawMessage)
    }
  }

  async *chatStream(
    payload: IntelligenceChatPayload,
    options: IntelligenceInvokeOptions & { readonly signal?: AbortSignal }
  ): AsyncGenerator<IntelligenceStreamChunk> {
    const modelName = this.resolveChatModel(options)

    const model = this.createModel({
      model: modelName,
      options,
      temperature: payload.temperature,
      maxTokens: payload.maxTokens,
      streaming: true
    })

    const tools = toLangChainTools(payload.tools)
    const { messages, hasLeadingSystem } = toLangChainMessages(payload.messages)
    const hasCacheablePrefix = hasLeadingSystem || tools.length > 0
    const callOptions =
      options.signal || hasCacheablePrefix
        ? {
            ...(options.signal ? { signal: options.signal } : {}),
            ...(hasCacheablePrefix ? { cache_control: ANTHROPIC_EPHEMERAL_CACHE_CONTROL } : {})
          }
        : undefined
    const assembler = new ToolCallAssembler()
    const stream = await (tools.length > 0 ? model.bindTools(tools) : model).stream(
      messages,
      callOptions
    )
    for await (const chunk of stream) {
      for (const partEvent of assembler.pushMessageChunk(chunk)) {
        yield { delta: '', done: false, partEvent }
      }
      const text = extractTextContent(asRecord(chunk).content)
      if (!text) continue
      yield { delta: text, done: false }
    }
    for (const partEvent of assembler.finish()) yield { delta: '', done: false, partEvent }

    yield { delta: '', done: true }
  }

  async embedding(
    _payload: IntelligenceEmbeddingPayload,
    _options: IntelligenceInvokeOptions
  ): Promise<IntelligenceInvokeResult<number[]>> {
    throw new Error('[AnthropicProvider] Embedding not supported')
  }

  async translate(
    payload: import('@talex-touch/tuff-intelligence').IntelligenceTranslatePayload,
    options: IntelligenceInvokeOptions
  ): Promise<IntelligenceInvokeResult<string>> {
    const chatPayload: IntelligenceChatPayload = {
      messages: [
        {
          role: 'system',
          content: `You are a professional translator. Translate the following text to ${payload.targetLang}. Return only the translated text, without any explanations.`
        },
        {
          role: 'user',
          content: payload.text
        }
      ]
    }

    return this.chat(chatPayload, options)
  }

  private async invokeVisionImage(
    source: IntelligenceVisionImageSource,
    prompt: string,
    options: IntelligenceInvokeOptions,
    maxTokens: number
  ): Promise<{
    rawMessage: Record<string, unknown>
    rawContent: string
    modelName: string
    traceId: string
    startedAt: number
  }> {
    const startedAt = Date.now()
    const traceId = this.generateTraceId()
    const modelName =
      options.modelPreference?.[0] || this.config.defaultModel || 'claude-3-5-sonnet-20241022'

    this.validateModel(modelName, {
      capabilityId: options.metadata?.capabilityId as string | undefined,
      endpoint: '/langchain/vision'
    })

    const imageSource = await toAnthropicImageSource(source, options)
    const model = this.createModel({ model: modelName, options, maxTokens })
    const response = await model.invoke([
      new HumanMessage({
        content: [
          { type: 'text', text: prompt },
          {
            type: 'image',
            source_type: 'base64',
            mime_type: imageSource.mimeType,
            data: imageSource.base64
          }
        ] as unknown as string
      })
    ])
    const rawMessage = asRecord(response)

    return {
      rawMessage,
      rawContent: extractTextContent(rawMessage.content),
      modelName,
      traceId,
      startedAt
    }
  }

  async visionOcr(
    payload: IntelligenceVisionOcrPayload,
    options: IntelligenceInvokeOptions
  ): Promise<IntelligenceInvokeResult<IntelligenceVisionOcrResult>> {
    const prompt =
      payload.prompt ||
      'Extract all text from this image and return the result as JSON with fields: text, confidence, language, keywords, blocks.'
    const { rawMessage, rawContent, modelName, traceId, startedAt } = await this.invokeVisionImage(
      payload.source,
      prompt,
      options,
      1_000
    )
    const parsed = this.safeParseJson(rawContent)
    const parsedRecord = asRecord(parsed)
    const hasParsed = Object.keys(parsedRecord).length > 0

    const text = typeof parsedRecord.text === 'string' ? parsedRecord.text : rawContent
    const confidence =
      typeof parsedRecord.confidence === 'number' ? parsedRecord.confidence : undefined
    const language = typeof parsedRecord.language === 'string' ? parsedRecord.language : undefined
    const keywords = Array.isArray(parsedRecord.keywords)
      ? parsedRecord.keywords.filter((item): item is string => typeof item === 'string')
      : this.deriveImageTags(text)
    const blocks = Array.isArray(parsedRecord.blocks) ? parsedRecord.blocks : undefined

    const result: IntelligenceVisionOcrResult = hasParsed
      ? { text, confidence, language, keywords, blocks, raw: parsedRecord }
      : { text, keywords, raw: rawContent }

    return {
      result,
      usage: resolveUsageInfo(rawMessage),
      model: modelName,
      latency: Date.now() - startedAt,
      traceId,
      provider: this.type,
      reasoning: extractReasoningContent(rawMessage)
    }
  }

  async imageCaption(
    payload: IntelligenceImageCaptionPayload,
    options: IntelligenceInvokeOptions
  ): Promise<IntelligenceInvokeResult<IntelligenceImageCaptionResult>> {
    const style = payload.style || 'brief'
    const maxLength =
      typeof payload.maxLength === 'number' &&
      Number.isFinite(payload.maxLength) &&
      payload.maxLength > 0
        ? Math.floor(payload.maxLength)
        : undefined
    const { rawMessage, rawContent, modelName, traceId, startedAt } = await this.invokeVisionImage(
      payload.source,
      `Generate a ${style} image caption in ${payload.language || 'the image language'}.${maxLength ? ` Keep the caption under ${maxLength} characters.` : ''} Return JSON with fields: caption, alternativeCaptions, tags, confidence.`,
      options,
      512
    )

    return {
      result: this.normalizeImageCaptionResult(rawContent, maxLength),
      usage: resolveUsageInfo(rawMessage),
      model: modelName,
      latency: Date.now() - startedAt,
      traceId,
      provider: this.type,
      reasoning: extractReasoningContent(rawMessage)
    }
  }

  async imageAnalyze(
    payload: IntelligenceImageAnalyzePayload,
    options: IntelligenceInvokeOptions
  ): Promise<IntelligenceInvokeResult<IntelligenceImageAnalyzeResult>> {
    const analysisTypes = payload.analysisTypes?.length
      ? payload.analysisTypes.join(', ')
      : 'objects, faces, text, colors, composition, scene, emotions'
    const { rawMessage, rawContent, modelName, traceId, startedAt } = await this.invokeVisionImage(
      payload.source,
      `Analyze this image in ${payload.language || 'the image language'} for: ${analysisTypes}.${payload.detailed ? ' Include detailed findings.' : ''} Return JSON with fields: description, objects, faces, colors, scene, text, tags. Objects require name and confidence (0-1); colors require color and percentage; scene requires type and confidence (0-1).`,
      options,
      payload.detailed ? 2_000 : 1_000
    )

    return {
      result: this.normalizeImageAnalyzeResult(rawContent),
      usage: resolveUsageInfo(rawMessage),
      model: modelName,
      latency: Date.now() - startedAt,
      traceId,
      provider: this.type,
      reasoning: extractReasoningContent(rawMessage)
    }
  }
}
