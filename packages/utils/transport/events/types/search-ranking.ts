import type { AppSearchRankingSettings } from '../../../common/storage/entity/app-settings'
import type { AppRegionBucket, UserPersonaId } from '../../../search/app-catalog/types'

export type SearchRankingCatalogSource = 'builtin' | 'remote'

export interface SearchRankingCatalogSummary {
  version: number
  revision: string
  source: SearchRankingCatalogSource
  lastCheckedAt: number | null
  lastReviewedAt: string
  matchedAppCount: number
  totalAppCount: number
}

export interface SearchRankingProfileSnapshot {
  settings: AppSearchRankingSettings
  detectedRegion: AppRegionBucket
  effectiveRegionMix: Record<string, number>
  detectedPersonas: UserPersonaId[]
  effectivePersonas: Record<string, number>
  catalog: SearchRankingCatalogSummary
}

export type SearchRankingProfileUpdateRequest = Partial<AppSearchRankingSettings>
