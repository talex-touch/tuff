import type { VelocityTracker } from '@talex-touch/tuffex-core'
import type { HTMLAttributes, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode, PointerEvent as ReactPointerEvent } from 'react'
import type { FlipOverlaySurface } from './flip-overlay'
import { createVelocityTracker, hasWindow, rubberband, stepSpring } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { cssVars, useMotionActivity } from './_shared'

export type MotionDockId = string | number

export interface MotionDockItem {
  id: MotionDockId
  label: string
  disabled?: boolean
  href?: string
}

export interface MotionDockLabels {
  dock: string
  instructions: string
  reordered: string
}

export const MOTION_DOCK_DEFAULT_LABELS: MotionDockLabels = {
  dock: 'Application dock',
  instructions: 'Use Left and Right to move focus, Home and End to reach the first and last item. Use Alt with these keys to reorder. Enter or Space activates an item. Escape cancels a pointer drag.',
  reordered: 'Moved {label} to position {position} of {total}.',
}

export interface MotionDockReorder {
  id: MotionDockId
  from: number
  to: number
  source: 'pointer' | 'keyboard'
}

export interface TxMotionDockProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  items: readonly MotionDockItem[]
  activeId?: MotionDockId
  onActiveIdChange?: (id: MotionDockId) => void
  onItemsChange?: (items: MotionDockItem[]) => void
  onReorder?: (items: MotionDockItem[], detail: MotionDockReorder) => void
  onSelect?: (item: MotionDockItem, index: number) => void
  reorderable?: boolean
  disabled?: boolean
  paused?: boolean
  size?: 'xs' | 'sm' | 'md' | 'lg'
  itemSize?: number
  magnifiedSize?: number
  distance?: number
  showLabels?: boolean
  /** Default `refraction` per TuffEx Design Rules. */
  surface?: FlipOverlaySurface
  labels?: Partial<MotionDockLabels>
  renderItem?: (ctx: { item: MotionDockItem, index: number, active: boolean, dragging: boolean }) => ReactNode
  renderIcon?: (ctx: { item: MotionDockItem, index: number }) => ReactNode
  renderLabel?: (ctx: { item: MotionDockItem, index: number }) => ReactNode
}

interface Axis { value: number, velocity: number, target: number }
interface ItemMotion { size: Axis, x: Axis, y: Axis, lift: Axis, released: boolean }
interface DragState {
  id: MotionDockId
  pointerId: number
  startX: number
  startY: number
  grab: number
  moved: boolean
  capture: HTMLElement
  original: MotionDockItem[]
  tracker: VelocityTracker
}

const SIZES: Record<string, number> = { xs: 20, sm: 24, md: 28, lg: 36 }
const SIZE_SPRING = { mass: 0.1, stiffness: 220, damping: 16 }
const MOVE_SPRING = { stiffness: 440, damping: 42 }
const DROP_SPRING = { stiffness: 320, damping: 29 }
const LIFT = 1.06
const DRAG_SLOP = 4

function makeAxis(val: number): Axis {
  return { value: val, velocity: 0, target: val }
}

function advanceAxis(state: Axis, spring: { stiffness: number, damping: number, mass?: number }, dt: number, eps: number): boolean {
  if (state.value === state.target && state.velocity === 0)
    return false
  const [v, vel] = stepSpring(state.value, state.velocity, state.target, spring, dt)
  if (Math.abs(v - state.target) <= eps && Math.abs(vel) <= eps * 20) {
    state.value = state.target
    state.velocity = 0
    return false
  }
  state.value = v
  state.velocity = vel
  return true
}

