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

function toCallerContext(scope: SessionTokenScope): OrchestrationCallerContext {
  return {
    kind: 'session',
    sessionId: scope.callerSessionId,
    permissionCeiling: scope.permissionCeiling,
    hopDepth: scope.hopDepth
  }
}

function createMcpDispatcherForBus(mod: SessionOrchestrationModule): OrchestrationMcpDispatcher {
  const unsupported = async () => {
    throw new Error('UNSUPPORTED_IN_TEST')
  }
  return {
    getCapabilities: unsupported as OrchestrationMcpDispatcher['getCapabilities'],
    delegateTask: unsupported as OrchestrationMcpDispatcher['delegateTask'],
    getTaskStatus: unsupported as OrchestrationMcpDispatcher['getTaskStatus'],
    cancelTask: unsupported as OrchestrationMcpDispatcher['cancelTask'],
    listProjects: async () => await mod.sessionBus.listProjects(),
    spawnSession: async (caller, input) =>
      await mod.sessionBus.spawnSession(toCallerContext(caller), input),
    listSessions: async (caller, input) =>
      await mod.sessionBus.listSessions(toCallerContext(caller), input),
    searchSessions: async (caller, input) =>
      await mod.sessionBus.searchSessions(toCallerContext(caller), input),
    readSession: async (caller, input) =>
      await mod.sessionBus.readSession(toCallerContext(caller), input),
    sendSession: async (caller, input) =>
      await mod.sessionBus.sendSession(toCallerContext(caller), input),
    waitSession: async (caller, input, signal) =>
      await mod.sessionBus.waitSession(toCallerContext(caller), input, signal),
    configureSession: async (caller, input) =>
      await mod.sessionBus.configureSession(toCallerContext(caller), input),
    submitOutput: async (caller, input) =>
      await mod.sessionBus.submitOutput(toCallerContext(caller), input),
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
    expect(readBefore.nextCursor).toBe(String(Math.max(0, mid - 30)))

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
      toCallerContext(callerScope),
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
      toCallerContext(callerScope),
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
    const sent = await moduleInstance.sessionBus.sendSession(toCallerContext(callerScope), {
      sessionId: worker.session.sessionId,
      message: 'Compute digest'
    })
    activeRuns.add(sent.runId!)
    const reactiveStart = Date.now()
    const waitReactive = moduleInstance.sessionBus.waitSession(toCallerContext(callerScope), {
      sessionId: worker.session.sessionId,
      runId: sent.runId!,
      timeoutMs: 5_000
    })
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
    const sentOut = await moduleInstance.sessionBus.sendSession(toCallerContext(callerScope), {
      sessionId: worker.session.sessionId,
      message: 'Return JSON',
      outputSchema: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } }
      }
    })
    activeRuns.add(sentOut.runId!)
    const waitOut = moduleInstance.sessionBus.waitSession(toCallerContext(callerScope), {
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
    const sentAbort = await moduleInstance.sessionBus.sendSession(toCallerContext(callerScope), {
      sessionId: worker.session.sessionId,
      message: 'Long task'
    })
    activeRuns.add(sentAbort.runId!)
    const ac = new AbortController()
    const waitAbort = moduleInstance.sessionBus.waitSession(
      toCallerContext(callerScope),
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
    const waitQueued = await moduleInstance.sessionBus.waitSession(toCallerContext(callerScope), {
      sessionId: worker.session.sessionId,
      timeoutMs: 40
    })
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
})
