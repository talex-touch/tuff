import fs from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import type { ScannedAppInfo } from './app-types'
import { resolveScannedAppCreatedAt } from './app-types'

type AppInfo = ScannedAppInfo

/**
 * Resolves the directories that hold `.desktop` entries on this machine.
 *
 * The list used to be three hardcoded paths, which missed flatpak entirely -- flatpak exports to
 * its own prefixes and does not copy into `/usr/share/applications`, so on a Silverblue box, or
 * for the growing share of Ubuntu/Mint users who install that way, those applications were
 * invisible to search with nothing to indicate they had been skipped.
 *
 * `XDG_DATA_DIRS` and `XDG_DATA_HOME` are the mechanism the desktop already uses to answer this
 * question, and reading them covers flatpak, nix and custom prefixes without enumerating any of
 * them. The spec defaults are applied when unset, which is what produced the old `/usr/share`
 * entry anyway.
 *
 * Snap and flatpak roots are then added explicitly rather than relied on through XDG. Both are
 * normally injected into `XDG_DATA_DIRS` by a profile script, and a profile script only runs for
 * login shells -- an Electron app launched from a `.desktop` entry or a session manager can
 * legitimately see a minimal environment. Adding them costs nothing: findDesktopFiles swallows
 * errors for directories that do not exist.
 */
export function resolveApplicationRoots(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir()
): string[] {
  const dataHome = env.XDG_DATA_HOME?.trim() || path.join(home, '.local', 'share')
  const dataDirs = (env.XDG_DATA_DIRS?.trim() || '/usr/local/share:/usr/share')
    .split(':')
    .map((entry) => entry.trim())
    .filter(Boolean)

  const roots = [dataHome, ...dataDirs].map((dir) => path.join(dir, 'applications'))

  roots.push('/var/lib/snapd/desktop/applications')
  roots.push('/var/lib/flatpak/exports/share/applications')
  roots.push(path.join(dataHome, 'flatpak', 'exports', 'share', 'applications'))

  return [...new Set(roots)]
}

/**
 * Icon theme roots, in the order a desktop would consult them.
 *
 * The lookup below used to hardcode `/usr/share/icons`, so a flatpak or user-installed app could
 * be found by resolveApplicationRoots and then render with no icon -- its theme lives under its
 * own prefix. Per-user roots come first because a user-installed theme should win over the system
 * copy of the same name.
 */
export function resolveIconRoots(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir()
): string[] {
  const dataHome = env.XDG_DATA_HOME?.trim() || path.join(home, '.local', 'share')
  const dataDirs = (env.XDG_DATA_DIRS?.trim() || '/usr/local/share:/usr/share')
    .split(':')
    .map((entry) => entry.trim())
    .filter(Boolean)

  const roots = [
    path.join(dataHome, 'icons'),
    path.join(dataHome, 'flatpak', 'exports', 'share', 'icons'),
    '/var/lib/flatpak/exports/share/icons',
    ...dataDirs.map((dir) => path.join(dir, 'icons'))
  ]

  return [...new Set(roots)]
}

const MAX_DESKTOP_SCAN_DEPTH = 8
const DESKTOP_FIELD_CODE_PATTERN = /^%[fFuUdDnNickvm]$/
const DEFAULT_LINUX_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
const MAX_ALTERNATE_NAMES = 32

function isPathInsideDir(candidatePath: string, rootDir: string): boolean {
  const relative = path.relative(rootDir, candidatePath)
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative)
}

