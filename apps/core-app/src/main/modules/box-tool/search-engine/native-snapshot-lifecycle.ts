import fs from 'node:fs/promises'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import type {
  FileIndexCapabilities,
  NativeArenaIndexStats,
  NativeCancelTokenHandle,
  NativeFileArenaHandle
} from '@talex-touch/tuff-native/file-index'

/**
 * Exact Wave-2 unified provider bit flags aligned with `@w2-rust-mmap` (#65).
 * Represented as JS `number` (safe integer up to 53 bits, `u64` in Rust).
 */
export const UNIFIED_PROVIDER_BITS = {
  FILE: 1,
  APP: 2,
  PLUGIN_FEATURE: 4,
  PLUGIN_ENTITY: 8,
  COMMAND: 16,
  CONVERSATION: 32
} as const

export type UnifiedProviderBit = (typeof UNIFIED_PROVIDER_BITS)[keyof typeof UNIFIED_PROVIDER_BITS]

export interface UnifiedSearchItemInput {
  id: string
  providerBit?: number
  title: string
  subtitle?: string | null
  path?: string | null
  aliases?: string[]
  keywords?: string[]
  kindBias?: number
  usageScore?: number
  recencyMs?: number
  pinned?: boolean
  completionCount?: number
}

export interface UnifiedSearchOptions {
  providerMask?: number
  limit?: number
  minScore?: number
  nowMs?: number
  enableTypo?: boolean
  pinFirst?: boolean
  searchId?: number
}

export interface UnifiedSearchHit {
  id: string
  providerBit: number
  title: string
  subtitle: string
  score: number
  matchScore: number
  matchKind: string
  matchedRanges: number[][]
  pinned: boolean
  kindBias: number
  usageScore: number
  recencyMs: number
}

export interface UnifiedSearchResult {
  items: UnifiedSearchHit[]
  totalIndexed: number
  evaluatedCandidates: number
  bitmapRejected: number
  durationMs: number
  cancelled: boolean
}

export interface UnifiedSearchStats {
  totalItems: number
  pinnedCount: number
  providerCounts: Record<string, number>
  activeProviderMask: number
  memoryBytes: number
}

export interface UnifiedSearchArenaHandle {
  replaceProviderItemsAsync: (
    providerBit: number,
    items: UnifiedSearchItemInput[]
  ) => Promise<UnifiedSearchStats>
  upsertProviderItemsAsync: (
    providerBit: number,
    items: UnifiedSearchItemInput[]
  ) => Promise<UnifiedSearchStats>
  removeProviderItemsAsync: (providerBit: number, ids: string[]) => Promise<UnifiedSearchStats>
  clearProviderAsync?: (providerBit: number) => Promise<UnifiedSearchStats>
  clear?: () => void
  search: (
    query: string,
    options?: UnifiedSearchOptions,
    cancelToken?: NativeCancelTokenHandle | null
  ) => Promise<UnifiedSearchResult>
  searchSync?: (
    query: string,
    options?: UnifiedSearchOptions,
    cancelToken?: NativeCancelTokenHandle | null
  ) => UnifiedSearchResult
  getStats: () => UnifiedSearchStats
}

export interface Wave2FileIndexModule {
  getFileIndexSupport?: () => Wave2FileIndexCapabilities
  createNativeCancelToken?: () => NativeCancelTokenHandle | null
  createNativeFileArena?: () => NativeFileArenaMmapHandle | null
  createUnifiedSearchArena?: () => UnifiedSearchArenaHandle | null
  UNIFIED_PROVIDER_BITS?: typeof UNIFIED_PROVIDER_BITS
}

let cachedWave2NativeModulePromise: Promise<Wave2FileIndexModule | null> | null = null

/**
 * Unwraps a CJS/ESM module object using `safeGetOptionalExport` without throwing on Proxy getters.
 */
