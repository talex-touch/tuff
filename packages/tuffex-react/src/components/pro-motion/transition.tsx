import type { CSSProperties, ElementType, HTMLAttributes, ReactElement, ReactNode } from 'react'
import { hasWindow, timeScaleSpring } from '@talex-touch/tuffex-core'
import {
  Children,
  cloneElement,
  forwardRef,
  isValidElement,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import {
  cssVars,
  MOTION_SPRING_PRESETS,
  prefersReducedMotionNow,
  useIsoLayoutEffect,
  useReducedMotion,
  useSpringMorphBox,
} from './_shared'

/** `blur` fades the content through a short blur instead of moving it. */
export type TransitionPreset = 'fade' | 'slide-fade' | 'rebound' | 'blur' | 'smooth-size'

/** `forward` brings the next page in from the inline end; `back` from the inline start. */
export type TransitionPushDirection = 'forward' | 'back'

export interface TxTransitionProps extends HTMLAttributes<HTMLElement> {
  preset?: TransitionPreset
  group?: boolean
  tag?: ElementType
  appear?: boolean
  mode?: 'in-out' | 'out-in'
  duration?: number
  easing?: string
  /** Optional visibility toggle for single-child enter/leave transitions. @default true */
  show?: boolean
  children?: ReactNode
}

export interface TxTransitionSmoothSizeProps extends HTMLAttributes<HTMLDivElement> {
  appear?: boolean
  mode?: 'in-out' | 'out-in'
  duration?: number
  easing?: string
  width?: boolean
  height?: boolean
  motion?: Exclude<TransitionPreset, 'smooth-size'>
  show?: boolean
  children?: ReactNode
}

export interface TxTransitionPushProps extends HTMLAttributes<HTMLDivElement> {
  direction?: TransitionPushDirection
  /** Milliseconds. `0` swaps the page at once. */
  duration?: number
  easing?: string
  /** Tween the container from the old page's height to the new one's while they switch. */
  height?: boolean
  appear?: boolean
  show?: boolean
  onBeforeEnter?: (el: Element) => void
  onAfterEnter?: (el: Element) => void
  onAfterLeave?: (el: Element) => void
  children?: ReactNode
}

function resolvePresetName(preset: TransitionPreset): string {
  if (preset === 'slide-fade')
    return 'tx-slide-fade'
  if (preset === 'rebound')
    return 'tx-rebound'
  if (preset === 'blur')
    return 'tx-blur'
  return 'tx-fade'
}

type TransitionPhase = 'enter-from' | 'enter-active' | 'idle' | 'leave-from' | 'leave-active'

function phaseClasses(name: string, phase: TransitionPhase): string {
  switch (phase) {
    case 'enter-from':
      return `${name}-enter-from ${name}-enter-active`
    case 'enter-active':
      return `${name}-enter-active ${name}-enter-to`
    case 'leave-from':
      return `${name}-leave-from ${name}-leave-active`
    case 'leave-active':
      return `${name}-leave-active ${name}-leave-to`
    default:
      return ''
  }
}

function extractSingleKey(children: ReactNode): string {
  const arr = Children.toArray(children)
  if (arr.length === 1 && isValidElement(arr[0]) && arr[0].key != null)
    return String(arr[0].key)
  return '__default__'
}

function nextRafPair(callback: () => void): () => void {
  if (!hasWindow() || typeof window.requestAnimationFrame !== 'function') {
    const id = setTimeout(callback, 16)
    return () => clearTimeout(id)
  }
  let cancelled = false
  let frame = window.requestAnimationFrame(() => {
    if (!cancelled)
      frame = window.requestAnimationFrame(callback)
  })
  return () => {
    cancelled = true
    window.cancelAnimationFrame(frame)
  }
}

interface ManagedChild {
  key: string
  element: ReactElement
  phase: TransitionPhase
}

function decorateChild(child: ReactNode, extraClass: string): ReactNode {
  if (!extraClass)
    return child
  if (isValidElement<{ className?: string }>(child)) {
    return cloneElement(child, {
      className: cn(child.props.className, extraClass),
    })
  }
  return <span className={extraClass}>{child}</span>
}

function SinglePresence({
  name,
  show,
  appear,
  duration,
  mode,
  children,
}: {
  name: string
  show: boolean
  appear: boolean
  duration: number
  mode: 'in-out' | 'out-in'
  children: ReactNode
}) {
  const reduced = useReducedMotion()
  const effectiveDuration = reduced ? 0 : Math.max(0, duration)
  const incomingKey = extractSingleKey(children)
  const hasContent = show && children != null && children !== false

  const [mounted, setMounted] = useState(hasContent)
  const [rendered, setRendered] = useState<ReactNode>(hasContent ? children : null)
  const [renderedKey, setRenderedKey] = useState(incomingKey)
  const [phase, setPhase] = useState<TransitionPhase>(
    hasContent && appear && effectiveDuration > 0 ? 'enter-from' : 'idle',
  )
  const isFirstMount = useRef(true)

  useEffect(() => {
    if (isFirstMount.current) {
      isFirstMount.current = false
      if (!hasContent || !appear || effectiveDuration <= 0) {
        setPhase('idle')
        return
      }
      setPhase('enter-from')
      let timer: ReturnType<typeof setTimeout> | undefined
      const cancelFrame = nextRafPair(() => {
        setPhase('enter-active')
        timer = setTimeout(() => setPhase('idle'), effectiveDuration)
      })
      return () => {
        cancelFrame()
        if (timer !== undefined)
          clearTimeout(timer)
      }
    }

    if (!hasContent) {
      if (!mounted)
        return
      if (effectiveDuration <= 0) {
        setMounted(false)
        setRendered(null)
        setPhase('idle')
        return
      }
      setPhase('leave-from')
      let timer: ReturnType<typeof setTimeout> | undefined
      const cancelFrame = nextRafPair(() => {
        setPhase('leave-active')
        timer = setTimeout(() => {
          setMounted(false)
          setRendered(null)
          setPhase('idle')
        }, effectiveDuration)
      })
      return () => {
        cancelFrame()
        if (timer !== undefined)
          clearTimeout(timer)
      }
    }

    // Content present
    if (!mounted) {
      setMounted(true)
      setRendered(children)
      setRenderedKey(incomingKey)
      if (effectiveDuration <= 0) {
        setPhase('idle')
        return
      }
      setPhase('enter-from')
      let timer: ReturnType<typeof setTimeout> | undefined
      const cancelFrame = nextRafPair(() => {
        setPhase('enter-active')
        timer = setTimeout(() => setPhase('idle'), effectiveDuration)
      })
      return () => {
        cancelFrame()
        if (timer !== undefined)
          clearTimeout(timer)
      }
    }

    // Key changed while mounted
    if (incomingKey !== renderedKey) {
      if (effectiveDuration <= 0 || mode === 'in-out') {
        setRendered(children)
        setRenderedKey(incomingKey)
        if (effectiveDuration <= 0) {
          setPhase('idle')
          return
        }
        setPhase('enter-from')
        let timer: ReturnType<typeof setTimeout> | undefined
        const cancelFrame = nextRafPair(() => {
          setPhase('enter-active')
          timer = setTimeout(() => setPhase('idle'), effectiveDuration)
        })
        return () => {
          cancelFrame()
          if (timer !== undefined)
            clearTimeout(timer)
        }
      }

      // out-in swap
      setPhase('leave-from')
      let leaveTimer: ReturnType<typeof setTimeout> | undefined
      let enterTimer: ReturnType<typeof setTimeout> | undefined
      let cancelEnterFrame: (() => void) | undefined
      const cancelLeaveFrame = nextRafPair(() => {
        setPhase('leave-active')
        leaveTimer = setTimeout(() => {
          setRendered(children)
          setRenderedKey(incomingKey)
          setPhase('enter-from')
          cancelEnterFrame = nextRafPair(() => {
            setPhase('enter-active')
            enterTimer = setTimeout(() => setPhase('idle'), effectiveDuration)
          })
        }, effectiveDuration)
      })
      return () => {
        cancelLeaveFrame()
        cancelEnterFrame?.()
        if (leaveTimer !== undefined)
          clearTimeout(leaveTimer)
        if (enterTimer !== undefined)
          clearTimeout(enterTimer)
      }
    }

    // Same key update
    setRendered(children)
  }, [hasContent, incomingKey, children, effectiveDuration, mode, appear, mounted, renderedKey])

  if (!mounted || rendered == null || rendered === false)
    return null
  return <>{decorateChild(rendered, phaseClasses(name, phase))}</>
}

function GroupPresence({
  name,
  tag: Tag,
  appear,
  duration,
  children,
  className,
  style,
  rest,
}: {
  name: string
  tag: ElementType
  appear: boolean
  duration: number
  children: ReactNode
  className?: string
  style?: CSSProperties
  rest: Record<string, unknown>
}) {
  const reduced = useReducedMotion()
  const effectiveDuration = reduced ? 0 : Math.max(0, duration)
  const incomingElements = useMemo(() => {
    const list: ReactElement[] = []
    Children.forEach(children, (child, index) => {
      if (isValidElement(child)) {
        const key = child.key != null ? String(child.key) : String(index)
        list.push(cloneElement(child, { key }))
      }
    })
    return list
  }, [children])

  const [items, setItems] = useState<ManagedChild[]>(() =>
    incomingElements.map(el => ({
      key: String(el.key),
      element: el,
      phase: appear && effectiveDuration > 0 ? 'enter-from' : 'idle',
    })),
  )

  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const framesRef = useRef<Map<string, () => void>>(new Map())

  useEffect(() => {
    const timers = timersRef.current
    const frames = framesRef.current
    return () => {
      for (const timer of timers.values())
        clearTimeout(timer)
      for (const cancel of frames.values())
        cancel()
      timers.clear()
      frames.clear()
    }
  }, [])

  useEffect(() => {
    const nextMap = new Map(incomingElements.map(el => [String(el.key), el]))

    setItems((prev) => {
      const merged: ManagedChild[] = []
      const seen = new Set<string>()

      for (const item of prev) {
        const nextEl = nextMap.get(item.key)
        if (nextEl) {
          seen.add(item.key)
          merged.push({
            key: item.key,
            element: nextEl,
            phase: item.phase === 'leave-from' || item.phase === 'leave-active' ? 'enter-from' : item.phase,
          })
        }
        else if (effectiveDuration > 0) {
          merged.push({
            ...item,
            phase: item.phase === 'leave-active' ? 'leave-active' : 'leave-from',
          })
        }
      }

      for (const el of incomingElements) {
        const key = String(el.key)
        if (!seen.has(key)) {
          merged.push({
            key,
            element: el,
            phase: effectiveDuration > 0 ? 'enter-from' : 'idle',
          })
        }
      }
      return merged
    })
  }, [incomingElements, effectiveDuration])

  useEffect(() => {
    for (const item of items) {
      if (item.phase === 'enter-from') {
        framesRef.current.get(item.key)?.()
        const cancel = nextRafPair(() => {
          setItems(curr => curr.map(c => (c.key === item.key ? { ...c, phase: 'enter-active' } : c)))
          const existing = timersRef.current.get(item.key)
          if (existing)
            clearTimeout(existing)
          const timer = setTimeout(() => {
            setItems(curr => curr.map(c => (c.key === item.key ? { ...c, phase: 'idle' } : c)))
            timersRef.current.delete(item.key)
          }, effectiveDuration)
          timersRef.current.set(item.key, timer)
        })
        framesRef.current.set(item.key, cancel)
      }
      else if (item.phase === 'leave-from') {
        framesRef.current.get(item.key)?.()
        const cancel = nextRafPair(() => {
          setItems(curr => curr.map(c => (c.key === item.key ? { ...c, phase: 'leave-active' } : c)))
          const existing = timersRef.current.get(item.key)
          if (existing)
            clearTimeout(existing)
          const timer = setTimeout(() => {
            setItems(curr => curr.filter(c => c.key !== item.key))
            timersRef.current.delete(item.key)
          }, effectiveDuration)
          timersRef.current.set(item.key, timer)
        })
        framesRef.current.set(item.key, cancel)
      }
    }
  }, [items, effectiveDuration])

  return (
    <Tag className={className} style={style} {...rest}>
      {items.map(item =>
        cloneElement(item.element as ReactElement<{ className?: string }>, {
          key: item.key,
          className: cn((item.element.props as { className?: string }).className, phaseClasses(name, item.phase)),
        }),
      )}
    </Tag>
  )
}

const SPRING_REFERENCE_MS = 220

export const TxTransitionSmoothSize = forwardRef<HTMLDivElement, TxTransitionSmoothSizeProps>(
  (
    {
      appear = true,
      mode = 'out-in',
      duration = 220,
      easing = 'cubic-bezier(0.2, 0, 0, 1)',
      width = false,
      height = true,
      motion = 'fade',
      show = true,
      className,
      style,
      children,
      ...rest
    },
    ref,
  ) => {
    const outerRef = useRef<HTMLDivElement | null>(null)
    const innerRef = useRef<HTMLDivElement | null>(null)
    const spring = useMemo(
      () => timeScaleSpring(MOTION_SPRING_PRESETS.snappy, duration, SPRING_REFERENCE_MS),
      [duration],
    )

    useSpringMorphBox(outerRef, innerRef, {
      width,
      height,
      spring,
      enabled: duration > 0,
    })

    const name = resolvePresetName(motion)
    const vars = cssVars(
      {
        '--tx-transition-duration': `${duration}ms`,
        '--tx-transition-easing': easing,
      },
      style,
    )

    return (
      <div
        ref={mergeRefs(outerRef, ref)}
        className={cn('tx-transition-smooth-size__outer', { 'is-width': width })}
        {...rest}
      >
        <div ref={innerRef} className="tx-transition-smooth-size__inner">
          <div className={cn('tx-transition', 'tx-transition-smooth-size', className)} style={vars}>
            <SinglePresence name={name} show={show} appear={appear} duration={duration} mode={mode}>
              {children}
            </SinglePresence>
          </div>
        </div>
      </div>
    )
  },
)

export const TxTransition = forwardRef<HTMLDivElement, TxTransitionProps>((
  {
    preset = 'fade',
    group = false,
    tag = 'div',
    appear = true,
    mode = 'out-in',
    duration = 180,
    easing = 'cubic-bezier(0.2, 0, 0, 1)',
    show = true,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  if (preset === 'smooth-size' && !group) {
    return (
      <TxTransitionSmoothSize
        ref={ref}
        appear={appear}
        mode={mode}
        duration={duration}
        easing={easing}
        show={show}
        className={className}
        style={style}
        {...rest}
      >
        {children}
      </TxTransitionSmoothSize>
    )
  }

  const name = resolvePresetName(preset)
  const vars = cssVars(
    {
      '--tx-transition-duration': `${duration}ms`,
      '--tx-transition-easing': easing,
    },
    style,
  )

  return (
    <div ref={ref} className={cn('tx-transition', className)} style={vars}>
      {group
        ? (
            <GroupPresence
              name={name}
              tag={tag}
              appear={appear}
              duration={duration}
              rest={rest as Record<string, unknown>}
            >
              {children}
            </GroupPresence>
          )
        : (
            <SinglePresence name={name} show={show} appear={appear} duration={duration} mode={mode}>
              {children}
            </SinglePresence>
          )}
    </div>
  )
})

export const TxTransitionFade = forwardRef<HTMLDivElement, Omit<TxTransitionProps, 'preset'>>(
  (props, ref) => {
    return <TxTransition ref={ref} preset="fade" {...props} />
  },
)

export const TxTransitionSlideFade = forwardRef<HTMLDivElement, Omit<TxTransitionProps, 'preset'>>(
  (props, ref) => {
    return <TxTransition ref={ref} preset="slide-fade" {...props} />
  },
)

export const TxTransitionRebound = forwardRef<HTMLDivElement, Omit<TxTransitionProps, 'preset'>>(
  (props, ref) => {
    return <TxTransition ref={ref} preset="rebound" {...props} />
  },
)

const REDUCED_MOTION_FADE_MS = 120

interface PushLayer {
  id: number
  key: string
  node: ReactNode
  leaving: boolean
}

export const TxTransitionPush = forwardRef<HTMLDivElement, TxTransitionPushProps>(
  (
    {
      direction = 'forward',
      duration = 220,
      easing = 'cubic-bezier(0.23, 1, 0.32, 1)',
      height = true,
      appear = false,
      show = true,
      onBeforeEnter,
      onAfterEnter,
      onAfterLeave,
      className,
      children,
      ...rest
    },
    ref,
  ) => {
    const rootRef = useRef<HTMLDivElement | null>(null)
    const activeElRef = useRef<HTMLDivElement | null>(null)
    const leavingElRef = useRef<HTMLDivElement | null>(null)
    const animationsRef = useRef<Animation[]>([])
    const prevHeightRef = useRef<number | null>(null)
    const layerSeedRef = useRef(0)

    const hasContent = show && children != null && children !== false
    const incomingKey = hasContent ? extractSingleKey(children) : '__empty__'

    const [layers, setLayers] = useState<PushLayer[]>(() =>
      hasContent ? [{ id: ++layerSeedRef.current, key: incomingKey, node: children, leaving: false }] : [],
    )
    const [pushing, setPushing] = useState(false)
    const lastKeyRef = useRef(incomingKey)
    const didMountRef = useRef(false)

    useEffect(() => {
      return () => {
        for (const anim of animationsRef.current)
          anim.cancel()
        animationsRef.current = []
      }
    }, [])

    useIsoLayoutEffect(() => {
      const root = rootRef.current
      if (!didMountRef.current) {
        didMountRef.current = true
        if (appear && hasContent && duration > 0 && activeElRef.current && typeof activeElRef.current.animate === 'function') {
          const el = activeElRef.current
          onBeforeEnter?.(el)
          const fade = prefersReducedMotionNow()
          const rtl = root && hasWindow() ? window.getComputedStyle(root).direction === 'rtl' : false
          const side = (direction === 'back') === rtl ? 1 : -1
          const frames: Keyframe[] = fade
            ? [{ opacity: 0 }, { opacity: 1 }]
            : [{ translate: `${side * 100}% 0` }, { translate: '0% 0' }]
          setPushing(true)
          const anim = el.animate(frames, {
            duration: fade ? Math.min(REDUCED_MOTION_FADE_MS, duration) : duration,
            easing,
          })
          animationsRef.current.push(anim)
          anim.onfinish = () => {
            animationsRef.current = animationsRef.current.filter(a => a !== anim)
            setPushing(false)
            onAfterEnter?.(el)
          }
        }
        return
      }

      if (incomingKey === lastKeyRef.current) {
        setLayers(prev => prev.map(l => (l.leaving ? l : { ...l, node: children })))
        return
      }

      if (root && height && duration > 0 && !prefersReducedMotionNow()) {
        const rect = root.getBoundingClientRect()
        prevHeightRef.current = rect.height
      }
      lastKeyRef.current = incomingKey

      setLayers((prev) => {
        const leaving = prev
          .filter(l => !l.leaving)
          .map(l => ({ ...l, leaving: true }))
        const next: PushLayer[] = [...leaving]
        if (hasContent)
          next.push({ id: ++layerSeedRef.current, key: incomingKey, node: children, leaving: false })
        return next
      })
    }, [incomingKey, hasContent, children, appear, direction, duration, easing, height, onBeforeEnter, onAfterEnter])

    useIsoLayoutEffect(() => {
      const root = rootRef.current
      const enteringEl = activeElRef.current
      const leavingEl = leavingElRef.current
      const hasLeaving = layers.some(l => l.leaving)
      if (!hasLeaving)
        return

      const fade = prefersReducedMotionNow()
      const canAnim = duration > 0 && hasWindow() && typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function'
      if (!canAnim) {
        if (enteringEl) {
          onBeforeEnter?.(enteringEl)
          onAfterEnter?.(enteringEl)
        }
        if (leavingEl)
          onAfterLeave?.(leavingEl)
        setLayers(prev => prev.filter(l => !l.leaving))
        prevHeightRef.current = null
        return
      }

      const rtl = root ? window.getComputedStyle(root).direction === 'rtl' : false
      const side = (direction === 'back') === rtl ? 1 : -1
      const effDuration = fade ? Math.min(REDUCED_MOTION_FADE_MS, duration) : duration
      const started: Animation[] = []
      setPushing(true)

      if (enteringEl) {
        onBeforeEnter?.(enteringEl)
        const enterFrames: Keyframe[] = fade
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [{ translate: `${side * 100}% 0` }, { translate: '0% 0' }]
        const enterAnim = enteringEl.animate(enterFrames, { duration: effDuration, easing })
        started.push(enterAnim)
        enterAnim.onfinish = () => {
          onAfterEnter?.(enteringEl)
        }
      }

      if (leavingEl) {
        const leaveFrames: Keyframe[] = fade
          ? [{ opacity: 1 }, { opacity: 0 }]
          : [{ translate: '0% 0' }, { translate: `${-side * 100}% 0` }]
        const leaveAnim = leavingEl.animate(leaveFrames, {
          duration: effDuration,
          easing,
          fill: 'forwards',
        })
        started.push(leaveAnim)
        leaveAnim.onfinish = () => {
          onAfterLeave?.(leavingEl)
          setLayers(prev => prev.filter(l => !l.leaving))
          setPushing(false)
        }
      }
      else {
        setPushing(false)
      }

      if (root && height && !fade && prevHeightRef.current !== null && typeof root.animate === 'function') {
        const firstH = prevHeightRef.current
        const lastH = root.getBoundingClientRect().height
        prevHeightRef.current = null
        if (Math.abs(lastH - firstH) >= 0.5) {
          const hAnim = root.animate([{ height: `${firstH}px` }, { height: `${lastH}px` }], {
            duration,
            easing,
          })
          started.push(hAnim)
        }
      }

      animationsRef.current = [...animationsRef.current, ...started]
      return () => {
        for (const anim of started)
          anim.cancel()
        animationsRef.current = animationsRef.current.filter(a => !started.includes(a))
      }
    }, [layers, direction, duration, easing, height, onBeforeEnter, onAfterEnter, onAfterLeave])

    return (
      <div
        ref={mergeRefs(rootRef, ref)}
        className={cn('tx-transition-push', { 'is-pushing': pushing }, className)}
        {...rest}
      >
        {layers.map(layer => (
          <div
            key={layer.id}
            ref={layer.leaving ? leavingElRef : activeElRef}
            className={cn('tx-transition-push__page', { 'is-leaving': layer.leaving })}
            aria-hidden={layer.leaving || undefined}
          >
            {layer.node}
          </div>
        ))}
      </div>
    )
  },
)
