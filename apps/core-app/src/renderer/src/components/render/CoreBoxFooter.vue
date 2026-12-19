<script lang="ts" name="CoreBoxFooter" setup>
import type { IProviderActivate, ITuffIcon, TuffFooterHints, TuffItem } from '@talex-touch/utils'
import type { CoreBoxFooterWidgetContext } from '~/views/box/widgets/types'
import type { PluginEntityActionId } from '../../../../shared/plugin-entity'
import { TxDivider } from '@talex-touch/tuffex/divider'
import { TxIcon as TuffIcon } from '@talex-touch/tuffex/icon'
import { TxKbd } from '@talex-touch/tuffex/kbd'
import { normalizeCoreBoxQuickSelectAction } from '@talex-touch/utils/common/storage/entity/app-settings'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { useDebounce, useElementSize, useResizeObserver } from '@vueuse/core'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import DefaultIcon from '~/assets/svg/EmptyAppPlaceholder.svg'
import { useFileIndexMonitor } from '~/composables/useFileIndexMonitor'
import {
  clearCoreBoxFooterFeedback,
  useCoreBoxFooterFeedback
} from '~/modules/box/meta-actions/footer-feedback'
import { useRendererPlatform } from '~/modules/platform/renderer-platform'
import { appSetting } from '~/modules/storage/app-storage'
import { uiPreferenceStorage } from '~/modules/storage/ui-preference-storage'
import { PLUGIN_ENTITY_ACTION_IDS } from '../../../../shared/plugin-entity'
import CoreBoxActionFeedback from './CoreBoxActionFeedback.vue'
import { resolveCoreBoxFooterTitle } from './coreBoxFooterDisplay'
import {
  isPluginFooterItem,
  resolveCoreBoxFooterVisible,
  resolvePrimaryFooterHintVisible,
  resolveQuickSelectFooterHintVisible,
  resolveSecondaryFooterHintVisible
} from './coreBoxFooterHints'
import {
  normalizeCoreBoxIcon,
  resolveCoreBoxIconColor,
  shouldRenderCoreBoxIconColorful
} from './icon-color-mode'
import { resolveSourceMeta } from './sourceMeta'

const props = withDefaults(
  defineProps<{
    display: boolean
    item: TuffItem | null
    /** 当前激活的 providers，用于判断是否在搜索结果模式 */
    activeActivations?: IProviderActivate[] | null
    /** 搜索结果数量，用于判断是否显示快速选择 */
    resultCount?: number
    /** 是否在推荐模式 */
    isRecommendation?: boolean
    /** The preview pane is showing a file, including its delayed close. */
    previewVisible?: boolean
    /** Something is open in the pane beside the results (a preview or a plugin's detail). */
    sidePaneVisible?: boolean
    /** The side pane is showing an installed plugin's management pane (`M3` unified footer mode). */
    pluginPaneVisible?: boolean
    /** A plugin management action is currently running. */
    pluginActionPending?: boolean
    /** CoreBox's motion gate (`shouldAnimate()`): false lands an action's outcome in place. */
    animated?: boolean
    /** Focused launcher widget card when `focusZone === 'widgets'`. */
    focusedWidget?: CoreBoxFooterWidgetContext | null
  }>(),
  {
    animated: true,
    previewVisible: false,
    sidePaneVisible: false,
    pluginPaneVisible: false,
    pluginActionPending: false,
    focusedWidget: null
  }
)

const emit = defineEmits<{
  (event: 'primaryAction'): void
  (event: 'openActions'): void
  (event: 'cycleWidgetPage'): void
  (event: 'pluginAction', actionId: PluginEntityActionId): void
}>()

const displayValue = computed(() => props.display)
const debouncedDisplay = useDebounce(displayValue, 100)

const { t } = useI18n()
const { isMac } = useRendererPlatform()

/**
 * What the last action did ("已复制"), shown across the full unified footer while it is on screen.
 * CoreBox announces it, and shows it in its header while the footer is not on screen.
 */
const feedback = useCoreBoxFooterFeedback()

// --- Indexing status ---
const { onProgressUpdate, indexProgress } = useFileIndexMonitor()

