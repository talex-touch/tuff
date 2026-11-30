<script setup lang="ts">
import { TxFlatRadio, TxFlatRadioItem } from '@talex-touch/tuffex/flat-radio'
import { computed, ref, useId, watch } from 'vue'
import type { TxAiTurnMetrics } from '../../types'
import {
  calculateTokenSpeed,
  formatCacheHitRate,
  formatCompactMetricTokens,
  formatMetricLatency,
  resolveTurnTokenBreakdown,
  splitTurnModelLabel,
} from '../../utils/turn-metrics'

defineOptions({ name: 'TxAiTurnMetricsCard' })

const props = withDefaults(defineProps<{
  metrics?: TxAiTurnMetrics
  sessionMetrics?: TxAiTurnMetrics
  labels?: Record<string, string>
}>(), {
  metrics: undefined,
  sessionMetrics: undefined,
  labels: () => ({}),
})

type MetricsScope = 'session' | 'message'

const uid = useId()
const morePanelId = `tx-ai-metrics-more-${uid}`

const resolvedLabels = computed<Record<string, string>>(() => ({
  sessionTotalTab: 'Session total',
  currentMessageTab: 'Current message',
  sessionTokens: 'Session tokens',
  messageTokens: 'Message tokens',
  modelCalls: '{count} model calls',
  modelCallSingle: '1 model call',
  cacheHitRate: 'Cache hit rate',
  total: 'Total',
  promptTokensLabel: 'Prompt Token',
  input: 'Input',
  cacheHit: 'Cache hit',
  cacheWrite: 'Cache write',
  output: 'Output',
  moreParams: 'More parameters',
  model: 'Model',
  provider: 'Provider',
  reasoning: 'Reasoning',
  speed: 'Speed',
  speedUnit: 't/s',
  ttft: 'First token (TTFT)',
  totalLatency: 'Total latency',
  coordinator: 'Coordinator',
  compactions: 'Compactions',
  ...props.labels,
}))

const messageBreakdown = computed(() => resolveTurnTokenBreakdown(props.metrics))
const sessionBreakdown = computed(() =>
  props.sessionMetrics ? resolveTurnTokenBreakdown(props.sessionMetrics) : null,
)
const hasSessionTab = computed(() =>
  Boolean(sessionBreakdown.value && (sessionBreakdown.value.hasTokens || sessionBreakdown.value.modelCalls > 0)),
)

const activeScope = ref<MetricsScope>(hasSessionTab.value ? 'session' : 'message')
const moreOpen = ref(false)

watch(hasSessionTab, (available) => {
  if (!available && activeScope.value === 'session') {
    activeScope.value = 'message'
  }
})

const effectiveScope = computed<MetricsScope>(() =>
  hasSessionTab.value ? activeScope.value : 'message',
)

const activeBreakdown = computed(() =>
  effectiveScope.value === 'session' && sessionBreakdown.value
    ? sessionBreakdown.value
    : messageBreakdown.value,
)

const headerTitle = computed(() =>
  effectiveScope.value === 'session'
    ? resolvedLabels.value.sessionTokens
    : resolvedLabels.value.messageTokens,
)

const callsLabel = computed(() => {
  const count = activeBreakdown.value.modelCalls
  if (count <= 0) return ''
  if (
    count === 1
    && (props.labels?.modelCallSingle !== undefined || props.labels?.modelCalls === undefined)
  ) {
    return (resolvedLabels.value.modelCallSingle || '1 model call').replace('{count}', '1')
  }
  const template = resolvedLabels.value.modelCalls || '{count} model calls'
  return template.replace('{count}', String(count))
})

const cacheHitRateText = computed(() => formatCacheHitRate(activeBreakdown.value.cacheHitRate))
const totalTokensText = computed(() =>
  activeBreakdown.value.totalTokens > 0
    ? formatCompactMetricTokens(activeBreakdown.value.totalTokens)
    : '--',
)
const promptTokensText = computed(() =>
  activeBreakdown.value.promptTokens > 0
    ? formatCompactMetricTokens(activeBreakdown.value.promptTokens)
    : '--',
)

