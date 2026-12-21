import type { CompanionStreamEvent } from '@talex-touch/utils/remote-companion'
import {
  AgentWorkspaceEvents,
  type ConversationWorkspaceState,
  type ConversationWorkspaceStatus,
  type WorkspaceMessageUpdate
} from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import { SessionOrchestrationEvents } from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import type {
  OrchestrationInboxUpdatedPayload,
  OrchestrationSessionUpdatedPayload,
  OrchestrationTaskStatus,
  OrchestrationTaskUpdatedPayload
} from '@talex-touch/utils/types/session-orchestration'
import { mapInboxItem, mapSession, toCompanionStatus } from './session-adapter'

export type CompanionLiveEventPublish = (
  sessionId: string,
  type: CompanionStreamEvent['type'],
  payload: Record<string, unknown>
) => void

export interface ObservableMainTransport {
  broadcast?: (event: unknown, payload: unknown) => void
}

export interface DesktopLiveEventBridgeOptions {
  transport?: ObservableMainTransport | null
  publish: CompanionLiveEventPublish
  onTaskUpdated?: (listener: (payload: OrchestrationTaskUpdatedPayload) => void) => () => void
  onError?: (message: string, error: unknown) => void
}

type BroadcastObserver = (event: unknown, payload: unknown) => void

interface BroadcastTapState {
  original: (event: unknown, payload: unknown) => void
  wrapped: (event: unknown, payload: unknown) => void
  observers: Set<BroadcastObserver>
}

const BROADCAST_TAP_SYMBOL = Symbol.for('tuff.remoteCompanion.broadcastTap')
const MAX_TRACKED_SESSIONS = 512
const MAX_TRACKED_TOOL_MESSAGES = 256

function resolveEventName(event: unknown): string {
  if (typeof event === 'string') return event
  if (event && typeof event === 'object') {
    const candidate = event as { toEventName?: () => string; name?: unknown }
    if (typeof candidate.toEventName === 'function') {
      try {
        return candidate.toEventName()
      } catch {
        return ''
      }
    }
    if (typeof candidate.name === 'string') return candidate.name
  }
  return ''
}

const SESSION_UPDATED_EVENT = resolveEventName(SessionOrchestrationEvents.push.sessionUpdated)
const INBOX_UPDATED_EVENT = resolveEventName(SessionOrchestrationEvents.push.inboxUpdated)
const TASK_UPDATED_EVENT = resolveEventName(SessionOrchestrationEvents.push.taskUpdated)
const WORKSPACE_MESSAGE_UPDATE_EVENT = resolveEventName(AgentWorkspaceEvents.messageUpdate)
const WORKSPACE_CHANGED_EVENT = resolveEventName(AgentWorkspaceEvents.changed)

function mapWorkspaceStatus(
  status: ConversationWorkspaceStatus
): 'idle' | 'working' | 'waiting_human' | 'failed' {
  switch (status) {
    case 'running':
      return 'working'
    case 'pending_approval':
      return 'waiting_human'
    case 'failed':
    case 'cancelled':
    case 'interrupted':
      return 'failed'
    default:
      return 'idle'
  }
}

function mapTaskStatus(
  status: OrchestrationTaskStatus
): 'idle' | 'working' | 'waiting_human' | 'completed' | 'failed' {
  switch (status) {
    case 'dispatched':
      return 'working'
    case 'waiting_human':
      return 'waiting_human'
    case 'completed':
      return 'completed'
    case 'failed':
    case 'cancelled':
      return 'failed'
    default:
      return 'idle'
  }
}

function rememberBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeToolStatus(raw: unknown): 'pending' | 'running' | 'done' | 'error' {
  const status = typeof raw === 'string' ? raw.toLowerCase() : ''
  if (status === 'error' || status === 'failed' || status === 'rejected' || status === 'denied') {
    return 'error'
  }
  if (
    status === 'done' ||
    status === 'complete' ||
    status === 'completed' ||
    status === 'success'
  ) {
    return 'done'
  }
  if (status === 'pending' || status === 'queued') return 'pending'
  return 'running'
}

function formatToolValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return undefined
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function attachTransportBroadcastObserver(
  transport: ObservableMainTransport,
  observer: BroadcastObserver
): (() => void) | null {
  if (typeof transport.broadcast !== 'function') return null
  const host = transport as ObservableMainTransport & { [BROADCAST_TAP_SYMBOL]?: BroadcastTapState }
  let tap = host[BROADCAST_TAP_SYMBOL]
  if (!tap) {
    const original = transport.broadcast
    const observers = new Set<BroadcastObserver>()
    const wrapped = function (this: unknown, event: unknown, payload: unknown): void {
      original.call(this, event, payload)
      for (const listener of [...observers]) {
        try {
          listener(event, payload)
        } catch {
          // Companion live bridge observers must never disrupt main-process broadcasts.
        }
      }
    }
    tap = { original, wrapped, observers }
    host[BROADCAST_TAP_SYMBOL] = tap
    transport.broadcast = wrapped
  }

  tap.observers.add(observer)
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    tap.observers.delete(observer)
    if (tap.observers.size === 0) {
      if (transport.broadcast === tap.wrapped) {
        transport.broadcast = tap.original
      }
      delete host[BROADCAST_TAP_SYMBOL]
    }
  }
}

