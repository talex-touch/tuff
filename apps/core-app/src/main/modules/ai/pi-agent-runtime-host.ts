import type {
  AiAgentProfile,
  AiAutomationPolicy,
  AiOrchestratorEvent,
  AiOrchestratorExecuteRequest,
  AiOrchestratorRunRecord,
  AiSessionHistoryMessage
} from '@talex-touch/utils/types/ai-orchestrator'
import type {
  IntelligenceChatTool,
  IntelligenceMessage,
  IntelligenceMessageAttachment,
  IntelligenceMessageToolCall,
  IntelligenceReasoningEffort,
  IntelligenceReasoningEffortDecision
} from '@talex-touch/utils/types/intelligence'

import type { UtilityProcess } from 'electron'
import type {
  PiRuntimeChildPayload,
  PiRuntimeRunRecord,
  PiRuntimeModelRequest,
  PiRuntimeModelResponse,
  PiRuntimeParentMessage,
  PiRuntimeRunEvent,
  PiRuntimeRunResult,
  PiRuntimeStartPayload,
  PiRuntimeSteerItem,
  PiRuntimeToolRequest,
  PiRuntimeToolResponse
} from './pi-agent-runtime-protocol'
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { app, utilityProcess } from 'electron'
import { createLogger } from '../../utils/logger'
import { AgentPermission, type McpFailureReason } from '@talex-touch/utils'
import { readMcpFailureReason } from './intelligence-mcp-failure'
import { agentManager, toolRegistry } from './agents'
import { markSchedulerProfileAuthority } from './intelligence-invoke-purpose'
import { tuffIntelligence } from './intelligence-sdk'
import { toolGatewayModule } from '../tool-gateway'
import { intelligenceMcpRegistry } from './intelligence-mcp-registry'
import { CLI_PROFILE_PROVIDER_MAP } from './providers/pi-cli-runtime'
import { PI_RUNTIME_PROTOCOL_VERSION, PI_RUNTIME_SERVICE_NAME } from './pi-agent-runtime-protocol'
import { AiStreamFrameCoalescer } from './ai-stream-coalescer'
import { PiModelStreamBuffer } from './pi-model-stream-buffer'
import {
  createApprovalRequiredError,
  createInterruptedToolCallError,
  createRunCancelledError,
  createRunInterruptedError,
  createRunFailedError,
  createRunUsageLimitedError,
  isInterruptedToolCallMessage,
  isPiRuntimeControlError,
  parseApprovalRequirement
} from './pi-agent-runtime-control-error'
import {
  describeToolFailure,
  formatStableToolError,
  projectToolError,
  projectToolErrorCode,
  type StableToolErrorCode
} from './tool-error-projection'
/** Main-only execution context. It is never accepted from renderer metadata or sent to the worker. */
export interface PiWorkspaceAuthority {
  readonly conversationId: string
  readonly turnId: string
  readonly projectId: string | null
  readonly providerId?: string
  readonly model?: string
  readonly reasoningEffort?: IntelligenceReasoningEffort
  readonly history: AiSessionHistoryMessage[]
  readonly modelAttachments?: IntelligenceMessageAttachment[]
  readonly assertAuthority: () => Promise<void>
  readonly onRunCreated?: (run: AiOrchestratorRunRecord) => Promise<void>
  readonly onRunActive?: (runId: string) => Promise<void> | void
  readonly onRunResult?: (run: AiOrchestratorRunRecord, failureDetail?: string) => Promise<void>
  readonly onEvent?: (event: PiRuntimeRunEvent) => Promise<void>
}
import { isUsageLimitError } from './usage-ledger/usage-limits'
import { projectRunFailureDetail } from './run-failure-detail'

export type PiRuntimeToolCallOutcome = {
  error?: string
  output?: unknown
  failureReason?: McpFailureReason
}

interface ActiveRunContext {
  run: AiOrchestratorRunRecord
  request: AiOrchestratorExecuteRequest
  profile: AiAgentProfile
  allowedToolIds: Set<string>
  consumedApprovalFingerprints: Set<string>
  controller: AbortController
  toolCalls: Map<string, Promise<PiRuntimeToolCallOutcome>>
  resolve: (result: PiRuntimeRunResult) => void
  reject: (error: Error) => void
  timeout: NodeJS.Timeout
  workspace?: PiWorkspaceAuthority
  pendingEvents: Promise<void>
  /**
   * The user's usage limit refused one of this run's model requests. The worker is only told the
   * request failed (its protocol carries no codes); a run that then fails is failed as refused.
   */
  usageLimitRefused: boolean
  /**
   * Why the latest model request failed, redacted. The worker is only told the request failed (its
   * protocol carries no reasons), so the host keeps the reason for the run that fails next.
   */
  modelFailureDetail: string | undefined
  /**
   * The host already streamed this model request's text to the workspace, chunk by chunk. The
   * worker then replays the whole response as one `text_delta` through `run.event`; forwarding it
   * too would append the answer twice. Reset by each model request, consumed by the first replay.
   */
  textStreamedByHost: boolean
  /** Main-side attachments keyed by steer id; image bytes stay in Main and never cross worker IPC. */
  steerAttachments: Map<string, IntelligenceMessageAttachment[]>
}

export interface PiAgentRuntimeHostOptions {
  onEvent?: (event: PiRuntimeRunEvent) => void | Promise<void>
  /**
   * An agent message of the run ended: the run's log gains one record. Called in order with the
   * run's events, and a tool request waits for it, so the assistant turn that asked for a tool is
   * logged before that tool runs. Must not throw: a record that cannot be kept costs the run its
   * place to resume from, never the run.
   */
  onRecord?: (runId: string, record: PiRuntimeRunRecord) => void | Promise<void>
  loadToolCallResult?: (
    runId: string,
    toolCallId: string,
    toolId: string
  ) => Promise<PiRuntimeToolCallOutcome | undefined>
  persistToolCallResult?: (
    runId: string,
    toolCallId: string,
    result: PiRuntimeToolCallOutcome
  ) => Promise<void>
  beginToolCall?: (
    runId: string,
    toolCallId: string,
    toolId: string,
    input: unknown
  ) => Promise<'execute' | 'interrupted'>
  onApprovalConsumed?: (runId: string, fingerprint: string) => void | Promise<void>
}

const runtimeLog = createLogger('Intelligence').child('PiRuntimeHost')

