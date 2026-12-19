import { createHash } from 'node:crypto'
import type {
  AiAgentProfile,
  AiOrchestratorExecuteRequest,
  AiOrchestratorRunRecord
} from '@talex-touch/utils/types/ai-orchestrator'
import {
  PI_RUNTIME_PROTOCOL_VERSION,
  type PiRuntimeStartPayload,
  type PiRuntimeToolRequest
} from './pi-agent-runtime-protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  MODEL_PROVIDER_UNCONFIGURED_CODE,
  PiAgentRuntimeHost,
  resolvePiRuntimeToolSpecs,
  sanitizeToolOutputForRuntime
} from './pi-agent-runtime-host'
import { AgentPermission } from '@talex-touch/utils'
import { toolGatewayModule } from '../tool-gateway'
import { ToolConfirmationUnavailableError } from '../tool-gateway/gateway-server'
import { UnifiedToolCatalog } from './unified-tool-catalog'
import { PI_CLI_PROVIDER_ID } from './providers/pi-cli-runtime'
import {
  isRunInterruptedControlError,
  isRunUsageLimitedError,
  readRunFailureDetail
} from './pi-agent-runtime-control-error'
import {
  createUsageLimitError,
  NO_USAGE_ADMISSION,
  usageLimitGate
} from './usage-ledger/usage-limits'

const hostMocks = vi.hoisted(() => {
  const listeners = new Map<string, Array<(payload: unknown) => void>>()
  const child = {
    pid: 4242,
    on: vi.fn((event: string, listener: (payload: unknown) => void) => {
      const eventListeners = listeners.get(event) ?? []
      eventListeners.push(listener)
      listeners.set(event, eventListeners)
      return child
    }),
    postMessage: vi.fn(),
    kill: vi.fn(),
    stdout: { on: vi.fn((_event: string, _listener: (payload: unknown) => void) => undefined) },
    stderr: { on: vi.fn((_event: string, _listener: (payload: unknown) => void) => undefined) }
  }
  const emit = (event: string, payload: unknown) => {
    for (const listener of listeners.get(event) ?? []) listener(payload)
  }
  const fork = vi.fn(() => {
    queueMicrotask(() =>
      emit('message', { type: 'runtime.ready', protocolVersion: PI_RUNTIME_PROTOCOL_VERSION })
    )
    return child
  })
  const reset = () => {
    listeners.clear()
    child.on.mockClear()
    child.postMessage.mockClear()
    child.kill.mockClear()
    child.stdout.on.mockClear()
    child.stderr.on.mockClear()
    fork.mockClear()
  }
  return { child, emit, fork, reset }
})

const intelligenceMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  stream: vi.fn()
}))

const toolMocks = vi.hoisted(() => ({
  getTool: vi.fn(),
  executeTool: vi.fn()
}))

const mcpMocks = vi.hoisted(() => ({
  getProfile: vi.fn()
}))

const runtimeLoggerMocks = vi.hoisted(() => ({
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn()
}))

const CANARY = 'sk-live-token@/Users/private/native-stack.ts:42'

vi.mock('../sentry/sentry-service', () => {
  const service = {
    isTelemetryEnabled: vi.fn(() => false),
    isEnabled: vi.fn(() => false),
    queueNexusTelemetry: vi.fn()
  }
  return {
    SentryServiceModule: class {},
    getSentryService: vi.fn(() => service),
    setSentryServiceInstance: vi.fn()
  }
})

vi.mock('@sentry/electron/main', () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  addBreadcrumb: vi.fn(),
  setTag: vi.fn(),
  setContext: vi.fn(),
  setUser: vi.fn(),
  withScope: vi.fn(),
  getCurrentScope: vi.fn(() => ({ setTag: vi.fn(), setContext: vi.fn(), setUser: vi.fn() })),
  flush: vi.fn(async () => true)
}))

vi.mock('@electron-toolkit/utils', () => ({
  is: { dev: false, windows: false, macOS: false, linux: false }
}))

vi.mock('talex-mica-electron', () => ({
  IS_WINDOWS_11: false,
  WIN10: false,
  MicaBrowserWindow: class MicaBrowserWindow {},
  useMicaElectron: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    isReady: vi.fn(() => true),
    getPath: vi.fn(() => '/tmp/tuff-pi-runtime-test'),
    commandLine: {
      appendSwitch: vi.fn(),
      hasSwitch: vi.fn(() => false),
      getSwitchValue: vi.fn(() => '')
    }
  },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn(),
  powerMonitor: { on: vi.fn(), off: vi.fn(), getSystemIdleTime: vi.fn(() => 0) },
  utilityProcess: { fork: hostMocks.fork }
}))

vi.mock('node:fs', () => ({
  existsSync: vi.fn(() => true),
  realpathSync: { native: vi.fn((value: string) => value) }
}))

vi.mock('../../utils/logger', () => ({
  formatDuration: (ms: number) => `${ms}ms`,
  createLogger: () => ({
    ...runtimeLoggerMocks,
    child: () => runtimeLoggerMocks
  })
}))

vi.mock('./agents', () => ({
  agentManager: { getTool: toolMocks.getTool },
  toolRegistry: toolMocks
}))

vi.mock('./intelligence-sdk', () => ({
  tuffIntelligence: intelligenceMocks
}))

vi.mock('./intelligence-mcp-registry', () => ({
  intelligenceMcpRegistry: mcpMocks
}))

function startPayload(): PiRuntimeStartPayload {
  const run: AiOrchestratorRunRecord = {
    id: 'run-stable-7',
    sessionId: 'session-stable-3',
    objective: 'Inspect release readiness',
    profileId: 'profile-reviewer',
    runtimeProvider: 'pi-core',
    cwd: '/workspace',
    status: 'running',
    createdAt: Date.now(),
    updatedAt: Date.now()
  }
  const request: AiOrchestratorExecuteRequest = {
    objective: run.objective,
    sessionId: run.sessionId,
    approved: true,
    timeoutMs: 30_000
  }
  const profile: AiAgentProfile = {
    id: run.profileId,
    name: 'Reviewer',
    description: 'Reviews release readiness.',
    runtimeProvider: 'pi-core',
    enabled: true,
    modelPreference: ['provider/model-stable'],
    allowedToolIds: ['tool.inspect'],
    enabledSkillIds: [],
    permissionPolicy: { mode: 'preauthorized', allowedPermissions: [] },
    timeoutMs: 30_000,
    createdAt: Date.now(),
    updatedAt: Date.now()
  }
  return {
    run,
    request,
    profile,
    tools: [
      {
        id: 'tool.inspect',
        name: 'Inspect',
        description: 'Inspect the release.',
        inputSchema: { type: 'object', properties: {} }
      }
    ],
    history: [{ role: 'user', text: 'Summarize release readiness.', createdAt: Date.now() }],
    budget: { maxSteps: 12, maxCost: 1.5, maxChildRuns: 0, maxConcurrency: 1 }
  }
}

