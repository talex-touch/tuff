<script setup lang="ts" name="CoreBoxMetaDrawer">
import type { TuffItem } from '@talex-touch/utils'
import type {
  MetaFlowSelection,
  MetaPageChangeRequest,
  MetaShowRequest
} from '@talex-touch/utils/transport/events/types/meta-overlay'
import type { MetaActionRow } from '~/modules/box/meta-actions/meta-action-model'
import type {
  MetaPanelController,
  MetaPanelRow,
  MetaPanelSection
} from '~/modules/box/meta-actions/useMetaPanelController'
import type { CoreBoxWidgetMetaExecutePayload, CoreBoxWidgetMetaRequest } from './widgets/types'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { computed, onBeforeUnmount, onMounted, toRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import MetaPanelCard from '~/components/meta/MetaPanelCard.vue'
import { matchesMetaPanelQuery } from '~/modules/box/meta-actions/meta-panel-filter'
import { useMetaPanelController } from '~/modules/box/meta-actions/useMetaPanelController'
import { getCurrentRendererPlatformState } from '~/modules/platform/renderer-platform'
import { COREBOX_FLOW_TRANSFER_ACTION_ID } from '../../../../shared/events/corebox-scenes'
import { estimateMetaPanelHeight } from '../../../../shared/meta-overlay-geometry'

/**
 * Inline Vue 3 ⌘K action panel & Flow picker rendered directly inside CoreBox DOM
 * during normal search mode — ZERO extra Chromium `WebContentsView` process on startup
 * or first summon. When a plugin UI `WebContentsView` is attached, CoreBox falls back
 * on demand to the dedicated `MetaOverlay` `WebContentsView` so the drawer still floats
 * above plugin content.
 */
const props = defineProps<{
  visible: boolean
  request: MetaShowRequest | null
  widgetRequest?: CoreBoxWidgetMetaRequest | null
  shouldAnimate: () => boolean
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'page-change', report: MetaPageChangeRequest): void
  (
    e: 'execute',
    payload: {
      actionId: string
      origin: MetaActionRow['origin']
      item: TuffItem
      flow?: MetaFlowSelection
    }
  ): void
  (e: 'widget-execute', payload: CoreBoxWidgetMetaExecutePayload): void
}>()

const { t, te } = useI18n()
const transport = useTuffTransport()
const { platform, isMac } = getCurrentRendererPlatformState()
const shouldAnimate = (): boolean => props.shouldAnimate()

const LIST_ID = 'corebox-inline-meta-panel-list'

/**
 * UnoCSS icon safelist for launcher widget MetaDrawer layout/row actions.
 */
const WIDGET_LAYOUT_ICONS = {
  widen: 'i-ri-expand-left-right-line',
  shrink: 'i-ri-contract-left-right-line',
  moveLeft: 'i-ri-arrow-left-line',
  moveRight: 'i-ri-arrow-right-line',
  hideRow: 'i-ri-eye-off-line'
} as const

interface DrawerPanelRow extends MetaPanelRow {
  widgetAction?: CoreBoxWidgetMetaExecutePayload
}

interface WidgetSectionSpec {
  key: string
  title: string
  entries: Array<{
    id: string
    label: string
    subtitle?: string
    icon: MetaActionRow['icon']
    shortcuts: string[]
    disabled?: boolean
    danger?: boolean
    widgetAction: CoreBoxWidgetMetaExecutePayload
  }>
}

function resolveWidgetText(
  key: string | undefined,
  params?: Record<string, string | number>,
  fallback?: string
): string {
  if (key && te(key)) {
    return params ? t(key, params) : t(key)
  }
  if (fallback) return fallback
  if (key) {
    const translated = params ? t(key, params) : t(key)
    if (translated && translated !== key) return translated
  }
  return ''
}

const isWidgetMode = computed(() => Boolean(props.widgetRequest))

