<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import type { SurfaceIconEmits, SurfaceIconPresetSize, SurfaceIconProps } from './types'
import { computed, onBeforeUnmount, onMounted, ref, useSlots, watch } from 'vue'
import { hasDocument, hasWindow } from '../../../../utils/env'
import { TxSurfaceLayer, useTxFxComponent } from '../../../../utils/surface-provider'
import { useLiquidTouch } from '../../../../utils/use-liquid-touch'
import { useReducedMotion } from '../../../../utils/use-reduced-motion'
import TxBadge from '../../badge/src/TxBadge.vue'
import TxIcon from '../../icon/src/TxIcon.vue'

defineOptions({
  name: 'TxSurfaceIcon',
})

const props = withDefaults(defineProps<SurfaceIconProps>(), {
  icon: null,
  name: '',
  alt: '',
  iconSize: undefined,
  colorful: false,
  empty: '',
  size: 'md',
  radius: undefined,
  tone: 'neutral',
  surface: 'refraction',
  surfaceMode: 'refraction',
  flowLight: false,
  surfaceProps: undefined,
  touch: true,
  touchProps: undefined,
  badge: undefined,
  badgeDot: false,
  badgeVariant: 'default',
  badgeColor: undefined,
  badgePlacement: 'top-right',
  badgeOffset: 0,
  label: '',
  labelPlacement: 'bottom',
  interactive: true,
  disabled: false,
  tag: undefined,
  glow: true,
  glowColor: undefined,
  ariaLabel: undefined,
})

const emit = defineEmits<SurfaceIconEmits>()
const slots: ReturnType<typeof useSlots> = useSlots()
const reducedMotion = useReducedMotion()

const PRESET_PX: Record<SurfaceIconPresetSize, number> = {
  sm: 36,
  md: 48,
  lg: 60,
}

const rootRef = ref<HTMLElement | null>(null)
const touchRef = ref<ComponentPublicInstance | HTMLElement | null>(null)
const glassSurfaceComponent = useTxFxComponent('glass-surface')
const isHovered = ref(false)
const isPressed = ref(false)
const isDarkMode = ref(false)

let activePointerId: number | null = null
let moveRafId = 0
let pendingMove: { x: number, y: number } | null = null
let cleanupDarkMode: (() => void) | undefined

const isDisabled = computed(() => Boolean(props.disabled))
const isInteractive = computed(() => Boolean(props.interactive))
const canInteract = computed(() => isInteractive.value && !isDisabled.value)
const isTouchActive = computed(() => Boolean(props.touch) && canInteract.value)

const resolvedTag = computed(() => {
  if (props.tag)
    return props.tag
  return isInteractive.value ? 'button' : 'div'
})

const isPresetSize = computed(() => typeof props.size === 'string')
const boxSizePx = computed(() => {
  if (typeof props.size === 'number' && Number.isFinite(props.size))
    return Math.max(20, Math.round(props.size))
  return PRESET_PX[props.size as SurfaceIconPresetSize] ?? PRESET_PX.md
})

const resolvedIconSize = computed(() => {
  if (typeof props.iconSize === 'number' && props.iconSize > 0)
    return props.iconSize
  return Math.max(14, Math.min(64, Math.round(boxSizePx.value * 0.5)))
})

const resolvedCssRadius = computed(() => {
  if (props.radius === undefined)
    return undefined
  if (typeof props.radius === 'number')
    return `${props.radius}px`
  return props.radius
})

const numericRadius = computed(() => {
  if (typeof props.radius === 'number' && Number.isFinite(props.radius))
    return Math.max(0, props.radius)
  if (typeof props.radius === 'string') {
    const parsed = Number.parseFloat(props.radius)
    if (Number.isFinite(parsed))
      return Math.max(0, parsed)
  }
  return Math.round(boxSizePx.value * 0.25)
})

const isCircularRadius = computed(() => {
  if (props.radius === undefined)
    return false
  if (typeof props.radius === 'number')
    return Number.isFinite(props.radius) && props.radius >= boxSizePx.value / 2
  const normalized = props.radius.trim().toLowerCase()
  if (normalized.endsWith('%')) {
    const pct = Number.parseFloat(normalized)
    return Number.isFinite(pct) && pct >= 50
  }
  const px = Number.parseFloat(normalized)
  return Number.isFinite(px) && px >= boxSizePx.value / 2
})

