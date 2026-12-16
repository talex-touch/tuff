import type { IExecuteArgs, TuffSearchResult, TuffQuery } from '@talex-touch/utils'
import type { FileFilterReason } from '@talex-touch/utils/common/file-filter-service'
import type { FileScanOptions } from '@talex-touch/utils/common/file-scan-constants'
import type { ProviderContext } from '../../search-engine/types'
import type { files as filesSchema } from '../../../../db/schema'
import type { ISearchProvider } from '@talex-touch/utils'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import {
  getFileIndexSupport,
  querySpotlightNative,
  type NativeSpotlightHit
} from '@talex-touch/tuff-native/file-index'
import { StorageList, TuffInputType, TuffSearchResultBuilder } from '@talex-touch/utils'
import { fileFilterService } from '@talex-touch/utils/common/file-filter-service'
import { getLogger } from '@talex-touch/utils/common/logger'
import { toTfileUrl } from '@talex-touch/utils/network'
import { resolveIndexedWatchRootSet } from '@talex-touch/utils/search'
import { app, shell } from 'electron'
import { normalizeTuffItemLocalAssets } from '../../../../utils/local-renderable-assets'
import { formatDuration } from '../../../../utils/logger'
import { getMainConfig } from '../../../storage'
import { searchLogger } from '../../search-engine/search-logger'
import { recordAcceptedExecute, resolveExecuteEventId } from '../../search-engine/execute-recorder'
import type { FileIndexSettings } from './types'
import { EverythingIconCache } from './everything-icon-cache'
import { getFileAssetBridge, type IndexedFileAssets } from './file-asset-bridge'
import { getNativeFileArenaCoverage } from './native-file-arena-coverage'
import { getDirectoryLevelExclusionReason, mapFileToTuffItem } from './utils'
import { isLinkedWorktreeRoot } from './file-traversal-policy'

export interface NativeFileSearchCapabilities {
  platform: NodeJS.Platform
  supportsRealtime: boolean
  supportsMetadata: boolean
  supportsContent: boolean
}

export interface NativeFileSearchProvider extends ISearchProvider<ProviderContext> {
  readonly capabilities: NativeFileSearchCapabilities
  isSearchReady(): boolean
}

interface NativeFileSearchResult {
  path: string
  name: string
  extension: string
  size: number
  mtime: Date
  ctime: Date
  isDir: boolean
}

export type LinuxNativeSearchBackend =
  | 'plocate'
  | 'locate'
  | 'tracker3'
  | 'tracker'
  | 'baloo'
  | 'fd'
  | 'fdfind'

export type LinuxFileSearchCapabilityStatus = 'supported' | 'degraded' | 'unsupported'

export type LinuxFileSearchReasonCode =
  | 'LINUX_FILE_SEARCH_READY'
  | 'LINUX_FILE_SEARCH_UNINDEXED_FALLBACK'
  | 'LINUX_FILE_SEARCH_DB_MISSING'
  | 'LINUX_FILE_SEARCH_BACKEND_MISSING'
  | 'LINUX_FILE_SEARCH_NOT_PROBED'
  | 'LINUX_FILE_SEARCH_UNSUPPORTED_PLATFORM'

export interface LinuxFileSearchBackendProbe {
  backend: LinuxNativeSearchBackend
  command: string
  indexed: boolean
  available: boolean
  error?: string
}

export interface LinuxFileSearchDiagnostics {
  status: LinuxFileSearchCapabilityStatus
  platform: NodeJS.Platform
  activeBackend: LinuxNativeSearchBackend | null
  activeCommand: string | null
  indexed: boolean
  availableBackends: LinuxNativeSearchBackend[]
  probes: LinuxFileSearchBackendProbe[]
  reasonCode: LinuxFileSearchReasonCode
  recovery?: string
  lastError: string | null
}

interface LinuxBackendCandidateSpec {
  backend: LinuxNativeSearchBackend
  command: string
  probeArgs: readonly string[]
  indexed: boolean
}

export const LINUX_FILE_SEARCH_BACKEND_SPECS: readonly LinuxBackendCandidateSpec[] = [
  { backend: 'plocate', command: 'plocate', probeArgs: ['--version'], indexed: true },
  { backend: 'locate', command: 'locate', probeArgs: ['--version'], indexed: true },
  { backend: 'tracker3', command: 'tracker3', probeArgs: ['--version'], indexed: true },
  { backend: 'tracker', command: 'tracker', probeArgs: ['--version'], indexed: true },
  { backend: 'baloo', command: 'baloosearch', probeArgs: ['--version'], indexed: true },
  { backend: 'fd', command: 'fd', probeArgs: ['--version'], indexed: false },
  { backend: 'fdfind', command: 'fdfind', probeArgs: ['--version'], indexed: false }
] as const

export const LINUX_FILE_SEARCH_MISSING_RECOVERY =
  'Install a Linux file search backend: sudo apt install plocate fd-find (Ubuntu/Debian) or sudo dnf install plocate fd-find (Fedora), then run sudo updatedb.'

export const LINUX_FILE_SEARCH_UNINDEXED_RECOVERY =
  'Using unindexed directory walk fallback. For instant indexed search, install plocate (sudo apt install plocate && sudo updatedb) or enable Tracker/Baloo.'

export const LINUX_FILE_SEARCH_DB_MISSING_RECOVERY =
  'The locate database is missing or uninitialized. Run: sudo updatedb'

const nativeFileSearchLog = getLogger('file-provider').child('Native')
const execFileAsync = promisify(execFile)
const NATIVE_SEARCH_MAX_RESULTS = 50
export const DEFAULT_SPOTLIGHT_SEARCH_TIMEOUT_MS = 500
/**
 * Candidates examined per query before the result list is cut to its 50. The directory rule
 * below can drop most of a native backend's head — for "wx", mdfind's first 13 hits were one
 * build's `out/renderer/assets` — so the pool is wider than what is shown. It stays bounded
 * because each distinct parent directory costs a (cached) lookup.
 */
