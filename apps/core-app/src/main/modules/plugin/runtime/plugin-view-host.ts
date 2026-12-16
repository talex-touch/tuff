import type { TalexTouch } from '@talex-touch/utils'
import type { PluginWindowOptions } from '@talex-touch/utils/transport/events/types'
import type { PluginViewSecurityProfile } from './plugin-view-security-profile'
import { createHash } from 'node:crypto'
import path from 'node:path'
import * as electron from 'electron'
import {
  buildPluginViewBootstrapArgument,
  PLUGIN_VIEW_BRIDGE_VERSION
} from '../../../../shared/plugin-view-bridge'
import { buildWindowWebPreferences } from '../../../core/window-security-profile'

interface PluginViewHostPlugin {
  name: string
  version?: string
  sdkapi?: number
  _uniqueChannelKey: string
}

export interface PluginViewWebPreferenceOptions {
  plugin: PluginViewHostPlugin
  themeStyle: unknown
  source: string
  overrides?: Electron.WebPreferences
}

function resolvePluginViewPreloadPath(): string {
  return path.join(__dirname, '..', 'preload', 'plugin-view.js')
}

/**
 * Deterministic per-plugin Electron partition enabling persistent V8 bytecode & HTTP caching
 * while preserving 100% storage/cookie/origin isolation between distinct plugins.
 * Cleared cleanly on plugin uninstall via `clearPluginViewPartitionStorage(pluginId)`.
 */
export function buildPluginViewPartition(pluginId: string): string {
  const normalized = pluginId.trim()
  const hash = createHash('sha256').update(normalized).digest('hex')
  return `persist:tuff-plugin-${hash}`
}

/**
 * Clears all persisted Electron session storage and HTTP/V8 bytecode cache for a plugin's
 * deterministic partition. Invoked during plugin uninstall/data disposition.
 */
export async function clearPluginViewPartitionStorage(pluginId: string): Promise<void> {
  const normalized = pluginId.trim()
  if (!normalized) return
  let sessionApi: typeof electron.session | undefined
  try {
    sessionApi = electron.session
  } catch {
    return
  }
  if (!sessionApi || typeof sessionApi.fromPartition !== 'function') return
  const partition = buildPluginViewPartition(normalized)
  const partitionSession = sessionApi.fromPartition(partition)
  if (!partitionSession) return
  await Promise.all([
    typeof partitionSession.clearStorageData === 'function'
      ? partitionSession.clearStorageData()
      : Promise.resolve(),
    typeof partitionSession.clearCache === 'function'
      ? partitionSession.clearCache()
      : Promise.resolve()
  ])
}

function stripHostControlledPreferences(
  overrides: Electron.WebPreferences | undefined
): Electron.WebPreferences {
  const safe = { ...(overrides ?? {}) }
  delete safe.preload
  delete safe.partition
  delete safe.additionalArguments
  return safe
}

export function buildPluginViewWebPreferences(
  profile: PluginViewSecurityProfile,
  options: PluginViewWebPreferenceOptions
): Electron.WebPreferences {
  const safeOverrides = stripHostControlledPreferences(options.overrides)
  const partition = buildPluginViewPartition(options.plugin.name)
  const bootstrapArgument = buildPluginViewBootstrapArgument({
    bridgeVersion: PLUGIN_VIEW_BRIDGE_VERSION,
    plugin: {
      name: options.plugin.name,
      version: options.plugin.version,
      sdkapi: options.plugin.sdkapi
    },
    config: {
      themeStyle: options.themeStyle ?? {}
    }
  })

  // Forwarded rather than hard-coded: the caller resolves this through
  // resolvePluginViewSecurityProfile, and pinning it here made that resolution decorative (#792).
  return buildWindowWebPreferences(profile, {
    ...safeOverrides,
    partition,
    preload: resolvePluginViewPreloadPath(),
    additionalArguments: [bootstrapArgument]
  })
}

export function buildPublicPluginWindowOptions(
  options: PluginWindowOptions,
  webPreferences: Electron.WebPreferences
): TalexTouch.TouchWindowConstructorOptions {
  const { visible = true, ...browserWindowOptions } = options
  return {
    ...browserWindowOptions,
    show: false,
    autoShow: visible,
    webPreferences
  }
}
