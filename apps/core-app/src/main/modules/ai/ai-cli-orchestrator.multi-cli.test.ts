import type {
  AcpMcpServerConfig,
  CliPermissionDecision,
  CliPermissionRequest,
  CliRuntimeStreamEvent
} from '@talex-touch/tuff-intelligence'
import type {
  AiAgentProfile,
  AiOrchestratorRunRecord
} from '@talex-touch/utils/types/ai-orchestrator'
import type { PiRuntimeStartPayload } from './pi-agent-runtime-protocol'
import { createHash } from 'node:crypto'
import { structuredStrictStringify } from '@talex-touch/utils'
import type { MockInstance } from 'vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AcpClient,
  ClaudeStreamClient,
  CodexAppServerClient,
  OmpAcpClient
} from '@talex-touch/tuff-intelligence'
import { SessionTokenRegistry } from '../mcp-host/session-token-registry'

const mocks = vi.hoisted(() => {
  const profiles = new Map<string, AiAgentProfile>()
  const runs = new Map<string, AiOrchestratorRunRecord>()
  const runMessages = new Map<string, Array<{ seq: number; envelope: string }>>()
  const tools = new Map<string, unknown>()
  const worktreeLeases = new Map<string, Record<string, unknown>>()
  return {
    profiles,
    runs,
    runMessages,
    tools,
    worktreeLeases,
    resolveOmpExecutable: vi.fn(async (): Promise<string | null> => '/mock/bin/omp'),
    resolveCodexAcpExecutable: vi.fn(async (): Promise<string | null> => null),
    resolveCodexExecutable: vi.fn(async (): Promise<string | null> => '/mock/bin/codex'),
    resolveClaudeAcpExecutable: vi.fn(async (): Promise<string | null> => null),
    resolveClaudeExecutable: vi.fn(async (): Promise<string | null> => '/mock/bin/claude'),
    resolveAntigravityExecutable: vi.fn(async (): Promise<string | null> => '/mock/bin/agy'),
    resolveOpencodeExecutable: vi.fn(async (): Promise<string | null> => '/mock/bin/opencode'),
    resolveGeminiExecutable: vi.fn(async (): Promise<string | null> => '/mock/bin/gemini'),
    resolveKiroExecutable: vi.fn(async (): Promise<string | null> => '/mock/bin/kiro-cli'),
    resolveCursorExecutable: vi.fn(async (): Promise<string | null> => '/mock/bin/cursor-agent'),
    activeMcpServer: null as { url: string; token: string } | null,
    gatewayMode: 'review' as 'review' | 'full',
    requestConfirmation: vi.fn(async () => ({ approved: true, remember: false })),
    piExecute: vi.fn(),
    piStop: vi.fn(async () => undefined),
    piCancel: vi.fn(() => false),
    piSyncSteers: vi.fn(() => true),
    piIsRunActive: vi.fn(() => false),
    worktreeAcquire: vi.fn(async (opts: { runId: string; repoRoot: string }) => {
      const lease = {
        worktreeId: `wt-${opts.runId}`,
        runId: opts.runId,
        repoRoot: opts.repoRoot,
        worktreePath: `/mock-userdata/ai-worktrees/wt-${opts.runId}`,
        effectiveCwd: `/mock-userdata/ai-worktrees/wt-${opts.runId}`,
        branchName: `tuff/wt/${opts.runId}`,
        baseRef: 'HEAD',
        baseCommit: 'abc123',
        createdAt: Date.now()
      }
      worktreeLeases.set(lease.worktreeId, lease)
      return lease
    }),
    worktreeGetLease: vi.fn((worktreeId: string) => worktreeLeases.get(worktreeId)),
    worktreeReattach: vi.fn(async (worktreeId: string, expectedRunId: string) => {
      const lease = worktreeLeases.get(worktreeId)
      if (!lease) {
        const err = new Error(`Worktree not found: ${worktreeId}`) as Error & { code?: string }
        err.code = 'WORKTREE_NOT_FOUND'
        throw err
      }
      if (lease.runId !== expectedRunId) {
        const err = new Error(`Worktree mismatch: ${worktreeId}`) as Error & { code?: string }
        err.code = 'WORKTREE_PATH_ESCAPE'
        throw err
      }
      return lease
    }),
    worktreeFindByRunId: vi.fn(async (runId: string) => {
      for (const lease of worktreeLeases.values()) {
        if (lease.runId === runId) return lease
      }
      return null
    }),
    automationInitialize: vi.fn(async () => undefined),
    worktreeReapOrphans: vi.fn(async (_opts?: { activeRunIds?: Iterable<string> }) => ({
      reapedIds: [],
      skippedActiveIds: [],
      skippedDirtyIds: [],
      failedIds: []
    })),
    worktreeGetDiff: vi.fn(async (worktreeId: string) => ({
      worktreeId,
      status: {
        worktreeId,
        worktreePath: `/mock-userdata/ai-worktrees/${worktreeId}`,
        branchName: `tuff/wt/${worktreeId}`,
        headCommit: 'abc123',
        dirty: true,
        changedFiles: [{ path: 'README.md', status: 'M' }],
        ahead: 0,
        behind: 0
      },
      patch: '+edited',
      truncated: false,
      byteLength: 7
    })),
    worktreeRelease: vi.fn(async (worktreeId: string) => {
      worktreeLeases.delete(worktreeId)
      return { worktreeId, removed: true, branchDeleted: true }
    }),
    worktreeDisposeAll: vi.fn(async () => undefined),
    appendOrchestratorEvent: vi.fn(
      async (_runId?: string, _eventType?: string, _payload?: unknown, _level?: string) => undefined
    ),
    appendRunMessage: vi.fn(async (runId: string, envelope: string) => {
      const list = runMessages.get(runId) ?? []
      const seq = list.length + 1
      list.push({ seq, envelope })
      runMessages.set(runId, list)
      return seq
    }),
    listRunMessages: vi.fn(async (runId: string) => runMessages.get(runId) ?? []),
    deleteRunMessages: vi.fn(async (runId: string) => {
      runMessages.delete(runId)
    }),
    truncateRunMessages: vi.fn(async (runId: string, keepCount: number) => {
      const list = runMessages.get(runId) ?? []
      runMessages.set(runId, list.slice(0, keepCount))
    })
  }
})

vi.mock('electron', () => ({
  app: {
    isReady: vi.fn(() => true),
    getPath: vi.fn(() => '/tmp/tuff-multi-cli-orchestrator-test'),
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
  utilityProcess: { fork: vi.fn() }
}))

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

vi.mock('../../utils/logger', () => ({
  formatDuration: (ms: number) => `${ms}ms`,
  createLogger: () => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    child: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
  })
}))

vi.mock('../../utils/i18n-helper', () => ({ t: (key: string) => key }))

vi.mock('../sentry/sentry-service', () => ({
  SentryServiceModule: class {},
  getSentryService: vi.fn(() => ({
    isTelemetryEnabled: vi.fn(() => false),
    isEnabled: vi.fn(() => false),
    queueNexusTelemetry: vi.fn()
  })),
  setSentryServiceInstance: vi.fn()
}))

vi.mock('../mcp-host', () => ({
  mcpHostModule: {
    getActiveServerConfig: () => mocks.activeMcpServer
  }
}))

vi.mock('../tool-gateway', () => ({
  toolGatewayModule: {
    getGatewayState: () => ({ enabled: true, mode: mocks.gatewayMode, ready: true, tools: [] }),
    requestConfirmation: mocks.requestConfirmation
  }
}))

vi.mock('./worktree', () => ({
  gitWorktreeManager: {
    acquireWorktree: mocks.worktreeAcquire,
    reattachWorktree: mocks.worktreeReattach,
    findPersistedLeaseByRunId: mocks.worktreeFindByRunId,
    getLease: mocks.worktreeGetLease,
    listLeases: vi.fn(() => Array.from(mocks.worktreeLeases.values())),
    inspectWorktree: vi.fn(),
    getWorktreeDiff: mocks.worktreeGetDiff,
    releaseWorktree: mocks.worktreeRelease,
    reapOrphans: mocks.worktreeReapOrphans,
    disposeAll: mocks.worktreeDisposeAll
  }
}))

vi.mock('./agents', () => ({
  agentManager: { getAgent: vi.fn() },
  toolRegistry: {
    hasTool: vi.fn((toolId: string) => mocks.tools.has(toolId)),
    registerTool: vi.fn((tool: { id: string }, handler: unknown) => {
      mocks.tools.set(tool.id, handler)
    })
  }
}))

vi.mock('./ai-orchestrator-store', () => ({
  DEFAULT_PROFILE_ID: 'default-pi',
  aiOrchestratorStore: {
    initialize: vi.fn(async () => undefined),
    getProfile: vi.fn(async (profileId: string) => mocks.profiles.get(profileId) ?? null),
    getAutomation: vi.fn(async () => null),
    createOrchestratorRun: vi.fn(async (run: AiOrchestratorRunRecord) => {
      mocks.runs.set(run.id, { ...run })
    }),
    getOrchestratorRun: vi.fn(async (runId: string) => mocks.runs.get(runId) ?? null),
    updateOrchestratorRun: vi.fn(
      async (runId: string, update: Partial<AiOrchestratorRunRecord>) => {
        const current = mocks.runs.get(runId)
        if (!current) throw new Error(`Unknown run ${runId}`)
        const next = { ...current, ...update, updatedAt: Date.now() }
        mocks.runs.set(runId, next)
        return next
      }
    ),
    appendOrchestratorEvent: mocks.appendOrchestratorEvent,
    appendRunMessage: mocks.appendRunMessage,
    listRunMessages: mocks.listRunMessages,
    deleteRunMessages: mocks.deleteRunMessages,
    truncateRunMessages: mocks.truncateRunMessages,
    listSessionHistory: vi.fn(async () => []),
    listOrchestratorRuns: vi.fn(async (options?: { status?: string }) =>
      Array.from(mocks.runs.values()).filter(
        (run) => !options?.status || run.status === options.status
      )
    )
  }
}))

vi.mock('./ai-automation-scheduler', () => ({
  aiAutomationScheduler: {
    setExecutor: vi.fn(),
    initialize: mocks.automationInitialize,
    stopTriggers: vi.fn(),
    stop: vi.fn(async () => undefined)
  }
}))

vi.mock('./ai-cli-import-service', () => ({
  aiCliImportService: { preview: vi.fn(), apply: vi.fn() }
}))

vi.mock('./ai-imported-config-runtime', () => ({
  aiImportedConfigRuntime: {
    initialize: vi.fn(async () => undefined),
    buildSystemPrompt: vi.fn(async () => ''),
    assertAgentProfileVisible: vi.fn(async () => undefined)
  }
}))

vi.mock('./ai-run-input-vault', () => ({
  saveRunInput: vi.fn(async () => true),
  loadRunInput: vi.fn(async () => null),
  discardRunInput: vi.fn(async () => undefined)
}))

vi.mock('./ai-run-record-seal', () => ({
  sealRunRecord: vi.fn(async (runId: string, seq: number, record: unknown) =>
    JSON.stringify({ runId, seq, record })
  ),
  openRunRecords: vi.fn(async () => null)
}))

