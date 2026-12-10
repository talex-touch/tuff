<script lang="ts" setup>
import type { FormControlSize } from '../../../../utils/form-field'
import type { JellyRect } from '../../../../utils/use-jelly-indicator'
import type { SwitchSize, SwitchVariant } from './use-switch-liquid'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, useSlots, watch } from 'vue'
import { springSteps } from '../../../../utils/animation/spring'
import { useTxFormField } from '../../../../utils/form-field'
import { useTxFxComponent } from '../../../../utils/surface-provider'
import { useJellyIndicator } from '../../../../utils/use-jelly-indicator'
import { useMorphWindow } from '../../../../utils/use-morph-window'
import { useReducedMotion } from '../../../../utils/use-reduced-motion'
import { useSwitchLiquid } from './use-switch-liquid'

defineOptions({
  name: 'TuffSwitch',
})

const props = withDefaults(
  defineProps<{
    modelValue?: boolean
    disabled?: boolean
    /** Pending async commit: morphs the thumb into a spinning ring and blocks toggling. */
    loading?: boolean
    size?: SwitchSize
    /** Surface material preset: `'default'` solid, `'blur'` frosted, `'glass'` crystal CSS glass, or `'refraction'` optical SVG lens. */
    variant?: SwitchVariant
    /** Visible text beside the track. Changes morph through `TxTextTransformer`. */
    label?: string
    /** Which side the label sits on. */
    labelPlacement?: 'start' | 'end'
    /** Accessible name. Ignored once a visible label or the default slot is present. */
    ariaLabel?: string
    /** Id of a visible label element that names this switch. */
    ariaLabelledby?: string
  }>(),
  {
    modelValue: false,
    disabled: false,
    loading: false,
    size: 'default',
    variant: 'default',
    labelPlacement: 'end',
    ariaLabel: 'Toggle',
    ariaLabelledby: undefined,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  'change': [value: boolean]
}>()

const slots = useSlots()
const glassSurfaceComponent = useTxFxComponent('glass-surface')
const textTransformerComponent = useTxFxComponent('text-transformer')

const isActive = computed({
  get: () => props.modelValue,
  set: (val: boolean) => emit('update:modelValue', val),
})

const isLiquid = computed(() => props.variant !== 'default')
const isRefraction = computed(() => props.variant === 'refraction')
const reducedMotion = useReducedMotion()

const hasLabel = computed(() => Boolean(props.label) || Boolean(slots.default))
const labelId = useId()

// With text of its own, the switch is named by both the item's label and that
// text; a `<label for>` would name it by the item's label alone.
const field = useTxFormField(() => (hasLabel.value ? 'group' : 'button'))

const isDisabled = computed(() => props.disabled || !!field?.disabled)
// Loading blocks input the same way `disabled` does, but stays a separate class
// so the ring indicator reads as "busy" instead of inheriting the dimmed look.
const isBlocked = computed(() => isDisabled.value || props.loading)
// In a readonly form the switch shows its state: it keeps focus and does not move.
const isReadonly = computed(() => !!field?.readonly)

const FORM_SIZES: Record<FormControlSize, SwitchSize> = { sm: 'small', md: 'default', lg: 'large' }
// An explicit size wins; otherwise the form around it decides.
const resolvedSize = computed<SwitchSize>(() => (props.size === 'default' && field ? FORM_SIZES[field.size] : props.size))

// A visible label already names the control, and a competing `aria-label` would
// override the text a speech-control user actually reads (label-in-name).
const effectiveAriaLabel = computed(() => {
  if (props.ariaLabelledby || hasLabel.value || field?.labelId)
    return undefined
  return props.ariaLabel
})

const fieldAttrs = computed(() => {
  if (!field)
    return {}
  const attrs = field.attrs()
  if (props.ariaLabelledby)
    delete attrs['aria-labelledby']
  else if (hasLabel.value && field.labelId)
    attrs['aria-labelledby'] = `${field.labelId} ${labelId}`
  return attrs
})

function commitToggle(newVal: boolean) {
  if (isBlocked.value || isReadonly.value)
    return
  isActive.value = newVal
  emit('change', newVal)
}

// --- Thumb travel & Liquid surface motion ---
// Default mode: CSS rests the thumb (`left` per state) and stays the truth at rest
// and before hydration. A change of state travels on the glide material through
// `translate` and `width` only, leaving `transform` to the press feedback.
// Liquid modes (`blur` / `glass` / `refraction`): `useSwitchLiquid` drives a fixed-box
// surface bead via compositor transforms + `useLiquidTouch` hover/press/flight lift
// (with `<TxGlassSurface engine="lens">` mounted strictly for `refraction`).
const rootRef = ref<HTMLButtonElement | null>(null)
const trackRef = ref<HTMLElement | null>(null)
const thumbRef = ref<HTMLElement | null>(null)
const glassBodyRef = ref<HTMLElement | null>(null)
let mounted = false
let rest = { left: 0, size: 0 }
/** The last move found the thumb unrendered, so the engine holds no real position. */
let unplaced = true

const liquid = useSwitchLiquid({
  rootRef,
  trackRef,
  thumbRef,
  glassBodyRef,
  isLiquid,
  isActive: computed(() => isActive.value),
  disabled: isDisabled,
  loading: computed(() => props.loading),
  readonly: isReadonly,
  size: resolvedSize,
  reducedMotion,
  commitToggle,
})

// Gate liquid track colour easing to real state/drag transitions so hover stays immediate.
const morphWindow = useMorphWindow([() => props.modelValue, liquid.isDragging], 220)
const isMorphing = computed(() => isLiquid.value && morphWindow.value)

function toggle() {
  if (isLiquid.value && liquid.consumeSuppressedClick())
    return
  commitToggle(!isActive.value)
}

function handlePointerDown(event: PointerEvent) {
  if (!isLiquid.value)
    return
  liquid.onPointerDown(event)
}

function measureRest(thumb: HTMLElement): JellyRect | null {
  const style = getComputedStyle(thumb)
  // `left` is the CSS resting place for the current state, untouched by the
  // engine's `translate`; the thumb is square, and its height is never written.
  // Unrendered (a `display: none` ancestor) they come back as the authored
  // percentages, not lengths: there is nothing to travel from or to.
  if (!style.left.endsWith('px') || !style.height.endsWith('px'))
    return null
  rest = { left: Number.parseFloat(style.left), size: Number.parseFloat(style.height) }
  return { x: rest.left, y: 0, width: rest.size, height: rest.size }
}

// Drawn where the CSS already rests it, the thumb carries no inline style: the
// stylesheet is the truth again (a later size change or press reads it).
function paint(rect: Readonly<JellyRect>) {
  const thumb = thumbRef.value
  if (!thumb || isLiquid.value)
    return
  const dx = rect.x - rest.left
  const atRest = Math.abs(dx) < 0.01 && Math.abs(rect.width - rest.size) < 0.01
  thumb.style.translate = atRest ? '' : `${dx}px 0`
  thumb.style.width = atRest ? '' : `${rect.width}px`
}

const engine = useJellyIndicator({
  axis: 'x',
  material: 'glide',
  integrate: springSteps,
  bounds: () => {
    const track = trackRef.value
    return track && track.clientWidth > 0 ? { start: 0, end: track.clientWidth } : null
  },
  onFrame: frame => paint(frame.rect),
})

function placeThumb(animate: boolean) {
  if (isLiquid.value)
    return
  const thumb = thumbRef.value
  if (!thumb)
    return
  const next = measureRest(thumb)
  if (!next) {
    // Hidden: the CSS alone places it, and the first move once shown lands.
    unplaced = true
    engine.stop()
    thumb.style.translate = ''
    thumb.style.width = ''
    return
  }
  engine.moveTo(next, { animate: animate && !unplaced })
  unplaced = false
  // A trip starts on the next frame; this one must already show the thumb where
  // it was, not where the CSS has just moved it.
  paint(engine.rect.value)
}

onMounted(() => {
  mounted = true
  if (isLiquid.value) {
    liquid.snapTo(isActive.value ? 1 : 0)
    liquid.startDarkModeObserver()
  }
  else {
    placeThumb(false)
  }
})

onBeforeUnmount(() => {
  mounted = false
  liquid.stopAll()
  liquid.stopDarkModeObserver()
})

watch(() => props.modelValue, (val) => {
  if (isLiquid.value) {
    if (!liquid.isDragging.value) {
      if (mounted && !reducedMotion.value)
        liquid.springTo(val ? 1 : 0)
      else
        liquid.snapTo(val ? 1 : 0)
    }
    return
  }
  nextTick(() => placeThumb(true))
})

watch(resolvedSize, () => {
  if (isLiquid.value)
    return
  nextTick(() => placeThumb(false))
})

watch(isLiquid, (liquidOn) => {
  if (liquidOn) {
    unplaced = true
    engine.stop()
    if (thumbRef.value) {
      thumbRef.value.style.translate = ''
      thumbRef.value.style.width = ''
    }
    liquid.snapTo(isActive.value ? 1 : 0)
    if (mounted)
      liquid.startDarkModeObserver()
  }
  else {
    liquid.stopAll()
    liquid.stopDarkModeObserver()
    nextTick(() => placeThumb(false))
  }
})

watch([isDisabled, () => props.loading, isReadonly], ([disabled, loading, readonly]) => {
  if (isLiquid.value && (disabled || loading || readonly))
    liquid.stopAll()
})

watch(reducedMotion, (reduced) => {
  if (isLiquid.value && reduced)
    liquid.snapTo(isActive.value ? 1 : 0)
})
</script>

<template>
  <button
    ref="rootRef"
    type="button"
    role="switch"
    :aria-checked="isActive"
    :aria-disabled="isBlocked"
    :aria-readonly="isReadonly || undefined"
    :aria-busy="loading || undefined"
    :aria-label="effectiveAriaLabel"
    :aria-labelledby="ariaLabelledby"
    :disabled="isBlocked"
    v-bind="fieldAttrs"
    class="tuff-switch"
    :class="[
      {
        'is-active': isActive,
        'is-disabled': isDisabled,
        'is-loading': loading,
        'is-readonly': isReadonly,
        'has-label': hasLabel,
        'tuff-switch--liquid': isLiquid,
        [`tuff-switch--${variant}`]: isLiquid,
        'is-dragging': isLiquid && liquid.isDragging.value,
        'is-morphing': isMorphing,
        'is-dark': isLiquid && liquid.isDarkMode.value,
        [`tuff-switch--${resolvedSize}`]: resolvedSize !== 'default',
      },
    ]"
    @pointerdown="handlePointerDown"
    @click="toggle"
  >
    <span v-if="hasLabel && labelPlacement === 'start'" :id="labelId" class="tuff-switch__label">
      <component :is="textTransformerComponent" v-if="!slots.default && textTransformerComponent" :text="label ?? ''" />
      <span v-else-if="!slots.default">{{ label ?? '' }}</span>
      <slot v-else />
    </span>

    <span
      ref="trackRef"
      class="tuff-switch__track"
      :style="isLiquid ? liquid.trackStyle.value : undefined"
    >
      <span
        ref="thumbRef"
        class="tuff-switch__thumb"
        :class="isLiquid ? { 'is-glass-active': liquid.glassActive.value } : undefined"
        :style="isLiquid ? liquid.thumbStyle.value : undefined"
      >
        <span
          v-if="isLiquid"
          ref="glassBodyRef"
          class="tuff-switch__body"
        >
          <span
            class="tuff-switch__capsule"
            :class="{ 'is-hidden': liquid.glassActive.value }"
          />
          <component
            :is="glassSurfaceComponent"
            v-if="isRefraction && glassSurfaceComponent"
            class="tuff-switch__surface tuff-switch__glass"
            :class="{ 'is-active': liquid.glassActive.value }"
            engine="lens"
            :width="liquid.glassBox.value.width"
            :height="liquid.glassBox.value.height"
            :border-radius="liquid.glassRadius.value"
            :bezel="liquid.glassLensProps.value.bezel"
            :thickness="liquid.glassLensProps.value.thickness"
            :ior="liquid.glassLensProps.value.ior"
            :refraction="liquid.glassLensProps.value.refraction"
            :zoom="liquid.glassLensProps.value.zoom"
            :dispersion="liquid.glassLensProps.value.dispersion"
            :rim-light="liquid.glassLensProps.value.rimLight"
            :rim-saturation="liquid.glassLensProps.value.rimSaturation"
            :saturation="liquid.glassLensProps.value.saturation"
            :frost="liquid.glassLensProps.value.frost"
            :background-opacity="0"
            aria-hidden="true"
          />
          <span
            v-else
            class="tuff-switch__surface"
            :class="[`tuff-switch__surface--${variant}`, { 'is-active': liquid.glassActive.value }]"
            aria-hidden="true"
          />
        </span>
      </span>
    </span>

    <span v-if="hasLabel && labelPlacement === 'end'" :id="labelId" class="tuff-switch__label">
      <component :is="textTransformerComponent" v-if="!slots.default && textTransformerComponent" :text="label ?? ''" />
      <span v-else-if="!slots.default">{{ label ?? '' }}</span>
      <slot v-else />
    </span>
  </button>
</template>
