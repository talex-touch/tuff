<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { DataMosaicFrame } from './engine'
import type { DataMosaicSampler } from './sources'
import type { DataMosaicEmits, DataMosaicField, DataMosaicHandle, DataMosaicProps, DataMosaicSampling, DataMosaicSource } from './types'
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { createFrameLoop } from '../../../../utils/frame-loop'
import { useMotionActivity } from '../../../../utils/motion-activity'
import { onThemeChange } from '../../stat-card/src/theme-change'
import { createDataMosaicRuntime, dataMosaicReveal, MAX_ACCENTS, renderDataMosaicFrame, resetDataMosaicDigits } from './engine'
import { defaultRampName, parseColor, prefersDarkInk, resolveDataMosaicRamp } from './palettes'
import { createFieldSampler, createMediaSampler, createSourceSampler } from './sources'
import { DATA_MOSAIC_DEFAULT_LABELS } from './types'

defineOptions({ name: 'TxDataMosaic' })

const props = withDefaults(defineProps<DataMosaicProps>(), {
  source: 'fluid',
  src: undefined,
  media: undefined,
  field: undefined,
  palette: undefined,
  stage: 'adaptive',
  cell: 22,
  gap: 2,
  tileRadius: 2.5,
  digits: 'horizontal',
  layout: 'grid',
  shrink: 0,
  threshold: 0.04,
  accents: 0,
  split: undefined,
  intro: true,
  cycle: 0,
  speed: 1,
  animated: true,
  paused: false,
  fps: 30,
  aspectRatio: undefined,
  radius: 20,
  ariaLabel: undefined,
  labels: undefined,
})

const emit = defineEmits<DataMosaicEmits>()

/** Digit font when the host sets none. */
const SYSTEM_FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
/** How early a frame may draw, s, so a 60 Hz display holds 30 fps evenly. */
const FRAME_SLACK = 0.004

const warned = new Set<string>()

function warnOnce(kind: string, message: string): void {
  if (warned.has(kind))
    return
  warned.add(kind)
  console.warn(`[TxDataMosaic] ${message}`)
}

/** A finite number clamped to a range, or the fallback. */
function within(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.min(max, Math.max(min, n))
}

const rootRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const activity = useMotionActivity(rootRef, () => props.animated && !props.paused)
const hostDark = ref(true)
const localSplit = ref(within(props.split, 0.5, 0, 1))

const sampling = computed<DataMosaicSampling>(() => {
  if (props.media || props.src?.trim())
    return 'image'
  if (props.field)
    return 'field'
  return props.source === 'globe' || props.source === 'bloom' ? props.source : 'fluid'
})
const isDark = computed(() => props.stage === 'obsidian' || hostDark.value)
const sourceColours = computed(() => props.palette === 'source' || (props.palette === undefined && sampling.value === 'image'))
const ramp = computed(() => resolveDataMosaicRamp(props.palette, isDark.value, defaultRampName(sampling.value), (color) => {
  warnOnce('palette', `palette colour "${color}" could not be read and is skipped.`)
}))
const hasSplit = computed(() => typeof props.split === 'number')
const splitPercent = computed(() => Math.round(localSplit.value * 100))
const resolvedLabels = computed(() => ({ ...DATA_MOSAIC_DEFAULT_LABELS, ...props.labels }))
const computedAriaLabel = computed(() => props.ariaLabel ?? resolvedLabels.value.stage)

const rootStyle = computed<CSSProperties>(() => {
  const radiusValue = typeof props.radius === 'number' ? `${props.radius}px` : props.radius
  const style = { '--tx-data-mosaic-radius': radiusValue } as CSSProperties
  if (props.aspectRatio !== undefined)
    style.aspectRatio = String(props.aspectRatio)
  return style
})

