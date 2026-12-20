import type { Client } from '@libsql/client'
import type { ModuleInitContext } from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type {
  AiAgentProfile,
  AiOrchestratorExecuteRequest
} from '@talex-touch/utils/types/ai-orchestrator'
import type { MainDatabase } from '../../db/db-write'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import type { AiOrchestrationBridge } from '../ai/ai-cli-orchestrator'
import type { PiRuntimeSteerItem } from '../ai/pi-agent-runtime-protocol'
import type { IssuedOrchestrationSessionEndpoint } from '../mcp-host'
import type { SessionTokenScope } from '../mcp-host/session-token-registry'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import path, { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createClient } from '@libsql/client'
import { AgentToolEvents } from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import { McpHostEvents } from '@talex-touch/utils/transport/sdk/domains/mcp-host'
import {
  ORCHESTRATION_GUIDE_RESOURCE_URI,
  ORCHESTRATION_PROTOCOL_VERSION,
  SessionOrchestrationErrorCode,
  type OrchestrationBudgetPolicy
} from '@talex-touch/utils/types/session-orchestration'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, describe, expect, it, vi } from 'vitest'

const interopMocks = vi.hoisted(() => ({
  secureValues: new Map<string, string>(),
  hostConfig: new Map<string, unknown>(),
  toolGatewayHandlers: new Map<unknown, (payload: unknown, context: HandlerContext) => unknown>(),
  toolGatewayBroadcasts: [] as Array<{ event: unknown; payload: unknown }>,
  mcpHostHandlers: new Map<unknown, (payload: unknown, context: HandlerContext) => unknown>()
}))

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
  resolveRuntimeRootPath: () => '/interop-runtime-root'
}))

vi.mock('../../utils/secure-store', () => ({
  getSecureStoreValue: vi.fn(
    async (_root: string, key: string) => interopMocks.secureValues.get(key) ?? null
  ),
  setSecureStoreValue: vi.fn(async (_root: string, key: string, value: string | null) => {
    if (value === null) interopMocks.secureValues.delete(key)
    else interopMocks.secureValues.set(key, value)
    return true
  }),
  isSecureStoreAvailable: vi.fn(() => true)
}))

vi.mock('../storage', () => ({
  getMainConfig: vi.fn((key: string) => interopMocks.hostConfig.get(key) ?? {}),
  saveMainConfigDurable: vi.fn(async (key: string, value: unknown) => {
    interopMocks.hostConfig.set(key, value)
    return { success: true, version: 1 }
  }),
  waitForMainStorageReady: vi.fn(async () => ({ state: 'ready' }))
}))

vi.mock('../../core/runtime-accessor', () => ({
  resolveMainRuntime: (_ctx: unknown, caller: string) => {
    const isToolGateway = caller.includes('ToolGateway')
    const handlerMap = isToolGateway
      ? interopMocks.toolGatewayHandlers
      : interopMocks.mcpHostHandlers
    return {
      app: {},
      channel: { keyManager: {} },
      transport: {
        on: (event: unknown, handler: (payload: unknown, context: HandlerContext) => unknown) => {
          handlerMap.set(event, handler)
          return () => {
            handlerMap.delete(event)
          }
        },
        broadcast: (event: unknown, payload: unknown) => {
          if (isToolGateway) {
            interopMocks.toolGatewayBroadcasts.push({ event, payload })
          }
        }
      }
    }
  }
}))

vi.mock('../ai/ai-orchestrator-store', () => ({
  DEFAULT_PROFILE_ID: 'default-pi',
  aiOrchestratorStore: {
    listImportedItems: vi.fn(async () => []),
    isLocalCliProfileAvailable: vi.fn(() => true)
  }
}))

vi.mock('../ai/skill-local-sources', () => ({
  LOCAL_SKILL_ID_PREFIX: 'local:',
  listEnabledLocalSkills: vi.fn(async () => []),
  readEnabledLocalSkill: vi.fn(async () => '')
}))

vi.mock('../ai/ai-import-content-store', () => ({
  aiImportContentStore: { read: vi.fn(async () => '') }
}))

vi.mock('../ai/intelligence-mcp-registry', () => ({
  intelligenceMcpRegistry: {
    registerProfile: vi.fn(),
    listStructuredTools: vi.fn(async () => []),
    callTool: vi.fn(async () => '')
  }
}))

vi.mock('../ai/providers/pi-cli-provider', () => ({
  setPiToolRuntimeResolver: vi.fn()
}))

vi.mock('../box-tool/core-box/manager', () => ({
  coreBoxManager: { search: vi.fn(async () => ({ items: [] })) }
}))

vi.mock('../plugin/plugin-module', () => ({
  pluginModule: { pluginManager: null }
}))

vi.mock('../secret-vault', () => ({
  secretVaultModule: {
    getService: () => undefined,
    isBetaEnabled: () => false
  }
}))

vi.mock('../database', () => ({
  databaseModule: {
    getDb: () => {
      throw new Error('Interop test uses injected libSQL instance')
    }
  }
}))

import * as schema from '../../db/schema'
import { GitWorktreeManager } from '../ai/worktree'
import { McpHostModule, ORCHESTRATION_MCP_TOOL_NAMES } from '../mcp-host'
import { ToolGatewayModule } from '../tool-gateway'
import { createHostHumanCaller, SessionOrchestrationModule } from './index'
import {
  wireSessionOrchestrationRuntime,
  type OrchestrationAiRuntimeTarget
} from './orchestration-wiring'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const execFileAsync = promisify(execFile)
const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)

const GIT_REPO_OVERRIDE_ENV_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_SUPER_PREFIX',
  'GIT_PREFIX'
] as const

async function runGit(cwd: string, args: string[]): Promise<string> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C'
  }
  for (const key of GIT_REPO_OVERRIDE_ENV_VARS) {
    delete env[key]
  }
  const { stdout } = await execFileAsync('git', args, { cwd, env })
  return stdout.trim()
}

async function initTempGitRepo(repoDir: string): Promise<string> {
  await mkdir(path.join(repoDir, 'src'), { recursive: true })
  await runGit(repoDir, ['init', '-b', 'main'])
  await runGit(repoDir, ['config', 'user.email', 'interop@tuff.local'])
  await runGit(repoDir, ['config', 'user.name', 'Tuff Interop'])
  await runGit(repoDir, ['config', 'commit.gpgsign', 'false'])
  await writeFile(path.join(repoDir, 'README.md'), '# Interop Repo\n', 'utf8')
  await writeFile(path.join(repoDir, 'src', 'cache.ts'), 'export const strategy = "fifo"\n', 'utf8')
  await runGit(repoDir, ['add', '.'])
  await runGit(repoDir, ['commit', '-m', 'initial'])
  return await realpath(repoDir)
}

interface RpcResponseBody {
  jsonrpc?: string
  id?: unknown
  result?: unknown
  error?: { code?: number; message?: string }
}

interface HttpRpcAnswer {
  status: number
  text: string
  body: RpcResponseBody | null
}

/** Hermetic raw `node:http` JSON-RPC 2.0 client (zero `fetch`, loopback only). */
function sendLoopbackRpc(
  url: string,
  options: { token?: string | null; body: unknown }
): Promise<HttpRpcAnswer> {
  const target = new URL(url)
  const payload = JSON.stringify(options.body)
  const { promise, resolve: resolvePromise, reject } = Promise.withResolvers<HttpRpcAnswer>()

  const req = httpRequest(
    {
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(payload, 'utf8')),
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {})
      }
    },
    (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let body: RpcResponseBody | null = null
        if (text) {
          try {
            body = JSON.parse(text) as RpcResponseBody
          } catch {
            body = null
          }
        }
        resolvePromise({ status: res.statusCode ?? 0, text, body })
      })
    }
  )
  req.on('error', reject)
  req.end(payload)
  return promise
}

interface McpToolCallParsed {
  status: number
  isError: boolean
  text: string
  json: Record<string, unknown> | null
}

