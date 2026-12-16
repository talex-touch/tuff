import type { IPluginDev } from '@talex-touch/utils/plugin'
import { createHash, timingSafeEqual } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { app } from 'electron'
import type { PluginRuntimeTier } from './plugin-runtime-host'

export interface ResolvePluginRuntimeTierOptions {
  readonly pluginName: string
  readonly pluginPath: string
  readonly dev?: Partial<IPluginDev> | null
  readonly scriptContent: string
  /** Optional override for bundled official plugin seed root (primarily for testing). */
  readonly seedRoot?: string
}

const SAFE_PLUGIN_SEGMENT_PATTERN = /^[A-Za-z0-9._@-]+$/

function sha256Buffer(data: Buffer | string): Buffer {
  return createHash('sha256').update(data).digest()
}

function hashesEqual(left: Buffer, right: Buffer): boolean {
  return left.length === right.length && timingSafeEqual(left, right)
}

function readRegularFileBytes(filePath: string): Buffer | null {
  try {
    const stat = lstatSync(filePath)
    if (!stat.isFile() || stat.isSymbolicLink()) return null
    return readFileSync(filePath)
  } catch {
    return null
  }
}

function isRegularDirectory(dirPath: string): boolean {
  try {
    const stat = lstatSync(dirPath)
    return stat.isDirectory() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

export function resolveDefaultOfficialPluginSeedRoot(): string | null {
  try {
    if (app?.isPackaged) {
      return process.resourcesPath ? path.join(process.resourcesPath, 'bundled-plugins') : null
    }
    const appPath = typeof app?.getAppPath === 'function' ? app.getAppPath() : ''
    if (!appPath) return null
    return path.join(appPath, 'resources', 'bundled-plugins')
  } catch {
    return null
  }
}

/**
 * Fail-closed runtime isolation tier classifier.
 *
 * - `'official-shared'` (Tier-2 multiplexed `tuff-official-plugin-host` with per-plugin hardened
 *   `vm.Context`): granted ONLY when the plugin is non-dev AND cryptographically bit-for-bit
 *   identical (SHA-256 of both `manifest.json` and the loaded prelude script) to a first-party
 *   bundled official plugin seed shipped with the application.
 * - `'isolated'` (Tier-1 dedicated OS `utilityProcess` with 128 MB heap cap): default for ALL
 *   third-party, dev, modified, symlinked, or unverified plugins.
 */
export function resolvePluginRuntimeTier(
  options: ResolvePluginRuntimeTierOptions
): PluginRuntimeTier {
  const { pluginName, pluginPath, dev, scriptContent } = options
  if (dev?.enable || dev?.source) {
    return 'isolated'
  }
  if (
    typeof pluginName !== 'string' ||
    pluginName.length < 1 ||
    pluginName.length > 128 ||
    !SAFE_PLUGIN_SEGMENT_PATTERN.test(pluginName) ||
    pluginName === '.' ||
    pluginName === '..'
  ) {
    return 'isolated'
  }
  if (typeof pluginPath !== 'string' || pluginPath.length < 1) {
    return 'isolated'
  }

  const seedRoot = options.seedRoot ?? resolveDefaultOfficialPluginSeedRoot()
  if (!seedRoot) {
    return 'isolated'
  }

  const seedPluginDir = path.join(seedRoot, pluginName)
  const resolvedSeedRoot = path.resolve(seedRoot)
  const resolvedSeedDir = path.resolve(seedPluginDir)
  if (!resolvedSeedDir.startsWith(`${resolvedSeedRoot}${path.sep}`)) {
    return 'isolated'
  }

  if (!isRegularDirectory(resolvedSeedDir) || !isRegularDirectory(pluginPath)) {
    return 'isolated'
  }

  const seedManifestBytes = readRegularFileBytes(path.join(resolvedSeedDir, 'manifest.json'))
  const localManifestBytes = readRegularFileBytes(path.join(pluginPath, 'manifest.json'))
  if (!seedManifestBytes || !localManifestBytes) {
    return 'isolated'
  }
  if (!hashesEqual(sha256Buffer(seedManifestBytes), sha256Buffer(localManifestBytes))) {
    return 'isolated'
  }

  // Verify the exact prelude script content being executed matches the bundled official seed.
  let entryRelativePath = 'index.js'
  try {
    const parsedManifest = JSON.parse(seedManifestBytes.toString('utf8')) as {
      name?: unknown
      main?: unknown
    }
    if (parsedManifest.name !== pluginName) {
      return 'isolated'
    }
    if (typeof parsedManifest.main === 'string' && parsedManifest.main.trim().length > 0) {
      const normalized = path.posix.normalize(parsedManifest.main.trim().replace(/\\/g, '/'))
      if (
        normalized.startsWith('/') ||
        normalized.startsWith('../') ||
        normalized === '..' ||
        normalized.includes('\0')
      ) {
        return 'isolated'
      }
      entryRelativePath = normalized
    }
  } catch {
    return 'isolated'
  }

  const seedScriptPath = path.resolve(resolvedSeedDir, entryRelativePath)
  if (!seedScriptPath.startsWith(`${resolvedSeedDir}${path.sep}`)) {
    return 'isolated'
  }
  const seedScriptBytes = readRegularFileBytes(seedScriptPath)
  if (!seedScriptBytes) {
    // Allow official manifest-only plugins with empty prelude when neither has a script file.
    if (scriptContent === '') {
      const localScriptPath = path.resolve(pluginPath, entryRelativePath)
      if (!readRegularFileBytes(localScriptPath)) {
        return 'official-shared'
      }
    }
    return 'isolated'
  }

  const runtimeScriptHash = sha256Buffer(Buffer.from(scriptContent, 'utf8'))
  const seedScriptHash = sha256Buffer(seedScriptBytes)
  if (!hashesEqual(runtimeScriptHash, seedScriptHash)) {
    return 'isolated'
  }

  return 'official-shared'
}
