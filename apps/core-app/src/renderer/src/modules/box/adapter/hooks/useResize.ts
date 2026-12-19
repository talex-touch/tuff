import type { IProviderActivate, TuffItem } from '@talex-touch/utils'
import type { CoreBoxLayoutUpdateRequest } from '@talex-touch/utils/transport/events/types'
import type { ComputedRef, Ref } from 'vue'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { onBeforeUnmount, onMounted, watch } from 'vue'
import { appSetting } from '~/modules/storage/app-storage'
import { devLog } from '~/utils/dev-log'

interface UseResizeOptions {
  results: ComputedRef<TuffItem[]>
  activeActivations: Ref<IProviderActivate[] | null>
  loading: Ref<boolean>
  recommendationPending?: Ref<boolean>
  hasPreview?: Ref<boolean> | ComputedRef<boolean>
  hasDeclarativeOverlay?: Ref<boolean> | ComputedRef<boolean>
  widgetRowHeight?: Ref<number> | ComputedRef<number>
  hasWidgetFooter?: Ref<boolean> | ComputedRef<boolean>
  minWindowHeight?: Ref<number> | ComputedRef<number>
}

const SCROLLBAR_WIDTH_ESTIMATE = 12
const HEIGHT_MEASUREMENT_PENDING = -1
const HEIGHT_SAFETY_PADDING = 10
const HEADER_HEIGHT = 56
const FOOTER_HEIGHT = 44
const MIN_HEIGHT = 56
const MAX_HEIGHT = 600
const RESULT_LAYOUT_SETTLE_MS = 180
const MIN_MEASURABLE_CONTENT_HEIGHT = 1

const shouldLog = () => appSetting.searchEngine?.logsEnabled || appSetting.diagnostics?.verboseLogs

const logResizeDebug = (...args: unknown[]) => {
  if (!shouldLog()) return
  devLog('[CoreBoxResize]', ...args)
}

function clampHeight(height: number): number {
  return Math.max(MIN_HEIGHT, Math.min(height, MAX_HEIGHT))
}

function getHeaderHeight(): number {
  const header = document.querySelector('.CoreBox') as HTMLElement | null
  if (!header) return HEADER_HEIGHT
  const rect = header.getBoundingClientRect()
  if (!Number.isFinite(rect.height) || rect.height <= 0) return HEADER_HEIGHT
  return rect.height
}

