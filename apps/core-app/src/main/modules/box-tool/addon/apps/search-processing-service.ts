import type { TuffItem, TuffQuery } from '@talex-touch/utils/core-box'
import type {
  FeatureMatchAlias,
  FeatureMatchResult,
  FeatureSearchToken,
  FeatureSearchTokenSource,
  UserRankingContext
} from '@talex-touch/utils/search'
import type { files as filesSchema } from '../../../../db/schema'
import type { Range } from './highlighting-service'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { startTiming, timingLogger } from '@talex-touch/utils'
import { TuffItemBuilder } from '@talex-touch/utils/core-box'
import { resolveLocalFilePath, toTfileUrl } from '@talex-touch/utils/network'
import {
  buildAppSearchTokens,
  getActiveAppPriorCatalogRegistry,
  matchFeature,
  resolveEffectivePriorScore
} from '@talex-touch/utils/search'
import chalk from 'chalk'
import { pinyin } from 'pinyin-pro'
import type { AppLaunchKind, ScannedAppInfo } from './app-types'
import type { AppToolSourceId } from './app-tool-source-catalog'
import { formatLog, LogStyle, parseStringList } from './app-utils'
import { resolveDisplayName } from './display-name-sync-utils'
import { createLogger } from '../../../../utils/logger'
import { isAppEntryEnabledExtensionMap } from './app-index-metadata'
import {
  checkLocalFileExistsAsync,
  clearAppIconExistenceCache,
  localFileExistsSyncWithCache
} from './app-icon-existence-cache'
import { getAppIconCacheDirs, resolveVersionedAppIconCachePath } from './app-icon-cache'
import { resolveAppSemanticAliases } from './app-semantic-catalog'
import { resolveAppToolSourceIds } from './app-tool-source-catalog'
import { getAppPriorContextService } from './services/app-prior-context-service'

const SLOW_PROCESS_THRESHOLD_MS = 300
const searchProcessingLog = createLogger('AppScanner').child('SearchProcessing')
const ALTERNATE_NAMES_EXTENSION_KEY = 'alternateNames'
const APP_FALLBACK_ICON = 'i-ri-apps-line'
const ADDRESSABLE_ICON_PROTOCOLS = new Set(['http:', 'https:', 'file:', 'tfile:'])

interface ProcessedTuffItem extends TuffItem {
  score: number // 用于排序的内部评分
}

type AppSearchRow = typeof filesSchema.$inferSelect & { extensions: Record<string, string | null> }

interface AppMatchState {
  highlights: Range[]
  score: number
  source: string
  alias?: FeatureMatchAlias
  searchTokens?: FeatureSearchToken[]
  toolSources?: string[]
  priorScore?: number
  priorCategory?: string | null
}

export function isSearchableAppRow(app: AppSearchRow): boolean {
  return isAppEntryEnabledExtensionMap(app.extensions)
}

