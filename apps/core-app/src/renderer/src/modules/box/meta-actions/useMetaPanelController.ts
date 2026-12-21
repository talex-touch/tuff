import type { ITuffIcon, TuffItem } from '@talex-touch/utils'
import type { useTuffTransport } from '@talex-touch/utils/transport'
import type { ResolvedApplication } from '@talex-touch/utils/transport/events/types'
import type {
  MetaAction,
  MetaFlowSelection,
  MetaPageChangeRequest,
  MetaPanelPage,
  MetaShowRequest
} from '@talex-touch/utils/transport/events/types/meta-overlay'
import type { ComputedRef, Ref } from 'vue'
import { AppEvents } from '@talex-touch/utils/transport/events'
import { computed, nextTick, reactive, ref, shallowRef, watch } from 'vue'
import { normalizeCoreBoxIcon } from '~/components/render/icon-color-mode'
import type { getCurrentRendererPlatformState } from '~/modules/platform/renderer-platform'
import { shortcutChordLabel } from '~/modules/shortcuts/shortcut-chord'
import { COREBOX_FLOW_TRANSFER_ACTION_ID } from '../../../../../shared/events/corebox-scenes'
import { resolveMetaPanelCssVars } from '../../../../../shared/meta-overlay-geometry'
import {
  buildMetaActionModel,
  estimateMetaActionPanelHeight,
  isImeComposing,
  metaActionShortcutLabels,
  resolveMetaActionShortcut,
  type MetaActionLabel,
  type MetaActionModel,
  type MetaActionRow
} from './meta-action-model'
import { useMetaFlowPage, type MetaFlowTargetRow } from './meta-flow-page'
import { matchesMetaPanelQuery, normalizeMetaPanelQuery } from './meta-panel-filter'

/**
 * Shared state, page stack navigation, Open-With lookup, Flow integration, and keyboard/filter
 * controller for both ⌘K action panel hosts:
 * - `views/box/CoreBoxMetaDrawer.vue` (inline Vue drawer in normal search & launcher widget modes)
 * - `views/meta/MetaOverlay.vue` (`WebContentsView` overlay above attached plugin UI views)
 */

export interface MetaPanelRow {
  row: MetaActionRow
  label: string
  subtitle?: string
  shortcuts: string[]
  /** Position in the flattened, filtered list: the keyboard index. */
  index: number
  domId: string
}

export interface MetaPanelSection<TRow extends MetaPanelRow = MetaPanelRow> {
  key: string
  title: string | null
  titleId: string
  rows: TRow[]
}

export interface MetaPanelListHandle {
  scrollActiveIntoView: () => void
  glideNext: () => void
}

export interface MetaPanelFilterHandle {
  focus: () => void
}

export interface MetaFlowConfirmHandle {
  focusPrimary: () => void
  buttons: () => HTMLButtonElement[]
}

export interface MetaPanelCustomMode<TRow extends MetaPanelRow = MetaPanelRow> {
  active: ComputedRef<boolean>
  buildSections: (normalizedQuery: string) => MetaPanelSection<TRow>[]
  panelHeight: ComputedRef<number>
  title: ComputedRef<string>
  icon: ComputedRef<ITuffIcon | undefined>
  anchor: ComputedRef<MetaShowRequest['anchor'] | undefined>
  onKeyDown?: (
    event: KeyboardEvent,
    context: {
      flatRows: readonly TRow[]
      executeEntry: (entry: TRow) => void
      stop: (event: KeyboardEvent) => void
    }
  ) => void
  onExecuteEntry?: (entry: TRow) => boolean
}

export interface UseMetaPanelControllerOptions<TRow extends MetaPanelRow = MetaPanelRow> {
  listId: string
  transport: ReturnType<typeof useTuffTransport>
  t: (key: string, params?: Record<string, unknown>) => string
  platform: ReturnType<typeof getCurrentRendererPlatformState>['platform']
  isMac: boolean
  visible: Ref<boolean>
  request: Ref<MetaShowRequest | null>
  /**
   * When `true` (inline inside CoreBox DOM), stop propagation / immediate propagation so the
   * underlying CoreBox keyboard listener never handles events while the drawer is open.
   */
  isolateHostKeyboard?: boolean
  customMode?: MetaPanelCustomMode<TRow>
  onPageChange: (report: MetaPageChangeRequest) => void
  onClose: () => void
  onExecuteAction: (payload: { row: MetaActionRow; item: TuffItem | null }) => void
  onExecuteFlowTransfer: (payload: { selection: MetaFlowSelection; item: TuffItem | null }) => void
}

