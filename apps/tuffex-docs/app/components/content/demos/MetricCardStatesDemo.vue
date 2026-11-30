<script setup lang="ts">
import type { MetricCardChart, MetricCardSize } from '@talex-touch/tuffex/metric-card'
import { computed, ref } from 'vue'

const { locale } = useI18n()
const isZh = computed(() => locale.value === 'zh')

const size = ref<MetricCardSize>('md')
const loading = ref(false)

const latencyChart = computed<MetricCardChart>(() => ({
  type: 'area',
  domain: [0, 120],
  nowIndex: 5,
  series: [
    { value: 52, label: '00' },
    { value: 46, label: '04' },
    { value: 58, label: '08' },
    { value: 92, label: '12' },
    { value: 66, label: '16' },
    { value: 46, label: '20' },
    { value: 42, label: '24' },
  ],
  band: { min: 18, max: 58, label: isZh.value ? 'SLA' : 'SLA' },
  callouts: [{ index: 3, label: '92', placement: 'top', marker: 'ring' }],
  yTicks: [
    { value: 120, label: '120' },
    { value: 0, label: '0' },
  ],
  xTicks: [
    { value: 0, label: '00' },
    { value: 3, label: '12' },
    { value: 6, label: '24' },
  ],
}))

const throughputChart = computed<MetricCardChart>(() => ({
  type: 'bar',
  domain: [0, 100],
  activeBarIndex: 5,
  series: [
    { value: 64, label: '10m' },
    { value: 72, label: '8m' },
    { value: 58, label: '6m' },
    { value: 81, label: '4m' },
    { value: 77, label: '2m' },
    { value: 94, label: isZh.value ? '现在' : 'Now' },
  ],
  referenceLines: [{ value: 75, dashed: true }],
  callouts: [{ index: 5, label: '94', placement: 'top', marker: 'none' }],
  yTicks: [
    { value: 100, label: '100' },
    { value: 0, label: '0' },
  ],
}))
</script>

<template>
  <div class="mc-states not-prose">
    <div class="mc-states__controls">
      <div class="mc-states__group">
        <TxButton
          v-for="tier in (['sm', 'md', 'lg'] as const)"
          :key="tier"
          size="sm"
          :type="size === tier ? 'primary' : undefined"
          @click="size = tier"
        >
          {{ tier }}
        </TxButton>
      </div>
      <TxButton size="sm" :type="loading ? 'primary' : undefined" @click="loading = !loading">
        {{ isZh ? (loading ? '显示内容' : '切换骨架屏') : (loading ? 'Show content' : 'Toggle loading') }}
      </TxButton>
    </div>

    <div class="mc-states__stack">
      <TxMetricCard
        :size="size"
        :loading="loading"
        :title="isZh ? '边缘延迟 P95' : 'Edge latency P95'"
        value="46"
        unit="ms"
        :meta="isZh ? '峰值 92 ms (12:00) · 低于 SLA 上限' : 'Peak 92 ms at 12:00 · inside SLA'"
        :scope="isZh ? '24 小时 · ms' : '24h · ms'"
        icon="i-carbon-flash"
        tone="primary"
        :delta="{ value: '12 ms', direction: 'down', tone: 'positive' }"
        :chart="latencyChart"
        clickable
      />

      <TxMetricCard
        :size="size"
        :loading="loading"
        :title="isZh ? '网关吞吐' : 'Gateway throughput'"
        value="94"
        unit="k/s"
        :meta="isZh ? '当前处于只读禁用态示例' : 'Disabled state preview'"
        :scope="isZh ? '近 10 分钟' : 'Last 10m'"
        icon="i-carbon-energy-renewable"
        tone="success"
        :delta="{ value: '17%', direction: 'up', tone: 'positive' }"
        :chart="throughputChart"
        clickable
        disabled
      />
    </div>
  </div>
</template>

<style scoped>
.mc-states {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}

.mc-states__controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.mc-states__group {
  display: inline-flex;
  gap: 6px;
}

.mc-states__stack {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  width: 100%;
  max-width: 560px;
  margin: 0 auto;
}
</style>
