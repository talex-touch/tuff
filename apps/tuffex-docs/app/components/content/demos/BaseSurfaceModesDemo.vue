<script setup lang="ts">
import { computed } from 'vue'
import DemoStage from '~/components/docs/DemoStage.vue'

const { locale } = useI18n()

const labels = computed(() => {
  if (locale.value === 'zh') {
    return {
      hint: '点击右上角切换预设壁纸，对比八种 BaseSurface 材质的透光、模糊与折射差异。',
      pure: '纯色',
      mask: '遮罩',
      blur: '模糊',
      glass: '玻璃',
      refraction: '折射',
      acrylic: '亚克力',
      mica: '云母',
      plain: '无材质',
    }
  }
  return {
    hint: 'Switch stage wallpapers at top-right to compare blur, translucency, and refraction across all 8 BaseSurface modes.',
    pure: 'Pure',
    mask: 'Mask',
    blur: 'Blur',
    glass: 'Glass',
    refraction: 'Refraction',
    acrylic: 'Acrylic',
    mica: 'Mica',
    plain: 'Plain',
  }
})
</script>

<template>
  <DemoStage
    default-backdrop="ventura"
    :min-height="220"
    padding="48px 20px 24px"
    align="stretch"
    :hint="labels.hint"
  >
    <div class="base-surface-modes-demo__surfaces">
      <TxBaseSurface mode="pure" :radius="12" class="base-surface-modes-demo__item">
        {{ labels.pure }}
      </TxBaseSurface>
      <TxBaseSurface mode="mask" :opacity="0.6" :radius="12" class="base-surface-modes-demo__item">
        {{ labels.mask }}
      </TxBaseSurface>
      <TxBaseSurface mode="blur" :blur="8" :radius="12" class="base-surface-modes-demo__item">
        {{ labels.blur }}
      </TxBaseSurface>
      <TxBaseSurface mode="glass" :blur="11" :radius="12" class="base-surface-modes-demo__item">
        {{ labels.glass }}
      </TxBaseSurface>
      <TxBaseSurface mode="refraction" :blur="11" :radius="12" class="base-surface-modes-demo__item">
        {{ labels.refraction }}
      </TxBaseSurface>
      <TxBaseSurface mode="acrylic" :radius="12" class="base-surface-modes-demo__item">
        {{ labels.acrylic }}
      </TxBaseSurface>
      <TxBaseSurface mode="mica" :radius="12" class="base-surface-modes-demo__item">
        {{ labels.mica }}
      </TxBaseSurface>
      <TxBaseSurface mode="plain" :radius="12" class="base-surface-modes-demo__item base-surface-modes-demo__item--plain">
        {{ labels.plain }}
      </TxBaseSurface>
    </div>
  </DemoStage>
</template>

<style scoped>
.base-surface-modes-demo__surfaces {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}

.base-surface-modes-demo__item {
  width: 120px;
  height: 80px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 500;
  color: var(--tx-text-color-primary, #303133);
  font-size: 13px;
}

.base-surface-modes-demo__item--plain {
  color: var(--demo-stage-ink);
  text-shadow: var(--demo-stage-text-shadow);
}
</style>
