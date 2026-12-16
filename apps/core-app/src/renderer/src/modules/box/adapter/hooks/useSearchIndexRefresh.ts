import type { IProviderActivate } from '@talex-touch/utils'
import type { ITuffTransport } from '@talex-touch/utils/transport/types'
import type { Ref } from 'vue'
import { hasDocument, hasWindow } from '@talex-touch/utils/env'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { isDivisionBoxMode } from '~/modules/hooks/core-box'
import { subscribeRendererActivity } from '~/modules/telemetry/renderer-activity'
import { devLog } from '~/utils/dev-log'

export interface SearchIndexRefreshController {
  start: () => void
  stop: () => void
  reset: () => void
}

const INDEX_COMMIT_REFRESH_STEPS_MS = [500, 2_000, 5_000] as const
const INDEX_COMMIT_BULK_STEP = 1
const INDEX_COMMIT_QUIET_MS = 5_000

export function createSearchIndexRefreshController(options: {
  transport: Pick<ITuffTransport, 'stream'>
  searchVal: Ref<string>
  activeActivations: Ref<IProviderActivate[] | null>
  loading: Ref<boolean>
  hasInFlightQuery: () => boolean
  hasPluginFeatureActivation: (activations: IProviderActivate[] | null) => boolean
  triggerRefresh: () => Promise<void>
}): SearchIndexRefreshController {
  let indexCommitRefreshTimer: ReturnType<typeof setTimeout> | null = null
  let indexCommitRefreshPending = false
  let indexCommitRefreshForRecommendations = false
  let indexCommitRefreshStep = 0
  let lastIndexCommitAt: number | null = null
  let coreBoxWindowVisible = true
  let indexCommitStreamDisposed = false
  let indexCommitStreamGeneration = 0
  let indexCommitStreamStartPending = false
  let indexCommitStreamController: { cancel: () => void } | null = null
  let indexCommitStreamRetryTimer: ReturnType<typeof setTimeout> | null = null

  function shouldRefreshForIndexCommit(recommendationsInvalidated: boolean): boolean {
    if (isDivisionBoxMode() || !hasWindow()) return false
    if (options.hasPluginFeatureActivation(options.activeActivations.value)) return false
    return options.searchVal.value.trim() ? true : recommendationsInvalidated
  }

  function isCoreBoxHidden(): boolean {
    return !coreBoxWindowVisible || (hasDocument() && document.hidden)
  }

  function noteIndexCommit(bulk: boolean): void {
    const now = performance.now()
    if (lastIndexCommitAt === null || now - lastIndexCommitAt >= INDEX_COMMIT_QUIET_MS) {
      indexCommitRefreshStep = 0
    }
    lastIndexCommitAt = now
    if (bulk) indexCommitRefreshStep = Math.max(indexCommitRefreshStep, INDEX_COMMIT_BULK_STEP)
  }

  function clearIndexCommitRefreshTimer(): void {
    if (!indexCommitRefreshTimer) return
    clearTimeout(indexCommitRefreshTimer)
    indexCommitRefreshTimer = null
  }

  function armIndexCommitRefresh(delayMs: number): void {
    if (indexCommitRefreshTimer || isCoreBoxHidden()) return
    indexCommitRefreshTimer = setTimeout(() => {
      indexCommitRefreshTimer = null
      void runIndexCommitRefresh()
    }, delayMs)
  }

  function scheduleIndexCommitRefresh(commit: {
    recommendationsInvalidated: boolean
    bulk: boolean
  }): void {
    noteIndexCommit(commit.bulk)
    if (!shouldRefreshForIndexCommit(commit.recommendationsInvalidated)) return
    indexCommitRefreshPending = true
    indexCommitRefreshForRecommendations ||= commit.recommendationsInvalidated
    armIndexCommitRefresh(INDEX_COMMIT_REFRESH_STEPS_MS[indexCommitRefreshStep])
  }

  function reset(): void {
    indexCommitRefreshStep = 0
    indexCommitRefreshPending = false
    indexCommitRefreshForRecommendations = false
    clearIndexCommitRefreshTimer()
  }

  async function runIndexCommitRefresh(): Promise<void> {
    if (!indexCommitRefreshPending) return
    if (!shouldRefreshForIndexCommit(indexCommitRefreshForRecommendations)) {
      indexCommitRefreshPending = false
      indexCommitRefreshForRecommendations = false
      return
    }
    if (isCoreBoxHidden()) return
    if (options.loading.value || options.hasInFlightQuery()) {
      armIndexCommitRefresh(INDEX_COMMIT_REFRESH_STEPS_MS[0])
      return
    }

    indexCommitRefreshPending = false
    indexCommitRefreshForRecommendations = false
    indexCommitRefreshStep = Math.min(
      indexCommitRefreshStep + 1,
      INDEX_COMMIT_REFRESH_STEPS_MS.length - 1
    )
    await options.triggerRefresh()
    if (indexCommitRefreshPending) {
      armIndexCommitRefresh(INDEX_COMMIT_REFRESH_STEPS_MS[indexCommitRefreshStep])
    }
  }

  function scheduleIndexCommitStreamRetry(): void {
    if (
      indexCommitStreamDisposed ||
      indexCommitStreamStartPending ||
      indexCommitStreamController ||
      indexCommitStreamRetryTimer
    ) {
      return
    }
    indexCommitStreamRetryTimer = setTimeout(() => {
      indexCommitStreamRetryTimer = null
      start()
    }, 1_000)
  }

  function start(): void {
    if (
      isDivisionBoxMode() ||
      indexCommitStreamDisposed ||
      indexCommitStreamStartPending ||
      indexCommitStreamController
    ) {
      return
    }

    const generation = ++indexCommitStreamGeneration
    indexCommitStreamStartPending = true
    void options.transport
      .stream(CoreBoxEvents.search.indexCommitted, undefined, {
        onData: (payload: { recommendationsInvalidated?: boolean; bulk?: boolean } | undefined) => {
          if (generation === indexCommitStreamGeneration && !indexCommitStreamDisposed) {
            scheduleIndexCommitRefresh({
              recommendationsInvalidated: payload?.recommendationsInvalidated === true,
              bulk: payload?.bulk === true
            })
          }
        },
        onError: (error: unknown) => {
          if (generation !== indexCommitStreamGeneration || indexCommitStreamDisposed) {
            return
          }
          devLog('Search index commit stream failed:', error)
          indexCommitStreamGeneration++
          indexCommitStreamStartPending = false
          const controller = indexCommitStreamController
          indexCommitStreamController = null
          controller?.cancel()
          scheduleIndexCommitStreamRetry()
        }
      })
      .then((controller) => {
        if (indexCommitStreamDisposed || generation !== indexCommitStreamGeneration) {
          controller.cancel()
          return
        }
        indexCommitStreamStartPending = false
        indexCommitStreamController = controller
      })
      .catch((error) => {
        if (indexCommitStreamDisposed || generation !== indexCommitStreamGeneration) {
          return
        }
        indexCommitStreamStartPending = false
        devLog('Failed to start search index commit stream:', error)
        scheduleIndexCommitStreamRetry()
      })
  }

  const unsubscribeRendererActivity = subscribeRendererActivity((visible) => {
    if (visible === coreBoxWindowVisible) return
    coreBoxWindowVisible = visible
    if (!visible) {
      clearIndexCommitRefreshTimer()
      return
    }
    indexCommitRefreshStep = 0
    if (indexCommitRefreshPending) armIndexCommitRefresh(INDEX_COMMIT_REFRESH_STEPS_MS[0])
  })

  function stop(): void {
    indexCommitStreamDisposed = true
    indexCommitStreamGeneration++
    indexCommitStreamStartPending = false
    indexCommitStreamController?.cancel()
    indexCommitStreamController = null
    reset()
    unsubscribeRendererActivity()
    if (indexCommitStreamRetryTimer) {
      clearTimeout(indexCommitStreamRetryTimer)
      indexCommitStreamRetryTimer = null
    }
  }

  return { start, stop, reset }
}
