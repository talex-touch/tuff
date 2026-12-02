import type { HTMLAttributes, MouseEvent as ReactMouseEvent, ReactNode, PointerEvent as ReactPointerEvent } from 'react'
import type {
  FoldCornerPosition,
  FoldCornerTrigger,
  FoldPageDirection,
  FoldPageSize,
  FoldPageStyle,
  FoldSurfaceMode,
} from './fold-page-geometry'
import {
  createFrameLoop,
  createVelocityTracker,
  hasWindow,
  projectMomentum,
  rubberband,
  stepSpring,
} from '@talex-touch/tuffex-core'
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { cn } from '../../utils/cn'
import { cssVars, useReducedMotion } from './_shared'
import {
  clampCornerTip,
  clampFold,
  clampFold01,
  computeCornerPeelGeometry,
  computeFoldPageLayout,
  normalizeFoldPanelCount,
  projectPointerToPeelProgress,
  resolveCornerTipFromProgress,
} from './fold-page-geometry'

export {
  clipPolygonHalfPlane,
  computeCornerPeelGeometry,
  computeFoldPageLayout,
  normalizeFoldPanelCount,
  projectPointerToPeelProgress,
  resolveCornerTipFromProgress,
} from './fold-page-geometry'
export type {
  CornerPeelGeometry,
  CornerPeelInput,
  FoldCornerPosition,
  FoldCornerTrigger,
  FoldPageDirection,
  FoldPageLayoutInput,
  FoldPageLayoutResult,
  FoldPagePanelLayout,
  FoldPageSize,
  FoldPageStyle,
  FoldSurfaceMode,
  Point2D,
} from './fold-page-geometry'

export interface FoldPagePanel {
  id?: string | number
  title?: string
  subtitle?: string
  badge?: string
  content?: string
  accent?: string
}

export interface FoldPageLabels {
  expand?: string
  collapse?: string
  toggle?: string
}

export interface FoldPagePanelSlotProps {
  panel: FoldPagePanel
  index: number
  count: number
  progress: number
  angle: number
  open: boolean
}

export interface TxFoldPageHandle {
  open: () => void
  close: () => void
  toggle: () => void
  setProgress: (value: number) => void
}

export interface TxFoldPageProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  open?: boolean
  modelValue?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  progress?: number
  onProgressChange?: (progress: number) => void
  onChange?: (open: boolean) => void
  onFoldStart?: (to: boolean) => void
  onFoldEnd?: (open: boolean) => void
  panels?: FoldPagePanel[]
  count?: number
  direction?: FoldPageDirection
  foldStyle?: FoldPageStyle
  foldAngle?: number
  perspective?: number
  creaseOpacity?: number
  /** Default `refraction` per TuffEx Design Rules. */
  surface?: FoldSurfaceMode
  surfaceColor?: string
  surfaceOpacity?: number
  size?: FoldPageSize
  radius?: number
  draggable?: boolean
  clickToToggle?: boolean
  stiffness?: number
  damping?: number
  disabled?: boolean
  ariaLabel?: string
  labels?: FoldPageLabels
  renderPanel?: (props: FoldPagePanelSlotProps) => ReactNode
  renderCover?: (props: { open: boolean, progress: number, toggle: () => void }) => ReactNode
}

export interface FoldCornerLabels {
  peel?: string
  flatten?: string
  toggle?: string
}

export interface FoldCornerSlotProps {
  progress: number
  peeled: boolean
  corner: FoldCornerPosition
  angleDeg: number
  toggle: () => void
}

export interface TxFoldCornerHandle {
  peel: () => void
  flatten: () => void
  toggle: () => void
  setProgress: (value: number) => void
}

export interface TxFoldCornerProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'onChange'> {
  open?: boolean
  modelValue?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  progress?: number
  onProgressChange?: (progress: number) => void
  onChange?: (open: boolean) => void
  onPeelStart?: (to: boolean) => void
  onPeelEnd?: (open: boolean) => void
  corner?: FoldCornerPosition
  trigger?: FoldCornerTrigger
  restPeel?: number
  hoverPeel?: number
  openPeel?: number
  /** Default `refraction` per TuffEx Design Rules. */
  surface?: FoldSurfaceMode
  surfaceColor?: string
  surfaceOpacity?: number
  size?: FoldPageSize
  radius?: number
  creaseOpacity?: number
  stiffness?: number
  damping?: number
  disabled?: boolean
  ariaLabel?: string
  labels?: FoldCornerLabels
  under?: ReactNode | ((props: FoldCornerSlotProps) => ReactNode)
  flap?: ReactNode | ((props: FoldCornerSlotProps) => ReactNode)
  children?: ReactNode | ((props: FoldCornerSlotProps) => ReactNode)
}

const DRAG_THRESHOLD_PX = 4
const SETTLE_EPSILON = 1e-4
const VELOCITY_EPSILON = 1e-3