const NATIVE_SEARCH_CANDIDATE_POOL = 150
const NATIVE_SEARCH_DIRECTORY_CACHE_LIMIT = 2_048
/** A verdict can flip when a project marker appears beside a folder; re-read after this long. */
const NATIVE_SEARCH_DIRECTORY_CACHE_TTL_MS = 5 * 60_000
const NATIVE_ICON_WARMUP_LIMIT = 12
const MAC_SPOTLIGHT_DEFAULT_PATH_NAMES = ['home'] as const

interface MacSpotlightSearchRoot {
  path: string
  key: string
}

interface NativeSearchDirectoryVerdict {
  reason: Promise<FileFilterReason | null>
  expiresAt: number
}

/**
 * The file index's directory rule applied to native search results (D-b, 2026-09-26): a result
 * is hidden when its folder, or any folder between it and the search root, is one the index
 * never enters — build output beside a project marker, dependency folders, dot folders,
 * `~/Library`. Spotlight only used the file-level search rule, so a query like "wx" was answered
 * with `out/renderer/assets`, `dist/_nuxt`, `node_modules` and `~/Library/Application Support`
 * entries the index itself would never hold.
 *
 * Each level is judged by `getDirectoryLevelExclusionReason`, the same per-level rule the file
 * index applies to watched paths, and every directory's verdict (its own name plus everything
 * above it) is cached, so sibling results share one walk and a folder's entries are read at most
 * once per TTL. The search root itself is never judged: it is where the user asked to look.
 */
export class NativeSearchDirectoryFilter {
  private readonly verdicts = new Map<string, NativeSearchDirectoryVerdict>()

  constructor(
    private readonly normalizeKey: (directoryPath: string) => string,
    private readonly readdir: (directoryPath: string) => Promise<string[]> = (target) =>
      fs.readdir(target),
    private readonly now: () => number = Date.now,
    /** Scan options for the levels under one root key; see `findMacICloudDriveRootKey`. */
    private readonly levelOptionsOf: (rootKey: string | null) => FileScanOptions | undefined = () =>
      undefined
  ) {}

  /** Candidates whose folders the index would enter, in their original order, up to `limit`. */
  async selectVisible(
    candidates: readonly string[],
    limit: number,
    rootKeyOf: (filePath: string) => string | null = () => null
  ): Promise<string[]> {
    if (limit <= 0 || candidates.length === 0) return []
    const visible: string[] = []
    let cursor = 0

    while (cursor < candidates.length && visible.length < limit) {
      const remaining = limit - visible.length
      const batchSize =
        cursor === 0
          ? Math.min(candidates.length, remaining)
          : Math.min(candidates.length - cursor, Math.max(remaining, 8))
      const slice = candidates.slice(cursor, cursor + batchSize)
      cursor += batchSize

      const reasons = await Promise.all(
        slice.map((candidate) =>
          this.getDirectoryReason(path.dirname(candidate), rootKeyOf(candidate))
        )
      )
      for (let index = 0; index < slice.length && visible.length < limit; index += 1) {
        if (reasons[index] === null) visible.push(slice[index]!)
      }
    }

    return visible
  }

  /** Drops directory results that are themselves folders the index never enters. */
  async dropExcludedDirectories(
    results: NativeFileSearchResult[],
    rootKeyOf: (filePath: string) => string | null = () => null
  ): Promise<NativeFileSearchResult[]> {
    if (results.length === 0 || results.every((result) => !result.isDir)) {
      return results
    }
    const reasons = await Promise.all(
      results.map((result) =>
        result.isDir
          ? this.getDirectoryReason(result.path, rootKeyOf(result.path))
          : Promise.resolve(null)
      )
    )
    return results.filter((_result, index) => reasons[index] === null)
  }

  private getDirectoryReason(
    directoryPath: string,
    rootKey: string | null
  ): Promise<FileFilterReason | null> {
    const normalizedDir = this.normalizeKey(directoryPath)
    const key = `${rootKey ?? ''}\u0000${normalizedDir}`
    const now = this.now()
    const cached = this.verdicts.get(key)
    if (cached && cached.expiresAt > now) {
      // Refresh recency: Map order is the eviction order.
      this.verdicts.delete(key)
      this.verdicts.set(key, cached)
      return cached.reason
    }

    const reason = this.resolveDirectoryReason(directoryPath, normalizedDir, rootKey)
    this.verdicts.delete(key)
    this.verdicts.set(key, {
      reason,
      expiresAt: now + NATIVE_SEARCH_DIRECTORY_CACHE_TTL_MS
    })
    while (this.verdicts.size > NATIVE_SEARCH_DIRECTORY_CACHE_LIMIT) {
      const oldest = this.verdicts.keys().next().value
      if (oldest === undefined) break
      this.verdicts.delete(oldest)
    }
    return reason
  }

  private async resolveDirectoryReason(
    directoryPath: string,
    normalizedDir: string,
    rootKey: string | null
  ): Promise<FileFilterReason | null> {
    if (rootKey !== null && normalizedDir === rootKey) return null
    // Ancestors first: inside an excluded tree nothing below needs its own (possibly readdir)
    // check.
    const parent = path.dirname(directoryPath)
    if (parent !== directoryPath) {
      const inherited = await this.getDirectoryReason(parent, rootKey)
      if (inherited) return inherited
    }
    const reason = await getDirectoryLevelExclusionReason(
      directoryPath,
      this.readdir,
      this.levelOptionsOf(rootKey)
    )
    return reason ?? ((await isLinkedWorktreeRoot(directoryPath)) ? 'development-path' : null)
  }
}

function normalizeMacSpotlightPathKey(filePath: string): string {
  const resolved = path.resolve(filePath.trim()).replace(/\\/g, '/')
  const withoutTrailingSlash = resolved.length > 1 ? resolved.replace(/\/+$/, '') : resolved
  return withoutTrailingSlash.toLowerCase()
}

