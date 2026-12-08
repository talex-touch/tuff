import type { ITuffIcon, TuffItem } from '@talex-touch/utils'
import fs from 'node:fs'
import { isHttpSource, resolveLocalFilePath, toTfileUrl } from '@talex-touch/utils/network'
import { isServableLocalFilePath } from './local-file-policy'

const IMAGE_FALLBACK_ICON = 'i-ri-image-line'
const FILE_FALLBACK_ICON = 'i-ri-file-line'
const FOLDER_FALLBACK_ICON = 'i-ri-folder-line'

const LOCAL_ASSET_EXISTS_CACHE_MAX = 4_096
const LOCAL_ASSET_EXISTS_POSITIVE_TTL_MS = 3_000
const LOCAL_ASSET_EXISTS_NEGATIVE_TTL_MS = 1_000
const DEFAULT_ASYNC_EXISTS_CONCURRENCY = 16

interface ExistsCacheEntry {
  exists: boolean
  checkedAt: number
}

const existsCache = new Map<string, ExistsCacheEntry>()
const inFlightExistsProbes = new Map<string, Promise<boolean>>()
let existsCacheGeneration = 0

export type LocalAssetFallbackKind = 'image' | 'file' | 'folder'

export interface NormalizeLocalAssetResult {
  value: string
  localPath?: string
  changed: boolean
}

export interface MissingLocalAssetResult {
  value: null
  localPath?: string
  missing: true
}

export type NormalizeRenderableSourceResult = NormalizeLocalAssetResult | MissingLocalAssetResult

function isDataUrl(value: string): boolean {
  return value.startsWith('data:')
}

function isPassThroughUrl(value: string): boolean {
  return isDataUrl(value) || isHttpSource(value) || value.startsWith('blob:')
}

function readExistsCache(filePath: string, now = Date.now()): boolean | null {
  const entry = existsCache.get(filePath)
  if (!entry) return null
  const ttl = entry.exists ? LOCAL_ASSET_EXISTS_POSITIVE_TTL_MS : LOCAL_ASSET_EXISTS_NEGATIVE_TTL_MS
  const age = now - entry.checkedAt
  if (age < 0 || age > ttl) {
    existsCache.delete(filePath)
    return null
  }
  // LRU touch
  existsCache.delete(filePath)
  existsCache.set(filePath, entry)
  return entry.exists
}

function writeExistsCache(filePath: string, exists: boolean, checkedAt = Date.now()): void {
  if (existsCache.size >= LOCAL_ASSET_EXISTS_CACHE_MAX && !existsCache.has(filePath)) {
    const oldest = existsCache.keys().next().value
    if (oldest !== undefined) {
      existsCache.delete(oldest)
    }
  }
  existsCache.delete(filePath)
  existsCache.set(filePath, { exists, checkedAt })
}

/** Prime the short-TTL existence cache (e.g. after an async or Rust-verified file probe). */
export function primeLocalAssetExistsCache(filePath: string, exists: boolean): void {
  if (!filePath) return
  writeExistsCache(filePath, exists)
}

/** Invalidate one cached path or the entire short-TTL existence cache. */
export function invalidateLocalAssetExistsCache(filePath?: string): void {
  existsCacheGeneration += 1
  if (filePath === undefined) {
    existsCache.clear()
    inFlightExistsProbes.clear()
    return
  }
  existsCache.delete(filePath)
  inFlightExistsProbes.delete(filePath)
}

function fileExists(filePath: string, bypassCache = false): boolean {
  if (!bypassCache) {
    const cached = readExistsCache(filePath)
    if (cached !== null) return cached
  }
  try {
    const exists = fs.existsSync(filePath)
    writeExistsCache(filePath, exists)
    return exists
  } catch {
    writeExistsCache(filePath, false)
    return false
  }
}

/**
 * Non-blocking existence check backed by `fs.promises.access` and the bounded short-TTL cache.
 * Never calls synchronous `fs.existsSync` on the main thread.
 */
