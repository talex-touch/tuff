<script setup lang="ts">
import type { PaperMesh } from './engine'
import type { PaperCrumpleProps } from './types'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createPaperMesh, parsePaperHex, renderPaperCrumple } from './engine'

defineOptions({
  name: 'TxPaperCrumple',
})

const props = withDefaults(defineProps<PaperCrumpleProps>(), {
  src: undefined,
  alt: 'Interactive crumple paper sheet',
  releaseMode: 'restore',
  crumpleAmount: 0.85,
  holdDuration: 0.55,
  releaseDuration: 0.42,
  creaseStrength: 0.22,
  foldDensity: 6,
  foldSharpness: 0.62,
  wrinkleDepth: 0.65,
  paperGrain: 0.08,
  roughness: 0.9,
  paperBack: '#f4f0e8',
  lightStrength: 1.75,
  lightAngle: -35,
  shadows: true,
  shadowOpacity: 0.18,
  draggable: true,
  dragTilt: 10,
  dropRadius: 140,
  returnToCenter: true,
  imageFit: 'contain',
  width: 320,
  height: 260,
  rotation: 0,
  foldSeed: 7,
  disabled: false,
})

const emit = defineEmits<{
  (e: 'crumple-start'): void
  (e: 'crumple-end', amount: number): void
  (e: 'release', amount: number): void
}>()

const rootEl = ref<HTMLElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)

