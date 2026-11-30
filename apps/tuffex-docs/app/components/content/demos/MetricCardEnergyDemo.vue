<script setup lang="ts">
import type { MetricCardChart, MetricCardDelta, MetricCardScopeLegend, MetricCardTone } from '@talex-touch/tuffex/metric-card'
import { computed, ref } from 'vue'

const { locale } = useI18n()
const isZh = computed(() => locale.value === 'zh')

type SurfaceOption = 'refraction' | 'pure'
const surface = ref<SurfaceOption>('refraction')
const selectedId = ref<string | null>(null)

interface CardSpec {
  id: string
  title: string
  value: string
  unit: string
  meta: string
  scope: string
  scopeLegend?: MetricCardScopeLegend
  icon: string
  tone: MetricCardTone
  delta?: MetricCardDelta
  chart: MetricCardChart
}

const copy = computed(() => isZh.value
  ? {
      surfaceLabel: '材质',
      refraction: 'refraction（默认）',
      pure: 'pure（哑光实底）',
      hint: '悬停或聚焦右侧图表可用方向键逐点检视，点击卡片触发钻取。',
      selected: (title: string) => `已打开「${title}」详情视图`,
    }
  : {
      surfaceLabel: 'Surface',
      refraction: 'refraction (default)',
      pure: 'pure (matte)',
      hint: 'Hover or focus any micro-chart to scrub samples; click any card to drill down.',
      selected: (title: string) => `Opened drill-down for "${title}"`,
    })

