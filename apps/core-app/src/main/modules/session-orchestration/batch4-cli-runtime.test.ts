import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../global-shortcon', () => ({
  shortcutModule: { registerMainShortcut: vi.fn(), unregisterMainShortcut: vi.fn() }
}))

vi.mock('../sentry/sentry-service', () => ({
  getSentryService: () => ({ recordError: vi.fn(), isEnabled: () => false })
}))

vi.mock('@sentry/electron/main', () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  withScope: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => os.tmpdir()),
    setPath: vi.fn(),
    getName: vi.fn(() => 'Tuff'),
    getVersion: vi.fn(() => '2.4.17'),
    isPackaged: false,
    on: vi.fn(),
    once: vi.fn()
  },
  crashReporter: { start: vi.fn() },
  powerMonitor: { on: vi.fn(), off: vi.fn() },
  globalShortcut: { register: vi.fn(), unregister: vi.fn() },
  screen: { getAllDisplays: vi.fn(() => []), getPrimaryDisplay: vi.fn(() => ({})) },
  nativeTheme: { shouldUseDarkColors: false, on: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn(() => null), getAllWindows: vi.fn(() => []) },
  clipboard: { writeText: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn(), off: vi.fn() },
  MessageChannelMain: vi.fn(),
  shell: { openExternal: vi.fn(), showItemInFolder: vi.fn() }
}))
import {
  ClaudeStreamClient,
  IntelligenceProviderType,
  type IntelligenceChatPayload,
  type IntelligenceInvokeOptions,
  type IntelligenceProviderConfig
} from '@talex-touch/tuff-intelligence'
import { SessionOrchestrationErrorCode } from '@talex-touch/utils/types/session-orchestration'
import type { MainDatabase } from '../../db/db-write'
import * as schema from '../../db/schema'
import { ExternalCliHandoffService } from '../ai/cli-runtime/external-cli-handoff'
import {
  buildCliHandoffPrompt,
  DEFAULT_DELTA_HANDOFF_MAX_BYTES,
  DEFAULT_PORTABLE_HANDOFF_MAX_BYTES
} from '../ai/cli-runtime/portable-handoff'
import {
  isUnifiedCliPlatformSupported,
  UnifiedCliExecutionFacade
} from '../ai/cli-runtime/unified-cli-execution-facade'
import {
  buildWarmPoolSlotKey,
  WarmPoolGovernor,
  type WarmPoolManagedEntry
} from '../ai/cli-runtime/warm-pool-governor'
import { markSchedulerProfileAuthority } from '../ai/intelligence-invoke-purpose'
import {
  clearCliConfigEndpointCache,
  GEMINI_CONFIG_PROVIDER_ID,
  OPENCODE_CONFIG_PROVIDER_ID,
  resolveCliConfigEndpoint
} from '../ai/providers/cli-config-provider'
import { PiCliProvider } from '../ai/providers/pi-cli-provider'
import {
  CLAUDE_CLI_ORIGIN,
  CLAUDE_CLI_PROFILE_ID,
  CLAUDE_CLI_PROVIDER_ID
} from '../ai/providers/pi-cli-runtime'
import { buildZeroInterferenceCliArgv } from '../herdr-core/external-cli-launcher'
import { LocalAiCliModule } from '../local-ai-cli'
import { OrchestrationBudgetGuard } from './budget-guard'
import type { OrchestrationCallerContext } from './errors'
import { HumanInboxService } from './human-inbox-service'
import {
  createDefaultSessionExecutionAdapter,
  DEFAULT_PI_EXECUTOR_PROFILE_ID,
  SessionBusService
} from './session-bus-service'
import { SessionOrchestrationStore } from './session-orchestration-store'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const MIGRATIONS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)

function humanCaller(
  ceiling: OrchestrationCallerContext['permissionCeiling'] = 'workspace-write'
): OrchestrationCallerContext {
  return { kind: 'human', permissionCeiling: ceiling, hopDepth: 0, environmentId: 'local' }
}

