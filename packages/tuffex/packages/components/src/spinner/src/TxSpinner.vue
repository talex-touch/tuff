<script setup lang="ts">
import type { SpinnerProps } from './types'
import { computed } from 'vue'

defineOptions({
  name: 'TxSpinner',
  inheritAttrs: false,
})

const props = withDefaults(defineProps<SpinnerProps>(), {
  size: 16,
  strokeWidth: 2,
  variant: 'ring',
  fallback: false,
  visible: true,
  label: 'Loading',
})

const SPOKE_INDICES = [0, 1, 2, 3, 4, 5, 6, 7] as const

const styleVars = computed(() => ({
  '--tx-spinner-size': `${props.size}px`,
  '--tx-spinner-stroke': String(props.strokeWidth),
}))
</script>

<template>
  <Transition name="tx-spinner-visibility" appear>
    <span
      v-if="visible"
      v-bind="$attrs"
      class="tx-spinner"
      :class="[`tx-spinner--${variant}`, { 'is-fallback': fallback }]"
      :style="styleVars"
      role="status"
      aria-busy="true"
      aria-live="polite"
      :aria-label="label"
    >
      <svg v-if="fallback" class="tx-spinner__svg" viewBox="0 0 24 24" :width="size" :height="size">
        <circle
          class="tx-spinner__circle"
          cx="12"
          cy="12"
          r="10"
          fill="none"
          stroke="currentColor"
          :stroke-width="strokeWidth"
          stroke-linecap="round"
          stroke-dasharray="31.416"
          stroke-dashoffset="31.416"
        />
      </svg>
      <svg
        v-else-if="variant === 'spokes'"
        class="tx-spinner__spokes"
        viewBox="0 0 24 24"
        :width="size"
        :height="size"
        aria-hidden="true"
      >
        <rect
          v-for="index in SPOKE_INDICES"
          :key="index"
          class="tx-spinner__spoke"
          x="10.9"
          y="1.25"
          width="2.2"
          height="6"
          rx="1.1"
          fill="currentColor"
          :transform="`rotate(${index * 45} 12 12)`"
          :style="{ '--tx-spoke-i': index }"
        />
      </svg>
      <div v-else class="tx-spinner-container">
        <div class="tx-spinner-container-ball" />
        <div class="tx-spinner-container-float" />
      </div>
    </span>
  </Transition>
</template>

<style lang="scss">
// `size` is the ring's outer diameter, so the border is drawn inside it. As a
// content box the ring was `size + 2 × stroke` wide in a `size`-wide flex parent,
// which shrank only its width: an ellipse (16×20 by default) that the rotation
// then swung through both axes, clipped by the button's spinner slot. Pages with a
// global `border-box` reset (Nexus's UnoCSS preflight) never showed it.
.tx-spinner-container {
  position: relative;
  display: block;
  box-sizing: border-box;
  width: var(--tx-spinner-size, 16px);
  height: var(--tx-spinner-size, 16px);
  border: calc(var(--tx-spinner-stroke, 2) * 1px) solid currentColor;
  border-radius: 50%;
}

.tx-spinner-container-float {
  position: absolute;

  top: 0%;
  left: 50%;

  width: 25%;
  height: 25%;

  min-width: 6px;
  min-height: 6px;

  border-radius: 50%;
  background-color: currentColor;
  transform: translate(-50%, -50%);
}

@keyframes tx-spinner-float-rotate {
  0% {
    transform: rotate(0deg);
  }
  100% {
    transform: rotate(360deg);
  }
}

.tx-spinner-container-ball {
  position: absolute;

  top: 50%;
  left: 50%;

  width: 100%;
  height: 100%;

  background-color: currentColor;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  animation: tx-spinner-ball-move 0.85s ease-out infinite;
}

@keyframes tx-spinner-ball-move {
  0% {
    opacity: 1;
    transform: translate(-50%, -50%) scale(0);
  }
  100% {
    opacity: 0.45;
    transform: translate(-50%, -50%) scale(1);
  }
}

@keyframes tx-spinner-rotate {
  100% {
    transform: rotate(360deg);
  }
}

@keyframes tx-spinner-dash {
  0% {
    stroke-dashoffset: 31.416;
  }
  50% {
    stroke-dashoffset: 0;
  }
  100% {
    stroke-dashoffset: -31.416;
  }
}

@keyframes tx-spinner-spoke {
  0% {
    opacity: 1;
  }
  100% {
    opacity: 0.18;
  }
}

.tx-spinner {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--tx-spinner-size, 16px);
  height: var(--tx-spinner-size, 16px);
  color: var(--tx-text-color-secondary, #909399);

  scale: 1;
  transition:
    opacity 0.2s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1)),
    filter 0.2s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1)),
    scale 0.2s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1));
  will-change: opacity, filter, scale;

  animation: tx-spinner-float-rotate 0.85s linear infinite;

  &--spokes:not(.is-fallback) {
    animation: none;
  }

  &__svg {
    width: 100%;
    height: 100%;
    animation: tx-spinner-rotate 1s linear infinite;
  }

  &__circle {
    animation: tx-spinner-dash 1.5s ease-in-out infinite;
  }

  &__spokes {
    display: block;
    width: 100%;
    height: 100%;
  }

  &__spoke {
    opacity: 0.18;
    animation: tx-spinner-spoke 0.8s linear infinite;
    animation-delay: calc((var(--tx-spoke-i, 0) / 8 - 1) * 0.8s);
  }
}

.tx-spinner-visibility-enter-from,
.tx-spinner-visibility-leave-to {
  opacity: 0;
  filter: blur(3px);
  scale: 0.72;
}

@media (prefers-reduced-motion: reduce) {
  .tx-spinner {
    animation: none;
    // Visibility changes keep an opacity-only crossfade: the cue survives,
    // the blur/scale movement does not.
    transition: opacity 0.18s cubic-bezier(0.2, 0, 0, 1);
  }

  .tx-spinner .tx-spinner__svg {
    animation: none;
  }

  // The circle's dasharray/dashoffset attributes park the stroke fully
  // offset — invisible — and the dash animation is what draws it. Frozen, it
  // needs a static quarter arc or the fallback spinner vanishes entirely.
  .tx-spinner .tx-spinner__circle {
    animation: none;
    stroke-dashoffset: 23.562;
  }

  .tx-spinner .tx-spinner__spoke {
    animation: none;
    opacity: calc(0.24 + (7 - var(--tx-spoke-i, 0)) * 0.1);
  }

  // The pulsing ball is the activity layer over the ring + float dot; frozen
  // at the base state it would fill the ring as a solid disc, so it hides and
  // the static ring glyph remains.
  .tx-spinner-container-ball {
    animation: none;
    opacity: 0;
  }

  .tx-spinner-visibility-enter-from,
  .tx-spinner-visibility-leave-to {
    filter: none;
    scale: 1;
  }
}
</style>
