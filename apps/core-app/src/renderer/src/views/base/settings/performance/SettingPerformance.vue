<script setup lang="ts">
import { TxButton } from '@talex-touch/tuffex/button'
import { TxSkeleton, useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { TxStatusBadge, type StatusTone } from '@talex-touch/tuffex/status-badge'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import PerformanceOverview from './PerformanceOverview.vue'
import PerformanceProcesses from './PerformanceProcesses.vue'
import PerformanceProcessTree from './PerformanceProcessTree.vue'
import PerformanceThreads from './PerformanceThreads.vue'
import { usePerformanceReport } from './usePerformanceReport'

const { t, locale } = useI18n()
const {
  report,
  history,
  processTree,
  error,
  treeError,
  loading,
  treeLoading,
  paused,
  sampling,
  togglePaused,
  retry,
  sampleProcessTree
} = usePerformanceReport()

const firstLoadPending = computed(() => !report.value && !error.value)
const showSkeleton = useDeferredLoading(() => firstLoadPending.value && sampling.value)
const pending = computed(() => firstLoadPending.value || (showSkeleton.value && !error.value))

const sampledAt = computed(() =>
  report.value ? new Date(report.value.capturedAt).toLocaleString(locale.value) : ''
)

const statusTone = computed<StatusTone>(() => {
  if (paused.value) return 'warning'
  if (sampling.value) return 'success'
  return 'muted'
})

const statusText = computed(() =>
  t(
    paused.value
      ? 'settingPerformance.paused'
      : sampling.value
        ? 'settingPerformance.running'
        : 'settingPerformance.inactive'
  )
)

const sampleCostText = computed(() => {
  if (!report.value) return ''
  return t('settingPerformance.sampleCost', {
    collectMs: report.value.collectMs.toFixed(1),
    windowMs: report.value.windowMs === null ? '—' : report.value.windowMs.toFixed(0)
  })
})
</script>

<template>
  <div class="PerfPage">
    <section class="PerfStatusBar" :aria-label="statusText">
      <div class="PerfStatusBar-Top">
        <div class="PerfStatusBar-Meta">
          <div class="PerfStatusBar-Status" role="status">
            <TxStatusBadge size="sm" :status="statusTone" :text="statusText" />
          </div>
          <div v-if="report" class="PerfStatusBar-Telemetry">
            <span>{{ sampleCostText }}</span>
            <span class="PerfStatusBar-Sep" aria-hidden="true">·</span>
            <span>{{ t('settingPerformance.capturedAt', { time: sampledAt }) }}</span>
          </div>
        </div>
        <TxButton
          variant="flat"
          size="sm"
          :aria-pressed="paused"
          data-testid="performance-pause-toggle"
          @click="togglePaused"
        >
          <span :class="paused ? 'i-carbon-play' : 'i-carbon-pause'" aria-hidden="true" />
          <span>{{ t(paused ? 'settingPerformance.resume' : 'settingPerformance.pause') }}</span>
        </TxButton>
      </div>

      <p class="PerfStatusBar-Note">{{ t('settingPerformance.samplingNote') }}</p>

      <div v-if="error" role="alert" class="PerfStatusBar-Error">
        <span class="PerfStatusBar-ErrorIcon i-carbon-warning" aria-hidden="true" />
        <p class="PerfStatusBar-ErrorText">{{ t('settingPerformance.reportError') }}</p>
        <TxButton
          variant="flat"
          size="sm"
          type="danger"
          :disabled="loading || !sampling"
          data-testid="performance-retry"
          @click="retry"
        >
          {{ t('settingPerformance.retry') }}
        </TxButton>
      </div>
    </section>

    <PerformanceOverview
      :report="report"
      :history="history"
      :pending="pending"
      :skeleton="showSkeleton && sampling"
    />

    <template v-if="report && !pending">
      <PerformanceProcesses :processes="report.processes" />
      <PerformanceThreads :report="report" />
    </template>

    <template v-else-if="pending">
      <section class="PerfSkeletonCard" :aria-busy="true">
        <div class="PerfSkeletonCard-Head">
          <h2 class="PerfSkeletonCard-Title">{{ t('settingPerformance.processes') }}</h2>
          <p class="PerfSkeletonCard-Desc">{{ t('settingPerformance.processNote') }}</p>
        </div>
        <div v-if="showSkeleton && sampling" class="PerfSkeletonCard-Body" aria-hidden="true">
          <TxSkeleton width="100%" height="24px" />
          <TxSkeleton width="100%" height="36px" />
          <TxSkeleton width="100%" height="36px" />
          <TxSkeleton width="100%" height="36px" />
        </div>
      </section>

      <section class="PerfThreadsSkeleton" :aria-busy="true">
        <article class="PerfSkeletonCard">
          <div class="PerfSkeletonCard-Head">
            <h2 class="PerfSkeletonCard-Title">{{ t('settingPerformance.nodeWorkers') }}</h2>
            <p class="PerfSkeletonCard-Desc">{{ t('settingPerformance.workerNote') }}</p>
          </div>
          <div v-if="showSkeleton && sampling" class="PerfSkeletonCard-Body" aria-hidden="true">
            <TxSkeleton width="100%" height="24px" />
            <TxSkeleton width="100%" height="36px" />
            <TxSkeleton width="100%" height="36px" />
          </div>
        </article>

        <article class="PerfSkeletonCard">
          <div class="PerfSkeletonCard-Head">
            <h3 class="PerfSkeletonCard-Title">{{ t('settingPerformance.nativeRuntimes') }}</h3>
          </div>
          <div v-if="showSkeleton && sampling" class="PerfSkeletonCard-Body" aria-hidden="true">
            <TxSkeleton width="62%" height="18px" />
            <TxSkeleton width="44%" height="14px" />
            <div class="PerfSkeletonCard-Chips">
              <TxSkeleton width="88px" height="28px" />
              <TxSkeleton width="104px" height="28px" />
            </div>
          </div>
        </article>

        <article class="PerfSkeletonCard">
          <div class="PerfSkeletonCard-Head PerfSkeletonCard-Head--collapsed">
            <h3 class="PerfSkeletonCard-Title">{{ t('settingPerformance.threadComposition') }}</h3>
            <p class="PerfSkeletonCard-Desc">{{ t('settingPerformance.compositionNote') }}</p>
          </div>
        </article>
      </section>
    </template>

    <PerformanceProcessTree
      :tree="processTree"
      :loading="treeLoading"
      :error="treeError"
      @sample="sampleProcessTree"
    />
  </div>
</template>

<style scoped lang="scss">
.PerfPage {
  display: flex;
  flex-direction: column;
  gap: 20px;
  width: 100%;
  color: var(--shell-text-regular);
  font-size: var(--shell-fs-body);
}

.PerfStatusBar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-lg);
  background: var(--shell-bg);
}

