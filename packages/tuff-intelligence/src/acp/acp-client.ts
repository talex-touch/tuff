import type { ChildProcess } from 'node:child_process'
import type { ProcessLifecycleController, StderrTailCollector } from './process-utils'
import type {
  AcpAvailableCommand,
  AcpClientCapabilities,
  AcpClientInfo,
  AcpConfigOption,
  AcpHttpMcpSupportStatus,
  AcpInitializeParams,
  AcpInitializeResult,
  AcpMcpServerConfig,
  AcpPermissionOption,
  AcpPermissionRequestParams,
  AcpPermissionRequestResult,
  AcpPlanEntry,
  AcpPromptContent,
  AcpPromptResult,
  AcpPromptStreamOptions,
  AcpServerRequestHandler,
  AcpSessionCreateOptions,
  AcpSessionLoadParams,
  AcpSessionLoadResult,
  AcpSessionModeState,
  AcpSessionNewResult,
  AcpSessionUpdateNotification,
  AcpSetConfigOptionResult,
  AcpSpawnOptions,
  AcpUsageUpdate,
  CliPermissionDecision,
  CliPermissionHandler,
  CliPermissionRequest,
  CliRuntimeClient,
  CliRuntimeSession,
  CliRuntimeSteerOptions,
  CliRuntimeStreamEvent,
  CliRuntimeToolCall,
} from './types'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import process from 'node:process'
import readline from 'node:readline'
import {
  asRecord,
  attachProcessLifecycle,
  attachSafeStdinErrorGuard,
  buildSpawnEnv,
  createStderrTailCollector,
  DEFAULT_INIT_TIMEOUT_MS,
  formatProcessExitError,
  inferPermissionRiskHint,
  readFiniteNumber,
  readNonEmptyString,
  readRawNonEmptyString,
  terminateChildProcess,
  tryWriteJsonLine,
  withTimeout,
  writeJsonLine,
} from './process-utils'

interface JsonRpcRequest {
  jsonrpc: '2.0'
  id: number
  method: string
  params?: unknown
}

interface JsonRpcResponse<T = unknown> {
  jsonrpc: '2.0'
  id: number | string
  result?: T
  error?: {
    code: number
    message: string
    data?: unknown
  }
}

interface JsonRpcNotification {
  jsonrpc: '2.0'
  method: string
  params?: unknown
}

export const DEFAULT_ACP_PROTOCOL_VERSION = 1

export const DEFAULT_ACP_CLIENT_INFO: AcpClientInfo = {
  name: 'tuff',
  version: '1.0.0',
}

export const DEFAULT_ACP_CLIENT_CAPABILITIES: AcpClientCapabilities = {
  fs: {
    readTextFile: false,
    writeTextFile: false,
  },
  terminal: false,
}

const FAIL_CLOSED_PERMISSION_RESULT: AcpPermissionRequestResult = {
  outcome: { outcome: 'cancelled' },
}

function extractToolCall(update: Record<string, unknown>): CliRuntimeToolCall | null {
  const toolCallId = readNonEmptyString(update.toolCallId, update.callId, update.id)
  if (!toolCallId)
    return null
  const toolName
    = readNonEmptyString(update.toolName, update.name, update.title, update.kind) ?? 'tool'
  const status = readNonEmptyString(update.status)
  const args
    = update.rawInput !== undefined
      ? update.rawInput
      : update.input !== undefined
        ? update.input
        : update.args
  const result
    = update.rawOutput !== undefined
      ? update.rawOutput
      : update.result !== undefined
        ? update.result
        : update.content
  const isError = update.isError === true || status === 'failed' || status === 'error'
  return {
    toolCallId,
    toolName,
    ...(args !== undefined ? { args } : {}),
    ...(status ? { status } : {}),
    ...(result !== undefined ? { result } : {}),
    isError,
  }
}

function isInitializeParams(
  value: AcpClientInfo | AcpInitializeParams | undefined,
): value is AcpInitializeParams {
  return Boolean(value && typeof value === 'object' && 'clientInfo' in value)
}

function normalizeAcpPermissionRequest(params: unknown): CliPermissionRequest {
  const record = asRecord(params)
  const toolCall = asRecord(record?.toolCall)
  const sessionId = readNonEmptyString(record?.sessionId) ?? ''
  const toolCallId = readNonEmptyString(toolCall?.toolCallId, toolCall?.id)
  const kind = readNonEmptyString(toolCall?.kind)
  const toolName = readNonEmptyString(toolCall?.title, toolCall?.kind) ?? 'tool'
  const options = Array.isArray(record?.options)
    ? (record.options as AcpPermissionOption[])
    : undefined

  return {
    sessionId,
    protocol: 'acp',
    ...(toolCallId ? { toolCallId } : {}),
    toolName,
    ...(kind ? { kind } : {}),
    riskHint: inferPermissionRiskHint(toolName, kind),
    summary: readNonEmptyString(toolCall?.title, toolCall?.kind),
    ...(toolCall?.rawInput !== undefined ? { input: toolCall.rawInput } : {}),
    ...(options ? { acpOptions: options } : {}),
    raw: params,
  }
}