function buildProcessedAppItem(
  app: AppSearchRow,
  match: AppMatchState,
  resolvedIcon?: ResolvedAppIcon
): ProcessedTuffItem {
  const uniqueId = app.extensions.appIdentity || app.path || app.extensions.bundleId || ''
  const name = app.name
  const displayName = resolveDisplayName(app.displayName, app.name)
  const subtitle = app.extensions.displayPath || app.path
  const rawIconValue = app.extensions.icon ?? ''
  const keywordPath = app.extensions.displayPath || app.path
  const launchKind = (app.extensions.launchKind as AppLaunchKind | null) || 'path'
  const description = app.extensions.description || ''
  const alternateNames = parseStringList(app.extensions[ALTERNATE_NAMES_EXTENSION_KEY])
  const icon =
    resolvedIcon ?? resolveAppIconSync(rawIconValue, app.path, app.extensions.bundleId || '')
  const rawInstalledAt = app.extensions.installedAt ? Number(app.extensions.installedAt) : NaN
  const createdAt =
    Number.isFinite(rawInstalledAt) && rawInstalledAt > 0
      ? new Date(rawInstalledAt).toISOString()
      : app.ctime && app.ctime.getTime() > 0
        ? app.ctime.toISOString()
        : undefined
  const version = app.extensions.version || undefined
  const clampedPriorScore =
    typeof match.priorScore === 'number' && Number.isFinite(match.priorScore)
      ? Math.max(0, Math.min(100, match.priorScore))
      : 0
  const priorCategory =
    typeof match.priorCategory === 'string' && match.priorCategory.trim()
      ? match.priorCategory.trim()
      : undefined
  const isLocalAppPath =
    launchKind === 'path' && Boolean(app.path) && !app.path.startsWith('shell:')
  const isAppBundle = isLocalAppPath && app.path.toLowerCase().endsWith('.app')

  const tuffItem = new TuffItemBuilder(uniqueId, 'application', 'app-provider')
    .setKind('app')
    .setTitle(displayName)
    .setSubtitle(subtitle)
    .setDescription(description)
    .setIcon(icon)
    .setActions([
      {
        id: 'open-app',
        type: 'open',
        label: 'Open',
        primary: true,
        payload: {
          path: app.path
        }
      },
      ...(isAppBundle
        ? [
            {
              id: 'show-package-contents',
              type: 'open' as const,
              label: 'Show Package Contents',
              payload: { path: app.path }
            }
          ]
        : []),
      ...(isLocalAppPath
        ? [
            {
              id: 'get-info',
              type: 'open' as const,
              label: 'Get Info',
              payload: { path: app.path }
            },
            {
              id: 'open-terminal',
              type: 'open' as const,
              label: 'Open in Terminal',
              payload: { path: app.path }
            },
            {
              id: 'copy-file',
              type: 'copy' as const,
              label: 'Copy File',
              payload: { path: app.path }
            },
            {
              id: 'system-share',
              type: 'share' as const,
              label: 'Share',
              payload: { path: app.path }
            }
          ]
        : [])
    ])
    .setMeta({
      app: {
        path: app.path,
        bundleId: app.extensions.bundleId || '',
        identityKind: app.extensions.identityKind || '',
        launchKind,
        launchTarget: app.extensions.launchTarget || app.path,
        launchArgs: app.extensions.launchArgs || '',
        workingDirectory: app.extensions.workingDirectory || '',
        displayPath: app.extensions.displayPath || '',
        ...(version ? { version } : {}),
        ...(createdAt ? { createdAt } : {})
      },
      extension: {
        matchResult: match.highlights,
        matchAlias: match.alias
          ? {
              text: match.alias.text,
              matchResult: match.alias.matchRanges
            }
          : undefined,
        searchTokens: match.searchTokens,
        source: match.source,
        toolSources: match.toolSources,
        ...(clampedPriorScore > 0 ? { priorScore: clampedPriorScore } : {}),
        ...(priorCategory ? { priorCategory } : {}),
        keyWords: [
          ...new Set([displayName, name, ...alternateNames, deriveAppFileName(keywordPath)])
        ].filter(Boolean)
      }
    })
    .setScoring({
      final: match.score
    })
    .build()

  return { ...tuffItem, score: match.score }
}

type ResolvedAppIcon = { type: 'url' | 'class'; value: string; colorful?: boolean }

export { clearAppIconExistenceCache }

function collectMigratedAppIconCandidates(filePath: string): string[] {
  const normalizedPath = filePath.replace(/\\/g, '/')
  const match = /\/app-icons\/([^/]+)\/([^/]+)$/.exec(normalizedPath)
  if (!match?.[1] || !match[2]) return []
  return getAppIconCacheDirs(match[1]).map((cacheDir) => path.join(cacheDir, match[2]!))
}

async function resolveMigratedAppIconCachePathAsync(filePath: string): Promise<string | null> {
  for (const candidatePath of collectMigratedAppIconCandidates(filePath)) {
    if (await checkLocalFileExistsAsync(candidatePath)) return candidatePath
  }
  return null
}

function resolveMigratedAppIconCachePathSync(filePath: string): string | null {
  for (const candidatePath of collectMigratedAppIconCandidates(filePath)) {
    if (localFileExistsSyncWithCache(candidatePath)) return candidatePath
  }
  return null
}

async function resolveExistingVersionedAppIconCachePathAsync(
  appPath: string,
  bundleId: string
): Promise<string | null> {
  const cachePath = resolveVersionedAppIconCachePath(appPath, bundleId)
  if (!cachePath) return null
  return (await checkLocalFileExistsAsync(cachePath)) ? cachePath : null
}

function resolveExistingVersionedAppIconCachePathSync(
  appPath: string,
  bundleId: string
): string | null {
  const cachePath = resolveVersionedAppIconCachePath(appPath, bundleId)
  if (!cachePath) return null
  return localFileExistsSyncWithCache(cachePath) ? cachePath : null
}

function isAddressableIconUrl(value: string): boolean {
  try {
    return ADDRESSABLE_ICON_PROTOCOLS.has(new URL(value).protocol)
  } catch {
    return false
  }
}

/**
 * Search hot-path icon resolver: zero synchronous `fs.existsSync()` calls; uses the bounded TTL
 * existence cache populated asynchronously via `fs.promises.access`.
 */
