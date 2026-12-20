import type { Client } from '@libsql/client'
import type { MainDatabase } from '../../db/db-write'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aiAgentProfiles, conversations } from '../../db/schema'
import * as schema from '../../db/schema'
import { upsertConversationExternalCliSession } from '../local-ai-cli/session-store'
import { getConversation } from './conversation-store'
import { resolveProductionExternalCliMetadata } from './index'
import { buildExternalCliExecutionMetadata, ConversationWorkspaceRunner } from './workspace-runner'

const testDir = dirname(fileURLToPath(import.meta.url))
const migrationsFolder = resolve(testDir, '../../../../resources/db/migrations')

const mocks = vi.hoisted(() => ({
  gatewayMode: 'review' as 'review' | 'full',
  executeWorkspace: vi.fn(
    async (_request: unknown, workspace: { onRunResult?: (r: unknown) => Promise<void> }) => {
      await workspace?.onRunResult?.({
        id: 'run-meta-1',
        status: 'completed',
        output: 'ok',
        updatedAt: Date.now()
      })
    }
  )
}))

let db: MainDatabase
let client: Client
let tempDir: string
let workspaceRoot: string

vi.mock('../database', () => ({ databaseModule: { getDb: () => db, getClient: () => client } }))
vi.mock('../../db/db-write', () => ({
  scheduleDbWrite: (_name: string, task: () => Promise<unknown>) => task()
}))
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    isReady: () => true,
    getPath: () => tempDir,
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
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../tool-gateway', () => ({
  toolGatewayModule: {
    getGatewayState: () => ({ enabled: true, mode: mocks.gatewayMode, ready: true, tools: [] }),
    requestConfirmation: vi.fn(async () => ({ approved: false, remember: false }))
  }
}))
vi.mock('../ai/ai-cli-orchestrator', () => ({
  aiCliOrchestrator: {
    executeWorkspace: mocks.executeWorkspace,
    getExternalCliState: vi.fn(() => null),
    subscribeExternalCliState: vi.fn(() => () => undefined),
    syncRunSteers: vi.fn(() => false),
    cancel: vi.fn(() => false),
    cancelPersistedRun: vi.fn(async () => undefined)
  }
}))
vi.mock('../ai/intelligence-config', () => ({ ensureIntelligenceConfigLoaded: () => {} }))
vi.mock('../ai/intelligence-provider-model-options', () => ({
  getProviderModelOptions: () => []
}))
vi.mock('../ai/home-conversation-injection', () => ({
  applyHomeConversationInjection: async (payload: unknown) => payload
}))
vi.mock('../ai/agents', () => ({
  toolRegistry: { getTool: vi.fn() }
}))
vi.mock('../ai/intelligence-sdk', () => ({
  tuffIntelligence: { stream: vi.fn() }
}))
vi.mock('../local-ai-cli/workspace-root', () => ({
  resolveConversationWorkspaceRoot: async () => workspaceRoot,
  peekConversationWorkspaceRoot: async () => workspaceRoot
}))

