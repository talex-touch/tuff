import type { ComputedRef, Ref } from 'vue'
import type { SliderThumbVariant } from './types'
import { computed, ref, shallowRef } from 'vue'
import { stepSpring } from '../../../../utils/animation/spring'
import { hasWindow } from '../../../../utils/env'
import { createFrameLoop } from '../../../../utils/frame-loop'
import { useLiquidTouch } from '../../touch-surface/src/use-liquid-touch'

export type { SliderThumbVariant }

export interface SliderGlassLensConfig {
  bezel: number
  thickness: number
  ior: number
  refraction: number
  zoom: number
  dispersion: number
  rimLight: number
  rimSaturation: number
  saturation: number
  frost: number
}

export interface UseSliderLiquidHost {
  mainRef: Ref<HTMLElement | null>
  inputRef: Ref<HTMLInputElement | null>
  touchBodyRef: Ref<HTMLElement | null>
  trackingActive: ComputedRef<boolean>
  disabled: ComputedRef<boolean>
  thumbSurface: ComputedRef<boolean>
  thumbVariant: ComputedRef<SliderThumbVariant>
  reducedMotion: Readonly<Ref<boolean>>
  dragging: Ref<boolean>
  pxPerUnit: ComputedRef<number>
  initialValue: number
}

export const SLIDER_OVERDRAG_SPRING = { stiffness: 460, damping: 34 } as const
export const SLIDER_OVERDRAG_GIVE = 0.28
export const SLIDER_VALUE_SPRING = { stiffness: 420, damping: 34 } as const
export const DEFAULT_SLIDER_GLASS_WIDTH = 36
export const DEFAULT_SLIDER_GLASS_HEIGHT = 28

const VELOCITY_SMOOTH_RATE = 18
const VELOCITY_DECAY_RATE = 10
const IMPACT_DECAY_HELD = 8
const IMPACT_DECAY_FREE = 6
const REVERSAL_SPEED_PX_S = 140
const EDGE_SPEED_PX_S = 420

/**
 * Computes `.tx-slider__range` width in px using a thumb-center + end-cap coverage curve:
 * - `p <= 0`: `0px` (no false blue stub at min)
 * - `0 < p < 0.04`: fast easeOutCubic ramp to `baseCenter` so even `Value: 1` shows clear blue inside the bead
 * - `0.04 <= p <= 0.92`: exact `baseCenter` (fill edge sits dead-center inside the glass bead)
 * - `0.92 < p <= 1`: smoothstep extension across the final 8% from `baseCenter` to full `mainWidth`
 */
export function resolveSliderFillWidthPx(
  mainWidth: number,
  thumbSizePx: number,
  percent: number,
  overshootPx = 0,
): number {
  if (!(mainWidth > 0))
    return 0
  const p = Math.min(1, Math.max(0, percent / 100))
  const r = Math.min(mainWidth / 2, Math.max(0, thumbSizePx / 2))
  const inner = Math.max(0, mainWidth - r * 2)
  const baseCenter = r + inner * p

  let baseFill: number
  if (p <= 0) {
    baseFill = 0
  }
  else if (p < 0.04) {
    const t = p / 0.04
    const ease = 1 - (1 - t) ** 3
    baseFill = baseCenter * ease
  }
  else if (p <= 0.92) {
    baseFill = baseCenter
  }
  else {
    const t = Math.min(1, (p - 0.92) / 0.08)
    const cover = t * t * (3 - 2 * t)
    baseFill = baseCenter + r * cover
  }

  return Math.min(mainWidth, Math.max(0, baseFill + overshootPx))
}

/**
 * Smooth hyperbolic-tangent rubberband for track overdrag.
 * Pulls progressively harder past either end and asymptotically approaches `limit`.
 */
export function rubberBandOverdrag(distance: number, limit: number): number {
  if (!(limit > 0) || distance === 0)
    return 0
  return Math.sign(distance) * limit * Math.tanh((Math.abs(distance) * SLIDER_OVERDRAG_GIVE) / limit)
}

/**
 * Crystal-clear optical loupe lens parameters for `TxGlassSurface engine="lens"`.
 * Keeps `frost: 0` (and `backgroundOpacity: 0` at the host) so the slider track and fill
 * underneath visibly bend and magnify through the droplet without milky cloudiness.
 */
export function resolveSliderGlassLens(dark: boolean): SliderGlassLensConfig {
  return {
    bezel: 6,
    thickness: 15,
    ior: 1.52,
    refraction: 1.35,
    zoom: 1.1,
    dispersion: 0.025,
    rimLight: dark ? 0.65 : 0.45,
    rimSaturation: 1.15,
    saturation: dark ? 1.14 : 1.08,
    frost: 0,
  }
}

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

