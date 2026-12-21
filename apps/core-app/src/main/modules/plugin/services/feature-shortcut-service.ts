import type { FeatureShortcutMode, IPluginFeature, ITouchPlugin } from '@talex-touch/utils/plugin'
import type { IProviderActivate, ITuffIcon, TuffQuery } from '@talex-touch/utils'
import { getLogger } from '@talex-touch/utils/common/logger'
import { PluginStatus } from '@talex-touch/utils/plugin'
import { coreBoxManager } from '../../box-tool/core-box/manager'
import pluginFeaturesAdapter from '../adapters/plugin-features-adapter'
import { pluginModule } from '../plugin-module'
import { PluginViewLoader } from '../view/plugin-view-loader'
import type { TouchPlugin } from '../plugin'
import { parseFeatureShortcutId } from './feature-shortcut-id'

const featureShortcutLog = getLogger('plugin-system')
const PLUGIN_FEATURES_PROVIDER_ID = 'plugin-features'
let shortcutOperationSeq = 0

/**
 * Resolve how pressing a global shortcut behaves for this feature:
 * - `'toggle'` (default for `webcontent` and box-showing features): open when inactive, close when already active.
 * - `'activate'`: always open/focus this feature on press.
 * - `'event'` (default for headless one-shot features): invoke the feature with shortcut context
 *   without auto-opening or closing CoreBox so the plugin can drive its own SDK logic.
 */
export function resolveFeatureShortcutMode(feature: IPluginFeature): FeatureShortcutMode {
  if (
    feature.shortcutMode === 'toggle' ||
    feature.shortcutMode === 'activate' ||
    feature.shortcutMode === 'event'
  ) {
    return feature.shortcutMode
  }
  if (feature.interaction?.type === 'webcontent' || needsBox(feature)) {
    return 'toggle'
  }
  return 'event'
}

function resolveFeatureShowInputForShortcut(feature: IPluginFeature): boolean {
  if (typeof feature.interaction?.showInput === 'boolean') {
    return feature.interaction.showInput
  }
  if (feature.interaction?.type === 'webcontent') {
    return true
  }
  if (feature.interaction?.allowInput === true) {
    return true
  }
  return Boolean(feature.acceptedInputTypes?.length)
}

function buildShortcutActivation(plugin: ITouchPlugin, feature: IPluginFeature): IProviderActivate {
  const icon = plugin.icon as ITuffIcon | undefined
  const isWebcontent = feature.interaction?.type === 'webcontent'
  const featureItem = pluginFeaturesAdapter.createTuffItem(plugin, feature)
  return {
    id: PLUGIN_FEATURES_PROVIDER_ID,
    name: plugin.name,
    ...(icon
      ? {
          icon: {
            type: icon.type,
            value: icon.value,
            color: icon.color,
            colorful: icon.colorful
          }
        }
      : {}),
    meta: {
      pluginName: plugin.name,
      featureId: feature.id,
      pluginIcon: plugin.icon,
      feature: featureItem
    },
    hideResults: isWebcontent,
    showInput: resolveFeatureShowInputForShortcut(feature),
    forceMax: feature.interaction?.forceMax === true
  }
}

function isFeatureCurrentlyActiveInBox(pluginName: string, featureId: string): boolean {
  if (!coreBoxManager.showCoreBox) {
    return false
  }
  if (coreBoxManager.isUIMode) {
    const currentFeature = coreBoxManager.getCurrentFeature()
    const currentPlugin = coreBoxManager.getCurrentPluginName()
    if (currentFeature?.id === featureId && (!currentPlugin || currentPlugin === pluginName)) {
      return true
    }
  }
  const activations = coreBoxManager.searchEngine?.getActivationState?.() ?? null
  if (!activations?.length) {
    return false
  }
  return activations.some((activation) => {
    if (activation.id !== PLUGIN_FEATURES_PROVIDER_ID) return false
    const meta = activation.meta as { pluginName?: unknown; featureId?: unknown } | undefined
    return meta?.pluginName === pluginName && meta?.featureId === featureId
  })
}

/**
 * Run one plugin feature because the user pressed its global accelerator.
 *
 * Host-managed modes (`toggle`, `activate`) synchronize provider activation state with CoreBox
 * before opening the window so UI-mode (`webcontent`) and `push` features enter `BoxMode.FEATURE`
 * cleanly instead of leaking keystrokes into global search. Plugins declaring `shortcutMode: 'event'`
 * receive the shortcut trigger context directly and control presentation via the SDK.
 */
