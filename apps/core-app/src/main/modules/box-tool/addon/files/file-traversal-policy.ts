import type { FileScanOptions } from '@talex-touch/utils/common/file-scan-constants'
import type { FileFilterReason } from '@talex-touch/utils/common/file-filter-service'
import fs from 'node:fs/promises'
import path from 'node:path'
import { CONTEXT_DEPENDENT_BLACKLISTED_DIRS } from '@talex-touch/utils/common/file-scan-constants'
import {
  fileFilterService,
  holdsProjectMarker,
  isLinkedWorktreeGitFile,
  isProjectMarker
} from '@talex-touch/utils/common/file-filter-service'

/** Additional Gradle/Android project markers not yet listed in shared scan constants. */
const EXTRA_PROJECT_MARKERS = new Set(['.gradle', 'gradlew', 'gradlew.bat', 'settings.gradle.kts'])

/**
 * Unambiguous Gradle/Android build-tool output subdirectories directly under a `build/` directory.
 * Matched case-insensitively on consecutive path segments so build storms (and `gradlew clean`
 * unlink bursts where sibling markers may disappear) are dropped with zero disk I/O, while
 * personal folders such as `~/Documents/build/note.txt` or `~/Documents/build/2026/report.pdf`
 * remain observable.
 */
const UNCONDITIONAL_BUILD_CHILD_DIRS = new Set([
  'intermediates',
  'test-results',
  'generated',
  'tmp',
  'outputs',
  'kotlin',
  'ksp',
  'kapt',
  'jacoco'
])

const UNCONDITIONAL_BUILD_REPORT_DIRS = new Set([
  'tests',
  'androidtests',
  'lint',
  'jacoco',
  'checkstyle',
  'ktlint',
  'detekt',
  'spotbugs',
  'pmd',
  'problems',
  'profile',
  'configuration-cache'
])

export function isExtendedProjectMarker(entryName: string): boolean {
  return isProjectMarker(entryName) || EXTRA_PROJECT_MARKERS.has(entryName.toLowerCase())
}

export function holdsExtendedProjectMarker(
  directoryPath: string,
  entryNames: readonly string[]
): boolean {
  if (holdsProjectMarker(directoryPath, entryNames)) return true
  if (!entryNames.some((entry) => EXTRA_PROJECT_MARKERS.has(entry.toLowerCase()))) return false
  // Reuse the shared home/root project-search boundary rule without reading home directories.
  return holdsProjectMarker(directoryPath, ['.git'])
}

function isBuildOutputChildMatch(segments: readonly string[], buildIndex: number): boolean {
  const child = segments[buildIndex + 1]?.toLowerCase()
  if (!child) return false
  if (UNCONDITIONAL_BUILD_CHILD_DIRS.has(child)) return true
  if (
    child === 'reports' &&
    buildIndex + 2 < segments.length &&
    UNCONDITIONAL_BUILD_REPORT_DIRS.has(segments[buildIndex + 2]!.toLowerCase())
  ) {
    return true
  }
  return false
}

/**
 * Returns the parent directory of each `build/` segment in `targetPath` whose immediate child
 * matches a Gradle/Android build-output subtree. Callers must gate exclusion on project evidence
 * (live or retained during cleanup) so personal folders such as `~/Documents/build/outputs` or
 * `~/Documents/build/tmp` are never dropped.
 */
export function findBuildOutputParentDirectories(targetPath: string): string[] {
  const normalized = targetPath.trim().replace(/\\/g, '/')
  const isPosixAbsolute = normalized.startsWith('/')
  const segments = normalized.split('/').filter(Boolean)
  const parents: string[] = []

  for (let index = 0; index < segments.length - 1; index += 1) {
    if (segments[index]!.toLowerCase() !== 'build') continue
    if (!isBuildOutputChildMatch(segments, index)) continue
    const parentSegments = segments.slice(0, index)
    if (parentSegments.length === 0) {
      parents.push(isPosixAbsolute ? '/' : '.')
    } else {
      parents.push(isPosixAbsolute ? `/${parentSegments.join('/')}` : parentSegments.join('/'))
    }
  }
  return parents
}

/**
 * Same as {@link findBuildOutputParentDirectories}, restricted strictly to `build/` segments
 * below `rootPath` so an explicitly registered watch root inside `build/generated` stays exempt.
 */