const hasLabel = computed(() => Boolean(props.label) || Boolean(slots.label))
const isInsideLabel = computed(() => props.labelPlacement.startsWith('inside-'))

const effectiveAriaLabel = computed(() => {
  if (props.ariaLabel)
    return props.ariaLabel
  if (isInteractive.value && !hasLabel.value && props.alt)
    return props.alt
  return undefined
})

const resolvedIconAlt = computed(() => {
  if (hasLabel.value || effectiveAriaLabel.value)
    return ''
  return props.alt
})

// Badge resolution: `badge: true` or `badgeDot` shows a dot; positive numbers show morphing
// count; non-empty strings show pill text; `#badge` slot always overrides.
const isBadgeDot = computed(() => {
  if (props.badge === false)
    return false
  return Boolean(props.badgeDot || props.badge === true)
})

const hasBadge = computed(() => {
  if (slots.badge)
    return true
  if (props.badge === false)
    return false
  if (isBadgeDot.value)
    return true
  if (typeof props.badge === 'number')
    return Number.isFinite(props.badge) && props.badge > 0
  if (typeof props.badge === 'string')
    return props.badge.trim().length > 0
  return false
})

const resolvedBadgeValue = computed<number | string>(() => {
  if (typeof props.badge === 'number' || typeof props.badge === 'string')
    return props.badge
  return ''
})

const badgeOffsetStyle = computed<Record<string, string> | undefined>(() => {
  const offset = props.badgeOffset
  if (offset === undefined || offset === 0)
    return undefined
  if (Array.isArray(offset)) {
    const [ox, oy] = offset
    return {
      '--tx-si-badge-ox': `${ox}px`,
      '--tx-si-badge-oy': `${oy}px`,
    }
  }
  return {
    '--tx-si-badge-ox': `${offset}px`,
    '--tx-si-badge-oy': `${offset}px`,
  }
})

// Native liquid touch physics on the frame element (lean, lift, stretch, swell).
useLiquidTouch(touchRef, {
  disabled: () => !isTouchActive.value,
  hoverLift: () => (typeof props.touchProps?.hoverLift === 'number' ? props.touchProps.hoverLift : 0.36),
  pressGrow: () => (typeof props.touchProps?.pressGrow === 'number' ? props.touchProps.pressGrow : 0.1),
  pressGrowY: () => (typeof props.touchProps?.pressGrowY === 'number' ? props.touchProps.pressGrowY : undefined),
  lean: () => (typeof props.touchProps?.lean === 'number' ? props.touchProps.lean : 0.14),
  maxLean: () => (typeof props.touchProps?.maxLean === 'number' ? props.touchProps.maxLean : 6),
  stretch: () => (typeof props.touchProps?.stretch === 'number' ? props.touchProps.stretch : 0.00012),
  maxStretch: () => (typeof props.touchProps?.maxStretch === 'number' ? props.touchProps.maxStretch : 0.09),
  swell: () => (typeof props.touchProps?.swell === 'number' ? props.touchProps.swell : 0.015),
  stiffness: () => (typeof props.touchProps?.stiffness === 'number' ? props.touchProps.stiffness : 250),
  damping: () => (typeof props.touchProps?.damping === 'number' ? props.touchProps.damping : 21),
})

// Calibrated optical glass lens settings (`ior: 1.52`, `refraction: 1.35`, `zoom: 1.08`,
// `dispersion: 0.025`, `rimSaturation: 1.15`, `frost: 6` optical blur + adaptive translucent tint).
const glassBox = computed(() => {
  if (isInsideLabel.value) {
    return {
      width: 'auto' as const,
      height: 'auto' as const,
    }
  }
  return {
    width: boxSizePx.value,
    height: boxSizePx.value,
  }
})

