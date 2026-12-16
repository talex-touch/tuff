import { performance } from 'node:perf_hooks'
import type { TuffItem, TuffQuery } from '@talex-touch/utils'
import type { NativeCancelTokenHandle } from '@talex-touch/tuff-native/file-index'
import { getLogger } from '@talex-touch/utils/common/logger'
import {
  SEARCH_KERNEL_TASKS,
  getSharedSearchKernelClient,
  isSearchKernelUtilityProcessEnabled,
  type SearchKernelClient,
  type SearchKernelFileArenaStatsResult,
  type SearchKernelUnifiedArenaStatsResult
} from './kernel'
import {
  UNIFIED_PROVIDER_BITS,
  detectNativeMmapSnapshotSupport,
  inspectSnapshotMagicHeader,
  loadNativeArenaSnapshotWithFallback,
  loadWave2FileIndexModule,
  resolveWave2FileIndexModuleExports,
  safeGetOptionalExport,
  saveNativeArenaSnapshotV4WithFallback,
  type NativeFileArenaMmapHandle,
  type NativeMmapArenaStats,
  type NativeMmapLoadOptions,
  type NativeSnapshotFormatOption,
  type NativeSnapshotLoadResult,
  type NativeSnapshotSaveOptions,
  type NativeSnapshotSaveResult,
  type UnifiedProviderBit,
  type UnifiedSearchArenaHandle,
  type UnifiedSearchHit,
  type UnifiedSearchItemInput,
  type UnifiedSearchOptions,
  type UnifiedSearchResult,
  type UnifiedSearchStats,
  type Wave2FileIndexModule
} from './native-snapshot-lifecycle'

export {
  UNIFIED_PROVIDER_BITS,
  detectNativeMmapSnapshotSupport,
  inspectSnapshotMagicHeader,
  loadNativeArenaSnapshotWithFallback,
  safeGetOptionalExport,
  saveNativeArenaSnapshotV4WithFallback,
  type NativeFileArenaMmapHandle,
  type NativeMmapArenaStats,
  type NativeMmapLoadOptions,
  type NativeSnapshotFormatOption,
  type NativeSnapshotLoadResult,
  type NativeSnapshotSaveOptions,
  type NativeSnapshotSaveResult,
  type UnifiedProviderBit,
  type UnifiedSearchArenaHandle,
  type UnifiedSearchHit,
  type UnifiedSearchItemInput,
  type UnifiedSearchOptions,
  type UnifiedSearchResult,
  type UnifiedSearchStats,
  type Wave2FileIndexModule
}

const log = getLogger('unified-rust-search-kernel')

const DEFAULT_UNIFIED_SEARCH_LIMIT = 60
const KERNEL_ARENA_SEARCH_TIMEOUT_MS = 3_000
const KERNEL_ARENA_MUTATION_TIMEOUT_MS = 10_000
const KERNEL_ARENA_CANCEL_TIMEOUT_MS = 1_000
const KERNEL_SNAPSHOT_TIMEOUT_MS = 30_000
/** Switch from incremental upsert/remove to atomic replace when >50% of a provider changed. */
const INCREMENTAL_CHURN_REPLACE_RATIO = 0.5

export const UNIFIED_PROVIDER_ID_TO_BIT: Readonly<Record<string, UnifiedProviderBit>> = {
  'file-provider': UNIFIED_PROVIDER_BITS.FILE,
  'app-provider': UNIFIED_PROVIDER_BITS.APP,
  'plugin-features': UNIFIED_PROVIDER_BITS.PLUGIN_FEATURE,
  'plugin-entities': UNIFIED_PROVIDER_BITS.PLUGIN_ENTITY,
  'plugin-entity': UNIFIED_PROVIDER_BITS.PLUGIN_ENTITY,
  'plugin-entity-provider': UNIFIED_PROVIDER_BITS.PLUGIN_ENTITY,
  'division-box': UNIFIED_PROVIDER_BITS.COMMAND,
  'division-box-commands': UNIFIED_PROVIDER_BITS.COMMAND,
  'app-destination-provider': UNIFIED_PROVIDER_BITS.COMMAND,
  'system-actions-provider': UNIFIED_PROVIDER_BITS.COMMAND,
  'conversation-provider': UNIFIED_PROVIDER_BITS.CONVERSATION
}

export const UNIFIED_PROVIDER_BIT_TO_DEFAULT_ID: Readonly<Record<number, string>> = {
  [UNIFIED_PROVIDER_BITS.FILE]: 'file-provider',
  [UNIFIED_PROVIDER_BITS.APP]: 'app-provider',
  [UNIFIED_PROVIDER_BITS.PLUGIN_FEATURE]: 'plugin-features',
  [UNIFIED_PROVIDER_BITS.PLUGIN_ENTITY]: 'plugin-entities',
  [UNIFIED_PROVIDER_BITS.COMMAND]: 'division-box',
  [UNIFIED_PROVIDER_BITS.CONVERSATION]: 'conversation-provider'
}

export function resolveUnifiedProviderBit(providerId: string): UnifiedProviderBit | null {
  return UNIFIED_PROVIDER_ID_TO_BIT[providerId] ?? null
}

export function resolveUnifiedProviderId(providerBit: number): string {
  return UNIFIED_PROVIDER_BIT_TO_DEFAULT_ID[providerBit] ?? `provider-bit:${String(providerBit)}`
}

export type UnifiedItemMaterializer = (hit: UnifiedSearchHit, query: TuffQuery) => TuffItem | null

export interface UnifiedCatalogSyncRecord {
  id: string
  providerId?: string
  title: string
  subtitle?: string | null
  path?: string | null
  aliases?: readonly string[]
  keywords?: readonly string[]
  kindBias?: number
  usageScore?: number
  recencyMs?: number
  pinned?: boolean
  completionCount?: number
  /**
   * Optional materializer that projects a Rust `UnifiedSearchHit` into a full `TuffItem`.
   * Providers synced with a materializer participate in the single-pass `<2ms` unified fast path.
   */
  materialize?: UnifiedItemMaterializer
}

export interface AppCatalogUnifiedSyncRecord {
  catalogId: string
  providerId?: string
  title: string
  /** Above-the-line identity/name/alias/bundleId keywords (Contract #6: never paths/descriptions). */
  nativeKeywords: Iterable<string>
  subtitle?: string | null
  path?: string | null
  aliases?: readonly string[]
  usageScore?: number
  recencyMs?: number
  pinned?: boolean
  completionCount?: number
  materialize?: UnifiedItemMaterializer
}

