import type {
  IProviderActivate,
  TuffContext,
  TuffItem,
  TuffQueryInput,
  TuffSearchResult
} from '@talex-touch/utils'
import type { ActivationState } from '@talex-touch/utils/transport/events/types'
import type { ITuffTransport } from '@talex-touch/utils/transport/types'
import type { ComputedRef, Ref, ShallowRef } from 'vue'
import type { IBoxOptions } from '..'
import type { IClipboardOptions } from './types'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'
import { ClipboardEvents, CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { appSetting } from '~/modules/storage/app-storage'
import { devLog } from '~/utils/dev-log'
import { BoxMode } from '..'
import { isBackgroundAppLaunchItem } from './app-launch-item'
import {
  clearImplicitClipboardState,
  isClipboardDismissed,
  isClipboardFreshForAutoPaste
} from './clipboard-autopaste'
import {
  CLIPBOARD_HISTORY_SOURCE_ID,
  resolveClipboardHistoryRecordId
} from './clipboard-history-item'
import { getLatestClipboard } from './useClipboardChannel'
import {
  PLUGIN_ENTITY_ACTION_IDS,
  readPluginEntitySnapshot,
  resolvePluginEntityRunnableFeature
} from '../../../../../../shared/plugin-entity'

const CONTEXT_ACTIONS_PROVIDER_ID = 'context-actions'

const triggerFeatureExitEvent = defineRawEvent<{ plugin: string }, void>(
  'trigger-plugin-feature-exit'
)

type BoxData = {
  feature?: TuffItem
  pushedItemIds?: Set<string>
  plugin?: string
}

export type PluginFeatureItem = TuffItem & {
  interaction?: { type?: string; sendMode?: boolean }
  meta?: TuffItem['meta'] & {
    featureId?: string
    interaction?: { type?: string; sendMode?: boolean }
    pluginName?: string
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object'
}

function ensureBoxData(boxOptions: IBoxOptions): BoxData {
  if (!boxOptions.data || typeof boxOptions.data !== 'object') {
    boxOptions.data = {}
  }
  return boxOptions.data as BoxData
}

function normalizeIdentityToken(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function isPluginIdentityQuery(
  queryText: string,
  featureItem: TuffItem,
  currentActiveItem?: TuffItem | null
): boolean {
  const normalizedQuery = normalizeIdentityToken(queryText)
  if (!normalizedQuery) return false

  const candidates = new Set<string>()
  const addCandidate = (value: unknown): void => {
    const normalized = normalizeIdentityToken(value)
    if (normalized) candidates.add(normalized)
  }

  addCandidate(featureItem.meta?.pluginName)
  if (featureItem.source?.type === 'plugin') {
    addCandidate(featureItem.source?.name)
  }

  const activeEntity = readPluginEntitySnapshot(currentActiveItem)
  if (
    activeEntity &&
    (!featureItem.meta?.pluginName || activeEntity.name === featureItem.meta.pluginName)
  ) {
    addCandidate(activeEntity.name)
    addCandidate(activeEntity.displayName)
  }

  return candidates.has(normalizedQuery)
}

export function getPluginFeatureInteraction(feature: PluginFeatureItem | null | undefined) {
  return feature?.meta?.interaction || feature?.interaction
}

export function isWidgetFeatureItem(feature: PluginFeatureItem | null | undefined): boolean {
  return getPluginFeatureInteraction(feature)?.type === 'widget'
}

export function getActivationFeature(
  activation: IProviderActivate | null | undefined
): PluginFeatureItem | null {
  const meta = isRecord(activation?.meta) ? activation?.meta : null
  const feature = meta?.feature
  return isRecord(feature) ? (feature as unknown as PluginFeatureItem) : null
}

export function getActivationSubmitFeature(
  activation: IProviderActivate | null | undefined
): PluginFeatureItem | null {
  const meta = isRecord(activation?.meta) ? activation.meta : null
  const activationFeature = meta?.activationFeature
  if (isRecord(activationFeature)) {
    return activationFeature as unknown as PluginFeatureItem
  }
  return getActivationFeature(activation)
}

export function findWidgetActivationFeature(
  activations: IProviderActivate[] | null
): PluginFeatureItem | null {
  if (!activations?.length) return null
  for (const activation of activations) {
    if (activation.id !== 'plugin-features') continue
    const feature = getActivationFeature(activation)
    if (isWidgetFeatureItem(feature)) return feature
  }
  return null
}

function getPluginFeatureMeta(
  feature: PluginFeatureItem
): { pluginName: string; featureId: string } | null {
  const pluginName = typeof feature.meta?.pluginName === 'string' ? feature.meta.pluginName : ''
  const featureId = typeof feature.meta?.featureId === 'string' ? feature.meta.featureId : ''
  if (!pluginName || !featureId) return null
  return { pluginName, featureId }
}

export function createWidgetFallbackItem(
  feature: PluginFeatureItem,
  queryText: string
): TuffItem | null {
  const meta = getPluginFeatureMeta(feature)
  if (!meta) return null

  const prompt = queryText.trim()
  const rendererId = `${meta.pluginName}::${meta.featureId}`
  const messages = prompt
    ? [
        {
          id: `${meta.featureId}-fallback-user`,
          role: 'user',
          content: prompt,
          status: 'complete'
        },
        {
          id: `${meta.featureId}-fallback-assistant-pending`,
          role: 'assistant',
          content: '',
          status: 'streaming'
        }
      ]
    : []

  return {
    ...feature,
    id: `${meta.pluginName}/${meta.featureId}/widget-fallback`,
    kind: feature.kind || 'feature',
    render: {
      mode: 'custom',
      custom: {
        type: 'vue',
        content: rendererId,
        data: {
          prompt,
          status: prompt ? 'chat-pending' : 'idle',
          stage: 'chat',
          capabilityId: 'text.chat',
          inputKinds: prompt ? ['text'] : [],
          messages
        }
      },
      basic: feature.render?.basic
    },
    meta: {
      ...feature.meta,
      status: prompt ? 'chat-pending' : 'idle',
      keepCoreBoxOpen: true,
      widgetFallback: true,
      ...(prompt
        ? {
            defaultAction: 'intelligence-action',
            actionId: 'send',
            payload: {
              prompt,
              inputKinds: ['text']
            }
          }
        : {})
    }
  } as TuffItem
}

export function hasPluginWidgetRenderItem(items: TuffItem[]): boolean {
  return items.some((item) => {
    const custom = item.render?.mode === 'custom' ? item.render.custom : null
    return Boolean(
      custom &&
      ['vue', 'webcomponent', 'arrow'].includes(custom.type) &&
      custom.content &&
      !String(custom.content).startsWith('core-')
    )
  })
}

function getPluginFeatureIdentity(
  item: TuffItem
): { pluginName: string; featureId: string } | null {
  const meta = isRecord(item.meta) ? item.meta : null
  const pluginName = typeof meta?.pluginName === 'string' ? meta.pluginName : ''
  const featureId = typeof meta?.featureId === 'string' ? meta.featureId : ''
  if (!pluginName || !featureId) return null
  return { pluginName, featureId }
}

export function refreshActiveWidgetFeature(
  activations: IProviderActivate[] | null,
  items: TuffItem[]
): IProviderActivate[] | null {
  if (!activations?.length || !items.length) return activations

  const widgetItemsByKey = new Map<string, PluginFeatureItem>()
  for (const item of items) {
    const custom = item.render?.mode === 'custom' ? item.render.custom : null
    if (!custom || !['vue', 'webcomponent', 'arrow'].includes(custom.type)) continue
    const identity = getPluginFeatureIdentity(item)
    if (!identity) continue
    widgetItemsByKey.set(`${identity.pluginName}:${identity.featureId}`, item as PluginFeatureItem)
  }
  if (!widgetItemsByKey.size) return activations

  let changed = false
  const nextActivations = activations.map((activation) => {
    if (activation.id !== 'plugin-features') return activation
    const meta = isRecord(activation.meta) ? activation.meta : {}
    const pluginName = typeof meta.pluginName === 'string' ? meta.pluginName : ''
    const featureId = typeof meta.featureId === 'string' ? meta.featureId : ''
    const nextFeature = widgetItemsByKey.get(`${pluginName}:${featureId}`)
    if (!nextFeature || meta.feature === nextFeature) return activation
    const activationFeature = getActivationSubmitFeature(activation)
    changed = true
    return {
      ...activation,
      meta: {
        ...meta,
        ...(activationFeature ? { activationFeature } : {}),
        feature: nextFeature
      }
    }
  })

  return changed ? nextActivations : activations
}

export function mergePluginFeatureActivationState(
  next: IProviderActivate[] | null,
  previous: IProviderActivate[] | null,
  feature?: TuffItem
): IProviderActivate[] | null {
  if (!next?.length) return next
  const fallbackFeature = isRecord(feature) ? (feature as unknown as PluginFeatureItem) : null

  return next.map((activation) => {
    if (activation.id !== 'plugin-features') return activation
    const nextMeta = isRecord(activation.meta) ? activation.meta : {}
    const pluginName = typeof nextMeta.pluginName === 'string' ? nextMeta.pluginName : undefined
    const previousActivation = previous?.find((item) => {
      if (item.id !== 'plugin-features') return false
      const previousMeta = isRecord(item.meta) ? item.meta : {}
      if (!pluginName) return true
      return previousMeta.pluginName === pluginName
    })
    const previousMeta = isRecord(previousActivation?.meta) ? previousActivation.meta : {}
    const preservedFeature = nextMeta.feature || previousMeta.feature || fallbackFeature

    return {
      ...previousActivation,
      ...activation,
      hideResults: activation.hideResults ?? previousActivation?.hideResults ?? false,
      showInput: activation.showInput ?? previousActivation?.showInput,
      forceMax: activation.forceMax ?? previousActivation?.forceMax,
      meta: {
        ...previousMeta,
        ...nextMeta,
        ...(preservedFeature ? { feature: preservedFeature } : {})
      }
    }
  })
}

export async function refreshClipboardBeforeInputBuild(
  clipboardOptions: IClipboardOptions | undefined,
  hasContextActionRequest: boolean,
  intent: 'implicit' | 'explicit' = 'implicit'
): Promise<void> {
  if (hasContextActionRequest || !clipboardOptions) return
  if (
    clipboardOptions.activeClipboardSource &&
    (clipboardOptions.last || clipboardOptions.pendingAutoFillItem)
  ) {
    return
  }
  try {
    const latest = await getLatestClipboard({ refresh: true })
    if (!latest) {
      clearImplicitClipboardState(clipboardOptions)
      return
    }

    if (isClipboardDismissed(latest, clipboardOptions)) {
      clearImplicitClipboardState(clipboardOptions)
      return
    }

    if (
      intent === 'implicit' &&
      !isClipboardFreshForAutoPaste(latest, appSetting.tools.autoPaste)
    ) {
      clearImplicitClipboardState(clipboardOptions)
      return
    }

    clipboardOptions.last = latest
    clipboardOptions.pendingAutoFillItem = null
    clipboardOptions.detectedAt = Date.now()
    clipboardOptions.activeClipboardSource = intent === 'explicit' ? 'manual' : 'auto'
  } catch {
    // Keep existing clipboard state when the typed transport is unavailable.
  }
}

export interface SearchExecuteContext {
  transport: Pick<ITuffTransport, 'send'>
  boxOptions: IBoxOptions
  clipboardOptions?: IClipboardOptions
  searchVal: Ref<string>
  select: Ref<number>
  searchResults: ShallowRef<TuffItem[]>
  searchResult: ShallowRef<TuffSearchResult | null>
  activeItem: ComputedRef<TuffItem | undefined>
  activeActivations: Ref<IProviderActivate[] | null>
  loading: Ref<boolean>
  hasFreshResults: Ref<boolean>
  searchError: Ref<boolean>
  currentSearchId: Ref<string | null>
  hasContextActionRequest: () => boolean
  clearContextActionRequest: () => void
  hasDeclarativeOverlay?: Ref<boolean> | ComputedRef<boolean>
  cancelForExecute: () => void
  consumeOneShotQueryContext: () => TuffContext | undefined
  ensureBuildQueryInputs: (options?: {
    queryText?: string
    allowPendingTextClipboard?: boolean
    includeClipboardImage?: boolean
  }) => Promise<TuffQueryInput[]>
  toActivations: (
    state: ActivationState | IProviderActivate[] | null | undefined
  ) => IProviderActivate[] | null
  hasPluginFeatureActivation: (activations: IProviderActivate[] | null) => boolean
  handleSearch: () => Promise<void>
}

export async function executeCoreBoxItem(
  ctx: SearchExecuteContext,
  item?: TuffItem,
  options?: { clearQuery?: boolean }
): Promise<void> {
  const itemToExecute = item || ctx.activeItem.value
  if (!itemToExecute) {
    return
  }

  const pluginEntity = readPluginEntitySnapshot(itemToExecute)
  if (pluginEntity?.primaryAction === PLUGIN_ENTITY_ACTION_IDS.runFeature) {
    const feature = resolvePluginEntityRunnableFeature(pluginEntity)
    if (feature) return executeCoreBoxItem(ctx, feature, { clearQuery: true })
  }

  ctx.cancelForExecute()
  const eventId = crypto.randomUUID()

  if (itemToExecute.source?.id === CLIPBOARD_HISTORY_SOURCE_ID) {
    const recordId = resolveClipboardHistoryRecordId(itemToExecute)
    if (recordId != null) {
      ctx.searchVal.value = ''
      ctx.searchResults.value = []
      ctx.select.value = -1
      await ctx.transport
        .send(ClipboardEvents.apply, { id: recordId, autoPaste: true, eventId })
        .catch((error) => {
          devLog('Clipboard apply failed:', error)
        })
      return
    }
  }

  const isPluginFeature =
    itemToExecute.kind === 'feature' && itemToExecute.source?.type === 'plugin'
  const pluginFeatureSnapshot = isPluginFeature
    ? (JSON.parse(JSON.stringify(itemToExecute)) as PluginFeatureItem)
    : null
  const metaRecord = isRecord(itemToExecute.meta) ? itemToExecute.meta : null
  const intelligence =
    metaRecord && isRecord(metaRecord.intelligence) ? metaRecord.intelligence : null
  const keepCoreBoxOpen =
    metaRecord?.keepCoreBoxOpen === true || intelligence?.keepCoreBoxOpen === true
  const shouldRestoreAfterExecute = isPluginFeature || !appSetting.tools.autoHide || keepCoreBoxOpen
  const shouldLaunchAppInBackground = isBackgroundAppLaunchItem(itemToExecute)

  if (shouldLaunchAppInBackground) {
    ctx.searchVal.value = ''
    ctx.searchResults.value = []
    ctx.activeActivations.value = null
    ctx.loading.value = false
    ctx.select.value = -1

    const serializedItem = JSON.parse(JSON.stringify(itemToExecute))
    const serializedSearchResult = ctx.searchResult.value
      ? JSON.parse(JSON.stringify(ctx.searchResult.value))
      : null

    await ctx.transport
      .send(CoreBoxEvents.ui.hide, { immediate: true, reason: 'execute' })
      .catch(() => {})
    void ctx.transport
      .send(
        CoreBoxEvents.item.execute,
        serializedSearchResult
          ? {
              eventId,
              item: serializedItem,
              searchResult: serializedSearchResult
            }
          : {
              eventId,
              item: serializedItem
            }
      )
      .catch((error) => {
        devLog('Execute failed:', error)
      })
    return
  }

  if (!isPluginFeature && !keepCoreBoxOpen) {
    ctx.searchVal.value = ''
    await ctx.transport.send(CoreBoxEvents.ui.hide, undefined).catch(() => {})
  }

  let pluginFeatureShowsInput = true

  if (isPluginFeature) {
    ensureBoxData(ctx.boxOptions).feature = itemToExecute
    ctx.boxOptions.mode = BoxMode.FEATURE

    const interaction = (itemToExecute.meta as { interaction?: unknown } | null | undefined)
      ?.interaction
    const explicitShowInput = isRecord(interaction) ? interaction.showInput : undefined
    const allowInput = isRecord(interaction) && interaction.allowInput === true

    const acceptedInputTypes = (
      itemToExecute.meta as { extension?: Record<string, unknown> } | null | undefined
    )?.extension?.acceptedInputTypes
    const hasAcceptedInputTypes = Array.isArray(acceptedInputTypes) && acceptedInputTypes.length > 0
    const shouldShowInput =
      typeof explicitShowInput === 'boolean'
        ? explicitShowInput
        : hasAcceptedInputTypes || allowInput
    pluginFeatureShowsInput = shouldShowInput

    ctx.activeActivations.value = [
      {
        id: 'plugin-features',
        meta: {
          pluginName: itemToExecute.meta?.pluginName,
          featureId: itemToExecute.meta?.featureId,
          feature: itemToExecute,
          activationFeature: pluginFeatureSnapshot
        },
        hideResults: false,
        showInput: shouldShowInput
      }
    ]
  }

  ctx.searchResults.value = []

  const shouldClearPluginQuery =
    isPluginFeature &&
    (!pluginFeatureShowsInput ||
      options?.clearQuery === true ||
      isPluginIdentityQuery(ctx.searchVal.value, itemToExecute, ctx.activeItem.value))
  const currentQueryText = shouldClearPluginQuery
    ? ''
    : isPluginFeature
      ? ctx.searchVal.value
      : typeof ctx.searchResult.value?.query?.text === 'string'
        ? ctx.searchResult.value.query.text
        : ctx.searchVal.value
  await refreshClipboardBeforeInputBuild(
    ctx.clipboardOptions,
    ctx.hasContextActionRequest(),
    'explicit'
  )
  const currentInputs = await ctx.ensureBuildQueryInputs({
    queryText: currentQueryText,
    allowPendingTextClipboard: isPluginFeature
  })
  if (shouldClearPluginQuery) {
    ctx.searchVal.value = ''
  }
  const usedFileModeAttachment =
    ctx.boxOptions.mode === BoxMode.FILE && ctx.boxOptions.file?.paths?.length > 0
  const usedClipboardInput = currentInputs.length > 0 && !usedFileModeAttachment

  const serializedItem = pluginFeatureSnapshot ?? JSON.parse(JSON.stringify(itemToExecute))
  const serializedSearchResult = ctx.searchResult.value
    ? JSON.parse(JSON.stringify(ctx.searchResult.value))
    : null

  const oneShotQueryContext = ctx.consumeOneShotQueryContext()
  if (serializedSearchResult?.query) {
    if (oneShotQueryContext) {
      serializedSearchResult.query.context = oneShotQueryContext
    } else {
      delete serializedSearchResult.query.context
    }
  }

  if (isPluginFeature && serializedSearchResult?.query) {
    serializedSearchResult.query.text = currentQueryText
    serializedSearchResult.query.inputs = currentInputs
  }

  ctx.loading.value = true
  ctx.hasFreshResults.value = false

  let pluginFeatureActivated = false

  try {
    const activationState = await ctx.transport.send(
      CoreBoxEvents.item.execute,
      serializedSearchResult
        ? {
            eventId,
            item: serializedItem,
            searchResult: serializedSearchResult
          }
        : {
            eventId,
            item: serializedItem
          }
    )
    const newActivationState = mergePluginFeatureActivationState(
      ctx.toActivations(activationState as ActivationState | IProviderActivate[] | null),
      ctx.activeActivations.value,
      isPluginFeature ? itemToExecute : undefined
    )
    ctx.activeActivations.value = newActivationState
    pluginFeatureActivated = isPluginFeature && ctx.hasPluginFeatureActivation(newActivationState)

    if (newActivationState && newActivationState.length > 0 && !pluginFeatureActivated) {
      ctx.searchVal.value = ''
    }

    if (usedFileModeAttachment) {
      ctx.boxOptions.mode = BoxMode.INPUT
      ctx.boxOptions.file = { buffer: null, paths: [] }
    }

    const clipboardOptions = ctx.clipboardOptions
    if (usedClipboardInput && clipboardOptions) {
      if (clipboardOptions.last?.timestamp) {
        clipboardOptions.lastClearedTimestamp = clipboardOptions.last.timestamp
      } else if (clipboardOptions.pendingAutoFillItem?.timestamp) {
        clipboardOptions.lastClearedTimestamp = clipboardOptions.pendingAutoFillItem.timestamp
      }
      clipboardOptions.last = null
      clipboardOptions.pendingAutoFillItem = null
      clipboardOptions.detectedAt = null
      clipboardOptions.activeClipboardSource = null
    } else if (isPluginFeature && clipboardOptions && appSetting.tools.autoPaste.time === 0) {
      if (clipboardOptions.last?.timestamp) {
        clipboardOptions.lastClearedTimestamp = clipboardOptions.last.timestamp
      } else if (clipboardOptions.pendingAutoFillItem?.timestamp) {
        clipboardOptions.lastClearedTimestamp = clipboardOptions.pendingAutoFillItem.timestamp
      }
      clipboardOptions.last = null
      clipboardOptions.pendingAutoFillItem = null
      clipboardOptions.detectedAt = null
      clipboardOptions.activeClipboardSource = null
    }
  } catch (error) {
    devLog('Execute failed:', error)
  } finally {
    ctx.loading.value = false

    const declarativeOverlayActive = Boolean(ctx.hasDeclarativeOverlay?.value)
    if (shouldRestoreAfterExecute || declarativeOverlayActive) {
      ctx.transport.send(CoreBoxEvents.ui.show).catch(() => {})
    }
  }

  ctx.select.value = -1

  if (!pluginFeatureActivated && !ctx.hasDeclarativeOverlay?.value) {
    await ctx.handleSearch()
  }
}

export async function deactivateCoreBoxProvider(
  ctx: SearchExecuteContext,
  providerId?: string
): Promise<boolean> {
  if (!providerId) {
    const newState = await ctx.transport.send(CoreBoxEvents.provider.deactivateAll)
    ctx.activeActivations.value = ctx.toActivations(newState)
    ctx.searchVal.value = ''
    await ctx.handleSearch()
    return true
  }

  const newState = await ctx.transport.send(CoreBoxEvents.provider.deactivate, { id: providerId })
  const mapped = ctx.toActivations(newState)
  ctx.activeActivations.value = mapped

  if (!mapped || mapped.length === 0) {
    ctx.searchVal.value = ''
  }

  await ctx.handleSearch()
  return true
}

export async function deactivateAllCoreBoxProviders(ctx: SearchExecuteContext): Promise<void> {
  const newState = await ctx.transport.send(CoreBoxEvents.provider.deactivateAll)
  ctx.activeActivations.value = ctx.toActivations(newState)
  ctx.searchVal.value = ''

  if (ctx.boxOptions.mode === BoxMode.FEATURE) {
    ctx.boxOptions.mode = BoxMode.INPUT
    ctx.boxOptions.data = {}
  }

  await ctx.handleSearch()
}

export async function exitCoreBox(ctx: SearchExecuteContext): Promise<void> {
  if (ctx.hasContextActionRequest()) {
    ctx.clearContextActionRequest()
    ctx.activeActivations.value = null
    await ctx.transport
      .send(CoreBoxEvents.provider.deactivate, { id: CONTEXT_ACTIONS_PROVIDER_ID })
      .catch(() => null)
    ctx.transport.send(CoreBoxEvents.ui.hide, undefined).catch(() => {})
    return
  }

  if (ctx.activeActivations.value && ctx.activeActivations.value.length > 0) {
    await deactivateAllCoreBoxProviders(ctx)
    return
  }

  if (ctx.boxOptions.mode !== BoxMode.INPUT) {
    if (ctx.boxOptions.mode === BoxMode.FEATURE) {
      const boxData = ctx.boxOptions.data as BoxData | undefined
      if (boxData?.pushedItemIds && boxData.pushedItemIds.size > 0) {
        const pushedIds = boxData.pushedItemIds

        ctx.searchResults.value = ctx.searchResults.value.filter((item: TuffItem) => {
          return (
            !item.meta?.extension?.pushedItemId ||
            !pushedIds.has(item.meta?.extension?.pushedItemId)
          )
        })
      }

      if (boxData?.plugin) {
        ctx.transport
          .send(triggerFeatureExitEvent, {
            plugin: boxData.plugin
          })
          .catch(() => {})
      }
      ensureBoxData(ctx.boxOptions).feature = undefined
    }

    ctx.boxOptions.mode = ctx.searchVal.value.startsWith('/') ? BoxMode.COMMAND : BoxMode.INPUT
    ctx.boxOptions.data = {}
  } else if (ctx.searchVal.value) {
    ctx.searchVal.value = ''
  } else {
    ctx.transport.send(CoreBoxEvents.ui.hide, undefined).catch(() => {})
  }
}
