import type { IProviderActivate, TuffItem } from '@talex-touch/utils'
import type { Ref } from 'vue'
import type { CoreBoxWidgetKeyboardController } from '~/views/box/widgets/types'
import type { IBoxOptions } from '..'
import type { ForwardedKeyEvent } from '../transport/key-transport'
import type { CoreBoxMetaActionEventDetail } from '../../meta-actions/meta-action-model'
import { normalizeCoreBoxQuickSelectAction } from '@talex-touch/utils/common/storage/entity/app-settings'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { MetaOverlayEvents } from '@talex-touch/utils/transport/events/meta-overlay'
import { getCurrentInstance, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { BoxMode } from '..'
import {
  COREBOX_META_ACTION_EVENT,
  isImeComposing,
  resolveListActionShortcutId,
  warmMetaActionShortcutModel
} from './meta-action-shortcut-loader'
import { dispatchCoreBoxMetaShowRequest } from './meta-show-request-loader'
import { createCoreBoxKeyTransport } from '../transport/key-transport'
import { resolveVisibleBoxGridColumnCount } from '~/components/render/box-grid-layout'
import { getCurrentRendererPlatformState } from '~/modules/platform/renderer-platform'
import { getKeyboardGridNavSync, warmKeyboardGridNav } from './keyboard-grid-nav-loader'
import { publishWidgetHostKeyEvent } from '~/modules/plugin/widget-host-key-bridge'
import { appSetting } from '~/modules/storage/app-storage'
import { devLog } from '~/utils/dev-log'
import { createRendererLogger } from '~/utils/renderer-log'

function matchDefaultFlowShortcut(event: KeyboardEvent): 'detach' | 'transfer' | null {
  if (event.repeat || !(event.metaKey || event.ctrlKey) || event.altKey) return null
  if (event.key.toLowerCase() !== 'd') return null
  return event.shiftKey ? 'transfer' : 'detach'
}

type ScrollbarLike = {
  getScrollInfo: () => { clientHeight: number; scrollTop: number }
  scrollTo: (x: number, y: number) => void
}

type ItemRef = { $el?: HTMLElement } | HTMLElement | null

type ClipboardOptions = {
  last?: unknown
}

function resolveFallbackQuickActionsTitle(): string {
  try {
    if (getCurrentInstance()) {
      const translated = useI18n().t('corebox.actions.fallbackItemTitle')
      if (translated && translated !== 'corebox.actions.fallbackItemTitle') {
        return translated
      }
    }
  } catch {
    // No active component i18n composer; use neutral fallback label.
  }
  return 'Quick Actions'
}
const coreBoxKeyboardLog = createRendererLogger('CoreBoxKeyboard')

/**
 * The columns BoxGrid is actually showing: what fit at the tile minimum (it wraps the rest onto
 * another row), never more than the layout declared. Undefined until BoxGrid has measured.
 */
function resolveVisibleGridColumns(
  boxOptions: Pick<IBoxOptions, 'layout' | 'visibleGridColumns'>
): number {
  const declared = boxOptions.layout?.declarative?.columns || boxOptions.layout?.grid?.columns || 5
  const visible = boxOptions.visibleGridColumns
  return visible ? Math.max(1, Math.min(visible, declared)) : declared
}

/**
 * Keys that should always be forwarded to plugin UI view when in UI mode.
 * ArrowLeft/ArrowRight are NOT forwarded unless meta/ctrl is pressed,
 * as they are used for text cursor navigation in the input field.
 */
const FORWARD_KEYS = new Set(['Enter', 'ArrowUp', 'ArrowDown'])

/**
 * Keys that should be forwarded when Alt/Option key is pressed.
 * These are common text editing shortcuts:
 * - Option+Backspace: Delete word backward
 * - Option+Delete: Delete word forward
 * - Option+Left/Right: Move by word
 */
const ALT_FORWARD_KEYS = new Set(['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight'])

/**
 * Keys that should NOT be forwarded even in input-hidden mode.
 * These are system-level shortcuts handled by CoreBox itself.
 */
const SYSTEM_KEYS = new Set(['Escape'])
const BLOCKED_FUNCTION_KEY_PATTERN = /^F(?:[1-9]|1\d|2[0-4])$/

function isBlockedFunctionKey(event: KeyboardEvent): boolean {
  return BLOCKED_FUNCTION_KEY_PATTERN.test(event.key)
}

/**
 * Text editing shortcuts that should stay in CoreBox input when input is visible.
 */
const INPUT_EDIT_SHORTCUT_KEYS = new Set(['a', 'c', 'v', 'x', 'z', 'y'])

/**
 * Event name for triggering DivisionBox detach (Command+D)
 */
const COREBOX_DETACH_EVENT = 'corebox:detach-item'

const rendererPlatformState = getCurrentRendererPlatformState()
const isMac = rendererPlatformState.isMac

/**
 * Whether CoreBox is showing its footer. The ⌘K panel sits just above it when it is, and drops to
 * the window corner when it is not: plugin UI mode, no results, or an item that hides the footer.
 */
export function isCoreBoxFooterShown(): boolean {
  return Boolean(document.querySelector('.CoreBoxFooter-Sticky.display'))
}

export function resolveQuickActionsItem(
  results: TuffItem[],
  focus: number,
  activations: IProviderActivate[] | null
): TuffItem | null {
  const featureItem = activations?.find((activation) => activation?.id === 'plugin-features')?.meta
    ?.feature as TuffItem | undefined
  if (
    featureItem &&
    featureItem.id &&
    (featureItem.render?.basic?.title || featureItem.actions?.length)
  ) {
    return featureItem
  }

  const focused = results[focus]
  if (focused) {
    return focused
  }

  const fallbackActivation = activations?.[0]
  if (!fallbackActivation) {
    return results[0] ?? null
  }

  const pluginName =
    typeof fallbackActivation.meta?.pluginName === 'string'
      ? fallbackActivation.meta.pluginName
      : 'plugin'
  const featureId =
    typeof fallbackActivation.meta?.featureId === 'string'
      ? fallbackActivation.meta.featureId
      : 'active'

  return {
    id: `quick-actions/${pluginName}/${featureId}`,
    source: {
      type: 'plugin',
      id: pluginName,
      name: fallbackActivation.name || pluginName
    },
    kind: 'feature',
    render: {
      mode: 'default',
      basic: {
        // Built on a key press, with no component around it to own a composer.
        title: fallbackActivation.name || resolveFallbackQuickActionsTitle(),
        subtitle: pluginName
      }
    },
    meta: {
      pluginName,
      featureId
    }
  }
}

export function hasCoreBoxAttachment(
  boxOptions: Pick<IBoxOptions, 'mode' | 'file'>,
  clipboardOptions: ClipboardOptions
): boolean {
  return (
    Boolean(clipboardOptions.last) ||
    (boxOptions.mode === BoxMode.FILE && (boxOptions.file?.paths?.length ?? 0) > 0)
  )
}

export function clearCoreBoxAttachment(
  boxOptions: Pick<IBoxOptions, 'mode' | 'file'>,
  clearClipboard: (options?: { remember?: boolean }) => void
): void {
  clearClipboard({ remember: true })

  if (boxOptions.mode === BoxMode.FILE) {
    boxOptions.mode = BoxMode.INPUT
    boxOptions.file = { buffer: null, paths: [] }
  }
}

type EscapeKeyResult = 'overlay' | 'widgets' | 'attachment' | 'provider' | 'query' | 'hide'

export async function handleCoreBoxEscapeKey(options: {
  event: KeyboardEvent
  isMetaOverlayVisible: () => Promise<boolean>
  hideMetaOverlay: () => Promise<unknown>
  isWidgetFocusActive?: () => boolean
  exitWidgetFocus?: () => void
  boxOptions: Pick<IBoxOptions, 'mode' | 'file'>
  clipboardOptions: ClipboardOptions
  clearClipboard: (options?: { remember?: boolean }) => void
  activeCount: number
  handleExit: () => Promise<void>
  searchVal: Ref<string>
}): Promise<EscapeKeyResult> {
  const {
    event,
    isMetaOverlayVisible,
    hideMetaOverlay,
    isWidgetFocusActive,
    exitWidgetFocus,
    boxOptions,
    clipboardOptions,
    clearClipboard,
    activeCount,
    handleExit,
    searchVal
  } = options

  event.preventDefault()
  event.stopPropagation()

  try {
    if (await isMetaOverlayVisible()) {
      await hideMetaOverlay()
      return 'overlay'
    }
  } catch {
    // If check fails, continue with normal ESC handling.
  }

  if (isWidgetFocusActive?.()) {
    exitWidgetFocus?.()
    return 'widgets'
  }

  if (hasCoreBoxAttachment(boxOptions, clipboardOptions)) {
    clearCoreBoxAttachment(boxOptions, clearClipboard)
    return 'attachment'
  }

  if (activeCount > 0) {
    void handleExit()
    return 'provider'
  }

  if (searchVal.value) {
    searchVal.value = ''
    return 'query'
  }

  void handleExit()
  return 'hide'
}

function resolveActiveFeatureItem(activations: IProviderActivate[] | null): TuffItem | null {
  const feature = activations?.find((activation) => activation?.id === 'plugin-features')?.meta
    ?.feature
  return feature && typeof feature === 'object' ? (feature as TuffItem) : null
}

function isInputEditingShortcut(event: KeyboardEvent): boolean {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return false

  return INPUT_EDIT_SHORTCUT_KEYS.has(event.key.toLowerCase())
}

/**
 * Determines if a keyboard event should be forwarded to the plugin UI view.
 *
 * Common shortcuts that should be forwarded (when input is hidden):
 * - Cmd/Ctrl+A/C/X/Z/Y
 * - Cmd/Ctrl+Backspace: Delete to line start
 * - Option/Alt+Backspace: Delete word backward
 * - Option/Alt+Delete: Delete word forward
 * - Option/Alt+Left/Right: Move by word
 * - Cmd/Ctrl+Left/Right: Move to line start/end
 *
 * @param event - The keyboard event to check
 * @param inputHidden - Whether the input is hidden (UI mode with no input box)
 * @returns True if the event should be forwarded
 */
export function shouldForwardKey(event: KeyboardEvent, inputHidden = false): boolean {
  // Flow commands belong to the CoreBox page even when a plugin UI view is attached.
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'd') {
    return false
  }

  // Never forward system keys (Escape for exit) or function keys (F11 fullscreen etc.)
  if (SYSTEM_KEYS.has(event.key) || isBlockedFunctionKey(event)) {
    return false
  }

  // Never forward ⌘K/Ctrl+K - reserved for MetaOverlay panel
  if ((event.metaKey || event.ctrlKey) && (event.key === 'k' || event.key === 'K')) {
    return false
  }

  // Keep input editing shortcuts in CoreBox input when the input is visible.
  if (!inputHidden && isInputEditingShortcut(event)) {
    return false
  }

  // In input-hidden mode (UI mode), forward almost all keys except system keys
  if (inputHidden) {
    // Don't forward Cmd+V (handled separately for paste)
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'v') {
      return false
    }
    return true
  }

  // Normal mode: forward specific keys
  // Forward all Cmd/Ctrl shortcuts except Cmd+V (handled separately for paste)
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() !== 'v') {
    return true
  }
  // Forward Alt/Option key combinations for word-level editing
  if (event.altKey && ALT_FORWARD_KEYS.has(event.key)) {
    return true
  }
  return FORWARD_KEYS.has(event.key)
}

