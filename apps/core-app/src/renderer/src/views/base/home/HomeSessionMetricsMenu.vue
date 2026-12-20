<script lang="ts" name="HomeSessionMetricsMenu" setup>
import type { TxAiTurnMetrics } from '@talex-touch/intelligence-uikit'
import { TxAiTurnMetricsCard } from '@talex-touch/intelligence-uikit'
import { resolveTurnTokenBreakdown } from '@talex-touch/intelligence-uikit/utils'
import { TxDropdownMenu } from '@talex-touch/tuffex/dropdown-menu'
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { buildTurnMetricsLabels } from './composables/turn-metrics-labels'

const props = withDefaults(
  defineProps<{
    sessionMetrics?: TxAiTurnMetrics
    lastTurnMetrics?: TxAiTurnMetrics
    messageCount?: number
    runtimeLabel?: string
    modelLabel?: string
  }>(),
  {
    sessionMetrics: undefined,
    lastTurnMetrics: undefined,
    messageCount: 0,
    runtimeLabel: undefined,
    modelLabel: undefined
  }
)

const { t } = useI18n()

const open = ref(false)
const triggerWrapRef = ref<HTMLElement | null>(null)
let restoreFocusOnClose = false

const metricsLabels = computed(() => buildTurnMetricsLabels(t))

const hasMetrics = computed(() => {
  const session = props.sessionMetrics
  if (session) {
    const sb = resolveTurnTokenBreakdown(session)
    if (sb.hasTokens || sb.modelCalls > 0) return true
  }
  const last = props.lastTurnMetrics
  if (last) {
    const mb = resolveTurnTokenBreakdown(last)
    if (
      mb.hasTokens ||
      mb.modelCalls > 0 ||
      Boolean(
        last.model ||
        last.modelLabel ||
        last.provider ||
        last.reasoning ||
        last.reasoningTitle ||
        last.ttftMs ||
        last.latencyMs ||
        last.compactions ||
        last.coordinator
      )
    ) {
      return true
    }
  }
  return false
})

function onPanelKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    restoreFocusOnClose = true
    open.value = false
  }
}

watch(open, (isOpen) => {
  if (isOpen) {
    restoreFocusOnClose = false
    return
  }
  if (restoreFocusOnClose) {
    void nextTick(() => triggerWrapRef.value?.querySelector('button')?.focus())
  }
})
</script>

