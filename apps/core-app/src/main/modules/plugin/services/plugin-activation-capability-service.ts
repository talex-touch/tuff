import process from 'node:process'
import type { ITuffIcon } from '@talex-touch/utils'
import type { LocalizedTextValue } from '@talex-touch/utils/i18n'
import type { IPlatform } from '@talex-touch/utils/plugin'
import { normalizePermissionId } from '@talex-touch/utils/permission'
import type { PluginActivationIdentity } from '@talex-touch/utils/transport/main'
import * as privileges from '../../../../shared/privileged-plugins'
import { getLocale } from '../../../utils/i18n-helper'
import { getPermissionModule } from '../../permission'
import type { PluginFeature } from '../plugin-feature'
import {
  createPluginClassicUtilityCapabilityBundle,
  type PluginClassicUtilityCapabilityBundle,
  type TouchPluginRuntimeCapabilities
} from '../plugin-runtime-capabilities'
import {
  createPluginBatchRenameFilesystemCapability,
  type PluginBatchRenameFilesystemCapability
} from '../host/plugin-filesystem-capabilities'
import type { PluginHostCapabilityDefinition } from '../host/plugin-host-capabilities'
import type {
  PluginRuntimeSnapshot,
  PluginRuntimeSnapshotValue
} from '../host/plugin-runtime-service'

export interface PluginRuntimeSnapshotSource {
  name: string
  displayName?: string
  localizedName?: LocalizedTextValue
  localizedDescription?: LocalizedTextValue
  version: string
  desc: string
  category?: string
  icon: ITuffIcon
  platforms: IPlatform
  sdkapi?: number
  declaredPermissions?: {
    required: string[]
    optional: string[]
  }
  features: ReadonlyArray<PluginFeature>
}

export function buildPluginRuntimeSnapshot(
  source: PluginRuntimeSnapshotSource,
  options: {
    platform?: NodeJS.Platform
    arch?: NodeJS.Architecture
    getLocale?: () => string
  } = {}
): PluginRuntimeSnapshot {
  const resolveLocale = options.getLocale ?? getLocale
  const snapshotIcon = (icon: ITuffIcon): Record<string, PluginRuntimeSnapshotValue> => ({
    type: icon.type,
    ...(icon.type === 'file' ? {} : { value: icon.value }),
    ...(icon.status === undefined ? {} : { status: icon.status }),
    ...(icon.color === undefined ? {} : { color: icon.color }),
    ...(icon.colorful === undefined ? {} : { colorful: icon.colorful })
  })
  const manifest = JSON.parse(
    JSON.stringify({
      name: source.name,
      displayName: source.displayName,
      localizedName: source.localizedName,
      localizedDescription: source.localizedDescription,
      version: source.version,
      desc: source.desc,
      category: source.category,
      icon: snapshotIcon(source.icon),
      platforms: source.platforms,
      sdkapi: source.sdkapi,
      declaredPermissions: source.declaredPermissions
        ? {
            required: [...source.declaredPermissions.required],
            optional: [...source.declaredPermissions.optional]
          }
        : undefined,
      features: source.features.map((feature) => ({
        id: feature.id,
        name: feature.name,
        desc: feature.desc,
        icon: snapshotIcon(feature.icon),
        keywords: feature.keywords,
        push: feature.push,
        platform: feature.platform,
        interaction: feature.interaction
          ? {
              type: feature.interaction.type,
              rendererFeatureId: feature.interaction.rendererFeatureId,
              showInput: feature.interaction.showInput,
              allowInput: feature.interaction.allowInput,
              sendMode: feature.interaction.sendMode,
              forceMax: feature.interaction.forceMax
            }
          : undefined,
        priority: feature.priority,
        experimental: feature.experimental,
        acceptedInputTypes: feature.acceptedInputTypes
      }))
    })
  ) as Record<string, PluginRuntimeSnapshotValue>
  return Object.freeze({
    platform: options.platform ?? process.platform,
    arch: options.arch ?? process.arch,
    // The app display language, so it agrees with plugin.language rather than the OS locale.
    locale: resolveLocale(),
    manifest: Object.freeze(manifest)
  })
}

export interface PluginActivationCapabilityManagerDeps {
  getPluginName: () => string
  getSdkApi: () => number | undefined
  getDeclaredPermissions: () => { required: string[]; optional: string[] } | undefined
  getActivationIdentity: () => PluginActivationIdentity
  getCapabilities: () => TouchPluginRuntimeCapabilities | null
  platform?: NodeJS.Platform
  hasPermission?: (pluginName: string, permissionId: string, sdkapi: number) => boolean
}

