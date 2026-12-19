import type {
  LauncherWidgetActionDescriptor,
  LauncherWidgetAdapter,
  LauncherWidgetListItem
} from '@talex-touch/utils/core-box/launcher-widgets'
import type { StoredConversation } from '../../../conversation/conversation-store'
import type { LauncherWidgetNavigator } from '../host-navigation'
import {
  createStatusWidgetSnapshot,
  defineLauncherWidget
} from '@talex-touch/utils/core-box/launcher-widgets'
import { buildScopedActionId, extractScopedActionSuffix, sanitizeInlineText } from '../text-utils'

const AI_SESSIONS_PAGE_SIZE = 2
const AI_SESSIONS_MAX_TRACKED = 8
const MASKED_PLACEHOLDER = '••••••'

export interface OrchestrationSummaryCounts {
  readonly activeRuns: number
  readonly pendingApprovals: number
}

export interface AiSessionsBackend {
  listConversations: (limit: number) => Promise<StoredConversation[]>
  getOrchestrationSummary: () => Promise<OrchestrationSummaryCounts>
}

export interface AiSessionsAdapterDeps {
  navigator: LauncherWidgetNavigator
  backend?: AiSessionsBackend
  now?: () => number
}

function createDefaultAiSessionsBackend(): AiSessionsBackend {
  return {
    async listConversations(limit) {
      const { listConversations } = await import('../../../conversation/conversation-store')
      return await listConversations(limit)
    },
    async getOrchestrationSummary() {
      try {
        const { sessionOrchestrationModule } = await import('../../../session-orchestration')
        if (!sessionOrchestrationModule.isEnabled()) {
          return { activeRuns: 0, pendingApprovals: 0 }
        }
        const [activeTasks, pendingInbox] = await Promise.all([
          sessionOrchestrationModule.store.listTasks({
            statuses: ['pending', 'ready', 'dispatched', 'waiting_human'],
            limit: 50
          }),
          sessionOrchestrationModule.store.listInboxItems({
            kind: 'permission_approval',
            status: 'pending',
            limit: 50
          })
        ])
        return {
          activeRuns: activeTasks.length,
          pendingApprovals: pendingInbox.items.length
        }
      } catch {
        return { activeRuns: 0, pendingApprovals: 0 }
      }
    }
  }
}

function formatRelativeAge(updatedAt: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - updatedAt) / 1000))
  if (diffSec < 60) return 'now'
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  return `${days}d`
}

