<script setup lang="ts">
import type { CrystalizedBallFrameConfig, DustPool } from './engine'
import type { CrystalizedBallProps } from './types'
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import {
  createDustPool,
  CRYSTALIZED_BALL_PRESETS,
  parseBallHex,
  renderCrystalizedBall,
  stepDustPool,
} from './engine'

defineOptions({
  name: 'TxCrystalizedBall',
})

const props = withDefaults(defineProps<CrystalizedBallProps>(), {
  preset: 'plasma',
  color: undefined,
  theme: 'dark',
  size: 0.72,
  strands: undefined,
  crackle: undefined,
  flares: undefined,
  glow: undefined,
  haze: undefined,
  sparks: undefined,
  particleCount: undefined,
  fill: undefined,
  motion: undefined,
  particleShape: undefined,
  depth: undefined,
  twinkle: undefined,
  speed: 1,
  dustSpeed: 1,
  sway: undefined,
  interactive: true,
  hoverStrength: 0.75,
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

const presetCfg = computed(() => CRYSTALIZED_BALL_PRESETS[props.preset] ?? CRYSTALIZED_BALL_PRESETS.plasma)

const resolvedDark = computed(() => {
  if (props.theme === 'dark')
    return true
  if (props.theme === 'light')
    return false
  return systemDark.value
})

const resolvedParticleCount = computed(() => props.particleCount ?? presetCfg.value.particleCount)
const resolvedFill = computed(() => props.fill ?? presetCfg.value.fill)

const pointer = { nx: 0, ny: 0, vx: 0, vy: 0, active: false }

const frameCfg = computed<CrystalizedBallFrameConfig>(() => ({
  color: parseBallHex(props.color, presetCfg.value.color),
  isDark: resolvedDark.value,
  size: props.size,
  strands: props.strands ?? presetCfg.value.strands,
  crackle: props.crackle ?? presetCfg.value.crackle,
  flares: props.flares ?? presetCfg.value.flares,
  glow: props.glow ?? presetCfg.value.glow,
  haze: props.haze ?? presetCfg.value.haze,
  sparks: props.sparks ?? presetCfg.value.sparks,
  fill: resolvedFill.value,
  motion: props.motion ?? presetCfg.value.motion,
  particleShape: props.particleShape ?? presetCfg.value.particleShape,
  depth: props.depth ?? presetCfg.value.depth,
  twinkle: props.twinkle ?? presetCfg.value.twinkle,
  speed: props.speed,
  dustSpeed: props.dustSpeed,
  sway: props.sway ?? presetCfg.value.sway,
  hoverStrength: props.hoverStrength,
  pointer,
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

let pool: DustPool = createDustPool(resolvedParticleCount.value, resolvedFill.value)
let rafId = 0
let lastTs = 0
let elapsedSec = 0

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

function drawFrame(dt = 0): void {
  const canvas = canvasEl.value
  const host = rootEl.value
  if (!canvas || !host)
    return
  const ctx = canvas.getContext('2d')
  if (!ctx)
    return

  const rect = host.getBoundingClientRect()
  const cssW = Math.max(1, Math.round(rect.width || host.clientWidth || 300))
  const cssH = Math.max(1, Math.round(rect.height || host.clientHeight || 300))
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1
  const targetW = Math.round(cssW * dpr)
  const targetH = Math.round(cssH * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

  const cfg = frameCfg.value
  stepDustPool(pool, dt, cfg, elapsedSec)
  pointer.vx *= 0.85
  pointer.vy *= 0.85
  renderCrystalizedBall(ctx, cssW, cssH, pool, cfg, elapsedSec)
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
  const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0
  lastTs = ts
  elapsedSec += dt
  drawFrame(dt)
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
    drawFrame(0)
  }
}

function onPointerMove(e: PointerEvent): void {
  if (!props.interactive || !rootEl.value)
    return
  const rect = rootEl.value.getBoundingClientRect()
  const minSide = Math.max(1, Math.min(rect.width, rect.height))
  const orbR = Math.max(1, minSide * Math.max(0.25, Math.min(0.92, props.size)) * 0.5)
  const nx = (e.clientX - (rect.left + rect.width * 0.5)) / orbR
  const ny = (e.clientY - (rect.top + rect.height * 0.5)) / orbR
  pointer.vx = Math.max(-2.5, Math.min(2.5, (nx - pointer.nx) * 18))
  pointer.vy = Math.max(-2.5, Math.min(2.5, (ny - pointer.ny) * 18))
  pointer.nx = nx
  pointer.ny = ny
  pointer.active = true
}

function onPointerLeave(): void {
  pointer.active = false
  pointer.vx = 0
  pointer.vy = 0
}

watch([resolvedParticleCount, resolvedFill], ([count, fill]) => {
  pool = createDustPool(count, fill)
  drawFrame(0)
})

watch([frameCfg, isPaused], () => syncLoop())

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
    const ro = new ResizeObserver(() => drawFrame(0))
    ro.observe(rootEl.value)
    cleanups.push(() => ro.disconnect())
  }

  drawFrame(0)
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
    class="tx-crystalized-ball"
    :class="[resolvedDark ? 'is-dark' : 'is-light', { 'is-paused': isPaused }]"
    :data-preset="preset"
    @pointermove="onPointerMove"
    @pointerleave="onPointerLeave"
  >
    <canvas ref="canvasEl" class="tx-crystalized-ball__canvas" aria-hidden="true" />
    <div v-if="$slots.default" class="tx-crystalized-ball__overlay">
      <slot />
    </div>
  </div>
</template>

<style lang="scss" scoped>
.tx-crystalized-ball {
  --tx-cb-bg: transparent;
  position: relative;
  width: 100%;
  min-height: 260px;
  overflow: hidden;
  border-radius: inherit;
  background: var(--tx-cb-bg);
  isolation: isolate;
}

.tx-crystalized-ball__canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
}

.tx-crystalized-ball__overlay {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>
