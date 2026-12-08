import { Buffer } from 'node:buffer'

export const TUFF_HELPER_PROTOCOL_VERSION = 1
export const TUFF_HELPER_DEFAULT_MAX_FRAME_BYTES = 16 * 1024 * 1024

export type TuffHelperErrorCode =
  | 'HELPER_UNAVAILABLE'
  | 'HELPER_SPAWN_FAILED'
  | 'HELPER_START_TIMEOUT'
  | 'HELPER_EXITED'
  | 'HELPER_TIMEOUT'
  | 'HELPER_ABORTED'
  | 'HELPER_INVALID_FRAME'
  | 'HELPER_PROTOCOL_ERROR'
  | 'HELPER_RPC_ERROR'
  | 'HELPER_STOPPED'

export class TuffHelperError extends Error {
  readonly code: TuffHelperErrorCode
  readonly remoteCode?: string

  constructor(
    code: TuffHelperErrorCode,
    message: string,
    options?: { cause?: unknown; remoteCode?: string }
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'TuffHelperError'
    this.code = code
    this.remoteCode = options?.remoteCode
  }
}

export interface RpcRequestEnvelope<TParams = unknown> {
  id: number
  method: string
  params: TParams
}

export interface RpcErrorEnvelope {
  code: string
  message: string
}

export interface RpcResponseEnvelope<TResult = unknown> {
  id: number
  ok: boolean
  result?: TResult
  error?: RpcErrorEnvelope
}

export interface DaemonReadyBanner {
  ready: true
  pid: number
  socket: string
  protocolVersion: number
  backend: string
}

export interface PingResult {
  pong: boolean
  pid: number
  uptimeMs: number
  protocolVersion: number
  backend: string
}

export interface FileIndexStats {
  fileCount: number
  dirCount: number
  activeCount: number
  tombstoneCount: number
  arenaBytes: number
  lastScanMs: number
  backend: string
  walPendingOps: number
  walBytes: number
}

export interface CatalogStats {
  totalItems: number
  sources: number
}

export interface VectorStats {
  totalVectors: number
  dimension: number
  slabBytes: number
}

export interface ContentStats {
  totalDocs: number
  totalChunks: number
  totalTerms: number
}

export interface EmbeddingStatus {
  available: boolean
  configured: boolean
  running: boolean
  ready: boolean
  helperPath: string | null
  modelDirectory: string | null
  modelKey: string
  dimension: number
  textOnly: boolean
  restartCount: number
  lastError: string | null
}

export interface DaemonStatsResult {
  pid: number
  uptimeMs: number
  protocolVersion: number
  backend: string
  file: FileIndexStats
  catalog: CatalogStats
  vector: VectorStats
  content: ContentStats
  embedding: EmbeddingStatus
}

