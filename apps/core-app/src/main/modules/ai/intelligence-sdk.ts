import type {
  IntelligenceAgentPayload,
  IntelligenceAgentResult,
  IntelligenceAudioTranscribePayload,
  IntelligenceAudioTranscribeResult,
  IntelligenceChatPayload,
  IntelligenceClassificationPayload,
  IntelligenceClassificationResult,
  IntelligenceCodeDebugPayload,
  IntelligenceCodeDebugResult,
  IntelligenceCodeExplainPayload,
  IntelligenceCodeExplainResult,
  IntelligenceCodeGeneratePayload,
  IntelligenceCodeGenerateResult,
  IntelligenceCodeRefactorPayload,
  IntelligenceCodeRefactorResult,
  IntelligenceCodeReviewPayload,
  IntelligenceCodeReviewResult,
  IntelligenceContentExtractPayload,
  IntelligenceContentExtractResult,
  IntelligenceEmbeddingPayload,
  IntelligenceGrammarCheckPayload,
  IntelligenceGrammarCheckResult,
  IntelligenceImageAnalyzePayload,
  IntelligenceImageAnalyzeResult,
  IntelligenceImageCaptionPayload,
  IntelligenceImageCaptionResult,
  IntelligenceImageEditPayload,
  IntelligenceImageEditResult,
  IntelligenceImageGeneratePayload,
  IntelligenceImageGenerateResult,
  IntelligenceImageTranslateE2ePayload,
  IntelligenceImageTranslateE2eResult,
  IntelligenceIntentDetectPayload,
  IntelligenceIntentDetectResult,
  IntelligenceInvokeOptions,
  IntelligenceInvokeResult,
  IntelligenceKeywordsExtractPayload,
  IntelligenceKeywordsExtractResult,
  IntelligenceMessage,
  IntelligencePromptBinding,
  IntelligenceProviderAdapter,
  IntelligenceProviderConfig,
  IntelligenceProviderManagerAdapter,
  IntelligenceRAGQueryPayload,
  IntelligenceRAGQueryResult,
  IntelligenceReasoningEffortDecision,
  IntelligenceRerankPayload,
  IntelligenceRerankResult,
  IntelligenceRewritePayload,
  IntelligenceSDKConfig,
  IntelligenceSemanticSearchPayload,
  IntelligenceSemanticSearchResult,
  IntelligenceSentimentAnalyzePayload,
  IntelligenceSentimentAnalyzeResult,
  IntelligenceStreamChunk,
  IntelligenceStreamEvent,
  IntelligenceSTTPayload,
  IntelligenceSTTResult,
  IntelligenceSummarizePayload,
  IntelligenceTranslatePayload,
  IntelligenceTTSPayload,
  IntelligenceTTSResult,
  IntelligenceVisionOcrPayload,
  IntelligenceVisionOcrResult,
  PromptWorkflowExecution
} from '@talex-touch/tuff-intelligence'
import type { AgentTask } from '@talex-touch/utils'
import type { IntelligenceAuditLogEntry } from './intelligence-audit-logger'
import { format } from 'node:util'
import { PromptTemplate } from '@langchain/core/prompts'
import {
  IntelligenceCapabilityType,
  IntelligenceProviderType,
  resolveIntelligencePromptTemplate,
  toRuntimeCapabilityId
} from '@talex-touch/tuff-intelligence'
import { NetworkCooldownError } from '@talex-touch/utils/network'
import { getVoiceAsrMetadata } from '@talex-touch/utils/intelligence/voice-asr'
import { isNexusManagedProvider } from '@talex-touch/utils/intelligence/nexus-provider'
import { INTELLIGENCE_HOME_SURFACE } from '@talex-touch/utils/types/intelligence'
import { createLogger } from '../../utils/logger'
import { enterPerfContext } from '../../utils/perf-context'
import { agentManager } from './agents'
import {
  intelligenceAuditLogger,
  sanitizeIntelligenceAuditMetadata
} from './intelligence-audit-logger'
import { intelligenceCapabilityRegistry } from './intelligence-capability-registry'
import { isOuterGovernedInvocation } from './intelligence-invoke-governance'
import { toNormalizedIntelligenceError } from './intelligence-error-normalizer'
import { intelligenceQuotaManager } from './intelligence-quota-manager'
import { isLocalCliProvider, strategyManager } from './intelligence-strategy-manager'
import { planChatModelRequest } from './model-request-plan'
import { foldToolsIntoPrompt } from './tool-text-protocol'
import { fetchProviderModels } from './provider-models'
import {
  planProviderReasoning,
  reasoningAuditMetadata,
  sanitizeReasoningRequest,
  settleReasoningDecision,
  withReasoningDecision,
  withReasoningPlan
} from './reasoning-effort-runtime'
import { IntelligenceProvider } from './runtime/base-provider'
import { getLocalEmbeddingRuntime, type LocalEmbeddingImageInput } from './local-embedding-runtime'
import {
  translateImageWithOcrFallback,
  type OcrTranslateFallbackOptions,
  type OcrTranslateFallbackPayload
} from './ocr-translate-fallback'
import { LOCAL_EMBEDDING_MODEL_KEY } from './local-embedding-model'
import { shouldPersistAuditDetail } from './usage-ledger/audit-retention-policy'
import { HOME_CONVERSATION_CALLER } from './usage-ledger/constants'
import {
  isUsageLimitError,
  NO_USAGE_ADMISSION,
  type UsageAdmission,
  usageLimitGate
} from './usage-ledger/usage-limits'

const intelligenceLog = createLogger('Intelligence')
const formatLogMessage = (...args: unknown[]) => format(...args)

/**
 * Capabilities backed by binary payloads or mutable file paths must not pass through `getCacheKey`
 * (`JSON.stringify(payload)`): large base64 data URLs block the main thread and pin megabytes in V8
 * heap, while pathname strings can go stale across file overwrites.
 */
const NON_CACHEABLE_CAPABILITY_TYPES = new Set<string>([
  IntelligenceCapabilityType.VISION,
  IntelligenceCapabilityType.VISION_OCR,
  IntelligenceCapabilityType.IMAGE_CAPTION,
  IntelligenceCapabilityType.IMAGE_ANALYZE,
  IntelligenceCapabilityType.IMAGE_TRANSLATE_E2E,
  IntelligenceCapabilityType.IMAGE_GENERATE,
  IntelligenceCapabilityType.IMAGE_EDIT,
  IntelligenceCapabilityType.TTS,
  IntelligenceCapabilityType.STT,
  IntelligenceCapabilityType.ASR,
  IntelligenceCapabilityType.AUDIO_TRANSCRIBE
])

/**
 * The caller a request is counted and quota-checked under.
 *
 * A host Home turn carries the Home surface marker and deliberately no caller — the Pi native
 * session guard refuses a Home-surface request that names one (`resolveHomeSessionContext` in
 * `providers/pi-cli-provider.ts`) — so it is attributed here, not by the renderer, and the metadata
 * the providers see is left untouched. A plugin request always arrives with `plugin:<name>` bound
 * by the host, so this fallback can never relabel it.
 */
function resolveUsageCaller(metadata: Record<string, unknown> | undefined): string | undefined {
  const caller = metadata?.caller
  if (typeof caller === 'string' && caller) return caller
  return metadata?.surface === INTELLIGENCE_HOME_SURFACE ? HOME_CONVERSATION_CALLER : undefined
}

class IntelligenceOperationCancelledError extends Error {
  readonly code = 'INTELLIGENCE_OPERATION_CANCELLED' as const

  constructor() {
    super('INTELLIGENCE_OPERATION_CANCELLED')
    this.name = 'IntelligenceOperationCancelledError'
  }
}

function throwIfIntelligenceCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new IntelligenceOperationCancelledError()
}

async function awaitIntelligenceBoundary<T>(
  operation: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  throwIfIntelligenceCancelled(signal)
  if (!signal) return operation

  return new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (callback: () => void): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      callback()
    }
    const onAbort = (): void => {
      finish(() => reject(new IntelligenceOperationCancelledError()))
    }

    signal.addEventListener('abort', onAbort, { once: true })
    operation.then(
      (value) => {
        finish(() => {
          if (signal.aborted) reject(new IntelligenceOperationCancelledError())
          else resolve(value)
        })
      },
      (error) => {
        finish(() => {
          if (signal.aborted) reject(new IntelligenceOperationCancelledError())
          else reject(error)
        })
      }
    )
  })
}

/**
 * 主进程内的调用选项。比 `IntelligenceInvokeOptions` 多一个 `signal`——那个类型是插件侧
 * 经 IPC 发过来的载荷形状，AbortSignal 过不了结构化克隆，所以不能加在那边。
 *
 * `CANCELLABLE_CAPABILITIES` 里的能力，门面必须收这个类型，否则调用方拿着一个 `invoke`
 * 明明支持、`assertCancellableCapability` 明明放行的 signal 却传不进去。
 */
type HostIntelligenceInvokeOptions = IntelligenceInvokeOptions & {
  readonly signal?: AbortSignal
}

// Only an in-process host call can create this receipt. IPC payloads/metadata cannot name a file.
const localImageInputs = new WeakMap<object, LocalEmbeddingImageInput>()
const localBatchInputs = new WeakMap<object, readonly string[]>()

function isNetworkCooldownError(error: unknown): error is Error & { retryAfterMs?: number } {
  if (error instanceof NetworkCooldownError) {
    return true
  }
  if (!(error instanceof Error)) {
    return false
  }
  const code = (error as { code?: unknown }).code
  return (
    code === 'NETWORK_COOLDOWN_ACTIVE' ||
    error.name === 'NetworkCooldownError' ||
    /NETWORK_COOLDOWN_ACTIVE|network guard cooldown/i.test(error.message)
  )
}

function formatNetworkCooldownMessage(error: Error & { retryAfterMs?: number }): string {
  const retryAfterMs = typeof error.retryAfterMs === 'number' ? error.retryAfterMs : 0
  const retryAfterSeconds = Math.ceil(Math.max(0, retryAfterMs) / 1000)
  if (retryAfterSeconds > 0) {
    return `NETWORK_COOLDOWN_ACTIVE:${retryAfterSeconds}`
  }
  return 'NETWORK_COOLDOWN_ACTIVE'
}
function hasUsableRuntimeCredential(provider: IntelligenceProviderConfig): boolean {
  if (provider.type === IntelligenceProviderType.LOCAL) {
    return true
  }

  const apiKey = typeof provider.apiKey === 'string' ? provider.apiKey.trim() : ''
  return Boolean(apiKey) && apiKey !== 'guest' && provider.metadata?.tokenMode !== 'guest'
}

function hasExplicitProviderSelection(options: IntelligenceInvokeOptions): boolean {
  return (
    typeof options.preferredProviderId === 'string' && options.preferredProviderId.trim() !== ''
  )
}
const findErrorArg = (args: unknown[]): unknown => args.find((arg) => arg instanceof Error)
const logInfo = (...args: unknown[]) => intelligenceLog.info(formatLogMessage(...args))
const logWarn = (...args: unknown[]) => intelligenceLog.warn(formatLogMessage(...args))
function logError(...args: unknown[]) {
  return intelligenceLog.error(formatLogMessage(...args), { error: findErrorArg(args) })
}

const MAX_EMBEDDING_TOTAL_CHARS = 32_000
const EMBEDDING_CHUNK_CHARS = 2_000
const MAX_EMBEDDING_CHUNKS = 16
const CANCELLABLE_CAPABILITIES: Readonly<Record<string, true>> = {
  'text.chat': true,
  'text.translate': true,
  'vision.ocr': true,
  'audio.stt': true
}
const REDACTED_PROVIDER_FAILURE = 'INTELLIGENCE_PROVIDER_FAILED'
const REDACTED_AUDIT_FAILURE = 'INTELLIGENCE_AUDIT_LOG_FAILED'
const REDACTED_QUOTA_FAILURE = 'INTELLIGENCE_QUOTA_FAILED'

function assertCancellableCapability(capabilityId: string, signal?: AbortSignal): void {
  if (!signal || Object.hasOwn(CANCELLABLE_CAPABILITIES, capabilityId)) return
  throw Object.assign(new Error('INTELLIGENCE_CANCELLATION_UNSUPPORTED'), {
    code: 'INTELLIGENCE_CANCELLATION_UNSUPPORTED'
  })
}

function providerFailureForBoundary(error: unknown, redact: boolean): unknown {
  return redact ? new Error(REDACTED_PROVIDER_FAILURE) : error
}

function toInvokeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecoverableVisionInputError(capabilityId: string, error: unknown): boolean {
  if (capabilityId !== 'vision.ocr') {
    return false
  }
  const message = toInvokeErrorMessage(error).toLowerCase()
  return (
    message.includes('invalid data url image source') ||
    message.includes('invalid vision image source') ||
    message.includes('missing data url content')
  )
}

function normalizeEmbeddingText(input: string | string[]): string {
  if (Array.isArray(input)) {
    return input.filter(Boolean).join('\n')
  }
  return input
}

function chunkText(text: string): { chunks: string[]; truncated: boolean } {
  const normalized = text.trim()
  const limited =
    normalized.length > MAX_EMBEDDING_TOTAL_CHARS
      ? normalized.slice(0, MAX_EMBEDDING_TOTAL_CHARS)
      : normalized

  const chunks: string[] = []
  for (let i = 0; i < limited.length; i += EMBEDDING_CHUNK_CHARS) {
    chunks.push(limited.slice(i, i + EMBEDDING_CHUNK_CHARS))
    if (chunks.length >= MAX_EMBEDDING_CHUNKS) break
  }

  const truncated =
    limited.length !== normalized.length || chunks.join('').length !== limited.length
  return { chunks: chunks.length > 0 ? chunks : [''], truncated }
}

function averageEmbeddings(vectors: number[][], weights: number[]): number[] {
  if (vectors.length === 0) return []

  const dim = vectors[0]?.length ?? 0
  if (dim === 0) return []

  const sum = Array.from({ length: dim }, () => 0)
  let weightSum = 0
  for (let i = 0; i < vectors.length; i++) {
    const vec = vectors[i]
    const w = weights[i] ?? 1
    if (!vec || vec.length !== dim)
      throw new Error('[Intelligence] Embedding vectors dimension mismatch')
    for (let j = 0; j < dim; j++) {
      sum[j] += (vec[j] ?? 0) * w
    }
    weightSum += w
  }

  if (weightSum <= 0) return sum

  for (let j = 0; j < dim; j++) {
    sum[j] /= weightSum
  }
  return sum
}

function normalizeSemanticTopK(topK?: number): number {
  if (!Number.isFinite(topK)) return 10
  return Math.max(1, Math.floor(topK as number))
}

function normalizeSemanticThreshold(threshold?: number): number {
  if (!Number.isFinite(threshold)) return 0
  return Math.min(1, Math.max(0, threshold as number))
}

function isUsableEmbeddingVector(vector: unknown): vector is number[] {
  if (!Array.isArray(vector) || vector.length === 0) {
    return false
  }

  let squaredMagnitude = 0
  for (const value of vector) {
    if (!Number.isFinite(value)) {
      return false
    }
    squaredMagnitude += value * value
  }

  return Number.isFinite(squaredMagnitude) && squaredMagnitude > 0
}

