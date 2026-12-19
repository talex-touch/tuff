import type { Client } from '@libsql/client'
import type {
  ConversationWorkspaceState,
  WorkspaceMessageUpdate
} from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type {
  AiAgentProfile,
  AiOrchestratorExecuteRequest,
  AiOrchestratorRunRecord
} from '@talex-touch/utils/types/ai-orchestrator'
import type { MainDatabase } from '../../db/db-write'
import type { SessionTokenScope } from '../mcp-host/session-token-registry'
import type { PiWorkspaceAuthority } from '../ai/pi-agent-runtime-host'
import { execFile as execFileCallback } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '../../db/schema'

const execFileAsync = promisify(execFileCallback)

const hoisted = vi.hoisted(() => ({
  directory: ''
}))

interface CapturedWorkspaceCall {
  request: AiOrchestratorExecuteRequest
  workspace: PiWorkspaceAuthority
  options?: {
    runId?: string
    orchestrationScope?: Omit<SessionTokenScope, 'callerRunId'>
  }
}

let db: MainDatabase
let client: Client
let tmpDir: string
let repoDir: string
let scheduledWrites: Promise<void> = Promise.resolve()
let executeWorkspaceHandler: (call: CapturedWorkspaceCall) => Promise<AiOrchestratorRunRecord>
let cancelRunHandler: ((runId: string) => void) | null = null

vi.mock('../database', () => ({ databaseModule: { getDb: () => db, getClient: () => client } }))
vi.mock('../../db/db-write', () => ({
  scheduleDbWrite: (_name: string, task: () => Promise<unknown>) => {
    const result = scheduledWrites.then(task)
    scheduledWrites = result.then(
      () => {},
      () => {}
    )
    return result
  }
}))
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    isReady: () => true,
    getPath: () => hoisted.directory || tmpdir(),
    getAppPath: () => process.cwd(),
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
  utilityProcess: {},
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../sentry/sentry-service', () => ({
  SentryServiceModule: class {},
  getSentryService: () => ({
    isTelemetryEnabled: () => false,
    isEnabled: () => false,
    queueNexusTelemetry: () => {}
  }),
  setSentryServiceInstance: () => {}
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
vi.mock('../ai/agents', () => ({ agentManager: {}, toolRegistry: {} }))
vi.mock('../ai/intelligence-mcp-registry', () => ({ intelligenceMcpRegistry: {} }))
vi.mock('../ai/intelligence-config', () => ({ ensureIntelligenceConfigLoaded: () => {} }))
vi.mock('../ai/intelligence-provider-model-options', () => ({
  getProviderModelOptions: () => [
    { providerId: 'provider-chat', available: true, models: ['chat-model'] },
    { providerId: 'codex-cli', available: true, models: ['gpt-5.4'] }
  ]
}))
vi.mock('../ai/home-conversation-injection', () => ({
  applyHomeConversationInjection: async (payload: unknown) => payload
}))
vi.mock('../ai/intelligence-context-execution', () => ({
  intelligenceContextExecutionService: {
    prepareWorkspaceTurn: async (
      payload: unknown,
      options: unknown,
      meta: { conversationId: string; turnId: string }
    ) => ({
      payload,
      options,
      summary: {
        tokenBudget: 8192,
        tokenEstimate: 64,
        sourceTypes: [],
        turnId: meta.turnId
      }
    })
  }
}))
vi.mock('../ai/intelligence-context-hygiene', () => ({
  isContextInputProviderSafe: () => true,
  contextHygieneService: { cleanupWorkspaceConversation: async () => {} }
}))
vi.mock('../local-ai-cli/workspace-root', () => ({
  peekConversationWorkspaceRoot: async () => repoDir || tmpDir,
  resolveConversationWorkspaceRoot: async () => repoDir || tmpDir
}))
vi.mock('../local-ai-cli/session-store', () => ({
  getLocalAiCliSessionForConversation: async () => null
}))
vi.mock('../tool-gateway', () => ({
  toolGatewayModule: {
    getGatewayState: () => ({ mode: 'full' }),
    getRuntimeConfig: () => ({ token: 'gw-test-token' }),
    registerConfirmationObserver: () => () => undefined
  }
}))
vi.mock('../ai/ai-cli-orchestrator', () => ({
  aiCliOrchestrator: {
    executeWorkspace: (
      request: AiOrchestratorExecuteRequest,
      workspace: PiWorkspaceAuthority,
      options?: {
        runId?: string
        orchestrationScope?: Omit<SessionTokenScope, 'callerRunId'>
      }
    ) => executeWorkspaceHandler({ request, workspace, options }),
    syncRunSteers: () => false,
    appendRunSteer: () => false,
    cancel: (runId: string) => {
      cancelRunHandler?.(runId)
      return true
    },
    cancelPersistedRun: async (runId: string) => {
      cancelRunHandler?.(runId)
      return true
    },
    getRun: async () => null,
    subscribeExternalCliState: () => () => undefined,
    getExternalCliState: () => null,
    closeExternalCliSession: async () => undefined
  }
}))