const runtime = createDataMosaicRuntime()
const mediaSampler = createMediaSampler(() => {
  warnOnce('cors', 'the media refused to be read: serve it from the same origin or with CORS headers.')
})
let sampler: DataMosaicSampler | null = null
let builtIn: { name: DataMosaicSource, sampler: DataMosaicSampler } | null = null
let fieldSampler: DataMosaicSampler | null = null
let currentField: DataMosaicField | undefined
let fieldFailed = false
let mediaSource: CanvasImageSource | null = null
let mediaLive = false
let loadedImage: HTMLImageElement | null = null
let loadedUrl = ''
let imageRequest = 0
let ctx: CanvasRenderingContext2D | null = null
let mounted = false
let width = 320
let height = 240
let dpr = 1
/** Seconds the mosaic has run, which drives the reveal. */
let elapsed = 0
/** Field time: `elapsed` scaled by `speed`. */
let fieldTime = 0
/** Time owed since the last drawn frame, s. */
let pending = 0
/** Set once a full frame showed before the clock ran, so starting it never empties the stage. */
let skipIntro = false
let drawnCount = 0
let dragId: number | null = null
let resizeObserver: ResizeObserver | undefined
let stopTheme: (() => void) | undefined

const frame: DataMosaicFrame = {
  width,
  height,
  dpr,
  time: 0,
  reveal: 0,
  cell: 22,
  gap: 2,
  tileRadius: 2.5,
  digits: 'horizontal',
  layout: 'grid',
  shrink: 0,
  threshold: 0.04,
  accents: 0,
  split: -1,
  ramp: ramp.value,
  sourceColours: false,
  accentFill: 'rgb(230, 162, 60)',
  accentDarkInk: true,
  inkFill: 'rgb(48, 49, 51)',
  inkDarkInk: false,
  fontFamily: SYSTEM_FONT,
}

const frames = createFrameLoop(onFrame, { firstStep: 0, maxStep: 0.05 })

function frameInterval(): number {
  return 1 / within(props.fps, 30, 8, 60)
}

function detectHostDark(): void {
  if (typeof window === 'undefined')
    return
  let node: Element | null = rootRef.value
  while (node) {
    const attr = node.getAttribute('data-theme')
    if (attr === 'dark') {
      hostDark.value = true
      return
    }
    if (attr === 'light') {
      hostDark.value = false
      return
    }
    if (node.classList.contains('dark')) {
      hostDark.value = true
      return
    }
    if (node.classList.contains('light')) {
      hostDark.value = false
      return
    }
    node = node.parentElement
  }
  hostDark.value = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : true
}

function cssColour(packed: number): string {
  return `rgb(${(packed >> 16) & 255}, ${(packed >> 8) & 255}, ${packed & 255})`
}

/** Marker colours and the digit font, read from the host's tokens. */
function readTokens(): void {
  const root = rootRef.value
  if (!root || typeof getComputedStyle !== 'function')
    return
  const style = getComputedStyle(root)
  const pick = (fallback: number, ...names: string[]): number => {
    for (const name of names) {
      const packed = parseColor(style.getPropertyValue(name))
      if (packed >= 0)
        return packed
    }
    return fallback
  }
  const accent = pick(0xE6A23C, '--tx-data-mosaic-accent', '--tx-color-warning')
  // The host's text colour follows the host theme, which an obsidian stage ignores.
  const ink = props.stage === 'obsidian'
    ? pick(0xF5F6FA, '--tx-data-mosaic-ink')
    : pick(isDark.value ? 0xF5F6FA : 0x303133, '--tx-data-mosaic-ink', '--tx-text-color-primary')
  frame.accentFill = cssColour(accent)
  frame.accentDarkInk = prefersDarkInk(accent)
  frame.inkFill = cssColour(ink)
  frame.inkDarkInk = prefersDarkInk(ink)
  frame.fontFamily = style.fontFamily || SYSTEM_FONT
}

/** Reads `field` through the copy taken for the frame; a throw leaves the stage empty until `field` changes. */
function readField(x: number, y: number, t: number): number {
  if (!currentField || fieldFailed)
    return -1
  try {
    return currentField(x, y, t)
  }
  catch (error) {
    fieldFailed = true
    warnOnce('field', `field threw, so the mosaic is left empty: ${String(error)}`)
    return -1
  }
}

