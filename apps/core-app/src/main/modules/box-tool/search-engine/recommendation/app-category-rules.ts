import type {
  AppCatalogContextTag,
  AppCatalogMatchInput,
  AppCatalogMatchResult,
  AppPriorCatalogEntry,
  AppPriorCatalogRegistry
} from '@talex-touch/utils/search'
import {
  APP_CATALOG_CONTEXT_TAGS,
  DISALLOWED_BARE_GENERIC_NEEDLES,
  getActiveAppPriorCatalogRegistry
} from '@talex-touch/utils/search'
import { extractAppNameFromPath, matchesAppRule, type AppMatchRule } from './app-identity-match'

/**
 * Short terminal names that would false-match unrelated apps under substring matching
 * (e.g. `Cloudflare WARP`, `Angry Birds Rio`, `Mario`, `HyperX`, `mycmd`). Matched only
 * when the entire identifier or extracted app basename equals the name exactly.
 */
export const EXACT_TERMINAL_NAMES: ReadonlySet<string> = new Set([
  'warp',
  'hyper',
  'rio',
  'cmd',
  'wt',
  'kitty'
])
const EXACT_TERMINAL_EXE_REGEX = /(?:^|[\s\\/])(?:cmd|wt)\.exe(?:\s|$)/i

/**
 * Minimal legacy compatibility fragments for generic/non-catalog app identifiers
 * (web apps, generic fragments, or vendor prefixes not represented as a single catalog entry).
 * All canonical desktop applications resolve through `AppPriorCatalogRegistry` (`contextTags`).
 */
const LEGACY_COMPAT_MATCH_RULES: Partial<Record<AppCatalogContextTag, AppMatchRule>> = {
  entertainment: {
    bundleIds: ['music', 'netease', 'youtube', 'twitter', 'x.com'],
    names: ['music', 'youtube']
  },
  editor: {
    bundleIds: ['com.jetbrains']
  },
  image: {
    bundleIds: ['com.procreate'],
    names: ['affinity']
  },
  fileManager: {
    bundleIds: ['com.agilebits']
  },
  downloadTool: {
    bundleIds: ['download', 'aria']
  }
}

const JETBRAINS_PRODUCT_ENTRY_IDS: Readonly<Record<string, string>> = {
  idea: 'app.dev.intellij',
  pycharm: 'app.dev.pycharm',
  webstorm: 'app.dev.webstorm',
  'android-studio': 'app.dev.android_studio',
  goland: 'app.dev.goland',
  rider: 'app.dev.rider',
  clion: 'app.dev.clion',
  phpstorm: 'app.dev.phpstorm',
  rubymine: 'app.dev.rubymine',
  rustrover: 'app.dev.rustrover'
}

const IDENTIFIER_MATCH_CACHE_MAX = 512
const registryIdentifierMatchCache = new WeakMap<
  AppPriorCatalogRegistry,
  Map<string, AppCatalogMatchResult | null>
>()

/**
 * Projects a raw recommendation identifier (`bundleId`, `AUMID`, `.desktop` id, path, or
 * combined `"<bundleId> <displayName>"`) into an `AppCatalogMatchInput` suitable for the
 * cross-platform `AppPriorCatalogRegistry`.
 */
export function buildCatalogMatchInputFromIdentifier(
  identifier: string,
  secondaryName?: string
): AppCatalogMatchInput {
  const trimmed = identifier.trim()
  const secondary = secondaryName?.trim() || undefined

  if (!trimmed) {
    return secondary ? { name: secondary, displayName: secondary } : {}
  }

  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return secondary ? { path: trimmed, displayName: secondary } : { path: trimmed }
  }

  const spaceIdx = trimmed.indexOf(' ')
  if (spaceIdx > 0) {
    const first = trimmed.slice(0, spaceIdx).trim()
    const rest = trimmed.slice(spaceIdx + 1).trim()
    if (first && (first.includes('.') || first.includes('!'))) {
      return {
        bundleId: first,
        aumid: first,
        desktopId: first,
        appIdentity: first,
        name: rest || undefined,
        displayName: secondary ?? (rest || undefined)
      }
    }
    return {
      name: trimmed,
      displayName: secondary ?? trimmed
    }
  }

  return {
    bundleId: trimmed,
    aumid: trimmed,
    desktopId: trimmed,
    appIdentity: trimmed,
    name: trimmed,
    ...(secondary ? { displayName: secondary } : {})
  }
}

