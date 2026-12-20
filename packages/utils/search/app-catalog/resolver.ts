import type { CompiledAppCatalogEntry } from './matcher'
import type { AppCatalogCategoryId, AppCatalogMatchInput, AppCatalogMatchResult, AppCatalogPlatform, AppCatalogRegistryChangeEvent, AppCatalogRegistryChangeListener, AppCatalogRegistryStats, AppPriorCatalogEntry, AppPriorCatalogMeta, AppPriorCatalogPackV1, AppRegionBucket, AppToolSourceId, RegionInferenceSignals, RegionWeightVector, UserPersonaId, UserPersonaProfile, UserPersonaVector, UserRankingContext } from './types'
import {
  APP_PRIOR_CATALOG_BUILTIN_PACK_ID,
  APP_PRIOR_CATALOG_CREATED_AT,
  APP_PRIOR_CATALOG_META,
  APP_PRIOR_CATALOG_SCHEMA_VERSION,
} from './catalog-meta'
import {
  normalizeCatalogStringList,
  resolveCategoryAliasesForEntry,
} from './category-vocabulary'
import {
  compileAppCatalogEntry,

  matchCompiledAppCatalogEntry,
  prepareAppCatalogMatchInput,
} from './matcher'
import { BUILTIN_APP_PRIOR_CATALOG_ENTRIES } from './shards'
import {
  APP_CATALOG_CATEGORY_IDS,
  APP_CATALOG_PLATFORMS,
  APP_REGION_BUCKETS,

  USER_PERSONA_IDS,

} from './types'

const VALID_REGION_SET: ReadonlySet<string> = new Set(APP_REGION_BUCKETS)
const VALID_PERSONA_SET: ReadonlySet<string> = new Set(USER_PERSONA_IDS)
const VALID_CATEGORY_SET: ReadonlySet<string> = new Set(APP_CATALOG_CATEGORY_IDS)
const NON_GENERAL_PERSONAS: readonly UserPersonaId[] = USER_PERSONA_IDS.filter(
  persona => persona !== 'general',
)

const CN_TIMEZONES = new Set([
  'asia/shanghai',
  'asia/chongqing',
  'asia/harbin',
  'asia/urumqi',
  'asia/kashgar',
  'asia/beijing',
  'prc',
])

const HK_TW_TIMEZONES = new Set([
  'asia/hong_kong',
  'asia/taipei',
  'asia/macau',
  'asia/macao',
])

const JP_TIMEZONES = new Set(['asia/tokyo', 'japan'])
const KR_TIMEZONES = new Set(['asia/seoul', 'rok'])

const US_GLOBAL_COUNTRIES = new Set(['US', 'CA', 'GB', 'UK', 'AU', 'NZ', 'IE'])
const HK_TW_COUNTRIES = new Set(['HK', 'TW', 'MO'])
const EU_COUNTRIES = new Set([
  'DE',
  'FR',
  'ES',
  'IT',
  'NL',
  'SE',
  'PL',
  'BE',
  'AT',
  'CH',
  'DK',
  'FI',
  'NO',
  'PT',
  'CZ',
  'RO',
  'HU',
  'GR',
  'SK',
  'BG',
  'HR',
  'SI',
  'LT',
  'LV',
  'EE',
  'LU',
  'MT',
  'CY',
  'IS',
])

const EU_LANGUAGE_PREFIXES = new Set([
  'de',
  'fr',
  'es',
  'it',
  'nl',
  'sv',
  'pl',
  'pt',
  'da',
  'fi',
  'nb',
  'nn',
  'no',
  'cs',
  'hu',
  'ro',
  'el',
  'sk',
  'bg',
  'hr',
  'sl',
  'lt',
  'lv',
  'et',
  'uk',
])

function clampScore(value: number): number {
  if (!Number.isFinite(value))
    return 0
  return Math.max(0, Math.min(100, value))
}

function roundTo(value: number, decimals = 2): number {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

function normalizePositiveWeights<K extends string>(
  raw: Partial<Record<K, number>> | undefined | null,
): Array<[K, number]> {
  if (!raw)
    return []
  const positive: Array<[K, number]> = []
  let sum = 0

  for (const [key, value] of Object.entries(raw) as Array<[K, number | undefined]>) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
      continue
    positive.push([key, value])
    sum += value
  }

  if (sum <= 0)
    return []
  return positive.map(([key, value]) => [key, value / sum])
}

/**
 * Exact PRD §6.1 Stage-1 prior score calculation:
 *   P_raw(a) = 0.30 * globalBase + 0.15 * platform + 0.30 * regionMix + 0.25 * personaMix
 *   P(a) = clamp(P_raw(a), 0, 100)
 *
 * Returns `0` when prior ranking is disabled or the target platform is explicitly `0`.
 */
