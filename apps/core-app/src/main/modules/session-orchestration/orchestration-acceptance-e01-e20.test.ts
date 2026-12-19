/**
 * Tuffer Session Orchestration (T3-Aligned Refactor) — 20-Item Acceptance Matrix (E01–E20)
 *
 * Programmatic verification matrix covering Batches 1–5 end-to-end against real libSQL
 * migrations, real loopback HTTP Orchestrator MCP, real GitWorktreeManager, real
 * SessionOrchestrationModule + TaskDagEngine + HumanInboxService + OrchestrationBudgetGuard,
 * and real sync-isolation / Herdr / CLI contracts.
 */
import type { Client } from '@libsql/client'
import type { ModuleInitContext } from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type { MainDatabase } from '../../db/db-write'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createClient } from '@libsql/client'
import {
  appSettingOriginData,
  normalizeSessionOrchestrationSettings
} from '@talex-touch/utils/common/storage/entity/app-settings'
import { SessionOrchestrationEvents } from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import { SessionOrchestrationErrorCode } from '@talex-touch/utils/types/session-orchestration'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const execFileAsync = promisify(execFile)

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false },
  ipcMain: {
    on: vi.fn(),
    once: vi.fn(),
    handle: vi.fn(),
    removeHandler: vi.fn(),
    removeListener: vi.fn()
  },
  MessageChannelMain: vi.fn(),
  BrowserWindow: { getAllWindows: () => [] },
  powerMonitor: { on: () => undefined, off: () => undefined, removeListener: () => undefined },
  shell: { openPath: vi.fn(async () => '') }
}))

vi.mock('../../utils/app-root-path', () => ({
  resolveRuntimeRootPath: () => '/acceptance-runtime-root'
}))

vi.mock('../../utils/secure-store', () => ({
  getSecureStoreValue: vi.fn(async () => null),
  setSecureStoreValue: vi.fn(async () => true),
  isSecureStoreAvailable: vi.fn(() => true)
}))

vi.mock('../storage', () => ({
  getMainConfig: vi.fn(() => ({})),
  saveMainConfig: vi.fn(),
  saveMainConfigDurable: vi.fn().mockResolvedValue({ success: true, version: 1 }),
  waitForMainStorageReady: vi.fn().mockResolvedValue({ state: 'ready' })
}))

vi.mock('../ai/ai-orchestrator-store', () => ({
  aiOrchestratorStore: { listImportedItems: vi.fn().mockResolvedValue([]) }
}))

vi.mock('../tool-gateway', () => ({
  toolGatewayModule: {
    createRegistry: () => new Map(),
    requestConfirmation: vi.fn()
  }
}))

vi.mock('../ai/skill-local-sources', () => ({
  listEnabledLocalSkills: vi.fn().mockResolvedValue([])
}))

vi.mock('../secret-vault', () => ({
  secretVaultModule: {
    getService: () => undefined,
    isBetaEnabled: () => false
  }
}))

import * as schema from '../../db/schema'
import { readSchedulerProfileAuthority } from '../ai/intelligence-invoke-purpose'
import { GitWorktreeManager } from '../ai/worktree/git-worktree-manager'
import { toConversationSyncSnapshot } from '../conversation/conversation-store'
import { buildZeroInterferenceCliArgv } from '../herdr-core/external-cli-launcher'
import {
  McpHostModule,
  ORCHESTRATION_CORE_TOOL_NAMES,
  selectOrchestrationMcpToolSpecs
} from '../mcp-host'
import {
  assertHostOwned,
  buildBuiltinExecutorDescriptors,
  createHostHumanCaller,
  SessionOrchestrationModule,
  type OrchestrationCallerContext,
  type SessionDispatchRequest,
  type SessionExecutionAdapter,
  type SessionOrchestrationTransport
} from './index'

const __dirname = dirname(fileURLToPath(import.meta.url))
const MIGRATIONS = resolve(__dirname, '../../../../resources/db/migrations')

async function postMcpRpc(
  url: string,
  token: string,
  body: Record<string, unknown>
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const payload = JSON.stringify(body)
  return await new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      url,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          authorization: `Bearer ${token}`
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          try {
            resolvePromise({
              status: res.statusCode ?? 0,
              json: text ? (JSON.parse(text) as Record<string, unknown>) : null
            })
          } catch {
            resolvePromise({ status: res.statusCode ?? 0, json: null })
          }
        })
      }
    )
    req.on('error', rejectPromise)
    req.end(payload)
  })
}

