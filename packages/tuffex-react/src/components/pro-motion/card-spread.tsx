import type { VelocityTracker } from '@talex-touch/tuffex-core'
import type { CSSProperties, HTMLAttributes, MouseEvent as ReactMouseEvent, ReactNode, PointerEvent as ReactPointerEvent } from 'react'
import {
  createVelocityTracker,
  hasDocument,
  hasWindow,
  projectMomentum,
  stepSpring,
  tether,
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
import { cssVars, resolveMotionTransition, useMotionActivity } from './_shared'

export const CARD_SPREAD_VARIANTS = [
  'card-arc-5',
  'card-arc-7',
  'card-long-arc-5',
  'card-linear-spread',
  'card-corner-fan',
  'card-stamp-arc',
  'card-cascade-stagger',
  'card-scatter-spread',
  'card-wheel-fan',
  'focus-blur',
] as const

export type CardSpreadVariant = typeof CARD_SPREAD_VARIANTS[number]

export interface MotionCardItem {
  id?: string | number
  title?: string
  description?: string
  src?: string
  alt?: string
  date?: string
  href?: string
  color?: string
}

export interface CardSpreadSlotProps {
  item: MotionCardItem
  index: number
  selected: boolean
  expanded: boolean
}

export interface TxCardSpreadHandle {
  select: (index: number) => void
  toggle: () => void
}

export interface TxCardSpreadProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onSelect' | 'onChange'> {
  items: MotionCardItem[]
  value?: number
  modelValue?: number
  defaultValue?: number
  onChange?: (index: number) => void
  variant?: CardSpreadVariant
  expanded?: boolean
  defaultExpanded?: boolean
  onExpandedChange?: (expanded: boolean) => void
  angle?: number
  gap?: number
  yOffset?: number
  hoverIntensity?: number
  duration?: number
  colorful?: boolean
  blurAmount?: number
  opacityAmount?: number
  showBrackets?: boolean
  animated?: boolean
  disabled?: boolean
  draggable?: boolean
  size?: 'xs' | 'sm' | 'md' | 'lg'
  ariaLabel?: string
  expandLabel?: string
  collapseLabel?: string
  onSelect?: (item: MotionCardItem, index: number) => void
  renderItem?: (props: CardSpreadSlotProps) => ReactNode
  empty?: ReactNode
}

interface SpreadGeometry {
  x: number
  y: number
  rotate: number
  scale: number
  z: number
  origin: string
}

const SCATTER_X = [-75, -35, 0, 35, 75]
const SCATTER_Y = [15, -15, -30, -10, 20]
const SCATTER_ROTATE = [-14, -6, 2, 8, 15]

const SPREAD_DEFAULTS: Record<CardSpreadVariant, { angle: number, gap: number, yOffset: number }> = {
  'card-arc-5': { angle: 30, gap: 70, yOffset: 10 },
  'card-arc-7': { angle: 45, gap: 110, yOffset: 30 },
  'card-long-arc-5': { angle: 15, gap: 140, yOffset: 20 },
  'card-linear-spread': { angle: 0, gap: 90, yOffset: 0 },
  'card-corner-fan': { angle: 40, gap: 0, yOffset: 0 },
  'card-stamp-arc': { angle: 25, gap: 180, yOffset: 40 },
  'card-cascade-stagger': { angle: 6, gap: 14, yOffset: 28 },
  'card-scatter-spread': { angle: 15, gap: 75, yOffset: 30 },
  'card-wheel-fan': { angle: 36, gap: 0, yOffset: 28 },
  'focus-blur': { angle: 0, gap: 0, yOffset: 0 },
}

function interpolate(stops: number[], progress: number): number {
  const position = progress * (stops.length - 1)
  const left = Math.floor(position)
  const a = stops[left] ?? 0
  return a + ((stops[Math.min(left + 1, stops.length - 1)] ?? a) - a) * (position - left)
}