export function tokenizeDesktopExec(rawExec: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let inToken = false

  for (let i = 0; i < rawExec.length; i += 1) {
    const ch = rawExec[i]
    if (quote) {
      if (quote === '"' && ch === '\\' && i + 1 < rawExec.length) {
        current += rawExec[i + 1]
        i += 1
        continue
      }
      if (ch === quote) {
        quote = null
        continue
      }
      current += ch
      continue
    }

    if (ch === '"' || ch === "'") {
      quote = ch
      inToken = true
      continue
    }
    if (ch === '\\' && i + 1 < rawExec.length) {
      current += rawExec[i + 1]
      i += 1
      inToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current)
        current = ''
        inToken = false
      }
      continue
    }
    current += ch
    inToken = true
  }

  if (inToken) {
    tokens.push(current)
  }

  const cleaned: string[] = []
  for (const token of tokens) {
    if (DESKTOP_FIELD_CODE_PATTERN.test(token)) {
      continue
    }
    const stripped = token.replace(/%([%fFuUdDnNickvm])/g, (_match, code: string) =>
      code === '%' ? '%' : ''
    )
    if (stripped) {
      cleaned.push(stripped)
    }
  }
  return cleaned
}

function serializeLaunchArgs(args: readonly string[]): string | undefined {
  if (args.length === 0) return undefined
  return args.map((arg) => (/\s/.test(arg) ? `"${arg.replace(/"/g, '')}"` : arg)).join(' ')
}

function resolveDesktopStableId(desktopFilePath: string, rootDir?: string): string {
  if (rootDir && isPathInsideDir(desktopFilePath, rootDir)) {
    return path.relative(rootDir, desktopFilePath).split(path.sep).join('-')
  }
  return path.basename(desktopFilePath)
}

export function parseDesktopEntryProperties(content: string): Record<string, string> | null {
  const lines = content.split(/\r?\n/)
  let inDesktopEntry = false
  const properties: Record<string, string> = {}

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      if (trimmed === '[Desktop Entry]') {
        inDesktopEntry = true
        continue
      }
      if (inDesktopEntry) {
        break
      }
      continue
    }
    if (!inDesktopEntry) {
      continue
    }

    const eqIndex = rawLine.indexOf('=')
    if (eqIndex <= 0) continue
    const key = rawLine.slice(0, eqIndex).trim()
    if (!key) continue
    const value = rawLine.slice(eqIndex + 1).trim()
    properties[key] = value
  }

  return inDesktopEntry ? properties : null
}

function expandSingleLocaleTag(rawLocale: string): string[] {
  const trimmed = rawLocale.trim()
  if (!trimmed || trimmed === 'C' || trimmed === 'POSIX') return []

  // Strip encoding (e.g. `.UTF-8`) while preserving optional `@modifier`.
  const atIndex = trimmed.indexOf('@')
  const modifier = atIndex >= 0 ? trimmed.slice(atIndex + 1).trim() : ''
  const withoutModifier = atIndex >= 0 ? trimmed.slice(0, atIndex) : trimmed
  const dotIndex = withoutModifier.indexOf('.')
  const baseLocale = (dotIndex >= 0 ? withoutModifier.slice(0, dotIndex) : withoutModifier).trim()
  if (!baseLocale || baseLocale === 'C' || baseLocale === 'POSIX') return []

  // Normalize BCP-47 hyphen tags (e.g. `zh-CN`) into POSIX underscore form (`zh_CN`).
  const normalized = baseLocale.replace(/-/g, '_')
  const underscoreIndex = normalized.indexOf('_')
  const lang = underscoreIndex >= 0 ? normalized.slice(0, underscoreIndex) : normalized
  const country = underscoreIndex >= 0 ? normalized.slice(underscoreIndex + 1) : ''

  const candidates: string[] = []
  if (lang && country && modifier) candidates.push(`${lang}_${country}@${modifier}`)
  if (lang && country) candidates.push(`${lang}_${country}`)
  if (lang && modifier) candidates.push(`${lang}@${modifier}`)
  if (lang) candidates.push(lang)
  return candidates
}

/**
 * Resolves Freedesktop Desktop Entry locale lookup candidates in priority order
 * (`LC_ALL` > `LC_MESSAGES` > `LANG`, plus `LANGUAGE` colon list when applicable).
 */
