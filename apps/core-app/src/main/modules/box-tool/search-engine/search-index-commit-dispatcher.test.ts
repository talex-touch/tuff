import type { StreamContext } from '@talex-touch/utils/transport/main'
import type { CoreBoxSearchIndexCommitPayload } from '@talex-touch/utils/transport/events/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { INDEX_COMMIT_NOTIFY_WINDOW_MS } from './search-index-commit-coalescer'
import {
  FILE_COMMIT_INVALIDATION_INTERVAL_MS,
  SearchIndexCommitDispatcher
} from './search-index-commit-dispatcher'

function createMockStreamContext(): {
  context: StreamContext<CoreBoxSearchIndexCommitPayload>
  abort: AbortController
  emit: ReturnType<typeof vi.fn>
  end: ReturnType<typeof vi.fn>
} {
  const abort = new AbortController()
  const emit = vi.fn()
  const end = vi.fn()
  const context = {
    emit,
    end,
    error: vi.fn(),
    isCancelled: () => abort.signal.aborted,
    signal: abort.signal
  } as unknown as StreamContext<CoreBoxSearchIndexCommitPayload>
  return { context, abort, emit, end }
}

describe('search-index-commit-dispatcher', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('invalidates recommendations immediately on app commits and throttles file commits with a trailing refresh', async () => {
    vi.useFakeTimers()
    const invalidateRecommendations = vi.fn(() => true)
    const dispatcher = new SearchIndexCommitDispatcher({
      appSourceId: 'app-provider',
      fileRecommendationSourceIds: new Set(['file-provider', 'file-index']),
      isBulkIndexing: () => false,
      getRevision: () => 42,
      invalidateRecommendations,
      onWarn: vi.fn()
    })

    const { context, emit } = createMockStreamContext()
    dispatcher.registerStream(context)

    dispatcher.handleCommit({
      revision: 10,
      providerIds: ['file-provider'],
      sourceGenerations: { 'file-provider': 1 },
      committedAt: 100
    })
    dispatcher.handleCommit({
      revision: 11,
      providerIds: ['file-provider'],
      sourceGenerations: { 'file-provider': 2 },
      committedAt: 105
    })

    expect(invalidateRecommendations).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(INDEX_COMMIT_NOTIFY_WINDOW_MS)
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        revision: 11,
        recommendationsInvalidated: true
      })
    )

    // Trailing file-commit invalidation fires once the throttle window closes.
    await vi.advanceTimersByTimeAsync(FILE_COMMIT_INVALIDATION_INTERVAL_MS)
    expect(invalidateRecommendations).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(INDEX_COMMIT_NOTIFY_WINDOW_MS)
    expect(emit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        revision: 42,
        recommendationsInvalidated: true
      })
    )

    dispatcher.dispose()
  })

  it('skips emitting presentation refresh when recommendation engine is unavailable', async () => {
    vi.useFakeTimers()
    const dispatcher = new SearchIndexCommitDispatcher({
      appSourceId: 'app-provider',
      fileRecommendationSourceIds: new Set(['file-provider']),
      isBulkIndexing: () => false,
      getRevision: () => 5,
      invalidateRecommendations: () => false,
      onWarn: vi.fn()
    })
    const { context, emit, end } = createMockStreamContext()
    dispatcher.registerStream(context)

    dispatcher.refreshRecommendationGrid()
    await vi.advanceTimersByTimeAsync(INDEX_COMMIT_NOTIFY_WINDOW_MS)
    expect(emit).not.toHaveBeenCalled()

    dispatcher.disposeStreams()
    expect(end).toHaveBeenCalledTimes(1)
  })
})
