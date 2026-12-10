<script setup lang="ts">
import type { SegmentedSliderEmits, SegmentedSliderProps, SegmentedSliderSegment } from './types'
import { computed, onMounted, ref } from 'vue'
import { useMorphWindow } from '../../../../utils/use-morph-window'
import { useTxFxComponent } from '../../../../utils/surface-provider'
import { useSegmentedSliderMotion } from './use-segmented-slider-motion'

defineOptions({
  name: 'TxSegmentedSlider',
})

const props = withDefaults(defineProps<SegmentedSliderProps>(), {
  modelValue: 0,
  segments: () => [],
  disabled: false,
  showLabels: true,
  vertical: false,
  thumbVariant: 'solid',
})

const emit = defineEmits<SegmentedSliderEmits>()

const sliderRef = ref<HTMLDivElement | null>(null)
const trackRef = ref<HTMLDivElement | null>(null)
const thumbBodyRef = ref<HTMLDivElement | null>(null)
const focusVisible = ref(false)
const glassSurfaceComponent = useTxFxComponent('glass-surface')

const useBlurThumb = computed(() => props.thumbVariant === 'blur')
const useCssGlassThumb = computed(() => props.thumbVariant === 'glass')
const useRefractionThumb = computed(() => props.thumbVariant === 'refraction')

const currentIndex = computed(() => {
  const index = props.segments.findIndex(seg => seg.value === props.modelValue)
  return Math.max(0, index)
})

// Moving the value eases the stops and labels into their new colours; a hover
// repaints at once.
const morphing = useMorphWindow(() => props.modelValue, 200)

const segmentDenom = computed(() => {
  return Math.max(1, props.segments.length - 1)
})

function segmentLeftPercent(index: number) {
  return (index / segmentDenom.value) * 100
}

function segmentStyle(index: number) {
  const value = `${segmentLeftPercent(index)}%`
  return props.vertical ? { bottom: value } : { left: value }
}

function selectIndex(index: number) {
  if (props.disabled)
    return
  const segment = props.segments[index]
  if (!segment || segment.value === props.modelValue)
    return
  emit('update:modelValue', segment.value)
  emit('change', segment.value)
}

const motion = useSegmentedSliderMotion({
  rootRef: sliderRef,
  trackRef,
  thumbBodyRef,
  segments: computed(() => props.segments),
  currentIndex,
  disabled: computed(() => props.disabled),
  vertical: computed(() => props.vertical),
  thumbVariant: computed(() => props.thumbVariant),
  onLiveSelect(segment) {
    if (segment.value !== props.modelValue)
      emit('update:modelValue', segment.value)
  },
  onCommitSelect(segment) {
    if (segment.value !== props.modelValue)
      emit('update:modelValue', segment.value)
    emit('change', segment.value)
  },
})

function handleSegmentClick(segment: SegmentedSliderSegment) {
  if (props.disabled || motion.shouldSuppressClick())
    return
  emit('update:modelValue', segment.value)
  emit('change', segment.value)
}

function onSegmentFocus(event: FocusEvent) {
  if (motion.isDragging.value) {
    focusVisible.value = false
    return
  }
  const el = event.target as HTMLElement
  try {
    focusVisible.value = el.matches(':focus-visible')
  }
  catch {
    focusVisible.value = false
  }
}

function onSegmentBlur() {
  focusVisible.value = false
}

/**
 * A row of mutually exclusive stops is a radio group, and a radio group moves
 * with the arrow keys: Tab reaches the row once and lands on the current stop.
 * The vertical layout stacks bottom-to-top, so Up advances there.
 */
function onKeydown(event: KeyboardEvent) {
  if (props.disabled || props.segments.length === 0)
    return

  const forward = props.vertical ? ['ArrowUp', 'ArrowRight'] : ['ArrowRight', 'ArrowDown']
  const backward = props.vertical ? ['ArrowDown', 'ArrowLeft'] : ['ArrowLeft', 'ArrowUp']
  const last = props.segments.length - 1

  let next = -1
  if (forward.includes(event.key))
    next = Math.min(last, currentIndex.value + 1)
  else if (backward.includes(event.key))
    next = Math.max(0, currentIndex.value - 1)
  else if (event.key === 'Home')
    next = 0
  else if (event.key === 'End')
    next = last
  else
    return

  event.preventDefault()
  selectIndex(next)
  segmentRefs.value[next]?.focus()
}

