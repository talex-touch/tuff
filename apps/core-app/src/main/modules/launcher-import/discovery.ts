import type {
  ImportDegradedReason,
  ImportWarning,
  LauncherSourceCandidate,
  LauncherSourceId,
  VirtualInputFile
} from '@talex-touch/utils/launcher-import'
import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import {
  DEFAULT_MAX_IMPORT_FILE_BYTES,
  LAUNCHER_SOURCE_IDS
} from '@talex-touch/utils/launcher-import'

export const DEFAULT_MAX_SCAN_DEPTH = 8
export const DEFAULT_MAX_SCAN_FILES = 1_000

const SKIPPED_DIRECTORY_NAMES = new Set([
  '.git',
  'node_modules',
  'cache',
  'cacheddata',
  'code cache',
  'gpucache',
  'dawngpucache',
  'crashpad',
  'logs',
  'indexeddb',
  'local storage',
  'session storage',
  'blob_storage',
  'service worker',
  'webstorage'
])

const RELEVANT_EXTENSIONS_BY_SOURCE: Record<LauncherSourceId, readonly string[]> = {
  alfred: ['.json', '.plist'],
  raycast: [
    '.rayconfig',
    '.json',
    '.sh',
    '.bash',
    '.zsh',
    '.py',
    '.js',
    '.mjs',
    '.ts',
    '.rb',
    '.applescript',
    '.swift'
  ],
  utools: ['.json', '.js', '.cjs', '.mjs', '.html', '.node'],
  rubick: ['.json', '.js', '.cjs', '.mjs', '.html', '.node'],
  hapigo: ['.json', '.plist', '.db', '.sqlite', '.sqlite3', '.realm', '.hapigodb', '.enc', '.vault']
}

const BINARY_EXTENSIONS = new Set([
  '.rayconfig',
  '.plist',
  '.db',
  '.sqlite',
  '.sqlite3',
  '.realm',
  '.hapigodb',
  '.enc',
  '.vault',
  '.node'
])

export interface HostPathEnv {
  platform?: NodeJS.Platform
  homeDir?: string
  env?: NodeJS.ProcessEnv
}

export interface BoundedReadOptions {
  maxFileSizeBytes?: number
  maxDepth?: number
  maxFiles?: number
}

export interface BoundedReadResult {
  canonicalRoot: string | null
  files: VirtualInputFile[]
  scannedFileCount: number
  degradedReasons: ImportDegradedReason[]
  warnings: ImportWarning[]
}