async function resolveAppIcon(
  rawIconValue: string,
  appPath: string,
  bundleId: string
): Promise<ResolvedAppIcon> {
  const iconValue = rawIconValue.trim()

  if (iconValue.startsWith('data:')) {
    return { type: 'url', value: iconValue, colorful: true }
  }

  if (iconValue.startsWith('tfile:')) {
    return { type: 'url', value: iconValue, colorful: true }
  }

  const localPath = resolveLocalFilePath(iconValue)
  if (localPath) {
    if (await checkLocalFileExistsAsync(localPath)) {
      return { type: 'url', value: toTfileUrl(localPath), colorful: true }
    }

    const recoveredIconPath =
      (await resolveMigratedAppIconCachePathAsync(localPath)) ??
      (await resolveExistingVersionedAppIconCachePathAsync(appPath, bundleId))
    return recoveredIconPath
      ? { type: 'url', value: toTfileUrl(recoveredIconPath), colorful: true }
      : { type: 'class', value: APP_FALLBACK_ICON }
  }

  if (iconValue && isAddressableIconUrl(iconValue)) {
    return { type: 'url', value: iconValue, colorful: true }
  }

  const recoveredIconPath = await resolveExistingVersionedAppIconCachePathAsync(appPath, bundleId)
  return recoveredIconPath
    ? { type: 'url', value: toTfileUrl(recoveredIconPath), colorful: true }
    : { type: 'class', value: APP_FALLBACK_ICON }
}

/**
 * Synchronous icon resolver for non-keystroke recommendation mapping; checks the async-warmed TTL
 * cache first and falls back only on a cold cache miss.
 */
function resolveAppIconSync(
  rawIconValue: string,
  appPath: string,
  bundleId: string
): ResolvedAppIcon {
  const iconValue = rawIconValue.trim()

  if (iconValue.startsWith('data:')) {
    return { type: 'url', value: iconValue, colorful: true }
  }

  if (iconValue.startsWith('tfile:')) {
    return { type: 'url', value: iconValue, colorful: true }
  }

  const localPath = resolveLocalFilePath(iconValue)
  if (localPath) {
    if (localFileExistsSyncWithCache(localPath)) {
      return { type: 'url', value: toTfileUrl(localPath), colorful: true }
    }

    const recoveredIconPath =
      resolveMigratedAppIconCachePathSync(localPath) ??
      resolveExistingVersionedAppIconCachePathSync(appPath, bundleId)
    return recoveredIconPath
      ? { type: 'url', value: toTfileUrl(recoveredIconPath), colorful: true }
      : { type: 'class', value: APP_FALLBACK_ICON }
  }

  if (iconValue && isAddressableIconUrl(iconValue)) {
    return { type: 'url', value: iconValue, colorful: true }
  }

  const recoveredIconPath = resolveExistingVersionedAppIconCachePathSync(appPath, bundleId)
  return recoveredIconPath
    ? { type: 'url', value: toTfileUrl(recoveredIconPath), colorful: true }
    : { type: 'class', value: APP_FALLBACK_ICON }
}

/**
 * Asynchronously warms the bounded icon-existence cache for a loaded app catalog so per-keystroke
 * searches resolve icons from memory without disk probes.
 */
export async function warmAppIconExistenceCache(apps: readonly AppSearchRow[]): Promise<void> {
  const batchSize = 16
  for (let index = 0; index < apps.length; index += batchSize) {
    const slice = apps.slice(index, index + batchSize)
    await Promise.all(
      slice.map((app) =>
        resolveAppIcon(app.extensions.icon ?? '', app.path, app.extensions.bundleId || '').catch(
          () => undefined
        )
      )
    )
  }
}

function getPinyinSyllables(text: string): string[] {
  return pinyin(text, { toneType: 'none' })
    .split(/\s+/)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
}

function basenameAny(filePath: string): string {
  const value = filePath.trim()
  if (!value) return ''

  const parts = value.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || value
}

function deriveAppFileName(filePath: string): string {
  const baseName = basenameAny(filePath)
  return baseName.replace(/\.(app|exe|lnk|desktop)$/i, '')
}

function normalizeAppMatchScore(score: number): number {
  if (!Number.isFinite(score)) return 0
  return Math.max(0, Math.min(1, score / 1000))
}

function resolveAppMatchSource(result: FeatureMatchResult): string {
  if (result.matchedTokenSource) {
    return mapTokenSourceToAppMatchSource(result.matchedTokenSource, result.matchType)
  }

  if (result.matchRanges.length > 0) {
    return result.matchType === 'fuzzy' ? 'name-fuzzy' : 'name'
  }

  return result.matchType === 'fuzzy' ? 'name-fuzzy' : 'description'
}