export function resolveEffectivePriorScore(
  entry: AppPriorCatalogEntry,
  context: UserRankingContext,
): number {
  if (context.priorEnabled === false)
    return 0

  const platformWeight = entry.weights.platforms[context.platform]
  if (platformWeight === 0)
    return 0

  const platformScore = clampScore(platformWeight ?? 0)
  const globalScore = clampScore(entry.weights.globalBase)

  const regionFallback = clampScore(entry.weights.regions?.GLOBAL ?? 0)
  const normalizedRegions = normalizePositiveWeights(context.regions)
  let regionScore = regionFallback
  if (normalizedRegions.length > 0) {
    regionScore = 0
    for (const [bucket, weight] of normalizedRegions) {
      const bucketScore = clampScore(entry.weights.regions?.[bucket] ?? regionFallback)
      regionScore += weight * bucketScore
    }
  }

  const personaFallback = clampScore(entry.weights.personas?.general ?? 0)
  const normalizedPersonas = normalizePositiveWeights(context.personas)
  let personaScore = personaFallback
  if (normalizedPersonas.length > 0) {
    personaScore = 0
    for (const [persona, weight] of normalizedPersonas) {
      const roleScore = clampScore(entry.weights.personas?.[persona] ?? personaFallback)
      personaScore += weight * roleScore
    }
  }

  const raw
    = 0.3 * globalScore
      + 0.15 * platformScore
      + 0.3 * regionScore
      + 0.25 * personaScore

  return roundTo(clampScore(raw), 2)
}

function mapCountryCodeToRegion(countryCode: string | null | undefined): AppRegionBucket | null {
  const code = countryCode?.trim().toUpperCase()
  if (!code)
    return null
  if (code === 'CN')
    return 'CN'
  if (HK_TW_COUNTRIES.has(code))
    return 'HK_TW'
  if (code === 'JP')
    return 'JP'
  if (code === 'KR')
    return 'KR'
  if (US_GLOBAL_COUNTRIES.has(code))
    return 'US_GLOBAL'
  if (EU_COUNTRIES.has(code))
    return 'EU'
  return 'GLOBAL'
}

function mapTimeZoneToRegion(timeZone: string | null | undefined): AppRegionBucket | null {
  const tz = timeZone?.trim().toLowerCase()
  if (!tz)
    return null
  if (CN_TIMEZONES.has(tz))
    return 'CN'
  if (HK_TW_TIMEZONES.has(tz))
    return 'HK_TW'
  if (JP_TIMEZONES.has(tz))
    return 'JP'
  if (KR_TIMEZONES.has(tz))
    return 'KR'
  if (tz === 'europe/london' || tz === 'europe/dublin')
    return 'US_GLOBAL'
  if (tz.startsWith('europe/'))
    return 'EU'
  if (
    tz.startsWith('america/')
    || tz.startsWith('us/')
    || tz.startsWith('canada/')
    || tz.startsWith('australia/')
    || tz === 'pacific/auckland'
    || tz === 'pacific/honolulu'
  ) {
    return 'US_GLOBAL'
  }
  return null
}

function mapLocaleToRegion(
  locale: string | null | undefined,
): { region: AppRegionBucket, isEnglishLinguaFranca: boolean } | null {
  const normalized = locale?.trim().replace(/_/g, '-').toLowerCase()
  if (!normalized)
    return null

  const parts = normalized.split('-').filter(Boolean)
  const lang = parts[0]
  if (!lang)
    return null

  if (lang === 'zh') {
    if (parts.includes('tw') || parts.includes('hk') || parts.includes('mo') || parts.includes('hant')) {
      return { region: 'HK_TW', isEnglishLinguaFranca: false }
    }
    return { region: 'CN', isEnglishLinguaFranca: false }
  }
  if (lang === 'ja')
    return { region: 'JP', isEnglishLinguaFranca: false }
  if (lang === 'ko')
    return { region: 'KR', isEnglishLinguaFranca: false }
  if (lang === 'en') {
    return { region: 'US_GLOBAL', isEnglishLinguaFranca: true }
  }
  if (EU_LANGUAGE_PREFIXES.has(lang)) {
    return { region: 'EU', isEnglishLinguaFranca: false }
  }
  return null
}

/**
 * Counts strongly region-characteristic installed apps per non-GLOBAL region bucket.
 * An app counts as a regional signature app for `R` when `regions[R] >= 75` and
 * `regions[R] - (regions.GLOBAL ?? 50) >= 30`.
 */
export function countRegionalSignatureApps(
  entries: readonly AppPriorCatalogEntry[],
): Partial<Record<AppRegionBucket, number>> {
  const counts: Partial<Record<AppRegionBucket, number>> = {}
  const seenIds = new Set<string>()

  for (const entry of entries) {
    if (seenIds.has(entry.id))
      continue
    seenIds.add(entry.id)

    const regions = entry.weights.regions
    if (!regions)
      continue
    const globalRef = regions.GLOBAL ?? 50

    for (const bucket of APP_REGION_BUCKETS) {
      if (bucket === 'GLOBAL')
        continue
      const score = regions[bucket]
      if (typeof score === 'number' && score >= 75 && score - globalRef >= 30) {
        counts[bucket] = (counts[bucket] ?? 0) + 1
      }
    }
  }

  return counts
}

