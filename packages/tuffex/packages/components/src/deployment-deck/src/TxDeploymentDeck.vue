<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { DeploymentDeckProps, DeploymentDeckSelectPayload, DeploymentDeckStage, DeploymentDeckTone } from './types'
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { formatStageDuration, renderDeploymentMatrix, resolveStageTone } from './matrix'

defineOptions({
  name: 'TxDeploymentDeck',
})

const props = withDefaults(defineProps<DeploymentDeckProps>(), {
  stages: () => [],
  activeIndex: undefined,
  maxVisibleStack: 4,
  stackOffset: 34,
  matrixRows: 8,
  matrixHeight: 62,
  showMatrix: true,
  interactive: true,
  theme: 'auto',
  paused: false,
  ariaLabel: 'Deployment stages',
})

const emit = defineEmits<{
  (e: 'update:activeIndex', index: number): void
  (e: 'select', payload: DeploymentDeckSelectPayload): void
}>()

const rootEl = ref<HTMLElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)
const inspectedIndex = ref<number | null>(null)

function setCanvasRef(el: unknown): void {
  canvasEl.value = el instanceof HTMLCanvasElement ? el : null
}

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
const isDarkSurface = ref(true)

const autoIndex = computed(() => {
  const list = props.stages
  if (!list.length)
    return 0
  const runningIdx = list.findIndex(s => s.status === 'running')
  if (runningIdx !== -1)
    return runningIdx
  const errorIdx = list.findIndex(s => s.status === 'error')
  if (errorIdx !== -1)
    return errorIdx
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]?.status === 'success')
      return i
  }
  return 0
})

const resolvedActiveIndex = computed(() => {
  const count = props.stages.length
  if (!count)
    return 0
  if (props.activeIndex !== undefined)
    return Math.max(0, Math.min(count - 1, props.activeIndex))
  if (inspectedIndex.value !== null)
    return Math.max(0, Math.min(count - 1, inspectedIndex.value))
  return autoIndex.value
})

watch(() => props.stages.length, (len) => {
  if (inspectedIndex.value !== null && inspectedIndex.value >= len)
    inspectedIndex.value = null
})

watch(autoIndex, () => {
  // When a live deployment advances automatically, snap back to following unless controlled.
  if (props.activeIndex === undefined)
    inspectedIndex.value = null
})

interface DeckCardItem {
  stage: DeploymentDeckStage
  index: number
  depth: number
  isFront: boolean
  tone: DeploymentDeckTone
  durationText: string
}

const visibleCards = computed<DeckCardItem[]>(() => {
  const list = props.stages
  if (!list.length)
    return []
  const frontIdx = resolvedActiveIndex.value
  const stackCap = Math.max(0, Math.min(8, Math.round(props.maxVisibleStack)))
  const startIdx = Math.max(0, frontIdx - stackCap)
  const items: DeckCardItem[] = []
  for (let i = startIdx; i <= frontIdx; i++) {
    const stage = list[i]
    if (!stage)
      continue
    items.push({
      stage,
      index: i,
      depth: frontIdx - i,
      isFront: i === frontIdx,
      tone: resolveStageTone(stage.status, stage.tone),
      durationText: formatStageDuration(stage.duration),
    })
  }
  return items
})

const frontCard = computed<DeckCardItem | null>(() => {
  const cards = visibleCards.value
  return cards.length ? cards[cards.length - 1] ?? null : null
})

const stackCount = computed(() => Math.max(0, visibleCards.value.length - 1))

const deckPaddingTop = computed(() => `${stackCount.value * Math.max(18, props.stackOffset)}px`)

const liveAnnouncement = computed(() => {
  const active = frontCard.value
  if (!active)
    return ''
  return `${active.stage.title}: ${active.stage.status}${active.stage.log ? ` — ${active.stage.log}` : ''}`
})

