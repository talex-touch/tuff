import type { Client } from '@libsql/client'
import type { CliRuntimeStreamEvent } from '@talex-touch/tuff-intelligence'
import type { AiSessionHistoryMessage } from '@talex-touch/utils/types/ai-orchestrator'
import type { MainDatabase } from '../../db/db-write'
import type { PiRuntimeStartPayload } from '../ai/pi-agent-runtime-protocol'
import type { CliNativeSessionRecord, CliNativeSessionStore } from '../ai/cli-runtime/types'
import { mkdtemp, rm } from 'node:fs/promises'
import { Buffer } from 'node:buffer'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@libsql/client'
import { ClaudeStreamClient, CodexAppServerClient } from '@talex-touch/tuff-intelligence'
import { SessionOrchestrationEvents } from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import { SessionOrchestrationErrorCode } from '@talex-touch/utils/types/session-orchestration'
import { asc, eq } from 'drizzle-orm'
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

import * as schema from '../../db/schema'
import { CliAgentRuntimeHost } from '../ai/cli-runtime/cli-agent-runtime-host'
import {
  CLAUDE_CLI_PROFILE_ID,
  CLAUDE_CLI_PROVIDER_ID,
  CODEX_CLI_PROFILE_ID,
  CODEX_CLI_PROVIDER_ID
} from '../ai/providers/pi-cli-runtime'
import {
  executeOrchestrationMcpTool,
  type OrchestrationMcpDispatcher
} from '../mcp-host/orchestrator-mcp-tools'
import type { SessionTokenScope } from '../mcp-host/session-token-registry'
import {
  buildBuiltinExecutorDescriptors,
  createHostHumanCaller,
  SessionOrchestrationModule,
  type OrchestrationCallerContext,
  type SessionDispatchRequest,
  type SessionExecutionAdapter,
  type SessionOrchestrationTransport
} from './index'
import { toSessionCallerContext } from './orchestration-wiring'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)

const LIVE_SECRET = 'tuff_orch_secret_cross_space_9f8e7d6c5b4a'

function createMockTransport() {
  const broadcasts: Array<{ event: unknown; payload: unknown }> = []
  const transport: SessionOrchestrationTransport = {
    on() {
      return () => undefined
    },
    broadcast(event, payload) {
      broadcasts.push({ event, payload })
    }
  }
  return { transport, broadcasts }
}

function createMcpDispatcherForBus(mod: SessionOrchestrationModule): OrchestrationMcpDispatcher {
  const unsupported = async () => {
    throw new Error('UNSUPPORTED_IN_TEST')
  }
  return {
    getCapabilities: async (caller, input) =>
      await mod.sessionBus.getCapabilities(toSessionCallerContext(caller), input),
    delegateTask: async (caller, input) =>
      await mod.taskDag.delegateTask(toSessionCallerContext(caller), input),
    getTaskStatus: unsupported as OrchestrationMcpDispatcher['getTaskStatus'],
    cancelTask: async (caller, input) =>
      await mod.taskDag.cancelTask(toSessionCallerContext(caller), input),
    listProjects: async (caller) =>
      await mod.sessionBus.listProjects(toSessionCallerContext(caller)),
    spawnSession: async (caller, input) =>
      await mod.sessionBus.spawnSession(toSessionCallerContext(caller), input),
    listSessions: async (caller, input) =>
      await mod.sessionBus.listSessions(toSessionCallerContext(caller), input),
    searchSessions: async (caller, input) =>
      await mod.sessionBus.searchSessions(toSessionCallerContext(caller), input),
    readSession: async (caller, input) =>
      await mod.sessionBus.readSession(toSessionCallerContext(caller), input),
    sendSession: async (caller, input) =>
      await mod.sessionBus.sendSession(toSessionCallerContext(caller), input),
    waitSession: async (caller, input, signal) =>
      await mod.sessionBus.waitSession(toSessionCallerContext(caller), input, signal),
    configureSession: async (caller, input) =>
      await mod.sessionBus.configureSession(toSessionCallerContext(caller), input),
    submitOutput: async (caller, input) =>
      await mod.sessionBus.submitOutput(toSessionCallerContext(caller), input),
    transferSession: unsupported as OrchestrationMcpDispatcher['transferSession'],
    workerAsk: unsupported as OrchestrationMcpDispatcher['workerAsk'],
    withdrawQuestion: unsupported as OrchestrationMcpDispatcher['withdrawQuestion'],
    answerQuestion: unsupported as OrchestrationMcpDispatcher['answerQuestion'],
    readBoard: unsupported as OrchestrationMcpDispatcher['readBoard'],
    updateBoard: unsupported as OrchestrationMcpDispatcher['updateBoard'],
    putArtifact: unsupported as OrchestrationMcpDispatcher['putArtifact'],
    getArtifact: unsupported as OrchestrationMcpDispatcher['getArtifact'],
    worktreeHandoff: unsupported as OrchestrationMcpDispatcher['worktreeHandoff']
  }
}

function makeFakeCliClient(options: {
  protocol: 'codex-app-server' | 'claude-stream-json'
  sessionId: string
  onPrompt: (prompt: unknown) => AsyncIterable<CliRuntimeStreamEvent>
}) {
  let closed = false
  const createSession = vi.fn(async (sessionOpts?: Record<string, unknown>) => ({
    sessionId: options.sessionId,
    nativeSessionId: options.sessionId,
    protocol: options.protocol,
    promptStream: (prompt: unknown) => options.onPrompt(prompt),
    cancel: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    capturedSessionOpts: sessionOpts
  }))
  const client = {
    protocol: options.protocol,
    agentInfo: { name: options.protocol, version: '1.0.0' },
    isClosed: vi.fn(() => closed),
    stderrTail: vi.fn(() => ''),
    on: vi.fn(),
    off: vi.fn(),
    createSession,
    close: vi.fn(async () => {
      closed = true
    })
  }
  return { client, createSession }
}