/**
 * Infers a normalized `RegionWeightVector` (summing to 1.0) from local OS signals:
 *   1. Explicit user override (`explicitRegion`)
 *   2. OS country code (`countryCode`)
 *   3. System IANA timezone (`timeZone`)
 *   4. App / system locale (`locale` / `systemLocale`)
 *   5. Installed regional signature app counts (dual-region mixing for diaspora / English-UI users)
 */
export function inferRegionMix(signals: RegionInferenceSignals): RegionWeightVector {
  if (
    signals.explicitRegion
    && signals.explicitRegion !== 'auto'
    && VALID_REGION_SET.has(signals.explicitRegion)
  ) {
    return { [signals.explicitRegion]: 1 }
  }

  const countryRegion = mapCountryCodeToRegion(signals.countryCode)
  const tzRegion = mapTimeZoneToRegion(signals.timeZone)
  const localeInfo
    = mapLocaleToRegion(signals.systemLocale) ?? mapLocaleToRegion(signals.locale)

  let primary: AppRegionBucket = 'GLOBAL'
  if (countryRegion && countryRegion !== 'GLOBAL') {
    primary = countryRegion
  }
  else if (tzRegion) {
    primary = tzRegion
  }
  else if (localeInfo) {
    primary = localeInfo.region
  }
  else if (countryRegion) {
    primary = countryRegion
  }

  // Find strongest installed regional signature bucket (count >= 2).
  let topInstalledBucket: AppRegionBucket | null = null
  let topInstalledCount = 0
  if (signals.installedRegionalAppCounts) {
    for (const bucket of APP_REGION_BUCKETS) {
      if (bucket === 'GLOBAL')
        continue
      const count = signals.installedRegionalAppCounts[bucket] ?? 0
      if (count > topInstalledCount) {
        topInstalledCount = count
        topInstalledBucket = bucket
      }
    }
  }

  if (topInstalledBucket && topInstalledCount >= 2) {
    if (primary === 'GLOBAL') {
      if (topInstalledCount >= 4) {
        return { [topInstalledBucket]: 1 }
      }
      return { [topInstalledBucket]: 0.75, GLOBAL: 0.25 }
    }
    if (topInstalledBucket !== primary) {
      const secondaryWeight = topInstalledCount >= 4 ? 0.35 : topInstalledCount === 3 ? 0.3 : 0.25
      const primaryWeight = roundTo(1 - secondaryWeight, 2)
      return {
        [primary]: primaryWeight,
        [topInstalledBucket]: roundTo(secondaryWeight, 2),
      }
    }
  }

  // Non-English UI locale diverging from geo (e.g., zh-CN UI in America/Los_Angeles)
  // contributes a soft secondary weight, while English UI in Asia/Shanghai keeps CN primary at 1.0.
  if (
    localeInfo
    && !localeInfo.isEnglishLinguaFranca
    && localeInfo.region !== primary
    && primary !== 'GLOBAL'
  ) {
    return {
      [primary]: 0.7,
      [localeInfo.region]: 0.3,
    }
  }

  return { [primary]: 1 }
}

export function formatRegionMixSignature(regions: RegionWeightVector): string {
  const normalized = normalizePositiveWeights(regions).sort(([a], [b]) => a.localeCompare(b))
  if (normalized.length === 0)
    return 'GLOBAL=1.00'
  return normalized.map(([bucket, weight]) => `${bucket}=${weight.toFixed(2)}`).join(',')
}

function readExecutedWeight(
  executedWeights: Readonly<Record<string, number>> | ReadonlyMap<string, number> | null | undefined,
  entryId: string,
): number {
  if (!executedWeights)
    return 0
  const raw
    = executedWeights instanceof Map
      ? executedWeights.get(entryId)
      : (executedWeights as Readonly<Record<string, number>>)[entryId]
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0
}

function formatPersonaSignature(mode: 'auto' | 'explicit', weights: UserPersonaVector): string {
  const parts = Object.entries(weights)
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([persona, weight]) => `${persona}=${weight.toFixed(2)}`)
  return `${mode}:${parts.join(',')}`
}

/**
 * Infers a multi-role weighted `UserPersonaProfile` (weights summing to 1.0).
 *
 * - Explicit mode: 1–2 selected non-general roles split `0.85` equally while `general` keeps `0.15`.
 * - Auto mode: accumulates discriminating role affinity from installed catalog entries
 *   (excluding ubiquitous general apps where `personaWeight - generalWeight < 15`),
 *   giving stronger influence to actively executed apps once usage history accumulates.
 */