function spreadGeometry(
  variant: CardSpreadVariant,
  index: number,
  count: number,
  expanded: boolean,
  angle: number,
  gap: number,
  yOffset: number,
  intensity: number,
): SpreadGeometry {
  const center = (count - 1) / 2
  const dist = index - center
  const progress = count > 1 ? index / (count - 1) : 0.5
  const norm = center > 0 ? dist / center : 0
  const result: SpreadGeometry = {
    x: 0,
    y: 0,
    rotate: 0,
    scale: 1,
    z: Math.ceil(count - Math.abs(dist)),
    origin: '50% 100%',
  }
  if (variant === 'card-corner-fan') {
    result.origin = '0% 100%'
    result.z = count - index
  }
  if (variant === 'card-wheel-fan')
    result.origin = '50% 110%'
  if (variant === 'card-scatter-spread' || variant === 'card-cascade-stagger')
    result.origin = '50% 50%'
  if (!expanded) {
    if (variant === 'card-cascade-stagger')
      result.y = dist * 2
    return result
  }
  result.scale = Math.abs(dist) < 0.5 ? 1.05 : 1
  switch (variant) {
    case 'card-arc-5':
      result.x = norm * gap
      result.rotate = norm * angle
      result.y = interpolate([1, -0.2, -1, -0.2, 1], progress) * yOffset
      break
    case 'card-arc-7':
      result.x = norm * gap
      result.rotate = norm * angle
      result.y = interpolate([1, 0.33, -0.17, -0.5, -0.17, 0.33, 1], progress) * yOffset
      break
    case 'card-long-arc-5':
      result.x = norm * gap
      result.rotate = norm * angle
      result.y = interpolate([1, 0.25, -0.25, 0.25, 1], progress) * yOffset
      break
    case 'card-linear-spread':
      result.x = norm * gap
      break
    case 'card-corner-fan':
      result.rotate = -10 + progress * angle
      result.scale = Math.abs(dist) < 0.5 ? 1.03 : 1
      break
    case 'card-stamp-arc':
      result.x = norm * gap
      result.rotate = interpolate([-1, -0.48, 0, 0.48, 1], progress) * angle
      result.y = interpolate([1, 0.25, -0.25, 0.25, 1], progress) * yOffset
      break
    case 'card-cascade-stagger':
      result.x = dist * gap
      result.y = -dist * yOffset - yOffset / 2
      result.rotate = dist * angle
      result.scale = Math.abs(dist) < 0.5 ? 1.05 : 0.98
      break
    case 'card-scatter-spread':
      result.x = (interpolate(SCATTER_X, progress) * gap) / 75
      result.y = (interpolate(SCATTER_Y, progress) * yOffset) / 30
      result.rotate = (interpolate(SCATTER_ROTATE, progress) * angle) / 15
      result.scale = Math.abs(dist) < 0.5 ? 1.05 : 0.98
      break
    case 'card-wheel-fan':
      result.rotate = norm * angle
      result.y = (interpolate([-8, -22, -28, -22, -8], progress) * yOffset) / 28
      result.scale = Math.abs(dist) < 0.5 ? 1.05 : 0.98
      break
  }
  result.x *= intensity
  result.y *= intensity
  result.rotate *= intensity
  return result
}

const PALETTE = [
  'var(--tx-color-danger-light-9)',
  'var(--tx-color-primary-light-9)',
  'var(--tx-color-success-light-9)',
  'var(--tx-color-warning-light-9)',
  'var(--tx-color-info-light-9)',
]

const DRAG_SLOP = 4
const FLICK = 100
const LIFT = 1.04
const CHOOSE = 1 / 3

interface LooseCardState {
  index: number
  element: HTMLElement
  x: number
  y: number
  vx: number
  vy: number
  lift: number
  liftVelocity: number
  spring: { stiffness: number, damping: number }
}