const calibratedLensProps = computed(() => {
  const side = boxSizePx.value
  const bezel = Math.round(Math.min(6, Math.max(4, side * 0.1)) * 10) / 10
  const thickness = Math.round(Math.min(16, Math.max(10, side * 0.26)))
  return {
    engine: 'lens' as const,
    width: glassBox.value.width,
    height: glassBox.value.height,
    borderRadius: numericRadius.value,
    bezel,
    thickness,
    ior: 1.52,
    refraction: 1.35,
    zoom: 1.08,
    dispersion: 0.025,
    rimLight: isDarkMode.value ? 0.24 : 0.2,
    rimSaturation: 1.15,
    saturation: isDarkMode.value ? 1.14 : 1.08,
    frost: 6,
    backgroundOpacity: isDarkMode.value ? 0.36 : 0.24,
  }
})

const surfaceComponent = computed(() => {
  if (props.surface === 'base' || props.surface === 'blur')
    return TxSurfaceLayer
  if (props.surface === 'refraction' && glassSurfaceComponent.value)
    return glassSurfaceComponent.value
  return 'span'
})

const surfaceBindings = computed<Record<string, unknown>>(() => {
  const extra = props.surfaceProps ?? {}
  if (props.surface === 'blur') {
    return {
      componentName: 'TxSurfaceIcon',
      mode: 'blur',
      radius: resolvedCssRadius.value,
      flowLight: props.flowLight,
      tag: 'span',
      surfaceProps: extra,
    }
  }
  if (props.surface === 'base') {
    return {
      componentName: 'TxSurfaceIcon',
      mode: props.surfaceMode,
      radius: resolvedCssRadius.value,
      flowLight: props.flowLight,
      tag: 'span',
      surfaceProps: extra,
    }
  }
  if (props.surface === 'refraction' && glassSurfaceComponent.value) {
    return {
      ...calibratedLensProps.value,
      ...extra,
    }
  }
  return extra
})

const usesGlassLens = computed(() => props.surface === 'refraction')

const rootClasses = computed(() => [
  `tx-surface-icon--surface-${props.surface}`,
  `tx-surface-icon--tone-${props.tone}`,
  `tx-surface-icon--label-${props.labelPlacement}`,
  {
    [`tx-surface-icon--${props.size}`]: isPresetSize.value && props.size !== 'md',
    'tx-surface-icon--inside-label': hasLabel.value && isInsideLabel.value,
    'tx-surface-icon--has-lens': usesGlassLens.value,
    'tx-surface-icon--round': isCircularRadius.value,
    'tx-surface-icon--touch': isTouchActive.value,
    'tx-surface-icon--interactive': isInteractive.value,
    'is-hovered': isHovered.value,
    'is-pressed': isPressed.value,
    'is-disabled': isDisabled.value,
    'is-dark': isDarkMode.value,
  },
])

const rootStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {}
  if (!isPresetSize.value) {
    style['--tx-si-size'] = `${boxSizePx.value}px`
    if (resolvedCssRadius.value === undefined)
      style['--tx-si-radius'] = `${numericRadius.value}px`
  }
  if (resolvedCssRadius.value !== undefined)
    style['--tx-si-radius'] = resolvedCssRadius.value
  if (props.glowColor)
    style['--tx-si-glow'] = props.glowColor
  return style
})

const surfaceClasses = computed(() => [
  'tx-surface-icon__surface',
  `tx-surface-icon__surface--${props.surface}`,
  {
    'tx-surface-icon__glass': usesGlassLens.value,
  },
])

function resolveFrameEl(): HTMLElement | null {
  const target = touchRef.value
  if (!target)
    return null
  const el = '$el' in target ? target.$el : target
  return el && typeof (el as HTMLElement).getBoundingClientRect === 'function' ? el as HTMLElement : null
}

// ---- Ancestor dark-mode observer (for calibrated glass lens rimLight / saturation) ----
function readElementTheme(el: Element | null): 'dark' | 'light' | null {
  if (!el)
    return null
  const attr = el.getAttribute('data-theme')
  if (attr === 'dark')
    return 'dark'
  if (attr === 'light')
    return 'light'
  if (el.classList.contains('dark'))
    return 'dark'
  if (el.classList.contains('light'))
    return 'light'
  return null
}

