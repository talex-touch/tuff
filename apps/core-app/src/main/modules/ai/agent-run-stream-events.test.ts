import { describe, expect, it } from 'vitest'
import { createAgentRunStreamMapper } from './agent-run-stream-events'

const identity = (value: unknown): unknown => value

describe('createAgentRunStreamMapper', () => {
  it('maps text, reasoning and an executed tool call to structured stream events', () => {
    const mapper = createAgentRunStreamMapper('agent.run', identity)
    const run = (type: string, payload: Record<string, unknown>) =>
      mapper.map({ runId: 'run_1', type, payload })

    expect(
      run('message_update', { assistantMessageEvent: { type: 'thinking_delta', delta: 'plan' } })
    ).toEqual([
      {
        type: 'part',
        capabilityId: 'agent.run',
        partEvent: { kind: 'reasoning-delta', delta: 'plan' }
      }
    ])
    expect(
      run('message_update', { assistantMessageEvent: { type: 'text_delta', delta: 'hi' } })
    ).toEqual([{ type: 'delta', capabilityId: 'agent.run', delta: 'hi' }])

    const started = run('tool_execution_start', {
      toolCallId: 'c1',
      toolName: 'file.read',
      args: { path: 'a.txt' }
    })
    expect(started.map((event) => event.partEvent)).toEqual([
      { kind: 'tool-start', callId: 'c1', name: 'file.read' },
      { kind: 'tool-input-end', callId: 'c1', input: { path: 'a.txt' } }
    ])

    const updated = run('tool_execution_update', {
      toolCallId: 'c1',
      toolName: 'file.read',
      partialResult: { content: [{ type: 'text', text: 'hel' }] }
    })
    expect(updated.map((event) => event.partEvent)).toEqual([
      { kind: 'tool-output-delta', callId: 'c1', output: 'hel' }
    ])

    const ended = run('tool_execution_end', {
      toolCallId: 'c1',
      toolName: 'file.read',
      result: { content: [{ type: 'text', text: 'hello' }] },
      isError: false
    })
    expect(ended[0].partEvent).toEqual({
      kind: 'tool-result',
      callId: 'c1',
      name: 'file.read',
      output: 'hello',
      isError: false
    })

    run('turn_end', {})
    run('turn_end', {})
    expect(mapper.result('done')).toMatchObject({
      result: 'done',
      iterations: 2,
      toolCalls: [{ tool: 'file.read', input: { path: 'a.txt' }, output: 'hello' }]
    })
  })

  it('passes tool input and unreadable results through the sanitizer', () => {
    const mapper = createAgentRunStreamMapper('agent.run', () => '[redacted]')
    const [, input] = mapper.map({
      runId: 'run_1',
      type: 'tool_execution_start',
      payload: { toolCallId: 'c1', toolName: 'system.exec', args: { token: 'secret' } }
    })
    expect(input.partEvent).toEqual({ kind: 'tool-input-end', callId: 'c1', input: '[redacted]' })

    const [result] = mapper.map({
      runId: 'run_1',
      type: 'tool_execution_end',
      payload: {
        toolCallId: 'c1',
        toolName: 'system.exec',
        result: { raw: 'secret' },
        isError: true
      }
    })
    expect(result.partEvent).toMatchObject({
      kind: 'tool-result',
      output: '"[redacted]"',
      isError: true
    })
  })

  it('forwards toolcall_start and toolcall_delta to tool-start and tool-input-delta without duplicating tool-start on tool_execution_start', () => {
    const mapper = createAgentRunStreamMapper('agent.run', identity)
    const run = (type: string, payload: Record<string, unknown>) =>
      mapper.map({ runId: 'run_1', type, payload })

    const startEvents = run('message_update', {
      assistantMessageEvent: {
        type: 'toolcall_start',
        contentIndex: 1,
        // Mirrors Pi worker's single-element `started.content` array for contentIndex > 0.
        partial: {
          content: [
            {
              type: 'toolCall',
              id: 'call_ui_1',
              name: 'tuff_render_sandbox_ui',
              arguments: {}
            }
          ]
        }
      }
    })
    expect(startEvents).toEqual([
      {
        type: 'part',
        capabilityId: 'agent.run',
        partEvent: { kind: 'tool-start', callId: 'call_ui_1', name: 'tuff_render_sandbox_ui' }
      }
    ])

    const delta1 = run('message_update', {
      assistantMessageEvent: {
        type: 'toolcall_delta',
        contentIndex: 1,
        delta: '{"title":"Orbit",'
      }
    })
    const delta2 = run('message_update', {
      assistantMessageEvent: {
        type: 'toolcall_delta',
        contentIndex: 1,
        delta: '"html":"<canvas></canvas>"}'
      }
    })
    expect(delta1.map((event) => event.partEvent)).toEqual([
      { kind: 'tool-input-delta', callId: 'call_ui_1', delta: '{"title":"Orbit",' }
    ])
    expect(delta2.map((event) => event.partEvent)).toEqual([
      { kind: 'tool-input-delta', callId: 'call_ui_1', delta: '"html":"<canvas></canvas>"}' }
    ])

    expect(
      run('message_update', {
        assistantMessageEvent: { type: 'toolcall_end', contentIndex: 1 }
      })
    ).toEqual([])

    // tool_execution_start emits only tool-input-end since tool-start already streamed.
    const execStart = run('tool_execution_start', {
      toolCallId: 'call_ui_1',
      toolName: 'tuff_render_sandbox_ui',
      args: { title: 'Orbit', html: '<canvas></canvas>' }
    })
    expect(execStart.map((event) => event.partEvent)).toEqual([
      {
        kind: 'tool-input-end',
        callId: 'call_ui_1',
        input: { title: 'Orbit', html: '<canvas></canvas>' }
      }
    ])

    const execEnd = run('tool_execution_end', {
      toolCallId: 'call_ui_1',
      toolName: 'tuff_render_sandbox_ui',
      result: {
        content: [
          {
            type: 'text',
            text: 'tuff:sandbox-ui:{"title":"Orbit","html":"<canvas></canvas>"}'
          }
        ]
      },
      isError: false
    })
    expect(execEnd.map((event) => event.partEvent)).toEqual([
      {
        kind: 'tool-result',
        callId: 'call_ui_1',
        name: 'tuff_render_sandbox_ui',
        output: 'tuff:sandbox-ui:{"title":"Orbit","html":"<canvas></canvas>"}',
        isError: false
      }
    ])
  })

  it('forwards flat toolcall_start and toolcall_delta events directly', () => {
    const mapper = createAgentRunStreamMapper('agent.run', identity)
    expect(
      mapper.map({
        runId: 'run_2',
        type: 'toolcall_start',
        payload: { contentIndex: 0, toolCallId: 'flat_1', toolName: 'tuff_render_sandbox_ui' }
      })
    ).toEqual([
      {
        type: 'part',
        capabilityId: 'agent.run',
        partEvent: { kind: 'tool-start', callId: 'flat_1', name: 'tuff_render_sandbox_ui' }
      }
    ])
    expect(
      mapper.map({
        runId: 'run_2',
        type: 'toolcall_delta',
        payload: { contentIndex: 0, delta: '{"html":"<div/>"}' }
      })
    ).toEqual([
      {
        type: 'part',
        capabilityId: 'agent.run',
        partEvent: { kind: 'tool-input-delta', callId: 'flat_1', delta: '{"html":"<div/>"}' }
      }
    ])
  })

  it('ignores events that carry no usable payload', () => {
    const mapper = createAgentRunStreamMapper('agent.run', identity)
    expect(mapper.map({ runId: 'r', type: 'message_update', payload: {} })).toEqual([])
    expect(mapper.map({ runId: 'r', type: 'tool_execution_start', payload: {} })).toEqual([])
    expect(mapper.map({ runId: 'r', type: 'agent_end' })).toEqual([])
  })

  describe('OMP runtime events', () => {
    // `OmpAgentRuntimeHost` reports `reasoning` and `text` with a bare `{ delta }`, not the Pi
    // worker's nested `message_update` envelope.
    it('maps reasoning and text deltas to the same stream events a Pi run produces', () => {
      const mapper = createAgentRunStreamMapper('agent.run', identity)
      const run = (type: string, payload: Record<string, unknown>) =>
        mapper.map({ runId: 'run_1', type, payload })

      expect(run('reasoning', { delta: 'plan' })).toEqual([
        {
          type: 'part',
          capabilityId: 'agent.run',
          partEvent: { kind: 'reasoning-delta', delta: 'plan' }
        }
      ])
      expect(run('text', { delta: 'hi' })).toEqual([
        { type: 'delta', capabilityId: 'agent.run', delta: 'hi' }
      ])
      expect(
        run('message_update', { assistantMessageEvent: { type: 'text_delta', delta: 'hi' } })
      ).toEqual(run('text', { delta: 'hi' }))
    })

    it('drops empty and malformed OMP deltas', () => {
      const mapper = createAgentRunStreamMapper('agent.run', identity)
      for (const type of ['reasoning', 'text']) {
        expect(mapper.map({ runId: 'r', type, payload: { delta: '' } })).toEqual([])
        expect(mapper.map({ runId: 'r', type, payload: { delta: 3 } })).toEqual([])
        expect(mapper.map({ runId: 'r', type, payload: {} })).toEqual([])
        expect(mapper.map({ runId: 'r', type })).toEqual([])
      }
    })
  })
})