const MODEL_REQUEST_FAILED = 'MODEL_REQUEST_FAILED: Model request failed.'

function stableToolFailure(
  code: StableToolErrorCode,
  failureReason?: McpFailureReason
): PiRuntimeToolCallOutcome {
  return {
    error: formatStableToolError(projectToolErrorCode(code)),
    ...(failureReason ? { failureReason } : {})
  }
}

function mcpFailureReasonFromErrorCode(
  code: StableToolErrorCode | undefined
): McpFailureReason | undefined {
  if (code === 'MCP_SERVER_UNAVAILABLE') return 'server-unavailable'
  if (code === 'MCP_TOOL_FAILED') return 'tool-failed'
  return undefined
}

function resolveMcpStableErrorCode(
  failureReason: McpFailureReason | undefined,
  fallbackCode?: StableToolErrorCode
): StableToolErrorCode {
  if (failureReason === 'server-unavailable') return 'MCP_SERVER_UNAVAILABLE'
  if (failureReason === 'tool-failed') return 'MCP_TOOL_FAILED'
  return fallbackCode ?? 'TOOL_EXECUTION_FAILED'
}

function projectRuntimeToolFailure(error: unknown): string {
  return formatStableToolError(projectToolError(error))
}

const MAX_TOOL_OUTPUT_CONTAINER_ENTRIES = 100
const MAX_TOOL_OUTPUT_DEPTH = 8
const MAX_TOOL_OUTPUT_NODES = 512
const MAX_TOOL_OUTPUT_STRING_CHARS = 16_000
const MAX_SERIALIZED_TOOL_OUTPUT_CHARS = 64 * 1024
const REDACTED_TOOL_OUTPUT_ACCESSOR = Symbol('redacted-tool-output-accessor')

interface ToolOutputSanitizationState {
  inspectedNodes: number
}

/**
 * How long the forked worker gets to post `runtime.ready`.
 *
 * Generous next to what readiness actually costs (module load and a single message) and far
 * below the run timeout, which defaults to ten minutes -- the point is that a stuck worker
 * surfaces as an error in seconds rather than as a request that never returns.
 */
const READY_TIMEOUT_MS = 30_000

function canonicalToolInput(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(canonicalToolInput)
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== 'toolCallId')
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, canonicalToolInput(nested)])
  )
}

function approvalFingerprint(request: PiRuntimeToolRequest): string {
  return createHash('sha256')
    .update(`${request.toolId}:${JSON.stringify(canonicalToolInput(request.input))}`)
    .digest('hex')
}

/** A worker `message_update` that carries assistant text, as opposed to reasoning or tool deltas. */
function isTextDeltaEvent(event: PiRuntimeRunEvent): boolean {
  if (event.type !== 'message_update') return false
  const update = event.payload?.assistantMessageEvent
  return (
    typeof update === 'object' &&
    update !== null &&
    'type' in update &&
    update.type === 'text_delta'
  )
}

function readBoundedToolOutputEntries(
  value: object
): Array<[key: string, value: unknown]> | undefined {
  try {
    return Object.keys(value)
      .slice(0, MAX_TOOL_OUTPUT_CONTAINER_ENTRIES)
      .map((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        return [
          key,
          descriptor && 'value' in descriptor ? descriptor.value : REDACTED_TOOL_OUTPUT_ACCESSOR
        ]
      })
  } catch {
    return undefined
  }
}

function readBoundedToolOutputArray(value: unknown[]): unknown[] | undefined {
  try {
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length')
    if (
      !lengthDescriptor ||
      !('value' in lengthDescriptor) ||
      typeof lengthDescriptor.value !== 'number' ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0
    ) {
      return undefined
    }

    const length = Math.min(lengthDescriptor.value, MAX_TOOL_OUTPUT_CONTAINER_ENTRIES)
    return Array.from({ length }, (_, index) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
      if (!descriptor) return undefined
      return 'value' in descriptor ? descriptor.value : REDACTED_TOOL_OUTPUT_ACCESSOR
    })
  } catch {
    return undefined
  }
}

function isPlainToolOutputRecord(value: object): boolean {
  try {
    const prototype = Object.getPrototypeOf(value)
    return prototype === null || prototype === Object.prototype
  } catch {
    return false
  }
}

function sanitizeToolOutputValue(
  value: unknown,
  depth: number,
  state: ToolOutputSanitizationState
): unknown {
  state.inspectedNodes += 1
  if (state.inspectedNodes > MAX_TOOL_OUTPUT_NODES || depth > MAX_TOOL_OUTPUT_DEPTH) {
    return '[truncated]'
  }
  if (typeof value === 'string') {
    return value.slice(0, MAX_TOOL_OUTPUT_STRING_CHARS)
  }
  if (typeof value === 'function' || typeof value === 'symbol') return undefined
  if (typeof value === 'bigint') return value.toString()
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    const items = readBoundedToolOutputArray(value)
    if (!items) return '[unreadable]'
    return items.map((item) =>
      item === REDACTED_TOOL_OUTPUT_ACCESSOR
        ? '[unreadable]'
        : sanitizeToolOutputValue(item, depth + 1, state)
    )
  }
  if (value instanceof String || value instanceof Number || value instanceof Boolean) {
    return value.valueOf()
  }
  if (!isPlainToolOutputRecord(value)) {
    if (value instanceof Error) {
      return value.message || String(value)
    }
    return String(value)
  }
  const entries = readBoundedToolOutputEntries(value)
  if (!entries) return '[unreadable]'
  return Object.fromEntries(
    entries.map(([key, nested]) => {
      const safeKey = key.slice(0, 256)
      return [
        safeKey,
        nested === REDACTED_TOOL_OUTPUT_ACCESSOR
          ? '[unreadable]'
          : sanitizeToolOutputValue(nested, depth + 1, state)
      ]
    })
  )
}

export function sanitizeToolOutputForRuntime(value: unknown, depth = 0): unknown {
  return sanitizeToolOutputValue(value, depth, { inspectedNodes: 0 })
}

function serializeToolOutput(value: unknown): unknown {
  const sanitized = sanitizeToolOutputForRuntime(value)
  try {
    const serialized = JSON.stringify(sanitized)
    if (serialized === undefined) return null
    if (serialized.length <= MAX_SERIALIZED_TOOL_OUTPUT_CHARS) return sanitized
    return `${serialized.slice(0, MAX_SERIALIZED_TOOL_OUTPUT_CHARS)}…[truncated]`
  } catch {
    return '[unserializable tool output]'
  }
}

