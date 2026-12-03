import fs from 'node:fs/promises'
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

const ICON_THEMES = [
  'Yaru',
  'hicolor',
  'Adwaita',
  'ubuntu-mono-dark',
  'ubuntu-mono-light',
  'Humanity'
] as const
// Prefer the vector (scalable) icon, then the largest raster, down to 48px —
// the previous order picked 48px first and looked upscaled in the result slot.
const ICON_SIZES = ['scalable', '512x512', '256x256', '128x128', '64x64', '48x48'] as const
const ICON_TYPES = ['apps', 'categories', 'devices', 'mimetypes', 'places', 'status'] as const
const ICON_EXTS = ['.png', '.svg'] as const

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
 * without performing 432 sequential `fs.stat()` probes per application.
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

  const themeSet = new Set<string>(ICON_THEMES)
  const sizeSet = new Set<string>(ICON_SIZES)
  const typeSet = new Set<string>(ICON_TYPES)

  // Discover only existing (root, theme, size, type) directories via readdir rather than probing
  // every theoretical 6 x 6 x 6 x 2 combination with fs.stat().
  type BucketKey = string
  const buckets = new Map<BucketKey, Map<string, Map<string, string>>>()
  const keyOf = (rootIndex: number, theme: string, size: string, type: string): BucketKey =>
    `${rootIndex}\0${theme}\0${size}\0${type}`

  await Promise.all(
    roots.map(async (root, rootIndex) => {
      const rootEntries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
      const presentThemes = rootEntries
        .filter(
          (entry) => themeSet.has(entry.name) && (entry.isDirectory() || entry.isSymbolicLink())
        )
        .map((entry) => entry.name)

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

  // Merge in strict priority order: theme -> size -> type -> ext -> root.
  for (const theme of ICON_THEMES) {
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

  // Pixmaps fallback in root order.
  const seenPixmapsDirs = new Set<string>()
  for (const root of roots) {
    const pixmapsDir = path.resolve(path.dirname(root), 'pixmaps')
    if (seenPixmapsDirs.has(pixmapsDir)) continue
    seenPixmapsDirs.add(pixmapsDir)
    const filesByExt = await listDirectoryFileEntries(pixmapsDir, ['.png'], pixmapsDir)
    const pngMap = filesByExt.get('.png')
    if (!pngMap) continue
    for (const [iconName, iconPath] of pngMap) {
      if (!index.has(iconName)) {
        index.set(iconName, iconPath)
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
  return resolvedIndex.get(iconName) ?? ''
}

export async function parseDesktopFile(
  desktopFilePath: string,
  rootDir?: string,
  iconIndex?: ReadonlyMap<string, string>
): Promise<AppInfo | null> {
  try {
    const content = await fs.readFile(desktopFilePath, 'utf8')
    if (!content.includes('[Desktop Entry]')) {
      return null
    }

    const entryContent = content.substring(content.indexOf('[Desktop Entry]')).split('\n[')[0]
    const properties: Record<string, string> = {}
    entryContent.match(/^[\w\-[\]]+ ?=.*$/gm)?.forEach((line) => {
      const [key, ...valueParts] = line.split('=')
      if (key && valueParts.length > 0) {
        properties[key.trim()] = valueParts.join('=').trim()
      }
    })

    const lang = process.env.LANG?.split('.')[0] || 'en'
    const name = properties[`Name[${lang}]`] || properties.Name
    const exec = properties.Exec
    const iconName = properties.Icon
    const noDisplay = properties.NoDisplay === 'true'
    const type = properties.Type
    const workingDirectory = properties.Path?.trim() || undefined

    if (type !== 'Application' || !name || !exec || noDisplay) {
      return null
    }

    const execTokens = tokenizeDesktopExec(exec)
    const execPath = execTokens[0]
    if (!execPath) {
      return null
    }
    const launchArgs = serializeLaunchArgs(execTokens.slice(1))
    const iconPath = iconName
      ? await findIconPath(iconName, process.env, os.homedir(), iconIndex)
      : ''
    const stats = await fs.stat(desktopFilePath)
    const stableId = resolveDesktopStableId(desktopFilePath, rootDir)

    return {
      name,
      path: execPath,
      icon: iconPath ? `file://${iconPath}` : '',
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

export async function getApps(): Promise<AppInfo[]> {
  const roots = resolveApplicationRoots()
  const [nestedDesktopEntries, iconIndex] = await Promise.all([
    Promise.all(
      roots.map(async (root) => {
        const files = await findDesktopFiles(root)
        return files.map((file) => ({ file, root }))
      })
    ),
    buildIconIndex()
  ])
  const allDesktopEntries = nestedDesktopEntries.flat()

  const appInfoPromises = allDesktopEntries.map(({ file, root }) =>
    parseDesktopFile(file, root, iconIndex)
  )
  const results = await Promise.all(appInfoPromises)

  return results.filter((app): app is AppInfo => app !== null)
}

export async function getAppInfo(filePath: string): Promise<AppInfo | null> {
  if (!filePath.endsWith('.desktop')) {
    // On Linux, we are primarily interested in .desktop files.
    // The watcher might pick up other changes which we can ignore.
    return null
  }
  return parseDesktopFile(filePath)
}
