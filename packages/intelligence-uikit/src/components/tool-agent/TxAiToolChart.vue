<script setup lang="ts">
/* eslint-disable vue/custom-event-name-casing -- kebab-case emits match Vue template conventions (`@export-csv`, `@draft-change`) */
import { TxButton } from '@talex-touch/tuffex/button'
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { TxFlipOverlay } from '@talex-touch/tuffex-fx/flip-overlay'
import type { TxAiToolChartSpec } from '../../types'
import { serializeChartToCsv } from '../intelligence-ui/export-serializers'

defineOptions({ name: 'TxAiToolChart' })

/**
 * Renders a validated chart spec produced by the `tuff_render_chart` tool.
 *
 * The spec is declarative and was checked in the main process, so nothing the
 * model wrote is executed here — this maps fixed fields onto ECharts options.
 */


const props = withDefaults(
  defineProps<{
    spec: TxAiToolChartSpec
    /**
     * Entry animation. The transcript virtualizes rows, so a chart scrolled
     * away and back REMOUNTS — replaying the draw-in every time read as the
     * chart "reloading". The host passes true only for the original live
     * render; remounts draw the settled picture in one frame.
     */
    animate?: boolean
    motion?: "none" | "fade"
    initialDraft?: { labels: string[]; series: Array<{ name?: string; values: number[] }> } | null
    labels?: Record<string, string>
  }>(),
  { animate: false, motion: 'fade', initialDraft: null, labels: () => ({}) }
)

const emit = defineEmits<{
  'draft-change': [draft: { labels: string[]; series: Array<{ name?: string; values: number[] }> } | null]
  'export-csv': [payload: { csv: string; filename: string }]
  'export-png': [payload: { dataUrl: string; filename: string }]
  'pin-corebox': [spec: TxAiToolChartSpec]
}>()

const chartLabels = computed(() => ({
  line: 'Line',
  bar: 'Bar',
  area: 'Area',
  edit: 'Edit data',
  done: 'Done',
  label: 'Label',
  remove: 'Remove row',
  addPlaceholder: 'New label',
  add: 'Add row',
  failed: 'Unable to render chart',
  close: 'Close',
  exportCsv: 'Export CSV',
  exportPng: 'Export PNG',
  ...props.labels,
}))
const editButton = ref<HTMLElement | null>(null)

const hostRef = ref<HTMLElement | null>(null)
// `shallowRef`: an ECharts instance is a large mutable object and making it
// reactive would proxy its whole internal graph.
const chart = shallowRef<{
  setOption: (option: unknown, notMerge?: boolean) => void
  resize: () => void
  dispose: () => void
  getDataURL?: (opts?: { type?: string; pixelRatio?: number; backgroundColor?: string }) => string
} | null>(null)
const failed = ref(false)
let disposed = false
let observer: ResizeObserver | null = null

// ============================================================================
// Workbench state — the chart is a surface to work *on*, not a picture:
// series filtering, a view switch, a zoom window, and inline data CRUD. All
// of it view-local: the model's spec stays the source record, edits live as
// an exploration layer on top.
// ============================================================================

/** Semantic CSS variables resolved at runtime from TuffEx / T3 chart tokens. */
const SERIES_COLOR_TOKENS = [
  'var(--chart-1, var(--tx-color-primary))',
  'var(--chart-2, var(--tx-color-success))',
  'var(--chart-3, var(--tx-color-warning))',
  'var(--chart-4, var(--tx-color-danger))',
  'var(--chart-5, var(--tx-color-primary-light-3))',
  'var(--chart-6, var(--tx-color-info))',
] as const

const CARTESIAN = new Set(['bar', 'line', 'area', 'scatter'])

const isCartesian = computed(() => CARTESIAN.has(props.spec.type))

/** null = the spec's own type; only the cartesian family may switch views. */
const view = ref<'line' | 'bar' | 'area' | null>(null)
const VIEW_OPTIONS = ['line', 'bar', 'area'] as const