export interface UnifiedPluginFeatureSyncRecord {
  id: string
  providerId?: string
  pluginName: string
  title: string
  desc?: string | null
  aliases?: readonly string[]
  keywords?: readonly string[]
  priority?: number
  usageScore?: number
  recencyMs?: number
  pinned?: boolean
  materialize?: UnifiedItemMaterializer
}

export interface UnifiedPluginEntitySyncRecord {
  id: string
  providerId?: string
  pluginName: string
  title: string
  desc?: string | null
  aliases?: readonly string[]
  keywords?: readonly string[]
  usageScore?: number
  recencyMs?: number
  pinned?: boolean
  materialize?: UnifiedItemMaterializer
}

export interface UnifiedDivisionBoxCommandRecord {
  id: string
  providerId?: string
  title: string
  subtitle?: string | null
  aliases?: readonly string[]
  keywords?: readonly string[]
  priority?: number
  usageScore?: number
  recencyMs?: number
  pinned?: boolean
  materialize?: UnifiedItemMaterializer
}

export interface UnifiedItemSignalPatch {
  id: string
  usageScore?: number
  recencyMs?: number
  pinned?: boolean
  completionCount?: number
}

export interface UnifiedSyncOptions {
  /** Force an atomic `replaceProviderItemsAsync` regardless of diff size. */
  replace?: boolean
}

export interface UnifiedSyncSummary {
  providerBit: number
  mode: 'noop' | 'incremental' | 'replace' | 'buffered'
  upserted: number
  removed: number
  totalCount: number
  stats: UnifiedSearchStats | null
}

export interface UnifiedKernelFastPathOptions {
  eligibleProviderIds: readonly string[]
  limit?: number
  minScore?: number
  nowMs?: number
  enableTypo?: boolean
  pinFirst?: boolean
}

export interface UnifiedKernelFastPathResult {
  items: TuffItem[]
  hits: UnifiedSearchHit[]
  coveredProviderBits: number
  coveredProviderIds: string[]
  durationMs: number
  arenaDurationMs: number
  totalIndexed: number
  evaluatedCandidates: number
  bitmapRejected: number
  cancelled: boolean
}

export interface UnifiedRustSearchKernelStatus {
  initialized: boolean
  active: boolean
  backend: 'direct-native' | 'kernel-utility-process' | 'fallback'
  syncedProviderMask: number
  materializableProviderMask: number
  materializableProviderIds: string[]
  syncedItemCounts: Record<string, number>
  arenaStats: UnifiedSearchStats | null
}

export interface UnifiedRustSearchKernelOptions {
  /** Optional native module override (primarily for tests). */
  loadNativeModule?: () => Promise<Wave2FileIndexModule | null> | Wave2FileIndexModule | null
  /** Optional direct arena override (primarily for tests). */
  createArena?: () => UnifiedSearchArenaHandle | null
  /** Optional direct cancel token factory override (primarily for tests). */
  createCancelToken?: () => NativeCancelTokenHandle | null
  /** Optional direct file arena override for TUFFIDX4 snapshot lifecycle tests. */
  createFileArena?: () => NativeFileArenaMmapHandle | null
  /** Optional SearchKernelClient override for utility-process parity mode. */
  kernelClient?: SearchKernelClient
  useKernelProcess?: boolean
  now?: () => number
}

interface SyncedUnifiedRecord {
  readonly id: string
  readonly providerBit: number
  readonly providerId: string
  readonly input: UnifiedSearchItemInput
  readonly fingerprint: string
  readonly materialize?: UnifiedItemMaterializer
}

interface UnifiedArenaBackend {
  readonly kind: 'direct-native' | 'kernel-utility-process'
  replaceProviderItems(
    providerBit: number,
    items: UnifiedSearchItemInput[]
  ): Promise<UnifiedSearchStats>
  upsertProviderItems(
    providerBit: number,
    items: UnifiedSearchItemInput[]
  ): Promise<UnifiedSearchStats>
  removeProviderItems(providerBit: number, ids: string[]): Promise<UnifiedSearchStats>
  clearProvider(providerBit: number): Promise<UnifiedSearchStats | null>
  clearAll(): Promise<void>
  search(
    query: string,
    options: UnifiedSearchOptions,
    signal?: AbortSignal
  ): Promise<UnifiedSearchResult>
  getStats(): Promise<UnifiedSearchStats | null>
}

function dedupeStrings(values: Iterable<string> | undefined): string[] {
  if (!values) return []
  const seen = new Set<string>()
  for (const raw of values) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (trimmed.length === 0) continue
    seen.add(trimmed)
  }
  return Array.from(seen)
}

function computeInputFingerprint(input: UnifiedSearchItemInput): string {
  return [
    input.id,
    String(input.providerBit ?? 0),
    input.title,
    input.subtitle ?? '',
    input.path ?? '',
    (input.aliases ?? []).join('\u001f'),
    (input.keywords ?? []).join('\u001f'),
    String(input.kindBias ?? 0),
    String(input.usageScore ?? 0),
    String(input.recencyMs ?? 0),
    input.pinned ? '1' : '0',
    String(input.completionCount ?? 0)
  ].join('\u0000')
}

function toUnifiedInput(
  providerBit: number,
  record: UnifiedCatalogSyncRecord
): UnifiedSearchItemInput {
  const aliases = dedupeStrings(record.aliases)
  const keywords = dedupeStrings(record.keywords)
  return {
    id: record.id,
    providerBit,
    title: record.title,
    ...(typeof record.subtitle === 'string' ? { subtitle: record.subtitle } : {}),
    ...(typeof record.path === 'string' ? { path: record.path } : {}),
    ...(aliases.length > 0 ? { aliases } : {}),
    ...(keywords.length > 0 ? { keywords } : {}),
    ...(typeof record.kindBias === 'number' && Number.isFinite(record.kindBias)
      ? { kindBias: record.kindBias }
      : {}),
    ...(typeof record.usageScore === 'number' && Number.isFinite(record.usageScore)
      ? { usageScore: record.usageScore }
      : {}),
    ...(typeof record.recencyMs === 'number' && Number.isFinite(record.recencyMs)
      ? { recencyMs: record.recencyMs }
      : {}),
    ...(typeof record.pinned === 'boolean' ? { pinned: record.pinned } : {}),
    ...(typeof record.completionCount === 'number' && Number.isFinite(record.completionCount)
      ? { completionCount: record.completionCount }
      : {})
  }
}

