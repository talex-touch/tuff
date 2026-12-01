import type { ReasoningEffortSetting, ReasoningEffortWire } from '../intelligence/reasoning-effort'
import { NEXUS_BASE_URL } from '../env'
import { TUFF_NEXUS_PROVIDER_ID } from '../intelligence/nexus-provider'

/**
 * Supported intelligence provider types.
 */
export enum IntelligenceProviderType {
  OPENAI = 'openai',
  ANTHROPIC = 'anthropic',
  DEEPSEEK = 'deepseek',
  SILICONFLOW = 'siliconflow',
  LOCAL = 'local',
  CUSTOM = 'custom',
}

/**
 * Intelligence capability types for various AI operations.
 */
export enum IntelligenceCapabilityType {
  // Text capabilities
  CHAT = 'chat',
  COMPLETION = 'completion',
  EMBEDDING = 'embedding',
  SUMMARIZE = 'summarize',
  TRANSLATE = 'translate',
  REWRITE = 'rewrite',
  GRAMMAR_CHECK = 'grammar-check',
  // Code capabilities
  CODE_GENERATE = 'code-generate',
  CODE_EXPLAIN = 'code-explain',
  CODE_REVIEW = 'code-review',
  CODE_REFACTOR = 'code-refactor',
  CODE_DEBUG = 'code-debug',
  // Analysis capabilities
  INTENT_DETECT = 'intent-detect',
  SENTIMENT_ANALYZE = 'sentiment-analyze',
  CONTENT_EXTRACT = 'content-extract',
  KEYWORDS_EXTRACT = 'keywords-extract',
  CLASSIFICATION = 'classification',
  // Audio capabilities
  TTS = 'tts',
  STT = 'stt',
  ASR = 'asr',
  AUDIO_TRANSCRIBE = 'audio-transcribe',
  VISION = 'vision',
  VISION_OCR = 'vision-ocr',
  IMAGE_CAPTION = 'image-caption',
  IMAGE_ANALYZE = 'image-analyze',
  IMAGE_TRANSLATE_E2E = 'image-translate-e2e',
  IMAGE_GENERATE = 'image-generate',
  IMAGE_EDIT = 'image-edit',
  // RAG & Search capabilities
  RAG_QUERY = 'rag-query',
  SEMANTIC_SEARCH = 'semantic-search',
  RERANK = 'rerank',
  // Workflow capabilities
  WORKFLOW = 'workflow',
  AGENT = 'agent',
}

export type IntelligenceToolRiskLevel = 'low' | 'medium' | 'high' | 'critical'

export type ToolSource = 'builtin' | 'mcp'
export type WorkflowTriggerType = 'manual' | 'clipboard.batch'
export type WorkflowStepKind = 'prompt' | 'tool' | 'agent' | 'model'
export type WorkflowRunStatus = 'pending' | 'running' | 'waiting_approval' | 'completed' | 'failed' | 'cancelled'
export type WorkflowStepStatus = 'pending' | 'running' | 'waiting_approval' | 'completed' | 'failed' | 'skipped'
export type WorkflowModelInputSourceType =
  | 'literal'
  | 'workflow.input'
  | 'selectionRef'
  | 'clipboardRef'
  | 'ocrRef'
  | 'fileTextRef'
  | 'previousStep'
export type WorkflowModelOutputFormat = 'text' | 'markdown' | 'json'
export type WorkflowReviewQueueItemStatus = 'pending' | 'copied' | 'clipboard_replaced' | 'dismissed' | 'failed'

export interface WorkflowModelInputSource {
  type: WorkflowModelInputSourceType | string
  key?: string
  label?: string
  text?: string
  stepId?: string
  field?: string
  fallback?: string
}

export interface WorkflowModelOutputContract {
  format?: WorkflowModelOutputFormat | string
  schema?: Record<string, unknown>
  reviewPolicy?: 'preview' | 'approval'
  riskLevel?: 'low' | 'medium' | 'high'
}

export interface WorkflowReviewQueueItemState {
  status: WorkflowReviewQueueItemStatus
  error?: string
  updatedAt?: number
}

export interface WorkflowReviewQueueMetadata {
  items?: Record<string, WorkflowReviewQueueItemState>
}

export interface WorkflowTrigger {
  id?: string
  type?: WorkflowTriggerType | string
  enabled?: boolean
  label?: string
  config?: Record<string, unknown>
}

export interface WorkflowContextSource {
  id?: string
  type?: string
  enabled?: boolean
  label?: string
  config?: Record<string, unknown>
}

export interface ToolApprovalPolicy {
  requireApprovalAtOrAbove?: IntelligenceToolRiskLevel
  autoApproveReadOnly?: boolean
}

export interface WorkflowDefinitionStep {
  id?: string
  name?: string
  kind?: WorkflowStepKind | string
  description?: string
  prompt?: string
  toolId?: string
  toolSource?: ToolSource | string
  agentId?: string
  input?: Record<string, unknown>
  inputSources?: WorkflowModelInputSource[]
  output?: WorkflowModelOutputContract
  continueOnError?: boolean
  metadata?: Record<string, unknown>
}

export interface WorkflowDefinition {
  id: string
  name: string
  description?: string
  version?: string
  enabled?: boolean
  triggers: WorkflowTrigger[]
  contextSources: WorkflowContextSource[]
  toolSources: ToolSource[]
  approvalPolicy?: ToolApprovalPolicy
  steps: WorkflowDefinitionStep[]
  metadata?: Record<string, unknown>
  createdAt?: number
  updatedAt?: number
}

export interface DesktopContextSnapshot {
  capturedAt: number
  contextSources: WorkflowContextSource[]
  clipboard?: Array<{
    id?: string
    type?: string
    content: string
    sourceApp?: string | null
    createdAt?: number
    metadata?: Record<string, unknown>
  }>
  activeApp?: {
    identifier?: string | null
    displayName?: string | null
    bundleId?: string | null
    executablePath?: string | null
    windowTitle?: string | null
    url?: string | null
    lastUpdated?: number
  } | null
  recentFiles?: Array<{
    id?: string
    title: string
    summary: string
    path?: string
    lastUsedAt?: number
    metadata?: Record<string, unknown>
  }>
  recentUrls?: Array<{
    id?: string
    title: string
    summary: string
    url?: string
    lastUsedAt?: number
    metadata?: Record<string, unknown>
  }>
  sessionMemory?: Array<{
    id: string
    content: string
    updatedAt: number
    metadata?: Record<string, unknown>
  }>
}

export interface WorkflowRunStepRecord {
  id?: string
  workflowStepId?: string
  kind?: WorkflowStepKind | string
  name?: string
  status?: WorkflowStepStatus | string
  toolId?: string
  toolSource?: ToolSource | string
  input?: Record<string, unknown>
  output?: unknown
  error?: string
  metadata?: Record<string, unknown>
  startedAt?: number
  completedAt?: number
}

export interface WorkflowRunRecord {
  id: string
  workflowId: string
  workflowName?: string
  status: WorkflowRunStatus | string
  triggerType?: WorkflowTriggerType | string
  inputs: Record<string, unknown>
  outputs?: Record<string, unknown>
  error?: string
  contextSnapshot?: DesktopContextSnapshot | Record<string, unknown>
  steps: WorkflowRunStepRecord[]
  startedAt: number
  completedAt?: number
  metadata?: Record<string, unknown>
}

/**
 * Rate limit configuration for an intelligence provider.
 */
export interface IntelligenceProviderRateLimit {
  /** Maximum requests allowed per minute. */
  requestsPerMinute?: number
  /** Maximum requests allowed per day. */
  requestsPerDay?: number
  /** Maximum tokens allowed per minute. */
  tokensPerMinute?: number
  /** Maximum tokens allowed per day. */
  tokensPerDay?: number
}

/**
 * Image source configuration for vision capabilities.
 */
export interface IntelligenceVisionImageSource {
  /** Source type: data URL, file path, or base64 encoded. */
  type: 'data-url' | 'file' | 'base64'
  /** Data URL of the image. */
  dataUrl?: string
  /** File path to the image. */
  filePath?: string
  /** Base64 encoded image data. */
  base64?: string
}

/**
 * OCR text block detected in an image.
 */
export interface IntelligenceVisionOcrBlock {
  /** Unique identifier for the block. */
  id?: string
  /** Detected text content. */
  text: string
  /** Detected language of the text. */
  language?: string
  /** Confidence score (0-1). */
  confidence?: number
  /** Bounding box coordinates [x, y, width, height]. */
  boundingBox?: [number, number, number, number]
  /** Polygon points for non-rectangular regions. */
  polygon?: Array<[number, number]>
  /** Block type classification. */
  type?: 'word' | 'line' | 'paragraph' | 'region'
  /** Nested child blocks. */
  children?: IntelligenceVisionOcrBlock[]
}

/**
 * Result from OCR vision capability.
 */
export interface IntelligenceVisionOcrResult {
  /** Full extracted text. */
  text: string
  /** Overall confidence score. */
  confidence?: number
  /** Detected primary language. */
  language?: string
  /** Extracted keywords for search. */
  keywords?: string[]
  /** Suggested search terms. */
  suggestions?: string[]
  /** Structured text blocks. */
  blocks?: IntelligenceVisionOcrBlock[]
  /** OCR engine identifier. */
  engine?: 'apple-vision' | 'windows-ocr' | 'cloud'
  /** OCR execution latency in milliseconds. */
  durationMs?: number
  /** Raw provider response. */
  raw?: any
}

/**
 * Payload for OCR vision capability.
 */
export interface IntelligenceVisionOcrPayload {
  /** Image source configuration. */
  source: IntelligenceVisionImageSource
  /** Expected language hint. */
  language?: string
  /** Custom prompt for OCR. */
  prompt?: string
  /** Additional metadata. */
  metadata?: Record<string, any>
  /** Include layout information. */
  includeLayout?: boolean
  /** Extract keywords from text. */
  includeKeywords?: boolean
}

/** Where a stored model limit came from: `catalog` follows the published value, `user` is pinned. */
export type IntelligenceModelLimitSource = 'catalog' | 'user'