/** Hidden series, by index into the spec's series array. */
const hiddenSeries = reactive(new Set<number>())

function toggleSeries(index: number): void {
  if (hiddenSeries.has(index)) hiddenSeries.delete(index)
  else if (hiddenSeries.size < props.spec.series.length - 1) hiddenSeries.add(index)
}

/** Drives the data-editing dialog, which flips open from the toolbar button. */
const editing = ref(false)

/** The editable copy; initialized from `initialDraft` when persisted across virtualization. */
const draft = ref<{ labels: string[]; series: Array<{ name?: string; values: number[] }> } | null>(
  props.initialDraft
    ? {
        labels: [...props.initialDraft.labels],
        series: props.initialDraft.series.map(entry => ({ ...entry, values: [...entry.values] })),
      }
    : null,
)

function publishDraft(): void {
  emit(
    'draft-change',
    draft.value
      ? {
          labels: [...draft.value.labels],
          series: draft.value.series.map(entry => ({ ...entry, values: [...entry.values] })),
        }
      : null,
  )
}

function ensureDraft(): NonNullable<typeof draft.value> {
  draft.value ??= {
    labels: [...props.spec.labels],
    series: props.spec.series.map((entry) => ({ ...entry, values: [...entry.values] }))
  }
  return draft.value
}

const newLabel = ref('')

function addRow(): void {
  const label = newLabel.value.trim()
  if (!label) return
  const data = ensureDraft()
  data.labels.push(label)
  for (const entry of data.series) entry.values.push(0)
  newLabel.value = ''
  publishDraft()
}

function removeRow(index: number): void {
  const data = ensureDraft()
  data.labels.splice(index, 1)
  for (const entry of data.series) entry.values.splice(index, 1)
  publishDraft()
}

function setCell(seriesIndex: number, rowIndex: number, raw: string): void {
  const numeric = Number(raw)
  const data = ensureDraft()
  const entry = data.series[seriesIndex]
  if (entry) entry.values[rowIndex] = Number.isFinite(numeric) ? numeric : 0
  publishDraft()
}

function setLabel(rowIndex: number, raw: string): void {
  ensureDraft().labels[rowIndex] = raw
  publishDraft()
}

/** What actually renders: draft over spec, minus hidden series, view applied. */
const effectiveSpec = computed<TxAiToolChartSpec>(() => {
  const base = draft.value ?? props.spec
  return {
    ...props.spec,
    type: view.value && isCartesian.value ? view.value : props.spec.type,
    labels: base.labels,
    series: base.series.filter((_, index) => !hiddenSeries.has(index))
  }
})

function chartExportSlug(): string {
  const raw = (props.spec.title || 'chart').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return raw || 'chart'
}

function handleExportCsv(): void {
  const csv = serializeChartToCsv(effectiveSpec.value)
  emit('export-csv', { csv, filename: `${chartExportSlug()}.csv` })
}

function handleExportPng(): void {
  const instance = chart.value
  if (!instance || typeof instance.getDataURL !== 'function') return
  try {
    const dataUrl = instance.getDataURL({ type: 'png', pixelRatio: 2 })
    if (dataUrl) {
      emit('export-png', { dataUrl, filename: `${chartExportSlug()}.png` })
    }
  }
  catch (error) {
    void error
  }
}

/** The rows the edit table shows — always the full, unfiltered data. */
const tableSeries = computed(() => (draft.value ?? props.spec).series)
const tableLabels = computed(() => (draft.value ?? props.spec).labels)

/** Shell tokens read off the live element, so both themes render true. */
interface ChartInk {
  primary: string
  secondary: string
  hairline: string
  palette: string[]
}

