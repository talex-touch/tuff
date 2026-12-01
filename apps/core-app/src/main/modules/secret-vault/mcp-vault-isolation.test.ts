import type { McpCallOutcome } from '../mcp-host/mcp-host-protocol'
import { describe, expect, it, vi } from 'vitest'
import { SecretVaultError, SecretVaultErrorCode } from './types'

const mocks = vi.hoisted(() => ({
  requestConfirmation: vi.fn(async () => ({ approved: true, remember: false })),
  vaultEnabled: true,
  vaultRun: vi.fn(async () => {
    throw new SecretVaultError(SecretVaultErrorCode.UserDenied, 'User denied Vault prompt')
  }),
  vaultWriteEnv: vi.fn(async () => {
    throw new SecretVaultError(SecretVaultErrorCode.KillSwitchActive, 'Kill-Switch active')
  }),
  vaultList: vi.fn(async () => ({
    killSwitchActive: false,
    locked: true,
    entries: []
  })),
  vaultEnsure: vi.fn(async () => ({ results: [] }))
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/runtime-root' },
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeListener: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn()
}))
vi.mock('../../utils/app-root-path', () => ({ resolveRuntimeRootPath: () => '/runtime-root' }))
vi.mock('../storage', () => ({
  getMainConfig: () => ({
    enabled: true,
    port: 43119,
    tools: { tuff_vault_run: true, tuff_vault_write_env: true }
  }),
  saveMainConfigDurable: vi.fn(async () => ({ success: true, version: 1 })),
  waitForMainStorageReady: vi.fn(async () => ({ state: 'ready' }))
}))
vi.mock('../../utils/secure-store', () => ({
  getSecureStoreValue: vi.fn(async () => 'test-token'),
  setSecureStoreValue: vi.fn(async () => true),
  isSecureStoreAvailable: vi.fn(() => true)
}))
vi.mock('../ai/ai-orchestrator-store', () => ({
  aiOrchestratorStore: { listImportedItems: vi.fn(async () => []) }
}))
vi.mock('../ai/skill-local-sources', () => ({
  listEnabledLocalSkills: vi.fn(async () => [])
}))
vi.mock('../tool-gateway', () => ({
  toolGatewayModule: {
    getGatewayState: () => ({ enabled: true, mode: 'full', ready: true, tools: [] }),
    createRegistry: () => new Map(),
    requestConfirmation: mocks.requestConfirmation
  }
}))
vi.mock('./index', () => ({
  secretVaultModule: {
    isBetaEnabled: () => mocks.vaultEnabled,
    getService: () => ({
      isEnabled: () => mocks.vaultEnabled,
      list: mocks.vaultList,
      ensure: mocks.vaultEnsure,
      run: mocks.vaultRun,
      writeEnv: mocks.vaultWriteEnv
    })
  }
}))

import { McpHostModule } from '../mcp-host/index'

describe('tool-gateway full mode isolation for Secret Vault MCP tools', () => {
  it('never bypasses Secret Vault gate when tool-gateway is in mode: full', async () => {
    mocks.requestConfirmation.mockClear()
    mocks.vaultRun.mockClear()
    mocks.vaultWriteEnv.mockClear()
    mocks.vaultEnabled = true

    const mod = new McpHostModule() as unknown as {
      settings: { enabled: boolean; port: number; tools: Record<string, boolean> }
      callTool: (
        name: string,
        args: Record<string, unknown>,
        signal: AbortSignal
      ) => Promise<McpCallOutcome>
    }
    mod.settings = {
      enabled: true,
      port: 43119,
      tools: {
        tuff_vault_run: true,
        tuff_vault_write_env: true
      }
    }

    const signal = new AbortController().signal
    const runOutcome = await mod.callTool(
      'tuff_vault_run',
      {
        argv: ['node', '-v'],
        cwd: '/workspace',
        bindings: { API_KEY: 'API_KEY' },
        reason: 'test'
      },
      signal
    )

    // toolGatewayModule.requestConfirmation (which auto-approves in `full` mode) MUST NEVER be called.
    expect(mocks.requestConfirmation).not.toHaveBeenCalled()
    expect(mocks.vaultRun).toHaveBeenCalledTimes(1)
    expect(runOutcome.isError).toBe(true)
    expect(runOutcome.output).toContain(SecretVaultErrorCode.UserDenied)

    const envOutcome = await mod.callTool(
      'tuff_vault_write_env',
      {
        filePath: '/workspace/.env',
        workspaceRoot: '/workspace',
        bindings: { API_KEY: 'API_KEY' },
        reason: 'write env'
      },
      signal
    )
    expect(mocks.requestConfirmation).not.toHaveBeenCalled()
    expect(mocks.vaultWriteEnv).toHaveBeenCalledTimes(1)
    expect(envOutcome.isError).toBe(true)
    expect(envOutcome.output).toContain(SecretVaultErrorCode.KillSwitchActive)

    // Turning Beta off immediately fails closed with VAULT_DISABLED.
    mocks.vaultEnabled = false
    const disabledOutcome = await mod.callTool('tuff_vault_run', {}, signal)
    expect(disabledOutcome.isError).toBe(true)
    expect(disabledOutcome.output).toContain(SecretVaultErrorCode.Disabled)
  })
})
