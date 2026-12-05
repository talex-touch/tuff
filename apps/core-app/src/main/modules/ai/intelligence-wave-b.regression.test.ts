import type {
  IntelligenceChatPayload,
  IntelligenceInvokeOptions,
  IntelligenceInvokeResult,
  IntelligenceProviderAdapter,
  IntelligenceProviderConfig,
  IntelligenceProviderManagerAdapter,
  IntelligenceStreamChunk,
  IntelligenceStreamEvent
} from '@talex-touch/tuff-intelligence'
import { PassThrough } from 'node:stream'
import {
  IntelligenceCapabilityType,
  IntelligenceProviderType
} from '@talex-touch/tuff-intelligence'
import { NetworkHttpStatusError } from '@talex-touch/utils/network'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerAiPorts } from './ai-ports'
import { intelligenceAuditLogger } from './intelligence-audit-logger'
import { intelligenceCapabilityRegistry } from './intelligence-capability-registry'
import { markSchedulerProfileAuthority } from './intelligence-invoke-purpose'
import {
  getIntelligenceProviderManager,
  setIntelligenceAutonomousRuntimeAdapter,
  setIntelligenceProviderManager,
  TuffIntelligenceSDK
} from './intelligence-sdk'
import { NexusProvider } from './providers/nexus-provider'
import { PiCliProvider } from './providers/pi-cli-provider'
import {
  CLAUDE_CLI_ORIGIN,
  CLAUDE_CLI_PROFILE_ID,
  CLAUDE_CLI_PROVIDER_ID,
  CODEX_CLI_ORIGIN,
  CODEX_CLI_PROFILE_ID,
  CODEX_CLI_PROVIDER_ID,
  OMP_CLI_ORIGIN,
  OMP_CLI_PROFILE_ID,
  OMP_CLI_PROVIDER_ID
} from './providers/pi-cli-runtime'

const { appMock, networkMocks, resolveCliConfigEndpoint } = vi.hoisted(() => ({
  appMock: {
    commandLine: { appendSwitch: vi.fn() },
    getAppPath: vi.fn(() => '/tmp/app'),
    getPath: vi.fn(() => '/tmp'),
    on: vi.fn(),
    once: vi.fn(),
    setAppLogsPath: vi.fn(),
    setPath: vi.fn(),
    whenReady: vi.fn().mockResolvedValue(undefined),
    quit: vi.fn(),
    isPackaged: false
  },
  networkMocks: {
    request: vi.fn(),
    requestStream: vi.fn()
  },
  resolveCliConfigEndpoint: vi.fn()
}))

vi.mock('electron', () => {
  const electronMock = {
    __esModule: true as const,
    app: appMock,
    BrowserWindow: class BrowserWindow {},
    crashReporter: { start: vi.fn() },
    Tray: class Tray {},
    MessageChannelMain: class MessageChannelMain {
      port1 = { on: vi.fn(), postMessage: vi.fn(), start: vi.fn(), close: vi.fn() }
      port2 = { on: vi.fn(), postMessage: vi.fn(), start: vi.fn(), close: vi.fn() }
    },
    Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
    nativeImage: { createFromPath: vi.fn() },
    ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() }
  }
  return { ...electronMock, default: electronMock }
})

vi.mock('talex-mica-electron', () => ({
  IS_WINDOWS_11: false,
  WIN10: false,
  MicaBrowserWindow: class MicaBrowserWindow {},
  useMicaElectron: vi.fn()
}))

vi.mock('@sentry/electron/main', () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  addBreadcrumb: vi.fn(),
  setTag: vi.fn(),
  setContext: vi.fn(),
  setUser: vi.fn(),
  withScope: vi.fn((fn: (scope: unknown) => void) =>
    fn({ setTag: vi.fn(), setContext: vi.fn(), setExtra: vi.fn() })
  ),
  getCurrentScope: vi.fn(() => ({ setTag: vi.fn(), setContext: vi.fn(), setUser: vi.fn() })),
  flush: vi.fn(async () => true)
}))

vi.mock('./agents', () => ({
  agentManager: {
    isInitialized: vi.fn(() => false),
    executeTaskImmediate: vi.fn()
  }
}))

