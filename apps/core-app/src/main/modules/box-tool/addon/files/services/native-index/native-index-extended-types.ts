import type {
  FileIndexCapabilities,
  NativeArenaIndexStats,
  NativeArenaReconcileOptions,
  NativeArenaReconcileResult,
  NativeArenaSearchMatchItem,
  NativeArenaSearchOptions,
  NativeArenaSearchResult,
  NativeDeltaEntry,
  NativeFileArenaHandle,
  NativeFsEventsWatcherHandle,
  NativeScanFilterOptions
} from '@talex-touch/tuff-native/file-index'

/**
 * Forward-compatible additive N-API contracts exposed by upgraded `@talex-touch/tuff-native/file-index`
 * (`#119` / `#122`). Kept purely type-only so feature detection compiles cleanly both before and
 * after the native declaration upgrade is merged.
 */

export interface ExtendedFileIndexCapabilities extends FileIndexCapabilities {
  hasDeltaWal?: boolean
  hasUnifiedCatalog?: boolean
  hasVectorStore?: boolean
  hasVectorIndex?: boolean
  hasContentIndex?: boolean
  scannerBackend?: 'getattrlistbulk' | 'findfirstfileexw' | 'readdir'
}

export interface NativeCancelTokenHandle {
  cancel: () => void
  isCancelled: () => boolean
  reset: () => void
}

export interface NativeWalStats {
  walBytes: number
  frameCount: number
  totalOps: number
  snapshotBytes: number
  needsCompaction: boolean
}

export interface NativeWalCompactOptions {
  maxWalBytes?: number
  maxWalFrames?: number
  force?: boolean
}

export interface NativeCompactSnapshotResult {
  compacted: boolean
  snapshotBytes: number
  previousWalBytes: number
  previousWalFrames: number
}

export interface ExtendedNativeArenaSearchOptions extends NativeArenaSearchOptions {
  enableTypo?: boolean
  verifyExists?: boolean
  watchRoots?: string[]
  verifyFilter?: NativeScanFilterOptions
  candidatePoolLimit?: number
  searchId?: number
}

export interface ExtendedNativeArenaSearchMatchItem extends NativeArenaSearchMatchItem {
  size?: number | null
  ctimeMs?: number | null
  verified?: boolean | null
}

export interface ExtendedNativeArenaSearchResult extends Omit<NativeArenaSearchResult, 'items'> {
  items: ExtendedNativeArenaSearchMatchItem[]
  stalePaths?: string[]
  cancelled?: boolean
}

export interface ExtendedNativeArenaReconcileOptions extends NativeArenaReconcileOptions {
  walSnapshotPath?: string
}

export interface ExtendedNativeArenaReconcileResult extends NativeArenaReconcileResult {
  walAppended?: boolean
  persisted?: boolean
  persistError?: string
}

export interface ExtendedNativeFileArenaHandle extends Omit<
  NativeFileArenaHandle,
  'search' | 'reconcileSubtrees'
> {
  search: (
    query: string,
    options?: ExtendedNativeArenaSearchOptions,
    cancelToken?: NativeCancelTokenHandle
  ) => Promise<ExtendedNativeArenaSearchResult>
  cancelSearch?: (searchId: number) => boolean
  cancelAllSearches?: () => number
  compactIfNeededAsync?: () => Promise<NativeArenaIndexStats>
  reconcileSubtrees?: (
    dirs: string[],
    extraUpserts: NativeDeltaEntry[],
    removedPaths: string[],
    removedPrefixes: string[],
    options?: ExtendedNativeArenaReconcileOptions
  ) => Promise<ExtendedNativeArenaReconcileResult>
  appendDeltaWal?: (
    snapshotPath: string,
    upserts: NativeDeltaEntry[],
    removedPaths: string[],
    removedPrefixes: string[]
  ) => Promise<NativeWalStats>
  appendDeltaWalSync?: (
    snapshotPath: string,
    upserts: NativeDeltaEntry[],
    removedPaths: string[],
    removedPrefixes: string[]
  ) => NativeWalStats
  compactSnapshotIfNeeded?: (
    snapshotPath: string,
    options?: NativeWalCompactOptions
  ) => Promise<NativeCompactSnapshotResult>
  getWalStats?: (snapshotPath: string, options?: NativeWalCompactOptions) => NativeWalStats
  getStats: () => NativeArenaIndexStats
}

export interface NativeFsEventsOverflowStats {
  droppedEvents: number
  droppedBatches: number
}

export interface ExtendedNativeFsEventsWatcherHandle extends NativeFsEventsWatcherHandle {
  getDroppedEventCount?: () => number
  takeDroppedEventCount?: () => number
  getOverflowStats?: () => NativeFsEventsOverflowStats
}

export interface NativeCatalogItemInput {
  id: string
  source: string
  title: string
  subtitle?: string
  keywords?: string[]
  category?: string
  pinned?: boolean
  frecency?: number
  usageCount?: number
  lastUsedMs?: number
  priority?: number
}