/**
 * Serializes a DOM KeyboardEvent into a plain object for IPC transport.
 *
 * @param event - The keyboard event to serialize
 * @returns A serializable keyboard event object
 */
function serializeKeyEvent(event: KeyboardEvent): ForwardedKeyEvent {
  return {
    key: event.key,
    code: event.code,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
    repeat: event.repeat
  }
}

const COREBOX_INTERACTIVE_CONTROL_SELECTOR =
  '.CoreBoxFooter button, .CoreBoxFooter [role="button"], .PluginEntityPanel button, .PluginEntityPanel [role="tab"]'

function resolveFocusedCoreBoxControl(event: KeyboardEvent): HTMLElement | null {
  const candidate =
    event.target instanceof Element &&
    event.target !== document.body &&
    event.target !== document.documentElement
      ? event.target
      : document.activeElement instanceof Element
        ? document.activeElement
        : null
  if (!candidate) return null
  return candidate.closest<HTMLElement>(COREBOX_INTERACTIVE_CONTROL_SELECTOR)
}

function hasFocusableCoreBoxControls(): boolean {
  const footer = document.querySelector<HTMLElement>('.CoreBoxFooter.display')
  if (
    footer &&
    !footer.hasAttribute('inert') &&
    footer.querySelector(
      'button:not([disabled]):not([tabindex="-1"]), [role="button"]:not([aria-disabled="true"]):not([tabindex="-1"])'
    )
  ) {
    return true
  }
  return Boolean(
    document.querySelector(
      '.PluginEntityPanel button:not([disabled]):not([tabindex="-1"]), .PluginEntityPanel [role="tab"]:not([tabindex="-1"])'
    )
  )
}