function resolveWorkerPath(): string {
  const candidates = new Set<string>([
    path.join(__dirname, 'pi-agent-runtime-worker.js'),
    path.resolve(process.cwd(), 'out', 'main', 'pi-agent-runtime-worker.js')
  ])
  if (process.resourcesPath) {
    candidates.add(
      path.join(
        process.resourcesPath,
        'app.asar.unpacked',
        'out',
        'main',
        'pi-agent-runtime-worker.js'
      )
    )
    candidates.add(
      path.join(process.resourcesPath, 'app.asar', 'out', 'main', 'pi-agent-runtime-worker.js')
    )
    candidates.add(path.join(process.resourcesPath, 'out', 'main', 'pi-agent-runtime-worker.js'))
  }
  const workerPath = Array.from(candidates).find((candidate) => existsSync(candidate))
  if (!workerPath) {
    throw new Error(`Pi runtime worker not found: ${Array.from(candidates).join(', ')}`)
  }
  return workerPath
}

function createRestrictedEnvironment(): NodeJS.ProcessEnv {
  const allowedKeys = [
    'HOME',
    'USERPROFILE',
    'PATH',
    'PATHEXT',
    'TMPDIR',
    'TMP',
    'TEMP',
    'LANG',
    'LC_ALL',
    'NODE_ENV'
  ]
  const env: NodeJS.ProcessEnv = {}
  for (const key of allowedKeys) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

/**
 * The text of a message's content. Tool calls are not text: they travel as `toolCalls`, so their
 * blocks contribute nothing here.
 */
function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return JSON.stringify(content ?? null)
  return content
    .map((block: unknown) => {
      if (block === null || typeof block !== 'object') return String(block)
      if (!('type' in block)) return JSON.stringify(block)
      if (block.type === 'text' && 'text' in block) return String(block.text || '')
      if (block.type === 'thinking' && 'thinking' in block) return String(block.thinking || '')
      if (block.type === 'image' || block.type === 'toolCall') return ''
      return JSON.stringify(block)
    })
    .filter((text) => text !== '')
    .join('\n')
}

/** The calls an assistant message made: its `toolCall` content blocks, with their ids. */
function toolCallsFromContent(content: unknown): IntelligenceMessageToolCall[] {
  if (!Array.isArray(content)) return []
  const calls: IntelligenceMessageToolCall[] = []
  for (const block of content as unknown[]) {
    if (block === null || typeof block !== 'object') continue
    if (!('type' in block) || block.type !== 'toolCall') continue
    if (!('id' in block) || typeof block.id !== 'string') continue
    if (!('name' in block) || typeof block.name !== 'string') continue
    const args = 'arguments' in block ? block.arguments : undefined
    calls.push({
      id: block.id,
      name: block.name,
      arguments:
        args !== null && typeof args === 'object' && !Array.isArray(args)
          ? Object.fromEntries(Object.entries(args))
          : {}
    })
  }
  return calls
}

/** The tools the worker offered, as the chat tools a provider takes (a JSON Schema each). */
function toChatTools(tools: PiRuntimeModelRequest['tools']): IntelligenceChatTool[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters:
      tool.parameters !== null && typeof tool.parameters === 'object'
        ? Object.fromEntries(Object.entries(tool.parameters))
        : { type: 'object' }
  }))
}

/**
 * The conversation as structured messages: an assistant turn keeps the calls it made, and a tool
 * result keeps the id of the call it answers. Whether that goes to the provider as native fields
 * or as the text protocol is the SDK's decision, made per provider.
 */
function normalizeModelMessages(
  request: PiRuntimeModelRequest,
  modelAttachments?: IntelligenceMessageAttachment[],
  steerAttachments?: ReadonlyMap<string, IntelligenceMessageAttachment[]>
): IntelligenceMessage[] {
  const messages: IntelligenceMessage[] = []
  if (request.systemPrompt.trim()) {
    messages.push({ role: 'system', content: request.systemPrompt.trim() })
  }

  // Bind the turn's own attachments to the last non-steer user prompt so mid-turn steer messages
  // never hijack the initial turn's images. Steer messages carry their own attachments by steerId.
  const lastPromptUser = request.messages.findLastIndex(
    (raw) =>
      raw !== null &&
      typeof raw === 'object' &&
      'role' in raw &&
      raw.role === 'user' &&
      !('steerId' in raw && typeof raw.steerId === 'string' && raw.steerId.length > 0)
  )
  for (const [index, raw] of request.messages.entries()) {
    if (raw === null || typeof raw !== 'object' || !('role' in raw)) continue
    const content = 'content' in raw ? raw.content : undefined
    if (raw.role === 'system' || raw.role === 'user') {
      const steerId =
        'steerId' in raw && typeof raw.steerId === 'string' && raw.steerId.length > 0
          ? raw.steerId
          : undefined
      const attachments = steerId
        ? steerAttachments?.get(steerId)
        : index === lastPromptUser
          ? modelAttachments
          : undefined
      messages.push({
        role: raw.role,
        content: textFromContent(content),
        ...(attachments?.length ? { attachments } : {})
      })
    } else if (raw.role === 'assistant') {
      const toolCalls = toolCallsFromContent(content)
      messages.push({
        role: 'assistant',
        content: textFromContent(content),
        ...(toolCalls.length > 0 ? { toolCalls } : {})
      })
    } else if (raw.role === 'toolResult') {
      messages.push({
        role: 'tool',
        content: textFromContent(content),
        ...('toolCallId' in raw && typeof raw.toolCallId === 'string'
          ? { toolCallId: raw.toolCallId }
          : {})
      })
    }
  }
  return messages
}

function canonicalPolicyPath(input: string): string {
  let cursor = path.resolve(input)
  const suffix: string[] = []
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    suffix.unshift(path.basename(cursor))
    cursor = parent
  }
  const canonicalRoot = existsSync(cursor) ? realpathSync.native(cursor) : cursor
  return path.resolve(canonicalRoot, ...suffix)
}