export function resolveDefaultLauncherPaths(
  sourceId: LauncherSourceId,
  hostEnv: HostPathEnv = {}
): { paths: string[]; platformSupported: boolean } {
  const platform = hostEnv.platform ?? process.platform
  const home = hostEnv.homeDir ?? os.homedir()
  const env = hostEnv.env ?? process.env
  const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming')
  const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(home, '.config')

  switch (sourceId) {
    case 'alfred':
      if (platform !== 'darwin') {
        return { paths: [], platformSupported: false }
      }
      return {
        platformSupported: true,
        paths: [
          path.join(home, 'Library', 'Application Support', 'Alfred', 'Alfred.alfredpreferences'),
          path.join(home, 'Library', 'Application Support', 'Alfred 3', 'Alfred.alfredpreferences')
        ]
      }

    case 'raycast':
      if (platform === 'darwin') {
        return {
          platformSupported: true,
          paths: [
            path.join(home, 'Library', 'Application Support', 'com.raycast.macos'),
            path.join(home, 'Documents', 'Raycast')
          ]
        }
      }
      if (platform === 'win32') {
        return {
          platformSupported: true,
          paths: [path.join(appData, 'Raycast'), path.join(localAppData, 'Raycast')]
        }
      }
      return { paths: [], platformSupported: false }

    case 'utools':
      if (platform === 'darwin') {
        return {
          platformSupported: true,
          paths: [
            path.join(home, 'Library', 'Application Support', 'uTools', 'plugins'),
            path.join(home, 'Library', 'Application Support', 'uTools')
          ]
        }
      }
      if (platform === 'win32') {
        return {
          platformSupported: true,
          paths: [path.join(appData, 'uTools', 'plugins'), path.join(appData, 'uTools')]
        }
      }
      return {
        platformSupported: true,
        paths: [path.join(xdgConfig, 'uTools', 'plugins'), path.join(xdgConfig, 'uTools')]
      }

    case 'rubick':
      if (platform === 'darwin') {
        return {
          platformSupported: true,
          paths: [
            path.join(home, 'Library', 'Application Support', 'rubick', 'rubick-plugins'),
            path.join(home, 'Library', 'Application Support', 'rubick')
          ]
        }
      }
      if (platform === 'win32') {
        return {
          platformSupported: true,
          paths: [path.join(appData, 'rubick', 'rubick-plugins'), path.join(appData, 'rubick')]
        }
      }
      return {
        platformSupported: true,
        paths: [path.join(xdgConfig, 'rubick', 'rubick-plugins'), path.join(xdgConfig, 'rubick')]
      }

    case 'hapigo':
      if (platform !== 'darwin') {
        return { paths: [], platformSupported: false }
      }
      return {
        platformSupported: true,
        paths: [
          path.join(home, 'Library', 'Application Support', 'HapiGo'),
          path.join(
            home,
            'Library',
            'Containers',
            'com.hapigo.HapiGo',
            'Data',
            'Library',
            'Application Support',
            'HapiGo'
          ),
          path.join(home, 'Library', 'Preferences', 'com.hapigo.HapiGo.plist')
        ]
      }
  }
}

export function isPathWithinRoot(canonicalRoot: string, candidateRealPath: string): boolean {
  const rel = path.relative(canonicalRoot, candidateRealPath)
  if (rel === '') return true
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false
  return true
}

function isRelevantFileForSource(sourceId: LauncherSourceId, fileName: string): boolean {
  const lower = fileName.toLowerCase()
  const allowed = RELEVANT_EXTENSIONS_BY_SOURCE[sourceId]
  return allowed.some((ext) => lower.endsWith(ext))
}

/**
 * Opens a file strictly read-only without following symlinks (`O_NOFOLLOW`), enforces
 * `maxFileSizeBytes` both before and during reading, and returns a bounded `VirtualInputFile`.
 */
