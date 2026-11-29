<script setup lang="ts">
import type { TxCardProps } from './types'
import { computed, onBeforeUnmount, ref, toRef, watch } from 'vue'
import TxBaseSurface from '../../base-surface/src/TxBaseSurface.vue'
import TxSpinner from '../../spinner/src/TxSpinner.vue'

defineOptions({ name: 'TxCard' })

const props = withDefaults(defineProps<TxCardProps>(), {
  variant: 'solid',
  background: 'refraction',
  shadow: 'none',
  size: 'medium',
  glassBlur: true,
  glassBlurAmount: 22,
  glassOverlay: true,
  glassOverlayOpacity: 0.18,
  maskOpacity: 0.75,
  fallbackMaskOpacity: 0.26,
  surfaceMoving: false,
  refractionStrength: 62,
  refractionProfile: 'filmic',
  refractionTone: 'vivid',
  refractionAngle: -24,
  refractionLightFollowMouse: false,
  refractionLightFollowIntensity: 0.45,
  refractionLightSpring: true,
  refractionLightSpringStiffness: 0.15,
  refractionLightSpringDamping: 0.6,
  clickable: false,
  specular: undefined,
  loading: false,
  disabled: false,
  radius: undefined,
  padding: undefined,
  loadingSpinnerSize: undefined,
  inertial: false,
  inertialMaxOffset: 22,
  inertialRebound: 0.12,
})

const emit = defineEmits<{
  (e: 'click', ev: MouseEvent): void
}>()

const variant = toRef(props, 'variant')
const background = toRef(props, 'background')
const shadow = toRef(props, 'shadow')
const size = toRef(props, 'size')
const clickable = toRef(props, 'clickable')
const loading = toRef(props, 'loading')
const disabled = toRef(props, 'disabled')
const inertial = toRef(props, 'inertial')
const glassBlur = toRef(props, 'glassBlur')
const glassBlurAmount = toRef(props, 'glassBlurAmount')
const glassOverlay = toRef(props, 'glassOverlay')
const glassOverlayOpacity = toRef(props, 'glassOverlayOpacity')
const maskOpacity = toRef(props, 'maskOpacity')
const fallbackMaskOpacity = toRef(props, 'fallbackMaskOpacity')
const externalSurfaceMoving = toRef(props, 'surfaceMoving')
const refractionStrength = toRef(props, 'refractionStrength')
const refractionProfile = toRef(props, 'refractionProfile')
const refractionTone = toRef(props, 'refractionTone')
const refractionAngle = toRef(props, 'refractionAngle')
const refractionLightFollowMouse = toRef(props, 'refractionLightFollowMouse')
const refractionLightFollowIntensity = toRef(props, 'refractionLightFollowIntensity')
const refractionLightSpring = toRef(props, 'refractionLightSpring')
const refractionLightSpringStiffness = toRef(props, 'refractionLightSpringStiffness')
const refractionLightSpringDamping = toRef(props, 'refractionLightSpringDamping')
const motionX = ref(0)
const motionY = ref(0)
const surfaceMoving = ref(false)
const lightPointX = ref(0.5)
const lightPointY = ref(0.5)
const lightRatioX = ref(0)
const lightRatioY = ref(0)
// The specular light, in percent of the card; it trails the pointer by exponential smoothing.
const specularX = ref(50)
const specularY = ref(50)
const specularLit = ref(false)
// A card that answers clicks shows where the pointer is; any card can opt in or out.
const specularEnabled = computed(() => !props.disabled && (props.specular ?? props.clickable))
// The surface draws the SVG glass layer: glass, or refraction with the svg renderer.
const hasGlassLayer = computed(() =>
  props.background === 'glass' || (props.background === 'refraction' && props.refractionRenderer === 'svg'),
)

const resolvedRadius = computed(() => {
  if (typeof props.radius === 'number')
    return props.radius
  return 18
})

const resolvedPadding = computed(() => {
  if (typeof props.padding === 'number')
    return props.padding
  if (props.size === 'small')
    return 10
  if (props.size === 'large')
    return 16
  return 12
})