export interface ScanFilterOptions {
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

export interface FileIndexRootsParams {
  roots: string[]
  options?: ScanFilterOptions
}

export interface FileSearchParams {
  query: string
  limit?: number
  extensions?: string[]
  typeFilter?: 'file' | 'folder'
  verifyExists?: boolean
}

export interface FileSearchMatchItem {
  path: string
  name: string
  extension: string
  isDir: boolean
  mtimeSec: number
  mtimeMs: number
  size?: number
  ctimeMs?: number
  verified?: boolean
  score: number
  matchKind: string
  matchedRanges: Array<[number, number]>
}

export interface FileSearchResult {
  items: FileSearchMatchItem[]
  stalePaths: string[]
  totalIndexed: number
  bitmapRejected: number
  evaluatedCandidates: number
  durationMs: number
}

export interface DeltaEntry {
  dir: string
  name: string
  isDir: boolean
  mtimeSec?: number
}

export interface FileApplyDeltaParams {
  upserts?: DeltaEntry[]
  removedPaths?: string[]
  removedPrefixes?: string[]
  snapshotPath?: string
}

export interface ReconcileOptions {
  scanOptions?: ScanFilterOptions
  recentMtimeCutoffSec?: number
  settleMtimeCutoffSec?: number
  recentFileCap?: number
  noveltyExcludeExtensions?: string[]
  noveltyExcludeBasenames?: string[]
  noveltyExcludeSegments?: string[]
  noveltyRequireExtension?: boolean
  noveltyExcludeDotfiles?: boolean
}

export interface FileReconcileSubtreesParams {
  dirs: string[]
  extraUpserts?: DeltaEntry[]
  removedPaths?: string[]
  removedPrefixes?: string[]
  options?: ReconcileOptions
}

export interface FileReconcileResult {
  stats: FileIndexStats
  scannedCount: number
  mutatedCount: number
  newRecentFilePaths: string[]
  settleCandidatePaths: string[]
}

export interface FileSnapshotPathParams {
  snapshotPath: string
}

export interface FileSaveSnapshotResult {
  bytesWritten: number
  durationMs: number
  checksum: number
}

export interface CatalogItemInput {
  id: string
  source: string
  title: string
  subtitle?: string
  aliases?: string[]
  keywords?: string[]
  category?: string
  pinned?: boolean
  usageCount?: number
  lastUsedMs?: number
  completionBoost?: number
  payload?: Record<string, unknown>
}

export interface CatalogUpsertParams {
  items: CatalogItemInput[]
}

export interface CatalogRemoveParams {
  ids?: string[]
  source?: string
}

export interface CatalogMutationResult {
  affected: number
  totalItems: number
}

export interface CatalogSearchParams {
  query: string
  limit?: number
  sources?: string[]
  category?: string
}

export interface CatalogSearchMatch {
  id: string
  source: string
  title: string
  subtitle?: string
  category?: string
  pinned: boolean
  score: number
  matchKind: string
  matchedRanges: Array<[number, number]>
  payload?: Record<string, unknown>
}

export interface CatalogSearchResult {
  items: CatalogSearchMatch[]
  totalIndexed: number
  durationMs: number
}

export interface VectorUpsertItem {
  id: string
  source: string
  vector: number[]
  metadata?: Record<string, unknown>
}

export interface VectorUpsertParams {
  items: VectorUpsertItem[]
}

export interface VectorRemoveParams {
  ids?: string[]
  source?: string
}

export interface VectorMutationResult {
  affected: number
  totalVectors: number
  dimension: number
}

export interface VectorSearchParams {
  vector: number[]
  limit?: number
  minScore?: number
  sources?: string[]
}

export interface VectorSearchMatch {
  id: string
  source: string
  score: number
  metadata?: Record<string, unknown>
}

export interface VectorSearchResult {
  items: VectorSearchMatch[]
  totalScanned: number
  durationMs: number
}

export interface ContentIngestFileParams {
  path: string
  docId?: string
  maxBytes?: number
  chunkSize?: number
  chunkOverlap?: number
  generateEmbedding?: boolean
}

export interface ContentIngestFileResult {
  docId: string
  path: string
  mimeType: string
  bytesRead: number
  charCount: number
  chunkCount: number
  truncated: boolean
  embeddedChunks: number
  durationMs: number
}

export interface ContentSearchParams {
  query: string
  limit?: number
  pathPrefix?: string
}

export interface ContentSearchMatch {
  docId: string
  path: string
  chunkIndex: number
  score: number
  snippet: string
  matchedTerms: string[]
}

export interface ContentSearchResult {
  items: ContentSearchMatch[]
  totalDocs: number
  totalChunks: number
  durationMs: number
}

export interface EmbeddingConfigureParams {
  helperPath: string
  helperSha256?: string
  modelDirectory: string
  textOnly?: boolean
  expectedModel?: string
  expectedRevision?: string
  expectedRuntime?: string
  expectedDtype?: string
  expectedDim?: number
}

export interface EmbeddingEmbedParams {
  text: string
  upsertId?: string
  upsertSource?: string
  metadata?: Record<string, unknown>
}

export interface EmbeddingEmbedResult {
  vector: number[]
  dimension: number
  modelKey: string
  durationMs: number
}

export interface ShutdownResult {
  shuttingDown: boolean
}

export interface TuffHelperRpcMethodMap {
  ping: { params: Record<string, never> | undefined; result: PingResult }
  stats: { params: Record<string, never> | undefined; result: DaemonStatsResult }
  'file.search': { params: FileSearchParams; result: FileSearchResult }
  'file.indexRoots': { params: FileIndexRootsParams; result: FileIndexStats }
  'file.applyDelta': { params: FileApplyDeltaParams; result: FileIndexStats }
  'file.reconcileSubtrees': { params: FileReconcileSubtreesParams; result: FileReconcileResult }
  'file.saveSnapshot': { params: FileSnapshotPathParams; result: FileSaveSnapshotResult }
  'file.loadSnapshot': { params: FileSnapshotPathParams; result: FileIndexStats }
  'catalog.upsert': { params: CatalogUpsertParams; result: CatalogMutationResult }
  'catalog.remove': { params: CatalogRemoveParams; result: CatalogMutationResult }
  'catalog.search': { params: CatalogSearchParams; result: CatalogSearchResult }
  'vector.upsert': { params: VectorUpsertParams; result: VectorMutationResult }
  'vector.remove': { params: VectorRemoveParams; result: VectorMutationResult }
  'vector.search': { params: VectorSearchParams; result: VectorSearchResult }
  'content.ingestFile': { params: ContentIngestFileParams; result: ContentIngestFileResult }
  'content.search': { params: ContentSearchParams; result: ContentSearchResult }
  'embedding.status': { params: Record<string, never> | undefined; result: EmbeddingStatus }
  'embedding.configure': { params: EmbeddingConfigureParams; result: EmbeddingStatus }
  'embedding.embed': { params: EmbeddingEmbedParams; result: EmbeddingEmbedResult }
  shutdown: { params: Record<string, never> | undefined; result: ShutdownResult }
}

export type TuffHelperRpcMethod = keyof TuffHelperRpcMethodMap

/** Encodes an RPC request envelope into a 4-byte big-endian length-prefixed frame. */
export function encodeRpcFrame(
  request: RpcRequestEnvelope,
  maxFrameBytes = TUFF_HELPER_DEFAULT_MAX_FRAME_BYTES
): Buffer {
  const body = Buffer.from(JSON.stringify(request), 'utf8')
  if (body.byteLength === 0 || body.byteLength > maxFrameBytes) {
    throw new TuffHelperError(
      'HELPER_INVALID_FRAME',
      `RPC frame size ${body.byteLength} out of bounds (1..=${maxFrameBytes})`
    )
  }
  const frame = Buffer.allocUnsafe(4 + body.byteLength)
  frame.writeUInt32BE(body.byteLength, 0)
  body.copy(frame, 4)
  return frame
}

/** Streaming decoder for 4-byte big-endian length-prefixed JSON RPC frames. */
export class RpcFrameDecoder {
  private readonly maxFrameBytes: number
  private buffer: Buffer = Buffer.alloc(0)