function buildOption(
  spec: TxAiToolChartSpec,
  ink: ChartInk,
  animate: boolean
): Record<string, unknown> {
  const label = spec.showValues ? { label: { show: true, fontSize: 10 } } : {}
  const legend =
    spec.series.length > 1
      ? { legend: { bottom: 0, textStyle: { fontSize: 11, color: ink.secondary } } }
      : {}
  const common = {
    animation: animate,
    color: ink.palette,
    backgroundColor: 'transparent',
    textStyle: { color: ink.secondary },
    ...(spec.title
      ? {
          title: {
            text: spec.title,
            left: 'center',
            textStyle: { fontSize: 13, color: ink.primary }
          }
        }
      : {}),
    tooltip: {},
    ...legend
  }

  // Radial and single-value families each need their own coordinate system, so
  // they are built whole rather than layered onto the cartesian defaults.
  if (spec.type === 'pie' || spec.type === 'doughnut') {
    // One ring only: later series would silently stack on top of each other.
    const values = spec.series[0]?.values ?? []
    return {
      ...common,
      tooltip: { trigger: 'item' },
      series: [
        {
          type: 'pie',
          radius: spec.type === 'doughnut' ? ['42%', '68%'] : '62%',
          data: spec.labels.map((name, index) => ({ name, value: values[index] ?? 0 })),
          ...label
        }
      ]
    }
  }

  if (spec.type === 'radar') {
    const max = Math.max(...spec.series.flatMap((entry) => entry.values), 0) || 1
    return {
      ...common,
      radar: { indicator: spec.labels.map((name) => ({ name, max })) },
      series: [
        {
          type: 'radar',
          data: spec.series.map((entry) => ({ name: entry.name, value: entry.values }))
        }
      ]
    }
  }

  if (spec.type === 'funnel') {
    const values = spec.series[0]?.values ?? []
    return {
      ...common,
      tooltip: { trigger: 'item' },
      series: [
        {
          type: 'funnel',
          data: spec.labels.map((name, index) => ({ name, value: values[index] ?? 0 })),
          ...label
        }
      ]
    }
  }

  if (spec.type === 'gauge') {
    // A gauge shows one reading; the first value is it.
    const value = spec.series[0]?.values[0] ?? 0
    return {
      ...common,
      legend: undefined,
      series: [
        {
          type: 'gauge',
          detail: { fontSize: 16, valueAnimation: true },
          data: [{ value, name: spec.series[0]?.name ?? spec.labels[0] ?? '' }]
        }
      ]
    }
  }

  if (spec.type === 'heatmap') {
    const rows = spec.series.map((entry) => entry.name ?? '')
    const data = spec.series.flatMap((entry, y) => entry.values.map((value, x) => [x, y, value]))
    const max = Math.max(...spec.series.flatMap((entry) => entry.values), 0) || 1
    return {
      ...common,
      legend: undefined,
      grid: { left: 60, right: 16, top: spec.title ? 48 : 24, bottom: 56 },
      xAxis: { type: 'category', data: spec.labels },
      yAxis: { type: 'category', data: rows },
      visualMap: { min: 0, max, calculable: true, orient: 'horizontal', left: 'center', bottom: 0 },
      series: [{ type: 'heatmap', data, ...label }]
    }
  }

  // Cartesian family: bar, line, area (a filled line) and scatter.
  const axisInk = {
    axisLabel: { color: ink.secondary },
    axisLine: { lineStyle: { color: ink.hairline } },
    splitLine: { lineStyle: { color: ink.hairline } },
    nameTextStyle: { color: ink.secondary }
  }
  const legendPresent = spec.series.length > 1
  // The zoom window is the range/time filter: wheel to zoom, drag the rail to
  // pan. Only once there are enough points for a window to mean anything.
  const zoomPresent = spec.labels.length > 6
  return {
    ...common,
    tooltip: { trigger: 'axis' },
    ...(zoomPresent
      ? {
          dataZoom: [
            { type: 'inside' },
            { type: 'slider', height: 14, bottom: legendPresent ? 22 : 2, brushSelect: false }
          ]
        }
      : {}),
    grid: {
      left: 48,
      right: 16,
      top: spec.title ? 48 : 24,
      bottom: 28 + (legendPresent ? 16 : 0) + (zoomPresent ? 20 : 0)
    },
    xAxis: {
      type: 'category',
      data: spec.labels,
      ...axisInk,
      ...(spec.xLabel ? { name: spec.xLabel } : {})
    },
    yAxis: { type: 'value', ...axisInk, ...(spec.yLabel ? { name: spec.yLabel } : {}) },
    series: spec.series.map((entry) => ({
      type: spec.type === 'area' ? 'line' : spec.type,
      ...(entry.name ? { name: entry.name } : {}),
      data: entry.values,
      ...(spec.type === 'line' || spec.type === 'area' ? { smooth: true } : {}),
      ...(spec.type === 'area' ? { areaStyle: {} } : {}),
      ...(spec.stacked && spec.type !== 'scatter' ? { stack: 'total' } : {}),
      ...label
    }))
  }
}

