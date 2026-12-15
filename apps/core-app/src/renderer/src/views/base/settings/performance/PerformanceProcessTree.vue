<script setup lang="ts">
import type {
  PerformanceProcessTreeEntry,
  PerformanceProcessTreeReport
} from '@talex-touch/utils/transport/events/types'
import type { DataTableColumn } from '@talex-touch/tuffex/data-table'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxDataTable } from '@talex-touch/tuffex/data-table'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import SettingChip from '~/components/settings/SettingChip.vue'
import { formatMemory, formatPercent } from './format'

const props = defineProps<{
  tree: PerformanceProcessTreeReport | null
  loading: boolean
  error: boolean
}>()

const emit = defineEmits<{ sample: [] }>()
const { t, locale } = useI18n()

const columns = computed<DataTableColumn<PerformanceProcessTreeEntry>[]>(() => [
  { key: 'pid', title: t('settingPerformance.pid'), width: 84 },
  { key: 'command', title: t('settingPerformance.command'), minWidth: 220 },
  { key: 'threads', title: t('settingPerformance.threadCount'), width: 96 },
  { key: 'cpuPercent', title: t('settingPerformance.metrics.cpu'), width: 90 },
  { key: 'residentBytes', title: t('settingPerformance.rss'), width: 112 }
])

const totalThreads = computed(
  () => props.tree?.processes.reduce((sum, entry) => sum + (entry.threads ?? 0), 0) ?? 0
)

const unknownCounts = computed(
  () => props.tree?.processes.filter((entry) => entry.threads === null).length ?? 0
)

const sampledAt = computed(() =>
  props.tree ? new Date(props.tree.capturedAt).toLocaleString(locale.value) : ''
)
</script>

<template>
  <section class="PerfCard" :aria-label="t('settingPerformance.deepSampling')">
    <header class="PerfCard-Head">
      <div class="PerfCard-HeadText">
        <h2 class="PerfCard-Title">{{ t('settingPerformance.deepSampling') }}</h2>
        <p class="PerfCard-Desc">{{ t('settingPerformance.treeNote') }}</p>
      </div>

      <TxButton
        variant="flat"
        size="sm"
        type="primary"
        :loading="loading"
        :disabled="loading"
        data-testid="performance-deep-sample"
        @click="emit('sample')"
      >
        <span v-if="!loading" class="i-carbon-tree-view-alt" aria-hidden="true" />
        <span>{{
          t(loading ? 'settingPerformance.samplingTree' : 'settingPerformance.sampleTree')
        }}</span>
      </TxButton>
    </header>

    <div v-if="error" role="alert" class="PerfTree-Alert">
      <span class="i-carbon-warning" aria-hidden="true" />
      <span>{{ t('settingPerformance.treeError') }}</span>
    </div>

    <template v-if="tree">
      <div class="PerfTree-Summary">
        <SettingChip mono>
          {{
            t('settingPerformance.treeCapturedAt', {
              time: sampledAt,
              collectMs: tree.collectMs.toFixed(1)
            })
          }}
        </SettingChip>
        <SettingChip v-if="tree.supported" tone="info" mono>
          {{ t('settingPerformance.totalThreads', { count: totalThreads }) }}
        </SettingChip>
        <SettingChip v-if="tree.supported && unknownCounts" tone="warning">
          {{ t('settingPerformance.unknownThreadCounts', { count: unknownCounts }, unknownCounts) }}
        </SettingChip>
      </div>

      <div v-if="tree.supported" class="PerfCard-Table">
        <TxDataTable
          :columns="columns"
          :data="tree.processes"
          row-key="pid"
          :scroll-x="true"
          :empty-text="t('settingPerformance.processEmpty')"
        >
          <template #cell-pid="{ row }">
            <span class="PerfMono">{{ row.pid }}</span>
          </template>

          <template #cell-command="{ row }">
            <div class="PerfTree-Command">
              <span class="PerfTree-CommandText">{{ row.command }}</span>
              <TxTag
                v-if="row.electronManaged"
                size="sm"
                variant="plain"
                :label="t('settingPerformance.electronManaged')"
              />
            </div>
          </template>

          <template #cell-threads="{ row }">
            <span class="PerfNum">{{ row.threads ?? '—' }}</span>
          </template>

          <template #cell-cpuPercent="{ row }">
            <span class="PerfNum">{{ formatPercent(row.cpuPercent) }}</span>
          </template>

          <template #cell-residentBytes="{ row }">
            <span class="PerfNum">{{ formatMemory(row.residentBytes) }}</span>
          </template>
        </TxDataTable>
      </div>

      <p v-else class="PerfTree-Empty">{{ t('settingPerformance.treeUnsupported') }}</p>
    </template>

    <p v-else class="PerfTree-Empty">{{ t('settingPerformance.treeEmpty') }}</p>
  </section>
</template>

<style scoped lang="scss">
.PerfCard {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-lg);
  background: var(--shell-bg);
  overflow: hidden;
}

.PerfCard-Head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--shell-border);
  background: var(--shell-surface);
}

.PerfCard-HeadText {
  display: flex;
  flex: 1 1 260px;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.PerfCard-Title {
  margin: 0;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-md);
  font-weight: 600;
}

.PerfCard-Desc {
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  line-height: 1.45;
  text-wrap: pretty;
}

.PerfTree-Alert {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 12px 16px 0;
  padding: 9px 12px;
  border: 1px solid var(--shell-danger-border);
  border-radius: var(--shell-radius-md);
  background: var(--shell-danger-soft);
  color: var(--shell-danger);
  font-size: var(--shell-fs-sm);
}

.PerfTree-Summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 12px 16px 4px;
}

.PerfCard-Table {
  padding: 4px;
}

.PerfTree-Command {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.PerfTree-CommandText {
  color: var(--shell-text-primary);
  font-family: var(--shell-font-mono);
  font-size: var(--shell-fs-sm);
  overflow-wrap: anywhere;
}

.PerfNum {
  color: var(--shell-text-primary);
  font-variant-numeric: tabular-nums;
}

.PerfMono {
  color: var(--shell-text-secondary);
  font-family: var(--shell-font-mono);
  font-size: var(--shell-fs-sm);
  font-variant-numeric: tabular-nums;
}

.PerfTree-Empty {
  margin: 0;
  padding: 16px;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
}
</style>