import { GitWorktreeManager } from '../ai/worktree'
import { getConversation } from '../conversation/conversation-store'
import { ConversationWorkspaceRunner } from '../conversation/workspace-runner'
import { McpHostModule } from '../mcp-host'
import { SessionOrchestrationModule } from './index'
import {
  wireSessionOrchestrationRuntime,
  type WiredSessionOrchestrationRuntime
} from './orchestration-wiring'

const CANONICAL_WORKSPACE_STATUSES = new Set([
  'idle',
  'running',
  'pending_approval',
  'interrupted',
  'failed',
  'cancelled'
])

async function initTempGitRepo(baseDir: string): Promise<string> {
  const dir = join(baseDir, 'repo')
  await execFileAsync('git', ['init', '-b', 'main', dir])
  await execFileAsync('git', ['-C', dir, 'config', 'user.email', 'test@tuff.local'])
  await execFileAsync('git', ['-C', dir, 'config', 'user.name', 'Tuff Test'])
  await execFileAsync('git', ['-C', dir, 'config', 'commit.gpgsign', 'false'])
  await writeFile(join(dir, 'README.md'), '# test repo\n', 'utf8')
  await execFileAsync('git', ['-C', dir, 'add', '.'])
  await execFileAsync('git', ['-C', dir, 'commit', '--no-gpg-sign', '-m', 'init'])
  return await realpath(dir)
}

async function seedProfilesAndProject(): Promise<void> {
  const now = Date.now()
  const profiles: Array<typeof schema.aiAgentProfiles.$inferInsert> = [
    {
      id: 'default-pi',
      name: 'Default Pi',
      runtimeProvider: 'pi-core',
      description: 'Built-in Pi agent',
      systemPrompt: 'Default Pi prompt',
      allowedToolIds: JSON.stringify(['file.read']),
      modelPreference: JSON.stringify([]),
      permissionPolicy: JSON.stringify({
        mode: 'preauthorized',
        allowedPermissions: ['read', 'write']
      }),
      timeoutMs: 60_000,
      enabled: true,
      createdAt: now,
      updatedAt: now
    },
    {
      id: 'profile:cli:codex',
      name: 'Codex CLI',
      runtimeProvider: 'cli-codex-app-server',
      description: 'Codex CLI executor',
      systemPrompt: '',
      allowedToolIds: JSON.stringify([]),
      modelPreference: JSON.stringify([]),
      permissionPolicy: JSON.stringify({
        mode: 'preauthorized',
        allowedPermissions: ['read', 'write']
      }),
      timeoutMs: 60_000,
      enabled: true,
      createdAt: now,
      updatedAt: now
    }
  ]
  for (const profile of profiles) {
    await db.insert(schema.aiAgentProfiles).values(profile)
  }
  await db.insert(schema.projects).values({
    id: 'proj-loop',
    name: 'Loop Project',
    rootPath: repoDir,
    archived: false,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now
  })
}