function resolveDarkModeFromDom(el: HTMLElement | null): boolean {
  let cursor: Element | null = el?.parentElement ?? null
  while (cursor) {
    const theme = readElementTheme(cursor)
    if (theme)
      return theme === 'dark'
    cursor = cursor.parentElement
  }
  if (hasDocument()) {
    const htmlTheme = readElementTheme(document.documentElement)
    if (htmlTheme)
      return htmlTheme === 'dark'
    const bodyTheme = readElementTheme(document.body)
    if (bodyTheme)
      return bodyTheme === 'dark'
  }
  if (hasWindow() && typeof window.matchMedia === 'function')
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  return false
}

function startDarkModeObserver(): void {
  stopDarkModeObserver()
  const sync = () => {
    isDarkMode.value = resolveDarkModeFromDom(rootRef.value)
  }
  sync()

  let observer: MutationObserver | null = null
  if (typeof MutationObserver !== 'undefined') {
    const targets = new Set<Element>()
    let cursor: Element | null = rootRef.value?.parentElement ?? null
    while (cursor) {
      targets.add(cursor)
      cursor = cursor.parentElement
    }
    if (hasDocument()) {
      if (document.documentElement)
        targets.add(document.documentElement)
      if (document.body)
        targets.add(document.body)
    }
    if (targets.size > 0) {
      observer = new MutationObserver(sync)
      for (const node of targets)
        observer.observe(node, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    }
  }

  let mediaQuery: MediaQueryList | null = null
  const onMediaChange = () => sync()
  if (hasWindow() && typeof window.matchMedia === 'function') {
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
    mediaQuery.addEventListener?.('change', onMediaChange)
  }

  cleanupDarkMode = () => {
    observer?.disconnect()
    observer = null
    mediaQuery?.removeEventListener?.('change', onMediaChange)
  }
}

function stopDarkModeObserver(): void {
  cleanupDarkMode?.()
  cleanupDarkMode = undefined
}

// ---- Pointer specular catch-light tracking (coalesced via rAF, zero layout thrash) ----
function flushPointerGlow(): void {
  moveRafId = 0
  const frame = resolveFrameEl()
  const point = pendingMove
  pendingMove = null
  if (!frame || !point)
    return
  const rect = frame.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0)
    return
  const mx = Math.max(0, Math.min(100, ((point.x - rect.left) / rect.width) * 100))
  const my = Math.max(0, Math.min(100, ((point.y - rect.top) / rect.height) * 100))
  frame.style.setProperty('--tx-si-mx', `${mx.toFixed(1)}%`)
  frame.style.setProperty('--tx-si-my', `${my.toFixed(1)}%`)
}

function schedulePointerGlow(clientX: number, clientY: number): void {
  if (!props.glow || !canInteract.value || reducedMotion.value)
    return
  pendingMove = { x: clientX, y: clientY }
  if (moveRafId)
    return
  if (typeof requestAnimationFrame === 'function')
    moveRafId = requestAnimationFrame(flushPointerGlow)
  else
    flushPointerGlow()
}

function cancelPointerGlow(): void {
  if (moveRafId && typeof cancelAnimationFrame === 'function')
    cancelAnimationFrame(moveRafId)
  moveRafId = 0
  pendingMove = null
}

function removePressListeners(): void {
  if (!hasWindow())
    return
  window.removeEventListener('pointerup', handleWindowPointerEnd)
  window.removeEventListener('pointercancel', handleWindowPointerEnd)
}

function releasePress(): void {
  isPressed.value = false
  activePointerId = null
  removePressListeners()
}

function handleWindowPointerEnd(event: PointerEvent): void {
  if (activePointerId !== null && typeof event.pointerId === 'number' && event.pointerId !== activePointerId)
    return
  releasePress()
}

function handlePointerEnter(event: PointerEvent): void {
  if (!canInteract.value || event.pointerType === 'touch')
    return
  isHovered.value = true
  schedulePointerGlow(event.clientX, event.clientY)
}

function handlePointerMove(event: PointerEvent): void {
  if (!canInteract.value || event.pointerType === 'touch')
    return
  if (!isHovered.value)
    isHovered.value = true
  schedulePointerGlow(event.clientX, event.clientY)
}

function handlePointerLeave(): void {
  isHovered.value = false
  cancelPointerGlow()
}

