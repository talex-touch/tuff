export interface FileIndexCapabilities {
  supported: boolean
  platform: string
  hasBulkScanner: boolean
  hasNativeFsevents: boolean
  hasNativeSpotlight: boolean
  hasNativeFrontmostApp: boolean
  hasDeltaWal?: boolean
  hasUnifiedCatalog?: boolean
  hasVectorStore?: boolean
  hasVectorIndex?: boolean
  hasContentIndex?: boolean
  hasMmapSnapshot?: boolean
  hasUnifiedSearchArena?: boolean
  scannerBackend?: 'getattrlistbulk' | 'findfirstfileexw' | 'readdir' | string | null
  reason?: string | null
}

export interface NativeCancelTokenHandle {
  cancel: () => void
  isCancelled: () => boolean
  reset: () => void
}

export interface NativeFrontmostAppInfo {
  displayName?: string | null
  bundleId?: string | null
  processId?: number | null
  executablePath?: string | null
  windowTitle?: string | null
}

export interface NativeSpotlightHit {
  path: string
  name: string
  mtimeMs: number
  size: number
  isDir: boolean
}

export interface NativeScanFilterOptions {
  excludeNames?: string[]
  contextDependentNames?: string[]
  projectMarkers?: string[]
  excludeDirSuffixes?: string[]
  excludeHidden?: boolean
  excludePathPrefixes?: string[]
  allowPathPrefixes?: string[]
  maxDepth?: number
  includeDirs?: boolean
  skipLinkedWorktrees?: boolean
  maxWorkers?: number
}

export interface NativeBulkScanEntry {
  dir: string
  name: string
  isDir: boolean
  mtimeSec: number
  size?: number | null
  ctimeSec?: number | null
}

export interface NativeBulkScanResult {
  entries: NativeBulkScanEntry[]
  fileCount: number
  dirCount: number
  skippedCount: number
  errorCount: number
  durationMs: number
  backend: string
}

export interface NativeArenaIndexStats {
  fileCount: number
  dirCount: number
  activeCount: number
  tombstoneCount: number
  arenaBytes: number
  lastScanMs: number
  backend: string
  mmapBacked?: boolean
  mmapBytes?: number
  overlayCount?: number
  snapshotFormat?: 'tuffidx4-mmap' | 'tuffidx4-varint' | 'tuffidx3' | string
}

export interface NativeSnapshotSaveOptions {
  format?: 'v4' | 'mmap' | 'v3' | 'varint'
}

export interface NativeMmapLoadOptions {
  verifyChecksum?: boolean
  willNeed?: boolean
}

export interface NativeArenaSearchOptions {
  limit?: number
  extensions?: string[]
  typeFilter?: 'file' | 'folder'
  enableTypo?: boolean
  verifyExists?: boolean
  watchRoots?: string[]
  verifyFilter?: NativeScanFilterOptions
  candidatePoolLimit?: number
  searchId?: number
}

export interface NativeArenaSearchMatchItem {
  path: string
  name: string
  extension: string
  isDir: boolean
  mtimeSec: number
  mtimeMs: number
  score: number
  matchKind: string
  matchedRanges: number[][]
  size?: number | null
  ctimeMs?: number | null
  verified?: boolean | null
}

export interface NativeArenaSearchResult {
  items: NativeArenaSearchMatchItem[]
  totalIndexed: number
  bitmapRejected: number
  evaluatedCandidates: number
  durationMs: number
  stalePaths?: string[]
  cancelled?: boolean
}