export function inferPersonaProfile(
  installedEntries: readonly AppPriorCatalogEntry[],
  executedWeights?: Readonly<Record<string, number>> | ReadonlyMap<string, number> | null,
  explicitPersonas?: readonly UserPersonaId[] | null,
): UserPersonaProfile {
  if (explicitPersonas && explicitPersonas.length > 0) {
    const validUnique: UserPersonaId[] = []
    for (const persona of explicitPersonas) {
      if (VALID_PERSONA_SET.has(persona) && !validUnique.includes(persona)) {
        validUnique.push(persona)
      }
    }

    if (validUnique.length > 0) {
      const nonGeneral = validUnique.filter(p => p !== 'general').slice(0, 2)
      if (nonGeneral.length === 0) {
        const weights: UserPersonaVector = { general: 1 }
        return {
          mode: 'explicit',
          weights,
          primaryPersona: 'general',
          activePersonas: ['general'],
          signature: formatPersonaSignature('explicit', weights),
        }
      }

      const weights: UserPersonaVector = {}
      const share = roundTo(0.85 / nonGeneral.length, 4)
      let assigned = 0
      for (const persona of nonGeneral) {
        weights[persona] = share
        assigned += share
      }
      weights.general = roundTo(1 - assigned, 4)

      return {
        mode: 'explicit',
        weights,
        primaryPersona: nonGeneral[0]!,
        activePersonas: nonGeneral,
        signature: formatPersonaSignature('explicit', weights),
      }
    }
  }

  // Deduplicate installed entries by canonical ID.
  const uniqueEntries: AppPriorCatalogEntry[] = []
  const seenIds = new Set<string>()
  let totalExecutions = 0

  for (const entry of installedEntries) {
    if (seenIds.has(entry.id))
      continue
    seenIds.add(entry.id)
    uniqueEntries.push(entry)
    totalExecutions += readExecutedWeight(executedWeights, entry.id)
  }

  const hasSubstantialUsage = totalExecutions >= 5
  const roleScores: Record<UserPersonaId, number> = {
    general: 0,
    developer: 0,
    designer: 0,
    product_ops: 0,
    creator: 0,
    student_researcher: 0,
    gamer_entertainment: 0,
  }

  for (const entry of uniqueEntries) {
    const personas = entry.weights.personas
    if (!personas)
      continue

    const generalScore = clampScore(personas.general ?? 0)
    const usage = readExecutedWeight(executedWeights, entry.id)
    const entryMultiplier = hasSubstantialUsage
      ? usage > 0
        ? 1.0 + Math.min(4.0, Math.log1p(usage) * 1.6)
        : 0.35
      : 1.0 + (usage > 0 ? Math.min(2.5, Math.log1p(usage) * 1.1) : 0)

    for (const role of NON_GENERAL_PERSONAS) {
      const roleScore = clampScore(personas[role] ?? 0)
      const contrast = roleScore - generalScore
      // Exclude ubiquitous general apps from dominating role inference.
      if (roleScore < 65 || contrast < 20)
        continue

      const signal = (contrast / 100) * (roleScore / 100)
      roleScores[role] += signal * entryMultiplier
    }
  }

  const ranked = NON_GENERAL_PERSONAS.map(role => ({ role, score: roleScores[role] }))
    .filter(item => item.score >= 0.6)
    .sort((a, b) => b.score - a.score)

  if (ranked.length === 0) {
    const weights: UserPersonaVector = { general: 1 }
    return {
      mode: 'auto',
      weights,
      primaryPersona: 'general',
      activePersonas: ['general'],
      signature: formatPersonaSignature('auto', weights),
    }
  }

  const top = ranked[0]!
  const selected = [top]
  const second = ranked[1]
  if (second && second.score >= top.score * 0.4 && second.score >= 0.8) {
    selected.push(second)
  }

  const generalFloor = top.score >= 1.5 ? 0.15 : 0.25
  const roleBudget = 1 - generalFloor
  const totalSelectedScore = selected.reduce((acc, item) => acc + item.score, 0)

  const weights: UserPersonaVector = {}
  let assigned = 0
  for (let i = 0; i < selected.length; i += 1) {
    const item = selected[i]!
    const share = roundTo((item.score / totalSelectedScore) * roleBudget, 4)
    weights[item.role] = share
    assigned += share
  }
  weights.general = roundTo(1 - assigned, 4)

  const activePersonas = selected.map(item => item.role)
  return {
    mode: 'auto',
    weights,
    primaryPersona: top.role,
    activePersonas,
    signature: formatPersonaSignature('auto', weights),
  }
}

export function deriveToolSourceIdsFromCategories(
  categories: readonly AppCatalogCategoryId[],
): AppToolSourceId[] {
  const result: AppToolSourceId[] = []
  const push = (id: AppToolSourceId): void => {
    if (!result.includes(id))
      result.push(id)
  }

  for (const category of categories) {
    if (category.startsWith('dev.')) {
      push('dev')
    }
    else if (category === 'im' || category === 'meeting') {
      push('im')
    }
    else if (category.startsWith('design.')) {
      push('design')
    }
  }

  return result
}

function compareMatchResults(a: AppCatalogMatchResult, b: AppCatalogMatchResult): number {
  if (a.confidence !== b.confidence)
    return b.confidence - a.confidence
  if (a.matchedBy.length !== b.matchedBy.length)
    return b.matchedBy.length - a.matchedBy.length

  const aDeprecated = a.entry.status === 'deprecated' ? 1 : 0
  const bDeprecated = b.entry.status === 'deprecated' ? 1 : 0
  if (aDeprecated !== bDeprecated)
    return aDeprecated - bDeprecated

  if (a.entry.weights.globalBase !== b.entry.weights.globalBase) {
    return b.entry.weights.globalBase - a.entry.weights.globalBase
  }
  return a.entry.id.localeCompare(b.entry.id)
}