.PerfStatusBar-Top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
}

.PerfStatusBar-Meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  min-width: 0;
}

.PerfStatusBar-Status {
  display: inline-flex;
  align-items: center;
}

.PerfStatusBar-Telemetry {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  font-variant-numeric: tabular-nums;
}

.PerfStatusBar-Sep {
  color: var(--shell-text-muted);
}

.PerfStatusBar-Note {
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  line-height: 1.45;
  text-wrap: pretty;
}

.PerfStatusBar-Error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--shell-danger-border);
  border-radius: var(--shell-radius-md);
  background: var(--shell-danger-soft);
  color: var(--shell-danger);
}

.PerfStatusBar-ErrorIcon {
  font-size: 16px;
  flex-shrink: 0;
}

.PerfStatusBar-ErrorText {
  flex: 1 1 200px;
  margin: 0;
  font-size: var(--shell-fs-sm);
  line-height: 1.45;
}

.PerfThreadsSkeleton {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.PerfSkeletonCard {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-lg);
  background: var(--shell-bg);
  overflow: hidden;
}

.PerfSkeletonCard-Head {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--shell-border);
  background: var(--shell-surface);

  &.PerfSkeletonCard-Head--collapsed {
    border-bottom: 0;
  }
}

.PerfSkeletonCard-Title {
  margin: 0;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-md);
  font-weight: 600;
}

.PerfSkeletonCard-Desc {
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
}

.PerfSkeletonCard-Body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
}

.PerfSkeletonCard-Chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 6px;
}
</style>
