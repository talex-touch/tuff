<script setup lang="ts">
import type { MetricCardChart } from '@talex-touch/tuffex/metric-card'
import { computed } from 'vue'

const { locale } = useI18n()
const isZh = computed(() => locale.value === 'zh')

const solarChart = computed<MetricCardChart>(() => ({
  type: 'area',
  domain: [0, 3.3],
  nowIndex: 5,
  series: [
    { value: 0.05, label: '06' },
    { value: 0.9, label: '09' },
    { value: 2.3, label: '11' },
    { value: 3.1, label: '13:05', displayValue: '3.1' },
    { value: 2.6, label: '15' },
    { value: 1.9, label: '18' },
    { value: 0.1, label: '21' },
  ],
  callouts: [{ index: 3, label: '3.1', placement: 'top', marker: 'ring' }],
  yTicks: [
    { value: 3, label: '3' },
    { value: 0, label: '0' },
  ],
  xTicks: [
    { value: 0, label: '06' },
    { value: 3, label: '12' },
    { value: 5, label: '18' },
    { value: 6, label: '21' },
  ],
}))
</script>

<template>
  <div class="gallery-metric-card">
    <TxMetricCard
      size="sm"
      :title="isZh ? '光伏发电' : 'Solar'"
      value="1.9"
      unit="kW"
      :meta="isZh ? '峰值 3.1 kW (13:05)' : 'Peak 3.1 kW at 13:05'"
      :scope="isZh ? '今日 · kW' : 'Today · kW'"
      icon="i-carbon-solar-panel"
      tone="amber"
      :delta="{ value: '0.5 kW', direction: 'up', tone: 'positive' }"
      :chart="solarChart"
      clickable
    />
  </div>
</template>

<style scoped>
.gallery-metric-card {
  width: 100%;
  max-width: 460px;
}
</style>
