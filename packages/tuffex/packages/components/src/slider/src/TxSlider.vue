<script setup lang="ts">
import type { SliderEmits, SliderProps } from './types'
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useMorphWindow } from '../../../../utils/use-morph-window'
import { useReducedMotion } from '../../../../utils/use-reduced-motion'
import { useTxFxComponent } from '../../../../utils/surface-provider'
import {
  DEFAULT_SLIDER_GLASS_HEIGHT,
  DEFAULT_SLIDER_GLASS_WIDTH,
  resolveSliderFillWidthPx,
  useSliderLiquid,
} from './use-slider-liquid'
import { clamp01, useTooltipMotion } from './use-tooltip-motion'

defineOptions({
  name: 'TxSlider',
})

const props = withDefaults(defineProps<SliderProps>(), {
  modelValue: 0,
  min: 0,
  max: 100,
  step: 1,
  disabled: false,
  active: true,
  overdrag: false,
  showValue: false,
  thumbSurface: true,
  thumbVariant: 'solid',
  showTooltip: true,
  tooltipTrigger: 'drag',
  tooltipPlacement: 'top',
  tooltipTilt: false,
  tooltipTiltMaxDeg: 18,
  tooltipOffsetMaxPx: 28,
  tooltipAccelBoost: 0.65,
  tooltipSpringStiffness: 320,
  tooltipSpringDamping: 24,
  tooltipMotion: 'blur',
  tooltipMotionDuration: 160,
  tooltipMotionBlurPx: 10,
  tooltipDistortSkewDeg: 8,
  tooltipJelly: true,
  tooltipJellyFrequency: 8.5,
  tooltipJellyDecay: 10,
  tooltipJellyRotateDeg: 10,
  tooltipJellySkewDeg: 12,
  tooltipJellySquash: 0.16,
  tooltipJellyTriggerAccel: 2800,
})

const emit = defineEmits<SliderEmits>()

const inputRef = ref<HTMLInputElement | null>(null)
const mainRef = ref<HTMLDivElement | null>(null)
const touchBodyRef = ref<HTMLDivElement | null>(null)
const tooltipRef = ref<HTMLDivElement | null>(null)
const glassSurfaceComponent = useTxFxComponent('glass-surface')
const suspended = ref(false)
const trackingActive = computed(() => props.active && !suspended.value)
const reducedMotion = useReducedMotion()
const tooltipMotionEnabled = computed(() => trackingActive.value && props.tooltipTilt && !reducedMotion.value)
let mounted = false
let resourcesActive = false

const mainWidth = ref(0)
const mainLeftPx = ref(0)
const thumbSizePx = ref(18)
const surfaceWidthPx = ref(DEFAULT_SLIDER_GLASS_WIDTH)
const surfaceHeightPx = ref(DEFAULT_SLIDER_GLASS_HEIGHT)
const tooltipWidth = ref(0)

const dragging = ref(false)
const hovering = ref(false)
const focusVisible = ref(false)
// Focus and drag ease the track's tint; a hover repaints it at once.
const morphing = useMorphWindow([focusVisible, dragging], 180)

/** Value-space kinematics, fed by `input` events (covers keyboard and pointer alike). */
const lastInputTs = ref<number | null>(null)
const lastInputValue = ref<number | null>(null)
const inputVelocity = ref(0)
const inputAcceleration = ref(0)

/** Pointer-space kinematics, finer grained than `input` when the step is coarse. */
const lastPointerTs = ref<number | null>(null)
const lastPointerX = ref<number | null>(null)
const pointerVelocity = ref(0)
const pointerAcceleration = ref(0)

let activePointerId: number | null = null
let dragStartClientX = 0
let pendingJumpSettle = false
let jumpSpringStarted = false

let resizeObserver: ResizeObserver | null = null
let tooltipResizeObserver: ResizeObserver | null = null

function clampToRange(value: number): number {
  return Math.min(props.max, Math.max(props.min, value))
}

const clampedValue = computed(() => {
  const value = Number.isFinite(props.modelValue) ? props.modelValue : props.min
  return clampToRange(value)
})

/**
 * The value the slider commits from native input immediately (zero wait on parent echo).
 */
const liveValue = ref(clampedValue.value)

const pxPerUnit = computed(() => {
  const range = props.max - props.min
  const inner = Math.max(0, mainWidth.value - thumbSizePx.value)
  if (range <= 0 || inner <= 0)
    return 0
  return inner / range
})

const liquid = useSliderLiquid({
  mainRef,
  inputRef,
  touchBodyRef,
  trackingActive,
  disabled: computed(() => props.disabled),
  thumbSurface: computed(() => props.thumbSurface),
  thumbVariant: computed(() => props.thumbVariant),
  reducedMotion,
  dragging,
  pxPerUnit,
  initialValue: clampedValue.value,
})

const overdragEnabled = computed(() => props.overdrag && trackingActive.value && !props.disabled && !reducedMotion.value)

watch(overdragEnabled, (enabled) => {
  if (!enabled)
    liquid.dropOverdrag()
})

const displayPercent = computed(() => {
  const range = props.max - props.min
  if (range <= 0)
    return 0
  return ((clampToRange(liquid.visualValue.value) - props.min) / range) * 100
})

