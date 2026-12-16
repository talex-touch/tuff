import type { IProviderActivate, TuffItem, TuffQuery } from '@talex-touch/utils'
import crypto from 'node:crypto'
import { fileFilterService } from '@talex-touch/utils/common/file-filter-service'
import {
  filterExistingPathsAsync,
  resolveCheckableLocalFilePath
} from '../../../utils/local-renderable-assets'

interface CheckedFileFilterFingerprint {
  path: string
  extension: string | undefined
  isDir: boolean | undefined
}

/**
 * Tracks `item.meta.file` objects that have already passed `fileFilterService.filterSearchItems`.
 *
 * `tuffSorter` shallow-copies top-level `TuffItem` objects while retaining `item.meta.file`,
 * so tracking the `meta.file` identity + fingerprint lets `search-core` skip redundant filter
 * passes on gather-filtered items while still filtering unfiltered sources (recommendations,
 * semantic recall, cloned cache hits, or mutated file paths) per B4.
 */
const passedFileFilterMeta = new WeakMap<object, CheckedFileFilterFingerprint>()

function isFileFilterChecked(item: TuffItem): boolean {
  const file = item.meta?.file
  if (!file?.path) return true
  const checked = passedFileFilterMeta.get(file)
  return (
    checked !== undefined &&
    checked.path === file.path &&
    checked.extension === file.extension &&
    checked.isDir === file.isDir
  )
}

function markSingleFileFilterPassed(item: TuffItem): void {
  const file = item.meta?.file
  if (!file?.path) return
  passedFileFilterMeta.set(file, {
    path: file.path,
    extension: file.extension,
    isDir: file.isDir
  })
}

export function markFileFilterPassed(items: readonly TuffItem[]): void {
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (item) markSingleFileFilterPassed(item)
  }
}

/**
 * Applies `fileFilterService.filterSearchItems` only to items not already verified in this pass,
 * preserving the mandatory B4 filter boundary without running path/regex checks 2-3x per item.
 */
export function filterSearchItemsOnce(items: TuffItem[]): TuffItem[] {
  if (items.length === 0) return items

  let uncheckedCount = 0
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (!item || !isFileFilterChecked(item)) {
      uncheckedCount += 1
    }
  }

  if (uncheckedCount === 0) return items

  if (uncheckedCount === items.length) {
    const filtered = fileFilterService.filterSearchItems(items)
    markFileFilterPassed(filtered)
    return filtered
  }

  let accepted: TuffItem[] | null = null
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (!item) {
      if (!accepted) accepted = items.slice(0, index)
      continue
    }
    if (!isFileFilterChecked(item)) {
      if (fileFilterService.getSearchItemExclusionReason(item)) {
        if (!accepted) accepted = items.slice(0, index)
        continue
      }
      markSingleFileFilterPassed(item)
    }
    if (accepted) accepted.push(item)
  }

  return accepted ?? items
}

/**
 * Non-blocking existence filter for cached index-owned file items using bounded async `fs.promises.access`.
 * Never invokes synchronous `fs.existsSync` on the main thread.
 */
export async function dropMissingIndexedFilesAsync(
  items: TuffItem[],
  indexedSourceId: string
): Promise<TuffItem[]> {
  if (items.length === 0) return items

  const checkPaths: string[] = []
  const itemLocalPaths = new Map<number, string>()

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    const filePath = item.meta?.file?.path
    if (
      isIndexOwnedFileItem(item, indexedSourceId) &&
      typeof filePath === 'string' &&
      filePath.trim()
    ) {
      const localPath = resolveCheckableLocalFilePath(filePath)
      if (localPath) {
        itemLocalPaths.set(index, localPath)
        checkPaths.push(localPath)
      }
    }
  }

  if (checkPaths.length === 0) return items

  const existingPaths = await filterExistingPathsAsync(checkPaths, { bypassCache: true })
  let kept: TuffItem[] | null = null

  for (let index = 0; index < items.length; index += 1) {
    const localPath = itemLocalPaths.get(index)
    if (localPath && !existingPaths.has(localPath)) {
      if (!kept) kept = items.slice(0, index)
      continue
    }
    if (kept) kept.push(items[index])
  }

  return kept ?? items
}

const PROVIDER_ALIASES: Record<string, string[]> = {
  file: [
    'file-provider',
    'file-index',
    'macos-spotlight-provider',
    'linux-native-file-provider',
    'files',
    'fs',
    'document',
    'everything-provider',
    'everything'
  ],
  app: ['app-provider', 'applications', 'apps'],
  plugin: ['plugin-features', 'plugins', 'extension', 'extensions'],
  preview: ['preview-provider']
}