function isDark(): boolean {
  return document.documentElement.classList.contains('dark')
}

function readCssVar(style: CSSStyleDeclaration, names: readonly string[]): string {
  for (const name of names) {
    const val = style.getPropertyValue(name).trim()
    if (val) return val
  }
  return ''
}

function readInk(host: HTMLElement): ChartInk {
  const style = getComputedStyle(host)
  const paletteCandidates: Array<readonly string[]> = [
    ['--chart-1', '--tx-color-primary', '--shell-primary'],
    ['--chart-2', '--tx-color-success', '--shell-success'],
    ['--chart-3', '--tx-color-warning', '--shell-warning'],
    ['--chart-4', '--tx-color-danger', '--shell-danger'],
    ['--chart-5', '--tx-color-primary-light-3', '--tx-color-primary'],
    ['--chart-6', '--tx-color-info', '--shell-text-secondary'],
  ]
  const palette = paletteCandidates
    .map(names => readCssVar(style, names))
    .filter(Boolean)
  return {
    primary: readCssVar(style, ['--tx-text-color-primary', '--shell-text-primary']) || style.color || 'currentColor',
    secondary: readCssVar(style, ['--tx-text-color-secondary', '--shell-text-secondary']) || style.color || 'currentColor',
    hairline: readCssVar(style, ['--tx-border-color-light', '--shell-border']) || 'currentColor',
    palette: palette.length > 0 ? palette : ['currentColor'],
  }
}

/** Once the reader works the chart, updates morph instead of re-drawing. */
const interacted = computed(
  () => draft.value !== null || hiddenSeries.size > 0 || view.value !== null
)

async function render(reinit = false): Promise<void> {
  const host = hostRef.value
  if (!host) return

  try {
    // Imported on demand: charts are rare in a conversation and echarts is
    // heavy enough that the home surface should not pay for it up front.
    const echarts = await import('echarts')
    if (disposed) return
    const option = buildOption(
      effectiveSpec.value,
      readInk(host),
      props.motion !== 'none' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches && (props.animate || interacted.value)
    )
    if (chart.value && !reinit) {
      // In-place update: filtering, edits and view switches morph the marks.
      chart.value.setOption(option, true)
    } else {
      chart.value?.dispose()
      // The dark theme supplies series palettes; every piece of *text* is
      // overridden from the shell tokens so the chart reads in both themes.
      const instance = echarts.init(host, isDark() ? 'dark' : undefined, { renderer: 'canvas' })
      instance.setOption(option)
      chart.value = instance as unknown as typeof chart.value
    }
    failed.value = false
  } catch {
    failed.value = true
  }
}

/** The app flips `.dark` on <html>; charts re-render in the new palette. */
let themeObserver: MutationObserver | null = null

onMounted(() => {
  void render()
  if (typeof ResizeObserver !== 'undefined' && hostRef.value) {
    observer = new ResizeObserver(() => chart.value?.resize())
    observer.observe(hostRef.value)
  }
  if (typeof MutationObserver !== 'undefined') {
    // A theme flip swaps the palette, which needs a fresh init.
    themeObserver = new MutationObserver(() => void render(true))
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme']
    })
  }
})