<template>
  <TxDropdownMenu
    v-model="open"
    placement="bottom-end"
    :min-width="308"
    :max-height="540"
    :panel-radius="14"
    :panel-padding="14"
    initial-focus="none"
  >
    <template #trigger>
      <!-- display: contents — wrapper exists so Escape closing returns focus to the trigger button. -->
      <span ref="triggerWrapRef" class="HomeSessionMetricsMenu-TriggerWrap">
        <slot name="trigger" :open="open">
          <button
            type="button"
            class="HomeSessionMetricsMenu-FallbackTrigger"
            aria-haspopup="menu"
            :aria-expanded="open"
            :aria-label="t('home.header.sessionMetrics.trigger')"
            :title="t('home.header.sessionMetrics.trigger')"
            data-testid="session-metrics-trigger"
          >
            <span class="i-ri-bar-chart-box-line" aria-hidden="true" />
          </button>
        </slot>
      </span>
    </template>

    <div
      class="HomeSessionMetricsMenu"
      role="group"
      :aria-label="t('home.header.sessionMetrics.trigger')"
      data-testid="session-metrics-popover"
      @keydown="onPanelKeydown"
    >
      <TxAiTurnMetricsCard
        v-if="hasMetrics"
        :metrics="props.lastTurnMetrics"
        :session-metrics="props.sessionMetrics"
        :labels="metricsLabels"
      />

      <div v-else class="HomeSessionMetricsMenu-Empty" data-testid="session-metrics-empty">
        <div class="HomeSessionMetricsMenu-EmptyHeader">
          <span class="HomeSessionMetricsMenu-EmptyTitle">
            {{ t('home.workspace.activity.metrics.sessionTokens') }}
          </span>
          <span class="HomeSessionMetricsMenu-EmptyCalls">
            {{ t('home.header.sessionMetrics.noCalls') }}
          </span>
        </div>

        <div class="HomeSessionMetricsMenu-EmptyBanner">
          <div class="HomeSessionMetricsMenu-EmptyBannerHead">
            <span class="HomeSessionMetricsMenu-EmptyIcon" aria-hidden="true">
              <span class="i-ri-bar-chart-box-line" />
            </span>
            <span>{{ t('home.header.sessionMetrics.emptyTitle') }}</span>
          </div>
          <p class="HomeSessionMetricsMenu-EmptyDesc">{{ t('home.panel.noTurn') }}</p>
        </div>

        <dl class="HomeSessionMetricsMenu-MetaList">
          <div class="HomeSessionMetricsMenu-MetaRow">
            <dt class="HomeSessionMetricsMenu-MetaKey">{{ t('home.panel.messages') }}</dt>
            <dd class="HomeSessionMetricsMenu-MetaVal" data-testid="session-metrics-empty-count">
              {{ props.messageCount }}
            </dd>
          </div>
          <div v-if="props.runtimeLabel" class="HomeSessionMetricsMenu-MetaRow">
            <dt class="HomeSessionMetricsMenu-MetaKey">
              {{ t('home.header.sessionMetrics.runtime') }}
            </dt>
            <dd class="HomeSessionMetricsMenu-MetaVal" :title="props.runtimeLabel">
              {{ props.runtimeLabel }}
            </dd>
          </div>
          <div v-if="props.modelLabel" class="HomeSessionMetricsMenu-MetaRow">
            <dt class="HomeSessionMetricsMenu-MetaKey">{{ t('home.panel.model') }}</dt>
            <dd
              class="HomeSessionMetricsMenu-MonoVal HomeSessionMetricsMenu-MetaVal"
              :title="props.modelLabel"
            >
              {{ props.modelLabel }}
            </dd>
          </div>
        </dl>
      </div>
    </div>
  </TxDropdownMenu>
</template>

<style lang="scss" scoped>
.HomeSessionMetricsMenu-TriggerWrap {
  display: contents;
}

.HomeSessionMetricsMenu-FallbackTrigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-muted);
  font-size: 16px;
  cursor: pointer;

  &:hover {
    background: var(--shell-surface-2);
    color: var(--shell-text-primary);
  }

  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--shell-focus-ring);
  }
}

.HomeSessionMetricsMenu {
  width: 292px;
  max-width: 100%;
  color: var(--shell-text-primary);
}

.HomeSessionMetricsMenu-Empty {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.HomeSessionMetricsMenu-EmptyHeader {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.HomeSessionMetricsMenu-EmptyTitle {
  font-size: var(--shell-fs-md);
  font-weight: var(--shell-font-weight-semibold);
  color: var(--shell-text-primary);
  line-height: 1.3;
}

.HomeSessionMetricsMenu-EmptyCalls {
  font-size: var(--shell-fs-sm);
  color: var(--shell-text-muted);
  white-space: nowrap;
}

.HomeSessionMetricsMenu-EmptyBanner {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 12px;
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--shell-border) 85%, transparent);
}

.HomeSessionMetricsMenu-EmptyBannerHead {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--shell-fs-body);
  font-weight: var(--shell-font-weight-semibold);
  color: var(--shell-text-primary);
}

.HomeSessionMetricsMenu-EmptyIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 15px;
  color: var(--shell-primary);
}

.HomeSessionMetricsMenu-EmptyDesc {
  margin: 0;
  font-size: var(--shell-fs-sm);
  color: var(--shell-text-muted);
  line-height: 1.5;
}

.HomeSessionMetricsMenu-MetaList {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
}

.HomeSessionMetricsMenu-MetaRow {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  font-size: var(--shell-fs-sm);
  line-height: 1.45;
}

.HomeSessionMetricsMenu-MetaKey {
  flex: none;
  color: var(--shell-text-muted);
}

.HomeSessionMetricsMenu-MetaVal {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--shell-text-primary);
}

.HomeSessionMetricsMenu-MonoVal {
  font-family: var(--shell-font-mono);
  font-size: var(--shell-fs-caption);
}
</style>
