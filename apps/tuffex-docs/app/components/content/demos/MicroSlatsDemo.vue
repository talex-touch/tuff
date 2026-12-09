<script setup lang="ts">
import type { MicroSlatsPreset } from '@talex-touch/tuffex-fx/micro-slats'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

const { locale } = useI18n()

const preset = ref<MicroSlatsPreset>('swell')
const color = ref('#a855f7')

const copy = computed(() => (locale.value === 'zh'
  ? {
      preset: '海浪预设',
      color: '主色',
      hint: '划过表面激起微光尾迹',
    }
  : {
      preset: 'Preset',
      color: 'Color',
      hint: 'Sweep pointer across slats to leave a glinting wake',
    }))

const presets: MicroSlatsPreset[] = ['swell', 'tide', 'storm', 'signal']
const colors = [
  { label: 'Violet', hex: '#a855f7' },
  { label: 'Cyan', hex: '#38bdf8' },
  { label: 'Emerald', hex: '#10b981' },
  { label: 'Amber', hex: '#f59e0b' },
]
</script>

<template>
  <div class="tx-demo-slats not-prose">
    <TxMicroSlats
      :preset="preset"
      :color="color"
      style="height: 260px; border-radius: 14px"
    >
      <div class="tx-demo-slats__overlay">
        <span class="tx-demo-slats__badge">{{ copy.hint }}</span>
      </div>
    </TxMicroSlats>

    <div class="tx-demo-slats__controls">
      <div class="tx-demo-slats__row">
        <span class="tx-demo-slats__label">{{ copy.preset }}</span>
        <div class="tx-demo-slats__group">
          <TxButton
            v-for="p in presets"
            :key="p"
            size="sm"
            :variant="preset === p ? 'primary' : 'secondary'"
            @click="preset = p"
          >
            {{ p }}
          </TxButton>
        </div>
      </div>

      <div class="tx-demo-slats__row">
        <span class="tx-demo-slats__label">{{ copy.color }}</span>
        <div class="tx-demo-slats__group">
          <TxButton
            v-for="c in colors"
            :key="c.hex"
            size="sm"
            :variant="color === c.hex ? 'primary' : 'secondary'"
            @click="color = c.hex"
          >
            {{ c.label }}
          </TxButton>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tx-demo-slats {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}

.tx-demo-slats__overlay {
  height: 100%;
  display: flex;
  align-items: flex-end;
  padding: 14px;
  pointer-events: none;
}

.tx-demo-slats__badge {
  font-size: 12px;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(12, 10, 18, 0.58);
  color: rgba(255, 255, 255, 0.88);
  backdrop-filter: blur(8px);
}

.tx-demo-slats__controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tx-demo-slats__row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.tx-demo-slats__label {
  min-width: 68px;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.tx-demo-slats__group {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