vi.mock('./providers/pi-cli-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./providers/pi-cli-runtime')>()
  return {
    ...actual,
    resolveOmpExecutable: mocks.resolveOmpExecutable,
    resolveCodexAcpExecutable: mocks.resolveCodexAcpExecutable,
    resolveCodexExecutable: mocks.resolveCodexExecutable,
    resolveClaudeAcpExecutable: mocks.resolveClaudeAcpExecutable,
    resolveClaudeExecutable: mocks.resolveClaudeExecutable,
    resolveAntigravityExecutable: mocks.resolveAntigravityExecutable,
    resolveOpencodeExecutable: mocks.resolveOpencodeExecutable,
    resolveGeminiExecutable: mocks.resolveGeminiExecutable,
    resolveKiroExecutable: mocks.resolveKiroExecutable,
    resolveCursorExecutable: mocks.resolveCursorExecutable
  }
})

vi.mock('./pi-agent-runtime-host', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./pi-agent-runtime-host')>()
  return {
    ...actual,
    PiAgentRuntimeHost: class {
      start = vi.fn(async () => undefined)
      stop = mocks.piStop
      isReady = vi.fn(() => true)
      isRunActive = mocks.piIsRunActive
      execute = mocks.piExecute
      cancel = mocks.piCancel
      syncSteers = mocks.piSyncSteers
    },
    resolvePiRuntimeToolSpecs: vi.fn(() => [])
  }
})

import { AiCliOrchestrator } from './ai-cli-orchestrator'
import { aiImportedConfigRuntime } from './ai-imported-config-runtime'
import { setAutoResumeOnStartupReader } from './auto-resume-setting'
import {
  ANTIGRAVITY_CLI_PROFILE_ID,
  ANTIGRAVITY_CLI_PROVIDER_ID,
  CLAUDE_CLI_PROFILE_ID,
  CLAUDE_CLI_PROVIDER_ID,
  CODEX_CLI_PROFILE_ID,
  CODEX_CLI_PROVIDER_ID,
  CURSOR_CLI_PROFILE_ID,
  CURSOR_CLI_PROVIDER_ID,
  GEMINI_CLI_PROFILE_ID,
  GEMINI_CLI_PROVIDER_ID,
  KIRO_CLI_PROFILE_ID,
  KIRO_CLI_PROVIDER_ID,
  OMP_CLI_PROFILE_ID,
  OMP_CLI_PROVIDER_ID,
  OPENCODE_CLI_PROFILE_ID,
  OPENCODE_CLI_PROVIDER_ID
} from './providers/pi-cli-runtime'

const AUTHORITY_VERSION = 1_700_000_000_000

function makeProfile(id: string, overrides?: Partial<AiAgentProfile>): AiAgentProfile {
  return {
    id,
    name: id,
    description: `Profile ${id}`,
    runtimeProvider: 'pi-core',
    enabled: true,
    systemPrompt: `System prompt for ${id}`,
    modelPreference: [],
    allowedToolIds: ['file.read'],
    enabledSkillIds: [],
    permissionPolicy: { mode: 'manual', allowedPermissions: [] },
    timeoutMs: 30_000,
    createdAt: AUTHORITY_VERSION,
    updatedAt: AUTHORITY_VERSION,
    ...overrides
  }
}

function profileAuthorityDigest(profile: AiAgentProfile): string {
  return createHash('sha256')
    .update(
      structuredStrictStringify({
        id: profile.id,
        runtimeProvider: profile.runtimeProvider,
        enabled: profile.enabled,
        allowedToolIds: profile.allowedToolIds,
        enabledSkillIds: profile.enabledSkillIds,
        permissionPolicy: profile.permissionPolicy,
        timeoutMs: profile.timeoutMs,
        updatedAt: profile.updatedAt
      })
    )
    .digest('hex')
}

function opaqueRef(namespace: 'pi-call' | 'pi-tool', value: string): string {
  return `${namespace}:${createHash('sha256')
    .update(`${namespace}\0${value}`)
    .digest('hex')
    .slice(0, 32)}`
}

