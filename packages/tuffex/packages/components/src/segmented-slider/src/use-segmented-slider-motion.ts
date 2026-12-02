import type { ComputedRef, Ref } from 'vue'
import type { SliderThumbVariant } from '../../slider/src/types'
import type { SegmentedSliderSegment } from './types'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { stepSpring } from '../../../../utils/animation/spring'
import { hasWindow } from '../../../../utils/env'
import { createFrameLoop } from '../../../../utils/frame-loop'
import { useReducedMotion } from '../../../../utils/use-reduced-motion'
import { useLiquidTouch } from '../../touch-surface/src/use-liquid-touch'

export interface SegmentedSliderLensConfig {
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

export interface UseSegmentedSliderMotionHost {
  rootRef: Ref<HTMLElement | null>
  trackRef: Ref<HTMLElement | null>
  thumbBodyRef: Ref<HTMLElement | null>
  segments: ComputedRef<SegmentedSliderSegment[]>
  currentIndex: ComputedRef<number>
  disabled: ComputedRef<boolean>
  vertical: ComputedRef<boolean>
  thumbVariant: ComputedRef<SliderThumbVariant>
  onLiveSelect: (segment: SegmentedSliderSegment) => void
  onCommitSelect: (segment: SegmentedSliderSegment) => void
}

interface PendingDrag {
  pointerId: number
  isTouch: boolean
  startedOnButton: boolean
  startX: number
  startY: number
  ts: number
}

export const SEGMENTED_THUMB_WIDTH_PX = 26
export const SEGMENTED_THUMB_HEIGHT_PX = 22
export const SEGMENTED_THUMB_SIZE_PX = SEGMENTED_THUMB_HEIGHT_PX
export const SEGMENTED_SPRING = { stiffness: 380, damping: 30 } as const
const TOUCH_SLOP_PX = 6
const MOUSE_DRAG_SLOP_PX = 3
const RUBBERBAND_MAX_PX = 10
const RUBBERBAND_RESISTANCE = 0.35

export function resolveSegmentedSliderGlassLens(dark: boolean): SegmentedSliderLensConfig {
  return {
    bezel: 5.5,
    thickness: 14,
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

export function applySegmentedRubberband(overscrollPx: number, reducedMotion: boolean): number {
  if (overscrollPx === 0 || reducedMotion)
    return 0
  return Math.sign(overscrollPx)
    * RUBBERBAND_MAX_PX
    * Math.tanh((Math.abs(overscrollPx) * RUBBERBAND_RESISTANCE) / RUBBERBAND_MAX_PX)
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

export function useSegmentedSliderMotion(host: UseSegmentedSliderMotionHost) {
  const reducedMotion = useReducedMotion()
  const isDarkMode = ref(false)
  const isDragging = ref(false)
  const isSpringing = ref(false)
  const trackLengthPx = ref(0)
  const overshootPx = ref(0)
  const edgePullRatio = ref(0)

  const targetPercent = computed(() => {
    const count = host.segments.value.length
    if (count <= 1)
      return 0
    return (host.currentIndex.value / (count - 1)) * 100
  })

  const displayPercent = ref(targetPercent.value)
  const springVelocity = ref(0)
  const carrierSpeedPx = ref(0)
  let overshootVelocity = 0

  let pendingDrag: PendingDrag | null = null
  let activePointerId: number | null = null
  let lastPointerCoord = 0
  let lastPointerTs = 0
  let dragPreviewIndex = -1
  let suppressClick = false
  let suppressClickTimer: ReturnType<typeof setTimeout> | null = null
  let resizeObserver: ResizeObserver | null = null
  let cleanupDarkMode: (() => void) | undefined

  function measureTrack(): number {
    const el = host.trackRef.value
    if (!el)
      return 0
    const rect = el.getBoundingClientRect()
    const length = host.vertical.value ? rect.height : rect.width
    trackLengthPx.value = Number.isFinite(length) && length > 0 ? length : 0
    return trackLengthPx.value
  }

  function setupDarkModeObserver(): () => void {
    const sync = () => {
      isDarkMode.value = resolveDarkModeFromDom(host.rootRef.value)
    }
    sync()

    let observer: MutationObserver | null = null
    if (typeof MutationObserver !== 'undefined') {
      const targets = new Set<Element>()
      let cursor: Element | null = host.rootRef.value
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

  const springLoop = createFrameLoop((dt) => {
    if (reducedMotion.value || trackLengthPx.value <= 0) {
      snapToTarget()
      return false
    }

    const [nextPercent, nextVel] = stepSpring(
      displayPercent.value,
      springVelocity.value,
      targetPercent.value,
      SEGMENTED_SPRING,
      dt,
    )
    const [nextOvershoot, nextOverVel] = overshootPx.value !== 0
      ? stepSpring(overshootPx.value, overshootVelocity, 0, SEGMENTED_SPRING, dt)
      : [0, 0]

    const pxPerPercent = trackLengthPx.value / 100
    const distPx = Math.abs(targetPercent.value - nextPercent) * pxPerPercent
    const speedPx = Math.abs(nextVel) * pxPerPercent

    displayPercent.value = nextPercent
    springVelocity.value = nextVel
    if (Math.abs(nextOvershoot) < 0.1 && Math.abs(nextOverVel) < 4) {
      overshootPx.value = 0
      overshootVelocity = 0
    }
    else {
      overshootPx.value = nextOvershoot
      overshootVelocity = nextOverVel
    }
    edgePullRatio.value = Math.min(1, Math.abs(overshootPx.value) / RUBBERBAND_MAX_PX)
    carrierSpeedPx.value = speedPx

    if (distPx < 0.25 && speedPx < 6 && overshootPx.value === 0) {
      snapToTarget()
      return false
    }
    return true
  }, { maxStep: 1 / 30, firstStep: 1 / 60 })

  function snapToTarget(): void {
    springLoop.stop()
    displayPercent.value = targetPercent.value
    springVelocity.value = 0
    overshootPx.value = 0
    overshootVelocity = 0
    edgePullRatio.value = 0
    carrierSpeedPx.value = 0
    isSpringing.value = false
  }

  function animateToTarget(): void {
    if (isDragging.value)
      return
    const length = measureTrack()
    if (reducedMotion.value || length <= 0 || Math.abs(displayPercent.value - targetPercent.value) < 0.05) {
      snapToTarget()
      return
    }
    isSpringing.value = true
    springLoop.start()
  }

  const flightLift = computed(() => {
    if (host.disabled.value || reducedMotion.value || host.segments.value.length === 0)
      return 0
    if (isDragging.value)
      return 1
    if (!isSpringing.value)
      return 0
    const pxPerPercent = Math.max(1, trackLengthPx.value / 100)
    const distPx = Math.abs(targetPercent.value - displayPercent.value) * pxPerPercent
    return Math.min(1, Math.max(Math.min(1, distPx / 14), Math.min(1, carrierSpeedPx.value / 220)))
  })

  const touchTarget = computed(() =>
    !host.disabled.value && !reducedMotion.value && host.segments.value.length > 0
      ? host.thumbBodyRef.value
      : null,
  )

  const liquidTouch = useLiquidTouch(touchTarget, {
    trigger: host.trackRef,
    disabled: () => host.disabled.value || reducedMotion.value,
    externalLift: flightLift,
    hoverLift: () => {
      const variant = host.thumbVariant.value
      if (variant === 'refraction' || variant === 'glass')
        return 0.28
      return variant === 'blur' ? 0.24 : 0.2
    },
    pressGrow: () => {
      if (host.thumbVariant.value === 'solid')
        return 0.12
      return host.vertical.value ? 0.34 : 0.22
    },
    pressGrowY: () => {
      if (host.thumbVariant.value === 'solid')
        return 0.12
      return host.vertical.value ? 0.22 : 0.34
    },
    lean: () => (isDragging.value ? 0.04 : 0.12),
    maxLean: 4.5,
    stretch: () => (isDragging.value ? 0 : 0.00008),
    maxStretch: 0.1,
    swell: 0.012,
    stiffness: 320,
    damping: 30,
  })

  // Active translucent bead emerges strictly on press, drag, or spring travel —
  // never on idle hover (keeping the opaque white rest capsule legible) and never for `solid`.
  const motionActive = computed(() =>
    !host.disabled.value
    && !reducedMotion.value
    && host.segments.value.length > 0
    && (isDragging.value || liquidTouch.pressed.value || isSpringing.value),
  )

  const surfaceActive = computed(() =>
    motionActive.value && host.thumbVariant.value !== 'solid',
  )

  const glassActive = computed(() =>
    motionActive.value
    && (host.thumbVariant.value === 'glass' || host.thumbVariant.value === 'refraction'),
  )

  const glassBox = computed(() => (host.vertical.value
    ? { width: SEGMENTED_THUMB_HEIGHT_PX, height: SEGMENTED_THUMB_WIDTH_PX }
    : { width: SEGMENTED_THUMB_WIDTH_PX, height: SEGMENTED_THUMB_HEIGHT_PX }))

  const glassRadius = computed(() => Math.floor(Math.min(glassBox.value.width, glassBox.value.height) / 2))

  const glassLensProps = computed(() => resolveSegmentedSliderGlassLens(isDarkMode.value))

  const progressStyle = computed(() => {
    const clamped = Math.min(100, Math.max(0, displayPercent.value))
    const value = `${clamped}%`
    return host.vertical.value ? { height: value } : { width: value }
  })

  const thumbStyle = computed<Record<string, string>>(() => {
    const clamped = Math.min(100, Math.max(0, displayPercent.value))
    const stretch = !reducedMotion.value && (isDragging.value || isSpringing.value)
      ? 0.12 * Math.tanh(carrierSpeedPx.value / 900) + edgePullRatio.value * 0.08
      : 0

    let sx = 1
    let sy = 1
    if (stretch > 0.0005) {
      if (host.vertical.value) {
        sy = 1 + stretch
        sx = 1 / Math.sqrt(1 + stretch)
      }
      else {
        sx = 1 + stretch
        sy = 1 / Math.sqrt(1 + stretch)
      }
    }

    const scaleSuffix = stretch > 0.0005 ? ` scale(${sx.toFixed(4)}, ${sy.toFixed(4)})` : ''
    const over = overshootPx.value
    const style: Record<string, string> = host.vertical.value
      ? {
          left: '50%',
          bottom: `${clamped}%`,
          transform: `translate3d(-50%, calc(50% - ${over.toFixed(2)}px), 0)${scaleSuffix}`,
        }
      : {
          left: `${clamped}%`,
          top: '50%',
          transform: `translate3d(calc(-50% + ${over.toFixed(2)}px), -50%, 0)${scaleSuffix}`,
        }
    return style
  })

  function removeWindowListeners(): void {
    if (typeof window === 'undefined')
      return
    window.removeEventListener('pointermove', onWindowPointerMove)
    window.removeEventListener('pointerup', onWindowPointerUp)
    window.removeEventListener('pointercancel', onWindowPointerCancel)
  }

  function pointerToPosition(clientX: number, clientY: number) {
    const track = host.trackRef.value
    if (!track)
      return null
    const rect = track.getBoundingClientRect()
    const length = host.vertical.value ? rect.height : rect.width
    if (!(length > 0))
      return null
    trackLengthPx.value = length

    const rawOffset = host.vertical.value ? rect.bottom - clientY : clientX - rect.left
    const clampedPx = Math.min(length, Math.max(0, rawOffset))
    const overscroll = rawOffset < 0 ? rawOffset : rawOffset > length ? rawOffset - length : 0
    const percent = (clampedPx / length) * 100
    const count = host.segments.value.length
    const nearestIndex = count > 1 ? Math.round((clampedPx / length) * (count - 1)) : 0
    return { percent, overscroll, nearestIndex }
  }

  function beginDrag(clientX: number, clientY: number, ts: number): void {
    springLoop.stop()
    isSpringing.value = false
    isDragging.value = true
    dragPreviewIndex = host.currentIndex.value
    lastPointerCoord = host.vertical.value ? clientY : clientX
    lastPointerTs = ts
    carrierSpeedPx.value = 0
    updateDrag(clientX, clientY, ts)
  }

  function updateDrag(clientX: number, clientY: number, ts: number): void {
    const pos = pointerToPosition(clientX, clientY)
    if (!pos)
      return

    const coord = host.vertical.value ? clientY : clientX
    const dt = Math.max((ts - lastPointerTs) / 1000, 0.001)
    if (lastPointerTs > 0 && dt < 0.1)
      carrierSpeedPx.value = Math.abs(coord - lastPointerCoord) / dt
    lastPointerCoord = coord
    lastPointerTs = ts

    displayPercent.value = pos.percent
    const rubber = applySegmentedRubberband(pos.overscroll, reducedMotion.value)
    overshootPx.value = rubber
    edgePullRatio.value = Math.min(1, Math.abs(rubber) / RUBBERBAND_MAX_PX)

    if (pos.nearestIndex !== dragPreviewIndex) {
      dragPreviewIndex = pos.nearestIndex
      const seg = host.segments.value[pos.nearestIndex]
      if (seg)
        host.onLiveSelect(seg)
    }
  }

  function markSuppressClick(): void {
    suppressClick = true
    if (suppressClickTimer)
      clearTimeout(suppressClickTimer)
    suppressClickTimer = setTimeout(() => {
      suppressClick = false
      suppressClickTimer = null
    }, 64)
  }

  function endDrag(cancelled: boolean): void {
    const wasDragging = isDragging.value
    isDragging.value = false
    pendingDrag = null
    activePointerId = null
    removeWindowListeners()

    if (!wasDragging)
      return

    markSuppressClick()
    if (!cancelled && dragPreviewIndex >= 0) {
      const seg = host.segments.value[dragPreviewIndex]
      if (seg)
        host.onCommitSelect(seg)
    }
    dragPreviewIndex = -1
    animateToTarget()
  }

  function onWindowPointerMove(e: PointerEvent): void {
    if (activePointerId != null && typeof e.pointerId === 'number' && e.pointerId !== activePointerId)
      return

    const now = performance.now()
    if (pendingDrag) {
      const dx = Math.abs(e.clientX - pendingDrag.startX)
      const dy = Math.abs(e.clientY - pendingDrag.startY)
      const primaryDelta = host.vertical.value ? dy : dx
      const crossDelta = host.vertical.value ? dx : dy
      const slop = pendingDrag.isTouch ? TOUCH_SLOP_PX : MOUSE_DRAG_SLOP_PX

      if (primaryDelta < slop && crossDelta < slop)
        return

      if (pendingDrag.isTouch && crossDelta > primaryDelta * 1.15) {
        // Yield to native page scrolling (`touch-action: pan-y` / `pan-x`).
        pendingDrag = null
        activePointerId = null
        removeWindowListeners()
        return
      }

      const start = pendingDrag
      pendingDrag = null
      beginDrag(e.clientX, e.clientY, start.ts)
      return
    }

    if (isDragging.value)
      updateDrag(e.clientX, e.clientY, now)
  }

  function onWindowPointerUp(e: PointerEvent): void {
    if (activePointerId != null && typeof e.pointerId === 'number' && e.pointerId !== activePointerId)
      return

    if (pendingDrag) {
      const startedOnButton = pendingDrag.startedOnButton
      pendingDrag = null
      activePointerId = null
      removeWindowListeners()
      if (!startedOnButton) {
        const pos = pointerToPosition(e.clientX, e.clientY)
        const seg = pos ? host.segments.value[pos.nearestIndex] : undefined
        if (seg) {
          host.onLiveSelect(seg)
          host.onCommitSelect(seg)
        }
      }
      return
    }

    endDrag(false)
  }

  function onWindowPointerCancel(e: PointerEvent): void {
    if (activePointerId != null && typeof e.pointerId === 'number' && e.pointerId !== activePointerId)
      return
    if (pendingDrag) {
      pendingDrag = null
      activePointerId = null
      removeWindowListeners()
      return
    }
    endDrag(true)
  }

  function onTrackPointerDown(e: PointerEvent): void {
    if (host.disabled.value || host.segments.value.length <= 1)
      return
    if (e.pointerType === 'mouse' && (e.button !== 0 || e.ctrlKey))
      return
    if (activePointerId != null && typeof e.pointerId === 'number' && e.pointerId !== activePointerId)
      return

    measureTrack()
    const targetEl = e.target instanceof Element ? e.target : null
    const startedOnButton = Boolean(targetEl?.closest('.tx-segmented-slider__segment'))
    pendingDrag = {
      pointerId: typeof e.pointerId === 'number' ? e.pointerId : -1,
      isTouch: e.pointerType === 'touch',
      startedOnButton,
      startX: e.clientX,
      startY: e.clientY,
      ts: performance.now(),
    }
    activePointerId = typeof e.pointerId === 'number' ? e.pointerId : null
    window.addEventListener('pointermove', onWindowPointerMove)
    window.addEventListener('pointerup', onWindowPointerUp)
    window.addEventListener('pointercancel', onWindowPointerCancel)
  }

  function shouldSuppressClick(): boolean {
    if (!suppressClick)
      return false
    suppressClick = false
    if (suppressClickTimer) {
      clearTimeout(suppressClickTimer)
      suppressClickTimer = null
    }
    return true
  }

  watch(targetPercent, () => {
    animateToTarget()
  })

  watch(reducedMotion, (reduced) => {
    if (reduced)
      snapToTarget()
  })

  onMounted(() => {
    cleanupDarkMode = setupDarkModeObserver()
    measureTrack()
    if (host.trackRef.value && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        measureTrack()
      })
      resizeObserver.observe(host.trackRef.value)
    }
  })

  onBeforeUnmount(() => {
    springLoop.stop()
    removeWindowListeners()
    resizeObserver?.disconnect()
    resizeObserver = null
    cleanupDarkMode?.()
    cleanupDarkMode = undefined
    if (suppressClickTimer) {
      clearTimeout(suppressClickTimer)
      suppressClickTimer = null
    }
  })

  return {
    isDarkMode,
    isDragging,
    isSpringing,
    surfaceActive,
    glassActive,
    glassBox,
    glassRadius,
    glassLensProps,
    hovered: liquidTouch.hovered,
    pressed: liquidTouch.pressed,
    progressStyle,
    thumbStyle,
    onTrackPointerDown,
    shouldSuppressClick,
  }
}