export function mapDecisionToAcpPermissionResult(
  decision: CliPermissionDecision,
  acpOptions?: AcpPermissionOption[],
): AcpPermissionRequestResult {
  if (decision.cancelled) {
    return FAIL_CLOSED_PERMISSION_RESULT
  }

  const options = Array.isArray(acpOptions) ? acpOptions : []
  if (decision.approved) {
    const preferredKinds = decision.remember
      ? ['allow_always', 'allow_once']
      : ['allow_once', 'allow_always']
    for (const kind of preferredKinds) {
      const match = options.find(opt => opt && opt.kind === kind && typeof opt.optionId === 'string')
      if (match) {
        return { outcome: { outcome: 'selected', optionId: match.optionId } }
      }
    }
    // Fail closed if no allow option was offered by the agent.
    return FAIL_CLOSED_PERMISSION_RESULT
  }

  const rejectKinds = decision.remember
    ? ['reject_always', 'reject_once']
    : ['reject_once', 'reject_always']
  for (const kind of rejectKinds) {
    const match = options.find(opt => opt && opt.kind === kind && typeof opt.optionId === 'string')
    if (match) {
      return { outcome: { outcome: 'selected', optionId: match.optionId } }
    }
  }
  return FAIL_CLOSED_PERMISSION_RESULT
}

function extractUpdateText(update: Record<string, unknown>): string | undefined {
  const content = update.content
  if (Array.isArray(content)) {
    const joined = content
      .map((block) => {
        const record = asRecord(block)
        return record ? (readRawNonEmptyString(record.text) ?? '') : ''
      })
      .join('')
    if (joined.length > 0)
      return joined
  }
  const contentRecord = asRecord(content)
  return readRawNonEmptyString(contentRecord?.text, update.text, update.delta)
}

export function normalizeAcpUsage(
  value: unknown,
  fallbackCost?: unknown,
): AcpUsageUpdate | undefined {
  const record = asRecord(value)
  const costRecord = asRecord(record?.cost) ?? asRecord(fallbackCost)
  if (!record && !costRecord)
    return undefined
  const inputTokens = readFiniteNumber(record?.inputTokens, record?.input_tokens)
  const outputTokens = readFiniteNumber(record?.outputTokens, record?.output_tokens)
  const totalTokens = readFiniteNumber(record?.totalTokens, record?.total_tokens)
  const cacheReadTokens = readFiniteNumber(
    record?.cacheReadTokens,
    record?.cachedReadTokens,
    record?.cache_read_tokens,
    record?.cached_read_tokens,
  )
  const cacheWriteTokens = readFiniteNumber(
    record?.cacheWriteTokens,
    record?.cachedWriteTokens,
    record?.cache_write_tokens,
    record?.cached_write_tokens,
  )
  const costInput = readFiniteNumber(costRecord?.input)
  const costOutput = readFiniteNumber(costRecord?.output)
  const costTotal = readFiniteNumber(costRecord?.total, costRecord?.amount)
  const costCurrency = readNonEmptyString(costRecord?.currency)
  const cost
    = costInput !== undefined || costOutput !== undefined || costTotal !== undefined
      ? {
          ...(costInput !== undefined ? { input: costInput } : {}),
          ...(costOutput !== undefined ? { output: costOutput } : {}),
          ...(costTotal !== undefined ? { total: costTotal } : {}),
          ...(costCurrency ? { currency: costCurrency } : {}),
        }
      : undefined

  if (
    inputTokens === undefined
    && outputTokens === undefined
    && totalTokens === undefined
    && cacheReadTokens === undefined
    && cacheWriteTokens === undefined
    && !cost
  ) {
    return undefined
  }

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(cost ? { cost } : {}),
  }
}

const BUFFERED_META_UPDATE_TYPES = new Set([
  'config_option_update',
  'current_mode_update',
  'available_commands_update',
])
const MAX_BUFFERED_META_SESSIONS = 16
const MAX_BUFFERED_META_UPDATES_PER_SESSION = 8

function extractConfigOptions(value: unknown): AcpConfigOption[] | undefined {
  if (!Array.isArray(value))
    return undefined
  const result: AcpConfigOption[] = []
  for (const item of value) {
    const rec = asRecord(item)
    const id = readNonEmptyString(rec?.id)
    if (!rec || !id)
      continue
    const name = readNonEmptyString(rec.name) ?? id
    const category = readNonEmptyString(rec.category)
    const rawType = readNonEmptyString(rec.type)
    const type: AcpConfigOption['type'] = rawType === 'boolean' || rawType === 'text' ? rawType : 'select'
    const currentValue = typeof rec.currentValue === 'boolean' || typeof rec.currentValue === 'string'
      ? rec.currentValue
      : ''
    const options = Array.isArray(rec.options)
      ? rec.options.flatMap((opt) => {
          const optRec = asRecord(opt)
          const optValue = readNonEmptyString(optRec?.value)
          if (!optRec || !optValue)
            return []
          const optName = readNonEmptyString(optRec.name) ?? optValue
          const description = readNonEmptyString(optRec.description)
          return [{
            value: optValue,
            name: optName,
            ...(description ? { description } : {}),
          }]
        })
      : undefined
    result.push({
      id,
      name,
      ...(category ? { category } : {}),
      type,
      currentValue,
      ...(options ? { options } : {}),
    })
  }
  return result
}

function extractSessionModeState(value: unknown): AcpSessionModeState | undefined {
  const record = asRecord(value)
  if (!record || !Array.isArray(record.availableModes))
    return undefined
  const availableModes = record.availableModes.flatMap((entry) => {
    const item = asRecord(entry)
    const id = readNonEmptyString(item?.id)
    if (!id)
      return []
    const name = readNonEmptyString(item?.name)
    const description = readNonEmptyString(item?.description)
    return [{
      id,
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
    }]
  })
  const currentModeId = readNonEmptyString(record.currentModeId)
  return {
    ...(currentModeId ? { currentModeId } : {}),
    availableModes,
  }
}