const segmentRefs = ref<(HTMLButtonElement | null)[]>([])

function setSegmentRef(el: Element | null, index: number) {
  segmentRefs.value[index] = el as HTMLButtonElement | null
}

onMounted(() => {
  // Auto select first segment if no value provided and segments exist
  if (props.modelValue == null && props.segments.length > 0) {
    const first = props.segments[0]
    if (first)
      emit('update:modelValue', first.value)
  }
})
</script>

<template>
  <div
    ref="sliderRef"
    class="tx-segmented-slider"
    :class="{
      'is-disabled': disabled,
      'is-vertical': vertical,
      'is-focused': focusVisible,
      'is-morphing': morphing,
      'is-dragging': motion.isDragging.value,
      'is-springing': motion.isSpringing.value,
      'is-dark': motion.isDarkMode.value,
      [`is-thumb-${thumbVariant}`]: true,
    }"
    role="radiogroup"
    :aria-disabled="disabled || undefined"
    :aria-orientation="vertical ? 'vertical' : 'horizontal'"
    @keydown="onKeydown"
  >
    <!-- Track -->
    <div
      ref="trackRef"
      class="tx-segmented-slider__track"
      @pointerdown="motion.onTrackPointerDown"
    >
      <div class="tx-segmented-slider__progress" :style="motion.progressStyle.value" />

      <!-- Segments -->
      <button
        v-for="(segment, index) in segments"
        :key="segment.value"
        :ref="el => setSegmentRef(el as Element | null, index)"
        type="button"
        class="tx-segmented-slider__segment"
        :class="{
          'is-active': segment.value === modelValue,
          'is-completed': index < currentIndex,
        }"
        :style="segmentStyle(index)"
        :disabled="disabled"
        role="radio"
        :aria-checked="segment.value === modelValue"
        :tabindex="disabled || index !== currentIndex ? -1 : 0"
        :aria-label="segment.label ?? String(segment.value)"
        @focus="onSegmentFocus"
        @blur="onSegmentBlur"
        @click="handleSegmentClick(segment)"
      >
        <span class="tx-segmented-slider__dot" />
        <span v-if="showLabels && segment.label" class="tx-segmented-slider__label">
          {{ segment.label }}
        </span>
      </button>

      <!-- 4-tier capsule & active translucent bead (`solid` | `blur` | `glass` | `refraction`). -->
      <div
        v-if="segments.length > 0"
        class="tx-segmented-slider__thumb"
        :class="{
          'is-active': motion.surfaceActive.value,
          'is-glass-active': motion.glassActive.value,
          'is-hovered': motion.hovered.value,
          'is-dragging': motion.isDragging.value,
          'is-dark': motion.isDarkMode.value,
        }"
        :style="motion.thumbStyle.value"
        aria-hidden="true"
      >
        <div ref="thumbBodyRef" class="tx-segmented-slider__thumb-body">
          <span
            class="tx-segmented-slider__capsule"
            :class="{ 'is-hidden': motion.surfaceActive.value }"
          />
          <span
            v-if="useBlurThumb"
            class="tx-segmented-slider__blur"
            :class="{ 'is-active': motion.surfaceActive.value }"
            aria-hidden="true"
          />
          <span
            v-else-if="useCssGlassThumb"
            class="tx-segmented-slider__css-glass"
            :class="{ 'is-active': motion.surfaceActive.value }"
            aria-hidden="true"
          />
          <component
            :is="glassSurfaceComponent"
            v-else-if="useRefractionThumb && glassSurfaceComponent"
            class="tx-segmented-slider__glass"
            :class="{ 'is-active': motion.surfaceActive.value }"
            engine="lens"
            :width="motion.glassBox.value.width"
            :height="motion.glassBox.value.height"
            :border-radius="motion.glassRadius.value"
            :bezel="motion.glassLensProps.value.bezel"
            :thickness="motion.glassLensProps.value.thickness"
            :ior="motion.glassLensProps.value.ior"
            :refraction="motion.glassLensProps.value.refraction"
            :zoom="motion.glassLensProps.value.zoom"
            :dispersion="motion.glassLensProps.value.dispersion"
            :rim-light="motion.glassLensProps.value.rimLight"
            :rim-saturation="motion.glassLensProps.value.rimSaturation"
            :saturation="motion.glassLensProps.value.saturation"
            :frost="motion.glassLensProps.value.frost"
            :background-opacity="0"
            aria-hidden="true"
          />
          <span
            v-else-if="useRefractionThumb"
            class="tx-segmented-slider__css-glass"
            :class="{ 'is-active': motion.surfaceActive.value }"
            aria-hidden="true"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style lang="scss">