function serializeSpec(spec: TxAiToolChartSpec): string {
  return JSON.stringify({
    type: spec.type,
    title: spec.title ?? '',
    xLabel: spec.xLabel ?? '',
    yLabel: spec.yLabel ?? '',
    stacked: Boolean(spec.stacked),
    showValues: Boolean(spec.showValues),
    labels: spec.labels,
    series: spec.series.map(entry => ({
      name: entry.name ?? '',
      values: entry.values,
    })),
  })
}

watch(
  () => serializeSpec(props.spec),
  (next, prev) => {
    if (next === prev)
      return
    draft.value = null
    view.value = null
    hiddenSeries.clear()
  },
)

watch(() => serializeSpec(effectiveSpec.value), () => void render())

onBeforeUnmount(() => {
  disposed = true
  observer?.disconnect()
  observer = null
  themeObserver?.disconnect()
  themeObserver = null
  chart.value?.dispose()
  chart.value = null
})
</script>

<template>
  <div class="tx-ai-tool-chart">
    <div v-if="!failed" class="tx-ai-tool-chart-Toolbar">
      <div class="tx-ai-tool-chart-Chips">
        <button
          v-for="(entry, index) in tableSeries"
          :key="index"
          class="tx-ai-tool-chart-Chip"
          :class="{ 'is-off': hiddenSeries.has(index) }"
          type="button"
          :aria-pressed="!hiddenSeries.has(index)"
          @click="toggleSeries(index)"
        >
          <span
            class="tx-ai-tool-chart-ChipDot"
            :style="{ background: SERIES_COLOR_TOKENS[index % SERIES_COLOR_TOKENS.length] }"
          />
          <span>{{ entry.name || `#${index + 1}` }}</span>
        </button>
      </div>

      <div class="tx-ai-tool-chart-Tools">
        <div v-if="isCartesian" class="tx-ai-tool-chart-Views" role="group">
          <button
            v-for="option in VIEW_OPTIONS"
            :key="option"
            class="tx-ai-tool-chart-View"
            :class="{ 'is-active': (view ?? spec.type) === option }"
            type="button"
            @click="view = option === spec.type ? null : option"
          >
            {{ chartLabels[option] }}
          </button>
        </div>
        <button
          class="tx-ai-tool-chart-ExportBtn"
          type="button"
          data-testid="chart-export-csv"
          :aria-label="chartLabels.exportCsv"
          @click="handleExportCsv"
        >
          <span class="i-ri-file-excel-2-line" aria-hidden="true" />
          <span>CSV</span>
        </button>
        <button
          class="tx-ai-tool-chart-ExportBtn"
          type="button"
          data-testid="chart-export-png"
          :aria-label="chartLabels.exportPng"
          @click="handleExportPng"
        >
          <span class="i-ri-image-line" aria-hidden="true" />
          <span>PNG</span>
        </button>
        <button
          ref="editButton"
          class="tx-ai-tool-chart-Edit"
          :class="{ 'is-active': editing }"
          type="button"
          aria-haspopup="dialog"
          :aria-expanded="editing"
          @click="editing = true"
        >
          <span class="i-ri-table-line" />
          <span>{{ chartLabels.edit }}</span>
        </button>
        <Teleport to="body">
          <TxFlipOverlay
            v-model="editing"
            :source="editButton"
            :header-title="chartLabels.edit"
            :header-desc="spec.title"
            :close-aria-label="chartLabels.close"
            :duration="motion === 'none' ? 0 : undefined"
            :card-style="{ width: 'min(760px, calc(100vw - 32px))', maxHeight: 'min(72dvh, 640px)' }"
          >
            <template #header-actions="{ close }">
              <TxButton variant="flat" size="sm" @click="close">
                {{ chartLabels.done }}
              </TxButton>
            </template>

            <template #default>
              <div class="tx-ai-tool-chart-Editor">
                <table class="tx-ai-tool-chart-Table">
                  <thead>
                    <tr>
                      <th>{{ chartLabels.label }}</th>
                      <th v-for="(entry, index) in tableSeries" :key="index">
                        {{ entry.name || `#${index + 1}` }}
                      </th>
                      <th aria-hidden="true" />
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="(label, rowIndex) in tableLabels" :key="rowIndex">
                      <td>
                        <input
                          class="tx-ai-tool-chart-Input"
                          :value="label"
                          :aria-label="`${chartLabels.label} #${rowIndex + 1}`"
                          @change="setLabel(rowIndex, ($event.target as HTMLInputElement).value)"
                        >
                      </td>
                      <td v-for="(entry, seriesIndex) in tableSeries" :key="seriesIndex">
                        <input
                          class="tx-ai-tool-chart-Input is-number"
                          type="number"
                          :value="entry.values[rowIndex] ?? 0"
                          :aria-label="`${entry.name || `#${seriesIndex + 1}`} (${label})`"
                          @change="
                            setCell(seriesIndex, rowIndex, ($event.target as HTMLInputElement).value)
                          "
                        >
                      </td>
                      <td>
                        <button
                          class="tx-ai-tool-chart-RowBtn"
                          type="button"
                          :aria-label="chartLabels.remove"
                          @click="removeRow(rowIndex)"
                        >
                          <span class="i-ri-delete-bin-line" />
                        </button>
                      </td>
                    </tr>
                  </tbody>
                </table>

                <form class="tx-ai-tool-chart-AddRow" @submit.prevent="addRow">
                  <input
                    v-model="newLabel"
                    class="tx-ai-tool-chart-Input"
                    :placeholder="chartLabels.addPlaceholder"
                    :aria-label="chartLabels.addPlaceholder"
                  >
                  <button class="tx-ai-tool-chart-AddBtn" type="submit" :disabled="!newLabel.trim()">
                    <span class="i-ri-add-line" />
                    <span>{{ chartLabels.add }}</span>
                  </button>
                </form>
              </div>
            </template>
          </TxFlipOverlay>
        </Teleport>
      </div>
    </div>

    <div v-show="!failed" ref="hostRef" class="tx-ai-tool-chart-Canvas" />

    <p v-if="failed" class="tx-ai-tool-chart-Failed" role="alert">
      {{ chartLabels.failed }}
    </p>
  </div>
