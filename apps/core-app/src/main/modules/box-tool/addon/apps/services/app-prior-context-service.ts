import type {
  AppCatalogMatchInput,
  AppCatalogPlatform,
  AppPriorCatalogEntry,
  AppRegionBucket,
  RegionWeightVector,
  UserPersonaId,
  UserPersonaProfile,
  UserRankingContext
} from '@talex-touch/utils/search'
import { createRequire } from 'node:module'
import process from 'node:process'
import {
  APP_REGION_BUCKETS,
  USER_PERSONA_IDS,
  countRegionalSignatureApps,
  formatRegionMixSignature,
  getActiveAppPriorCatalogRegistry,
  inferPersonaProfile,
  inferRegionMix
} from '@talex-touch/utils/search'

const VALID_REGION_SET: ReadonlySet<string> = new Set(APP_REGION_BUCKETS)
const VALID_PERSONA_SET: ReadonlySet<string> = new Set(USER_PERSONA_IDS)
const MAX_EXPLICIT_PERSONAS = 2

export const APP_PRIOR_RANKING_ENV_KEY = 'TUFF_APP_PRIOR_RANKING_ENABLED'

/**
 * Narrow structural contract for user ranking preferences read from `app-setting` (`search.ranking`)
 * so main-process ranking code stays decoupled from renderer/entity schema changes.
 */
export interface AppRankingPreferences {
  priorEnabled: boolean
  region: 'auto' | AppRegionBucket
  personas: UserPersonaId[]
  catalogAutoUpdate: boolean
}

interface RawAppSettingRankingShape {
  search?: {
    ranking?: {
      priorEnabled?: unknown
      region?: unknown
      personas?: unknown
      catalogAutoUpdate?: unknown
    } | null
  } | null
}

export const DEFAULT_APP_RANKING_PREFERENCES: Readonly<AppRankingPreferences> = Object.freeze({
  priorEnabled: true,
  region: 'auto',
  personas: [],
  catalogAutoUpdate: true
})

export interface AppPriorContextSnapshot {
  context: UserRankingContext
  preferences: AppRankingPreferences
  detectedRegion: AppRegionBucket
  autoRegionMix: RegionWeightVector
  personaProfile: UserPersonaProfile
  autoPersonaProfile: UserPersonaProfile
  profileSignature: string
  catalogVersion: number
  catalogPackId: string
  matchedAppCount: number
  totalAppCount: number
}

export interface AppPriorContextChangeEvent {
  previousSignature: string
  nextSignature: string
  context: UserRankingContext
}

export type AppPriorContextChangeListener = (event: AppPriorContextChangeEvent) => void

export interface AppPriorSettingStoreAdapter {
  read?: () => unknown
  subscribe?: (listener: (value: unknown) => void) => () => void
}

export interface AppPriorContextServiceDeps {
  getPlatform?: () => NodeJS.Platform
  getCountryCode?: () => string | null | undefined
  getTimeZone?: () => string | null | undefined
  getLocale?: () => string | null | undefined
  getSystemLocale?: () => string | null | undefined
  getEnv?: (key: string) => string | undefined
  readAppSetting?: () => unknown
  subscribeAppSetting?: (listener: (value: unknown) => void) => () => void
}

export function normalizeAppCatalogPlatform(platform: NodeJS.Platform): AppCatalogPlatform {
  if (platform === 'darwin' || platform === 'win32' || platform === 'linux') {
    return platform
  }
  return 'linux'
}