const resolvedSpinnerSize = computed(() => {
  if (typeof props.loadingSpinnerSize === 'number')
    return props.loadingSpinnerSize
  return 12
})

const surfaceMode = computed<'pure' | 'mask' | 'blur' | 'glass' | 'refraction' | 'acrylic' | 'mica' | 'flat' | 'plain'>(() => {
  return background.value
})

const surfaceRefractionProfile = computed<'soft' | 'filmic' | 'cinematic' | undefined>(() => {
  if (background.value !== 'refraction')
    return undefined
  return refractionProfile.value
})

const surfaceRefractionTone = computed<'mist' | 'balanced' | 'vivid' | undefined>(() => {
  if (background.value !== 'refraction')
    return undefined
  return refractionTone.value
})

const surfaceBlur = computed(() => {
  if (background.value === 'blur')
    return 30
  // TxBaseSurface blurs acrylic three times as wide: 30px, as wide as the card's blur.
  if (background.value === 'acrylic')
    return 10
  if (background.value === 'glass' || background.value === 'refraction')
    return glassBlur.value ? glassBlurAmount.value : 0
  return 0
})

const surfaceOverlayOpacity = computed(() => {
  if (background.value !== 'glass' && background.value !== 'refraction')
    return 0
  return glassOverlay.value ? glassOverlayOpacity.value : 0
})

const surfaceRefractionStrength = computed<number | undefined>(() => {
  if (background.value !== 'refraction')
    return undefined
  const baseStrength = clamp(refractionStrength.value, 0, 100)
  if (!refractionLightFollowMouse.value) {
    return baseStrength
  }
  const intensity = clamp(refractionLightFollowIntensity.value, 0, 1)
  const distance = clamp(Math.hypot(lightRatioX.value, lightRatioY.value), 0, 1)
  return clamp(baseStrength + distance * 16 * intensity, 0, 100)
})

const surfaceRefractionAngle = computed<number | undefined>(() => {
  if (background.value !== 'refraction')
    return undefined
  const baseAngle = normalizeAngleDeg(refractionAngle.value)
  if (!refractionLightFollowMouse.value) {
    return baseAngle
  }
  if (Math.abs(lightRatioX.value) < 0.01 && Math.abs(lightRatioY.value) < 0.01) {
    return baseAngle
  }
  const intensity = clamp(refractionLightFollowIntensity.value, 0, 1)
  const pointerAngle = Math.atan2(lightRatioY.value, lightRatioX.value) * (180 / Math.PI)
  return lerpAngleDeg(baseAngle, pointerAngle, intensity)
})

const surfaceRefractionLightX = computed<number | undefined>(() => {
  if (background.value !== 'refraction' || !refractionLightFollowMouse.value) {
    return undefined
  }
  return lightPointX.value
})

const surfaceRefractionLightY = computed<number | undefined>(() => {
  if (background.value !== 'refraction' || !refractionLightFollowMouse.value) {
    return undefined
  }
  return lightPointY.value
})

const surfaceColor = computed(() => {
  if (background.value !== 'mask' && background.value !== 'acrylic' && background.value !== 'mica')
    return undefined
  return 'var(--tx-card-fake-background, var(--tx-bg-color-overlay, #fff))'
})

const surfaceOpacity = computed<number | undefined>(() => {
  if (background.value === 'mask' || background.value === 'acrylic')
    return clamp(maskOpacity.value, 0, 1)
  return undefined
})

const mergedSurfaceMoving = computed(() => {
  return surfaceMoving.value || !!externalSurfaceMoving.value
})

let targetX = 0
let targetY = 0
let lightTargetX = 0.5
let lightTargetY = 0.5
let velocityX = 0
let velocityY = 0
let lightVelocityX = 0
let lightVelocityY = 0
let lastTs = 0
let rafId: number | null = null
let isReturning = false
let specularTargetX = 50
let specularTargetY = 50
let reducedMotionQuery: MediaQueryList | null | undefined