function syncSampler(): void {
  const kind = sampling.value
  if (kind === 'image') {
    const live = Boolean(props.media)
    const next = props.media ?? loadedImage
    // Only a new source is read again: setting the same one would re-read it and repeat warnings.
    if (next !== mediaSource || live !== mediaLive) {
      mediaSource = next
      mediaLive = live
      mediaSampler.setSource(next, live)
    }
    sampler = mediaSampler
  }
  else if (kind === 'field') {
    fieldSampler ??= createFieldSampler(readField)
    sampler = fieldSampler
  }
  else {
    if (builtIn?.name !== kind)
      builtIn = { name: kind, sampler: createSourceSampler(kind) }
    sampler = builtIn.sampler
  }
}

function needsImage(): boolean {
  const url = props.src?.trim() ?? ''
  return url !== '' && url !== loadedUrl
}

function loadImage(): void {
  const request = ++imageRequest
  const url = props.src?.trim() ?? ''
  if (!url || typeof Image === 'undefined') {
    loadedImage = null
    loadedUrl = ''
    refresh()
    return
  }
  const image = new Image()
  image.crossOrigin = 'anonymous'
  image.decoding = 'async'
  image.onload = () => {
    if (request !== imageRequest)
      return
    loadedImage = image
    loadedUrl = url
    refresh()
  }
  image.onerror = () => {
    if (request !== imageRequest)
      return
    loadedImage = null
    loadedUrl = ''
    warnOnce('image', `could not load "${url}"; an image from another origin also needs CORS headers.`)
    refresh()
  }
  image.src = url
}

function revealNow(): number {
  if (activity.reduced.value || !props.animated || (props.paused && elapsed === 0))
    return 1
  return dataMosaicReveal(elapsed, props.intro && !skipIntro, within(props.cycle, 0, 0, 86400))
}

function paint(): void {
  if (!mounted || !ctx || !sampler)
    return
  const reveal = revealNow()
  if (elapsed === 0 && reveal >= 1)
    skipIntro = true
  const cell = within(props.cell, 22, 8, 96)
  frame.width = width
  frame.height = height
  frame.dpr = dpr
  frame.time = fieldTime
  frame.reveal = reveal
  frame.cell = cell
  frame.gap = within(props.gap, 2, 0, cell / 3)
  frame.tileRadius = within(props.tileRadius, 2.5, 0, cell / 2)
  frame.digits = props.digits
  frame.layout = props.layout
  frame.shrink = within(props.shrink, 0, 0, 1)
  frame.threshold = within(props.threshold, 0.04, 0, 1)
  frame.accents = Math.round(within(props.accents, 0, 0, MAX_ACCENTS))
  frame.split = hasSplit.value ? localSplit.value : -1
  frame.ramp = ramp.value
  frame.sourceColours = sourceColours.value
  currentField = props.field
  drawnCount = renderDataMosaicFrame(ctx, runtime, sampler, frame)
}

/** Draw now, or on the next frame when the loop is running. */
function requestPaint(): void {
  if (!mounted)
    return
  if (frames.running())
    pending = Math.max(pending, frameInterval())
  else
    paint()
}

function refresh(): void {
  syncSampler()
  requestPaint()
}

function measure(): void {
  const root = rootRef.value
  const canvas = canvasRef.value
  if (!root || !canvas || typeof window === 'undefined')
    return
  dpr = Math.min(2, window.devicePixelRatio || 1)
  width = Math.max(80, Math.round(root.clientWidth || width))
  height = Math.max(80, Math.round(root.clientHeight || height))
  const backingW = Math.max(1, Math.round(width * dpr))
  const backingH = Math.max(1, Math.round(height * dpr))
  if (canvas.width !== backingW)
    canvas.width = backingW
  if (canvas.height !== backingH)
    canvas.height = backingH
  // Resizing clears the canvas, so draw before the browser paints rather than on the next frame.
  paint()
}

