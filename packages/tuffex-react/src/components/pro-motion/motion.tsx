import type { CSSProperties, ElementType, HTMLAttributes, ReactNode, RefObject } from 'react'
import type { MotionSpringConfig, MotionTransitionSpec } from './_shared'
import { hasDocument, hasWindow, isVibrateSupported, useAutoVibrate } from '@talex-touch/tuffex-core'
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../../utils/cn'
import {
  clamp,
  cssVars,
  resolveMotionTransition,
  springSteps,
  useMotionActivity,
  useReducedMotion,
} from './_shared'

export const MOTION_VARIANTS = [
  'fade-in',
  'fade-up',
  'fade-down',
  'slide-left',
  'slide-right',
  'scale-in',
  'zoom-in',
  'card-hover',
  'tilt-card',
  'magnetic-button',
  'glow-button',
  'cursor-trail',
  'spotlight',
  'mouse-follow',
  'scroll-reveal',
  'progress-indicator',
  'sticky-reveal',
  'icon-swap',
  'in-view',
] as const

export type MotionVariant = typeof MOTION_VARIANTS[number]

export interface MotionItem {
  id: string | number
  title: string
  description?: string
  href?: string
  disabled?: boolean
}

export interface MotionPointer {
  x: number
  y: number
  elementX: number
  elementY: number
  width: number
  height: number
  inside: boolean
}

export interface StaggerOptions {
  baseDelay?: number
  staggerDelay?: number
  from?: 'first' | 'last' | 'center' | number
}

export type MotionHapticType = 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error'

export interface MotionHapticResult {
  supported: boolean
  accepted: boolean
}

export interface TxMotionHandle {
  replay: () => void
  progress: number
  activeIndex: number
}

export interface TxMotionProps extends Omit<HTMLAttributes<HTMLElement>, 'children' | 'onSelect' | 'onProgress'> {
  variant?: MotionVariant
  as?: ElementType
  enabled?: boolean
  disabled?: boolean
  label?: string
  duration?: number
  delay?: number
  xOffset?: number
  yOffset?: number
  initialScale?: number
  initialBlur?: number
  maxTilt?: number
  range?: number
  strength?: number
  spring?: MotionSpringConfig
  glowColor?: string
  glowSize?: number
  cursorSize?: number
  cursorCount?: number
  global?: boolean
  scrollContainer?: HTMLElement | null
  progressHeight?: number
  stickyTop?: number
  items?: MotionItem[]
  once?: boolean
  rootMargin?: string
  stateKey?: string | number | boolean
  transition?: MotionTransitionSpec
  onComplete?: () => void
  onProgress?: (value: number) => void
  onActiveChange?: (index: number) => void
  onSelect?: (item: MotionItem, index: number) => void
  onVisibleChange?: (value: boolean) => void
  renderItem?: (ctx: { item: MotionItem, index: number, active: boolean }) => ReactNode
  renderVisual?: (ctx: { item: MotionItem, index: number, active: boolean }) => ReactNode
  cursorContent?: ReactNode
  children?: ReactNode | ((ctx: { pointer: MotionPointer, progress: number, active: boolean }) => ReactNode)
}

export { useReducedMotion }

export function useMousePosition(
  targetRef?: RefObject<HTMLElement | null>,
  enabled = true,
  global = false,
): MotionPointer {
  const [position, setPosition] = useState<MotionPointer>({
    x: 0,
    y: 0,
    elementX: 0,
    elementY: 0,
    width: 0,
    height: 0,
    inside: false,
  })

  useEffect(() => {
    if (!enabled || !hasWindow())
      return
    const host = targetRef?.current ?? null
    if (targetRef && !host && !global)
      return

    const eventTarget: EventTarget = !host || global ? window : host
    const handleMove = (event: Event) => {
      const pe = event as PointerEvent
      if (pe.pointerType === 'touch')
        return
      const rect = host?.getBoundingClientRect()
      setPosition({
        x: pe.clientX,
        y: pe.clientY,
        elementX: rect ? pe.clientX - rect.left : pe.clientX,
        elementY: rect ? pe.clientY - rect.top : pe.clientY,
        width: rect?.width ?? window.innerWidth,
        height: rect?.height ?? window.innerHeight,
        inside: true,
      })
    }
    const handleLeave = () => {
      setPosition(prev => (prev.inside ? { ...prev, inside: false } : prev))
    }

    eventTarget.addEventListener('pointermove', handleMove, { passive: true })
    eventTarget.addEventListener('pointerleave', handleLeave)
    if (eventTarget === window && hasDocument())
      document.addEventListener('pointerleave', handleLeave)
    window.addEventListener('blur', handleLeave)

    return () => {
      eventTarget.removeEventListener('pointermove', handleMove)
      eventTarget.removeEventListener('pointerleave', handleLeave)
      if (eventTarget === window && hasDocument())
        document.removeEventListener('pointerleave', handleLeave)
      window.removeEventListener('blur', handleLeave)
    }
  }, [targetRef, enabled, global])

  return position
}