export function normalizeAppRankingPreferences(
  raw: unknown,
  base: AppRankingPreferences = DEFAULT_APP_RANKING_PREFERENCES
): AppRankingPreferences {
  if (!raw || typeof raw !== 'object') {
    return {
      priorEnabled: base.priorEnabled,
      region: base.region,
      personas: [...base.personas],
      catalogAutoUpdate: base.catalogAutoUpdate
    }
  }

  const record = raw as Record<string, unknown>
  const priorEnabled =
    typeof record.priorEnabled === 'boolean' ? record.priorEnabled : base.priorEnabled

  let region: 'auto' | AppRegionBucket = base.region
  if (record.region === 'auto') {
    region = 'auto'
  } else if (typeof record.region === 'string' && VALID_REGION_SET.has(record.region)) {
    region = record.region as AppRegionBucket
  }

  let personas: UserPersonaId[] = [...base.personas]
  if (Array.isArray(record.personas)) {
    const validUnique: UserPersonaId[] = []
    for (const item of record.personas) {
      if (
        typeof item === 'string' &&
        VALID_PERSONA_SET.has(item) &&
        !validUnique.includes(item as UserPersonaId)
      ) {
        validUnique.push(item as UserPersonaId)
        if (validUnique.length >= MAX_EXPLICIT_PERSONAS) break
      }
    }
    personas = validUnique
  }

  const catalogAutoUpdate =
    typeof record.catalogAutoUpdate === 'boolean'
      ? record.catalogAutoUpdate
      : base.catalogAutoUpdate

  return {
    priorEnabled,
    region,
    personas,
    catalogAutoUpdate
  }
}

function extractRankingPreferencesFromAppSetting(rawSetting: unknown): AppRankingPreferences {
  if (!rawSetting || typeof rawSetting !== 'object') {
    return normalizeAppRankingPreferences(null)
  }
  const shape = rawSetting as RawAppSettingRankingShape
  return normalizeAppRankingPreferences(shape.search?.ranking)
}

interface ElectronLocaleAppLike {
  getLocaleCountryCode?: () => string
  getSystemLocale?: () => string
  getLocale?: () => string
}

let cachedElectronApp: ElectronLocaleAppLike | null | undefined

/**
 * Resolves Electron's `app` lazily only inside an Electron runtime (`process.versions.electron`).
 * A static `import 'electron'` in a leaf service would execute `node_modules/electron/index.js`
 * (which attempts to locate/download the Electron binary) in pure Node/Vitest suites that do not
 * mock `'electron'`.
 */
function getElectronApp(): ElectronLocaleAppLike | null {
  if (cachedElectronApp !== undefined) return cachedElectronApp
  if (!process.versions?.electron) {
    cachedElectronApp = null
    return null
  }
  try {
    const nodeRequire = createRequire(import.meta.url)
    const candidate = (nodeRequire('electron') as { app?: ElectronLocaleAppLike } | undefined)?.app
    cachedElectronApp = candidate && typeof candidate === 'object' ? candidate : null
  } catch {
    cachedElectronApp = null
  }
  return cachedElectronApp
}

