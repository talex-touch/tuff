import type { Client } from '@libsql/client'
import type { ModuleInitContext } from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type { MainDatabase } from '../../db/db-write'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@libsql/client'
import { SessionOrchestrationEvents } from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import {
  ORCHESTRATION_GUIDE_RESOURCE_URI,
  ORCHESTRATION_PROTOCOL_VERSION,
  SessionOrchestrationErrorCode
} from '@talex-touch/utils/types/session-orchestration'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
  powerMonitor: { on: () => undefined, off: () => undefined }
}))
vi.mock('../../core/runtime-accessor', () => ({
  resolveMainRuntime: vi.fn()
}))
vi.mock('../storage', () => ({
  getMainConfig: vi.fn(() => ({}))
}))

import type { TalexEvents } from '../../core/eventbus/touch-event'
import * as schema from '../../db/schema'
import { readSchedulerProfileAuthority } from '../ai/intelligence-invoke-purpose'
import {
  assertHostOwned,
  buildBuiltinExecutorDescriptors,
  createHostHumanCaller,
  generateOrchestrationSkillDoc,
  SessionOrchestrationModule,
  validateExplicitExecutorProfile,
  type OrchestrationCallerContext,
  type SessionDispatchRequest,
  type SessionExecutionAdapter,
  type SessionOrchestrationTransport
} from './index'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)

interface RecordedBroadcast {
  event: unknown
  payload: unknown
}

function createMockTransport() {
  const handlers = new Map<unknown, (payload: unknown, context: HandlerContext) => unknown>()
  const broadcasts: RecordedBroadcast[] = []

  const transport: SessionOrchestrationTransport = {
    on(event, handler) {
      handlers.set(event, handler as (payload: unknown, context: HandlerContext) => unknown)
      return () => {
        handlers.delete(event)
      }
    },
    broadcast(event, payload) {
      broadcasts.push({ event, payload })
    }
  }

  return {
    transport,
    handlers,
    broadcasts,
    invoke<T = unknown>(event: unknown, payload: unknown, context: HandlerContext): Promise<T> {
      const fn = handlers.get(event)
      if (!fn) throw new Error(`No handler registered for event`)
      return Promise.resolve(fn(payload, context) as T)
    }
  }
}

