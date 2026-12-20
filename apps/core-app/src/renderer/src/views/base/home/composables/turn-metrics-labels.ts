import type { TxAiTurnMetrics } from '@talex-touch/intelligence-uikit'
import type { ConversationTurnMeta } from '~/modules/conversation/useHomeConversation'
import { describeTurnReasoning, shortTurnReasoning } from '~/modules/conversation/turn-info-rows'

export type TurnMetricsTranslate = (key: string, params?: Record<string, unknown>) => string

/**
 * Single source of truth for localized `TxAiTurnMetricsCard` labels, shared between
 * per-message footers (`useMessageParts`) and the top-right session metrics menu
 * (`HomeSessionMetricsMenu`).
 */
export function buildTurnMetricsLabels(t: TurnMetricsTranslate): Record<string, string> {
  return {
    input: t('home.workspace.activity.metrics.input'),
    output: t('home.workspace.activity.metrics.output'),
    total: t('home.workspace.activity.metrics.total'),
    latency: t('home.workspace.activity.metrics.latency'),
    totalLatency: t('home.workspace.activity.metrics.totalLatency'),
    ttft: t('home.workspace.activity.metrics.ttft'),
    speed: t('home.workspace.activity.metrics.speed'),
    model: t('home.workspace.activity.metrics.model'),
    provider: t('home.panel.provider'),
    reasoning: t('home.reasoning.label'),
    coordinator: t('home.workspace.activity.metrics.coordinator'),
    compactions: t('home.panel.compactions'),
    cardTrigger: t('home.workspace.activity.metrics.cardTrigger'),
    sessionTotalTab: t('home.workspace.activity.metrics.sessionTotalTab'),
    currentMessageTab: t('home.workspace.activity.metrics.currentMessageTab'),
    sessionTokens: t('home.workspace.activity.metrics.sessionTokens'),
    messageTokens: t('home.workspace.activity.metrics.messageTokens'),
    modelCalls: t('home.workspace.activity.metrics.modelCalls', { count: '{count}' }),
    modelCallSingle: t('home.workspace.activity.metrics.modelCallSingle'),
    cacheHitRate: t('home.workspace.activity.metrics.cacheHitRate'),
    promptTokensLabel: t('home.workspace.activity.metrics.promptTokensLabel'),
    cacheHit: t('home.workspace.activity.metrics.cacheHit'),
    cacheWrite: t('home.workspace.activity.metrics.cacheWrite'),
    moreParams: t('home.workspace.activity.metrics.moreParams')
  }
}

/**
 * Projects stored `ConversationTurnMeta` into `TxAiTurnMetrics` with localized reasoning labels,
 * keeping `HomeMessageRow`, `HomeTopBar`, and `BrowserTabStrip` on identical metric formatting.
 */
export function toTurnMetrics(
  meta: ConversationTurnMeta | undefined,
  t: TurnMetricsTranslate
): TxAiTurnMetrics | undefined {
  if (!meta) return undefined
  const reasoning = shortTurnReasoning(meta, t) ?? undefined
  const reasoningTitle = describeTurnReasoning(meta, t) ?? undefined
  return {
    ...meta,
    ...(reasoning ? { reasoning } : {}),
    ...(reasoningTitle ? { reasoningTitle } : {})
  }
}