const isIndexing = computed(() => {
  const stage = indexProgress.value?.stage
  return stage && stage !== 'idle' && stage !== 'completed'
})
const isWidgetFocused = computed(() => Boolean(props.focusedWidget))
const effectiveSidePaneVisible = computed(() => props.sidePaneVisible && !isWidgetFocused.value)
const effectivePluginPaneVisible = computed(() => props.pluginPaneVisible && !isWidgetFocused.value)
const footerVisible = computed(
  () => isWidgetFocused.value || resolveCoreBoxFooterVisible(props.item)
)
const shouldDisplayFooter = computed(
  () => isIndexing.value || (displayValue.value && footerVisible.value)
)
const debouncedFooterDisplay = useDebounce(shouldDisplayFooter, 100)

/**
 * Slid in (`display`), rather than parked below the results, as it is for an item that hides its
 * hints. CoreBox reads it: an action's outcome shows here only while it is true.
 */
const onScreen = computed(() => Boolean(debouncedFooterDisplay.value || isIndexing.value))
const shownFeedback = computed(() => (onScreen.value ? feedback.value : null))
const isErrorFeedback = computed(() => shownFeedback.value?.tone === 'error')

defineExpose({ onScreen })

const indexingLabel = computed(() => {
  if (!isIndexing.value || !indexProgress.value) return ''
  const p = indexProgress.value
  const pct = Math.round(p.progress ?? 0)
  return t('coreBox.footer.indexing', { progress: pct })
})

let unsubscribeIndex: (() => void) | null = null
onMounted(() => {
  unsubscribeIndex = onProgressUpdate(() => {})
})
onBeforeUnmount(() => {
  unsubscribeIndex?.()
})

const displayIcon = computed<ITuffIcon>(() =>
  normalizeCoreBoxIcon(props.focusedWidget?.icon ?? props.item?.render?.basic?.icon)
)
const iconStyle = computed(() => ({
  '--icon-color': resolveCoreBoxIconColor(displayIcon.value)
}))
const shouldRenderIconColorful = computed(() => {
  return shouldRenderCoreBoxIconColorful(
    props.focusedWidget?.icon ?? props.item?.render?.basic?.icon
  )
})

const title = computed(() => props.focusedWidget?.title ?? resolveCoreBoxFooterTitle(props.item, t))
const subtitleMeta = computed(() =>
  isWidgetFocused.value ? null : resolveSourceMeta(props.item || undefined, t)
)
const primaryActionDisabled = computed(() =>
  isWidgetFocused.value
    ? Boolean(props.focusedWidget?.primaryActionDisabled)
    : props.pluginActionPending
)

/** 获取当前 item 的 footerHints 配置 */
const footerHintsConfig = computed<TuffFooterHints | undefined>(() => {
  return props.item?.meta?.footerHints
})

const isPluginItem = computed(() => {
  return isPluginFooterItem(props.item)
})

/** 主操作按钮文案 */
const primaryActionLabel = computed(() => {
  const customLabel = footerHintsConfig.value?.primary?.label
  if (customLabel) return customLabel

  const translationKey = isPluginItem.value ? 'coreBox.hints.execute' : 'coreBox.hints.open'
  const translated = t(translationKey)
  return translated === translationKey ? (isPluginItem.value ? 'Execute' : 'Open') : translated
})

/** 主操作是否显示 */
const primaryVisible = computed(() => {
  return resolvePrimaryFooterHintVisible(props.item)
})

/** Meta+K 辅助操作是否显示 */
const secondaryVisible = computed(() => {
  return resolveSecondaryFooterHintVisible(props.item)
})

/** Meta+K 辅助操作文案 */
const secondaryLabel = computed(() => {
  if (footerHintsConfig.value?.secondary?.label) {
    return footerHintsConfig.value.secondary.label
  }
  return t('coreBox.hints.actions')
})

/**
 * 快速选择是否显示
 * 默认逻辑：
 * - 推荐模式：显示
 * - 搜索结果模式（无激活 provider）：显示
 * - 激活 provider 模式（如 AI）：隐藏
 * - item 显式配置优先级最高
 */