describe('SessionBusService & SessionOrchestrationModule', () => {
  let tmpDir: string
  let client: Client
  let db: MainDatabase
  let clockMs: number
  let dispatches: SessionDispatchRequest[]
  let cancelledRuns: string[]
  let mockTransport: ReturnType<typeof createMockTransport>
  let moduleInstance: SessionOrchestrationModule

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'tuff-orch-bus-'))
    client = createClient({ url: `file:${join(tmpDir, 'orch.sqlite')}` })
    db = drizzle(client, { schema })
    await migrate(db, { migrationsFolder: MIGRATIONS })
    clockMs = 1_790_000_000_000
    dispatches = []
    cancelledRuns = []
    mockTransport = createMockTransport()

    let runSeq = 0
    const adapter: SessionExecutionAdapter = {
      async listExecutors(environmentId = 'local') {
        return buildBuiltinExecutorDescriptors(environmentId).map((exec) =>
          exec.profileId === 'profile:cli:gemini' ? { ...exec, supportsSteer: false } : exec
        )
      },
      async dispatchSession(request) {
        dispatches.push(request)
        runSeq += 1
        return {
          accepted: true,
          mode: request.mode,
          runId: `run-${runSeq}`,
          queueId: request.mode === 'queue' ? `q-${runSeq}` : null
        }
      },
      async cancelRun(runId) {
        cancelledRuns.push(runId)
        return true
      },
      async acquireWorktree(options) {
        return {
          worktreeId: `wt-${options.slug ?? 'handoff'}`,
          worktreePath: join(tmpDir, `wt-${options.slug ?? 'handoff'}`),
          branch: `tuff/${options.slug ?? 'handoff'}`
        }
      }
    }

    moduleInstance = new SessionOrchestrationModule({
      storeOptions: {
        getDb: () => db,
        scheduleWrite: async (_label, op) => await op()
      },
      artifactBaseDir: join(tmpDir, 'artifacts'),
      adapter,
      isEnabled: () => true,
      clock: { now: () => clockMs },
      getSecrets: () => ['bus-secret-token-777777'],
      transport: mockTransport.transport,
      isIdlePaused: () => true
    })
  })

  afterEach(async () => {
    await moduleInstance.onDestroy()
    client.close()
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('enforces AGENTS.md scheduler-decides-executor invariant (explicit profileId only, never infers CLI from model name)', async () => {
    // Model names or bare provider names are rejected as invalid executorProfileId.
    expect(() => validateExplicitExecutorProfile('')).toThrowError(/EXECUTOR_PROFILE_INVALID/)
    expect(() => validateExplicitExecutorProfile('claude-sonnet-4')).toThrowError(
      /EXECUTOR_PROFILE_INVALID/
    )
    expect(() => validateExplicitExecutorProfile('codex')).toThrowError(/EXECUTOR_PROFILE_INVALID/)

    // default-pi paired with a Claude/Codex model name MUST remain on default-pi (pi-core)
    // and carry Main-only scheduler authority for 'default-pi', NEVER spawning profile:cli:claude!
    const spawned = await moduleInstance.sessionBus.spawnSession(createHostHumanCaller(), {
      title: 'Pi with Claude model',
      executorProfileId: 'default-pi',
      model: 'claude-3-5-sonnet',
      initialPrompt: 'Hello'
    })

    expect(spawned.session.executorProfileId).toBe('default-pi')
    expect(spawned.session.executorKind).toBe('pi-core')
    expect(spawned.session.runtimeProvider).toBe('pi-core')
    expect(dispatches).toHaveLength(1)
    expect(dispatches[0]?.executorProfileId).toBe('default-pi')
    expect(readSchedulerProfileAuthority(dispatches[0]!.invokeOptions)).toBe('default-pi')

    // Explicit profile:cli:codex carries Main-only authority for profile:cli:codex.
    const codexSpawn = await moduleInstance.sessionBus.spawnSession(createHostHumanCaller(), {
      title: 'Codex worker',
      executorProfileId: 'profile:cli:codex',
      initialPrompt: 'Audit repo'
    })
    expect(codexSpawn.session.executorProfileId).toBe('profile:cli:codex')
    expect(codexSpawn.session.executorKind).toBe('codex')
    expect(readSchedulerProfileAuthority(dispatches[1]!.invokeOptions)).toBe('profile:cli:codex')
  })

  it('enforces strict monotonic permission ceiling across spawn, send, and transfer', async () => {
    const reviewCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: 'sess-reviewer',
      permissionCeiling: 'review',
      hopDepth: 0
    }

    // Cannot spawn a session above caller ceiling ('workspace-write' > 'review').
    await expect(
      moduleInstance.sessionBus.spawnSession(reviewCaller, {
        title: 'Escalation attempt',
        executorProfileId: 'default-pi',
        permissionMode: 'workspace-write'
      })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.PermissionEscalationForbidden
    })

    // Spawning within ceiling succeeds ('read-only' <= 'review'); omitting inherits 'review'.
    const readOnlySpawn = await moduleInstance.sessionBus.spawnSession(reviewCaller, {
      title: 'Read-only helper',
      executorProfileId: 'default-pi',
      permissionMode: 'read-only'
    })
    expect(readOnlySpawn.session.permissionCeiling).toBe('read-only')

    const inheritedSpawn = await moduleInstance.sessionBus.spawnSession(reviewCaller, {
      title: 'Inherited helper',
      executorProfileId: 'default-pi'
    })
    expect(inheritedSpawn.session.permissionCeiling).toBe('review')

    // Create a 'full' session as human, then attempt send & transfer from 'review' session -> FORBIDDEN.
    const fullSession = await moduleInstance.sessionBus.spawnSession(createHostHumanCaller(), {
      title: 'Full privilege lead',
      executorProfileId: 'default-pi',
      permissionMode: 'full'
    })

    await expect(
      moduleInstance.sessionBus.sendSession(reviewCaller, {
        sessionId: fullSession.sessionId,
        message: 'Run rm -rf'
      })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.PermissionEscalationForbidden
    })

    await expect(
      moduleInstance.sessionBus.transferSession(reviewCaller, {
        action: 'merge_back',
        sourceSessionId: readOnlySpawn.sessionId,
        targetSessionId: fullSession.sessionId,
        summary: 'Inject into privileged session'
      })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.PermissionEscalationForbidden
    })
  })

  it('supports sendSession modes (auto/queue/steer/restart), idempotency, outputSchema validation, transfer, worktreeHandoff, and scheduleCreate', async () => {
    const human = createHostHumanCaller()

    // Non-steering executor (profile:cli:gemini in our adapter fixture).
    const gemini = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Gemini session',
      executorProfileId: 'profile:cli:gemini',
      initialPrompt: 'Start analyzing'
    })
    expect(gemini.session.state).toBe('working')

    // auto mode on busy non-steering executor degrades honestly to 'queue'.
    const autoSend = await moduleInstance.sessionBus.sendSession(human, {
      sessionId: gemini.sessionId,
      message: 'Follow-up note',
      mode: 'auto',
      clientRequestId: 'send-1'
    })
    expect(autoSend.mode).toBe('queue')
    expect(autoSend.queueId).toBeTruthy()

    // Idempotent duplicate sendSession returns cached response without re-dispatching.
    const dispatchCountBeforeDup = dispatches.length
    const dupSend = await moduleInstance.sessionBus.sendSession(human, {
      sessionId: gemini.sessionId,
      message: 'Follow-up note',
      mode: 'auto',
      clientRequestId: 'send-1'
    })
    expect(dupSend.deduplicated).toBe(true)
    expect(dispatches.length).toBe(dispatchCountBeforeDup)

    // Explicit steer on busy non-steering executor fails closed honestly.
    await expect(
      moduleInstance.sessionBus.sendSession(human, {
        sessionId: gemini.sessionId,
        message: 'Steer now',
        mode: 'steer'
      })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.InvalidInput
    })

    // restart cancels active run first.
    const restartSend = await moduleInstance.sessionBus.sendSession(human, {
      sessionId: gemini.sessionId,
      message: 'Restart fresh',
      mode: 'restart',
      outputSchema: {
        type: 'object',
        required: ['score'],
        properties: {
          score: { type: 'integer', minimum: 0, maximum: 100 }
        }
      }
    })
    expect(restartSend.mode).toBe('restart')
    expect(cancelledRuns.length).toBeGreaterThanOrEqual(1)

    // submitOutput validates against registered outputSchema.
    const geminiCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: gemini.sessionId,
      permissionCeiling: 'full',
      hopDepth: 0
    }
    const badOutput = await moduleInstance.sessionBus.submitOutput(geminiCaller, {
      json: { score: 150 }
    })
    expect(badOutput.accepted).toBe(false)
    expect(badOutput.validationErrors?.[0]?.path).toBe('$.score')

    const goodOutput = await moduleInstance.sessionBus.submitOutput(geminiCaller, {
      json: { score: 95 }
    })
    expect(goodOutput.accepted).toBe(true)

    // Fork at checkpointSeq & readSession redacts secrets with bounded cursor pagination.
    await moduleInstance.store.appendConversationMessage(gemini.sessionId, {
      role: 'user',
      content: 'Msg 0 with bus-secret-token-777777'
    })
    await moduleInstance.store.appendConversationMessage(gemini.sessionId, {
      role: 'assistant',
      content: 'Msg 1 safe reply'
    })
    await moduleInstance.store.appendConversationMessage(gemini.sessionId, {
      role: 'user',
      content: 'Msg 2 after checkpoint'
    })

    const readPage1 = await moduleInstance.sessionBus.readSession(human, {
      sessionId: gemini.sessionId,
      view: 'messages',
      maxChars: 30
    })
    expect(readPage1.content).not.toContain('bus-secret-token-777777')
    expect(readPage1.truncated).toBe(true)
    expect(readPage1.nextCursor).toBeTruthy()

    const forkRes = await moduleInstance.sessionBus.transferSession(human, {
      action: 'fork',
      sourceSessionId: gemini.sessionId,
      checkpointSeq: 1
    })
    expect(forkRes.transferredMessageCount).toBe(2)

    const mergeRes = await moduleInstance.sessionBus.transferSession(human, {
      action: 'merge_back',
      sourceSessionId: forkRes.targetSessionId,
      targetSessionId: gemini.sessionId,
      summary: 'Merged insight with bus-secret-token-777777',
      artifactIds: ['art_merge_1']
    })
    expect(mergeRes.transferredMessageCount).toBe(1)
    const targetMsgs = await moduleInstance.store.listConversationMessages(gemini.sessionId)
    expect(targetMsgs.at(-1)?.content).toContain('[REDACTED]')
    expect(targetMsgs.at(-1)?.content).not.toContain('bus-secret-token-777777')

    // worktreeHandoff attaches isolated worktree and dispatches continuation prompt.
    const handoff = await moduleInstance.sessionBus.worktreeHandoff(human, {
      sessionId: forkRes.targetSessionId,
      repoRoot: tmpDir,
      slug: 'perf-fix',
      continuationPrompt: 'Continue inside new worktree'
    })
    expect(handoff.branch).toBe('tuff/perf-fix')
    expect((await moduleInstance.store.getSessionRecord(forkRes.targetSessionId))?.worktreeId).toBe(
      handoff.worktreeId
    )

    // scheduleCreate validates cron & runAt and fails closed when no real persistent scheduler adapter is bound.
    await expect(
      moduleInstance.sessionBus.scheduleCreate(human, {
        targetSessionId: gemini.sessionId,
        memo: 'Check CI status',
        cron: '*/15 * * * *'
      })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.Disabled
    })

    await expect(
      moduleInstance.sessionBus.scheduleCreate(human, {
        targetSessionId: gemini.sessionId,
        memo: 'Bad cron',
        cron: 'not a cron'
      })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.InvalidInput
    })
  })

  it('generates versioned self-bootstrapping SKILL.md guide for tuff://orchestration/guide', () => {
    const doc = generateOrchestrationSkillDoc()
    expect(doc).toContain(`version: ${ORCHESTRATION_PROTOCOL_VERSION}`)
    expect(doc).toContain(ORCHESTRATION_GUIDE_RESOURCE_URI)
    expect(doc).toContain('NEVER poll `tuff_task_status`')
    expect(doc).toContain('PERMISSION_ESCALATION_FORBIDDEN')
    expect(doc).toContain('HUMAN_APPROVAL_REQUIRED')
    expect(moduleInstance.getGuideDoc()).toBe(doc)
  })

  it('initializes synchronously with ZERO startup await, enforces assertHostOwned on ALL 15 transport events, and broadcasts push events', async () => {
    // onInit must return synchronously (undefined, not a blocking Promise).
    const initReturn = moduleInstance.onInit({} as ModuleInitContext<TalexEvents>)
    expect(initReturn).toBeUndefined()
    expect(mockTransport.handlers.size).toBe(15)

    const pluginCtx = { plugin: { name: 'rogue-plugin' } } as unknown as HandlerContext
    const hostCtx = {} as HandlerContext

    // Direct assertHostOwned check.
    expect(() => assertHostOwned(pluginCtx)).toThrowError(/HOST_ONLY_CAPABILITY/)
    expect(() => assertHostOwned(hostCtx)).not.toThrow()

    // Every single one of the 15 SessionOrchestrationEvents MUST reject plugin callers!
    const allEvents = [
      SessionOrchestrationEvents.getCapabilities,
      SessionOrchestrationEvents.listSessions,
      SessionOrchestrationEvents.spawnSession,
      SessionOrchestrationEvents.sendSession,
      SessionOrchestrationEvents.cancelTask,
      SessionOrchestrationEvents.transferSession,
      SessionOrchestrationEvents.listBoard,
      SessionOrchestrationEvents.updateBoard,
      SessionOrchestrationEvents.readArtifact,
      SessionOrchestrationEvents.getWorktreeDiff,
      SessionOrchestrationEvents.listInbox,
      SessionOrchestrationEvents.answerInboxQuestion,
      SessionOrchestrationEvents.withdrawInboxQuestion,
      SessionOrchestrationEvents.resolvePermissionApproval,
      SessionOrchestrationEvents.extendBudget
    ]

    for (const event of allEvents) {
      await expect(mockTransport.invoke(event, {}, pluginCtx)).rejects.toThrowError(
        /HOST_ONLY_CAPABILITY/
      )
    }

    // Host calls succeed and emit push broadcasts (sessionUpdated, boardUpdated, inboxUpdated).
    const caps = await mockTransport.invoke(
      SessionOrchestrationEvents.getCapabilities,
      undefined,
      hostCtx
    )
    expect(caps).toMatchObject({
      protocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
      guideResourceUri: ORCHESTRATION_GUIDE_RESOURCE_URI,
      enabled: true
    })

    const spawned = await mockTransport.invoke<{ sessionId: string }>(
      SessionOrchestrationEvents.spawnSession,
      {
        title: 'Host spawned',
        executorProfileId: 'default-pi'
      },
      hostCtx
    )
    expect(spawned.sessionId).toBeTruthy()
    expect(
      mockTransport.broadcasts.some(
        (b) => b.event === SessionOrchestrationEvents.push.sessionUpdated
      )
    ).toBe(true)

    await mockTransport.invoke(
      SessionOrchestrationEvents.updateBoard,
      {
        scopeId: 'scope-host',
        key: 'k1',
        status: 'in_progress',
        summary: 'Working',
        claimRepoBranch: 'repo:feat/host'
      },
      hostCtx
    )
    expect(
      mockTransport.broadcasts.some((b) => b.event === SessionOrchestrationEvents.push.boardUpdated)
    ).toBe(true)

    // onDestroy disposes all handlers cleanly.
    await moduleInstance.onDestroy()
    expect(mockTransport.handlers.size).toBe(0)
  })

  it('honestly defaults supportsSteer, fails closed on idle/unknown steer, and broadcasts sessionUpdated across task lifecycle transitions', async () => {
    // 1. Built-in executor descriptors honestly advertise supportsSteer:
    //    ONLY default-pi and codex default true; claude, omp, and un-negotiated ACP CLIs default false.
    const builtins = buildBuiltinExecutorDescriptors('local')
    const byId = new Map(builtins.map((entry) => [entry.profileId, entry]))
    expect(byId.get('default-pi')?.supportsSteer).toBe(true)
    expect(byId.get('profile:cli:codex')?.supportsSteer).toBe(true)
    expect(byId.get('profile:cli:claude')?.supportsSteer).toBe(false)
    expect(byId.get('profile:cli:omp')?.supportsSteer).toBe(false)
    expect(byId.get('profile:cli:gemini')?.supportsSteer).toBe(false)
    expect(byId.get('profile:cli:antigravity')?.supportsSteer).toBe(false)
    expect(byId.get('profile:cli:opencode')?.supportsSteer).toBe(false)
    expect(byId.get('profile:cli:kiro')?.supportsSteer).toBe(false)
    expect(byId.get('profile:cli:cursor')?.supportsSteer).toBe(false)

    const human = createHostHumanCaller()

    // 2. Explicit mode='steer' is rejected even on an IDLE non-steering executor (e.g. claude).
    const idleClaude = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Idle Claude',
      executorProfileId: 'profile:cli:claude'
    })
    expect(idleClaude.session.state).toBe('idle')
    await expect(
      moduleInstance.sessionBus.sendSession(human, {
        sessionId: idleClaude.sessionId,
        message: 'Try steer while idle',
        mode: 'steer'
      })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.InvalidInput
    })

    // 3. Fail-closed when executor descriptor is absent from adapter listExecutors().
    const baseAdapter = moduleInstance.sessionBus.getAdapter()
    moduleInstance.setExecutionAdapter({
      ...baseAdapter,
      async listExecutors() {
        return []
      }
    })
    await expect(
      moduleInstance.sessionBus.sendSession(human, {
        sessionId: idleClaude.sessionId,
        message: 'Try steer with missing descriptor',
        mode: 'steer'
      })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.InvalidInput
    })
    moduleInstance.setExecutionAdapter(baseAdapter)

    // 4. Task lifecycle transitions (waiting_human, completed, failed, cancelled) all broadcast sessionUpdated!
    moduleInstance.onInit({} as ModuleInitContext<TalexEvents>)
    const lead = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Lead',
      role: 'lead',
      executorProfileId: 'default-pi'
    })
    const leadCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: lead.sessionId,
      runGroupId: lead.session.rootRunGroupId ?? 'rg-push',
      permissionCeiling: 'full',
      hopDepth: 0
    }

    const observedStates = (sessionId: string): string[] =>
      mockTransport.broadcasts
        .filter((b) => b.event === SessionOrchestrationEvents.push.sessionUpdated)
        .map((b) => b.payload as { session: { sessionId: string; state: string } })
        .filter((p) => p.session.sessionId === sessionId)
        .map((p) => p.session.state)

    // waiting_human -> completed
    const tComplete = await moduleInstance.taskDag.delegateTask(leadCaller, {
      objective: 'Task that waits then completes',
      executorProfileId: 'default-pi'
    })
    await moduleInstance.taskDag.markTaskWaitingHuman(tComplete.taskId)
    expect(observedStates(tComplete.childSessionId!)).toContain('waiting_human')
    await moduleInstance.taskDag.transitionTask(tComplete.taskId, 'dispatched')
    await moduleInstance.taskDag.completeTask(tComplete.taskId, { summary: 'Done' })
    expect(observedStates(tComplete.childSessionId!)).toContain('completed')

    // failed
    const tFail = await moduleInstance.taskDag.delegateTask(leadCaller, {
      objective: 'Task that fails',
      executorProfileId: 'default-pi'
    })
    await moduleInstance.taskDag.failTask(tFail.taskId, 'Boom')
    expect(observedStates(tFail.childSessionId!)).toContain('failed')

    // cancelled
    const tCancel = await moduleInstance.taskDag.delegateTask(leadCaller, {
      objective: 'Task that cancels',
      executorProfileId: 'default-pi'
    })
    await moduleInstance.taskDag.cancelTask(human, { taskId: tCancel.taskId, reason: 'Stop' })
    expect(observedStates(tCancel.childSessionId!)).toContain('cancelled')
  })

  it('fails closed with ORCHESTRATION_RUNTIME_NOT_READY until autoWire succeeds and retries cleanly via ensureRuntimeReady()', async () => {
    let attempts = 0
    const dispatched: SessionDispatchRequest[] = []
    const autoWireModule = new SessionOrchestrationModule({
      storeOptions: {
        getDb: () => db,
        scheduleWrite: async (_label, op) => await op()
      },
      artifactBaseDir: join(tmpDir, 'artifacts-autowire'),
      isEnabled: () => true,
      autoWire: true,
      clock: { now: () => clockMs },
      wireRuntime: async (mod) => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('simulated transient wiring failure')
        }
        mod.setExecutionAdapter({
          async listExecutors() {
            return buildBuiltinExecutorDescriptors('local')
          },
          async dispatchSession(request) {
            dispatched.push(request)
            return {
              accepted: true,
              mode: request.mode,
              runId: `wired-run-${dispatched.length}`,
              queueId: null
            }
          },
          async cancelRun() {
            return true
          }
        })
        return {
          dispose: () => undefined
        }
      }
    })

    // Before wiring completes, capabilities report unavailable and dispatch fails closed.
    const unwiredCaps = await autoWireModule.sessionBus.getCapabilities(createHostHumanCaller())
    expect(
      unwiredCaps.executors.every((e) => !e.available && e.readinessStage === 'unavailable')
    ).toBe(true)

    // Attempt 1 fails transiently -> ensureRuntimeReady rejects with ORCHESTRATION_RUNTIME_NOT_READY.
    await expect(autoWireModule.ensureRuntimeReady()).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.ExecutorUnavailable
    })
    expect(autoWireModule.getRuntimeReadiness().state).toBe('failed')
    expect(autoWireModule.getRuntimeReadiness().lastError).toContain(
      'simulated transient wiring failure'
    )

    // Attempt 2 retries and succeeds cleanly.
    await autoWireModule.ensureRuntimeReady()
    expect(attempts).toBe(2)
    expect(autoWireModule.getRuntimeReadiness().state).toBe('ready')

    const spawned = await autoWireModule.sessionBus.spawnSession(createHostHumanCaller(), {
      title: 'Wired Lead',
      executorProfileId: 'default-pi',
      initialPrompt: 'Run via wired adapter'
    })
    expect(spawned.sessionId).toBeTruthy()
    expect(dispatched).toHaveLength(1)
    expect(dispatched[0]?.prompt).toBe('Run via wired adapter')

    await autoWireModule.onDestroy()
    expect(autoWireModule.getRuntimeReadiness().state).toBe('unwired')
  })

  it('reconciles interrupted runs, recovered completions, expired permissions, orphaned waiting tasks, and budgets on startup, and wires onQuestionWithdrawn', async () => {
    const human = createHostHumanCaller()
    const lead = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Startup Reconcile Lead',
      role: 'lead',
      executorProfileId: 'default-pi'
    })
    const leadCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: lead.sessionId,
      runGroupId: lead.session.rootRunGroupId ?? 'rg-reconcile',
      permissionCeiling: 'workspace-write',
      hopDepth: 0
    }

    // 1. Verify onQuestionWithdrawn automatically resumes a waiting_human task.
    const tWithdraw = await moduleInstance.taskDag.delegateTask(leadCaller, {
      objective: 'Task with withdrawn blocking question',
      executorProfileId: 'default-pi'
    })
    const { inboxItem: blockingQ } = await moduleInstance.humanInbox.askQuestion(
      {
        kind: 'session',
        sessionId: tWithdraw.childSessionId!,
        runGroupId: leadCaller.runGroupId,
        permissionCeiling: 'workspace-write',
        hopDepth: 1
      },
      { question: 'Need clarification?', target: 'human', blocking: true, taskId: tWithdraw.taskId }
    )
    expect((await moduleInstance.store.getTask(tWithdraw.taskId))?.status).toBe('waiting_human')
    await moduleInstance.humanInbox.withdrawInboxQuestion(human, {
      inboxItemId: blockingQ.id,
      reason: 'No longer blocked'
    })
    expect((await moduleInstance.store.getTask(tWithdraw.taskId))?.status).toBe('dispatched')
    await moduleInstance.taskDag.completeTask(tWithdraw.taskId, {
      summary: 'Finished after withdraw'
    })

    // 2. Seed crash-interrupted state:
    //    - tRecovered: dispatched, persisted run actually completed before crash
    //    - tInterrupted: dispatched, persisted run died/interrupted
    //    - tWaitingOrphan: waiting_human whose only pending permission_approval has no live ToolGateway gate
    const rgCrash = 'rg-crash-reconcile'
    const tRecovered = await moduleInstance.store.createTask({
      id: 'task-crash-recovered',
      runGroupId: rgCrash,
      parentSessionId: lead.sessionId,
      awaitsParentSessionId: lead.sessionId,
      objective: 'Completed before crash',
      executorProfileId: 'default-pi',
      status: 'dispatched',
      latestRunId: 'run-finished-before-crash',
      attemptCount: 2,
      hopDepth: 1
    })
    const tInterrupted = await moduleInstance.store.createTask({
      id: 'task-crash-interrupted',
      runGroupId: rgCrash,
      parentSessionId: lead.sessionId,
      awaitsParentSessionId: lead.sessionId,
      objective: 'Interrupted mid-run',
      executorProfileId: 'default-pi',
      status: 'dispatched',
      latestRunId: 'run-died-mid-flight',
      attemptCount: 1,
      hopDepth: 1
    })
    const tWaitingOrphan = await moduleInstance.store.createTask({
      id: 'task-crash-waiting',
      runGroupId: rgCrash,
      parentSessionId: lead.sessionId,
      awaitsParentSessionId: lead.sessionId,
      objective: 'Waiting on dead confirmation',
      executorProfileId: 'default-pi',
      status: 'waiting_human',
      latestRunId: 'run-waiting-dead',
      attemptCount: 1,
      hopDepth: 1
    })
    const stalePerm = await moduleInstance.humanInbox.createPermissionApproval({
      sessionId: lead.sessionId,
      taskId: tWaitingOrphan.task.id,
      payload: {
        toolName: 'system.exec',
        risk: 'execute',
        summary: 'Orphaned approval',
        confirmationId: 'confirm-dead-after-restart'
      }
    })

    const summary = await moduleInstance.reconcileOnStartup({
      getRunRecord: async (runId) => {
        if (runId === 'run-finished-before-crash') {
          return { status: 'completed', output: 'Persisted final output' }
        }
        return { status: 'interrupted', error: 'App restarted' }
      },
      isLiveConfirmation: () => false
    })

    expect(summary.recoveredCompletedTaskIds).toEqual([tRecovered.task.id])
    expect(summary.interruptedTaskIds).toEqual([tInterrupted.task.id])
    expect(summary.expiredPermissionInboxIds).toEqual([stalePerm.id])
    expect(summary.reconciledWaitingTaskIds).toEqual([tWaitingOrphan.task.id])
    expect(summary.rehydratedRunGroups).toBeGreaterThanOrEqual(1)

    expect((await moduleInstance.store.getTask(tRecovered.task.id))?.status).toBe('completed')
    expect((await moduleInstance.store.getTask(tInterrupted.task.id))?.status).toBe('failed')
    expect((await moduleInstance.store.getTask(tWaitingOrphan.task.id))?.status).toBe('failed')
    expect((await moduleInstance.humanInbox.getInboxItem(stalePerm.id))?.status).toBe('expired')
    // Budget counter was rehydrated from persisted attempts (2 + 1 + 1 = 4) plus the parent wakeup turn.
    expect(
      moduleInstance.budgetGuard.getUsage(rgCrash).autoTurnsWithoutHuman
    ).toBeGreaterThanOrEqual(4)
  })

  it('supports real Worktree diff inspection with secret redaction, enriched merge_back summaries, and Herdr handed_off session state', async () => {
    const human = createHostHumanCaller()
    const baseAdapter = moduleInstance.sessionBus.getAdapter()
    const secretValue = 'sk-secret-worktree-token-9999'
    moduleInstance.setSecretProvider(() => [secretValue])
    moduleInstance.setExecutionAdapter({
      ...baseAdapter,
      async getWorktreeDiff(worktreeId) {
        return {
          worktreeId,
          branch: 'tuff/cache-diff',
          dirty: true,
          changedFiles: [{ path: 'src/cache.ts', status: 'M', untracked: false }],
          patch: `diff --git a/src/cache.ts b/src/cache.ts\n+const key = "${secretValue}"\n`,
          truncated: false,
          byteLength: 80
        }
      }
    })

    const lead = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Lead Thread',
      executorProfileId: 'default-pi',
      role: 'lead'
    })
    const worker = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Cache Worker',
      executorProfileId: 'profile:cli:claude',
      role: 'worker',
      parentSessionId: lead.sessionId,
      worktree: { slug: 'cache-diff' },
      cwd: tmpDir
    })
    await moduleInstance.store.appendConversationMessage(worker.sessionId, {
      role: 'assistant',
      content: 'Refactored LRU cache eviction and verified all unit tests pass.',
      status: 'complete'
    })

    // 1. Direct Worktree diff inspection redacts secrets cleanly.
    const diff = await moduleInstance.sessionBus.getWorktreeDiff(human, {
      sessionId: worker.sessionId
    })
    expect(diff.branch).toBe('tuff/cache-diff')
    expect(diff.changedFiles).toEqual([{ path: 'src/cache.ts', status: 'M', untracked: false }])
    expect(diff.patch).not.toContain(secretValue)
    expect(diff.patch).toContain('[REDACTED]')

    // 2. Enriched merge_back pulls real assistant summary + real worktree diff + stores redacted diff artifact!
    const merged = await moduleInstance.sessionBus.transferSession(human, {
      action: 'merge_back',
      sourceSessionId: worker.sessionId,
      targetSessionId: lead.sessionId
    })
    expect(merged.summary).toContain('Refactored LRU cache eviction')
    expect(merged.worktreeDiff).toMatchObject({
      branch: 'tuff/cache-diff',
      dirty: true,
      changedFileCount: 1
    })
    expect(merged.artifactIds?.length).toBe(1)

    const parentRead = await moduleInstance.sessionBus.readSession(human, {
      sessionId: lead.sessionId
    })
    expect(parentRead.content).toContain('Refactored LRU cache eviction')
    expect(parentRead.content).toContain('1 changed file(s)')
    expect(parentRead.content).toContain('src/cache.ts')

    // 3. Herdr terminal takeover marks session `handed_off` without corrupting workspace status,
    //    and clears cleanly when restored or transitioned.
    await moduleInstance.markSessionHandedOff(worker.sessionId, {
      address: 't42',
      mode: 'herdr'
    })
    expect(moduleInstance.isSessionHandedOff(worker.sessionId)).toBe(true)
    const listedAfterHandoff = await moduleInstance.sessionBus.listSessions(human, {
      parentSessionId: lead.sessionId
    })
    const handedOffSummary = listedAfterHandoff.sessions.find(
      (entry) => entry.sessionId === worker.sessionId
    )
    expect(handedOffSummary?.state).toBe('handed_off')

    await moduleInstance.clearSessionHandedOff(worker.sessionId)
    expect(moduleInstance.isSessionHandedOff(worker.sessionId)).toBe(false)
  })

  it('paginates projected session states accurately and keeps transfer/withdraw available when runtime wiring fails', async () => {
    const human = createHostHumanCaller()
    // Spawn 3 idle sessions, then mark the oldest one working via an active workspace turn projection.
    const s1 = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Oldest Working Session',
      executorProfileId: 'default-pi'
    })
    clockMs += 10
    await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Newer Idle 1',
      executorProfileId: 'default-pi'
    })
    clockMs += 10
    await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Newer Idle 2',
      executorProfileId: 'default-pi'
    })

    // Stored state is 'idle', while an active dispatched child task projects 'working'.
    expect(s1.session.state).toBe('idle')
    await moduleInstance.store.createTask({
      id: 'task-projected-working',
      runGroupId: s1.session.rootRunGroupId ?? 'rg-proj',
      parentSessionId: s1.sessionId,
      childSessionId: s1.sessionId,
      objective: 'Projected working task',
      executorProfileId: 'default-pi',
      dependsOn: [],
      status: 'dispatched',
      hopDepth: 1
    })

    // limit=1 must scan past the two newer idle sessions and still return the projected working session!
    const working = await moduleInstance.sessionBus.listSessions(human, {
      status: 'working',
      limit: 1
    })
    expect(working.sessions.map((s) => s.sessionId)).toEqual([s1.sessionId])
    expect(working.sessions[0]?.state).toBe('working')

    // Even when autoWire fails, transferSession and withdrawInboxQuestion remain operational over IPC.
    const failingWireModule = new SessionOrchestrationModule({
      storeOptions: {
        getDb: () => db,
        scheduleWrite: async (_label, op) => await op()
      },
      artifactBaseDir: join(tmpDir, 'artifacts-failwire'),
      isEnabled: () => true,
      autoWire: true,
      clock: { now: () => clockMs },
      transport: mockTransport.transport,
      wireRuntime: async () => {
        throw new Error('forced wiring failure')
      }
    })
    failingWireModule.onInit({} as ModuleInitContext<TalexEvents>)
    const hostCtx = {} as HandlerContext
    const question = await failingWireModule.store.createInboxItem({
      sessionId: s1.sessionId,
      kind: 'human_question',
      payload: { target: 'human', blocking: true, question: 'Need guidance' }
    })
    const transferred = await mockTransport.invoke<{
      targetSessionId: string
    }>(
      SessionOrchestrationEvents.transferSession,
      {
        action: 'fork',
        sourceSessionId: s1.sessionId
      },
      hostCtx
    )
    expect(transferred.targetSessionId).toBeTruthy()

    const withdrawn = await mockTransport.invoke<{ item: { status: string } }>(
      SessionOrchestrationEvents.withdrawInboxQuestion,
      { inboxItemId: question.id },
      hostCtx
    )
    expect(withdrawn.item.status).toBe('withdrawn')

    await failingWireModule.onDestroy()
  })
})
