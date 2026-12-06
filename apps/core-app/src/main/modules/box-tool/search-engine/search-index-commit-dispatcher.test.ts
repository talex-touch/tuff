import type { StreamContext } from '@talex-touch/utils/transport/main'
import type { CoreBoxSearchIndexCommitPayload } from '@talex-touch/utils/transport/events/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { INDEX_COMMIT_NOTIFY_WINDOW_MS } from './search-index-commit-coalescer'
import {
  FILE_COMMIT_INVALIDATION_INTERVAL_MS,
  FRESH_FILE_COMMIT_INVALIDATION_INTERVAL_MS,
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

  it('invalidates fresh recommendable file commits immediately inside an open 60s window and paces bursts at 3s', async () => {
    vi.useFakeTimers()
    const invalidateRecommendations = vi.fn(() => true)
    const dispatcher = new SearchIndexCommitDispatcher({
      appSourceId: 'app-provider',
      fileRecommendationSourceIds: new Set(['file-provider', 'file-index']),
      isBulkIndexing: () => false,
      getRevision: () => 99,
      invalidateRecommendations,
      onWarn: vi.fn()
    })

    const { context, emit } = createMockStreamContext()
    dispatcher.registerStream(context)

    // Open the 60s generic file throttle window.
    dispatcher.handleCommit({
      revision: 1,
      providerIds: ['file-provider'],
      sourceGenerations: { 'file-provider': 1 },
      committedAt: 100
    })
    expect(invalidateRecommendations).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)

    // First fresh screenshot inside the open 60s window invalidates immediately.
    dispatcher.handleCommit(
      {
        revision: 2,
        providerIds: ['file-provider'],
        sourceGenerations: { 'file-provider': 2 },
        committedAt: 1_100
      },
      { freshRecommendableFile: true }
    )
    expect(invalidateRecommendations).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(INDEX_COMMIT_NOTIFY_WINDOW_MS)
    expect(emit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        revision: 2,
        recommendationsInvalidated: true
      })
    )

    // Second fresh screenshot 10s later (still inside 60s window, past 3s fresh window) also invalidates immediately.
    await vi.advanceTimersByTimeAsync(10_000)
    dispatcher.handleCommit(
      {
        revision: 3,
        providerIds: ['file-provider'],
        sourceGenerations: { 'file-provider': 3 },
        committedAt: 11_100
      },
      { freshRecommendableFile: true }
    )
    expect(invalidateRecommendations).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(INDEX_COMMIT_NOTIFY_WINDOW_MS)
    expect(emit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        revision: 3,
        recommendationsInvalidated: true
      })
    )

    // Wait past the 3s window, then send a burst of 50 fresh commits: 1 leading + 1 trailing at 3s.
    await vi.advanceTimersByTimeAsync(FRESH_FILE_COMMIT_INVALIDATION_INTERVAL_MS)
    for (let i = 0; i < 50; i += 1) {
      dispatcher.handleCommit(
        {
          revision: 10 + i,
          providerIds: ['file-provider'],
          sourceGenerations: { 'file-provider': 10 + i },
          committedAt: 20_000 + i
        },
        { freshRecommendableFile: true }
      )
    }
    expect(invalidateRecommendations).toHaveBeenCalledTimes(4)

    await vi.advanceTimersByTimeAsync(FRESH_FILE_COMMIT_INVALIDATION_INTERVAL_MS - 1)
    expect(invalidateRecommendations).toHaveBeenCalledTimes(4)

    await vi.advanceTimersByTimeAsync(1)
    expect(invalidateRecommendations).toHaveBeenCalledTimes(5)

    dispatcher.dispose()
  })

  it('treats empty-provider commits as revision-only without invalidating or burning throttle windows', async () => {
    vi.useFakeTimers()
    const invalidateRecommendations = vi.fn(() => true)
    const dispatcher = new SearchIndexCommitDispatcher({
      appSourceId: 'app-provider',
      fileRecommendationSourceIds: new Set(['file-provider']),
      isBulkIndexing: () => false,
      getRevision: () => 7,
      invalidateRecommendations,
      onWarn: vi.fn()
    })

    const { context, emit } = createMockStreamContext()
    dispatcher.registerStream(context)

    dispatcher.handleCommit({
      revision: 7,
      providerIds: [],
      sourceGenerations: {},
      committedAt: 100
    })
    expect(invalidateRecommendations).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(INDEX_COMMIT_NOTIFY_WINDOW_MS)
    expect(emit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        revision: 7,
        providerIds: [],
        recommendationsInvalidated: false
      })
    )

    // Generic file throttle was not burned by the empty-provider commit.
    dispatcher.handleCommit({
      revision: 8,
      providerIds: ['file-provider'],
      sourceGenerations: { 'file-provider': 1 },
      committedAt: 200
    })
    expect(invalidateRecommendations).toHaveBeenCalledTimes(1)

    dispatcher.dispose()
  })

  it('disposes a held fresh-file trailing timer without leaking timers', async () => {
    vi.useFakeTimers()
    const invalidateRecommendations = vi.fn(() => true)
    const dispatcher = new SearchIndexCommitDispatcher({
      appSourceId: 'app-provider',
      fileRecommendationSourceIds: new Set(['file-provider']),
      isBulkIndexing: () => false,
      getRevision: () => 20,
      invalidateRecommendations,
      onWarn: vi.fn()
    })

    dispatcher.handleCommit(
      {
        revision: 1,
        providerIds: ['file-provider'],
        sourceGenerations: { 'file-provider': 1 },
        committedAt: 100
      },
      { freshRecommendableFile: true }
    )
    dispatcher.handleCommit(
      {
        revision: 2,
        providerIds: ['file-provider'],
        sourceGenerations: { 'file-provider': 2 },
        committedAt: 101
      },
      { freshRecommendableFile: true }
    )
    expect(invalidateRecommendations).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    dispatcher.dispose()
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(2 * FRESH_FILE_COMMIT_INVALIDATION_INTERVAL_MS)
    expect(invalidateRecommendations).toHaveBeenCalledTimes(1)
  })
})
