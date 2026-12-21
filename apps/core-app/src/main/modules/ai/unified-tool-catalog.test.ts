import type { ToolDefinition } from '../tool-gateway/tool-registry'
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

import {
  parseSandboxUiEnvelope,
  SANDBOX_UI_RESULT_PREFIX
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { MCP_HOST_TOOL_SPECS } from '../mcp-host/mcp-host-tools'
import { ToolConfirmationUnavailableError } from '../tool-gateway/gateway-server'
import { createToolRegistry } from '../tool-gateway/tool-registry'
import { SecretVaultError, SecretVaultErrorCode } from '../secret-vault/types'
import {
  createMainStorageSecretVaultEnabledReader,
  setSecretVaultEnabledReader,
  UnifiedToolCatalog
} from './unified-tool-catalog'

function createFakeGatewayRegistry(): Map<string, ToolDefinition> {
  const tools: ToolDefinition[] = [
    {
      name: 'tuff_search_files',
      risk: 'read',
      summarize: (args) => `Search files for "${String(args.query ?? '')}"`,
      execute: async (args) => ({ output: `found:${String(args.query ?? '')}`, isError: false })
    },
    {
      name: 'tuff_read_file',
      risk: 'read',
      summarize: (args) => `Read ${String(args.path ?? '')}`,
      classify: async (args) => ({
        risk: 'read',
        summary: `Read ${String(args.path ?? '')}`,
        rememberKey: `tuff_read_file:${String(args.path ?? '')}`
      }),
      execute: async (args) => ({ output: `content:${String(args.path ?? '')}`, isError: false })
    },
    {
      name: 'tuff_write_file',
      risk: 'write',
      summarize: (args) => `Write ${String(args.path ?? '')}`,
      execute: async (args) => ({ output: `created:${String(args.path ?? '')}`, isError: false })
    },
    {
      name: 'tuff_open_path',
      risk: 'execute',
      summarize: (args) => `Open ${String(args.path ?? '')}`,
      execute: async () => ({ output: 'opened', isError: false })
    },
    {
      name: 'tuff_list_features',
      risk: 'read',
      summarize: () => 'List plugin features',
      execute: async () => ({ output: 'plugin\tfeature\ntest\trun', isError: false })
    },
    {
      name: 'tuff_invoke_feature',
      risk: 'execute',
      summarize: (args) => `${String(args.plugin ?? '')} / ${String(args.feature ?? '')}`,
      execute: async (args) => ({
        output: `triggered:${String(args.plugin ?? '')}/${String(args.feature ?? '')}`,
        isError: false
      })
    },
    {
      name: 'tuff_herdr_list_sessions',
      risk: 'read',
      summarize: () => 'List herdr sessions',
      classify: async () => ({
        risk: 'read',
        summary: 'List herdr sessions',
        rememberKey: 'tuff_herdr_list_sessions'
      }),
      execute: async () => ({ output: 't1\tlocal\tlive', isError: false })
    },
    {
      name: 'tuff_herdr_exec',
      risk: 'execute',
      summarize: (args) => `Exec: ${String(args.line ?? '')}`,
      classify: async (args) => ({
        risk: 'execute',
        summary: `Exec: ${String(args.line ?? '')}`,
        rememberKey: 'tuff_herdr_exec:local'
      }),
      execute: async () => ({ output: 'x'.repeat(70 * 1024), isError: false })
    },
    {
      name: 'tuff_render_ui',
      risk: 'read',
      summarize: () => 'Render UI',
      execute: async () => ({ output: 'tuff:ui:{"spec":"root = Text(\\"hi\\")"}', isError: false })
    },
    {
      name: 'tuff_render_sandbox_ui',
      risk: 'read',
      summarize: () => 'Render sandbox UI',
      execute: async (args) => ({
        output: `${SANDBOX_UI_RESULT_PREFIX}${JSON.stringify({ html: String(args.html ?? '<div/>') })}`,
        isError: false
      })
    },
    {
      name: 'tuff_render_form',
      risk: 'read',
      summarize: () => 'Render form',
      execute: async () => ({ output: 'tuff:form:{"fields":[]}', isError: false })
    },
    {
      name: 'tuff_render_chart',
      risk: 'read',
      summarize: () => 'Render chart',
      execute: async () => ({ output: 'tuff:chart:{}', isError: false })
    },
    {
      name: 'tuff_render_widget',
      risk: 'read',
      summarize: () => 'Render widget',
      execute: async () => ({ output: 'tuff:widget:{}', isError: false })
    },
    {
      name: 'tuff_mcp_call',
      risk: 'execute',
      summarize: () => 'Call MCP',
      execute: async () => ({ output: 'mcp', isError: false })
    }
  ]
  return new Map(tools.map((tool) => [tool.name, tool]))
}

describe('UnifiedToolCatalog', () => {
  afterEach(() => {
    setSecretVaultEnabledReader(null)
  })

  it('defaults secretVault gating fail-closed and honors injected main-storage reader without static storage import', () => {
    const registry = createFakeGatewayRegistry()
    const catalog = new UnifiedToolCatalog({
      getAgentTool: () => null,
      createGatewayRegistry: () => registry
    })

    // Unregistered reader fails closed.
    expect(catalog.listSurfaceGatewayToolIds('workspace')).not.toContain('tuff_vault_list')

    // Storage not ready fails closed even if config would say enabled.
    let storageReady = false
    let config: unknown = { betaFeatures: { secretVault: true } }
    setSecretVaultEnabledReader(
      createMainStorageSecretVaultEnabledReader({
        isMainStorageReady: () => storageReady,
        getMainConfig: () => config
      })
    )
    expect(catalog.listSurfaceGatewayToolIds('workspace')).not.toContain('tuff_vault_list')

    // Storage ready + secretVault beta enabled surfaces vault tools.
    storageReady = true
    expect(catalog.listSurfaceGatewayToolIds('workspace')).toContain('tuff_vault_list')

    // Reader errors fail closed.
    setSecretVaultEnabledReader(() => {
      throw new Error('storage read error')
    })
    expect(catalog.listSurfaceGatewayToolIds('workspace')).not.toContain('tuff_vault_list')

    // Disabled config fails closed.
    config = { betaFeatures: { secretVault: false } }
    setSecretVaultEnabledReader(
      createMainStorageSecretVaultEnabledReader({
        isMainStorageReady: () => true,
        getMainConfig: () => config
      })
    )
    expect(catalog.listSurfaceGatewayToolIds('workspace')).not.toContain('tuff_vault_list')
  })

  it('exposes UI render tools ONLY on interactive surfaces (home-ui/workspace), excludes them from headless & MCP host, and gates vault tools by beta flag', async () => {
    const registry = createFakeGatewayRegistry()
    let vaultEnabled = false
    const catalog = new UnifiedToolCatalog({
      getAgentTool: () => null,
      createGatewayRegistry: () => registry,
      isSecretVaultEnabled: () => vaultEnabled
    })

    const interactiveUiTools = [
      'tuff_render_sandbox_ui',
      'tuff_render_ui',
      'tuff_render_form',
      'tuff_render_chart'
    ]

    for (const surface of ['workspace', 'home-ui'] as const) {
      const ids = catalog.listSurfaceGatewayToolIds(surface)
      expect(ids).toContain('tuff_search_files')
      expect(ids).toContain('tuff_read_file')
      expect(ids).toContain('tuff_open_path')
      expect(ids).toContain('tuff_list_features')
      expect(ids).toContain('tuff_invoke_feature')
      expect(ids).toContain('tuff_herdr_list_sessions')
      expect(ids).toContain('tuff_herdr_exec')
      for (const uiTool of interactiveUiTools) {
        expect(ids, `expected ${uiTool} on ${surface}`).toContain(uiTool)
      }
      // Legacy fallback widget and duplicate MCP proxy remain excluded from Pi catalog.
      expect(ids).not.toContain('tuff_render_widget')
      expect(ids).not.toContain('tuff_mcp_call')
      expect(ids).not.toContain('tuff_vault_list')
    }

    const headlessIds = catalog.listSurfaceGatewayToolIds('headless')
    expect(headlessIds).toContain('tuff_search_files')
    expect(headlessIds).toContain('tuff_herdr_list_sessions')
    expect(headlessIds).not.toContain('tuff_open_path')
    expect(headlessIds).not.toContain('tuff_invoke_feature')
    for (const uiTool of [...interactiveUiTools, 'tuff_render_widget']) {
      expect(headlessIds).not.toContain(uiTool)
      expect(catalog.getToolSpec(uiTool, { surface: 'headless' })).toBeNull()
      const refused = await catalog.executeBridgedTool(
        uiTool,
        { html: '<p>no</p>', spec: 'x', fields: [], type: 'bar', labels: ['a'], series: [] },
        { sessionId: 'sess-headless', signal: new AbortController().signal },
        { surface: 'headless' }
      )
      expect(refused).toMatchObject({ success: false, isError: true, errorCode: 'TOOL_NOT_FOUND' })
    }

    // External MCP host catalogue must NEVER advertise any tuff_render_* tool.
    expect(MCP_HOST_TOOL_SPECS.some((spec) => spec.name.startsWith('tuff_render_'))).toBe(false)

    vaultEnabled = true
    expect(catalog.listSurfaceGatewayToolIds('workspace')).toContain('tuff_vault_list')
    expect(catalog.listSurfaceGatewayToolIds('workspace')).toContain('tuff_vault_ensure')
    expect(catalog.listSurfaceGatewayToolIds('headless')).toContain('tuff_vault_list')
    expect(catalog.listSurfaceGatewayToolIds('headless')).not.toContain('tuff_vault_ensure')
  })

  it('routes non-vault calls through requestConfirmation, distinguishes unavailable vs denied, and truncates output at 64 KiB', async () => {
    const registry = createFakeGatewayRegistry()
    const requestConfirmation = vi.fn()
    const beforeExecute = vi.fn(async () => undefined)
    const catalog = new UnifiedToolCatalog({
      getAgentTool: () => null,
      createGatewayRegistry: () => registry,
      requestConfirmation,
      isSecretVaultEnabled: () => false
    })
    const signal = new AbortController().signal

    // 1. Confirmation surface unavailable -> fail closed with TOOL_CONFIRMATION_UNAVAILABLE
    requestConfirmation.mockRejectedValueOnce(
      new ToolConfirmationUnavailableError('Surface hidden')
    )
    const unavailable = await catalog.executeBridgedTool(
      'tuff_herdr_exec',
      { line: 'echo hi' },
      { sessionId: 'sess-1', signal, beforeExecute }
    )
    expect(unavailable).toEqual({
      success: false,
      isError: true,
      errorCode: 'TOOL_CONFIRMATION_UNAVAILABLE',
      error: 'TOOL_CONFIRMATION_UNAVAILABLE: Tool confirmation surface is unavailable.'
    })
    expect(beforeExecute).not.toHaveBeenCalled()

    // 2. User denies -> fail closed with TOOL_APPROVAL_DENIED
    requestConfirmation.mockResolvedValueOnce({ approved: false, remember: false })
    const denied = await catalog.executeBridgedTool(
      'tuff_herdr_exec',
      { line: 'echo hi' },
      { sessionId: 'sess-1', signal, beforeExecute }
    )
    expect(denied).toEqual({
      success: false,
      isError: true,
      errorCode: 'TOOL_APPROVAL_DENIED',
      error: 'TOOL_APPROVAL_DENIED: Tool request was denied.'
    })
    expect(beforeExecute).not.toHaveBeenCalled()

    // 3. Approved -> runs beforeExecute, executes tool, and bounds output at 64 KiB
    requestConfirmation.mockResolvedValueOnce({ approved: true, remember: true })
    const approved = await catalog.executeBridgedTool(
      'tuff_herdr_exec',
      { line: 'echo hi' },
      {
        sessionId: 'sess-1',
        signal,
        origin: { conversationId: 'conv-1', turnId: 'turn-1' },
        beforeExecute
      }
    )
    expect(beforeExecute).toHaveBeenCalledTimes(1)
    expect(approved.success).toBe(true)
    if (approved.success) {
      expect(approved.output.length).toBeLessThan(65 * 1024 + 256)
      expect(approved.output).toContain('truncated at 65536 characters')
    }

    // 4. Execute-risk tools ALWAYS re-ask even if user ticked remember: true
    requestConfirmation.mockResolvedValueOnce({ approved: false, remember: false })
    await catalog.executeBridgedTool(
      'tuff_herdr_exec',
      { line: 'echo hi' },
      { sessionId: 'sess-1', signal }
    )
    expect(requestConfirmation).toHaveBeenCalledTimes(4)
  })

  it('honors narrow classify rememberKey for read-risk tools without widening to other paths', async () => {
    const registry = createFakeGatewayRegistry()
    const requestConfirmation = vi.fn(async () => ({ approved: true, remember: true }))
    const catalog = new UnifiedToolCatalog({
      getAgentTool: () => null,
      createGatewayRegistry: () => registry,
      requestConfirmation
    })
    const signal = new AbortController().signal

    const first = await catalog.executeBridgedTool(
      'tuff_read_file',
      { path: '/tmp/a.txt' },
      { sessionId: 'sess-read', signal }
    )
    expect(first).toEqual({ success: true, isError: false, output: 'content:/tmp/a.txt' })
    expect(requestConfirmation).toHaveBeenCalledTimes(1)

    // Same path in same session reuses remembered approval
    const second = await catalog.executeBridgedTool(
      'tuff_read_file',
      { path: '/tmp/a.txt' },
      { sessionId: 'sess-read', signal }
    )
    expect(second).toEqual({ success: true, isError: false, output: 'content:/tmp/a.txt' })
    expect(requestConfirmation).toHaveBeenCalledTimes(1)

    // Different path MUST re-ask
    const third = await catalog.executeBridgedTool(
      'tuff_read_file',
      { path: '/tmp/b.txt' },
      { sessionId: 'sess-read', signal }
    )
    expect(third).toEqual({ success: true, isError: false, output: 'content:/tmp/b.txt' })
    expect(requestConfirmation).toHaveBeenCalledTimes(2)
  })

  it('routes tuff_vault_* tools directly through SecretVaultService without touching requestConfirmation', async () => {
    const requestConfirmation = vi.fn(async () => ({ approved: true, remember: false }))
    const vaultService = {
      isEnabled: vi.fn(() => true),
      list: vi.fn(async () => ({
        killSwitchActive: false,
        locked: false,
        entries: [{ keyName: 'OPENAI_API_KEY', label: 'OpenAI' }]
      })),
      ensure: vi.fn(async () => {
        throw new SecretVaultError(SecretVaultErrorCode.UserDenied, 'User cancelled vault prompt')
      }),
      run: vi.fn(async () => ({
        exitCode: 0,
        signal: null,
        stdout: 'ok',
        stderr: '',
        redactedCount: 1,
        truncated: false,
        timedOut: false
      })),
      writeEnv: vi.fn(async () => ({
        filePath: '/workspace/.env',
        keysWritten: ['OPENAI_API_KEY']
      }))
    }

    const catalog = new UnifiedToolCatalog({
      getAgentTool: () => null,
      createGatewayRegistry: () => createFakeGatewayRegistry(),
      requestConfirmation,
      isSecretVaultEnabled: () => true,
      loadSecretVaultService: async () => vaultService as never
    })
    const signal = new AbortController().signal

    const listed = await catalog.executeBridgedTool(
      'tuff_vault_list',
      {},
      { sessionId: 'sess-vault', signal }
    )
    expect(listed.success).toBe(true)
    expect(vaultService.list).toHaveBeenCalledWith({ caller: 'home-agent', signal })
    expect(requestConfirmation).not.toHaveBeenCalled()

    const denied = await catalog.executeBridgedTool(
      'tuff_vault_ensure',
      { keys: [{ keyName: 'OPENAI_API_KEY', reason: 'test' }] },
      { sessionId: 'sess-vault', signal }
    )
    expect(denied).toMatchObject({
      success: false,
      isError: true,
      errorCode: 'TOOL_APPROVAL_DENIED',
      error: expect.stringContaining(SecretVaultErrorCode.UserDenied)
    })
    expect(requestConfirmation).not.toHaveBeenCalled()
  })

  it('binds every non-vault spec against the real tool-gateway createToolRegistry and executes via requestConfirmation', async () => {
    const realRegistry = createToolRegistry({
      searchFiles: async (query) => [{ name: 'notes.md', path: `/workspace/${query}.md` }],
      openPath: async () => '',
      agentContext: {
        readSkill: async () => '',
        listMcpServers: async () => [],
        listMcpTools: async () => [],
        callMcpTool: async () => null
      },
      pluginFeatures: {
        listFeatures: () => [
          {
            pluginName: 'demo-plugin',
            pluginLabel: 'Demo',
            featureId: 'feat-1',
            featureName: 'Run Demo',
            description: 'Runs demo feature',
            opensUi: false
          }
        ],
        findFeature: () => null,
        invokeFeature: async () => ({ handled: true })
      },
      getHerdrPlane: () => null
    })
    const requestConfirmation = vi.fn(async () => ({ approved: true, remember: false }))
    const catalog = new UnifiedToolCatalog({
      getAgentTool: () => null,
      createGatewayRegistry: () => realRegistry,
      requestConfirmation,
      isSecretVaultEnabled: () => false
    })

    const workspaceIds = catalog.listSurfaceGatewayToolIds('workspace')
    expect(workspaceIds).toEqual(
      expect.arrayContaining([
        'tuff_search_files',
        'tuff_read_file',
        'tuff_write_file',
        'tuff_open_path',
        'tuff_render_ui',
        'tuff_render_sandbox_ui',
        'tuff_render_form',
        'tuff_render_chart',
        'tuff_list_features',
        'tuff_invoke_feature',
        'tuff_skill_read',
        'tuff_herdr_list_sessions',
        'tuff_herdr_read_screen',
        'tuff_herdr_file_read',
        'tuff_herdr_send_input',
        'tuff_herdr_file_write',
        'tuff_herdr_file_edit',
        'tuff_herdr_run_terminal',
        'tuff_herdr_exec',
        'tuff_herdr_control_terminal'
      ])
    )
    expect(workspaceIds).toHaveLength(20)

    const signal = new AbortController().signal
    const searchRes = await catalog.executeBridgedTool(
      'tuff_search_files',
      { query: 'roadmap' },
      { sessionId: 'sess-real', signal }
    )
    expect(searchRes).toEqual({
      success: true,
      isError: false,
      output: 'notes.md\t/workspace/roadmap.md'
    })

    const herdrRes = await catalog.executeBridgedTool(
      'tuff_herdr_list_sessions',
      {},
      { sessionId: 'sess-real', signal }
    )
    expect(herdrRes).toEqual({
      success: true,
      isError: false,
      output: expect.stringContaining('herdr-core unavailable')
    })

    // Large (>64 KiB) validated sandbox UI envelopes must pass through without 64 KiB text truncation.
    const largeHtml = `<main>${'a'.repeat(80 * 1024)}</main>`
    const sandboxRes = await catalog.executeBridgedTool(
      'tuff_render_sandbox_ui',
      { title: 'Large Visualizer', html: largeHtml },
      { sessionId: 'sess-real', signal },
      { surface: 'home-ui' }
    )
    expect(sandboxRes.success).toBe(true)
    if (sandboxRes.success) {
      expect(sandboxRes.output.startsWith(SANDBOX_UI_RESULT_PREFIX)).toBe(true)
      const parsed = parseSandboxUiEnvelope(sandboxRes.output)
      expect(parsed?.title).toBe('Large Visualizer')
      expect(parsed?.html).toBe(largeHtml)
    }
    expect(requestConfirmation).toHaveBeenCalledTimes(3)
  })
})
