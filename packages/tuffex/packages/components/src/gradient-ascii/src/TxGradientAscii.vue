<script setup lang="ts">
import type { AsciiRipple } from './engine'
import type { GradientAsciiProps } from './types'
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { parseColorList, renderGradientAscii } from './engine'

defineOptions({
  name: 'TxGradientAscii',
})

const props = withDefaults(defineProps<GradientAsciiProps>(), {
  preset: 'atmosphere',
  colors: undefined,
  shape: 'horizon',
  characters: ' .:-=+xX0S8#@',
  cellSize: 16,
  density: 0.82,
  glyphOpacity: 0.88,
  gradientOpacity: 0.85,
  glow: 0.28,
  flicker: 0.22,
  softness: 0.52,
  scale: 1,
  flow: 0.55,
  speed: 1,
  grain: 0.08,
  scrambleRadius: 0.14,
  clickEffect: 'wave',
  interactive: true,
  theme: 'dark',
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
const systemDark = ref(true)

const resolvedDark = computed(() => {
  if (props.theme === 'dark')
    return true
  if (props.theme === 'light')
    return false
  return systemDark.value
})

const parsedColors = computed(() => parseColorList(props.colors, props.preset))

const isPaused = computed(() =>
  props.paused
  || !isVisible.value
  || isDocumentHidden.value
  || !isWindowFocused.value
  || !isActivated.value
  || isReducedMotion.value
  || isLowBatteryMotion.value,
)

const pointer = { x: 0, y: 0, active: false }
const ripples: AsciiRipple[] = []

let rafId = 0
let lastTs = 0
let elapsedSec = 0
const FRAME_INTERVAL_MS = 1000 / 30 - 2

function detectSystemDark(): boolean {
  if (typeof document === 'undefined')
    return true
  const root = document.documentElement
  if (root.classList.contains('dark') || root.getAttribute('data-theme') === 'dark')
    return true
  if (root.classList.contains('light') || root.getAttribute('data-theme') === 'light')
    return false
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true
}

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

  renderGradientAscii(ctx, cssW, cssH, {
    colors: parsedColors.value,
    shape: props.shape,
    characters: props.characters,
    cellSize: props.cellSize,
    density: props.density,
    glyphOpacity: props.glyphOpacity,
    gradientOpacity: props.gradientOpacity,
    glow: props.glow,
    flicker: props.flicker,
    softness: props.softness,
    scale: props.scale,
    flow: props.flow,
    grain: props.grain,
    scrambleRadius: props.scrambleRadius,
    pointer,
    ripples,
    timeSec: elapsedSec,
    isDark: resolvedDark.value,
    reducedMotion: isReducedMotion.value,
  })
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
    elapsedSec += dt * Math.max(0, props.speed)
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rip = ripples[i]!
      rip.age += dt
      if (rip.age >= rip.duration)
        ripples.splice(i, 1)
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
  pointer.x = e.clientX - rect.left
  pointer.y = e.clientY - rect.top
  pointer.active = true
  if (isPaused.value)
    drawFrame()
}

function onPointerLeave(): void {
  pointer.active = false
  if (isPaused.value)
    drawFrame()
}

function onPointerDown(e: PointerEvent): void {
  if (!props.interactive || props.clickEffect === 'none' || isReducedMotion.value || !rootEl.value)
    return
  const rect = rootEl.value.getBoundingClientRect()
  ripples.push({
    x: e.clientX - rect.left,
    y: e.clientY - rect.top,
    age: 0,
    duration: props.clickEffect === 'wave' ? 1.15 : 0.75,
    mode: props.clickEffect,
  })
  if (ripples.length > 6)
    ripples.shift()
}

watch(
  [
    parsedColors,
    () => props.shape,
    () => props.characters,
    () => props.cellSize,
    () => props.density,
    () => props.glyphOpacity,
    () => props.gradientOpacity,
    () => props.glow,
    () => props.flicker,
    () => props.softness,
    () => props.scale,
    () => props.flow,
    () => props.speed,
    () => props.grain,
    () => props.scrambleRadius,
    resolvedDark,
    isPaused,
  ],
  () => syncLoop(),
)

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
  systemDark.value = detectSystemDark()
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

    const darkMq = window.matchMedia('(prefers-color-scheme: dark)')
    const onDark = () => {
      systemDark.value = detectSystemDark()
    }
    darkMq.addEventListener?.('change', onDark)
    cleanups.push(() => darkMq.removeEventListener?.('change', onDark))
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
      systemDark.value = detectSystemDark()
    })
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'data-low-battery-motion'],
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
    class="tx-gradient-ascii"
    :class="[resolvedDark ? 'is-dark' : 'is-light', { 'is-paused': isPaused }]"
    :data-shape="shape"
    @pointermove="onPointerMove"
    @pointerleave="onPointerLeave"
    @pointerdown="onPointerDown"
  >
    <canvas ref="canvasEl" class="tx-gradient-ascii__canvas" aria-hidden="true" />
    <div v-if="$slots.default" class="tx-gradient-ascii__content">
      <slot />
    </div>
  </div>
</template>

<style lang="scss" scoped>
.tx-gradient-ascii {
  --tx-ga-bg: var(--tx-bg-color-page, #0b0d14);
  position: relative;
  width: 100%;
  min-height: 220px;
  overflow: hidden;
  border-radius: inherit;
  background: var(--tx-ga-bg);
  isolation: isolate;
}

.tx-gradient-ascii.is-light {
  --tx-ga-bg: var(--tx-bg-color, #f8fafc);
}

.tx-gradient-ascii__canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
}

.tx-gradient-ascii__content {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
}
</style>
