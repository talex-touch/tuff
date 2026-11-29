import type { TuffEvent } from '@talex-touch/utils/transport/main'
import type {
  BrowserWindow,
  ContextMenuParams,
  MenuItemConstructorOptions,
  WebContents
} from 'electron'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'

/** Maximum UTF-16 length forwarded from a browser guest selection into a CoreBox AI query. */
export const MAX_BROWSER_SELECTION_LENGTH = 4000

export type BrowserSelectionAiAction = 'explain' | 'translate'

export type BrowserSelectionAiActionHandler = (
  action: BrowserSelectionAiAction,
  selectionText: string
) => void | Promise<void>

export interface BrowserContextMenuLabels {
  explainWithAi: string
  translateWithAi: string
  cut: string
  copy: string
  paste: string
  selectAll: string
  back: string
  forward: string
  reload: string
}

export const DEFAULT_BROWSER_CONTEXT_MENU_LABELS: Readonly<BrowserContextMenuLabels> = {
  explainWithAi: 'Explain with Tuff AI',
  translateWithAi: 'Translate with Tuff AI',
  cut: 'Cut',
  copy: 'Copy',
  paste: 'Paste',
  selectAll: 'Select All',
  back: 'Back',
  forward: 'Forward',
  reload: 'Reload'
}

export interface BrowserGuestContextMenuOptions {
  /** Native menu popup adapter (isolated at the Electron boundary for sealed unit testing). */
  popupMenu: (template: MenuItemConstructorOptions[], owner: BrowserWindow) => void
  /** Dispatches Explain / Translate actions through the host CoreBox AI pathway. */
  onSelectionAiAction?: BrowserSelectionAiActionHandler
  /** Resolves localized labels on each menu open so locale switches take effect immediately. */
  resolveLabels?: () => Partial<BrowserContextMenuLabels>
  /** Optional upper bound override for selection text length (defaults to 4000). */
  maxSelectionLength?: number
  /** Fail-closed observer for errors thrown or rejected by AI action dispatch. */
  onError?: (action: BrowserSelectionAiAction, error: unknown) => void
  /** Fail-closed observer for native menu popup failures. */
  onMenuError?: (error: unknown) => void
}

export interface BuildBrowserGuestContextMenuOptions {
  webContents: WebContents
  owner: BrowserWindow
  params: Partial<ContextMenuParams>
  isCurrent?: () => boolean
  onSelectionAiAction?: BrowserSelectionAiActionHandler
  labels?: Partial<BrowserContextMenuLabels>
  maxSelectionLength?: number
  onError?: (action: BrowserSelectionAiAction, error: unknown) => void
}

export interface AttachBrowserGuestContextMenuOptions extends BrowserGuestContextMenuOptions {
  webContents: WebContents
  owner: BrowserWindow
  isCurrent?: () => boolean
}

export interface CoreBoxSelectionDispatchDeps {
  /** Opens/focuses CoreBox via `coreBoxManager.trigger(true, ...)` while respecting admission gates. */
  triggerCoreBox: () => boolean
  /** Returns the current CoreBox TouchWindow if already created. */
  getCoreBoxWindow: () => { window: BrowserWindow } | undefined
  /** Ensures a CoreBox window exists if the cached instance was destroyed or not yet prewarmed. */
  ensureCoreBoxWindow?: () => Promise<{ window: BrowserWindow } | undefined>
  /** Fire-and-forget owner-directed transport notification (`notifyTo`, never RPC `sendTo`). */
  notifyTo: <TReq>(webContents: WebContents, event: TuffEvent<TReq, void>, payload: TReq) => boolean
}

// Strip NUL and non-whitespace ASCII control characters while preserving tabs/newlines for whitespace collapse.
// eslint-disable-next-line no-control-regex
const UNSAFE_CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

/**
 * Normalizes and bounds untrusted web selection text before passing it to CoreBox's single-line
 * query input. Returns `''` for empty, whitespace-only, or control-character-only input.
 */
export function sanitizeBrowserSelectionText(
  raw: unknown,
  maxLength: number = MAX_BROWSER_SELECTION_LENGTH
): string {
  if (typeof raw !== 'string') return ''
  const limit = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : 0
  if (limit === 0) return ''

  const cleaned = raw.replace(UNSAFE_CONTROL_CHARS, '').replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  if (cleaned.length <= limit) return cleaned

  let end = limit
  // Never slice between a UTF-16 high surrogate and its trailing low surrogate.
  const trailingCodeUnit = cleaned.charCodeAt(end - 1)
  if (trailingCodeUnit >= 0xd800 && trailingCodeUnit <= 0xdbff) {
    end -= 1
  }
  return cleaned.slice(0, end).trimEnd()
}

