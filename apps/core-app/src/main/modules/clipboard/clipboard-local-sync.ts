import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { classifyClipboardContent } from '@talex-touch/utils/clipboard'
import { hasConcealedOrTransientClipboardFormat } from './clipboard-capture-freshness'
import type { IClipboardItem } from './clipboard-history-persistence'

export const CLIPBOARD_LOCAL_SYNC_SCHEMA_VERSION = 1
const MAX_SINGLE_ITEM_BYTES = 256 * 1024
const DEFAULT_MAX_ITEMS_PER_CHUNK = 100
const DEFAULT_MAX_SNAPSHOT_BYTES = 5 * 1024 * 1024
const MAX_IMPORT_ITEMS = 5_000

const SENSITIVE_TAGS = new Set([
  'password',
  'api_key',
  'private_key',
  'jwt',
  'token',
  'connection_string',
  'verification_code'
])

/** Password managers and credential vaults whose copies must NEVER leave the local machine. */
export const BUILTIN_EXCLUDED_SYNC_APPS: readonly string[] = Object.freeze([
  'com.agilebits.onepassword',
  'com.agilebits.onepassword7',
  'com.1password.1password',
  '1password',
  'com.bitwarden.desktop',
  'bitwarden',
  'org.keepassxc.keepassxc',
  'keepassxc',
  'com.apple.keychainaccess',
  'keychain access',
  'com.apple.passwords',
  'passwords',
  'com.lastpass.lastpassmacdesktop',
  'lastpass',
  'com.dashlane.dashlanephonefinal',
  'dashlane',
  'in.sinew.enpass-desktop',
  'enpass'
])

export type ClipboardSyncSkipReason =
  | 'non-text-item'
  | 'empty-content'
  | 'oversized-content'
  | 'retention-protected'
  | 'ephemeral-retention'
  | 'concealed-format'
  | 'excluded-app'
  | 'classified-secret'
  | 'verification-code'

export interface ClipboardLocalSyncConfig {
  /** Strictly opt-in: defaults to `false` until user chooses a local/iCloud Drive folder. */
  enabled: boolean
  syncFolderPath: string | null
  deviceId: string
  excludedApps?: readonly string[]
  customKeyPrefixes?: readonly string[]
  maxItemsPerChunk?: number
  maxSnapshotBytes?: number
}

export interface PortableClipboardMeta {
  note?: string
  tags?: string[]
  color?: string
  sourceDisplayName?: string
  sourceBundleId?: string
}

export interface PortableClipboardEntry {
  syncId: string
  type: 'text'
  content: string
  timestamp: number
  isFavorite: boolean
  sourceApp: string | null
  deviceId: string
  meta?: PortableClipboardMeta
}

export interface ClipboardSyncChunkFile {
  schemaVersion: number
  kind: 'tuff-clipboard-sync-chunk'
  deviceId: string
  partition: string
  updatedAt: number
  checksum: string
  items: PortableClipboardEntry[]
}

export interface ClipboardSyncManifestFile {
  schemaVersion: number
  kind: 'tuff-clipboard-sync-manifest'
  updatedAt: number
  chunks: Record<
    string,
    {
      deviceId: string
      partition: string
      itemCount: number
      checksum: string
      updatedAt: number
    }
  >
}

export interface ClipboardExportBundle {
  schemaVersion: number
  kind: 'tuff-clipboard-export'
  exportedAt: number
  deviceId: string
  itemCount: number
  skippedCount: number
  skippedReasons: Partial<Record<ClipboardSyncSkipReason, number>>
  items: PortableClipboardEntry[]
}

export interface ClipboardImportResult {
  ok: boolean
  importedItems: PortableClipboardEntry[]
  duplicateCount: number
  skippedCount: number
  errors: string[]
}

export interface ClipboardSyncPushResult {
  status: 'disabled' | 'synced' | 'error'
  writtenChunks: string[]
  syncedCount: number
  skippedCount: number
  skippedReasons: Partial<Record<ClipboardSyncSkipReason, number>>
  error?: string
}

