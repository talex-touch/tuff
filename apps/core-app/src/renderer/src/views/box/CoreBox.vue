<script setup lang="ts" name="CoreBox">
// import EmptySearchStatus from '~/assets/svg/EmptySearchStatus.svg'
import type { IProviderActivate, ITuffIcon, TuffItem } from '@talex-touch/utils'
import type { CoreBoxPreviewCopyRequest } from '@talex-touch/utils/transport/events/types'
import type { ComponentPublicInstance } from 'vue'
import type { IBoxOptions } from '../../modules/box/adapter'
import type { IClipboardOptions } from '../../modules/box/adapter/hooks/types'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { AppEvents, ClipboardEvents, CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { useElementSize } from '@vueuse/core'
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
  watch
} from 'vue'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import { TxScroll } from '@talex-touch/tuffex/scroll'
import { useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { getStaggerDelay } from './stagger-delay'
import { TxIcon as TuffIcon } from '@talex-touch/tuffex/icon'
import { TxPrismGlow } from '@talex-touch/tuffex-fx/prism-glow'
import { TxBaseSurface } from '@talex-touch/tuffex-fx/base-surface'

import { normalizeCoreBoxIcon } from '~/components/render/icon-color-mode'
import { useRendererPlatform } from '~/modules/platform/renderer-platform'
import TuffItemAddon from '~/components/render/addon/TuffItemAddon.vue'
import BoxGrid from '~/components/render/BoxGrid.vue'
import type { TuffContainerLayout } from '@talex-touch/utils'
import type { TuffItemSection } from '@talex-touch/utils/core-box'
import type { CoreBoxPluginUiStatePayload } from '~/modules/plugin/plugin-declarative-ui-events'
import { coreBoxPluginUiStateEvent } from '~/modules/plugin/plugin-declarative-ui-events'
import PluginEmptyState from '~/components/render/PluginEmptyState.vue'
import PluginFormView from '~/components/render/PluginFormView.vue'
import CoreBoxActionFeedback from '~/components/render/CoreBoxActionFeedback.vue'
import CoreBoxFooter from '~/components/render/CoreBoxFooter.vue'
import CoreBoxRender from '~/components/render/CoreBoxRender.vue'
import CoreBoxSelectionBlock from '~/components/render/CoreBoxSelectionBlock.vue'
import { appSetting } from '~/modules/storage/app-storage'
import { isDefaultWidgetRenderer } from '@talex-touch/utils/plugin/widget'
import { isDivisionBoxMode, windowState } from '~/modules/hooks/core-box'
import { sanitizeUserCss } from '~/modules/style/sanitizeUserCss'
import { BoxMode } from '../../modules/box/adapter'
import { useActionPanel } from '../../modules/box/adapter/hooks/useActionPanel'
import { useChannel } from '../../modules/box/adapter/hooks/useChannel'
import { useClipboard } from '../../modules/box/adapter/hooks/useClipboard'
import { useDetach } from '../../modules/box/adapter/hooks/useDetach'
import { useFocus } from '../../modules/box/adapter/hooks/useFocus'
import { useKeyboard } from '../../modules/box/adapter/hooks/useKeyboard'
import { useListFlip } from '../../modules/box/adapter/hooks/useListFlip'
import { useMotionGate } from '../../modules/box/adapter/hooks/useMotionGate'
import {
  captureFlipSnapshot,
  playFlip,
  type FlipSnapshot
} from '../../modules/box/adapter/hooks/flip-layout'
import { useSearch } from '../../modules/box/adapter/hooks/useSearch'
import { useResultExposure } from '../../modules/box/adapter/hooks/useResultExposure'
import { useSelectionBlock } from '../../modules/box/adapter/hooks/useSelectionBlock'
import { useVisibility } from '../../modules/box/adapter/hooks/useVisibility'
import {
  useCoreBoxFooterFeedback,
  showCoreBoxFooterFeedback
} from '../../modules/box/meta-actions/footer-feedback'
import { useMetaPanelState } from '../../modules/box/meta-actions/meta-panel-fill'
import { useCoreBoxTheme } from './theme'
import BoxInput from './BoxInput.vue'
import DivisionBoxHeader from './DivisionBoxHeader.vue'
import PrefixPart from './PrefixPart.vue'
import { resolveCoreBoxCompletionDisplay } from './completion-display'
import TagSection from './tag/TagSection.vue'
import { devLog } from '~/utils/dev-log'
import { useI18n } from 'vue-i18n'
import type { PluginEntityActionId } from '../../../../shared/plugin-entity'
import { readPluginEntitySnapshot } from '../../../../shared/plugin-entity'

const scrollbar = ref()
const boxInputRef = ref()
const transport = useTuffTransport()
const router = useRouter()
const { t } = useI18n()
const { isMac } = useRendererPlatform()
const boxOptions = reactive<IBoxOptions>({
  lastHidden: -1,
  mode: BoxMode.INPUT,
  focus: 0,
  file: { buffer: null, paths: [] },
  data: {},
  layout: undefined
})

// Create shared clipboard state
const clipboardOptions = reactive<IClipboardOptions>({
  last: null,
  pendingAutoFillItem: null,
  detectedAt: null,
  lastClearedTimestamp: null,
  activeClipboardSource: null
})
const addonType = ref<'preview' | 'plugin' | 'detail' | undefined>(undefined)
const pluginUiState = shallowRef<CoreBoxPluginUiStatePayload | null>(null)
const hasPreview = computed(() => Boolean(addonType.value))
const hasDeclarativeOverlay = ref(false)

const {
  searchVal,
  select,
  res,
  loading,
  awaitingFirstResults,
  searchSettling,
  searchError,
  activeItem,
  activeActivations,
  replaceSearchResults,
  cancelPendingSearch,
  handleExecute,
  handleExit,
  handleSearchImmediate,
  deactivateProvider,
  deactivateAllProviders
  // cancelSearch
} = useSearch(boxOptions, clipboardOptions, { hasPreview, hasDeclarativeOverlay })

// The searching cue waits for the current query's first rows. Once they are up, the deferred layer
// (the files) still gathering gets the quieter settling status instead (useSearch).
const showSearchProgress = useDeferredLoading(awaitingFirstResults, {
  delay: 600,
  minDuration: 400
})
const showSearchSettling = useDeferredLoading(searchSettling, { delay: 300, minDuration: 400 })

function handleRetrySearch(): void {
  void handleSearchImmediate({ force: true })
}

const { lowBatteryMode, shouldAnimate } = useMotionGate()

const resultTransitionEnabled = computed(
  () => appSetting.animation?.resultTransition === true && !lowBatteryMode.value
)

type CoreBoxSendFeatureItem = TuffItem & {
  meta?: {
    interaction?: { type?: string; sendMode?: boolean }
    activationFeature?: CoreBoxSendFeatureItem
    payload?: Record<string, unknown>
  }
  interaction?: { type?: string; sendMode?: boolean }
}

function getFeatureInteraction(feature: CoreBoxSendFeatureItem | null | undefined) {
  return feature?.meta?.interaction || feature?.interaction
}

function isWidgetFeature(feature: CoreBoxSendFeatureItem | null | undefined): boolean {
  return getFeatureInteraction(feature)?.type === 'widget' || isPluginWidgetRenderItem(feature)
}

function isSendModeFeature(feature: CoreBoxSendFeatureItem | null | undefined): boolean {
  const interaction = getFeatureInteraction(feature)
  if (!interaction) return false
  if (interaction.sendMode === false) return false
  return interaction.sendMode === true || interaction.type === 'widget'
}

const activeSendTargetItem = computed<CoreBoxSendFeatureItem | null>(() => {
  if (!activeActivations.value || activeActivations.value.length === 0) return null
  for (const activation of activeActivations.value) {
    if (activation.id !== 'plugin-features') continue
    const meta = activation?.meta as {
      activationFeature?: CoreBoxSendFeatureItem
      feature?: CoreBoxSendFeatureItem
    }
    const feature = meta?.activationFeature || meta?.feature
    if (feature && isSendModeFeature(feature)) return feature
  }
  return null
})

const activeWidgetFeatureItem = computed<CoreBoxSendFeatureItem | null>(() => {
  if (!activeActivations.value || activeActivations.value.length === 0) return null
  for (const activation of activeActivations.value) {
    if (activation.id !== 'plugin-features') continue
    const meta = activation?.meta as { feature?: CoreBoxSendFeatureItem }
    const feature = meta?.feature
    if (feature && isWidgetFeature(feature)) return feature
  }
  return null
})

const isWidgetActivationActive = computed(() => Boolean(activeWidgetFeatureItem.value))
const isSendModeActive = computed(() => Boolean(activeSendTargetItem.value))
const canSubmitFeaturePrompt = computed(
  () => Boolean(activeSendTargetItem.value && searchVal.value.trim()) && !loading.value
)

function handleSubmitFeaturePrompt(): void {
  if (!canSubmitFeaturePrompt.value || !activeSendTargetItem.value) return
  void handleExecute(activeSendTargetItem.value)
}

function isPluginWidgetRenderItem(item: TuffItem | null | undefined): item is TuffItem {
  const render = item?.render
  if (render?.mode !== 'custom') return false
  const custom = render.custom
  if (!custom || !['vue', 'webcomponent', 'arrow'].includes(custom.type) || !custom.content) {
    return false
  }
  return !isDefaultWidgetRenderer(custom.content)
}

async function handleWidgetHostAction(
  payload: { actionId: string; payload?: Record<string, unknown> },
  item: TuffItem
): Promise<void> {
  if (!payload?.actionId) return

  const meta = (item.meta ?? {}) as NonNullable<TuffItem['meta']> & {
    payload?: Record<string, unknown>
  }
  const actionItem = {
    ...item,
    meta: {
      ...meta,
      actionId: payload.actionId,
      payload: {
        ...(meta.payload ?? {}),
        ...(payload.payload ?? {})
      }
    }
  }

  const declaredAction = actionItem.actions?.find((action) => action.id === payload.actionId)
  if (declaredAction?.type === 'navigate') {
    await actionPanel.executeAction(payload.actionId, actionItem)
    return
  }

  const activationState = await transport.send(CoreBoxEvents.item.execute, {
    eventId: crypto.randomUUID(),
    item: JSON.parse(JSON.stringify(actionItem)),
    actionId: payload.actionId
  })
  if (activationState !== null && activationState !== undefined) {
    applyCoreBoxActivationState(activationState)
  }
}

function getCoreBoxPluginActivationKey(activation: IProviderActivate): string | null {
  if (activation.id !== 'plugin-features') return null
  const meta = activation.meta as Record<string, unknown> | null | undefined
  const pluginName = typeof meta?.pluginName === 'string' ? meta.pluginName : ''
  const featureId = typeof meta?.featureId === 'string' ? meta.featureId : ''
  return pluginName && featureId ? `${pluginName}:${featureId}` : null
}

function mergeCoreBoxWidgetActivationState(
  next: IProviderActivate[] | null,
  previous: IProviderActivate[] | null
): IProviderActivate[] | null {
  if (!next?.length || !previous?.length) return next

  return next.map((activation) => {
    const activationKey = getCoreBoxPluginActivationKey(activation)
    if (!activationKey) return activation
    const previousActivation = previous.find(
      (candidate) => getCoreBoxPluginActivationKey(candidate) === activationKey
    )
    if (!previousActivation) return activation

    const nextMeta = (activation.meta ?? {}) as Record<string, unknown>
    const previousMeta = (previousActivation.meta ?? {}) as Record<string, unknown>
    const nextFeature = nextMeta.feature as TuffItem | undefined
    const previousFeature = previousMeta.feature as TuffItem | undefined
    const widgetFeature = isPluginWidgetRenderItem(nextFeature)
      ? nextFeature
      : isPluginWidgetRenderItem(previousFeature)
        ? previousFeature
        : null
    if (!widgetFeature) return activation
    const activationFeature = isPluginWidgetRenderItem(nextFeature)
      ? (nextMeta.activationFeature ?? previousMeta.activationFeature ?? previousFeature)
      : nextFeature

    return {
      ...previousActivation,
      ...activation,
      meta: {
        ...previousMeta,
        ...nextMeta,
        ...(activationFeature ? { activationFeature } : {}),
        feature: widgetFeature
      }
    }
  })
}

function applyCoreBoxActivationState(state: unknown): void {
  const activations = mergeCoreBoxWidgetActivationState(
    normalizeCoreBoxActivationState(state),
    activeActivations.value
  )
  activeActivations.value = activations
  const widgetFeature = activations
    ?.map((activation) => {
      const feature = (activation.meta as { feature?: TuffItem } | undefined)?.feature
      return isPluginWidgetRenderItem(feature) ? feature : null
    })
    .find((feature): feature is TuffItem => Boolean(feature))
  if (widgetFeature) {
    replaceSearchResults([widgetFeature])
    boxOptions.focus = 0
  }
}

function normalizeCoreBoxActivationState(state: unknown): IProviderActivate[] | null {
  if (!state) return null
  if (Array.isArray(state)) return state.length > 0 ? (state as IProviderActivate[]) : null
  if (typeof state !== 'object') return null

  const activeProviders = (state as { activeProviders?: unknown }).activeProviders
  if (!Array.isArray(activeProviders) || activeProviders.length === 0) return null

  return activeProviders
    .map<IProviderActivate | null>((provider) => {
      if (
        provider &&
        typeof provider === 'object' &&
        typeof (provider as { id?: unknown }).id === 'string'
      ) {
        return provider as IProviderActivate
      }

      if (typeof provider !== 'string' || provider.length === 0) {
        return null
      }

      if (provider.startsWith('plugin-features:')) {
        const pluginName = provider.slice('plugin-features:'.length)
        return {
          id: 'plugin-features',
          meta: pluginName ? { pluginName } : undefined
        }
      }
      return { id: provider }
    })
    .filter((activation): activation is IProviderActivate => Boolean(activation))
}

const widgetRenderItem = computed(() => {
  if (isWidgetActivationActive.value) {
    return res.value.find(isPluginWidgetRenderItem) ?? null
  }
  if (res.value.length !== 1) return null
  const item = res.value[0]
  return isPluginWidgetRenderItem(item) ? item : null
})

const lastWidgetItem = ref<TuffItem | null>(null)
watch(widgetRenderItem, (item) => {
  if (item) {
    lastWidgetItem.value = item
  }
})
watch(isWidgetActivationActive, (active) => {
  if (!active) {
    lastWidgetItem.value = null
  }
})

const widgetItemToRender = computed(() => {
  if (widgetRenderItem.value) return widgetRenderItem.value
  if (isWidgetActivationActive.value) return activeWidgetFeatureItem.value ?? lastWidgetItem.value
  return null
})
const isWidgetMode = computed(
  () => isWidgetActivationActive.value || Boolean(widgetRenderItem.value)
)

function handleClipboardChange() {
  // Force immediate search when clipboard changes (paste or clear)
  handleSearchImmediate()
}

const {
  handlePaste,
  clearClipboard,
  resetAutoPasteState,
  cleanup: cleanupClipboard
} = useClipboard(boxOptions, clipboardOptions, handleClipboardChange, searchVal)

const completionDisplay = computed(() => {
  if (
    !searchVal.value.trim() ||
    !activeItem.value ||
    isUIMode.value ||
    boxOptions.mode === BoxMode.FEATURE ||
    !activeItem.value.render
  ) {
    return ''
  }

  const completion =
    activeItem.value.render.completion ?? activeItem.value.render.basic?.title ?? ''

  return resolveCoreBoxCompletionDisplay(completion, searchVal.value, t)
})

const shouldLog = () => appSetting.diagnostics?.verboseLogs === true
function logDebug(...args: unknown[]) {
  if (!shouldLog()) return
  devLog(...args)
}

// Check if CoreBox is in UI mode (plugin webcontent view attached)
// Only hide results when hideResults is explicitly true (webcontent mode)
// Push mode features should show results (hideResults: false or undefined)
const isUIMode = computed(() => {
  if (!activeActivations.value?.length) return false
  // Check if any active provider has hideResults: true
  const result = activeActivations.value.some((activation) => activation.hideResults === true)
  logDebug('[CoreBox] isUIMode computed:', {
    activeActivationsCount: activeActivations.value.length,
    activations: activeActivations.value.map((a) => ({ id: a.id, hideResults: a.hideResults })),
    isUIMode: result
  })
  return result
})

// Check if input should be shown when providers are active
// Input should only be hidden/disabled when:
// - A webcontent UI view is attached (hideResults === true)
// - And NO active provider explicitly allows input (showInput === true)
// For push-mode (hideResults === false/undefined), input must remain usable.
const shouldShowInput = computed(() => {
  if (!activeActivations.value?.length) return true

  const isWebcontentMode = activeActivations.value.some((a) => a.hideResults === true)
  if (!isWebcontentMode) return true

  return activeActivations.value.some((a) => a.showInput === true)
})
// The bar-wide glow is the searching cue. Without motion (reduced motion or low battery: the one
// motion gate) the status texts are shown in its place, the settling one included.
const searchPulseAnimated = computed(() => shouldAnimate())
const showSearchPulse = computed(
  () =>
    showSearchProgress.value &&
    shouldShowInput.value &&
    !searchError.value &&
    searchPulseAnimated.value &&
    // A header-less DivisionBox still renders this header, hidden; nothing to light there.
    !isDivisionBoxMode()
)
/**
 * What the search status announcer says. It is always mounted, on the wrapper like the action
 * feedback's: several screen readers (VoiceOver with Chromium among them) do not announce a live
 * region that is inserted already filled, which is how the status texts used to arrive. It stays
 * silent wherever those texts never spoke: a DivisionBox, a hidden input, a failed search.
 */
const searchStatusMessage = computed(() => {
  const message = showSearchProgress.value
    ? t('corebox.searching')
    : showSearchSettling.value
      ? t('corebox.searchingMore')
      : ''
  if (!message || isDivisionBoxMode() || !shouldShowInput.value || searchError.value) return ''
  return message
})
const activeActivationsList = computed<IProviderActivate[]>(() => activeActivations.value ?? [])
// DivisionBox mode computed properties
const isDivisionBox = computed(() => isDivisionBoxMode())
const divisionBoxConfig = computed(() => windowState.divisionBox?.config)
const divisionBoxMeta = computed(() => windowState.divisionBox?.meta)

// UI visibility based on DivisionBox config
// In DivisionBox mode, wait for config to arrive before showing input
const showInput = computed(() => {
  if (!isDivisionBox.value) return true
  // Wait for config to arrive in DivisionBox mode
  if (!divisionBoxConfig.value) return false
  return divisionBoxConfig.value.ui?.showInput !== false
})

const showDivisionBoxHeader = computed(() => {
  if (!isDivisionBox.value) return false
  if (!divisionBoxConfig.value) return true
  return divisionBoxConfig.value.header?.show !== false
})

const inputPlaceholder = computed(() => {
  if (isDivisionBox.value && divisionBoxConfig.value?.ui?.inputPlaceholder) {
    return divisionBoxConfig.value.ui.inputPlaceholder
  }
  return undefined
})

// In DivisionBox mode, create a provider from the session meta
const divisionBoxProviders = computed<IProviderActivate[]>(() => {
  if (!isDivisionBox.value || !divisionBoxMeta.value) return []

  const meta = divisionBoxMeta.value

  // `normalizeCoreBoxIcon` is the same normalizer the CoreBox pill uses: it keeps the declared
  // icon type (a file icon must stay `file` so the renderer resolves it through `tfile://`
  // instead of rendering an empty class icon) and repairs iconify/`ri:` class values.
  const icon = meta.icon
    ? normalizeCoreBoxIcon(meta.icon)
    : { type: 'class' as const, value: 'i-carbon-application' }

  return [
    {
      id: meta.pluginId || 'division-box',
      name: meta.title || 'DivisionBox',
      icon
    }
  ]
})

// Merge activeActivations with divisionBoxProviders
const effectiveProviders = computed<IProviderActivate[]>(() => {
  if (isDivisionBox.value) return divisionBoxProviders.value
  return activeActivationsList.value
})

const { cleanup: cleanupVisibility, checkAutoClear } = useVisibility({
  boxOptions,
  searchVal,
  clipboardOptions,
  handlePaste,
  boxInputRef,
  deactivateAllProviders
})

const featureModeEnteredAt = ref<number | null>(null)

watch(
  () => boxOptions.mode,
  (mode, prevMode) => {
    if (mode === BoxMode.FEATURE && prevMode !== BoxMode.FEATURE) {
      featureModeEnteredAt.value = Date.now()
      return
    }
    if (prevMode === BoxMode.FEATURE && mode !== BoxMode.FEATURE) {
      if (featureModeEnteredAt.value) {
        checkAutoClear(featureModeEnteredAt.value)
      }
      featureModeEnteredAt.value = null
    }
  }
)

type ItemRef = HTMLElement | ComponentPublicInstance
const itemRefs = ref<ItemRef[]>([])

// Track result batch changes for animation
const renderedItemIds = ref<Set<string>>(new Set())
const newItemIds = ref<Set<string>>(new Set())
let lastResultIds: Set<string> = new Set()

/**
 * Compute overlap ratio between two ID sets
 */
function computeOverlapRatio(oldIds: Set<string>, newIds: Set<string>): number {
  if (oldIds.size === 0 && newIds.size === 0) return 1
  if (oldIds.size === 0 || newIds.size === 0) return 0
  let overlap = 0
  for (const id of newIds) {
    if (oldIds.has(id)) overlap++
  }
  return overlap / Math.max(oldIds.size, newIds.size)
}

let resWatchTimerId: ReturnType<typeof setTimeout> | null = null

watch(res, (newRes) => {
  itemRefs.value = []
  const currentIds = new Set(newRes.map((item) => item.id))
  const overlapRatio = computeOverlapRatio(lastResultIds, currentIds)

  // A "full refresh" is the first results after an empty state, or a near-total
  // swap (new query). Previously a major change bumped a batch key that re-keyed
  // the whole list container, tearing down every BoxItem and repainting from
  // blank through <Transition mode="out-in"> — the root cause of the switch
  // flicker. Now the list stays mounted (stable key) and Vue patches items by
  // id; the per-item stagger animates the new set in when enabled.
  const isFullRefresh = (overlapRatio < 0.3 && lastResultIds.size > 0) || lastResultIds.size === 0

  if (resWatchTimerId !== null) {
    clearTimeout(resWatchTimerId)
    resWatchTimerId = null
  }

  if (isFullRefresh && currentIds.size > 0) {
    renderedItemIds.value = new Set(currentIds)
    newItemIds.value = new Set(currentIds)
    resWatchTimerId = setTimeout(() => {
      newItemIds.value = new Set()
      resWatchTimerId = null
    }, 500)
  } else {
    const newIds = new Set<string>()
    for (const id of currentIds) {
      if (!renderedItemIds.value.has(id)) {
        newIds.add(id)
        renderedItemIds.value.add(id)
      }
    }
    newItemIds.value = newIds

    if (newIds.size > 0) {
      resWatchTimerId = setTimeout(() => {
        newItemIds.value = new Set()
        resWatchTimerId = null
      }, 320)
    }

    for (const id of renderedItemIds.value) {
      if (!currentIds.has(id)) {
        renderedItemIds.value.delete(id)
      }
    }
  }

  lastResultIds = currentIds
})

function setItemRef(el: Element | ComponentPublicInstance | null, index: number): void {
  if (!el) return
  if (el instanceof HTMLElement) {
    itemRefs.value[index] = el
    return
  }
  if ('$el' in el) {
    itemRefs.value[index] = el as ComponentPublicInstance
  }
}

const { scrollActiveItemIntoView, openMetaOverlay } = useKeyboard(
  boxOptions,
  res,
  select,
  scrollbar,
  searchVal,
  handleExecute,
  handleExit,
  computed(() => boxInputRef.value?.inputEl),
  clipboardOptions,
  clearClipboard,
  activeActivations,
  handlePaste,
  itemRefs,
  handleDeactivateProvider
)
useChannel(boxOptions, searchVal)

const { focusWindowAndInput, focusInput, getSummonId } = useFocus({
  boxInputRef,
  getExpectedTarget: () => (shouldShowInput.value ? 'input' : isUIMode.value ? 'plugin' : 'none')
})

function focusCoreBoxInput(): void {
  if (!shouldShowInput.value) return

  void nextTick(() => {
    const owner = getSummonId()
    focusInput(owner)
    // Native window.focus() runs shortly after the show event and can move focus back to body.
    window.setTimeout(() => {
      if (shouldShowInput.value) focusInput(owner)
    }, 160)
  })
}

function handleCoreBoxWindowFocus(): void {
  focusCoreBoxInput()
}

const copyPreviewHandler = async (payload: CoreBoxPreviewCopyRequest) => {
  if (payload.item) {
    try {
      await transport.send(CoreBoxEvents.item.execute, { item: payload.item })
      toast.success(t('corebox.previewCopied'))
    } catch {
      toast.error(t('corebox.copyFailed'))
    }
    return
  }

  if (!payload.value) return
  try {
    await transport.send(ClipboardEvents.write, { text: payload.value })
    toast.success(t('corebox.previewCopied'))
  } catch {
    toast.error(t('corebox.copyFailed'))
  }
}
const unregCopyPreview = transport.on(CoreBoxEvents.preview.copy, copyPreviewHandler)

// Handle UI mode exit event from main process (ESC pressed in plugin UI view)
const handleUIModeExited = (payload?: { resetInput?: boolean }) => {
  logDebug('[CoreBox] UI mode exited from main process, deactivating providers')
  pluginUiState.value = null
  deactivateAllProviders().catch((error) => {
    logDebug('[CoreBox] Failed to deactivate providers on UI mode exit:', error)
  })

  // Reset input state if requested
  if (payload?.resetInput) {
    boxOptions.mode = BoxMode.INPUT
  }

  const owner = getSummonId()
  setTimeout(() => {
    focusInput(owner)
  }, 150)
}
const unregUIModeExited = transport.on(CoreBoxEvents.ui.uiModeExited, handleUIModeExited)

// Handle main-initiated provider activations (e.g. global shortcut opening a webcontent or push feature)
const unregActivationChanged = transport.on(CoreBoxEvents.provider.activationChanged, (payload) => {
  const activations = Array.isArray(payload?.activations) ? payload.activations : []
  cancelPendingSearch()
  applyCoreBoxActivationState(activations)
  const pluginActivation = activations.find((activation) => activation.id === 'plugin-features')
  if (pluginActivation) {
    boxOptions.mode = BoxMode.FEATURE
    const meta = pluginActivation.meta as { feature?: unknown } | undefined
    if (meta?.feature) {
      boxOptions.data = { ...(boxOptions.data ?? {}), feature: meta.feature }
    }
    if (pluginActivation.hideResults === true) {
      searchVal.value = ''
      replaceSearchResults([])
    }
  } else if (activations.length === 0 && boxOptions.mode === BoxMode.FEATURE) {
    boxOptions.mode = BoxMode.INPUT
    boxOptions.data = {}
  }
})

async function deactivateProviderVoid(id?: string): Promise<void> {
  await deactivateProvider(id)
}

// Detach & Flow hooks
const detach = useDetach({
  searchVal,
  res,
  boxOptions,
  isUIMode,
  activeActivations: activeActivationsList,
  deactivateProvider: deactivateProviderVoid
})

// Action Panel hook
const actionPanel = useActionPanel({
  dispatchFlow: detach.dispatchFlow,
  refreshSearch: handleSearchImmediate,
  onActivationState: applyCoreBoxActivationState,
  onPrimaryExecute: handleExecute,
  navigate: (path) => {
    void transport.send(CoreBoxEvents.ui.hide, undefined).catch(() => {})
    void router.push(path).catch(() => {})
  }
})

// The ⌘K panel grew the window for itself: paint the space it added instead of the desktop. And
// while the card shows a Flow page, everything of CoreBox under it goes out of focus.
const { fill: metaPanelFill, blur: metaPanelBlur } = useMetaPanelState()

// Channel: focus input
const unregFocusInput = transport.on(CoreBoxEvents.input.focus, () => focusCoreBoxInput())

const unregPluginUiState = transport.on(
  coreBoxPluginUiStateEvent,
  (payload: CoreBoxPluginUiStatePayload | null | undefined) => {
    if (!payload || (!payload.layout && !payload.form && !payload.emptyState)) {
      pluginUiState.value = null
      if (boxOptions.layout?.declarative) {
        boxOptions.layout = undefined
      }
      return
    }

    pluginUiState.value = payload
    if (payload.layout) {
      boxOptions.layout = {
        mode: payload.layout.mode,
        ...(payload.layout.mode === 'grid'
          ? {
              grid: {
                columns: payload.layout.columns ?? 4,
                gap: 10,
                itemSize: 'medium'
              }
            }
          : {}),
        declarative: payload.layout
      }
    } else if (payload.layout === null && boxOptions.layout?.declarative) {
      boxOptions.layout = undefined
    }
  }
)

onMounted(() => {
  resetAutoPasteState()
  window.addEventListener('corebox:shown', focusCoreBoxInput)
  window.addEventListener('focus', handleCoreBoxWindowFocus)
  focusCoreBoxInput()
})

onBeforeUnmount(() => {
  cleanupClipboard()
  cleanupVisibility()
  unregUIModeExited()
  unregActivationChanged()
  unregFocusInput()
  unregPluginUiState()
  unregCopyPreview()
  window.removeEventListener('corebox:shown', focusCoreBoxInput)
  window.removeEventListener('focus', handleCoreBoxWindowFocus)
  if (resWatchTimerId !== null) {
    clearTimeout(resWatchTimerId)
    resWatchTimerId = null
  }
})

async function handleTogglePin(): Promise<void> {
  const nextPinned = appSetting.tools.autoHide
  const previousAutoHide = appSetting.tools.autoHide

  appSetting.tools.autoHide = !nextPinned

  try {
    const response = await transport.send(CoreBoxEvents.ui.setPinned, { pinned: nextPinned })
    appSetting.tools.autoHide = !response.pinned
  } catch (error) {
    appSetting.tools.autoHide = previousAutoHide
    devLog('[CoreBox] Failed to toggle window pin:', error)
  }
}

function handleItemTrigger(index: number, item: TuffItem): void {
  if (item.kind === 'file') {
    if (boxOptions.focus !== index) {
      boxOptions.focus = index
      return
    }
  }

  handleExecute(item)
}

/**
 * The preview pane follows the selection with hysteresis, so arrowing through a list that mixes
 * files with apps does not flip the results column between full and 40% width on every step.
 * - A file opens the pane at once, or switches the open pane to it. An installed plugin's row does
 *   the same with its management pane.
 * - Off those rows, the pane closes only once the selection has rested on other rows for
 *   PREVIEW_CLOSE_DELAY_MS; until then it keeps showing the last one, not the row selected now.
 *   That also covers a refresh of the same query whose fast snapshot drops the row for a moment.
 * - It closes at once when there is nothing to go back to: no row is selected, or a new or cleared
 *   query has replaced the results and the shown row is not among them.
 */
const PREVIEW_CLOSE_DELAY_MS = 200
/** What the pane shows: the selected file, or the last one while the pane waits to close. */
const addonItem = shallowRef<TuffItem | undefined>(undefined)
/** The query of the rows the shown file was selected from. */
let addonQuery = ''
let addonCloseTimer: ReturnType<typeof setTimeout> | null = null
/**
 * The query the rows on screen answer: the input text when they last changed. Written in sync with
 * `res`, so the pre-flush watcher below never reads it a render late.
 */
let rowsQuery = searchVal.value
watch(res, () => (rowsQuery = searchVal.value), { flush: 'sync' })

function cancelAddonClose(): void {
  if (addonCloseTimer === null) return
  clearTimeout(addonCloseTimer)
  addonCloseTimer = null
}

function closeAddon(): void {
  cancelAddonClose()
  addonType.value = undefined
  addonItem.value = undefined
}

const activePluginMeta = computed(() => {
  const activation = activeActivations.value?.find((entry) => entry?.id === 'plugin-features')
  const meta = activation?.meta as { pluginName?: string; featureId?: string } | undefined
  return {
    pluginName: pluginUiState.value?.pluginName ?? meta?.pluginName ?? null,
    featureId: pluginUiState.value?.featureId ?? meta?.featureId ?? null
  }
})

const activePluginForm = computed(() => pluginUiState.value?.form ?? null)

const activePluginEmptyState = computed(() => {
  if (activePluginForm.value) return null
  const spec = pluginUiState.value?.emptyState ?? null
  if (!spec) return null
  if (spec.kind === 'setup' || spec.kind === 'permission') return spec
  return res.value.length === 0 ? spec : null
})

const showDeclarativeOverlayView = computed(
  () => Boolean(activePluginForm.value) || Boolean(activePluginEmptyState.value)
)

const effectiveLayout = computed<TuffContainerLayout | undefined>(() => {
  const declarative = pluginUiState.value?.layout
  if (declarative) {
    return {
      ...(boxOptions.layout ?? {}),
      mode: declarative.mode,
      ...(declarative.mode === 'grid'
        ? {
            grid: {
              columns: declarative.columns ?? boxOptions.layout?.grid?.columns ?? 4,
              gap: boxOptions.layout?.grid?.gap ?? 10,
              itemSize: boxOptions.layout?.grid?.itemSize ?? 'medium'
            }
          }
        : {}),
      declarative
    }
  }
  return boxOptions.layout
})

const activePluginFeatureKey = computed(() => {
  const activation = activeActivations.value?.find((entry) => entry?.id === 'plugin-features')
  if (!activation) return ''
  const meta = activation.meta as { pluginName?: string; featureId?: string } | undefined
  return `${meta?.pluginName ?? ''}:${meta?.featureId ?? ''}`
})

watch(activePluginFeatureKey, (nextKey, prevKey) => {
  if (prevKey && nextKey !== prevKey) {
    pluginUiState.value = null
    if (boxOptions.layout?.declarative) {
      boxOptions.layout = undefined
    }
  }
})

function shouldHideItemSourceBadge(item: TuffItem): boolean {
  if (addonType.value) return true
  const activePlugin = activePluginMeta.value.pluginName
  if (!activePlugin) return false
  return item.meta?.pluginName === activePlugin || item.source?.name === activePlugin
}

function getListSectionHeader(items: readonly TuffItem[], index: number): TuffItemSection | null {
  const current = items[index]
  const currentSection = current?.section ?? current?.render?.section
  if (!currentSection?.title) return null
  if (index === 0) return currentSection
  const previous = items[index - 1]
  const previousSection = previous?.section ?? previous?.render?.section
  return previousSection?.id === currentSection.id ? null : currentSection
}

function handleDeclarativeFormSubmitted(): void {
  if (pluginUiState.value) {
    pluginUiState.value = { ...pluginUiState.value, form: null }
  }
  focusCoreBoxInput()
}

function handleDeclarativeFormCancel(): void {
  if (pluginUiState.value) {
    pluginUiState.value = { ...pluginUiState.value, form: null }
  }
  focusCoreBoxInput()
}

function handleDeclarativeEmptyResolved(): void {
  if (pluginUiState.value) {
    pluginUiState.value = { ...pluginUiState.value, emptyState: null }
  }
  const activation = activeActivations.value?.find((entry) => entry?.id === 'plugin-features')
  const meta = activation?.meta as
    | { pendingWebContentSetup?: boolean; feature?: TuffItem }
    | undefined
  if (meta?.pendingWebContentSetup && meta.feature) {
    void handleExecute(meta.feature, { clearQuery: true })
    return
  }
  void handleSearchImmediate({ force: true })
  focusCoreBoxInput()
}

function handleDeclarativeEmptyAction(): void {
  void handleSearchImmediate({ force: true })
}

watch(
  showDeclarativeOverlayView,
  (showing) => {
    hasDeclarativeOverlay.value = showing
    if (showing && addonType.value) {
      closeAddon()
    }
  },
  { immediate: true, flush: 'sync' }
)

watch(
  activeItem,
  (item: TuffItem | undefined) => {
    // A new query moves the selection to row 0 while the previous query's rows are still up, and a
    // cleared one keeps them up until the grid lands. None of them is the new query's: the pane
    // stays as it is until its rows replace them, instead of previewing a file from the old ones.
    if (loading.value && searchVal.value !== rowsQuery) return
    const hasDeclarativeDetail = Boolean(item?.render?.detail ?? item?.detail)
    const allowDeclarativeDetail = effectiveLayout.value?.declarative?.showDetail !== false
    const paneType = showDeclarativeOverlayView.value
      ? undefined
      : item?.kind === 'file'
        ? 'preview'
        : readPluginEntitySnapshot(item)
          ? 'plugin'
          : hasDeclarativeDetail && allowDeclarativeDetail
            ? 'detail'
            : undefined
    if (paneType) {
      cancelAddonClose()
      addonItem.value = item
      addonQuery = rowsQuery
      addonType.value = paneType
      return
    }
    if (!addonType.value) return

    const shownId = addonItem.value?.id
    const replaced = rowsQuery !== addonQuery && !res.value.some((result) => result.id === shownId)
    if (!item || replaced) {
      closeAddon()
      return
    }
    cancelAddonClose()
    addonCloseTimer = setTimeout(closeAddon, PREVIEW_CLOSE_DELAY_MS)
  },
  { immediate: true }
)

onBeforeUnmount(cancelAddonClose)

const pinIcon = computed<ITuffIcon>(() => ({
  type: 'class',
  value: appSetting.tools.autoHide ? 'i-ri-pushpin-2-line' : 'i-ri-pushpin-2-fill',
  status: 'normal'
}))

const isGridMode = computed(() => effectiveLayout.value?.mode === 'grid')

function handleGridSelect(index: number, item: TuffItem): void {
  handleItemTrigger(index, item)
}

/**
 * The preview pane's open-with control is a shortcut for the same thing Enter does on the focused
 * item, so it runs the identical execute path (item actions, hide, clipboard bookkeeping). It acts
 * on the file the pane shows, which is the focused item except while the pane waits to close.
 */
function handlePreviewOpen(): void {
  if (!addonItem.value) return
  handleExecute(addonItem.value)
}

/**
 * Launching a feature from the plugin entity inspection pane must not forward the search query
 * used to locate the plugin (e.g. "touch-translation") as initial input to the opened Surface or
 * Widget.
 */
function handleRunPluginEntityFeature(featureItem: TuffItem): void {
  void handleExecute(featureItem, { clearQuery: true })
}

const pluginEntityActionPending = ref(false)

/** A management step on the plugin the pane shows, through the same path as its ⌘K row. */
async function handlePluginEntityAction(
  actionId: PluginEntityActionId,
  item: TuffItem | undefined = addonItem.value ?? activeItem.value
): Promise<void> {
  if (!item || pluginEntityActionPending.value) return
  pluginEntityActionPending.value = true
  try {
    await actionPanel.executeAction(actionId, item)
  } finally {
    pluginEntityActionPending.value = false
  }
}

/** Clicking the unified footer's primary ↵ button runs the exact same path as pressing Enter. */
function handleFooterPrimaryAction(): void {
  const target = widgetItemToRender.value ?? activeItem.value
  if (!target) return
  if (addonType.value === 'plugin' && readPluginEntitySnapshot(target)) {
    const snapshot = readPluginEntitySnapshot(target)
    if (snapshot && snapshot.primaryAction !== 'plugin-entity:run-feature') {
      void handlePluginEntityAction(snapshot.primaryAction, target)
      return
    }
  }
  handleExecute(target)
}

/** Clicking the unified footer's ⌘K button opens MetaOverlay via the same path as the shortcut. */
function handleFooterOpenActions(): void {
  const target = widgetItemToRender.value ?? activeItem.value ?? null
  if (!target) return
  openMetaOverlay?.(target)
}

/**
 * Opening with a non-default application.
 *
 * Deliberately not `handleExecute`: that path runs the item's own action, which for a file means
 * the OS default — the one application this menu exists to bypass. The window still hides, so the
 * outcome matches every other way of opening a result from the box.
 */
async function handlePreviewOpenWith(applicationId: string): Promise<void> {
  const filePath = addonItem.value?.meta?.file?.path
  if (!filePath) return

  if (!applicationId) {
    showCoreBoxFooterFeedback(t('fileInfo.deepMatchNavigationUnsupported'), 'error')
    return
  }
  try {
    const match = addonItem.value?.meta?.deepMatch
    const result = await transport.send(AppEvents.fileIndex.openWith, {
      path: filePath,
      applicationId,
      lineNumber: match?.lineNumber,
      pageNumber: match?.pageNumber
    })
    if (!result.success) {
      showCoreBoxFooterFeedback(
        t(
          result.errorCode === 'FILE_INDEX_OPEN_WITH_NAVIGATION_UNSUPPORTED'
            ? 'fileInfo.deepMatchNavigationUnsupported'
            : 'corebox.actions.failed'
        ),
        'error'
      )
      return
    }
  } catch (error) {
    devLog('[CoreBox] Preview open-with failed')
    showCoreBoxFooterFeedback(t('corebox.actions.failed'), 'error')
    return
  }

  void transport.send(CoreBoxEvents.ui.hide, undefined).catch(() => {})
}

/**
 * BoxGrid wraps tiles past what fits at their minimum width; the keyboard has to step rows by that
 * same count. The window keeps its height on purpose — a re-wrap while the preview pane slides in
 * would otherwise resize the window mid-animation — and the list scrolls instead.
 *
 * Only a re-wrap of the tiles already on screen can push the selection out of view. A grid that
 * mounts for new results reports its columns too, and revealing then measures a window that is
 * still growing for those results: the timed re-run lands mid-animation and scrolls the sections
 * above row 0 away (the first grid after clearing an attachment ended 144px down). New results are
 * the results watcher's below.
 */
let gridColumnsResults: TuffItem[] | null = null
function handleGridColumnsChange(columns: number): void {
  const rewrap = gridColumnsResults === res.value
  gridColumnsResults = res.value
  if (boxOptions.visibleGridColumns === columns) return
  boxOptions.visibleGridColumns = columns
  if (rewrap) revealActiveItemAfterReflow()
}

/**
 * Re-run the focus scroll once the grid has re-wrapped and the tiles have finished collapsing.
 * Selecting a file opens the preview pane, which squeezes the grid onto more rows and pushes the
 * very row just selected below the fold — after the key handler already scrolled.
 */
const TILE_REFLOW_SETTLE_MS = 260
function revealActiveItemAfterReflow(): void {
  void nextTick(scrollActiveItemIntoView)
  window.setTimeout(scrollActiveItemIntoView, TILE_REFLOW_SETTLE_MS)
}

watch(addonType, () => {
  if (isGridMode.value) revealActiveItemAfterReflow()
})

/**
 * Results that change under the list must not strand the highlight off-screen. Focus-only changes
 * (a key press, a click) are left to useKeyboard, which already scrolls for them.
 * - A new query's first results start at the top, where useSearch has already reset the focus. So
 *   do the first results after CoreBox is shown again: useSearch re-runs the same query from row 0,
 *   and the list is still scrolled wherever it was left when the box was hidden.
 * - A streamed re-rank or refresh that moves the selection to another row brings it back into
 *   view, but only if the highlight was on screen before: a list the user scrolled away from stays
 *   where they put it. The selection moves when it follows the row the user picked, or when a later
 *   batch hands that row back after a refresh snapshot dropped it and focus fell back to row 0;
 *   an untouched default never moves (useSearch keeps it on row 0).
 */
// The query of the results on screen; `null` once a re-show has made the next results fresh.
let resultsQuery: string | null = searchVal.value
// The res watcher above hands `itemRefs` a fresh array before each re-render; keep the one the
// rows on screen registered into, so the pre-flush check can measure a row before it moves.
let onScreenItemRefs = itemRefs.value
let followedRowWasOnScreen = false

function isRowOnScreen(itemRef: ItemRef | undefined): boolean {
  const row = itemRef instanceof HTMLElement ? itemRef : itemRef?.$el
  const viewport: unknown = scrollbar.value?.$el
  if (!(row instanceof HTMLElement) || !(viewport instanceof HTMLElement)) return false
  const rowRect = row.getBoundingClientRect()
  const viewportRect = viewport.getBoundingClientRect()
  return rowRect.bottom > viewportRect.top && rowRect.top < viewportRect.bottom
}

watch(
  [res, () => boxOptions.focus],
  ([items, focus], [previousItems, previousFocus]) => {
    followedRowWasOnScreen =
      items !== previousItems &&
      focus !== previousFocus &&
      isRowOnScreen(onScreenItemRefs[previousFocus])
  },
  { flush: 'pre' }
)

watch(
  [res, () => boxOptions.focus],
  ([items], [previousItems]) => {
    onScreenItemRefs = itemRefs.value
    if (items === previousItems) return
    if (searchVal.value !== resultsQuery) {
      resultsQuery = searchVal.value
      scrollbar.value?.scrollTo(0, 0)
    } else if (followedRowWasOnScreen) {
      scrollActiveItemIntoView()
    }
  },
  { flush: 'post' }
)

function expectFreshResults(): void {
  resultsQuery = null
}
onMounted(() => window.addEventListener('corebox:shown', expectFreshResults))
onBeforeUnmount(() => window.removeEventListener('corebox:shown', expectFreshResults))

async function handleDeactivateProvider(id?: string): Promise<void> {
  await deactivateProvider(id)
  await focusWindowAndInput()
}

const { themeConfig, themeCSSVars, canvasConfig, canvasEnabled } = useCoreBoxTheme()
const showLogo = computed(() => themeConfig.value.logo.position !== 'hidden')
const logoOrderRight = computed(() => themeConfig.value.logo.position === 'right')
const inputBorderClass = computed(() => `CoreBoxInputBorder-${themeConfig.value.input.border}`)
const inputBgClass = computed(() => `CoreBoxInputBg-${themeConfig.value.input.background}`)
const resultHoverClass = computed(
  () => `CoreBoxResultHover-${themeConfig.value.results.hoverStyle}`
)

const shouldShowResultArea = computed(
  () => !isUIMode.value && (res.value.length > 0 || showDeclarativeOverlayView.value)
)

type CoreBoxCanvasArea = 'logo' | 'input' | 'tags' | 'actions' | 'results' | 'addon' | 'footer'

const isCanvasLayout = computed(() => canvasEnabled.value && !isDivisionBox.value)
const canvasAreaMap = computed(() => {
  const map = new Map<string, { x: number; y: number; w: number; h: number; visible?: boolean }>()
  for (const item of canvasConfig.value.items) {
    map.set(item.area, item)
  }
  return map
})
const isCanvasFooterHidden = computed(
  () => isCanvasLayout.value && canvasAreaMap.value.get('footer')?.visible === false
)

/**
 * What an action did ("已复制") shows in the footer while the footer is on screen. When it is not,
 * the header's status slot shows it instead, so a ⌘K action is never silent. The footer is off
 * screen when it is not rendered (no result area: a plugin view fills the box, or there are no
 * rows), when a canvas layout explicitly hides its `footer` area, and when it is parked below the
 * results for an item that hides its hints (a plugin widget, an item hiding every hint). One live
 * region, the wrapper's, announces it wherever it shows: never twice, and not again when it
 * changes place.
 */
const actionFeedback = useCoreBoxFooterFeedback()
const footerRef = ref<InstanceType<typeof CoreBoxFooter> | null>(null)
const footerOnScreen = computed(
  () => !isCanvasFooterHidden.value && footerRef.value?.onScreen === true
)
const headerActionFeedback = computed(() => (footerOnScreen.value ? null : actionFeedback.value))

/**
 * Fraction of the results row the list keeps when the preview pane is open; mirrors
 * `.CoreBoxRes-Main.compressed { width: 40% }` below.
 */
const COMPRESSED_RESULTS_FRACTION = 0.4

const resultsRootRef = ref<HTMLElement | null>(null)
const wrapperRef = ref<HTMLElement | null>(null)
const scrollContentRef = ref<HTMLElement | null>(null)
const listRef = ref<HTMLElement | null>(null)
const selectionBlockRef = ref<ComponentPublicInstance | null>(null)
const { width: resultsRootWidth } = useElementSize(resultsRootRef)

useResultExposure({
  items: res,
  root: resultsRootRef,
  query: searchVal,
  kind: computed(() =>
    !searchVal.value && !activeActivations.value?.length ? 'recommendation' : 'search'
  ),
  surface: () => (isDivisionBoxMode() ? 'division-box' : 'core-box')
})

/**
 * Width BoxGrid may lay out in, known in the same render that toggles the preview pane, so the
 * column count lands together with the compact state rather than a frame later. Canvas layouts
 * size the results area themselves; BoxGrid measures there.
 */
const gridAvailableWidth = computed(() => {
  if (isCanvasLayout.value || resultsRootWidth.value <= 0) return undefined
  return addonType.value
    ? resultsRootWidth.value * COMPRESSED_RESULTS_FRACTION
    : resultsRootWidth.value
})

/**
 * FLIP around a layout change of the results area: rects are captured before this component
 * re-renders (pre-flush), the DOM settles in one pass — the results column's width, the compact
 * tiles and the column count all switch together — and each row and tile is played from its old
 * box to its new one with transforms only. Nothing is transitioned in layout, which is what kept
 * the collapse from stuttering.
 *
 * The FLIP runs on `element.animate()`, which neither the reduced-motion media query nor the
 * low-battery attribute can stop, so it asks the motion gate; without it the layout just lands.
 *
 * A grid replacing the list (a cleared query whose recommendations land as the pane closes) has
 * nothing to play from: the rows on screen are the list's, keyed by the same item ids as the
 * tiles, which would morph out of full-width rows.
 */
let pendingFlipSnapshot: FlipSnapshot | null = null
function captureResultsLayout(): void {
  if (pendingFlipSnapshot || !isGridMode.value || listRef.value || !shouldAnimate()) return
  const snapshot = captureFlipSnapshot(scrollContentRef.value)
  if (!snapshot) return
  pendingFlipSnapshot = snapshot
  void nextTick(() => {
    pendingFlipSnapshot = null
    if (shouldAnimate()) playFlip(scrollContentRef.value, snapshot)
  })
}

watch(addonType, captureResultsLayout, { flush: 'pre' })
watch(gridAvailableWidth, captureResultsLayout, { flush: 'pre' })

/**
 * List mode: one selection block moves between the rows (D8), and rows a result update moved
 * slide to their new place (G, behind the result-transition setting), carrying the block with
 * its row. Grid mode keeps the tile highlight and the FLIP above.
 */
const selectionBlock = useSelectionBlock({
  container: listRef,
  block: () => selectionBlockRef.value?.$el as HTMLElement | undefined,
  focus: () => boxOptions.focus,
  items: () => res.value,
  shouldAnimate,
  pointerIdleHost: wrapperRef
})

useListFlip({
  container: listRef,
  viewport: () => scrollbar.value?.$el as HTMLElement | undefined,
  items: () => res.value,
  enabled: () => resultTransitionEnabled.value,
  shouldAnimate,
  follower: selectionBlock.follower
})

/**
 * Whether the list FLIP can play: the setting is on (never on low battery) and the motion gate is
 * open. The list opts out of scroll anchoring then (`item-list--flip`); with it off, the browser's
 * default anchoring keeps rows on screen where they are.
 */
const listFlipEnabled = computed(() => resultTransitionEnabled.value && shouldAnimate())

function getCanvasAreaStyle(area: CoreBoxCanvasArea): Record<string, string> | undefined {
  if (!isCanvasLayout.value) {
    return undefined
  }

  const item = canvasAreaMap.value.get(area)
  if (!item || item.visible === false) {
    return { display: 'none' }
  }

  return {
    gridColumn: `${item.x + 1} / span ${item.w}`,
    gridRow: `${item.y + 1} / span ${item.h}`
  }
}

/**
 * Places the unified footer inside `.CoreBoxRes`'s canvas grid when canvas layout is active.
 * A canvas preset without an explicit `footer` item still spans the full grid width rather than
 * hiding the footer or collapsing it into a single narrow auto-placed column.
 */
const footerCanvasStyle = computed((): Record<string, string> | undefined => {
  if (!isCanvasLayout.value) {
    return undefined
  }

  const item = canvasAreaMap.value.get('footer')
  if (!item) {
    return { gridColumn: '1 / -1' }
  }
  if (item.visible === false) {
    return { display: 'none' }
  }

  return {
    gridColumn: `${item.x + 1} / span ${item.w}`,
    gridRow: `${item.y + 1} / span ${item.h}`
  }
})

const wrapperStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {
    ...themeCSSVars.value
  }

  if (isCanvasLayout.value) {
    style['--corebox-canvas-columns'] = String(canvasConfig.value.columns)
    style['--corebox-canvas-row-height'] = `${canvasConfig.value.rowHeight}px`
    style['--corebox-canvas-gap'] = `${canvasConfig.value.gap}px`
  }

  if (canvasConfig.value.colorVars) {
    Object.assign(style, canvasConfig.value.colorVars)
  }

  return style
})