/**
 * Formats a sanitized web selection into the canonical CoreBox command query recognized by
 * `touch-intelligence` (`explain ...`) and `touch-translation` (`translate ...`).
 */
export function buildBrowserSelectionAiQuery(
  action: BrowserSelectionAiAction,
  selectionText: string,
  maxLength: number = MAX_BROWSER_SELECTION_LENGTH
): string {
  const sanitized = sanitizeBrowserSelectionText(selectionText, maxLength)
  if (!sanitized) return ''
  const prefix = action === 'explain' ? 'explain' : 'translate'
  return `${prefix} ${sanitized}`
}

/**
 * Resolves native context-menu labels using CoreApp's existing i18n keys, falling back cleanly
 * to canonical English strings if a key is unavailable.
 */
export function resolveBrowserContextMenuLabels(
  translate?: (key: string) => string
): BrowserContextMenuLabels {
  if (!translate) return { ...DEFAULT_BROWSER_CONTEXT_MENU_LABELS }
  const pick = (key: string, fallback: string): string => {
    const resolved = translate(key)
    return resolved && resolved !== key ? resolved : fallback
  }
  return {
    explainWithAi: pick(
      'corebox.omniPanel.aiExplain',
      DEFAULT_BROWSER_CONTEXT_MENU_LABELS.explainWithAi
    ),
    translateWithAi: pick(
      'corebox.omniPanel.aiTranslate',
      DEFAULT_BROWSER_CONTEXT_MENU_LABELS.translateWithAi
    ),
    cut: pick('appMenu.cut', DEFAULT_BROWSER_CONTEXT_MENU_LABELS.cut),
    copy: pick('appMenu.copy', DEFAULT_BROWSER_CONTEXT_MENU_LABELS.copy),
    paste: pick('appMenu.paste', DEFAULT_BROWSER_CONTEXT_MENU_LABELS.paste),
    selectAll: pick('appMenu.selectAll', DEFAULT_BROWSER_CONTEXT_MENU_LABELS.selectAll),
    back: pick('browser.back', DEFAULT_BROWSER_CONTEXT_MENU_LABELS.back),
    forward: pick('browser.forward', DEFAULT_BROWSER_CONTEXT_MENU_LABELS.forward),
    reload: pick('browser.reload', DEFAULT_BROWSER_CONTEXT_MENU_LABELS.reload)
  }
}

/**
 * Routes a browser selection AI action through the real host CoreBox pathway:
 * triggers CoreBox (honoring onboarding admission gates), ensures a live CoreBox window,
 * and pushes `CoreBoxEvents.input.setQuery` via owner-directed fire-and-forget `notifyTo`.
 */
export async function dispatchBrowserSelectionToCoreBox(
  action: BrowserSelectionAiAction,
  selectionText: string,
  deps: CoreBoxSelectionDispatchDeps
): Promise<boolean> {
  const query = buildBrowserSelectionAiQuery(action, selectionText)
  if (!query) return false

  const shown = deps.triggerCoreBox()
  if (!shown) return false

  let target = deps.getCoreBoxWindow()
  if (!target || target.window.isDestroyed() || target.window.webContents.isDestroyed()) {
    if (!deps.ensureCoreBoxWindow) return false
    target = await deps.ensureCoreBoxWindow()
  }
  if (!target || target.window.isDestroyed() || target.window.webContents.isDestroyed()) {
    return false
  }

  return deps.notifyTo(target.window.webContents, CoreBoxEvents.input.setQuery, {
    value: query
  })
}

function mergeLabels(overrides?: Partial<BrowserContextMenuLabels>): BrowserContextMenuLabels {
  return {
    ...DEFAULT_BROWSER_CONTEXT_MENU_LABELS,
    ...(overrides ?? {})
  }
}

/**
 * Builds the Electron native context-menu template for a browser guest `WebContentsView`.
 * AI Explain / Translate entries appear only when sanitized `params.selectionText` is non-empty
 * and an AI dispatcher is wired.
 */
