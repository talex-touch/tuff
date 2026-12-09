<script setup lang="ts">
import type { DataMosaicField, DataMosaicHandle } from '@talex-touch/tuffex-fx/data-mosaic'
import { computed, ref } from 'vue'
import { TxButton, TxDataMosaic } from '#components'

const { locale } = useI18n()

const copy = computed(() => locale.value === 'zh'
  ? {
      replay: '全部重播',
      fluid: '流体 · 自适应布局',
      globe: '地球 · 3 个标记',
      bloom: '花枝 · 低值收缩',
      field: '自定义场 · amber 色带',
      fluidLabel: '数字方格随一团漂移的云变化，云的边缘扫过舞台',
      globeLabel: '数字方格组成一颗旋转的地球，陆地上有三个标记',
      bloomLabel: '数字方格组成一根摇曳的花枝',
      fieldLabel: '数字方格显示两组相互叠加的波纹',
    }
  : {
      replay: 'Replay all',
      fluid: 'Fluid · adaptive layout',
      globe: 'Globe · 3 markers',
      bloom: 'Bloom · low values shrink',
      field: 'Custom field · amber ramp',
      fluidLabel: 'Numbered tiles over a drifting cloud whose rim sweeps across the stage',
      globeLabel: 'Numbered tiles forming a turning globe, with three markers on land',
      bloomLabel: 'Numbered tiles forming a swaying flowering branch',
      fieldLabel: 'Numbered tiles showing two overlapping sets of ripples',
    })

// Each stage is 4:5, so y distances are scaled by 5/4 to keep the ripples round.
const ripple: DataMosaicField = (x, y, t) => {
  const a = Math.hypot(x - 0.3, (y - 0.35) * 1.25)
  const b = Math.hypot(x - 0.72, (y - 0.68) * 1.25)
  return 0.5 + 0.25 * Math.sin(18 * a - 1.6 * t) + 0.25 * Math.sin(14 * b - 1.2 * t)
}

const fluid = ref<DataMosaicHandle | null>(null)
const globe = ref<DataMosaicHandle | null>(null)
const bloom = ref<DataMosaicHandle | null>(null)
const custom = ref<DataMosaicHandle | null>(null)

function replayAll(): void {
  for (const mosaic of [fluid.value, globe.value, bloom.value, custom.value])
    mosaic?.replay()
}
</script>

<template>
  <div class="dm-quartet not-prose">
    <div class="dm-quartet__grid">
      <figure class="dm-quartet__figure">
        <TxDataMosaic
          ref="fluid"
          source="fluid"
          stage="obsidian"
          layout="adaptive"
          aspect-ratio="4 / 5"
          :aria-label="copy.fluidLabel"
        />
        <figcaption>{{ copy.fluid }}</figcaption>
      </figure>
      <figure class="dm-quartet__figure">
        <TxDataMosaic
          ref="globe"
          source="globe"
          :cell="16"
          :accents="3"
          aspect-ratio="4 / 5"
          :aria-label="copy.globeLabel"
        />
        <figcaption>{{ copy.globe }}</figcaption>
      </figure>
      <figure class="dm-quartet__figure">
        <TxDataMosaic
          ref="bloom"
          source="bloom"
          :cell="16"
          :shrink="0.75"
          :threshold="0.05"
          aspect-ratio="4 / 5"
          :aria-label="copy.bloomLabel"
        />
        <figcaption>{{ copy.bloom }}</figcaption>
      </figure>
      <figure class="dm-quartet__figure">
        <TxDataMosaic
          ref="custom"
          :field="ripple"
          palette="amber"
          :cell="18"
          aspect-ratio="4 / 5"
          :aria-label="copy.fieldLabel"
        />
        <figcaption>{{ copy.field }}</figcaption>
      </figure>
    </div>
    <div class="dm-quartet__actions">
      <TxButton size="sm" variant="secondary" @click="replayAll">
        {{ copy.replay }}
      </TxButton>
    </div>
  </div>
</template>

<style scoped>
.dm-quartet {
  display: grid;
  gap: 14px;
  font-size: 13px;
  color: var(--tx-text-color-primary);
}

.dm-quartet__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.dm-quartet__figure {
  display: grid;
  gap: 8px;
  margin: 0;
}

.dm-quartet__figure figcaption {
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.dm-quartet__actions {
  display: flex;
  justify-content: flex-end;
}

@media (max-width: 640px) {
  .dm-quartet__grid {
    grid-template-columns: 1fr;
  }
}
</style>
