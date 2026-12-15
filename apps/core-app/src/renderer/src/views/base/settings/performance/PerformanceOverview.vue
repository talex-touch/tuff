<script setup lang="ts">
import type { PerformanceResourceReport } from '@talex-touch/utils/transport/events/types'
import type { PerformanceHistoryPoint } from './usePerformanceReport'
import { TxProgressBar } from '@talex-touch/tuffex/progress-bar'
import { TxSkeleton } from '@talex-touch/tuffex/skeleton'
import { TxSparkChart } from '@talex-touch/tuffex-charts/spark-chart'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatMemory, formatPercent, formatRate } from './format'

const props = defineProps<{
  report: PerformanceResourceReport | null
  history: PerformanceHistoryPoint[]
  pending: boolean
  skeleton: boolean
}>()

const { t } = useI18n()

const totalCpuSharePercent = computed(() => {
  if (!props.report) return 0
  const share = props.report.totals.cpuPercent / Math.max(1, props.report.logicalCpuCount)
  return Math.min(100, Math.max(0, share))
})

const mainThreadCpuPercent = computed(() => {
  const value = props.report?.mainThread.cpuPercent
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, value))
})

function cpuStatus(percent: number): 'warning' | 'error' | '' {
  if (percent >= 85) return 'error'
  if (percent >= 60) return 'warning'
  return ''
}

const primaryStats = computed(() => [
  {
    key: 'cpu',
    icon: 'i-carbon-chip',
    tone: 'primary' as const,
    value: props.report ? formatPercent(props.report.totals.cpuPercent) : '—',
    meta: props.report
      ? t('settingPerformance.cpuShare', {
          share: formatPercent(totalCpuSharePercent.value),
          cores: props.report.logicalCpuCount
        })
      : t('settingPerformance.cpuNote'),
    barPercent: props.report ? totalCpuSharePercent.value : null,
    barStatus: cpuStatus(totalCpuSharePercent.value)
  },
  {
    key: 'memory',
    icon: 'i-carbon-data-base',
    tone: 'success' as const,
    value: props.report ? formatMemory(props.report.totals.workingSetBytes) : '—',
    meta: '',
    barPercent: null,
    barStatus: '' as const
  },
  {
    key: 'mainThreadCpu',
    icon: 'i-carbon-activity',
    tone: 'warning' as const,
    value: props.report ? formatPercent(props.report.mainThread.cpuPercent) : '—',
    meta: '',
    barPercent:
      props.report?.mainThread.cpuPercent !== null && props.report
        ? mainThreadCpuPercent.value
        : null,
    barStatus: cpuStatus(mainThreadCpuPercent.value)
  }
])

const secondaryStats = computed(() => [
  {
    key: 'wakeups',
    icon: 'i-carbon-pulse',
    value: props.report ? formatRate(props.report.totals.idleWakeupsPerSecond) : '—'
  },
  {
    key: 'processCount',
    icon: 'i-carbon-layers',
    value: props.report ? String(props.report.processes.length) : '—'
  },
  {
    key: 'workerCount',
    icon: 'i-carbon-branch',
    value: props.report ? String(props.report.workers.length) : '—'
  }
])

const trends = computed(() => [
  {
    key: 'cpu',
    tone: 'primary' as const,
    color: 'var(--shell-primary)',
    value: primaryStats.value[0].value,
    data: props.history.map((point) => ({
      time: point.capturedAt / 1000,
      value: point.cpuPercent
    })),
    domain: undefined as [number, number] | undefined
  },
  {
    key: 'memory',
    tone: 'success' as const,
    color: 'var(--shell-success)',
    value: primaryStats.value[1].value,
    data: props.history.map((point) => ({
      time: point.capturedAt / 1000,
      value: point.workingSetBytes
    })),
    domain: undefined as [number, number] | undefined
  },
  {
    key: 'mainThreadCpu',
    tone: 'warning' as const,
    color: 'var(--shell-warning)',
    value: primaryStats.value[2].value,
    data: props.history
      .filter((point) => point.mainThreadCpuPercent !== null)
      .map((point) => ({ time: point.capturedAt / 1000, value: point.mainThreadCpuPercent! })),
    domain: [0, 100] as [number, number]
  }
])
</script>