function annotateMaterializedItem(item: TuffItem, hit: UnifiedSearchHit): TuffItem {
  const existingExtension = item.meta?.extension ?? {}
  const existingSearch =
    existingExtension.search && typeof existingExtension.search === 'object'
      ? (existingExtension.search as Record<string, unknown>)
      : {}
  return {
    ...item,
    scoring: {
      ...item.scoring,
      match: hit.matchScore,
      final: hit.score,
      pinned: hit.pinned || item.scoring?.pinned
    },
    meta: {
      ...item.meta,
      extension: {
        ...existingExtension,
        search: {
          ...existingSearch,
          matchKind: hit.matchKind,
          score: hit.score,
          matchedRanges: hit.matchedRanges,
          unifiedKernel: true
        }
      }
    }
  }
}

/**
 * Default DivisionBox workspace commands synced into `UNIFIED_PROVIDER_BITS.COMMAND` so they are
 * searchable in the single-pass Rust arena without a separate per-keystroke JS scan.
 */
export function buildDefaultDivisionBoxCommandRecords(): UnifiedDivisionBoxCommandRecord[] {
  return [
    {
      id: 'division-box:detach-current',
      providerId: 'division-box',
      title: 'Detach to DivisionBox',
      subtitle: 'Pop the active CoreBox plugin view out into a floating DivisionBox window',
      aliases: ['detach', 'divisionbox', 'popout', '分离窗口', '独立窗口'],
      keywords: ['division', 'box', 'detach', 'float', 'window', 'popout'],
      priority: 8
    },
    {
      id: 'division-box:toggle-pin',
      providerId: 'division-box',
      title: 'Toggle DivisionBox Always on Top',
      subtitle: 'Pin or unpin the focused DivisionBox window above other windows',
      aliases: ['pin divisionbox', 'always on top', '置顶窗口'],
      keywords: ['division', 'box', 'pin', 'top', 'always', 'window'],
      priority: 6
    },
    {
      id: 'division-box:close-all',
      providerId: 'division-box',
      title: 'Close All DivisionBox Sessions',
      subtitle: 'Close every active detached DivisionBox window',
      aliases: ['close divisionbox', '关闭所有独立窗口'],
      keywords: ['division', 'box', 'close', 'all', 'sessions', 'windows'],
      priority: 5
    }
  ]
}

/**
 * Wave-2 Unified Rust Search Kernel Coordinator.
 *
 * Bridges `AppSearchCatalogService`, registered `PluginFeatures` / `PluginEntity` catalog items,
 * `DivisionBox` commands, and file entries into `@talex-touch/tuff-native`'s lock-free
 * `UnifiedSearchArena` via `safeGetOptionalExport` feature detection.
 *
 * - When the rebuilt Wave-2 `tuff_native_file_index.node` is present (in-process OR inside the
 *   `TUFF_SEARCH_KERNEL_UTILITY_PROCESS=1` utility process), provides a single-pass `<2ms`
 *   unified local recall + ranking fast path while keeping async content-FTS5 and semantic recall
 *   streaming cleanly.
 * - When running against a pre-Wave-2 `.node` binary (or `TUFF_DISABLE_NATIVE_FILE_INDEX=1`),
 *   degrades transparently to `active = false` so Wave-1 fast providers serve 100% unchanged.
 */
export class UnifiedRustSearchKernel {
  private readonly loadNativeModule: () =>
    | Promise<Wave2FileIndexModule | null>
    | Wave2FileIndexModule
    | null
  private readonly createArenaOverride?: () => UnifiedSearchArenaHandle | null
  private readonly createCancelTokenOverride?: () => NativeCancelTokenHandle | null
  private readonly createFileArenaOverride?: () => NativeFileArenaMmapHandle | null
  private readonly useKernelProcess: boolean
  private readonly kernelClient: SearchKernelClient | null
  private readonly now: () => number

  private backend: UnifiedArenaBackend | null = null
  private directFileArena: NativeFileArenaMmapHandle | null = null
  private initialized = false
  private disposed = false
  private initPromise: Promise<boolean> | null = null
  private searchSequence = 0
  private lastArenaStats: UnifiedSearchStats | null = null

  /** Canonical local registry per providerBit for incremental diffing + TuffItem materialization. */
  private readonly catalogs = new Map<number, Map<string, SyncedUnifiedRecord>>()
  /** Maps providerId -> set of providerBits synced by that provider with materializers. */
  private readonly materializableProviderIds = new Map<string, Set<number>>()
  /** Serializes async N-API/kernel mutations per providerBit so rapid updates never reorder. */
  private readonly syncChains = new Map<number, Promise<void>>()

  constructor(options: UnifiedRustSearchKernelOptions = {}) {
    this.loadNativeModule = options.loadNativeModule ?? loadWave2FileIndexModule
    this.createArenaOverride = options.createArena
    this.createCancelTokenOverride = options.createCancelToken
    this.createFileArenaOverride = options.createFileArena
    this.useKernelProcess =
      options.useKernelProcess ??
      (Boolean(options.kernelClient) || isSearchKernelUtilityProcessEnabled())
    this.kernelClient = this.useKernelProcess
      ? (options.kernelClient ?? getSharedSearchKernelClient())
      : null
    this.now = options.now ?? (() => Date.now())
  }

  /**
   * Probes Wave-2 native capability (`createUnifiedSearchArena`) via `safeGetOptionalExport` and
   * flushes any provider catalogs buffered before initialization completed. Never throws.
   */
  async initialize(): Promise<boolean> {
    if (this.disposed) return false
    if (this.initialized) return this.backend !== null
    if (this.initPromise) return await this.initPromise

    let pending: Promise<boolean> | null = null
    pending = (async (): Promise<boolean> => {
      try {
        if (this.useKernelProcess && this.kernelClient) {
          const kernelBackend = await this.tryInitKernelBackend(this.kernelClient)
          if (kernelBackend) {
            this.backend = kernelBackend
            this.initialized = true
            await this.replayBufferedCatalogs()
            return true
          }
        }

        const directBackend = await this.tryInitDirectBackend()
        if (directBackend) {
          this.backend = directBackend
          this.initialized = true
          await this.replayBufferedCatalogs()
          return true
        }

        this.backend = null
        this.initialized = true
        return false
      } catch (error) {
        log.warn('UnifiedRustSearchKernel initialization fell back to Wave-1 providers', { error })
        this.backend = null
        this.initialized = true
        return false
      } finally {
        if (this.initPromise === pending) {
          this.initPromise = null
        }
      }
    })()

    this.initPromise = pending
    return await pending
  }

