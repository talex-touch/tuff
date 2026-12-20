import type { Ref } from 'vue'
import type { ModelChoice } from '~/modules/conversation/useModelOptions'
import type {
  ConversationMessage,
  ConversationTurnMeta
} from '~/modules/conversation/useHomeConversation'
import {
  estimateAiTranscriptTokens,
  useThinkingTicker
} from '@talex-touch/intelligence-uikit/utils'
import { contextOccupancyTokens as calcContextOccupancyTokens } from '@talex-touch/pi-desktop-reuse/context-usage'
import { computed } from 'vue'
import { buildActivityTurns } from '~/modules/conversation/workspace-activity'
import { toHomeModelLimits } from '~/modules/conversation/workspace-panel'
import {
  contextPercent,
  deriveRunStep,
  formatWindow,
  lastReportedTurn
} from '../composer/run-status'

export interface UseHomeRunTelemetryOptions {
  messages: Ref<ConversationMessage[]>
  isStreaming: Ref<boolean>
  resolvedChoice: Ref<ModelChoice | null | undefined>
  locale: Ref<string>
}

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000

/**
 * Formats a token count into lowercase compact context units (`0`, `950`, `345k`, `1m`, `1.5m`)
 * matching the header context meter readout (`345k / 1m`, `0 / 128k`).
 */
export function formatCompactContextTokens(tokens?: number): string {
  if (tokens === undefined || !Number.isFinite(tokens) || tokens <= 0) return '0'
  return formatWindow(tokens).toLowerCase() || '0'
}

/** Formats `<used> / <window>` (e.g. `345k / 1m`, `0 / 128k`). */
export function formatContextUsageText(usedTokens?: number, windowTokens?: number): string {
  const used = formatCompactContextTokens(usedTokens)
  const total =
    windowTokens !== undefined && Number.isFinite(windowTokens) && windowTokens > 0
      ? formatCompactContextTokens(windowTokens)
      : formatCompactContextTokens(DEFAULT_CONTEXT_WINDOW_TOKENS)
  return `${used} / ${total}`
}

/**
 * Derives live turn telemetry for Home's run dock, side panel, header workspace context, and
 * message context: active step, thinking ticker, activity turns, routed model limits, and
 * context-window occupancy.
 */
export function useHomeRunTelemetry(options: UseHomeRunTelemetryOptions) {
  const activityTurns = computed(() => buildActivityTurns(options.messages.value))

  const modelLimits = computed(() => toHomeModelLimits(options.resolvedChoice.value?.binding))

  const streamingAssistant = computed(() => {
    const last = options.messages.value[options.messages.value.length - 1]
    return last?.role === 'assistant' && last.status === 'streaming' ? last : undefined
  })

  const runStartedAt = computed(() => streamingAssistant.value?.createdAt)

  const runStep = computed(() => deriveRunStep(streamingAssistant.value?.parts))

  const isThinkingActive = computed(() => {
    if (!options.isStreaming.value) return false
    const step = runStep.value
    return step.kind === 'waiting' || (step.kind === 'thinking' && !step.title)
  })

  const thinkingTicker = useThinkingTicker({
    active: isThinkingActive,
    locale: options.locale
  })

  const contextWindowTokens = computed(
    () => modelLimits.value.contextWindow?.value ?? DEFAULT_CONTEXT_WINDOW_TOKENS
  )

  const contextOccupancyTokens = computed(() => {
    const turn = lastReportedTurn(options.messages.value) as ConversationTurnMeta | undefined
    let occupancy = turn
      ? calcContextOccupancyTokens({
          inputTokens: turn.promptTokens ?? 0,
          outputTokens: turn.completionTokens ?? 0,
          totalTokens: turn.totalTokens ?? 0
        })
      : 0
    if (occupancy <= 0 && options.messages.value.length > 0) {
      occupancy = estimateAiTranscriptTokens(options.messages.value)
    }
    return occupancy
  })

  const contextShare = computed(() =>
    contextPercent(contextOccupancyTokens.value, contextWindowTokens.value)
  )

  const contextWindowText = computed(() => formatWindow(contextWindowTokens.value))

  const contextUsageText = computed(() =>
    formatContextUsageText(contextOccupancyTokens.value, contextWindowTokens.value)
  )

  return {
    activityTurns,
    modelLimits,
    streamingAssistant,
    runStartedAt,
    runStep,
    thinkingTicker,
    contextOccupancyTokens,
    contextWindowTokens,
    contextShare,
    contextWindowText,
    contextUsageText
  }
}
