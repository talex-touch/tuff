import type { PiRuntimeUsage } from '../../../apps/core-app/src/main/modules/ai/pi-agent-runtime-protocol'
import type {
  HarnessAdapter,
  HarnessAvailability,
  HarnessRunResult,
  HarnessTrialInput,
  SandboxContext,
  TranscriptEvent,
} from '../types'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CORE_APP_DIR, importCoreAppModule, REPO_ROOT } from './core-app-modules'
import { executeSandboxTool, SANDBOX_TOOL_SPECS } from './sandbox-tools'

/**
 * Headless Tuff Pi harness: drives Tuff's real `@earendil-works/pi-agent-core` `Agent` loop
 * against a trial sandbox using Tuff's own prompt-cache normalization (`canonicalizeJsonValue`,
 * `normalizePrefixConversation`, `buildPromptCacheKey` from `providers/prompt-cache.ts`), Tuff's
 * tool conventions (`SANDBOX_TOOL_SPECS`, 64 KiB `truncateForModel`), deterministic tool-call IDs,
 * and execution budgets (`maxSteps`, `maxToolCalls`).
 *
 * Model clients:
 * - `provider/model` (e.g. `anthropic/claude-sonnet-4-5`): `@earendil-works/pi-ai` using provider
 *   credentials from the environment, holding the model constant against external CLIs.
 * - `oracle`: offline scripted model that solves any built-in task through the real tool path,
 *   verifying the Pi agent loop + tool bridge end to end at zero API cost.
 *
 * Scheduler-decides-executor invariant (`AGENTS.md`): this harness never spawns a third-party CLI
 * binary regardless of the model string.
 */

/** Byte-stable across trials and tasks so provider KV/prompt caches stay warm. */
export const TUFF_PI_BENCH_SYSTEM_PROMPT = [
  'You are Tuff Pi, a host-governed coding agent working inside a git repository.',
  'Use the tools to inspect files, edit them and run commands. Paths are relative to the repository root.',
  'Make the smallest correct change, verify it by running the code or tests, then reply with a one-paragraph summary.',
  'Do not ask questions: there is no user to answer them.',
].join(' ')

export interface ModelTurnRequest {
  step: number
  systemPrompt: string
  messages: unknown[]
  tools: Array<{ name: string, description: string, parameters: unknown }>
  promptCacheKey?: string
  signal: AbortSignal
  sandbox: SandboxContext
}

export interface ModelTurnResponse {
  text?: string
  toolCalls?: Array<{ id?: string, name: string, arguments: Record<string, unknown> }>
  usage?: PiRuntimeUsage
  provider?: string
  model?: string
  api?: string
  error?: string
  /** Milliseconds from request start to the first streamed token, when the client streams. */
  ttftMs?: number
}

export interface ModelClient {
  readonly id: string
  available?: () => Promise<HarnessAvailability>
  complete: (request: ModelTurnRequest) => Promise<ModelTurnResponse>
}

// ---------------------------------------------------------------------------------------------
// Runtime loaders (ESM-safe under both Vitest and tsx)
// ---------------------------------------------------------------------------------------------

interface PiAgentEvent {
  type: string
  message?: {
    role?: string
    stopReason?: string
    errorMessage?: string
  }
  toolName?: string
  isError?: boolean
}

interface PiAgentTool {
  name: string
  label: string
  description: string
  parameters: unknown
  execute: (
    toolCallId: string,
    params: unknown,
    signal?: AbortSignal,
  ) => Promise<{ content: Array<{ type: 'text', text: string }>, details: unknown }>
}

interface PiAgentInstance {
  readonly state: { messages: Array<{ role?: string, stopReason?: string, errorMessage?: string }> }
  subscribe: (listener: (event: PiAgentEvent) => void) => () => void
  prompt: (text: string) => Promise<void>
  abort: () => void
}