const thumbCenterPx = computed(() => {
  if (mainWidth.value <= 0)
    return 0
  const edge = thumbSizePx.value / 2
  const inner = Math.max(0, mainWidth.value - thumbSizePx.value)
  return edge + inner * (displayPercent.value / 100) + liquid.overshootPx.value
})

const fillWidthStyle = computed(() => {
  if (mainWidth.value <= 0)
    return { width: `${displayPercent.value}%` }
  const fillWidthPx = resolveSliderFillWidthPx(
    mainWidth.value,
    thumbSizePx.value,
    displayPercent.value,
    liquid.overshootPx.value,
  )
  return { width: `${fillWidthPx}px` }
})

const displayValue = computed(() => {
  return props.formatValue ? props.formatValue(liveValue.value) : String(liveValue.value)
})

const tooltipText = computed(() => {
  if (props.tooltipFormatter)
    return props.tooltipFormatter(liveValue.value)
  return displayValue.value
})

// Expose a human-readable value to AT only when a custom formatter is in play;
// otherwise aria-valuenow (the raw number) already conveys it and a duplicate
// aria-valuetext would just be read out twice.
const valueText = computed(() => {
  if (props.tooltipFormatter || props.formatValue)
    return tooltipText.value
  return undefined
})

const isHovering = computed(() => trackingActive.value && hovering.value && !props.disabled)
const useBlurThumb = computed(() => props.thumbSurface && props.thumbVariant === 'blur')
const useCssGlassThumb = computed(() => props.thumbSurface && props.thumbVariant === 'glass')
const useRefractionThumb = computed(() => props.thumbSurface && props.thumbVariant === 'refraction')
const isDarkMode = liquid.isDarkMode
const surfaceActive = liquid.surfaceActive
const glassActive = liquid.glassActive
const glassBox = liquid.glassBox
const glassRadius = liquid.glassRadius
const glassLensProps = liquid.glassLensProps

const shouldShowTooltip = computed(() => {
  if (!trackingActive.value || !props.showTooltip)
    return false
  if (props.disabled)
    return false
  if (props.tooltipTrigger === 'always')
    return true
  if (props.tooltipTrigger === 'hover')
    return hovering.value || dragging.value
  return dragging.value
})

const motion = useTooltipMotion({
  isEnabled: () => tooltipMotionEnabled.value,
  isActive: () => shouldShowTooltip.value,
  target: () => thumbCenterPx.value,
  config: () => ({
    tiltMaxDeg: props.tooltipTiltMaxDeg,
    offsetMaxPx: props.tooltipOffsetMaxPx,
    springStiffness: props.tooltipSpringStiffness,
    springDamping: props.tooltipSpringDamping,
    distortSkewDeg: props.tooltipDistortSkewDeg,
    jelly: props.tooltipJelly,
    jellyFrequency: props.tooltipJellyFrequency,
    jellyDecay: props.tooltipJellyDecay,
  }),
})

/**
 * Outer carrier owns GPU `translate3d` positioning + subtle velocity/overdrag/impact stretch.
 * Inner `.tx-slider__body` owns `useLiquidTouch` hover lift/lean + ~1.22x press/drag loupe swell,
 * so the glass lens keeps a fixed layout box with zero per-frame bitmap redraws.
 */
const surfaceStyle = computed<Record<string, string | undefined>>(() => {
  const stretchActive = liquid.carrierActive.value
    && !reducedMotion.value
    && (Math.abs(liquid.carrierScaleX.value - 1) > 0.0005 || Math.abs(liquid.carrierScaleY.value - 1) > 0.0005)
  const scaleSuffix = stretchActive
    ? ` scale(${liquid.carrierScaleX.value.toFixed(4)}, ${liquid.carrierScaleY.value.toFixed(4)})`
    : ''

  if (mainWidth.value <= 0) {
    return {
      left: `${displayPercent.value}%`,
      transform: scaleSuffix ? `translate3d(-50%, -50%, 0)${scaleSuffix}` : undefined,
    }
  }

  return {
    left: '0px',
    transform: `translate3d(${thumbCenterPx.value.toFixed(2)}px, -50%, 0) translateX(-50%)${scaleSuffix}`,
  }
})

/**
 * `Transition` only manages CSS classes for the animated variants; `none` gets a
 * name with no rules behind it so the tooltip swaps in and out on the same frame.
 */
const transitionName = computed(() =>
  props.tooltipMotion === 'none' || reducedMotion.value ? 'tx-slider-tooltip-none' : 'tx-slider-tooltip',
)

const tooltipTransitionStyle = computed<Record<string, string>>(() => {
  return {
    '--tx-slider-tooltip-motion-duration': `${Math.max(0, props.tooltipMotionDuration)}ms`,
    '--tx-slider-tooltip-motion-blur': `${Math.max(0, props.tooltipMotionBlurPx)}px`,
  }
})

