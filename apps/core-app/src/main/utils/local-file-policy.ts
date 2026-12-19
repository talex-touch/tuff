import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { app } from 'electron'
import { normalizeAbsolutePath, resolveSafePath } from '@talex-touch/utils/common/utils/safe-path'
import { resolveRuntimeRootPath } from './app-root-path'

type AppPathName = 'home' | 'userData' | 'temp' | 'cache'

function appPathSafe(name: AppPathName): string {
  try {
    const value = app.getPath(name as Parameters<typeof app.getPath>[0])
    if (typeof value !== 'string' || value.length === 0) {
      throw new TypeError(`app.getPath(${name}) returned no path`)
    }
    return value
  } catch {
    return name === 'temp' ? os.tmpdir() : process.cwd()
  }
}

let additionalAllowedRoots: string[] = []
const PLUGIN_ROOTS_CACHE_TTL_MS = 1000
const CANONICAL_ROOTS_BURST_TTL_MS = 300

interface TimedCacheEntry<T> {
  key: string
  expiresAt: number
  value: T
}

let cachedRuntimePluginRoots: TimedCacheEntry<string[]> | null = null
let cachedCanonicalRoots: TimedCacheEntry<string[]> | null = null

function shouldUsePolicyCache(): boolean {
  return !process.env.VITEST && process.env.NODE_ENV !== 'test'
}

export function invalidateLocalFilePolicyCache(): void {
  cachedRuntimePluginRoots = null
  cachedCanonicalRoots = null
}

/**
 * Roots the `tfile:` handler serves beyond the built-in allowlist — today the temp-file base dir,
 * where generated thumbnails live. The file-protocol module registers them once; the handler and
 * {@link isServableLocalFilePath} both read them here, so "will this URL load" has one answer.
 */
export function configureAdditionalAllowedLocalFileRoots(roots: string[]): () => void {
  const configured = roots.filter((root) => typeof root === 'string' && root.length > 0)
  additionalAllowedRoots = configured
  invalidateLocalFilePolicyCache()
  return () => {
    if (additionalAllowedRoots === configured) {
      additionalAllowedRoots = []
      invalidateLocalFilePolicyCache()
    }
  }
}

export function getAdditionalAllowedLocalFileRoots(): string[] {
  return additionalAllowedRoots
}

/**
 * The directories under the user's home that local-file access legitimately needs.
 *
 * This list used to be `app.getPath('home')` — the whole home directory. The tfile: protocol
 * is registered on the default session and whitelisted in the renderer CSP, so any renderer
 * script could read ~/.ssh/id_rsa, ~/.aws/credentials or a browser cookie database through it
 * and exfiltrate the result (#914).
 *
 * Home roots are limited to application-scan locations. The runtime plugin resource roots are
 * limited to each installed plugin's `assets` and `public` directories, which contain manifest-
 * owned icons. Plugin data, logs, and configuration remain outside the local-resource data plane.
 * Nothing else under home was ever needed: userData, the exact app-icon cache root, and temp are
 * separate least-privilege roots below.
 */
function getAllowedHomeSubRoots(): string[] {
  const home = appPathSafe('home')
  if (!home) {
    return []
  }

  if (process.platform === 'darwin') {
    return [path.join(home, 'Applications')]
  }

  if (process.platform === 'win32') {
    return [
      path.join(home, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      path.join(home, 'AppData', 'Local', 'Programs'),
      path.join(home, 'AppData', 'Local', 'Steam')
    ]
  }

  return [path.join(home, '.local', 'share', 'applications')]
}

function getRuntimePluginResourceRoots(): string[] {
  const runtimePluginRoot = path.join(resolveRuntimeRootPath(app), 'modules', 'plugins')
  const useCache = shouldUsePolicyCache()
  const now = useCache ? Date.now() : 0
  if (
    useCache &&
    cachedRuntimePluginRoots &&
    cachedRuntimePluginRoots.key === runtimePluginRoot &&
    now < cachedRuntimePluginRoots.expiresAt
  ) {
    return cachedRuntimePluginRoots.value
  }
  try {
    const resolved = readdirSync(runtimePluginRoot, { withFileTypes: true }).flatMap((entry) => {
      if (!entry.isDirectory() || entry.name.startsWith('.')) return []
      return ['assets', 'public'].map((directory) =>
        path.join(runtimePluginRoot, entry.name, directory)
      )
    })
    if (useCache) {
      cachedRuntimePluginRoots = {
        key: runtimePluginRoot,
        expiresAt: now + PLUGIN_ROOTS_CACHE_TTL_MS,
        value: resolved
      }
    }
    return resolved
  } catch {
    if (useCache) {
      cachedRuntimePluginRoots = {
        key: runtimePluginRoot,
        expiresAt: now + PLUGIN_ROOTS_CACHE_TTL_MS,
        value: []
      }
    }
    return []
  }
}

export function getAllowedLocalFileRoots(options: { includeCwd?: boolean } = {}): string[] {
  const winRoots =
    process.platform === 'win32'
      ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.SystemRoot].filter(
          (value): value is string => Boolean(value)
        )
      : []
  const linuxRoots = process.platform === 'linux' ? ['/usr/share', '/usr/local/share', '/opt'] : []

  const userData = appPathSafe('userData')
  const runtimeRoot = resolveRuntimeRootPath(app)
  const runtimePluginResourceRoots = getRuntimePluginResourceRoots()
  const candidates = [
    options.includeCwd ? process.cwd() : null,
    ...getAllowedHomeSubRoots(),
    path.join(appPathSafe('cache'), 'app-icons'),
    path.join(userData, 'cache'),
    path.join(userData, 'wallpapers'),
    path.join(userData, 'temp'),
    path.join(runtimeRoot, 'temp'),
    ...runtimePluginResourceRoots,
    ...winRoots,
    ...linuxRoots,
    '/Applications',
    '/System/Applications',
    '/System/Library/CoreServices'
  ]

  const roots: string[] = []
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.length) {
      continue
    }
    const normalized = normalizeAbsolutePath(candidate)
    if (normalized && !roots.includes(normalized)) {
      roots.push(normalized)
    }
  }
  return roots
}

