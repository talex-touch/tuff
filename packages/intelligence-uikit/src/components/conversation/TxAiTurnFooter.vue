<script setup lang="ts">
import { TxMessageActions } from '@talex-touch/tuffex-ai/message-actions'
import { TxPopover } from '@talex-touch/tuffex/popover'
import { computed, nextTick, ref, watch } from 'vue'
import type { TxAiTurnFooterProps } from '../../types'
import { formatMetricLatency, metricLatencyTitle, resolveTurnTokenBreakdown } from '../../utils/turn-metrics'
import TxAiTurnMetricsCard from './TxAiTurnMetricsCard.vue'

defineOptions({ name: 'TxAiTurnFooter' })
const props = withDefaults(defineProps<TxAiTurnFooterProps>(), {
  resting: false, regenerable: false, speakState: 'idle', branchable: false,
  branching: false, showMetrics: true, motion: 'fade', labels: () => ({}),
})
const emit = defineEmits<{ copy: [text: string]; regenerate: []; speak: []; branch: [] }>()

const metricsOpen = ref(false)
const triggerBtnRef = ref<HTMLButtonElement | null>(null)
let restoreFocusOnClose = false

const metricMessage = computed(() => ({ meta: props.metrics }))
const footerLabels = computed<Record<string, string>>(() => ({
  copy: 'Copy',
  copied: 'Copied',
  regenerate: 'Regenerate',
  speak: 'Read aloud',
  speakStop: 'Stop reading',
  branch: 'Branch from here',
  model: 'Model',
  provider: 'Provider',
  reasoning: 'Reasoning',
  coordinator: 'Coordinator',
  cacheTitle: 'Cached input tokens',
  cardTrigger: 'View model and token usage',
  ...props.labels,
}))

const hasCardMetrics = computed(() => {
  const m = props.metrics
  const session = props.sessionMetrics
  if (
    m?.totalTokens
    || m?.promptTokens
    || m?.completionTokens
    || m?.cacheReadTokens
    || m?.cacheWriteTokens
    || m?.model
    || m?.modelLabel
    || m?.provider
    || m?.reasoning
    || m?.reasoningTitle
    || m?.ttftMs
    || m?.compactions
    || m?.coordinator
    || footerLabels.value.coordinatorFallback
  ) {
    return true
  }
  if (session) {
    const breakdown = resolveTurnTokenBreakdown(session)
    return breakdown.hasTokens || breakdown.modelCalls > 0
  }
  return false
})

const hasMetrics = computed(() => Boolean(props.metrics?.latencyMs || hasCardMetrics.value))

function onCardKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    restoreFocusOnClose = true
  }
}

watch(metricsOpen, (open) => {
  if (open) {
    restoreFocusOnClose = false
    return
  }
  if (restoreFocusOnClose) {
    void nextTick(() => triggerBtnRef.value?.focus())
  }
})
</script>