function extractAvailableCommands(value: unknown): AcpAvailableCommand[] | undefined {
  if (!Array.isArray(value))
    return undefined
  const commands: AcpAvailableCommand[] = []
  for (const item of value) {
    const rec = asRecord(item)
    const name = readNonEmptyString(rec?.name)
    if (!rec || !name)
      continue
    const description = readNonEmptyString(rec.description)
    const inputRec = asRecord(rec.input)
    const hint = readNonEmptyString(inputRec?.hint)
    commands.push({
      name,
      ...(description ? { description } : {}),
      ...(hint ? { input: { hint } } : {}),
    })
  }
  return commands
}

function extractPlanEntries(value: unknown): AcpPlanEntry[] | undefined {
  if (!Array.isArray(value))
    return undefined
  const entries: AcpPlanEntry[] = []
  for (const item of value) {
    const rec = asRecord(item)
    const content = readNonEmptyString(rec?.content)
    if (!rec || !content)
      continue
    const priority = readNonEmptyString(rec.priority)
    const status = readNonEmptyString(rec.status)
    entries.push({
      content,
      ...(priority ? { priority } : {}),
      ...(status ? { status } : {}),
    })
  }
  return entries
}

function parseSupportsSteering(meta: unknown): boolean | undefined {
  const metaRecord = asRecord(meta)
  const steering = asRecord(metaRecord?.steering)
  if (typeof steering?.supported === 'boolean') {
    return steering.supported
  }
  return undefined
}

function createProtocolInvalidError(message: string): Error {
  return Object.assign(new Error(message), { code: 'PROTOCOL_INVALID' as const })
}

function isJsonRpcMethodNotFoundError(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === 'object'
    && 'code' in error
    && (error as { code?: unknown }).code === -32601,
  )
}

function findReasoningConfigOption(configOptions: AcpConfigOption[]): AcpConfigOption | undefined {
  return configOptions.find(opt =>
    opt.category === 'thought_level'
    || opt.id === 'reasoning_effort'
    || opt.id === 'thinking'
    || opt.id === 'effort',
  )
}

export interface AcpClientOptions {
  label?: string
  onRequest?: AcpServerRequestHandler
  onPermission?: CliPermissionHandler
}

export class AcpSession implements CliRuntimeSession {
  readonly protocol = 'acp' as const
  private _supportsSteering: boolean
  private _currentModel?: string
  private _lastStopReason?: string
  public configOptions: AcpConfigOption[]
  public modes?: AcpSessionModeState
  public availableCommands: AcpAvailableCommand[] = []
  private activeEventSink: ((event: CliRuntimeStreamEvent) => void) | null = null
  private readonly unsubscribeUpdates: () => void

  get supportsSteering(): boolean {
    return this._supportsSteering
  }

  get nativeSessionId(): string {
    return this.sessionId
  }

  get currentModel(): string | undefined {
    return this._currentModel
  }

  get lastStopReason(): string | undefined {
    return this._lastStopReason
  }

  constructor(
    readonly sessionId: string,
    protected readonly client: AcpClient,
    configOptions: AcpConfigOption[] = [],
    modes?: AcpSessionModeState,
    supportsSteering?: boolean,
  ) {
    this.configOptions = [...configOptions]
    this.modes = modes
      ? { ...modes, availableModes: [...modes.availableModes] }
      : undefined
    this._supportsSteering = supportsSteering ?? client.supportsSteering
    this.syncDerivedStateFromConfigOptions(false)
    this.unsubscribeUpdates = this.client.onSessionUpdate(this.sessionId, (notification) => {
      this.handleSessionUpdate(notification)
    })
    for (const buffered of this.client.drainBufferedSessionUpdates(this.sessionId)) {
      this.handleSessionUpdate(buffered)
    }
  }

  private syncDerivedStateFromConfigOptions(overwriteMode: boolean): void {
    for (const opt of this.configOptions) {
      if ((opt.id === 'model' || opt.category === 'model') && typeof opt.currentValue === 'string' && opt.currentValue.trim()) {
        this._currentModel = opt.currentValue
      }
      if (
        (opt.id === 'mode' || opt.category === 'mode')
        && typeof opt.currentValue === 'string'
        && opt.currentValue.trim()
        && this.modes
        && (overwriteMode || !this.modes.currentModeId)
      ) {
        this.modes = { ...this.modes, currentModeId: opt.currentValue }
      }
    }
  }

  private applyConfigOptions(options: AcpConfigOption[]): void {
    this.configOptions = [...options]
    this.syncDerivedStateFromConfigOptions(true)
  }

  getConfigOptions(): AcpConfigOption[] {
    return [...this.configOptions]
  }

  getModes(): AcpSessionModeState | undefined {
    return this.modes
      ? { ...this.modes, availableModes: [...this.modes.availableModes] }
      : undefined
  }

  getAvailableCommands(): AcpAvailableCommand[] {
    return [...this.availableCommands]
  }

  async setMode(modeId: string): Promise<void> {
    await this.client.sendRequest('session/set_mode', {
      sessionId: this.sessionId,
      modeId,
    })
    this.modes = this.modes
      ? { ...this.modes, currentModeId: modeId }
      : { currentModeId: modeId, availableModes: [] }
    this.configOptions = this.configOptions.map(opt =>
      opt.id === 'mode' || opt.category === 'mode'
        ? { ...opt, currentValue: modeId }
        : opt,
    )
  }

  async setConfigOption(configId: string, value: string | boolean): Promise<AcpConfigOption[]> {
    const result = await this.client.sendRequest<AcpSetConfigOptionResult | undefined>(
      'session/set_config_option',
      {
        sessionId: this.sessionId,
        configId,
        value,
      },
    )
    const updatedOptions = extractConfigOptions(asRecord(result)?.configOptions)
    if (updatedOptions) {
      this.applyConfigOptions(updatedOptions)
    }
    else {
      this.configOptions = this.configOptions.map(opt =>
        opt.id === configId ? { ...opt, currentValue: value } : opt,
      )
      if (configId === 'model' && typeof value === 'string') {
        this._currentModel = value
      }
      if (configId === 'mode' && typeof value === 'string' && this.modes) {
        this.modes = { ...this.modes, currentModeId: value }
      }
    }
    return this.getConfigOptions()
  }

