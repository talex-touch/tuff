import { describe, expect, it } from 'vitest'
import { createAgentRunStreamMapper } from './agent-run-stream-events'
import { createMcpFailure } from './intelligence-mcp-failure'
import { ToolRegistry } from './agents/tool-registry'
import { projectToolErrorCode } from './tool-error-projection'

describe('#971 end-to-end MCP disconnect vs tool-failed main-process projection', () => {
  it('propagates failureReason and distinct stable error codes from ToolRegistry into stream partEvents', async () => {
    const registry = new ToolRegistry()
    registry.registerTool(
      {
        id: 'mcp.github.search',
        name: 'GitHub Search',
        description: 'Search via MCP',
        inputSchema: { type: 'object', properties: {} }
      },
      async () => {
        throw createMcpFailure('server-unavailable', 'Connection closed by remote transport')
      }
    )
    registry.registerTool(
      {
        id: 'mcp.github.create_issue',
        name: 'Create Issue',
        description: 'Create issue via MCP',
        inputSchema: { type: 'object', properties: {} }
      },
      async () => {
        throw createMcpFailure('tool-failed', 'Validation error in issue body')
      }
    )

    const unavailableResult = await registry.executeTool(
      'mcp.github.search',
      {},
      { taskId: 'run-1', agentId: 'tuff.pi-coordinator', errorProjection: 'stable' }
    )
    const toolFailedResult = await registry.executeTool(
      'mcp.github.create_issue',
      {},
      { taskId: 'run-1', agentId: 'tuff.pi-coordinator', errorProjection: 'stable' }
    )

    expect(unavailableResult).toEqual({
      success: false,
      error: 'MCP_SERVER_UNAVAILABLE: MCP server is unavailable.',
      errorCode: 'MCP_SERVER_UNAVAILABLE',
      failureReason: 'server-unavailable'
    })
    expect(toolFailedResult).toEqual({
      success: false,
      error: 'MCP_TOOL_FAILED: MCP tool execution failed.',
      errorCode: 'MCP_TOOL_FAILED',
      failureReason: 'tool-failed'
    })
    expect(projectToolErrorCode(unavailableResult.errorCode).code).toBe('MCP_SERVER_UNAVAILABLE')
    expect(projectToolErrorCode(toolFailedResult.errorCode).code).toBe('MCP_TOOL_FAILED')

    const mapper = createAgentRunStreamMapper('agent.run', (v) => v)
    const unavailableEvents = mapper.map({
      runId: 'run-1',
      type: 'tool_execution_end',
      payload: {
        toolCallId: 'call-unavailable',
        toolName: 'mcp.github.search',
        result: { content: [{ type: 'text', text: unavailableResult.error }] },
        isError: true
      }
    })
    const toolFailedEvents = mapper.map({
      runId: 'run-1',
      type: 'tool_execution_end',
      payload: {
        toolCallId: 'call-tool-failed',
        toolName: 'mcp.github.create_issue',
        result: { content: [{ type: 'text', text: toolFailedResult.error }] },
        isError: true
      }
    })

    expect(unavailableEvents[0]?.partEvent).toEqual({
      kind: 'tool-result',
      callId: 'call-unavailable',
      name: 'mcp.github.search',
      output: 'MCP_SERVER_UNAVAILABLE: MCP server is unavailable.',
      isError: true
    })
    expect(toolFailedEvents[0]?.partEvent).toEqual({
      kind: 'tool-result',
      callId: 'call-tool-failed',
      name: 'mcp.github.create_issue',
      output: 'MCP_TOOL_FAILED: MCP tool execution failed.',
      isError: true
    })
  })
})