  isActive(): boolean {
    return !this.disposed && this.backend !== null
  }

  hasMaterializableProvider(providerId: string): boolean {
    const bits = this.materializableProviderIds.get(providerId)
    return Boolean(bits && bits.size > 0)
  }

  getStatus(): UnifiedRustSearchKernelStatus {
    let syncedProviderMask = 0
    let materializableProviderMask = 0
    const syncedItemCounts: Record<string, number> = {}

    for (const [bit, map] of this.catalogs.entries()) {
      if (map.size === 0) continue
      syncedProviderMask |= bit
      syncedItemCounts[String(bit)] = map.size
      for (const record of map.values()) {
        if (record.materialize) {
          materializableProviderMask |= bit
          break
        }
      }
    }

    return {
      initialized: this.initialized,
      active: this.isActive(),
      backend: this.backend?.kind ?? 'fallback',
      syncedProviderMask,
      materializableProviderMask,
      materializableProviderIds: Array.from(this.materializableProviderIds.keys()).sort(),
      syncedItemCounts,
      arenaStats: this.lastArenaStats
    }
  }

  /**
   * Incrementally syncs `AppSearchCatalogService` entries into `UNIFIED_PROVIDER_BITS.APP`.
   * Respects Contract #6 by feeding ONLY above-the-line `nativeKeywords` into Rust typo matching.
   */
  syncAppCatalogEntries(
    entries: readonly AppCatalogUnifiedSyncRecord[],
    options?: UnifiedSyncOptions
  ): Promise<UnifiedSyncSummary> {
    const records: UnifiedCatalogSyncRecord[] = entries.map((entry) => ({
      id: entry.catalogId,
      providerId: entry.providerId ?? 'app-provider',
      title: entry.title,
      subtitle: entry.subtitle ?? undefined,
      path: entry.path ?? undefined,
      aliases: entry.aliases,
      keywords: Array.from(entry.nativeKeywords),
      kindBias: 20,
      usageScore: entry.usageScore,
      recencyMs: entry.recencyMs,
      pinned: entry.pinned,
      completionCount: entry.completionCount,
      materialize: entry.materialize
    }))
    return this.syncProviderCatalog(UNIFIED_PROVIDER_BITS.APP, records, options)
  }

  /** Incrementally syncs registered `PluginFeatures` items into `UNIFIED_PROVIDER_BITS.PLUGIN_FEATURE`. */
  syncPluginFeatures(
    features: readonly UnifiedPluginFeatureSyncRecord[],
    options?: UnifiedSyncOptions
  ): Promise<UnifiedSyncSummary> {
    const records: UnifiedCatalogSyncRecord[] = features.map((feature) => ({
      id: feature.id,
      providerId: 'plugin-features',
      title: feature.title,
      subtitle: feature.desc ?? feature.pluginName,
      aliases: feature.aliases,
      keywords: feature.keywords,
      kindBias: 10 + (feature.priority ?? 0),
      usageScore: feature.usageScore,
      recencyMs: feature.recencyMs,
      pinned: feature.pinned,
      materialize: feature.materialize
    }))
    return this.syncProviderCatalog(UNIFIED_PROVIDER_BITS.PLUGIN_FEATURE, records, options)
  }

  /** Incrementally syncs registered `PluginEntity` catalog items into `UNIFIED_PROVIDER_BITS.PLUGIN_ENTITY`. */
  syncPluginEntities(
    entities: readonly UnifiedPluginEntitySyncRecord[],
    options?: UnifiedSyncOptions
  ): Promise<UnifiedSyncSummary> {
    const records: UnifiedCatalogSyncRecord[] = entities.map((entity) => ({
      id: entity.id,
      providerId: entity.providerId ?? 'plugin-entities',
      title: entity.title,
      subtitle: entity.desc ?? entity.pluginName,
      aliases: entity.aliases,
      keywords: entity.keywords,
      kindBias: 8,
      usageScore: entity.usageScore,
      recencyMs: entity.recencyMs,
      pinned: entity.pinned,
      materialize: entity.materialize
    }))
    return this.syncProviderCatalog(UNIFIED_PROVIDER_BITS.PLUGIN_ENTITY, records, options)
  }

  /** Incrementally syncs `DivisionBox` & command items into `UNIFIED_PROVIDER_BITS.COMMAND`. */
  syncDivisionBoxCommands(
    commands: readonly UnifiedDivisionBoxCommandRecord[],
    options?: UnifiedSyncOptions
  ): Promise<UnifiedSyncSummary> {
    const records: UnifiedCatalogSyncRecord[] = commands.map((command) => ({
      id: command.id,
      providerId: command.providerId ?? 'division-box',
      title: command.title,
      subtitle: command.subtitle ?? undefined,
      aliases: command.aliases,
      keywords: command.keywords,
      kindBias: 12 + (command.priority ?? 0),
      usageScore: command.usageScore,
      recencyMs: command.recencyMs,
      pinned: command.pinned,
      materialize: command.materialize
    }))
    return this.syncProviderCatalog(UNIFIED_PROVIDER_BITS.COMMAND, records, options)
  }

  /**
   * Incrementally applies file upserts/removals into `UNIFIED_PROVIDER_BITS.FILE` alongside
   * `NativeFileArena`.
   */
  syncFileEntries(
    upserts: readonly UnifiedCatalogSyncRecord[],
    removedIds: readonly string[] = [],
    options?: UnifiedSyncOptions
  ): Promise<UnifiedSyncSummary> {
    if (options?.replace) {
      return this.syncProviderCatalog(UNIFIED_PROVIDER_BITS.FILE, upserts, { replace: true })
    }
    return this.applyProviderDelta(UNIFIED_PROVIDER_BITS.FILE, upserts, removedIds)
  }