const quickSelectVisible = computed(() => {
  if (props.activeActivations && props.activeActivations.length > 0) {
    return resolveQuickSelectFooterHintVisible(props.item, false)
  }

  return resolveQuickSelectFooterHintVisible(
    props.item,
    Boolean(props.isRecommendation || (props.resultCount ?? 0) > 0)
  )
})

/** Show the middle plugin quick-access links (`目录`, `详情`) in M3 unified footer mode. */
const showPluginQuickActions = computed(() => {
  return effectivePluginPaneVisible.value && !shownFeedback.value
})

const hasPluginFolderAction = computed(() =>
  Boolean(props.item?.actions?.some((action) => action.id === PLUGIN_ENTITY_ACTION_IDS.openFolder))
)
const hasPluginDetailAction = computed(() =>
  Boolean(props.item?.actions?.some((action) => action.id === PLUGIN_ENTITY_ACTION_IDS.openDetail))
)

type FooterHintId = 'primary' | 'page' | 'meta' | 'quick'

/** Every hint the item offers, before the footer decides which of them fit. */
const candidateHints = computed(() => {
  const aiHotkey = isMac.value ? '⌘K' : 'Ctrl+K'

  if (props.focusedWidget) {
    const hints: Array<{ id: FooterHintId; key: string; label: string }> = []
    if (!props.focusedWidget.primaryActionDisabled || props.focusedWidget.primaryActionLabel) {
      hints.push({
        id: 'primary',
        key: '↵',
        label: props.focusedWidget.primaryActionLabel || t('corebox.widgets.footer.primaryDefault')
      })
    }
    if ((props.focusedWidget.pageCount ?? 0) > 1) {
      hints.push({
        id: 'page',
        key: isMac.value ? '⇧⌘↓' : 'Ctrl+Shift+↓',
        label:
          props.focusedWidget.pageHintLabel ||
          t('corebox.widgets.footer.pageHint', {
            current: (props.focusedWidget.pageIndex ?? 0) + 1,
            total: props.focusedWidget.pageCount ?? 1
          })
      })
    }
    hints.push({ id: 'meta', key: aiHotkey, label: t('coreBox.hints.actions') })
    return hints
  }

  const quickSelectLabelKey =
    normalizeCoreBoxQuickSelectAction(appSetting.coreBox?.quickSelectAction) === 'execute'
      ? 'coreBox.hints.quickSelectExecute'
      : 'coreBox.hints.quickSelect'
  const quickSelectLabel = t(quickSelectLabelKey)

  const quickSelectHotkey = isMac.value ? '⌘1-0' : 'Alt+1-0'

  const hints: Array<{ id: FooterHintId; key: string; label: string }> = []

  // 主操作（回车）
  if (primaryVisible.value && !props.previewVisible) {
    hints.push({ id: 'primary', key: '↵', label: primaryActionLabel.value })
  }

  // 辅助操作（Meta+K）- 操作面板
  if (secondaryVisible.value) {
    hints.push({ id: 'meta', key: aiHotkey, label: secondaryLabel.value })
  }

  // 快速选择（Meta+1-0）：插件侧栏展开时底部收口给插件动作和 ⌘K，列表行本身已带数字快捷键
  if (quickSelectVisible.value && !props.previewVisible && !props.pluginPaneVisible) {
    hints.push({
      id: 'quick',
      key: quickSelectHotkey,
      label: quickSelectLabel === quickSelectLabelKey ? 'Quick Execute' : quickSelectLabel
    })
  }

  return hints
})

// --- Fitting the hints ---
const META_PANEL_LEARNED_KEY = 'corebox.footer.metaPanelLearned'
const FOOTER_PADDING_X = 24 // px-3 on both sides
const FOOTER_GAP = 12 // gap-3 between the item and the hints
const FOOTER_HINT_GAP = 8 // `.FooterHints` gap
const FOOTER_INFO_MIN_WIDTH = 96 // the item's icon and a few characters of its title
const PLUGIN_QUICK_ACTIONS_RESERVE = 148

const metaPanelLearned = shallowRef(
  uiPreferenceStorage.getJson<boolean>(META_PANEL_LEARNED_KEY) === true
)
const disposeMetaPanelState = useTuffTransport().on(
  CoreBoxEvents.metaOverlay.panelState,
  (state) => {
    if (state?.visible !== true || metaPanelLearned.value) return
    metaPanelLearned.value = true
    uiPreferenceStorage.setJson(META_PANEL_LEARNED_KEY, true)
  }
)
onBeforeUnmount(disposeMetaPanelState)

