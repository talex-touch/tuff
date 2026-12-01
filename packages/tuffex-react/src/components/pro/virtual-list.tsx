import type { ForwardedRef, HTMLAttributes, ReactElement, ReactNode, UIEvent } from 'react'
import { hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '../../utils/cn'

export type TxVirtualListKey = string | number

/** A property of the item, or a function of the item and its index, that keys each row. */
export type TxVirtualListItemKey<T = any> = keyof T | ((item: T, index: number) => TxVirtualListKey)

/** What `renderItem` receives: the Vue `item` slot props. */
export interface TxVirtualListItemContext<T = any> {
  item: T
  index: number
}

/** The Vue `scroll` event payload. */
export interface TxVirtualListScrollPayload {
  scrollTop: number
  startIndex: number
  endIndex: number
}

/** What the ref exposes, as the Vue component's `defineExpose` does. */
export interface TxVirtualListHandle {
  scrollToIndex: (index: number) => void
  scrollToTop: () => void
  scrollToBottom: () => void
}

export interface TxVirtualListProps<T = any> extends Omit<HTMLAttributes<HTMLDivElement>, 'onScroll' | 'children'> {
  items?: T[]
  /** Fixed row height, in px. */
  itemHeight: number
  /** Viewport height; a number is in px. A relative height is measured instead of parsed. */
  height?: number | string
  /** Rows rendered past each edge of the viewport. */
  overscan?: number
  itemKey?: TxVirtualListItemKey<T>
  /** Renders one row (Vue slot `item`). Without it a row shows its item as text. */
  renderItem?: (context: TxVirtualListItemContext<T>) => ReactNode
  /** Fires on every scroll with the new offset and the rendered range (Vue `scroll`). */
  onScroll?: (payload: TxVirtualListScrollPayload) => void
}

const NO_ITEMS: never[] = []

// Measures before paint on the client, as the Vue component's mount does. The server gets the
// no-op `useEffect`, so React 18 does not warn about a layout effect during SSR.
const useIsomorphicLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

const objectToString = Object.prototype.toString

/** A height the viewport can use without measuring, or `null` when only layout knows it. */
function parseHeight(value: number | string): number | null {
  if (typeof value === 'number')
    return value
  const trimmed = value.trim()
  if (trimmed.endsWith('%') || trimmed.endsWith('vh') || trimmed.endsWith('vw') || trimmed.endsWith('rem') || trimmed.endsWith('em'))
    return null
  if (trimmed.endsWith('px')) {
    const parsed = Number.parseFloat(trimmed.slice(0, -2))
    return Number.isFinite(parsed) ? parsed : null
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const numeric = Number.parseFloat(trimmed)
    return Number.isFinite(numeric) ? numeric : null
  }
  return null
}

function resolveKey<T>(itemKey: TxVirtualListItemKey<T> | undefined, item: T, index: number): TxVirtualListKey {
  if (typeof itemKey === 'function')
    return itemKey(item, index)
  if (typeof itemKey === 'string' && itemKey) {
    const value = (item as Record<string, unknown> | null | undefined)?.[itemKey]
    // Vue can key by any value; React keys must be strings or numbers, so anything else keeps
    // the index, which is what a row without a key gets in both.
    if (typeof value === 'string' || typeof value === 'number')
      return value
  }
  return index
}

/** Vue's `{{ }}` interpolation, so a row without `renderItem` shows what the Vue default slot shows. */
function toDisplayString(value: unknown): string {
  if (typeof value === 'string')
    return value
  if (value == null)
    return ''
  if (Array.isArray(value) || (typeof value === 'object' && (value.toString === objectToString || typeof value.toString !== 'function')))
    return JSON.stringify(value, null, 2)
  return String(value)
}

function TxVirtualListInner<T>(
  {
    items = NO_ITEMS,
    itemHeight,
    height = 320,
    overscan = 4,
    itemKey,
    renderItem,
    onScroll,
    className,
    style,
    ...rest
  }: TxVirtualListProps<T>,
  ref: ForwardedRef<TxVirtualListHandle>,
) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  // A px height is known before layout, so the server and the first client render already
  // window the rows, as Vue's immediate height watcher does.
  const [viewHeight, setViewHeight] = useState(() => parseHeight(height) ?? 0)

  const updateViewport = useCallback(() => {
    const element = containerRef.current
    if (!element)
      return
    const measured = element.clientHeight
    if (measured > 0)
      setViewHeight(measured)
  }, [])

  useIsomorphicLayoutEffect(() => {
    const parsed = parseHeight(height)
    if (parsed != null)
      setViewHeight(parsed)
    else
      updateViewport()
  }, [height, updateViewport])

  useIsomorphicLayoutEffect(() => {
    updateViewport()
    const element = containerRef.current
    if (!element || typeof ResizeObserver === 'undefined')
      return
    const observer = new ResizeObserver(() => updateViewport())
    observer.observe(element)
    return () => observer.disconnect()
  }, [updateViewport])

  const startAt = (offset: number) => Math.max(0, Math.floor(offset / itemHeight) - overscan)
  const endAt = (offset: number) => Math.min(items.length, Math.ceil((offset + viewHeight) / itemHeight) + overscan)

  const startIndex = startAt(scrollTop)
  const endIndex = endAt(scrollTop)
  const totalHeight = items.length * itemHeight
  const offsetTop = startIndex * itemHeight

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const offset = event.currentTarget.scrollTop
    setScrollTop(offset)
    onScroll?.({ scrollTop: offset, startIndex: startAt(offset), endIndex: endAt(offset) })
  }

  useImperativeHandle(ref, () => ({
    scrollToIndex(index: number) {
      if (containerRef.current)
        containerRef.current.scrollTop = Math.max(0, index) * itemHeight
    },
    scrollToTop() {
      if (containerRef.current)
        containerRef.current.scrollTop = 0
    },
    scrollToBottom() {
      if (containerRef.current)
        containerRef.current.scrollTop = Math.max(0, totalHeight - viewHeight)
    },
  }), [itemHeight, totalHeight, viewHeight])

  return (
    <div
      {...rest}
      ref={containerRef}
      className={cn('tx-virtual-list', className)}
      style={{ height: typeof height === 'number' ? `${height}px` : height, ...style }}
      onScroll={handleScroll}
    >
      <div className="tx-virtual-list__spacer" style={{ height: `${totalHeight}px` }}>
        <div className="tx-virtual-list__items" style={{ transform: `translateY(${offsetTop}px)` }}>
          {items.slice(startIndex, endIndex).map((item, offset) => {
            const index = startIndex + offset
            return (
              <div
                key={resolveKey(itemKey, item, index)}
                className="tx-virtual-list__item"
                style={{ height: `${itemHeight}px` }}
              >
                {renderItem ? renderItem({ item, index }) : toDisplayString(item)}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

/** Renders only the rows in view of a long fixed-height list. */
export const TxVirtualList = forwardRef(TxVirtualListInner) as <T = any>(
  props: TxVirtualListProps<T> & { ref?: ForwardedRef<TxVirtualListHandle> },
) => ReactElement
;(TxVirtualList as { displayName?: string }).displayName = 'TxVirtualList'