function assertAutomationToolPolicy(policy: AiAutomationPolicy, input: unknown, cwd: string): void {
  const allowedPaths = policy.allowedPaths.map((root) => canonicalPolicyPath(root))
  const allowedTargets = policy.allowedNetworkTargets.map((target) => {
    try {
      return new URL(target.includes('://') ? target : `https://${target}`).hostname.toLowerCase()
    } catch {
      return target.toLowerCase()
    }
  })
  const stack: Array<{ key: string; value: unknown }> = [{ key: '', value: input }]
  const visited = new WeakSet<object>()
  while (stack.length > 0) {
    const current = stack.pop()!
    if (typeof current.value === 'string') {
      if (/(?:path|file|folder|directory|cwd|root|source|destination)$/i.test(current.key)) {
        const candidate = canonicalPolicyPath(path.resolve(cwd, current.value))
        const allowed = allowedPaths.some((root) => {
          const relative = path.relative(root, candidate)
          return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
        })
        if (!allowed) throw new Error(`Path ${candidate} is outside the automation policy`)
      }
      if (/(?:url|uri|endpoint|host|domain)$/i.test(current.key)) {
        let hostname = current.value.toLowerCase()
        try {
          hostname = new URL(
            current.value.includes('://') ? current.value : `https://${current.value}`
          ).hostname.toLowerCase()
        } catch {
          // The raw host value is checked below.
        }
        const allowed = allowedTargets.some(
          (target) => hostname === target || hostname.endsWith(`.${target}`)
        )
        if (!allowed) throw new Error(`Network target ${hostname} is outside the automation policy`)
      }
      continue
    }
    if (!current.value || typeof current.value !== 'object' || visited.has(current.value)) continue
    visited.add(current.value)
    if (Array.isArray(current.value)) {
      for (const value of current.value) stack.push({ key: current.key, value })
      continue
    }
    for (const [key, value] of Object.entries(current.value)) stack.push({ key, value })
  }
}

export class PiAgentRuntimeHost {
  private child: UtilityProcess | null = null
  private readyPromise: Promise<void> | null = null
  private readyResolve: (() => void) | null = null
  private readyReject: ((error: Error) => void) | null = null
  private readyTimeout: ReturnType<typeof setTimeout> | null = null
  private readonly activeRuns = new Map<string, ActiveRunContext>()
  private readonly onEvent?: PiAgentRuntimeHostOptions['onEvent']
  private readonly onRecord?: PiAgentRuntimeHostOptions['onRecord']
  private readonly loadToolCallResult?: PiAgentRuntimeHostOptions['loadToolCallResult']
  private readonly persistToolCallResult?: PiAgentRuntimeHostOptions['persistToolCallResult']
  private readonly beginToolCall?: PiAgentRuntimeHostOptions['beginToolCall']
  private readonly onApprovalConsumed?: PiAgentRuntimeHostOptions['onApprovalConsumed']
  private shuttingDown = false
  private ready = false
  private restartAttempts = 0
  private restartTimer: NodeJS.Timeout | null = null

  constructor(options: PiAgentRuntimeHostOptions = {}) {
    this.onEvent = options.onEvent
    this.onRecord = options.onRecord
    this.loadToolCallResult = options.loadToolCallResult
    this.persistToolCallResult = options.persistToolCallResult
    this.beginToolCall = options.beginToolCall
    this.onApprovalConsumed = options.onApprovalConsumed
  }

  isReady(): boolean {
    return this.ready
  }

  isRunActive(runId: string): boolean {
    return this.activeRuns.has(runId)
  }

  private clearReadyTimeout(): void {
    if (!this.readyTimeout) return
    clearTimeout(this.readyTimeout)
    this.readyTimeout = null
  }

