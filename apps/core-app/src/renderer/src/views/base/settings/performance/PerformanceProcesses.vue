<script setup lang="ts">
import type { PerformanceProcessSample } from '@talex-touch/utils/transport/events/types'
import type { DataTableColumn } from '@talex-touch/tuffex/data-table'
import { TxDataTable } from '@talex-touch/tuffex/data-table'
import { TxProgressBar } from '@talex-touch/tuffex/progress-bar'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import SettingChip from '~/components/settings/SettingChip.vue'
import { formatMemory, formatPercent, formatRate } from './format'

const props = defineProps<{ processes: PerformanceProcessSample[] }>()
const { t } = useI18n()

const rows = computed(() => [...props.processes].sort((a, b) => b.cpuPercent - a.cpuPercent))

/** Bars show each process's share of what Tuff as a whole is using, not of the machine. */
const totalCpu = computed(() => props.processes.reduce((sum, sample) => sum + sample.cpuPercent, 0))

function cpuShare(cpuPercent: number): number {
  return totalCpu.value > 0 ? Math.min(100, (cpuPercent / totalCpu.value) * 100) : 0
}

const columns = computed<DataTableColumn<PerformanceProcessSample>[]>(() => [
  { key: 'role', title: t('settingPerformance.processRole'), minWidth: 260 },
  { key: 'pid', title: t('settingPerformance.pid'), width: 84 },
  { key: 'cpuPercent', title: t('settingPerformance.metrics.cpu'), minWidth: 132 },
  { key: 'workingSetBytes', title: t('settingPerformance.metrics.memory'), width: 115 },
  { key: 'idleWakeupsPerSecond', title: t('settingPerformance.metrics.wakeups'), width: 130 }
])
</script>

<template>
  <section class="PerfCard" :aria-label="t('settingPerformance.processes')">
    <header class="PerfCard-Head">
      <div class="PerfCard-TitleRow">
        <h2 class="PerfCard-Title">{{ t('settingPerformance.processes') }}</h2>
        <SettingChip mono>{{ rows.length }}</SettingChip>
      </div>
      <p class="PerfCard-Desc">{{ t('settingPerformance.processNote') }}</p>
    </header>

    <div class="PerfCard-Table">
      <TxDataTable
        :columns="columns"
        :data="rows"
        row-key="pid"
        :scroll-x="true"
        :empty-text="t('settingPerformance.processEmpty')"
      >
        <template #cell-role="{ row }">
          <div class="PerfRole">
            <span class="PerfRole-Name">
              {{ t(`settingPerformance.processRoles.${row.role}.name`) }}
            </span>
            <p class="PerfRole-Desc">
              {{ t(`settingPerformance.processRoles.${row.role}.description`) }}
            </p>
            <div v-if="row.surfaces.length" class="PerfRole-Tags">
              <TxTag
                v-for="(surface, index) in row.surfaces"
                :key="index"
                size="sm"
                variant="plain"
                :label="
                  t(`settingPerformance.surfaces.${surface.kind}`, {
                    pluginName: surface.pluginName ?? t('settingPerformance.unknownPlugin')
                  })
                "
              />
            </div>
          </div>
        </template>

        <template #cell-pid="{ row }">
          <span class="PerfMono">{{ row.pid }}</span>
        </template>

        <template #cell-cpuPercent="{ row }">
          <div class="PerfCpuCell">
            <span class="PerfNum">{{ formatPercent(row.cpuPercent) }}</span>
            <TxProgressBar
              :percentage="cpuShare(row.cpuPercent)"
              :aria-label="t('settingPerformance.metrics.cpu')"
              height="4px"
            />
          </div>
        </template>

        <template #cell-workingSetBytes="{ row }">
          <span class="PerfNum">{{ formatMemory(row.workingSetBytes) }}</span>
        </template>

        <template #cell-idleWakeupsPerSecond="{ row }">
          <span class="PerfNum">{{ formatRate(row.idleWakeupsPerSecond) }}</span>
        </template>
      </TxDataTable>
    </div>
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
  flex-direction: column;
  gap: 3px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--shell-border);
  background: var(--shell-surface);
}

.PerfCard-TitleRow {
  display: flex;
  align-items: center;
  gap: 8px;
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

.PerfCard-Table {
  padding: 4px;
}

.PerfRole {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.PerfRole-Name {
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-body);
  font-weight: 500;
}

.PerfRole-Desc {
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  line-height: 1.4;
  white-space: normal;
}

.PerfRole-Tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
}

.PerfCpuCell {
  display: flex;
  flex-direction: column;
  gap: 4px;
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
</style>
