import type { AppLocale, LocalizedTextValue } from '@talex-touch/utils/i18n'
import type { IPluginFeature, ITouchPlugin } from '@talex-touch/utils/plugin'
import type { FeatureSearchToken } from '@talex-touch/utils/search'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import v8 from 'node:v8'
import {
  buildFeatureSearchTokens,
  buildPluginEntitySearchTokens
} from './adapters/feature-search-tokens'

export const PLUGINS_INDEX_FILENAME = 'plugins-index.v1.v8'
const PLUGINS_INDEX_CACHE_DIR = '.cache'
const PLUGINS_INDEX_SCHEMA_VERSION = 1

export interface CompiledPluginPermissionsSnapshot {
  required: string[]
  optional: string[]
  reasons: Record<string, string>
  localizedReasons: Record<string, LocalizedTextValue>
}

export interface CompiledPluginIndexEntry {
  folderName: string
  dirMtimeMs: number
  manifestMtimeMs: number
  manifestSize: number
  indexMtimeMs: number
  packageMtimeMs: number
  hasReadme: boolean
  runtimeDriftHealthy: boolean
  manifest: Record<string, unknown>
  displayName: string
  description: string
  declaredPermissions?: CompiledPluginPermissionsSnapshot
  entitySearchTokens: FeatureSearchToken[]
  featureSearchTokensById: Record<string, FeatureSearchToken[]>
}

export interface PluginsManifestIndexSnapshot {
  version: number
  locale: AppLocale
  platform: NodeJS.Platform
  entries: Record<string, CompiledPluginIndexEntry>
}

interface PluginDirStatFingerprint {
  dirMtimeMs: number
  manifestMtimeMs: number
  manifestSize: number
  indexMtimeMs: number
  packageMtimeMs: number
}

function statMtimeMs(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs
  } catch {
    return -1
  }
}

export function readPluginDirFingerprint(pluginDir: string): PluginDirStatFingerprint | null {
  try {
    const dirStat = fs.statSync(pluginDir)
    const manifestStat = fs.statSync(path.join(pluginDir, 'manifest.json'))
    return {
      dirMtimeMs: dirStat.mtimeMs,
      manifestMtimeMs: manifestStat.mtimeMs,
      manifestSize: manifestStat.size,
      indexMtimeMs: statMtimeMs(path.join(pluginDir, 'index.js')),
      packageMtimeMs: statMtimeMs(path.join(pluginDir, 'package.json'))
    }
  } catch {
    return null
  }
}

function isValidSnapshot(
  value: unknown,
  expectedLocale: AppLocale,
  expectedPlatform: NodeJS.Platform
): value is PluginsManifestIndexSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const candidate = value as Partial<PluginsManifestIndexSnapshot>
  return (
    candidate.version === PLUGINS_INDEX_SCHEMA_VERSION &&
    candidate.locale === expectedLocale &&
    candidate.platform === expectedPlatform &&
    Boolean(candidate.entries) &&
    typeof candidate.entries === 'object' &&
    !Array.isArray(candidate.entries)
  )
}

/**
 * Single-file V8 binary snapshot cache for compiled plugin manifests, localized strings,
 * permissions, and precomputed Pinyin/search tokens (`plugins-index.v1.v8`).
 */
export class PluginManifestIndex {
  readonly indexPath: string
  private readonly locale: AppLocale
  private readonly platform: NodeJS.Platform
  private entries = new Map<string, CompiledPluginIndexEntry>()
  private dirty = false
  private loaded = false

  constructor(pluginRootDir: string, options: { locale: AppLocale; platform?: NodeJS.Platform }) {
    this.indexPath = path.join(pluginRootDir, PLUGINS_INDEX_CACHE_DIR, PLUGINS_INDEX_FILENAME)
    this.locale = options.locale
    this.platform = options.platform ?? process.platform
  }

  /**
   * Loads the precompiled binary index from disk once. Silently degrades to empty on missing
   * file, schema/locale mismatch, or corrupted data.
   */
  loadSync(): boolean {
    this.loaded = true
    this.entries.clear()
    this.dirty = false
    try {
      const buffer = fs.readFileSync(this.indexPath)
      const parsed: unknown = v8.deserialize(buffer)
      if (!isValidSnapshot(parsed, this.locale, this.platform)) {
        return false
      }
      for (const [folderName, entry] of Object.entries(parsed.entries)) {
        if (entry && typeof entry === 'object' && entry.folderName === folderName) {
          this.entries.set(folderName, entry)
        }
      }
      return true
    } catch {
      return false
    }
  }