export interface NativeCatalogSearchOptions {
  limit?: number
  sources?: string[]
  nowMs?: number
  enableTypo?: boolean
  pinFirst?: boolean
  completionBoosts?: Array<{ id: string; boost: number }>
}

export interface NativeCatalogSearchHit {
  id: string
  source: string
  title: string
  score: number
  matchScore: number
  frecencyScore: number
  completionBoost: number
  pinned: boolean
  matchKind: string
  matchedRanges: number[][]
}

export interface NativeCatalogSearchResult {
  items: NativeCatalogSearchHit[]
  totalItems: number
  evaluated: number
  durationMs: number
}

export interface NativeCatalogStats {
  totalItems: number
  pinnedCount: number
  sourceCounts: Record<string, number>
  memoryBytes: number
}

export interface NativeUnifiedCatalogHandle {
  upsertItems: (items: NativeCatalogItemInput[]) => number
  replaceSource: (source: string, items: NativeCatalogItemInput[]) => number
  removeItems: (ids: string[]) => number
  clearSource: (source: string) => number
  clear: () => void
  setPinned: (id: string, pinned: boolean) => boolean
  updateUsage: (id: string, usageCount: number, lastUsedMs: number, frecency?: number) => boolean
  recordCompletion: (prefix: string, id: string, weight: number) => void
  clearCompletions: () => void
  search: (query: string, options?: NativeCatalogSearchOptions) => NativeCatalogSearchResult
  searchAsync?: (
    query: string,
    options?: NativeCatalogSearchOptions
  ) => Promise<NativeCatalogSearchResult>
  getStats?: () => NativeCatalogStats
}

export interface NativeVectorEntryInput {
  id: string
  sourceId: string
  sourceType: string
  model: string
  contentHash?: string | null
  vector: Float32Array | number[]
}

export interface NativeVectorSearchOptions {
  limit?: number
  minScore?: number
  sourceType?: string
  model?: string
  dedupeBySourceId?: boolean
  rerankCandidates?: number
  exactOnly?: boolean
}

export interface NativeVectorSearchHit {
  id: string
  sourceId: string
  sourceType: string
  model: string
  contentHash?: string | null
  score: number
}

export interface NativeVectorSearchResult {
  items: NativeVectorSearchHit[]
  totalVectors: number
  evaluated: number
  durationMs: number
}

export interface NativeVectorStats {
  totalSlots: number
  activeCount: number
  dims: number
  slabBytes: number
  bqBytes?: number
}

export interface NativeVectorStoreHandle {
  upsert: (item: NativeVectorEntryInput) => boolean
  upsertBatch: (items: NativeVectorEntryInput[]) => number
  upsertBatchAsync?: (items: NativeVectorEntryInput[]) => Promise<number>
  removeById: (id: string) => boolean
  removeBatch?: (ids: string[]) => number
  removeBatchAsync?: (ids: string[]) => Promise<number>
  removeBySourceId: (sourceId: string) => number
  clear: () => void
  compact?: () => void
  search: (
    queryVector: Float32Array | number[],
    options?: NativeVectorSearchOptions
  ) => NativeVectorSearchResult
  searchAsync?: (
    queryVector: Float32Array | number[],
    options?: NativeVectorSearchOptions,
    cancelToken?: NativeCancelTokenHandle
  ) => Promise<NativeVectorSearchResult>
  saveSnapshot?: (snapshotPath: string) => number
  saveSnapshotAsync?: (snapshotPath: string) => Promise<number>
  loadSnapshot?: (snapshotPath: string) => NativeVectorStats
  loadSnapshotAsync?: (snapshotPath: string) => Promise<NativeVectorStats>
  getStats: () => NativeVectorStats
}

export interface NativeVectorIndexHandle {
  upsertBatch: (items: NativeVectorEntryInput[]) => Promise<number>
  removeBatch: (ids: string[]) => Promise<number>
  removeBySourceId: (sourceId: string) => Promise<number> | number
  search: (
    queryVector: Float32Array | number[],
    options?: NativeVectorSearchOptions,
    cancelToken?: NativeCancelTokenHandle
  ) => Promise<NativeVectorSearchResult>
  searchSync: (
    queryVector: Float32Array | number[],
    options?: NativeVectorSearchOptions
  ) => NativeVectorSearchResult
  saveSnapshot: (snapshotPath: string) => Promise<number>
  loadSnapshot: (snapshotPath: string) => Promise<NativeVectorStats>
  compact: () => Promise<void> | void
  clear: () => void
  getStats: () => NativeVectorStats
}

export interface ExtendedFileIndexModule {
  getFileIndexSupport?: () => ExtendedFileIndexCapabilities
  createNativeCancelToken?: () => NativeCancelTokenHandle | null
  createNativeUnifiedCatalog?: () => NativeUnifiedCatalogHandle | null
  createNativeVectorStore?: (dims?: number) => NativeVectorStoreHandle | null
  createNativeVectorIndex?: (dims?: number) => NativeVectorIndexHandle | null
}
