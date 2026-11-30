<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { NeonCue } from './engine'
import type { NeonTextEmits, NeonTextExpose, NeonTextProps } from './types'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createFrameLoop } from '../../../../utils/frame-loop'
import { useMotionActivity } from '../../../../utils/motion-activity'
import {
  approach,
  createRng,
  faultCue,
  faultyTubes,
  hashText,
  ignitionPlan,
  proximity,
  shutdownCue,
  signWords,
} from './engine'

defineOptions({ name: 'TxNeonText' })

const props = withDefaults(defineProps<NeonTextProps>(), {
  powered: true,
  ignition: 'stutter',
  flicker: 'hum',
  glow: 0.45,
  interactive: true,
  reach: 2.5,
  backlight: true,
  theme: 'auto',
  tag: 'span',
})

const emit = defineEmits<NeonTextEmits>()

const rootRef = ref<HTMLElement>()
const { present, reduced } = useMotionActivity(rootRef)

const words = computed(() => signWords(props.text))
const seed = computed(() => props.seed ?? hashText(props.text))
const glow = computed(() => Math.min(1, Math.max(0, Number.isFinite(props.glow) ? props.glow : 0.45)))

// What the stylesheet shows at rest. An instant sign renders lit from the server; the others wait
// in the dark until they are on screen and strike there.
const lit = ref(props.powered && props.ignition === 'instant')
// A switch is playing: its animations, not the stylesheet, hold the tubes' opacity.
const switching = ref(false)
// The power state the sign last switched toward, so a toggle mid-switch turns it round.
let driven = lit.value
let generation = 0
let running: Animation[] = []
let fault: Animation | undefined

const classes = computed(() => [
  `tx-neon-text--${props.theme}`,
  {
    'is-lit': lit.value,
    'is-hum': props.flicker !== 'none' && lit.value && !switching.value && present.value,
  },
])

const styles = computed<CSSProperties>(() => {
  const vars: Record<string, string> = { '--tx-neon-glow': String(glow.value) }
  if (props.color)
    vars['--tx-neon-tube'] = props.color
  return vars as CSSProperties
})

function lights(): HTMLElement[] {
  return Array.from(rootRef.value?.querySelectorAll<HTMLElement>('.tx-neon-text__light') ?? [])
}

function halos(): HTMLElement[] {
  return Array.from(rootRef.value?.querySelectorAll<HTMLElement>('.tx-neon-text__halo') ?? [])
}

function wallLight(): HTMLElement | null {
  return rootRef.value?.querySelector<HTMLElement>('.tx-neon-text__backlight') ?? null
}

function level(el: HTMLElement | null): number {
  if (!el)
    return 0
  const value = Number.parseFloat(getComputedStyle(el).opacity)
  return Number.isFinite(value) ? value : 0
}

function frames(cue: NeonCue): Keyframe[] {
  return cue.keyframes.map(({ offset, opacity }) => ({ offset, opacity }))
}

function play(el: HTMLElement, cue: NeonCue): Animation {
  return el.animate(frames(cue), { delay: cue.delay, duration: cue.duration, fill: 'both', easing: 'linear' })
}

function announce(on: boolean): void {
  if (on)
    emit('ignited')
  else
    emit('extinguished')
}

function cancelRunning(): void {
  for (const animation of running)
    animation.cancel()
  running = []
  fault?.cancel()
  fault = undefined
}

/** Ends any switch and shows `on` at rest, at once. */
function settle(on: boolean, tell: boolean): void {
  generation++
  cancelRunning()
  driven = on
  lit.value = on
  switching.value = false
  if (tell)
    announce(on)
}

