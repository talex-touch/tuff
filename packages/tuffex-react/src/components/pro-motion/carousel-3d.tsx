import type { VelocityTracker } from '@talex-touch/tuffex-core'
import type { CSSProperties, HTMLAttributes, MouseEvent as ReactMouseEvent, ReactNode, PointerEvent as ReactPointerEvent } from 'react'
import type { MotionCardItem } from './card-spread'
import {
  createVelocityTracker,
  drawnScale,
  hasWindow,
  projectMomentum,
  rubberband,
  stepSpring,
} from '@talex-touch/tuffex-core'
import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { cn } from '../../utils/cn'
import { TxSlider } from '../TxSlider'
import { MOTION_SPRING_PRESETS, resolveMotionTransition, useMotionActivity } from './_shared'

export const CAROUSEL_3D_VARIANTS = [
  'card-carousel',
  'card-cover-flow',
  'card-time-machine',
  'card-carousel-mono',
  'card-cover-flow-mono',
  'card-time-machine-mono',
] as const

export type Carousel3DVariant = typeof CAROUSEL_3D_VARIANTS[number]

export interface Carousel3DSlotProps {
  item: MotionCardItem
  index: number
  active: boolean
}

export interface TxCarousel3DHandle {
  previous: () => void
  next: () => void
  select: (index: number) => void
}

export interface TxCarousel3DProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  items: MotionCardItem[]
  value?: number
  modelValue?: number
  defaultValue?: number
  onValueChange?: (index: number) => void
  onChange?: (item: MotionCardItem, index: number) => void
  variant?: Carousel3DVariant
  expanded?: boolean
  loop?: boolean
  animated?: boolean
  disabled?: boolean
  draggable?: boolean
  controls?: boolean
  dots?: boolean
  timeline?: boolean
  timelineHover?: boolean
  duration?: number
  size?: 'xs' | 'sm' | 'md' | 'lg'
  ariaLabel?: string
  previousLabel?: string
  nextLabel?: string
  itemLabel?: string
  timelineLabel?: string
  renderItem?: (props: Carousel3DSlotProps) => ReactNode
  renderCaption?: (props: Carousel3DSlotProps) => ReactNode
  empty?: ReactNode
}

type CarouselMode = 'carousel' | 'cover-flow' | 'time-machine'

const MODE_SPRINGS: Record<CarouselMode, { stiffness: number, damping: number, mass: number }> = {
  'carousel': MOTION_SPRING_PRESETS.smooth,
  'cover-flow': { stiffness: 200, damping: 25, mass: 1 },
  'time-machine': { stiffness: 250, damping: 25, mass: 0.8 },
}

const DRAG_SLOP = 4
const FLICK = 100
const DECELERATION = 0.99

interface DragState {
  pointerId: number
  x: number
  y: number
  from: number
  size: number
  scale: number
  moved: boolean
  tracker: VelocityTracker
}

