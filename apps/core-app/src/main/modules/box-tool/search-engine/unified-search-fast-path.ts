import { performance } from 'node:perf_hooks'
import {
  TuffSearchResultBuilder,
  type ISearchProvider,
  type TuffItem,
  type TuffQuery
} from '@talex-touch/utils'
import { registerAppSearchCatalogUnifiedSink } from '../addon/apps/services/app-search-catalog-service'
import type { SearchSession } from './search-session'
import type { ProviderContext } from './types'
import {
  UNIFIED_PROVIDER_BITS,
  UnifiedRustSearchKernel,
  buildDefaultDivisionBoxCommandRecords,
  resolveUnifiedProviderBit,
  type AppCatalogUnifiedSyncRecord
} from './unified-rust-search-kernel'

export interface UnifiedKernelLog {
  debug: (message: string, meta?: Record<string, unknown>) => void
}

/**
 * Wires a fresh `UnifiedRustSearchKernel` to app-catalog reloads and DivisionBox command sync,
 * returning both the new kernel instance and the unsubscribe callback for teardown.
 */
export function initializeUnifiedRustKernelRuntime(
  previousKernel: UnifiedRustSearchKernel,
  previousUnsubscribe: (() => void) | null,
  log: UnifiedKernelLog
): { kernel: UnifiedRustSearchKernel; unsubscribe: () => void } {
  void previousKernel.dispose().catch(() => undefined)
  const kernel = new UnifiedRustSearchKernel()
  previousUnsubscribe?.()
  const unsubscribe = registerAppSearchCatalogUnifiedSink({
    onAppCatalogReplaced: (providerId, entriesByCatalogId) => {
      const records: AppCatalogUnifiedSyncRecord[] = []
      for (const [catalogId, entry] of entriesByCatalogId) {
        records.push({
          catalogId,
          providerId,
          title: entry.title,
          nativeKeywords: entry.nativeKeywords,
          path: entry.row.path,
          subtitle: entry.row.extensions.bundleId ?? undefined
        })
      }
      void kernel.syncAppCatalogEntries(records).catch((error) => {
        log.debug('UnifiedRustSearchKernel app catalog sync failed', { error })
      })
    },
    onAppCatalogDisposed: () => {
      void kernel.clearProvider(UNIFIED_PROVIDER_BITS.APP).catch(() => undefined)
    }
  })
  void kernel
    .syncDivisionBoxCommands(buildDefaultDivisionBoxCommandRecords())
    .catch(() => undefined)
  void kernel.initialize().catch(() => undefined)
  return { kernel, unsubscribe }
}

export function notifyUnifiedKernelItemExecuted(
  kernel: UnifiedRustSearchKernel,
  sourceId: string,
  itemId: string,
  item: TuffItem,
  queryText?: string
): void {
  if (!kernel.isActive()) return
  const providerBit = resolveUnifiedProviderBit(sourceId)
  if (providerBit === null) return
  void kernel
    .updateItemSignals(providerBit, [
      {
        id: itemId,
        recencyMs: Date.now(),
        usageScore: (item.meta?.usageStats?.executeCount ?? 0) + 1,
        completionCount: (item.meta?.completion?.count ?? 0) + (queryText ? 1 : 0)
      }
    ])
    .catch(() => undefined)
}

export function notifyUnifiedKernelItemPinToggled(
  kernel: UnifiedRustSearchKernel,
  sourceId: string,
  itemId: string,
  isPinned: boolean
): void {
  if (!kernel.isActive()) return
  const providerBit = resolveUnifiedProviderBit(sourceId)
  if (providerBit === null) return
  void kernel
    .updateItemSignals(providerBit, [{ id: itemId, pinned: isPinned }])
    .catch(() => undefined)
}

/**
 * When the Wave-2 native `UnifiedSearchArena` is active and covers one or more eligible local
 * providers (synced with item materializers), collapses them into a single `<2ms` fast-layer
 * recall+ranking provider while keeping uncovered providers (async content-FTS5, dynamic plugins,
 * preview) and deferred semantic recall streaming cleanly. Falls back 100% cleanly to Wave-1
 * providers whenever inactive or on any native fallback condition.
 */