export function normalizeDarwinUsersPath(filePath: string): string {
  if (process.platform !== 'darwin') {
    return filePath
  }

  const normalized = normalizeAbsolutePath(filePath)
  if (!normalized) {
    return filePath
  }

  const lowerPath = normalized.toLowerCase()
  if (!lowerPath.startsWith('/users/')) {
    return normalized
  }

  const home = normalizeAbsolutePath(os.homedir())
  if (!home) {
    return normalized
  }

  const lowerHome = home.toLowerCase()
  if (lowerPath.startsWith(lowerHome)) {
    return `${home}${normalized.slice(lowerHome.length)}`
  }

  return normalized
}

/**
 * macOS exposes `/tmp`, `/var` and `/etc` as symlinks into `/private`, so one file has two absolute
 * paths. Roots arrive in whichever form the process was configured with, while plugin directories
 * reach the renderer canonicalized (`TuffIconImpl` realpaths every icon candidate before handing it
 * over), and the allow-list compares path prefixes: the plugin's own icon then reads as outside its
 * own root and the tfile handler answers 403. Fold `/private` on both sides of the comparison, so
 * either form keeps matching itself.
 */
function foldDarwinPrivateAlias(filePath: string): string {
  if (process.platform !== 'darwin' || !filePath.startsWith('/private/')) {
    return filePath
  }

  return filePath.slice('/private'.length)
}

function isLexicallyWithinRoots(normalizedPath: string, roots: string[]): boolean {
  const comparable = foldDarwinPrivateAlias(normalizedPath)

  if (process.platform === 'darwin') {
    const lower = comparable.toLowerCase()
    return roots.some((root) => {
      const normalizedRoot = normalizeAbsolutePath(root)
      if (!normalizedRoot) return false
      const lowerRoot = foldDarwinPrivateAlias(normalizedRoot).toLowerCase()
      return lower === lowerRoot || lower.startsWith(`${lowerRoot}/`)
    })
  }

  return roots.some((root) => {
    const normalizedRoot = normalizeAbsolutePath(root)
    if (!normalizedRoot) {
      return false
    }

    return Boolean(
      resolveSafePath(foldDarwinPrivateAlias(normalizedRoot), comparable, {
        allowAbsolute: true,
        allowRoot: true
      }).resolvedPath
    )
  })
}

function canonicalizeExistingRootSync(root: string): string {
  const normalizedRoot = normalizeAbsolutePath(root)
  if (!normalizedRoot) return root
  if (typeof realpathSync !== 'function') return normalizedRoot
  try {
    return normalizeAbsolutePath(realpathSync(normalizedRoot)) ?? normalizedRoot
  } catch {
    return normalizedRoot
  }
}

