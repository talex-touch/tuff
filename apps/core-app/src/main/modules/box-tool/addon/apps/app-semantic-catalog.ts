import type { AppCatalogMatchInput } from '@talex-touch/utils/search'
import type { ScannedAppInfo } from './app-types'
import {
  APP_PRIOR_CATALOG_VERSION,
  expandEnglishPlural,
  getActiveAppPriorCatalogRegistry
} from '@talex-touch/utils/search'

const LEGACY_SEMANTIC_ALIAS_CATALOG_BASE_VERSION = 6

/**
 * Monotonically tracks the active built-in catalog version from legacy v6 forward so existing
 * profiles (`storedVersion = 6`) refresh automatically when upgrading onto `AppPriorCatalog`.
 */
export const APP_SEMANTIC_ALIAS_CATALOG_VERSION =
  LEGACY_SEMANTIC_ALIAS_CATALOG_BASE_VERSION + APP_PRIOR_CATALOG_VERSION

export { expandEnglishPlural }

export type AppSemanticAliasInput = AppCatalogMatchInput

export function resolveAppSemanticAliases(app: AppSemanticAliasInput): string[] {
  return getActiveAppPriorCatalogRegistry().resolveAliases(app)
}

export function resolveScannedAppSemanticAliases(appInfo: ScannedAppInfo): string[] {
  return resolveAppSemanticAliases({
    name: appInfo.name,
    displayName: appInfo.displayName,
    fileName: appInfo.fileName,
    alternateNames: appInfo.alternateNames,
    bundleId: appInfo.bundleId,
    uniqueId: appInfo.uniqueId,
    stableId: appInfo.stableId,
    path: appInfo.path,
    launchTarget: appInfo.launchTarget,
    displayPath: appInfo.displayPath,
    description: appInfo.description
  })
}