export function createAiSessionsAdapter(
  deps: AiSessionsAdapterDeps
): LauncherWidgetAdapter<'ai-sessions'> {
  const backend = deps.backend ?? createDefaultAiSessionsBackend()
  const now = deps.now ?? Date.now

  return defineLauncherWidget({
    widgetType: 'ai-sessions',
    async readSnapshot(ctx) {
      const timestamp = now()
      let conversations: StoredConversation[]
      let orchestration: OrchestrationSummaryCounts = { activeRuns: 0, pendingApprovals: 0 }

      try {
        const [convResult, orchResult] = await Promise.all([
          backend.listConversations(AI_SESSIONS_MAX_TRACKED),
          backend.getOrchestrationSummary().catch(() => ({ activeRuns: 0, pendingApprovals: 0 }))
        ])
        conversations = convResult.slice(0, AI_SESSIONS_MAX_TRACKED)
        orchestration = orchResult
      } catch {
        return createStatusWidgetSnapshot({
          cardId: ctx.cardId,
          widgetType: 'ai-sessions',
          source: 'builtin',
          status: 'degraded',
          reasonCode: 'AI_SESSIONS_READ_FAILED',
          reasonMessageKey: 'corebox.widgets.degraded.aiSessionsReadFailed',
          ctaActionId: 'new-conversation',
          ctaLabelKey: 'corebox.widgets.actions.newConversation',
          updatedAt: timestamp
        })
      }

      const headerBadge =
        orchestration.pendingApprovals > 0
          ? {
              headerBadgeCount: orchestration.pendingApprovals,
              headerBadgeKey: 'corebox.widgets.labels.pendingApprovals',
              headerBadgeTone: 'warning' as const
            }
          : orchestration.activeRuns > 0
            ? {
                headerBadgeCount: orchestration.activeRuns,
                headerBadgeKey: 'corebox.widgets.labels.activeAgents',
                headerBadgeTone: 'primary' as const
              }
            : {}

      if (conversations.length === 0) {
        return {
          cardId: ctx.cardId,
          widgetType: 'ai-sessions',
          status: 'empty',
          updatedAt: timestamp,
          pageIndex: 0,
          pageCount: 1,
          body: {
            kind: 'list',
            items: [],
            ...headerBadge,
            emptyMessageKey: 'corebox.widgets.body.noItems'
          },
          primaryAction:
            orchestration.pendingApprovals > 0
              ? { id: 'open-inbox', labelKey: 'corebox.widgets.actions.openInbox' }
              : { id: 'new-conversation', labelKey: 'corebox.widgets.actions.newConversation' },
          actions: [
            ...(orchestration.pendingApprovals > 0
              ? [
                  {
                    id: 'open-inbox',
                    labelKey: 'corebox.widgets.actions.openInbox',
                    icon: 'i-ri-inbox-line'
                  }
                ]
              : []),
            {
              id: 'new-conversation',
              labelKey: 'corebox.widgets.actions.newConversation',
              icon: 'i-ri-chat-new-line'
            }
          ]
        }
      }

      const pageCount = Math.max(1, Math.ceil(conversations.length / AI_SESSIONS_PAGE_SIZE))
      const safePage = ((Math.floor(ctx.pageIndex) % pageCount) + pageCount) % pageCount
      const pageConversations = conversations.slice(
        safePage * AI_SESSIONS_PAGE_SIZE,
        safePage * AI_SESSIONS_PAGE_SIZE + AI_SESSIONS_PAGE_SIZE
      )

      const items: LauncherWidgetListItem[] = pageConversations.map((conv, idx) => {
        const safeId =
          sanitizeInlineText(conv.id, 120) ||
          `session-${safePage * AI_SESSIONS_PAGE_SIZE + idx + 1}`
        const safeTitle = sanitizeInlineText(conv.title, 120) || safeId
        const actionId = buildScopedActionId(
          'open-conversation',
          conv.id,
          safePage * AI_SESSIONS_PAGE_SIZE + idx
        )
        return {
          id: safeId,
          title: ctx.maskTitles ? MASKED_PLACEHOLDER : safeTitle,
          ...(ctx.maskTitles ? { maskedTitleKey: 'corebox.widgets.labels.maskedSession' } : {}),
          metaText: formatRelativeAge(conv.updatedAt, timestamp),
          icon: 'i-ri-chat-3-line',
          actionId,
          actionPayload: { conversationId: conv.id }
        }
      })

      const first = pageConversations[0]!
      const firstActionId = buildScopedActionId(
        'open-conversation',
        first.id,
        safePage * AI_SESSIONS_PAGE_SIZE
      )
      const primaryAction =
        orchestration.pendingApprovals > 0
          ? { id: 'open-inbox', labelKey: 'corebox.widgets.actions.openInbox' }
          : {
              id: firstActionId,
              labelKey: 'corebox.widgets.actions.openConversation',
              payload: { conversationId: first.id }
            }

      const actions: LauncherWidgetActionDescriptor[] = [
        ...(orchestration.pendingApprovals > 0
          ? [
              {
                id: 'open-inbox',
                labelKey: 'corebox.widgets.actions.openInbox',
                icon: 'i-ri-inbox-line'
              }
            ]
          : []),
        ...pageConversations.map((conv, idx) => {
          const fallbackNumber = `#${safePage * AI_SESSIONS_PAGE_SIZE + idx + 1}`
          const actionLabel = ctx.maskTitles
            ? fallbackNumber
            : sanitizeInlineText(conv.title, 80) ||
              sanitizeInlineText(conv.id, 80) ||
              fallbackNumber
          return {
            id: buildScopedActionId(
              'open-conversation',
              conv.id,
              safePage * AI_SESSIONS_PAGE_SIZE + idx
            ),
            labelKey: 'corebox.widgets.actions.openConversation',
            label: actionLabel,
            icon: 'i-ri-chat-3-line',
            payload: { conversationId: conv.id }
          }
        }),
        {
          id: 'new-conversation',
          labelKey: 'corebox.widgets.actions.newConversation',
          icon: 'i-ri-chat-new-line'
        }
      ]

      return {
        cardId: ctx.cardId,
        widgetType: 'ai-sessions',
        status: 'ready',
        updatedAt: timestamp,
        pageIndex: safePage,
        pageCount,
        body: {
          kind: 'list',
          items,
          ...headerBadge
        },
        primaryAction,
        actions
      }
    },
    invokeAction(_ctx, actionId, payload) {
      const openConvSuffix = extractScopedActionSuffix(actionId, 'open-conversation')
      if (openConvSuffix !== null) {
        const conversationId =
          typeof payload?.conversationId === 'string' && payload.conversationId.trim()
            ? payload.conversationId.trim()
            : openConvSuffix.trim()
        const opened = conversationId
          ? deps.navigator.openConversation(conversationId)
          : deps.navigator.openDestination('home')
        return opened
          ? { ok: true, closeCoreBox: true }
          : {
              ok: false,
              code: 'WINDOW_UNAVAILABLE',
              messageKey: 'corebox.widgets.feedback.windowUnavailable'
            }
      }
      if (actionId === 'open-inbox' || actionId === 'new-conversation') {
        const opened = deps.navigator.openDestination('home')
        return opened
          ? { ok: true, closeCoreBox: true }
          : {
              ok: false,
              code: 'WINDOW_UNAVAILABLE',
              messageKey: 'corebox.widgets.feedback.windowUnavailable'
            }
      }
      return {
        ok: false,
        code: 'ACTION_UNAVAILABLE',
        messageKey: 'corebox.widgets.feedback.actionUnavailable'
      }
    }
  })
}