/** Canonical thinking ladder shared with PI-Desktop (`@talex-touch/pi-desktop-reuse/types/models`). */
export type IntelligenceThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** A thinking selector value; `omit` sends no reasoning override (Tuff's `auto`). */
export type IntelligenceSessionThinkingLevel = IntelligenceThinkingLevel | 'omit'

/** Request protocol a model uses when thinking is enabled (Anthropic budget vs adaptive effort). */
export type IntelligenceThinkingProtocol = 'legacy' | 'adaptive'

/**
 * Provider-local settings of one model, persisted in `IntelligenceProviderConfig.models`.
 *
 * `id` is the stable wire identity a request is addressed with; `alias` is display only and is
 * never sent upstream. Every other field is optional: absent means "unknown", which readers treat
 * conservatively (no claimed window, no implied reasoning, no image input) unless a catalog that
 * Main actually reads publishes the value. Limits carry their own provenance so a catalog refresh
 * never replaces a value the user typed.
 */
export interface IntelligenceModelBinding {
  /** Stable model id sent to the provider. */
  id: string
  /** Display name shown wherever the model is labelled. */
  alias?: string
  /** Context window in tokens; absent when unknown. */
  contextWindow?: number
  contextWindowSource?: IntelligenceModelLimitSource
  /** Output cap in tokens; absent when unknown. */
  maxTokens?: number
  maxTokensSource?: IntelligenceModelLimitSource
  /**
   * Enabled thinking levels. Absent follows the catalog/route table; `[]` explicitly marks a model
   * without reasoning; a non-empty list is the user's ladder.
   */
  thinkingLevels?: IntelligenceThinkingLevel[]
  /**
   * Explicit default for a NEW session preference. `omit` is auto; `null`/absent means none. Never
   * applied to a session that already stored a choice, including an explicit auto.
   */
  defaultThinkingLevel?: IntelligenceSessionThinkingLevel | null
  /** Anthropic request protocol override; absent follows the route table. */
  thinkingProtocol?: IntelligenceThinkingProtocol
  /** Image input override: a boolean is pinned, `null`/absent follows the catalog. */
  supportsImages?: boolean | null
}

/** Provenance of one effective value: the user's binding, a catalog Main read, or nothing known. */
export type IntelligenceEffectiveValueSource = 'user' | 'catalog' | 'unknown'

export interface IntelligenceEffectiveModelLimit {
  /** Absent when the source is `unknown`. */
  value?: number
  source: IntelligenceEffectiveValueSource
}

/**
 * The one resolved view of `(providerId, modelId)` that Settings, Home, the Agent model bridge and
 * the provider adapters all read (`resolveEffectiveModel` in
 * `@talex-touch/utils/intelligence/model-binding`). Limits are capability limits, never occupancy.
 */
export interface IntelligenceEffectiveModel {
  providerId: string
  /** Stable wire id; the only id ever sent upstream. */
  modelId: string
  alias?: string
  /** `alias ?? modelId`. */
  label: string
  contextWindow: IntelligenceEffectiveModelLimit
  maxOutputTokens: IntelligenceEffectiveModelLimit & {
    /** Whether the adapter sends the cap with the request; CLI adapters apply their own. */
    enforced: boolean
  }
  thinking: {
    /** How the route spells a level; `null` when nothing can be sent. */
    wire: ReasoningEffortWire | null
    /** Levels this route and model accept, weakest first; empty whenever `wire` is `null`. */
    levels: IntelligenceReasoningLevel[]
    unsupported?: 'provider' | 'model'
    source: IntelligenceEffectiveValueSource
    protocol?: IntelligenceThinkingProtocol
    /** Explicit per-model default for a new session preference; absent when none was configured. */
    defaultSetting?: ReasoningEffortSetting
  }
  imageInput: {
    state: 'supported' | 'unsupported' | 'unknown'
    /** The binding override; `null` follows the catalog. */
    override: boolean | null
    /** Whether this provider adapter actually transports chat image attachments. */
    adapter: boolean
    /** What Main's request gate does with image attachments for this model. */
    accepted: boolean
  }
}

/**
 * Configuration for an intelligence provider.
 */
export interface IntelligenceProviderConfig {
  /** Unique provider identifier. */
  id: string
  /** Provider type. */
  type: IntelligenceProviderType
  /** Display name. */
  name: string
  /** Whether the provider is enabled. */
  enabled: boolean
  /** API key for transient runtime/test requests only. Never persist this field. */
  apiKey?: string
  /** Opaque reference to a main-owned credential. */
  authRef?: string
  /** Whether the main process owns a credential for this provider. */
  hasCredential?: boolean
  /** Base URL for API requests. */
  baseUrl?: string
  /** Rate limit configuration. */
  rateLimit?: IntelligenceProviderRateLimit
  /** Model bindings: stable ids plus their limits, thinking and image settings. */
  models?: IntelligenceModelBinding[]
  /** Default model to use. */
  defaultModel?: string
  /** System instructions. */
  instructions?: string
  /** Request timeout in milliseconds. */
  timeout?: number
  /** Provider priority for selection. */
  priority?: number
  /** Supported capability IDs. */
  capabilities?: string[]
  /** Additional metadata. */
  metadata?: Record<string, any>
}

/**
 * A binary the user attached to a turn.
 *
 * Carried inline as a data URL rather than as a path: the renderer holds the bytes in memory and
 * only the main process may write to disk, so a path would name a file the sender cannot produce.
 */
export interface IntelligenceMessageAttachment {
  /** Images are the only kind carried today; providers that cannot read one ignore the field. */
  type: 'image'
  /** `data:image/(png|jpeg|webp|gif);base64,…`, re-validated by whoever consumes it. */
  dataUrl: string
  /** Original filename, for display only — never trusted to decide the on-disk extension. */
  name?: string
}

/**
 * One tool call an assistant message made. `id` pairs it with the `tool` message that answers it.
 */
export interface IntelligenceMessageToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
}

/**
 * Chat message structure.
 */
export interface IntelligenceMessage {
  /** Message role. */
  role: 'system' | 'user' | 'assistant' | 'tool'
  /** Message content. */
  content: string
  /** Optional sender name. */
  name?: string
  /**
   * Routing and context-policy hints carried alongside the turn.
   *
   * `unknown` rather than `any`: the only consumer spreads it and adds a key
   * (agent-runtime normalising promptInjection), so nothing needs to index it, and `any` here
   * would leak through every re-export.
   */
  metadata?: Record<string, unknown>
  /**
   * Attachments the user sent with this turn. Optional by design: a provider that cannot read
   * binaries simply never looks at it, which is what keeps the degrade silent instead of fatal.
   */
  attachments?: IntelligenceMessageAttachment[]
  /** Tool calls this assistant message made; the matching results follow as `tool` messages. */
  toolCalls?: IntelligenceMessageToolCall[]
  /** On a `tool` message: the `id` of the call it answers. */
  toolCallId?: string
}

/**
 * Options for invoking an intelligence capability.
 */
export interface IntelligenceInvokeOptions {
  /** Strategy ID for provider selection. */
  strategy?: string
  /** Preferred models in order. */
  modelPreference?: string[]
  /** Maximum cost ceiling. */
  costCeiling?: number
  /** Target latency in milliseconds. */
  latencyTarget?: number
  /** Request timeout in milliseconds. */
  timeout?: number
  /** Enable streaming response. */
  stream?: boolean
  /** Preferred provider ID. */
  preferredProviderId?: string
  /** Allowed provider IDs. */
  allowedProviderIds?: string[]
  /** Explicit system prompt template for a chat invocation. */
  promptTemplate?: string
  /** Variables used to render the explicit chat prompt template. */
  promptVariables?: Record<string, unknown>
  /** Additional metadata. */
  metadata?: Record<string, any>
  /** Mark as test run. */
  testRun?: boolean
  /**
   * Reasoning depth for a `chat` capability. Leaving it out — the composer's "auto" — sends no
   * reasoning parameter anywhere, so every route keeps its own default. Main resolves it against
   * each provider it tries (`@talex-touch/utils/intelligence/reasoning-effort`); other capability
   * types ignore it.
   */
  reasoningEffort?: IntelligenceReasoningEffort
}

/**
 * A reasoning depth a caller asks for. `max` means "the strongest level this model offers" and is
 * resolved per route; there is deliberately no `off`, since omitting the field already keeps each
 * route's own default.
 */
export type IntelligenceReasoningEffort = 'low' | 'medium' | 'high' | 'max'