function calculateCosineSimilarity(
  queryEmbedding: number[],
  documentEmbedding: number[]
): number | null {
  if (queryEmbedding.length === 0 || queryEmbedding.length !== documentEmbedding.length) {
    return null
  }

  let dotProduct = 0
  let queryMagnitude = 0
  let documentMagnitude = 0

  for (let index = 0; index < queryEmbedding.length; index += 1) {
    const queryValue = queryEmbedding[index]
    const documentValue = documentEmbedding[index]
    if (!Number.isFinite(queryValue) || !Number.isFinite(documentValue)) {
      return null
    }

    dotProduct += queryValue * documentValue
    queryMagnitude += queryValue * queryValue
    documentMagnitude += documentValue * documentValue
  }

  const denominator = Math.sqrt(queryMagnitude) * Math.sqrt(documentMagnitude)
  if (!Number.isFinite(denominator) || denominator <= 0) {
    return null
  }

  const score = dotProduct / denominator
  if (!Number.isFinite(score)) {
    return null
  }

  return Math.min(1, Math.max(-1, score))
}

function normalizeRerankScore(score: number): number {
  return Math.min(1, Math.max(0, (score + 1) / 2))
}

type CapabilityMethodName = keyof IntelligenceProviderAdapter

const CAPABILITY_METHOD_MAP: Record<
  string,
  { method: CapabilityMethodName; requiresOverride?: boolean }
> = {
  chat: { method: 'chat' },
  embedding: { method: 'embedding' },
  translate: { method: 'translate' },
  summarize: { method: 'summarize' },
  rewrite: { method: 'rewrite' },
  'grammar-check': { method: 'grammarCheck' },
  'code-generate': { method: 'codeGenerate' },
  'code-explain': { method: 'codeExplain' },
  'code-review': { method: 'codeReview' },
  'code-refactor': { method: 'codeRefactor' },
  'code-debug': { method: 'codeDebug' },
  'intent-detect': { method: 'intentDetect' },
  'sentiment-analyze': { method: 'sentimentAnalyze' },
  'content-extract': { method: 'contentExtract' },
  'keywords-extract': { method: 'keywordsExtract' },
  classification: { method: 'classification' },
  vision: { method: 'visionOcr', requiresOverride: true },
  'vision-ocr': { method: 'visionOcr', requiresOverride: true },
  'image-caption': { method: 'imageCaption', requiresOverride: true },
  'image-analyze': { method: 'imageAnalyze', requiresOverride: true },
  'image-translate-e2e': { method: 'imageTranslateE2e', requiresOverride: true },
  'image-generate': { method: 'imageGenerate', requiresOverride: true },
  'image-edit': { method: 'imageEdit', requiresOverride: true },
  tts: { method: 'tts', requiresOverride: true },
  stt: { method: 'stt', requiresOverride: true },
  'audio-transcribe': { method: 'audioTranscribe', requiresOverride: true },
  'rag-query': { method: 'ragQuery', requiresOverride: true },
  'semantic-search': { method: 'semanticSearch', requiresOverride: true },
  rerank: { method: 'rerank', requiresOverride: true },
  workflow: { method: 'chat' },
  agent: { method: 'chat' }
}

function resolveCapabilityMethod(
  capabilityType: string,
  stream: boolean
): { method: CapabilityMethodName; requiresOverride?: boolean } | null {
  if (stream) {
    if (capabilityType !== 'chat') return null
    return { method: 'chatStream' }
  }
  return CAPABILITY_METHOD_MAP[capabilityType] ?? null
}

function providerImplementsMethod(
  provider: IntelligenceProviderAdapter,
  methodInfo: { method: CapabilityMethodName; requiresOverride?: boolean }
): boolean {
  const providerRecord = provider as unknown as Record<string, unknown>
  const method = providerRecord[methodInfo.method]
  if (typeof method !== 'function') return false

  if (methodInfo.requiresOverride && provider instanceof IntelligenceProvider) {
    const baseRecord = IntelligenceProvider.prototype as unknown as Record<string, unknown>
    if (method === baseRecord[methodInfo.method]) {
      return false
    }
  }

  return true
}

function providerDeclaresCapabilityOrFallback(
  providerConfig: IntelligenceProviderConfig,
  capabilityId: string,
  capabilityType: string
): boolean {
  const declaredCapabilities = providerConfig.capabilities
  if (!Array.isArray(declaredCapabilities) || declaredCapabilities.length === 0) {
    return true
  }

  const declaresCapability = declaredCapabilities.includes(capabilityId)
  const declaresSemanticEmbeddingFallback =
    capabilityType === 'semantic-search' && declaredCapabilities.includes('embedding.generate')
  const declaresRagEmbeddingFallback =
    capabilityType === 'rag-query' &&
    declaredCapabilities.includes('text.chat') &&
    declaredCapabilities.includes('embedding.generate')
  const declaresRerankEmbeddingFallback =
    capabilityType === 'rerank' && declaredCapabilities.includes('embedding.generate')
  const declaresChatRuntimeFallback =
    (capabilityType === 'workflow' || capabilityType === 'agent') &&
    declaredCapabilities.includes('text.chat')

  return (
    declaresCapability ||
    declaresSemanticEmbeddingFallback ||
    declaresRagEmbeddingFallback ||
    declaresRerankEmbeddingFallback ||
    declaresChatRuntimeFallback
  )
}

function providerHasUsableAsrConfiguration(provider: IntelligenceProviderConfig): boolean {
  if (
    provider.type !== IntelligenceProviderType.CUSTOM ||
    !provider.capabilities?.includes('audio.asr') ||
    !getVoiceAsrMetadata(provider.metadata)
  ) {
    return false
  }
  return Boolean(
    (provider.models?.length ?? 0) > 0 ||
    (typeof provider.defaultModel === 'string' && provider.defaultModel.trim())
  )
}

export function providerSupportsCapability(
  provider: IntelligenceProviderAdapter,
  capabilityId: string,
  capabilityType: string,
  stream: boolean
): boolean {
  const config = provider.getConfig()
  if (!providerDeclaresCapabilityOrFallback(config, capabilityId, capabilityType)) {
    return false
  }

  if (capabilityType === 'asr') {
    return providerHasUsableAsrConfiguration(config)
  }

  const methodInfo = resolveCapabilityMethod(capabilityType, stream)
  if (!methodInfo) return false

  if (capabilityType === 'semantic-search' && !stream) {
    return (
      providerImplementsMethod(provider, { method: 'semanticSearch', requiresOverride: true }) ||
      providerImplementsMethod(provider, { method: 'embedding' })
    )
  }

  if (capabilityType === 'rag-query' && !stream) {
    return (
      providerImplementsMethod(provider, { method: 'ragQuery', requiresOverride: true }) ||
      (providerImplementsMethod(provider, { method: 'chat' }) &&
        providerImplementsMethod(provider, { method: 'embedding' }))
    )
  }

  if (capabilityType === 'rerank' && !stream) {
    return (
      providerImplementsMethod(provider, { method: 'rerank', requiresOverride: true }) ||
      providerImplementsMethod(provider, { method: 'embedding' })
    )
  }

  return providerImplementsMethod(provider, methodInfo)
}

function extractMustacheVariables(template: string): string[] {
  const vars = new Set<string>()
  const regex = /\{\{\s*([\w.]+)\s*\}\}/g
  while (true) {
    const match = regex.exec(template)
    if (!match) break
    if (match[1]) vars.add(match[1])
  }
  return Array.from(vars)
}

export async function renderPromptTemplate(
  template: string,
  variables?: Record<string, unknown>
): Promise<string> {
  const inputVariables = extractMustacheVariables(template)
  if (inputVariables.length === 0) {
    return template
  }

  const prompt = new PromptTemplate({
    template,
    inputVariables,
    templateFormat: 'mustache'
  })

  return await prompt.format(variables ?? {})
}

export interface IntelligenceAutonomousRuntimeAdapter {
  executeAgentCapability: (
    payload: IntelligenceAgentPayload,
    options: IntelligenceInvokeOptions
  ) => Promise<IntelligenceInvokeResult<IntelligenceAgentResult>>
  streamAgentCapability: (
    payload: IntelligenceAgentPayload,
    options: HostIntelligenceInvokeOptions
  ) => AsyncGenerator<IntelligenceStreamEvent<IntelligenceAgentResult>>
  executeWorkflowCapability: (
    payload: unknown,
    options: IntelligenceInvokeOptions
  ) => Promise<IntelligenceInvokeResult<PromptWorkflowExecution>>
}

let autonomousRuntimeAdapter: IntelligenceAutonomousRuntimeAdapter | null = null

export function setIntelligenceAutonomousRuntimeAdapter(
  adapter: IntelligenceAutonomousRuntimeAdapter
): void {
  autonomousRuntimeAdapter = adapter
  logInfo('Autonomous runtime adapter injected')
}

function ensureAutonomousRuntimeAdapter(): IntelligenceAutonomousRuntimeAdapter {
  if (!autonomousRuntimeAdapter) {
    throw new Error('[Intelligence] Autonomous runtime adapter not initialized')
  }
  return autonomousRuntimeAdapter
}

let providerManager: IntelligenceProviderManagerAdapter | null = null
const providerManagerReadyListeners = new Set<() => void>()

export function isIntelligenceProviderManagerInitialized(): boolean {
  return providerManager !== null
}

export function onIntelligenceProviderManagerReady(listener: () => void): () => void {
  if (providerManager !== null) {
    try {
      listener()
    } catch (error) {
      logError('Provider manager ready listener failed:', error)
    }
    return () => {}
  }
  providerManagerReadyListeners.add(listener)
  return () => {
    providerManagerReadyListeners.delete(listener)
  }
}

export function setIntelligenceProviderManager(manager: IntelligenceProviderManagerAdapter): void {
  providerManager = manager
  logInfo('Provider manager injected')
  if (providerManagerReadyListeners.size > 0) {
    const listeners = [...providerManagerReadyListeners]
    providerManagerReadyListeners.clear()
    for (const listener of listeners) {
      try {
        listener()
      } catch (error) {
        logError('Provider manager ready listener failed:', error)
      }
    }
  }
}

export function getIntelligenceProviderManager(): IntelligenceProviderManagerAdapter {
  return ensureProviderManager()
}

function ensureProviderManager(): IntelligenceProviderManagerAdapter {
  if (!providerManager) {
    throw new Error('[Intelligence] Provider manager not initialized')
  }
  return providerManager
}

export class TuffIntelligenceSDK {
  private config: IntelligenceSDKConfig = {
    providers: [],
    defaultStrategy: 'adaptive-default',
    enableAudit: true,
    enableCache: false,
    enableQuota: true,
    capabilities: {},
    promptRegistry: [],
    promptBindings: []
  }

  private cache = new Map<
    string,
    { result: IntelligenceInvokeResult<unknown>; timestamp: number }
  >()

  /**
   * Track repeated invoke failures per capability to suppress log noise.
   * Only the first failure and every Nth failure are logged at error level;
   * intermediate failures are logged as warn (single line) to reduce spam.
   */
  private invokeFailureCounts = new Map<string, number>()

  constructor(config?: Partial<IntelligenceSDKConfig>) {
    if (config) {
      this.updateConfig(config)
    }
  }

  updateConfig(config: Partial<IntelligenceSDKConfig>): void {
    const nextConfig: IntelligenceSDKConfig = { ...this.config, ...config }

    if (config.capabilities) {
      nextConfig.capabilities = {
        ...this.config.capabilities,
        ...config.capabilities
      }
    }

    if (config.promptRegistry) {
      nextConfig.promptRegistry = [...config.promptRegistry]
    }

    if (config.promptBindings) {
      nextConfig.promptBindings = [...config.promptBindings]
    }

    if (config.defaultStrategy) {
      nextConfig.defaultStrategy =
        normalizeStrategyId(config.defaultStrategy) || this.config.defaultStrategy
    }

    this.config = {
      ...nextConfig,
      defaultStrategy: normalizeStrategyId(nextConfig.defaultStrategy) || 'adaptive-default'
    }

    if (config.providers) {
      const manager = ensureProviderManager()
      manager.clear()
      config.providers.forEach((providerConfig) => {
        try {
          manager.registerFromConfig(providerConfig)
        } catch (error) {
          logError(`Failed to register provider ${providerConfig.id}:`, error)
        }
      })
    }

    if (this.config.defaultStrategy) {
      strategyManager.setDefaultStrategy(this.config.defaultStrategy)
    }

    logInfo('Configuration updated')
  }

