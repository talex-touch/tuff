/**
 * Core types for the cross-platform App Prior & Semantic Catalog.
 *
 * Pure TypeScript definitions with zero runtime dependencies so the catalog
 * data layer can be shared across main process, tests, and remote pack tooling.
 */

export const APP_CATALOG_PLATFORMS = ['darwin', 'win32', 'linux'] as const
export type AppCatalogPlatform = (typeof APP_CATALOG_PLATFORMS)[number]

export const APP_REGION_BUCKETS = [
  'GLOBAL',
  'CN',
  'HK_TW',
  'US_GLOBAL',
  'JP',
  'KR',
  'EU',
] as const
export type AppRegionBucket = (typeof APP_REGION_BUCKETS)[number]

export const USER_PERSONA_IDS = [
  'general',
  'developer',
  'designer',
  'product_ops',
  'creator',
  'student_researcher',
  'gamer_entertainment',
] as const
export type UserPersonaId = (typeof USER_PERSONA_IDS)[number]

export const APP_CATALOG_CATEGORY_IDS = [
  'im',
  'meeting',
  'email',
  'browser',
  'dev.ide',
  'dev.ai_coding',
  'dev.terminal',
  'dev.git',
  'dev.api',
  'dev.db',
  'dev.devops',
  'dev.remote',
  'dev.vm',
  'design.ui',
  'design.graphic',
  'design.3d',
  'design.asset',
  'office.suite',
  'office.notes',
  'office.task',
  'office.mindmap',
  'cloud.drive',
  'ai.assistant',
  'ai.local_llm',
  'media.music',
  'media.video',
  'media.editor',
  'media.stream',
  'utility.screenshot',
  'utility.archive',
  'utility.download',
  'utility.security',
  'utility.network',
  'utility.transfer',
  'utility.launcher',
  'system.core',
  'system.file_manager',
  'gaming',
] as const
export type AppCatalogCategoryId = (typeof APP_CATALOG_CATEGORY_IDS)[number]

export type AppToolSourceId = 'dev' | 'im' | 'design'

export const APP_CATALOG_CONTEXT_TAGS = [
  'browser',
  'entertainment',
  'editor',
  'image',
  'vscode',
  'textEditor',
  'fileManager',
  'ide',
  'terminal',
  'apiClient',
  'downloadTool',
  'collaborationChat',
] as const
export type AppCatalogContextTag = (typeof APP_CATALOG_CONTEXT_TAGS)[number]

export interface AppDarwinIdentifiers {
  bundleIds?: readonly string[]
  appNames?: readonly string[]
}

export interface AppWin32Identifiers {
  aumids?: readonly string[]
  executables?: readonly string[]
  shortcutNames?: readonly string[]
}

export interface AppLinuxIdentifiers {
  desktopIds?: readonly string[]
  binaries?: readonly string[]
}

export interface AppPlatformIdentifiers {
  darwin?: AppDarwinIdentifiers
  win32?: AppWin32Identifiers
  linux?: AppLinuxIdentifiers
  /** Cross-platform fallback identity needles (never bare generic collision tokens). */
  commonNeedles?: readonly string[]
  /** Explicit negative exclusion needles checked before accepting a match. */
  excludeNeedles?: readonly string[]
}

export interface AppPriorWeights {
  /** Global cross-platform baseline popularity (0..100). */
  globalBase: number
  /** Per-platform native affinity & prevalence (0..100; 0 disables prior boost on that OS). */
  platforms: Partial<Record<AppCatalogPlatform, number>>
  /** Regional market weights (0..100; omitted region falls back to GLOBAL ?? 0). */
  regions?: Partial<Record<AppRegionBucket, number>>
  /** Persona/role affinity weights (0..100; omitted persona falls back to general ?? 0). */
  personas?: Partial<Record<UserPersonaId, number>>
}

export interface AppCatalogEntryAliases {
  /** Brand names, abbreviations, and cross-locale common aliases. */
  common: readonly string[]
  /** Chinese names and colloquial aliases. */
  zh?: readonly string[]
  /** Japanese names and katakana aliases. */
  ja?: readonly string[]
  /** Korean names and hangul aliases. */
  ko?: readonly string[]
}