/** A level as some route's wire spells it, weakest first. */
export type IntelligenceReasoningLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * How a requested effort resolved on the provider that ran.
 *
 * - `applied`: sent as asked (for `max`, as the model's strongest level)
 * - `clamped`: the model lacks the asked level, so the nearest one it has was sent
 * - `unsupported-model`: the route takes an effort but this model does not; nothing was sent
 * - `unsupported-provider`: the route takes no effort at all; nothing was sent
 * - `forwarded`: handed to a backend that maps it per upstream (Tuff Nexus) and has not reported
 *   back — which is also what an older server that ignores the field looks like
 */
export type IntelligenceReasoningEffortStatus =
  | 'applied'
  | 'clamped'
  | 'unsupported-model'
  | 'unsupported-provider'
  | 'forwarded'

/** What happened to `reasoningEffort` on one provider attempt. */
export interface IntelligenceReasoningEffortDecision {
  requested: IntelligenceReasoningEffort
  /** The level actually sent; `null` whenever nothing was. */
  applied: IntelligenceReasoningLevel | null
  status: IntelligenceReasoningEffortStatus
}

/** Stable provider id for the built-in local Pi CLI runtime. */
export const PI_CLI_PROVIDER_ID = 'pi-cli-default' as const

/**
 * Marks an invocation as originating from the home conversation.
 *
 * Home chat runs on `text.chat`, the same capability that capability tests and plugins invoke, so
 * the surface has to be named explicitly — otherwise main cannot tell a user conversation apart
 * from a provider smoke test and would inject the user's skills into both.
 */
export const INTELLIGENCE_HOME_SURFACE = 'home-conversation' as const

/** Audit operation emitted by the low-stakes conversation title request. */
export const INTELLIGENCE_CONVERSATION_TITLE_OPERATION = 'conversation-title' as const

/**
 * Audit operation emitted by the Home opening line: the few sentences the assistant says on a
 * blank new conversation before the user has typed anything.
 *
 * Same family as the title request — a low-stakes `text.chat` call that carries no home surface,
 * so main injects no skills and opens no native CLI session for it. Unlike the title request it
 * takes the composer's route (the pinned provider and model, or auto), but never its reasoning
 * effort.
 */
export const INTELLIGENCE_HOME_OPENING_OPERATION = 'home-opening' as const

/** `IntelligenceInvokeOptions.metadata` shape the home conversation sends. */
export interface IntelligenceHomeSurfaceMetadata {
  surface: typeof INTELLIGENCE_HOME_SURFACE
  /** Stable audit discriminator for a user-visible Home turn. */
  operation: typeof INTELLIGENCE_HOME_SURFACE
  /**
   * Live value of `appSetting.tools.autoContext`, read at send time.
   *
   * Carried on the request rather than mirrored to main through its own channel: the surface
   * marker already has to travel with every turn, and a value read from the same reactive setting
   * the composer toggle writes cannot go stale between the toggle and the send.
   */
  autoContext: boolean
  /** Device-local native-session owner. Required by the local Pi provider on Home turns. */
  conversationId?: string
  /** Local folder-project owner; null keeps the isolated Home workspace. */
  projectId?: string | null
}

/**
 * Context information for an invocation.
 */
export interface IntelligenceInvokeContext {
  /** Request source identifier. */
  source?: string
  /** User locale. */
  locale?: string
  /** User identifier. */
  userId?: string
  /** Session identifier. */
  sessionId?: string
}

/**
 * Token usage information.
 */
export interface IntelligenceUsageInfo {
  /** Tokens used in prompt. */
  promptTokens: number
  /** Tokens used in completion. */
  completionTokens: number
  /** Total tokens used. */
  totalTokens: number
  /** Prompt tokens the provider served from its prompt cache; present only when reported. */
  cacheReadTokens?: number
  /** Estimated cost. */
  cost?: number
}

/**
 * Result from an intelligence invocation.
 * @template T - Result data type.
 */
export interface IntelligenceInvokeResult<T = any> {
  /** The result data. */
  result: T
  /** Token usage information. */
  usage: IntelligenceUsageInfo
  /**
   * True only when the provider reported these counts. Absent/false means `usage` is a zero or
   * otherwise unreported placeholder and must not be shown as measured usage.
   */
  usageReported?: boolean
  /** Model used for the request. */
  model: string
  /** Request latency in milliseconds. */
  latency: number
  /** Unique trace identifier. */
  traceId: string
  /** Provider that handled the request. */
  provider: string
  /** Optional model reasoning or thinking trace when exposed by the provider. */
  reasoning?: string
  /** How `reasoningEffort` resolved on the provider that answered; absent when none was asked for. */
  reasoningEffort?: IntelligenceReasoningEffortDecision
}

/**
 * Streaming response chunk.
 */
/**
 * A structured event inside a streamed turn — reasoning spans, tool calls, and the commit points
 * that say which text is final. Providers that run an agent loop (pi CLI first; cloud tool-use
 * later) emit these alongside text deltas; surfaces assemble them into message parts.
 *
 * A delta is a preview. A provider whose agent retries a failed message discards everything it
 * streamed for that message and writes it again, so a surface that only appends shows the
 * abandoned attempt next to the real answer. `message-commit` marks text the upstream settled on;
 * `text-reset` rolls back to the last commit, leaving earlier committed messages of the same turn
 * (a tool loop's leading text, its tool cards) untouched.
 */
export type IntelligencePartEvent =
  | { kind: 'message-commit' }
  | { kind: 'text-reset' }
  | { kind: 'reasoning-start' }
  | { kind: 'reasoning-delta'; delta: string }
  | { kind: 'reasoning-end'; durationMs?: number }
  // The provider squeezed its context mid-turn (pi auto-compaction et al.) —
  // bookkeeping for the surface, never message content.
  | { kind: 'compaction-start'; reason?: string }
  | { kind: 'compaction-end' }
  | { kind: 'tool-start'; callId: string; name: string }
  | { kind: 'tool-input-delta'; callId: string; delta: string }
  | { kind: 'tool-input-end'; callId: string; input: unknown }
  | { kind: 'tool-output-delta'; callId: string; delta?: string; output?: string }
  | {
      kind: 'tool-result'
      callId: string
      name: string
      output: string
      isError: boolean
    }
  | {
      kind: 'steer-injected'
      steerId: string
      text: string
      createdAt?: number
    }

export interface IntelligenceStreamChunk {
  /** Content delta. */
  delta: string
  /** Whether streaming is complete. */
  done: boolean
  /** Final usage info (when done). */
  usage?: IntelligenceUsageInfo
  /** Structured part event riding this chunk (no text delta implied). */
  partEvent?: IntelligencePartEvent
  /** Provider trace identifier when known. */
  traceId?: string
  /** Effective provider selected by a routed backend. */
  provider?: string
  /** Effective model selected by a routed backend. */
  model?: string
  /** Provider-reported request latency in milliseconds. */
  latency?: number
  /**
   * How a routed backend (Tuff Nexus) applied `reasoningEffort` to the upstream it picked. Only
   * replaces main's own decision when that decision was `forwarded`.
   */
  reasoningEffort?: IntelligenceReasoningEffortDecision
}

export type IntelligenceStreamEventType = 'start' | 'delta' | 'message' | 'usage' | 'metadata' | 'part' | 'end'

export interface IntelligenceStreamEvent<T = unknown> {
  type: IntelligenceStreamEventType
  capabilityId: string
  requestId?: string
  traceId?: string
  provider?: string
  model?: string
  delta?: string
  content?: string
  message?: IntelligenceMessage
  result?: T
  usage?: IntelligenceUsageInfo
  metadata?: Record<string, unknown>
  /** Present when `type` is "part". */
  partEvent?: IntelligencePartEvent
  /**
   * On `start` and `end`, when `reasoningEffort` was requested: how it resolved for this attempt's
   * provider. `end` is authoritative — a fallback provider's `start` is not re-emitted, and a
   * routed backend may report its own decision mid-stream.
   */
  reasoningEffort?: IntelligenceReasoningEffortDecision
}

export interface IntelligenceStreamOptions<T = unknown> {
  onStart?: (event: IntelligenceStreamEvent<T>) => void
  onDelta?: (delta: string, event: IntelligenceStreamEvent<T>) => void
  onMessage?: (message: IntelligenceMessage, event: IntelligenceStreamEvent<T>) => void
  onUsage?: (usage: IntelligenceUsageInfo, event: IntelligenceStreamEvent<T>) => void
  onMetadata?: (metadata: Record<string, unknown>, event: IntelligenceStreamEvent<T>) => void
  /** Structured reasoning/tool events from agent-loop providers. */
  onPartEvent?: (partEvent: IntelligencePartEvent, event: IntelligenceStreamEvent<T>) => void
  onEnd?: (event: IntelligenceStreamEvent<T>) => void
  onError?: (error: Error) => void
}

/**
 * Descriptor for a registered capability.
 */
export interface IntelligenceCapabilityDescriptor {
  /** Unique capability identifier. */
  id: string
  /** Capability type. */
  type: IntelligenceCapabilityType
  /** Display name. */
  name: string
  /** Description of the capability. */
  description: string
  /** JSON schema for input validation. */
  inputSchema?: any
  /** JSON schema for output validation. */
  outputSchema?: any
  /** Default strategy for provider selection. */
  defaultStrategy?: string
  /** Providers that support this capability. */
  supportedProviders: IntelligenceProviderType[]
  /** Additional metadata. */
  metadata?: Record<string, any>
}

/**
 * A tool offered to the model on a chat turn. `parameters` is a JSON Schema object.
 */
export interface IntelligenceChatTool {
  name: string
  description: string
  parameters: Record<string, unknown>
}

/**
 * Payload for chat capability.
 */
export interface IntelligenceChatPayload {
  /** Conversation messages. */
  messages: IntelligenceMessage[]
  /** Invocation context. */
  context?: IntelligenceInvokeContext
  /** Sampling temperature (0-2). */
  temperature?: number
  /** Maximum tokens to generate. */
  maxTokens?: number
  /** Top-p sampling parameter. */
  topP?: number
  /** Frequency penalty (-2 to 2). */
  frequencyPenalty?: number
  /** Presence penalty (-2 to 2). */
  presencePenalty?: number
  /** Stop sequences. */
  stop?: string[]
  /**
   * Tools the model may call. A provider that implements `supportsNativeTools` sends them on its
   * own wire and reports each call as `tool-start` / `tool-input-end` part events; for every other
   * provider the SDK folds them into the prompt (a JSON directive) and removes this field.
   */
  tools?: IntelligenceChatTool[]
}

/**
 * Payload for embedding generation.
 */
export interface IntelligenceEmbeddingPayload {
  /** Text to embed (single or batch). */
  text: string | string[]
  /** Specific model to use. */
  model?: string
}

/**
 * Payload for translation capability.
 */
export interface IntelligenceTranslatePayload {
  /** Text to translate. */
  text: string
  /** Source language (auto-detect if omitted). */
  sourceLang?: string
  /** Target language. */
  targetLang: string
}

/**
 * Payload for summarization capability.
 */
export interface IntelligenceSummarizePayload {
  /** Text to summarize. */
  text: string
  /** Maximum summary length. */
  maxLength?: number
  /** Summary style. */
  style?: 'concise' | 'detailed' | 'bullet-points'
}

// ============================================================================
// Extended Payload Types
// ============================================================================

/**
 * Payload for text rewriting capability.
 */
export interface IntelligenceRewritePayload {
  /** Text to rewrite. */
  text: string
  /** Writing style. */
  style?: 'formal' | 'casual' | 'professional' | 'creative' | 'simplified'
  /** Tone of voice. */
  tone?: 'neutral' | 'friendly' | 'authoritative' | 'humorous'
  /** Target audience description. */
  targetAudience?: string
  /** Keywords to preserve. */
  preserveKeywords?: string[]
}

/**
 * Payload for grammar checking capability.
 */
export interface IntelligenceGrammarCheckPayload {
  /** Text to check. */
  text: string
  /** Language of the text. */
  language?: string
  /** Types of issues to check. */
  checkTypes?: ('spelling' | 'grammar' | 'punctuation' | 'style')[]
  /** Strictness level. */
  strictness?: 'lenient' | 'standard' | 'strict'
}

/**
 * Result from grammar checking capability.
 */
export interface IntelligenceGrammarCheckResult {
  /** Corrected text. */
  correctedText: string
  /** List of issues found. */
  issues: Array<{
    type: 'spelling' | 'grammar' | 'punctuation' | 'style'
    original: string
    suggestion: string
    position: { start: number; end: number }
    explanation?: string
  }>
  /** Overall score (0-100). */
  score: number
}

/**
 * Payload for code generation capability.
 */
export interface IntelligenceCodeGeneratePayload {
  /** Description of code to generate. */
  description: string
  /** Target programming language. */
  language: string
  /** Framework to use. */
  framework?: string
  /** Additional context. */
  context?: string
  /** Include unit tests. */
  includeTests?: boolean
  /** Include code comments. */
  includeComments?: boolean
  /** Code style preference. */
  style?: 'minimal' | 'verbose' | 'production'
}

/**
 * Result from code generation capability.
 */
export interface IntelligenceCodeGenerateResult {
  /** Generated code. */
  code: string
  /** Programming language. */
  language: string
  /** Explanation of the code. */
  explanation?: string
  /** Required dependencies. */
  dependencies?: string[]
  /** Generated tests. */
  tests?: string
}

/**
 * Payload for code explanation capability.
 */
export interface IntelligenceCodeExplainPayload {
  /** Code to explain. */
  code: string
  /** Programming language. */
  language?: string
  /** Explanation depth. */
  depth?: 'brief' | 'detailed' | 'comprehensive'
  /** Target audience level. */
  targetAudience?: 'beginner' | 'intermediate' | 'expert'
}

/**
 * Result from code explanation capability.
 */
export interface IntelligenceCodeExplainResult {
  /** Detailed explanation. */
  explanation: string
  /** Brief summary. */
  summary: string
  /** Key points. */
  keyPoints: string[]
  /** Complexity assessment. */
  complexity?: 'simple' | 'moderate' | 'complex'
  /** Programming concepts used. */
  concepts?: string[]
}

/**
 * Payload for code review capability.
 */
export interface IntelligenceCodeReviewPayload {
  /** Code to review. */
  code: string
  /** Programming language. */
  language?: string
  /** Additional context. */
  context?: string
  /** Areas to focus on. */
  focusAreas?: ('security' | 'performance' | 'style' | 'bugs' | 'best-practices')[]
}

/**
 * Result from code review capability.
 */
export interface IntelligenceCodeReviewResult {
  /** Review summary. */
  summary: string
  /** Overall score (0-100). */
  score: number
  /** Issues found. */
  issues: Array<{
    severity: 'critical' | 'warning' | 'info' | 'suggestion'
    type: string
    line?: number
    message: string
    suggestion?: string
  }>
  /** Suggested improvements. */
  improvements: string[]
}

/**
 * Payload for code refactoring capability.
 */
export interface IntelligenceCodeRefactorPayload {
  /** Code to refactor. */
  code: string
  /** Programming language. */
  language?: string
  /** Refactoring goals. */
  goals?: ('readability' | 'performance' | 'maintainability' | 'modularity')[]
  /** Preserve public interface. */
  preserveInterface?: boolean
}

/**
 * Result from code refactoring capability.
 */
export interface IntelligenceCodeRefactorResult {
  /** Refactored code. */
  refactoredCode: string
  /** List of changes made. */
  changes: Array<{
    type: string
    description: string
    before?: string
    after?: string
  }>
  /** Explanation of changes. */
  explanation: string
}

/**
 * Payload for code debugging capability.
 */
export interface IntelligenceCodeDebugPayload {
  /** Code with bug. */
  code: string
  /** Error message. */
  error?: string
  /** Programming language. */
  language?: string
  /** Additional context. */
  context?: string
  /** Stack trace. */
  stackTrace?: string
}

/**
 * Result from code debugging capability.
 */
export interface IntelligenceCodeDebugResult {
  /** Bug diagnosis. */
  diagnosis: string
  /** Root cause analysis. */
  rootCause: string
  /** Fixed code. */
  fixedCode: string
  /** Explanation of the fix. */
  explanation: string
  /** Tips to prevent similar bugs. */
  preventionTips?: string[]
}

/**
 * Payload for intent detection capability.
 */
export interface IntelligenceIntentDetectPayload {
  /** Text to analyze. */
  text: string
  /** Additional context. */
  context?: string
  /** Possible intents to consider. */
  possibleIntents?: string[]
  /** Language of the text. */
  language?: string
}

/**
 * Result from intent detection capability.
 */
export interface IntelligenceIntentDetectResult {
  /** Detected intent. */
  intent: string
  /** Confidence score (0-1). */
  confidence: number
  /** Extracted entities. */
  entities: Array<{
    type: string
    value: string
    position?: { start: number; end: number }
  }>
  /** Secondary intents. */
  subIntents?: Array<{ intent: string; confidence: number }>
}

/**
 * Payload for sentiment analysis capability.
 */
export interface IntelligenceSentimentAnalyzePayload {
  /** Text to analyze. */
  text: string
  /** Language of the text. */
  language?: string
  /** Analysis granularity. */
  granularity?: 'document' | 'sentence' | 'aspect'
  /** Aspects to analyze. */
  aspects?: string[]
}

/**
 * Result from sentiment analysis capability.
 */
export interface IntelligenceSentimentAnalyzeResult {
  /** Overall sentiment. */
  sentiment: 'positive' | 'negative' | 'neutral' | 'mixed'
  /** Sentiment score (-1 to 1). */
  score: number
  /** Confidence score (0-1). */
  confidence: number
  /** Detected emotions. */
  emotions?: Array<{ emotion: string; score: number }>
  /** Aspect-based sentiments. */
  aspects?: Array<{ aspect: string; sentiment: string; score: number }>
  /** Sentiment keywords. */
  keywords?: string[]
}

/**
 * Payload for content extraction capability.
 */
export interface IntelligenceContentExtractPayload {
  /** Text to extract from. */
  text: string
  /** Types of entities to extract. */
  extractTypes?: (
    | 'dates'
    | 'people'
    | 'locations'
    | 'organizations'
    | 'events'
    | 'products'
    | 'urls'
    | 'emails'
    | 'phones'
  )[]
  /** Language of the text. */
  language?: string
  /** Include surrounding context. */
  includeContext?: boolean
}

/**
 * Result from content extraction capability.
 */
export interface IntelligenceContentExtractResult {
  /** Extracted entities by type. */
  entities: Record<
    string,
    Array<{
      value: string
      confidence: number
      context?: string
      position?: { start: number; end: number }
    }>
  >
  /** Content summary. */
  summary?: string
}

/**
 * Payload for keyword extraction capability.
 */
export interface IntelligenceKeywordsExtractPayload {
  /** Text to extract keywords from. */
  text: string
  /** Maximum keywords to return. */
  maxKeywords?: number
  /** Language of the text. */
  language?: string
  /** Include relevance scores. */
  includeScores?: boolean
  /** Types of keywords to extract. */
  keywordTypes?: ('noun' | 'verb' | 'phrase' | 'entity')[]
}

/**
 * Result from keyword extraction capability.
 */
export interface IntelligenceKeywordsExtractResult {
  /** Extracted keywords. */
  keywords: Array<{
    term: string
    relevance: number
    frequency?: number
    type?: string
  }>
}

/**
 * Payload for text classification capability.
 */
export interface IntelligenceClassificationPayload {
  /** Text to classify. */
  text: string
  /** Available categories. */
  categories: string[]
  /** Allow multiple labels. */
  multiLabel?: boolean
  /** Confidence threshold. */
  threshold?: number
}

/**
 * Result from text classification capability.
 */
export interface IntelligenceClassificationResult {
  /** Classification predictions. */
  predictions: Array<{
    category: string
    confidence: number
  }>
  /** Classification explanation. */
  explanation?: string
}

// ============================================================================
// Audio Payload Types
// ============================================================================

/**
 * Payload for text-to-speech capability.
 */
export interface IntelligenceTTSPayload {
  /** Text to convert to speech. */
  text: string
  /** Voice identifier. */
  voice?: string
  /** Language code. */
  language?: string
  /** Speech speed multiplier. */
  speed?: number
  /** Voice pitch adjustment. */
  pitch?: number
  /** Output audio format. */
  format?: 'mp3' | 'wav' | 'ogg' | 'flac'
  /** Audio quality. */
  quality?: 'standard' | 'hd'
}

/**
 * Result from text-to-speech capability.
 */
export interface IntelligenceTTSResult {
  /** Audio data. */
  audio: ArrayBuffer | string
  /** Audio format. */
  format: string
  /** Duration in seconds. */
  duration?: number
  /** Sample rate in Hz. */
  sampleRate?: number
}

/**
 * Payload for the typed text-to-speech speak API.
 */
export interface IntelligenceTtsSpeakPayload extends IntelligenceTTSPayload {
  /** Trace ID of the source intelligence result, for example a translation trace. */
  sourceTraceId?: string
  /** Preferred provider ID for this synthesis. */
  providerId?: string
  /** Preferred model for this synthesis. */
  model?: string
  /** Additional invocation metadata. */
  metadata?: Record<string, unknown>
}

/**
 * Result from the typed text-to-speech speak API.
 */
export interface IntelligenceTtsSpeakResult extends Omit<IntelligenceTTSResult, 'audio'> {
  /** Playable audio data URL. */
  audio: string
  /** Provider that produced the audio. */
  provider: string
  /** Model that produced the audio. */
  model: string
  /** Trace ID of the speech synthesis call. */
  traceId: string
  /** Trace ID of the source intelligence result, when provided. */
  sourceTraceId?: string
  /** Whether this response came from the process-local TTS cache. */
  cacheHit: boolean
}

/**
 * Authoritative server receipt for Nexus-owned batch transcription.
 * Clients display these values as returned; they must not calculate prices locally.
 */
export interface IntelligenceSTTBilling {
  requestId: string
  creditsCharged: number
  billedSeconds: number
}

/**
 * Payload for speech-to-text capability.
 */
export interface IntelligenceSTTPayload {
  /** Audio data. */
  audio: ArrayBuffer | string
  /** Expected language. */
  language?: string
  /** Audio format. */
  format?: string
  /** Include word timestamps. */
  enableTimestamps?: boolean
  /** Enable speaker diarization. */
  enableSpeakerDiarization?: boolean
}

/**
 * Result from speech-to-text capability.
 */
export interface IntelligenceSTTResult {
  /** Transcribed text. */
  text: string
  /** Confidence score (0-1), when reported by the provider. */
  confidence?: number
  /** Authoritative server billing receipt, when supplied by the provider. */
  billing?: IntelligenceSTTBilling
  /** Detected language. */
  language?: string
  /** Transcription segments. */
  segments?: Array<{
    text: string
    start: number
    end: number
    speaker?: string
    confidence?: number
  }>
}

/** Server-owned product alias for the built-in Nexus batch WAV transcription route. */
export const NEXUS_AUDIO_TRANSCRIBE_MODEL = 'nexus-audio-transcribe' as const

/**
 * Payload for audio transcription capability.
 */
export interface IntelligenceAudioTranscribePayload {
  /** Audio data. */
  audio: ArrayBuffer | string
  /** Expected language. */
  language?: string
  /** Audio format. */
  format?: string
  /** Task type. */
  task?: 'transcribe' | 'translate'
  /** Include timestamps. */
  enableTimestamps?: boolean
  /** Context prompt. */
  prompt?: string
}

/**
 * Result from audio transcription capability.
 */
export interface IntelligenceAudioTranscribeResult {
  /** Transcribed text. */
  text: string
  /** Detected language. */
  language: string
  /** Audio duration in seconds. */
  duration: number
  /** Transcription segments. */
  segments?: Array<{
    id: number
    text: string
    start: number
    end: number
    confidence?: number
  }>
}

// ============================================================================
// Vision Extended Payload Types
// ============================================================================

/**
 * Payload for image captioning capability.
 */
export interface IntelligenceImageCaptionPayload {
  /** Image source. */
  source: IntelligenceVisionImageSource
  /** Caption style. */
  style?: 'brief' | 'detailed' | 'creative'
  /** Output language. */
  language?: string
  /** Maximum caption length. */
  maxLength?: number
}

/**
 * Result from image captioning capability.
 */
export interface IntelligenceImageCaptionResult {
  /** Generated caption. */
  caption: string
  /** Alternative captions. */
  alternativeCaptions?: string[]
  /** Image tags. */
  tags?: string[]
  /** Confidence score (0-1). */
  confidence?: number
}

/**
 * Payload for image analysis capability.
 */
export interface IntelligenceImageAnalyzePayload {
  /** Image source. */
  source: IntelligenceVisionImageSource
  /** Types of analysis to perform. */
  analysisTypes?: ('objects' | 'faces' | 'text' | 'colors' | 'composition' | 'scene' | 'emotions')[]
  /** Output language. */
  language?: string
  /** Include detailed analysis. */
  detailed?: boolean
}

/**
 * Result from image analysis capability.
 */
export interface IntelligenceImageAnalyzeResult {
  /** Overall description. */
  description: string
  /** Detected objects. */
  objects?: Array<{
    name: string
    confidence: number
    boundingBox?: [number, number, number, number]
  }>
  /** Detected faces. */
  faces?: Array<{
    age?: number
    gender?: string
    emotion?: string
    boundingBox?: [number, number, number, number]
  }>
  /** Dominant colors. */
  colors?: Array<{
    color: string
    percentage: number
    hex?: string
  }>
  /** Scene classification. */
  scene?: {
    type: string
    confidence: number
    attributes?: Record<string, any>
  }
  /** Detected text. */
  text?: string[]
  /** Image tags. */
  tags?: string[]
}

/**
 * Payload for end-to-end image translation capability.
 */
export interface IntelligenceImageTranslateE2ePayload {
  /** Base64 encoded image data without data URL prefix. */
  imageBase64: string
  /** Target language. */
  targetLang?: string
  /** Source language hint. */
  sourceLang?: string
  /** Source image MIME type. */
  imageMimeType?: string
  /** Additional metadata. */
  metadata?: Record<string, any>
}

/**
 * Result from end-to-end image translation capability.
 */
export interface IntelligenceImageTranslateE2eResult {
  /** Translated image payload as base64. */
  translatedImageBase64: string
  /** Output image MIME type. */
  imageMimeType?: string
  /** Detected/source text. */
  sourceText?: string
  /** Translated target text. */
  targetText?: string
  /** Overlay metadata returned by the provider or scene. */
  overlay?: any
  /** Provider request ID. */
  providerRequestId?: string
}

/**
 * Payload for image generation capability.
 */
export interface IntelligenceImageGeneratePayload {
  /** Generation prompt. */
  prompt: string
  /** Negative prompt. */
  negativePrompt?: string
  /** Image width in pixels. */
  width?: number
  /** Image height in pixels. */
  height?: number
  /** Style preset. */
  style?: string
  /** Image quality. */
  quality?: 'standard' | 'hd'
  /** Number of images to generate. */
  count?: number
  /** Random seed for reproducibility. */
  seed?: number
}

/**
 * Result from image generation capability.
 */
export interface IntelligenceImageGenerateResult {
  /** Generated images. */
  images: Array<{
    url?: string
    base64?: string
    revisedPrompt?: string
  }>
  /** Seed used for generation. */
  seed?: number
}

/**
 * Payload for image editing capability.
 */
export interface IntelligenceImageEditPayload {
  /** Source image. */
  source: IntelligenceVisionImageSource
  /** Mask for inpainting. */
  mask?: IntelligenceVisionImageSource
  /** Edit prompt. */
  prompt: string
  /** Type of edit. */
  editType?: 'inpaint' | 'outpaint' | 'variation' | 'upscale'
}

/**
 * Result from image editing capability.
 */
export interface IntelligenceImageEditResult {
  /** Edited image. */
  image: {
    url?: string
    base64?: string
  }
  /** Revised prompt. */
  revisedPrompt?: string
}

// ============================================================================
// RAG & Search Payload Types
// ============================================================================

/**
 * Payload for RAG query capability.
 */
export interface IntelligenceRAGQueryPayload {
  /** Query text. */
  query: string
  /** Documents to search. */
  documents?: Array<{
    id: string
    content: string
    metadata?: Record<string, any>
  }>
  /** Number of top results. */
  topK?: number
  /** Relevance threshold. */
  threshold?: number
  /** Enable reranking. */
  rerank?: boolean
  /** Include context in response. */
  includeContext?: boolean
}

/**
 * Result from RAG query capability.
 */
export interface IntelligenceRAGQueryResult {
  /** Generated answer. */
  answer: string
  /** Source documents. */
  sources: Array<{
    id: string
    content: string
    relevance: number
    metadata?: Record<string, any>
  }>
  /** Confidence score (0-1). */
  confidence: number
}

/**
 * Payload for semantic search capability.
 */
export interface IntelligenceSemanticSearchPayload {
  /** Search query. */
  query: string
  /** Documents to search. */
  documents: Array<{
    id: string
    content: string
    embedding?: number[]
    metadata?: Record<string, any>
  }>
  /** Number of top results. */
  topK?: number
  /** Similarity threshold. */
  threshold?: number
}

/**
 * Result from semantic search capability.
 */
export interface IntelligenceSemanticSearchResult {
  /** Search results. */
  results: Array<{
    id: string
    content: string
    score: number
    metadata?: Record<string, any>
  }>
}

/**
 * Payload for document reranking capability.
 */
export interface IntelligenceRerankPayload {
  /** Query for relevance scoring. */
  query: string
  /** Documents to rerank. */
  documents: Array<{
    id: string
    content: string
    metadata?: Record<string, any>
  }>
  /** Number of top results. */
  topK?: number
}

/**
 * Result from document reranking capability.
 */
export interface IntelligenceRerankResult {
  /** Reranked results. */
  results: Array<{
    id: string
    content: string
    score: number
    originalRank: number
    metadata?: Record<string, any>
  }>
}

export type KnowledgeSourceType = 'file' | 'clipboard' | 'web' | 'plugin' | 'manual' | 'session'

export interface KnowledgeDocument {
  id: string
  sourceType: KnowledgeSourceType
  sourceUri?: string
  title: string
  contentHash: string
  permissionScope: string
  metadata?: Record<string, any>
  createdAt: number
  updatedAt: number
}

export interface KnowledgeChunk {
  id: string
  documentId: string
  chunkIndex: number
  content: string
  contentHash: string
  tokenEstimate: number
  metadata?: Record<string, any>
  createdAt: number
  updatedAt: number
}

export interface IndexDocumentInput {
  id?: string
  sourceType: KnowledgeSourceType
  sourceUri?: string
  title: string
  content: string
  permissionScope?: string
  metadata?: Record<string, any>
  chunkSize?: number
}

export interface IndexDocumentResult {
  document: KnowledgeDocument
  chunks: KnowledgeChunk[]
}

export interface IndexChunkInput {
  id?: string
  documentId: string
  chunkIndex?: number
  content: string
  metadata?: Record<string, any>
}

export interface IndexChunkResult {
  chunk: KnowledgeChunk
}

export interface KnowledgeSearchInput {
  query: string
  limit?: number
  sourceType?: KnowledgeSourceType | KnowledgeSourceType[]
  timeRange?: { from?: number; to?: number }
  permissionScope?: string | string[]
  /**
   * Exact metadata filters. Keys may target top-level metadata or dotted nested paths.
   * Array metadata values match when they contain the requested scalar.
   */
  metadata?: Record<string, string | number | boolean>
}

export interface KnowledgeSearchHit {
  chunk: KnowledgeChunk
  document: KnowledgeDocument
  score: number
  citation: {
    documentId: string
    chunkId: string
    title: string
    sourceUri?: string
    sourceType: KnowledgeSourceType
    updatedAt: number
  }
}

export interface KnowledgeSearchResult {
  status: 'ok' | 'degraded' | 'unavailable'
  hits: KnowledgeSearchHit[]
  degradedReason?: string
}

export interface BuildContextInput extends KnowledgeSearchInput {
  tokenBudget: number
  maxChunks?: number
  dedupe?: boolean
}

export interface BuildContextResult {
  status: 'ok' | 'degraded' | 'unavailable'
  contextText: string
  chunks: KnowledgeSearchHit[]
  tokenEstimate: number
  citations: KnowledgeSearchHit['citation'][]
  degradedReason?: string
}

export type ContextScope = 'none' | 'light' | 'session' | 'retrieval'
export type ContextPrivacyLevel = 'normal' | 'sensitive' | 'secret'

export interface ContextSession {
  id: string
  owner: 'corebox' | 'workflow' | 'omni-panel' | 'assistant' | 'system'
  status: 'active' | 'archived' | 'expired'
  objective?: string
  summary?: string
  metadata?: Record<string, any>
  createdAt: number
  updatedAt: number
  archivedAt?: number
}

export interface ContextTurn {
  id: string
  sessionId: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string
  privacyLevel: ContextPrivacyLevel
  tokenEstimate: number
  metadata?: Record<string, any>
  createdAt: number
}

export interface ContextCheckpoint {
  id: string
  sessionId: string
  type:
    | 'session_start'
    | 'session_end'
    | 'task_switch'
    | 'auto_prune'
    | 'manual_reset'
    | 'memory_snapshot'
    | 'compression_snapshot'
  reason: string
  summary?: string
  contextScope: ContextScope
  metadata?: Record<string, any>
  createdAt: number
}

export type ContextContinuationReason =
  | 'archived-session-continuation'
  | 'expired-session-continuation'
  | 'idle-session-continuation'
  | 'continuation-session-missing'

export type ContextContinuationStatus = 'included' | 'excluded' | 'unavailable'

/** Metadata-only description of an explicit continuation across a session boundary. */
export interface ContextContinuationSummary {
  sourceSessionId?: string
  reason: ContextContinuationReason
  status: ContextContinuationStatus
  summarySourceType?: 'compression_snapshot' | 'session_summary'
  summarySourceId?: string
  degradedReason?: string
}

export interface ListContextCheckpointsInput {
  sessionId: string
  type?: ContextCheckpoint['type']
  limit?: number
}

export interface ListContextCheckpointsResult {
  checkpoints: ContextCheckpoint[]
}

export interface CompressionSnapshotMetadata {
  privacyLevel?: ContextPrivacyLevel
  factState?: 'confirmed' | 'inferred' | 'user-rejected'
  confidence?: number
  memoryIds?: string[]
  checkpointId?: string
}

export interface CompressionSnapshot {
  id: string
  sessionId: string
  goal?: string
  currentState?: string
  decisions: string[]
  constraints: string[]
  artifacts: string[]
  openQuestions: string[]
  sourceTurnFrom?: string
  sourceTurnTo?: string
  metadata?: CompressionSnapshotMetadata
  createdAt: number
}

export interface CompressionSnapshotDraft {
  goal?: string
  currentState?: string
  decisions?: string[]
  constraints?: string[]
  artifacts?: string[]
  openQuestions?: string[]
  sourceTurnFrom: string
  sourceTurnTo: string
  metadata?: CompressionSnapshotMetadata
}

export interface CreateCompressionSnapshotInput {
  sessionId: string
  expectedSessionUpdatedAt: number
  snapshot: CompressionSnapshotDraft
}

export type CompressionSnapshotDegradedReason = 'cas-conflict'

export type CreateCompressionSnapshotResult =
  | {
      status: 'created'
      snapshot: CompressionSnapshot
      checkpoint: ContextCheckpoint
      sessionUpdatedAt: number
    }
  | {
      status: 'degraded'
      degradedReason: CompressionSnapshotDegradedReason
      sessionUpdatedAt: number
    }

export interface ListCompressionSnapshotsInput {
  sessionId: string
  limit?: number
}

export interface ListCompressionSnapshotsResult {
  snapshots: CompressionSnapshot[]
}

export interface MemoryItem {
  id: string
  type: 'preference' | 'project' | 'task' | 'knowledge' | 'temporary'
  scope: 'global' | 'workspace' | 'project' | 'session'
  /** Stable canonical scope identifier required for `workspace` / `project` memories. */
  scopeRef?: string
  content: string
  summary: string
  tags: string[]
  confidence: number
  sourceSessionId?: string
  sourceTurnId?: string
  /** Previous memory atomically superseded by this item, when applicable. */
  replacesMemoryId?: string
  privacyLevel: ContextPrivacyLevel
  /** Positive lifetime in milliseconds from the latest saved `updatedAt`. */
  ttl?: number
  enabled: boolean
  createdAt: number
  updatedAt: number
  lastUsedAt?: number
  usageCount: number
}

export interface MemoryTombstone {
  id: string
  memoryId: string
  reason: string
  createdAt: number
}

export type MemoryListStatus = 'all' | 'enabled' | 'disabled'

export interface ListMemoriesInput {
  query?: string
  scope?: MemoryItem['scope']
  scopeRef?: string
  type?: MemoryItem['type']
  status?: MemoryListStatus
  offset?: number
  limit?: number
}

export interface ListMemoriesResult {
  memories: MemoryItem[]
  offset: number
  limit: number
  hasMore: boolean
}

export interface SetMemoryEnabledInput {
  memoryId: string
  enabled: boolean
}

export interface SetMemoryEnabledResult {
  memoryId: string
  enabled: boolean
  updatedAt: number
}

export interface EvaluateMemoryInput {
  content: string
  type?: MemoryItem['type']
  scope?: MemoryItem['scope']
  scopeRef?: string
  summary?: string
  tags?: string[]
  confidence?: number
  sourceSessionId?: string
  sourceTurnId?: string
  privacyLevel?: ContextPrivacyLevel
  ttl?: number
  metadata?: Record<string, any>
}

export interface MemoryPolicyCandidate {
  type: MemoryItem['type']
  scope: MemoryItem['scope']
  scopeRef?: string
  summary: string
  tags: string[]
  confidence: number
  sourceSessionId?: string
  sourceTurnId?: string
  privacyLevel: ContextPrivacyLevel
  ttl?: number
}

export interface EvaluateMemoryResult {
  status: 'suggested' | 'rejected' | 'needs_review'
  reason: string
  candidate?: MemoryPolicyCandidate
  /** Host-issued fingerprint binding the normalized evaluated payload. */
  fingerprint?: string
}

export interface ContextPackage {
  id: string
  sessionId: string
  scope: ContextScope
  traceId?: string
  tokenBudget: number
  tokenEstimate: number
  items: Array<{
    sourceType: 'current_input' | 'recent_turn' | 'summary' | 'memory' | 'retrieval'
    sourceId: string
    reason: string
    content: string
    tokenEstimate: number
    metadata?: Record<string, any>
  }>
  metadata?: Record<string, any>
  createdAt: number
}

export interface ContextPackageLog {
  id: string
  sessionId: string
  scope: ContextScope
  traceId?: string
  tokenBudget: number
  tokenEstimate: number
  items: Array<{
    sourceType: 'current_input' | 'recent_turn' | 'summary' | 'memory' | 'retrieval'
    sourceId: string
    reason: string
    tokenEstimate: number
    metadata?: Record<string, any>
  }>
  metadata?: Record<string, any>
  createdAt: number
}

export interface ListContextPackageLogsInput {
  sessionId?: string
  traceId?: string
  limit?: number
}

export interface ListContextPackageLogsResult {
  logs: ContextPackageLog[]
}

export interface PrepareContextTurnInput {
  owner?: ContextSession['owner']
  sessionId?: string
  input: string
  objective?: string
  explicitScope?: ContextScope
  /** Optional active workspace scope reference for strict `workspace` memory recall. */
  workspaceScopeRef?: string
  /** Optional active project scope reference for strict `project` memory recall. */
  projectScopeRef?: string
  /** Optional canonical `workspace:<id>` or `project:<id>` scope reference. */
  scopeRef?: string
  continueSession?: boolean
  /** Force a fresh session boundary even when the input is not an explicit reset phrase. */
  startNewSession?: boolean
  privacyLevel?: ContextPrivacyLevel
  tokenBudget?: number
  traceId?: string
  metadata?: Record<string, any>
}

export interface PrepareContextTurnResult {
  session: ContextSession
  turn: ContextTurn
  checkpoint?: ContextCheckpoint
  package: ContextPackage
  continuation?: ContextContinuationSummary
}

export type IntelligenceContextMode = 'new' | 'continue' | 'stateless'

export interface IntelligenceContextExecutionIntent {
  mode: IntelligenceContextMode
  /** Session ownership boundary used by the host context store. */
  owner?: ContextSession['owner']
  sessionId?: string
  scope?: Exclude<ContextScope, 'none'>
  /** Optional active workspace scope reference for strict `workspace` memory recall. */
  workspaceScopeRef?: string
  /** Optional active project scope reference for strict `project` memory recall. */
  projectScopeRef?: string
  /** Optional canonical `workspace:<id>` or `project:<id>` scope reference. */
  scopeRef?: string
  objective?: string
  tokenBudget?: number
  traceId?: string
}

/** Host-owned request that never accepts caller-supplied history as trusted context. */
export interface IntelligenceContextExecutionRequest {
  capabilityId: string
  input: string
  payload: IntelligenceChatPayload
  options?: IntelligenceInvokeOptions
  context: IntelligenceContextExecutionIntent
}

/** Metadata-only context summary safe to return to a plugin or renderer. */
export interface IntelligenceContextExecutionSummary {
  mode: IntelligenceContextMode
  scope: ContextScope
  sessionId?: string
  turnId?: string
  packageId?: string
  traceId?: string
  checkpoint?: Pick<ContextCheckpoint, 'id' | 'type' | 'reason'>
  continuation?: ContextContinuationSummary
  itemCount: number
  tokenBudget: number
  tokenEstimate: number
  sourceTypes: ContextPackage['items'][number]['sourceType'][]
  retrievalItemCount: number
  citationCount: number
  degradedReason?: string
}

export interface IntelligenceContextExecutionResult<T = unknown> {
  invocation: IntelligenceInvokeResult<T>
  context: IntelligenceContextExecutionSummary
}

export type IntelligenceContextStreamEvent<T = unknown> = IntelligenceStreamEvent<T> & {
  context?: IntelligenceContextExecutionSummary
}

export interface MemoryReplacementInput {
  type: MemoryItem['type']
  scope: MemoryItem['scope']
  scopeRef?: string
  content: string
  summary?: string
  tags?: string[]
  confidence?: number
  sourceSessionId?: string
  sourceTurnId?: string
  privacyLevel?: ContextPrivacyLevel
  /** Positive lifetime in milliseconds; saving the item restarts the lifetime. */
  ttl?: number
  enabled?: boolean
}

export interface MemoryUpsertInput extends MemoryReplacementInput {
  id?: string
}

export interface ReplaceMemoryInput {
  memoryId: string
  expectedUpdatedAt: number
  evaluationFingerprint: string
  replacement: MemoryReplacementInput
}

export interface ReplaceMemoryResult {
  memory: MemoryItem
  tombstone: MemoryTombstone
}

// ============================================================================
// Prompt Workflow System
// ============================================================================

export type PromptVariableType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'file' | 'image'

export interface PromptVariable {
  name: string
  type: PromptVariableType
  description?: string
  required?: boolean
  default?: any
  validation?: {
    minLength?: number
    maxLength?: number
    pattern?: string
    enum?: any[]
    min?: number
    max?: number
  }
}

export interface PromptTemplate {
  id: string
  name: string
  description?: string
  template: string
  variables: PromptVariable[]
  category?: string
  tags?: string[]
  version?: string
  author?: string
  createdAt?: number
  updatedAt?: number
}

export type IntelligencePromptScope = 'global' | 'capability' | 'provider'

export type IntelligencePromptStatus = 'active' | 'deprecated'

export interface IntelligencePromptRecord {
  id: string
  version: string
  template: string
  name?: string
  description?: string
  variablesSchema?: PromptVariable[]
  scope: IntelligencePromptScope
  status: IntelligencePromptStatus
  capabilityId?: string
  providerId?: string
  channel?: 'stable' | 'latest'
  tags?: string[]
  metadata?: Record<string, any>
  createdAt?: number
  updatedAt?: number
}

export interface IntelligencePromptBinding {
  capabilityId: string
  promptId: string
  promptVersion?: string
  channel?: 'stable' | 'latest'
  providerId?: string
  metadata?: Record<string, any>
}

export interface IntelligencePromptRegistryQuery {
  scope?: IntelligencePromptScope
  capabilityId?: string
  providerId?: string
  status?: IntelligencePromptStatus
  limit?: number
}

export interface IntelligencePromptBindingQuery {
  capabilityId?: string
}

export interface IntelligencePromptRegistryUpsertPayload {
  record: IntelligencePromptRecord
}

export interface IntelligencePromptRegistryDeletePayload {
  id: string
  version?: string
}

export interface IntelligencePromptBindingUpsertPayload {
  binding: IntelligencePromptBinding
}

export interface IntelligencePromptBindingDeletePayload {
  capabilityId: string
  providerId?: string
}

export interface IntelligencePromptRegistryListResponse {
  prompts: IntelligencePromptRecord[]
}

export interface IntelligencePromptBindingListResponse {
  bindings: IntelligencePromptBinding[]
}

export const TUFF_INTELLIGENCE_AGENT_TRACE_CONTRACT_VERSION = 3 as const

export interface PromptStep {
  id: string
  name: string
  type: 'prompt' | 'condition' | 'loop' | 'parallel' | 'transform' | 'api-call'
  config: PromptStepConfig
  next?: string | PromptStepCondition[]
  onError?: 'fail' | 'skip' | 'retry' | string
  retryConfig?: {
    maxRetries: number
    delay: number
    backoff?: 'linear' | 'exponential'
  }
}

export interface PromptStepConfig {
  // For prompt type
  templateId?: string
  template?: string
  variables?: Record<string, any>
  capabilityId?: string
  modelPreference?: string[]
  // For condition type
  condition?: string
  // For loop type
  items?: string
  maxIterations?: number
  // For parallel type
  branches?: string[]
  // For transform type
  transform?: string
  // For api-call type
  url?: string
  method?: string
  headers?: Record<string, string>
  body?: any
}

export interface PromptStepCondition {
  condition: string
  next: string
}

export interface PromptWorkflow {
  id: string
  name: string
  description?: string
  version?: string
  steps: PromptStep[]
  entryPoint: string
  variables: PromptVariable[]
  outputs?: string[]
  metadata?: Record<string, any>
  createdAt?: number
  updatedAt?: number
}

export interface PromptWorkflowExecution {
  id: string
  workflowId: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
  startedAt: number
  completedAt?: number
  inputs: Record<string, any>
  outputs?: Record<string, any>
  steps: Array<{
    stepId: string
    status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped'
    startedAt?: number
    completedAt?: number
    input?: any
    output?: any
    error?: string
  }>
  error?: string
}

export interface PromptWorkflowContext {
  execution: PromptWorkflowExecution
  variables: Record<string, any>
  stepResults: Record<string, any>
  currentStep?: string
}

// ============================================================================
// TuffIntelligence Orchestration
// ============================================================================

export type TuffIntelligenceSessionStatus =
  | 'idle'
  | 'planning'
  | 'planned'
  | 'executing'
  | 'reflecting'
  | 'finalizing'
  | 'waiting_approval'
  | 'paused_disconnect'
  | 'resuming'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type TuffIntelligenceActionStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface TuffIntelligenceActionNode {
  id: string
  type: 'intent' | 'plan' | 'tool' | 'agent' | 'capability' | 'reflect' | 'finalize' | 'result'
  title: string
  status: TuffIntelligenceActionStatus
  capabilityId?: string
  toolId?: string
  input?: unknown
  output?: unknown
  error?: string
  parentId?: string
  metadata?: Record<string, any>
  createdAt: number
  updatedAt?: number
}

export interface TuffIntelligenceActionGraph {
  sessionId: string
  nodes: TuffIntelligenceActionNode[]
  edges: Array<{
    from: string
    to: string
    kind?: 'sequence' | 'dependency' | 'reflection'
  }>
  version: number
  updatedAt: number
}

export interface TuffIntelligenceTurn {
  id: string
  sessionId: string
  status: TuffIntelligenceSessionStatus
  objective?: string
  userInput?: string
  plannerModel?: string
  executionModel?: string
  actionIds: string[]
  reflection?: string
  error?: string
  metadata?: Record<string, any>
  startedAt: number
  completedAt?: number
}

export interface TuffIntelligenceSession {
  id: string
  status: TuffIntelligenceSessionStatus
  pauseReason?: 'client_disconnect' | 'heartbeat_timeout' | 'manual_pause' | 'system_preempted'
  lastEventSeq?: number
  lastCheckpointAt?: number
  resumeHint?: string
  objective?: string
  context?: Record<string, any>
  metadata?: Record<string, any>
  currentTurnId?: string
  createdAt: number
  updatedAt: number
}

export interface TuffIntelligenceTraceEvent {
  id: string
  sessionId: string
  seq?: number
  turnId?: string
  type:
    | 'session.started'
    | 'session.resumed'
    | 'session.paused'
    | 'session.cancelled'
    | 'plan.created'
    | 'plan.updated'
    | 'execution.started'
    | 'execution.completed'
    | 'execution.failed'
    | 'tool.called'
    | 'tool.completed'
    | 'tool.approval_required'
    | 'tool.approved'
    | 'tool.rejected'
    | 'reflection.completed'
    | 'state.snapshot'
  level: 'debug' | 'info' | 'warn' | 'error'
  message: string
  payload?: Record<string, any>
  timestamp: number
}

export interface TuffIntelligenceApprovalTicket {
  id: string
  sessionId: string
  turnId?: string
  actionId?: string
  toolId: string
  riskLevel: 'low' | 'medium' | 'high' | 'critical'
  reason: string
  status: 'pending' | 'approved' | 'rejected'
  requestedAt: number
  resolvedAt?: number
  resolvedBy?: string
  metadata?: Record<string, any>
}

export interface TuffIntelligenceStateSnapshot {
  sessionId: string
  status: TuffIntelligenceSessionStatus
  currentTurn?: TuffIntelligenceTurn
  actionGraph: TuffIntelligenceActionGraph
  pendingApprovals: TuffIntelligenceApprovalTicket[]
  lastTraceEvent?: TuffIntelligenceTraceEvent
  updatedAt: number
}

export interface TuffIntelligenceAgentSession extends TuffIntelligenceSession {}

export interface TuffIntelligenceAgentAction extends TuffIntelligenceActionNode {}

export interface TuffIntelligenceAgentPlan {
  sessionId: string
  turnId: string
  objective: string
  actions: TuffIntelligenceAgentAction[]
  metadata?: Record<string, any>
}

export interface TuffIntelligenceAgentTraceEvent extends TuffIntelligenceTraceEvent {
  contractVersion?: 3
}

export interface IntelligenceAgentStreamEvent {
  type:
    | 'stream.started'
    | 'stream.heartbeat'
    | 'replay.started'
    | 'replay.finished'
    | 'done'
    | 'error'
    | TuffIntelligenceAgentTraceEvent['type']
  sessionId: string
  timestamp: number
  seq?: number
  replay?: boolean
  turnId?: string
  payload?: Record<string, any>
  message?: string
  detail?: Record<string, any>
}

// ============================================================================
// Agent System
// ============================================================================

/**
 * Tool definition for an AI agent.
 */
export interface IntelligenceAgentTool {
  /** Tool name. */
  name: string
  /** Tool description. */
  description: string
  /** Parameter schema. */
  parameters: {
    type: 'object'
    properties: Record<
      string,
      {
        type: string
        description?: string
        enum?: any[]
        required?: boolean
      }
    >
    required?: string[]
  }
  /** Handler function name. */
  handler?: string
}

/**
 * Payload for agent capability.
 */
export interface IntelligenceAgentPayload {
  /** Task description. */
  task: string
  /** Available tools. */
  tools?: IntelligenceAgentTool[]
  /** Additional context. */
  context?: string
  /** Maximum iterations. */
  maxIterations?: number
  /** Conversation memory. */
  memory?: Array<{ role: string; content: string }>
  /** Constraints for the agent. */
  constraints?: string[]
}

/**
 * Result from agent capability.
 */
export interface IntelligenceAgentResult {
  /** Final result. */
  result: string
  /** Reasoning steps. */
  steps: Array<{
    thought: string
    action?: string
    actionInput?: any
    observation?: string
  }>
  /** Tool call history. */
  toolCalls: Array<{
    tool: string
    input: any
    output: any
  }>
  /** Number of iterations. */
  iterations: number
}

/**
 * SDK configuration.
 */
export interface IntelligenceSDKConfig {
  /** Provider configurations. */
  providers: IntelligenceProviderConfig[]
  /** Default strategy ID. */
  defaultStrategy: string
  /** Enable audit logging. */
  enableAudit: boolean
  /** Enable result caching. */
  enableCache: boolean
  /** Enable quota management. */
  enableQuota?: boolean
  /** Cache expiration in seconds. */
  cacheExpiration?: number
  /** Capability routing configurations. */
  capabilities?: Record<string, IntelligenceCapabilityRoutingConfig>
  /** Prompt registry records. */
  promptRegistry?: IntelligencePromptRecord[]
  /** Capability prompt bindings. */
  promptBindings?: IntelligencePromptBinding[]
}

/**
 * Strategy configuration.
 */
export interface IntelligenceStrategyConfig {
  /** Strategy ID. */
  id: string
  /** Strategy name. */
  name: string
  /** Strategy type. */
  type: 'rule-based' | 'adaptive' | 'custom'
  /** Strategy rules. */
  rules?: any
  /** Strategy priority. */
  priority?: number
}

/**
 * Audit log entry.
 */
export interface IntelligenceAuditLog {
  /** Trace ID. */
  traceId: string
  /** Timestamp. */
  timestamp: number
  /** Capability ID. */
  capabilityId: string
  /** Provider ID. */
  provider: string
  /** Model used. */
  model: string
  /** Prompt hash. */
  promptHash?: string
  /** Caller identifier. */
  caller?: string
  /** Usage information. */
  usage: IntelligenceUsageInfo
  /** Latency in milliseconds. */
  latency: number
  /** Success status. */
  success: boolean
  /** Error message. */
  error?: string
}

/**
 * Provider binding for a capability.
 */
export interface IntelligenceCapabilityProviderBinding {
  /** Provider ID. */
  providerId: string
  /** Specific models to use. */
  models?: string[]
  /** Priority for selection. */
  priority?: number
  /** Whether binding is enabled. */
  enabled?: boolean
  /** Additional metadata. */
  metadata?: Record<string, any>
}

/**
 * Routing configuration for a capability.
 */
export interface IntelligenceCapabilityRoutingConfig {
  /** Display label. */
  label?: string
  /** Description. */
  description?: string
  /** Provider bindings. */
  providers: IntelligenceCapabilityProviderBinding[]
  /** Prompt template. */
  promptTemplate?: string
  /** Prompt binding reference. */
  promptBinding?: IntelligencePromptBinding
  /** Test resource directory. */
  testResourceDir?: string
  /** Additional metadata. */
  metadata?: Record<string, any>
}

/**
 * Persisted SDK configuration.
 */
export interface IntelligenceSDKPersistedConfig {
  /** Provider configurations. */
  providers: IntelligenceProviderConfig[]
  /** Global configuration. */
  globalConfig: {
    defaultStrategy: string
    enableAudit: boolean
    enableCache: boolean
    enableQuota?: boolean
    cacheExpiration?: number
  }
  /** Capability configurations. */
  capabilities?: Record<string, IntelligenceCapabilityRoutingConfig>
  /** Prompt registry records. */
  promptRegistry?: IntelligencePromptRecord[]
  /** Capability prompt bindings. */
  promptBindings?: IntelligencePromptBinding[]
  /** Configuration version. */
  version: number
}

/**
 * Provider adapter interface.
 */
export interface IntelligenceProviderAdapter {
  /** Provider type. */
  readonly type: IntelligenceProviderType
  /**
   * Whether `chatStream` sends `payload.tools` on the provider's own wire and reports the model's
   * calls as `tool-start` / `tool-input-end` part events. Absent means no: the SDK then carries
   * tools in the prompt instead.
   */
  readonly supportsNativeTools?: boolean
  /**
   * Per-call override for `supportsNativeTools`, for providers whose wire depends on how the turn
   * is routed (for example, `PiCliProvider` reuses an HTTP API endpoint under non-CLI schedulers
   * and only spawns a CLI binary under its own scheduler). When present, this takes precedence
   * over `supportsNativeTools`.
   */
  supportsNativeToolsFor?: (options: IntelligenceInvokeOptions) => boolean
  /** Get provider configuration. */
  getConfig: () => IntelligenceProviderConfig
  /** Update provider configuration. */
  updateConfig: (config: Partial<IntelligenceProviderConfig>) => void
  /** Check if provider is enabled. */
  isEnabled: () => boolean

  // Core text capabilities
  chat: (
    payload: IntelligenceChatPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<string>>
  chatStream: (
    payload: IntelligenceChatPayload,
    options: IntelligenceInvokeOptions,
  ) => AsyncGenerator<IntelligenceStreamChunk>
  embedding: (
    payload: IntelligenceEmbeddingPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<number[]>>
  translate: (
    payload: IntelligenceTranslatePayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<string>>
  summarize?: (
    payload: IntelligenceSummarizePayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<string>>
  rewrite?: (
    payload: IntelligenceRewritePayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<string>>
  grammarCheck?: (
    payload: IntelligenceGrammarCheckPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceGrammarCheckResult>>

  // Code capabilities
  codeGenerate?: (
    payload: IntelligenceCodeGeneratePayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceCodeGenerateResult>>
  codeExplain?: (
    payload: IntelligenceCodeExplainPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceCodeExplainResult>>
  codeReview?: (
    payload: IntelligenceCodeReviewPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceCodeReviewResult>>
  codeRefactor?: (
    payload: IntelligenceCodeRefactorPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceCodeRefactorResult>>
  codeDebug?: (
    payload: IntelligenceCodeDebugPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceCodeDebugResult>>

  // Analysis capabilities
  intentDetect?: (
    payload: IntelligenceIntentDetectPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceIntentDetectResult>>
  sentimentAnalyze?: (
    payload: IntelligenceSentimentAnalyzePayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceSentimentAnalyzeResult>>
  contentExtract?: (
    payload: IntelligenceContentExtractPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceContentExtractResult>>
  keywordsExtract?: (
    payload: IntelligenceKeywordsExtractPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceKeywordsExtractResult>>
  classification?: (
    payload: IntelligenceClassificationPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceClassificationResult>>

  // Vision capabilities
  visionOcr: (
    payload: IntelligenceVisionOcrPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceVisionOcrResult>>
  imageCaption?: (
    payload: IntelligenceImageCaptionPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceImageCaptionResult>>
  imageAnalyze?: (
    payload: IntelligenceImageAnalyzePayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceImageAnalyzeResult>>
  imageTranslateE2e?: (
    payload: IntelligenceImageTranslateE2ePayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceImageTranslateE2eResult>>
  imageGenerate?: (
    payload: IntelligenceImageGeneratePayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceImageGenerateResult>>
  imageEdit?: (
    payload: IntelligenceImageEditPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceImageEditResult>>

  // Audio capabilities
  tts?: (
    payload: IntelligenceTTSPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceTTSResult>>
  stt?: (
    payload: IntelligenceSTTPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceSTTResult>>
  audioTranscribe?: (
    payload: IntelligenceAudioTranscribePayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceAudioTranscribeResult>>

  // RAG & Search capabilities
  ragQuery?: (
    payload: IntelligenceRAGQueryPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceRAGQueryResult>>
  semanticSearch?: (
    payload: IntelligenceSemanticSearchPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceSemanticSearchResult>>
  rerank?: (
    payload: IntelligenceRerankPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceRerankResult>>

  // Agent capabilities
  agent?: (
    payload: IntelligenceAgentPayload,
    options: IntelligenceInvokeOptions,
  ) => Promise<IntelligenceInvokeResult<IntelligenceAgentResult>>
}

/**
 * Provider manager adapter interface.
 */
export interface IntelligenceProviderManagerAdapter {
  /** Clear all providers. */
  clear: () => void
  /** Register provider from configuration. */
  registerFromConfig: (config: IntelligenceProviderConfig) => IntelligenceProviderAdapter
  /** Get all enabled providers. */
  getEnabled: () => IntelligenceProviderAdapter[]
  /** Get provider by ID. */
  get: (providerId: string) => IntelligenceProviderAdapter | undefined
  /** Create provider instance. */
  createProviderInstance: (config: IntelligenceProviderConfig) => IntelligenceProviderAdapter
}

export type ProviderManagerAdapter = IntelligenceProviderManagerAdapter

/**
 * Global SDK configuration.
 */
export interface IntelligenceGlobalConfig {
  /** Default strategy ID. */
  defaultStrategy: string
  /** Enable audit logging. */
  enableAudit: boolean
  /** Enable result caching. */
  enableCache: boolean
  /** Enable quota management. */
  enableQuota?: boolean
  /** Cache expiration in seconds. */
  cacheExpiration?: number
  /** Maximum retry attempts. */
  maxRetries?: number
  /** Default timeout in milliseconds. */
  defaultTimeout?: number
  /** Enable logging. */
  enableLogging?: boolean
  /** Log level. */
  logLevel?: 'debug' | 'info' | 'warn' | 'error'
  /** Enable caching. */
  enableCaching?: boolean
  /** Cache size limit. */
  cacheSize?: number
  /** Fallback strategy. */
  fallbackStrategy?: 'next-available' | 'fail-fast' | 'round-robin'
  /** Allow parallel requests. */
  parallelRequests?: boolean
}

/**
 * Test result structure.
 */
export interface IntelligenceTestResult {
  /** Whether test succeeded. */
  success: boolean
  /** Stable machine-readable result code. */
  code?: string
  /** Result message. */
  message?: string
  /** Latency in milliseconds. */
  latency?: number
  /** Test timestamp. */
  timestamp: number
}

export type TestResult = IntelligenceTestResult

/**
 * Capability configuration for SDK.
 */
export interface IntelligenceCapabilityConfig {
  /** Capability ID. */
  id: string
  /** Display label. */
  label: string
  /** Description. */
  description?: string
  /** Provider bindings. */
  providers: IntelligenceCapabilityProviderBinding[]
  /** Prompt template. */
  promptTemplate?: string
  /** Prompt binding reference. */
  promptBinding?: IntelligencePromptBinding
  /** Test resource directory. */
  testResourceDir?: string
  /** Additional metadata. */
  metadata?: Record<string, any>
}

/**
 * Storage data structure for SDK.
 */
export interface IntelligenceStorageData {
  /** Provider configurations. */
  providers: IntelligenceProviderConfig[]
  /** Global configuration. */
  globalConfig: IntelligenceGlobalConfig
  /** Capability configurations. */
  capabilities: Record<string, IntelligenceCapabilityConfig>
  /** Prompt registry records. */
  promptRegistry?: IntelligencePromptRecord[]
  /** Capability prompt bindings. */
  promptBindings?: IntelligencePromptBinding[]
  /** Data version. */
  version: number
}

/**
 * Default provider configurations.
 */
export const DEFAULT_PROVIDERS: IntelligenceProviderConfig[] = [
  {
    id: 'openai-default',
    type: IntelligenceProviderType.OPENAI,
    name: 'OpenAI',
    enabled: false,
    priority: 1,
    timeout: 30000,
    rateLimit: {},
  },
  {
    id: 'anthropic-default',
    type: IntelligenceProviderType.ANTHROPIC,
    name: 'Anthropic',
    enabled: false,
    priority: 2,
    timeout: 30000,
    rateLimit: {},
  },
  {
    id: 'deepseek-default',
    type: IntelligenceProviderType.DEEPSEEK,
    name: 'DeepSeek',
    enabled: false,
    priority: 2,
    timeout: 30000,
    rateLimit: {},
  },
  {
    id: 'siliconflow-default',
    type: IntelligenceProviderType.SILICONFLOW,
    name: 'SiliconFlow',
    enabled: false,
    priority: 2,
    baseUrl: 'https://api.siliconflow.cn/v1',
    timeout: 30000,
    rateLimit: {},
  },
  {
    id: TUFF_NEXUS_PROVIDER_ID,
    type: IntelligenceProviderType.CUSTOM,
    name: 'Tuff Nexus',
    enabled: false,
    priority: 1,
    baseUrl: `${NEXUS_BASE_URL}/v1`,
    models: [{ id: 'gpt-4o' }, { id: 'gpt-4o-mini' }],
    defaultModel: 'gpt-4o-mini',
    timeout: 30000,
    rateLimit: {},
    capabilities: [
      'text.chat',
      'text.translate',
      'text.summarize',
      'text.rewrite',
      'vision.ocr',
      'image.translate.e2e',
      'audio.stt',
    ],
    metadata: {
      origin: 'tuff-nexus',
    },
  },
  {
    id: 'local-default',
    type: IntelligenceProviderType.LOCAL,
    name: 'Local Model',
    enabled: false,
    priority: 3,
    models: [],
    baseUrl: 'http://localhost:11434',
    timeout: 60000,
    rateLimit: {},
  },
]

export const DEFAULT_GLOBAL_CONFIG: IntelligenceGlobalConfig = {
  defaultStrategy: 'adaptive-default',
  // On for new installs (audit rebuild D8). Usage is counted either way; this only decides whether
  // each call also keeps a metadata-only detail row. Existing persisted values are never rewritten.
  enableAudit: true,
  enableCache: true,
  enableQuota: true,
  cacheExpiration: 3600,
}

export const DEFAULT_CAPABILITIES: Record<string, IntelligenceCapabilityConfig> = {
  'text.chat': {
    id: 'text.chat',
    label: '对话 / Chat',
    description: '通用对话、问答、助理类能力',
    providers: [
      { providerId: TUFF_NEXUS_PROVIDER_ID, priority: 1, enabled: false },
      { providerId: 'openai-default', priority: 2, enabled: false },
      { providerId: 'anthropic-default', priority: 3, enabled: false },
      { providerId: 'deepseek-default', priority: 4, enabled: true },
      { providerId: 'siliconflow-default', priority: 5, enabled: true },
    ],
  },
  'embedding.generate': {
    id: 'embedding.generate',
    label: 'Embedding / 向量生成',
    description: '为向量检索/摘要生成 embedding',
    providers: [
      {
        providerId: 'siliconflow-default',
        models: ['netease-youdao/bce-embedding-base_v1', 'BAAI/bge-m3'],
        priority: 1,
        enabled: true,
      },
      {
        providerId: 'openai-default',
        models: ['text-embedding-3-small', 'text-embedding-3-large'],
        priority: 2,
        enabled: false,
      },
    ],
  },
  'vision.ocr': {
    id: 'vision.ocr',
    label: '图像 OCR / Image Recognition',
    description: '识别截图、图片中的文字并生成关键词',
    promptTemplate: '你是 OCR 助手，识别图片所有文本，生成 keywords 数组（5 个以内）辅助搜索。',
    testResourceDir: 'intelligence/test-capability/ocr',
    providers: [
      {
        providerId: 'siliconflow-default',
        models: ['deepseek-ai/DeepSeek-OCR', 'THUDM/GLM-4.1V-9B-Thinking'],
        priority: 1,
        enabled: true,
      },
      {
        providerId: 'openai-default',
        models: ['gpt-4o', 'gpt-4o-mini'],
        priority: 2,
        enabled: false,
      },
      {
        providerId: 'anthropic-default',
        models: ['claude-3-5-sonnet-20241022'],
        priority: 3,
        enabled: false,
      },
    ],
  },
  'image.translate.e2e': {
    id: 'image.translate.e2e',
    label: '图片翻译 / Image Translation',
    description: '将图片中的文字翻译并返回译后图片',
    providers: [{ providerId: TUFF_NEXUS_PROVIDER_ID, priority: 1, enabled: false }],
  },
  'text.translate': {
    id: 'text.translate',
    label: '翻译 / Translation',
    description: '多语言文本翻译',
    promptTemplate: '你是专业翻译助手。请将以下文本翻译成 {{targetLang}}，只返回译文，不要解释。',
    providers: [
      { providerId: TUFF_NEXUS_PROVIDER_ID, priority: 1, enabled: false },
      { providerId: 'deepseek-default', priority: 2, enabled: true },
      { providerId: 'openai-default', priority: 3, enabled: false },
      { providerId: 'anthropic-default', priority: 4, enabled: false },
    ],
  },
  'text.summarize': {
    id: 'text.summarize',
    label: '摘要 / Summarization',
    description: '生成文本内容的简洁摘要',
    promptTemplate: '请用简洁的语言总结以下内容的核心要点，不超过 {{maxLength}} 字。',
    providers: [
      { providerId: TUFF_NEXUS_PROVIDER_ID, priority: 1, enabled: false },
      { providerId: 'deepseek-default', priority: 2, enabled: true },
      { providerId: 'openai-default', priority: 3, enabled: false },
      { providerId: 'anthropic-default', priority: 4, enabled: false },
    ],
  },
  'text.rewrite': {
    id: 'text.rewrite',
    label: '改写 / Rewrite',
    description: '按指定风格、语气或受众改写文本',
    promptTemplate: '请按 {{style}} 风格、{{tone}} 语气改写以下文本，并尽量保留原意。',
    providers: [
      { providerId: TUFF_NEXUS_PROVIDER_ID, priority: 1, enabled: false },
      { providerId: 'deepseek-default', priority: 2, enabled: true },
      { providerId: 'openai-default', priority: 3, enabled: false },
      { providerId: 'anthropic-default', priority: 4, enabled: false },
    ],
  },
  'text.grammar': {
    id: 'text.grammar',
    label: '语法检查 / Grammar Check',
    description: '检查并修正拼写、语法、标点和表达问题',
    promptTemplate: '检查以下文本的拼写、语法、标点和表达问题，返回修正文本与问题列表。',
    providers: [
      { providerId: 'deepseek-default', priority: 1, enabled: true },
      { providerId: 'openai-default', priority: 2, enabled: false },
      { providerId: 'anthropic-default', priority: 3, enabled: false },
    ],
  },
  'text.classify': {
    id: 'text.classify',
    label: '文本分类 / Text Classification',
    description: '将文本归入指定分类，支持单标签或多标签',
    promptTemplate:
      '根据给定分类对文本进行分类，返回 JSON：{predictions: [{category: string, confidence: number}], explanation: string}',
    providers: [
      { providerId: 'deepseek-default', priority: 1, enabled: true },
      { providerId: 'openai-default', priority: 2, enabled: false },
      { providerId: 'anthropic-default', priority: 3, enabled: false },
    ],
  },
  'intent.detect': {
    id: 'intent.detect',
    label: '意图识别 / Intent Detection',
    description: '识别用户查询的意图类型（搜索、打开、计算等）',
    promptTemplate: '分析用户输入的意图，返回 JSON 格式：{intent: string, confidence: number, entities: string[]}',
    providers: [
      { providerId: TUFF_NEXUS_PROVIDER_ID, priority: 1, enabled: false },
      { providerId: 'deepseek-default', priority: 2, enabled: true },
      { providerId: 'openai-default', priority: 3, enabled: false },
    ],
  },
  'code.generate': {
    id: 'code.generate',
    label: '代码生成 / Code Generation',
    description: '根据需求生成代码片段',
    promptTemplate: '你是编程助手。根据需求生成 {{language}} 代码，包含注释说明。',
    providers: [
      { providerId: TUFF_NEXUS_PROVIDER_ID, priority: 1, enabled: false },
      {
        providerId: 'deepseek-default',
        models: ['deepseek-coder'],
        priority: 2,
        enabled: true,
      },
      {
        providerId: 'openai-default',
        models: ['gpt-4o'],
        priority: 3,
        enabled: false,
      },
    ],
  },
  'code.explain': {
    id: 'code.explain',
    label: '代码解释 / Code Explanation',
    description: '解释代码的功能和逻辑',
    promptTemplate: '你是编程导师。用通俗易懂的语言解释这段代码的功能、逻辑和关键点。',
    providers: [
      { providerId: TUFF_NEXUS_PROVIDER_ID, priority: 1, enabled: false },
      {
        providerId: 'deepseek-default',
        models: ['deepseek-coder'],
        priority: 2,
        enabled: true,
      },
      { providerId: 'anthropic-default', priority: 3, enabled: false },
    ],
  },
  'content.extract': {
    id: 'content.extract',
    label: '内容提取 / Content Extraction',
    description: '从文本中提取关键信息（日期、人名、地点等）',
    promptTemplate: '从文本中提取关键信息，返回 JSON 格式：{dates: [], people: [], locations: [], keywords: []}',
    providers: [
      { providerId: TUFF_NEXUS_PROVIDER_ID, priority: 1, enabled: false },
      { providerId: 'deepseek-default', priority: 2, enabled: true },
      { providerId: 'openai-default', priority: 3, enabled: false },
    ],
  },
  'sentiment.analyze': {
    id: 'sentiment.analyze',
    label: '情感分析 / Sentiment Analysis',
    description: '分析文本的情感倾向（积极/消极/中性）',
    promptTemplate:
      '分析文本情感倾向，返回 JSON：{sentiment: "positive"|"negative"|"neutral", score: 0-1, keywords: []}',
    providers: [
      { providerId: TUFF_NEXUS_PROVIDER_ID, priority: 1, enabled: false },
      { providerId: 'deepseek-default', priority: 2, enabled: true },
      { providerId: 'openai-default', priority: 3, enabled: false },
    ],
  },
  'code.review': {
    id: 'code.review',
    label: '代码审查 / Code Review',
    description: '审查代码，发现潜在问题、最佳实践和改进建议',
    promptTemplate: '作为资深代码审查员，审查以下代码。关注：1) 潜在bug 2) 性能问题 3) 安全隐患 4) 最佳实践 5) 可读性',
    providers: [
      { providerId: TUFF_NEXUS_PROVIDER_ID, priority: 1, enabled: false },
      {
        providerId: 'deepseek-default',
        models: ['deepseek-coder'],
        priority: 2,
        enabled: true,
      },
      { providerId: 'anthropic-default', priority: 3, enabled: false },
      {
        providerId: 'openai-default',
        models: ['gpt-4o'],
        priority: 4,
        enabled: false,
      },
    ],
  },
  'code.refactor': {
    id: 'code.refactor',
    label: '代码重构 / Code Refactor',
    description: '在保持行为不变的前提下重构代码',
    promptTemplate: '重构以下代码以提升可读性、可维护性或性能，并说明关键变化。',
    providers: [
      {
        providerId: 'deepseek-default',
        models: ['deepseek-coder'],
        priority: 1,
        enabled: true,
      },
      { providerId: 'anthropic-default', priority: 2, enabled: false },
      {
        providerId: 'openai-default',
        models: ['gpt-4o'],
        priority: 3,
        enabled: false,
      },
    ],
  },
  'code.debug': {
    id: 'code.debug',
    label: '代码调试 / Code Debugging',
    description: '分析错误、定位根因并给出修复建议',
    promptTemplate: '分析以下代码和错误信息，返回根因、修复代码与预防建议。',
    providers: [
      {
        providerId: 'deepseek-default',
        models: ['deepseek-coder'],
        priority: 1,
        enabled: true,
      },
      { providerId: 'anthropic-default', priority: 2, enabled: false },
      {
        providerId: 'openai-default',
        models: ['gpt-4o'],
        priority: 3,
        enabled: false,
      },
    ],
  },
  'keywords.extract': {
    id: 'keywords.extract',
    label: '关键词提取 / Keyword Extraction',
    description: '从文本中提取关键词和短语',
    promptTemplate: '从文本中提取最重要的关键词，返回 JSON 数组：{keywords: [{term: string, relevance: number}]}',
    providers: [
      { providerId: TUFF_NEXUS_PROVIDER_ID, priority: 1, enabled: false },
      { providerId: 'deepseek-default', priority: 2, enabled: true },
      { providerId: 'openai-default', priority: 3, enabled: false },
    ],
  },
  'audio.stt': {
    id: 'audio.stt',
    label: '语音转文字 / Speech-to-Text',
    description: '将语音音频转换为文本',
    providers: [
      {
        providerId: 'siliconflow-default',
        models: ['FunAudioLLM/SenseVoiceSmall'],
        priority: 1,
        enabled: true,
      },
      {
        providerId: 'openai-default',
        models: ['whisper-1', 'gpt-4o-transcribe'],
        priority: 2,
        enabled: false,
      },
      {
        providerId: TUFF_NEXUS_PROVIDER_ID,
        models: [NEXUS_AUDIO_TRANSCRIBE_MODEL],
        priority: 3,
        enabled: false,
      },
    ],
  },
  'audio.asr': {
    id: 'audio.asr',
    label: '实时语音识别 / Realtime ASR',
    description: '将麦克风实时语音转换为文本',
    providers: [],
  },
  'audio.transcribe': {
    id: 'audio.transcribe',
    label: '音频转录 / Audio Transcription',
    description: '将语音转换为文字（支持多语言）',
    providers: [
      {
        providerId: 'siliconflow-default',
        models: ['FunAudioLLM/SenseVoiceSmall'],
        priority: 1,
        enabled: true,
      },
      {
        providerId: 'openai-default',
        models: ['whisper-1', 'gpt-4o-transcribe'],
        priority: 2,
        enabled: false,
      },
    ],
  },
  'audio.tts': {
    id: 'audio.tts',
    label: '语音合成 / Text-to-Speech',
    description: '将文字转换为自然语音（Beta）',
    providers: [
      {
        providerId: 'siliconflow-default',
        models: ['fnlp/MOSS-TTSD-v0.5'],
        priority: 2,
        enabled: false,
      },
      {
        providerId: 'openai-default',
        models: ['tts-1', 'tts-1-hd'],
        priority: 3,
        enabled: false,
      },
    ],
  },
  'image.caption': {
    id: 'image.caption',
    label: '图像标题 / Image Captioning',
    description: '为图片生成描述性标题',
    promptTemplate: '生成简洁准确的图片描述（中英文），捕捉主要内容和氛围。',
    providers: [
      {
        providerId: 'siliconflow-default',
        models: ['THUDM/GLM-4.1V-9B-Thinking'],
        priority: 1,
        enabled: true,
      },
      {
        providerId: 'openai-default',
        models: ['gpt-4o', 'gpt-4o-mini'],
        priority: 2,
        enabled: false,
      },
      {
        providerId: 'anthropic-default',
        models: ['claude-3-5-sonnet-20241022'],
        priority: 3,
        enabled: false,
      },
    ],
  },
  'image.analyze': {
    id: 'image.analyze',
    label: '图像分析 / Image Analysis',
    description: '深度分析图像内容、物体、场景和上下文',
    promptTemplate: '详细分析图片，包括：物体识别、场景理解、颜色分析、构图评估。返回结构化结果。',
    providers: [
      {
        providerId: 'siliconflow-default',
        models: ['THUDM/GLM-4.1V-9B-Thinking'],
        priority: 1,
        enabled: true,
      },
      {
        providerId: 'openai-default',
        models: ['gpt-4o'],
        priority: 2,
        enabled: false,
      },
      {
        providerId: 'anthropic-default',
        models: ['claude-3-5-sonnet-20241022'],
        priority: 3,
        enabled: false,
      },
    ],
  },
  'image.generate': {
    id: 'image.generate',
    label: '图像生成 / Image Generation',
    description: '根据文本提示生成图片',
    providers: [
      {
        providerId: 'siliconflow-default',
        models: ['Kwai-Kolors/Kolors'],
        priority: 1,
        enabled: true,
      },
      {
        providerId: 'openai-default',
        models: ['gpt-image-1'],
        priority: 2,
        enabled: false,
      },
    ],
  },
  'image.edit': {
    id: 'image.edit',
    label: '图像编辑 / Image Editing',
    description: '根据提示编辑、修复或局部重绘图片',
    providers: [
      {
        providerId: 'openai-default',
        models: ['gpt-image-1'],
        priority: 1,
        enabled: false,
      },
    ],
  },
  'rag.query': {
    id: 'rag.query',
    label: 'RAG 问答 / RAG Query',
    description: '结合检索上下文回答问题',
    providers: [],
  },
  'search.semantic': {
    id: 'search.semantic',
    label: '语义搜索 / Semantic Search',
    description: '按语义相似度检索文档或片段',
    providers: [],
  },
  'search.rerank': {
    id: 'search.rerank',
    label: '搜索重排 / Search Rerank',
    description: '按查询相关性重排候选文档',
    providers: [],
  },
  'workflow.execute': {
    id: 'workflow.execute',
    label: '工作流执行 / Workflow Execution',
    description: '执行多步骤提示词、工具或 Agent 工作流',
    providers: [],
  },
  'agent.run': {
    id: 'agent.run',
    label: 'Agent 执行 / Agent Run',
    description: '运行具备工具访问能力的自主 AI Agent',
    providers: [],
  },
}

export interface CapabilityTestResult {
  success: boolean
  message?: string
  latency?: number
  provider?: string
  model?: string
  usage?: IntelligenceUsageInfo
  tokensPerSecond?: number
  stability?: {
    status: 'stable' | 'slow' | 'unstable' | 'unknown'
    score?: number
    summary: string
    signals?: string[]
  }
  reasoning?: string
  textPreview?: string
  timestamp: number
}

export interface CapabilityBinding extends IntelligenceCapabilityProviderBinding {
  provider?: IntelligenceProviderConfig
}