async function readSingleBoundedFile(
  filePath: string,
  relativePath: string,
  canonicalRoot: string,
  maxFileSizeBytes: number,
  degradedReasons: Set<ImportDegradedReason>,
  warnings: ImportWarning[]
): Promise<VirtualInputFile | null> {
  // Check lstat before open so symlinks are caught consistently across all platforms
  let entryLstat: Awaited<ReturnType<typeof fs.lstat>>
  try {
    entryLstat = await fs.lstat(filePath)
  } catch {
    degradedReasons.add('path-not-readable')
    warnings.push({
      code: 'path-not-readable',
      message: 'Failed to inspect source file metadata',
      sourcePath: relativePath
    })
    return null
  }

  if (entryLstat.isSymbolicLink()) {
    degradedReasons.add('symlink-escape-rejected')
    warnings.push({
      code: 'symlink-escape-rejected',
      message: 'Rejected symbolic link inside import source root',
      sourcePath: relativePath
    })
    return null
  }

  if (!entryLstat.isFile()) {
    return null
  }

  // Canonical containment check against root
  let realFilePath: string
  try {
    realFilePath = await fs.realpath(filePath)
  } catch {
    degradedReasons.add('symlink-escape-rejected')
    warnings.push({
      code: 'symlink-escape-rejected',
      message: 'Failed to resolve canonical path for source file',
      sourcePath: relativePath
    })
    return null
  }

  if (!isPathWithinRoot(canonicalRoot, realFilePath)) {
    degradedReasons.add('symlink-escape-rejected')
    warnings.push({
      code: 'symlink-escape-rejected',
      message: 'Rejected file resolving outside import source root',
      sourcePath: relativePath
    })
    return null
  }

  if (entryLstat.size > maxFileSizeBytes) {
    degradedReasons.add('file-size-limit-exceeded')
    warnings.push({
      code: 'file-size-limit-exceeded',
      message: `Skipped file exceeding ${maxFileSizeBytes} byte size limit (${entryLstat.size} bytes)`,
      sourcePath: relativePath
    })
    return null
  }

  const openFlags =
    fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)

  let handle: Awaited<ReturnType<typeof fs.open>> | null = null
  try {
    handle = await fs.open(filePath, openFlags)
    const fdStat = await handle.stat()
    if (!fdStat.isFile()) {
      return null
    }
    if (fdStat.size > maxFileSizeBytes) {
      degradedReasons.add('file-size-limit-exceeded')
      warnings.push({
        code: 'file-size-limit-exceeded',
        message: `Skipped file exceeding ${maxFileSizeBytes} byte size limit (${fdStat.size} bytes)`,
        sourcePath: relativePath
      })
      return null
    }

    // Read up to maxFileSizeBytes + 1 in chunks to defend against files growing mid-read
    const chunks: Buffer[] = []
    let totalBytes = 0
    const chunkSize = Math.min(64 * 1024, maxFileSizeBytes + 1)
    const buffer = Buffer.allocUnsafe(chunkSize)

    while (true) {
      const remainingAllowance = maxFileSizeBytes + 1 - totalBytes
      const toRead = Math.min(chunkSize, remainingAllowance)
      const { bytesRead } = await handle.read(buffer, 0, toRead, totalBytes)
      if (bytesRead <= 0) break
      totalBytes += bytesRead
      if (totalBytes > maxFileSizeBytes) {
        degradedReasons.add('file-size-limit-exceeded')
        warnings.push({
          code: 'file-size-limit-exceeded',
          message: `Aborted reading file exceeding ${maxFileSizeBytes} byte limit`,
          sourcePath: relativePath
        })
        return null
      }
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)))
    }

    const rawBytes = new Uint8Array(Buffer.concat(chunks, totalBytes))
    const lowerRel = relativePath.toLowerCase()
    const isBinaryCandidate = Array.from(BINARY_EXTENSIONS).some((ext) => lowerRel.endsWith(ext))
    const text = isBinaryCandidate
      ? undefined
      : new TextDecoder('utf-8', { fatal: false }).decode(rawBytes)

    return {
      relativePath,
      bytes: rawBytes,
      ...(text !== undefined ? { text } : {}),
      sizeBytes: rawBytes.byteLength
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ELOOP') {
      degradedReasons.add('symlink-escape-rejected')
      warnings.push({
        code: 'symlink-escape-rejected',
        message: 'Rejected symbolic link via O_NOFOLLOW',
        sourcePath: relativePath
      })
      return null
    }
    degradedReasons.add('path-not-readable')
    warnings.push({
      code: 'path-not-readable',
      message: `Unable to read source file (${code || 'IO_ERROR'})`,
      sourcePath: relativePath
    })
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * Strictly read-only, symlink-contained, size- and count-bounded traversal for a
 * user-selected or explicitly opted-in launcher directory/export file.
 */
