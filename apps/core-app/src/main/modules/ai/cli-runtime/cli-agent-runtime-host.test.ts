import type {
  AcpMcpServerConfig,
  CliPermissionDecision,
  CliPermissionRequest,
  CliRuntimeStreamEvent
} from '@talex-touch/tuff-intelligence'
import type { HerdrSessionView } from '@talex-touch/utils/transport/events/herdr'
import type { WorkspaceExternalCliState } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type { HerdrRuntimePlane } from '../../herdr-core/runtime-plane'
import type {
  PiRuntimeRunEvent,
  PiRuntimeRunRecord,
  PiRuntimeStartPayload
} from '../pi-agent-runtime-protocol'
import type { CliAuditRecord, CliNativeSessionRecord, CliNativeSessionStore } from './types'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AcpClient,
  ClaudeStreamClient,
  CodexAppServerClient,
  OmpAcpClient
} from '@talex-touch/tuff-intelligence'
import { DefaultHerdrAcpCapabilityBridge } from '../../herdr-core/acp-capability-bridge'
import { NativeSessionLeaseRegistry } from '../../local-ai-cli/native-session-lease'
import {
  isRunCancelledControlError,
  isRunInterruptedControlError,
  readRunFailureDetail
} from '../pi-agent-runtime-control-error'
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
} from '../providers/pi-cli-runtime'
import { GitWorktreeManager } from '../worktree'
import {
  CliAgentRuntimeHost,
  normalizeClaudePermissionMode,
  resolvePreferredCliModel
} from './cli-agent-runtime-host'

const execFileAsync = promisify(execFile)

function createPayload(
  profileId: string,
  overrides?: Partial<PiRuntimeStartPayload>
): PiRuntimeStartPayload {
  const now = Date.now()
  return {
    run: {
      id: overrides?.run?.id ?? 'run-cli-1',
      sessionId: 'session-1',
      objective: 'Inspect repo',
      profileId,
      runtimeProvider: 'pi-core',
      cwd: overrides?.run?.cwd ?? '/tmp',
      status: 'running',
      metadata: {},
      createdAt: now,
      updatedAt: now,
      ...overrides?.run
    },
    request: {
      objective: 'Inspect repo',
      cwd: overrides?.run?.cwd ?? '/tmp',
      ...overrides?.request
    },
    profile: {
      id: profileId,
      name: profileId,
      description: `Profile ${profileId}`,
      runtimeProvider: 'pi-core',
      enabled: true,
      systemPrompt: 'Follow project rules.',
      modelPreference: [],
      allowedToolIds: [],
      enabledSkillIds: [],
      permissionPolicy: { mode: 'manual', allowedPermissions: [] },
      timeoutMs: 30_000,
      createdAt: now,
      updatedAt: now,
      ...overrides?.profile
    },
    tools: [],
    history: [],
    budget: {
      maxSteps: 10,
      maxToolCalls: 10,
      maxChildRuns: 0,
      maxConcurrency: 1
    },
    ...overrides
  }
}

function makeFakeClient(options: {
  protocol: 'acp' | 'codex-app-server' | 'claude-stream-json'
  sessionId?: string
  events?: CliRuntimeStreamEvent[]
  onPrompt?: (
    prompt: unknown,
    streamOptions?: { signal?: AbortSignal }
  ) => AsyncIterable<CliRuntimeStreamEvent>
  onClose?: () => void
}) {
  let closed = false
  const closeListeners: Array<() => void> = []
  const sessionClose = vi.fn(async () => undefined)
  const sessionCancel = vi.fn(async () => undefined)
  const createSession = vi.fn(async (sessionOpts?: Record<string, unknown>) => ({
    sessionId: options.sessionId ?? `${options.protocol}-session-1`,
    protocol: options.protocol,
    promptStream: (prompt: unknown, streamOpts?: { signal?: AbortSignal }) => {
      if (options.onPrompt) return options.onPrompt(prompt, streamOpts)
      return (async function* (): AsyncIterable<CliRuntimeStreamEvent> {
        for (const event of options.events ?? [
          { type: 'delta', text: `ok-from-${options.protocol}` }
        ]) {
          yield event
        }
      })()
    },
    cancel: sessionCancel,
    close: sessionClose,
    capturedSessionOpts: sessionOpts
  }))

  const clientClose = vi.fn(async () => {
    closed = true
    options.onClose?.()
    for (const listener of closeListeners) listener()
  })

  const client = {
    protocol: options.protocol,
    agentInfo: { name: options.protocol, version: '1.0.0' },
    isClosed: vi.fn(() => closed),
    stderrTail: vi.fn(() => ''),
    on: vi.fn((event: string, listener: () => void) => {
      if (event === 'close') closeListeners.push(listener)
      return client
    }),
    createSession,
    close: clientClose
  }

  return { client, createSession, sessionClose, sessionCancel, clientClose }
}