export interface AppPriorCatalogEntry {
  /** Stable canonical ID formatted as `app.<domain>.<slug>`, e.g. `app.im.wechat`. */
  id: string
  /** Canonical display name for diagnostics and readability (never overrides OS localized name). */
  canonicalName: string
  /** Categories (first item is primary category used for cold-start diversity caps). */
  categories: readonly [AppCatalogCategoryId, ...AppCatalogCategoryId[]]
  /** Cross-platform identity matching rules. */
  identifiers: AppPlatformIdentifiers
  /** Per-app proper-noun aliases (supplementing localized category vocabulary). */
  aliases: AppCatalogEntryAliases
  /** Multi-dimensional prior ranking weights. */
  weights: AppPriorWeights
  /** Context tags aligning recommendation category rules and semantic profiles. */
  contextTags?: readonly string[]
  /** Lifecycle status for renamed or retired applications. */
  status?: 'active' | 'deprecated'
  /** Canonical replacement entry ID when status is `deprecated`. */
  replacedBy?: string
}

export interface AppPriorCatalogMeta {
  schemaVersion: number
  catalogVersion: number
  revision: string
  lastReviewedAt: string
  reviewCycleDays: number
  nextReviewDueAt: string
}

export interface AppPriorCatalogPackV1 {
  contractVersion: 1
  type: 'app-prior-catalog'
  packId: string
  version: string
  catalogVersion: number
  schemaVersion: 1
  revision: string
  lastReviewedAt: string
  reviewCycleDays: number
  nextReviewDueAt: string
  createdAt: string
  entries: readonly AppPriorCatalogEntry[]
}

export type RegionWeightVector = Partial<Record<AppRegionBucket, number>>

export type UserPersonaVector = Partial<Record<UserPersonaId, number>>

export interface UserPersonaProfile {
  mode: 'auto' | 'explicit'
  weights: UserPersonaVector
  primaryPersona: UserPersonaId
  activePersonas: readonly UserPersonaId[]
  signature: string
}

export interface UserRankingContext {
  platform: AppCatalogPlatform
  regions: RegionWeightVector
  personas: UserPersonaVector
  priorEnabled?: boolean
}

export interface RegionInferenceSignals {
  explicitRegion?: AppRegionBucket | 'auto' | null
  countryCode?: string | null
  timeZone?: string | null
  locale?: string | null
  systemLocale?: string | null
  installedRegionalAppCounts?: Partial<Record<AppRegionBucket, number>> | null
}

export interface AppCatalogMatchInput {
  name?: string | null
  displayName?: string | null
  fileName?: string | null
  alternateNames?: readonly string[] | null
  bundleId?: string | null
  aumid?: string | null
  desktopId?: string | null
  uniqueId?: string | null
  stableId?: string | null
  appIdentity?: string | null
  path?: string | null
  launchTarget?: string | null
  displayPath?: string | null
  /** Ignored by identity matching to prevent free-text description pollution. */
  description?: string | null
}

export type AppCatalogMatchTier
  = | 'tier1-strong-id'
    | 'tier2-platform-binary'
    | 'tier3-needle'

export interface AppCatalogMatchResult {
  entry: AppPriorCatalogEntry
  tier: AppCatalogMatchTier
  matchedBy: string
  confidence: number
}

export interface AppCatalogRegistryStats {
  totalEntries: number
  activeEntries: number
  deprecatedEntries: number
  byPlatform: Record<AppCatalogPlatform, number>
  byPrimaryCategory: Partial<Record<AppCatalogCategoryId, number>>
}

export interface AppCatalogRegistryChangeEvent {
  previousMeta: AppPriorCatalogMeta
  nextMeta: AppPriorCatalogMeta
  source: 'builtin' | 'remote' | 'custom'
  packId: string
}

export type AppCatalogRegistryChangeListener = (event: AppCatalogRegistryChangeEvent) => void
