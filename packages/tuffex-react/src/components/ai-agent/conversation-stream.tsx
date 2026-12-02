import type { CSSProperties, HTMLAttributes, PointerEvent, ReactNode, Ref, RefObject, WheelEvent } from 'react'
import { hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'

export type ConversationStreamKey = string | number

export type ConversationStreamItemKey<T> = string | ((item: T, index: number) => ConversationStreamKey)

export interface ConversationStreamLoadResult {
  hasMore: boolean
}

export type ConversationStreamEmptyAlign = 'center' | 'top' | 'bottom'

// ============================================================================
// Dynamic-height prefix-sum position cache
// ============================================================================

export interface PositionCache {
  syncKeys: (keys: ConversationStreamKey[], retain?: ConversationStreamKey | null) => void
  setHeight: (key: ConversationStreamKey, height: number) => number
  heightOf: (key: ConversationStreamKey) => number
  offsetOf: (index: number) => number
  totalHeight: () => number
  prefixHeight: (count: number) => number
  visibleRange: (scrollTop: number, viewportHeight: number, overscan: number) => {
    start: number
    end: number
  }
}

export function createPositionCache(estimatedItemHeight: number): PositionCache {
  const heights = new Map<ConversationStreamKey, number>()
  let keys: ConversationStreamKey[] = []
  let offsets: number[] = [0]
  let dirty = false

  function heightOf(key: ConversationStreamKey): number {
    return heights.get(key) ?? estimatedItemHeight
  }

  function rebuild(): void {
    if (!dirty)
      return
    offsets = Array.from({ length: keys.length + 1 }, () => 0)
    for (let index = 0; index < keys.length; index++)
      offsets[index + 1] = offsets[index]! + heightOf(keys[index]!)
    dirty = false
  }

  function syncKeys(next: ConversationStreamKey[], retain?: ConversationStreamKey | null): void {
    keys = next.slice()
    if (heights.size > 0) {
      const alive = new Set<ConversationStreamKey>(keys)
      if (retain != null)
        alive.add(retain)
      for (const key of heights.keys()) {
        if (!alive.has(key))
          heights.delete(key)
      }
    }
    dirty = true
  }

  function setHeight(key: ConversationStreamKey, height: number): number {
    const previous = heightOf(key)
    if (previous === height)
      return 0
    heights.set(key, height)
    dirty = true
    return height - previous
  }

  function offsetOf(index: number): number {
    rebuild()
    const clamped = Math.max(0, Math.min(index, keys.length))
    return offsets[clamped] ?? 0
  }

  function totalHeight(): number {
    return offsetOf(keys.length)
  }

  function prefixHeight(count: number): number {
    return offsetOf(count)
  }

  function indexAt(target: number): number {
    rebuild()
    let low = 0
    let high = keys.length
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if ((offsets[mid] ?? 0) <= target)
        low = mid
      else
        high = mid - 1
    }
    return Math.min(low, Math.max(0, keys.length - 1))
  }

  function visibleRange(scrollTop: number, viewportHeight: number, overscan: number) {
    if (keys.length === 0)
      return { start: 0, end: 0 }
    rebuild()
    const top = Math.max(0, Math.min(scrollTop, totalHeight()))
    const start = Math.max(0, indexAt(top) - overscan)
    let end = indexAt(Math.max(0, top + Math.max(0, viewportHeight)))
    end = Math.min(keys.length, end + 1 + overscan)
    return { start, end }
  }

  return { syncKeys, setHeight, heightOf, offsetOf, totalHeight, prefixHeight, visibleRange }
}

// ============================================================================
// Stick-to-bottom critically-damped spring follower hook
// ============================================================================

export interface StickToBottomOptions {
  threshold?: number
}

export interface StickToBottomReturn {
  atBottom: boolean
  following: boolean
  handleScroll: () => void
  handleWheel: (event: Pick<WheelEvent, 'deltaY'>) => void
  syncPosition: () => void
  scrollToBottom: (behavior?: ScrollBehavior) => void
  tweenToBottom: (duration?: number) => Promise<boolean>
  followIfSticking: (glideMs?: number) => void
  setInteractionHold: (held: boolean) => void
  disengage: () => void
}

const FOLLOW_OMEGA = 22