function onFrame(dt: number): boolean {
  if (!mounted || !activity.active.value)
    return false
  elapsed += dt
  fieldTime += dt * within(props.speed, 1, 0, 4)
  pending += dt
  const interval = frameInterval()
  if (pending + FRAME_SLACK >= interval) {
    pending = Math.min(pending - interval, interval)
    paint()
  }
  return true
}

function syncLoop(): void {
  if (!mounted)
    return
  if (activity.active.value) {
    if (!frames.running())
      pending = frameInterval()
    frames.start()
  }
  else {
    frames.stop()
    paint()
  }
}

function setSplit(value: number): void {
  const next = Math.round(within(value, localSplit.value, 0, 1) * 1000) / 1000
  if (next === localSplit.value)
    return
  localSplit.value = next
  emit('update:split', next)
}

function followPointer(event: PointerEvent): void {
  const rect = rootRef.value?.getBoundingClientRect()
  if (rect && rect.width > 0)
    setSplit((event.clientX - rect.left) / rect.width)
}

function onDividerPointerDown(event: PointerEvent): void {
  if (event.button !== 0)
    return
  dragId = event.pointerId
  const divider = event.currentTarget as HTMLElement
  divider.setPointerCapture?.(event.pointerId)
  followPointer(event)
}

function onDividerPointerMove(event: PointerEvent): void {
  if (event.pointerId === dragId)
    followPointer(event)
}

function onDividerPointerEnd(event: PointerEvent): void {
  if (event.pointerId !== dragId)
    return
  dragId = null
  const divider = event.currentTarget as HTMLElement
  if (divider.hasPointerCapture?.(event.pointerId))
    divider.releasePointerCapture(event.pointerId)
}

function onDividerKeydown(event: KeyboardEvent): void {
  const value = localSplit.value
  let next: number
  switch (event.key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      next = value - 0.01
      break
    case 'ArrowRight':
    case 'ArrowUp':
      next = value + 0.01
      break
    case 'PageDown':
      next = value - 0.1
      break
    case 'PageUp':
      next = value + 0.1
      break
    case 'Home':
      next = 0
      break
    case 'End':
      next = 1
      break
    default:
      return
  }
  event.preventDefault()
  setSplit(next)
}

watch(() => props.split, (value) => {
  if (typeof value === 'number')
    localSplit.value = within(value, localSplit.value, 0, 1)
})

watch(() => props.src, () => {
  if (mounted)
    loadImage()
})

watch([() => props.media, () => props.field, sampling], () => {
  fieldFailed = false
  if (mounted)
    refresh()
})

watch(() => [
  props.cell,
  props.gap,
  props.tileRadius,
  props.digits,
  props.layout,
  props.shrink,
  props.threshold,
  props.accents,
  props.cycle,
  props.intro,
  props.animated,
  props.paused,
  hasSplit.value,
  localSplit.value,
  ramp.value,
  sourceColours.value,
], requestPaint)

watch(() => props.stage, () => {
  readTokens()
  requestPaint()
}, { flush: 'post' })

watch([() => activity.active.value, () => activity.reduced.value], syncLoop, { flush: 'post' })

function setup(): void {
  const root = rootRef.value
  const canvas = canvasRef.value
  if (mounted || !root || !canvas || typeof window === 'undefined')
    return
  mounted = true
  ctx = canvas.getContext('2d')
  detectHostDark()
  readTokens()
  stopTheme = onThemeChange(() => {
    detectHostDark()
    readTokens()
    requestPaint()
  })
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(measure)
    resizeObserver.observe(root)
  }
  syncSampler()
  measure()
  if (needsImage())
    loadImage()
  // Digit sprites drawn before a web font arrives would keep the fallback face.
  document.fonts?.ready.then(() => {
    if (!mounted)
      return
    resetDataMosaicDigits(runtime)
    requestPaint()
  }, () => {})
  syncLoop()
}