  async invoke<T = unknown>(
    capabilityId: string,
    payload: unknown,
    options: HostIntelligenceInvokeOptions = {}
  ): Promise<IntelligenceInvokeResult<T>> {
    const signal = options.signal
    throwIfIntelligenceCancelled(signal)
    const outerGoverned = isOuterGovernedInvocation(options)
    capabilityId = this.normalizeCapabilityId(capabilityId)
    const payloadRecord =
      payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null
    const localImageInput =
      capabilityId === 'embedding.generate' && payloadRecord
        ? localImageInputs.get(payloadRecord)
        : undefined
    const localBatchTexts =
      capabilityId === 'embedding.generate' && payloadRecord
        ? localBatchInputs.get(payloadRecord)
        : undefined
    const isLocalEmbeddingInvocation =
      capabilityId === 'embedding.generate' &&
      (Boolean(localImageInput) ||
        Boolean(localBatchTexts) ||
        options.metadata?.localEmbeddingRuntime === 'llama.cpp')
    if (!isLocalEmbeddingInvocation) assertCancellableCapability(capabilityId, signal)
    const disposeInvoke = enterPerfContext('Intelligence.invoke', {
      capabilityId,
      payloadType: typeof payload,
      payloadTextLength:
        typeof payload === 'string'
          ? payload.length
          : typeof payloadRecord?.text === 'string'
            ? payloadRecord.text.length
            : undefined,
      messageCount: Array.isArray(payloadRecord?.messages)
        ? payloadRecord?.messages.length
        : undefined,
      stream: Boolean(options?.stream),
      caller: options.metadata?.caller
    })
    /** The call's global request slot: freed when it is logged, or here when it ends unlogged. */
    let usageAdmission: UsageAdmission = NO_USAGE_ADMISSION
    try {
      const capability = intelligenceCapabilityRegistry.get(capabilityId)
      if (!capability) {
        throw new Error(`[Intelligence] Capability ${capabilityId} not found`)
      }
      if (capability.type === 'asr') {
        throw new Error('INTELLIGENCE_ASR_STREAM_REQUIRED')
      }
      logInfo(`invoke -> ${capabilityId}`)

      const caller = resolveUsageCaller(options.metadata)
      const { runtimeOptions, promptTemplate, promptVariables } = this.prepareRuntimeOptions(
        capabilityId,
        options
      )

      // Image and media calls always revalidate source identity; a pathname is not a content cache
      // key, and stringifying multi-MB data URLs stalls the main thread and pins heap.
      const cacheKey =
        this.config.enableCache &&
        capabilityId !== 'audio.stt' &&
        !localImageInput &&
        !localBatchTexts &&
        !NON_CACHEABLE_CAPABILITY_TYPES.has(capability.type)
          ? this.getCacheKey(capabilityId, payload, runtimeOptions)
          : null
      throwIfIntelligenceCancelled(signal)
      if (cacheKey !== null && !runtimeOptions.stream) {
        const cached = this.getFromCache<T>(cacheKey)
        throwIfIntelligenceCancelled(signal)
        if (cached) {
          logInfo(`Returning cached result for ${capabilityId}`)
          return cached
        }
      }

      // A cache hit above is neither limited nor counted. From here the call is metered: the
      // global usage limit first, for every call with or without a caller, then the per-caller
      // quota.
      if (!outerGoverned && this.config.enableQuota) {
        usageAdmission = await this.admitGlobalUsage(capabilityId, signal)
      }
      if (!outerGoverned && this.config.enableQuota && caller) {
        const quotaCheck = await awaitIntelligenceBoundary(
          this.checkQuota(caller, 0, signal),
          signal
        )
        if (!quotaCheck.allowed) {
          throw new Error(`[Intelligence] Quota exceeded: ${quotaCheck.reason}`)
        }
      }

      // Host-owned local content embeddings use the same admission, cache and audit
      // boundary as providers, but never fall back to a remote provider on failure.
      if (isLocalEmbeddingInvocation) {
        if (localBatchTexts) {
          const startTime = Date.now()
          const providerId = 'local-embeddinggemma-2'
          try {
            const generatedBatch = await awaitIntelligenceBoundary(
              getLocalEmbeddingRuntime().generateBatch(localBatchTexts, signal),
              signal
            )
            throwIfIntelligenceCancelled(signal)
            for (const entry of generatedBatch) {
              if (entry.modelKey !== LOCAL_EMBEDDING_MODEL_KEY) {
                throw new Error('LOCAL_EMBEDDING_MODEL_MISMATCH')
              }
            }
            const result: IntelligenceInvokeResult<number[][]> = {
              result: generatedBatch.map((entry) => entry.vector),
              model: LOCAL_EMBEDDING_MODEL_KEY,
              provider: IntelligenceProviderType.LOCAL,
              traceId: intelligenceAuditLogger.generateTraceId(),
              usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cost: 0 },
              latency: Date.now() - startTime
            }
            if (!outerGoverned)
              await this.writeSuccessAudit({
                result,
                startTime,
                capabilityId,
                providerId,
                caller,
                userId: runtimeOptions.metadata?.userId,
                metadata: runtimeOptions.metadata,
                promptTemplate,
                promptVariables,
                usageAdmission
              })
            return result as IntelligenceInvokeResult<T>
          } catch (error) {
            throwIfIntelligenceCancelled(signal)
            if (!outerGoverned)
              await this.writeFailureAudit({
                error: providerFailureForBoundary(error, Boolean(signal)),
                startTime,
                capabilityId,
                providerId,
                caller,
                userId: runtimeOptions.metadata?.userId,
                metadata: runtimeOptions.metadata,
                promptTemplate,
                promptVariables,
                usageAdmission
              })
            throw error
          }
        }
        if (!localImageInput && (!payloadRecord || typeof payloadRecord.text !== 'string'))
          throw new Error('LOCAL_EMBEDDING_TEXT_REQUIRED')
        const startTime = Date.now()
        const providerId = 'local-embeddinggemma-2'
        try {
          // The image runtime owns cancellation cleanup; do not return before its snapshot is removed.
          const generated = localImageInput
            ? await getLocalEmbeddingRuntime().generateImage(localImageInput, signal)
            : await awaitIntelligenceBoundary(
                getLocalEmbeddingRuntime().generate(payloadRecord!.text as string, signal),
                signal
              )
          throwIfIntelligenceCancelled(signal)
          if (generated.modelKey !== LOCAL_EMBEDDING_MODEL_KEY)
            throw new Error('LOCAL_EMBEDDING_MODEL_MISMATCH')
          const result: IntelligenceInvokeResult<number[]> & { contentHash?: string } = {
            result: generated.vector,
            model: generated.modelKey,
            provider: IntelligenceProviderType.LOCAL,
            traceId: intelligenceAuditLogger.generateTraceId(),
            usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cost: 0 },
            latency: Date.now() - startTime,
            ...(generated.contentHash ? { contentHash: generated.contentHash } : {})
          }
          if (cacheKey !== null) this.setToCache(cacheKey, result)
          if (!outerGoverned)
            await this.writeSuccessAudit({
              result,
              startTime,
              capabilityId,
              providerId,
              caller,
              userId: runtimeOptions.metadata?.userId,
              metadata: runtimeOptions.metadata,
              promptTemplate,
              promptVariables,
              usageAdmission
            })
          // The capability discriminator above fixes the result to an embedding vector.
          const typedResult = result as IntelligenceInvokeResult<T>
          return typedResult
        } catch (error) {
          throwIfIntelligenceCancelled(signal)
          if (!outerGoverned)
            await this.writeFailureAudit({
              error: providerFailureForBoundary(error, Boolean(signal)),
              startTime,
              capabilityId,
              providerId,
              caller,
              userId: runtimeOptions.metadata?.userId,
              metadata: runtimeOptions.metadata,
              promptTemplate,
              promptVariables,
              usageAdmission
            })
          throw error
        }
      }

      const manager = ensureProviderManager()
      const availableProviders = this.resolveAvailableProviders(
        manager,
        capabilityId,
        capability.type,
        capability.supportedProviders,
        runtimeOptions,
        false
      )

      const strategyResult = await awaitIntelligenceBoundary(
        strategyManager.select({
          capabilityId,
          options: runtimeOptions,
          availableProviders
        }),
        signal
      )

      const provider = manager.get(strategyResult.selectedProvider.id)
      if (!provider) {
        throw new Error(`[Intelligence] Provider ${strategyResult.selectedProvider.id} not found`)
      }
      logInfo(`Selected provider ${strategyResult.selectedProvider.id} for ${capabilityId}`)

      const fallbackRuntimeOptions: HostIntelligenceInvokeOptions = {
        ...runtimeOptions,
        ...(runtimeOptions.modelPreference
          ? { modelPreference: [...runtimeOptions.modelPreference] }
          : {})
      }
      this.applyModelPreference(runtimeOptions, strategyResult.selectedProvider, capabilityId)
      // Only a chat takes an effort; every other capability type is planned nothing, so a
      // `reasoningEffort` riding a translate or OCR request never reaches a provider.
      const selectedReasoningPlan =
        capability.type === 'chat'
          ? planProviderReasoning(
              runtimeOptions,
              strategyResult.selectedProvider,
              runtimeOptions.modelPreference?.[0] || strategyResult.selectedProvider.defaultModel
            )
          : undefined

      const startTime = Date.now()