export interface PluginActivationCapabilitySession {
  readonly definitions: readonly PluginHostCapabilityDefinition[]
  readonly closeResources?: () => Promise<void>
}

interface ClosableCapability {
  close: () => Promise<void>
}

function createUnavailableCapabilityError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code })
}

/**
 * Manages per-activation host capability creation, retention, and deterministic teardown for
 * `TouchPlugin`. Keeps capability slots synchronized between activation and disable/crash paths.
 */
export class PluginActivationCapabilityManager {
  private readonly retained = new Map<string, ClosableCapability>()

  constructor(private readonly deps: PluginActivationCapabilityManagerDeps) {}

  public get batchRenameFilesystem(): PluginBatchRenameFilesystemCapability | null {
    return (
      (this.retained.get('batchRenameFilesystem') as
        | PluginBatchRenameFilesystemCapability
        | undefined) ?? null
    )
  }

  public get classicUtilityBundle(): PluginClassicUtilityCapabilityBundle | null {
    return (
      (this.retained.get('classicUtility') as PluginClassicUtilityCapabilityBundle | undefined) ??
      null
    )
  }

  private canUse(capability: privileges.PrivilegedPluginCapability): boolean {
    return privileges.isHostCapabilityPermitted(
      capability,
      this.deps.getDeclaredPermissions(),
      this.deps.getSdkApi()
    )
  }

  private declaresPermission(permissionId: string): boolean {
    const declared = this.deps.getDeclaredPermissions()
    const normalized = normalizePermissionId(permissionId)
    return [...(declared?.required ?? []), ...(declared?.optional ?? [])].some(
      (item) => normalizePermissionId(item) === normalized
    )
  }

  private createBatchRenameFilesystem(
    activation: PluginActivationIdentity
  ): PluginBatchRenameFilesystemCapability | null {
    if (!this.canUse('batchRenameFilesystem')) return null
    return createPluginBatchRenameFilesystemCapability({
      activation,
      platform: this.deps.platform ?? process.platform,
      resolveCurrentActivation: () => this.deps.getActivationIdentity(),
      hasPermission: (_pluginName, permissionId) => {
        const sdkapi = this.deps.getSdkApi()
        if (typeof sdkapi !== 'number') return false
        const declaredPermissions = this.deps.getDeclaredPermissions()
        const declared = [
          ...(declaredPermissions?.required ?? []),
          ...(declaredPermissions?.optional ?? [])
        ].includes(permissionId)
        if (!declared) return false
        if (this.deps.hasPermission) {
          return this.deps.hasPermission(this.deps.getPluginName(), permissionId, sdkapi)
        }
        try {
          return (
            getPermissionModule()
              ?.getStore()
              .hasPermission(this.deps.getPluginName(), permissionId, sdkapi) === true
          )
        } catch {
          return false
        }
      }
    })
  }

  private resolveRequiredFactory<K extends keyof TouchPluginRuntimeCapabilities>(
    key: K,
    unavailableCode: string
  ): NonNullable<TouchPluginRuntimeCapabilities[K]> {
    const factory = this.deps.getCapabilities()?.[key] ?? null
    if (!factory) {
      throw createUnavailableCapabilityError(unavailableCode)
    }
    return factory as NonNullable<TouchPluginRuntimeCapabilities[K]>
  }