const isHolding = ref(false)
const crumpleLevel = ref(0)
const isReducedMotion = ref(
  typeof window !== 'undefined'
    ? (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
    : false,
)

let mesh: PaperMesh = createPaperMesh(props.foldDensity, props.foldSeed)
let loadedImg: HTMLImageElement | null = null
let targetCrumple = 0
let offsetX = 0
let offsetY = 0
let targetOffsetX = 0
let targetOffsetY = 0
let tiltX = 0
let tiltY = 0
let targetTiltX = 0
let targetTiltY = 0
let dragStartX = 0
let dragStartY = 0
let originOffsetX = 0
let originOffsetY = 0
let activePointerId: number | null = null

let rafId = 0
let lastTs = 0

const parsedPaperBack = computed(() => parsePaperHex(props.paperBack, { r: 244, g: 240, b: 232 }))

function drawNow(): void {
  const canvas = canvasEl.value
  const host = rootEl.value
  if (!canvas || !host)
    return
  const ctx = canvas.getContext('2d')
  if (!ctx)
    return

  const rect = host.getBoundingClientRect()
  const cssW = Math.max(1, Math.round(rect.width || host.clientWidth || props.width + 80))
  const cssH = Math.max(1, Math.round(rect.height || host.clientHeight || props.height + 80))
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1
  const targetW = Math.round(cssW * dpr)
  const targetH = Math.round(cssH * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

  renderPaperCrumple(ctx, cssW, cssH, mesh, {
    crumple: crumpleLevel.value,
    foldSharpness: props.foldSharpness,
    wrinkleDepth: props.wrinkleDepth,
    paperGrain: props.paperGrain,
    roughness: props.roughness,
    paperBack: parsedPaperBack.value,
    lightStrength: props.lightStrength,
    lightAngle: props.lightAngle,
    shadows: props.shadows,
    shadowOpacity: props.shadowOpacity,
    offsetX,
    offsetY,
    tiltX,
    tiltY,
    rotation: props.rotation,
    sheetWidth: props.width,
    sheetHeight: props.height,
    imageFit: props.imageFit,
    image: loadedImg,
  })
}

function stopLoop(): void {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  lastTs = 0
}

function isSettled(): boolean {
  return (
    Math.abs(crumpleLevel.value - targetCrumple) < 0.002
    && Math.abs(offsetX - targetOffsetX) < 0.25
    && Math.abs(offsetY - targetOffsetY) < 0.25
    && Math.abs(tiltX - targetTiltX) < 0.1
    && Math.abs(tiltY - targetTiltY) < 0.1
  )
}

function stepAnimation(ts: number): void {
  rafId = 0
  const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 1 / 60
  lastTs = ts

  const dur = isHolding.value ? Math.max(0.08, props.holdDuration) : Math.max(0.08, props.releaseDuration)
  const cRate = 1 - Math.exp((-dt * 4.2) / dur)
  const posRate = 1 - Math.exp(-dt * 12)

  crumpleLevel.value += (targetCrumple - crumpleLevel.value) * cRate
  offsetX += (targetOffsetX - offsetX) * posRate
  offsetY += (targetOffsetY - offsetY) * posRate
  tiltX += (targetTiltX - tiltX) * posRate
  tiltY += (targetTiltY - tiltY) * posRate

  if (isSettled()) {
    crumpleLevel.value = targetCrumple
    offsetX = targetOffsetX
    offsetY = targetOffsetY
    tiltX = targetTiltX
    tiltY = targetTiltY
    drawNow()
    emit('crumple-end', crumpleLevel.value)
    return
  }

  drawNow()
  rafId = requestAnimationFrame(stepAnimation)
}

function kickAnimation(): void {
  if (isReducedMotion.value || typeof requestAnimationFrame === 'undefined') {
    crumpleLevel.value = targetCrumple
    offsetX = targetOffsetX
    offsetY = targetOffsetY
    tiltX = targetTiltX
    tiltY = targetTiltY
    drawNow()
    emit('crumple-end', crumpleLevel.value)
    return
  }
  if (!rafId) {
    lastTs = 0
    rafId = requestAnimationFrame(stepAnimation)
  }
}

function startHold(): void {
  if (props.disabled)
    return
  isHolding.value = true
  targetCrumple = Math.max(0, Math.min(1, props.crumpleAmount))
  emit('crumple-start')
  kickAnimation()
}

function endHold(): void {
  if (!isHolding.value)
    return
  isHolding.value = false
  targetTiltX = 0
  targetTiltY = 0
  if (props.returnToCenter) {
    targetOffsetX = 0
    targetOffsetY = 0
  }
  if (props.releaseMode === 'restore') {
    targetCrumple = 0
  }
  else if (props.releaseMode === 'creased') {
    targetCrumple = Math.max(0, Math.min(0.6, props.creaseStrength))
  }
  else {
    targetCrumple = Math.max(crumpleLevel.value, Math.max(0, Math.min(1, props.crumpleAmount)))
  }
  emit('release', targetCrumple)
  kickAnimation()
}

function reset(): void {
  isHolding.value = false
  activePointerId = null
  targetCrumple = 0
  targetOffsetX = 0
  targetOffsetY = 0
  targetTiltX = 0
  targetTiltY = 0
  kickAnimation()
}

function crumple(amount = props.crumpleAmount): void {
  targetCrumple = Math.max(0, Math.min(1, amount))
  kickAnimation()
}

function onPointerDown(e: PointerEvent): void {
  if (props.disabled)
    return
  activePointerId = e.pointerId
  dragStartX = e.clientX
  dragStartY = e.clientY
  originOffsetX = offsetX
  originOffsetY = offsetY
  ;(e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId)
  startHold()
}

function onPointerMove(e: PointerEvent): void {
  if (!isHolding.value || !props.draggable || activePointerId !== e.pointerId)
    return
  const rawX = originOffsetX + (e.clientX - dragStartX)
  const rawY = originOffsetY + (e.clientY - dragStartY)
  const maxR = Math.max(0, props.dropRadius)
  const dist = Math.hypot(rawX, rawY)
  if (dist > maxR && maxR > 0) {
    targetOffsetX = (rawX / dist) * maxR
    targetOffsetY = (rawY / dist) * maxR
  }
  else {
    targetOffsetX = rawX
    targetOffsetY = rawY
  }
  const tiltLim = Math.max(0, Math.min(30, props.dragTilt))
  targetTiltY = Math.max(-tiltLim, Math.min(tiltLim, (e.movementX || (rawX - offsetX) * 0.2) * 0.9))
  targetTiltX = Math.max(-tiltLim, Math.min(tiltLim, -(e.movementY || (rawY - offsetY) * 0.2) * 0.9))
  kickAnimation()
}

function onPointerUp(e: PointerEvent): void {
  if (activePointerId !== e.pointerId)
    return
  activePointerId = null
  endHold()
}

function onKeyDown(e: KeyboardEvent): void {
  if (props.disabled)
    return
  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault()
    if (!e.repeat)
      startHold()
  }
  else if (e.key === 'Escape') {
    e.preventDefault()
    reset()
  }
}

function onKeyUp(e: KeyboardEvent): void {
  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault()
    endHold()
  }
}