  async start(): Promise<void> {
    if (this.child && this.readyPromise) return this.readyPromise
    if (!app.isReady()) throw new Error('Pi runtime can only start after Electron app ready')

    const workerPath = resolveWorkerPath()
    this.shuttingDown = false
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject
    })
    // A worker that spawns but never posts runtime.ready leaves this promise pending forever:
    // the process is alive so no 'exit' fires, and execute() awaits start() before arming its
    // own run timeout, so every call hangs with nothing to rescue it (#766). Bounded here, and
    // the child is killed so the exit path can run its normal cleanup.
    this.readyTimeout = setTimeout(() => {
      this.readyTimeout = null
      const error = new Error(`Pi runtime was not ready within ${READY_TIMEOUT_MS}ms`)
      runtimeLog.error('Pi runtime readiness timed out')
      this.readyReject?.(error)
      this.readyResolve = null
      this.readyReject = null
      this.child?.kill()
    }, READY_TIMEOUT_MS)
    const child = utilityProcess.fork(workerPath, [], {
      cwd: app.getPath('userData'),
      env: createRestrictedEnvironment(),
      stdio: 'pipe',
      serviceName: PI_RUNTIME_SERVICE_NAME
    })
    this.child = child
    child.on('message', (message) => {
      void this.handleMessage(message as PiRuntimeParentMessage).catch(() => {
        runtimeLog.error('Failed to handle Pi runtime message')
        child.kill()
      })
    })
    child.on('spawn', () => {
      runtimeLog.info('Pi runtime utility process spawned', { meta: { pid: child.pid } })
    })
    child.on('exit', (code) => {
      this.handleExit(code)
    })
    child.on('error', () => {
      runtimeLog.error('Pi runtime utility process fatal error')
    })
    child.stdout?.on('data', () => {
      runtimeLog.debug('Pi runtime utility process emitted stdout')
    })
    child.stderr?.on('data', () => {
      runtimeLog.warn('Pi runtime utility process emitted stderr')
    })
    return this.readyPromise
  }

  async execute(
    payload: PiRuntimeStartPayload,
    workspace?: PiWorkspaceAuthority
  ): Promise<PiRuntimeRunResult> {
    await this.start()
    if (!this.child) throw new Error('Pi runtime is unavailable')
    if (this.activeRuns.has(payload.run.id)) {
      throw new Error(`Run ${payload.run.id} is already active`)
    }

    const timeoutMs = Math.max(
      1_000,
      payload.request.timeoutMs || payload.profile.timeoutMs || 10 * 60 * 1000
    )
    return await new Promise<PiRuntimeRunResult>((resolve, reject) => {
      const controller = new AbortController()
      const timeout = setTimeout(() => {
        if (!this.activeRuns.has(payload.run.id)) return
        this.cancel(payload.run.id)
        this.settleRun(payload.run.id, new Error(`Pi runtime timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.activeRuns.set(payload.run.id, {
        run: payload.run,
        request: payload.request,
        profile: payload.profile,
        allowedToolIds: new Set(payload.tools.map((tool) => tool.id)),
        consumedApprovalFingerprints: new Set(),
        controller,
        toolCalls: new Map(),
        resolve,
        reject,
        timeout,
        workspace,
        pendingEvents: Promise.resolve(),
        usageLimitRefused: false,
        modelFailureDetail: undefined,
        textStreamedByHost: false,
        steerAttachments: new Map()
      })
      try {
        this.post({ type: 'run.start', payload })
      } catch (error) {
        // The entry and its timer are registered before the post so an immediate reply can find
        // them. post() throws when the child has gone away between the check above and here,
        // and postMessage throws on a payload that is not structured-cloneable. Rejecting alone
        // left the run id wedged -- every retry hit 'already active' -- and the timer still
        // fired later into settleRun on a promise that had already rejected (#767).
        clearTimeout(timeout)
        this.activeRuns.delete(payload.run.id)
        reject(error instanceof Error ? error : new Error(String(error)))
        return
      }
      if (workspace?.onRunActive) {
        void Promise.resolve()
          .then(() => workspace.onRunActive?.(payload.run.id))
          .catch(() => undefined)
      }
    })
  }

  cancel(runId: string): boolean {
    const context = this.activeRuns.get(runId)
    if (!context) return false
    context.controller.abort()
    if (this.child) this.post({ type: 'run.cancel', runId })
    return true
  }

  /**
   * Replace the active run's pending mid-turn steer queue in the worker. Pending items are drained
   * by pi-agent-core at the next tool/step boundary (`agent-loop.js` `getSteeringMessages`).
   */
  syncSteers(
    runId: string,
    items: PiRuntimeSteerItem[],
    attachmentsById?: ReadonlyMap<string, IntelligenceMessageAttachment[]>
  ): boolean {
    const context = this.activeRuns.get(runId)
    if (!context || context.controller.signal.aborted || !this.child) return false
    if (attachmentsById) {
      for (const [steerId, attachments] of attachmentsById) {
        if (attachments.length > 0) {
          context.steerAttachments.set(steerId, attachments)
        } else {
          context.steerAttachments.delete(steerId)
        }
      }
    }
    try {
      this.post({ type: 'run.steer.sync', runId, items })
      return true
    } catch {
      return false
    }
  }

  async stop(): Promise<void> {
    this.shuttingDown = true
    this.ready = false
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    if (this.child) {
      try {
        this.post({ type: 'runtime.shutdown' })
      } catch {
        // The process may already be gone.
      }
    }
    for (const context of this.activeRuns.values()) {
      clearTimeout(context.timeout)
      context.controller.abort()
      context.reject(createRunInterruptedError())
    }
    this.activeRuns.clear()
    this.clearReadyTimeout()
    this.child?.kill()
    this.child = null
    this.readyPromise = null
    this.readyResolve = null
    this.readyReject = null
  }

  private post(message: PiRuntimeChildPayload): void {
    if (!this.child) throw new Error('Pi runtime is unavailable')
    this.child.postMessage({ ...message, protocolVersion: PI_RUNTIME_PROTOCOL_VERSION })
  }

  private async handleMessage(message: PiRuntimeParentMessage): Promise<void> {
    if (message.protocolVersion !== PI_RUNTIME_PROTOCOL_VERSION) {
      this.child?.kill()
      throw new Error(`Unsupported Pi runtime protocol version: ${String(message.protocolVersion)}`)
    }
    switch (message.type) {
      case 'runtime.ready':
        this.ready = true
        this.restartAttempts = 0
        this.clearReadyTimeout()
        this.readyResolve?.()
        this.readyResolve = null
        this.readyReject = null
        runtimeLog.info('Pi runtime utility process ready')
        return
      case 'runtime.error':
        runtimeLog.error('Pi runtime worker error')
        return
      case 'model.request':
        await this.handleModelRequest(message.payload)
        return
      case 'tool.request':
        await this.handleToolRequest(message.payload)
        return
      case 'run.event': {
        const context = this.activeRuns.get(message.payload.runId)
        if (!context) return
        // The host streamed this response's text itself; the worker's whole-response replay of it
        // is the same text again. Consume the flag on the first replay so a later, host-unstreamed
        // response (text the stream buffer swallowed) still reaches the workspace.
        if (context.textStreamedByHost && isTextDeltaEvent(message.payload)) {
          context.textStreamedByHost = false
          return
        }
        context.pendingEvents = context.pendingEvents.then(async () => {
          await this.onEvent?.(message.payload)
        })
        await context.pendingEvents
        return
      }
      case 'run.record': {
        const context = this.activeRuns.get(message.payload.runId)
        if (!context) return
        context.pendingEvents = context.pendingEvents.then(async () => {
          await this.onRecord?.(message.payload.runId, message.payload.record)
        })
        await context.pendingEvents
        return
      }
      case 'run.completed': {
        const context = this.activeRuns.get(message.payload.runId)
        await context?.pendingEvents
        this.settleRun(
          message.payload.runId,
          context?.controller.signal.aborted ? createRunCancelledError() : undefined,
          message.payload
        )
        return
      }
      case 'run.failed': {
        const context = this.activeRuns.get(message.runId)
        await context?.pendingEvents
        this.settleRun(
          message.runId,
          context?.controller.signal.aborted
            ? createRunCancelledError()
            : context?.usageLimitRefused
              ? createRunUsageLimitedError()
              : createRunFailedError(
                  // The model request that failed is the cause the worker's own message only
                  // paraphrases; fall back to what the worker said when no request failed.
                  context?.modelFailureDetail ?? projectRunFailureDetail(message.error)
                )
        )
        return
      }
      case 'run.cancelled': {
        const context = this.activeRuns.get(message.runId)
        await context?.pendingEvents
        this.settleRun(
          message.runId,
          context?.controller.signal.aborted
            ? createRunCancelledError()
            : new Error('Pi runtime worker reported unexpected cancellation')
        )
      }
    }
  }

  private async handleModelRequest(request: PiRuntimeModelRequest): Promise<void> {
    const context = this.activeRuns.get(request.runId)
    if (!context) {
      this.post({
        type: 'model.response',
        payload: { requestId: request.requestId, runId: request.runId, error: 'Run not found' }
      })
      return
    }

    context.textStreamedByHost = false
    let response: PiRuntimeModelResponse
    try {
      await context.workspace?.assertAuthority()
      let fullText = ''
      let providerName =
        context.workspace?.providerId || CLI_PROFILE_PROVIDER_MAP[context.profile.id]
      let modelName = context.workspace?.model
      let reportedProvider: string | undefined
      let reportedModel: string | undefined
      let reasoningEffort: IntelligenceReasoningEffortDecision | undefined
      let reportedReasoning: IntelligenceReasoningEffortDecision | undefined
      let promptTokens = 0
      let completionTokens = 0
      let totalTokens = 0
      let cost: number | undefined
      let cacheReadTokens: number | undefined
      const nativeToolCalls = new Map<
        string,
        { id: string; name: string; arguments: Record<string, unknown> }
      >()
      const streamCoalescer = new AiStreamFrameCoalescer((kind, delta) => {
        if (!context.workspace || !delta) return
        context.pendingEvents = context.pendingEvents.then(async () => {
          await this.onEvent?.({
            runId: request.runId,
            type: 'message_update',
            payload: {
              assistantMessageEvent: {
                type: kind,
                delta
              }
            }
          })
        })
      })
      const streamBuffer = new PiModelStreamBuffer(
        (deltaText) => {
          if (!context.workspace) return
          if (deltaText) {
            context.textStreamedByHost = true
            streamCoalescer.push('text_delta', deltaText)
          }
        },
        { toolNames: new Set(request.tools.map((tool) => tool.name)) }
      )
      try {
        const streamOptions = markSchedulerProfileAuthority(
          {
            modelPreference: context.workspace?.model
              ? [context.workspace.model]
              : request.modelPreference.length > 0
                ? request.modelPreference
                : undefined,
            ...(context.workspace?.providerId || CLI_PROFILE_PROVIDER_MAP[context.profile.id]
              ? {
                  preferredProviderId:
                    context.workspace?.providerId || CLI_PROFILE_PROVIDER_MAP[context.profile.id]
                }
              : {}),
            ...(context.workspace?.reasoningEffort
              ? { reasoningEffort: context.workspace.reasoningEffort }
              : {}),
            signal: context.controller.signal,
            metadata: {
              caller: 'ai-cli-orchestrator',
              runId: request.runId,
              sessionId: context.run.sessionId,
              step: request.step,
              profileId: context.profile.id
            }
          },
          context.profile.id
        )

        for await (const event of tuffIntelligence.stream<string>(
          'text.chat',
          {
            messages: normalizeModelMessages(
              request,
              context.workspace?.modelAttachments,
              context.steerAttachments
            ),
            ...(request.tools.length > 0 ? { tools: toChatTools(request.tools) } : {})
          },
          streamOptions
        )) {
          if (context.controller.signal.aborted) break

          if (event.type === 'start') {
            if (event.provider) providerName = event.provider
            if (event.model) modelName = event.model
            if (event.reasoningEffort) reasoningEffort = event.reasoningEffort
            if (context.workspace) {
              const startProvider = providerName
              const startModel = modelName
              const startReasoning = reasoningEffort
              reportedProvider = startProvider
              reportedModel = startModel
              reportedReasoning = startReasoning
              context.pendingEvents = context.pendingEvents.then(async () => {
                await this.onEvent?.({
                  runId: request.runId,
                  type: 'provider_response',
                  payload: {
                    provider: startProvider,
                    model: startModel,
                    ...(startReasoning ? { reasoningEffort: startReasoning } : {}),
                    usageReported: false
                  }
                })
              })
            }
          } else if (event.type === 'delta' && event.delta) {
            fullText += event.delta
            streamBuffer.pushDelta(event.delta)
          } else if (event.type === 'part' && event.partEvent) {
            const part = event.partEvent
            if (part.kind === 'reasoning-delta') {
              if (context.workspace && part.delta) {
                streamCoalescer.push('thinking_delta', part.delta)
              }
            } else if (part.kind === 'tool-start') {
              streamBuffer.markTool()
              streamCoalescer.flush()
              nativeToolCalls.set(part.callId, {
                id: part.callId,
                name: part.name,
                arguments: {}
              })
            } else if (part.kind === 'tool-input-end') {
              const existing = nativeToolCalls.get(part.callId)
              if (existing && part.input && typeof part.input === 'object') {
                existing.arguments = part.input as Record<string, unknown>
              }
            }
          } else if (event.type === 'end') {
            streamCoalescer.flush()
            if (event.provider) providerName = event.provider
            if (event.model) modelName = event.model
            if (event.reasoningEffort) reasoningEffort = event.reasoningEffort
          } else if (event.type === 'usage' && event.usage) {
            promptTokens = event.usage.promptTokens ?? promptTokens
            completionTokens = event.usage.completionTokens ?? completionTokens
            totalTokens = event.usage.totalTokens ?? totalTokens
            cost = event.usage.cost ?? cost
            cacheReadTokens = event.usage.cacheReadTokens ?? cacheReadTokens
          }
        }

        streamBuffer.complete()
        streamCoalescer.flush()
      } finally {
        streamCoalescer.dispose()
      }
      const reasoningChanged =
        reasoningEffort?.requested !== reportedReasoning?.requested ||
        reasoningEffort?.applied !== reportedReasoning?.applied ||
        reasoningEffort?.status !== reportedReasoning?.status
      const identityChanged =
        providerName !== reportedProvider || modelName !== reportedModel || reasoningChanged
      if (context.workspace && (totalTokens > 0 || identityChanged)) {
        const finalReasoning = reasoningEffort
        context.pendingEvents = context.pendingEvents.then(async () => {
          await this.onEvent?.({
            runId: request.runId,
            type: 'provider_response',
            payload: {
              provider: providerName,
              model: modelName,
              ...(finalReasoning ? { reasoningEffort: finalReasoning } : {}),
              usageReported: totalTokens > 0,
              ...(totalTokens > 0
                ? {
                    usage: {
                      promptTokens,
                      completionTokens,
                      totalTokens,
                      cacheReadTokens,
                      cost
                    }
                  }
                : {})
            }
          })
        })
      }
      await context.pendingEvents

      response = {
        requestId: request.requestId,
        runId: request.runId,
        text: fullText,
        ...(nativeToolCalls.size > 0 ? { toolCalls: Array.from(nativeToolCalls.values()) } : {}),
        usage: {
          promptTokens,
          completionTokens,
          totalTokens,
          cacheReadTokens,
          cost
        },
        provider: providerName,
        model: modelName
      }
    } catch (error) {
      // The worker's protocol carries no codes, so it is told only that the request failed. The run
      // remembers why when it was the user's usage limit: a run that fails next is failed as refused.
      if (isUsageLimitError(error)) context.usageLimitRefused = true
      context.modelFailureDetail = projectRunFailureDetail(error) || undefined
      response = {
        requestId: request.requestId,
        runId: request.runId,
        error: MODEL_REQUEST_FAILED
      }
    }
    this.post({ type: 'model.response', payload: response })
  }

  private async handleToolRequest(request: PiRuntimeToolRequest): Promise<void> {
    const context = this.activeRuns.get(request.runId)
    // The assistant turn that asked for this tool is logged first (see `onRecord`).
    await context?.pendingEvents
    let response: PiRuntimeToolResponse
    let controlError: Error | undefined
    try {
      if (!context) throw new Error('Run not found')
      let operation = context.toolCalls.get(request.toolCallId)
      if (!operation) {
        operation = this.executeToolCall(context, request)
        context.toolCalls.set(request.toolCallId, operation)
      }
      const outcome = await operation
      response = { requestId: request.requestId, runId: request.runId, ...outcome }
    } catch (error) {
      if (isPiRuntimeControlError(error)) controlError = error
      else runtimeLog.warn(`Pi runtime tool request failed | ${describeToolFailure(error)}`)
      const failureReason = isPiRuntimeControlError(error) ? undefined : readMcpFailureReason(error)
      response = {
        requestId: request.requestId,
        runId: request.runId,
        error: isPiRuntimeControlError(error) ? error.message : projectRuntimeToolFailure(error),
        ...(failureReason ? { failureReason } : {})
      }
    }
    if (!controlError) {
      this.post({ type: 'tool.response', payload: response })
      return
    }
    try {
      this.post({ type: 'tool.response', payload: response })
    } finally {
      try {
        if (this.child) this.post({ type: 'run.cancel', runId: request.runId })
      } finally {
        this.settleRun(request.runId, controlError)
      }
    }
  }

  private async executeToolCall(
    context: ActiveRunContext,
    request: PiRuntimeToolRequest
  ): Promise<PiRuntimeToolCallOutcome> {
    const persisted = await this.loadToolCallResult?.(
      request.runId,
      request.toolCallId,
      request.toolId
    )
    if (persisted) {
      if (persisted.error) {
        if (isInterruptedToolCallMessage(persisted.error, request.toolCallId)) {
          throw createInterruptedToolCallError(request.toolCallId)
        }
        const persistedOutcome = persisted as PiRuntimeToolCallOutcome
        const persistedReason =
          persistedOutcome.failureReason ??
          (persisted.error.startsWith('MCP_SERVER_UNAVAILABLE:')
            ? 'server-unavailable'
            : persisted.error.startsWith('MCP_TOOL_FAILED:')
              ? 'tool-failed'
              : undefined)
        if (persistedReason) {
          return stableToolFailure(resolveMcpStableErrorCode(persistedReason), persistedReason)
        }
        return stableToolFailure('TOOL_EXECUTION_FAILED')
      }
      return {
        output: serializeToolOutput(persisted.output)
      }
    }

    if (context.controller.signal.aborted) return stableToolFailure('TOOL_EXECUTION_ABORTED')
    if (!context.allowedToolIds.has(request.toolId)) {
      return stableToolFailure('TOOL_APPROVAL_DENIED')
    }
    if (request.toolId === 'skill.read' && context.profile.enabledSkillIds.length > 0) {
      const input =
        request.input && typeof request.input === 'object'
          ? (request.input as Record<string, unknown>)
          : {}
      const skillId = typeof input.skillId === 'string' ? input.skillId : ''
      if (!skillId || !context.profile.enabledSkillIds.includes(skillId))
        return stableToolFailure('TOOL_APPROVAL_DENIED')
    }

    const definition = toolRegistry.getTool(request.toolId)
    if (!definition) return stableToolFailure('TOOL_NOT_FOUND')

    const requiredPermissions = new Set((definition.permissions ?? []).map(String))
    if (request.toolId === 'mcp.call' || request.toolId === 'mcp.listTools') {
      const input =
        request.input && typeof request.input === 'object'
          ? (request.input as Record<string, unknown>)
          : {}
      const profileId = typeof input.profileId === 'string' ? input.profileId : ''
      const profile = profileId ? intelligenceMcpRegistry.getProfile(profileId) : undefined
      if (!profile) return stableToolFailure('MCP_SERVER_UNAVAILABLE', 'server-unavailable')
      requiredPermissions.add(
        profile.transport.type === 'stdio'
          ? AgentPermission.SYSTEM_EXEC
          : AgentPermission.NETWORK_ACCESS
      )
    }

    const fingerprint = approvalFingerprint(request)
    let approval: { kind: 'mcp' | 'permission' | 'tool' } | undefined
    const automationPolicy = context.request.metadata?.automationPolicy
    if (automationPolicy && typeof automationPolicy === 'object') {
      const policy = automationPolicy as AiAutomationPolicy
      if (!policy.allowedToolIds.includes(request.toolId)) {
        approval = { kind: 'tool' }
      } else if (request.toolId === 'mcp.call' || request.toolId === 'mcp.listTools') {
        const input =
          request.input && typeof request.input === 'object'
            ? (request.input as Record<string, unknown>)
            : {}
        const profileId = typeof input.profileId === 'string' ? input.profileId : ''
        if (!profileId || !policy.allowedMcpServerIds.includes(profileId)) {
          approval = { kind: 'mcp' }
        }
      }
      if (!approval) {
        try {
          assertAutomationToolPolicy(policy, request.input, context.run.cwd)
        } catch {
          approval = { kind: 'tool' }
        }
      }
    }

    const isFullPermission = toolGatewayModule.getGatewayState().mode === 'full'

    if (!approval && requiredPermissions.size > 0) {
      if (isFullPermission) {
        approval = undefined
      } else if (context.profile.permissionPolicy.mode === 'preauthorized') {
        // Respect review mode: wildcard '*' never grants blanket auto-approval; only explicit
        // scoped permissions listed on the profile satisfy preauthorization.
        const allowed = new Set(
          context.profile.permissionPolicy.allowedPermissions.filter(
            (permission) => permission !== '*'
          )
        )
        const missing = Array.from(requiredPermissions).filter(
          (permission) => !allowed.has(permission)
        )
        if (missing.length > 0) {
          approval = { kind: 'permission' }
        }
      } else {
        approval = { kind: 'permission' }
      }
    }
    if (approval) await this.consumeApproval(context, request, approval, fingerprint)
    await context.workspace?.assertAuthority()

    const startState = await this.beginToolCall?.(
      request.runId,
      request.toolCallId,
      request.toolId,
      request.input
    )
    if (startState !== undefined && startState !== 'execute') {
      throw createInterruptedToolCallError(request.toolCallId)
    }

    const TOOL_LIVE_OUTPUT_LIMIT = 8 * 1024
    const TOOL_LIVE_OUTPUT_INTERVAL_MS = 120
    let liveOutputBuffer = ''
    let liveOutputTimer: NodeJS.Timeout | undefined
    let liveOutputDirty = false
    let liveOutputDisposed = false

    const flushLiveOutput = (): void => {
      if (liveOutputTimer) {
        clearTimeout(liveOutputTimer)
        liveOutputTimer = undefined
      }
      if (liveOutputDisposed || !liveOutputDirty || !liveOutputBuffer) return
      liveOutputDirty = false
      const text = liveOutputBuffer
      context.pendingEvents = context.pendingEvents.then(async () => {
        if (liveOutputDisposed || context.controller.signal.aborted) return
        await this.onEvent?.({
          runId: request.runId,
          type: 'tool_execution_update',
          payload: {
            toolCallId: request.toolCallId,
            toolName: request.toolId,
            args: request.input,
            partialResult: {
              content: [{ type: 'text', text }]
            }
          }
        })
      })
    }

    const onOutput = (chunk: string): void => {
      if (!chunk || liveOutputDisposed || context.controller.signal.aborted) return
      liveOutputBuffer += chunk
      if (liveOutputBuffer.length > TOOL_LIVE_OUTPUT_LIMIT) {
        liveOutputBuffer = liveOutputBuffer.slice(-TOOL_LIVE_OUTPUT_LIMIT)
      }
      liveOutputDirty = true
      if (!liveOutputTimer) {
        liveOutputTimer = setTimeout(flushLiveOutput, TOOL_LIVE_OUTPUT_INTERVAL_MS)
      }
    }

    let result: Awaited<ReturnType<typeof toolRegistry.executeTool>>
    try {
      result = await toolRegistry.executeTool(request.toolId, request.input, {
        taskId: request.runId,
        agentId: 'tuff.pi-coordinator',
        workingDirectory: context.run.cwd,
        signal: context.controller.signal,
        errorProjection: 'stable',
        ...(context.workspace ? { workspace: context.workspace } : {}),
        ...(this.onEvent ? { onOutput } : {})
      })
    } finally {
      liveOutputDisposed = true
      if (liveOutputTimer) {
        clearTimeout(liveOutputTimer)
        liveOutputTimer = undefined
      }
    }
    if (!result.success) {
      if (result.runtimeControl && result.error) {
        const approvalRequirement = parseApprovalRequirement(result.error)
        if (approvalRequirement) {
          throw createApprovalRequiredError(
            approvalRequirement.kind,
            approvalRequirement.fingerprint
          )
        }
      }
      const failureReason =
        result.failureReason ??
        (result.errorCode && request.toolId.startsWith('mcp.')
          ? mcpFailureReasonFromErrorCode(result.errorCode)
          : undefined)
      return stableToolFailure(
        resolveMcpStableErrorCode(result.failureReason, result.errorCode),
        failureReason
      )
    }

    const outcome = { output: serializeToolOutput(result.output) }
    if (this.persistToolCallResult) {
      try {
        await this.persistToolCallResult(request.runId, request.toolCallId, outcome)
      } catch {
        runtimeLog.error('Failed to persist Pi tool-call result')
        return stableToolFailure('TOOL_EXECUTION_FAILED')
      }
    }
    return outcome
  }

  private async consumeApproval(
    context: ActiveRunContext,
    request: PiRuntimeToolRequest,
    approval: { kind: 'mcp' | 'permission' | 'tool' },
    fingerprint: string
  ): Promise<void> {
    if (
      context.request.metadata?.approvalGrantFingerprint !== fingerprint ||
      context.consumedApprovalFingerprints.has(fingerprint)
    ) {
      throw createApprovalRequiredError(approval.kind, fingerprint)
    }
    context.consumedApprovalFingerprints.add(fingerprint)
    try {
      await this.onApprovalConsumed?.(request.runId, fingerprint)
    } catch (error) {
      context.consumedApprovalFingerprints.delete(fingerprint)
      throw error
    }
  }

  private settleRun(runId: string, error?: Error, result?: PiRuntimeRunResult): void {
    const context = this.activeRuns.get(runId)
    if (!context) return
    this.activeRuns.delete(runId)
    clearTimeout(context.timeout)
    context.controller.abort()
    if (error) context.reject(error)
    else if (result) context.resolve(result)
    else context.reject(new Error('Pi runtime ended without a result'))
  }

  private handleExit(code: number): void {
    const error = new Error(`Pi runtime utility process exited with code ${code}`)
    const interruptedError = createRunInterruptedError()
    if (!this.shuttingDown) runtimeLog.error('Pi runtime utility process exited unexpectedly')
    this.ready = false
    this.clearReadyTimeout()
    this.readyReject?.(error)
    for (const context of this.activeRuns.values()) {
      clearTimeout(context.timeout)
      context.controller.abort()
      context.reject(interruptedError)
    }
    this.activeRuns.clear()
    this.child = null
    this.readyPromise = null
    this.readyResolve = null
    this.readyReject = null
    if (!this.shuttingDown) this.scheduleRestart()
  }

  private scheduleRestart(): void {
    if (this.restartTimer || this.restartAttempts >= 3) return
    const delayMs = Math.min(5_000, 250 * 2 ** this.restartAttempts)
    this.restartAttempts += 1
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      void this.start().catch(() => {
        runtimeLog.error('Pi runtime restart failed')
        this.scheduleRestart()
      })
    }, delayMs)
    this.restartTimer.unref?.()
  }
}

export function resolvePiRuntimeToolSpecs(allowedToolIds: string[]) {
  return allowedToolIds
    .map((toolId) => agentManager.getTool(toolId))
    .filter((tool): tool is NonNullable<typeof tool> => Boolean(tool))
    .map((tool) => ({
      id: tool.id,
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema
    }))
}

export type PiRuntimeEventLevel = AiOrchestratorEvent['level']
