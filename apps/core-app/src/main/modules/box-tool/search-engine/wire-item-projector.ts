import type { TuffAction, TuffItem, TuffSearchResult } from '@talex-touch/utils'
import { buildFileItemActions } from '../addon/files/utils'
import type { SearchCallerKind } from './search-session'

/**
 * Standard file actions synthesized directly from `item.meta.file.path` on the renderer
 * (`meta-action-model.ts`) and lazily hydrated on main-process execute (`CoreBoxEvents.item.execute`).
 * Stripping these repetitive actions from outgoing wire items eliminates 6-7 path duplicates per
 * file row while preserving any custom or `open-with:*` actions.
 */
export const BOILERPLATE_FILE_ACTION_IDS: ReadonlySet<string> = new Set([
  'open-file',
  'open-folder',
  'file-copy-path',
  'file-copy-shell-path',
  'file-copy-url',
  'file-copy-windows-path',
  'file-copy-wsl-path'
])

function isUiWireCaller(callerKind?: SearchCallerKind): boolean {
  return (
    callerKind === 'core-box' || callerKind === 'division-box' || callerKind === 'application-index'
  )
}

function isFileLikeItem(item: TuffItem): boolean {
  return item.kind === 'file' || item.kind === 'folder' || item.source?.type === 'file'
}

/**
 * Projects an internal `TuffItem` into a lean IPC wire DTO for renderer surfaces:
 * - Strips `meta.extension.searchTokens` (preserving `commands`, `featureId`, `matchResult`, etc.).
 * - Strips 24-slot/7-slot/4-slot usage histograms (`hourDistribution30`, `dayOfWeekDistribution30`,
 *   `timeSlotDistribution30`) for `core-box` & `division-box` callers while retaining them for
 *   `application-index` (`AppDetail.vue` consumes hourly usage distributions).
 * - Strips boilerplate file `actions` when `meta.file.path` is present, keeping custom /
 *   `open-with:*` actions intact.
 *
 * Non-UI callers (`ai-agent`, `background`) receive the item untouched.
 */
export function projectWireTuffItem(item: TuffItem, callerKind?: SearchCallerKind): TuffItem {
  if (!isUiWireCaller(callerKind)) {
    return item
  }

  let nextActions: TuffAction[] | undefined = item.actions
  let actionsChanged = false
  if (
    Array.isArray(item.actions) &&
    item.actions.length > 0 &&
    isFileLikeItem(item) &&
    typeof item.meta?.file?.path === 'string' &&
    item.meta.file.path.length > 0
  ) {
    let strippedAny = false
    const retained: TuffAction[] = []
    for (let index = 0; index < item.actions.length; index += 1) {
      const action = item.actions[index]
      if (action && BOILERPLATE_FILE_ACTION_IDS.has(action.id)) {
        strippedAny = true
        continue
      }
      if (action) retained.push(action)
    }
    if (strippedAny) {
      actionsChanged = true
      nextActions = retained.length > 0 ? retained : undefined
    }
  }

  const meta = item.meta
  let nextMeta = meta
  let metaChanged = false

  if (meta) {
    let nextExtension = meta.extension
    let extensionChanged = false
    if (
      meta.extension &&
      typeof meta.extension === 'object' &&
      'searchTokens' in meta.extension &&
      meta.extension.searchTokens !== undefined
    ) {
      const { searchTokens: _droppedTokens, ...restExtension } = meta.extension as Record<
        string,
        unknown
      >
      nextExtension = restExtension as typeof meta.extension
      extensionChanged = true
    }

    let nextUsageStats = meta.usageStats
    let usageStatsChanged = false
    if (
      callerKind !== 'application-index' &&
      meta.usageStats &&
      typeof meta.usageStats === 'object'
    ) {
      const statsRecord = meta.usageStats as Record<string, unknown>
      if (
        statsRecord.hourDistribution30 !== undefined ||
        statsRecord.dayOfWeekDistribution30 !== undefined ||
        statsRecord.timeSlotDistribution30 !== undefined
      ) {
        const {
          hourDistribution30: _dropHours,
          dayOfWeekDistribution30: _dropDays,
          timeSlotDistribution30: _dropSlots,
          ...restStats
        } = statsRecord
        nextUsageStats = restStats as typeof meta.usageStats
        usageStatsChanged = true
      }
    }

    if (extensionChanged || usageStatsChanged) {
      metaChanged = true
      nextMeta = {
        ...meta,
        ...(extensionChanged ? { extension: nextExtension } : {}),
        ...(usageStatsChanged ? { usageStats: nextUsageStats } : {})
      }
    }
  }

  if (!actionsChanged && !metaChanged) {
    return item
  }

  const projected: TuffItem = {
    ...item,
    ...(metaChanged ? { meta: nextMeta } : {})
  }
  if (actionsChanged) {
    if (nextActions) {
      projected.actions = nextActions
    } else {
      delete projected.actions
    }
  }
  return projected
}

export function projectWireTuffItems(
  items: readonly TuffItem[],
  callerKind?: SearchCallerKind
): TuffItem[] {
  if (!isUiWireCaller(callerKind) || items.length === 0) {
    return items as TuffItem[]
  }
  const projected = new Array<TuffItem>(items.length)
  for (let index = 0; index < items.length; index += 1) {
    projected[index] = projectWireTuffItem(items[index]!, callerKind)
  }
  return projected
}

export function projectWireSearchResult(
  result: TuffSearchResult,
  callerKind?: SearchCallerKind
): TuffSearchResult {
  if (!isUiWireCaller(callerKind) || !result.items?.length) {
    return result
  }
  return {
    ...result,
    items: projectWireTuffItems(result.items, callerKind)
  }
}

/**
 * Lazily restores standard file actions on main-process `CoreBoxEvents.item.execute` when a slim
 * wire file `TuffItem` arrives with boilerplate actions stripped.
 */
export function hydrateWireTuffItemForExecute(item: TuffItem): TuffItem {
  if (!item || !isFileLikeItem(item)) return item
  const filePath = item.meta?.file?.path
  if (typeof filePath !== 'string' || !filePath.trim()) return item

  const existing = Array.isArray(item.actions) ? item.actions : []
  const existingIds = new Set(existing.map((action) => action.id))
  const standardActions = buildFileItemActions(filePath)
  const missingStandard = standardActions.filter((action) => !existingIds.has(action.id))
  if (missingStandard.length === 0) return item

  return {
    ...item,
    actions: [...missingStandard, ...existing]
  }
}
