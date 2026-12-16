<script setup lang="ts" name="CoreBoxMetaDrawer">
import type { TuffItem } from '@talex-touch/utils'
import type { ResolvedApplication } from '@talex-touch/utils/transport/events/types'
import type {
  MetaAction,
  MetaFlowSelection,
  MetaPageChangeRequest,
  MetaPanelPage,
  MetaShowRequest
} from '@talex-touch/utils/transport/events/types/meta-overlay'
import type {
  MetaActionLabel,
  MetaActionModel,
  MetaActionRow
} from '~/modules/box/meta-actions/meta-action-model'
import type { MetaFlowTargetRow } from '~/modules/box/meta-actions/meta-flow-page'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { AppEvents } from '@talex-touch/utils/transport/events'
import { TxKbd } from '@talex-touch/tuffex/kbd'
import { TxSpinner } from '@talex-touch/tuffex/spinner'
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
import { useI18n } from 'vue-i18n'
import MetaActionItem from '~/components/meta/MetaActionItem.vue'
import MetaFlowConfirm from '~/components/meta/MetaFlowConfirm.vue'
import MetaPanel from '~/components/meta/MetaPanel.vue'
import MetaPanelFilter from '~/components/meta/MetaPanelFilter.vue'
import MetaPanelList from '~/components/meta/MetaPanelList.vue'
import { normalizeCoreBoxIcon } from '~/components/render/icon-color-mode'
import { ensureCoreBoxExtraIcons } from './extra-icons-loader'
import { useMotionGate } from '~/modules/box/adapter/hooks/useMotionGate'
import {
  buildMetaActionModel,
  estimateMetaActionPanelHeight,
  isImeComposing,
  metaActionShortcutLabels,
  resolveMetaActionShortcut
} from '~/modules/box/meta-actions/meta-action-model'
import { META_FLOW_LIST_ID, useMetaFlowPage } from '~/modules/box/meta-actions/meta-flow-page'
import {
  matchesMetaPanelQuery,
  normalizeMetaPanelQuery
} from '~/modules/box/meta-actions/meta-panel-filter'
import { getCurrentRendererPlatformState } from '~/modules/platform/renderer-platform'
import { shortcutChordLabel } from '~/modules/shortcuts/shortcut-chord'
import { COREBOX_FLOW_TRANSFER_ACTION_ID } from '../../../../shared/events/corebox-scenes'
import { resolveMetaPanelCssVars } from '../../../../shared/meta-overlay-geometry'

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
}>()

ensureCoreBoxExtraIcons()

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
}>()

const { t } = useI18n()
const transport = useTuffTransport()
const { platform, isMac } = getCurrentRendererPlatformState()
const { shouldAnimate } = useMotionGate()

const LIST_ID = 'corebox-inline-meta-panel-list'
const EMPTY_MODEL: MetaActionModel = { sections: [], rows: [] }

const searchQuery = ref('')
const activeIndex = ref(0)
const composing = ref(false)
const openWithActions = shallowRef<MetaAction[]>([])
const pendingActionConfirm = shallowRef<MetaActionRow | null>(null)
const executingActionId = ref<string | null>(null)
let openWithRequestVersion = 0
let closeRequested = false

const pageStack = ref<MetaPanelPage[]>(['actions'])
const page = computed(() => pageStack.value.at(-1) ?? 'actions')
const canGoBack = computed(() => pageStack.value.length > 1)
const direction = ref<'forward' | 'back'>('forward')

const flow = reactive(useMetaFlowPage({ transport, t }))
const flowEntryHeight = ref(0)

const actionsListRef = ref<InstanceType<typeof MetaPanelList> | null>(null)
const actionsFilterRef = ref<InstanceType<typeof MetaPanelFilter> | null>(null)
const flowListRef = ref<InstanceType<typeof MetaPanelList> | null>(null)
const flowFilterRef = ref<InstanceType<typeof MetaPanelFilter> | null>(null)
const confirmRef = ref<InstanceType<typeof MetaFlowConfirm> | null>(null)

const item = computed<TuffItem | null>(() => props.request?.item ?? null)

const model = computed<MetaActionModel>(() =>
  props.request
    ? buildMetaActionModel(
        openWithActions.value.length > 0
          ? {
              ...props.request,
              itemActions: [...(props.request.itemActions ?? []), ...openWithActions.value]
            }
          : props.request,
        { platform }
      )
    : EMPTY_MODEL
)

