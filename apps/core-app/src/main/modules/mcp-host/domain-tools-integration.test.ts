import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../utils/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    child: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() })
  })
}))

vi.mock('../tool-gateway', () => ({
  toolGatewayModule: {
    createRegistry: vi.fn(() => new Map()),
    requestConfirmation: vi.fn()
  }
}))

import type { OrchestrationMcpDispatcher } from './orchestrator-mcp-tools'
import type { SessionTokenScope } from './session-token-registry'
import {
  BUILTIN_DOMAIN_MCP_TOOL_PACKS,
  DEVOPS_MCP_TOOLS,
  executeOrchestrationMcpTool,
  INTELLIGENCE_UI_MCP_TOOLS,
  isOrchestrationMcpTool,
  ORCHESTRATION_CORE_TOOL_NAMES,
  ORCHESTRATION_DOMAIN_MCP_TOOL_SPECS,
  ORCHESTRATION_MCP_TOOL_SPECS,
  ORCHESTRATION_V2_MCP_TOOL_SPECS,
  registerBuiltinDomainMcpTools,
  SECRET_MCP_TOOLS,
  selectOrchestrationMcpToolSpecs,
  TUFFER_MIKO_MCP_TOOLS,
  UPSTREAM_T3_TO_TUFF_MCP_TOOL_MAP
} from './orchestrator-mcp-tools'
import type { UnifiedToolCatalogDeps } from '../ai/unified-tool-catalog'
import {
  ALL_UNIFIED_CATALOG_TOOL_SPECS,
  DOMAIN_CATALOG_TOOL_SPECS,
  registerBuiltinDomainCatalogTools,
  UnifiedToolCatalog
} from '../ai/unified-tool-catalog'

const CALLER_SCOPE: SessionTokenScope = {
  callerSessionId: 'sess-integrator',
  callerRunId: 'run-integrator',
  permissionCeiling: 'workspace-write',
  hopDepth: 0,
  runGroupId: 'grp-integrator',
  environmentId: 'local'
}

const FORBIDDEN_IDENTITY_PROPS = [
  'callerSessionId',
  'callerRunId',
  'permissionCeiling',
  'hopDepth',
  'runGroupId',
  'parentSessionId',
  'rootRunGroupId',
  'ownerSessionId'
]

