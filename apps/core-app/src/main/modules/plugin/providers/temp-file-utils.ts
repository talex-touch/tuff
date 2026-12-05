import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const INSTALLER_TEMP_FILE_PREFIX = 'talex-plugin-'
const INSTALLER_TEMP_FILE_PATTERN = /^talex-plugin-\d+-[a-f0-9]{12}(?:\.[a-z0-9._-]+)?$/i

function normalizeComparablePath(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function isInstallerManagedTempFile(filePath: string): boolean {
  if (!filePath) return false
  const resolvedFile = path.resolve(filePath)
  const baseName = path.basename(resolvedFile)
  if (!INSTALLER_TEMP_FILE_PATTERN.test(baseName)) {
    return false
  }

  const parentDir = path.dirname(resolvedFile)
  const candidateTmpDirs = new Set<string>([normalizeComparablePath(os.tmpdir())])
  try {
    candidateTmpDirs.add(normalizeComparablePath(fs.realpathSync(os.tmpdir())))
  } catch {
    // Ignore when tmpdir realpath cannot be resolved
  }

  if (candidateTmpDirs.has(normalizeComparablePath(parentDir))) {
    return true
  }

  try {
    return candidateTmpDirs.has(normalizeComparablePath(fs.realpathSync(parentDir)))
  } catch {
    return false
  }
}