export function resolveDesktopLocaleCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const rawSources: string[] = []
  const primary = env.LC_ALL?.trim() || env.LC_MESSAGES?.trim() || env.LANG?.trim() || ''

  if (env.LC_ALL?.trim() && env.LC_ALL.trim() !== 'C' && env.LC_ALL.trim() !== 'POSIX') {
    rawSources.push(env.LC_ALL.trim())
  } else {
    if (env.LANGUAGE?.trim() && primary !== 'C' && primary !== 'POSIX') {
      for (const entry of env.LANGUAGE.split(':')) {
        if (entry.trim()) rawSources.push(entry.trim())
      }
    }
    if (env.LC_MESSAGES?.trim()) rawSources.push(env.LC_MESSAGES.trim())
    if (env.LANG?.trim()) rawSources.push(env.LANG.trim())
  }

  const ordered: string[] = []
  for (const source of rawSources) {
    for (const candidate of expandSingleLocaleTag(source)) {
      if (!ordered.includes(candidate)) {
        ordered.push(candidate)
      }
    }
  }
  return ordered
}

export function resolveLocalizedDesktopValue(
  properties: Record<string, string>,
  baseKey: string,
  localeCandidates: readonly string[]
): { value: string | undefined; matchedKey: string; localized: boolean } {
  for (const locale of localeCandidates) {
    const key = `${baseKey}[${locale}]`
    const value = properties[key]?.trim()
    if (value) {
      return { value, matchedKey: key, localized: true }
    }
  }
  const fallback = properties[baseKey]?.trim()
  return {
    value: fallback || undefined,
    matchedKey: baseKey,
    localized: false
  }
}

export function splitDesktopList(rawValue: string | undefined): string[] {
  if (!rawValue) return []
  const items: string[] = []
  let current = ''
  for (let i = 0; i < rawValue.length; i += 1) {
    const ch = rawValue[i]!
    if (ch === '\\' && i + 1 < rawValue.length && rawValue[i + 1] === ';') {
      current += ';'
      i += 1
      continue
    }
    if (ch === ';') {
      const trimmed = current.trim()
      if (trimmed) items.push(trimmed)
      current = ''
      continue
    }
    current += ch
  }
  const trailing = current.trim()
  if (trailing) items.push(trailing)
  return items
}

export function isVisibleInCurrentDesktop(
  onlyShowInRaw: string | undefined,
  notShowInRaw: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const currentDesktops = new Set(
    (env.XDG_CURRENT_DESKTOP ?? '')
      .split(':')
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean)
  )
  const onlyShowIn = splitDesktopList(onlyShowInRaw).map((entry) => entry.toLowerCase())
  const notShowIn = splitDesktopList(notShowInRaw).map((entry) => entry.toLowerCase())

  if (onlyShowIn.length > 0) {
    const matched = onlyShowIn.some((desktop) => currentDesktops.has(desktop))
    if (!matched) return false
  }

  if (notShowIn.length > 0 && currentDesktops.size > 0) {
    const excluded = notShowIn.some((desktop) => currentDesktops.has(desktop))
    if (excluded) return false
  }

  return true
}