function buildEntryAliases(entry: AppPriorCatalogEntry): readonly string[] {
  const categoryAliases = resolveCategoryAliasesForEntry(entry.categories)
  return normalizeCatalogStringList([
    ...categoryAliases,
    ...entry.aliases.common,
    ...(entry.aliases.zh ?? []),
    ...(entry.aliases.ja ?? []),
    ...(entry.aliases.ko ?? []),
  ]).map(alias => alias.toLowerCase())
}

function addToIndex(
  index: Map<string, CompiledAppCatalogEntry[]>,
  key: string,
  compiled: CompiledAppCatalogEntry,
): void {
  const bucket = index.get(key)
  if (bucket) {
    bucket.push(compiled)
  }
  else {
    index.set(key, [compiled])
  }
}

/**
 * Compiled lookup, alias, context-tag, and prior-score registry for an `AppPriorCatalogPackV1`.
 */
export class AppPriorCatalogRegistry {
  readonly pack: AppPriorCatalogPackV1
  readonly meta: AppPriorCatalogMeta
  readonly entries: readonly AppPriorCatalogEntry[]

  private readonly compiledEntries: readonly CompiledAppCatalogEntry[]
  private readonly entryById: ReadonlyMap<string, AppPriorCatalogEntry>
  private readonly aliasesByEntryId: ReadonlyMap<string, readonly string[]>
  private readonly contextTagSetByEntryId: ReadonlyMap<string, ReadonlySet<string>>

  private readonly darwinBundleIdIndex = new Map<string, CompiledAppCatalogEntry[]>()
  private readonly win32AumidIndex = new Map<string, CompiledAppCatalogEntry[]>()
  private readonly linuxDesktopIdIndex = new Map<string, CompiledAppCatalogEntry[]>()

  constructor(pack: AppPriorCatalogPackV1) {
    this.pack = pack
    this.entries = pack.entries
    this.meta = Object.freeze({
      schemaVersion: pack.schemaVersion,
      catalogVersion: pack.catalogVersion,
      revision: pack.revision,
      lastReviewedAt: pack.lastReviewedAt,
      reviewCycleDays: pack.reviewCycleDays,
      nextReviewDueAt: pack.nextReviewDueAt,
    })

    const compiledList: CompiledAppCatalogEntry[] = []
    const byId = new Map<string, AppPriorCatalogEntry>()
    const aliasMap = new Map<string, readonly string[]>()
    const tagMap = new Map<string, ReadonlySet<string>>()

    for (const entry of pack.entries) {
      const compiled = compileAppCatalogEntry(entry)
      compiledList.push(compiled)
      byId.set(entry.id, entry)
      aliasMap.set(entry.id, buildEntryAliases(entry))

      const tagSet = new Set<string>()
      for (const tag of entry.contextTags ?? []) {
        const normalized = tag.trim().toLowerCase()
        if (normalized)
          tagSet.add(normalized)
      }
      tagMap.set(entry.id, tagSet)

      for (const id of compiled.darwinBundleIds) {
        addToIndex(this.darwinBundleIdIndex, id, compiled)
      }
      for (const id of compiled.win32Aumids) {
        addToIndex(this.win32AumidIndex, id, compiled)
      }
      for (const id of compiled.linuxDesktopIds) {
        addToIndex(this.linuxDesktopIdIndex, id, compiled)
      }
    }

    this.compiledEntries = compiledList
    this.entryById = byId
    this.aliasesByEntryId = aliasMap
    this.contextTagSetByEntryId = tagMap
  }

  getEntryById(id: string): AppPriorCatalogEntry | undefined {
    return this.entryById.get(id)
  }

  getAliasesForEntry(entryOrId: AppPriorCatalogEntry | string): readonly string[] {
    const id = typeof entryOrId === 'string' ? entryOrId : entryOrId.id
    const cached = this.aliasesByEntryId.get(id)
    if (cached)
      return cached
    if (typeof entryOrId === 'string')
      return []
    return buildEntryAliases(entryOrId)
  }

  resolveMatches(
    app: AppCatalogMatchInput,
    platform?: AppCatalogPlatform,
  ): AppCatalogMatchResult[] {
    const prepared = prepareAppCatalogMatchInput(app)
    if (!prepared.hasIdentity)
      return []

    const matches: AppCatalogMatchResult[] = []
    for (const compiled of this.compiledEntries) {
      const result = matchCompiledAppCatalogEntry(compiled, prepared, platform)
      if (result)
        matches.push(result)
    }

    if (matches.length > 1) {
      matches.sort(compareMatchResults)
    }
    return matches
  }