  /**
   * Generic content-fingerprinted incremental catalog sync for any provider bit.
   * Unchanged snapshots cost zero N-API/IPC calls; small diffs run targeted upsert+remove;
   * initial loads or >50% churn swap atomically via `replaceProviderItemsAsync`.
   */
  syncProviderCatalog(
    providerBit: number,
    records: readonly UnifiedCatalogSyncRecord[],
    options: UnifiedSyncOptions = {}
  ): Promise<UnifiedSyncSummary> {
    if (this.disposed) {
      return Promise.resolve({
        providerBit,
        mode: 'noop',
        upserted: 0,
        removed: 0,
        totalCount: 0,
        stats: this.lastArenaStats
      })
    }

    return this.enqueueProviderSync(providerBit, async () => {
      const existing = this.catalogs.get(providerBit) ?? new Map<string, SyncedUnifiedRecord>()
      const next = new Map<string, SyncedUnifiedRecord>()
      const defaultProviderId = resolveUnifiedProviderId(providerBit)

      const changedInputs: UnifiedSearchItemInput[] = []
      const allInputs: UnifiedSearchItemInput[] = []

      for (const record of records) {
        if (!record.id) continue
        const input = toUnifiedInput(providerBit, record)
        const fingerprint = computeInputFingerprint(input)
        const synced: SyncedUnifiedRecord = {
          id: record.id,
          providerBit,
          providerId: record.providerId ?? defaultProviderId,
          input,
          fingerprint,
          materialize: record.materialize
        }
        next.set(record.id, synced)
        allInputs.push(input)

        const prev = existing.get(record.id)
        if (!prev || prev.fingerprint !== fingerprint) {
          changedInputs.push(input)
        }
      }

      const removedIds: string[] = []
      for (const prevId of existing.keys()) {
        if (!next.has(prevId)) {
          removedIds.push(prevId)
        }
      }

      this.catalogs.set(providerBit, next)
      this.rebuildMaterializableProviderIndex()

      if (changedInputs.length === 0 && removedIds.length === 0 && !options.replace) {
        return {
          providerBit,
          mode: 'noop',
          upserted: 0,
          removed: 0,
          totalCount: next.size,
          stats: this.lastArenaStats
        }
      }

      const backend = this.backend
      if (!backend) {
        return {
          providerBit,
          mode: 'buffered',
          upserted: changedInputs.length,
          removed: removedIds.length,
          totalCount: next.size,
          stats: null
        }
      }

      const totalChurn = changedInputs.length + removedIds.length
      const baseSize = Math.max(existing.size, next.size, 1)
      const useAtomicReplace =
        options.replace === true ||
        existing.size === 0 ||
        next.size === 0 ||
        totalChurn / baseSize > INCREMENTAL_CHURN_REPLACE_RATIO

      if (useAtomicReplace) {
        const stats = await backend.replaceProviderItems(providerBit, allInputs)
        this.lastArenaStats = stats
        return {
          providerBit,
          mode: 'replace',
          upserted: allInputs.length,
          removed: removedIds.length,
          totalCount: next.size,
          stats
        }
      }

      let stats: UnifiedSearchStats | null = this.lastArenaStats
      if (removedIds.length > 0) {
        stats = await backend.removeProviderItems(providerBit, removedIds)
      }
      if (changedInputs.length > 0) {
        stats = await backend.upsertProviderItems(providerBit, changedInputs)
      }
      if (stats) {
        this.lastArenaStats = stats
      }
      return {
        providerBit,
        mode: 'incremental',
        upserted: changedInputs.length,
        removed: removedIds.length,
        totalCount: next.size,
        stats
      }
    })
  }

  /** Applies targeted incremental upserts + removals for a provider bit without replacing untouched items. */
  applyProviderDelta(
    providerBit: number,
    upserts: readonly UnifiedCatalogSyncRecord[],
    removedIds: readonly string[] = []
  ): Promise<UnifiedSyncSummary> {
    if (this.disposed) {
      return Promise.resolve({
        providerBit,
        mode: 'noop',
        upserted: 0,
        removed: 0,
        totalCount: 0,
        stats: this.lastArenaStats
      })
    }

    return this.enqueueProviderSync(providerBit, async () => {
      let map = this.catalogs.get(providerBit)
      if (!map) {
        map = new Map<string, SyncedUnifiedRecord>()
        this.catalogs.set(providerBit, map)
      }
      const defaultProviderId = resolveUnifiedProviderId(providerBit)
      const changedInputs: UnifiedSearchItemInput[] = []
      const actuallyRemoved: string[] = []

      for (const id of removedIds) {
        if (map.delete(id)) {
          actuallyRemoved.push(id)
        }
      }
      for (const record of upserts) {
        if (!record.id) continue
        const input = toUnifiedInput(providerBit, record)
        const fingerprint = computeInputFingerprint(input)
        const prev = map.get(record.id)
        const synced: SyncedUnifiedRecord = {
          id: record.id,
          providerBit,
          providerId: record.providerId ?? defaultProviderId,
          input,
          fingerprint,
          materialize: record.materialize ?? prev?.materialize
        }
        map.set(record.id, synced)
        if (!prev || prev.fingerprint !== fingerprint) {
          changedInputs.push(input)
        }
      }

      this.rebuildMaterializableProviderIndex()

      if (changedInputs.length === 0 && actuallyRemoved.length === 0) {
        return {
          providerBit,
          mode: 'noop',
          upserted: 0,
          removed: 0,
          totalCount: map.size,
          stats: this.lastArenaStats
        }
      }

      const backend = this.backend
      if (!backend) {
        return {
          providerBit,
          mode: 'buffered',
          upserted: changedInputs.length,
          removed: actuallyRemoved.length,
          totalCount: map.size,
          stats: null
        }
      }

      let stats: UnifiedSearchStats | null = this.lastArenaStats
      if (actuallyRemoved.length > 0) {
        stats = await backend.removeProviderItems(providerBit, actuallyRemoved)
      }
      if (changedInputs.length > 0) {
        stats = await backend.upsertProviderItems(providerBit, changedInputs)
      }
      if (stats) this.lastArenaStats = stats
      return {
        providerBit,
        mode: 'incremental',
        upserted: changedInputs.length,
        removed: actuallyRemoved.length,
        totalCount: map.size,
        stats
      }
    })
  }

