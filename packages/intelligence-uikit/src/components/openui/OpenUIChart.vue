<script setup lang="ts">
import type { EChartsCoreOption, EChartsType } from 'echarts/core'
import { BarChart, FunnelChart, GaugeChart, HeatmapChart, LineChart, PieChart, RadarChart, ScatterChart } from 'echarts/charts'
import { AriaComponent, GridComponent, LegendComponent, RadarComponent, TooltipComponent, VisualMapComponent } from 'echarts/components'
import { init, use } from 'echarts/core'
import { SVGRenderer } from 'echarts/renderers'
import { inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { OPENUI_CONTEXT } from './context'

const props = defineProps<{ spec: Record<string, unknown> }>()
use([
  BarChart,
  LineChart,
  PieChart,
  ScatterChart,
  RadarChart,
  FunnelChart,
  GaugeChart,
  HeatmapChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  RadarComponent,
  VisualMapComponent,
  AriaComponent,
  SVGRenderer,
])
const ctx = inject(OPENUI_CONTEXT)!
const element = ref<HTMLElement>()
let chart: EChartsType | undefined
let resize: ResizeObserver | undefined
let theme: MutationObserver | undefined

function readToken(styles: CSSStyleDeclaration, names: string[], fallback: string): string {
  for (const name of names) {
    const value = styles.getPropertyValue(name).trim()
    if (value)
      return value
  }
  return fallback
}

function draw() {
  if (!element.value)
    return
  try {
    const spec = props.spec
    const rows = (Array.isArray(spec.data) ? spec.data : []).filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
    const series = (Array.isArray(spec.series) ? spec.series : []).map(String)
    const x = String(spec.x ?? '')
    const styles = getComputedStyle(element.value)
    const primary = readToken(styles, ['--chart-1', '--tx-color-primary', '--shell-primary'], '#2b7fd9')
    const colors = [
      primary,
      readToken(styles, ['--chart-2', '--tx-color-success', '--shell-success'], '#26794e'),
      readToken(styles, ['--chart-3', '--tx-color-warning', '--shell-warning'], '#946210'),
      readToken(styles, ['--chart-4', '--tx-color-danger', '--shell-danger'], '#c4342b'),
      readToken(styles, ['--chart-5', '--tx-color-primary-light-3'], '#7c3aed'),
      readToken(styles, ['--chart-6', '--tx-color-info'], '#0891b2'),
    ]
    const text = styles.color
    const border = readToken(styles, ['--tx-border-color-light', '--shell-border'], '#e5e5e5')
    const chartType = String(spec.type ?? 'bar')
    const format = (value: number) => {
      if (spec.format === 'percent')
        return `${value}%`
      if (spec.format === 'currency') {
        try {
          return value.toLocaleString(undefined, { style: 'currency', currency: String(spec.currency ?? 'USD'), maximumFractionDigits: 2 })
        }
        catch {
          return String(value)
        }
      }
      return value.toLocaleString()
    }

    let option: EChartsCoreOption
    if (chartType === 'pie' || chartType === 'doughnut') {
      option = {
        animation: false,
        color: colors,
        textStyle: { color: text, fontFamily: styles.fontFamily },
        aria: { enabled: true },
        tooltip: { trigger: 'item', renderMode: 'richText', valueFormatter: (value: unknown) => format(Number(value)) },
        series: [{
          type: 'pie',
          radius: chartType === 'doughnut' ? ['44%', '72%'] : '72%',
          label: { color: text },
          data: rows.map(row => ({ name: String(row[x] ?? ''), value: Number(row[series[0] ?? 'value']) || 0 })),
        }],
      }
    }
    else if (chartType === 'radar') {
      const maxVal = Math.max(1, ...rows.flatMap(row => series.map(name => Number(row[name]) || 0)))
      option = {
        animation: false,
        color: colors,
        textStyle: { color: text, fontFamily: styles.fontFamily },
        aria: { enabled: true },
        tooltip: { trigger: 'item', renderMode: 'richText' },
        legend: { show: series.length > 1, textStyle: { color: text }, bottom: 0 },
        radar: { indicator: rows.map(row => ({ name: String(row[x] ?? ''), max: maxVal })) },
        series: [{
          type: 'radar',
          data: series.map(name => ({ name, value: rows.map(row => Number(row[name]) || 0) })),
        }],
      }
    }
    else if (chartType === 'funnel') {
      option = {
        animation: false,
        color: colors,
        textStyle: { color: text, fontFamily: styles.fontFamily },
        aria: { enabled: true },
        tooltip: { trigger: 'item', renderMode: 'richText', valueFormatter: (value: unknown) => format(Number(value)) },
        series: [{
          type: 'funnel',
          label: { color: text },
          data: rows.map(row => ({ name: String(row[x] ?? ''), value: Number(row[series[0] ?? 'value']) || 0 })),
        }],
      }
    }
    else if (chartType === 'gauge') {
      const value = Number(rows[0]?.[series[0] ?? 'value']) || 0
      const gaugeName = String(rows[0]?.[x] ?? series[0] ?? '')
      option = {
        animation: false,
        color: colors,
        textStyle: { color: text, fontFamily: styles.fontFamily },
        aria: { enabled: true },
        series: [{
          type: 'gauge',
          detail: { fontSize: 16, color: text, formatter: (v: number) => format(v) },
          data: [{ value, name: gaugeName }],
        }],
      }
    }
    else if (chartType === 'heatmap') {
      const heatData = rows.flatMap((row, xi) =>
        series.map((name, yi) => [xi, yi, Number(row[name]) || 0]),
      )
      const maxVal = Math.max(1, ...heatData.map(entry => entry[2]!))
      option = {
        animation: false,
        textStyle: { color: text, fontFamily: styles.fontFamily },
        aria: { enabled: true },
        tooltip: { position: 'top', renderMode: 'richText' },
        grid: { left: 16, right: 16, top: 16, bottom: 48, containLabel: true },
        xAxis: { type: 'category', data: rows.map(row => String(row[x] ?? '')), axisLabel: { color: text } },
        yAxis: { type: 'category', data: series, axisLabel: { color: text } },
        visualMap: { min: 0, max: maxVal, orient: 'horizontal', left: 'center', bottom: 0, textStyle: { color: text } },
        series: [{ type: 'heatmap', data: heatData }],
      }
    }
    else {
      option = {
        animation: false,
        color: colors,
        textStyle: { color: text, fontFamily: styles.fontFamily },
        aria: { enabled: true },
        tooltip: { trigger: chartType === 'scatter' ? 'item' : 'axis', renderMode: 'richText', valueFormatter: (value: unknown) => format(Number(value)) },
        legend: { show: series.length > 1, textStyle: { color: text }, bottom: 0 },
        grid: { left: 12, right: 12, top: 20, bottom: series.length > 1 ? 36 : 12, containLabel: true },
        xAxis: { type: 'category', data: rows.map(row => String(row[x] ?? '')), axisLabel: { color: text }, axisLine: { lineStyle: { color: border } } },
        yAxis: { type: 'value', axisLabel: { color: text, formatter: format }, splitLine: { lineStyle: { color: border } } },
        series: series.map(name => ({
          name,
          type: chartType === 'bar' ? 'bar' : chartType === 'scatter' ? 'scatter' : 'line',
          ...(chartType === 'area' ? { areaStyle: { opacity: 0.18 } } : {}),
          ...(spec.stacked && chartType !== 'scatter' ? { stack: 'total' } : {}),
          data: rows.map(row => Number(row[name]) || 0),
        })),
      }
    }
    chart ??= init(element.value, undefined, { renderer: 'svg' })
    chart.setOption(option, { notMerge: true })
  }
  catch {
    ctx.notice(ctx.labels.value.chartError ?? 'This chart could not be rendered.')
  }
}

onMounted(() => {
  draw()
  if (typeof ResizeObserver !== 'undefined') {
    resize = new ResizeObserver(() => chart?.resize())
    resize.observe(element.value!)
  }
  theme = new MutationObserver(draw)
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
})

watch(() => props.spec, async () => {
  await nextTick()
  draw()
})

onBeforeUnmount(() => {
  resize?.disconnect()
  theme?.disconnect()
  chart?.dispose()
})
</script>

<template>
  <div ref="element" class="tx-ai-openui__chart" role="img" :aria-label="`${spec.type} chart of ${Array.isArray(spec.series) ? spec.series.join(', ') : ''}`" :style="{ height: `${Math.max(160, Math.min(640, Number(spec.height ?? 260)))}px` }" />
</template>
