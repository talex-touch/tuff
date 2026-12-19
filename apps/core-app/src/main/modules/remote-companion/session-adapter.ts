import type {
  CompanionInboxItem,
  CompanionSessionSummary
} from '@talex-touch/utils/remote-companion'
import type {
  OrchestrationAnswerInboxQuestionRequest,
  OrchestrationInboxItem,
  OrchestrationListInboxRequest,
  OrchestrationSendMode,
  OrchestrationSessionSummary
} from '@talex-touch/utils/types/session-orchestration'
import { createHostHumanCaller } from '../session-orchestration/errors'
import { sessionOrchestrationModule } from '../session-orchestration'
import { floatingNotesModule } from '../floating-notes'

export interface RemoteCompanionSessionAdapter {
  listSessions(): Promise<CompanionSessionSummary[]>
  readSession(sessionId: string, view?: 'messages' | 'activity', cursor?: string): Promise<unknown>
  sendSession(
    sessionId: string,
    message: string,
    mode: 'send' | 'steer' | 'queue'
  ): Promise<unknown>
  createSession(input: {
    title: string
    initialPrompt?: string
    executorProfileId?: string
    parentSessionId?: string
    branch?: string
    executor?: string
  }): Promise<unknown>
  cancelSession(sessionId: string, reason?: string): Promise<unknown>
  listInbox(filter?: {
    sessionId?: string
    status?: CompanionInboxItem['status']
  }): Promise<CompanionInboxItem[]>
  resolveInbox(input: {
    inboxItemId: string
    approved?: boolean
    text?: string
    selectedOptions?: string[]
    additionalAutoTurns?: number
  }): Promise<CompanionInboxItem>
  quickCapture(content: string, title?: string): Promise<unknown>
}

function toCompanionStatus(
  state: OrchestrationSessionSummary['state']
): CompanionSessionSummary['status'] {
  if (state === 'working') return 'working'
  if (state === 'waiting_human') return 'waiting_human'
  if (state === 'completed') return 'completed'
  if (state === 'failed' || state === 'cancelled') return 'failed'
  return 'idle'
}

function mapSession(session: OrchestrationSessionSummary): CompanionSessionSummary {
  return {
    id: session.sessionId,
    title: session.title,
    role: session.role,
    executorProfileId: session.executorProfileId,
    executorKind: session.executorKind,
    status: toCompanionStatus(session.state),
    ...(session.parentSessionId ? { parentSessionId: session.parentSessionId } : {}),
    ...(session.worktreeBranch ? { worktreeBranch: session.worktreeBranch } : {}),
    ...(session.projectId ? { projectName: session.projectId } : {}),
    updatedAt: session.updatedAt,
    unreadInboxCount: session.pendingInboxCount
  }
}

function getPayloadString(payload: Record<string, unknown>, key: string): string {
  const value = payload[key]
  return typeof value === 'string' ? value : ''
}

function mapInboxItem(item: OrchestrationInboxItem, sessionTitle: string): CompanionInboxItem {
  const payload =
    item.payload && typeof item.payload === 'object'
      ? (item.payload as Record<string, unknown>)
      : {}
  const question = getPayloadString(payload, 'question')
  const summary = getPayloadString(payload, 'summary') || question || item.kind
  const options = Array.isArray(payload.options)
    ? payload.options
        .filter((value): value is string => typeof value === 'string')
        .map((value) => ({ id: value, label: value }))
    : undefined
  return {
    id: item.id,
    sessionId: item.sessionId,
    sessionTitle,
    ...(item.taskId ? { taskId: item.taskId } : {}),
    kind: item.kind,
    status: item.status,
    title:
      item.kind === 'permission_approval'
        ? 'Permission approval'
        : item.kind === 'human_question'
          ? 'Human question'
          : 'Budget escalation',
    summary,
    ...(getPayloadString(payload, 'toolName')
      ? { command: getPayloadString(payload, 'toolName') }
      : {}),
    ...(getPayloadString(payload, 'workspaceRoot')
      ? { cwd: getPayloadString(payload, 'workspaceRoot') }
      : {}),
    ...(payload.risk === 'read' || payload.risk === 'write' || payload.risk === 'execute'
      ? {
          riskLevel: payload.risk === 'read' ? 'low' : payload.risk === 'write' ? 'medium' : 'high'
        }
      : {}),
    ...(options && options.length > 0 ? { options } : {}),
    ...(typeof payload.multiple === 'boolean' ? { multiple: payload.multiple } : {}),
    ...(item.kind === 'permission_approval' ? { desktopOnly: true } : {}),
    createdAt: item.createdAt
  }
}