const customCss = computed(() => {
  const cssText = [themeConfig.value.customCSS, canvasConfig.value.customCSS]
    .filter(Boolean)
    .join('\n')
  return sanitizeUserCss(cssText)
})
</script>

<template>
  <teleport to="body">
    <TxBaseSurface
      class="CoreBox-Mask"
      system-backdrop
      fake
      color="var(--tx-fill-color)"
      :opacity="0.75"
    />
  </teleport>

  <div
    ref="wrapperRef"
    class="CoreBox-Wrapper"
    :style="wrapperStyle"
    :class="[
      inputBorderClass,
      inputBgClass,
      resultHoverClass,
      { 'CoreBox-Wrapper--canvas': isCanvasLayout },
      { 'CoreBox-Wrapper--division-no-header': isDivisionBox && !showDivisionBoxHeader },
      { 'CoreBox-Wrapper--meta-fill': metaPanelFill },
      { 'CoreBox-Wrapper--meta-blur': metaPanelBlur }
    ]"
  >
    <component :is="'style'" v-if="customCss">{{ customCss }}</component>
    <!-- The one announcer for an action's outcome, shown in the footer or the header. Always
         mounted, and outside the header, which a DivisionBox hides: a live region only announces
         changes to an element that already exists. -->
    <span class="CoreBox-ActionFeedback-Live sr-only" role="status" aria-live="polite">{{
      actionFeedback?.message ?? ''
    }}</span>
    <!-- The one announcer for the search status, for the same reason. Kept apart from the one
         above: sharing a region, an outcome would overwrite the status and the status would be
         announced again when the outcome clears. The header's status texts are visual only. -->
    <span class="CoreBox-SearchStatus-Live sr-only" role="status" aria-live="polite">{{
      searchStatusMessage
    }}</span>
    <div
      class="CoreBox"
      :class="{ 'CoreBox--canvas': isCanvasLayout }"
      @paste="() => handlePaste({ overrideDismissed: true })"
    >
      <!-- DivisionBox Mode Header -->
      <template v-if="isDivisionBox && showDivisionBoxHeader">
        <DivisionBoxHeader
          v-model:search-val="searchVal"
          :box-options="boxOptions"
          :show-input="showInput"
          :placeholder="inputPlaceholder"
          :providers="effectiveProviders"
          @deactivate-provider="handleDeactivateProvider"
        />
      </template>

      <!-- MainBox Mode Header -->
      <template v-else>
        <!-- The header never grows; the window does when results land, so the glow watches the
             wrapper and retracts the moment the box expands. -->
        <TxPrismGlow
          class="CoreBox-SearchGlow"
          :active="showSearchPulse"
          :intensity="0.85"
          :grow-target="wrapperRef"
        />

        <PrefixPart
          v-if="showLogo"
          :class="{ 'CoreBox-LogoRight': logoOrderRight }"
          :style="getCanvasAreaStyle('logo')"
          :providers="activeActivations"
          @close="handleExit"
          @deactivate-provider="handleDeactivateProvider"
        />

        <BoxInput
          v-if="shouldShowInput"
          ref="boxInputRef"
          v-model="searchVal"
          :box-options="boxOptions"
          :style="getCanvasAreaStyle('input')"
        >
          <template #completion>
            <div class="text-sm truncate">
              {{ completionDisplay }}
            </div>
          </template>
        </BoxInput>

        <TagSection
          v-if="!isUIMode"
          :box-options="boxOptions"
          :clipboard-options="clipboardOptions"
          :style="getCanvasAreaStyle('tags')"
        />

        <div
          class="CoreBox-Configure"
          :class="{ 'CoreBox-Configure--input-hidden': !shouldShowInput }"
          :style="getCanvasAreaStyle('actions')"
        >
          <!-- The footer's outcome, header-sized. Kept mounted while messages change, as there. -->
          <Transition name="tx-status-hint">
            <CoreBoxActionFeedback
              v-if="headerActionFeedback"
              class="CoreBox-ActionFeedback"
              placement="header"
              :feedback="headerActionFeedback"
              :animated="shouldAnimate()"
            />
          </Transition>
          <div
            v-if="shouldShowInput && searchError"
            class="CoreBox-SearchStatus CoreBox-SearchStatus--error"
          >
            <span class="sr-only" role="alert">{{ t('corebox.searchFailed') }}</span>
            <button
              class="CoreBox-SearchRetry"
              type="button"
              :aria-label="t('corebox.retrySearch')"
              :title="t('corebox.retrySearch')"
              @click.stop="handleRetrySearch"
            >
              <TuffIcon :icon="{ type: 'class', value: 'i-carbon-renew' }" />
              <span>{{ t('corebox.searchFailed') }}</span>
            </button>
          </div>
          <!-- The status texts stand in for the glow when motion is degraded (reduced motion or low
               battery), and only then. Visual only: the announcer on the wrapper speaks for them. -->
          <div
            v-else-if="shouldShowInput && showSearchProgress && !searchPulseAnimated"
            class="CoreBox-SearchStatus CoreBox-SearchStatus--progress"
            aria-hidden="true"
          >
            {{ t('corebox.searching') }}
          </div>
          <!-- Rows are up and the files are still coming. -->
          <div
            v-else-if="shouldShowInput && showSearchSettling && !searchPulseAnimated"
            class="CoreBox-SearchStatus CoreBox-SearchStatus--settling"
            aria-hidden="true"
          >
            {{ t('corebox.searchingMore') }}
          </div>
          <button
            v-if="isSendModeActive"
            class="CoreBox-SendButton"
            type="button"
            :disabled="!canSubmitFeaturePrompt"
            :aria-label="t('corebox.send')"
            @click.stop="handleSubmitFeaturePrompt"
          >
            <TuffIcon :icon="{ type: 'class', value: 'i-ri-send-plane-2-fill' }" />
          </button>
          <TuffIcon v-else :icon="pinIcon" :alt="t('corebox.pin')" @click="handleTogglePin" />
        </div>
      </template>
    </div>

    <div
      ref="resultsRootRef"
      class="CoreBoxRes flex"
      :class="{
        'CoreBoxRes--canvas': isCanvasLayout,
        'CoreBoxRes--widget': isWidgetMode,
        'CoreBoxRes--visible': shouldShowResultArea
      }"
      :aria-busy="loading ? 'true' : undefined"
    >
      <!-- Hide result area when plugin UI view is attached -->
      <template v-if="shouldShowResultArea">
        <div
          class="CoreBoxRes-Main"
          :style="getCanvasAreaStyle('results')"
          :class="{
            compressed: !!addonType && !isWidgetMode,
            'CoreBoxRes-Main--canvas': isCanvasLayout,
            'CoreBoxRes-Main--widget': isWidgetMode
          }"
        >
          <div v-if="isWidgetMode" class="CoreBoxRes-Widget">
            <CoreBoxRender
              v-if="widgetItemToRender"
              :key="`widget-${widgetItemToRender.id}`"
              :active="boxOptions.focus === 0"
              :item="widgetItemToRender"
              :index="0"
              class="CoreBoxRender-Widget"
              @trigger="handleItemTrigger(0, widgetItemToRender)"
              @host-action="handleWidgetHostAction($event, widgetItemToRender)"
            />
          </div>
          <PluginFormView
            v-else-if="activePluginForm"
            :form="activePluginForm"
            :plugin-name="activePluginMeta.pluginName || ''"
            :feature-id="activePluginMeta.featureId"
            @submitted="handleDeclarativeFormSubmitted"
            @cancel="handleDeclarativeFormCancel"
          />
          <PluginEmptyState
            v-else-if="activePluginEmptyState"
            :empty-state="activePluginEmptyState"
            :plugin-name="activePluginMeta.pluginName"
            :feature-id="activePluginMeta.featureId"
            @action="handleDeclarativeEmptyAction"
            @permission-granted="handleDeclarativeEmptyResolved"
            @setup-complete="handleDeclarativeEmptyResolved"
          />
          <TxScroll
            v-else
            ref="scrollbar"
            no-padding
            class="scroll-area"
            :native="isMac"
            :native-auto-fallback="!isMac"
          >
            <div
              ref="scrollContentRef"
              class="CoreBoxRes-ScrollContent"
              :class="{ 'has-footer': !!res.length }"
            >
              <BoxGrid
                v-if="isGridMode"
                key="grid"
                :class="{ 'result-layout-motion': resultTransitionEnabled }"
                :items="res"
                :layout="effectiveLayout"
                :focus="boxOptions.focus"
                :compact="!!addonType"
                :available-width="gridAvailableWidth"
                :register-item="setItemRef"
                @select="handleGridSelect"
                @update:visible-columns="handleGridColumnsChange"
              />
              <div
                v-else
                ref="listRef"
                key="list"
                class="item-list"
                :class="{
                  'result-layout-motion': resultTransitionEnabled,
                  'item-list--flip': listFlipEnabled
                }"
              >
                <template v-for="(item, index) in res" :key="item.id || index">
                  <div
                    v-if="getListSectionHeader(res, index)"
                    class="CoreBox-ListSectionHeader"
                    role="presentation"
                    data-testid="list-section-header"
                  >
                    <span class="CoreBox-ListSectionTitle">
                      {{ getListSectionHeader(res, index)?.title }}
                    </span>
                    <span
                      v-if="getListSectionHeader(res, index)?.subtitle"
                      class="CoreBox-ListSectionSubtitle"
                    >
                      {{ getListSectionHeader(res, index)?.subtitle }}
                    </span>
                  </div>
                  <CoreBoxRender
                    :ref="(el) => setItemRef(el, index)"
                    :data-flip-key="item.id"
                    data-flip="move"
                    :active="boxOptions.focus === index"
                    :item="item"
                    :index="index"
                    :compact="!!addonType"
                    :hide-source-badge="shouldHideItemSourceBadge(item)"
                    :class="{
                      'is-new-item':
                        appSetting.animation?.listItemStagger === true &&
                        !lowBatteryMode &&
                        newItemIds.has(item.id)
                    }"
                    :style="{
                      '--stagger-delay': `${getStaggerDelay(index, res.length)}s`
                    }"
                    @trigger="handleItemTrigger(index, item)"
                  />
                </template>
                <CoreBoxSelectionBlock ref="selectionBlockRef" />
              </div>
            </div>
          </TxScroll>
        </div>
        <TuffItemAddon
          :type="addonType"
          :item="addonItem"
          :search-query="searchVal"
          :has-footer="footerOnScreen && !isCanvasLayout"
          :style="getCanvasAreaStyle('addon')"
          @open-item="handlePreviewOpen"
          @open-with="handlePreviewOpenWith"
          @run-feature="handleRunPluginEntityFeature"
        />
        <CoreBoxFooter
          ref="footerRef"
          :display="!showDeclarativeOverlayView && (isWidgetMode || !!res.length)"
          :item="widgetItemToRender ?? activeItem ?? null"
          :active-activations="activeActivations"
          :result-count="res.length"
          :is-recommendation="!searchVal && !activeActivations?.length"
          :preview-visible="addonType === 'preview' && !isWidgetMode"
          :side-pane-visible="hasPreview && !isWidgetMode"
          :plugin-pane-visible="addonType === 'plugin' && !isWidgetMode"
          :plugin-action-pending="pluginEntityActionPending"
          :animated="shouldAnimate()"
          :style="footerCanvasStyle"
          :class="[
            'CoreBoxFooter-Sticky',
            { 'CoreBoxFooter-Canvas': isCanvasLayout, 'CoreBoxFooter-Widget': isWidgetMode }
          ]"
          @primary-action="handleFooterPrimaryAction"
          @open-actions="handleFooterOpenActions"
          @plugin-action="handlePluginEntityAction($event, widgetItemToRender ?? activeItem)"
        />
      </template>
    </div>
  </div>