const PROVIDER_CATEGORY_MAP: Record<string, string> = {
  'app-provider': 'app',
  'file-provider': 'file',
  'everything-provider': 'file',
  'macos-spotlight-provider': 'file',
  'linux-native-file-provider': 'file',
  'plugin-features': 'plugin',
  'preview-provider': 'preview'
}

const EVERYTHING_PROVIDER_FILTERS = new Set(['everything', 'everything-provider'])
const FILE_PROVIDER_FILTERS = new Set([
  'file-provider',
  'file-index',
  'macos-spotlight-provider',
  'linux-native-file-provider'
])
const FILE_CATEGORY_FILTERS = new Set(['file', 'files', 'fs', 'document'])

const EPHEMERAL_QUERY_KEYS = new Set([
  'text',
  'inputs',
  'sessionId',
  'requestId',
  'reqId',
  'timestamp',
  'timestampMs',
  'time',
  'traceId',
  '_traceId',
  'callerId',
  'id',
  'uuid',
  'trace'
])
export interface ParsedSearchQuery {
  raw: string
  text: string
  providerFilter?: string
}

export type ExtendedProviderStatus = 'success' | 'timeout' | 'error' | 'aborted'

export type SearchTraceSourceStat = {
  providerId?: string
  provider?: string
  status?: ExtendedProviderStatus
  duration?: number
  resultCount?: number
}

export interface SearchTraceProviderSummary {
  total: number
  byStatus: Partial<Record<ExtendedProviderStatus, number>>
  topSlow: Array<{ providerId: string; durationMs: number; status: string; resultCount: number }>
}

/** Shared gate: preserve the existing Latin threshold while admitting short Han queries. */
export function isDeferredSemanticQueryEligible(text: string): boolean {
  const normalized = text.trim()
  return normalized.length >= 3 || /^\p{Script=Han}{1,2}$/u.test(normalized)
}

/**
 * Whether an item is owned by the local file index rather than an independent native file provider
 * (`everything-provider`, `macos-spotlight-provider`, `linux-native-file-provider`,
 * `windows-shell-file-provider`).
 *
 * `SearchUsageService.injectUsageStats` canonicalizes native file providers onto the indexed source
 * id in `meta._originalSourceId` so usage counts and recommendation deduplication stay unified.
 * Checking `item.source` first keeps live and cached native file results out of `file-provider`'s
 * watch-root and missing-file filters, while non-file carriers such as rebuilt `recommendation-grid`
 * cards still inherit index ownership through `meta._originalSourceId`.
 */
export function isIndexOwnedFileItem(item: TuffItem, indexedSourceId: string): boolean {
  if (item.source.id === indexedSourceId) return true
  if (item.source.type === 'file') return false
  return item.meta?._originalSourceId === indexedSourceId
}

export function resolveProviderCategory(providerId: string): string {
  if (PROVIDER_CATEGORY_MAP[providerId]) return PROVIDER_CATEGORY_MAP[providerId]
  if (providerId.includes('file')) return 'file'
  if (providerId.includes('app')) return 'app'
  if (providerId.includes('plugin')) return 'plugin'
  return 'other'
}

export function parseProviderFilter(input: string): ParsedSearchQuery {
  if (!input) return { raw: input, text: input }

  const filterMatch = input.match(/^@([\w-]+)\s*(.*)$/)
  if (filterMatch) {
    return {
      raw: input,
      providerFilter: filterMatch[1].toLowerCase(),
      text: filterMatch[2].trim()
    }
  }

  return { raw: input, text: input }
}

export function matchesProviderFilter(providerId: string, filter: string): boolean {
  const normalizedId = providerId.toLowerCase()
  const normalizedFilter = filter.toLowerCase()

  if (normalizedId === normalizedFilter) return true
  if (normalizedId.includes(normalizedFilter)) return true

  const aliases = PROVIDER_ALIASES[normalizedFilter]
  return aliases?.some((alias) => normalizedId.includes(alias)) ?? false
}

export function isExplicitEverythingProviderFilter(filter?: string): boolean {
  return typeof filter === 'string' && EVERYTHING_PROVIDER_FILTERS.has(filter.toLowerCase())
}

export function isExplicitFileProviderFilter(filter?: string): boolean {
  return typeof filter === 'string' && FILE_PROVIDER_FILTERS.has(filter.toLowerCase())
}

export function isExplicitFileCategoryFilter(filter?: string): boolean {
  return typeof filter === 'string' && FILE_CATEGORY_FILTERS.has(filter.toLowerCase())
}

export function getActivationKey(activation: IProviderActivate): string {
  if (activation.id === 'plugin-features' && activation.meta?.pluginName) {
    return `${activation.id}:${activation.meta.pluginName}`
  }
  return activation.id
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`
  }
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`
}

const LARGE_INPUT_HASH_THRESHOLD = 4_096
const LARGE_INPUT_HASH_SAMPLE = 1_024