export function resolveWave2FileIndexModuleExports(
  rawModule: unknown
): Wave2FileIndexModule | null {
  if (!rawModule || typeof rawModule !== 'object') return null
  const defaultExport = safeGetOptionalExport<Wave2FileIndexModule>(rawModule, 'default')
  const hasTopLevel =
    typeof safeGetOptionalExport(rawModule, 'createUnifiedSearchArena') === 'function' ||
    typeof safeGetOptionalExport(rawModule, 'createNativeFileArena') === 'function' ||
    typeof safeGetOptionalExport(rawModule, 'getFileIndexSupport') === 'function'
  if (hasTopLevel) {
    return rawModule as Wave2FileIndexModule
  }
  if (
    defaultExport &&
    (typeof safeGetOptionalExport(defaultExport, 'createUnifiedSearchArena') === 'function' ||
      typeof safeGetOptionalExport(defaultExport, 'createNativeFileArena') === 'function' ||
      typeof safeGetOptionalExport(defaultExport, 'getFileIndexSupport') === 'function')
  ) {
    return defaultExport
  }
  return null
}

/**
 * Lazily loads `@talex-touch/tuff-native/file-index` and resolves Wave-2 optional exports cleanly.
 * Returns `null` when the native module cannot load; never throws.
 */
export async function loadWave2FileIndexModule(): Promise<Wave2FileIndexModule | null> {
  if (!cachedWave2NativeModulePromise) {
    cachedWave2NativeModulePromise = (async () => {
      try {
        const mod = await import('@talex-touch/tuff-native/file-index')
        return resolveWave2FileIndexModuleExports(mod)
      } catch {
        return null
      }
    })()
  }
  return await cachedWave2NativeModulePromise
}

/**
 * Safely inspects an optional export on a CJS/ESM native module object without triggering
 * getter throws or Proxy traps on pre-Wave-2 builds.
 */
export function safeGetOptionalExport<T>(mod: unknown, key: string): T | undefined {
  if (!mod || typeof mod !== 'object') return undefined
  try {
    if (!Object.prototype.hasOwnProperty.call(mod, key)) return undefined
    return (mod as Record<string, unknown>)[key] as T
  } catch {
    return undefined
  }
}

export type NativeSnapshotFormatOption = 'v4' | 'mmap' | 'v3' | 'varint'

export interface NativeSnapshotSaveOptions {
  format?: NativeSnapshotFormatOption
}

export interface NativeMmapLoadOptions {
  verifyChecksum?: boolean
  willNeed?: boolean
}

export interface Wave2FileIndexCapabilities extends FileIndexCapabilities {
  hasMmapSnapshot?: boolean
  hasUnifiedSearchArena?: boolean
}

export interface NativeMmapArenaStats extends NativeArenaIndexStats {
  mmapBacked?: boolean
  mmapBytes?: number
  overlayCount?: number
  snapshotFormat?: 'tuffidx4-mmap' | 'tuffidx4-varint' | 'tuffidx3' | string
}

/**
 * Forward-compatible Wave-2 `NativeFileArenaHandle` surface aligned with `@w2-rust-mmap` (#65).
 * Every Wave-2 method is optional so code compiles and falls back cleanly against pre-Wave-2
 * `.node` binaries.
 */
export interface NativeFileArenaMmapHandle extends Omit<
  NativeFileArenaHandle,
  'saveSnapshot' | 'saveSnapshotAsync' | 'loadSnapshot' | 'loadSnapshotAsync' | 'getStats'
> {
  saveSnapshot: (snapshotPath: string, options?: NativeSnapshotSaveOptions) => number
  saveSnapshotAsync?: (snapshotPath: string, options?: NativeSnapshotSaveOptions) => Promise<number>
  saveSnapshotV4?: (snapshotPath: string) => number
  saveSnapshotV4Async?: (snapshotPath: string) => Promise<number>
  loadSnapshot: (snapshotPath: string) => NativeMmapArenaStats
  loadSnapshotAsync?: (snapshotPath: string) => Promise<NativeMmapArenaStats>
  loadSnapshotMmap?: (snapshotPath: string, options?: NativeMmapLoadOptions) => NativeMmapArenaStats
  loadSnapshotMmapAsync?: (
    snapshotPath: string,
    options?: NativeMmapLoadOptions
  ) => Promise<NativeMmapArenaStats>
  getStats: () => NativeMmapArenaStats
}