function teardown(): void {
  mounted = false
  frames.stop()
  resizeObserver?.disconnect()
  resizeObserver = undefined
  stopTheme?.()
  stopTheme = undefined
  dragId = null
  // Drops an image still loading; activating again loads it afresh.
  imageRequest++
}

onMounted(setup)
onActivated(setup)
onDeactivated(teardown)
onBeforeUnmount(teardown)

function replay(): void {
  elapsed = 0
  skipIntro = false
  pending = frameInterval()
  requestPaint()
}

function rebuild(): void {
  if (!mounted)
    return
  readTokens()
  resetDataMosaicDigits(runtime)
  // Forget the media source so it is read again.
  mediaSource = null
  syncSampler()
  if (needsImage())
    loadImage()
  measure()
}

const handle: DataMosaicHandle = {
  replay,
  rebuild,
  get count() {
    return drawnCount
  },
}

defineExpose(handle)
</script>

<template>
  <div
    ref="rootRef"
    class="tx-data-mosaic"
    :class="`tx-data-mosaic--${stage}`"
    :style="rootStyle"
    :data-source="sampling"
    :data-stage="stage"
    :data-layout="layout"
    :data-motion-active="activity.active.value"
  >
    <canvas
      ref="canvasRef"
      class="tx-data-mosaic__canvas"
      role="img"
      :aria-label="computedAriaLabel"
    />
    <div v-if="$slots.default" class="tx-data-mosaic__overlay">
      <slot />
    </div>
    <div
      v-if="hasSplit"
      class="tx-data-mosaic__divider"
      role="slider"
      tabindex="0"
      :aria-label="resolvedLabels.split"
      aria-orientation="horizontal"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="splitPercent"
      :aria-valuetext="`${splitPercent}%`"
      :style="{ left: `${localSplit * 100}%` }"
      @pointerdown="onDividerPointerDown"
      @pointermove="onDividerPointerMove"
      @pointerup="onDividerPointerEnd"
      @pointercancel="onDividerPointerEnd"
      @lostpointercapture="onDividerPointerEnd"
      @keydown="onDividerKeydown"
    />
  </div>
</template>

<style lang="scss">
.tx-data-mosaic {
  position: relative;
  display: block;
  width: 100%;
  min-height: 220px;
  overflow: hidden;
  border-radius: var(--tx-data-mosaic-radius, 20px);
  background: var(--tx-data-mosaic-bg, var(--tx-bg-color-overlay, var(--tx-bg-color, #fff)));
  box-shadow: inset 0 0 0 1px var(--tx-data-mosaic-border, var(--tx-border-color, #dcdfe6));
  color: var(--tx-text-color-primary, #303133);
  isolation: isolate;
}

.tx-data-mosaic--obsidian {
  background: var(--tx-data-mosaic-obsidian-bg, #040506);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-border-color-light, #e4e7ed) 14%, transparent);
  color: var(--tx-data-mosaic-obsidian-fg, #f5f6fa);
}

.tx-data-mosaic__canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
}

.tx-data-mosaic__overlay {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: inherit;
  box-sizing: border-box;
}

.tx-data-mosaic__divider {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 2;
  width: 24px;
  margin-left: -12px;
  cursor: ew-resize;
  touch-action: none;
  user-select: none;
  outline: none;

  &::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 11px;
    width: 2px;
    background: var(--tx-data-mosaic-divider, #fff);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--tx-data-mosaic-divider-ring, #000) 16%, transparent);
  }

  &::after {
    content: '';
    position: absolute;
    top: 50%;
    left: 8px;
    width: 8px;
    height: 36px;
    margin-top: -18px;
    border-radius: 4px;
    background: var(--tx-data-mosaic-divider, #fff);
    box-shadow: 1px 2px 6px color-mix(in srgb, var(--tx-data-mosaic-divider-ring, #000) 32%, transparent);
  }

  &:focus-visible::after {
    box-shadow:
      0 0 0 2px var(--tx-color-primary, #409eff),
      1px 2px 6px color-mix(in srgb, var(--tx-data-mosaic-divider-ring, #000) 32%, transparent);
  }
}
</style>