const footerRoot = ref<HTMLElement | null>(null)
const hintMeasure = ref<HTMLElement | null>(null)
const { width: footerWidth } = useElementSize(footerRoot)
const hintWidths = shallowRef<Partial<Record<FooterHintId, number>>>({})

function measureHints(): void {
  const widths: Partial<Record<FooterHintId, number>> = {}
  hintMeasure.value?.querySelectorAll<HTMLElement>('[data-hint-id]').forEach((node) => {
    widths[node.dataset.hintId as FooterHintId] = node.getBoundingClientRect().width
  })
  hintWidths.value = widths
}
useResizeObserver(hintMeasure, measureHints)
watch(
  [candidateHints, () => props.pluginPaneVisible],
  () => {
    void nextTick(measureHints)
  },
  { flush: 'post' }
)

const hintDropOrder = computed<FooterHintId[]>(() => {
  if (isWidgetFocused.value) return ['page', 'meta', 'primary']
  if (effectiveSidePaneVisible.value) return ['quick', 'meta', 'primary']
  return metaPanelLearned.value ? ['meta', 'quick', 'primary'] : ['quick', 'meta', 'primary']
})

const keyHints = computed(() => {
  if (shownFeedback.value) return []

  const hints = candidateHints.value
  const widths = hintWidths.value
  if (!footerWidth.value || hints.some((hint) => widths[hint.id] === undefined)) return hints

  const quickReserve = effectivePluginPaneVisible.value ? PLUGIN_QUICK_ACTIONS_RESERVE : 0
  const infoReserve = effectiveSidePaneVisible.value
    ? Math.max(FOOTER_INFO_MIN_WIDTH, footerWidth.value * 0.4)
    : FOOTER_INFO_MIN_WIDTH
  const available = footerWidth.value - FOOTER_PADDING_X - FOOTER_GAP - infoReserve - quickReserve
  const kept = new Set(hints.map((hint) => hint.id))
  const usedWidth = (): number => {
    const shown = hints.filter((hint) => kept.has(hint.id))
    const sum = shown.reduce((total, hint) => total + (widths[hint.id] ?? 0), 0)
    return sum + Math.max(0, shown.length - 1) * FOOTER_HINT_GAP
  }
  for (const id of hintDropOrder.value) {
    if (usedWidth() <= available) break
    kept.delete(id)
  }
  return hints.filter((hint) => kept.has(hint.id))
})

function handleFeedbackAction(): void {
  const action = shownFeedback.value?.action
  if (!action) return
  clearCoreBoxFooterFeedback()
  action.onClick()
}
</script>