describe('AiCliOrchestrator multi-CLI runtime wiring & invariants', () => {
  let orchestrator: AiCliOrchestrator

  let ompSpawnSpy: MockInstance
  let acpSpawnSpy: MockInstance
  let codexSpawnSpy: MockInstance
  let claudeSpawnSpy: MockInstance

  let codexMcpCaptured: AcpMcpServerConfig[] | undefined
  let codexOnPermission: ((req: CliPermissionRequest) => Promise<CliPermissionDecision>) | undefined
  let claudeMcpCaptured: AcpMcpServerConfig[] | undefined
  let claudeCwdCaptured: string | undefined
  let claudeOnPermission:
    | ((req: CliPermissionRequest) => Promise<CliPermissionDecision>)
    | undefined
  let codexStreamImpl: () => AsyncIterable<CliRuntimeStreamEvent>
  let claudeStreamImpl: () => AsyncIterable<CliRuntimeStreamEvent>

  beforeEach(async () => {
    mocks.profiles.clear()
    mocks.runs.clear()
    mocks.runMessages.clear()
    mocks.tools.clear()
    mocks.worktreeLeases.clear()
    mocks.activeMcpServer = null
    mocks.gatewayMode = 'review'
    mocks.resolveOmpExecutable.mockReset().mockResolvedValue('/mock/bin/omp')
    mocks.resolveCodexAcpExecutable.mockReset().mockResolvedValue(null)
    mocks.resolveCodexExecutable.mockReset().mockResolvedValue('/mock/bin/codex')
    mocks.resolveClaudeAcpExecutable.mockReset().mockResolvedValue(null)
    mocks.resolveClaudeExecutable.mockReset().mockResolvedValue('/mock/bin/claude')
    mocks.resolveAntigravityExecutable.mockReset().mockResolvedValue('/mock/bin/agy')
    mocks.resolveOpencodeExecutable.mockReset().mockResolvedValue('/mock/bin/opencode')
    mocks.resolveGeminiExecutable.mockReset().mockResolvedValue('/mock/bin/gemini')
    mocks.resolveKiroExecutable.mockReset().mockResolvedValue('/mock/bin/kiro-cli')
    mocks.resolveCursorExecutable.mockReset().mockResolvedValue('/mock/bin/cursor-agent')
    mocks.requestConfirmation.mockReset().mockResolvedValue({ approved: true, remember: false })
    mocks.piExecute.mockReset().mockImplementation(async (payload: PiRuntimeStartPayload) => ({
      runId: payload.run.id,
      output: 'pi-output',
      usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 }
    }))
    mocks.worktreeAcquire.mockClear()
    mocks.worktreeReattach.mockClear()
    mocks.worktreeFindByRunId.mockClear()
    mocks.worktreeReapOrphans.mockClear()
    mocks.automationInitialize.mockReset().mockResolvedValue(undefined)
    mocks.worktreeGetDiff.mockClear()
    mocks.worktreeRelease.mockClear()
    mocks.worktreeDisposeAll.mockClear()
    mocks.appendOrchestratorEvent.mockClear()
    mocks.listRunMessages.mockClear()
    vi.mocked(aiImportedConfigRuntime.initialize).mockReset().mockResolvedValue(undefined)
    vi.mocked(aiImportedConfigRuntime.buildSystemPrompt).mockReset().mockResolvedValue('')
    vi.mocked(aiImportedConfigRuntime.assertAgentProfileVisible)
      .mockReset()
      .mockResolvedValue(undefined)

    codexMcpCaptured = undefined
    codexOnPermission = undefined
    claudeMcpCaptured = undefined
    claudeCwdCaptured = undefined
    claudeOnPermission = undefined

    codexStreamImpl = async function* () {
      yield { type: 'delta', text: 'codex-native-answer' }
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }
    }
    claudeStreamImpl = async function* () {
      yield { type: 'delta', text: 'claude-native-answer' }
      yield { type: 'usage', usage: { inputTokens: 14, outputTokens: 6, totalTokens: 20 } }
    }

    ompSpawnSpy = vi.spyOn(OmpAcpClient, 'spawn').mockImplementation(async () => {
      return {
        protocol: 'acp',
        agentInfo: { name: 'omp', version: '18.16.0' },
        isClosed: vi.fn(() => false),
        stderrTail: vi.fn(() => ''),
        on: vi.fn(),
        close: vi.fn(async () => undefined),
        createSession: vi.fn(async () => ({
          sessionId: 'omp-sess-1',
          protocol: 'acp',
          promptStream: async function* () {
            yield { type: 'delta', text: 'omp-answer' }
          },
          cancel: vi.fn(async () => undefined),
          close: vi.fn(async () => undefined)
        }))
      } as unknown as OmpAcpClient
    })

    acpSpawnSpy = vi.spyOn(AcpClient, 'spawn').mockImplementation(async (opts) => {
      return {
        protocol: 'acp',
        agentInfo: { name: opts.label ?? 'acp', version: '1.0.0' },
        isClosed: vi.fn(() => false),
        stderrTail: vi.fn(() => ''),
        on: vi.fn(),
        close: vi.fn(async () => undefined),
        createSession: vi.fn(async () => ({
          sessionId: `${opts.label ?? 'acp'}-sess-1`,
          protocol: 'acp',
          promptStream: async function* () {
            yield { type: 'delta', text: `${opts.label ?? 'acp'}-answer` }
          },
          cancel: vi.fn(async () => undefined),
          close: vi.fn(async () => undefined)
        }))
      } as unknown as AcpClient
    })

    codexSpawnSpy = vi.spyOn(CodexAppServerClient, 'spawn').mockImplementation(async (opts) => {
      codexMcpCaptured = opts?.mcpServers
      codexOnPermission = opts?.onPermission as typeof codexOnPermission
      return {
        protocol: 'codex-app-server',
        agentInfo: { name: 'codex', version: '1.0.0' },
        isClosed: vi.fn(() => false),
        stderrTail: vi.fn(() => ''),
        on: vi.fn(),
        close: vi.fn(async () => undefined),
        createSession: vi.fn(async () => ({
          sessionId: 'codex-thread-1',
          protocol: 'codex-app-server',
          promptStream: () => codexStreamImpl(),
          cancel: vi.fn(async () => undefined),
          close: vi.fn(async () => undefined)
        }))
      } as unknown as CodexAppServerClient
    })

    claudeSpawnSpy = vi.spyOn(ClaudeStreamClient, 'spawn').mockImplementation(async (opts) => {
      claudeMcpCaptured = opts?.mcpServers
      claudeCwdCaptured = opts?.cwd
      claudeOnPermission = opts?.onPermission as typeof claudeOnPermission
      return {
        protocol: 'claude-stream-json',
        agentInfo: { name: 'claude', version: '2.1.330' },
        isClosed: vi.fn(() => false),
        stderrTail: vi.fn(() => ''),
        on: vi.fn(),
        close: vi.fn(async () => undefined),
        createSession: vi.fn(async () => ({
          sessionId: 'claude-sess-1',
          protocol: 'claude-stream-json',
          promptStream: () => claudeStreamImpl(),
          cancel: vi.fn(async () => undefined),
          close: vi.fn(async () => undefined)
        }))
      } as unknown as ClaudeStreamClient
    })

    mocks.profiles.set('default-pi', makeProfile('default-pi'))
    mocks.profiles.set(OMP_CLI_PROFILE_ID, makeProfile(OMP_CLI_PROFILE_ID))
    mocks.profiles.set(CODEX_CLI_PROFILE_ID, makeProfile(CODEX_CLI_PROFILE_ID))
    mocks.profiles.set(CLAUDE_CLI_PROFILE_ID, makeProfile(CLAUDE_CLI_PROFILE_ID))
    mocks.profiles.set(ANTIGRAVITY_CLI_PROFILE_ID, makeProfile(ANTIGRAVITY_CLI_PROFILE_ID))
    mocks.profiles.set(OPENCODE_CLI_PROFILE_ID, makeProfile(OPENCODE_CLI_PROFILE_ID))
    mocks.profiles.set(GEMINI_CLI_PROFILE_ID, makeProfile(GEMINI_CLI_PROFILE_ID))
    mocks.profiles.set(KIRO_CLI_PROFILE_ID, makeProfile(KIRO_CLI_PROFILE_ID))
    mocks.profiles.set(CURSOR_CLI_PROFILE_ID, makeProfile(CURSOR_CLI_PROFILE_ID))
    mocks.profiles.set(
      'custom-codex-claude-profile',
      makeProfile('custom-codex-claude-profile', {
        modelPreference: [
          CODEX_CLI_PROVIDER_ID,
          CLAUDE_CLI_PROVIDER_ID,
          OMP_CLI_PROVIDER_ID,
          ANTIGRAVITY_CLI_PROVIDER_ID,
          OPENCODE_CLI_PROVIDER_ID,
          GEMINI_CLI_PROVIDER_ID,
          KIRO_CLI_PROVIDER_ID,
          CURSOR_CLI_PROVIDER_ID
        ]
      })
    )

    orchestrator = new AiCliOrchestrator()
    await orchestrator.initialize()
  })

  afterEach(async () => {
    setAutoResumeOnStartupReader(null)
    await orchestrator.shutdown().catch(() => undefined)
    vi.restoreAllMocks()
  })

  describe('strict 1:1 scheduler-decides-executor isolation (AGENTS.md)', () => {
    it('routes profile:cli:codex ONLY to Codex driver and never spawns OMP, Claude, or Pi', async () => {
      const res = await orchestrator.executeAgentCapability(
        { task: 'Run codex task' },
        { metadata: { profileId: CODEX_CLI_PROFILE_ID } }
      )
      expect(res.result.result).toBe('codex-native-answer')
      expect(res.provider).toBe('tuff-codex-runtime')
      expect(res.model).toBe('codex-app-server')
      expect(codexSpawnSpy).toHaveBeenCalledTimes(1)
      expect(ompSpawnSpy).not.toHaveBeenCalled()
      expect(claudeSpawnSpy).not.toHaveBeenCalled()
      expect(acpSpawnSpy).not.toHaveBeenCalled()
      expect(mocks.piExecute).not.toHaveBeenCalled()
    })

    it('prefers codex-acp adapter over codex app-server when installed and reports model=codex-acp', async () => {
      mocks.resolveCodexAcpExecutable.mockResolvedValue('/mock/bin/codex-acp')
      const res = await orchestrator.executeAgentCapability(
        { task: 'Run codex acp' },
        { metadata: { profileId: CODEX_CLI_PROFILE_ID } }
      )
      expect(res.result.result).toBe('codex-acp-answer')
      expect(res.provider).toBe('tuff-codex-runtime')
      expect(res.model).toBe('codex-acp')
      expect(acpSpawnSpy).toHaveBeenCalledTimes(1)
      expect(codexSpawnSpy).not.toHaveBeenCalled()
      expect(ompSpawnSpy).not.toHaveBeenCalled()
      expect(claudeSpawnSpy).not.toHaveBeenCalled()
    })

    it('routes profile:cli:claude ONLY to Claude driver and prefers claude-acp when installed', async () => {
      const nativeRes = await orchestrator.executeAgentCapability(
        { task: 'Run claude native' },
        { metadata: { profileId: CLAUDE_CLI_PROFILE_ID } }
      )
      expect(nativeRes.result.result).toBe('claude-native-answer')
      expect(nativeRes.provider).toBe('tuff-claude-runtime')
      expect(nativeRes.model).toBe('claude-stream-json')
      expect(claudeSpawnSpy).toHaveBeenCalledTimes(1)
      expect(codexSpawnSpy).not.toHaveBeenCalled()
      expect(ompSpawnSpy).not.toHaveBeenCalled()

      mocks.resolveClaudeAcpExecutable.mockResolvedValue('/mock/bin/claude-agent-acp')
      const acpRes = await orchestrator.executeAgentCapability(
        { task: 'Run claude acp' },
        { metadata: { profileId: CLAUDE_CLI_PROFILE_ID } }
      )
      expect(acpRes.result.result).toBe('claude-acp-answer')
      expect(acpRes.provider).toBe('tuff-claude-runtime')
      expect(acpRes.model).toBe('claude-acp')
      expect(acpSpawnSpy).toHaveBeenCalledTimes(1)
      expect(claudeSpawnSpy).toHaveBeenCalledTimes(1)
    })

    it.each([
      [
        'antigravity',
        ANTIGRAVITY_CLI_PROFILE_ID,
        '/mock/bin/agy',
        ['acp', '--process-per-session'],
        'antigravity-acp',
        'tuff-antigravity-runtime'
      ],
      [
        'opencode',
        OPENCODE_CLI_PROFILE_ID,
        '/mock/bin/opencode',
        ['acp'],
        'opencode-acp',
        'tuff-opencode-runtime'
      ],
      [
        'gemini',
        GEMINI_CLI_PROFILE_ID,
        '/mock/bin/gemini',
        ['--experimental-acp'],
        'gemini-acp',
        'tuff-gemini-runtime'
      ],
      ['kiro', KIRO_CLI_PROFILE_ID, '/mock/bin/kiro-cli', ['acp'], 'kiro-acp', 'tuff-kiro-runtime'],
      [
        'cursor',
        CURSOR_CLI_PROFILE_ID,
        '/mock/bin/cursor-agent',
        ['acp'],
        'cursor-acp',
        'tuff-cursor-runtime'
      ]
    ])(
      'routes %s profile strictly 1:1 to AcpClient.spawn with its declarative binary and args',
      async (_name, profileId, expectedExe, expectedArgs, expectedLabel, expectedProvider) => {
        const res = await orchestrator.executeAgentCapability(
          { task: `Run ${profileId}` },
          { metadata: { profileId } }
        )
        expect(res.result.result).toBe(`${expectedLabel}-answer`)
        expect(res.provider).toBe(expectedProvider)
        expect(res.model).toBe(expectedLabel)
        expect(acpSpawnSpy).toHaveBeenCalledTimes(1)
        expect(acpSpawnSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            executablePath: expectedExe,
            args: expectedArgs,
            label: expectedLabel
          })
        )
        expect(ompSpawnSpy).not.toHaveBeenCalled()
        expect(codexSpawnSpy).not.toHaveBeenCalled()
        expect(claudeSpawnSpy).not.toHaveBeenCalled()
        expect(mocks.piExecute).not.toHaveBeenCalled()
      }
    )

    it.each([
      ['default-pi', 'default-pi', CODEX_CLI_PROVIDER_ID, 'gpt-5.4'],
      ['unnamed profile', undefined, CLAUDE_CLI_PROVIDER_ID, 'claude-sonnet-4-6'],
      [
        'custom profile',
        'custom-codex-claude-profile',
        OMP_CLI_PROVIDER_ID,
        'cpa/gemini-3.8-flash'
      ],
      ['default-pi with antigravity model', 'default-pi', ANTIGRAVITY_CLI_PROVIDER_ID, 'agy-pro'],
      ['unnamed profile with opencode model', undefined, OPENCODE_CLI_PROVIDER_ID, 'opencode/auto'],
      ['default-pi with gemini model', 'default-pi', GEMINI_CLI_PROVIDER_ID, 'gemini-2.5-pro'],
      [
        'custom profile with kiro model',
        'custom-codex-claude-profile',
        KIRO_CLI_PROVIDER_ID,
        'kiro-default'
      ],
      ['default-pi with cursor model', 'default-pi', CURSOR_CLI_PROVIDER_ID, 'cursor-auto']
    ])(
      'keeps %s strictly on PiAgentRuntimeHost even when handed %s model',
      async (_label, profileId, providerId, model) => {
        const run = await orchestrator.executeWorkspace(
          { objective: 'Stay on Pi scheduler', profileId },
          {
            conversationId: `conv-${profileId ?? 'unnamed'}`,
            turnId: 'turn-1',
            projectId: null,
            providerId,
            model,
            history: [],
            assertAuthority: async () => undefined
          }
        )

        expect(run.status).toBe('completed')
        expect(run.output).toBe('pi-output')
        expect(mocks.piExecute).toHaveBeenCalledTimes(1)
        expect(ompSpawnSpy).not.toHaveBeenCalled()
        expect(acpSpawnSpy).not.toHaveBeenCalled()
        expect(codexSpawnSpy).not.toHaveBeenCalled()
        expect(claudeSpawnSpy).not.toHaveBeenCalled()
      }
    )
  })

  describe('zero-interference boundary, opt-in tuff-host MCP injection, and fail-closed permission gate', () => {
    it('skips importedSystemPrompt, OpenUI, TDS, and profile.systemPrompt for external CLIs while keeping them on default-pi', async () => {
      const { aiImportedConfigRuntime } = await import('./ai-imported-config-runtime')
      const buildSystemPromptSpy = vi
        .mocked(aiImportedConfigRuntime.buildSystemPrompt)
        .mockResolvedValue('IMPORTED_TUFF_INSTRUCTIONS')

      const capturedPrompts: string[] = []
      const capturedCodexSessionOpts: Array<Record<string, unknown>> = []
      codexSpawnSpy.mockImplementation(async () => ({
        protocol: 'codex-app-server',
        agentInfo: { name: 'codex', version: '1.0.0' },
        isClosed: vi.fn(() => false),
        stderrTail: vi.fn(() => ''),
        on: vi.fn(),
        close: vi.fn(async () => undefined),
        createSession: vi.fn(async (opts: Record<string, unknown>) => {
          capturedCodexSessionOpts.push(opts)
          return {
            sessionId: 'codex-zero-int-1',
            protocol: 'codex-app-server',
            promptStream: async function* (prompt: unknown) {
              capturedPrompts.push(typeof prompt === 'string' ? prompt : JSON.stringify(prompt))
              yield { type: 'delta' as const, text: 'clean-codex' }
            },
            cancel: vi.fn(async () => undefined),
            close: vi.fn(async () => undefined)
          }
        })
      }))

      // External CLI workspace run (even with design/UI objective) gets ZERO Tuff prompt injection
      const extRun = await orchestrator.executeWorkspace(
        { objective: 'Design a dashboard UI mockup', profileId: CODEX_CLI_PROFILE_ID },
        {
          conversationId: 'conv-zero-int-codex',
          turnId: 'turn-1',
          projectId: null,
          history: [],
          assertAuthority: async () => undefined
        }
      )
      expect(extRun.status).toBe('completed')
      expect(buildSystemPromptSpy).not.toHaveBeenCalled()
      expect(capturedCodexSessionOpts[0]?.systemPrompt).toBeUndefined()
      expect(capturedPrompts[0]).toBe('Design a dashboard UI mockup')

      // Built-in default-pi STILL receives Tuff systemPrompt + importedSystemPrompt + OpenUI
      const piRun = await orchestrator.executeWorkspace(
        { objective: 'Design a dashboard UI mockup', profileId: 'default-pi' },
        {
          conversationId: 'conv-pi-enhanced',
          turnId: 'turn-1',
          projectId: null,
          history: [],
          assertAuthority: async () => undefined
        }
      )
      expect(piRun.status).toBe('completed')
      expect(buildSystemPromptSpy).toHaveBeenCalledTimes(1)
      const piPayload = mocks.piExecute.mock.calls[0]?.[0] as PiRuntimeStartPayload
      expect(piPayload.profile.systemPrompt).toContain('IMPORTED_TUFF_INSTRUCTIONS')
      expect(piPayload.profile.systemPrompt).toContain('System prompt for default-pi')
    })

    it('omits tuff-host MCP by default, bridges it only on bridgeTuffMcp=true, and gates toolGatewayModule.requestConfirmation for Codex & Claude', async () => {
      mocks.activeMcpServer = { url: 'http://127.0.0.1:44999/mcp', token: 'tok-multi-secret' }

      // 1. Default run without bridgeTuffMcp -> zero forced MCP injection
      const defaultCodex = await orchestrator.execute({
        objective: 'Default zero-interference codex run',
        profileId: CODEX_CLI_PROFILE_ID
      })
      expect(defaultCodex.status).toBe('completed')
      expect(codexMcpCaptured).toBeUndefined()

      // 2. Explicit opt-in with bridgeTuffMcp: true -> bridges tuff-host MCP
      let releaseCodex: (() => void) | undefined
      codexStreamImpl = async function* () {
        await new Promise<void>((resolve) => {
          releaseCodex = resolve
        })
        yield { type: 'delta', text: 'codex-ok' }
      }

      const codexRun = orchestrator.execute({
        objective: 'Codex with gate',
        profileId: CODEX_CLI_PROFILE_ID,
        metadata: { bridgeTuffMcp: true }
      })
      await new Promise((r) => setTimeout(r, 20))

      expect(codexMcpCaptured).toEqual([
        {
          name: 'tuff-host',
          type: 'http',
          url: 'http://127.0.0.1:44999/mcp',
          headers: [{ name: 'Authorization', value: 'Bearer tok-multi-secret' }]
        }
      ])

      // Execute risk: remember=true from confirmation MUST be downgraded to remember=false
      mocks.requestConfirmation.mockResolvedValueOnce({ approved: true, remember: true })
      await expect(
        codexOnPermission!({
          sessionId: 'codex-thread-1',
          protocol: 'codex-app-server',
          toolName: 'commandExecution',
          riskHint: 'execute',
          input: { command: 'rm -rf tmp' }
        })
      ).resolves.toMatchObject({ approved: true, remember: false })

      // Read risk: remember=true IS preserved
      mocks.requestConfirmation.mockResolvedValueOnce({ approved: true, remember: true })
      await expect(
        codexOnPermission!({
          sessionId: 'codex-thread-1',
          protocol: 'codex-app-server',
          toolName: 'readFile',
          riskHint: 'read',
          input: { path: 'README.md' }
        })
      ).resolves.toMatchObject({ approved: true, remember: true })

      // Confirmation error -> fail closed
      mocks.requestConfirmation.mockRejectedValueOnce(new Error('Surface unmounted'))
      await expect(
        codexOnPermission!({
          sessionId: 'codex-thread-1',
          protocol: 'codex-app-server',
          toolName: 'fileChange',
          riskHint: 'write',
          input: { path: 'a.ts' }
        })
      ).resolves.toMatchObject({ approved: false, cancelled: false })

      releaseCodex?.()
      await expect(codexRun).resolves.toMatchObject({ status: 'completed', output: 'codex-ok' })

      // Claude stream-json receives tuff-host MCP only when bridgeTuffMcp=true and respects full mode per call
      let releaseClaude: (() => void) | undefined
      claudeStreamImpl = async function* () {
        await new Promise<void>((resolve) => {
          releaseClaude = resolve
        })
        yield { type: 'delta', text: 'claude-ok' }
      }

      const claudeRun = orchestrator.execute({
        objective: 'Claude with gate',
        profileId: CLAUDE_CLI_PROFILE_ID,
        metadata: { bridgeTuffMcp: true }
      })
      await new Promise((r) => setTimeout(r, 20))

      expect(claudeMcpCaptured).toEqual([
        {
          name: 'tuff-host',
          type: 'http',
          url: 'http://127.0.0.1:44999/mcp',
          headers: [{ name: 'Authorization', value: 'Bearer tok-multi-secret' }]
        }
      ])

      mocks.gatewayMode = 'full'
      const callsBeforeFull = mocks.requestConfirmation.mock.calls.length
      await expect(
        claudeOnPermission!({
          sessionId: 'claude-sess-1',
          protocol: 'claude-stream-json',
          toolName: 'Bash',
          input: { command: 'ls' }
        })
      ).resolves.toMatchObject({ approved: true, remember: false })
      expect(mocks.requestConfirmation.mock.calls.length).toBe(callsBeforeFull)

      // Switching back to review mid-run immediately re-engages confirmation
      mocks.gatewayMode = 'review'
      mocks.requestConfirmation.mockResolvedValueOnce({ approved: false, remember: false })
      await expect(
        claudeOnPermission!({
          sessionId: 'claude-sess-1',
          protocol: 'claude-stream-json',
          toolName: 'Bash',
          input: { command: 'ls' }
        })
      ).resolves.toMatchObject({ approved: false })
      expect(mocks.requestConfirmation.mock.calls.length).toBe(callsBeforeFull + 1)

      releaseClaude?.()
      await expect(claudeRun).resolves.toMatchObject({ status: 'completed', output: 'claude-ok' })
    })
  })

  describe('opt-in Git Worktree isolation and shutdown hygiene', () => {
    it('isolates subprocess cwd when metadata.worktree is enabled without leaking worktreePath into persisted metadata', async () => {
      const run = await orchestrator.execute({
        objective: 'Work inside isolated worktree',
        profileId: CLAUDE_CLI_PROFILE_ID,
        cwd: '/tmp',
        metadata: { worktree: { enabled: true, cleanupOnComplete: false } }
      })

      expect(run.status).toBe('completed')
      expect(mocks.worktreeAcquire).toHaveBeenCalledTimes(1)
      expect(claudeCwdCaptured).toBe(`/mock-userdata/ai-worktrees/wt-${run.id}`)

      // Persisted run record and events must NOT contain worktreePath or worktree option
      const storedRun = mocks.runs.get(run.id)
      expect(JSON.stringify(storedRun)).not.toContain('ai-worktrees')
      expect(JSON.stringify(mocks.appendOrchestratorEvent.mock.calls)).not.toContain('ai-worktrees')

      // Orchestrator exposes worktree lease / diff / release hooks
      expect(orchestrator.getRunWorktreeLease(run.id)?.worktreeId).toBe(`wt-${run.id}`)
      const diff = await orchestrator.getRunWorktreeDiff(run.id)
      expect(diff?.patch).toBe('+edited')
      const released = await orchestrator.releaseRunWorktree(run.id, { force: true })
      expect(released?.removed).toBe(true)

      await orchestrator.shutdown()
      expect(mocks.worktreeDisposeAll).toHaveBeenCalledWith({ force: false })
    })
  })

  describe('restart recovery for Codex and Claude external CLI profiles', () => {
    it('auto-resumes running Codex/Claude runs reusing preserved worktrees, reaps orphans, caps crash loops, and fails closed when worktree is missing', async () => {
      await orchestrator.shutdown()

      const codexProfile = mocks.profiles.get(CODEX_CLI_PROFILE_ID)!
      const claudeProfile = mocks.profiles.get(CLAUDE_CLI_PROFILE_ID)!
      const metadataFor = (profile: AiAgentProfile, extra?: Record<string, unknown>) => ({
        schemaVersion: 1,
        executionBudget: { maxSteps: 10, maxChildRuns: 0, maxConcurrency: 1 },
        allowedToolRefs: [opaqueRef('pi-tool', 'file.read')],
        requestInputPresent: false,
        profileAuthorityVersion: profile.updatedAt,
        profileAuthorityDigest: profileAuthorityDigest(profile),
        ...extra
      })

      // Seed a preserved worktree lease for the interrupted running Claude run
      mocks.worktreeLeases.set('wt-claude-running', {
        worktreeId: 'wt-claude-running',
        runId: 'claude-running',
        repoRoot: '/tmp',
        worktreePath: '/mock-userdata/ai-worktrees/wt-claude-running',
        effectiveCwd: '/mock-userdata/ai-worktrees/wt-claude-running',
        branchName: 'tuff/wt/claude-running',
        baseRef: 'HEAD',
        baseCommit: 'abc123',
        createdAt: Date.now()
      })

      mocks.runs.set('claude-running', {
        id: 'claude-running',
        sessionId: 's-1',
        objective: 'Running claude with worktree',
        profileId: CLAUDE_CLI_PROFILE_ID,
        runtimeProvider: 'pi-core',
        cwd: '/tmp',
        status: 'running',
        metadata: metadataFor(claudeProfile, {
          worktreeId: 'wt-claude-running',
          worktreeOptions: { enabled: true, cleanupOnComplete: false }
        }),
        createdAt: Date.now(),
        updatedAt: Date.now()
      })
      mocks.runs.set('codex-queued', {
        id: 'codex-queued',
        sessionId: 's-2',
        objective: 'Queued codex',
        profileId: CODEX_CLI_PROFILE_ID,
        runtimeProvider: 'pi-core',
        cwd: '/tmp',
        status: 'queued',
        metadata: metadataFor(codexProfile),
        createdAt: Date.now(),
        updatedAt: Date.now()
      })
      mocks.runs.set('claude-missing-wt', {
        id: 'claude-missing-wt',
        sessionId: 's-3',
        objective: 'Running claude whose worktree disappeared',
        profileId: CLAUDE_CLI_PROFILE_ID,
        runtimeProvider: 'pi-core',
        cwd: '/tmp',
        status: 'running',
        metadata: metadataFor(claudeProfile, { worktreeId: 'wt-does-not-exist' }),
        createdAt: Date.now(),
        updatedAt: Date.now()
      })
      mocks.runs.set('codex-capped', {
        id: 'codex-capped',
        sessionId: 's-4',
        objective: 'Already recovered once',
        profileId: CODEX_CLI_PROFILE_ID,
        runtimeProvider: 'pi-core',
        cwd: '/tmp',
        status: 'running',
        metadata: metadataFor(codexProfile, { recoveryAttempts: 1 }),
        createdAt: Date.now(),
        updatedAt: Date.now()
      })
      mocks.runs.set('codex-pending-approval', {
        id: 'codex-pending-approval',
        sessionId: 's-5',
        objective: 'Waiting for user approval',
        profileId: CODEX_CLI_PROFILE_ID,
        runtimeProvider: 'pi-core',
        cwd: '/tmp',
        status: 'pending_approval',
        metadata: metadataFor(codexProfile),
        createdAt: Date.now(),
        updatedAt: Date.now()
      })

      mocks.worktreeReapOrphans.mockClear()
      mocks.appendOrchestratorEvent.mockClear()

      const restarted = new AiCliOrchestrator()
      await restarted.initialize()
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (
          mocks.runs.get('claude-running')?.status === 'completed' &&
          mocks.runs.get('codex-queued')?.status === 'completed'
        ) {
          break
        }
        await new Promise((r) => setTimeout(r, 10))
      }
      await restarted.shutdown()

      // Running Claude run reused preserved worktree without leaking raw path into SQLite events
      expect(mocks.runs.get('claude-running')?.status).toBe('completed')
      expect(mocks.runs.get('claude-running')?.output).toBe('claude-native-answer')
      expect(mocks.runs.get('claude-running')?.metadata?.recoveryAttempts).toBe(1)
      expect(mocks.worktreeReattach).toHaveBeenCalledWith('wt-claude-running', 'claude-running')
      expect(claudeCwdCaptured).toBe('/mock-userdata/ai-worktrees/wt-claude-running')
      expect(mocks.appendOrchestratorEvent).toHaveBeenCalledWith(
        'claude-running',
        'run.resumed',
        expect.objectContaining({
          reason: 'application_restart',
          previousStatus: 'running',
          recoveryAttempt: 1,
          reusedWorktree: true,
          worktreeId: 'wt-claude-running'
        })
      )
      expect(JSON.stringify(mocks.appendOrchestratorEvent.mock.calls)).not.toContain('ai-worktrees')
      expect(JSON.stringify(mocks.runs.get('claude-running'))).not.toContain('ai-worktrees')

      // Queued Codex run resumed cleanly
      expect(mocks.runs.get('codex-queued')?.status).toBe('completed')
      expect(mocks.runs.get('codex-queued')?.output).toBe('codex-native-answer')
      expect(mocks.runs.get('codex-queued')?.metadata?.recoveryAttempts).toBe(1)

      // Missing worktree fails closed (interrupted, never mutates run.cwd)
      expect(mocks.runs.get('claude-missing-wt')?.status).toBe('interrupted')
      // Crash-loop cap blocks second recovery
      expect(mocks.runs.get('codex-capped')?.status).toBe('interrupted')
      // Orphan reaping protected active recovering + pending_approval runIds
      expect(mocks.worktreeReapOrphans).toHaveBeenCalledTimes(1)
      const reapArgs = mocks.worktreeReapOrphans.mock.calls[0]?.[0]
      expect(Array.from(reapArgs?.activeRunIds ?? [])).toEqual(
        expect.arrayContaining(['claude-running', 'codex-queued', 'codex-pending-approval'])
      )

      expect(mocks.piExecute).not.toHaveBeenCalled()
      expect(mocks.listRunMessages).not.toHaveBeenCalled()
    })

    it('suspends active external CLI runs on graceful shutdown preserving worktrees, and respects autoResumeOnStartup=false', async () => {
      let releaseClaude: (() => void) | undefined
      const claudeStarted = Promise.withResolvers<void>()
      claudeStreamImpl = async function* () {
        claudeStarted.resolve()
        await new Promise<void>((resolve) => {
          releaseClaude = resolve
        })
        yield { type: 'delta', text: 'never-reached' }
      }

      const pending = orchestrator.execute({
        objective: 'Graceful shutdown worktree run',
        profileId: CLAUDE_CLI_PROFILE_ID,
        cwd: '/tmp',
        metadata: { worktree: { enabled: true } }
      })
      await claudeStarted.promise

      const activeRun = Array.from(mocks.runs.values())[0]!
      expect(activeRun.metadata?.worktreeId).toBe(`wt-${activeRun.id}`)

      const shutdownPromise = orchestrator.shutdown()
      releaseClaude?.()
      await shutdownPromise
      const callerResult = await pending

      // Caller still receives interrupted status, while persisted row remains running for next startup
      expect(callerResult.status).toBe('interrupted')
      expect(mocks.runs.get(activeRun.id)?.status).toBe('running')
      expect(mocks.appendOrchestratorEvent).toHaveBeenCalledWith(
        activeRun.id,
        'run.suspended_for_restart',
        expect.objectContaining({
          reason: 'application_restart',
          previousStatus: 'running',
          worktreeId: `wt-${activeRun.id}`
        }),
        'info'
      )
      expect(mocks.worktreeDisposeAll).toHaveBeenCalledWith({
        force: false,
        preserveRunIds: new Set([activeRun.id])
      })

      // Booting with autoResumeOnStartup=false interrupts the suspended run cleanly
      setAutoResumeOnStartupReader(() => false)
      const disabledRestart = new AiCliOrchestrator()
      await disabledRestart.initialize()
      await disabledRestart.shutdown()

      expect(mocks.runs.get(activeRun.id)?.status).toBe('interrupted')
      expect(mocks.appendOrchestratorEvent).toHaveBeenCalledWith(
        activeRun.id,
        'run.interrupted',
        expect.objectContaining({ reason: 'auto_resume_disabled', previousStatus: 'running' })
      )
    })

    it('reattaches legacy running CLI worktree via runId lookup and does not spend recoveryAttempts when scheduler init fails', async () => {
      await orchestrator.shutdown()
      const claudeProfile = mocks.profiles.get(CLAUDE_CLI_PROFILE_ID)!
      mocks.worktreeLeases.set('wt-legacy-claude', {
        worktreeId: 'wt-legacy-claude',
        runId: 'legacy-claude-run',
        repoRoot: '/tmp',
        worktreePath: '/mock-userdata/ai-worktrees/wt-legacy-claude',
        effectiveCwd: '/mock-userdata/ai-worktrees/wt-legacy-claude',
        branchName: 'tuff/wt/legacy-claude-run',
        baseRef: 'HEAD',
        baseCommit: 'abc123',
        createdAt: Date.now()
      })
      mocks.runs.set('legacy-claude-run', {
        id: 'legacy-claude-run',
        sessionId: 's-legacy',
        objective: 'Legacy worktree run without worktreeId metadata',
        profileId: CLAUDE_CLI_PROFILE_ID,
        runtimeProvider: 'pi-core',
        cwd: '/tmp',
        status: 'running',
        metadata: {
          schemaVersion: 1,
          executionBudget: { maxSteps: 10, maxChildRuns: 0, maxConcurrency: 1 },
          allowedToolRefs: [opaqueRef('pi-tool', 'file.read')],
          requestInputPresent: false,
          profileAuthorityVersion: claudeProfile.updatedAt,
          profileAuthorityDigest: profileAuthorityDigest(claudeProfile)
        },
        createdAt: Date.now(),
        updatedAt: Date.now()
      })

      // 1. If aiAutomationScheduler.initialize() throws, recoveryAttempts must NOT be consumed
      mocks.automationInitialize.mockRejectedValueOnce(new Error('scheduler init transient error'))
      const failedBoot = new AiCliOrchestrator()
      await expect(failedBoot.initialize()).rejects.toThrow('scheduler init transient error')
      expect(mocks.runs.get('legacy-claude-run')?.metadata?.recoveryAttempts).toBeUndefined()

      // 2. Subsequent successful boot resolves legacy worktree by runId and executes inside it
      const recoveredBoot = new AiCliOrchestrator()
      await recoveredBoot.initialize()
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (mocks.runs.get('legacy-claude-run')?.status === 'completed') break
        await new Promise((r) => setTimeout(r, 10))
      }
      await recoveredBoot.shutdown()

      expect(mocks.worktreeFindByRunId).toHaveBeenCalledWith('legacy-claude-run')
      expect(mocks.worktreeReattach).toHaveBeenCalledWith('wt-legacy-claude', 'legacy-claude-run')
      expect(claudeCwdCaptured).toBe('/mock-userdata/ai-worktrees/wt-legacy-claude')
      expect(mocks.runs.get('legacy-claude-run')?.status).toBe('completed')
      expect(mocks.runs.get('legacy-claude-run')?.metadata?.recoveryAttempts).toBe(1)
    })

    it('isolates per-run attempt write failures, honors cancelPersistedRun during run.resumed, and restores recoveryAttempts on shutdown race', async () => {
      await orchestrator.shutdown()
      const codexProfile = mocks.profiles.get(CODEX_CLI_PROFILE_ID)!
      const makeQueuedRun = (id: string): AiOrchestratorRunRecord => ({
        id,
        sessionId: `s-${id}`,
        objective: `Objective ${id}`,
        profileId: CODEX_CLI_PROFILE_ID,
        runtimeProvider: 'pi-core',
        cwd: '/tmp',
        status: 'queued',
        metadata: {
          schemaVersion: 1,
          executionBudget: { maxSteps: 10, maxChildRuns: 0, maxConcurrency: 1 },
          allowedToolRefs: [opaqueRef('pi-tool', 'file.read')],
          requestInputPresent: false,
          profileAuthorityVersion: codexProfile.updatedAt,
          profileAuthorityDigest: profileAuthorityDigest(codexProfile)
        },
        createdAt: Date.now(),
        updatedAt: Date.now()
      })

      // 1. Privacy fence on first candidate must not abort initialize() or skip sibling candidate
      mocks.runs.set('run-fenced', makeQueuedRun('run-fenced'))
      mocks.runs.set('run-sibling', makeQueuedRun('run-sibling'))
      const boot1 = new AiCliOrchestrator()
      const releaseFence = boot1.acquirePrivacyRunDeletionFence('run-fenced')
      expect(releaseFence).not.toBeNull()
      await boot1.initialize()
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (mocks.runs.get('run-sibling')?.status === 'completed') break
        await new Promise((r) => setTimeout(r, 10))
      }
      releaseFence?.()
      await boot1.shutdown()
      expect(mocks.runs.get('run-sibling')?.status).toBe('completed')
      expect(mocks.runs.get('run-fenced')?.status).toBe('queued')
      expect(mocks.runs.get('run-fenced')?.metadata?.recoveryAttempts).toBeUndefined()

      // 2. Cancelling a queued run while recovery waits on run.resumed keeps it cancelled and never spawns CLI
      mocks.runs.clear()
      codexSpawnSpy.mockClear()
      mocks.runs.set('run-cancel-race', makeQueuedRun('run-cancel-race'))
      let codexSpawnCount = 0
      codexStreamImpl = async function* () {
        codexSpawnCount += 1
        yield { type: 'delta', text: 'should-not-spawn' }
      }
      const resumeEventEntered = Promise.withResolvers<void>()
      const releaseResumeEvent = Promise.withResolvers<void>()
      mocks.appendOrchestratorEvent.mockImplementation(
        async (runId?: string, eventType?: string) => {
          if (runId === 'run-cancel-race' && eventType === 'run.resumed') {
            resumeEventEntered.resolve()
            await releaseResumeEvent.promise
          }
          return undefined
        }
      )

      const boot2 = new AiCliOrchestrator()
      await boot2.initialize()
      await resumeEventEntered.promise
      const cancelPromise = boot2.cancelPersistedRun('run-cancel-race')
      releaseResumeEvent.resolve()
      await expect(cancelPromise).resolves.toBe(true)
      await boot2.shutdown()
      mocks.appendOrchestratorEvent.mockRestore()

      expect(mocks.runs.get('run-cancel-race')?.status).toBe('cancelled')
      expect(codexSpawnCount).toBe(0)
      expect(codexSpawnSpy).not.toHaveBeenCalled()

      // 3. Shutdown racing with recovery admission restores/preserves recoveryAttempts & worktree for next boot
      mocks.runs.clear()
      mocks.worktreeLeases.clear()
      mocks.worktreeDisposeAll.mockClear()
      codexSpawnSpy.mockClear()
      mocks.worktreeLeases.set('wt-shutdown-race', {
        worktreeId: 'wt-shutdown-race',
        runId: 'run-shutdown-race',
        repoRoot: '/tmp',
        worktreePath: '/mock-userdata/ai-worktrees/wt-shutdown-race',
        effectiveCwd: '/mock-userdata/ai-worktrees/wt-shutdown-race',
        branchName: 'tuff/wt/run-shutdown-race',
        baseRef: 'HEAD',
        baseCommit: 'abc123',
        createdAt: Date.now()
      })
      const shutdownRaceRun = makeQueuedRun('run-shutdown-race')
      shutdownRaceRun.status = 'running'
      shutdownRaceRun.metadata = {
        ...shutdownRaceRun.metadata,
        worktreeId: 'wt-shutdown-race',
        worktreeOptions: { enabled: true }
      }
      mocks.runs.set('run-shutdown-race', shutdownRaceRun)
      codexStreamImpl = async function* () {
        codexSpawnCount += 1
        yield { type: 'delta', text: 'recovered-after-shutdown-race' }
      }
      const { aiOrchestratorStore } = await import('./ai-orchestrator-store')
      const updateSpy = vi.mocked(aiOrchestratorStore.updateOrchestratorRun)
      const attemptWriteEntered = Promise.withResolvers<void>()
      const releaseAttemptWrite = Promise.withResolvers<void>()
      let interceptedAttemptWrite = false
      updateSpy.mockImplementation(async (runId, update) => {
        const current = mocks.runs.get(runId)
        if (!current) throw new Error(`Unknown run ${runId}`)
        const next = { ...current, ...update, updatedAt: Date.now() }
        mocks.runs.set(runId, next)
        if (
          !interceptedAttemptWrite &&
          runId === 'run-shutdown-race' &&
          (update.metadata as Record<string, unknown> | undefined)?.recoveryAttempts === 1
        ) {
          interceptedAttemptWrite = true
          attemptWriteEntered.resolve()
          await releaseAttemptWrite.promise
        }
      })

      const boot3 = new AiCliOrchestrator()
      await boot3.initialize()
      await attemptWriteEntered.promise
      const shutdownPromise = boot3.shutdown()
      releaseAttemptWrite.resolve()
      await shutdownPromise
      updateSpy.mockRestore()

      expect(mocks.runs.get('run-shutdown-race')?.metadata?.recoveryAttempts).toBeUndefined()
      expect(codexSpawnCount).toBe(0)
      expect(codexSpawnSpy).not.toHaveBeenCalled()
      expect(mocks.worktreeDisposeAll).toHaveBeenCalledWith({
        force: false,
        preserveRunIds: new Set(['run-shutdown-race'])
      })

      // Next boot still has its full recovery attempt budget and completes cleanly
      const boot4 = new AiCliOrchestrator()
      await boot4.initialize()
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (mocks.runs.get('run-shutdown-race')?.status === 'completed') break
        await new Promise((r) => setTimeout(r, 10))
      }
      await boot4.shutdown()
      expect(mocks.runs.get('run-shutdown-race')?.status).toBe('completed')
      expect(mocks.runs.get('run-shutdown-race')?.output).toBe('recovered-after-shutdown-race')
      expect(mocks.runs.get('run-shutdown-race')?.metadata?.recoveryAttempts).toBe(1)

      // 4. Cancel + shutdown arriving together during attempt write persists cancellation and never preserves worktree,
      // and failed run.resumed append rolls back recoveryAttempts so run stays retryable
      mocks.runs.clear()
      mocks.worktreeLeases.clear()
      mocks.worktreeDisposeAll.mockClear()
      mocks.deleteRunMessages.mockClear()
      codexSpawnSpy.mockClear()
      mocks.runs.set('run-cancel-during-shutdown', makeQueuedRun('run-cancel-during-shutdown'))
      const attemptGate2 = Promise.withResolvers<void>()
      const releaseAttempt2 = Promise.withResolvers<void>()
      let intercepted2 = false
      updateSpy.mockImplementation(async (runId, update) => {
        const current = mocks.runs.get(runId)
        if (!current) throw new Error(`Unknown run ${runId}`)
        const next = { ...current, ...update, updatedAt: Date.now() }
        mocks.runs.set(runId, next)
        if (
          !intercepted2 &&
          runId === 'run-cancel-during-shutdown' &&
          (update.metadata as Record<string, unknown> | undefined)?.recoveryAttempts === 1
        ) {
          intercepted2 = true
          attemptGate2.resolve()
          await releaseAttempt2.promise
        }
      })
      mocks.appendOrchestratorEvent.mockImplementation(
        async (runId?: string, eventType?: string) => {
          if (runId === 'run-cancel-during-shutdown' && eventType === 'run.cancelled') {
            throw new Error('simulated cancel event append error')
          }
          return undefined
        }
      )

      const boot5 = new AiCliOrchestrator()
      await boot5.initialize()
      await attemptGate2.promise
      expect(boot5.cancel('run-cancel-during-shutdown')).toBe(true)
      const shutdown5 = boot5.shutdown()
      releaseAttempt2.resolve()
      await shutdown5
      updateSpy.mockRestore()
      mocks.appendOrchestratorEvent.mockRestore()

      expect(mocks.runs.get('run-cancel-during-shutdown')?.status).toBe('cancelled')
      expect(mocks.deleteRunMessages).toHaveBeenCalledWith('run-cancel-during-shutdown')
      expect(codexSpawnSpy).not.toHaveBeenCalled()

      // Failed run.resumed append rolls back recoveryAttempts
      mocks.runs.clear()
      mocks.runs.set('run-resume-append-fail', makeQueuedRun('run-resume-append-fail'))
      mocks.appendOrchestratorEvent.mockImplementationOnce(async () => {
        throw new Error('transient sqlite event error')
      })
      const boot6 = new AiCliOrchestrator()
      await boot6.initialize()
      await boot6.shutdown()
      mocks.appendOrchestratorEvent.mockRestore()

      expect(mocks.runs.get('run-resume-append-fail')?.status).toBe('queued')
      expect(mocks.runs.get('run-resume-append-fail')?.metadata?.recoveryAttempts).toBeUndefined()
      expect(codexSpawnSpy).not.toHaveBeenCalled()
    })

    it('routes syncRunSteers to CliAgentRuntimeHost for active external CLI runs and falls back to Pi runtimeHost otherwise', async () => {
      const steerCalls: unknown[] = []
      let releaseTurn: (() => void) | undefined
      const triggerReleaseTurn = (): void => {
        const fn = releaseTurn
        releaseTurn = undefined
        fn?.()
      }
      let capturedRunId = ''

      const fakeOmpClient = {
        protocol: 'acp' as const,
        agentInfo: { name: 'omp', version: '1.0.0' },
        isClosed: vi.fn(() => false),
        stderrTail: vi.fn(() => ''),
        on: vi.fn(() => fakeOmpClient),
        close: vi.fn(async () => undefined),
        createSession: vi.fn(async () => ({
          sessionId: 'omp-orch-steer-1',
          nativeSessionId: 'omp-orch-steer-1',
          protocol: 'acp' as const,
          supportsSteering: true,
          steer: vi.fn(async (content: unknown) => {
            steerCalls.push(content)
          }),
          promptStream: async function* () {
            await new Promise<void>((resolve) => {
              releaseTurn = resolve
            })
            yield { type: 'delta' as const, text: 'steered-omp-done' }
          },
          cancel: vi.fn(async () => undefined),
          close: vi.fn(async () => undefined)
        }))
      }
      vi.spyOn(OmpAcpClient, 'spawn').mockResolvedValue(fakeOmpClient as unknown as OmpAcpClient)

      mocks.profiles.set(OMP_CLI_PROFILE_ID, makeProfile(OMP_CLI_PROFILE_ID))
      mocks.piSyncSteers.mockClear()

      const orchestrator = new AiCliOrchestrator()
      await orchestrator.initialize()
      const events: Array<{ type: string; payload?: Record<string, unknown> }> = []
      const runPromise = orchestrator.executeWorkspace(
        {
          objective: 'Run OMP with mid-turn steer',
          profileId: OMP_CLI_PROFILE_ID,
          sessionId: 'conv-orch-steer',
          cwd: '/tmp'
        },
        {
          conversationId: 'conv-orch-steer',
          turnId: 'turn-orch-steer',
          projectId: null,
          history: [],
          assertAuthority: async () => undefined,
          onRunActive: (runId) => {
            capturedRunId = runId
          },
          onEvent: async (event) => {
            events.push({ type: event.type, payload: event.payload as Record<string, unknown> })
          }
        }
      )

      for (let i = 0; i < 40 && (!capturedRunId || !releaseTurn); i += 1) {
        await new Promise((r) => setTimeout(r, 10))
      }
      expect(capturedRunId).toBeTruthy()

      const items = [{ id: 's-1', text: 'Switch to quick check', createdAt: 1234 }]
      expect(orchestrator.syncRunSteers(capturedRunId, items)).toBe(true)
      expect(mocks.piSyncSteers).not.toHaveBeenCalled()

      await new Promise((r) => setTimeout(r, 20))
      expect(steerCalls).toEqual(['Switch to quick check'])
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'steer_consumed',
          payload: { steerId: 's-1', text: 'Switch to quick check', createdAt: 1234 }
        })
      )

      // Non-CLI runId routes to Pi runtimeHost.syncSteers
      expect(orchestrator.syncRunSteers('pi-run-99', items)).toBe(true)
      expect(mocks.piSyncSteers).toHaveBeenCalledWith('pi-run-99', items, undefined)

      triggerReleaseTurn()
      await expect(runPromise).resolves.toMatchObject({ output: 'steered-omp-done' })
      await orchestrator.shutdown()
    })

    it('auto-injects scoped tuff-orchestrator loopback MCP into external CLI runs and revokes token in finally on completion and cancel', async () => {
      const receivedMcpConfigs: Array<unknown> = []
      const revokedRunIds: string[] = []
      let releaseTurn: (() => void) | undefined

      const fakeOmpClient = {
        protocol: 'acp' as const,
        agentInfo: { name: 'omp', version: '1.0.0' },
        isClosed: vi.fn(() => false),
        stderrTail: vi.fn(() => ''),
        on: vi.fn(() => fakeOmpClient),
        close: vi.fn(async () => undefined),
        createSession: vi.fn(async (params: { mcpServers?: unknown[] }) => {
          receivedMcpConfigs.push(params.mcpServers ?? [])
          return {
            sessionId: `omp-orch-mcp-${receivedMcpConfigs.length}`,
            nativeSessionId: `omp-orch-mcp-${receivedMcpConfigs.length}`,
            protocol: 'acp' as const,
            supportsSteering: false,
            promptStream: async function* () {
              if (receivedMcpConfigs.length === 2) {
                await new Promise<void>((resolve) => {
                  releaseTurn = resolve
                })
              }
              yield { type: 'delta' as const, text: 'omp-with-orch-mcp' }
            },
            cancel: vi.fn(async () => {
              releaseTurn?.()
            }),
            close: vi.fn(async () => undefined)
          }
        })
      }
      vi.spyOn(OmpAcpClient, 'spawn').mockResolvedValue(fakeOmpClient as unknown as OmpAcpClient)
      mocks.profiles.set(OMP_CLI_PROFILE_ID, makeProfile(OMP_CLI_PROFILE_ID))

      const orchestrator = new AiCliOrchestrator()
      await orchestrator.initialize()
      orchestrator.setOrchestrationBridge({
        isEnabled: () => true,
        resolveSessionScope: ({ sessionId, runId, fallbackPermissionCeiling }) => ({
          callerSessionId: sessionId,
          callerRunId: runId,
          permissionCeiling: fallbackPermissionCeiling,
          hopDepth: 0,
          runGroupId: `rg_${sessionId}`,
          environmentId: 'local'
        }),
        issueSessionEndpoint: async (scope) => ({
          url: 'http://127.0.0.1:44123/mcp',
          port: 44123,
          token: `tuff_orch_${scope.callerRunId}`,
          tokenId: `tid_${scope.callerRunId}`,
          scope,
          revoke: () => {
            revokedRunIds.push(scope.callerRunId)
          }
        }),
        getDispatcher: () => null
      })

      // 1) Normal completion injects scoped tuff-orchestrator MCP and revokes in finally
      const completed = await orchestrator.executeOrchestrated(
        {
          objective: 'Run with orchestrator MCP',
          profileId: OMP_CLI_PROFILE_ID,
          cwd: '/tmp'
        },
        {
          callerSessionId: 'sess-omp-1',
          permissionCeiling: 'workspace-write',
          hopDepth: 1,
          runGroupId: 'rg-omp',
          environmentId: 'local'
        },
        { runId: 'run-omp-orch-1' }
      )
      expect(completed.status).toBe('completed')
      expect(receivedMcpConfigs[0]).toEqual([
        {
          name: 'tuff-orchestrator',
          type: 'http',
          url: 'http://127.0.0.1:44123/mcp',
          headers: [{ name: 'Authorization', value: 'Bearer tuff_orch_run-omp-orch-1' }]
        }
      ])
      expect(revokedRunIds).toContain('run-omp-orch-1')

      // 2) Cancelled run immediately revokes scoped token via cancelRun()
      const pendingRun = orchestrator.executeOrchestrated(
        {
          objective: 'Cancel mid-turn',
          profileId: OMP_CLI_PROFILE_ID,
          cwd: '/tmp'
        },
        {
          callerSessionId: 'sess-omp-2',
          permissionCeiling: 'review',
          hopDepth: 1,
          runGroupId: 'rg-omp',
          environmentId: 'local'
        },
        { runId: 'run-omp-orch-2' }
      )
      for (let i = 0; i < 40 && !releaseTurn; i += 1) {
        await new Promise((r) => setTimeout(r, 5))
      }
      await orchestrator.cancelRun('run-omp-orch-2')
      expect(revokedRunIds).toContain('run-omp-orch-2')
      await pendingRun
      expect(orchestrator.getActiveOrchestrationTokenSecrets()).toEqual([])

      orchestrator.setOrchestrationBridge(null)
      await orchestrator.shutdown()
    })

    it('suspends & resumes stable session MCP tokens across warm Codex turns, isolates concurrent Codex sessions, and enforces read-only ceiling', async () => {
      const registry = new SessionTokenRegistry()
      const spawnedCodexClients: Array<{
        mcpServers: AcpMcpServerConfig[]
        createSession: ReturnType<typeof vi.fn>
        close: ReturnType<typeof vi.fn>
        onPermission?: (
          req: CliPermissionRequest
        ) => CliPermissionDecision | Promise<CliPermissionDecision>
      }> = []

      vi.spyOn(CodexAppServerClient, 'spawn').mockImplementation(async (opts) => {
        const idx = spawnedCodexClients.length + 1
        const close = vi.fn(async () => undefined)
        const createSession = vi.fn(async (sessionOpts: Record<string, unknown>) => ({
          sessionId: `codex-thr-${idx}`,
          nativeSessionId: `codex-thr-${idx}`,
          protocol: 'codex-app-server' as const,
          supportsSteering: true,
          promptStream: async function* (prompt: unknown) {
            if (typeof prompt === 'string' && prompt.includes('trigger-write-check')) {
              const decision = await opts?.onPermission?.({
                sessionId: `codex-thr-${idx}`,
                protocol: 'codex-app-server',
                toolName: 'fileChange',
                kind: 'write',
                riskHint: 'write',
                summary: 'Edit README'
              })
              yield {
                type: 'delta' as const,
                text: `perm=${decision?.approved ? 'allow' : 'deny'}:${decision?.reason ?? ''}`
              }
              return
            }
            yield {
              type: 'delta' as const,
              text: `codex-client-${idx}:mode=${String(sessionOpts.permissionMode)}`
            }
          },
          cancel: vi.fn(async () => undefined),
          close: vi.fn(async () => undefined)
        }))
        const record = {
          mcpServers: opts?.mcpServers ?? [],
          createSession,
          close,
          onPermission: opts?.onPermission
        }
        spawnedCodexClients.push(record)
        return {
          protocol: 'codex-app-server' as const,
          agentInfo: { name: 'codex', version: '1.0.0' },
          supportsHttpMcp: true,
          httpMcpStatus: 'supported' as const,
          isClosed: () => false,
          stderrTail: () => '',
          on: vi.fn(),
          createSession,
          close
        } as unknown as CodexAppServerClient
      })

      mocks.profiles.set(CODEX_CLI_PROFILE_ID, makeProfile(CODEX_CLI_PROFILE_ID))
      mocks.gatewayMode = 'full'

      const orchestrator = new AiCliOrchestrator()
      await orchestrator.initialize()
      const issuedByTokenId = new Map<string, string>()

      orchestrator.setOrchestrationBridge({
        isEnabled: () => true,
        resolveSessionScope: ({ sessionId, runId, fallbackPermissionCeiling }) => ({
          callerSessionId: sessionId,
          callerRunId: runId,
          permissionCeiling: fallbackPermissionCeiling,
          hopDepth: 0,
          runGroupId: `rg_${sessionId}`,
          environmentId: 'local'
        }),
        issueSessionEndpoint: async (scope) => {
          const issued = registry.issueToken(scope)
          issuedByTokenId.set(issued.tokenId, issued.token)
          return {
            url: 'http://127.0.0.1:44999/mcp',
            port: 44999,
            token: issued.token,
            tokenId: issued.tokenId,
            scope: issued.scope,
            revoke: () => {
              issued.revoke()
            }
          }
        },
        suspendSessionEndpoint: (tokenId) => registry.suspendToken(tokenId),
        resumeSessionEndpoint: async (tokenId, scope) => {
          const resumed = registry.resumeTokenForRun(tokenId, scope)
          if (!resumed) return null
          return { url: 'http://127.0.0.1:44999/mcp', port: 44999, scope: resumed }
        },
        getDispatcher: () => null
      })

      // 1) Session A Turn 1 -> spawns client #1 with workspace-write, then suspends token while pooled
      const a1 = await orchestrator.executeOrchestrated(
        { objective: 'Turn 1 on A', profileId: CODEX_CLI_PROFILE_ID, cwd: '/tmp' },
        {
          callerSessionId: 'sess-codex-A',
          permissionCeiling: 'workspace-write',
          hopDepth: 1,
          runGroupId: 'rg-codex',
          environmentId: 'local'
        },
        { runId: 'run-codex-A1' }
      )
      expect(a1.status).toBe('completed')
      expect(a1.output).toBe('codex-client-1:mode=workspace-write')
      expect(spawnedCodexClients).toHaveLength(1)
      expect(registry.getActiveCount()).toBe(0) // suspended between turns!
      expect(registry.hasRegisteredTokens()).toBe(true)

      // 2) Session B Turn 1 (read-only ceiling) -> spawns isolated client #2 WITHOUT closing client #1!
      const b1 = await orchestrator.executeOrchestrated(
        { objective: 'trigger-write-check', profileId: CODEX_CLI_PROFILE_ID, cwd: '/tmp' },
        {
          callerSessionId: 'sess-codex-B',
          permissionCeiling: 'read-only',
          hopDepth: 1,
          runGroupId: 'rg-codex',
          environmentId: 'local'
        },
        { runId: 'run-codex-B1' }
      )
      expect(b1.status).toBe('completed')
      expect(b1.output).toContain('perm=deny:Blocked by read-only permission ceiling')
      expect(spawnedCodexClients).toHaveLength(2)
      expect(spawnedCodexClients[0]?.close).not.toHaveBeenCalled()
      expect(spawnedCodexClients[1]?.createSession).toHaveBeenCalledWith(
        expect.objectContaining({ permissionMode: 'read-only' })
      )

      // 3) Session A Turn 2 -> resumes SAME token & reuses warm pooled session on client #1 (0 respawns!)
      const a2 = await orchestrator.executeOrchestrated(
        { objective: 'Turn 2 on A', profileId: CODEX_CLI_PROFILE_ID, cwd: '/tmp' },
        {
          callerSessionId: 'sess-codex-A',
          permissionCeiling: 'workspace-write',
          hopDepth: 1,
          runGroupId: 'rg-codex',
          environmentId: 'local'
        },
        { runId: 'run-codex-A2' }
      )
      expect(a2.status).toBe('completed')
      expect(a2.output).toBe('codex-client-1:mode=workspace-write')
      expect(spawnedCodexClients).toHaveLength(2)
      expect(spawnedCodexClients[0]?.createSession).toHaveBeenCalledTimes(1)
      expect(registry.getActiveCount()).toBe(0)

      // 4) Shutdown revokes all session endpoints cleanly
      await orchestrator.shutdown()
      expect(registry.hasRegisteredTokens()).toBe(false)
      expect(orchestrator.getActiveOrchestrationTokenSecrets()).toEqual([])
      orchestrator.setOrchestrationBridge(null)
    })

    it('enforces profile ceiling on unmanaged Codex turns, forwards metadata.permissionMode, and passes requireExplicitConfirmation at the shared gate', async () => {
      const capturedModes: Array<string | undefined> = []
      let capturedOnPermission: ((req: Record<string, unknown>) => Promise<unknown>) | undefined
      vi.spyOn(CodexAppServerClient, 'spawn').mockImplementation(async (spawnOpts) => {
        capturedOnPermission = spawnOpts?.onPermission as
          | ((req: Record<string, unknown>) => Promise<unknown>)
          | undefined
        return {
          protocol: 'codex-app-server' as const,
          agentInfo: { name: 'codex', version: '1.0.0' },
          supportsHttpMcp: true,
          isClosed: vi.fn(() => false),
          stderrTail: vi.fn(() => ''),
          on: vi.fn(),
          off: vi.fn(),
          close: vi.fn(async () => undefined),
          createSession: vi.fn(async (sessionOpts: { permissionMode?: string }) => {
            capturedModes.push(sessionOpts.permissionMode)
            return {
              sessionId: `codex-sec-${capturedModes.length}`,
              nativeSessionId: `codex-sec-${capturedModes.length}`,
              protocol: 'codex-app-server' as const,
              promptStream: async function* (prompt: string) {
                if (prompt === 'ask-write' && capturedOnPermission) {
                  const decision = await capturedOnPermission({
                    sessionId: `codex-sec-${capturedModes.length}`,
                    protocol: 'codex-app-server',
                    toolName: 'fileChange',
                    riskHint: 'write',
                    input: { path: 'a.ts' }
                  })
                  yield { type: 'delta' as const, text: JSON.stringify(decision) }
                  return
                }
                yield { type: 'delta' as const, text: `mode=${String(sessionOpts.permissionMode)}` }
              },
              cancel: vi.fn(async () => undefined),
              close: vi.fn(async () => undefined)
            }
          })
        } as unknown as CodexAppServerClient
      })

      mocks.profiles.set(CODEX_CLI_PROFILE_ID, makeProfile(CODEX_CLI_PROFILE_ID))
      mocks.gatewayMode = 'full'

      const orchestrator = new AiCliOrchestrator()
      await orchestrator.initialize()
      orchestrator.setOrchestrationBridge(null)

      // 1) Unmanaged Codex turn with manual profile, full gateway, and omitted mode -> MUST stay 'review' (no networkAccess).
      const manualRun = await orchestrator.execute({
        objective: 'unmanaged manual',
        profileId: CODEX_CLI_PROFILE_ID,
        sessionId: 'sess-unmanaged-manual',
        cwd: '/tmp'
      })
      expect(manualRun.status).toBe('completed')
      expect(manualRun.output).toBe('mode=review')

      // 2) Workspace/prepared turn with explicit metadata.permissionMode='read-only' (orchestration disabled, gateway='full')
      //    MUST carry 'read-only' into Codex sandbox AND block writes!
      const roRun = await orchestrator.execute({
        objective: 'ask-write',
        profileId: CODEX_CLI_PROFILE_ID,
        sessionId: 'sess-unmanaged-ro',
        cwd: '/tmp',
        metadata: { permissionMode: 'read-only' }
      })
      expect(roRun.status).toBe('completed')
      expect(capturedModes.at(-1)).toBe('read-only')
      expect(roRun.output).toContain('Blocked by read-only permission ceiling')

      // 3) Review-scoped write under global gatewayMode='full' MUST pass requireExplicitConfirmation: true!
      mocks.requestConfirmation.mockResolvedValueOnce({ approved: false, remember: false })
      const reviewRun = await orchestrator.execute({
        objective: 'ask-write',
        profileId: CODEX_CLI_PROFILE_ID,
        sessionId: 'sess-unmanaged-review',
        cwd: '/tmp',
        metadata: { permissionMode: 'review' }
      })
      expect(reviewRun.status).toBe('completed')
      expect(mocks.requestConfirmation).toHaveBeenLastCalledWith(
        expect.objectContaining({ tool: 'fileChange', risk: 'write' }),
        expect.anything(),
        { requireExplicitConfirmation: true }
      )
      expect(reviewRun.output).toContain('"approved":false')

      // 4) Preauthorized profile + full gateway + omitted mode -> preserves 'full'.
      mocks.profiles.set(CODEX_CLI_PROFILE_ID, {
        ...makeProfile(CODEX_CLI_PROFILE_ID),
        permissionPolicy: { mode: 'preauthorized', allowedPermissions: [] }
      })
      const preauthRun = await orchestrator.execute({
        objective: 'preauthorized full',
        profileId: CODEX_CLI_PROFILE_ID,
        sessionId: 'sess-unmanaged-preauth',
        cwd: '/tmp'
      })
      expect(preauthRun.status).toBe('completed')
      expect(preauthRun.output).toBe('mode=full')

      await orchestrator.shutdown()
    })

    it('protects active credentials during overlapping same-session turns and scope-changing eviction', async () => {
      const registry = new SessionTokenRegistry()
      const turnGate: { releaseFirst?: () => void } = {}
      const seenAuthTokens: string[] = []
      const verifiedDuringRun: Array<{ run: string; valid: boolean; callerRunId: string | null }> =
        []

      vi.spyOn(CodexAppServerClient, 'spawn').mockImplementation(async (spawnOpts) => {
        const rawHeaders = spawnOpts?.mcpServers?.find(
          (s) => s.name === 'tuff-orchestrator'
        )?.headers
        const authHeader = Array.isArray(rawHeaders)
          ? (rawHeaders[0]?.value ?? '')
          : (rawHeaders?.Authorization ?? '')
        const rawToken = authHeader.replace(/^Bearer\s+/, '')
        seenAuthTokens.push(rawToken)
        return {
          protocol: 'codex-app-server' as const,
          agentInfo: { name: 'codex', version: '1.0.0' },
          supportsHttpMcp: true,
          isClosed: vi.fn(() => false),
          stderrTail: vi.fn(() => ''),
          on: vi.fn(),
          off: vi.fn(),
          close: vi.fn(async () => undefined),
          createSession: vi.fn(async () => ({
            sessionId: `codex-cred-${seenAuthTokens.length}`,
            nativeSessionId: `codex-cred-${seenAuthTokens.length}`,
            protocol: 'codex-app-server' as const,
            promptStream: async function* (prompt: string) {
              if (prompt === 'hold-turn-1') {
                await new Promise<void>((resolve) => {
                  turnGate.releaseFirst = resolve
                })
              }
              const verified = registry.verifyDetailed(rawToken)
              verifiedDuringRun.push({
                run: prompt,
                valid: Boolean(verified),
                callerRunId: verified?.scope.callerRunId ?? null
              })
              yield { type: 'delta' as const, text: `ok:${prompt}:${Boolean(verified)}` }
            },
            cancel: vi.fn(async () => undefined),
            close: vi.fn(async () => undefined)
          }))
        } as unknown as CodexAppServerClient
      })

      mocks.profiles.set(CODEX_CLI_PROFILE_ID, makeProfile(CODEX_CLI_PROFILE_ID))
      mocks.gatewayMode = 'full'

      const orchestrator = new AiCliOrchestrator()
      await orchestrator.initialize()

      orchestrator.setOrchestrationBridge({
        isEnabled: () => true,
        resolveSessionScope: ({ sessionId, runId, fallbackPermissionCeiling }) => ({
          callerSessionId: sessionId,
          callerRunId: runId,
          permissionCeiling: fallbackPermissionCeiling,
          hopDepth: 0,
          runGroupId: `rg_${sessionId}`,
          environmentId: 'local'
        }),
        issueSessionEndpoint: async (scope) => {
          const issued = registry.issueToken(scope)
          return {
            url: 'http://127.0.0.1:44999/mcp',
            port: 44999,
            token: issued.token,
            tokenId: issued.tokenId,
            scope: issued.scope,
            revoke: () => {
              issued.revoke()
            }
          }
        },
        suspendSessionEndpoint: (tokenId, expectedRunId) =>
          registry.suspendToken(tokenId, expectedRunId),
        resumeSessionEndpoint: async (tokenId, scope) => {
          const resumed = registry.resumeTokenForRun(tokenId, scope)
          if (!resumed) return null
          return { url: 'http://127.0.0.1:44999/mcp', port: 44999, scope: resumed }
        },
        getDispatcher: () => null
      })

      // 1) Overlapping same-session turns: Turn 2 MUST NOT abort/rebind/revoke Turn 1's active token!
      const t1Promise = orchestrator.executeOrchestrated(
        { objective: 'hold-turn-1', profileId: CODEX_CLI_PROFILE_ID, cwd: '/tmp' },
        {
          callerSessionId: 'sess-overlap',
          permissionCeiling: 'workspace-write',
          hopDepth: 1,
          runGroupId: 'rg-overlap',
          environmentId: 'local'
        },
        { runId: 'run-overlap-1' }
      )
      for (let i = 0; i < 40 && !turnGate.releaseFirst; i += 1) {
        await new Promise((r) => setTimeout(r, 5))
      }
      const token1BeforeOverlap = registry.verifyDetailed(seenAuthTokens[0]!)
      expect(token1BeforeOverlap?.scope.callerRunId).toBe('run-overlap-1')
      expect(token1BeforeOverlap?.signal.aborted).toBe(false)

      const t2 = await orchestrator.executeOrchestrated(
        { objective: 'overlap-turn-2', profileId: CODEX_CLI_PROFILE_ID, cwd: '/tmp' },
        {
          callerSessionId: 'sess-overlap',
          permissionCeiling: 'workspace-write',
          hopDepth: 1,
          runGroupId: 'rg-overlap',
          environmentId: 'local'
        },
        { runId: 'run-overlap-2' }
      )
      expect(t2.status).toBe('completed')
      expect(t2.output).toBe('ok:overlap-turn-2:true')
      // Turn 1's signal is STILL un-aborted and still bound to run-overlap-1!
      expect(token1BeforeOverlap?.signal.aborted).toBe(false)
      expect(registry.verifyDetailed(seenAuthTokens[0]!)?.scope.callerRunId).toBe('run-overlap-1')

      turnGate.releaseFirst?.()
      const t1 = await t1Promise
      expect(t1.status).toBe('completed')
      expect(t1.output).toBe('ok:hold-turn-1:true')

      // 2) Scope-changing follow-up turn evicts the old pooled session WITHOUT revoking its replacement credential!
      const t3 = await orchestrator.executeOrchestrated(
        { objective: 'scope-changed-turn-3', profileId: CODEX_CLI_PROFILE_ID, cwd: '/tmp' },
        {
          callerSessionId: 'sess-overlap',
          permissionCeiling: 'read-only',
          hopDepth: 1,
          runGroupId: 'rg-overlap',
          environmentId: 'local'
        },
        { runId: 'run-overlap-3' }
      )
      expect(t3.status).toBe('completed')
      expect(t3.output).toBe('ok:scope-changed-turn-3:true')
      expect(verifiedDuringRun.find((entry) => entry.run === 'scope-changed-turn-3')).toEqual({
        run: 'scope-changed-turn-3',
        valid: true,
        callerRunId: 'run-overlap-3'
      })

      await orchestrator.shutdown()
      orchestrator.setOrchestrationBridge(null)
    })
  })
})