export function useStickToBottom(
  elementRef: RefObject<HTMLElement | null>,
  options: StickToBottomOptions = {},
): StickToBottomReturn {
  const threshold = options.threshold ?? 80
  const [atBottom, setAtBottomState] = useState(true)
  const [following, setFollowingState] = useState(true)

  const stateRef = useRef({
    atBottom: true,
    following: true,
    programmatic: false,
    lastScrollTop: 0,
    interactionHeld: false,
    deferredGlideMs: null as number | null,
    tweenSeq: 0,
    tweening: false,
    springRaf: 0,
    springV: 0,
    springLast: 0,
    springPos: 0,
  })

  const setAtBottom = useCallback((next: boolean) => {
    if (stateRef.current.atBottom !== next) {
      stateRef.current.atBottom = next
      setAtBottomState(next)
    }
  }, [])

  const setFollowing = useCallback((next: boolean) => {
    if (stateRef.current.following !== next) {
      stateRef.current.following = next
      setFollowingState(next)
    }
  }, [])

  const measure = useCallback((): boolean => {
    const el = elementRef.current
    if (!el)
      return true
    return el.scrollHeight - el.scrollTop - el.clientHeight < threshold
  }, [elementRef, threshold])

  const stopSpring = useCallback(() => {
    const s = stateRef.current
    if (s.springRaf && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(s.springRaf)
    s.springRaf = 0
    s.springV = 0
  }, [])

  const springStepRef = useRef<(now: number) => void>(() => {})
  springStepRef.current = (now: number) => {
    const s = stateRef.current
    s.springRaf = 0
    const el = elementRef.current
    if (!el || s.tweening || !s.following || s.interactionHeld) {
      s.springV = 0
      if (s.interactionHeld && s.following)
        s.deferredGlideMs = 220
      return
    }
    const target = Math.max(0, el.scrollHeight - el.clientHeight)
    if (el.scrollTop < s.lastScrollTop - 2 && el.scrollTop < target - 2) {
      s.programmatic = false
      s.springV = 0
      s.lastScrollTop = el.scrollTop
      s.springPos = el.scrollTop
      setFollowing(false)
      setAtBottom(measure())
      return
    }

    const dt = Math.min(0.05, Math.max(0.001, (now - s.springLast) / 1000))
    s.springLast = now
    if (Math.abs(el.scrollTop - s.springPos) > 2.5)
      s.springPos = el.scrollTop

    const prevTop = el.scrollTop
    const error = target - s.springPos
    if (error <= 0) {
      s.springV = 0
      s.springPos = el.scrollTop
      s.lastScrollTop = el.scrollTop
      setAtBottom(measure())
      if (target - el.scrollTop <= 2)
        s.programmatic = false
      return
    }

    const v0 = Math.max(0, s.springV)
    const decay = Math.exp(-FOLLOW_OMEGA * dt)
    const c2 = v0 - FOLLOW_OMEGA * error
    const nextPos = target + decay * (-error + c2 * dt)
    const nextV = Math.max(0, decay * (v0 - FOLLOW_OMEGA * c2 * dt))

    s.programmatic = true
    if (nextPos >= target - 0.5) {
      el.scrollTop = target
      s.springPos = el.scrollTop
      s.lastScrollTop = el.scrollTop
      s.springV = 0
      setAtBottom(measure())
      if (Math.abs(el.scrollTop - prevTop) <= 0.25)
        s.programmatic = false
      return
    }

    s.springPos = Math.max(s.springPos, nextPos)
    s.springV = nextV
    el.scrollTop = s.springPos
    s.lastScrollTop = el.scrollTop
    setAtBottom(measure())

    if (target - el.scrollTop <= 2 && s.springPos - el.scrollTop >= 1.05 && Math.abs(el.scrollTop - prevTop) <= 0.05) {
      s.springV = 0
      s.springPos = el.scrollTop
      s.programmatic = false
      return
    }

    s.springRaf = requestAnimationFrame(t => springStepRef.current(t))
  }

  const springFollow = useCallback(() => {
    const s = stateRef.current
    if (s.springRaf)
      return
    const el = elementRef.current
    if (el) {
      s.springPos = el.scrollTop
      s.lastScrollTop = el.scrollTop
    }
    s.springLast = typeof performance !== 'undefined' ? performance.now() : 0
    s.springRaf = requestAnimationFrame(t => springStepRef.current(t))
  }, [elementRef])

  const handleScroll = useCallback(() => {
    const s = stateRef.current
    const el = elementRef.current
    const near = measure()
    setAtBottom(near)
    if (s.programmatic) {
      if (el && !s.tweening && el.scrollTop < s.lastScrollTop - 2 && el.scrollTop < el.scrollHeight - el.clientHeight - 2) {
        s.programmatic = false
        s.tweenSeq += 1
        s.tweening = false
        stopSpring()
        s.lastScrollTop = el.scrollTop
        s.springPos = el.scrollTop
        setFollowing(false)
        return
      }
      if (!el || el.scrollTop >= el.scrollHeight - el.clientHeight - 2) {
        s.programmatic = false
        if (el) {
          s.lastScrollTop = el.scrollTop
          s.springPos = el.scrollTop
        }
      }
      else if (el) {
        s.lastScrollTop = Math.max(s.lastScrollTop, el.scrollTop)
      }
      return
    }
    if (el) {
      const movedUp = el.scrollTop < s.lastScrollTop - 0.5
      const movedDown = el.scrollTop > s.lastScrollTop + 0.5
      s.lastScrollTop = el.scrollTop
      s.springPos = el.scrollTop
      if (movedUp && el.scrollTop < el.scrollHeight - el.clientHeight - 2)
        setFollowing(false)
      else if (s.following)
        setFollowing(near)
      else if (movedDown && near)
        setFollowing(true)
      return
    }
    setFollowing(near)
  }, [elementRef, measure, setAtBottom, setFollowing, stopSpring])

  const handleWheel = useCallback((event: Pick<WheelEvent, 'deltaY'>) => {
    if (event.deltaY >= 0)
      return
    const s = stateRef.current
    s.programmatic = false
    s.tweenSeq += 1
    s.tweening = false
    stopSpring()
    setFollowing(false)
    if (elementRef.current) {
      s.lastScrollTop = elementRef.current.scrollTop
      s.springPos = elementRef.current.scrollTop
    }
    setAtBottom(measure())
  }, [elementRef, measure, setAtBottom, setFollowing, stopSpring])

  const syncPosition = useCallback(() => {
    const el = elementRef.current
    if (!el)
      return
    const s = stateRef.current
    s.lastScrollTop = el.scrollTop
    s.springPos = el.scrollTop
    setAtBottom(measure())
  }, [elementRef, measure, setAtBottom])

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = elementRef.current
    if (!el)
      return
    const s = stateRef.current
    s.tweenSeq += 1
    s.tweening = false
    stopSpring()
    setFollowing(true)
    const before = el.scrollTop
    const target = Math.max(0, el.scrollHeight - el.clientHeight)
    if (typeof el.scrollTo === 'function')
      el.scrollTo({ top: el.scrollHeight, behavior })
    else
      el.scrollTop = el.scrollHeight
    s.lastScrollTop = el.scrollTop
    s.springPos = el.scrollTop
    setAtBottom(measure())
    if (behavior === 'smooth' ? target > before : el.scrollTop !== before)
      s.programmatic = true
  }, [elementRef, measure, setAtBottom, setFollowing, stopSpring])

  const tweenToBottom = useCallback((duration = 280): Promise<boolean> => {
    const el = elementRef.current
    if (!el)
      return Promise.resolve(false)
    if (typeof requestAnimationFrame !== 'function') {
      scrollToBottom()
      return Promise.resolve(true)
    }

    const s = stateRef.current
    s.tweenSeq += 1
    const seq = s.tweenSeq
    s.tweening = true
    stopSpring()
    setFollowing(true)
    s.programmatic = true
    const from = el.scrollTop
    s.lastScrollTop = from
    s.springPos = from
    const start = performance.now()

    return new Promise((resolve) => {
      const settle = (landed: boolean) => {
        if (seq === s.tweenSeq)
          s.tweening = false
        resolve(landed)
      }
      const step = (now: number) => {
        const live = elementRef.current
        if (!live || seq !== s.tweenSeq) {
          settle(false)
          return
        }
        const target = Math.max(0, live.scrollHeight - live.clientHeight)
        if (live.scrollTop < s.lastScrollTop - 2 && live.scrollTop < target - 2) {
          s.programmatic = false
          s.lastScrollTop = live.scrollTop
          s.springPos = live.scrollTop
          setFollowing(false)
          setAtBottom(measure())
          settle(false)
          return
        }
        const t = Math.min(1, (now - start) / duration)
        const eased = 1 - (1 - t) ** 3
        const prev = live.scrollTop
        live.scrollTop = from + (target - from) * eased
        s.lastScrollTop = live.scrollTop
        s.springPos = live.scrollTop
        setAtBottom(measure())
        if (t >= 1) {
          if (Math.abs(live.scrollTop - prev) < 0.25 && target - live.scrollTop <= 2)
            s.programmatic = false
          settle(true)
          return
        }
        requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    })
  }, [elementRef, measure, scrollToBottom, setAtBottom, setFollowing, stopSpring])

  const followIfSticking = useCallback((glideMs = 0) => {
    const s = stateRef.current
    if (s.tweening || !s.following)
      return
    if (s.interactionHeld) {
      s.deferredGlideMs = Math.max(s.deferredGlideMs ?? 0, glideMs)
      return
    }
    if (glideMs > 0 && typeof requestAnimationFrame === 'function') {
      springFollow()
      return
    }
    scrollToBottom('auto')
  }, [scrollToBottom, springFollow])

  const setInteractionHold = useCallback((held: boolean) => {
    const s = stateRef.current
    if (s.interactionHeld === held)
      return
    s.interactionHeld = held
    if (held) {
      s.programmatic = false
      stopSpring()
      return
    }
    const pendingGlide = s.deferredGlideMs
    s.deferredGlideMs = null
    if (pendingGlide !== null && s.following && !s.tweening)
      followIfSticking(pendingGlide)
  }, [followIfSticking, stopSpring])

  const disengage = useCallback(() => {
    const s = stateRef.current
    s.programmatic = false
    s.deferredGlideMs = null
    s.tweenSeq += 1
    s.tweening = false
    stopSpring()
    setFollowing(false)
    if (elementRef.current) {
      s.lastScrollTop = elementRef.current.scrollTop
      s.springPos = elementRef.current.scrollTop
    }
    setAtBottom(measure())
  }, [elementRef, measure, setAtBottom, setFollowing, stopSpring])

  useEffect(() => {
    return () => {
      stopSpring()
      stateRef.current.tweenSeq += 1
    }
  }, [stopSpring])

  return {
    atBottom,
    following,
    handleScroll,
    handleWheel,
    syncPosition,
    scrollToBottom,
    tweenToBottom,
    followIfSticking,
    setInteractionHold,
    disengage,
  }
}