describe('CliAgentRuntimeHost', () => {
  const tempDirs: string[] = []

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  async function initTempGitRepo(): Promise<{ repoRoot: string; worktreeBaseDir: string }> {
    const root = await mkdtemp(join(tmpdir(), 'tuff-cli-host-git-'))
    tempDirs.push(root)
    const repoRoot = join(root, 'repo')
    const worktreeBaseDir = join(root, 'wt-base')
    const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
    await execFileAsync('git', ['init', '-b', 'main', repoRoot], { env: gitEnv })
    await execFileAsync('git', ['-C', repoRoot, 'config', 'user.email', 'test@tuff.local'], {
      env: gitEnv
    })
    await execFileAsync('git', ['-C', repoRoot, 'config', 'user.name', 'Tuff Test'], {
      env: gitEnv
    })
    await execFileAsync('git', ['-C', repoRoot, 'config', 'commit.gpgsign', 'false'], {
      env: gitEnv
    })
    await execFileAsync('git', ['-C', repoRoot, 'config', 'tag.gpgsign', 'false'], {
      env: gitEnv
    })
    await writeFile(join(repoRoot, 'README.md'), 'hello\n', 'utf8')
    await execFileAsync('git', ['-C', repoRoot, 'add', 'README.md'], { env: gitEnv })
    await execFileAsync('git', ['-C', repoRoot, 'commit', '-m', 'init'], { env: gitEnv })
    return { repoRoot: await realpath(repoRoot), worktreeBaseDir }
  }

  it('refuses non-external profiles (default-pi / custom) without spawning any driver', async () => {
    const resolveDriver = vi.fn()
    const host = new CliAgentRuntimeHost({ resolveDriver })

    let caught: unknown
    try {
      await host.execute(createPayload('default-pi'))
    } catch (error) {
      caught = error
    }
    expect(readRunFailureDetail(caught)).toContain('CLI_PROFILE_UNSUPPORTED')
    expect(resolveDriver).not.toHaveBeenCalled()
  })

  it('executes codex via codex-app-server, recycles on MCP fingerprint change, and enforces per-call permissionMode=review', async () => {
    const capturedSpawnOpts: Array<Record<string, unknown>> = []
    const spawnedClients: Array<ReturnType<typeof makeFakeClient>> = []
    let activeMcp: AcpMcpServerConfig[] = [
      {
        name: 'tuff-host',
        type: 'http',
        url: 'http://127.0.0.1:44111/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer token-1' }]
      }
    ]

    vi.spyOn(CodexAppServerClient, 'spawn').mockImplementation(async (opts) => {
      capturedSpawnOpts.push(opts as unknown as Record<string, unknown>)
      const fake = makeFakeClient({
        protocol: 'codex-app-server',
        sessionId: `thread-${spawnedClients.length + 1}`,
        events: [
          { type: 'thinking', text: 'codex plan' },
          {
            type: 'tool_call',
            toolCall: { toolCallId: 'cmd-1', toolName: 'commandExecution', args: { cmd: 'ls' } }
          },
          {
            type: 'tool_result',
            toolCall: {
              toolCallId: 'cmd-1',
              toolName: 'commandExecution',
              result: 'README.md',
              isError: false
            }
          },
          { type: 'delta', text: 'codex answer' },
          { type: 'usage', usage: { inputTokens: 40, outputTokens: 15, totalTokens: 55 } }
        ]
      })
      spawnedClients.push(fake)
      return fake.client as unknown as CodexAppServerClient
    })

    const recordedEvents: PiRuntimeRunEvent[] = []
    const recordedRecords: PiRuntimeRunRecord[] = []
    const host = new CliAgentRuntimeHost({
      resolveDriver: async () => ({
        kind: 'codex',
        protocol: 'codex-app-server',
        executablePath: '/mock/bin/codex',
        adapterName: 'codex'
      }),
      resolveMcpServers: async () => activeMcp,
      onEvent: (ev) => {
        recordedEvents.push(ev)
      },
      onRecord: (_runId, record) => {
        recordedRecords.push(record)
      }
    })

    // Run 1 -> spawns client #1 with MCP token-1
    const res1 = await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: { id: 'codex-run-1', cwd: '/tmp' } as PiRuntimeStartPayload['run'],
        profile: {
          ...createPayload(CODEX_CLI_PROFILE_ID).profile,
          modelPreference: ['codex-cli', 'gpt-5.4']
        }
      })
    )
    expect(res1.output).toBe('codex answer')
    expect(res1.usage).toMatchObject({ promptTokens: 40, completionTokens: 15, totalTokens: 55 })
    expect(spawnedClients).toHaveLength(1)
    expect(spawnedClients[0]!.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: '/tmp',
        model: 'gpt-5.4',
        permissionMode: 'review'
      })
    )
    expect(capturedSpawnOpts[0]?.strictMcpServers).toBeUndefined()
    expect(recordedRecords).toHaveLength(1)
    expect(recordedEvents.map((e) => e.type)).toEqual([
      'reasoning',
      'tool_execution_start',
      'tool_execution_end',
      'text'
    ])

    // Run 2 with identical MCP -> reuses client #1
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: { id: 'codex-run-2', cwd: '/tmp' } as PiRuntimeStartPayload['run']
      })
    )
    expect(spawnedClients).toHaveLength(1)

    // Run 3 with automationPolicy (strictMcpServers: true) and rotated token -> recycles to client #2
    activeMcp = []
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: { id: 'codex-run-3', cwd: '/tmp' } as PiRuntimeStartPayload['run'],
        request: {
          objective: 'Automated run',
          cwd: '/tmp',
          metadata: { automationPolicy: { version: 1, allowedMcpServerIds: [] } }
        }
      })
    )
    expect(spawnedClients).toHaveLength(2)
    expect(spawnedClients[0]!.clientClose).toHaveBeenCalledTimes(1)
    expect(capturedSpawnOpts[1]?.strictMcpServers).toBe(true)

    await host.stop()
    expect(spawnedClients[1]!.clientClose).toHaveBeenCalledTimes(1)
  })

  it('routes codex-acp and claude-acp through generic AcpClient.spawn when ACP adapters resolve', async () => {
    const fakeAcp = makeFakeClient({
      protocol: 'acp',
      sessionId: 'acp-sess-1',
      events: [{ type: 'delta', text: 'via-acp-adapter' }]
    })
    const acpSpawnSpy = vi
      .spyOn(AcpClient, 'spawn')
      .mockResolvedValue(fakeAcp.client as unknown as AcpClient)
    const ompSpawnSpy = vi.spyOn(OmpAcpClient, 'spawn')

    const host = new CliAgentRuntimeHost({
      resolveDriver: async (kind) => ({
        kind,
        protocol: 'acp',
        executablePath: `/mock/bin/${kind}-acp`,
        adapterName: `${kind}-acp`
      })
    })

    const res = await host.execute(createPayload(CODEX_CLI_PROFILE_ID))
    expect(res.output).toBe('via-acp-adapter')
    expect(acpSpawnSpy).toHaveBeenCalledTimes(1)
    expect(acpSpawnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        executablePath: '/mock/bin/codex-acp',
        args: [],
        label: 'codex-acp'
      })
    )
    expect(ompSpawnSpy).not.toHaveBeenCalled()
    expect(host.getRunProtocol('run-cli-1')).toBe('acp')

    await host.stop()
  })

  it('passes per-driver ACP args to AcpClient.spawn, strips provider model sentinels, and recycles when args change', async () => {
    const spawned: Array<{
      args: readonly string[] | undefined
      executablePath: string
      label: string | undefined
      fake: ReturnType<typeof makeFakeClient>
    }> = []

    const acpSpawnSpy = vi.spyOn(AcpClient, 'spawn').mockImplementation(async (opts) => {
      const fake = makeFakeClient({
        protocol: 'acp',
        sessionId: `${opts.label ?? 'acp'}-sess`,
        events: [{ type: 'delta', text: `answer:${opts.label}:${(opts.args ?? []).join(' ')}` }]
      })
      spawned.push({
        args: opts.args,
        executablePath: opts.executablePath,
        label: opts.label,
        fake
      })
      return fake.client as unknown as AcpClient
    })

    let geminiArgs: readonly string[] = ['--experimental-acp']
    const host = new CliAgentRuntimeHost({
      resolveDriver: async (kind) => {
        if (kind === 'gemini') {
          return {
            kind: 'gemini',
            protocol: 'acp',
            executablePath: '/mock/bin/gemini',
            args: geminiArgs,
            adapterName: 'gemini-acp'
          }
        }
        return {
          kind,
          protocol: 'acp',
          executablePath: `/mock/bin/${kind}`,
          args: ['acp'],
          adapterName: `${kind}-acp`
        }
      }
    })

    const cases = [
      {
        profileId: ANTIGRAVITY_CLI_PROFILE_ID,
        providerSentinel: ANTIGRAVITY_CLI_PROVIDER_ID,
        expectedArgs: ['acp'],
        expectedLabel: 'antigravity-acp'
      },
      {
        profileId: OPENCODE_CLI_PROFILE_ID,
        providerSentinel: OPENCODE_CLI_PROVIDER_ID,
        expectedArgs: ['acp'],
        expectedLabel: 'opencode-acp'
      },
      {
        profileId: GEMINI_CLI_PROFILE_ID,
        providerSentinel: GEMINI_CLI_PROVIDER_ID,
        expectedArgs: ['--experimental-acp'],
        expectedLabel: 'gemini-acp'
      },
      {
        profileId: KIRO_CLI_PROFILE_ID,
        providerSentinel: KIRO_CLI_PROVIDER_ID,
        expectedArgs: ['acp'],
        expectedLabel: 'kiro-acp'
      },
      {
        profileId: CURSOR_CLI_PROFILE_ID,
        providerSentinel: CURSOR_CLI_PROVIDER_ID,
        expectedArgs: ['acp'],
        expectedLabel: 'cursor-acp'
      }
    ] as const

    for (const [index, entry] of cases.entries()) {
      const res = await host.execute(
        createPayload(entry.profileId, {
          run: { id: `acp-new-${index}`, cwd: '/tmp' } as PiRuntimeStartPayload['run'],
          profile: {
            ...createPayload(entry.profileId).profile,
            modelPreference: [entry.providerSentinel]
          }
        })
      )
      expect(res.output).toBe(`answer:${entry.expectedLabel}:${entry.expectedArgs.join(' ')}`)
      const lastSpawn = spawned.at(-1)!
      expect(lastSpawn.args).toEqual(entry.expectedArgs)
      expect(lastSpawn.label).toBe(entry.expectedLabel)
      // Provider sentinel IDs (e.g. "gemini-cli") must NOT be forwarded as model names
      expect(lastSpawn.fake.createSession).toHaveBeenCalledWith({ cwd: '/tmp' })
    }

    expect(host.isReady()).toBe(true)
    expect(host.isReady('gemini')).toBe(true)
    expect(acpSpawnSpy).toHaveBeenCalledTimes(5)

    // Changing gemini args recycles the persistent client rather than reusing stale spawn flags
    const previousGeminiClient = spawned.find((s) => s.label === 'gemini-acp')!
    geminiArgs = ['--acp']
    const recycled = await host.execute(
      createPayload(GEMINI_CLI_PROFILE_ID, {
        run: { id: 'acp-gemini-recycled', cwd: '/tmp' } as PiRuntimeStartPayload['run']
      })
    )
    expect(recycled.output).toBe('answer:gemini-acp:--acp')
    expect(acpSpawnSpy).toHaveBeenCalledTimes(6)
    expect(previousGeminiClient.fake.clientClose).toHaveBeenCalledTimes(1)

    await host.stop()
  })

  it('closes claude-stream-json client BEFORE releasing worktree lease and enforces strictMcpConfig under automationPolicy', async () => {
    const { repoRoot, worktreeBaseDir } = await initTempGitRepo()
    const worktreeManager = new GitWorktreeManager({ baseDir: worktreeBaseDir })
    const order: string[] = []

    const capturedClaudeOpts: Array<Record<string, unknown>> = []
    let capturedPermission:
      | ((req: CliPermissionRequest) => Promise<CliPermissionDecision>)
      | undefined

    vi.spyOn(ClaudeStreamClient, 'spawn').mockImplementation(async (opts) => {
      capturedClaudeOpts.push(opts as unknown as Record<string, unknown>)
      capturedPermission = opts?.onPermission as typeof capturedPermission
      const fake = makeFakeClient({
        protocol: 'claude-stream-json',
        sessionId: 'claude-sess-1',
        onClose: () => {
          order.push('claude-client-closed')
        },
        onPrompt: async function* () {
          // Verify permission callback routes even when sessionId is empty string
          const decision = await capturedPermission!({
            sessionId: '',
            protocol: 'claude-stream-json',
            toolName: 'Bash',
            input: { command: 'echo hi' }
          })
          expect(decision.approved).toBe(true)
          // Remember must be stripped for execute risk even if handler returned remember: true
          expect(decision.remember).toBe(false)
          yield { type: 'delta', text: 'claude-done' }
        }
      })
      return fake.client as unknown as ClaudeStreamClient
    })

    const releaseSpy = vi
      .spyOn(worktreeManager, 'releaseWorktree')
      .mockImplementation(async (id, opts) => {
        order.push('worktree-released')
        return await GitWorktreeManager.prototype.releaseWorktree.call(worktreeManager, id, opts)
      })

    const events: PiRuntimeRunEvent[] = []
    const host = new CliAgentRuntimeHost({
      worktreeManager,
      resolveDriver: async () => ({
        kind: 'claude',
        protocol: 'claude-stream-json',
        executablePath: '/mock/bin/claude',
        adapterName: 'claude'
      }),
      onEvent: (ev) => {
        events.push(ev)
      },
      onPermissionRequest: async () => ({ approved: true, remember: true })
    })

    const result = await host.execute(
      createPayload(CLAUDE_CLI_PROFILE_ID, {
        run: { id: 'claude-wt-run', cwd: repoRoot } as PiRuntimeStartPayload['run'],
        request: {
          objective: 'Check repo in worktree',
          cwd: repoRoot,
          metadata: {
            worktree: true,
            automationPolicy: { version: 1, allowedMcpServerIds: [] }
          }
        }
      })
    )

    expect(result.output).toBe('claude-done')
    expect(capturedClaudeOpts[0]?.strictMcpConfig).toBe(true)
    // Zero-Interference: external CLIs must never receive Tuff profile systemPrompt or invalid permissionMode='review'.
    expect(capturedClaudeOpts[0]?.systemPrompt).toBeUndefined()
    expect(capturedClaudeOpts[0]?.permissionMode).toBeUndefined()
    expect(capturedClaudeOpts[0]?.cwd).not.toBe(repoRoot)
    expect(String(capturedClaudeOpts[0]?.cwd)).toContain(worktreeBaseDir)
    expect(releaseSpy).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['claude-client-closed', 'worktree-released'])
    // Clean worktree was removed on completion
    expect(host.getRunWorktreeLease('claude-wt-run')).toBeUndefined()
    // Worktree path never leaks into runtime events
    expect(JSON.stringify(events)).not.toContain(worktreeBaseDir)

    await host.stop()
    await worktreeManager.disposeAll({ force: true })
  })

  it('preserves dirty worktree edits on completion, exposes diff, and releases on explicit force', async () => {
    const { repoRoot, worktreeBaseDir } = await initTempGitRepo()
    const worktreeManager = new GitWorktreeManager({ baseDir: worktreeBaseDir })

    vi.spyOn(OmpAcpClient, 'spawn').mockImplementation(async () => {
      const fake = makeFakeClient({
        protocol: 'acp',
        sessionId: 'omp-wt-sess'
      })
      fake.createSession.mockImplementation(async (sessionOpts?: Record<string, unknown>) => {
        const effectiveCwd = String(sessionOpts?.cwd)
        return {
          sessionId: 'omp-wt-sess',
          protocol: 'acp' as const,
          promptStream: async function* () {
            await writeFile(join(effectiveCwd, 'README.md'), 'hello\nmodified-by-agent\n', 'utf8')
            yield { type: 'delta' as const, text: 'edited README' }
          },
          cancel: fake.sessionCancel,
          close: fake.sessionClose,
          capturedSessionOpts: sessionOpts
        }
      })
      return fake.client as unknown as OmpAcpClient
    })

    const host = new CliAgentRuntimeHost({
      worktreeManager,
      resolveDriver: async () => ({
        kind: 'omp',
        protocol: 'acp',
        executablePath: '/mock/bin/omp',
        adapterName: 'omp'
      })
    })

    const res = await host.execute(
      createPayload(OMP_CLI_PROFILE_ID, {
        run: { id: 'omp-dirty-wt', cwd: repoRoot } as PiRuntimeStartPayload['run'],
        request: {
          objective: 'Edit README in worktree',
          cwd: repoRoot,
          metadata: { worktree: true }
        }
      })
    )

    expect(res.output).toBe('edited README')
    const lease = host.getRunWorktreeLease('omp-dirty-wt')
    expect(lease).toBeDefined()
    expect(lease?.worktreePath).not.toBe(repoRoot)

    const diff = await host.getRunWorktreeDiff('omp-dirty-wt')
    expect(diff).not.toBeNull()
    expect(diff?.status.dirty).toBe(true)
    expect(diff?.patch).toContain('modified-by-agent')

    // Default release without force fails with WORKTREE_DIRTY
    await expect(host.releaseRunWorktree('omp-dirty-wt')).rejects.toMatchObject({
      code: 'WORKTREE_DIRTY'
    })
    expect(host.getRunWorktreeLease('omp-dirty-wt')).toBeDefined()

    // Explicit force removes worktree
    const released = await host.releaseRunWorktree('omp-dirty-wt', { force: true })
    expect(released?.removed).toBe(true)
    expect(host.getRunWorktreeLease('omp-dirty-wt')).toBeUndefined()

    await host.stop()
    await worktreeManager.disposeAll({ force: true })
  })

  it('cancels and interrupts active runs cleanly on cancel() and stop()', async () => {
    const fake = makeFakeClient({
      protocol: 'codex-app-server',
      sessionId: 'codex-long-1',
      onPrompt: async function* (_prompt, opts) {
        await new Promise<void>((resolve) => {
          opts?.signal?.addEventListener('abort', () => resolve(), { once: true })
        })
      }
    })
    vi.spyOn(CodexAppServerClient, 'spawn').mockResolvedValue(
      fake.client as unknown as CodexAppServerClient
    )

    const host = new CliAgentRuntimeHost({
      resolveDriver: async () => ({
        kind: 'codex',
        protocol: 'codex-app-server',
        executablePath: '/mock/bin/codex',
        adapterName: 'codex'
      })
    })

    const cancelledRun = host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: { id: 'codex-cancel-1', cwd: '/tmp' } as PiRuntimeStartPayload['run']
      })
    )
    await new Promise((r) => setTimeout(r, 15))
    expect(host.isRunActive('codex-cancel-1')).toBe(true)
    expect(host.cancel('codex-cancel-1')).toBe(true)
    await expect(cancelledRun).rejects.toSatisfy(isRunCancelledControlError)

    const interruptedRun = host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: { id: 'codex-stop-1', cwd: '/tmp' } as PiRuntimeStartPayload['run']
      })
    )
    await new Promise((r) => setTimeout(r, 15))
    await host.stop()
    await expect(interruptedRun).rejects.toSatisfy(isRunInterruptedControlError)
    expect(fake.clientClose).toHaveBeenCalled()
  })

  it('binds, preserves on shutdown (mid-turn & early), and reattaches worktrees via host-internal runtimeOptions only', async () => {
    const { repoRoot, worktreeBaseDir } = await initTempGitRepo()
    const firstManager = new GitWorktreeManager({ baseDir: worktreeBaseDir })
    const boundLeases: Array<{ runId: string; worktreeId: string }> = []
    let capturedPromptText = ''
    const firstTurnReady = Promise.withResolvers<void>()

    vi.spyOn(OmpAcpClient, 'spawn').mockImplementation(async () => {
      const fake = makeFakeClient({ protocol: 'acp', sessionId: 'omp-rec-sess' })
      fake.createSession.mockImplementation(async (sessionOpts?: Record<string, unknown>) => {
        const effectiveCwd = String(sessionOpts?.cwd)
        return {
          sessionId: 'omp-rec-sess',
          protocol: 'acp' as const,
          promptStream: async function* (prompt, opts) {
            capturedPromptText = typeof prompt === 'string' ? prompt : JSON.stringify(prompt)
            if (capturedPromptText.includes('[Recovery Notice]')) {
              const existing = await readFile(join(effectiveCwd, 'partial.txt'), 'utf8')
              yield { type: 'delta' as const, text: `resumed:${existing.trim()}` }
              return
            }
            await writeFile(join(effectiveCwd, 'partial.txt'), 'half-done\n', 'utf8')
            firstTurnReady.resolve()
            await new Promise<void>((resolve) => {
              opts?.signal?.addEventListener('abort', () => resolve(), { once: true })
            })
          },
          cancel: fake.sessionCancel,
          close: fake.sessionClose,
          capturedSessionOpts: sessionOpts
        }
      })
      return fake.client as unknown as OmpAcpClient
    })

    const firstHost = new CliAgentRuntimeHost({
      worktreeManager: firstManager,
      onWorktreeBound: (runId, lease) => {
        boundLeases.push({ runId, worktreeId: lease.worktreeId })
      },
      resolveDriver: async () => ({
        kind: 'omp',
        protocol: 'acp',
        executablePath: '/mock/bin/omp',
        adapterName: 'omp'
      })
    })

    // 1. Mid-turn shutdown preserves the dirty worktree on disk
    const firstRun = firstHost.execute(
      createPayload(OMP_CLI_PROFILE_ID, {
        run: { id: 'omp-recover-1', cwd: repoRoot } as PiRuntimeStartPayload['run'],
        request: {
          objective: 'Finish work in worktree',
          cwd: repoRoot,
          metadata: {
            worktree: { enabled: true, existingWorktreeId: 'forged-wt-id' },
            resumedFromInterruption: true
          }
        }
      })
    )
    await firstTurnReady.promise
    // Untrusted caller-supplied resumedFromInterruption and existingWorktreeId MUST be ignored
    expect(capturedPromptText).not.toContain('[Recovery Notice]')
    expect(boundLeases).toHaveLength(1)
    expect(boundLeases[0]!.worktreeId).not.toBe('forged-wt-id')

    await firstHost.stop()
    await expect(firstRun).rejects.toSatisfy(isRunInterruptedControlError)

    // 2. Restarted host reattaches the exact preserved worktree via host-internal runtimeOptions
    const secondManager = new GitWorktreeManager({ baseDir: worktreeBaseDir })
    const secondHost = new CliAgentRuntimeHost({
      worktreeManager: secondManager,
      onWorktreeBound: (runId, lease) => {
        boundLeases.push({ runId, worktreeId: lease.worktreeId })
      },
      resolveDriver: async () => ({
        kind: 'omp',
        protocol: 'acp',
        executablePath: '/mock/bin/omp',
        adapterName: 'omp'
      })
    })

    const resumed = await secondHost.execute(
      createPayload(OMP_CLI_PROFILE_ID, {
        run: { id: 'omp-recover-1', cwd: repoRoot } as PiRuntimeStartPayload['run'],
        request: {
          objective: 'Finish work in worktree',
          cwd: repoRoot,
          metadata: { worktree: { enabled: true, cleanupOnComplete: false } }
        }
      }),
      undefined,
      {
        reattachWorktreeId: boundLeases[0]!.worktreeId,
        resumedFromInterruption: true
      }
    )

    expect(resumed.output).toBe('resumed:half-done')
    expect(capturedPromptText).toContain('[Recovery Notice]')
    expect(secondHost.getRunWorktreeLease('omp-recover-1')?.worktreeId).toBe(
      boundLeases[0]!.worktreeId
    )

    // 3. Early shutdown (firing inside onWorktreeBound before activeRun is assigned) preserves worktree
    let earlyWorktreeId = ''
    const thirdHost = new CliAgentRuntimeHost({
      worktreeManager: secondManager,
      onWorktreeBound: async (_runId, lease) => {
        earlyWorktreeId = lease.worktreeId
        await thirdHost.stop()
      },
      resolveDriver: async () => ({
        kind: 'omp',
        protocol: 'acp',
        executablePath: '/mock/bin/omp',
        adapterName: 'omp'
      })
    })
    await expect(
      thirdHost.execute(
        createPayload(OMP_CLI_PROFILE_ID, {
          run: { id: 'omp-early-stop', cwd: repoRoot } as PiRuntimeStartPayload['run'],
          request: {
            objective: 'Early stop test',
            cwd: repoRoot,
            metadata: { worktree: true }
          }
        })
      )
    ).rejects.toSatisfy(isRunInterruptedControlError)
    expect(secondManager.getLease(earlyWorktreeId)).toBeDefined()

    await secondHost.stop()
    await secondManager.disposeAll({ force: true })
  })

  it('guards resolvePreferredCliModel against cross-CLI model leakage and validates Claude permissionMode', async () => {
    const codexPayload = createPayload(CODEX_CLI_PROFILE_ID)
    // Foreign provider (OMP model under Codex scheduler) MUST NOT leak
    expect(
      resolvePreferredCliModel('codex', codexPayload, {
        conversationId: 'c-1',
        turnId: 't-1',
        projectId: null,
        providerId: OMP_CLI_PROVIDER_ID,
        model: 'magpie/office/auto/gpt-6.2-astra',
        history: [],
        assertAuthority: async () => undefined
      })
    ).toBeUndefined()

    // Matching provider forwards explicit model
    expect(
      resolvePreferredCliModel('codex', codexPayload, {
        conversationId: 'c-1',
        turnId: 't-1',
        projectId: null,
        providerId: CODEX_CLI_PROVIDER_ID,
        model: 'office/codex/gpt-6.2-astra',
        history: [],
        assertAuthority: async () => undefined
      })
    ).toBe('office/codex/gpt-6.2-astra')

    // Orchestrated turn targeting Codex without a conflicting foreign providerId forwards metadata.model
    const codexOrchestratedPayload = {
      ...codexPayload,
      request: {
        ...codexPayload.request,
        metadata: { model: 'gpt-5.4' }
      }
    }
    expect(
      resolvePreferredCliModel('codex', codexOrchestratedPayload, {
        conversationId: 'c-1',
        turnId: 't-1',
        projectId: null,
        model: 'gpt-5.4',
        history: [],
        assertAuthority: async () => undefined
      })
    ).toBe('gpt-5.4')
    // Foreign providerId STILL blocks metadata.model leakage!
    expect(
      resolvePreferredCliModel('codex', codexOrchestratedPayload, {
        conversationId: 'c-1',
        turnId: 't-1',
        projectId: null,
        providerId: OMP_CLI_PROVIDER_ID,
        model: 'gpt-5.4',
        history: [],
        assertAuthority: async () => undefined
      })
    ).toBeUndefined()

    // Provider sentinel is stripped so CLI uses its native default
    expect(
      resolvePreferredCliModel('claude', createPayload(CLAUDE_CLI_PROFILE_ID), {
        conversationId: 'c-1',
        turnId: 't-1',
        projectId: null,
        providerId: CLAUDE_CLI_PROVIDER_ID,
        model: CLAUDE_CLI_PROVIDER_ID,
        history: [],
        assertAuthority: async () => undefined
      })
    ).toBeUndefined()

    expect(normalizeClaudePermissionMode('review')).toBeUndefined()
    expect(normalizeClaudePermissionMode('default')).toBeUndefined()
    expect(normalizeClaudePermissionMode('bypassPermissions')).toBeUndefined()
    expect(normalizeClaudePermissionMode('plan')).toBe('plan')
    expect(normalizeClaudePermissionMode('acceptEdits')).toBe('acceptEdits')
    expect(normalizeClaudePermissionMode('dontAsk')).toBe('dontAsk')
    expect(normalizeClaudePermissionMode('auto')).toBe('auto')
  })

  it('maintains long-lived pooled sessions, persists nativeSessionId, skips history flattening on live/resumed turns, and evicts idle sessions', async () => {
    const storedSessions = new Map<string, CliNativeSessionRecord>()
    const sessionStore: CliNativeSessionStore = {
      getForConversation: vi.fn(async (conversationId, provider) => {
        const rec = storedSessions.get(`${conversationId}:${provider}`)
        return rec ?? null
      }),
      upsertForConversation: vi.fn(async (input) => {
        storedSessions.set(`${input.conversationId}:${input.provider}`, {
          conversationId: input.conversationId,
          provider: input.provider,
          projectRoot: input.projectRoot,
          nativeSessionId: input.nativeSessionId
        })
      })
    }

    const promptsSeen: string[] = []
    const createSessionCalls: Array<Record<string, unknown>> = []
    const sessionClose = vi.fn(async () => undefined)
    const sessionCancel = vi.fn(async () => undefined)

    vi.spyOn(OmpAcpClient, 'spawn').mockImplementation(async () => {
      const client = {
        protocol: 'acp' as const,
        agentInfo: { name: 'omp', version: '18.16.0' },
        agentCapabilities: { loadSession: true },
        isClosed: vi.fn(() => false),
        stderrTail: vi.fn(() => ''),
        on: vi.fn(() => client),
        close: vi.fn(async () => undefined),
        loadSession: vi.fn(),
        createSession: vi.fn(async (opts: Record<string, unknown>) => {
          createSessionCalls.push(opts)
          const sessId = (opts.resumeSessionId as string) || 'omp-native-42'
          return {
            sessionId: sessId,
            nativeSessionId: sessId,
            protocol: 'acp' as const,
            supportsSteering: true,
            promptStream: async function* (prompt: unknown) {
              promptsSeen.push(typeof prompt === 'string' ? prompt : JSON.stringify(prompt))
              yield { type: 'delta' as const, text: `reply-${promptsSeen.length}` }
            },
            cancel: sessionCancel,
            close: sessionClose
          }
        })
      }
      return client as unknown as OmpAcpClient
    })

    const host = new CliAgentRuntimeHost({
      sessionStore,
      sessionIdleTtlMs: 40,
      resolveDriver: async () => ({
        kind: 'omp',
        protocol: 'acp',
        executablePath: '/mock/bin/omp',
        args: ['acp'],
        adapterName: 'omp'
      })
    })

    const wsAuthority = {
      conversationId: 'conv-long-1',
      turnId: 'turn-1',
      projectId: 'proj-1',
      providerId: OMP_CLI_PROVIDER_ID,
      model: 'magpie/office/auto/gpt-6.2-astra',
      history: [{ role: 'user' as const, text: 'prior user msg', createdAt: 1, seq: 0 }],
      turnUserSeq: 1,
      turnAssistantSeq: 2,
      assertAuthority: async () => undefined
    }

    // Turn 1: creates session, does NOT close it on completion, persists nativeSessionId
    const turn1 = await host.execute(
      createPayload(OMP_CLI_PROFILE_ID, {
        run: {
          id: 'omp-turn-1',
          sessionId: 'conv-long-1',
          objective: 'First turn',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'First turn', cwd: '/tmp' },
        history: [{ role: 'user', text: 'prior user msg', createdAt: 1, seq: 0 }]
      }),
      wsAuthority
    )
    expect(turn1.output).toBe('reply-1')
    expect(sessionClose).not.toHaveBeenCalled()
    expect(createSessionCalls).toHaveLength(1)
    expect(storedSessions.get('conv-long-1:oh-my-pi')).toMatchObject({
      nativeSessionId: 'omp-native-42',
      projectRoot: '/tmp'
    })
    expect(host.getExternalCliState('conv-long-1')).toMatchObject({
      kind: 'omp',
      protocol: 'acp',
      hasAcpAdapter: true,
      supportsSteering: true,
      sessionActive: true,
      nativeSessionId: 'omp-native-42'
    })

    // Turn 2 on live pooled session: reuses session (no new createSession) and skips Conversation history flattening!
    const turn2 = await host.execute(
      createPayload(OMP_CLI_PROFILE_ID, {
        run: {
          id: 'omp-turn-2',
          sessionId: 'conv-long-1',
          objective: 'Second turn',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Second turn', cwd: '/tmp' },
        history: [
          { role: 'user', text: 'First turn', createdAt: 1, seq: 1 },
          {
            role: 'assistant',
            text: 'reply-1',
            createdAt: 2,
            seq: 2,
            profileId: OMP_CLI_PROFILE_ID
          }
        ]
      }),
      { ...wsAuthority, turnId: 'turn-2', turnUserSeq: 3, turnAssistantSeq: 4 }
    )
    expect(turn2.output).toBe('reply-2')
    expect(createSessionCalls).toHaveLength(1)
    expect(promptsSeen[1]).toBe('Second turn')
    expect(promptsSeen[1]).not.toContain('Conversation history:')
    expect(promptsSeen[1]).not.toContain('Follow project rules.')

    // Wait for idle TTL eviction
    await new Promise((r) => setTimeout(r, 70))
    expect(sessionClose).toHaveBeenCalledTimes(1)
    expect(host.getExternalCliState('conv-long-1')?.sessionActive).toBe(false)

    // Turn 3 after eviction (simulating restart): restores persisted nativeSessionId via resumeSessionId and skips history flattening!
    const turn3 = await host.execute(
      createPayload(OMP_CLI_PROFILE_ID, {
        run: {
          id: 'omp-turn-3',
          sessionId: 'conv-long-1',
          objective: 'Third turn',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Third turn', cwd: '/tmp' },
        history: [
          { role: 'user', text: 'First turn', createdAt: 1, seq: 1 },
          {
            role: 'assistant',
            text: 'reply-1',
            createdAt: 2,
            seq: 2,
            profileId: OMP_CLI_PROFILE_ID
          },
          { role: 'user', text: 'Second turn', createdAt: 3, seq: 3 },
          {
            role: 'assistant',
            text: 'reply-2',
            createdAt: 4,
            seq: 4,
            profileId: OMP_CLI_PROFILE_ID
          }
        ]
      }),
      { ...wsAuthority, turnId: 'turn-3', turnUserSeq: 5, turnAssistantSeq: 6 }
    )
    expect(turn3.output).toBe('reply-3')
    expect(createSessionCalls).toHaveLength(2)
    expect(createSessionCalls[1]?.resumeSessionId).toBe('omp-native-42')
    expect(promptsSeen[2]).toBe('Third turn')
    expect(promptsSeen[2]).not.toContain('Conversation history:')

    // Explicit closeConversationSession tears down live session and returns metadata for handoff
    const closed = await host.closeConversationSession('conv-long-1', 'omp')
    expect(closed).toMatchObject({
      conversationId: 'conv-long-1',
      kind: 'omp',
      protocol: 'acp',
      cwd: '/tmp',
      nativeSessionId: 'omp-native-42'
    })
    expect(sessionClose).toHaveBeenCalledTimes(2)
    expect(host.getExternalCliState('conv-long-1')?.sessionActive).toBe(false)

    await host.stop()
  })

  it('forwards structured ACP configOptions/modes/commands/plan/acpOptions, fixes multi-turn text gluing, and records non-intrusive audit', async () => {
    let currentOptions: Array<{
      id: string
      name: string
      category?: string
      type: 'select' | 'boolean' | 'text'
      currentValue: string | boolean
      options?: Array<{ value: string; name: string }>
    }> = [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select' as const,
        currentValue: 'magpie/office/auto/gpt-6.2-astra',
        options: [{ value: 'magpie/office/auto/gpt-6.2-astra', name: 'GPT 6.2 Astra' }]
      }
    ]
    let currentModes = {
      currentModeId: 'code',
      availableModes: [
        { id: 'code', name: 'Code' },
        { id: 'plan', name: 'Plan' }
      ]
    }
    let capturedOnRequest: ((method: string, params: unknown) => Promise<unknown>) | undefined

    vi.spyOn(OmpAcpClient, 'spawn').mockImplementation(async (opts) => {
      capturedOnRequest = opts?.onRequest as typeof capturedOnRequest
      const client = {
        protocol: 'acp' as const,
        agentInfo: { name: 'omp', version: '18.16.0' },
        isClosed: vi.fn(() => false),
        stderrTail: vi.fn(() => ''),
        on: vi.fn(() => client),
        close: vi.fn(async () => undefined),
        createSession: vi.fn(async () => ({
          sessionId: 'acp-rich-1',
          nativeSessionId: 'acp-rich-1',
          protocol: 'acp' as const,
          supportsSteering: true,
          getConfigOptions: () => currentOptions,
          getModes: () => currentModes,
          getAvailableCommands: () => [
            { name: 'compact', description: 'Compact session', input: { hint: 'optional focus' } }
          ],
          setConfigOption: vi.fn(async (id: string, value: string | boolean) => {
            currentOptions = currentOptions.map((opt) =>
              opt.id === id ? { ...opt, currentValue: value } : opt
            )
            return currentOptions
          }),
          setMode: vi.fn(async (modeId: string) => {
            currentModes = { ...currentModes, currentModeId: modeId }
          }),
          promptStream: async function* () {
            yield { type: 'delta' as const, text: 'Inspecting workspace.' }
            yield {
              type: 'available_commands_update' as const,
              availableCommands: [
                { name: 'compact', description: 'Compact session', input: { hint: 'focus' } }
              ]
            } as unknown as CliRuntimeStreamEvent
            yield {
              type: 'plan' as const,
              entries: [{ content: 'Check package.json', status: 'in_progress', priority: 'high' }]
            } as unknown as CliRuntimeStreamEvent
            yield {
              type: 'config_option_update' as const,
              configOptions: [
                ...currentOptions,
                {
                  id: 'thought_level',
                  name: 'Thinking',
                  category: 'thought_level',
                  type: 'select',
                  currentValue: 'high'
                }
              ]
            } as unknown as CliRuntimeStreamEvent
            yield {
              type: 'current_mode_update' as const,
              currentModeId: 'plan'
            } as unknown as CliRuntimeStreamEvent
            yield {
              type: 'tool_call' as const,
              toolCall: { toolCallId: 'tc-1', toolName: 'read', args: { path: 'package.json' } }
            }
            // Simulate ACP permission request with native acpOptions
            const permResult = await capturedOnRequest!('session/request_permission', {
              sessionId: 'acp-rich-1',
              toolCall: {
                toolCallId: 'tc-1',
                title: 'read',
                kind: 'read',
                rawInput: { path: 'package.json' }
              },
              options: [
                { optionId: 'native-allow-always', name: 'Always allow', kind: 'allow_always' },
                { optionId: 'native-reject', name: 'Deny', kind: 'reject_once' }
              ]
            })
            expect(permResult).toEqual({
              outcome: { outcome: 'selected', optionId: 'native-allow-always' }
            })
            yield {
              type: 'tool_result' as const,
              toolCall: { toolCallId: 'tc-1', toolName: 'read', result: '{}', isError: false }
            }
            // Text immediately following tool result must get clean paragraph separation
            yield { type: 'delta' as const, text: 'Done reading.' }
            yield {
              type: 'usage' as const,
              usage: { inputTokens: 100, outputTokens: 25, totalTokens: 125, cost: { total: 0.01 } }
            }
          },
          cancel: vi.fn(async () => undefined),
          close: vi.fn(async () => undefined)
        }))
      }
      return client as unknown as OmpAcpClient
    })

    const stateHistory: WorkspaceExternalCliState[] = []
    const textDeltas: string[] = []
    const auditRecords: CliAuditRecord[] = []
    let sawPendingPermissionOptions = false

    const host = new CliAgentRuntimeHost({
      sessionStore: null,
      onExternalCliStateChanged: (_cid, state) => {
        if (state) {
          stateHistory.push(state)
          if (state.pendingPermission?.options.some((o) => o.optionId === 'native-allow-always')) {
            sawPendingPermissionOptions = true
          }
        }
      },
      onEvent: (ev) => {
        if (ev.type === 'text' && typeof ev.payload?.delta === 'string') {
          textDeltas.push(ev.payload.delta)
        }
      },
      onPermissionRequest: async (req) => {
        expect(req.acpOptions?.map((o) => o.optionId)).toEqual([
          'native-allow-always',
          'native-reject'
        ])
        return { approved: true, selectedOptionId: 'native-allow-always' }
      },
      onAuditRecord: (record) => {
        auditRecords.push(record)
        throw new Error('Audit write failure must never break execution')
      },
      resolveDriver: async () => ({
        kind: 'omp',
        protocol: 'acp',
        executablePath: '/mock/bin/omp',
        args: ['acp'],
        adapterName: 'omp'
      })
    })

    const res = await host.execute(
      createPayload(OMP_CLI_PROFILE_ID, {
        run: {
          id: 'omp-rich-run',
          sessionId: 'conv-rich-1',
          objective: 'Check repo',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run']
      })
    )

    // Multi-turn text gluing fixed identically in both output and streamed deltas
    expect(res.output).toBe('Inspecting workspace.\n\nDone reading.')
    expect(textDeltas.join('')).toBe('Inspecting workspace.\n\nDone reading.')
    expect(sawPendingPermissionOptions).toBe(true)

    const liveState = host.getExternalCliState('conv-rich-1')
    expect(liveState).toMatchObject({
      kind: 'omp',
      protocol: 'acp',
      hasAcpAdapter: true,
      supportsSteering: true,
      sessionActive: true,
      nativeSessionId: 'acp-rich-1',
      pendingPermission: null,
      availableCommands: [{ name: 'compact', description: 'Compact session', inputHint: 'focus' }],
      plan: [{ content: 'Check package.json', status: 'in_progress', priority: 'high' }]
    })
    expect(liveState?.modes?.currentModeId).toBe('plan')

    // Mutate config option & mode on live pooled session
    const afterConfig = await host.setExternalCliConfigOption(
      'conv-rich-1',
      'model',
      'magpie/office/auto/gpt-6.2-astra'
    )
    expect(afterConfig.configOptions.find((o) => o.id === 'model')?.currentValue).toBe(
      'magpie/office/auto/gpt-6.2-astra'
    )
    const afterMode = await host.setExternalCliMode('conv-rich-1', 'code')
    expect(afterMode.modes?.currentModeId).toBe('code')

    // Non-intrusive audit recorded with usage, latency, and success despite callback throwing
    expect(auditRecords).toHaveLength(1)
    expect(auditRecords[0]).toMatchObject({
      runId: 'omp-rich-run',
      kind: 'omp',
      protocol: 'acp',
      provider: OMP_CLI_PROVIDER_ID,
      success: true,
      usage: { promptTokens: 100, completionTokens: 25, totalTokens: 125, cost: 0.01 }
    })

    await host.stop()
  })

  it('folds DefaultHerdrAcpCapabilityBridge into CliAgentRuntimeHost with fail-closed mutating permissions and terminal ownership checks', async () => {
    let capturedClientCapabilities: unknown
    let capturedOnRequest: ((method: string, params: unknown) => Promise<unknown>) | undefined

    const fileRead = vi.fn(async () => ({ text: 'alpha\n', truncated: false }))
    const fileWrite = vi.fn(async () => ({ bytes: 2 }))
    const termRun = vi.fn(
      async () =>
        ({
          address: 't77',
          machine: null,
          name: null,
          title: 'echo',
          argv: ['echo', 'hi'],
          cwd: '/tmp',
          foregroundName: null,
          foregroundCwd: null,
          foregroundPid: null,
          state: 'live',
          status: null,
          statusMs: null,
          reported: false,
          turn: 0,
          keep: false,
          template: null,
          parent: null,
          labels: {},
          cols: 80,
          rows: 24,
          pid: 123,
          exitCode: null,
          signal: null,
          reason: null,
          screen: 'exact',
          createdMs: 1000,
          finishedMs: null
        }) satisfies HerdrSessionView
    )
    const fakePlane = {
      files: { read: fileRead, write: fileWrite, edit: vi.fn() },
      terminals: {
        run: termRun,
        read: vi.fn(async () => ({ text: 'hi\n', complete: true, how: 'screen', why: null })),
        get: vi.fn(async () => ({ address: 't77', state: 'finished', exitCode: 0, signal: null })),
        wait: vi.fn(async () => ({ ended: true, exit_code: 0 })),
        kill: vi.fn(),
        rm: vi.fn()
      }
    } as unknown as HerdrRuntimePlane

    const bridge = new DefaultHerdrAcpCapabilityBridge({ plane: fakePlane, cwd: '/tmp' })
    let releasePrompt: (() => void) | undefined

    vi.spyOn(OmpAcpClient, 'spawn').mockImplementation(async (opts) => {
      capturedClientCapabilities = opts?.clientCapabilities
      capturedOnRequest = opts?.onRequest as typeof capturedOnRequest
      const client = {
        protocol: 'acp' as const,
        agentInfo: { name: 'omp', version: '18.16.0' },
        isClosed: vi.fn(() => false),
        stderrTail: vi.fn(() => ''),
        on: vi.fn(() => client),
        close: vi.fn(async () => undefined),
        createSession: vi.fn(async () => ({
          sessionId: 'herdr-sess-1',
          protocol: 'acp' as const,
          promptStream: async function* () {
            await new Promise<void>((resolve) => {
              releasePrompt = resolve
            })
            yield { type: 'delta' as const, text: 'bridged' }
          },
          cancel: vi.fn(async () => undefined),
          close: vi.fn(async () => undefined)
        }))
      }
      return client as unknown as OmpAcpClient
    })

    let allowMutating = true
    const onPermissionRequest = vi.fn(async () => ({ approved: allowMutating }))
    const host = new CliAgentRuntimeHost({
      sessionStore: null,
      onPermissionRequest,
      resolveHerdrCapabilityBridge: () => bridge,
      resolveDriver: async () => ({
        kind: 'omp',
        protocol: 'acp',
        executablePath: '/mock/bin/omp',
        args: ['acp'],
        adapterName: 'omp'
      })
    })

    const runPromise = host.execute(createPayload(OMP_CLI_PROFILE_ID))
    await new Promise((resolve) => setTimeout(resolve, 15))

    expect(capturedClientCapabilities).toEqual({
      fs: { readTextFile: true, writeTextFile: true },
      terminal: true
    })

    // Read succeeds without prompting permission.
    expect(
      await capturedOnRequest!('fs/read_text_file', {
        sessionId: 'herdr-sess-1',
        path: '/tmp/in.txt'
      })
    ).toEqual({ content: 'alpha\n' })
    expect(onPermissionRequest).not.toHaveBeenCalled()

    // Approved write & terminal/create succeed through bridge.
    await capturedOnRequest!('fs/write_text_file', {
      sessionId: 'herdr-sess-1',
      path: '/tmp/out.txt',
      content: 'ok'
    })
    expect(fileWrite).toHaveBeenCalledTimes(1)
    expect(
      await capturedOnRequest!('terminal/create', {
        sessionId: 'herdr-sess-1',
        command: 'echo',
        args: ['hi']
      })
    ).toEqual({ terminalId: 't77' })
    expect(onPermissionRequest).toHaveBeenCalledTimes(2)

    // Denied write fails closed.
    allowMutating = false
    await expect(
      capturedOnRequest!('fs/write_text_file', {
        sessionId: 'herdr-sess-1',
        path: '/tmp/denied.txt',
        content: 'no'
      })
    ).rejects.toThrow('HERDR_ACP_PERMISSION_DENIED')

    // Foreign terminal fails closed BEFORE prompting permission.
    onPermissionRequest.mockClear()
    await expect(
      capturedOnRequest!('terminal/kill', {
        sessionId: 'herdr-sess-1',
        terminalId: 't-foreign'
      })
    ).rejects.toThrow('HERDR_ACP_TERMINAL_FORBIDDEN')
    expect(onPermissionRequest).not.toHaveBeenCalled()

    releasePrompt?.()
    await expect(runPromise).resolves.toMatchObject({ output: 'bridged' })
    expect(bridge.isDisposed).toBe(true)

    await host.stop()
  })

  it('pools claude-stream-json across turns, routes Turn 2 permissions to the active run, and falls back cleanly when Codex thread/resume fails', async () => {
    let claudeSpawnCount = 0
    let claudeTurnCount = 0
    let capturedClaudePermission:
      | ((req: CliPermissionRequest) => Promise<CliPermissionDecision>)
      | undefined
    const claudePrompts: string[] = []
    const claudeClientClose = vi.fn(async () => undefined)
    const storedSessions = new Map<string, CliNativeSessionRecord>()
    const sessionStore: CliNativeSessionStore = {
      getForConversation: vi.fn(
        async (cid, provider) => storedSessions.get(`${cid}:${provider}`) ?? null
      ),
      upsertForConversation: vi.fn(async (input) => {
        storedSessions.set(`${input.conversationId}:${input.provider}`, {
          conversationId: input.conversationId,
          provider: input.provider,
          projectRoot: input.projectRoot,
          nativeSessionId: input.nativeSessionId
        })
      })
    }

    vi.spyOn(ClaudeStreamClient, 'spawn').mockImplementation(async (opts) => {
      claudeSpawnCount += 1
      capturedClaudePermission = opts?.onPermission as typeof capturedClaudePermission
      let nativeId = opts?.resumeSessionId || ''
      const client = {
        protocol: 'claude-stream-json' as const,
        agentInfo: { name: 'claude', version: '2.1.330' },
        isClosed: vi.fn(() => false),
        stderrTail: vi.fn(() => ''),
        on: vi.fn(() => client),
        close: claudeClientClose,
        createSession: vi.fn(async () => ({
          get sessionId() {
            return nativeId
          },
          get nativeSessionId() {
            return nativeId || undefined
          },
          protocol: 'claude-stream-json' as const,
          promptStream: async function* (prompt: unknown) {
            claudeTurnCount += 1
            claudePrompts.push(typeof prompt === 'string' ? prompt : JSON.stringify(prompt))
            if (claudeTurnCount === 1) {
              // Simulate Claude emitting native session_id via system/init mid-stream
              nativeId = 'claude-uuid-777'
              yield { type: 'delta' as const, text: 'claude-turn-1' }
              return
            }
            // Turn 2 permission request (even with empty sessionId) must route to Turn 2's active run
            const decision = await capturedClaudePermission!({
              sessionId: '',
              protocol: 'claude-stream-json',
              toolName: 'Bash',
              input: { command: 'pwd' }
            })
            expect(decision.approved).toBe(true)
            yield { type: 'delta' as const, text: 'claude-turn-2' }
          },
          cancel: vi.fn(async () => undefined),
          close: vi.fn(async () => undefined)
        }))
      }
      return client as unknown as ClaudeStreamClient
    })

    const codexCreateCalls: Array<Record<string, unknown>> = []
    vi.spyOn(CodexAppServerClient, 'spawn').mockImplementation(async () => {
      const client = {
        protocol: 'codex-app-server' as const,
        agentInfo: { name: 'codex', version: '1.0.0' },
        isClosed: vi.fn(() => false),
        stderrTail: vi.fn(() => ''),
        on: vi.fn(() => client),
        close: vi.fn(async () => undefined),
        createSession: vi.fn(async (opts: Record<string, unknown>) => {
          codexCreateCalls.push(opts)
          if (opts.resumeSessionId === 'stale-thread-id') {
            throw new Error('Thread not found on disk')
          }
          return {
            sessionId: 'fresh-codex-thread-2',
            nativeSessionId: 'fresh-codex-thread-2',
            protocol: 'codex-app-server' as const,
            promptStream: async function* () {
              yield { type: 'delta' as const, text: 'codex-fresh-fallback' }
            },
            cancel: vi.fn(async () => undefined),
            close: vi.fn(async () => undefined)
          }
        })
      }
      return client as unknown as CodexAppServerClient
    })

    const permissionRunIds: string[] = []
    const host = new CliAgentRuntimeHost({
      sessionStore,
      onPermissionRequest: async (_req, ctx) => {
        permissionRunIds.push(ctx.runId)
        return { approved: true }
      },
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

    // Claude Turn 1 -> spawns once, captures nativeSessionId from stream, keeps pooled client alive
    const c1 = await host.execute(
      createPayload(CLAUDE_CLI_PROFILE_ID, {
        run: {
          id: 'claude-t1',
          sessionId: 'conv-claude-pool',
          objective: 'Hello Claude',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run']
      })
    )
    expect(c1.output).toBe('claude-turn-1')
    expect(claudeSpawnCount).toBe(1)
    expect(claudeClientClose).not.toHaveBeenCalled()
    expect(storedSessions.get('conv-claude-pool:claude')?.nativeSessionId).toBe('claude-uuid-777')

    // Claude Turn 2 -> reuses live pooled client, skips history flattening, routes permission to claude-t2
    const c2 = await host.execute(
      createPayload(CLAUDE_CLI_PROFILE_ID, {
        run: {
          id: 'claude-t2',
          sessionId: 'conv-claude-pool',
          objective: 'Follow-up Claude',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        history: [
          { role: 'user', text: 'Hello Claude', createdAt: 1 },
          {
            role: 'assistant',
            text: 'claude-turn-1',
            createdAt: 2,
            profileId: CLAUDE_CLI_PROFILE_ID
          }
        ]
      })
    )
    expect(c2.output).toBe('claude-turn-2')
    expect(claudeSpawnCount).toBe(1)
    expect(claudePrompts[1]).toBe('Follow-up Claude')
    expect(permissionRunIds).toEqual(['claude-t2'])

    // Codex cold resume with stale persisted thread ID -> gracefully falls back to fresh thread
    storedSessions.set('conv-codex-stale:codex', {
      conversationId: 'conv-codex-stale',
      provider: 'codex',
      projectRoot: '/tmp',
      nativeSessionId: 'stale-thread-id'
    })
    const cx = await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'codex-stale-1',
          sessionId: 'conv-codex-stale',
          objective: 'Resume me',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run']
      })
    )
    expect(cx.output).toBe('codex-fresh-fallback')
    expect(codexCreateCalls).toHaveLength(2)
    expect(codexCreateCalls[0]?.resumeSessionId).toBe('stale-thread-id')
    expect(codexCreateCalls[1]?.resumeSessionId).toBeUndefined()
    expect(storedSessions.get('conv-codex-stale:codex')?.nativeSessionId).toBe(
      'fresh-codex-thread-2'
    )

    await host.stop()
    expect(claudeClientClose).toHaveBeenCalledTimes(1)
  })

  it('acquires and releases nativeSessionLeaseRegistry and rejects colliding runs with NATIVE_SESSION_BUSY', async () => {
    const leaseRegistry = new NativeSessionLeaseRegistry()
    const canonicalTmp = await realpath('/tmp')
    const storedSessions = new Map<string, CliNativeSessionRecord>([
      [
        'conv-lease-1:codex',
        {
          conversationId: 'conv-lease-1',
          provider: 'codex',
          projectRoot: '/tmp',
          nativeSessionId: 'codex-leased-thread'
        }
      ]
    ])
    const sessionStore: CliNativeSessionStore = {
      getForConversation: vi.fn(
        async (cid, provider) => storedSessions.get(`${cid}:${provider}`) ?? null
      ),
      upsertForConversation: vi.fn(async () => undefined)
    }

    const fake = makeFakeClient({
      protocol: 'codex-app-server',
      sessionId: 'codex-leased-thread',
      onPrompt: async function* () {
        // Lease MUST be held while the turn is running
        expect(() =>
          leaseRegistry.acquire({
            provider: 'codex',
            projectRoot: canonicalTmp,
            nativeSessionId: 'codex-leased-thread'
          })
        ).toThrow('NATIVE_SESSION_BUSY')
        yield { type: 'delta', text: 'leased-ok' }
      }
    })
    vi.spyOn(CodexAppServerClient, 'spawn').mockResolvedValue(
      fake.client as unknown as CodexAppServerClient
    )

    const host = new CliAgentRuntimeHost({
      sessionStore,
      leaseRegistry,
      resolveDriver: async () => ({
        kind: 'codex',
        protocol: 'codex-app-server',
        executablePath: '/mock/bin/codex',
        adapterName: 'codex'
      })
    })

    // Hold the lease externally (simulating LocalAiCliModule / OmniPanel using the same session)
    const externalRelease = leaseRegistry.acquire({
      provider: 'codex',
      projectRoot: canonicalTmp,
      nativeSessionId: 'codex-leased-thread'
    })

    try {
      await expect(
        host.execute(
          createPayload(CODEX_CLI_PROFILE_ID, {
            run: {
              id: 'lease-blocked-1',
              sessionId: 'conv-lease-1',
              objective: 'Should fail busy',
              cwd: '/tmp'
            } as PiRuntimeStartPayload['run']
          })
        )
      ).rejects.toSatisfy((err: unknown) => readRunFailureDetail(err) === 'NATIVE_SESSION_BUSY')
      expect(fake.createSession).not.toHaveBeenCalled()
    } finally {
      externalRelease()
    }

    // Once released, execution succeeds, holds the lease mid-turn, and releases it on completion
    const res = await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'lease-ok-1',
          sessionId: 'conv-lease-1',
          objective: 'Now proceed',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run']
      })
    )
    expect(res.output).toBe('leased-ok')

    // Lease is released after the turn finishes
    const verifyRelease = leaseRegistry.acquire({
      provider: 'codex',
      projectRoot: canonicalTmp,
      nativeSessionId: 'codex-leased-thread'
    })
    verifyRelease()

    await host.stop()
  })

  it('preserves healthy pooled sessions across cancel() and recoverable errors, but disposes on protocol_error', async () => {
    let turnNumber = 0
    let protocolErrorHandler: ((err: unknown, line: string) => void) | null = null
    const sessionClose = vi.fn(async () => undefined)
    const createSession = vi.fn(async () => ({
      sessionId: `omp-pool-${createSession.mock.calls.length}`,
      nativeSessionId: `omp-pool-${createSession.mock.calls.length}`,
      protocol: 'acp' as const,
      promptStream: async function* (_prompt: unknown, opts?: { signal?: AbortSignal }) {
        turnNumber += 1
        if (turnNumber === 1) {
          // Wait until user cancels
          await new Promise<void>((resolve) => {
            opts?.signal?.addEventListener('abort', () => resolve(), { once: true })
          })
          return
        }
        if (turnNumber === 2) {
          // Recoverable provider/API error (session process remains healthy)
          throw new Error('Upstream rate limit exceeded (429)')
        }
        if (turnNumber === 3) {
          yield { type: 'delta' as const, text: 'recovered-turn-3' }
          return
        }
        if (turnNumber === 4) {
          // Fatal protocol error should evict & close pooled session
          protocolErrorHandler?.(new Error('Invalid JSON frame'), '{broken')
          throw new Error('ACP turn aborted by protocol error')
        }
        yield { type: 'delta' as const, text: 'fresh-turn-5' }
      },
      cancel: vi.fn(async () => undefined),
      close: sessionClose
    }))

    const client = {
      protocol: 'acp' as const,
      agentInfo: { name: 'omp', version: '1.0.0' },
      isClosed: vi.fn(() => false),
      stderrTail: vi.fn(() => ''),
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        if (event === 'protocol_error') {
          protocolErrorHandler = listener as (err: unknown, line: string) => void
        }
        return client
      }),
      off: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        if (event === 'protocol_error' && protocolErrorHandler === listener) {
          protocolErrorHandler = null
        }
        return client
      }),
      close: vi.fn(async () => undefined),
      createSession
    }
    vi.spyOn(OmpAcpClient, 'spawn').mockResolvedValue(client as unknown as OmpAcpClient)

    const host = new CliAgentRuntimeHost({
      sessionStore: null,
      resolveDriver: async () => ({
        kind: 'omp',
        protocol: 'acp',
        executablePath: '/mock/bin/omp',
        args: ['acp'],
        adapterName: 'omp'
      })
    })

    // Turn 1: cancelled mid-turn -> pooled session MUST stay alive!
    const t1 = host.execute(
      createPayload(OMP_CLI_PROFILE_ID, {
        run: {
          id: 'cancel-preserve-1',
          sessionId: 'conv-preserve-1',
          objective: 'Cancel me',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run']
      })
    )
    await new Promise((r) => setTimeout(r, 15))
    expect(host.cancel('cancel-preserve-1')).toBe(true)
    await expect(t1).rejects.toSatisfy(isRunCancelledControlError)
    expect(sessionClose).not.toHaveBeenCalled()
    expect(host.getExternalCliState('conv-preserve-1')?.sessionActive).toBe(true)

    // Turn 2: recoverable turn error -> reuses same session AND keeps it alive!
    await expect(
      host.execute(
        createPayload(OMP_CLI_PROFILE_ID, {
          run: {
            id: 'recoverable-err-2',
            sessionId: 'conv-preserve-1',
            objective: 'Trigger 429',
            cwd: '/tmp'
          } as PiRuntimeStartPayload['run']
        })
      )
    ).rejects.toSatisfy((err: unknown) => (readRunFailureDetail(err) ?? '').includes('rate limit'))
    expect(createSession).toHaveBeenCalledTimes(1)
    expect(sessionClose).not.toHaveBeenCalled()
    expect(host.getExternalCliState('conv-preserve-1')?.sessionActive).toBe(true)

    // Turn 3: succeeds on the SAME pooled session without cold restart!
    const t3 = await host.execute(
      createPayload(OMP_CLI_PROFILE_ID, {
        run: {
          id: 'recover-ok-3',
          sessionId: 'conv-preserve-1',
          objective: 'Continue cleanly',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run']
      })
    )
    expect(t3.output).toBe('recovered-turn-3')
    expect(createSession).toHaveBeenCalledTimes(1)
    expect(sessionClose).not.toHaveBeenCalled()

    // Turn 4: fatal protocol_error -> MUST dispose pooled session!
    await expect(
      host.execute(
        createPayload(OMP_CLI_PROFILE_ID, {
          run: {
            id: 'fatal-proto-4',
            sessionId: 'conv-preserve-1',
            objective: 'Corrupt stream',
            cwd: '/tmp'
          } as PiRuntimeStartPayload['run']
        })
      )
    ).rejects.toThrow()
    expect(sessionClose).toHaveBeenCalledTimes(1)
    expect(host.getExternalCliState('conv-preserve-1')?.sessionActive).toBe(false)

    // Turn 5: opens a fresh session after disposal
    const t5 = await host.execute(
      createPayload(OMP_CLI_PROFILE_ID, {
        run: {
          id: 'fresh-after-fatal-5',
          sessionId: 'conv-preserve-1',
          objective: 'Fresh session',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run']
      })
    )
    expect(t5.output).toBe('fresh-turn-5')
    expect(createSession).toHaveBeenCalledTimes(2)

    await host.stop()
  })

  it('delivers mid-turn syncSteers with attachments and steer_consumed on steering-capable sessions, and returns false on unsupported drivers', async () => {
    const events: PiRuntimeRunEvent[] = []
    const receivedSteers: Array<unknown> = []
    let releaseTurn: (() => void) | undefined
    const triggerReleaseTurn = (): void => {
      const fn = releaseTurn
      releaseTurn = undefined
      fn?.()
    }
    let supportsSteeringFlag = true

    const steerFn = vi.fn(async (content: unknown) => {
      receivedSteers.push(content)
    })
    const fakeAcp = {
      protocol: 'acp' as const,
      agentInfo: { name: 'omp', version: '1.0.0' },
      isClosed: vi.fn(() => false),
      stderrTail: vi.fn(() => ''),
      on: vi.fn(() => fakeAcp),
      close: vi.fn(async () => undefined),
      createSession: vi.fn(async () => ({
        sessionId: 'omp-steer-sess-1',
        nativeSessionId: 'omp-steer-sess-1',
        protocol: 'acp' as const,
        get supportsSteering() {
          return supportsSteeringFlag
        },
        steer: steerFn,
        promptStream: async function* () {
          yield { type: 'delta' as const, text: 'part-1' }
          await new Promise<void>((resolve) => {
            releaseTurn = resolve
          })
          yield { type: 'delta' as const, text: ' part-2' }
        },
        cancel: vi.fn(async () => undefined),
        close: vi.fn(async () => undefined)
      }))
    }
    vi.spyOn(OmpAcpClient, 'spawn').mockResolvedValue(fakeAcp as unknown as OmpAcpClient)

    const fakeClaude = {
      protocol: 'claude-stream-json' as const,
      agentInfo: { name: 'claude', version: '2.1.0' },
      isClosed: vi.fn(() => false),
      stderrTail: vi.fn(() => ''),
      on: vi.fn(() => fakeClaude),
      close: vi.fn(async () => undefined),
      createSession: vi.fn(async () => ({
        sessionId: 'claude-nosteer-1',
        nativeSessionId: 'claude-nosteer-1',
        protocol: 'claude-stream-json' as const,
        supportsSteering: false,
        promptStream: async function* () {
          await new Promise<void>((resolve) => {
            releaseTurn = resolve
          })
          yield { type: 'delta' as const, text: 'claude-done' }
        },
        cancel: vi.fn(async () => undefined),
        close: vi.fn(async () => undefined)
      }))
    }
    vi.spyOn(ClaudeStreamClient, 'spawn').mockResolvedValue(
      fakeClaude as unknown as ClaudeStreamClient
    )

    const host = new CliAgentRuntimeHost({
      sessionStore: null,
      onEvent: (event) => {
        events.push(event)
      },
      resolveDriver: async (kind) =>
        kind === 'omp'
          ? {
              kind: 'omp',
              protocol: 'acp',
              executablePath: '/mock/bin/omp',
              args: ['acp'],
              adapterName: 'omp'
            }
          : {
              kind: 'claude',
              protocol: 'claude-stream-json',
              executablePath: '/mock/bin/claude',
              adapterName: 'claude'
            }
    })

    // 1. Steering-capable ACP run
    const ompRun = host.execute(
      createPayload(OMP_CLI_PROFILE_ID, {
        run: {
          id: 'steer-run-1',
          sessionId: 'conv-steer-1',
          objective: 'Start work',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run']
      })
    )
    await new Promise((r) => setTimeout(r, 15))

    const attachmentsById = new Map([
      [
        'steer-1',
        [
          {
            id: 'att-1',
            type: 'image' as const,
            dataUrl: 'data:image/png;base64,iVBORw0KGgo='
          }
        ]
      ]
    ])
    const items = [{ id: 'steer-1', text: 'Check this screenshot', createdAt: 1001 }]
    expect(host.syncSteers('steer-run-1', items, attachmentsById)).toBe(true)
    // Duplicate sync of the same steer id must NOT double-deliver
    expect(host.syncSteers('steer-run-1', items, attachmentsById)).toBe(true)
    await new Promise((r) => setTimeout(r, 20))

    expect(steerFn).toHaveBeenCalledTimes(1)
    expect(receivedSteers[0]).toEqual([
      { type: 'text', text: 'Check this screenshot' },
      { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }
    ])
    expect(events).toContainEqual(
      expect.objectContaining({
        runId: 'steer-run-1',
        type: 'steer_consumed',
        payload: {
          steerId: 'steer-1',
          text: 'Check this screenshot',
          createdAt: 1001
        }
      })
    )

    // Unknown run returns false
    expect(host.syncSteers('missing-run', items)).toBe(false)

    triggerReleaseTurn()
    await expect(ompRun).resolves.toMatchObject({ output: 'part-1 part-2' })

    // 2. Unsupported Claude driver reports supportsSteering: false and syncSteers returns false
    releaseTurn = undefined
    supportsSteeringFlag = false
    const claudeRun = host.execute(
      createPayload(CLAUDE_CLI_PROFILE_ID, {
        run: {
          id: 'claude-nosteer-run',
          sessionId: 'conv-claude-nosteer',
          objective: 'Work without steer',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run']
      })
    )
    await new Promise((r) => setTimeout(r, 15))
    expect(host.getExternalCliState('conv-claude-nosteer')?.supportsSteering).toBe(false)
    expect(
      host.syncSteers('claude-nosteer-run', [
        { id: 'steer-ignored', text: 'Wait for next turn', createdAt: 2000 }
      ])
    ).toBe(false)

    triggerReleaseTurn()
    await expect(claudeRun).resolves.toMatchObject({ output: 'claude-done' })

    await host.stop()
  })

  it('appendSteer accumulates consecutive steers without overwriting unconsumed steers', async () => {
    let releaseTurn: (() => void) | undefined
    let releaseFirstSteer: (() => void) | undefined
    const receivedSteers: string[] = []

    const fakeOmp = {
      protocol: 'acp' as const,
      agentInfo: { name: 'omp', version: '1.0.0' },
      isClosed: vi.fn(() => false),
      stderrTail: vi.fn(() => ''),
      on: vi.fn(),
      close: vi.fn(async () => undefined),
      createSession: vi.fn(async () => ({
        sessionId: 'omp-append-steer-sess',
        nativeSessionId: 'omp-append-steer-sess',
        protocol: 'acp' as const,
        supportsSteering: true,
        steer: vi.fn(async (content: unknown) => {
          const text = typeof content === 'string' ? content : JSON.stringify(content)
          receivedSteers.push(text)
          if (receivedSteers.length === 1) {
            await new Promise<void>((resolve) => {
              releaseFirstSteer = resolve
            })
          }
        }),
        promptStream: async function* () {
          yield { type: 'delta' as const, text: 'start' }
          await new Promise<void>((resolve) => {
            releaseTurn = resolve
          })
          yield { type: 'delta' as const, text: ' end' }
        },
        cancel: vi.fn(async () => undefined),
        close: vi.fn(async () => undefined)
      }))
    }

    vi.spyOn(OmpAcpClient, 'spawn').mockResolvedValue(fakeOmp as unknown as OmpAcpClient)
    const host = new CliAgentRuntimeHost({
      sessionStore: null,
      resolveDriver: async () => ({
        kind: 'omp',
        protocol: 'acp',
        executablePath: '/mock/bin/omp',
        args: ['--acp'],
        adapterName: 'omp'
      })
    })

    const runPromise = host.execute(
      createPayload(OMP_CLI_PROFILE_ID, {
        run: {
          id: 'append-steer-run',
          sessionId: 'conv-append-steer',
          objective: 'Long task',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run']
      })
    )
    for (let i = 0; i < 40 && !releaseTurn; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }

    expect(
      host.appendSteer('append-steer-run', { id: 's-1', text: 'First steer', createdAt: 1 })
    ).toBe(true)
    expect(
      host.appendSteer('append-steer-run', { id: 's-2', text: 'Second steer', createdAt: 2 })
    ).toBe(true)
    expect(
      host.appendSteer('append-steer-run', { id: 's-3', text: 'Third steer', createdAt: 3 })
    ).toBe(true)

    for (let i = 0; i < 40 && !releaseFirstSteer; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }
    releaseFirstSteer?.()
    for (let i = 0; i < 40 && receivedSteers.length < 3; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }

    expect(receivedSteers).toEqual(['First steer', 'Second steer', 'Third steer'])
    releaseTurn?.()
    await expect(runPromise).resolves.toMatchObject({ output: 'start end' })
    await host.stop()
  })

  it('reports tiered per-(kind, protocol) live capabilities without cross-protocol overwrite', async () => {
    const fakeAcpNoHttp = {
      protocol: 'acp' as const,
      agentInfo: { name: 'codex-acp', version: '1.0.0' },
      agentCapabilities: { loadSession: true, mcpCapabilities: { http: false } },
      httpMcpStatus: 'unsupported' as const,
      supportsHttpMcp: false,
      supportsSteering: false,
      isClosed: vi.fn(() => false),
      stderrTail: vi.fn(() => ''),
      on: vi.fn(),
      close: vi.fn(async () => undefined),
      createSession: vi.fn(async () => ({
        sessionId: 'acp-codex-1',
        nativeSessionId: 'acp-codex-1',
        protocol: 'acp' as const,
        supportsSteering: false,
        getConfigOptions: () => [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select' as const,
            currentValue: 'gpt-5-acp',
            options: [{ value: 'gpt-5-acp', name: 'GPT-5 ACP' }]
          }
        ],
        promptStream: async function* () {
          yield { type: 'delta' as const, text: 'ok' }
        },
        cancel: vi.fn(async () => undefined),
        close: vi.fn(async () => undefined)
      }))
    }
    const fakeCodexApp = {
      protocol: 'codex-app-server' as const,
      agentInfo: { name: 'codex', version: '1.0.0' },
      supportsHttpMcp: true,
      httpMcpStatus: 'supported' as const,
      isClosed: vi.fn(() => false),
      stderrTail: vi.fn(() => ''),
      on: vi.fn(),
      close: vi.fn(async () => undefined),
      createSession: vi.fn(async () => ({
        sessionId: 'app-codex-1',
        nativeSessionId: 'app-codex-1',
        protocol: 'codex-app-server' as const,
        supportsSteering: true,
        promptStream: async function* () {
          yield { type: 'delta' as const, text: 'ok' }
        },
        cancel: vi.fn(async () => undefined),
        close: vi.fn(async () => undefined)
      }))
    }

    vi.spyOn(AcpClient, 'spawn').mockResolvedValue(fakeAcpNoHttp as unknown as AcpClient)
    vi.spyOn(CodexAppServerClient, 'spawn').mockResolvedValue(
      fakeCodexApp as unknown as CodexAppServerClient
    )

    let nextProtocol: 'acp' | 'codex-app-server' = 'acp'
    const host = new CliAgentRuntimeHost({
      sessionStore: null,
      resolveDriver: async () =>
        nextProtocol === 'acp'
          ? {
              kind: 'codex',
              protocol: 'acp',
              executablePath: '/mock/bin/codex-acp',
              args: [],
              adapterName: 'codex-acp'
            }
          : {
              kind: 'codex',
              protocol: 'codex-app-server',
              executablePath: '/mock/bin/codex',
              adapterName: 'codex'
            }
    })

    // Run 1 via ACP (http: false)
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'cap-acp-1',
          sessionId: 'conv-cap-acp',
          objective: 'hi',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run']
      })
    )
    const afterAcp = host.getLiveCliCapabilitiesByKind().codex
    expect(afterAcp?.readinessStage).toBe('handshake_ok')
    expect(afterAcp?.supportsHttpMcp).toBe(false)
    expect(afterAcp?.httpMcpStatus).toBe('unsupported')
    expect(afterAcp?.models).toContain('gpt-5-acp')

    // Run 2 via codex-app-server on a second conversation -> per-protocol map keeps BOTH cleanly!
    nextProtocol = 'codex-app-server'
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'cap-app-1',
          sessionId: 'conv-cap-app',
          objective: 'hi',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run']
      })
    )
    const afterBoth = host.getLiveCliCapabilitiesByKind().codex
    expect(afterBoth?.readinessStage).toBe('http_mcp_ready')
    expect(afterBoth?.supportsHttpMcp).toBe(true)
    expect(afterBoth?.byProtocol?.acp?.readinessStage).toBe('handshake_ok')
    expect(afterBoth?.byProtocol?.acp?.supportsHttpMcp).toBe(false)
    expect(afterBoth?.byProtocol?.['codex-app-server']?.readinessStage).toBe('http_mcp_ready')
    expect(afterBoth?.byProtocol?.['codex-app-server']?.supportsSteering).toBe(true)

    // Closing the Codex app-server conversation evicts its session & retires the client;
    // cached inactive conversation state MUST NOT promote live readiness back to http_mcp_ready.
    fakeCodexApp.isClosed.mockReturnValue(true)
    await host.closeConversationSession('conv-cap-app', 'codex')
    const afterAppClosed = host.getLiveCliCapabilitiesByKind().codex
    expect(afterAppClosed?.byProtocol?.['codex-app-server']).toBeUndefined()
    expect(afterAppClosed?.readinessStage).toBe('handshake_ok')

    fakeAcpNoHttp.isClosed.mockReturnValue(true)
    await host.closeConversationSession('conv-cap-acp', 'codex')
    expect(host.getLiveCliCapabilitiesByKind().codex).toBeUndefined()

    await host.stop()
  })

  it('prunes unused scoped Codex clients after non-pooled ephemeral worktree runs and failed startups', async () => {
    const closeSpy = vi.fn(async () => undefined)
    let failSessionCreate = false
    const spawnSpy = vi.spyOn(CodexAppServerClient, 'spawn').mockImplementation(
      async () =>
        ({
          protocol: 'codex-app-server' as const,
          agentInfo: { name: 'codex', version: '1.0.0' },
          isClosed: vi.fn(() => false),
          stderrTail: vi.fn(() => ''),
          on: vi.fn(),
          off: vi.fn(),
          close: closeSpy,
          createSession: vi.fn(async () => {
            if (failSessionCreate) {
              throw new Error('session startup failed')
            }
            return {
              sessionId: 'codex-ephemeral-1',
              nativeSessionId: 'codex-ephemeral-1',
              protocol: 'codex-app-server' as const,
              promptStream: async function* () {
                yield { type: 'delta' as const, text: 'ephemeral-ok' }
              },
              cancel: vi.fn(async () => undefined),
              close: vi.fn(async () => undefined)
            }
          })
        }) as unknown as CodexAppServerClient
    )

    const worktreeManager = {
      acquireWorktree: vi.fn(async () => ({
        worktreeId: 'wt-ephemeral-prune',
        repoRoot: '/tmp',
        worktreePath: '/tmp',
        branchName: 'tuff/wt-ephemeral',
        baseRef: 'HEAD',
        createdAt: Date.now()
      })),
      releaseWorktree: vi.fn(async () => ({ removed: true, dirty: false })),
      getWorktree: vi.fn(() => null)
    } as unknown as GitWorktreeManager

    const host = new CliAgentRuntimeHost({
      sessionStore: null,
      worktreeManager,
      resolveMcpServers: () => [
        {
          name: 'tuff-orchestrator',
          type: 'http',
          url: 'http://127.0.0.1:44999/mcp',
          headers: [{ name: 'Authorization', value: 'Bearer tok-scoped-ephemeral' }]
        }
      ],
      resolveDriver: async () => ({
        kind: 'codex',
        protocol: 'codex-app-server',
        executablePath: '/mock/bin/codex',
        adapterName: 'codex'
      })
    })

    // 1. Ephemeral worktree turn never pools -> scoped Codex client must be pruned on exit.
    const res = await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'ephemeral-prune-1',
          sessionId: 'conv-ephemeral-prune',
          objective: 'worktree run',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: {
          objective: 'worktree run',
          metadata: { worktree: { enabled: true } }
        }
      })
    )
    expect(res.output).toBe('ephemeral-ok')
    expect(spawnSpy).toHaveBeenCalledTimes(1)
    expect(closeSpy).toHaveBeenCalledTimes(1)

    // 2. Startup failure before pool entry creation -> scoped Codex client must also be pruned.
    failSessionCreate = true
    await expect(
      host.execute(
        createPayload(CODEX_CLI_PROFILE_ID, {
          run: {
            id: 'failed-startup-prune-1',
            sessionId: 'conv-failed-startup-prune',
            objective: 'fail startup',
            cwd: '/tmp'
          } as PiRuntimeStartPayload['run']
        })
      )
    ).rejects.toThrow()
    expect(spawnSpy).toHaveBeenCalledTimes(2)
    expect(closeSpy).toHaveBeenCalledTimes(2)

    await host.stop()
  })

  it('preserves appended orchestration steers when workspace syncSteers removes workspace-owned items', async () => {
    const delivered: string[] = []
    const gates: { releaseFirstSteer?: () => void; releaseTurn?: () => void } = {}
    const steerMock = vi.fn(async (content: string) => {
      delivered.push(content)
      if (delivered.length === 1) {
        await new Promise<void>((resolve) => {
          gates.releaseFirstSteer = resolve
        })
      }
    })
    vi.spyOn(CodexAppServerClient, 'spawn').mockResolvedValue({
      protocol: 'codex-app-server' as const,
      agentInfo: { name: 'codex', version: '1.0.0' },
      isClosed: vi.fn(() => false),
      stderrTail: vi.fn(() => ''),
      on: vi.fn(),
      off: vi.fn(),
      close: vi.fn(async () => undefined),
      createSession: vi.fn(async () => ({
        sessionId: 'codex-steer-own-1',
        nativeSessionId: 'codex-steer-own-1',
        protocol: 'codex-app-server' as const,
        supportsSteering: true,
        steer: steerMock,
        promptStream: async function* () {
          await new Promise<void>((resolve) => {
            gates.releaseTurn = resolve
          })
          yield { type: 'delta' as const, text: 'done' }
        },
        cancel: vi.fn(async () => undefined),
        close: vi.fn(async () => undefined)
      }))
    } as unknown as CodexAppServerClient)

    const host = new CliAgentRuntimeHost({
      sessionStore: null,
      resolveDriver: async () => ({
        kind: 'codex',
        protocol: 'codex-app-server',
        executablePath: '/mock/bin/codex',
        adapterName: 'codex'
      })
    })

    const runPromise = host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'run-steer-ownership',
          sessionId: 'conv-steer-ownership',
          objective: 'long turn',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run']
      })
    )
    for (let i = 0; i < 40 && !gates.releaseTurn; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }

    // Workspace syncs ws-1 (in-flight) and ws-2 (queued); orchestration appends orch-1 behind ws-1.
    expect(
      host.syncSteers('run-steer-ownership', [
        { id: 'ws-1', text: 'workspace-1', createdAt: 10 },
        { id: 'ws-2', text: 'workspace-2', createdAt: 20 }
      ])
    ).toBe(true)
    expect(
      host.appendSteer('run-steer-ownership', {
        id: 'orch-1',
        text: 'orchestration-1',
        createdAt: 30
      })
    ).toBe(true)

    // User removes ws-2 from the workspace queue -> workspace syncs empty pending snapshot [].
    // ws-2 must be dropped, while orchestration-owned orch-1 MUST survive and be delivered.
    expect(host.syncSteers('run-steer-ownership', [])).toBe(true)

    gates.releaseFirstSteer?.()
    for (let i = 0; i < 40 && delivered.length < 2; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }
    gates.releaseTurn?.()
    await runPromise

    expect(delivered).toEqual(['workspace-1', 'orchestration-1'])
    await host.stop()
  })

  it('eliminates A -> B -> A amnesia across warm pool and cold SQLite resume with Portable + Delta Handoff, git digest, and secret redaction', async () => {
    const claudePrompts: string[] = []
    const codexPrompts: string[] = []
    const emittedEvents: PiRuntimeRunEvent[] = []
    const storedByKey = new Map<string, CliNativeSessionRecord>()
    const sessionStore: CliNativeSessionStore = {
      getForConversation: vi.fn(async (conversationId, provider) => {
        return storedByKey.get(`${conversationId}:${provider}`) ?? null
      }),
      upsertForConversation: vi.fn(async (input) => {
        const key = `${input.conversationId}:${input.provider}`
        const existing = storedByKey.get(key)
        storedByKey.set(key, {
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

    const claudeClient = makeFakeClient({
      protocol: 'claude-stream-json',
      sessionId: 'claude-native-1',
      onPrompt: (prompt) => {
        claudePrompts.push(String(prompt))
        return (async function* () {
          yield { type: 'delta' as const, text: 'Claude reply' }
        })()
      }
    })
    const codexClients: Array<ReturnType<typeof makeFakeClient>> = []
    vi.spyOn(ClaudeStreamClient, 'spawn').mockResolvedValue(
      claudeClient.client as unknown as ClaudeStreamClient
    )
    vi.spyOn(CodexAppServerClient, 'spawn').mockImplementation(async () => {
      const fake = makeFakeClient({
        protocol: 'codex-app-server',
        sessionId: 'codex-native-1',
        onPrompt: (prompt) => {
          codexPrompts.push(String(prompt))
          return (async function* () {
            yield { type: 'delta' as const, text: 'Codex reply' }
          })()
        }
      })
      codexClients.push(fake)
      return fake.client as unknown as CodexAppServerClient
    })

    const liveSecret = 'tuff_orch_deadbeefcafebabe0123456789abcdef01'
    const collectGitStateDigest = vi.fn(
      async () => `Branch: task/handoff-test\nStatus:\n M src/auth.ts\n?? leak_${liveSecret}.tmp`
    )

    const host = new CliAgentRuntimeHost({
      sessionStore,
      onEvent: (event) => {
        emittedEvents.push(event)
      },
      collectDynamicSecrets: () => [liveSecret],
      collectGitStateDigest,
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

    const makeWorkspace = (
      turnUserSeq: number,
      turnAssistantSeq: number,
      prevProvider?: string
    ) => ({
      conversationId: 'conv-aba',
      turnId: `turn-${turnUserSeq}`,
      projectId: null,
      history: [],
      turnUserSeq,
      turnAssistantSeq,
      ...(prevProvider ? { previousTurnMeta: { provider: prevProvider } } : {}),
      assertAuthority: async () => undefined
    })

    // Turn 1 (seq 0, 1): Cold Claude -> empty history -> zero handoff overhead & zero git probe.
    await host.execute(
      createPayload(CLAUDE_CLI_PROFILE_ID, {
        run: {
          id: 'run-1',
          sessionId: 'conv-aba',
          objective: 'Init auth module',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Init auth module', cwd: '/tmp' },
        history: []
      }),
      makeWorkspace(0, 1)
    )
    expect(claudePrompts[0]).toBe('Init auth module')
    expect(collectGitStateDigest).toHaveBeenCalledTimes(0)
    expect(storedByKey.get('conv-aba:claude')?.syncedThroughMessageSeq).toBe(1)

    // Turn 1b (seq 2, 3): Same-CLI consecutive turn on warm Claude -> ZERO handoff, ZERO git probe!
    const historyAfterT1 = [
      { role: 'user' as const, text: 'Init auth module', createdAt: 1, seq: 0 },
      {
        role: 'assistant' as const,
        text: 'Scaffolded auth.ts',
        createdAt: 2,
        seq: 1,
        provider: CLAUDE_CLI_PROVIDER_ID,
        profileId: CLAUDE_CLI_PROFILE_ID
      }
    ]
    await host.execute(
      createPayload(CLAUDE_CLI_PROFILE_ID, {
        run: {
          id: 'run-1b',
          sessionId: 'conv-aba',
          objective: 'Add JWT helper',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Add JWT helper', cwd: '/tmp' },
        history: historyAfterT1
      }),
      makeWorkspace(2, 3, CLAUDE_CLI_PROVIDER_ID)
    )
    expect(claudePrompts[1]).toBe('Add JWT helper')
    expect(collectGitStateDigest).toHaveBeenCalledTimes(0)
    expect(storedByKey.get('conv-aba:claude')?.syncedThroughMessageSeq).toBe(3)

    // Turn 2 (seq 4, 5): Switch A -> B (cold Codex) -> full Portable Handoff with objective, git digest, secret redaction, signature stripping!
    const historyAfterT1b = [
      ...historyAfterT1,
      { role: 'user' as const, text: 'Add JWT helper', createdAt: 3, seq: 2 },
      {
        role: 'assistant' as const,
        text: `Added JWT helper with token ${liveSecret} {"thinkingSignature":"anth_sig_999"}`,
        createdAt: 4,
        seq: 3,
        provider: CLAUDE_CLI_PROVIDER_ID,
        profileId: CLAUDE_CLI_PROFILE_ID,
        toolSummaries: [{ name: 'file.write', status: 'done', summary: 'Wrote src/jwt.ts' }]
      }
    ]
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'run-2',
          sessionId: 'conv-aba',
          objective: 'Add rate limiter',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Add rate limiter', cwd: '/tmp' },
        history: historyAfterT1b
      }),
      makeWorkspace(4, 5, CLAUDE_CLI_PROVIDER_ID)
    )
    expect(codexPrompts[0]).toContain('[Tuff Portable Handoff')
    expect(codexPrompts[0]).toContain('Original objective:\nInit auth module')
    expect(codexPrompts[0]).toContain('Branch: task/handoff-test')
    expect(codexPrompts[0]).toContain('Wrote src/jwt.ts')
    expect(codexPrompts[0]).toContain('Add rate limiter')
    expect(codexPrompts[0]).not.toContain(liveSecret)
    expect(codexPrompts[0]).not.toContain('anth_sig_999')
    expect(storedByKey.get('conv-aba:codex')?.syncedThroughMessageSeq).toBe(5)
    expect(storedByKey.get('conv-aba:claude')?.syncedThroughMessageSeq).toBe(3)

    // Turn 3 (seq 6, 7): Switch B -> A back to warm pooled Claude -> Delta Handoff of ONLY seq 4..5!
    const historyAfterT2 = [
      ...historyAfterT1b,
      { role: 'user' as const, text: 'Add rate limiter', createdAt: 5, seq: 4 },
      {
        role: 'assistant' as const,
        text: 'Implemented sliding-window limiter in rate-limit.ts.',
        createdAt: 6,
        seq: 5,
        provider: CODEX_CLI_PROVIDER_ID,
        profileId: CODEX_CLI_PROFILE_ID,
        toolSummaries: [
          { name: 'file.write', status: 'done', summary: 'Created src/rate-limit.ts' }
        ]
      }
    ]
    await host.execute(
      createPayload(CLAUDE_CLI_PROFILE_ID, {
        run: {
          id: 'run-3',
          sessionId: 'conv-aba',
          objective: 'Write integration tests',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Write integration tests', cwd: '/tmp' },
        history: historyAfterT2
      }),
      makeWorkspace(6, 7, CODEX_CLI_PROVIDER_ID)
    )
    expect(claudePrompts[2]).toContain('[Tuff Delta Handoff')
    expect(claudePrompts[2]).toContain('Implemented sliding-window limiter in rate-limit.ts.')
    expect(claudePrompts[2]).toContain('Created src/rate-limit.ts')
    expect(claudePrompts[2]).toContain('Branch: task/handoff-test')
    expect(claudePrompts[2]).not.toContain('Scaffolded auth.ts')
    expect(storedByKey.get('conv-aba:claude')?.syncedThroughMessageSeq).toBe(7)
    expect(
      emittedEvents.some(
        (event) =>
          event.runId === 'run-3' &&
          event.type === 'provider_handoff' &&
          event.payload?.mode === 'delta'
      )
    ).toBe(true)

    // Simulate process restart: new host instance resumes Codex from SQLite (watermark=5) after Claude's Turn 3 (seq 6..7) -> Delta Handoff!
    await host.stop()
    const restartedHost = new CliAgentRuntimeHost({
      sessionStore,
      collectDynamicSecrets: () => [liveSecret],
      collectGitStateDigest,
      resolveDriver: async () => ({
        kind: 'codex',
        protocol: 'codex-app-server',
        executablePath: '/mock/bin/codex',
        adapterName: 'codex'
      })
    })
    const historyAfterT3 = [
      ...historyAfterT2,
      { role: 'user' as const, text: 'Write integration tests', createdAt: 7, seq: 6 },
      {
        role: 'assistant' as const,
        text: 'Added auth.integration.test.ts with 12 passing cases.',
        createdAt: 8,
        seq: 7,
        provider: CLAUDE_CLI_PROVIDER_ID,
        profileId: CLAUDE_CLI_PROFILE_ID
      }
    ]
    await restartedHost.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'run-4',
          sessionId: 'conv-aba',
          objective: 'Run final lint',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Run final lint', cwd: '/tmp' },
        history: historyAfterT3
      }),
      makeWorkspace(8, 9, CLAUDE_CLI_PROVIDER_ID)
    )
    expect(codexClients.at(-1)?.createSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ resumeSessionId: 'codex-native-1' })
    )
    expect(codexPrompts[1]).toContain('[Tuff Delta Handoff')
    expect(codexPrompts[1]).toContain('Added auth.integration.test.ts with 12 passing cases.')
    expect(codexPrompts[1]).not.toContain('Scaffolded auth.ts')
    expect(storedByKey.get('conv-aba:codex')?.syncedThroughMessageSeq).toBe(9)
    await restartedHost.stop()
  })

  it('honors freshContext, promotes overflowing delta to fresh Portable Handoff, and never advances watermark on failed turns', async () => {
    const prompts: string[] = []
    let failNextTurn = false
    const storedByKey = new Map<string, CliNativeSessionRecord>()
    const sessionStore: CliNativeSessionStore = {
      getForConversation: vi.fn(async (conversationId, provider) => {
        return storedByKey.get(`${conversationId}:${provider}`) ?? null
      }),
      upsertForConversation: vi.fn(async (input) => {
        const key = `${input.conversationId}:${input.provider}`
        const existing = storedByKey.get(key)
        storedByKey.set(key, {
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

    let sessionSeq = 0
    const createSession = vi.fn(async (_sessionOpts?: Record<string, unknown>) => {
      const id = `codex-sess-${++sessionSeq}`
      return {
        sessionId: id,
        nativeSessionId: id,
        protocol: 'codex-app-server' as const,
        promptStream: async function* (prompt: unknown) {
          prompts.push(String(prompt))
          if (failNextTurn) {
            failNextTurn = false
            throw new Error('simulated transient upstream failure')
          }
          yield { type: 'delta' as const, text: 'ok' }
        },
        cancel: vi.fn(async () => undefined),
        close: vi.fn(async () => undefined)
      }
    })
    vi.spyOn(CodexAppServerClient, 'spawn').mockResolvedValue({
      protocol: 'codex-app-server' as const,
      agentInfo: { name: 'codex', version: '1.0.0' },
      isClosed: vi.fn(() => false),
      stderrTail: vi.fn(() => ''),
      on: vi.fn(),
      off: vi.fn(),
      close: vi.fn(async () => undefined),
      createSession
    } as unknown as CodexAppServerClient)

    const host = new CliAgentRuntimeHost({
      sessionStore,
      collectGitStateDigest: async () => 'Branch: main\nStatus: (clean working tree)',
      resolveDriver: async () => ({
        kind: 'codex',
        protocol: 'codex-app-server',
        executablePath: '/mock/bin/codex',
        adapterName: 'codex'
      })
    })

    const ws = (u: number, a: number) => ({
      conversationId: 'conv-edge',
      turnId: `t-${u}`,
      projectId: null,
      history: [],
      turnUserSeq: u,
      turnAssistantSeq: a,
      assertAuthority: async () => undefined
    })

    // Turn 1 succeeds -> watermark = 1, native = codex-sess-1.
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'r-1',
          sessionId: 'conv-edge',
          objective: 'Start task',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Start task', cwd: '/tmp' },
        history: []
      }),
      ws(0, 1)
    )
    expect(storedByKey.get('conv-edge:codex')?.syncedThroughMessageSeq).toBe(1)

    // Turn 2 fails after missed foreign turn -> watermark MUST stay at 1 so retry still receives delta!
    const missedForeignHistory = [
      { role: 'user' as const, text: 'Start task', createdAt: 1, seq: 0 },
      {
        role: 'assistant' as const,
        text: 'Started',
        createdAt: 2,
        seq: 1,
        provider: CODEX_CLI_PROVIDER_ID
      },
      { role: 'user' as const, text: 'Foreign turn', createdAt: 3, seq: 2 },
      {
        role: 'assistant' as const,
        text: 'Claude did work',
        createdAt: 4,
        seq: 3,
        provider: CLAUDE_CLI_PROVIDER_ID
      }
    ]
    failNextTurn = true
    await expect(
      host.execute(
        createPayload(CODEX_CLI_PROFILE_ID, {
          run: {
            id: 'r-2-fail',
            sessionId: 'conv-edge',
            objective: 'Continue',
            cwd: '/tmp'
          } as PiRuntimeStartPayload['run'],
          request: { objective: 'Continue', cwd: '/tmp' },
          history: missedForeignHistory
        }),
        ws(4, 5)
      )
    ).rejects.toThrow()
    expect(storedByKey.get('conv-edge:codex')?.syncedThroughMessageSeq).toBe(1)

    // Retry of Turn 2 still receives Delta Handoff containing Claude's turn!
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'r-2-retry',
          sessionId: 'conv-edge',
          objective: 'Continue',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Continue', cwd: '/tmp' },
        history: missedForeignHistory
      }),
      ws(4, 5)
    )
    expect(prompts.at(-1)).toContain('[Tuff Delta Handoff')
    expect(prompts.at(-1)).toContain('Claude did work')
    expect(storedByKey.get('conv-edge:codex')?.syncedThroughMessageSeq).toBe(5)

    // Delta overflow (> 16 KiB missed foreign output) rotates warm pooled session to a fresh Portable Handoff!
    const overflowHistory = [
      ...missedForeignHistory,
      { role: 'user' as const, text: 'Huge foreign refactor', createdAt: 5, seq: 6 },
      {
        role: 'assistant' as const,
        text: `MASSIVE_FOREIGN_DIFF_${'Z'.repeat(18 * 1024)}`,
        createdAt: 6,
        seq: 7,
        provider: CLAUDE_CLI_PROVIDER_ID
      }
    ]
    const sessionsBeforeOverflow = createSession.mock.calls.length
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'r-3-overflow',
          sessionId: 'conv-edge',
          objective: 'Review huge diff',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Review huge diff', cwd: '/tmp' },
        history: overflowHistory
      }),
      ws(8, 9)
    )
    expect(createSession.mock.calls.length).toBe(sessionsBeforeOverflow + 1)
    expect(createSession.mock.calls.at(-1)?.[0]).not.toHaveProperty('resumeSessionId')
    expect(prompts.at(-1)).toContain('[Tuff Portable Handoff')
    expect(prompts.at(-1)).toContain('Original objective:\nStart task')

    // freshContext: true evicts warm pooled session, bypasses persisted nativeSessionId, and omits handoff!
    const sessionsBeforeFresh = createSession.mock.calls.length
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'r-4-fresh',
          sessionId: 'conv-edge',
          objective: 'Brand new clean slate',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Brand new clean slate', cwd: '/tmp' },
        history: overflowHistory
      }),
      ws(10, 11),
      { freshContext: true }
    )
    expect(createSession.mock.calls.length).toBe(sessionsBeforeFresh + 1)
    expect(createSession.mock.calls.at(-1)?.[0]).not.toHaveProperty('resumeSessionId')
    expect(prompts.at(-1)).toBe('Brand new clean slate')

    await host.stop()
  })

  it('persists explicit -1 unsynced watermark on failed fresh rotation so retries avoid legacy NULL amnesia, and marks same-CLI cold recovery cleanly', async () => {
    const prompts: string[] = []
    const emittedEvents: PiRuntimeRunEvent[] = []
    let failNextTurn = false
    const storedByKey = new Map<string, CliNativeSessionRecord>()
    const sessionStore: CliNativeSessionStore = {
      getForConversation: vi.fn(async (conversationId, provider) => {
        return storedByKey.get(`${conversationId}:${provider}`) ?? null
      }),
      upsertForConversation: vi.fn(async (input) => {
        const key = `${input.conversationId}:${input.provider}`
        const existing = storedByKey.get(key)
        storedByKey.set(key, {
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

    let sessionCounter = 0
    const spawnCodex = () => {
      const createSession = vi.fn(async (opts?: Record<string, unknown>) => {
        const id =
          typeof opts?.resumeSessionId === 'string'
            ? opts.resumeSessionId
            : `codex-rot-${++sessionCounter}`
        return {
          sessionId: id,
          nativeSessionId: id,
          protocol: 'codex-app-server' as const,
          promptStream: async function* (prompt: unknown) {
            prompts.push(String(prompt))
            if (failNextTurn) {
              failNextTurn = false
              throw new Error('simulated transient upstream failure during rotated handoff')
            }
            yield { type: 'delta' as const, text: 'ok' }
          },
          cancel: vi.fn(async () => undefined),
          close: vi.fn(async () => undefined)
        }
      })
      return {
        protocol: 'codex-app-server' as const,
        agentInfo: { name: 'codex', version: '1.0.0' },
        isClosed: vi.fn(() => false),
        stderrTail: vi.fn(() => ''),
        on: vi.fn(),
        off: vi.fn(),
        close: vi.fn(async () => undefined),
        createSession
      } as unknown as CodexAppServerClient
    }
    vi.spyOn(CodexAppServerClient, 'spawn').mockImplementation(async () => spawnCodex())

    const host = new CliAgentRuntimeHost({
      sessionStore,
      onEvent: (event) => {
        emittedEvents.push(event)
      },
      collectGitStateDigest: async () => 'Branch: main\nStatus: (clean)',
      resolveDriver: async () => ({
        kind: 'codex',
        protocol: 'codex-app-server',
        executablePath: '/mock/bin/codex',
        adapterName: 'codex'
      })
    })

    const ws = (
      u: number,
      a: number,
      prev?: { profileId?: string; provider?: string; model?: string },
      extra?: { providerId?: string; model?: string }
    ) => ({
      conversationId: 'conv-rot-fail',
      turnId: `t-${u}`,
      projectId: null,
      history: [],
      turnUserSeq: u,
      turnAssistantSeq: a,
      ...(prev ? { previousTurnMeta: prev } : {}),
      ...(extra ?? {}),
      assertAuthority: async () => undefined
    })

    // Turn 1: Codex succeeds (s1, watermark = 1).
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'rot-1',
          sessionId: 'conv-rot-fail',
          objective: 'Init auth',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Init auth', cwd: '/tmp' },
        history: []
      }),
      ws(0, 1)
    )
    expect(storedByKey.get('conv-rot-fail:codex')?.nativeSessionId).toBe('codex-rot-1')
    expect(storedByKey.get('conv-rot-fail:codex')?.syncedThroughMessageSeq).toBe(1)

    // Turn 2: Huge foreign turn -> delta overflow rotates Codex to fresh s2, which FAILS before completing!
    const historyWithHugeForeign = [
      { role: 'user' as const, text: 'Init auth', createdAt: 1, seq: 0 },
      {
        role: 'assistant' as const,
        text: 'CODEX_T1_MEMORY: created auth.ts',
        createdAt: 2,
        seq: 1,
        provider: CODEX_CLI_PROVIDER_ID,
        profileId: CODEX_CLI_PROFILE_ID
      },
      { role: 'user' as const, text: 'Claude big refactor', createdAt: 3, seq: 2 },
      {
        role: 'assistant' as const,
        text: `CLAUDE_BIG_WORK_${'X'.repeat(14 * 1024)}`,
        createdAt: 4,
        seq: 3,
        provider: CLAUDE_CLI_PROVIDER_ID,
        profileId: CLAUDE_CLI_PROFILE_ID
      }
    ]
    failNextTurn = true
    await expect(
      host.execute(
        createPayload(CODEX_CLI_PROFILE_ID, {
          run: {
            id: 'rot-2-fail',
            sessionId: 'conv-rot-fail',
            objective: 'Verify refactor',
            cwd: '/tmp'
          } as PiRuntimeStartPayload['run'],
          request: { objective: 'Verify refactor', cwd: '/tmp' },
          history: historyWithHugeForeign
        }),
        ws(
          4,
          5,
          {
            profileId: CLAUDE_CLI_PROFILE_ID,
            provider: CLAUDE_CLI_PROVIDER_ID,
            model: 'claude-sonnet-4-5'
          },
          { providerId: CODEX_CLI_PROVIDER_ID, model: 'gpt-5.4' }
        )
      )
    ).rejects.toThrow()
    // Fresh rotated s2 MUST be persisted with explicit -1 (NOT null!), preventing legacy NULL inference amnesia!
    expect(storedByKey.get('conv-rot-fail:codex')?.nativeSessionId).toBe('codex-rot-2')
    expect(storedByKey.get('conv-rot-fail:codex')?.syncedThroughMessageSeq).toBe(-1)

    // Retry on warm pooled s2 -> MUST receive full Portable Handoff including Turn 1's CODEX_T1_MEMORY (seq 0..3)!
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'rot-2-retry',
          sessionId: 'conv-rot-fail',
          objective: 'Verify refactor',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Verify refactor', cwd: '/tmp' },
        profile: {
          ...createPayload(CODEX_CLI_PROFILE_ID).profile,
          modelPreference: ['codex-cli', 'gpt-5.4']
        },
        history: historyWithHugeForeign
      }),
      ws(
        4,
        5,
        {
          profileId: CLAUDE_CLI_PROFILE_ID,
          provider: CLAUDE_CLI_PROVIDER_ID,
          model: 'claude-sonnet-4-5'
        },
        { providerId: CODEX_CLI_PROVIDER_ID, model: 'gpt-5.4' }
      )
    )
    expect(prompts.at(-1)).toContain('[Tuff Portable Handoff')
    expect(prompts.at(-1)).toContain('Original objective:\nInit auth')
    expect(prompts.at(-1)).toContain('CLAUDE_BIG_WORK_')
    expect(storedByKey.get('conv-rot-fail:codex')?.syncedThroughMessageSeq).toBe(5)
    const switchEvent = emittedEvents.find(
      (e) => e.runId === 'rot-2-retry' && e.type === 'provider_handoff'
    )
    expect(switchEvent?.payload).toMatchObject({
      fromModel: 'claude-sonnet-4-5',
      toModel: 'gpt-5.4',
      isSameRuntimeRecovery: false
    })

    // Same-CLI cold recovery (no persisted session, previous turn was also Codex) -> isSameRuntimeRecovery: true!
    await host.stop()
    storedByKey.clear()
    const coldHost = new CliAgentRuntimeHost({
      sessionStore,
      onEvent: (event) => {
        emittedEvents.push(event)
      },
      collectGitStateDigest: async () => 'Branch: main\nStatus: (clean)',
      resolveDriver: async () => ({
        kind: 'codex',
        protocol: 'codex-app-server',
        executablePath: '/mock/bin/codex',
        adapterName: 'codex'
      })
    })
    await coldHost.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'rot-3-recover',
          sessionId: 'conv-rot-fail',
          objective: 'Follow up',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Follow up', cwd: '/tmp' },
        history: historyWithHugeForeign.slice(0, 2)
      }),
      ws(6, 7, {
        profileId: CODEX_CLI_PROFILE_ID,
        provider: CODEX_CLI_PROVIDER_ID,
        model: 'gpt-5.4'
      })
    )
    expect(prompts.at(-1)).toContain('[Tuff Portable Handoff — Resuming Codex context]')
    expect(prompts.at(-1)).not.toContain('Switched from Codex -> Codex')
    const recoveryEvent = emittedEvents.find(
      (e) => e.runId === 'rot-3-recover' && e.type === 'provider_handoff'
    )
    expect(recoveryEvent?.payload).toMatchObject({
      isSameRuntimeRecovery: true,
      fromModel: 'gpt-5.4'
    })
    await coldHost.stop()
  })

  it('rechecks pooled membership after async watermark lookup, isolates disposable worktree watermarks by nativeSessionId, avoids rolling-index watermarks, and rotates on 3 KiB tool-section overflow', async () => {
    const prompts: string[] = []
    const emittedEvents: PiRuntimeRunEvent[] = []
    const storedByKey = new Map<string, CliNativeSessionRecord>()
    let delayWatermarkLookupOnce = false
    const sessionStore: CliNativeSessionStore = {
      getForConversation: vi.fn(async (conversationId, provider) => {
        if (delayWatermarkLookupOnce) {
          delayWatermarkLookupOnce = false
          await new Promise((r) => setTimeout(r, 55))
        }
        return storedByKey.get(`${conversationId}:${provider}`) ?? null
      }),
      upsertForConversation: vi.fn(async (input) => {
        const key = `${input.conversationId}:${input.provider}`
        const existing = storedByKey.get(key)
        storedByKey.set(key, {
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

    let sessionSeq = 0
    const closedSessionIds: string[] = []
    const createSession = vi.fn(async (opts?: Record<string, unknown>) => {
      const id =
        typeof opts?.resumeSessionId === 'string'
          ? opts.resumeSessionId
          : `codex-iso-${++sessionSeq}`
      let closed = false
      return {
        sessionId: id,
        nativeSessionId: id,
        protocol: 'codex-app-server' as const,
        promptStream: async function* (prompt: unknown) {
          if (closed) throw new Error(`Prompt sent to closed session ${id}`)
          prompts.push(String(prompt))
          yield { type: 'delta' as const, text: `ok:${id}` }
        },
        cancel: vi.fn(async () => undefined),
        close: vi.fn(async () => {
          closed = true
          closedSessionIds.push(id)
        })
      }
    })
    vi.spyOn(CodexAppServerClient, 'spawn').mockResolvedValue({
      protocol: 'codex-app-server' as const,
      agentInfo: { name: 'codex', version: '1.0.0' },
      isClosed: vi.fn(() => false),
      stderrTail: vi.fn(() => ''),
      on: vi.fn(),
      off: vi.fn(),
      close: vi.fn(async () => undefined),
      createSession
    } as unknown as CodexAppServerClient)

    const mockWorktreeManager = {
      acquireWorktree: vi.fn(async () => ({
        worktreeId: 'wt-ephemeral-wm',
        repoRoot: '/tmp',
        worktreePath: '/tmp',
        branchName: 'tuff/wt-ephemeral-wm',
        created: true
      })),
      releaseWorktree: vi.fn(async () => undefined)
    } as unknown as GitWorktreeManager

    const host = new CliAgentRuntimeHost({
      sessionStore,
      sessionIdleTtlMs: 30,
      worktreeManager: mockWorktreeManager,
      onEvent: (event) => {
        emittedEvents.push(event)
      },
      collectGitStateDigest: async () => 'Branch: main\nStatus: (clean working tree)',
      resolveDriver: async () => ({
        kind: 'codex',
        protocol: 'codex-app-server',
        executablePath: '/mock/bin/codex',
        adapterName: 'codex'
      })
    })

    // 1) Standalone rolling 50-message history (no seq, no workspace) MUST NOT save a rolling index watermark!
    const rolling50 = Array.from({ length: 50 }, (_, idx) =>
      idx % 2 === 0
        ? { role: 'user' as const, text: `Standalone Q${idx}`, createdAt: idx + 1 }
        : {
            role: 'assistant' as const,
            text: `Standalone A${idx}`,
            createdAt: idx + 1,
            profileId: idx < 48 ? CODEX_CLI_PROFILE_ID : CLAUDE_CLI_PROFILE_ID
          }
    )
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'standalone-rolling-1',
          sessionId: 'conv-standalone-rolling',
          objective: 'Handle standalone rolling turn',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Handle standalone rolling turn', cwd: '/tmp' },
        history: rolling50
      })
    )
    expect(storedByKey.get('conv-standalone-rolling:codex')?.syncedThroughMessageSeq).toBeNull()

    // 2) Main workspace turn establishes native session codex-iso-2 at watermark 1.
    const makeWs = (u: number, a: number) => ({
      conversationId: 'conv-iso',
      turnId: `t-${u}`,
      projectId: null,
      history: [],
      turnUserSeq: u,
      turnAssistantSeq: a,
      assertAuthority: async () => undefined
    })
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'iso-main-1',
          sessionId: 'conv-iso',
          objective: 'Main turn 1',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Main turn 1', cwd: '/tmp' },
        history: []
      }),
      makeWs(0, 1)
    )
    expect(storedByKey.get('conv-iso:codex')?.nativeSessionId).toBe('codex-iso-2')
    expect(storedByKey.get('conv-iso:codex')?.syncedThroughMessageSeq).toBe(1)

    // 3) Disposable ephemeral worktree run on SAME conversationId with seq 4..5 MUST NOT advance or clobber codex-iso-2's watermark!
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'iso-ephemeral-1',
          sessionId: 'conv-iso',
          objective: 'Disposable check',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: {
          objective: 'Disposable check',
          cwd: '/tmp',
          metadata: { worktree: { enabled: true, cleanupOnComplete: true } }
        },
        history: []
      }),
      makeWs(4, 5)
    )
    expect(storedByKey.get('conv-iso:codex')?.nativeSessionId).toBe('codex-iso-2')
    expect(storedByKey.get('conv-iso:codex')?.syncedThroughMessageSeq).toBe(1)

    // Wait for idle TTL to evict codex-iso-2 so next turn resumes from DB + checks cached watermark by nativeSessionId.
    await new Promise((r) => setTimeout(r, 50))
    const historyAfterForeign = [
      { role: 'user' as const, text: 'Main turn 1', createdAt: 1, seq: 0 },
      {
        role: 'assistant' as const,
        text: 'Main reply 1',
        createdAt: 2,
        seq: 1,
        provider: CODEX_CLI_PROVIDER_ID,
        profileId: CODEX_CLI_PROFILE_ID
      },
      { role: 'user' as const, text: 'Claude interlude', createdAt: 3, seq: 2 },
      {
        role: 'assistant' as const,
        text: 'CLAUDE_INTERLUDE_MUST_NOT_BE_SKIPPED',
        createdAt: 4,
        seq: 3,
        provider: CLAUDE_CLI_PROVIDER_ID,
        profileId: CLAUDE_CLI_PROFILE_ID
      }
    ]
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'iso-main-2',
          sessionId: 'conv-iso',
          objective: 'Continue main',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Continue main', cwd: '/tmp' },
        history: historyAfterForeign
      }),
      makeWs(6, 7)
    )
    expect(prompts.at(-1)).toContain('[Tuff Delta Handoff')
    expect(prompts.at(-1)).toContain('CLAUDE_INTERLUDE_MUST_NOT_BE_SKIPPED')
    expect(storedByKey.get('conv-iso:codex')?.syncedThroughMessageSeq).toBe(7)

    // 4) Warm pooled session with 10 missed tool outcomes x ~310B (>3 KiB tool budget, <16 KiB total) rotates to Portable Handoff!
    const tenMissedTools = Array.from({ length: 10 }, (_, idx) => ({
      name: `tool_check_${idx + 1}`,
      status: 'done',
      summary: `Tool outcome #${idx + 1} ${'R'.repeat(290)}`
    }))
    const historyWithToolOverflow = [
      ...historyAfterForeign,
      { role: 'user' as const, text: 'Continue main', createdAt: 5, seq: 6 },
      {
        role: 'assistant' as const,
        text: 'Codex done',
        createdAt: 6,
        seq: 7,
        provider: CODEX_CLI_PROVIDER_ID,
        profileId: CODEX_CLI_PROFILE_ID
      },
      { role: 'user' as const, text: 'Run 10 checks on Claude', createdAt: 7, seq: 8 },
      {
        role: 'assistant' as const,
        text: 'Claude ran 10 tools.',
        createdAt: 8,
        seq: 9,
        provider: CLAUDE_CLI_PROVIDER_ID,
        profileId: CLAUDE_CLI_PROFILE_ID,
        toolSummaries: tenMissedTools
      }
    ]
    const sessionsBeforeToolOverflow = createSession.mock.calls.length
    await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'iso-tool-overflow',
          sessionId: 'conv-iso',
          objective: 'Review 10 tool checks',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Review 10 tool checks', cwd: '/tmp' },
        history: historyWithToolOverflow
      }),
      makeWs(10, 11)
    )
    expect(createSession.mock.calls.length).toBe(sessionsBeforeToolOverflow + 1)
    expect(createSession.mock.calls.at(-1)?.[0]).not.toHaveProperty('resumeSessionId')
    expect(prompts.at(-1)).toContain('[Tuff Portable Handoff')
    const toolOverflowEvent = emittedEvents.find(
      (e) => e.runId === 'iso-tool-overflow' && e.type === 'provider_handoff'
    )
    expect(toolOverflowEvent?.payload).toMatchObject({
      mode: 'portable',
      promotedFromDeltaOverflow: true
    })

    // 5) Idle TTL eviction during async watermark lookup falls through cleanly instead of reusing evicted pooled entry!
    // Clear in-memory watermark on the live pooled entry (simulating missing in-memory seq) so execute awaits sessionStore.getForConversation.
    const internalPooled = host as unknown as {
      pooledSessions: Map<string, { syncedThroughMessageSeq?: number }>
      syncedWatermarkByKey: Map<string, unknown>
    }
    const liveEntry = internalPooled.pooledSessions.get('conv-iso:codex')
    if (liveEntry) liveEntry.syncedThroughMessageSeq = undefined
    internalPooled.syncedWatermarkByKey.clear()
    delayWatermarkLookupOnce = true

    const resAfterEvictRace = await host.execute(
      createPayload(CODEX_CLI_PROFILE_ID, {
        run: {
          id: 'iso-evict-race',
          sessionId: 'conv-iso',
          objective: 'Run across idle eviction race',
          cwd: '/tmp'
        } as PiRuntimeStartPayload['run'],
        request: { objective: 'Run across idle eviction race', cwd: '/tmp' },
        history: historyWithToolOverflow
      }),
      makeWs(12, 13)
    )
    expect(resAfterEvictRace.output).toMatch(/^ok:codex-iso-/)
    expect(closedSessionIds.length).toBeGreaterThan(0)

    await host.stop()
  })
})
