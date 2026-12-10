<script setup lang="ts">
import type { TxSize } from '@talex-touch/tuffex-core'
import type { TxCardFxOptions, TxCardProps } from './types'
import { normalizeTxSize } from '@talex-touch/tuffex-core'
import { computed, onBeforeUnmount, ref, toRef, watch } from 'vue'
import {
  normalizeSurfaceFxOptions,
  TxSurfaceLayer,
  useTxSurface,
} from '../../../../utils/surface-provider'
import TxSpinner from '../../spinner/src/TxSpinner.vue'

defineOptions({ name: 'TxCard' })

const props = withDefaults(defineProps<TxCardProps>(), {
  variant: 'solid',
  surface: undefined,
  background: undefined,
  fx: undefined,
  shadow: 'none',
  size: 'md',
  glassBlur: undefined,
  glassBlurAmount: undefined,
  glassOverlay: undefined,
  glassOverlayOpacity: undefined,
  maskOpacity: 0.75,
  fallbackMaskOpacity: 0.26,
  surfaceMoving: false,
  refractionStrength: undefined,
  refractionProfile: undefined,
  refractionTone: undefined,
  refractionAngle: undefined,
  refractionRenderer: undefined,
  refractionGlassOpacity: undefined,
  refractionLightFollowMouse: undefined,
  refractionLightFollowIntensity: undefined,
  refractionLightSpring: undefined,
  refractionLightSpringStiffness: undefined,
  refractionLightSpringDamping: undefined,
  flowLight: undefined,
  flowLightIntensity: undefined,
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
const shadow = toRef(props, 'shadow')
const clickable = toRef(props, 'clickable')
const loading = toRef(props, 'loading')
const disabled = toRef(props, 'disabled')
const inertial = toRef(props, 'inertial')
const maskOpacity = toRef(props, 'maskOpacity')
const fallbackMaskOpacity = toRef(props, 'fallbackMaskOpacity')
const externalSurfaceMoving = toRef(props, 'surfaceMoving')

const resolvedSize = computed<TxSize>(() => normalizeTxSize(props.size, 'TxCard', 'md'))

const explicitSurface = computed(() => props.surface ?? props.background)

const surfaceCtx = useTxSurface(explicitSurface, {
  componentName: 'TxCard',
  fallbackMode: 'solid',
})

const effectiveSurface = computed(() => surfaceCtx.mode.value)
const requestedSurface = computed(() => surfaceCtx.requestedMode.value)

const localFx = computed<TxCardFxOptions>(() => {
  if (!props.fx)
    return {}
  if (typeof props.fx === 'string')
    return { tone: props.fx }
  return props.fx
})

const providerFx = computed(() => normalizeSurfaceFxOptions(surfaceCtx.config.value.fx))

const resolvedGlassBlur = computed(() => localFx.value.glassBlur ?? props.glassBlur ?? true)
const resolvedGlassBlurAmount = computed(() => localFx.value.glassBlurAmount ?? localFx.value.blur ?? props.glassBlurAmount ?? providerFx.value.blur ?? 22)
const resolvedGlassOverlay = computed(() => localFx.value.glassOverlay ?? props.glassOverlay ?? true)
const resolvedGlassOverlayOpacity = computed(() => localFx.value.glassOverlayOpacity ?? props.glassOverlayOpacity ?? 0.18)
const resolvedRefractionStrength = computed(() => localFx.value.strength ?? props.refractionStrength ?? providerFx.value.strength ?? 62)
const resolvedRefractionProfile = computed(() => localFx.value.profile ?? props.refractionProfile ?? providerFx.value.profile ?? 'filmic')
const resolvedRefractionTone = computed(() => localFx.value.tone ?? props.refractionTone ?? providerFx.value.tone ?? 'vivid')
const resolvedRefractionAngle = computed(() => localFx.value.angle ?? props.refractionAngle ?? -24)
const resolvedRefractionRenderer = computed(() => localFx.value.renderer ?? props.refractionRenderer ?? providerFx.value.renderer)
const resolvedRefractionGlassOpacity = computed(() => localFx.value.glassOpacity ?? props.refractionGlassOpacity)
const resolvedRefractionLightFollowMouse = computed(() => localFx.value.lightFollowMouse ?? props.refractionLightFollowMouse ?? false)
const resolvedRefractionLightFollowIntensity = computed(() => localFx.value.lightFollowIntensity ?? props.refractionLightFollowIntensity ?? 0.45)
const resolvedRefractionLightSpring = computed(() => localFx.value.lightSpring ?? props.refractionLightSpring ?? true)
const resolvedRefractionLightSpringStiffness = computed(() => localFx.value.lightSpringStiffness ?? props.refractionLightSpringStiffness ?? 0.15)
const resolvedRefractionLightSpringDamping = computed(() => localFx.value.lightSpringDamping ?? props.refractionLightSpringDamping ?? 0.6)
const resolvedFlowLight = computed(() => {
  if (localFx.value.flowLight !== undefined)
    return localFx.value.flowLight
  if (props.flowLight !== undefined)
    return props.flowLight
  const inherited = providerFx.value.flowLight
  if (inherited === 'corners' || inherited === 'rim' || inherited === 'aurora')
    return inherited
  return false
})
const resolvedFlowLightIntensity = computed(() => localFx.value.flowLightIntensity ?? props.flowLightIntensity ?? providerFx.value.flowLightIntensity)

const motionX = ref(0)
const motionY = ref(0)
const surfaceMoving = ref(false)
const lightPointX = ref(0.5)
const lightPointY = ref(0.5)
const lightRatioX = ref(0)
const lightRatioY = ref(0)
const specularX = ref(50)
const specularY = ref(50)
const specularLit = ref(false)

const specularEnabled = computed(() => !props.disabled && (props.specular ?? props.clickable))

const hasGlassLayer = computed(() =>
  effectiveSurface.value === 'glass'
  || (effectiveSurface.value === 'refraction' && resolvedRefractionRenderer.value === 'svg'),
)

const resolvedRadius = computed(() => {
  if (typeof props.radius === 'number')
    return props.radius
  return 18
})

const resolvedPadding = computed(() => {
  if (typeof props.padding === 'number')
    return props.padding
  if (resolvedSize.value === 'xs')
    return 8
  if (resolvedSize.value === 'sm')
    return 10
  if (resolvedSize.value === 'lg')
    return 16
  return 12
})

const resolvedSpinnerSize = computed(() => {
  if (typeof props.loadingSpinnerSize === 'number')
    return props.loadingSpinnerSize
  return 12
})

const surfaceRefractionProfile = computed<'soft' | 'filmic' | 'cinematic' | undefined>(() => {
  if (requestedSurface.value !== 'refraction')
    return undefined
  return resolvedRefractionProfile.value
})

const surfaceRefractionTone = computed<'mist' | 'balanced' | 'vivid' | undefined>(() => {
  if (requestedSurface.value !== 'refraction')
    return undefined
  return resolvedRefractionTone.value
})

const surfaceBlur = computed(() => {
  if (requestedSurface.value === 'blur')
    return 30
  if (requestedSurface.value === 'acrylic')
    return 10
  if (requestedSurface.value === 'glass' || requestedSurface.value === 'refraction')
    return resolvedGlassBlur.value ? resolvedGlassBlurAmount.value : 0
  return 0
})

const surfaceOverlayOpacity = computed(() => {
  if (requestedSurface.value !== 'glass' && requestedSurface.value !== 'refraction')
    return 0
  return resolvedGlassOverlay.value ? resolvedGlassOverlayOpacity.value : 0
})

const surfaceRefractionStrength = computed<number | undefined>(() => {
  if (requestedSurface.value !== 'refraction')
    return undefined
  const baseStrength = clamp(resolvedRefractionStrength.value, 0, 100)
  if (!resolvedRefractionLightFollowMouse.value)
    return baseStrength
  const intensity = clamp(resolvedRefractionLightFollowIntensity.value, 0, 1)
  const distance = clamp(Math.hypot(lightRatioX.value, lightRatioY.value), 0, 1)
  return clamp(baseStrength + distance * 16 * intensity, 0, 100)
})

const surfaceRefractionAngle = computed<number | undefined>(() => {
  if (requestedSurface.value !== 'refraction')
    return undefined
  const baseAngle = normalizeAngleDeg(resolvedRefractionAngle.value)
  if (!resolvedRefractionLightFollowMouse.value)
    return baseAngle
  if (Math.abs(lightRatioX.value) < 0.01 && Math.abs(lightRatioY.value) < 0.01)
    return baseAngle
  const intensity = clamp(resolvedRefractionLightFollowIntensity.value, 0, 1)
  const pointerAngle = Math.atan2(lightRatioY.value, lightRatioX.value) * (180 / Math.PI)
  return lerpAngleDeg(baseAngle, pointerAngle, intensity)
})

const surfaceRefractionLightX = computed<number | undefined>(() => {
  if (requestedSurface.value !== 'refraction' || !resolvedRefractionLightFollowMouse.value)
    return undefined
  return lightPointX.value
})

const surfaceRefractionLightY = computed<number | undefined>(() => {
  if (requestedSurface.value !== 'refraction' || !resolvedRefractionLightFollowMouse.value)
    return undefined
  return lightPointY.value
})

const surfaceColor = computed(() => {
  if (
    requestedSurface.value !== 'mask'
    && requestedSurface.value !== 'acrylic'
    && requestedSurface.value !== 'mica'
  ) {
    return undefined
  }
  return 'var(--tx-card-fake-background, var(--tx-bg-color-overlay, #fff))'
})

const surfaceOpacity = computed<number | undefined>(() => {
  if (requestedSurface.value === 'mask' || requestedSurface.value === 'acrylic')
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

  if (resolvedRefractionLightFollowMouse.value && requestedSurface.value === 'refraction') {
    if (resolvedRefractionLightSpring.value) {
      const springStiffness = clamp(resolvedRefractionLightSpringStiffness.value, 0.01, 0.55)
      const springDamping = clamp(resolvedRefractionLightSpringDamping.value, 0.55, 0.99)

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
    if (props.inertial)
      surfaceMoving.value = false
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
  if (!resolvedRefractionLightFollowMouse.value)
    return
  if (requestedSurface.value !== 'refraction')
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
  if (!resolvedRefractionLightSpring.value) {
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
  if (resolvedRefractionLightFollowMouse.value && requestedSurface.value === 'refraction') {
    lightTargetX = 0.5
    lightTargetY = 0.5
    if (!resolvedRefractionLightSpring.value) {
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

watch([requestedSurface, resolvedRefractionLightFollowMouse], ([bg, follow]) => {
  if (bg !== 'refraction' || !follow)
    resetRefractionLightState()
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
      `is-bg-${effectiveSurface}`,
      `is-shadow-${shadow}`,
      `is-${resolvedSize}`,
      {
        'is-clickable': clickable,
        'is-loading': loading,
        'is-disabled': disabled,
        'is-inertial': inertial,
        'has-glass-layer': hasGlassLayer,
      },
    ]"
    :data-surface="effectiveSurface"
    :data-surface-degraded="surfaceCtx.degraded.value ? 'true' : undefined"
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
    <TxSurfaceLayer
      class="tx-card__surface"
      component-name="TxCard"
      :mode="explicitSurface"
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
      :refraction-renderer="resolvedRefractionRenderer"
      :refraction-glass-opacity="resolvedRefractionGlassOpacity"
      :refraction-light-x="surfaceRefractionLightX"
      :refraction-light-y="surfaceRefractionLightY"
      :flow-light="resolvedFlowLight"
      :flow-light-intensity="resolvedFlowLightIntensity"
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
  min-width: 0;
  padding: var(--tx-card-padding, 12px);
  box-sizing: border-box;
  transition: scale 0.13s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1));
  transform: translate3d(var(--tx-card-dx, 0px), var(--tx-card-dy, 0px), 0);
  scale: var(--tx-card-press-scale, 1);
  touch-action: pan-y;
  --tx-card-border-width: 0px;
  --tx-card-surface-inset: 0px;
  --tx-card-ring-color: color-mix(in srgb, var(--tx-border-color-light, #e4e7ed) 72%, transparent);
  @include tx-squircle(var(--tx-card-radius, 14px));

  &.is-inertial {
    will-change: transform;
  }

  &.has-glass-layer {
    border-radius: var(--tx-card-radius, 14px);
    corner-shape: round;
  }

  &.has-glass-layer > .tx-card__surface {
    border-radius: max(0px, calc(var(--tx-card-radius, 14px) - var(--tx-card-border-width, 0px)));
    corner-shape: round;
  }

  &.is-solid {
    --tx-card-border-width: 1px;
    --tx-card-surface-inset: 1px;
    border: 0;
    box-shadow: inset 0 0 0 1px var(--tx-card-ring-color);

    @media (forced-colors: active) {
      --tx-card-surface-inset: 0px;
      border: 1px solid CanvasText;
    }
  }

  &.is-dashed {
    --tx-card-border-width: 1px;
    --tx-card-surface-inset: 0px;
    border: var(--tx-card-border-width) dashed var(--tx-card-ring-color);
  }

  &.is-plain {
    --tx-card-border-width: 0px;
    --tx-card-surface-inset: 0px;
    border: none;
    box-shadow: none;
  }

  &.is-bg-glass,
  &.is-bg-acrylic,
  &.is-bg-refraction {
    --tx-card-ring-color: color-mix(in srgb, rgba(255, 255, 255, 0.26) 55%, var(--tx-border-color-light, #e4e7ed));
  }

  &.is-bg-elevated.is-shadow-none {
    box-shadow: 2px 4px 14px rgba(0, 0, 0, 0.06);
  }

  &.is-solid.is-bg-elevated.is-shadow-none {
    box-shadow: inset 0 0 0 1px var(--tx-card-ring-color), 2px 4px 14px rgba(0, 0, 0, 0.06);
  }

  &.is-shadow-none:not(.is-solid):not(.is-bg-elevated) {
    box-shadow: none;
  }

  &.is-shadow-soft {
    box-shadow: 5px 10px 26px rgba(0, 0, 0, 0.14);
  }

  &.is-solid.is-shadow-soft {
    box-shadow: inset 0 0 0 1px var(--tx-card-ring-color), 5px 10px 26px rgba(0, 0, 0, 0.14);
  }

  &.is-shadow-medium {
    box-shadow: 11px 22px 56px rgba(0, 0, 0, 0.18);
  }

  &.is-solid.is-shadow-medium {
    box-shadow: inset 0 0 0 1px var(--tx-card-ring-color), 11px 22px 56px rgba(0, 0, 0, 0.18);
  }

  &:hover:not(.is-disabled):not(.is-plain) {
    --tx-card-ring-color: color-mix(
      in srgb,
      var(--tx-color-primary, #409eff) 36%,
      color-mix(in srgb, var(--tx-border-color-light, #e4e7ed) 72%, transparent)
    );
  }

  &.is-clickable {
    cursor: pointer;
  }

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

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
}

.tx-card__surface {
  position: absolute;
  inset: var(--tx-card-surface-inset, 0px);
  z-index: 0;
  pointer-events: none;
  transform: translateZ(0);
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
  @include tx-squircle(var(--tx-card-radius, 14px), $inset: var(--tx-card-border-width, 0px));
}

.tx-card__specular {
  position: absolute;
  inset: var(--tx-card-surface-inset, 0px);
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

  .is-dashed > &::after {
    display: none;
  }

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }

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
  margin: calc(var(--tx-card-padding, 12px) * -1 + var(--tx-card-surface-inset, 0px));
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
  min-width: 0;
  width: 100%;
}

.tx-card__footer {
  position: relative;
  z-index: 1;
  padding-top: 10px;
}

.tx-card__loading {
  position: absolute;
  inset: var(--tx-card-surface-inset, 0px);
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--tx-bg-color-overlay, #fff) 50%, transparent);
  z-index: 2;
  @include tx-squircle(var(--tx-card-radius, 14px), $inset: var(--tx-card-border-width, 0px));

  @include tx-when-high-contrast {
    background: var(--tx-bg-color-overlay, #fff);
  }
}
</style>