  public activate(activation: PluginActivationIdentity): PluginActivationCapabilitySession {
    const capabilities = this.deps.getCapabilities()
    const filesystemCapability = this.createBatchRenameFilesystem(activation)
    const browserOpenCapability = this.canUse('browserOpen')
      ? this.resolveRequiredFactory(
          'browserOpen',
          'PLUGIN_BROWSER_OPEN_CAPABILITY_UNAVAILABLE'
        )(activation)
      : null
    const browserDataCapability = this.canUse('browserData')
      ? this.resolveRequiredFactory(
          'browserData',
          'PLUGIN_BROWSER_DATA_CAPABILITY_UNAVAILABLE'
        )(activation)
      : null
    const intelligenceCapability = this.declaresPermission('intelligence.basic')
      ? this.resolveRequiredFactory(
          'intelligence',
          'PLUGIN_INTELLIGENCE_CAPABILITY_UNAVAILABLE'
        )(activation)
      : null
    const intelligenceContextCapability = this.declaresPermission('intelligence.context')
      ? this.resolveRequiredFactory(
          'intelligenceContext',
          'PLUGIN_INTELLIGENCE_CONTEXT_CAPABILITY_UNAVAILABLE'
        )(activation)
      : null
    const snipasteProcessCapability = this.canUse('snipasteProcess')
      ? this.resolveRequiredFactory(
          'snipasteProcess',
          'PLUGIN_SNIPASTE_PROCESS_CAPABILITY_UNAVAILABLE'
        )(activation)
      : null
    const systemActionTiers: Array<'basic' | 'advanced'> = []
    if (this.canUse('systemActionsBasic')) systemActionTiers.push('basic')
    if (this.canUse('systemActionsAdvanced')) systemActionTiers.push('advanced')
    const systemActionCapability =
      systemActionTiers.length > 0
        ? this.resolveRequiredFactory(
            'systemAction',
            'PLUGIN_SYSTEM_ACTION_CAPABILITY_UNAVAILABLE'
          )(activation, systemActionTiers)
        : null
    const windowManagerCapability = this.canUse('windowManager')
      ? this.resolveRequiredFactory(
          'windowManager',
          'PLUGIN_WINDOW_MANAGER_CAPABILITY_UNAVAILABLE'
        )(activation)
      : null
    const windowPresetCapability = this.canUse('windowPresets')
      ? this.resolveRequiredFactory(
          'windowPreset',
          'PLUGIN_WINDOW_PRESET_CAPABILITY_UNAVAILABLE'
        )(activation)
      : null
    const workspaceScriptCapability = this.canUse('workspaceScripts')
      ? this.resolveRequiredFactory(
          'workspaceScript',
          'PLUGIN_WORKSPACE_SCRIPT_CAPABILITY_UNAVAILABLE'
        )(activation)
      : null
    const classicUtilityCapabilities = createPluginClassicUtilityCapabilityBundle(
      this.deps.getDeclaredPermissions(),
      this.deps.getSdkApi(),
      activation,
      capabilities
    )

    const retainedEntries: Array<[string, ClosableCapability | null]> = [
      ['batchRenameFilesystem', filesystemCapability],
      ['browserOpen', browserOpenCapability],
      ['browserData', browserDataCapability],
      ['snipasteProcess', snipasteProcessCapability],
      ['windowManager', windowManagerCapability],
      ['windowPreset', windowPresetCapability],
      ['workspaceScript', workspaceScriptCapability],
      ['classicUtility', classicUtilityCapabilities]
    ]

    const activeRetained: Array<[string, ClosableCapability]> = []
    for (const [slot, resource] of retainedEntries) {
      if (resource) {
        this.retained.set(slot, resource)
        activeRetained.push([slot, resource])
      } else {
        this.retained.delete(slot)
      }
    }

    const closeResources =
      activeRetained.length > 0
        ? async (): Promise<void> => {
            const failures: unknown[] = []
            for (const [slot, resource] of activeRetained) {
              try {
                await resource.close()
                if (this.retained.get(slot) === resource) {
                  this.retained.delete(slot)
                }
              } catch (error) {
                failures.push(error)
              }
            }
            if (failures.length > 0) {
              throw new AggregateError(failures, 'PLUGIN_ACTIVATION_RESOURCE_CLOSE_FAILED')
            }
          }
        : undefined

    const definitions = Object.freeze([
      ...(filesystemCapability ? filesystemCapability.definitions : []),
      ...(browserOpenCapability ? browserOpenCapability.definitions : []),
      ...(browserDataCapability ? browserDataCapability.definitions : []),
      ...(intelligenceCapability ? intelligenceCapability.definitions : []),
      ...(intelligenceContextCapability ? intelligenceContextCapability.definitions : []),
      ...(snipasteProcessCapability ? snipasteProcessCapability.definitions : []),
      ...(systemActionCapability ? systemActionCapability.definitions : []),
      ...(windowManagerCapability ? windowManagerCapability.definitions : []),
      ...(windowPresetCapability ? windowPresetCapability.definitions : []),
      ...(workspaceScriptCapability ? workspaceScriptCapability.definitions : []),
      ...(classicUtilityCapabilities?.definitions ?? [])
    ])

    return {
      definitions,
      closeResources
    }
  }

  public async closeRetainedResources(): Promise<boolean> {
    let cleanupSucceeded = true
    for (const [slot, resource] of [...this.retained.entries()]) {
      try {
        await resource.close()
        if (this.retained.get(slot) === resource) {
          this.retained.delete(slot)
        }
      } catch {
        cleanupSucceeded = false
      }
    }
    return cleanupSucceeded
  }
}