export interface NativeDeltaEntry {
  dir: string
  name: string
  isDir: boolean
  mtimeSec?: number
  size?: number
  ctimeSec?: number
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

export interface NativeArenaReconcileOptions {
  scanOptions?: NativeScanFilterOptions
  recentMtimeCutoffSec?: number
  settleMtimeCutoffSec?: number
  recentFileCap?: number
  noveltyExcludeExtensions?: string[]
  noveltyExcludeBasenames?: string[]
  noveltyExcludeSegments?: string[]
  noveltyRequireExtension?: boolean
  noveltyExcludeDotfiles?: boolean
  walSnapshotPath?: string
}

export interface NativeArenaReconcileResult {
  stats: NativeArenaIndexStats
  scannedCount: number
  mutatedCount?: number
  newRecentFilePaths: string[]
  settleCandidatePaths: string[]
  walAppended?: boolean
  persisted?: boolean
  persistError?: string | null
}

export interface NativeFsEventsCheckpoint {
  supported: boolean
  volumeUuid?: string | null
  currentEventId?: string | null
}

export interface NativeFsEventItem {
  eventId: string
  path: string
  kind: 'file' | 'dir' | 'symlink' | 'unknown'
  action: 'created' | 'modified' | 'removed' | 'renamed' | 'must-scan' | 'history-done'
  flags: number
  isHistoryDone: boolean
}

export interface NativeFsEventsStartOptions {
  roots: string[]
  sinceEventId?: string
  volumeUuid?: string
  latencyMs?: number
}

export interface NativeFsEventsStartResult {
  replayingSinceWhen: boolean
  checkpoint: NativeFsEventsCheckpoint
}

export interface NativeFsEventsOverflowStats {
  droppedEvents: number
  droppedBatches: number
}

export interface NativeFileArenaHandle {
  indexRoots: (roots: string[], options?: NativeScanFilterOptions) => Promise<NativeArenaIndexStats>
  replaceEntries: (entries: NativeDeltaEntry[], scanMs?: number) => NativeArenaIndexStats
  applyDelta: (
    upserts: NativeDeltaEntry[],
    removedPaths: string[],
    removedPrefixes: string[],
  ) => NativeArenaIndexStats
  applyDeltaAsync?: (
    upserts: NativeDeltaEntry[],
    removedPaths: string[],
    removedPrefixes: string[],
  ) => Promise<NativeArenaIndexStats>
  compactIfNeededAsync?: () => Promise<NativeArenaIndexStats>
  reconcileSubtrees?: (
    dirs: string[],
    extraUpserts: NativeDeltaEntry[],
    removedPaths: string[],
    removedPrefixes: string[],
    options?: NativeArenaReconcileOptions,
  ) => Promise<NativeArenaReconcileResult>
  hasPath: (fullPath: string) => boolean
  search: (
    query: string,
    options?: NativeArenaSearchOptions,
    cancelToken?: NativeCancelTokenHandle | null,
  ) => Promise<NativeArenaSearchResult>
  cancelSearch?: (searchId: number) => boolean
  cancelAllSearches?: () => number
  saveSnapshot: (snapshotPath: string, options?: NativeSnapshotSaveOptions) => number
  saveSnapshotAsync?: (snapshotPath: string, options?: NativeSnapshotSaveOptions) => Promise<number>
  saveSnapshotV4?: (snapshotPath: string) => number
  saveSnapshotV4Async?: (snapshotPath: string) => Promise<number>
  loadSnapshot: (snapshotPath: string) => NativeArenaIndexStats
  loadSnapshotAsync?: (snapshotPath: string) => Promise<NativeArenaIndexStats>
  loadSnapshotMmap?: (snapshotPath: string, options?: NativeMmapLoadOptions) => NativeArenaIndexStats
  loadSnapshotMmapAsync?: (
    snapshotPath: string,
    options?: NativeMmapLoadOptions,
  ) => Promise<NativeArenaIndexStats>
  appendDeltaWal?: (
    snapshotPath: string,
    upserts: NativeDeltaEntry[],
    removedPaths: string[],
    removedPrefixes: string[],
  ) => Promise<NativeWalStats>
  appendDeltaWalSync?: (
    snapshotPath: string,
    upserts: NativeDeltaEntry[],
    removedPaths: string[],
    removedPrefixes: string[],
  ) => NativeWalStats
  compactSnapshotIfNeeded?: (
    snapshotPath: string,
    options?: NativeWalCompactOptions,
  ) => Promise<NativeCompactSnapshotResult>
  getWalStats?: (
    snapshotPath: string,
    options?: NativeWalCompactOptions,
  ) => NativeWalStats
  getStats: () => NativeArenaIndexStats
}

export interface NativeFsEventsWatcherHandle {
  start: (
    options: NativeFsEventsStartOptions,
    onEvents: (events: NativeFsEventItem[]) => void,
  ) => NativeFsEventsStartResult
  stop: () => void
  isRunning: () => boolean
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

export interface NativeCatalogBoostEntry {
  id: string
  boost: number
}

export interface NativeCatalogSearchOptions {
  limit?: number
  sources?: string[]
  nowMs?: number
  enableTypo?: boolean
  pinFirst?: boolean
  completionBoosts?: NativeCatalogBoostEntry[]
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
  searchAsync: (
    query: string,
    options?: NativeCatalogSearchOptions,
  ) => Promise<NativeCatalogSearchResult>
  getStats: () => NativeCatalogStats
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
  cancelled?: boolean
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
  compact: () => void
  search: (
    queryVector: Float32Array | number[],
    options?: NativeVectorSearchOptions,
  ) => NativeVectorSearchResult
  searchAsync: (
    queryVector: Float32Array | number[],
    options?: NativeVectorSearchOptions,
    cancelToken?: NativeCancelTokenHandle | null,
  ) => Promise<NativeVectorSearchResult>
  saveSnapshot: (snapshotPath: string) => number
  saveSnapshotAsync?: (snapshotPath: string) => Promise<number>
  loadSnapshot: (snapshotPath: string) => NativeVectorStats
  loadSnapshotAsync?: (snapshotPath: string) => Promise<NativeVectorStats>
  getStats: () => NativeVectorStats
}

export interface NativeVectorIndexHandle {
  upsertBatch: (items: NativeVectorEntryInput[]) => Promise<number>
  removeBatch: (ids: string[]) => Promise<number>
  removeBySourceId: (sourceId: string) => Promise<number>
  search: (
    queryVector: Float32Array | number[],
    options?: NativeVectorSearchOptions,
    cancelToken?: NativeCancelTokenHandle | null,
  ) => Promise<NativeVectorSearchResult>
  searchSync: (
    queryVector: Float32Array | number[],
    options?: NativeVectorSearchOptions,
  ) => NativeVectorSearchResult
  saveSnapshot: (snapshotPath: string) => Promise<number>
  loadSnapshot: (snapshotPath: string) => Promise<NativeVectorStats>
  compact: () => Promise<void>
  clear: () => void
  getStats: () => NativeVectorStats
}

export interface NativeContentChunkInput {
  docId: string
  chunkIndex: number
  sourceType: string
  title: string
  text: string
  mtimeSec?: number
}

export interface NativeContentSearchOptions {
  limit?: number
  sourceType?: string
  dedupeByDocId?: boolean
  prefixMatch?: boolean
  snippetMaxChars?: number
}

export interface NativeContentSearchHit {
  docId: string
  chunkIndex: number
  sourceType: string
  title: string
  snippet: string
  score: number
  mtimeSec: number
  matchedRanges: number[][]
}

export interface NativeContentSearchResult {
  items: NativeContentSearchHit[]
  totalDocs: number
  totalChunks: number
  evaluatedChunks: number
  durationMs: number
}

export interface NativeContentIndexStats {
  docCount: number
  chunkCount: number
  termCount: number
  memoryBytes: number
}

export interface NativeContentIndexHandle {
  upsertDocument: (
    docId: string,
    sourceType: string,
    title: string,
    chunks: string[],
    mtimeSec?: number,
  ) => number
  upsertChunks: (chunks: NativeContentChunkInput[]) => number
  removeDocument: (docId: string) => number
  clear: () => void
  search: (query: string, options?: NativeContentSearchOptions) => NativeContentSearchResult
  searchAsync: (
    query: string,
    options?: NativeContentSearchOptions,
  ) => Promise<NativeContentSearchResult>
  saveSnapshot: (snapshotPath: string) => number
  loadSnapshot: (snapshotPath: string) => NativeContentIndexStats
  getStats: () => NativeContentIndexStats
}

export interface UnifiedProviderBitsMap {
  readonly FILE: 1
  readonly APP: 2
  readonly PLUGIN_FEATURE: 4
  readonly PLUGIN_ENTITY: 8
  readonly COMMAND: 16
  readonly CONVERSATION: 32
}

export declare const UNIFIED_PROVIDER_BITS: UnifiedProviderBitsMap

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
    items: UnifiedSearchItemInput[],
  ) => Promise<UnifiedSearchStats>
  upsertProviderItemsAsync: (
    providerBit: number,
    items: UnifiedSearchItemInput[],
  ) => Promise<UnifiedSearchStats>
  removeProviderItemsAsync: (
    providerBit: number,
    ids: string[],
  ) => Promise<UnifiedSearchStats>
  clearProviderAsync?: (providerBit: number) => Promise<UnifiedSearchStats>
  clear?: () => void
  search: (
    query: string,
    options?: UnifiedSearchOptions,
    cancelToken?: NativeCancelTokenHandle | null,
  ) => Promise<UnifiedSearchResult>
  searchSync?: (
    query: string,
    options?: UnifiedSearchOptions,
    cancelToken?: NativeCancelTokenHandle | null,
  ) => UnifiedSearchResult
  cancelSearch?: (searchId: number) => boolean
  cancelAllSearches?: () => number
  getStats: () => UnifiedSearchStats
}

export function getFileIndexSupport(): FileIndexCapabilities
export function getLoadError(): unknown
export function getFrontmostApplicationDarwin(): NativeFrontmostAppInfo | null
export function querySpotlightNative(
  query: string,
  roots: string[],
  limit?: number,
  timeoutMs?: number,
): Promise<NativeSpotlightHit[]>
export function scanDirectoryBulk(
  roots: string[],
  options?: NativeScanFilterOptions,
): Promise<NativeBulkScanResult>
export function getFseventsVolumeCheckpoint(rootPath: string): NativeFsEventsCheckpoint
export function createNativeCancelToken(): NativeCancelTokenHandle | null
export function createNativeFileArena(): NativeFileArenaHandle | null
export function createNativeFsEventsWatcher(): NativeFsEventsWatcherHandle | null
export function createNativeUnifiedCatalog(): NativeUnifiedCatalogHandle | null
export function createNativeVectorStore(dims?: number): NativeVectorStoreHandle | null
export function createNativeVectorIndex(dims?: number): NativeVectorIndexHandle | null
export function createNativeContentIndex(): NativeContentIndexHandle | null
export function createUnifiedSearchArena(): UnifiedSearchArenaHandle | null