export function safeAppGetLocaleCountryCode(): string | null {
  try {
    const electronApp = getElectronApp()
    if (typeof electronApp?.getLocaleCountryCode === 'function') {
      const value = electronApp.getLocaleCountryCode()
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  } catch {
    // Electron app may not be initialized in unit tests or early boot.
  }
  return null
}

function safeAppGetSystemLocale(): string | null {
  try {
    const electronApp = getElectronApp()
    if (typeof electronApp?.getSystemLocale === 'function') {
      const value = electronApp.getSystemLocale()
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  } catch {
    // Ignore when Electron app is unavailable.
  }
  return null
}

function safeAppGetLocale(): string | null {
  try {
    const electronApp = getElectronApp()
    if (typeof electronApp?.getLocale === 'function') {
      const value = electronApp.getLocale()
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  } catch {
    // Fall back to Intl below.
  }
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale
    return typeof locale === 'string' && locale.trim() ? locale.trim() : null
  } catch {
    return null
  }
}

function safeGetTimeZone(): string | null {
  try {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return typeof timeZone === 'string' && timeZone.trim() ? timeZone.trim() : null
  } catch {
    return null
  }
}

function resolvePrimaryRegionBucket(regions: RegionWeightVector): AppRegionBucket {
  let bestBucket: AppRegionBucket = 'GLOBAL'
  let bestWeight = -1
  for (const [bucket, weight] of Object.entries(regions) as Array<
    [AppRegionBucket, number | undefined]
  >) {
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) continue
    if (weight > bestWeight) {
      bestWeight = weight
      bestBucket = bucket
    }
  }
  return bestBucket
}

function readPositiveUsageCount(
  usageCounts: Readonly<Record<string, number>> | ReadonlyMap<string, number> | null | undefined,
  key: string | null | undefined
): number {
  if (!usageCounts || !key) return 0
  const raw =
    usageCounts instanceof Map
      ? usageCounts.get(key)
      : (usageCounts as Readonly<Record<string, number>>)[key]
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0
}

/**
 * 100% local resolver for platform, region mix, and user persona profile feeding Stage-1 app prior
 * ranking. Never performs network calls and never logs installed apps or user fingerprints.
 */
export interface AppPriorSystemSignalAdapter {
  getPlatform?: () => NodeJS.Platform
  getCountryCode?: () => string | null | undefined
  getTimeZone?: () => string | null | undefined
  getLocale?: () => string | null | undefined
  getSystemLocale?: () => string | null | undefined
}

export class AppPriorContextService {
  private getPlatformFn: () => NodeJS.Platform
  private getCountryCodeFn: () => string | null | undefined
  private getTimeZoneFn: () => string | null | undefined
  private getLocaleFn: () => string | null | undefined
  private getSystemLocaleFn: () => string | null | undefined
  private readonly getEnvFn: (key: string) => string | undefined

  private cachedPlatform: AppCatalogPlatform
  private cachedCountryCode: string | null
  private cachedTimeZone: string | null
  private cachedLocale: string | null
  private cachedSystemLocale: string | null

  private preferences: AppRankingPreferences
  private matchedEntries: AppPriorCatalogEntry[] = []
  private executedWeightsByEntryId = new Map<string, number>()
  private installedRegionalAppCounts: Partial<Record<AppRegionBucket, number>> = {}
  private matchedAppCount = 0
  private totalAppCount = 0

  private autoRegionMix: RegionWeightVector = { GLOBAL: 1 }
  private effectiveRegionMix: RegionWeightVector = { GLOBAL: 1 }
  private autoPersonaProfile: UserPersonaProfile
  private effectivePersonaProfile: UserPersonaProfile
  private cachedBaseSignature = ''

  private readonly listeners = new Set<AppPriorContextChangeListener>()
  private unsubscribeAppSetting: (() => void) | null = null

  constructor(deps: AppPriorContextServiceDeps = {}) {
    this.getPlatformFn = deps.getPlatform ?? (() => process.platform)
    this.getCountryCodeFn = deps.getCountryCode ?? safeAppGetLocaleCountryCode
    this.getTimeZoneFn = deps.getTimeZone ?? safeGetTimeZone
    this.getLocaleFn = deps.getLocale ?? safeAppGetLocale
    this.getSystemLocaleFn = deps.getSystemLocale ?? safeAppGetSystemLocale
    this.getEnvFn = deps.getEnv ?? ((key) => process.env[key])

    this.cachedPlatform = normalizeAppCatalogPlatform(this.getPlatformFn())
    this.cachedCountryCode = this.getCountryCodeFn()?.trim() || null
    this.cachedTimeZone = this.getTimeZoneFn()?.trim() || null
    this.cachedLocale = this.getLocaleFn()?.trim() || null
    this.cachedSystemLocale = this.getSystemLocaleFn()?.trim() || null

    this.preferences = normalizeAppRankingPreferences(null)
    this.autoPersonaProfile = inferPersonaProfile([])
    this.effectivePersonaProfile = this.autoPersonaProfile

    if (deps.readAppSetting || deps.subscribeAppSetting) {
      this.connectAppSettingStore({
        read: deps.readAppSetting,
        subscribe: deps.subscribeAppSetting
      })
    } else {
      this.recomputeDerivedState()
    }
  }

  connectAppSettingStore(store: AppPriorSettingStoreAdapter): void {
    this.unsubscribeAppSetting?.()
    this.unsubscribeAppSetting = null

    if (typeof store.read === 'function') {
      try {
        const raw = store.read()
        this.applyAppSettingSnapshot(raw)
      } catch {
        this.recomputeDerivedState()
      }
    } else {
      this.recomputeDerivedState()
    }

    if (typeof store.subscribe === 'function') {
      try {
        this.unsubscribeAppSetting = store.subscribe((nextSetting) => {
          this.applyAppSettingSnapshot(nextSetting)
        })
      } catch {
        this.unsubscribeAppSetting = null
      }
    }
  }

  applyAppSettingSnapshot(rawSetting: unknown): boolean {
    const previousSignature = this.getProfileSignature()
    this.preferences = extractRankingPreferencesFromAppSetting(rawSetting)
    this.recomputeDerivedState()
    return this.notifyIfSignatureChanged(previousSignature)
  }

  connectSystemSignals(adapter: AppPriorSystemSignalAdapter): boolean {
    if (adapter.getPlatform) this.getPlatformFn = adapter.getPlatform
    if (adapter.getCountryCode) this.getCountryCodeFn = adapter.getCountryCode
    if (adapter.getTimeZone) this.getTimeZoneFn = adapter.getTimeZone
    if (adapter.getLocale) this.getLocaleFn = adapter.getLocale
    if (adapter.getSystemLocale) this.getSystemLocaleFn = adapter.getSystemLocale
    return this.refreshSystemSignals()
  }

  refreshSystemSignals(): boolean {
    const previousSignature = this.getProfileSignature()
    this.cachedPlatform = normalizeAppCatalogPlatform(this.getPlatformFn())
    this.cachedCountryCode = this.getCountryCodeFn()?.trim() || null
    this.cachedTimeZone = this.getTimeZoneFn()?.trim() || null
    this.cachedLocale = this.getLocaleFn()?.trim() || null
    this.cachedSystemLocale = this.getSystemLocaleFn()?.trim() || null
    this.recomputeDerivedState()
    return this.notifyIfSignatureChanged(previousSignature)
  }

  isPriorEnabled(): boolean {
    if (this.getEnvFn(APP_PRIOR_RANKING_ENV_KEY) === '0') {
      return false
    }
    return this.preferences.priorEnabled
  }

  getPreferences(): AppRankingPreferences {
    return {
      priorEnabled: this.preferences.priorEnabled,
      region: this.preferences.region,
      personas: [...this.preferences.personas],
      catalogAutoUpdate: this.preferences.catalogAutoUpdate
    }
  }

  setPreferences(partial: Partial<AppRankingPreferences>): AppRankingPreferences {
    const previousSignature = this.getProfileSignature()
    this.preferences = normalizeAppRankingPreferences(
      {
        ...this.preferences,
        ...partial
      },
      this.preferences
    )
    this.recomputeDerivedState()
    this.notifyIfSignatureChanged(previousSignature)
    return this.getPreferences()
  }

  updateInstalledAppsSnapshot(
    apps: readonly AppCatalogMatchInput[],
    usageCounts?: Readonly<Record<string, number>> | ReadonlyMap<string, number> | null
  ): boolean {
    const previousSignature = this.getProfileSignature()
    const registry = getActiveAppPriorCatalogRegistry()
    const uniqueEntries: AppPriorCatalogEntry[] = []
    const seenIds = new Set<string>()
    const executedWeights = new Map<string, number>()
    let matchedCount = 0

    for (const app of apps) {
      const match = registry.resolveMatch(app, this.cachedPlatform)
      if (!match) continue

      matchedCount += 1
      const entry = match.entry
      if (!seenIds.has(entry.id)) {
        seenIds.add(entry.id)
        uniqueEntries.push(entry)
      }

      if (usageCounts) {
        const directWeight = readPositiveUsageCount(usageCounts, entry.id)
        if (directWeight > 0) {
          executedWeights.set(entry.id, Math.max(executedWeights.get(entry.id) ?? 0, directWeight))
        } else {
          const identityCandidates = [
            app.bundleId,
            app.stableId,
            app.uniqueId,
            app.appIdentity,
            app.path,
            app.aumid,
            app.desktopId
          ]
          let appUsage = 0
          for (const candidate of identityCandidates) {
            const candidateWeight = readPositiveUsageCount(usageCounts, candidate)
            if (candidateWeight > appUsage) {
              appUsage = candidateWeight
            }
          }
          if (appUsage > 0) {
            executedWeights.set(entry.id, (executedWeights.get(entry.id) ?? 0) + appUsage)
          }
        }
      }
    }

    this.matchedEntries = uniqueEntries
    this.executedWeightsByEntryId = executedWeights
    this.installedRegionalAppCounts = countRegionalSignatureApps(uniqueEntries)
    this.matchedAppCount = matchedCount
    this.totalAppCount = apps.length

    this.recomputeDerivedState()
    return this.notifyIfSignatureChanged(previousSignature)
  }

  getContext(): UserRankingContext {
    return {
      platform: this.cachedPlatform,
      regions: { ...this.effectiveRegionMix },
      personas: { ...this.effectivePersonaProfile.weights },
      priorEnabled: this.isPriorEnabled()
    }
  }

  getProfileSignature(): string {
    const registry = getActiveAppPriorCatalogRegistry()
    const enabledBit = this.isPriorEnabled() ? '1' : '0'
    return `v${registry.meta.catalogVersion}|${registry.pack.packId}|${enabledBit}|${this.cachedBaseSignature}`
  }

  getSnapshot(): AppPriorContextSnapshot {
    const registry = getActiveAppPriorCatalogRegistry()
    return {
      context: this.getContext(),
      preferences: this.getPreferences(),
      detectedRegion: resolvePrimaryRegionBucket(this.autoRegionMix),
      autoRegionMix: { ...this.autoRegionMix },
      personaProfile: {
        ...this.effectivePersonaProfile,
        weights: { ...this.effectivePersonaProfile.weights },
        activePersonas: [...this.effectivePersonaProfile.activePersonas]
      },
      autoPersonaProfile: {
        ...this.autoPersonaProfile,
        weights: { ...this.autoPersonaProfile.weights },
        activePersonas: [...this.autoPersonaProfile.activePersonas]
      },
      profileSignature: this.getProfileSignature(),
      catalogVersion: registry.meta.catalogVersion,
      catalogPackId: registry.pack.packId,
      matchedAppCount: this.matchedAppCount,
      totalAppCount: this.totalAppCount
    }
  }

  subscribe(listener: AppPriorContextChangeListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  dispose(): void {
    this.unsubscribeAppSetting?.()
    this.unsubscribeAppSetting = null
    this.listeners.clear()
  }

  private recomputeDerivedState(): void {
    this.autoRegionMix = inferRegionMix({
      explicitRegion: 'auto',
      countryCode: this.cachedCountryCode,
      timeZone: this.cachedTimeZone,
      locale: this.cachedLocale,
      systemLocale: this.cachedSystemLocale,
      installedRegionalAppCounts: this.installedRegionalAppCounts
    })

    this.effectiveRegionMix =
      this.preferences.region === 'auto'
        ? this.autoRegionMix
        : inferRegionMix({
            explicitRegion: this.preferences.region,
            countryCode: this.cachedCountryCode,
            timeZone: this.cachedTimeZone,
            locale: this.cachedLocale,
            systemLocale: this.cachedSystemLocale,
            installedRegionalAppCounts: this.installedRegionalAppCounts
          })

    this.autoPersonaProfile = inferPersonaProfile(
      this.matchedEntries,
      this.executedWeightsByEntryId,
      null
    )

    this.effectivePersonaProfile =
      this.preferences.personas.length > 0
        ? inferPersonaProfile(
            this.matchedEntries,
            this.executedWeightsByEntryId,
            this.preferences.personas
          )
        : this.autoPersonaProfile

    this.cachedBaseSignature = [
      this.cachedPlatform,
      formatRegionMixSignature(this.effectiveRegionMix),
      this.effectivePersonaProfile.signature
    ].join('|')
  }

  private notifyIfSignatureChanged(previousSignature: string): boolean {
    const nextSignature = this.getProfileSignature()
    if (previousSignature === nextSignature) {
      return false
    }

    const event: AppPriorContextChangeEvent = {
      previousSignature,
      nextSignature,
      context: this.getContext()
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch {
        // Isolate subscriber errors so ranking profile updates stay atomic.
      }
    }
    return true
  }
}

let singletonAppPriorContextService: AppPriorContextService | null = null

export function getAppPriorContextService(): AppPriorContextService {
  if (!singletonAppPriorContextService) {
    singletonAppPriorContextService = new AppPriorContextService()
  }
  return singletonAppPriorContextService
}

export function resetAppPriorContextServiceForTesting(): void {
  singletonAppPriorContextService?.dispose()
  singletonAppPriorContextService = null
}