  /**
   * Incrementally updates usage, recency, pinned, or completion ranking signals for already synced
   * items (e.g. after `recordExecute` or `togglePin`) without resending unchanged provider catalogs.
   */
  updateItemSignals(
    providerBit: number,
    patches: readonly UnifiedItemSignalPatch[]
  ): Promise<UnifiedSyncSummary> {
    if (this.disposed || patches.length === 0) {
      return Promise.resolve({
        providerBit,
        mode: 'noop',
        upserted: 0,
        removed: 0,
        totalCount: this.catalogs.get(providerBit)?.size ?? 0,
        stats: this.lastArenaStats
      })
    }

    return this.enqueueProviderSync(providerBit, async () => {
      const map = this.catalogs.get(providerBit)
      if (!map || map.size === 0) {
        return {
          providerBit,
          mode: 'noop',
          upserted: 0,
          removed: 0,
          totalCount: 0,
          stats: this.lastArenaStats
        }
      }

      const changedInputs: UnifiedSearchItemInput[] = []
      for (const patch of patches) {
        const existing = map.get(patch.id)
        if (!existing) continue
        const updatedInput: UnifiedSearchItemInput = {
          ...existing.input,
          ...(typeof patch.usageScore === 'number' && Number.isFinite(patch.usageScore)
            ? { usageScore: patch.usageScore }
            : {}),
          ...(typeof patch.recencyMs === 'number' && Number.isFinite(patch.recencyMs)
            ? { recencyMs: patch.recencyMs }
            : {}),
          ...(typeof patch.pinned === 'boolean' ? { pinned: patch.pinned } : {}),
          ...(typeof patch.completionCount === 'number' && Number.isFinite(patch.completionCount)
            ? { completionCount: patch.completionCount }
            : {})
        }
        const fingerprint = computeInputFingerprint(updatedInput)
        if (fingerprint === existing.fingerprint) continue
        map.set(patch.id, {
          ...existing,
          input: updatedInput,
          fingerprint
        })
        changedInputs.push(updatedInput)
      }

      if (changedInputs.length === 0) {
        return {
          providerBit,
          mode: 'noop',
          upserted: 0,
          removed: 0,
          totalCount: map.size,
          stats: this.lastArenaStats
        }
      }

      if (!this.backend) {
        return {
          providerBit,
          mode: 'buffered',
          upserted: changedInputs.length,
          removed: 0,
          totalCount: map.size,
          stats: null
        }
      }

      const stats = await this.backend.upsertProviderItems(providerBit, changedInputs)
      this.lastArenaStats = stats
      return {
        providerBit,
        mode: 'incremental',
        upserted: changedInputs.length,
        removed: 0,
        totalCount: map.size,
        stats
      }
    })
  }

  clearProvider(providerBit: number): Promise<void> {
    return this.enqueueProviderSync(providerBit, async () => {
      this.catalogs.delete(providerBit)
      this.rebuildMaterializableProviderIndex()
      if (!this.backend) return
      const stats = await this.backend.clearProvider(providerBit)
      if (stats) this.lastArenaStats = stats
    }).then(() => undefined)
  }

  async flushSync(): Promise<void> {
    await Promise.allSettled(Array.from(this.syncChains.values()))
  }

  /**
   * Executes a single cross-boundary `UnifiedSearchArena.search(...)` returning raw Rust hits.
   * Returns `null` when the Wave-2 native arena is inactive (falling back cleanly to Wave-1).
   */
  async searchRaw(
    queryText: string,
    options: UnifiedSearchOptions = {},
    signal?: AbortSignal
  ): Promise<UnifiedSearchResult | null> {
    const backend = this.backend
    if (!backend || this.disposed || signal?.aborted) return null
    const trimmed = queryText.trim()
    if (!trimmed) return null

    const searchId = options.searchId ?? ++this.searchSequence
    try {
      return await backend.search(
        trimmed,
        {
          limit: options.limit ?? DEFAULT_UNIFIED_SEARCH_LIMIT,
          nowMs: options.nowMs ?? this.now(),
          enableTypo: options.enableTypo ?? true,
          pinFirst: options.pinFirst ?? true,
          searchId,
          ...(typeof options.providerMask === 'number' && Number.isFinite(options.providerMask)
            ? { providerMask: options.providerMask }
            : {}),
          ...(typeof options.minScore === 'number' && Number.isFinite(options.minScore)
            ? { minScore: options.minScore }
            : {})
        },
        signal
      )
    } catch (error) {
      log.warn('UnifiedSearchArena query failed; falling back to Wave-1 providers', { error })
      return null
    }
  }

  /**
   * Single-pass `<2ms` unified local recall + ranking fast path across all eligible providers that
   * have synced materializable records in `UnifiedSearchArena`.
   *
   * Returns `null` when inactive, when query has non-text attachments, or when no eligible
   * providers are covered, allowing `SearchEngineCore` to fall back 100% cleanly to Wave-1.
   */
  async searchUnifiedItems(
    query: TuffQuery,
    options: UnifiedKernelFastPathOptions,
    signal?: AbortSignal
  ): Promise<UnifiedKernelFastPathResult | null> {
    if (!this.backend || this.disposed || signal?.aborted) return null
    if (Array.isArray(query.inputs) && query.inputs.length > 0) return null
    const text = query.text?.trim() ?? ''
    if (!text) return null

    let coveredProviderBits = 0
    const coveredProviderIds: string[] = []
    for (const providerId of options.eligibleProviderIds) {
      const bits = this.materializableProviderIds.get(providerId)
      if (!bits || bits.size === 0) continue
      coveredProviderIds.push(providerId)
      for (const bit of bits) {
        coveredProviderBits |= bit
      }
    }
    if (coveredProviderBits === 0) return null

    const startedAt = performance.now()
    const raw = await this.searchRaw(
      text,
      {
        providerMask: coveredProviderBits,
        limit: options.limit ?? DEFAULT_UNIFIED_SEARCH_LIMIT,
        minScore: options.minScore,
        nowMs: options.nowMs ?? this.now(),
        enableTypo: options.enableTypo ?? true,
        pinFirst: options.pinFirst ?? true
      },
      signal
    )
    if (!raw) return null

    const eligibleProviderSet = new Set(coveredProviderIds)
    const items: TuffItem[] = []
    const seenIds = new Set<string>()
    for (const hit of raw.items) {
      const bucket = this.catalogs.get(hit.providerBit)
      const record = bucket?.get(hit.id)
      if (!record?.materialize || !eligibleProviderSet.has(record.providerId)) continue
      const materialized = record.materialize(hit, query)
      if (!materialized || seenIds.has(materialized.id)) continue
      seenIds.add(materialized.id)
      items.push(annotateMaterializedItem(materialized, hit))
    }

    return {
      items,
      hits: raw.items,
      coveredProviderBits,
      coveredProviderIds,
      durationMs: performance.now() - startedAt,
      arenaDurationMs: raw.durationMs,
      totalIndexed: raw.totalIndexed,
      evaluatedCandidates: raw.evaluatedCandidates,
      bitmapRejected: raw.bitmapRejected,
      cancelled: raw.cancelled
    }
  }