  async setModel(model: string): Promise<void> {
    try {
      await this.setConfigOption('model', model)
    }
    catch (error) {
      if (!isJsonRpcMethodNotFoundError(error)) {
        throw error
      }
      // Some ACP servers expose `session/set_model` rather than `session/set_config_option`.
      await this.client.sendRequest('session/set_model', {
        sessionId: this.sessionId,
        modelId: model,
      })
    }
    this._currentModel = model
  }

  async setConfig(configId: string, value: string | boolean): Promise<void> {
    await this.setConfigOption(configId, value)
  }

  private handleSessionUpdate(notification: AcpSessionUpdateNotification): void {
    const update = notification.update
    const updateType = update.sessionUpdate
    const emit = this.activeEventSink

    if (updateType === 'config_option_update') {
      const configOptions = extractConfigOptions(update.configOptions)
      if (configOptions) {
        this.applyConfigOptions(configOptions)
        emit?.({
          type: 'config_option_update',
          configOptions: this.getConfigOptions(),
          raw: update,
        })
      }
      else {
        emit?.({
          type: 'status',
          status: updateType,
          raw: update,
        })
      }
      return
    }

    if (updateType === 'current_mode_update') {
      const incomingModes = extractSessionModeState(update.modes)
      if (incomingModes) {
        this.modes = incomingModes
      }
      const currentModeId = readNonEmptyString(
        update.currentModeId,
        update.modeId,
        incomingModes?.currentModeId,
      )
      if (currentModeId) {
        this.modes = this.modes
          ? { ...this.modes, currentModeId }
          : { currentModeId, availableModes: [] }
        this.configOptions = this.configOptions.map(opt =>
          opt.id === 'mode' || opt.category === 'mode'
            ? { ...opt, currentValue: currentModeId }
            : opt,
        )
        emit?.({
          type: 'current_mode_update',
          currentModeId,
          ...(this.modes ? { modes: this.getModes() } : {}),
          raw: update,
        })
      }
      else {
        emit?.({
          type: 'status',
          status: updateType,
          raw: update,
        })
      }
      return
    }

    if (updateType === 'available_commands_update') {
      const availableCommands = extractAvailableCommands(update.availableCommands)
      if (availableCommands !== undefined) {
        this.availableCommands = availableCommands
        emit?.({
          type: 'available_commands_update',
          availableCommands: this.getAvailableCommands(),
          raw: update,
        })
      }
      else {
        emit?.({
          type: 'status',
          status: updateType,
          raw: update,
        })
      }
      return
    }

    if (!emit)
      return

    if (updateType === 'plan') {
      const entries = extractPlanEntries(update.entries)
      if (entries !== undefined) {
        emit({
          type: 'plan',
          entries,
          raw: update,
        })
      }
      else {
        emit({
          type: 'status',
          status: updateType,
          raw: update,
        })
      }
      return
    }

    if (updateType === 'agent_thought_chunk') {
      const text = extractUpdateText(update)
      if (text) {
        emit({
          type: 'thinking',
          text,
          raw: update,
        })
      }
    }
    else if (updateType === 'agent_message_chunk') {
      const text = extractUpdateText(update)
      if (text) {
        emit({
          type: 'delta',
          text,
          raw: update,
        })
      }
    }
    else if (updateType === 'usage_update') {
      const usage = normalizeAcpUsage(update.usage ?? update, update.cost)
      if (usage) {
        emit({
          type: 'usage',
          usage,
          raw: update,
        })
      }
    }
    else if (updateType === 'tool_call') {
      const toolCall = extractToolCall(update)
      if (toolCall) {
        emit({
          type: 'tool_call',
          toolCall,
          raw: update,
        })
      }
      else {
        emit({
          type: 'status',
          status: updateType,
          raw: update,
        })
      }
    }
    else if (updateType === 'tool_result') {
      const toolCall = extractToolCall(update)
      if (toolCall) {
        emit({
          type: 'tool_result',
          toolCall,
          raw: update,
        })
      }
      else {
        emit({
          type: 'status',
          status: updateType,
          raw: update,
        })
      }
    }
    else if (updateType === 'tool_call_update') {
      const toolCall = extractToolCall(update)
      if (toolCall && (toolCall.status === 'completed' || toolCall.status === 'failed' || toolCall.status === 'error')) {
        emit({
          type: 'tool_result',
          toolCall,
          raw: update,
        })
      }
      else if (toolCall) {
        emit({
          type: 'tool_call',
          toolCall,
          raw: update,
        })
      }
      else {
        emit({
          type: 'status',
          status: updateType,
          raw: update,
        })
      }
    }
    else {
      emit({
        type: 'status',
        status: readNonEmptyString(updateType),
        raw: update,
      })
    }
  }

  async prompt(
    content: string | AcpPromptContent[],
    onEvent?: (event: CliRuntimeStreamEvent) => void,
    options?: AcpPromptStreamOptions,
  ): Promise<{ output: string, usage?: AcpUsageUpdate, stopReason?: string }> {
    let output = ''
    let usage: AcpUsageUpdate | undefined

    for await (const event of this.promptStream(content, options)) {
      if (event.type === 'delta' && event.text) {
        output += event.text
      }
      if (event.type === 'usage' && event.usage) {
        usage = event.usage
      }
      onEvent?.(event)
    }

    return { output, usage, ...(this._lastStopReason ? { stopReason: this._lastStopReason } : {}) }
  }