  resolveMatch(
    app: AppCatalogMatchInput,
    platform?: AppCatalogPlatform,
  ): AppCatalogMatchResult | null {
    const prepared = prepareAppCatalogMatchInput(app)
    if (!prepared.hasIdentity)
      return null

    // Fast path: O(1) exact Tier 1 strong OS identifier index lookup.
    const exactCandidates: CompiledAppCatalogEntry[] = []
    const seenCandidateIds = new Set<string>()
    const collectExact = (
      ids: readonly string[],
      index: Map<string, CompiledAppCatalogEntry[]>,
    ): void => {
      for (const id of ids) {
        const bucket = index.get(id)
        if (!bucket)
          continue
        for (const compiled of bucket) {
          if (seenCandidateIds.has(compiled.entry.id))
            continue
          seenCandidateIds.add(compiled.entry.id)
          exactCandidates.push(compiled)
        }
      }
    }

    if (platform === 'darwin' || platform === undefined) {
      collectExact(prepared.darwinStrongIds, this.darwinBundleIdIndex)
    }
    if (platform === 'win32' || platform === undefined) {
      collectExact(prepared.win32StrongIds, this.win32AumidIndex)
    }
    if (platform === 'linux' || platform === undefined) {
      collectExact(prepared.linuxStrongIds, this.linuxDesktopIdIndex)
    }

    if (exactCandidates.length > 0) {
      const fastMatches: AppCatalogMatchResult[] = []
      for (const candidate of exactCandidates) {
        const matched = matchCompiledAppCatalogEntry(candidate, prepared, platform)
        if (matched && matched.tier === 'tier1-strong-id') {
          fastMatches.push(matched)
        }
      }
      if (fastMatches.length > 0) {
        fastMatches.sort(compareMatchResults)
        return fastMatches[0] ?? null
      }
    }

    // Full 3-tier compiled scan.
    let best: AppCatalogMatchResult | null = null
    for (const compiled of this.compiledEntries) {
      const result = matchCompiledAppCatalogEntry(compiled, prepared, platform)
      if (!result)
        continue
      if (!best || compareMatchResults(result, best) < 0) {
        best = result
      }
    }
    return best
  }

  resolveAliases(app: AppCatalogMatchInput, platform?: AppCatalogPlatform): string[] {
    const match = this.resolveMatch(app, platform)
    if (!match)
      return []
    return [...this.getAliasesForEntry(match.entry)]
  }

  resolvePriorScore(app: AppCatalogMatchInput, context: UserRankingContext): number {
    if (context.priorEnabled === false)
      return 0
    const match = this.resolveMatch(app, context.platform)
    if (!match)
      return 0
    return resolveEffectivePriorScore(match.entry, context)
  }

  resolveCategories(
    app: AppCatalogMatchInput,
    platform?: AppCatalogPlatform,
  ): AppCatalogCategoryId[] {
    const match = this.resolveMatch(app, platform)
    if (!match)
      return []
    return [...match.entry.categories]
  }

  resolveToolSourceIds(
    app: AppCatalogMatchInput,
    platform?: AppCatalogPlatform,
  ): AppToolSourceId[] {
    const match = this.resolveMatch(app, platform)
    if (!match)
      return []
    return deriveToolSourceIdsFromCategories(match.entry.categories)
  }

  getContextTags(app: AppCatalogMatchInput, platform?: AppCatalogPlatform): string[] {
    const match = this.resolveMatch(app, platform)
    if (!match)
      return []
    return [...(match.entry.contextTags ?? [])]
  }

  matchesContextTag(
    app: AppCatalogMatchInput,
    tag: string,
    platform?: AppCatalogPlatform,
  ): boolean {
    const normalizedTag = tag.trim().toLowerCase()
    if (!normalizedTag)
      return false
    const match = this.resolveMatch(app, platform)
    if (!match)
      return false
    const tagSet = this.contextTagSetByEntryId.get(match.entry.id)
    return tagSet ? tagSet.has(normalizedTag) : false
  }

  getStats(): AppCatalogRegistryStats {
    const byPlatform: Record<AppCatalogPlatform, number> = {
      darwin: 0,
      win32: 0,
      linux: 0,
    }
    const byPrimaryCategory: Partial<Record<AppCatalogCategoryId, number>> = {}
    let activeEntries = 0
    let deprecatedEntries = 0

    for (const entry of this.entries) {
      if (entry.status === 'deprecated') {
        deprecatedEntries += 1
      }
      else {
        activeEntries += 1
      }

      for (const platform of APP_CATALOG_PLATFORMS) {
        if ((entry.weights.platforms[platform] ?? 0) > 0) {
          byPlatform[platform] += 1
        }
      }

      const primary = entry.categories[0]
      byPrimaryCategory[primary] = (byPrimaryCategory[primary] ?? 0) + 1
    }

    return {
      totalEntries: this.entries.length,
      activeEntries,
      deprecatedEntries,
      byPlatform,
      byPrimaryCategory,
    }
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function sanitizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value))
    return undefined
  const filtered = value.filter((item): item is string => isNonEmptyString(item)).map(s => s.trim())
  return filtered.length > 0 ? filtered : undefined
}