/**
 * Resolves the active `AppPriorCatalogRegistry` match for an identifier, memoized per registry
 * instance via a `WeakMap` so catalog hot-swaps invalidate automatically without stale state.
 */
export function resolveCatalogMatchForIdentifier(
  identifier: string,
  secondaryName?: string
): AppCatalogMatchResult | null {
  if (!identifier.trim() && !secondaryName?.trim()) return null

  const registry = getActiveAppPriorCatalogRegistry()
  let cache = registryIdentifierMatchCache.get(registry)
  if (!cache) {
    cache = new Map()
    registryIdentifierMatchCache.set(registry, cache)
  }

  const key = secondaryName ? `${identifier}\0${secondaryName}` : identifier
  if (cache.has(key)) {
    return cache.get(key) ?? null
  }

  const match = registry.resolveMatch(
    buildCatalogMatchInputFromIdentifier(identifier, secondaryName)
  )
  if (cache.size >= IDENTIFIER_MATCH_CACHE_MAX) {
    const oldestKey = cache.keys().next().value
    if (oldestKey !== undefined) {
      cache.delete(oldestKey)
    }
  }
  cache.set(key, match)
  return match
}

function entryHasContextTag(entry: AppPriorCatalogEntry, tag: AppCatalogContextTag): boolean {
  const target = tag.toLowerCase()
  return Boolean(entry.contextTags?.some((candidate) => candidate.trim().toLowerCase() === target))
}

function isSafeSubstringName(candidate: string): boolean {
  const normalized = candidate.trim().toLowerCase()
  if (!normalized) return false
  if (DISALLOWED_BARE_GENERIC_NEEDLES.has(normalized)) return false
  if (EXACT_TERMINAL_NAMES.has(normalized)) return false
  return normalized.length >= 2
}

function projectAppMatchRuleFromCatalog(
  registry: AppPriorCatalogRegistry,
  tag: AppCatalogContextTag
): AppMatchRule {
  const bundleIds = new Set<string>()
  const names = new Set<string>()
  const legacy = LEGACY_COMPAT_MATCH_RULES[tag]

  for (const id of legacy?.bundleIds ?? []) {
    bundleIds.add(id)
  }
  for (const name of legacy?.names ?? []) {
    names.add(name)
  }

  for (const entry of registry.entries) {
    if (!entryHasContextTag(entry, tag)) continue
    for (const bundleId of entry.identifiers.darwin?.bundleIds ?? []) {
      if (bundleId.trim().length >= 4) bundleIds.add(bundleId)
    }
    for (const aumid of entry.identifiers.win32?.aumids ?? []) {
      if (aumid.trim().length >= 4) bundleIds.add(aumid)
    }
    for (const desktopId of entry.identifiers.linux?.desktopIds ?? []) {
      if (desktopId.trim().length >= 4) bundleIds.add(desktopId)
    }
    for (const appName of entry.identifiers.darwin?.appNames ?? []) {
      const stem = appName
        .replace(/\.app$/i, '')
        .trim()
        .toLowerCase()
      if (isSafeSubstringName(stem)) names.add(stem)
    }
    for (const needle of entry.identifiers.commonNeedles ?? []) {
      const normalized = needle.trim().toLowerCase()
      if (isSafeSubstringName(normalized)) names.add(normalized)
    }
  }

  return {
    bundleIds: [...bundleIds],
    names: [...names]
  }
}

function buildAppMatchRulesSnapshot(): Record<AppCatalogContextTag, AppMatchRule> {
  const registry = getActiveAppPriorCatalogRegistry()
  const rules = {} as Record<AppCatalogContextTag, AppMatchRule>
  for (const tag of APP_CATALOG_CONTEXT_TAGS) {
    rules[tag] = projectAppMatchRuleFromCatalog(registry, tag)
  }
  return rules
}

/**
 * Category tables projected from the canonical `AppPriorCatalogRegistry` for backward-compatible
 * consumers. Live category predicates always consult `getActiveAppPriorCatalogRegistry()` directly
 * so CDN hot-swaps take effect immediately.
 */
export const APP_MATCH_RULES: Readonly<Record<AppCatalogContextTag, AppMatchRule>> =
  buildAppMatchRulesSnapshot()