export function useScrollProgress(
  container?: HTMLElement | null,
  enabled = true,
  targetRef?: RefObject<HTMLElement | null>,
): number {
  const [progress, setProgress] = useState(0)

  useEffect(() => {
    if (!enabled || !hasWindow() || !hasDocument())
      return
    const scroller: EventTarget = container ?? window

    const update = () => {
      const top = container ? container.scrollTop : window.scrollY
      const height = container ? container.clientHeight : window.innerHeight
      let start = 0
      let distance = (container ? container.scrollHeight : document.documentElement.scrollHeight) - height
      const targetEl = targetRef?.current
      if (targetEl) {
        const rect = targetEl.getBoundingClientRect()
        start = top + rect.top - (container?.getBoundingClientRect().top ?? 0)
        distance = rect.height - height
      }
      setProgress(distance > 0 ? clamp((top - start) / distance, 0, 1) : 0)
    }

    scroller.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    const observeNode = targetRef?.current ?? container ?? document.documentElement
    if (observeNode)
      observer?.observe(observeNode)
    update()

    return () => {
      scroller.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      observer?.disconnect()
    }
  }, [container, enabled, targetRef])

  return progress
}

export function useStagger(count: number, options: StaggerOptions = {}): number[] {
  const { baseDelay = 0, staggerDelay = 50, from = 'first' } = options
  return useMemo(() => {
    const length = Math.max(0, Math.floor(count))
    const origin = from === 'last'
      ? length - 1
      : from === 'center'
        ? (length - 1) / 2
        : typeof from === 'number'
          ? from
          : 0
    return Array.from({ length }, (_, index) => baseDelay + Math.abs(index - origin) * staggerDelay)
  }, [count, baseDelay, staggerDelay, from])
}

export function useScreenSize(enabled = true): { width: number, height: number } {
  const [size, setSize] = useState(() =>
    hasWindow() ? { width: window.innerWidth, height: window.innerHeight } : { width: 0, height: 0 },
  )
  useEffect(() => {
    if (!enabled || !hasWindow())
      return
    const update = () => setSize({ width: window.innerWidth, height: window.innerHeight })
    update()
    window.addEventListener('resize', update, { passive: true })
    return () => window.removeEventListener('resize', update)
  }, [enabled])
  return size
}