async function switchTo(on: boolean, fromDark = false): Promise<void> {
  const root = rootRef.value
  const tubes = lights()
  if (
    !root
    || props.ignition === 'instant'
    || reduced.value
    || typeof root.animate !== 'function'
  ) {
    settle(on, true)
    return
  }

  const gen = ++generation
  driven = on
  // Read before cancelling: a switch turned round mid-way carries on from where its tubes are.
  const levels = tubes.map(el => (fromDark ? 0 : level(el)))
  const wall = wallLight()
  const wallLevel = fromDark ? 0 : level(wall)
  cancelRunning()
  switching.value = true

  if (on) {
    const plan = ignitionPlan(tubes.length, seed.value, props.ignition === 'fade' ? 'fade' : 'stutter', levels, wallLevel)
    running = tubes.map((el, i) => play(el, plan.glyphs[i] ?? shutdownCue(0)))
    if (wall)
      running.push(play(wall, plan.backlight))
  }
  else {
    running = tubes.map((el, i) => play(el, shutdownCue(levels[i] ?? 0)))
    if (wall)
      running.push(play(wall, shutdownCue(wallLevel)))
  }

  try {
    await Promise.all(running.map(animation => animation.finished))
  }
  catch {
    // Cancelled: whatever cancelled it has taken over.
    return
  }
  if (gen !== generation)
    return
  lit.value = on
  switching.value = false
  // The finished animations hold their last frame until the class that matches it has rendered.
  await nextTick()
  if (gen !== generation)
    return
  cancelRunning()
  announce(on)
}

watch([() => props.powered, present], ([on, here]) => {
  if (on === driven)
    return
  if (here)
    void switchTo(on)
  else if (!on)
    settle(false, true)
  // Switched on off screen: it strikes once it is seen.
}, { flush: 'post' })

watch(() => props.text, async () => {
  if (switching.value)
    settle(driven, true)
  await nextTick()
  forgetPointerLight()
  dirty = true
  scheduleFault()
})

function replay(): void {
  if (!props.powered)
    return
  if (!present.value) {
    // Unseen: go dark, and the watcher strikes it again once it is seen.
    settle(false, false)
    return
  }
  void switchTo(true, true)
}

// ---- faulty tubes ------------------------------------------------------------------------------

let faultTimer: ReturnType<typeof setTimeout> | undefined
let faultRng = createRng(seed.value + 1)

const faulting = computed(() => props.flicker === 'faulty' && lit.value && !switching.value && present.value && !reduced.value)

function scheduleFault(): void {
  clearTimeout(faultTimer)
  faultTimer = undefined
  if (!faulting.value) {
    // A dropout under way stops with the fault: the tube is back at rest at once.
    fault?.cancel()
    fault = undefined
    return
  }
  faultTimer = setTimeout(() => {
    faultTimer = undefined
    const tubes = lights()
    const candidates = faultyTubes(tubes.length, seed.value, props.faultyGlyphs)
    const el = tubes[candidates[Math.floor(faultRng() * candidates.length)] ?? -1]
    if (faulting.value && el && typeof el.animate === 'function' && !fault) {
      const cue = faultCue(faultRng)
      const animation = el.animate(frames(cue), { duration: cue.duration, easing: 'linear' })
      fault = animation
      animation.finished.then(() => {
        if (fault === animation)
          fault = undefined
      }, () => {})
    }
    scheduleFault()
  }, 2500 + faultRng() * 5500)
}

watch(seed, (value) => {
  faultRng = createRng(value + 1)
})
// `faultyGlyphs` is read when a fault fires, not watched: an inline array is a new one on every
// parent render, and rescheduling on each would keep a fault from ever firing.
watch(faulting, scheduleFault)

// ---- pointer light -----------------------------------------------------------------------------

let pointer: { x: number, y: number } | null = null
let centres: { x: number, y: number }[] = []
let haloEls: HTMLElement[] = []
let near: number[] = []
let written: string[] = []
let radius = 0
let dirty = true
let resizeObserver: ResizeObserver | undefined

/** Glyph centres relative to the root, which only a reflow moves; scrolling moves them together. */
function measure(root: HTMLElement): void {
  const box = root.getBoundingClientRect()
  centres = Array.from(root.querySelectorAll<HTMLElement>('.tx-neon-text__glyph'), (glyph) => {
    const rect = glyph.getBoundingClientRect()
    return { x: rect.left + rect.width / 2 - box.left, y: rect.top + rect.height / 2 - box.top }
  })
  haloEls = halos()
  radius = Math.max(0, props.reach) * (Number.parseFloat(getComputedStyle(root).fontSize) || 16)
  dirty = false
}

