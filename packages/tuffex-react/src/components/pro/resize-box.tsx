import type { CSSProperties, ElementType, HTMLAttributes } from 'react'
import { hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '../../utils/cn'

export type TxResizeBoxSize = number | string

/** What the ref exposes, as the Vue component's `defineExpose` does. */
export interface TxResizeBoxHandle {
  readonly rootEl: HTMLElement | null
  /** Whether a resize is in flight. */
  readonly animating: boolean
}

export interface TxResizeBoxProps extends HTMLAttributes<HTMLElement> {
  /** Root element. */
  as?: ElementType
  /** Target width; a number is in px, a string is any CSS length. Unset keeps the intrinsic width. */
  width?: TxResizeBoxSize
  /** Target height; a number is in px, a string is any CSS length. Unset keeps the intrinsic height. */
  height?: TxResizeBoxSize
  /** Tween length, in ms. */
  duration?: number
  easing?: string
  /** Snaps to the new size, with no tween and no lifecycle callbacks. */
  disabled?: boolean
  /** Clips the content while the box is smaller than it. */
  clip?: boolean
  /** A resize began (Vue `resize-start`). */
  onResizeStart?: () => void
  /** The resize settled (Vue `resize-end`). */
  onResizeEnd?: () => void
}

interface ResizeLifecycleOptions {
  duration: number
  onResizeStart?: () => void
  onResizeEnd?: () => void
}

// Runs before paint on the client, as Vue's pre-flush watchers do. The server gets the no-op
// `useEffect`, so React 18 does not warn about a layout effect during SSR.
const useIsomorphicLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

function toCssSize(value?: TxResizeBoxSize): string | undefined {
  if (value === undefined || value === null)
    return undefined
  if (typeof value === 'number')
    return Number.isFinite(value) ? `${value}px` : undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function isOwnSizeTransition(event: TransitionEvent): boolean {
  // A `::before` width transition also targets the root, with its pseudo-element named.
  return event.target === event.currentTarget
    && !event.pseudoElement
    && (event.propertyName === 'width' || event.propertyName === 'height')
}

/** The Vue component's resize lifecycle: one start/end pair per resize, however many tweens it takes. */
function createResizeLifecycle(setAnimating: (animating: boolean) => void) {
  const options: ResizeLifecycleOptions = { duration: 300 }
  let animating = false
  // `transitionrun`/`transitionend` fire once per property, and a resize can animate one axis or
  // both, so the settle point is "the last running size transition ended" rather than "a
  // transition ended".
  let running = 0
  let safetyTimer: ReturnType<typeof setTimeout> | undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let bound: HTMLElement | null = null

  function clearSafety() {
    if (safetyTimer === undefined)
      return
    clearTimeout(safetyTimer)
    safetyTimer = undefined
  }

  function clearSettle() {
    if (settleTimer === undefined)
      return
    clearTimeout(settleTimer)
    settleTimer = undefined
  }

  function finish() {
    clearSafety()
    clearSettle()
    running = 0
    if (!animating)
      return
    animating = false
    setAnimating(false)
    options.onResizeEnd?.()
  }

  function armSafety() {
    clearSafety()
    // A size change does not guarantee a transition: the box may be detached or display:none,
    // and percentage targets can resolve to the same used value. Without this backstop those
    // cases would leave `animating` (and its will-change hint) latched forever.
    safetyTimer = setTimeout(finish, Math.max(options.duration, 0) + 60)
  }

  function start() {
    clearSettle()
    if (!animating) {
      animating = true
      setAnimating(true)
      options.onResizeStart?.()
    }
    armSafety()
  }

  function onTransitionRun(event: TransitionEvent) {
    if (!animating || !isOwnSizeTransition(event))
      return
    clearSettle()
    running += 1
  }

  function onTransitionSettle(event: TransitionEvent) {
    if (!animating || !isOwnSizeTransition(event))
      return
    running = Math.max(0, running - 1)
    if (running !== 0)
      return

    // Retargeting an active CSS transition queues `transitioncancel` for the old transition and
    // `transitionrun` for the replacement in the same event batch. Defer settlement so the
    // replacement can keep the current lifecycle alive.
    clearSettle()
    settleTimer = setTimeout(() => {
      settleTimer = undefined
      if (running === 0)
        finish()
    }, 0)
  }

  /** Moves the transition listeners to `element`; a new `as` replaces the root element. */
  function bind(element: HTMLElement | null) {
    if (element === bound)
      return
    if (bound) {
      bound.removeEventListener('transitionrun', onTransitionRun)
      bound.removeEventListener('transitionend', onTransitionSettle)
      bound.removeEventListener('transitioncancel', onTransitionSettle)
    }
    bound = element
    if (element) {
      element.addEventListener('transitionrun', onTransitionRun)
      element.addEventListener('transitionend', onTransitionSettle)
      element.addEventListener('transitioncancel', onTransitionSettle)
    }
  }

  /**
   * Re-arms the backstop for a resize whose timers a teardown cleared while the box stayed mounted
   * (an `<Activity>` hide, StrictMode's effect replay), so the will-change hint cannot latch.
   */
  function resume() {
    if (animating)
      armSafety()
  }

  function dispose() {
    clearSafety()
    clearSettle()
    bind(null)
  }

  return {
    options,
    start,
    finish,
    bind,
    resume,
    dispose,
    get animating() {
      return animating
    },
  }
}

/** Tweens between the sizes it is given, and reports when each resize starts and settles. */
export const TxResizeBox = forwardRef<TxResizeBoxHandle, TxResizeBoxProps>((
  {
    as: Root = 'div',
    width,
    height,
    duration = 300,
    easing = 'cubic-bezier(0.22, 1, 0.36, 1)',
    disabled = false,
    clip = true,
    onResizeStart,
    onResizeEnd,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const resolvedWidth = toCssSize(width)
  const resolvedHeight = toCssSize(height)

  const rootRef = useRef<HTMLElement | null>(null)
  const [animating, setAnimating] = useState(false)
  const [lifecycle] = useState(() => createResizeLifecycle(setAnimating))
  const sizeRef = useRef({ width: resolvedWidth, height: resolvedHeight })

  // First, so the timers and the effects below read this render's props.
  useIsomorphicLayoutEffect(() => {
    lifecycle.options.duration = duration
    lifecycle.options.onResizeStart = onResizeStart
    lifecycle.options.onResizeEnd = onResizeEnd
  })

  useIsomorphicLayoutEffect(() => {
    lifecycle.bind(rootRef.current)
  })

  useIsomorphicLayoutEffect(() => {
    lifecycle.resume()
    return () => lifecycle.dispose()
  }, [lifecycle])

  // Vue's pre-flush size watcher. Before paint, so the will-change hint lands in the same frame
  // as the new size instead of a frame after the tween already started.
  useIsomorphicLayoutEffect(() => {
    const previous = sizeRef.current
    sizeRef.current = { width: resolvedWidth, height: resolvedHeight }
    if (disabled)
      return
    if (previous.width === resolvedWidth && previous.height === resolvedHeight)
      return
    lifecycle.start()
  }, [lifecycle, resolvedWidth, resolvedHeight, disabled])

  useIsomorphicLayoutEffect(() => {
    if (disabled)
      lifecycle.finish()
  }, [lifecycle, disabled])

  useImperativeHandle(ref, () => ({
    get rootEl() {
      return rootRef.current
    },
    get animating() {
      return lifecycle.animating
    },
  }), [lifecycle])

  const rootStyle = {
    '--tx-resize-box-duration': `${duration}ms`,
    '--tx-resize-box-easing': easing,
    'width': resolvedWidth,
    'height': resolvedHeight,
    ...style,
  } as CSSProperties

  return (
    <Root
      {...rest}
      ref={rootRef}
      className={cn(
        'tx-resize-box',
        {
          'tx-resize-box--clip': clip,
          'tx-resize-box--animating': animating,
          'tx-resize-box--static': disabled,
        },
        className,
      )}
      style={rootStyle}
    >
      {children}
    </Root>
  )
})

TxResizeBox.displayName = 'TxResizeBox'