async function isExecutableRegularFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath)
    if (!stat.isFile()) return false
    await fs.access(filePath, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function isTryExecAvailable(
  rawTryExec: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  cache?: Map<string, boolean>
): Promise<boolean> {
  const trimmed = rawTryExec?.trim()
  if (!trimmed) return true

  const unquoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
      ? trimmed.slice(1, -1).trim()
      : trimmed
  if (!unquoted || /[\r\n\0]/.test(unquoted)) return false

  const cacheKey = `${env.PATH ?? DEFAULT_LINUX_PATH}\0${unquoted}`
  if (cache?.has(cacheKey)) {
    return cache.get(cacheKey)!
  }

  let available = false
  if (path.isAbsolute(unquoted)) {
    available = await isExecutableRegularFile(unquoted)
  } else if (!unquoted.includes('/') && !unquoted.includes('\\')) {
    const pathDirs = (env.PATH?.trim() || DEFAULT_LINUX_PATH)
      .split(':')
      .map((dir) => dir.trim())
      .filter(Boolean)
    for (const dir of pathDirs) {
      if (await isExecutableRegularFile(path.join(dir, unquoted))) {
        available = true
        break
      }
    }
  }

  cache?.set(cacheKey, available)
  return available
}

const ICON_THEMES = [
  'Yaru',
  'hicolor',
  'Adwaita',
  'breeze',
  'breeze-dark',
  'Papirus',
  'gnome',
  'ubuntu-mono-dark',
  'ubuntu-mono-light',
  'Humanity'
] as const
// Prefer the vector (scalable) icon, then the largest raster, down to small icons —
// the previous order picked 48px first and looked upscaled in the result slot.
const ICON_SIZES = [
  'scalable',
  '512x512',
  '256x256',
  '128x128',
  '64x64',
  '48x48',
  '32x32',
  '24x24',
  '22x22',
  '16x16'
] as const
const ICON_TYPES = ['apps', 'categories', 'devices', 'mimetypes', 'places', 'status'] as const
const ICON_EXTS = ['.png', '.svg', '.xpm'] as const

async function listDirectoryFileEntries(
  dirPath: string,
  allowedExtensions: readonly string[],
  boundaryRoot: string
): Promise<Map<string, Map<string, string>>> {
  // Maps ext -> (iconName -> resolvedFilePath)
  const byExt = new Map<string, Map<string, string>>()
  let entries: import('node:fs').Dirent[]
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true })
  } catch {
    return byExt
  }

  for (const entry of entries) {
    const fileName = entry.name
    const matchedExt = allowedExtensions.find((ext) => fileName.endsWith(ext))
    if (!matchedExt) continue
    const iconName = fileName.slice(0, -matchedExt.length)
    if (!iconName) continue

    const fullPath = path.resolve(dirPath, fileName)
    if (!isPathInsideDir(fullPath, boundaryRoot)) continue

    if (entry.isSymbolicLink()) {
      const targetStat = await fs.stat(fullPath).catch(() => null)
      if (!targetStat?.isFile()) continue
    } else if (!entry.isFile()) {
      continue
    }

    let extMap = byExt.get(matchedExt)
    if (!extMap) {
      extMap = new Map<string, string>()
      byExt.set(matchedExt, extMap)
    }
    if (!extMap.has(iconName)) {
      extMap.set(iconName, fullPath)
    }
  }

  return byExt
}

/**
 * Pre-indexes all existing Linux icon theme roots into a single `Map<iconName, path>` once per
 * scan. Preserves the exact theme -> size -> type -> extension -> root -> pixmaps precedence
 * without performing sequential `fs.stat()` probe storms per application.
 */
