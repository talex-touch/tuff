<script setup lang="ts">
import { computed } from 'vue'

const { locale } = useI18n()

const sizes = [14, 16, 20, 32] as const

const copy = computed(() => {
  const isZh = locale.value === 'zh'
  return {
    ring: isZh ? '默认 (ring)' : 'Default (ring)',
    spokes: isZh ? '径向射线 (spokes)' : 'Radial spokes (spokes)',
  }
})
</script>

<template>
  <div class="spinner-sizes-demo not-prose">
    <div class="spinner-sizes-demo__row">
      <span class="spinner-sizes-demo__title">{{ copy.ring }}</span>
      <div class="spinner-sizes-demo__items">
        <div v-for="size in sizes" :key="`ring-${size}`" class="spinner-sizes-demo__item">
          <TxSpinner :size="size" />
          <span class="spinner-sizes-demo__meta">{{ size }}px</span>
        </div>
      </div>
    </div>

    <div class="spinner-sizes-demo__row">
      <span class="spinner-sizes-demo__title">{{ copy.spokes }}</span>
      <div class="spinner-sizes-demo__items">
        <div v-for="size in sizes" :key="`spokes-${size}`" class="spinner-sizes-demo__item">
          <TxSpinner variant="spokes" :size="size" />
          <span class="spinner-sizes-demo__meta">{{ size }}px</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.spinner-sizes-demo {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.spinner-sizes-demo__row {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.spinner-sizes-demo__title {
  font-size: 12px;
  color: var(--tx-text-color-secondary, #909399);
}

.spinner-sizes-demo__items {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: flex-end;
}

.spinner-sizes-demo__item {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

.spinner-sizes-demo__meta {
  font-size: 11px;
  color: var(--tx-text-color-secondary, #909399);
  font-variant-numeric: tabular-nums;
}
</style>