export function buildBrowserGuestContextMenuTemplate(
  options: BuildBrowserGuestContextMenuOptions
): MenuItemConstructorOptions[] {
  const {
    webContents,
    owner,
    params,
    isCurrent,
    onSelectionAiAction,
    maxSelectionLength = MAX_BROWSER_SELECTION_LENGTH,
    onError
  } = options

  const isLive = (): boolean =>
    !webContents.isDestroyed() && !owner.isDestroyed() && (!isCurrent || isCurrent())

  if (!isLive()) return []

  const labels = mergeLabels(options.labels)
  const selectionText = sanitizeBrowserSelectionText(params.selectionText, maxSelectionLength)
  const hasSelection = selectionText.length > 0
  const isEditable = params.isEditable === true
  const editFlags = params.editFlags

  const runSafely = (fn: () => void): (() => void) => {
    return () => {
      if (!isLive()) return
      fn()
    }
  }

  const invokeAiAction = (action: BrowserSelectionAiAction): void => {
    if (!onSelectionAiAction || !isLive()) return
    try {
      const result = onSelectionAiAction(action, selectionText)
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).catch((error: unknown) => {
          onError?.(action, error)
        })
      }
    } catch (error) {
      onError?.(action, error)
    }
  }

  const groups: MenuItemConstructorOptions[][] = []

  if (hasSelection && onSelectionAiAction) {
    groups.push([
      {
        id: 'browser-ai-explain',
        label: labels.explainWithAi,
        click: () => invokeAiAction('explain')
      },
      {
        id: 'browser-ai-translate',
        label: labels.translateWithAi,
        click: () => invokeAiAction('translate')
      }
    ])
  }

  const editGroup: MenuItemConstructorOptions[] = []
  if (isEditable) {
    editGroup.push(
      {
        id: 'browser-cut',
        label: labels.cut,
        enabled: editFlags?.canCut === true,
        click: runSafely(() => webContents.cut())
      },
      {
        id: 'browser-copy',
        label: labels.copy,
        enabled: editFlags?.canCopy === true || hasSelection,
        click: runSafely(() => webContents.copy())
      },
      {
        id: 'browser-paste',
        label: labels.paste,
        enabled: editFlags?.canPaste === true,
        click: runSafely(() => webContents.paste())
      },
      {
        id: 'browser-select-all',
        label: labels.selectAll,
        enabled: editFlags?.canSelectAll !== false,
        click: runSafely(() => webContents.selectAll())
      }
    )
  } else {
    if (hasSelection) {
      editGroup.push({
        id: 'browser-copy',
        label: labels.copy,
        enabled: editFlags?.canCopy !== false,
        click: runSafely(() => webContents.copy())
      })
    }
    editGroup.push({
      id: 'browser-select-all',
      label: labels.selectAll,
      enabled: editFlags?.canSelectAll !== false,
      click: runSafely(() => webContents.selectAll())
    })
  }
  if (editGroup.length > 0) groups.push(editGroup)

  const canGoBack = Boolean(webContents.navigationHistory?.canGoBack())
  const canGoForward = Boolean(webContents.navigationHistory?.canGoForward())
  groups.push([
    {
      id: 'browser-back',
      label: labels.back,
      enabled: canGoBack,
      click: runSafely(() => {
        if (webContents.navigationHistory?.canGoBack()) {
          webContents.navigationHistory.goBack()
        }
      })
    },
    {
      id: 'browser-forward',
      label: labels.forward,
      enabled: canGoForward,
      click: runSafely(() => {
        if (webContents.navigationHistory?.canGoForward()) {
          webContents.navigationHistory.goForward()
        }
      })
    },
    {
      id: 'browser-reload',
      label: labels.reload,
      enabled: true,
      click: runSafely(() => webContents.reload())
    }
  ])

  const template: MenuItemConstructorOptions[] = []
  for (let index = 0; index < groups.length; index += 1) {
    if (index > 0) template.push({ type: 'separator' })
    template.push(...groups[index]!)
  }
  return template
}

/**
 * Attaches the guest `context-menu` handler and returns an idempotent disposer for view teardown.
 */
export function attachBrowserGuestContextMenu(
  options: AttachBrowserGuestContextMenuOptions
): () => void {
  const {
    webContents,
    owner,
    isCurrent,
    popupMenu,
    onSelectionAiAction,
    resolveLabels,
    maxSelectionLength,
    onError,
    onMenuError
  } = options

  let disposed = false

  const handleContextMenu = (
    event: { preventDefault?: () => void } | undefined,
    params: ContextMenuParams
  ): void => {
    if (disposed || webContents.isDestroyed() || owner.isDestroyed()) return
    if (isCurrent && !isCurrent()) return

    event?.preventDefault?.()

    let labels: Partial<BrowserContextMenuLabels> | undefined
    try {
      labels = resolveLabels?.()
    } catch (error) {
      onMenuError?.(error)
    }

    const template = buildBrowserGuestContextMenuTemplate({
      webContents,
      owner,
      params: params ?? {},
      isCurrent: () => !disposed && (!isCurrent || isCurrent()),
      onSelectionAiAction,
      labels,
      maxSelectionLength,
      onError
    })
    if (template.length === 0) return

    try {
      popupMenu(template, owner)
    } catch (error) {
      onMenuError?.(error)
    }
  }

  webContents.on('context-menu', handleContextMenu as never)

  return () => {
    if (disposed) return
    disposed = true
    webContents.removeListener('context-menu', handleContextMenu as never)
  }
}