      try {
        throwIfIntelligenceCancelled(signal)
        const providerResult = await awaitIntelligenceBoundary(
          this.invokeByCapabilityType<T>(
            provider,
            capability.type,
            payload,
            withReasoningPlan(runtimeOptions, selectedReasoningPlan),
            promptTemplate,
            promptVariables
          ),
          signal
        )
        const result = withReasoningDecision(providerResult, selectedReasoningPlan)
        // Commit point: once this gate passes, cache/audit/result complete as one logical success.
        throwIfIntelligenceCancelled(signal)

        if (cacheKey !== null) {
          this.setToCache(cacheKey, result)
        }

        if (!outerGoverned) {
          await this.writeSuccessAudit({
            result,
            startTime,
            capabilityId,
            providerId: strategyResult.selectedProvider.id,
            caller,
            userId: runtimeOptions.metadata?.userId,
            metadata: {
              ...runtimeOptions.metadata,
              ...reasoningAuditMetadata(result.reasoningEffort)
            },
            promptTemplate,
            promptVariables,
            usageAdmission
          })
        }

        logInfo(
          `${capabilityId} success via ${result.provider} (${result.model}) latency=${result.latency}ms`
        )
        // Reset failure counter on success so the next failure gets full logging
        this.invokeFailureCounts.delete(capabilityId)
        return result
      } catch (error) {
        if (signal?.aborted) {
          throw new IntelligenceOperationCancelledError()
        }

        const fallback =
          hasExplicitProviderSelection(runtimeOptions) ||
          (capabilityId === 'audio.stt' && isNexusManagedProvider(strategyResult.selectedProvider))
            ? null
            : await this.tryFallbackProviders<T>({
                capabilityId,
                capabilityType: capability.type,
                payload,
                runtimeOptions: fallbackRuntimeOptions,
                manager,
                fallbackProviders: strategyResult.fallbackProviders,
                promptTemplate,
                promptVariables,
                selectedProvider: strategyResult.selectedProvider
              })
        // Fallback success has the same logical commit point as primary success.
        throwIfIntelligenceCancelled(signal)

        if (fallback) {
          const fallbackResult = fallback.result
          if (cacheKey !== null) {
            this.setToCache(cacheKey, fallbackResult)
          }
          if (!outerGoverned) {
            await this.writeSuccessAudit({
              result: fallbackResult,
              startTime,
              capabilityId,
              providerId: fallback.providerId,
              caller,
              userId: runtimeOptions.metadata?.userId,
              metadata: {
                ...runtimeOptions.metadata,
                ...reasoningAuditMetadata(fallbackResult.reasoningEffort)
              },
              promptTemplate,
              promptVariables,
              usageAdmission
            })
          }
          this.invokeFailureCounts.delete(capabilityId)
          return fallbackResult
        }

        // Failure accounting is deferred until fallback is exhausted so cancellation
        // cannot pollute failure counters or provider-failure logs.
        const failCount = (this.invokeFailureCounts.get(capabilityId) ?? 0) + 1
        this.invokeFailureCounts.set(capabilityId, failCount)
        const failureMessage = signal ? REDACTED_PROVIDER_FAILURE : toInvokeErrorMessage(error)
        if (isRecoverableVisionInputError(capabilityId, error)) {
          logInfo(`Invoke skipped for ${capabilityId}: ${failureMessage}`)
        } else if (failCount === 1 || failCount % 10 === 0) {
          logWarn(
            `Invoke failed for ${capabilityId}${failCount > 1 ? ` (${failCount} failures)` : ''}`,
            failureMessage
          )
        }

        if (!outerGoverned) {
          // Failure audit is the terminal commit point for an ordinary provider failure.
          throwIfIntelligenceCancelled(signal)
          await this.writeFailureAudit({
            error: providerFailureForBoundary(error, Boolean(signal)),
            startTime,
            capabilityId,
            providerId: strategyResult.selectedProvider.id,
            caller,
            userId: runtimeOptions.metadata?.userId,
            metadata: {
              ...runtimeOptions.metadata,
              ...reasoningAuditMetadata(selectedReasoningPlan?.decision)
            },
            promptTemplate,
            promptVariables,
            usageAdmission
          })
        }

        throw error
      }
    } finally {
      usageAdmission.release()
      disposeInvoke()
    }
  }

  async *stream<T = unknown>(
    capabilityId: string,
    payload: unknown,
    options: HostIntelligenceInvokeOptions = {}
  ): AsyncGenerator<IntelligenceStreamEvent<T>> {
    const signal = options.signal
    throwIfIntelligenceCancelled(signal)
    const outerGoverned = isOuterGovernedInvocation(options)
    capabilityId = this.normalizeCapabilityId(capabilityId)
    // An agent run is cancelled through the run itself (`streamAgentCapability`), not through a
    // provider call, so the provider-level cancellation allow-list does not apply to it.
    if (capabilityId !== 'agent.run') assertCancellableCapability(capabilityId, signal)
    const requestStartTime = Date.now()
    const payloadRecord =
      payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null
    const disposeStream = enterPerfContext('Intelligence.stream', {
      capabilityId,
      payloadType: typeof payload,
      messageCount: Array.isArray(payloadRecord?.messages)
        ? payloadRecord?.messages.length
        : undefined,
      caller: options.metadata?.caller
    })

    let consumerClosed = false
    /** The call's global request slot: freed when it is logged, or here when it ends unlogged. */
    let usageAdmission: UsageAdmission = NO_USAGE_ADMISSION
    try {
      const capability = intelligenceCapabilityRegistry.get(capabilityId)
      if (!capability) {
        throw new Error(`[Intelligence] Capability ${capabilityId} not found`)
      }
      if (capability.type === 'agent') {
        yield* this.streamAgentRun<T>(capabilityId, payload, options, capability, outerGoverned)
        return
      }
      if (capability.type !== 'chat') {
        throw new Error(`[Intelligence] Capability ${capabilityId} does not support streaming`)
      }

      const caller = resolveUsageCaller(options.metadata)
      // Streams have no result cache, so every one is metered: the global usage limit first, for
      // every call with or without a caller, then the per-caller quota.
      if (!outerGoverned && this.config.enableQuota) {
        usageAdmission = await this.admitGlobalUsage(capabilityId, signal)
      }
      if (!outerGoverned && this.config.enableQuota && caller) {
        const quotaCheck = await awaitIntelligenceBoundary(
          this.checkQuota(caller, 0, signal),
          signal
        )
        if (!quotaCheck.allowed) {
          throw new Error(`[Intelligence] Quota exceeded: ${quotaCheck.reason}`)
        }
      }

      const { runtimeOptions, promptTemplate, promptVariables } = this.prepareRuntimeOptions(
        capabilityId,
        { ...options, stream: true }
      )
      const manager = ensureProviderManager()
      const availableProviders = this.resolveAvailableProviders(
        manager,
        capabilityId,
        capability.type,
        capability.supportedProviders,
        runtimeOptions,
        true
      )
      const strategyResult = await awaitIntelligenceBoundary(
        strategyManager.select({
          capabilityId,
          options: runtimeOptions,
          availableProviders
        }),
        signal
      )
      const emptyUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
      /**
       * The attempt the terminal audit describes. `provider` is always the selected channel's
       * config id (R-A4): a chunk may report an upstream id (Nexus reports its own provider
       * record), which consumers still see on the events, but it is never what the ledger records.
       */
      let terminalAttempt: {
        provider: string
        model?: string
        traceId?: string
        usage: IntelligenceInvokeResult<unknown>['usage']
        latency?: number
        startedAt: number
      }
      let terminalAuditCommitted = false
      /**
       * The reasoning decision of the attempt the audit will describe. Beside `terminalAttempt`
       * rather than in it: that record is rebuilt on every chunk, and this one changes at most once,
       * when a routed backend reports its own decision.
       */
      let terminalReasoning: IntelligenceReasoningEffortDecision | undefined
      const beginTerminalAttempt = (providerConfig: IntelligenceProviderConfig): void => {
        terminalAttempt = {
          provider: providerConfig.id,
          model: providerConfig.defaultModel,
          usage: emptyUsage,
          startedAt: Date.now()
        }
        terminalReasoning = undefined
      }
      const writeStreamSuccessAudit = async (result: unknown): Promise<void> => {
        if (outerGoverned || terminalAuditCommitted) return
        terminalAuditCommitted = true
        try {
          await this.writeSuccessAudit({
            result: {
              result,
              provider: terminalAttempt.provider,
              model: terminalAttempt.model || 'unknown',
              traceId: terminalAttempt.traceId || intelligenceAuditLogger.generateTraceId(),
              usage: terminalAttempt.usage,
              latency: terminalAttempt.latency ?? Date.now() - terminalAttempt.startedAt
            },
            startTime: requestStartTime,
            capabilityId,
            providerId: terminalAttempt.provider,
            caller,
            userId: runtimeOptions.metadata?.userId,
            metadata: { ...runtimeOptions.metadata, ...reasoningAuditMetadata(terminalReasoning) },
            promptTemplate,
            promptVariables,
            usageAdmission
          })
        } catch {
          logWarn('Failed to prepare stream success audit')
        }
      }
      const writeStreamFailureAudit = async (): Promise<void> => {
        if (outerGoverned || terminalAuditCommitted) return
        terminalAuditCommitted = true
        try {
          await this.writeFailureAudit({
            error: new Error(REDACTED_PROVIDER_FAILURE),
            startTime: requestStartTime,
            capabilityId,
            providerId: terminalAttempt.provider,
            traceId: terminalAttempt.traceId,
            model: terminalAttempt.model,
            usage: terminalAttempt.usage,
            latency: terminalAttempt.latency ?? Date.now() - terminalAttempt.startedAt,
            caller,
            userId: runtimeOptions.metadata?.userId,
            metadata: { ...runtimeOptions.metadata, ...reasoningAuditMetadata(terminalReasoning) },
            promptTemplate,
            promptVariables,
            usageAdmission
          })
        } catch {
          logWarn('Failed to prepare stream failure audit')
        }
      }
      const streamFromProvider = async function* (
        sdk: TuffIntelligenceSDK,
        providerConfig: IntelligenceProviderConfig
      ): AsyncGenerator<IntelligenceStreamEvent<T>> {
        const provider = manager.get(providerConfig.id)
        if (!provider) {
          throw new Error(`[Intelligence] Provider ${providerConfig.id} not found`)
        }

        const providerRuntimeOptions: IntelligenceInvokeOptions = {
          ...runtimeOptions,
          metadata: { ...(runtimeOptions.metadata ?? {}) }
        }
        sdk.applyModelPreference(providerRuntimeOptions, providerConfig, capabilityId)
        let renderedTemplate = promptTemplate
        if (promptTemplate) {
          try {
            renderedTemplate = await renderPromptTemplate(promptTemplate, promptVariables)
          } catch (error) {
            logWarn('Failed to render prompt template, falling back to raw template', error)
          }
        }

        const chatPayload = payload as IntelligenceChatPayload
        // The model's effective binding (image gate, window gate, output cap) for this provider.
        const plannedChat = planChatModelRequest(
          {
            ...chatPayload,
            messages: sdk.applyPromptTemplate(chatPayload.messages ?? [], renderedTemplate)
          },
          providerRuntimeOptions,
          providerConfig
        )
        // A provider that sends tools on its own wire gets them as structured fields; every other
        // one gets the same tools and tool turns as the text protocol, and never sees the fields.
        const usesNativeTools =
          typeof provider.supportsNativeToolsFor === 'function'
            ? provider.supportsNativeToolsFor(providerRuntimeOptions)
            : Boolean(provider.supportsNativeTools)
        const nextPayload = usesNativeTools
          ? plannedChat.payload
          : foldToolsIntoPrompt(plannedChat.payload)
        const startTime = Date.now()
        const provisionalTraceId = intelligenceAuditLogger.generateTraceId()
        const configuredModel =
          providerRuntimeOptions.modelPreference?.[0] || providerConfig.defaultModel
        // Planned for this provider, not once per request: a fallback provider may take another
        // wire or none, and it has to be sent its own plan, not the one the first provider failed on.
        const reasoningPlan = planProviderReasoning(
          providerRuntimeOptions,
          providerConfig,
          configuredModel
        )
        let finalReasoning = reasoningPlan?.decision
        terminalReasoning = finalReasoning
        let finalTraceId = provisionalTraceId
        let finalProvider = providerConfig.id
        let finalModel = configuredModel
        let finalLatency: number | undefined
        let accumulated = ''
        // How much of `accumulated` the provider has committed. Deltas are provisional: a provider
        // whose agent retries a message rolls back to this mark, and `end.result` has to be the
        // surviving text rather than every attempt in a row.
        let committedLength = 0
        let finalUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
        terminalAttempt = {
          provider: providerConfig.id,
          model: finalModel,
          traceId: finalTraceId,
          usage: finalUsage,
          startedAt: startTime
        }

        yield {
          type: 'start',
          capabilityId,
          requestId:
            typeof providerRuntimeOptions.metadata?.requestId === 'string'
              ? providerRuntimeOptions.metadata.requestId
              : undefined,
          traceId: provisionalTraceId,
          provider: providerConfig.id,
          model: configuredModel,
          metadata: providerRuntimeOptions.metadata,
          ...(finalReasoning ? { reasoningEffort: finalReasoning } : {})
        }

        throwIfIntelligenceCancelled(signal)
        const providerStream = provider.chatStream(
          nextPayload,
          withReasoningPlan(plannedChat.options, reasoningPlan)
        )
        let providerStreamDone = false
        try {
          while (true) {
            throwIfIntelligenceCancelled(signal)
            const next = await awaitIntelligenceBoundary(providerStream.next(), signal)
            if (next.done) {
              providerStreamDone = true
              break
            }
            const chunk = next.value
            const chunkTraceId = chunk.traceId?.trim()
            const chunkProvider = chunk.provider?.trim()
            const chunkModel = chunk.model?.trim()
            if (chunkTraceId) finalTraceId = chunkTraceId
            if (chunkProvider) finalProvider = chunkProvider
            if (chunkModel) finalModel = chunkModel
            if (chunk.reasoningEffort) {
              finalReasoning = settleReasoningDecision(reasoningPlan, chunk.reasoningEffort)
              terminalReasoning = finalReasoning
            }
            if (
              typeof chunk.latency === 'number' &&
              Number.isFinite(chunk.latency) &&
              chunk.latency >= 0
            ) {
              finalLatency = chunk.latency
            }
            if (chunk.usage) finalUsage = chunk.usage
            terminalAttempt = {
              provider: providerConfig.id,
              model: finalModel,
              traceId: finalTraceId,
              usage: finalUsage,
              latency: finalLatency,
              startedAt: startTime
            }
            if (chunk.usage) {
              yield {
                type: 'usage',
                capabilityId,
                traceId: finalTraceId,
                usage: chunk.usage,
                provider: finalProvider,
                model: finalModel
              }
            }
            if (chunk.partEvent) {
              if (chunk.partEvent.kind === 'message-commit') committedLength = accumulated.length
              else if (chunk.partEvent.kind === 'text-reset') {
                accumulated = accumulated.slice(0, committedLength)
              }
              yield {
                type: 'part',
                capabilityId,
                traceId: finalTraceId,
                partEvent: chunk.partEvent,
                provider: finalProvider,
                model: finalModel
              }
            }
            if (chunk.delta) {
              accumulated += chunk.delta
              yield {
                type: 'delta',
                capabilityId,
                traceId: finalTraceId,
                delta: chunk.delta,
                content: accumulated,
                provider: finalProvider,
                model: finalModel
              }
            }
          }
        } finally {
          if (!providerStreamDone) {
            const closePromise = providerStream.return(undefined)
            if (signal?.aborted) void closePromise.catch(() => undefined)
            else await closePromise
          }
        }

        const latency = finalLatency ?? Date.now() - startTime
        terminalAttempt = {
          provider: providerConfig.id,
          model: finalModel,
          traceId: finalTraceId,
          usage: finalUsage,
          latency,
          startedAt: startTime
        }
        yield {
          type: 'end',
          capabilityId,
          traceId: finalTraceId,
          result: accumulated as T,
          content: accumulated,
          usage: finalUsage,
          provider: finalProvider,
          model: finalModel,
          metadata: {
            latency
          },
          // Carried again on `end`: a fallback provider's `start` is swallowed below, so the
          // decision the turn actually ran under is only reliably here.
          ...(finalReasoning ? { reasoningEffort: finalReasoning } : {})
        }
      }

      let streamStarted = false
      let selectedProviderEmittedDelta = false
      beginTerminalAttempt(strategyResult.selectedProvider)
      try {
        for await (const event of streamFromProvider(this, strategyResult.selectedProvider)) {
          streamStarted ||= event.type === 'start'
          selectedProviderEmittedDelta ||= event.type === 'delta'
          if (event.type === 'end') {
            throwIfIntelligenceCancelled(signal)
            await writeStreamSuccessAudit(event.result)
          }
          let consumerContinued = false
          try {
            yield event
            consumerContinued = true
          } finally {
            if (!consumerContinued) consumerClosed = true
          }
        }
      } catch (error) {
        if (consumerClosed) throw error
        if (signal?.aborted) throw new IntelligenceOperationCancelledError()
        if (
          selectedProviderEmittedDelta ||
          strategyResult.fallbackProviders.length === 0 ||
          hasExplicitProviderSelection(runtimeOptions)
        ) {
          await writeStreamFailureAudit()
          throw error
        }

        logWarn(
          `Stream failed before the first delta for ${capabilityId} via ${strategyResult.selectedProvider.id}, attempting fallback providers`,
          REDACTED_PROVIDER_FAILURE
        )

        let lastError: unknown = error
        let triedLocalCliStream = isLocalCliProvider(strategyResult.selectedProvider)
        for (const fallbackProvider of strategyResult.fallbackProviders) {
          if (isLocalCliProvider(fallbackProvider)) {
            if (triedLocalCliStream) {
              logInfo(
                `Skipping stream fallback provider ${fallbackProvider.id}: local CLI already attempted`
              )
              continue
            }
            triedLocalCliStream = true
          }
          let fallbackProviderEmittedDelta = false
          beginTerminalAttempt(fallbackProvider)
          try {
            for await (const event of streamFromProvider(this, fallbackProvider)) {
              if (event.type === 'start' && streamStarted) {
                continue
              }
              streamStarted ||= event.type === 'start'
              fallbackProviderEmittedDelta ||= event.type === 'delta'
              if (event.type === 'end') {
                throwIfIntelligenceCancelled(signal)
                await writeStreamSuccessAudit(event.result)
              }
              let consumerContinued = false
              try {
                yield event
                consumerContinued = true
              } finally {
                if (!consumerContinued) consumerClosed = true
              }
            }
            return
          } catch (fallbackError) {
            if (consumerClosed) throw fallbackError
            if (signal?.aborted) throw new IntelligenceOperationCancelledError()
            if (fallbackProviderEmittedDelta) {
              await writeStreamFailureAudit()
              throw fallbackError
            }
            lastError = fallbackError
            logWarn(
              `Stream fallback provider ${fallbackProvider.id} failed before the first delta: ${REDACTED_PROVIDER_FAILURE}`
            )
          }
        }

        await writeStreamFailureAudit()
        throw lastError
      }
    } finally {
      usageAdmission.release()
      disposeStream()
    }
  }

  /**
   * `stream('agent.run')`: governed like `invoke('agent.run')` - usage limit, caller quota, provider
   * routing, audit - and then handed to the autonomous runtime, which reports the run as it happens.
   * The events are the runtime's own (text, reasoning, tool calls); nothing is parsed out of model
   * text here.
   */
  private async *streamAgentRun<T>(
    capabilityId: string,
    payload: unknown,
    options: HostIntelligenceInvokeOptions,
    capability: { type: string; supportedProviders: Array<IntelligenceProviderConfig['type']> },
    outerGoverned: boolean
  ): AsyncGenerator<IntelligenceStreamEvent<T>> {
    const { signal } = options
    const startTime = Date.now()
    const caller = resolveUsageCaller(options.metadata)
    let usageAdmission: UsageAdmission = NO_USAGE_ADMISSION
    try {
      if (!outerGoverned && this.config.enableQuota) {
        usageAdmission = await this.admitGlobalUsage(capabilityId, signal)
      }
      if (!outerGoverned && this.config.enableQuota && caller) {
        const quotaCheck = await awaitIntelligenceBoundary(
          this.checkQuota(caller, 0, signal),
          signal
        )
        if (!quotaCheck.allowed) {
          throw new Error(`[Intelligence] Quota exceeded: ${quotaCheck.reason}`)
        }
      }

      const { runtimeOptions, promptTemplate, promptVariables } = this.prepareRuntimeOptions(
        capabilityId,
        options
      )
      const manager = ensureProviderManager()
      const availableProviders = this.resolveAvailableProviders(
        manager,
        capabilityId,
        capability.type,
        capability.supportedProviders,
        runtimeOptions,
        false
      )
      const { selectedProvider } = await awaitIntelligenceBoundary(
        strategyManager.select({ capabilityId, options: runtimeOptions, availableProviders }),
        signal
      )
      this.applyModelPreference(runtimeOptions, selectedProvider, capabilityId)

      const auditBase = {
        startTime,
        capabilityId,
        providerId: selectedProvider.id,
        caller,
        userId: runtimeOptions.metadata?.userId,
        metadata: runtimeOptions.metadata,
        promptTemplate,
        promptVariables,
        usageAdmission
      }
      let auditCommitted = false
      try {
        const events = ensureAutonomousRuntimeAdapter().streamAgentCapability(
          payload as IntelligenceAgentPayload,
          runtimeOptions
        )
        for await (const event of events) {
          if (event.type === 'end') {
            throwIfIntelligenceCancelled(signal)
            auditCommitted = true
            if (!outerGoverned) {
              await this.writeSuccessAudit({
                ...auditBase,
                result: {
                  result: event.result,
                  provider: event.provider ?? selectedProvider.id,
                  model: event.model ?? 'unknown',
                  traceId: event.traceId ?? intelligenceAuditLogger.generateTraceId(),
                  usage: event.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
                  latency: Date.now() - startTime
                }
              })
            }
          }
          // The runtime's events are typed for the agent result; `T` is the caller's name for it.
          const typed = event as unknown as IntelligenceStreamEvent<T>
          yield typed
        }
      } catch (error) {
        if (signal?.aborted) throw new IntelligenceOperationCancelledError()
        if (!auditCommitted && !outerGoverned) {
          auditCommitted = true
          await this.writeFailureAudit({
            ...auditBase,
            error: providerFailureForBoundary(error, Boolean(signal))
          })
        }
        throw error
      }
    } finally {
      usageAdmission.release()
    }
  }

  private normalizeCapabilityId(capabilityId: string): string {
    return toRuntimeCapabilityId(capabilityId) || capabilityId
  }

  private resolvePromptTemplateByBinding(
    capabilityId: string,
    metadataBinding?: IntelligencePromptBinding
  ): string | undefined {
    return resolveIntelligencePromptTemplate({
      capabilityId,
      capability: this.config.capabilities?.[capabilityId],
      promptRegistry: this.config.promptRegistry,
      promptBindings: this.config.promptBindings,
      metadataBinding
    })
  }

  private resolveCapabilityRouting(capabilityId: string) {
    const capabilityRouting = this.config.capabilities?.[capabilityId]
    const fallbackCapabilityId =
      capabilityId === 'search.semantic' || capabilityId === 'search.rerank'
        ? 'embedding.generate'
        : capabilityId === 'workflow.execute' || capabilityId === 'agent.run'
          ? 'text.chat'
          : undefined

    if (!fallbackCapabilityId) {
      return capabilityRouting
    }

    const hasEnabledCapabilityBinding = capabilityRouting?.providers?.some(
      (binding) => binding.enabled !== false
    )
    return hasEnabledCapabilityBinding
      ? capabilityRouting
      : (this.config.capabilities?.[fallbackCapabilityId] ?? capabilityRouting)
  }

  getBoundProviderIds(capabilityId: string): string[] {
    const capabilityRouting = this.resolveCapabilityRouting(capabilityId)
    return (
      capabilityRouting?.providers
        ?.filter((binding) => binding.enabled !== false)
        .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
        .map((binding) => binding.providerId) ?? []
    )
  }

  private prepareRuntimeOptions(
    capabilityId: string,
    options: HostIntelligenceInvokeOptions
  ): {
    runtimeOptions: HostIntelligenceInvokeOptions
    promptTemplate?: string
    promptVariables?: Record<string, unknown>
  } {
    // Caller options stop being trusted here: a plan only main may make is stripped, and an
    // unrecognised reasoning level is dropped before routing or the cache key reads either.
    const runtimeOptions: HostIntelligenceInvokeOptions = sanitizeReasoningRequest({ ...options })
    runtimeOptions.metadata = {
      ...(runtimeOptions.metadata ?? {}),
      capabilityId
    }

    const preferredProviderId =
      typeof runtimeOptions.preferredProviderId === 'string'
        ? runtimeOptions.preferredProviderId.trim()
        : ''
    if (preferredProviderId) {
      runtimeOptions.allowedProviderIds = [preferredProviderId]
    }

    const capabilityRouting = this.resolveCapabilityRouting(capabilityId)
    const configuredProviders =
      capabilityRouting?.providers
        ?.filter((binding) => binding.enabled !== false)
        .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
        .map((binding) => binding.providerId) ?? []

    if (
      (!runtimeOptions.allowedProviderIds || runtimeOptions.allowedProviderIds.length === 0) &&
      configuredProviders.length > 0
    ) {
      runtimeOptions.allowedProviderIds = configuredProviders
    }

    if (
      (!runtimeOptions.modelPreference || runtimeOptions.modelPreference.length === 0) &&
      capabilityRouting?.providers
    ) {
      const preferredModels = capabilityRouting.providers
        .filter(
          (binding) =>
            !runtimeOptions.allowedProviderIds ||
            runtimeOptions.allowedProviderIds.includes(binding.providerId)
        )
        .flatMap((binding) => binding.models ?? [])
        .filter((model): model is string => Boolean(model))
      if (preferredModels.length > 0) {
        runtimeOptions.modelPreference = preferredModels
      }
    }

    const metadataPromptBinding = options.metadata?.promptBinding as
      | IntelligencePromptBinding
      | undefined
    const promptTemplate =
      options.promptTemplate ??
      (options.metadata?.promptTemplate as string | undefined) ??
      this.resolvePromptTemplateByBinding(capabilityId, metadataPromptBinding)
    const promptVariables =
      options.promptVariables ??
      (options.metadata?.promptVariables as Record<string, unknown> | undefined)

    return {
      runtimeOptions,
      promptTemplate,
      promptVariables
    }
  }

  private resolveAvailableProviders(
    manager: IntelligenceProviderManagerAdapter,
    capabilityId: string,
    capabilityType: string,
    supportedProviderTypes: Array<IntelligenceProviderConfig['type']>,
    runtimeOptions: IntelligenceInvokeOptions,
    stream: boolean
  ): IntelligenceProviderConfig[] {
    if (!resolveCapabilityMethod(capabilityType, stream)) {
      throw new Error(`[Intelligence] Capability type ${capabilityType} not supported`)
    }

    const enabledProviders = manager.getEnabled()
    const typeFilteredProviders = enabledProviders.filter((provider) =>
      supportedProviderTypes.includes(provider.getConfig().type)
    )
    const explicitProviderSelection = hasExplicitProviderSelection(runtimeOptions)

    const accessFilteredProviders = typeFilteredProviders.filter((provider) => {
      if (!runtimeOptions.allowedProviderIds || runtimeOptions.allowedProviderIds.length === 0) {
        return true
      }
      return runtimeOptions.allowedProviderIds.includes(provider.getConfig().id)
    })

    const capabilityFilteredProviders = accessFilteredProviders.filter((provider) =>
      providerSupportsCapability(provider, capabilityId, capabilityType, stream)
    )

    if (capabilityFilteredProviders.length === 0 && accessFilteredProviders.length > 0) {
      throw new Error(
        `[Intelligence] No enabled providers for ${capabilityId}: capability not supported`
      )
    }

    const unavailableCredentialProviders = capabilityFilteredProviders
      .map((provider) => provider.getConfig())
      .filter((provider) => !hasUsableRuntimeCredential(provider))
      .map((provider) => provider.id)

    const capabilityRouting = this.resolveCapabilityRouting(capabilityId)
    const bindingPriorityMap: Record<string, number> = {}
    for (const binding of capabilityRouting?.providers ?? []) {
      if (typeof binding.priority === 'number') {
        bindingPriorityMap[binding.providerId] = binding.priority
      }
    }

    const availableProviders = capabilityFilteredProviders
      .map((provider) => {
        const config = provider.getConfig()
        const bindingPriority = bindingPriorityMap[config.id]
        if (bindingPriority !== undefined) {
          return {
            ...config,
            priority: bindingPriority
          }
        }
        return config
      })
      .filter((provider) => hasUsableRuntimeCredential(provider))

    if (!explicitProviderSelection && availableProviders.length > 0) {
      runtimeOptions.allowedProviderIds = availableProviders.map((provider) => provider.id)
    }

    if (availableProviders.length === 0) {
      if (unavailableCredentialProviders.length > 0) {
        throw new Error(
          `[Intelligence] No enabled providers for ${capabilityId}: missing API key for ${unavailableCredentialProviders.join(', ')}`
        )
      }
      throw new Error(`[Intelligence] No enabled providers for ${capabilityId}`)
    }

    return availableProviders
  }

  private applyModelPreference(
    runtimeOptions: IntelligenceInvokeOptions,
    selectedProvider: IntelligenceProviderConfig,
    capabilityId: string
  ): void {
    if (!runtimeOptions.modelPreference || runtimeOptions.modelPreference.length === 0) {
      return
    }

    const providerModels = new Set<string>()
    const { defaultModel, models } = selectedProvider
    if (defaultModel) providerModels.add(defaultModel)
    for (const binding of models ?? []) {
      providerModels.add(binding.id)
    }

    const capabilityModels =
      this.resolveCapabilityRouting(capabilityId)
        ?.providers?.filter(
          (binding) => binding.providerId === selectedProvider.id && binding.enabled !== false
        )
        .flatMap((binding) => binding.models ?? []) ?? []
    for (const model of capabilityModels) {
      if (model) providerModels.add(model)
    }

    if (providerModels.size === 0) {
      return
    }

    const filtered = runtimeOptions.modelPreference.filter((model) => providerModels.has(model))
    if (filtered.length === 0) {
      if (hasExplicitProviderSelection(runtimeOptions)) {
        throw new Error(
          `[Intelligence] Model unsupported by ${selectedProvider.id} for ${capabilityId}: ${runtimeOptions.modelPreference.join(', ')}`
        )
      }
      logWarn(
        `Model preference not supported by ${selectedProvider.id} for ${capabilityId}, fallback to provider default.`
      )
      runtimeOptions.modelPreference = undefined
      return
    }

    runtimeOptions.modelPreference = filtered
  }

  private applyPromptTemplate(
    messages: IntelligenceMessage[],
    template?: string
  ): IntelligenceMessage[] {
    if (!template) return messages
    const systemMsg: IntelligenceMessage = { role: 'system', content: template }
    const rest = messages ?? []
    return [systemMsg, ...rest]
  }

  private async invokeEmbeddingWithGovernance(
    embeddingProvider: {
      embedding: (
        payload: IntelligenceEmbeddingPayload,
        options: IntelligenceInvokeOptions
      ) => Promise<IntelligenceInvokeResult<number[]>>
    },
    payload: IntelligenceEmbeddingPayload,
    runtimeOptions: IntelligenceInvokeOptions
  ): Promise<IntelligenceInvokeResult<number[]>> {
    const rawText = normalizeEmbeddingText(payload.text)
    if (!rawText || !rawText.trim()) {
      throw new Error('[Intelligence] Embedding text is required')
    }

    const { chunks, truncated } = chunkText(rawText)
    const vectors: number[][] = []
    const weights: number[] = []
    let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
    let latency = 0
    let model = ''
    let traceId = ''
    let providerName = ''
    const modelPreference = runtimeOptions.modelPreference?.[0]
    const embeddingPayload =
      typeof payload.model === 'string' && payload.model.trim()
        ? payload
        : modelPreference
          ? { ...payload, model: modelPreference }
          : payload

    for (const chunk of chunks) {
      const res = await embeddingProvider.embedding(
        {
          ...embeddingPayload,
          text: chunk
        },
        runtimeOptions
      )

      vectors.push(res.result)
      weights.push(Math.max(1, chunk.length))
      usage = {
        promptTokens: usage.promptTokens + (res.usage?.promptTokens ?? 0),
        completionTokens: usage.completionTokens + (res.usage?.completionTokens ?? 0),
        totalTokens: usage.totalTokens + (res.usage?.totalTokens ?? 0)
      }
      latency += res.latency ?? 0
      if (!model) model = res.model
      if (!traceId) traceId = res.traceId
      if (!providerName) providerName = res.provider
    }

    const aggregated = averageEmbeddings(vectors, weights)

    return {
      result: aggregated,
      usage,
      model,
      latency,
      traceId: traceId
        ? `${traceId}-chunked-${chunks.length}${truncated ? '-truncated' : ''}`
        : intelligenceAuditLogger.generateTraceId(),
      provider: providerName
    }
  }

  private async invokeSemanticSearchWithEmbeddings(
    embeddingProvider: IntelligenceProviderAdapter,
    payload: IntelligenceSemanticSearchPayload,
    runtimeOptions: IntelligenceInvokeOptions
  ): Promise<IntelligenceInvokeResult<IntelligenceSemanticSearchResult>> {
    const query = typeof payload.query === 'string' ? payload.query.trim() : ''
    if (!query) {
      throw new Error('[Intelligence] Semantic search query is required')
    }

    const documents = Array.isArray(payload.documents) ? payload.documents : []
    if (documents.length === 0) {
      const providerConfig = embeddingProvider.getConfig()
      return {
        result: { results: [] },
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        model: runtimeOptions.modelPreference?.[0] ?? providerConfig.defaultModel ?? '',
        latency: 0,
        traceId: intelligenceAuditLogger.generateTraceId(),
        provider: providerConfig.id
      }
    }

    const startedAt = Date.now()
    const embeddingModel = runtimeOptions.modelPreference?.[0]
    const createEmbeddingPayload = (text: string): IntelligenceEmbeddingPayload => ({
      text,
      ...(embeddingModel ? { model: embeddingModel } : {})
    })
    const queryResult = await this.invokeEmbeddingWithGovernance(
      embeddingProvider,
      createEmbeddingPayload(query),
      runtimeOptions
    )
    const queryEmbedding = queryResult.result
    if (!isUsableEmbeddingVector(queryEmbedding)) {
      throw new Error('[Intelligence] Embedding provider returned an unusable query vector')
    }

    const usage = {
      promptTokens: queryResult.usage?.promptTokens ?? 0,
      completionTokens: queryResult.usage?.completionTokens ?? 0,
      totalTokens: queryResult.usage?.totalTokens ?? 0
    }
    const threshold = normalizeSemanticThreshold(payload.threshold)
    const ranked: Array<IntelligenceSemanticSearchResult['results'][number] & { index: number }> =
      []

    for (let index = 0; index < documents.length; index += 1) {
      const document = documents[index]
      if (!document || typeof document.id !== 'string' || typeof document.content !== 'string') {
        continue
      }

      let documentEmbedding = document.embedding
      if (!Array.isArray(documentEmbedding)) {
        const documentResult = await this.invokeEmbeddingWithGovernance(
          embeddingProvider,
          createEmbeddingPayload(document.content),
          runtimeOptions
        )
        documentEmbedding = documentResult.result
        usage.promptTokens += documentResult.usage?.promptTokens ?? 0
        usage.completionTokens += documentResult.usage?.completionTokens ?? 0
        usage.totalTokens += documentResult.usage?.totalTokens ?? 0
      }

      const score = calculateCosineSimilarity(queryEmbedding, documentEmbedding)
      if (score === null || score < threshold) {
        continue
      }

      ranked.push({
        id: document.id,
        content: document.content,
        score,
        ...(document.metadata ? { metadata: document.metadata } : {}),
        index
      })
    }

    ranked.sort((left, right) => right.score - left.score || left.index - right.index)

    return {
      result: {
        results: ranked
          .slice(0, normalizeSemanticTopK(payload.topK))
          .map(({ index: _index, ...result }) => result)
      },
      usage,
      model: queryResult.model,
      latency: Date.now() - startedAt,
      traceId: queryResult.traceId,
      provider: queryResult.provider
    }
  }

  private async invokeRerankWithEmbeddings(
    embeddingProvider: IntelligenceProviderAdapter,
    payload: IntelligenceRerankPayload,
    runtimeOptions: IntelligenceInvokeOptions
  ): Promise<IntelligenceInvokeResult<IntelligenceRerankResult>> {
    const query = typeof payload.query === 'string' ? payload.query.trim() : ''
    if (!query) {
      throw new Error('[Intelligence] Rerank query is required')
    }

    const documents = Array.isArray(payload.documents) ? payload.documents : []
    if (documents.length === 0) {
      const providerConfig = embeddingProvider.getConfig()
      return {
        result: { results: [] },
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        model: runtimeOptions.modelPreference?.[0] ?? providerConfig.defaultModel ?? '',
        latency: 0,
        traceId: intelligenceAuditLogger.generateTraceId(),
        provider: providerConfig.id
      }
    }

    const startedAt = Date.now()
    const embeddingModel = runtimeOptions.modelPreference?.[0]
    const createEmbeddingPayload = (text: string): IntelligenceEmbeddingPayload => ({
      text,
      ...(embeddingModel ? { model: embeddingModel } : {})
    })
    const queryResult = await this.invokeEmbeddingWithGovernance(
      embeddingProvider,
      createEmbeddingPayload(query),
      runtimeOptions
    )
    const queryEmbedding = queryResult.result
    if (!isUsableEmbeddingVector(queryEmbedding)) {
      throw new Error('[Intelligence] Embedding provider returned an unusable rerank query vector')
    }

    const usage = {
      promptTokens: queryResult.usage?.promptTokens ?? 0,
      completionTokens: queryResult.usage?.completionTokens ?? 0,
      totalTokens: queryResult.usage?.totalTokens ?? 0
    }
    const ranked: IntelligenceRerankResult['results'] = []

    for (let index = 0; index < documents.length; index += 1) {
      const document = documents[index]
      if (!document || typeof document.id !== 'string' || typeof document.content !== 'string') {
        continue
      }

      const documentResult = await this.invokeEmbeddingWithGovernance(
        embeddingProvider,
        createEmbeddingPayload(document.content),
        runtimeOptions
      )
      const similarity = calculateCosineSimilarity(queryEmbedding, documentResult.result)
      usage.promptTokens += documentResult.usage?.promptTokens ?? 0
      usage.completionTokens += documentResult.usage?.completionTokens ?? 0
      usage.totalTokens += documentResult.usage?.totalTokens ?? 0
      if (similarity === null) {
        continue
      }

      ranked.push({
        id: document.id,
        content: document.content,
        score: normalizeRerankScore(similarity),
        originalRank: index,
        ...(document.metadata ? { metadata: document.metadata } : {})
      })
    }

    ranked.sort((left, right) => right.score - left.score || left.originalRank - right.originalRank)

    return {
      result: { results: ranked.slice(0, normalizeSemanticTopK(payload.topK)) },
      usage,
      model: queryResult.model,
      latency: Date.now() - startedAt,
      traceId: queryResult.traceId,
      provider: queryResult.provider
    }
  }

  private async invokeRagQueryWithEmbeddings(
    provider: IntelligenceProviderAdapter,
    payload: IntelligenceRAGQueryPayload,
    runtimeOptions: IntelligenceInvokeOptions
  ): Promise<IntelligenceInvokeResult<IntelligenceRAGQueryResult>> {
    const query = typeof payload.query === 'string' ? payload.query.trim() : ''
    if (!query) {
      throw new Error('[Intelligence] RAG query is required')
    }
    if (!Array.isArray(payload.documents) || payload.documents.length === 0) {
      throw new Error('[Intelligence] RAG query requires caller-provided documents')
    }

    const startedAt = Date.now()
    const providerConfig = provider.getConfig()
    const { runtimeOptions: semanticRuntimeOptions } = this.prepareRuntimeOptions(
      'search.semantic',
      {
        ...runtimeOptions,
        preferredProviderId: providerConfig.id,
        allowedProviderIds: [providerConfig.id],
        modelPreference: undefined,
        metadata: { ...(runtimeOptions.metadata ?? {}) }
      }
    )
    this.applyModelPreference(semanticRuntimeOptions, providerConfig, 'search.semantic')
    const retrieval = await this.invokeSemanticSearchWithEmbeddings(
      provider,
      {
        query,
        documents: payload.documents,
        topK: payload.topK,
        threshold: payload.threshold
      },
      semanticRuntimeOptions
    )
    const sources = retrieval.result.results.map((result) => ({
      id: result.id,
      content: result.content,
      relevance: result.score,
      ...(result.metadata ? { metadata: result.metadata } : {})
    }))
    const confidence = Math.max(0, Math.min(1, sources[0]?.relevance ?? 0))

    if (sources.length === 0) {
      return {
        result: {
          answer: 'No relevant documents matched the query.',
          sources,
          confidence
        },
        usage: retrieval.usage,
        model: retrieval.model,
        latency: Date.now() - startedAt,
        traceId: retrieval.traceId,
        provider: retrieval.provider
      }
    }

    const context = sources
      .map(
        (source, index) => `Source ${index + 1} (${source.id}):\n${source.content.slice(0, 8_000)}`
      )
      .join('\n\n')
    const answer = await provider.chat(
      {
        messages: [
          {
            role: 'system',
            content:
              'Answer only from the retrieved document excerpts. If they are insufficient, say so plainly. Do not use outside knowledge.'
          },
          {
            role: 'user',
            content: `Question:\n${query}\n\nRetrieved documents:\n${context}`
          }
        ]
      },
      runtimeOptions
    )

    return {
      result: {
        answer: answer.result,
        sources,
        confidence
      },
      usage: {
        promptTokens: (retrieval.usage?.promptTokens ?? 0) + (answer.usage?.promptTokens ?? 0),
        completionTokens:
          (retrieval.usage?.completionTokens ?? 0) + (answer.usage?.completionTokens ?? 0),
        totalTokens: (retrieval.usage?.totalTokens ?? 0) + (answer.usage?.totalTokens ?? 0)
      },
      model: answer.model,
      latency: Date.now() - startedAt,
      traceId: answer.traceId,
      provider: answer.provider,
      reasoning: answer.reasoning
    }
  }

  private toTextPayload(value: unknown): string {
    if (typeof value === 'string') return value
    if (value === undefined || value === null) return ''
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }

  private async invokeAgentWithRuntime(
    provider: IntelligenceProviderAdapter,
    payload: IntelligenceAgentPayload,
    runtimeOptions: IntelligenceInvokeOptions
  ): Promise<IntelligenceInvokeResult<IntelligenceAgentResult>> {
    void provider

    const agentId =
      typeof runtimeOptions.metadata?.agentId === 'string'
        ? runtimeOptions.metadata.agentId
        : undefined

    if (agentId && agentManager.isInitialized()) {
      const taskInput = runtimeOptions.metadata?.agentInput ?? {
        goal: payload.task,
        task: payload.task
      }

      const task: AgentTask = {
        agentId,
        type: 'execute',
        input: taskInput,
        context: {
          sessionId:
            typeof runtimeOptions.metadata?.sessionId === 'string'
              ? runtimeOptions.metadata.sessionId
              : undefined,
          workingDirectory:
            typeof runtimeOptions.metadata?.workingDirectory === 'string'
              ? runtimeOptions.metadata.workingDirectory
              : undefined,
          metadata: runtimeOptions.metadata
        }
      }

      const start = Date.now()
      const result = await agentManager.executeTaskImmediate(task)
      if (result.success) {
        const text = this.toTextPayload(result.output)
        return {
          result: {
            result: text,
            steps: [{ thought: `Delegated to ${agentId}`, observation: text.slice(0, 500) }],
            toolCalls: [],
            iterations: 1
          },
          usage: {
            promptTokens: result.usage?.promptTokens ?? 0,
            completionTokens: result.usage?.completionTokens ?? 0,
            totalTokens: result.usage?.totalTokens ?? 0
          },
          model: 'tuffintelligence-agent-runtime',
          latency: Date.now() - start,
          traceId: result.taskId,
          provider: 'intelligence-runtime'
        }
      }
      throw new Error(result.error || `Agent ${agentId} execution failed`)
    }

    return ensureAutonomousRuntimeAdapter().executeAgentCapability(payload, runtimeOptions)
  }

  private async invokeWorkflowWithRuntime(
    provider: IntelligenceProviderAdapter,
    payload: unknown,
    runtimeOptions: IntelligenceInvokeOptions
  ): Promise<IntelligenceInvokeResult<PromptWorkflowExecution>> {
    void provider
    return ensureAutonomousRuntimeAdapter().executeWorkflowCapability(payload, runtimeOptions)
  }

  private async invokeByCapabilityType<T>(
    provider: IntelligenceProviderAdapter,
    capabilityType: string,
    payload: unknown,
    runtimeOptions: IntelligenceInvokeOptions,
    promptTemplate?: string,
    promptVariables?: Record<string, unknown>
  ): Promise<IntelligenceInvokeResult<T>> {
    switch (capabilityType) {
      case 'chat': {
        const chatPayload = payload as IntelligenceChatPayload
        let renderedTemplate = promptTemplate
        if (promptTemplate) {
          try {
            renderedTemplate = await renderPromptTemplate(promptTemplate, promptVariables)
          } catch (error) {
            logWarn('Failed to render prompt template, falling back to raw template', error)
          }
        }
        const promptAppliedMessages = this.applyPromptTemplate(
          chatPayload.messages ?? [],
          renderedTemplate
        )
        const planned = planChatModelRequest(
          { ...chatPayload, messages: promptAppliedMessages },
          runtimeOptions,
          provider.getConfig()
        )
        return (await provider.chat(
          planned.payload,
          planned.options
        )) as IntelligenceInvokeResult<T>
      }

      case 'embedding':
        return (await this.invokeEmbeddingWithGovernance(
          provider as {
            embedding: (
              p: IntelligenceEmbeddingPayload,
              o: IntelligenceInvokeOptions
            ) => Promise<IntelligenceInvokeResult<number[]>>
          },
          payload as IntelligenceEmbeddingPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'translate':
        return (await provider.translate(
          payload as IntelligenceTranslatePayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'summarize':
        return (await provider.summarize!(
          payload as IntelligenceSummarizePayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'rewrite':
        return (await provider.rewrite!(
          payload as IntelligenceRewritePayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'grammar-check':
        return (await provider.grammarCheck!(
          payload as IntelligenceGrammarCheckPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>

      case 'code-generate':
        return (await provider.codeGenerate!(
          payload as IntelligenceCodeGeneratePayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'code-explain':
        return (await provider.codeExplain!(
          payload as IntelligenceCodeExplainPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'code-review':
        return (await provider.codeReview!(
          payload as IntelligenceCodeReviewPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'code-refactor':
        return (await provider.codeRefactor!(
          payload as IntelligenceCodeRefactorPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'code-debug':
        return (await provider.codeDebug!(
          payload as IntelligenceCodeDebugPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>

      case 'intent-detect':
        return (await provider.intentDetect!(
          payload as IntelligenceIntentDetectPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'sentiment-analyze':
        return (await provider.sentimentAnalyze!(
          payload as IntelligenceSentimentAnalyzePayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'content-extract':
        return (await provider.contentExtract!(
          payload as IntelligenceContentExtractPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'keywords-extract':
        return (await provider.keywordsExtract!(
          payload as IntelligenceKeywordsExtractPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'classification':
        return (await provider.classification!(
          payload as IntelligenceClassificationPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>

      case 'vision':
      case 'vision-ocr':
        return (await provider.visionOcr(
          payload as IntelligenceVisionOcrPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'image-caption':
        return (await provider.imageCaption!(
          payload as IntelligenceImageCaptionPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'image-analyze':
        return (await provider.imageAnalyze!(
          payload as IntelligenceImageAnalyzePayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'image-translate-e2e':
        return (await provider.imageTranslateE2e!(
          payload as IntelligenceImageTranslateE2ePayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'image-generate':
        return (await provider.imageGenerate!(
          payload as IntelligenceImageGeneratePayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'image-edit':
        return (await provider.imageEdit!(
          payload as IntelligenceImageEditPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'tts':
        return (await provider.tts!(
          payload as IntelligenceTTSPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'stt':
        return (await provider.stt!(
          payload as IntelligenceSTTPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'audio-transcribe':
        return (await provider.audioTranscribe!(
          payload as IntelligenceAudioTranscribePayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>

      case 'rag-query':
        if (providerImplementsMethod(provider, { method: 'ragQuery', requiresOverride: true })) {
          return (await provider.ragQuery!(
            payload as IntelligenceRAGQueryPayload,
            runtimeOptions
          )) as IntelligenceInvokeResult<T>
        }
        return (await this.invokeRagQueryWithEmbeddings(
          provider,
          payload as IntelligenceRAGQueryPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'semantic-search':
        if (
          providerImplementsMethod(provider, { method: 'semanticSearch', requiresOverride: true })
        ) {
          return (await provider.semanticSearch!(
            payload as IntelligenceSemanticSearchPayload,
            runtimeOptions
          )) as IntelligenceInvokeResult<T>
        }
        return (await this.invokeSemanticSearchWithEmbeddings(
          provider,
          payload as IntelligenceSemanticSearchPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>
      case 'rerank':
        if (providerImplementsMethod(provider, { method: 'rerank', requiresOverride: true })) {
          return (await provider.rerank!(
            payload as IntelligenceRerankPayload,
            runtimeOptions
          )) as IntelligenceInvokeResult<T>
        }
        return (await this.invokeRerankWithEmbeddings(
          provider,
          payload as IntelligenceRerankPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>

      case 'workflow':
        return (await this.invokeWorkflowWithRuntime(
          provider,
          payload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>

      case 'agent':
        return (await this.invokeAgentWithRuntime(
          provider,
          payload as IntelligenceAgentPayload,
          runtimeOptions
        )) as IntelligenceInvokeResult<T>

      default:
        throw new Error(`[Intelligence] Capability type ${capabilityType} is unsupported`)
    }
  }

  private async invokeFallbackByCapabilityType<T>(
    provider: IntelligenceProviderAdapter,
    capabilityType: string,
    payload: unknown,
    runtimeOptions: IntelligenceInvokeOptions,
    promptTemplate?: string,
    promptVariables?: Record<string, unknown>
  ): Promise<IntelligenceInvokeResult<T> | null> {
    return this.invokeByCapabilityType(
      provider,
      capabilityType,
      payload,
      runtimeOptions,
      promptTemplate,
      promptVariables
    )
  }

  /**
   * Tries the fallback channels in order. On success also returns the config id of the channel
   * that answered: the audit row records that id (R-A4), not what the provider reports.
   */
  private async tryFallbackProviders<T>(params: {
    capabilityId: string
    capabilityType: string
    payload: unknown
    runtimeOptions: HostIntelligenceInvokeOptions
    manager: IntelligenceProviderManagerAdapter
    fallbackProviders: IntelligenceProviderConfig[]
    promptTemplate?: string
    promptVariables?: Record<string, unknown>
    selectedProvider?: IntelligenceProviderConfig
  }): Promise<{ result: IntelligenceInvokeResult<T>; providerId: string } | null> {
    const {
      capabilityId,
      capabilityType,
      payload,
      runtimeOptions,
      manager,
      fallbackProviders,
      promptTemplate,
      promptVariables,
      selectedProvider
    } = params

    if (fallbackProviders.length === 0) {
      return null
    }

    const signal = runtimeOptions.signal
    throwIfIntelligenceCancelled(signal)
    logWarn(`Attempting fallback providers for ${capabilityId}`)

    let triedLocalCli = selectedProvider ? isLocalCliProvider(selectedProvider) : false

    for (const fallbackConfig of fallbackProviders) {
      throwIfIntelligenceCancelled(signal)
      if (isLocalCliProvider(fallbackConfig)) {
        if (triedLocalCli) {
          logInfo(`Skipping fallback provider ${fallbackConfig.id}: local CLI already attempted`)
          continue
        }
        triedLocalCli = true
      }
      const fallbackProvider = manager.get(fallbackConfig.id)
      if (!fallbackProvider) continue

      try {
        const fallbackRuntimeOptions: HostIntelligenceInvokeOptions = {
          ...runtimeOptions,
          ...(runtimeOptions.modelPreference
            ? { modelPreference: [...runtimeOptions.modelPreference] }
            : {})
        }
        this.applyModelPreference(fallbackRuntimeOptions, fallbackConfig, capabilityId)
        // This provider's own plan: the one the failed provider got may name another wire.
        const fallbackReasoningPlan =
          capabilityType === 'chat'
            ? planProviderReasoning(
                fallbackRuntimeOptions,
                fallbackConfig,
                fallbackRuntimeOptions.modelPreference?.[0] || fallbackConfig.defaultModel
              )
            : undefined
        throwIfIntelligenceCancelled(signal)
        const result = await awaitIntelligenceBoundary(
          this.invokeFallbackByCapabilityType<T>(
            fallbackProvider,
            capabilityType,
            payload,
            withReasoningPlan(fallbackRuntimeOptions, fallbackReasoningPlan),
            promptTemplate,
            promptVariables
          ),
          signal
        )
        throwIfIntelligenceCancelled(signal)
        if (!result) continue

        logInfo(`Fallback successful with provider ${fallbackConfig.id}`)
        return {
          result: withReasoningDecision(result, fallbackReasoningPlan),
          providerId: fallbackConfig.id
        }
      } catch (fallbackError) {
        if (signal?.aborted) {
          throw new IntelligenceOperationCancelledError()
        }
        // The Nexus upload may already have reserved credits and dispatched its task.
        if (capabilityId === 'audio.stt' && isNexusManagedProvider(fallbackConfig)) {
          throw fallbackError
        }
        // Downgrade to warn with concise message to reduce log noise.
        // Full error details are captured in the audit log.
        const msg = signal
          ? REDACTED_PROVIDER_FAILURE
          : fallbackError instanceof Error
            ? fallbackError.message
            : String(fallbackError)
        logWarn(`Fallback provider ${fallbackConfig.id} failed: ${msg}`)
      }
    }

    return null
  }

  private getAuditMeta(
    promptTemplate?: string,
    _promptVariables?: Record<string, unknown>,
    metadata?: Record<string, unknown>
  ): { promptHash?: string; metadata?: Record<string, unknown> } {
    const auditMetadata = sanitizeIntelligenceAuditMetadata(metadata)
    return {
      ...(promptTemplate
        ? { promptHash: intelligenceAuditLogger.generatePromptHash(promptTemplate) }
        : {}),
      ...(auditMetadata ? { metadata: auditMetadata } : {})
    }
  }

  /**
   * Success audit. Written whether or not audit is on: `enableAudit` only decides whether the
   * detail row is kept; the call is always counted (R-A1). `provider` is the config id of the
   * channel that answered (`providerId`), never the id the provider reports about itself (R-A4).
   */
  private async writeSuccessAudit(params: {
    result: IntelligenceInvokeResult<unknown>
    startTime: number
    capabilityId: string
    providerId: string
    caller?: string
    userId?: string
    metadata?: Record<string, unknown>
    promptTemplate?: string
    promptVariables?: Record<string, unknown>
    /** Handed over to the logged entry (`logAudit`). */
    usageAdmission?: UsageAdmission
  }): Promise<void> {
    const {
      result,
      startTime,
      capabilityId,
      providerId,
      caller,
      userId,
      metadata,
      promptTemplate,
      promptVariables,
      usageAdmission
    } = params
    const auditMeta = this.getAuditMeta(promptTemplate, promptVariables, metadata)

    await this.logAudit(
      {
        traceId: result.traceId,
        timestamp: startTime,
        capabilityId,
        provider: providerId,
        model: result.model,
        usage: result.usage,
        latency: result.latency,
        success: true,
        caller,
        userId,
        ...auditMeta
      },
      usageAdmission
    )
  }

  /** Failure audit; counted whether or not audit is on, like `writeSuccessAudit`. */
  private async writeFailureAudit(params: {
    error: unknown
    startTime: number
    capabilityId: string
    providerId: string
    traceId?: string
    model?: string
    usage?: IntelligenceInvokeResult<unknown>['usage']
    latency?: number
    caller?: string
    userId?: string
    metadata?: Record<string, unknown>
    promptTemplate?: string
    promptVariables?: Record<string, unknown>
    /** Handed over to the logged entry (`logAudit`). */
    usageAdmission?: UsageAdmission
  }): Promise<void> {
    const {
      error,
      startTime,
      capabilityId,
      providerId,
      traceId,
      model,
      usage,
      latency,
      caller,
      userId,
      metadata,
      promptTemplate,
      promptVariables,
      usageAdmission
    } = params
    const auditMeta = this.getAuditMeta(promptTemplate, promptVariables, metadata)
    const candidateCode =
      typeof error === 'object' && error !== null && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined
    const errorCode =
      typeof candidateCode === 'string' && /^[A-Za-z][A-Za-z0-9_:-]{0,63}$/.test(candidateCode)
        ? candidateCode
        : 'INTELLIGENCE_PROVIDER_FAILED'

    await this.logAudit(
      {
        traceId: traceId || intelligenceAuditLogger.generateTraceId(),
        timestamp: startTime,
        capabilityId,
        provider: providerId,
        model: model || 'unknown',
        usage: usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        latency: latency ?? Date.now() - startTime,
        success: false,
        error: errorCode,
        caller,
        userId,
        ...auditMeta
      },
      usageAdmission
    )
  }

  async *invokeStream(
    capabilityId: string,
    payload: unknown,
    options: IntelligenceInvokeOptions = {}
  ): AsyncGenerator<IntelligenceStreamChunk> {
    capabilityId = this.normalizeCapabilityId(capabilityId)
    const capability = intelligenceCapabilityRegistry.get(capabilityId)
    if (!capability) {
      throw new Error(`[Intelligence] Capability ${capabilityId} not found`)
    }

    const runtimeOptions: IntelligenceInvokeOptions = sanitizeReasoningRequest({
      ...options,
      stream: true
    })
    const capabilityRouting = this.config.capabilities?.[capabilityId]
    const configuredProviders =
      capabilityRouting?.providers
        ?.filter((binding) => binding.enabled !== false)
        .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
        .map((binding) => binding.providerId) ?? []

    if (
      (!runtimeOptions.allowedProviderIds || runtimeOptions.allowedProviderIds.length === 0) &&
      configuredProviders.length > 0
    ) {
      runtimeOptions.allowedProviderIds = configuredProviders
    }

    if (
      (!runtimeOptions.modelPreference || runtimeOptions.modelPreference.length === 0) &&
      capabilityRouting?.providers
    ) {
      const preferredModels = capabilityRouting.providers
        .filter(
          (binding) =>
            !runtimeOptions.allowedProviderIds ||
            runtimeOptions.allowedProviderIds.includes(binding.providerId)
        )
        .flatMap((binding) => binding.models ?? [])
        .filter((model): model is string => Boolean(model))
      if (preferredModels.length > 0) {
        runtimeOptions.modelPreference = preferredModels
      }
    }

    if (capability.type !== 'chat') {
      throw new Error('[Intelligence] Stream is only supported for chat capability')
    }

    const manager = ensureProviderManager()
    const availableProviders = this.resolveAvailableProviders(
      manager,
      capabilityId,
      capability.type,
      capability.supportedProviders,
      runtimeOptions,
      true
    )

    const strategyResult = await strategyManager.select({
      capabilityId,
      options: runtimeOptions,
      availableProviders
    })

    const provider = manager.get(strategyResult.selectedProvider.id)
    if (!provider) {
      throw new Error(`[Intelligence] Provider ${strategyResult.selectedProvider.id} not found`)
    }

    const planned = planChatModelRequest(
      payload as IntelligenceChatPayload,
      runtimeOptions,
      strategyResult.selectedProvider
    )
    yield* provider.chatStream(
      planned.payload,
      withReasoningPlan(
        planned.options,
        planProviderReasoning(
          runtimeOptions,
          strategyResult.selectedProvider,
          runtimeOptions.modelPreference?.[0] || strategyResult.selectedProvider.defaultModel
        )
      )
    )
  }

  private getCacheKey(
    capabilityId: string,
    payload: unknown,
    options: HostIntelligenceInvokeOptions
  ): string {
    const { signal: _signal, ...cacheOptions } = options
    return `${capabilityId}:${JSON.stringify(payload)}:${JSON.stringify(cacheOptions)}`
  }

  private getFromCache<T>(key: string): IntelligenceInvokeResult<T> | null {
    const cached = this.cache.get(key)
    if (!cached) return null

    const expiration = this.config.cacheExpiration || 1800
    if (Date.now() - cached.timestamp > expiration * 1000) {
      this.cache.delete(key)
      return null
    }

    return cached.result as IntelligenceInvokeResult<T>
  }

  private setToCache(key: string, result: IntelligenceInvokeResult<unknown>): void {
    this.cache.set(key, {
      result,
      timestamp: Date.now()
    })
  }

  async recordRuntimeAudit(log: IntelligenceAuditLogEntry): Promise<void> {
    await this.logAudit(log)
  }

  /** Whether calls keep a detail row in `intelligence_audit_logs`; counting is unconditional. */
  isAuditEnabled(): boolean {
    return Boolean(this.config.enableAudit)
  }

  /**
   * Decides whether a single invocation should append a detail row into
   * `intelligence_audit_logs`. High-frequency background file embedding calls
   * still emit count-only ledger updates (`detail: false`), preventing hundreds
   * of thousands of redundant rows while preserving usage accounting.
   */
  shouldPersistAuditDetail(
    log: Pick<IntelligenceAuditLogEntry, 'capabilityId' | 'caller'>
  ): boolean {
    return shouldPersistAuditDetail(this.isAuditEnabled(), log)
  }

  private async logAudit(
    log: IntelligenceAuditLogEntry,
    usageAdmission?: UsageAdmission
  ): Promise<void> {
    try {
      const logged = intelligenceAuditLogger.log(log, {
        detail: this.shouldPersistAuditDetail(log)
      })
      // `log()` adds the entry to the pending global usage before it returns, so freeing the
      // request slot in the same synchronous run hands the call from "in flight" to "logged" with
      // no moment where a limit check sees it twice or not at all.
      usageAdmission?.release()
      await logged
    } catch {
      logWarn(`Failed to log audit entry: ${REDACTED_AUDIT_FAILURE}`)
    } finally {
      usageAdmission?.release()
    }
  }

  /**
   * The global usage limit (usage-limits task C3) for one metered call, with or without a caller.
   * Resolves to the request slot the call holds until `logAudit` hands it over or the call ends
   * unlogged (the `finally` of `invoke` / `stream`). Refusals keep their `USAGE_LIMIT_REACHED`
   * error; a limit whose usage cannot be read fails closed as `QUOTA_CHECK_UNAVAILABLE`.
   */
  private async admitGlobalUsage(
    capabilityId: string,
    signal?: AbortSignal
  ): Promise<UsageAdmission> {
    throwIfIntelligenceCancelled(signal)
    const pending = usageLimitGate.admit({ capabilityId, signal })
    let admission: UsageAdmission
    try {
      admission = await awaitIntelligenceBoundary(pending, signal)
    } catch (error) {
      // An abort can win the race against a slot the gate grants afterwards: free that slot too.
      void pending.then(
        (late) => late.release(),
        () => undefined
      )
      if (signal?.aborted) throw new IntelligenceOperationCancelledError()
      if (isUsageLimitError(error)) throw error
      if (signal) {
        logWarn(`Failed to check usage limits: ${REDACTED_QUOTA_FAILURE}`)
      } else {
        logError('Failed to check usage limits:', error)
      }
      throw Object.assign(
        toNormalizedIntelligenceError(
          Object.assign(new Error('Quota verification is unavailable.'), {
            code: 'QUOTA_CHECK_UNAVAILABLE'
          })
        ),
        signal ? {} : { cause: error }
      )
    }
    if (signal?.aborted) {
      admission.release()
      throw new IntelligenceOperationCancelledError()
    }
    return admission
  }

  /**
   * Check quota before invoking a capability
   */
  async checkQuota(
    caller?: string,
    estimatedTokens: number = 0,
    signal?: AbortSignal
  ): Promise<{ allowed: boolean; reason?: string }> {
    throwIfIntelligenceCancelled(signal)
    if (!this.config.enableQuota || !caller) {
      return { allowed: true }
    }

    try {
      const result = await intelligenceQuotaManager.checkQuota(caller, 'plugin', estimatedTokens)
      throwIfIntelligenceCancelled(signal)
      return { allowed: result.allowed, reason: result.reason }
    } catch (error) {
      if (signal?.aborted) throw new IntelligenceOperationCancelledError()
      if (signal) {
        logWarn(`Failed to check quota: ${REDACTED_QUOTA_FAILURE}`)
        throw Object.assign(
          toNormalizedIntelligenceError(
            Object.assign(new Error('Quota verification is unavailable.'), {
              code: 'QUOTA_CHECK_UNAVAILABLE'
            })
          )
        )
      }
      logError('Failed to check quota:', error)
      throw Object.assign(
        toNormalizedIntelligenceError(
          Object.assign(new Error('Quota verification is unavailable.'), {
            code: 'QUOTA_CHECK_UNAVAILABLE'
          })
        ),
        { cause: error }
      )
    }
  }

  /**
   * Get recent audit logs (from memory cache)
   */
  getRecentAuditLogs(limit: number = 100): IntelligenceAuditLogEntry[] {
    return intelligenceAuditLogger.getRecentLogs(limit)
  }

  /**
   * Query audit logs from database
   */
  async queryAuditLogs(
    options: {
      caller?: string
      capabilityId?: string
      startTime?: number
      endTime?: number
      limit?: number
    } = {}
  ): Promise<IntelligenceAuditLogEntry[]> {
    return intelligenceAuditLogger.queryLogs(options)
  }

  /**
   * Get usage statistics for today
   */
  async getTodayStats(callerId?: string) {
    return intelligenceAuditLogger.getTodayStats(callerId)
  }

  /**
   * Get usage statistics for this month
   */
  async getMonthStats(callerId?: string) {
    return intelligenceAuditLogger.getMonthStats(callerId)
  }

  /**
   * Get usage statistics for a period
   */
  async getUsageStats(
    callerId: string,
    periodType: 'day' | 'month',
    startPeriod?: string,
    endPeriod?: string
  ) {
    return intelligenceAuditLogger.getUsageStats(callerId, periodType, startPeriod, endPeriod)
  }

  clearCache(): void {
    this.cache.clear()
    logInfo('Cache cleared')
  }

  /**
   * Export audit logs to CSV format
   */
  exportLogsToCSV(logs: IntelligenceAuditLogEntry[]): string {
    const headers = [
      'Trace ID',
      'Timestamp',
      'Capability',
      'Provider',
      'Model',
      'Caller',
      'Prompt Tokens',
      'Completion Tokens',
      'Total Tokens',
      'Estimated Cost',
      'Latency (ms)',
      'Success',
      'Error'
    ]

    const rows = logs.map((log) => [
      log.traceId,
      new Date(log.timestamp).toISOString(),
      log.capabilityId,
      log.provider,
      log.model,
      log.caller || '',
      log.usage.promptTokens,
      log.usage.completionTokens,
      log.usage.totalTokens,
      log.estimatedCost?.toFixed(6) || '',
      log.latency,
      log.success ? 'Yes' : 'No',
      log.error || ''
    ])

    return [
      headers.join(','),
      ...rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    ].join('\n')
  }

  /**
   * Export audit logs to JSON format
   */
  exportLogsToJSON(logs: IntelligenceAuditLogEntry[]): string {
    return JSON.stringify(logs, null, 2)
  }

  /**
   * Cleanup old audit logs (retention policy)
   */
  async cleanupOldLogs(retentionDays: number = 30): Promise<number> {
    return intelligenceAuditLogger.cleanupOldLogs(retentionDays)
  }

  text = {
    chat: (payload: IntelligenceChatPayload, options?: HostIntelligenceInvokeOptions) =>
      this.invoke<string>('text.chat', payload, options),

    chatStream: (payload: IntelligenceChatPayload, options?: IntelligenceInvokeOptions) =>
      this.invokeStream('text.chat', payload, options),

    translate: (payload: IntelligenceTranslatePayload, options?: HostIntelligenceInvokeOptions) =>
      this.invoke<string>('text.translate', payload, options),

    summarize: (payload: IntelligenceSummarizePayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<string>('text.summarize', payload, options),

    rewrite: (payload: IntelligenceRewritePayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<string>('text.rewrite', payload, options),

    grammar: (payload: IntelligenceGrammarCheckPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceGrammarCheckResult>('text.grammar', payload, options),

    grammarCheck: (payload: IntelligenceGrammarCheckPayload, options?: IntelligenceInvokeOptions) =>
      this.text.grammar(payload, options),

    classify: (payload: IntelligenceClassificationPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceClassificationResult>('text.classify', payload, options)
  }

  embedding = {
    generate: (payload: IntelligenceEmbeddingPayload, options?: HostIntelligenceInvokeOptions) =>
      this.invoke<number[]>('embedding.generate', payload, options),

    generateBatch: async (
      payload: { texts: string[]; model?: string },
      options?: HostIntelligenceInvokeOptions
    ): Promise<IntelligenceInvokeResult<number[][]>> => {
      const texts = Array.isArray(payload?.texts) ? payload.texts : []
      if (texts.length === 0) {
        return {
          result: [],
          model: payload?.model || LOCAL_EMBEDDING_MODEL_KEY,
          provider: IntelligenceProviderType.LOCAL,
          traceId: intelligenceAuditLogger.generateTraceId(),
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cost: 0 },
          latency: 0
        }
      }
      if (
        options?.metadata?.localEmbeddingRuntime === 'llama.cpp' ||
        options?.metadata?.localEmbeddingRuntime === true
      ) {
        const markerPayload: IntelligenceEmbeddingPayload = {
          text: texts[0] ?? '',
          ...(payload.model ? { model: payload.model } : {})
        }
        localBatchInputs.set(markerPayload, texts)
        try {
          return await this.invoke<number[][]>('embedding.generate', markerPayload, {
            ...options,
            metadata: { ...options?.metadata, localEmbeddingRuntime: 'llama.cpp' }
          })
        } finally {
          localBatchInputs.delete(markerPayload)
        }
      }

      const startTime = Date.now()
      const settled = await Promise.all(
        texts.map((text) =>
          this.invoke<number[]>(
            'embedding.generate',
            { text, ...(payload.model ? { model: payload.model } : {}) },
            options
          )
        )
      )
      const first = settled[0]!
      return {
        result: settled.map((item) => item.result),
        model: first.model,
        provider: first.provider,
        traceId: first.traceId,
        usage: settled.reduce(
          (acc, item) => ({
            promptTokens: acc.promptTokens + (item.usage?.promptTokens ?? 0),
            completionTokens: acc.completionTokens + (item.usage?.completionTokens ?? 0),
            totalTokens: acc.totalTokens + (item.usage?.totalTokens ?? 0),
            cost: (acc.cost ?? 0) + (item.usage?.cost ?? 0)
          }),
          { promptTokens: 0, completionTokens: 0, totalTokens: 0, cost: 0 }
        ),
        latency: Date.now() - startTime
      }
    },

    /** Main-process indexer seam: no renderer/plugin counterpart and no cloud fallback. */
    generateLocalImage: async (
      input: LocalEmbeddingImageInput,
      options?: HostIntelligenceInvokeOptions
    ): Promise<IntelligenceInvokeResult<number[]> & { contentHash?: string }> => {
      const payload: IntelligenceEmbeddingPayload = { text: '' }
      localImageInputs.set(payload, { path: input.path, mtime: input.mtime, size: input.size })
      try {
        return await this.invoke<number[]>('embedding.generate', payload, {
          ...options,
          metadata: { ...options?.metadata, localEmbeddingRuntime: 'llama.cpp' }
        })
      } finally {
        localImageInputs.delete(payload)
      }
    }
  }

  code = {
    generate: (payload: IntelligenceCodeGeneratePayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceCodeGenerateResult>('code.generate', payload, options),

    explain: (payload: IntelligenceCodeExplainPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceCodeExplainResult>('code.explain', payload, options),

    review: (payload: IntelligenceCodeReviewPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceCodeReviewResult>('code.review', payload, options),

    refactor: (payload: IntelligenceCodeRefactorPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceCodeRefactorResult>('code.refactor', payload, options),

    debug: (payload: IntelligenceCodeDebugPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceCodeDebugResult>('code.debug', payload, options)
  }

  intent = {
    detect: (payload: IntelligenceIntentDetectPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceIntentDetectResult>('intent.detect', payload, options)
  }

  sentiment = {
    analyze: (payload: IntelligenceSentimentAnalyzePayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceSentimentAnalyzeResult>('sentiment.analyze', payload, options)
  }

  content = {
    extract: (payload: IntelligenceContentExtractPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceContentExtractResult>('content.extract', payload, options)
  }

  keywords = {
    extract: (payload: IntelligenceKeywordsExtractPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceKeywordsExtractResult>('keywords.extract', payload, options)
  }

  analysis = {
    detectIntent: (payload: IntelligenceIntentDetectPayload, options?: IntelligenceInvokeOptions) =>
      this.intent.detect(payload, options),

    analyzeSentiment: (
      payload: IntelligenceSentimentAnalyzePayload,
      options?: IntelligenceInvokeOptions
    ) => this.sentiment.analyze(payload, options),

    extractContent: (
      payload: IntelligenceContentExtractPayload,
      options?: IntelligenceInvokeOptions
    ) => this.content.extract(payload, options),

    extractKeywords: (
      payload: IntelligenceKeywordsExtractPayload,
      options?: IntelligenceInvokeOptions
    ) => this.keywords.extract(payload, options),

    classify: (payload: IntelligenceClassificationPayload, options?: IntelligenceInvokeOptions) =>
      this.text.classify(payload, options)
  }

  vision = {
    ocr: (payload: IntelligenceVisionOcrPayload, options?: HostIntelligenceInvokeOptions) =>
      this.invoke<IntelligenceVisionOcrResult>('vision.ocr', payload, options),

    caption: (payload: IntelligenceImageCaptionPayload, options?: IntelligenceInvokeOptions) =>
      this.image.caption(payload, options),

    analyze: (payload: IntelligenceImageAnalyzePayload, options?: IntelligenceInvokeOptions) =>
      this.image.analyze(payload, options),

    generate: (payload: IntelligenceImageGeneratePayload, options?: IntelligenceInvokeOptions) =>
      this.image.generate(payload, options)
  }

  image = {
    caption: (payload: IntelligenceImageCaptionPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceImageCaptionResult>('image.caption', payload, options),

    analyze: (payload: IntelligenceImageAnalyzePayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceImageAnalyzeResult>('image.analyze', payload, options),

    generate: (payload: IntelligenceImageGeneratePayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceImageGenerateResult>('image.generate', payload, options),

    translateE2e: (
      payload: IntelligenceImageTranslateE2ePayload,
      options?: IntelligenceInvokeOptions
    ) => this.invoke<IntelligenceImageTranslateE2eResult>('image.translate.e2e', payload, options),

    translateOcrFallback: (
      payload: OcrTranslateFallbackPayload,
      options?: Omit<OcrTranslateFallbackOptions, 'sdk'>
    ) =>
      translateImageWithOcrFallback(payload, {
        ...options,
        sdk: this,
        listBoundProvidersForCapability:
          options?.listBoundProvidersForCapability ??
          ((capabilityId) => this.getBoundProviderIds(capabilityId)),
        listEnabledProvidersForCapability:
          options?.listEnabledProvidersForCapability ??
          ((capabilityId) => {
            try {
              const manager = ensureProviderManager()
              const capability = intelligenceCapabilityRegistry.get(capabilityId)
              return manager
                .getEnabled()
                .filter((provider) => {
                  const config = provider.getConfig()
                  if (!hasUsableRuntimeCredential(config)) return false
                  if (!capability) {
                    return !config.capabilities || config.capabilities.includes(capabilityId)
                  }
                  return (
                    capability.supportedProviders.includes(config.type) &&
                    providerSupportsCapability(provider, capabilityId, capability.type, false)
                  )
                })
                .map((provider) => provider.getConfig().id)
            } catch {
              return []
            }
          })
      }),

    edit: (payload: IntelligenceImageEditPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceImageEditResult>('image.edit', payload, options)
  }

  audio = {
    tts: (payload: IntelligenceTTSPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceTTSResult>('audio.tts', payload, options),

    stt: (payload: IntelligenceSTTPayload, options?: HostIntelligenceInvokeOptions) =>
      this.invoke<IntelligenceSTTResult>('audio.stt', payload, options),

    transcribe: (
      payload: IntelligenceAudioTranscribePayload,
      options?: IntelligenceInvokeOptions
    ) => this.invoke<IntelligenceAudioTranscribeResult>('audio.transcribe', payload, options)
  }

  rag = {
    query: (payload: IntelligenceRAGQueryPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceRAGQueryResult>('rag.query', payload, options),

    semanticSearch: (
      payload: IntelligenceSemanticSearchPayload,
      options?: IntelligenceInvokeOptions
    ) => this.search.semantic(payload, options),

    rerank: (payload: IntelligenceRerankPayload, options?: IntelligenceInvokeOptions) =>
      this.search.rerank(payload, options)
  }

  search = {
    semantic: (payload: IntelligenceSemanticSearchPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceSemanticSearchResult>('search.semantic', payload, options),

    rerank: (payload: IntelligenceRerankPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceRerankResult>('search.rerank', payload, options)
  }

  workflow = {
    execute: (payload: unknown, options?: IntelligenceInvokeOptions) =>
      this.invoke<PromptWorkflowExecution>('workflow.execute', payload, options)
  }

  agent = {
    run: (payload: IntelligenceAgentPayload, options?: IntelligenceInvokeOptions) =>
      this.invoke<IntelligenceAgentResult>('agent.run', payload, options)
  }

  /**
   * Test a provider connection
   * @param providerConfig - Provider configuration to test
   * @returns Test result with success status, message, and latency
   */
  async testProvider(providerConfig: IntelligenceProviderConfig): Promise<{
    success: boolean
    message: string
    code?: string
    latency?: number
    timestamp: number
  }> {
    const startTime = Date.now()
    const timestamp = Date.now()

    try {
      // Validate provider configuration
      if (!providerConfig.enabled) {
        return {
          success: false,
          message: 'Provider is disabled',
          code: 'PROVIDER_DISABLED',
          timestamp
        }
      }

      if (!providerConfig.apiKey && providerConfig.type !== 'local') {
        return {
          success: false,
          message: 'API key is required',
          code: 'PROVIDER_API_KEY_REQUIRED',
          timestamp
        }
      }

      // Create a temporary provider instance for testing. Model selection is intentionally
      // dynamic: public provider defaults do not carry a hard-coded model catalog anymore.
      const manager = ensureProviderManager()
      const provider = manager.createProviderInstance(providerConfig)

      // Use a simple test payload
      const testPayload: IntelligenceChatPayload = {
        messages: [
          {
            role: 'user',
            content: 'Hello'
          }
        ],
        maxTokens: 10
      }

      const timeout = providerConfig.timeout || 30000

      if (providerConfig.type === IntelligenceProviderType.LOCAL) {
        const models = await fetchProviderModels(providerConfig, {
          allowStoredFallback: false,
          skipCooldownCheck: true
        })
        const latency = Date.now() - startTime
        return {
          success: true,
          message: `Connection successful. Models: ${models.length}`,
          latency,
          timestamp
        }
      }
      const configuredModel = providerConfig.defaultModel || providerConfig.models?.[0]?.id
      const availableModels = configuredModel
        ? [configuredModel]
        : await fetchProviderModels(providerConfig, {
            allowStoredFallback: false,
            skipCooldownCheck: true
          })
      const testModel = availableModels.find((model) => typeof model === 'string' && model.trim())
      if (!testModel) {
        return {
          success: false,
          message: 'No model configured; fetch or add a model first',
          code: 'PROVIDER_MODEL_NOT_CONFIGURED',
          latency: Date.now() - startTime,
          timestamp
        }
      }

      // Test the provider with timeout
      await Promise.race([
        provider.chat(testPayload, {
          timeout,
          testRun: true,
          modelPreference: [testModel]
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Request timeout')), timeout)
        )
      ])

      const latency = Date.now() - startTime

      return {
        success: true,
        message: 'Connection successful',
        latency,
        timestamp
      }
    } catch (error) {
      const latency = Date.now() - startTime
      // The renderer words a failure from its code. The message stays English, for logs and for
      // callers that show it as is.
      let message = 'Connection failed'
      let code = 'PROVIDER_CONNECTION_FAILED'

      if (error instanceof Error) {
        // Parse common error messages
        if (isNetworkCooldownError(error)) {
          message = formatNetworkCooldownMessage(error)
          code = 'NETWORK_COOLDOWN_ACTIVE'
        } else if (error.message.includes('timeout')) {
          message = 'Request timeout - check your network connection'
          code = 'PROVIDER_TIMEOUT'
        } else if (error.message.includes('401') || error.message.includes('Unauthorized')) {
          message = 'Invalid API key'
          code = 'PROVIDER_UNAUTHORIZED'
        } else if (error.message.includes('403') || error.message.includes('Forbidden')) {
          message = 'Access forbidden - check your API key permissions'
          code = 'PROVIDER_FORBIDDEN'
        } else if (error.message.includes('404')) {
          message = 'API endpoint not found - check your base URL'
          code = 'PROVIDER_ENDPOINT_NOT_FOUND'
        } else if (error.message.includes('429')) {
          message = 'Rate limit exceeded'
          code = 'PROVIDER_RATE_LIMITED'
        } else if (
          error.message.includes('500') ||
          error.message.includes('502') ||
          error.message.includes('503')
        ) {
          message = 'Provider service error - try again later'
          code = 'PROVIDER_SERVICE_ERROR'
        } else if (error.message.includes('network') || error.message.includes('fetch')) {
          message = 'Network error - check your internet connection'
          code = 'PROVIDER_NETWORK_ERROR'
        }
      }

      return {
        success: false,
        code,
        message,
        latency,
        timestamp
      }
    }
  }
}

export const tuffIntelligence = new TuffIntelligenceSDK()
export const intelligence = tuffIntelligence

function normalizeStrategyId(id?: string): string | undefined {
  if (!id) return id
  if (id === 'priority') return 'rule-based-default'
  if (id === 'adaptive') return 'adaptive-default'
  return id
}