describe('buildExternalCliExecutionMetadata (fail-closed defaults & monotonic ceiling)', () => {
  it('defaults fail-closed with undefined metadata when no opt-ins are present', () => {
    expect(
      buildExternalCliExecutionMetadata({
        kind: 'claude',
        settings: { mode: 'agent', profileId: 'profile:cli:claude' },
        gatewayMode: 'review',
        profilePermissionMode: 'manual'
      })
    ).toBeUndefined()

    // Non-boolean truthy strings must NEVER opt in to bridgeTuffMcp.
    expect(
      buildExternalCliExecutionMetadata({
        kind: 'codex',
        settings: { bridgeTuffMcp: 'true', worktree: false },
        gatewayMode: 'full',
        profilePermissionMode: 'auto'
      })
    ).toBeUndefined()
  })

  it('wires opt-in bridgeTuffMcp and worktree cleanly from settings or host override', () => {
    expect(
      buildExternalCliExecutionMetadata({
        kind: 'codex',
        settings: {
          externalCli: {
            bridgeTuffMcp: true,
            worktree: { enabled: true, baseRef: 'origin/master', branchPrefix: 'tuff/cli' }
          }
        },
        gatewayMode: 'review',
        profilePermissionMode: 'manual'
      })
    ).toEqual({
      bridgeTuffMcp: true,
      worktree: { enabled: true, baseRef: 'origin/master', branchPrefix: 'tuff/cli' }
    })

    // Host override false suppresses settings opt-in.
    expect(
      buildExternalCliExecutionMetadata({
        kind: 'codex',
        settings: { bridgeTuffMcp: true, worktree: true },
        override: { bridgeTuffMcp: false, worktree: false },
        gatewayMode: 'review',
        profilePermissionMode: 'manual'
      })
    ).toBeUndefined()
  })

  it('validates claudePermissionMode, rejects bypassPermissions, and never widens past review/manual ceiling', () => {
    // Rejects bypassPermissions even in full/auto mode.
    expect(
      buildExternalCliExecutionMetadata({
        kind: 'claude',
        settings: { claudePermissionMode: 'bypassPermissions' },
        gatewayMode: 'full',
        profilePermissionMode: 'auto'
      })
    ).toBeUndefined()

    // Under review gateway or manual profile, plan & manual pass; wider modes clamp down to manual.
    expect(
      buildExternalCliExecutionMetadata({
        kind: 'claude',
        settings: { claudePermissionMode: 'plan' },
        gatewayMode: 'review',
        profilePermissionMode: 'manual'
      })
    ).toEqual({ claudePermissionMode: 'plan' })

    for (const wider of ['acceptEdits', 'dontAsk', 'auto'] as const) {
      expect(
        buildExternalCliExecutionMetadata({
          kind: 'claude',
          settings: { claudePermissionMode: wider },
          gatewayMode: 'review',
          profilePermissionMode: 'auto'
        })
      ).toEqual({ claudePermissionMode: 'manual' })

      expect(
        buildExternalCliExecutionMetadata({
          kind: 'claude',
          settings: { claudePermissionMode: wider },
          gatewayMode: 'full',
          profilePermissionMode: 'manual'
        })
      ).toEqual({ claudePermissionMode: 'manual' })
    }

    // Under full gateway + auto profile, valid wider modes pass through.
    expect(
      buildExternalCliExecutionMetadata({
        kind: 'claude',
        settings: { claudePermissionMode: 'acceptEdits' },
        gatewayMode: 'full',
        profilePermissionMode: 'auto'
      })
    ).toEqual({ claudePermissionMode: 'acceptEdits' })

    // Non-claude external CLIs never receive claudePermissionMode.
    expect(
      buildExternalCliExecutionMetadata({
        kind: 'codex',
        settings: { claudePermissionMode: 'plan' },
        gatewayMode: 'full',
        profilePermissionMode: 'auto'
      })
    ).toBeUndefined()
  })
})