const loop = createFrameLoop((dt) => {
  const root = rootRef.value
  if (!root)
    return false
  if (dirty)
    measure(root)
  const box = root.getBoundingClientRect()
  let moving = false
  haloEls.forEach((el, i) => {
    const centre = centres[i]
    const target = pointer && centre
      ? proximity(Math.hypot(pointer.x - box.left - centre.x, pointer.y - box.top - centre.y), radius)
      : 0
    const value = reduced.value ? target : approach(near[i] ?? 0, target, dt)
    near[i] = value
    if (value !== target)
      moving = true
    const opacity = value > 0 ? (glow.value + (1 - glow.value) * value).toFixed(3) : ''
    if (written[i] !== opacity) {
      el.style.opacity = opacity
      written[i] = opacity
    }
  })
  return moving
})

function onPointerMove(event: PointerEvent): void {
  if (event.pointerType === 'touch')
    return
  pointer = { x: event.clientX, y: event.clientY }
  loop.start()
}

function onPointerOut(event: PointerEvent): void {
  if (event.relatedTarget)
    return
  pointer = null
  loop.start()
}

function onBlur(): void {
  pointer = null
  loop.start()
}

function onScroll(): void {
  if (pointer)
    loop.start()
}

function forgetPointerLight(): void {
  loop.stop()
  for (const el of halos())
    el.style.opacity = ''
  near = []
  written = []
}

function unlisten(): void {
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerout', onPointerOut)
  window.removeEventListener('blur', onBlur)
  window.removeEventListener('scroll', onScroll, true)
}

const tracking = computed(() => props.interactive && props.powered && present.value)

watch(tracking, (on) => {
  unlisten()
  pointer = null
  dirty = true
  forgetPointerLight()
  if (!on)
    return
  window.addEventListener('pointermove', onPointerMove, { passive: true })
  window.addEventListener('pointerout', onPointerOut, { passive: true })
  window.addEventListener('blur', onBlur)
  window.addEventListener('scroll', onScroll, { capture: true, passive: true })
}, { flush: 'post' })

// Re-light the tubes the pointer is near at the new strength or reach.
watch([glow, () => props.reach], () => {
  dirty = true
  written = []
  loop.start()
})

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined' && rootRef.value) {
    resizeObserver = new ResizeObserver(() => {
      dirty = true
    })
    resizeObserver.observe(rootRef.value)
  }
  document.fonts?.ready.then(() => {
    dirty = true
  }, () => {})
})

onBeforeUnmount(() => {
  generation++
  cancelRunning()
  clearTimeout(faultTimer)
  resizeObserver?.disconnect()
  unlisten()
  loop.stop()
})

defineExpose<NeonTextExpose>({ replay })
</script>

<template>
  <component :is="tag" ref="rootRef" class="tx-neon-text" :class="classes" :style="styles">
    <span class="tx-neon-text__label">{{ ariaLabel ?? text }}</span>
    <span class="tx-neon-text__sign" aria-hidden="true">
      <span v-if="backlight" class="tx-neon-text__backlight" />
      <template v-for="(word, w) in words" :key="w">
        <span class="tx-neon-text__word">
          <span
            v-for="glyph in word.glyphs"
            :key="glyph.index"
            class="tx-neon-text__glyph"
            :style="{ '--tx-neon-i': glyph.index }"
          >
            <span class="tx-neon-text__glass">{{ glyph.char }}</span>
            <span class="tx-neon-text__light">
              <span class="tx-neon-text__halo">{{ glyph.char }}</span>
              <span class="tx-neon-text__tube">{{ glyph.char }}</span>
            </span>
          </span>
        </span>{{ word.ws }}
      </template>
    </span>
  </component>
</template>