function isInteractiveTarget(target: EventTarget | null, ignoreSelector: string, root: HTMLElement | null): boolean {
  if (!(target instanceof Element))
    return false
  const owner = target.closest('.tx-fold-corner, .tx-fold-page')
  if (owner && owner !== root)
    return true
  if (target.closest(ignoreSelector))
    return false
  return Boolean(target.closest('a, button, input, textarea, select, [role="button"], [contenteditable]'))
}

export const TxFoldPage = forwardRef<TxFoldPageHandle, TxFoldPageProps>((
  {
    open: openProp,
    modelValue,
    defaultOpen = false,
    onOpenChange,
    progress: progressProp,
    onProgressChange,
    onChange,
    onFoldStart,
    onFoldEnd,
    panels,
    count = 3,
    direction = 'horizontal',
    foldStyle = 'accordion',
    foldAngle,
    perspective = 1400,
    creaseOpacity = 0.28,
    surface = 'refraction',
    surfaceColor = '',
    surfaceOpacity,
    size = 'md',
    radius = 16,
    draggable = true,
    clickToToggle = true,
    stiffness = 220,
    damping = 24,
    disabled = false,
    ariaLabel = 'Fold page',
    labels,
    renderPanel,
    renderCover,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const reduced = useReducedMotion()
  const [stageSize, setStageSize] = useState({ width: 540, height: 240 })

  const controlledOpen = openProp ?? modelValue
  const isControlledProgress = progressProp !== undefined
  const [localOpen, setLocalOpen] = useState(Boolean(controlledOpen ?? defaultOpen))
  const initialProg = clampFold01(progressProp ?? ((controlledOpen ?? defaultOpen) ? 1 : 0))
  const [currentProgress, setCurrentProgress] = useState(initialProg)
  const [visualProgress, setVisualProgress] = useState(initialProg)
  const [isDragging, setIsDragging] = useState(false)
  const [isAnimating, setIsAnimating] = useState(false)

  const visualRef = useRef(initialProg)
  const targetRef = useRef(initialProg)
  const velRef = useRef(0)
  const pendingEndRef = useRef<boolean | null>(null)
  const suppressClickRef = useRef(false)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    startProgress: number
    sign: number
    moved: boolean
    tracker: ReturnType<typeof createVelocityTracker>
  } | null>(null)

  const callbacksRef = useRef({ onOpenChange, onProgressChange, onChange, onFoldStart, onFoldEnd })
  callbacksRef.current = { onOpenChange, onProgressChange, onChange, onFoldStart, onFoldEnd }

  const isOpen = isControlledProgress ? currentProgress >= 0.5 : (controlledOpen ?? localOpen)

  const resolvedPanels = useMemo<FoldPagePanel[]>(() => {
    if (panels && panels.length >= 2)
      return panels
    if (panels && panels.length === 1)
      return [panels[0]!, { id: 1, title: 'Panel 2' }]
    const total = normalizeFoldPanelCount(count, 3)
    return Array.from({ length: total }, (_, idx) => ({ id: idx, title: `Panel ${idx + 1}` }))
  }, [count, panels])

  const resolvedSurfaceOpacity = typeof surfaceOpacity === 'number' && Number.isFinite(surfaceOpacity)
    ? clampFold01(surfaceOpacity)
    : (foldStyle === 'gate' ? 0.94 : 0.78)

  const layout = useMemo(
    () =>
      computeFoldPageLayout({
        count: resolvedPanels.length,
        width: stageSize.width,
        height: stageSize.height,
        progress: visualProgress,
        direction,
        foldStyle,
        foldAngle,
        creaseOpacity,
      }),
    [creaseOpacity, direction, foldAngle, foldStyle, resolvedPanels.length, stageSize.height, stageSize.width, visualProgress],
  )

  const loopRef = useRef<ReturnType<typeof createFrameLoop> | null>(null)
  const springParamsRef = useRef({ stiffness, damping })
  springParamsRef.current = { stiffness, damping }

  const finishMotion = useCallback(() => {
    const t = targetRef.current
    visualRef.current = t
    velRef.current = 0
    setVisualProgress(t)
    setCurrentProgress(t)
    setIsAnimating(false)
    if (pendingEndRef.current !== null) {
      const val = pendingEndRef.current
      pendingEndRef.current = null
      callbacksRef.current.onFoldEnd?.(val)
    }
  }, [])

  useEffect(() => {
    const loop = createFrameLoop((dt) => {
      const [nextPos, nextVel] = stepSpring(
        visualRef.current,
        velRef.current,
        targetRef.current,
        {
          stiffness: Math.max(20, springParamsRef.current.stiffness),
          damping: Math.max(2, springParamsRef.current.damping),
          mass: 1,
        },
        dt,
      )
      visualRef.current = nextPos
      velRef.current = nextVel
      setVisualProgress(nextPos)
      const clamped = clampFold01(nextPos)
      setCurrentProgress(clamped)
      if (!isControlledProgress)
        callbacksRef.current.onProgressChange?.(clamped)

      if (Math.abs(targetRef.current - nextPos) < SETTLE_EPSILON && Math.abs(nextVel) < VELOCITY_EPSILON) {
        if (!isControlledProgress)
          callbacksRef.current.onProgressChange?.(targetRef.current)
        finishMotion()
        return false
      }
      return true
    })
    loopRef.current = loop
    return () => {
      loop.stop()
      loopRef.current = null
    }
  }, [finishMotion, isControlledProgress])

  const animateTo = useCallback((nextTarget: number, endValue: boolean | null = null) => {
    const clamped = clampFold01(nextTarget)
    targetRef.current = clamped
    pendingEndRef.current = endValue
    if (reduced) {
      loopRef.current?.stop()
      if (!isControlledProgress)
        callbacksRef.current.onProgressChange?.(clamped)
      finishMotion()
      return
    }
    if (Math.abs(visualRef.current - clamped) < SETTLE_EPSILON && Math.abs(velRef.current) < VELOCITY_EPSILON) {
      finishMotion()
      return
    }
    setIsAnimating(true)
    loopRef.current?.start()
  }, [finishMotion, isControlledProgress, reduced])

  const commitOpenState = useCallback((nextOpen: boolean) => {
    const changed = nextOpen !== isOpen
    setLocalOpen(nextOpen)
    callbacksRef.current.onFoldStart?.(nextOpen)
    callbacksRef.current.onOpenChange?.(nextOpen)
    if (changed)
      callbacksRef.current.onChange?.(nextOpen)
    if (isControlledProgress)
      callbacksRef.current.onProgressChange?.(nextOpen ? 1 : 0)
    animateTo(nextOpen ? 1 : 0, nextOpen)
  }, [animateTo, isControlledProgress, isOpen])

  const openFn = useCallback(() => {
    if (!disabled)
      commitOpenState(true)
  }, [commitOpenState, disabled])

  const closeFn = useCallback(() => {
    if (!disabled)
      commitOpenState(false)
  }, [commitOpenState, disabled])

  const toggleFn = useCallback(() => {
    if (!disabled)
      commitOpenState(!isOpen)
  }, [commitOpenState, disabled, isOpen])

  const setProgressFn = useCallback((val: number) => {
    if (disabled)
      return
    const clamped = clampFold01(val)
    loopRef.current?.stop()
    setIsAnimating(false)
    pendingEndRef.current = null
    velRef.current = 0
    targetRef.current = clamped
    visualRef.current = clamped
    setVisualProgress(clamped)
    setCurrentProgress(clamped)
    callbacksRef.current.onProgressChange?.(clamped)
    const nextOpen = clamped >= 0.5
    if (nextOpen !== isOpen) {
      setLocalOpen(nextOpen)
      callbacksRef.current.onOpenChange?.(nextOpen)
      callbacksRef.current.onChange?.(nextOpen)
    }
  }, [disabled, isOpen])

  useImperativeHandle(ref, () => ({
    open: openFn,
    close: closeFn,
    toggle: toggleFn,
    setProgress: setProgressFn,
  }), [closeFn, openFn, setProgressFn, toggleFn])

  useEffect(() => {
    if (controlledOpen === undefined || isControlledProgress)
      return
    const next = Boolean(controlledOpen)
    setLocalOpen(next)
    animateTo(next ? 1 : 0, next)
  }, [animateTo, controlledOpen, isControlledProgress])

  useEffect(() => {
    if (progressProp === undefined || isDragging)
      return
    const next = clampFold01(progressProp)
    setLocalOpen(next >= 0.5)
    if (Math.abs(next - targetRef.current) >= 1e-4)
      animateTo(next, null)
  }, [animateTo, isDragging, progressProp])

  useEffect(() => {
    const el = rootRef.current
    if (!el)
      return
    const sync = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 || rect.height > 0) {
        setStageSize(prev => ({
          width: rect.width > 0 ? rect.width : prev.width,
          height: rect.height > 0 ? rect.height : prev.height,
        }))
      }
    }
    sync()
    if (typeof ResizeObserver === 'undefined')
      return
    const obs = new ResizeObserver(sync)
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  const getSpanPx = () => Math.max(120, (direction === 'horizontal' ? stageSize.width : stageSize.height) * 0.45)

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || !draggable || dragRef.current || event.button !== 0 || isInteractiveTarget(event.target, '.tx-fold-page__toggle', rootRef.current))
      return
    const el = rootRef.current
    if (!el)
      return
    const rect = el.getBoundingClientRect()
    let sign = 1
    if (foldStyle === 'gate' && resolvedPanels.length === 2)
      sign = 1
    else if (direction === 'horizontal')
      sign = event.clientX < rect.left + rect.width / 2 ? -1 : 1
    else
      sign = event.clientY < rect.top + rect.height / 2 ? -1 : 1

    const tracker = createVelocityTracker(100, 3200)
    tracker.reset(event.timeStamp || Date.now(), 0, 0)
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startProgress: currentProgress,
      sign,
      moved: false,
      tracker,
    }
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const st = dragRef.current
    if (!st || event.pointerId !== st.pointerId)
      return
    let dx = event.clientX - st.startX
    let dy = event.clientY - st.startY
    if (!st.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX)
        return
      st.moved = true
      setIsDragging(true)
      loopRef.current?.stop()
      setIsAnimating(false)
      st.startX = event.clientX
      st.startY = event.clientY
      dx = 0
      dy = 0
      callbacksRef.current.onFoldStart?.(!isOpen)
      try {
        rootRef.current?.setPointerCapture?.(event.pointerId)
      }
      catch {
        // Ignore synthetic pointer ids
      }
    }
    const signedDelta = (direction === 'horizontal' ? dx : dy) * st.sign
    st.tracker.push(event.timeStamp || Date.now(), signedDelta, 0)
    const raw = st.startProgress + signedDelta / getSpanPx()
    const bounded = raw < 0
      ? rubberband(raw, 0.35)
      : raw > 1
        ? 1 + rubberband(raw - 1, 0.35)
        : raw
    const vis = clampFold(bounded, -0.06, 1.06)
    visualRef.current = vis
    setVisualProgress(vis)
    const clamped = clampFold01(raw)
    setCurrentProgress(clamped)
    callbacksRef.current.onProgressChange?.(clamped)
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const st = dragRef.current
    if (!st || event.pointerId !== st.pointerId)
      return
    dragRef.current = null
    if (rootRef.current?.hasPointerCapture?.(st.pointerId))
      rootRef.current.releasePointerCapture(st.pointerId)
    if (!st.moved)
      return
    setIsDragging(false)
    suppressClickRef.current = true
    if (hasWindow() && typeof window.requestAnimationFrame === 'function')
      window.requestAnimationFrame(() => { suppressClickRef.current = false })
    else
      suppressClickRef.current = false

    const span = getSpanPx()
    const [vx] = st.tracker.velocity(event.timeStamp || Date.now())
    const normVel = clampFold(vx / span, -6, 6)
    const projected = currentProgress + projectMomentum(normVel, 0.99)
    const nextOpen = projected >= 0.5
    velRef.current = normVel
    commitOpenState(nextOpen)
  }

  const handleRootClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    rest.onClick?.(event)
    if (suppressClickRef.current || disabled || !clickToToggle)
      return
    if (isInteractiveTarget(event.target, '.tx-fold-page__toggle', rootRef.current))
      return
    toggleFn()
  }

  const toggleLabel = isOpen
    ? (labels?.collapse ?? labels?.toggle ?? 'Collapse fold page')
    : (labels?.expand ?? labels?.toggle ?? 'Expand fold page')
  const primaryCoverIndex = resolvedPanels.length === 2 ? 1 : 0

  return (
    <div
      {...rest}
      ref={rootRef}
      className={cn(
        'tx-fold-page',
        `tx-fold-page--${size}`,
        `tx-fold-page--${direction}`,
        `tx-fold-page--${foldStyle}`,
        {
          'is-open': isOpen,
          'is-dragging': isDragging,
          'is-animating': isAnimating,
          'is-draggable': draggable && !disabled,
          'is-disabled': disabled,
          'is-plain-surface': surface === 'plain',
        },
        className,
      )}
      style={cssVars({
        '--tx-fold-radius': `${Math.max(0, radius)}px`,
        '--tx-fold-perspective': `${Math.max(320, perspective)}px`,
      }, style)}
      role="region"
      aria-label={ariaLabel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        if (dragRef.current) {
          dragRef.current = null
          setIsDragging(false)
          animateTo(isOpen ? 1 : 0, isOpen)
        }
      }}
      onClick={handleRootClick}
      onKeyDown={(e) => {
        rest.onKeyDown?.(e)
        if (e.key === 'Escape' && isDragging) {
          e.preventDefault()
          dragRef.current = null
          setIsDragging(false)
          animateTo(isOpen ? 1 : 0, isOpen)
        }
        else if ((e.key === 'Enter' || e.key === ' ') && !disabled && clickToToggle && e.target === rootRef.current) {
          e.preventDefault()
          toggleFn()
        }
      }}
    >
      <div className="tx-fold-page__stage">
        {resolvedPanels.map((panel, idx) => {
          const panelLayout = layout.panels[idx]!
          return (
            <div
              key={panel.id ?? idx}
              className={cn('tx-fold-page__panel', {
                'is-wing': panelLayout.isWing,
                'is-even': idx % 2 === 0,
              })}
              style={{
                left: `${panelLayout.left}px`,
                top: `${panelLayout.top}px`,
                width: `${panelLayout.width}px`,
                height: `${panelLayout.height}px`,
                zIndex: panelLayout.zIndex,
                transform: panelLayout.transform,
                transformOrigin: panelLayout.transformOrigin,
              }}
            >
              <div className="tx-fold-page__face tx-fold-page__face--inner">
                <div
                  className={cn('tx-fold-page__surface', `is-surface-${surface}`)}
                  style={{ backgroundColor: surfaceColor || undefined, opacity: resolvedSurfaceOpacity }}
                  aria-hidden="true"
                />
                <div className="tx-fold-page__body">
                  {renderPanel
                    ? renderPanel({
                        panel,
                        index: idx,
                        count: resolvedPanels.length,
                        progress: currentProgress,
                        angle: panelLayout.rotateDeg,
                        open: isOpen,
                      })
                    : (
                        <div className="tx-fold-page__default-panel">
                          <div className="tx-fold-page__panel-head">
                            {panel.badge
                              ? <span className="tx-fold-page__badge">{panel.badge}</span>
                              : <span className="tx-fold-page__index">{`0${idx + 1}`}</span>}
                          </div>
                          {panel.title && <p className="tx-fold-page__title">{panel.title}</p>}
                          {panel.subtitle && <p className="tx-fold-page__subtitle">{panel.subtitle}</p>}
                          {panel.content && <p className="tx-fold-page__content">{panel.content}</p>}
                        </div>
                      )}
                </div>
                <div className="tx-fold-page__crease-shade" style={{ opacity: panelLayout.shadeOpacity }} aria-hidden="true" />
                <div className="tx-fold-page__crease-highlight" style={{ opacity: panelLayout.highlightOpacity }} aria-hidden="true" />
              </div>

              {panelLayout.isWing && (
                <div
                  className="tx-fold-page__face tx-fold-page__face--cover"
                  style={{ transform: panelLayout.coverRotateTransform }}
                  aria-hidden="true"
                >
                  <div
                    className={cn('tx-fold-page__surface', `is-surface-${surface}`)}
                    style={{ backgroundColor: surfaceColor || undefined, opacity: resolvedSurfaceOpacity }}
                  />
                  <div className="tx-fold-page__body">
                    {idx === primaryCoverIndex && renderCover
                      ? renderCover({ open: isOpen, progress: currentProgress, toggle: toggleFn })
                      : (
                          <div className="tx-fold-page__default-cover">
                            <span className="tx-fold-page__cover-kicker">{panel.badge || 'FOLD COVER'}</span>
                            <p className="tx-fold-page__title">{panel.title || resolvedPanels[0]?.title || 'Overview'}</p>
                            {panel.subtitle && <p className="tx-fold-page__subtitle">{panel.subtitle}</p>}
                          </div>
                        )}
                  </div>
                  <div className="tx-fold-page__crease-shade" style={{ opacity: panelLayout.shadeOpacity * 0.5 }} />
                </div>
              )}
            </div>
          )
        })}
      </div>

      <button
        type="button"
        className="tx-fold-page__toggle"
        aria-expanded={isOpen}
        aria-label={toggleLabel}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation()
          toggleFn()
        }}
      >
        <svg className="tx-fold-page__toggle-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  )
})