// ============================================================================
// TxConversationStream component
// ============================================================================

export interface TxConversationStreamHandle {
  scrollToBottom: (behavior?: ScrollBehavior) => void
  scrollToIndex: (index: number) => void
  tweenToBottom: (duration?: number) => Promise<boolean>
  readonly atBottom: boolean
  readonly following: boolean
}

export interface TxConversationStreamProps<T = unknown> extends HTMLAttributes<HTMLDivElement> {
  items: T[]
  itemKey: ConversationStreamItemKey<T>
  estimatedItemHeight?: number
  overscan?: number
  loadOlder?: () => Promise<ConversationStreamLoadResult>
  hasMoreInitial?: boolean
  streaming?: boolean
  topPadding?: number | string
  bottomClearance?: number | string
  itemGap?: number | string
  pillBottom?: number | string
  scrollToBottomLabel?: string
  emptyAlign?: ConversationStreamEmptyAlign
  renderItem?: (props: { item: T, index: number }) => ReactNode
  header?: ReactNode
  footer?: ReactNode
  empty?: ReactNode
  topLoading?: ReactNode
  topError?: (props: { retry: () => void }) => ReactNode
  topDone?: ReactNode
  renderScrollToBottom?: (props: { streaming: boolean, scrollToBottom: (behavior?: ScrollBehavior) => void }) => ReactNode
  renderRail?: (props: {
    items: T[]
    activeIndex: number
    scrollToIndex: (index: number) => void
    scrollToBottom: (behavior?: ScrollBehavior) => void
  }) => ReactNode
  renderOverlay?: (props: {
    atBottom: boolean
    following: boolean
    streaming: boolean
    scrollToBottom: (behavior?: ScrollBehavior) => void
  }) => ReactNode
  onAtBottomChange?: (atBottom: boolean) => void
  onFollowingChange?: (following: boolean) => void
  onActiveIndexChange?: (index: number) => void
  onLoadError?: (error: unknown) => void
}