function hashCachePart(value: unknown): string {
  if (typeof value === 'string' && value.length > LARGE_INPUT_HASH_THRESHOLD) {
    // Avoid synchronously hashing multi-megabyte base64 clipboard payloads on every keystroke.
    const mid = Math.floor((value.length - LARGE_INPUT_HASH_SAMPLE) / 2)
    return crypto
      .createHash('sha1')
      .update(
        `${value.length}:${value.slice(0, LARGE_INPUT_HASH_SAMPLE)}:${value.slice(mid, mid + LARGE_INPUT_HASH_SAMPLE)}:${value.slice(-LARGE_INPUT_HASH_SAMPLE)}`
      )
      .digest('hex')
      .slice(0, 16)
  }
  return crypto.createHash('sha1').update(stableStringify(value)).digest('hex').slice(0, 16)
}

export function buildSearchCacheKey(
  query: TuffQuery,
  providerFilter: string | undefined,
  activatedProviders: ReadonlyMap<string, IProviderActivate> | null,
  options: { providerConfigSignature?: string } = {}
): string {
  const rawQuery = query as unknown as Record<string, unknown>
  const queryExtras: Record<string, unknown> = {}
  for (const key of Object.keys(rawQuery).sort()) {
    if (EPHEMERAL_QUERY_KEYS.has(key) || key.startsWith('_')) continue
    queryExtras[key] = rawQuery[key]
  }

  const inputs = (query.inputs ?? []).map((input) => {
    const rawInput = input as unknown as Record<string, unknown>
    let contentValue = rawInput.content ?? ''
    if (typeof contentValue === 'string') {
      const trimmed = contentValue.trim()
      if (
        (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']'))
      ) {
        try {
          const parsed = JSON.parse(trimmed)
          if (parsed && typeof parsed === 'object') {
            contentValue = parsed
          }
        } catch {
          // preserve literal string
        }
      }
    }
    return {
      type: input.type,
      contentHash: hashCachePart(contentValue),
      metaHash: hashCachePart(
        Object.fromEntries(Object.entries(rawInput).filter(([key]) => key !== 'content'))
      )
    }
  })

  return hashCachePart({
    text: query.text || '',
    providerFilter: providerFilter || '',
    providerConfigSignature: options.providerConfigSignature || '',
    activatedProviders: activatedProviders ? Array.from(activatedProviders.keys()).sort() : [],
    inputs,
    extras: queryExtras
  })
}

export function roundDuration(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.max(0, Math.round(value))
}

export function toQueryHash(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 12)
}

export function buildProviderSummary(
  sourceStats: SearchTraceSourceStat[]
): SearchTraceProviderSummary {
  const byStatus: Partial<Record<ExtendedProviderStatus, number>> = {}
  for (const stat of sourceStats) {
    const status = stat.status ?? 'success'
    byStatus[status] = (byStatus[status] ?? 0) + 1
  }

  const topSlow = sourceStats
    .map((stat) => ({
      providerId: stat.providerId || stat.provider || 'unknown',
      durationMs: roundDuration(stat.duration) ?? 0,
      status: stat.status ?? 'success',
      resultCount: typeof stat.resultCount === 'number' ? stat.resultCount : 0
    }))
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, 3)

  return {
    total: sourceStats.length,
    byStatus,
    topSlow
  }
}

export function resolveSearchScene(query: TuffQuery, inputTypes: string[]): string {
  return inputTypes.includes('files')
    ? 'clipboard-files'
    : inputTypes.includes('image')
      ? 'clipboard-image'
      : inputTypes.includes('html')
        ? 'clipboard-html'
        : query.type === 'voice'
          ? 'voice'
          : 'text'
}

export function buildProviderTelemetry(sourceStats: SearchTraceSourceStat[]): {
  providerTimings: Record<string, number>
  providerResults: Record<string, number>
  providerStatus: Record<string, ExtendedProviderStatus>
  providerErrorCount: number
  providerTimeoutCount: number
} {
  const providerTimings: Record<string, number> = {}
  const providerResults: Record<string, number> = {}
  const providerStatus: Record<string, ExtendedProviderStatus> = {}
  let providerErrorCount = 0
  let providerTimeoutCount = 0

  for (const stat of sourceStats) {
    const providerId = stat.providerId || stat.provider || 'unknown'
    const status = stat.status ?? 'success'
    providerResults[providerId] = stat.resultCount || 0
    providerTimings[providerId] = stat.duration || 0
    providerStatus[providerId] = status
    if (status === 'error') providerErrorCount += 1
    if (status === 'timeout') providerTimeoutCount += 1
  }

  return {
    providerTimings,
    providerResults,
    providerStatus,
    providerErrorCount,
    providerTimeoutCount
  }
}
