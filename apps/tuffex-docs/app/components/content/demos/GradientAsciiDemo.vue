<script setup lang="ts">
import type { GradientAsciiPreset, GradientAsciiShape } from '@talex-touch/tuffex-fx/gradient-ascii'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

const { locale } = useI18n()

const preset = ref<GradientAsciiPreset>('atmosphere')
const shape = ref<GradientAsciiShape>('horizon')

const copy = computed(() => (locale.value === 'zh'
  ? {
      hint: '移动指针扰动字符，点击触发扩散波纹',
      shape: '光场形状',
      preset: '预设色板',
    }
  : {
      hint: 'Move cursor to scramble glyphs · click to dispatch a wave',
      shape: 'Shape',
      preset: 'Preset',
    }))

const shapes: GradientAsciiShape[] = ['horizon', 'pinch', 'rise', 'eclipse']
const presets: GradientAsciiPreset[] = ['atmosphere', 'aurora', 'ember', 'violet', 'mono']
</script>

<template>
  <div class="tx-demo-ascii not-prose">
    <TxGradientAscii
      :preset="preset"
      :shape="shape"
      style="height: 260px; border-radius: 14px"
    >
      <div class="tx-demo-ascii__overlay">
        <span class="tx-demo-ascii__badge">{{ copy.hint }}</span>
      </div>
    </TxGradientAscii>

    <div class="tx-demo-ascii__controls">
      <div class="tx-demo-ascii__row">
        <span class="tx-demo-ascii__label">{{ copy.shape }}</span>
        <div class="tx-demo-ascii__group">
          <TxButton
            v-for="s in shapes"
            :key="s"
            size="sm"
            :variant="shape === s ? 'primary' : 'secondary'"
            @click="shape = s"
          >
            {{ s }}
          </TxButton>
        </div>
      </div>

      <div class="tx-demo-ascii__row">
        <span class="tx-demo-ascii__label">{{ copy.preset }}</span>
        <div class="tx-demo-ascii__group">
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
    </div>
  </div>
</template>

<style scoped>
.tx-demo-ascii {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}

.tx-demo-ascii__overlay {
  height: 100%;
  display: flex;
  align-items: flex-end;
  justify-content: flex-start;
  padding: 14px;
  pointer-events: none;
}

.tx-demo-ascii__badge {
  font-size: 12px;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(10, 12, 20, 0.56);
  color: rgba(255, 255, 255, 0.88);
  backdrop-filter: blur(8px);
}

.tx-demo-ascii__controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tx-demo-ascii__row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.tx-demo-ascii__label {
  min-width: 68px;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.tx-demo-ascii__group {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