vi.mock('../network', () => ({
  getNetworkService: () => networkMocks
}))

vi.mock('../nexus/runtime-base', () => ({
  getRuntimeNexusBaseUrl: () => 'https://nexus.example.com'
}))

vi.mock('../nexus/scene-client', () => ({
  runNexusScene: vi.fn(),
  extractTranslatedImageFromSceneRun: vi.fn()
}))

vi.mock('../auth', () => ({
  performNexusRequestWithAuth: vi.fn()
}))

vi.mock('./providers/cli-config-provider', () => ({
  resolveCliConfigEndpoint
}))

setIntelligenceAutonomousRuntimeAdapter({
  executeAgentCapability: vi.fn(),
  streamAgentCapability: vi.fn(),
  executeWorkflowCapability: vi.fn()
})

function createStreamResponse(stream: PassThrough) {
  return {
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'text/event-stream' },
    url: 'https://nexus.example.com/api/v1/intelligence/stream',
    stream,
    cancel: vi.fn(),
    complete: vi.fn()
  }
}

class MatrixProviderManager implements IntelligenceProviderManagerAdapter {
  private readonly providers = new Map<string, IntelligenceProviderAdapter>()

  constructor(entries: IntelligenceProviderAdapter[]) {
    for (const provider of entries) {
      this.providers.set(provider.getConfig().id, provider)
    }
  }

  registerFactory(): void {}

  clear(): void {
    this.providers.clear()
  }

  registerFromConfig(): IntelligenceProviderAdapter {
    throw new Error('not needed')
  }

  getEnabled(): IntelligenceProviderAdapter[] {
    return Array.from(this.providers.values()).filter((provider) => provider.isEnabled())
  }

  get(providerId: string): IntelligenceProviderAdapter | undefined {
    return this.providers.get(providerId)
  }

  createProviderInstance(config: IntelligenceProviderConfig): IntelligenceProviderAdapter {
    const provider = this.providers.get(config.id)
    if (!provider) throw new Error(`provider not found: ${config.id}`)
    return provider
  }
}

function createChatProvider(
  config: IntelligenceProviderConfig,
  handlers: {
    chat?: (
      payload: IntelligenceChatPayload,
      options: IntelligenceInvokeOptions
    ) => Promise<IntelligenceInvokeResult<string>>
    chatStream?: (
      payload: IntelligenceChatPayload,
      options: IntelligenceInvokeOptions
    ) => AsyncGenerator<IntelligenceStreamChunk>
  }
): IntelligenceProviderAdapter {
  const unsupported = async () => {
    throw new Error('unsupported')
  }
  return {
    type: config.type,
    getConfig: () => config,
    updateConfig: vi.fn(),
    isEnabled: () => config.enabled,
    chat: (handlers.chat ?? unsupported) as never,
    chatStream: (handlers.chatStream ?? unsupported) as never,
    embedding: unsupported as never,
    translate: unsupported as never,
    summarize: unsupported as never,
    rewrite: unsupported as never,
    grammarCheck: unsupported as never,
    classification: unsupported as never,
    codeGenerate: unsupported as never,
    codeExplain: unsupported as never,
    codeReview: unsupported as never,
    codeRefactor: unsupported as never,
    intentDetect: unsupported as never,
    sentimentAnalyze: unsupported as never,
    contentExtract: unsupported as never,
    keywordsExtract: unsupported as never,
    visionOcr: unsupported as never,
    imageCaption: unsupported as never,
    imageAnalyze: unsupported as never,
    imageGenerate: unsupported as never,
    tts: unsupported as never,
    stt: unsupported as never,
    ragQuery: unsupported as never,
    semanticSearch: unsupported as never,
    rerank: unsupported as never
  }
}

const CHAT_PAYLOAD: IntelligenceChatPayload = {
  messages: [{ role: 'user', content: 'Verify Wave B matrix' }]
}