function mapTokenSourceToAppMatchSource(
  source: FeatureSearchTokenSource,
  matchType: FeatureMatchResult['matchType']
): string {
  switch (source) {
    case 'title':
    case 'name':
    case 'pinyin':
      return matchType === 'fuzzy' ? 'name-fuzzy' : 'name'
    case 'initials':
      return 'initials'
    case 'alternate-name':
      return 'alternate-name'
    case 'alternate-initials':
      return 'alternate-initials'
    case 'alias':
      return 'alias'
    case 'description':
      return 'description'
    case 'path':
    case 'displayPath':
    case 'fileName':
    case 'bundleId':
    case 'appIdentity':
    case 'launchTarget':
      return 'path'
    default:
      return 'token'
  }
}

export function mapAppsToRecommendationItems(apps: AppSearchRow[]): ProcessedTuffItem[] {
  return apps.filter(isSearchableAppRow).map((app) =>
    buildProcessedAppItem(app, {
      highlights: [],
      score: 0,
      source: 'recommendation'
    })
  )
}

interface AppSearchDerivedInput {
  name: string
  displayName: string
  alternateNames: string[]
  aliasList: string[]
  path: string
  displayPath: string
  fileName: string
  bundleId: string
  appIdentity: string
  launchTarget: string
  description: string
  priorProfileSignature: string
  catalogVersion: string
  priorContext: UserRankingContext
}

interface AppSearchDerived {
  toolSourceIds: AppToolSourceId[]
  searchTokens: FeatureSearchToken[]
  priorScore: number
  priorCategory: string | null
}

// Query-independent per-app derivation (catalog scans, pinyin expansion, token
// build, Stage-1 prior score) memoized on content + catalog/profile signature so
// repeated keystrokes reuse it; fileName derives from displayPath/path/name so
// the key omits it.
const APP_SEARCH_DERIVED_CACHE_LIMIT = 512
const DERIVED_KEY_FIELD_SEP = '\u0001'
const DERIVED_KEY_LIST_SEP = '\u0002'
const appSearchDerivedCache = new Map<string, AppSearchDerived>()

export function clearAppSearchDerivedCache(): void {
  appSearchDerivedCache.clear()
}

function buildAppSearchDerivedKey(input: AppSearchDerivedInput): string {
  return [
    input.name,
    input.displayName,
    input.alternateNames.join(DERIVED_KEY_LIST_SEP),
    input.aliasList.join(DERIVED_KEY_LIST_SEP),
    input.path,
    input.displayPath,
    input.bundleId,
    input.appIdentity,
    input.launchTarget,
    input.description,
    input.catalogVersion,
    input.priorProfileSignature
  ].join(DERIVED_KEY_FIELD_SEP)
}

function resolveAppSearchDerived(input: AppSearchDerivedInput): AppSearchDerived {
  const cacheKey = buildAppSearchDerivedKey(input)
  const cached = appSearchDerivedCache.get(cacheKey)
  if (cached) {
    appSearchDerivedCache.delete(cacheKey)
    appSearchDerivedCache.set(cacheKey, cached)
    return cached
  }

  const catalogInput = {
    name: input.name,
    displayName: input.displayName,
    alternateNames: input.alternateNames,
    path: input.path,
    displayPath: input.displayPath,
    fileName: input.fileName,
    bundleId: input.bundleId,
    appIdentity: input.appIdentity,
    launchTarget: input.launchTarget,
    description: input.description
  }
  const semanticAliases = resolveAppSemanticAliases(catalogInput)
  const toolSourceIds = resolveAppToolSourceIds(catalogInput)
  let priorScore = 0
  let priorCategory: string | null = null
  if (input.priorContext.priorEnabled !== false) {
    const registry = getActiveAppPriorCatalogRegistry()
    const match = registry.resolveMatch(catalogInput, input.priorContext.platform)
    if (match) {
      const rawScore = resolveEffectivePriorScore(match.entry, input.priorContext)
      priorScore = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, rawScore)) : 0
      priorCategory = match.entry.categories[0] ?? null
    }
  }
  const searchTokens = buildAppSearchTokens(
    {
      title: input.displayName,
      name: input.name,
      alternateNames: input.alternateNames,
      aliases: [...input.aliasList, ...semanticAliases],
      path: input.path,
      displayPath: input.displayPath,
      fileName: input.fileName,
      bundleId: input.bundleId,
      appIdentity: input.appIdentity,
      launchTarget: input.launchTarget,
      description: input.description
    },
    {
      getSyllables: getPinyinSyllables,
      onError: (error) =>
        searchProcessingLog.warn('Failed to generate app pinyin tokens', { error })
    }
  )

  const derived: AppSearchDerived = { toolSourceIds, searchTokens, priorScore, priorCategory }
  appSearchDerivedCache.set(cacheKey, derived)
  if (appSearchDerivedCache.size > APP_SEARCH_DERIVED_CACHE_LIMIT) {
    const oldestKey = appSearchDerivedCache.keys().next().value
    if (oldestKey !== undefined) appSearchDerivedCache.delete(oldestKey)
  }
  return derived
}