export const TxCarousel3D = forwardRef<TxCarousel3DHandle, TxCarousel3DProps>(
  (
    {
      items,
      value,
      modelValue,
      defaultValue,
      onValueChange,
      onChange,
      variant = 'card-carousel',
      expanded: controlledExpanded,
      loop = false,
      animated = true,
      disabled = false,
      draggable = true,
      controls = true,
      dots = true,
      timeline = true,
      timelineHover = true,
      duration = 800,
      size = 'md',
      ariaLabel = 'Card carousel',
      previousLabel = 'Previous',
      nextLabel = 'Next',
      itemLabel = 'Item',
      timelineLabel = 'Timeline',
      renderItem,
      renderCaption,
      empty,
      className,
      ...rest
    },
    ref,
  ) => {
    const mode: CarouselMode = variant.includes('time-machine')
      ? 'time-machine'
      : variant.includes('cover-flow')
        ? 'cover-flow'
        : 'carousel'
    const mono = variant.endsWith('-mono')
    const ratio = ({ xs: 0.6, sm: 0.8, md: 1, lg: 1.2 })[size]
    const pitch = (mode === 'time-machine' ? 300 : mode === 'cover-flow' ? 32 : 160) * ratio

    const rootRef = useRef<HTMLDivElement | null>(null)
    const stageRef = useRef<HTMLDivElement | null>(null)
    const filterId = `tx-carousel-${useId().replace(/[^\w-]/g, '')}`
    const { active } = useMotionActivity(rootRef, animated)

    const initialIdx = defaultValue ?? (mode === 'time-machine' ? 0 : Math.min(2, Math.max(0, items.length - 1)))
    const [localIndex, setLocalIndex] = useState(initialIdx)
    const [hovered, setHovered] = useState(false)
    const [focused, setFocused] = useState(false)
    const [hoverPosition, setHoverPosition] = useState<number | null>(null)
    const [dragging, setDragging] = useState(false)

    const controlledValue = value ?? modelValue
    const current = items.length > 0
      ? Math.max(0, Math.min(items.length - 1, controlledValue ?? localIndex))
      : 0
    const expanded = controlledExpanded ?? (hovered || focused)

    const [position, setPosition] = useState(current)
    const [spread, setSpread] = useState(expanded ? 1 : 0)

    const posRef = useRef(current)
    const velRef = useRef(0)
    const spreadRef = useRef(expanded ? 1 : 0)
    const spreadVelRef = useRef(0)
    const releaseRef = useRef<{ target: number, spring: { stiffness: number, damping: number } } | undefined>(undefined)
    const dragRef = useRef<DragState | undefined>(undefined)
    const rafRef = useRef<number | undefined>(undefined)
    const lastFrameRef = useRef<number | undefined>(undefined)
    const suppressClickRef = useRef(false)

    const motionSpec = useMemo(() => resolveMotionTransition(MODE_SPRINGS[mode], !active), [mode, active])
    const scaledSpring = useMemo(() => {
      const cfg = MODE_SPRINGS[mode]
      const nat = resolveMotionTransition(cfg, false).duration
      const sc = nat > 0 && duration > 0 ? nat / duration : 1
      return { stiffness: cfg.stiffness * sc * sc, damping: cfg.damping * sc, mass: cfg.mass }
    }, [duration, mode])

    const transitionCss = `transform ${active ? duration : 0}ms ${motionSpec.easing}, opacity ${active ? duration : 0}ms ${motionSpec.easing}`

    const stopLoop = useCallback(() => {
      if (rafRef.current !== undefined && hasWindow()) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = undefined
      }
      lastFrameRef.current = undefined
    }, [])

    const land = useCallback(() => {
      stopLoop()
      if (!dragRef.current?.moved) {
        posRef.current = current
        velRef.current = 0
        releaseRef.current = undefined
        setPosition(current)
      }
      const fanned = expanded ? 1 : 0
      spreadRef.current = fanned
      spreadVelRef.current = 0
      setSpread(fanned)
    }, [current, expanded, stopLoop])

    const settle = (val: number, spd: number, target: number, cfg: { stiffness: number, damping: number, mass?: number }, dt: number): [number, number] => {
      if (val === target && spd === 0)
        return [target, 0]
      const [n, ns] = stepSpring(val, spd, target, cfg, dt)
      return Math.abs(n - target) < 1e-3 && Math.abs(ns) < 1e-2 ? [target, 0] : [n, ns]
    }

    const startLoop = useCallback(() => {
      if (!active || !(duration > 0) || !hasWindow()) {
        land()
        return
      }
      if (rafRef.current !== undefined)
        return
      const step = (time: number) => {
        rafRef.current = undefined
        const dt = lastFrameRef.current === undefined ? 1 / 60 : Math.min(0.1, Math.max(0, (time - lastFrameRef.current) / 1000))
        lastFrameRef.current = time
        let moving = false
        if (!dragRef.current?.moved) {
          const [nv, ns] = settle(posRef.current, velRef.current, current, releaseRef.current?.spring ?? scaledSpring, dt)
          posRef.current = nv
          velRef.current = ns
          setPosition(nv)
          if (ns === 0 && nv === current)
            releaseRef.current = undefined
          else
            moving = true
        }
        const fanned = expanded ? 1 : 0
        const [na, nas] = mode === 'carousel'
          ? settle(spreadRef.current, spreadVelRef.current, fanned, scaledSpring, dt)
          : [fanned, 0]
        spreadRef.current = na
        spreadVelRef.current = nas
        setSpread(na)
        if (nas !== 0 || na !== fanned)
          moving = true
        if (moving)
          rafRef.current = window.requestAnimationFrame(step)
        else
          lastFrameRef.current = undefined
      }
      rafRef.current = window.requestAnimationFrame(step)
    }, [active, current, duration, expanded, land, mode, scaledSpring])

    useEffect(() => {
      startLoop()
    }, [current, expanded, startLoop])

    useEffect(() => {
      return () => stopLoop()
    }, [stopLoop])

    const select = useCallback((index: number) => {
      if (disabled || !items.length || !Number.isFinite(index))
        return
      const count = items.length
      const next = loop
        ? ((Math.round(index) % count) + count) % count
        : Math.max(0, Math.min(count - 1, Math.round(index)))
      if (next === current)
        return
      setLocalIndex(next)
      onValueChange?.(next)
      const item = items[next]
      if (item)
        onChange?.(item, next)
    }, [current, disabled, items, loop, onChange, onValueChange])

    const previous = useCallback(() => select(current - 1), [current, select])
    const next = useCallback(() => select(current + 1), [current, select])

    useImperativeHandle(ref, () => ({ previous, next, select }), [next, previous, select])

    const releaseSpring = useCallback((flick: boolean) => {
      const omega = Math.sqrt(scaledSpring.stiffness / scaledSpring.mass)
      return { stiffness: omega * omega, damping: 2 * (flick ? 0.8 : 1) * omega }
    }, [scaledSpring])

    const endDrag = useCallback(() => {
      const st = dragRef.current
      dragRef.current = undefined
      setDragging(false)
      if (st && stageRef.current?.hasPointerCapture?.(st.pointerId))
        stageRef.current.releasePointerCapture(st.pointerId)
    }, [])

    const cancelDrag = useCallback(() => {
      const st = dragRef.current
      if (!st)
        return
      endDrag()
      if (!st.moved)
        return
      suppressClickRef.current = true
      releaseRef.current = { target: current, spring: releaseSpring(false) }
      startLoop()
    }, [current, endDrag, releaseSpring, startLoop])

    const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!draggable || disabled || dragRef.current?.moved || event.button !== 0 || !event.isPrimary)
        return
      suppressClickRef.current = false
      const vertical = mode === 'time-machine'
      const el = stageRef.current
      const bounds = el?.getBoundingClientRect()
      const drawn = (vertical ? bounds?.height : bounds?.width) ?? 0
      const scale = el ? drawnScale(el, bounds)[vertical ? 'y' : 'x'] : 1
      dragRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        from: posRef.current,
        size: drawn / Math.max(0.01, scale),
        scale: Math.max(0.01, scale),
        moved: false,
        tracker: createVelocityTracker(),
      }
    }

    const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
      const st = dragRef.current
      if (!st || st.pointerId !== event.pointerId)
        return
      const begins = !st.moved
      if (begins) {
        const dx = Math.abs(event.clientX - st.x)
        const dy = Math.abs(event.clientY - st.y)
        if (Math.hypot(dx, dy) < DRAG_SLOP)
          return
        if (event.pointerType !== 'mouse' && (mode === 'time-machine' ? dx > dy : dy > dx)) {
          dragRef.current = undefined
          return
        }
        st.moved = true
        st.from = posRef.current
        velRef.current = 0
        releaseRef.current = undefined
        setDragging(true)
        try {
          stageRef.current?.setPointerCapture?.(event.pointerId)
        }
        catch {
          // Ignore synthetic pointer ids
        }
      }
      event.preventDefault()
      const delta = mode === 'time-machine' ? event.clientY - st.y : -(event.clientX - st.x)
      const raw = st.from + delta / st.scale / Math.max(1, pitch)
      const edge = Math.max(0, Math.min(Math.max(0, items.length - 1), raw))
      const nextPos = edge + rubberband((raw - edge) * pitch, st.size) / Math.max(1, pitch)
      posRef.current = nextPos
      setPosition(nextPos)
      if (begins)
        st.tracker.reset(event.timeStamp, nextPos * pitch)
      else
        st.tracker.push(event.timeStamp, nextPos * pitch)
    }

    const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
      const st = dragRef.current
      if (!st || st.pointerId !== event.pointerId)
        return
      endDrag()
      if (!st.moved)
        return
      suppressClickRef.current = true
      const [speed] = st.tracker.velocity(event.timeStamp)
      const target = Math.max(
        0,
        Math.min(
          Math.max(0, items.length - 1),
          Math.round(posRef.current + projectMomentum(speed, DECELERATION) / Math.max(1, pitch)),
        ),
      )
      velRef.current = speed / Math.max(1, pitch)
      releaseRef.current = { target, spring: releaseSpring(Math.abs(speed) >= FLICK) }
      select(target)
      startLoop()
    }

    const handleChoose = (index: number, event: ReactMouseEvent<HTMLButtonElement>) => {
      if (suppressClickRef.current && event.detail > 0) {
        suppressClickRef.current = false
        return
      }
      select(index)
    }

    const slideStyleAt = (index: number): CSSProperties => {
      const offset = index - position
      const distance = Math.abs(offset)
      const near = Math.min(1, distance)
      let transform: string
      let opacity = 1
      let width: number
      let height: number
      if (mode === 'cover-flow') {
        width = 80
        height = (80 * 4) / 3
        const depth = distance <= 1 ? 50 - distance * 100 : -distance * 50
        const scale = distance <= 1 ? 1.1 - distance * 0.18 : 1 - distance * 0.08
        transform = `translate(-50%, -50%) translate3d(${offset * 32 * ratio}px, 0, ${depth * ratio}px) rotateY(${-Math.sign(offset) * 38 * near}deg) scale(${Math.max(0, scale)})`
        opacity = distance <= 2 ? 1 - distance * 0.25 : Math.max(0, (3 - distance) * 0.5)
      }
      else if (mode === 'time-machine') {
        width = 220
        height = 135
        const gone = Math.min(1, Math.max(0, -offset))
        transform = offset < 0
          ? `translate(-50%, -50%) translate3d(0, ${300 * gone * ratio}px, ${200 * gone * ratio}px) rotateX(${-20 * gone}deg) scale(${1 + 0.3 * gone})`
          : `translate(-50%, -50%) translate3d(0, ${-offset * 12 * ratio}px, ${-offset * 60 * ratio}px) rotateX(${offset * 2}deg) scale(1)`
        opacity = offset < 0 ? 1 - gone : Math.max(0, 1 - distance * 0.2)
      }
      else {
        width = 110
        height = 110
        const resting = 0.8 - 0.15 * spread
        transform = `translate(-50%, -50%) translate(${offset * 160 * ratio}px, ${offset * 24 * spread * ratio}px) rotate(${offset * (5 + 15 * spread)}deg) scale(${1.05 + (resting - 1.05) * near})`
      }
      return {
        width: `${width * ratio}px`,
        height: `${height * ratio}px`,
        transform,
        opacity,
        zIndex: mode === 'time-machine' ? items.length - index : 1000 - Math.round(distance * 100),
        pointerEvents: opacity <= 0 ? 'none' : undefined,
        filter: mode === 'time-machine' ? `url(#${filterId})` : undefined,
      }
    }

    const timelineNodes = useMemo(() => {
      const list: Array<{ position: number, index: number, main: boolean }> = []
      items.forEach((_, idx) => {
        list.push({ position: idx, index: idx, main: true })
        if (idx < items.length - 1) {
          list.push({ position: idx + 0.33, index: idx, main: false })
          list.push({ position: idx + 0.66, index: idx + 1, main: false })
        }
      })
      return list
    }, [items])

    const currentItem = items[current]

    return (
      <div
        {...rest}
        ref={rootRef}
        className={cn(
          'tx-carousel-3d',
          `is-${mode}`,
          {
            'is-mono': mono,
            'is-draggable': draggable && !disabled,
            'is-dragging': dragging,
          },
          className,
        )}
        data-variant={variant}
        role="region"
        aria-roledescription="carousel"
        aria-label={ariaLabel}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => {
          setHovered(false)
          setHoverPosition(null)
        }}
        onFocus={() => setFocused(true)}
        onBlur={(e) => {
          if (!rootRef.current?.contains(e.relatedTarget as Node | null)) {
            setFocused(false)
            setHoverPosition(null)
          }
        }}
        onKeyDown={(e) => {
          rest.onKeyDown?.(e)
          if (e.target instanceof HTMLInputElement)
            return
          if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
            e.preventDefault()
            next()
          }
          else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
            e.preventDefault()
            previous()
          }
          else if (e.key === 'Home') {
            e.preventDefault()
            select(0)
          }
          else if (e.key === 'End') {
            e.preventDefault()
            select(items.length - 1)
          }
          else if (e.key === 'Escape' && dragRef.current?.moved) {
            e.preventDefault()
            cancelDrag()
          }
        }}
      >
        {items.length === 0
          ? empty ?? null
          : (
              <>
                {mode === 'time-machine' && (
                  <svg className="tx-carousel-3d__defs" aria-hidden="true">
                    <defs>
                      <filter id={filterId}>
                        <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur" />
                        <feColorMatrix
                          in="blur"
                          mode="matrix"
                          values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -6"
                          result="goo"
                        />
                        <feBlend in="SourceGraphic" in2="goo" />
                      </filter>
                    </defs>
                  </svg>
                )}

                <div className="tx-carousel-3d__spatial" style={{ minHeight: `${240 * ratio}px` }}>
                  <div
                    ref={stageRef}
                    className="tx-carousel-3d__stage"
                    style={{
                      height: `${220 * ratio}px`,
                      perspective: `${(mode === 'time-machine' ? 800 : 1000) * ratio}px`,
                    }}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={e => dragRef.current?.pointerId === e.pointerId && cancelDrag()}
                  >
                    {items.map((item, index) => (
                      <button
                        key={item.id ?? index}
                        type="button"
                        className={cn('tx-carousel-3d__slide', { 'is-active': current === index })}
                        style={slideStyleAt(index)}
                        disabled={disabled}
                        aria-label={item.title || `${itemLabel} ${index + 1}`}
                        aria-current={current === index ? 'true' : undefined}
                        tabIndex={current === index ? 0 : -1}
                        onClick={e => handleChoose(index, e)}
                      >
                        {renderItem
                          ? renderItem({ item, index, active: current === index })
                          : item.src && !mono
                            ? <img src={item.src} alt={item.alt ?? item.title ?? ''} draggable={false} />
                            : (
                                <span className="tx-carousel-3d__content">
                                  <span>{item.title || `${itemLabel} ${index + 1}`}</span>
                                  {item.description && <small>{item.description}</small>}
                                </span>
                              )}
                      </button>
                    ))}
                  </div>

                  {mode === 'time-machine' && timeline && (
                    <div
                      className="tx-carousel-3d__timeline"
                      aria-label={timelineLabel}
                      onPointerLeave={() => setHoverPosition(null)}
                    >
                      {timelineNodes.map((node) => {
                        const near = hoverPosition !== null && Math.abs(node.position - hoverPosition) <= 0.5
                        const isSel = Math.round(node.position) === current
                        const scale = hoverPosition === null ? 1 : node.main ? (isSel ? 1.4 : near ? 1.25 : 1) : (near ? 1.15 : 1)
                        return (
                          <button
                            key={node.position}
                            type="button"
                            className={cn('tx-carousel-3d__tick', { 'is-main': node.main, 'is-selected': node.index === current })}
                            disabled={disabled}
                            aria-label={`${timelineLabel}: ${items[node.index]?.date || items[node.index]?.title || `${itemLabel} ${node.index + 1}`}`}
                            aria-current={node.main && node.index === current ? 'true' : undefined}
                            onPointerEnter={() => {
                              setHoverPosition(node.position)
                              if (timelineHover)
                                select(node.position)
                            }}
                            onFocus={() => {
                              setHoverPosition(node.position)
                              if (timelineHover)
                                select(node.position)
                            }}
                            onClick={() => select(node.position)}
                          >
                            {node.main && (
                              <span
                                className="tx-carousel-3d__date"
                                style={{
                                  opacity: hoverPosition === node.position ? 1 : 0,
                                  transform: hoverPosition === node.position ? 'translateY(0) scale(1)' : 'translateY(-2px) scale(0.8)',
                                  transition: transitionCss,
                                }}
                              >
                                {items[node.index]?.date || items[node.index]?.title}
                              </span>
                            )}
                            <span
                              className="tx-carousel-3d__line"
                              style={{
                                transform: `scaleX(${scale})`,
                                opacity: node.main ? 1 : near ? 0.5 : 0.3,
                                transition: transitionCss,
                              }}
                            />
                          </button>
                        )
                      })}
                      <TxSlider
                        className="tx-carousel-3d__scrubber"
                        value={current}
                        min={0}
                        max={Math.max(0, items.length - 1)}
                        step={1}
                        disabled={disabled}
                        aria-label={timelineLabel}
                        onChange={val => select(val)}
                      />
                    </div>
                  )}
                </div>

                <div className="tx-carousel-3d__caption" aria-live="polite" aria-atomic="true">
                  {currentItem && renderCaption
                    ? renderCaption({ item: currentItem, index: current, active: true })
                    : <span>{currentItem?.title ?? ''}</span>}
                </div>

                {(controls || dots) && (
                  <div className="tx-carousel-3d__controls">
                    {controls && (
                      <button type="button" disabled={disabled || (!loop && current === 0)} onClick={previous}>
                        {previousLabel}
                      </button>
                    )}
                    {dots && (
                      <div className="tx-carousel-3d__dots">
                        {items.map((item, index) => (
                          <button
                            key={item.id ?? index}
                            type="button"
                            className={cn('tx-carousel-3d__dot', { 'is-active': current === index })}
                            disabled={disabled}
                            aria-label={`${itemLabel} ${index + 1}: ${item.title || ''}`}
                            aria-current={current === index ? 'true' : undefined}
                            onClick={() => select(index)}
                          >
                            <span style={{ transition: `width ${active ? 300 : 0}ms ${motionSpec.easing}` }} />
                          </button>
                        ))}
                      </div>
                    )}
                    {controls && (
                      <button type="button" disabled={disabled || (!loop && current === items.length - 1)} onClick={next}>
                        {nextLabel}
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
      </div>
    )
  },
)