function matchWidgetResizeDelta(event: KeyboardEvent): 'widen' | 'shrink' | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return null
  if (
    event.code === 'Equal' ||
    event.code === 'NumpadAdd' ||
    event.key === '+' ||
    event.key === '='
  ) {
    return 'widen'
  }
  if (
    event.code === 'Minus' ||
    event.code === 'NumpadSubtract' ||
    event.key === '-' ||
    event.key === '_'
  ) {
    return 'shrink'
  }
  return null
}

function matchWidgetPageDelta(event: KeyboardEvent): -1 | 1 | null {
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return null
  if (event.key === 'ArrowDown') return 1
  if (event.key === 'ArrowUp') return -1
  return null
}

export function useKeyboard(
  boxOptions: IBoxOptions,
  res: Ref<TuffItem[]>,
  select: Ref<number>,
  scrollbar: Ref<ScrollbarLike | null>,
  searchVal: Ref<string>,
  handleExecute: (item: TuffItem | undefined) => void,
  handleExit: () => Promise<void>,
  inputEl: Ref<HTMLInputElement | undefined>,
  clipboardOptions: ClipboardOptions,
  clearClipboard: (options?: { remember?: boolean }) => void,
  activeActivations: Ref<IProviderActivate[] | null>,
  handlePaste: (options?: { overrideDismissed?: boolean }) => void,
  itemRefs: Ref<ItemRef[]>,
  deactivateProvider?: (id?: string) => Promise<unknown>,
  widgetController?: CoreBoxWidgetKeyboardController
) {
  const transport = useTuffTransport()
  const keyTransport = createCoreBoxKeyTransport(transport)

  // Escape must not wait for a main-process round trip before removing a local attachment.
  // Hydrate once; subsequent authoritative panel-state pushes win over a late initial reply.
  let metaOverlayVisible = false
  let receivedMetaPanelState = false
  let disposed = false
  const disposeMetaPanelState = transport.on(CoreBoxEvents.metaOverlay.panelState, (state) => {
    if (typeof state?.visible !== 'boolean') return
    receivedMetaPanelState = true
    metaOverlayVisible = state.visible
  })
  void transport.send(MetaOverlayEvents.ui.isVisible).then(
    (response) => {
      if (!disposed && !receivedMetaPanelState && typeof response?.visible === 'boolean') {
        metaOverlayVisible = response.visible
      }
    },
    (error) => coreBoxKeyboardLog.warn('Failed to read initial MetaOverlay visibility', error)
  )

  let flowMatcher: import('./keyboard-flow-shortcuts').FlowShortcutMatcher | null = null
  let disposedFlowMatcher = false

  void import('./keyboard-flow-shortcuts')
    .then(({ createFlowShortcutMatcher }) => {
      if (disposedFlowMatcher) return
      flowMatcher = createFlowShortcutMatcher()
    })
    .catch(() => {})

  function getFooterInset(): number {
    const footer = document.querySelector('.CoreBoxFooter-Sticky') as HTMLElement | null
    if (!footer) return 0
    const rect = footer.getBoundingClientRect()
    if (!Number.isFinite(rect.height) || rect.height <= 0) return 0
    return rect.height
  }

  function getScrollViewport(activeEl: HTMLElement): HTMLElement | null {
    const scrollRoot = activeEl.closest('.scroll-area') as HTMLElement | null
    if (!scrollRoot) return null
    if (scrollRoot.matches('.tx-scroll__native, .tx-scroll__wrapper, .corebox-scroll')) {
      return scrollRoot
    }
    return (
      scrollRoot.querySelector<HTMLElement>('.tx-scroll__native') ??
      scrollRoot.querySelector<HTMLElement>('.tx-scroll__wrapper') ??
      scrollRoot.querySelector<HTMLElement>('.corebox-scroll') ??
      null
    )
  }

  /**
   * Checks if CoreBox is currently in UI mode (plugin view attached).
   */
  function isInUIMode(): boolean {
    return Boolean(activeActivations.value?.some((a) => a?.hideResults === true))
  }

  /**
   * Forwards a keyboard event to the plugin UI view via IPC.
   */
  function forwardToUIView(event: KeyboardEvent): void {
    keyTransport.forwardKeyEvent(serializeKeyEvent(event))
  }

  function isCustomWidgetItem(item?: TuffItem): boolean {
    const render = item?.render
    if (!render || render.mode !== 'custom') {
      return false
    }

    const customRender = render.custom
    return customRender?.type === 'vue' && typeof item?.id === 'string'
  }

  function shouldForwardToCustomWidget(event: KeyboardEvent, item?: TuffItem): boolean {
    if (!isCustomWidgetItem(item)) {
      return false
    }

    if (event.isComposing || event.keyCode === 229) {
      return false
    }

    return event.key === 'Enter' || event.key === 'ArrowUp' || event.key === 'ArrowDown'
  }

  function getActivePluginFeatureItem(): TuffItem | undefined {
    const activation = activeActivations.value?.find((item) => item?.id === 'plugin-features')
    const feature = (activation?.meta as { feature?: TuffItem } | undefined)?.feature
    return feature && typeof feature === 'object' ? feature : undefined
  }

  function shouldSubmitActivePluginFeature(event: KeyboardEvent): boolean {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.repeat) {
      return false
    }
    const feature = getActivePluginFeatureItem()
    const interaction = (feature?.meta as { interaction?: { type?: string } } | undefined)
      ?.interaction
    return Boolean(feature && interaction?.type === 'widget' && searchVal.value.trim())
  }

  /**
   * Runs an action shortcut on the item the ⌘K panel would open for, with the panel closed.
   *
   * The key is resolved against the same action model the panel draws, so a badge in the panel
   * and the key in the list always name the same action. A key that names nothing this item offers
   * is left alone (not prevented): it falls through to CoreBox's own handling, which for ⌘↵ is the
   * ordinary Enter path.
   *
   * @returns Whether the event was consumed.
   */
  function runResultListActionShortcut(event: KeyboardEvent): boolean {
    if (!event.metaKey && !event.ctrlKey) return false
    if (isImeComposing(event)) return false

    const item = resolveQuickActionsItem(res.value, boxOptions.focus, activeActivations.value)
    if (!item) return false

    const actionId = resolveListActionShortcutId(item, event, {
      platform: rendererPlatformState.platform,
      isMac
    })
    if (!actionId) return false

    event.preventDefault()
    // Holding the chord must not copy or pin once per auto-repeat.
    if (event.repeat) return true

    window.dispatchEvent(
      new CustomEvent<CoreBoxMetaActionEventDetail>(COREBOX_META_ACTION_EVENT, {
        detail: { actionId, item }
      })
    )
    return true
  }

  /**
   * Whether this document saw the Enter now held down begin. The ⌘K panel runs a row on its own
   * Enter, and main hands focus back here while the key may still be down: the auto-repeats that
   * follow belong to that press and must not also run the selected result (or reach a plugin
   * view). Only a press that starts here arms Enter; losing or regaining focus forgets it, since
   * its keyup then lands in another document.
   */
  let enterPressSeen = false

  function forgetEnterPress(): void {
    enterPressSeen = false
  }

  function onKeyUp(event: KeyboardEvent): void {
    if (event.key === 'Enter') forgetEnterPress()
  }

  /** @returns Whether the key is an auto-repeat of an Enter pressed elsewhere, now swallowed. */
  function swallowForeignEnterRepeat(event: KeyboardEvent): boolean {
    if (event.key !== 'Enter') return false
    if (!event.repeat) {
      enterPressSeen = true
      return false
    }
    if (enterPressSeen) return false
    event.preventDefault()
    event.stopPropagation()
    return true
  }

  /** Opens the ⌘K MetaOverlay anchored to the unified CoreBox footer (or corner when hidden). */
  function openMetaOverlay(explicitItem?: TuffItem | null): void {
    if (document.body.classList.contains('division-box')) return
    const uiMode = isInUIMode()
    const currentItem =
      explicitItem ?? resolveQuickActionsItem(res.value, boxOptions.focus, activeActivations.value)
    if (!currentItem) return

    dispatchCoreBoxMetaShowRequest(
      currentItem,
      { footerShown: !uiMode && isCoreBoxFooterShown() },
      (request) => transport.send(MetaOverlayEvents.ui.show, request),
      (error) => {
        coreBoxKeyboardLog.error('Failed to open MetaOverlay:', error)
      }
    )
  }

  /**
   * Global keyboard event handler for CoreBox window
   * @param event - KeyboardEvent from user interaction
   */
  async function onKeyDown(event: KeyboardEvent): Promise<void> {
    // Debug: log all meta+arrow events at entry point
    if (event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      devLog(
        '[useKeyboard] META+ARROW at entry, key:',
        event.key,
        'hasClass:',
        document.body.classList.contains('core-box')
      )
    }

    if (!document.body.classList.contains('core-box')) {
      return
    }

    // Inline CoreBoxMetaDrawer owns all keyboard handling while mounted (actions, flow, confirm,
    // and its filter <input>), so Tab / Backspace / grid arrows / Cmd+shortcuts must not leak here.
    if (document.querySelector('.CoreBoxMetaDrawer')) {
      return
    }

    const previousFocus = boxOptions.focus
    let didNavigate = false

    // Native CoreBox declarative forms and onboarding setup inputs own their own keybindings
    // (Tab, Enter, Cmd+Enter, typing, and form-level Escape) without leaking to the search list.
    const activeTarget =
      event.target instanceof Element
        ? event.target
        : document.activeElement instanceof Element
          ? document.activeElement
          : null
    if (activeTarget?.closest('.PluginFormView')) {
      return
    }
    if (
      event.key !== 'Escape' &&
      activeTarget?.closest(
        '.PluginEmptyState input, .PluginEmptyState textarea, .PluginEmptyState select, .PluginEmptyState button, .PluginEmptyState [role="switch"], .PluginEmptyState [role="combobox"]'
      )
    ) {
      return
    }

    if (isBlockedFunctionKey(event)) {
      event.preventDefault()
      event.stopPropagation()
      return
    }

    // Before every Enter consumer below: the result list, a custom widget and a plugin view.
    if (swallowForeignEnterRepeat(event)) {
      return
    }

    // Check if in UI mode - input is hidden only when webcontent view is attached AND input is not allowed
    const uiMode = isInUIMode()
    const inputAllowed = Boolean(activeActivations.value?.some((a) => a?.showInput === true))
    const inputHidden = uiMode && !inputAllowed
    const isDivisionBoxHost = document.body.classList.contains('division-box')
    const widgetRowVisible = Boolean(
      !uiMode && !isDivisionBoxHost && widgetController?.isWidgetRowVisible()
    )
    if (widgetController && widgetController.focusZone.value === 'widgets' && !widgetRowVisible) {
      widgetController.exitToResults()
    }
    const inWidgetZone = Boolean(
      widgetRowVisible && widgetController?.focusZone.value === 'widgets'
    )

    // Command/Ctrl+K: Open MetaOverlay action panel (should work even in UI mode).
    // Not from a DivisionBox, which has no ⌘K card: main hangs the overlay on the CoreBox window
    // alone, so the card would open there — whenever CoreBox is up — instead of in this window.
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'k' || event.key === 'K')
    ) {
      if (!isDivisionBoxHost) {
        if (inWidgetZone) {
          if (!event.repeat) {
            widgetController!.openFocusedCardMeta()
          }
        } else {
          openMetaOverlay()
        }
      }

      event.preventDefault()
      return
    }

    // An attached plugin view owns modified horizontal arrows for category/step navigation;
    // these keys must reach its separate webContents even with a visible host input.
    // A detached DivisionBox window is the same situation without CoreBox's activations: its
    // plugin view is attached by the division-box session (the core-box module adds the
    // `division-box` body class), and the main process routes the forwarded key to that session.
    if (
      (uiMode || isDivisionBoxHost) &&
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
    ) {
      event.preventDefault()
      forwardToUIView(event)
      return
    }

    // A detached DivisionBox has no CoreBox activation record, but its hosted plugin still owns
    // navigation and action keys. Keep text-editing shortcuts in the visible header input while
    // forwarding Enter/Cmd+Enter and the other plugin keys selected by the shared policy.
    if ((uiMode || isDivisionBoxHost) && shouldForwardKey(event, inputHidden)) {
      forwardToUIView(event)
      event.preventDefault()
      return
    }

    const focusedControl = resolveFocusedCoreBoxControl(event)

    const focusedItem = res.value[boxOptions.focus]
    if (!uiMode && !focusedControl && shouldSubmitActivePluginFeature(event)) {
      handleExecute(getActivePluginFeatureItem())
      event.preventDefault()
      return
    }

    if (!uiMode && !inWidgetZone && shouldForwardToCustomWidget(event, focusedItem)) {
      publishWidgetHostKeyEvent(focusedItem!.id, serializeKeyEvent(event))
      event.preventDefault()
      return
    }

    // Action shortcuts (⌘⇧C, ⌘⌥C, ⌘O, ⌘., ⌘↵ …) run on the selected result without opening the
    // panel. After the plugin-view and widget forwarding above, so a hosted view keeps its keys.
    if (!uiMode && !isDivisionBoxHost && !inWidgetZone && runResultListActionShortcut(event)) {
      return
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'v') {
      // In UI mode with visible input, keep native paste for CoreBox input.
      if (uiMode && !inputHidden) {
        return
      }
      if (inWidgetZone) {
        widgetController!.exitToResults()
      }
      handlePaste({ overrideDismissed: true })
      event.preventDefault()
      return
    }

    // Skip CoreBox's own navigation when in UI mode (already forwarded)
    if (uiMode && FORWARD_KEYS.has(event.key)) {
      return
    }

    if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      const key = event.key
      const index = key === '0' ? 9 : Number.parseInt(key, 10) - 1
      const target = Number.isNaN(index) || index < 0 || index > 9 ? undefined : res.value[index]
      if (target) {
        if (inWidgetZone) {
          widgetController!.exitToResults()
        }
        boxOptions.focus = index
        didNavigate = true
        // Read per press rather than once: the preference is written from the settings window, and
        // this listener outlives that — a value captured at mount would need the box to restart.
        if (
          normalizeCoreBoxQuickSelectAction(appSetting.coreBox?.quickSelectAction) === 'execute'
        ) {
          // Same two steps Enter takes, so an executed result is the selected one: a provider that
          // reads `select` (history, usage, the item an action may follow) sees the number's row.
          select.value = index
          handleExecute(target)
        }
        event.preventDefault()
        if (inWidgetZone) {
          scrollActiveItemIntoView()
          return
        }
      }
    }

    if (inWidgetZone) {
      const resizeDelta = matchWidgetResizeDelta(event)
      if (resizeDelta) {
        event.preventDefault()
        if (!event.repeat) {
          widgetController!.resizeFocusedCard(resizeDelta)
        }
        return
      }

      const pageDelta = matchWidgetPageDelta(event)
      if (pageDelta) {
        event.preventDefault()
        if (!event.repeat) {
          widgetController!.cycleFocusedCardPage(pageDelta)
        }
        return
      }

      if (event.key === 'Escape') {
        await handleCoreBoxEscapeKey({
          event,
          isMetaOverlayVisible: async () => !isDivisionBoxHost && metaOverlayVisible,
          hideMetaOverlay: () => transport.send(MetaOverlayEvents.ui.hide),
          isWidgetFocusActive: () => widgetController!.focusZone.value === 'widgets',
          exitWidgetFocus: () => widgetController!.exitToResults(),
          boxOptions,
          clipboardOptions,
          clearClipboard,
          activeCount: activeActivations.value?.length ?? 0,
          handleExit,
          searchVal
        })
        return
      }

      const isBareNav = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey

      if (event.key === 'Enter') {
        if (isImeComposing(event)) {
          return
        }
        if (focusedControl) {
          return
        }
        event.preventDefault()
        if (!event.repeat) {
          widgetController!.runPrimaryAction()
        }
        return
      }

      if (isBareNav && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault()
        widgetController!.stepCard(event.key === 'ArrowLeft' ? -1 : 1)
        return
      }

      if (isBareNav && event.key === 'ArrowUp') {
        // Stay on the focused widget card (never wrap to the bottom of the result list).
        event.preventDefault()
        return
      }

      if (isBareNav && event.key === 'ArrowDown') {
        event.preventDefault()
        if (res.value.length > 0) {
          widgetController!.exitToResults()
          boxOptions.focus = 0
          scrollActiveItemIntoView()
        }
        return
      }

      // Printable characters and input edits pass straight through to CoreBox's focused <input>
      // with zero dropped keystrokes; changing `searchVal` immediately hides the widget row.
      return
    }

    if (event.key === 'Enter') {
      if (event.isComposing || event.keyCode === 229) {
        return
      }
      // Let a focused footer or plugin-panel button/tab handle its own Enter activation instead
      // of also executing the selected search result.
      if (focusedControl) {
        return
      }
      select.value = boxOptions.focus
      const target = res.value[boxOptions.focus]

      handleExecute(target)
    } else if (event.key === 'ArrowDown') {
      if (
        widgetRowVisible &&
        res.value.length === 0 &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        widgetController!.enterFromResults()
      ) {
        event.preventDefault()
        return
      }
      didNavigate = true
      if (focusedControl?.closest('.CoreBoxFooter')) {
        inputEl.value?.focus()
      }
      const isGrid = boxOptions.layout?.mode === 'grid'
      const cols = resolveVisibleGridColumns(boxOptions)
      const gridNav = isGrid ? getKeyboardGridNavSync() : null
      const sections = isGrid
        ? gridNav?.resolveGridSections(boxOptions.layout?.sections, res.value)
        : undefined

      if (isGrid && gridNav && sections && sections.length > 0) {
        const nextIndex = gridNav.navigateGridDown(
          boxOptions.focus,
          cols,
          sections,
          res.value.length
        )
        boxOptions.focus = nextIndex
      } else {
        const step = isGrid ? cols : 1
        const nextIndex = boxOptions.focus + step

        if (nextIndex < res.value.length) {
          boxOptions.focus = nextIndex
        } else if (res.value.length <= 20) {
          boxOptions.focus = isGrid ? boxOptions.focus % cols : 0
        }
      }
      event.preventDefault()
    } else if (event.key === 'ArrowUp') {
      didNavigate = true
      if (focusedControl?.closest('.CoreBoxFooter')) {
        inputEl.value?.focus()
      }
      const isGrid = boxOptions.layout?.mode === 'grid'
      const cols = resolveVisibleGridColumns(boxOptions)
      const gridNav = isGrid ? getKeyboardGridNavSync() : null
      const sections = isGrid
        ? gridNav?.resolveGridSections(boxOptions.layout?.sections, res.value)
        : undefined

      if (
        widgetRowVisible &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        let atTopRow = false
        let preferredFraction: number | undefined

        if (res.value.length === 0) {
          atTopRow = true
        } else if (!isGrid) {
          atTopRow = boxOptions.focus <= 0
        } else if (sections && sections.length > 0) {
          const firstSection = sections.find((section) => section.itemIds.length > 0)
          if (!firstSection || firstSection.layout === 'list') {
            atTopRow = boxOptions.focus <= 0
          } else {
            const firstCols = resolveVisibleBoxGridColumnCount(
              firstSection,
              firstSection.itemIds.length,
              cols
            )
            const firstRowLimit = Math.min(firstCols, firstSection.itemIds.length)
            if (boxOptions.focus >= 0 && boxOptions.focus < firstRowLimit) {
              atTopRow = true
              preferredFraction = (boxOptions.focus + 0.5) / firstCols
            }
          }
        } else if (boxOptions.focus >= 0 && boxOptions.focus < cols) {
          atTopRow = true
          preferredFraction = (boxOptions.focus + 0.5) / cols
        }

        if (atTopRow && widgetController!.enterFromResults(preferredFraction)) {
          event.preventDefault()
          return
        }
      }

      if (isGrid && gridNav && sections && sections.length > 0) {
        const prevIndex = gridNav.navigateGridUp(boxOptions.focus, cols, sections)
        boxOptions.focus = prevIndex
      } else {
        const step = isGrid ? cols : 1
        const prevIndex = boxOptions.focus - step

        if (prevIndex >= 0) {
          boxOptions.focus = prevIndex
        } else if (res.value.length <= 20) {
          const lastRowStart = Math.floor((res.value.length - 1) / cols) * cols
          const targetCol = boxOptions.focus % cols
          const targetIndex = Math.min(lastRowStart + targetCol, res.value.length - 1)
          boxOptions.focus = isGrid ? targetIndex : res.value.length - 1
        }
      }
      event.preventDefault()
    } else if (event.key === 'ArrowLeft') {
      const isGrid = boxOptions.layout?.mode === 'grid'
      // Grid mode: move left
      if (isGrid && !event.metaKey) {
        if (boxOptions.focus > 0) {
          boxOptions.focus -= 1
        }
        event.preventDefault()
        return
      }
    } else if (event.key === 'ArrowRight') {
      const isGrid = boxOptions.layout?.mode === 'grid'
      // Grid mode: move right
      if (isGrid && !event.metaKey) {
        if (boxOptions.focus < res.value.length - 1) {
          boxOptions.focus += 1
        }
        event.preventDefault()
        return
      }
    } else if (event.key === 'Backspace') {
      if (
        !searchVal.value &&
        activeActivations.value &&
        activeActivations.value.length > 0 &&
        deactivateProvider
      ) {
        event.preventDefault()
        const last = activeActivations.value[activeActivations.value.length - 1]
        const key =
          last?.id === 'plugin-features' && last?.meta?.pluginName
            ? `${last.id}:${last.meta.pluginName}`
            : last?.id
        if (key) {
          void deactivateProvider(key)
        }
        return
      }
    } else if (event.key === 'Tab') {
      // Focus is already on an interactive footer or plugin-panel control: let Tab / Shift+Tab
      // move focus natively instead of overwriting the search query with a completion.
      if (focusedControl) {
        return
      }

      const errorFeedbackVisible = Boolean(
        document.querySelector('.CoreBoxFooter.display.is-error-feedback')
      )
      const currentItem = res.value[boxOptions.focus]
      const completion = currentItem
        ? (currentItem.render?.completion ?? currentItem.render?.basic?.title ?? '')
        : ''
      const canComplete =
        !event.shiftKey &&
        !errorFeedbackVisible &&
        Boolean(completion) &&
        searchVal.value !== completion

      if (canComplete) {
        searchVal.value = completion

        if (inputEl.value) {
          requestAnimationFrame(() => {
            inputEl.value!.setSelectionRange(completion.length, completion.length)
          })
        }
        event.preventDefault()
        return
      }

      // No pending input completion (or Shift+Tab / active error feedback): allow Tab to reach
      // visible footer or plugin-panel buttons rather than trapping focus in the input.
      if (hasFocusableCoreBoxControls()) {
        return
      }

      event.preventDefault()
    } else {
      const flowShortcut = flowMatcher
        ? flowMatcher.resolve({
            key: event.key,
            meta: event.metaKey,
            control: event.ctrlKey,
            alt: event.altKey,
            shift: event.shiftKey,
            isAutoRepeat: event.repeat
          })
        : matchDefaultFlowShortcut(event)

      if (flowShortcut) {
        if (event.repeat) {
          event.preventDefault()
          return
        }

        const activeFeature = resolveActiveFeatureItem(activeActivations.value)
        const currentItem = activeFeature ?? res.value[boxOptions.focus]

        if (flowShortcut === 'transfer') {
          if (!currentItem) {
            event.preventDefault()
            return
          }
          window.dispatchEvent(
            new CustomEvent('corebox:flow-item', {
              detail: { item: currentItem, query: searchVal.value }
            })
          )
        } else {
          if (!activeFeature) {
            event.preventDefault()
            return
          }
          window.dispatchEvent(
            new CustomEvent(COREBOX_DETACH_EVENT, {
              detail: { item: activeFeature, query: searchVal.value }
            })
          )
        }
        event.preventDefault()
        return
      }
    }
    if (event.key === 'Escape') {
      /**
       * ESC key strict sequential handling (UPDATED):
       * 1. Close MetaOverlay if visible
       * 2. Clear clipboard/file attachments
       * 3. Deactivate active providers (attachUIView)
       * 4. Clear input query
       * 5. Handle mode transitions
       * 6. Hide CoreBox window
       */

      await handleCoreBoxEscapeKey({
        event,
        isMetaOverlayVisible: async () => !isDivisionBoxHost && metaOverlayVisible,
        hideMetaOverlay: () => transport.send(MetaOverlayEvents.ui.hide),
        boxOptions,
        clipboardOptions,
        clearClipboard,
        activeCount: activeActivations.value?.length ?? 0,
        handleExit,
        searchVal
      })
    }

    if (boxOptions.focus < 0) {
      boxOptions.focus = 0
    } else if (boxOptions.focus > res.value.length - 1) {
      boxOptions.focus = res.value.length - 1
    }

    if (didNavigate || boxOptions.focus !== previousFocus) {
      scrollActiveItemIntoView()
    }
  }

  /**
   * Bring the focused row or tile into the scroll viewport, above the sticky footer. Runs after
   * navigation keys, and CoreBox calls it again when the grid re-wraps: the preview pane
   * squeezing the row can push the item just selected below the fold after the key was handled.
   */
  function scrollActiveItemIntoView(): void {
    requestAnimationFrame(() => {
      if (boxOptions.focus < 0 || boxOptions.focus >= res.value.length) {
        return
      }

      const sb = scrollbar.value
      const activeItemComponent = itemRefs.value[boxOptions.focus]
      if (!activeItemComponent) {
        // Virtualized list fallback: when focus jumped outside the currently mounted window,
        // scroll directly to the estimated row offset so the virtualizer mounts the target row.
        if (sb && boxOptions.layout?.mode !== 'grid') {
          const estimatedRowHeight = 48
          const targetTop = Math.max(0, boxOptions.focus * estimatedRowHeight - estimatedRowHeight)
          sb.scrollTo(0, boxOptions.focus === 0 ? 0 : targetTop)
        }
        return
      }

      const activeEl =
        activeItemComponent instanceof HTMLElement ? activeItemComponent : activeItemComponent.$el
      if (!activeEl) {
        return
      }

      if (activeEl && sb) {
        const scrollInfo = sb.getScrollInfo()
        const scrollTop = scrollInfo.scrollTop
        const viewport = getScrollViewport(activeEl)
        const viewportRect = viewport?.getBoundingClientRect()
        const itemRect = activeEl.getBoundingClientRect()

        const containerHeight = viewportRect?.height ?? scrollInfo.clientHeight
        const footerInset = getFooterInset()
        const effectiveHeight = Math.max(1, containerHeight - footerInset)

        const itemTop = viewportRect
          ? itemRect.top - viewportRect.top
          : activeEl.offsetTop - scrollTop
        const itemBottom = viewportRect
          ? itemRect.bottom - viewportRect.top
          : activeEl.offsetTop + activeEl.offsetHeight - scrollTop

        // A viewport shorter than the row is a window still collapsed to its header, or still
        // growing: rows render a frame or more before main resizes the window for them. Measured
        // against it, the scroll puts the row's bottom at the top edge, and the window then grows
        // around a list scrolled past every section above the row.
        if (effectiveHeight < itemBottom - itemTop) {
          return
        }

        if (itemTop < 0) {
          // Nothing focusable sits above row 0, only what introduces the list: section titles and
          // the habitual guidance, which takes no focus. Stepping back to row 0 scrolls back to the
          // top, so they come back with it instead of staying above the fold.
          sb.scrollTo(0, boxOptions.focus === 0 ? 0 : Math.max(0, scrollTop + itemTop))
        } else if (itemBottom > effectiveHeight) {
          sb.scrollTo(0, Math.max(0, scrollTop + itemBottom - effectiveHeight))
        }
      }
    })
  }

  /**
   * Use capture phase (true) to ensure keyboard events are handled
   * before input element's event handlers. This fixes the issue where
   * keyboard events don't reach the global handler when input has focus.
   *
   * Event propagation phases:
   * 1. Capture phase (document → input) - WE LISTEN HERE
   * 2. Target phase (input itself)
   * 3. Bubble phase (input → document)
   */
  document.addEventListener('keydown', onKeyDown, true)
  document.addEventListener('keyup', onKeyUp, true)
  window.addEventListener('blur', forgetEnterPress)
  window.addEventListener('focus', forgetEnterPress)
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      warmMetaActionShortcutModel()
      warmKeyboardGridNav()
    })
  }

  onBeforeUnmount(() => {
    disposed = true
    disposedFlowMatcher = true
    disposeMetaPanelState()
    flowMatcher?.dispose()
    flowMatcher = null
    document.removeEventListener('keydown', onKeyDown, true)
    document.removeEventListener('keyup', onKeyUp, true)
    window.removeEventListener('blur', forgetEnterPress)
    window.removeEventListener('focus', forgetEnterPress)
  })

  return { scrollActiveItemIntoView, openMetaOverlay }
}