const tooltipStyle = computed(() => {
  const baseX = tooltipMotionEnabled.value ? motion.followX.value : thumbCenterPx.value
  const offsetX = tooltipMotionEnabled.value ? motion.offsetX.value : 0
  const baseRotate = tooltipMotionEnabled.value ? motion.tiltDeg.value : 0
  const baseSquash = tooltipMotionEnabled.value ? motion.squash.value : 0
  const baseSkew = tooltipMotionEnabled.value ? motion.skewDeg.value : 0

  const wobble = tooltipMotionEnabled.value && props.tooltipJelly ? motion.wobble.value : 0
  const wobbleDir = tooltipMotionEnabled.value && props.tooltipJelly ? motion.wobbleDir.value : 1
  const wobbleRotate = wobble * wobbleDir * Math.max(0, props.tooltipJellyRotateDeg)
  const wobbleSkew = wobble * wobbleDir * Math.max(0, props.tooltipJellySkewDeg)
  const wobbleSquash = Math.abs(wobble) * Math.max(0, props.tooltipJellySquash)

  const rotate = baseRotate + wobbleRotate
  const skew = baseSkew + wobbleSkew
  const scaleX = 1 + baseSquash * 0.16 + wobbleSquash * 0.28
  const scaleY = 1 - baseSquash * 0.1 - wobbleSquash * 0.18

  const half = tooltipWidth.value > 0 ? tooltipWidth.value / 2 : 40
  const safe = 8
  const min = half + safe
  const max = Math.max(min, mainWidth.value - half - safe)
  const clampedX = Math.min(max, Math.max(min, baseX + offsetX))

  // 36px clears the 28px pill with its ~1.22x liquid loupe swell on top.
  const y = props.tooltipPlacement === 'bottom' ? 36 : -36
  const origin = props.tooltipPlacement === 'bottom' ? '50% 0%' : '50% 100%'

  const useMotion = props.tooltipMotion !== 'none'
  const transition = reducedMotion.value
    ? 'none'
    : useMotion
      ? (dragging.value ? 'none' : 'transform 0.3s ease')
      : (dragging.value ? 'opacity 0.12s ease' : 'opacity 0.2s ease, transform 0.3s ease')

  return {
    left: `${clampedX}px`,
    top: '50%',
    transformOrigin: origin,
    transform: `translateX(-50%) translateY(-50%) rotate(${rotate}deg) skewX(${skew}deg) scaleX(${scaleX}) scaleY(${scaleY}) translateY(${y}px)`,
    transition,
  }
})

function refreshTooltipWidth(): void {
  if (!tooltipRef.value)
    return
  const width = tooltipRef.value.getBoundingClientRect().width
  if (Number.isFinite(width) && width > 0)
    tooltipWidth.value = width
}

function refreshMetrics(): void {
  if (!mainRef.value)
    return
  const rect = mainRef.value.getBoundingClientRect()
  mainWidth.value = rect.width
  mainLeftPx.value = rect.left
  const computedStyle = getComputedStyle(mainRef.value)
  const size = Number.parseFloat(computedStyle.getPropertyValue('--tx-slider-thumb-size'))
  if (Number.isFinite(size) && size > 0)
    thumbSizePx.value = size

  const surfW = Number.parseFloat(computedStyle.getPropertyValue('--tx-slider-surface-width'))
  if (Number.isFinite(surfW) && surfW > 0)
    surfaceWidthPx.value = surfW
  else if (props.thumbSurface && Number.isFinite(size) && size > 0)
    surfaceWidthPx.value = size

  const surfH = Number.parseFloat(computedStyle.getPropertyValue('--tx-slider-surface-size'))
  if (Number.isFinite(surfH) && surfH > 0)
    surfaceHeightPx.value = surfH

  if (props.thumbSurface)
    liquid.syncGlassBox(surfaceWidthPx.value, surfaceHeightPx.value)
}

function driveTooltipMotion(
  velocity: number,
  acceleration: number,
  previousVelocity: number,
  velocityScale: number,
  accelerationScale: number,
): void {
  if (!tooltipMotionEnabled.value)
    return
  const direction = velocity >= 0 ? 1 : -1
  const intensity = clamp01(
    Math.abs(velocity) / velocityScale
    + (Math.abs(acceleration) / accelerationScale) * props.tooltipAccelBoost,
  )
  motion.settle(direction, intensity)

  if (props.tooltipJelly) {
    const kickFromAccel = clamp01(
      Math.abs(acceleration) / Math.max(1, props.tooltipJellyTriggerAccel),
    )
    const reversed
      = previousVelocity !== 0 && velocity !== 0 && Math.sign(previousVelocity) !== Math.sign(velocity)
    const kick = reversed ? Math.max(0.55, kickFromAccel) : kickFromAccel
    if (kick > 0.08)
      motion.impulse(kick, direction)
  }

  motion.start()
}

function isMatchingPointer(e: PointerEvent): boolean {
  if (activePointerId == null || typeof e.pointerId !== 'number')
    return true
  return e.pointerId === activePointerId
}