export const TxMotionDock = forwardRef<HTMLDivElement, TxMotionDockProps>((
  {
    items,
    activeId,
    onActiveIdChange,
    onItemsChange,
    onReorder,
    onSelect,
    reorderable = true,
    disabled = false,
    paused = false,
    size = 'md',
    itemSize: itemSizeProp,
    magnifiedSize,
    distance: distanceProp,
    showLabels = false,
    surface = 'refraction',
    labels: labelsProp,
    renderItem,
    renderIcon,
    renderLabel,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const shelfRef = useRef<HTMLDivElement | null>(null)
  const instructionsId = useId()
  const { active, present, reduced } = useMotionActivity(rootRef, !paused && !disabled)
  const animated = present && !reduced

  const labels = useMemo(() => ({ ...MOTION_DOCK_DEFAULT_LABELS, ...labelsProp }), [labelsProp])
  const baseSize = itemSizeProp !== undefined && Number.isFinite(itemSizeProp)
    ? Math.max(16, itemSizeProp)
    : (SIZES[size] ?? 28)
  const peakSize = magnifiedSize !== undefined && Number.isFinite(magnifiedSize)
    ? Math.max(baseSize, magnifiedSize)
    : (baseSize * 44) / 28
  const distance = distanceProp !== undefined && Number.isFinite(distanceProp)
    ? Math.max(1, distanceProp)
    : (baseSize * 80) / 28

  const [focusId, setFocusId] = useState<MotionDockId | undefined>(() => items.find(i => !i.disabled)?.id)
  const [localOrder, setLocalOrder] = useState<MotionDockItem[] | null>(null)
  const [draggedId, setDraggedId] = useState<MotionDockId | undefined>(undefined)
  const [announcement, setAnnouncement] = useState('')

  const displayedItems = localOrder ?? items
  const elementsRef = useRef<Map<MotionDockId, HTMLElement>>(new Map())
  const motionsRef = useRef<Map<MotionDockId, ItemMotion>>(new Map())
  const rafRef = useRef<number | undefined>(undefined)
  const lastFrameRef = useRef<number | undefined>(undefined)
  const dragRef = useRef<DragState | undefined>(undefined)
  const suppressClickRef = useRef<MotionDockId | undefined>(undefined)

  useEffect(() => {
    const ids = new Set(items.map(i => i.id))
    for (const id of motionsRef.current.keys()) {
      if (!ids.has(id))
        motionsRef.current.delete(id)
    }
    if (!items.some(i => i.id === focusId && !i.disabled))
      setFocusId(items.find(i => !i.disabled)?.id)
  }, [focusId, items])

  const motionOf = useCallback((id: MotionDockId): ItemMotion => {
    let m = motionsRef.current.get(id)
    if (!m) {
      m = { size: makeAxis(baseSize), x: makeAxis(0), y: makeAxis(0), lift: makeAxis(1), released: false }
      motionsRef.current.set(id, m)
    }
    return m
  }, [baseSize])

  const paintItem = useCallback((id: MotionDockId, m: ItemMotion) => {
    const el = elementsRef.current.get(id)
    if (!el)
      return
    el.style.setProperty('--tx-motion-dock-item-size', `${m.size.value}px`)
    el.style.translate = m.x.value || m.y.value ? `${m.x.value}px ${m.y.value}px` : ''
    el.style.scale = m.lift.value === 1 ? '' : String(m.lift.value)
  }, [])

  const stopLoop = useCallback(() => {
    if (rafRef.current !== undefined && hasWindow()) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = undefined
    }
    lastFrameRef.current = undefined
  }, [])

  const startLoop = useCallback(() => {
    if (!hasWindow() || rafRef.current !== undefined || motionsRef.current.size === 0)
      return
    const step = (time: number) => {
      rafRef.current = undefined
      const dt = lastFrameRef.current === undefined ? 1 / 60 : Math.min(0.1, Math.max(0, (time - lastFrameRef.current) / 1000))
      lastFrameRef.current = time
      let moving = false
      for (const [id, m] of motionsRef.current) {
        if (active)
          moving = advanceAxis(m.size, SIZE_SPRING, dt, 0.02) || moving
        else
          m.size = makeAxis(baseSize)
        const isHeld = dragRef.current?.moved === true && dragRef.current.id === id
        if (animated) {
          if (!isHeld) {
            const sp = m.released ? DROP_SPRING : MOVE_SPRING
            moving = advanceAxis(m.x, sp, dt, 0.05) || moving
            moving = advanceAxis(m.y, sp, dt, 0.05) || moving
            if (m.x.value === 0 && m.y.value === 0)
              m.released = false
          }
          moving = advanceAxis(m.lift, isHeld ? MOVE_SPRING : DROP_SPRING, dt, 0.0005) || moving
        }
        else {
          if (!isHeld) {
            m.x.value = m.x.target
            m.x.velocity = 0
            m.y.value = m.y.target
            m.y.velocity = 0
          }
          m.lift.value = m.lift.target
          m.lift.velocity = 0
          m.released = false
        }
        paintItem(id, m)
      }
      if (moving)
        rafRef.current = window.requestAnimationFrame(step)
      else
        lastFrameRef.current = undefined
    }
    rafRef.current = window.requestAnimationFrame(step)
  }, [active, animated, baseSize, paintItem])

  const resetSizes = useCallback(() => {
    for (const [id, m] of motionsRef.current) {
      m.size = makeAxis(baseSize)
      paintItem(id, m)
    }
  }, [baseSize, paintItem])

  useEffect(() => {
    resetSizes()
  }, [active, baseSize, peakSize, resetSizes])

  useEffect(() => {
    return () => {
      stopLoop()
      motionsRef.current.clear()
      elementsRef.current.clear()
    }
  }, [stopLoop])

  const growItem = useCallback((item: MotionDockItem, offset: number) => {
    const reach = Math.min(1, offset / distance)
    const proximity = item.disabled ? 0 : (1 + Math.cos(Math.PI * reach)) / 2
    motionOf(item.id).size.target = baseSize + (peakSize - baseSize) * proximity
  }, [baseSize, distance, motionOf, peakSize])

  const magnify = useCallback((clientX: number) => {
    if (!active) {
      resetSizes()
      return
    }
    for (const item of displayedItems) {
      const bounds = elementsRef.current.get(item.id)?.getBoundingClientRect()
      if (bounds)
        growItem(item, Math.abs(clientX - bounds.left - bounds.width / 2))
    }
    startLoop()
  }, [active, displayedItems, growItem, resetSizes, startLoop])

  const handleLeave = useCallback(() => {
    for (const m of motionsRef.current.values())
      m.size.target = baseSize
    startLoop()
  }, [baseSize, startLoop])

  const commitReorder = useCallback((nextItems: MotionDockItem[], detail: MotionDockReorder) => {
    if (detail.from === detail.to)
      return
    onItemsChange?.(nextItems)
    onReorder?.(nextItems, detail)
    const moved = nextItems[detail.to]
    if (moved) {
      setAnnouncement(
        labels.reordered
          .replace('{label}', moved.label)
          .replace('{position}', String(detail.to + 1))
          .replace('{total}', String(nextItems.length)),
      )
    }
  }, [labels.reordered, onItemsChange, onReorder])

  const endDrag = useCallback(() => {
    const curr = dragRef.current
    dragRef.current = undefined
    if (curr?.capture.hasPointerCapture?.(curr.pointerId))
      curr.capture.releasePointerCapture(curr.pointerId)
    setDraggedId(undefined)
    setLocalOrder(null)
  }, [])

  const cancelDrag = useCallback(() => {
    const curr = dragRef.current
    if (!curr)
      return
    if (curr.moved)
      motionOf(curr.id).lift.target = 1
    endDrag()
    startLoop()
  }, [endDrag, motionOf, startLoop])

  const handleItemPointerDown = (item: MotionDockItem, event: ReactPointerEvent<HTMLElement>) => {
    if (!reorderable || disabled || item.disabled || event.button !== 0 || dragRef.current)
      return
    suppressClickRef.current = undefined
    const el = event.currentTarget
    const bounds = el.getBoundingClientRect()
    const tracker = createVelocityTracker()
    tracker.reset(event.timeStamp, event.clientX, event.clientY)
    dragRef.current = {
      id: item.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      grab: event.clientX - bounds.left - bounds.width / 2,
      moved: false,
      capture: el,
      original: Array.from(items),
      tracker,
    }
    try {
      el.setPointerCapture?.(event.pointerId)
    }
    catch {
      // Ignore synthetic pointer ids
    }
  }

  const handleShelfPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    magnify(event.clientX)
    const curr = dragRef.current
    if (!curr || curr.pointerId !== event.pointerId)
      return
    curr.tracker.push(event.timeStamp, event.clientX, event.clientY)
    const dy = event.clientY - curr.startY
    if (!curr.moved) {
      if (Math.hypot(event.clientX - curr.startX, dy) < DRAG_SLOP)
        return
      curr.moved = true
      setDraggedId(curr.id)
      setLocalOrder(Array.from(items))
    }
    event.preventDefault()
    const order = localOrder ?? Array.from(items)
    const m = motionOf(curr.id)
    const centre = event.clientX - curr.grab
    let from = -1
    let to = 0
    let nearest = Infinity
    order.forEach((entry, index) => {
      const b = elementsRef.current.get(entry.id)?.getBoundingClientRect()
      if (!b)
        return
      const slot = b.left + b.width / 2 - motionOf(entry.id).x.value
      if (entry.id === curr.id) {
        from = index
        m.x.value = centre - slot
      }
      if (Math.abs(centre - slot) < nearest) {
        nearest = Math.abs(centre - slot)
        to = index
      }
    })
    m.y.value = rubberband(dy, baseSize)
    m.x.velocity = 0
    m.y.velocity = 0
    m.lift.target = LIFT
    paintItem(curr.id, m)
    const movedItem = order[from]
    if (movedItem && from !== to) {
      const next = Array.from(order)
      next.splice(from, 1)
      next.splice(to, 0, movedItem)
      setLocalOrder(next)
    }
    startLoop()
  }

  const handleShelfPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const curr = dragRef.current
    if (!curr || curr.pointerId !== event.pointerId)
      return
    if (curr.moved) {
      suppressClickRef.current = curr.id
      const m = motionOf(curr.id)
      const [vx, vy] = curr.tracker.velocity(event.timeStamp)
      const pull = baseSize / (baseSize + 0.55 * Math.abs(event.clientY - curr.startY))
      m.x.velocity = vx
      m.y.velocity = vy * 0.55 * pull * pull
      m.released = true
      m.lift.target = 1
      const finalItems = Array.from(localOrder ?? items)
      commitReorder(finalItems, {
        id: curr.id,
        from: curr.original.findIndex(i => i.id === curr.id),
        to: finalItems.findIndex(i => i.id === curr.id),
        source: 'pointer',
      })
    }
    endDrag()
    startLoop()
  }

  const handleItemKeyDown = (item: MotionDockItem, event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && dragRef.current) {
      event.preventDefault()
      suppressClickRef.current = dragRef.current.id
      cancelDrag()
      return
    }
    if (disabled || item.disabled)
      return
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      if (event.key === ' ' && item.href) {
        event.preventDefault()
        elementsRef.current.get(item.id)?.click()
      }
      return
    }
    event.preventDefault()
    if (event.altKey && reorderable && !dragRef.current) {
      const next = Array.from(items)
      const from = next.findIndex(entry => entry.id === item.id)
      const to = event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? next.length - 1
          : Math.max(0, Math.min(next.length - 1, from + (event.key === 'ArrowLeft' ? -1 : 1)))
      if (from !== to && from >= 0) {
        next.splice(from, 1)
        next.splice(to, 0, item)
        commitReorder(next, { id: item.id, from, to, source: 'keyboard' })
      }
      return
    }
    const enabledItems = items.filter(entry => !entry.disabled)
    const idx = enabledItems.findIndex(entry => entry.id === item.id)
    const target = event.key === 'Home'
      ? enabledItems[0]
      : event.key === 'End'
        ? enabledItems[enabledItems.length - 1]
        : enabledItems[(idx + (event.key === 'ArrowLeft' ? -1 : 1) + enabledItems.length) % enabledItems.length]
    if (target) {
      setFocusId(target.id)
      elementsRef.current.get(target.id)?.focus()
    }
  }

  const handleItemClick = (item: MotionDockItem, index: number, event: ReactMouseEvent<HTMLElement>) => {
    if (disabled || item.disabled || (suppressClickRef.current === item.id && event.detail > 0)) {
      event.preventDefault()
      suppressClickRef.current = undefined
      return
    }
    suppressClickRef.current = undefined
    onActiveIdChange?.(item.id)
    onSelect?.(item, index)
  }

  return (
    <div
      {...rest}
      ref={mergeRefs(rootRef, ref)}
      className={cn('tx-motion-dock', { 'is-dragging': draggedId !== undefined, 'is-labelled': showLabels }, className)}
      style={cssVars({
        '--tx-motion-dock-base-size': `${baseSize}px`,
        '--tx-motion-dock-peak-size': `${peakSize}px`,
      }, style)}
    >
      <div
        ref={shelfRef}
        className="tx-motion-dock__shelf"
        role="toolbar"
        aria-orientation="horizontal"
        aria-label={labels.dock}
        aria-describedby={instructionsId}
        onPointerMove={handleShelfPointerMove}
        onPointerLeave={handleLeave}
        onPointerUp={handleShelfPointerUp}
        onPointerCancel={cancelDrag}
        onBlur={(e) => {
          if (!rootRef.current?.contains(e.relatedTarget as Node | null))
            handleLeave()
        }}
      >
        <div
          className={cn('tx-motion-dock__surface', `is-surface-${surface}`)}
          style={{ opacity: surface === 'mask' ? 0.96 : 0.72 }}
          aria-hidden="true"
        />
        {displayedItems.map((item, index) => {
          const isDisabled = disabled || item.disabled
          const isActive = activeId === item.id
          const isDragging = draggedId === item.id
          const cls = cn('tx-motion-dock__item', {
            'is-active': isActive,
            'is-dragging': isDragging,
            'is-disabled': isDisabled,
            'is-fixed': !reorderable,
          })
          const inner = (
            <>
              {renderItem
                ? renderItem({ item, index, active: isActive, dragging: isDragging })
                : (
                    <span className="tx-motion-dock__icon" aria-hidden="true">
                      {renderIcon ? renderIcon({ item, index }) : item.label.slice(0, 1)}
                    </span>
                  )}
              <span className={showLabels ? 'tx-motion-dock__label' : 'tx-motion-dock__tip'} aria-hidden="true">
                {renderLabel ? renderLabel({ item, index }) : item.label}
              </span>
              <span className="tx-motion-dock__dot" aria-hidden="true" />
            </>
          )

          const setEl = (el: HTMLElement | null) => {
            if (el) {
              elementsRef.current.set(item.id, el)
              const m = motionsRef.current.get(item.id)
              if (m)
                paintItem(item.id, m)
            }
            else {
              elementsRef.current.delete(item.id)
            }
          }

          if (item.href) {
            return (
              <a
                key={item.id}
                ref={setEl}
                className={cls}
                href={isDisabled ? undefined : item.href}
                aria-disabled={isDisabled || undefined}
                role="link"
                aria-label={item.label}
                aria-current={isActive ? 'page' : undefined}
                tabIndex={!isDisabled && focusId === item.id ? 0 : -1}
                onFocus={() => setFocusId(item.id)}
                onClick={e => handleItemClick(item, index, e)}
                onKeyDown={e => handleItemKeyDown(item, e)}
                onPointerDown={e => handleItemPointerDown(item, e)}
                onDragStart={e => e.preventDefault()}
              >
                {inner}
              </a>
            )
          }

          return (
            <button
              key={item.id}
              ref={setEl}
              type="button"
              className={cls}
              disabled={isDisabled}
              aria-disabled={isDisabled || undefined}
              aria-label={item.label}
              aria-pressed={activeId !== undefined ? isActive : undefined}
              tabIndex={!isDisabled && focusId === item.id ? 0 : -1}
              onFocus={() => setFocusId(item.id)}
              onClick={e => handleItemClick(item, index, e)}
              onKeyDown={e => handleItemKeyDown(item, e)}
              onPointerDown={e => handleItemPointerDown(item, e)}
              onDragStart={e => e.preventDefault()}
            >
              {inner}
            </button>
          )
        })}
      </div>
      <span id={instructionsId} className="tx-motion-dock__sr">{labels.instructions}</span>
      <span className="tx-motion-dock__sr" role="status" aria-live="polite" aria-atomic="true">{announcement}</span>
    </div>
  )
})