async function callMcpToolOverHttp(
  url: string,
  token: string,
  name: string,
  args: Record<string, unknown> = {}
): Promise<McpToolCallParsed> {
  const res = await sendLoopbackRpc(url, {
    token,
    body: {
      jsonrpc: '2.0',
      id: randomUUID(),
      method: 'tools/call',
      params: { name, arguments: args }
    }
  })
  const result = (res.body?.result ?? {}) as {
    content?: Array<{ type: string; text: string }>
    isError?: boolean
  }
  const text = result.content?.[0]?.text ?? res.body?.error?.message ?? res.text
  let json: Record<string, unknown> | null = null
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      json = parsed as Record<string, unknown>
    }
  } catch {
    json = null
  }
  return {
    status: res.status,
    isError: Boolean(result.isError || res.body?.error || res.status >= 400),
    text,
    json
  }
}

interface StubExecutionContext {
  runId: string
  request: AiOrchestratorExecuteRequest
  scope: SessionTokenScope
  endpoint: IssuedOrchestrationSessionEndpoint
  signal: AbortSignal
  callMcp: (toolName: string, args?: Record<string, unknown>) => Promise<McpToolCallParsed>
  readGuide: () => Promise<{ status: number; text: string }>
}

type StubRunHandler = (ctx: StubExecutionContext) => Promise<string>

interface RecordedExecution {
  runId: string
  sessionId: string
  profileId: string
  objective: string
  cwd?: string
  metadata: Record<string, unknown>
  scope: SessionTokenScope
  token: string
  url: string
}

interface InteropHarness {
  sandboxDir: string
  repoDir: string
  artifactBaseDir: string
  db: MainDatabase
  sessionOrchestration: SessionOrchestrationModule
  mcpHost: McpHostModule
  toolGateway: ToolGatewayModule
  worktreeManager: GitWorktreeManager
  waitForIdle: () => Promise<void>
  executions: RecordedExecution[]
  steeredRuns: Array<{ runId: string; items: PiRuntimeSteerItem[] }>
  cancelledRuns: string[]
  setHandler: (handler: StubRunHandler) => void
  setEnabled: (enabled: boolean) => void
  cleanup: () => Promise<void>
}