function onGlobalPointerMove(e: PointerEvent): void {
  if (!trackingActive.value || !dragging.value || !isMatchingPointer(e))
    return

  const now = performance.now()
  const x = e.clientX

  if (pendingJumpSettle && jumpSpringStarted && Math.abs(x - dragStartClientX) > 3 && !liquid.valueSpringing.value)
    pendingJumpSettle = false

  if (overdragEnabled.value)
    liquid.trackOverdrag(x, mainLeftPx.value, mainWidth.value, thumbSizePx.value, now)

  if (lastPointerTs.value != null && lastPointerX.value != null) {
    const dtMs = now - lastPointerTs.value
    const dx = x - lastPointerX.value
    if (dtMs > 0 && dtMs < 100 && Math.abs(dx) > 1) {
      const velocity = dx / (dtMs / 1000)
      const previousVelocity = pointerVelocity.value
      pointerVelocity.value = velocity
      pointerAcceleration.value = ((velocity - previousVelocity) / dtMs) * 1000

      const edge = thumbSizePx.value / 2
      const atEnd = x <= mainLeftPx.value + edge || x >= mainLeftPx.value + mainWidth.value - edge
      liquid.feedMotion(velocity, atEnd)

      if (props.tooltipTilt && (Math.abs(velocity) > 20 || Math.abs(pointerAcceleration.value) > 200)) {
        driveTooltipMotion(velocity, pointerAcceleration.value, previousVelocity, 1200, 12000)
      }
    }
  }

  lastPointerTs.value = now
  lastPointerX.value = x
}

function updateValue(next: number): void {
  emit('update:modelValue', clampToRange(next))
}

function onInput(e: Event): void {
  if (mainWidth.value <= 0)
    refreshMetrics()
  const next = clampToRange(Number((e.target as HTMLInputElement).value))
  liveValue.value = next
  const shouldSpring = trackingActive.value && !reducedMotion.value && mainWidth.value > 0

  if (dragging.value && pendingJumpSettle) {
    if (!jumpSpringStarted || liquid.valueSpringing.value) {
      jumpSpringStarted = true
      liquid.springToValue(next, shouldSpring)
    }
    else {
      pendingJumpSettle = false
      liquid.snapValue(next)
    }
  }
  else if (dragging.value) {
    // 1:1 zero-lag scrubbing while dragging directly from the thumb.
    liquid.snapValue(next)
  }
  else {
    // Keyboard stepping settles smoothly via critically-near spring.
    liquid.springToValue(next, shouldSpring)
  }

  const now = performance.now()
  const previousVelocity = inputVelocity.value

  if (lastInputTs.value != null && lastInputValue.value != null) {
    const dt = now - lastInputTs.value
    if (dt > 0) {
      const perSec = ((next - lastInputValue.value) / dt) * 1000
      inputVelocity.value = perSec
      inputAcceleration.value = ((perSec - previousVelocity) / dt) * 1000
    }
  }
  lastInputTs.value = now
  lastInputValue.value = next
  updateValue(next)

  if (dragging.value && props.tooltipTilt) {
    driveTooltipMotion(inputVelocity.value, inputAcceleration.value, previousVelocity, 260, 2400)
  }
}

function onChange(e: Event): void {
  emit('change', clampToRange(Number((e.target as HTMLInputElement).value)))
}

function startDragging(e: PointerEvent): void {
  if (props.disabled || !trackingActive.value)
    return
  if (e.pointerType === 'mouse' && (e.button !== 0 || e.ctrlKey))
    return
  if (activePointerId != null && typeof e.pointerId === 'number' && e.pointerId !== activePointerId)
    return

  refreshMetrics()
  const currentThumbX = mainLeftPx.value + thumbCenterPx.value
  const hitRadius = Math.max(thumbSizePx.value, surfaceWidthPx.value) * 0.75
  const clientX = typeof e.clientX === 'number' ? e.clientX : currentThumbX
  pendingJumpSettle = mainWidth.value > 0 && Math.abs(clientX - currentThumbX) > hitRadius
  jumpSpringStarted = false
  dragStartClientX = clientX
  activePointerId = typeof e.pointerId === 'number' ? e.pointerId : null
  dragging.value = true
  liquid.cancelOverdragReturn()

  if (tooltipMotionEnabled.value) {
    motion.reset()
    motion.start()
  }

  lastPointerTs.value = performance.now()
  lastPointerX.value = clientX
  pointerVelocity.value = 0
  pointerAcceleration.value = 0
  window.addEventListener('pointermove', onGlobalPointerMove)
}

function stopDragging(cancelled = false): void {
  if (!dragging.value)
    return
  dragging.value = false
  activePointerId = null
  pendingJumpSettle = false
  jumpSpringStarted = false
  liquid.releaseCarrier()

  if (!cancelled && overdragEnabled.value)
    liquid.springOverdragHome()
  else
    liquid.dropOverdrag()

  window.removeEventListener('pointermove', onGlobalPointerMove)
  lastPointerTs.value = null
  lastPointerX.value = null
  pointerVelocity.value = 0
  pointerAcceleration.value = 0

  if (tooltipMotionEnabled.value) {
    motion.settle(1, 0)
    motion.start()
  }
}

function onFocus(e: FocusEvent): void {
  if (dragging.value) {
    focusVisible.value = false
    return
  }
  const el = e.target as HTMLInputElement
  try {
    focusVisible.value = el.matches(':focus-visible')
  }
  catch {
    focusVisible.value = false
  }
}

function onBlur(): void {
  focusVisible.value = false
  stopDragging(true)
}

function onGlobalPointerUp(e: PointerEvent): void {
  if (!isMatchingPointer(e))
    return
  stopDragging(false)
}

function onGlobalPointerCancel(e: PointerEvent): void {
  if (!isMatchingPointer(e))
    return
  stopDragging(true)
}