export const TxFoldCorner = forwardRef<TxFoldCornerHandle, TxFoldCornerProps>(
  (
    {
      open: openProp,
      modelValue,
      defaultOpen = false,
      onOpenChange,
      progress: progressProp,
      onProgressChange,
      onChange,
      onPeelStart,
      onPeelEnd,
      corner = 'bottom-right',
      trigger = 'hover-drag',
      restPeel = 0.12,
      hoverPeel = 0.28,
      openPeel = 0.84,
      surface = 'refraction',
      surfaceColor = '',
      surfaceOpacity = 0.96,
      size = 'md',
      radius = 16,
      creaseOpacity = 0.26,
      stiffness = 240,
      damping = 26,
      disabled = false,
      ariaLabel = 'Fold corner',
      labels,
      under,
      flap,
      children,
      className,
      style,
      ...rest
    },
    ref,
  ) => {
    const rootRef = useRef<HTMLDivElement | null>(null)
    const reduced = useReducedMotion()
    const [box, setBox] = useState({ width: 320, height: 200 })

    const controlledOpen = openProp ?? modelValue
    const isControlledProgress = progressProp !== undefined
    const [localOpen, setLocalOpen] = useState(Boolean(controlledOpen ?? defaultOpen))
    const [isHovered, setIsHovered] = useState(false)
    const [isDragging, setIsDragging] = useState(false)

    const initialProg = clampFold01(progressProp ?? ((controlledOpen ?? defaultOpen) ? openPeel : restPeel))
    const initialTip = resolveCornerTipFromProgress(corner, 320, 200, initialProg)
    const [tip, setTip] = useState(initialTip)

    const tipRef = useRef(initialTip)
    const targetTipRef = useRef(initialTip)
    const velRef = useRef({ x: 0, y: 0 })
    const pendingEndRef = useRef<boolean | null>(null)
    const suppressClickRef = useRef(false)
    const dragRef = useRef<{
      pointerId: number
      startX: number
      startY: number
      moved: boolean
      tracker: ReturnType<typeof createVelocityTracker>
    } | null>(null)

    const callbacksRef = useRef({ onOpenChange, onProgressChange, onChange, onPeelStart, onPeelEnd })
    callbacksRef.current = { onOpenChange, onProgressChange, onChange, onPeelStart, onPeelEnd }

    const allowsHover = trigger === 'hover' || trigger === 'hover-drag'
    const allowsDrag = trigger === 'drag' || trigger === 'hover-drag'
    const allowsSurfaceClick = trigger === 'click' || trigger === 'hover-drag'

    const currentProgress = projectPointerToPeelProgress(corner, box.width, box.height, tip.x, tip.y)
    const isOpen = isControlledProgress
      ? currentProgress >= (restPeel + openPeel) * 0.5
      : (controlledOpen ?? localOpen)

    const geometry = useMemo(
      () =>
        computeCornerPeelGeometry({
          width: box.width,
          height: box.height,
          corner,
          tipX: tip.x,
          tipY: tip.y,
          progress: currentProgress,
          creaseOpacity,
        }),
      [box.height, box.width, corner, creaseOpacity, currentProgress, tip.x, tip.y],
    )

    const loopRef = useRef<ReturnType<typeof createFrameLoop> | null>(null)
    const metaRef = useRef({ stiffness, damping, corner, width: box.width, height: box.height })
    metaRef.current = { stiffness, damping, corner, width: box.width, height: box.height }

    const finishMotion = useCallback(() => {
      const t = targetTipRef.current
      tipRef.current = t
      velRef.current = { x: 0, y: 0 }
      setTip({ ...t })
      if (pendingEndRef.current !== null) {
        const val = pendingEndRef.current
        pendingEndRef.current = null
        callbacksRef.current.onPeelEnd?.(val)
      }
    }, [])

    useEffect(() => {
      const loop = createFrameLoop((dt) => {
        const cfg = {
          stiffness: Math.max(20, metaRef.current.stiffness),
          damping: Math.max(2, metaRef.current.damping),
          mass: 1,
        }
        const [nx, nvx] = stepSpring(tipRef.current.x, velRef.current.x, targetTipRef.current.x, cfg, dt)
        const [ny, nvy] = stepSpring(tipRef.current.y, velRef.current.y, targetTipRef.current.y, cfg, dt)
        tipRef.current = { x: nx, y: ny }
        velRef.current = { x: nvx, y: nvy }
        setTip({ x: nx, y: ny })

        if (!isControlledProgress) {
          const p = projectPointerToPeelProgress(metaRef.current.corner, metaRef.current.width, metaRef.current.height, nx, ny)
          callbacksRef.current.onProgressChange?.(p)
        }

        if (Math.hypot(targetTipRef.current.x - nx, targetTipRef.current.y - ny) < 0.25 && Math.hypot(nvx, nvy) < 1) {
          finishMotion()
          return false
        }
        return true
      })
      loopRef.current = loop
      return () => {
        loop.stop()
        loopRef.current = null
      }
    }, [finishMotion, isControlledProgress])

    const animateToProgress = useCallback((prog: number, endValue: boolean | null = null) => {
      const pt = resolveCornerTipFromProgress(corner, box.width, box.height, prog)
      targetTipRef.current = pt
      pendingEndRef.current = endValue
      if (reduced) {
        loopRef.current?.stop()
        finishMotion()
        if (!isControlledProgress)
          callbacksRef.current.onProgressChange?.(clampFold01(prog))
        return
      }
      if (Math.hypot(tipRef.current.x - pt.x, tipRef.current.y - pt.y) < 0.25 && Math.hypot(velRef.current.x, velRef.current.y) < 1) {
        finishMotion()
        return
      }
      loopRef.current?.start()
    }, [box.height, box.width, corner, finishMotion, isControlledProgress, reduced])

    const resolveReleaseTarget = useCallback((nextOpen: boolean) => {
      if (nextOpen)
        return clampFold01(openPeel)
      if (!isControlledProgress && isHovered && allowsHover && !disabled)
        return clampFold01(hoverPeel)
      return clampFold01(restPeel)
    }, [allowsHover, disabled, hoverPeel, isControlledProgress, isHovered, openPeel, restPeel])

    const commitOpenState = useCallback((nextOpen: boolean) => {
      const changed = nextOpen !== isOpen
      setLocalOpen(nextOpen)
      callbacksRef.current.onPeelStart?.(nextOpen)
      callbacksRef.current.onOpenChange?.(nextOpen)
      if (changed)
        callbacksRef.current.onChange?.(nextOpen)
      const target = resolveReleaseTarget(nextOpen)
      if (isControlledProgress)
        callbacksRef.current.onProgressChange?.(target)
      animateToProgress(target, nextOpen)
    }, [animateToProgress, isControlledProgress, isOpen, resolveReleaseTarget])

    const peelFn = useCallback(() => {
      if (!disabled)
        commitOpenState(true)
    }, [commitOpenState, disabled])

    const flattenFn = useCallback(() => {
      if (!disabled)
        commitOpenState(false)
    }, [commitOpenState, disabled])

    const toggleFn = useCallback(() => {
      if (!disabled)
        commitOpenState(!isOpen)
    }, [commitOpenState, disabled, isOpen])

    const setProgressFn = useCallback((value: number) => {
      if (disabled)
        return
      const clamped = clampFold01(value)
      loopRef.current?.stop()
      pendingEndRef.current = null
      velRef.current = { x: 0, y: 0 }
      const pt = resolveCornerTipFromProgress(corner, box.width, box.height, clamped)
      tipRef.current = pt
      targetTipRef.current = pt
      setTip(pt)
      callbacksRef.current.onProgressChange?.(clamped)
      const nextOpen = clamped >= (restPeel + openPeel) * 0.5
      if (nextOpen !== isOpen) {
        setLocalOpen(nextOpen)
        callbacksRef.current.onOpenChange?.(nextOpen)
        callbacksRef.current.onChange?.(nextOpen)
      }
    }, [box.height, box.width, corner, disabled, isOpen, openPeel, restPeel])

    useImperativeHandle(ref, () => ({
      peel: peelFn,
      flatten: flattenFn,
      toggle: toggleFn,
      setProgress: setProgressFn,
    }), [flattenFn, peelFn, setProgressFn, toggleFn])

    useEffect(() => {
      if (controlledOpen === undefined || isControlledProgress)
        return
      const next = Boolean(controlledOpen)
      setLocalOpen(next)
      animateToProgress(resolveReleaseTarget(next), next)
    }, [animateToProgress, controlledOpen, isControlledProgress, resolveReleaseTarget])

    useEffect(() => {
      if (progressProp === undefined || isDragging)
        return
      const clamped = clampFold01(progressProp)
      setLocalOpen(clamped >= (restPeel + openPeel) * 0.5)
      animateToProgress(clamped, null)
    }, [animateToProgress, isDragging, openPeel, progressProp, restPeel])

    useEffect(() => {
      const el = rootRef.current
      if (!el)
        return
      const sync = () => {
        const rect = el.getBoundingClientRect()
        if (rect.width > 0 || rect.height > 0) {
          setBox(prev => ({
            width: rect.width > 0 ? rect.width : prev.width,
            height: rect.height > 0 ? rect.height : prev.height,
          }))
        }
      }
      sync()
      if (typeof ResizeObserver === 'undefined')
        return
      const obs = new ResizeObserver(sync)
      obs.observe(el)
      return () => obs.disconnect()
    }, [])

    const pointerLocalCoords = (clientX: number, clientY: number) => {
      const rect = rootRef.current?.getBoundingClientRect()
      if (!rect)
        return tipRef.current
      return { x: clientX - rect.left, y: clientY - rect.top }
    }

    const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
      if (disabled || !allowsDrag || dragRef.current || event.button !== 0 || isInteractiveTarget(event.target, '.tx-fold-corner__handle', rootRef.current))
        return
      const local = pointerLocalCoords(event.clientX, event.clientY)
      const tracker = createVelocityTracker(100, 4000)
      tracker.reset(event.timeStamp || Date.now(), local.x, local.y)
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        moved: false,
        tracker,
      }
    }

    const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
      const st = dragRef.current
      if (!st || event.pointerId !== st.pointerId)
        return
      if (!st.moved) {
        if (Math.hypot(event.clientX - st.startX, event.clientY - st.startY) < DRAG_THRESHOLD_PX)
          return
        st.moved = true
        setIsDragging(true)
        loopRef.current?.stop()
        callbacksRef.current.onPeelStart?.(!isOpen)
        try {
          rootRef.current?.setPointerCapture?.(event.pointerId)
        }
        catch {
          // Ignore synthetic pointer ids
        }
      }
      const local = pointerLocalCoords(event.clientX, event.clientY)
      const clampedPt = clampCornerTip(corner, box.width, box.height, local.x, local.y)
      st.tracker.push(event.timeStamp || Date.now(), clampedPt.x, clampedPt.y)
      tipRef.current = clampedPt
      targetTipRef.current = clampedPt
      setTip(clampedPt)
      const prog = projectPointerToPeelProgress(corner, box.width, box.height, clampedPt.x, clampedPt.y)
      callbacksRef.current.onProgressChange?.(prog)
    }

    const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
      const st = dragRef.current
      if (!st || event.pointerId !== st.pointerId)
        return
      dragRef.current = null
      if (rootRef.current?.hasPointerCapture?.(st.pointerId))
        rootRef.current.releasePointerCapture(st.pointerId)
      if (!st.moved)
        return
      setIsDragging(false)
      suppressClickRef.current = true
      if (hasWindow() && typeof window.requestAnimationFrame === 'function')
        window.requestAnimationFrame(() => { suppressClickRef.current = false })
      else
        suppressClickRef.current = false

      const [vx, vy] = st.tracker.velocity(event.timeStamp || Date.now())
      const projX = tipRef.current.x + projectMomentum(vx, 0.99)
      const projY = tipRef.current.y + projectMomentum(vy, 0.99)
      const projProg = projectPointerToPeelProgress(corner, box.width, box.height, projX, projY)
      velRef.current = { x: vx, y: vy }
      const nextOpen = projProg >= (restPeel + openPeel) * 0.48
      commitOpenState(nextOpen)
    }

    const slotProps = useMemo<FoldCornerSlotProps>(() => ({
      progress: currentProgress,
      peeled: isOpen,
      corner,
      angleDeg: geometry.creaseAngleDeg,
      toggle: toggleFn,
    }), [corner, currentProgress, geometry.creaseAngleDeg, isOpen, toggleFn])

    const handleLabel = isOpen
      ? (labels?.flatten ?? labels?.toggle ?? 'Flatten corner')
      : (labels?.peel ?? labels?.toggle ?? 'Peel corner')

    const underHidden = !isOpen && currentProgress < Math.max(0.28, restPeel + (openPeel - restPeel) * 0.35)

    return (
      <div
        {...rest}
        ref={rootRef}
        className={cn(
          'tx-fold-corner',
          `tx-fold-corner--${size}`,
          `tx-fold-corner--${corner}`,
          {
            'is-peeled': isOpen,
            'is-hovered': isHovered,
            'is-dragging': isDragging,
            'is-draggable': allowsDrag && !disabled,
            'is-clickable': allowsSurfaceClick && !disabled,
            'is-disabled': disabled,
            'is-plain-surface': surface === 'plain',
          },
          className,
        )}
        style={cssVars({ '--tx-fold-corner-radius': `${Math.max(0, radius)}px` }, style)}
        role="region"
        aria-label={ariaLabel}
        onPointerEnter={(e) => {
          rest.onPointerEnter?.(e)
          if (disabled || e.pointerType === 'touch' || !allowsHover || isDragging)
            return
          setIsHovered(true)
          if (!isOpen && !isControlledProgress)
            animateToProgress(clampFold01(hoverPeel), null)
        }}
        onPointerLeave={(e) => {
          rest.onPointerLeave?.(e)
          if (!isHovered)
            return
          setIsHovered(false)
          if (!isDragging && !isOpen && !isControlledProgress)
            animateToProgress(clampFold01(restPeel), null)
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onClick={(e) => {
          rest.onClick?.(e)
          if (suppressClickRef.current || disabled || !allowsSurfaceClick)
            return
          if (isInteractiveTarget(e.target, '.tx-fold-corner__handle', rootRef.current))
            return
          toggleFn()
        }}
      >
        <div className="tx-fold-corner__under" aria-hidden={underHidden ? 'true' : undefined}>
          {under != null
            ? (typeof under === 'function' ? under(slotProps) : under)
            : (
                <div className="tx-fold-corner__default-under">
                  <span className="tx-fold-corner__under-kicker">HIDDEN LAYER</span>
                  <p className="tx-fold-corner__under-title">Revealed underneath</p>
                </div>
              )}
        </div>

        {geometry.frontVisible && (
          <div className="tx-fold-corner__front" style={{ clipPath: geometry.frontClipPath }}>
            <div
              className={cn('tx-fold-corner__surface', `is-surface-${surface}`)}
              style={{ backgroundColor: surfaceColor || undefined, opacity: clampFold01(surfaceOpacity) }}
              aria-hidden="true"
            />
            <div className="tx-fold-corner__front-body">
              {typeof children === 'function' ? children(slotProps) : children}
            </div>
          </div>
        )}

        {geometry.active && (
          <div
            className="tx-fold-corner__flap-shadow"
            style={{
              filter: `drop-shadow(${geometry.shadowOffsetX}px ${geometry.shadowOffsetY}px ${geometry.shadowBlur}px rgb(0 0 0 / ${geometry.shadowAlpha}))`,
            }}
            aria-hidden="true"
          >
            <div
              className="tx-fold-corner__flap"
              style={{ clipPath: geometry.flapClipPath, transform: geometry.flapMatrix }}
            >
              <div
                className={cn('tx-fold-corner__surface', `is-surface-${surface}`)}
                style={{ backgroundColor: surfaceColor || undefined, opacity: Math.min(1, clampFold01(surfaceOpacity)) }}
              />
              <div
                className="tx-fold-corner__flap-sheen"
                style={{
                  background: `linear-gradient(${geometry.sheenAngleDeg}deg, rgb(255 255 255 / 0.28) 0%, transparent 48%, rgb(0 0 0 / ${clampFold(creaseOpacity * 0.72, 0.04, 0.34)}) 100%)`,
                }}
              />
              <div className="tx-fold-corner__flap-body">
                {typeof flap === 'function' ? flap(slotProps) : flap}
              </div>
            </div>
          </div>
        )}

        <button
          type="button"
          className="tx-fold-corner__handle"
          aria-expanded={isOpen}
          aria-label={handleLabel}
          disabled={disabled}
          onClick={(e) => {
            e.stopPropagation()
            toggleFn()
          }}
        >
          <span className="tx-fold-corner__handle-dot" aria-hidden="true" />
        </button>
      </div>
    )
  },
)