  async* promptStream(
    content: string | AcpPromptContent[],
    options: AcpPromptStreamOptions = {},
  ): AsyncIterable<CliRuntimeStreamEvent> {
    this._lastStopReason = undefined
    const signal = options.signal
    if (signal?.aborted)
      return

    const formattedPrompt: AcpPromptContent[]
      = typeof content === 'string' ? [{ type: 'text', text: content }] : content

    const eventQueue: CliRuntimeStreamEvent[] = []
    let resolver: (() => void) | null = null
    const state = { finished: false, aborted: false }
    let failure: Error | null = null

    const wake = (): void => {
      const next = resolver
      resolver = null
      next?.()
    }

    const pushEvent = (event: CliRuntimeStreamEvent): void => {
      if (state.aborted)
        return
      eventQueue.push(event)
      wake()
    }

    const onAbort = (): void => {
      if (state.aborted)
        return
      state.aborted = true
      state.finished = true
      void this.cancel().catch(() => undefined)
      wake()
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    this.activeEventSink = pushEvent

    const requestPromise = this.client
      .sendRequest<AcpPromptResult>('session/prompt', {
        sessionId: this.sessionId,
        prompt: formattedPrompt,
      })
      .then((res) => {
        const record = asRecord(res)
        const stopReason = readNonEmptyString(record?.stopReason)
        if (!record || !stopReason) {
          failure = createProtocolInvalidError(
            `${this.client.protocol} session/prompt returned invalid result`,
          )
          state.finished = true
          wake()
          return
        }
        this._lastStopReason = stopReason
        const usage = normalizeAcpUsage(record.usage)
        if (usage) {
          pushEvent({ type: 'usage', usage, raw: res })
        }
        state.finished = true
        wake()
      })
      .catch((err) => {
        if (!state.aborted) {
          failure = err instanceof Error ? err : new Error(String(err))
        }
        state.finished = true
        wake()
      })

    try {
      while (!state.aborted && (!state.finished || eventQueue.length > 0)) {
        if (eventQueue.length === 0) {
          await new Promise<void>((resolve) => {
            resolver = resolve
            if (state.aborted || state.finished || eventQueue.length > 0)
              wake()
          })
        }
        while (!state.aborted && eventQueue.length > 0) {
          yield eventQueue.shift()!
        }
        if (state.finished && eventQueue.length === 0)
          break
      }

      if (state.aborted) {
        void requestPromise.catch(() => undefined)
        return
      }
      await requestPromise
      if (failure)
        throw failure
    }
    finally {
      signal?.removeEventListener('abort', onAbort)
      if (this.activeEventSink === pushEvent) {
        this.activeEventSink = null
      }
    }
  }

  async steer(
    content: string | AcpPromptContent[],
    options: CliRuntimeSteerOptions = {},
  ): Promise<void> {
    if (options.signal?.aborted)
      return
    if (!this._supportsSteering) {
      throw new Error('ACP session does not support mid-turn steering')
    }
    if (this.client.isClosed()) {
      throw new Error('ACP client is closed')
    }
    const formattedPrompt: AcpPromptContent[]
      = typeof content === 'string' ? [{ type: 'text', text: content }] : content
    try {
      await this.client.sendRequest('session/steer', {
        sessionId: this.sessionId,
        prompt: formattedPrompt,
      })
    }
    catch (error) {
      if (isJsonRpcMethodNotFoundError(error)) {
        this._supportsSteering = false
      }
      throw error
    }
  }

  async cancel(): Promise<void> {
    if (this.client.isClosed())
      return
    await this.client.sendRequest('session/cancel', {
      sessionId: this.sessionId,
    })
  }

  async close(): Promise<void> {
    this.unsubscribeUpdates()
    if (this.client.isClosed())
      return
    await this.client.sendRequest('session/close', {
      sessionId: this.sessionId,
    })
  }
}

export class AcpClient extends EventEmitter implements CliRuntimeClient {
  readonly protocol = 'acp' as const
  private nextRequestId = 1
  private readonly pendingRequests = new Map<
    number,
    { resolve: (value: unknown) => void, reject: (error: Error) => void }
  >()

  private readonly sessionListeners = new Map<
    string,
    Set<(notification: AcpSessionUpdateNotification) => void>
  >()

  private readonly bufferedMetaUpdates = new Map<string, AcpSessionUpdateNotification[]>()

  private rl: readline.Interface | null = null
  private stderrCollector: StderrTailCollector | null = null
  private lifecycle: ProcessLifecycleController | null = null
  private requestHandler: AcpServerRequestHandler | null = null
  private permissionHandler: CliPermissionHandler | null = null
  private closed = false
  private closePromise: Promise<void> | null = null
  protected readonly label: string
  public agentInfo?: AcpInitializeResult['agentInfo']
  public capabilities?: AcpInitializeResult['agentCapabilities']
  public supportsSteering = false

  get agentCapabilities(): AcpInitializeResult['agentCapabilities'] {
    return this.capabilities
  }

  /**
   * Honest HTTP MCP transport readiness derived from `initialize.agentCapabilities.mcpCapabilities.http`.
   * - `'supported'`: agent explicitly advertised `mcpCapabilities.http === true`.
   * - `'unsupported'`: agent explicitly advertised `mcpCapabilities` without `http: true` (e.g. `{ http: false }` or `{}`).
   * - `'unknown'`: agent omitted `mcpCapabilities` from `initialize`.
   */
  get httpMcpStatus(): AcpHttpMcpSupportStatus {
    const mcpCaps = this.capabilities?.mcpCapabilities
    if (!mcpCaps) return 'unknown'
    return mcpCaps.http === true ? 'supported' : 'unsupported'
  }