watch(
  () => props.modelValue,
  () => {
    const next = clampedValue.value
    const changed = next !== liveValue.value
    liveValue.value = next
    if (inputRef.value)
      inputRef.value.value = String(next)

    if (!mounted || !trackingActive.value || reducedMotion.value || dragging.value || mainWidth.value <= 0) {
      liquid.snapValue(next)
    }
    else if (changed) {
      liquid.springToValue(next, true)
    }
  },
  { immediate: true },
)

watch(
  () => shouldShowTooltip.value,
  async (visible) => {
    if (!visible) {
      tooltipWidth.value = 0
      motion.stop()
      motion.reset()
      if (tooltipResizeObserver && tooltipRef.value) {
        tooltipResizeObserver.unobserve(tooltipRef.value)
      }
      return
    }
    await nextTick()
    if (!mounted || !shouldShowTooltip.value || !trackingActive.value)
      return
    refreshTooltipWidth()
    if (tooltipMotionEnabled.value) {
      motion.reset()
      motion.start()
    }
    if (tooltipResizeObserver && tooltipRef.value) {
      tooltipResizeObserver.observe(tooltipRef.value)
    }
  },
)

watch(tooltipText, async () => {
  if (!shouldShowTooltip.value)
    return
  await nextTick()
  if (!mounted || !shouldShowTooltip.value || !trackingActive.value)
    return
  refreshTooltipWidth()
})

function startResources(): void {
  if (!mounted || !trackingActive.value || resourcesActive)
    return
  resourcesActive = true
  refreshMetrics()
  liquid.startDarkModeObserver()
  window.addEventListener('pointerup', onGlobalPointerUp)
  window.addEventListener('pointercancel', onGlobalPointerCancel)
  if (typeof ResizeObserver !== 'undefined' && mainRef.value) {
    const current = new ResizeObserver(() => {
      if (resourcesActive && resizeObserver === current)
        refreshMetrics()
    })
    resizeObserver = current
    current.observe(mainRef.value)
  }
  if (typeof ResizeObserver !== 'undefined') {
    const current = new ResizeObserver(() => {
      if (resourcesActive && tooltipResizeObserver === current)
        refreshTooltipWidth()
    })
    tooltipResizeObserver = current
    if (shouldShowTooltip.value && tooltipRef.value) {
      refreshTooltipWidth()
      current.observe(tooltipRef.value)
    }
  }
}

function stopResources(): void {
  resourcesActive = false
  dragging.value = false
  hovering.value = false
  activePointerId = null
  pendingJumpSettle = false
  jumpSpringStarted = false
  motion.stop()
  motion.reset()
  liquid.stopMotion()
  liquid.stopDarkModeObserver()
  if (typeof window !== 'undefined') {
    window.removeEventListener('pointerup', onGlobalPointerUp)
    window.removeEventListener('pointercancel', onGlobalPointerCancel)
    window.removeEventListener('pointermove', onGlobalPointerMove)
  }
  resizeObserver?.disconnect()
  resizeObserver = null
  tooltipResizeObserver?.disconnect()
  tooltipResizeObserver = null
  lastPointerTs.value = null
  lastPointerX.value = null
  pointerVelocity.value = 0
  pointerAcceleration.value = 0
  lastInputTs.value = null
  lastInputValue.value = null
  inputVelocity.value = 0
  inputAcceleration.value = 0
}

watch(trackingActive, active => active ? startResources() : stopResources(), { flush: 'sync' })
watch(() => [props.thumbSurface, reducedMotion.value] as const, ([surface, reduced]) => {
  if (!surface || reduced)
    liquid.resetCarrier()
  if (reduced) {
    liquid.stopMotion()
    motion.stop()
    motion.reset()
  }
}, { flush: 'sync' })

onMounted(() => { mounted = true; startResources() })
onActivated(() => { suspended.value = false })
onDeactivated(() => { suspended.value = true })
onBeforeUnmount(() => { mounted = false; suspended.value = true; stopResources() })
</script>

