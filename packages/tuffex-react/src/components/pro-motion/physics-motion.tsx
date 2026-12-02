import type { VelocityTracker } from '@talex-touch/tuffex-core'
import type { HTMLAttributes, MouseEvent, PointerEvent, ReactNode } from 'react'
import type { PhysicsNode } from './physics-motion/scene-model'
import type {
  PhysicsMotionProps as PhysicsMotionBaseProps,
  PhysicsMotionLabels,
  PhysicsMotionSource,
  PhysicsMotionTrigger,
  PhysicsMotionVariant,
} from './physics-motion/types'
import { createVelocityTracker, hasWindow, responseSpring, stepSpring, tether } from '@talex-touch/tuffex-core'
import { createElement, forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { resolveMotionTransition, useMotionActivity } from './_shared'
import { PHYSICS_MOTION_SOURCES, physicsScenes } from './physics-motion/scenes'
import { PHYSICS_MOTION_DEFAULT_LABELS, PHYSICS_MOTION_VARIANTS } from './physics-motion/types'

export { PHYSICS_MOTION_DEFAULT_LABELS, PHYSICS_MOTION_SOURCES, PHYSICS_MOTION_VARIANTS }
export type { PhysicsMotionLabels, PhysicsMotionSource, PhysicsMotionTrigger, PhysicsMotionVariant }

export interface TxPhysicsMotionProps
  extends PhysicsMotionBaseProps,
  Omit<HTMLAttributes<HTMLElement>, 'onPlay' | 'draggable'> {
  children?: ReactNode
  onPlay?: (variant: PhysicsMotionVariant) => void
  onFinish?: (variant: PhysicsMotionVariant) => void
  onCovered?: (variant: PhysicsMotionVariant) => void
}

export type PhysicsMotionProps = TxPhysicsMotionProps

export interface PhysicsMotionExpose {
  replay: () => void
  reset: () => void
  playing: boolean
}

const DRAG_SLOP = 4
const FLICK = 100
const LIFT = 1.04
const RESPONSE = 0.35

function normalizeSvgAttrName(key: string): string {
  if (key.startsWith('aria-') || key.startsWith('data-') || !key.includes('-'))
    return key
  return key.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

function renderPhysicsNode(node: PhysicsNode, labels: PhysicsMotionLabels, key: string): ReactNode {
  const attrs: Record<string, unknown> = {
    key,
    'data-part': node.part,
    'style': node.style,
  }
  if (node.attrs) {
    for (const [k, v] of Object.entries(node.attrs))
      attrs[normalizeSvgAttrName(k)] = v
  }
  const textContent = node.text
    ? labels[node.text.slice(1) as 'content' | 'north' | 'south']
    : undefined
  const childNodes: ReactNode[] = []
  if (textContent !== undefined)
    childNodes.push(textContent)
  if (node.children?.length) {
    node.children.forEach((child, idx) => {
      childNodes.push(renderPhysicsNode(child, labels, `${key}-${child.part ?? idx}`))
    })
  }
  return createElement(node.tag, attrs, childNodes.length > 0 ? childNodes : undefined)
}

function originOf(element: HTMLElement): [number, number] | undefined {
  const parent = element.offsetParent
  if (!(parent instanceof HTMLElement))
    return undefined
  const bounds = parent.getBoundingClientRect()
  const [x = 0, y = 0] = getComputedStyle(element).transformOrigin.split(' ').map(Number.parseFloat)
  return [
    bounds.left + parent.clientLeft + element.offsetLeft + x,
    bounds.top + parent.clientTop + element.offsetTop + y,
  ]
}

export const TxPhysicsMotion = forwardRef<PhysicsMotionExpose, TxPhysicsMotionProps>((
  {
    variant = 'anim-card-peel',
    trigger = 'auto',
    loop = true,
    paused = false,
    disabled = false,
    draggable = true,
    replayKey,
    speed: speedProp = 1,
    size = 'md',
    ariaLabel,
    labels: labelsProp,
    children,
    className,
    style,
    onPlay,
    onFinish,
    onCovered,
    ...rest
  },
  forwardedRef,
) => {
  const rootRef = useRef<HTMLElement | null>(null)
  const stageRef = useRef<HTMLElement | null>(null)
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const captionId = useId()

  const { active, present, reduced } = useMotionActivity(rootRef, !paused && !disabled)
  const thrown = present && !reduced

  const [dragging, setDragging] = useState(false)
  const [playing, setPlaying] = useState(false)
  const playingRef = useRef(false)
  const activeRef = useRef(active)
  activeRef.current = active
  const thrownRef = useRef(thrown)
  thrownRef.current = thrown
  const reducedRef = useRef(reduced)
  reducedRef.current = reduced

  const scene = useMemo(() => physicsScenes[variant], [variant])
  const labels = useMemo<PhysicsMotionLabels>(() => ({
    ...PHYSICS_MOTION_DEFAULT_LABELS,
    ...labelsProp,
  }), [labelsProp])
  const interactive = trigger === 'hover' || trigger === 'click'
  const speed = Number.isFinite(speedProp) ? Math.min(5, Math.max(0.1, speedProp)) : 1

  const animationsRef = useRef<Animation[]>([])
  const coveredTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cycleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const serialRef = useRef(0)
  const pendingRef = useRef(false)
  const disposedRef = useRef(false)

  const bodyRef = useRef({
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    lift: 1,
    liftVelocity: 0,
    spring: responseSpring(RESPONSE),
    pivot: [0, 0] as [number, number],
  })
  const rafRef = useRef<number | undefined>(undefined)
  const lastFrameRef = useRef<number | undefined>(undefined)
  const suppressClickRef = useRef(false)
  const dragRef = useRef<{
    pointerId: number
    x: number
    y: number
    moved: boolean
    from: [number, number]
    min: [number, number]
    max: [number, number]
    size: [number, number]
    tracker: VelocityTracker
  } | undefined>(undefined)

  const cancel = useCallback(() => {
    serialRef.current += 1
    for (const anim of animationsRef.current) {
      anim.onfinish = null
      anim.cancel()
    }
    animationsRef.current = []
    if (coveredTimerRef.current !== undefined) {
      clearTimeout(coveredTimerRef.current)
      coveredTimerRef.current = undefined
    }
    if (cycleTimerRef.current !== undefined) {
      clearTimeout(cycleTimerRef.current)
      cycleTimerRef.current = undefined
    }
    playingRef.current = false
    setPlaying(false)
  }, [])

  const playRef = useRef<() => void>(() => {})
  const play = useCallback(() => {
    cancel()
    if (!activeRef.current || !canvasRef.current || disposedRef.current) {
      pendingRef.current = !reducedRef.current && !disposedRef.current
      return
    }
    pendingRef.current = false
    if (typeof canvasRef.current.animate !== 'function')
      return
    const generation = serialRef.current
    const spring = resolveMotionTransition({ stiffness: 300, damping: 20, mass: 1 })
    let lastAnimation: Animation | undefined
    let lastEnd = -1
    const created: Animation[] = []
    for (const motion of scene.tracks) {
      const element = canvasRef.current.querySelector<HTMLElement | SVGElement>(`[data-part="${motion.part}"]`)
      if (!element)
        continue
      const anim = element.animate(
        motion.frames.map(frame => ({
          ...frame,
          easing: frame.easing === 'spring' ? spring.easing : frame.easing,
        })),
        {
          duration: motion.duration / speed,
          delay: motion.delay / speed,
          iterations: loop ? Number.POSITIVE_INFINITY : 1,
          fill: 'both',
          easing: 'linear',
        },
      )
      created.push(anim)
      if (motion.duration + motion.delay > lastEnd) {
        lastEnd = motion.duration + motion.delay
        lastAnimation = anim
      }
    }
    animationsRef.current = created
    const hasAnims = created.length > 0
    playingRef.current = hasAnims
    setPlaying(hasAnims)
    if (!hasAnims)
      return
    onPlay?.(variant)
    if (scene.coveredAt !== undefined) {
      coveredTimerRef.current = setTimeout(() => {
        coveredTimerRef.current = undefined
        if (generation !== serialRef.current || !activeRef.current || disposedRef.current)
          return
        onCovered?.(variant)
      }, scene.coveredAt / speed)
    }
    if (!loop && lastAnimation) {
      lastAnimation.onfinish = () => {
        if (generation !== serialRef.current)
          return
        cancel()
        onFinish?.(variant)
      }
    }
    else if (loop) {
      cycleTimerRef.current = setTimeout(() => {
        cycleTimerRef.current = undefined
        if (generation === serialRef.current && activeRef.current && !disposedRef.current)
          playRef.current()
      }, scene.source.period / speed)
    }
  }, [cancel, scene, speed, loop, variant, onPlay, onCovered, onFinish])
  playRef.current = play

  const reset = useCallback(() => {
    pendingRef.current = false
    cancel()
  }, [cancel])

  const paint = useCallback(() => {
    const element = canvasRef.current
    if (!element)
      return
    const body = bodyRef.current
    const x = body.x - (body.lift - 1) * body.pivot[0]
    const y = body.y - (body.lift - 1) * body.pivot[1]
    element.style.translate = x || y ? `${x}px ${y}px` : ''
    element.style.scale = body.lift === 1 ? '' : `calc(var(--tx-physics-scale) * ${body.lift})`
  }, [])

  const stopThrow = useCallback(() => {
    if (rafRef.current !== undefined) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = undefined
    }
    lastFrameRef.current = undefined
  }, [])

  const home = useCallback(() => {
    stopThrow()
    Object.assign(bodyRef.current, { x: 0, y: 0, vx: 0, vy: 0, lift: 1, liftVelocity: 0 })
    paint()
  }, [stopThrow, paint])

  const held = () => dragRef.current?.moved === true

  const frameRef = useRef<(time: number) => void>(() => {})
  frameRef.current = (time: number) => {
    rafRef.current = undefined
    const body = bodyRef.current
    const dt = lastFrameRef.current === undefined
      ? 1 / 60
      : Math.min(0.1, Math.max(0, (time - lastFrameRef.current) / 1000))
    lastFrameRef.current = time
    if (!held()) {
      const [x, vx] = stepSpring(body.x, body.vx, 0, body.spring, dt)
      const [y, vy] = stepSpring(body.y, body.vy, 0, body.spring, dt)
      Object.assign(body, { x, vx, y, vy })
    }
    const height = held() ? LIFT : 1
    const [lift, liftVelocity] = stepSpring(body.lift, body.liftVelocity, height, responseSpring(RESPONSE), dt)
    const lifted = Math.abs(lift - height) < 1e-3 && Math.abs(liftVelocity) < 1e-2
    body.lift = lifted ? height : lift
    body.liftVelocity = lifted ? 0 : liftVelocity
    if (!held() && Math.hypot(body.x, body.y) < 0.1 && Math.hypot(body.vx, body.vy) < 1 && body.lift === 1) {
      home()
      return
    }
    paint()
    if (!held() || !lifted)
      rafRef.current = requestAnimationFrame(t => frameRef.current(t))
    else
      lastFrameRef.current = undefined
  }

  const startThrow = useCallback(() => {
    if (!thrownRef.current) {
      if (!held()) {
        home()
        return
      }
      stopThrow()
      bodyRef.current.lift = LIFT
      bodyRef.current.liftVelocity = 0
      paint()
      return
    }
    if (rafRef.current === undefined)
      rafRef.current = requestAnimationFrame(t => frameRef.current(t))
  }, [home, stopThrow, paint])

  const cancelDragRef = useRef<() => void>(() => {})
  const onDragKeydown = useCallback((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !dragRef.current?.moved)
      return
    event.preventDefault()
    event.stopPropagation()
    cancelDragRef.current()
  }, [])

  const endDrag = useCallback(() => {
    const state = dragRef.current
    dragRef.current = undefined
    setDragging(false)
    if (hasWindow())
      window.removeEventListener('keydown', onDragKeydown, true)
    if (state && stageRef.current?.hasPointerCapture?.(state.pointerId))
      stageRef.current.releasePointerCapture(state.pointerId)
  }, [onDragKeydown])

  const cancelDrag = useCallback(() => {
    const state = dragRef.current
    if (!state)
      return
    endDrag()
    if (!state.moved)
      return
    suppressClickRef.current = true
    bodyRef.current.spring = responseSpring(RESPONSE)
    startThrow()
  }, [endDrag, startThrow])
  cancelDragRef.current = cancelDrag

  const measure = (state: NonNullable<typeof dragRef.current>) => {
    const frame = stageRef.current?.getBoundingClientRect()
    if (!frame || !canvasRef.current)
      return
    let left = Number.POSITIVE_INFINITY
    let top = Number.POSITIVE_INFINITY
    let right = Number.NEGATIVE_INFINITY
    let bottom = Number.NEGATIVE_INFINITY
    for (const part of canvasRef.current.querySelectorAll('*')) {
      const bounds = part.getBoundingClientRect()
      if (!bounds.width && !bounds.height)
        continue
      left = Math.min(left, bounds.left)
      top = Math.min(top, bounds.top)
      right = Math.max(right, bounds.right)
      bottom = Math.max(bottom, bounds.bottom)
    }
    if (!Number.isFinite(left))
      return
    const body = bodyRef.current
    state.min = [Math.min(0, frame.left - left + body.x), Math.min(0, frame.top - top + body.y)]
    state.max = [Math.max(0, frame.right - right + body.x), Math.max(0, frame.bottom - bottom + body.y)]
    state.size = [frame.width, frame.height]
  }

  const handlePointerDown = (event: PointerEvent<HTMLElement>) => {
    if (!draggable || disabled || dragRef.current?.moved || event.button !== 0 || !event.isPrimary)
      return
    suppressClickRef.current = false
    dragRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      from: [0, 0],
      min: [0, 0],
      max: [0, 0],
      size: [0, 0],
      tracker: createVelocityTracker(),
    }
  }

  const handlePointerMove = (event: PointerEvent<HTMLElement>) => {
    const state = dragRef.current
    if (!state || state.pointerId !== event.pointerId)
      return
    const begins = !state.moved
    const body = bodyRef.current
    if (begins) {
      const dx = Math.abs(event.clientX - state.x)
      const dy = Math.abs(event.clientY - state.y)
      if (Math.hypot(dx, dy) < DRAG_SLOP)
        return
      if (event.pointerType !== 'mouse' && dy > dx) {
        dragRef.current = undefined
        return
      }
      state.moved = true
      setDragging(true)
      const drawnX = body.x - (body.lift - 1) * body.pivot[0]
      const drawnY = body.y - (body.lift - 1) * body.pivot[1]
      const origin = canvasRef.current ? originOf(canvasRef.current) : undefined
      body.pivot = origin
        ? [(state.x - origin[0] - drawnX) / body.lift, (state.y - origin[1] - drawnY) / body.lift]
        : [0, 0]
      body.x = drawnX + (body.lift - 1) * body.pivot[0]
      body.y = drawnY + (body.lift - 1) * body.pivot[1]
      state.from = [body.x, body.y]
      body.vx = 0
      body.vy = 0
      measure(state)
      stageRef.current?.setPointerCapture?.(event.pointerId)
      if (hasWindow())
        window.addEventListener('keydown', onDragKeydown, true)
    }
    event.preventDefault()
    body.x = tether(state.from[0] + event.clientX - state.x, state.min[0], state.max[0], state.size[0])
    body.y = tether(state.from[1] + event.clientY - state.y, state.min[1], state.max[1], state.size[1])
    paint()
    if (begins) {
      state.tracker.reset(event.timeStamp, body.x, body.y)
      startThrow()
    }
    else {
      state.tracker.push(event.timeStamp, body.x, body.y)
    }
  }

  const handlePointerUp = (event: PointerEvent<HTMLElement>) => {
    const state = dragRef.current
    if (!state || state.pointerId !== event.pointerId)
      return
    endDrag()
    if (!state.moved)
      return
    suppressClickRef.current = true
    const [vx, vy] = state.tracker.velocity(event.timeStamp)
    Object.assign(bodyRef.current, {
      vx,
      vy,
      spring: responseSpring(RESPONSE, Math.hypot(vx, vy) >= FLICK ? 0.8 : 1),
    })
    startThrow()
  }

  const handleReplayClick = (event: MouseEvent<HTMLElement>) => {
    if (suppressClickRef.current && event.detail > 0) {
      suppressClickRef.current = false
      return
    }
    play()
  }

  const prevReplayKeyRef = useRef(replayKey)
  useEffect(() => {
    const requestedReplay = prevReplayKeyRef.current !== replayKey
    prevReplayKeyRef.current = replayKey
    const wasPlaying = playingRef.current
    cancel()
    if (!active) {
      pendingRef.current = !reduced && (pendingRef.current || requestedReplay || wasPlaying)
      return
    }
    if (pendingRef.current || requestedReplay || wasPlaying || trigger === 'auto' || (loop && trigger !== 'manual'))
      play()
  }, [active, scene, loop, speed, trigger, replayKey, reduced, cancel, play])

  useEffect(() => {
    if (!thrown)
      startThrow()
  }, [thrown, startThrow])

  useEffect(() => {
    if (dragRef.current)
      endDrag()
    home()
  }, [disabled, draggable, variant, endDrag, home])

  useEffect(() => {
    disposedRef.current = false
    return () => {
      disposedRef.current = true
      pendingRef.current = false
      cancel()
      if (dragRef.current)
        endDrag()
      stopThrow()
    }
  }, [cancel, endDrag, stopThrow])

  useImperativeHandle(forwardedRef, () => ({
    replay: play,
    reset,
    get playing() {
      return playingRef.current
    },
  }), [play, reset])

  const stageProps = {
    'ref': (el: HTMLElement | null) => {
      stageRef.current = el
    },
    'className': 'tx-physics-motion__stage',
    'type': interactive ? 'button' : undefined,
    'disabled': interactive ? disabled : undefined,
    'role': interactive ? undefined : 'img',
    'aria-label': ariaLabel ?? (interactive ? labels.replay : scene.source.symbol),
    'aria-describedby': children ? captionId : undefined,
    'onPointerEnter': () => {
      if (trigger === 'hover')
        play()
    },
    'onFocus': () => {
      if (trigger === 'hover')
        play()
    },
    'onClick': (event: MouseEvent<HTMLElement>) => {
      if (interactive)
        handleReplayClick(event)
    },
    'onPointerDown': handlePointerDown,
    'onPointerMove': handlePointerMove,
    'onPointerUp': handlePointerUp,
    'onPointerCancel': (event: PointerEvent<HTMLElement>) => {
      if (dragRef.current?.pointerId === event.pointerId)
        cancelDrag()
    },
    'onLostPointerCapture': (event: PointerEvent<HTMLElement>) => {
      if (event.target === stageRef.current && dragRef.current?.pointerId === event.pointerId)
        cancelDrag()
    },
  }

  return (
    <figure
      ref={rootRef}
      className={cn(
        'tx-physics-motion',
        `tx-physics-motion--${size}`,
        draggable && !disabled && 'is-draggable',
        dragging && 'is-dragging',
        className,
      )}
      style={style}
      data-variant={variant}
      data-playing={String(playing)}
      {...rest}
    >
      {createElement(
        interactive ? 'button' : 'div',
        stageProps,
        <div ref={canvasRef} className="tx-physics-motion__canvas" aria-hidden="true">
          {scene.nodes.map((node, index) =>
            renderPhysicsNode(node, labels, `${variant}-${node.part ?? index}`),
          )}
        </div>,
      )}
      {children && (
        <figcaption id={captionId} className="tx-physics-motion__caption">
          {children}
        </figcaption>
      )}
    </figure>
  )
})

TxPhysicsMotion.displayName = 'TxPhysicsMotion'
export const PhysicsMotion = TxPhysicsMotion
export default TxPhysicsMotion