const widgetSectionSpecs = computed<WidgetSectionSpec[]>(() => {
  const req = props.widgetRequest
  if (!req) return []

  const result: WidgetSectionSpec[] = []
  const widgetEntries: WidgetSectionSpec['entries'] = []
  const seenActionIds = new Set<string>()
  const snapshot = req.snapshot

  if (snapshot?.primaryAction) {
    const primary = snapshot.primaryAction
    seenActionIds.add(primary.id)
    const translatedFromKey = primary.labelKey
      ? resolveWidgetText(primary.labelKey, primary.labelParams)
      : ''
    const rawLabel = typeof primary.label === 'string' ? primary.label.trim() : ''
    const detailSubtitle =
      translatedFromKey && rawLabel && rawLabel !== translatedFromKey ? rawLabel : undefined
    widgetEntries.push({
      id: `widget:${primary.id}`,
      label: translatedFromKey || rawLabel || t('corebox.widgets.footer.primaryDefault'),
      subtitle:
        primary.disabled && primary.disabledReasonKey
          ? resolveWidgetText(primary.disabledReasonKey)
          : detailSubtitle,
      icon: { glyph: 'enter' },
      shortcuts: ['↵'],
      disabled: primary.disabled === true,
      widgetAction: {
        cardId: req.cardId,
        kind: 'widget',
        actionId: primary.id,
        payload: primary.payload
      }
    })
  }

  for (const action of snapshot?.actions ?? []) {
    if (!action?.id || seenActionIds.has(action.id)) continue
    seenActionIds.add(action.id)
    const translatedFromKey = action.labelKey
      ? resolveWidgetText(action.labelKey, action.labelParams)
      : ''
    const rawLabel = typeof action.label === 'string' ? action.label.trim() : ''
    const label = translatedFromKey || rawLabel || action.id
    const detailSubtitle =
      translatedFromKey && rawLabel && rawLabel !== translatedFromKey ? rawLabel : undefined
    widgetEntries.push({
      id: `widget:${action.id}`,
      label,
      subtitle:
        action.disabled && action.disabledReasonKey
          ? resolveWidgetText(action.disabledReasonKey)
          : detailSubtitle,
      icon: action.icon
        ? { icon: { type: 'class', value: action.icon } }
        : { glyph: action.destructive ? 'delete' : 'play' },
      shortcuts: action.shortcut ? [action.shortcut] : [],
      disabled: action.disabled === true,
      danger: action.destructive === true,
      widgetAction: {
        cardId: req.cardId,
        kind: 'widget',
        actionId: action.id,
        payload: action.payload
      }
    })
  }

  if (widgetEntries.length > 0) {
    result.push({
      key: 'widget-actions',
      title: t('corebox.widgets.meta.sections.actions'),
      entries: widgetEntries
    })
  }

  result.push({
    key: 'widget-layout',
    title: t('corebox.widgets.meta.sections.layout'),
    entries: [
      {
        id: 'layout:widen',
        label: t('corebox.widgets.meta.widen'),
        subtitle: !req.canWiden ? req.widenDisabledReason : undefined,
        icon: { icon: { type: 'class', value: WIDGET_LAYOUT_ICONS.widen } },
        shortcuts: [isMac ? '⌘+' : 'Ctrl+='],
        disabled: !req.canWiden,
        widgetAction: { cardId: req.cardId, kind: 'layout', actionId: 'widen' }
      },
      {
        id: 'layout:shrink',
        label: t('corebox.widgets.meta.shrink'),
        subtitle: !req.canShrink ? req.shrinkDisabledReason : undefined,
        icon: { icon: { type: 'class', value: WIDGET_LAYOUT_ICONS.shrink } },
        shortcuts: [isMac ? '⌘-' : 'Ctrl+-'],
        disabled: !req.canShrink,
        widgetAction: { cardId: req.cardId, kind: 'layout', actionId: 'shrink' }
      },
      {
        id: 'layout:move-left',
        label: t('corebox.widgets.meta.moveLeft'),
        icon: { icon: { type: 'class', value: WIDGET_LAYOUT_ICONS.moveLeft } },
        shortcuts: [],
        disabled: !req.canMoveLeft,
        widgetAction: { cardId: req.cardId, kind: 'layout', actionId: 'move-left' }
      },
      {
        id: 'layout:move-right',
        label: t('corebox.widgets.meta.moveRight'),
        icon: { icon: { type: 'class', value: WIDGET_LAYOUT_ICONS.moveRight } },
        shortcuts: [],
        disabled: !req.canMoveRight,
        widgetAction: { cardId: req.cardId, kind: 'layout', actionId: 'move-right' }
      },
      {
        id: 'layout:remove',
        label: t('corebox.widgets.meta.remove'),
        icon: { glyph: 'delete' },
        shortcuts: [],
        danger: true,
        widgetAction: { cardId: req.cardId, kind: 'layout', actionId: 'remove' }
      }
    ]
  })

  result.push({
    key: 'widget-row',
    title: t('corebox.widgets.meta.sections.row'),
    entries: [
      {
        id: 'row:manage',
        label: t('corebox.widgets.meta.manage'),
        icon: { glyph: 'settings' },
        shortcuts: [],
        widgetAction: { cardId: req.cardId, kind: 'row', actionId: 'manage' }
      },
      {
        id: 'row:hide',
        label: t('corebox.widgets.meta.hideRow'),
        icon: { icon: { type: 'class', value: WIDGET_LAYOUT_ICONS.hideRow } },
        shortcuts: [],
        widgetAction: { cardId: req.cardId, kind: 'row', actionId: 'hide' }
      }
    ]
  })

  return result
})

