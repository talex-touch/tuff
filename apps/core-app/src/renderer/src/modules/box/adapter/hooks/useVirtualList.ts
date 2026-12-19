import type { TuffItem } from '@talex-touch/utils'
import type { TuffItemSection } from '@talex-touch/utils/core-box'
import {
  computed,
  onBeforeUnmount,
  ref,
  shallowRef,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref
} from 'vue'

export interface VirtualListEntry {
  item: TuffItem
  index: number
  key: string | number
  sectionHeader: TuffItemSection | null
}

export interface UseVirtualListOptions {
  items: Ref<readonly TuffItem[]> | ComputedRef<readonly TuffItem[]>
  /** Scroll container element (or getter returning the scrollable viewport element). */
  getScrollElement: () => HTMLElement | null | undefined
  /** Estimated height of a single result row in px (44px row + 4px vertical margins = 48px). */
  rowHeight?: number
  /** Estimated height of a section header in px. */
  sectionHeaderHeight?: number
  /** Extra buffer rows rendered above and below the viewport. */
  overscan?: number
  /** Minimum visible rows rendered when viewport height has not been measured yet (e.g. initial frame or jsdom). */
  minVisibleCount?: number
  /** Threshold below which all items render directly without slicing. */
  virtualizeThreshold?: MaybeRefOrGetter<number>
}

export interface UseVirtualListReturn {
  visibleEntries: ComputedRef<VirtualListEntry[]>
  sectionHeaders: ComputedRef<Array<TuffItemSection | null>>
  paddingTop: ComputedRef<number>
  paddingBottom: ComputedRef<number>
  totalHeight: ComputedRef<number>
  startIndex: ComputedRef<number>
  endIndex: ComputedRef<number>
  isVirtualized: ComputedRef<boolean>
  getItemOffset: (index: number) => number
  getItemHeight: (index: number) => number
  syncScrollElement: () => void
}

const DEFAULT_ROW_HEIGHT = 48
const DEFAULT_SECTION_HEADER_HEIGHT = 28
const DEFAULT_OVERSCAN = 2
const DEFAULT_MIN_VISIBLE = 14
const DEFAULT_VIRTUALIZE_THRESHOLD = 18

/**
 * Clean Vue 3 virtual-scroll composable for CoreBox result lists:
 * - Precomputes section headers ONCE per `items` array reference (eliminating O(4N) template calls).
 * - Renders only the visible slice (~10-12 rows + 2 buffer rows) when list length exceeds threshold.
 * - Uses container `paddingTop` / `paddingBottom` instead of extra spacer DOM children so child
 *   DOM indices and `CoreBoxSelectionBlock` / `useListFlip` remain clean and predictable.
 */
