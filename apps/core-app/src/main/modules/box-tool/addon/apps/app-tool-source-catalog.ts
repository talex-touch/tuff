import type { AppToolSourceId } from '@talex-touch/utils/search'
import type { AppSemanticAliasInput } from './app-semantic-catalog'
import {
  APP_PRIOR_CATALOG_VERSION,
  deriveToolSourceIdsFromCategories,
  getActiveAppPriorCatalogRegistry,
  normalizeCatalogStringList
} from '@talex-touch/utils/search'

export type { AppToolSourceId }

export interface AppToolSourceMatch {
  sourceId: AppToolSourceId
  label: string
  aliases: string[]
}

const LEGACY_TOOL_SOURCE_CATALOG_BASE_VERSION = 2

export const APP_TOOL_SOURCE_CATALOG_VERSION =
  LEGACY_TOOL_SOURCE_CATALOG_BASE_VERSION + APP_PRIOR_CATALOG_VERSION

const TOOL_SOURCE_LABELS: Readonly<Record<AppToolSourceId, string>> = {
  dev: 'Developer tools',
  im: 'Messaging tools',
  design: 'Design tools'
}

export function resolveAppToolSourceMatches(app: AppSemanticAliasInput): AppToolSourceMatch[] {
  const registry = getActiveAppPriorCatalogRegistry()
  const match = registry.resolveMatch(app)
  if (!match) return []

  const sourceIds = deriveToolSourceIdsFromCategories(match.entry.categories)
  if (sourceIds.length === 0) return []

  const entryAliases = registry.getAliasesForEntry(match.entry)
  return sourceIds.map((sourceId) => ({
    sourceId,
    label: TOOL_SOURCE_LABELS[sourceId],
    aliases: normalizeCatalogStringList([...entryAliases, sourceId])
  }))
}

export function resolveAppToolSourceAliases(app: AppSemanticAliasInput): string[] {
  return normalizeCatalogStringList(
    resolveAppToolSourceMatches(app).flatMap((match) => match.aliases)
  )
}

export function resolveAppToolSourceIds(app: AppSemanticAliasInput): AppToolSourceId[] {
  return getActiveAppPriorCatalogRegistry().resolveToolSourceIds(app)
}

export function getAppToolSourceCatalogSummary(): Array<{
  sourceId: AppToolSourceId
  label: string
  aliasCount: number
  appCount: number
}> {
  const registry = getActiveAppPriorCatalogRegistry()
  const bySource = new Map<
    AppToolSourceId,
    { sourceId: AppToolSourceId; label: string; aliases: Set<string>; appCount: number }
  >()

  for (const entry of registry.entries) {
    const sourceIds = deriveToolSourceIdsFromCategories(entry.categories)
    if (sourceIds.length === 0) continue
    const entryAliases = registry.getAliasesForEntry(entry)

    for (const sourceId of sourceIds) {
      const summary = bySource.get(sourceId) ?? {
        sourceId,
        label: TOOL_SOURCE_LABELS[sourceId],
        aliases: new Set<string>(),
        appCount: 0
      }

      summary.appCount += 1
      summary.aliases.add(sourceId)
      for (const alias of entryAliases) {
        summary.aliases.add(alias)
      }
      bySource.set(sourceId, summary)
    }
  }

  return Array.from(bySource.values()).map((summary) => ({
    sourceId: summary.sourceId,
    label: summary.label,
    aliasCount: summary.aliases.size,
    appCount: summary.appCount
  }))
}
