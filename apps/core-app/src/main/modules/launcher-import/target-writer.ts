import type {
  ImportedPluginCompatibility,
  ImportedQuicklink,
  ImportedSnippet,
  ImportWarning
} from '@talex-touch/utils/launcher-import'
import type { QuicklinkIndexedSourceItem } from '../box-tool/search-engine/quicklinks-indexed-source'
import { TOUCH_SNIPPETS_PLUGIN_ID } from '@talex-touch/utils/cloud-share/snippet-pack'
import {
  buildSearchEngineTargetId,
  containsSecret,
  normalizeSingleLine
} from '@talex-touch/utils/launcher-import'

export const TOUCH_BROWSER_OPEN_PLUGIN_ID = 'touch-browser-open'
export const TOUCH_BROWSER_BOOKMARKS_PLUGIN_ID = 'touch-browser-bookmarks'

const SNIPPETS_FILE = 'snippets.json'
const SEARCH_SETTINGS_FILE = 'search-settings.json'
const BOOKMARKS_FILE = 'bookmarks.json'

const MAX_SNIPPETS = 256
const MAX_SEARCH_ENGINES = 16
const MAX_BOOKMARKS = 200

export interface TargetPluginFileHandle {
  getPluginFile: (fileName: string) => object
  savePluginFile: (
    fileName: string,
    content: object,
    options?: { broadcast?: boolean }
  ) => { success: boolean; error?: string }
}

export interface LauncherImportPluginRuntime {
  getPluginByName: (name: string) => TargetPluginFileHandle | undefined
}

export interface WriteBatchOutcome {
  applied: number
  duplicates: number
  skippedCapacity?: number
  warnings?: ImportWarning[]
}

export interface PluginCompatWriteOutcome {
  recorded: number
  duplicates: number
  warnings?: ImportWarning[]
}

export interface LauncherImportTargetWriter {
  writeQuicklinks?: (
    items: readonly ImportedQuicklink[]
  ) => Promise<WriteBatchOutcome> | WriteBatchOutcome
  writeWebSearches?: (
    items: readonly ImportedQuicklink[]
  ) => Promise<WriteBatchOutcome> | WriteBatchOutcome
  writeSnippets?: (
    items: readonly ImportedSnippet[]
  ) => Promise<WriteBatchOutcome> | WriteBatchOutcome
  writePluginCompatibility?: (
    items: readonly ImportedPluginCompatibility[]
  ) => Promise<PluginCompatWriteOutcome> | PluginCompatWriteOutcome
}

interface StoredSnippet {
  id: string
  type: 'text' | 'code' | 'prompt' | 'template'
  title: string
  language: string
  tags: string[]
  content: string
  createdAt: number
  updatedAt: number
  useCount: number
}

interface StoredSearchEngine {
  id: string
  name: string
  keyword: string
  urlTemplate: string
  enabled: boolean
  builtin?: boolean
}

interface StoredSearchSettings {
  version: number
  defaultEngine?: string
  engines: StoredSearchEngine[]
  hotEntries?: unknown[]
}