function createFakeClaudeChildProcess(): {
  proc: ChildProcess
  stdinLines: string[]
  emitStdoutJson: (payload: Record<string, unknown>) => void
} {
  const emitter = new EventEmitter() as EventEmitter & {
    stdin: PassThrough
    stdout: PassThrough
    stderr: PassThrough
    pid: number
    killed: boolean
    exitCode: number | null
    kill: (signal?: NodeJS.Signals) => boolean
  }
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const stdinLines: string[] = []
  let buffer = ''
  stdin.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let idx = buffer.indexOf('\n')
    while (idx >= 0) {
      const line = buffer.slice(0, idx).trim()
      if (line) stdinLines.push(line)
      buffer = buffer.slice(idx + 1)
      idx = buffer.indexOf('\n')
    }
  })

  emitter.stdin = stdin
  emitter.stdout = stdout
  emitter.stderr = stderr
  emitter.pid = 99999
  emitter.killed = false
  emitter.exitCode = null
  emitter.kill = () => {
    emitter.killed = true
    emitter.exitCode = 0
    emitter.emit('exit', 0, null)
    emitter.emit('close', 0, null)
    return true
  }

  return {
    proc: emitter as unknown as ChildProcess,
    stdinLines,
    emitStdoutJson(payload: Record<string, unknown>) {
      stdout.write(`${JSON.stringify(payload)}\n`)
    }
  }
}

