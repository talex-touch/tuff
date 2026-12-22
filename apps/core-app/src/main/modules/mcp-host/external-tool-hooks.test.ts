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
  executeOrchestrationMcpTool,
  isOrchestrationMcpTool,
  listRegisteredExternalOrchestrationTools,
  ORCHESTRATION_CORE_TOOL_NAMES,
  registerExternalOrchestrationTools,
  selectOrchestrationMcpToolSpecs,
  unregisterExternalOrchestrationTools
} from './orchestrator-mcp-tools'
import {
  listRegisteredDomainToolEntries,
  registerDomainToolEntries,
  UnifiedToolCatalog,
  unregisterDomainToolEntries
} from '../ai/unified-tool-catalog'

const CALLER_SCOPE: SessionTokenScope = {
  callerSessionId: 'sess-lead',
  callerRunId: 'run-1',
  permissionCeiling: 'workspace-write',
  hopDepth: 0,
  runGroupId: 'grp-1',
  environmentId: 'local'
}

describe('Integrator external tool registration hooks', () => {
  afterEach(() => {
    unregisterExternalOrchestrationTools('domain-ui')
    unregisterExternalOrchestrationTools('domain-miko')
    unregisterDomainToolEntries('domain-ui')
  })

  it('registers external orchestration MCP tools without polluting the 6-core default surface and enforces security invariants', async () => {
    const dispose = registerExternalOrchestrationTools('domain-ui', [
      {
        spec: {
          name: 'tuff_ui_inspect_canvas',
          description: 'Inspect canvas state',
          inputSchema: {
            type: 'object',
            properties: { canvasId: { type: 'string' } },
            required: ['canvasId'],
            additionalProperties: false
          }
        },
        roleRestricted: true,
        execute: async (args, caller) => ({
          output: JSON.stringify({ canvasId: args.canvasId, caller: caller.callerSessionId }),
          isError: false
        })
      }
    ])

    expect(isOrchestrationMcpTool('tuff_ui_inspect_canvas')).toBe(true)
    expect(listRegisteredExternalOrchestrationTools().map((s) => s.name)).toEqual([
      'tuff_ui_inspect_canvas'
    ])

    // Default surface MUST remain strictly the 6 core tools.
    expect(selectOrchestrationMcpToolSpecs().map((s) => s.name)).toEqual([
      ...ORCHESTRATION_CORE_TOOL_NAMES
    ])

    // Explicitly opted-in domain + lead context surfaces the registered tool.
    expect(
      selectOrchestrationMcpToolSpecs({
        includeCrossSessionTools: true,
        includeExternalDomains: ['domain-ui']
      }).map((s) => s.name)
    ).toContain('tuff_ui_inspect_canvas')

    // Rejects worker callers when roleRestricted is true.
    const dispatcher = {
      resolveToolExposureContext: () => ({ includeCrossSessionTools: false })
    } as unknown as OrchestrationMcpDispatcher
    const denied = await executeOrchestrationMcpTool(
      'tuff_ui_inspect_canvas',
      { canvasId: 'c1' },
      CALLER_SCOPE,
      dispatcher,
      new AbortController().signal
    )
    expect(denied.isError).toBe(true)
    expect(denied.output).toContain('ORCHESTRATION_UNAUTHORIZED_CALLER')

    // Rejects callers missing domain opt-in even if cross-session lead tools are enabled.
    const missingDomainDispatcher = {
      resolveToolExposureContext: () => ({ includeCrossSessionTools: true })
    } as unknown as OrchestrationMcpDispatcher
    const deniedDomain = await executeOrchestrationMcpTool(
      'tuff_ui_inspect_canvas',
      { canvasId: 'c1' },
      CALLER_SCOPE,
      missingDomainDispatcher,
      new AbortController().signal
    )
    expect(deniedDomain.isError).toBe(true)
    expect(deniedDomain.output).toContain('ORCHESTRATION_UNAUTHORIZED_CALLER')

    // Dispatches cleanly for authorized lead callers with explicit domain opt-in.
    const allowedDispatcher = {
      resolveToolExposureContext: () => ({
        includeCrossSessionTools: true,
        includeExternalDomains: ['domain-ui']
      })
    } as unknown as OrchestrationMcpDispatcher
    const ok = await executeOrchestrationMcpTool(
      'tuff_ui_inspect_canvas',
      { canvasId: 'c1' },
      CALLER_SCOPE,
      allowedDispatcher,
      new AbortController().signal
    )
    expect(ok.isError).toBe(false)
    expect(JSON.parse(ok.output)).toEqual({ canvasId: 'c1', caller: 'sess-lead' })

    // Rejects forbidden names or spoofable identity props fail-closed.
    expect(() =>
      registerExternalOrchestrationTools('domain-miko', [
        {
          spec: {
            name: 'tuff_schedule_create',
            description: 'Forbidden',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false }
          },
          execute: async () => ({ output: 'no', isError: false })
        }
      ])
    ).toThrow(/forbidden tool name/i)

    expect(() =>
      registerExternalOrchestrationTools('domain-miko', [
        {
          spec: {
            name: 'tuff_bad_spoof',
            description: 'Spoofable',
            inputSchema: {
              type: 'object',
              properties: { callerSessionId: { type: 'string' } },
              additionalProperties: false
            }
          },
          execute: async () => ({ output: 'no', isError: false })
        }
      ])
    ).toThrow(/spoofable identity property/i)

    dispose()
    expect(isOrchestrationMcpTool('tuff_ui_inspect_canvas')).toBe(false)
  })

  it('registers domain tool entries in UnifiedToolCatalog and routes execution through ToolGateway confirmation', async () => {
    const requestConfirmation = vi.fn(async () => ({ approved: true, remember: false }))
    const dispose = registerDomainToolEntries('domain-ui', [
      {
        spec: {
          name: 'tuff_domain_demo_read',
          label: 'Domain Demo Read',
          description: 'Read domain demo state',
          risk: 'read',
          surfaces: ['home-ui', 'workspace'],
          inputSchema: {
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id']
          }
        },
        definition: {
          name: 'tuff_domain_demo_read',
          risk: 'read',
          summarize: (args) => `Read ${String(args.id ?? '')}`,
          execute: async (args) => ({ output: `demo:${String(args.id ?? '')}`, isError: false })
        }
      }
    ])

    const catalog = new UnifiedToolCatalog({
      createGatewayRegistry: () => new Map(),
      requestConfirmation
    })

    expect(catalog.isBridgedGatewayTool('tuff_domain_demo_read')).toBe(true)
    expect(listRegisteredDomainToolEntries().length).toBe(1)
    expect(catalog.listSurfaceGatewayToolIds('workspace')).toContain('tuff_domain_demo_read')
    expect(catalog.listSurfaceGatewayToolIds('headless')).not.toContain('tuff_domain_demo_read')

    const outcome = await catalog.executeBridgedTool(
      'tuff_domain_demo_read',
      { id: 'item-42' },
      { sessionId: 'sess-1', signal: new AbortController().signal },
      { surface: 'workspace' }
    )
    expect(outcome).toEqual({ success: true, isError: false, output: 'demo:item-42' })
    expect(requestConfirmation).toHaveBeenCalledTimes(1)

    dispose()
    expect(catalog.isBridgedGatewayTool('tuff_domain_demo_read')).toBe(false)
  })
})
