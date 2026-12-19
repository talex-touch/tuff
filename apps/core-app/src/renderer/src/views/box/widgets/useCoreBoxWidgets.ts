import type { ITuffIcon } from '@talex-touch/utils'
import type {
  CoreBoxWidgetsSetting,
  LauncherWidgetCardConfig,
  LauncherWidgetCatalogItem,
  LauncherWidgetResizeDelta,
  LauncherWidgetSnapshot
} from '@talex-touch/utils/core-box/launcher-widgets'
import type { ComputedRef, Ref } from 'vue'
import type { CoreBoxFooterWidgetContext, CoreBoxWidgetMetaRequest } from './types'
import {
  BUILTIN_LAUNCHER_WIDGET_CATALOG_SPECS,
  canResizeWidgetCard,
  getBuiltinLauncherWidgetSpec,
  getLayoutReasonMessageKey,
  normalizeCoreBoxWidgetsSetting,
  normalizeWidgetLayout
} from '@talex-touch/utils/core-box/launcher-widgets'
import { hasDocument } from '@talex-touch/utils/env'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { createLauncherWidgetsSdk } from '@talex-touch/utils/transport/sdk/domains/launcher-widgets'
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { coreBoxSummonEvent } from '~/modules/box/adapter/hooks/summon-event'
import { showCoreBoxFooterFeedback } from '~/modules/box/meta-actions/footer-feedback'
import { appSetting } from '~/modules/storage/app-storage'
import { createRendererLogger } from '~/utils/renderer-log'

const widgetsLog = createRendererLogger('CoreBoxWidgets')

const FEEDBACK_NOTICE_DURATION_MS = 1400

interface CachedWidgetSnapshotEntry {
  readonly snapshot: LauncherWidgetSnapshot
  readonly maskTitles: boolean
}

// Module-level in-memory snapshot cache so re-opening CoreBox or clearing a search query paints
// the previous snapshot on Frame 0 (<=16ms) with zero skeleton flicker while main refreshes.
const cachedSnapshots = new Map<string, CachedWidgetSnapshotEntry>()
let cachedCatalog: LauncherWidgetCatalogItem[] | null = null
let cachedGeneration = 0
let cachedLayoutRevision = -1

/** Resets module-level snapshot/catalog caches (for unit tests). */
export function resetCoreBoxWidgetsCache(): void {
  cachedSnapshots.clear()
  cachedCatalog = null
  cachedGeneration = 0
  cachedLayoutRevision = -1
}

export interface UseCoreBoxWidgetsOptions {
  active: Ref<boolean> | ComputedRef<boolean>
  onCloseCoreBox?: () => void
  onManageWidgets?: () => void
}

function buildFallbackCatalog(): LauncherWidgetCatalogItem[] {
  return Object.values(BUILTIN_LAUNCHER_WIDGET_CATALOG_SPECS).map((spec) => ({
    ...spec,
    source: 'builtin',
    availability: 'available'
  }))
}

function resolveCardIcon(icon: string | undefined): ITuffIcon {
  const value = typeof icon === 'string' && icon.trim() ? icon.trim() : 'i-ri-apps-2-line'
  return { type: 'class', value }
}

/**
 * CoreBox Launcher Widgets renderer composable.
 *
 * - Owns authoritative native-window visibility gating (`CoreBoxEvents.ui.trigger`,
 *   `coreBoxSummonEvent`, and initial `CoreBoxEvents.ui.getVisibility` with race protection)
 *   so hidden prewarmed CoreBox windows never keep backend samplers running.
 * - Subscribes/unsubscribes via `createLauncherWidgetsSdk(transport)`.
 * - Enforces monotonic snapshot generation & layout revision guards.
 */
