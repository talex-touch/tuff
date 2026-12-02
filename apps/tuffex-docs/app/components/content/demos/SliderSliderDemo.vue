<script setup lang="ts">
import { computed, ref } from 'vue'

type ThumbVariant = 'refraction' | 'glass' | 'blur' | 'solid'

const { locale } = useI18n()

const activeVariant = ref<ThumbVariant>('refraction')
const activeValue = ref(42)

const tierValues = ref<Record<ThumbVariant, number>>({
  refraction: 68,
  glass: 56,
  blur: 44,
  solid: 32,
})

const tiers = computed(() => (locale.value === 'zh'
  ? [
      { key: 'refraction' as const, label: '琉光折射', badge: 'refraction · 默认', note: 'SVG 透镜折射' },
      { key: 'glass' as const, label: '玻璃', badge: 'glass', note: '轻量晶体 CSS 玻璃' },
      { key: 'blur' as const, label: '模糊', badge: 'blur', note: '轻柔毛玻璃' },
      { key: 'solid' as const, label: '实色', badge: 'solid', note: '纯白不透明胶囊' },
    ]
  : [
      { key: 'refraction' as const, label: 'Refraction', badge: 'refraction · default', note: 'SVG optical lens' },
      { key: 'glass' as const, label: 'Glass', badge: 'glass', note: 'Crystal CSS glass' },
      { key: 'blur' as const, label: 'Blur', badge: 'blur', note: 'Sheer frosted blur' },
      { key: 'solid' as const, label: 'Solid', badge: 'solid', note: 'Opaque white capsule' },
    ]))

const copy = computed(() => (locale.value === 'zh'
  ? {
      hint: '静止与悬停保持不透明白胶囊；按住、拖拽或点击跳转时切换为四档材质并纵向膨大。',
      previewLabel: '切换材质',
      activeTitle: '当前交互预览',
      compareTitle: '四档材质对比（均支持按住拖拽与两端越界回弹）',
      currentValue: '当前值',
    }
  : {
      hint: 'Rest & idle hover keep an opaque white capsule; press, drag, or jump to crossfade into each swollen material tier.',
      previewLabel: 'Thumb material',
      activeTitle: 'Interactive preview',
      compareTitle: '4-tier material comparison (press & drag with overdrag enabled)',
      currentValue: 'Value',
    }))
</script>

<template>
  <div class="slider-material-demo not-prose">
    <div class="slider-material-demo__bar">
      <span class="slider-material-demo__hint">{{ copy.hint }}</span>
      <TxRadioGroup v-model="activeVariant" type="button" indicator-variant="glass" :aria-label="copy.previewLabel">
        <TxRadio v-for="tier in tiers" :key="tier.key" :value="tier.key">
          {{ tier.label }}
        </TxRadio>
      </TxRadioGroup>
    </div>

    <div class="slider-material-demo__card">
      <div class="slider-material-demo__head">
        <span>{{ copy.activeTitle }}</span>
        <span class="slider-material-demo__meta">{{ activeVariant }} · {{ copy.currentValue }}: {{ activeValue }}</span>
      </div>
      <TxSlider
        v-model="activeValue"
        :min="0"
        :max="100"
        :step="1"
        :thumb-variant="activeVariant"
        show-value
        overdrag
      />
    </div>

    <div class="slider-material-demo__card">
      <div class="slider-material-demo__head">
        <span>{{ copy.compareTitle }}</span>
      </div>
      <div class="slider-material-demo__list">
        <div v-for="tier in tiers" :key="tier.key" class="slider-material-demo__row">
          <div class="slider-material-demo__row-meta">
            <span class="slider-material-demo__tier">{{ tier.label }}</span>
            <code class="slider-material-demo__code">{{ tier.badge }}</code>
            <span class="slider-material-demo__note">{{ tier.note }}</span>
          </div>
          <TxSlider
            v-model="tierValues[tier.key]"
            :min="0"
            :max="100"
            :step="1"
            :thumb-variant="tier.key"
            show-value
            overdrag
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.slider-material-demo {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
  max-width: 560px;
}

.slider-material-demo__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
}

.slider-material-demo__hint {
  font-size: 13px;
  color: var(--tx-text-color-regular, #606266);
}

.slider-material-demo__card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border-radius: 14px;
  background: var(--tx-bg-color-overlay, #ffffff);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5);
}

.slider-material-demo__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 500;
  color: var(--tx-text-color-secondary, #909399);
}

.slider-material-demo__meta {
  font-variant-numeric: tabular-nums;
}

.slider-material-demo__list {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.slider-material-demo__row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.slider-material-demo__row-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.slider-material-demo__tier {
  font-weight: 500;
  color: var(--tx-text-color-primary, #303133);
}

.slider-material-demo__code {
  padding: 1px 6px;
  border-radius: 6px;
  font-size: 11px;
  background: var(--tx-fill-color-light, #f5f7fa);
  color: var(--tx-text-color-regular, #606266);
}

.slider-material-demo__note {
  color: var(--tx-text-color-secondary, #909399);
}
</style>
