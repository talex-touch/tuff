<script setup lang="ts">
import type { TxNeonTextInstance } from '@talex-touch/tuffex-fx/neon-text'
import { computed, ref } from 'vue'

const { locale } = useI18n()
const isZh = computed(() => locale.value === 'zh')

const tubes = [
  { id: 'rose', color: '#ff3d8b', en: 'Rose', zh: '玫红' },
  { id: 'cyan', color: '#2ee6ff', en: 'Cyan', zh: '青' },
  { id: 'amber', color: '#ffb547', en: 'Amber', zh: '琥珀' },
] as const

type TubeId = typeof tubes[number]['id']

const sign = ref<TxNeonTextInstance>()
const powered = ref(true)
const tube = ref<TubeId>('rose')
const state = ref<'striking' | 'ignited' | 'extinguished'>('striking')

const color = computed(() => tubes.find(item => item.id === tube.value)?.color)
const text = computed(() => (isZh.value ? '通宵营业' : 'Open Late'))

const stateLabel = computed(() => {
  if (state.value === 'ignited')
    return isZh.value ? '已点亮（ignited）' : 'Lit (ignited)'
  if (state.value === 'extinguished')
    return isZh.value ? '已熄灭（extinguished）' : 'Dark (extinguished)'
  return isZh.value ? '切换中…' : 'Switching…'
})

function toggle(): void {
  powered.value = !powered.value
  state.value = 'striking'
}

function replay(): void {
  state.value = 'striking'
  sign.value?.replay()
}
</script>

<template>
  <div class="neon-sign not-prose">
    <div class="neon-sign__plate">
      <TxNeonText
        ref="sign"
        class="neon-sign__text"
        :text="text"
        :color="color"
        :powered="powered"
        theme="dark"
        @ignited="state = 'ignited'"
        @extinguished="state = 'extinguished'"
      />
    </div>

    <div class="neon-sign__controls">
      <TxButton size="sm" :type="powered ? 'primary' : undefined" @click="toggle">
        {{ powered ? (isZh ? '断电' : 'Switch off') : (isZh ? '通电' : 'Switch on') }}
      </TxButton>
      <TxButton size="sm" :disabled="!powered" @click="replay">
        {{ isZh ? '重新点亮' : 'Replay' }}
      </TxButton>
      <div class="neon-sign__group" role="group" :aria-label="isZh ? '灯管颜色' : 'Tube colour'">
        <TxButton
          v-for="item in tubes"
          :key="item.id"
          size="sm"
          :type="tube === item.id ? 'primary' : undefined"
          @click="tube = item.id"
        >
          {{ isZh ? item.zh : item.en }}
        </TxButton>
      </div>
      <span class="neon-sign__state" aria-live="polite">{{ stateLabel }}</span>
    </div>
  </div>
</template>

<style scoped>
.neon-sign {
  display: grid;
  gap: 12px;
}

.neon-sign__plate {
  display: grid;
  place-items: center;
  min-height: 180px;
  padding: 32px 24px;
  border-radius: 16px;
  background: radial-gradient(120% 90% at 50% 40%, #1b1d27, #0b0c11);
}

.neon-sign__text {
  font-size: clamp(36px, 7vw, 60px);
  font-weight: 600;
  letter-spacing: 0.04em;
}

.neon-sign__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.neon-sign__group {
  display: flex;
  gap: 6px;
}

.neon-sign__state {
  margin-left: auto;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}
</style>
