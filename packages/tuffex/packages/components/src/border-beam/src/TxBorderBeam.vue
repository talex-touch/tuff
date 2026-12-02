<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { DitherConfig, DitherController, MoodWeights } from './dither'
import type { BorderBeamMood, BorderBeamProps } from './types'
import { computed, h, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, useId, watch, watchEffect } from 'vue'
import { registerPulseInstance } from './pulse-driver'
import { generateBeamCSS, getPulseDriverConfig, sizePresets, sizeThemePresets } from './styles'

// Vue templates reject a literal <style> tag, so the per-instance stylesheet
// is rendered through a tiny functional component instead.
const InstanceStyle = Object.assign(
  (styleProps: { css: string }) => h('style', styleProps.css),
  { props: ['css'] },
)

// Vue port of the `border-beam` React component
// (https://github.com/Jakubantalik/Libraries.dev — MIT © 2026 Jakub Antalik).
// The CSS engine (styles.ts), shared ~30fps pulse driver, and dither canvas
// engine are ported from upstream; this SFC mirrors wrapper lifecycle, mood
// easing, offscreen/environment pause, radius auto-detection, and pulse glow scaling.

defineOptions({
  name: 'TxBorderBeam',
})

const props = withDefaults(defineProps<BorderBeamProps>(), {
  size: 'md',
  look: 'glow',
  mood: undefined,
  done: false,
  success: null,
  colorVariant: 'colorful',
  theme: 'dark',
  staticColors: false,
  duration: undefined,
  active: true,
  borderRadius: undefined,
  brightness: undefined,
  saturation: undefined,
  glowSize: 1,
  hueRange: 30,
  strength: 1,
  css: undefined,
})

const emit = defineEmits<{
  /** Fired when the fade-in animation completes. */
  (e: 'activate'): void
  /** Fired when the fade-out animation completes. */
  (e: 'deactivate'): void
}>()

function resolveMoodWeights(mood: BorderBeamMood | undefined): MoodWeights {
  const name = mood && typeof mood === 'object' ? mood.mood : mood
  const raw = mood && typeof mood === 'object' && typeof mood.reaction === 'number' ? mood.reaction : 1
  const amount = Math.max(0, Math.min(1, raw))
  if (name === 'frustrated')
    return { confused: 0, frustrated: amount }
  if (name === 'confused' || name === 'lost')
    return { confused: amount, frustrated: 0 }
  return { confused: 0, frustrated: 0 }
}

// The id lands inside CSS custom property names, so it must stay
// [a-zA-Z0-9_-] only. Vue's useId is SSR-stable.
const id = `tx-beam-${useId().replace(/[^a-z0-9_-]/gi, '-')}`

const rootEl = ref<HTMLDivElement | null>(null)

const isDither = computed(() => props.look === 'dither')
const wantActive = computed(() => props.active && (isDither.value || !props.done))

const systemTheme = ref<'dark' | 'light'>('dark')
const isActive = ref(wantActive.value)
const isFading = ref(false)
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
const detectedRadius = ref<number | null>(null)
const pulseGlowScale = ref({ x: 1, y: 1 })

function readLowBatteryMotion(): boolean {
  return typeof document !== 'undefined'
    ? document.documentElement?.getAttribute('data-low-battery-motion') === '1'
    : false
}