function resolveLabel(label: MetaActionLabel): string {
  return 'key' in label ? t(label.key) : label.text
}

interface PanelRow {
  row: MetaActionRow
  label: string
  subtitle?: string
  shortcuts: string[]
  index: number
  domId: string
}

interface PanelSection {
  key: string
  title: string | null
  titleId: string
  rows: PanelRow[]
}

const sections = computed<PanelSection[]>(() => {
  const resolved = model.value.rows.map((row) => ({ row, label: resolveLabel(row.label) }))
  const labelCounts = new Map<string, number>()
  for (const entry of resolved) {
    labelCounts.set(entry.label, (labelCounts.get(entry.label) ?? 0) + 1)
  }

  const query = normalizeMetaPanelQuery(searchQuery.value)
  let index = 0
  const result: PanelSection[] = []
  for (const section of model.value.sections) {
    const rows: PanelRow[] = []
    for (const entry of resolved) {
      if (entry.row.section !== section.key) continue
      const subtitle = (labelCounts.get(entry.label) ?? 0) > 1 ? entry.row.subtitle : undefined
      if (!matchesMetaPanelQuery(query, entry.label, [subtitle ?? entry.row.subtitle])) continue
      rows.push({
        row: entry.row,
        label: entry.label,
        subtitle,
        shortcuts: metaActionShortcutLabels(entry.row, isMac),
        index,
        domId: `${LIST_ID}-option-${index}`
      })
      index += 1
    }
    if (rows.length === 0) continue
    result.push({
      key: section.key,
      title: section.title ? resolveLabel(section.title) : null,
      titleId: `${LIST_ID}-section-${result.length}`,
      rows
    })
  }
  return result
})

const flatRows = computed(() => sections.value.flatMap((section) => section.rows))
const activeRow = computed(() => flatRows.value[activeIndex.value] ?? null)
const activeRowHighlighted = computed(
  () => activeRow.value !== null && !activeRow.value.row.disabled
)

const itemTitle = computed(() => item.value?.render?.basic?.title?.trim() ?? '')
const headerTitle = computed(
  () =>
    itemTitle.value || t(page.value === 'actions' ? 'corebox.actions.title' : 'flow.selectTarget')
)
const headerIcon = computed(() => normalizeCoreBoxIcon(item.value?.render?.basic?.icon))
const toggleKeyLabel = shortcutChordLabel({ code: 'KeyK' }, isMac)
const overlayStyle = computed(() => resolveMetaPanelCssVars(props.request?.anchor))
const actionsPanelHeight = computed(() => estimateMetaActionPanelHeight(model.value))

const currentPageHeight = computed(() => {
  if (page.value === 'flow-confirm') {
    return pendingActionConfirm.value ? 188 : flow.confirmPanelHeight
  }
  if (page.value === 'flow') {
    return flow.loading
      ? Math.max(flow.listPanelHeight, flowEntryHeight.value)
      : flow.listPanelHeight
  }
  return actionsPanelHeight.value
})

function firstSelectableIndex(): number {
  const found = flatRows.value.find((entry) => !entry.row.disabled)
  return found ? found.index : 0
}

function scrollActiveIntoView(): void {
  actionsListRef.value?.scrollActiveIntoView()
}

function step(delta: number): void {
  const selectable = flatRows.value.filter((entry) => !entry.row.disabled)
  if (selectable.length === 0) return
  const position = selectable.findIndex((entry) => entry.index === activeIndex.value)
  const next =
    position < 0
      ? selectable[delta > 0 ? 0 : selectable.length - 1]!
      : selectable[(position + delta + selectable.length) % selectable.length]!
  activeIndex.value = next.index
  void nextTick(scrollActiveIntoView)
}

function hoverRow(index: number): void {
  const entry = flatRows.value[index]
  if (entry && !entry.row.disabled && index !== activeIndex.value) {
    actionsListRef.value?.glideNext()
    activeIndex.value = index
  }
}

function hoverFlowRow(index: number): void {
  if (flow.hover(index)) flowListRef.value?.glideNext()
}

function focusCurrentPage(): void {
  if (page.value === 'flow-confirm') confirmRef.value?.focusPrimary()
  else if (page.value === 'flow') flowFilterRef.value?.focus()
  else actionsFilterRef.value?.focus()
}

function revealReturnedRow(): void {
  if (page.value === 'flow') flowListRef.value?.scrollActiveIntoView()
  else if (page.value === 'actions') actionsListRef.value?.scrollActiveIntoView()
}

