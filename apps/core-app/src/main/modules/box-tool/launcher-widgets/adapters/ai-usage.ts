import type {
  LauncherWidgetAdapter,
  LauncherWidgetTone
} from '@talex-touch/utils/core-box/launcher-widgets'
import type { UsageLimitsStatus } from '@talex-touch/utils/transport/sdk/domains/intelligence'
import type { UsageDelta } from '../../../ai/usage-ledger/global-deltas'
import type { LauncherWidgetNavigator } from '../host-navigation'
import {
  createStatusWidgetSnapshot,
  defineLauncherWidget
} from '@talex-touch/utils/core-box/launcher-widgets'
import {
  dayPeriod,
  localDayKey,
  localMonthKey,
  monthPeriod
} from '../../../ai/usage-ledger/local-period'

export interface AiUsageBackend {
  buildUsageLimitsStatus: (now: number) => Promise<UsageLimitsStatus>
  readGlobalUsage: (periods: readonly string[]) => Promise<Map<string, UsageDelta>>
}

export interface AiUsageAdapterDeps {
  navigator: LauncherWidgetNavigator
  backend?: AiUsageBackend
  now?: () => number
}

function createDefaultAiUsageBackend(): AiUsageBackend {
  return {
    async buildUsageLimitsStatus(now) {
      const { buildUsageLimitsStatus } = await import('../../../ai/usage-ledger/usage-limits')
      return await buildUsageLimitsStatus(now)
    },
    async readGlobalUsage(periods) {
      const { intelligenceAuditLogger } = await import('../../../ai/intelligence-audit-logger')
      return await intelligenceAuditLogger.readGlobalUsage(periods)
    }
  }
}

function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0 tok'
  if (tokens < 1_000) return `${Math.round(tokens)} tok`
  if (tokens < 1_000_000) return `${(tokens / 1_000).toFixed(tokens >= 100_000 ? 0 : 1)}K tok`
  return `${(tokens / 1_000_000).toFixed(2)}M tok`
}

function formatUsd(cost: number): string {
  if (!Number.isFinite(cost) || cost <= 0) return '$0.00'
  return cost >= 10 ? `$${cost.toFixed(1)}` : `$${cost.toFixed(2)}`
}

function formatResetDuration(msRemaining: number): string {
  const totalMinutes = Math.max(1, Math.ceil(msRemaining / 60_000))
  if (totalMinutes < 60) return `${totalMinutes}m`
  const hours = Math.floor(totalMinutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  return `${days}d`
}

function summarizeUsageDetail(delta: UsageDelta | undefined): string {
  if (!delta || (delta.totalTokens === 0 && delta.requestCount === 0 && delta.totalCost === 0)) {
    return '0 req'
  }
  const parts: string[] = []
  if (delta.totalTokens > 0) parts.push(formatCompactTokens(delta.totalTokens))
  if (delta.totalCost > 0) parts.push(formatUsd(delta.totalCost))
  if (parts.length === 0) parts.push(`${delta.requestCount} req`)
  return parts.join(' · ')
}

export function createAiUsageAdapter(deps: AiUsageAdapterDeps): LauncherWidgetAdapter<'ai-usage'> {
  const backend = deps.backend ?? createDefaultAiUsageBackend()
  const now = deps.now ?? Date.now

  return defineLauncherWidget({
    widgetType: 'ai-usage',
    async readSnapshot(ctx) {
      const timestamp = now()
      const dayKey = dayPeriod(localDayKey(timestamp))
      const monthKey = monthPeriod(localMonthKey(timestamp))
      const safePage = Math.abs(Math.floor(ctx.pageIndex)) % 2
      const period: 'day' | 'month' = safePage === 0 ? 'day' : 'month'
      const periodLabelKey =
        period === 'day' ? 'corebox.widgets.labels.today' : 'corebox.widgets.labels.month'

      try {
        const [limitsStatus, globalUsage] = await Promise.all([
          backend.buildUsageLimitsStatus(timestamp),
          backend.readGlobalUsage([dayKey, monthKey])
        ])

        const periodDelta = globalUsage.get(period === 'day' ? dayKey : monthKey)
        const periodLimitItems = limitsStatus.items.filter((item) => item.period === period)
        const bindingItem = periodLimitItems.reduce<(typeof periodLimitItems)[number] | null>(
          (best, candidate) => {
            if (!best || candidate.ratio > best.ratio) return candidate
            return best
          },
          null
        )

        const actions = [
          {
            id: 'open-ai-usage',
            labelKey: 'corebox.widgets.actions.openAiUsage',
            icon: 'i-ri-pie-chart-2-line'
          },
          {
            id: 'refresh',
            labelKey: 'corebox.widgets.actions.refresh',
            icon: 'i-ri-refresh-line'
          }
        ]

        if (bindingItem) {
          const percent = Math.max(0, Math.min(100, Math.round(bindingItem.ratio * 100)))
          const tone: LauncherWidgetTone =
            bindingItem.state === 'reached'
              ? 'danger'
              : bindingItem.state === 'warn'
                ? 'warning'
                : 'primary'
          return {
            cardId: ctx.cardId,
            widgetType: 'ai-usage',
            status: 'ready',
            updatedAt: timestamp,
            pageIndex: safePage,
            pageCount: 2,
            body: {
              kind: 'gauge',
              percent,
              valueText: `${percent}%`,
              periodLabelKey,
              detailText: summarizeUsageDetail(periodDelta),
              resetText: formatResetDuration(Math.max(0, bindingItem.resetsAt - timestamp)),
              tone
            },
            primaryAction: {
              id: 'open-ai-usage',
              labelKey: 'corebox.widgets.actions.openAiUsage'
            },
            actions
          }
        }

        // Strict honesty: when no limit is configured for this period, percent MUST be null.
        const valueText =
          periodDelta && periodDelta.totalTokens > 0
            ? formatCompactTokens(periodDelta.totalTokens)
            : periodDelta && periodDelta.totalCost > 0
              ? formatUsd(periodDelta.totalCost)
              : `${periodDelta?.requestCount ?? 0} req`

        return {
          cardId: ctx.cardId,
          widgetType: 'ai-usage',
          status: 'ready',
          updatedAt: timestamp,
          pageIndex: safePage,
          pageCount: 2,
          body: {
            kind: 'gauge',
            percent: null,
            valueText,
            periodLabelKey,
            detailKey: 'corebox.widgets.labels.noLimitSet',
            tone: 'default'
          },
          primaryAction: {
            id: 'open-ai-usage',
            labelKey: 'corebox.widgets.actions.openAiUsage'
          },
          actions
        }
      } catch {
        return createStatusWidgetSnapshot({
          cardId: ctx.cardId,
          widgetType: 'ai-usage',
          source: 'builtin',
          status: 'degraded',
          reasonCode: 'AI_USAGE_READ_FAILED',
          reasonMessageKey: 'corebox.widgets.degraded.aiUsageReadFailed',
          ctaActionId: 'open-ai-usage',
          ctaLabelKey: 'corebox.widgets.actions.openAiUsage',
          updatedAt: timestamp
        })
      }
    },
    invokeAction(_ctx, actionId) {
      if (actionId === 'open-ai-usage') {
        const opened = deps.navigator.openDestination('settings-audit')
        return opened
          ? { ok: true, closeCoreBox: true }
          : {
              ok: false,
              code: 'WINDOW_UNAVAILABLE',
              messageKey: 'corebox.widgets.feedback.windowUnavailable'
            }
      }
      if (actionId === 'refresh') {
        return {
          ok: true,
          messageKey: 'corebox.widgets.feedback.refreshed'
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
