<script setup lang="ts" name="PluginHostTicker">
import type { TuffHostTicker, TuffHostTickerFormat } from '@talex-touch/utils/core-box'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHostClock } from './useHostClock'

const props = withDefaults(
  defineProps<{
    ticker: TuffHostTicker
    compact?: boolean
  }>(),
  {
    compact: false
  }
)

const { t } = useI18n()
const { now, reducedMotion } = useHostClock()

const RING_RADIUS = 6.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

function formatDuration(totalSeconds: number, format: TuffHostTickerFormat): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds))
  if (format === 'seconds') {
    return `${safeSeconds}s`
  }

  const hours = Math.floor(safeSeconds / 3600)
  const minutes = Math.floor((safeSeconds % 3600) / 60)
  const seconds = safeSeconds % 60
  const pad = (value: number): string => String(value).padStart(2, '0')

  if (format === 'hh:mm:ss' || hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
  }
  return `${pad(minutes)}:${pad(seconds)}`
}

const countdownState = computed(() => {
  const target = props.ticker.targetEpochMs ?? 0
  const remainingMs = Math.max(0, target - now.value)
  const remainingSec = remainingMs === 0 ? 0 : Math.ceil(remainingMs / 1000)
  const completed = remainingMs <= 0
  const urgent = !completed && remainingMs <= 10_000
  const text = completed
    ? props.ticker.completedLabel || t('corebox.declarative.tickerCompleted')
    : formatDuration(remainingSec, props.ticker.format ?? 'mm:ss')
  return { completed, urgent, text }
})

const elapsedText = computed(() => {
  const startedAt = props.ticker.startedAtMs ?? now.value
  const elapsedSec = Math.max(0, Math.floor((now.value - startedAt) / 1000))
  return formatDuration(elapsedSec, props.ticker.format ?? 'mm:ss')
})

const totpState = computed(() => {
  const periodSec = Math.max(1, props.ticker.periodSec ?? 30)
  const periodMs = periodSec * 1000
  const elapsedInPeriodMs = ((now.value % periodMs) + periodMs) % periodMs
  const remainingMs = periodMs - elapsedInPeriodMs
  const remainingSec = Math.max(1, Math.min(periodSec, Math.ceil(remainingMs / 1000)))
  const fraction = reducedMotion.value
    ? remainingSec / periodSec
    : Math.max(0, Math.min(1, remainingMs / periodMs))
  const dashOffset = RING_CIRCUMFERENCE * (1 - fraction)
  const urgent = remainingSec <= Math.min(5, Math.ceil(periodSec / 5))
  const text = formatDuration(remainingSec, props.ticker.format ?? 'seconds')

  return {
    periodSec,
    remainingSec,
    dashOffset,
    urgent,
    text
  }
})

const isUrgent = computed(() => {
  if (props.ticker.kind === 'totp-period') return totpState.value.urgent
  if (props.ticker.kind === 'countdown') return countdownState.value.urgent
  return false
})

const isCompleted = computed(
  () => props.ticker.kind === 'countdown' && countdownState.value.completed
)

const displayText = computed(() => {
  if (props.ticker.kind === 'totp-period') return totpState.value.text
  if (props.ticker.kind === 'elapsed') return elapsedText.value
  return countdownState.value.text
})
</script>

<template>
  <span
    class="PluginHostTicker"
    :class="{
      'is-compact': compact,
      'is-urgent': isUrgent,
      'is-completed': isCompleted,
      'is-totp': ticker.kind === 'totp-period'
    }"
    :data-ticker-kind="ticker.kind"
  >
    <svg
      v-if="ticker.kind === 'totp-period'"
      class="PluginHostTicker-Ring"
      viewBox="0 0 18 18"
      width="16"
      height="16"
      aria-hidden="true"
    >
      <circle
        class="PluginHostTicker-RingTrack"
        cx="9"
        cy="9"
        :r="RING_RADIUS"
        fill="none"
        stroke-width="1.75"
      />
      <circle
        class="PluginHostTicker-RingProgress"
        cx="9"
        cy="9"
        :r="RING_RADIUS"
        fill="none"
        stroke-width="1.75"
        stroke-linecap="round"
        :stroke-dasharray="RING_CIRCUMFERENCE"
        :stroke-dashoffset="totpState.dashOffset"
      />
    </svg>
    <span v-if="ticker.label && !compact" class="PluginHostTicker-Label">
      {{ ticker.label }}
    </span>
    <span class="PluginHostTicker-Value">{{ displayText }}</span>
  </span>
</template>

<style scoped lang="scss">
.PluginHostTicker {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-fill-color-lighter);
  color: var(--tx-text-color-primary);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;

  &.is-compact {
    height: 20px;
    padding: 0 5px;
    gap: 4px;
  }

  &.is-urgent {
    border-color: color-mix(in srgb, var(--tx-color-warning) 40%, var(--tx-border-color-lighter));
    color: var(--tx-color-warning);
  }

  &.is-completed {
    color: var(--tx-text-color-secondary);
  }
}

.PluginHostTicker-Ring {
  display: block;
  flex: none;
  transform: rotate(-90deg);
}

.PluginHostTicker-RingTrack {
  stroke: color-mix(in srgb, var(--tx-text-color-secondary) 22%, transparent);
}

.PluginHostTicker-RingProgress {
  stroke: currentColor;
}

.PluginHostTicker-Label {
  color: var(--tx-text-color-secondary);
  font-weight: 500;
}

.PluginHostTicker-Value {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: 0.01em;
}
</style>
