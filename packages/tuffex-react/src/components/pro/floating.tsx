import type { HTMLAttributes } from 'react'
import { hasWindow } from '@talex-touch/tuffex-core'
import { createContext, forwardRef, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'

const useIsoLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

export interface TxFloatingProps extends HTMLAttributes<HTMLDivElement> {
  /** Scales how far every element travels for the same pointer offset. @default 1 */
  sensitivity?: number
  /** Share of the remaining distance each element covers per frame, 0–1. @default 0.05 */
  easingFactor?: number
  /** Stop following the pointer and put every element back. @default false */
  disabled?: boolean
}

export interface TxFloatingElementProps extends HTMLAttributes<HTMLDivElement> {
  /**
   * How far the element travels relative to the others; negative moves against the pointer.
   * @default 1
   */
  depth?: number
}

/** What a {@link TxFloating} gives the {@link TxFloatingElement}s inside it. */
export interface TxFloatingContextValue {
  registerElement: (id: string, element: HTMLDivElement, depth: number) => void
  unregisterElement: (id: string) => void
}

export const TxFloatingContext = createContext<TxFloatingContextValue | null>(null)

/**
 * Travel below this is invisible even at high DPR. Exponential easing only ever approaches its
 * target, so the last fraction of a pixel is snapped; without that the loop would creep forever and
 * could never be allowed to idle.
 */
const SETTLE_EPSILON = 0.01

interface FloatingTuning {
  sensitivity: number
  easingFactor: number
  disabled: boolean
}

interface FloatingEngine {
  context: TxFloatingContextValue
  requestFrame: () => void
  mount: () => void
  unmount: () => void
  setDisabled: (disabled: boolean) => void
}

function createFloatingEngine(getContainer: () => HTMLDivElement | null, getTuning: () => FloatingTuning): FloatingEngine {
  const elementsMap = new Map<string, { element: HTMLDivElement, depth: number, currentPosition: { x: number, y: number } }>()
  const pointerClient = { x: 0, y: 0 }
  const pointerOffset = { x: 0, y: 0 }
  let pointerTracked = false
  let offsetDirty = true
  let rafId: number | null = null
  let listenersStarted = false
  let visible = true
  let reducedMotion = false
  let visibilityObserver: IntersectionObserver | null = null
  let motionQuery: MediaQueryList | null = null

  /**
   * Wake the animation loop. The loop is not free-running: it parks itself as soon as every element
   * has reached its target, so only what can move a target (pointer input, scroll, resize,
   * registration, prop changes) brings it back.
   */
  function requestFrame(): void {
    if (rafId !== null || !listenersStarted || !visible)
      return
    rafId = window.requestAnimationFrame(animate)
  }

  function updatePosition(x: number, y: number): void {
    pointerClient.x = x
    pointerClient.y = y
    pointerTracked = true
    offsetDirty = true
    requestFrame()
  }

  /**
   * The pointer offset from the container centre, so elements swing symmetrically around their
   * layout position. Recomputed only when something could have moved the pointer or the container,
   * so the easing tail after the pointer stops costs no layout reads at all.
   */
  function syncPointerOffset(): void {
    offsetDirty = false

    if (!pointerTracked) {
      pointerOffset.x = 0
      pointerOffset.y = 0
      return
    }

    const container = getContainer()
    if (!container) {
      pointerOffset.x = pointerClient.x - window.innerWidth / 2
      pointerOffset.y = pointerClient.y - window.innerHeight / 2
      return
    }

    const rect = container.getBoundingClientRect()
    pointerOffset.x = pointerClient.x - rect.left - rect.width / 2
    pointerOffset.y = pointerClient.y - rect.top - rect.height / 2
  }

  function handleMouseMove(event: MouseEvent): void {
    updatePosition(event.clientX, event.clientY)
  }

  function handleTouchMove(event: TouchEvent): void {
    const touch = event.touches[0]
    if (!touch)
      return
    updatePosition(touch.clientX, touch.clientY)
  }

  /** Scrolling or resizing moves the container, so its centre has to be re-read. */
  function handleViewportChange(): void {
    offsetDirty = true
    requestFrame()
  }

  function registerElement(id: string, element: HTMLDivElement, depth: number): void {
    const existing = elementsMap.get(id)
    const currentPosition = existing?.currentPosition ?? { x: 0, y: 0 }
    elementsMap.set(id, { element, depth, currentPosition })
    requestFrame()
  }

  function unregisterElement(id: string): void {
    elementsMap.delete(id)
  }

  function resetPositions(): void {
    elementsMap.forEach((data) => {
      data.currentPosition.x = 0
      data.currentPosition.y = 0
      data.element.style.transform = 'translate3d(0px, 0px, 0)'
    })
  }

  /** Advance one frame. Returns true while any element is still travelling. */
  function step(): boolean {
    if (!elementsMap.size)
      return false

    if (offsetDirty)
      syncPointerOffset()

    const { sensitivity, easingFactor } = getTuning()
    let moving = false

    elementsMap.forEach((data) => {
      const strength = (data.depth * sensitivity) / 20
      const targetX = pointerOffset.x * strength
      const targetY = pointerOffset.y * strength

      const dx = targetX - data.currentPosition.x
      const dy = targetY - data.currentPosition.y

      if (Math.abs(dx) < SETTLE_EPSILON && Math.abs(dy) < SETTLE_EPSILON) {
        data.currentPosition.x = targetX
        data.currentPosition.y = targetY
      }
      // A factor of 0 holds every layer where it is, so there is nothing to keep the loop for.
      else if (easingFactor > 0) {
        data.currentPosition.x += dx * easingFactor
        data.currentPosition.y += dy * easingFactor
        moving = true
      }

      data.element.style.transform = `translate3d(${data.currentPosition.x}px, ${data.currentPosition.y}px, 0)`
    })

    return moving
  }

  function animate(): void {
    rafId = null
    if (step())
      requestFrame()
  }

  function startListeners(): void {
    if (!hasWindow() || listenersStarted || getTuning().disabled || reducedMotion)
      return
    listenersStarted = true
    window.addEventListener('mousemove', handleMouseMove, { passive: true })
    window.addEventListener('touchmove', handleTouchMove, { passive: true })
    window.addEventListener('scroll', handleViewportChange, { passive: true, capture: true })
    window.addEventListener('resize', handleViewportChange, { passive: true })
    offsetDirty = true
    requestFrame()
  }

  function stopListeners(): void {
    if (!hasWindow() || !listenersStarted)
      return
    listenersStarted = false
    window.removeEventListener('mousemove', handleMouseMove)
    window.removeEventListener('touchmove', handleTouchMove)
    window.removeEventListener('scroll', handleViewportChange, { capture: true })
    window.removeEventListener('resize', handleViewportChange)
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId)
      rafId = null
    }
  }

  /** An off-screen container cannot show parallax, so skip its work entirely. */
  function setupVisibilityObserver(): void {
    const container = getContainer()
    if (typeof IntersectionObserver === 'undefined' || !container)
      return

    visibilityObserver = new IntersectionObserver((entries) => {
      const entry = entries[0]
      if (!entry)
        return
      visible = entry.isIntersecting
      if (!visible && rafId !== null) {
        window.cancelAnimationFrame(rafId)
        rafId = null
      }
      if (visible) {
        offsetDirty = true
        requestFrame()
      }
    })

    visibilityObserver.observe(container)
  }

  function applyMotionPreference(matches: boolean): void {
    reducedMotion = matches
    if (matches) {
      stopListeners()
      resetPositions()
      return
    }
    startListeners()
  }

  function handleMotionPreferenceChange(event: MediaQueryListEvent): void {
    applyMotionPreference(event.matches)
  }

  /** Parallax is exactly the motion `prefers-reduced-motion` asks us to drop. */
  function setupMotionPreference(): void {
    if (!hasWindow() || typeof window.matchMedia !== 'function')
      return
    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    reducedMotion = motionQuery.matches
    motionQuery.addEventListener('change', handleMotionPreferenceChange)
  }

  return {
    context: { registerElement, unregisterElement },
    requestFrame,
    mount() {
      setupMotionPreference()
      setupVisibilityObserver()
      startListeners()
    },
    unmount() {
      stopListeners()
      visibilityObserver?.disconnect()
      visibilityObserver = null
      motionQuery?.removeEventListener('change', handleMotionPreferenceChange)
      motionQuery = null
      elementsMap.clear()
    },
    setDisabled(disabled) {
      if (disabled) {
        stopListeners()
        resetPositions()
        return
      }
      startListeners()
    },
  }
}