function readReducedMotion(): boolean {
  return typeof window !== 'undefined'
    ? (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
    : false
}

function syncEnvironmentState(): void {
  isDocumentHidden.value = typeof document !== 'undefined' ? Boolean(document.hidden) : false
  if (typeof document !== 'undefined' && typeof document.hasFocus === 'function' && !document.hasFocus()) {
    isWindowFocused.value = false
  }
  isLowBatteryMotion.value = readLowBatteryMotion()
  isReducedMotion.value = readReducedMotion()
}

watch([wantActive, isActive, isFading], ([active]) => {
  if (active && !isActive.value && !isFading.value)
    isActive.value = true
  else if (!active && isActive.value && !isFading.value)
    isFading.value = true
})

watch([isDither, isFading], ([dither, fading]) => {
  if (!dither || !fading)
    return
  isActive.value = false
  isFading.value = false
  emit('deactivate')
})

/** First slot element — skips injected <style>, bloom, and dither overlay layers. */
function firstContentChild(): HTMLElement | null {
  const el = rootEl.value
  if (!el)
    return null
  for (const child of Array.from(el.children)) {
    if (
      child instanceof HTMLElement
      && child.tagName !== 'STYLE'
      && !child.hasAttribute('data-beam-bloom')
      && !child.hasAttribute('data-beam-dither')
    ) {
      return child
    }
  }
  return null
}

// Auto-detect the slot content's border radius when no explicit value is given.
function detectRadius(): void {
  if (props.borderRadius != null)
    return
  const child = firstContentChild()
  if (!child)
    return
  const raw = Number.parseFloat(getComputedStyle(child).borderTopLeftRadius)
  if (!Number.isNaN(raw) && raw > 0)
    detectedRadius.value = raw
}

// Pulse Outside glow geometry is authored in fixed pixels for a reference
// element (~350x140). Measure the actual wrapped element and scale the glow
// per-axis so the halo grows/shrinks to fit any component it's applied to.
let glowObserver: ResizeObserver | null = null

function measureGlow(): void {
  if (props.size !== 'pulse-outside') {
    pulseGlowScale.value = { x: 1, y: 1 }
    return
  }
  const child = firstContentChild()
  if (!child)
    return
  const rect = child.getBoundingClientRect()
  if (!rect.width || !rect.height)
    return
  const clamp = (value: number): number => Math.max(0.35, Math.min(4, value))
  const x = +clamp(rect.width / 350).toFixed(3)
  const y = +clamp(rect.height / 140).toFixed(3)
  if (pulseGlowScale.value.x !== x || pulseGlowScale.value.y !== y)
    pulseGlowScale.value = { x, y }
}

function syncGlowObserver(): void {
  glowObserver?.disconnect()
  glowObserver = null
  measureGlow()
  if (props.size !== 'pulse-outside' || typeof ResizeObserver === 'undefined')
    return
  const child = firstContentChild()
  if (!child)
    return
  glowObserver = new ResizeObserver(measureGlow)
  glowObserver.observe(child)
}

watch(() => props.borderRadius, detectRadius)
watch(() => props.size, syncGlowObserver)

const unmountCleanups: Array<() => void> = []

onActivated(() => {
  isActivated.value = true
  syncEnvironmentState()
})

onDeactivated(() => {
  isActivated.value = false
})

onMounted(() => {
  isDocumentHidden.value = typeof document !== 'undefined' ? Boolean(document.hidden) : false
  isWindowFocused.value =
    typeof document !== 'undefined' && typeof document.hasFocus === 'function'
      ? document.hasFocus()
      : true
  isLowBatteryMotion.value = readLowBatteryMotion()
  isReducedMotion.value = readReducedMotion()

  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    systemTheme.value = mq.matches ? 'dark' : 'light'
    const onChange = (e: MediaQueryListEvent): void => {
      systemTheme.value = e.matches ? 'dark' : 'light'
    }
    mq.addEventListener?.('change', onChange)
    unmountCleanups.push(() => mq.removeEventListener?.('change', onChange))

    const reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)')
    isReducedMotion.value = reducedMq.matches
    const onReducedChange = (e: MediaQueryListEvent): void => {
      isReducedMotion.value = e.matches
    }
    reducedMq.addEventListener?.('change', onReducedChange)
    unmountCleanups.push(() => reducedMq.removeEventListener?.('change', onReducedChange))
  }

  const onVisibilityChange = (): void => {
    isDocumentHidden.value = Boolean(document.hidden)
    if (!document.hidden) {
      if (typeof document.hasFocus === 'function' && !document.hasFocus()) {
        isWindowFocused.value = false
      }
      isLowBatteryMotion.value = readLowBatteryMotion()
    }
  }
  const onWindowFocus = (): void => {
    isWindowFocused.value = true
    isLowBatteryMotion.value = readLowBatteryMotion()
  }
  const onWindowBlur = (): void => {
    isWindowFocused.value = false
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('focus', onWindowFocus)
  window.addEventListener('blur', onWindowBlur)
  unmountCleanups.push(() => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('focus', onWindowFocus)
    window.removeEventListener('blur', onWindowBlur)
  })

  if (typeof MutationObserver !== 'undefined' && document.documentElement) {
    const lowBatteryMo = new MutationObserver(() => {
      isLowBatteryMotion.value = readLowBatteryMotion()
    })
    lowBatteryMo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-low-battery-motion'],
    })
    unmountCleanups.push(() => lowBatteryMo.disconnect())
  }

  // Pause paint-heavy animations while offscreen without changing logical active state.
  if (typeof IntersectionObserver !== 'undefined' && rootEl.value) {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) isVisible.value = entry.isIntersecting
      },
      { rootMargin: '256px' },
    )
    io.observe(rootEl.value)
    unmountCleanups.push(() => io.disconnect())
  }

  detectRadius()
  syncGlowObserver()

  if (typeof MutationObserver !== 'undefined' && rootEl.value) {
    const mo = new MutationObserver(() => {
      detectRadius()
      syncGlowObserver()
    })
    mo.observe(rootEl.value, { childList: true, subtree: false })
    unmountCleanups.push(() => mo.disconnect())
  }
})

