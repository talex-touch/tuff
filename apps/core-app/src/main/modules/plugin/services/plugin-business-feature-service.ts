import path from 'node:path'
import type { ITuffIcon } from '@talex-touch/utils'
import type { TuffItem } from '@talex-touch/utils/core-box'
import type { IPluginDev } from '@talex-touch/utils/plugin'
import { PluginStatus } from '@talex-touch/utils/plugin'
import type { SearchProviderDescriptor } from '@talex-touch/utils/search'
import type { PluginActivationIdentity } from '@talex-touch/utils/transport/main'
import fse from 'fs-extra'
import { TuffIconImpl } from '../../../core/tuff-icon'
import { getBoxItemManager, type BoxItemManager } from '../../box-tool/item-sdk'
import type {
  PluginBusinessFeatureHost,
  PluginBusinessItemDto,
  PluginBusinessItemReplacement,
  PluginBusinessItemScope
} from '../host/plugin-business-capabilities'

export interface PluginBusinessFeatureBinding {
  readonly activation: PluginActivationIdentity
  readonly host: PluginBusinessFeatureHost
  readonly closeResources: () => Promise<void>
  readonly getOwnedItemForTransfer: (id: string) => TuffItem | undefined
  readonly releaseTransferredItem: (id: string, item: TuffItem) => void
}

export interface PluginBusinessFeatureOwner {
  readonly name: string
  readonly version: string
  readonly pluginPath: string
  readonly dev: IPluginDev
  readonly status: PluginStatus
  readonly searchProviders?: SearchProviderDescriptor[]
  matchesActivation: (activation: PluginActivationIdentity) => boolean
  enrichItemWithSource: (item: TuffItem, scope?: PluginBusinessItemScope) => TuffItem
  ensureRootResultsPermission: (action: string) => boolean
  isRootResultsProviderEnabled: (item: TuffItem) => boolean
  ensureRootResultsProviderEnabled: (action: string, item: TuffItem) => boolean
  getBoxItemManager?: () => BoxItemManager
  processItemIcon?: (item: TuffItem) => Promise<TuffItem>
}

export function getBusinessFeatureBindingKey(activation: PluginActivationIdentity): string {
  return `${activation.name}\u0000${activation.pluginInstanceId}\u0000${activation.activationGeneration}`
}

export function matchesExactBusinessActivation(
  left: PluginActivationIdentity,
  right: PluginActivationIdentity
): boolean {
  return (
    left.name === right.name &&
    left.pluginInstanceId === right.pluginInstanceId &&
    left.activationGeneration === right.activationGeneration &&
    left.key === right.key
  )
}

export function isContainedPluginFileIcon(
  pluginPath: string,
  requestedPath: string,
  icon: ITuffIcon
): boolean {
  if (icon.type !== 'file' || icon.status !== 'normal' || !icon.value) return false
  if (path.isAbsolute(requestedPath) || path.win32.isAbsolute(requestedPath)) return false
  try {
    const canonicalRoot = fse.realpathSync(pluginPath)
    const canonicalTarget = fse.realpathSync(path.resolve(pluginPath, requestedPath))
    const relative = path.relative(canonicalRoot, canonicalTarget)
    if (relative.startsWith('..') || path.isAbsolute(relative)) return false
    return fse.statSync(canonicalTarget).isFile()
  } catch {
    return false
  }
}

export async function processPluginBusinessItemIcon(
  pluginPath: string,
  dev: IPluginDev,
  item: TuffItem
): Promise<TuffItem> {
  const processedItem = { ...item }
  if (processedItem.icon?.type === 'file') {
    const icon = new TuffIconImpl(
      pluginPath,
      processedItem.icon.type,
      processedItem.icon.value,
      dev,
      processedItem.icon.colorful,
      processedItem.icon.color
    )
    await icon.init()
    processedItem.icon = {
      type: icon.type,
      value: icon.value,
      status: icon.status,
      color: icon.color,
      colorful: icon.colorful
    }
  }
  if (
    processedItem.render?.basic?.icon &&
    typeof processedItem.render.basic.icon === 'object' &&
    processedItem.render.basic.icon.type === 'file'
  ) {
    const basicIcon = processedItem.render.basic.icon
    const icon = new TuffIconImpl(
      pluginPath,
      basicIcon.type,
      basicIcon.value,
      dev,
      basicIcon.colorful,
      basicIcon.color
    )
    await icon.init()
    processedItem.render = {
      ...processedItem.render,
      basic: {
        ...processedItem.render.basic,
        icon: {
          type: icon.type,
          value: icon.value,
          status: icon.status,
          color: icon.color,
          colorful: icon.colorful
        }
      }
    }
  }
  return processedItem
}

/**
 * Owns activation-scoped BoxItem ownership tracking, replacement transfers, and teardown for
 * isolated plugin business capabilities.
 */
export class PluginBusinessFeatureRegistry {
  private readonly bindings = new Map<string, PluginBusinessFeatureBinding>()