export async function checkLocalFileExistsAsync(
  filePath: string,
  options?: { bypassCache?: boolean }
): Promise<boolean> {
  if (!filePath) return false
  if (!options?.bypassCache) {
    const cached = readExistsCache(filePath)
    if (cached !== null) return cached
    const pending = inFlightExistsProbes.get(filePath)
    if (pending) return pending
  }

  const generation = existsCacheGeneration
  const probe = fs.promises
    .access(filePath, fs.constants.F_OK)
    .then(
      () => true,
      () => false
    )
    .then((exists) => {
      if (generation === existsCacheGeneration) {
        writeExistsCache(filePath, exists)
      }
      return exists
    })
    .finally(() => {
      if (inFlightExistsProbes.get(filePath) === probe) {
        inFlightExistsProbes.delete(filePath)
      }
    })

  if (!options?.bypassCache) {
    inFlightExistsProbes.set(filePath, probe)
  }
  return probe
}

/**
 * Async batch existence probe with bounded concurrency so cached search hits never stall main.
 */
export async function filterExistingPathsAsync(
  filePaths: readonly string[],
  options?: { concurrency?: number; bypassCache?: boolean }
): Promise<Set<string>> {
  const existing = new Set<string>()
  if (filePaths.length === 0) return existing

  const uniquePaths: string[] = []
  const seen = new Set<string>()
  const bypassCache = options?.bypassCache === true

  for (const raw of filePaths) {
    if (!raw || seen.has(raw)) continue
    seen.add(raw)
    if (!bypassCache) {
      const cached = readExistsCache(raw)
      if (cached !== null) {
        if (cached) existing.add(raw)
        continue
      }
    }
    uniquePaths.push(raw)
  }

  if (uniquePaths.length === 0) return existing

  const concurrency = Math.max(
    1,
    Math.min(options?.concurrency ?? DEFAULT_ASYNC_EXISTS_CONCURRENCY, uniquePaths.length)
  )
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < uniquePaths.length) {
      const index = cursor
      cursor += 1
      const target = uniquePaths[index]
      if (await checkLocalFileExistsAsync(target, { bypassCache })) {
        existing.add(target)
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  return existing
}

/** Resolve a renderable path/URL to a checkable local filesystem path, or null for pass-through URLs. */
export function resolveCheckableLocalFilePath(source: string): string | null {
  const raw = typeof source === 'string' ? source.trim() : ''
  if (!raw || isPassThroughUrl(raw)) return null
  return resolveLocalFilePath(raw) ?? null
}

export async function normalizeResultFilePathAsync(
  filePath: string,
  options?: { bypassCache?: boolean }
): Promise<NormalizeRenderableSourceResult> {
  const raw = typeof filePath === 'string' ? filePath.trim() : ''
  if (!raw) {
    return { value: '', changed: raw !== filePath }
  }
  if (isPassThroughUrl(raw)) {
    return { value: raw, changed: raw !== filePath }
  }
  const localPath = resolveLocalFilePath(raw)
  if (!localPath) {
    return { value: raw, changed: raw !== filePath }
  }
  if (!(await checkLocalFileExistsAsync(localPath, options))) {
    return {
      value: null,
      localPath,
      missing: true
    }
  }
  const normalizedUrl = toTfileUrl(localPath)
  return {
    value: normalizedUrl,
    localPath,
    changed: normalizedUrl !== filePath
  }
}

export function fallbackIcon(kind: LocalAssetFallbackKind = 'file'): ITuffIcon {
  const value =
    kind === 'image'
      ? IMAGE_FALLBACK_ICON
      : kind === 'folder'
        ? FOLDER_FALLBACK_ICON
        : FILE_FALLBACK_ICON
  return { type: 'class', value }
}

export function normalizeRenderableSource(
  source: string,
  options?: { bypassCache?: boolean }
): NormalizeRenderableSourceResult {
  const raw = typeof source === 'string' ? source.trim() : ''
  if (!raw) {
    return { value: '', changed: raw !== source }
  }

  if (isPassThroughUrl(raw)) {
    return { value: raw, changed: raw !== source }
  }

  const localPath = resolveLocalFilePath(raw)
  if (!localPath) {
    return { value: raw, changed: raw !== source }
  }

  if (!fileExists(localPath, options?.bypassCache === true)) {
    return {
      value: null,
      localPath,
      missing: true
    }
  }

  const normalizedUrl = toTfileUrl(localPath)
  return {
    value: normalizedUrl,
    localPath,
    changed: normalizedUrl !== source
  }
}

export function normalizeResultFilePath(filePath: string): NormalizeRenderableSourceResult {
  return normalizeRenderableSource(filePath, { bypassCache: true })
}

export function normalizeRenderableIcon(
  icon: ITuffIcon | undefined,
  fallbackKind: LocalAssetFallbackKind = 'file'
): { icon?: ITuffIcon; missingLocalPath?: string; changed: boolean } {
  if (!icon?.value) {
    return { icon, changed: false }
  }

  if (icon.type !== 'url' && icon.type !== 'file') {
    return { icon, changed: false }
  }

  const normalized = normalizeRenderableSource(icon.value)
  if ('missing' in normalized) {
    return {
      icon: fallbackIcon(fallbackKind),
      missingLocalPath: normalized.localPath,
      changed: true
    }
  }

  // A local file the tfile handler would refuse never loads; the renderer then shows its
  // "image failed" placeholder. Fall back before the request exists so the row gets its glyph.
  if (normalized.localPath && !isServableLocalFilePath(normalized.localPath)) {
    return { icon: fallbackIcon(fallbackKind), changed: true }
  }

  if (!normalized.changed && icon.type === 'url') {
    return { icon, changed: false }
  }

  return {
    icon: {
      ...icon,
      type: 'url',
      value: normalized.value
    },
    changed: true
  }
}

export function normalizeRenderablePreviewImage(image: string | undefined): {
  image?: string
  missingLocalPath?: string
  changed: boolean
} {
  if (!image) {
    return { image, changed: false }
  }

  const normalized = normalizeRenderableSource(image)
  if ('missing' in normalized) {
    return {
      image: undefined,
      missingLocalPath: normalized.localPath,
      changed: true
    }
  }

  return {
    image: normalized.value,
    changed: normalized.changed
  }
}

export function normalizeTuffItemLocalAssets(
  item: TuffItem,
  options: {
    fallbackKind?: LocalAssetFallbackKind
    dropMissingFile?: boolean
  } = {}
): { item: TuffItem | null; missingPaths: string[]; changed: boolean } {
  const missingPaths: string[] = []
  let changed = false

  if (options.dropMissingFile) {
    const filePath = item.meta?.file?.path
    if (typeof filePath === 'string' && filePath.trim()) {
      const normalizedPath = normalizeResultFilePath(filePath)
      if ('missing' in normalizedPath) {
        return {
          item: null,
          missingPaths: [normalizedPath.localPath ?? filePath],
          changed: true
        }
      }
    }
  }

  const nextItem: TuffItem = { ...item, render: { ...item.render } }
  const fallbackKind =
    options.fallbackKind ??
    (item.kind === 'folder' ? 'folder' : item.kind === 'image' ? 'image' : 'file')

  if (item.render.basic) {
    const normalizedIcon = normalizeRenderableIcon(item.render.basic.icon, fallbackKind)
    if (normalizedIcon.missingLocalPath) {
      missingPaths.push(normalizedIcon.missingLocalPath)
    }
    if (normalizedIcon.changed) {
      changed = true
      nextItem.render.basic = {
        ...item.render.basic,
        icon: normalizedIcon.icon
      }
    }
  }

  if (item.render.preview?.image) {
    const normalizedPreview = normalizeRenderablePreviewImage(item.render.preview.image)
    if (normalizedPreview.missingLocalPath) {
      missingPaths.push(normalizedPreview.missingLocalPath)
    }
    if (normalizedPreview.changed) {
      changed = true
      nextItem.render.preview = {
        ...item.render.preview,
        image: normalizedPreview.image
      }
    }
  }

  return {
    item: changed ? nextItem : item,
    missingPaths,
    changed
  }
}