function normalizeEntry(raw: unknown): AppPriorCatalogEntry | null {
  if (!raw || typeof raw !== 'object')
    return null
  const obj = raw as Record<string, unknown>

  if (!isNonEmptyString(obj.id) || !isNonEmptyString(obj.canonicalName))
    return null
  if (!Array.isArray(obj.categories) || obj.categories.length === 0)
    return null

  const categories = obj.categories.filter(
    (cat): cat is AppCatalogCategoryId => typeof cat === 'string' && VALID_CATEGORY_SET.has(cat),
  )
  if (categories.length === 0)
    return null

  const rawIds = obj.identifiers
  if (!rawIds || typeof rawIds !== 'object')
    return null
  const idObj = rawIds as Record<string, unknown>

  const darwinRaw = idObj.darwin && typeof idObj.darwin === 'object' ? (idObj.darwin as Record<string, unknown>) : null
  const win32Raw = idObj.win32 && typeof idObj.win32 === 'object' ? (idObj.win32 as Record<string, unknown>) : null
  const linuxRaw = idObj.linux && typeof idObj.linux === 'object' ? (idObj.linux as Record<string, unknown>) : null

  const identifiers: AppPriorCatalogEntry['identifiers'] = {
    ...(darwinRaw
      ? {
          darwin: {
            bundleIds: sanitizeStringArray(darwinRaw.bundleIds),
            appNames: sanitizeStringArray(darwinRaw.appNames),
          },
        }
      : {}),
    ...(win32Raw
      ? {
          win32: {
            aumids: sanitizeStringArray(win32Raw.aumids),
            executables: sanitizeStringArray(win32Raw.executables),
            shortcutNames: sanitizeStringArray(win32Raw.shortcutNames),
          },
        }
      : {}),
    ...(linuxRaw
      ? {
          linux: {
            desktopIds: sanitizeStringArray(linuxRaw.desktopIds),
            binaries: sanitizeStringArray(linuxRaw.binaries),
          },
        }
      : {}),
    commonNeedles: sanitizeStringArray(idObj.commonNeedles),
    excludeNeedles: sanitizeStringArray(idObj.excludeNeedles),
  }

  const rawAliases = obj.aliases
  if (!rawAliases || typeof rawAliases !== 'object')
    return null
  const aliasObj = rawAliases as Record<string, unknown>
  const commonAliases = sanitizeStringArray(aliasObj.common) ?? []

  const rawWeights = obj.weights
  if (!rawWeights || typeof rawWeights !== 'object')
    return null
  const weightObj = rawWeights as Record<string, unknown>
  if (typeof weightObj.globalBase !== 'number' || !Number.isFinite(weightObj.globalBase)) {
    return null
  }

  const rawPlatforms
    = weightObj.platforms && typeof weightObj.platforms === 'object'
      ? (weightObj.platforms as Record<string, unknown>)
      : {}
  const platforms: Partial<Record<AppCatalogPlatform, number>> = {}
  for (const platform of APP_CATALOG_PLATFORMS) {
    const val = rawPlatforms[platform]
    if (typeof val === 'number' && Number.isFinite(val)) {
      platforms[platform] = clampScore(val)
    }
  }

  const regions: Partial<Record<AppRegionBucket, number>> = {}
  if (weightObj.regions && typeof weightObj.regions === 'object') {
    for (const [key, val] of Object.entries(weightObj.regions as Record<string, unknown>)) {
      if (VALID_REGION_SET.has(key) && typeof val === 'number' && Number.isFinite(val)) {
        regions[key as AppRegionBucket] = clampScore(val)
      }
    }
  }

  const personas: Partial<Record<UserPersonaId, number>> = {}
  if (weightObj.personas && typeof weightObj.personas === 'object') {
    for (const [key, val] of Object.entries(weightObj.personas as Record<string, unknown>)) {
      if (VALID_PERSONA_SET.has(key) && typeof val === 'number' && Number.isFinite(val)) {
        personas[key as UserPersonaId] = clampScore(val)
      }
    }
  }

  return {
    id: obj.id.trim(),
    canonicalName: obj.canonicalName.trim(),
    categories: categories as [AppCatalogCategoryId, ...AppCatalogCategoryId[]],
    identifiers,
    aliases: {
      common: commonAliases,
      ...(sanitizeStringArray(aliasObj.zh) ? { zh: sanitizeStringArray(aliasObj.zh) } : {}),
      ...(sanitizeStringArray(aliasObj.ja) ? { ja: sanitizeStringArray(aliasObj.ja) } : {}),
      ...(sanitizeStringArray(aliasObj.ko) ? { ko: sanitizeStringArray(aliasObj.ko) } : {}),
    },
    weights: {
      globalBase: clampScore(weightObj.globalBase),
      platforms,
      ...(Object.keys(regions).length > 0 ? { regions } : {}),
      ...(Object.keys(personas).length > 0 ? { personas } : {}),
    },
    ...(sanitizeStringArray(obj.contextTags) ? { contextTags: sanitizeStringArray(obj.contextTags) } : {}),
    ...(obj.status === 'deprecated' || obj.status === 'active' ? { status: obj.status } : {}),
    ...(isNonEmptyString(obj.replacedBy) ? { replacedBy: obj.replacedBy.trim() } : {}),
  }
}

/**
 * Validates and normalizes an untrusted serialized `AppPriorCatalogPackV1` payload.
 * Returns `null` (fail-closed) when contract metadata or entries are invalid.
 */
