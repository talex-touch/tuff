import type { CompanionStreamEvent } from '@talex-touch/utils/remote-companion'
import {
  CHART_RESULT_PREFIX,
  FORM_RESULT_PREFIX,
  SANDBOX_UI_RESULT_PREFIX,
  UI_RESULT_PREFIX
} from '@talex-touch/utils/transport/sdk/domains/agent-tools'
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

export interface CompanionZeroKnowledgeWakeSignal {
  eventKind:
    | 'inbox_pending'
    | 'run_completed'
    | 'run_failed'
    | 'badge_clear'
    | 'live_activity_update'
  pendingCount: number
  activeWorkerCount?: number
  phaseTag?: 'idle' | 'working' | 'thinking' | 'waiting_approval' | 'completed' | 'error'
}

export interface ObservableMainTransport {
  broadcast?: (event: unknown, payload: unknown) => void
}

export interface DesktopLiveEventBridgeOptions {
  transport?: ObservableMainTransport | null
  publish: CompanionLiveEventPublish
  /** Coalescing window in ms for high-frequency token deltas (L076). Default 60ms (0 disables). */
  deltaCoalesceMs?: number
  onTaskUpdated?: (listener: (payload: OrchestrationTaskUpdatedPayload) => void) => () => void
  onWorktreeDiffSummary?: (sessionId: string) => Promise<{
    id: string
    title: string
    branch?: string
    additions: number
    deletions: number
    files: Array<{
      path: string
      status: 'modified' | 'added' | 'deleted'
      additions: number
      deletions: number
    }>
  } | null>
  onZeroKnowledgeWake?: (signal: CompanionZeroKnowledgeWakeSignal) => void
  onError?: (message: string, error: unknown) => void
}

type BroadcastObserver = (event: unknown, payload: unknown) => void

interface BroadcastTapState {
  original: (event: unknown, payload: unknown) => void
  wrapped: (event: unknown, payload: unknown) => void
  observers: Set<BroadcastObserver>
}

interface PendingDeltaBatch {
  sessionId: string
  messageId: string
  role?: string
  authorName?: string
  thinkingDelta: string
  textDelta: string
  timer: ReturnType<typeof setTimeout> | null
}

const BROADCAST_TAP_SYMBOL = Symbol.for('tuff.remoteCompanion.broadcastTap')
const MAX_TRACKED_SESSIONS = 512
const MAX_TRACKED_TOOL_MESSAGES = 256
const DEFAULT_DELTA_COALESCE_MS = 60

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