export const JETBRAINS_MATCH_RULES: Record<string, AppMatchRule> = {
  idea: { bundleIds: ['com.jetbrains.intellij'], names: ['intellij idea'] },
  pycharm: { bundleIds: ['com.jetbrains.pycharm'], names: ['pycharm'] },
  webstorm: { bundleIds: ['com.jetbrains.webstorm'], names: ['webstorm'] },
  'android-studio': {
    bundleIds: ['com.google.android.studio', 'com.android.studio'],
    names: ['android studio']
  },
  goland: { bundleIds: ['com.jetbrains.goland'], names: ['goland'] },
  rider: { bundleIds: ['com.jetbrains.rider'], names: ['rider'] }
}

function matchesCatalogContextTag(identifier: string, tag: AppCatalogContextTag): boolean {
  if (!identifier || !identifier.trim()) return false

  const match = resolveCatalogMatchForIdentifier(identifier)
  if (match && entryHasContextTag(match.entry, tag)) {
    return true
  }

  const fallback = LEGACY_COMPAT_MATCH_RULES[tag]
  return fallback ? matchesAppRule(identifier, fallback) : false
}

/**
 * App candidates reach scoring with either source type: `item_usage_stats`
 * stores `item.source.type` (`'application'` for the app provider), while
 * plugin/builtin candidates and tests use the short `'app'`. Gating on one
 * spelling silently disabled context matching for every real app row.
 */
export function isAppSourceType(sourceType: string): boolean {
  return sourceType === 'app' || sourceType === 'application'
}

export function isBrowserApp(identifier: string): boolean {
  return matchesCatalogContextTag(identifier, 'browser')
}

export function isEntertainmentOrSocialApp(identifier: string): boolean {
  return matchesCatalogContextTag(identifier, 'entertainment')
}

export function isEditorApp(identifier: string): boolean {
  return matchesCatalogContextTag(identifier, 'editor')
}

export function isImageApp(identifier: string): boolean {
  return matchesCatalogContextTag(identifier, 'image')
}

export function isJetBrainsIDE(identifier: string, products: readonly string[]): boolean {
  if (!identifier || products.length === 0) return false

  const matchedEntryId = resolveCatalogMatchForIdentifier(identifier)?.entry.id
  if (
    matchedEntryId &&
    products.some((product) => JETBRAINS_PRODUCT_ENTRY_IDS[product] === matchedEntryId)
  ) {
    return true
  }

  return products.some((product) => {
    const rule = JETBRAINS_MATCH_RULES[product]
    return rule ? matchesAppRule(identifier, rule) : false
  })
}

export function isVSCode(identifier: string): boolean {
  if (!identifier || !identifier.trim()) return false
  if (matchesCatalogContextTag(identifier, 'vscode')) {
    return true
  }
  const pathName = extractAppNameFromPath(identifier)
  return pathName === 'code'
}

export function isTextEditor(identifier: string): boolean {
  return matchesCatalogContextTag(identifier, 'textEditor')
}

export function isFileManagerApp(identifier: string): boolean {
  return matchesCatalogContextTag(identifier, 'fileManager')
}

export function isIDE(identifier: string): boolean {
  return matchesCatalogContextTag(identifier, 'ide')
}

export function isTerminalApp(identifier: string): boolean {
  if (!identifier || !identifier.trim()) return false
  if (matchesCatalogContextTag(identifier, 'terminal')) {
    return true
  }
  const normalized = identifier.trim().toLowerCase()
  const stripped = normalized.replace(/\.(app|exe|lnk|desktop)$/i, '')
  if (EXACT_TERMINAL_NAMES.has(stripped)) {
    return true
  }
  if (EXACT_TERMINAL_EXE_REGEX.test(normalized)) {
    return true
  }
  const name = extractAppNameFromPath(identifier)
  return name !== null && EXACT_TERMINAL_NAMES.has(name)
}

export function isApiClientApp(identifier: string): boolean {
  return matchesCatalogContextTag(identifier, 'apiClient')
}

export function isDeveloperTool(identifier: string): boolean {
  return isIDE(identifier) || isTerminalApp(identifier) || isApiClientApp(identifier)
}

export function isDownloadToolApp(identifier: string): boolean {
  return matchesCatalogContextTag(identifier, 'downloadTool')
}

export function isCollaborationChatApp(identifier: string): boolean {
  return matchesCatalogContextTag(identifier, 'collaborationChat')
}