<style lang="scss">
@use '../../../style/mixins.scss' as *;

// The tube colour, and what it lights. On a light wall the tube stays coloured and its halo
// stays faint; on a dark one the core burns near white and the halo carries the colour.
.tx-neon-text {
  --tx-neon-color: var(--tx-neon-tube, var(--tx-color-primary, #409eff));
  --tx-neon-core: var(--tx-neon-color);
  --tx-neon-glass: color-mix(in srgb, var(--tx-neon-color) 30%, var(--tx-border-color, #dcdfe6));
  --tx-neon-halo: 55%;
  --tx-neon-spill: 14%;

  position: relative;
  display: inline-block;
  max-width: 100%;
  isolation: isolate;
  white-space: pre-line;
}

.tx-neon-text--dark,
:is([data-theme='dark'], .dark) .tx-neon-text--auto {
  --tx-neon-core: color-mix(in srgb, var(--tx-neon-color) 22%, var(--tx-color-white, #fff));
  --tx-neon-glass: color-mix(in srgb, var(--tx-neon-color) 26%, transparent);
  --tx-neon-halo: 100%;
  --tx-neon-spill: 30%;
}

.tx-neon-text__label {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
  user-select: none;
}

.tx-neon-text__word {
  white-space: nowrap;
}

.tx-neon-text__glyph {
  position: relative;
  display: inline-block;
  white-space: pre;
}

.tx-neon-text__glass {
  color: var(--tx-neon-glass);
}

.tx-neon-text__light,
.tx-neon-text__halo,
.tx-neon-text__tube {
  position: absolute;
  inset: 0;
  pointer-events: none;
  user-select: none;
}

.tx-neon-text__light,
.tx-neon-text__backlight {
  opacity: 0;
}

.tx-neon-text.is-lit .tx-neon-text__light,
.tx-neon-text.is-lit .tx-neon-text__backlight {
  opacity: 1;
}

.tx-neon-text__halo {
  color: transparent;
  opacity: var(--tx-neon-glow, 0.45);
  text-shadow:
    0 0 0.3em color-mix(in srgb, var(--tx-neon-color) var(--tx-neon-halo), transparent),
    0 0 0.75em color-mix(in srgb, var(--tx-neon-color) calc(var(--tx-neon-halo) * 0.7), transparent),
    0 0 1.5em color-mix(in srgb, var(--tx-neon-color) calc(var(--tx-neon-halo) * 0.45), transparent);
}

.tx-neon-text__tube {
  color: var(--tx-neon-core);
  text-shadow:
    0 0 0.03em var(--tx-neon-core),
    0 0 0.08em var(--tx-neon-color),
    0 0 0.18em color-mix(in srgb, var(--tx-neon-color) 70%, transparent);
}

.tx-neon-text__backlight {
  position: absolute;
  inset: -0.5em -0.8em;
  z-index: -1;
  pointer-events: none;
  background: radial-gradient(closest-side, color-mix(in srgb, var(--tx-neon-color) var(--tx-neon-spill), transparent), transparent);
}

// Decoration only: high contrast keeps the lit letters and drops the light around them.
.tx-neon-text__halo,
.tx-neon-text__backlight {
  @include tx-when-high-contrast {
    display: none;
  }
}

.tx-neon-text__tube {
  @include tx-when-high-contrast {
    text-shadow: none;
  }
}

@media (prefers-reduced-motion: no-preference) {
  // Out of phase tube to tube, so the sign shimmers rather than pulses.
  .tx-neon-text.is-hum .tx-neon-text__light {
    animation: tx-neon-text-hum 3.2s ease-in-out infinite;
    animation-delay: calc(var(--tx-neon-i, 0) * -0.53s);
  }

  @keyframes tx-neon-text-hum {
    0%,
    100% {
      opacity: 1;
    }
    23% {
      opacity: 0.93;
    }
    41% {
      opacity: 0.99;
    }
    58% {
      opacity: 0.9;
    }
    77% {
      opacity: 0.97;
    }
  }
}
</style>