export function createOrchestrationSessionAdapter(): RemoteCompanionSessionAdapter {
  return {
    async listSessions() {
      const result = await sessionOrchestrationModule.sessionBus.listSessions(
        createHostHumanCaller(),
        { limit: 500 }
      )
      return result.sessions.map(mapSession)
    },
    async readSession(sessionId, view = 'messages', cursor) {
      return await sessionOrchestrationModule.sessionBus.readSession(createHostHumanCaller(), {
        sessionId,
        view,
        ...(cursor ? { cursor } : {})
      })
    },
    async sendSession(sessionId, message, mode) {
      const orchestrationMode: OrchestrationSendMode = mode === 'send' ? 'auto' : mode
      return await sessionOrchestrationModule.sessionBus.sendSession(createHostHumanCaller(), {
        sessionId,
        message,
        mode: orchestrationMode
      })
    },
    async createSession(input) {
      return await sessionOrchestrationModule.sessionBus.spawnSession(createHostHumanCaller(), {
        title: input.title,
        executorProfileId: input.executorProfileId ?? 'default-pi',
        ...(input.initialPrompt ? { initialPrompt: input.initialPrompt } : {}),
        ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
        role: 'peer'
      })
    },
    async cancelSession(sessionId, reason) {
      const summary = (
        await sessionOrchestrationModule.sessionBus.listSessions(createHostHumanCaller(), {
          limit: 500
        })
      ).sessions.find((item) => item.sessionId === sessionId)
      if (!summary?.activeTaskId) {
        await sessionOrchestrationModule.sessionBus.updateSessionState(
          sessionId,
          { state: 'cancelled', activeRunId: null },
          'state_changed'
        )
        return { sessionId, cancelledTaskIds: [], cancelledRunIds: [] }
      }
      return await sessionOrchestrationModule.taskDag.cancelTask(createHostHumanCaller(), {
        taskId: summary.activeTaskId,
        reason: reason ?? 'Cancelled from mobile companion'
      })
    },
    async listInbox(filter) {
      const request: OrchestrationListInboxRequest = {
        ...(filter?.sessionId ? { sessionId: filter.sessionId } : {}),
        ...(filter?.status ? { status: filter.status } : {}),
        limit: 500
      }
      const result = await sessionOrchestrationModule.humanInbox.listInbox(request)
      const sessions = await this.listSessions()
      const titles = new Map(sessions.map((session) => [session.id, session.title]))
      return result.items.map((item) =>
        mapInboxItem(item, titles.get(item.sessionId) ?? item.sessionId)
      )
    },
    async resolveInbox(input) {
      const item = await sessionOrchestrationModule.humanInbox.getInboxItem(input.inboxItemId)
      if (!item) throw new Error('INBOX_ITEM_NOT_FOUND')
      if (item.kind === 'permission_approval') {
        const result =
          await sessionOrchestrationModule.humanInbox.resolvePermissionApprovalFromHost(
            createHostHumanCaller(),
            {
              inboxItemId: input.inboxItemId,
              approved: input.approved === true
            }
          )
        return mapInboxItem(result.item, item.sessionId)
      }
      if (item.kind === 'budget_escalation') {
        const result = await sessionOrchestrationModule.humanInbox.resolveBudgetEscalation(
          createHostHumanCaller(),
          input.inboxItemId,
          input.additionalAutoTurns
        )
        return mapInboxItem(result, item.sessionId)
      }
      const answer: OrchestrationAnswerInboxQuestionRequest = {
        inboxItemId: input.inboxItemId,
        ...(input.text ? { text: input.text } : {}),
        ...(input.selectedOptions ? { selectedOptions: input.selectedOptions } : {})
      }
      const result = await sessionOrchestrationModule.humanInbox.answerInboxQuestion(
        createHostHumanCaller(),
        answer
      )
      return mapInboxItem(result.item, item.sessionId)
    },
    async quickCapture(content, title) {
      const note = await floatingNotesModule.createNote({
        title: title ?? 'Mobile capture',
        content
      })
      return { id: note.id, title: note.title, createdAt: note.updatedAt }
    }
  }
}
