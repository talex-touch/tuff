<script lang="ts" name="AgentHarnessDiagnosticsPanel" setup>
import { TxButton } from '@talex-touch/tuffex/button'
import { TxSkeleton, useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

export interface HarnessThresholdAlertView {
  code: string
  metric: string
  executor: string
  observed: number
  threshold: number
  comparator: '>' | '<'
  sampleCount: number
}

export interface ExecutorWaterfallMetricsView {
  executor: string
  turnCount: number
  completedCount: number
  failedCount: number
  interStepGapP50Ms: number | null
  interStepGapP95Ms: number | null
  ttftP50Ms: number | null
  ttftP95Ms: number | null
  totalP50Ms: number | null
  totalP95Ms: number | null
  mainLoopLagP95Ms: number | null
  multiStepCacheHitRate: number | null
  warmPoolHitRate: number | null
  toolErrorRate: number | null
  toolCallCount: number
  toolErrorCount: number
}

export interface TurnDiagnosticRowView {
  turnId: string
  executor: string
  provider: string | null
  model: string | null
  status: string
  totalMs: number
  contextPrepMs: number
  runtimeReadyMs: number | null
  llmRequestMs: number
  toolExecMs: number
  interStepGapMaxMs: number
  mainLoopLagMaxMs: number
  bottlenecks: Array<{ code: string; value: number; threshold: number }>
}

export interface TurnWaterfallDiagnosticsSnapshotView {
  generatedAt: number
  sampleCount: number
  thresholds: {
    interStepGapP95Ms: number
    multiStepCacheHitRateMin: number
    warmPoolHitRateMin: number
    toolErrorRateMax: number
    mainLoopLagP95Ms: number
  }
  overall: ExecutorWaterfallMetricsView
  byExecutor: ExecutorWaterfallMetricsView[]
  activeAlerts: HarnessThresholdAlertView[]
  recentTurns: TurnDiagnosticRowView[]
}

const props = withDefaults(
  defineProps<{
    loadSnapshot?: (executor?: string) => Promise<TurnWaterfallDiagnosticsSnapshotView>
    exportNdjson?: (
      executor?: string
    ) => Promise<{ ndjson: string; lineCount: number; bytes: number }>
    initialSnapshot?: TurnWaterfallDiagnosticsSnapshotView | null
  }>(),
  {
    initialSnapshot: null
  }
)

const { t } = useI18n()

const snapshot = ref<TurnWaterfallDiagnosticsSnapshotView | null>(props.initialSnapshot)
const selectedExecutor = ref<string>('all')
const loading = ref(false)
const loaded = ref(props.initialSnapshot !== null)
const loadError = ref<string | null>(null)
const exportNotice = ref<string | null>(null)
const exporting = ref(false)

const showSkeleton = useDeferredLoading(() => !loaded.value && loading.value)

const executorOptions = computed(() => {
  const rows = snapshot.value?.byExecutor ?? []
  return ['all', ...rows.map((row) => row.executor)]
})

const filteredTurns = computed(() => {
  const turns = snapshot.value?.recentTurns ?? []
  if (selectedExecutor.value === 'all') return turns
  return turns.filter((turn) => turn.executor === selectedExecutor.value)
})

const kpiCards = computed(() => {
  const overall = snapshot.value?.overall
  const thresholds = snapshot.value?.thresholds
  if (!overall || !thresholds) return []
  return [
    {
      id: 'interStepGapP95',
      label: t('settings.diagnostics.agentHarness.metrics.interStepGapP95'),
      value: formatMs(overall.interStepGapP95Ms),
      target: `<= ${thresholds.interStepGapP95Ms} ms`,
      breached:
        overall.interStepGapP95Ms !== null &&
        overall.interStepGapP95Ms > thresholds.interStepGapP95Ms
    },
    {
      id: 'multiStepCacheHit',
      label: t('settings.diagnostics.agentHarness.metrics.multiStepCacheHit'),
      value: formatPct(overall.multiStepCacheHitRate),
      target: `>= ${Math.round(thresholds.multiStepCacheHitRateMin * 100)}%`,
      breached:
        overall.multiStepCacheHitRate !== null &&
        overall.multiStepCacheHitRate < thresholds.multiStepCacheHitRateMin
    },
    {
      id: 'warmPoolHit',
      label: t('settings.diagnostics.agentHarness.metrics.warmPoolHit'),
      value: formatPct(overall.warmPoolHitRate),
      target: `>= ${Math.round(thresholds.warmPoolHitRateMin * 100)}%`,
      breached:
        overall.warmPoolHitRate !== null && overall.warmPoolHitRate < thresholds.warmPoolHitRateMin
    },
    {
      id: 'toolErrorRate',
      label: t('settings.diagnostics.agentHarness.metrics.toolErrorRate'),
      value: formatPct(overall.toolErrorRate),
      target: `<= ${Math.round(thresholds.toolErrorRateMax * 100)}%`,
      breached:
        overall.toolErrorRate !== null && overall.toolErrorRate > thresholds.toolErrorRateMax
    },
    {
      id: 'mainLoopLagP95',
      label: t('settings.diagnostics.agentHarness.metrics.mainLoopLagP95'),
      value: formatMs(overall.mainLoopLagP95Ms),
      target: `<= ${thresholds.mainLoopLagP95Ms} ms`,
      breached:
        overall.mainLoopLagP95Ms !== null && overall.mainLoopLagP95Ms > thresholds.mainLoopLagP95Ms
    }
  ]
})

function formatMs(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—'
  return `${Math.round(value)} ms`
}

function formatPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—'
  return `${(value * 100).toFixed(1)}%`
}