function pushPage(next: MetaPanelPage): void {
  direction.value = 'forward'
  pageStack.value = [...pageStack.value, next]
  void nextTick(focusCurrentPage)
}

function popPage(): void {
  if (pageStack.value.length <= 1) {
    handleClose()
    return
  }
  const leaving = page.value
  direction.value = 'back'
  pageStack.value = pageStack.value.slice(0, -1)
  if (leaving === 'flow-confirm') pendingActionConfirm.value = null
  if (leaving === 'flow') flow.cancel()
  void nextTick(() => {
    focusCurrentPage()
    revealReturnedRow()
  })
}

function enterFlowPage(): void {
  const current = item.value
  if (!current || page.value !== 'actions') return
  flowEntryHeight.value = actionsPanelHeight.value
  composing.value = false
  flow.open(current)
  pushPage('flow')
}

let reportedPage = ''

function reportKey(report: MetaPageChangeRequest): string {
  return `${report.page}|${report.canGoBack}|${report.desiredPanelHeight ?? ''}`
}

const pageReport = computed<MetaPageChangeRequest>(() => ({
  page: page.value,
  canGoBack: canGoBack.value,
  desiredPanelHeight: currentPageHeight.value
}))

watch(
  pageReport,
  (report) => {
    if (!props.visible) return
    const key = reportKey(report)
    if (key === reportedPage) return
    reportedPage = key
    emit('page-change', report)
  },
  { flush: 'post' }
)

function resetPages(): void {
  pageStack.value = ['actions']
  direction.value = 'forward'
  flowEntryHeight.value = 0
  openWithRequestVersion += 1
  openWithActions.value = []
  pendingActionConfirm.value = null
  flow.reset()
}

function initFromRequest(data: MetaShowRequest): void {
  executingActionId.value = null
  closeRequested = false
  searchQuery.value = ''
  composing.value = false
  resetPages()
  if (data.page === 'flow') {
    pageStack.value = ['flow']
    flowEntryHeight.value = data.desiredPanelHeight ?? 0
    flow.open(data.item, data.flowTargets)
  } else {
    if (model.value.rows.some((row) => row.id === COREBOX_FLOW_TRANSFER_ACTION_ID)) {
      flow.prefetch(data.item)
    }
    const filePath = data.item?.kind === 'file' ? data.item.meta?.file?.path : undefined
    const lowerPath = filePath?.toLowerCase() ?? ''
    if (
      filePath &&
      !data.item?.meta?.file?.isDir &&
      !lowerPath.endsWith('.app') &&
      !lowerPath.endsWith('.bundle')
    ) {
      const version = ++openWithRequestVersion
      void transport
        .send(AppEvents.fileIndex.defaultApplication, { path: filePath })
        .then((res) => {
          if (version !== openWithRequestVersion || !props.visible || props.request !== data) return
          const candidates: ResolvedApplication[] = Array.isArray(res?.candidates)
            ? res.candidates
            : res?.application
              ? [res.application]
              : []
          if (!res?.success || candidates.length === 0) return
          openWithActions.value = candidates.map((candidate) => {
            const translated = t('fileInfo.openWith', { app: candidate.displayName })
            const title = translated.includes(candidate.displayName)
              ? translated
              : `${translated}: ${candidate.displayName}`
            return {
              id: `open-with:${candidate.identifier}`,
              render: {
                basic: {
                  title,
                  subtitle:
                    candidate.identifier !== candidate.displayName
                      ? candidate.identifier
                      : undefined,
                  ...(candidate.icon
                    ? { icon: { type: 'url' as const, value: candidate.icon, colorful: true } }
                    : {})
                }
              },
              handler: 'item',
              priority: 45
            }
          })
        })
        .catch(() => {})
    }
  }
  activeIndex.value = firstSelectableIndex()
  reportedPage = reportKey(pageReport.value)
  void nextTick(focusCurrentPage)
}

watch(
  () => [props.visible, props.request] as const,
  ([nextVisible, nextRequest]) => {
    if (nextVisible && nextRequest) {
      initFromRequest(nextRequest)
    } else if (!nextVisible) {
      searchQuery.value = ''
      activeIndex.value = 0
      executingActionId.value = null
      composing.value = false
      resetPages()
    }
  },
  { immediate: true }
)

watch(
  () => normalizeMetaPanelQuery(searchQuery.value),
  () => {
    activeIndex.value = firstSelectableIndex()
    void nextTick(scrollActiveIntoView)
  }
)