<template>
  <div
    class="tx-slider"
    :class="{
      'is-disabled': disabled,
      'is-hovering': isHovering,
      'is-dragging': dragging,
      'is-focused': focusVisible,
      'is-morphing': morphing,
      'is-dark': isDarkMode,
      'has-surface': thumbSurface,
      [`is-thumb-${thumbVariant}`]: thumbSurface,
    }"
  >
    <div
      ref="mainRef"
      class="tx-slider__main"
      @pointerenter="hovering = true"
      @pointerleave="hovering = false"
    >
      <div class="tx-slider__track" aria-hidden="true">
        <div class="tx-slider__range" :style="fillWidthStyle" />
      </div>

      <!--
        Outer carrier owns GPU translate3d + velocity stretch; inner `.tx-slider__body`
        owns `useLiquidTouch` hover lift/lean + press/drag loupe swell (`pressGrow` / `pressGrowY`).
        The native thumb underneath is a bare transparent hit area.
      -->
      <div
        v-if="thumbSurface"
        class="tx-slider__surface"
        :class="{
          'is-surface-active': surfaceActive,
          'is-glass-active': glassActive,
          'is-hovered': liquid.hovered.value,
          'is-pressed': liquid.pressed.value,
          'is-dragging': dragging,
          'is-dark': isDarkMode,
        }"
        aria-hidden="true"
        :style="surfaceStyle"
      >
        <div ref="touchBodyRef" class="tx-slider__body">
          <span
            class="tx-slider__capsule"
            :class="{ 'is-hidden': surfaceActive }"
          />
          <span
            v-if="useBlurThumb"
            class="tx-slider__blur"
            :class="{ 'is-active': surfaceActive }"
            aria-hidden="true"
          />
          <span
            v-else-if="useCssGlassThumb"
            class="tx-slider__css-glass"
            :class="{ 'is-active': surfaceActive }"
            aria-hidden="true"
          />
          <component
            :is="glassSurfaceComponent"
            v-else-if="useRefractionThumb && glassSurfaceComponent"
            class="tx-slider__glass"
            :class="{ 'is-active': surfaceActive }"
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
            aria-hidden="true"
          />
          <span
            v-else-if="useRefractionThumb"
            class="tx-slider__css-glass"
            :class="{ 'is-active': surfaceActive }"
            aria-hidden="true"
          />
        </div>
      </div>

      <Transition :name="transitionName">
        <div
          v-if="shouldShowTooltip"
          ref="tooltipRef"
          class="tx-slider__tooltip"
          :data-motion="props.tooltipMotion"
          :style="[tooltipStyle, tooltipTransitionStyle]"
        >
          {{ tooltipText }}
        </div>
      </Transition>

      <input
        ref="inputRef"
        class="tx-slider__input"
        type="range"
        :min="min"
        :max="max"
        :step="step"
        :disabled="disabled"
        :value="liveValue"
        :aria-label="ariaLabel"
        :aria-labelledby="ariaLabelledby"
        :aria-valuetext="valueText"
        @pointerdown="startDragging"
        @pointercancel="stopDragging(true)"
        @focus="onFocus"
        @blur="onBlur"
        @input="onInput"
        @change="onChange"
      >
    </div>

    <div v-if="showValue" class="tx-slider__value">
      {{ displayValue }}
    </div>
  </div>
</template>

<style lang="scss">
@use '../../../style/mixins.scss' as *;