describe('SessionOrchestration + ConversationWorkspaceRunner unified product loop (Batch 2)', () => {
  let runner: ConversationWorkspaceRunner | null = null
  let sessionOrchestration: SessionOrchestrationModule | null = null
  let mcpHost: McpHostModule | null = null
  let wired: WiredSessionOrchestrationRuntime | null = null
  let worktreeManager: GitWorktreeManager | null = null

  beforeEach(async () => {
    scheduledWrites = Promise.resolve()
    tmpDir = await mkdtemp(join(tmpdir(), 'tuff-orch-ws-loop-'))
    hoisted.directory = tmpDir
    repoDir = await initTempGitRepo(tmpDir)

    client = createClient({ url: `file:${join(tmpDir, 'test.db')}` })
    db = drizzle(client, { schema }) as unknown as MainDatabase
    const migrationsFolder = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../../../resources/db/migrations'
    )
    await migrate(db as never, { migrationsFolder })
    await seedProfilesAndProject()
  })

  afterEach(async () => {
    try {
      wired?.dispose()
      wired = null
      await runner?.close()
      runner = null
    } finally {
      cancelRunHandler = null
    }
    await sessionOrchestration?.onDestroy()
    sessionOrchestration = null
    await mcpHost?.onDestroy()
    mcpHost = null
    if (worktreeManager) {
      await worktreeManager.disposeAll().catch(() => undefined)
      worktreeManager = null
    }
    client?.close()
    await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
  })

  it('routes delegated workers (with worktree + model override) and parent reactive continuation wakeup through ConversationWorkspaceRunner', async () => {
    const changedStates: ConversationWorkspaceState[] = []
    const messageUpdates: WorkspaceMessageUpdate[] = []
    const capturedCalls: CapturedWorkspaceCall[] = []

    runner = new ConversationWorkspaceRunner({
      onChanged: (state) => changedStates.push(state),
      onMessageUpdate: (update) => messageUpdates.push(update),
      autoResumeOnStartup: false
    })
    sessionOrchestration = new SessionOrchestrationModule({
      storeOptions: {
        getDb: () => db,
        scheduleWrite: async (_label, op) => await op()
      },
      artifactBaseDir: join(tmpDir, 'artifacts'),
      isEnabled: () => true,
      autoWire: false
    })
    mcpHost = new McpHostModule({
      internalPort: 0,
      isSessionOrchestrationEnabled: () => true
    })
    worktreeManager = new GitWorktreeManager({
      baseDir: join(tmpDir, 'worktrees')
    })

    const profilesList: AiAgentProfile[] = [
      {
        id: 'default-pi',
        name: 'Default Pi',
        runtimeProvider: 'pi-core',
        description: 'Built-in Pi',
        allowedToolIds: ['file.read'],
        enabledSkillIds: [],
        modelPreference: [],
        permissionPolicy: { mode: 'preauthorized', allowedPermissions: ['read', 'write'] },
        timeoutMs: 60_000,
        enabled: true,
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: 'profile:cli:codex',
        name: 'Codex CLI',
        runtimeProvider: 'cli-codex-app-server',
        description: 'Codex CLI',
        allowedToolIds: [],
        enabledSkillIds: [],
        modelPreference: [],
        permissionPolicy: { mode: 'preauthorized', allowedPermissions: ['read', 'write'] },
        timeoutMs: 60_000,
        enabled: true,
        createdAt: 1,
        updatedAt: 1
      }
    ]

    wired = wireSessionOrchestrationRuntime({
      sessionOrchestration,
      mcpHost,
      aiOrchestrator: {
        executeOrchestrated: async () => {
          throw new Error(
            'Legacy executeOrchestrated should not be called when workspaceRunner is wired'
          )
        },
        syncRunSteers: () => false,
        appendRunSteer: () => false,
        cancelRun: async () => true,
        listProfiles: async () => profilesList,
        setOrchestrationBridge: () => undefined
      },
      toolGateway: {
        registerConfirmationObserver: () => () => undefined,
        getRuntimeConfig: () =>
          ({ token: 'gw-test-token', enabled: true, port: 0, url: '' }) as never
      },
      worktreeManager,
      workspaceRunner: runner,
      getDb: () => db
    })

    const parentSessionId = 'conv-lead-home'
    const runGroupId = `rg_${parentSessionId}`
    await sessionOrchestration.store.ensureSessionRecord({
      sessionId: parentSessionId,
      title: 'Lead Home Chat',
      projectId: 'proj-loop',
      role: 'lead',
      rootRunGroupId: runGroupId,
      executorProfileId: 'default-pi',
      executorKind: 'pi-core',
      permissionCeiling: 'workspace-write',
      state: 'idle'
    })

    let delegatedTaskIds: string[] = []
    let workerBWorktreePath: string | null = null
    let workerBLeaseRunId: string | null = null
    const leadDelegated = Promise.withResolvers<void>()
    const parentWakeupCompleted = Promise.withResolvers<void>()

    executeWorkspaceHandler = async (call) => {
      capturedCalls.push(call)
      await call.workspace.assertAuthority()
      const runId = call.options?.runId ?? `run-${capturedCalls.length}`
      const now = Date.now()
      await call.workspace.onRunCreated?.({
        id: runId,
        profileId: call.request.profileId,
        updatedAt: now
      } as never)

      // Check every conversation_workspaces row status is strictly canonical even mid-turn!
      const allWsRows = await db.select().from(schema.conversationWorkspaces)
      for (const row of allWsRows) {
        expect(CANONICAL_WORKSPACE_STATUSES.has(row.status)).toBe(true)
      }

      const dispatchKind = (call.request.metadata as Record<string, unknown> | undefined)
        ?.dispatchKind

      let output = ''
      if (
        call.workspace.conversationId === parentSessionId &&
        dispatchKind !== 'continuation_wakeup'
      ) {
        // Lead initial turn: delegates 2 parallel workers with awaitsParent: true via dispatcher!
        const callerScope: SessionTokenScope = {
          callerSessionId: parentSessionId,
          callerRunId: runId,
          permissionCeiling: 'workspace-write',
          hopDepth: 0,
          runGroupId,
          environmentId: 'local'
        }
        const signal = new AbortController().signal
        const taskA = await wired!.dispatcher.delegateTask(
          callerScope,
          {
            objective: 'Audit backend API routes',
            executorProfileId: 'default-pi'
          },
          signal
        )
        const taskB = await wired!.dispatcher.delegateTask(
          callerScope,
          {
            objective: 'Refactor CLI pool in isolated worktree',
            executorProfileId: 'profile:cli:codex',
            model: 'gpt-5.4',
            worktree: { slug: 'worker-b' }
          },
          signal
        )
        delegatedTaskIds = [taskA.taskId, taskB.taskId]
        const sessionB = taskB.childSessionId
          ? await sessionOrchestration!.store.getSessionRecord(taskB.childSessionId)
          : null
        const leaseB = sessionB?.worktreeId ? worktreeManager!.getLease(sessionB.worktreeId) : null
        workerBWorktreePath = leaseB?.worktreePath ? await realpath(leaseB.worktreePath) : null
        workerBLeaseRunId = leaseB?.runId ?? null
        leadDelegated.resolve()
        output = 'Delegated two worker tasks; waiting for completion.'
      } else if (
        call.workspace.conversationId === parentSessionId &&
        dispatchKind === 'continuation_wakeup'
      ) {
        output = 'Synthesized final answer: API audit clean and Codex worktree refactor passed.'
      } else if (call.request.profileId === 'profile:cli:codex') {
        await leadDelegated.promise
        output = 'Codex worker finished refactor in worktree.'
      } else {
        await leadDelegated.promise
        output = 'Pi worker finished API audit.'
      }

      await call.workspace.onEvent?.({
        type: 'text',
        runId,
        seq: 1,
        timestamp: now,
        payload: { delta: output }
      } as never)

      const record: AiOrchestratorRunRecord = {
        id: runId,
        sessionId: call.workspace.conversationId,
        objective: call.request.objective,
        profileId: call.request.profileId ?? 'default-pi',
        runtimeProvider:
          call.request.profileId === 'profile:cli:codex' ? 'cli-codex-app-server' : 'pi-core',
        cwd: call.request.cwd ?? repoDir,
        status: 'completed',
        output,
        createdAt: now,
        updatedAt: now,
        completedAt: now
      }
      await call.workspace.onRunResult?.(record)

      if (
        call.workspace.conversationId === parentSessionId &&
        dispatchKind === 'continuation_wakeup'
      ) {
        parentWakeupCompleted.resolve()
      }
      return record
    }

    // Kick off the Lead turn just like the Home chat UI does!
    await runner.submit({
      id: 'turn-lead-1',
      conversationId: parentSessionId,
      text: 'Audit API and refactor CLI pool in parallel',
      settings: {
        mode: 'agent',
        profileId: 'default-pi'
      }
    })

    // Wait for both workers + parent reactive continuation wakeup to complete cleanly.
    await parentWakeupCompleted.promise
    await wired.waitForIdle()

    // 1. All 4 turns ran through ConversationWorkspaceRunner:
    //    Lead initial -> Worker A (Pi) -> Worker B (Codex+worktree+gpt-5.4) -> Lead continuation wakeup.
    expect(capturedCalls).toHaveLength(4)
    expect(delegatedTaskIds).toHaveLength(2)

    const workerBCall = capturedCalls.find((c) => c.request.profileId === 'profile:cli:codex')
    expect(workerBCall).toBeDefined()
    expect(workerBWorktreePath).toBeTruthy()
    expect(workerBCall?.request.cwd).toBe(workerBWorktreePath)
    expect(workerBCall?.workspace.model).toBe('gpt-5.4')
    expect((workerBCall?.request.metadata as Record<string, unknown>)?.model).toBe('gpt-5.4')
    expect(workerBCall?.options?.orchestrationScope?.hopDepth).toBe(1)
    // Worktree lease runId matches the authoritative task.latestRunId and executed runId identically!
    const taskBRecord = await sessionOrchestration.store.getTask(delegatedTaskIds[1]!)
    expect(workerBLeaseRunId).toBeTruthy()
    expect(workerBLeaseRunId).toBe(taskBRecord?.latestRunId)
    expect(workerBLeaseRunId).toBe(workerBCall?.options?.runId)

    const wakeupCall = capturedCalls.find(
      (c) =>
        c.workspace.conversationId === parentSessionId &&
        (c.request.metadata as Record<string, unknown> | undefined)?.dispatchKind ===
          'continuation_wakeup'
    )
    expect(wakeupCall).toBeDefined()
    expect(wakeupCall?.request.cwd).toBe(repoDir)

    // 2. Both worker conversations and the parent conversation received live Workspace streaming broadcasts!
    const streamedConversations = new Set(messageUpdates.map((u) => u.conversationId))
    expect(streamedConversations.has(parentSessionId)).toBe(true)
    expect(streamedConversations.has(workerBCall!.workspace.conversationId)).toBe(true)
    expect(
      changedStates.some((s) => s.conversationId === workerBCall!.workspace.conversationId)
    ).toBe(true)

    // 3. Parent conversation contains the internal continuation user message (flagged orchestrationInternal: true)
    //    followed by the live-streamed synthesized assistant reply!
    const parentConv = await getConversation(parentSessionId)
    expect(parentConv).not.toBeNull()
    const internalUserMsg = parentConv!.messages.find(
      (m) => m.role === 'user' && m.meta?.orchestrationInternal === true
    )
    expect(internalUserMsg).toBeDefined()
    expect(internalUserMsg?.meta?.orchestrationDispatchKind).toBe('continuation_wakeup')
    expect(internalUserMsg?.content).toContain('[Orchestration Invocation Continuation:')
    expect(internalUserMsg?.content).toContain('Pi worker finished API audit.')
    expect(internalUserMsg?.content).toContain('Codex worker finished refactor in worktree.')

    const finalAssistant = [...parentConv!.messages].reverse().find((m) => m.role === 'assistant')
    expect(finalAssistant?.status).toBe('complete')
    expect(finalAssistant?.content).toBe(
      'Synthesized final answer: API audit clean and Codex worktree refactor passed.'
    )

    // 4. Every conversation_workspaces row stays strictly canonical (no 'working'/'waiting_human'/'completed').
    const finalWsRows = await db.select().from(schema.conversationWorkspaces)
    expect(finalWsRows.length).toBeGreaterThanOrEqual(3)
    for (const row of finalWsRows) {
      expect(CANONICAL_WORKSPACE_STATUSES.has(row.status)).toBe(true)
      expect(row.activeTurnId).toBeNull()
    }
  })

  it('cancels dispatched DAG task on workspace stop, prefers explicit cwd, and discards orphaned orchestrated queue entries on restart', async () => {
    const customCwd = await realpath(tmpDir)
    const workerStarted = Promise.withResolvers<string>()
    const capturedCwds: Array<{ conversationId: string; cwd?: string }> = []

    runner = new ConversationWorkspaceRunner({
      onChanged: () => undefined,
      onMessageUpdate: () => undefined,
      autoResumeOnStartup: false
    })
    sessionOrchestration = new SessionOrchestrationModule({
      storeOptions: {
        getDb: () => db,
        scheduleWrite: async (_label, op) => await op()
      },
      artifactBaseDir: join(tmpDir, 'artifacts-cancel'),
      isEnabled: () => true,
      autoWire: false
    })
    mcpHost = new McpHostModule({
      internalPort: 0,
      isSessionOrchestrationEnabled: () => true
    })
    worktreeManager = new GitWorktreeManager({
      baseDir: join(tmpDir, 'worktrees-cancel')
    })

    const profilesList: AiAgentProfile[] = [
      {
        id: 'default-pi',
        name: 'Default Pi',
        runtimeProvider: 'pi-core',
        description: 'Built-in Pi',
        allowedToolIds: ['file.read'],
        enabledSkillIds: [],
        modelPreference: [],
        permissionPolicy: { mode: 'preauthorized', allowedPermissions: ['read', 'write'] },
        timeoutMs: 60_000,
        enabled: true,
        createdAt: 1,
        updatedAt: 1
      }
    ]

    wired = wireSessionOrchestrationRuntime({
      sessionOrchestration,
      mcpHost,
      aiOrchestrator: {
        executeOrchestrated: async () => {
          throw new Error('Legacy executeOrchestrated should not run')
        },
        syncRunSteers: () => false,
        appendRunSteer: () => false,
        cancelRun: async () => true,
        listProfiles: async () => profilesList,
        setOrchestrationBridge: () => undefined
      },
      toolGateway: {
        registerConfirmationObserver: () => () => undefined,
        getRuntimeConfig: () =>
          ({ token: 'gw-test-token', enabled: true, port: 0, url: '' }) as never
      },
      worktreeManager,
      workspaceRunner: runner,
      requireWorkspaceRunner: true,
      getDb: () => db
    })

    const parentSessionId = 'conv-lead-cancel'
    const runGroupId = `rg_${parentSessionId}`
    await sessionOrchestration.store.ensureSessionRecord({
      sessionId: parentSessionId,
      title: 'Lead Cancel Test',
      projectId: null,
      role: 'lead',
      rootRunGroupId: runGroupId,
      executorProfileId: 'default-pi',
      executorKind: 'pi-core',
      permissionCeiling: 'workspace-write',
      state: 'idle'
    })

    const cancelledRunResolvers = new Map<string, () => void>()
    const alreadyCancelledRunIds = new Set<string>()
    cancelRunHandler = (runId) => {
      alreadyCancelledRunIds.add(runId)
      cancelledRunResolvers.get(runId)?.()
    }

    executeWorkspaceHandler = async (call) => {
      capturedCwds.push({
        conversationId: call.workspace.conversationId,
        cwd: call.request.cwd
      })
      const runId = call.options?.runId ?? 'run-cancel'
      await call.workspace.onRunCreated?.({
        id: runId,
        profileId: call.request.profileId,
        updatedAt: Date.now()
      } as never)
      if (call.workspace.conversationId !== parentSessionId) {
        workerStarted.resolve(call.workspace.conversationId)
        if (!alreadyCancelledRunIds.has(runId)) {
          await new Promise<void>((resolveWait) => {
            cancelledRunResolvers.set(runId, resolveWait)
          })
        }
        const cancelledRecord: AiOrchestratorRunRecord = {
          id: runId,
          sessionId: call.workspace.conversationId,
          objective: call.request.objective,
          profileId: call.request.profileId ?? 'default-pi',
          runtimeProvider: 'pi-core',
          cwd: call.request.cwd ?? customCwd,
          status: 'cancelled',
          output: '',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          completedAt: Date.now()
        }
        await call.workspace.onRunResult?.(cancelledRecord)
        return cancelledRecord
      }
      const record: AiOrchestratorRunRecord = {
        id: runId,
        sessionId: call.workspace.conversationId,
        objective: call.request.objective,
        profileId: call.request.profileId ?? 'default-pi',
        runtimeProvider: 'pi-core',
        cwd: call.request.cwd ?? customCwd,
        status: 'completed',
        output: 'Parent woken after worker cancellation.',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        completedAt: Date.now()
      }
      await call.workspace.onRunResult?.(record)
      return record
    }

    // 1. Delegate a projectless worker with an explicit cwd outside the default workspace root.
    const delegated = await sessionOrchestration.taskDag.delegateTask(
      {
        kind: 'session',
        sessionId: parentSessionId,
        runGroupId,
        permissionCeiling: 'workspace-write',
        hopDepth: 0
      },
      {
        objective: 'Long-running worker to be stopped from workspace UI',
        executorProfileId: 'default-pi',
        cwd: customCwd,
        projectId: null
      }
    )

    const workerSessionId = await workerStarted.promise
    // Verify explicit cwd took precedence over default workspace root (repoDir).
    expect(capturedCwds.find((entry) => entry.conversationId === workerSessionId)?.cwd).toBe(
      customCwd
    )

    // Pause/stop the worker directly via workspace runner (as the user clicking Stop in UI).
    await runner.pause(workerSessionId)
    await wired.waitForIdle()

    // The dispatched DAG task must settle as cancelled (not stay stuck in dispatched).
    const settledTask = await sessionOrchestration.store.getTask(delegated.taskId)
    expect(settledTask?.status).toBe('cancelled')

    // 2. Verify startup auto-resume drops orphaned orchestrated queue entries instead of running them.
    const queuedConvId = 'conv-orphaned-orch'
    await runner.submitOrchestratedTurn({
      conversationId: queuedConvId,
      title: 'Orphaned Orchestrated Turn',
      projectId: null,
      prompt: 'Should never auto-resume as ordinary turn',
      profileId: 'default-pi',
      cwd: customCwd,
      mode: 'queue',
      runId: 'orch-orphan-1',
      orchestrationScope: {
        callerSessionId: queuedConvId,
        permissionCeiling: 'read-only',
        hopDepth: 1,
        runGroupId,
        environmentId: 'local'
      }
    })
    // Wait briefly so the initial workspace row exists, then shut down runner cleanly while cancelRunHandler is still active.
    const wsRows = await db.select().from(schema.conversationWorkspaces)
    const orphanRow = wsRows.find((r) => r.conversationId === queuedConvId)
    expect(orphanRow).toBeDefined()
    await runner.close()
    runner = null
    cancelRunHandler = null
    const { eq } = await import('drizzle-orm')
    await db
      .update(schema.conversationWorkspaces)
      .set({
        status: 'idle',
        activeTurnId: null
      })
      .where(eq(schema.conversationWorkspaces.conversationId, queuedConvId))
    await db.insert(schema.conversationQueuedInputs).values({
      id: 'crash-orphaned-orch-turn',
      conversationId: queuedConvId,
      inputJson: JSON.stringify({
        id: 'crash-orphaned-orch-turn',
        conversationId: queuedConvId,
        text: 'Crash-orphaned orchestrated turn',
        projectId: null,
        settings: { mode: 'agent', profileId: 'default-pi' },
        createdAt: Date.now(),
        orchestrated: true
      }),
      inputHash: 'hash-crash-orphaned-orch',
      priority: null,
      position: 0,
      createdAt: Date.now()
    })

    let restartedExecutions = 0
    executeWorkspaceHandler = async () => {
      restartedExecutions += 1
      throw new Error('Orphaned orchestrated turn must not auto-resume on startup')
    }

    const restartedRunner = new ConversationWorkspaceRunner({
      onChanged: () => undefined,
      onMessageUpdate: () => undefined,
      autoResumeOnStartup: true
    })
    runner = restartedRunner
    const recovery = await restartedRunner.recoverOnStartup()
    expect(recovery.resumedQueues).not.toContain(queuedConvId)
    expect(restartedExecutions).toBe(0)
    const remainingQueued = await db
      .select()
      .from(schema.conversationQueuedInputs)
      .where(eq(schema.conversationQueuedInputs.conversationId, queuedConvId))
    expect(remainingQueued).toHaveLength(0)
  })
})