/**
 * Bridges real desktop orchestration, Human Inbox, and workspace streaming broadcasts
 * into `CompanionSessionEngine.publish(...)` while the Remote Companion transport is active.
 *
 * Security invariant: all Human Inbox events pass through `mapInboxItem(...)` so
 * `secret_vault_handoff` / `vault.*` requests are strictly redacted before crossing the wire.
 */
export function attachDesktopLiveEventBridge(options: DesktopLiveEventBridgeOptions): () => void {
  const sessionTitleById = new Map<string, string>()
  const lastWorkspaceStatusById = new Map<string, ConversationWorkspaceStatus>()
  const toolStatesByMessage = new Map<string, Map<string, string>>()

  const emitTaskUpdate = (payload: OrchestrationTaskUpdatedPayload): void => {
    const task = payload?.task
    if (!task) return
    const sessionId = task.childSessionId || task.parentSessionId
    if (!sessionId) return
    options.publish(sessionId, 'status_change', {
      status: mapTaskStatus(task.status),
      taskId: task.id,
      taskStatus: task.status,
      reason: payload.reason,
      ...(typeof task.summary === 'string' && task.summary ? { summary: task.summary } : {})
    })
  }

  const handleWorkspaceMessageUpdate = (payload: WorkspaceMessageUpdate): void => {
    const sessionId = typeof payload?.conversationId === 'string' ? payload.conversationId : ''
    const update = payload?.update
    const message = update?.message
    if (!sessionId || !update || !message) return
    const messageId = message.id || payload.turnId
    if (!messageId) return

    const authorMeta = {
      ...(typeof message.agentName === 'string' && message.agentName
        ? { authorName: message.agentName }
        : {})
    }

    if (typeof update.deltaThinking === 'string' && update.deltaThinking.length > 0) {
      options.publish(sessionId, 'thinking_delta', {
        messageId,
        delta: update.deltaThinking,
        ...authorMeta
      })
    }

    if (typeof update.deltaText === 'string' && update.deltaText.length > 0) {
      options.publish(sessionId, 'message_delta', {
        messageId,
        role: message.role,
        delta: update.deltaText,
        text: update.deltaText,
        ...authorMeta
      })
    }

    // Snapshot updates carry tool parts and terminal completion/error states.
    if (update.stream !== 'delta') {
      const host = isRecord(message.host) ? message.host : null
      const parts = host && Array.isArray(host.parts) ? host.parts : []
      if (parts.length > 0) {
        let seenTools = toolStatesByMessage.get(messageId)
        if (!seenTools) {
          seenTools = new Map<string, string>()
          rememberBounded(toolStatesByMessage, messageId, seenTools, MAX_TRACKED_TOOL_MESSAGES)
        }
        for (const rawPart of parts) {
          if (!isRecord(rawPart)) continue
          const partType = typeof rawPart.type === 'string' ? rawPart.type : ''
          if (!partType.includes('tool')) continue
          const toolId =
            (typeof rawPart.id === 'string' && rawPart.id) ||
            (typeof rawPart.toolCallId === 'string' && rawPart.toolCallId) ||
            ''
          const toolName =
            (typeof rawPart.name === 'string' && rawPart.name) ||
            (typeof rawPart.toolName === 'string' && rawPart.toolName) ||
            ''
          if (!toolId || !toolName) continue
          const nextStatus = normalizeToolStatus(rawPart.status ?? rawPart.state)
          const prevStatus = seenTools.get(toolId)
          if (prevStatus === nextStatus) continue
          seenTools.set(toolId, nextStatus)

          if (!prevStatus) {
            options.publish(sessionId, 'tool_call', {
              messageId,
              toolCall: {
                id: toolId,
                name: toolName,
                status: nextStatus,
                ...(typeof rawPart.summary === 'string' ? { summary: rawPart.summary } : {}),
                ...(formatToolValue(rawPart.input ?? rawPart.args)
                  ? { input: formatToolValue(rawPart.input ?? rawPart.args) }
                  : {})
              }
            })
          }
          if (nextStatus === 'done' || nextStatus === 'error') {
            options.publish(sessionId, 'tool_result', {
              messageId,
              toolCallId: toolId,
              status: nextStatus,
              ...(formatToolValue(rawPart.output ?? rawPart.result)
                ? { output: formatToolValue(rawPart.output ?? rawPart.result) }
                : {}),
              ...(typeof rawPart.error === 'string' ? { error: rawPart.error } : {}),
              ...(typeof rawPart.durationMs === 'number' ? { durationMs: rawPart.durationMs } : {})
            })
          }
        }
      }

      if (message.status === 'complete' || message.status === 'aborted') {
        toolStatesByMessage.delete(messageId)
        options.publish(sessionId, 'message_complete', {
          messageId,
          role: message.role,
          content: message.content ?? '',
          text: message.content ?? '',
          ...(message.status === 'aborted' ? { cancelled: true } : {}),
          ...authorMeta
        })
      } else if (message.status === 'error') {
        toolStatesByMessage.delete(messageId)
        const errorObj = isRecord((message as unknown as Record<string, unknown>).error)
          ? ((message as unknown as Record<string, unknown>).error as Record<string, unknown>)
          : null
        const detail =
          (typeof errorObj?.detail === 'string' && errorObj.detail) ||
          (typeof errorObj?.code === 'string' && errorObj.code) ||
          'Agent run failed'
        options.publish(sessionId, 'error', {
          messageId,
          message: detail
        })
      }
    }
  }

  const handleBroadcast: BroadcastObserver = (event, payload) => {
    const eventName = resolveEventName(event)
    if (!eventName) return
    try {
      if (eventName === SESSION_UPDATED_EVENT && isRecord(payload) && isRecord(payload.session)) {
        const typed = payload as unknown as OrchestrationSessionUpdatedPayload
        const mapped = mapSession(typed.session)
        rememberBounded(sessionTitleById, mapped.id, mapped.title, MAX_TRACKED_SESSIONS)
        options.publish(mapped.id, 'status_change', {
          status: toCompanionStatus(typed.session.state),
          summary: mapped.title,
          reason: typed.reason,
          session: mapped
        })
        return
      }

      if (eventName === INBOX_UPDATED_EVENT && isRecord(payload) && isRecord(payload.item)) {
        const typed = payload as unknown as OrchestrationInboxUpdatedPayload
        const sessionTitle = sessionTitleById.get(typed.item.sessionId) ?? typed.item.sessionId
        const mapped = mapInboxItem(typed.item, sessionTitle)
        if (typed.reason === 'created') {
          options.publish(mapped.sessionId, 'inbox_created', {
            item: mapped,
            pendingCount: typed.pendingCount
          })
        } else {
          options.publish(mapped.sessionId, 'inbox_resolved', {
            inboxItemId: mapped.id,
            item: mapped,
            pendingCount: typed.pendingCount,
            reason: typed.reason
          })
        }
        return
      }

      if (eventName === TASK_UPDATED_EVENT && isRecord(payload) && isRecord(payload.task)) {
        emitTaskUpdate(payload as unknown as OrchestrationTaskUpdatedPayload)
        return
      }

      if (eventName === WORKSPACE_MESSAGE_UPDATE_EVENT && isRecord(payload)) {
        handleWorkspaceMessageUpdate(payload as unknown as WorkspaceMessageUpdate)
        return
      }

      if (eventName === WORKSPACE_CHANGED_EVENT && isRecord(payload)) {
        const state = payload as unknown as ConversationWorkspaceState
        if (typeof state.conversationId !== 'string' || !state.conversationId) return
        const prev = lastWorkspaceStatusById.get(state.conversationId)
        if (prev === state.status) return
        rememberBounded(
          lastWorkspaceStatusById,
          state.conversationId,
          state.status,
          MAX_TRACKED_SESSIONS
        )
        options.publish(state.conversationId, 'status_change', {
          status: mapWorkspaceStatus(state.status),
          workspaceStatus: state.status
        })
      }
    } catch (error) {
      options.onError?.(`Failed forwarding desktop broadcast "${eventName}" to companion`, error)
    }
  }

  const disposers: Array<() => void> = []
  let attachedTransportTap = false
  if (options.transport) {
    const disposeTap = attachTransportBroadcastObserver(options.transport, handleBroadcast)
    if (disposeTap) {
      attachedTransportTap = true
      disposers.push(disposeTap)
    }
  }

  // Fallback task listener only when transport broadcast tap is not available (avoids duplicate events).
  if (!attachedTransportTap && typeof options.onTaskUpdated === 'function') {
    disposers.push(options.onTaskUpdated(emitTaskUpdate))
  }

  return () => {
    for (const dispose of disposers) dispose()
    disposers.length = 0
    sessionTitleById.clear()
    lastWorkspaceStatusById.clear()
    toolStatesByMessage.clear()
  }
}
