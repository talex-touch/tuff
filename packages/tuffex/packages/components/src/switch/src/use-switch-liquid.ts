import type { ComputedRef, Ref } from 'vue'
import { computed, nextTick, ref } from 'vue'
import { stepSpring } from '../../../../utils/animation/spring'
import { hasDocument, hasWindow } from '../../../../utils/env'
import { createFrameLoop } from '../../../../utils/frame-loop'
import { useLiquidTouch } from '../../touch-surface/src/use-liquid-touch'

export type SwitchVariant = 'default' | 'blur' | 'glass' | 'refraction'
export type SwitchSize = 'small' | 'default' | 'large'

export interface SwitchGlassMetrics {
  trackWidth: number
  trackHeight: number
  thumbWidth: number
  thumbHeight: number
  thumbRadius: number
  inset: number
  travel: number
  bezel: number
  thickness: number
}

export interface SwitchGlassLensConfig {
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

export interface UseSwitchLiquidHost {
  rootRef: Ref<HTMLButtonElement | null>
  trackRef: Ref<HTMLElement | null>
  thumbRef: Ref<HTMLElement | null>
  glassBodyRef: Ref<HTMLElement | null>
  isLiquid: ComputedRef<boolean>
  isActive: ComputedRef<boolean>
  disabled: ComputedRef<boolean>
  loading: ComputedRef<boolean>
  readonly: ComputedRef<boolean>
  size: ComputedRef<SwitchSize>
  reducedMotion: Readonly<Ref<boolean>>
  commitToggle: (next: boolean) => void
}

/**
 * Calibrated integer-pixel proportions per size tier preserving TxButton's ~38%
 * corner curvature (`9/24`, `11/28`, `13/34`) with concentric `thumbRadius = trackRadius - inset`
 * so the switch reads neither as a full 50% pill nor as a boxy rectangle.
 */
export const SWITCH_GLASS_METRICS: Record<SwitchSize, SwitchGlassMetrics> = {
  small: {
    trackWidth: 44,
    trackHeight: 24,
    thumbWidth: 25,
    thumbHeight: 20,
    thumbRadius: 7,
    inset: 2,
    travel: 15,
    bezel: 4.5,
    thickness: 12,
  },
  default: {
    trackWidth: 52,
    trackHeight: 28,
    thumbWidth: 31,
    thumbHeight: 24,
    thumbRadius: 9,
    inset: 2,
    travel: 17,
    bezel: 5,
    thickness: 13,
  },
  large: {
    trackWidth: 62,
    trackHeight: 34,
    thumbWidth: 38,
    thumbHeight: 30,
    thumbRadius: 11,
    inset: 2,
    travel: 20,
    bezel: 5.5,
    thickness: 14,
  },
}

const SWITCH_SPRING = { stiffness: 420, damping: 30 } as const
const OVERSHOOT_SPRING = { stiffness: 460, damping: 34 } as const
const MOUSE_DRAG_SLOP_PX = 3
const TOUCH_SLOP_PX = 5
const RUBBERBAND_MAX_PX = 5
const RUBBERBAND_GIVE = 0.35
const FLICK_VELOCITY_PX_S = 260

export function rubberBandSwitchOverdrag(overscrollPx: number): number {
  if (overscrollPx === 0)
    return 0
  return Math.sign(overscrollPx)
    * RUBBERBAND_MAX_PX
    * Math.tanh((Math.abs(overscrollPx) * RUBBERBAND_GIVE) / RUBBERBAND_MAX_PX)
}

export function resolveSwitchGlassLens(size: SwitchSize, dark: boolean): SwitchGlassLensConfig {
  const metrics = SWITCH_GLASS_METRICS[size]
  return {
    bezel: metrics.bezel,
    thickness: metrics.thickness,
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

function setupDarkModeObserver(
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
    // Observe ancestors rather than the switch button itself so toggling
    // `is-active` / `is-dragging` / `is-morphing` never re-triggers the observer.
    let cursor: Element | null = getRoot()?.parentElement ?? null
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

  return () => {
    observer?.disconnect()
    observer = null
    mediaQuery?.removeEventListener?.('change', onMediaChange)
  }
}

export function useSwitchLiquid(host: UseSwitchLiquidHost) {
  const isDarkMode = ref(false)
  const isDragging = ref(false)
  const isSpringing = ref(false)
  const visualProgress = ref(host.isActive.value ? 1 : 0)
  const targetProgress = ref(host.isActive.value ? 1 : 0)
  const visualVelocity = ref(0)
  const overshootPx = ref(0)
  const edgePullRatio = ref(0)
  let overshootVelocity = 0

  let activePointerId: number | null = null
  let capturedEl: HTMLElement | null = null
  let pendingTouch = false
  let dragStartX = 0
  let dragStartY = 0
  let dragStartProgress = 0
  let dragOriginActive = false
  let dragMoved = false
  let lastClientX = 0
  let lastMoveTs = 0
  let pointerVelocityX = 0
  let suppressNextClick = false
  let suppressTimer: ReturnType<typeof setTimeout> | null = null
  let cleanupDarkMode: (() => void) | undefined

  const isInteractionBlocked = computed(() =>
    !host.isLiquid.value || host.disabled.value || host.loading.value || host.readonly.value,
  )

  const metrics = computed(() => SWITCH_GLASS_METRICS[host.size.value])
  const glassBox = computed(() => ({
    width: metrics.value.thumbWidth,
    height: metrics.value.thumbHeight,
  }))
  const glassRadius = computed(() => metrics.value.thumbRadius)
  const glassLensProps = computed(() => resolveSwitchGlassLens(host.size.value, isDarkMode.value))

  function resolveTravelPx(): number {
    const fallback = metrics.value.travel
    const track = host.trackRef.value
    const thumb = host.thumbRef.value
    if (!track || !thumb)
      return fallback
    const trackW = track.getBoundingClientRect().width
    const thumbW = thumb.getBoundingClientRect().width
    if (trackW > 0 && thumbW > 0) {
      const measured = trackW - thumbW - metrics.value.inset * 2
      if (measured > 0)
        return measured
    }
    return fallback
  }

  const springLoop = createFrameLoop((dt) => {
    if (!host.isLiquid.value || host.reducedMotion.value || isDragging.value) {
      visualProgress.value = targetProgress.value
      visualVelocity.value = 0
      overshootPx.value = 0
      overshootVelocity = 0
      edgePullRatio.value = 0
      isSpringing.value = false
      return false
    }

    const [nextP, nextV] = stepSpring(
      visualProgress.value,
      visualVelocity.value,
      targetProgress.value,
      SWITCH_SPRING,
      dt,
    )
    const [nextO, nextOV] = stepSpring(
      overshootPx.value,
      overshootVelocity,
      0,
      OVERSHOOT_SPRING,
      dt,
    )

    const pSettled = Math.abs(targetProgress.value - nextP) < 0.002 && Math.abs(nextV) < 0.02
    const oSettled = Math.abs(nextO) < 0.08 && Math.abs(nextOV) < 2

    if (pSettled && oSettled) {
      visualProgress.value = targetProgress.value
      visualVelocity.value = 0
      overshootPx.value = 0
      overshootVelocity = 0
      edgePullRatio.value = 0
      isSpringing.value = false
      return false
    }

    visualProgress.value = pSettled ? targetProgress.value : nextP
    visualVelocity.value = pSettled ? 0 : nextV
    overshootPx.value = oSettled ? 0 : nextO
    overshootVelocity = oSettled ? 0 : nextOV
    edgePullRatio.value = Math.min(1, Math.abs(overshootPx.value) / RUBBERBAND_MAX_PX)
    return true
  }, { maxStep: 1 / 30, firstStep: 1 / 60 })

  function snapTo(progress: number): void {
    springLoop.stop()
    targetProgress.value = progress
    visualProgress.value = progress
    visualVelocity.value = 0
    overshootPx.value = 0
    overshootVelocity = 0
    edgePullRatio.value = 0
    isSpringing.value = false
  }

  function springTo(progress: number): void {
    targetProgress.value = progress
    if (!host.isLiquid.value || host.reducedMotion.value) {
      snapTo(progress)
      return
    }
    const needProgress = Math.abs(progress - visualProgress.value) >= 0.002
    const needOvershoot = Math.abs(overshootPx.value) >= 0.08
    if (!needProgress && !needOvershoot) {
      snapTo(progress)
      return
    }
    isSpringing.value = true
    springLoop.start()
  }

  // Lift floor feeds useLiquidTouch during drag and toggle spring flight.
  const flightLift = computed(() => {
    if (isInteractionBlocked.value || host.reducedMotion.value)
      return 0
    if (isDragging.value)
      return 1
    if (!isSpringing.value)
      return 0
    const dist = Math.abs(targetProgress.value - visualProgress.value)
    const speed = Math.abs(visualVelocity.value)
    return Math.min(1, Math.max(Math.min(1, dist / 0.35), Math.min(1, speed / 3.5)))
  })

  const touchTarget = computed(() =>
    host.isLiquid.value && !host.reducedMotion.value
      ? host.glassBodyRef.value
      : null,
  )

  const liquidTouch = useLiquidTouch(touchTarget, {
    trigger: host.rootRef,
    disabled: () => isInteractionBlocked.value,
    externalLift: flightLift,
    hoverLift: 0.28,
    pressGrow: () => (host.size.value === 'large' ? 0.24 : 0.26),
    pressGrowY: () => (metrics.value.trackHeight + (host.size.value === 'small' ? 4 : 5.5)) / metrics.value.thumbHeight - 1,
    lean: () => (isDragging.value ? 0.04 : 0.1),
    maxLean: 3.5,
    stretch: () => (isDragging.value ? 0 : 0.00008),
    maxStretch: 0.09,
    swell: 0.012,
    stiffness: 340,
    damping: 30,
  })

  // Active frosted / glass / lens bead emerges strictly on press, drag, or toggle spring flight —
  // never on idle hover, so the opaque white capsule stays crisp on light backgrounds.
  const glassActive = computed(() =>
    !isInteractionBlocked.value
    && !host.reducedMotion.value
    && (isDragging.value || liquidTouch.pressed.value || isSpringing.value),
  )

  const thumbStyle = computed<Record<string, string> | undefined>(() => {
    if (!host.isLiquid.value)
      return undefined

    const restProgress = host.isActive.value ? 1 : 0
    const atRest = !isDragging.value
      && !isSpringing.value
      && Math.abs(overshootPx.value) < 0.05
      && Math.abs(visualProgress.value - restProgress) < 0.002

    if (atRest)
      return undefined

    const travel = resolveTravelPx()
    const x = visualProgress.value * travel + overshootPx.value

    let scaleSuffix = ''
    if (!host.reducedMotion.value) {
      const speedPx = isDragging.value
        ? Math.abs(pointerVelocityX)
        : Math.abs(visualVelocity.value) * travel
      const stretch = 0.08 * Math.tanh(speedPx / 650) + edgePullRatio.value * 0.06
      if (stretch > 0.002) {
        const sx = 1 + stretch
        const sy = 1 / Math.sqrt(sx)
        scaleSuffix = ` scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`
      }
    }

    return {
      transform: `translate3d(${x.toFixed(2)}px, 0, 0)${scaleSuffix}`,
    }
  })

  const trackStyle = computed<Record<string, string> | undefined>(() => {
    if (!host.isLiquid.value || !isDragging.value)
      return undefined
    const pct = Math.round(Math.min(1, Math.max(0, visualProgress.value)) * 100)
    return {
      backgroundColor: `color-mix(in srgb, var(--tuff-switch-active-color) ${pct}%, var(--tuff-switch-glass-track-color))`,
    }
  })

  function clearSuppressTimer(): void {
    if (suppressTimer !== null) {
      clearTimeout(suppressTimer)
      suppressTimer = null
    }
  }

  function removeWindowListeners(): void {
    if (!hasWindow())
      return
    window.removeEventListener('pointermove', onGlobalPointerMove)
    window.removeEventListener('pointerup', onGlobalPointerUp)
    window.removeEventListener('pointercancel', onGlobalPointerCancel)
  }

  function releaseCapture(): void {
    if (capturedEl && activePointerId !== null) {
      try {
        capturedEl.releasePointerCapture?.(activePointerId)
      }
      catch {
        // Ignore if capture was already released by the browser.
      }
    }
    capturedEl = null
  }

  function isMatchingPointer(e: PointerEvent): boolean {
    if (activePointerId === null || typeof e.pointerId !== 'number')
      return true
    return e.pointerId === activePointerId
  }

  function onGlobalPointerMove(e: PointerEvent): void {
    if (activePointerId === null || !isMatchingPointer(e))
      return
    if (isInteractionBlocked.value) {
      finishPointerDrag(true)
      return
    }

    const dx = e.clientX - dragStartX
    const dy = e.clientY - dragStartY

    if (!isDragging.value) {
      if (pendingTouch) {
        if (Math.abs(dx) < TOUCH_SLOP_PX && Math.abs(dy) < TOUCH_SLOP_PX)
          return
        // Yield vertical gestures to native page scroll (`touch-action: pan-y`).
        if (Math.abs(dy) > Math.abs(dx) * 1.15) {
          cancelTracking()
          return
        }
        pendingTouch = false
        isDragging.value = true
        dragMoved = true
        if (host.rootRef.value && typeof e.pointerId === 'number') {
          try {
            host.rootRef.value.setPointerCapture?.(e.pointerId)
            capturedEl = host.rootRef.value
          }
          catch {
            capturedEl = null
          }
        }
      }
      else {
        if (Math.abs(dx) < MOUSE_DRAG_SLOP_PX)
          return
        isDragging.value = true
        dragMoved = true
      }
      springLoop.stop()
    }

    const now = performance.now()
    const dtSec = (now - lastMoveTs) / 1000
    if (dtSec > 0 && dtSec < 0.1)
      pointerVelocityX = (e.clientX - lastClientX) / dtSec
    lastClientX = e.clientX
    lastMoveTs = now

    const travel = Math.max(1, resolveTravelPx())
    const rawProgress = dragStartProgress + dx / travel
    visualProgress.value = Math.min(1, Math.max(0, rawProgress))

    if (!host.reducedMotion.value) {
      const overscroll = rawProgress < 0
        ? rawProgress * travel
        : rawProgress > 1
          ? (rawProgress - 1) * travel
          : 0
      const rubber = rubberBandSwitchOverdrag(overscroll)
      overshootPx.value = rubber
      edgePullRatio.value = Math.min(1, Math.abs(rubber) / RUBBERBAND_MAX_PX)
    }
    else {
      overshootPx.value = 0
      edgePullRatio.value = 0
    }
  }

  function finishPointerDrag(cancelled: boolean): void {
    const wasDragging = isDragging.value
    const wasMoved = dragMoved
    const velocity = pointerVelocityX
    const startP = dragStartProgress
    const originActive = dragOriginActive

    releaseCapture()
    removeWindowListeners()
    isDragging.value = false
    pendingTouch = false
    activePointerId = null
    dragMoved = false
    pointerVelocityX = 0

    if (!wasDragging) {
      const rest = host.isActive.value ? 1 : 0
      if (Math.abs(visualProgress.value - rest) >= 0.002)
        springTo(rest)
      return
    }

    if (wasMoved) {
      suppressNextClick = true
      clearSuppressTimer()
      suppressTimer = setTimeout(() => {
        suppressNextClick = false
        suppressTimer = null
      }, 0)
    }

    let nextActive = originActive
    if (!cancelled) {
      const p = visualProgress.value
      const flickRight = velocity > FLICK_VELOCITY_PX_S && (p - startP) > 0.2
      const flickLeft = velocity < -FLICK_VELOCITY_PX_S && (startP - p) > 0.2
      if (flickRight)
        nextActive = true
      else if (flickLeft)
        nextActive = false
      else
        nextActive = p >= 0.5
    }

    if (!cancelled && nextActive !== host.isActive.value) {
      host.commitToggle(nextActive)
      // Start settling toward the committed side immediately to prevent a 1-frame
      // drop in `glassActive`, then reconcile in `nextTick` if a controlled parent rejected it.
      springTo(nextActive ? 1 : 0)
      nextTick(() => {
        if (!isDragging.value)
          springTo(host.isActive.value ? 1 : 0)
      })
    }
    else {
      springTo(host.isActive.value ? 1 : 0)
    }
  }

  function cancelTracking(): void {
    releaseCapture()
    removeWindowListeners()
    isDragging.value = false
    pendingTouch = false
    activePointerId = null
    dragMoved = false
    pointerVelocityX = 0
    springTo(host.isActive.value ? 1 : 0)
  }

  function onGlobalPointerUp(e: PointerEvent): void {
    if (activePointerId === null || !isMatchingPointer(e))
      return
    finishPointerDrag(false)
  }

  function onGlobalPointerCancel(e: PointerEvent): void {
    if (activePointerId === null || !isMatchingPointer(e))
      return
    finishPointerDrag(true)
  }

  function onPointerDown(e: PointerEvent): void {
    if (isInteractionBlocked.value)
      return
    if (e.isPrimary === false)
      return
    if (e.pointerType !== 'touch' && e.button !== 0)
      return
    if (e.pointerType === 'mouse' && e.ctrlKey)
      return
    if (activePointerId !== null && typeof e.pointerId === 'number' && e.pointerId !== activePointerId)
      return

    activePointerId = typeof e.pointerId === 'number' ? e.pointerId : 0
    pendingTouch = e.pointerType === 'touch'
    dragStartX = e.clientX
    dragStartY = e.clientY
    lastClientX = e.clientX
    lastMoveTs = performance.now()
    pointerVelocityX = 0
    dragMoved = false
    dragOriginActive = host.isActive.value
    dragStartProgress = isSpringing.value ? visualProgress.value : (host.isActive.value ? 1 : 0)

    if (hasWindow()) {
      window.addEventListener('pointermove', onGlobalPointerMove)
      window.addEventListener('pointerup', onGlobalPointerUp)
      window.addEventListener('pointercancel', onGlobalPointerCancel)
    }
  }

  function consumeSuppressedClick(): boolean {
    if (!suppressNextClick)
      return false
    suppressNextClick = false
    clearSuppressTimer()
    return true
  }

  function startDarkModeObserver(): void {
    cleanupDarkMode?.()
    cleanupDarkMode = setupDarkModeObserver(() => host.rootRef.value, (dark) => {
      isDarkMode.value = dark
    })
  }

  function stopDarkModeObserver(): void {
    cleanupDarkMode?.()
    cleanupDarkMode = undefined
  }

  function stopAll(): void {
    clearSuppressTimer()
    suppressNextClick = false
    releaseCapture()
    removeWindowListeners()
    isDragging.value = false
    pendingTouch = false
    activePointerId = null
    dragMoved = false
    pointerVelocityX = 0
    snapTo(host.isActive.value ? 1 : 0)
  }

  return {
    isDarkMode,
    isDragging,
    isSpringing,
    hovered: liquidTouch.hovered,
    pressed: liquidTouch.pressed,
    glassActive,
    glassBox,
    glassRadius,
    glassLensProps,
    thumbStyle,
    trackStyle,
    snapTo,
    springTo,
    onPointerDown,
    consumeSuppressedClick,
    startDarkModeObserver,
    stopDarkModeObserver,
    stopAll,
  }
}