export function findBuildOutputParentDirectoriesBelowRoot(
  targetPath: string,
  rootPath: string
): string[] {
  const relativePath = path.relative(rootPath, targetPath)
  if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    return []
  }
  const segments = relativePath.replace(/\\/g, '/').split('/').filter(Boolean)
  const parents: string[] = []

  for (let index = 0; index < segments.length - 1; index += 1) {
    if (segments[index]!.toLowerCase() !== 'build') continue
    if (!isBuildOutputChildMatch(segments, index)) continue
    parents.push(index === 0 ? rootPath : path.join(rootPath, ...segments.slice(0, index)))
  }
  return parents
}

export function isBuildOutputSubtreePath(targetPath: string): boolean {
  return findBuildOutputParentDirectories(targetPath).length > 0
}

async function isInsideProjectExtended(
  directoryPath: string,
  readdir: (directoryPath: string) => Promise<string[]>,
  isKnownProjectDirectory?: (directoryPath: string) => boolean
): Promise<boolean> {
  let current = directoryPath
  while (holdsProjectMarker(current, ['.git'])) {
    let names: string[] | null = null
    try {
      names = await readdir(current)
    } catch {
      // unreadable or unlinked during cleanup: fall back to retained project evidence
    }
    if (names !== null) {
      if (holdsExtendedProjectMarker(current, names)) return true
    } else if (isKnownProjectDirectory?.(current)) {
      return true
    }
    const parent = path.dirname(current)
    if (parent === current) return false
    current = parent
  }
  return false
}

/**
 * One level of the file index's directory rule. Context-dependent names such as `build` and
 * `dist` are excluded only inside a project: a marker beside them or in a folder further up.
 * Unconditional names need no directory read. Kept in a worker-safe module because the
 * full-scan worker cannot import Electron-facing utils.
 */
export async function getDirectoryLevelExclusionReason(
  directoryPath: string,
  readdir: (directoryPath: string) => Promise<string[]> = (target) => fs.readdir(target),
  options?: FileScanOptions
): Promise<FileFilterReason | null> {
  const directoryName = path.basename(directoryPath).toLowerCase()
  let siblingNames: string[] | undefined = []
  let insideProject = false
  if (CONTEXT_DEPENDENT_BLACKLISTED_DIRS.has(directoryName)) {
    const parentPath = path.dirname(directoryPath)
    try {
      siblingNames = await readdir(parentPath)
    } catch {
      siblingNames = undefined
    }
    if (siblingNames) {
      if (holdsExtendedProjectMarker(parentPath, siblingNames)) {
        insideProject = true
      } else {
        insideProject = await isInsideProjectExtended(path.dirname(parentPath), readdir)
      }
    }
  }
  return fileFilterService.getTraversalExclusionReason(directoryPath, options, {
    siblingNames,
    insideProject
  })
}

/**
 * `roots` adds the linked-worktree rule, which applies only below the root holding the file, as
 * in the scan: a root the user picked inside a worktree stays in.
 */
export async function getFileTraversalExclusionReason(
  filePath: string,
  readdir?: (directoryPath: string) => Promise<string[]>,
  roots?: readonly string[]
): Promise<FileFilterReason | null> {
  let directoryPath = path.dirname(filePath)
  while (true) {
    const reason = await getDirectoryLevelExclusionReason(directoryPath, readdir)
    if (reason) return reason

    const parent = path.dirname(directoryPath)
    if (parent === directoryPath) break
    directoryPath = parent
  }
  if (roots && (await findLinkedWorktreeRootBelow(filePath, roots))) return 'development-path'
  return null
}

/**
 * Whether this folder is a linked worktree: its `.git` is a file pointing into
 * `<repository>/worktrees/<name>` (`isLinkedWorktreeGitFile`). A `.git` folder fails the read.
 */
export async function isLinkedWorktreeRoot(
  directoryPath: string,
  readFile: (filePath: string) => Promise<string> = (target) => fs.readFile(target, 'utf8')
): Promise<boolean> {
  try {
    return isLinkedWorktreeGitFile(await readFile(path.join(directoryPath, '.git')))
  } catch {
    return false
  }
}

/** The linked worktree between `filePath` and the deepest of `roots` that holds it, if any. */
export async function findLinkedWorktreeRootBelow(
  filePath: string,
  roots: readonly string[],
  isWorktreeRoot: (directoryPath: string) => Promise<boolean> = (directoryPath) =>
    isLinkedWorktreeRoot(directoryPath)
): Promise<string | null> {
  return await findLinkedWorktreeHolding(path.dirname(filePath), roots, isWorktreeRoot)
}

