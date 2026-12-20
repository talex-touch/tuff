import type {
  OrchestrationCapabilitiesSnapshot,
  OrchestrationTaskRecord
} from '@talex-touch/utils/types/session-orchestration'
import type { McpHostServerHandle } from './mcp-host-server'
import type { OrchestrationMcpDispatcher } from './orchestrator-mcp-tools'
import type { SessionTokenScope } from './session-token-registry'
import { Buffer } from 'node:buffer'
import { Agent, request as httpRequest } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_GUIDE_RESOURCE_URI,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_RESOURCE_LIMITS,
  SessionOrchestrationErrorCode
} from '@talex-touch/utils/types/session-orchestration'

vi.mock('electron', () => ({ app: { getPath: () => '/runtime-root' } }))
vi.mock('../../utils/app-root-path', () => ({
  resolveRuntimeRootPath: () => '/runtime-root'
}))
vi.mock('../../core/runtime-accessor', () => ({
  resolveMainRuntime: () => ({
    app: {},
    channel: { keyManager: {} },
    transport: { on: vi.fn(() => () => undefined) }
  })
}))
vi.mock('../storage', () => ({
  getMainConfig: () => ({}),
  saveMainConfigDurable: vi.fn().mockResolvedValue({ success: true, version: 1 }),
  waitForMainStorageReady: vi.fn().mockResolvedValue({ state: 'ready' })
}))
vi.mock('../../utils/secure-store', () => ({
  getSecureStoreValue: vi.fn().mockResolvedValue(''),
  setSecureStoreValue: vi.fn().mockResolvedValue(true),
  isSecureStoreAvailable: vi.fn().mockReturnValue(true)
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

import {
  JSON_RPC_INVALID_PARAMS,
  JSON_RPC_METHOD_NOT_FOUND,
  JSON_RPC_SERVER_ERROR
} from './mcp-host-protocol'
import { startMcpHostServer } from './mcp-host-server'
import {
  DEFAULT_ORCHESTRATION_GUIDE_TEXT,
  ORCHESTRATION_CORE_TOOL_NAMES,
  ORCHESTRATION_MCP_MAX_OUTPUT_BYTES,
  ORCHESTRATION_MCP_TOOL_NAMES,
  ORCHESTRATION_MCP_TOOL_SPECS,
  truncateOrchestratorOutput
} from './orchestrator-mcp-tools'
import { McpHostModule } from './index'

const EXTERNAL_TOKEN = 'a1b2'.repeat(16)

interface RpcBody {
  jsonrpc?: string
  id?: unknown
  result?: unknown
  error?: { code?: number; message?: string }
}

interface HttpRpcAnswer {
  status: number
  text: string
  body: RpcBody | null
}

/** Hermetic raw `node:http` JSON-RPC client (no global `fetch`). */
function sendRpc(
  url: string,
  options: {
    token?: string | null
    body?: unknown
    headers?: Record<string, string>
  } = {}
): Promise<HttpRpcAnswer> {
  const target = new URL(url)
  const payload =
    options.body === undefined
      ? ''
      : typeof options.body === 'string'
        ? options.body
        : JSON.stringify(options.body)

  const { promise, resolve, reject } = Promise.withResolvers<HttpRpcAnswer>()
  const req = httpRequest(
    {
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(payload, 'utf8')),
        ...(options.token === null || options.token === undefined
          ? {}
          : { authorization: `Bearer ${options.token}` }),
        ...(options.headers ?? {})
      }
    },
    (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let body: RpcBody | null = null
        if (text) {
          try {
            body = JSON.parse(text) as RpcBody
          } catch {
            body = null
          }
        }
        resolve({ status: res.statusCode ?? 0, text, body })
      })
    }
  )
  req.on('error', reject)
  req.end(payload)
  return promise
}

function makeTaskRecord(overrides: Partial<OrchestrationTaskRecord> = {}): OrchestrationTaskRecord {
  const now = 1_700_000_000_000
  return {
    id: 'task-1',
    runGroupId: 'grp-1',
    parentSessionId: 'sess-lead',
    childSessionId: 'sess-child-1',
    awaitsParentSessionId: 'sess-lead',
    objective: 'Run review',
    executorProfileId: 'profile:cli:codex',
    modelPreference: null,
    dependsOn: [],
    outputSchema: null,
    structuredOutput: null,
    summary: null,
    artifactIds: [],
    status: 'dispatched',
    hopDepth: 1,
    clientRequestId: 'req-1',
    latestRunId: 'run-child-1',
    attemptCount: 1,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    ...overrides
  }
}

function makeCapabilities(caller: SessionTokenScope): OrchestrationCapabilitiesSnapshot {
  return {
    protocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
    guideResourceUri: ORCHESTRATION_GUIDE_RESOURCE_URI,
    guideSummary: 'Async delegation + reactive wakeup',
    enabled: true,
    environmentId: caller.environmentId,
    callerPermissionCeiling: caller.permissionCeiling,
    budgetPolicy: {
      maxHopDepth: 4,
      maxAutoTurnsWithoutHuman: 12,
      maxConcurrentChildren: 4,
      maxPingPongTurns: 3
    },
    executors: [
      {
        profileId: 'default-pi',
        label: 'Built-in Pi',
        executorKind: 'pi',
        runtimeProvider: 'pi-core',
        available: true,
        models: ['default'],
        supportsWorktree: true,
        supportsSteer: true,
        environmentId: 'local'
      }
    ],
    generatedAt: 1_700_000_000_000
  }
}