export function useIsMobile(breakpoint = 768): boolean {
  const [mobile, setMobile] = useState(false)
  useEffect(() => {
    if (!(breakpoint > 0) || !hasWindow() || typeof window.matchMedia !== 'function')
      return
    const query = window.matchMedia(`(max-width: ${breakpoint}px)`)
    const update = () => setMobile(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [breakpoint])
  return mobile
}

export function useLoopFlag(
  targetRef: RefObject<HTMLElement | null>,
  enabled = true,
  interval = 2000,
): number {
  const [flag, setFlag] = useState(0)
  const activity = useMotionActivity(targetRef, enabled)
  useEffect(() => {
    if (!activity.active || !(interval > 0) || !hasWindow())
      return
    const id = window.setInterval(() => setFlag(prev => prev + 1), Math.max(16, interval))
    return () => window.clearInterval(id)
  }, [activity.active, interval])
  return flag
}

const HAPTIC_PATTERNS: Record<MotionHapticType, number[]> = {
  light: [10],
  medium: [25],
  heavy: [50],
  success: [15, 60, 15],
  warning: [30, 60, 30],
  error: [60, 60, 60, 60, 60],
}

export function useWebHaptics(enabled = true): {
  supported: boolean
  trigger: (type?: MotionHapticType) => MotionHapticResult
} {
  const [supported, setSupported] = useState(() => isVibrateSupported())
  const ownedRef = useRef(false)

  useEffect(() => {
    setSupported(isVibrateSupported())
    return () => {
      if (ownedRef.current)
        useAutoVibrate([0])
      ownedRef.current = false
    }
  }, [enabled])

  const trigger = useCallback((type: MotionHapticType = 'light'): MotionHapticResult => {
    const isSupp = isVibrateSupported()
    setSupported(isSupp)
    const accepted = enabled && isSupp && useAutoVibrate(HAPTIC_PATTERNS[type]) === true
    ownedRef.current = ownedRef.current || accepted
    return { supported: isSupp, accepted }
  }, [enabled])

  return { supported, trigger }
}

export function useCanvasSetup(
  targetRef: RefObject<HTMLCanvasElement | null>,
  enabled = true,
): {
  rect: { width: number, height: number, dpr: number }
  active: boolean
  visible: boolean
  reduced: boolean
} {
  const activity = useMotionActivity(targetRef, enabled)
  const [rect, setRect] = useState({ width: 0, height: 0, dpr: 1 })

  useEffect(() => {
    const canvas = targetRef.current
    if (!canvas || !enabled || !hasWindow())
      return
    const resize = (width: number, height: number) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      setRect({ width, height, dpr })
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
    }
    const update = () => {
      const bounds = canvas.getBoundingClientRect()
      resize(bounds.width, bounds.height)
    }
    const observer = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(([entry]) => {
          if (entry)
            resize(entry.contentRect.width, entry.contentRect.height)
        })
    observer?.observe(canvas)
    window.addEventListener('resize', update, { passive: true })
    update()
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [targetRef, enabled])

  return {
    rect,
    active: activity.active,
    visible: activity.visible,
    reduced: activity.reduced,
  }
}

const ENTRANCE_VARIANTS = new Set<MotionVariant>([
  'fade-in',
  'fade-up',
  'fade-down',
  'slide-left',
  'slide-right',
  'scale-in',
  'zoom-in',
  'scroll-reveal',
])

interface SpringPoint {
  x: number
  y: number
  vx: number
  vy: number
}

function IconSwapInner({
  stateKey,
  enabled,
  duration,
  children,
}: {
  stateKey: string | number | boolean
  enabled: boolean
  duration: number
  children: ReactNode
}) {
  const itemRef = useRef<HTMLSpanElement | null>(null)
  const reduced = useReducedMotion()
  const keyStr = String(stateKey)

  useEffect(() => {
    const el = itemRef.current
    if (!el || !enabled || reduced || typeof el.animate !== 'function')
      return
    const resolved = resolveMotionTransition({ duration }, false)
    const anim = el.animate(
      [
        { opacity: 0, transform: 'scale(0.25)', filter: 'blur(4px)' },
        { opacity: 1, transform: 'scale(1)', filter: 'blur(0px)' },
      ],
      { duration: resolved.duration, easing: resolved.easing },
    )
    return () => anim.cancel()
  }, [keyStr, enabled, reduced, duration])

  return (
    <span className="tx-motion-icon-swap">
      <span key={keyStr} ref={itemRef} className="tx-motion-icon-swap__item">
        {children}
      </span>
    </span>
  )
}

export const TxMotion = forwardRef<TxMotionHandle, TxMotionProps>((
  {
    variant = 'fade-in',
    as,
    enabled = true,
    disabled = false,
    label,
    duration,
    delay = 0,
    xOffset,
    yOffset,
    initialScale,
    initialBlur = 12,
    maxTilt = 15,
    range = 45,
    strength = 0.35,
    spring,
    glowColor = 'var(--tx-color-primary)',
    glowSize,
    cursorSize = 8,
    cursorCount = 6,
    global = false,
    scrollContainer,
    progressHeight = 4,
    stickyTop = 20,
    items = [],
    once = true,
    rootMargin,
    stateKey = 0,
    transition,
    onComplete,
    onProgress,
    onActiveChange,
    onSelect,
    onVisibleChange,
    renderItem,
    renderVisual,
    cursorContent,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLElement | null>(null)
  const surfaceRef = useRef<HTMLSpanElement | null>(null)
  const activity = useMotionActivity(rootRef, enabled && !disabled)

  const isCursorVariant = variant === 'cursor-trail' || variant === 'mouse-follow'
  const isPointerVariant = isCursorVariant || variant === 'tilt-card' || variant === 'magnetic-button' || variant === 'glow-button' || variant === 'spotlight'
  const isEntrance = ENTRANCE_VARIANTS.has(variant)

  const pointer = useMousePosition(rootRef, activity.active && isPointerVariant, global && isCursorVariant)
  const scroll = useScrollProgress(
    scrollContainer,
    enabled && !disabled && (variant === 'progress-indicator' || variant === 'sticky-reveal'),
    variant === 'sticky-reveal' ? rootRef : undefined,
  )

  const activeIndex = items.length > 0 ? Math.min(items.length - 1, Math.max(0, Math.floor(scroll * items.length))) : 0

  useEffect(() => {
    if (variant === 'progress-indicator' || variant === 'sticky-reveal')
      onProgress?.(scroll)
  }, [variant, scroll, onProgress])

  useEffect(() => {
    if (variant === 'sticky-reveal')
      onActiveChange?.(activeIndex)
  }, [variant, activeIndex, onActiveChange])

  // In-view / scroll-reveal observer
  const [observed, setObserved] = useState(false)
  const [entered, setEntered] = useState(false)

  useEffect(() => {
    setObserved(false)
    setEntered(false)
  }, [variant])

  useEffect(() => {
    if (!enabled || (variant !== 'in-view' && variant !== 'scroll-reveal'))
      return
    const el = rootRef.current
    if (!el || !hasWindow() || typeof IntersectionObserver === 'undefined') {
      setObserved(true)
      setEntered(true)
      return
    }
    // disconnect() does not drop entries the observer has already queued, so a
    // late entry must not report visibility once this effect is cleaned up.
    let disposed = false
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry || disposed)
          return
        setObserved(entry.isIntersecting)
        if (entry.isIntersecting)
          setEntered(true)
        onVisibleChange?.(entry.isIntersecting)
      },
      {
        root: scrollContainer ?? null,
        rootMargin: rootMargin ?? (variant === 'in-view' ? '200px' : '-15%'),
      },
    )
    observer.observe(el)
    return () => {
      disposed = true
      observer.disconnect()
    }
  }, [enabled, variant, scrollContainer, rootMargin, onVisibleChange])

  const renderContent = variant !== 'in-view' || !enabled || observed || (once && entered)

  // Entrance WAAPI animation
  const [replaySeed, setReplaySeed] = useState(0)
  const entrancePlayedRef = useRef(false)

  const replay = useCallback(() => {
    entrancePlayedRef.current = false
    setReplaySeed(s => s + 1)
  }, [])

  useEffect(() => {
    const el = surfaceRef.current
    if (!isEntrance || !el || !activity.active || typeof el.animate !== 'function')
      return
    if (variant === 'scroll-reveal' && !observed)
      return
    if (once && entrancePlayedRef.current)
      return

    const defaults: Record<string, number> = { 'fade-in': 500, 'scale-in': 500, 'zoom-in': 700 }
    const effDuration = duration ?? defaults[variant] ?? 600
    const x = xOffset ?? (variant === 'slide-left' ? 40 : variant === 'slide-right' ? -40 : 0)
    const y = yOffset ?? (variant === 'fade-up' ? 20 : variant === 'fade-down' ? -20 : variant === 'scroll-reveal' ? 30 : 0)
    const sc = initialScale ?? (variant === 'scale-in' ? 0.92 : variant === 'zoom-in' ? 0.85 : variant === 'scroll-reveal' ? 0.95 : 1)
    const easing = variant === 'fade-in'
      ? 'cubic-bezier(.215,.61,.355,1)'
      : variant === 'scale-in'
        ? 'cubic-bezier(.34,1.56,.64,1)'
        : 'cubic-bezier(.16,1,.3,1)'

    const resolved = resolveMotionTransition(transition ?? { duration: effDuration, ease: easing }, false)
    const anim = el.animate(
      [
        {
          opacity: 0,
          transform: `translate(${x}px, ${y}px) scale(${sc})`,
          filter: `blur(${variant === 'zoom-in' ? initialBlur : 0}px)`,
        },
        {
          opacity: 1,
          transform: 'translate(0, 0) scale(1)',
          filter: 'blur(0px)',
        },
      ],
      { duration: resolved.duration, easing: resolved.easing, delay, fill: 'both' },
    )
    entrancePlayedRef.current = true
    anim.onfinish = () => {
      onComplete?.()
    }
    return () => anim.cancel()
  }, [
    isEntrance,
    activity.active,
    variant,
    observed,
    once,
    duration,
    xOffset,
    yOffset,
    initialScale,
    initialBlur,
    delay,
    transition,
    stateKey,
    replaySeed,
    onComplete,
  ])

  // Pointer & progress spring physics loop
  const [pose, setPose] = useState({ x: 0, y: 0 })
  const [trailPositions, setTrailPositions] = useState<Array<{ x: number, y: number }>>([])
  const [smoothedProgress, setSmoothedProgress] = useState(0)

  const pointRef = useRef<SpringPoint>({ x: 0, y: 0, vx: 0, vy: 0 })
  const trailRef = useRef<SpringPoint[]>([])
  const progressStateRef = useRef({ value: 0, velocity: 0 })

  const cursorLength = Math.min(64, Math.max(1, Math.floor(cursorCount)))

  useEffect(() => {
    if (activity.reduced) {
      setSmoothedProgress(scroll)
      setPose({ x: 0, y: 0 })
      setTrailPositions([])
      return
    }
    if (!activity.active || !hasWindow())
      return
    const needsSpring = isCursorVariant || variant === 'tilt-card' || variant === 'magnetic-button' || variant === 'progress-indicator'
    if (!needsSpring)
      return

    let rafId: number | undefined
    let lastTime = 0
    const pointerSpringCfg = spring ?? (
      variant === 'tilt-card'
        ? { stiffness: 200, damping: 20, mass: 0.5 }
        : variant === 'magnetic-button'
          ? { stiffness: 150, damping: 15, mass: 0.6 }
          : { stiffness: 180, damping: 20 }
    )
    const progressSpringCfg = spring ?? { stiffness: 100, damping: 30 }

    const tick = (time: number) => {
      rafId = undefined
      const dt = lastTime ? Math.min(0.05, (time - lastTime) / 1000) : 1 / 60
      lastTime = time

      if (variant === 'progress-indicator') {
        const [nextVal, nextVel] = springSteps(
          progressStateRef.current.value,
          progressStateRef.current.velocity,
          scroll,
          progressSpringCfg,
          dt,
        )
        progressStateRef.current = { value: nextVal, velocity: nextVel }
        setSmoothedProgress(nextVal)
        if (Math.abs(nextVal - scroll) + Math.abs(nextVel) > 0.001)
          rafId = window.requestAnimationFrame(tick)
        return
      }

      let tx = 0
      let ty = 0
      if (variant === 'tilt-card' && pointer.inside) {
        tx = -(pointer.elementY / Math.max(1, pointer.height) - 0.5) * maxTilt * 2
        ty = (pointer.elementX / Math.max(1, pointer.width) - 0.5) * maxTilt * 2
      }
      else if (variant === 'magnetic-button' && pointer.inside) {
        const dx = pointer.elementX - pointer.width / 2
        const dy = pointer.elementY - pointer.height / 2
        if (Math.hypot(dx, dy) < range) {
          tx = dx * strength
          ty = dy * strength
        }
      }
      else if (isCursorVariant && pointer.inside) {
        tx = global ? pointer.x : pointer.elementX
        ty = global ? pointer.y : pointer.elementY
      }

      let moving = false
      if (variant !== 'cursor-trail') {
        const pt = pointRef.current
        ;[pt.x, pt.vx] = springSteps(pt.x, pt.vx, tx, pointerSpringCfg, dt)
        ;[pt.y, pt.vy] = springSteps(pt.y, pt.vy, ty, pointerSpringCfg, dt)
        setPose({ x: pt.x, y: pt.y })
        moving = Math.abs(pt.x - tx) + Math.abs(pt.y - ty) + Math.abs(pt.vx) + Math.abs(pt.vy) > 0.1
      }
      else {
        const dots = trailRef.current
        dots.length = cursorLength
        for (let i = 0; i < cursorLength; i++) {
          const dot = dots[i] ?? { x: tx, y: ty, vx: 0, vy: 0 }
          const cfg = spring ?? { stiffness: Math.max(30, 300 - i * 30), damping: 25 + i * 2, mass: 0.2 + i * 0.1 }
          ;[dot.x, dot.vx] = springSteps(dot.x, dot.vx, tx, cfg, dt)
          ;[dot.y, dot.vy] = springSteps(dot.y, dot.vy, ty, cfg, dt)
          dots[i] = dot
          moving = moving || Math.abs(dot.x - tx) + Math.abs(dot.y - ty) + Math.abs(dot.vx) + Math.abs(dot.vy) > 0.1
        }
        setTrailPositions(dots.map(d => ({ x: d.x, y: d.y })))
      }

      if (moving)
        rafId = window.requestAnimationFrame(tick)
    }

    rafId = window.requestAnimationFrame(tick)
    return () => {
      if (rafId !== undefined)
        window.cancelAnimationFrame(rafId)
    }
  }, [activity.active, activity.reduced, cursorLength, global, isCursorVariant, maxTilt, pointer, range, scroll, spring, strength, variant])

  // Card hover highlight
  const [highlighted, setHighlighted] = useState<number | null>(null)
  const [highlightStyle, setHighlightStyle] = useState<CSSProperties>({ opacity: 0 })

  const handleCardHover = (index: number, el: HTMLElement) => {
    if (!enabled || disabled || items[index]?.disabled)
      return
    setHighlighted(index)
    setHighlightStyle({
      opacity: 1,
      transform: `translate(${el.offsetLeft}px, ${el.offsetTop}px)`,
      width: `${el.offsetWidth}px`,
      height: `${el.offsetHeight}px`,
    })
  }

  const handleCardLeave = () => {
    setHighlighted(null)
    setHighlightStyle(prev => ({ ...prev, opacity: 0 }))
  }

  useImperativeHandle(ref, () => ({
    replay,
    progress: scroll,
    activeIndex,
  }), [replay, scroll, activeIndex])

  const resolvedTransition = resolveMotionTransition(transition ?? 'smooth', activity.reduced)
  const Tag: ElementType = as ?? (variant === 'magnetic-button' || variant === 'glow-button' ? 'button' : 'div')

  const rootStyle = cssVars(
    {
      '--tx-motion-color': glowColor,
      '--tx-motion-sticky-top': `${stickyTop}px`,
      '--tx-motion-progress-height': `${progressHeight}px`,
      '--tx-motion-ease': resolvedTransition.easing,
      '--tx-motion-duration': `${resolvedTransition.duration}ms`,
    },
    {
      minHeight: variant === 'progress-indicator' && global ? `${progressHeight}px` : undefined,
      transform: variant === 'magnetic-button' ? `translate(${pose.x}px, ${pose.y}px)` : undefined,
      ...style,
    },
  )

  const glowStyle: CSSProperties = {
    opacity: pointer.inside && activity.active ? 1 : 0,
    backgroundImage: `radial-gradient(${glowSize ?? (variant === 'glow-button' ? 120 : 250)}px circle at ${pointer.elementX}px ${pointer.elementY}px, color-mix(in srgb, ${glowColor} 18%, transparent), transparent 80%)`,
  }

  const surfaceStyle: CSSProperties = variant === 'tilt-card'
    ? { transform: `rotateX(${pose.x}deg) rotateY(${pose.y}deg)`, transformStyle: 'preserve-3d' }
    : {}

  const cursorStyleAt = (index: number): CSSProperties => {
    const dot = variant === 'mouse-follow' ? pose : (trailPositions[index] ?? pose)
    const ratio = variant === 'mouse-follow' ? 1 : 1 - index / Math.max(1, trailPositions.length)
    return {
      transform: `translate(${dot.x}px, ${dot.y}px) translate(-50%, -50%)`,
      width: `${cursorSize * ratio}px`,
      height: `${cursorSize * ratio}px`,
      opacity: ratio,
    }
  }

  const cursorLayer = isCursorVariant && pointer.inside && activity.active
    ? (
        <div
          aria-hidden="true"
          className={cn('tx-motion__cursor-layer', { 'tx-motion__cursor-layer--global': global })}
          style={global ? rootStyle : undefined}
        >
          {Array.from({ length: variant === 'mouse-follow' ? 1 : Math.max(1, trailPositions.length) }).map((_, idx) => (
            <span
              key={idx}
              className={cn('tx-motion__cursor', { 'tx-motion__cursor--follow': variant === 'mouse-follow' })}
              style={cursorStyleAt(idx)}
            >
              {variant === 'mouse-follow' ? cursorContent : null}
            </span>
          ))}
        </div>
      )
    : null

  const progressBar = variant === 'progress-indicator'
    ? (
        <div
          className={cn('tx-motion__progress', { 'tx-motion__progress--global': global })}
          style={global ? rootStyle : undefined}
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(scroll * 100)}
        >
          <span style={{ transform: `scaleX(${smoothedProgress})` }} />
        </div>
      )
    : null

  const resolvedChildren = typeof children === 'function'
    ? children({ pointer, progress: scroll, active: activity.active })
    : children

  return (
    <Tag
      {...rest}
      ref={rootRef}
      className={cn(
        'tx-motion',
        `tx-motion--${variant}`,
        { 'is-reduced': activity.reduced, 'is-active': activity.active },
        className,
      )}
      style={rootStyle}
      type={Tag === 'button' ? 'button' : undefined}
      disabled={Tag === 'button' ? disabled : undefined}
      aria-label={label}
    >
      {variant === 'card-hover'
        ? (
            <div className="tx-motion__cards" onPointerLeave={handleCardLeave}>
              <span aria-hidden="true" className="tx-motion__card-highlight" style={highlightStyle} />
              {items.map((item, index) => {
                const isDisabled = disabled || item.disabled
                const contentNode = renderItem
                  ? renderItem({ item, index, active: highlighted === index })
                  : (
                      <>
                        <strong>{item.title}</strong>
                        {item.description && <span>{item.description}</span>}
                      </>
                    )
                if (item.href) {
                  return (
                    <a
                      key={item.id}
                      href={item.href}
                      className={cn('tx-motion__card', { 'is-highlighted': highlighted === index })}
                      aria-disabled={isDisabled || undefined}
                      tabIndex={isDisabled ? -1 : undefined}
                      onPointerEnter={e => handleCardHover(index, e.currentTarget)}
                      onFocus={e => handleCardHover(index, e.currentTarget)}
                      onBlur={handleCardLeave}
                      onClick={(e) => {
                        if (isDisabled)
                          e.preventDefault()
                        else
                          onSelect?.(item, index)
                      }}
                    >
                      {contentNode}
                    </a>
                  )
                }
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={cn('tx-motion__card', { 'is-highlighted': highlighted === index })}
                    disabled={isDisabled}
                    aria-disabled={isDisabled || undefined}
                    onPointerEnter={e => handleCardHover(index, e.currentTarget)}
                    onFocus={e => handleCardHover(index, e.currentTarget)}
                    onBlur={handleCardLeave}
                    onClick={() => {
                      if (!isDisabled)
                        onSelect?.(item, index)
                    }}
                  >
                    {contentNode}
                  </button>
                )
              })}
            </div>
          )
        : variant === 'sticky-reveal'
          ? (
              <div className="tx-motion__sticky">
                <div className="tx-motion__steps">
                  {items.map((item, index) => (
                    <section key={item.id} className={cn('tx-motion__step', { 'is-current': activeIndex === index })}>
                      {renderItem
                        ? renderItem({ item, index, active: activeIndex === index })
                        : (
                            <>
                              <h3>{item.title}</h3>
                              {item.description && <p>{item.description}</p>}
                            </>
                          )}
                    </section>
                  ))}
                </div>
                <div className="tx-motion__sticky-visual">
                  {items.map((item, index) => (
                    <div
                      key={item.id}
                      className={cn('tx-motion__visual', { 'is-current': activeIndex === index })}
                      aria-hidden={activeIndex !== index}
                    >
                      {renderVisual ? renderVisual({ item, index, active: activeIndex === index }) : item.title}
                    </div>
                  ))}
                </div>
              </div>
            )
          : variant === 'progress-indicator'
            ? (global && hasDocument() ? createPortal(progressBar, document.body) : progressBar)
            : variant === 'icon-swap'
              ? (
                  <IconSwapInner stateKey={stateKey} enabled={enabled && !disabled} duration={duration ?? 300}>
                    {resolvedChildren}
                  </IconSwapInner>
                )
              : (
                  <span ref={surfaceRef} className="tx-motion__surface" style={surfaceStyle}>
                    {(variant === 'spotlight' || variant === 'glow-button') && (
                      <span aria-hidden="true" className="tx-motion__glow" style={glowStyle} />
                    )}
                    {renderContent && <span className="tx-motion__content">{resolvedChildren}</span>}
                  </span>
                )}

      {cursorLayer && (global && hasDocument() ? createPortal(cursorLayer, document.body) : cursorLayer)}
    </Tag>
  )
})
