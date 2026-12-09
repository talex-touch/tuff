<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { GlowTextProps } from './types'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

defineOptions({ name: 'TxGlowText' })

const props = withDefaults(defineProps<GlowTextProps>(), {
  tag: 'span',
  active: true,
  durationMs: 2000,
  delayMs: 0,
  angle: 20,
  bandSize: 38,
  color: 'rgba(255, 255, 255, 0.9)',
  opacity: 0.75,
  mode: 'adaptive',
  radius: 10,
  repeat: true,
})

const rootRef = ref<HTMLElement>()
const textMaskContent = ref('')
let textObserver: MutationObserver | null = null

function collectSlotText(node: Node): string {
  if (node.nodeType === 3)
    return node.textContent ?? ''

  if (node.nodeType !== 1)
    return ''

  const element = node as HTMLElement
  if (
    element.classList.contains('tx-glow-text__clip-shine')
    || element.classList.contains('tx-glow-text__shine')
  ) {
    return ''
  }

  return Array.from(element.childNodes).map(collectSlotText).join('')
}

function syncTextMaskContent() {
  const el = rootRef.value
  if (!el)
    return

  const text = Array.from(el.childNodes).map(collectSlotText).join('').trim()
  textMaskContent.value = text
}

function disconnectTextObserver() {
  if (!textObserver)
    return
  textObserver.disconnect()
  textObserver = null
}

function connectTextObserver() {
  const el = rootRef.value
  if (!el || props.mode !== 'text-clip')
    return

  disconnectTextObserver()
  syncTextMaskContent()
  textObserver = new MutationObserver(() => {
    syncTextMaskContent()
  })
  textObserver.observe(el, {
    childList: true,
    subtree: true,
    characterData: true,
  })
}

watch(
  () => props.mode,
  async (mode) => {
    if (mode !== 'text-clip') {
      disconnectTextObserver()
      textMaskContent.value = ''
      return
    }
    await nextTick()
    connectTextObserver()
  },
)

const rootClasses = computed(() => {
  return {
    'is-inactive': !props.active,
    'is-once': !props.repeat,
    'is-adaptive': props.mode === 'adaptive',
    'is-text-clip': props.mode === 'text-clip',
    'has-custom-blend': Boolean(props.blendMode),
    'has-custom-backdrop': Boolean(props.backdrop),
  }
})

const styleVars = computed<CSSProperties>(() => {
  const vars: CSSProperties = {
    '--tx-glow-duration': `${props.durationMs}ms`,
    '--tx-glow-delay': `${props.delayMs}ms`,
    '--tx-glow-angle': `${props.angle}deg`,
    '--tx-glow-band': `${props.bandSize}%`,
    '--tx-glow-color': props.color,
    '--tx-glow-opacity': String(props.opacity),
    '--tx-glow-radius': `${props.radius}px`,
  }

  if (props.blendMode)
    vars['--tx-glow-blend-mode'] = props.blendMode

  if (props.backdrop)
    vars['--tx-glow-backdrop'] = props.backdrop

  return vars
})

onMounted(() => {
  if (props.mode !== 'text-clip')
    return
  connectTextObserver()
})

onBeforeUnmount(() => {
  disconnectTextObserver()
})
</script>

<template>
  <component
    :is="tag"
    ref="rootRef"
    class="tx-glow-text"
    :class="rootClasses"
    :style="styleVars"
  >
    <slot />
    <span v-if="mode === 'text-clip' && textMaskContent" class="tx-glow-text__clip-shine" aria-hidden="true">
      {{ textMaskContent }}
    </span>
    <span class="tx-glow-text__shine" aria-hidden="true" />
  </component>
</template>

<style scoped lang="scss">
@use '@talex-touch/tuffex/mixins.scss' as *;

// Band geometry, shared by both sweep layers. `angle` tilts the band away from
// vertical, so the gradient runs across it at 90deg + angle. `angle` used to be
// the gradient's own direction: 20deg then laid the band nearly flat, thicker
// than a short element is tall, and the sweep washed the whole card instead of
// crossing it. Both layers are three element-widths wide, so a half-band of a
// sixth of the gradient line makes `bandSize` a share of the element's width.
.tx-glow-text {
  --tx-glow-band-dir: calc(90deg + var(--tx-glow-angle, 20deg));
  --tx-glow-band-half: calc(var(--tx-glow-band, 38%) / 4.2);
  --tx-glow-band-wing: calc(var(--tx-glow-band, 38%) / 7.5);
  --tx-glow-band-core: calc(var(--tx-glow-band, 38%) / 18);

  position: relative;
  display: inline-block;
  width: fit-content;
  max-width: 100%;
  border-radius: var(--tx-glow-radius, 10px);
  overflow: hidden;
  isolation: isolate;
}

.tx-glow-text.is-text-clip {
  border-radius: 0;
  overflow: visible;
}

.tx-glow-text > * {
  position: relative;
  z-index: 1;
}

.tx-glow-text.is-adaptive:not(.has-custom-blend) {
  --tx-glow-blend-mode: screen;
}

.tx-glow-text.is-text-clip .tx-glow-text__shine {
  display: none;
}

@supports (mix-blend-mode: plus-lighter) {
  .tx-glow-text.is-adaptive:not(.has-custom-blend) {
    --tx-glow-blend-mode: plus-lighter;
  }
}

@supports (backdrop-filter: blur(0)) {
  .tx-glow-text.is-adaptive:not(.has-custom-backdrop) {
    --tx-glow-backdrop: brightness(1.14) saturate(1.1);
  }
}