/** Per 60 Hz frame, the share of the way the specular light closes to the pointer. */
const SPECULAR_SMOOTHING = 0.18

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n))
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t
}

function normalizeAngleDeg(angle: number) {
  return ((angle + 180) % 360 + 360) % 360 - 180
}

function lerpAngleDeg(from: number, to: number, t: number) {
  const delta = normalizeAngleDeg(to - from)
  return normalizeAngleDeg(from + delta * t)
}

function prefersReducedMotion() {
  if (reducedMotionQuery === undefined) {
    reducedMotionQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null
  }
  return reducedMotionQuery?.matches ?? false
}

function stopRaf() {
  if (rafId == null)
    return
  cancelAnimationFrame(rafId)
  rafId = null
}

function tickFrame(ts: number) {
  // Δ: this frame's interval in 60 Hz frames. Floored at 0.1, not 0.5, which still
  // ran both springs a fifth fast on a 144 Hz display.
  const dt = lastTs ? clamp((ts - lastTs) / 16.6667, 0.1, 2) : 1
  lastTs = ts

  let motionSettled = true
  let lightSettled = true
  let specularSettled = true

  if (props.inertial) {
    const rebound = clamp(props.inertialRebound, 0, 1)
    const followStiffness = 0.085
    const followDamping = 0.9
    const returnStiffness = lerp(0.06, 0.12, rebound)
    const returnDamping = lerp(0.96, 0.84, rebound)
    const stiffness = isReturning ? returnStiffness : followStiffness
    const damping = isReturning ? returnDamping : followDamping

    velocityX += (targetX - motionX.value) * stiffness * dt
    velocityY += (targetY - motionY.value) * stiffness * dt

    const damp = damping ** dt
    velocityX *= damp
    velocityY *= damp

    // The position step takes Δ as well. Without it a 120 Hz display took two
    // whole steps per 60 Hz frame, a stiffer spring that overshot further.
    motionX.value += velocityX * dt
    motionY.value += velocityY * dt

    const closeX = Math.abs(targetX - motionX.value) < 0.08 && Math.abs(velocityX) < 0.08
    const closeY = Math.abs(targetY - motionY.value) < 0.08 && Math.abs(velocityY) < 0.08
    motionSettled = closeX && closeY
    if (motionSettled) {
      motionX.value = targetX
      motionY.value = targetY
      velocityX = 0
      velocityY = 0
    }
  }

  if (refractionLightFollowMouse.value && background.value === 'refraction') {
    if (refractionLightSpring.value) {
      const springStiffness = clamp(refractionLightSpringStiffness.value, 0.01, 0.55)
      const springDamping = clamp(refractionLightSpringDamping.value, 0.55, 0.99)

      lightVelocityX += (lightTargetX - lightPointX.value) * springStiffness * dt
      lightVelocityY += (lightTargetY - lightPointY.value) * springStiffness * dt

      const lightDamp = springDamping ** dt
      lightVelocityX *= lightDamp
      lightVelocityY *= lightDamp

      lightPointX.value = clamp(lightPointX.value + lightVelocityX * dt, 0, 1)
      lightPointY.value = clamp(lightPointY.value + lightVelocityY * dt, 0, 1)
    }
    else {
      lightPointX.value = lightTargetX
      lightPointY.value = lightTargetY
      lightVelocityX = 0
      lightVelocityY = 0
    }

    lightRatioX.value = clamp(lightPointX.value * 2 - 1, -1, 1)
    lightRatioY.value = clamp(lightPointY.value * 2 - 1, -1, 1)

    const closeLightX = Math.abs(lightTargetX - lightPointX.value) < 0.002 && Math.abs(lightVelocityX) < 0.002
    const closeLightY = Math.abs(lightTargetY - lightPointY.value) < 0.002 && Math.abs(lightVelocityY) < 0.002
    lightSettled = closeLightX && closeLightY
  }

  if (specularLit.value) {
    // α per 60 Hz frame, compounded over Δ frames so every refresh rate trails alike.
    const follow = 1 - (1 - SPECULAR_SMOOTHING) ** dt
    specularX.value += (specularTargetX - specularX.value) * follow
    specularY.value += (specularTargetY - specularY.value) * follow
    specularSettled = Math.abs(specularTargetX - specularX.value) < 0.05
      && Math.abs(specularTargetY - specularY.value) < 0.05
    if (specularSettled) {
      specularX.value = specularTargetX
      specularY.value = specularTargetY
    }
  }

  if (motionSettled && lightSettled && specularSettled) {
    if (props.inertial) {
      surfaceMoving.value = false
    }
    lastTs = 0
    rafId = null
    return
  }

  rafId = requestAnimationFrame(tickFrame)
}