  get supportsHttpMcp(): boolean | undefined {
    const status = this.httpMcpStatus
    if (status === 'unknown') return undefined
    return status === 'supported'
  }

  private filterMcpServersForCapabilities(
    mcpServers?: AcpMcpServerConfig[],
  ): AcpMcpServerConfig[] {
    if (!Array.isArray(mcpServers) || mcpServers.length === 0)
      return []
    const mcpCaps = this.capabilities?.mcpCapabilities
    if (!mcpCaps)
      return mcpServers

    const allowHttp = mcpCaps.http === true
    const allowSse = mcpCaps.sse === true
    const kept: AcpMcpServerConfig[] = []
    const droppedNames: string[] = []

    for (const server of mcpServers) {
      const inferredType = server.type ?? (server.url && !server.command ? 'http' : 'stdio')
      if (inferredType === 'http' && !allowHttp) {
        droppedNames.push(server.name)
        continue
      }
      if (inferredType === 'sse' && !allowSse) {
        droppedNames.push(server.name)
        continue
      }
      kept.push(server)
    }

    if (droppedNames.length > 0) {
      this.emit('mcp_servers_filtered', {
        droppedServerNames: droppedNames,
        httpMcpStatus: this.httpMcpStatus,
      })
    }

    return kept
  }

  constructor(
    protected readonly childProcess: ChildProcess,
    options: AcpClientOptions = {},
  ) {
    super()
    this.label = options.label?.trim() || 'ACP'
    if (options.onRequest) {
      this.requestHandler = options.onRequest
    }
    if (options.onPermission) {
      this.permissionHandler = options.onPermission
    }
    this.setupProcess()
  }

  isClosed(): boolean {
    return this.closed
  }

  stderrTail(): string {
    return this.stderrCollector?.getTail() ?? ''
  }

  setRequestHandler(handler: AcpServerRequestHandler | null): void {
    this.requestHandler = handler
  }

  setPermissionHandler(handler: CliPermissionHandler | null): void {
    this.permissionHandler = handler
  }

  private rejectAllPending(error: Error): void {
    for (const pending of this.pendingRequests.values()) {
      pending.reject(error)
    }
    this.pendingRequests.clear()
  }