.tx-glow-text__shine {
  position: absolute;
  inset: 0 -100%;
  z-index: 2;
  opacity: var(--tx-glow-opacity, 0.75);
  pointer-events: none;
  mix-blend-mode: var(--tx-glow-blend-mode, screen);
  -webkit-backdrop-filter: var(--tx-glow-backdrop, none);
  backdrop-filter: var(--tx-glow-backdrop, none);

  background: linear-gradient(
    var(--tx-glow-band-dir),
    transparent calc(50% - var(--tx-glow-band-half)),
    color-mix(in srgb, var(--tx-glow-color, rgba(255, 255, 255, 0.9)) 34%, transparent) calc(50% - var(--tx-glow-band-wing)),
    var(--tx-glow-color, rgba(255, 255, 255, 0.9)) calc(50% - var(--tx-glow-band-core)),
    var(--tx-glow-color, rgba(255, 255, 255, 0.9)) calc(50% + var(--tx-glow-band-core)),
    color-mix(in srgb, var(--tx-glow-color, rgba(255, 255, 255, 0.9)) 34%, transparent) calc(50% + var(--tx-glow-band-wing)),
    transparent calc(50% + var(--tx-glow-band-half))
  );

  // The backdrop filter covers the layer's whole box, not just its painted
  // band. Unmasked, it brightened a strip three element-widths wide whose edge
  // then crossed the element as a hard vertical seam.
  -webkit-mask-image: linear-gradient(
    var(--tx-glow-band-dir),
    transparent calc(50% - var(--tx-glow-band-half)),
    #000 50%,
    transparent calc(50% + var(--tx-glow-band-half))
  );
  mask-image: linear-gradient(
    var(--tx-glow-band-dir),
    transparent calc(50% - var(--tx-glow-band-half)),
    #000 50%,
    transparent calc(50% + var(--tx-glow-band-half))
  );

  transform: translateX(-33.333%);
  animation: tx-glow-sweep var(--tx-glow-duration, 2000ms) var(--tx-glow-ease, cubic-bezier(0.4, 0, 0.2, 1)) infinite;
  animation-delay: var(--tx-glow-delay, 0ms);
  will-change: transform, opacity;
}

.tx-glow-text__clip-shine {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: block;
  overflow: visible;
  pointer-events: none;
  white-space: pre-wrap;
  color: transparent;
  font: inherit;
  line-height: inherit;
  letter-spacing: inherit;
  -webkit-text-fill-color: transparent;
  -webkit-background-clip: text;
  background-clip: text;

  background-image: linear-gradient(
    var(--tx-glow-band-dir),
    transparent calc(50% - var(--tx-glow-band-half)),
    color-mix(in srgb, var(--tx-glow-color, rgba(255, 255, 255, 0.9)) 42%, transparent) calc(50% - var(--tx-glow-band-wing)),
    var(--tx-glow-color, rgba(255, 255, 255, 0.9)) calc(50% - var(--tx-glow-band-core)),
    var(--tx-glow-color, rgba(255, 255, 255, 0.9)) calc(50% + var(--tx-glow-band-core)),
    color-mix(in srgb, var(--tx-glow-color, rgba(255, 255, 255, 0.9)) 42%, transparent) calc(50% + var(--tx-glow-band-wing)),
    transparent calc(50% + var(--tx-glow-band-half))
  );
  background-repeat: no-repeat;
  background-size: 300% 100%;
  background-position: 100% 0;
  opacity: var(--tx-glow-opacity, 0.9);
  filter: drop-shadow(0 0 6px color-mix(in srgb, var(--tx-glow-color, rgba(255, 255, 255, 0.9)) 32%, transparent));
  animation: tx-glow-text-sweep var(--tx-glow-duration, 2000ms) var(--tx-glow-ease, cubic-bezier(0.4, 0, 0.2, 1)) infinite;
  animation-delay: var(--tx-glow-delay, 0ms);
  will-change: background-position;
}

.tx-glow-text.is-once .tx-glow-text__shine {
  animation-iteration-count: 1;
  animation-fill-mode: forwards;
}

.tx-glow-text.is-once .tx-glow-text__clip-shine {
  animation-iteration-count: 1;
  animation-fill-mode: forwards;
}

.tx-glow-text.is-inactive .tx-glow-text__shine {
  display: none;
}

.tx-glow-text.is-inactive .tx-glow-text__clip-shine {
  display: none;
}

// Decoration only: high contrast drops the sweep rather than wash a band across the text.
.tx-glow-text__shine,
.tx-glow-text__clip-shine {
  @include tx-when-high-contrast {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tx-glow-text__shine {
    animation: none;
    transform: translateX(0);
    filter: none;
  }

  .tx-glow-text__clip-shine {
    animation: none;
    background-position: 50% 50%;
    filter: none;
  }
}

// The band travels at a constant speed through the first 65% and then waits
// off-stage. Holding the rest still is what separates one pass from the next;
// easing the travel instead made the band slow down before it had left.
//
// Opacity holds through the whole travel. It used to fade out from 53%, so the
// band dissolved while still over the element and never appeared to leave —
// the root is `overflow: hidden` and both endpoints are already outside it, so
// there is nothing to fade. Opacity only hides the layer during the hold.
//
// A third of the layer's width is one element width: the band starts centred
// half an element to the left of the root and ends half an element past it,
// the same path `tx-glow-text-sweep` takes across its 300% background.
@keyframes tx-glow-sweep {
  0% {
    transform: translateX(-33.333%);
    opacity: var(--tx-glow-opacity, 0.75);
  }
  78% {
    transform: translateX(33.333%);
    opacity: var(--tx-glow-opacity, 0.75);
  }
  78.01%,
  100% {
    transform: translateX(33.333%);
    opacity: 0;
  }
}

@keyframes tx-glow-text-sweep {
  0% {
    background-position: 100% 0;
  }
  78%,
  100% {
    background-position: 0 0;
  }
}
</style>