interface PiAgentCoreModule {
  Agent: new (config: {
    initialState: {
      systemPrompt: string
      model: unknown
      thinkingLevel: string
      tools: PiAgentTool[]
      messages: unknown[]
    }
    streamFn: (
      model: unknown,
      context: { systemPrompt?: string, messages: unknown[], tools?: Array<{ name: string, description: string, parameters: unknown }> },
      options?: { signal?: AbortSignal },
    ) => unknown
    sessionId: string
    steeringMode: 'all'
    toolExecution: 'parallel'
  }) => PiAgentInstance
}

interface PiAiAssistantMessage {
  role: 'assistant'
  content: Array<
    | { type: 'text', text: string }
    | { type: 'toolCall', id: string, name: string, arguments: Record<string, unknown> }
  >
  api: string
  provider: string
  model: string
  usage: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    totalTokens: number
    cost: { input: number, output: number, cacheRead: number, cacheWrite: number, total: number }
  }
  stopReason: 'stop' | 'toolUse' | 'error' | 'aborted'
  errorMessage?: string
  timestamp: number
}

interface PiAiEventStream {
  push: (event: Record<string, unknown>) => void
  end: (message: PiAiAssistantMessage) => void
}

interface PiAiModule {
  createAssistantMessageEventStream: () => PiAiEventStream
  Type: { Unsafe: (schema: unknown) => unknown }
}

interface PiAiCompatModule {
  getModel: (provider: string, id: string) => unknown
  stream: (
    model: unknown,
    context: unknown,
    options?: { signal?: AbortSignal },
  ) => AsyncIterable<{ type: string }> & { result: () => Promise<PiAiAssistantMessage> }
}

interface PromptCacheModule {
  canonicalizeJsonValue: <T>(value: T) => T
  normalizePrefixConversation: (messages: ReadonlyArray<{ role: string, content: string }>) => {
    leadingSystem: string | null
    turns: Array<{ role: string, content: string }>
  }
  buildPromptCacheKey: (params: {
    providerId: string
    model: string
    messages: ReadonlyArray<{ role: string, content: string }>
    tools?: readonly unknown[]
  }) => string | undefined
}

interface PiRuntimeDeps {
  Agent: PiAgentCoreModule['Agent']
  createAssistantMessageEventStream: PiAiModule['createAssistantMessageEventStream']
  Type: PiAiModule['Type']
  promptCache: PromptCacheModule
}

let runtimeDepsPromise: Promise<PiRuntimeDeps> | null = null
let piAiCompatPromise: Promise<PiAiCompatModule> | null = null

function resolveCoreAppPackageEntry(pkgName: string, entryRel: string): string {
  const roots = [CORE_APP_DIR, REPO_ROOT]
  for (const root of roots) {
    const candidate = join(root, 'node_modules', pkgName, entryRel)
    if (existsSync(candidate))
      return pathToFileURL(candidate).href
  }
  throw new Error(`PACKAGE_NOT_INSTALLED: ${pkgName}/${entryRel}`)
}

export function loadPiRuntimeDeps(): Promise<PiRuntimeDeps> {
  runtimeDepsPromise ??= (async () => {
    const [agentCore, piAi, promptCache] = await Promise.all([
      import(resolveCoreAppPackageEntry('@earendil-works/pi-agent-core', 'dist/index.js')) as Promise<PiAgentCoreModule>,
      import(resolveCoreAppPackageEntry('@earendil-works/pi-ai', 'dist/index.js')) as Promise<PiAiModule>,
      importCoreAppModule<PromptCacheModule>('providers/prompt-cache.ts'),
    ])
    return {
      Agent: agentCore.Agent,
      createAssistantMessageEventStream: piAi.createAssistantMessageEventStream,
      Type: piAi.Type,
      promptCache,
    }
  })().catch((error: unknown) => {
    runtimeDepsPromise = null
    throw error
  })
  return runtimeDepsPromise
}

async function loadPiAiCompat(): Promise<PiAiCompatModule> {
  piAiCompatPromise ??= (import(
    resolveCoreAppPackageEntry('@earendil-works/pi-ai', 'dist/compat.js'),
  ) as Promise<PiAiCompatModule>).catch((error: unknown) => {
    piAiCompatPromise = null
    throw error
  })
  return await piAiCompatPromise
}