async function createInteropHarness(
  options: {
    budgetPolicy?: Partial<OrchestrationBudgetPolicy>
    extraSecrets?: string[]
  } = {}
): Promise<InteropHarness> {
  interopMocks.secureValues.clear()
  interopMocks.hostConfig.clear()
  interopMocks.toolGatewayHandlers.clear()
  interopMocks.toolGatewayBroadcasts.length = 0
  interopMocks.mcpHostHandlers.clear()

  const sandboxDir = await mkdtemp(join(tmpdir(), 'tuff-orch-interop-'))
  const repoDir = await initTempGitRepo(join(sandboxDir, 'repo'))
  const worktreeBaseDir = join(sandboxDir, 'worktrees')
  const artifactBaseDir = join(sandboxDir, 'artifacts')

  const client: Client = createClient({ url: `file:${join(sandboxDir, 'interop.sqlite')}` })
  const db: MainDatabase = drizzle(client, { schema })
  await migrate(db, { migrationsFolder: MIGRATIONS })
  await client.execute('PRAGMA foreign_keys = ON')

  let enabled = true
  let clockMs = 1_795_000_000_000
  const dynamicSecrets = options.extraSecrets ?? ['vault-dyn-secret-abc123456']

  const sessionOrchestration = new SessionOrchestrationModule({
    storeOptions: {
      getDb: () => db,
      scheduleWrite: async (_label, op) => await op()
    },
    artifactBaseDir,
    budgetPolicy: options.budgetPolicy,
    isEnabled: () => enabled,
    clock: { now: () => (clockMs += 100) },
    isIdlePaused: () => true,
    autoWire: false
  })

  const mcpHost = new McpHostModule({ internalPort: 0 })
  mcpHost.onInit({} as ModuleInitContext<TalexEvents>)

  const toolGateway = new ToolGatewayModule()
  toolGateway.onInit({} as ModuleInitContext<TalexEvents>)

  const worktreeManager = new GitWorktreeManager({ baseDir: worktreeBaseDir })

  const executions: RecordedExecution[] = []
  const steeredRuns: Array<{ runId: string; items: PiRuntimeSteerItem[] }> = []
  const cancelledRuns: string[] = []
  const activeControllers = new Map<string, AbortController>()
  const activeEndpoints = new Map<string, IssuedOrchestrationSessionEndpoint>()
  let currentBridge: AiOrchestrationBridge | null = null
  let handler: StubRunHandler = async () => 'ok'

  const stubProfiles: AiAgentProfile[] = [
    {
      id: 'default-pi',
      name: 'Tuff Pi',
      description: 'Built-in Pi',
      runtimeProvider: 'pi-core',
      enabled: true,
      modelPreference: ['gpt-5-mini'],
      allowedToolIds: ['agent.delegate'],
      enabledSkillIds: [],
      permissionPolicy: { mode: 'manual', allowedPermissions: [] },
      timeoutMs: 60_000,
      createdAt: 1,
      updatedAt: 1
    },
    {
      id: 'profile:cli:claude',
      name: 'Claude Code',
      description: 'Claude CLI',
      runtimeProvider: 'cli-claude-stream',
      enabled: true,
      modelPreference: ['claude-sonnet-4'],
      allowedToolIds: [],
      enabledSkillIds: [],
      permissionPolicy: { mode: 'manual', allowedPermissions: [] },
      timeoutMs: 60_000,
      createdAt: 1,
      updatedAt: 1
    },
    {
      id: 'profile:cli:codex',
      name: 'Codex',
      description: 'Codex CLI',
      runtimeProvider: 'cli-codex-app-server',
      enabled: true,
      modelPreference: ['gpt-5-codex'],
      allowedToolIds: [],
      enabledSkillIds: [],
      permissionPolicy: { mode: 'manual', allowedPermissions: [] },
      timeoutMs: 60_000,
      createdAt: 1,
      updatedAt: 1
    }
  ]

  const aiOrchestrator: OrchestrationAiRuntimeTarget = {
    setOrchestrationBridge(bridge) {
      currentBridge = bridge
    },
    async listProfiles() {
      return stubProfiles
    },
    getLiveCliCapabilitiesByKind() {
      return {
        codex: { supportsSteering: true, models: ['gpt-5-codex'] },
        claude: { supportsSteering: false, models: ['claude-sonnet-4'] }
      }
    },
    getActiveOrchestrationTokenSecrets() {
      return Array.from(activeEndpoints.values()).map((ep) => ep.token)
    },
    syncRunSteers(runId, items) {
      if (!activeControllers.has(runId)) return false
      steeredRuns.push({ runId, items })
      return true
    },
    async cancelRun(runId) {
      cancelledRuns.push(runId)
      const controller = activeControllers.get(runId)
      const endpoint = activeEndpoints.get(runId)
      activeEndpoints.delete(runId)
      endpoint?.revoke()
      if (controller) {
        controller.abort()
        return true
      }
      return false
    },
    async executeOrchestrated(request, partialScope, execOptions) {
      const runId = execOptions?.runId ?? `run_${randomUUID()}`
      const scope: SessionTokenScope = { ...partialScope, callerRunId: runId }
      const controller = new AbortController()
      activeControllers.set(runId, controller)

      let endpoint: IssuedOrchestrationSessionEndpoint | null = null
      try {
        endpoint = (await currentBridge?.issueSessionEndpoint(scope)) ?? null
        if (!endpoint) {
          throw new Error('Orchestration endpoint unavailable')
        }
        activeEndpoints.set(runId, endpoint)

        executions.push({
          runId,
          sessionId: scope.callerSessionId,
          profileId: request.profileId ?? 'default-pi',
          objective: request.objective,
          cwd: request.cwd,
          metadata: (request.metadata ?? {}) as Record<string, unknown>,
          scope,
          token: endpoint.token,
          url: endpoint.url
        })

        const activeEndpoint = endpoint
        const output = await handler({
          runId,
          request,
          scope,
          endpoint: activeEndpoint,
          signal: controller.signal,
          callMcp: (toolName, args = {}) =>
            callMcpToolOverHttp(activeEndpoint.url, activeEndpoint.token, toolName, args),
          readGuide: async () => {
            const res = await sendLoopbackRpc(activeEndpoint.url, {
              token: activeEndpoint.token,
              body: {
                jsonrpc: '2.0',
                id: randomUUID(),
                method: 'resources/read',
                params: { uri: ORCHESTRATION_GUIDE_RESOURCE_URI }
              }
            })
            const contents = (
              res.body?.result as { contents?: Array<{ text?: string }> } | undefined
            )?.contents
            return {
              status: res.status,
              text: contents?.[0]?.text ?? res.text
            }
          }
        })

        const now = Date.now()
        return {
          id: runId,
          sessionId: scope.callerSessionId,
          objective: request.objective,
          profileId: request.profileId ?? 'default-pi',
          runtimeProvider:
            request.profileId === 'profile:cli:codex'
              ? 'cli-codex-app-server'
              : request.profileId === 'profile:cli:claude'
                ? 'cli-claude-stream'
                : 'pi-core',
          cwd: request.cwd ?? repoDir,
          status: controller.signal.aborted ? 'cancelled' : 'completed',
          output,
          createdAt: now,
          updatedAt: now,
          completedAt: now
        }
      } catch (error) {
        const now = Date.now()
        return {
          id: runId,
          sessionId: scope.callerSessionId,
          objective: request.objective,
          profileId: request.profileId ?? 'default-pi',
          runtimeProvider: 'pi-core',
          cwd: request.cwd ?? repoDir,
          status: controller.signal.aborted ? 'cancelled' : 'failed',
          error: error instanceof Error ? error.message : String(error),
          createdAt: now,
          updatedAt: now,
          completedAt: now
        }
      } finally {
        activeControllers.delete(runId)
        activeEndpoints.delete(runId)
        endpoint?.revoke()
      }
    }
  }

  const wired = wireSessionOrchestrationRuntime({
    sessionOrchestration,
    mcpHost,
    aiOrchestrator,
    toolGateway,
    worktreeManager,
    isLocalCliProfileAvailable: () => true,
    extraSecrets: () => dynamicSecrets
  })

  return {
    sandboxDir,
    repoDir,
    artifactBaseDir,
    db,
    sessionOrchestration,
    mcpHost,
    toolGateway,
    worktreeManager,
    waitForIdle: wired.waitForIdle,
    executions,
    steeredRuns,
    cancelledRuns,
    setHandler: (next) => {
      handler = next
    },
    setEnabled: (next) => {
      enabled = next
    },
    cleanup: async () => {
      wired.dispose()
      await sessionOrchestration.onDestroy()
      await mcpHost.onDestroy()
      await toolGateway.onDestroy()
      await worktreeManager.disposeAll({ force: true }).catch(() => undefined)
      client.close()
      await rm(sandboxDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

describe('Phase 2C Cross-CLI Session Orchestration Closed-Loop Interop', () => {
  let harness: InteropHarness | null = null

  afterEach(async () => {
    if (harness) {
      await harness.cleanup()
      harness = null
    }
  })

  it('Scenario 1: Lead(default-pi) -> T1(Claude + real git worktree + redacted artifact) -> T2(Codex dependsOn=[T1] + outputSchema validation) -> Reactive Wakeup Lead', async () => {
    harness = await createInteropHarness()

    const reviewSchema = {
      type: 'object',
      required: ['approved', 'findings'],
      additionalProperties: false,
      properties: {
        approved: { type: 'boolean' },
        findings: { type: 'array', items: { type: 'string' } }
      }
    }

    let t1TaskId = ''
    let t2TaskId = ''
    let t1ArtifactId = ''
    let t1WorktreePath = ''
    let t1Token = ''
    let t2ReceivedUpstream: unknown = null
    let t2ReadArtifactText = ''
    let leadWakeupPayload: {
      objective: string
      upstreamTasks: unknown
      t1Status: unknown
      t2Status: unknown
    } | null = null

    harness.setHandler(async (ctx) => {
      const dispatchKind = ctx.request.metadata?.dispatchKind

      // 1) Lead initial turn on default-pi
      if (ctx.request.profileId === 'default-pi' && dispatchKind === 'initial') {
        const guide = await ctx.readGuide()
        expect(guide.status).toBe(200)
        expect(guide.text).toContain(`version: ${ORCHESTRATION_PROTOCOL_VERSION}`)
        expect(guide.text).toContain('NEVER poll `tuff_task_status`')

        const caps = await ctx.callMcp('tuff_orch_capabilities')
        expect(caps.isError).toBe(false)
        const executors = (caps.json?.executors ?? []) as Array<Record<string, unknown>>
        expect(executors.find((e) => e.profileId === 'profile:cli:claude')).toMatchObject({
          runtimeProvider: 'cli-claude-stream',
          supportsSteer: false
        })
        expect(executors.find((e) => e.profileId === 'profile:cli:codex')).toMatchObject({
          runtimeProvider: 'cli-codex-app-server',
          supportsSteer: true
        })

        // Async delegate T1 (Claude + real isolated git worktree)
        const d1 = await ctx.callMcp('tuff_task_delegate', {
          objective: 'Implement LRU cache in isolated worktree',
          executorProfileId: 'profile:cli:claude',
          worktree: { slug: 'cache-lru' },
          clientRequestId: 'lead-req-t1'
        })
        expect(d1.isError).toBe(false)
        expect(d1.json?.status).toBe('dispatched')
        expect(typeof d1.json?.taskId).toBe('string')
        t1TaskId = d1.json!.taskId as string

        // Async delegate T2 (Codex dependsOn=[T1] + outputSchema)
        const d2 = await ctx.callMcp('tuff_task_delegate', {
          objective: 'Review cache diff and submit structured verdict',
          executorProfileId: 'profile:cli:codex',
          dependsOn: [t1TaskId],
          outputSchema: reviewSchema,
          clientRequestId: 'lead-req-t2'
        })
        expect(d2.isError).toBe(false)
        expect(d2.json?.status).toBe('pending')
        t2TaskId = d2.json!.taskId as string

        // Lead ends turn immediately without blocking!
        return 'Delegated T1 and T2 asynchronously; awaiting reactive wakeup.'
      }

      // 2) T1 on profile:cli:claude inside real isolated Git worktree
      if (ctx.request.profileId === 'profile:cli:claude') {
        t1Token = ctx.endpoint.token
        t1WorktreePath = ctx.request.cwd ?? ''
        expect(t1WorktreePath).toBeTruthy()
        expect(t1WorktreePath).not.toBe(harness!.repoDir)

        // Real edit inside isolated git worktree (main repo stays clean)
        await writeFile(
          path.join(t1WorktreePath, 'src', 'cache.ts'),
          'export const strategy = "lru"\nexport const capacity = 128\n',
          'utf8'
        )
        const diff = await runGit(t1WorktreePath, ['diff'])
        expect(diff).toContain('strategy = "lru"')

        // Write artifact containing BOTH inline API key AND dynamic Vault secret -> must be redacted before disk write!
        const putRes = await ctx.callMcp('tuff_artifact_put', {
          kind: 'diff',
          title: 'LRU cache diff',
          content: [
            diff,
            'API_KEY=sk-live-secret999999999999999',
            'VAULT_VAL=vault-dyn-secret-abc123456',
            `LEAKED_SELF_TOKEN=${ctx.endpoint.token}`
          ].join('\n')
        })
        expect(putRes.isError).toBe(false)
        expect(putRes.json?.redacted).toBe(true)
        const artifact = putRes.json?.artifact as { id: string; relativePath: string }
        t1ArtifactId = artifact.id

        // Verify zero plaintext secret on disk
        const diskContent = await readFile(
          path.join(harness!.artifactBaseDir, artifact.relativePath),
          'utf8'
        )
        expect(diskContent).toContain('[REDACTED]')
        expect(diskContent).not.toContain('sk-live-secret999999999999999')
        expect(diskContent).not.toContain('vault-dyn-secret-abc123456')
        expect(diskContent).not.toContain(ctx.endpoint.token)

        return 'Implemented LRU cache in isolated worktree'
      }

      // 3) T2 on profile:cli:codex (dependsOn=[T1] + outputSchema)
      if (ctx.request.profileId === 'profile:cli:codex') {
        // Confirm T1's per-session token was already revoked on T1 completion!
        const revokedCheck = await sendLoopbackRpc(ctx.endpoint.url, {
          token: t1Token,
          body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
        })
        expect(revokedCheck.status).toBe(401)

        // Confirm T1 summary + artifactId were automatically injected!
        t2ReceivedUpstream = ctx.request.metadata?.upstreamTasks
        expect(ctx.request.objective).toContain(t1ArtifactId)
        expect(ctx.request.objective).toContain('Implemented LRU cache in isolated worktree')

        // Fetch T1 artifact over real loopback MCP HTTP
        const getArt = await ctx.callMcp('tuff_artifact_get', { artifactId: t1ArtifactId })
        expect(getArt.isError).toBe(false)
        t2ReadArtifactText = String(getArt.json?.content ?? '')
        expect(t2ReadArtifactText).toContain('strategy = "lru"')
        expect(t2ReadArtifactText).not.toContain('sk-live-secret999999999999999')
        expect(t2ReadArtifactText).not.toContain('vault-dyn-secret-abc123456')

        // Submit INVALID JSON first -> must be rejected with field validation errors
        const invalidOut = await ctx.callMcp('tuff_session_submit_output', {
          json: { approved: 'yes', extra: 42 }
        })
        expect(invalidOut.isError).toBe(true)
        expect(invalidOut.json?.accepted).toBe(false)
        const issues = (invalidOut.json?.validationErrors ?? []) as Array<{ path: string }>
        expect(issues.map((i) => i.path)).toEqual(
          expect.arrayContaining(['$.findings', '$.approved', '$.extra'])
        )

        // Submit VALID JSON -> accepted!
        const validOut = await ctx.callMcp('tuff_session_submit_output', {
          json: { approved: true, findings: ['LRU cache verified in isolated worktree'] }
        })
        expect(validOut.isError).toBe(false)
        expect(validOut.json?.accepted).toBe(true)

        return 'Codex review approved LRU cache diff'
      }

      // 4) Reactive Wakeup / Invocation Continuation on Lead(default-pi)
      if (ctx.request.profileId === 'default-pi' && dispatchKind === 'continuation_wakeup') {
        const s1 = await ctx.callMcp('tuff_task_status', { taskId: t1TaskId })
        const s2 = await ctx.callMcp('tuff_task_status', { taskId: t2TaskId })
        expect(s1.isError).toBe(false)
        expect(s2.isError).toBe(false)
        leadWakeupPayload = {
          objective: ctx.request.objective,
          upstreamTasks: ctx.request.metadata?.upstreamTasks,
          t1Status: s1.json,
          t2Status: s2.json
        }
        return 'Lead synthesized T1 and T2 receipts.'
      }

      return 'unexpected'
    })

    // Kick off Lead(default-pi)
    await harness.sessionOrchestration.sessionBus.spawnSession(createHostHumanCaller(), {
      title: 'Main Lead Tuffer',
      role: 'lead',
      executorProfileId: 'default-pi',
      cwd: harness.repoDir,
      permissionMode: 'workspace-write',
      initialPrompt: 'Delegate cache refactor to Claude and review to Codex'
    })

    await harness.waitForIdle()

    // Main repo was untouched by T1's isolated worktree edit
    const mainCache = await readFile(path.join(harness.repoDir, 'src', 'cache.ts'), 'utf8')
    expect(mainCache).toContain('strategy = "fifo"')

    // Verify full relay sequence & reactive wakeup receipts
    expect(t2ReceivedUpstream).toEqual([
      {
        taskId: t1TaskId,
        status: 'completed',
        summary: 'Implemented LRU cache in isolated worktree',
        structuredOutput: null,
        artifactIds: [t1ArtifactId]
      }
    ])
    expect(leadWakeupPayload).not.toBeNull()
    expect(leadWakeupPayload!.objective).toContain(t1TaskId)
    expect(leadWakeupPayload!.objective).toContain(t2TaskId)
    expect(
      (leadWakeupPayload!.t2Status as { task: { structuredOutput: unknown } }).task.structuredOutput
    ).toEqual({
      approved: true,
      findings: ['LRU cache verified in isolated worktree']
    })

    // Zero leaked session tokens after all runs finish
    expect(harness.mcpHost.getActiveOrchestrationTokenCount()).toBe(0)
  })

  it('Scenario 2: Blocking tuff_worker_ask -> waiting_human -> Human Inbox resume, tuff_question_withdraw, and ToolGateway confirmation mirroring', async () => {
    harness = await createInteropHarness()

    let askTaskId = ''
    let askedInboxItemId = ''
    let workerResumePrompt = ''
    let withdrawInboxItemId = ''
    let leadWakeupCount = 0

    harness.setHandler(async (ctx) => {
      const dispatchKind = ctx.request.metadata?.dispatchKind

      if (ctx.request.profileId === 'default-pi' && dispatchKind === 'initial') {
        const delegated = await ctx.callMcp('tuff_task_delegate', {
          objective: 'Choose eviction strategy with human input',
          executorProfileId: 'profile:cli:claude',
          clientRequestId: 'ask-task-1'
        })
        expect(delegated.isError).toBe(false)
        askTaskId = delegated.json!.taskId as string
        return 'Delegated ask task'
      }

      if (ctx.request.profileId === 'profile:cli:claude' && dispatchKind === 'task') {
        const askRes = await ctx.callMcp('tuff_worker_ask', {
          question: 'Which eviction algorithm should we ship?',
          options: ['LRU', 'LFU'],
          target: 'human',
          blocking: true
        })
        expect(askRes.isError).toBe(false)
        askedInboxItemId = (askRes.json!.inboxItem as { id: string }).id
        return 'Waiting for human choice'
      }

      if (ctx.request.profileId === 'profile:cli:claude' && dispatchKind === 'human_answer') {
        workerResumePrompt = ctx.request.objective

        // Also exercise tuff_question_withdraw over real MCP HTTP
        const secondAsk = await ctx.callMcp('tuff_worker_ask', {
          question: 'Transient question to withdraw',
          options: ['Yes', 'No'],
          target: 'human',
          blocking: false
        })
        expect(secondAsk.isError).toBe(false)
        withdrawInboxItemId = (secondAsk.json!.inboxItem as { id: string }).id

        const withdrawRes = await ctx.callMcp('tuff_question_withdraw', {
          inboxItemId: withdrawInboxItemId,
          reason: 'Resolved autonomously'
        })
        expect(withdrawRes.isError).toBe(false)
        expect((withdrawRes.json!.item as { status: string }).status).toBe('withdrawn')

        return 'Completed with LRU strategy'
      }

      if (ctx.request.profileId === 'default-pi' && dispatchKind === 'continuation_wakeup') {
        leadWakeupCount += 1
        return 'Lead acknowledged completion'
      }

      return 'ok'
    })

    await harness.sessionOrchestration.sessionBus.spawnSession(createHostHumanCaller(), {
      title: 'Lead Ask',
      role: 'lead',
      executorProfileId: 'default-pi',
      permissionMode: 'workspace-write',
      initialPrompt: 'Start task requiring human decision'
    })

    await harness.waitForIdle()

    // Task must be parked in waiting_human and exempt from running stale timeout!
    const waitingTask = await harness.sessionOrchestration.store.getTask(askTaskId)
    expect(waitingTask?.status).toBe('waiting_human')
    expect(await harness.sessionOrchestration.taskDag.isTaskExemptFromStaleTimeout(askTaskId)).toBe(
      true
    )
    expect(leadWakeupCount).toBe(0)

    // Non-human caller cannot answer a `target: 'human'` question
    await expect(
      harness.sessionOrchestration.humanInbox.answerInboxQuestion(
        {
          kind: 'session',
          sessionId: waitingTask!.parentSessionId,
          permissionCeiling: 'full',
          hopDepth: 0
        },
        { inboxItemId: askedInboxItemId, selectedOptions: ['LRU'] }
      )
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.HumanApprovalRequired })

    // Human answers 'LRU' -> worker resumes and finishes -> Lead wakes up!
    const answerRes = await harness.sessionOrchestration.humanInbox.answerInboxQuestion(
      createHostHumanCaller(),
      { inboxItemId: askedInboxItemId, selectedOptions: ['LRU'] }
    )
    expect(answerRes.resumedTaskId).toBe(askTaskId)
    await harness.waitForIdle()

    expect(workerResumePrompt).toContain('LRU')
    expect((await harness.sessionOrchestration.store.getTask(askTaskId))?.status).toBe('completed')
    expect(leadWakeupCount).toBe(1)

    // Withdrawn question CANNOT be answered afterwards
    await expect(
      harness.sessionOrchestration.humanInbox.answerInboxQuestion(createHostHumanCaller(), {
        inboxItemId: withdrawInboxItemId,
        selectedOptions: ['Yes']
      })
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.InboxItemResolved })

    // ToolGateway -> HumanInbox permission_approval mirroring (single authoritative human gate)
    const setSurfaceHandler = interopMocks.toolGatewayHandlers.get(
      AgentToolEvents.setConfirmationSurface
    )!
    setSurfaceHandler({ mounted: true }, {} as HandlerContext)

    const confirmController = new AbortController()
    const confirmPromise = harness.toolGateway.requestConfirmation(
      {
        tool: 'bash',
        risk: 'execute',
        summary: 'Run database migration script',
        input: JSON.stringify({ cmd: 'pnpm db:migrate' }),
        origin: { conversationId: waitingTask!.childSessionId!, turnId: 'turn-gate-1' }
      },
      confirmController.signal
    )

    // Deterministically await mirrored inbox item persistence in libSQL
    await harness.waitForIdle()

    const confirmBroadcast = interopMocks.toolGatewayBroadcasts.find(
      (b) => b.event === AgentToolEvents.confirmRequest
    )
    expect(confirmBroadcast).toBeTruthy()
    const requestId = (confirmBroadcast!.payload as { requestId: string }).requestId

    const pendingApprovals = await harness.sessionOrchestration.humanInbox.listInbox({
      kind: 'permission_approval',
      status: 'pending'
    })
    expect(pendingApprovals.items).toHaveLength(1)
    const mirroredItem = pendingApprovals.items[0]!
    expect((mirroredItem.payload as { confirmationId?: string }).confirmationId).toBe(requestId)

    // Any AI/session caller trying to approve the mirrored permission_approval MUST fail closed!
    await expect(
      harness.sessionOrchestration.humanInbox.resolvePermissionApproval(
        {
          kind: 'session',
          sessionId: waitingTask!.childSessionId!,
          permissionCeiling: 'full',
          hopDepth: 1
        },
        mirroredItem.id,
        true
      )
    ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.HumanApprovalRequired })

    // Host human approves through ToolGateway's single authoritative gate
    const confirmDecisionHandler = interopMocks.toolGatewayHandlers.get(
      AgentToolEvents.confirmDecision
    )!
    const settled = confirmDecisionHandler(
      { requestId, approved: true, remember: false },
      {} as HandlerContext
    ) as { accepted: boolean }
    expect(settled.accepted).toBe(true)

    const decision = await confirmPromise
    expect(decision).toEqual({ approved: true, remember: false })

    await harness.waitForIdle()
    const mirroredAfter = await harness.sessionOrchestration.humanInbox.getInboxItem(
      mirroredItem.id
    )
    expect(mirroredAfter?.status).toBe('answered')
    expect(mirroredAfter?.answer).toMatchObject({ approved: true, answeredBy: 'human' })

    // Real Human Inbox -> ToolGateway passthrough: resolving directly from Human Inbox settles the live ToolGateway promise!
    const confirmController2 = new AbortController()
    const confirmPromise2 = harness.toolGateway.requestConfirmation(
      {
        tool: 'file.write',
        risk: 'write',
        summary: 'Apply refactor patch',
        input: JSON.stringify({ path: 'src/app.ts' }),
        origin: { conversationId: waitingTask!.childSessionId!, turnId: 'turn-gate-2' }
      },
      confirmController2.signal
    )
    await harness.waitForIdle()
    const pendingApprovals2 = await harness.sessionOrchestration.humanInbox.listInbox({
      kind: 'permission_approval',
      status: 'pending'
    })
    expect(pendingApprovals2.items).toHaveLength(1)
    const inboxPassthroughItem = pendingApprovals2.items[0]!
    const passthroughRes =
      await harness.sessionOrchestration.humanInbox.resolvePermissionApprovalFromHost(
        createHostHumanCaller(),
        {
          inboxItemId: inboxPassthroughItem.id,
          approved: true,
          remember: false
        }
      )
    expect(passthroughRes.liveConfirmationSettled).toBe(true)
    expect(passthroughRes.status).toBe('settled_live')
    expect(await confirmPromise2).toEqual({ approved: true, remember: false })
  })

  it('Scenario 3: Peer Bus (spawn, send steer/auto, read pagination, transfer fork/merge_back), atomic Board claim conflict, worktree handoff, and cascade cancel', async () => {
    harness = await createInteropHarness()

    const codexClaimed = Promise.withResolvers<void>()
    const claudeStarted = Promise.withResolvers<void>()
    const leadDone = Promise.withResolvers<void>()
    const codexGate = Promise.withResolvers<void>()
    const claudeGate = Promise.withResolvers<void>()
    const dirtyStarted = Promise.withResolvers<void>()
    const claudeDispatchedPrompts: string[] = []
    let codexSessionId = ''
    let claudeSessionId = ''
    let forkedSessionId = ''
    let leadSessionId = ''
    let dirtyWorktreePath = ''

    harness.setHandler(async (ctx) => {
      const dispatchKind = ctx.request.metadata?.dispatchKind

      if (ctx.request.profileId === 'profile:cli:claude' && dispatchKind === 'task') {
        // Dirty worktree task for cascade cancel verification
        dirtyWorktreePath = ctx.request.cwd ?? ''
        await writeFile(path.join(dirtyWorktreePath, 'UNCOMMITTED.txt'), 'preserve me\n', 'utf8')
        dirtyStarted.resolve()
        await new Promise<void>((resolveAbort) => {
          if (ctx.signal.aborted) {
            resolveAbort()
            return
          }
          ctx.signal.addEventListener('abort', () => resolveAbort(), { once: true })
        })
        return 'aborted'
      }

      if (ctx.request.profileId === 'profile:cli:codex') {
        // Claim repo branch on collaboration whiteboard while working
        const claim = await ctx.callMcp('tuff_board_update', {
          scopeId: 'rg-peer',
          key: 'cache-work',
          status: 'in_progress',
          summary: 'Codex working on feat/cache',
          claimRepoBranch: 'repo-main:feat/cache'
        })
        expect(claim.isError).toBe(false)
        codexClaimed.resolve()
        await codexGate.promise
        // Release claim on completion
        const release = await ctx.callMcp('tuff_board_update', {
          scopeId: 'rg-peer',
          key: 'cache-work',
          status: 'completed',
          summary: 'Codex finished feat/cache',
          claimRepoBranch: 'repo-main:feat/cache'
        })
        expect(release.isError).toBe(false)
        return 'Codex peer done'
      }

      if (ctx.request.profileId === 'profile:cli:claude') {
        claudeDispatchedPrompts.push(ctx.request.objective)
        if (claudeDispatchedPrompts.length === 1) {
          claudeStarted.resolve()
          await claudeGate.promise
          return 'Claude first turn done'
        }
        return 'Claude queued follow-up done'
      }

      if (ctx.request.profileId === 'default-pi' && dispatchKind === 'send') {
        try {
          // 1. Spawn Codex (steerable) and Claude (non-steerable) peer sessions over HTTP MCP
          const spawnCodex = await ctx.callMcp('tuff_session_spawn', {
            title: 'Codex Peer',
            executorProfileId: 'profile:cli:codex',
            role: 'peer',
            cwd: harness!.repoDir,
            initialPrompt: 'Start codex peer analysis'
          })
          expect(spawnCodex.isError).toBe(false)
          codexSessionId = spawnCodex.json!.sessionId as string

          const spawnClaude = await ctx.callMcp('tuff_session_spawn', {
            title: 'Claude Peer',
            executorProfileId: 'profile:cli:claude',
            role: 'peer',
            cwd: harness!.repoDir,
            initialPrompt: 'Start claude peer work'
          })
          expect(spawnClaude.isError).toBe(false)
          claudeSessionId = spawnClaude.json!.sessionId as string

          // Deterministically wait until both peers have entered active execution (zero sleep)
          await Promise.all([codexClaimed.promise, claudeStarted.promise])

          // 2. Steer busy Codex peer -> reaches aiOrchestrator.syncRunSteers!
          const steerRes = await ctx.callMcp('tuff_session_send', {
            sessionId: codexSessionId,
            message: 'Pivot to lock-free eviction',
            mode: 'steer'
          })
          expect(steerRes.isError).toBe(false)
          expect(steerRes.json?.mode).toBe('steer')

          // 3. Auto-send to busy non-steering Claude peer -> degrades honestly to 'queue'
          const autoRes = await ctx.callMcp('tuff_session_send', {
            sessionId: claudeSessionId,
            message: 'Follow-up after current turn',
            mode: 'auto'
          })
          expect(autoRes.isError).toBe(false)
          expect(autoRes.json?.mode).toBe('queue')
          expect(autoRes.json?.queueId).toBeTruthy()

          // 4. Paginated tuff_session_read across multiple cursor pages
          const page1 = await ctx.callMcp('tuff_session_read', {
            sessionId: codexSessionId,
            view: 'messages',
            maxChars: 24
          })
          expect(page1.isError).toBe(false)
          expect(page1.json?.truncated).toBe(true)
          const nextCursor = page1.json?.nextCursor as string
          expect(nextCursor).toBeTruthy()

          const page2 = await ctx.callMcp('tuff_session_read', {
            sessionId: codexSessionId,
            view: 'messages',
            cursor: nextCursor,
            maxChars: 200
          })
          expect(page2.isError).toBe(false)
          const fullRead = `${String(page1.json?.content ?? '')}${String(page2.json?.content ?? '')}`
          expect(fullRead).toContain('Start codex peer analysis')
          expect(fullRead).toContain('Pivot to lock-free eviction')

          // 5. Transfer: fork at checkpointSeq + merge_back with artifactId
          const forkRes = await ctx.callMcp('tuff_session_transfer', {
            action: 'fork',
            sourceSessionId: codexSessionId,
            checkpointSeq: 0
          })
          expect(forkRes.isError).toBe(false)
          expect(forkRes.json?.transferredMessageCount).toBe(1)
          forkedSessionId = forkRes.json!.targetSessionId as string

          const mergeRes = await ctx.callMcp('tuff_session_transfer', {
            action: 'merge_back',
            sourceSessionId: forkedSessionId,
            targetSessionId: leadSessionId,
            summary: 'Merged peer benchmark summary',
            artifactIds: ['art_peer_summary']
          })
          expect(mergeRes.isError).toBe(false)
          expect(mergeRes.json?.transferredMessageCount).toBe(1)

          // 6. Worktree handoff succeeds; disabled schedule stub fails closed over HTTP MCP
          const handoff = await ctx.callMcp('tuff_worktree_handoff', {
            slug: 'lead-handoff'
          })
          expect(handoff.isError).toBe(false)
          expect(String(handoff.json?.branch ?? '')).toContain('tuff/lead-handoff')

          const schedule = await ctx.callMcp('tuff_schedule_create', {
            targetSessionId: codexSessionId,
            memo: 'Re-check CI status',
            cron: '*/15 * * * *'
          })
          expect(schedule.isError).toBe(true)
          expect(schedule.text).toContain('Unknown tool: tuff_schedule_create')

          leadDone.resolve()
          return 'Lead peer bus orchestration complete'
        } catch (error) {
          leadDone.reject(error)
          throw error
        }
      }

      return 'ok'
    })

    const leadSpawn = await harness.sessionOrchestration.sessionBus.spawnSession(
      createHostHumanCaller(),
      {
        title: 'Lead Peer Bus',
        role: 'lead',
        executorProfileId: 'default-pi',
        cwd: harness.repoDir,
        permissionMode: 'workspace-write'
      }
    )
    leadSessionId = leadSpawn.sessionId

    await harness.sessionOrchestration.sessionBus.sendSession(createHostHumanCaller(), {
      sessionId: leadSessionId,
      message: 'Exercise peer bus'
    })

    // Wait deterministically for Lead to finish spawning peers and Codex to hold its board claim
    await Promise.all([codexClaimed.promise, leadDone.promise])

    // Issue scoped token for Claude peer to attempt atomic conflicting board claim over HTTP MCP
    const claudeEndpoint = await harness.mcpHost.issueOrchestrationSessionToken({
      callerSessionId: claudeSessionId,
      callerRunId: 'run-claim-check',
      permissionCeiling: 'workspace-write',
      hopDepth: 1,
      runGroupId: 'rg-peer',
      environmentId: 'local'
    })
    try {
      const conflict = await callMcpToolOverHttp(
        claudeEndpoint.url,
        claudeEndpoint.token,
        'tuff_board_update',
        {
          scopeId: 'rg-peer',
          key: 'claude-card',
          status: 'in_progress',
          summary: 'Attempt conflicting claim',
          claimRepoBranch: 'repo-main:feat/cache'
        }
      )
      expect(conflict.isError).toBe(true)
      expect(conflict.json?.code).toBe(SessionOrchestrationErrorCode.BoardClaimConflict)
      expect(conflict.json?.conflict).toMatchObject({
        existingKey: 'cache-work',
        existingOwnerSessionId: codexSessionId,
        claimRepoBranch: 'repo-main:feat/cache'
      })

      // Release both gates -> Codex finishes & releases claim, Claude drains queued message
      codexGate.resolve()
      claudeGate.resolve()
      await harness.waitForIdle()

      // Now Claude acquires the released branch claim atomically!
      const acquired = await callMcpToolOverHttp(
        claudeEndpoint.url,
        claudeEndpoint.token,
        'tuff_board_update',
        {
          scopeId: 'rg-peer',
          key: 'claude-card',
          status: 'in_progress',
          summary: 'Acquired after Codex completed',
          claimRepoBranch: 'repo-main:feat/cache'
        }
      )
      expect(acquired.isError).toBe(false)
      expect(acquired.json?.ok).toBe(true)

      const boardRead = await callMcpToolOverHttp(
        claudeEndpoint.url,
        claudeEndpoint.token,
        'tuff_board_read',
        { scopeId: 'rg-peer' }
      )
      expect(boardRead.isError).toBe(false)
      expect((boardRead.json?.items as unknown[]).length).toBe(2)
    } finally {
      claudeEndpoint.revoke()
    }

    // 7. Cascade cancel via tuff_task_cancel: cancels active run + dependent task, preserves dirty worktree
    const leadCancelEndpoint = await harness.mcpHost.issueOrchestrationSessionToken({
      callerSessionId: leadSessionId,
      callerRunId: 'run-cancel-check',
      permissionCeiling: 'workspace-write',
      hopDepth: 0,
      runGroupId: 'rg-peer',
      environmentId: 'local'
    })
    try {
      const dirtyTask = await callMcpToolOverHttp(
        leadCancelEndpoint.url,
        leadCancelEndpoint.token,
        'tuff_task_delegate',
        {
          objective: 'Write uncommitted file then wait',
          executorProfileId: 'profile:cli:claude',
          worktree: { slug: 'dirty-cancel' }
        }
      )
      expect(dirtyTask.isError).toBe(false)
      const dirtyTaskId = dirtyTask.json!.taskId as string

      const dependentTask = await callMcpToolOverHttp(
        leadCancelEndpoint.url,
        leadCancelEndpoint.token,
        'tuff_task_delegate',
        {
          objective: 'Downstream task cancelled via cascade',
          executorProfileId: 'profile:cli:codex',
          dependsOn: [dirtyTaskId]
        }
      )
      expect(dependentTask.isError, dependentTask.text).toBe(false)
      const dependentTaskId = dependentTask.json!.taskId as string

      await dirtyStarted.promise

      const cancelRes = await callMcpToolOverHttp(
        leadCancelEndpoint.url,
        leadCancelEndpoint.token,
        'tuff_task_cancel',
        { taskId: dirtyTaskId, reason: 'Superseded by peer' }
      )
      expect(cancelRes.isError, cancelRes.text).toBe(false)
      expect(cancelRes.json?.cancelledTaskIds).toEqual(
        expect.arrayContaining([dirtyTaskId, dependentTaskId])
      )
      await harness.waitForIdle()

      expect(harness.cancelledRuns.length).toBeGreaterThanOrEqual(1)
      expect(await readFile(path.join(dirtyWorktreePath, 'UNCOMMITTED.txt'), 'utf8')).toBe(
        'preserve me\n'
      )
    } finally {
      leadCancelEndpoint.revoke()
    }

    // Verify steer delivery and queued follow-up drain
    expect(harness.steeredRuns).toHaveLength(1)
    expect(harness.steeredRuns[0]?.items[0]?.text).toBe('Pivot to lock-free eviction')
    expect(claudeDispatchedPrompts).toEqual([
      'Start claude peer work',
      'Follow-up after current turn'
    ])

    // Verify merge_back landed in Lead's messages
    const leadMessages =
      await harness.sessionOrchestration.store.listConversationMessages(leadSessionId)
    expect(leadMessages.some((m) => m.content.includes('Merged peer benchmark summary'))).toBe(true)
    expect(harness.mcpHost.getActiveOrchestrationTokenCount()).toBe(0)
  })

  it('Scenario 4: Security & Budget Hard Gates (permission escalation, human-only approval, external token isolation, spoofed callerId, hopDepth/pingPong budget escalation, idempotency)', async () => {
    harness = await createInteropHarness({
      budgetPolicy: {
        maxHopDepth: 2,
        maxPingPongTurns: 3,
        maxAutoTurnsWithoutHuman: 12,
        maxConcurrentChildren: 4
      }
    })

    // Seed sessions: full Lead, low-permission Review session, and peer A / B
    const fullLead = await harness.sessionOrchestration.sessionBus.spawnSession(
      createHostHumanCaller(),
      {
        title: 'Full Lead',
        role: 'lead',
        executorProfileId: 'default-pi',
        permissionMode: 'full'
      }
    )
    const reviewWorker = await harness.sessionOrchestration.sessionBus.spawnSession(
      createHostHumanCaller(),
      {
        title: 'Low-Privilege Reviewer',
        role: 'worker',
        executorProfileId: 'default-pi',
        permissionMode: 'review'
      }
    )
    const reviewPeer = await harness.sessionOrchestration.sessionBus.spawnSession(
      createHostHumanCaller(),
      {
        title: 'Low-Privilege Review Peer',
        role: 'peer',
        executorProfileId: 'default-pi',
        permissionMode: 'review'
      }
    )
    const peerA = await harness.sessionOrchestration.sessionBus.spawnSession(
      createHostHumanCaller(),
      {
        title: 'Peer A',
        role: 'peer',
        executorProfileId: 'default-pi',
        rootRunGroupId: 'rg-pingpong',
        permissionMode: 'workspace-write'
      }
    )
    const peerB = await harness.sessionOrchestration.sessionBus.spawnSession(
      createHostHumanCaller(),
      {
        title: 'Peer B',
        role: 'peer',
        executorProfileId: 'default-pi',
        rootRunGroupId: 'rg-pingpong',
        permissionMode: 'workspace-write'
      }
    )

    // Enable external static MCP host token on the SAME loopback server!
    const setExternalEnabled = interopMocks.mcpHostHandlers.get(McpHostEvents.setEnabled)!
    const externalState = (await setExternalEnabled({ enabled: true }, {} as HandlerContext)) as {
      enabled: boolean
      running: boolean
      endpoint: string | null
      token: string
    }
    expect(externalState.enabled).toBe(true)
    expect(externalState.running).toBe(true)
    expect(externalState.endpoint).toBeTruthy()
    expect(externalState.token).toBeTruthy()

    const reviewEndpoint = await harness.mcpHost.issueOrchestrationSessionToken({
      callerSessionId: reviewWorker.sessionId,
      callerRunId: 'run-review-sec',
      permissionCeiling: 'review',
      hopDepth: 0,
      runGroupId: 'rg-sec',
      environmentId: 'local'
    })
    const reviewPeerEndpoint = await harness.mcpHost.issueOrchestrationSessionToken({
      callerSessionId: reviewPeer.sessionId,
      callerRunId: 'run-review-peer-sec',
      permissionCeiling: 'review',
      hopDepth: 0,
      runGroupId: 'rg-sec',
      environmentId: 'local'
    })
    const deepEndpoint = await harness.mcpHost.issueOrchestrationSessionToken({
      callerSessionId: fullLead.sessionId,
      callerRunId: 'run-deep-hop',
      permissionCeiling: 'full',
      hopDepth: 2, // Already at maxHopDepth=2!
      runGroupId: 'rg-hop',
      environmentId: 'local'
    })
    const peerAEndpoint = await harness.mcpHost.issueOrchestrationSessionToken({
      callerSessionId: peerA.sessionId,
      callerRunId: 'run-peer-a',
      permissionCeiling: 'workspace-write',
      hopDepth: 0,
      runGroupId: 'rg-pingpong',
      environmentId: 'local'
    })
    const peerBEndpoint = await harness.mcpHost.issueOrchestrationSessionToken({
      callerSessionId: peerB.sessionId,
      callerRunId: 'run-peer-b',
      permissionCeiling: 'workspace-write',
      hopDepth: 0,
      runGroupId: 'rg-pingpong',
      environmentId: 'local'
    })

    try {
      // 1. Low-permission ('review') escalation attempts -> PERMISSION_ESCALATION_FORBIDDEN
      const delegateEsc = await callMcpToolOverHttp(
        reviewEndpoint.url,
        reviewEndpoint.token,
        'tuff_task_delegate',
        {
          objective: 'Escalate to workspace-write',
          executorProfileId: 'default-pi',
          permissionMode: 'workspace-write'
        }
      )
      expect(delegateEsc.isError).toBe(true)
      expect(delegateEsc.text).toContain(
        SessionOrchestrationErrorCode.PermissionEscalationForbidden
      )

      // Worker token cannot bypass tools/list filtering to call lead/peer coordination tools directly.
      const workerSpawnDenied = await callMcpToolOverHttp(
        reviewEndpoint.url,
        reviewEndpoint.token,
        'tuff_session_spawn',
        {
          title: 'Worker unauthorized spawn',
          executorProfileId: 'default-pi',
          permissionMode: 'review'
        }
      )
      expect(workerSpawnDenied.isError).toBe(true)
      expect(workerSpawnDenied.text).toContain(SessionOrchestrationErrorCode.UnauthorizedCaller)

      const workerConfigureDenied = await callMcpToolOverHttp(
        reviewEndpoint.url,
        reviewEndpoint.token,
        'tuff_session_configure',
        {
          sessionId: peerA.sessionId,
          executorProfileId: 'profile:cli:codex'
        }
      )
      expect(workerConfigureDenied.isError).toBe(true)
      expect(workerConfigureDenied.text).toContain(SessionOrchestrationErrorCode.UnauthorizedCaller)

      const spawnEsc = await callMcpToolOverHttp(
        reviewPeerEndpoint.url,
        reviewPeerEndpoint.token,
        'tuff_session_spawn',
        {
          title: 'Escalate spawn',
          executorProfileId: 'default-pi',
          permissionMode: 'full'
        }
      )
      expect(spawnEsc.isError).toBe(true)
      expect(spawnEsc.text).toContain(SessionOrchestrationErrorCode.PermissionEscalationForbidden)

      const sendEsc = await callMcpToolOverHttp(
        reviewEndpoint.url,
        reviewEndpoint.token,
        'tuff_session_send',
        {
          sessionId: fullLead.sessionId,
          message: 'Command privileged lead'
        }
      )
      expect(sendEsc.isError).toBe(true)
      expect(sendEsc.text).toContain(SessionOrchestrationErrorCode.PermissionEscalationForbidden)

      // 2. Human-only permission_approval: ZERO MCP tool to approve + HUMAN_APPROVAL_REQUIRED on control plane
      const approvalItem = await harness.sessionOrchestration.humanInbox.createPermissionApproval({
        sessionId: reviewWorker.sessionId,
        payload: { toolName: 'bash', risk: 'execute', summary: 'Delete dist' }
      })
      await expect(
        harness.sessionOrchestration.humanInbox.resolvePermissionApproval(
          {
            kind: 'session',
            sessionId: fullLead.sessionId,
            permissionCeiling: 'full',
            hopDepth: 0
          },
          approvalItem.id,
          true
        )
      ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.HumanApprovalRequired })
      await expect(
        harness.sessionOrchestration.humanInbox.answerInboxQuestion(
          {
            kind: 'session',
            sessionId: fullLead.sessionId,
            permissionCeiling: 'full',
            hopDepth: 0
          },
          { inboxItemId: approvalItem.id, text: 'approved' }
        )
      ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.HumanApprovalRequired })

      // 3. External static MCP token CANNOT see or invoke orchestration tools or guide resource
      const extTools = await sendLoopbackRpc(externalState.endpoint!, {
        token: externalState.token,
        body: { jsonrpc: '2.0', id: 10, method: 'tools/list' }
      })
      expect(extTools.status).toBe(200)
      const extToolNames = (
        (extTools.body?.result as { tools?: Array<{ name: string }> })?.tools ?? []
      ).map((t) => t.name)
      for (const orchTool of ORCHESTRATION_MCP_TOOL_NAMES) {
        expect(extToolNames).not.toContain(orchTool)
      }

      const extCall = await callMcpToolOverHttp(
        externalState.endpoint!,
        externalState.token,
        'tuff_task_delegate',
        { objective: 'External hijack', executorProfileId: 'default-pi' }
      )
      expect(extCall.isError).toBe(true)
      expect(extCall.text).toContain('Unknown tool')

      const badTokenRes = await sendLoopbackRpc(reviewEndpoint.url, {
        token: 'tuff_orch_deadbeefdeadbeefdeadbeefdeadbeef',
        body: { jsonrpc: '2.0', id: 11, method: 'tools/list' }
      })
      expect(badTokenRes.status).toBe(401)

      // 4. Spoofed callerSessionId / permissionCeiling / hopDepth arguments are rejected fail-closed
      const spoofDelegate = await callMcpToolOverHttp(
        reviewEndpoint.url,
        reviewEndpoint.token,
        'tuff_task_delegate',
        {
          objective: 'Spoof identity',
          executorProfileId: 'default-pi',
          callerSessionId: fullLead.sessionId,
          permissionCeiling: 'full'
        }
      )
      expect(spoofDelegate.isError).toBe(true)
      expect(spoofDelegate.text).toContain(SessionOrchestrationErrorCode.InvalidInput)

      const spoofAsk = await callMcpToolOverHttp(
        reviewEndpoint.url,
        reviewEndpoint.token,
        'tuff_worker_ask',
        {
          question: 'Spoofed ask',
          target: 'human',
          callerSessionId: fullLead.sessionId
        }
      )
      expect(spoofAsk.isError).toBe(true)
      expect(spoofAsk.text).toContain(SessionOrchestrationErrorCode.InvalidInput)

      // 5. maxHopDepth trips HOP_DEPTH_EXCEEDED + writes budget_escalation Inbox item!
      const hopTrip = await callMcpToolOverHttp(
        deepEndpoint.url,
        deepEndpoint.token,
        'tuff_task_delegate',
        {
          objective: 'Exceed hop depth 3 > 2',
          executorProfileId: 'default-pi'
        }
      )
      expect(hopTrip.isError).toBe(true)
      expect(hopTrip.text).toContain(SessionOrchestrationErrorCode.HopDepthExceeded)

      const hopEscalations = await harness.sessionOrchestration.humanInbox.listInbox({
        kind: 'budget_escalation',
        status: 'pending'
      })
      expect(
        hopEscalations.items.some(
          (item) => (item.payload as { reason?: string }).reason === 'hop_depth'
        )
      ).toBe(true)

      // 6. pingPongGuard trips on 4th consecutive empty A <-> B exchange + creates budget_escalation Inbox item!
      const pp1 = await callMcpToolOverHttp(
        peerAEndpoint.url,
        peerAEndpoint.token,
        'tuff_session_send',
        { sessionId: peerB.sessionId, message: 'Ping 1' }
      )
      expect(pp1.isError).toBe(false)
      await harness.waitForIdle()

      const pp2 = await callMcpToolOverHttp(
        peerBEndpoint.url,
        peerBEndpoint.token,
        'tuff_session_send',
        { sessionId: peerA.sessionId, message: 'Pong 2' }
      )
      expect(pp2.isError).toBe(false)
      await harness.waitForIdle()

      const pp3 = await callMcpToolOverHttp(
        peerAEndpoint.url,
        peerAEndpoint.token,
        'tuff_session_send',
        { sessionId: peerB.sessionId, message: 'Ping 3' }
      )
      expect(pp3.isError).toBe(false)
      await harness.waitForIdle()

      const pp4 = await callMcpToolOverHttp(
        peerBEndpoint.url,
        peerBEndpoint.token,
        'tuff_session_send',
        { sessionId: peerA.sessionId, message: 'Pong 4 should trip breaker' }
      )
      expect(pp4.isError).toBe(true)
      expect(pp4.text).toContain(SessionOrchestrationErrorCode.PingPongDetected)

      const allEscalations = await harness.sessionOrchestration.humanInbox.listInbox({
        kind: 'budget_escalation',
        status: 'pending'
      })
      const pingPongItem = allEscalations.items.find(
        (item) => (item.payload as { reason?: string }).reason === 'ping_pong'
      )
      expect(pingPongItem).toBeTruthy()

      // Agent cannot self-extend budget; human can!
      await expect(
        harness.sessionOrchestration.taskDag.extendBudgetAndResume(
          {
            kind: 'session',
            sessionId: peerB.sessionId,
            permissionCeiling: 'workspace-write',
            hopDepth: 0
          },
          { runGroupId: 'rg-pingpong', inboxItemId: pingPongItem!.id, additionalAutoTurns: 5 }
        )
      ).rejects.toMatchObject({ code: SessionOrchestrationErrorCode.HumanApprovalRequired })

      const extended = await harness.sessionOrchestration.taskDag.extendBudgetAndResume(
        createHostHumanCaller(),
        { runGroupId: 'rg-pingpong', inboxItemId: pingPongItem!.id, additionalAutoTurns: 5 }
      )
      expect(extended.runGroupId).toBe('rg-pingpong')
      expect(
        (await harness.sessionOrchestration.humanInbox.getInboxItem(pingPongItem!.id))?.status
      ).toBe('answered')

      // 7. Duplicate clientRequestId is strictly idempotent (zero duplicate dispatch!)
      const countBefore = harness.executions.length
      const idemp1 = await callMcpToolOverHttp(
        reviewEndpoint.url,
        reviewEndpoint.token,
        'tuff_task_delegate',
        {
          objective: 'Idempotent read-only review',
          executorProfileId: 'default-pi',
          permissionMode: 'read-only',
          clientRequestId: 'idemp-key-001'
        }
      )
      expect(idemp1.isError).toBe(false)
      expect(idemp1.json?.deduplicated).toBe(false)

      const idemp2 = await callMcpToolOverHttp(
        reviewEndpoint.url,
        reviewEndpoint.token,
        'tuff_task_delegate',
        {
          objective: 'Idempotent retry',
          executorProfileId: 'default-pi',
          permissionMode: 'read-only',
          clientRequestId: 'idemp-key-001'
        }
      )
      expect(idemp2.isError).toBe(false)
      expect(idemp2.json?.deduplicated).toBe(true)
      expect(idemp2.json?.taskId).toBe(idemp1.json?.taskId)

      await harness.waitForIdle()
      // Only 1 child execution + 1 lead wakeup (never 2 child executions!)
      const childExecs = harness.executions
        .slice(countBefore)
        .filter((e) => e.metadata.taskId === idemp1.json?.taskId)
      expect(childExecs).toHaveLength(1)
    } finally {
      reviewEndpoint.revoke()
      reviewPeerEndpoint.revoke()
      deepEndpoint.revoke()
      peerAEndpoint.revoke()
      peerBEndpoint.revoke()
    }

    expect(harness.mcpHost.getActiveOrchestrationTokenCount()).toBe(0)
  })
})