describe('ConversationWorkspaceRunner external CLI metadata & composite session projection', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mocks.gatewayMode = 'review'
    tempDir = await mkdtemp(join(tmpdir(), 'workspace-runner-ext-meta-'))
    workspaceRoot = await realpath(tempDir)
    client = createClient({ url: `file:${join(tempDir, 'test.db')}` })
    db = drizzle(client, { schema })
    await migrate(db, { migrationsFolder })
    const now = Date.now()
    await db.insert(aiAgentProfiles).values({
      id: 'profile:cli:claude',
      name: 'Claude Code',
      description: 'Claude CLI',
      runtimeProvider: 'pi-core',
      enabled: true,
      systemPrompt: null,
      modelPreference: JSON.stringify(['claude-cli']),
      allowedToolIds: '[]',
      enabledSkillIds: '[]',
      permissionPolicy: JSON.stringify({ mode: 'manual', allowedPermissions: [] }),
      timeoutMs: 600_000,
      createdAt: now,
      updatedAt: now
    })
    await db.insert(conversations).values({
      id: 'conv-ext-meta-1',
      title: 'Test',
      createdAt: now,
      updatedAt: now
    })
  })

  afterEach(async () => {
    client.close()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('forwards validated external CLI metadata into executeWorkspace and projects per-provider persisted nativeSessionId', async () => {
    await upsertConversationExternalCliSession({
      conversationId: 'conv-ext-meta-1',
      provider: 'claude',
      projectRoot: workspaceRoot,
      nativeSessionId: 'claude-native-1'
    })
    await upsertConversationExternalCliSession({
      conversationId: 'conv-ext-meta-1',
      provider: 'codex',
      projectRoot: workspaceRoot,
      nativeSessionId: 'codex-native-1'
    })

    const runner = new ConversationWorkspaceRunner({
      onChanged: () => undefined,
      onMessageUpdate: () => undefined,
      resolveExternalCliMetadata: () => ({
        bridgeTuffMcp: true,
        worktree: { enabled: true, baseRef: 'HEAD' },
        claudePermissionMode: 'auto' // must clamp to manual because gateway=review & profile=manual
      })
    })

    await runner.service.configure('conv-ext-meta-1', {
      mode: 'agent',
      profileId: 'profile:cli:claude'
    })

    const stateBefore = await runner.service.get('conv-ext-meta-1')
    expect(stateBefore?.externalCli?.kind).toBe('claude')
    expect(stateBefore?.externalCli?.nativeSessionId).toBe('claude-native-1')

    await runner.submit({
      conversationId: 'conv-ext-meta-1',
      id: 'req-meta-1',
      text: 'Run Claude with metadata',
      settings: {
        mode: 'agent',
        profileId: 'profile:cli:claude'
      }
    })

    for (let i = 0; i < 40 && mocks.executeWorkspace.mock.calls.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }

    expect(mocks.executeWorkspace).toHaveBeenCalledTimes(1)
    expect(mocks.executeWorkspace.mock.calls[0]?.[0]).toMatchObject({
      profileId: 'profile:cli:claude',
      sessionId: 'conv-ext-meta-1',
      metadata: {
        bridgeTuffMcp: true,
        worktree: { enabled: true, baseRef: 'HEAD' },
        claudePermissionMode: 'manual'
      }
    })
    await runner.close()
  })

  it('resolveProductionExternalCliMetadata respects host defaults, conversation opt-outs, and orchestration ceilings', async () => {
    // 1. Default fail-closed returns null when neither host defaults nor ceiling restrict/opt in
    expect(
      await resolveProductionExternalCliMetadata(
        {
          conversationId: 'conv-prod-1',
          projectId: null,
          profileId: 'profile:cli:codex',
          kind: 'codex',
          settings: {}
        },
        {
          getAppSetting: () => ({}),
          getSessionPermissionCeiling: async () => null
        }
      )
    ).toBeNull()

    // 2. Host defaults apply when conversation has no explicit setting, but explicit opt-out wins
    expect(
      await resolveProductionExternalCliMetadata(
        {
          conversationId: 'conv-prod-2',
          projectId: null,
          profileId: 'profile:cli:codex',
          kind: 'codex',
          settings: {}
        },
        {
          getAppSetting: () => ({ externalCli: { bridgeTuffMcp: true, permissionMode: 'full' } }),
          getSessionPermissionCeiling: async () => null
        }
      )
    ).toEqual({ bridgeTuffMcp: true, permissionMode: 'full' })

    expect(
      await resolveProductionExternalCliMetadata(
        {
          conversationId: 'conv-prod-3',
          projectId: null,
          profileId: 'profile:cli:codex',
          kind: 'codex',
          settings: { bridgeTuffMcp: false }
        },
        {
          getAppSetting: () => ({ externalCli: { bridgeTuffMcp: true } }),
          getSessionPermissionCeiling: async () => null
        }
      )
    ).toBeNull()

    // 3. Managed orchestration session with read-only ceiling forces read-only (and Claude plan)
    const roOverride = await resolveProductionExternalCliMetadata(
      {
        conversationId: 'conv-prod-ro',
        projectId: null,
        profileId: 'profile:cli:claude',
        kind: 'claude',
        settings: { claudePermissionMode: 'auto' }
      },
      {
        getAppSetting: () => ({}),
        getSessionPermissionCeiling: async () => 'read-only' as const
      }
    )
    expect(roOverride).toEqual({ permissionMode: 'read-only', claudePermissionMode: 'plan' })

    // 4. buildExternalCliExecutionMetadata monotonically clamps permissionMode too
    expect(
      buildExternalCliExecutionMetadata({
        kind: 'codex',
        settings: { permissionMode: 'full' },
        gatewayMode: 'review',
        profilePermissionMode: 'manual'
      })
    ).toEqual({ permissionMode: 'review' })
    expect(
      buildExternalCliExecutionMetadata({
        kind: 'codex',
        settings: { permissionMode: 'full' },
        override: { permissionMode: 'read-only' },
        gatewayMode: 'full',
        profilePermissionMode: 'auto'
      })
    ).toEqual({ permissionMode: 'read-only' })

    // 5. sessionCeiling='review' acts as a monotonic ceiling: clamps host 'full' down to 'review'
    //    AND preserves explicit narrower 'read-only' without widening it.
    expect(
      await resolveProductionExternalCliMetadata(
        {
          conversationId: 'conv-prod-review-clamp',
          projectId: null,
          profileId: 'profile:cli:codex',
          kind: 'codex',
          settings: {}
        },
        {
          getAppSetting: () => ({ externalCli: { permissionMode: 'full' } }),
          getSessionPermissionCeiling: async () => 'review' as const
        }
      )
    ).toEqual({ permissionMode: 'review' })
    expect(
      await resolveProductionExternalCliMetadata(
        {
          conversationId: 'conv-prod-review-keep-ro',
          projectId: null,
          profileId: 'profile:cli:codex',
          kind: 'codex',
          settings: { permissionMode: 'read-only' }
        },
        {
          getAppSetting: () => ({ externalCli: { permissionMode: 'full' } }),
          getSessionPermissionCeiling: async () => 'review' as const
        }
      )
    ).toEqual({ permissionMode: 'read-only' })
  })

  it('accepts top-level and nested externalCli opt-outs through strict workspace configure and submit validation', async () => {
    const runner = new ConversationWorkspaceRunner({
      onChanged: () => undefined,
      onMessageUpdate: () => undefined,
      resolveExternalCliMetadata: (context) =>
        resolveProductionExternalCliMetadata(context, {
          getAppSetting: () => ({ externalCli: { bridgeTuffMcp: true } }),
          getSessionPermissionCeiling: async () => null
        })
    })

    // Top-level bridgeTuffMcp: false passes strict schema validation and overrides host default true.
    await runner.service.configure('conv-ext-meta-1', {
      mode: 'agent',
      profileId: 'profile:cli:claude',
      bridgeTuffMcp: false
    })
    await runner.submit({
      conversationId: 'conv-ext-meta-1',
      id: 'req-optout-top',
      text: 'Top-level opt-out',
      settings: {
        mode: 'agent',
        profileId: 'profile:cli:claude',
        bridgeTuffMcp: false
      }
    })
    for (let i = 0; i < 40 && mocks.executeWorkspace.mock.calls.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(mocks.executeWorkspace).toHaveBeenCalledTimes(1)
    expect(
      (mocks.executeWorkspace.mock.calls[0]?.[0] as { metadata?: unknown } | undefined)?.metadata
    ).toBeUndefined()

    // Nested externalCli.bridgeTuffMcp: false also passes strict validation and disables bridging.
    await runner.service.configure('conv-ext-meta-1', {
      mode: 'agent',
      profileId: 'profile:cli:claude',
      externalCli: { bridgeTuffMcp: false, permissionMode: 'read-only' }
    })
    await runner.submit({
      conversationId: 'conv-ext-meta-1',
      id: 'req-optout-nested',
      text: 'Nested opt-out',
      settings: {
        mode: 'agent',
        profileId: 'profile:cli:claude',
        externalCli: { bridgeTuffMcp: false, permissionMode: 'read-only' }
      }
    })
    for (let i = 0; i < 40 && mocks.executeWorkspace.mock.calls.length < 2; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(mocks.executeWorkspace).toHaveBeenCalledTimes(2)
    expect(
      (mocks.executeWorkspace.mock.calls[1]?.[0] as { metadata?: unknown } | undefined)?.metadata
    ).toEqual({
      permissionMode: 'read-only'
    })

    // Unknown or unsafe fields remain rejected by strict schema validation.
    await expect(
      runner.service.configure('conv-ext-meta-1', {
        mode: 'agent',
        profileId: 'profile:cli:claude',
        claudePermissionMode: 'bypassPermissions' as never
      })
    ).rejects.toThrow()

    await runner.close()
  })

  it('enriches handoff history with seq/provenance/toolSummaries and persists timeline cliSwitch + providerHandoff markers across switches', async () => {
    const now = Date.now()
    await db.insert(aiAgentProfiles).values({
      id: 'profile:cli:codex',
      name: 'Codex',
      description: 'Codex CLI',
      runtimeProvider: 'pi-core',
      enabled: true,
      systemPrompt: null,
      modelPreference: JSON.stringify(['codex-cli']),
      allowedToolIds: '[]',
      enabledSkillIds: '[]',
      permissionPolicy: JSON.stringify({ mode: 'manual', allowedPermissions: [] }),
      timeoutMs: 600_000,
      createdAt: now,
      updatedAt: now
    })
    const capturedWorkspaces: Array<Record<string, unknown>> = []
    const turnSettled = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    mocks.executeWorkspace.mockImplementation(
      async (
        _request: unknown,
        workspace: {
          onEvent?: (event: {
            runId: string
            type: string
            level: string
            payload?: Record<string, unknown>
          }) => Promise<void>
          onRunResult?: (r: unknown) => Promise<void>
        }
      ) => {
        capturedWorkspaces.push(workspace as unknown as Record<string, unknown>)
        const turnIndex = capturedWorkspaces.length
        if (turnIndex === 1) {
          await workspace.onEvent?.({
            runId: 'run-switch-1',
            type: 'reasoning',
            level: 'info',
            payload: { delta: 'private chain of thought must not leak into toolSummaries' }
          })
          await workspace.onEvent?.({
            runId: 'run-switch-1',
            type: 'tool_execution_start',
            level: 'info',
            payload: { toolCallId: 'tc-1', toolName: 'file.write', args: { path: 'src/a.ts' } }
          })
          await workspace.onEvent?.({
            runId: 'run-switch-1',
            type: 'tool_execution_end',
            level: 'info',
            payload: { toolCallId: 'tc-1', toolName: 'file.write', result: 'Wrote src/a.ts' }
          })
          await workspace.onEvent?.({
            runId: 'run-switch-1',
            type: 'text',
            level: 'info',
            payload: { delta: 'Done on Claude.' }
          })
          await workspace.onRunResult?.({
            id: 'run-switch-1',
            status: 'completed',
            output: 'Done on Claude.',
            updatedAt: Date.now()
          })
          turnSettled[0]!.resolve()
          return
        }

        await workspace.onEvent?.({
          runId: 'run-switch-2',
          type: 'provider_handoff',
          level: 'info',
          payload: {
            mode: 'portable',
            fromLabel: 'Claude Code',
            toLabel: 'Codex',
            fromProfileId: 'profile:cli:claude',
            toProfileId: 'profile:cli:codex',
            fromProvider: 'claude-cli',
            toProvider: 'codex-cli',
            toKind: 'codex',
            syncedThroughSeq: 1,
            unsyncedCount: 2,
            at: 1787702400001
          }
        })
        await workspace.onEvent?.({
          runId: 'run-switch-2',
          type: 'text',
          level: 'info',
          payload: { delta: 'Continued on Codex.' }
        })
        await workspace.onRunResult?.({
          id: 'run-switch-2',
          status: 'completed',
          output: 'Continued on Codex.',
          updatedAt: Date.now()
        })
        turnSettled[1]!.resolve()
      }
    )

    const runner = new ConversationWorkspaceRunner({
      onChanged: () => undefined,
      onMessageUpdate: () => undefined
    })

    // Turn 1 on Claude Code
    await runner.service.configure('conv-ext-meta-1', {
      mode: 'agent',
      profileId: 'profile:cli:claude'
    })
    await runner.submit({
      conversationId: 'conv-ext-meta-1',
      id: 'req-switch-1',
      text: 'Scaffold src/a.ts',
      settings: { mode: 'agent', profileId: 'profile:cli:claude' }
    })
    await turnSettled[0]!.promise

    // Turn 2 switches to Codex
    await runner.service.configure('conv-ext-meta-1', {
      mode: 'agent',
      profileId: 'profile:cli:codex'
    })
    await runner.submit({
      conversationId: 'conv-ext-meta-1',
      id: 'req-switch-2',
      text: 'Add tests for src/a.ts',
      settings: { mode: 'agent', profileId: 'profile:cli:codex' }
    })
    await turnSettled[1]!.promise

    expect(capturedWorkspaces).toHaveLength(2)
    const ws2 = capturedWorkspaces[1]!
    expect(ws2.turnUserSeq).toBe(2)
    expect(ws2.turnAssistantSeq).toBe(3)
    expect(ws2.previousTurnMeta).toMatchObject({ profileId: 'profile:cli:claude' })

    const history = ws2.history as Array<{
      role: string
      seq?: number
      profileId?: string
      toolSummaries?: Array<{ name: string; status?: string; summary?: string }>
    }>
    expect(history).toHaveLength(2)
    expect(history[0]).toMatchObject({ role: 'user', seq: 0 })
    expect(history[1]).toMatchObject({
      role: 'assistant',
      seq: 1,
      profileId: 'profile:cli:claude'
    })
    expect(history[1]?.toolSummaries).toEqual([
      expect.objectContaining({ name: 'file.write', status: 'done', summary: 'Wrote src/a.ts' })
    ])
    expect(JSON.stringify(history[1]?.toolSummaries)).not.toContain('private chain of thought')

    const saved = await getConversation('conv-ext-meta-1')
    const codexAssistant = saved?.messages.find((m) => m.seq === 3)
    expect(codexAssistant?.meta?.providerHandoff).toMatchObject({
      fromLabel: 'Claude Code',
      toLabel: 'Codex',
      mode: 'portable',
      summary: 'Switched from Claude Code -> Codex',
      syncedThroughSeq: 1,
      unsyncedCount: 2
    })
    expect(codexAssistant?.meta?.cliSwitch).toMatchObject({
      from: 'Claude Code',
      to: 'Codex',
      fromKind: 'claude',
      toKind: 'codex',
      mode: 'portable'
    })

    await runner.close()
  })

  it('preserves fromModel/toModel on switch, avoids false Switched-from-X->X on same-CLI cold recovery, and preserves >320B tool summaries for redact-before-truncate', async () => {
    const now = Date.now()
    await db.insert(aiAgentProfiles).values({
      id: 'profile:cli:codex',
      name: 'Codex',
      description: 'Codex CLI',
      runtimeProvider: 'pi-core',
      enabled: true,
      systemPrompt: null,
      modelPreference: JSON.stringify(['codex-cli']),
      allowedToolIds: '[]',
      enabledSkillIds: '[]',
      permissionPolicy: JSON.stringify({ mode: 'manual', allowedPermissions: [] }),
      timeoutMs: 600_000,
      createdAt: now,
      updatedAt: now
    })

    const capturedWorkspaces: Array<Record<string, unknown>> = []
    const turnSettled = [
      Promise.withResolvers<void>(),
      Promise.withResolvers<void>(),
      Promise.withResolvers<void>()
    ]
    const dynamicTokenAcross320 = 'tuff_dyn_token_across_320_boundary_ABCDEF123456'
    const longToolOutput = `${'P'.repeat(305)}${dynamicTokenAcross320} trailing`

    mocks.executeWorkspace.mockImplementation(
      async (
        _request: unknown,
        workspace: {
          onEvent?: (event: {
            runId: string
            type: string
            level: string
            payload?: Record<string, unknown>
          }) => Promise<void>
          onRunResult?: (r: unknown) => Promise<void>
        }
      ) => {
        capturedWorkspaces.push(workspace as unknown as Record<string, unknown>)
        const idx = capturedWorkspaces.length
        if (idx === 1) {
          await workspace.onEvent?.({
            runId: 'run-rec-1',
            type: 'tool_execution_start',
            level: 'info',
            payload: { toolCallId: 'tc-long', toolName: 'system.exec', args: { cmd: 'env' } }
          })
          await workspace.onEvent?.({
            runId: 'run-rec-1',
            type: 'tool_execution_end',
            level: 'info',
            payload: { toolCallId: 'tc-long', toolName: 'system.exec', result: longToolOutput }
          })
          await workspace.onEvent?.({
            runId: 'run-rec-1',
            type: 'text',
            level: 'info',
            payload: { delta: 'Turn 1 Claude' }
          })
          await workspace.onRunResult?.({
            id: 'run-rec-1',
            status: 'completed',
            output: 'Turn 1 Claude',
            updatedAt: Date.now()
          })
          turnSettled[0]!.resolve()
          return
        }
        if (idx === 2) {
          // Same-CLI cold recovery on Claude -> must NOT emit cliSwitch or "Switched from Claude Code -> Claude Code".
          await workspace.onEvent?.({
            runId: 'run-rec-2',
            type: 'provider_handoff',
            level: 'info',
            payload: {
              mode: 'portable',
              fromLabel: 'Claude Code',
              toLabel: 'Claude Code',
              fromProfileId: 'profile:cli:claude',
              toProfileId: 'profile:cli:claude',
              fromProvider: 'claude-cli',
              toProvider: 'claude-cli',
              toKind: 'claude',
              isSameRuntimeRecovery: true,
              at: 1787702400010
            }
          })
          await workspace.onEvent?.({
            runId: 'run-rec-2',
            type: 'text',
            level: 'info',
            payload: { delta: 'Turn 2 Claude recovered' }
          })
          await workspace.onRunResult?.({
            id: 'run-rec-2',
            status: 'completed',
            output: 'Turn 2 Claude recovered',
            updatedAt: Date.now()
          })
          turnSettled[1]!.resolve()
          return
        }
        // Turn 3: real switch Claude -> Codex where provider_handoff omits fromModel/toModel -> preserved from pending defaults!
        await workspace.onEvent?.({
          runId: 'run-rec-3',
          type: 'provider_handoff',
          level: 'info',
          payload: {
            mode: 'portable',
            fromLabel: 'Claude Code',
            toLabel: 'Codex',
            fromProfileId: 'profile:cli:claude',
            toProfileId: 'profile:cli:codex',
            fromProvider: 'claude-cli',
            toProvider: 'codex-cli',
            toKind: 'codex',
            at: 1787702400020
          }
        })
        await workspace.onEvent?.({
          runId: 'run-rec-3',
          type: 'text',
          level: 'info',
          payload: { delta: 'Turn 3 Codex' }
        })
        await workspace.onRunResult?.({
          id: 'run-rec-3',
          status: 'completed',
          output: 'Turn 3 Codex',
          updatedAt: Date.now()
        })
        turnSettled[2]!.resolve()
      }
    )

    const runner = new ConversationWorkspaceRunner({
      onChanged: () => undefined,
      onMessageUpdate: () => undefined
    })

    await runner.service.configure('conv-ext-meta-1', {
      mode: 'agent',
      profileId: 'profile:cli:claude',
      model: 'claude-sonnet-4-5'
    })
    await runner.submit({
      conversationId: 'conv-ext-meta-1',
      id: 'req-rec-1',
      text: 'Step 1',
      settings: { mode: 'agent', profileId: 'profile:cli:claude', model: 'claude-sonnet-4-5' }
    })
    await turnSettled[0]!.promise

    // Turn 2: same-CLI recovery
    await runner.submit({
      conversationId: 'conv-ext-meta-1',
      id: 'req-rec-2',
      text: 'Step 2',
      settings: { mode: 'agent', profileId: 'profile:cli:claude', model: 'claude-sonnet-4-5' }
    })
    await turnSettled[1]!.promise

    // Tool summary in Turn 2 history kept complete dynamic token past byte 320 so portable-handoff can redact before truncating.
    const t2History = capturedWorkspaces[1]!.history as Array<{
      role: string
      toolSummaries?: Array<{ summary?: string }>
    }>
    expect(t2History[1]?.toolSummaries?.[0]?.summary).toContain(dynamicTokenAcross320)

    const afterT2 = await getConversation('conv-ext-meta-1')
    const recoveredMsg = afterT2?.messages.find((m) => m.seq === 3)
    expect(recoveredMsg?.meta?.providerHandoff).toMatchObject({
      kind: 'cli_recovery',
      summary: 'Resumed Claude Code context',
      mode: 'portable'
    })
    expect(recoveredMsg?.meta?.cliSwitch).toBeUndefined()

    // Turn 3: cross-CLI switch preserving fromModel & toModel
    await runner.service.configure('conv-ext-meta-1', {
      mode: 'agent',
      profileId: 'profile:cli:codex',
      model: 'gpt-5.4'
    })
    await runner.submit({
      conversationId: 'conv-ext-meta-1',
      id: 'req-rec-3',
      text: 'Step 3',
      settings: { mode: 'agent', profileId: 'profile:cli:codex', model: 'gpt-5.4' }
    })
    await turnSettled[2]!.promise

    const afterT3 = await getConversation('conv-ext-meta-1')
    const switchedMsg = afterT3?.messages.find((m) => m.seq === 5)
    expect(switchedMsg?.meta?.providerHandoff).toMatchObject({
      kind: 'cli_switch',
      summary: 'Switched from Claude Code -> Codex',
      fromModel: 'claude-sonnet-4-5',
      toModel: 'gpt-5.4'
    })
    expect(switchedMsg?.meta?.cliSwitch).toMatchObject({
      from: 'Claude Code',
      to: 'Codex'
    })

    await runner.close()
  })

  it('reports live queued turns via hasQueuedSessionInput for orchestrated waitSession visibility', async () => {
    const releaseFirstTurn = Promise.withResolvers<void>()
    let turnCount = 0
    mocks.executeWorkspace.mockImplementation(
      async (_request: unknown, workspace: { onRunResult?: (r: unknown) => Promise<void> }) => {
        turnCount += 1
        if (turnCount === 1) {
          await releaseFirstTurn.promise
        }
        await workspace.onRunResult?.({
          id: `run-q-${turnCount}`,
          status: 'completed',
          output: `ok-${turnCount}`,
          updatedAt: Date.now()
        })
      }
    )

    const runner = new ConversationWorkspaceRunner({
      onChanged: () => undefined,
      onMessageUpdate: () => undefined
    })

    expect(await runner.hasQueuedSessionInput('conv-ext-meta-1')).toBe(false)

    await runner.service.configure('conv-ext-meta-1', {
      mode: 'agent',
      profileId: 'profile:cli:claude'
    })
    await runner.submit({
      conversationId: 'conv-ext-meta-1',
      id: 'req-q-1',
      text: 'Active first turn',
      settings: { mode: 'agent', profileId: 'profile:cli:claude' }
    })
    // Wait until turn 1 is active inside executeWorkspace, then submit a queued follow-up.
    for (let i = 0; i < 40 && turnCount < 1; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(turnCount).toBe(1)

    await runner.submit({
      conversationId: 'conv-ext-meta-1',
      id: 'req-q-2',
      text: 'Queued follow-up turn',
      settings: { mode: 'agent', profileId: 'profile:cli:claude' }
    })
    expect(await runner.hasQueuedSessionInput('conv-ext-meta-1')).toBe(true)

    releaseFirstTurn.resolve()
    for (
      let i = 0;
      i < 60 && (turnCount < 2 || (await runner.hasQueuedSessionInput('conv-ext-meta-1')));
      i += 1
    ) {
      await new Promise((r) => setTimeout(r, 15))
    }
    expect(turnCount).toBe(2)
    expect(await runner.hasQueuedSessionInput('conv-ext-meta-1')).toBe(false)

    await runner.close()
  })

  it('does not stamp mode: portable on a failed external CLI switch when executeWorkspace fails before emitting provider_handoff', async () => {
    const now = Date.now()
    await db.insert(aiAgentProfiles).values({
      id: 'profile:cli:codex',
      name: 'Codex',
      description: 'Codex CLI',
      runtimeProvider: 'pi-core',
      enabled: true,
      systemPrompt: null,
      modelPreference: JSON.stringify(['codex-cli']),
      allowedToolIds: '[]',
      enabledSkillIds: '[]',
      permissionPolicy: JSON.stringify({ mode: 'manual', allowedPermissions: [] }),
      timeoutMs: 600_000,
      createdAt: now,
      updatedAt: now
    })

    const turnSettled = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    let callCount = 0
    mocks.executeWorkspace.mockImplementation(
      async (
        _request: unknown,
        workspace: {
          onEvent?: (event: {
            runId: string
            type: string
            level: string
            payload?: Record<string, unknown>
          }) => Promise<void>
          onRunResult?: (r: unknown, detail?: string) => Promise<void>
        }
      ) => {
        callCount += 1
        if (callCount === 1) {
          await workspace.onEvent?.({
            runId: 'run-fail-switch-1',
            type: 'text',
            level: 'info',
            payload: { delta: 'Completed on Claude.' }
          })
          await workspace.onRunResult?.({
            id: 'run-fail-switch-1',
            status: 'completed',
            output: 'Completed on Claude.',
            updatedAt: Date.now()
          })
          turnSettled[0]!.resolve()
          return
        }
        // Destination Codex CLI is unavailable and fails before ever emitting provider_handoff.
        await workspace.onRunResult?.(
          {
            id: 'run-fail-switch-2',
            status: 'failed',
            error: 'AI_RUN_FAILED',
            updatedAt: Date.now()
          },
          'Codex CLI binary is not installed'
        )
        turnSettled[1]!.resolve()
      }
    )

    const runner = new ConversationWorkspaceRunner({
      onChanged: () => undefined,
      onMessageUpdate: () => undefined
    })

    await runner.service.configure('conv-ext-meta-1', {
      mode: 'agent',
      profileId: 'profile:cli:claude'
    })
    await runner.submit({
      conversationId: 'conv-ext-meta-1',
      id: 'req-fail-switch-1',
      text: 'Initial work',
      settings: { mode: 'agent', profileId: 'profile:cli:claude' }
    })
    await turnSettled[0]!.promise

    await runner.service.configure('conv-ext-meta-1', {
      mode: 'agent',
      profileId: 'profile:cli:codex'
    })
    await runner.submit({
      conversationId: 'conv-ext-meta-1',
      id: 'req-fail-switch-2',
      text: 'Switch to missing Codex',
      settings: { mode: 'agent', profileId: 'profile:cli:codex' }
    })
    await turnSettled[1]!.promise

    const saved = await getConversation('conv-ext-meta-1')
    const failedCodexMsg = saved?.messages.find((m) => m.seq === 3)
    expect(failedCodexMsg?.status).toBe('failed')
    expect(failedCodexMsg?.meta?.providerHandoff).toBeUndefined()
    expect(failedCodexMsg?.meta?.cliSwitch).toBeUndefined()

    await runner.close()
  })
})