export async function triggerFeatureShortcut(id: string): Promise<boolean> {
  const target = parseFeatureShortcutId(id)
  if (!target) {
    featureShortcutLog.warn(`Feature shortcut id is not addressable: ${id}`)
    return false
  }

  const plugin = pluginModule.pluginManager?.plugins.get(target.pluginName)
  // The same verdict `PluginFeaturesAdapter.isPluginActive` uses, so a feature reachable by
  // shortcut is exactly one reachable from CoreBox.
  const active = plugin?.status === PluginStatus.ENABLED || plugin?.status === PluginStatus.ACTIVE
  if (!plugin || !active) {
    featureShortcutLog.warn(
      `Feature shortcut ignored, plugin is not active: ${target.pluginName} (${plugin?.status})`
    )
    return false
  }

  const feature = plugin.getFeature(target.featureId)
  if (!feature) {
    featureShortcutLog.warn(
      `Feature shortcut ignored, no such feature: ${target.featureId} in ${target.pluginName}`
    )
    return false
  }

  const mode = resolveFeatureShortcutMode(feature)
  const isCurrentFeature = isFeatureCurrentlyActiveInBox(plugin.name, feature.id)
  const query: TuffQuery = {
    text: '',
    inputs: [],
    shortcut: {
      id,
      source: 'global-shortcut',
      boxVisible: coreBoxManager.showCoreBox,
      isCurrentFeature
    }
  }

  // Plugin-owned trigger event: never force CoreBox open or closed; let the plugin decide via SDK.
  if (mode === 'event') {
    try {
      const verdict = await plugin.triggerFeature(feature, query)
      return verdict.accepted
    } catch (error) {
      featureShortcutLog.error('Feature shortcut failed to dispatch event to feature', { error })
      return false
    }
  }

  // Toggle mode: pressing the shortcut again while this exact feature is active closes CoreBox cleanly.
  if (mode === 'toggle' && isCurrentFeature) {
    shortcutOperationSeq += 1
    await coreBoxManager.searchEngine?.deactivateProviders?.()
    if (coreBoxManager.isUIMode) {
      coreBoxManager.exitUIMode()
    }
    coreBoxManager.syncActivationState?.(null)
    coreBoxManager.trigger(false, { triggeredByShortcut: true })
    return true
  }

  if (feature.interaction?.type === 'webcontent') {
    if (!feature.interaction.path) {
      featureShortcutLog.error(
        `Feature shortcut aborted, webcontent feature declares no path: ${target.featureId}`
      )
      return false
    }
    const opToken = ++shortcutOperationSeq
    const activation = buildShortcutActivation(plugin, feature)
    await coreBoxManager.searchEngine?.activateProviders?.([activation])
    if (opToken !== shortcutOperationSeq) {
      return false
    }
    coreBoxManager.syncActivationState?.([activation])
    coreBoxManager.trigger(true, { triggeredByShortcut: true })
    try {
      if (typeof (plugin as TouchPlugin).ensureRuntimeActive === 'function') {
        const ready = await (plugin as TouchPlugin).ensureRuntimeActive()
        if (opToken !== shortcutOperationSeq) {
          return false
        }
        if (!ready) {
          await coreBoxManager.searchEngine?.deactivateProviders?.()
          coreBoxManager.syncActivationState?.(null)
          featureShortcutLog.warn(
            `Feature shortcut ignored, plugin runtime failed to activate: ${target.pluginName}`
          )
          return false
        }
      }
      const loaded = await PluginViewLoader.loadPluginView(plugin as TouchPlugin, feature, query)
      if (opToken !== shortcutOperationSeq) {
        return false
      }
      if (loaded === null) {
        await coreBoxManager.searchEngine?.deactivateProviders?.()
        coreBoxManager.syncActivationState?.(null)
        featureShortcutLog.warn(
          `Feature shortcut ignored, view failed to load: ${target.featureId}`
        )
        return false
      }
      // Re-sync after view attach in case the CoreBox window was created lazily during trigger(true).
      coreBoxManager.syncActivationState?.([activation])
      return true
    } catch (error) {
      if (opToken === shortcutOperationSeq) {
        await coreBoxManager.searchEngine?.deactivateProviders?.()
        coreBoxManager.syncActivationState?.(null)
      }
      featureShortcutLog.error('Feature shortcut failed to load the plugin view', { error })
      return false
    }
  }

  const opensBox = needsBox(feature)
  if (opensBox) {
    shortcutOperationSeq += 1
    const activation = buildShortcutActivation(plugin, feature)
    await coreBoxManager.searchEngine?.activateProviders?.([activation])
    coreBoxManager.syncActivationState?.([activation])
    coreBoxManager.trigger(true, { triggeredByShortcut: true })
    coreBoxManager.syncActivationState?.([activation])
  }

  try {
    // `triggerFeature` now normalises the lifecycle's legacy `boolean | void` (where `false` means
    // "do not activate", not failure) into `{ accepted, shouldActivate }`; the shortcut ran when
    // `accepted`.
    const verdict = await plugin.triggerFeature(feature, query)
    if (!verdict.accepted && opensBox) {
      await coreBoxManager.searchEngine?.deactivateProviders?.()
      coreBoxManager.syncActivationState?.(null)
    }
    return verdict.accepted
  } catch (error) {
    if (opensBox) {
      await coreBoxManager.searchEngine?.deactivateProviders?.()
      coreBoxManager.syncActivationState?.(null)
    }
    featureShortcutLog.error('Feature shortcut failed to run the feature', { error })
    return false
  }
}

/**
 * Whether running this feature needs CoreBox on screen.
 *
 * Mirrors `resolveFeatureShowInput` in the features adapter plus the push case: those are the two
 * reasons the adapter activates a provider, and a shortcut has to reach the same presentation.
 */
function needsBox(feature: IPluginFeature): boolean {
  if (feature.push) return true
  if (feature.interaction?.showInput === false) return false
  if (feature.interaction?.showInput === true) return true
  if (feature.interaction?.allowInput === true) return true
  return Boolean(feature.acceptedInputTypes?.length)
}