export function findDeepestContainingRoot(
  directoryPath: string,
  roots: readonly string[]
): string | null {
  const normalized = directoryPath.length > 1 ? directoryPath.replace(/[\\/]+$/, '') : directoryPath
  let root: string | null = null
  for (const candidate of roots) {
    const trimmed = candidate.length > 1 ? candidate.replace(/[\\/]+$/, '') : candidate
    const prefix = trimmed.endsWith(path.sep) ? trimmed : `${trimmed}${path.sep}`
    const inside = normalized === trimmed || normalized.startsWith(prefix)
    if (inside && (root === null || trimmed.length > root.length)) root = trimmed
  }
  return root
}

/**
 * Directory-level traversal exclusion strictly below the deepest watch root holding
 * `directoryPath`. Mirrors `findLinkedWorktreeHolding`: a watch subtree walk starts at its scope
 * and checks neither its start nor the folders above it, so a scope inside a project's `build/`
 * or `dist/` directory must be refused before scanning or opening a read-worker sweep.
 */
export async function getDirectoryTraversalExclusionReasonBelowRoots(
  directoryPath: string,
  roots: readonly string[],
  readdir?: (directoryPath: string) => Promise<string[]>,
  options?: { isKnownProjectDirectory?: (directoryPath: string) => boolean }
): Promise<FileFilterReason | null> {
  const normalized = directoryPath.length > 1 ? directoryPath.replace(/[\\/]+$/, '') : directoryPath
  const root = findDeepestContainingRoot(normalized, roots)
  if (root === null) return null
  const resolvedReaddir = readdir ?? ((target: string) => fs.readdir(target))
  const buildParents = findBuildOutputParentDirectoriesBelowRoot(normalized, root)
  for (const buildParent of buildParents) {
    if (
      await isInsideProjectExtended(buildParent, resolvedReaddir, options?.isKnownProjectDirectory)
    ) {
      return 'development-path'
    }
  }
  const rootAlreadySystemPath =
    fileFilterService.getTraversalExclusionReason(root, undefined, { siblingNames: [] }) ===
    'system-path'
  const levelOptions: FileScanOptions | undefined = rootAlreadySystemPath
    ? { enableSystemPathFilter: false }
    : undefined
  let current = normalized
  while (current.length > root.length && current.startsWith(root)) {
    const reason = await getDirectoryLevelExclusionReason(current, readdir, levelOptions)
    if (reason) return reason
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

/**
 * As `findLinkedWorktreeRootBelow` for a directory, which may be the worktree itself. A walk
 * that starts below a root, such as a watched subtree, never checks its own start.
 */
export async function findLinkedWorktreeHolding(
  directoryPath: string,
  roots: readonly string[],
  isWorktreeRoot: (directoryPath: string) => Promise<boolean> = (target) =>
    isLinkedWorktreeRoot(target)
): Promise<string | null> {
  const normalized = directoryPath.length > 1 ? directoryPath.replace(/[\\/]+$/, '') : directoryPath
  const root = findDeepestContainingRoot(normalized, roots)
  if (root === null) return null
  let current = normalized
  while (current.length > root.length && current.startsWith(root)) {
    if (await isWorktreeRoot(current)) return current
    current = path.dirname(current)
  }
  return null
}

/**
 * The rule for a child of a root that a full scan walks as a unit of its own. Besides the
 * walker's per-level filter it refuses a linked worktree, because a walk never refuses the
 * folder it starts at.
 */
export async function getScanChildExclusionReason(
  directoryPath: string,
  context: { siblingNames: readonly string[] },
  isWorktreeRoot: (directoryPath: string) => Promise<boolean> = (target) =>
    isLinkedWorktreeRoot(target),
  readdir: (directoryPath: string) => Promise<string[]> = (target) => fs.readdir(target)
): Promise<FileFilterReason | null> {
  const directoryName = path.basename(directoryPath).toLowerCase()
  let insideProject = false
  if (CONTEXT_DEPENDENT_BLACKLISTED_DIRS.has(directoryName)) {
    const parentPath = path.dirname(directoryPath)
    if (holdsExtendedProjectMarker(parentPath, context.siblingNames)) {
      insideProject = true
    } else {
      insideProject = await isInsideProjectExtended(path.dirname(parentPath), readdir)
    }
  }
  return (
    fileFilterService.getTraversalExclusionReason(directoryPath, undefined, {
      ...context,
      insideProject
    }) ?? ((await isWorktreeRoot(directoryPath)) ? 'development-path' : null)
  )
}