describe('Cross-domain MCP & UnifiedToolCatalog wiring (120-loop parity)', () => {
  const disposers: Array<() => void> = []

  afterEach(() => {
    while (disposers.length > 0) {
      disposers.pop()?.()
    }
  })

  it('registers all 109 MCP tools with zero collisions, strict schemas, and 91/91 upstream T3 parity while preserving E02 6-core default surface', () => {
    // E02 invariant: default surface remains strictly the 6 core tools
    expect(selectOrchestrationMcpToolSpecs().map((s) => s.name)).toEqual([
      ...ORCHESTRATION_CORE_TOOL_NAMES
    ])
    expect(selectOrchestrationMcpToolSpecs({})).toHaveLength(6)

    // Full surface exposes v1 + v2 + all 4 domain packs with zero collisions
    const allSpecs = selectOrchestrationMcpToolSpecs({ includeAll: true })
    const expectedTotal =
      ORCHESTRATION_MCP_TOOL_SPECS.length +
      ORCHESTRATION_V2_MCP_TOOL_SPECS.length +
      INTELLIGENCE_UI_MCP_TOOLS.length +
      TUFFER_MIKO_MCP_TOOLS.length +
      DEVOPS_MCP_TOOLS.length +
      SECRET_MCP_TOOLS.length
    expect(allSpecs).toHaveLength(expectedTotal)
    expect(ORCHESTRATION_DOMAIN_MCP_TOOL_SPECS).toHaveLength(
      INTELLIGENCE_UI_MCP_TOOLS.length +
        TUFFER_MIKO_MCP_TOOLS.length +
        DEVOPS_MCP_TOOLS.length +
        SECRET_MCP_TOOLS.length
    )

    const allNames = new Set(allSpecs.map((spec) => spec.name))
    expect(allNames.size).toBe(allSpecs.length)

    for (const spec of allSpecs) {
      expect(isOrchestrationMcpTool(spec.name)).toBe(true)
      expect(spec.name).not.toBe('tuff_schedule_create')
      expect(spec.name).not.toMatch(/approve|extend_budget/i)
      expect(spec.inputSchema.type).toBe('object')
      expect(spec.inputSchema.additionalProperties).toBe(false)
      const props = (spec.inputSchema.properties ?? {}) as Record<string, unknown>
      for (const forbidden of FORBIDDEN_IDENTITY_PROPS) {
        expect(Object.hasOwn(props, forbidden), `${spec.name} exposed ${forbidden}`).toBe(false)
      }
    }

    // 91/91 upstream T3 MCP tool names resolve to real registered Tuff MCP tools
    const upstreamEntries = Object.entries(UPSTREAM_T3_TO_TUFF_MCP_TOOL_MAP)
    expect(upstreamEntries).toHaveLength(91)
    for (const [upstreamName, tuffName] of upstreamEntries) {
      expect(allNames.has(tuffName), `${upstreamName} -> ${tuffName} missing`).toBe(true)
      expect(isOrchestrationMcpTool(tuffName)).toBe(true)
    }

    // Selective domain flags expose only the requested domain pack + 6 core tools
    const uiOnly = selectOrchestrationMcpToolSpecs({ includeIntelligenceUiTools: true }).map(
      (s) => s.name
    )
    expect(uiOnly).toHaveLength(6 + BUILTIN_DOMAIN_MCP_TOOL_PACKS['intelligence-ui'].length)
    expect(uiOnly).toContain('tuff_html_preview')
    expect(uiOnly).not.toContain('tuff_pr_create')

    const mikoOnly = selectOrchestrationMcpToolSpecs({ includeTufferMikoTools: true }).map(
      (s) => s.name
    )
    expect(mikoOnly).toHaveLength(6 + BUILTIN_DOMAIN_MCP_TOOL_PACKS['tuffer-miko'].length)
    expect(mikoOnly).toContain('tuff_tuffer_status')

    const devopsOnly = selectOrchestrationMcpToolSpecs({ includeDevOpsTools: true }).map(
      (s) => s.name
    )
    expect(devopsOnly).toHaveLength(6 + BUILTIN_DOMAIN_MCP_TOOL_PACKS.devops.length)
    expect(devopsOnly).toContain('tuff_pr_create')

    const secretOnly = selectOrchestrationMcpToolSpecs({ includeSecretVaultTools: true }).map(
      (s) => s.name
    )
    expect(secretOnly).toHaveLength(6 + BUILTIN_DOMAIN_MCP_TOOL_PACKS['secret-vault'].length)
    expect(secretOnly).toContain('tuff_vault_request_secret')
    expect(secretOnly).toContain('tuff_vault_http')

    // Unified catalog exposes all 4 domain packs cleanly
    expect(Object.keys(DOMAIN_CATALOG_TOOL_SPECS).sort()).toEqual([
      'devops',
      'intelligence-ui',
      'secret-vault',
      'tuffer-miko'
    ])
    expect(ALL_UNIFIED_CATALOG_TOOL_SPECS.length).toBeGreaterThanOrEqual(80)
  })

  it('dispatches live domain MCP tools and fails closed when unbound', async () => {
    const noopDispatcher = {} as unknown as OrchestrationMcpDispatcher
    const unbound = await executeOrchestrationMcpTool(
      'tuff_tuffer_status',
      {},
      CALLER_SCOPE,
      noopDispatcher,
      new AbortController().signal
    )
    expect(unbound.isError).toBe(true)
    expect(unbound.output).toContain('ORCHESTRATION_DISABLED')

    const dispose = registerBuiltinDomainMcpTools({
      tufferMiko: {
        getStatus: () => ({ connected: true, activeChannels: ['telegram'] }),
        getTrace: () => null,
        syncMemory: async () => ({ synced: true }),
        listFederatedSkills: async () => ({ skills: [] }),
        setImPaused: async ({ paused }) => ({ paused })
      }
    })
    disposers.push(dispose)

    const bound = await executeOrchestrationMcpTool(
      'tuff_tuffer_status',
      { includeChannels: true },
      CALLER_SCOPE,
      noopDispatcher,
      new AbortController().signal
    )
    expect(bound.isError).toBe(false)
    expect(JSON.parse(bound.output)).toMatchObject({
      connected: true,
      activeChannels: ['telegram']
    })
  })

  it('wires domain tools and vault extensions into UnifiedToolCatalog with independent Secret Vault gating', async () => {
    const requestConfirmation = vi.fn(async () => ({ approved: true, remember: false }))
    let vaultEnabled = false
    const requestSecret = vi.fn(async () => ({
      delivery: 'secretRef' as const,
      refs: { API_TOKEN: 'sec_ref_1' }
    }))

    const dispose = registerBuiltinDomainCatalogTools({
      tufferMiko: {
        getStatus: () => ({ connected: true }),
        getTrace: () => null,
        syncMemory: async () => ({ synced: true }),
        listFederatedSkills: async () => ({ skills: [] }),
        setImPaused: async ({ paused }) => ({ paused })
      },
      secretVault: {
        requestSecretBroker: {
          requestSecret
        } as unknown as Parameters<
          typeof registerBuiltinDomainCatalogTools
        >[0]['secretVault'] extends infer T
          ? T extends { requestSecretBroker: infer B }
            ? B
            : never
          : never,
        httpProxyDeps: {} as unknown as Parameters<
          typeof registerBuiltinDomainCatalogTools
        >[0]['secretVault'] extends infer T
          ? T extends { httpProxyDeps: infer H }
            ? H
            : never
          : never
      }
    })
    disposers.push(dispose)

    const catalog = new UnifiedToolCatalog({
      getAgentTool: () => null,
      createGatewayRegistry: () => new Map(),
      requestConfirmation,
      isSecretVaultEnabled: () => vaultEnabled,
      loadSecretVaultService: async () =>
        ({
          isEnabled: () => vaultEnabled,
          list: vi.fn(),
          ensure: vi.fn(),
          run: vi.fn(),
          writeEnv: vi.fn()
        }) as unknown as Awaited<
          ReturnType<NonNullable<UnifiedToolCatalogDeps['loadSecretVaultService']>>
        >
    })

    // Non-vault domain tool routes through ToolGateway confirmation
    expect(catalog.listSurfaceGatewayToolIds('workspace')).toContain('tuff_tuffer_status')
    // Vault extension tools remain hidden when Secret Vault is disabled (fail-closed)
    expect(catalog.isVaultTool('tuff_vault_request_secret')).toBe(true)
    expect(catalog.isVaultTool('tuff_vault_http')).toBe(true)
    expect(catalog.listSurfaceGatewayToolIds('workspace')).not.toContain(
      'tuff_vault_request_secret'
    )

    const statusOutcome = await catalog.executeBridgedTool(
      'tuff_tuffer_status',
      {},
      { sessionId: 'sess-1', signal: new AbortController().signal },
      { surface: 'workspace' }
    )
    expect(statusOutcome.success).toBe(true)
    expect(requestConfirmation).toHaveBeenCalledTimes(1)

    // Enable Secret Vault: vault extension executes ONLY via Secret Vault's independent gate
    vaultEnabled = true
    expect(catalog.listSurfaceGatewayToolIds('workspace')).toContain('tuff_vault_request_secret')
    expect(catalog.listSurfaceGatewayToolIds('workspace')).toContain('tuff_vault_http')

    const vaultOutcome = await catalog.executeBridgedTool(
      'tuff_vault_request_secret',
      { label: 'Deploy Token', reason: 'Authenticate deploy API' },
      { sessionId: 'sess-1', signal: new AbortController().signal },
      { surface: 'workspace' }
    )
    expect(vaultOutcome.success).toBe(true)
    expect(requestSecret).toHaveBeenCalledTimes(1)
    // ToolGateway confirmation MUST NOT have been called again for a vault tool
    expect(requestConfirmation).toHaveBeenCalledTimes(1)
  })
})