export function resolveProvidersWithUnifiedFastPath(
  kernel: UnifiedRustSearchKernel,
  providers: ISearchProvider<ProviderContext>[],
  query: TuffQuery,
  session: SearchSession
): ISearchProvider<ProviderContext>[] {
  if (
    !kernel.isActive() ||
    session.activationMap !== null ||
    (Array.isArray(query.inputs) && query.inputs.length > 0) ||
    !query.text?.trim()
  ) {
    return providers
  }

  const status = kernel.getStatus()
  if (status.materializableProviderMask === 0) {
    return providers
  }

  const coveredProviders: ISearchProvider<ProviderContext>[] = []
  const uncoveredProviders: ISearchProvider<ProviderContext>[] = []
  let deferredFileProvider: ISearchProvider<ProviderContext> | null = null
  for (const provider of providers) {
    if (kernel.hasMaterializableProvider(provider.id)) {
      coveredProviders.push(provider)
      if (provider.id === 'file-provider') {
        deferredFileProvider = provider
      }
    } else {
      uncoveredProviders.push(provider)
    }
  }

  if (coveredProviders.length === 0) {
    return providers
  }

  const coveredIds = coveredProviders.map((provider) => provider.id)
  const unifiedEmittedIds = new Set<string>()
  let fileProviderHandledByFallback = false
  const unifiedProvider: ISearchProvider<ProviderContext> = {
    id: 'unified-rust-search-kernel',
    name: 'Unified Rust Search Kernel',
    type: 'system',
    priority: 'fast',
    onSearch: async (searchQuery, signal) => {
      const startedAt = performance.now()
      const fastResult = await kernel.searchUnifiedItems(
        searchQuery,
        { eligibleProviderIds: coveredIds },
        signal
      )
      if (fastResult && !fastResult.cancelled) {
        for (const item of fastResult.items) {
          unifiedEmittedIds.add(item.id)
        }
        return new TuffSearchResultBuilder(searchQuery)
          .setItems(fastResult.items)
          .setDuration(fastResult.durationMs)
          .setSources([
            {
              providerId: 'unified-rust-search-kernel',
              providerName: 'Unified Rust Search Kernel',
              duration: fastResult.durationMs,
              resultCount: fastResult.items.length,
              status: 'success'
            }
          ])
          .build()
      }

      // Lossless Wave-1 fallback if unified search returned null or degraded mid-query.
      if (signal.aborted) {
        return new TuffSearchResultBuilder(searchQuery)
          .setItems([])
          .setDuration(performance.now() - startedAt)
          .setSources([])
          .build()
      }
      if (deferredFileProvider) {
        fileProviderHandledByFallback = true
      }
      const fallbackResults = await Promise.allSettled(
        coveredProviders.map((provider) => provider.onSearch(searchQuery, signal))
      )
      const fallbackItems: TuffItem[] = []
      for (const outcome of fallbackResults) {
        if (outcome.status === 'fulfilled' && Array.isArray(outcome.value?.items)) {
          fallbackItems.push(...outcome.value.items)
        }
      }
      const duration = performance.now() - startedAt
      return new TuffSearchResultBuilder(searchQuery)
        .setItems(fallbackItems)
        .setDuration(duration)
        .setSources([
          {
            providerId: 'unified-rust-search-kernel',
            providerName: 'Unified Rust Search Kernel',
            duration,
            resultCount: fallbackItems.length,
            status: 'success'
          }
        ])
        .build()
    }
  }

  if (deferredFileProvider) {
    const targetFileProvider = deferredFileProvider
    const deferredContentCompanion: ISearchProvider<ProviderContext> = {
      id: targetFileProvider.id,
      name: targetFileProvider.name,
      type: targetFileProvider.type,
      supportedInputTypes: targetFileProvider.supportedInputTypes,
      priority: 'deferred',
      onSearch: async (searchQuery, signal) => {
        if (fileProviderHandledByFallback || signal.aborted) {
          return new TuffSearchResultBuilder(searchQuery).setItems([]).setDuration(0).build()
        }
        const result = await targetFileProvider.onSearch(searchQuery, signal)
        if (unifiedEmittedIds.size === 0 || !Array.isArray(result.items)) {
          return result
        }
        const streamedItems = result.items.filter((item) => {
          if (!unifiedEmittedIds.has(item.id)) return true
          const ftsScore = item.meta?.extension?.search?.ftsScore
          return typeof ftsScore === 'number' && ftsScore > 0
        })
        return {
          ...result,
          items: streamedItems
        }
      }
    }
    uncoveredProviders.push(deferredContentCompanion)
  }

  return [unifiedProvider, ...uncoveredProviders]
}
