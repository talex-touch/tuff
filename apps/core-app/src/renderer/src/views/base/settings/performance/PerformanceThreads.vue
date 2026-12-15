<script setup lang="ts">
import type {
  PerformanceResourceReport,
  PerformanceWorkerSample
} from '@talex-touch/utils/transport/events/types'
import type { DataTableColumn } from '@talex-touch/tuffex/data-table'
import { TxDataTable } from '@talex-touch/tuffex/data-table'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import SettingChip from '~/components/settings/SettingChip.vue'
import { formatElu, formatMemory, formatPercent, formatUptimeShort } from './format'

const props = defineProps<{ report: PerformanceResourceReport }>()
const { t, te } = useI18n()

const columns = computed<DataTableColumn<PerformanceWorkerSample>[]>(() => [
  { key: 'role', title: t('settingPerformance.workerRole'), minWidth: 270 },
  { key: 'threadId', title: t('settingPerformance.threadId'), width: 84 },
  { key: 'cpuPercent', title: t('settingPerformance.metrics.cpu'), width: 86 },
  { key: 'eventLoopUtilization', title: t('settingPerformance.workerElu'), width: 100 },
  { key: 'heap', title: t('settingPerformance.heap'), minWidth: 140 },
  { key: 'uptimeMs', title: t('settingPerformance.uptime'), width: 86 }
])

const threadKinds = ['chromium', 'io', 'v8', 'libuv', 'node', 'tokio', 'actor']
const budget = computed(() => props.report.nativeRuntimes)
const compositionExpanded = ref(false)
const compositionPanelId = `perf-thread-composition-${useId()}`
</script>

<template>
  <section class="PerfThreads" :aria-label="t('settingPerformance.threads')">
    <article class="PerfCard">
      <header class="PerfCard-Head">
        <div class="PerfCard-TitleRow">
          <h2 class="PerfCard-Title">{{ t('settingPerformance.nodeWorkers') }}</h2>
          <SettingChip mono>{{ report.workers.length }}</SettingChip>
        </div>
        <p class="PerfCard-Desc">{{ t('settingPerformance.workerNote') }}</p>
      </header>

      <div class="PerfCard-Table">
        <TxDataTable
          :columns="columns"
          :data="report.workers"
          row-key="threadId"
          :scroll-x="true"
          :empty-text="t('settingPerformance.workerEmpty')"
        >
          <template #cell-role="{ row }">
            <div class="PerfRole">
              <div class="PerfRole-Head">
                <span class="PerfRole-Name">
                  {{ t(`settingPerformance.workerRoles.${row.role}.name`) }}
                </span>
                <TxTag
                  v-if="row.instance"
                  size="sm"
                  variant="soft"
                  :label="
                    te(`settingPerformance.readerLanes.${row.instance}`)
                      ? t(`settingPerformance.readerLanes.${row.instance}`)
                      : row.instance
                  "
                />
              </div>
              <p class="PerfRole-Desc">
                {{ t(`settingPerformance.workerRoles.${row.role}.description`) }}
              </p>
            </div>
          </template>

          <template #cell-threadId="{ row }">
            <span class="PerfMono">{{ row.threadId }}</span>
          </template>

          <template #cell-cpuPercent="{ row }">
            <span class="PerfNum">{{ formatPercent(row.cpuPercent) }}</span>
          </template>

          <template #cell-eventLoopUtilization="{ row }">
            <span class="PerfNum">{{ formatElu(row.eventLoopUtilization) }}</span>
          </template>

          <template #cell-heap="{ row }">
            <span class="PerfNum">
              {{ formatMemory(row.heapUsedBytes) }} / {{ formatMemory(row.heapLimitBytes) }}
            </span>
          </template>

          <template #cell-uptimeMs="{ row }">
            <span class="PerfNum">{{ formatUptimeShort(row.uptimeMs) }}</span>
          </template>
        </TxDataTable>
      </div>
    </article>

    <article class="PerfCard">
      <header class="PerfCard-Head PerfCard-Head--row">
        <div class="PerfCard-TitleRow">
          <span class="PerfCard-HeadIcon i-carbon-cube" aria-hidden="true" />
          <h3 class="PerfCard-Title">{{ t('settingPerformance.nativeRuntimes') }}</h3>
        </div>
        <TxTag
          size="sm"
          variant="soft"
          :label="t(`settingPerformance.budgetSources.${budget.source}`)"
        />
      </header>

      <div class="PerfRuntimes-Body">
        <div class="PerfRuntimes-Summary">
          <p class="PerfRuntimes-Budget">
            {{
              t(
                'settingPerformance.tokioBudget',
                { workerThreads: budget.workerThreads },
                budget.workerThreads
              )
            }}
          </p>
          <p class="PerfRuntimes-Default">
            {{ t('settingPerformance.tokioDefault', { logicalCpuCount: report.logicalCpuCount }) }}
          </p>
        </div>

        <div class="PerfRuntimes-Built">
          <span class="PerfRuntimes-BuiltLabel">{{ t('settingPerformance.builtRuntimes') }}</span>
          <div v-if="budget.built.length" class="PerfRuntimes-Chips">
            <span v-for="runtime in budget.built" :key="runtime" class="PerfRuntimes-Chip">
              <span class="PerfRuntimes-ChipDot" aria-hidden="true" />
              <span>{{ t(`settingPerformance.runtimeNames.${runtime}`) }}</span>
            </span>
          </div>
          <p v-else class="PerfRuntimes-Empty">{{ t('settingPerformance.runtimeEmpty') }}</p>
        </div>
      </div>
    </article>

    <article class="PerfCard PerfDisclosure">
      <button
        type="button"
        class="PerfDisclosure-Trigger"
        data-testid="performance-thread-composition-toggle"
        :aria-expanded="compositionExpanded"
        :aria-controls="compositionPanelId"
        @click="compositionExpanded = !compositionExpanded"
      >
        <span class="PerfDisclosure-Main">
          <span class="PerfCard-HeadIcon i-carbon-information" aria-hidden="true" />
          <span class="PerfDisclosure-Text">
            <span class="PerfCard-Title">{{ t('settingPerformance.threadComposition') }}</span>
            <span class="PerfCard-Desc">{{ t('settingPerformance.compositionNote') }}</span>
          </span>
        </span>
        <span
          class="PerfDisclosure-Chevron i-carbon-chevron-down"
          :class="{ 'is-expanded': compositionExpanded }"
          aria-hidden="true"
        />
      </button>

      <div
        v-show="compositionExpanded"
        :id="compositionPanelId"
        class="PerfDisclosure-Body"
        data-testid="performance-thread-composition-panel"
      >
        <ul class="PerfComposition-List">
          <li v-for="kind in threadKinds" :key="kind" class="PerfComposition-Item">
            {{ t(`settingPerformance.threadKinds.${kind}`) }}
          </li>
        </ul>
      </div>
    </article>
  </section>
