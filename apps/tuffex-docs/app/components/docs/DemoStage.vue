<script setup lang="ts">
import type { DemoBackdropId } from '~/data/demo-backdrops'
import { computed, ref, watch } from 'vue'
import {
  DEMO_BACKDROP_IDS,
  DEMO_BACKDROP_PRESETS,
  resolveDemoBackdropUrl,
} from '~/data/demo-backdrops'

const props = withDefaults(defineProps<{
  modelValue?: DemoBackdropId
  defaultBackdrop?: DemoBackdropId
  backdrops?: readonly DemoBackdropId[]
  hint?: string
  minHeight?: number | string
  padding?: string
  showSwitcher?: boolean
  align?: 'center' | 'stretch'
}>(), {
  modelValue: undefined,
  defaultBackdrop: 'sonoma',
  backdrops: () => DEMO_BACKDROP_IDS,
  hint: undefined,
  minHeight: 240,
  padding: '50px 20px 42px',
  showSwitcher: true,
  align: 'center',
})

const emit = defineEmits<{
  'update:modelValue': [value: DemoBackdropId]
}>()

const { locale } = useI18n()
const runtimeConfig = useRuntimeConfig()

const internalBackdrop = ref<DemoBackdropId>(props.modelValue ?? props.defaultBackdrop)

watch(
  () => props.modelValue,
  (next) => {
    if (next)
      internalBackdrop.value = next
  },
)

const activeBackdrop = computed<DemoBackdropId>({
  get: () => props.modelValue ?? internalBackdrop.value,
  set: (value) => {
    internalBackdrop.value = value
    emit('update:modelValue', value)
  },
})

const activePreset = computed(() => DEMO_BACKDROP_PRESETS[activeBackdrop.value] ?? DEMO_BACKDROP_PRESETS.sonoma)
const isDarkBackdrop = computed(() => activePreset.value.darkChrome)
const isPlain = computed(() => activePreset.value.id === 'plain')

const imageUrl = computed(() =>
  resolveDemoBackdropUrl(runtimeConfig.app.baseURL || '/', activePreset.value.imagePath),
)

const backdropOptions = computed(() =>
  props.backdrops
    .map(id => DEMO_BACKDROP_PRESETS[id])
    .filter(Boolean),
)

const isZh = computed(() => locale.value.startsWith('zh'))

const stageStyle = computed<Record<string, string>>(() => ({
  minHeight: typeof props.minHeight === 'number' ? `${props.minHeight}px` : props.minHeight,
  padding: props.padding,
  backgroundColor: activePreset.value.fallbackColor,
}))
</script>

<template>
  <div
    class="demo-stage not-prose"
    :class="[
      `demo-stage--${activePreset.id}`,
      `demo-stage--align-${align}`,
      {
        'demo-stage--dark-backdrop': isDarkBackdrop,
        'demo-stage--light-backdrop': !isDarkBackdrop && !isPlain,
        'demo-stage--plain': isPlain,
      },
    ]"
    :style="stageStyle"
  >
    <img
      v-if="imageUrl"
      :key="activePreset.id"
      class="demo-stage__img"
      :src="imageUrl"
      alt=""
      aria-hidden="true"
      decoding="async"
    >

    <div v-if="$slots.art" class="demo-stage__art" aria-hidden="true">
      <slot name="art" :backdrop="activeBackdrop" :is-dark-backdrop="isDarkBackdrop" />
    </div>

    <div v-if="hint || $slots.header || (showSwitcher && backdropOptions.length > 1)" class="demo-stage__bar">
      <div class="demo-stage__bar-left">
        <slot name="header" :backdrop="activeBackdrop" :is-dark-backdrop="isDarkBackdrop">
          <p v-if="hint" class="demo-stage__hint">
            {{ hint }}
          </p>
        </slot>
      </div>

      <div
        v-if="showSwitcher && backdropOptions.length > 1"
        class="demo-stage__swatches"
        role="radiogroup"
        :aria-label="isZh ? '切换舞台壁纸' : 'Stage backdrop'"
      >
        <button
          v-for="item in backdropOptions"
          :key="item.id"
          type="button"
          class="demo-stage__swatch"
          :class="{
            'is-active': activeBackdrop === item.id,
            'is-light-swatch': !item.darkChrome,
          }"
          :style="{ background: item.swatch }"
          :title="isZh ? item.label.zh : item.label.en"
          :aria-label="isZh ? item.label.zh : item.label.en"
          :aria-pressed="activeBackdrop === item.id"
          @click="activeBackdrop = item.id"
        />
      </div>
    </div>

    <div class="demo-stage__content">
      <slot :backdrop="activeBackdrop" :is-dark-backdrop="isDarkBackdrop" />
    </div>

    <div v-if="$slots.status" class="demo-stage__status">
      <slot name="status" :backdrop="activeBackdrop" :is-dark-backdrop="isDarkBackdrop" />
    </div>
  </div>