watch(
  () => normalizeMetaPanelQuery(flow.query),
  () => {
    void nextTick(() => flowListRef.value?.scrollActiveIntoView())
  }
)

function isPanelToggle(event: KeyboardEvent): boolean {
  return (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    (event.code === 'KeyK' || event.key === 'k' || event.key === 'K')
  )
}

function stop(event: KeyboardEvent): void {
  event.preventDefault()
  event.stopPropagation()
  event.stopImmediatePropagation?.()
}

function isPageComposing(): boolean {
  if (page.value === 'actions') return composing.value
  if (page.value === 'flow') return flow.composing
  return false
}

function handleKeyDown(event: KeyboardEvent): void {
  if (!props.visible) return
  if (isImeComposing(event) || isPageComposing()) {
    event.stopPropagation()
    return
  }

  if (event.key === 'Escape') {
    stop(event)
    handleEscape()
    return
  }

  if (isPanelToggle(event)) {
    stop(event)
    if (!event.repeat) handleClose()
    return
  }

  if (page.value === 'flow') {
    handleFlowKey(event)
    return
  }
  if (page.value === 'flow-confirm') {
    handleConfirmKey(event)
    return
  }
  handleActionsKey(event)
}

function handleEscape(): void {
  if (page.value === 'flow-confirm') {
    if (flow.consentLoading) handleClose()
    else denyConsent()
    return
  }
  popPage()
}

function handleActionsKey(event: KeyboardEvent): void {
  const bare = !event.metaKey && !event.ctrlKey && !event.altKey
  if (bare && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    stop(event)
    step(event.key === 'ArrowDown' ? 1 : -1)
    return
  }

  if (bare && !event.shiftKey && event.key === 'Enter') {
    stop(event)
    if (!event.repeat && activeRow.value) handleActionExecute(activeRow.value.row)
    return
  }

  const row = resolveMetaActionShortcut(model.value, event, { isMac, scope: 'panel' })
  if (!row) {
    // Prevent underlying CoreBox list shortcuts while drawer is open, while still
    // letting typing reach the filter input.
    if (event.metaKey || event.ctrlKey || event.altKey) {
      event.stopPropagation()
    }
    return
  }
  stop(event)
  if (!event.repeat) handleActionExecute(row)
}

function handleFlowKey(event: KeyboardEvent): void {
  if (event.key === 'Tab') {
    stop(event)
    return
  }

  const bare = !event.metaKey && !event.ctrlKey && !event.altKey
  if (bare && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    stop(event)
    if (flow.step(event.key === 'ArrowDown' ? 1 : -1)) {
      void nextTick(() => flowListRef.value?.scrollActiveIntoView())
    }
    return
  }

  if (bare && !event.shiftKey && event.key === 'Enter') {
    stop(event)
    if (!event.repeat && flow.activeRow) void selectFlowRow(flow.activeRow)
  }
}

function keepFocusOnConfirmButtons(event: KeyboardEvent): void {
  const buttons = (confirmRef.value?.buttons() ?? []).filter((button) => !button.disabled)
  const position = buttons.findIndex((button) => button === document.activeElement)
  const next = position + (event.shiftKey ? -1 : 1)
  if (position >= 0 && next >= 0 && next < buttons.length) return
  event.preventDefault()
  const wrapped = event.shiftKey ? buttons.at(-1) : buttons[0]
  wrapped?.focus()
}

function handleConfirmKey(event: KeyboardEvent): void {
  if (event.key === 'Tab') {
    event.stopPropagation()
    keepFocusOnConfirmButtons(event)
    return
  }

  const bare = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
  if (bare && event.key === 'Enter') {
    stop(event)
    if (event.repeat) return
    const focused = confirmRef.value?.buttons().find((button) => button === document.activeElement)
    if (focused) focused.click()
    else if (pendingActionConfirm.value) confirmPendingAction()
    else void grantConsent(flow.primaryMode)
  }
}

function handleBack(): void {
  if (!canGoBack.value) return
  handleEscape()
}

async function selectFlowRow(row: MetaFlowTargetRow): Promise<void> {
  const outcome = await flow.select(row)
  if (!outcome || closeRequested) return
  if (outcome.kind === 'dispatch') executeFlowTransfer(outcome.selection)
  else pushPage('flow-confirm')
}

async function grantConsent(mode: 'once' | 'always'): Promise<void> {
  const selection = await flow.grant(mode)
  if (selection && !closeRequested) executeFlowTransfer(selection)
}

function denyConsent(): void {
  flow.deny()
  popPage()
}