describe('AI Wave B integration regression suite', () => {
  let previousManager: IntelligenceProviderManagerAdapter | undefined
  try {
    previousManager = getIntelligenceProviderManager()
  } catch {
    previousManager = undefined
  }
  const originalChatCapability = intelligenceCapabilityRegistry.get('text.chat')

  beforeEach(() => {
    registerAiPorts({
      nexus: {
        getRuntimeNexusBaseUrl: () => 'https://nexus.example.com',
        runNexusScene: vi.fn(),
        extractTranslatedImageFromSceneRun: vi.fn(),
        transcribeNexusAudio: vi.fn()
      }
    })
    networkMocks.request.mockReset()
    networkMocks.requestStream.mockReset()
    resolveCliConfigEndpoint.mockReset()
    intelligenceCapabilityRegistry.register({
      id: 'text.chat',
      type: IntelligenceCapabilityType.CHAT,
      name: 'Chat',
      description: 'Chat',
      supportedProviders: [
        IntelligenceProviderType.LOCAL,
        IntelligenceProviderType.CUSTOM,
        IntelligenceProviderType.OPENAI
      ]
    })
  })

  afterEach(() => {
    setIntelligenceProviderManager(previousManager ?? new MatrixProviderManager([]))
    if (originalChatCapability) {
      intelligenceCapabilityRegistry.register(originalChatCapability)
    }
    vi.restoreAllMocks()
  })

  it('retries fallback channel when SSE disconnects before the first delta', async () => {
    const auditLog = vi.spyOn(intelligenceAuditLogger, 'log').mockResolvedValue(undefined)
    const preDeltaBody = new PassThrough()
    networkMocks.requestStream.mockImplementationOnce(async () => {
      const response = createStreamResponse(preDeltaBody)
      setImmediate(() => {
        preDeltaBody.write('event: start\ndata: {"type":"start"}\n\n')
        preDeltaBody.end()
      })
      return response
    })

    const primaryNexus = new NexusProvider({
      id: 'tuff-nexus-primary',
      type: IntelligenceProviderType.CUSTOM,
      name: 'Tuff Nexus Primary',
      enabled: true,
      apiKey: 'sk-nexus-live-secret',
      priority: 1,
      defaultModel: 'nexus-chat-v1',
      models: [{ id: 'nexus-chat-v1' }],
      capabilities: ['text.chat'],
      metadata: { origin: 'tuff-nexus', tokenMode: 'auth' }
    })

    const fallbackCustom = createChatProvider(
      {
        id: 'custom-backup',
        type: IntelligenceProviderType.CUSTOM,
        name: 'Custom Backup',
        enabled: true,
        apiKey: 'sk-backup-secret',
        priority: 2,
        defaultModel: 'backup-model',
        models: [{ id: 'backup-model' }],
        capabilities: ['text.chat']
      },
      {
        chatStream: async function* () {
          yield { delta: 'recovered-', done: false }
          yield { delta: 'answer', done: false }
          yield {
            delta: '',
            done: true,
            usage: { promptTokens: 2, completionTokens: 2, totalTokens: 4 }
          }
        }
      }
    )

    setIntelligenceProviderManager(new MatrixProviderManager([primaryNexus, fallbackCustom]))
    const sdk = new TuffIntelligenceSDK({
      enableAudit: true,
      enableQuota: false,
      enableCache: false
    })

    const events: IntelligenceStreamEvent<unknown>[] = []
    for await (const event of sdk.stream('text.chat', CHAT_PAYLOAD, {
      metadata: { caller: 'plugin:wave-b-pre-delta' }
    })) {
      events.push(event)
    }

    expect(networkMocks.requestStream).toHaveBeenCalledOnce()
    expect(events.filter((e) => e.type === 'delta').map((e) => e.delta)).toEqual([
      'recovered-',
      'answer'
    ])
    const terminal = events.find((e) => e.type === 'end')
    expect(terminal).toMatchObject({
      type: 'end',
      provider: 'custom-backup',
      model: 'backup-model',
      content: 'recovered-answer'
    })
    expect(auditLog).toHaveBeenCalledTimes(1)
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        provider: 'custom-backup',
        caller: 'plugin:wave-b-pre-delta'
      }),
      { detail: true }
    )
    expect(JSON.stringify(auditLog.mock.calls)).not.toContain('sk-nexus-live-secret')
    expect(JSON.stringify(auditLog.mock.calls)).not.toContain('sk-backup-secret')
  })

  it('fails closed without switching channels when SSE drops mid-stream after emitting a delta', async () => {
    const auditLog = vi.spyOn(intelligenceAuditLogger, 'log').mockResolvedValue(undefined)
    const midStreamBody = new PassThrough()
    networkMocks.requestStream.mockImplementationOnce(async () => {
      const response = createStreamResponse(midStreamBody)
      setImmediate(() => {
        midStreamBody.write('event: delta\ndata: {"type":"delta","delta":"partial-"}\n\n')
      })
      return response
    })

    const primaryNexus = new NexusProvider({
      id: 'tuff-nexus-midstream',
      type: IntelligenceProviderType.CUSTOM,
      name: 'Tuff Nexus Midstream',
      enabled: true,
      apiKey: 'sk-nexus-live-secret',
      priority: 1,
      defaultModel: 'nexus-chat-v1',
      models: [{ id: 'nexus-chat-v1' }],
      capabilities: ['text.chat'],
      metadata: { origin: 'tuff-nexus', tokenMode: 'auth' }
    })

    const fallbackSpy = vi.fn()
    const fallbackCustom = createChatProvider(
      {
        id: 'custom-backup-midstream',
        type: IntelligenceProviderType.CUSTOM,
        name: 'Custom Backup Midstream',
        enabled: true,
        apiKey: 'sk-backup-secret',
        priority: 2,
        defaultModel: 'backup-model',
        models: [{ id: 'backup-model' }],
        capabilities: ['text.chat']
      },
      {
        chatStream: async function* () {
          fallbackSpy()
          yield { delta: 'must-not-run', done: true }
        }
      }
    )

    setIntelligenceProviderManager(new MatrixProviderManager([primaryNexus, fallbackCustom]))
    const sdk = new TuffIntelligenceSDK({
      enableAudit: true,
      enableQuota: false,
      enableCache: false
    })

    const seenDeltas: string[] = []
    let caught: unknown
    try {
      for await (const event of sdk.stream('text.chat', CHAT_PAYLOAD, {
        metadata: { caller: 'plugin:wave-b-post-delta' }
      })) {
        if (event.type === 'delta' && event.delta) {
          seenDeltas.push(event.delta)
          midStreamBody.destroy(
            new Error('ECONNRESET mid-stream after delta apiKey=sk-secret-leak')
          )
        }
      }
    } catch (error) {
      caught = error
    }

    expect(networkMocks.requestStream).toHaveBeenCalledOnce()
    expect(seenDeltas).toEqual(['partial-'])
    expect(caught).toBeInstanceOf(Error)
    expect(fallbackSpy).not.toHaveBeenCalled()
    expect(auditLog).toHaveBeenCalledTimes(1)
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        provider: 'tuff-nexus-midstream',
        caller: 'plugin:wave-b-post-delta'
      }),
      { detail: true }
    )
    expect(JSON.stringify(auditLog.mock.calls)).not.toContain('sk-secret-leak')
    expect(JSON.stringify(auditLog.mock.calls)).not.toContain('sk-nexus-live-secret')
  })

  it('rejects guest and unauthenticated Nexus sessions with NEXUS_AUTH_REQUIRED before network I/O and surfaces HTTP 401', async () => {
    const guestProvider = new NexusProvider({
      id: 'tuff-nexus-guest',
      type: IntelligenceProviderType.CUSTOM,
      name: 'Tuff Nexus Guest',
      enabled: true,
      apiKey: 'guest',
      priority: 1,
      defaultModel: 'nexus-chat-v1',
      models: [{ id: 'nexus-chat-v1' }],
      capabilities: ['text.chat'],
      metadata: { origin: 'tuff-nexus', tokenMode: 'guest' }
    })

    await expect(guestProvider.chat(CHAT_PAYLOAD, {})).rejects.toThrow('NEXUS_AUTH_REQUIRED')
    await expect(
      (async () => {
        for await (const _chunk of guestProvider.chatStream(CHAT_PAYLOAD, {})) {
          // noop
        }
      })()
    ).rejects.toThrow('NEXUS_AUTH_REQUIRED')
    expect(networkMocks.request).not.toHaveBeenCalled()
    expect(networkMocks.requestStream).not.toHaveBeenCalled()

    setIntelligenceProviderManager(new MatrixProviderManager([guestProvider]))
    const sdk = new TuffIntelligenceSDK({
      enableAudit: false,
      enableQuota: false,
      enableCache: false
    })
    await expect(sdk.invoke('text.chat', CHAT_PAYLOAD)).rejects.toThrow(/missing API key/i)
    expect(networkMocks.request).not.toHaveBeenCalled()

    // HTTP 401 auth rejection on an expired auth-mode token surfaces cleanly.
    const expiredAuthProvider = new NexusProvider({
      id: 'tuff-nexus-auth',
      type: IntelligenceProviderType.CUSTOM,
      name: 'Tuff Nexus Auth',
      enabled: true,
      apiKey: 'expired-bearer-secret',
      priority: 1,
      defaultModel: 'nexus-chat-v1',
      models: [{ id: 'nexus-chat-v1' }],
      capabilities: ['text.chat'],
      metadata: { origin: 'tuff-nexus', tokenMode: 'auth' }
    })
    networkMocks.request.mockRejectedValueOnce(
      new NetworkHttpStatusError(
        401,
        'Unauthorized',
        'https://nexus.example.com/api/v1/intelligence/invoke',
        {
          statusCode: 401,
          statusMessage: 'Unauthorized',
          headers: {},
          data: { message: 'NEXUS_AUTH_REQUIRED' }
        } as never
      )
    )
    setIntelligenceProviderManager(new MatrixProviderManager([expiredAuthProvider]))
    await expect(sdk.invoke('text.chat', CHAT_PAYLOAD)).rejects.toThrow(/401|NEXUS_AUTH_REQUIRED/)
  })

  it('routes multi-channel provider matrix while enforcing scheduler-decides-executor across codex/claude/omp', async () => {
    const cliConfigs = [
      {
        cli: 'codex',
        id: CODEX_CLI_PROVIDER_ID,
        origin: CODEX_CLI_ORIGIN,
        scheduler: CODEX_CLI_PROFILE_ID,
        reusedId: 'codex-config'
      },
      {
        cli: 'claude',
        id: CLAUDE_CLI_PROVIDER_ID,
        origin: CLAUDE_CLI_ORIGIN,
        scheduler: CLAUDE_CLI_PROFILE_ID,
        reusedId: 'claude-config'
      },
      {
        cli: 'omp',
        id: OMP_CLI_PROVIDER_ID,
        origin: OMP_CLI_ORIGIN,
        scheduler: OMP_CLI_PROFILE_ID,
        reusedId: 'omp-config'
      }
    ] as const

    const nexusSpy = vi.fn().mockResolvedValue({
      result: 'from-nexus',
      model: 'nexus-chat',
      provider: 'tuff-nexus-matrix',
      traceId: 'trace-nexus',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      latency: 4
    })
    const customSpy = vi.fn().mockResolvedValue({
      result: 'from-custom',
      model: 'gpt-custom',
      provider: 'custom-matrix',
      traceId: 'trace-custom',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      latency: 5
    })
    const localSpy = vi.fn().mockResolvedValue({
      result: 'from-local',
      model: 'local-model',
      provider: 'local-matrix',
      traceId: 'trace-local',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      latency: 3
    })

    const cliProviders = cliConfigs.map(
      ({ id, origin }) =>
        new PiCliProvider(
          {
            id,
            type: IntelligenceProviderType.LOCAL,
            name: id,
            enabled: true,
            priority: 10,
            models: [{ id: 'cli-model' }],
            defaultModel: 'cli-model',
            timeout: 10_000,
            capabilities: ['text.chat'],
            metadata: { internal: true, isLocalCli: true, origin }
          },
          () => false
        )
    )

    setIntelligenceProviderManager(
      new MatrixProviderManager([
        createChatProvider(
          {
            id: 'tuff-nexus-matrix',
            type: IntelligenceProviderType.CUSTOM,
            name: 'Nexus Matrix',
            enabled: true,
            apiKey: 'nexus-matrix-key',
            priority: 1,
            models: [{ id: 'nexus-chat' }],
            defaultModel: 'nexus-chat',
            capabilities: ['text.chat']
          },
          { chat: nexusSpy }
        ),
        createChatProvider(
          {
            id: 'custom-matrix',
            type: IntelligenceProviderType.CUSTOM,
            name: 'Custom Matrix',
            enabled: true,
            apiKey: 'custom-matrix-key',
            priority: 2,
            models: [{ id: 'gpt-custom' }],
            defaultModel: 'gpt-custom',
            capabilities: ['text.chat']
          },
          { chat: customSpy }
        ),
        createChatProvider(
          {
            id: 'local-matrix',
            type: IntelligenceProviderType.LOCAL,
            name: 'Local Matrix',
            enabled: true,
            priority: 3,
            models: [{ id: 'local-model' }],
            defaultModel: 'local-model',
            capabilities: ['text.chat']
          },
          { chat: localSpy }
        ),
        ...cliProviders
      ])
    )

    const auditLog = vi.spyOn(intelligenceAuditLogger, 'log').mockResolvedValue(undefined)
    const sdk = new TuffIntelligenceSDK({
      enableAudit: true,
      enableQuota: false,
      enableCache: false
    })

    // 1. Channel matrix isolation: Nexus default -> allowed CUSTOM -> preferred LOCAL.
    await expect(sdk.text.chat(CHAT_PAYLOAD)).resolves.toMatchObject({
      result: 'from-nexus',
      provider: 'tuff-nexus-matrix'
    })
    await expect(
      sdk.text.chat(CHAT_PAYLOAD, { allowedProviderIds: ['custom-matrix'] })
    ).resolves.toMatchObject({
      result: 'from-custom',
      provider: 'custom-matrix'
    })
    await expect(
      sdk.text.chat(CHAT_PAYLOAD, { preferredProviderId: 'local-matrix' })
    ).resolves.toMatchObject({
      result: 'from-local',
      provider: 'local-matrix'
    })

    // 2. Spoofed metadata.profileId on Tuff/unscheduled calls NEVER spawns a CLI binary:
    //    PiCliProvider strictly reuses the CLI's own configured endpoint and stamps its id.
    for (const entry of cliConfigs) {
      resolveCliConfigEndpoint.mockReturnValueOnce({
        providerId: entry.reusedId,
        modelId: `${entry.cli}-endpoint-model`,
        provider: {
          chatStream: async function* () {
            yield { delta: `endpoint-${entry.cli}`, done: false }
          }
        }
      })
      const response = await sdk.text.chat(CHAT_PAYLOAD, {
        preferredProviderId: entry.id,
        metadata: { profileId: entry.scheduler }
      })
      expect(response.result).toBe(`endpoint-${entry.cli}`)
      expect(response.provider).toBe(entry.reusedId)
      expect(resolveCliConfigEndpoint).toHaveBeenCalledWith(entry.cli, 'cli-model')
    }

    // 3. Mismatched Main scheduler authority (claude profile calling codex provider) STILL
    //    refuses CLI execution and reuses configured endpoint.
    resolveCliConfigEndpoint.mockReturnValueOnce({
      providerId: 'codex-config',
      modelId: 'codex-endpoint-model',
      provider: {
        chatStream: async function* () {
          yield { delta: 'cross-profile-endpoint', done: false }
        }
      }
    })
    const crossProfile = await sdk.text.chat(
      CHAT_PAYLOAD,
      markSchedulerProfileAuthority(
        { preferredProviderId: CODEX_CLI_PROVIDER_ID },
        CLAUDE_CLI_PROFILE_ID
      )
    )
    expect(crossProfile.result).toBe('cross-profile-endpoint')
    expect(crossProfile.provider).toBe('codex-config')

    // 4. Matching Main scheduler authority routes directly to the CLI executor boundary.
    resolveCliConfigEndpoint.mockClear()
    for (const entry of cliConfigs) {
      await expect(
        sdk.text.chat(
          CHAT_PAYLOAD,
          markSchedulerProfileAuthority({ preferredProviderId: entry.id }, entry.scheduler)
        )
      ).rejects.toThrow('LOCAL_AI_CLI_FEATURE_DISABLED')
      expect(resolveCliConfigEndpoint).not.toHaveBeenCalled()
    }

    expect(JSON.stringify(auditLog.mock.calls)).not.toContain('nexus-matrix-key')
    expect(JSON.stringify(auditLog.mock.calls)).not.toContain('custom-matrix-key')
  })
})