export type SnapshotMagicKind =
  | 'tuffidx4-mmap'
  | 'tuffidx4-varint'
  | 'tuffidx3'
  | 'tuffidx2'
  | 'unknown'
  | 'missing'

export interface NativeMmapSupportReport {
  hasCapabilityFlag: boolean
  hasLoadSnapshotMmapAsync: boolean
  hasLoadSnapshotMmap: boolean
  hasSaveSnapshotV4Async: boolean
  hasSaveSnapshotV4: boolean
  mmapSupported: boolean
}

export interface NativeSnapshotLoadResult {
  stats: NativeMmapArenaStats
  loadMode: 'mmap-async' | 'mmap-sync' | 'legacy-async' | 'legacy-sync'
  mmapBacked: boolean
  snapshotFormat: string
  fallbackUsed: boolean
  durationMs: number
}

export interface NativeSnapshotSaveResult {
  bytesWritten: number
  saveMode: 'v4-async' | 'v4-opt-async' | 'v4-sync' | 'v4-opt-sync' | 'legacy-async' | 'legacy-sync'
  format: 'tuffidx4-mmap' | 'tuffidx3-legacy'
  durationMs: number
}

const MAGIC_BYTES_LEN = 8
const HEADER_PROBE_BYTES = 16

/**
 * Probes the first 16 bytes of a binary file-index snapshot to identify its on-disk format
 * without reading or mapping the full file.
 */
export async function inspectSnapshotMagicHeader(snapshotPath: string): Promise<SnapshotMagicKind> {
  let handle: fs.FileHandle | null = null
  try {
    handle = await fs.open(snapshotPath, 'r')
    const buf = Buffer.alloc(HEADER_PROBE_BYTES)
    const { bytesRead } = await handle.read(buf, 0, HEADER_PROBE_BYTES, 0)
    if (bytesRead < MAGIC_BYTES_LEN) {
      return 'unknown'
    }
    const magic = buf.subarray(0, MAGIC_BYTES_LEN).toString('ascii')
    if (magic === 'TUFFIDX4') {
      if (bytesRead >= 12) {
        const version = buf.readUInt32LE(8)
        if (version === 2) return 'tuffidx4-mmap'
        if (version === 1) return 'tuffidx4-varint'
      }
      return 'tuffidx4-varint'
    }
    if (magic === 'TUFFIDX3') return 'tuffidx3'
    if (magic === 'TUFFIDX2') return 'tuffidx2'
    return 'unknown'
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
      return 'missing'
    }
    return 'unknown'
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/**
 * Feature-detects Wave-2 `TUFFIDX4` zero-copy mmap snapshot support across an optional native
 * module export object and/or an active `NativeFileArenaHandle`.
 */
export function detectNativeMmapSnapshotSupport(
  arena?: NativeFileArenaHandle | NativeFileArenaMmapHandle | null,
  nativeModule?: unknown
): NativeMmapSupportReport {
  const getSupport = safeGetOptionalExport<() => Wave2FileIndexCapabilities>(
    nativeModule,
    'getFileIndexSupport'
  )
  let hasCapabilityFlag = false
  if (typeof getSupport === 'function') {
    try {
      hasCapabilityFlag = getSupport()?.hasMmapSnapshot === true
    } catch {
      hasCapabilityFlag = false
    }
  }

  const ext = arena as NativeFileArenaMmapHandle | null | undefined
  const hasLoadSnapshotMmapAsync = typeof ext?.loadSnapshotMmapAsync === 'function'
  const hasLoadSnapshotMmap = typeof ext?.loadSnapshotMmap === 'function'
  const hasSaveSnapshotV4Async = typeof ext?.saveSnapshotV4Async === 'function'
  const hasSaveSnapshotV4 = typeof ext?.saveSnapshotV4 === 'function'

  return {
    hasCapabilityFlag,
    hasLoadSnapshotMmapAsync,
    hasLoadSnapshotMmap,
    hasSaveSnapshotV4Async,
    hasSaveSnapshotV4,
    mmapSupported:
      hasCapabilityFlag ||
      hasLoadSnapshotMmapAsync ||
      hasLoadSnapshotMmap ||
      hasSaveSnapshotV4Async ||
      hasSaveSnapshotV4
  }
}

function isUnsupportedMmapFallbackError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /unsupported.*(?:mmap|v4|format)|not implemented|tuffidx3/i.test(message)
}

