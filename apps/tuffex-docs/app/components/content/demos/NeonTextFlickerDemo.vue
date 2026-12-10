<script setup lang="ts">
import type { NeonTextFlicker } from '@talex-touch/tuffex-fx/neon-text'
import { computed } from 'vue'

const { locale } = useI18n()
const isZh = computed(() => locale.value === 'zh')

// A fixed array, so the sign's faulty tube is chosen once rather than on every render.
const faultyGlyphs = [2]

const rows = computed<Array<{ flicker: NeonTextFlicker, text: string, color: string, note: string }>>(() => [
  {
    flicker: 'none',
    text: isZh.value ? '稳定' : 'Steady',
    color: '#2ee6ff',
    note: isZh.value ? '常亮不动' : 'Holds still',
  },
  {
    flicker: 'hum',
    text: isZh.value ? '嗡鸣' : 'Hum',
    color: '#ff3d8b',
    note: isZh.value ? '灯管轻微起伏，彼此错相' : 'Tubes waver, out of phase',
  },
  {
    flicker: 'faulty',
    text: isZh.value ? '接触不良' : 'Faulty',
    color: '#ffb547',
    note: isZh.value ? '第 3 根灯管偶尔掉电' : 'Tube 3 drops out now and then',
  },
])
</script>

<template>
  <div class="neon-flicker not-prose">
    <div v-for="row in rows" :key="row.flicker" class="neon-flicker__cell">
      <TxNeonText
        class="neon-flicker__text"
        :text="row.text"
        :color="row.color"
        :flicker="row.flicker"
        :faulty-glyphs="row.flicker === 'faulty' ? faultyGlyphs : undefined"
        ignition="fade"
        theme="dark"
      />
      <div class="neon-flicker__caption">
        <code>{{ row.flicker }}</code>
        <span>{{ row.note }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.neon-flicker {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
  padding: 16px;
  border-radius: 16px;
  background: #0d0e14;
}

.neon-flicker__cell {
  display: grid;
  justify-items: center;
  gap: 14px;
  padding: 28px 12px 16px;
}

.neon-flicker__text {
  font-size: 40px;
  font-weight: 600;
}

.neon-flicker__caption {
  display: grid;
  justify-items: center;
  gap: 4px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.62);
}

.neon-flicker__caption code {
  color: rgba(255, 255, 255, 0.86);
}
</style>