function createMacSpotlightSearchRoots(candidates: string[]): MacSpotlightSearchRoot[] {
  const rootSet = resolveIndexedWatchRootSet({
    basePaths: candidates.map((candidate) =>
      typeof candidate === 'string' && candidate.trim() ? path.resolve(candidate.trim()) : ''
    ),
    normalizePath: normalizeMacSpotlightPathKey
  })
  return rootSet.paths.map((rootPath, index) => ({
    path: rootPath,
    key: rootSet.normalizedPaths[index]!
  }))
}

function readFileIndexExtraPaths(): string[] {
  try {
    const settings = getMainConfig(StorageList.FILE_INDEX_SETTINGS) as
      | Partial<FileIndexSettings>
      | undefined
    return Array.isArray(settings?.extraPaths)
      ? settings.extraPaths.filter((value): value is string => typeof value === 'string')
      : []
  } catch {
    return []
  }
}

function getDefaultMacSpotlightSearchPathCandidates(): string[] {
  const candidates: string[] = []

  for (const name of MAC_SPOTLIGHT_DEFAULT_PATH_NAMES) {
    try {
      const value = app.getPath(name)
      if (value) candidates.push(value)
    } catch {
      // Ignore unavailable Electron paths and continue with remaining roots.
    }
  }

  return candidates
}

function getMacSpotlightSearchRoots(): MacSpotlightSearchRoot[] {
  return createMacSpotlightSearchRoots([
    ...getDefaultMacSpotlightSearchPathCandidates(),
    ...readFileIndexExtraPaths()
  ])
}

function findMacSpotlightSearchRootKeyByKey(
  fileKey: string,
  roots: readonly MacSpotlightSearchRoot[]
): string | null {
  return (
    roots.find((root) => fileKey === root.key || fileKey.startsWith(`${root.key}/`))?.key ?? null
  )
}

function isWithinMacSpotlightSearchRoots(
  filePath: string,
  roots: readonly MacSpotlightSearchRoot[]
): boolean {
  return findMacSpotlightSearchRootKeyByKey(normalizeMacSpotlightPathKey(filePath), roots) !== null
}

function resolveUncoveredSpotlightRoots(
  searchRoots: readonly MacSpotlightSearchRoot[],
  arenaRoots: readonly string[],
  uncoveredSubtreeRoots: readonly string[] = []
): MacSpotlightSearchRoot[] {
  const arenaKeys = Array.from(
    new Set(
      arenaRoots
        .filter((root): root is string => typeof root === 'string' && root.trim().length > 0)
        .map((root) => normalizeMacSpotlightPathKey(root))
    )
  )
  if (arenaKeys.length === 0) return [...searchRoots]
  const uncovered = searchRoots.filter(
    (root) =>
      !arenaKeys.some(
        (arenaKey) =>
          arenaKey === '/' || root.key === arenaKey || root.key.startsWith(`${arenaKey}/`)
      )
  )
  if (uncoveredSubtreeRoots.length === 0) return uncovered

  const existingKeys = new Set(uncovered.map((root) => root.key))
  const combined = [...uncovered]
  for (const rawSubtree of uncoveredSubtreeRoots) {
    if (typeof rawSubtree !== 'string' || !rawSubtree.trim()) continue
    const resolvedSubtree = path.resolve(rawSubtree.trim())
    const subtreeKey = normalizeMacSpotlightPathKey(resolvedSubtree)
    if (existingKeys.has(subtreeKey)) continue
    if (findMacSpotlightSearchRootKeyByKey(subtreeKey, searchRoots) === null) continue
    existingKeys.add(subtreeKey)
    combined.push({ path: resolvedSubtree, key: subtreeKey })
  }
  return combined
}

let cachedMacHomePath: string | null = null
let cachedMacICloudRootKey: string | null = null

/**
 * iCloud Drive is the exception to the `~/Library` rule (user decision, 2026-09-26): the user's own
 * documents live in `~/Library/Mobile Documents` — `com~apple~CloudDocs` plus one container per
 * app (Pages, Numbers, ...). A result inside it is judged from that folder down, the way a search
 * root is, so `~/Library` above it never hides it while `node_modules` or build output below it
 * still do.
 */
function getMacICloudDriveRootKey(): string | null {
  try {
    const home = app.getPath('home')
    if (!home) return null
    if (home !== cachedMacHomePath) {
      cachedMacHomePath = home
      cachedMacICloudRootKey = normalizeMacSpotlightPathKey(
        path.join(home, 'Library', 'Mobile Documents')
      )
    }
    return cachedMacICloudRootKey
  } catch {
    return null
  }
}

function emptyResult(query: TuffQuery): TuffSearchResult {
  return new TuffSearchResultBuilder(query).build()
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    ('name' in error || 'code' in error) &&
    ((error as { name?: string }).name === 'AbortError' ||
      (error as { code?: string }).code === 'ABORT_ERR')
  )
}

function normalizeExtension(filePath: string): string {
  return path.extname(filePath).toLowerCase().replace(/^\./, '')
}

async function toNativeResult(filePath: string): Promise<NativeFileSearchResult | null> {
  try {
    const stats = await fs.stat(filePath)
    return {
      path: filePath,
      name: path.basename(filePath),
      extension: normalizeExtension(filePath),
      size: stats.size,
      mtime: stats.mtime,
      ctime: stats.ctime,
      isDir: stats.isDirectory()
    }
  } catch {
    return null
  }
}