export async function readBoundedSourceTree(
  sourceId: LauncherSourceId,
  inputPath: string,
  options: BoundedReadOptions = {}
): Promise<BoundedReadResult> {
  const maxFileSizeBytes = options.maxFileSizeBytes ?? DEFAULT_MAX_IMPORT_FILE_BYTES
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_SCAN_DEPTH
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_SCAN_FILES

  const degradedReasons = new Set<ImportDegradedReason>()
  const warnings: ImportWarning[] = []
  const files: VirtualInputFile[] = []
  let scannedFileCount = 0

  const normalizedInput = String(inputPath ?? '').trim()
  if (!normalizedInput) {
    degradedReasons.add('source-not-found')
    return {
      canonicalRoot: null,
      files: [],
      scannedFileCount: 0,
      degradedReasons: Array.from(degradedReasons),
      warnings
    }
  }

  let rootLstat: Awaited<ReturnType<typeof fs.lstat>>
  try {
    rootLstat = await fs.lstat(normalizedInput)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    const reason: ImportDegradedReason =
      code === 'ENOENT' || code === 'ENOTDIR' ? 'source-not-found' : 'path-not-readable'
    degradedReasons.add(reason)
    warnings.push({
      code: reason,
      message: `Source path is not accessible (${code || 'UNREADABLE'})`,
      sourcePath: normalizedInput
    })
    return {
      canonicalRoot: null,
      files: [],
      scannedFileCount: 0,
      degradedReasons: Array.from(degradedReasons),
      warnings
    }
  }

  if (rootLstat.isSymbolicLink()) {
    degradedReasons.add('symlink-escape-rejected')
    warnings.push({
      code: 'symlink-escape-rejected',
      message: 'Refused to import directly from a symbolic link root',
      sourcePath: path.basename(normalizedInput)
    })
    return {
      canonicalRoot: null,
      files: [],
      scannedFileCount: 0,
      degradedReasons: Array.from(degradedReasons),
      warnings
    }
  }

  let canonicalRoot: string
  try {
    canonicalRoot = await fs.realpath(normalizedInput)
  } catch {
    degradedReasons.add('path-not-readable')
    warnings.push({
      code: 'path-not-readable',
      message: 'Unable to canonicalize import source root'
    })
    return {
      canonicalRoot: null,
      files: [],
      scannedFileCount: 0,
      degradedReasons: Array.from(degradedReasons),
      warnings
    }
  }

  // Single export file mode (e.g., .rayconfig, .json, .plist, .sqlite)
  if (rootLstat.isFile()) {
    scannedFileCount = 1
    const baseName = path.basename(canonicalRoot)
    const file = await readSingleBoundedFile(
      canonicalRoot,
      baseName,
      canonicalRoot,
      maxFileSizeBytes,
      degradedReasons,
      warnings
    )
    if (file) files.push(file)
    return {
      canonicalRoot,
      files,
      scannedFileCount,
      degradedReasons: Array.from(degradedReasons),
      warnings
    }
  }

  if (!rootLstat.isDirectory()) {
    degradedReasons.add('path-not-readable')
    warnings.push({
      code: 'path-not-readable',
      message: 'Import source must be a regular file or directory'
    })
    return {
      canonicalRoot,
      files: [],
      scannedFileCount: 0,
      degradedReasons: Array.from(degradedReasons),
      warnings
    }
  }

  // Iterative BFS directory walk with strict symlink containment and depth/file caps
  const queue: Array<{ dirPath: string; relPrefix: string; depth: number }> = [
    { dirPath: canonicalRoot, relPrefix: '', depth: 0 }
  ]

  while (queue.length > 0 && scannedFileCount < maxFiles) {
    const current = queue.shift()!
    let entries: Array<import('node:fs').Dirent>
    try {
      entries = await fs.readdir(current.dirPath, { withFileTypes: true })
    } catch {
      degradedReasons.add('path-not-readable')
      warnings.push({
        code: 'path-not-readable',
        message: 'Unable to enumerate subdirectory during opt-in import scan',
        sourcePath: current.relPrefix || '.'
      })
      continue
    }

    entries.sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      if (scannedFileCount >= maxFiles) {
        degradedReasons.add('item-count-limit-exceeded')
        warnings.push({
          code: 'scan-file-limit-exceeded',
          message: `Stopped scanning after reaching ${maxFiles} file bound`,
          sourcePath: current.relPrefix || '.'
        })
        break
      }

      const fullPath = path.join(current.dirPath, entry.name)
      const relPath = current.relPrefix ? `${current.relPrefix}/${entry.name}` : entry.name

      if (entry.isSymbolicLink()) {
        degradedReasons.add('symlink-escape-rejected')
        warnings.push({
          code: 'symlink-escape-rejected',
          message: 'Skipped symbolic link inside import directory',
          sourcePath: relPath
        })
        continue
      }

      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORY_NAMES.has(entry.name.toLowerCase())) {
          continue
        }
        if (current.depth >= maxDepth) {
          continue
        }
        let dirReal: string
        try {
          dirReal = await fs.realpath(fullPath)
        } catch {
          degradedReasons.add('symlink-escape-rejected')
          continue
        }
        if (!isPathWithinRoot(canonicalRoot, dirReal)) {
          degradedReasons.add('symlink-escape-rejected')
          warnings.push({
            code: 'symlink-escape-rejected',
            message: 'Skipped directory resolving outside import root',
            sourcePath: relPath
          })
          continue
        }
        queue.push({ dirPath: dirReal, relPrefix: relPath, depth: current.depth + 1 })
        continue
      }

      if (entry.isFile()) {
        if (!isRelevantFileForSource(sourceId, entry.name)) {
          continue
        }
        scannedFileCount += 1
        const file = await readSingleBoundedFile(
          fullPath,
          relPath,
          canonicalRoot,
          maxFileSizeBytes,
          degradedReasons,
          warnings
        )
        if (file) files.push(file)
      }
    }
  }

  return {
    canonicalRoot,
    files,
    scannedFileCount,
    degradedReasons: Array.from(degradedReasons),
    warnings
  }
}