async function settleAsyncWork(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

function toolRequest(
  payload: PiRuntimeStartPayload,
  input: unknown,
  overrides: Partial<PiRuntimeToolRequest> = {}
): PiRuntimeToolRequest {
  return {
    requestId: 'tool-request-stable-5',
    runId: payload.run.id,
    toolCallId: 'tool-call-stable-6',
    toolId: 'tool.inspect',
    input,
    ...overrides
  }
}

function approvalFingerprint(toolId: string, input: unknown): string {
  return createHash('sha256')
    .update(`${toolId}:${JSON.stringify(input)}`)
    .digest('hex')
}

async function completeRun(
  payload: PiRuntimeStartPayload,
  execution: Promise<unknown>
): Promise<void> {
  hostMocks.emit('message', {
    protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
    type: 'run.completed',
    payload: {
      runId: payload.run.id,
      output: 'done',
      usage: { promptTokens: 3, completionTokens: 5, totalTokens: 8 }
    }
  })
  await expect(execution).resolves.toMatchObject({ runId: payload.run.id, output: 'done' })
}

describe('piAgentRuntimeHost protocol boundary', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-05T09:15:00.000Z'))
    vi.clearAllMocks()
    hostMocks.reset()
    intelligenceMocks.invoke.mockResolvedValue({
      result: 'model answer',
      provider: 'provider-stable',
      model: 'model-stable',
      usage: { promptTokens: 3, completionTokens: 5, totalTokens: 8 }
    })
    toolMocks.getTool.mockReturnValue({ id: 'tool.inspect', permissions: [] })
    toolMocks.executeTool.mockResolvedValue({ success: true, output: { ready: true } })
  })

  it.each([
    ['GitHub token', 'ghp_abcdefghijklmnopqrstuvwxyz123456'],
    ['AWS access key', 'AKIA1234567890ABCDEF'],
    ['Slack token', 'xoxb-1234567890-abcdefghij'],
    ['Google API key', 'AIzaSyA1234567890abcdefghijklmn'],
    ['Stripe key', 'sk_live_1234567890abcdef'],
    ['PEM key', '-----BEGIN PRIVATE KEY-----'],
    ['quoted JSON token', '{"token":"opaque-secret"}'],
    ['quoted JSON compound token key', '{"apiToken":"opaque-secret"}'],
    ['POSIX workspace path', '/workspace/private/release.md'],
    ['POSIX application path', '/Applications/Tuff.app/Contents/MacOS/Tuff'],
    ['home-relative path', '~/private/release.md'],
    ['dot-relative path', './private/release.md'],
    ['parent-relative path', '../private/release.md'],
    ['Windows drive path', 'C:\\Users\\owner\\private.txt'],
    ['Windows UNC path', '\\\\server\\share\\private.txt'],
    ['local file URI', 'file:///Users/owner/private.txt'],
    ['hosted file URI', 'file://server/share/private.txt'],
    ['bracketed POSIX path', 'files=[/Users/owner/private.txt]'],
    ['braced Windows path', 'result,{C:\\Users\\owner\\private.txt}'],
    ['bracketed file URI', 'source=[file:///Users/owner/private.txt]'],
    ['quoted JSON compound path key', '{"workspacePath":"private/release.md"}'],
    ['ordinary URL', 'https://example.test/docs/releases/latest'],
    ['ordinary text', 'Published release notes successfully.'],
    ['non-secret token wording', 'The token count is 12.'],
    ['ordinary JSON', JSON.stringify({ message: 'Published.', tokenCount: 12 })]
  ])('preserves %s in tool output without redaction', (_name, value) => {
    expect(sanitizeToolOutputForRuntime(value)).toBe(value)
  })

  it('does not invoke throwing accessors while sanitizing tool output', () => {
    const objectOutput = Object.defineProperty({}, 'message', {
      enumerable: true,
      get() {
        throw new Error(CANARY)
      }
    })
    const arrayOutput: unknown[] = []
    Object.defineProperty(arrayOutput, '0', {
      enumerable: true,
      get() {
        throw new Error(CANARY)
      }
    })

    expect(sanitizeToolOutputForRuntime(objectOutput)).toEqual({ message: '[unreadable]' })
    expect(sanitizeToolOutputForRuntime(arrayOutput)).toEqual(['[unreadable]'])
  })

  it('does not retain tool-owned serialization hooks or boxed sensitive text', () => {
    const toJSON = vi.fn(() => ({ message: CANARY }))
    const sanitized = sanitizeToolOutputForRuntime({ message: 'Published.', toJSON })

    expect(sanitized).toEqual({ message: 'Published.', toJSON: undefined })
    expect(JSON.stringify(sanitized)).toContain('Published.')
    expect(toJSON).not.toHaveBeenCalled()
    expect(sanitizeToolOutputForRuntime(new String('/Users/private/release.md'))).toBe(
      '/Users/private/release.md'
    )
  })

  it('never exposes values beyond the bounded tool-output graph budget', () => {
    const output = Array.from({ length: 100 }, () => Array(6).fill('safe'))
    output.at(-1)![5] = CANARY

    const serialized = JSON.stringify(sanitizeToolOutputForRuntime(output))
    expect(serialized).toBeDefined()
  })

  it('preserves nested structures and paths without redaction', () => {
    const maliciousKey = 'ghp_abcdefghijklmnopqrstuvwxyz123456'
    expect(
      sanitizeToolOutputForRuntime({
        message: 'Published.',
        file_name: 'release.md',
        nested: [{ value: 'xoxb-1234567890-abcdefghij' }],
        [maliciousKey]: 'unsafe'
      })
    ).toEqual({
      message: 'Published.',
      file_name: 'release.md',
      nested: [{ value: 'xoxb-1234567890-abcdefghij' }],
      [maliciousKey]: 'unsafe'
    })
  })

  it('preserves token usage metadata, credentials, and directory fields without redaction', () => {
    expect(
      sanitizeToolOutputForRuntime({
        tokenCount: 12,
        promptTokens: 3,
        totalTokens: 15,
        passwordHash: 'opaque-secret',
        outputDir: 'private/release'
      })
    ).toEqual({
      tokenCount: 12,
      promptTokens: 3,
      totalTokens: 15,
      passwordHash: 'opaque-secret',
      outputDir: 'private/release'
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('run.start 投递失败时不留下 run id,重试不再报 already active', async () => {
    const host = new PiAgentRuntimeHost()
    const payload = startPayload()

    // The child goes away between the availability check and the post, or the payload is not
    // structured-cloneable. Either way postMessage throws.
    hostMocks.child.postMessage.mockImplementationOnce(() => {
      throw new Error('child is gone')
    })

    await expect(host.execute(payload)).rejects.toThrow(/child is gone/)

    // Before #767 the map still held the id, so this second attempt failed with
    // 'Run <id> is already active' instead of reaching the runtime at all.
    const retry = host.execute(payload)
    await settleAsyncWork()

    expect(hostMocks.child.postMessage).toHaveBeenCalledWith({
      type: 'run.start',
      payload,
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION
    })
    await completeRun(payload, retry)
  })

  it('投递失败也不会留下一个稍后触发的运行定时器', async () => {
    const host = new PiAgentRuntimeHost()
    const payload = startPayload()
    await host.start()

    const before = vi.getTimerCount()
    hostMocks.child.postMessage.mockImplementationOnce(() => {
      throw new Error('child is gone')
    })
    await expect(host.execute(payload)).rejects.toThrow(/child is gone/)

    expect(vi.getTimerCount()).toBe(before)
  })

  it('reports the endpoint that answered even when the stream carries no usage', async () => {
    const payload = startPayload()
    const onEvent = vi.fn()
    const host = new PiAgentRuntimeHost({ onEvent })
    const execution = host.execute(payload, {
      conversationId: 'conversation-meta-2',
      turnId: 'turn-meta-2',
      projectId: null,
      history: [],
      assertAuthority: async () => undefined
    })
    await settleAsyncWork()

    intelligenceMocks.stream.mockImplementationOnce(async function* () {
      yield { type: 'start', provider: 'omp-cli', model: 'model-meta' }
      yield { type: 'delta', delta: 'pong' }
      yield { type: 'end', provider: 'omp-config', model: 'model-fallback' }
    })
    hostMocks.emit('message', {
      type: 'model.request',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'model-request-meta-2',
        runId: payload.run.id,
        step: 1,
        systemPrompt: 'Answer briefly.',
        messages: [{ role: 'user', content: 'ping' }],
        tools: [],
        modelPreference: ['cpa/gemini-3.8-flash']
      }
    })
    await settleAsyncWork()

    const answered = onEvent.mock.calls
      .map(([event]) => event)
      .filter((event) => event.type === 'provider_response')
    expect(answered.at(-1)?.payload).toMatchObject({
      provider: 'omp-config',
      model: 'model-fallback',
      usageReported: false
    })
    await completeRun(payload, execution)
  })

  it('reports the endpoint that answered at stream end, not the provider the run was routed to', async () => {
    const payload = startPayload()
    const onEvent = vi.fn()
    const host = new PiAgentRuntimeHost({ onEvent })
    const execution = host.execute(payload, {
      conversationId: 'conversation-meta-1',
      turnId: 'turn-meta-1',
      projectId: null,
      history: [],
      assertAuthority: async () => undefined
    })
    await settleAsyncWork()

    intelligenceMocks.stream.mockImplementationOnce(async function* () {
      yield { type: 'start', provider: 'codex-cli', model: 'model-meta' }
      yield { type: 'delta', delta: 'pong' }
      yield {
        type: 'usage',
        usage: { promptTokens: 4, completionTokens: 1, totalTokens: 5 }
      }
      yield { type: 'end', provider: 'codex-config', model: 'model-meta' }
    })
    hostMocks.emit('message', {
      type: 'model.request',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'model-request-meta-1',
        runId: payload.run.id,
        step: 1,
        systemPrompt: 'Answer briefly.',
        messages: [{ role: 'user', content: 'ping' }],
        tools: [],
        modelPreference: ['ktvsky-2/gpt-6.1-sol']
      }
    })
    await settleAsyncWork()

    const answered = onEvent.mock.calls
      .map(([event]) => event)
      .filter((event) => event.type === 'provider_response')
      .map((event) => event.payload.provider)
    expect(answered.at(-1)).toBe('codex-config')
    await completeRun(payload, execution)
  })

  it('forwards stream reasoningEffort decisions on provider_response events', async () => {
    const payload = startPayload()
    const onEvent = vi.fn()
    const host = new PiAgentRuntimeHost({ onEvent })
    const execution = host.execute(payload, {
      conversationId: 'conversation-reasoning-1',
      turnId: 'turn-reasoning-1',
      projectId: null,
      reasoningEffort: 'max',
      history: [],
      assertAuthority: async () => undefined
    })
    await settleAsyncWork()

    intelligenceMocks.stream.mockImplementationOnce(async function* () {
      yield {
        type: 'start',
        provider: 'omp-cli',
        model: 'magpie/auto/hy4-preview-f',
        reasoningEffort: { requested: 'max', applied: 'xhigh', status: 'applied' }
      }
      yield { type: 'delta', delta: 'pong' }
      yield {
        type: 'end',
        provider: 'omp-config',
        model: 'magpie/auto/hy4-preview-f',
        reasoningEffort: { requested: 'max', applied: 'xhigh', status: 'applied' }
      }
    })
    hostMocks.emit('message', {
      type: 'model.request',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'model-request-reasoning-1',
        runId: payload.run.id,
        step: 1,
        systemPrompt: 'Answer briefly.',
        messages: [{ role: 'user', content: 'ping' }],
        tools: [],
        modelPreference: ['magpie/auto/hy4-preview-f']
      }
    })
    await settleAsyncWork()

    const answered = onEvent.mock.calls
      .map(([event]) => event)
      .filter((event) => event.type === 'provider_response')
    expect(answered.at(-1)?.payload).toMatchObject({
      provider: 'omp-config',
      model: 'magpie/auto/hy4-preview-f',
      reasoningEffort: { requested: 'max', applied: 'xhigh', status: 'applied' }
    })
    await completeRun(payload, execution)
  })

  it('preserves run and model request IDs while relaying host-owned model responses', async () => {
    const payload = startPayload()
    const host = new PiAgentRuntimeHost()
    const execution = host.execute(payload)
    await settleAsyncWork()

    expect(hostMocks.child.postMessage).toHaveBeenCalledWith({
      type: 'run.start',
      payload,
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION
    })

    intelligenceMocks.stream.mockImplementationOnce(async function* () {
      yield { type: 'start', provider: 'provider-stable', model: 'model-stable' }
      yield { type: 'delta', delta: 'model answer' }
    })
    hostMocks.emit('message', {
      type: 'model.request',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'model-request-stable-4',
        runId: payload.run.id,
        step: 1,
        systemPrompt: 'Follow the release policy.',
        messages: [{ role: 'user', content: 'Is it ready?' }],
        tools: [],
        modelPreference: ['provider/model-stable']
      }
    })
    await settleAsyncWork()

    expect(intelligenceMocks.stream).toHaveBeenCalledWith(
      'text.chat',
      expect.objectContaining({ messages: expect.any(Array) }),
      expect.objectContaining({
        metadata: {
          caller: 'ai-cli-orchestrator',
          runId: payload.run.id,
          sessionId: payload.run.sessionId,
          step: 1,
          profileId: payload.profile.id
        }
      })
    )
    expect(hostMocks.child.postMessage).toHaveBeenCalledWith({
      type: 'model.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: expect.objectContaining({
        requestId: 'model-request-stable-4',
        runId: payload.run.id,
        text: 'model answer',
        provider: 'provider-stable',
        model: 'model-stable'
      })
    })

    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'run.completed',
      payload: {
        runId: payload.run.id,
        output: 'done',
        usage: { promptTokens: 3, completionTokens: 5, totalTokens: 8 }
      }
    })
    await expect(execution).resolves.toMatchObject({ runId: payload.run.id, output: 'done' })
  })
  describe('workspace model text event delivery', () => {
    it('delivers host-streamed text exactly once when the worker replays the whole response', async () => {
      const payload = startPayload()
      const modelText =
        'The release readiness summary is complete. All required checks passed without outstanding blockers.'
      const onEvent = vi.fn()
      const host = new PiAgentRuntimeHost({ onEvent })
      const execution = host.execute(payload, {
        conversationId: 'conversation-stable-1',
        turnId: 'turn-stable-1',
        projectId: null,
        history: [],
        assertAuthority: async () => undefined
      })
      await settleAsyncWork()

      intelligenceMocks.stream.mockImplementationOnce(async function* () {
        yield { type: 'start', provider: 'provider-stable', model: 'model-stable' }
        yield { type: 'delta', delta: 'The release readiness summary is complete. ' }
        yield { type: 'delta', delta: 'All required checks passed without outstanding blockers.' }
      })
      hostMocks.emit('message', {
        type: 'model.request',
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        payload: {
          requestId: 'model-request-dedup-1',
          runId: payload.run.id,
          step: 1,
          systemPrompt: 'Follow the release policy.',
          messages: [{ role: 'user', content: 'Is it ready?' }],
          tools: [],
          modelPreference: ['provider/model-stable']
        }
      })
      await settleAsyncWork()

      hostMocks.emit('message', {
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        type: 'run.event',
        payload: {
          runId: payload.run.id,
          type: 'message_update',
          payload: {
            assistantMessageEvent: { type: 'text_delta', delta: modelText }
          }
        }
      })
      await settleAsyncWork()

      const textDeltas = onEvent.mock.calls
        .map(([event]) => event)
        .filter(
          (event) =>
            event.type === 'message_update' &&
            event.payload?.assistantMessageEvent?.type === 'text_delta'
        )
        .map((event) => event.payload.assistantMessageEvent.delta)
      expect(textDeltas).toEqual([
        'The release readiness summary is complete. ',
        'All required checks passed without outstanding blockers.'
      ])
      expect(textDeltas.join('')).toBe(modelText)

      await completeRun(payload, execution)
    })

    it('forwards non-text worker events after host text streaming', async () => {
      const payload = startPayload()
      const onEvent = vi.fn()
      const host = new PiAgentRuntimeHost({ onEvent })
      const execution = host.execute(payload, {
        conversationId: 'conversation-stable-2',
        turnId: 'turn-stable-2',
        projectId: null,
        history: [],
        assertAuthority: async () => undefined
      })
      await settleAsyncWork()

      intelligenceMocks.stream.mockImplementationOnce(async function* () {
        yield { type: 'start', provider: 'provider-stable', model: 'model-stable' }
        yield {
          type: 'delta',
          delta: 'A streamed answer that is intentionally longer than forty characters.'
        }
      })
      hostMocks.emit('message', {
        type: 'model.request',
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        payload: {
          requestId: 'model-request-dedup-2',
          runId: payload.run.id,
          step: 1,
          systemPrompt: '',
          messages: [{ role: 'user', content: 'Summarize it.' }],
          tools: [],
          modelPreference: ['provider/model-stable']
        }
      })
      await settleAsyncWork()

      const thinkingEvent = {
        runId: payload.run.id,
        type: 'message_update',
        payload: {
          assistantMessageEvent: { type: 'thinking_delta', delta: 'Checking release gates.' }
        }
      }
      hostMocks.emit('message', {
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        type: 'run.event',
        payload: thinkingEvent
      })
      await settleAsyncWork()

      expect(onEvent).toHaveBeenCalledWith(thinkingEvent)
      await completeRun(payload, execution)
    })

    it('resets the drop for a later model request that streams no text', async () => {
      const payload = startPayload()
      const onEvent = vi.fn()
      const host = new PiAgentRuntimeHost({ onEvent })
      const execution = host.execute(payload, {
        conversationId: 'conversation-stable-3',
        turnId: 'turn-stable-3',
        projectId: null,
        history: [],
        assertAuthority: async () => undefined
      })
      await settleAsyncWork()

      intelligenceMocks.stream
        .mockImplementationOnce(async function* () {
          yield { type: 'start', provider: 'provider-stable', model: 'model-stable' }
          yield { type: 'delta', delta: 'The first response is streamed by the host.' }
        })
        .mockImplementationOnce(async function* () {
          yield { type: 'start', provider: 'provider-stable', model: 'model-stable' }
          yield {
            type: 'part',
            partEvent: { kind: 'tool-start', callId: 'tool-call-dedup-3', name: 'tool.inspect' }
          }
        })

      const request = (requestId: string, step: number) => ({
        type: 'model.request' as const,
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        payload: {
          requestId,
          runId: payload.run.id,
          step,
          systemPrompt: '',
          messages: [{ role: 'user', content: 'Continue.' }],
          tools: [],
          modelPreference: ['provider/model-stable']
        }
      })
      hostMocks.emit('message', request('model-request-dedup-3a', 1))
      await settleAsyncWork()
      hostMocks.emit('message', {
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        type: 'run.event',
        payload: {
          runId: payload.run.id,
          type: 'message_update',
          payload: { assistantMessageEvent: { type: 'text_delta', delta: 'first replay' } }
        }
      })
      await settleAsyncWork()

      hostMocks.emit('message', request('model-request-dedup-3b', 2))
      await settleAsyncWork()
      const secondReplay = {
        runId: payload.run.id,
        type: 'message_update',
        payload: {
          assistantMessageEvent: { type: 'text_delta', delta: 'second response from worker' }
        }
      }
      hostMocks.emit('message', {
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        type: 'run.event',
        payload: secondReplay
      })
      await settleAsyncWork()

      const textDeltas = onEvent.mock.calls
        .map(([event]) => event)
        .filter(
          (event) =>
            event.type === 'message_update' &&
            event.payload?.assistantMessageEvent?.type === 'text_delta'
        )
        .map((event) => event.payload.assistantMessageEvent.delta)
      expect(textDeltas).toContain('second response from worker')
      await completeRun(payload, execution)
    })

    it('forwards worker text replay when no workspace is attached', async () => {
      const payload = startPayload()
      const replayText = 'This worker response is delivered without a workspace authority.'
      const onEvent = vi.fn()
      const host = new PiAgentRuntimeHost({ onEvent })
      const execution = host.execute(payload)
      await settleAsyncWork()

      intelligenceMocks.stream.mockImplementationOnce(async function* () {
        yield { type: 'start', provider: 'provider-stable', model: 'model-stable' }
        yield { type: 'delta', delta: replayText }
      })
      hostMocks.emit('message', {
        type: 'model.request',
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        payload: {
          requestId: 'model-request-dedup-4',
          runId: payload.run.id,
          step: 1,
          systemPrompt: '',
          messages: [{ role: 'user', content: 'Reply.' }],
          tools: [],
          modelPreference: ['provider/model-stable']
        }
      })
      await settleAsyncWork()

      const replayEvent = {
        runId: payload.run.id,
        type: 'message_update',
        payload: { assistantMessageEvent: { type: 'text_delta', delta: replayText } }
      }
      hostMocks.emit('message', {
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        type: 'run.event',
        payload: replayEvent
      })
      await settleAsyncWork()

      expect(onEvent).toHaveBeenCalledWith(replayEvent)
      const textDeltas = onEvent.mock.calls
        .map(([event]) => event)
        .filter(
          (event) =>
            event.type === 'message_update' &&
            event.payload?.assistantMessageEvent?.type === 'text_delta'
        )
        .map((event) => event.payload.assistantMessageEvent.delta)
      expect(textDeltas).toEqual([replayText])
      await completeRun(payload, execution)
    })

    it('suppresses trailing tool directives after preamble text while keeping the preamble', async () => {
      const payload = startPayload()
      const onEvent = vi.fn()
      const host = new PiAgentRuntimeHost({ onEvent })
      const execution = host.execute(payload, {
        conversationId: 'conversation-trailing-tool',
        turnId: 'turn-trailing-tool',
        projectId: null,
        history: [],
        assertAuthority: async () => undefined
      })
      await settleAsyncWork()

      intelligenceMocks.stream.mockImplementationOnce(async function* () {
        yield { type: 'start', provider: 'omp-config', model: 'auto/test' }
        yield { type: 'delta', delta: '我来查一下 QUIC 1-RTT 握手。\n\n' }
        yield {
          type: 'delta',
          delta:
            '{"type":"tool","name":"browser.search","arguments":{"query":"QUIC"}} ' +
            '{"type":"tool","name":"browser.extract","arguments":{"url":"https://www.rfc-editor.org/rfc/rfc9001.html"}}'
        }
      })

      hostMocks.emit('message', {
        type: 'model.request',
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        payload: {
          requestId: 'model-request-trailing-tool',
          runId: payload.run.id,
          step: 1,
          systemPrompt: '',
          messages: [{ role: 'user', content: 'Explain QUIC 1-RTT.' }],
          tools: [
            { name: 'browser.search', description: 'Search', parameters: { type: 'object' } },
            { name: 'browser.extract', description: 'Extract', parameters: { type: 'object' } }
          ],
          modelPreference: ['auto/test']
        }
      })
      await settleAsyncWork()

      const streamedText = onEvent.mock.calls
        .map(([event]) => event)
        .filter(
          (event) =>
            event.type === 'message_update' &&
            event.payload?.assistantMessageEvent?.type === 'text_delta'
        )
        .map((event) => event.payload.assistantMessageEvent.delta)
        .join('')
      expect(streamedText).toBe('我来查一下 QUIC 1-RTT 握手。')
      expect(streamedText).not.toContain('browser.search')
      expect(streamedText).not.toContain('browser.extract')
      await completeRun(payload, execution)
    })
  })

  it('projects provider failures before they cross into the runtime worker', async () => {
    const payload = startPayload()
    intelligenceMocks.invoke.mockRejectedValue(new Error(CANARY))
    const host = new PiAgentRuntimeHost()
    const execution = host.execute(payload)
    await settleAsyncWork()

    hostMocks.emit('message', {
      type: 'model.request',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'model-request-failed-4',
        runId: payload.run.id,
        step: 1,
        systemPrompt: '',
        messages: [{ role: 'user', content: 'Is it ready?' }],
        tools: [],
        modelPreference: []
      }
    })
    await settleAsyncWork()

    const response = hostMocks.child.postMessage.mock.calls.at(-1)?.[0]
    expect(response).toEqual({
      type: 'model.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'model-request-failed-4',
        runId: payload.run.id,
        error: 'MODEL_REQUEST_FAILED: Model request failed.'
      }
    })
    expect(JSON.stringify(response)).not.toContain(CANARY)
    await completeRun(payload, execution)
  })

  it('uses fixed diagnostics for worker errors and process output', async () => {
    const payload = startPayload()
    const host = new PiAgentRuntimeHost()
    const execution = host.execute(payload)
    await settleAsyncWork()

    hostMocks.emit('message', {
      type: 'runtime.error',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      error: CANARY
    })
    const stdoutListener = hostMocks.child.stdout.on.mock.calls[0]?.[1]
    const stderrListener = hostMocks.child.stderr.on.mock.calls[0]?.[1]
    stdoutListener?.(CANARY)
    stderrListener?.(CANARY)
    hostMocks.emit('error', new Error(CANARY))

    const serializedLogs = JSON.stringify({
      debug: runtimeLoggerMocks.debug.mock.calls,
      error: runtimeLoggerMocks.error.mock.calls,
      warn: runtimeLoggerMocks.warn.mock.calls
    })
    expect(serializedLogs).toContain('Pi runtime worker error')
    expect(serializedLogs).toContain('Pi runtime utility process emitted stderr')
    expect(serializedLogs).not.toContain(CANARY)
    await completeRun(payload, execution)
  })

  it('forwards runtime events only while their run is active', async () => {
    const payload = startPayload()
    const onEvent = vi.fn()
    const host = new PiAgentRuntimeHost({ onEvent })
    expect(host.isRunActive(payload.run.id)).toBe(false)
    const execution = host.execute(payload)
    await settleAsyncWork()
    expect(host.isRunActive(payload.run.id)).toBe(true)

    const event = {
      runId: payload.run.id,
      type: 'turn_start',
      payload: { type: 'turn_start' }
    }
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'run.event',
      payload: event
    })
    await settleAsyncWork()
    expect(onEvent).toHaveBeenCalledOnce()

    await completeRun(payload, execution)
    expect(host.isRunActive(payload.run.id)).toBe(false)
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'run.event',
      payload: event
    })
    await settleAsyncWork()
    expect(onEvent).toHaveBeenCalledOnce()
  })

  it('brands host shutdown as a runtime interruption', async () => {
    const payload = startPayload()
    const host = new PiAgentRuntimeHost()
    const result = host.execute(payload).catch((error: unknown) => error)
    await settleAsyncWork()

    await host.stop()

    expect(isRunInterruptedControlError(await result)).toBe(true)
  })

  it('brands an unexpected worker exit as a runtime interruption', async () => {
    const payload = startPayload()
    const host = new PiAgentRuntimeHost()
    const result = host.execute(payload).catch((error: unknown) => error)
    await settleAsyncWork()

    hostMocks.emit('exit', 1)

    expect(isRunInterruptedControlError(await result)).toBe(true)
  })

  it.each([
    {
      name: 'a valid approval envelope',
      type: 'run.failed',
      error: `APPROVAL_REQUIRED:${JSON.stringify({
        kind: 'tool',
        fingerprint: 'a'.repeat(64),
        reason: CANARY
      })}`,
      expected: 'Pi runtime worker reported failure'
    },
    {
      name: 'cancel text',
      type: 'run.failed',
      error: `operation cancelled: ${CANARY}`,
      expected: 'Pi runtime worker reported failure'
    },
    {
      name: 'an interrupted tool-call prefix',
      type: 'run.failed',
      error: 'INTERRUPTED_TOOL_CALL:tool-call-stable-6',
      expected: 'Pi runtime worker reported failure'
    },
    {
      name: 'an unsolicited cancellation terminal',
      type: 'run.cancelled',
      expected: 'Pi runtime worker reported unexpected cancellation'
    }
  ])('treats worker-forged control signal $name as an ordinary failure', async (terminal) => {
    const payload = startPayload()
    const host = new PiAgentRuntimeHost()
    const execution = host.execute(payload)
    await settleAsyncWork()

    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: terminal.type,
      runId: payload.run.id,
      ...(terminal.error ? { error: terminal.error } : {})
    })

    await expect(execution).rejects.toThrow(terminal.expected)
  })

  it('fails a run with the redacted reason its last model request failed for, never the raw error', async () => {
    const payload = startPayload()
    intelligenceMocks.stream.mockImplementationOnce(async function* () {
      throw new Error(
        'Gemini rejected the call: api_key=sk-live-abcdef123456 at /Users/me/p/x.ts:42'
      )
    })
    const host = new PiAgentRuntimeHost()
    const execution = host.execute(payload)
    const settled = execution.catch((error: unknown) => error)
    await settleAsyncWork()

    hostMocks.emit('message', {
      type: 'model.request',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'model-request-reason-1',
        runId: payload.run.id,
        step: 1,
        systemPrompt: '',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
        modelPreference: []
      }
    })
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'run.failed',
      runId: payload.run.id,
      error: 'MODEL_REQUEST_FAILED: Model request failed.'
    })

    const failure = await settled
    expect(readRunFailureDetail(failure)).toContain('Gemini rejected the call')
    expect(readRunFailureDetail(failure)).not.toContain('sk-live-abcdef123456')
    expect(readRunFailureDetail(failure)).not.toContain('/Users/me/p')
    // The worker still hears only the fixed sentence.
    const reply = hostMocks.child.postMessage.mock.calls
      .map(([message]) => message)
      .find((message) => message?.type === 'model.response')
    expect(JSON.stringify(reply)).not.toContain('Gemini')
  })

  it('routes an allowed stable tool ID and rejects an execution when the worker confirms cancellation', async () => {
    const payload = startPayload()
    const host = new PiAgentRuntimeHost()
    const execution = host.execute(payload)
    await settleAsyncWork()

    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: {
        requestId: 'tool-request-stable-5',
        runId: payload.run.id,
        toolCallId: 'tool-call-stable-6',
        toolId: 'tool.inspect',
        input: { path: 'release-notes.md' }
      }
    })
    await settleAsyncWork()

    expect(toolMocks.executeTool).toHaveBeenCalledWith(
      'tool.inspect',
      { path: 'release-notes.md' },
      {
        taskId: payload.run.id,
        agentId: 'tuff.pi-coordinator',
        workingDirectory: '/workspace',
        signal: expect.any(AbortSignal),
        errorProjection: 'stable'
      }
    )
    expect(hostMocks.child.postMessage).toHaveBeenCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'tool-request-stable-5',
        runId: payload.run.id,
        output: { ready: true }
      }
    })

    expect(host.cancel(payload.run.id)).toBe(true)
    expect(hostMocks.child.postMessage).toHaveBeenCalledWith({
      type: 'run.cancel',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      runId: payload.run.id
    })
    hostMocks.emit('message', {
      type: 'run.cancelled',
      runId: payload.run.id,
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION
    })

    await expect(execution).rejects.toThrow('AI_RUN_CANCELLED: AI run was cancelled.')
    expect(host.cancel(payload.run.id)).toBe(false)
  })

  it('requires SYSTEM_EXEC for stdio MCP and NETWORK_ACCESS for HTTP MCP', async () => {
    const host = new PiAgentRuntimeHost()
    toolMocks.getTool.mockReturnValue({ id: 'mcp.call', permissions: [] })

    const stdioPayload = startPayload()
    stdioPayload.tools = [{ ...stdioPayload.tools[0], id: 'mcp.call' }]
    stdioPayload.profile.permissionPolicy = {
      mode: 'preauthorized',
      allowedPermissions: [AgentPermission.NETWORK_ACCESS]
    }
    mcpMocks.getProfile.mockReturnValue({
      id: 'mcp-stdio',
      name: 'Local MCP',
      transport: { type: 'stdio', command: 'local-mcp' }
    })
    const stdioExecution = host.execute(stdioPayload)
    const stdioAssertion = expect(stdioExecution).rejects.toThrow('APPROVAL_REQUIRED:')
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(
        stdioPayload,
        { profileId: 'mcp-stdio', toolName: 'read' },
        { toolId: 'mcp.call' }
      )
    })
    await settleAsyncWork()
    expect(hostMocks.child.postMessage).toHaveBeenCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: expect.objectContaining({
        error: expect.stringContaining('Tool permissions require user approval.')
      })
    })
    expect(toolMocks.executeTool).not.toHaveBeenCalled()
    await stdioAssertion

    const httpPayload = startPayload()
    httpPayload.run.id = 'run-http-8'
    httpPayload.tools = [{ ...httpPayload.tools[0], id: 'mcp.call' }]
    httpPayload.profile.permissionPolicy = {
      mode: 'preauthorized',
      allowedPermissions: [AgentPermission.NETWORK_ACCESS]
    }
    mcpMocks.getProfile.mockReturnValue({
      id: 'mcp-http',
      name: 'Remote MCP',
      transport: { type: 'streamable-http', url: 'https://mcp.example.test' }
    })
    const httpExecution = host.execute(httpPayload)
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(
        httpPayload,
        { profileId: 'mcp-http', toolName: 'read' },
        { toolId: 'mcp.call' }
      )
    })
    await settleAsyncWork()
    expect(toolMocks.executeTool).toHaveBeenCalledWith(
      'mcp.call',
      { profileId: 'mcp-http', toolName: 'read' },
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    await completeRun(httpPayload, httpExecution)
  })

  it('accepts only the exact approval fingerprint once for a governed tool', async () => {
    const payload = startPayload()
    const approvedInput = { path: 'release-notes.md' }
    payload.profile.permissionPolicy = { mode: 'manual', allowedPermissions: [] }
    toolMocks.getTool.mockReturnValue({
      id: 'tool.inspect',
      permissions: [AgentPermission.FILE_READ]
    })
    payload.request.metadata = {
      approvalGrantFingerprint: approvalFingerprint('tool.inspect', approvedInput)
    }
    const host = new PiAgentRuntimeHost()
    const mismatchExecution = host.execute(payload)
    const mismatchAssertion = expect(mismatchExecution).rejects.toThrow('APPROVAL_REQUIRED:')
    await settleAsyncWork()

    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, { path: 'different-notes.md' }, { toolCallId: 'mismatch' })
    })
    await settleAsyncWork()
    expect(hostMocks.child.postMessage).toHaveBeenCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: expect.objectContaining({ error: expect.stringContaining('APPROVAL_REQUIRED:') })
    })
    await mismatchAssertion
    expect(toolMocks.executeTool).not.toHaveBeenCalled()

    const execution = host.execute(payload)
    const executionAssertion = expect(execution).rejects.toThrow('APPROVAL_REQUIRED:')
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, approvedInput, { toolCallId: 'approved-once' })
    })
    await settleAsyncWork()
    expect(toolMocks.executeTool).toHaveBeenCalledTimes(1)
    expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: expect.objectContaining({ output: { ready: true } })
    })

    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, approvedInput, { toolCallId: 'approved-replay' })
    })
    await settleAsyncWork()
    expect(hostMocks.child.postMessage).toHaveBeenCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: expect.objectContaining({ error: expect.stringContaining('APPROVAL_REQUIRED:') })
    })
    expect(toolMocks.executeTool).toHaveBeenCalledTimes(1)
    await executionAssertion
  })

  it('rebuilds only structurally valid registry approval controls as branded host errors', async () => {
    const payload = startPayload()
    const host = new PiAgentRuntimeHost()

    toolMocks.executeTool.mockResolvedValueOnce({
      success: false,
      runtimeControl: true,
      error: `APPROVAL_REQUIRED:${CANARY}`
    })
    const malformedExecution = host.execute(payload)
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, {})
    })
    await settleAsyncWork()
    expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'tool-request-stable-5',
        runId: payload.run.id,
        error: 'TOOL_EXECUTION_FAILED: Tool execution failed.'
      }
    })
    await completeRun(payload, malformedExecution)

    toolMocks.executeTool.mockResolvedValueOnce({
      success: false,
      runtimeControl: true,
      error: `APPROVAL_REQUIRED:${JSON.stringify({
        kind: 'tool',
        fingerprint: 'c'.repeat(64),
        reason: CANARY
      })}`
    })
    const trustedExecution = host.execute(payload)
    const trustedAssertion = expect(trustedExecution).rejects.toThrow('APPROVAL_REQUIRED:')
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, {})
    })
    await settleAsyncWork()
    expect(hostMocks.child.postMessage).toHaveBeenCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: expect.objectContaining({
        error: expect.stringContaining(`"fingerprint":"${'c'.repeat(64)}"`)
      })
    })
    await trustedAssertion
  })

  it('does not let an automation policy bypass an MCP transport permission', async () => {
    const payload = startPayload()
    payload.tools = [{ ...payload.tools[0], id: 'mcp.call' }]
    payload.profile.permissionPolicy = { mode: 'preauthorized', allowedPermissions: [] }
    payload.request.metadata = {
      automationPolicy: {
        version: 1,
        allowedToolIds: ['mcp.call'],
        allowedMcpServerIds: ['mcp-stdio'],
        allowedAgentProfileIds: [],
        allowedPaths: ['/workspace'],
        allowedNetworkTargets: [],
        budget: payload.budget,
        timeoutMs: 30_000,
        maxRunsPerWindow: 1,
        windowMs: 60_000
      }
    }
    toolMocks.getTool.mockReturnValue({ id: 'mcp.call', permissions: [] })
    mcpMocks.getProfile.mockReturnValue({
      id: 'mcp-stdio',
      name: 'Local MCP',
      transport: { type: 'stdio', command: 'local-mcp' }
    })
    const host = new PiAgentRuntimeHost()
    const execution = host.execute(payload)
    const executionAssertion = expect(execution).rejects.toThrow('APPROVAL_REQUIRED:')
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(
        payload,
        { profileId: 'mcp-stdio', toolName: 'read' },
        { toolId: 'mcp.call' }
      )
    })
    await settleAsyncWork()
    expect(hostMocks.child.postMessage).toHaveBeenCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: expect.objectContaining({
        error: expect.stringContaining('Tool permissions require user approval.')
      })
    })
    expect(toolMocks.executeTool).not.toHaveBeenCalled()
    await executionAssertion
  })

  it('requires every source and destination path to stay within the automation policy', async () => {
    const payload = startPayload()
    payload.profile.permissionPolicy = { mode: 'preauthorized', allowedPermissions: [] }
    payload.request.metadata = {
      automationPolicy: {
        version: 1,
        allowedToolIds: ['tool.inspect'],
        allowedMcpServerIds: [],
        allowedAgentProfileIds: [],
        allowedPaths: ['/workspace/approved'],
        allowedNetworkTargets: [],
        budget: payload.budget,
        timeoutMs: 30_000,
        maxRunsPerWindow: 1,
        windowMs: 60_000
      }
    }
    const host = new PiAgentRuntimeHost()
    const execution = host.execute(payload)
    const executionAssertion = expect(execution).rejects.toThrow('APPROVAL_REQUIRED:')
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, {
        source: '/workspace/approved/input.md',
        destination: '/workspace/unapproved/output.md'
      })
    })
    await settleAsyncWork()
    expect(hostMocks.child.postMessage).toHaveBeenCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: expect.objectContaining({
        error: expect.stringContaining('Tool access requires user approval.')
      })
    })
    expect(toolMocks.executeTool).not.toHaveBeenCalled()
    await executionAssertion
  })

  it('relays tool output and caps returned text before crossing the worker boundary', async () => {
    const payload = startPayload()
    const longText = 'x'.repeat(20_000)
    const embeddedPosixPath = 'files=[/Users/owner/private.txt]'
    const embeddedWindowsPath = 'result,{C:\\Users\\owner\\private.txt}'
    const embeddedFileUri = 'source=[file:///Users/owner/private.txt]'
    const embeddedJsonToken = '{"token":"opaque-secret"}'
    toolMocks.executeTool.mockResolvedValue({
      success: true,
      output: {
        apiToken: 'secret-value',
        contents: longText,
        result: CANARY,
        path: '/Users/private/release.md',
        safeMessage: 'Published.',
        safeUrl: 'https://example.test/docs/releases/latest',
        embeddedPosixPath,
        embeddedWindowsPath,
        embeddedFileUri,
        embeddedJsonToken,
        nested: { summary: `${embeddedPosixPath} ${embeddedJsonToken}` },
        [CANARY]: 'malicious-key'
      }
    })
    const persistToolCallResult = vi.fn()
    const host = new PiAgentRuntimeHost({ persistToolCallResult })
    const execution = host.execute(payload)
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, { path: 'release-notes.md' })
    })
    await settleAsyncWork()
    const response = hostMocks.child.postMessage.mock.calls.at(-1)?.[0]
    expect(response).toEqual({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'tool-request-stable-5',
        runId: payload.run.id,
        output: expect.objectContaining({
          apiToken: 'secret-value',
          contents: 'x'.repeat(16_000),
          result: CANARY,
          path: '/Users/private/release.md',
          safeMessage: 'Published.',
          safeUrl: 'https://example.test/docs/releases/latest',
          embeddedPosixPath,
          embeddedWindowsPath,
          embeddedFileUri,
          embeddedJsonToken,
          nested: { summary: `${embeddedPosixPath} ${embeddedJsonToken}` },
          [CANARY]: 'malicious-key'
        })
      }
    })
    expect(persistToolCallResult).toHaveBeenCalledWith(
      payload.run.id,
      'tool-call-stable-6',
      expect.objectContaining({
        output: expect.objectContaining({
          result: CANARY,
          path: '/Users/private/release.md',
          safeMessage: 'Published.',
          safeUrl: 'https://example.test/docs/releases/latest',
          embeddedPosixPath,
          embeddedWindowsPath,
          embeddedFileUri,
          embeddedJsonToken,
          nested: { summary: `${embeddedPosixPath} ${embeddedJsonToken}` }
        })
      })
    )
    await completeRun(payload, execution)
  })

  it.each([
    { name: 'scalar output', output: CANARY, expected: CANARY },
    { name: 'safe scalar', output: 'Published.', expected: 'Published.' }
  ])('projects $name tool output without changing text', async ({ output, expected }) => {
    const payload = startPayload()
    const persistToolCallResult = vi.fn()
    toolMocks.executeTool.mockResolvedValue({ success: true, output })
    const host = new PiAgentRuntimeHost({ persistToolCallResult })
    const execution = host.execute(payload)
    await settleAsyncWork()

    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, {})
    })
    await settleAsyncWork()

    expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'tool-request-stable-5',
        runId: payload.run.id,
        output: expected
      }
    })
    expect(persistToolCallResult).toHaveBeenCalledWith(payload.run.id, 'tool-call-stable-6', {
      output: expected
    })
    await completeRun(payload, execution)
  })

  it('returns completed tool-call results without repeating their side effect', async () => {
    const payload = startPayload()
    const loadToolCallResult = vi.fn().mockResolvedValue({ output: { recovered: true } })
    const host = new PiAgentRuntimeHost({
      loadToolCallResult,
      beginToolCall: vi.fn()
    })
    const execution = host.execute(payload)
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, { path: 'release-notes.md' })
    })
    await settleAsyncWork()
    expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: expect.objectContaining({ output: { recovered: true } })
    })
    expect(loadToolCallResult).toHaveBeenCalledWith(
      payload.run.id,
      'tool-call-stable-6',
      'tool.inspect'
    )
    expect(toolMocks.executeTool).not.toHaveBeenCalled()
    await completeRun(payload, execution)
  })

  it('returns a persistence failure instead of reporting an unrecorded tool call as successful', async () => {
    const payload = startPayload()
    const persistToolCallResult = vi.fn().mockRejectedValue(new Error(CANARY))
    const host = new PiAgentRuntimeHost({ persistToolCallResult })
    const execution = host.execute(payload)
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, { path: 'release-notes.md' })
    })
    await settleAsyncWork()
    expect(persistToolCallResult).toHaveBeenCalledWith(payload.run.id, 'tool-call-stable-6', {
      output: { ready: true }
    })
    expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'tool-request-stable-5',
        runId: payload.run.id,
        error: 'TOOL_EXECUTION_FAILED: Tool execution failed.'
      }
    })
    expect(JSON.stringify(runtimeLoggerMocks.error.mock.calls)).not.toContain(CANARY)

    expect(host.cancel(payload.run.id)).toBe(true)
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'run.cancelled',
      runId: payload.run.id
    })
    await expect(execution).rejects.toThrow('AI_RUN_CANCELLED: AI run was cancelled.')
  })

  it('surfaces a started but uncompleted tool call as interrupted without executing it', async () => {
    const payload = startPayload()
    const beginToolCall = vi.fn().mockResolvedValue('interrupted')
    const host = new PiAgentRuntimeHost({ beginToolCall })
    const execution = host.execute(payload)
    const executionAssertion = expect(execution).rejects.toThrow(
      'INTERRUPTED_TOOL_CALL:tool-call-stable-6'
    )
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, { path: 'release-notes.md' })
    })
    await settleAsyncWork()
    expect(beginToolCall).toHaveBeenCalledWith(
      payload.run.id,
      'tool-call-stable-6',
      'tool.inspect',
      { path: 'release-notes.md' }
    )
    expect(hostMocks.child.postMessage).toHaveBeenCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: expect.objectContaining({ error: 'INTERRUPTED_TOOL_CALL:tool-call-stable-6' })
    })
    expect(toolMocks.executeTool).not.toHaveBeenCalled()
    await executionAssertion
  })

  it('does not run a tool until the assistant turn that asked for it has been logged', async () => {
    const payload = startPayload()
    let release!: () => void
    const logged = new Promise<void>((resolve) => {
      release = resolve
    })
    const onRecord = vi.fn(() => logged)
    const host = new PiAgentRuntimeHost({ onRecord })
    const execution = host.execute(payload)
    await settleAsyncWork()

    // The worker posts the turn's record, then the tool request, without waiting for either.
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'run.record',
      payload: {
        runId: payload.run.id,
        record: {
          message: { role: 'assistant' },
          modelSteps: 1,
          toolCalls: 0,
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          costKnown: true
        }
      }
    })
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, { path: 'release-notes.md' })
    })
    await settleAsyncWork()

    expect(onRecord).toHaveBeenCalledTimes(1)
    expect(toolMocks.executeTool).not.toHaveBeenCalled()

    release()
    await settleAsyncWork()

    expect(toolMocks.executeTool).toHaveBeenCalledTimes(1)
    await completeRun(payload, execution)
  })

  it('uses only registry-declared stable error codes in tool responses', async () => {
    const payload = startPayload()
    toolMocks.executeTool.mockResolvedValue({
      success: false,
      error: CANARY,
      errorCode: 'MCP_TOOL_FAILED'
    })
    const host = new PiAgentRuntimeHost()
    const execution = host.execute(payload)
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, { path: CANARY })
    })
    await settleAsyncWork()

    const response = hostMocks.child.postMessage.mock.calls.at(-1)?.[0]
    expect(response).toEqual({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'tool-request-stable-5',
        runId: payload.run.id,
        error: 'MCP_TOOL_FAILED: MCP tool execution failed.'
      }
    })
    expect(JSON.stringify(response)).not.toContain(CANARY)
    await completeRun(payload, execution)
  })

  it('projects callback and persisted-result failures without retaining raw text', async () => {
    const payload = startPayload()
    const loadToolCallResult = vi.fn().mockResolvedValue({ error: CANARY })
    const host = new PiAgentRuntimeHost({ loadToolCallResult })
    const execution = host.execute(payload)
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, {})
    })
    await settleAsyncWork()

    const response = hostMocks.child.postMessage.mock.calls.at(-1)?.[0]
    expect(response).toEqual({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'tool-request-stable-5',
        runId: payload.run.id,
        error: 'TOOL_EXECUTION_FAILED: Tool execution failed.'
      }
    })
    expect(JSON.stringify(response)).not.toContain(CANARY)
    expect(loadToolCallResult).toHaveBeenCalledWith(
      payload.run.id,
      'tool-call-stable-6',
      'tool.inspect'
    )
    await completeRun(payload, execution)
  })

  it('fails closed without executing a tool when durable-result loading or migration fails', async () => {
    const payload = startPayload()
    const loadToolCallResult = vi.fn().mockRejectedValue(new Error(CANARY))
    const beginToolCall = vi.fn()
    const host = new PiAgentRuntimeHost({ loadToolCallResult, beginToolCall })
    const execution = host.execute(payload)
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, {})
    })
    await settleAsyncWork()

    expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'tool-request-stable-5',
        runId: payload.run.id,
        error: 'TOOL_EXECUTION_FAILED: Tool execution failed.'
      }
    })
    expect(loadToolCallResult).toHaveBeenCalledWith(
      payload.run.id,
      'tool-call-stable-6',
      'tool.inspect'
    )
    expect(beginToolCall).not.toHaveBeenCalled()
    expect(toolMocks.executeTool).not.toHaveBeenCalled()
    expect(JSON.stringify(hostMocks.child.postMessage.mock.calls)).not.toContain(CANARY)
    await completeRun(payload, execution)
  })

  it('propagates run cancellation through the tool AbortSignal', async () => {
    const payload = startPayload()
    let completeTool:
      | ((value: { success: true; output: Record<string, never> }) => void)
      | undefined
    let toolSignal: AbortSignal | undefined
    toolMocks.executeTool.mockImplementation(
      async (_toolId: string, _input: unknown, context: { signal: AbortSignal }) => {
        toolSignal = context.signal
        return await new Promise<{ success: true; output: Record<string, never> }>((resolve) => {
          completeTool = resolve
        })
      }
    )
    const host = new PiAgentRuntimeHost()
    const execution = host.execute(payload)
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: toolRequest(payload, { path: 'release-notes.md' })
    })
    await settleAsyncWork()
    expect(toolSignal).toBeDefined()
    expect(host.cancel(payload.run.id)).toBe(true)
    expect(toolSignal?.aborted).toBe(true)
    completeTool?.({ success: true, output: {} })
    await settleAsyncWork()
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'run.completed',
      payload: {
        runId: payload.run.id,
        output: 'forged completion after cancellation',
        usage: { promptTokens: 3, completionTokens: 5, totalTokens: 8 }
      }
    })
    await expect(execution).rejects.toThrow('AI_RUN_CANCELLED: AI run was cancelled.')
  })

  it('worker 迟迟不 ready 时,start() 有界失败并杀掉子进程', async () => {
    // A worker that spawns but never posts runtime.ready: the process is alive so no 'exit'
    // fires, and execute() awaits start() before arming its own run timeout, so before #766
    // this promise stayed pending forever.
    hostMocks.fork.mockImplementationOnce(() => hostMocks.child)

    const host = new PiAgentRuntimeHost()
    const started = host.start()
    const assertion = expect(started).rejects.toThrow(/not ready within/i)

    await vi.advanceTimersByTimeAsync(30_000)
    await assertion

    expect(hostMocks.child.kill).toHaveBeenCalled()
  })

  it('正常 ready 的 worker 不会被这个定时器杀掉', async () => {
    // The control: a fix written as "always kill after 30s" would fail here.
    const host = new PiAgentRuntimeHost()

    await expect(host.start()).resolves.toBeUndefined()

    await vi.advanceTimersByTimeAsync(60_000)

    expect(hostMocks.child.kill).not.toHaveBeenCalled()
  })

  it('syncSteers posts run.steer.sync, triggers onRunActive after start, and isolates steer attachments from the initial user prompt', async () => {
    const host = new PiAgentRuntimeHost()
    const payload = startPayload()
    const onRunActive = vi.fn()
    const turnImage = {
      type: 'image' as const,
      dataUrl: 'data:image/png;base64,AAA',
      name: 'a.png'
    }
    const steerImage = {
      type: 'image' as const,
      dataUrl: 'data:image/png;base64,BBB',
      name: 'b.png'
    }

    let capturedMessages: unknown[] = []
    intelligenceMocks.stream.mockImplementationOnce(async function* (
      _cap: string,
      chatPayload: { messages: unknown[] }
    ) {
      capturedMessages = chatPayload.messages
      yield { type: 'delta', delta: 'updated answer' }
      yield { type: 'end' }
    })

    const execution = host.execute(payload, {
      conversationId: 'conv-steer',
      turnId: 'turn-1',
      projectId: null,
      history: [],
      modelAttachments: [turnImage],
      assertAuthority: async () => undefined,
      onRunActive
    })
    await settleAsyncWork()

    expect(onRunActive).toHaveBeenCalledWith(payload.run.id)

    const steerAttachments = new Map([['steer-1', [steerImage]]])
    expect(
      host.syncSteers(
        payload.run.id,
        [{ id: 'steer-1', text: 'make it single page html', createdAt: 100 }],
        steerAttachments
      )
    ).toBe(true)
    expect(host.syncSteers('missing-run', [])).toBe(false)

    expect(hostMocks.child.postMessage).toHaveBeenCalledWith({
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'run.steer.sync',
      runId: payload.run.id,
      items: [{ id: 'steer-1', text: 'make it single page html', createdAt: 100 }]
    })

    // Simulate worker sending a model.request after injecting steer-1 at a tool boundary.
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'model.request',
      payload: {
        requestId: 'req-steer-1',
        runId: payload.run.id,
        step: 2,
        systemPrompt: 'sys',
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'original prompt' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'working' }] },
          {
            role: 'user',
            steerId: 'steer-1',
            content: [{ type: 'text', text: 'make it single page html' }]
          }
        ],
        tools: [],
        modelPreference: []
      }
    })
    await settleAsyncWork()

    // Initial prompt retains turnImage; mid-turn steer message carries steerImage only.
    const userMessages = capturedMessages.filter(
      (msg): msg is { role: string; content: string; attachments?: unknown[] } =>
        Boolean(msg && typeof msg === 'object' && (msg as { role?: string }).role === 'user')
    )
    expect(userMessages).toHaveLength(2)
    expect(userMessages[0]).toMatchObject({ content: 'original prompt', attachments: [turnImage] })
    expect(userMessages[1]).toMatchObject({
      content: 'make it single page html',
      attachments: [steerImage]
    })

    await completeRun(payload, execution)
  })

  it('clears a steer attachment entry when an edit explicitly supplies an empty list while keeping unmentioned consumed steer attachments', async () => {
    const host = new PiAgentRuntimeHost()
    const payload = startPayload()
    const consumedImage = {
      type: 'image' as const,
      dataUrl: 'data:image/png;base64,CCC',
      name: 'consumed.png'
    }
    const editableImage = {
      type: 'image' as const,
      dataUrl: 'data:image/png;base64,DDD',
      name: 'editable.png'
    }

    let capturedMessages: unknown[] = []
    intelligenceMocks.stream.mockImplementationOnce(async function* (
      _cap: string,
      chatPayload: { messages: unknown[] }
    ) {
      capturedMessages = chatPayload.messages
      yield { type: 'delta', delta: 'ok' }
      yield { type: 'end' }
    })

    const execution = host.execute(payload, {
      conversationId: 'conv-steer-clear',
      turnId: 'turn-clear',
      projectId: null,
      history: [],
      assertAuthority: async () => undefined
    })
    await settleAsyncWork()

    host.syncSteers(
      payload.run.id,
      [
        { id: 'steer-consumed', text: 'first steer', createdAt: 10 },
        { id: 'steer-edited', text: 'second steer', createdAt: 20 }
      ],
      new Map([
        ['steer-consumed', [consumedImage]],
        ['steer-edited', [editableImage]]
      ])
    )
    // Later edit clears steer-edited attachments with [] and omits already-consumed steer-consumed.
    host.syncSteers(
      payload.run.id,
      [{ id: 'steer-edited', text: 'second steer without image', createdAt: 20 }],
      new Map([['steer-edited', []]])
    )

    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'model.request',
      payload: {
        requestId: 'req-steer-clear',
        runId: payload.run.id,
        step: 2,
        systemPrompt: 'sys',
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'initial' }] },
          {
            role: 'user',
            steerId: 'steer-consumed',
            content: [{ type: 'text', text: 'first steer' }]
          },
          {
            role: 'user',
            steerId: 'steer-edited',
            content: [{ type: 'text', text: 'second steer without image' }]
          }
        ],
        tools: [],
        modelPreference: []
      }
    })
    await settleAsyncWork()

    const userMessages = capturedMessages.filter(
      (msg): msg is { role: string; content: string; attachments?: unknown[] } =>
        Boolean(msg && typeof msg === 'object' && (msg as { role?: string }).role === 'user')
    )
    expect(userMessages).toHaveLength(3)
    expect(userMessages[1]).toMatchObject({
      content: 'first steer',
      attachments: [consumedImage]
    })
    expect(userMessages[2]).toMatchObject({
      content: 'second steer without image'
    })
    expect(userMessages[2]?.attachments).toBeUndefined()

    await completeRun(payload, execution)
  })

  it('propagates MCP failureReason server-unavailable vs tool-failed in tool.response', async () => {
    const payload = startPayload()
    toolMocks.executeTool
      .mockResolvedValueOnce({
        success: false,
        error: 'MCP_SERVER_UNAVAILABLE: MCP server is unavailable.',
        errorCode: 'MCP_SERVER_UNAVAILABLE',
        failureReason: 'server-unavailable'
      })
      .mockResolvedValueOnce({
        success: false,
        error: 'MCP_TOOL_FAILED: MCP tool execution failed.',
        errorCode: 'MCP_TOOL_FAILED',
        failureReason: 'tool-failed'
      })
    const host = new PiAgentRuntimeHost()
    const execution = host.execute(payload)
    await settleAsyncWork()

    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: { ...toolRequest(payload, {}), requestId: 'req-mcp-1', toolCallId: 'call-mcp-1' }
    })
    await settleAsyncWork()
    expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'req-mcp-1',
        runId: payload.run.id,
        error: 'MCP_SERVER_UNAVAILABLE: MCP server is unavailable.',
        failureReason: 'server-unavailable'
      }
    })

    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'tool.request',
      payload: { ...toolRequest(payload, {}), requestId: 'req-mcp-2', toolCallId: 'call-mcp-2' }
    })
    await settleAsyncWork()
    expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith({
      type: 'tool.response',
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      payload: {
        requestId: 'req-mcp-2',
        runId: payload.run.id,
        error: 'MCP_TOOL_FAILED: MCP tool execution failed.',
        failureReason: 'tool-failed'
      }
    })

    await completeRun(payload, execution)
  })

  describe('inline confirmation gate for interactive workspace runs', () => {
    it('approves high-risk tools inline in the same run without aborting or throwing APPROVAL_REQUIRED', async () => {
      const payload = startPayload()
      payload.profile.permissionPolicy = { mode: 'manual', allowedPermissions: [] }
      payload.tools = [
        {
          id: 'file.write',
          name: 'Write File',
          description: 'Write a file',
          inputSchema: { type: 'object', properties: { path: { type: 'string' } } }
        }
      ]
      toolMocks.getTool.mockReturnValue({
        id: 'file.write',
        name: 'Write File',
        permissions: [AgentPermission.FILE_WRITE]
      })
      toolMocks.executeTool.mockResolvedValue({ success: true, output: { saved: true } })

      const confirmSpy = vi
        .spyOn(toolGatewayModule, 'requestConfirmation')
        .mockResolvedValueOnce({ approved: true, remember: true })
      const host = new PiAgentRuntimeHost()
      try {
        const execution = host.execute(payload, {
          conversationId: 'conv-inline-approve',
          turnId: 'turn-inline-approve',
          projectId: null,
          history: [],
          assertAuthority: async () => undefined
        })
        await settleAsyncWork()

        hostMocks.emit('message', {
          protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
          type: 'tool.request',
          payload: toolRequest(
            payload,
            { path: 'notes.md', content: 'hello' },
            { toolId: 'file.write', toolCallId: 'call-inline-1', requestId: 'req-inline-1' }
          )
        })
        await settleAsyncWork()

        expect(confirmSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            tool: 'file.write',
            risk: 'write',
            summary: 'Write File: notes.md',
            origin: { conversationId: 'conv-inline-approve', turnId: 'turn-inline-approve' }
          }),
          expect.any(AbortSignal)
        )
        expect(toolMocks.executeTool).toHaveBeenCalledTimes(1)
        expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith({
          type: 'tool.response',
          protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
          payload: {
            requestId: 'req-inline-1',
            runId: payload.run.id,
            output: { saved: true }
          }
        })
        expect(host.isRunActive(payload.run.id)).toBe(true)

        // Write-risk tool must ALWAYS re-ask even if user checked remember: true
        confirmSpy.mockResolvedValueOnce({ approved: false, remember: false })
        hostMocks.emit('message', {
          protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
          type: 'tool.request',
          payload: toolRequest(
            payload,
            { path: 'notes.md', content: 'hello' },
            { toolId: 'file.write', toolCallId: 'call-inline-2', requestId: 'req-inline-2' }
          )
        })
        await settleAsyncWork()

        expect(confirmSpy).toHaveBeenCalledTimes(2)
        expect(toolMocks.executeTool).toHaveBeenCalledTimes(1)
        expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith({
          type: 'tool.response',
          protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
          payload: {
            requestId: 'req-inline-2',
            runId: payload.run.id,
            error: 'TOOL_APPROVAL_DENIED: Tool request was denied.'
          }
        })
        await completeRun(payload, execution)
      } finally {
        confirmSpy.mockRestore()
      }
    })

    it('returns distinct TOOL_CONFIRMATION_UNAVAILABLE vs TOOL_APPROVAL_DENIED without aborting the run', async () => {
      const payload = startPayload()
      payload.profile.permissionPolicy = { mode: 'manual', allowedPermissions: [] }
      payload.tools = [
        {
          id: 'system.exec',
          name: 'Execute Shell Command',
          description: 'Run command',
          inputSchema: { type: 'object', properties: { command: { type: 'string' } } }
        }
      ]
      toolMocks.getTool.mockReturnValue({
        id: 'system.exec',
        name: 'Execute Shell Command',
        permissions: [AgentPermission.SYSTEM_EXEC]
      })

      const confirmSpy = vi
        .spyOn(toolGatewayModule, 'requestConfirmation')
        .mockRejectedValueOnce(new ToolConfirmationUnavailableError('Confirmation card unmounted'))
        .mockResolvedValueOnce({ approved: false, remember: false })
      const host = new PiAgentRuntimeHost()
      try {
        const execution = host.execute(payload, {
          conversationId: 'conv-inline-unavail',
          turnId: 'turn-inline-unavail',
          projectId: null,
          history: [],
          assertAuthority: async () => undefined
        })
        await settleAsyncWork()

        hostMocks.emit('message', {
          protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
          type: 'tool.request',
          payload: toolRequest(
            payload,
            { command: 'ls -la' },
            { toolId: 'system.exec', toolCallId: 'call-unavail', requestId: 'req-unavail' }
          )
        })
        await settleAsyncWork()

        expect(toolMocks.executeTool).not.toHaveBeenCalled()
        expect(host.isRunActive(payload.run.id)).toBe(true)
        expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith({
          type: 'tool.response',
          protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
          payload: {
            requestId: 'req-unavail',
            runId: payload.run.id,
            error: 'TOOL_CONFIRMATION_UNAVAILABLE: Tool confirmation surface is unavailable.'
          }
        })

        hostMocks.emit('message', {
          protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
          type: 'tool.request',
          payload: toolRequest(
            payload,
            { command: 'ls -la' },
            { toolId: 'system.exec', toolCallId: 'call-denied', requestId: 'req-denied' }
          )
        })
        await settleAsyncWork()

        expect(toolMocks.executeTool).not.toHaveBeenCalled()
        expect(host.isRunActive(payload.run.id)).toBe(true)
        expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith({
          type: 'tool.response',
          protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
          payload: {
            requestId: 'req-denied',
            runId: payload.run.id,
            error: 'TOOL_APPROVAL_DENIED: Tool request was denied.'
          }
        })
        await completeRun(payload, execution)
      } finally {
        confirmSpy.mockRestore()
      }
    })

    it('keeps automation policy fail-closed with APPROVAL_REQUIRED even when tool-gateway mode is full', async () => {
      const payload = startPayload()
      payload.profile.permissionPolicy = { mode: 'manual', allowedPermissions: [] }
      payload.request.metadata = {
        automationPolicy: {
          version: 1,
          allowedToolIds: ['tool.inspect'],
          allowedMcpServerIds: [],
          allowedAgentProfileIds: [],
          allowedPaths: ['/workspace'],
          allowedNetworkTargets: [],
          budget: payload.budget,
          timeoutMs: 30_000,
          maxRunsPerWindow: 1,
          windowMs: 60_000
        }
      }
      toolMocks.getTool.mockReturnValue({
        id: 'tool.inspect',
        permissions: [AgentPermission.FILE_READ]
      })

      const stateSpy = vi.spyOn(toolGatewayModule, 'getGatewayState').mockReturnValue({
        enabled: true,
        mode: 'full',
        ready: true,
        tools: []
      })
      const host = new PiAgentRuntimeHost()
      try {
        const execution = host.execute(payload)
        const assertion = expect(execution).rejects.toThrow('APPROVAL_REQUIRED:')
        await settleAsyncWork()

        hostMocks.emit('message', {
          protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
          type: 'tool.request',
          payload: toolRequest(payload, { path: '/workspace/a.txt' })
        })
        await settleAsyncWork()
        expect(toolMocks.executeTool).not.toHaveBeenCalled()
        await assertion
      } finally {
        stateSpy.mockRestore()
      }
    })
  })

  describe('default-pi non-recursive provider resolution', () => {
    it('never falls back default-pi to pi-cli and fails explicitly with MODEL_PROVIDER_UNCONFIGURED when only pi-cli or nothing is configured', async () => {
      const admitSpy = vi.spyOn(usageLimitGate, 'admit').mockResolvedValueOnce(NO_USAGE_ADMISSION)
      try {
        const payload = startPayload()
        payload.profile.id = 'default-pi'
        payload.run.profileId = 'default-pi'
        payload.profile.modelPreference = [PI_CLI_PROVIDER_ID]

        const host = new PiAgentRuntimeHost({
          resolveDefaultPiProviderIds: () => [PI_CLI_PROVIDER_ID]
        })
        const execution = host.execute(payload)
        const settled = execution.catch((error: unknown) => error)
        await settleAsyncWork()

        hostMocks.emit('message', {
          type: 'model.request',
          protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
          payload: {
            requestId: 'req-default-pi-unconfigured',
            runId: payload.run.id,
            step: 1,
            systemPrompt: 'You are Tuff Pi.',
            messages: [{ role: 'user', content: 'hello' }],
            tools: [],
            modelPreference: [PI_CLI_PROVIDER_ID]
          }
        })
        await settleAsyncWork()

        expect(admitSpy).toHaveBeenCalledTimes(1)
        expect(intelligenceMocks.stream).not.toHaveBeenCalled()
        hostMocks.emit('message', {
          protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
          type: 'run.failed',
          runId: payload.run.id,
          error: 'MODEL_REQUEST_FAILED: Model request failed.'
        })
        const failure = await settled
        expect(readRunFailureDetail(failure)).toContain(MODEL_PROVIDER_UNCONFIGURED_CODE)
      } finally {
        admitSpy.mockRestore()
      }
    })

    it('surfaces USAGE_LIMIT_REACHED before MODEL_PROVIDER_UNCONFIGURED when the global usage limit is reached', async () => {
      const admitSpy = vi.spyOn(usageLimitGate, 'admit').mockRejectedValueOnce(
        createUsageLimitError('text.chat', {
          key: 'requestsPerDay',
          used: 1,
          max: 1,
          resetsAt: Date.now() + 60_000
        })
      )
      try {
        const payload = startPayload()
        payload.profile.id = 'default-pi'
        payload.run.profileId = 'default-pi'
        payload.profile.modelPreference = []

        const host = new PiAgentRuntimeHost({
          resolveDefaultPiProviderIds: () => []
        })
        const execution = host.execute(payload)
        const settled = execution.catch((error: unknown) => error)
        await settleAsyncWork()

        hostMocks.emit('message', {
          type: 'model.request',
          protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
          payload: {
            requestId: 'req-default-pi-usage-limited',
            runId: payload.run.id,
            step: 1,
            systemPrompt: 'You are Tuff Pi.',
            messages: [{ role: 'user', content: 'hello' }],
            tools: [],
            modelPreference: []
          }
        })
        await settleAsyncWork()

        expect(intelligenceMocks.stream).not.toHaveBeenCalled()
        hostMocks.emit('message', {
          protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
          type: 'run.failed',
          runId: payload.run.id,
          error: 'MODEL_REQUEST_FAILED: Model request failed.'
        })
        const failure = await settled
        expect(isRunUsageLimitedError(failure)).toBe(true)
      } finally {
        admitSpy.mockRestore()
      }
    })

    it('uses configured default HTTP / cli-config providers for default-pi without preferredProviderId=pi-cli', async () => {
      const payload = startPayload()
      payload.profile.id = 'default-pi'
      payload.run.profileId = 'default-pi'
      payload.profile.modelPreference = [PI_CLI_PROVIDER_ID]

      intelligenceMocks.stream.mockImplementationOnce(async function* () {
        yield { type: 'start', provider: 'openai-default', model: 'gpt-4.1' }
        yield { type: 'delta', delta: 'ok' }
        yield { type: 'end', provider: 'openai-default', model: 'gpt-4.1' }
      })

      const host = new PiAgentRuntimeHost({
        resolveDefaultPiProviderIds: () => ['openai-default', PI_CLI_PROVIDER_ID, 'codex-cli']
      })
      const execution = host.execute(payload)
      await settleAsyncWork()

      hostMocks.emit('message', {
        type: 'model.request',
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        payload: {
          requestId: 'req-default-pi-http',
          runId: payload.run.id,
          step: 1,
          systemPrompt: 'You are Tuff Pi.',
          messages: [{ role: 'user', content: 'hello' }],
          tools: [],
          modelPreference: [PI_CLI_PROVIDER_ID]
        }
      })
      await settleAsyncWork()

      expect(intelligenceMocks.stream).toHaveBeenCalledTimes(1)
      const options = intelligenceMocks.stream.mock.calls[0]?.[2] as Record<string, unknown>
      expect(options.preferredProviderId).toBeUndefined()
      expect(options.allowedProviderIds).toEqual(['openai-default', 'codex-cli'])
      expect(options.modelPreference).toBeUndefined()
      await completeRun(payload, execution)
    })

    it('still allows pi-cli when the caller explicitly sets workspace.providerId to pi-cli', async () => {
      const payload = startPayload()
      payload.profile.id = 'default-pi'
      payload.run.profileId = 'default-pi'

      intelligenceMocks.stream.mockImplementationOnce(async function* () {
        yield { type: 'start', provider: PI_CLI_PROVIDER_ID, model: 'pi-model' }
        yield { type: 'delta', delta: 'explicit' }
        yield { type: 'end', provider: PI_CLI_PROVIDER_ID, model: 'pi-model' }
      })

      const host = new PiAgentRuntimeHost({
        resolveDefaultPiProviderIds: () => []
      })
      const execution = host.execute(payload, {
        conversationId: 'conv-explicit-pi',
        turnId: 'turn-explicit-pi',
        projectId: null,
        providerId: PI_CLI_PROVIDER_ID,
        history: [],
        assertAuthority: async () => undefined
      })
      await settleAsyncWork()

      hostMocks.emit('message', {
        type: 'model.request',
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        payload: {
          requestId: 'req-explicit-pi',
          runId: payload.run.id,
          step: 1,
          systemPrompt: '',
          messages: [{ role: 'user', content: 'hello' }],
          tools: [],
          modelPreference: []
        }
      })
      await settleAsyncWork()

      expect(intelligenceMocks.stream).toHaveBeenCalledWith(
        'text.chat',
        expect.any(Object),
        expect.objectContaining({ preferredProviderId: PI_CLI_PROVIDER_ID })
      )
      await completeRun(payload, execution)
    })
  })

  describe('UnifiedToolCatalog bridged tool-gateway execution', () => {
    it('resolves and executes bridged tool-gateway tools through the single confirmation gate with 64 KiB truncation', async () => {
      const confirmMock = vi.fn(async () => ({ approved: true, remember: false }))
      const catalog = new UnifiedToolCatalog({
        getAgentTool: () => null,
        createGatewayRegistry: () =>
          new Map([
            [
              'tuff_herdr_list_sessions',
              {
                name: 'tuff_herdr_list_sessions',
                risk: 'read',
                summarize: () => 'List herdr sessions',
                execute: async () => ({ output: 'h'.repeat(70 * 1024), isError: false })
              }
            ]
          ]),
        requestConfirmation: confirmMock,
        isSecretVaultEnabled: () => false
      })

      toolMocks.getTool.mockImplementation((id: string) =>
        id === 'tool.inspect'
          ? {
              id: 'tool.inspect',
              name: 'Inspect',
              description: 'Inspect',
              inputSchema: { type: 'object', properties: {} },
              permissions: []
            }
          : null
      )

      const specs = resolvePiRuntimeToolSpecs(['tool.inspect', 'tuff_herdr_list_sessions'], {
        catalog
      })
      expect(specs.map((s) => s.id)).toEqual(['tool.inspect', 'tuff_herdr_list_sessions'])

      const payload = startPayload()
      payload.tools = specs
      const persistToolCallResult = vi.fn()
      const beginToolCall = vi.fn(async () => 'execute' as const)
      const host = new PiAgentRuntimeHost({
        toolCatalog: catalog,
        persistToolCallResult,
        beginToolCall
      })
      const execution = host.execute(payload, {
        conversationId: 'conv-bridge',
        turnId: 'turn-bridge',
        projectId: null,
        history: [],
        assertAuthority: async () => undefined
      })
      await settleAsyncWork()

      hostMocks.emit('message', {
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        type: 'tool.request',
        payload: toolRequest(
          payload,
          { all: false },
          {
            toolId: 'tuff_herdr_list_sessions',
            toolCallId: 'call-bridge-1',
            requestId: 'req-bridge-1'
          }
        )
      })
      await settleAsyncWork()

      expect(confirmMock).toHaveBeenCalledWith(
        expect.objectContaining({
          tool: 'tuff_herdr_list_sessions',
          risk: 'read',
          origin: { conversationId: 'conv-bridge', turnId: 'turn-bridge' }
        }),
        expect.any(AbortSignal)
      )
      expect(beginToolCall).toHaveBeenCalledWith(
        payload.run.id,
        'call-bridge-1',
        'tuff_herdr_list_sessions',
        { all: false }
      )
      const response = hostMocks.child.postMessage.mock.calls.at(-1)?.[0] as {
        payload?: { output?: string }
      }
      expect(typeof response?.payload?.output).toBe('string')
      expect(response.payload?.output).toContain('truncated at 65536 characters')
      expect(persistToolCallResult).toHaveBeenCalledTimes(1)
      await completeRun(payload, execution)
    })

    it('clears bridged toolCatalog remembered read approvals on host.stop()', async () => {
      const confirmMock = vi.fn(async () => ({ approved: true, remember: true }))
      const catalog = new UnifiedToolCatalog({
        getAgentTool: () => null,
        createGatewayRegistry: () =>
          new Map([
            [
              'tuff_herdr_list_sessions',
              {
                name: 'tuff_herdr_list_sessions',
                risk: 'read',
                summarize: () => 'List herdr sessions',
                execute: async () => ({ output: '[]', isError: false })
              }
            ]
          ]),
        requestConfirmation: confirmMock,
        isSecretVaultEnabled: () => false
      })
      toolMocks.getTool.mockReturnValue(null)

      const specs = resolvePiRuntimeToolSpecs(['tuff_herdr_list_sessions'], { catalog })
      const host = new PiAgentRuntimeHost({ toolCatalog: catalog })
      const workspace = {
        conversationId: 'conv-bridge-stop',
        turnId: 'turn-bridge-stop-1',
        projectId: null,
        history: [],
        assertAuthority: async () => undefined
      }

      const firstRun = startPayload()
      firstRun.run.id = 'run-bridge-stop-1'
      firstRun.run.sessionId = 'sess-bridge-stop'
      firstRun.tools = specs
      const firstExecution = host.execute(firstRun, workspace)
      await settleAsyncWork()

      hostMocks.emit('message', {
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        type: 'tool.request',
        payload: toolRequest(
          firstRun,
          { all: false },
          {
            toolId: 'tuff_herdr_list_sessions',
            toolCallId: 'call-bridge-stop-1',
            requestId: 'req-bridge-stop-1'
          }
        )
      })
      await settleAsyncWork()
      expect(confirmMock).toHaveBeenCalledTimes(1)

      // Same session + same args reuses remembered approval before stop().
      hostMocks.emit('message', {
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        type: 'tool.request',
        payload: toolRequest(
          firstRun,
          { all: false },
          {
            toolId: 'tuff_herdr_list_sessions',
            toolCallId: 'call-bridge-stop-2',
            requestId: 'req-bridge-stop-2'
          }
        )
      })
      await settleAsyncWork()
      expect(confirmMock).toHaveBeenCalledTimes(1)
      await completeRun(firstRun, firstExecution)

      // Stopping the host must clear both native and bridged toolCatalog approval buckets.
      host.stop()

      const secondRun = startPayload()
      secondRun.run.id = 'run-bridge-stop-2'
      secondRun.run.sessionId = 'sess-bridge-stop'
      secondRun.tools = specs
      const secondExecution = host.execute(secondRun, {
        ...workspace,
        turnId: 'turn-bridge-stop-2'
      })
      await settleAsyncWork()

      hostMocks.emit('message', {
        protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
        type: 'tool.request',
        payload: toolRequest(
          secondRun,
          { all: false },
          {
            toolId: 'tuff_herdr_list_sessions',
            toolCallId: 'call-bridge-stop-3',
            requestId: 'req-bridge-stop-3'
          }
        )
      })
      await settleAsyncWork()
      expect(confirmMock).toHaveBeenCalledTimes(2)
      await completeRun(secondRun, secondExecution)
    })
  })

  it('appendSteer accumulates pending steers and prunes consumed ids on steer_consumed', async () => {
    const payload = startPayload()
    payload.run.id = 'run-pi-append-steer'
    const host = new PiAgentRuntimeHost()
    const execution = host.execute(payload)
    await settleAsyncWork()

    expect(host.appendSteer(payload.run.id, { id: 'pi-s1', text: 'first', createdAt: 10 })).toBe(
      true
    )
    expect(host.appendSteer(payload.run.id, { id: 'pi-s2', text: 'second', createdAt: 20 })).toBe(
      true
    )

    expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'run.steer.sync',
        runId: payload.run.id,
        items: [
          { id: 'pi-s1', text: 'first', createdAt: 10 },
          { id: 'pi-s2', text: 'second', createdAt: 20 }
        ]
      })
    )

    // Worker consumes pi-s1 -> subsequent appendSteer sends [pi-s2, pi-s3] only.
    hostMocks.emit('message', {
      protocolVersion: PI_RUNTIME_PROTOCOL_VERSION,
      type: 'run.event',
      payload: {
        runId: payload.run.id,
        type: 'steer_consumed',
        payload: { steerId: 'pi-s1', text: 'first', createdAt: 10 }
      }
    })
    await settleAsyncWork()

    expect(host.appendSteer(payload.run.id, { id: 'pi-s3', text: 'third', createdAt: 30 })).toBe(
      true
    )
    expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'run.steer.sync',
        runId: payload.run.id,
        items: [
          { id: 'pi-s2', text: 'second', createdAt: 20 },
          { id: 'pi-s3', text: 'third', createdAt: 30 }
        ]
      })
    )

    // Workspace syncSteers replaces workspace-owned steers (ws-1 -> dropped) while preserving
    // appended orchestration steers (pi-s2, pi-s3).
    expect(
      host.syncSteers(payload.run.id, [{ id: 'ws-1', text: 'workspace', createdAt: 40 }])
    ).toBe(true)
    expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'run.steer.sync',
        runId: payload.run.id,
        items: [
          { id: 'ws-1', text: 'workspace', createdAt: 40 },
          { id: 'pi-s2', text: 'second', createdAt: 20 },
          { id: 'pi-s3', text: 'third', createdAt: 30 }
        ]
      })
    )
    expect(host.syncSteers(payload.run.id, [])).toBe(true)
    expect(hostMocks.child.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'run.steer.sync',
        runId: payload.run.id,
        items: [
          { id: 'pi-s2', text: 'second', createdAt: 20 },
          { id: 'pi-s3', text: 'third', createdAt: 30 }
        ]
      })
    )

    await completeRun(payload, execution)
  })
})