<template>
  <div
    ref="footerRoot"
    :inert="!onScreen || undefined"
    :class="{
      display: onScreen,
      'is-error-feedback': isErrorFeedback,
      'is-split-aligned': effectiveSidePaneVisible && !shownFeedback
    }"
    class="CoreBoxFooter transition-cubic fake-background flex-shrink-0 absolute overflow-hidden z-0 flex items-center justify-between gap-3 h-44px px-3 border-t border-[var(--tx-border-color-lighter)] bg-transparent text-12px text-[color:var(--tx-text-color-secondary)]"
  >
    <!-- What the last action did, across the full unified footer. Kept mounted while messages
         change, not keyed by id: the next message's words morph out of the last one's, and a new
         id replays the emphasis. -->
    <Transition name="tx-status-hint">
      <CoreBoxActionFeedback
        v-if="shownFeedback"
        class="FooterFeedback"
        :class="{ 'has-controls': isErrorFeedback }"
        placement="footer"
        :feedback="shownFeedback"
        :animated="animated"
      />
    </Transition>

    <!-- Full-width Error C secondary detail, optional recovery button and explicit dismiss. -->
    <div v-if="shownFeedback && isErrorFeedback" class="FooterFeedbackControls">
      <span v-if="shownFeedback.detail" class="FooterFeedbackDetail">
        {{ shownFeedback.detail }}
      </span>
      <button
        v-if="shownFeedback.action"
        type="button"
        class="FooterBtn FooterBtn--secondary FooterFeedbackAction"
        data-footer-feedback-action
        @mousedown.prevent
        @click="handleFeedbackAction"
      >
        <TuffIcon
          v-if="shownFeedback.action.icon"
          :name="shownFeedback.action.icon"
          :size="12"
          aria-hidden="true"
        />
        <span>{{ shownFeedback.action.label }}</span>
      </button>
      <button
        type="button"
        :aria-label="t('corebox.actions.close')"
        :title="t('corebox.actions.close')"
        class="FooterBtn FooterBtn--icon FooterFeedbackDismiss"
        data-footer-feedback-dismiss
        @mousedown.prevent
        @click="clearCoreBoxFooterFeedback"
      >
        <i class="i-ri-close-line" aria-hidden="true" />
      </button>
    </div>

    <!-- Empty while an outcome covers it, but kept: it holds the right-hand hints in place. -->
    <div
      class="FooterInfo"
      :class="{ 'is-aligned-left': effectiveSidePaneVisible && !shownFeedback }"
    >
      <template v-if="!shownFeedback && isIndexing && !debouncedDisplay">
        <span class="IndexingDot" />
        <span class="IndexingLabel">{{ indexingLabel }}</span>
      </template>
      <template v-else-if="!shownFeedback">
        <TuffIcon
          :icon="displayIcon"
          :alt="title"
          :empty="DefaultIcon"
          :size="20"
          :colorful="shouldRenderIconColorful"
          :style="iconStyle"
          class="FooterIcon"
        />
        <div class="FooterText">
          <span class="FooterTitle" :title="title">{{ title }}</span>
          <span v-if="subtitleMeta" class="FooterSubtitle" :title="subtitleMeta.label">
            <i :class="subtitleMeta.icon" class="FooterSubtitleIcon" />
            <span>{{ subtitleMeta.label }}</span>
          </span>
        </div>
        <template v-if="!isWidgetFocused && item?.kind === 'feature'">
          <span v-if="item.meta?.interaction" class="InteractionType">
            {{ item.meta.interaction.type }}
          </span>
        </template>
      </template>
    </div>

    <!-- M3 unified bar right-pane zone: vertical divider aligned to 40/60 split + quick plugin
         utilities + primary & MetaK (⌘K) actions. -->
    <div
      class="FooterRightZone"
      :class="{ 'is-split-zone': effectiveSidePaneVisible && !shownFeedback }"
    >
      <template v-if="showPluginQuickActions">
        <TxDivider direction="vertical" class="FooterSplitDivider" />
        <div class="FooterQuickActions" role="group" :aria-label="t('corebox.pluginEntity.manage')">
          <button
            v-if="hasPluginFolderAction"
            type="button"
            class="FooterBtn FooterBtn--ghost"
            :disabled="pluginActionPending"
            data-footer-plugin-action="plugin-entity:open-folder"
            @mousedown.prevent
            @click="emit('pluginAction', PLUGIN_ENTITY_ACTION_IDS.openFolder)"
          >
            <i class="i-ri-folder-line" aria-hidden="true" />
            <span>{{ t('corebox.pluginEntity.actions.openFolderShort') }}</span>
          </button>
          <button
            v-if="hasPluginDetailAction"
            type="button"
            class="FooterBtn FooterBtn--ghost"
            :disabled="pluginActionPending"
            data-footer-plugin-action="plugin-entity:open-detail"
            @mousedown.prevent
            @click="emit('pluginAction', PLUGIN_ENTITY_ACTION_IDS.openDetail)"
          >
            <i class="i-ri-information-line" aria-hidden="true" />
            <span>{{ t('corebox.pluginEntity.actions.openDetailShort') }}</span>
          </button>
        </div>
      </template>

      <TransitionGroup name="footer-hint" tag="div" class="FooterHints" :css="animated">
        <span
          v-if="isIndexing && debouncedDisplay && !shownFeedback"
          key="indexing"
          class="IndexingHint"
        >
          <span class="IndexingDot" />
          <span>{{ indexingLabel }}</span>
        </span>
        <template v-for="hint in keyHints" :key="hint.key">
          <button
            v-if="hint.id === 'primary'"
            type="button"
            :disabled="primaryActionDisabled"
            :aria-busy="effectivePluginPaneVisible && pluginActionPending ? 'true' : undefined"
            class="FooterBtn FooterHint FooterHintButton"
            :class="effectivePluginPaneVisible ? 'FooterBtn--primary' : 'FooterBtn--ghost'"
            data-footer-hint="primary"
            @mousedown.prevent
            @click="emit('primaryAction')"
          >
            <span class="HintLabel">{{ hint.label }}</span>
            <TxKbd
              size="sm"
              :tone="effectivePluginPaneVisible ? 'primary' : 'default'"
              class="HintKey"
            >
              {{ hint.key }}
            </TxKbd>
          </button>
          <button
            v-else-if="hint.id === 'page'"
            type="button"
            class="FooterBtn FooterHint FooterHintButton FooterBtn--ghost"
            data-footer-hint="page"
            @mousedown.prevent
            @click="emit('cycleWidgetPage')"
          >
            <span class="HintLabel">{{ hint.label }}</span>
            <TxKbd size="sm" class="HintKey">{{ hint.key }}</TxKbd>
          </button>
          <button
            v-else-if="hint.id === 'meta'"
            type="button"
            class="FooterBtn FooterHint FooterHintButton"
            :class="effectivePluginPaneVisible ? 'FooterBtn--secondary' : 'FooterBtn--ghost'"
            data-footer-hint="meta"
            @mousedown.prevent
            @click="emit('openActions')"
          >
            <span class="HintLabel">{{ hint.label }}</span>
            <TxKbd size="sm" class="HintKey">{{ hint.key }}</TxKbd>
          </button>
          <div v-else class="FooterHint">
            <TxKbd size="sm" class="HintKey">{{ hint.key }}</TxKbd>
            <span class="HintLabel">{{ hint.label }}</span>
          </div>
        </template>
      </TransitionGroup>
    </div>

    <!-- Every candidate hint, laid out out of sight with the same markup as the visible branch so
         `keyHints` measures button padding accurately. -->
    <div ref="hintMeasure" class="FooterHintMeasure" aria-hidden="true">
      <template v-for="hint in candidateHints" :key="hint.id">
        <button
          v-if="hint.id === 'primary'"
          type="button"
          :data-hint-id="hint.id"
          class="FooterBtn FooterHint FooterHintButton"
          :class="effectivePluginPaneVisible ? 'FooterBtn--primary' : 'FooterBtn--ghost'"
          tabindex="-1"
        >
          <span class="HintLabel">{{ hint.label }}</span>
          <TxKbd
            size="sm"
            :tone="effectivePluginPaneVisible ? 'primary' : 'default'"
            class="HintKey"
          >
            {{ hint.key }}
          </TxKbd>
        </button>
        <button
          v-else-if="hint.id === 'page'"
          type="button"
          :data-hint-id="hint.id"
          class="FooterBtn FooterHint FooterHintButton FooterBtn--ghost"
          tabindex="-1"
        >
          <span class="HintLabel">{{ hint.label }}</span>
          <TxKbd size="sm" class="HintKey">{{ hint.key }}</TxKbd>
        </button>
        <button
          v-else-if="hint.id === 'meta'"
          type="button"
          :data-hint-id="hint.id"
          class="FooterBtn FooterHint FooterHintButton"
          :class="effectivePluginPaneVisible ? 'FooterBtn--secondary' : 'FooterBtn--ghost'"
          tabindex="-1"
        >
          <span class="HintLabel">{{ hint.label }}</span>
          <TxKbd size="sm" class="HintKey">{{ hint.key }}</TxKbd>
        </button>
        <div v-else :data-hint-id="hint.id" class="FooterHint">
          <TxKbd size="sm" class="HintKey">{{ hint.key }}</TxKbd>
          <span class="HintLabel">{{ hint.label }}</span>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped lang="scss">