function extractOiuCardFromToolOutput(
  toolId: string,
  output: string
): {
  id: string
  kind: 'sandbox-ui' | 'openui' | 'chart' | 'form'
  title?: string
  spec: Record<string, unknown>
} | null {
  const pairs: Array<[string, 'sandbox-ui' | 'openui' | 'chart' | 'form']> = [
    [SANDBOX_UI_RESULT_PREFIX, 'sandbox-ui'],
    [UI_RESULT_PREFIX, 'openui'],
    [CHART_RESULT_PREFIX, 'chart'],
    [FORM_RESULT_PREFIX, 'form']
  ]
  for (const [prefix, kind] of pairs) {
    if (!output.startsWith(prefix)) continue
    try {
      const parsed = JSON.parse(output.slice(prefix.length)) as unknown
      if (!isRecord(parsed)) return null
      return {
        id: `oiu_${toolId}`,
        kind,
        ...(typeof parsed.title === 'string' ? { title: parsed.title } : {}),
        spec: parsed
      }
    } catch {
      return null
    }
  }
  return null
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
 * Bridges real desktop orchestration, Human Inbox, OIU sandbox cards, Worktree diffs,
 * and workspace streaming broadcasts into `CompanionSessionEngine.publish(...)`.
 *
 * Includes a 60ms delta coalescer (L076) with 0ms first-chunk latency so 60 tok/s LLM streams
 * stay well inside blind relay rate budgets without dropping tokens or delaying TTFT.
 */
export function attachDesktopLiveEventBridge(options: DesktopLiveEventBridgeOptions): () => void {
  const coalesceMs = Math.max(0, options.deltaCoalesceMs ?? DEFAULT_DELTA_COALESCE_MS)
  const sessionTitleById = new Map<string, string>()
  const lastWorkspaceStatusById = new Map<string, ConversationWorkspaceStatus>()
  const toolStatesByMessage = new Map<string, Map<string, string>>()
  const emittedOiuCards = new Set<string>()
  const pendingBatches = new Map<string, PendingDeltaBatch>()
  const firstFrameFlushed = new Set<string>()
  let activeWorkingCount = 0
  let latestPendingInboxCount = 0

  const flushBatch = (key: string): void => {
    const batch = pendingBatches.get(key)
    if (!batch) return
    if (batch.timer) {
      clearTimeout(batch.timer)
      batch.timer = null
    }
    pendingBatches.delete(key)
    const authorMeta = batch.authorName ? { authorName: batch.authorName } : {}
    if (batch.thinkingDelta.length > 0) {
      options.publish(batch.sessionId, 'thinking_delta', {
        messageId: batch.messageId,
        delta: batch.thinkingDelta,
        ...authorMeta
      })
    }
    if (batch.textDelta.length > 0) {
      options.publish(batch.sessionId, 'message_delta', {
        messageId: batch.messageId,
        ...(batch.role ? { role: batch.role } : {}),
        delta: batch.textDelta,
        text: batch.textDelta,
        ...authorMeta
      })
    }
  }

  const enqueueDelta = (
    sessionId: string,
    messageId: string,
    role: string | undefined,
    authorName: string | undefined,
    thinkingDelta: string,
    textDelta: string
  ): void => {
    const key = `${sessionId}:${messageId}`
    if (coalesceMs === 0 || !firstFrameFlushed.has(key)) {
      firstFrameFlushed.add(key)
      const authorMeta = authorName ? { authorName } : {}
      if (thinkingDelta.length > 0) {
        options.publish(sessionId, 'thinking_delta', {
          messageId,
          delta: thinkingDelta,
          ...authorMeta
        })
      }
      if (textDelta.length > 0) {
        options.publish(sessionId, 'message_delta', {
          messageId,
          ...(role ? { role } : {}),
          delta: textDelta,
          text: textDelta,
          ...authorMeta
        })
      }
      return
    }

    let batch = pendingBatches.get(key)
    if (!batch) {
      batch = {
        sessionId,
        messageId,
        role,
        authorName,
        thinkingDelta: '',
        textDelta: '',
        timer: null
      }
      pendingBatches.set(key, batch)
    }
    batch.thinkingDelta += thinkingDelta
    batch.textDelta += textDelta
    if (!batch.timer) {
      batch.timer = setTimeout(() => flushBatch(key), coalesceMs)
    }
  }

  const emitTaskUpdate = (payload: OrchestrationTaskUpdatedPayload): void => {
    const task = payload?.task
    if (!task) return
    const sessionId = task.childSessionId || task.parentSessionId
    if (!sessionId) return
    const status = mapTaskStatus(task.status)
    options.publish(sessionId, 'status_change', {
      status,
      taskId: task.id,
      taskStatus: task.status,
      reason: payload.reason,
      ...(typeof task.summary === 'string' && task.summary ? { summary: task.summary } : {})
    })
    if (task.parentSessionId && task.childSessionId) {
      options.publish(task.parentSessionId, 'delegation_updated', {
        delegation: {
          sessionId: task.childSessionId,
          taskId: task.id,
          title: task.summary || sessionTitleById.get(task.childSessionId) || 'Worker Task',
          status,
          executor: 'Worker'
        }
      })
    }
    if (status === 'completed' || status === 'failed') {
      options.onZeroKnowledgeWake?.({
        eventKind: status === 'completed' ? 'run_completed' : 'run_failed',
        pendingCount: latestPendingInboxCount,
        activeWorkerCount: Math.max(0, activeWorkingCount),
        phaseTag: status === 'completed' ? 'completed' : 'error'
      })
    }
  }

  const handleWorkspaceMessageUpdate = (payload: WorkspaceMessageUpdate): void => {
    const sessionId = typeof payload?.conversationId === 'string' ? payload.conversationId : ''
    const update = payload?.update
    const message = update?.message
    if (!sessionId || !update || !message) return
    const messageId = message.id || payload.turnId
    if (!messageId) return

    const authorName =
      typeof message.agentName === 'string' && message.agentName ? message.agentName : undefined
    const authorMeta = authorName ? { authorName } : {}

    const deltaThinking = typeof update.deltaThinking === 'string' ? update.deltaThinking : ''
    const deltaText = typeof update.deltaText === 'string' ? update.deltaText : ''
    if (deltaThinking.length > 0 || deltaText.length > 0) {
      enqueueDelta(sessionId, messageId, message.role, authorName, deltaThinking, deltaText)
    }

    // Snapshot updates carry tool parts, OIU cards, and terminal completion/error states.
    if (update.stream !== 'delta') {
      const batchKey = `${sessionId}:${messageId}`
      flushBatch(batchKey)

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
            const outputStr = formatToolValue(rawPart.output ?? rawPart.result)
            options.publish(sessionId, 'tool_result', {
              messageId,
              toolCallId: toolId,
              status: nextStatus,
              ...(outputStr ? { output: outputStr } : {}),
              ...(typeof rawPart.error === 'string' ? { error: rawPart.error } : {}),
              ...(typeof rawPart.durationMs === 'number' ? { durationMs: rawPart.durationMs } : {})
            })
            // Extract OIU / IntelligentUI cards & charts/forms (L088, L089)
            if (outputStr && nextStatus === 'done' && !emittedOiuCards.has(toolId)) {
              const card = extractOiuCardFromToolOutput(toolId, outputStr)
              if (card) {
                emittedOiuCards.add(toolId)
                options.publish(sessionId, 'ui_card_ready', {
                  messageId,
                  card
                })
              }
            }
          }
        }
      }

      if (message.status === 'complete' || message.status === 'aborted') {
        toolStatesByMessage.delete(messageId)
        firstFrameFlushed.delete(batchKey)
        options.publish(sessionId, 'message_complete', {
          messageId,
          role: message.role,
          content: message.content ?? '',
          text: message.content ?? '',
          ...(message.status === 'aborted' ? { cancelled: true } : {}),
          ...authorMeta
        })
        // Publish lightweight Worktree diff summary after turn completes (L086)
        if (options.onWorktreeDiffSummary) {
          void options
            .onWorktreeDiffSummary(sessionId)
            .then((summary) => {
              if (!summary || summary.files.length === 0) return
              options.publish(sessionId, 'diff_summary', {
                messageId,
                diff: {
                  id: summary.id,
                  title: summary.title,
                  ...(summary.branch ? { branch: summary.branch } : {}),
                  additions: summary.additions,
                  deletions: summary.deletions,
                  files: summary.files.map((f) => ({
                    path: f.path,
                    status: f.status,
                    additions: f.additions,
                    deletions: f.deletions,
                    lines: []
                  }))
                }
              })
            })
            .catch((error) => {
              options.onError?.(
                'Failed to project worktree diff summary for companion stream',
                error
              )
            })
        }
      } else if (message.status === 'error') {
        toolStatesByMessage.delete(messageId)
        firstFrameFlushed.delete(batchKey)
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
        const mappedStatus = toCompanionStatus(typed.session.state)
        if (mappedStatus === 'working') activeWorkingCount += 1
        else if (activeWorkingCount > 0) activeWorkingCount -= 1
        options.publish(mapped.id, 'status_change', {
          status: mappedStatus,
          summary: mapped.title,
          reason: typed.reason,
          session: mapped
        })
        options.publish(mapped.id, 'live_activity_update', {
          activeWorkerCount: Math.max(0, activeWorkingCount),
          pendingCount: latestPendingInboxCount,
          phaseTag: mappedStatus === 'waiting_human' ? 'waiting_approval' : mappedStatus
        })
        return
      }

      if (eventName === INBOX_UPDATED_EVENT && isRecord(payload) && isRecord(payload.item)) {
        const typed = payload as unknown as OrchestrationInboxUpdatedPayload
        const sessionTitle = sessionTitleById.get(typed.item.sessionId) ?? typed.item.sessionId
        const mapped = mapInboxItem(typed.item, sessionTitle)
        latestPendingInboxCount =
          typeof typed.pendingCount === 'number' ? typed.pendingCount : latestPendingInboxCount
        if (typed.reason === 'created') {
          options.publish(mapped.sessionId, 'inbox_created', {
            item: mapped,
            pendingCount: typed.pendingCount
          })
          options.onZeroKnowledgeWake?.({
            eventKind: 'inbox_pending',
            pendingCount: Math.max(1, latestPendingInboxCount),
            activeWorkerCount: Math.max(0, activeWorkingCount),
            phaseTag: 'waiting_approval'
          })
        } else {
          options.publish(mapped.sessionId, 'inbox_resolved', {
            inboxItemId: mapped.id,
            item: mapped,
            pendingCount: typed.pendingCount,
            reason: typed.reason
          })
          if (latestPendingInboxCount === 0) {
            options.onZeroKnowledgeWake?.({
              eventKind: 'badge_clear',
              pendingCount: 0,
              activeWorkerCount: Math.max(0, activeWorkingCount),
              phaseTag: activeWorkingCount > 0 ? 'working' : 'idle'
            })
          }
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
        const mappedStatus = mapWorkspaceStatus(state.status)
        options.publish(state.conversationId, 'status_change', {
          status: mappedStatus,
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

  if (!attachedTransportTap && typeof options.onTaskUpdated === 'function') {
    disposers.push(options.onTaskUpdated(emitTaskUpdate))
  }

  return () => {
    for (const key of [...pendingBatches.keys()]) flushBatch(key)
    for (const dispose of disposers) dispose()
    disposers.length = 0
    sessionTitleById.clear()
    lastWorkspaceStatusById.clear()
    toolStatesByMessage.clear()
    emittedOiuCards.clear()
    firstFrameFlushed.clear()
  }
}