</template>

<style lang="scss" scoped>
.tx-ai-tool-chart {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.tx-ai-tool-chart-Toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
}

.tx-ai-tool-chart-Chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tx-ai-tool-chart-Chip {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--shell-border, var(--tx-border-color-light));
  border-radius: var(--shell-radius-full, 999px);
  background: transparent;
  color: var(--shell-text-secondary, var(--tx-text-color-regular));
  font-family: inherit;
  font-size: var(--shell-fs-caption, 12px);
  cursor: pointer;
  transition: opacity 0.15s cubic-bezier(0.4, 0, 0.2, 1);

  &:hover {
    border-color: var(--shell-border-strong, var(--tx-border-color));
  }

  &:focus-visible {
    outline: 2px solid var(--shell-primary, var(--tx-color-primary));
    outline-offset: 2px;
  }

  &.is-off {
    opacity: 0.45;

    .tx-ai-tool-chart-ChipDot {
      background: var(--shell-text-muted, var(--tx-text-color-secondary)) !important;
    }
  }
}

.tx-ai-tool-chart-ChipDot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 999px;
}

.tx-ai-tool-chart-Tools {
  display: flex;
  gap: 6px;
  align-items: center;
}

.tx-ai-tool-chart-Views {
  display: inline-flex;
  padding: 2px;
  border: 1px solid var(--shell-border, var(--tx-border-color-light));
  border-radius: var(--shell-radius-full, 999px);
}