function cardStyle(item: DeckCardItem): CSSProperties {
  const step = Math.max(18, props.stackOffset)
  const depth = item.depth
  const scale = Math.max(0.84, 1 - depth * 0.042)
  const translateY = item.isFront ? 0 : Math.max(0, stackCount.value - depth) * step
  const opacity = item.isFront ? 1 : Math.max(0.56, 1 - depth * 0.12)
  return {
    '--tx-dd-depth': String(depth),
    '--tx-dd-y': `${translateY}px`,
    '--tx-dd-scale': String(scale),
    '--tx-dd-opacity': String(opacity),
    'zIndex': String(20 - depth),
  } as CSSProperties
}

function onSelectCard(item: DeckCardItem): void {
  if (!props.interactive)
    return
  if (props.activeIndex === undefined) {
    inspectedIndex.value = item.index === autoIndex.value ? null : item.index
  }
  emit('update:activeIndex', item.index)
  emit('select', { stage: item.stage, index: item.index })
}

function detectDarkSurface(): boolean {
  if (props.theme === 'dark')
    return true
  if (props.theme === 'light')
    return false
  if (typeof document === 'undefined')
    return true
  const root = document.documentElement
  if (root.classList.contains('dark') || root.getAttribute('data-theme') === 'dark')
    return true
  if (root.classList.contains('light') || root.getAttribute('data-theme') === 'light')
    return false
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
}