function dispatchActionExecute(row: MetaActionRow): void {
  const current = item.value
  if (!current) return
  executingActionId.value = row.id
  emit('execute', {
    actionId: row.id,
    origin: row.origin,
    item: current
  })
  searchQuery.value = ''
  activeIndex.value = 0
  executingActionId.value = null
}

function confirmPendingAction(): void {
  const row = pendingActionConfirm.value
  if (!row || closeRequested) return
  pendingActionConfirm.value = null
  dispatchActionExecute(row)
}

function cancelPendingAction(): void {
  pendingActionConfirm.value = null
  popPage()
}

function handleActionExecute(row: MetaActionRow): void {
  if (executingActionId.value || row.disabled) return
  if (row.id === COREBOX_FLOW_TRANSFER_ACTION_ID) {
    enterFlowPage()
    return
  }
  if (row.confirm) {
    pendingActionConfirm.value = row
    composing.value = false
    pushPage('flow-confirm')
    return
  }
  dispatchActionExecute(row)
}

function executeFlowTransfer(selection: MetaFlowSelection): void {
  const current = item.value
  if (!current) return
  emit('execute', {
    actionId: COREBOX_FLOW_TRANSFER_ACTION_ID,
    origin: 'builtin',
    item: current,
    flow: selection
  })
}

function handleClose(): void {
  closeRequested = true
  emit('close')
}

function endLeave(_el: Element, done: () => void): void {
  done()
}

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeyDown, true)
})
</script>