function buildWidgetSections(query: string): MetaPanelSection<DrawerPanelRow>[] {
  let index = 0
  const result: MetaPanelSection<DrawerPanelRow>[] = []
  for (const section of widgetSectionSpecs.value) {
    const rows: DrawerPanelRow[] = []
    for (const entry of section.entries) {
      if (!matchesMetaPanelQuery(query, entry.label, [entry.subtitle])) continue
      const row: MetaActionRow = {
        id: entry.id,
        origin: 'builtin',
        slot: 'open',
        section: section.key,
        label: { text: entry.label },
        subtitle: entry.subtitle,
        icon: entry.icon,
        chord: null,
        role: null,
        runsFromList: false,
        disabled: entry.disabled === true,
        danger: entry.danger === true
      }
      rows.push({
        row,
        label: entry.label,
        subtitle: entry.subtitle,
        shortcuts: entry.shortcuts,
        index,
        domId: `${LIST_ID}-option-${index}`,
        widgetAction: entry.widgetAction
      })
      index += 1
    }
    if (rows.length === 0) continue
    result.push({
      key: section.key,
      title: section.title,
      titleId: `${LIST_ID}-section-${result.length}`,
      rows
    })
  }
  return result
}

const widgetPanelHeight = computed(() => {
  const specs = widgetSectionSpecs.value
  const totalRows = specs.reduce((sum, sec) => sum + sec.entries.length, 0)
  return estimateMetaPanelHeight({
    rows: totalRows,
    sections: specs.length,
    titledSections: specs.length
  })
})

const controller = useMetaPanelController<DrawerPanelRow>({
  listId: LIST_ID,
  transport,
  t,
  platform,
  isMac,
  visible: toRef(props, 'visible'),
  request: toRef(props, 'request'),
  isolateHostKeyboard: true,
  customMode: {
    active: isWidgetMode,
    buildSections: buildWidgetSections,
    panelHeight: widgetPanelHeight,
    title: computed(() => props.widgetRequest?.title?.trim() ?? ''),
    icon: computed(() => props.widgetRequest?.icon),
    anchor: computed(() => props.widgetRequest?.anchor),
    onKeyDown(event, { flatRows, executeEntry, stop }) {
      if ((event.metaKey || event.ctrlKey) && !event.altKey) {
        const resizeId =
          event.code === 'Equal' ||
          event.code === 'NumpadAdd' ||
          event.key === '+' ||
          event.key === '='
            ? 'layout:widen'
            : event.code === 'Minus' ||
                event.code === 'NumpadSubtract' ||
                event.key === '-' ||
                event.key === '_'
              ? 'layout:shrink'
              : null
        if (resizeId) {
          const entry = flatRows.find((row) => row.row.id === resizeId)
          stop(event)
          if (!event.repeat && entry && !entry.row.disabled) {
            executeEntry(entry)
          }
          return
        }
        event.stopPropagation()
      }
    },
    onExecuteEntry(entry) {
      if (!entry.widgetAction) return false
      emit('widget-execute', entry.widgetAction)
      return true
    }
  },
  onPageChange(report) {
    emit('page-change', report)
  },
  onClose() {
    emit('close')
  },
  onExecuteAction({ row, item }) {
    if (!item) return
    emit('execute', {
      actionId: row.id,
      origin: row.origin,
      item
    })
  },
  onExecuteFlowTransfer({ selection, item }) {
    if (!item) return
    emit('execute', {
      actionId: COREBOX_FLOW_TRANSFER_ACTION_ID,
      origin: 'builtin',
      item,
      flow: selection
    })
  }
})

const cardController = controller as unknown as MetaPanelController<MetaPanelRow>

watch(
  () => [props.visible, props.request, props.widgetRequest] as const,
  ([nextVisible, nextRequest, nextWidgetRequest]) => {
    if (nextVisible && nextWidgetRequest) {
      controller.openCustomMode()
    } else if (nextVisible && nextRequest) {
      controller.openRequest(nextRequest)
    } else if (!nextVisible) {
      controller.resetOnHide()
    }
  },
  { immediate: true }
)

onMounted(() => {
  window.addEventListener('keydown', controller.handleKeyDown, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', controller.handleKeyDown, true)
})
</script>

<template>
  <Transition name="meta-panel" appear @leave="controller.endLeave">
    <div
      v-if="visible && (request || widgetRequest)"
      class="CoreBoxMetaDrawer"
      :style="controller.overlayStyle.value"
      @click.self="controller.handleClose"
    >
      <MetaPanelCard :controller="cardController" :should-animate="shouldAnimate" />
    </div>
  </Transition>
</template>

<style scoped lang="scss">
.CoreBoxMetaDrawer {
  position: fixed;
  inset: 0;
  z-index: 10000;
  background: color-mix(in srgb, var(--tx-overlay-color) 20%, transparent);
}

.meta-panel-enter-active {
  transition: opacity 0.12s ease-out;
}

.meta-panel-enter-active :deep(.MetaPanel) {
  transition:
    opacity 0.12s ease-out,
    transform 0.12s ease-out;
}

.meta-panel-enter-from {
  opacity: 0;
}

.meta-panel-enter-from :deep(.MetaPanel) {
  opacity: 0;
  transform: translateY(4px) scale(0.98);
}

@media (prefers-reduced-motion: reduce) {
  .meta-panel-enter-active :deep(.MetaPanel) {
    transition: opacity 0.12s ease-out;
  }

  .meta-panel-enter-from :deep(.MetaPanel) {
    transform: none;
  }
}
</style>