</template>

<style lang="scss">
// The launcher's corners are smoothed like the TuffEx panels (`tx-squircle` in tuffex
// style/mixins.scss, whose numbers it publishes as `--tx-corner-smooth-*`): where `corner-shape`
// exists, each rounded corner grows by the scale and becomes a superellipse cut as deep as the
// plain radius, so it keeps its size and loses the jump in curvature where it meets the edge.
$corebox-radius: var(--corebox-container-radius, 8px);
$corebox-radius-smooth: calc(
  var(--corebox-container-radius, 8px) * var(--tx-corner-smooth-scale, 1.6)
);

@mixin corebox-corners($corners: all) {
  @if $corners == bottom {
    border-radius: 0 0 $corebox-radius $corebox-radius;
  } @else {
    border-radius: $corebox-radius;
  }

  @supports (corner-shape: superellipse(2)) {
    @if $corners == bottom {
      border-radius: 0 0 $corebox-radius-smooth $corebox-radius-smooth;
    } @else {
      border-radius: $corebox-radius-smooth;
    }
    corner-shape: var(--tx-corner-smooth-shape, superellipse(1.777));
  }
}

.CoreBox-Wrapper {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.CoreBox-Wrapper.CoreBox-Wrapper--canvas {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  box-sizing: border-box;
}

.CoreBox-Wrapper.CoreBox-Wrapper--canvas div.CoreBox {
  position: relative;
  left: auto;
  top: auto;
  width: 100%;
  height: auto;
  display: grid;
  grid-template-columns: repeat(var(--corebox-canvas-columns, 12), minmax(0, 1fr));
  grid-auto-rows: var(--corebox-canvas-row-height, 24px);
  gap: var(--corebox-canvas-gap, 8px);
  align-items: stretch;
}

.CoreBox-Wrapper.CoreBox-Wrapper--canvas .CoreBox-LogoRight {
  order: initial;
}

.CoreBox-Wrapper.CoreBox-Wrapper--canvas div.CoreBoxRes {
  position: relative;
  top: auto;
  left: auto;
  width: 100%;
  height: auto;
  min-height: 0;
  border-top: none;
  display: grid !important;
  grid-template-columns: repeat(var(--corebox-canvas-columns, 12), minmax(0, 1fr));
  grid-auto-rows: var(--corebox-canvas-row-height, 24px);
  gap: var(--corebox-canvas-gap, 8px);
  overflow: hidden;
  @include corebox-corners;
}

.CoreBox-Wrapper.CoreBox-Wrapper--canvas .CoreBoxRes-Main--canvas {
  width: 100%;
}

.CoreBox-Wrapper.CoreBox-Wrapper--canvas .CoreBoxRes-Main--canvas.compressed {
  width: 100%;
}

.CoreBox-Wrapper.CoreBox-Wrapper--canvas .CoreBoxRes-Main--canvas > .scroll-area {
  min-height: 0;
}

.CoreBox-Wrapper.CoreBox-Wrapper--canvas .CoreBoxFooter-Canvas {
  position: relative;
  left: auto;
  right: auto;
  bottom: auto;
  margin-top: 6px;
}

.CoreBox-Wrapper.CoreBoxInputBorder-full .BoxInput-Wrapper input {
  border: none;
}

.CoreBox-Wrapper.CoreBoxInputBorder-none .BoxInput-Wrapper input {
  border: none;
}

.CoreBox-Wrapper.CoreBoxInputBg-transparent .BoxInput-Wrapper input {
  background: transparent;
}

.CoreBox-Wrapper.CoreBoxInputBg-subtle .BoxInput-Wrapper input {
  background: color-mix(in srgb, var(--tx-bg-color) 70%, var(--tx-fill-color-light));
}

.CoreBox-Wrapper.CoreBoxInputBg-solid .BoxInput-Wrapper input {
  background: var(--tx-bg-color);
}

// Hover never paints over the selected row, and stays off from a key press until the pointer
// moves again (`data-pointer-idle`, set by useSelectionBlock).
.CoreBox-Wrapper.CoreBoxResultHover-background:not([data-pointer-idle])
  .BoxItem:not(.is-active):hover {
  background: var(--tx-fill-color-lighter) !important;
}

.CoreBox-Wrapper.CoreBoxResultHover-border:not([data-pointer-idle]) .BoxItem:not(.is-active):hover {
  background: transparent !important;
  box-shadow: inset 0 0 0 1px var(--tx-border-color) !important;
}

.CoreBox-Wrapper.CoreBoxResultHover-scale:not([data-pointer-idle]) .BoxItem:not(.is-active):hover {
  transform: scale(1.01);
}

.CoreBox-Wrapper.CoreBox-Wrapper--division-no-header {
  div.CoreBox {
    display: none !important;
  }

  div.CoreBoxRes {
    top: 0;
    height: 100%;
    border-top: none;
    @include corebox-corners;
  }
}

.CoreBox-LogoRight {
  order: 4;
}

.core-box {
  .CoreBoxRes.CoreBoxRes--visible {
    display: flex !important;
  }
}

.CoreBox-Configure {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0 0.5rem;

  cursor: pointer;
  font-size: 1.25em;

  &.CoreBox-Configure--input-hidden {
    margin-inline-start: auto;
  }

  .CoreBox-SearchStatus {
    flex: 0 0 auto;
    display: inline-flex;
    min-width: 0;
    align-items: center;
    gap: var(--shell-space-1);
    color: var(--shell-text-secondary);
    font-size: var(--shell-fs-sm);
    white-space: nowrap;
    cursor: default;
  }

  // Rendered only when motion is degraded, so never `sr-only`: the announcer on the wrapper is.
  .CoreBox-SearchStatus--progress {
    padding-inline: var(--shell-space-1);
  }

  // Quieter than the cue by its words, not its ink: the secondary text colour is 4.5:1 on
  // `--tx-fill-color` in the light theme, the AA floor, so any lower opacity drops it below.
  .CoreBox-SearchStatus--settling {
    padding-inline: var(--shell-space-1);
  }

  // An action's outcome where there is no footer to show it: the footer's feedback, header-sized.
  // CoreBoxActionFeedback draws and places it; it is not a control, so it keeps the default cursor
  // over the Configure row's pointer.
  .CoreBox-ActionFeedback {
    cursor: default;
  }

  .CoreBox-SearchRetry {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: var(--shell-space-1);
    padding: var(--shell-space-1) var(--shell-space-2);
    border: 1px solid var(--shell-danger-border);
    border-radius: var(--shell-radius-full);
    background: var(--shell-danger-soft);
    color: var(--shell-danger);
    font: inherit;
    cursor: pointer;

    &:hover {
      background: color-mix(in srgb, var(--shell-danger) 12%, transparent);
    }

    &:focus-visible {
      outline: 2px solid var(--shell-danger);
      outline-offset: 2px;
    }
  }

  .CoreBox-SendButton {
    display: grid;
    width: 2rem;
    height: 2rem;
    place-items: center;
    border: none;
    border-radius: 999px;
    background: var(--tx-color-primary);
    color: white;
    cursor: pointer;
    font-size: 0.9em;
    transition:
      opacity 0.16s ease,
      transform 0.16s ease;

    &:disabled {
      cursor: not-allowed;
      opacity: 0.42;
    }

    &:not(:disabled):hover {
      transform: translateY(-1px);
    }
  }

  .cancel-button {
    color: var(--tx-color-danger);
    animation: pulse 1.5s infinite;
  }

  @keyframes pulse {
    0% {
      opacity: 0.6;
    }
    50% {
      opacity: 1;
    }
    100% {
      opacity: 0.6;
    }
  }
}

div.CoreBoxRes {
  position: absolute;
  display: none;

  flex-direction: row;

  top: 56px;

  width: 100%;
  height: calc(100% - 56px);
  overflow: hidden;

  border-top: 1px solid var(--tx-border-color);
  @include corebox-corners(bottom);

  // No width transition: the column switches in one layout pass and the FLIP above moves what is
  // in it. Animating the width re-laid out every row and the preview image per frame.
  .CoreBoxRes-Main {
    position: relative;
    display: flex;
    flex-direction: column;
    width: 100%;
  }

  .CoreBoxRes-Main.compressed {
    width: 40%;
  }

  .scroll-area {
    flex: 1;
    width: 100%;
    display: flex;
    flex-direction: column;
    min-height: 0;

    :deep(.tx-scroll__native) {
      overflow-x: hidden !important;
      overflow-y: auto !important;
    }
  }
}

div.CoreBoxRes.CoreBoxRes--widget {
  overflow: hidden;

  .CoreBoxRes-Main {
    width: 100%;
    height: 100%;
    overflow: hidden;
  }

  .CoreBoxRes-Widget {
    flex: 1;
    width: 100%;
    height: 100%;
    display: flex;
  }

  .CoreBoxRender-Widget {
    width: 100%;
    height: 100%;
  }

  .CoreBoxRender-Custom {
    margin: 0;
    height: 100%;
    border-radius: 0;
    border-color: transparent;
  }
}

.CoreBoxFooter-Sticky {
  z-index: 10;
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
}

// What the sticky footer frosts. CoreBox paints nothing opaque of its own, only the 75% mask over
// the window material (`.CoreBox-Mask`), and `backdrop-filter` lays its blurred copy over the pixels
// behind it without removing them: over that translucent backdrop the copy was as translucent, and
// the rows stayed legible under the footer. This band, the mask's colour at full strength under the
// rows, gives the blur something opaque to frost, as the `--meta-fill` paint does for a grown window.
// It moves with the footer (`.CoreBoxFooter-Sticky.display`) and parks out of view with it, keyed
// off that class through `:has()` rather than CoreBox state: a footer mounted already on screen, as
// results arrive, shows at once, and so must the band. A class bound from `footerRef` landed a
// render later and slid the band in under a footer that was already there. A canvas footer sits
// under the results instead of over them, and gets none.
.CoreBoxRes:not(.CoreBoxRes--canvas)::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  // `h-44px` in `CoreBoxFooter.vue` (`META_PANEL_FOOTER_HEIGHT`).
  height: 44px;
  z-index: -1;
  background-color: var(--tx-fill-color);
  transform: translateY(100%);
  pointer-events: none;
}