/**
 * Bounded gzip decompressor defending against gzip bombs.
 */
export function gunzipBounded(bytes: Uint8Array, maxOutputBytes: number): Uint8Array {
  const inflated = gunzipSync(bytes, { maxOutputLength: maxOutputBytes })
  return new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength)
}

/**
 * Explicit opt-in discovery of installed launcher paths across macOS/Windows/Linux.
 * NEVER invoked automatically on app startup.
 */
export async function discoverInstalledLaunchers(
  hostEnv: HostPathEnv = {}
): Promise<LauncherSourceCandidate[]> {
  const platform = hostEnv.platform ?? process.platform
  const results: LauncherSourceCandidate[] = []

  for (const sourceId of LAUNCHER_SOURCE_IDS) {
    const resolved = resolveDefaultLauncherPaths(sourceId, hostEnv)
    const detectedPaths: string[] = []
    const degradedReasons: ImportDegradedReason[] = []
    const warnings: ImportWarning[] = []

    if (!resolved.platformSupported) {
      degradedReasons.push('platform-default-unavailable')
      warnings.push({
        code: 'platform-default-unavailable',
        message: `No default local install path for ${sourceId} on ${platform}; select an exported file/directory manually`
      })
      results.push({
        sourceId,
        detected: false,
        status: 'missing',
        detectedPaths,
        degradedReasons,
        warnings,
        platform
      })
      continue
    }

    for (const candidatePath of resolved.paths) {
      try {
        const stat = await fs.lstat(candidatePath)
        if (stat.isSymbolicLink()) {
          degradedReasons.push('symlink-escape-rejected')
          warnings.push({
            code: 'symlink-escape-rejected',
            message: `Ignored symlinked default path for ${sourceId}`,
            sourcePath: candidatePath
          })
          continue
        }
        if (stat.isDirectory() || stat.isFile()) {
          await fs.access(candidatePath, fsConstants.R_OK)
          detectedPaths.push(candidatePath)
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code
        if (code && code !== 'ENOENT' && code !== 'ENOTDIR') {
          degradedReasons.push('path-not-readable')
          warnings.push({
            code: 'path-not-readable',
            message: `Default path exists but is not readable (${code})`,
            sourcePath: candidatePath
          })
        }
      }
    }

    const detected = detectedPaths.length > 0
    const status: LauncherSourceCandidate['status'] = detected
      ? degradedReasons.length > 0
        ? 'degraded'
        : 'available'
      : degradedReasons.length > 0
        ? 'degraded'
        : 'missing'

    if (!detected && degradedReasons.length === 0) {
      degradedReasons.push('source-not-found')
    }

    results.push({
      sourceId,
      detected,
      status,
      detectedPaths,
      degradedReasons: Array.from(new Set(degradedReasons)),
      warnings,
      platform
    })
  }

  return results
}
