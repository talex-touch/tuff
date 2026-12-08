import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import { resolveLocalFilePath } from '@talex-touch/utils/network'

const APP_ICON_EXISTS_CACHE_LIMIT = 1_024
const APP_ICON_EXISTS_POSITIVE_TTL_MS = 60_000
const APP_ICON_EXISTS_NEGATIVE_TTL_MS = 15_000

interface AppIconExistenceEntry {
  exists: boolean
  expiresAt: number
}

const appIconExistenceCache = new Map<string, AppIconExistenceEntry>()
const appIconExistenceInFlight = new Map<string, Promise<boolean>>()

export function clearAppIconExistenceCache(): void {
  appIconExistenceCache.clear()
  appIconExistenceInFlight.clear()
}

export function readCachedLocalFileExists(filePath: string, now = Date.now()): boolean | null {
  const cached = appIconExistenceCache.get(filePath)
  if (!cached) return null
  if (cached.expiresAt <= now) {
    appIconExistenceCache.delete(filePath)
    return null
  }
  appIconExistenceCache.delete(filePath)
  appIconExistenceCache.set(filePath, cached)
  return cached.exists
}

export function writeCachedLocalFileExists(
  filePath: string,
  exists: boolean,
  now = Date.now()
): void {
  const ttlMs = exists ? APP_ICON_EXISTS_POSITIVE_TTL_MS : APP_ICON_EXISTS_NEGATIVE_TTL_MS
  appIconExistenceCache.delete(filePath)
  appIconExistenceCache.set(filePath, { exists, expiresAt: now + ttlMs })
  while (appIconExistenceCache.size > APP_ICON_EXISTS_CACHE_LIMIT) {
    const oldest = appIconExistenceCache.keys().next().value
    if (oldest === undefined) break
    appIconExistenceCache.delete(oldest)
  }
}

export function checkLocalFileExistsAsync(filePath: string): Promise<boolean> {
  const cached = readCachedLocalFileExists(filePath)
  if (cached !== null) return Promise.resolve(cached)

  const inFlight = appIconExistenceInFlight.get(filePath)
  if (inFlight) return inFlight

  const probe = fsPromises
    .access(filePath)
    .then(
      () => true,
      () => false
    )
    .then((exists) => {
      writeCachedLocalFileExists(filePath, exists)
      return exists
    })
    .finally(() => {
      if (appIconExistenceInFlight.get(filePath) === probe) {
        appIconExistenceInFlight.delete(filePath)
      }
    })

  appIconExistenceInFlight.set(filePath, probe)
  return probe
}

export function localFileExistsSyncWithCache(filePath: string): boolean {
  const cached = readCachedLocalFileExists(filePath)
  if (cached !== null) return cached
  let exists = false
  try {
    exists = fs.existsSync(filePath)
  } catch {
    exists = false
  }
  writeCachedLocalFileExists(filePath, exists)
  return exists
}

/**
 * Pure-Node async warmup of direct local app icon paths on catalog reload, avoiding any Electron
 * dependency in the in-memory app catalog service.
 */
export async function warmLocalFileExistencePaths(
  rawIconValues: Iterable<string | null | undefined>
): Promise<void> {
  const probes: Array<Promise<boolean>> = []
  for (const rawIcon of rawIconValues) {
    const trimmed = typeof rawIcon === 'string' ? rawIcon.trim() : ''
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('tfile:')) continue
    const localPath = resolveLocalFilePath(trimmed)
    if (!localPath) continue
    probes.push(checkLocalFileExistsAsync(localPath))
  }
  if (probes.length > 0) {
    await Promise.all(probes)
  }
}