.CoreBoxRes:not(.CoreBoxRes--canvas):has(> .CoreBoxFooter-Sticky.display)::before {
  transform: translateY(0);
  transition: transform 0.12s ease-out;
}

.CoreBoxRes-Main > .scroll-area .item-list {
  // The selection block's containing block and the rows' offsetParent, and a stacking context of
  // its own, so the block (z-index: -1) paints under every row and over nothing outside the list.
  position: relative;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  width: 100%;
}

// No scroll anchoring on a list the FLIP moves (`useListFlip`). Rows landing above a scrolled list
// would be held still by the browser adjusting the scroll, and the FLIP, which measures against the
// list, would then slide them in from a place they were never drawn at. With the FLIP off, the
// default anchoring keeps the rows on screen where they are.
.CoreBoxRes-Main > .scroll-area .item-list.item-list--flip {
  overflow-anchor: none;
}

.CoreBoxRes-ScrollContent {
  width: 100%;
}

.CoreBoxRes-ScrollContent.has-footer {
  padding-bottom: 72px;
}

// Current results mount with the footer; motion never gates content visibility.
.result-layout-motion {
  animation: result-layout-in 0.12s ease-out;
  animation-fill-mode: both;
}

@keyframes result-layout-in {
  0% {
    transform: translateY(8px);
  }
  100% {
    transform: translateY(0);
  }
}