function inferSnapshotFormat(
  stats: NativeMmapArenaStats,
  magicHint: SnapshotMagicKind,
  usedMmap: boolean
): string {
  if (typeof stats.snapshotFormat === 'string' && stats.snapshotFormat.length > 0) {
    return stats.snapshotFormat
  }
  if (stats.mmapBacked === true || usedMmap) {
    return 'tuffidx4-mmap'
  }
  if (magicHint !== 'missing' && magicHint !== 'unknown') {
    return magicHint
  }
  return 'tuffidx3'
}

/**
 * Loads a file-index arena snapshot preferring Wave-2 `TUFFIDX4` zero-copy `mmap`
 * (`loadSnapshotMmapAsync` / `loadSnapshotMmap`) with seamless automatic fallback to `TUFFIDX3`
 * (`loadSnapshotAsync` / `loadSnapshot`). Corrupt/truncated/TUFFIDX2 files always fail closed.
 */
export async function loadNativeArenaSnapshotWithFallback(
  arena: NativeFileArenaHandle | NativeFileArenaMmapHandle,
  snapshotPath: string,
  options: NativeMmapLoadOptions = {}
): Promise<NativeSnapshotLoadResult> {
  const startedAt = performance.now()
  const stat = await fs.stat(snapshotPath)
  if (!stat.isFile() || stat.size <= 0) {
    throw new Error(`NATIVE_SNAPSHOT_EMPTY_OR_INVALID:${snapshotPath}`)
  }

  const magicHint = await inspectSnapshotMagicHeader(snapshotPath)
  const ext = arena as NativeFileArenaMmapHandle
  const mmapOptions: NativeMmapLoadOptions = {
    verifyChecksum: options.verifyChecksum ?? true,
    willNeed: options.willNeed ?? true
  }

  const loadLegacy = async (fallbackUsed: boolean): Promise<NativeSnapshotLoadResult> => {
    const legacyAsync = typeof ext.loadSnapshotAsync === 'function'
    const stats: NativeMmapArenaStats = legacyAsync
      ? await ext.loadSnapshotAsync!(snapshotPath)
      : ext.loadSnapshot(snapshotPath)
    return {
      stats,
      loadMode: legacyAsync ? 'legacy-async' : 'legacy-sync',
      mmapBacked: stats.mmapBacked === true,
      snapshotFormat: inferSnapshotFormat(stats, magicHint, false),
      fallbackUsed,
      durationMs: performance.now() - startedAt
    }
  }

  if (typeof ext.loadSnapshotMmapAsync === 'function') {
    try {
      const stats = await ext.loadSnapshotMmapAsync(snapshotPath, mmapOptions)
      const mmapBacked =
        stats.mmapBacked ??
        (stats.backend === 'snapshot-mmap' || stats.snapshotFormat === 'tuffidx4-mmap')
      return {
        stats,
        loadMode: 'mmap-async',
        mmapBacked,
        snapshotFormat: inferSnapshotFormat(stats, magicHint, mmapBacked),
        fallbackUsed: !mmapBacked && magicHint === 'tuffidx3',
        durationMs: performance.now() - startedAt
      }
    } catch (error) {
      if (magicHint === 'tuffidx3' || isUnsupportedMmapFallbackError(error)) {
        return await loadLegacy(true)
      }
      throw error
    }
  }

  if (typeof ext.loadSnapshotMmap === 'function') {
    try {
      const stats = ext.loadSnapshotMmap(snapshotPath, mmapOptions)
      const mmapBacked =
        stats.mmapBacked ??
        (stats.backend === 'snapshot-mmap' || stats.snapshotFormat === 'tuffidx4-mmap')
      return {
        stats,
        loadMode: 'mmap-sync',
        mmapBacked,
        snapshotFormat: inferSnapshotFormat(stats, magicHint, mmapBacked),
        fallbackUsed: !mmapBacked && magicHint === 'tuffidx3',
        durationMs: performance.now() - startedAt
      }
    } catch (error) {
      if (magicHint === 'tuffidx3' || isUnsupportedMmapFallbackError(error)) {
        return await loadLegacy(true)
      }
      throw error
    }
  }

  return await loadLegacy(false)
}