function sanitizeErrorText(text: string): string {
  let out = text.split('\n')[0] ?? ''
  const home = homedir()
  if (home && home !== '/')
    out = out.split(home).join('<home>')
  out = out.split(REPO_ROOT).join('<repo>')
  return out
    .replace(/~\/[^\s'":)]+/g, '<path>')
    .replace(/\/(?:Users|home|tmp|var|private)\/[^\s'":)]+/g, '<path>')
    .slice(0, 200)
}

// ---------------------------------------------------------------------------------------------
// Model clients
// ---------------------------------------------------------------------------------------------

function usageOf(request: ModelTurnRequest, completionTokens: number): PiRuntimeUsage {
  const promptTokens = Math.ceil(
    Buffer.byteLength(JSON.stringify({ s: request.systemPrompt, m: request.messages, t: request.tools })) / 4,
  )
  // Step 1 warms the prefix cache; later steps reuse the stable system + tool prefix.
  const cacheReadTokens = request.step > 1 ? Math.floor(promptTokens * 0.7) : 0
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
    cost: 0,
  }
}

/** A client that replays scripted turns; tests and custom offline evaluations use it. */
export function createScriptedModelClient(
  id: string,
  turns: ReadonlyArray<(request: ModelTurnRequest) => ModelTurnResponse | Promise<ModelTurnResponse>>,
): ModelClient {
  return {
    id,
    async complete(request) {
      const turn = turns[request.step - 1]
      if (!turn)
        return { text: 'Done.', usage: usageOf(request, 20), provider: 'scripted', model: id }
      return await turn(request)
    },
  }
}

/**
 * Offline oracle "model": lists the repo, writes every oracle file (and deletes removed ones)
 * through `tuff_write_file` / `tuff_exec`, then answers. Drives the real Pi Agent loop and
 * sandbox tools end-to-end at zero API cost.
 */
export function createOracleModelClient(): ModelClient {
  return {
    id: 'oracle',
    async complete(request) {
      const solution = request.sandbox.task.oracleSolution
      const writes = Object.entries(solution.files ?? {})
      const calls: NonNullable<ModelTurnResponse['toolCalls']> = []
      if (request.step === 1) {
        calls.push({ name: 'tuff_list_files', arguments: {} })
      }
      else if (request.step === 2) {
        for (const [path, content] of writes) {
          calls.push(
            content === null
              ? { name: 'tuff_exec', arguments: { command: `rm -rf -- '${path.replace(/'/g, `'\\''`)}'` } }
              : { name: 'tuff_write_file', arguments: { path, content } },
          )
        }
        if (solution.shell)
          calls.push({ name: 'tuff_exec', arguments: { command: solution.shell } })
      }
      if (calls.length) {
        return {
          toolCalls: calls,
          usage: usageOf(request, 40 + 10 * calls.length),
          provider: 'oracle',
          model: 'oracle',
        }
      }
      return {
        text: 'Applied the reference solution.',
        usage: usageOf(request, 12),
        provider: 'oracle',
        model: 'oracle',
      }
    },
  }
}

/**
 * Live model client over `@earendil-works/pi-ai` (`provider/model-id`). Usage follows Tuff's
 * additive prompt accounting: `promptTokens = input + cacheRead + cacheWrite` so `cacheHitRate`
 * is apples-to-apples across Anthropic, OpenAI, Gemini and CLI harnesses.
 */
export function createPiAiModelClient(spec: string): ModelClient {
  const slash = spec.indexOf('/')
  const provider = slash > 0 ? spec.slice(0, slash) : ''
  const modelId = slash > 0 ? spec.slice(slash + 1) : ''
  return {
    id: spec,
    async available() {
      if (!provider || !modelId)
        return { ok: false, reason: `model must be provider/model-id (got "${spec}")` }
      try {
        const lib = await loadPiAiCompat()
        return lib.getModel(provider, modelId) ? { ok: true } : { ok: false, reason: `unknown model ${spec}` }
      }
      catch (error) {
        return { ok: false, reason: `pi-ai unavailable: ${sanitizeErrorText((error as Error).message)}` }
      }
    },
    async complete(request) {
      const lib = await loadPiAiCompat()
      const model = lib.getModel(provider, modelId)
      if (!model)
        return { error: `MODEL_NOT_FOUND: ${spec}` }
      const started = performance.now()
      let ttftMs: number | undefined
      const events = lib.stream(
        model,
        { systemPrompt: request.systemPrompt, messages: request.messages, tools: request.tools },
        { signal: request.signal },
      )
      for await (const event of events) {
        if (ttftMs === undefined && event.type.endsWith('_delta'))
          ttftMs = performance.now() - started
      }
      const message = await events.result()
      if (message.stopReason === 'error' || message.stopReason === 'aborted') {
        return { error: message.errorMessage ?? `model ${message.stopReason}` }
      }
      const usage = message.usage
      const promptTokens = usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0
      const completionTokens = usage?.output ?? 0
      return {
        text: message.content
          .filter((block): block is { type: 'text', text: string } => block.type === 'text')
          .map(block => block.text)
          .join(''),
        toolCalls: message.content
          .filter(
            (block): block is { type: 'toolCall', id: string, name: string, arguments: Record<string, unknown> } =>
              block.type === 'toolCall',
          )
          .map(block => ({ id: block.id, name: block.name, arguments: block.arguments })),
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
          ...(usage?.cacheRead ? { cacheReadTokens: usage.cacheRead } : {}),
          ...(typeof usage?.cost?.total === 'number' ? { cost: usage.cost.total } : {}),
        },
        provider: message.provider ?? provider,
        model: message.model ?? modelId,
        api: message.api,
        ...(ttftMs !== undefined ? { ttftMs } : {}),
      }
    },
  }
}

export function createModelClient(spec: string | undefined): ModelClient {
  if (!spec || spec === 'oracle')
    return createOracleModelClient()
  return createPiAiModelClient(spec)
}

// ---------------------------------------------------------------------------------------------
// Bridge helpers matching `pi-agent-runtime-worker.ts`
// ---------------------------------------------------------------------------------------------

const BRIDGE_MODEL = {
  id: 'tuff-provider-bridge',
  name: 'Tuff Provider Bridge',
  api: 'tuff-provider-bridge',
  provider: 'tuff',
  baseUrl: 'tuff://intelligence',
  reasoning: true,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 32_000,
} as const

function stableToolCallId(
  runId: string,
  step: number,
  name: string,
  args: Record<string, unknown>,
  canonicalize: <T>(value: T) => T,
  index = 0,
): string {
  const position = index === 0 ? '' : `:${index}`
  return `tool_${createHash('sha256')
    .update(`${runId}:${step}:${name}:${JSON.stringify(canonicalize(args))}${position}`)
    .digest('hex')
    .slice(0, 32)}`
}

function makeAssistantMessage(
  response: ModelTurnResponse,
  content: PiAiAssistantMessage['content'],
  stopReason: PiAiAssistantMessage['stopReason'],
): PiAiAssistantMessage {
  const u = response.usage
  return {
    role: 'assistant',
    content,
    api: response.api || 'tuff-provider-bridge',
    provider: response.provider || 'tuff',
    model: response.model || BRIDGE_MODEL.id,
    usage: {
      input: u?.promptTokens ?? 0,
      output: u?.completionTokens ?? 0,
      cacheRead: u?.cacheReadTokens ?? 0,
      cacheWrite: 0,
      totalTokens: u?.totalTokens ?? 0,
      cost: { input: 0, output: u?.cost ?? 0, cacheRead: 0, cacheWrite: 0, total: u?.cost ?? 0 },
    },
    stopReason,
    ...(response.error ? { errorMessage: response.error } : {}),
    timestamp: Date.now(),
  }
}

function emitResponseToStream(
  stream: PiAiEventStream,
  response: ModelTurnResponse,
  runId: string,
  step: number,
  canonicalize: <T>(value: T) => T,
): void {
  if (response.error) {
    const error = makeAssistantMessage(response, [], 'error')
    stream.push({ type: 'start', partial: error })
    stream.push({ type: 'error', reason: 'error', error })
    stream.end(error)
    return
  }
  const calls = response.toolCalls ?? []
  if (calls.length > 0) {
    const toolCalls = calls.map((call, index) => ({
      type: 'toolCall' as const,
      id: call.id || stableToolCallId(runId, step, call.name, call.arguments, canonicalize, index),
      name: call.name,
      arguments: call.arguments,
    }))
    const text = response.text ?? ''
    const content: PiAiAssistantMessage['content'] = text
      ? [...toolCalls, { type: 'text', text }]
      : toolCalls
    const partial = makeAssistantMessage(response, [], 'toolUse')
    const message = makeAssistantMessage(response, content, 'toolUse')
    stream.push({ type: 'start', partial })
    for (const [contentIndex, toolCall] of toolCalls.entries()) {
      const started = { ...partial, content: [{ ...toolCall, arguments: {} }] }
      stream.push({ type: 'toolcall_start', contentIndex, partial: started })
      stream.push({ type: 'toolcall_delta', contentIndex, delta: JSON.stringify(toolCall.arguments), partial: started })
      stream.push({ type: 'toolcall_end', contentIndex, toolCall, partial: message })
    }
    if (text) {
      const contentIndex = toolCalls.length
      stream.push({ type: 'text_start', contentIndex, partial })
      stream.push({ type: 'text_delta', contentIndex, delta: text, partial: message })
      stream.push({ type: 'text_end', contentIndex, content: text, partial: message })
    }
    stream.push({ type: 'done', reason: 'toolUse', message })
    stream.end(message)
    return
  }
  const text = response.text ?? ''
  const partial = makeAssistantMessage(response, [], 'stop')
  const message = makeAssistantMessage(response, [{ type: 'text', text }], 'stop')
  stream.push({ type: 'start', partial })
  stream.push({ type: 'text_start', contentIndex: 0, partial })
  if (text)
    stream.push({ type: 'text_delta', contentIndex: 0, delta: text, partial: message })
  stream.push({ type: 'text_end', contentIndex: 0, content: text, partial: message })
  stream.push({ type: 'done', reason: 'stop', message })
  stream.end(message)
}

function errorCode(error: string | undefined): string {
  if (!error)
    return 'RUN_FAILED'
  const match = /^([A-Z][A-Z0-9_]{2,})\b/.exec(error)
  if (match)
    return match[1]!
  if (/maxSteps/i.test(error))
    return 'BUDGET_MAX_STEPS'
  if (/maxToolCalls/i.test(error))
    return 'BUDGET_MAX_TOOL_CALLS'
  return 'RUN_FAILED'
}

// ---------------------------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------------------------

export interface TuffPiAdapterOptions {
  /** `provider/model` for pi-ai, `oracle` for the offline scripted model. */
  model?: string
  client?: ModelClient
  maxSteps?: number
  maxToolCalls?: number
}

export class TuffPiAdapter implements HarnessAdapter {
  readonly id = 'tuff-pi'
  readonly label: string
  readonly kind = 'tuff-pi' as const
  private readonly client: ModelClient
  private readonly maxSteps: number
  private readonly maxToolCalls: number

  constructor(options: TuffPiAdapterOptions = {}) {
    this.client = options.client ?? createModelClient(options.model)
    this.label = `Tuff Pi (pi-agent-core · ${this.client.id})`
    this.maxSteps = options.maxSteps ?? 40
    this.maxToolCalls = options.maxToolCalls ?? 120
  }

  async available(): Promise<HarnessAvailability> {
    try {
      await loadPiRuntimeDeps()
    }
    catch (error) {
      return { ok: false, reason: `Tuff Pi runtime unavailable: ${sanitizeErrorText((error as Error).message)}` }
    }
    return (await this.client.available?.()) ?? { ok: true }
  }

  async runTrial(input: HarnessTrialInput): Promise<HarnessRunResult> {
    const deps = await loadPiRuntimeDeps()
    const { canonicalizeJsonValue, normalizePrefixConversation, buildPromptCacheKey } = deps.promptCache
    const { sandbox, task, signal } = input
    const runId = `bench-${randomUUID()}`
    const started = performance.now()
    const now = (): number => performance.now() - started

    const transcript: TranscriptEvent[] = []
    const stepGapsMs: number[] = []
    const usage = { prompt: 0, completion: 0, cacheRead: 0, cost: 0, costKnown: true }
    let modelSteps = 0
    let toolCalls = 0
    let toolErrors = 0
    let ttftMs: number | null = null
    let contextPeakBytes = 0
    let lastStepEnd: number | null = null
    let pendingTools = 0
    let provider: string | undefined
    let model: string | undefined
    let failure: string | undefined

    const canonicalTools = SANDBOX_TOOL_SPECS.map(spec => ({
      ...spec,
      inputSchema: canonicalizeJsonValue(spec.inputSchema),
    }))
    const normalizedPrefix = normalizePrefixConversation([
      { role: 'system', content: TUFF_PI_BENCH_SYSTEM_PROMPT },
      { role: 'user', content: task.prompt },
    ])
    const leadingSystem = normalizedPrefix.leadingSystem ?? TUFF_PI_BENCH_SYSTEM_PROMPT
    const promptCacheKey = buildPromptCacheKey({
      providerId: 'tuff-pi',
      model: this.client.id,
      messages: [{ role: 'system', content: leadingSystem }],
      tools: canonicalTools.map(t => ({ name: t.id, description: t.description, parameters: t.inputSchema })),
    })

    const agentTools: PiAgentTool[] = canonicalTools.map(spec => ({
      name: spec.id,
      label: spec.name,
      description: spec.description,
      parameters: deps.Type.Unsafe(spec.inputSchema),
      execute: async (_toolCallId, params, toolSignal) => {
        toolCalls += 1
        pendingTools += 1
        transcript.push({ tMs: now(), kind: 'tool_call', tool: spec.id, step: modelSteps })
        if (toolCalls > this.maxToolCalls) {
          pendingTools -= 1
          toolErrors += 1
          failure = `BUDGET_MAX_TOOL_CALLS: maxToolCalls=${this.maxToolCalls}`
          transcript.push({ tMs: now(), kind: 'tool_result', tool: spec.id, step: modelSteps, isError: true })
          if (pendingTools === 0)
            lastStepEnd = now()
          throw new Error(failure)
        }
        try {
          const output = await executeSandboxTool(sandbox, spec.id, params, toolSignal ?? signal)
          pendingTools -= 1
          const at = now()
          transcript.push({
            tMs: at,
            kind: 'tool_result',
            tool: spec.id,
            step: modelSteps,
            bytes: Buffer.byteLength(output),
          })
          if (pendingTools === 0)
            lastStepEnd = at
          return { content: [{ type: 'text', text: output }], details: output }
        }
        catch (error) {
          pendingTools -= 1
          toolErrors += 1
          const at = now()
          transcript.push({ tMs: at, kind: 'tool_result', tool: spec.id, step: modelSteps, isError: true })
          if (pendingTools === 0)
            lastStepEnd = at
          throw error
        }
      },
    }))

    const knownToolNames = new Set(canonicalTools.map(spec => spec.id))
    const agent = new deps.Agent({
      initialState: {
        systemPrompt: leadingSystem,
        model: BRIDGE_MODEL,
        thinkingLevel: 'medium',
        tools: agentTools,
        messages: [],
      },
      sessionId: runId,
      steeringMode: 'all',
      toolExecution: 'parallel',
      streamFn: (_model, context, options) => {
        const stream = deps.createAssistantMessageEventStream()
        modelSteps += 1
        const step = modelSteps
        const requestAt = now()
        if (lastStepEnd !== null)
          stepGapsMs.push(Math.max(0, requestAt - lastStepEnd))
        const ctxTools = (context.tools ?? []).map(t => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        }))
        contextPeakBytes = Math.max(
          contextPeakBytes,
          Buffer.byteLength(JSON.stringify({ s: context.systemPrompt ?? '', m: context.messages, t: ctxTools })),
        )
        transcript.push({ tMs: requestAt, kind: 'model_request', step })
        if (step > this.maxSteps) {
          failure = `BUDGET_MAX_STEPS: maxSteps=${this.maxSteps}`
          queueMicrotask(() =>
            emitResponseToStream(stream, { error: failure }, runId, step, canonicalizeJsonValue),
          )
          return stream
        }
        void this.client
          .complete({
            step,
            systemPrompt: context.systemPrompt ?? leadingSystem,
            messages: context.messages,
            tools: ctxTools,
            promptCacheKey,
            signal: options?.signal ?? signal,
            sandbox,
          })
          .catch((error: unknown): ModelTurnResponse => ({ error: sanitizeErrorText((error as Error).message ?? String(error)) }))
          .then((response) => {
            const respondedAt = now()
            if (ttftMs === null)
              ttftMs = response.ttftMs ?? respondedAt - requestAt
            if (response.ttftMs !== undefined) {
              transcript.push({ tMs: requestAt + response.ttftMs, kind: 'first_token', step })
            }
            const u = response.usage
            if (u) {
              usage.prompt += u.promptTokens
              usage.completion += u.completionTokens
              usage.cacheRead += u.cacheReadTokens ?? 0
              if (typeof u.cost === 'number' && Number.isFinite(u.cost))
                usage.cost += u.cost
              else usage.costKnown = false
            }
            else if (!response.error) {
              usage.costKnown = false
            }
            provider = response.provider ?? provider
            model = response.model ?? model
            if (response.error)
              failure = response.error
            transcript.push({
              tMs: respondedAt,
              kind: response.error ? 'error' : 'model_response',
              step,
              ...(u
                ? {
                    promptTokens: u.promptTokens,
                    completionTokens: u.completionTokens,
                    cacheReadTokens: u.cacheReadTokens ?? 0,
                  }
                : {}),
            })
            if (!response.toolCalls?.length)
              lastStepEnd = respondedAt
            emitResponseToStream(stream, response, runId, step, canonicalizeJsonValue)
          })
        return stream
      },
    })

    // Count rejected/unknown tool calls blocked before `execute` so toolErrorRate reflects reality.
    const unsubscribe = agent.subscribe((event) => {
      if (event.type === 'tool_execution_end' && event.isError === true) {
        const name = typeof event.toolName === 'string' ? event.toolName : ''
        if (!knownToolNames.has(name)) {
          toolCalls += 1
          toolErrors += 1
          transcript.push({ tMs: now(), kind: 'tool_result', tool: name || 'unknown', step: modelSteps, isError: true })
          lastStepEnd = now()
        }
      }
    })

    const onAbort = (): void => agent.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      if (!signal.aborted)
        await agent.prompt(task.prompt)
    }
    catch (error) {
      if (!signal.aborted)
        failure = sanitizeErrorText((error as Error).message ?? String(error))
    }
    finally {
      signal.removeEventListener('abort', onAbort)
      unsubscribe()
    }

    const lastAssistant = [...agent.state.messages].reverse().find(m => m.role === 'assistant')
    if (!failure && lastAssistant && (lastAssistant.stopReason === 'error' || lastAssistant.errorMessage)) {
      failure = sanitizeErrorText(lastAssistant.errorMessage ?? 'RUN_FAILED')
    }
    const wallClockMs = now()
    const status = signal.aborted ? 'cancelled' : failure ? 'failed' : 'completed'
    transcript.push({ tMs: wallClockMs, kind: status === 'completed' ? 'final' : 'error' })
    return {
      status,
      ...(status === 'failed' ? { errorCode: errorCode(failure) } : {}),
      wallClockMs,
      ttftMs,
      stepGapsMs,
      modelSteps,
      toolCalls,
      toolErrors,
      promptTokens: usage.prompt,
      completionTokens: usage.completion,
      cacheReadTokens: usage.cacheRead,
      costUsd: usage.costKnown ? usage.cost : null,
      contextPeakBytes: contextPeakBytes || null,
      transcript,
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
    }
  }
}

export function createTuffPiAdapter(options: TuffPiAdapterOptions = {}): TuffPiAdapter {
  return new TuffPiAdapter(options)
}