function handlePointerDown(event: PointerEvent): void {
  if (!canInteract.value)
    return
  if (event.isPrimary === false)
    return
  if (event.pointerType === 'mouse' && (event.button !== 0 || event.ctrlKey))
    return
  isPressed.value = true
  activePointerId = typeof event.pointerId === 'number' ? event.pointerId : 0
  schedulePointerGlow(event.clientX, event.clientY)
  if (hasWindow()) {
    window.addEventListener('pointerup', handleWindowPointerEnd)
    window.addEventListener('pointercancel', handleWindowPointerEnd)
  }
}

function handleClick(event: MouseEvent): void {
  if (!canInteract.value)
    return
  emit('click', event)
}

function handleKeydown(event: KeyboardEvent): void {
  if (resolvedTag.value === 'button' || !canInteract.value)
    return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    rootRef.value?.click()
  }
}

watch(canInteract, (allowed) => {
  if (!allowed) {
    isHovered.value = false
    releasePress()
    cancelPointerGlow()
  }
})

let isMounted = false
watch(usesGlassLens, (needsObserver) => {
  if (!isMounted)
    return
  if (needsObserver)
    startDarkModeObserver()
  else
    stopDarkModeObserver()
})

onMounted(() => {
  isMounted = true
  if (usesGlassLens.value)
    startDarkModeObserver()
})

onBeforeUnmount(() => {
  isMounted = false
  stopDarkModeObserver()
  releasePress()
  cancelPointerGlow()
})
</script>

<template>
  <component
    :is="resolvedTag"
    ref="rootRef"
    :type="resolvedTag === 'button' ? 'button' : undefined"
    :disabled="resolvedTag === 'button' ? isDisabled : undefined"
    :role="resolvedTag !== 'button' && resolvedTag !== 'a' && isInteractive ? 'button' : undefined"
    :tabindex="resolvedTag !== 'button' && isInteractive ? (isDisabled ? -1 : 0) : undefined"
    :aria-disabled="isDisabled ? 'true' : undefined"
    :aria-label="effectiveAriaLabel"
    class="tx-surface-icon"
    :class="rootClasses"
    :style="rootStyle"
    @pointerenter="handlePointerEnter"
    @pointermove="handlePointerMove"
    @pointerleave="handlePointerLeave"
    @pointerdown="handlePointerDown"
    @click="handleClick"
    @keydown="handleKeydown"
  >
    <span
      ref="touchRef"
      class="tx-surface-icon__frame tx-touch-surface"
    >
      <component
        :is="surfaceComponent"
        :class="surfaceClasses"
        v-bind="surfaceBindings"
      >
        <span class="tx-surface-icon__content">
          <span class="tx-surface-icon__glyph">
            <slot name="icon">
              <slot>
                <TxIcon
                  :icon="icon"
                  :name="name"
                  :alt="resolvedIconAlt"
                  :size="resolvedIconSize"
                  :colorful="colorful"
                  :empty="empty"
                />
              </slot>
            </slot>
          </span>
          <span v-if="hasLabel && isInsideLabel" class="tx-surface-icon__label tx-surface-icon__label--inside">
            <slot name="label">{{ label }}</slot>
          </span>
        </span>
        <span v-if="glow && isInteractive" class="tx-surface-icon__glow" aria-hidden="true" />
        <span v-if="isInteractive" class="tx-surface-icon__rim" aria-hidden="true" />
      </component>

      <span
        v-if="hasBadge"
        class="tx-surface-icon__badge"
        :class="[
          `tx-surface-icon__badge--${badgePlacement}`,
          {
            'tx-surface-icon__badge--builtin': !slots.badge,
            'is-dot': isBadgeDot,
          },
        ]"
        :style="badgeOffsetStyle"
      >
        <slot name="badge">
          <TxBadge
            :value="resolvedBadgeValue"
            :dot="isBadgeDot"
            :variant="badgeVariant"
            :color="badgeColor"
          />
        </slot>
      </span>
    </span>

    <span v-if="hasLabel && !isInsideLabel" class="tx-surface-icon__label tx-surface-icon__label--outside">
      <slot name="label">{{ label }}</slot>
    </span>
  </component>
</template>

<style lang="scss">
@use '../style/index.scss';

.tx-surface-icon--interactive {
  cursor: pointer;
}
</style>