function ensureRaf() {
  if (rafId != null)
    return
  rafId = requestAnimationFrame(tickFrame)
}

function updateRefractionLight(ev: MouseEvent) {
  if (!refractionLightFollowMouse.value)
    return
  if (background.value !== 'refraction')
    return

  const el = ev.currentTarget as HTMLElement | null
  if (!el)
    return

  const rect = el.getBoundingClientRect()
  if (!rect.width || !rect.height)
    return

  const localX = clamp(ev.clientX - rect.left, 0, rect.width)
  const localY = clamp(ev.clientY - rect.top, 0, rect.height)
  lightTargetX = localX / rect.width
  lightTargetY = localY / rect.height
  if (!refractionLightSpring.value) {
    lightPointX.value = lightTargetX
    lightPointY.value = lightTargetY
    lightRatioX.value = clamp(lightPointX.value * 2 - 1, -1, 1)
    lightRatioY.value = clamp(lightPointY.value * 2 - 1, -1, 1)
    lightVelocityX = 0
    lightVelocityY = 0
  }
  ensureRaf()
}

function updateSpecular(ev: MouseEvent) {
  if (!specularEnabled.value)
    return

  const el = ev.currentTarget as HTMLElement | null
  if (!el)
    return

  const rect = el.getBoundingClientRect()
  if (!rect.width || !rect.height)
    return

  specularTargetX = clamp((ev.clientX - rect.left) / rect.width, 0, 1) * 100
  specularTargetY = clamp((ev.clientY - rect.top) / rect.height, 0, 1) * 100
  // Coming in, the light starts under the pointer rather than sliding over from where it last
  // went out; with reduced motion it never slides at all.
  if (!specularLit.value || prefersReducedMotion()) {
    specularX.value = specularTargetX
    specularY.value = specularTargetY
    specularLit.value = true
    return
  }
  ensureRaf()
}

function onMouseMove(ev: MouseEvent) {
  if (props.disabled)
    return
  updateRefractionLight(ev)
  updateSpecular(ev)

  if (!props.inertial)
    return
  const el = ev.currentTarget as HTMLElement | null
  if (!el)
    return

  isReturning = false
  const rect = el.getBoundingClientRect()
  const halfW = rect.width / 2
  const halfH = rect.height / 2
  if (halfW <= 0 || halfH <= 0)
    return

  const dx = ev.clientX - rect.left - halfW
  const dy = ev.clientY - rect.top - halfH

  const ratioX = clamp(dx / halfW, -1, 1)
  const ratioY = clamp(dy / halfH, -1, 1)

  const easedX = Math.sign(ratioX) * Math.abs(ratioX) ** 0.85
  const easedY = Math.sign(ratioY) * Math.abs(ratioY) ** 0.85
  const max = props.inertialMaxOffset

  surfaceMoving.value = true
  targetX = easedX * max
  targetY = easedY * max
  ensureRaf()
}