</template>

<style scoped lang="scss">
.PerfThreads {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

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

.PerfCard-Head--row {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.PerfCard-TitleRow {
  display: flex;
  align-items: center;
  gap: 8px;
}

.PerfCard-HeadIcon {
  color: var(--shell-text-secondary);
  font-size: 16px;
  flex-shrink: 0;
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

.PerfRole-Head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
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

.PerfRuntimes-Body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
}

.PerfRuntimes-Summary {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.PerfRuntimes-Budget {
  margin: 0;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-body);
  font-weight: 500;
}

.PerfRuntimes-Default {
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  line-height: 1.45;
}

.PerfRuntimes-Built {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--shell-border);
}

.PerfRuntimes-BuiltLabel {
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  font-weight: 500;
}

.PerfRuntimes-Chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.PerfRuntimes-Chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface);
  color: var(--shell-text-regular);
  font-size: var(--shell-fs-sm);
}

.PerfRuntimes-ChipDot {
  width: 6px;
  height: 6px;
  border-radius: var(--shell-radius-full);
  background: var(--shell-success);
  flex-shrink: 0;
}

.PerfRuntimes-Empty {
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
}

.PerfDisclosure-Trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 14px 16px;
  border: 0;
  background: var(--shell-surface);
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s ease;

  &:hover {
    background: var(--shell-surface-2);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: -2px;
  }
}

.PerfDisclosure-Main {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}

.PerfDisclosure-Text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.PerfDisclosure-Chevron {
  flex-shrink: 0;
  font-size: 16px;
  color: var(--shell-text-secondary);
  transition: transform 0.2s ease;

  &.is-expanded {
    transform: rotate(180deg);
  }
}

.PerfDisclosure-Body {
  border-top: 1px solid var(--shell-border);
}

.PerfComposition-List {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 16px;
  margin: 0;
  padding: 14px 16px;
  list-style: none;
}

.PerfComposition-Item {
  position: relative;
  padding-left: 12px;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  line-height: 1.5;

  &::before {
    content: '';
    position: absolute;
    top: 8px;
    left: 0;
    width: 4px;
    height: 4px;
    border-radius: var(--shell-radius-full);
    background: var(--shell-text-muted);
  }
}

@media (max-width: 720px) {
  .PerfComposition-List {
    grid-template-columns: 1fr;
  }
}
</style>