let ditherController: DitherController | null = null

onBeforeUnmount(() => {
  while (unmountCleanups.length > 0) {
    unmountCleanups.pop()?.()
  }
  glowObserver?.disconnect()
  glowObserver = null
  ditherController?.destroy()
  ditherController = null
})

function onAnimationEnd(e: AnimationEvent): void {
  if (e.animationName.includes('fade-out')) {
    isActive.value = false
    isFading.value = false
    emit('deactivate')
  }
  else if (e.animationName.includes('fade-in')) {
    emit('activate')
  }
}

const resolvedTheme = computed<'dark' | 'light'>(() =>
  props.theme === 'auto' ? systemTheme.value : props.theme,
)
const themeConfig = computed(() => sizeThemePresets[props.size][resolvedTheme.value])
const sizeConfig = computed(() => sizePresets[props.size])
const isPulse = computed(() => props.size === 'pulse-inner' || props.size === 'pulse-outside')

const finalBorderRadius = computed(() => props.borderRadius ?? detectedRadius.value ?? sizeConfig.value.borderRadius)
const finalDuration = computed(() => props.duration ?? (props.size === 'line' ? 3.1 : isPulse.value ? 2.3 : 1.96))
const finalSaturation = computed(() => props.saturation ?? themeConfig.value.saturation)
const finalBrightness = computed(() => props.brightness ?? themeConfig.value.brightness ?? 1.3)
const finalHueRange = computed(() => (props.size === 'line' ? Math.min(props.hueRange, 13) : props.hueRange))
const finalStaticColors = computed(() => (props.colorVariant === 'mono' ? true : props.staticColors))

const cssStyles = computed(() => {
  const smLayout = props.size === 'sm' ? `:where([data-beam="${id}"]) {\n  display: inline-block;\n  max-width: 100%;\n}\n` : ''
  const base = isDither.value
    ? `${smLayout}[data-beam="${id}"] {\n  position: relative;\n  border-radius: ${finalBorderRadius.value}px;\n  isolation: isolate;\n  overflow: ${props.size === 'pulse-outside' || props.success ? 'visible' : 'hidden'};\n}`
    : generateBeamCSS({
        id,
        borderRadius: finalBorderRadius.value,
        borderWidth: sizeConfig.value.borderWidth,
        duration: finalDuration.value,
        strokeOpacity: themeConfig.value.strokeOpacity,
        innerOpacity: themeConfig.value.innerOpacity,
        bloomOpacity: themeConfig.value.bloomOpacity,
        innerShadow: themeConfig.value.innerShadow,
        size: props.size,
        colorVariant: props.colorVariant,
        staticColors: finalStaticColors.value,
        brightness: finalBrightness.value,
        saturation: finalSaturation.value,
        hueRange: finalHueRange.value,
        theme: resolvedTheme.value,
        hairlineOpacity: themeConfig.value.hairlineOpacity,
        glowSize: props.glowSize,
      })
  return props.css ? `${base}\n${props.css.split('{id}').join(id)}` : base
})

