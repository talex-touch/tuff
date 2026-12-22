import { hasWindow } from '@talex-touch/utils/env'
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { triggerHapticImpact, triggerHapticSelection } from '@/platform/native-bridge'

export interface MobileGestureOptions {
  target: Ref<HTMLElement | null>
  edgeThresholdPx?: number
  swipeDistancePx?: number
  pullRefreshDistancePx?: number
  hapticsEnabled?: () => boolean
  onEdgeSwipeRight?: () => void
  onPullRefresh?: () => Promise<void> | void
}

function isInsideHorizontalScroller(node: EventTarget | null): boolean {
  let curr = node instanceof HTMLElement ? node : null
  while (curr) {
    const style = hasWindow() ? window.getComputedStyle(curr) : null
    if (
      curr.dataset.noEdgeSwipe === 'true'
      || (style && (style.overflowX === 'auto' || style.overflowX === 'scroll') && curr.scrollWidth > curr.clientWidth + 4)
    ) {
      return true
    }
    curr = curr.parentElement
  }
  return false
}

/**
 * Native-feeling touch gestures for Tuff Mobile (L095):
 * - Left-edge swipe right opens `SessionsDrawer` without colliding with horizontally scrolling code/diff blocks.
 * - Pull-to-refresh at scroll top triggers foreground incremental sync with haptic detent feedback.
 */
export function useMobileGestures(options: MobileGestureOptions) {
  const pullProgress = ref(0)
  const refreshing = ref(false)

  const edgePx = options.edgeThresholdPx ?? 28
  const swipePx = options.swipeDistancePx ?? 64
  const pullPx = options.pullRefreshDistancePx ?? 72

  let startX = 0
  let startY = 0
  let edgeTracking = false
  let pullTracking = false
  let detentFired = false

  function onTouchStart(event: TouchEvent): void {
    const touch = event.touches[0]
    if (!touch)
      return
    startX = touch.clientX
    startY = touch.clientY
    detentFired = false
    edgeTracking = startX <= edgePx && !isInsideHorizontalScroller(event.target)
    const el = options.target.value
    pullTracking = Boolean(options.onPullRefresh && el && el.scrollTop <= 0 && !refreshing.value)
  }

  function onTouchMove(event: TouchEvent): void {
    const touch = event.touches[0]
    if (!touch)
      return
    const dx = touch.clientX - startX
    const dy = touch.clientY - startY

    if (edgeTracking && dx >= swipePx && Math.abs(dy) < dx * 0.65) {
      edgeTracking = false
      void triggerHapticSelection(options.hapticsEnabled?.() ?? true)
      options.onEdgeSwipeRight?.()
      return
    }

    if (pullTracking && dy > 10 && Math.abs(dx) < dy * 0.6) {
      const ratio = Math.min(1, dy / pullPx)
      pullProgress.value = ratio
      if (ratio >= 1 && !detentFired) {
        detentFired = true
        void triggerHapticImpact('light', options.hapticsEnabled?.() ?? true)
      }
    }
  }

  function onTouchEnd(): void {
    if (pullTracking && pullProgress.value >= 1 && options.onPullRefresh && !refreshing.value) {
      refreshing.value = true
      void Promise.resolve(options.onPullRefresh()).finally(() => {
        refreshing.value = false
        pullProgress.value = 0
      })
    }
    else {
      pullProgress.value = 0
    }
    edgeTracking = false
    pullTracking = false
  }

  onMounted(() => {
    const el = options.target.value
    if (!el)
      return
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })
    el.addEventListener('touchend', onTouchEnd, { passive: true })
    el.addEventListener('touchcancel', onTouchEnd, { passive: true })
  })

  onBeforeUnmount(() => {
    const el = options.target.value
    if (!el)
      return
    el.removeEventListener('touchstart', onTouchStart)
    el.removeEventListener('touchmove', onTouchMove)
    el.removeEventListener('touchend', onTouchEnd)
    el.removeEventListener('touchcancel', onTouchEnd)
  })

  return {
    pullProgress,
    refreshing,
  }
}
