import type {
  IntelligenceAgentResult,
  IntelligenceStreamEvent
} from '@talex-touch/tuff-intelligence'
import type { PiRuntimeRunEvent } from './pi-agent-runtime-protocol'
import { SANDBOX_UI_MAX_SOURCE_CHARS } from '@talex-touch/utils/intelligence/intelligence-ui'

type AgentStreamEvent = IntelligenceStreamEvent<IntelligenceAgentResult>

const OBSERVATION_LIMIT = 500
const UI_RENDER_TOOL_NAMES = new Set<string>([
  'tuff_render_sandbox_ui',
  'tuff_render_ui',
  'tuff_render_widget',
  'tuff_render_chart',
  'tuff_render_form'
])

function sanitizeUiToolInput(
  value: unknown,
  depth = 0,
  state: { nodes: number } = { nodes: 0 }
): unknown {
  state.nodes += 1
  if (state.nodes > 2048 || depth > 12) return '[truncated]'
  if (typeof value === 'string') return value.slice(0, SANDBOX_UI_MAX_SOURCE_CHARS)
  if (typeof value === 'function' || typeof value === 'symbol') return undefined
  if (typeof value === 'bigint') return value.toString()
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    return value.slice(0, 256).map((item) => sanitizeUiToolInput(item, depth + 1, state))
  }
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) {
    return String(value).slice(0, SANDBOX_UI_MAX_SOURCE_CHARS)
  }
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value).slice(0, 128)) {
    const desc = Object.getOwnPropertyDescriptor(value, key)
    const nested = desc && 'value' in desc ? desc.value : '[unreadable]'
    out[key.slice(0, 256)] = sanitizeUiToolInput(nested, depth + 1, state)
  }
  return out
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readContentIndex(record: Record<string, unknown>): number | undefined {
  const value = record.contentIndex
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

function readToolCallFromBlock(block: unknown): { callId: string; name: string } | null {
  const record = asRecord(block)
  const blockType = asText(record.type)
  if (blockType && blockType !== 'toolCall') return null
  const callId = asText(record.id) || asText(record.toolCallId)
  const name = asText(record.name) || asText(record.toolName)
  if (!callId || !name) return null
  return { callId, name }
}

function readToolCallFromContentArray(
  content: unknown,
  contentIndex: number | undefined
): { callId: string; name: string } | null {
  if (!Array.isArray(content)) return null
  if (contentIndex !== undefined) {
    const indexed = readToolCallFromBlock(content[contentIndex])
    if (indexed) return indexed
  }
  if (content.length === 1) {
    return readToolCallFromBlock(content[0])
  }
  return null
}

function resolveToolCallIdentity(
  payload: Record<string, unknown>,
  update: Record<string, unknown>
): { callId: string; name: string; contentIndex?: number } | null {
  const contentIndex = readContentIndex(update) ?? readContentIndex(payload)
  const fromToolCall = readToolCallFromBlock(update.toolCall)
  if (fromToolCall) {
    return { ...fromToolCall, ...(contentIndex !== undefined ? { contentIndex } : {}) }
  }

  const directCallId = asText(update.id) || asText(update.toolCallId) || asText(payload.toolCallId)
  const directName = asText(update.name) || asText(update.toolName) || asText(payload.toolName)
  if (directCallId && directName) {
    return {
      callId: directCallId,
      name: directName,
      ...(contentIndex !== undefined ? { contentIndex } : {})
    }
  }

  const partial = asRecord(update.partial)
  const fromPartial = readToolCallFromContentArray(partial.content, contentIndex)
  if (fromPartial) {
    return { ...fromPartial, ...(contentIndex !== undefined ? { contentIndex } : {}) }
  }

  const message = asRecord(payload.message)
  const fromMessage = readToolCallFromContentArray(message.content, contentIndex)
  if (fromMessage) {
    return { ...fromMessage, ...(contentIndex !== undefined ? { contentIndex } : {}) }
  }

  return null
}

/**
 * The text of a tool result as the Pi worker reports it: `content` blocks of type `text`. The host
 * has already bounded and redacted the output before the worker saw it, so nothing here re-reads it.
 */
function toolResultText(result: unknown, sanitize: (value: unknown) => unknown): string {
  const content = asRecord(result).content
  if (Array.isArray(content)) {
    const text = content
      .map((block) => asRecord(block))
      .filter((block) => block.type === 'text')
      .map((block) => asText(block.text))
      .join('')
    if (text) return text
  }
  return JSON.stringify(sanitize(result)) ?? ''
}

/**
 * Turns one agent run's raw runtime events into the structured stream `stream('agent.run')`
 * returns: text and reasoning deltas, and tool calls as typed `part` events with their input and
 * result. A tool call is whatever the runtime executed - never something read out of model text.
 *
 * The same pass accumulates what the final `IntelligenceAgentResult` reports (tool calls, steps,
 * iterations), so the stream's `end` and a plain `invoke` describe a run the same way.
 */
export function createAgentRunStreamMapper(
  capabilityId: string,
  sanitize: (value: unknown) => unknown
) {
  const toolCalls: IntelligenceAgentResult['toolCalls'] = []
  const steps: IntelligenceAgentResult['steps'] = []
  const inputs = new Map<string, unknown>()
  const activeToolCallsByIndex = new Map<number, { callId: string; name: string }>()
  const startedToolCallIds = new Set<string>()
  let turns = 0

  const handleToolCallStart = (
    payload: Record<string, unknown>,
    update: Record<string, unknown>
  ): AgentStreamEvent[] => {
    const identity = resolveToolCallIdentity(payload, update)
    if (!identity) return []
    if (identity.contentIndex !== undefined) {
      activeToolCallsByIndex.set(identity.contentIndex, {
        callId: identity.callId,
        name: identity.name
      })
    }
    if (startedToolCallIds.has(identity.callId)) return []
    startedToolCallIds.add(identity.callId)
    return [
      {
        type: 'part',
        capabilityId,
        partEvent: { kind: 'tool-start', callId: identity.callId, name: identity.name }
      }
    ]
  }

  const handleToolCallDelta = (
    payload: Record<string, unknown>,
    update: Record<string, unknown>
  ): AgentStreamEvent[] => {
    const delta = asText(update.delta) || asText(payload.delta)
    if (!delta) return []
    const contentIndex = readContentIndex(update) ?? readContentIndex(payload)
    const tracked =
      contentIndex !== undefined ? activeToolCallsByIndex.get(contentIndex) : undefined
    const resolved = tracked ?? resolveToolCallIdentity(payload, update)
    if (!resolved) return []

    if (contentIndex !== undefined && !tracked) {
      activeToolCallsByIndex.set(contentIndex, {
        callId: resolved.callId,
        name: resolved.name
      })
    }

    const events: AgentStreamEvent[] = []
    if (!startedToolCallIds.has(resolved.callId)) {
      startedToolCallIds.add(resolved.callId)
      events.push({
        type: 'part',
        capabilityId,
        partEvent: { kind: 'tool-start', callId: resolved.callId, name: resolved.name }
      })
    }
    events.push({
      type: 'part',
      capabilityId,
      partEvent: { kind: 'tool-input-delta', callId: resolved.callId, delta }
    })
    return events
  }

  return {
    map(event: PiRuntimeRunEvent): AgentStreamEvent[] {
      const payload = asRecord(event.payload)
      switch (event.type) {
        case 'message_start':
        case 'message_end': {
          activeToolCallsByIndex.clear()
          return []
        }
        case 'message_update': {
          const update = asRecord(payload.assistantMessageEvent)
          const updateType = asText(update.type)
          if (updateType === 'toolcall_start') {
            return handleToolCallStart(payload, update)
          }
          if (updateType === 'toolcall_delta') {
            return handleToolCallDelta(payload, update)
          }
          if (updateType === 'toolcall_end') {
            const contentIndex = readContentIndex(update)
            if (contentIndex !== undefined) {
              activeToolCallsByIndex.delete(contentIndex)
            }
            return []
          }
          const delta = asText(update.delta)
          if (!delta) return []
          if (updateType === 'text_delta') return [{ type: 'delta', capabilityId, delta }]
          if (updateType === 'thinking_delta') {
            return [{ type: 'part', capabilityId, partEvent: { kind: 'reasoning-delta', delta } }]
          }
          return []
        }
        case 'toolcall_start': {
          return handleToolCallStart(payload, payload)
        }
        case 'toolcall_delta': {
          return handleToolCallDelta(payload, payload)
        }
        // `CliAgentRuntimeHost` (OMP / Codex / Claude) and `OmpAgentRuntimeHost` report a bare
        // `{ delta }` under their own event names; they mean the same as the Pi worker's
        // `thinking_delta` / `text_delta`, so every runtime reaches the renderer as one stream shape.
        case 'reasoning': {
          const delta = asText(payload.delta)
          if (!delta) return []
          return [{ type: 'part', capabilityId, partEvent: { kind: 'reasoning-delta', delta } }]
        }
        case 'text': {
          const delta = asText(payload.delta)
          if (!delta) return []
          return [{ type: 'delta', capabilityId, delta }]
        }
        case 'tool_execution_start': {
          const callId = asText(payload.toolCallId)
          const name = asText(payload.toolName)
          if (!callId || !name) return []
          const input = UI_RENDER_TOOL_NAMES.has(name)
            ? sanitizeUiToolInput(payload.args)
            : sanitize(payload.args)
          inputs.set(callId, input)
          const events: AgentStreamEvent[] = []
          if (!startedToolCallIds.has(callId)) {
            startedToolCallIds.add(callId)
            events.push({
              type: 'part',
              capabilityId,
              partEvent: { kind: 'tool-start', callId, name }
            })
          }
          events.push({
            type: 'part',
            capabilityId,
            partEvent: { kind: 'tool-input-end', callId, input }
          })
          return events
        }
        case 'tool_execution_update': {
          const callId = asText(payload.toolCallId)
          if (!callId || payload.partialResult === undefined) return []
          const output = toolResultText(payload.partialResult, sanitize)
          if (!output) return []
          return [
            {
              type: 'part',
              capabilityId,
              partEvent: { kind: 'tool-output-delta', callId, output }
            }
          ]
        }
        case 'tool_execution_end': {
          const callId = asText(payload.toolCallId)
          const name = asText(payload.toolName)
          if (!callId || !name) return []
          startedToolCallIds.delete(callId)
          const output = toolResultText(payload.result, sanitize)
          const isError = payload.isError === true
          const input = inputs.get(callId)
          toolCalls.push({ tool: name, input, output })
          steps.push({
            thought: `Called ${name}`,
            action: name,
            actionInput: input,
            observation: output.slice(0, OBSERVATION_LIMIT)
          })
          return [
            {
              type: 'part',
              capabilityId,
              partEvent: { kind: 'tool-result', callId, name, output, isError }
            }
          ]
        }
        case 'turn_end':
          activeToolCallsByIndex.clear()
          turns += 1
          return []
        default:
          return []
      }
    },

    result(output: string): IntelligenceAgentResult {
      return {
        result: output,
        steps: [
          ...steps,
          {
            thought: 'Answered by the Tuff Pi coordinator',
            observation: output.slice(0, OBSERVATION_LIMIT)
          }
        ],
        toolCalls: [...toolCalls],
        iterations: Math.max(1, turns)
      }
    }
  }
}