/**
 * Persists a file-index arena snapshot preferring Wave-2 64-byte-aligned `TUFFIDX4` mmap format
 * (`saveSnapshotV4Async` / `saveSnapshotAsync(path, { format: 'v4' })`) with automatic fallback to
 * legacy `TUFFIDX3` (`saveSnapshotAsync` / `saveSnapshot`) on pre-Wave-2 `.node` binaries.
 */
export async function saveNativeArenaSnapshotV4WithFallback(
  arena: NativeFileArenaHandle | NativeFileArenaMmapHandle,
  snapshotPath: string,
  options: NativeSnapshotSaveOptions = {}
): Promise<NativeSnapshotSaveResult> {
  const startedAt = performance.now()
  await fs.mkdir(path.dirname(snapshotPath), { recursive: true })

  const ext = arena as NativeFileArenaMmapHandle
  const requestedFormat = options.format ?? 'v4'
  const wantsLegacy = requestedFormat === 'v3' || requestedFormat === 'varint'

  if (!wantsLegacy) {
    if (typeof ext.saveSnapshotV4Async === 'function') {
      const bytesWritten = await ext.saveSnapshotV4Async(snapshotPath)
      return {
        bytesWritten,
        saveMode: 'v4-async',
        format: 'tuffidx4-mmap',
        durationMs: performance.now() - startedAt
      }
    }
    if (typeof ext.saveSnapshotV4 === 'function') {
      const bytesWritten = ext.saveSnapshotV4(snapshotPath)
      return {
        bytesWritten,
        saveMode: 'v4-sync',
        format: 'tuffidx4-mmap',
        durationMs: performance.now() - startedAt
      }
    }
    // Check if the binding exposes Wave-2 options on saveSnapshotAsync (indicated by loadSnapshotMmap*)
    const hasWave2Mmap =
      typeof ext.loadSnapshotMmapAsync === 'function' || typeof ext.loadSnapshotMmap === 'function'
    if (hasWave2Mmap && typeof ext.saveSnapshotAsync === 'function') {
      const bytesWritten = await ext.saveSnapshotAsync(snapshotPath, { format: requestedFormat })
      return {
        bytesWritten,
        saveMode: 'v4-opt-async',
        format: 'tuffidx4-mmap',
        durationMs: performance.now() - startedAt
      }
    }
    if (hasWave2Mmap) {
      const bytesWritten = ext.saveSnapshot(snapshotPath, { format: requestedFormat })
      return {
        bytesWritten,
        saveMode: 'v4-opt-sync',
        format: 'tuffidx4-mmap',
        durationMs: performance.now() - startedAt
      }
    }
  }

  if (typeof ext.saveSnapshotAsync === 'function') {
    const bytesWritten = wantsLegacy
      ? await ext.saveSnapshotAsync(snapshotPath, { format: requestedFormat })
      : await ext.saveSnapshotAsync(snapshotPath)
    return {
      bytesWritten,
      saveMode: 'legacy-async',
      format: 'tuffidx3-legacy',
      durationMs: performance.now() - startedAt
    }
  }

  const bytesWritten = wantsLegacy
    ? ext.saveSnapshot(snapshotPath, { format: requestedFormat })
    : ext.saveSnapshot(snapshotPath)
  return {
    bytesWritten,
    saveMode: 'legacy-sync',
    format: 'tuffidx3-legacy',
    durationMs: performance.now() - startedAt
  }
}
