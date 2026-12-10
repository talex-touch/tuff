<script setup lang="ts">
import type { DataMosaicDigits, DataMosaicHandle, DataMosaicLayout, DataMosaicSource, DataMosaicStage } from '@talex-touch/tuffex-fx/data-mosaic'
import { computed, ref } from 'vue'
import { TxButton, TxDataMosaic, TxSlider } from '#components'

const { locale } = useI18n()

const copy = computed(() => locale.value === 'zh'
  ? {
      source: '数据源',
      layout: '布局',
      digits: '数字',
      stage: '舞台',
      cell: '格距',
      shrink: '收缩',
      accents: '标记',
      replay: '重播',
      label: '可调参数的数据马赛克',
      sources: { fluid: '流体', globe: '地球', bloom: '花枝' },
      layouts: { grid: '网格', adaptive: '自适应' },
      digitModes: { horizontal: '横排', vertical: '竖排', none: '隐藏' },
      stages: { adaptive: '跟随主题', obsidian: '曜石黑' },
    }
  : {
      source: 'Source',
      layout: 'Layout',
      digits: 'Digits',
      stage: 'Stage',
      cell: 'Cell',
      shrink: 'Shrink',
      accents: 'Markers',
      replay: 'Replay',
      label: 'Data mosaic with adjustable settings',
      sources: { fluid: 'Fluid', globe: 'Globe', bloom: 'Bloom' },
      layouts: { grid: 'Grid', adaptive: 'Adaptive' },
      digitModes: { horizontal: 'Horizontal', vertical: 'Vertical', none: 'Hidden' },
      stages: { adaptive: 'Adaptive', obsidian: 'Obsidian' },
    })

const sources: DataMosaicSource[] = ['fluid', 'globe', 'bloom']
const layouts: DataMosaicLayout[] = ['grid', 'adaptive']
const digitModes: DataMosaicDigits[] = ['horizontal', 'vertical', 'none']
const stages: DataMosaicStage[] = ['adaptive', 'obsidian']

const source = ref<DataMosaicSource>('bloom')
const layout = ref<DataMosaicLayout>('adaptive')
const digits = ref<DataMosaicDigits>('horizontal')
const stage = ref<DataMosaicStage>('adaptive')
const cell = ref(24)
const shrink = ref(0.4)
const accents = ref(2)
const mosaic = ref<DataMosaicHandle | null>(null)

function formatCell(value: number): string {
  return `${value} px`
}

function formatShrink(value: number): string {
  return value.toFixed(2)
}

function formatAccents(value: number): string {
  return String(value)
}
</script>

<template>
  <div class="dm-play not-prose">
    <div class="dm-play__controls">
      <div class="dm-play__group">
        <span class="dm-play__label">{{ copy.source }}</span>
        <TxButton
          v-for="option in sources"
          :key="option"
          size="sm"
          :variant="source === option ? 'primary' : 'secondary'"
          :aria-pressed="source === option"
          @click="source = option"
        >
          {{ copy.sources[option] }}
        </TxButton>
      </div>
      <div class="dm-play__group">
        <span class="dm-play__label">{{ copy.layout }}</span>
        <TxButton
          v-for="option in layouts"
          :key="option"
          size="sm"
          :variant="layout === option ? 'primary' : 'secondary'"
          :aria-pressed="layout === option"
          @click="layout = option"
        >
          {{ copy.layouts[option] }}
        </TxButton>
      </div>
      <div class="dm-play__group">
        <span class="dm-play__label">{{ copy.digits }}</span>
        <TxButton
          v-for="option in digitModes"
          :key="option"
          size="sm"
          :variant="digits === option ? 'primary' : 'secondary'"
          :aria-pressed="digits === option"
          @click="digits = option"
        >
          {{ copy.digitModes[option] }}
        </TxButton>
      </div>
      <div class="dm-play__group">
        <span class="dm-play__label">{{ copy.stage }}</span>
        <TxButton
          v-for="option in stages"
          :key="option"
          size="sm"
          :variant="stage === option ? 'primary' : 'secondary'"
          :aria-pressed="stage === option"
          @click="stage = option"
        >
          {{ copy.stages[option] }}
        </TxButton>
      </div>
    </div>

    <div class="dm-play__sliders">
      <div class="dm-play__slider-row">
        <span class="dm-play__label">{{ copy.cell }}</span>
        <TxSlider
          v-model="cell"
          class="dm-play__slider"
          :min="12"
          :max="40"
          :step="2"
          :aria-label="copy.cell"
          show-value
          :format-value="formatCell"
        />
      </div>
      <div class="dm-play__slider-row">
        <span class="dm-play__label">{{ copy.shrink }}</span>
        <TxSlider
          v-model="shrink"
          class="dm-play__slider"
          :min="0"
          :max="1"
          :step="0.05"
          :aria-label="copy.shrink"
          show-value
          :format-value="formatShrink"
        />
      </div>
      <div class="dm-play__slider-row">
        <span class="dm-play__label">{{ copy.accents }}</span>
        <TxSlider
          v-model="accents"
          class="dm-play__slider"
          :min="0"
          :max="8"
          :step="1"
          :aria-label="copy.accents"
          show-value
          :format-value="formatAccents"
        />
      </div>
      <TxButton size="sm" variant="secondary" @click="mosaic?.replay()">
        {{ copy.replay }}
      </TxButton>
    </div>

    <TxDataMosaic
      ref="mosaic"
      :source="source"
      :layout="layout"
      :digits="digits"
      :stage="stage"
      :cell="cell"
      :shrink="shrink"
      :accents="accents"
      aspect-ratio="16 / 10"
      :aria-label="copy.label"
    />
  </div>
</template>

<style scoped>
.dm-play {
  display: grid;
  gap: 14px;
  font-size: 13px;
  color: var(--tx-text-color-primary);
}

.dm-play__controls,
.dm-play__sliders {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 18px;
}

.dm-play__group,
.dm-play__slider-row {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.dm-play__label {
  flex: none;
  margin-right: 4px;
  font-size: 12px;
  white-space: nowrap;
  color: var(--tx-text-color-regular);
}

.dm-play__slider {
  width: 148px;
}
</style>
