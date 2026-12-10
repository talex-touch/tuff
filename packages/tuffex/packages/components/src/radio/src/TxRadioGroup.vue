<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import type { TxRadioGroupProps, TxRadioIndicatorVariant, TxRadioValue } from './types'
import { computed, provide, ref, shallowRef, toRefs } from 'vue'
import { useTxFormField } from '../../../../utils/form-field'
import { useTxFxComponent } from '../../../../utils/surface-provider'
import { useRadioGroupIndicator } from './radio-group-indicator'
import { useRadioGroupModel } from './radio-group-model'

defineOptions({ name: 'TxRadioGroup' })

const props = withDefaults(defineProps<TxRadioGroupProps>(), {
  modelValue: undefined,
  disabled: false,
  type: 'button',
  indicatorVariant: undefined,
  refraction: false,
  glass: false,
  blur: false,
  updateOnSettled: undefined,
  stiffness: undefined,
  damping: undefined,
  blurAmount: 1,
  elastic: true,
})

const emit = defineEmits<{
  (e: 'update:modelValue', v: TxRadioValue): void
  (e: 'change', v: TxRadioValue): void
}>()

const { type } = toRefs(props)

const field = useTxFormField('group')
const disabled = computed(() => props.disabled || !!field?.disabled)
// In a readonly form the group shows its choice: arrows move focus, nothing is chosen.
const readonly = computed(() => !!field?.readonly)
const fieldAttrs = computed(() => field?.attrs() ?? {})

const resolvedIndicatorVariant = computed<TxRadioIndicatorVariant>(() => {
  const v = props.indicatorVariant
  if (v)
    return v
  if (props.refraction)
    return 'refraction'
  if (props.glass)
    return 'glass'
  if (props.blur)
    return 'blur'
  return 'solid'
})

const useRefractionIndicator = computed(() => type.value === 'button' && resolvedIndicatorVariant.value === 'refraction')
const useGlassIndicator = computed(() => type.value === 'button' && resolvedIndicatorVariant.value === 'glass')
const useBlurIndicator = computed(() => type.value === 'button' && resolvedIndicatorVariant.value === 'blur')

const resolvedDirection = computed(() => {
  if (type.value === 'button')
    return 'row'
  if (type.value === 'standard')
    return props.direction ?? 'row'
  return props.direction ?? 'column'
})

const updateModelOnSettled = computed(() => {
  const enabled = props.updateOnSettled
    ?? (resolvedIndicatorVariant.value === 'refraction'
      || resolvedIndicatorVariant.value === 'glass'
      || resolvedIndicatorVariant.value === 'blur')
  return enabled && type.value === 'button'
})

const groupRef = ref<HTMLElement | null>(null)
const glassSurfaceComponent = useTxFxComponent('glass-surface')
const refractionSurfaceRef = ref<ComponentPublicInstance | HTMLElement | null>(null)
const glassSurfaceRef = ref<HTMLElement | null>(null)
const blurSurfaceRef = ref<HTMLElement | null>(null)
const plainIndicatorRef = ref<HTMLElement | null>(null)
const hitRef = ref<HTMLElement | null>(null)

const { model, commitPendingModelValue } = useRadioGroupModel({
  props,
  updateModelOnSettled,
  emit,
})

const {
  indicatorVisible,
  isDragging,
  isDarkMode,
  motionActive,
  glassBox,
  refractionActive,
  glassActive,
  blurActive,
  liquidSurfaceActive,
  glassHovered,
  outlineStyle,
  refractionCarrierStyle,
  glassCarrierStyle,
  glassRadius,
  glassLensProps,
  blurCarrierStyle,
  blurSurfaceStyle,
  plainIndicatorStyle,
  hitStyle,
  onPointerDown,
  onKeydown,
} = useRadioGroupIndicator({
  props,
  groupRef,
  type,
  useRefractionIndicator,
  useGlassIndicator,
  useBlurIndicator,
  refractionSurfaceRef,
  glassSurfaceRef,
  blurSurfaceRef,
  plainIndicatorRef,
  hitRef,
  disabled,
  readonly,
  modelValue: model,
  commitPendingModelValue,
})