.FooterInfo {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;

  &.is-aligned-left {
    // Mirrors `.CoreBoxRes-Main.compressed { width: 40% }` minus the footer's 12px leading padding,
    // so the vertical divider in M3 lines up cleanly with the 40/60 column seam above.
    width: calc(40% - 12px);
    flex-shrink: 0;
  }
}

.FooterRightZone {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;

  &.is-split-zone {
    flex: 1;
  }
}

.FooterSplitDivider {
  height: 16px;
  margin: 0 2px 0 0;
}

.FooterQuickActions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-inline-end: auto;
  flex-shrink: 0;
}

.FooterFeedbackControls {
  position: relative;
  z-index: 2;
  margin-inline-start: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 52%;
  flex-shrink: 0;
}

.FooterFeedbackDetail {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: color-mix(
    in srgb,
    var(--tx-color-danger, #f56c6c) 45%,
    var(--tx-text-color-regular, #606266)
  );
}

.FooterFeedbackDismiss {
  color: color-mix(
    in srgb,
    var(--tx-color-danger, #f56c6c) 55%,
    var(--tx-text-color-primary, #303133)
  );
}

.FooterIcon {
  width: 20px;
  height: 20px;
  border-radius: 4px;
  flex-shrink: 0;
}

.FooterText {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.2;
}

.FooterTitle {
  font-weight: 600;
  color: var(--tx-text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.FooterSubtitle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.FooterSubtitleIcon {
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.InteractionType {
  padding: 2px 6px;
  border-radius: 4px;
  background-color: var(--tx-color-primary-light-9);
  color: var(--tx-color-primary);
  font-size: 10px;
  font-weight: 500;
  text-transform: uppercase;
}

.FooterHints {
  display: flex;
  position: relative;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

// Out of sight and out of the footer's flow: it only gives each candidate hint a width.
.FooterHintMeasure {
  position: absolute;
  top: 0;
  left: 0;
  display: flex;
  gap: 8px;
  visibility: hidden;
  pointer-events: none;
}

.IndexingDot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--tx-color-primary);
  flex-shrink: 0;
  animation: indexing-pulse 1.5s ease-in-out infinite;
}

.IndexingLabel {
  font-size: 11px;
  color: var(--tx-text-color-secondary);
  white-space: nowrap;
}

.IndexingHint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--tx-text-color-secondary);
  white-space: nowrap;
}

@keyframes indexing-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.3;
  }
}

.FooterHint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.FooterHintButton {
  font-size: 12px;
}

.FooterBtn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 26px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--tx-text-color-regular);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 140ms ease,
    border-color 140ms ease,
    color 140ms ease,
    opacity 140ms ease;

  &:hover:not(:disabled) {
    background: var(--tx-fill-color-light);
    color: var(--tx-text-color-primary);
  }

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
}