@use '../../../style/mixins.scss' as *;

.tx-segmented-slider {
  --tx-segmented-slider-height: 32px;
  --tx-segmented-slider-track-height: 4px;
  --tx-segmented-slider-dot-size: 16px;
  --tx-segmented-slider-dot-active-size: 20px;
  --tx-segmented-slider-thumb-width: 26px;
  --tx-segmented-slider-thumb-height: 22px;
  --tx-segmented-slider-capsule-rim: color-mix(in srgb, var(--tx-border-color, #dcdfe6) 72%, rgb(15 23 42 / 0.16));
  --tx-segmented-slider-capsule-shadow: 1px 2px 6px rgb(15 23 42 / 0.16), 0.5px 1px 2px rgb(15 23 42 / 0.1);

  --_b-bg: rgb(255 255 255 / 0.34);
  --_b-rgb: 15 23 42;
  --_b-a1: 0.12;
  --_b-a2: 0.06;
  --_b-o: rgb(15 23 42 / 0.1);
  --_b-rim: rgb(15 23 42 / 0.18);
  --_b-top: rgb(255 255 255 / 0.72);

  --_g-rgb: 15 23 42;
  --_g-a1: 0.14;
  --_g-a2: 0.08;
  --_g-a3: 0.09;
  --_g-a4: 0.05;
  --_g-o: rgb(15 23 42 / 0.12);
  --_g-rim: rgb(15 23 42 / 0.22);
  --_g-top: rgb(255 255 255 / 0.92);
  --_g-bot: rgb(15 23 42 / 0.12);
  --_g-sheen: linear-gradient(180deg, rgb(255 255 255 / 0.42) 0%, rgb(255 255 255 / 0.06) 52%, rgb(15 23 42 / 0.06) 100%);
  --_g-bg: rgb(255 255 255 / 0.14);
  --_g-cbr: 1.04;
  --_g-fb: rgb(255 255 255 / 0.18);
  --_g-br: 1.03;

  position: relative;
  width: 100%;
  min-height: var(--tx-segmented-slider-height);
  padding: 8px 0;
  overflow: visible;

  &.is-dark {
    --tx-segmented-slider-capsule-rim: rgb(255 255 255 / 0.24);
    --tx-segmented-slider-capsule-shadow: 1px 2px 8px rgb(0 0 0 / 0.4), 0.5px 1px 2px rgb(0 0 0 / 0.26);
    --_b-bg: rgb(255 255 255 / 0.16);
    --_b-rgb: 0 0 0;
    --_b-a1: 0.28;
    --_b-a2: 0.14;
    --_b-o: transparent;
    --_b-rim: rgb(255 255 255 / 0.24);
    --_b-top: rgb(255 255 255 / 0.36);
    --_g-rgb: 0 0 0;
    --_g-a1: 0.32;
    --_g-a2: 0.18;
    --_g-a3: 0.24;
    --_g-a4: 0.12;
    --_g-o: transparent;
    --_g-rim: rgb(255 255 255 / 0.28);
    --_g-top: rgb(255 255 255 / 0.52);
    --_g-bot: rgb(255 255 255 / 0.14);
    --_g-sheen: linear-gradient(180deg, rgb(255 255 255 / 0.2) 0%, rgb(255 255 255 / 0.03) 54%, rgb(255 255 255 / 0.08) 100%);
    --_g-bg: rgb(255 255 255 / 0.1);
    --_g-cbr: 1.1;
    --_g-fb: rgb(255 255 255 / 0.12);
    --_g-br: 1.08;
  }

  &:hover:not(.is-disabled) {
    --tx-segmented-slider-capsule-rim: color-mix(in srgb, var(--tx-border-color, #dcdfe6) 66%, rgb(15 23 42 / 0.24));
    --tx-segmented-slider-capsule-shadow: 1.5px 3px 9px rgb(15 23 42 / 0.2), 0.5px 1px 3px rgb(15 23 42 / 0.12);

    &.is-dark {
      --tx-segmented-slider-capsule-rim: rgb(255 255 255 / 0.34);
      --tx-segmented-slider-capsule-shadow: 1.5px 3px 11px rgb(0 0 0 / 0.48), 0.5px 1px 3px rgb(0 0 0 / 0.3);
    }
  }

  &.is-dragging {
    user-select: none;
    -webkit-user-select: none;
  }

  &__track {
    position: relative;
    height: var(--tx-segmented-slider-track-height);
    background: color-mix(in srgb, var(--tx-text-color-primary, #303133) 12%, transparent);
    border-radius: 999px;
    overflow: visible;
    touch-action: pan-y;
    cursor: pointer;
    margin: calc((var(--tx-segmented-slider-thumb-height) - var(--tx-segmented-slider-track-height)) / 2)
      calc(var(--tx-segmented-slider-thumb-width) / 2);
  }

  &__progress {
    position: absolute;
    left: 0;
    top: 0;
    height: 100%;
    background: linear-gradient(
      90deg,
      color-mix(in srgb, var(--tx-color-primary, #409eff) 62%, transparent),
      var(--tx-color-primary, #409eff)
    );
    border-radius: 999px;
    transition:
      width 0.32s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1)),
      height 0.32s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1));
  }

  &.is-dragging .tx-segmented-slider__progress,
  &.is-springing .tx-segmented-slider__progress {
    transition: none;
  }

  &__segment {
    appearance: none;
    position: absolute;
    top: 50%;
    transform: translate(-50%, -50%);
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font: inherit;
    outline: none;
    z-index: 2;

    @media (pointer: coarse) {
      &::before {
        content: '';
        position: absolute;
        inset: -12px;
        border-radius: 999px;
      }
    }

    &:disabled {
      cursor: not-allowed;
    }

    &:focus-visible {
      .tx-segmented-slider__dot {
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--tx-color-primary, #409eff) 35%, transparent);
      }
    }

    &:hover:not(:disabled):not(.is-active) {
      .tx-segmented-slider__dot {
        border-color: color-mix(in srgb, var(--tx-color-primary, #409eff) 55%, transparent);
        transform: scale(1.12);
      }

      .tx-segmented-slider__label {
        color: var(--tx-text-color-primary, #303133);
      }
    }

    &.is-active {
      .tx-segmented-slider__dot {
        width: var(--tx-segmented-slider-dot-active-size);
        height: var(--tx-segmented-slider-dot-active-size);
        background: var(--tx-color-primary, #409eff);
        border-color: var(--tx-color-primary, #409eff);
        box-shadow: 2px 4px 12px color-mix(in srgb, var(--tx-color-primary, #409eff) 35%, transparent);
      }

      .tx-segmented-slider__label {
        color: var(--tx-color-primary, #409eff);
        font-weight: var(--tx-font-weight-semibold, 600);
      }
    }

    &.is-completed {
      .tx-segmented-slider__dot {
        background: var(--tx-color-primary, #409eff);
        border-color: var(--tx-color-primary, #409eff);
      }
    }
  }

  &__dot {
    display: block;
    box-sizing: border-box;
    width: var(--tx-segmented-slider-dot-size);
    height: var(--tx-segmented-slider-dot-size);
    border-radius: 50%;
    background: var(--tx-bg-color, #ffffff);
    border: 2px solid var(--tx-border-color, #dcdfe6);
    transition:
      width 0.2s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1)),
      height 0.2s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1)),
      transform 0.2s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1)),
      box-shadow 0.2s ease;
    margin: 0 auto;
    position: relative;
    z-index: 2;
  }

  &__label {
    position: absolute;
    top: calc(100% + 8px);
    left: 50%;
    transform: translateX(-50%);
    font-size: 12px;
    color: var(--tx-text-color-secondary, #909399);
    white-space: nowrap;
    transition: font-weight 0.2s ease;
    line-height: 1.2;
  }

  &__thumb {
    position: absolute;
    width: var(--tx-segmented-slider-thumb-width);
    height: var(--tx-segmented-slider-thumb-height);
    border-radius: 999px;
    pointer-events: none;
    z-index: 4;
    will-change: transform;
  }

  &__thumb-body {
    position: relative;
    width: 100%;
    height: 100%;
    border-radius: inherit;
    pointer-events: none;
    will-change: translate, scale;
  }

  &__capsule {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    background: var(--tx-color-white, #fff);
    box-shadow:
      inset 0 0 0 1px var(--tx-segmented-slider-capsule-rim),
      inset 0 1px 0.5px rgb(255 255 255 / 0.92),
      var(--tx-segmented-slider-capsule-shadow);
    opacity: 1;
    transition: opacity 110ms ease-out 35ms, box-shadow 180ms ease;

    &.is-hidden {
      opacity: 0;
      transition: opacity 65ms ease-out, box-shadow 180ms ease;
    }

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
  }

  &.is-focused:not(.is-dragging) .tx-segmented-slider__capsule {
    box-shadow:
      inset 0 0 0 1px var(--tx-segmented-slider-capsule-rim),
      inset 0 1px 0.5px rgb(255 255 255 / 0.92),
      var(--tx-segmented-slider-capsule-shadow),
      0 0 0 3px var(--tx-focus-ring-color, color-mix(in srgb, var(--tx-color-primary, #409eff) 72%, white));
  }

  &__blur {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    opacity: 0;
    background: var(--_b-bg);
    -webkit-backdrop-filter: blur(4px) saturate(1.25);
    backdrop-filter: blur(4px) saturate(1.25);
    box-shadow:
      calc(1px + 1px * var(--tx-glass-lift, 0))
        calc(2px + 2px * var(--tx-glass-lift, 0))
        calc(8px + 6px * var(--tx-glass-lift, 0))
        rgb(var(--_b-rgb) / calc(var(--_b-a1) + var(--_b-a2) * var(--tx-glass-lift, 0))),
      0 0 0 0.5px var(--_b-o),
      inset 0 0 0 1px var(--_b-rim),
      inset 0 1px 0.5px var(--_b-top);
    transition: opacity 110ms ease-out;

    &.is-active {
      opacity: 1;
      transition: opacity 65ms ease-out;
    }

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
  }

  // Active-only crystal bead shared by CSS `glass` and SVG optical `refraction`.
  &__css-glass,
  & .tx-segmented-slider__glass.tx-glass-surface--lens {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border-radius: inherit;
    pointer-events: none;
    opacity: 0;
    transition: opacity 110ms ease-out;
    box-shadow:
      calc(1.5px + 1.5px * var(--tx-glass-lift, 0))
        calc(3px + 3px * var(--tx-glass-lift, 0))
        calc(10px + 8px * var(--tx-glass-lift, 0))
        rgb(var(--_g-rgb) / calc(var(--_g-a1) + var(--_g-a2) * var(--tx-glass-lift, 0))),
      calc(0.5px + 0.5px * var(--tx-glass-lift, 0))
        calc(1px + 1px * var(--tx-glass-lift, 0))
        calc(3px + 3px * var(--tx-glass-lift, 0))
        rgb(var(--_g-rgb) / calc(var(--_g-a3) + var(--_g-a4) * var(--tx-glass-lift, 0))),
      0 0 0 0.5px var(--_g-o),
      inset 0 0 0 1px var(--_g-rim),
      inset 0 1.5px 1px var(--_g-top),
      inset 0 -1.5px 2px var(--_g-bot);

    &::after {
      content: '';
      position: absolute;
      inset: 0;
      border-radius: inherit;
      pointer-events: none;
      z-index: 2;
      background: var(--_g-sheen);
    }

    &.is-active {
      opacity: 1;
      transition: opacity 65ms ease-out;
    }

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
  }

  &__css-glass {
    background: var(--_g-bg);
    -webkit-backdrop-filter: blur(1.2px) saturate(1.3) brightness(var(--_g-cbr));
    backdrop-filter: blur(1.2px) saturate(1.3) brightness(var(--_g-cbr));
  }

  // Specificity (0,3,0) beats `.tx-glass-surface--lens { --tx-glass-lift: 0 }` so `--tx-glass-lift`
  // inherits cleanly from `.tx-segmented-slider__thumb-body` (driven by useLiquidTouch).
  & .tx-segmented-slider__glass.tx-glass-surface--lens {
    --tx-glass-lift: inherit;

    &:not(.is-refracting) {
      background-color: var(--_g-fb) !important;
      -webkit-backdrop-filter: blur(1.2px) saturate(1.25) brightness(var(--_g-br));
      backdrop-filter: blur(1.2px) saturate(1.25) brightness(var(--_g-br));
    }
  }

  &.is-morphing {
    .tx-segmented-slider__dot {
      transition:
        width 0.2s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1)),
        height 0.2s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1)),
        transform 0.2s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1)),
        background-color 0.2s ease,
        border-color 0.2s ease,
        box-shadow 0.2s ease;
    }

    .tx-segmented-slider__label {
      transition: color 0.2s ease, font-weight 0.2s ease;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .tx-segmented-slider__progress,
    .tx-segmented-slider__dot,
    .tx-segmented-slider__label,
    &.is-morphing .tx-segmented-slider__dot,
    &.is-morphing .tx-segmented-slider__label {
      transition: none;
    }
  }

  &.is-disabled {
    opacity: 0.6;
    pointer-events: none;

    .tx-segmented-slider__track,
    .tx-segmented-slider__segment {
      cursor: not-allowed;
    }

    .tx-segmented-slider__progress {
      background: var(--tx-text-color-placeholder, #a8abb2);
    }
  }

  &.is-vertical {
    --tx-segmented-slider-thumb-width: 22px;
    --tx-segmented-slider-thumb-height: 26px;

    width: var(--tx-segmented-slider-height);
    min-height: 200px;
    padding: 0 8px;

    .tx-segmented-slider__track {
      top: calc(var(--tx-segmented-slider-thumb-height) / 2);
      width: var(--tx-segmented-slider-track-height);
      height: calc(100% - var(--tx-segmented-slider-thumb-height));
      margin: 0 calc((var(--tx-segmented-slider-thumb-width) - var(--tx-segmented-slider-track-height)) / 2);
      touch-action: pan-x;
    }

    .tx-segmented-slider__progress {
      width: 100%;
      height: var(--height, 0%);
      top: auto;
      bottom: 0;
    }

    .tx-segmented-slider__segment {
      left: 50%;
      top: auto;
      bottom: var(--bottom, 0%);
      transform: translate(-50%, 50%);
    }

    .tx-segmented-slider__label {
      top: 50%;
      left: calc(100% + 8px);
      transform: translateY(-50%);
    }
  }

  @include tx-when-high-contrast {
    .tx-segmented-slider__capsule {
      opacity: 1 !important;
      background: var(--tx-bg-color-overlay, #fff);
    }

    .tx-segmented-slider__blur,
    .tx-segmented-slider__css-glass,
    .tx-segmented-slider__glass {
      display: none;
    }
  }
}
</style>