interface RadioTabRegistration {
  value: TxRadioValue
  isDisabled: () => boolean
}

// shallowRef so the registration objects stay raw (no reactive proxy): identity
// stays stable for unregister, while `.value` reassignment drives tabStopValue.
const radioRegistry = shallowRef<RadioTabRegistration[]>([])

function registerRadio(registration: RadioTabRegistration): () => void {
  radioRegistry.value = [...radioRegistry.value, registration]
  return () => {
    radioRegistry.value = radioRegistry.value.filter(entry => entry !== registration)
  }
}

// The single roving tab stop (ARIA radiogroup): the selected radio when it is
// enabled, otherwise the first enabled radio, so the group stays reachable with
// one Tab even before anything is chosen.
const tabStopValue = computed<TxRadioValue | undefined>(() => {
  const list = radioRegistry.value
  const selected = list.find(entry => entry.value === model.value && !entry.isDisabled())
  if (selected)
    return selected.value
  return list.find(entry => !entry.isDisabled())?.value
})

const ctx = {
  model,
  disabled: computed(() => disabled.value),
  readonly,
  type: computed(() => type.value),
  tabStopValue,
  registerRadio,
}

provide('tx-radio-group', ctx)
</script>

<template>
  <div
    ref="groupRef"
    class="tx-radio-group"
    role="radiogroup"
    :aria-disabled="disabled"
    :aria-readonly="readonly || undefined"
    v-bind="fieldAttrs"
    :class="[
      `tx-radio-group--${type}`,
      `tx-radio-group--dir-${resolvedDirection}`,
      `tx-radio-group--indicator-${resolvedIndicatorVariant}`,
      { 'is-motion': motionActive, 'is-dragging': isDragging, 'is-dark': isDarkMode },
    ]"
    @keydown="onKeydown"
  >
    <span
      v-if="type === 'button'"
      class="tx-radio-group__indicator-outline"
      :class="{ 'is-hidden': liquidSurfaceActive }"
      :style="outlineStyle"
      aria-hidden="true"
    />

    <div
      v-if="useRefractionIndicator && indicatorVisible"
      class="tx-radio-group__indicator-refraction-carrier"
      :class="{
        'is-active': refractionActive,
        'is-hovered': glassHovered,
        'is-dragging': isDragging,
        'is-dark': isDarkMode,
      }"
      :style="refractionCarrierStyle"
      aria-hidden="true"
    >
      <component
        :is="glassSurfaceComponent"
        v-if="glassSurfaceComponent"
        ref="refractionSurfaceRef"
        class="tx-radio-group__indicator-refraction"
        engine="lens"
        :width="glassBox.width"
        :height="glassBox.height"
        :border-radius="glassRadius"
        :bezel="glassLensProps.bezel"
        :thickness="glassLensProps.thickness"
        :ior="glassLensProps.ior"
        :refraction="glassLensProps.refraction"
        :zoom="glassLensProps.zoom"
        :dispersion="glassLensProps.dispersion"
        :rim-light="glassLensProps.rimLight"
        :rim-saturation="glassLensProps.rimSaturation"
        :saturation="glassLensProps.saturation"
        :frost="glassLensProps.frost"
        :background-opacity="0"
      />
      <span
        v-else
        ref="refractionSurfaceRef"
        class="tx-radio-group__indicator-refraction tx-radio-group__indicator-glass"
      />
    </div>

    <div
      v-if="useGlassIndicator && indicatorVisible"
      class="tx-radio-group__indicator-glass-carrier"
      :class="{
        'is-active': glassActive,
        'is-hovered': glassHovered,
        'is-dragging': isDragging,
        'is-dark': isDarkMode,
      }"
      :style="glassCarrierStyle"
      aria-hidden="true"
    >
      <span
        ref="glassSurfaceRef"
        class="tx-radio-group__indicator-glass"
      />
    </div>

    <div
      v-if="useBlurIndicator && indicatorVisible"
      class="tx-radio-group__indicator-blur-carrier"
      :class="{
        'is-active': blurActive,
        'is-hovered': glassHovered,
        'is-dragging': isDragging,
        'is-dark': isDarkMode,
      }"
      :style="blurCarrierStyle"
      aria-hidden="true"
    >
      <span
        ref="blurSurfaceRef"
        class="tx-radio-group__indicator-blur"
        :style="blurSurfaceStyle"
      />
    </div>

    <span
      v-if="type === 'button' && indicatorVisible"
      ref="plainIndicatorRef"
      class="tx-radio-group__indicator-plain"
      :class="{ 'is-active': motionActive, 'is-hidden': liquidSurfaceActive }"
      :style="plainIndicatorStyle"
      aria-hidden="true"
    />

    <span
      v-if="type === 'button' && indicatorVisible"
      ref="hitRef"
      class="tx-radio-group__indicator-hit"
      :class="{ 'is-dragging': isDragging, 'is-moving': motionActive, 'is-disabled': disabled || readonly }"
      :style="hitStyle"
      aria-hidden="true"
      @pointerdown="onPointerDown"
    />
    <slot />
  </div>