const driverConfig = computed(() =>
  isPulse.value && !isDither.value
    ? getPulseDriverConfig(props.size, resolvedTheme.value, finalDuration.value, finalHueRange.value, finalStaticColors.value, id)
    : null,
)

const isMotionPaused = computed(() =>
  !isVisible.value
  || isDocumentHidden.value
  || !isWindowFocused.value
  || !isActivated.value
  || isReducedMotion.value
  || isLowBatteryMotion.value,
)

// Drive Pulse breathing from the shared, fps-capped rAF loop (glow look).
watchEffect((onCleanup) => {
  const config = driverConfig.value
  if (!config)
    return
  if (!(isActive.value || isFading.value) || isMotionPaused.value)
    return
  const el = rootEl.value
  if (!el)
    return
  onCleanup(registerPulseInstance(el, config))
})

// Dither look lifecycle: lazy-loaded so look="glow" never pays for the canvas engine.
const ditherConfig = computed<DitherConfig>(() => ({
  size: props.size,
  theme: resolvedTheme.value,
  colorVariant: props.colorVariant,
  strength: props.strength,
  duration: props.duration,
  done: props.done,
  success: props.success ?? null,
}))
const moodWeights = computed<MoodWeights>(() => resolveMoodWeights(props.mood))
const ditherOn = computed(() => isDither.value && isActive.value && !isFading.value)

watch([ditherOn, rootEl], ([on, el], _prev, onCleanup) => {
  if (!on || !el)
    return
  let cancelled = false
  let activateTimer: ReturnType<typeof setTimeout> | undefined
  import('./dither').then(({ createDither }) => {
    if (cancelled)
      return
    ditherController = createDither(el, ditherConfig.value, moodWeights.value, isMotionPaused.value)
    activateTimer = setTimeout(() => {
      if (!cancelled)
        emit('activate')
    }, 600)
  })
  onCleanup(() => {
    cancelled = true
    if (activateTimer !== undefined)
      clearTimeout(activateTimer)
    ditherController?.destroy()
    ditherController = null
  })
}, { immediate: true })

watch(ditherConfig, (cfg) => {
  ditherController?.update(cfg)
})

watch(moodWeights, (weights) => {
  ditherController?.setMood(weights)
})

watch(isMotionPaused, (paused) => {
  ditherController?.setPaused(paused)
})

const rootStyle = computed<CSSProperties>(() => ({
  '--beam-strength': String(Math.max(0, Math.min(1, props.strength))),
  ...(props.size === 'pulse-outside'
    ? {
        '--pulse-glow-sx': String(pulseGlowScale.value.x),
        '--pulse-glow-sy': String(pulseGlowScale.value.y),
      }
    : {}),
} as CSSProperties))
</script>

<template>
  <div
    ref="rootEl"
    :data-beam="id"
    :data-look="isDither ? 'dither' : undefined"
    :data-active="isActive && !isFading ? '' : undefined"
    :data-fading="isFading ? '' : undefined"
    :data-paused="isActive && !isFading && isMotionPaused ? '' : undefined"
    :style="rootStyle"
    @animationend="onAnimationEnd"
  >
    <slot />
    <div v-if="!isDither" data-beam-bloom />
    <InstanceStyle :css="cssStyles" />
  </div>
</template>