const cards = computed<CardSpec[]>(() => {
  const zh = isZh.value
  return [
    {
      id: 'solar',
      title: zh ? '光伏发电' : 'Solar',
      value: '1.9',
      unit: 'kW',
      meta: zh ? '峰值 3.1 kW (13:05)' : 'Peak 3.1 kW at 13:05',
      scope: zh ? '今日 · kW' : 'Today · kW',
      icon: 'i-carbon-solar-panel',
      tone: 'amber',
      delta: { value: '0.5 kW', direction: 'up', tone: 'positive' },
      chart: {
        type: 'area',
        domain: [0, 3.3],
        nowIndex: 7,
        series: [
          { value: 0.02, label: '06' },
          { value: 0.55, label: '08' },
          { value: 1.45, label: '10' },
          { value: 2.42, label: '11' },
          { value: 3.1, label: '13:05', displayValue: '3.1' },
          { value: 2.95, label: '14' },
          { value: 2.48, label: '16' },
          { value: 1.9, label: '18' },
          { value: 0.92, label: '19:30' },
          { value: 0.05, label: '21' },
        ],
        callouts: [{ index: 4, label: '3.1', placement: 'top', marker: 'ring' }],
        yTicks: [
          { value: 3, label: '3' },
          { value: 1.5, label: '' },
          { value: 0, label: '0' },
        ],
        xTicks: [
          { value: 0, label: '06' },
          { value: 4, label: '12' },
          { value: 7, label: '18' },
          { value: 9, label: '21' },
        ],
      },
    },
    {
      id: 'heat-pump',
      title: zh ? '空气源热泵' : 'Heat pump',
      value: '3.8',
      unit: 'COP',
      meta: zh ? '1.4 kW · 今日化霜 3 次' : '1.4 kW · 3 defrosts today',
      scope: zh ? '今日 · COP' : 'Today · COP',
      scopeLegend: { shape: 'triangle', label: zh ? '化霜' : 'defrost' },
      icon: 'i-carbon-fire',
      tone: 'lime',
      delta: { value: '0.2', direction: 'up', tone: 'positive' },
      chart: {
        type: 'line',
        curve: 'linear',
        domain: [3, 4.5],
        nowIndex: 12,
        series: [
          { value: 3.78, label: '00' },
          { value: 3.88, label: '02' },
          { value: 3.94, label: '04' },
          { value: 3.66, label: '05' },
          { value: 3.96, label: '06' },
          { value: 3.91, label: '08' },
          { value: 3.55, label: '10' },
          { value: 3.82, label: '11' },
          { value: 3.74, label: '12' },
          { value: 3.68, label: '14' },
          { value: 3.62, label: '16' },
          { value: 3.34, label: '17' },
          { value: 3.72, label: '18' },
          { value: 3.76, label: '21' },
          { value: 3.78, label: '24' },
        ],
        band: { min: 3.5, max: 4.02, label: zh ? '目标区' : 'target' },
        events: [
          { index: 3, shape: 'triangle' },
          { index: 6, shape: 'triangle' },
          { index: 11, shape: 'triangle' },
        ],
        yTicks: [
          { value: 4.5, label: '4.5' },
          { value: 3, label: '3' },
        ],
        xTicks: [
          { value: 0, label: '00' },
          { value: 4, label: '06' },
          { value: 8, label: '12' },
          { value: 12, label: '18' },
          { value: 14, label: '24' },
        ],
      },
    },
    {
      id: 'battery',
      title: zh ? '储能电池' : 'Battery',
      value: '86',
      unit: '%',
      meta: zh ? '+1.2 kW · 预计 19:05 充满' : '+1.2 kW · full by 19:05',
      scope: zh ? '今日 · %' : 'Today · %',
      icon: 'i-carbon-battery-charging',
      tone: 'emerald',
      chart: {
        type: 'area',
        domain: [4, 106],
        nowIndex: 6,
        series: [
          { value: 56, label: '00' },
          { value: 47, label: '03' },
          { value: 39, label: '06' },
          { value: 34, label: '08', displayValue: '30' },
          { value: 58, label: '11' },
          { value: 82, label: '14' },
          { value: 86, label: '18' },
          { value: 100, label: '20' },
          { value: 100, label: '24' },
        ],
        referenceLines: [
          { value: 100, dashed: true },
          { value: 20, label: zh ? '保留' : 'reserve', dashed: true },
        ],
        callouts: [{ index: 3, label: '30', placement: 'bottom', marker: 'ring' }],
        yTicks: [
          { value: 100, label: '100' },
          { value: 20, label: '20' },
        ],
        xTicks: [
          { value: 0, label: '00' },
          { value: 2, label: '06' },
          { value: 4, label: '12' },
          { value: 6, label: '18' },
          { value: 8, label: '24' },
        ],
      },
    },
    {
      id: 'ev-charger',
      title: zh ? '电动车充电桩' : 'EV charger',
      value: '62',
      unit: '%',
      meta: zh ? '00:00–03:00 谷价充电 · 07:00 就绪' : 'Charging 00:00–03:00 · ready 07:00',
      scope: zh ? '今夜 · 谷价计划' : 'Tonight · plan over price',
      icon: 'i-carbon-car',
      tone: 'rose',
      chart: {
        type: 'line',
        curve: 'linear',
        domain: [0, 102],
        nowIndex: 0,
        series: [
          { value: 62, label: '18' },
          { value: 62, label: '20' },
          { value: 62, label: '22' },
          { value: 62, label: '00' },
          { value: 76, label: '01' },
          { value: 90, label: '02' },
          { value: 100, label: '03' },
          { value: 100, label: '05' },
          { value: 100, label: '06' },
          { value: 100, label: '07' },
        ],
        secondarySeries: [
          { value: 44 },
          { value: 48 },
          { value: 36 },
          { value: 22 },
          { value: 10 },
          { value: 8 },
          { value: 8 },
          { value: 11 },
          { value: 16 },
          { value: 18 },
        ],
        secondaryType: 'step',
        windows: [{ start: 3, end: 6, label: '00-03', labelPosition: 'bottom' }],
        callouts: [{ index: 9, marker: 'ring' }],
        yTicks: [
          { value: 100, label: '100' },
          { value: 62, label: '62' },
          { value: 0, label: '0' },
        ],
        xTicks: [
          { value: 0, label: '18' },
          { value: 3, label: '00' },
          { value: 8, label: '06' },
          { value: 9, label: '07', emphasis: true },
        ],
      },
    },
    {
      id: 'grid-price',
      title: zh ? '实时电价' : 'Grid price',
      value: '0.33',
      unit: '€/kWh',
      meta: zh ? '高于均价 0.21 · 00:00 起谷价' : 'Above avg 0.21 · cheap from 00:00',
      scope: zh ? '今日 · €/kWh' : 'Today · €/kWh',
      icon: 'i-carbon-flash',
      tone: 'coral',
      delta: { value: '57%', direction: 'up', tone: 'negative' },
      chart: {
        type: 'step',
        domain: [0.08, 0.42],
        nowIndex: 13,
        series: [
          { value: 0.14, label: '00' },
          { value: 0.12, label: '02' },
          { value: 0.11, label: '04' },
          { value: 0.12, label: '05' },
          { value: 0.19, label: '06' },
          { value: 0.27, label: '07' },
          { value: 0.31, label: '08' },
          { value: 0.26, label: '10' },
          { value: 0.21, label: '11' },
          { value: 0.18, label: '12' },
          { value: 0.19, label: '13' },
          { value: 0.15, label: '14' },
          { value: 0.22, label: '16' },
          { value: 0.33, label: '18' },
          { value: 0.33, label: '19' },
          { value: 0.36, label: '20', displayValue: '.36' },
          { value: 0.27, label: '21' },
          { value: 0.22, label: '22' },
          { value: 0.16, label: '24' },
        ],
        windows: [{ start: 0, end: 4, label: zh ? '谷价' : 'cheap', labelPosition: 'top' }],
        referenceLines: [{ value: 0.21, axisLabel: zh ? '均价' : 'avg', dashed: true }],
        callouts: [{ index: 15, label: '.36', placement: 'top', marker: 'ring' }],
        yTicks: [
          { value: 0.4, label: '.40' },
          { value: 0.1, label: '.10' },
        ],
        xTicks: [
          { value: 0, label: '00' },
          { value: 4, label: '06' },
          { value: 9, label: '12' },
          { value: 13, label: '18' },
          { value: 18, label: '24' },
        ],
      },
    },
    {
      id: 'self-sufficiency',
      title: zh ? '能源自给率' : 'Self-sufficiency',
      value: '81',
      unit: '%',
      meta: zh ? '近 7 天有 4 天达标' : '4 of 7 days on target',
      scope: zh ? '近 7 天 · %' : '7 days · %',
      icon: 'i-carbon-home',
      tone: 'violet',
      delta: { value: zh ? '6 点' : '6 pts', direction: 'up', tone: 'positive' },
      chart: {
        type: 'bar',
        domain: [60, 100],
        activeBarIndex: 6,
        series: [
          { value: 75, label: zh ? '一' : 'M' },
          { value: 82, label: zh ? '二' : 'T' },
          { value: 71, label: zh ? '三' : 'W' },
          { value: 88, label: zh ? '四' : 'T' },
          { value: 84, label: zh ? '五' : 'F' },
          { value: 79, label: zh ? '六' : 'S' },
          { value: 86, label: zh ? '日' : 'S' },
        ],
        referenceLines: [{ value: 80, dashed: true }],
        callouts: [{ index: 6, label: '86', placement: 'top', marker: 'none' }],
        yTicks: [
          { value: 100, label: '100' },
          { value: 80, label: '80' },
          { value: 60, label: '60' },
        ],
        xTicks: [
          { value: 0, label: zh ? '一' : 'M' },
          { value: 1, label: zh ? '二' : 'T' },
          { value: 2, label: zh ? '三' : 'W' },
          { value: 3, label: zh ? '四' : 'T' },
          { value: 4, label: zh ? '五' : 'F' },
          { value: 5, label: zh ? '六' : 'S' },
          { value: 6, label: zh ? '日' : 'S', emphasis: true },
        ],
      },
    },
  ]
})