</template>

<style lang="scss" scoped>
@use '../../../style/mixins.scss' as *;

.tx-radio-group {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 2px;

  &.is-dragging {
    user-select: none;
    -webkit-user-select: none;
  }

  &--button {
    flex-wrap: wrap;
    padding: 3px;
    gap: 6px;
    border-radius: calc(var(--tx-button-radius, 12px) + 3px);
    overflow: visible;
    touch-action: pan-y;
    border: 1px solid color-mix(in srgb, var(--tx-border-color-light, #e4e7ed) 72%, transparent);
    background: color-mix(in srgb, var(--tx-bg-color-overlay, #fff) 10%, transparent);
  }

  &--standard {
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    padding: 0;
    border: none;
    background: transparent;
  }

  &--card {
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
    padding: 0;
    border: none;
    background: transparent;
  }
}

.tx-radio-group--standard.tx-radio-group--dir-row,
.tx-radio-group--card.tx-radio-group--dir-row {
  flex-direction: row;
  align-items: center;
  justify-content: flex-start;
  flex-wrap: wrap;
  gap: 12px;
}

.tx-radio-group__indicator-outline {
  position: absolute;
  left: 0;
  top: 0;
  border-radius: var(--tx-button-radius, 12px);
  background: linear-gradient(180deg, rgb(255 255 255 / 0.65), rgb(255 255 255 / 0));
  border: 1px solid color-mix(in srgb, var(--tx-border-color-light, #e4e7ed) 55%, transparent);
  transition: opacity 40ms ease;
  pointer-events: none;
  z-index: 0;

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
}

.tx-radio-group--indicator-refraction .tx-radio-group__indicator-outline,
.tx-radio-group--indicator-refraction .tx-radio-group__indicator-plain {
  transition: opacity 140ms ease-out;

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
}

.tx-radio-group--indicator-glass .tx-radio-group__indicator-outline,
.tx-radio-group--indicator-blur .tx-radio-group__indicator-outline,
.tx-radio-group--indicator-glass .tx-radio-group__indicator-plain,
.tx-radio-group--indicator-blur .tx-radio-group__indicator-plain {
  transition: opacity 110ms ease-out 50ms;

  &.is-hidden {
    transition: opacity 65ms ease-out 0ms;
  }

  @media (prefers-reduced-motion: reduce) {
    &,
    &.is-hidden {
      transition: none;
    }
  }
}

// Refraction, Crystal CSS Glass & Blur carriers: own track translate3d + GPU scale/stretch above labels,
// while inner surface keeps a fixed layout box + useLiquidTouch translate/scale/--tx-glass-lift.
.tx-radio-group__indicator-refraction-carrier,
.tx-radio-group__indicator-glass-carrier,
.tx-radio-group__indicator-blur-carrier {
  position: absolute;
  left: 0;
  top: 0;
  pointer-events: none;
  z-index: 10;
  will-change: transform;
}

// Ultra-transparent crystal optical SVG lens driven continuously by --tx-glass-lift (0 at rest -> 1 on press/flight).
.tx-radio-group__indicator-refraction {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  border-radius: var(--tx-button-radius, 12px);
  pointer-events: none;
  transition: none;
  opacity: clamp(0, var(--tx-glass-lift, 0) * 4.5, 1);
  box-shadow:
    calc(1.5px + 3px * var(--tx-glass-lift, 0))
      calc(3px + 6px * var(--tx-glass-lift, 0))
      calc(8px + 14px * var(--tx-glass-lift, 0))
      rgb(0 0 0 / calc(0.07 + 0.09 * var(--tx-glass-lift, 0))),
    inset 0 1px 0.5px rgb(255 255 255 / calc(0.32 + 0.22 * var(--tx-glass-lift, 0))),
    inset 0 -0.5px 0.5px rgb(255 255 255 / calc(0.12 + 0.14 * var(--tx-glass-lift, 0))),
    inset 0 0 0 0.5px rgb(0 0 0 / calc(0.06 + 0.05 * var(--tx-glass-lift, 0)));

  // Safari / Firefox / iOS non-SVG fallback: stays crystal-clear rather than frosty/milky.
  &:not(.is-refracting) {
    background-color: rgb(255 255 255 / 0.04) !important;
    -webkit-backdrop-filter: blur(1px) saturate(1.25) brightness(1.03);
    backdrop-filter: blur(1px) saturate(1.25) brightness(1.03);
  }
}

.tx-radio-group__indicator-refraction-carrier.is-dark .tx-radio-group__indicator-refraction {
  box-shadow:
    calc(1.5px + 3.5px * var(--tx-glass-lift, 0))
      calc(3px + 7px * var(--tx-glass-lift, 0))
      calc(9px + 15px * var(--tx-glass-lift, 0))
      rgb(0 0 0 / calc(0.24 + 0.2 * var(--tx-glass-lift, 0))),
    inset 0 1px 0.5px rgb(255 255 255 / calc(0.18 + 0.18 * var(--tx-glass-lift, 0))),
    inset 0 -0.5px 0.5px rgb(255 255 255 / calc(0.06 + 0.1 * var(--tx-glass-lift, 0))),
    inset 0 0 0 0.5px rgb(255 255 255 / calc(0.12 + 0.1 * var(--tx-glass-lift, 0)));

  &:not(.is-refracting) {
    background-color: rgb(255 255 255 / 0.05) !important;
    -webkit-backdrop-filter: blur(1px) saturate(1.25) brightness(1.08);
    backdrop-filter: blur(1px) saturate(1.25) brightness(1.08);
  }
}

// Lightweight crystal CSS glass loupe (NO SVG filter; identical across Chrome/Safari/Firefox/iOS).
.tx-radio-group__indicator-glass {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  border-radius: var(--tx-button-radius, 12px);
  overflow: hidden;
  pointer-events: none;
  opacity: clamp(0, var(--tx-glass-lift, 0) * 1.4, 1);
  background: rgb(255 255 255 / 0.12);
  -webkit-backdrop-filter: blur(1.2px) saturate(1.28) brightness(1.03);
  backdrop-filter: blur(1.2px) saturate(1.28) brightness(1.03);
  box-shadow:
    calc(1.5px + 3px * var(--tx-glass-lift, 0))
      calc(3px + 6px * var(--tx-glass-lift, 0))
      calc(8px + 14px * var(--tx-glass-lift, 0))
      rgb(15 23 42 / calc(0.08 + 0.1 * var(--tx-glass-lift, 0))),
    calc(0.5px + 0.5px * var(--tx-glass-lift, 0))
      calc(1px + 1px * var(--tx-glass-lift, 0))
      calc(3px + 3px * var(--tx-glass-lift, 0))
      rgb(15 23 42 / calc(0.05 + 0.05 * var(--tx-glass-lift, 0))),
    inset 0 0 0 1px rgb(15 23 42 / calc(0.08 + 0.08 * var(--tx-glass-lift, 0))),
    inset 0 1.5px 1px rgb(255 255 255 / calc(0.45 + 0.35 * var(--tx-glass-lift, 0))),
    inset 0 -1px 1.5px rgb(15 23 42 / calc(0.05 + 0.06 * var(--tx-glass-lift, 0)));

  &::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    background: linear-gradient(180deg, rgb(255 255 255 / 0.36) 0%, rgb(255 255 255 / 0.05) 52%, rgb(15 23 42 / 0.04) 100%);
  }
}

.tx-radio-group__indicator-glass-carrier.is-dark .tx-radio-group__indicator-glass {
  background: rgb(255 255 255 / 0.08);
  -webkit-backdrop-filter: blur(1.2px) saturate(1.28) brightness(1.08);
  backdrop-filter: blur(1.2px) saturate(1.28) brightness(1.08);
  box-shadow:
    calc(1.5px + 3.5px * var(--tx-glass-lift, 0))
      calc(3px + 7px * var(--tx-glass-lift, 0))
      calc(9px + 15px * var(--tx-glass-lift, 0))
      rgb(0 0 0 / calc(0.26 + 0.2 * var(--tx-glass-lift, 0))),
    calc(0.5px + 0.5px * var(--tx-glass-lift, 0))
      calc(1px + 1px * var(--tx-glass-lift, 0))
      calc(3px + 3px * var(--tx-glass-lift, 0))
      rgb(0 0 0 / calc(0.16 + 0.1 * var(--tx-glass-lift, 0))),
    inset 0 0 0 1px rgb(255 255 255 / calc(0.14 + 0.14 * var(--tx-glass-lift, 0))),
    inset 0 1.5px 1px rgb(255 255 255 / calc(0.24 + 0.22 * var(--tx-glass-lift, 0))),
    inset 0 -1px 1.5px rgb(255 255 255 / calc(0.06 + 0.08 * var(--tx-glass-lift, 0)));

  &::after {
    background: linear-gradient(180deg, rgb(255 255 255 / 0.2) 0%, rgb(255 255 255 / 0.02) 54%, rgb(255 255 255 / 0.06) 100%);
  }
}

// Sheer frosted veil for blur variant: static 1px default backdrop-filter composited via one continuous --tx-glass-lift curve
// (rest 0 -> hover ~0.35 faint mist while plain stays visible -> press/drag/slide 1.0 sheer frost with sharp legible text).
.tx-radio-group__indicator-blur {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  border-radius: var(--tx-button-radius, 12px);
  overflow: hidden;
  pointer-events: none;
  opacity: clamp(0, var(--tx-glass-lift, 0) * 1.25, 1);
  background: color-mix(in srgb, var(--tx-bg-color-overlay, #fff) 10%, transparent);
  -webkit-backdrop-filter: blur(var(--tx-radio-blur-radius, 1px)) saturate(1.2);
  backdrop-filter: blur(var(--tx-radio-blur-radius, 1px)) saturate(1.2);
  box-shadow:
    calc(1.5px + 2.5px * var(--tx-glass-lift, 0))
      calc(3px + 5px * var(--tx-glass-lift, 0))
      calc(8px + 12px * var(--tx-glass-lift, 0))
      rgb(0 0 0 / calc(0.05 + 0.09 * var(--tx-glass-lift, 0))),
    inset 0 1px 0.5px rgb(255 255 255 / calc(0.28 + 0.26 * var(--tx-glass-lift, 0))),
    inset 0 -0.5px 0.5px rgb(255 255 255 / calc(0.08 + 0.12 * var(--tx-glass-lift, 0))),
    inset 0 0 0 0.5px rgb(0 0 0 / calc(0.04 + 0.06 * var(--tx-glass-lift, 0)));
}

.tx-radio-group__indicator-blur-carrier.is-dark .tx-radio-group__indicator-blur {
  background: rgb(255 255 255 / 0.05);
  box-shadow:
    calc(1.5px + 3px * var(--tx-glass-lift, 0))
      calc(3px + 6px * var(--tx-glass-lift, 0))
      calc(9px + 13px * var(--tx-glass-lift, 0))
      rgb(0 0 0 / calc(0.24 + 0.18 * var(--tx-glass-lift, 0))),
    inset 0 1px 0.5px rgb(255 255 255 / calc(0.2 + 0.18 * var(--tx-glass-lift, 0))),
    inset 0 -0.5px 0.5px rgb(255 255 255 / calc(0.06 + 0.08 * var(--tx-glass-lift, 0))),
    inset 0 0 0 0.5px rgb(255 255 255 / calc(0.14 + 0.1 * var(--tx-glass-lift, 0)));
}

.tx-radio-group__indicator-plain {
  position: absolute;
  left: 0;
  top: 0;
  border-radius: var(--tx-button-radius, 12px);
  pointer-events: none;
  z-index: 0;
  will-change: transform, opacity;
  transition: opacity 40ms ease;
  background: color-mix(in srgb, var(--tx-bg-color-overlay, #fff) 88%, transparent);
  border: 1px solid color-mix(in srgb, var(--tx-border-color-light, #e4e7ed) 50%, transparent);
  box-shadow:
    calc(1px + 1.5px * var(--tx-glass-lift, 0))
      calc(2px + 3px * var(--tx-glass-lift, 0))
      calc(8px + 6px * var(--tx-glass-lift, 0))
      rgb(15 23 42 / calc(0.08 + 0.06 * var(--tx-glass-lift, 0))),
    inset 0 1px 0 rgb(255 255 255 / 0.17);

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
}

.tx-radio-group--indicator-outline .tx-radio-group__indicator-plain {
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--tx-border-color-light, #e4e7ed) 40%, var(--tx-color-primary, #409eff));
  box-shadow: none;
}

.tx-radio-group__indicator-hit {
  position: absolute;
  left: 0;
  top: 0;
  border-radius: var(--tx-button-radius, 12px);
  cursor: grab;
  z-index: 2;

  @media (pointer: coarse) {
    &::before {
      content: '';
      position: absolute;
      inset: -6px -4px;
      border-radius: inherit;
    }
  }
}

.tx-radio-group__indicator-hit.is-dragging,
.tx-radio-group__indicator-hit.is-moving,
.tx-radio-group__indicator-hit.is-disabled {
  pointer-events: none;
}

.tx-radio-group__indicator-hit.is-disabled {
  cursor: default;
}

.tx-radio-group__indicator-hit:active {
  cursor: grabbing;
}

.tx-radio-group--button :deep(.tx-radio) {
  position: relative;
  z-index: 1;
  flex: 0 0 auto;
  white-space: nowrap;
}

// High contrast: the indicator is opaque, and the blur, glass, and refraction bodies stay hidden.
.tx-radio-group {
  @include tx-when-high-contrast {
    .tx-radio-group__indicator-refraction-carrier,
    .tx-radio-group__indicator-glass-carrier,
    .tx-radio-group__indicator-blur-carrier {
      display: none;
    }
  }
}

.tx-radio-group:not(.tx-radio-group--indicator-outline) .tx-radio-group__indicator-plain {
  @include tx-when-high-contrast {
    opacity: 1 !important;
    background: var(--tx-bg-color-overlay, #fff);
  }
}
</style>