interface StoredBookmark {
  id: string
  title: string
  url: string
  tags: string[]
  pinned: boolean
  createdAt: number
  updatedAt: number
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * Projects an imported quicklink onto Tuff's canonical `QuicklinkIndexedSourceItem` shape.
 */
export function mapImportedQuicklinkToIndexedSourceItem(
  item: ImportedQuicklink,
  now = Date.now()
): QuicklinkIndexedSourceItem {
  return {
    id: item.fingerprint,
    title: item.title,
    url: item.url,
    subtitle: item.subtitle ?? item.url,
    icon: item.icon,
    keywords: item.keyword ? [item.keyword] : undefined,
    tags: item.tags,
    updatedAt: now,
    metadata: {
      source: 'launcher-import',
      launcherSourceId: item.sourceId,
      importKind: item.kind,
      fingerprint: item.fingerprint
    }
  }
}

/**
 * Creates a real Tuff target writer persisting imported entities directly into
 * Tuff's existing official plugin stores (zero fake parallel storage):
 * - Snippets -> `touch-snippets` (`snippets.json`)
 * - Web Searches (`{query}`) -> `touch-browser-open` (`search-settings.json` `engines[]`)
 * - Static Quicklinks -> `touch-browser-bookmarks` (`bookmarks.json` `items[]`)
 */
export function createTuffPluginTargetWriter(
  runtime: LauncherImportPluginRuntime,
  options: {
    now?: () => number
    onPluginCompatibilityReport?: (
      items: readonly ImportedPluginCompatibility[]
    ) => Promise<PluginCompatWriteOutcome> | PluginCompatWriteOutcome
  } = {}
): LauncherImportTargetWriter {
  const now = options.now ?? (() => Date.now())

  return {
    writeSnippets(items: readonly ImportedSnippet[]): WriteBatchOutcome {
      if (items.length === 0) return { applied: 0, duplicates: 0 }

      const plugin = runtime.getPluginByName(TOUCH_SNIPPETS_PLUGIN_ID)
      if (!plugin) {
        throw new Error(`TARGET_PLUGIN_NOT_INSTALLED:${TOUCH_SNIPPETS_PLUGIN_ID}`)
      }

      const raw = asRecord(plugin.getPluginFile(SNIPPETS_FILE))
      const existing: StoredSnippet[] = Array.isArray(raw?.snippets)
        ? (raw.snippets.filter((entry) => Boolean(asRecord(entry))) as StoredSnippet[])
        : []

      const existingIds = new Set(existing.map((entry) => String(entry.id ?? '').trim()))
      const existingContentKeys = new Set(
        existing.map(
          (entry) =>
            `${String(entry.title ?? '').trim()}\u001f${String(entry.content ?? '').trim()}`
        )
      )

      const nextSnippets = [...existing]
      let applied = 0
      let duplicates = 0
      let skippedCapacity = 0
      const warnings: ImportWarning[] = []
      const ts = now()

      for (const item of items) {
        if (containsSecret(item.content) || containsSecret(item.title)) {
          throw new Error(`SENSITIVE_PAYLOAD_BLOCKED:${item.id}`)
        }
        const contentKey = `${item.title.trim()}\u001f${item.content.trim()}`
        if (
          existingIds.has(item.fingerprint) ||
          existingIds.has(item.id) ||
          existingContentKeys.has(contentKey)
        ) {
          duplicates += 1
          continue
        }
        if (nextSnippets.length >= MAX_SNIPPETS) {
          skippedCapacity += 1
          warnings.push({
            code: 'target-capacity-exceeded',
            message: `touch-snippets reached its ${MAX_SNIPPETS} snippet capacity`,
            itemId: item.id
          })
          continue
        }

        const stored: StoredSnippet = {
          id: item.fingerprint,
          type: item.type,
          title: item.title.slice(0, 120),
          language: item.language.slice(0, 64),
          tags: item.tags.slice(0, 16),
          content: item.content.slice(0, 64 * 1024),
          createdAt: ts,
          updatedAt: ts,
          useCount: 0
        }
        nextSnippets.unshift(stored)
        existingIds.add(stored.id)
        existingContentKeys.add(contentKey)
        applied += 1
      }

      if (applied > 0) {
        const saved = plugin.savePluginFile(SNIPPETS_FILE, {
          version: 1,
          snippets: nextSnippets
        })
        if (!saved.success) {
          throw new Error(saved.error || 'PLUGIN_STORAGE_WRITE_FAILED:touch-snippets')
        }
      }

      return { applied, duplicates, skippedCapacity, warnings }
    },

    writeWebSearches(items: readonly ImportedQuicklink[]): WriteBatchOutcome {
      if (items.length === 0) return { applied: 0, duplicates: 0 }

      const plugin = runtime.getPluginByName(TOUCH_BROWSER_OPEN_PLUGIN_ID)
      if (!plugin) {
        throw new Error(`TARGET_PLUGIN_NOT_INSTALLED:${TOUCH_BROWSER_OPEN_PLUGIN_ID}`)
      }

      const raw = asRecord(plugin.getPluginFile(SEARCH_SETTINGS_FILE))
      const existingEngines: StoredSearchEngine[] = Array.isArray(raw?.engines)
        ? (raw.engines.filter((entry) => Boolean(asRecord(entry))) as StoredSearchEngine[])
        : []

      const existingIds = new Set(existingEngines.map((engine) => String(engine.id ?? '').trim()))
      const existingUrlKeys = new Set(
        existingEngines.map(
          (engine) =>
            `${String(engine.keyword ?? '')
              .trim()
              .toLowerCase()}\u001f${String(engine.urlTemplate ?? '').trim()}`
        )
      )

      const nextEngines = [...existingEngines]
      let applied = 0
      let duplicates = 0
      let skippedCapacity = 0
      const warnings: ImportWarning[] = []

      for (const item of items) {
        if (containsSecret(item.url) || containsSecret(item.title)) {
          throw new Error(`SENSITIVE_PAYLOAD_BLOCKED:${item.id}`)
        }
        const targetId = buildSearchEngineTargetId(item.sourceId, item.fingerprint)
        const name = normalizeSingleLine(item.title, 32)
        const keyword = normalizeSingleLine(item.keyword || name, 32)
        const urlTemplate = item.url.trim()
        const urlKey = `${keyword.toLowerCase()}\u001f${urlTemplate}`

        if (existingIds.has(targetId) || existingUrlKeys.has(urlKey)) {
          duplicates += 1
          continue
        }
        if (
          !name ||
          !keyword ||
          !urlTemplate.includes('{query}') ||
          urlTemplate.length > 512 ||
          !/^https?:\/\//i.test(urlTemplate)
        ) {
          skippedCapacity += 1
          warnings.push({
            code: 'web-search-constraints-rejected',
            message: `Skipped web search "${item.title}" outside touch-browser-open bounds`,
            itemId: item.id
          })
          continue
        }
        if (nextEngines.length >= MAX_SEARCH_ENGINES) {
          skippedCapacity += 1
          warnings.push({
            code: 'target-capacity-exceeded',
            message: `touch-browser-open reached its ${MAX_SEARCH_ENGINES} search engine capacity`,
            itemId: item.id
          })
          continue
        }

        nextEngines.push({
          id: targetId,
          name,
          keyword,
          urlTemplate,
          enabled: true,
          builtin: false
        })
        existingIds.add(targetId)
        existingUrlKeys.add(urlKey)
        applied += 1
      }

      if (applied > 0) {
        const nextDoc: StoredSearchSettings = {
          version: 1,
          ...(typeof raw?.defaultEngine === 'string' ? { defaultEngine: raw.defaultEngine } : {}),
          engines: nextEngines,
          ...(Array.isArray(raw?.hotEntries) ? { hotEntries: raw.hotEntries } : {})
        }
        const saved = plugin.savePluginFile(SEARCH_SETTINGS_FILE, nextDoc)
        if (!saved.success) {
          throw new Error(saved.error || 'PLUGIN_STORAGE_WRITE_FAILED:touch-browser-open')
        }
      }

      return { applied, duplicates, skippedCapacity, warnings }
    },

    writeQuicklinks(items: readonly ImportedQuicklink[]): WriteBatchOutcome {
      if (items.length === 0) return { applied: 0, duplicates: 0 }

      const plugin = runtime.getPluginByName(TOUCH_BROWSER_BOOKMARKS_PLUGIN_ID)
      if (!plugin) {
        throw new Error(`TARGET_PLUGIN_NOT_INSTALLED:${TOUCH_BROWSER_BOOKMARKS_PLUGIN_ID}`)
      }

      const raw = asRecord(plugin.getPluginFile(BOOKMARKS_FILE))
      const existing: StoredBookmark[] = Array.isArray(raw?.items)
        ? (raw.items.filter((entry) => Boolean(asRecord(entry))) as StoredBookmark[])
        : []

      const existingIds = new Set(existing.map((entry) => String(entry.id ?? '').trim()))
      const existingUrls = new Set(existing.map((entry) => String(entry.url ?? '').trim()))

      const nextItems = [...existing]
      let applied = 0
      let duplicates = 0
      let skippedCapacity = 0
      const warnings: ImportWarning[] = []
      const ts = now()

      for (const item of items) {
        if (containsSecret(item.url) || containsSecret(item.title)) {
          throw new Error(`SENSITIVE_PAYLOAD_BLOCKED:${item.id}`)
        }
        const normalizedUrl = item.url.trim()
        if (existingIds.has(item.fingerprint) || existingUrls.has(normalizedUrl)) {
          duplicates += 1
          continue
        }
        if (!/^https?:\/\//i.test(normalizedUrl)) {
          skippedCapacity += 1
          warnings.push({
            code: 'invalid-quicklink-url',
            message: `Skipped non-HTTP(S) quicklink "${item.title}"`,
            itemId: item.id
          })
          continue
        }
        if (nextItems.length >= MAX_BOOKMARKS) {
          skippedCapacity += 1
          warnings.push({
            code: 'target-capacity-exceeded',
            message: `touch-browser-bookmarks reached its ${MAX_BOOKMARKS} quicklink capacity`,
            itemId: item.id
          })
          continue
        }

        const bookmark: StoredBookmark = {
          id: item.fingerprint,
          title: item.title.slice(0, 120),
          url: normalizedUrl,
          tags: item.tags.slice(0, 16),
          pinned: false,
          createdAt: ts,
          updatedAt: ts
        }
        nextItems.unshift(bookmark)
        existingIds.add(bookmark.id)
        existingUrls.add(bookmark.url)
        applied += 1
      }

      if (applied > 0) {
        const saved = plugin.savePluginFile(BOOKMARKS_FILE, {
          items: nextItems,
          updatedAt: ts
        })
        if (!saved.success) {
          throw new Error(saved.error || 'PLUGIN_STORAGE_WRITE_FAILED:touch-browser-bookmarks')
        }
      }

      return { applied, duplicates, skippedCapacity, warnings }
    },

    async writePluginCompatibility(
      items: readonly ImportedPluginCompatibility[]
    ): Promise<PluginCompatWriteOutcome> {
      if (options.onPluginCompatibilityReport) {
        return await options.onPluginCompatibilityReport(items)
      }
      return { recorded: items.length, duplicates: 0 }
    }
  }
}
