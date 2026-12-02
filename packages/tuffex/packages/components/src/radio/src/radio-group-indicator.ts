import type { ComponentPublicInstance, ComputedRef, Ref } from 'vue'
import type { TxRadioGroupProps, TxRadioType } from './types'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { stepSpring } from '../../../../utils/animation/spring'
import { hasWindow } from '../../../../utils/env'
import { useJellyIndicator } from '../../../../utils/use-jelly-indicator'
import { useLiquidTouch } from '../../touch-surface/src/use-liquid-touch'

type ElementOrComponent = HTMLElement | ComponentPublicInstance | null

interface UseRadioGroupIndicatorOptions {
  props: Readonly<TxRadioGroupProps>
  groupRef: Ref<HTMLElement | null>
  type: Ref<TxRadioType>
  useRefractionIndicator: ComputedRef<boolean>
  useGlassIndicator: ComputedRef<boolean>
  useBlurIndicator: ComputedRef<boolean>
  refractionSurfaceRef: Ref<ElementOrComponent>
  glassSurfaceRef: Ref<HTMLElement | null>
  blurSurfaceRef: Ref<HTMLElement | null>
  plainIndicatorRef: Ref<HTMLElement | null>
  hitRef: Ref<HTMLElement | null>
  disabled: Ref<boolean>
  /** Arrows move focus without choosing, and the indicator cannot be dragged. */
  readonly?: Ref<boolean>
  modelValue: ComputedRef<unknown>
  commitPendingModelValue: () => void
}

interface PendingTouchDrag {
  pointerId: number
  target: HTMLElement
  startX: number
  startY: number
  ts: number
}

const DEFAULT_SPRING_STIFFNESS = 110
const DEFAULT_SPRING_DAMPING = 12
const LIQUID_SPRING_STIFFNESS = 360
const LIQUID_SPRING_DAMPING = 30
const CRISP_GLIDE_STIFFNESS = 480
const CRISP_GLIDE_DAMPING = 44
const TOUCH_SLOP_PX = 6
const RUBBERBAND_MAX_PX = 10
const RUBBERBAND_RESISTANCE = 0.35
const overscan = 0

function hiddenStyle(): Record<string, string> {
  return { opacity: '0' }
}

