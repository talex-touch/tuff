import type { CatalogStatus } from '@talex-touch/utils/i18n'
import type { AppPriorCatalogPackV1 } from '@talex-touch/utils/search'

export interface SearchRankingCatalogLiveState {
  status: CatalogStatus | null
  pack: AppPriorCatalogPackV1
}

export type SearchRankingCatalogStateProvider = () =>
  | SearchRankingCatalogLiveState
  | Promise<SearchRankingCatalogLiveState>

let registeredCatalogStateProvider: SearchRankingCatalogStateProvider | null = null

/**
 * Registers the live catalog state provider from the Cloud/Catalog domain (DP8 -> DP4)
 * so SearchEngineCore never imports CatalogModule upward across the 8x8 design matrix
 * and CatalogModule does not transitively pull storage/runtime dependencies.
 */
export function registerSearchRankingCatalogStateProvider(
  provider: SearchRankingCatalogStateProvider | null
): () => void {
  registeredCatalogStateProvider = provider
  return () => {
    if (registeredCatalogStateProvider === provider) {
      registeredCatalogStateProvider = null
    }
  }
}

export async function readRegisteredSearchRankingCatalogState(): Promise<SearchRankingCatalogLiveState | null> {
  if (!registeredCatalogStateProvider) {
    return null
  }
  try {
    return await registeredCatalogStateProvider()
  } catch {
    return null
  }
}