  /**
   * Loads a `NativeFileArena` snapshot preferring Wave-2 `TUFFIDX4` zero-copy `mmap`
   * (`loadSnapshotMmapAsync`) with automatic fallback to `TUFFIDX3`, supporting both in-process
   * and `TUFF_SEARCH_KERNEL_UTILITY_PROCESS=1` kernel modes.
   */
  async loadFileArenaSnapshot(
    snapshotPath: string,
    options: NativeMmapLoadOptions = {}
  ): Promise<NativeSnapshotLoadResult | null> {
    if (this.disposed) return null
    if (this.useKernelProcess && this.kernelClient) {
      await this.kernelClient.ensureStarted()
      return await this.kernelClient.invokeTask<NativeSnapshotLoadResult>(
        SEARCH_KERNEL_TASKS.FILE_ARENA_LOAD_SNAPSHOT,
        {
          snapshotPath,
          ...(typeof options.verifyChecksum === 'boolean'
            ? { verifyChecksum: options.verifyChecksum }
            : {}),
          ...(typeof options.willNeed === 'boolean' ? { willNeed: options.willNeed } : {})
        },
        { timeoutMs: KERNEL_SNAPSHOT_TIMEOUT_MS }
      )
    }

    const arena = await this.ensureDirectFileArena()
    if (!arena) return null
    return await loadNativeArenaSnapshotWithFallback(arena, snapshotPath, options)
  }

  /**
   * Persists a `NativeFileArena` snapshot preferring Wave-2 `TUFFIDX4` 64B-aligned mmap format
   * (`saveSnapshotV4Async`) with automatic fallback to `TUFFIDX3`.
   */
  async saveFileArenaSnapshotV4(
    snapshotPath: string,
    options: NativeSnapshotSaveOptions = {}
  ): Promise<NativeSnapshotSaveResult | null> {
    if (this.disposed) return null
    if (this.useKernelProcess && this.kernelClient) {
      await this.kernelClient.ensureStarted()
      return await this.kernelClient.invokeTask<NativeSnapshotSaveResult>(
        SEARCH_KERNEL_TASKS.FILE_ARENA_SAVE_SNAPSHOT,
        {
          snapshotPath,
          ...(options.format ? { format: options.format } : {})
        },
        { timeoutMs: KERNEL_SNAPSHOT_TIMEOUT_MS }
      )
    }

    const arena = await this.ensureDirectFileArena()
    if (!arena) return null
    return await saveNativeArenaSnapshotV4WithFallback(arena, snapshotPath, options)
  }