export async function buildIconIndex(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir()
): Promise<Map<string, string>> {
  const roots: string[] = []
  for (const root of resolveIconRoots(env, home)) {
    const stat = await fs.stat(root).catch(() => null)
    if (stat?.isDirectory()) roots.push(path.resolve(root))
  }

  const index = new Map<string, string>()
  if (roots.length === 0) return index

  const knownThemeSet = new Set<string>(ICON_THEMES)
  const discoveredFallbackThemes = new Set<string>()
  const sizeSet = new Set<string>(ICON_SIZES)
  const typeSet = new Set<string>(ICON_TYPES)

  // Discover only existing (root, theme, size, type) directories via readdir rather than probing
  // every theoretical combination with fs.stat().
  type BucketKey = string
  const buckets = new Map<BucketKey, Map<string, Map<string, string>>>()
  const keyOf = (rootIndex: number, theme: string, size: string, type: string): BucketKey =>
    `${rootIndex}\0${theme}\0${size}\0${type}`

  await Promise.all(
    roots.map(async (root, rootIndex) => {
      const rootEntries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
      const presentThemes = rootEntries
        .filter(
          (entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink())
        )
        .map((entry) => entry.name)

      for (const theme of presentThemes) {
        if (!knownThemeSet.has(theme)) {
          discoveredFallbackThemes.add(theme)
        }
      }

      await Promise.all(
        presentThemes.map(async (theme) => {
          const themeDir = path.join(root, theme)
          const sizeEntries = await fs.readdir(themeDir, { withFileTypes: true }).catch(() => [])
          const presentSizes = sizeEntries
            .filter(
              (entry) => sizeSet.has(entry.name) && (entry.isDirectory() || entry.isSymbolicLink())
            )
            .map((entry) => entry.name)

          await Promise.all(
            presentSizes.map(async (size) => {
              const sizeDir = path.join(themeDir, size)
              const typeEntries = await fs.readdir(sizeDir, { withFileTypes: true }).catch(() => [])
              const presentTypes = typeEntries
                .filter(
                  (entry) =>
                    typeSet.has(entry.name) && (entry.isDirectory() || entry.isSymbolicLink())
                )
                .map((entry) => entry.name)

              await Promise.all(
                presentTypes.map(async (type) => {
                  const typeDir = path.join(sizeDir, type)
                  const filesByExt = await listDirectoryFileEntries(typeDir, ICON_EXTS, root)
                  if (filesByExt.size > 0) {
                    buckets.set(keyOf(rootIndex, theme, size, type), filesByExt)
                  }
                })
              )
            })
          )
        })
      )
    })
  )

  const orderedThemes = [...ICON_THEMES, ...Array.from(discoveredFallbackThemes).sort()]

  // Merge in strict priority order: theme -> size -> type -> ext -> root.
  for (const theme of orderedThemes) {
    for (const size of ICON_SIZES) {
      for (const type of ICON_TYPES) {
        for (const ext of ICON_EXTS) {
          for (let rootIndex = 0; rootIndex < roots.length; rootIndex += 1) {
            const extMap = buckets.get(keyOf(rootIndex, theme, size, type))?.get(ext)
            if (!extMap) continue
            for (const [iconName, iconPath] of extMap) {
              if (!index.has(iconName)) {
                index.set(iconName, iconPath)
              }
            }
          }
        }
      }
    }
  }

  // Pixmaps fallback in root order (.png > .svg > .xpm).
  const seenPixmapsDirs = new Set<string>()
  for (const root of roots) {
    const pixmapsDir = path.resolve(path.dirname(root), 'pixmaps')
    if (seenPixmapsDirs.has(pixmapsDir)) continue
    seenPixmapsDirs.add(pixmapsDir)
    const filesByExt = await listDirectoryFileEntries(pixmapsDir, ICON_EXTS, pixmapsDir)
    for (const ext of ICON_EXTS) {
      const extMap = filesByExt.get(ext)
      if (!extMap) continue
      for (const [iconName, iconPath] of extMap) {
        if (!index.has(iconName)) {
          index.set(iconName, iconPath)
        }
      }
    }
  }

  return index
}

export async function findIconPath(
  iconName: string,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
  iconIndex?: ReadonlyMap<string, string>
): Promise<string> {
  if (!iconName || /[\r\n\0]/.test(iconName)) return ''

  if (path.isAbsolute(iconName)) {
    const stat = await fs.stat(iconName).catch(() => null)
    return stat?.isFile() ? iconName : ''
  }

  if (iconName.includes('/') || iconName.includes('\\') || iconName.includes('..')) {
    return ''
  }

  const resolvedIndex = iconIndex ?? (await buildIconIndex(env, home))
  const direct = resolvedIndex.get(iconName)
  if (direct) return direct

  const lower = iconName.toLowerCase()
  const matchedExt = ICON_EXTS.find((ext) => lower.endsWith(ext))
  if (matchedExt) {
    return resolvedIndex.get(iconName.slice(0, -matchedExt.length)) ?? ''
  }

  return ''
}