  constructor(private readonly owner: PluginBusinessFeatureOwner) {}

  private assertActivation(activation: PluginActivationIdentity, signal: AbortSignal): void {
    if (signal.aborted) {
      throw Object.assign(new Error('PLUGIN_HOST_CAPABILITY_CANCELLED'), {
        code: 'PLUGIN_HOST_CAPABILITY_CANCELLED'
      })
    }
    if (
      !this.owner.matchesActivation(activation) ||
      ![PluginStatus.LOADING, PluginStatus.ENABLED, PluginStatus.ACTIVE].includes(this.owner.status)
    ) {
      throw Object.assign(new Error('PLUGIN_RUNTIME_ACTIVATION_STALE'), {
        code: 'PLUGIN_RUNTIME_ACTIVATION_STALE'
      })
    }
  }

  private ownsLegacyBusinessItem(item: TuffItem): boolean {
    const providerId =
      typeof item.meta?.searchProviderId === 'string' ? item.meta.searchProviderId : undefined
    return Boolean(
      item.meta?.pluginName === this.owner.name ||
      item.source?.name === this.owner.name ||
      item.source?.id === this.owner.name ||
      (providerId && this.owner.searchProviders?.some((provider) => provider.id === providerId))
    )
  }

  public createBinding(
    activation: PluginActivationIdentity,
    allowExistingPluginItems = false
  ): Omit<PluginBusinessFeatureBinding, 'activation'> {
    const resolveBoxItemManager = this.owner.getBoxItemManager ?? getBoxItemManager
    const resolveIcon =
      this.owner.processItemIcon ??
      ((item: TuffItem) =>
        processPluginBusinessItemIcon(this.owner.pluginPath, this.owner.dev, item))
    const assertCurrent = (signal: AbortSignal): void => this.assertActivation(activation, signal)
    const ownedItems = new Map<string, { item: TuffItem; scope: PluginBusinessItemScope }>()
    const canonicalSourceId = (scope: PluginBusinessItemScope): string =>
      scope === 'active-feature' ? 'plugin-features' : this.owner.name

    const bindItemIdentity = (item: TuffItem, scope: PluginBusinessItemScope): TuffItem => {
      const enrichedItem = this.owner.enrichItemWithSource(item, scope)
      return {
        ...enrichedItem,
        source: {
          type: 'plugin',
          id: canonicalSourceId(scope),
          name: this.owner.name,
          version: this.owner.version
        },
        meta: {
          ...enrichedItem.meta,
          pluginName: this.owner.name
        }
      }
    }

    const bindPatchIdentity = (
      patch: Partial<TuffItem>,
      scope: PluginBusinessItemScope
    ): Partial<TuffItem> => {
      const normalized: Partial<TuffItem> = { ...patch }
      if (patch.source) {
        normalized.source = {
          ...patch.source,
          type: 'plugin',
          id: canonicalSourceId(scope),
          name: this.owner.name,
          version: this.owner.version
        }
      }
      if (patch.meta) {
        normalized.meta = { ...patch.meta, pluginName: this.owner.name }
        if (scope === 'active-feature') delete normalized.meta.searchProviderId
      }
      return normalized
    }

    const getOwnedItem = (
      id: string,
      scope?: PluginBusinessItemScope
    ): { item: TuffItem; scope: PluginBusinessItemScope } | undefined => {
      let owned = ownedItems.get(id)
      const current = resolveBoxItemManager().get(id)
      if (!owned && allowExistingPluginItems && current && this.ownsLegacyBusinessItem(current)) {
        owned = { item: current, scope: scope ?? 'root-results' }
        ownedItems.set(id, owned)
      }
      if (!owned || (scope && owned.scope !== scope)) return undefined
      return current === owned.item ? owned : undefined
    }

    const closeOwnedItems = async (): Promise<void> => {
      const manager = resolveBoxItemManager()
      for (const [id, owned] of ownedItems) {
        if (manager.get(id) === owned.item) manager.delete(id)
      }
      ownedItems.clear()
    }

    const host: PluginBusinessFeatureHost = Object.freeze({
      pushItems: async (
        scope: PluginBusinessItemScope,
        items: readonly PluginBusinessItemDto[],
        signal: AbortSignal,
        replacements: readonly PluginBusinessItemReplacement[] = []
      ) => {
        assertCurrent(signal)
        if (!this.owner.ensureRootResultsPermission('pushItems')) return
        const processed = await Promise.all(
          items.map((item) => resolveIcon(item as unknown as TuffItem))
        )
        assertCurrent(signal)
        if (!this.owner.ensureRootResultsPermission('pushItems')) return
        const enriched = processed.map((item) => bindItemIdentity(item, scope))
        const accepted =
          scope === 'root-results'
            ? enriched.filter((item) => this.owner.isRootResultsProviderEnabled(item))
            : enriched
        if (accepted.length === 0) return
        assertCurrent(signal)
        const manager = resolveBoxItemManager()
        const acceptedIds = new Set(accepted.map((item) => item.id))
        const replacementOwners = new Map<string, { item: TuffItem; release: () => void }>()
        for (const replacement of replacements) {
          if (!acceptedIds.has(replacement.id) || replacementOwners.has(replacement.id)) {
            throw Object.assign(new Error('PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'), {
              code: 'PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'
            })
          }
          const binding = this.bindings.get(getBusinessFeatureBindingKey(replacement.activation))
          const item = binding?.getOwnedItemForTransfer(replacement.id)
          if (
            !binding ||
            !matchesExactBusinessActivation(binding.activation, replacement.activation) ||
            !item ||
            manager.get(replacement.id) !== item
          ) {
            throw Object.assign(new Error('PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'), {
              code: 'PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'
            })
          }
          replacementOwners.set(replacement.id, {
            item,
            release: () => binding.releaseTransferredItem(replacement.id, item)
          })
        }
        for (const item of accepted) {
          const current = manager.get(item.id)
          const owned = ownedItems.get(item.id)
          if (
            current &&
            (!owned || current !== owned.item || owned.scope !== scope) &&
            replacementOwners.get(item.id)?.item !== current &&
            !this.ownsLegacyBusinessItem(current)
          ) {
            throw Object.assign(new Error('PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'), {
              code: 'PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'
            })
          }
        }
        manager.batchUpsert(accepted)
        for (const item of accepted) {
          const stored = manager.get(item.id)
          const replacement = replacementOwners.get(item.id)
          if (replacement && (!stored || stored === replacement.item)) {
            throw Object.assign(new Error('PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'), {
              code: 'PLUGIN_FEATURE_ITEM_OWNERSHIP_CONFLICT'
            })
          }
          if (stored) {
            replacement?.release()
            ownedItems.set(item.id, { item: stored, scope })
          }
        }
      },
      updateItem: (
        scope: PluginBusinessItemScope,
        id: string,
        patch: PluginBusinessItemDto,
        signal: AbortSignal
      ) => {
        assertCurrent(signal)
        if (!this.owner.ensureRootResultsPermission('update')) return false
        const manager = resolveBoxItemManager()
        const owned = getOwnedItem(id, scope)
        if (!owned) return false
        const normalizedPatch = bindPatchIdentity(patch as unknown as Partial<TuffItem>, scope)
        if (scope === 'root-results') {
          const candidate = this.owner.enrichItemWithSource({
            ...owned.item,
            ...normalizedPatch,
            meta: {
              ...owned.item.meta,
              ...(normalizedPatch.meta ?? {})
            }
          } as TuffItem)
          if (!this.owner.ensureRootResultsProviderEnabled('update', candidate)) return false
        }
        assertCurrent(signal)
        manager.update(id, normalizedPatch)
        const stored = manager.get(id)
        if (!stored) {
          ownedItems.delete(id)
          return false
        }
        ownedItems.set(id, { item: stored, scope })
        return true
      },
      removeItem: (id: string, signal: AbortSignal) => {
        assertCurrent(signal)
        const owned = getOwnedItem(id)
        if (!owned) return false
        resolveBoxItemManager().delete(id)
        ownedItems.delete(id)
        return true
      },
      clearItems: async (signal: AbortSignal) => {
        assertCurrent(signal)
        const removed = [...ownedItems.keys()].filter((id) => getOwnedItem(id)).length
        await closeOwnedItems()
        return removed
      },
      listItems: (signal: AbortSignal) => {
        assertCurrent(signal)
        const manager = resolveBoxItemManager()
        const items: TuffItem[] = []
        for (const [id, owned] of ownedItems) {
          if (manager.get(id) === owned.item) items.push(owned.item)
          else ownedItems.delete(id)
        }
        return items as unknown as PluginBusinessItemDto[]
      }
    })

    return Object.freeze({
      host,
      closeResources: closeOwnedItems,
      getOwnedItemForTransfer: (id: string) => getOwnedItem(id)?.item,
      releaseTransferredItem: (id: string, item: TuffItem) => {
        if (ownedItems.get(id)?.item === item) ownedItems.delete(id)
      }
    })
  }

  public getOrCreateHost(activation: PluginActivationIdentity): PluginBusinessFeatureHost {
    const key = getBusinessFeatureBindingKey(activation)
    const existing = this.bindings.get(key)
    if (existing && matchesExactBusinessActivation(existing.activation, activation)) {
      return existing.host
    }
    const binding = this.createBinding(activation)
    this.bindings.set(key, { activation, ...binding })
    return binding.host
  }

  public async cleanup(activation: PluginActivationIdentity): Promise<void> {
    const key = getBusinessFeatureBindingKey(activation)
    const binding = this.bindings.get(key)
    if (!binding || !matchesExactBusinessActivation(binding.activation, activation)) return
    this.bindings.delete(key)
    await binding.closeResources()
  }
}