.FooterBtn--primary {
  background: var(--tx-color-primary);
  color: var(--tx-color-white, #fff);

  &:hover:not(:disabled) {
    background: var(--tx-color-primary-light-3);
    color: var(--tx-color-white, #fff);
  }
}

.FooterBtn--secondary {
  background: var(--tx-fill-color-light);
  border-color: var(--tx-border-color-lighter);
  color: var(--tx-text-color-primary);

  &:hover:not(:disabled) {
    background: var(--tx-fill-color);
  }
}

.FooterBtn--icon {
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: 5px;
}

.footer-hint-enter-active,
.footer-hint-leave-active {
  transition:
    opacity 160ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 160ms cubic-bezier(0.22, 1, 0.36, 1),
    filter 160ms cubic-bezier(0.22, 1, 0.36, 1);
}

.footer-hint-enter-from,
.footer-hint-leave-to {
  opacity: 0;
  transform: scale(0.85);
  filter: blur(4px);
}

@media (prefers-reduced-motion: reduce) {
  .footer-hint-enter-active,
  .footer-hint-leave-active {
    transition: none;
  }
}

.HintLabel {
  font-size: 12px;
}

.CoreBoxFooter {
  :deep(button:focus-visible) {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: 1px;
  }

  &.display {
    transform: translateY(0%);

    transition: transform 0.12s ease-out;
  }

  &.is-error-feedback {
    border-top-color: color-mix(in srgb, var(--tx-color-danger, #f56c6c) 42%, transparent);
  }

  transition: none;
  transform: translateY(100%);

  --fake-inner-opacity: 0.5;
  --fake-opacity: 0.5;
  --fake-radius: 0;

  backdrop-filter: blur(18px) saturate(180%);
}
</style>
