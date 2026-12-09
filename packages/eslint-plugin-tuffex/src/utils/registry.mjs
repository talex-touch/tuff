/**
 * Loads deprecated component mappings from `packages/tuffex/ai/component-registry.json`
 * (or a caller-provided registry path), with an accurate built-in fallback map for
 * standalone consumer installations where the monorepo path isn't adjacent.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const utilsDir = dirname(fileURLToPath(import.meta.url))
const DEFAULT_REGISTRY_CANDIDATES = [
  resolve(utilsDir, '..', '..', '..', 'tuffex', 'ai', 'component-registry.json'),
  resolve(utilsDir, '..', '..', 'node_modules', '@talex-touch', 'tuffex', 'ai', 'component-registry.json'),
]

export const FALLBACK_DEPRECATIONS = {
  TxBlowDialog: {
    replacement: 'TxModal',
    reason: 'Overlapping legacy dialog; use TxModal with default solid surface or opt-in TxSurfaceProvider.',
  },
  TxBottomDialog: {
    replacement: 'TxDrawer',
    reason: 'Overlapping legacy bottom dialog; use TxDrawer (direction="bottom") or TxModal.',
  },
  TxPopperDialog: {
    replacement: 'TxPopover',
    reason: 'Overlapping legacy anchored dialog; use TxPopover for anchored floating surfaces.',
  },
  TxTouchTip: {
    replacement: 'TxTooltip',
    reason: 'Overlapping legacy tip dialog; use TxTooltip for hints or TxModal for confirmations.',
  },
  TModal: {
    replacement: 'TxModal',
    reason: 'Legacy unprefixed modal alias; use TxModal.',
  },
  TxFlatSelect: {
    replacement: 'TxSelect',
    reason: 'Legacy flat select variant; use canonical TxSelect.',
  },
  TxFlatSelectItem: {
    replacement: 'TxSelectItem',
    reason: 'Legacy flat select item; use TxSelectItem inside TxSelect.',
  },
  TxFlatDropdown: {
    replacement: 'TxDropdownMenu',
    reason: 'Legacy flat dropdown; use canonical TxDropdownMenu with keyboard navigation and activation feedback.',
  },
  TxFlatRadio: {
    replacement: 'TxRadioGroup',
    reason: 'Legacy flat radio group; use canonical TxRadioGroup.',
  },
  TxFlatRadioItem: {
    replacement: 'TxRadio',
    reason: 'Legacy flat radio item; use canonical TxRadio inside TxRadioGroup.',
  },
  TxBlankSlate: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="empty" />.',
  },
  TxEmpty: {
    replacement: 'TxEmptyState',
    reason: 'Legacy empty placeholder superseded by <TxEmptyState preset="empty" />.',
  },
  TxNoData: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="no-data" />.',
  },
  TxNoSelection: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="no-selection" />.',
  },
  TxSearchEmpty: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="search-empty" />.',
  },
  TxErrorState: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="error" />.',
  },
  TxOfflineState: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="offline" />.',
  },
  TxPermissionState: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="permission" />.',
  },
  TxLoadingState: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="loading" /> or TxSkeleton.',
  },
  TxGuideState: {
    replacement: 'TxEmptyState',
    reason: 'Thin preset wrapper superseded by <TxEmptyState preset="guide" />.',
  },
  TuffProgress: {
    replacement: 'TxProgressBar',
    reason: 'Legacy minimal progress component superseded by TxProgressBar.',
  },
  TxProgress: {
    replacement: 'TxProgressBar',
    reason: 'Legacy minimal progress alias superseded by TxProgressBar.',
  },
  TxGridLayout: {
    replacement: 'TxGrid',
    reason: 'Overlapping grid wrapper superseded by TxGrid with CSS-only responsive presets.',
  },
}

const cache = new Map()

export function loadDeprecatedComponents(customRegistryPath) {
  const cacheKey = customRegistryPath || '__default__'
  if (cache.has(cacheKey))
    return cache.get(cacheKey)

  const candidates = customRegistryPath
    ? [customRegistryPath]
    : DEFAULT_REGISTRY_CANDIDATES

  let deprecations = { ...FALLBACK_DEPRECATIONS }

  for (const filePath of candidates) {
    if (!existsSync(filePath))
      continue
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
      const fromRegistry = {}
      if (parsed?.deprecations && typeof parsed.deprecations === 'object') {
        for (const [name, info] of Object.entries(parsed.deprecations)) {
          if (info?.replacement)
            fromRegistry[name] = { replacement: info.replacement, reason: info.reason || '' }
        }
      }
      if (Array.isArray(parsed?.components)) {
        for (const comp of parsed.components) {
          if (comp?.deprecated && comp?.name && comp?.replacement) {
            fromRegistry[comp.name] = {
              replacement: comp.replacement,
              reason: comp.deprecationReason || '',
            }
          }
        }
      }
      if (Object.keys(fromRegistry).length > 0) {
        deprecations = fromRegistry
        break
      }
    }
    catch {
      // Fall back to built-in map if custom path is unreadable
    }
  }

  cache.set(cacheKey, deprecations)
  return deprecations
}

export function clearRegistryCache() {
  cache.clear()
}