<template>
  <Transition name="meta-panel" @leave="endLeave">
    <div
      v-if="visible && request"
      class="CoreBoxMetaDrawer"
      :style="overlayStyle"
      @click.self="handleClose"
    >
      <MetaPanel
        :title="headerTitle"
        :icon="headerIcon"
        :should-animate="shouldAnimate"
        :page="page"
        :direction="direction"
        :can-go-back="canGoBack"
        @back="handleBack"
      >
        <template v-if="page !== 'actions' && itemTitle" #header-meta>
          {{ pendingActionConfirm ? t('corebox.actions.confirmAction') : t('flow.selectTarget') }}
        </template>

        <div v-if="page === 'actions'" key="actions" class="MetaPanel-Page">
          <MetaPanelList
            ref="actionsListRef"
            :list-id="LIST_ID"
            :list-label="t('corebox.actions.title')"
            :active-index="activeIndex"
            :highlight="activeRowHighlighted"
            :layout-key="sections"
            :should-animate="shouldAnimate"
          >
            <div
              v-for="section in sections"
              :key="section.key"
              class="MetaPanel-Section"
              role="group"
              :aria-labelledby="section.title ? section.titleId : undefined"
            >
              <div v-if="section.title" :id="section.titleId" class="MetaPanel-SectionTitle">
                {{ section.title }}
              </div>
              <MetaActionItem
                v-for="entry in section.rows"
                :id="entry.domId"
                :key="entry.row.id"
                :data-meta-row-index="entry.index"
                :label="entry.label"
                :subtitle="entry.subtitle"
                :glyph="'glyph' in entry.row.icon ? entry.row.icon.glyph : undefined"
                :icon="'icon' in entry.row.icon ? entry.row.icon.icon : undefined"
                :shortcuts="entry.shortcuts"
                :active="entry.index === activeIndex"
                :disabled="entry.row.disabled"
                :danger="entry.row.danger"
                @run="handleActionExecute(entry.row)"
                @hover="hoverRow(entry.index)"
              />
            </div>
            <p v-if="flatRows.length === 0" class="MetaPanel-Empty">
              {{ t('corebox.actions.empty') }}
            </p>
          </MetaPanelList>
          <MetaPanelFilter
            ref="actionsFilterRef"
            v-model:query="searchQuery"
            :list-id="LIST_ID"
            :placeholder="t('corebox.meta.searchPlaceholder')"
            :active-descendant="activeRow?.domId"
            @composition="composing = $event"
          >
            <template #key>
              <TxKbd class="MetaPanel-FilterKey">{{ toggleKeyLabel }}</TxKbd>
            </template>
          </MetaPanelFilter>
        </div>

        <div v-else-if="page === 'flow'" key="flow" class="MetaPanel-Page">
          <MetaPanelList
            ref="flowListRef"
            :list-id="META_FLOW_LIST_ID"
            :list-label="t('flow.selectTarget')"
            :active-index="flow.activeIndex"
            :highlight="flow.activeRowHighlighted"
            :layout-key="flow.sections"
            :should-animate="shouldAnimate"
          >
            <div
              v-for="section in flow.sections"
              :key="section.key"
              class="MetaPanel-Section"
              role="group"
              :aria-labelledby="section.titleId"
            >
              <div :id="section.titleId" class="MetaPanel-SectionTitle">
                {{ section.title }}
              </div>
              <MetaActionItem
                v-for="row in section.rows"
                :id="row.domId"
                :key="row.target.fullId"
                class="FlowTargetItem"
                :data-meta-row-index="row.index"
                :label="row.target.name"
                :subtitle="row.subtitle"
                :icon="row.icon"
                :shortcuts="[]"
                :active="row.index === flow.activeIndex"
                :disabled="row.target.isEnabled === false"
                @run="selectFlowRow(row)"
                @hover="hoverFlowRow(row.index)"
              >
                <template v-if="row.target.requireConfirm" #trailing>
                  <i
                    class="FlowTargetItem-Confirm i-ri-shield-check-line"
                    role="img"
                    :aria-label="t('flow.requiresConfirmation')"
                    :title="t('flow.requiresConfirmation')"
                  />
                </template>
              </MetaActionItem>
            </div>
            <p
              v-if="flow.loading || (flow.showLoading && flow.flatRows.length === 0)"
              class="MetaPanel-Empty MetaOverlay-FlowStatus"
            >
              <template v-if="flow.showLoading">
                <TxSpinner :size="12" :label="t('common.loading')" />
                <span aria-hidden="true">{{ t('common.loading') }}</span>
              </template>
            </p>
            <p v-else-if="flow.flatRows.length === 0" class="MetaPanel-Empty">
              {{ t('flow.noTargets') }}
            </p>
          </MetaPanelList>
          <MetaPanelFilter
            ref="flowFilterRef"
            v-model:query="flow.query"
            :list-id="META_FLOW_LIST_ID"
            :placeholder="t('flow.searchTargets')"
            :active-descendant="flow.activeRow?.domId"
            @composition="flow.composing = $event"
          >
            <template #key>
              <TxKbd class="MetaPanel-FilterKey">Esc</TxKbd>
            </template>
          </MetaPanelFilter>
        </div>

        <div v-else key="flow-confirm" class="MetaPanel-Page">
          <MetaFlowConfirm
            v-if="pendingActionConfirm?.confirm"
            ref="confirmRef"
            :title="pendingActionConfirm.confirm.title"
            :description="pendingActionConfirm.confirm.message || ''"
            :deny-label="t('common.cancel')"
            once-label=""
            :show-once="false"
            :primary-label="pendingActionConfirm.confirm.confirmLabel || t('common.confirm')"
            :loading="false"
            :danger="
              pendingActionConfirm.confirm.destructive === true ||
              pendingActionConfirm.confirm.danger === true ||
              pendingActionConfirm.danger
            "
            @deny="cancelPendingAction"
            @once="confirmPendingAction"
            @primary="confirmPendingAction"
          />
          <MetaFlowConfirm
            v-else
            ref="confirmRef"
            :title="flow.confirmTitle"
            :description="flow.confirmDescription"
            :deny-label="t('flow.consentDeny')"
            :once-label="flow.onceLabel"
            :show-once="flow.showAlwaysAction"
            :primary-label="flow.primaryLabel"
            :loading="flow.consentLoading"
            @deny="denyConsent"
            @once="grantConsent('once')"
            @primary="grantConsent(flow.primaryMode)"
          />
        </div>
      </MetaPanel>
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

.FlowTargetItem-Confirm {
  display: inline-block;
  width: 14px;
  height: 14px;
  font-size: 14px;
  color: var(--tx-text-color-secondary);
}

.MetaOverlay-FlowStatus {
  gap: 8px;
}

.meta-panel-enter-active {
  transition: opacity 0.12s ease-out;
}

.meta-panel-enter-active .MetaPanel {
  transition:
    opacity 0.12s ease-out,
    transform 0.12s ease-out;
}

.meta-panel-enter-from {
  opacity: 0;
}

.meta-panel-enter-from .MetaPanel {
  opacity: 0;
  transform: translateY(4px) scale(0.98);
}

@media (prefers-reduced-motion: reduce) {
  .meta-panel-enter-active .MetaPanel {
    transition: opacity 0.12s ease-out;
  }

  .meta-panel-enter-from .MetaPanel {
    transform: none;
  }
}
</style>
