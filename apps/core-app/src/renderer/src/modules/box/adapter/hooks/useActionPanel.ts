import type { IProviderActivate, TuffItem } from '@talex-touch/utils'
import type { MetaFlowSelection } from '@talex-touch/utils/transport/events/types/meta-overlay'
import type { CoreBoxMetaActionEventDetail } from '../../meta-actions/meta-action-model'
import { useAppSdk } from '@talex-touch/utils/renderer'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { AppEvents, ClipboardEvents, CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { showCoreBoxFooterFeedback } from '../../meta-actions/footer-feedback'
import { COREBOX_META_ACTION_EVENT } from '../../meta-actions/meta-action-model'
import {
  COREBOX_FLOW_TRANSFER_ACTION_ID,
  COREBOX_PRIMARY_ACTION_ID,
  COREBOX_SCREENSHOT_TRANSLATE_ACTION_ID,
  COREBOX_SCREENSHOT_TRANSLATE_PIN_ACTION_ID,
  coreBoxImageTranslateEvent
} from '../../../../../../shared/events/corebox-scenes'
import type { PluginEntityActionId } from '../../../../../../shared/plugin-entity'
import {
  isPluginEntityActionId,
  PLUGIN_ENTITY_ACTION_IDS,
  PLUGIN_ENTITY_PERMISSION_REQUIRED,
  readPluginEntitySnapshot
} from '../../../../../../shared/plugin-entity'
import {
  CLIPBOARD_HISTORY_SOURCE_ID,
  resolveClipboardHistoryRecordId
} from './clipboard-history-item'
import { devLog } from '~/utils/dev-log'
import { createRendererLogger } from '~/utils/renderer-log'

const actionPanelLog = createRendererLogger('CoreBoxActionPanel')

/** A stable code the failure carries, such as a permission denial's; never its message. */
function resolveErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

/**
 * TuffTransport and Electron IPC wrap thrown main-process errors with prefixes
 * (`[TuffTransport] Failed to send "...": Error invoking remote method ...`), so exact
 * `error.message === ...` misses permission-required rejections on real IPC paths.
 */
function isPluginEntityPermissionRequiredError(error: unknown): boolean {
  if (resolveErrorCode(error) === PLUGIN_ENTITY_PERMISSION_REQUIRED) return true
  if (!(error instanceof Error)) return false
  return (
    error.message === PLUGIN_ENTITY_PERMISSION_REQUIRED ||
    error.message.includes(PLUGIN_ENTITY_PERMISSION_REQUIRED)
  )
}

function getActionPayloadString(payload: unknown, key: string): string {
  if (!payload || typeof payload !== 'object') return ''
  const record = payload as Record<string, unknown>
  const value = record[key]
  return typeof value === 'string' ? value : ''
}

function resolveSynthesizedFileCopyText(actionId: string, filePath: string): string | null {
  switch (actionId) {
    case 'file-copy-path':
      return filePath
    case 'file-copy-shell-path':
      return `'${filePath.replace(/'/g, "'\\''")}'`
    case 'file-copy-url': {
      const normalized = filePath.replace(/\\/g, '/')
      const prefix = normalized.startsWith('/') ? 'file://' : 'file:///'
      return `${prefix}${encodeURI(normalized)}`
    }
    case 'file-copy-windows-path':
      return filePath.replace(/\//g, '\\')
    case 'file-copy-wsl-path': {
      const match = /^([a-z]):[\\/](.*)$/i.exec(filePath)
      if (!match) return filePath.replace(/\\/g, '/')
      return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`
    }
    default:
      return null
  }
}

function getParentDirectoryPath(filePath: string): string {
  const trimmed = filePath.replace(/[\\/]+$/, '')
  const lastSep = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (lastSep <= 0) return trimmed || filePath
  return trimmed.slice(0, lastSep)
}

function getItemOpenTarget(targetItem: TuffItem): string {
  return (
    targetItem.meta?.app?.path || targetItem.meta?.file?.path || targetItem.meta?.web?.url || ''
  )
}

/** The Flow target a relayed transfer action carries, when it carries a usable one. */
function readFlowSelection(value: unknown): MetaFlowSelection | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { targetId } = value as { targetId?: unknown }
  return typeof targetId === 'string' && targetId ? (value as MetaFlowSelection) : undefined
}

/** What a finished management step says in the footer; open-detail leaves CoreBox instead. */
const PLUGIN_ENTITY_FEEDBACK_KEYS: Readonly<Partial<Record<PluginEntityActionId, string>>> = {
  [PLUGIN_ENTITY_ACTION_IDS.enable]: 'corebox.pluginEntity.feedback.enabled',
  [PLUGIN_ENTITY_ACTION_IDS.disable]: 'corebox.pluginEntity.feedback.disabled',
  [PLUGIN_ENTITY_ACTION_IDS.reload]: 'corebox.pluginEntity.feedback.reloaded',
  [PLUGIN_ENTITY_ACTION_IDS.openFolder]: 'corebox.pluginEntity.feedback.folderOpened'
}

export interface CoreBoxRefreshOptions {
  force?: boolean
  preserveSelection?: boolean
}

interface UseActionPanelOptions {
  /**
   * Sends the item to the target picked on the ⌘K card's Flow page (`useDetach.dispatchFlow`). The
   * card picks and relays; CoreBox builds the payload and dispatches it.
   */
  dispatchFlow?: (item: TuffItem, selection: MetaFlowSelection) => Promise<void>
  /**
   * Re-runs the current query. Management actions force it: the row's state, actions and pane
   * come from the provider, so the row is stale until the query runs again.
   */
  refreshSearch?: (options?: CoreBoxRefreshOptions) => void | Promise<void>
  navigate?: (path: string) => void
  onActivationState?: (activations: IProviderActivate[] | null) => void
  /**
   * Runs the item's primary action — the same path as pressing Enter on the
   * item in the main list. Wired to `handleExecute` by the CoreBox view so the
   * MetaOverlay (⌘K) Enter target stays consistent with the main list.
   */
  onPrimaryExecute?: (item: TuffItem) => void | Promise<void>
  registerListeners?: boolean
  t?: (key: string, params?: Record<string, unknown>) => string
}

export function useActionPanel(options: UseActionPanelOptions = {}) {
  const {
    dispatchFlow,
    refreshSearch,
    navigate,
    onActivationState,
    onPrimaryExecute,
    registerListeners = true
  } = options
  const t = options.t ?? useI18n().t
  const transport = useTuffTransport()
  const appSdk = useAppSdk()

  async function togglePin(targetItem: TuffItem): Promise<void> {
    try {
      const response = await transport.send(CoreBoxEvents.item.togglePin, {
        sourceId: targetItem.source.id,
        itemId: targetItem.id,
        sourceType: targetItem.source.type
      })
      if (response?.success) {
        const pinned = response.isPinned
        showCoreBoxFooterFeedback(pinned ? t('corebox.pinned') : t('corebox.unpinned'))
        if (targetItem.meta) {
          targetItem.meta.pinned = pinned ? { isPinned: true, pinnedAt: Date.now() } : undefined
        }
        // Refresh search results to reflect pin state change
        refreshSearch?.()
      } else {
        throw new Error(response?.error || 'Failed')
      }
    } catch (error) {
      devLog('[useActionPanel] Failed to toggle pin:', error)
      showCoreBoxFooterFeedback(t('corebox.pinFailed'), 'error')
    }
  }

  /**
   * A plugin row's management step. Main owns the step (`PluginEntityProvider.onExecute`) and
   * throws when it did not happen; the row is then searched again so its state is the real one.
   */
  async function runPluginEntityAction(
    actionId: PluginEntityActionId,
    targetItem: TuffItem
  ): Promise<void> {
    // Running a feature is the Enter path; its row is a plugin feature, not this provider's.
    if (actionId === PLUGIN_ENTITY_ACTION_IDS.runFeature) {
      await onPrimaryExecute?.(targetItem)
      return
    }

    const name =
      readPluginEntitySnapshot(targetItem)?.displayName ?? targetItem.render?.basic?.title ?? ''
    try {
      await transport.send(CoreBoxEvents.item.execute, {
        item: JSON.parse(JSON.stringify(targetItem)),
        actionId
      })
    } catch (error) {
      // Enabling can wait on the plugin's permission card, which main has brought forward in the
      // main window. CoreBox steps aside so the card is what the user sees.
      if (isPluginEntityPermissionRequiredError(error)) {
        showCoreBoxFooterFeedback(t('corebox.pluginEntity.feedback.permissionRequired', { name }))
        await transport.send(CoreBoxEvents.ui.hide, undefined).catch(() => {})
        return
      }
      actionPanelLog.warn('Plugin management action failed', {
        meta: { actionId, code: resolveErrorCode(error) }
      })
      showCoreBoxFooterFeedback(t('corebox.pluginEntity.feedback.failed', { name }), 'error', {
        detail: t('corebox.pluginEntity.feedback.failedHint'),
        action:
          actionId === PLUGIN_ENTITY_ACTION_IDS.openDetail
            ? undefined
            : {
                label: t('corebox.pluginEntity.actions.openDetailShort'),
                icon: 'i-ri-information-line',
                onClick: () => {
                  void runPluginEntityAction(PLUGIN_ENTITY_ACTION_IDS.openDetail, targetItem)
                }
              }
      })
      // A failed enable/disable/reload may have recorded a new `loadError` or issue in main;
      // refresh the row so the right pane surfaces the updated state and problem alert.
      if (
        actionId === PLUGIN_ENTITY_ACTION_IDS.enable ||
        actionId === PLUGIN_ENTITY_ACTION_IDS.disable ||
        actionId === PLUGIN_ENTITY_ACTION_IDS.reload
      ) {
        await refreshSearch?.({ force: true, preserveSelection: true })
      }
      return
    }

    if (actionId === PLUGIN_ENTITY_ACTION_IDS.openDetail) {
      // The detail page is in the main window, which main has revealed; CoreBox steps aside.
      await transport.send(CoreBoxEvents.ui.hide, undefined).catch(() => {})
      return
    }

    const feedbackKey = PLUGIN_ENTITY_FEEDBACK_KEYS[actionId]
    if (feedbackKey) showCoreBoxFooterFeedback(t(feedbackKey, { name }))
    await refreshSearch?.({ force: true, preserveSelection: true })
  }

  /**
   * Routes a clipboard-history item through the clipboard apply pipeline.
   * `autoPaste` true pastes into the active app (Enter/Paste); false only
   * writes to the system clipboard (Copy). Correctly handles text/image/files
   * unlike the generic copy-title fallback.
   */
  async function applyClipboardHistoryItem(
    targetItem: TuffItem,
    autoPaste: boolean
  ): Promise<boolean> {
    const recordId = resolveClipboardHistoryRecordId(targetItem)
    if (recordId == null) return false

    try {
      const result = await transport.send(ClipboardEvents.apply, {
        id: recordId,
        autoPaste,
        eventId: crypto.randomUUID()
      })
      if (result?.success === false) {
        showCoreBoxFooterFeedback(result.message || t('corebox.actionUnsupported'), 'error')
        return true
      }
      if (!autoPaste) {
        showCoreBoxFooterFeedback(t('corebox.copied'))
      }
    } catch (error) {
      devLog('[useActionPanel] Clipboard apply failed:', error)
      showCoreBoxFooterFeedback(t('corebox.actionUnsupported'), 'error')
    }
    return true
  }

  async function executeAction(
    actionId: string,
    targetItem: TuffItem,
    flow?: MetaFlowSelection
  ): Promise<void> {
    // Primary action mirrors pressing Enter on the item in the main list.
    if (actionId === COREBOX_PRIMARY_ACTION_ID) {
      await onPrimaryExecute?.(targetItem)
      return
    }

    if (isPluginEntityActionId(actionId) && readPluginEntitySnapshot(targetItem)) {
      await runPluginEntityAction(actionId, targetItem)
      return
    }

    const itemAction = targetItem.actions?.find((action) => action.id === actionId)

    // Clipboard-history items have no execute provider; route their paste/copy
    // actions through the clipboard apply pipeline instead.
    if (
      targetItem.source?.id === CLIPBOARD_HISTORY_SOURCE_ID &&
      (itemAction?.type === 'copy' || itemAction?.type === 'execute')
    ) {
      const handled = await applyClipboardHistoryItem(targetItem, itemAction.type !== 'copy')
      if (handled) return
    }

    if (actionId.startsWith('open-with:')) {
      const applicationId = actionId.slice('open-with:'.length).trim()
      const path = targetItem.meta?.file?.path
      if (path && applicationId) {
        const lineNumber = targetItem.meta?.deepMatch?.lineNumber
        const pageNumber = targetItem.meta?.deepMatch?.pageNumber
        const res = await transport
          .send(AppEvents.fileIndex.openWith, {
            path,
            applicationId,
            lineNumber,
            pageNumber
          })
          .catch((error) => ({ success: false, errorCode: resolveErrorCode(error) }))
        if (!res?.success) {
          const message =
            res?.errorCode === 'FILE_INDEX_OPEN_WITH_NAVIGATION_UNSUPPORTED'
              ? t('fileInfo.deepMatchNavigationUnsupported')
              : t('corebox.actions.failed')
          showCoreBoxFooterFeedback(message, 'error')
        }
      } else {
        showCoreBoxFooterFeedback(t('fileInfo.deepMatchNavigationUnsupported'), 'error')
      }
      return
    }

    switch (actionId) {
      case 'toggle-pin':
        await togglePin(targetItem)
        break
      case 'copy-title': {
        const filePath = targetItem.kind === 'file' ? targetItem.meta?.file?.path : undefined
        const basename = filePath
          ? filePath
              .replace(/[\\/]+$/, '')
              .split(/[\\/]/)
              .pop()
          : undefined
        const value = basename || targetItem.render?.basic?.title
        if (value) {
          await transport.send(ClipboardEvents.write, {
            type: 'text',
            value
          })
          showCoreBoxFooterFeedback(t('corebox.copied'))
        }
        break
      }
      case 'open-folder': {
        const filePath = targetItem.meta?.file?.path || targetItem.meta?.app?.path
        if (filePath) {
          await appSdk.showInFolder(getParentDirectoryPath(filePath))
          break
        }
        break
      }
      case 'file-copy-path':
      case 'file-copy-shell-path':
      case 'file-copy-url':
      case 'file-copy-windows-path':
      case 'file-copy-wsl-path': {
        const explicitValue =
          getActionPayloadString(itemAction?.payload, 'value') ||
          getActionPayloadString(itemAction?.payload, 'text')
        const filePath = targetItem.meta?.file?.path || targetItem.meta?.app?.path || ''
        const value =
          explicitValue || (filePath ? resolveSynthesizedFileCopyText(actionId, filePath) : null)
        if (value) {
          await transport.send(ClipboardEvents.write, {
            type: 'text',
            value
          })
          showCoreBoxFooterFeedback(t('corebox.copied'))
        }
        break
      }
      case 'reveal-in-finder': {
        const path = targetItem.meta?.app?.path || targetItem.meta?.file?.path
        // Select it, never open it: opening a directory would launch an .app or open a folder.
        if (path) {
          await appSdk.showInFolder(path, { reveal: true })
        }
        break
      }
      case 'quick-look': {
        const path = targetItem.meta?.file?.path || targetItem.meta?.app?.path
        if (path) {
          const res = await transport.send(AppEvents.fileIndex.quickLook, { path })
          if (!res?.success) showCoreBoxFooterFeedback(t('corebox.actions.failed'), 'error')
        }
        break
      }
      case 'show-package-contents': {
        const path = targetItem.meta?.app?.path || targetItem.meta?.file?.path
        if (path) {
          const res = await transport.send(AppEvents.fileIndex.showPackageContents, { path })
          if (!res?.success) showCoreBoxFooterFeedback(t('corebox.actions.failed'), 'error')
        }
        break
      }
      case 'get-info': {
        const path = targetItem.meta?.file?.path || targetItem.meta?.app?.path
        if (path) {
          const res = await transport.send(AppEvents.fileIndex.getInfo, { path })
          if (!res?.success) showCoreBoxFooterFeedback(t('corebox.actions.failed'), 'error')
        }
        break
      }
      case 'open-terminal': {
        const path = targetItem.meta?.file?.path || targetItem.meta?.app?.path
        if (path) {
          const res = await transport.send(AppEvents.fileIndex.openInTerminal, { path })
          if (!res?.success) showCoreBoxFooterFeedback(t('corebox.actions.failed'), 'error')
        }
        break
      }
      case 'system-share': {
        const path = targetItem.meta?.file?.path || targetItem.meta?.app?.path
        if (path) {
          const res = await transport.send(AppEvents.fileIndex.systemShare, { path })
          if (!res?.success) showCoreBoxFooterFeedback(t('corebox.actions.failed'), 'error')
        }
        break
      }
      case 'copy-file': {
        const path = targetItem.meta?.file?.path || targetItem.meta?.app?.path
        if (path) {
          try {
            await transport.send(ClipboardEvents.write, {
              files: [path]
            })
            showCoreBoxFooterFeedback(t('corebox.copied'))
          } catch {
            showCoreBoxFooterFeedback(t('corebox.actions.failed'), 'error')
          }
        }
        break
      }
      case 'copy-to':
      case 'move-to':
      case 'move-to-trash': {
        const sourcePath = targetItem.meta?.file?.path
        if (!sourcePath) {
          showCoreBoxFooterFeedback(t('corebox.actions.failed'), 'error')
          break
        }
        const action =
          actionId === 'copy-to' ? 'copy-to' : actionId === 'move-to' ? 'move-to' : 'trash'
        try {
          const response = await transport.send(AppEvents.system.fileAction, { sourcePath, action })
          if (response?.success) {
            const feedbackKey =
              action === 'copy-to'
                ? 'corebox.actions.fileCopied'
                : action === 'move-to'
                  ? 'corebox.actions.fileMoved'
                  : 'corebox.actions.fileTrashed'
            showCoreBoxFooterFeedback(t(feedbackKey))
            await refreshSearch?.({ force: true, preserveSelection: true })
          } else if (response?.partial) {
            showCoreBoxFooterFeedback(t('corebox.actions.filePartiallyMoved'), 'error')
          } else if (!response?.canceled) {
            showCoreBoxFooterFeedback(t('corebox.actions.failed'), 'error')
          }
        } catch {
          showCoreBoxFooterFeedback(t('corebox.actions.failed'), 'error')
        }
        break
      }
      case COREBOX_FLOW_TRANSFER_ACTION_ID:
        // The ⌘K card opens its Flow page itself; the action reaches CoreBox only once a target is
        if (flow) await dispatchFlow?.(targetItem, flow)
        else actionPanelLog.debug('Transfer action without a Flow target', { actionId })
        break
      case 'open-settings': {
        // Settings live in the main window, which main reveals and routes; CoreBox then hides so
        // the reveal is what the user sees. Asked for first, so the reveal is already in flight
        // when the search window goes away.
        const opened = await transport
          .send(AppEvents.window.openSettings, undefined)
          .catch(() => false)
        if (!opened) actionPanelLog.error('Settings destination unavailable')
        await transport.send(CoreBoxEvents.ui.hide, undefined).catch(() => {})
        break
      }
      case COREBOX_SCREENSHOT_TRANSLATE_ACTION_ID: {
        const response = await transport.send(coreBoxImageTranslateEvent, {
          item: JSON.parse(JSON.stringify(targetItem)),
          targetLang: 'zh'
        })
        if (response?.success) {
          showCoreBoxFooterFeedback(t('corebox.imageTranslated'))
        } else {
          showCoreBoxFooterFeedback(response?.error || t('corebox.imageTranslateFailed'), 'error')
        }
        break
      }
      case COREBOX_SCREENSHOT_TRANSLATE_PIN_ACTION_ID: {
        const response = await transport.send(coreBoxImageTranslateEvent, {
          item: JSON.parse(JSON.stringify(targetItem)),
          targetLang: 'zh',
          openPinWindow: true
        })
        if (response?.success) {
          showCoreBoxFooterFeedback(t('corebox.imageTranslatePinned'))
        } else {
          showCoreBoxFooterFeedback(response?.error || t('corebox.imageTranslateFailed'), 'error')
        }
        break
      }
      default:
        if (itemAction?.type === 'navigate') {
          const path = getActionPayloadString(itemAction.payload, 'path')
          if (path) {
            navigate?.(path)
            return
          }
        }
        if (itemAction?.type === 'copy') {
          const value =
            getActionPayloadString(itemAction.payload, 'value') ||
            getActionPayloadString(itemAction.payload, 'text') ||
            targetItem.render?.basic?.title ||
            ''
          if (value) {
            await transport.send(ClipboardEvents.write, {
              type: 'text',
              value
            })
            showCoreBoxFooterFeedback(t('corebox.copied'))
            return
          }
        }
        if (itemAction?.type === 'open') {
          const target =
            getActionPayloadString(itemAction.payload, 'path') ||
            getActionPayloadString(itemAction.payload, 'url') ||
            getItemOpenTarget(targetItem)
          if (target) {
            if (/^https?:\/\//i.test(target)) {
              await appSdk.openExternal(target)
            } else if (targetItem.kind === 'app') {
              await appSdk.openApp({ path: target })
            } else {
              await appSdk.showInFolder(target)
            }
            return
          }
        }
        if (itemAction?.type === 'execute') {
          const activationState = await transport.send(CoreBoxEvents.item.execute, {
            item: JSON.parse(JSON.stringify(targetItem)),
            actionId
          })
          applyActivationState(activationState)
          return
        }
        devLog('[useActionPanel] Fallback execute for MetaOverlay action:', actionId, targetItem.id)
        try {
          const activationState = await transport.send(CoreBoxEvents.item.execute, {
            item: JSON.parse(JSON.stringify(targetItem)),
            actionId
          })
          applyActivationState(activationState)
        } catch (error) {
          devLog('[useActionPanel] Fallback execute failed:', error)
          showCoreBoxFooterFeedback(t('corebox.actionUnsupported'), 'error')
        }
        break
    }
  }

  function applyActivationState(state: unknown): void {
    if (!onActivationState) return
    onActivationState(normalizeActivationState(state))
  }

  function normalizeActivationState(state: unknown): IProviderActivate[] | null {
    if (!state) return null
    if (Array.isArray(state)) return state.length > 0 ? (state as IProviderActivate[]) : null
    if (typeof state !== 'object') return null

    const activeProviders = (state as { activeProviders?: unknown }).activeProviders
    if (!Array.isArray(activeProviders) || activeProviders.length === 0) return null

    const activations = activeProviders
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

    return activations.length > 0 ? activations : null
  }

  /**
   * Runs an action nothing awaits: one chosen in the ⌘K panel (relayed by main) or a result-list
   * shortcut. A failure the action does not report itself would otherwise surface as an unhandled
   * rejection with nothing on screen, so it is logged and the footer says the action failed.
   */
  function runUnawaitedAction(
    actionId: string,
    targetItem: TuffItem,
    flow?: MetaFlowSelection
  ): void {
    void executeAction(actionId, targetItem, flow).catch((error: unknown) => {
      // The action id and a projected code only: a raw error can carry the item's path.
      actionPanelLog.error('Action failed', { actionId, code: resolveErrorCode(error) })
      showCoreBoxFooterFeedback(t('corebox.actions.failed'), 'error')
    })
  }

  // MetaOverlay (⌘K) routes built-in and item actions back to the CoreBox
  // renderer through this channel, the transfer with the Flow target picked on the card.
  const metaOverlayActionHandler = (data: {
    actionId?: string
    item?: TuffItem
    flow?: MetaFlowSelection
  }) => {
    if (!data?.item || !data.actionId) return
    runUnawaitedAction(data.actionId, data.item, readFlowSelection(data.flow))
  }
  if (registerListeners) {
    const unregMetaOverlayAction = transport.on(
      CoreBoxEvents.metaOverlay.itemAction,
      metaOverlayActionHandler
    )

    // The same actions, from a shortcut pressed in the result list with the panel closed.
    const resultListActionHandler = (event: Event): void => {
      const detail = (event as CustomEvent<CoreBoxMetaActionEventDetail>).detail
      if (!detail?.item || !detail.actionId) return
      runUnawaitedAction(detail.actionId, detail.item)
    }
    window.addEventListener(COREBOX_META_ACTION_EVENT, resultListActionHandler)

    onBeforeUnmount(() => {
      unregMetaOverlayAction()
      window.removeEventListener(COREBOX_META_ACTION_EVENT, resultListActionHandler)
    })
  }

  return {
    executeAction,
    handleMetaOverlayAction: metaOverlayActionHandler
  }
}