interface DragState {
  kind: 'pull' | 'scrub'
  pointerId: number
  index: number
  target: HTMLElement
  x: number
  y: number
  moved: boolean
  from: [number, number]
  min: [number, number]
  max: [number, number]
  size: [number, number]
  tracker: VelocityTracker
}

export const TxCardSpread = forwardRef<TxCardSpreadHandle, TxCardSpreadProps>(
  (
    {
      items = [],
      value,
      modelValue,
      defaultValue = 0,
      onChange,
      variant = 'card-arc-5',
      expanded: controlledExpanded,
      defaultExpanded = false,
      onExpandedChange,
      angle,
      gap,
      yOffset,
      hoverIntensity = 1,
      duration = 500,
      colorful = false,
      blurAmount = 4,
      opacityAmount = 0.4,
      showBrackets = true,
      animated = true,
      disabled = false,
      draggable = true,
      size = 'md',
      ariaLabel = 'Card spread',
      expandLabel = 'Expand cards',
      collapseLabel = 'Collapse cards',
      onSelect,
      renderItem,
      empty,
      className,
      ...rest
    },
    ref,
  ) => {
    const rootRef = useRef<HTMLDivElement | null>(null)
    const viewportRef = useRef<HTMLDivElement | null>(null)
    const stageRef = useRef<HTMLDivElement | null>(null)
    const listRef = useRef<HTMLDivElement | null>(null)

    const { active } = useMotionActivity(rootRef, animated)
    const [pointerInside, setPointerInside] = useState(false)
    const [focusInside, setFocusInside] = useState(false)
    const [pinned, setPinned] = useState(defaultExpanded)
    const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
    const [focusedIndex, setFocusedIndex] = useState<number | null>(null)
    const [localIndex, setLocalIndex] = useState(defaultValue)
    const [raisedIndex, setRaisedIndex] = useState<number | null>(null)
    const [unclipped, setUnclipped] = useState(false)
    const [dragging, setDragging] = useState(false)

    const looseRef = useRef<LooseCardState | undefined>(undefined)
    const dragRef = useRef<DragState | undefined>(undefined)
    const rafRef = useRef<number | undefined>(undefined)
    const lastFrameRef = useRef<number | undefined>(undefined)
    const suppressClickRef = useRef(false)

    const controlledValue = value ?? modelValue
    const selected = Math.max(0, Math.min(Math.max(0, items.length - 1), controlledValue ?? localIndex))
    const expanded = controlledExpanded ?? (pinned || pointerInside || focusInside)
    const focusIndex = hoveredIndex ?? focusedIndex
    const ratio = ({ xs: 0.6, sm: 0.8, md: 1, lg: 1.2 })[size]
    const defaults = SPREAD_DEFAULTS[variant]

    const cardSpring = useMemo(
      () =>
        variant === 'card-cascade-stagger'
          ? { stiffness: 200, damping: 22, mass: 0.9 }
          : { stiffness: 180, damping: 20, mass: 0.8 },
      [variant],
    )

    const resolvedMotion = useMemo(
      () => resolveMotionTransition(cardSpring, !active),
      [cardSpring, active],
    )

    const transitionCss = `transform ${active ? duration : 0}ms ${resolvedMotion.easing}, opacity ${active ? duration : 0}ms ${resolvedMotion.easing}, filter ${active ? duration : 0}ms ${resolvedMotion.easing}`

    const geometry = useMemo(
      () =>
        items.map((_, index) =>
          spreadGeometry(
            variant,
            index,
            items.length,
            expanded,
            angle ?? defaults.angle,
            gap ?? defaults.gap,
            yOffset ?? defaults.yOffset,
            hoverIntensity,
          ),
        ),
      [angle, defaults.angle, defaults.gap, defaults.yOffset, expanded, gap, hoverIntensity, items, variant, yOffset],
    )

    const stageStyle = useMemo<CSSProperties>(() => {
      const extentX = geometry.reduce((acc, pt) => Math.max(acc, Math.abs(pt.x)), 0)
      const extentY = geometry.reduce((acc, pt) => Math.max(acc, Math.abs(pt.y)), 0)
      return {
        minWidth: `${(200 + extentX * 2) * ratio}px`,
        height: `${(270 + extentY * 2) * ratio}px`,
      }
    }, [geometry, ratio])

    const releaseSpring = useCallback((flick: boolean) => {
      const nat = resolveMotionTransition(cardSpring, false).duration
      const omega = Math.sqrt(cardSpring.stiffness / cardSpring.mass) * (duration > 0 ? nat / duration : 1)
      return { stiffness: omega * omega, damping: 2 * (flick ? 0.8 : 1) * omega }
    }, [cardSpring, duration])

    const stopLoop = useCallback(() => {
      if (rafRef.current !== undefined && hasWindow()) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = undefined
      }
      lastFrameRef.current = undefined
    }, [])

    const paintLoose = useCallback((state: LooseCardState) => {
      state.element.style.translate = state.x || state.y ? `${state.x}px ${state.y}px` : ''
      state.element.style.scale = state.lift === 1 ? '' : String(state.lift)
    }, [])

    const landLoose = useCallback(() => {
      stopLoop()
      const state = looseRef.current
      looseRef.current = undefined
      setRaisedIndex(null)
      if (!state)
        return
      state.x = 0
      state.y = 0
      state.lift = 1
      paintLoose(state)
    }, [paintLoose, stopLoop])

    const stepLoop = useCallback((time: number) => {
      rafRef.current = undefined
      const state = looseRef.current
      if (!state)
        return
      const dt = lastFrameRef.current === undefined ? 1 / 60 : Math.min(0.1, Math.max(0, (time - lastFrameRef.current) / 1000))
      lastFrameRef.current = time
      const held = dragRef.current?.moved === true && dragRef.current.index === state.index
      if (!held) {
        const [x, vx] = stepSpring(state.x, state.vx, 0, state.spring, dt)
        const [y, vy] = stepSpring(state.y, state.vy, 0, state.spring, dt)
        state.x = x
        state.vx = vx
        state.y = y
        state.vy = vy
      }
      const targetLift = held ? LIFT : 1
      const [lift, liftVel] = stepSpring(state.lift, state.liftVelocity, targetLift, releaseSpring(false), dt)
      const lifted = Math.abs(lift - targetLift) < 1e-3 && Math.abs(liftVel) < 1e-2
      state.lift = lifted ? targetLift : lift
      state.liftVelocity = lifted ? 0 : liftVel
      if (!held && Math.hypot(state.x, state.y) < 0.1 && Math.hypot(state.vx, state.vy) < 1 && state.lift === 1) {
        landLoose()
        return
      }
      paintLoose(state)
      if ((!held || state.lift !== LIFT) && hasWindow())
        rafRef.current = window.requestAnimationFrame(stepLoop)
      else
        lastFrameRef.current = undefined
    }, [landLoose, paintLoose, releaseSpring])

    const startLoop = useCallback(() => {
      const state = looseRef.current
      if (!state)
        return
      const held = dragRef.current?.moved === true && dragRef.current.index === state.index
      if (!active || !(duration > 0) || !hasWindow()) {
        if (!held) {
          landLoose()
          return
        }
        state.lift = LIFT
        paintLoose(state)
        return
      }
      if (rafRef.current === undefined)
        rafRef.current = window.requestAnimationFrame(stepLoop)
    }, [active, duration, landLoose, paintLoose, stepLoop])

    const select = useCallback((index: number) => {
      if (disabled || !items[index])
        return
      setLocalIndex(index)
      onChange?.(index)
      onSelect?.(items[index]!, index)
    }, [disabled, items, onChange, onSelect])

    const toggle = useCallback(() => {
      if (disabled)
        return
      const next = !(controlledExpanded ?? pinned)
      setPinned(next)
      onExpandedChange?.(next)
    }, [controlledExpanded, disabled, onExpandedChange, pinned])

    useImperativeHandle(ref, () => ({ select, toggle }), [select, toggle])

    const endDrag = useCallback(() => {
      const state = dragRef.current
      dragRef.current = undefined
      setDragging(false)
      const owner = state?.kind === 'scrub' ? listRef.current : looseRef.current?.element
      if (state && owner?.hasPointerCapture?.(state.pointerId))
        owner.releasePointerCapture(state.pointerId)
    }, [])

    const cancelDrag = useCallback(() => {
      const state = dragRef.current
      if (!state)
        return
      endDrag()
      if (!state.moved)
        return
      suppressClickRef.current = true
      if (state.kind === 'scrub') {
        setHoveredIndex(null)
        return
      }
      if (looseRef.current) {
        looseRef.current.spring = releaseSpring(false)
        startLoop()
      }
    }, [endDrag, releaseSpring, startLoop])

    useEffect(() => {
      return () => {
        endDrag()
        stopLoop()
      }
    }, [endDrag, stopLoop])

    const itemAt = (x: number, y: number): number | null => {
      if (!hasDocument() || typeof document.elementFromPoint !== 'function')
        return null
      const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('.tx-card-spread__focus-item')
      return el && listRef.current?.contains(el) ? Number(el.dataset.index) : null
    }

    const handlePointerDown = (kind: 'pull' | 'scrub', index: number, event: ReactPointerEvent<HTMLElement>) => {
      if (!draggable || disabled || dragRef.current?.moved || event.button !== 0 || !event.isPrimary)
        return
      suppressClickRef.current = false
      dragRef.current = {
        kind,
        pointerId: event.pointerId,
        index,
        target: event.currentTarget,
        x: event.clientX,
        y: event.clientY,
        moved: false,
        from: [0, 0],
        min: [-Infinity, -Infinity],
        max: [Infinity, Infinity],
        size: [0, 0],
        tracker: createVelocityTracker(),
      }
    }

    const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
      const state = dragRef.current
      if (!state || state.pointerId !== event.pointerId)
        return
      const begins = !state.moved
      if (begins) {
        const dx = Math.abs(event.clientX - state.x)
        const dy = Math.abs(event.clientY - state.y)
        if (Math.hypot(dx, dy) < DRAG_SLOP)
          return
        if (state.kind === 'scrub' && event.pointerType !== 'mouse' && dy > dx) {
          dragRef.current = undefined
          return
        }
        const element = state.kind === 'scrub' ? listRef.current : state.target
        if (!element) {
          dragRef.current = undefined
          return
        }
        state.moved = true
        setDragging(true)
        if (state.kind === 'pull') {
          if (looseRef.current && looseRef.current.index !== state.index)
            landLoose()
          if (!looseRef.current) {
            const fits = (stageRef.current?.offsetWidth ?? 0) <= (viewportRef.current?.clientWidth ?? 0)
            setUnclipped(fits)
            looseRef.current = {
              index: state.index,
              element,
              x: 0,
              y: 0,
              vx: 0,
              vy: 0,
              lift: 1,
              liftVelocity: 0,
              spring: releaseSpring(false),
            }
          }
          setRaisedIndex(state.index)
          state.from = [looseRef.current.x, looseRef.current.y]
        }
        try {
          element.setPointerCapture?.(event.pointerId)
        }
        catch {
          // Ignore synthetic pointer ids
        }
      }
      event.preventDefault()
      if (state.kind === 'scrub') {
        setHoveredIndex(itemAt(event.clientX, event.clientY))
        return
      }
      const loose = looseRef.current
      if (!loose)
        return
      loose.x = tether(state.from[0] + event.clientX - state.x, state.min[0], state.max[0], state.size[0])
      loose.y = tether(state.from[1] + event.clientY - state.y, state.min[1], state.max[1], state.size[1])
      paintLoose(loose)
      if (begins) {
        state.tracker.reset(event.timeStamp, loose.x, loose.y)
        startLoop()
      }
      else {
        state.tracker.push(event.timeStamp, loose.x, loose.y)
      }
    }

    const handlePointerUp = (event: ReactPointerEvent<HTMLElement>) => {
      const state = dragRef.current
      if (!state || state.pointerId !== event.pointerId)
        return
      endDrag()
      if (!state.moved)
        return
      suppressClickRef.current = true
      if (state.kind === 'scrub') {
        const idx = itemAt(event.clientX, event.clientY)
        if (idx !== null)
          select(idx)
        return
      }
      const loose = looseRef.current
      if (!loose)
        return
      const [vx, vy] = state.tracker.velocity(event.timeStamp)
      const rad = ((geometry[state.index]?.rotate ?? 0) * Math.PI) / 180
      const px = loose.x + projectMomentum(vx)
      const py = loose.y + projectMomentum(vy)
      const along = px * Math.sin(rad) - py * Math.cos(rad)
      const across = px * Math.cos(rad) + py * Math.sin(rad)
      if (along > CHOOSE * 176 * ratio && along > Math.abs(across))
        select(state.index)
      loose.vx = vx
      loose.vy = vy
      loose.spring = releaseSpring(Math.hypot(vx, vy) >= FLICK)
      startLoop()
    }

    const handleChoose = (index: number, event: ReactMouseEvent<HTMLElement>) => {
      if (suppressClickRef.current && event.detail > 0) {
        event.preventDefault()
        suppressClickRef.current = false
        return
      }
      if (disabled) {
        event.preventDefault()
        return
      }
      select(index)
    }

    const cardStyleAt = (index: number): CSSProperties => {
      const pt = geometry[index]
      const item = items[index]
      if (!pt)
        return {}
      return {
        width: `${128 * ratio}px`,
        height: `${176 * ratio}px`,
        transform: `translate(-50%, -50%) translate(${pt.x * ratio}px, ${pt.y * ratio}px) rotate(${pt.rotate}deg) scale(${pt.scale})`,
        transformOrigin: pt.origin,
        zIndex: raisedIndex === index ? items.length + 1 : pt.z,
        transition: transitionCss,
        backgroundColor: item?.color ?? (colorful ? PALETTE[index % PALETTE.length] : undefined),
      }
    }

    const focusEase = resolveMotionTransition({ stiffness: 350, damping: 20 }, !active).easing
    const blurStyleAt = (index: number): CSSProperties => {
      const inactive = focusIndex !== null && focusIndex !== index
      return cssVars(
        {
          '--tx-focus-transition': `transform ${active ? duration : 0}ms ${focusEase}, opacity ${active ? duration : 0}ms ease`,
        },
        {
          filter: inactive ? `blur(${blurAmount}px)` : 'none',
          opacity: inactive ? opacityAmount : 1,
          transition: transitionCss,
        },
      )
    }

    return (
      <div
        {...rest}
        ref={rootRef}
        className={cn(
          'tx-card-spread',
          {
            'is-expanded': expanded,
            'is-disabled': disabled,
            'is-draggable': draggable && !disabled,
            'is-dragging': dragging,
          },
          className,
        )}
        data-variant={variant}
        role="group"
        aria-label={ariaLabel}
        onPointerEnter={() => setPointerInside(true)}
        onPointerLeave={() => {
          setPointerInside(false)
          setHoveredIndex(null)
        }}
        onFocus={() => setFocusInside(true)}
        onBlur={(e) => {
          if (!rootRef.current?.contains(e.relatedTarget as Node | null)) {
            setFocusInside(false)
            setFocusedIndex(null)
          }
        }}
        onKeyDown={(e) => {
          rest.onKeyDown?.(e)
          if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
            return
          if (e.key === 'ArrowRight') {
            e.preventDefault()
            select(Math.min(items.length - 1, selected + 1))
          }
          else if (e.key === 'ArrowLeft') {
            e.preventDefault()
            select(Math.max(0, selected - 1))
          }
          else if (e.key === 'Home') {
            e.preventDefault()
            select(0)
          }
          else if (e.key === 'End') {
            e.preventDefault()
            select(items.length - 1)
          }
          else if (e.key === 'Escape') {
            if (dragRef.current?.moved) {
              e.preventDefault()
              cancelDrag()
            }
            else {
              setPinned(false)
              onExpandedChange?.(false)
            }
          }
        }}
      >
        {items.length === 0
          ? empty ?? null
          : variant === 'focus-blur'
            ? (
                <div
                  ref={listRef}
                  className="tx-card-spread__focus-list"
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={e => dragRef.current?.pointerId === e.pointerId && cancelDrag()}
                >
                  {items.map((item, index) => {
                    const body = renderItem
                      ? renderItem({ item, index, selected: selected === index, expanded })
                      : item.title
                    const cls = cn('tx-card-spread__focus-item', { 'has-brackets': showBrackets && focusIndex === index })
                    if (item.href) {
                      return (
                        <a
                          key={item.id ?? index}
                          href={disabled ? undefined : item.href}
                          aria-disabled={disabled || undefined}
                          className={cls}
                          style={blurStyleAt(index)}
                          data-index={index}
                          draggable={draggable ? false : undefined}
                          onPointerDown={e => handlePointerDown('scrub', index, e)}
                          onPointerEnter={() => setHoveredIndex(index)}
                          onPointerLeave={() => setHoveredIndex(null)}
                          onFocus={() => setFocusedIndex(index)}
                          onClick={e => handleChoose(index, e)}
                        >
                          {body}
                        </a>
                      )
                    }
                    return (
                      <button
                        key={item.id ?? index}
                        type="button"
                        disabled={disabled}
                        aria-disabled={disabled || undefined}
                        className={cls}
                        style={blurStyleAt(index)}
                        data-index={index}
                        onPointerDown={e => handlePointerDown('scrub', index, e)}
                        onPointerEnter={() => setHoveredIndex(index)}
                        onPointerLeave={() => setHoveredIndex(null)}
                        onFocus={() => setFocusedIndex(index)}
                        onClick={e => handleChoose(index, e)}
                      >
                        {body}
                      </button>
                    )
                  })}
                </div>
              )
            : (
                <>
                  <div ref={viewportRef} className={cn('tx-card-spread__viewport', { 'is-unclipped': raisedIndex !== null && unclipped })}>
                    <div
                      ref={stageRef}
                      className="tx-card-spread__stage"
                      style={stageStyle}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={e => dragRef.current?.pointerId === e.pointerId && cancelDrag()}
                    >
                      {items.map((item, index) => (
                        <button
                          key={item.id ?? index}
                          type="button"
                          className={cn('tx-card-spread__card', {
                            'is-selected': selected === index,
                            'is-stamp': variant === 'card-stamp-arc',
                          })}
                          style={cardStyleAt(index)}
                          disabled={disabled}
                          aria-pressed={selected === index}
                          aria-label={item.title || `${ariaLabel} ${index + 1}`}
                          onPointerDown={e => handlePointerDown('pull', index, e)}
                          onClick={e => handleChoose(index, e)}
                        >
                          {renderItem
                            ? renderItem({ item, index, selected: selected === index, expanded })
                            : (
                                <>
                                  {item.src && (
                                    <img
                                      className="tx-card-spread__image"
                                      src={item.src}
                                      alt={item.alt ?? item.title ?? ''}
                                      draggable={false}
                                    />
                                  )}
                                  <span className="tx-card-spread__content">
                                    <span>{item.title}</span>
                                    {item.description && <small>{item.description}</small>}
                                  </span>
                                </>
                              )}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="tx-card-spread__toggle"
                    disabled={disabled}
                    aria-expanded={expanded}
                    onClick={toggle}
                  >
                    {(controlledExpanded ?? pinned) ? collapseLabel : expandLabel}
                  </button>
                </>
              )}
      </div>
    )
  },
)