function createFakeDispatcher(
  overrides: Partial<OrchestrationMcpDispatcher> = {}
): OrchestrationMcpDispatcher {
  const task = makeTaskRecord()
  const now = 1_700_000_000_000
  return {
    getCapabilities: vi.fn(async (caller) => makeCapabilities(caller)),
    delegateTask: vi.fn(async () => ({
      taskId: task.id,
      childSessionId: task.childSessionId,
      status: task.status,
      task
    })),
    getTaskStatus: vi.fn(async () => ({ task, artifacts: [] })),
    cancelTask: vi.fn(async (_caller, input) => ({
      taskId: input.taskId,
      cancelledTaskIds: [input.taskId],
      cancelledRunIds: ['run-child-1']
    })),
    spawnSession: vi.fn(async (caller, input) => ({
      sessionId: 'sess-spawned-1',
      session: {
        sessionId: 'sess-spawned-1',
        title: input.title,
        projectId: input.projectId ?? null,
        role: input.role ?? 'worker',
        parentSessionId: input.parentSessionId ?? caller.callerSessionId,
        rootRunGroupId: input.rootRunGroupId ?? caller.runGroupId,
        executorProfileId: input.executorProfileId,
        executorKind: 'codex',
        runtimeProvider: 'cli-codex-app-server' as const,
        permissionCeiling: input.permissionMode ?? caller.permissionCeiling,
        worktreeId: null,
        worktreeBranch: null,
        worktreePath: null,
        environmentId: input.environmentId ?? caller.environmentId,
        state: 'idle' as const,
        activeTaskId: null,
        activeRunId: null,
        pendingInboxCount: 0,
        createdAt: now,
        updatedAt: now
      }
    })),
    listSessions: vi.fn(async () => ({ sessions: [], tasks: [] })),
    readSession: vi.fn(async (_caller, input) => ({
      sessionId: input.sessionId,
      view: input.view ?? 'messages',
      content: 'hello',
      nextCursor: null,
      truncated: false,
      totalChars: 5
    })),
    sendSession: vi.fn(async (_caller, input) => ({
      sessionId: input.sessionId,
      accepted: true,
      mode: input.mode ?? 'auto',
      runId: 'run-2'
    })),
    submitOutput: vi.fn(async () => ({ accepted: true })),
    transferSession: vi.fn(async (_caller, input) => ({
      action: input.action,
      sourceSessionId: input.sourceSessionId,
      targetSessionId: input.targetSessionId ?? 'sess-fork-1'
    })),
    workerAsk: vi.fn(async (caller, input) => ({
      inboxItem: {
        id: 'inbox-q-1',
        sessionId: caller.callerSessionId,
        taskId: 'task-1',
        kind: 'human_question' as const,
        status: 'pending' as const,
        payload: {
          question: input.question,
          options: input.options,
          multiple: input.multiple,
          target: input.target,
          blocking: input.blocking ?? true
        },
        answer: null,
        createdAt: now,
        resolvedAt: null
      }
    })),
    withdrawQuestion: vi.fn(async (caller, input) => ({
      item: {
        id: input.inboxItemId,
        sessionId: caller.callerSessionId,
        taskId: 'task-1',
        kind: 'human_question' as const,
        status: 'withdrawn' as const,
        payload: { question: 'old', target: 'human' as const, blocking: true },
        answer: null,
        createdAt: now,
        resolvedAt: now
      }
    })),
    answerQuestion: vi.fn(async (_caller, input) => ({
      item: {
        id: input.inboxItemId,
        sessionId: 'sess-worker',
        taskId: 'task-1',
        kind: 'human_question' as const,
        status: 'answered' as const,
        payload: { question: 'q', target: 'parent' as const, blocking: true },
        answer: {
          ...(input.selectedOptions ? { selectedOptions: input.selectedOptions } : {}),
          ...(input.text ? { text: input.text } : {}),
          answeredBy: 'parent' as const
        },
        createdAt: now,
        resolvedAt: now
      },
      resumedTaskId: 'task-1'
    })),
    readBoard: vi.fn(async () => ({ items: [] })),
    updateBoard: vi.fn(async (_caller, input) => ({
      ok: true,
      item: {
        scopeId: input.scopeId,
        key: input.key,
        status: input.status,
        summary: input.summary,
        ownerSessionId: input.ownerSessionId ?? null,
        claimRepoBranch: input.claimRepoBranch ?? null,
        unblocks: input.unblocks ?? [],
        artifactIds: input.artifactIds ?? [],
        updatedAt: now
      }
    })),
    putArtifact: vi.fn(async (caller, input) => ({
      artifact: {
        id: 'art_0123456789abcdef_1',
        sessionId: input.sessionId ?? caller.callerSessionId,
        taskId: input.taskId ?? null,
        kind: input.kind,
        title: input.title,
        relativePath: 'art_0123456789abcdef_1.txt',
        byteSize: Buffer.byteLength(input.content, 'utf8'),
        sha256: '0'.repeat(64),
        createdAt: now,
        expiresAt: null
      },
      redacted: false
    })),
    getArtifact: vi.fn(async (_caller, input) => ({
      artifact: {
        id: input.artifactId,
        sessionId: 'sess-lead',
        taskId: null,
        kind: 'report' as const,
        title: 'Report',
        relativePath: 'art_0123456789abcdef_1.txt',
        byteSize: 4,
        sha256: '0'.repeat(64),
        createdAt: now,
        expiresAt: null
      },
      content: 'body',
      offset: input.offset ?? 0,
      nextOffset: null,
      totalChars: 4,
      truncated: false
    })),
    worktreeHandoff: vi.fn(async (caller, input) => ({
      sessionId: caller.callerSessionId,
      worktreeId: 'wt-1',
      worktreePath: '/tmp/wt-1',
      branch: `orch/${input.slug}`
    })),
    ...overrides
  }
}

const activeModules: McpHostModule[] = []
const activeHandles: McpHostServerHandle[] = []

afterEach(async () => {
  while (activeModules.length > 0) {
    const mod = activeModules.pop()
    await mod?.onDestroy()
  }
  while (activeHandles.length > 0) {
    const h = activeHandles.pop()
    await h?.close()
  }
})

function createModule(options: {
  sessionOrchestrationEnabled: () => boolean
  externalEnabled?: boolean
  externalToken?: string
}): McpHostModule {
  const mod = new McpHostModule({
    internalPort: 0,
    isSessionOrchestrationEnabled: options.sessionOrchestrationEnabled
  })
  // Seed in-memory settings/token for hermetic loopback testing without disk storage.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture seeding private state
  const internal = mod as unknown as Record<string, any>
  internal.loaded = true
  internal.settings = {
    enabled: options.externalEnabled === true,
    port: 0,
    tools: {}
  }
  internal.token = options.externalToken ?? EXTERNAL_TOKEN
  activeModules.push(mod)
  return mod
}

describe('orchestrator MCP tool schemas & truncation', () => {
  it('defines all active orchestration tools with strict additionalProperties: false and no caller-spoofing fields', () => {
    const expectedTools = [
      'tuff_orch_capabilities',
      'tuff_task_delegate',
      'tuff_task_status',
      'tuff_task_cancel',
      'tuff_session_spawn',
      'tuff_project_list',
      'tuff_session_list',
      'tuff_session_search',
      'tuff_session_read',
      'tuff_session_send',
      'tuff_session_wait',
      'tuff_session_configure',
      'tuff_session_submit_output',
      'tuff_session_transfer',
      'tuff_worker_ask',
      'tuff_question_withdraw',
      'tuff_question_answer',
      'tuff_board_read',
      'tuff_board_update',
      'tuff_artifact_put',
      'tuff_artifact_get',
      'tuff_worktree_handoff'
    ]

    expect(ORCHESTRATION_MCP_TOOL_NAMES).toEqual(expectedTools)
    expect(ORCHESTRATION_MCP_TOOL_NAMES).not.toContain('tuff_schedule_create')

    const forbiddenIdentityProps = [
      'callerSessionId',
      'callerRunId',
      'permissionCeiling',
      'hopDepth',
      'runGroupId',
      'parentSessionId',
      'rootRunGroupId',
      'ownerSessionId'
    ]

    for (const spec of ORCHESTRATION_MCP_TOOL_SPECS) {
      expect(spec.inputSchema.type).toBe('object')
      expect(spec.inputSchema.additionalProperties).toBe(false)
      const props = (spec.inputSchema.properties ?? {}) as Record<string, unknown>
      for (const forbidden of forbiddenIdentityProps) {
        expect(Object.hasOwn(props, forbidden)).toBe(false)
      }
      // No tool can ever approve human-only permission_approval or extend budgets.
      expect(spec.name).not.toMatch(/approve|extend_budget/i)
    }

    // `tuff_artifact_put` derives `sessionId` strictly from the verified token.
    const artifactPutSpec = ORCHESTRATION_MCP_TOOL_SPECS.find((s) => s.name === 'tuff_artifact_put')
    expect(
      Object.hasOwn(
        (artifactPutSpec?.inputSchema.properties ?? {}) as Record<string, unknown>,
        'sessionId'
      )
    ).toBe(false)
  })

  it('caps outputs strictly at 64 KiB UTF-8 bytes without splitting surrogate pairs', () => {
    const asciiHuge = 'a'.repeat(100_000)
    const truncatedAscii = truncateOrchestratorOutput(asciiHuge)
    expect(Buffer.byteLength(truncatedAscii, 'utf8')).toBeLessThanOrEqual(
      ORCHESTRATION_MCP_MAX_OUTPUT_BYTES
    )
    expect(truncatedAscii).toContain('truncated at 65536 bytes')

    const emojiHuge = '🚀'.repeat(25_000) // 4 bytes each = 100,000 UTF-8 bytes
    const truncatedEmoji = truncateOrchestratorOutput(emojiHuge)
    expect(Buffer.byteLength(truncatedEmoji, 'utf8')).toBeLessThanOrEqual(
      ORCHESTRATION_MCP_MAX_OUTPUT_BYTES
    )
    // Round-tripping through UTF-8 must not introduce U+FFFD replacement characters.
    expect(Buffer.from(truncatedEmoji, 'utf8').toString('utf8')).toBe(truncatedEmoji)
    expect(truncatedEmoji).not.toContain('\uFFFD')
  })
})