const isAnimationPaused = computed(() =>
  props.paused
  || !props.showMatrix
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

function drawFrame(timeSec: number): void {
  const canvas = canvasEl.value
  const active = frontCard.value
  if (!canvas || !active)
    return
  const ctx = canvas.getContext('2d')
  if (!ctx)
    return

  const rect = canvas.getBoundingClientRect()
  const cssW = Math.max(1, Math.round(rect.width || canvas.clientWidth || 320))
  const cssH = Math.max(1, Math.round(rect.height || props.matrixHeight))
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1
  const targetW = Math.round(cssW * dpr)
  const targetH = Math.round(cssH * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  renderDeploymentMatrix(ctx, cssW, cssH, {
    status: active.stage.status,
    tone: active.tone,
    accent: active.stage.accent,
    progress: active.stage.progress,
    rows: props.matrixRows,
    timeSec,
    isDark: isDarkSurface.value,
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

function shouldRunLoop(): boolean {
  const active = frontCard.value
  if (!active || isAnimationPaused.value)
    return false
  return active.stage.status === 'running' || active.stage.status === 'error'
}

function loop(ts: number): void {
  rafId = 0
  if (!shouldRunLoop())
    return
  if (lastTs === 0 || ts - lastTs >= FRAME_INTERVAL_MS) {
    const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0
    lastTs = ts
    elapsedSec += dt
    drawFrame(elapsedSec)
  }
  rafId = requestAnimationFrame(loop)
}

function syncAnimation(): void {
  if (shouldRunLoop() && typeof requestAnimationFrame !== 'undefined') {
    if (!rafId) {
      lastTs = 0
      rafId = requestAnimationFrame(loop)
    }
  }
  else {
    stopLoop()
    drawFrame(elapsedSec)
  }
}

watch(canvasEl, (nextCanvas, _prev, onCleanup) => {
  if (!nextCanvas)
    return
  drawFrame(elapsedSec)
  if (typeof ResizeObserver === 'undefined')
    return
  const ro = new ResizeObserver(() => drawFrame(elapsedSec))
  ro.observe(nextCanvas)
  onCleanup(() => ro.disconnect())
})

watch(
  [frontCard, () => props.matrixRows, () => props.matrixHeight, () => props.showMatrix, () => props.theme, isAnimationPaused],
  () => {
    isDarkSurface.value = detectDarkSurface()
    syncAnimation()
  },
  { deep: true },
)

const cleanups: Array<() => void> = []

onActivated(() => {
  isActivated.value = true
  syncAnimation()
})

onDeactivated(() => {
  isActivated.value = false
  stopLoop()
})

onMounted(() => {
  isDarkSurface.value = detectDarkSurface()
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
    const onScheme = () => {
      isDarkSurface.value = detectDarkSurface()
      drawFrame(elapsedSec)
    }
    darkMq.addEventListener?.('change', onScheme)
    cleanups.push(() => darkMq.removeEventListener?.('change', onScheme))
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
      isDarkSurface.value = detectDarkSurface()
      drawFrame(elapsedSec)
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

  if (typeof ResizeObserver !== 'undefined' && canvasEl.value) {
    const ro = new ResizeObserver(() => drawFrame(elapsedSec))
    ro.observe(canvasEl.value)
    cleanups.push(() => ro.disconnect())
  }

  drawFrame(elapsedSec)
  syncAnimation()
})

onBeforeUnmount(() => {
  stopLoop()
  while (cleanups.length > 0) cleanups.pop()?.()
})
</script>

<template>
  <section
    ref="rootEl"
    class="tx-deployment-deck"
    :class="[`is-theme-${theme}`, { 'is-paused': isAnimationPaused }]"
    :aria-label="ariaLabel"
    :style="{ '--tx-dd-stack-pad': deckPaddingTop }"
  >
    <span class="tx-deployment-deck__sr" role="status" aria-live="polite">
      {{ liveAnnouncement }}
    </span>

    <div class="tx-deployment-deck__stage">
      <article
        v-for="item in visibleCards"
        :key="item.stage.id"
        class="tx-deployment-deck__card"
        :class="[
          item.isFront ? 'is-front' : 'is-stacked',
          `is-status-${item.stage.status}`,
          `is-tone-${item.tone}`,
        ]"
        :data-stage-id="item.stage.id"
        :data-stage-status="item.stage.status"
        :style="cardStyle(item)"
      >
        <button
          v-if="!item.isFront && interactive"
          type="button"
          class="tx-deployment-deck__header tx-deployment-deck__header--btn"
          :aria-label="`${item.stage.title} (${item.stage.status})`"
          @click="onSelectCard(item)"
        >
          <span class="tx-deployment-deck__title-group">
            <span class="tx-deployment-deck__dot" aria-hidden="true" />
            <span class="tx-deployment-deck__title">{{ item.stage.title }}</span>
          </span>
          <span v-if="item.durationText" class="tx-deployment-deck__duration">{{ item.durationText }}</span>
        </button>

        <div v-else class="tx-deployment-deck__header">
          <span class="tx-deployment-deck__title-group">
            <span
              class="tx-deployment-deck__indicator"
              :class="`is-${item.stage.status}`"
              aria-hidden="true"
            />
            <span class="tx-deployment-deck__title">{{ item.stage.title }}</span>
          </span>
          <span class="tx-deployment-deck__meta">
            <span v-if="item.durationText" class="tx-deployment-deck__duration">{{ item.durationText }}</span>
            <slot name="badge" :stage="item.stage" :index="item.index" />
          </span>
        </div>

        <template v-if="item.isFront">
          <div
            v-if="showMatrix"
            class="tx-deployment-deck__matrix-shell"
            :style="{ height: `${matrixHeight}px` }"
          >
            <canvas
              :ref="setCanvasRef"
              class="tx-deployment-deck__matrix"
              aria-hidden="true"
            />
          </div>

          <div v-if="item.stage.log || item.stage.timestamp || $slots.footer" class="tx-deployment-deck__footer">
            <slot name="footer" :stage="item.stage" :index="item.index">
              <span v-if="item.stage.timestamp" class="tx-deployment-deck__ts">{{ item.stage.timestamp }}</span>
              <span v-if="item.stage.log" class="tx-deployment-deck__log">{{ item.stage.log }}</span>
            </slot>
          </div>
        </template>
      </article>
    </div>

    <div v-if="$slots.actions" class="tx-deployment-deck__actions">
      <slot name="actions" :active-stage="frontCard?.stage ?? null" :active-index="resolvedActiveIndex" />
    </div>
  </section>
</template>

<style lang="scss" scoped>
.tx-deployment-deck {
  --tx-dd-radius: 14px;
  --tx-dd-bg: var(--tx-bg-color-overlay, #141416);
  --tx-dd-surface: var(--tx-fill-color-darker, #1c1d21);
  --tx-dd-ring: var(--tx-border-color, rgba(255, 255, 255, 0.1));
  --tx-dd-ink: var(--tx-text-color-primary, #f4f4f5);
  --tx-dd-muted: var(--tx-text-color-secondary, #a1a1aa);
  --tx-dd-accent: var(--tx-color-primary, #409eff);
  position: relative;
  width: 100%;
  font-size: 13px;
  color: var(--tx-dd-ink);
}

.tx-deployment-deck.is-theme-light {
  --tx-dd-bg: var(--tx-bg-color, #ffffff);
  --tx-dd-surface: var(--tx-fill-color-light, #f5f7fa);
  --tx-dd-ring: var(--tx-border-color-light, #e4e7ed);
  --tx-dd-ink: var(--tx-text-color-primary, #303133);
  --tx-dd-muted: var(--tx-text-color-regular, #606266);
}

.tx-deployment-deck__sr {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.tx-deployment-deck__stage {
  position: relative;
  padding-top: var(--tx-dd-stack-pad, 0px);
  transition: padding-top 320ms cubic-bezier(0.22, 1, 0.36, 1);

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
}

.tx-deployment-deck__card {
  border-radius: var(--tx-dd-radius);
  background: var(--tx-dd-bg);
  box-shadow:
    inset 0 0 0 1px var(--tx-dd-ring),
    6px 12px 28px -12px var(--tx-box-shadow-color, rgba(0, 0, 0, 0.32));
  transform-origin: center top;
  transition:
    transform 340ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 260ms ease;

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }

  &.is-tone-info {
    --tx-dd-accent: var(--tx-color-primary, #409eff);
  }
  &.is-tone-primary {
    --tx-dd-accent: var(--tx-color-primary, #409eff);
  }
  &.is-tone-warning {
    --tx-dd-accent: var(--tx-color-warning, #e6a23c);
  }
  &.is-tone-success {
    --tx-dd-accent: var(--tx-color-success, #67c23a);
  }
  &.is-tone-danger {
    --tx-dd-accent: var(--tx-color-danger, #f56c6c);
  }
  &.is-tone-neutral {
    --tx-dd-accent: var(--tx-text-color-secondary, #909399);
  }
}

.tx-deployment-deck__card.is-stacked {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  min-height: 74px;
  opacity: var(--tx-dd-opacity, 0.78);
  transform: translate3d(0, var(--tx-dd-y, 0px), 0) scale(var(--tx-dd-scale, 0.96));
  overflow: hidden;
}

.tx-deployment-deck__card.is-front {
  position: relative;
  padding: 10px 12px 12px;
  transform: translate3d(0, 0, 0) scale(1);
}

.tx-deployment-deck__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 26px;
}

.tx-deployment-deck__header--btn {
  width: 100%;
  padding: 8px 12px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  border-radius: var(--tx-dd-radius);

  &:hover {
    background: var(--tx-fill-color-light, rgba(255, 255, 255, 0.04));
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary, #409eff);
    outline-offset: -2px;
  }
}

.tx-deployment-deck__title-group {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.tx-deployment-deck__title {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tx-deployment-deck__meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.tx-deployment-deck__duration {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--tx-dd-muted);
}

.tx-deployment-deck__dot,
.tx-deployment-deck__indicator {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--tx-dd-accent);
}

.tx-deployment-deck__indicator.is-running {
  background: transparent;
  box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--tx-dd-accent) 28%, transparent);
  border-top: 1.5px solid var(--tx-dd-accent);
  width: 11px;
  height: 11px;

  @media (prefers-reduced-motion: no-preference) {
    animation: tx-dd-spin 850ms linear infinite;
  }
}

.tx-deployment-deck__matrix-shell {
  margin-top: 8px;
  border-radius: calc(var(--tx-dd-radius) - 6px);
  background: var(--tx-dd-surface);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-dd-ring) 80%, transparent);
  overflow: hidden;
}

.tx-deployment-deck__matrix {
  display: block;
  width: 100%;
  height: 100%;
}

.tx-deployment-deck__footer {
  margin-top: 8px;
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  font-family: var(--tx-font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--tx-dd-muted);
}

.tx-deployment-deck__ts {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  opacity: 0.72;
}

.tx-deployment-deck__log {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--tx-text-color-regular, #a1a1aa);
}

.tx-deployment-deck__actions {
  margin-top: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
}

@keyframes tx-dd-spin {
  to {
    rotate: 360deg;
  }
}
</style>