async function initTempGitRepo(rootDir: string): Promise<void> {
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: rootDir })
  await execFileAsync('git', ['config', 'user.email', 'test@tuff.local'], { cwd: rootDir })
  await execFileAsync('git', ['config', 'user.name', 'Tuff Test'], { cwd: rootDir })
  await execFileAsync('git', ['config', 'commit.gpgsign', 'false'], { cwd: rootDir })
  await writeFile(join(rootDir, 'README.md'), '# Acceptance Repo\n', 'utf8')
  await execFileAsync('git', ['add', 'README.md'], { cwd: rootDir })
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: rootDir })
}

describe('Tuffer Session Orchestration — E01–E20 Acceptance Matrix', () => {
  let tmpDir: string
  let client: Client
  let db: MainDatabase
  let clockMs: number
  let dispatches: SessionDispatchRequest[]
  let cancelledRuns: string[]
  let revokedTokens: string[]
  let liveConfirmations: Map<string, { approved: boolean; remember?: boolean } | null>
  let moduleInstance: SessionOrchestrationModule
  let mockTransport: SessionOrchestrationTransport & {
    handlers: Map<unknown, (payload: unknown, ctx: HandlerContext) => unknown>
  }

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'tuff-orch-e01-e20-'))
    client = createClient({ url: `file:${join(tmpDir, 'orch.sqlite')}` })
    db = drizzle(client, { schema }) as unknown as MainDatabase
    await migrate(db as Parameters<typeof migrate>[0], { migrationsFolder: MIGRATIONS })

    clockMs = 1_795_000_000_000
    dispatches = []
    cancelledRuns = []
    revokedTokens = []
    liveConfirmations = new Map()

    const handlers = new Map<unknown, (payload: unknown, ctx: HandlerContext) => unknown>()
    mockTransport = {
      handlers,
      on: (event, handler) => {
        handlers.set(event, handler as (payload: unknown, ctx: HandlerContext) => unknown)
        return () => handlers.delete(event)
      },
      broadcast: vi.fn()
    }

    let writeTail: Promise<unknown> = Promise.resolve()
    let runSeq = 0
    const adapter: SessionExecutionAdapter = {
      async listExecutors(envId = 'local') {
        return buildBuiltinExecutorDescriptors(envId)
      },
      async dispatchSession(request) {
        dispatches.push(request)
        runSeq += 1
        return { accepted: true, mode: request.mode, runId: request.runId ?? `run-${runSeq}` }
      },
      async cancelRun(runId) {
        cancelledRuns.push(runId)
        return true
      },
      async revokeSessionToken(sessionId) {
        revokedTokens.push(sessionId)
      }
    }

    moduleInstance = new SessionOrchestrationModule({
      storeOptions: {
        getDb: () => db,
        scheduleWrite: async <T>(_label: string, op: () => Promise<T>): Promise<T> => {
          const next = writeTail.then(op, op)
          writeTail = next.then(
            () => undefined,
            () => undefined
          )
          return await next
        }
      },
      artifactBaseDir: join(tmpDir, 'artifacts'),
      adapter,
      isEnabled: () => true,
      clock: { now: () => clockMs },
      transport: mockTransport,
      autoWire: false
    })

    moduleInstance.humanInbox.setHooks({
      resolveLivePermissionConfirmation: (confirmationId, decision) => {
        if (!liveConfirmations.has(confirmationId)) return false
        liveConfirmations.set(confirmationId, decision)
        return true
      }
    })
  })

  afterEach(async () => {
    await moduleInstance.onDestroy()
    client.close()
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('E01–E04: beta default OFF, 15 host-only RPCs, 6-core T3 MCP surface, and scheduler-decides-executor + monotonic ceiling', async () => {
    // E01: Default beta flag is OFF and all 15 host-only transport handlers reject plugins.
    expect(appSettingOriginData.betaFeatures.sessionOrchestration).toBe(false)
    moduleInstance.onInit({} as ModuleInitContext<TalexEvents>)
    expect(mockTransport.handlers.size).toBe(15)
    const pluginCtx = { plugin: { name: 'untrusted-plugin' } } as unknown as HandlerContext
    expect(() => assertHostOwned(pluginCtx)).toThrowError(/HOST_ONLY_CAPABILITY/)
    const getDiffHandler = mockTransport.handlers.get(SessionOrchestrationEvents.getWorktreeDiff)!
    await expect(getDiffHandler({ sessionId: 's1' }, pluginCtx)).rejects.toThrowError(
      /HOST_ONLY_CAPABILITY/
    )

    // E02: Default MCP surface is strictly 6 core T3 tools (no whiteboard / schedule stub); contextual tools surface on demand.
    const defaultSpecs = selectOrchestrationMcpToolSpecs()
    expect(defaultSpecs.map((s) => s.name)).toEqual([...ORCHESTRATION_CORE_TOOL_NAMES])
    expect(defaultSpecs.map((s) => s.name)).not.toContain('tuff_board_read')
    expect(defaultSpecs.map((s) => s.name)).not.toContain('tuff_schedule_create')

    const contextualSpecs = selectOrchestrationMcpToolSpecs({
      hasOutputSchema: true,
      hasPendingChildQuestions: true,
      includeArtifacts: true
    })
    expect(contextualSpecs.map((s) => s.name)).toContain('tuff_session_submit_output')
    expect(contextualSpecs.map((s) => s.name)).toContain('tuff_question_answer')
    expect(contextualSpecs.map((s) => s.name)).toContain('tuff_artifact_put')

    // E03 & E04: Scheduler-decides-executor authority + monotonic permission ceiling enforcement.
    const lead = await moduleInstance.sessionBus.spawnSession(createHostHumanCaller(), {
      title: 'Lead Pi',
      executorProfileId: 'default-pi',
      role: 'lead',
      permissionMode: 'review'
    })
    const reviewCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: lead.sessionId,
      runGroupId: `rg_${lead.sessionId}`,
      permissionCeiling: 'review',
      hopDepth: 0
    }
    await expect(
      moduleInstance.taskDag.delegateTask(reviewCaller, {
        objective: 'Escalate permissions',
        executorProfileId: 'profile:cli:claude',
        permissionMode: 'workspace-write'
      })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.PermissionEscalationForbidden })

    const delegated = await moduleInstance.taskDag.delegateTask(reviewCaller, {
      objective: 'Run Claude review',
      executorProfileId: 'profile:cli:claude',
      permissionMode: 'review'
    })
    expect(readSchedulerProfileAuthority(dispatches.at(-1)?.invokeOptions)).toBe(
      'profile:cli:claude'
    )
    expect(delegated.status).toBe('dispatched')
  })

  it('E05: session-scoped Orchestrator MCP token suspend/resume keeps loopback URL & token stable without thrashing warm CLI pools', async () => {
    const mcpHost = new McpHostModule({
      internalPort: 0,
      isSessionOrchestrationEnabled: () => true
    })
    const fakeDispatcher = {
      getCapabilities: async () =>
        await moduleInstance.sessionBus.getCapabilities(createHostHumanCaller()),
      delegateTask: vi.fn(),
      getTaskStatus: vi.fn(),
      cancelTask: vi.fn(),
      spawnSession: vi.fn(),
      listSessions: vi.fn(),
      readSession: vi.fn(),
      sendSession: vi.fn(),
      submitOutput: vi.fn(),
      transferSession: vi.fn(),
      workerAsk: vi.fn(),
      withdrawQuestion: vi.fn(),
      readBoard: vi.fn(),
      updateBoard: vi.fn(),
      putArtifact: vi.fn(),
      getArtifact: vi.fn(),
      worktreeHandoff: vi.fn()
    }
    mcpHost.setOrchestrationDispatcher(fakeDispatcher as never)

    const scope1 = {
      callerSessionId: 'sess-warm-cli',
      callerRunId: 'run-1',
      permissionCeiling: 'workspace-write' as const,
      hopDepth: 0,
      runGroupId: 'rg-warm',
      environmentId: 'local'
    }
    const issued = await mcpHost.issueOrchestrationSessionToken(scope1)
    try {
      const listRes = await postMcpRpc(issued.url, issued.token, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list'
      })
      expect(listRes.status).toBe(200)
      const listedNames = (
        (listRes.json?.result as { tools?: Array<{ name: string }> })?.tools ?? []
      ).map((t) => t.name)
      expect(listedNames).toEqual([...ORCHESTRATION_CORE_TOOL_NAMES])

      // Suspend between turns -> idle CLI gets 401 while listener & token stay alive.
      expect(mcpHost.suspendOrchestrationSessionToken(issued.tokenId)).toBe(true)
      const suspendedRes = await postMcpRpc(issued.url, issued.token, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list'
      })
      expect(suspendedRes.status).toBe(401)

      // Resume for Turn 2 on same authority -> same URL & token reactivate cleanly!
      const resumed = await mcpHost.resumeOrchestrationSessionToken(issued.tokenId, {
        ...scope1,
        callerRunId: 'run-2'
      })
      expect(resumed?.url).toBe(issued.url)
      const resumedRes = await postMcpRpc(issued.url, issued.token, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/list'
      })
      expect(resumedRes.status).toBe(200)
    } finally {
      issued.revoke()
      await mcpHost.onDestroy()
    }
  })

  it('E06–E09: atomic CAS single-dispatch, DAG dependency + outputSchema chain, multi-wave isolation, and stale-attempt rejection', async () => {
    const lead = await moduleInstance.sessionBus.spawnSession(createHostHumanCaller(), {
      title: 'Lead DAG',
      executorProfileId: 'default-pi',
      role: 'lead',
      permissionMode: 'workspace-write'
    })
    const rg = `rg_${lead.sessionId}`
    const leadCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: lead.sessionId,
      runGroupId: rg,
      permissionCeiling: 'workspace-write',
      hopDepth: 0
    }

    // E06: Concurrent CAS claim dispatches one ready task exactly once.
    const manual = await moduleInstance.store.createTask({
      id: 'task-e06-cas',
      runGroupId: rg,
      parentSessionId: lead.sessionId,
      awaitsParentSessionId: lead.sessionId,
      objective: 'Single CAS dispatch',
      executorProfileId: 'default-pi',
      status: 'ready',
      hopDepth: 1
    })
    const [claimA, claimB] = await Promise.all([
      moduleInstance.taskDag.tryDispatchReadyTasks(lead.sessionId, rg),
      moduleInstance.taskDag.tryDispatchReadyTasks(lead.sessionId, rg)
    ])
    expect([...claimA, ...claimB]).toEqual([manual.task.id])

    // E09: Wrong expectedRunId settlement is rejected without settling task.
    const activeManual = (await moduleInstance.store.getTask(manual.task.id))!
    await moduleInstance.taskDag.completeTask(
      manual.task.id,
      { summary: 'Stale attempt' },
      { expectedRunId: 'run-stale-wrong' }
    )
    expect((await moduleInstance.store.getTask(manual.task.id))?.status).toBe('dispatched')

    await moduleInstance.taskDag.completeTask(
      manual.task.id,
      { summary: 'Wave 1 settled' },
      { expectedRunId: activeManual.latestRunId! }
    )
    expect((await moduleInstance.store.getTask(manual.task.id))?.status).toBe('completed')

    // E07 & E08: Wave 2 (T1 -> T2 with outputSchema) wakes parent with ONLY Wave 2 tasks (no Wave 1 leakage).
    const t1 = await moduleInstance.taskDag.delegateTask(leadCaller, {
      objective: 'Wave 2 step 1',
      executorProfileId: 'default-pi'
    })
    const t2 = await moduleInstance.taskDag.delegateTask(leadCaller, {
      objective: 'Wave 2 step 2',
      executorProfileId: 'profile:cli:codex',
      dependsOn: [t1.taskId],
      outputSchema: {
        type: 'object',
        required: ['ok'],
        additionalProperties: false,
        properties: { ok: { type: 'boolean' } }
      }
    })
    expect(t2.status).toBe('pending')

    await moduleInstance.taskDag.completeTask(t1.taskId, { summary: 'T1 ready' })
    const t2Dispatched = (await moduleInstance.store.getTask(t2.taskId))!
    expect(t2Dispatched.status).toBe('dispatched')

    await moduleInstance.sessionBus.submitOutput(
      {
        kind: 'session',
        sessionId: t2Dispatched.childSessionId!,
        runGroupId: rg,
        permissionCeiling: 'workspace-write',
        hopDepth: 1
      },
      { json: { ok: true } }
    )
    await moduleInstance.taskDag.completeTask(t2.taskId, { summary: 'T2 validated' })

    const wakeupDispatch = dispatches.filter((d) => d.dispatchKind === 'continuation_wakeup').at(-1)
    expect(wakeupDispatch?.upstreamTasks?.map((t) => t.taskId).sort()).toEqual(
      [t1.taskId, t2.taskId].sort()
    )
    expect(wakeupDispatch?.upstreamTasks?.map((t) => t.taskId)).not.toContain(manual.task.id)
  })

  it('E10–E13: blocking worker_ask human/parent/withdraw flows + live ToolGateway permission approval passthrough & expired fallback', async () => {
    const lead = await moduleInstance.sessionBus.spawnSession(createHostHumanCaller(), {
      title: 'Lead Inbox',
      executorProfileId: 'default-pi',
      role: 'lead',
      permissionMode: 'workspace-write'
    })
    const rg = `rg_${lead.sessionId}`
    const leadCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: lead.sessionId,
      runGroupId: rg,
      permissionCeiling: 'workspace-write',
      hopDepth: 0
    }
    const t1 = await moduleInstance.taskDag.delegateTask(leadCaller, {
      objective: 'Ask clarifications',
      executorProfileId: 'default-pi'
    })
    const workerCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: t1.childSessionId!,
      runGroupId: rg,
      permissionCeiling: 'workspace-write',
      hopDepth: 1
    }

    // E10: Blocking human question pauses run and resumes with fresh attempt on answer.
    const initialRunId = (await moduleInstance.store.getTask(t1.taskId))!.latestRunId!
    const { inboxItem: humanQ } = await moduleInstance.humanInbox.askQuestion(workerCaller, {
      question: 'Confirm target branch?',
      target: 'human',
      blocking: true
    })
    await new Promise((r) => setImmediate(r))
    expect(cancelledRuns).toContain(initialRunId)
    expect((await moduleInstance.store.getTask(t1.taskId))?.status).toBe('waiting_human')

    await moduleInstance.humanInbox.answerInboxQuestion(createHostHumanCaller(), {
      inboxItemId: humanQ.id,
      text: 'main'
    })
    const afterHuman = (await moduleInstance.store.getTask(t1.taskId))!
    expect(afterHuman.status).toBe('dispatched')
    expect(afterHuman.attemptCount).toBe(2)

    // E11: Parent-targeted question wakes parent; parent answers via answerInboxQuestion.
    const { inboxItem: parentQ } = await moduleInstance.humanInbox.askQuestion(workerCaller, {
      question: 'Keep backward compat?',
      target: 'parent',
      blocking: true
    })
    expect((await moduleInstance.store.getTask(t1.taskId))?.status).toBe('waiting_human')
    await moduleInstance.humanInbox.answerInboxQuestion(leadCaller, {
      inboxItemId: parentQ.id,
      text: 'Yes'
    })
    expect((await moduleInstance.store.getTask(t1.taskId))?.attemptCount).toBe(3)

    // E12: Withdrawing a pending blocking question unsticks waiting_human via onQuestionWithdrawn.
    const { inboxItem: withdrawQ } = await moduleInstance.humanInbox.askQuestion(workerCaller, {
      question: 'Never mind?',
      target: 'human',
      blocking: true
    })
    await moduleInstance.humanInbox.withdrawInboxQuestion(workerCaller, {
      inboxItemId: withdrawQ.id,
      reason: 'Resolved locally'
    })
    expect((await moduleInstance.store.getTask(t1.taskId))?.status).toBe('dispatched')
    expect((await moduleInstance.store.getTask(t1.taskId))?.attemptCount).toBe(4)

    // E13: Live ToolGateway permission approval passthrough (human-only) + expired fallback.
    liveConfirmations.set('confirm-live-e13', null)
    const permLive = await moduleInstance.humanInbox.createPermissionApproval({
      sessionId: t1.childSessionId!,
      taskId: t1.taskId,
      payload: {
        toolName: 'system.exec',
        risk: 'execute',
        summary: 'Run build script',
        confirmationId: 'confirm-live-e13'
      }
    })
    await expect(
      moduleInstance.humanInbox.resolvePermissionApprovalFromHost(workerCaller, {
        inboxItemId: permLive.id,
        approved: true
      })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.HumanApprovalRequired })

    const liveRes = await moduleInstance.humanInbox.resolvePermissionApprovalFromHost(
      createHostHumanCaller(),
      { inboxItemId: permLive.id, approved: true }
    )
    expect(liveRes.liveConfirmationSettled).toBe(true)
    expect(liveRes.status).toBe('settled_live')
    expect(liveConfirmations.get('confirm-live-e13')).toEqual({
      approved: true,
      remember: false
    })

    const permExpired = await moduleInstance.humanInbox.createPermissionApproval({
      sessionId: t1.childSessionId!,
      taskId: t1.taskId,
      payload: {
        toolName: 'system.exec',
        risk: 'execute',
        summary: 'Expired command',
        confirmationId: 'confirm-missing-e13'
      }
    })
    const expiredRes = await moduleInstance.humanInbox.resolvePermissionApprovalFromHost(
      createHostHumanCaller(),
      { inboxItemId: permExpired.id, approved: true }
    )
    expect(expiredRes.liveConfirmationSettled).toBe(false)
    expect(expiredRes.status).toBe('expired_no_live_request')
    expect(expiredRes.item.status).toBe('expired')
  })

  it('E14–E16: real Git worktree diff + secret redaction + enriched merge_back, cancel-last wakeup preserving dirty worktrees, and Herdr handed_off + honest resume', async () => {
    const repoRoot = join(tmpDir, 'repo')
    await execFileAsync('mkdir', ['-p', repoRoot])
    await initTempGitRepo(repoRoot)

    const worktreeManager = new GitWorktreeManager({
      baseDir: join(tmpDir, 'worktrees')
    })
    const secretVal = 'sk-acceptance-secret-123456'
    moduleInstance.setSecretProvider(() => [secretVal])

    const baseAdapter = moduleInstance.sessionBus.getAdapter()
    moduleInstance.setExecutionAdapter({
      ...baseAdapter,
      async acquireWorktree(opts) {
        const lease = await worktreeManager.acquireWorktree({
          runId: opts.runId ?? `run_${Date.now()}`,
          conversationId: opts.sessionId,
          repoRoot: opts.repoRoot,
          ...(opts.slug ? { branchPrefix: `tuff/${opts.slug}` } : {})
        })
        return {
          worktreeId: lease.worktreeId,
          worktreePath: lease.worktreePath,
          branch: lease.branchName ?? lease.baseRef
        }
      },
      async releaseWorktreeIfClean(worktreeId) {
        const st = await worktreeManager.inspectWorktree(worktreeId)
        if (st.dirty) return { removed: false, dirty: true }
        const rel = await worktreeManager.releaseWorktree(worktreeId, { force: false })
        return { removed: rel.removed, dirty: false }
      },
      async getWorktreeInfo(worktreeId) {
        const lease = worktreeManager.getLease(worktreeId)
        return lease
          ? { branch: lease.branchName ?? lease.baseRef, path: lease.worktreePath }
          : null
      },
      async getWorktreeDiff(worktreeId, options) {
        const diff = await worktreeManager.getWorktreeDiff(worktreeId, options)
        const lease = worktreeManager.getLease(worktreeId)
        return {
          worktreeId: diff.worktreeId,
          branch: diff.status.branchName ?? lease?.baseRef ?? diff.status.headCommit,
          dirty: diff.status.dirty,
          changedFiles: diff.status.changedFiles.map((file) => ({
            path: file.path,
            status: file.untracked ? '?' : file.kind,
            untracked: file.untracked
          })),
          patch: diff.patch,
          truncated: diff.truncated,
          byteLength: diff.byteLength
        }
      }
    })

    const lead = await moduleInstance.sessionBus.spawnSession(createHostHumanCaller(), {
      title: 'Lead Repo',
      executorProfileId: 'default-pi',
      role: 'lead',
      cwd: repoRoot
    })
    const rg = `rg_${lead.sessionId}`
    const leadCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: lead.sessionId,
      runGroupId: rg,
      permissionCeiling: 'workspace-write',
      hopDepth: 0
    }

    const dirtyTask = await moduleInstance.taskDag.delegateTask(leadCaller, {
      objective: 'Edit file in dirty worktree',
      executorProfileId: 'profile:cli:claude',
      worktree: { slug: 'dirty-edit' },
      cwd: repoRoot
    })
    const dirtySession = (await moduleInstance.store.getSessionRecord(dirtyTask.childSessionId!))!
    const dirtyLease = worktreeManager.getLease(dirtySession.worktreeId!)!
    await writeFile(
      join(dirtyLease.worktreePath, 'feature.ts'),
      `export const token = "${secretVal}"\n`,
      'utf8'
    )

    // E15: Real worktree diff redacts secrets + enriched merge_back includes real changed file & artifact.
    const diff = await moduleInstance.sessionBus.getWorktreeDiff(createHostHumanCaller(), {
      sessionId: dirtyTask.childSessionId!
    })
    expect(diff.dirty).toBe(true)
    expect(diff.changedFiles.map((f) => f.path)).toContain('feature.ts')
    expect(diff.patch).not.toContain(secretVal)
    expect(diff.patch).toContain('[REDACTED]')

    const merged = await moduleInstance.sessionBus.transferSession(createHostHumanCaller(), {
      action: 'merge_back',
      sourceSessionId: dirtyTask.childSessionId!,
      targetSessionId: lead.sessionId
    })
    expect(merged.worktreeDiff?.changedFileCount).toBe(1)
    expect(merged.artifactIds?.length).toBe(1)

    // E16: Herdr `handed_off` state + honest CLI resume reporting for opencode/gemini/kiro.
    await moduleInstance.markSessionHandedOff(dirtyTask.childSessionId!, {
      address: 't99',
      mode: 'herdr'
    })
    expect(moduleInstance.isSessionHandedOff(dirtyTask.childSessionId!)).toBe(true)
    expect(
      buildZeroInterferenceCliArgv({ kind: 'opencode', nativeSessionId: 'sess-1' }).resumed
    ).toBe(false)
    expect(
      buildZeroInterferenceCliArgv({ kind: 'claude', nativeSessionId: 'sess-1' }).resumed
    ).toBe(true)

    // E14: Cancelling last awaiting task wakes parent while preserving dirty worktree!
    const wakeupsBefore = dispatches.filter((d) => d.dispatchKind === 'continuation_wakeup').length
    await moduleInstance.taskDag.cancelTask(createHostHumanCaller(), {
      taskId: dirtyTask.taskId,
      reason: 'Stop dirty task'
    })
    expect(dispatches.filter((d) => d.dispatchKind === 'continuation_wakeup').length).toBe(
      wakeupsBefore + 1
    )
    expect(worktreeManager.getLease(dirtySession.worktreeId!)).not.toBeNull()
    await worktreeManager.releaseWorktree(dirtySession.worktreeId!, { force: true })
  })

  it('E17–E20: crash recovery, Settings budget normalization, sync privacy isolation, O(1) batch listSessions, and pending-first Inbox pagination', async () => {
    // E18: Settings budget clamping + defaults.
    expect(
      normalizeSessionOrchestrationSettings({
        defaultLeadExecutorProfileId: 'profile:cli:claude',
        maxConcurrentChildren: 99,
        maxAutoTurnsWithoutHuman: 1
      })
    ).toEqual({
      defaultLeadExecutorProfileId: 'profile:cli:claude',
      maxConcurrentChildren: 8,
      maxAutoTurnsWithoutHuman: 2
    })

    // E17: Startup crash reconciliation converges dead dispatched runs & rehydrates budgets.
    const lead = await moduleInstance.sessionBus.spawnSession(createHostHumanCaller(), {
      title: 'Lead Crash',
      executorProfileId: 'default-pi',
      role: 'lead'
    })
    await moduleInstance.store.createTask({
      id: 'task-e17-dead',
      runGroupId: `rg_${lead.sessionId}`,
      parentSessionId: lead.sessionId,
      awaitsParentSessionId: lead.sessionId,
      objective: 'Crashed worker',
      executorProfileId: 'default-pi',
      status: 'dispatched',
      latestRunId: 'run-dead-e17',
      attemptCount: 2,
      hopDepth: 1
    })
    const reconcile = await moduleInstance.reconcileOnStartup({
      getRunRecord: async () => ({ status: 'interrupted', error: 'SIGKILL' }),
      isLiveConfirmation: () => false
    })
    expect(reconcile.interruptedTaskIds).toContain('task-e17-dead')
    expect((await moduleInstance.store.getTask('task-e17-dead'))?.status).toBe('failed')

    // E19: Cloud-sync snapshot strips orchestration internal turns and metadata.
    const syncSnapshot = toConversationSyncSnapshot({
      id: lead.sessionId,
      projectId: null,
      title: 'Lead Sync',
      createdAt: 1,
      updatedAt: 2,
      messages: [
        { id: 'u1', seq: 0, role: 'user', content: 'Hello', status: 'complete', createdAt: 1 },
        {
          id: 'int-1',
          seq: 1,
          role: 'user',
          content: '[Orchestration Invocation Continuation]',
          status: 'complete',
          createdAt: 2,
          meta: { orchestrationInternal: true, dispatchKind: 'continuation_wakeup' }
        },
        {
          id: 'a1',
          seq: 2,
          role: 'assistant',
          content: 'Final reply',
          status: 'complete',
          createdAt: 3,
          meta: { provider: 'openai', runGroupId: 'rg_1', taskId: 't1' }
        }
      ]
    })
    expect(syncSnapshot.messages.map((m) => m.id)).toEqual(['u1', 'a1'])
    expect(syncSnapshot.messages[1]?.meta).toEqual({ provider: 'openai' })

    // E20: O(1) batch listSessions + pending-first Inbox pagination (`offset`/`hasMore`/`nextOffset`).
    const workers = await Promise.all(
      [1, 2, 3, 4].map((idx) =>
        moduleInstance.sessionBus.spawnSession(createHostHumanCaller(), {
          title: `Batch Worker ${idx}`,
          executorProfileId: 'default-pi',
          role: 'worker',
          parentSessionId: lead.sessionId
        })
      )
    )
    const batchSpy = vi.spyOn(moduleInstance.store, 'countPendingInboxItemsBySessions')
    const singleSpy = vi.spyOn(moduleInstance.store, 'countPendingInboxItems')
    const listed = await moduleInstance.sessionBus.listSessions(createHostHumanCaller(), {
      parentSessionId: lead.sessionId
    })
    expect(listed.sessions.length).toBe(4)
    expect(batchSpy).toHaveBeenCalledTimes(1)
    expect(singleSpy).not.toHaveBeenCalled()

    // Create 1 resolved + 3 pending inbox items; page 1 (limit=2) returns the 2 newest pending
    // items. Resolving page 1 item A before continuing MUST NOT skip pending item C when using
    // `nextCursor` keyset continuation, AND creating a nonblocking inbox item must advance
    // `summaryRevision` even when the session row's `updatedAt` does not change.
    const baselineListed = await moduleInstance.sessionBus.listSessions(createHostHumanCaller(), {
      parentSessionId: lead.sessionId
    })
    const baselineRev = baselineListed.sessions[0]?.summaryRevision ?? 0

    const createdItems: string[] = []
    for (let idx = 0; idx < 4; idx += 1) {
      clockMs += 100
      const created = await moduleInstance.humanInbox.createPermissionApproval({
        sessionId: workers[idx]!.sessionId,
        payload: {
          toolName: 'fs.write',
          risk: 'write',
          summary: `Item ${idx}`,
          confirmationId: `c-${idx}`
        }
      })
      createdItems.push(created.id)
      if (idx === 0) {
        await moduleInstance.humanInbox.syncMirroredPermissionSettlement(created.id, 'expired')
      }
    }
    const afterInboxListed = await moduleInstance.sessionBus.listSessions(createHostHumanCaller(), {
      parentSessionId: lead.sessionId
    })
    expect(afterInboxListed.sessions[0]?.summaryRevision ?? 0).toBeGreaterThan(baselineRev)

    const page1 = await moduleInstance.humanInbox.listInbox({ limit: 2 })
    expect(page1.items).toHaveLength(2)
    expect(page1.items.every((item) => item.status === 'pending')).toBe(true)
    expect(page1.pendingCount).toBe(3)
    expect(page1.totalCount).toBe(4)
    expect(page1.hasMore).toBe(true)
    expect(page1.nextCursor).toBeTruthy()

    // Resolve the first item on page 1 (shifting pending-first order); keyset cursor MUST still
    // deliver the 3rd pending item (`createdItems[1]`) without skipping it, and cursor responses
    // MUST NOT emit a reset `nextOffset`.
    await moduleInstance.humanInbox.syncMirroredPermissionSettlement(
      page1.items[0]!.id,
      'withdrawn'
    )
    const page2 = await moduleInstance.humanInbox.listInbox({ limit: 1, cursor: page1.nextCursor! })
    expect(
      page2.items.some((item) => item.id === createdItems[1] && item.status === 'pending')
    ).toBe(true)
    expect(page2.hasMore).toBe(true)
    expect(page2.nextOffset).toBeNull()
    expect(page2.nextCursor).toBeTruthy()
    expect(page2.pendingCount).toBe(2)

    // Verify `buildSessionSummariesBatch` re-reads fresh session state inside the revision-checked
    // read even when invoked with a stale `StoredOrchestrationSession` snapshot.
    const staleWorkerSnapshot = await moduleInstance.store.getSessionRecord(workers[0]!.sessionId)
    expect(staleWorkerSnapshot).not.toBeNull()
    await moduleInstance.store.updateSessionMetadata(workers[0]!.sessionId, { state: 'failed' })
    const [projectedWorker] = await moduleInstance.sessionBus.buildSessionSummariesBatch([
      staleWorkerSnapshot!
    ])
    expect(projectedWorker?.state).toBe('failed')
  })
})