function toPx(value: string | null | undefined): number {
  if (!value) return 0
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function measureResultContentHeight(resultContent: HTMLElement): number {
  const containerStyle = getComputedStyle(resultContent)
  const paddingTop = toPx(containerStyle.paddingTop)
  const paddingBottom = toPx(containerStyle.paddingBottom)
  const contentTop = resultContent.getBoundingClientRect().top

  let visualBottom = 0
  let measuredChildren = 0
  const children = Array.from(resultContent.children) as HTMLElement[]
  for (const child of children) {
    const childRect = child.getBoundingClientRect()
    if (!Number.isFinite(childRect.height) || childRect.height <= 0) continue

    const childStyle = getComputedStyle(child)
    const marginBottom = toPx(childStyle.marginBottom)
    const rectBottom = childRect.bottom - contentTop
    const offsetBottom = child.offsetTop + child.offsetHeight
    const childBottom = Math.max(rectBottom, offsetBottom) + marginBottom
    if (childBottom > visualBottom) {
      visualBottom = childBottom
    }
    measuredChildren += 1
  }

  if (measuredChildren === 0 || visualBottom <= MIN_MEASURABLE_CONTENT_HEIGHT) {
    return 0
  }

  // Do not use scrollHeight here: TxScroll stretches content to the current viewport height,
  // and feeding that value back into BrowserWindow height creates a resize feedback loop.
  return Math.ceil(Math.max(visualBottom + paddingBottom, paddingTop + paddingBottom))
}

function normalizeWidgetRowHeight(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0
  return Math.ceil(value)
}

function calculateDesiredHeight(
  resultCount: number,
  isPreviewActive = false,
  widgetRowHeight = 0,
  hasWidgetFooter = false
): number {
  const headerHeight = getHeaderHeight()
  const safeWidgetRowHeight = normalizeWidgetRowHeight(widgetRowHeight)
  if (resultCount === 0) {
    if (safeWidgetRowHeight > 0) {
      const footerReserve = hasWidgetFooter ? FOOTER_HEIGHT : 0
      return clampHeight(headerHeight + safeWidgetRowHeight + footerReserve + HEIGHT_SAFETY_PADDING)
    }
    return clampHeight(headerHeight)
  }
  if (isPreviewActive) return MAX_HEIGHT
  const scrollRoot = document.querySelector('.CoreBoxRes-Main .scroll-area')
  if (!scrollRoot) {
    logResizeDebug('calculateDesiredHeight:scrollRootMissing', {
      resultCount,
      headerHeight
    })
    return HEIGHT_MEASUREMENT_PENDING
  }

  // Prefer measuring real result content first.
  // TxScroll content uses `min-height: 100%`, so measuring wrapper/content directly
  // can lock the next height to current viewport height and prevent shrinking.
  const resultContent = scrollRoot.querySelector('.CoreBoxRes-ScrollContent') as HTMLElement | null
  if (resultContent) {
    const contentHeight = measureResultContentHeight(resultContent)
    if (Number.isFinite(contentHeight) && contentHeight > 0) {
      return clampHeight(contentHeight + safeWidgetRowHeight + headerHeight + HEIGHT_SAFETY_PADDING)
    }
    return HEIGHT_MEASUREMENT_PENDING
  }

  const nativeWrap = scrollRoot.querySelector(
    '.native-scroll-wrapper, .tx-scroll__native'
  ) as HTMLElement | null
  const txWrapper = scrollRoot.querySelector('.tx-scroll__wrapper') as HTMLElement | null
  const txContent = scrollRoot.querySelector('.tx-scroll__content') as HTMLElement | null
  const wrap = nativeWrap ?? txWrapper ?? txContent
  if (!wrap) {
    logResizeDebug('calculateDesiredHeight:wrapMissing', { resultCount, headerHeight })
    return HEIGHT_MEASUREMENT_PENDING
  }

  const scrollHeight = txContent?.scrollHeight ?? wrap.scrollHeight
  const clientHeight = wrap.clientHeight
  const extraBuffer = scrollHeight > clientHeight ? SCROLLBAR_WIDTH_ESTIMATE : 0

  return clampHeight(
    scrollHeight + safeWidgetRowHeight + headerHeight + extraBuffer + HEIGHT_SAFETY_PADDING
  )
}

function hasForceMaxActivation(activations: IProviderActivate[] | null | undefined): boolean {
  if (!activations || activations.length === 0) return false
  return activations.some((activation) => activation.forceMax === true)
}

export function useResize(options: UseResizeOptions): void {
  const {
    results,
    activeActivations,
    loading,
    recommendationPending,
    hasPreview,
    hasDeclarativeOverlay,
    widgetRowHeight,
    hasWidgetFooter,
    minWindowHeight
  } = options
  const transport = useTuffTransport()

  let lastPayload: CoreBoxLayoutUpdateRequest | null = null
  let lastSentAt = 0
  let rafId = 0
  let pendingSource: string | null = null
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  let throttleTimer: ReturnType<typeof setTimeout> | null = null
  let resultContentObserver: ResizeObserver | null = null
  let observedResultContent: HTMLElement | null = null

  function sendLayoutUpdate(source: string, options: { force?: boolean } = {}): void {
    const activationCount = activeActivations.value?.length ?? 0
    const resultCount = results.value.length
    const isLoading = loading.value
    const recommendationEnabled = appSetting.recommendation?.enabled !== false
    const isRecommendationPending = recommendationEnabled
      ? (recommendationPending?.value ?? false)
      : false
    const isPreviewActive = Boolean(hasPreview?.value && resultCount > 0)
    const isDeclarativeOverlayActive = Boolean(hasDeclarativeOverlay?.value)
    const forceMax =
      hasForceMaxActivation(activeActivations.value) ||
      isPreviewActive ||
      isDeclarativeOverlayActive
    const currentWidgetRowHeight = normalizeWidgetRowHeight(widgetRowHeight?.value)
    const widgetFooterActive = Boolean(hasWidgetFooter?.value)
    const currentMinWindowHeight = normalizeWidgetRowHeight(minWindowHeight?.value)
    const measuredHeight = isDeclarativeOverlayActive
      ? MAX_HEIGHT
      : calculateDesiredHeight(
          resultCount,
          isPreviewActive,
          currentWidgetRowHeight,
          widgetFooterActive
        )
    // Results exist but the list DOM is transiently empty/unmeasurable (mid
    // transition or progressive mount). Hold the last committed height instead
    // of emitting a collapse, so the window never flickers down then back up.
    // forceMax ignores height on the main side, so always let those through.
    let height = isPreviewActive || isDeclarativeOverlayActive ? MAX_HEIGHT : measuredHeight
    if (measuredHeight < 0) {
      if (lastPayload) {
        height = lastPayload.height
      } else if (forceMax) {
        height = MIN_HEIGHT
      } else {
        return
      }
    }

    if (currentMinWindowHeight > 0) {
      height = clampHeight(Math.max(height, currentMinWindowHeight))
    }

    // A streaming search replaces the list layer by layer: the fast-layer snapshot is often
    // shorter than what the deferred layer adds a moment later. Shrinking on the snapshot and
    // growing back when the rest lands was the bounce on every pause while typing, so while
    // results are still arriving the window only grows. The first idle update after the stream
    // ends carries the true measurement and may shrink.
    if (
      isLoading &&
      lastPayload &&
      lastPayload.resultCount > 0 &&
      resultCount > 0 &&
      height < lastPayload.height
    ) {
      height = lastPayload.height
    }

    const payload: CoreBoxLayoutUpdateRequest = {
      height,
      resultCount,
      loading: isLoading,
      recommendationPending: isRecommendationPending,
      activationCount,
      forceMax,
      source,
      ...(currentWidgetRowHeight > 0 ? { widgetRowHeight: currentWidgetRowHeight } : {})
    }

    if (
      !options.force &&
      lastPayload &&
      Math.abs(lastPayload.height - payload.height) < 2 &&
      lastPayload.resultCount === payload.resultCount &&
      lastPayload.loading === payload.loading &&
      lastPayload.recommendationPending === payload.recommendationPending &&
      lastPayload.activationCount === payload.activationCount &&
      lastPayload.forceMax === payload.forceMax &&
      (lastPayload.widgetRowHeight ?? 0) === (payload.widgetRowHeight ?? 0)
    ) {
      return
    }

    lastPayload = payload
    transport.send(CoreBoxEvents.layout.update, payload).catch(() => {})
  }

  function scheduleLayoutUpdate(source: string): void {
    pendingSource = source
    if (rafId || throttleTimer) return

    const elapsed = performance.now() - lastSentAt
    const delay = lastSentAt > 0 ? Math.max(0, 80 - elapsed) : 0

    const run = () => {
      throttleTimer = null
      rafId = requestAnimationFrame(() => {
        rafId = 0
        sendLayoutUpdate(pendingSource ?? 'raf')
        lastSentAt = performance.now()
        pendingSource = null
      })
    }

    if (delay > 0) {
      throttleTimer = setTimeout(run, delay)
      return
    }

    run()
  }

  function scheduleSettledLayoutUpdate(source: string): void {
    if (settleTimer) {
      clearTimeout(settleTimer)
    }
    settleTimer = setTimeout(() => {
      settleTimer = null
      scheduleLayoutUpdate(source)
    }, RESULT_LAYOUT_SETTLE_MS)
  }

  function observeResultContent(): void {
    if (typeof ResizeObserver === 'undefined') return

    const resultContent = document.querySelector(
      '.CoreBoxRes-Main .CoreBoxRes-ScrollContent'
    ) as HTMLElement | null
    if (resultContent === observedResultContent) return

    resultContentObserver?.disconnect()
    resultContentObserver = null
    observedResultContent = resultContent

    if (!resultContent) return

    resultContentObserver = new ResizeObserver(() => {
      scheduleLayoutUpdate('content:resize')
      scheduleSettledLayoutUpdate('content:resize:settled')
    })
    resultContentObserver.observe(resultContent)
  }

  onBeforeUnmount(() => {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    if (settleTimer) {
      clearTimeout(settleTimer)
      settleTimer = null
    }
    if (throttleTimer) {
      clearTimeout(throttleTimer)
      throttleTimer = null
    }
    resultContentObserver?.disconnect()
    resultContentObserver = null
    observedResultContent = null

    window.removeEventListener('corebox:shown', handleCoreBoxShown)
    window.removeEventListener('corebox:layout-refresh', handleLayoutRefresh)
  })

  onMounted(() => {
    setTimeout(() => {
      observeResultContent()
      scheduleLayoutUpdate('mounted')
    }, 100)

    window.addEventListener('corebox:shown', handleCoreBoxShown)
    window.addEventListener('corebox:layout-refresh', handleLayoutRefresh)
  })

  function handleCoreBoxShown(): void {
    observeResultContent()
    sendLayoutUpdate('shown', { force: true })
  }

  function handleLayoutRefresh(): void {
    observeResultContent()
    scheduleLayoutUpdate('manual')
  }

  watch(
    () => results.value,
    (newResults, oldResults) => {
      if (newResults === oldResults) return
      observeResultContent()
      scheduleLayoutUpdate('results')
      scheduleSettledLayoutUpdate('results:settled')
    },
    { flush: 'post' }
  )

  watch(
    () => loading.value,
    (isLoading) => {
      scheduleLayoutUpdate(isLoading ? 'loading:start' : 'loading:end')
    }
  )

  watch(
    () => activeActivations.value,
    (activations) => {
      scheduleLayoutUpdate(activations?.length ? 'activation:on' : 'activation:off')
    }
  )

  if (recommendationPending) {
    watch(
      () => recommendationPending.value,
      () => {
        scheduleLayoutUpdate('recommendation:pending')
      }
    )
  }

  if (hasPreview) {
    watch(
      () => hasPreview.value,
      (previewActive) => {
        scheduleLayoutUpdate(previewActive ? 'preview:on' : 'preview:off')
      }
    )
  }

  if (hasDeclarativeOverlay) {
    watch(
      () => hasDeclarativeOverlay.value,
      (overlayActive) => {
        scheduleLayoutUpdate(overlayActive ? 'declarative-overlay:on' : 'declarative-overlay:off')
      }
    )
  }

  if (widgetRowHeight) {
    watch(
      () => widgetRowHeight.value,
      (heightValue) => {
        scheduleLayoutUpdate(heightValue > 0 ? 'widget-row:on' : 'widget-row:off')
      }
    )
  }

  if (hasWidgetFooter) {
    watch(
      () => hasWidgetFooter.value,
      (visible) => {
        scheduleLayoutUpdate(visible ? 'widget-footer:on' : 'widget-footer:off')
      }
    )
  }

  if (minWindowHeight) {
    watch(
      () => minWindowHeight.value,
      (nextHeight) => {
        scheduleLayoutUpdate(nextHeight > 0 ? 'widget-meta:on' : 'widget-meta:off')
      }
    )
  }
}