// No animation by default for existing items
.item-list > .CoreBoxRender {
  animation: none;
}

// Animation for new items (both initial load and incremental updates)
.item-list > .CoreBoxRender.is-new-item {
  animation: item-stagger-in 0.14s ease-out;
  animation-fill-mode: both;
  animation-delay: var(--stagger-delay, 0s);
}

@keyframes item-stagger-in {
  0% {
    transform: translateY(10px);
  }
  100% {
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .result-layout-motion,
  .item-list > .CoreBoxRender.is-new-item {
    animation: none;
  }
}

div.CoreBox {
  z-index: 100000000;
  position: absolute;
  padding: 4px 8px;
  display: none;

  width: 100%;
  height: 56px;

  left: 0;
  top: 0;

  gap: 0.25rem;
  align-items: center;

  box-shadow: var(--corebox-container-shadow, none);
  border: var(--corebox-container-border, none);
  box-sizing: border-box;
  @include corebox-corners;

  .core-box & {
    display: flex;
  }
}

// div.CoreBox is a z-indexed positioned element, so it is its own stacking context: -1 puts
// the searching glow under the header content and over the bar's transparent background.
.CoreBox-SearchGlow {
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  corner-shape: inherit;
  pointer-events: none;
}

.core-box .AppLayout-Wrapper {
  visibility: hidden;
}

// The launcher's surface: TuffEx's default refraction over the window material, which is the
// system's (vibrancy on macOS, Mica on Windows). A backdrop filter in this transparent window
// sees only the page's own pixels, so the surface runs none (`system-backdrop`): it would
// re-sample its own veil and turn it opaque over the material. It lays the 75% veil of the fill
// colour, its tint and its rim; the system blurs.
.core-box .CoreBox-Mask {
  z-index: -100;
  position: absolute;

  inset: 0;

  pointer-events: none;
  // Teleported to `body`, so `body > :not(#app)` (`index.scss`, meant for interactive overlays)
  // sets `-webkit-app-region: no-drag` on it. Chromium composites drag regions per window across
  // every `no-drag` box regardless of z-index, so a full-bleed `no-drag` mask cancels the
  // DivisionBox header's drag region and leaves the detached window unmovable.
  -webkit-app-region: none;
}

// The ⌘K panel grew the window (`useMetaPanelState`). The results have no surface of their own,
// only the mask above over the window material, so the space the growth added showed a blur of
// the desktop under the panel's dim. Everything under the header takes the mask's colour at full
// strength instead: over the mask, behind every row and the footer; the header keeps its material.
.CoreBox-Wrapper.CoreBox-Wrapper--meta-fill::before {
  content: '';
  position: absolute;
  // `div.CoreBoxRes` starts here.
  inset: 56px 0 0;
  z-index: -1;
  background-color: var(--tx-fill-color);
  pointer-events: none;
  @include corebox-corners(bottom);
}

// A canvas layout sizes its header on its own grid, inside padding, so no fixed line marks where
// the results start: the whole launcher takes the fill, header card included.
.CoreBox-Wrapper.CoreBox-Wrapper--canvas.CoreBox-Wrapper--meta-fill::before {
  inset: 0;
  @include corebox-corners;
}

// The ⌘K card shows a Flow page (`useMetaPanelState`): the search bar, the results and the footer
// go out of focus under it, so nothing behind the targets competes with them. `filter` on
// CoreBox's own content, never `backdrop-filter`: in this transparent window a backdrop filter
// only samples the page's own pixels and lays its copy over them, and the content stays sharp
// underneath. An attached plugin view is a view of its own, out of reach of CSS: it keeps only the
// card's dim.
.CoreBox-Wrapper > .CoreBox,
.CoreBox-Wrapper > .CoreBoxRes {
  transition: filter 0.22s var(--tx-ease-out-strong, cubic-bezier(0.23, 1, 0.32, 1));
}

.CoreBox-Wrapper.CoreBox-Wrapper--meta-blur > .CoreBox,
.CoreBox-Wrapper.CoreBox-Wrapper--meta-blur > .CoreBoxRes {
  filter: blur(8px);
}

// The motion gate closed: the blur switches, it does not ease.
@media (prefers-reduced-motion: reduce) {
  .CoreBox-Wrapper > .CoreBox,
  .CoreBox-Wrapper > .CoreBoxRes {
    transition: none;
  }
}

html[data-low-battery-motion='1'] .CoreBox-Wrapper > .CoreBox,
html[data-low-battery-motion='1'] .CoreBox-Wrapper > .CoreBoxRes {
  transition: none;
}

// DivisionBox specific styles
.division-box {
  // Ensure CoreBox is visible in DivisionBox mode
  div.CoreBox {
    display: flex !important;
    // Remove padding - DivisionBoxHeader handles its own spacing
    padding: 0 !important;

    // Allow window dragging in DivisionBox header area
    -webkit-app-region: drag;

    // Make interactive elements clickable
    .BoxInput,
    .CoreBox-Configure,
    .PrefixPart,
    .DivisionBox-Controls,
    .DivisionBox-Input,
    .ActivatedProvidersContainer {
      -webkit-app-region: no-drag;
    }
  }

  .CoreBoxRes {
    display: flex !important;
  }
}

.CoreBox-ListSectionHeader {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 16px 3px;
  user-select: none;
  pointer-events: none;
}

.CoreBox-ListSectionTitle {
  font-size: 11px;
  font-weight: 600;
  color: var(--tx-text-color-secondary);
  letter-spacing: 0.02em;
}

.CoreBox-ListSectionSubtitle {
  font-size: 11px;
  color: var(--tx-text-color-placeholder);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