const EMPTY_MODEL: MetaActionModel = { sections: [], rows: [] }
const ACTION_CONFIRM_PANEL_HEIGHT = 188

export function isMetaPanelToggleKey(event: KeyboardEvent): boolean {
  return (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    (event.code === 'KeyK' || event.key === 'k' || event.key === 'K')
  )
}

export function useMetaPanelController<TRow extends MetaPanelRow = MetaPanelRow>(
  options: UseMetaPanelControllerOptions<TRow>
) {
  const {
    listId,
    transport,
    t,
    platform,
    isMac,
    visible,
    request,
    isolateHostKeyboard = false,
    customMode,
    onPageChange,
    onClose,
    onExecuteAction,
    onExecuteFlowTransfer
  } = options

  const searchQuery = ref('')
  const activeIndex = ref(0)
  const composing = ref(false)
  const openWithActions = shallowRef<MetaAction[]>([])
  const pendingActionConfirm = shallowRef<MetaActionRow | null>(null)
  const executingActionId = ref<string | null>(null)
  let openWithRequestVersion = 0
  // Set once the host asks to close the card, until the next open: a consent reply landing in
  // between belongs to a card the user already dismissed.
  let closeRequested = false

  /** The card's pages, the one on screen last. Every open starts over with one. */
  const pageStack = ref<MetaPanelPage[]>(['actions'])
  const page = computed(() => pageStack.value.at(-1) ?? 'actions')
  const canGoBack = computed(() => pageStack.value.length > 1)
  /** Which way the last page switch went, for the push transition. */
  const direction = ref<'forward' | 'back'>('forward')

  const flow = reactive(useMetaFlowPage({ transport, t }))
  // What the Flow page was opened from asked of the window: while its targets load, the page asks
  // for no less (`currentPageHeight`), so the card does not shrink only to grow again.
  const flowEntryHeight = ref(0)

  const actionsListRef = ref<MetaPanelListHandle | null>(null)
  const actionsFilterRef = ref<MetaPanelFilterHandle | null>(null)
  const flowListRef = ref<MetaPanelListHandle | null>(null)
  const flowFilterRef = ref<MetaPanelFilterHandle | null>(null)
  const confirmRef = ref<MetaFlowConfirmHandle | null>(null)

  const isCustomMode = computed(() => Boolean(customMode?.active.value))
  const item = computed<TuffItem | null>(() => request.value?.item ?? null)

  const model = computed<MetaActionModel>(() =>
    request.value && !isCustomMode.value
      ? buildMetaActionModel(
          openWithActions.value.length > 0
            ? {
                ...request.value,
                itemActions: [...(request.value.itemActions ?? []), ...openWithActions.value]
              }
            : request.value,
          { platform }
        )
      : EMPTY_MODEL
  )

  function resolveLabel(label: MetaActionLabel): string {
    return 'key' in label ? t(label.key) : label.text
  }

  const sections = computed<MetaPanelSection<TRow>[]>(() => {
    const query = normalizeMetaPanelQuery(searchQuery.value)
    if (customMode && customMode.active.value) {
      return customMode.buildSections(query)
    }

    const resolved = model.value.rows.map((row) => ({ row, label: resolveLabel(row.label) }))
    // A subtitle is noise unless two rows would otherwise read the same.
    const labelCounts = new Map<string, number>()
    for (const entry of resolved) {
      labelCounts.set(entry.label, (labelCounts.get(entry.label) ?? 0) + 1)
    }

    let index = 0
    const result: MetaPanelSection<TRow>[] = []
    for (const section of model.value.sections) {
      const rows: TRow[] = []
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
          domId: `${listId}-option-${index}`
        } as TRow)
        index += 1
      }
      if (rows.length === 0) continue
      result.push({
        key: section.key,
        title: section.title ? resolveLabel(section.title) : null,
        titleId: `${listId}-section-${result.length}`,
        rows
      })
    }
    return result
  })

  const flatRows = computed<TRow[]>(() => sections.value.flatMap((section) => section.rows))
  const activeRow = computed<TRow | null>(() => flatRows.value[activeIndex.value] ?? null)
  const activeRowHighlighted = computed(
    () => activeRow.value !== null && !activeRow.value.row.disabled
  )

  const itemTitle = computed(
    () =>
      (isCustomMode.value ? customMode?.title.value : undefined) ||
      item.value?.render?.basic?.title?.trim() ||
      ''
  )
  // The item names the card on every page; without a title, the page does.
  const headerTitle = computed(
    () =>
      itemTitle.value || t(page.value === 'actions' ? 'corebox.actions.title' : 'flow.selectTarget')
  )
  const headerIcon = computed(() =>
    normalizeCoreBoxIcon(
      (isCustomMode.value ? customMode?.icon.value : undefined) ?? item.value?.render?.basic?.icon
    )
  )
  const toggleKeyLabel = shortcutChordLabel({ code: 'KeyK' }, isMac)

  /** Geometry the panel's CSS reads; the same numbers main grows the window with. */
  const overlayStyle = computed(() =>
    resolveMetaPanelCssVars(
      (isCustomMode.value ? customMode?.anchor.value : undefined) ?? request.value?.anchor
    )
  )

  /** The action list's height, from every row: typing in the filter does not resize the window. */
  const actionsPanelHeight = computed(() =>
    isCustomMode.value && customMode
      ? customMode.panelHeight.value
      : estimateMetaActionPanelHeight(model.value)
  )

  /** The height the page on screen asks main for, as `desiredPanelHeight` is measured. */
  const currentPageHeight = computed(() => {
    if (page.value === 'flow-confirm') {
      return pendingActionConfirm.value ? ACTION_CONFIRM_PANEL_HEIGHT : flow.confirmPanelHeight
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

  /** Pointer hover follows real movement only: a panel appearing under a resting cursor keeps ↵. */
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

  /** Gives the page on screen focus: its filter, or the confirmation's primary button. */
  function focusCurrentPage(): void {
    if (page.value === 'flow-confirm') confirmRef.value?.focusPrimary()
    else if (page.value === 'flow') flowFilterRef.value?.focus()
    else actionsFilterRef.value?.focus()
  }

  /**
   * Brings the active row of a page the card went back to into view: the page is drawn anew, its
   * list at the top, and the row the user left from may sit below the fold.
   */
  function revealReturnedRow(): void {
    if (page.value === 'flow') flowListRef.value?.scrollActiveIntoView()
    else if (page.value === 'actions') actionsListRef.value?.scrollActiveIntoView()
  }

  /**
   * Puts a page on top of the card. Focus moves at once, not after the push: the new page's filter
   * takes typing while it is still sliding in.
   */
  function pushPage(next: MetaPanelPage): void {
    direction.value = 'forward'
    pageStack.value = [...pageStack.value, next]
    void nextTick(focusCurrentPage)
  }

  /** Goes back a page; from the page the card opened on, there is none, and it closes. */
  function popPage(): void {
    if (pageStack.value.length <= 1) {
      handleClose()
      return
    }
    const leaving = page.value
    direction.value = 'back'
    pageStack.value = pageStack.value.slice(0, -1)
    // A consent check or a load still running belongs to the page that is going.
    if (leaving === 'flow-confirm') pendingActionConfirm.value = null
    if (leaving === 'flow') flow.cancel()
    void nextTick(() => {
      focusCurrentPage()
      revealReturnedRow()
    })
  }

  /** The 流转 row: the Flow targets push in over the action list, in the same card. */
  function enterFlowPage(): void {
    const current = item.value
    if (!current || page.value !== 'actions') return
    flowEntryHeight.value = actionsPanelHeight.value
    // The action filter goes with its page; a composition it had open ended with it.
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
      if (!visible.value) return
      const key = reportKey(report)
      if (key === reportedPage) return
      reportedPage = key
      onPageChange(report)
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

  function loadOpenWithActions(data: MetaShowRequest): void {
    const filePath = data.item?.kind === 'file' ? data.item.meta?.file?.path : undefined
    const lowerPath = filePath?.toLowerCase() ?? ''
    if (
      !filePath ||
      data.item?.meta?.file?.isDir ||
      lowerPath.endsWith('.app') ||
      lowerPath.endsWith('.bundle')
    ) {
      return
    }

    const version = ++openWithRequestVersion
    void transport
      .send(AppEvents.fileIndex.defaultApplication, { path: filePath })
      .then((res) => {
        if (version !== openWithRequestVersion || !visible.value || request.value !== data) return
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
                  candidate.identifier !== candidate.displayName ? candidate.identifier : undefined,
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

  function openRequest(data: MetaShowRequest): void {
    executingActionId.value = null
    closeRequested = false
    searchQuery.value = ''
    composing.value = false
    resetPages()
    if (data.page === 'flow') {
      // Straight on the Flow targets (⌘⇧D), with nothing to go back to.
      pageStack.value = ['flow']
      flowEntryHeight.value = data.desiredPanelHeight ?? 0
      flow.open(data.item, data.flowTargets)
    } else {
      if (model.value.rows.some((row) => row.id === COREBOX_FLOW_TRANSFER_ACTION_ID)) {
        // The 流转 row is there: have its targets ready by the time it is picked.
        flow.prefetch(data.item)
      }
      loadOpenWithActions(data)
    }
    activeIndex.value = firstSelectableIndex()
    reportedPage = reportKey(pageReport.value)
    void nextTick(focusCurrentPage)
  }

  function openCustomMode(): void {
    executingActionId.value = null
    closeRequested = false
    searchQuery.value = ''
    composing.value = false
    resetPages()
    activeIndex.value = firstSelectableIndex()
    reportedPage = reportKey(pageReport.value)
    onPageChange(pageReport.value)
    void nextTick(focusCurrentPage)
  }

  function resetOnHide(): void {
    searchQuery.value = ''
    activeIndex.value = 0
    executingActionId.value = null
    composing.value = false
    resetPages()
  }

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

  function stop(event: KeyboardEvent): void {
    event.preventDefault()
    event.stopPropagation()
    if (isolateHostKeyboard) {
      event.stopImmediatePropagation?.()
    }
  }

  /** The filter of the page on screen is composing; the confirmation has none. */
  function isPageComposing(): boolean {
    if (page.value === 'actions') return composing.value
    if (page.value === 'flow') return flow.composing
    return false
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (!visible.value) return
    // The IME owns arrows, Enter and Esc while it composes: they pick candidates, not actions.
    if (isImeComposing(event) || isPageComposing()) {
      if (isolateHostKeyboard) event.stopPropagation()
      return
    }

    if (event.key === 'Escape') {
      stop(event)
      handleEscape()
      return
    }

    // ⌘K closes the panel it opened, from any page. Not on auto-repeat: a held ⌘K keeps repeating
    // into the panel once it has focus, and toggling on each repeat would flicker it open and shut.
    if (isMetaPanelToggleKey(event)) {
      stop(event)
      if (!event.repeat) handleClose()
      return
    }

    if (page.value === 'flow') handleFlowKey(event)
    else if (page.value === 'flow-confirm') handleConfirmKey(event)
    else handleActionsKey(event)
  }

  function handleEscape(): void {
    if (page.value === 'flow-confirm') {
      // Once the grant is under way there is nothing left to deny.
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
      // A fresh press only. An auto-repeat belongs to a press that already ran a row here, or began
      // before the panel had focus; CoreBox swallows the rest once main hands focus back to it.
      if (!event.repeat && activeRow.value) handleEntryExecute(activeRow.value)
      return
    }

    if (isCustomMode.value) {
      customMode?.onKeyDown?.(event, {
        flatRows: flatRows.value,
        executeEntry: handleEntryExecute,
        stop
      })
      return
    }

    const row = resolveMetaActionShortcut(model.value, event, { isMac, scope: 'panel' })
    if (!row) {
      if (isolateHostKeyboard && (event.metaKey || event.ctrlKey || event.altKey)) {
        event.stopPropagation()
      }
      return
    }
    stop(event)
    if (!event.repeat) handleActionExecute(row)
  }

  /**
   * The Flow targets. No action chords here: ⌘⇧D, the 流转 row's own key, does nothing on the page
   * it opens.
   */
  function handleFlowKey(event: KeyboardEvent): void {
    // The filter is the page's one focus stop; Tab would leave the card.
    if (event.key === 'Tab') {
      if (isolateHostKeyboard) stop(event)
      else event.preventDefault()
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
      // A fresh press only. The Enter that picked 流转 can still be held down when this page opens,
      // and its auto-repeat must not pick the first target.
      if (!event.repeat && flow.activeRow) void selectFlowRow(flow.activeRow)
    }
  }

  /** Tab moves between the buttons natively; past either end it wraps instead of leaving the card. */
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
      if (isolateHostKeyboard) event.stopPropagation()
      keepFocusOnConfirmButtons(event)
      return
    }

    const bare = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    if (bare && event.key === 'Enter') {
      stop(event)
      // The press that picked the target may still be held: its repeats must not also confirm it.
      if (event.repeat) return
      // Run explicitly: the default is prevented, and a button that has focus is the one meant.
      const focused = confirmRef.value
        ?.buttons()
        .find((button) => button === document.activeElement)
      if (focused) focused.click()
      else if (pendingActionConfirm.value) confirmPendingAction()
      else void grantConsent(flow.primaryMode)
    }
  }

  function handleBack(): void {
    // The back button fades out once the card is on the page it opened on, and stays clickable while
    // it does: the second click of a double click would take Esc's next step there and close the card.
    if (!canGoBack.value) return
    handleEscape()
  }

  async function selectFlowRow(row: MetaFlowTargetRow): Promise<void> {
    const outcome = await flow.select(row)
    if (!outcome || closeRequested) return
    if (outcome.kind === 'dispatch') {
      onExecuteFlowTransfer({ selection: outcome.selection, item: item.value })
    } else {
      pushPage('flow-confirm')
    }
  }

  async function grantConsent(mode: 'once' | 'always'): Promise<void> {
    const selection = await flow.grant(mode)
    if (selection && !closeRequested) {
      onExecuteFlowTransfer({ selection, item: item.value })
    }
  }

  /** Back to the targets, with nothing granted and nothing sent. */
  function denyConsent(): void {
    flow.deny()
    popPage()
  }

  function dispatchActionExecute(row: MetaActionRow): void {
    executingActionId.value = row.id
    onExecuteAction({ row, item: item.value })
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

  function handleEntryExecute(entry: TRow): void {
    if (customMode?.onExecuteEntry) {
      if (executingActionId.value || entry.row.disabled) return
      executingActionId.value = entry.row.id
      const handled = customMode.onExecuteEntry(entry)
      if (handled) {
        searchQuery.value = ''
        activeIndex.value = 0
        executingActionId.value = null
        return
      }
      executingActionId.value = null
    }
    handleActionExecute(entry.row)
  }

  function handleActionExecute(row: MetaActionRow): void {
    if (executingActionId.value || row.disabled) return

    // 流转 is a page of this card, not an action: the targets push in, and a target picked there
    // sends the transfer (`onExecuteFlowTransfer`).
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

  function handleClose(): void {
    closeRequested = true
    onClose()
  }

  function endLeave(_el: Element, done: () => void): void {
    done()
  }

  function setActionsListRef(el: MetaPanelListHandle | null): void {
    actionsListRef.value = el
  }

  function setActionsFilterRef(el: MetaPanelFilterHandle | null): void {
    actionsFilterRef.value = el
  }

  function setFlowListRef(el: MetaPanelListHandle | null): void {
    flowListRef.value = el
  }

  function setFlowFilterRef(el: MetaPanelFilterHandle | null): void {
    flowFilterRef.value = el
  }

  function setConfirmRef(el: MetaFlowConfirmHandle | null): void {
    confirmRef.value = el
  }

  function setSearchQuery(value: string): void {
    searchQuery.value = value
  }

  function setComposing(value: boolean): void {
    composing.value = value
  }

  function setFlowQuery(value: string): void {
    flow.query = value
  }

  function setFlowComposing(value: boolean): void {
    flow.composing = value
  }

  return {
    listId,
    searchQuery,
    activeIndex,
    composing,
    pendingActionConfirm,
    page,
    canGoBack,
    direction,
    flow,
    sections,
    flatRows,
    activeRow,
    activeRowHighlighted,
    item,
    itemTitle,
    headerTitle,
    headerIcon,
    toggleKeyLabel,
    overlayStyle,
    actionsListRef,
    actionsFilterRef,
    flowListRef,
    flowFilterRef,
    confirmRef,
    setActionsListRef,
    setActionsFilterRef,
    setFlowListRef,
    setFlowFilterRef,
    setConfirmRef,
    setSearchQuery,
    setComposing,
    setFlowQuery,
    setFlowComposing,
    openRequest,
    openCustomMode,
    resetOnHide,
    focusCurrentPage,
    firstSelectableIndex,
    hoverRow,
    hoverFlowRow,
    handleBack,
    handleClose,
    handleKeyDown,
    handleEntryExecute,
    selectFlowRow,
    grantConsent,
    denyConsent,
    confirmPendingAction,
    cancelPendingAction,
    endLeave
  }
}

export type MetaPanelController<TRow extends MetaPanelRow = MetaPanelRow> = ReturnType<
  typeof useMetaPanelController<TRow>
>