  private setupProcess(): void {
    if (!this.childProcess.stdout)
      throw new Error('Process stdout not readable')

    attachSafeStdinErrorGuard(this.childProcess)
    this.stderrCollector = createStderrTailCollector(this.childProcess)

    const rl = readline.createInterface({
      input: this.childProcess.stdout,
      terminal: false,
    })
    this.rl = rl

    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed)
        return
      try {
        const msg = JSON.parse(trimmed)
        const record = asRecord(msg)
        if (record) {
          this.handleMessage(record)
        }
        else {
          this.emit('protocol_error', new Error('Expected JSON object frame'), trimmed)
        }
      }
      catch (err) {
        this.emit('protocol_error', err, trimmed)
      }
    })

    this.lifecycle = attachProcessLifecycle(this.childProcess, rl, {
      onExit: (code, signal) => {
        const wasClosed = this.closed
        this.closed = true
        if (this.rl) {
          this.rl.close()
          this.rl = null
        }
        this.stderrCollector?.detach()
        const error = formatProcessExitError(this.label, code, signal, this.stderrTail())
        this.rejectAllPending(error)
        this.sessionListeners.clear()
        this.bufferedMetaUpdates.clear()
        if (!wasClosed || this.listenerCount('close') > 0) {
          this.emit('close', code, signal)
        }
      },
      onError: (error) => {
        this.closed = true
        if (this.rl) {
          this.rl.close()
          this.rl = null
        }
        this.stderrCollector?.detach()
        this.rejectAllPending(error)
        this.sessionListeners.clear()
        this.bufferedMetaUpdates.clear()
        if (this.listenerCount('error') > 0) {
          this.emit('error', error)
        }
      },
      onStdoutEof: () => {
        if (this.closed)
          return
        const stderr = this.stderrTail()
        const suffix = stderr ? `: ${stderr}` : ''
        const error = new Error(`${this.label} stdout closed unexpectedly${suffix}`)
        this.rejectAllPending(error)
      },
    })
  }

  private writeJsonRpcResponse(response: JsonRpcResponse): void {
    if (this.closed)
      return
    tryWriteJsonLine(this.childProcess, response)
  }

  private handleServerRequest(id: number | string, method: string, params: unknown): void {
    void (async () => {
      try {
        if (this.requestHandler) {
          const result = await this.requestHandler(method, params)
          this.writeJsonRpcResponse({ jsonrpc: '2.0', id, result: result === undefined ? null : result })
          return
        }
        if (method === 'session/request_permission') {
          if (!this.permissionHandler) {
            // Fail closed when no approval handler is wired: never leave the agent hung.
            this.writeJsonRpcResponse({
              jsonrpc: '2.0',
              id,
              result: FAIL_CLOSED_PERMISSION_RESULT,
            })
            return
          }
          try {
            const normalized = normalizeAcpPermissionRequest(params)
            const decision = await this.permissionHandler(normalized)
            const result = mapDecisionToAcpPermissionResult(
              decision,
              (params as AcpPermissionRequestParams | undefined)?.options,
            )
            this.writeJsonRpcResponse({ jsonrpc: '2.0', id, result })
          }
          catch {
            // Fail closed on handler throw.
            this.writeJsonRpcResponse({
              jsonrpc: '2.0',
              id,
              result: FAIL_CLOSED_PERMISSION_RESULT,
            })
          }
          return
        }
        this.writeJsonRpcResponse({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        })
      }
      catch (err) {
        if (method === 'session/request_permission') {
          this.writeJsonRpcResponse({
            jsonrpc: '2.0',
            id,
            result: FAIL_CLOSED_PERMISSION_RESULT,
          })
          return
        }
        const message = err instanceof Error ? err.message : String(err)
        const errorCode = typeof (err as { code?: unknown } | null)?.code === 'number'
          ? (err as { code: number }).code
          : -32603
        this.writeJsonRpcResponse({
          jsonrpc: '2.0',
          id,
          error: { code: errorCode, message },
        })
      }
    })()
  }

  private handleMessage(msg: Record<string, unknown>): void {
    const hasId = 'id' in msg && (typeof msg.id === 'number' || typeof msg.id === 'string')
    const hasMethod = 'method' in msg && typeof msg.method === 'string'

    // Incoming JSON-RPC request from the agent (e.g. session/request_permission).
    if (hasId && hasMethod) {
      this.handleServerRequest(msg.id as number | string, msg.method as string, msg.params)
      return
    }

    if (hasId && !hasMethod) {
      const responseId = typeof msg.id === 'number'
        ? msg.id
        : typeof msg.id === 'string' && /^\d+$/.test(msg.id)
          ? Number(msg.id)
          : null
      if (responseId !== null) {
        const res = msg as unknown as JsonRpcResponse
        const pending = this.pendingRequests.get(responseId)
        if (pending) {
          this.pendingRequests.delete(responseId)
          if (res.error) {
            const rpcError = Object.assign(
              new Error(res.error.message || `JSON-RPC error ${res.error.code}`),
              { code: res.error.code, data: res.error.data },
            )
            pending.reject(rpcError)
          }
          else {
            pending.resolve(res.result)
          }
        }
      }
      return
    }

    if (hasMethod) {
      const notif = msg as unknown as JsonRpcNotification
      if (notif.method === 'session/update' && notif.params) {
        const payload = notif.params as AcpSessionUpdateNotification
        const listeners = this.sessionListeners.get(payload.sessionId)
        if (listeners && listeners.size > 0) {
          for (const listener of listeners) {
            listener(payload)
          }
        }
        else if (
          payload.sessionId
          && BUFFERED_META_UPDATE_TYPES.has(payload.update?.sessionUpdate)
        ) {
          let queue = this.bufferedMetaUpdates.get(payload.sessionId)
          if (!queue) {
            while (this.bufferedMetaUpdates.size >= MAX_BUFFERED_META_SESSIONS) {
              const oldest = this.bufferedMetaUpdates.keys().next().value
              if (oldest === undefined)
                break
              this.bufferedMetaUpdates.delete(oldest)
            }
            queue = []
            this.bufferedMetaUpdates.set(payload.sessionId, queue)
          }
          queue.push(payload)
          if (queue.length > MAX_BUFFERED_META_UPDATES_PER_SESSION) {
            queue.shift()
          }
        }
      }
      this.emit('notification', notif.method, notif.params)
    }
  }

  async sendRequest<T>(method: string, params?: unknown): Promise<T> {
    if (this.closed)
      throw new Error(`${this.label} client is closed`)

    const id = this.nextRequestId++
    const req: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    }

    return await new Promise<T>((resolve, reject) => {
      this.pendingRequests.set(id, {
        resolve: value => resolve(value as T),
        reject,
      })
      void writeJsonLine(this.childProcess, req, this.label).catch((err) => {
        if (this.pendingRequests.delete(id)) {
          reject(err instanceof Error ? err : new Error(String(err)))
        }
      })
    })
  }

  sendNotification(method: string, params?: unknown): void {
    if (this.closed)
      return
    const notif: JsonRpcNotification = {
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    }
    tryWriteJsonLine(this.childProcess, notif)
  }

  onSessionUpdate(
    sessionId: string,
    handler: (notification: AcpSessionUpdateNotification) => void,
  ): () => void {
    let set = this.sessionListeners.get(sessionId)
    if (!set) {
      set = new Set()
      this.sessionListeners.set(sessionId, set)
    }
    set.add(handler)

    return () => {
      const current = this.sessionListeners.get(sessionId)
      if (current) {
        current.delete(handler)
        if (current.size === 0) {
          this.sessionListeners.delete(sessionId)
        }
      }
    }
  }

  drainBufferedSessionUpdates(sessionId: string): AcpSessionUpdateNotification[] {
    const queue = this.bufferedMetaUpdates.get(sessionId)
    if (!queue)
      return []
    this.bufferedMetaUpdates.delete(sessionId)
    return queue
  }

  async initialize(
    clientInfoOrParams?: AcpClientInfo | AcpInitializeParams,
    timeoutMs: number = DEFAULT_INIT_TIMEOUT_MS,
    clientCapabilities?: AcpClientCapabilities,
  ): Promise<AcpInitializeResult> {
    let initParams: AcpInitializeParams
    if (isInitializeParams(clientInfoOrParams)) {
      const capabilities = clientCapabilities ?? clientInfoOrParams.clientCapabilities
      initParams = {
        protocolVersion: clientInfoOrParams.protocolVersion ?? DEFAULT_ACP_PROTOCOL_VERSION,
        clientInfo: clientInfoOrParams.clientInfo,
        ...(capabilities !== undefined ? { clientCapabilities: capabilities } : {}),
      }
    }
    else {
      initParams = {
        protocolVersion: DEFAULT_ACP_PROTOCOL_VERSION,
        clientInfo: clientInfoOrParams ?? DEFAULT_ACP_CLIENT_INFO,
        ...(clientCapabilities !== undefined ? { clientCapabilities } : {}),
      }
    }

    const request = this.sendRequest<AcpInitializeResult>('initialize', initParams)
    const result = await withTimeout(
      request,
      timeoutMs,
      `${this.label} initialize timed out after ${timeoutMs}ms`,
    )
    if (!asRecord(result)) {
      throw createProtocolInvalidError(`${this.label} initialize returned invalid result`)
    }
    this.agentInfo = result.agentInfo
    this.capabilities = result.agentCapabilities
    this.supportsSteering = parseSupportsSteering(result._meta) === true
    return result
  }

  protected createSessionInstance(
    sessionId: string,
    configOptions: AcpConfigOption[],
    modes?: AcpSessionModeState,
    supportsSteering?: boolean,
  ): AcpSession {
    return new AcpSession(sessionId, this, configOptions, modes, supportsSteering)
  }

  async loadSession(
    sessionId: string,
    cwd: string,
    mcpServers?: AcpMcpServerConfig[],
  ): Promise<AcpSession>
  async loadSession(
    options: AcpSessionLoadParams & { model?: string, reasoningEffort?: string },
  ): Promise<AcpSession>
  async loadSession(
    sessionIdOrOptions:
      | string
      | (AcpSessionLoadParams & { model?: string, reasoningEffort?: string }),
    cwd?: string,
    mcpServers?: AcpMcpServerConfig[],
  ): Promise<AcpSession> {
    const options: AcpSessionLoadParams & { model?: string, reasoningEffort?: string }
      = typeof sessionIdOrOptions === 'string'
        ? {
            sessionId: sessionIdOrOptions,
            cwd: cwd || process.cwd(),
            mcpServers: mcpServers ?? [],
          }
        : sessionIdOrOptions
    const filteredMcpServers = this.filterMcpServersForCapabilities(options.mcpServers)
    const result = await this.sendRequest<AcpSessionLoadResult>('session/load', {
      sessionId: options.sessionId,
      cwd: options.cwd,
      mcpServers: filteredMcpServers,
      ...(options._meta ? { _meta: options._meta } : {}),
    })
    if (!asRecord(result)) {
      throw createProtocolInvalidError(`${this.label} session/load returned invalid result`)
    }
    const sessionId = readNonEmptyString(result.sessionId) ?? options.sessionId
    const configOptions = extractConfigOptions(result.configOptions) ?? []
    const modes = extractSessionModeState(result.modes)
    const supportsSteering = parseSupportsSteering(result._meta) ?? this.supportsSteering
    const session = this.createSessionInstance(sessionId, configOptions, modes, supportsSteering)
    if (options.model) {
      await session.setModel(options.model)
    }
    if (options.reasoningEffort) {
      const reasoningOpt = findReasoningConfigOption(session.configOptions)
      if (reasoningOpt) {
        await session.setConfigOption(reasoningOpt.id, options.reasoningEffort)
      }
    }
    return session
  }

  async createSession(options: AcpSessionCreateOptions = {}): Promise<AcpSession> {
    const cwd = options.cwd || process.cwd()
    const resumeSessionId = readNonEmptyString(options.resumeSessionId)
    if (resumeSessionId) {
      return await this.loadSession({
        sessionId: resumeSessionId,
        cwd,
        mcpServers: options.mcpServers ?? [],
        ...(options._meta ? { _meta: options._meta } : {}),
        ...(options.model ? { model: options.model } : {}),
        ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
      })
    }

    const filteredMcpServers = this.filterMcpServersForCapabilities(options.mcpServers)
    const result = await this.sendRequest<AcpSessionNewResult>('session/new', {
      cwd,
      mcpServers: filteredMcpServers,
      ...(options._meta ? { _meta: options._meta } : {}),
    })
    if (!asRecord(result)) {
      throw createProtocolInvalidError(`${this.label} session/new returned invalid result`)
    }

    const configOptions = extractConfigOptions(result.configOptions) ?? []
    const modes = extractSessionModeState(result.modes)
    const supportsSteering = parseSupportsSteering(result._meta) ?? this.supportsSteering
    const session = this.createSessionInstance(result.sessionId, configOptions, modes, supportsSteering)
    if (options.model) {
      await session.setModel(options.model)
    }
    if (options.reasoningEffort) {
      const reasoningOpt = findReasoningConfigOption(session.configOptions)
      if (reasoningOpt) {
        await session.setConfigOption(reasoningOpt.id, options.reasoningEffort)
      }
    }
    return session
  }

  async close(): Promise<void> {
    if (this.closePromise)
      return await this.closePromise

    this.closePromise = (async () => {
      this.closed = true
      this.lifecycle?.markClosed()
      this.rejectAllPending(new Error(`${this.label} client closed`))
      this.sessionListeners.clear()
      this.bufferedMetaUpdates.clear()
      const rl = this.rl
      this.rl = null
      await terminateChildProcess(this.childProcess, {
        rl,
        stderrCollector: this.stderrCollector,
      })
    })()

    return await this.closePromise
  }

  static async spawn(options: AcpSpawnOptions): Promise<AcpClient> {
    const executable = options.executablePath
    const args = options.args ? [...options.args] : []
    const proc = spawn(executable, args, {
      cwd: options.cwd || process.cwd(),
      env: buildSpawnEnv(options.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const client = new AcpClient(proc, {
      label: options.label ?? 'ACP',
      onRequest: options.onRequest,
      onPermission: options.onPermission,
    })

    try {
      await client.initialize(
        {
          clientInfo: options.clientInfo ?? DEFAULT_ACP_CLIENT_INFO,
          protocolVersion: options.protocolVersion ?? DEFAULT_ACP_PROTOCOL_VERSION,
          ...(options.clientCapabilities !== undefined
            ? { clientCapabilities: options.clientCapabilities }
            : {}),
        },
        options.initTimeoutMs,
      )
      return client
    }
    catch (error) {
      await client.close().catch(() => undefined)
      throw error
    }
  }
}