.tx-ai-tool-chart-View {
  height: 20px;
  padding: 0 9px;
  border: none;
  border-radius: var(--shell-radius-full, 999px);
  background: transparent;
  color: var(--shell-text-muted, var(--tx-text-color-secondary));
  font-family: inherit;
  font-size: var(--shell-fs-caption, 12px);
  cursor: pointer;

  &.is-active {
    background: var(--shell-surface-2, var(--tx-fill-color-light));
    color: var(--shell-text-primary, var(--tx-text-color-primary));
  }

  &:focus-visible {
    outline: 2px solid var(--shell-primary, var(--tx-color-primary));
    outline-offset: 1px;
  }
}

.tx-ai-tool-chart-Edit,
.tx-ai-tool-chart-ExportBtn {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--shell-border, var(--tx-border-color-light));
  border-radius: var(--shell-radius-full, 999px);
  background: transparent;
  color: var(--shell-text-secondary, var(--tx-text-color-regular));
  font-family: inherit;
  font-size: var(--shell-fs-caption, 12px);
  cursor: pointer;

  &:hover {
    border-color: var(--shell-border-strong, var(--tx-border-color));
  }

  &:focus-visible {
    outline: 2px solid var(--shell-primary, var(--tx-color-primary));
    outline-offset: 2px;
  }

  &.is-active {
    border-color: var(--shell-primary-border, var(--tx-color-primary-light-5));
    background: var(--shell-primary-soft, var(--tx-color-primary-light-9));
    color: var(--shell-primary, var(--tx-color-primary));
  }
}

.tx-ai-tool-chart-Canvas {
  width: 100%;
  height: 260px;
}

// Lives in the flip dialog body, which carries no padding of its own.
.tx-ai-tool-chart-Editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 2px 16px 16px;
}

.tx-ai-tool-chart-Table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--shell-fs-caption, 12px);

  th {
    padding: 2px 6px;
    color: var(--shell-text-muted, var(--tx-text-color-secondary));
    font-weight: 500;
    text-align: left;
  }

  td {
    padding: 2px 6px 2px 0;
  }
}

.tx-ai-tool-chart-Input {
  width: 100%;
  min-width: 64px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--shell-border, var(--tx-border-color-light));
  border-radius: var(--shell-radius-sm, 4px);
  background: var(--shell-bg, var(--tx-bg-color));
  color: var(--shell-text-primary, var(--tx-text-color-primary));
  font-family: inherit;
  font-size: var(--shell-fs-caption, 12px);
  outline: none;
  box-sizing: border-box;

  &:focus {
    border-color: var(--shell-primary, var(--tx-color-primary));
  }

  &.is-number {
    text-align: right;
  }
}

.tx-ai-tool-chart-RowBtn {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: var(--shell-radius-sm, 4px);
  background: transparent;
  color: var(--shell-text-muted, var(--tx-text-color-secondary));
  cursor: pointer;

  &:hover {
    background: var(--shell-danger-soft, var(--tx-color-danger-light-9));
    color: var(--shell-danger, var(--tx-color-danger));
  }

  &:focus-visible {
    outline: 2px solid var(--shell-primary, var(--tx-color-primary));
    outline-offset: 1px;
  }
}

.tx-ai-tool-chart-AddRow {
  display: flex;
  gap: 6px;
  align-items: center;

  .tx-ai-tool-chart-Input {
    max-width: 220px;
  }
}

.tx-ai-tool-chart-AddBtn {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--shell-border-strong, var(--tx-border-color));
  border-radius: var(--shell-radius-full, 999px);
  background: transparent;
  color: var(--shell-text-regular);
  font-family: inherit;
  font-size: var(--shell-fs-caption, 12px);
  cursor: pointer;

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  &:hover:not(:disabled) {
    background: var(--shell-surface, var(--tx-bg-color));
  }

  &:focus-visible {
    outline: 2px solid var(--shell-primary, var(--tx-color-primary));
    outline-offset: 2px;
  }
}

.tx-ai-tool-chart-Failed {
  margin: 0;
  color: var(--shell-text-muted, var(--tx-text-color-secondary));
  font-size: var(--shell-fs-sm, 13px);
}

@media (prefers-reduced-motion: reduce) {
  .tx-ai-tool-chart-Chip {
    transition: none;
  }
}
</style>