  /**
   * Returns a validated cached entry when directory, manifest, index.js, and package.json
   * stats all match and the plugin is not running in dev-source mode.
   */
  getValidEntry(folderName: string, pluginDir: string): CompiledPluginIndexEntry | null {
    if (!this.loaded) {
      this.loadSync()
    }
    const entry = this.entries.get(folderName)
    if (!entry) {
      return null
    }
    const manifestDev = (entry.manifest as { dev?: { enable?: unknown; source?: unknown } })?.dev
    if (manifestDev?.enable === true && manifestDev?.source === true) {
      return null
    }
    const fingerprint = readPluginDirFingerprint(pluginDir)
    if (!fingerprint) {
      return null
    }
    if (
      entry.dirMtimeMs !== fingerprint.dirMtimeMs ||
      entry.manifestMtimeMs !== fingerprint.manifestMtimeMs ||
      entry.manifestSize !== fingerprint.manifestSize ||
      entry.indexMtimeMs !== fingerprint.indexMtimeMs ||
      entry.packageMtimeMs !== fingerprint.packageMtimeMs
    ) {
      return null
    }
    return entry
  }

  /**
   * Records a freshly loaded plugin into the in-memory index and precomputes Pinyin/search
   * tokens for the plugin entity and all of its manifest features.
   */
  recordPlugin(params: {
    folderName: string
    pluginDir: string
    manifest: Record<string, unknown>
    plugin: Pick<
      ITouchPlugin,
      'name' | 'displayName' | 'desc' | 'declaredPermissions' | 'features'
    > & {
      hasReadme?: boolean
      precomputedEntitySearchTokens?: FeatureSearchToken[]
    }
    runtimeDriftHealthy: boolean
  }): CompiledPluginIndexEntry | null {
    const fingerprint = readPluginDirFingerprint(params.pluginDir)
    if (!fingerprint) {
      return null
    }

    const entitySearchTokens =
      params.plugin.precomputedEntitySearchTokens ?? buildPluginEntitySearchTokens(params.plugin)
    params.plugin.precomputedEntitySearchTokens = entitySearchTokens

    const featureSearchTokensById: Record<string, FeatureSearchToken[]> = {}
    for (const feature of params.plugin.features as IPluginFeature[]) {
      const tokens =
        Array.isArray(feature.searchTokens) &&
        feature.searchTokens.length > 0 &&
        typeof feature.searchTokens[0] === 'object'
          ? (feature.searchTokens as FeatureSearchToken[])
          : buildFeatureSearchTokens(feature)
      feature.searchTokens = tokens
      featureSearchTokensById[feature.id] = tokens
    }

    const declaredPermissions = params.plugin.declaredPermissions
      ? {
          required: [...params.plugin.declaredPermissions.required],
          optional: [...params.plugin.declaredPermissions.optional],
          reasons: { ...params.plugin.declaredPermissions.reasons },
          localizedReasons: {
            ...(params.plugin.declaredPermissions.localizedReasons ?? {})
          }
        }
      : undefined

    const entry: CompiledPluginIndexEntry = {
      folderName: params.folderName,
      dirMtimeMs: fingerprint.dirMtimeMs,
      manifestMtimeMs: fingerprint.manifestMtimeMs,
      manifestSize: fingerprint.manifestSize,
      indexMtimeMs: fingerprint.indexMtimeMs,
      packageMtimeMs: fingerprint.packageMtimeMs,
      hasReadme: Boolean(params.plugin.hasReadme),
      runtimeDriftHealthy: params.runtimeDriftHealthy,
      manifest: params.manifest,
      displayName: params.plugin.displayName || params.plugin.name,
      description: params.plugin.desc,
      declaredPermissions,
      entitySearchTokens,
      featureSearchTokensById
    }

    this.entries.set(params.folderName, entry)
    this.dirty = true
    return entry
  }

  /**
   * Removes entries for directories that no longer exist on disk.
   */
  pruneRemoved(activeFolderNames: ReadonlySet<string>): void {
    for (const key of this.entries.keys()) {
      if (!activeFolderNames.has(key)) {
        this.entries.delete(key)
        this.dirty = true
      }
    }
  }

  removeEntry(folderName: string): void {
    if (this.entries.delete(folderName)) {
      this.dirty = true
    }
  }

  getEntryCount(): number {
    return this.entries.size
  }

  isDirty(): boolean {
    return this.dirty
  }

  /**
   * Atomically flushes the compiled binary snapshot to disk if modified.
   */
  async flushIfDirty(): Promise<boolean> {
    if (!this.dirty) {
      return false
    }
    const snapshot: PluginsManifestIndexSnapshot = {
      version: PLUGINS_INDEX_SCHEMA_VERSION,
      locale: this.locale,
      platform: this.platform,
      entries: Object.fromEntries(this.entries.entries())
    }
    const serialized = v8.serialize(snapshot)
    const dir = path.dirname(this.indexPath)
    const tempPath = `${this.indexPath}.tmp-${process.pid}-${Date.now()}`
    try {
      await fsp.mkdir(dir, { recursive: true })
      await fsp.writeFile(tempPath, serialized)
      await fsp.rename(tempPath, this.indexPath)
      this.dirty = false
      return true
    } catch {
      await fsp.rm(tempPath, { force: true }).catch(() => undefined)
      return false
    }
  }
}