export interface ParseDesktopFileOptions {
  env?: NodeJS.ProcessEnv
  home?: string
  tryExecCache?: Map<string, boolean>
}

export async function parseDesktopFile(
  desktopFilePath: string,
  rootDir?: string,
  iconIndex?: ReadonlyMap<string, string>,
  options: ParseDesktopFileOptions = {}
): Promise<AppInfo | null> {
  try {
    const content = await fs.readFile(desktopFilePath, 'utf8')
    const properties = parseDesktopEntryProperties(content)
    if (!properties) {
      return null
    }

    const env = options.env ?? process.env
    const home = options.home ?? os.homedir()
    const type = properties.Type
    const noDisplay = properties.NoDisplay?.toLowerCase() === 'true'
    const hidden = properties.Hidden?.toLowerCase() === 'true'

    if (type !== 'Application' || noDisplay || hidden) {
      return null
    }

    if (!isVisibleInCurrentDesktop(properties.OnlyShowIn, properties.NotShowIn, env)) {
      return null
    }

    if (
      properties.TryExec &&
      !(await isTryExecAvailable(properties.TryExec, env, options.tryExecCache))
    ) {
      return null
    }

    const localeCandidates = resolveDesktopLocaleCandidates(env)
    const resolvedName = resolveLocalizedDesktopValue(properties, 'Name', localeCandidates)
    const name = resolvedName.value
    const exec = properties.Exec
    if (!name || !exec) {
      return null
    }

    const execTokens = tokenizeDesktopExec(exec)
    const execPath = execTokens[0]
    if (!execPath) {
      return null
    }

    const launchArgs = serializeLaunchArgs(execTokens.slice(1))
    const iconName = properties.Icon
    const workingDirectory = properties.Path?.trim() || undefined
    const iconPath = iconName ? await findIconPath(iconName, env, home, iconIndex) : ''
    const stats = await fs.stat(desktopFilePath)
    const stableId = resolveDesktopStableId(desktopFilePath, rootDir)

    const resolvedGenericName = resolveLocalizedDesktopValue(
      properties,
      'GenericName',
      localeCandidates
    )
    const resolvedComment = resolveLocalizedDesktopValue(properties, 'Comment', localeCandidates)
    const resolvedKeywords = resolveLocalizedDesktopValue(properties, 'Keywords', localeCandidates)

    const alternateSet = new Set<string>()
    const addAlternate = (candidate: string | undefined): void => {
      const trimmed = candidate?.trim()
      if (!trimmed || trimmed === name || alternateSet.size >= MAX_ALTERNATE_NAMES) return
      alternateSet.add(trimmed)
    }

    if (resolvedName.localized) {
      addAlternate(properties.Name)
    }
    addAlternate(resolvedGenericName.value)
    if (resolvedGenericName.localized) {
      addAlternate(properties.GenericName)
    }
    for (const keyword of splitDesktopList(resolvedKeywords.value)) {
      addAlternate(keyword)
    }
    if (resolvedKeywords.localized) {
      for (const keyword of splitDesktopList(properties.Keywords)) {
        addAlternate(keyword)
      }
    }

    const alternateNames = Array.from(alternateSet)
    const description = resolvedComment.value || resolvedGenericName.value || undefined
    const fileName = path.basename(desktopFilePath, '.desktop')

    return {
      name,
      displayName: name,
      displayNameSource: `desktop:${resolvedName.matchedKey}`,
      displayNameQuality: resolvedName.localized ? 'localized' : 'manifest',
      fileName,
      ...(alternateNames.length > 0 ? { alternateNames } : {}),
      ...(description ? { description } : {}),
      path: execPath,
      icon: iconPath ? `file://${iconPath}` : '',
      ...(iconPath ? { iconSourcePath: iconPath } : {}),
      bundleId: '',
      uniqueId: desktopFilePath, // Use .desktop file path as uniqueId
      stableId,
      identityKind: 'linux-desktop',
      launchKind: launchArgs ? 'shortcut' : 'path',
      launchTarget: execPath,
      ...(launchArgs ? { launchArgs } : {}),
      ...(workingDirectory ? { workingDirectory } : {}),
      displayPath: desktopFilePath,
      lastModified: stats.mtime,
      createdAt: resolveScannedAppCreatedAt(stats)
    }
  } catch {
    return null
  }
}