function loadImage(src: string | undefined): void {
  if (!src || typeof Image === 'undefined') {
    loadedImg = null
    drawNow()
    return
  }
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.onload = () => {
    if (props.src === src) {
      loadedImg = img
      drawNow()
    }
  }
  img.onerror = () => {
    if (props.src === src) {
      loadedImg = null
      drawNow()
    }
  }
  img.src = src
}

watch([() => props.foldDensity, () => props.foldSeed], ([density, seed]) => {
  mesh = createPaperMesh(density, seed)
  drawNow()
})

watch(() => props.src, src => loadImage(src))

watch(
  [
    () => props.foldSharpness,
    () => props.wrinkleDepth,
    () => props.paperGrain,
    () => props.roughness,
    parsedPaperBack,
    () => props.lightStrength,
    () => props.lightAngle,
    () => props.shadows,
    () => props.shadowOpacity,
    () => props.imageFit,
    () => props.width,
    () => props.height,
    () => props.rotation,
  ],
  () => drawNow(),
)

const cleanups: Array<() => void> = []

onMounted(() => {
  if (typeof window !== 'undefined' && window.matchMedia) {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    isReducedMotion.value = mq.matches
    const onChange = (e: MediaQueryListEvent) => {
      isReducedMotion.value = e.matches
    }
    mq.addEventListener?.('change', onChange)
    cleanups.push(() => mq.removeEventListener?.('change', onChange))
  }

  if (typeof ResizeObserver !== 'undefined' && rootEl.value) {
    const ro = new ResizeObserver(() => drawNow())
    ro.observe(rootEl.value)
    cleanups.push(() => ro.disconnect())
  }

  loadImage(props.src)
  drawNow()
})

onBeforeUnmount(() => {
  stopLoop()
  while (cleanups.length > 0) cleanups.pop()?.()
})

defineExpose({
  crumple,
  reset,
  crumpleLevel,
})
</script>

<template>
  <div
    ref="rootEl"
    class="tx-paper-crumple"
    :class="{ 'is-holding': isHolding, 'is-disabled': disabled }"
    role="button"
    :tabindex="disabled ? -1 : 0"
    :aria-label="alt"
    :aria-pressed="isHolding || crumpleLevel > 0.1"
    :aria-disabled="disabled ? 'true' : undefined"
    :data-crumple="crumpleLevel.toFixed(2)"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @keydown="onKeyDown"
    @keyup="onKeyUp"
  >
    <canvas ref="canvasEl" class="tx-paper-crumple__canvas" aria-hidden="true" />
  </div>
</template>

<style lang="scss" scoped>
.tx-paper-crumple {
  position: relative;
  width: 100%;
  min-height: 320px;
  display: flex;
  align-items: center;
  justify-content: center;
  touch-action: none;
  user-select: none;
  cursor: grab;
  border-radius: 14px;
  outline: none;

  &.is-holding {
    cursor: grabbing;
  }

  &.is-disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }

  &:focus-visible {
    box-shadow: inset 0 0 0 2px var(--tx-color-primary, #409eff);
  }
}

.tx-paper-crumple__canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
}
</style>