export function resolveDarkModeFromDom(el: HTMLElement | null): boolean {
  let cursor: Element | null = el
  while (cursor) {
    const theme = readElementTheme(cursor)
    if (theme)
      return theme === 'dark'
    cursor = cursor.parentElement
  }
  if (typeof document !== 'undefined') {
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

export function setupDarkModeObserver(
  getRoot: () => HTMLElement | null,
  onChange: (dark: boolean) => void,
): () => void {
  const sync = () => {
    onChange(resolveDarkModeFromDom(getRoot()))
  }
  sync()

  let observer: MutationObserver | null = null
  if (typeof MutationObserver !== 'undefined') {
    const targets = new Set<Element>()
    let cursor: Element | null = getRoot()
    while (cursor) {
      targets.add(cursor)
      cursor = cursor.parentElement
    }
    if (typeof document !== 'undefined') {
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

  return () => {
    observer?.disconnect()
    observer = null
    mediaQuery?.removeEventListener?.('change', onMediaChange)
  }
}

export function useSliderLiquid(host: UseSliderLiquidHost) {
  const isDarkMode = ref(false)
  const glassBox = shallowRef<{ width: number, height: number }>({
    width: DEFAULT_SLIDER_GLASS_WIDTH,
    height: DEFAULT_SLIDER_GLASS_HEIGHT,
  })
  let glassBoxInitialized = false

  // --- Visual value spring (1:1 during scrub; critically-near spring on click-jump & keyboard) ---
  const visualValue = ref(host.initialValue)
  const targetValue = ref(host.initialValue)
  const visualVelocity = ref(0)
  const valueSpringing = ref(false)

  // --- Overdrag rubberband & spring return ---
  const overshootPx = ref(0)
  const edgePullRatio = ref(0)
  let overshootVelocity = 0
  let overshootTs = 0
  const overdragReturning = ref(false)

  // --- Carrier velocity stretch & impact squash ---
  const carrierScaleX = ref(1)
  const carrierScaleY = ref(1)
  const carrierActive = ref(false)
  let rawVelocityPx = 0
  let lastRawVelocityPx = 0
  let smoothedSpeedPx = 0
  let impact = 0

  function applyCarrierScale(): void {
    let sx = 1
    let sy = 1
    const stretch = 0.12 * Math.tanh(smoothedSpeedPx / 900) + edgePullRatio.value * 0.08
    if (stretch > 0.0005) {
      sx = 1 + stretch
      sy = 1 / Math.sqrt(1 + stretch)
    }
    if (impact > 0.01) {
      const squash = Math.min(0.055, impact * 0.05)
      sx *= 1 - squash
      sy *= 1 + squash * 0.65
    }
    carrierScaleX.value = sx
    carrierScaleY.value = sy
  }

  const carrierLoop = createFrameLoop((dt) => {
    if (!host.trackingActive.value || !host.thumbSurface.value || host.reducedMotion.value) {
      resetCarrier()
      return false
    }

    const activeMotion = host.dragging.value || valueSpringing.value
    const targetSpeed = activeMotion ? Math.abs(rawVelocityPx) : 0
    const rate = targetSpeed > smoothedSpeedPx ? VELOCITY_SMOOTH_RATE : VELOCITY_DECAY_RATE
    smoothedSpeedPx += (targetSpeed - smoothedSpeedPx) * (1 - Math.exp(-rate * dt))

    // Decay pointer sample between move events so a paused drag relaxes smoothly.
    if (host.dragging.value)
      rawVelocityPx *= Math.exp(-dt * 8)
    else if (!valueSpringing.value)
      rawVelocityPx = 0

    impact *= Math.exp(-dt * (host.dragging.value ? IMPACT_DECAY_HELD : IMPACT_DECAY_FREE))
    applyCarrierScale()

    const quiet = smoothedSpeedPx < 2 && impact < 0.008 && edgePullRatio.value < 0.005
    if (quiet && !activeMotion) {
      resetCarrier()
      return false
    }
    return true
  }, { maxStep: 1 / 30, firstStep: 1 / 60 })

  function resetCarrier(): void {
    carrierLoop.stop()
    rawVelocityPx = 0
    lastRawVelocityPx = 0
    smoothedSpeedPx = 0
    impact = 0
    carrierScaleX.value = 1
    carrierScaleY.value = 1
    carrierActive.value = false
  }

  function startCarrier(): void {
    if (!host.trackingActive.value || !host.thumbSurface.value || host.reducedMotion.value)
      return
    carrierActive.value = true
    carrierLoop.start()
  }

  function feedMotion(velocityPx: number, atEnd = false): void {
    if (!host.trackingActive.value || !host.thumbSurface.value || host.reducedMotion.value)
      return
    const prev = lastRawVelocityPx
    lastRawVelocityPx = velocityPx
    rawVelocityPx = velocityPx
    const speed = Math.abs(velocityPx)
    const reversed = prev !== 0 && velocityPx !== 0 && Math.sign(prev) !== Math.sign(velocityPx)
    if (reversed && speed > REVERSAL_SPEED_PX_S)
      impact = Math.min(1, Math.max(impact, speed / 950))
    if (atEnd && speed > EDGE_SPEED_PX_S)
      impact = Math.min(1, Math.max(impact, 0.85))
    startCarrier()
  }

  function releaseCarrier(): void {
    if (!carrierActive.value)
      return
    const speed = Math.abs(rawVelocityPx)
    if (speed > EDGE_SPEED_PX_S)
      impact = Math.min(1, Math.max(impact, Math.min(1, speed / 1200) * 0.7))
    rawVelocityPx = 0
    lastRawVelocityPx = 0
    startCarrier()
  }

  // --- Value spring loop ---
  const valueLoop = createFrameLoop((dt) => {
    if (!host.trackingActive.value || host.reducedMotion.value || host.pxPerUnit.value <= 0) {
      snapValue(targetValue.value)
      return false
    }
    const [nextVal, nextVel] = stepSpring(
      visualValue.value,
      visualVelocity.value,
      targetValue.value,
      SLIDER_VALUE_SPRING,
      dt,
    )
    const pxPerUnit = host.pxPerUnit.value
    const distPx = Math.abs(targetValue.value - nextVal) * pxPerUnit
    const speedPx = Math.abs(nextVel) * pxPerUnit

    if (distPx < 0.25 && speedPx < 6) {
      visualValue.value = targetValue.value
      visualVelocity.value = 0
      valueSpringing.value = false
      rawVelocityPx = 0
      return false
    }

    visualValue.value = nextVal
    visualVelocity.value = nextVel
    if (!host.dragging.value && host.thumbSurface.value) {
      rawVelocityPx = nextVel * pxPerUnit
      startCarrier()
    }
    return true
  }, { maxStep: 1 / 30, firstStep: 1 / 60 })

  function snapValue(next: number): void {
    valueLoop.stop()
    targetValue.value = next
    visualValue.value = next
    visualVelocity.value = 0
    valueSpringing.value = false
  }

  function springToValue(next: number, canAnimate: boolean): void {
    targetValue.value = next
    if (!canAnimate || !host.trackingActive.value || host.reducedMotion.value || host.pxPerUnit.value <= 0) {
      snapValue(next)
      return
    }
    const distPx = Math.abs(next - visualValue.value) * host.pxPerUnit.value
    if (distPx < 0.25) {
      snapValue(next)
      return
    }
    valueSpringing.value = true
    valueLoop.start()
  }

  // --- Overdrag loop ---
  const returnLoop = createFrameLoop((dt) => {
    if (!host.trackingActive.value || host.reducedMotion.value) {
      dropOverdrag()
      return false
    }
    const [position, velocity] = stepSpring(
      overshootPx.value,
      overshootVelocity,
      0,
      SLIDER_OVERDRAG_SPRING,
      dt,
    )
    if (Math.abs(position) < 0.1 && Math.abs(velocity) < 5) {
      overshootPx.value = 0
      overshootVelocity = 0
      edgePullRatio.value = 0
      overdragReturning.value = false
      return false
    }
    overshootPx.value = position
    overshootVelocity = velocity
    edgePullRatio.value = Math.min(1, Math.abs(position) / Math.max(1, glassBox.value.width))
    return true
  }, { firstStep: 1 / 60 })

  function trackOverdrag(
    clientX: number,
    mainLeftPx: number,
    mainWidth: number,
    thumbSizePx: number,
    now: number,
  ): void {
    const edge = thumbSizePx / 2
    const local = clientX - mainLeftPx
    const end = mainWidth - edge
    const beyond = local < edge ? local - edge : local > end ? local - end : 0
    const next = rubberBandOverdrag(beyond, thumbSizePx)
    const dt = (now - overshootTs) / 1000
    overshootVelocity = overshootTs && dt > 0 && dt < 0.1 ? (next - overshootPx.value) / dt : 0
    overshootTs = now
    overshootPx.value = next
    edgePullRatio.value = Math.min(1, Math.abs(next) / Math.max(1, thumbSizePx))
    if (edgePullRatio.value > 0.005)
      startCarrier()
  }

  function cancelOverdragReturn(): void {
    returnLoop.stop()
    overdragReturning.value = false
  }

  function springOverdragHome(): void {
    cancelOverdragReturn()
    if (overshootPx.value === 0)
      return
    overdragReturning.value = true
    returnLoop.start()
  }

  function dropOverdrag(): void {
    cancelOverdragReturn()
    overshootPx.value = 0
    overshootVelocity = 0
    overshootTs = 0
    edgePullRatio.value = 0
  }

  // --- Stable glass box (zero per-frame bitmap redraws during drag/flight) ---
  function syncGlassBox(width: number, height: number, force = false): void {
    if (!(width > 0) || !(height > 0))
      return
    const nextWidth = Math.max(1, Math.round(width))
    const nextHeight = Math.max(1, Math.round(height))
    const busy = host.dragging.value || valueSpringing.value || overdragReturning.value || carrierActive.value
    if (!force && glassBoxInitialized && busy)
      return
    if (!glassBoxInitialized || Math.abs(nextWidth - glassBox.value.width) >= 1 || Math.abs(nextHeight - glassBox.value.height) >= 1) {
      glassBoxInitialized = true
      glassBox.value = { width: nextWidth, height: nextHeight }
    }
  }

  const glassRadius = computed(() => Math.max(14, Math.ceil(glassBox.value.height / 2)))
  const glassLensProps = computed(() => resolveSliderGlassLens(isDarkMode.value))

  // --- Liquid Touch integration (hover lift/lean + ~1.22x press/drag loupe swell) ---
  const flightLift = computed(() => {
    if (!host.trackingActive.value || !host.thumbSurface.value || host.reducedMotion.value || host.disabled.value)
      return 0
    if (host.dragging.value)
      return 1
    if (!valueSpringing.value)
      return 0
    const pxPerUnit = host.pxPerUnit.value
    const distPx = Math.abs(targetValue.value - visualValue.value) * pxPerUnit
    const speedPx = Math.abs(visualVelocity.value) * pxPerUnit
    return Math.min(1, Math.max(Math.min(1, distPx / 16), Math.min(1, speedPx / 220)))
  })

  // Passing `null` while inactive/flat/reduced-motion detaches `useLiquidTouch` synchronously
  // (cancelling any pending rAF and clearing inline styles) so KeepAlive / active=false stays quiet.
  const touchTarget = computed(() =>
    host.trackingActive.value && host.thumbSurface.value && !host.reducedMotion.value
      ? host.touchBodyRef.value
      : null,
  )

  const liquidTouch = useLiquidTouch(touchTarget, {
    trigger: host.inputRef,
    disabled: () => host.disabled.value || !host.trackingActive.value,
    externalLift: flightLift,
    hoverLift: () => {
      const variant = host.thumbVariant.value
      if (variant === 'refraction' || variant === 'glass')
        return 0.28
      return variant === 'blur' ? 0.24 : 0.2
    },
    pressGrow: () => (host.thumbVariant.value === 'solid' ? 0.12 : 0.22),
    pressGrowY: () => (host.thumbVariant.value === 'solid' ? 0.12 : 0.28),
    lean: () => (host.dragging.value ? 0.04 : 0.12),
    maxLean: 4.5,
    stretch: () => (host.dragging.value ? 0 : 0.00008),
    maxStretch: 0.1,
    swell: 0.012,
    stiffness: 320,
    damping: 30,
  })

  // Active translucent bead activates strictly on press, drag, or spring travel motion —
  // never on idle hover (so the opaque white rest capsule stays legible on white cards) and never for `solid`.
  const motionActive = computed(() =>
    host.trackingActive.value
    && host.thumbSurface.value
    && !host.reducedMotion.value
    && !host.disabled.value
    && (host.dragging.value || liquidTouch.pressed.value || valueSpringing.value),
  )

  const surfaceActive = computed(() =>
    motionActive.value && host.thumbVariant.value !== 'solid',
  )

  const glassActive = computed(() =>
    motionActive.value
    && (host.thumbVariant.value === 'glass' || host.thumbVariant.value === 'refraction'),
  )

  let cleanupDarkMode: (() => void) | undefined

  function startDarkModeObserver(): void {
    cleanupDarkMode?.()
    cleanupDarkMode = setupDarkModeObserver(() => host.mainRef.value, (dark) => {
      isDarkMode.value = dark
    })
  }

  function stopDarkModeObserver(): void {
    cleanupDarkMode?.()
    cleanupDarkMode = undefined
  }

  function stopMotion(): void {
    resetCarrier()
    snapValue(targetValue.value)
    dropOverdrag()
  }

  return {
    isDarkMode,
    glassBox,
    glassRadius,
    glassLensProps,
    surfaceActive,
    glassActive,
    hovered: liquidTouch.hovered,
    pressed: liquidTouch.pressed,
    visualValue,
    valueSpringing,
    overshootPx,
    edgePullRatio,
    carrierScaleX,
    carrierScaleY,
    carrierActive,
    syncGlassBox,
    snapValue,
    springToValue,
    feedMotion,
    releaseCarrier,
    resetCarrier,
    trackOverdrag,
    cancelOverdragReturn,
    springOverdragHome,
    dropOverdrag,
    startDarkModeObserver,
    stopDarkModeObserver,
    stopMotion,
  }
}