/**
 * A parallax stage: every {@link TxFloatingElement} inside eases towards the pointer's offset from
 * the stage centre, scaled by its `depth`. The loop idles once everything has arrived, pauses while
 * the stage is off screen, and stays off under `prefers-reduced-motion`.
 */
export const TxFloating = forwardRef<HTMLDivElement, TxFloatingProps>((
  {
    sensitivity = 1,
    easingFactor = 0.05,
    disabled = false,
    className,
    children,
    ...rest
  },
  ref,
) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mergedRef = useMemo(() => mergeRefs<HTMLDivElement>(ref, containerRef), [ref])
  const tuningRef = useRef<FloatingTuning>({ sensitivity, easingFactor, disabled })
  const [engine] = useState(() => createFloatingEngine(() => containerRef.current, () => tuningRef.current))
  const disabledRef = useRef(disabled)

  // Before any frame of this commit can run, so the loop never steps on stale props.
  useIsoLayoutEffect(() => {
    tuningRef.current = { sensitivity, easingFactor, disabled }
  })

  // Retuning moves every element's target, so ease them over to the new one.
  useEffect(() => {
    engine.requestFrame()
  }, [engine, sensitivity, easingFactor])

  useEffect(() => {
    engine.mount()
    return () => engine.unmount()
  }, [engine])

  useEffect(() => {
    if (disabledRef.current === disabled)
      return
    disabledRef.current = disabled
    engine.setDisabled(disabled)
  }, [engine, disabled])

  return (
    <div ref={mergedRef} {...rest} className={cn('tx-floating', className)}>
      <TxFloatingContext.Provider value={engine.context}>
        {children}
      </TxFloatingContext.Provider>
    </div>
  )
})
TxFloating.displayName = 'TxFloating'

/** A layer of a {@link TxFloating} stage. Place it with `top` / `left` and friends; it is absolute. */
export const TxFloatingElement = forwardRef<HTMLDivElement, TxFloatingElementProps>((
  {
    depth = 1,
    className,
    children,
    ...rest
  },
  ref,
) => {
  const elementRef = useRef<HTMLDivElement | null>(null)
  const mergedRef = useMemo(() => mergeRefs<HTMLDivElement>(ref, elementRef), [ref])
  const id = useId()
  const context = useContext(TxFloatingContext)

  // Registered on mount and again on a new depth; the stage keeps the position it had reached.
  useEffect(() => {
    if (!context || !elementRef.current)
      return
    context.registerElement(id, elementRef.current, depth)
  }, [context, id, depth])

  useEffect(() => {
    if (!context)
      return
    return () => context.unregisterElement(id)
  }, [context, id])

  return (
    <div ref={mergedRef} {...rest} className={cn('tx-floating-element', className)}>
      {children}
    </div>
  )
})
TxFloatingElement.displayName = 'TxFloatingElement'