  async getFileArenaSnapshotStatus(): Promise<SearchKernelFileArenaStatsResult> {
    if (this.disposed) {
      return { available: false, mmapSupported: false, stats: null }
    }
    if (this.useKernelProcess && this.kernelClient) {
      try {
        await this.kernelClient.ensureStarted()
        return await this.kernelClient.invokeTask<SearchKernelFileArenaStatsResult>(
          SEARCH_KERNEL_TASKS.FILE_ARENA_STATS,
          {},
          { timeoutMs: KERNEL_ARENA_SEARCH_TIMEOUT_MS }
        )
      } catch {
        return { available: false, mmapSupported: false, stats: null }
      }
    }

    const arena = await this.ensureDirectFileArena()
    if (!arena) {
      return { available: false, mmapSupported: false, stats: null }
    }
    const mod = await this.loadNativeModule()
    const support = detectNativeMmapSnapshotSupport(arena, mod)
    return {
      available: true,
      mmapSupported: support.mmapSupported,
      stats: arena.getStats()
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    await this.flushSync()
    const backend = this.backend
    this.backend = null
    this.directFileArena = null
    this.catalogs.clear()
    this.materializableProviderIds.clear()
    this.lastArenaStats = null
    if (backend) {
      await backend.clearAll().catch(() => undefined)
    }
  }

  // ---------- Internal Helpers ----------

  private enqueueProviderSync<T>(providerBit: number, work: () => Promise<T>): Promise<T> {
    const prev = this.syncChains.get(providerBit) ?? Promise.resolve()
    const next = prev.then(work, work)
    const settled = next.then(
      () => undefined,
      () => undefined
    )
    this.syncChains.set(providerBit, settled)
    void settled.finally(() => {
      if (this.syncChains.get(providerBit) === settled) {
        this.syncChains.delete(providerBit)
      }
    })
    return next
  }

  private rebuildMaterializableProviderIndex(): void {
    this.materializableProviderIds.clear()
    for (const [bit, map] of this.catalogs.entries()) {
      for (const record of map.values()) {
        if (!record.materialize) continue
        let bits = this.materializableProviderIds.get(record.providerId)
        if (!bits) {
          bits = new Set<number>()
          this.materializableProviderIds.set(record.providerId, bits)
        }
        bits.add(bit)
      }
    }
  }

  private async replayBufferedCatalogs(): Promise<void> {
    const backend = this.backend
    if (!backend || this.disposed) return
    const tasks: Array<Promise<void>> = []
    for (const [providerBit, map] of this.catalogs.entries()) {
      if (map.size === 0) continue
      const inputs = Array.from(map.values(), (entry) => entry.input)
      tasks.push(
        this.enqueueProviderSync(providerBit, async () => {
          if (this.disposed || this.backend !== backend) return
          const stats = await backend.replaceProviderItems(providerBit, inputs)
          this.lastArenaStats = stats
        })
      )
    }
    await Promise.allSettled(tasks)
  }

  private async ensureDirectFileArena(): Promise<NativeFileArenaMmapHandle | null> {
    if (this.directFileArena) return this.directFileArena
    if (this.createFileArenaOverride) {
      this.directFileArena = this.createFileArenaOverride() ?? null
      return this.directFileArena
    }
    const raw = await this.loadNativeModule()
    const mod = resolveWave2FileIndexModuleExports(raw) ?? raw
    const factory = safeGetOptionalExport<() => NativeFileArenaMmapHandle | null>(
      mod,
      'createNativeFileArena'
    )
    if (typeof factory !== 'function') return null
    try {
      this.directFileArena = factory() ?? null
      return this.directFileArena
    } catch {
      return null
    }
  }

  private async tryInitDirectBackend(): Promise<UnifiedArenaBackend | null> {
    let arena: UnifiedSearchArenaHandle | null = null
    let cancelTokenFactory: (() => NativeCancelTokenHandle | null) | undefined =
      this.createCancelTokenOverride

    if (this.createArenaOverride) {
      arena = this.createArenaOverride() ?? null
    } else {
      const raw = await this.loadNativeModule()
      const mod = resolveWave2FileIndexModuleExports(raw) ?? raw
      const createUnified = safeGetOptionalExport<() => UnifiedSearchArenaHandle | null>(
        mod,
        'createUnifiedSearchArena'
      )
      if (typeof createUnified === 'function') {
        try {
          arena = createUnified() ?? null
        } catch {
          arena = null
        }
      }
      if (!cancelTokenFactory) {
        const nativeCancel = safeGetOptionalExport<() => NativeCancelTokenHandle | null>(
          mod,
          'createNativeCancelToken'
        )
        if (typeof nativeCancel === 'function') {
          cancelTokenFactory = () => {
            try {
              return nativeCancel() ?? null
            } catch {
              return null
            }
          }
        }
      }
    }

    if (!arena) return null

    const liveArena = arena
    return {
      kind: 'direct-native',
      replaceProviderItems: (providerBit, items) =>
        liveArena.replaceProviderItemsAsync(providerBit, items),
      upsertProviderItems: (providerBit, items) =>
        liveArena.upsertProviderItemsAsync(providerBit, items),
      removeProviderItems: (providerBit, ids) =>
        liveArena.removeProviderItemsAsync(providerBit, ids),
      clearProvider: async (providerBit) => {
        if (typeof liveArena.clearProviderAsync === 'function') {
          return await liveArena.clearProviderAsync(providerBit)
        }
        return await liveArena.replaceProviderItemsAsync(providerBit, [])
      },
      clearAll: async () => {
        liveArena.clear?.()
      },
      search: async (query, options, signal) => {
        const token = cancelTokenFactory?.() ?? null
        const onAbort = (): void => {
          try {
            token?.cancel()
          } catch {
            // Ignore native cancel failure.
          }
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        if (signal?.aborted) {
          onAbort()
        }
        try {
          return await liveArena.search(query, options, token)
        } finally {
          signal?.removeEventListener('abort', onAbort)
        }
      },
      getStats: async () => liveArena.getStats()
    }
  }

  private async tryInitKernelBackend(
    kernelClient: SearchKernelClient
  ): Promise<UnifiedArenaBackend | null> {
    try {
      await kernelClient.ensureStarted()
      const probe = await kernelClient.invokeTask<SearchKernelUnifiedArenaStatsResult>(
        SEARCH_KERNEL_TASKS.UNIFIED_ARENA_STATS,
        {},
        { timeoutMs: KERNEL_ARENA_SEARCH_TIMEOUT_MS }
      )
      if (!probe?.available) {
        return null
      }
      this.lastArenaStats = probe.stats ?? null
    } catch {
      return null
    }

    return {
      kind: 'kernel-utility-process',
      replaceProviderItems: (providerBit, items) =>
        kernelClient.invokeTask<UnifiedSearchStats>(
          SEARCH_KERNEL_TASKS.UNIFIED_ARENA_REPLACE,
          { providerBit, items },
          { timeoutMs: KERNEL_ARENA_MUTATION_TIMEOUT_MS }
        ),
      upsertProviderItems: (providerBit, items) =>
        kernelClient.invokeTask<UnifiedSearchStats>(
          SEARCH_KERNEL_TASKS.UNIFIED_ARENA_UPSERT,
          { providerBit, items },
          { timeoutMs: KERNEL_ARENA_MUTATION_TIMEOUT_MS }
        ),
      removeProviderItems: (providerBit, ids) =>
        kernelClient.invokeTask<UnifiedSearchStats>(
          SEARCH_KERNEL_TASKS.UNIFIED_ARENA_REMOVE,
          { providerBit, ids },
          { timeoutMs: KERNEL_ARENA_MUTATION_TIMEOUT_MS }
        ),
      clearProvider: async (providerBit) => {
        const res = await kernelClient.invokeTask<{ stats: UnifiedSearchStats | null }>(
          SEARCH_KERNEL_TASKS.UNIFIED_ARENA_CLEAR,
          { providerBit },
          { timeoutMs: KERNEL_ARENA_MUTATION_TIMEOUT_MS }
        )
        return res?.stats ?? null
      },
      clearAll: async () => {
        if (kernelClient.getState() !== 'ready') return
        await kernelClient
          .invokeTask(
            SEARCH_KERNEL_TASKS.UNIFIED_ARENA_CLEAR,
            {},
            { timeoutMs: KERNEL_ARENA_CANCEL_TIMEOUT_MS }
          )
          .catch(() => undefined)
      },
      search: async (query, options, signal) => {
        const requestId = `unified-search-${++this.searchSequence}`
        const onAbort = (): void => {
          if (kernelClient.getState() !== 'ready') return
          void kernelClient
            .invokeTask(
              SEARCH_KERNEL_TASKS.UNIFIED_ARENA_CANCEL,
              { requestId },
              { timeoutMs: KERNEL_ARENA_CANCEL_TIMEOUT_MS }
            )
            .catch(() => undefined)
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        if (signal?.aborted) {
          onAbort()
        }
        try {
          return await kernelClient.invokeTask<UnifiedSearchResult>(
            SEARCH_KERNEL_TASKS.UNIFIED_ARENA_SEARCH,
            { query, options, requestId },
            { timeoutMs: KERNEL_ARENA_SEARCH_TIMEOUT_MS, signal }
          )
        } finally {
          signal?.removeEventListener('abort', onAbort)
        }
      },
      getStats: async () => {
        const res = await kernelClient.invokeTask<SearchKernelUnifiedArenaStatsResult>(
          SEARCH_KERNEL_TASKS.UNIFIED_ARENA_STATS,
          {},
          { timeoutMs: KERNEL_ARENA_SEARCH_TIMEOUT_MS }
        )
        return res?.stats ?? null
      }
    }
  }
}
