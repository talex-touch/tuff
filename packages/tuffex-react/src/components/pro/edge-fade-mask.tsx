import type { CSSProperties, ElementType, HTMLAttributes } from 'react'
import { hasWindow } from '@talex-touch/tuffex-core'
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { cn, toCssUnit } from '../../utils/cn'

export type TxEdgeFadeMaskAxis = 'vertical' | 'horizontal'

/** What the ref exposes, as the Vue component's `defineExpose` does. */
export interface TxEdgeFadeMaskHandle {
  /**
   * The scrolling element, for a host that has to drive or observe the scroll itself — pinning a
   * streamed body to its tail, or measuring an offset. The mask owns the overflow, so this is the
   * element those jobs need, not the root.
   */
  readonly viewport: HTMLElement | null
  /** Re-measures the fade edges now, for content the resize observer cannot see. */
  refresh: () => void
}

export interface TxEdgeFadeMaskProps extends HTMLAttributes<HTMLElement> {
  /** Root element. */
  as?: ElementType
  axis?: TxEdgeFadeMaskAxis
  /** Length of each fade; a number is in px. */
  size?: string | number
  /** Scroll distance, in px, below which an edge counts as reached. */
  threshold?: number
  disabled?: boolean
  /** Re-measures when the viewport or its first child resizes. */
  observeResize?: boolean
  /**
   * Always apply both leading and trailing edge fades regardless of native scroll overflow
   * metrics (for transformed or virtualized viewports such as `TxPicker`). When `false`
   * (default), fades follow native scroll boundaries.
   */
  always?: boolean
}

interface FadeEdges {
  canScroll: boolean
  leading: boolean
  trailing: boolean
}

interface MeasureOptions {
  axis: TxEdgeFadeMaskAxis
  threshold: number
  disabled: boolean
  always: boolean
}

const NO_FADE: FadeEdges = { canScroll: false, leading: false, trailing: false }
const BOTH_FADES: FadeEdges = { canScroll: true, leading: true, trailing: true }

// Measures before paint on the client, as the Vue component's mount and `nextTick` do. The server
// gets the no-op `useEffect`, so React 18 does not warn about a layout effect during SSR.
const useIsomorphicLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

function measureEdges(element: HTMLElement | null, options: MeasureOptions): FadeEdges {
  if (options.disabled)
    return NO_FADE
  if (options.always)
    return BOTH_FADES
  if (!element)
    return NO_FADE

  const threshold = Math.max(0, options.threshold)
  const horizontal = options.axis === 'horizontal'
  const maxScroll = Math.max(0, horizontal
    ? element.scrollWidth - element.clientWidth
    : element.scrollHeight - element.clientHeight)
  const current = Math.max(0, horizontal ? element.scrollLeft : element.scrollTop)
  const scrollable = maxScroll > threshold

  return {
    canScroll: scrollable,
    leading: scrollable && current > threshold,
    trailing: scrollable && current < maxScroll - threshold,
  }
}

function sameEdges(a: FadeEdges, b: FadeEdges): boolean {
  return a.canScroll === b.canScroll && a.leading === b.leading && a.trailing === b.trailing
}

/** Fades the edges of a scroll area wherever more content is hidden past them. */
export const TxEdgeFadeMask = forwardRef<TxEdgeFadeMaskHandle, TxEdgeFadeMaskProps>((
  {
    as: Root = 'div',
    axis = 'vertical',
    size = 24,
    threshold = 1,
    disabled = false,
    observeResize = true,
    always = false,
    className,
    children,
    ...rest
  },
  ref,
) => {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const [edges, setEdges] = useState<FadeEdges>(NO_FADE)

  // Written on commit, so a render React discards (a suspended axis change) never reaches the
  // scroll and resize listeners of the committed viewport.
  const optionsRef = useRef<MeasureOptions>({ axis, threshold, disabled, always })

  const refresh = useCallback(() => {
    const next = measureEdges(viewportRef.current, optionsRef.current)
    setEdges(prev => (sameEdges(prev, next) ? prev : next))
  }, [])

  // Every commit re-measures, like the Vue component's `onUpdated`: new content can change the
  // overflow without a scroll or a resize. An unchanged result bails out, so this cannot loop.
  useIsomorphicLayoutEffect(() => {
    optionsRef.current = { axis, threshold, disabled, always }
    refresh()
  })

  // `Root` is a dependency because a new root element type remounts the viewport.
  useEffect(() => {
    const element = viewportRef.current
    if (!element)
      return
    element.addEventListener('scroll', refresh, { passive: true })
    return () => element.removeEventListener('scroll', refresh)
  }, [refresh, Root])

  useEffect(() => {
    if (!observeResize || typeof ResizeObserver === 'undefined')
      return
    const element = viewportRef.current
    if (!element)
      return

    const observer = new ResizeObserver(() => refresh())
    observer.observe(element)
    const firstChild = element.firstElementChild
    if (firstChild)
      observer.observe(firstChild)
    return () => observer.disconnect()
  }, [observeResize, refresh, Root])

  useImperativeHandle(ref, () => ({
    get viewport() {
      return viewportRef.current
    },
    refresh,
  }), [refresh])

  let maskStyle: CSSProperties | undefined
  if (!disabled && (always || edges.canScroll)) {
    const fade = toCssUnit(size)
    const direction = axis === 'horizontal' ? 'to right' : 'to bottom'
    const leading = always || edges.leading ? 'transparent' : 'black'
    const trailing = always || edges.trailing ? 'transparent' : 'black'
    const maskImage = `linear-gradient(${direction}, ${leading} 0, black ${fade}, black calc(100% - ${fade}), ${trailing} 100%)`
    maskStyle = {
      WebkitMaskImage: maskImage,
      maskImage,
      WebkitMaskRepeat: 'no-repeat',
      maskRepeat: 'no-repeat',
      WebkitMaskSize: '100% 100%',
      maskSize: '100% 100%',
      WebkitMaskPosition: 'center',
      maskPosition: 'center',
    }
  }

  return (
    <Root
      {...rest}
      className={cn(
        'tx-edge-fade-mask',
        {
          'tx-edge-fade-mask--vertical': axis === 'vertical',
          'tx-edge-fade-mask--horizontal': axis === 'horizontal',
          'tx-edge-fade-mask--always': always,
        },
        className,
      )}
    >
      <div ref={viewportRef} className="tx-edge-fade-mask__viewport" style={maskStyle}>
        {children}
      </div>
    </Root>
  )
})
TxEdgeFadeMask.displayName = 'TxEdgeFadeMask'