async function buildNativeSearchItems(
  provider: Pick<NativeFileSearchProvider, 'id' | 'name'>,
  query: TuffQuery,
  results: NativeFileSearchResult[],
  iconCache?: EverythingIconCache
): Promise<TuffSearchResult> {
  const searchText = query.text.trim()
  const now = Date.now()
  let scheduledIconWarmups = 0
  // Spotlight knows the path; the index knows the thumbnail. Without this lookup an image
  // result went out as its own path, which tfile refuses under ~/Pictures, and the row showed
  // the renderer's "image failed" square where the picture belonged.
  const bridge = getFileAssetBridge()
  const indexed = bridge
    ? await bridge.lookupIndexedFiles(results.map((result) => result.path))
    : new Map<string, IndexedFileAssets>()
  const items = results.flatMap((result, index) => {
    const known = indexed.get(result.path)
    const fileObj =
      known?.file ??
      ({
        id: index,
        path: result.path,
        name: result.name,
        displayName: null,
        extension: result.extension,
        size: result.size,
        mtime: result.mtime,
        ctime: result.ctime,
        lastIndexedAt: new Date(),
        isDir: result.isDir,
        type: result.isDir ? ('directory' as const) : ('file' as const),
        content: null,
        embeddingStatus: 'none' as const
      } satisfies typeof filesSchema.$inferSelect)

    const iconSource = { mtimeMs: result.mtime.getTime(), size: result.size }
    const cachedIcon = iconCache?.get(result.path, iconSource)
    const extensions: Record<string, string> = { ...(known?.extensions ?? {}) }
    if (cachedIcon) {
      extensions.icon = cachedIcon
      delete extensions.iconMeta
    }
    const item = mapFileToTuffItem(
      fileObj,
      extensions,
      provider.id,
      provider.name || provider.id,
      cachedIcon || result.isDir || scheduledIconWarmups >= NATIVE_ICON_WARMUP_LIMIT
        ? undefined
        : (file) => {
            scheduledIconWarmups += 1
            void iconCache?.ensure(file.path, iconSource)
          },
      known && bridge
        ? (file) => {
            void bridge.ensureThumbnail(file, extensions).catch(() => undefined)
          }
        : undefined
    )
    const daysSinceModified = (now - result.mtime.getTime()) / (1000 * 3600 * 24)
    const recencyScore = Number.isFinite(daysSinceModified)
      ? Math.exp(-0.05 * Math.max(0, daysSinceModified))
      : 0
    const positionScore = results.length > 0 ? 1 - (index / results.length) * 0.5 : 1
    item.scoring = {
      final: positionScore * 0.7 + recencyScore * 0.3,
      match: 1,
      recency: recencyScore,
      frequency: 0,
      base: positionScore,
      match_details: { type: 'exact', query: searchText }
    }
    item.meta = {
      ...item.meta,
      file: {
        ...item.meta?.file,
        path: result.path,
        isDir: result.isDir
      },
      extension: {
        ...(item.meta?.extension ?? {}),
        nativeSearch: true
      }
    }

    const basicIcon = item.render.basic?.icon
    if (
      !item.render.preview?.image &&
      basicIcon &&
      (basicIcon.type === 'class' || (basicIcon.type === 'file' && basicIcon.value === result.path))
    ) {
      if (basicIcon.type === 'file') {
        item.render = {
          ...item.render,
          basic: {
            ...item.render.basic!,
            icon: {
              ...basicIcon,
              type: 'url',
              value: toTfileUrl(result.path)
            }
          }
        }
      }
      return [item]
    }

    const normalized = normalizeTuffItemLocalAssets(item, {
      dropMissingFile: false,
      fallbackKind: result.isDir ? 'folder' : 'file'
    })
    return normalized.item ? [normalized.item] : []
  })

  return new TuffSearchResultBuilder(query).setItems(items).build()
}

abstract class BaseNativeFileSearchProvider implements NativeFileSearchProvider {
  readonly type = 'file' as const
  readonly supportedInputTypes = [TuffInputType.Text, TuffInputType.Files]
  // Deferred, not fast: a native lookup is a child process that takes hundreds of milliseconds
  // (Spotlight ~300-900ms on a real library), which can never fit the 80ms fast-layer window. As
  // a fast provider it only ever arrived as a late result, ~1s after the snapshot had already
  // shrunk the window - the bounce users saw on every pause while typing.
  readonly priority = 'deferred' as const
  private readonly iconCache = new EverythingIconCache()
  protected available = false
  protected lastError: string | null = null

  abstract readonly id: string
  abstract readonly name: string
  abstract readonly capabilities: NativeFileSearchCapabilities
  protected abstract detect(): Promise<boolean>
  protected abstract searchNative(
    text: string,
    signal: AbortSignal
  ): Promise<NativeFileSearchResult[]>

  async onLoad(): Promise<void> {
    if (process.platform !== this.capabilities.platform) {
      this.available = false
      return
    }

    try {
      this.available = await this.detect()
      this.lastError = null
      nativeFileSearchLog.info(
        `[${this.id}] native file search ${this.available ? 'ready' : 'unavailable'}`
      )
    } catch (error) {
      this.available = false
      this.lastError = error instanceof Error ? error.message : String(error)
      nativeFileSearchLog.debug(`[${this.id}] native file search detection failed`, {
        error: this.lastError
      })
    }
  }

  isSearchReady(): boolean {
    return process.platform === this.capabilities.platform && this.available
  }

  protected isSupersededByNativeIndex(_query: TuffQuery): boolean {
    return false
  }

  async onSearch(query: TuffQuery, signal: AbortSignal): Promise<TuffSearchResult> {
    const searchText = query.text.trim()
    if (
      !searchText ||
      !this.isSearchReady() ||
      signal.aborted ||
      this.isSupersededByNativeIndex(query)
    ) {
      return emptyResult(query)
    }

    const startedAt = performance.now()
    searchLogger.logProviderSearch(this.id, searchText, this.name)

    try {
      const results = await this.searchNative(searchText, signal)
      if (signal.aborted || results.length === 0) {
        return emptyResult(query)
      }
      nativeFileSearchLog.debug(`[${this.id}] search completed`, {
        queryLength: searchText.length,
        results: results.length,
        duration: formatDuration(performance.now() - startedAt)
      })
      return await buildNativeSearchItems(this, query, results, this.iconCache)
    } catch (error) {
      if (!isAbortError(error)) {
        this.lastError = error instanceof Error ? error.message : String(error)
        nativeFileSearchLog.debug(`[${this.id}] search failed`, { error: this.lastError })
      }
      return emptyResult(query)
    }
  }