export type ConversationStreamProps<T = unknown> = TxConversationStreamProps<T>

function toCssLength(value?: number | string): string | undefined {
  if (value === undefined || value === null || value === '')
    return undefined
  return typeof value === 'number' ? `${value}px` : value
}

function ConversationStreamInner<T>(
  {
    items,
    itemKey,
    estimatedItemHeight = 96,
    overscan = 4,
    loadOlder,
    hasMoreInitial,
    streaming = false,
    topPadding,
    bottomClearance,
    itemGap,
    pillBottom,
    scrollToBottomLabel = 'Scroll to bottom',
    emptyAlign = 'center',
    renderItem,
    header,
    footer,
    empty,
    topLoading,
    topError,
    topDone,
    renderScrollToBottom,
    renderRail,
    renderOverlay,
    onAtBottomChange,
    onFollowingChange,
    onActiveIndexChange,
    onLoadError,
    className,
    style,
    ...rest
  }: TxConversationStreamProps<T>,
  ref: Ref<TxConversationStreamHandle>,
) {
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const headerRef = useRef<HTMLDivElement | null>(null)
  const topZoneRef = useRef<HTMLDivElement | null>(null)
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const spacerRef = useRef<HTMLDivElement | null>(null)
  const liveRef = useRef<HTMLDivElement | null>(null)

  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const [spacerTop, setSpacerTop] = useState(0)
  const [layoutVersion, setLayoutVersion] = useState(0)

  const headerHeightRef = useRef(0)
  const topZoneHeightRef = useRef(0)
  const scrollTopRef = useRef(0)
  scrollTopRef.current = scrollTop
  const spacerTopRef = useRef(0)
  spacerTopRef.current = spacerTop

  const cacheRef = useRef<PositionCache | null>(null)
  if (!cacheRef.current)
    cacheRef.current = createPositionCache(estimatedItemHeight)
  const cache = cacheRef.current

  const stick = useStickToBottom(scrollerRef)
  const stickRef = useRef(stick)
  stickRef.current = stick

  const prevAtBottomRef = useRef(stick.atBottom)
  useEffect(() => {
    if (prevAtBottomRef.current !== stick.atBottom) {
      prevAtBottomRef.current = stick.atBottom
      onAtBottomChange?.(stick.atBottom)
    }
  }, [stick.atBottom, onAtBottomChange])

  const prevFollowingRef = useRef(stick.following)
  useEffect(() => {
    if (prevFollowingRef.current !== stick.following) {
      prevFollowingRef.current = stick.following
      onFollowingChange?.(stick.following)
    }
  }, [stick.following, onFollowingChange])

  const keyOf = useCallback((item: T, index: number): ConversationStreamKey => {
    if (typeof itemKey === 'function')
      return itemKey(item, index)
    const value = (item as Record<string, unknown> | null | undefined)?.[itemKey]
    return typeof value === 'string' || typeof value === 'number' ? value : index
  }, [itemKey])

  const virtualItems = useMemo(() => items.slice(0, -1), [items])
  const virtualKeys = useMemo(() => virtualItems.map((item, index) => keyOf(item, index)), [virtualItems, keyOf])
  const virtualKeysRef = useRef(virtualKeys)
  virtualKeysRef.current = virtualKeys

  const liveItem = items.length > 0 ? items[items.length - 1] : undefined
  const liveKey = items.length > 0 ? keyOf(items[items.length - 1] as T, items.length - 1) : null
  const liveKeyRef = useRef(liveKey)
  liveKeyRef.current = liveKey

  const allKeys = useMemo(() => items.map((item, index) => keyOf(item, index)), [items, keyOf])

  // Keep cache synchronized synchronously during render so offsets match current items
  cache.syncKeys(virtualKeys, liveKey)

  const prevFirstKeyRef = useRef<ConversationStreamKey | null>(null)
  const prevLengthRef = useRef<number>(allKeys.length)

  useEffect(() => {
    const prevFirst = prevFirstKeyRef.current
    const prevLength = prevLengthRef.current
    prevFirstKeyRef.current = allKeys[0] ?? null
    prevLengthRef.current = allKeys.length

    if (prevFirst !== null) {
      const shifted = allKeys.indexOf(prevFirst)
      if (shifted > 0) {
        const scroller = scrollerRef.current
        if (scroller) {
          scroller.scrollTop += cache.prefixHeight(shifted)
          setScrollTop(scroller.scrollTop)
          stickRef.current.syncPosition()
        }
        return
      }
    }

    if (allKeys.length > prevLength)
      stickRef.current.followIfSticking(streaming ? 220 : 0)
  }, [allKeys, cache, streaming])

  const measureSpacerTop = useCallback(() => {
    const scroller = scrollerRef.current
    const spacer = spacerRef.current
    if (!scroller || !spacer)
      return
    const scrollerRect = scroller.getBoundingClientRect()
    const spacerRect = spacer.getBoundingClientRect()
    const hasLayoutBox
      = scrollerRect.height !== 0
        || scrollerRect.width !== 0
        || spacerRect.height !== 0
        || spacerRect.width !== 0
        || spacerRect.top !== 0
        || scrollerRect.top !== 0
    if (hasLayoutBox) {
      setSpacerTop(spacerRect.top - scrollerRect.top + scroller.scrollTop)
      return
    }
    setSpacerTop(headerHeightRef.current + topZoneHeightRef.current)
  }, [])

  // Measurement via shared ResizeObserver
  const elementToKeyRef = useRef<Map<Element, ConversationStreamKey>>(new Map())
  const keyToElementRef = useRef<Map<ConversationStreamKey, Element>>(new Map())
  const observerRef = useRef<ResizeObserver | null>(null)
  const streamingRef = useRef(streaming)
  streamingRef.current = streaming

  const trackItem = useCallback((el: HTMLElement | null, key: ConversationStreamKey) => {
    if (!el) {
      const prev = keyToElementRef.current.get(key)
      if (prev) {
        observerRef.current?.unobserve(prev)
        elementToKeyRef.current.delete(prev)
        keyToElementRef.current.delete(key)
      }
      return
    }
    const prev = keyToElementRef.current.get(key)
    if (prev && prev !== el) {
      observerRef.current?.unobserve(prev)
      elementToKeyRef.current.delete(prev)
    }
    elementToKeyRef.current.set(el, key)
    keyToElementRef.current.set(key, el)
    observerRef.current?.observe(el)
  }, [])

  useEffect(() => {
    const scroller = scrollerRef.current
    if (headerRef.current)
      headerHeightRef.current = headerRef.current.getBoundingClientRect().height
    if (scroller)
      setViewportHeight(scroller.clientHeight)
    measureSpacerTop()

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver((entries) => {
        const currentScroller = scrollerRef.current
        let domCompensation = 0
        let virtualCompensation = 0
        let shouldFollow = false
        let mutated = false

        for (const entry of entries) {
          const target = entry.target
          const nextHeight = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height

          if (target === currentScroller) {
            if (nextHeight <= 0)
              continue
            setViewportHeight(nextHeight)
            measureSpacerTop()
            shouldFollow = true
            continue
          }

          if (target === headerRef.current) {
            if (nextHeight <= 0 && (!currentScroller || currentScroller.clientHeight === 0))
              continue
            const delta = nextHeight - headerHeightRef.current
            headerHeightRef.current = nextHeight
            measureSpacerTop()
            if (delta !== 0) {
              if (scrollTopRef.current > 0 && !stickRef.current.atBottom)
                domCompensation += delta
              else
                shouldFollow = true
            }
            continue
          }

          if (target === topZoneRef.current) {
            if (nextHeight <= 0 && (!currentScroller || currentScroller.clientHeight === 0))
              continue
            const delta = nextHeight - topZoneHeightRef.current
            topZoneHeightRef.current = nextHeight
            measureSpacerTop()
            if (delta !== 0 && scrollTopRef.current > 0 && !stickRef.current.atBottom)
              domCompensation += delta
            continue
          }

          if (target === liveRef.current) {
            if (nextHeight <= 0 && (!currentScroller || currentScroller.clientHeight === 0))
              continue
            if (liveKeyRef.current != null)
              cache.setHeight(liveKeyRef.current, nextHeight)
            shouldFollow = true
            continue
          }

          const key = elementToKeyRef.current.get(target)
          if (key === undefined)
            continue
          if (nextHeight <= 0 && (!currentScroller || currentScroller.clientHeight === 0))
            continue
          const delta = cache.setHeight(key, nextHeight)
          if (delta === 0)
            continue
          mutated = true
          shouldFollow = true
          const idx = virtualKeysRef.current.indexOf(key)
          const prevBottom = idx >= 0
            ? cache.offsetOf(idx) + (nextHeight - delta) + spacerTopRef.current
            : Number.POSITIVE_INFINITY
          if (idx >= 0 && prevBottom <= scrollTopRef.current + virtualCompensation && !stickRef.current.atBottom)
            virtualCompensation += delta
        }

        if (domCompensation !== 0 && currentScroller) {
          currentScroller.scrollTop += domCompensation
          setScrollTop(currentScroller.scrollTop)
          stickRef.current.syncPosition()
        }
        if (mutated)
          setLayoutVersion(v => v + 1)
        if (virtualCompensation !== 0 && currentScroller && !stickRef.current.following) {
          currentScroller.scrollTop += virtualCompensation
          setScrollTop(currentScroller.scrollTop)
          stickRef.current.syncPosition()
        }
        if (shouldFollow)
          stickRef.current.followIfSticking(streamingRef.current ? 220 : 0)
      })
      observerRef.current = observer
      if (scroller)
        observer.observe(scroller)
      if (headerRef.current)
        observer.observe(headerRef.current)
      if (topZoneRef.current)
        observer.observe(topZoneRef.current)
      if (liveRef.current)
        observer.observe(liveRef.current)
      for (const el of elementToKeyRef.current.keys())
        observer.observe(el)
    }

    stickRef.current.scrollToBottom()

    return () => {
      observerRef.current?.disconnect()
      observerRef.current = null
      elementToKeyRef.current.clear()
      keyToElementRef.current.clear()
    }
  }, [cache, measureSpacerTop])

  // Observe live element when it mounts or changes
  useEffect(() => {
    const el = liveRef.current
    const observer = observerRef.current
    if (!el || !observer)
      return
    observer.observe(el)
    return () => observer.unobserve(el)
  }, [liveKey])

  // History loading
  const [hasMore, setHasMore] = useState<boolean>(hasMoreInitial ?? Boolean(loadOlder))
  const [loading, setLoading] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const autoLoadUsedRef = useRef(false)
  const interactedSinceAutoLoadRef = useRef(false)
  const loadingRef = useRef(false)
  const hasMoreRef = useRef(hasMore)
  hasMoreRef.current = hasMore

  useEffect(() => {
    if (hasMoreInitial !== undefined)
      setHasMore(hasMoreInitial)
  }, [hasMoreInitial])

  const triggerLoad = useCallback(async () => {
    if (!loadOlder || loadingRef.current || !hasMoreRef.current)
      return
    const scroller = scrollerRef.current
    const scrollable = scroller ? scroller.scrollHeight > scroller.clientHeight + 1 : false
    if (!scrollable) {
      if (autoLoadUsedRef.current && !interactedSinceAutoLoadRef.current)
        return
      autoLoadUsedRef.current = true
      interactedSinceAutoLoadRef.current = false
    }
    loadingRef.current = true
    setLoading(true)
    setLoadFailed(false)
    try {
      const result = await loadOlder()
      setHasMore(Boolean(result?.hasMore))
    }
    catch (error) {
      setLoadFailed(true)
      onLoadError?.(error)
    }
    finally {
      loadingRef.current = false
      setLoading(false)
    }
  }, [loadOlder, onLoadError])

  useEffect(() => {
    const scroller = scrollerRef.current
    const sentinel = sentinelRef.current
    if (typeof IntersectionObserver === 'undefined' || !loadOlder || !hasMore || !sentinel || !scroller)
      return
    // disconnect() does not drop entries the observer has already queued, so a
    // late entry must not load history once this effect is cleaned up.
    let disposed = false
    const io = new IntersectionObserver(
      (entries) => {
        if (!disposed && entries.some(entry => entry.isIntersecting))
          void triggerLoad()
      },
      { root: scroller, rootMargin: '200px 0px 0px 0px' },
    )
    io.observe(sentinel)
    return () => {
      disposed = true
      io.disconnect()
    }
  }, [loadOlder, hasMore, items.length, triggerLoad])

  // Pointer hold guard
  const pointerReleaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const windowPointerCleanupRef = useRef<(() => void) | null>(null)

  const clearPointerHoldTimer = useCallback(() => {
    if (pointerReleaseTimerRef.current !== null) {
      clearTimeout(pointerReleaseTimerRef.current)
      pointerReleaseTimerRef.current = null
    }
  }, [])

  const releasePointerHold = useCallback(() => {
    windowPointerCleanupRef.current?.()
    windowPointerCleanupRef.current = null
    clearPointerHoldTimer()
    pointerReleaseTimerRef.current = setTimeout(() => {
      pointerReleaseTimerRef.current = null
      stickRef.current.setInteractionHold(false)
    }, 60)
  }, [clearPointerHoldTimer])

  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    clearPointerHoldTimer()
    stickRef.current.setInteractionHold(true)
    const target = event.target instanceof Element ? event.target : null
    const disclosure = target?.closest('button[aria-expanded="false"]')
    if (disclosure && !disclosure.closest('[data-tx-bounded-scroll]'))
      stickRef.current.disengage()
    if (!windowPointerCleanupRef.current && hasWindow()) {
      const onEnd = () => releasePointerHold()
      window.addEventListener('pointerup', onEnd, { passive: true, once: true })
      window.addEventListener('pointercancel', onEnd, { passive: true, once: true })
      windowPointerCleanupRef.current = () => {
        window.removeEventListener('pointerup', onEnd)
        window.removeEventListener('pointercancel', onEnd)
      }
    }
  }, [clearPointerHoldTimer, releasePointerHold])

  useEffect(() => {
    return () => {
      windowPointerCleanupRef.current?.()
      windowPointerCleanupRef.current = null
      clearPointerHoldTimer()
      stickRef.current.setInteractionHold(false)
    }
  }, [clearPointerHoldTimer])

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    stickRef.current.scrollToBottom(behavior)
    if (scrollerRef.current)
      setScrollTop(scrollerRef.current.scrollTop)
  }, [])

  const tweenToBottom = useCallback(async (duration?: number): Promise<boolean> => {
    const landed = await stickRef.current.tweenToBottom(duration)
    if (scrollerRef.current)
      setScrollTop(scrollerRef.current.scrollTop)
    return landed
  }, [])

  const scrollToIndex = useCallback((index: number) => {
    const scroller = scrollerRef.current
    if (!scroller)
      return
    if (index >= items.length - 1) {
      scrollToBottom()
      return
    }
    scroller.scrollTop = spacerTopRef.current + cache.offsetOf(Math.max(0, index))
    setScrollTop(scroller.scrollTop)
  }, [items.length, scrollToBottom, cache])

  useImperativeHandle(
    ref,
    () => ({
      scrollToBottom,
      scrollToIndex,
      tweenToBottom,
      get atBottom() {
        return stickRef.current.atBottom
      },
      get following() {
        return stickRef.current.following
      },
    }),
    [scrollToBottom, scrollToIndex, tweenToBottom],
  )

  // Virtual window computation
  const { windowItems, spacerHeight, activeIndex } = useMemo(() => {
    void layoutVersion
    const top = Math.max(0, scrollTop - spacerTop)
    const { start, end } = cache.visibleRange(top, viewportHeight, overscan)
    const entries: Array<{ item: T, index: number, key: ConversationStreamKey, offset: number }> = []
    for (let index = start; index < end; index++) {
      const item = virtualItems[index]
      if (item === undefined)
        continue
      entries.push({
        item,
        index,
        key: virtualKeys[index] ?? index,
        offset: cache.offsetOf(index),
      })
    }
    const totalH = cache.totalHeight()
    let active = -1
    if (items.length > 0) {
      if (stick.atBottom) {
        active = items.length - 1
      }
      else {
        const focusOffset = Math.max(0, scrollTop - spacerTop + viewportHeight * 0.35)
        if (focusOffset >= totalH) {
          active = items.length - 1
        }
        else {
          const focusRange = cache.visibleRange(focusOffset, 1, 0)
          active = Math.max(0, Math.min(items.length - 1, focusRange.start))
        }
      }
    }
    return { windowItems: entries, spacerHeight: totalH, activeIndex: active }
  }, [layoutVersion, scrollTop, spacerTop, cache, viewportHeight, overscan, virtualItems, virtualKeys, items.length, stick.atBottom])

  const prevActiveRef = useRef(activeIndex)
  useEffect(() => {
    if (prevActiveRef.current !== activeIndex) {
      prevActiveRef.current = activeIndex
      onActiveIndexChange?.(activeIndex)
    }
  }, [activeIndex, onActiveIndexChange])

  const rootStyle = useMemo<CSSProperties>(() => {
    const vars: Record<string, string> = {}
    const top = toCssLength(topPadding)
    const bottom = toCssLength(bottomClearance)
    const pill = toCssLength(pillBottom)
    const gap = toCssLength(itemGap)
    if (top)
      vars['--tx-conversation-stream-pad-top'] = top
    if (bottom)
      vars['--tx-conversation-stream-pad-bottom'] = bottom
    if (pill)
      vars['--tx-conversation-stream-pill-bottom'] = pill
    if (gap)
      vars['--tx-conversation-stream-item-gap'] = gap
    return { ...vars, ...style } as CSSProperties
  }, [topPadding, bottomClearance, pillBottom, itemGap, style])

  return (
    <div className={cn('tx-conversation-stream', className)} style={rootStyle} {...rest}>
      <div
        ref={scrollerRef}
        className="tx-conversation-stream__scroller"
        onScroll={() => {
          const scroller = scrollerRef.current
          if (!scroller)
            return
          setScrollTop(scroller.scrollTop)
          stick.handleScroll()
          interactedSinceAutoLoadRef.current = true
        }}
        onWheel={(event) => {
          stick.handleWheel(event)
          if (event.deltaY < 0)
            interactedSinceAutoLoadRef.current = true
        }}
        onPointerDown={onPointerDown}
      >
        <div ref={headerRef} className="tx-conversation-stream__header">
          {header}
        </div>

        {items.length === 0
          ? (
              <div
                className={cn('tx-conversation-stream__empty', {
                  'is-top': emptyAlign === 'top',
                  'is-bottom': emptyAlign === 'bottom',
                })}
              >
                {empty}
              </div>
            )
          : (
              <>
                {loadOlder && (
                  <div ref={topZoneRef} className="tx-conversation-stream__top">
                    <div ref={sentinelRef} className="tx-conversation-stream__sentinel" aria-hidden="true" />
                    {hasMore
                      ? loadFailed
                        ? (
                            topError
                              ? topError({ retry: () => void triggerLoad() })
                              : (
                                  <button
                                    type="button"
                                    className="tx-conversation-stream__retry"
                                    onClick={() => void triggerLoad()}
                                  >
                                    Failed to load history — retry
                                  </button>
                                )
                          )
                        : (
                            topLoading ?? (
                              <span
                                className={cn('tx-conversation-stream__spinner', { 'is-loading': loading })}
                                role="status"
                                aria-label={loading ? 'Loading history' : undefined}
                              />
                            )
                          )
                      : topDone}
                  </div>
                )}

                <div
                  ref={spacerRef}
                  className="tx-conversation-stream__spacer"
                  style={{ height: `${spacerHeight}px` }}
                >
                  {windowItems.map(entry => (
                    <div
                      key={entry.key}
                      ref={el => trackItem(el, entry.key)}
                      className="tx-conversation-stream__item"
                      style={{ transform: `translateY(${entry.offset}px)` }}
                    >
                      {renderItem?.({ item: entry.item, index: entry.index })}
                    </div>
                  ))}
                </div>

                {liveItem !== undefined && (
                  <div ref={liveRef} className="tx-conversation-stream__live">
                    {renderItem?.({ item: liveItem, index: items.length - 1 })}
                  </div>
                )}
              </>
            )}

        {footer}
      </div>

      {renderRail?.({ items, activeIndex, scrollToIndex, scrollToBottom })}

      {renderOverlay?.({
        atBottom: stick.atBottom,
        following: stick.following,
        streaming,
        scrollToBottom,
      })}

      {!stick.following && !stick.atBottom && items.length > 0 && (
        <button
          type="button"
          className={cn('tx-conversation-stream__pill', { 'is-streaming': streaming })}
          aria-label={scrollToBottomLabel}
          onClick={() => scrollToBottom('smooth')}
        >
          {renderScrollToBottom
            ? renderScrollToBottom({ streaming, scrollToBottom })
            : <span className="tx-conversation-stream__pill-arrow" aria-hidden="true">↓</span>}
        </button>
      )}
    </div>
  )
}

export const TxConversationStream = forwardRef(ConversationStreamInner) as <T = unknown>(
  props: TxConversationStreamProps<T> & { ref?: Ref<TxConversationStreamHandle> },
) => ReactNode