interface TokenSegmentItem {
  key: 'input' | 'cacheRead' | 'cacheWrite' | 'output'
  label: string
  count: number
  display: string
  muted: boolean
  title: string
}

const legendItems = computed<TokenSegmentItem[]>(() => {
  const b = activeBreakdown.value
  return [
    {
      key: 'input',
      label: resolvedLabels.value.input,
      count: b.inputTokens,
      display: b.hasTokens ? formatCompactMetricTokens(b.inputTokens) : '--',
      muted: !b.hasTokens,
      title: `${resolvedLabels.value.input}: ${b.inputTokens.toLocaleString()}`,
    },
    {
      key: 'cacheRead',
      label: resolvedLabels.value.cacheHit,
      count: b.cacheReadTokens,
      display: b.cacheReadTokens > 0 ? formatCompactMetricTokens(b.cacheReadTokens) : '--',
      muted: b.cacheReadTokens <= 0,
      title: `${resolvedLabels.value.cacheHit}: ${b.cacheReadTokens.toLocaleString()}`,
    },
    {
      key: 'cacheWrite',
      label: resolvedLabels.value.cacheWrite,
      count: b.cacheWriteTokens,
      display: b.cacheWriteTokens > 0 ? formatCompactMetricTokens(b.cacheWriteTokens) : '--',
      muted: b.cacheWriteTokens <= 0,
      title: `${resolvedLabels.value.cacheWrite}: ${b.cacheWriteTokens.toLocaleString()}`,
    },
    {
      key: 'output',
      label: resolvedLabels.value.output,
      count: b.outputTokens,
      display: b.outputTokens > 0 ? formatCompactMetricTokens(b.outputTokens) : (b.hasTokens ? '0' : '--'),
      muted: !b.hasTokens,
      title: `${resolvedLabels.value.output}: ${b.outputTokens.toLocaleString()}`,
    },
  ]
})

const barSegments = computed(() => legendItems.value.filter(item => item.count > 0))

const barAriaLabel = computed(() =>
  legendItems.value.map(item => `${item.label} ${item.display}`).join(', '),
)

interface ParameterRow {
  key: string
  label: string
  value: string
  prefix?: string
  title?: string
  selectable?: boolean
}

const parameterRows = computed<ParameterRow[]>(() => {
  const rows: ParameterRow[] = []
  const m = props.metrics
  const modelRaw = m?.modelLabel || m?.model || ''

  if (modelRaw) {
    const parts = splitTurnModelLabel(modelRaw)
    rows.push({
      key: 'model',
      label: resolvedLabels.value.model,
      prefix: parts.prefix || undefined,
      value: parts.name,
      title: m?.model && m?.modelLabel && m.model !== m.modelLabel ? `${m.modelLabel} (${m.model})` : modelRaw,
      selectable: true,
    })
  }

  const reasoningText = m?.reasoning || m?.reasoningTitle
  if (reasoningText) {
    rows.push({
      key: 'reasoning',
      label: resolvedLabels.value.reasoning,
      value: reasoningText,
      title: m?.reasoningTitle || reasoningText,
    })
  }

  if (m?.provider) {
    rows.push({
      key: 'provider',
      label: resolvedLabels.value.provider,
      value: m.provider,
      title: m.provider,
      selectable: true,
    })
  }

  const speed = m ? calculateTokenSpeed({ meta: m }) : null
  if (speed !== null) {
    const speedValue = `${speed} ${resolvedLabels.value.speedUnit || 't/s'}`
    rows.push({
      key: 'speed',
      label: resolvedLabels.value.speed,
      value: speedValue,
    })
  }

  if (m?.ttftMs) {
    rows.push({
      key: 'ttft',
      label: resolvedLabels.value.ttft,
      value: formatMetricLatency(m.ttftMs),
    })
  }

  const latencySource =
    effectiveScope.value === 'session' && props.sessionMetrics?.latencyMs
      ? props.sessionMetrics.latencyMs
      : m?.latencyMs
  if (latencySource) {
    rows.push({
      key: 'latency',
      label: resolvedLabels.value.totalLatency,
      value: formatMetricLatency(latencySource),
    })
  }

  const coordinator = m?.coordinator || resolvedLabels.value.coordinatorFallback
  if (coordinator) {
    rows.push({
      key: 'coordinator',
      label: resolvedLabels.value.coordinator,
      value: coordinator,
    })
  }

  const compactions =
    effectiveScope.value === 'session'
      ? (props.sessionMetrics?.compactions ?? 0)
      : (m?.compactions ?? 0)
  if (compactions > 0) {
    rows.push({
      key: 'compactions',
      label: resolvedLabels.value.compactions,
      value: `×${compactions}`,
    })
  }

  return rows
})