.tx-slider {
  --tx-slider-height: 28px;
  --tx-slider-thumb-size: var(--tx-slider-surface-width);

  --tx-slider-track-height: 6px;
  --tx-slider-track-color: color-mix(in srgb, var(--tx-text-color-primary, #111827) 14%, transparent);

  // Rest capsule — opaque white thumb with crisp perimeter ring and grounded 1:2 elevation shadow
  // so it stays unmistakably readable on pure white cards across all 4 thumbVariant tiers.
  --tx-slider-surface-size: 28px;
  --tx-slider-surface-width: 36px;
  --tx-slider-surface-radius: 999px;
  --tx-slider-surface-opacity: 1;
  --tx-slider-surface-tint: var(--tx-color-white, #fff);
  --tx-slider-surface-rim: color-mix(in srgb, var(--tx-border-color, #dcdfe6) 72%, rgb(15 23 42 / 0.16));
  --tx-slider-surface-highlight: rgb(255 255 255 / 0.92);
  --tx-slider-surface-shadow: 1px 2px 8px rgb(15 23 42 / 0.14);

  // Active translucent bead tokens (`blur`, `glass`, `refraction`), flipped cleanly in `.is-dark`.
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

  // Flat-path thumb (`thumbSurface: false`).
  --tx-slider-thumb-scale: 1;
  --tx-slider-thumb-ring: 0 0 0 0 transparent;
  --tx-slider-thumb-shadow: 0 1px 3px color-mix(in srgb, #000 18%, transparent);
  --tx-slider-thumb-color: var(--tx-text-color-primary, #303133);

  --tx-slider-hover-ease: cubic-bezier(0.22, 1, 0.36, 1);
  --tx-slider-hover-duration: 180ms;

  display: inline-flex;
  align-items: center;
  gap: 10px;
  width: 100%;

  &.is-dragging {
    user-select: none;
    -webkit-user-select: none;
  }

  &:not(.has-surface) {
    --tx-slider-thumb-size: 18px;
  }

  &.is-hovering,
  &.is-focused {
    --tx-slider-track-height: 8px;
    --tx-slider-track-color: color-mix(in srgb, var(--tx-text-color-primary, #111827) 20%, transparent);
    --tx-slider-surface-rim: color-mix(in srgb, var(--tx-border-color, #dcdfe6) 66%, rgb(15 23 42 / 0.24));
    --tx-slider-surface-shadow: 2px 4px 12px rgb(15 23 42 / 0.18);
    --tx-slider-thumb-shadow: 1px 2px 6px color-mix(in srgb, #000 22%, transparent);
  }

  &.is-dark {
    --tx-slider-surface-rim: rgb(255 255 255 / 0.24);
    --tx-slider-surface-shadow: 1px 2px 10px rgb(0 0 0 / 0.4);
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

    &.is-hovering,
    &.is-focused {
      --tx-slider-surface-rim: rgb(255 255 255 / 0.34);
      --tx-slider-surface-shadow: 2px 4px 14px rgb(0 0 0 / 0.48);
    }
  }

  &.is-dragging {
    --tx-slider-track-height: 10px;
    --tx-slider-track-color: color-mix(in srgb, var(--tx-text-color-primary, #111827) 26%, transparent);
    --tx-slider-surface-rim: color-mix(in srgb, var(--tx-color-primary, #409eff) 30%, color-mix(in srgb, var(--tx-border-color-light, #e4e7ed) 75%, transparent));
    --tx-slider-surface-shadow: 3px 6px 16px rgb(15 23 42 / 0.14);
    --tx-slider-thumb-shadow: 2px 4px 12px color-mix(in srgb, #000 30%, transparent);
  }

  &:not(.has-surface).is-hovering {
    --tx-slider-thumb-scale: 1.08;
    --tx-slider-thumb-ring: 0 0 0 3px color-mix(in srgb, var(--tx-color-primary, #409eff) 14%, transparent);
  }

  &:not(.has-surface).is-dragging {
    --tx-slider-thumb-scale: 1.16;
    --tx-slider-thumb-ring: 0 0 0 6px color-mix(in srgb, var(--tx-color-primary, #409eff) 24%, transparent);
  }

  &.is-focused:not(.is-dragging) {
    --tx-slider-thumb-ring: 0 0 0 3px var(--tx-focus-ring-color, color-mix(in srgb, var(--tx-color-primary, #409eff) 72%, white));
  }

  &__main {
    position: relative;
    flex: 1;
    min-width: 0;
    height: var(--tx-slider-height);
    display: flex;
    align-items: center;
    overflow: visible;
    touch-action: pan-y;
  }

  &__track {
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    transform: translateY(-50%);
    height: var(--tx-slider-track-height);
    border-radius: 999px;
    background: var(--tx-slider-track-color);
    pointer-events: none;
    transition: height var(--tx-slider-hover-duration) var(--tx-slider-hover-ease);
  }

  &.is-morphing .tx-slider__track {
    transition:
      height var(--tx-slider-hover-duration) var(--tx-slider-hover-ease),
      background-color var(--tx-slider-hover-duration) var(--tx-slider-hover-ease);
  }

  &__range {
    position: absolute;
    left: 0;
    top: 0;
    height: 100%;
    border-radius: inherit;
    background: var(--tx-color-primary, #409eff);
    transition: background-color var(--tx-slider-hover-duration) var(--tx-slider-hover-ease);
  }

  &__surface {
    position: absolute;
    left: 0;
    top: 50%;
    width: var(--tx-slider-surface-width);
    height: var(--tx-slider-surface-size);
    border-radius: var(--tx-slider-surface-radius);
    transform: translate3d(-50%, -50%, 0);
    will-change: transform;
    pointer-events: none;
    z-index: 2;
  }

  &__body {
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
    background: var(--tx-slider-surface-tint);
    box-shadow:
      inset 0 0 0 1px var(--tx-slider-surface-rim),
      inset 0 1px 0 var(--tx-slider-surface-highlight),
      var(--tx-slider-surface-shadow);
    opacity: var(--tx-slider-surface-opacity);
    pointer-events: none;
    transition:
      opacity 110ms ease-out 35ms,
      box-shadow var(--tx-slider-hover-duration) var(--tx-slider-hover-ease);

    &.is-hidden {
      opacity: 0;
      transition:
        opacity 65ms ease-out,
        box-shadow var(--tx-slider-hover-duration) var(--tx-slider-hover-ease);
    }

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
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
  // Emerges strictly on press/drag/flight, keeping the opaque white capsule visible at rest & hover.
  &__css-glass,
  & .tx-slider__glass.tx-glass-surface--lens {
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

  // Specificity (0,3,0) beats `.tx-glass-surface--lens { --tx-glass-lift: 0 }` regardless of CSS
  // import order so `--tx-glass-lift` inherits cleanly from `.tx-slider__body` (driven by useLiquidTouch).
  & .tx-slider__glass.tx-glass-surface--lens {
    --tx-glass-lift: inherit;

    // Safari / Firefox / iOS non-SVG fallback: crystal-clear, crisp contour, never milky.
    &:not(.is-refracting) {
      background-color: var(--_g-fb) !important;
      -webkit-backdrop-filter: blur(1.2px) saturate(1.25) brightness(var(--_g-br));
      backdrop-filter: blur(1.2px) saturate(1.25) brightness(var(--_g-br));
    }
  }

  &.is-focused:not(.is-dragging) .tx-slider__capsule {
    box-shadow:
      inset 0 0 0 1px var(--tx-slider-surface-rim),
      inset 0 1px 0 var(--tx-slider-surface-highlight),
      var(--tx-slider-surface-shadow),
      0 0 0 3px var(--tx-focus-ring-color, color-mix(in srgb, var(--tx-color-primary, #409eff) 72%, white));
  }

  &__tooltip {
    position: absolute;
    top: 0;
    transform-origin: 50% 120%;
    pointer-events: none;
    will-change: transform;
    filter: none;
    padding: 6px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: var(--tx-font-weight-semibold, 600);
    color: var(--tx-text-color-primary, #303133);
    background: color-mix(in srgb, var(--tx-bg-color-overlay, #fff) 12%, transparent);
    backdrop-filter: blur(18px) saturate(150%);
    -webkit-backdrop-filter: blur(18px) saturate(150%);
    border: 1px solid color-mix(in srgb, var(--tx-border-color-light, #e4e7ed) 72%, transparent);
    box-shadow: 5px 10px 26px rgb(0 0 0 / 0.14);
    white-space: nowrap;
    z-index: 3;
  }

  .tx-slider-tooltip-enter-active,
  .tx-slider-tooltip-leave-active {
    transition:
      opacity var(--tx-slider-tooltip-motion-duration, 160ms) ease,
      filter var(--tx-slider-tooltip-motion-duration, 160ms) ease;
  }

  .tx-slider-tooltip-enter-from,
  .tx-slider-tooltip-leave-to {
    opacity: 0;
  }

  .tx-slider-tooltip-none-enter-active,
  .tx-slider-tooltip-none-leave-active {
    transition: none;
  }

  .tx-slider__tooltip[data-motion='blur'].tx-slider-tooltip-enter-from,
  .tx-slider__tooltip[data-motion='blur'].tx-slider-tooltip-leave-to {
    filter: blur(var(--tx-slider-tooltip-motion-blur, 10px));
  }

  .tx-slider__tooltip[data-motion='fade'].tx-slider-tooltip-enter-from,
  .tx-slider__tooltip[data-motion='fade'].tx-slider-tooltip-leave-to {
    filter: none;
  }

  &__input {
    width: 100%;
    height: var(--tx-slider-height);
    margin: 0;
    cursor: pointer;
    background: transparent;
    appearance: none;
    -webkit-appearance: none;
    outline: none;
    position: relative;
    z-index: 1;
    touch-action: pan-y;

    @media (pointer: coarse) {
      height: max(var(--tx-slider-height), 44px);
    }

    &::-webkit-slider-runnable-track {
      height: var(--tx-slider-height);
      background: transparent;

      @media (pointer: coarse) {
        height: max(var(--tx-slider-height), 44px);
      }
    }

    &::-webkit-slider-thumb {
      -webkit-appearance: none;
      appearance: none;
      width: var(--tx-slider-thumb-size);
      height: var(--tx-slider-thumb-size);
      border-radius: 999px;
      background: var(--tx-slider-thumb-color);
      border: 1px solid color-mix(in srgb, var(--tx-color-black, #000) 12%, transparent);
      box-shadow: var(--tx-slider-thumb-ring), var(--tx-slider-thumb-shadow);
      margin-top: calc((var(--tx-slider-height) - var(--tx-slider-thumb-size)) / 2);
      transform: scale(var(--tx-slider-thumb-scale));
      transition:
        transform var(--tx-slider-hover-duration) var(--tx-slider-hover-ease),
        box-shadow var(--tx-slider-hover-duration) var(--tx-slider-hover-ease);
    }

    &::-moz-range-track {
      height: var(--tx-slider-height);
      background: transparent;
      border: 0;
    }

    &::-moz-range-thumb {
      width: var(--tx-slider-thumb-size);
      height: var(--tx-slider-thumb-size);
      border-radius: 999px;
      background: var(--tx-slider-thumb-color);
      border: 1px solid color-mix(in srgb, var(--tx-color-black, #000) 12%, transparent);
      box-shadow: var(--tx-slider-thumb-ring), var(--tx-slider-thumb-shadow);
      transform: scale(var(--tx-slider-thumb-scale));
      transition:
        transform var(--tx-slider-hover-duration) var(--tx-slider-hover-ease),
        box-shadow var(--tx-slider-hover-duration) var(--tx-slider-hover-ease);
    }
  }

  &.has-surface .tx-slider__input::-webkit-slider-thumb {
    width: var(--tx-slider-thumb-size);
    height: var(--tx-slider-height);
    margin-top: 0;
    background: transparent;
    border: 0;
    box-shadow: none;
    transform: none;
    transition: none;

    @media (pointer: coarse) {
      height: max(var(--tx-slider-height), 44px);
    }
  }

  &.has-surface .tx-slider__input::-moz-range-thumb {
    width: var(--tx-slider-thumb-size);
    height: var(--tx-slider-height);
    background: transparent;
    border: 0;
    box-shadow: none;
    transform: none;
    transition: none;

    @media (pointer: coarse) {
      height: max(var(--tx-slider-height), 44px);
    }
  }

  &__value {
    font-size: 12px;
    color: var(--tx-text-color-secondary, #909399);
    min-width: 36px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  &.is-disabled {
    opacity: 0.6;

    .tx-slider__input {
      cursor: not-allowed;
    }

    .tx-slider__range {
      background: var(--tx-text-color-placeholder, #a8abb2);
    }
  }
}

@media (prefers-reduced-motion: reduce) {
  .tx-slider {
    --tx-slider-hover-duration: 0ms;
  }
}

// High contrast: opaque capsule and tooltip, no glass or backdrop blur.
.tx-slider {
  @include tx-when-high-contrast {
    .tx-slider__capsule,
    .tx-slider__tooltip {
      opacity: 1 !important;
      background: var(--tx-bg-color-overlay, #fff);
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
    }

    .tx-slider__blur,
    .tx-slider__css-glass,
    .tx-slider__glass {
      display: none;
    }
  }
}
</style>