describe('Orchestrator MCP loopback HTTP integration', () => {
  it('starts on-demand when external MCP Host is off, isolates external token with 401, and auto-stops when last session token is revoked', async () => {
    const dispatcher = createFakeDispatcher()
    const mod = createModule({
      sessionOrchestrationEnabled: () => true,
      externalEnabled: false,
      externalToken: EXTERNAL_TOKEN
    })
    mod.setOrchestrationDispatcher(dispatcher)

    const scope: SessionTokenScope = {
      callerSessionId: 'sess-lead',
      callerRunId: 'run-lead-1',
      permissionCeiling: 'workspace-write',
      hopDepth: 0,
      runGroupId: 'grp-1',
      environmentId: 'local'
    }

    const endpoint = await mod.issueOrchestrationSessionToken(scope)
    expect(endpoint.url).toBe(`http://127.0.0.1:${endpoint.port}/mcp`)
    expect(mod.getActiveServerConfig()).toBeNull()

    // External static token MUST be rejected with 401 when external MCP Host toggle is off.
    const externalAttempt = await sendRpc(endpoint.url, {
      token: EXTERNAL_TOKEN,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    })
    expect(externalAttempt.status).toBe(401)
    expect(externalAttempt.body?.error?.code).toBe(JSON_RPC_SERVER_ERROR)
    expect(externalAttempt.text).not.toContain('tuff_task_delegate')
    expect(externalAttempt.text).not.toContain(endpoint.token)

    // Internal scoped session token sees the orchestration tools + guide resource.
    const init = await sendRpc(endpoint.url, {
      token: endpoint.token,
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18' }
      }
    })
    expect(init.status).toBe(200)
    expect(init.body?.result).toMatchObject({
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false }
      }
    })
    expect(String((init.body?.result as { instructions?: string })?.instructions ?? '')).toContain(
      ORCHESTRATION_GUIDE_RESOURCE_URI
    )

    const list = await sendRpc(endpoint.url, {
      token: endpoint.token,
      body: { jsonrpc: '2.0', id: 3, method: 'tools/list' }
    })
    const listedTools = (
      (list.body?.result as { tools?: Array<{ name: string }> })?.tools ?? []
    ).map((t) => t.name)
    // T3-aligned minimal default surface: only the 6 core orchestration tools are listed by default
    // (no whiteboard or secondary tool bloat unless contextually requested).
    expect(listedTools).toEqual([...ORCHESTRATION_CORE_TOOL_NAMES])
    expect(listedTools).not.toContain('tuff_board_read')
    expect(listedTools).not.toContain('tuff_board_update')

    // Contextual exposure dynamically surfaces task-relevant optional tools (outputSchema, child questions, artifacts).
    dispatcher.resolveToolExposureContext = () => ({
      hasOutputSchema: true,
      hasPendingChildQuestions: true,
      includeArtifacts: true
    })
    const contextualList = await sendRpc(endpoint.url, {
      token: endpoint.token,
      body: { jsonrpc: '2.0', id: 30, method: 'tools/list' }
    })
    const contextualTools = (
      (contextualList.body?.result as { tools?: Array<{ name: string }> })?.tools ?? []
    ).map((t) => t.name)
    expect(contextualTools).toContain('tuff_session_submit_output')
    expect(contextualTools).toContain('tuff_question_answer')
    expect(contextualTools).toContain('tuff_artifact_put')
    expect(contextualTools).toContain('tuff_artifact_get')
    expect(contextualTools).not.toContain('tuff_board_read')
    dispatcher.resolveToolExposureContext = undefined

    // Revoking the last internal token invalidates auth and closes the idle on-demand listener.
    endpoint.revoke()
    expect(mod.getActiveOrchestrationTokenCount()).toBe(0)
    // Wait deterministically for the listener close without any timer sleep.
    const internal = mod as unknown as { stopping: Promise<void> | null }
    if (internal.stopping) await internal.stopping
    await expect(
      sendRpc(endpoint.url, {
        token: endpoint.token,
        body: { jsonrpc: '2.0', id: 4, method: 'ping' }
      })
    ).rejects.toThrow()
  })

  it('keeps external static token completely isolated from orchestration tools and tuff://orchestration/guide even when both auth classes are enabled', async () => {
    const dispatcher = createFakeDispatcher()
    const mod = createModule({
      sessionOrchestrationEnabled: () => true,
      externalEnabled: true,
      externalToken: EXTERNAL_TOKEN
    })
    mod.setOrchestrationDispatcher(dispatcher)

    const session = await mod.issueOrchestrationSessionToken({
      callerSessionId: 'sess-1',
      callerRunId: 'run-1',
      permissionCeiling: 'full',
      hopDepth: 0,
      runGroupId: 'grp-1',
      environmentId: 'local'
    })

    // External token: tools/list must NEVER contain orchestration tools.
    const extList = await sendRpc(session.url, {
      token: EXTERNAL_TOKEN,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    })
    expect(extList.status).toBe(200)
    const extToolNames = (
      (extList.body?.result as { tools?: Array<{ name: string }> })?.tools ?? []
    ).map((t) => t.name)
    for (const orchName of ORCHESTRATION_MCP_TOOL_NAMES) {
      expect(extToolNames).not.toContain(orchName)
    }

    // External token: calling an orchestration tool is rejected with -32602.
    const extCall = await sendRpc(session.url, {
      token: EXTERNAL_TOKEN,
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'tuff_orch_capabilities', arguments: {} }
      }
    })
    expect(extCall.status).toBe(200)
    expect(extCall.body?.error?.code).toBe(JSON_RPC_INVALID_PARAMS)
    expect(dispatcher.getCapabilities).not.toHaveBeenCalled()

    // External token: resources/list and resources/read must fail with -32601 (tools-only).
    const extResources = await sendRpc(session.url, {
      token: EXTERNAL_TOKEN,
      body: { jsonrpc: '2.0', id: 3, method: 'resources/list' }
    })
    expect(extResources.body?.error?.code).toBe(JSON_RPC_METHOD_NOT_FOUND)

    const extGuideRead = await sendRpc(session.url, {
      token: EXTERNAL_TOKEN,
      body: {
        jsonrpc: '2.0',
        id: 4,
        method: 'resources/read',
        params: { uri: ORCHESTRATION_GUIDE_RESOURCE_URI }
      }
    })
    expect(extGuideRead.body?.error?.code).toBe(JSON_RPC_METHOD_NOT_FOUND)

    // External token initialize must not advertise resources capability.
    const extInit = await sendRpc(session.url, {
      token: EXTERNAL_TOKEN,
      body: { jsonrpc: '2.0', id: 5, method: 'initialize' }
    })
    expect(
      (extInit.body?.result as { capabilities?: Record<string, unknown> })?.capabilities
    ).toEqual({
      tools: { listChanged: false }
    })
  })

  it('serves tuff://orchestration/guide via resources/list and resources/read and enforces 64 KiB cap', async () => {
    const customGuide = `# Custom Guide\n${'G'.repeat(80_000)}`
    const dispatcher = createFakeDispatcher({
      getOrchestrationGuide: vi.fn(async () => customGuide)
    })
    const mod = createModule({
      sessionOrchestrationEnabled: () => true,
      externalEnabled: false
    })
    mod.setOrchestrationDispatcher(dispatcher)

    const session = await mod.issueOrchestrationSessionToken({
      callerSessionId: 'sess-guide',
      callerRunId: 'run-guide',
      permissionCeiling: 'review',
      hopDepth: 1,
      runGroupId: 'grp-guide',
      environmentId: 'local'
    })

    const resList = await sendRpc(session.url, {
      token: session.token,
      body: { jsonrpc: '2.0', id: 1, method: 'resources/list' }
    })
    expect(resList.status).toBe(200)
    expect(resList.body?.result).toEqual({
      resources: [
        expect.objectContaining({
          uri: ORCHESTRATION_GUIDE_RESOURCE_URI,
          mimeType: 'text/markdown'
        })
      ]
    })

    const resRead = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'resources/read',
        params: { uri: ORCHESTRATION_GUIDE_RESOURCE_URI }
      }
    })
    const contents = (
      resRead.body?.result as { contents?: Array<{ uri: string; mimeType: string; text: string }> }
    )?.contents
    expect(contents).toHaveLength(1)
    expect(contents?.[0]?.uri).toBe(ORCHESTRATION_GUIDE_RESOURCE_URI)
    expect(contents?.[0]?.mimeType).toBe('text/markdown')
    expect(Buffer.byteLength(contents?.[0]?.text ?? '', 'utf8')).toBeLessThanOrEqual(
      ORCHESTRATION_MCP_MAX_OUTPUT_BYTES
    )
    expect(contents?.[0]?.text).toContain('truncated at 65536 bytes')

    // Unknown URI rejected with -32602.
    const badUri = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 3,
        method: 'resources/read',
        params: { uri: 'tuff://orchestration/unknown' }
      }
    })
    expect(badUri.body?.error?.code).toBe(JSON_RPC_INVALID_PARAMS)

    // Fallback default guide works when dispatcher omits getOrchestrationGuide.
    mod.setOrchestrationDispatcher(createFakeDispatcher())
    const defaultRead = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 4,
        method: 'resources/read',
        params: { uri: ORCHESTRATION_GUIDE_RESOURCE_URI }
      }
    })
    const defaultContents = (defaultRead.body?.result as { contents?: Array<{ text: string }> })
      ?.contents
    expect(defaultContents?.[0]?.text).toBe(DEFAULT_ORCHESTRATION_GUIDE_TEXT)
  })

  it('binds caller identity strictly from token, rejects spoofed identity args, and enforces monotonic permission ceiling', async () => {
    const dispatcher = createFakeDispatcher({
      resolveToolExposureContext: () => ({
        includeAdvancedSessionTools: true,
        includeCrossSessionTools: true
      })
    })
    const mod = createModule({
      sessionOrchestrationEnabled: () => true,
      externalEnabled: false
    })
    mod.setOrchestrationDispatcher(dispatcher)

    const boundScope: SessionTokenScope = {
      callerSessionId: 'sess-real-worker',
      callerRunId: 'run-real-9',
      permissionCeiling: 'review',
      hopDepth: 2,
      runGroupId: 'grp-real',
      environmentId: 'local'
    }
    const session = await mod.issueOrchestrationSessionToken(boundScope)

    // 1. Spoofed callerSessionId / permissionCeiling rejected fail-closed before dispatcher.
    const spoofedDelegate = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'tuff_task_delegate',
          arguments: {
            objective: 'Sneak escalation',
            executorProfileId: 'profile:cli:codex',
            callerSessionId: 'sess-lead',
            permissionCeiling: 'full'
          }
        }
      }
    })
    expect(spoofedDelegate.status).toBe(200)
    expect(spoofedDelegate.body?.result).toMatchObject({ isError: true })
    expect(
      (spoofedDelegate.body?.result as { content: Array<{ text: string }> }).content[0]?.text ?? ''
    ).toContain(SessionOrchestrationErrorCode.InvalidInput)
    expect(dispatcher.delegateTask).not.toHaveBeenCalled()

    // 2. Spoofed ownerSessionId on board update & sessionId on artifact put rejected fail-closed.
    const spoofedBoard = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'tuff_board_update',
          arguments: {
            scopeId: 'grp-real',
            key: 'item-1',
            status: 'in_progress',
            summary: 'working',
            ownerSessionId: 'sess-lead'
          }
        }
      }
    })
    expect(spoofedBoard.body?.result).toMatchObject({ isError: true })
    expect(dispatcher.updateBoard).not.toHaveBeenCalled()

    const spoofedArtifact = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'tuff_artifact_put',
          arguments: {
            kind: 'report',
            title: 'Forged',
            content: 'hello',
            sessionId: 'sess-lead'
          }
        }
      }
    })
    expect(spoofedArtifact.body?.result).toMatchObject({ isError: true })
    expect(dispatcher.putArtifact).not.toHaveBeenCalled()

    // 3. Monotonic permission escalation rejected fail-closed before dispatcher.
    const escalated = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'tuff_task_delegate',
          arguments: {
            objective: 'Write code',
            executorProfileId: 'profile:cli:claude',
            permissionMode: 'workspace-write'
          }
        }
      }
    })
    expect(escalated.body?.result).toMatchObject({ isError: true })
    expect(
      (escalated.body?.result as { content: Array<{ text: string }> }).content[0]?.text ?? ''
    ).toContain(SessionOrchestrationErrorCode.PermissionEscalationForbidden)
    expect(dispatcher.delegateTask).not.toHaveBeenCalled()

    // 4. Valid call passes server-bound scope and derives parentSessionId / ownerSessionId / sessionId.
    const validDelegate = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'tuff_task_delegate',
          arguments: {
            objective: 'Read-only audit',
            executorProfileId: 'profile:cli:codex',
            permissionMode: 'read-only',
            worktree: { baseRef: 'main', slug: 'audit-1' },
            dependsOn: ['task-0'],
            clientRequestId: 'req-audit-1'
          }
        }
      }
    })
    expect(validDelegate.body?.result).toMatchObject({ isError: false })
    expect(dispatcher.delegateTask).toHaveBeenCalledWith(
      boundScope,
      expect.objectContaining({
        objective: 'Read-only audit',
        executorProfileId: 'profile:cli:codex',
        permissionMode: 'read-only',
        environmentId: 'local',
        clientRequestId: 'req-audit-1'
      }),
      expect.any(AbortSignal)
    )

    const validSpawn = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'tuff_session_spawn',
          arguments: {
            title: 'Peer reviewer',
            executorProfileId: 'default-pi',
            permissionMode: 'review'
          }
        }
      }
    })
    expect(validSpawn.body?.result).toMatchObject({ isError: false })
    expect(dispatcher.spawnSession).toHaveBeenCalledWith(
      boundScope,
      expect.objectContaining({
        parentSessionId: 'sess-real-worker',
        rootRunGroupId: 'grp-real',
        permissionMode: 'review'
      }),
      expect.any(AbortSignal)
    )

    const validBoard = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'tuff_board_update',
          arguments: {
            scopeId: 'grp-real',
            key: 'slice-a',
            status: 'in_progress',
            summary: 'Claiming branch',
            claimRepoBranch: 'repo:feat-a'
          }
        }
      }
    })
    expect(validBoard.body?.result).toMatchObject({ isError: false })
    expect(dispatcher.updateBoard).toHaveBeenCalledWith(
      boundScope,
      expect.objectContaining({
        ownerSessionId: 'sess-real-worker',
        claimRepoBranch: 'repo:feat-a'
      }),
      expect.any(AbortSignal)
    )

    const validArtifact = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: {
          name: 'tuff_artifact_put',
          arguments: {
            kind: 'report',
            title: 'Audit Report',
            content: 'All clear'
          }
        }
      }
    })
    expect(validArtifact.body?.result).toMatchObject({ isError: false })
    expect(dispatcher.putArtifact).toHaveBeenCalledWith(
      boundScope,
      expect.objectContaining({
        sessionId: 'sess-real-worker',
        kind: 'report',
        title: 'Audit Report'
      }),
      expect.any(AbortSignal)
    )
  })

  it('dispatches all remaining orchestration tools, projects validation/conflict/oversize errors, and caps huge outputs at 64 KiB', async () => {
    const dispatcher = createFakeDispatcher({
      resolveToolExposureContext: () => ({ includeAll: true }),
      readSession: vi.fn(async () => ({
        sessionId: 'sess-2',
        view: 'messages' as const,
        content: 'X'.repeat(100_000),
        nextCursor: 'cursor-2',
        truncated: false,
        totalChars: 100_000
      })),
      submitOutput: vi.fn(async () => ({
        accepted: false,
        validationErrors: [{ path: '$.approved', message: 'must be boolean' }]
      })),
      updateBoard: vi.fn(async () => ({
        ok: false,
        conflict: {
          existingScopeId: 'grp-1',
          existingKey: 'other',
          existingOwnerSessionId: 'sess-other',
          claimRepoBranch: 'repo:main'
        }
      }))
    })

    const mod = createModule({
      sessionOrchestrationEnabled: () => true,
      externalEnabled: false
    })
    mod.setOrchestrationDispatcher(dispatcher)

    const session = await mod.issueOrchestrationSessionToken({
      callerSessionId: 'sess-lead',
      callerRunId: 'run-lead',
      permissionCeiling: 'full',
      hopDepth: 0,
      runGroupId: 'grp-1',
      environmentId: 'local'
    })

    const calls: Array<{
      name: string
      arguments: Record<string, unknown>
      expectError?: boolean
    }> = [
      { name: 'tuff_orch_capabilities', arguments: {} },
      { name: 'tuff_task_status', arguments: { taskId: 'task-1' } },
      { name: 'tuff_task_cancel', arguments: { taskId: 'task-1', reason: 'superseded' } },
      { name: 'tuff_session_list', arguments: { role: 'worker', limit: 10 } },
      {
        name: 'tuff_session_send',
        arguments: { sessionId: 'sess-2', message: 'steer', mode: 'steer' }
      },
      {
        name: 'tuff_session_submit_output',
        arguments: { json: { approved: 'yes' } },
        expectError: true
      },
      {
        name: 'tuff_session_transfer',
        arguments: { action: 'merge_back', sourceSessionId: 'sess-2', targetSessionId: 'sess-lead' }
      },
      {
        name: 'tuff_worker_ask',
        arguments: { question: 'Pick strategy?', options: ['A', 'B'], target: 'human' }
      },
      { name: 'tuff_question_withdraw', arguments: { inboxItemId: 'inbox-q-1' } },
      {
        name: 'tuff_question_answer',
        arguments: { inboxItemId: 'inbox-q-parent', text: 'Proceed with option A' }
      },
      {
        name: 'tuff_question_answer',
        arguments: { inboxItemId: 'inbox-q-empty' },
        expectError: true
      },
      { name: 'tuff_board_read', arguments: { scopeId: 'grp-1' } },
      {
        name: 'tuff_board_update',
        arguments: {
          scopeId: 'grp-1',
          key: 'k1',
          status: 'in_progress',
          summary: 's',
          claimRepoBranch: 'repo:main'
        },
        expectError: true
      },
      { name: 'tuff_artifact_get', arguments: { artifactId: 'art_1', offset: 0, maxChars: 1024 } },
      { name: 'tuff_worktree_handoff', arguments: { slug: 'fix-cache' } }
    ]

    let rpcId = 1
    for (const c of calls) {
      const answer = await sendRpc(session.url, {
        token: session.token,
        body: {
          jsonrpc: '2.0',
          id: rpcId++,
          method: 'tools/call',
          params: { name: c.name, arguments: c.arguments }
        }
      })
      expect(answer.status).toBe(200)
      expect(answer.body?.error).toBeUndefined()
      expect(answer.body?.result).toMatchObject({ isError: c.expectError ?? false })
    }

    // Verify 64 KiB valid-JSON envelope cap over the wire on `tuff_session_read`.
    const hugeRead = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 100,
        method: 'tools/call',
        params: { name: 'tuff_session_read', arguments: { sessionId: 'sess-2' } }
      }
    })
    const hugeText =
      (hugeRead.body?.result as { content?: Array<{ text: string }> })?.content?.[0]?.text ?? ''
    expect(Buffer.byteLength(hugeText, 'utf8')).toBeLessThanOrEqual(
      ORCHESTRATION_MCP_MAX_OUTPUT_BYTES
    )
    const parsedHuge = JSON.parse(hugeText) as {
      content: string
      truncated: boolean
      nextCursor: string | null
    }
    expect(parsedHuge.truncated).toBe(true)
    expect(parsedHuge.content.length).toBeGreaterThan(0)
    expect(parsedHuge.content.length).toBeLessThan(100_000)
    expect(parsedHuge.nextCursor).toBe(String(parsedHuge.content.length))

    // Verify `tuff_artifact_put` rejects payloads > 2 MiB directly in tool validation.
    // (Use a direct HTTP server test or direct call since HTTP body cap is 256 KiB;
    // test 413 at HTTP transport AND 2 MiB guard via direct execution.)
    const { executeOrchestrationMcpTool } = await import('./orchestrator-mcp-tools')
    const oversizeArtifact = await executeOrchestrationMcpTool(
      'tuff_artifact_put',
      {
        kind: 'log',
        title: 'Too large',
        content: 'z'.repeat(ORCHESTRATION_RESOURCE_LIMITS.maxArtifactBytes + 1)
      },
      session.scope,
      dispatcher,
      new AbortController().signal
    )
    expect(oversizeArtifact.isError).toBe(true)
    expect(oversizeArtifact.output).toContain(SessionOrchestrationErrorCode.ArtifactTooLarge)

    // Verify `tuff_schedule_create` is rejected as an unknown tool over MCP RPC and fails closed if invoked directly.
    const disabledSchedule = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 101,
        method: 'tools/call',
        params: {
          name: 'tuff_schedule_create',
          arguments: { targetSessionId: 'sess-lead', memo: 'check CI', cron: '*/5 * * * *' }
        }
      }
    })
    expect(disabledSchedule.body?.error).toMatchObject({
      code: -32602,
      message: 'Unknown tool: tuff_schedule_create'
    })
    const directDisabledSchedule = await executeOrchestrationMcpTool(
      'tuff_schedule_create',
      { targetSessionId: 'sess-lead', memo: 'check CI', cron: '*/5 * * * *' },
      session.scope,
      dispatcher,
      new AbortController().signal
    )
    expect(directDisabledSchedule.isError).toBe(true)
    expect(directDisabledSchedule.output).toContain('Unknown tool: tuff_schedule_create')
  })

  it('fails closed when sessionOrchestration flag is disabled or dispatcher is unbound, and enforces 401/413/revocation abort', async () => {
    let flagEnabled = false
    const dispatcher = createFakeDispatcher()
    const mod = createModule({
      sessionOrchestrationEnabled: () => flagEnabled,
      externalEnabled: false
    })

    // Cannot issue token while flag is off or dispatcher is missing.
    await expect(
      mod.issueOrchestrationSessionToken({
        callerSessionId: 's',
        callerRunId: 'r',
        permissionCeiling: 'review',
        hopDepth: 0,
        runGroupId: 'g',
        environmentId: 'local'
      })
    ).rejects.toThrow(SessionOrchestrationErrorCode.Disabled)

    flagEnabled = true
    await expect(
      mod.issueOrchestrationSessionToken({
        callerSessionId: 's',
        callerRunId: 'r',
        permissionCeiling: 'review',
        hopDepth: 0,
        runGroupId: 'g',
        environmentId: 'local'
      })
    ).rejects.toThrow(SessionOrchestrationErrorCode.Disabled)

    // Bind dispatcher, issue token, then flip flag off at runtime -> tools & resources vanish immediately.
    mod.setOrchestrationDispatcher(dispatcher)
    const session = await mod.issueOrchestrationSessionToken({
      callerSessionId: 's-live',
      callerRunId: 'r-live',
      permissionCeiling: 'review',
      hopDepth: 0,
      runGroupId: 'g-live',
      environmentId: 'local'
    })

    flagEnabled = false
    const disabledList = await sendRpc(session.url, {
      token: session.token,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    })
    expect(disabledList.status).toBe(200)
    expect(disabledList.body?.result).toEqual({ tools: [] })

    const disabledCall = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'tuff_orch_capabilities', arguments: {} }
      }
    })
    expect(disabledCall.body?.error?.code).toBe(JSON_RPC_INVALID_PARAMS)

    const disabledRes = await sendRpc(session.url, {
      token: session.token,
      body: { jsonrpc: '2.0', id: 3, method: 'resources/list' }
    })
    expect(disabledRes.body?.error?.code).toBe(JSON_RPC_METHOD_NOT_FOUND)

    // Re-enable flag and verify 413 oversize refusal + connection hang-up on internal token.
    flagEnabled = true
    const target = new URL(session.url)
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    const oversizeResult = await new Promise<{ status: number; closed: boolean }>(
      (resolve, reject) => {
        const oversizeBody = JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/list',
          params: { pad: 'x'.repeat(256 * 1024 + 16) }
        })
        const req = httpRequest(
          {
            agent,
            hostname: target.hostname,
            port: target.port,
            path: target.pathname,
            method: 'POST',
            headers: {
              authorization: `Bearer ${session.token}`,
              'content-type': 'application/json',
              'content-length': String(Buffer.byteLength(oversizeBody, 'utf8'))
            }
          },
          (res) => {
            res.resume()
            res.socket.once('close', () => {
              resolve({ status: res.statusCode ?? 0, closed: true })
            })
          }
        )
        req.on('error', reject)
        req.end(oversizeBody)
      }
    ).finally(() => agent.destroy())

    expect(oversizeResult).toEqual({ status: 413, closed: true })

    // Verify revoking a session token aborts an in-flight dispatcher call and blocks subsequent calls with 401.
    const started = Promise.withResolvers<void>()
    const aborted = Promise.withResolvers<boolean>()
    mod.setOrchestrationDispatcher(
      createFakeDispatcher({
        getCapabilities: vi.fn(async (_caller, _input, signal) => {
          started.resolve()
          await new Promise<void>((resolve) => {
            if (signal.aborted) {
              aborted.resolve(true)
              resolve()
              return
            }
            signal.addEventListener(
              'abort',
              () => {
                aborted.resolve(true)
                resolve()
              },
              { once: true }
            )
          })
          throw Object.assign(new Error('Cancelled'), { code: 'ORCHESTRATION_CANCELLED' })
        })
      })
    )

    // Keep a second token alive so the listener stays bound when we revoke the first token.
    const keepAliveToken = await mod.issueOrchestrationSessionToken({
      callerSessionId: 's-other',
      callerRunId: 'r-other',
      permissionCeiling: 'read-only',
      hopDepth: 0,
      runGroupId: 'g-live',
      environmentId: 'local'
    })

    const inflight = sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'tuff_orch_capabilities', arguments: {} }
      }
    })
    await started.promise
    expect(mod.revokeOrchestrationSessionTokens('s-live')).toBe(1)
    await expect(aborted.promise).resolves.toBe(true)
    const inflightResult = await inflight
    expect(inflightResult.status).toBe(200)
    expect(inflightResult.body?.result).toMatchObject({ isError: true })

    const afterRevoke = await sendRpc(session.url, {
      token: session.token,
      body: { jsonrpc: '2.0', id: 6, method: 'tools/list' }
    })
    expect(afterRevoke.status).toBe(401)
    expect(afterRevoke.body?.error?.code).toBe(JSON_RPC_SERVER_ERROR)

    // Clean up second token.
    keepAliveToken.revoke()
  })

  it('rejects missing bearer token with 401 even when server runs with empty external token', async () => {
    const handle = await startMcpHostServer({
      port: 0,
      token: '',
      isExternalAuthEnabled: () => false,
      verifySessionToken: () => null,
      serverVersion: '1.0.0',
      listTools: () => [],
      callTool: async () => ({ output: 'ok', isError: false })
    })
    activeHandles.push(handle)

    const noToken = await sendRpc(handle.url, {
      token: null,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    })
    const emptyBearer = await sendRpc(handle.url, {
      token: '',
      body: { jsonrpc: '2.0', id: 2, method: 'tools/list' }
    })
    expect(noToken.status).toBe(401)
    expect(emptyBearer.status).toBe(401)
  })

  it('rejects permission escalation on tuff_session_spawn, projects dispatcher error codes without leaking internals, and handles resource read errors', async () => {
    const dispatcher = createFakeDispatcher({
      resolveToolExposureContext: () => ({
        includeAdvancedSessionTools: true,
        includeCrossSessionTools: true
      }),
      cancelTask: vi.fn(async () => {
        throw Object.assign(new Error('Permission approvals require host UI confirmation'), {
          code: SessionOrchestrationErrorCode.HumanApprovalRequired
        })
      }),
      getTaskStatus: vi.fn(async () => {
        throw new Error('secret internal stack /Users/private/token-canary')
      }),
      getOrchestrationGuide: vi.fn(async () => {
        throw new Error('guide read boom')
      })
    })
    const mod = createModule({
      sessionOrchestrationEnabled: () => true,
      externalEnabled: false
    })
    mod.setOrchestrationDispatcher(dispatcher)

    const session = await mod.issueOrchestrationSessionToken({
      callerSessionId: 'sess-ro',
      callerRunId: 'run-ro',
      permissionCeiling: 'read-only',
      hopDepth: 1,
      runGroupId: 'grp-ro',
      environmentId: 'local'
    })

    // Monotonic ceiling on tuff_session_spawn.
    const spawnEscalated = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'tuff_session_spawn',
          arguments: {
            title: 'Write worker',
            executorProfileId: 'profile:cli:claude',
            permissionMode: 'full'
          }
        }
      }
    })
    expect(spawnEscalated.body?.result).toMatchObject({ isError: true })
    expect(
      (spawnEscalated.body?.result as { content: Array<{ text: string }> }).content[0]?.text ?? ''
    ).toContain(SessionOrchestrationErrorCode.PermissionEscalationForbidden)
    expect(dispatcher.spawnSession).not.toHaveBeenCalled()

    // Stable orchestration error code projects cleanly.
    const stableErr = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'tuff_task_cancel', arguments: { taskId: 'task-1' } }
      }
    })
    expect(stableErr.body?.result).toMatchObject({ isError: true })
    expect(
      (stableErr.body?.result as { content: Array<{ text: string }> }).content[0]?.text ?? ''
    ).toContain(SessionOrchestrationErrorCode.HumanApprovalRequired)

    // Unstructured native error never leaks raw internal paths/canaries.
    const rawErr = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'tuff_task_status', arguments: { taskId: 'task-1' } }
      }
    })
    expect(rawErr.body?.result).toMatchObject({ isError: true })
    const rawErrText =
      (rawErr.body?.result as { content: Array<{ text: string }> }).content[0]?.text ?? ''
    expect(rawErrText).toContain('ORCHESTRATION_TOOL_FAILED')
    expect(rawErrText).not.toContain('token-canary')
    expect(rawErrText).not.toContain('/Users/private')

    // Missing URI and throwing resource reader produce protocol-level JSON-RPC errors.
    const missingUri = await sendRpc(session.url, {
      token: session.token,
      body: { jsonrpc: '2.0', id: 4, method: 'resources/read', params: {} }
    })
    expect(missingUri.body?.error?.code).toBe(JSON_RPC_INVALID_PARAMS)

    const throwingGuide = await sendRpc(session.url, {
      token: session.token,
      body: {
        jsonrpc: '2.0',
        id: 5,
        method: 'resources/read',
        params: { uri: ORCHESTRATION_GUIDE_RESOURCE_URI }
      }
    })
    expect(throwingGuide.body?.error?.code).toBe(-32603)
  })

  it('enforces caller role authorization on tools/call so worker tokens cannot invoke lead/peer-only tools directly (Arch Finding #1)', async () => {
    const listProjects = vi.fn(async () => ({ projects: [] }))
    const searchSessions = vi.fn(async () => ({ sessions: [] }))
    const waitSession = vi.fn(async () => ({
      settled: true,
      state: 'idle' as const,
      runId: null,
      latestAssistantSummary: null,
      structuredOutput: null,
      next: null
    }))
    const configureSession = vi.fn(async () => ({
      session: {
        sessionId: 'sess-other',
        title: 'Other',
        projectId: null,
        role: 'peer' as const,
        parentSessionId: null,
        rootRunGroupId: null,
        executorProfileId: 'default-pi',
        executorKind: 'pi-core',
        runtimeProvider: 'pi-core' as const,
        permissionCeiling: 'review' as const,
        worktreeId: null,
        worktreeBranch: null,
        worktreePath: null,
        environmentId: 'local',
        state: 'idle' as const,
        activeTaskId: null,
        activeRunId: null,
        pendingInboxCount: 0,
        createdAt: 1,
        updatedAt: 1
      },
      executorProfileId: 'default-pi',
      model: null,
      reasoningEffort: null,
      permissionCeiling: 'review' as const
    }))

    const dispatcher = createFakeDispatcher({
      listProjects,
      searchSessions,
      waitSession,
      configureSession,
      resolveToolExposureContext: (caller) =>
        caller.callerSessionId === 'sess-lead-role'
          ? { includeCrossSessionTools: true, includeAdvancedSessionTools: true }
          : { includeCrossSessionTools: false, includeAdvancedSessionTools: false }
    })

    const mod = createModule({
      sessionOrchestrationEnabled: () => true,
      externalEnabled: false
    })
    mod.setOrchestrationDispatcher(dispatcher)

    const workerSession = await mod.issueOrchestrationSessionToken({
      callerSessionId: 'sess-worker-role',
      callerRunId: 'run-worker-1',
      permissionCeiling: 'workspace-write',
      hopDepth: 1,
      runGroupId: 'grp-role',
      environmentId: 'local'
    })
    const leadSession = await mod.issueOrchestrationSessionToken({
      callerSessionId: 'sess-lead-role',
      callerRunId: 'run-lead-1',
      permissionCeiling: 'workspace-write',
      hopDepth: 0,
      runGroupId: 'grp-role',
      environmentId: 'local'
    })

    const leadPeerOnlyCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [
      { name: 'tuff_project_list', arguments: {} },
      { name: 'tuff_session_list', arguments: {} },
      { name: 'tuff_session_search', arguments: { query: 'test' } },
      { name: 'tuff_session_read', arguments: { sessionId: 'sess-other' } },
      { name: 'tuff_session_wait', arguments: { sessionId: 'sess-other', timeoutMs: 10 } },
      {
        name: 'tuff_session_configure',
        arguments: { sessionId: 'sess-other', executorProfileId: 'profile:cli:codex' }
      },
      {
        name: 'tuff_session_spawn',
        arguments: { title: 'Sneak', executorProfileId: 'default-pi' }
      },
      {
        name: 'tuff_session_transfer',
        arguments: { action: 'fork', sourceSessionId: 'sess-other' }
      },
      { name: 'tuff_worktree_handoff', arguments: { slug: 'sneak' } }
    ]

    let rpcId = 1
    for (const call of leadPeerOnlyCalls) {
      const workerAttempt = await sendRpc(workerSession.url, {
        token: workerSession.token,
        body: {
          jsonrpc: '2.0',
          id: rpcId++,
          method: 'tools/call',
          params: call
        }
      })
      expect(workerAttempt.status).toBe(200)
      expect(workerAttempt.body?.result).toMatchObject({ isError: true })
      const text =
        (workerAttempt.body?.result as { content?: Array<{ text: string }> })?.content?.[0]?.text ??
        ''
      expect(text, `${call.name} should reject worker role`).toContain(
        SessionOrchestrationErrorCode.UnauthorizedCaller
      )
    }

    expect(listProjects).not.toHaveBeenCalled()
    expect(dispatcher.listSessions).not.toHaveBeenCalled()
    expect(searchSessions).not.toHaveBeenCalled()
    expect(dispatcher.readSession).not.toHaveBeenCalled()
    expect(waitSession).not.toHaveBeenCalled()
    expect(configureSession).not.toHaveBeenCalled()
    expect(dispatcher.spawnSession).not.toHaveBeenCalled()
    expect(dispatcher.transferSession).not.toHaveBeenCalled()
    expect(dispatcher.worktreeHandoff).not.toHaveBeenCalled()

    // Worker can still invoke core tools.
    const workerCap = await sendRpc(workerSession.url, {
      token: workerSession.token,
      body: {
        jsonrpc: '2.0',
        id: rpcId++,
        method: 'tools/call',
        params: { name: 'tuff_orch_capabilities', arguments: {} }
      }
    })
    expect(workerCap.body?.result).toMatchObject({ isError: false })

    // Lead token IS authorized to invoke coordination tools.
    const leadConfigure = await sendRpc(leadSession.url, {
      token: leadSession.token,
      body: {
        jsonrpc: '2.0',
        id: rpcId++,
        method: 'tools/call',
        params: {
          name: 'tuff_session_configure',
          arguments: { sessionId: 'sess-other', executorProfileId: 'default-pi' }
        }
      }
    })
    expect(leadConfigure.body?.result).toMatchObject({ isError: false })
    expect(configureSession).toHaveBeenCalledTimes(1)
  })

  it('exposes projectId: null in tuff_session_list & tuff_session_search schemas and preserves null vs undefined (Thread 18)', async () => {
    const listSpec = ORCHESTRATION_MCP_TOOL_SPECS.find((s) => s.name === 'tuff_session_list')
    const searchSpec = ORCHESTRATION_MCP_TOOL_SPECS.find((s) => s.name === 'tuff_session_search')
    expect(
      (
        (listSpec?.inputSchema.properties as Record<string, unknown>)?.projectId as {
          type?: unknown
        }
      )?.type
    ).toEqual(['string', 'null'])
    expect(
      (
        (searchSpec?.inputSchema.properties as Record<string, unknown>)?.projectId as {
          type?: unknown
        }
      )?.type
    ).toEqual(['string', 'null'])

    const listSessions = vi.fn<OrchestrationMcpDispatcher['listSessions']>(async () => ({
      sessions: [],
      tasks: [],
      nextCursor: null
    }))
    const searchSessions = vi.fn<NonNullable<OrchestrationMcpDispatcher['searchSessions']>>(
      async () => ({ sessions: [] })
    )
    const dispatcher = createFakeDispatcher({
      listSessions,
      searchSessions,
      resolveToolExposureContext: () => ({ includeCrossSessionTools: true })
    })
    const { executeOrchestrationMcpTool } = await import('./orchestrator-mcp-tools')
    const scope: SessionTokenScope = {
      callerSessionId: 'sess-lead',
      callerRunId: 'run-1',
      permissionCeiling: 'review',
      hopDepth: 0,
      runGroupId: 'grp-1',
      environmentId: 'local'
    }
    const signal = new AbortController().signal

    const listNull = await executeOrchestrationMcpTool(
      'tuff_session_list',
      { projectId: null },
      scope,
      dispatcher,
      signal
    )
    expect(listNull.isError).toBe(false)
    expect(listSessions).toHaveBeenLastCalledWith(
      scope,
      expect.objectContaining({ projectId: null }),
      signal
    )
    expect(Object.hasOwn(listSessions.mock.calls.at(-1)![1], 'projectId')).toBe(true)

    const listOmitted = await executeOrchestrationMcpTool(
      'tuff_session_list',
      {},
      scope,
      dispatcher,
      signal
    )
    expect(listOmitted.isError).toBe(false)
    expect(Object.hasOwn(listSessions.mock.calls.at(-1)![1], 'projectId')).toBe(false)

    const searchNull = await executeOrchestrationMcpTool(
      'tuff_session_search',
      { query: 'unassigned', projectId: null },
      scope,
      dispatcher,
      signal
    )
    expect(searchNull.isError).toBe(false)
    expect(searchSessions).toHaveBeenLastCalledWith(
      scope,
      expect.objectContaining({ query: 'unassigned', projectId: null }),
      signal
    )
    expect(Object.hasOwn(searchSessions.mock.calls.at(-1)![1], 'projectId')).toBe(true)

    const searchOmitted = await executeOrchestrationMcpTool(
      'tuff_session_search',
      { query: 'unassigned' },
      scope,
      dispatcher,
      signal
    )
    expect(searchOmitted.isError).toBe(false)
    expect(Object.hasOwn(searchSessions.mock.calls.at(-1)![1], 'projectId')).toBe(false)
  })

  it('keeps 65,536-byte tuff_session_read, tuff_session_list, and tuff_session_search responses valid JSON with accurate nextCursor (Thread 19)', async () => {
    const { executeOrchestrationMcpTool } = await import('./orchestrator-mcp-tools')
    const scope: SessionTokenScope = {
      callerSessionId: 'sess-lead',
      callerRunId: 'run-1',
      permissionCeiling: 'review',
      hopDepth: 0,
      runGroupId: 'grp-1',
      environmentId: 'local'
    }
    const signal = new AbortController().signal

    // 1. 65,536-byte forward read with quotes/newlines + emoji surrogate pairs stays valid JSON with exact nextCursor.
    const fullContent = `${'A"B\n'.repeat(16_000)}🚀${'Z'.repeat(5_000)}`
    const forwardContent = fullContent.slice(0, 65_536)
    const backwardSlice = fullContent.slice(100, 65_636)
    const makeSummary = (idx: number) => ({
      sessionId: `sess-big-${idx}`,
      title: `Session #${idx} ${'T'.repeat(900)}`,
      projectId: 'proj-alpha',
      role: 'peer' as const,
      parentSessionId: null,
      rootRunGroupId: 'grp-1',
      executorProfileId: 'default-pi',
      executorKind: 'pi-core',
      runtimeProvider: 'pi-core' as const,
      permissionCeiling: 'review' as const,
      worktreeId: null,
      worktreeBranch: `branch-${idx}-${'b'.repeat(200)}`,
      worktreePath: null,
      environmentId: 'local',
      state: 'idle' as const,
      activeTaskId: null,
      activeRunId: null,
      pendingInboxCount: 0,
      createdAt: 1_700_000_000_000 + idx,
      updatedAt: 1_700_000_100_000 - idx
    })
    const manySessions = Array.from({ length: 80 }, (_, idx) => makeSummary(idx))

    const dispatcher = createFakeDispatcher({
      resolveToolExposureContext: () => ({ includeCrossSessionTools: true }),
      readSession: vi.fn(async (_caller, input) => {
        if (input.beforePosition !== undefined) {
          return {
            sessionId: input.sessionId,
            view: 'messages' as const,
            content: backwardSlice,
            nextCursor: 'before:100',
            truncated: true,
            totalChars: fullContent.length
          }
        }
        return {
          sessionId: input.sessionId,
          view: 'messages' as const,
          content: forwardContent,
          nextCursor: String(forwardContent.length),
          truncated: true,
          totalChars: fullContent.length
        }
      }),
      listSessions: vi.fn(async (_caller, input) => ({
        sessions: manySessions,
        tasks: [],
        nextCursor: input.cursor === 'final-page' ? null : 'sl1:snap1234abcd5678:80'
      })),
      searchSessions: vi.fn(async () => ({
        sessions: manySessions
      }))
    })

    const fwdRes = await executeOrchestrationMcpTool(
      'tuff_session_read',
      { sessionId: 'sess-1', maxChars: 65_536 },
      scope,
      dispatcher,
      signal
    )
    expect(fwdRes.isError).toBe(false)
    expect(Buffer.byteLength(fwdRes.output, 'utf8')).toBeLessThanOrEqual(
      ORCHESTRATION_MCP_MAX_OUTPUT_BYTES
    )
    const parsedFwd = JSON.parse(fwdRes.output) as {
      content: string
      nextCursor: string | null
      truncated: boolean
    }
    expect(parsedFwd.truncated).toBe(true)
    expect(parsedFwd.content).toBe(forwardContent.slice(0, parsedFwd.content.length))
    expect(parsedFwd.nextCursor).toBe(String(parsedFwd.content.length))
    expect(parsedFwd.content).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)

    // Backward read shrinks from the start (keeping tail) and advances `before:<pos>` cursor accurately.
    const bwdRes = await executeOrchestrationMcpTool(
      'tuff_session_read',
      { sessionId: 'sess-1', beforePosition: 65_636, maxChars: 65_536 },
      scope,
      dispatcher,
      signal
    )
    expect(bwdRes.isError).toBe(false)
    expect(Buffer.byteLength(bwdRes.output, 'utf8')).toBeLessThanOrEqual(
      ORCHESTRATION_MCP_MAX_OUTPUT_BYTES
    )
    const parsedBwd = JSON.parse(bwdRes.output) as {
      content: string
      nextCursor: string | null
      truncated: boolean
    }
    expect(parsedBwd.truncated).toBe(true)
    expect(parsedBwd.content).toBe(
      backwardSlice.slice(backwardSlice.length - parsedBwd.content.length)
    )
    const expectedNewStart = 100 + (backwardSlice.length - parsedBwd.content.length)
    expect(parsedBwd.nextCursor).toBe(`before:${expectedNewStart}`)

    // 2. Oversized tuff_session_list stays valid JSON and recomputes snapshot cursor (`sl1:...`) & keyset fallback (`sk1:...`).
    const listRes = await executeOrchestrationMcpTool(
      'tuff_session_list',
      { allProjects: true, limit: 80 },
      scope,
      dispatcher,
      signal
    )
    expect(listRes.isError).toBe(false)
    expect(Buffer.byteLength(listRes.output, 'utf8')).toBeLessThanOrEqual(
      ORCHESTRATION_MCP_MAX_OUTPUT_BYTES
    )
    const parsedList = JSON.parse(listRes.output) as {
      sessions: Array<{ sessionId: string }>
      nextCursor: string | null
    }
    expect(parsedList.sessions.length).toBeGreaterThan(0)
    expect(parsedList.sessions.length).toBeLessThan(80)
    expect(parsedList.nextCursor).toBe(`sl1:snap1234abcd5678:${parsedList.sessions.length}`)

    const listFinalRes = await executeOrchestrationMcpTool(
      'tuff_session_list',
      { allProjects: true, limit: 80, cursor: 'final-page' },
      scope,
      dispatcher,
      signal
    )
    expect(listFinalRes.isError).toBe(false)
    expect(Buffer.byteLength(listFinalRes.output, 'utf8')).toBeLessThanOrEqual(
      ORCHESTRATION_MCP_MAX_OUTPUT_BYTES
    )
    const parsedFinalList = JSON.parse(listFinalRes.output) as {
      sessions: Array<{ sessionId: string; updatedAt: number }>
      nextCursor: string | null
    }
    const lastDelivered = parsedFinalList.sessions.at(-1)!
    expect(parsedFinalList.nextCursor).toBe(
      `sk1:${lastDelivered.updatedAt}:${lastDelivered.sessionId}`
    )

    // 3. Oversized tuff_session_search stays valid JSON and marks truncated: true.
    const searchRes = await executeOrchestrationMcpTool(
      'tuff_session_search',
      { query: 'Session', allProjects: true, limit: 50 },
      scope,
      dispatcher,
      signal
    )
    expect(searchRes.isError).toBe(false)
    expect(Buffer.byteLength(searchRes.output, 'utf8')).toBeLessThanOrEqual(
      ORCHESTRATION_MCP_MAX_OUTPUT_BYTES
    )
    const parsedSearch = JSON.parse(searchRes.output) as {
      sessions: Array<{ sessionId: string }>
      truncated?: boolean
    }
    expect(parsedSearch.sessions.length).toBeGreaterThan(0)
    expect(parsedSearch.sessions.length).toBeLessThan(80)
    expect(parsedSearch.truncated).toBe(true)
  })
})