export interface ClipboardSyncPullResult {
  status: 'disabled' | 'synced' | 'error'
  newItems: PortableClipboardEntry[]
  duplicateCount: number
  skippedCount: number
  scannedChunks: number
  error?: string
}

export const DEFAULT_CLIPBOARD_LOCAL_SYNC_CONFIG: Readonly<ClipboardLocalSyncConfig> =
  Object.freeze({
    enabled: false,
    syncFolderPath: null,
    deviceId: 'local-device',
    excludedApps: Object.freeze([]),
    customKeyPrefixes: Object.freeze([]),
    maxItemsPerChunk: DEFAULT_MAX_ITEMS_PER_CHUNK,
    maxSnapshotBytes: DEFAULT_MAX_SNAPSHOT_BYTES
  })

/**
 * Returns the conventional macOS iCloud Drive subfolder path for opt-in local clipboard sync.
 * Pure path computation — never creates directories or probes the filesystem.
 */
export function resolveDefaultICloudClipboardSyncDir(homeDir = os.homedir()): string {
  return path.join(
    homeDir,
    'Library',
    'Mobile Documents',
    'com~apple~CloudDocs',
    'Tuff',
    'clipboard-sync'
  )
}

export function sanitizeDeviceId(raw: string | null | undefined): string {
  const cleaned = (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return cleaned || 'local-device'
}

export function computeClipboardSyncId(content: string): string {
  return crypto.createHash('sha256').update(`text\0${content}`, 'utf8').digest('hex').slice(0, 32)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseItemMeta(item: IClipboardItem): Record<string, unknown> {
  if (isRecord(item.meta)) return item.meta
  if (typeof item.metadata === 'string' && item.metadata.trim()) {
    try {
      const parsed = JSON.parse(item.metadata) as unknown
      if (isRecord(parsed)) return parsed
    } catch {
      // ignore malformed metadata
    }
  }
  return {}
}

function extractFormatsFromMeta(meta: Record<string, unknown>): string[] {
  const raw = meta.formats
  if (!Array.isArray(raw)) return []
  return raw.filter((value): value is string => typeof value === 'string')
}

function isExcludedApp(
  item: IClipboardItem,
  meta: Record<string, unknown>,
  extraExcludedApps: readonly string[]
): boolean {
  const candidates: string[] = []
  if (typeof item.sourceApp === 'string' && item.sourceApp.trim()) {
    candidates.push(item.sourceApp.trim().toLowerCase())
  }
  const metaKeys = [
    'source_bundleId',
    'sourceBundleId',
    'source_displayName',
    'sourceDisplayName'
  ] as const
  for (const key of metaKeys) {
    const value = meta[key]
    if (typeof value === 'string' && value.trim()) {
      candidates.push(value.trim().toLowerCase())
    }
  }
  if (isRecord(meta.source)) {
    if (typeof meta.source.bundleId === 'string' && meta.source.bundleId.trim()) {
      candidates.push(meta.source.bundleId.trim().toLowerCase())
    }
    if (typeof meta.source.displayName === 'string' && meta.source.displayName.trim()) {
      candidates.push(meta.source.displayName.trim().toLowerCase())
    }
  }
  if (candidates.length === 0) return false

  const blocked = [...BUILTIN_EXCLUDED_SYNC_APPS, ...extraExcludedApps]
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)

  return candidates.some((candidate) =>
    blocked.some((rule) => candidate === rule || candidate.startsWith(`${rule}.`))
  )
}

export function evaluateClipboardItemSyncEligibility(
  item: IClipboardItem,
  options?: {
    excludedApps?: readonly string[]
    customKeyPrefixes?: readonly string[]
  }
): { eligible: true } | { eligible: false; reason: ClipboardSyncSkipReason } {
  if (item.type !== 'text') {
    return { eligible: false, reason: 'non-text-item' }
  }
  if (typeof item.content !== 'string' || item.content.trim().length === 0) {
    return { eligible: false, reason: 'empty-content' }
  }
  if (Buffer.byteLength(item.content, 'utf8') > MAX_SINGLE_ITEM_BYTES) {
    return { eligible: false, reason: 'oversized-content' }
  }
  if (item.retentionProtected === true) {
    return { eligible: false, reason: 'retention-protected' }
  }
  if (item.retentionExpiresAt != null) {
    return { eligible: false, reason: 'ephemeral-retention' }
  }

  const meta = parseItemMeta(item)
  const formats = extractFormatsFromMeta(meta)
  if (
    formats.length > 0 &&
    hasConcealedOrTransientClipboardFormat(formats, {
      hasFormat: () => false,
      readBuffer: () => Buffer.alloc(0)
    })
  ) {
    return { eligible: false, reason: 'concealed-format' }
  }

  if (isExcludedApp(item, meta, options?.excludedApps ?? [])) {
    return { eligible: false, reason: 'excluded-app' }
  }

  const classification = classifyClipboardContent({
    type: 'text',
    content: item.content,
    rawContent: item.rawContent ?? null,
    sourceApp: item.sourceApp ?? null,
    customKeyPrefixes: options?.customKeyPrefixes ?? []
  })

  if (classification.retentionClass === 'verification-code' || classification.verificationCode) {
    return { eligible: false, reason: 'verification-code' }
  }
  if (
    classification.retentionClass === 'secret' ||
    classification.secrets.length > 0 ||
    classification.tags.some((tag) => SENSITIVE_TAGS.has(tag))
  ) {
    return { eligible: false, reason: 'classified-secret' }
  }

  return { eligible: true }
}

function toTimestampMs(value: Date | number | string | undefined): number {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime()
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return Date.now()
}

function sanitizePortableMeta(meta: Record<string, unknown>): PortableClipboardMeta | undefined {
  const out: PortableClipboardMeta = {}
  if (typeof meta.note === 'string' && meta.note.trim()) {
    out.note = meta.note.trim().slice(0, 500)
  }
  if (Array.isArray(meta.tags)) {
    const safeTags = meta.tags
      .filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
      .map((tag) => tag.trim())
      .filter((tag) => !SENSITIVE_TAGS.has(tag.toLowerCase()))
      .slice(0, 16)
    if (safeTags.length > 0) out.tags = safeTags
  }
  if (typeof meta.color === 'string' && meta.color.trim()) {
    out.color = meta.color.trim().slice(0, 32)
  }
  const sourceDisplayName =
    (typeof meta.sourceDisplayName === 'string' && meta.sourceDisplayName.trim()) ||
    (typeof meta.source_displayName === 'string' && meta.source_displayName.trim()) ||
    (isRecord(meta.source) &&
      typeof meta.source.displayName === 'string' &&
      meta.source.displayName.trim()) ||
    ''
  if (sourceDisplayName) {
    out.sourceDisplayName = sourceDisplayName.slice(0, 128)
  }

  const sourceBundleId =
    (typeof meta.sourceBundleId === 'string' && meta.sourceBundleId.trim()) ||
    (typeof meta.source_bundleId === 'string' && meta.source_bundleId.trim()) ||
    (isRecord(meta.source) &&
      typeof meta.source.bundleId === 'string' &&
      meta.source.bundleId.trim()) ||
    ''
  if (sourceBundleId) {
    out.sourceBundleId = sourceBundleId.slice(0, 128)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function toPortableClipboardEntry(
  item: IClipboardItem,
  deviceId: string
): PortableClipboardEntry {
  const meta = parseItemMeta(item)
  const safeMeta = sanitizePortableMeta(meta)
  return {
    syncId: computeClipboardSyncId(item.content),
    type: 'text',
    content: item.content,
    timestamp: toTimestampMs(item.timestamp),
    isFavorite: item.isFavorite === true,
    sourceApp:
      typeof item.sourceApp === 'string' && item.sourceApp.trim() ? item.sourceApp.trim() : null,
    deviceId: sanitizeDeviceId(deviceId),
    ...(safeMeta ? { meta: safeMeta } : {})
  }
}

function computeItemsChecksum(items: readonly PortableClipboardEntry[]): string {
  const canonical = JSON.stringify(items)
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')
}

function partitionKeyFromTimestamp(timestamp: number): string {
  const date = new Date(timestamp)
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

function parsePortableEntry(raw: unknown): PortableClipboardEntry | null {
  if (!isRecord(raw)) return null
  if (raw.type !== 'text' || typeof raw.content !== 'string' || !raw.content.trim()) {
    return null
  }
  if (Buffer.byteLength(raw.content, 'utf8') > MAX_SINGLE_ITEM_BYTES) {
    return null
  }
  const timestamp =
    typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp) && raw.timestamp > 0
      ? Math.trunc(raw.timestamp)
      : null
  if (timestamp === null) return null

  const expectedSyncId = computeClipboardSyncId(raw.content)
  const deviceId = sanitizeDeviceId(typeof raw.deviceId === 'string' ? raw.deviceId : 'imported')
  const sourceApp =
    typeof raw.sourceApp === 'string' && raw.sourceApp.trim()
      ? raw.sourceApp.trim().slice(0, 128)
      : null
  const safeMeta = isRecord(raw.meta) ? sanitizePortableMeta(raw.meta) : undefined

  return {
    syncId: expectedSyncId,
    type: 'text',
    content: raw.content,
    timestamp,
    isFavorite: raw.isFavorite === true,
    sourceApp,
    deviceId,
    ...(safeMeta ? { meta: safeMeta } : {})
  }
}

export function mergePortableEntries(
  entries: readonly PortableClipboardEntry[]
): PortableClipboardEntry[] {
  const byId = new Map<string, PortableClipboardEntry>()
  for (const entry of entries) {
    const existing = byId.get(entry.syncId)
    if (!existing) {
      byId.set(entry.syncId, entry)
      continue
    }
    const newer = entry.timestamp >= existing.timestamp ? entry : existing
    const older = entry.timestamp >= existing.timestamp ? existing : entry
    const mergedTags = Array.from(
      new Set([...(older.meta?.tags ?? []), ...(newer.meta?.tags ?? [])])
    )
    const mergedMeta: PortableClipboardMeta = {
      ...older.meta,
      ...newer.meta,
      ...(mergedTags.length > 0 ? { tags: mergedTags } : {})
    }
    byId.set(entry.syncId, {
      ...newer,
      isFavorite: existing.isFavorite || entry.isFavorite,
      ...(Object.keys(mergedMeta).length > 0 ? { meta: mergedMeta } : {})
    })
  }
  return Array.from(byId.values()).sort((a, b) => {
    if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp
    return a.syncId.localeCompare(b.syncId)
  })
}

export function exportClipboardHistoryToBundle(
  items: readonly IClipboardItem[],
  options?: {
    deviceId?: string
    excludedApps?: readonly string[]
    customKeyPrefixes?: readonly string[]
    now?: () => number
  }
): ClipboardExportBundle {
  const deviceId = sanitizeDeviceId(options?.deviceId)
  const skippedReasons: Partial<Record<ClipboardSyncSkipReason, number>> = {}
  const eligibleEntries: PortableClipboardEntry[] = []
  let skippedCount = 0

  for (const item of items) {
    const verdict = evaluateClipboardItemSyncEligibility(item, {
      excludedApps: options?.excludedApps,
      customKeyPrefixes: options?.customKeyPrefixes
    })
    if (!verdict.eligible) {
      skippedCount += 1
      skippedReasons[verdict.reason] = (skippedReasons[verdict.reason] ?? 0) + 1
      continue
    }
    eligibleEntries.push(toPortableClipboardEntry(item, deviceId))
  }

  const merged = mergePortableEntries(eligibleEntries)
  return {
    schemaVersion: CLIPBOARD_LOCAL_SYNC_SCHEMA_VERSION,
    kind: 'tuff-clipboard-export',
    exportedAt: options?.now?.() ?? Date.now(),
    deviceId,
    itemCount: merged.length,
    skippedCount,
    skippedReasons,
    items: merged
  }
}

export function exportClipboardHistoryToJson(
  items: readonly IClipboardItem[],
  options?: {
    deviceId?: string
    excludedApps?: readonly string[]
    customKeyPrefixes?: readonly string[]
    now?: () => number
  }
): string {
  const bundle = exportClipboardHistoryToBundle(items, options)
  return `${JSON.stringify(bundle, null, 2)}\n`
}

export function importClipboardHistoryFromJson(
  rawJson: string,
  existingItems: readonly IClipboardItem[] = [],
  options?: {
    maxBytes?: number
    excludedApps?: readonly string[]
    customKeyPrefixes?: readonly string[]
  }
): ClipboardImportResult {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_SNAPSHOT_BYTES
  if (typeof rawJson !== 'string' || Buffer.byteLength(rawJson, 'utf8') > maxBytes) {
    return {
      ok: false,
      importedItems: [],
      duplicateCount: 0,
      skippedCount: 0,
      errors: ['Clipboard import payload exceeds size limit or is invalid.']
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson) as unknown
  } catch {
    return {
      ok: false,
      importedItems: [],
      duplicateCount: 0,
      skippedCount: 0,
      errors: ['Malformed JSON payload.']
    }
  }

  if (
    !isRecord(parsed) ||
    parsed.schemaVersion !== CLIPBOARD_LOCAL_SYNC_SCHEMA_VERSION ||
    (parsed.kind !== 'tuff-clipboard-export' && parsed.kind !== 'tuff-clipboard-sync-chunk') ||
    !Array.isArray(parsed.items)
  ) {
    return {
      ok: false,
      importedItems: [],
      duplicateCount: 0,
      skippedCount: 0,
      errors: ['Unsupported clipboard export schema or version.']
    }
  }

  if (parsed.items.length > MAX_IMPORT_ITEMS) {
    return {
      ok: false,
      importedItems: [],
      duplicateCount: 0,
      skippedCount: 0,
      errors: [`Clipboard import exceeds maximum item limit (${MAX_IMPORT_ITEMS}).`]
    }
  }

  const existingIds = new Set(
    existingItems
      .filter((item) => item.type === 'text' && typeof item.content === 'string')
      .map((item) => computeClipboardSyncId(item.content))
  )

  const imported: PortableClipboardEntry[] = []
  const seenImported = new Set<string>()
  let duplicateCount = 0
  let skippedCount = 0

  for (const candidate of parsed.items) {
    const entry = parsePortableEntry(candidate)
    if (!entry) {
      skippedCount += 1
      continue
    }

    const rawMeta = isRecord(candidate) && isRecord(candidate.meta) ? candidate.meta : undefined
    const checkMeta: Record<string, unknown> | undefined =
      entry.meta || rawMeta
        ? {
            ...(rawMeta ?? {}),
            ...(entry.meta ?? {})
          }
        : undefined
    const privacyCheck = evaluateClipboardItemSyncEligibility(
      {
        type: 'text',
        content: entry.content,
        sourceApp: entry.sourceApp,
        isFavorite: entry.isFavorite,
        timestamp: new Date(entry.timestamp),
        ...(checkMeta ? { meta: checkMeta } : {})
      },
      {
        excludedApps: options?.excludedApps,
        customKeyPrefixes: options?.customKeyPrefixes
      }
    )
    if (!privacyCheck.eligible) {
      skippedCount += 1
      continue
    }

    if (existingIds.has(entry.syncId) || seenImported.has(entry.syncId)) {
      duplicateCount += 1
      continue
    }

    seenImported.add(entry.syncId)
    imported.push(entry)
  }

  return {
    ok: true,
    importedItems: mergePortableEntries(imported),
    duplicateCount,
    skippedCount,
    errors: []
  }
}

function assertContainedTarget(rootRealPath: string, candidatePath: string): string {
  const resolved = path.resolve(candidatePath)
  const rel = path.relative(rootRealPath, resolved)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Sync path escapes configured sync folder.')
  }
  if (fs.existsSync(resolved)) {
    const stat = fs.lstatSync(resolved)
    if (stat.isSymbolicLink()) {
      throw new Error('Symlinks are not permitted inside clipboard sync folder.')
    }
  }
  return resolved
}

function writeFileAtomic(targetPath: string, content: string): void {
  const tempPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
  fs.writeFileSync(tempPath, content, 'utf8')
  fs.renameSync(tempPath, targetPath)
}

/**
 * Opt-in local folder / iCloud Drive clipboard history sync coordinator.
 *
 * Strictly disabled until `config.enabled === true` and `config.syncFolderPath` is configured.
 * Writes deterministic monthly per-device chunk files so multiple devices syncing through iCloud
 * Drive, Syncthing, or any shared folder never overwrite each other's files.
 */
export class ClipboardLocalSyncService {
  private config: ClipboardLocalSyncConfig
  private readonly now: () => number

  constructor(config: Partial<ClipboardLocalSyncConfig> = {}, options?: { now?: () => number }) {
    this.now = options?.now ?? (() => Date.now())
    this.config = this.normalizeConfig(config)
  }

  public getConfig(): Readonly<ClipboardLocalSyncConfig> {
    return { ...this.config }
  }

  public updateConfig(
    patch: Partial<ClipboardLocalSyncConfig>
  ): Readonly<ClipboardLocalSyncConfig> {
    this.config = this.normalizeConfig({ ...this.config, ...patch })
    return this.getConfig()
  }

  public isActive(): boolean {
    return this.config.enabled === true && Boolean(this.config.syncFolderPath)
  }

  public pushSnapshot(items: readonly IClipboardItem[]): ClipboardSyncPushResult {
    if (!this.isActive() || !this.config.syncFolderPath) {
      return {
        status: 'disabled',
        writtenChunks: [],
        syncedCount: 0,
        skippedCount: 0,
        skippedReasons: {}
      }
    }

    try {
      const rootDir = path.resolve(this.config.syncFolderPath)
      fs.mkdirSync(rootDir, { recursive: true })
      const rootRealPath = fs.realpathSync(rootDir)
      const chunksDir = assertContainedTarget(rootRealPath, path.join(rootRealPath, 'chunks'))
      fs.mkdirSync(chunksDir, { recursive: true })

      const bundle = exportClipboardHistoryToBundle(items, {
        deviceId: this.config.deviceId,
        excludedApps: this.config.excludedApps,
        customKeyPrefixes: this.config.customKeyPrefixes,
        now: this.now
      })

      const maxPerChunk = this.config.maxItemsPerChunk ?? DEFAULT_MAX_ITEMS_PER_CHUNK
      const byPartition = new Map<string, PortableClipboardEntry[]>()
      for (const entry of bundle.items) {
        const partition = partitionKeyFromTimestamp(entry.timestamp)
        const bucket = byPartition.get(partition) ?? []
        if (bucket.length < maxPerChunk) {
          bucket.push(entry)
          byPartition.set(partition, bucket)
        }
      }

      const manifestPath = assertContainedTarget(
        rootRealPath,
        path.join(rootRealPath, 'manifest.json')
      )
      const manifest = this.readManifest(manifestPath)
      const writtenChunks: string[] = []
      const updatedAt = this.now()

      for (const [partition, partitionItems] of byPartition) {
        const chunkFileName = `${this.config.deviceId}-${partition}.chunk.json`
        const chunkPath = assertContainedTarget(rootRealPath, path.join(chunksDir, chunkFileName))
        const checksum = computeItemsChecksum(partitionItems)

        const previous = manifest.chunks[chunkFileName]
        if (previous && previous.checksum === checksum && fs.existsSync(chunkPath)) {
          continue
        }

        const chunkPayload: ClipboardSyncChunkFile = {
          schemaVersion: CLIPBOARD_LOCAL_SYNC_SCHEMA_VERSION,
          kind: 'tuff-clipboard-sync-chunk',
          deviceId: this.config.deviceId,
          partition,
          updatedAt,
          checksum,
          items: partitionItems
        }

        writeFileAtomic(chunkPath, `${JSON.stringify(chunkPayload, null, 2)}\n`)
        writtenChunks.push(chunkFileName)
        manifest.chunks[chunkFileName] = {
          deviceId: this.config.deviceId,
          partition,
          itemCount: partitionItems.length,
          checksum,
          updatedAt
        }
      }

      manifest.updatedAt = updatedAt
      writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

      return {
        status: 'synced',
        writtenChunks,
        syncedCount: bundle.itemCount,
        skippedCount: bundle.skippedCount,
        skippedReasons: bundle.skippedReasons
      }
    } catch (error) {
      return {
        status: 'error',
        writtenChunks: [],
        syncedCount: 0,
        skippedCount: 0,
        skippedReasons: {},
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  public pullRemoteChunks(existingItems: readonly IClipboardItem[] = []): ClipboardSyncPullResult {
    if (!this.isActive() || !this.config.syncFolderPath) {
      return {
        status: 'disabled',
        newItems: [],
        duplicateCount: 0,
        skippedCount: 0,
        scannedChunks: 0
      }
    }

    try {
      const rootDir = path.resolve(this.config.syncFolderPath)
      if (!fs.existsSync(rootDir)) {
        return {
          status: 'synced',
          newItems: [],
          duplicateCount: 0,
          skippedCount: 0,
          scannedChunks: 0
        }
      }

      const rootRealPath = fs.realpathSync(rootDir)
      const chunksDir = assertContainedTarget(rootRealPath, path.join(rootRealPath, 'chunks'))
      if (!fs.existsSync(chunksDir)) {
        return {
          status: 'synced',
          newItems: [],
          duplicateCount: 0,
          skippedCount: 0,
          scannedChunks: 0
        }
      }

      const maxBytes = this.config.maxSnapshotBytes ?? DEFAULT_MAX_SNAPSHOT_BYTES
      const entries = fs
        .readdirSync(chunksDir)
        .filter((name) => /^[a-z0-9-]+-\d{4}-\d{2}\.chunk\.json$/.test(name))
      const collected: PortableClipboardEntry[] = []
      let duplicateCount = 0
      let skippedCount = 0
      let scannedChunks = 0

      for (const fileName of entries.sort()) {
        const chunkPath = assertContainedTarget(rootRealPath, path.join(chunksDir, fileName))
        const stat = fs.lstatSync(chunkPath)
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) {
          skippedCount += 1
          continue
        }
        scannedChunks += 1
        const raw = fs.readFileSync(chunkPath, 'utf8')
        const imported = importClipboardHistoryFromJson(raw, existingItems, {
          maxBytes,
          excludedApps: this.config.excludedApps,
          customKeyPrefixes: this.config.customKeyPrefixes
        })
        if (!imported.ok) {
          skippedCount += 1
          continue
        }
        duplicateCount += imported.duplicateCount
        skippedCount += imported.skippedCount
        collected.push(...imported.importedItems)
      }

      return {
        status: 'synced',
        newItems: mergePortableEntries(collected),
        duplicateCount,
        skippedCount,
        scannedChunks
      }
    } catch (error) {
      return {
        status: 'error',
        newItems: [],
        duplicateCount: 0,
        skippedCount: 0,
        scannedChunks: 0,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  public exportToFile(filePath: string, items: readonly IClipboardItem[]): ClipboardExportBundle {
    const resolved = path.resolve(filePath)
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    const bundle = exportClipboardHistoryToBundle(items, {
      deviceId: this.config.deviceId,
      excludedApps: this.config.excludedApps,
      customKeyPrefixes: this.config.customKeyPrefixes,
      now: this.now
    })
    writeFileAtomic(resolved, `${JSON.stringify(bundle, null, 2)}\n`)
    return bundle
  }

  public importFromFile(
    filePath: string,
    existingItems: readonly IClipboardItem[] = []
  ): ClipboardImportResult {
    const resolved = path.resolve(filePath)
    const maxBytes = this.config.maxSnapshotBytes ?? DEFAULT_MAX_SNAPSHOT_BYTES
    try {
      const stat = fs.lstatSync(resolved)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) {
        return {
          ok: false,
          importedItems: [],
          duplicateCount: 0,
          skippedCount: 0,
          errors: ['Import file is missing, symlinked, or exceeds maximum size.']
        }
      }
      const raw = fs.readFileSync(resolved, 'utf8')
      return importClipboardHistoryFromJson(raw, existingItems, {
        maxBytes,
        excludedApps: this.config.excludedApps,
        customKeyPrefixes: this.config.customKeyPrefixes
      })
    } catch (error) {
      return {
        ok: false,
        importedItems: [],
        duplicateCount: 0,
        skippedCount: 0,
        errors: [error instanceof Error ? error.message : String(error)]
      }
    }
  }

  private readManifest(manifestPath: string): ClipboardSyncManifestFile {
    const fallback: ClipboardSyncManifestFile = {
      schemaVersion: CLIPBOARD_LOCAL_SYNC_SCHEMA_VERSION,
      kind: 'tuff-clipboard-sync-manifest',
      updatedAt: this.now(),
      chunks: {}
    }
    try {
      if (!fs.existsSync(manifestPath)) return fallback
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as unknown
      if (
        !isRecord(raw) ||
        raw.schemaVersion !== CLIPBOARD_LOCAL_SYNC_SCHEMA_VERSION ||
        !isRecord(raw.chunks)
      ) {
        return fallback
      }
      return {
        schemaVersion: CLIPBOARD_LOCAL_SYNC_SCHEMA_VERSION,
        kind: 'tuff-clipboard-sync-manifest',
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : this.now(),
        chunks: raw.chunks as ClipboardSyncManifestFile['chunks']
      }
    } catch {
      return fallback
    }
  }

  private normalizeConfig(raw: Partial<ClipboardLocalSyncConfig>): ClipboardLocalSyncConfig {
    const folder =
      typeof raw.syncFolderPath === 'string' && raw.syncFolderPath.trim()
        ? path.resolve(raw.syncFolderPath.trim())
        : null
    const maxItemsPerChunk =
      typeof raw.maxItemsPerChunk === 'number' && Number.isFinite(raw.maxItemsPerChunk)
        ? Math.max(10, Math.min(500, Math.trunc(raw.maxItemsPerChunk)))
        : DEFAULT_MAX_ITEMS_PER_CHUNK
    const maxSnapshotBytes =
      typeof raw.maxSnapshotBytes === 'number' && Number.isFinite(raw.maxSnapshotBytes)
        ? Math.max(64 * 1024, Math.min(20 * 1024 * 1024, Math.trunc(raw.maxSnapshotBytes)))
        : DEFAULT_MAX_SNAPSHOT_BYTES

    return {
      enabled: raw.enabled === true && folder !== null,
      syncFolderPath: folder,
      deviceId: sanitizeDeviceId(raw.deviceId),
      excludedApps: Array.isArray(raw.excludedApps)
        ? raw.excludedApps.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        : [],
      customKeyPrefixes: Array.isArray(raw.customKeyPrefixes)
        ? raw.customKeyPrefixes.filter(
            (v): v is string => typeof v === 'string' && v.trim().length > 0
          )
        : [],
      maxItemsPerChunk,
      maxSnapshotBytes
    }
  }
}