</template>

<style scoped>
.demo-stage {
  --demo-stage-ink: var(--tx-text-color-primary, #303133);
  --demo-stage-ink-muted: var(--tx-text-color-secondary, #909399);
  --demo-stage-text-shadow: none;

  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  border-radius: 18px;
  overflow: hidden;
  box-sizing: border-box;
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5);
}

.demo-stage--align-stretch {
  align-items: stretch;
  justify-content: flex-start;
}

.demo-stage--dark-backdrop {
  --demo-stage-ink: rgb(255 255 255 / 0.96);
  --demo-stage-ink-muted: rgb(255 255 255 / 0.88);
  --demo-stage-text-shadow: 0 1px 6px rgb(0 0 0 / 0.42);

  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.16);
}

.demo-stage--light-backdrop {
  --demo-stage-ink: rgb(15 23 42 / 0.9);
  --demo-stage-ink-muted: rgb(15 23 42 / 0.66);
  --demo-stage-text-shadow: 0 1px 2px rgb(255 255 255 / 0.65);

  box-shadow: inset 0 0 0 1px rgb(15 23 42 / 0.08);
}

.demo-stage--dark-backdrop :deep(.tx-surface-icon__label--outside) {
  color: rgb(255 255 255 / 0.94);
  text-shadow: 0 1px 4px rgb(0 0 0 / 0.38);
}

.demo-stage__img {
  position: absolute;
  inset: 0;
  z-index: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center;
  pointer-events: none;
  user-select: none;
}

.demo-stage__art {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
}

.demo-stage__bar {
  position: absolute;
  top: 12px;
  right: 14px;
  left: 16px;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  pointer-events: none;
}

.demo-stage__bar-left {
  min-width: 0;
  pointer-events: auto;
}

.demo-stage__hint {
  margin: 0;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  line-height: 1.35;
  color: var(--demo-stage-ink-muted);
  background: rgb(15 23 42 / 0.38);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.16);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
}

.demo-stage--light-backdrop .demo-stage__hint {
  background: rgb(255 255 255 / 0.72);
  color: rgb(15 23 42 / 0.82);
  box-shadow: inset 0 0 0 1px rgb(15 23 42 / 0.08);
}

.demo-stage--plain .demo-stage__hint {
  padding: 0;
  background: transparent;
  box-shadow: none;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
}

.demo-stage__swatches {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  gap: 6px;
  padding: 4px 5px;
  border-radius: 999px;
  background: rgb(15 23 42 / 0.24);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.22);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  pointer-events: auto;
}

.demo-stage--light-backdrop .demo-stage__swatches,
.demo-stage--plain .demo-stage__swatches {
  background: rgb(255 255 255 / 0.66);
  box-shadow: inset 0 0 0 1px rgb(15 23 42 / 0.1);
}

:global(.dark) .demo-stage--plain .demo-stage__swatches {
  background: rgb(255 255 255 / 0.1);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.14);
}

.demo-stage__swatch {
  width: 15px;
  height: 15px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  cursor: pointer;
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.42);
  transition: transform 140ms ease, box-shadow 140ms ease;
}

.demo-stage__swatch.is-light-swatch {
  box-shadow: inset 0 0 0 1px rgb(15 23 42 / 0.18);
}

.demo-stage__swatch:hover {
  transform: scale(1.1);
}

.demo-stage__swatch.is-active {
  transform: scale(1.14);
  box-shadow: 0 0 0 1.5px #fff, 0 0 0 3px rgb(15 23 42 / 0.34);
}

.demo-stage__content {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
}

.demo-stage--align-stretch .demo-stage__content {
  align-items: stretch;
  justify-content: flex-start;
}

.demo-stage__status {
  position: absolute;
  right: 14px;
  bottom: 10px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  color: var(--demo-stage-ink-muted);
  background: rgb(15 23 42 / 0.36);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.16);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
}

.demo-stage--light-backdrop .demo-stage__status {
  background: rgb(255 255 255 / 0.72);
  color: rgb(15 23 42 / 0.78);
  box-shadow: inset 0 0 0 1px rgb(15 23 42 / 0.08);
}

.demo-stage--plain .demo-stage__status {
  padding: 0;
  background: transparent;
  box-shadow: none;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
}

.demo-stage__status :deep(strong) {
  color: var(--demo-stage-ink);
  font-weight: 600;
}
</style>