  async onExecute(args: IExecuteArgs): Promise<null> {
    const filePath = args.item.meta?.file?.path
    if (!filePath) return null
    try {
      await fs.access(filePath)
      const openError = await shell.openPath(filePath)
      if (openError) {
        nativeFileSearchLog.debug(`[${this.id}] open failed`, { error: openError })
        return null
      }
      recordAcceptedExecute({
        item: args.item,
        sessionId: args.searchResult?.sessionId ?? null,
        entryPoint: 'core-box',
        eventId: resolveExecuteEventId(args.eventId)
      }).catch((error) => {
        nativeFileSearchLog.debug(`[${this.id}] failed to record open usage`, { error })
      })
    } catch (error) {
      if (!isAbortError(error)) {
        nativeFileSearchLog.debug(`[${this.id}] open failed`, { error })
      }
    }
    return null
  }
}

function isProcessTimeoutError(error: unknown): boolean {
  if (error instanceof Error && error.name === 'TimeoutError') return true
  if (error && typeof error === 'object') {
    if ('code' in error && error.code === 'ETIMEDOUT') return true
    if ('killed' in error && Boolean(error.killed)) return true
  }
  return false
}

async function querySpotlightWithAbortAndTimeout(
  text: string,
  rootPaths: string[],
  limit: number,
  timeoutMs: number,
  signal: AbortSignal
): Promise<{ hits: NativeSpotlightHit[]; aborted: boolean; timedOut: boolean }> {
  if (signal.aborted) {
    return { hits: [], aborted: true, timedOut: false }
  }

  let timer: NodeJS.Timeout | null = null
  let onAbort: (() => void) | null = null
  const nativePromise = querySpotlightNative(text, rootPaths, limit, timeoutMs)

  const guardPromise = new Promise<{
    hits: NativeSpotlightHit[]
    aborted: boolean
    timedOut: boolean
  }>((resolve) => {
    onAbort = () => resolve({ hits: [], aborted: true, timedOut: false })
    signal.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      resolve({ hits: [], aborted: false, timedOut: true })
    }, timeoutMs + 50)
    timer.unref?.()
  })

  try {
    const result = await Promise.race([
      nativePromise.then((hits) => ({ hits, aborted: false, timedOut: false })),
      guardPromise
    ])
    if (result.aborted || result.timedOut) {
      void nativePromise.catch(() => undefined)
    }
    return result
  } finally {
    if (timer !== null) clearTimeout(timer)
    if (onAbort !== null) signal.removeEventListener('abort', onAbort)
  }
}

class MacSpotlightFileProvider extends BaseNativeFileSearchProvider {
  readonly id = 'macos-spotlight-provider'
  readonly name = 'Spotlight Search'
  readonly capabilities: NativeFileSearchCapabilities = {
    platform: 'darwin',
    supportsRealtime: true,
    supportsMetadata: true,
    supportsContent: true
  }
  private readonly directoryFilter = new NativeSearchDirectoryFilter(
    normalizeMacSpotlightPathKey,
    undefined,
    undefined,
    // Inside iCloud Drive the `~/Library` system-path pattern would still match every level, so
    // it is off there; name rules (dependencies, dot folders, build output) still apply.
    (rootKey) =>
      rootKey !== null && rootKey === getMacICloudDriveRootKey()
        ? { enableSystemPathFilter: false }
        : undefined
  )

  protected async detect(): Promise<boolean> {
    if (getFileIndexSupport().hasNativeSpotlight) {
      return true
    }
    await execFileAsync('mdfind', ['-version'], { timeout: 1000 }).catch(() => undefined)
    return true
  }

  private isExplicitSpotlightQuery(query: TuffQuery): boolean {
    const raw = query.text.trim()
    if (/^@spotlight(?:\s|$)/i.test(raw)) return true
    const filters = query.filters
    if (Array.isArray(filters)) {
      for (const filter of filters) {
        const value = typeof filter?.value === 'string' ? filter.value.trim().toLowerCase() : ''
        if (value === 'spotlight' || value === this.id) return true
      }
    }
    return false
  }

  private async finalizeSpotlightPaths(
    rawPaths: Iterable<string>,
    searchRoots: MacSpotlightSearchRoot[],
    iCloudRootKey: string | null,
    signal: AbortSignal,
    nativeHitsByPath?: ReadonlyMap<string, NativeSpotlightHit>
  ): Promise<NativeFileSearchResult[]> {
    const seen = new Set<string>()
    const rootKeyByCandidate = new Map<string, string | null>()
    const candidates: string[] = []

    for (const rawEntry of rawPaths) {
      const trimmed = rawEntry.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)

      const entryKey = normalizeMacSpotlightPathKey(trimmed)
      const searchRootKey = findMacSpotlightSearchRootKeyByKey(entryKey, searchRoots)
      if (searchRootKey === null) continue
      if (fileFilterService.getSearchExclusionReason({ path: trimmed }) !== null) continue

      const rootKey =
        iCloudRootKey && entryKey.startsWith(`${iCloudRootKey}/`) ? iCloudRootKey : searchRootKey
      rootKeyByCandidate.set(trimmed, rootKey)
      candidates.push(trimmed)
      if (candidates.length >= NATIVE_SEARCH_CANDIDATE_POOL) break
    }

    if (candidates.length === 0 || signal.aborted) return []

    const rootKeyOf = (entry: string): string | null => {
      if (rootKeyByCandidate.has(entry)) {
        return rootKeyByCandidate.get(entry) ?? null
      }
      const entryKey = normalizeMacSpotlightPathKey(entry)
      return (
        (iCloudRootKey && entryKey.startsWith(`${iCloudRootKey}/`) ? iCloudRootKey : null) ??
        findMacSpotlightSearchRootKeyByKey(entryKey, searchRoots)
      )
    }