function formatPx(value: number): string {
  const rounded = Math.round(value * 100) / 100
  return `${Object.is(rounded, -0) ? 0 : rounded}px`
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

export function useRadioGroupIndicator(options: UseRadioGroupIndicatorOptions) {
  const {
    props,
    groupRef,
    type,
    useRefractionIndicator,
    useGlassIndicator,
    useBlurIndicator,
    refractionSurfaceRef,
    glassSurfaceRef,
    blurSurfaceRef,
    plainIndicatorRef,
    hitRef,
    disabled,
    readonly,
    modelValue,
    commitPendingModelValue,
  } = options

  const isElastic = computed(() => props.elastic ?? true)
  const useCrystalSurface = computed(() => useRefractionIndicator.value || useGlassIndicator.value)
  const useLiquidSurface = computed(() => useCrystalSurface.value || useBlurIndicator.value)

  const engine = useJellyIndicator({
    axis: 'x',
    material: () => (isElastic.value ? 'jelly' : 'glide'),
    integrate: stepSpring,
    glide: () => {
      const stiffness = props.stiffness ?? CRISP_GLIDE_STIFFNESS
      const minCriticalDamping = Math.ceil(2 * Math.sqrt(Math.max(1, stiffness)))
      const damping = props.damping != null
        ? Math.max(props.damping, minCriticalDamping)
        : (props.stiffness != null ? minCriticalDamping : CRISP_GLIDE_DAMPING)
      return { stiffness, damping, lag: 0 }
    },
    elastic: () => isElastic.value,
    stiffness: () => props.stiffness ?? (useLiquidSurface.value ? LIQUID_SPRING_STIFFNESS : DEFAULT_SPRING_STIFFNESS),
    damping: () => props.damping ?? (useLiquidSurface.value ? LIQUID_SPRING_DAMPING : DEFAULT_SPRING_DAMPING),
    onSettle: commitPendingModelValue,
  })

  const indicatorVisible = engine.visible
  const currentRect = engine.rect
  const isDragging = engine.dragging
  const motionPhase = engine.phase
  const motionActive = engine.moving

  const dragLockY = ref<number | null>(null)
  const edgePullRatio = ref(0)
  const isDarkMode = ref(false)
  // Stable layout box fed to GPU carriers & TxGlassSurface so lens refraction maps and layers never thrash mid-flight.
  const glassBox = shallowRef<{ width: number, height: number }>({ width: 1, height: 1 })
  let glassBoxInitialized = false

  let indicatorRaf: number | null = null
  let pendingAnimate = false
  let lastPointer = { x: 0, y: 0, ts: 0 }
  let lastPointerVelocity = { x: 0, y: 0 }
  let pendingTouch: PendingTouchDrag | null = null
  let activePointerId: number | null = null
  let dragStartPointerX = 0
  let dragMoved = false
  let cleanupDarkMode: (() => void) | undefined
  let resizeObserver: ResizeObserver | null = null

  function syncGlassBox(rect: { width: number, height: number }, force = false): void {
    const nextWidth = Math.max(1, Math.round(rect.width))
    const nextHeight = Math.max(1, Math.round(rect.height))
    if (rect.width <= 0 || rect.height <= 0)
      return
    if (
      force
      || !glassBoxInitialized
      || Math.abs(nextWidth - glassBox.value.width) >= 1
      || Math.abs(nextHeight - glassBox.value.height) >= 1
    ) {
      glassBoxInitialized = true
      glassBox.value = { width: nextWidth, height: nextHeight }
    }
  }

  watch(
    [indicatorVisible, motionActive, isDragging, () => engine.target.value, () => currentRect.value],
    ([visible, moving, dragging, targetRect, rect]) => {
      if (!visible) {
        glassBoxInitialized = false
        return
      }
      if (!glassBoxInitialized) {
        syncGlassBox(rect.width > 0 ? rect : targetRect, true)
        return
      }
      if (!moving && !dragging && Math.abs(rect.width - targetRect.width) < 1 && Math.abs(rect.height - targetRect.height) < 1)
        syncGlassBox(targetRect.width > 0 ? targetRect : rect)
    },
  )

  const activeTouchTarget = computed<ElementOrComponent>(() => {
    if (useRefractionIndicator.value)
      return refractionSurfaceRef.value
    if (useGlassIndicator.value)
      return glassSurfaceRef.value
    if (useBlurIndicator.value)
      return blurSurfaceRef.value
    return plainIndicatorRef.value
  })

  const motionFlightLift = computed(() => {
    if (type.value !== 'button' || !indicatorVisible.value || engine.reducedMotion.value)
      return 0
    if (isDragging.value)
      return 1
    if (!motionActive.value || motionPhase.value === 'sink')
      return 0

    const dist = Math.abs(engine.target.value.x - currentRect.value.x)
    const speed = Math.abs(engine.velocity.value.x)
    // Blur tapers slightly earlier on approach so its frosted veil dissolves cleanly right into the rest pill.
    const distDiv = useBlurIndicator.value ? 14 : 8
    const speedDiv = useBlurIndicator.value ? 160 : 110
    const distLift = Math.min(1, dist / distDiv)
    const speedLift = Math.min(1, speed / speedDiv)
    return Math.min(1, Math.max(distLift, speedLift))
  })

  const liquidTouch = useLiquidTouch(activeTouchTarget, {
    trigger: hitRef,
    disabled: () => type.value !== 'button' || disabled.value || !!readonly?.value || engine.reducedMotion.value,
    externalLift: motionFlightLift,
    // Hover gives liquid surfaces a subtle 0.28 lift inside the 36px bar; press/drag/slide lifts to 1.0 with vertical overhang.
    hoverLift: () => {
      if (useBlurIndicator.value || useCrystalSurface.value)
        return 0.28
      return isElastic.value ? 0.3 : 0.35
    },
    pressGrow: () => {
      if (useCrystalSurface.value)
        return isElastic.value ? 0.22 : 0.14
      if (useBlurIndicator.value)
        return isElastic.value ? 0.18 : 0.12
      return isElastic.value ? 0 : 0.045
    },
    // Swollen height overhangs the 36px outer bar (+2.4px top & bottom) without turning the indicator boxy.
    pressGrowY: () => {
      if (useCrystalSurface.value)
        return isElastic.value ? 0.46 : 0.36
      if (useBlurIndicator.value)
        return isElastic.value ? 0.4 : 0.32
      return undefined
    },
    lean: () => {
      if (!isElastic.value)
        return 0
      if (useBlurIndicator.value)
        return isDragging.value ? 0.04 : 0.08
      if (useCrystalSurface.value)
        return isDragging.value ? 0.04 : 0.12
      return isDragging.value ? 0 : 0.06
    },
    maxLean: () => {
      if (!isElastic.value)
        return 0
      if (useBlurIndicator.value)
        return 4
      return useCrystalSurface.value ? 5 : 3
    },
    stretch: () => {
      if (!isElastic.value || isDragging.value || !useCrystalSurface.value)
        return 0
      return 0.00008
    },
    maxStretch: () => (useCrystalSurface.value ? 0.1 : 0.08),
    swell: () => {
      if (!isElastic.value || !useLiquidSurface.value)
        return 0
      return useCrystalSurface.value ? 0.01 : 0.008
    },
    stiffness: () => (useLiquidSurface.value || !isElastic.value ? 480 : 420),
    damping: () => (isElastic.value ? 36 : 44),
  })

  const activeMotionEngaged = computed(() =>
    indicatorVisible.value
    && !engine.reducedMotion.value
    && (isDragging.value || liquidTouch.pressed.value || (motionActive.value && motionPhase.value !== 'sink')),
  )

  // Optical refraction (frost=0) emerges on hover/press/drag/travel; CSS glass and blur keep the rest pill crisp on idle hover
  // and switch cleanly into full translucent/frosted swell on press/drag/travel.
  const refractionActive = computed(() =>
    useRefractionIndicator.value
    && (activeMotionEngaged.value || (indicatorVisible.value && !engine.reducedMotion.value && liquidTouch.hovered.value)),
  )
  const glassActive = computed(() => useGlassIndicator.value && activeMotionEngaged.value)
  const blurActive = computed(() => useBlurIndicator.value && activeMotionEngaged.value)
  const liquidSurfaceActive = computed(() => refractionActive.value || glassActive.value || blurActive.value)

  function setupDarkModeObserver(): (() => void) | undefined {
    const sync = () => {
      isDarkMode.value = resolveDarkModeFromDom(groupRef.value)
    }
    sync()

    let observer: MutationObserver | null = null
    if (typeof MutationObserver !== 'undefined') {
      const targets = new Set<Element>()
      let cursor: Element | null = groupRef.value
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
        for (const node of targets) {
          observer.observe(node, { attributes: true, attributeFilter: ['class', 'data-theme'] })
        }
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

  const outlineStyle = computed<Record<string, string>>(() => {
    if (!indicatorVisible.value || motionActive.value || liquidSurfaceActive.value)
      return hiddenStyle()

    const { width, height, x, y } = currentRect.value
    return {
      opacity: '1',
      width: `${width}px`,
      height: `${height}px`,
      transform: `translate3d(${x}px, ${y}px, 0)`,
    }
  })

  function buildLiquidCarrierStyle(): Record<string, string> {
    if (!indicatorVisible.value)
      return hiddenStyle()

    const { width, height, x, y } = currentRect.value
    const baseW = Math.max(1, glassBox.value.width)
    const baseH = Math.max(1, glassBox.value.height)
    const widthRatio = width > 0 ? width / baseW : 1
    const heightRatio = height > 0 ? height / baseH : 1
    const tx = x + (width - baseW) / 2
    const ty = y + (height - baseH) / 2

    let velScaleX = 1
    let velScaleY = 1

    if (!engine.reducedMotion.value && isElastic.value) {
      const speed = Math.abs(engine.velocity.value.x)
      const stretch = (motionActive.value || isDragging.value) ? 0.12 * Math.tanh(speed / 900) : 0
      const pullStretch = isDragging.value ? edgePullRatio.value * 0.07 : 0
      const totalStretch = stretch + pullStretch
      if (totalStretch > 0.0005) {
        velScaleX = 1 + totalStretch
        velScaleY = 1 / Math.sqrt(1 + totalStretch)
      }
      const impact = engine.impact.value
      if (impact > 0.01) {
        const squash = Math.min(0.055, impact * 0.05)
        velScaleX *= 1 - squash
        velScaleY *= 1 + squash * 0.65
      }
    }

    const sx = Math.max(0.5, widthRatio * velScaleX)
    const sy = Math.max(0.5, heightRatio * velScaleY)

    return {
      width: `${baseW}px`,
      height: `${baseH}px`,
      transform: `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`,
    }
  }

  const refractionCarrierStyle = computed<Record<string, string>>(() => buildLiquidCarrierStyle())
  const glassCarrierStyle = computed<Record<string, string>>(() => buildLiquidCarrierStyle())
  const blurCarrierStyle = computed<Record<string, string>>(() => buildLiquidCarrierStyle())

  const blurSurfaceStyle = computed<Record<string, string>>(() => {
    const effective = Math.min(12, Math.max(0, props.blurAmount ?? 1))
    return {
      '--tx-radio-blur-radius': `${effective}px`,
    }
  })

  // Match concentric rounded-rect silhouette (`12px - 3px = 9px`, capped by half-height before layout).
  const glassRadius = computed(() => Math.min(12, Math.round(glassBox.value.height / 2)))

  // Achromatic high-refraction edge optics calibrated for a 28px indicator:
  // strong curved bending along the 6px outer lips with a 16px readable magnified center and zero neon RGB fringes.
  const glassLensProps = computed(() => {
    const dark = isDarkMode.value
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
  })

  const plainIndicatorStyle = computed<Record<string, string>>(() => {
    if (!indicatorVisible.value)
      return hiddenStyle()

    const { width, height, x, y } = currentRect.value
    const baseW = Math.max(1, glassBox.value.width)
    const baseH = Math.max(1, glassBox.value.height)
    const widthRatio = width > 0 ? width / baseW : 1
    const heightRatio = height > 0 ? height / baseH : 1
    const tx = x + (width - baseW) / 2
    const ty = y + (height - baseH) / 2

    if (useLiquidSurface.value) {
      const hidden = liquidSurfaceActive.value
      const transform = Math.abs(widthRatio - 1) < 0.0005 && Math.abs(heightRatio - 1) < 0.0005
        ? `translate3d(${formatPx(tx)}, ${formatPx(ty)}, 0)`
        : `translate3d(${formatPx(tx)}, ${formatPx(ty)}, 0) scale(${widthRatio.toFixed(4)}, ${heightRatio.toFixed(4)})`
      return {
        opacity: hidden ? '0' : '1',
        width: `${baseW}px`,
        height: `${baseH}px`,
        transform,
      }
    }

    const jelly = isElastic.value ? engine.scale.value : { scaleX: 1, scaleY: 1 }
    const sx = Math.max(0.5, widthRatio * jelly.scaleX)
    const sy = Math.max(0.5, heightRatio * jelly.scaleY)
    const isUnitScale = Math.abs(sx - 1) < 0.0005 && Math.abs(sy - 1) < 0.0005
    return {
      opacity: '1',
      width: `${baseW}px`,
      height: `${baseH}px`,
      transform: isUnitScale
        ? `translate3d(${formatPx(tx)}, ${formatPx(ty)}, 0)`
        : `translate3d(${formatPx(tx)}, ${formatPx(ty)}, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`,
    }
  })

  const hitStyle = computed<Record<string, string>>(() => {
    if (!indicatorVisible.value)
      return hiddenStyle()

    const { width, height, x, y } = currentRect.value
    return {
      opacity: '0',
      width: `${width}px`,
      height: `${height}px`,
      transform: `translate3d(${x}px, ${y}px, 0)`,
    }
  })

  function updateIndicator(animate: boolean) {
    if (type.value !== 'button')
      return
    const root = groupRef.value
    if (!root)
      return

    const checked = root.querySelector<HTMLElement>('.tx-radio.tx-radio--button.is-checked')
    if (!checked) {
      engine.moveTo(null)
      return
    }

    // The indicator is absolutely positioned inside the group's *padding* box,
    // but both rects here are border boxes. The group's 1px border would
    // otherwise push the indicator 1px down and right of the button it covers.
    const rootRect = root.getBoundingClientRect()
    const rect = checked.getBoundingClientRect()
    const left = rect.left - rootRect.left - root.clientLeft
    const top = rect.top - rootRect.top - root.clientTop

    const nextRect = {
      width: rect.width + overscan * 2,
      height: rect.height + overscan * 2,
      x: left - overscan,
      y: top - overscan,
    }

    if (!glassBoxInitialized)
      syncGlassBox(nextRect, true)

    engine.moveTo(nextRect, { animate })
  }

  // A selection travels; a mount, a resize or a type switch lands in place.
  // Requests coalesce into one frame, and travel wins if any of them asked for it.
  function queueUpdateIndicator(animate: boolean) {
    pendingAnimate = pendingAnimate || animate
    if (indicatorRaf != null)
      cancelAnimationFrame(indicatorRaf)
    indicatorRaf = requestAnimationFrame(() => {
      indicatorRaf = null
      const shouldAnimate = pendingAnimate
      pendingAnimate = false
      updateIndicator(shouldAnimate)
    })
  }

  function onResize() {
    queueUpdateIndicator(false)
  }

  function getEnabledButtonRadios(root: HTMLElement): HTMLButtonElement[] {
    return Array.from(root.querySelectorAll<HTMLButtonElement>('button.tx-radio.tx-radio--button:not([disabled])'))
  }

  function measureTrackBounds(root: HTMLElement, pillWidth: number): { minX: number, maxX: number } {
    const radios = getEnabledButtonRadios(root)
    const fallbackMax = Math.max(0, root.clientWidth - pillWidth)
    if (radios.length === 0)
      return { minX: 0, maxX: fallbackMax }

    const rootRect = root.getBoundingClientRect()
    let leftMost = Infinity
    let rightMost = -Infinity
    for (const radio of radios) {
      const rect = radio.getBoundingClientRect()
      if (rect.width <= 0)
        continue
      const left = rect.left - rootRect.left - root.clientLeft
      leftMost = Math.min(leftMost, left)
      rightMost = Math.max(rightMost, left + rect.width)
    }
    if (!Number.isFinite(leftMost) || !Number.isFinite(rightMost))
      return { minX: 0, maxX: fallbackMax }

    const minX = Math.max(0, leftMost)
    const maxX = Math.max(minX, rightMost - pillWidth)
    return { minX, maxX }
  }

  function findClosestEnabledRadio(root: HTMLElement, centerX: number): { radio: HTMLButtonElement | null, width: number } {
    const radios = getEnabledButtonRadios(root)
    const rootRect = root.getBoundingClientRect()
    let closest: HTMLButtonElement | null = null
    let closestWidth = 0
    let minDist = Infinity
    for (const radio of radios) {
      const rect = radio.getBoundingClientRect()
      const radioCenterX = rect.left - rootRect.left - root.clientLeft + rect.width / 2
      const dist = Math.abs(radioCenterX - centerX)
      if (dist < minDist) {
        minDist = dist
        closest = radio
        closestWidth = rect.width
      }
    }
    return { radio: closest, width: closestWidth }
  }

  function applyRubberband(overscroll: number): number {
    if (overscroll === 0 || engine.reducedMotion.value)
      return 0
    return Math.sign(overscroll) * RUBBERBAND_MAX_PX * Math.tanh((Math.abs(overscroll) * RUBBERBAND_RESISTANCE) / RUBBERBAND_MAX_PX)
  }

  function removeDragListeners() {
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerCancel)
  }

  function beginDrag(target: HTMLElement, pointerId: number, clientX: number, clientY: number, ts: number) {
    target.setPointerCapture?.(pointerId)
    dragLockY.value = currentRect.value.y || engine.target.value.y || 0
    activePointerId = pointerId
    dragStartPointerX = clientX
    dragMoved = false
    edgePullRatio.value = 0
    engine.grab()
    lastPointer = { x: clientX, y: clientY, ts }
    lastPointerVelocity = { x: 0, y: 0 }
  }

  function cancelPendingTouch() {
    pendingTouch = null
    activePointerId = null
    edgePullRatio.value = 0
    removeDragListeners()
  }

  function onPointerMove(e: PointerEvent) {
    if (activePointerId !== null && e.pointerId !== activePointerId)
      return

    if (pendingTouch) {
      const dx = Math.abs(e.clientX - pendingTouch.startX)
      const dy = Math.abs(e.clientY - pendingTouch.startY)
      if (dx < TOUCH_SLOP_PX && dy < TOUCH_SLOP_PX)
        return
      if (dy > dx * 1.15) {
        // Vertical pan belongs to page scrolling (`touch-action: pan-y`).
        cancelPendingTouch()
        return
      }
      const pending = pendingTouch
      pendingTouch = null
      beginDrag(pending.target, pending.pointerId, pending.startX, pending.startY, pending.ts)
    }

    if (!isDragging.value)
      return

    if (Math.abs(e.clientX - dragStartPointerX) > 2)
      dragMoved = true

    const now = performance.now()
    const dt = Math.max((now - lastPointer.ts) / 1000, 0.001)
    lastPointerVelocity = {
      x: (e.clientX - lastPointer.x) / dt,
      y: (e.clientY - lastPointer.y) / dt,
    }
    lastPointer = { x: e.clientX, y: e.clientY, ts: now }

    const root = groupRef.value
    if (!root)
      return

    const r = root.getBoundingClientRect()
    const target = engine.target.value
    let width = currentRect.value.width || target.width || 0
    const height = currentRect.value.height || target.height || 0

    // Padding-box coordinates, like `updateIndicator`: the origin sits inside
    // the border and the travel is the client box, not the border box.
    const unclampedX = e.clientX - (r.left + root.clientLeft) - width / 2
    const bounds = measureTrackBounds(root, width)

    const clampedX = Math.min(Math.max(unclampedX, bounds.minX), bounds.maxX)
    const overscroll = unclampedX < bounds.minX
      ? unclampedX - bounds.minX
      : unclampedX > bounds.maxX
        ? unclampedX - bounds.maxX
        : 0

    let px = clampedX
    if (isElastic.value && overscroll !== 0 && !engine.reducedMotion.value) {
      const rubber = applyRubberband(overscroll)
      px = clampedX + rubber
      edgePullRatio.value = Math.min(1, Math.abs(rubber) / RUBBERBAND_MAX_PX)
    }
    else {
      edgePullRatio.value = 0
    }

    if (!engine.reducedMotion.value) {
      const closest = findClosestEnabledRadio(root, px + width / 2)
      if (closest.width > 0 && Math.abs(closest.width - width) > 0.5) {
        const nextWidth = width + (closest.width - width) * (1 - Math.exp(-16 * dt))
        px += (width - nextWidth) / 2
        width = nextWidth
      }
    }

    const baseY = dragLockY.value ?? (currentRect.value.y || target.y || 0)
    const py = Math.min(Math.max(baseY, 0), Math.max(0, root.clientHeight - height))

    engine.drag(
      { x: px, y: py, width: Math.max(0, width), height: Math.max(0, height) },
      { x: lastPointerVelocity.x, y: 0 },
      { atEdge: overscroll !== 0 || clampedX === bounds.minX || clampedX === bounds.maxX },
    )
  }

  function endDrag(cancelled = false) {
    if (!isDragging.value)
      return

    dragLockY.value = null
    edgePullRatio.value = 0
    activePointerId = null
    engine.release(cancelled || !isElastic.value ? { x: 0, y: 0 } : { x: lastPointerVelocity.x, y: 0 })

    const root = groupRef.value
    if (root && !cancelled) {
      const currentCenterX = currentRect.value.x + currentRect.value.width / 2
      const { radio: closest } = findClosestEnabledRadio(root, currentCenterX)
      if (closest && closest.getAttribute('aria-checked') !== 'true') {
        closest.click()
      }
      else if (closest && !dragMoved) {
        closest.focus({ preventScroll: true })
      }
    }

    removeDragListeners()
    queueUpdateIndicator(true)
  }

  function onPointerUp(e: PointerEvent) {
    if (activePointerId !== null && e.pointerId !== activePointerId)
      return
    if (pendingTouch) {
      cancelPendingTouch()
      const checked = groupRef.value?.querySelector<HTMLButtonElement>('button.tx-radio.tx-radio--button.is-checked')
      checked?.focus({ preventScroll: true })
      return
    }
    endDrag(false)
  }

  function onPointerCancel(e: PointerEvent) {
    if (activePointerId !== null && e.pointerId !== activePointerId)
      return
    if (pendingTouch) {
      cancelPendingTouch()
      return
    }
    endDrag(true)
  }

  function onPointerDown(e: PointerEvent) {
    if (type.value !== 'button')
      return
    if (disabled.value || readonly?.value)
      return
    if (e.pointerType !== 'touch' && e.button !== 0)
      return
    if (e.pointerType === 'mouse' && e.ctrlKey)
      return
    if (!indicatorVisible.value)
      return
    if (activePointerId !== null && e.pointerId !== activePointerId)
      return

    const target = e.currentTarget as HTMLElement | null
    if (!target)
      return

    const now = performance.now()
    if (e.pointerType === 'touch') {
      // Wait for horizontal drag intent before capturing so vertical scroll stays native.
      pendingTouch = {
        pointerId: e.pointerId,
        target,
        startX: e.clientX,
        startY: e.clientY,
        ts: now,
      }
      activePointerId = e.pointerId
      dragMoved = false
    }
    else {
      beginDrag(target, e.pointerId, e.clientX, e.clientY, now)
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
  }

  function getEnabledRadios(): HTMLButtonElement[] {
    const root = groupRef.value
    if (!root)
      return []
    return Array.from(root.querySelectorAll<HTMLButtonElement>('button.tx-radio[role="radio"]:not([disabled])'))
  }

  function resolveKeyboardTargetIndex(key: string, currentIndex: number, count: number): number {
    if (count <= 0)
      return -1
    if (key === 'Home')
      return 0
    if (key === 'End')
      return count - 1
    if (key === 'ArrowRight' || key === 'ArrowDown')
      return currentIndex >= 0 ? (currentIndex + 1) % count : 0
    if (key === 'ArrowLeft' || key === 'ArrowUp')
      return currentIndex >= 0 ? (currentIndex - 1 + count) % count : count - 1
    return -1
  }

  function onKeydown(e: KeyboardEvent) {
    if (disabled.value)
      return

    if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(e.key))
      return

    const radios = getEnabledRadios()
    if (radios.length <= 0)
      return

    e.preventDefault()
    const activeElement = document.activeElement
    // Read-only, focus walks the radios while the choice stays where it is.
    const focusedIndex = readonly?.value ? radios.findIndex(radio => radio === activeElement) : -1
    const currentIndex = focusedIndex >= 0
      ? focusedIndex
      : radios.findIndex((radio) => {
          return radio.getAttribute('aria-checked') === 'true' || radio === activeElement
        })
    const nextIndex = resolveKeyboardTargetIndex(e.key, currentIndex, radios.length)
    const next = nextIndex >= 0 ? radios[nextIndex] : undefined
    if (!next)
      return

    next.focus()
    if (!readonly?.value)
      next.click()
  }

  onMounted(async () => {
    cleanupDarkMode = setupDarkModeObserver()
    await nextTick()
    queueUpdateIndicator(false)
    // Watch the group, not the window. Its box changes without the window doing
    // so: a scrollbar appearing in a sidebar narrows it, a late stylesheet or web
    // font reflows its buttons. An indicator measured against the old box then
    // sits beside its button or past the track's edge.
    const root = groupRef.value
    if (root && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(onResize)
      resizeObserver.observe(root)
    }
  })

  const lensSplitActive = computed(() =>
    type.value === 'button' && indicatorVisible.value && (isDragging.value || motionActive.value),
  )

  let cachedSplitButtons: Array<{ el: HTMLButtonElement, left: number, width: number }> = []

  function clearLensInkSplit(): void {
    const root = groupRef.value
    const targets = cachedSplitButtons.length > 0
      ? cachedSplitButtons.map(item => item.el)
      : (root ? Array.from(root.querySelectorAll<HTMLButtonElement>('button.tx-radio.tx-radio--button.is-lens-split')) : [])
    for (const el of targets) {
      el.classList.remove('is-lens-split', 'is-lens-covered')
      el.style.removeProperty('--tx-lens-s')
      el.style.removeProperty('--tx-lens-e')
    }
    cachedSplitButtons = []
  }

  function cacheSplitButtons(): void {
    const root = groupRef.value
    if (!root) {
      cachedSplitButtons = []
      return
    }
    const rootRect = root.getBoundingClientRect()
    cachedSplitButtons = getEnabledButtonRadios(root).map((el) => {
      const rect = el.getBoundingClientRect()
      return {
        el,
        left: rect.left - rootRect.left - root.clientLeft + el.clientLeft,
        width: el.clientWidth || rect.width,
      }
    })
  }

  function syncLensInkSplit(): void {
    if (!lensSplitActive.value) {
      clearLensInkSplit()
      return
    }
    if (cachedSplitButtons.length === 0)
      cacheSplitButtons()
    if (cachedSplitButtons.length === 0)
      return

    const { x, width } = currentRect.value
    if (width <= 0)
      return

    let totalScaleX = 1
    if (useLiquidSurface.value && !engine.reducedMotion.value) {
      const lift = isDragging.value || liquidTouch.pressed.value ? 1 : motionFlightLift.value
      const grow = useCrystalSurface.value
        ? (isElastic.value ? 0.22 : 0.14)
        : (isElastic.value ? 0.18 : 0.12)
      totalScaleX *= 1 + grow * lift
      if (isElastic.value) {
        const speed = Math.abs(engine.velocity.value.x)
        const stretch = 0.12 * Math.tanh(speed / 900) + (isDragging.value ? edgePullRatio.value * 0.07 : 0)
        totalScaleX *= 1 + stretch
        const impact = engine.impact.value
        if (impact > 0.01)
          totalScaleX *= 1 - Math.min(0.055, impact * 0.05)
      }
    }

    const centerX = x + width / 2
    const halfW = (width * totalScaleX) / 2
    const lensLeft = centerX - halfW
    const lensRight = centerX + halfW

    for (const item of cachedSplitButtons) {
      const start = Math.max(0, Math.min(item.width, lensLeft - item.left))
      const end = Math.max(start, Math.min(item.width, lensRight - item.left))
      item.el.classList.add('is-lens-split')
      item.el.style.setProperty('--tx-lens-s', `${start.toFixed(1)}px`)
      item.el.style.setProperty('--tx-lens-e', `${end.toFixed(1)}px`)
      item.el.classList.toggle('is-lens-covered', end - start >= item.width * 0.45)
    }
  }

  watch(lensSplitActive, (active) => {
    if (active) {
      cacheSplitButtons()
      syncLensInkSplit()
    }
    else {
      clearLensInkSplit()
    }
  }, { flush: 'sync' })

  watch(
    [() => currentRect.value, motionFlightLift, () => liquidTouch.pressed.value, edgePullRatio],
    () => {
      if (lensSplitActive.value)
        syncLensInkSplit()
    },
    { flush: 'sync' },
  )

  onBeforeUnmount(() => {
    clearLensInkSplit()
    if (indicatorRaf != null)
      cancelAnimationFrame(indicatorRaf)
    resizeObserver?.disconnect()
    resizeObserver = null
    pendingTouch = null
    activePointerId = null
    removeDragListeners()
    cleanupDarkMode?.()
  })

  watch(
    modelValue,
    async () => {
      await nextTick()
      queueUpdateIndicator(true)
    },
    { flush: 'post' },
  )

  watch(
    type,
    async () => {
      await nextTick()
      queueUpdateIndicator(false)
    },
    { flush: 'post' },
  )

  return {
    indicatorVisible,
    currentRect,
    isDragging,
    isDarkMode,
    motionPhase,
    motionActive,
    glassBox,
    refractionActive,
    glassActive,
    blurActive,
    liquidSurfaceActive,
    glassHovered: liquidTouch.hovered,
    glassPressed: liquidTouch.pressed,
    outlineStyle,
    refractionCarrierStyle,
    glassCarrierStyle,
    glassRadius,
    glassLensProps,
    blurCarrierStyle,
    blurSurfaceStyle,
    plainIndicatorStyle,
    hitStyle,
    onPointerDown,
    onKeydown,
  }
}