export function useVirtualList(options: UseVirtualListOptions): UseVirtualListReturn {
  const rowHeight = options.rowHeight ?? DEFAULT_ROW_HEIGHT
  const sectionHeaderHeight = options.sectionHeaderHeight ?? DEFAULT_SECTION_HEADER_HEIGHT
  const overscan = options.overscan ?? DEFAULT_OVERSCAN
  const minVisibleCount = options.minVisibleCount ?? DEFAULT_MIN_VISIBLE
  const virtualizeThresholdOption = options.virtualizeThreshold ?? DEFAULT_VIRTUALIZE_THRESHOLD

  const scrollTop = ref(0)
  const viewportHeight = ref(0)
  const boundScrollEl = shallowRef<HTMLElement | null>(null)
  let resizeObserver: ResizeObserver | null = null
  let scrollRafId = 0

  /** Precomputed section header per item index — computed once per results reference change. */
  const sectionHeaders = computed<Array<TuffItemSection | null>>(() => {
    const list = options.items.value
    const len = list.length
    if (len === 0) return []
    const headers = new Array<TuffItemSection | null>(len)
    let prevSectionId: string | undefined
    for (let i = 0; i < len; i += 1) {
      const current = list[i]
      const currentSection = current?.section ?? current?.render?.section
      if (!currentSection?.title) {
        headers[i] = null
        prevSectionId = currentSection?.id
        continue
      }
      if (i === 0 || prevSectionId !== currentSection.id) {
        headers[i] = currentSection
      } else {
        headers[i] = null
      }
      prevSectionId = currentSection.id
    }
    return headers
  })

  /** Prefix sum of row offsets + total height. */
  const layoutMetrics = computed(() => {
    const list = options.items.value
    const headers = sectionHeaders.value
    const len = list.length
    const offsets = new Float64Array(len)
    const heights = new Float64Array(len)
    let cursor = 0
    for (let i = 0; i < len; i += 1) {
      offsets[i] = cursor
      const itemHeight = rowHeight + (headers[i] ? sectionHeaderHeight : 0)
      heights[i] = itemHeight
      cursor += itemHeight
    }
    return { offsets, heights, totalHeight: cursor }
  })

  const isVirtualized = computed(
    () => options.items.value.length > toValue(virtualizeThresholdOption)
  )

  const range = computed(() => {
    const len = options.items.value.length
    if (len === 0) {
      return { start: 0, end: 0 }
    }
    if (!isVirtualized.value) {
      return { start: 0, end: len }
    }

    const { offsets, heights } = layoutMetrics.value
    const top = Math.max(0, scrollTop.value)
    const effectiveViewport =
      viewportHeight.value > 0 ? viewportHeight.value : minVisibleCount * rowHeight
    const bottom = top + effectiveViewport

    // Binary search for first item whose bottom exceeds `top`
    let low = 0
    let high = len - 1
    while (low < high) {
      const mid = (low + high) >>> 1
      if (offsets[mid] + heights[mid] <= top) {
        low = mid + 1
      } else {
        high = mid
      }
    }
    const start = Math.max(0, low - overscan)

    // Advance until offset passes `bottom`
    let end = low
    while (end < len && offsets[end] < bottom) {
      end += 1
    }
    end = Math.min(len, Math.max(end + overscan, start + minVisibleCount))

    return { start, end }
  })

  const startIndex = computed(() => range.value.start)
  const endIndex = computed(() => range.value.end)

  const paddingTop = computed(() => {
    if (!isVirtualized.value || startIndex.value <= 0) return 0
    return layoutMetrics.value.offsets[startIndex.value] ?? 0
  })

  const paddingBottom = computed(() => {
    const len = options.items.value.length
    if (!isVirtualized.value || endIndex.value >= len) return 0
    const { offsets, totalHeight } = layoutMetrics.value
    const tailStart = offsets[endIndex.value] ?? totalHeight
    return Math.max(0, totalHeight - tailStart)
  })

  const totalHeight = computed(() => layoutMetrics.value.totalHeight)

  const visibleEntries = computed<VirtualListEntry[]>(() => {
    const list = options.items.value
    const headers = sectionHeaders.value
    const { start, end } = range.value
    const entries: VirtualListEntry[] = []
    for (let i = start; i < end; i += 1) {
      const item = list[i]
      if (!item) continue
      entries.push({
        item,
        index: i,
        key: item.id || i,
        sectionHeader: headers[i] ?? null
      })
    }
    return entries
  })

  function readScrollMetrics(el: HTMLElement): void {
    scrollTop.value = el.scrollTop
    if (el.clientHeight > 0) {
      viewportHeight.value = el.clientHeight
    }
  }

  function handleScroll(): void {
    if (scrollRafId) return
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = 0
      const el = boundScrollEl.value
      if (el) readScrollMetrics(el)
    })
  }

  function detachScrollElement(): void {
    if (scrollRafId) {
      cancelAnimationFrame(scrollRafId)
      scrollRafId = 0
    }
    if (boundScrollEl.value) {
      boundScrollEl.value.removeEventListener('scroll', handleScroll)
      boundScrollEl.value = null
    }
    resizeObserver?.disconnect()
    resizeObserver = null
  }

  function syncScrollElement(): void {
    const nextEl = options.getScrollElement() ?? null
    if (nextEl === boundScrollEl.value) {
      if (nextEl) readScrollMetrics(nextEl)
      return
    }
    detachScrollElement()
    if (!nextEl) return

    boundScrollEl.value = nextEl
    readScrollMetrics(nextEl)
    nextEl.addEventListener('scroll', handleScroll, { passive: true })

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (boundScrollEl.value) {
          readScrollMetrics(boundScrollEl.value)
        }
      })
      resizeObserver.observe(nextEl)
    }
  }

  function getItemOffset(index: number): number {
    const { offsets } = layoutMetrics.value
    if (index < 0 || index >= offsets.length) return 0
    return offsets[index] ?? 0
  }

  function getItemHeight(index: number): number {
    const { heights } = layoutMetrics.value
    if (index < 0 || index >= heights.length) return rowHeight
    return heights[index] ?? rowHeight
  }

  watch(
    () => options.items.value,
    () => {
      const el = boundScrollEl.value
      if (el) readScrollMetrics(el)
    },
    { flush: 'post' }
  )

  onBeforeUnmount(detachScrollElement)

  return {
    visibleEntries,
    sectionHeaders,
    paddingTop,
    paddingBottom,
    totalHeight,
    startIndex,
    endIndex,
    isVirtualized,
    getItemOffset,
    getItemHeight,
    syncScrollElement
  }
}