<template>
  <div
    class="tx-ai-turn-footer"
    :class="{ 'is-resting': resting, 'is-popover-open': metricsOpen }"
    :data-motion="motion"
  >
    <div class="tx-ai-turn-footer-Row">
      <div class="tx-ai-turn-footer-Bar">
        <TxMessageActions
          class="tx-ai-turn-footer-Actions"
          :appear="motion !== 'none'"
          :regenerable="regenerable"
          :speakable="!!content"
          :speak-state="speakState"
          :copy-label="footerLabels.copy"
          :copied-label="footerLabels.copied"
          :regenerate-label="footerLabels.regenerate"
          :speak-label="footerLabels.speak"
          :stop-speak-label="footerLabels.speakStop"
          @regenerate="emit('regenerate')"
          @speak="emit('speak')"
        >
          <button
            v-if="content !== undefined"
            class="tx-message-actions__btn"
            type="button"
            :title="footerLabels.copy"
            :aria-label="footerLabels.copy"
            @click="emit('copy', content ?? '')"
          >
            <span class="i-ri-file-copy-line" aria-hidden="true" />
          </button>
          <button
            v-if="branchable"
            class="tx-message-actions__btn"
            type="button"
            :disabled="branching"
            :title="footerLabels.branch"
            :aria-label="footerLabels.branch"
            @click="emit('branch')"
          >
            <span class="i-ri-git-branch-line" aria-hidden="true" />
          </button>
        </TxMessageActions>

        <!-- 仅保留耗时内联显示，其余模型与用量指标收敛到详情卡片中 -->
        <div
          v-if="showMetrics && hasMetrics"
          class="tx-ai-turn-footer-Metrics"
        >
          <span
            v-if="metrics?.latencyMs"
            class="tx-ai-turn-footer-Tag"
            :title="metricLatencyTitle(metricMessage, footerLabels)"
          >
            <span class="tx-ai-turn-footer-Icon i-ri-time-line" aria-hidden="true" />
            <span>{{ formatMetricLatency(metrics.latencyMs) }}</span>
          </span>

          <TxPopover
            v-if="hasCardMetrics"
            v-model="metricsOpen"
            placement="top-start"
            :width="312"
            :panel-radius="16"
            :panel-padding="14"
            panel-background="refraction"
            panel-shadow="soft"
            :offset="8"
          >
            <template #reference>
              <button
                ref="triggerBtnRef"
                type="button"
                class="tx-ai-turn-footer-MetricsBtn"
                :class="{ 'is-open': metricsOpen }"
                :title="footerLabels.cardTrigger"
                :aria-label="footerLabels.cardTrigger"
                :aria-expanded="metricsOpen"
              >
                <span class="i-ri-bar-chart-box-line" aria-hidden="true" />
              </button>
            </template>

            <div @keydown="onCardKeydown">
              <TxAiTurnMetricsCard
                :metrics="metrics"
                :session-metrics="sessionMetrics"
                :labels="footerLabels"
              />
            </div>
          </TxPopover>
        </div>
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
// The action row takes no space until the message is hovered: a resting thread then reads
// as one block of text instead of text with a gap under every turn. `grid-template-rows:
// 0fr → 1fr` animates to the row's *measured* height, so a footer that wraps onto two lines
// still opens fully — a `max-height` guess would either clip it or leave a gap.
.tx-ai-turn-footer {
  display: grid;
  grid-template-rows: 0fr;
  width: 100%;
  // The parent's flex gap is cancelled while folded; the open row gives it back as padding.
  margin-top: calc(-1 * var(--tx-ai-turn-gap, 0px));
  opacity: 0;
  pointer-events: none;
  transition:
    grid-template-rows 0.32s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.2s ease;
}

// The latest completed turn stays open by default (`resting: false`); earlier turns fold
// cleanly and open on hover, keyboard focus, or while the metrics popover card is open.
// Keep the ancestor hover as a plain descendant selector: `:global(…) .x` makes the scoped
// compiler drop `.x`, so hover never opens it.
.tx-ai-turn-footer:not(.is-resting),
.tx-ai-turn-footer.is-popover-open,
.HomePage-Message:hover .tx-ai-turn-footer,
.tx-ai-message:hover .tx-ai-turn-footer,
.tx-ai-turn:hover .tx-ai-turn-footer,
.tx-ai-turn-footer:focus-within {
  grid-template-rows: 1fr;
  opacity: 1;
  pointer-events: auto;
}

// The row is the grid item that folds to 0. Padding on it would stay as the folded height,
// so the top space sits on the bar inside it.
.tx-ai-turn-footer-Row {
  min-height: 0;
  overflow: hidden;
}

.tx-ai-turn-footer-Bar {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 6px 10px;
  flex-wrap: wrap;
  min-width: 0;
  padding-top: calc(var(--tx-ai-turn-gap, 0px) + 4px);
}

.tx-ai-turn-footer-Actions {
  flex: none;
  margin-top: 0;
}

.tx-ai-turn-footer-Metrics {
  display: inline-flex;
  flex: 0 1 auto;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}

.tx-ai-turn-footer-Tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--shell-text-muted, var(--tx-text-color-secondary));
  font-size: 11px;
  font-family: var(--shell-font-mono, monospace);
  line-height: 1.35;
  user-select: none;

  &:hover {
    color: var(--shell-text, var(--tx-text-color-primary));
  }
}

.tx-ai-turn-footer-Icon {
  flex: none;
}

.tx-ai-turn-footer-MetricsBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--shell-text-muted, var(--tx-text-color-secondary));
  font-size: 14px;
  line-height: 1;
  cursor: pointer;

  &:hover,
  &.is-open {
    background: var(--shell-surface-2, var(--tx-fill-color-light));
    color: var(--shell-text-primary, var(--tx-text-color-primary));
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring, var(--tx-color-primary, #409eff));
    outline-offset: 1px;
  }
}

[data-motion='none'] { transition: none; }
@media (prefers-reduced-motion: reduce) { .tx-ai-turn-footer { transition: none; } }
</style>