function onMouseLeave() {
  specularLit.value = false
  if (props.disabled)
    return
  if (refractionLightFollowMouse.value && background.value === 'refraction') {
    lightTargetX = 0.5
    lightTargetY = 0.5
    if (!refractionLightSpring.value) {
      lightPointX.value = 0.5
      lightPointY.value = 0.5
      lightRatioX.value = 0
      lightRatioY.value = 0
      lightVelocityX = 0
      lightVelocityY = 0
    }
    ensureRaf()
  }

  if (!props.inertial)
    return
  const rebound = clamp(props.inertialRebound, 0, 1)
  surfaceMoving.value = true
  isReturning = true
  velocityX *= rebound
  velocityY *= rebound
  targetX = 0
  targetY = 0
  ensureRaf()
}

function resetRefractionLightState() {
  lightTargetX = 0.5
  lightTargetY = 0.5
  lightPointX.value = 0.5
  lightPointY.value = 0.5
  lightRatioX.value = 0
  lightRatioY.value = 0
  lightVelocityX = 0
  lightVelocityY = 0
}

watch([background, refractionLightFollowMouse], ([bg, follow]) => {
  if (bg !== 'refraction' || !follow) {
    resetRefractionLightState()
  }
})

watch(specularEnabled, (enabled) => {
  if (!enabled)
    specularLit.value = false
})

watch(inertial, (enabled) => {
  if (!enabled) {
    surfaceMoving.value = false
    motionX.value = 0
    motionY.value = 0
    targetX = 0
    targetY = 0
    velocityX = 0
    velocityY = 0
  }
})

onBeforeUnmount(() => {
  stopRaf()
})

function onClick(ev: MouseEvent) {
  if (props.disabled)
    return
  if (!props.clickable)
    return
  emit('click', ev)
}

function onKeydown(ev: KeyboardEvent) {
  // Only activate from keys on the card itself; ignore Enter/Space bubbling up
  // from focusable slot content so typing in nested controls stays untouched.
  if (ev.target !== ev.currentTarget)
    return
  if (props.disabled || !props.clickable)
    return
  if (ev.key !== 'Enter' && ev.key !== ' ')
    return
  ev.preventDefault()
  emit('click', ev as unknown as MouseEvent)
}
</script>

<template>
  <div
    class="tx-card"
    :class="[
      `is-${variant}`,
      `is-bg-${background}`,
      `is-shadow-${shadow}`,
      `is-${size}`,
      {
        'is-clickable': clickable,
        'is-loading': loading,
        'is-disabled': disabled,
        'is-inertial': inertial,
        'has-glass-layer': hasGlassLayer,
      },
    ]"
    :style="{
      '--tx-card-radius': `${resolvedRadius}px`,
      '--tx-card-padding': `${resolvedPadding}px`,
      '--tx-card-dx': `${motionX}px`,
      '--tx-card-dy': `${motionY}px`,
      '--tx-surface-refraction-mask-color': 'var(--tx-card-fake-background, var(--tx-bg-color-overlay, #fff))',
    }"
    :role="clickable ? 'button' : undefined"
    :tabindex="clickable && !disabled ? 0 : undefined"
    :aria-disabled="clickable && disabled ? true : undefined"
    @click="onClick"
    @keydown="onKeydown"
    @mousemove="onMouseMove"
    @mouseleave="onMouseLeave"
  >
    <TxBaseSurface
      class="tx-card__surface"
      :mode="surfaceMode"
      preset="card"
      :moving="mergedSurfaceMoving"
      :fallback-mask-opacity="fallbackMaskOpacity"
      :radius="resolvedRadius"
      :color="surfaceColor"
      :opacity="surfaceOpacity"
      :blur="surfaceBlur"
      :overlay-opacity="surfaceOverlayOpacity"
      :refraction-strength="surfaceRefractionStrength"
      :refraction-profile="surfaceRefractionProfile"
      :refraction-tone="surfaceRefractionTone"
      :refraction-angle="surfaceRefractionAngle"
      :refraction-renderer="refractionRenderer"
      :refraction-glass-opacity="refractionGlassOpacity"
      :refraction-light-x="surfaceRefractionLightX"
      :refraction-light-y="surfaceRefractionLightY"
      :flow-light="flowLight"
      :flow-light-intensity="flowLightIntensity"
      aria-hidden="true"
    />

    <div
      v-if="specularEnabled"
      class="tx-card__specular"
      :class="{ 'is-lit': specularLit }"
      :style="{ '--tx-card-light-x': `${specularX}%`, '--tx-card-light-y': `${specularY}%` }"
      aria-hidden="true"
    />

    <div v-if="$slots.cover" class="tx-card__cover">
      <slot name="cover" />
    </div>

    <div v-if="$slots.header" class="tx-card__header">
      <slot name="header" />
    </div>

    <div class="tx-card__body">
      <slot />
    </div>

    <div v-if="$slots.footer" class="tx-card__footer">
      <slot name="footer" />
    </div>

    <div v-if="loading" class="tx-card__loading" aria-hidden="true">
      <TxSpinner :size="resolvedSpinnerSize" />
    </div>
  </div>