<template>
  <section class="PerfSection" :aria-label="t('settingPerformance.overview')" :aria-busy="pending">
    <div class="PerfSection-Head">
      <h2 class="PerfSection-Title">{{ t('settingPerformance.overview') }}</h2>
    </div>

    <div class="PerfKpiGrid">
      <article v-for="stat in primaryStats" :key="stat.key" class="PerfKpiCard">
        <div class="PerfKpiCard-Head">
          <span class="PerfKpiCard-Label">{{ t(`settingPerformance.metrics.${stat.key}`) }}</span>
          <span class="PerfKpiCard-Icon" :class="`tone-${stat.tone}`" aria-hidden="true">
            <span :class="stat.icon" />
          </span>
        </div>

        <div class="PerfKpiCard-Value">
          <TxSkeleton v-if="pending && skeleton" width="96px" height="28px" aria-hidden="true" />
          <strong v-else-if="!pending">{{ stat.value }}</strong>
        </div>

        <TxProgressBar
          v-if="!pending && stat.barPercent !== null"
          class="PerfKpiCard-Bar"
          :percentage="stat.barPercent"
          :status="stat.barStatus"
          :aria-label="t(`settingPerformance.metrics.${stat.key}`)"
          height="4px"
        />

        <p v-if="stat.meta" class="PerfKpiCard-Meta">{{ stat.meta }}</p>
      </article>
    </div>

    <div class="PerfSecondaryStrip">
      <div v-for="stat in secondaryStats" :key="stat.key" class="PerfSecondaryStrip-Cell">
        <span class="PerfSecondaryStrip-Label">
          <span class="PerfSecondaryStrip-Icon" :class="stat.icon" aria-hidden="true" />
          <span>{{ t(`settingPerformance.metrics.${stat.key}`) }}</span>
        </span>
        <TxSkeleton v-if="pending && skeleton" width="52px" height="20px" aria-hidden="true" />
        <strong v-else-if="!pending" class="PerfSecondaryStrip-Value">{{ stat.value }}</strong>
      </div>
    </div>
  </section>

  <section class="PerfSection" :aria-label="t('settingPerformance.trends')">
    <div class="PerfSection-Head">
      <h2 class="PerfSection-Title">{{ t('settingPerformance.trends') }}</h2>
      <p class="PerfSection-Desc">{{ t('settingPerformance.historyNote') }}</p>
    </div>

    <div class="PerfTrendsGrid">
      <article v-for="trend in trends" :key="trend.key" class="PerfTrendCard">
        <div class="PerfTrendCard-Head">
          <span class="PerfTrendCard-Title">
            <span class="PerfTrendCard-Dot" :class="`tone-${trend.tone}`" aria-hidden="true" />
            <span>{{ t(`settingPerformance.metrics.${trend.key}`) }}</span>
          </span>
          <TxSkeleton v-if="pending && skeleton" width="56px" height="18px" aria-hidden="true" />
          <strong v-else-if="!pending" class="PerfTrendCard-Value">{{ trend.value }}</strong>
        </div>

        <div class="PerfTrendCard-Chart">
          <TxSkeleton v-if="pending && skeleton" width="100%" height="92px" aria-hidden="true" />
          <TxSparkChart
            v-else-if="!pending && trend.data.length"
            class="PerfTrendCard-Canvas"
            :series="[
              {
                id: trend.key,
                label: t(`settingPerformance.metrics.${trend.key}`),
                color: trend.color,
                data: trend.data
              }
            ]"
            :grid="true"
            :grid-lines="3"
            :line-width="2"
            :animation="false"
            :interactive="false"
            :aria-label="t(`settingPerformance.metrics.${trend.key}`)"
            :domain="trend.domain"
          />
          <p v-else-if="!pending" class="PerfTrendCard-Empty">
            {{ t('settingPerformance.trendEmpty') }}
          </p>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped lang="scss">
.PerfSection {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.PerfSection-Head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.PerfSection-Title {
  margin: 0;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-md);
  font-weight: 600;
  line-height: 1.35;
}

.PerfSection-Desc {
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  line-height: 1.45;
  text-wrap: pretty;
}

.PerfKpiGrid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.PerfKpiCard {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-lg);
  background: var(--shell-bg);
}

.PerfKpiCard-Head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.PerfKpiCard-Label {
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  font-weight: 500;
}

.PerfKpiCard-Icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: var(--shell-radius-sm);
  font-size: 14px;
  flex-shrink: 0;

  &.tone-primary {
    background: var(--shell-primary-soft);
    color: var(--shell-primary);
  }

  &.tone-success {
    background: var(--shell-success-soft);
    color: var(--shell-success);
  }

  &.tone-warning {
    background: var(--shell-warning-soft);
    color: var(--shell-warning);
  }
}

.PerfKpiCard-Value {
  display: flex;
  align-items: baseline;
  min-height: 30px;
  font-variant-numeric: tabular-nums;

  > strong {
    color: var(--shell-text-primary);
    font-size: 26px;
    font-weight: 600;
    line-height: 1.15;
    letter-spacing: -0.02em;
  }
}

.PerfKpiCard-Bar {
  margin-top: 2px;
}

.PerfKpiCard-Meta {
  margin: auto 0 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  line-height: 1.4;
}

.PerfSecondaryStrip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-lg);
  background: var(--shell-bg);
  overflow: hidden;
}

.PerfSecondaryStrip-Cell {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  padding: 12px 16px;

  & + & {
    border-left: 1px solid var(--shell-border);
  }
}

.PerfSecondaryStrip-Label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
}

.PerfSecondaryStrip-Icon {
  font-size: 14px;
  color: var(--shell-text-muted);
  flex-shrink: 0;
}

.PerfSecondaryStrip-Value {
  color: var(--shell-text-primary);
  font-size: 16px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.PerfTrendsGrid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.PerfTrendCard {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-lg);
  background: var(--shell-bg);
}

.PerfTrendCard-Head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.PerfTrendCard-Title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  color: var(--shell-text-regular);
  font-size: var(--shell-fs-body);
  font-weight: 500;
}

.PerfTrendCard-Dot {
  width: 7px;
  height: 7px;
  border-radius: var(--shell-radius-full);
  flex-shrink: 0;

  &.tone-primary {
    background: var(--shell-primary);
  }

  &.tone-success {
    background: var(--shell-success);
  }

  &.tone-warning {
    background: var(--shell-warning);
  }
}

.PerfTrendCard-Value {
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-body);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.PerfTrendCard-Chart {
  position: relative;
  height: 92px;
}

.PerfTrendCard-Canvas {
  width: 100%;
  height: 100%;
}

.PerfTrendCard-Empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
}

@media (max-width: 820px) {
  .PerfKpiGrid,
  .PerfTrendsGrid {
    grid-template-columns: 1fr;
  }

  .PerfSecondaryStrip {
    grid-template-columns: 1fr;
  }

  .PerfSecondaryStrip-Cell + .PerfSecondaryStrip-Cell {
    border-left: none;
    border-top: 1px solid var(--shell-border);
  }
}
</style>