export async function resolveCanonicalLocalFilePath(
  filePath: string
): Promise<{ canonicalPath: string; exists: boolean } | null> {
  const normalized = normalizeAbsolutePath(filePath)
  if (!normalized) {
    return null
  }
  if (typeof fs.realpath !== 'function' || typeof fs.lstat !== 'function') {
    return { canonicalPath: normalized, exists: false }
  }
  try {
    const resolved = normalizeAbsolutePath(await fs.realpath(normalized))
    return resolved ? { canonicalPath: resolved, exists: true } : null
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ELOOP' || code === 'EACCES' || code === 'EPERM') {
      return null
    }
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return null
    }
  }

  const tail: string[] = []
  let current = normalized
  while (true) {
    try {
      const stat = await fs.lstat(current)
      if (stat.isSymbolicLink()) {
        try {
          const canonicalAncestor = await fs.realpath(current)
          const joined = normalizeAbsolutePath(
            tail.length > 0 ? path.join(canonicalAncestor, ...tail) : canonicalAncestor
          )
          return joined ? { canonicalPath: joined, exists: false } : null
        } catch {
          return null
        }
      }
      const canonicalAncestor = await fs.realpath(current)
      const joined = normalizeAbsolutePath(
        tail.length > 0 ? path.join(canonicalAncestor, ...tail) : canonicalAncestor
      )
      return joined ? { canonicalPath: joined, exists: false } : null
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return null
      }
      const parent = path.dirname(current)
      if (parent === current) {
        return { canonicalPath: normalized, exists: false }
      }
      tail.unshift(path.basename(current))
      current = parent
    }
  }
}

export async function canonicalizeLocalFileRoots(roots: string[]): Promise<string[]> {
  if (typeof fs.realpath !== 'function') {
    return roots
  }
  const useCache = shouldUsePolicyCache()
  const cacheKey = useCache ? roots.join('\0') : ''
  const now = useCache ? Date.now() : 0
  if (
    useCache &&
    cachedCanonicalRoots &&
    cachedCanonicalRoots.key === cacheKey &&
    now < cachedCanonicalRoots.expiresAt
  ) {
    return cachedCanonicalRoots.value
  }
  const resolved = await Promise.all(
    roots.map(async (root) => {
      const normalizedRoot = normalizeAbsolutePath(root)
      if (!normalizedRoot) return root
      const canonical = await resolveCanonicalLocalFilePath(normalizedRoot)
      return canonical?.canonicalPath ?? normalizedRoot
    })
  )
  if (useCache) {
    cachedCanonicalRoots = {
      key: cacheKey,
      expiresAt: now + CANONICAL_ROOTS_BURST_TTL_MS,
      value: resolved
    }
  }
  return resolved
}

function canonicalizeNearestExistingSync(normalizedPath: string): string | null {
  try {
    return normalizeAbsolutePath(realpathSync(normalizedPath))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return null
    }
  }

  const tail: string[] = []
  let current = normalizedPath
  while (true) {
    try {
      const stat = lstatSync(current)
      if (stat.isSymbolicLink()) {
        try {
          const canonicalAncestor = normalizeAbsolutePath(realpathSync(current))
          if (!canonicalAncestor) return null
          return tail.length > 0
            ? normalizeAbsolutePath(path.join(canonicalAncestor, ...tail.reverse()))
            : canonicalAncestor
        } catch {
          // Dangling symlink
          return null
        }
      }
      const canonicalAncestor = normalizeAbsolutePath(realpathSync(current))
      if (!canonicalAncestor) return null
      return tail.length > 0
        ? normalizeAbsolutePath(path.join(canonicalAncestor, ...tail.reverse()))
        : canonicalAncestor
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return null
      }
      const parent = path.dirname(current)
      if (parent === current) {
        return normalizedPath
      }
      tail.push(path.basename(current))
      current = parent
    }
  }
}

export function isAllowedLocalFilePath(filePath: string, roots: string[]): boolean {
  const normalized = normalizeAbsolutePath(filePath)
  if (!normalized) {
    return false
  }
  if (!isLexicallyWithinRoots(normalized, roots)) {
    return false
  }
  if (typeof realpathSync !== 'function' || typeof lstatSync !== 'function') {
    return true
  }
  const canonicalTarget = canonicalizeNearestExistingSync(normalized)
  if (!canonicalTarget) {
    return false
  }
  const canonicalRoots = roots.map((root) => {
    const normalizedRoot = normalizeAbsolutePath(root)
    if (!normalizedRoot) return root
    return (
      canonicalizeNearestExistingSync(normalizedRoot) ??
      canonicalizeExistingRootSync(normalizedRoot)
    )
  })
  return isLexicallyWithinRoots(canonicalTarget, canonicalRoots)
}

/**
 * Whether a `tfile:` URL for this path would be served rather than blocked (preview grants
 * aside). Item builders ask before handing the renderer a local image: a request the handler
 * refuses — anything under the user's home outside ~/Applications on macOS (#914) — leaves the
 * row showing the "image failed" placeholder, a grey square where a file icon belongs.
 */
export function isServableLocalFilePath(filePath: string): boolean {
  try {
    return isAllowedLocalFilePath(filePath, [
      ...getAllowedLocalFileRoots(),
      ...additionalAllowedRoots
    ])
  } catch {
    return false
  }
}