export async function findDesktopFiles(
  dir: string,
  visitedDirs: Set<string> = new Set(),
  depth = 0
): Promise<string[]> {
  if (depth > MAX_DESKTOP_SCAN_DEPTH) {
    return []
  }

  let desktopFiles: string[] = []
  try {
    const dirStat = await fs.stat(dir)
    if (!dirStat.isDirectory()) return []
    const dirKey = `${dirStat.dev}:${dirStat.ino}`
    if (visitedDirs.has(dirKey)) {
      return []
    }
    visitedDirs.add(dirKey)

    const files = await fs.readdir(dir)
    for (const file of files) {
      const fullPath = path.join(dir, file)
      try {
        const lstats = await fs.lstat(fullPath)
        if (lstats.isDirectory()) {
          if (depth < MAX_DESKTOP_SCAN_DEPTH) {
            desktopFiles = desktopFiles.concat(
              await findDesktopFiles(fullPath, visitedDirs, depth + 1)
            )
          }
        } else if (lstats.isSymbolicLink()) {
          const targetStat = await fs.stat(fullPath)
          if (targetStat.isDirectory()) {
            const targetKey = `${targetStat.dev}:${targetStat.ino}`
            if (depth < MAX_DESKTOP_SCAN_DEPTH && !visitedDirs.has(targetKey)) {
              desktopFiles = desktopFiles.concat(
                await findDesktopFiles(fullPath, visitedDirs, depth + 1)
              )
            }
          } else if (targetStat.isFile() && file.endsWith('.desktop')) {
            desktopFiles.push(fullPath)
          }
        } else if (lstats.isFile() && file.endsWith('.desktop')) {
          desktopFiles.push(fullPath)
        }
      } catch {
        // ignore individual file errors
      }
    }
  } catch {
    // ignore directory errors
  }
  return desktopFiles
}

export async function getApps(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir()
): Promise<AppInfo[]> {
  const roots = resolveApplicationRoots(env, home)
  const [nestedDesktopEntries, iconIndex] = await Promise.all([
    Promise.all(
      roots.map(async (root) => {
        const files = await findDesktopFiles(root)
        return files.map((file) => ({ file, root }))
      })
    ),
    buildIconIndex(env, home)
  ])

  // Per Freedesktop Desktop Entry Spec, a higher-priority root's desktop ID overrides lower-priority
  // roots even when the higher-priority file has `Hidden=true` or `NoDisplay=true`.
  const seenStableIds = new Set<string>()
  const activeEntries: Array<{ file: string; root: string }> = []
  for (const entries of nestedDesktopEntries) {
    for (const entry of entries) {
      const stableId = resolveDesktopStableId(entry.file, entry.root)
      if (seenStableIds.has(stableId)) {
        continue
      }
      seenStableIds.add(stableId)
      activeEntries.push(entry)
    }
  }

  const tryExecCache = new Map<string, boolean>()
  const appInfoPromises = activeEntries.map(({ file, root }) =>
    parseDesktopFile(file, root, iconIndex, { env, home, tryExecCache })
  )
  const results = await Promise.all(appInfoPromises)

  return results.filter((app): app is AppInfo => app !== null)
}

export async function getAppInfo(
  filePath: string,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir()
): Promise<AppInfo | null> {
  if (!filePath.endsWith('.desktop')) {
    // On Linux, we are primarily interested in .desktop files.
    // The watcher might pick up other changes which we can ignore.
    return null
  }
  return parseDesktopFile(filePath, undefined, undefined, { env, home })
}