  constructor(maxFrameBytes = TUFF_HELPER_DEFAULT_MAX_FRAME_BYTES) {
    this.maxFrameBytes = maxFrameBytes
  }

  reset(): void {
    this.buffer = Buffer.alloc(0)
  }

  push(chunk: Buffer): RpcResponseEnvelope[] {
    if (chunk.byteLength === 0) return []
    this.buffer = this.buffer.byteLength === 0 ? chunk : Buffer.concat([this.buffer, chunk])

    const frames: RpcResponseEnvelope[] = []
    let offset = 0

    while (this.buffer.byteLength - offset >= 4) {
      const length = this.buffer.readUInt32BE(offset)
      if (length === 0 || length > this.maxFrameBytes) {
        this.reset()
        throw new TuffHelperError(
          'HELPER_INVALID_FRAME',
          `Incoming RPC frame length ${length} exceeds bounds (1..=${this.maxFrameBytes})`
        )
      }
      if (this.buffer.byteLength - offset < 4 + length) {
        break
      }
      const slice = this.buffer.subarray(offset + 4, offset + 4 + length)
      offset += 4 + length

      let parsed: unknown
      try {
        parsed = JSON.parse(slice.toString('utf8'))
      } catch (error) {
        this.reset()
        throw new TuffHelperError('HELPER_PROTOCOL_ERROR', 'Malformed JSON in RPC response frame', {
          cause: error
        })
      }

      if (!isRpcResponseEnvelope(parsed)) {
        this.reset()
        throw new TuffHelperError('HELPER_PROTOCOL_ERROR', 'Invalid RPC response envelope shape')
      }
      frames.push(parsed)
    }

    if (offset > 0) {
      this.buffer =
        offset === this.buffer.byteLength ? Buffer.alloc(0) : this.buffer.subarray(offset)
    }
    return frames
  }
}

function isRpcResponseEnvelope(value: unknown): value is RpcResponseEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'number' || !Number.isSafeInteger(record.id) || record.id < 0) {
    return false
  }
  if (typeof record.ok !== 'boolean') return false
  if (record.error !== undefined) {
    if (!record.error || typeof record.error !== 'object' || Array.isArray(record.error)) {
      return false
    }
    const err = record.error as Record<string, unknown>
    if (typeof err.code !== 'string' || typeof err.message !== 'string') return false
  }
  return true
}

/** Validates the single-line JSON readiness banner emitted by `tuff-helper search-daemon`. */
export function parseDaemonReadyLine(line: string): DaemonReadyBanner | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  if (
    record.ready !== true ||
    typeof record.pid !== 'number' ||
    !Number.isSafeInteger(record.pid) ||
    record.pid <= 0 ||
    typeof record.socket !== 'string' ||
    record.socket.length === 0 ||
    record.protocolVersion !== TUFF_HELPER_PROTOCOL_VERSION ||
    typeof record.backend !== 'string'
  ) {
    return null
  }
  return {
    ready: true,
    pid: record.pid,
    socket: record.socket,
    protocolVersion: record.protocolVersion,
    backend: record.backend
  }
}