export async function processSearchResults(
  apps: AppSearchRow[],
  query: TuffQuery,
  isFuzzySearch: boolean,
  /**
   * Every alias one app should be searchable under, already folded across the keys an alias can
   * be written against. The map lives in `AppUserAliasService`, which owns that fold - passing it
   * raw meant this function re-implemented the key precedence and could drift from it.
   */
  resolveAliases: (app: Pick<ScannedAppInfo, 'bundleId' | 'stableId' | 'path'>) => string[]
): Promise<ProcessedTuffItem[]> {
  const processStart = startTiming()
  const queryText = query.text.trim()
  const priorContextService = getAppPriorContextService()
  const priorContext = priorContextService.getContext()
  const priorProfileSignature = priorContextService.getProfileSignature()
  const catalogVersion = String(getActiveAppPriorCatalogRegistry().meta.catalogVersion)
  const matchedCandidates: Array<{ app: AppSearchRow; match: AppMatchState }> = []

  for (const app of apps) {
    if (!isSearchableAppRow(app)) {
      continue
    }

    const name = app.name
    const displayName = resolveDisplayName(app.displayName, app.name)
    const alternateNames = parseStringList(app.extensions[ALTERNATE_NAMES_EXTENSION_KEY])
    const appIdentity = app.extensions.appIdentity || ''
    const aliasList = resolveAliases({
      bundleId: app.extensions.bundleId || '',
      stableId: appIdentity,
      path: app.path
    })
    const displayPath = app.extensions.displayPath || app.path
    const description = app.extensions.description || ''
    const derived = resolveAppSearchDerived({
      name,
      displayName,
      alternateNames,
      aliasList,
      path: app.path,
      displayPath,
      fileName: deriveAppFileName(displayPath || app.path || name),
      bundleId: app.extensions.bundleId || '',
      appIdentity,
      launchTarget: app.extensions.launchTarget || app.path,
      description,
      priorProfileSignature,
      catalogVersion,
      priorContext
    })

    const result = matchFeature({
      title: displayName,
      desc: description,
      searchTokens: derived.searchTokens,
      query: queryText,
      enableFuzzy: isFuzzySearch
    })

    if (!result.matched) {
      continue
    }

    matchedCandidates.push({
      app,
      match: {
        highlights: result.matchRanges,
        alias: result.matchedAlias,
        score: normalizeAppMatchScore(result.score),
        source: resolveAppMatchSource(result),
        searchTokens: derived.searchTokens,
        toolSources: derived.toolSourceIds,
        priorScore: derived.priorScore,
        priorCategory: derived.priorCategory
      }
    })
  }

  const resolvedIcons = await Promise.all(
    matchedCandidates.map(({ app }) =>
      resolveAppIcon(app.extensions.icon ?? '', app.path, app.extensions.bundleId || '')
    )
  )
  const processedItems: ProcessedTuffItem[] = matchedCandidates.map(({ app, match }, index) =>
    buildProcessedAppItem(app, match, resolvedIcons[index])
  )

  // 结果按分数降序排序
  const sortedResults = processedItems.sort((a, b) => b.score - a.score)

  const durationMs = performance.now() - processStart
  if (durationMs > SLOW_PROCESS_THRESHOLD_MS) {
    timingLogger.print(
      'SearchProcessor:PostProcess',
      durationMs,
      {
        message: `Slow post-processing: ${chalk.green(sortedResults.length)} / ${chalk.cyan(
          apps.length
        )} items processed`,
        style: 'warning',
        unit: 's',
        precision: 2,
        suffix: ''
      },
      {
        logThresholds: { none: SLOW_PROCESS_THRESHOLD_MS, info: 600, warn: 1200 },
        formatter: (entry) =>
          formatLog(
            'SearchProcessor',
            `${entry.meta?.message ?? 'Post-processing'} in ${chalk.cyan(
              (entry.durationMs / 1000).toFixed(2)
            )}s`,
            LogStyle.warning
          ),
        logger: (message) => searchProcessingLog.warn(message)
      }
    )
  }

  return sortedResults
}