const selectedTitle = computed(() =>
  cards.value.find(item => item.id === selectedId.value)?.title ?? '',
)
</script>

<template>
  <div class="mc-demo not-prose">
    <div class="mc-demo__toolbar">
      <div class="mc-demo__surfaces" role="group" :aria-label="copy.surfaceLabel">
        <TxButton
          size="sm"
          :type="surface === 'refraction' ? 'primary' : undefined"
          @click="surface = 'refraction'"
        >
          {{ copy.refraction }}
        </TxButton>
        <TxButton
          size="sm"
          :type="surface === 'pure' ? 'primary' : undefined"
          @click="surface = 'pure'"
        >
          {{ copy.pure }}
        </TxButton>
      </div>
      <span v-if="selectedTitle" class="mc-demo__feedback" role="status" aria-live="polite">
        {{ copy.selected(selectedTitle) }}
      </span>
      <span v-else class="mc-demo__hint">
        {{ copy.hint }}
      </span>
    </div>

    <div class="mc-demo__grid">
      <TxMetricCard
        v-for="item in cards"
        :key="item.id"
        :title="item.title"
        :value="item.value"
        :unit="item.unit"
        :meta="item.meta"
        :scope="item.scope"
        :scope-legend="item.scopeLegend"
        :icon="item.icon"
        :tone="item.tone"
        :delta="item.delta"
        :chart="item.chart"
        :surface="surface"
        clickable
        @click="selectedId = item.id"
      />
    </div>
  </div>
</template>

<style scoped>
.mc-demo {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}

.mc-demo__toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.mc-demo__surfaces {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.mc-demo__hint,
.mc-demo__feedback {
  font-size: 12px;
  line-height: 1.4;
}

.mc-demo__hint {
  color: var(--tx-text-color-secondary);
}

.mc-demo__feedback {
  font-weight: 500;
  color: var(--tx-color-primary);
}

.mc-demo__grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  width: 100%;
  max-width: 560px;
  margin: 0 auto;
}
</style>