export function normalizeAppPriorCatalogPack(input: unknown): AppPriorCatalogPackV1 | null {
  if (!input || typeof input !== 'object')
    return null
  const obj = input as Record<string, unknown>

  if (obj.contractVersion !== 1)
    return null
  if (obj.type !== 'app-prior-catalog')
    return null
  if (obj.schemaVersion !== APP_PRIOR_CATALOG_SCHEMA_VERSION)
    return null
  if (
    !isNonEmptyString(obj.packId)
    || !isNonEmptyString(obj.version)
    || !isNonEmptyString(obj.revision)
    || !isNonEmptyString(obj.lastReviewedAt)
    || !isNonEmptyString(obj.nextReviewDueAt)
    || !isNonEmptyString(obj.createdAt)
  ) {
    return null
  }
  if (
    typeof obj.catalogVersion !== 'number'
    || !Number.isInteger(obj.catalogVersion)
    || obj.catalogVersion < 1
  ) {
    return null
  }
  if (
    typeof obj.reviewCycleDays !== 'number'
    || !Number.isInteger(obj.reviewCycleDays)
    || obj.reviewCycleDays < 1
  ) {
    return null
  }
  if (!Array.isArray(obj.entries) || obj.entries.length === 0)
    return null

  const normalizedEntries: AppPriorCatalogEntry[] = []
  const seenIds = new Set<string>()
  for (const rawEntry of obj.entries) {
    const entry = normalizeEntry(rawEntry)
    if (!entry || seenIds.has(entry.id))
      return null
    seenIds.add(entry.id)
    normalizedEntries.push(entry)
  }

  return {
    contractVersion: 1,
    type: 'app-prior-catalog',
    packId: obj.packId.trim(),
    version: obj.version.trim(),
    catalogVersion: obj.catalogVersion,
    schemaVersion: 1,
    revision: obj.revision.trim(),
    lastReviewedAt: obj.lastReviewedAt.trim(),
    reviewCycleDays: obj.reviewCycleDays,
    nextReviewDueAt: obj.nextReviewDueAt.trim(),
    createdAt: obj.createdAt.trim(),
    entries: normalizedEntries,
  }
}

export function createBuiltinAppPriorCatalogPack(): AppPriorCatalogPackV1 {
  return {
    contractVersion: 1,
    type: 'app-prior-catalog',
    packId: APP_PRIOR_CATALOG_BUILTIN_PACK_ID,
    version: `${APP_PRIOR_CATALOG_META.revision}.${APP_PRIOR_CATALOG_META.catalogVersion}`,
    catalogVersion: APP_PRIOR_CATALOG_META.catalogVersion,
    schemaVersion: APP_PRIOR_CATALOG_SCHEMA_VERSION,
    revision: APP_PRIOR_CATALOG_META.revision,
    lastReviewedAt: APP_PRIOR_CATALOG_META.lastReviewedAt,
    reviewCycleDays: APP_PRIOR_CATALOG_META.reviewCycleDays,
    nextReviewDueAt: APP_PRIOR_CATALOG_META.nextReviewDueAt,
    createdAt: APP_PRIOR_CATALOG_CREATED_AT,
    entries: BUILTIN_APP_PRIOR_CATALOG_ENTRIES,
  }
}

export function createBuiltinAppPriorCatalogRegistry(): AppPriorCatalogRegistry {
  return new AppPriorCatalogRegistry(createBuiltinAppPriorCatalogPack())
}

let activeRegistry: AppPriorCatalogRegistry | null = null
const changeListeners = new Set<AppCatalogRegistryChangeListener>()

export function getActiveAppPriorCatalogRegistry(): AppPriorCatalogRegistry {
  if (!activeRegistry) {
    activeRegistry = createBuiltinAppPriorCatalogRegistry()
  }
  return activeRegistry
}

export function replaceActiveAppPriorCatalogRegistry(
  packOrRegistry: AppPriorCatalogPackV1 | AppPriorCatalogRegistry,
  source: 'builtin' | 'remote' | 'custom' = 'remote',
): AppPriorCatalogRegistry {
  const previous = getActiveAppPriorCatalogRegistry()
  const next
    = packOrRegistry instanceof AppPriorCatalogRegistry
      ? packOrRegistry
      : new AppPriorCatalogRegistry(packOrRegistry)

  activeRegistry = next

  const event: AppCatalogRegistryChangeEvent = {
    previousMeta: previous.meta,
    nextMeta: next.meta,
    source,
    packId: next.pack.packId,
  }

  for (const listener of [...changeListeners]) {
    try {
      listener(event)
    }
    catch {
      // Isolate subscriber errors so hot-swap remains atomic across all consumers.
    }
  }

  return next
}

export function resetActiveAppPriorCatalogRegistry(): AppPriorCatalogRegistry {
  return replaceActiveAppPriorCatalogRegistry(createBuiltinAppPriorCatalogRegistry(), 'builtin')
}

export function subscribeAppPriorCatalogChanges(
  listener: AppCatalogRegistryChangeListener,
): () => void {
  changeListeners.add(listener)
  return () => {
    changeListeners.delete(listener)
  }
}
