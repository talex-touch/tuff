import type { StreamContext } from '@talex-touch/utils/transport/main'
import type { CoreBoxSearchIndexCommitPayload } from '@talex-touch/utils/transport/events/types'
import { LeadingTrailingThrottle } from './leading-trailing-throttle'
import { SearchIndexCommitCoalescer } from './search-index-commit-coalescer'
import type { SearchIndexCommitOptions } from './search-index-commit-hub'

/** How often a stream of generic file commits may drop the recommendation ranking cache. */
export const FILE_COMMIT_INVALIDATION_INTERVAL_MS = 60_000
/** Short burst-guard window for verified fresh recommendable file creations (e.g. screenshots). */
export const FRESH_FILE_COMMIT_INVALIDATION_INTERVAL_MS = 3_000

export interface SearchIndexCommitDispatcherDeps {
  appSourceId: string
  fileRecommendationSourceIds: ReadonlySet<string>
  fileCommitInvalidationIntervalMs?: number
  freshFileCommitInvalidationIntervalMs?: number
  isBulkIndexing: () => boolean
  getRevision: () => number
  invalidateRecommendations: () => boolean
  onWarn: (message: string, error: unknown) => void
}

/**
 * Coordinates open CoreBox index-commit notification streams, per-stream coalescing windows,
 * and throttled recommendation-grid invalidations triggered by index commits or icon hydration.
 */
export class SearchIndexCommitDispatcher {
  private readonly streams = new Map<
    StreamContext<CoreBoxSearchIndexCommitPayload>,
    SearchIndexCommitCoalescer
  >()
  private readonly fileCommitInvalidation: LeadingTrailingThrottle
  private readonly freshFileCommitInvalidation: LeadingTrailingThrottle

  constructor(private readonly deps: SearchIndexCommitDispatcherDeps) {
    this.fileCommitInvalidation = new LeadingTrailingThrottle({
      intervalMs: deps.fileCommitInvalidationIntervalMs ?? FILE_COMMIT_INVALIDATION_INTERVAL_MS,
      onTrailing: () => {
        this.refreshRecommendationGrid()
      },
      onError: (error) => {
        this.deps.onWarn('Trailing recommendation invalidation failed', error)
      }
    })
    this.freshFileCommitInvalidation = new LeadingTrailingThrottle({
      intervalMs:
        deps.freshFileCommitInvalidationIntervalMs ?? FRESH_FILE_COMMIT_INVALIDATION_INTERVAL_MS,
      onTrailing: () => {
        this.refreshRecommendationGrid()
      },
      onError: (error) => {
        this.deps.onWarn('Trailing fresh-file recommendation invalidation failed', error)
      }
    })
  }

  public registerStream(context: StreamContext<CoreBoxSearchIndexCommitPayload>): void {
    if (context.signal.aborted) return
    // Notifications are paced per stream, never the commits themselves: the hub revision still
    // moves on every commit, so cache correctness does not wait for the window.
    const coalescer = new SearchIndexCommitCoalescer({
      emit: (payload) => {
        if (context.isCancelled()) {
          this.releaseStream(context)
          return
        }
        context.emit(payload)
      },
      isBulkIndexing: () => this.deps.isBulkIndexing(),
      onEmitError: (error) => {
        this.deps.onWarn('Index commit notification failed', error)
      }
    })
    this.streams.set(context, coalescer)
    context.signal.addEventListener(
      'abort',
      () => {
        this.releaseStream(context)
      },
      { once: true }
    )
  }

  public releaseStream(context: StreamContext<CoreBoxSearchIndexCommitPayload>): void {
    this.streams.get(context)?.dispose()
    this.streams.delete(context)
  }

  /** Drops the ranking cache and tells open CoreBox streams to re-read the empty-query grid. */
  public refreshRecommendationGrid(): void {
    if (!this.deps.invalidateRecommendations()) return

    this.emit({
      revision: this.deps.getRevision(),
      providerIds: [],
      sourceGenerations: {},
      committedAt: Date.now(),
      recommendationsInvalidated: true
    })
  }

  public emit(payload: CoreBoxSearchIndexCommitPayload): void {
    for (const [context, coalescer] of this.streams) {
      if (context.isCancelled()) {
        this.releaseStream(context)
        continue
      }
      coalescer.push(payload)
    }
  }

  /**
   * Routes a search-index commit into recommendation invalidation and open renderer streams.
   * Search cache entries are intentionally NOT cleared here (#346 / #1729): lookups reject stale
   * revisions explicitly so cache telemetry can classify `revision-mismatch` accurately.
   */
  public handleCommit(
    payload: CoreBoxSearchIndexCommitPayload,
    options?: SearchIndexCommitOptions
  ): void {
    const recommendationsInvalidated = payload.providerIds.includes(this.deps.appSourceId)
      ? true
      : this.shouldInvalidateForFileCommit(payload, options)
    if (recommendationsInvalidated) {
      this.deps.invalidateRecommendations()
    }

    const enrichedPayload: CoreBoxSearchIndexCommitPayload = {
      ...payload,
      recommendationsInvalidated
    }
    this.emit(enrichedPayload)
  }

  public disposeThrottle(): void {
    this.fileCommitInvalidation.dispose()
    this.freshFileCommitInvalidation.dispose()
  }

  public disposeStreams(): void {
    for (const [context, coalescer] of this.streams) {
      coalescer.dispose()
      if (!context.isCancelled()) {
        context.end()
      }
    }
    this.streams.clear()
  }

  public dispose(): void {
    this.disposeThrottle()
    this.disposeStreams()
  }

  private shouldInvalidateForFileCommit(
    payload: CoreBoxSearchIndexCommitPayload,
    options?: SearchIndexCommitOptions
  ): boolean {
    if (!payload.providerIds.some((id) => this.deps.fileRecommendationSourceIds.has(id))) {
      return false
    }

    if (options?.freshRecommendableFile === true) {
      return this.freshFileCommitInvalidation.trigger()
    }

    return this.fileCommitInvalidation.trigger()
  }
}