export function useCoreBoxWidgets(options: UseCoreBoxWidgetsOptions) {
  const transport = useTuffTransport()
  const sdk = createLauncherWidgetsSdk(transport)
  const { t, te } = useI18n()

  function resolveMessage(
    key: string | undefined,
    params?: Record<string, string | number>,
    fallbackText?: string
  ): string {
    if (key && te(key)) {
      return params ? t(key, params) : t(key)
    }
    if (fallbackText) return fallbackText
    if (key) {
      const translated = params ? t(key, params) : t(key)
      if (translated && translated !== key) return translated
    }
    return ''
  }

  const catalog = shallowRef<LauncherWidgetCatalogItem[]>(cachedCatalog ?? buildFallbackCatalog())
  const catalogByType = computed(() => {
    const map = new Map<string, LauncherWidgetCatalogItem>()
    for (const item of catalog.value) {
      map.set(item.widgetType, item)
    }
    return map
  })

  const settingState = shallowRef<CoreBoxWidgetsSetting>(
    normalizeCoreBoxWidgetsSetting(appSetting.coreBox?.widgets)
  )

  const cards = computed<LauncherWidgetCardConfig[]>(() =>
    normalizeWidgetLayout(settingState.value.cards, catalogByType.value)
  )

  function isPrivacySensitiveWidget(widgetType: string): boolean {
    const catalogItem = catalogByType.value.get(widgetType)
    if (catalogItem) return catalogItem.supportsPrivacyMask === true
    return getBuiltinLauncherWidgetSpec(widgetType)?.supportsPrivacyMask === true
  }

  const snapshots = reactive<Record<string, LauncherWidgetSnapshot>>({})
  const initialMaskTitles = settingState.value.maskTitles === true
  for (const [cardId, entry] of cachedSnapshots) {
    if (
      entry.maskTitles !== initialMaskTitles ||
      (initialMaskTitles &&
        isPrivacySensitiveWidget(entry.snapshot.widgetType) &&
        entry.snapshot.masked !== true)
    ) {
      cachedSnapshots.delete(cardId)
      continue
    }
    snapshots[cardId] = entry.snapshot
  }

  const pageIndices = reactive<Record<string, number>>({})
  const focusedCardId = ref<string | null>(cards.value[0]?.id ?? null)

  let disposed = false
  let hasNativeVisibilitySignal = false
  let nativeVisibilityVersion = 0
  const nativeVisible = ref<boolean>(false)
  const documentHidden = ref<boolean>(hasDocument() ? document.visibilityState === 'hidden' : false)

  let isSubscribed = false
  let lastSubscribeSignature = ''

  const effectiveVisible = computed(
    () => options.active.value && nativeVisible.value && !documentHidden.value
  )

  function syncAppSettingLayout(nextLayout: CoreBoxWidgetsSetting): void {
    const normalized = normalizeCoreBoxWidgetsSetting(nextLayout)
    settingState.value = normalized
    if (appSetting.coreBox && typeof appSetting.coreBox === 'object') {
      appSetting.coreBox.widgets = normalized
    }
  }

  function clearCachedAndReactiveSnapshots(): void {
    cachedSnapshots.clear()
    for (const key of Object.keys(snapshots)) {
      delete snapshots[key]
    }
  }

  function applySnapshot(cardId: string, snapshot: LauncherWidgetSnapshot): boolean {
    const currentMaskTitles = settingState.value.maskTitles === true
    if (
      currentMaskTitles &&
      (snapshot.masked === false ||
        (isPrivacySensitiveWidget(snapshot.widgetType) && snapshot.masked !== true))
    ) {
      return false
    }
    snapshots[cardId] = snapshot
    cachedSnapshots.set(cardId, { snapshot, maskTitles: currentMaskTitles })
    return true
  }

  // Re-sync whenever appSetting.coreBox.widgets mutates from storage broadcast.
  watch(
    () => appSetting.coreBox?.widgets,
    (next) => {
      if (!next) return
      settingState.value = normalizeCoreBoxWidgetsSetting(next)
    },
    { deep: true, flush: 'sync' }
  )

  // Immediately purge both module-level cache and reactive snapshot map whenever maskTitles toggles
  // so unmasked privacy-sensitive titles can never flash after enabling masking (CWE-524).
  watch(
    () => settingState.value.maskTitles === true,
    (nextMask, prevMask) => {
      if (nextMask === prevMask) return
      clearCachedAndReactiveSnapshots()
    },
    { flush: 'sync' }
  )

  // Keep focusedCardId pointing to an existing card when cards are removed or replaced.
  watch(
    cards,
    (list) => {
      if (list.length === 0) {
        focusedCardId.value = null
        return
      }
      if (!focusedCardId.value || !list.some((card) => card.id === focusedCardId.value)) {
        focusedCardId.value = list[0]!.id
      }
    },
    { immediate: true }
  )

  // --- Authoritative native visibility handshake (hook-guidelines.md) ---
  function applyNativeVisibility(show: boolean): void {
    if (disposed) return
    hasNativeVisibilitySignal = true
    nativeVisibilityVersion += 1
    nativeVisible.value = show
  }

  const unregTrigger = transport.on(CoreBoxEvents.ui.trigger, (payload) => {
    if (disposed || !payload || typeof payload !== 'object' || !('show' in payload)) return
    if (typeof payload.show !== 'boolean') return
    applyNativeVisibility(payload.show)
  })

  const unregSummon = transport.on(coreBoxSummonEvent, (payload) => {
    if (disposed || !payload || typeof payload !== 'object' || typeof payload.show !== 'boolean') {
      return
    }
    applyNativeVisibility(payload.show)
  })

  function handleDocumentVisibilityChange(): void {
    if (disposed || !hasDocument()) return
    const hidden = document.visibilityState === 'hidden'
    documentHidden.value = hidden
    if (!hasNativeVisibilitySignal) {
      nativeVisible.value = !hidden
    }
  }

  if (hasDocument()) {
    document.addEventListener('visibilitychange', handleDocumentVisibilityChange)
  }

  // Request initial native visibility AFTER registering push listeners.
  // Stay inactive (`nativeVisible = false`) until native authority responds so a hidden prewarmed
  // CoreBox never fires `subscribe({ visible: true })` on startup; only fall back to document
  // visibility when the host query rejects before any native push arrives.
  const initialVisibilityVersion = nativeVisibilityVersion
  void transport
    .send(CoreBoxEvents.ui.getVisibility)
    .then((response) => {
      if (disposed || nativeVisibilityVersion !== initialVisibilityVersion) return
      if (typeof response?.visible !== 'boolean') return
      hasNativeVisibilitySignal = true
      nativeVisible.value = response.visible
    })
    .catch(() => {
      if (disposed || nativeVisibilityVersion !== initialVisibilityVersion) return
      nativeVisible.value = hasDocument() ? document.visibilityState !== 'hidden' : true
    })

  // --- SDK event listeners ---
  const unregSnapshotPush = sdk.onSnapshotPush((payload) => {
    if (disposed || !payload || !payload.cardId || !payload.snapshot) return
    if (typeof payload.generation === 'number' && payload.generation < cachedGeneration) {
      return
    }
    if (!applySnapshot(payload.cardId, payload.snapshot)) {
      return
    }
    if (typeof payload.generation === 'number') {
      cachedGeneration = payload.generation
    }
  })

  const unregLayoutChanged = sdk.onLayoutChanged((payload) => {
    if (disposed || !payload?.layout) return
    if (typeof payload.revision === 'number' && payload.revision < cachedLayoutRevision) {
      return
    }
    if (typeof payload.revision === 'number') {
      cachedLayoutRevision = payload.revision
    }
    syncAppSettingLayout(payload.layout)
  })

  // Hydrate catalog once (cached across remounts).
  if (!cachedCatalog) {
    void sdk
      .listCatalog()
      .then((items) => {
        if (disposed || !Array.isArray(items) || items.length === 0) return
        cachedCatalog = items
        catalog.value = items
      })
      .catch((error) => {
        widgetsLog.warn('Failed to load launcher widget catalog', error)
      })
  }

  // --- Subscription lifecycle ---
  function buildActivePageIndices(cardIds: readonly string[]): Record<string, number> {
    const out: Record<string, number> = {}
    for (const id of cardIds) {
      const idx = pageIndices[id]
      if (typeof idx === 'number' && idx >= 0) {
        out[id] = idx
      }
    }
    return out
  }

  function syncSubscription(): void {
    if (disposed) return
    const activeIds = cards.value.map((card) => card.id)
    const shouldSub = effectiveVisible.value && activeIds.length > 0

    if (!shouldSub) {
      if (!isSubscribed) return
      isSubscribed = false
      lastSubscribeSignature = ''
      void sdk.subscribe({ visible: false, activeCardIds: [] }).catch(() => {})
      return
    }

    const activePageIndices = buildActivePageIndices(activeIds)
    const signature = `${activeIds.join(',')}|${JSON.stringify(activePageIndices)}|${settingState.value.maskTitles === true ? '1' : '0'}`
    if (isSubscribed && signature === lastSubscribeSignature) {
      return
    }

    isSubscribed = true
    lastSubscribeSignature = signature
    void sdk
      .subscribe({
        visible: true,
        activeCardIds: activeIds,
        pageIndices: activePageIndices
      })
      .then((response) => {
        if (disposed || !response) return
        if (typeof response.generation === 'number' && response.generation < cachedGeneration) {
          return
        }
        if (typeof response.generation === 'number') {
          cachedGeneration = response.generation
        }
        if (response.layout) {
          syncAppSettingLayout(response.layout)
        }
        if (response.snapshots && typeof response.snapshots === 'object') {
          for (const [cardId, snapshot] of Object.entries(response.snapshots)) {
            if (snapshot) {
              applySnapshot(cardId, snapshot)
            }
          }
        }
      })
      .catch((error) => {
        widgetsLog.warn('Failed to subscribe launcher widgets', error)
      })
  }

  watch(
    () => [
      effectiveVisible.value,
      cards.value.map((c) => `${c.id}:${c.span}`).join(','),
      JSON.stringify(pageIndices),
      settingState.value.maskTitles === true
    ],
    () => {
      syncSubscription()
    },
    { immediate: true }
  )

  onBeforeUnmount(() => {
    disposed = true
    unregTrigger()
    unregSummon()
    unregSnapshotPush()
    unregLayoutChanged()
    if (hasDocument()) {
      document.removeEventListener('visibilitychange', handleDocumentVisibilityChange)
    }
    if (isSubscribed) {
      isSubscribed = false
      lastSubscribeSignature = ''
      void sdk.subscribe({ visible: false, activeCardIds: [] }).catch(() => {})
    }
  })

  // --- Card metadata helpers ---
  function getCardTitle(card: LauncherWidgetCardConfig): string {
    const snap = snapshots[card.id]
    if (snap?.titleKey) {
      const translated = resolveMessage(snap.titleKey, undefined, snap.title)
      if (translated) return translated
    }
    if (snap?.title) return snap.title

    const catalogItem = catalogByType.value.get(card.widgetType)
    if (catalogItem) {
      const translated = resolveMessage(catalogItem.titleKey, undefined, catalogItem.title)
      if (translated) return translated
    }
    const builtinSpec = getBuiltinLauncherWidgetSpec(card.widgetType)
    if (builtinSpec) {
      const translated = resolveMessage(builtinSpec.titleKey)
      if (translated) return translated
    }
    return t('corebox.widgets.unknownWidget')
  }

  function getCardIcon(card: LauncherWidgetCardConfig): ITuffIcon {
    const snap = snapshots[card.id]
    if (snap?.icon) return resolveCardIcon(snap.icon)
    const catalogItem = catalogByType.value.get(card.widgetType)
    if (catalogItem?.icon) return resolveCardIcon(catalogItem.icon)
    const builtinSpec = getBuiltinLauncherWidgetSpec(card.widgetType)
    return resolveCardIcon(builtinSpec?.icon)
  }

  const focusedIndex = computed(() => {
    if (!focusedCardId.value) return -1
    return cards.value.findIndex((card) => card.id === focusedCardId.value)
  })

  const focusedCard = computed<LauncherWidgetCardConfig | null>(() => {
    const idx = focusedIndex.value
    return idx >= 0 ? (cards.value[idx] ?? null) : null
  })

  const focusedSnapshot = computed<LauncherWidgetSnapshot | null>(() => {
    const card = focusedCard.value
    return card ? (snapshots[card.id] ?? null) : null
  })

  function buildFooterWidgetContext(): CoreBoxFooterWidgetContext | null {
    const card = focusedCard.value
    if (!card) return null
    const snap = snapshots[card.id]
    const primary = snap?.primaryAction
    const primaryLabel = primary
      ? resolveMessage(primary.labelKey, primary.labelParams, primary.label) ||
        t('corebox.widgets.footer.primaryDefault')
      : undefined
    const pageCount = typeof snap?.pageCount === 'number' && snap.pageCount > 1 ? snap.pageCount : 1
    const pageIndex = Math.max(
      0,
      Math.min(pageCount - 1, snap?.pageIndex ?? pageIndices[card.id] ?? 0)
    )
    const pageHintLabel =
      pageCount > 1
        ? snap?.pageHintKey
          ? resolveMessage(snap.pageHintKey, { current: pageIndex + 1, total: pageCount }) ||
            t('corebox.widgets.footer.pageHint', { current: pageIndex + 1, total: pageCount })
          : t('corebox.widgets.footer.pageHint', { current: pageIndex + 1, total: pageCount })
        : undefined

    return {
      cardId: card.id,
      title: getCardTitle(card),
      icon: getCardIcon(card),
      primaryActionLabel: primaryLabel,
      primaryActionDisabled: primary?.disabled === true || !primary,
      pageIndex,
      pageCount,
      pageHintLabel
    }
  }

  function buildWidgetMetaRequest(
    cardId: string,
    footerShown: boolean
  ): CoreBoxWidgetMetaRequest | null {
    const index = cards.value.findIndex((c) => c.id === cardId)
    if (index < 0) return null
    const card = cards.value[index]!
    const widenCheck = canResizeWidgetCard(cards.value, card.id, 'widen', catalogByType.value)
    const shrinkCheck = canResizeWidgetCard(cards.value, card.id, 'shrink', catalogByType.value)

    return {
      cardId: card.id,
      widgetType: card.widgetType,
      title: getCardTitle(card),
      icon: getCardIcon(card),
      anchor: footerShown ? 'footer' : 'corner',
      snapshot: snapshots[card.id],
      canWiden: widenCheck.allowed,
      widenDisabledReason:
        !widenCheck.allowed && widenCheck.messageKey
          ? resolveMessage(widenCheck.messageKey)
          : undefined,
      canShrink: shrinkCheck.allowed,
      shrinkDisabledReason:
        !shrinkCheck.allowed && shrinkCheck.messageKey
          ? resolveMessage(shrinkCheck.messageKey)
          : undefined,
      canMoveLeft: index > 0,
      canMoveRight: index < cards.value.length - 1
    }
  }

  // --- Navigation & Interaction Actions ---
  function selectCardById(cardId: string): boolean {
    if (!cards.value.some((card) => card.id === cardId)) return false
    focusedCardId.value = cardId
    return true
  }

  function enterFromResults(preferredColumnFraction?: number): boolean {
    const list = cards.value
    if (list.length === 0) return false

    if (
      typeof preferredColumnFraction === 'number' &&
      Number.isFinite(preferredColumnFraction) &&
      preferredColumnFraction >= 0 &&
      preferredColumnFraction <= 1
    ) {
      const totalSpan = list.reduce((sum, card) => sum + card.span, 0) || 12
      let offset = 0
      let bestCard = list[0]!
      let bestDistance = Number.POSITIVE_INFINITY
      for (const card of list) {
        const center = (offset + card.span / 2) / totalSpan
        const distance = Math.abs(center - preferredColumnFraction)
        if (distance < bestDistance) {
          bestDistance = distance
          bestCard = card
        }
        offset += card.span
      }
      focusedCardId.value = bestCard.id
      return true
    }

    if (!focusedCardId.value || !list.some((card) => card.id === focusedCardId.value)) {
      focusedCardId.value = list[0]!.id
    }
    return true
  }

  function stepCard(delta: -1 | 1): boolean {
    const list = cards.value
    if (list.length === 0) return false
    const currentIdx = focusedIndex.value < 0 ? 0 : focusedIndex.value
    const nextIdx = Math.max(0, Math.min(list.length - 1, currentIdx + delta))
    focusedCardId.value = list[nextIdx]!.id
    return true
  }

  function cycleCardPage(cardId: string, delta: -1 | 1): boolean {
    const snap = snapshots[cardId]
    const pageCount = typeof snap?.pageCount === 'number' ? snap.pageCount : 1
    if (pageCount <= 1) return false
    const current = pageIndices[cardId] ?? snap?.pageIndex ?? 0
    const next = (((current + delta) % pageCount) + pageCount) % pageCount
    pageIndices[cardId] = next
    return true
  }

  async function invokeCardAction(
    cardId: string,
    actionId: string,
    payload?: Record<string, unknown>
  ): Promise<void> {
    if (!cardId || !actionId) return
    try {
      const result = await sdk.invokeAction({
        cardId,
        actionId,
        ...(payload ? { payload } : {}),
        pageIndex: pageIndices[cardId] ?? 0
      })
      if (disposed) return
      if (result?.snapshot) {
        applySnapshot(cardId, result.snapshot)
      }
      if (result?.messageKey) {
        const message = resolveMessage(result.messageKey, result.messageParams)
        if (message) {
          showCoreBoxFooterFeedback(message, result.ok ? 'success' : 'error')
        }
      } else if (result && !result.ok) {
        showCoreBoxFooterFeedback(t('corebox.widgets.feedback.actionFailed'), 'error')
      }
      if (result?.closeCoreBox === true) {
        options.onCloseCoreBox?.()
      }
    } catch (error) {
      widgetsLog.warn('Widget action failed', error)
      showCoreBoxFooterFeedback(t('corebox.widgets.feedback.actionFailed'), 'error')
    }
  }

  function runPrimaryAction(cardId?: string): void {
    const targetId = cardId ?? focusedCardId.value
    if (!targetId) return
    const snap = snapshots[targetId]
    const primary = snap?.primaryAction
    if (!primary || primary.disabled) return
    void invokeCardAction(targetId, primary.id, primary.payload)
  }

  async function resizeCard(cardId: string, delta: LauncherWidgetResizeDelta): Promise<void> {
    const check = canResizeWidgetCard(cards.value, cardId, delta, catalogByType.value)
    if (!check.allowed) {
      const msgKey =
        check.messageKey ??
        (delta === 'widen'
          ? 'corebox.widgets.feedback.rowFull'
          : 'corebox.widgets.feedback.minWidth')
      showCoreBoxFooterFeedback(
        resolveMessage(msgKey) || t('corebox.widgets.feedback.actionFailed'),
        'error',
        {
          durationMs: FEEDBACK_NOTICE_DURATION_MS
        }
      )
      return
    }

    try {
      const response = await sdk.updateLayout({ op: 'resize', cardId, delta })
      if (disposed) return
      if (response?.layout) {
        syncAppSettingLayout(response.layout)
      }
      if (!response?.ok) {
        const reasonKey =
          response?.messageKey ??
          (response?.reasonCode ? getLayoutReasonMessageKey(response.reasonCode) : undefined)
        showCoreBoxFooterFeedback(
          resolveMessage(reasonKey) || t('corebox.widgets.feedback.actionFailed'),
          'error',
          { durationMs: FEEDBACK_NOTICE_DURATION_MS }
        )
        return
      }
      showCoreBoxFooterFeedback(
        t(
          delta === 'widen' ? 'corebox.widgets.feedback.widened' : 'corebox.widgets.feedback.shrunk'
        )
      )
    } catch (error) {
      widgetsLog.warn('Failed to resize widget card', error)
      showCoreBoxFooterFeedback(t('corebox.widgets.feedback.actionFailed'), 'error')
    }
  }

  async function moveCard(cardId: string, direction: 'left' | 'right'): Promise<void> {
    const index = cards.value.findIndex((card) => card.id === cardId)
    if (index < 0) return
    const toIndex = direction === 'left' ? index - 1 : index + 1
    if (toIndex < 0 || toIndex >= cards.value.length) return

    try {
      const response = await sdk.updateLayout({ op: 'reorder', cardId, fromIndex: index, toIndex })
      if (disposed) return
      if (response?.layout) {
        syncAppSettingLayout(response.layout)
      }
      if (response?.ok) {
        showCoreBoxFooterFeedback(t('corebox.widgets.feedback.moved'))
      } else {
        showCoreBoxFooterFeedback(t('corebox.widgets.feedback.actionFailed'), 'error')
      }
    } catch (error) {
      widgetsLog.warn('Failed to move widget card', error)
      showCoreBoxFooterFeedback(t('corebox.widgets.feedback.actionFailed'), 'error')
    }
  }

  async function removeCard(cardId: string): Promise<void> {
    try {
      const response = await sdk.updateLayout({ op: 'remove', cardId })
      if (disposed) return
      if (response?.layout) {
        syncAppSettingLayout(response.layout)
      }
      if (response?.ok) {
        showCoreBoxFooterFeedback(t('corebox.widgets.feedback.removed'))
      } else {
        showCoreBoxFooterFeedback(t('corebox.widgets.feedback.actionFailed'), 'error')
      }
    } catch (error) {
      widgetsLog.warn('Failed to remove widget card', error)
      showCoreBoxFooterFeedback(t('corebox.widgets.feedback.actionFailed'), 'error')
    }
  }

  async function hideWidgetRow(): Promise<void> {
    try {
      const response = await sdk.updateLayout({ op: 'set-hidden', hidden: true })
      if (disposed) return
      if (response?.layout) {
        syncAppSettingLayout(response.layout)
      }
      if (response?.ok) {
        showCoreBoxFooterFeedback(t('corebox.widgets.feedback.rowHidden'))
      } else {
        showCoreBoxFooterFeedback(t('corebox.widgets.feedback.actionFailed'), 'error')
      }
    } catch (error) {
      widgetsLog.warn('Failed to hide widget row', error)
      showCoreBoxFooterFeedback(t('corebox.widgets.feedback.actionFailed'), 'error')
    }
  }

  return {
    cards,
    catalog,
    snapshots,
    pageIndices,
    focusedCardId,
    focusedIndex,
    focusedCard,
    focusedSnapshot,
    effectiveVisible,
    getCardTitle,
    getCardIcon,
    buildFooterWidgetContext,
    buildWidgetMetaRequest,
    selectCardById,
    enterFromResults,
    stepCard,
    cycleCardPage,
    invokeCardAction,
    runPrimaryAction,
    resizeCard,
    moveCard,
    removeCard,
    hideWidgetRow
  }
}