function onScopeChange(value: string | number | Array<string | number>): void {
  if (value === 'session' || value === 'message') {
    activeScope.value = value
  }
}
</script>

<template>
  <div class="tx-ai-metrics-card">
    <TxFlatRadio
      v-if="hasSessionTab"
      :model-value="effectiveScope"
      size="md"
      class="tx-ai-metrics-card__tabs"
      @update:model-value="onScopeChange"
    >
      <TxFlatRadioItem value="session" :label="resolvedLabels.sessionTotalTab" />
      <TxFlatRadioItem value="message" :label="resolvedLabels.currentMessageTab" />
    </TxFlatRadio>

    <template v-if="activeBreakdown.hasTokens">
      <div class="tx-ai-metrics-card__header">
        <span class="tx-ai-metrics-card__title">{{ headerTitle }}</span>
        <span v-if="callsLabel" class="tx-ai-metrics-card__calls">{{ callsLabel }}</span>
      </div>

      <div class="tx-ai-metrics-card__hero">
        <div class="tx-ai-metrics-card__metric">
          <span class="tx-ai-metrics-card__metric-label">{{ resolvedLabels.cacheHitRate }}</span>
          <span class="tx-ai-metrics-card__hit-rate">{{ cacheHitRateText }}</span>
        </div>
        <div class="tx-ai-metrics-card__metric tx-ai-metrics-card__metric--end">
          <span class="tx-ai-metrics-card__metric-label">{{ resolvedLabels.total }}</span>
          <span class="tx-ai-metrics-card__total">{{ totalTokensText }}</span>
        </div>
      </div>

      <div class="tx-ai-metrics-card__breakdown">
        <div class="tx-ai-metrics-card__prompt-line">
          {{ resolvedLabels.promptTokensLabel }} {{ promptTokensText }}
        </div>

        <div class="tx-ai-metrics-card__bar" role="img" :aria-label="barAriaLabel">
          <span
            v-for="seg in barSegments"
            :key="seg.key"
            class="tx-ai-metrics-card__bar-seg"
            :class="`is-${seg.key}`"
            :style="{ flexGrow: seg.count }"
            :title="seg.title"
          />
        </div>

        <div class="tx-ai-metrics-card__legend">
          <div
            v-for="item in legendItems"
            :key="item.key"
            class="tx-ai-metrics-card__legend-item"
            :title="item.title"
          >
            <span class="tx-ai-metrics-card__legend-label">
              <span class="tx-ai-metrics-card__dot" :class="`is-${item.key}`" aria-hidden="true" />
              <span>{{ item.label }}</span>
            </span>
            <span
              class="tx-ai-metrics-card__legend-value"
              :class="{ 'is-muted': item.muted }"
            >{{ item.display }}</span>
          </div>
        </div>
      </div>
    </template>

    <div
      v-if="parameterRows.length > 0"
      class="tx-ai-metrics-card__more"
      :class="{ 'is-standalone': !activeBreakdown.hasTokens }"
    >
      <button
        v-if="activeBreakdown.hasTokens"
        type="button"
        class="tx-ai-metrics-card__more-toggle"
        :aria-expanded="moreOpen"
        :aria-controls="morePanelId"
        @click="moreOpen = !moreOpen"
      >
        <span
          class="tx-ai-metrics-card__chevron i-ri-arrow-right-s-line"
          :class="{ 'is-open': moreOpen }"
          aria-hidden="true"
        />
        <span>{{ resolvedLabels.moreParams }}</span>
      </button>

      <div
        :id="morePanelId"
        class="tx-ai-metrics-card__more-collapse"
        :class="{ 'is-open': !activeBreakdown.hasTokens || moreOpen }"
      >
        <div class="tx-ai-metrics-card__more-inner">
          <dl class="tx-ai-metrics-card__params">
            <div
              v-for="row in parameterRows"
              :key="row.key"
              class="tx-ai-metrics-card__param-row"
              :title="row.title"
            >
              <dt class="tx-ai-metrics-card__param-key">
                {{ row.label }}
              </dt>
              <dd
                class="tx-ai-metrics-card__param-value"
                :class="{ 'is-selectable': row.selectable }"
              >
                <span v-if="row.prefix" class="tx-ai-metrics-card__param-prefix">{{ row.prefix }}</span><span>{{ row.value }}</span>
              </dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.tx-ai-metrics-card {
  // Light-mode calibrated series accents (WCAG AA compliant for large display rate & graphical dots/bars).
  --tx-ai-metrics-input: #6366f1;
  --tx-ai-metrics-cache-hit: #0891b2;
  --tx-ai-metrics-cache-write: #16a34a;
  --tx-ai-metrics-output: #ca8a04;
  --tx-ai-metrics-inset: color-mix(in srgb, var(--tx-fill-color, #f0f2f5) 72%, transparent);

  display: flex;
  flex-direction: column;
  gap: 12px;
  color: var(--tx-text-color-primary, #303133);
  font-size: 13px;
  line-height: 1.4;
}

.dark .tx-ai-metrics-card,
[data-theme='dark'] .tx-ai-metrics-card {
  --tx-ai-metrics-input: #8ea2ff;
  --tx-ai-metrics-cache-hit: #22c1dc;
  --tx-ai-metrics-cache-write: #34d399;
  --tx-ai-metrics-output: #e5be3c;
  --tx-ai-metrics-inset: color-mix(in srgb, var(--tx-fill-color-light, #262727) 82%, transparent);
}

.tx-ai-metrics-card__tabs {
  display: flex;
  width: 100%;
  --tx-flat-radio-height: 32px;
  --tx-flat-radio-padding: 3px;
  --tx-flat-radio-gap: 2px;
  --tx-flat-radio-radius: 10px;
  --tx-flat-radio-item-radius: 7px;
  --tx-flat-radio-font-size: 12px;

  :deep(.tx-flat-radio-item) {
    flex: 1 1 0;
  }
}

.tx-ai-metrics-card__header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.tx-ai-metrics-card__title {
  color: var(--tx-text-color-primary, #303133);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.3;
}

.tx-ai-metrics-card__calls {
  color: var(--tx-text-color-secondary, #909399);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.tx-ai-metrics-card__hero {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--tx-ai-metrics-inset);
}

.tx-ai-metrics-card__metric {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;

  &.tx-ai-metrics-card__metric--end {
    align-items: flex-end;
    text-align: right;
  }
}

.tx-ai-metrics-card__metric-label {
  color: var(--tx-text-color-secondary, #909399);
  font-size: 12px;
  line-height: 1.3;
}

.tx-ai-metrics-card__hit-rate {
  color: var(--tx-ai-metrics-cache-hit);
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.05;
  font-variant-numeric: tabular-nums;
}

.tx-ai-metrics-card__total {
  color: var(--tx-text-color-primary, #303133);
  font-size: 18px;
  font-weight: 600;
  line-height: 1.15;
  font-variant-numeric: tabular-nums;
}

.tx-ai-metrics-card__breakdown {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tx-ai-metrics-card__prompt-line {
  color: var(--tx-text-color-secondary, #909399);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
}

.tx-ai-metrics-card__bar {
  display: flex;
  align-items: stretch;
  gap: 2px;
  width: 100%;
  height: 8px;
  border-radius: 999px;
  overflow: hidden;
  background: color-mix(in srgb, var(--tx-fill-color-darker, #ebeef5) 80%, transparent);
}

.tx-ai-metrics-card__bar-seg {
  flex: 0 1 0%;
  min-width: 3px;
  height: 100%;
  border-radius: 1.5px;

  &.is-input {
    background: var(--tx-ai-metrics-input);
  }

  &.is-cacheRead {
    background: var(--tx-ai-metrics-cache-hit);
  }

  &.is-cacheWrite {
    background: var(--tx-ai-metrics-cache-write);
  }

  &.is-output {
    background: var(--tx-ai-metrics-output);
  }
}

.tx-ai-metrics-card__legend {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px 16px;
}

.tx-ai-metrics-card__legend-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.35;
}

.tx-ai-metrics-card__legend-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--tx-text-color-secondary, #909399);
  white-space: nowrap;
}

.tx-ai-metrics-card__dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 999px;

  &.is-input {
    background: var(--tx-ai-metrics-input);
  }

  &.is-cacheRead {
    background: var(--tx-ai-metrics-cache-hit);
  }

  &.is-cacheWrite {
    background: var(--tx-ai-metrics-cache-write);
  }

  &.is-output {
    background: var(--tx-ai-metrics-output);
  }
}

.tx-ai-metrics-card__legend-value {
  color: var(--tx-text-color-primary, #303133);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;

  &.is-muted {
    color: var(--tx-text-color-secondary, #909399);
    font-weight: 400;
  }
}

.tx-ai-metrics-card__more {
  padding-top: 10px;
  border-top: 1px solid var(--tx-border-color-lighter, #ebeef5);

  &.is-standalone {
    padding-top: 0;
    border-top: none;
  }
}

.tx-ai-metrics-card__more-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  padding: 2px 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--tx-text-color-secondary, #909399);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;

  &:hover {
    color: var(--tx-text-color-primary, #303133);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary, #409eff);
    outline-offset: 2px;
  }
}

.tx-ai-metrics-card__chevron {
  display: inline-flex;
  flex: none;
  font-size: 15px;
  transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);

  &.is-open {
    transform: rotate(90deg);
  }
}

.tx-ai-metrics-card__more-collapse {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows 0.22s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.16s ease;

  &.is-open {
    grid-template-rows: 1fr;
    opacity: 1;
  }
}

.tx-ai-metrics-card__more-inner {
  min-height: 0;
  overflow: hidden;
}

.tx-ai-metrics-card__params {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 8px 0 0;
}

.tx-ai-metrics-card__more.is-standalone .tx-ai-metrics-card__params {
  margin-top: 0;
}

.tx-ai-metrics-card__param-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  line-height: 1.45;
}

.tx-ai-metrics-card__param-key {
  flex: none;
  color: var(--tx-text-color-secondary, #909399);
}

.tx-ai-metrics-card__param-value {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  color: var(--tx-text-color-primary, #303133);
  font-family: var(--shell-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11.5px;
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;

  &.is-selectable {
    white-space: normal;
    overflow-wrap: anywhere;
    word-break: break-word;
    user-select: text;
  }
}

.tx-ai-metrics-card__param-prefix {
  opacity: 0.68;
}

@media (prefers-reduced-motion: reduce) {
  .tx-ai-metrics-card__chevron,
  .tx-ai-metrics-card__more-collapse {
    transition: none;
  }
}
</style>