function segmentWidth(partMs: number, totalMs: number): string {
  if (!Number.isFinite(partMs) || partMs <= 0 || !Number.isFinite(totalMs) || totalMs <= 0) {
    return '0%'
  }
  const pct = Math.max(2, Math.min(100, (partMs / totalMs) * 100))
  return `${pct.toFixed(1)}%`
}

async function refresh(): Promise<void> {
  if (!props.loadSnapshot) {
    loaded.value = true
    return
  }
  loading.value = true
  loadError.value = null
  try {
    snapshot.value = await props.loadSnapshot(
      selectedExecutor.value === 'all' ? undefined : selectedExecutor.value
    )
    loaded.value = true
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error)
    loaded.value = true
  } finally {
    loading.value = false
  }
}

async function handleExportNdjson(): Promise<void> {
  if (!props.exportNdjson || exporting.value) return
  exporting.value = true
  exportNotice.value = null
  try {
    const result = await props.exportNdjson(
      selectedExecutor.value === 'all' ? undefined : selectedExecutor.value
    )
    const blob = new Blob([result.ndjson], { type: 'application/x-ndjson' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `tuff-agent-turn-traces-${Date.now()}.jsonl`
    anchor.click()
    URL.revokeObjectURL(url)
    exportNotice.value = t('settings.diagnostics.agentHarness.exportSuccess', {
      count: result.lineCount
    })
  } catch (error) {
    exportNotice.value = t('settings.diagnostics.agentHarness.exportFailed', {
      reason: error instanceof Error ? error.message : String(error)
    })
  } finally {
    exporting.value = false
  }
}

onMounted(() => {
  if (!props.initialSnapshot) {
    void refresh()
  }
})
</script>

<template>
  <section
    class="flex flex-col gap-4 rounded-xl border border-tx-line bg-tx-base p-4 text-sm text-tx-primary"
    aria-labelledby="agent-harness-diagnostics-heading"
  >
    <header class="flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0 flex-1">
        <h2 id="agent-harness-diagnostics-heading" class="text-sm font-semibold text-tx-primary">
          {{ t('settings.diagnostics.agentHarness.title') }}
        </h2>
        <p class="mt-0.5 text-xs text-tx-subtle">
          {{ t('settings.diagnostics.agentHarness.description') }}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <TxButton size="sm" variant="secondary" :disabled="loading" @click="refresh">
          {{ t('settings.diagnostics.agentHarness.refresh') }}
        </TxButton>
        <TxButton
          size="sm"
          variant="flat"
          :disabled="exporting || !snapshot || snapshot.sampleCount === 0"
          @click="handleExportNdjson"
        >
          {{ t('settings.diagnostics.agentHarness.exportNdjson') }}
        </TxButton>
      </div>
    </header>

    <div
      v-if="exportNotice"
      role="status"
      class="rounded-lg border border-tx-line bg-tx-recessed px-3 py-2 text-xs text-tx-regular"
    >
      {{ exportNotice }}
    </div>

    <div
      v-if="loadError"
      role="alert"
      class="rounded-lg border border-tx-line bg-tx-recessed px-3 py-2 text-xs text-tx-danger"
    >
      {{ t('settings.diagnostics.agentHarness.loadFailed', { reason: loadError }) }}
    </div>

    <div v-if="showSkeleton" class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
      <TxSkeleton v-for="idx in 5" :key="idx" class="h-20 w-full rounded-lg" />
    </div>

    <template v-else-if="snapshot">
      <div
        v-if="snapshot.activeAlerts.length > 0"
        role="alert"
        class="flex flex-col gap-1.5 rounded-lg border border-tx-line bg-tx-recessed p-3"
      >
        <div class="text-xs font-semibold text-tx-warning">
          {{
            t('settings.diagnostics.agentHarness.alertsHeader', {
              count: snapshot.activeAlerts.length
            })
          }}
        </div>
        <ul class="flex flex-col gap-1 text-xs text-tx-regular">
          <li v-for="alert in snapshot.activeAlerts" :key="`${alert.executor}-${alert.code}`">
            <span class="font-medium text-tx-warning">{{ alert.code }}</span>
            <span class="text-tx-subtle">
              — {{ alert.executor }} ({{ alert.observed }} {{ alert.comparator }}
              {{ alert.threshold }})
            </span>
          </li>
        </ul>
      </div>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div
          v-for="card in kpiCards"
          :key="card.id"
          class="flex flex-col gap-1 rounded-lg border border-tx-line bg-tx-recessed p-3"
        >
          <span class="truncate text-xs text-tx-subtle">{{ card.label }}</span>
          <span
            class="text-base font-semibold"
            :class="card.breached ? 'text-tx-warning' : 'text-tx-primary'"
          >
            {{ card.value }}
          </span>
          <span class="text-xs text-tx-muted">
            {{ t('settings.diagnostics.agentHarness.thresholdLabel', { target: card.target }) }}
          </span>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <span class="text-xs text-tx-subtle">
          {{ t('settings.diagnostics.agentHarness.executorFilter') }}
        </span>
        <TxButton
          v-for="exec in executorOptions"
          :key="exec"
          size="sm"
          :variant="selectedExecutor === exec ? 'primary' : 'ghost'"
          @click="selectedExecutor = exec"
        >
          {{ exec === 'all' ? t('settings.diagnostics.agentHarness.allExecutors') : exec }}
        </TxButton>
      </div>

      <div
        v-if="snapshot.byExecutor.length > 0"
        class="overflow-x-auto rounded-lg border border-tx-line"
      >
        <table class="w-full border-collapse text-left text-xs">
          <thead class="bg-tx-recessed text-tx-subtle">
            <tr>
              <th class="px-3 py-2 font-medium">
                {{ t('settings.diagnostics.agentHarness.table.executor') }}
              </th>
              <th class="px-3 py-2 font-medium">
                {{ t('settings.diagnostics.agentHarness.table.turns') }}
              </th>
              <th class="px-3 py-2 font-medium">
                {{ t('settings.diagnostics.agentHarness.table.ttftP95') }}
              </th>
              <th class="px-3 py-2 font-medium">
                {{ t('settings.diagnostics.agentHarness.table.interStepGapP95') }}
              </th>
              <th class="px-3 py-2 font-medium">
                {{ t('settings.diagnostics.agentHarness.table.cacheHit') }}
              </th>
              <th class="px-3 py-2 font-medium">
                {{ t('settings.diagnostics.agentHarness.table.warmPool') }}
              </th>
              <th class="px-3 py-2 font-medium">
                {{ t('settings.diagnostics.agentHarness.table.toolError') }}
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-tx-line">
            <tr v-for="row in snapshot.byExecutor" :key="row.executor">
              <td class="px-3 py-2 font-medium text-tx-primary">{{ row.executor }}</td>
              <td class="px-3 py-2 text-tx-regular">{{ row.turnCount }}</td>
              <td class="px-3 py-2 text-tx-regular">{{ formatMs(row.ttftP95Ms) }}</td>
              <td class="px-3 py-2 text-tx-regular">{{ formatMs(row.interStepGapP95Ms) }}</td>
              <td class="px-3 py-2 text-tx-regular">{{ formatPct(row.multiStepCacheHitRate) }}</td>
              <td class="px-3 py-2 text-tx-regular">{{ formatPct(row.warmPoolHitRate) }}</td>
              <td class="px-3 py-2 text-tx-regular">{{ formatPct(row.toolErrorRate) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="flex flex-col gap-2">
        <h3 class="text-xs font-semibold text-tx-subtle">
          {{ t('settings.diagnostics.agentHarness.recentTurnsTitle') }}
        </h3>
        <div
          v-if="filteredTurns.length === 0"
          class="rounded-lg border border-tx-line bg-tx-recessed px-3 py-6 text-center text-xs text-tx-subtle"
        >
          {{ t('settings.diagnostics.agentHarness.emptyTurns') }}
        </div>
        <div v-else class="flex flex-col gap-2">
          <div
            v-for="turn in filteredTurns"
            :key="turn.turnId"
            class="flex flex-col gap-1.5 rounded-lg border border-tx-line bg-tx-recessed p-2.5 text-xs"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="min-w-0 flex items-center gap-2">
                <span class="font-medium text-tx-primary">{{ turn.executor }}</span>
                <span v-if="turn.provider" class="truncate text-tx-subtle">
                  {{ turn.provider }}<template v-if="turn.model"> / {{ turn.model }}</template>
                </span>
              </div>
              <div class="flex items-center gap-2 text-tx-subtle">
                <span>{{ formatMs(turn.totalMs) }}</span>
                <span v-if="turn.bottlenecks.length > 0" class="text-tx-warning">
                  {{ turn.bottlenecks.map((b) => b.code).join(', ') }}
                </span>
              </div>
            </div>
            <div
              class="flex h-2 w-full overflow-hidden rounded bg-tx-canvas"
              :aria-label="t('settings.diagnostics.agentHarness.waterfallBarLabel')"
            >
              <span
                class="h-full bg-tx-tint"
                :style="{ width: segmentWidth(turn.contextPrepMs, turn.totalMs) }"
                :title="`contextPrep: ${turn.contextPrepMs}ms`"
              />
              <span
                class="h-full bg-tx-elevated"
                :style="{ width: segmentWidth(turn.llmRequestMs, turn.totalMs) }"
                :title="`llm: ${turn.llmRequestMs}ms`"
              />
              <span
                class="h-full bg-tx-base"
                :style="{ width: segmentWidth(turn.toolExecMs, turn.totalMs) }"
                :title="`tools: ${turn.toolExecMs}ms`"
              />
            </div>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>