</template>

<style lang="scss" scoped>
@use '../../../style/mixins.scss' as *;

.tx-card {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  padding: var(--tx-card-padding, 12px);
  box-sizing: border-box;
  // `scale` is the standalone property, not a `transform` function, and that is
  // load-bearing: `transform` here is driven by a rAF spring (`motionX/Y`), so
  // putting a transition on it would fight the per-frame writes and turn the
  // inertial follow sticky. The standalone `scale` composites separately and
  // can be eased on its own.
  transition: box-shadow 0.18s ease,
    scale 0.13s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1));
  transform: translate3d(var(--tx-card-dx, 0px), var(--tx-card-dy, 0px), 0);
  scale: var(--tx-card-press-scale, 1);
  touch-action: pan-y;
  // Read by the layers inside the border; set on every card so a nested one never inherits it.
  --tx-card-border-width: 0px;
  @include tx-squircle(var(--tx-card-radius, 14px));

  &.is-inertial {
    will-change: transform;
  }

  // With the SVG glass layer the card and its surface keep circular corners of their plain radii.
  // Chromium drops a backdrop `url()` filter under a smooth-corner (`corner-shape`) overflow clip in
  // some nestings, and still pays for it every frame: the surface's own clip inside a rounded
  // container, or a host that clips the card (`overflow: hidden`, as the console's panels do).
  // The two outlines differ by about 0.3px at R = 18px.
  &.has-glass-layer {
    border-radius: var(--tx-card-radius, 14px);
    corner-shape: round;
  }

  &.has-glass-layer > .tx-card__surface {
    border-radius: max(0px, calc(var(--tx-card-radius, 14px) - var(--tx-card-border-width, 0px)));
    corner-shape: round;
  }

  &.is-solid,
  &.is-dashed {
    --tx-card-border-width: 1px;
    border: var(--tx-card-border-width) solid color-mix(in srgb, var(--tx-border-color-light, #e4e7ed) 72%, transparent);
  }

  &.is-dashed {
    border-style: dashed;
  }

  &.is-plain {
    border: none;
  }

  &.is-bg-glass,
  &.is-bg-acrylic,
  &.is-bg-refraction {
    border-color: color-mix(in srgb, rgba(255, 255, 255, 0.26) 55%, var(--tx-border-color-light, #e4e7ed));
  }

  &.is-shadow-none {
    box-shadow: none;
  }

  &.is-shadow-soft {
    box-shadow: 5px 10px 26px rgba(0, 0, 0, 0.14);
  }

  &.is-shadow-medium {
    box-shadow: 11px 22px 56px rgba(0, 0, 0, 0.18);
  }

  &:hover:not(.is-disabled):not(.is-plain) {
    border-color: color-mix(
      in srgb,
      var(--tx-color-primary, #409eff) 36%,
      color-mix(in srgb, var(--tx-border-color-light, #e4e7ed) 72%, transparent)
    );
  }

  &.is-clickable {
    cursor: pointer;
  }

  // A card that says it is pressable has to answer the press. Only clickable
  // cards react: giving every card a press state would promise an action that
  // a plain surface does not have.
  //
  // 0.985 rather than something visible-on-paper: the card is a large surface,
  // and the same ratio that reads as a nudge on a button reads as the whole
  // page lurching here.
  &.is-clickable:active:not(.is-disabled) {
    --tx-card-press-scale: 0.985;
  }

  &.is-clickable:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--tx-color-primary, #409eff) 60%, transparent);
    outline-offset: 2px;
  }

  &.is-disabled {
    opacity: 0.65;
    cursor: not-allowed;
  }

  // Required of any declared transition, and the card had none before the press
  // state was added. The press scale is *kept* and only its easing dropped:
  // it reports "this went down", which a reduced-motion user needs as much as
  // anyone — what they asked to be spared is the travel, not the feedback.
  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
}

// The surface, the cover and the loading veil fill the card inside its border, so they take the
// card's smoothed corner less the border width and stay concentric with it. Copying the card's
// own radius would put the outer curve on the inner edge and leave a crescent of whatever is
// behind the card between the border and the layer at every corner.
.tx-card__surface {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  transform: translateZ(0);
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
  @include tx-squircle(var(--tx-card-radius, 14px), $inset: var(--tx-card-border-width, 0px));
}

// The specular light: a wide, faint light under the content that trails the pointer, and where
// it crosses the border a tighter, brighter one drawn only in the ring the border occupies, as
// if the light grazed a bevelled edge. White at 6% only reads on a dark surface, so light themes
// leave it undrawn; high contrast has no light to show.
.tx-card__specular {
  position: absolute;
  inset: 0;
  z-index: 0;
  display: none;
  pointer-events: none;
  opacity: 0;
  background: radial-gradient(
    600px circle at var(--tx-card-light-x, 50%) var(--tx-card-light-y, 50%),
    color-mix(in srgb, var(--tx-color-white, #fff) 6%, transparent),
    transparent 40%
  );
  transition: opacity 240ms ease-out;
  @include tx-squircle(var(--tx-card-radius, 14px), $inset: var(--tx-card-border-width, 0px));

  &.is-lit {
    opacity: 1;
  }

  &::after {
    content: '';
    position: absolute;
    inset: calc(-1 * var(--tx-card-border-width, 0px));
    padding: var(--tx-card-border-width, 0px);
    background: radial-gradient(
      240px circle at var(--tx-card-light-x, 50%) var(--tx-card-light-y, 50%),
      color-mix(in srgb, var(--tx-color-white, #fff) 30%, transparent),
      transparent 70%
    );
    -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
    -webkit-mask-composite: xor;
    mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
    @include tx-squircle(var(--tx-card-radius, 14px));
  }

  // A dashed border would light up its gaps along with its dashes.
  .is-dashed > &::after {
    display: none;
  }

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }

  // Outweighs the dark rule below by the `html` in each selector the mixin writes.
  @include tx-when-high-contrast {
    display: none;
  }
}

:is([data-theme='dark'], .dark) .tx-card__specular {
  display: block;
}

.tx-card__cover {
  position: relative;
  z-index: 1;
  margin: calc(var(--tx-card-padding, 12px) * -1);
  margin-bottom: var(--tx-card-padding, 12px);
  overflow: hidden;
  @include tx-squircle(var(--tx-card-radius, 14px), $inset: var(--tx-card-border-width, 0px));
}

.tx-card__header {
  position: relative;
  z-index: 1;
  padding-bottom: 10px;
}

.tx-card__body {
  position: relative;
  z-index: 1;
  min-height: 0;
  width: 100%;
}

.tx-card__footer {
  position: relative;
  z-index: 1;
  padding-top: 10px;
}

.tx-card__loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--tx-bg-color-overlay, #fff) 50%, transparent);
  z-index: 2;
  @include tx-squircle(var(--tx-card-radius, 14px), $inset: var(--tx-card-border-width, 0px));

  // High contrast: an opaque veil over the card's content.
  @include tx-when-high-contrast {
    background: var(--tx-bg-color-overlay, #fff);
  }
}
</style>