    const paths = await this.directoryFilter.selectVisible(
      candidates,
      NATIVE_SEARCH_MAX_RESULTS,
      rootKeyOf
    )
    if (signal.aborted || paths.length === 0) return []
    const results = await Promise.all(
      paths.map((filePath) => {
        const nativeHit = nativeHitsByPath?.get(filePath)
        if (nativeHit) {
          const isDir = Boolean(nativeHit.isDir)
          const mtimeMs = Number.isFinite(nativeHit.mtimeMs) ? nativeHit.mtimeMs : 0
          const size = !isDir && Number.isFinite(nativeHit.size) ? nativeHit.size : 0
          const name = nativeHit.name || path.basename(filePath)
          return Promise.resolve<NativeFileSearchResult>({
            path: filePath,
            name,
            extension: isDir ? '' : normalizeExtension(filePath),
            size,
            mtime: new Date(mtimeMs),
            ctime: new Date(mtimeMs),
            isDir
          })
        }
        return toNativeResult(filePath)
      })
    )
    return await this.directoryFilter.dropExcludedDirectories(
      results.filter((result): result is NativeFileSearchResult => Boolean(result)),
      rootKeyOf
    )
  }

  protected override isSupersededByNativeIndex(query: TuffQuery): boolean {
    // Retain explicit `@spotlight` or spotlight-filtered queries even when NativeFileArena is active.
    if (this.isExplicitSpotlightQuery(query)) return false
    const coverage = getNativeFileArenaCoverage()
    if (!coverage?.isActive()) return false
    const searchRoots = getMacSpotlightSearchRoots()
    if (searchRoots.length === 0) return true
    return (
      resolveUncoveredSpotlightRoots(
        searchRoots,
        coverage.getActiveRoots(),
        coverage.getUncoveredSubtreeRoots?.() ?? []
      ).length === 0
    )
  }

  protected async searchNative(
    text: string,
    signal: AbortSignal
  ): Promise<NativeFileSearchResult[]> {
    if (signal.aborted) return []
    const explicitSpotlight = /^@spotlight(?:\s|$)/i.test(text)
    const effectiveText = explicitSpotlight ? text.replace(/^@spotlight\s*/i, '').trim() : text
    if (!effectiveText) return []

    const allSearchRoots = getMacSpotlightSearchRoots()
    if (allSearchRoots.length === 0) {
      return []
    }
    const coverage = getNativeFileArenaCoverage()
    const searchRoots =
      !explicitSpotlight && coverage?.isActive()
        ? resolveUncoveredSpotlightRoots(
            allSearchRoots,
            coverage.getActiveRoots(),
            coverage.getUncoveredSubtreeRoots?.() ?? []
          )
        : allSearchRoots
    if (searchRoots.length === 0) {
      return []
    }

    const iCloudRootKey = getMacICloudDriveRootKey()
    const timeout =
      Number(process.env.TUFF_SPOTLIGHT_TIMEOUT_MS) || DEFAULT_SPOTLIGHT_SEARCH_TIMEOUT_MS

    if (getFileIndexSupport().hasNativeSpotlight) {
      try {
        const nativeOutcome = await querySpotlightWithAbortAndTimeout(
          effectiveText,
          searchRoots.map((root) => root.path),
          NATIVE_SEARCH_CANDIDATE_POOL,
          timeout,
          signal
        )
        if (nativeOutcome.aborted || signal.aborted) return []
        if (nativeOutcome.timedOut) {
          nativeFileSearchLog.debug(
            `[${this.id}] in-process Spotlight MDQuery timed out after ${timeout}ms, skipping`
          )
          return []
        }
        const hitsByPath = new Map<string, NativeSpotlightHit>()
        const hitPaths: string[] = []
        for (const hit of nativeOutcome.hits) {
          const trimmed = hit.path.trim()
          if (!trimmed || hitsByPath.has(trimmed)) continue
          hitsByPath.set(trimmed, hit)
          hitPaths.push(trimmed)
        }
        return await this.finalizeSpotlightPaths(
          hitPaths,
          searchRoots,
          iCloudRootKey,
          signal,
          hitsByPath
        )
      } catch (error) {
        if (signal.aborted) return []
        nativeFileSearchLog.debug(
          `[${this.id}] in-process Spotlight MDQuery failed, falling back to mdfind`,
          { error }
        )
      }
    }

    const escaped = effectiveText.replace(/["\\]/g, '\\$&')
    // File-name only. The display-name clause made mdfind ~3x slower for the same result set:
    // 900-1245ms vs 300-350ms on a 6GB-index library, with the paths returned being identical.
    const query = `kMDItemFSName == "*${escaped}*"cd`
    const scopeArgs = searchRoots.flatMap((root) => ['-onlyin', root.path])
    let stdout = ''
    try {
      const result = await execFileAsync('mdfind', ['-0', ...scopeArgs, query], {
        timeout,
        killSignal: 'SIGKILL',
        maxBuffer: 1024 * 1024 * 5,
        signal
      })
      stdout = result.stdout
    } catch (error: unknown) {
      if (signal.aborted) return []
      if (isProcessTimeoutError(error)) {
        nativeFileSearchLog.debug(`[${this.id}] mdfind timed out after ${timeout}ms, skipping`)
        return []
      }
      throw error
    }
    return await this.finalizeSpotlightPaths(stdout.split('\0'), searchRoots, iCloudRootKey, signal)
  }
}

function getLinuxSearchRoots(): string[] {
  const candidates: string[] = []
  try {
    const home = app.getPath('home')
    if (home) candidates.push(home)
  } catch {
    const fallbackHome = os.homedir()
    if (fallbackHome) candidates.push(fallbackHome)
  }
  candidates.push(...readFileIndexExtraPaths())

  const normalized = new Set<string>()
  const roots: string[] = []
  for (const candidate of candidates) {
    const trimmed = candidate.trim()
    if (!trimmed) continue
    const resolved = path.resolve(trimmed)
    // Never hand `/` to unindexed fd/fdfind walks (would traverse /proc, /sys, /dev).
    if (resolved === '/') continue
    if (normalized.has(resolved)) continue
    normalized.add(resolved)
    roots.push(resolved)
  }
  return roots
}

function isLocateDatabaseMissingError(error: unknown): boolean {
  const parts: string[] = []
  if (error instanceof Error) parts.push(error.message)
  if (error && typeof error === 'object') {
    const record = error as { stderr?: unknown; stdout?: unknown }
    if (typeof record.stderr === 'string') parts.push(record.stderr)
    if (typeof record.stdout === 'string') parts.push(record.stdout)
  }
  const combined = parts.join('\n').toLowerCase()
  return (
    combined.includes('plocate.db') ||
    combined.includes('mlocate.db') ||
    combined.includes('locate.db') ||
    combined.includes('can not stat') ||
    combined.includes('cannot stat') ||
    combined.includes('no such file or directory')
  )
}

export async function probeLinuxFileSearchBackends(
  options: {
    platform?: NodeJS.Platform
    probeCommand?: (command: string, args: readonly string[]) => Promise<void>
  } = {}
): Promise<LinuxFileSearchDiagnostics> {
  const platform = options.platform ?? process.platform
  if (platform !== 'linux') {
    return {
      status: 'unsupported',
      platform,
      activeBackend: null,
      activeCommand: null,
      indexed: false,
      availableBackends: [],
      probes: [],
      reasonCode: 'LINUX_FILE_SEARCH_UNSUPPORTED_PLATFORM',
      lastError: null
    }
  }

  const runProbe =
    options.probeCommand ??
    (async (command: string, args: readonly string[]) => {
      await execFileAsync(command, [...args], { timeout: 1000, killSignal: 'SIGKILL' })
    })

  const probes: LinuxFileSearchBackendProbe[] = []
  const availableSpecs: LinuxBackendCandidateSpec[] = []

  for (const spec of LINUX_FILE_SEARCH_BACKEND_SPECS) {
    try {
      await runProbe(spec.command, spec.probeArgs)
      probes.push({
        backend: spec.backend,
        command: spec.command,
        indexed: spec.indexed,
        available: true
      })
      availableSpecs.push(spec)
    } catch (error) {
      probes.push({
        backend: spec.backend,
        command: spec.command,
        indexed: spec.indexed,
        available: false,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const active = availableSpecs[0] ?? null
  const availableBackends = availableSpecs.map((spec) => spec.backend)

  if (!active) {
    return {
      status: 'unsupported',
      platform,
      activeBackend: null,
      activeCommand: null,
      indexed: false,
      availableBackends: [],
      probes,
      reasonCode: 'LINUX_FILE_SEARCH_BACKEND_MISSING',
      recovery: LINUX_FILE_SEARCH_MISSING_RECOVERY,
      lastError: null
    }
  }

  if (!active.indexed) {
    return {
      status: 'degraded',
      platform,
      activeBackend: active.backend,
      activeCommand: active.command,
      indexed: false,
      availableBackends,
      probes,
      reasonCode: 'LINUX_FILE_SEARCH_UNINDEXED_FALLBACK',
      recovery: LINUX_FILE_SEARCH_UNINDEXED_RECOVERY,
      lastError: null
    }
  }

  return {
    status: 'supported',
    platform,
    activeBackend: active.backend,
    activeCommand: active.command,
    indexed: true,
    availableBackends,
    probes,
    reasonCode: 'LINUX_FILE_SEARCH_READY',
    lastError: null
  }
}

class LinuxNativeFileProvider extends BaseNativeFileSearchProvider {
  readonly id = 'linux-native-file-provider'
  readonly name = 'Linux Native File Search'
  readonly capabilities: NativeFileSearchCapabilities = {
    platform: 'linux',
    supportsRealtime: false,
    supportsMetadata: true,
    supportsContent: false
  }
  private backend: LinuxNativeSearchBackend | null = null
  private availableBackends: LinuxNativeSearchBackend[] = []
  private diagnostics: LinuxFileSearchDiagnostics = {
    status: 'unsupported',
    platform: process.platform,
    activeBackend: null,
    activeCommand: null,
    indexed: false,
    availableBackends: [],
    probes: [],
    reasonCode: 'LINUX_FILE_SEARCH_NOT_PROBED',
    lastError: null
  }
  // No search roots here: the backends answer for the whole filesystem, so the walk runs to `/`.
  private readonly directoryFilter = new NativeSearchDirectoryFilter(
    (directoryPath) => directoryPath
  )

  getDiagnostics(): LinuxFileSearchDiagnostics {
    return {
      ...this.diagnostics,
      availableBackends: [...this.diagnostics.availableBackends],
      probes: this.diagnostics.probes.map((probe) => ({ ...probe })),
      lastError: this.diagnostics.lastError ?? this.lastError
    }
  }

  protected async detect(): Promise<boolean> {
    const probed = await probeLinuxFileSearchBackends({ platform: process.platform })
    this.diagnostics = probed
    this.backend = probed.activeBackend
    this.availableBackends = [...probed.availableBackends]

    if (probed.status === 'unsupported') {
      nativeFileSearchLog.warn(
        `[${this.id}] no Linux file search backend available (${probed.reasonCode})`,
        {
          meta: {
            reasonCode: probed.reasonCode,
            recovery: probed.recovery
          }
        }
      )
      return false
    }

    if (probed.status === 'degraded') {
      nativeFileSearchLog.warn(
        `[${this.id}] running in degraded unindexed mode via ${probed.activeBackend}`,
        {
          meta: {
            backend: probed.activeBackend,
            reasonCode: probed.reasonCode,
            recovery: probed.recovery
          }
        }
      )
    }

    return true
  }

  protected async searchNative(
    text: string,
    signal: AbortSignal
  ): Promise<NativeFileSearchResult[]> {
    if (!this.backend || signal.aborted) return []

    const orderedCandidates: LinuxNativeSearchBackend[] = [
      this.backend,
      ...this.availableBackends.filter((candidate) => candidate !== this.backend)
    ]

    let stdout = ''
    let executed = false
    let succeededBackend: LinuxNativeSearchBackend | null = null
    const dbMissingBackends = new Set<LinuxNativeSearchBackend>()
    let lastDbMissingMessage: string | undefined

    for (const activeBackend of orderedCandidates) {
      if (signal.aborted) return []
      const built = this.buildSearchCommand(text, activeBackend)
      if (!built) continue

      try {
        const result = await execFileAsync(built.command, built.args, {
          timeout: 1500,
          killSignal: 'SIGKILL',
          maxBuffer: 1024 * 1024 * 5,
          signal
        })
        stdout = result.stdout
        executed = true
        succeededBackend = activeBackend
        break
      } catch (error) {
        if (signal.aborted || isAbortError(error)) return []
        if (isProcessTimeoutError(error)) {
          nativeFileSearchLog.debug(
            `[${this.id}] ${activeBackend} timed out after 1500ms, skipping`
          )
          return []
        }

        if (
          (activeBackend === 'plocate' || activeBackend === 'locate') &&
          isLocateDatabaseMissingError(error)
        ) {
          dbMissingBackends.add(activeBackend)
          lastDbMissingMessage = error instanceof Error ? error.message : String(error)
          const nextCandidate =
            orderedCandidates.find((candidate) => !dbMissingBackends.has(candidate)) ?? null
          nativeFileSearchLog.warn(
            `[${this.id}] ${activeBackend} database missing; ${nextCandidate ? `falling back to ${nextCandidate}` : 'no secondary backend available'}`,
            {
              meta: {
                reasonCode: 'LINUX_FILE_SEARCH_DB_MISSING',
                recovery: LINUX_FILE_SEARCH_DB_MISSING_RECOVERY
              }
            }
          )
          if (nextCandidate) {
            continue
          }
          this.diagnostics = {
            ...this.diagnostics,
            status: 'degraded',
            activeBackend,
            activeCommand: activeBackend,
            indexed: false,
            reasonCode: 'LINUX_FILE_SEARCH_DB_MISSING',
            recovery: LINUX_FILE_SEARCH_DB_MISSING_RECOVERY,
            lastError: lastDbMissingMessage
          }
          return []
        }

        throw error
      }
    }

    if (executed && succeededBackend && dbMissingBackends.size > 0) {
      const succeededSpec = LINUX_FILE_SEARCH_BACKEND_SPECS.find(
        (spec) => spec.backend === succeededBackend
      )
      this.backend = succeededBackend
      this.diagnostics = {
        ...this.diagnostics,
        status: 'degraded',
        activeBackend: succeededBackend,
        activeCommand: succeededSpec?.command ?? succeededBackend,
        indexed: succeededSpec?.indexed ?? false,
        reasonCode: 'LINUX_FILE_SEARCH_DB_MISSING',
        recovery: LINUX_FILE_SEARCH_DB_MISSING_RECOVERY,
        lastError: lastDbMissingMessage ?? null
      }
    }

    if (!executed || signal.aborted) return []

    const candidates = this.parseOutput(stdout)
      .filter((entry) => fileFilterService.getSearchExclusionReason({ path: entry }) === null)
      .slice(0, NATIVE_SEARCH_CANDIDATE_POOL)
    const paths = await this.directoryFilter.selectVisible(candidates, NATIVE_SEARCH_MAX_RESULTS)
    if (signal.aborted) return []
    const results = await Promise.all(paths.map((filePath) => toNativeResult(filePath)))
    return await this.directoryFilter.dropExcludedDirectories(
      results.filter((result): result is NativeFileSearchResult => Boolean(result))
    )
  }

  private buildSearchCommand(
    text: string,
    backend: LinuxNativeSearchBackend = this.backend ?? 'locate'
  ): { command: string; args: string[] } | null {
    return buildLinuxFileSearchCommand(text, backend)
  }

  private parseOutput(stdout: string): string[] {
    return Array.from(
      new Set(
        stdout
          .split(/\r?\n/)
          .map((line) => line.trim().replace(/^file:\/\//, ''))
          .filter((line) => line.startsWith('/'))
      )
    )
  }
}

export function buildLinuxFileSearchCommand(
  text: string,
  backend: LinuxNativeSearchBackend,
  searchRoots?: readonly string[]
): { command: string; args: string[] } | null {
  // Ask for the candidate pool, not the visible 50: the directory rule drops part of it.
  const limit = String(NATIVE_SEARCH_CANDIDATE_POOL)
  switch (backend) {
    case 'plocate':
      return { command: 'plocate', args: ['-i', '-l', limit, '--', text] }
    case 'tracker3':
      return { command: 'tracker3', args: ['search', '--files', '--limit', limit, '--', text] }
    case 'tracker':
      return { command: 'tracker', args: ['search', '--files', '--limit', limit, '--', text] }
    case 'baloo':
      return { command: 'baloosearch', args: ['--limit', limit, '--', text] }
    case 'fd':
    case 'fdfind': {
      const roots = searchRoots ? [...searchRoots] : getLinuxSearchRoots()
      if (roots.length === 0) return null
      return {
        command: backend,
        args: [
          '--absolute-path',
          '--fixed-strings',
          '--ignore-case',
          '--max-results',
          limit,
          '--',
          text,
          ...roots
        ]
      }
    }
    case 'locate':
    default:
      return { command: 'locate', args: ['-i', '-l', limit, '--', text] }
  }
}

export const macSpotlightFileProvider = new MacSpotlightFileProvider()
export const linuxNativeFileProvider = new LinuxNativeFileProvider()

export const __test__ = {
  createMacSpotlightSearchRoots,
  isWithinMacSpotlightSearchRoots,
  resolveUncoveredSpotlightRoots
}