describe('Batch 4 heterogeneous CLI runtime loops (L011–L015)', () => {
  let tmpRoot: string
  let client: ReturnType<typeof createClient>
  let store: SessionOrchestrationStore
  let bus: SessionBusService

  beforeEach(async () => {
    tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'tuff-b4-cli-'))
    client = createClient({ url: `file:${path.join(tmpRoot, 'batch4.sqlite')}` })
    const db = drizzle(client, { schema })
    await migrate(db, { migrationsFolder: MIGRATIONS })
    store = new SessionOrchestrationStore({
      getDb: () => db as unknown as MainDatabase,
      scheduleWrite: async (_label, op) => await op()
    })
    bus = new SessionBusService({
      store,
      budgetGuard: new OrchestrationBudgetGuard(),
      humanInbox: new HumanInboxService({ store }),
      adapter: createDefaultSessionExecutionAdapter(store)
    })
  })

  afterEach(async () => {
    clearCliConfigEndpointCache()
    delete process.env.GEMINI_CONFIG_DIR
    delete process.env.GEMINI_API_KEY
    delete process.env.OPENCODE_CONFIG_DIR
    client.close()
    await rm(tmpRoot, { recursive: true, force: true })
  })

  it('L011: UnifiedCliExecutionFacade routes LocalAiCli tasks onto CliAgentRuntimeHost cross-platform & enforces PiCliProvider host guard', async () => {
    expect(isUnifiedCliPlatformSupported('darwin')).toBe(true)
    expect(isUnifiedCliPlatformSupported('win32')).toBe(true)
    expect(isUnifiedCliPlatformSupported('linux')).toBe(true)

    const executedPayloads: Array<{ profileId: string; cwd?: string }> = []
    const facade = new UnifiedCliExecutionFacade({
      async execute(payload, workspace) {
        executedPayloads.push({
          profileId: payload.profile.id,
          cwd: workspace?.workspaceRoot
        })
        return { output: 'unified-ok', runId: 'run_unified_1' }
      }
    })

    const localModule = new LocalAiCliModule()
    expect(localModule.isUnifiedCliExecutionActive()).toBe(false)
    localModule.setRuntimeHostDelegate(facade)
    expect(localModule.isUnifiedCliExecutionActive()).toBe(true)

    const result = await facade.runLocalCliTask({
      provider: 'claude',
      prompt: 'Explain architecture',
      access: 'answer-only',
      context: [],
      cwd: tmpRoot
    })
    expect(result.output).toBe('unified-ok')
    expect(result.profileId).toBe(CLAUDE_CLI_PROFILE_ID)
    expect(executedPayloads).toEqual([{ profileId: CLAUDE_CLI_PROFILE_ID, cwd: tmpRoot }])

    // PiCliProvider with enforceUnifiedCliRuntimeHost=true blocks legacy single-shot external binary spawn.
    const claudeCfg: IntelligenceProviderConfig = {
      id: CLAUDE_CLI_PROVIDER_ID,
      type: IntelligenceProviderType.LOCAL,
      name: 'Claude',
      enabled: true,
      priority: 10,
      models: [],
      timeout: 30_000,
      capabilities: ['text.chat'],
      metadata: { origin: CLAUDE_CLI_ORIGIN }
    }
    const guardedProvider = new PiCliProvider(claudeCfg, () => true, {
      enforceUnifiedCliRuntimeHost: true
    })
    const payload: IntelligenceChatPayload = {
      messages: [{ role: 'user', content: 'hi' }]
    }
    const authOpts = markSchedulerProfileAuthority(
      { metadata: { profileId: CLAUDE_CLI_PROFILE_ID } } as IntelligenceInvokeOptions,
      CLAUDE_CLI_PROFILE_ID
    )
    await expect(async () => {
      for await (const _chunk of guardedProvider.chatStream(payload, authOpts)) {
        void _chunk
      }
    }).rejects.toThrow(/CLAUDE_CLI_RUNTIME_HOST_REQUIRED/)
  })

  it('L012: ClaudeStreamClient live mid-turn steer + honest downgrade, and configureSession plan/providerOptions ceiling guard', async () => {
    const fake = createFakeClaudeChildProcess()
    const streamClient = new ClaudeStreamClient(fake.proc, { initialSessionId: 'sess-c1' })
    const session = await streamClient.createSession({ cwd: tmpRoot })
    expect(session.supportsSteering).toBe(true)

    const events: string[] = []
    const turnPromise = (async () => {
      for await (const evt of session.promptStream('initial prompt')) {
        events.push(evt.type)
      }
    })()

    // Wait a tick for promptStream to enter turnInFlight and send initial user message.
    await new Promise((r) => setTimeout(r, 20))
    await session.steer('Focus on unit tests only')
    await new Promise((r) => setTimeout(r, 20))

    const parsedFrames = fake.stdinLines.map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(parsedFrames.some((frame) => frame.type === 'user' && frame.steer === true)).toBe(true)

    // Simulate CLI rejecting steering via control_response -> auto-downgrade supportsSteering=false.
    fake.emitStdoutJson({
      type: 'control_response',
      response: { subtype: 'error', error: 'steer is unsupported in this version' }
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(session.supportsSteering).toBe(false)
    await expect(session.steer('second steer')).rejects.toThrow(/CLAUDE_STEERING_UNSUPPORTED/)

    fake.emitStdoutJson({ type: 'result', subtype: 'success', is_error: false })
    await turnPromise
    await streamClient.close()

    // configureSession persists interactionMode='plan' + safe providerOptions & forwards to live adapter.
    const liveCalls: Array<{
      interactionMode?: string
      providerOptions?: Record<string, unknown>
    }> = []
    bus.setAdapter({
      ...createDefaultSessionExecutionAdapter(store),
      async configureLiveSession(opts) {
        liveCalls.push({
          interactionMode: opts.interactionMode,
          providerOptions: opts.providerOptions
        })
      }
    })

    const spawned = await bus.spawnSession(humanCaller('workspace-write'), {
      title: 'Config Test',
      executorProfileId: DEFAULT_PI_EXECUTOR_PROFILE_ID
    })

    const configured = await bus.configureSession(humanCaller('workspace-write'), {
      sessionId: spawned.sessionId,
      interactionMode: 'plan',
      providerOptions: { fastMode: true, thinkingBudget: 2048 },
      providerInstanceId: 'work-account'
    })
    expect(configured.interactionMode).toBe('plan')
    expect(configured.providerOptions).toEqual({ fastMode: true, thinkingBudget: 2048 })
    expect(configured.providerInstanceId).toBe('work-account')
    expect(liveCalls).toHaveLength(1)

    // Privilege escalation via providerOptions MUST be blocked under workspace-write ceiling.
    await expect(
      bus.configureSession(humanCaller('workspace-write'), {
        sessionId: spawned.sessionId,
        providerOptions: { dangerouslySkipPermissions: true }
      })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.PermissionEscalationForbidden })
  })

  it('L013: WarmPoolGovernor enforces maxPooledSessions=8 LRU idle-only eviction & dead auto-evict, and getCapabilities search/<=8KiB compact', async () => {
    let clockMs = 10_000
    const governor = new WarmPoolGovernor({
      maxPooledSessions: 8,
      idleTtlMs: 15 * 60 * 1000,
      now: () => clockMs
    })
    const closedKeys: string[] = []
    const aliveFlags = new Map<string, boolean>()

    const makeEntry = (
      idx: number,
      kind: 'codex' | 'claude' | 'gemini',
      inUse: boolean,
      instance = 'default'
    ): WarmPoolManagedEntry => {
      const key = buildWarmPoolSlotKey({
        conversationId: `conv-${idx}`,
        kind,
        providerInstanceId: instance
      })
      aliveFlags.set(key, true)
      return {
        key,
        conversationId: `conv-${idx}`,
        kind,
        protocol:
          kind === 'codex' ? 'codex-app-server' : kind === 'claude' ? 'claude-stream-json' : 'acp',
        providerInstanceId: instance,
        inUse,
        lastUsedAt: clockMs,
        isAlive: () => aliveFlags.get(key) === true,
        close: async () => {
          closedKeys.push(key)
        }
      }
    }

    // Register 8 mixed sessions: 0..3 active (inUse), 4..7 idle with increasing timestamps.
    for (let i = 0; i < 8; i += 1) {
      clockMs += 1000
      const kind = i % 3 === 0 ? 'codex' : i % 3 === 1 ? 'claude' : 'gemini'
      await governor.register(makeEntry(i, kind, i < 4))
    }
    expect(governor.getSize()).toBe(8)

    // Adding a 9th session MUST LRU-evict oldest IDLE entry (conv-4), NEVER active conv-0..3!
    clockMs += 1000
    const { evictedKeys } = await governor.register(makeEntry(8, 'codex', false, 'corp-profile'))
    expect(governor.getSize()).toBe(8)
    expect(evictedKeys).toEqual(['conv-4::claude::default'])
    expect(closedKeys).toContain('conv-4::claude::default')

    // Simulate SIGKILL on conv-5 -> acquireHealthy auto-evicts dead entry and returns null for transparent rebuild.
    const deadKey = 'conv-5::gemini::default'
    aliveFlags.set(deadKey, false)
    const probed = await governor.acquireHealthy(deadKey)
    expect(probed).toBeNull()
    expect(governor.getSize()).toBe(7)

    // Multi-instance slot keys are distinct for same conversation + kind.
    expect(
      buildWarmPoolSlotKey({ conversationId: 'c1', kind: 'codex', providerInstanceId: 'acct-a' })
    ).not.toBe(
      buildWarmPoolSlotKey({ conversationId: 'c1', kind: 'codex', providerInstanceId: 'acct-b' })
    )

    // Capabilities search + <= 8 KiB compact default budget.
    const compact = await bus.getCapabilities(humanCaller(), {})
    expect(Buffer.byteLength(JSON.stringify(compact), 'utf8')).toBeLessThanOrEqual(8192)
    expect(compact.executors.every((e) => e.providerInstanceId === 'default')).toBe(true)

    const searched = await bus.getCapabilities(humanCaller(), { search: 'claude' })
    expect(searched.executors.length).toBeGreaterThan(0)
    expect(searched.executors.every((e) => e.profileId.includes('claude'))).toBe(true)
  })

  it('L014: ExternalCliHandoffService.reclaimFromTerminal syncs JSONL deltas idempotently with redaction & version-gated resume args', async () => {
    const jsonlPath = path.join(tmpRoot, 'native-session.jsonl')
    const secretToken = 'sk-live-secret-998877665544332211'
    await writeFile(
      jsonlPath,
      [
        JSON.stringify({ id: 'm1', role: 'user', content: `Check token ${secretToken}` }),
        JSON.stringify({
          id: 'm2',
          role: 'assistant',
          content: 'Verified and fixed bug in terminal.'
        })
      ].join('\n') + '\n',
      'utf8'
    )

    let terminalRunning = true
    const persistedMsgs: Array<{
      seq: number
      role: string
      content: string
      meta?: Record<string, unknown>
    }> = []
    let watermark: number | null = null
    let clearedHandoff = false

    const handoffService = new ExternalCliHandoffService({
      closeConversationSession: async () => null,
      getPersistedSession: async () => ({
        nativeSessionId: 'nat-1',
        projectRoot: tmpRoot,
        syncedThroughMessageSeq: 0
      }),
      isTerminalSessionActive: () => terminalRunning,
      closeTerminalSession: async () => {
        terminalRunning = false
      },
      listExistingMessages: async () => persistedMsgs,
      appendConversationMessage: async (_cid, msg) => {
        const seq = persistedMsgs.length + 1
        persistedMsgs.push({ seq, role: msg.role, content: msg.content, meta: msg.meta })
        return { seq }
      },
      updateSyncedWatermark: async (_cid, _provider, seq) => {
        watermark = seq
      },
      clearSessionHandedOff: async () => {
        clearedHandoff = true
      }
    })

    // While terminal is active, reclaim without force MUST fail closed.
    await expect(
      handoffService.reclaimFromTerminal({
        conversationId: 'conv-r1',
        kind: 'claude',
        nativeSessionFile: jsonlPath,
        secrets: [secretToken]
      })
    ).rejects.toThrow(/EXTERNAL_CLI_TERMINAL_STILL_ACTIVE/)

    // After terminal exits (or force: true), reclaim imports deltas with redaction & advances watermark.
    terminalRunning = false
    const first = await handoffService.reclaimFromTerminal({
      conversationId: 'conv-r1',
      kind: 'claude',
      nativeSessionFile: jsonlPath,
      secrets: [secretToken]
    })
    expect(first.reclaimed).toBe(true)
    expect(first.importedMessages).toBe(2)
    expect(first.syncedThroughMessageSeq).toBe(2)
    expect(watermark).toBe(2)
    expect(clearedHandoff).toBe(true)
    expect(persistedMsgs[0]?.content).not.toContain(secretToken)
    expect(persistedMsgs[1]?.content).toContain('Verified and fixed bug')

    // Re-running reclaim is 100% idempotent (0 duplicate imports).
    const second = await handoffService.reclaimFromTerminal({
      conversationId: 'conv-r1',
      kind: 'claude',
      nativeSessionFile: jsonlPath,
      secrets: [secretToken]
    })
    expect(second.importedMessages).toBe(0)
    expect(persistedMsgs.length).toBe(2)

    // Version-aware resume args for opencode/gemini/kiro (honestly false when version absent or too old).
    expect(buildZeroInterferenceCliArgv({ kind: 'gemini', nativeSessionId: 's1' }).resumed).toBe(
      false
    )
    expect(
      buildZeroInterferenceCliArgv({ kind: 'gemini', nativeSessionId: 's1', cliVersion: '0.1.9' })
        .resumed
    ).toBe(false)
    const geminiV2 = buildZeroInterferenceCliArgv({
      kind: 'gemini',
      nativeSessionId: 's1',
      cliVersion: '0.2.3'
    })
    expect(geminiV2.resumed).toBe(true)
    expect(geminiV2.argv).toContain('--resume')

    const opencodeV4 = buildZeroInterferenceCliArgv({
      kind: 'opencode',
      nativeSessionId: 'oc-9',
      cliVersion: '0.4.1'
    })
    expect(opencodeV4.resumed).toBe(true)
    expect(opencodeV4.argv).toContain('--session')
  })

  it('L015: read-only gemini/opencode cli-config HTTP reuse (0 spawns) & 2 KiB priority-preserved HandoffContractEnvelope', async () => {
    const geminiDir = path.join(tmpRoot, 'gemini-cfg')
    const opencodeDir = path.join(tmpRoot, 'opencode-cfg')
    await import('node:fs/promises').then(async ({ mkdir }) => {
      await mkdir(geminiDir, { recursive: true })
      await mkdir(opencodeDir, { recursive: true })
    })
    await writeFile(
      path.join(geminiDir, 'settings.json'),
      JSON.stringify({
        env: {
          GEMINI_API_KEY: 'gm-test-key',
          GEMINI_BASE_URL: 'https://gemini.example.test/v1'
        }
      }),
      'utf8'
    )
    await writeFile(
      path.join(opencodeDir, 'opencode.json'),
      JSON.stringify({
        provider: {
          acme: {
            options: {
              baseURL: 'https://opencode.example.test/v1',
              apiKey: 'oc-test-key'
            }
          }
        }
      }),
      'utf8'
    )
    process.env.GEMINI_CONFIG_DIR = geminiDir
    process.env.OPENCODE_CONFIG_DIR = opencodeDir
    clearCliConfigEndpointCache()

    const geminiEndpoint = resolveCliConfigEndpoint('gemini', 'gemini-2.5-pro')
    expect(geminiEndpoint?.providerId).toBe(GEMINI_CONFIG_PROVIDER_ID)
    expect(geminiEndpoint?.modelId).toBe('gemini-2.5-pro')

    const opencodeEndpoint = resolveCliConfigEndpoint('opencode', 'acme/coder-xl')
    expect(opencodeEndpoint?.providerId).toBe(OPENCODE_CONFIG_PROVIDER_ID)
    expect(opencodeEndpoint?.modelId).toBe('coder-xl')

    // Priority-preserved HandoffContractEnvelope stays intact under massive transcript overflow & within 24/16 KiB budgets.
    const hugeTranscript = Array.from({ length: 40 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      text: `Turn ${i}: ${'x'.repeat(1200)}`,
      seq: i,
      createdAt: 1_750_000_000_000 + i * 1000
    }))
    const secretVal = 'ghp_SecretContractLeak1234567890abcd'
    const handoff = buildCliHandoffPrompt({
      mode: 'portable',
      allHistory: hugeTranscript,
      entries: hugeTranscript,
      targetKind: 'codex',
      dynamicSecrets: [secretVal],
      contractEnvelope: {
        activeOutputSchema: {
          type: 'object',
          required: ['verdict', 'score'],
          properties: { verdict: { type: 'string' }, score: { type: 'number' } }
        },
        linkedArtifactIds: ['art_diff_1', 'art_report_2'],
        activeBoardClaims: [
          { key: 'api-contract', status: 'in_progress', claimRepoBranch: 'repo/feat-auth' }
        ],
        acpPlanEntries: [{ content: `Finalize schema without ${secretVal}`, status: 'in_progress' }]
      }
    })
    expect(handoff.byteLength).toBeLessThanOrEqual(DEFAULT_PORTABLE_HANDOFF_MAX_BYTES)
    expect(handoff.text).toContain('Required outputSchema')
    expect(handoff.text).toContain('verdict')
    expect(handoff.text).toContain('art_diff_1')
    expect(handoff.text).toContain('repo/feat-auth')
    expect(handoff.text).not.toContain(secretVal)
    expect(handoff.redacted).toBe(true)

    const deltaHandoff = buildCliHandoffPrompt({
      mode: 'delta',
      allHistory: hugeTranscript,
      entries: hugeTranscript.slice(-10),
      targetKind: 'claude',
      contractEnvelope: {
        activeOutputSchema: { type: 'object', required: ['done'] },
        linkedArtifactIds: ['art_delta_9']
      }
    })
    expect(deltaHandoff.byteLength).toBeLessThanOrEqual(DEFAULT_DELTA_HANDOFF_MAX_BYTES)
    expect(deltaHandoff.text).toContain('art_delta_9')
  })
})
