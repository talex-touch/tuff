<script setup lang="ts">
import type { MicroSlatsFrameConfig, SlatTrailPoint } from './engine'
import type { MicroSlatsProps } from './types'
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { MICRO_SLATS_PRESETS, parseSlatHex, renderMicroSlats } from './engine'

defineOptions({
  name: 'TxMicroSlats',
})

const props = withDefaults(defineProps<MicroSlatsProps>(), {
  preset: 'swell',
  color: '#a855f7',
  glintColor: '#ffffff',
  backgroundColor: '#120f17',
  slatWidth: 10,
  slatHeight: 24,
  gap: 3,
  roundness: 0.75,
  scale: undefined,
  speed: undefined,
  direction: undefined,
  chop: undefined,
  stretch: undefined,
  glint: undefined,
  contrast: undefined,
  perspective: undefined,
  fog: undefined,
  interactive: true,
  cursorStrength: 1,
  cursorSize: 54,
  trail: 1.4,
  paused: false,
})

const rootEl = ref<HTMLElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)

const isVisible = ref(true)
const isDocumentHidden = ref(typeof document !== 'undefined' ? Boolean(document.hidden) : false)
const isWindowFocused = ref(
  typeof document !== 'undefined' && typeof document.hasFocus === 'function'
    ? document.hasFocus()
    : true,
)
const isActivated = ref(true)
const isReducedMotion = ref(
  typeof window !== 'undefined'
    ? (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
    : false,
)
const isLowBatteryMotion = ref(
  typeof document !== 'undefined'
    ? document.documentElement?.getAttribute('data-low-battery-motion') === '1'
    : false,
)

const presetCfg = computed(() => MICRO_SLATS_PRESETS[props.preset] ?? MICRO_SLATS_PRESETS.swell)
const resolvedSpeed = computed(() => props.speed ?? presetCfg.value.speed)

const trailPoints: SlatTrailPoint[] = []

const frameCfg = computed<MicroSlatsFrameConfig>(() => ({
  color: parseSlatHex(props.color, { r: 168, g: 85, b: 247 }),
  glintColor: parseSlatHex(props.glintColor, { r: 255, g: 255, b: 255 }),
  slatWidth: props.slatWidth,
  slatHeight: props.slatHeight,
  gap: props.gap,
  roundness: props.roundness,
  scale: props.scale ?? presetCfg.value.scale,
  direction: props.direction ?? presetCfg.value.direction,
  chop: props.chop ?? presetCfg.value.chop,
  stretch: props.stretch ?? presetCfg.value.stretch,
  glint: props.glint ?? presetCfg.value.glint,
  contrast: props.contrast ?? presetCfg.value.contrast,
  perspective: props.perspective ?? presetCfg.value.perspective,
  fog: props.fog ?? presetCfg.value.fog,
  cursorStrength: props.cursorStrength,
  cursorSize: props.cursorSize,
  trailPoints,
  reducedMotion: isReducedMotion.value,
}))

const isPaused = computed(() =>
  props.paused
  || !isVisible.value
  || isDocumentHidden.value
  || !isWindowFocused.value
  || !isActivated.value
  || isReducedMotion.value
  || isLowBatteryMotion.value,
)

let rafId = 0
let lastTs = 0
let elapsedSec = 0
const FRAME_INTERVAL_MS = 1000 / 30 - 2

function drawFrame(): void {
  const canvas = canvasEl.value
  const host = rootEl.value
  if (!canvas || !host)
    return
  const ctx = canvas.getContext('2d')
  if (!ctx)
    return

  const rect = host.getBoundingClientRect()
  const cssW = Math.max(1, Math.round(rect.width || host.clientWidth || 320))
  const cssH = Math.max(1, Math.round(rect.height || host.clientHeight || 220))
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1
  const targetW = Math.round(cssW * dpr)
  const targetH = Math.round(cssH * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  renderMicroSlats(ctx, cssW, cssH, frameCfg.value, elapsedSec)
}

function stopLoop(): void {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  lastTs = 0
}

function loop(ts: number): void {
  rafId = 0
  if (isPaused.value)
    return
  if (lastTs === 0 || ts - lastTs >= FRAME_INTERVAL_MS) {
    const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0
    lastTs = ts
    elapsedSec += dt * Math.max(0, resolvedSpeed.value)
    for (let i = trailPoints.length - 1; i >= 0; i--) {
      const pt = trailPoints[i]!
      pt.age += dt
      if (pt.age >= pt.ttl)
        trailPoints.splice(i, 1)
    }
    drawFrame()
  }
  rafId = requestAnimationFrame(loop)
}

function syncLoop(): void {
  if (!isPaused.value && typeof requestAnimationFrame !== 'undefined') {
    if (!rafId) {
      lastTs = 0
      rafId = requestAnimationFrame(loop)
    }
  }
  else {
    stopLoop()
    drawFrame()
  }
}

function onPointerMove(e: PointerEvent): void {
  if (!props.interactive || !rootEl.value)
    return
  const rect = rootEl.value.getBoundingClientRect()
  const x = e.clientX - rect.left
  const y = e.clientY - rect.top
  trailPoints.push({ x, y, age: 0, ttl: Math.max(0.2, props.trail) })
  if (trailPoints.length > 24)
    trailPoints.shift()
  if (isPaused.value)
    drawFrame()
}

function onPointerLeave(): void {
  if (isPaused.value) {
    trailPoints.length = 0
    drawFrame()
  }
}

watch([frameCfg, resolvedSpeed, isPaused], () => syncLoop())

const cleanups: Array<() => void> = []

onActivated(() => {
  isActivated.value = true
  syncLoop()
})

onDeactivated(() => {
  isActivated.value = false
  stopLoop()
})

onMounted(() => {
  isDocumentHidden.value = typeof document !== 'undefined' ? Boolean(document.hidden) : false
  isWindowFocused.value = typeof document !== 'undefined' && typeof document.hasFocus === 'function' ? document.hasFocus() : true
  isLowBatteryMotion.value = typeof document !== 'undefined' ? document.documentElement?.getAttribute('data-low-battery-motion') === '1' : false

  if (typeof window !== 'undefined' && window.matchMedia) {
    const reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)')
    isReducedMotion.value = reducedMq.matches
    const onReduced = (e: MediaQueryListEvent) => {
      isReducedMotion.value = e.matches
    }
    reducedMq.addEventListener?.('change', onReduced)
    cleanups.push(() => reducedMq.removeEventListener?.('change', onReduced))
  }

  const onVis = () => {
    isDocumentHidden.value = Boolean(document.hidden)
  }
  const onFocus = () => {
    isWindowFocused.value = true
  }
  const onBlur = () => {
    isWindowFocused.value = false
  }
  document.addEventListener('visibilitychange', onVis)
  window.addEventListener('focus', onFocus)
  window.addEventListener('blur', onBlur)
  cleanups.push(() => {
    document.removeEventListener('visibilitychange', onVis)
    window.removeEventListener('focus', onFocus)
    window.removeEventListener('blur', onBlur)
  })

  if (typeof MutationObserver !== 'undefined' && document.documentElement) {
    const mo = new MutationObserver(() => {
      isLowBatteryMotion.value = document.documentElement.getAttribute('data-low-battery-motion') === '1'
    })
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-low-battery-motion'],
    })
    cleanups.push(() => mo.disconnect())
  }

  if (typeof IntersectionObserver !== 'undefined' && rootEl.value) {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) isVisible.value = entry.isIntersecting
      },
      { rootMargin: '160px' },
    )
    io.observe(rootEl.value)
    cleanups.push(() => io.disconnect())
  }

  if (typeof ResizeObserver !== 'undefined' && rootEl.value) {
    const ro = new ResizeObserver(() => drawFrame())
    ro.observe(rootEl.value)
    cleanups.push(() => ro.disconnect())
  }

  drawFrame()
  syncLoop()
})

onBeforeUnmount(() => {
  stopLoop()
  while (cleanups.length > 0) cleanups.pop()?.()
})
</script>

<template>
  <div
    ref="rootEl"
    class="tx-micro-slats"
    :class="{ 'is-paused': isPaused }"
    :data-preset="preset"
    :style="{ '--tx-ms-bg': backgroundColor }"
    @pointermove="onPointerMove"
    @pointerleave="onPointerLeave"
  >
    <canvas ref="canvasEl" class="tx-micro-slats__canvas" aria-hidden="true" />
    <div v-if="$slots.default" class="tx-micro-slats__content">
      <slot />
    </div>
  </div>
</template>

<style lang="scss" scoped>
.tx-micro-slats {
  --tx-ms-bg: var(--tx-bg-color-page, #120f17);
  position: relative;
  width: 100%;
  min-height: 220px;
  overflow: hidden;
  border-radius: inherit;
  background: var(--tx-ms-bg);
  isolation: isolate;
}

.tx-micro-slats__canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
}

.tx-micro-slats__content {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
}
</style>