describe('Cross-space orchestration & CLI handoff seam integration (Round 2A + 2B)', () => {
  let tmpDir: string
  let client: Client
  let db: MainDatabase
  let dispatches: SessionDispatchRequest[]
  let activeRuns: Set<string>
  let mockTransport: ReturnType<typeof createMockTransport>
  let moduleInstance: SessionOrchestrationModule
  let executionAdapter: SessionExecutionAdapter

  beforeEach(async () => {
    vi.restoreAllMocks()
    tmpDir = await mkdtemp(join(tmpdir(), 'tuff-cross-space-'))
    client = createClient({ url: `file:${join(tmpDir, 'cross.sqlite')}` })
    db = drizzle(client, { schema })
    await migrate(db, { migrationsFolder: MIGRATIONS })
    dispatches = []
    activeRuns = new Set()
    mockTransport = createMockTransport()

    const now = Date.now()
    await db.insert(schema.projects).values([
      {
        id: 'proj-alpha',
        rootPath: join(tmpDir, 'alpha'),
        name: 'Alpha Space',
        pinned: false,
        archived: false,
        createdAt: now,
        updatedAt: now,
        lastOpenedAt: now
      },
      {
        id: 'proj-beta',
        rootPath: join(tmpDir, 'beta'),
        name: 'Beta Space',
        pinned: false,
        archived: false,
        createdAt: now,
        updatedAt: now,
        lastOpenedAt: now
      }
    ])

    let runSeq = 0
    const adapter: SessionExecutionAdapter = {
      async listExecutors(environmentId = 'local') {
        return buildBuiltinExecutorDescriptors(environmentId)
      },
      async dispatchSession(request) {
        dispatches.push(request)
        runSeq += 1
        const runId = `run-cs-${runSeq}`
        return {
          accepted: true,
          mode: request.mode,
          runId,
          queueId: request.mode === 'queue' ? `q-${runSeq}` : null
        }
      },
      async cancelRun(runId) {
        activeRuns.delete(runId)
        return true
      },
      isRunActive(runId) {
        return activeRuns.has(runId)
      }
    }
    executionAdapter = adapter

    moduleInstance = new SessionOrchestrationModule({
      storeOptions: {
        getDb: () => db,
        scheduleWrite: async (_label, op) => await op()
      },
      artifactBaseDir: join(tmpDir, 'artifacts'),
      adapter,
      isEnabled: () => true,
      getSecrets: () => [LIVE_SECRET],
      transport: mockTransport.transport,
      isIdlePaused: () => true
    })
    moduleInstance.onInit({} as never)
  })

  afterEach(async () => {
    await moduleInstance.onDestroy()
    client.close()
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('hardens Round 3A search, wait, configure, and newest-first boundaries', async () => {
    const human = createHostHumanCaller()
    const session = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Round 3A multiline',
      projectId: 'proj-alpha',
      executorProfileId: 'default-pi',
      role: 'peer',
      permissionMode: 'review'
    })
    await appendMessages(session.session.sessionId, [
      { role: 'user', content: 'first line\nsecond line' },
      { role: 'assistant', content: 'assistant line\nnext line' }
    ])
    const messages = await moduleInstance.sessionBus.readSession(human, {
      sessionId: session.session.sessionId,
      newestFirst: true,
      maxChars: 4000
    })
    expect(messages.content.indexOf('[#1 assistant]')).toBeLessThan(
      messages.content.indexOf('[#0 user]')
    )
    expect(messages.content).toContain('assistant line\nnext line')
    const activity = await moduleInstance.sessionBus.readSession(human, {
      sessionId: session.session.sessionId,
      view: 'activity',
      newestFirst: true
    })
    expect(() => JSON.parse(activity.content)).not.toThrow()

    await moduleInstance.sessionBus.updateSessionState(session.session.sessionId, {
      state: 'waiting_human',
      activeRunId: null
    })
    await expect(
      moduleInstance.sessionBus.waitSession(human, {
        sessionId: session.session.sessionId,
        timeoutMs: 30_000
      })
    ).resolves.toMatchObject({
      settled: false,
      state: 'waiting_human',
      next: expect.stringContaining('Waiting for human or parent guidance')
    })

    await db
      .update(schema.conversationWorkspaces)
      .set({
        settingsJson: JSON.stringify({
          mode: 'agent',
          providerId: 'legacy-provider',
          model: 'legacy-model'
        })
      })
      .where(eq(schema.conversationWorkspaces.conversationId, session.session.sessionId))
    await moduleInstance.sessionBus.configureSession(human, {
      sessionId: session.session.sessionId,
      reasoningEffort: 'high'
    })
    const [configured] = await db
      .select({ settingsJson: schema.conversationWorkspaces.settingsJson })
      .from(schema.conversationWorkspaces)
      .where(eq(schema.conversationWorkspaces.conversationId, session.session.sessionId))
    const settings = JSON.parse(configured!.settingsJson!) as Record<string, unknown>
    expect(settings.providerId).toBe('legacy-provider')
    expect(settings.model).toBe('legacy-model')

    const messageSpy = vi.spyOn(moduleInstance.store, 'listConversationMessages')
    const search = await moduleInstance.sessionBus.searchSessions(human, {
      query: 'Round 3A multiline',
      projectId: 'proj-alpha',
      limit: 10
    })
    expect(search.sessions.map((item) => item.sessionId)).toContain(session.session.sessionId)
    expect(messageSpy).not.toHaveBeenCalled()
    messageSpy.mockRestore()

    let queued = true
    executionAdapter.hasQueuedSessionInput = () => queued
    await moduleInstance.sessionBus.updateSessionState(session.session.sessionId, {
      state: 'working',
      activeRunId: 'queued-run'
    })
    await expect(
      moduleInstance.sessionBus.waitSession(human, {
        sessionId: session.session.sessionId,
        runId: 'queued-run',
        timeoutMs: 0
      })
    ).resolves.toMatchObject({ settled: false, runId: 'queued-run' })
  })

  it('hardens Round 3B projected waiting_human wait, ceiling-safe project search & chunked message scan, and filtered listSessions task visibility', async () => {
    const human = createHostHumanCaller()
    const lead = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Alpha Lead Orchestrator',
      projectId: 'proj-alpha',
      executorProfileId: CLAUDE_CLI_PROFILE_ID,
      role: 'lead',
      permissionMode: 'review'
    })
    const worker = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Alpha Worker Child',
      projectId: 'proj-alpha',
      executorProfileId: CODEX_CLI_PROFILE_ID,
      role: 'worker',
      permissionMode: 'review'
    })
    const privLead = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Alpha Full Privileged Lead',
      projectId: 'proj-alpha',
      executorProfileId: CLAUDE_CLI_PROFILE_ID,
      role: 'lead',
      permissionMode: 'full'
    })
    const betaLead = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Beta Other Space Lead',
      projectId: 'proj-beta',
      executorProfileId: CLAUDE_CLI_PROFILE_ID,
      role: 'lead',
      permissionMode: 'review'
    })

    const reviewCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: lead.session.sessionId,
      permissionCeiling: 'review',
      hopDepth: 0
    }

    // 1. Projected waiting_human fast return: underlying workspace stays `running` (`working`) with an
    //    active runId while a waiting_human task + pending inbox item blocks the worker -> waitSession
    //    must return immediately (< 1s, NOT 30s!) with `{ settled: false, state: 'waiting_human' }`.
    const now = Date.now()
    await moduleInstance.sessionBus.updateSessionState(worker.session.sessionId, {
      state: 'working',
      activeRunId: 'live-blocked-run'
    })
    activeRuns.add('live-blocked-run')
    await db.insert(schema.orchestrationTasks).values({
      id: 'task-wait-human-proj',
      runGroupId: 'grp-r3b',
      parentSessionId: lead.session.sessionId,
      childSessionId: worker.session.sessionId,
      executorProfileId: CODEX_CLI_PROFILE_ID,
      objective: 'Needs human input',
      status: 'waiting_human',
      hopDepth: 1,
      dependsOnJson: '[]',
      artifactIdsJson: '[]',
      createdAt: now,
      updatedAt: now
    })
    await moduleInstance.store.createInboxItem({
      sessionId: worker.session.sessionId,
      taskId: 'task-wait-human-proj',
      kind: 'human_question',
      payload: { question: 'SQLite or Postgres?', target: 'human', blocking: true }
    })

    const waitStart = Date.now()
    const waitResult = await moduleInstance.sessionBus.waitSession(reviewCaller, {
      sessionId: worker.session.sessionId,
      runId: 'live-blocked-run',
      timeoutMs: 30_000
    })
    expect(Date.now() - waitStart).toBeLessThan(1_000)
    expect(waitResult).toMatchObject({
      settled: false,
      state: 'waiting_human',
      next: expect.stringContaining('Waiting for human or parent guidance')
    })
    activeRuns.delete('live-blocked-run')

    // 2. listSessions task visibility under narrowing filters (`includeSubagents: false`, `role: 'lead'`,
    //    `titleContains`): lead's delegated worker task stays visible while higher-ceiling & cross-project
    //    tasks stay hidden and cannot starve the SQL limit.
    await db.insert(schema.orchestrationTasks).values([
      {
        id: 'task-priv-starve-1',
        runGroupId: 'grp-r3b-priv',
        parentSessionId: privLead.session.sessionId,
        childSessionId: null,
        executorProfileId: CLAUDE_CLI_PROFILE_ID,
        objective: 'Full priv task 1',
        status: 'pending',
        hopDepth: 1,
        dependsOnJson: '[]',
        artifactIdsJson: '[]',
        createdAt: now + 10,
        updatedAt: now + 10
      },
      {
        id: 'task-priv-starve-2',
        runGroupId: 'grp-r3b-priv',
        parentSessionId: privLead.session.sessionId,
        childSessionId: null,
        executorProfileId: CLAUDE_CLI_PROFILE_ID,
        objective: 'Full priv task 2',
        status: 'pending',
        hopDepth: 1,
        dependsOnJson: '[]',
        artifactIdsJson: '[]',
        createdAt: now + 11,
        updatedAt: now + 11
      },
      {
        id: 'task-beta-other-proj',
        runGroupId: 'grp-r3b-beta',
        parentSessionId: betaLead.session.sessionId,
        childSessionId: null,
        executorProfileId: CLAUDE_CLI_PROFILE_ID,
        objective: 'Beta space task',
        status: 'pending',
        hopDepth: 1,
        dependsOnJson: '[]',
        artifactIdsJson: '[]',
        createdAt: now + 12,
        updatedAt: now + 12
      }
    ])

    const filteredList = await moduleInstance.sessionBus.listSessions(reviewCaller, {
      includeSubagents: false,
      role: 'lead',
      titleContains: 'Alpha Lead',
      limit: 2
    })
    expect(filteredList.sessions.map((s) => s.sessionId)).toEqual([lead.session.sessionId])
    expect(filteredList.tasks.map((t) => t.id)).toContain('task-wait-human-proj')
    expect(filteredList.tasks.map((t) => t.id)).not.toContain('task-priv-starve-1')
    expect(filteredList.tasks.map((t) => t.id)).not.toContain('task-beta-other-proj')

    // 3. searchSessions project-name match under ceiling: even when higher-privilege ('full') sessions
    //    occupy the top `limit` rows of SQL `searchSessionRecords`, visible project-name matches still appear.
    for (let i = 0; i < 4; i += 1) {
      await moduleInstance.sessionBus.spawnSession(human, {
        title: `Beta Full Admin ${i}`,
        projectId: 'proj-beta',
        executorProfileId: CLAUDE_CLI_PROFILE_ID,
        role: 'peer',
        permissionMode: 'full'
      })
    }
    const betaSearch = await moduleInstance.sessionBus.searchSessions(reviewCaller, {
      query: 'Beta Space',
      allProjects: true,
      limit: 2
    })
    expect(betaSearch.sessions.map((s) => s.sessionId)).toContain(betaLead.session.sessionId)
    expect(betaSearch.sessions.every((s) => s.permissionCeiling !== 'full')).toBe(true)

    // 4. searchSessions bounded chunked message scan with early exit: with 22 matching sessions and
    //    `limit: 2`, it stops after the first 16-session batch instead of reading all 22+ histories.
    for (let i = 0; i < 22; i += 1) {
      const peer = await moduleInstance.sessionBus.spawnSession(human, {
        title: `Batch Peer ${i}`,
        projectId: 'proj-alpha',
        executorProfileId: CODEX_CLI_PROFILE_ID,
        role: 'peer',
        permissionMode: 'review'
      })
      await appendMessages(peer.session.sessionId, [
        { role: 'user', content: `chunked_body_needle_${i} shared_chunk_needle` }
      ])
    }
    const msgSpy = vi.spyOn(moduleInstance.store, 'listConversationMessages')
    const bodySearch = await moduleInstance.sessionBus.searchSessions(reviewCaller, {
      query: 'shared_chunk_needle',
      projectId: 'proj-alpha',
      limit: 2
    })
    expect(bodySearch.sessions).toHaveLength(2)
    expect(msgSpy.mock.calls.length).toBeLessThanOrEqual(16)
    msgSpy.mockRestore()
  })

  async function appendMessages(
    conversationId: string,
    entries: Array<{ role: 'user' | 'assistant'; content: string }>
  ): Promise<void> {
    const existing = await db
      .select({ seq: schema.conversationMessages.seq })
      .from(schema.conversationMessages)
      .where(eq(schema.conversationMessages.conversationId, conversationId))
      .orderBy(asc(schema.conversationMessages.seq))
    let seq = existing.length > 0 ? existing.at(-1)!.seq + 1 : 0
    const now = Date.now()
    for (const entry of entries) {
      await db.insert(schema.conversationMessages).values({
        id: `msg-${conversationId}-${seq}`,
        conversationId,
        seq,
        role: entry.role,
        content: entry.content,
        status: 'complete',
        createdAt: now + seq
      })
      seq += 1
    }
  }

  it('enforces cross-space project discovery, list filters/cursor, search security/wildcards/non-starvation, and read pagination', async () => {
    const human = createHostHumanCaller()
    const dispatcher = createMcpDispatcherForBus(moduleInstance)
    const signal = new AbortController().signal

    // Seed sessions across proj-alpha and proj-beta with varying roles and permission ceilings.
    const alphaLead = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Alpha 100%_exact Lead',
      projectId: 'proj-alpha',
      executorProfileId: CLAUDE_CLI_PROFILE_ID,
      role: 'lead',
      permissionMode: 'review'
    })
    const alphaDecoy = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Alpha 1000Xexact Decoy',
      projectId: 'proj-alpha',
      executorProfileId: CODEX_CLI_PROFILE_ID,
      role: 'peer',
      permissionMode: 'review'
    })
    const alphaWorker = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Alpha Subagent Worker',
      projectId: 'proj-alpha',
      executorProfileId: CODEX_CLI_PROFILE_ID,
      role: 'worker',
      permissionMode: 'read-only'
    })
    const alphaPrivileged = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Alpha Secret Admin',
      projectId: 'proj-alpha',
      executorProfileId: CLAUDE_CLI_PROFILE_ID,
      role: 'peer',
      permissionMode: 'full'
    })
    const betaPeer = await moduleInstance.sessionBus.spawnSession(human, {
      title: `Beta Cross-Space Peer ${LIVE_SECRET}`,
      projectId: 'proj-beta',
      executorProfileId: CODEX_CLI_PROFILE_ID,
      role: 'peer',
      permissionMode: 'review'
    })

    // Seed messages: chatty alphaDecoy (60 messages) + secret inside betaPeer + exact wildcard marker in alphaLead.
    await appendMessages(
      alphaDecoy.session.sessionId,
      Array.from({ length: 60 }, (_, i) => ({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `Chatty noise message #${i} needle_common_term`
      }))
    )
    await appendMessages(alphaLead.session.sessionId, [
      { role: 'user', content: 'Check literal 100%_exact marker and needle_common_term' },
      { role: 'assistant', content: `Done with literal 100%_exact and secret=${LIVE_SECRET}` }
    ])
    await appendMessages(betaPeer.session.sessionId, [
      { role: 'user', content: 'Beta turn 1: 👋 hello emoji boundary' },
      { role: 'assistant', content: `Beta turn 2: secret token is ${LIVE_SECRET}` },
      { role: 'user', content: 'Beta turn 3: needle_common_term found in beta' }
    ])
    await appendMessages(alphaPrivileged.session.sessionId, [
      { role: 'user', content: 'Privileged full-mode needle_common_term' }
    ])

    const callerScope: SessionTokenScope = {
      callerSessionId: alphaLead.session.sessionId,
      callerRunId: 'run-alpha-1',
      permissionCeiling: 'review',
      hopDepth: 0,
      runGroupId: 'grp-1',
      environmentId: 'local'
    }

    // 1. tuff_project_list lists both Alpha Space and Beta Space.
    const projectsRes = await executeOrchestrationMcpTool(
      'tuff_project_list',
      {},
      callerScope,
      dispatcher,
      signal
    )
    expect(projectsRes.isError).toBe(false)
    const parsedProjects = JSON.parse(projectsRes.output) as {
      projects: Array<{ id: string; name: string }>
    }
    expect(parsedProjects.projects.map((p) => p.id)).toEqual(['proj-alpha', 'proj-beta'])

    // 2. tuff_session_list defaults to caller's project, hides 'full' privileged session, and filters subagents/titleContains/cursor.
    const defaultListRes = await executeOrchestrationMcpTool(
      'tuff_session_list',
      { includeSubagents: false },
      callerScope,
      dispatcher,
      signal
    )
    expect(defaultListRes.isError).toBe(false)
    const defaultIds = (
      JSON.parse(defaultListRes.output) as { sessions: Array<{ sessionId: string }> }
    ).sessions.map((s) => s.sessionId)
    expect(defaultIds).toContain(alphaLead.session.sessionId)
    expect(defaultIds).toContain(alphaDecoy.session.sessionId)
    expect(defaultIds).not.toContain(alphaWorker.session.sessionId)
    expect(defaultIds).not.toContain(alphaPrivileged.session.sessionId)
    expect(defaultIds).not.toContain(betaPeer.session.sessionId)

    // allProjects: true + includeSubagents: true + cursor pagination
    const page1Res = await executeOrchestrationMcpTool(
      'tuff_session_list',
      { allProjects: true, includeSubagents: true, limit: 2 },
      callerScope,
      dispatcher,
      signal
    )
    const page1 = JSON.parse(page1Res.output) as {
      sessions: Array<{ sessionId: string; title: string }>
      nextCursor: string | null
    }
    expect(page1.sessions).toHaveLength(2)
    expect(page1.nextCursor).toBe('2')

    const page2Res = await executeOrchestrationMcpTool(
      'tuff_session_list',
      { allProjects: true, includeSubagents: true, limit: 2, cursor: page1.nextCursor! },
      callerScope,
      dispatcher,
      signal
    )
    const page2 = JSON.parse(page2Res.output) as {
      sessions: Array<{ sessionId: string; title: string }>
    }
    const allListedIds = [...page1.sessions, ...page2.sessions].map((s) => s.sessionId)
    expect(allListedIds).toContain(betaPeer.session.sessionId)
    expect(allListedIds).toContain(alphaWorker.session.sessionId)
    expect(allListedIds).not.toContain(alphaPrivileged.session.sessionId)
    // Title containing live secret must be redacted in list output.
    const betaListed = [...page1.sessions, ...page2.sessions].find(
      (s) => s.sessionId === betaPeer.session.sessionId
    )
    expect(betaListed?.title).not.toContain(LIVE_SECRET)
    expect(betaListed?.title).toContain('[REDACTED]')

    // titleContains escapes SQL LIKE wildcards (`%` and `_`).
    const literalTitleRes = await executeOrchestrationMcpTool(
      'tuff_session_list',
      { titleContains: '100%_exact', includeSubagents: true },
      callerScope,
      dispatcher,
      signal
    )
    const literalTitleIds = (
      JSON.parse(literalTitleRes.output) as { sessions: Array<{ sessionId: string }> }
    ).sessions.map((s) => s.sessionId)
    expect(literalTitleIds).toEqual([alphaLead.session.sessionId])

    // 3. tuff_session_search: wildcard escaping, secret oracle rejection, permission ceiling, chatty-session non-starvation, project name match.
    const wildcardSearch = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_search',
          { query: '100%_exact', allProjects: true },
          callerScope,
          dispatcher,
          signal
        )
      ).output
    ) as { sessions: Array<{ sessionId: string }> }
    expect(wildcardSearch.sessions.map((s) => s.sessionId)).toEqual([alphaLead.session.sessionId])

    // Secret oracle: querying active secret in message OR title MUST return zero matches!
    const secretOracle = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_search',
          { query: LIVE_SECRET, allProjects: true, includeSubagents: true },
          callerScope,
          dispatcher,
          signal
        )
      ).output
    ) as { sessions: Array<{ sessionId: string }> }
    expect(secretOracle.sessions).toEqual([])

    // Chatty-session non-starvation + permission ceiling filter: finds alphaLead, alphaDecoy, betaPeer, NEVER alphaPrivileged.
    const commonSearch = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_search',
          { query: 'needle_common_term', allProjects: true },
          callerScope,
          dispatcher,
          signal
        )
      ).output
    ) as { sessions: Array<{ sessionId: string }> }
    const commonIds = commonSearch.sessions.map((s) => s.sessionId)
    expect(commonIds).toContain(alphaLead.session.sessionId)
    expect(commonIds).toContain(alphaDecoy.session.sessionId)
    expect(commonIds).toContain(betaPeer.session.sessionId)
    expect(commonIds).not.toContain(alphaPrivileged.session.sessionId)

    // Project name search with allProjects: true finds Beta Space sessions.
    const projectNameSearch = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_search',
          { query: 'Beta Space', allProjects: true },
          callerScope,
          dispatcher,
          signal
        )
      ).output
    ) as { sessions: Array<{ sessionId: string }> }
    expect(projectNameSearch.sessions.map((s) => s.sessionId)).toContain(betaPeer.session.sessionId)

    // 4. tuff_session_read: afterPosition, beforePosition, newestFirst, secret redaction, permission ceiling.
    const readFull = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_read',
          { sessionId: betaPeer.session.sessionId, view: 'messages' },
          callerScope,
          dispatcher,
          signal
        )
      ).output
    ) as { content: string; totalChars: number }
    expect(readFull.content).not.toContain(LIVE_SECRET)
    expect(readFull.content).toContain('[REDACTED]')
    expect(readFull.content.indexOf('Beta turn 1')).toBeLessThan(
      readFull.content.indexOf('Beta turn 3')
    )

    const readNewest = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_read',
          { sessionId: betaPeer.session.sessionId, view: 'messages', newestFirst: true },
          callerScope,
          dispatcher,
          signal
        )
      ).output
    ) as { content: string }
    expect(readNewest.content.indexOf('Beta turn 3')).toBeLessThan(
      readNewest.content.indexOf('Beta turn 1')
    )

    const mid = Math.floor(readFull.totalChars / 2)
    const readAfter = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_read',
          {
            sessionId: betaPeer.session.sessionId,
            view: 'messages',
            afterPosition: mid,
            maxChars: 40
          },
          callerScope,
          dispatcher,
          signal
        )
      ).output
    ) as { content: string }
    expect(readAfter.content).toBe(readFull.content.slice(mid, mid + 40))

    const readBefore = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_read',
          {
            sessionId: betaPeer.session.sessionId,
            view: 'messages',
            beforePosition: mid,
            maxChars: 30
          },
          callerScope,
          dispatcher,
          signal
        )
      ).output
    ) as { content: string; nextCursor: string | null }
    expect(readBefore.content).toBe(readFull.content.slice(Math.max(0, mid - 30), mid))
    expect(readBefore.nextCursor).toBe(`before:${Math.max(0, mid - 30)}`)

    // Reading a higher-ceiling ('full') session from a 'review' caller is rejected.
    const forbiddenRead = await executeOrchestrationMcpTool(
      'tuff_session_read',
      { sessionId: alphaPrivileged.session.sessionId },
      callerScope,
      dispatcher,
      signal
    )
    expect(forbiddenRead.isError).toBe(true)
    expect(forbiddenRead.output).toContain(
      SessionOrchestrationErrorCode.PermissionEscalationForbidden
    )

    // P0 regression: beforePosition over >64 KiB UTF-8 emoji/CJK content terminates cleanly,
    // obeys the 64 KiB UTF-8 byte cap even when initial start === 0, and never splits surrogates.
    await appendMessages(betaPeer.session.sessionId, [
      { role: 'assistant', content: '🚀中'.repeat(12_000) }
    ])
    const readLargeBefore = await moduleInstance.sessionBus.readSession(
      toSessionCallerContext(callerScope),
      {
        sessionId: betaPeer.session.sessionId,
        view: 'messages',
        beforePosition: 35_000,
        maxChars: 65_536
      }
    )
    expect(Buffer.byteLength(readLargeBefore.content, 'utf8')).toBeLessThanOrEqual(65_536)
    expect(readLargeBefore.truncated).toBe(true)
    expect(readLargeBefore.content).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    expect(readLargeBefore.content).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)

    // Non-zero start landing on an emoji surrogate pair with >64 KiB UTF-8 must terminate cleanly without oscillating.
    const readMidEmojiBefore = await moduleInstance.sessionBus.readSession(
      toSessionCallerContext(callerScope),
      {
        sessionId: betaPeer.session.sessionId,
        view: 'messages',
        beforePosition: 35_500,
        maxChars: 34_000
      }
    )
    expect(Buffer.byteLength(readMidEmojiBefore.content, 'utf8')).toBeLessThanOrEqual(65_536)
    expect(readMidEmojiBefore.content).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    expect(readMidEmojiBefore.content).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
  })

  it('supports reactive tuff_session_wait (settle, untilOutput redaction, AbortSignal, queued task) and tuff_session_configure invariants', async () => {
    const human = createHostHumanCaller()
    const dispatcher = createMcpDispatcherForBus(moduleInstance)

    const lead = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Lead Controller',
      projectId: 'proj-alpha',
      executorProfileId: CLAUDE_CLI_PROFILE_ID,
      model: 'claude-sonnet-4-5',
      role: 'lead',
      permissionMode: 'review'
    })
    const worker = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Target Peer',
      projectId: 'proj-beta',
      executorProfileId: CLAUDE_CLI_PROFILE_ID,
      model: 'claude-sonnet-4-5',
      role: 'peer',
      permissionMode: 'review'
    })

    // Seed stale providerId + model on conversation_workspaces.settings_json to verify configureSession clears both on profile switch.
    await db
      .update(schema.conversationWorkspaces)
      .set({
        settingsJson: JSON.stringify({
          mode: 'agent',
          profileId: CLAUDE_CLI_PROFILE_ID,
          providerId: CLAUDE_CLI_PROVIDER_ID,
          model: 'claude-sonnet-4-5'
        })
      })
      .where(eq(schema.conversationWorkspaces.conversationId, worker.session.sessionId))

    const callerScope: SessionTokenScope = {
      callerSessionId: lead.session.sessionId,
      callerRunId: 'run-lead-1',
      permissionCeiling: 'review',
      hopDepth: 0,
      runGroupId: 'grp-wait',
      environmentId: 'local'
    }

    // 1. tuff_session_configure: switches profile, clears stale providerId & model, emits SessionUpdated, keeps permissionCeiling immutable.
    const broadcastsBefore = mockTransport.broadcasts.length
    const configureRes = await executeOrchestrationMcpTool(
      'tuff_session_configure',
      {
        sessionId: worker.session.sessionId,
        executorProfileId: CODEX_CLI_PROFILE_ID,
        reasoningEffort: 'high'
      },
      callerScope,
      dispatcher,
      new AbortController().signal
    )
    expect(configureRes.isError).toBe(false)
    const configured = JSON.parse(configureRes.output) as {
      executorProfileId: string
      model: string | null
      reasoningEffort: string | null
      permissionCeiling: string
    }
    expect(configured.executorProfileId).toBe(CODEX_CLI_PROFILE_ID)
    expect(configured.reasoningEffort).toBe('high')
    expect(configured.permissionCeiling).toBe('review')

    const [wsRow] = await db
      .select({ settingsJson: schema.conversationWorkspaces.settingsJson })
      .from(schema.conversationWorkspaces)
      .where(eq(schema.conversationWorkspaces.conversationId, worker.session.sessionId))
    const parsedSettings = JSON.parse(wsRow!.settingsJson!) as Record<string, unknown>
    expect(parsedSettings.profileId).toBe(CODEX_CLI_PROFILE_ID)
    expect(parsedSettings.providerId).toBeUndefined()
    expect(parsedSettings.model).toBeUndefined()

    const updatedBroadcasts = mockTransport.broadcasts
      .slice(broadcastsBefore)
      .filter((entry) => entry.event === SessionOrchestrationEvents.push.sessionUpdated)
    expect(updatedBroadcasts.length).toBeGreaterThanOrEqual(1)
    expect(updatedBroadcasts.at(-1)?.payload).toMatchObject({
      reason: 'updated',
      session: { sessionId: worker.session.sessionId, executorProfileId: CODEX_CLI_PROFILE_ID }
    })

    // Unknown/disallowed permissionCeiling property on tuff_session_configure is rejected fail-closed.
    const escalateRes = await executeOrchestrationMcpTool(
      'tuff_session_configure',
      {
        sessionId: worker.session.sessionId,
        permissionCeiling: 'full'
      },
      callerScope,
      dispatcher,
      new AbortController().signal
    )
    expect(escalateRes.isError).toBe(true)
    expect(escalateRes.output).toContain(SessionOrchestrationErrorCode.InvalidInput)

    // 2. tuff_session_wait: reactive settle wakes immediately when run finishes (no 250ms poll delay).
    const sent = await moduleInstance.sessionBus.sendSession(toSessionCallerContext(callerScope), {
      sessionId: worker.session.sessionId,
      message: 'Compute digest'
    })
    activeRuns.add(sent.runId!)
    const reactiveStart = Date.now()
    const waitReactive = moduleInstance.sessionBus.waitSession(
      toSessionCallerContext(callerScope),
      {
        sessionId: worker.session.sessionId,
        runId: sent.runId!,
        timeoutMs: 5_000
      }
    )
    setTimeout(async () => {
      activeRuns.delete(sent.runId!)
      await appendMessages(worker.session.sessionId, [
        { role: 'assistant', content: `Summary with secret=${LIVE_SECRET}` }
      ])
      await moduleInstance.sessionBus.updateSessionState(worker.session.sessionId, {
        state: 'idle',
        activeRunId: null
      })
    }, 25)
    const reactiveResult = await waitReactive
    expect(reactiveResult.settled).toBe(true)
    expect(Date.now() - reactiveStart).toBeLessThan(1_000)
    expect(reactiveResult.latestAssistantSummary).not.toContain(LIVE_SECRET)
    expect(reactiveResult.latestAssistantSummary).toContain('[REDACTED]')

    // 3. tuff_session_wait with untilOutput: wakes on submitSessionOutput & redacts structuredOutput.
    const sentOut = await moduleInstance.sessionBus.sendSession(
      toSessionCallerContext(callerScope),
      {
        sessionId: worker.session.sessionId,
        message: 'Return JSON',
        outputSchema: {
          type: 'object',
          required: ['token'],
          properties: { token: { type: 'string' } }
        }
      }
    )
    activeRuns.add(sentOut.runId!)
    const waitOut = moduleInstance.sessionBus.waitSession(toSessionCallerContext(callerScope), {
      sessionId: worker.session.sessionId,
      runId: sentOut.runId!,
      untilOutput: true,
      timeoutMs: 5_000
    })
    setTimeout(async () => {
      await moduleInstance.sessionBus.submitOutput(
        {
          kind: 'session',
          sessionId: worker.session.sessionId,
          permissionCeiling: 'review',
          hopDepth: 0
        },
        { json: { token: `bearer ${LIVE_SECRET}` } }
      )
    }, 20)
    const outResult = await waitOut
    expect(outResult.settled).toBe(true)
    expect(JSON.stringify(outResult.structuredOutput)).not.toContain(LIVE_SECRET)
    expect(JSON.stringify(outResult.structuredOutput)).toContain('[REDACTED]')
    activeRuns.delete(sentOut.runId!)
    await moduleInstance.sessionBus.updateSessionState(worker.session.sessionId, {
      state: 'idle',
      activeRunId: null
    })

    // 4. tuff_session_wait with AbortSignal rejects cleanly with AbortError.
    const sentAbort = await moduleInstance.sessionBus.sendSession(
      toSessionCallerContext(callerScope),
      {
        sessionId: worker.session.sessionId,
        message: 'Long task'
      }
    )
    activeRuns.add(sentAbort.runId!)
    const ac = new AbortController()
    const waitAbort = moduleInstance.sessionBus.waitSession(
      toSessionCallerContext(callerScope),
      { sessionId: worker.session.sessionId, runId: sentAbort.runId!, timeoutMs: 5_000 },
      ac.signal
    )
    setTimeout(() => ac.abort(), 20)
    await expect(waitAbort).rejects.toThrow(/abort/i)
    activeRuns.delete(sentAbort.runId!)
    await moduleInstance.sessionBus.updateSessionState(worker.session.sessionId, {
      state: 'idle',
      activeRunId: null
    })

    // 5. tuff_session_wait detects queued child tasks (pending/ready) even when session state is idle!
    const now = Date.now()
    await db.insert(schema.orchestrationTasks).values({
      id: 'task-queued-1',
      runGroupId: 'grp-wait',
      parentSessionId: lead.session.sessionId,
      childSessionId: worker.session.sessionId,
      executorProfileId: CODEX_CLI_PROFILE_ID,
      objective: 'Queued follow-up work',
      status: 'pending',
      hopDepth: 1,
      dependsOnJson: '[]',
      artifactIdsJson: '[]',
      createdAt: now,
      updatedAt: now
    })
    const waitQueued = await moduleInstance.sessionBus.waitSession(
      toSessionCallerContext(callerScope),
      {
        sessionId: worker.session.sessionId,
        timeoutMs: 40
      }
    )
    expect(waitQueued.settled).toBe(false)
    expect(waitQueued.next).toContain('Timed out')
  })

  it('connects configureSession (claude -> codex -> claude) + sendSession(freshContext) end-to-end with CliAgentRuntimeHost Portable & Delta Handoff', async () => {
    const claudePrompts: string[] = []
    const codexPrompts: string[] = []
    const storedCli = new Map<string, CliNativeSessionRecord>()

    const cliSessionStore: CliNativeSessionStore = {
      getForConversation: vi.fn(async (conversationId, provider) => {
        return storedCli.get(`${conversationId}:${provider}`) ?? null
      }),
      upsertForConversation: vi.fn(async (input) => {
        const key = `${input.conversationId}:${input.provider}`
        const existing = storedCli.get(key)
        storedCli.set(key, {
          conversationId: input.conversationId,
          provider: input.provider,
          projectRoot: input.projectRoot,
          nativeSessionId: input.nativeSessionId,
          syncedThroughMessageSeq:
            input.syncedThroughMessageSeq !== undefined
              ? input.syncedThroughMessageSeq
              : (existing?.syncedThroughMessageSeq ?? null)
        })
      })
    }

    let claudeSeq = 0
    vi.spyOn(ClaudeStreamClient, 'spawn').mockImplementation(async () => {
      const fake = makeFakeCliClient({
        protocol: 'claude-stream-json',
        sessionId: `claude-e2e-${++claudeSeq}`,
        onPrompt: (prompt) => {
          claudePrompts.push(String(prompt))
          return (async function* () {
            yield { type: 'delta' as const, text: `Claude handled turn ${claudePrompts.length}` }
          })()
        }
      })
      return fake.client as unknown as ClaudeStreamClient
    })

    let codexSeq = 0
    vi.spyOn(CodexAppServerClient, 'spawn').mockImplementation(async () => {
      const fake = makeFakeCliClient({
        protocol: 'codex-app-server',
        sessionId: `codex-e2e-${++codexSeq}`,
        onPrompt: (prompt) => {
          codexPrompts.push(String(prompt))
          return (async function* () {
            yield { type: 'delta' as const, text: `Codex handled turn ${codexPrompts.length}` }
          })()
        }
      })
      return fake.client as unknown as CodexAppServerClient
    })

    const cliHost = new CliAgentRuntimeHost({
      sessionStore: cliSessionStore,
      collectDynamicSecrets: () => [LIVE_SECRET],
      collectGitStateDigest: async () => 'Branch: feat/seam-e2e\nStatus:\n M src/router.ts',
      resolveDriver: async (kind) =>
        kind === 'claude'
          ? {
              kind: 'claude',
              protocol: 'claude-stream-json',
              executablePath: '/mock/bin/claude',
              adapterName: 'claude'
            }
          : {
              kind: 'codex',
              protocol: 'codex-app-server',
              executablePath: '/mock/bin/codex',
              adapterName: 'codex'
            }
    })

    // End-to-end history ledger per session mirroring workspace-runner's message seq & provenance.
    const historyBySession = new Map<string, AiSessionHistoryMessage[]>()
    let e2eRunSeq = 0

    const e2eModule = new SessionOrchestrationModule({
      storeOptions: {
        getDb: () => db,
        scheduleWrite: async (_label, op) => await op()
      },
      artifactBaseDir: join(tmpDir, 'artifacts-e2e'),
      isEnabled: () => true,
      getSecrets: () => [LIVE_SECRET],
      isIdlePaused: () => true,
      adapter: {
        async listExecutors(environmentId = 'local') {
          return buildBuiltinExecutorDescriptors(environmentId)
        },
        async dispatchSession(request) {
          e2eRunSeq += 1
          const runId = `e2e-run-${e2eRunSeq}`
          const history = historyBySession.get(request.sessionId) ?? []
          const nextSeq = history.length
          const prevAssistant = [...history].reverse().find((m) => m.role === 'assistant')
          const now = Date.now()
          const payload: PiRuntimeStartPayload = {
            run: {
              id: runId,
              sessionId: request.sessionId,
              objective: request.prompt,
              profileId: request.executorProfileId,
              runtimeProvider: 'pi-core',
              cwd: tmpDir,
              status: 'running',
              metadata: {},
              createdAt: now,
              updatedAt: now
            },
            request: {
              objective: request.prompt,
              cwd: tmpDir,
              ...(request.freshContext ? { metadata: { freshContext: true } } : {})
            },
            profile: {
              id: request.executorProfileId,
              name: request.executorProfileId,
              description: request.executorProfileId,
              runtimeProvider: 'pi-core',
              enabled: true,
              systemPrompt: '',
              modelPreference: [],
              allowedToolIds: [],
              enabledSkillIds: [],
              permissionPolicy: { mode: 'manual', allowedPermissions: [] },
              timeoutMs: 30_000,
              createdAt: now,
              updatedAt: now
            },
            tools: [],
            history: [...history],
            budget: { maxSteps: 5, maxToolCalls: 5, maxChildRuns: 0, maxConcurrency: 1 }
          }

          const res = await cliHost.execute(
            payload,
            {
              conversationId: request.sessionId,
              turnId: `turn-${e2eRunSeq}`,
              projectId: 'proj-alpha',
              history: [...history],
              turnUserSeq: nextSeq,
              turnAssistantSeq: nextSeq + 1,
              ...(prevAssistant
                ? {
                    previousTurnMeta: {
                      profileId: prevAssistant.profileId,
                      provider: prevAssistant.provider
                    }
                  }
                : {}),
              assertAuthority: async () => undefined
            },
            { freshContext: request.freshContext === true }
          )

          const provider =
            request.executorProfileId === CLAUDE_CLI_PROFILE_ID
              ? CLAUDE_CLI_PROVIDER_ID
              : CODEX_CLI_PROVIDER_ID
          history.push(
            { role: 'user', text: request.prompt, createdAt: now, seq: nextSeq },
            {
              role: 'assistant',
              text: res.output,
              createdAt: now + 1,
              seq: nextSeq + 1,
              profileId: request.executorProfileId,
              provider
            }
          )
          historyBySession.set(request.sessionId, history)
          await e2eModule.sessionBus.updateSessionState(request.sessionId, {
            state: 'idle',
            activeRunId: null
          })
          return { accepted: true, mode: request.mode, runId, queueId: null }
        },
        async cancelRun() {
          return true
        }
      }
    })

    try {
      const human = createHostHumanCaller()
      const target = await e2eModule.sessionBus.spawnSession(human, {
        title: 'Switchable CLI Session',
        projectId: 'proj-alpha',
        executorProfileId: CLAUDE_CLI_PROFILE_ID,
        role: 'peer',
        permissionMode: 'review'
      })

      // Turn 1: Claude cold start (empty history -> zero handoff overhead).
      await e2eModule.sessionBus.sendSession(human, {
        sessionId: target.session.sessionId,
        message: 'Design the router migration'
      })
      expect(claudePrompts[0]).toBe('Design the router migration')
      expect(storedCli.get(`${target.session.sessionId}:claude`)?.syncedThroughMessageSeq).toBe(1)

      // Turn 2: configureSession -> Codex, then sendSession -> Codex receives full Portable Handoff!
      await e2eModule.sessionBus.configureSession(human, {
        sessionId: target.session.sessionId,
        executorProfileId: CODEX_CLI_PROFILE_ID
      })
      await e2eModule.sessionBus.sendSession(human, {
        sessionId: target.session.sessionId,
        message: 'Implement router.ts changes'
      })
      expect(codexPrompts[0]).toContain('[Tuff Portable Handoff')
      expect(codexPrompts[0]).toContain('Original objective:\nDesign the router migration')
      expect(codexPrompts[0]).toContain('Claude handled turn 1')
      expect(codexPrompts[0]).toContain('Branch: feat/seam-e2e')
      expect(storedCli.get(`${target.session.sessionId}:codex`)?.syncedThroughMessageSeq).toBe(3)

      // Turn 3: configureSession -> back to warm Claude -> Claude receives Delta Handoff of ONLY Codex's turn (seq 2..3)!
      await e2eModule.sessionBus.configureSession(human, {
        sessionId: target.session.sessionId,
        executorProfileId: CLAUDE_CLI_PROFILE_ID
      })
      await e2eModule.sessionBus.sendSession(human, {
        sessionId: target.session.sessionId,
        message: 'Review Codex changes and write tests'
      })
      expect(claudePrompts[1]).toContain('[Tuff Delta Handoff')
      expect(claudePrompts[1]).toContain('Codex handled turn 1')
      expect(claudePrompts[1]).not.toContain('Claude handled turn 1')
      expect(storedCli.get(`${target.session.sessionId}:claude`)?.syncedThroughMessageSeq).toBe(5)

      // Turn 4: sendSession with freshContext: true -> evicts warm pool & omits handoff completely!
      await e2eModule.sessionBus.sendSession(human, {
        sessionId: target.session.sessionId,
        message: 'Start completely fresh audit',
        freshContext: true
      })
      expect(claudePrompts[2]).toBe('Start completely fresh audit')
      expect(claudeSeq).toBe(2)
    } finally {
      await cliHost.stop()
      await e2eModule.onDestroy()
    }
  })

  it('enforces environmentId isolation, titleContains secret-oracle rejection, and scoped/redacted listProjects (Final Review P1 #1, P1 #2, P2 #5)', async () => {
    const human = createHostHumanCaller()
    const dispatcher = createMcpDispatcherForBus(moduleInstance)
    const signal = new AbortController().signal
    const now = Date.now()

    await db.insert(schema.projects).values({
      id: 'proj-secret',
      rootPath: join(tmpDir, `secret-${LIVE_SECRET}`),
      name: `Secret Space ${LIVE_SECRET}`,
      pinned: false,
      archived: false,
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now
    })

    // Spawn sessions across environments ('env-a', 'env-b', 'local') and ceilings.
    const envASession = await moduleInstance.sessionBus.spawnSession(human, {
      title: `EnvA Lead ${LIVE_SECRET}`,
      projectId: 'proj-alpha',
      environmentId: 'env-a',
      executorProfileId: CLAUDE_CLI_PROFILE_ID,
      role: 'lead',
      permissionMode: 'review'
    })
    const envBSession = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'EnvB Foreign Peer shared_env_needle',
      projectId: 'proj-beta',
      environmentId: 'env-b',
      executorProfileId: CODEX_CLI_PROFILE_ID,
      role: 'peer',
      permissionMode: 'review'
    })
    await appendMessages(envBSession.session.sessionId, [
      { role: 'assistant', content: 'EnvB private payload shared_env_needle' }
    ])

    // Seed sessions in proj-secret for P2 #5 (active count = working + projected waiting_human within env+ceiling).
    const secretWorking = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Local Working Secret Peer',
      projectId: 'proj-secret',
      environmentId: 'local',
      executorProfileId: CLAUDE_CLI_PROFILE_ID,
      role: 'peer',
      permissionMode: 'review'
    })
    await moduleInstance.sessionBus.updateSessionState(secretWorking.session.sessionId, {
      state: 'working',
      activeRunId: 'run-secret-working'
    })
    const secretWaitingProjected = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Local Projected Waiting Peer',
      projectId: 'proj-secret',
      environmentId: 'local',
      executorProfileId: CLAUDE_CLI_PROFILE_ID,
      role: 'peer',
      permissionMode: 'review'
    })
    await moduleInstance.store.createInboxItem({
      id: 'inbox-secret-waiting',
      kind: 'human_question',
      sessionId: secretWaitingProjected.session.sessionId,
      payload: { question: 'Need human approval' }
    })
    await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Local Idle Peer',
      projectId: 'proj-secret',
      environmentId: 'local',
      executorProfileId: CLAUDE_CLI_PROFILE_ID,
      role: 'peer',
      permissionMode: 'review'
    })
    const secretPrivileged = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Local Privileged Working Peer',
      projectId: 'proj-secret',
      environmentId: 'local',
      executorProfileId: CLAUDE_CLI_PROFILE_ID,
      role: 'peer',
      permissionMode: 'full'
    })
    await moduleInstance.sessionBus.updateSessionState(secretPrivileged.session.sessionId, {
      state: 'working',
      activeRunId: 'run-secret-priv'
    })
    const secretRemote = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Remote Env Working Peer',
      projectId: 'proj-secret',
      environmentId: 'env-remote',
      executorProfileId: CLAUDE_CLI_PROFILE_ID,
      role: 'peer',
      permissionMode: 'review'
    })
    await moduleInstance.sessionBus.updateSessionState(secretRemote.session.sessionId, {
      state: 'working',
      activeRunId: 'run-secret-remote'
    })

    // P1 #1: toSessionCallerContext preserves environmentId.
    const envAScope: SessionTokenScope = {
      callerSessionId: envASession.session.sessionId,
      callerRunId: 'run-env-a',
      permissionCeiling: 'review',
      hopDepth: 0,
      runGroupId: 'grp-env-a',
      environmentId: 'env-a'
    }
    expect(toSessionCallerContext(envAScope).environmentId).toBe('env-a')

    // listSessions with allProjects: true MUST NOT widen environmentId, and foreign env filter fails closed.
    const envAList = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_list',
          { allProjects: true, includeSubagents: true },
          envAScope,
          dispatcher,
          signal
        )
      ).output
    ) as { sessions: Array<{ sessionId: string }> }
    expect(envAList.sessions.map((s) => s.sessionId)).toEqual([envASession.session.sessionId])

    const foreignEnvList = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_list',
          { allProjects: true, environmentId: 'env-b' },
          envAScope,
          dispatcher,
          signal
        )
      ).output
    ) as { sessions: Array<{ sessionId: string }> }
    expect(foreignEnvList.sessions).toEqual([])

    // searchSessions with allProjects: true never surfaces env-b sessions.
    const envASearch = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_search',
          { query: 'shared_env_needle', allProjects: true, includeSubagents: true },
          envAScope,
          dispatcher,
          signal
        )
      ).output
    ) as { sessions: Array<{ sessionId: string }> }
    expect(envASearch.sessions).toEqual([])

    // Direct cross-environment read/wait/send/configure/spawn/capabilities/delegate MUST reject with UNAUTHORIZED_CALLER.
    for (const [tool, args] of [
      ['tuff_session_read', { sessionId: envBSession.session.sessionId }],
      ['tuff_session_wait', { sessionId: envBSession.session.sessionId, timeoutMs: 10 }],
      ['tuff_session_send', { sessionId: envBSession.session.sessionId, message: 'ping' }],
      [
        'tuff_session_configure',
        { sessionId: envBSession.session.sessionId, reasoningEffort: 'high' }
      ],
      [
        'tuff_session_spawn',
        {
          title: 'Escape',
          projectId: 'proj-beta',
          environmentId: 'env-b',
          executorProfileId: CLAUDE_CLI_PROFILE_ID
        }
      ],
      ['tuff_orch_capabilities', { environmentId: 'env-b' }],
      [
        'tuff_task_delegate',
        {
          objective: 'Escape task',
          executorProfileId: CLAUDE_CLI_PROFILE_ID,
          environmentId: 'env-b'
        }
      ]
    ] as const) {
      const res = await executeOrchestrationMcpTool(tool, args, envAScope, dispatcher, signal)
      expect(res.isError, `${tool} should fail closed across environments`).toBe(true)
      expect(res.output).toContain(SessionOrchestrationErrorCode.UnauthorizedCaller)
    }

    // P1 #2: titleContains filters AFTER redaction — raw secret probe returns [], non-secret case-insensitive matches!
    const secretProbeRaw = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_list',
          { titleContains: LIVE_SECRET.slice(0, 12), allProjects: true },
          envAScope,
          dispatcher,
          signal
        )
      ).output
    ) as { sessions: Array<{ sessionId: string }> }
    expect(secretProbeRaw.sessions).toEqual([])

    const titleNonSecret = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_list',
          { titleContains: 'enva lead', allProjects: true },
          envAScope,
          dispatcher,
          signal
        )
      ).output
    ) as { sessions: Array<{ sessionId: string; title: string }> }
    expect(titleNonSecret.sessions.map((s) => s.sessionId)).toEqual([envASession.session.sessionId])
    expect(titleNonSecret.sessions[0]?.title).not.toContain(LIVE_SECRET)

    // Also verify projected-status branch rejects title secret oracle.
    await moduleInstance.sessionBus.updateSessionState(envASession.session.sessionId, {
      state: 'working',
      activeRunId: 'run-env-a-live'
    })
    const secretProbeProjected = JSON.parse(
      (
        await executeOrchestrationMcpTool(
          'tuff_session_list',
          { titleContains: LIVE_SECRET.slice(0, 12), status: 'working', allProjects: true },
          envAScope,
          dispatcher,
          signal
        )
      ).output
    ) as { sessions: Array<{ sessionId: string }> }
    expect(secretProbeProjected.sessions).toEqual([])

    // P2 #5: listProjects scopes by environmentId & permissionCeiling, counts working+waiting_human, redacts name/rootPath.
    const localScope: SessionTokenScope = {
      callerSessionId: secretWorking.session.sessionId,
      callerRunId: 'run-local-proj',
      permissionCeiling: 'review',
      hopDepth: 0,
      runGroupId: 'grp-local-proj',
      environmentId: 'local'
    }
    const localProjects = JSON.parse(
      (await executeOrchestrationMcpTool('tuff_project_list', {}, localScope, dispatcher, signal))
        .output
    ) as {
      projects: Array<{ id: string; name: string; rootPath: string; activeSessionCount: number }>
    }
    const secretProject = localProjects.projects.find((p) => p.id === 'proj-secret')
    expect(secretProject).toBeDefined()
    expect(secretProject!.name).not.toContain(LIVE_SECRET)
    expect(secretProject!.name).toContain('[REDACTED]')
    expect(secretProject!.rootPath).not.toContain(LIVE_SECRET)
    expect(secretProject!.rootPath).toContain('[REDACTED]')
    // Counts only local + <= review working (secretWorking) & projected waiting_human (secretWaitingProjected).
    expect(secretProject!.activeSessionCount).toBe(2)

    // Remote environment caller sees ONLY projects containing visible sessions in that environment.
    const remoteScope: SessionTokenScope = {
      callerSessionId: secretRemote.session.sessionId,
      callerRunId: 'run-remote-proj',
      permissionCeiling: 'review',
      hopDepth: 0,
      runGroupId: 'grp-remote-proj',
      environmentId: 'env-remote'
    }
    const remoteProjects = JSON.parse(
      (await executeOrchestrationMcpTool('tuff_project_list', {}, remoteScope, dispatcher, signal))
        .output
    ) as {
      projects: Array<{ id: string; activeSessionCount: number }>
    }
    expect(remoteProjects.projects.map((p) => p.id)).toEqual(['proj-secret'])
    expect(remoteProjects.projects[0]?.activeSessionCount).toBe(1)

    const envAProjects = JSON.parse(
      (await executeOrchestrationMcpTool('tuff_project_list', {}, envAScope, dispatcher, signal))
        .output
    ) as {
      projects: Array<{ id: string; activeSessionCount: number }>
    }
    expect(envAProjects.projects.map((p) => p.id)).toEqual(['proj-alpha'])
    expect(envAProjects.projects[0]?.activeSessionCount).toBe(1)
  })

  it('hardens queued->active waitSession runId, backward/window readSession cursors, projected listSessions pagination, pure-read configureSession, and 200-msg searchSessions bound (Final Review P1 #3, P1 #4, P2 #6-#8)', async () => {
    const human = createHostHumanCaller()

    // --- P1 #3: waitSession without explicit runId tracks queued -> active new runId until completion ---
    const waitTarget = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Queued Transition Peer',
      projectId: 'proj-alpha',
      executorProfileId: CODEX_CLI_PROFILE_ID,
      role: 'peer',
      permissionMode: 'review'
    })
    let hasQueued = true
    executionAdapter.hasQueuedSessionInput = () => hasQueued
    let settledEarly = false
    const waitPromise = moduleInstance.sessionBus
      .waitSession(human, {
        sessionId: waitTarget.session.sessionId,
        timeoutMs: 5_000
      })
      .then((res) => {
        settledEarly = true
        return res
      })

    await new Promise((r) => setTimeout(r, 25))
    expect(settledEarly).toBe(false)

    // Queue drains and spawns a brand new run ('run-queued-next').
    hasQueued = false
    activeRuns.add('run-queued-next')
    await moduleInstance.sessionBus.updateSessionState(waitTarget.session.sessionId, {
      state: 'working',
      activeRunId: 'run-queued-next'
    })
    await new Promise((r) => setTimeout(r, 30))
    expect(settledEarly).toBe(false)

    // New run finishes and writes assistant output.
    activeRuns.delete('run-queued-next')
    await appendMessages(waitTarget.session.sessionId, [
      { role: 'assistant', content: 'Queued turn 2 completed cleanly' }
    ])
    await moduleInstance.sessionBus.updateSessionState(waitTarget.session.sessionId, {
      state: 'idle',
      activeRunId: null
    })
    const waitResult = await waitPromise
    expect(waitResult.settled).toBe(true)
    expect(waitResult.state).toBe('idle')
    expect(waitResult.runId).toBe('run-queued-next')
    expect(waitResult.latestAssistantSummary).toBe('Queued turn 2 completed cleanly')
    executionAdapter.hasQueuedSessionInput = undefined

    // --- P1 #4: readSession(beforePosition) surrogate alignment, directional backward cursor, and bounded window ---
    const emojiSession = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Emoji Pagination Peer',
      projectId: 'proj-alpha',
      executorProfileId: CODEX_CLI_PROFILE_ID,
      role: 'peer',
      permissionMode: 'review'
    })
    await appendMessages(emojiSession.session.sessionId, [{ role: 'user', content: 'A🚀B🚀C🚀D' }])
    const fullEmoji = await moduleInstance.sessionBus.readSession(human, {
      sessionId: emojiSession.session.sessionId,
      view: 'messages'
    })
    const rocketIdx = fullEmoji.content.indexOf('🚀')
    expect(rocketIdx).toBeGreaterThan(0)
    // Point beforePosition directly at the LOW surrogate (rocketIdx + 1).
    const alignedBefore = await moduleInstance.sessionBus.readSession(human, {
      sessionId: emojiSession.session.sessionId,
      view: 'messages',
      beforePosition: rocketIdx + 1,
      maxChars: 8
    })
    expect(alignedBefore.content).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    expect(alignedBefore.content).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
    expect(alignedBefore.content.endsWith('A')).toBe(true)

    // Walk strictly backward from end -> start via nextCursor (`before:<pos>`) with maxChars=3 and maxChars=1.
    for (const stepChars of [3, 1]) {
      const backwardChunks: string[] = []
      let cursor: string | null = null
      let first = true
      let iterations = 0
      while (first || cursor !== null) {
        iterations += 1
        expect(iterations).toBeLessThan(100)
        const page = await moduleInstance.sessionBus.readSession(
          human,
          first
            ? {
                sessionId: emojiSession.session.sessionId,
                view: 'messages',
                beforePosition: fullEmoji.totalChars,
                maxChars: stepChars
              }
            : {
                sessionId: emojiSession.session.sessionId,
                view: 'messages',
                cursor: cursor!,
                maxChars: stepChars
              }
        )
        first = false
        expect(page.content).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
        expect(page.content).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
        if (page.nextCursor !== null) {
          expect(page.nextCursor).toMatch(/^before:\d+$/)
        }
        backwardChunks.unshift(page.content)
        cursor = page.nextCursor
      }
      expect(backwardChunks.join('')).toBe(fullEmoji.content)
    }

    // Bounded window mode: BOTH afterPosition and beforePosition supplied (and paginated via window cursor).
    const winStart = rocketIdx - 1
    const winEnd = fullEmoji.totalChars - 1
    const winChunks: string[] = []
    let winCursor: string | null = null
    let winFirst = true
    while (winFirst || winCursor !== null) {
      const page = await moduleInstance.sessionBus.readSession(
        human,
        winFirst
          ? {
              sessionId: emojiSession.session.sessionId,
              view: 'messages',
              afterPosition: winStart,
              beforePosition: winEnd,
              maxChars: 3
            }
          : {
              sessionId: emojiSession.session.sessionId,
              view: 'messages',
              cursor: winCursor!,
              maxChars: 3
            }
      )
      winFirst = false
      expect(page.content).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
      expect(page.content).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
      winChunks.push(page.content)
      winCursor = page.nextCursor
    }
    expect(winChunks.join('')).toBe(fullEmoji.content.slice(winStart, winEnd))

    // --- P2 #6: listSessions projected status pagination emits accurate nextCursor ---
    const workingIds: string[] = []
    for (let i = 0; i < 3; i += 1) {
      const s = await moduleInstance.sessionBus.spawnSession(human, {
        title: `Projected Working ${i}`,
        projectId: 'proj-beta',
        executorProfileId: CODEX_CLI_PROFILE_ID,
        role: 'peer',
        permissionMode: 'review'
      })
      await moduleInstance.sessionBus.updateSessionState(s.session.sessionId, {
        state: 'working',
        activeRunId: `run-proj-page-${i}`
      })
      workingIds.push(s.session.sessionId)
    }
    const collectedWorking: string[] = []
    let pageCursor: string | undefined
    const seenCursors: Array<string | null> = []
    for (let step = 0; step < 5; step += 1) {
      const res = await moduleInstance.sessionBus.listSessions(human, {
        projectId: 'proj-beta',
        status: 'working',
        limit: 1,
        ...(pageCursor ? { cursor: pageCursor } : {})
      })
      collectedWorking.push(...res.sessions.map((s) => s.sessionId))
      seenCursors.push(res.nextCursor ?? null)
      if (!res.nextCursor) break
      pageCursor = res.nextCursor
    }
    expect(seenCursors).toEqual(['1', '2', null])
    expect(new Set(collectedWorking)).toEqual(new Set(workingIds))

    // --- P2 #7: configureSession pure read does NOT write SQLite, emit broadcasts, or validate executor availability ---
    const origListExecutors = executionAdapter.listExecutors
    executionAdapter.listExecutors = async (envId = 'local') =>
      buildBuiltinExecutorDescriptors(envId).map((d) => ({
        ...d,
        available: false,
        readinessStage: 'unavailable' as const,
        unavailableReason: 'Simulated offline CLI'
      }))
    const updateMetaSpy = vi.spyOn(moduleInstance.store, 'updateSessionMetadata')
    const broadcastsBeforeRead = mockTransport.broadcasts.length
    const pureConfig = await moduleInstance.sessionBus.configureSession(human, {
      sessionId: waitTarget.session.sessionId
    })
    expect(pureConfig.executorProfileId).toBe(CODEX_CLI_PROFILE_ID)
    expect(pureConfig.permissionCeiling).toBe('review')
    expect(updateMetaSpy).not.toHaveBeenCalled()
    expect(mockTransport.broadcasts.length).toBe(broadcastsBeforeRead)
    updateMetaSpy.mockRestore()
    executionAdapter.listExecutors = origListExecutors

    // --- P2 #8: searchSessions bounds per-session message reads to the 200 most recent messages ---
    const chattySession = await moduleInstance.sessionBus.spawnSession(human, {
      title: 'Bounded Scan Peer',
      projectId: 'proj-beta',
      executorProfileId: CODEX_CLI_PROFILE_ID,
      role: 'peer',
      permissionMode: 'review'
    })
    await appendMessages(
      chattySession.session.sessionId,
      Array.from({ length: 230 }, (_, idx) => ({
        role: idx % 2 === 0 ? ('user' as const) : ('assistant' as const),
        content:
          idx === 0
            ? 'ancient_needle_seq_0_outside_window'
            : idx === 229
              ? 'recent_needle_seq_229_inside_window'
              : `filler message #${idx}`
      }))
    )
    const listMsgSpy = vi.spyOn(moduleInstance.store, 'listConversationMessages')
    const ancientSearch = await moduleInstance.sessionBus.searchSessions(human, {
      query: 'ancient_needle_seq_0_outside_window',
      projectId: 'proj-beta'
    })
    expect(ancientSearch.sessions).toEqual([])
    expect(listMsgSpy).toHaveBeenCalledWith(chattySession.session.sessionId, { limitRecent: 200 })

    const recentSearch = await moduleInstance.sessionBus.searchSessions(human, {
      query: 'recent_needle_seq_229_inside_window',
      projectId: 'proj-beta'
    })
    expect(recentSearch.sessions.map((s) => s.sessionId)).toEqual([chattySession.session.sessionId])
    listMsgSpy.mockRestore()
  })
})
