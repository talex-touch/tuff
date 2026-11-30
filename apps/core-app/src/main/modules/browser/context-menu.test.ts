import type { TuffEvent } from '@talex-touch/utils/transport/main'
import type {
  BrowserWindow,
  ContextMenuParams,
  MenuItemConstructorOptions,
  WebContents
} from 'electron'
import { EventEmitter } from 'node:events'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { describe, expect, it, vi } from 'vitest'
import enUS from '../../../renderer/src/modules/lang/en-US.json'
import zhCN from '../../../renderer/src/modules/lang/zh-CN.json'
import {
  attachBrowserGuestContextMenu,
  buildBrowserGuestContextMenuTemplate,
  buildBrowserSelectionAiQuery,
  DEFAULT_BROWSER_CONTEXT_MENU_LABELS,
  dispatchBrowserSelectionToCoreBox,
  MAX_BROWSER_SELECTION_LENGTH,
  resolveBrowserContextMenuLabels,
  sanitizeBrowserSelectionText,
  type BrowserSelectionAiAction
} from './context-menu'

function createFakeWebContents(options?: {
  destroyed?: boolean
  canGoBack?: boolean
  canGoForward?: boolean
}) {
  let destroyed = options?.destroyed ?? false
  let canGoBack = options?.canGoBack ?? false
  let canGoForward = options?.canGoForward ?? false
  const emitter = new EventEmitter()
  const wc = Object.assign(emitter, {
    isDestroyed: () => destroyed,
    setDestroyed: (value: boolean) => {
      destroyed = value
    },
    setHistory: (next: { canGoBack?: boolean; canGoForward?: boolean }) => {
      if (next.canGoBack !== undefined) canGoBack = next.canGoBack
      if (next.canGoForward !== undefined) canGoForward = next.canGoForward
    },
    cut: vi.fn(),
    copy: vi.fn(),
    paste: vi.fn(),
    selectAll: vi.fn(),
    reload: vi.fn(),
    navigationHistory: {
      canGoBack: vi.fn(() => canGoBack),
      canGoForward: vi.fn(() => canGoForward),
      goBack: vi.fn(),
      goForward: vi.fn()
    }
  })
  return wc
}

function createFakeOwner(destroyed = false) {
  let isOwnerDestroyed = destroyed
  return {
    isDestroyed: () => isOwnerDestroyed,
    setDestroyed: (value: boolean) => {
      isOwnerDestroyed = value
    }
  }
}

function findMenuItem(
  template: MenuItemConstructorOptions[],
  id: string
): MenuItemConstructorOptions | undefined {
  return template.find((item) => item.id === id)
}

function invokeClick(item: MenuItemConstructorOptions | undefined): void {
  expect(item).toBeDefined()
  expect(typeof item?.click).toBe('function')
  item!.click!(undefined as never, undefined as never, undefined as never)
}

function lookupCatalog(catalog: Record<string, unknown>, key: string): string {
  let cursor: unknown = catalog
  for (const segment of key.split('.')) {
    if (!cursor || typeof cursor !== 'object' || !(segment in cursor)) return key
    cursor = (cursor as Record<string, unknown>)[segment]
  }
  return typeof cursor === 'string' ? cursor : key
}

function assertCleanSeparators(template: MenuItemConstructorOptions[]): void {
  expect(template.length).toBeGreaterThan(0)
  expect(template[0]?.type).not.toBe('separator')
  expect(template[template.length - 1]?.type).not.toBe('separator')
  for (let index = 1; index < template.length; index += 1) {
    if (template[index]?.type === 'separator') {
      expect(template[index - 1]?.type).not.toBe('separator')
    }
  }
}

describe('browser guest context menu', () => {
  describe('selection sanitization and length boundaries', () => {
    it('returns empty string for non-string, empty, whitespace-only, and control-only inputs', () => {
      expect(sanitizeBrowserSelectionText(undefined)).toBe('')
      expect(sanitizeBrowserSelectionText(null)).toBe('')
      expect(sanitizeBrowserSelectionText(42)).toBe('')
      expect(sanitizeBrowserSelectionText('')).toBe('')
      expect(sanitizeBrowserSelectionText('   \t\r\n   ')).toBe('')
      expect(sanitizeBrowserSelectionText('\u0000\u0007\u001F\u007F')).toBe('')
      expect(sanitizeBrowserSelectionText('hello', 0)).toBe('')
      expect(sanitizeBrowserSelectionText('hello', -5)).toBe('')
      expect(sanitizeBrowserSelectionText('hello', Number.NaN)).toBe('')
    })

    it('strips unsafe ASCII control characters and collapses multi-line whitespace', () => {
      expect(sanitizeBrowserSelectionText('  Hello\r\n\tworld\u0000!\u0007  ')).toBe('Hello world!')
      expect(buildBrowserSelectionAiQuery('explain', 'const x = 1;\nconst y = 2;')).toBe(
        'explain const x = 1; const y = 2;'
      )
      expect(buildBrowserSelectionAiQuery('translate', '  Bonjour\n\tle monde  ')).toBe(
        'translate Bonjour le monde'
      )
      expect(buildBrowserSelectionAiQuery('explain', '   \n\t  ')).toBe('')
    })

    it('enforces exact n-1, n, and n+1 truncation boundaries at MAX_BROWSER_SELECTION_LENGTH', () => {
      const n = MAX_BROWSER_SELECTION_LENGTH
      const below = 'a'.repeat(n - 1)
      const exact = 'b'.repeat(n)
      const above = 'c'.repeat(n + 1)

      expect(sanitizeBrowserSelectionText(below)).toBe(below)
      expect(sanitizeBrowserSelectionText(below)).toHaveLength(n - 1)

      expect(sanitizeBrowserSelectionText(exact)).toBe(exact)
      expect(sanitizeBrowserSelectionText(exact)).toHaveLength(n)

      const truncated = sanitizeBrowserSelectionText(above)
      expect(truncated).toBe('c'.repeat(n))
      expect(truncated).toHaveLength(n)
    })

    it('avoids splitting UTF-16 surrogate pairs and trims dangling space at the boundary', () => {
      const n = MAX_BROWSER_SELECTION_LENGTH
      const withSurrogateAtEdge = `${'a'.repeat(n - 1)}😀`
      const sanitizedSurrogate = sanitizeBrowserSelectionText(withSurrogateAtEdge)
      expect(sanitizedSurrogate).toHaveLength(n - 1)
      expect(sanitizedSurrogate).toBe('a'.repeat(n - 1))

      const withSpaceAtEdge = `${'a'.repeat(n - 1)} b`
      const sanitizedSpace = sanitizeBrowserSelectionText(withSpaceAtEdge)
      expect(sanitizedSpace).toBe('a'.repeat(n - 1))
    })
  })

  describe('normal selection dispatch (explain + translate) and standard actions', () => {
    it('shows Explain and Translate items for non-empty selection and dispatches through CoreBox', async () => {
      const wc = createFakeWebContents({ canGoBack: true, canGoForward: false })
      const owner = createFakeOwner()
      const popups: MenuItemConstructorOptions[][] = []
      const actions: Array<{ action: BrowserSelectionAiAction; text: string }> = []

      const coreBoxWebContents = createFakeWebContents()
      const coreBoxWindow = {
        window: {
          isDestroyed: () => false,
          webContents: coreBoxWebContents as unknown as WebContents
        } as unknown as BrowserWindow
      }
      const triggerCoreBox = vi.fn(() => true)
      const notifyTo = vi.fn(
        <TReq>(_wc: WebContents, _event: TuffEvent<TReq, void>, _payload: TReq) => true
      )

      const dispose = attachBrowserGuestContextMenu({
        webContents: wc as unknown as WebContents,
        owner: owner as unknown as BrowserWindow,
        popupMenu: (template) => popups.push(template),
        onSelectionAiAction: async (action, selectionText) => {
          actions.push({ action, text: selectionText })
          await dispatchBrowserSelectionToCoreBox(action, selectionText, {
            triggerCoreBox,
            getCoreBoxWindow: () => coreBoxWindow,
            notifyTo
          })
        }
      })

      const event = { preventDefault: vi.fn() }
      wc.emit('context-menu', event, {
        selectionText: '  Quantum\ncomputing  ',
        isEditable: false,
        editFlags: { canCopy: true, canSelectAll: true }
      } as ContextMenuParams)

      expect(event.preventDefault).toHaveBeenCalledTimes(1)
      expect(popups).toHaveLength(1)
      const template = popups[0]!
      assertCleanSeparators(template)

      const explainItem = findMenuItem(template, 'browser-ai-explain')
      const translateItem = findMenuItem(template, 'browser-ai-translate')
      const copyItem = findMenuItem(template, 'browser-copy')
      const backItem = findMenuItem(template, 'browser-back')
      const forwardItem = findMenuItem(template, 'browser-forward')
      const reloadItem = findMenuItem(template, 'browser-reload')

      expect(explainItem?.label).toBe(DEFAULT_BROWSER_CONTEXT_MENU_LABELS.explainWithAi)
      expect(translateItem?.label).toBe(DEFAULT_BROWSER_CONTEXT_MENU_LABELS.translateWithAi)
      expect(copyItem?.enabled).toBe(true)
      expect(backItem?.enabled).toBe(true)
      expect(forwardItem?.enabled).toBe(false)
      expect(reloadItem?.enabled).toBe(true)

      invokeClick(explainItem)
      invokeClick(translateItem)
      await Promise.resolve()

      expect(actions).toEqual([
        { action: 'explain', text: 'Quantum computing' },
        { action: 'translate', text: 'Quantum computing' }
      ])
      expect(triggerCoreBox).toHaveBeenCalledTimes(2)
      expect(notifyTo).toHaveBeenNthCalledWith(
        1,
        coreBoxWebContents,
        CoreBoxEvents.input.setQuery,
        { value: 'explain Quantum computing' }
      )
      expect(notifyTo).toHaveBeenNthCalledWith(
        2,
        coreBoxWebContents,
        CoreBoxEvents.input.setQuery,
        { value: 'translate Quantum computing' }
      )

      invokeClick(copyItem)
      invokeClick(findMenuItem(template, 'browser-select-all'))
      invokeClick(backItem)
      invokeClick(reloadItem)
      expect(wc.copy).toHaveBeenCalledTimes(1)
      expect(wc.selectAll).toHaveBeenCalledTimes(1)
      expect(wc.navigationHistory.goBack).toHaveBeenCalledTimes(1)
      expect(wc.reload).toHaveBeenCalledTimes(1)

      dispose()
      expect(wc.listenerCount('context-menu')).toBe(0)
    })

    it('includes Cut/Copy/Paste/Select All cleanly inside editable fields', () => {
      const wc = createFakeWebContents({ canGoBack: false, canGoForward: true })
      const owner = createFakeOwner()

      const template = buildBrowserGuestContextMenuTemplate({
        webContents: wc as unknown as WebContents,
        owner: owner as unknown as BrowserWindow,
        params: {
          selectionText: 'editable text',
          isEditable: true,
          editFlags: {
            canUndo: false,
            canRedo: false,
            canCut: true,
            canCopy: true,
            canPaste: true,
            canDelete: true,
            canSelectAll: true,
            canEditRichly: false
          }
        },
        onSelectionAiAction: vi.fn()
      })

      assertCleanSeparators(template)
      expect(findMenuItem(template, 'browser-ai-explain')).toBeDefined()
      expect(findMenuItem(template, 'browser-ai-translate')).toBeDefined()
      expect(findMenuItem(template, 'browser-cut')?.enabled).toBe(true)
      expect(findMenuItem(template, 'browser-copy')?.enabled).toBe(true)
      expect(findMenuItem(template, 'browser-paste')?.enabled).toBe(true)
      expect(findMenuItem(template, 'browser-select-all')?.enabled).toBe(true)

      invokeClick(findMenuItem(template, 'browser-cut'))
      invokeClick(findMenuItem(template, 'browser-paste'))
      invokeClick(findMenuItem(template, 'browser-forward'))
      expect(wc.cut).toHaveBeenCalledTimes(1)
      expect(wc.paste).toHaveBeenCalledTimes(1)
      expect(wc.navigationHistory.goForward).toHaveBeenCalledTimes(1)
    })

    it('resolves localized labels from CoreApp en-US and zh-CN catalogs and falls back on missing keys', () => {
      const enLabels = resolveBrowserContextMenuLabels((key) =>
        lookupCatalog(enUS as Record<string, unknown>, key)
      )
      expect(enLabels).toEqual({
        explainWithAi: 'AI Explain',
        translateWithAi: 'AI Translate',
        cut: 'Cut',
        copy: 'Copy',
        paste: 'Paste',
        selectAll: 'Select All',
        back: 'Back',
        forward: 'Forward',
        reload: 'Reload'
      })

      const zhLabels = resolveBrowserContextMenuLabels((key) =>
        lookupCatalog(zhCN as Record<string, unknown>, key)
      )
      expect(zhLabels).toEqual({
        explainWithAi: 'AI 解释',
        translateWithAi: 'AI 翻译',
        cut: '剪切',
        copy: '拷贝',
        paste: '粘贴',
        selectAll: '全选',
        back: '后退',
        forward: '前进',
        reload: '刷新'
      })

      const fallbackLabels = resolveBrowserContextMenuLabels((key) => key)
      expect(fallbackLabels).toEqual(DEFAULT_BROWSER_CONTEXT_MENU_LABELS)
    })

    it('creates the CoreBox window lazily via ensureCoreBoxWindow when not yet cached', async () => {
      const coreBoxWebContents = createFakeWebContents()
      const ensured = {
        window: {
          isDestroyed: () => false,
          webContents: coreBoxWebContents as unknown as WebContents
        } as unknown as BrowserWindow
      }
      const ensureCoreBoxWindow = vi.fn(async () => ensured)
      const notifyTo = vi.fn(() => true)

      const delivered = await dispatchBrowserSelectionToCoreBox('translate', 'hello world', {
        triggerCoreBox: () => true,
        getCoreBoxWindow: () => undefined,
        ensureCoreBoxWindow,
        notifyTo
      })

      expect(delivered).toBe(true)
      expect(ensureCoreBoxWindow).toHaveBeenCalledTimes(1)
      expect(notifyTo).toHaveBeenCalledWith(coreBoxWebContents, CoreBoxEvents.input.setQuery, {
        value: 'translate hello world'
      })
    })
  })

  describe('empty and whitespace selections (no AI items)', () => {
    it('omits AI items for empty, whitespace-only, or control-only selection text', async () => {
      const wc = createFakeWebContents()
      const owner = createFakeOwner()
      const onSelectionAiAction = vi.fn()

      for (const selectionText of ['', '   ', '\n\t\r', '\u0000\u001F']) {
        const template = buildBrowserGuestContextMenuTemplate({
          webContents: wc as unknown as WebContents,
          owner: owner as unknown as BrowserWindow,
          params: { selectionText, isEditable: false },
          onSelectionAiAction
        })
        assertCleanSeparators(template)
        expect(findMenuItem(template, 'browser-ai-explain')).toBeUndefined()
        expect(findMenuItem(template, 'browser-ai-translate')).toBeUndefined()
        expect(findMenuItem(template, 'browser-copy')).toBeUndefined()
        expect(findMenuItem(template, 'browser-select-all')).toBeDefined()
        expect(findMenuItem(template, 'browser-reload')).toBeDefined()
      }

      const triggerCoreBox = vi.fn(() => true)
      const notifyTo = vi.fn(() => true)
      const delivered = await dispatchBrowserSelectionToCoreBox('explain', '  \n\t  ', {
        triggerCoreBox,
        getCoreBoxWindow: () => undefined,
        notifyTo
      })
      expect(delivered).toBe(false)
      expect(triggerCoreBox).not.toHaveBeenCalled()
      expect(notifyTo).not.toHaveBeenCalled()
    })

    it('fails closed by omitting AI items when no AI dispatcher is provided', () => {
      const wc = createFakeWebContents()
      const owner = createFakeOwner()

      const template = buildBrowserGuestContextMenuTemplate({
        webContents: wc as unknown as WebContents,
        owner: owner as unknown as BrowserWindow,
        params: { selectionText: 'non-empty text', isEditable: false }
      })

      assertCleanSeparators(template)
      expect(findMenuItem(template, 'browser-ai-explain')).toBeUndefined()
      expect(findMenuItem(template, 'browser-ai-translate')).toBeUndefined()
      expect(findMenuItem(template, 'browser-copy')).toBeDefined()
    })
  })

  describe('destroyed webContents, lifecycle guards, and fail-closed errors', () => {
    it('ignores context-menu events when webContents, owner, or guest generation is no longer live', () => {
      const wc = createFakeWebContents({ destroyed: true })
      const owner = createFakeOwner()
      const popupMenu = vi.fn()

      const disposeDestroyedWc = attachBrowserGuestContextMenu({
        webContents: wc as unknown as WebContents,
        owner: owner as unknown as BrowserWindow,
        popupMenu,
        onSelectionAiAction: vi.fn()
      })
      const eventA = { preventDefault: vi.fn() }
      wc.emit('context-menu', eventA, { selectionText: 'selected' } as ContextMenuParams)
      expect(eventA.preventDefault).not.toHaveBeenCalled()
      expect(popupMenu).not.toHaveBeenCalled()
      disposeDestroyedWc()

      const liveWc = createFakeWebContents({ destroyed: false })
      owner.setDestroyed(true)
      const disposeDestroyedOwner = attachBrowserGuestContextMenu({
        webContents: liveWc as unknown as WebContents,
        owner: owner as unknown as BrowserWindow,
        popupMenu,
        onSelectionAiAction: vi.fn()
      })
      liveWc.emit('context-menu', { preventDefault: vi.fn() }, {
        selectionText: 'selected'
      } as ContextMenuParams)
      expect(popupMenu).not.toHaveBeenCalled()
      disposeDestroyedOwner()

      owner.setDestroyed(false)
      const disposeStaleGuest = attachBrowserGuestContextMenu({
        webContents: liveWc as unknown as WebContents,
        owner: owner as unknown as BrowserWindow,
        isCurrent: () => false,
        popupMenu,
        onSelectionAiAction: vi.fn()
      })
      liveWc.emit('context-menu', { preventDefault: vi.fn() }, {
        selectionText: 'selected'
      } as ContextMenuParams)
      expect(popupMenu).not.toHaveBeenCalled()
      disposeStaleGuest()
    })

    it('drops menu clicks safely if webContents is destroyed after the menu opens', () => {
      const wc = createFakeWebContents({ canGoBack: true, canGoForward: true })
      const owner = createFakeOwner()
      const onSelectionAiAction = vi.fn()
      const popups: MenuItemConstructorOptions[][] = []

      const dispose = attachBrowserGuestContextMenu({
        webContents: wc as unknown as WebContents,
        owner: owner as unknown as BrowserWindow,
        popupMenu: (template) => popups.push(template),
        onSelectionAiAction
      })

      wc.emit('context-menu', { preventDefault: vi.fn() }, {
        selectionText: 'stale selection',
        isEditable: true,
        editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true }
      } as ContextMenuParams)
      expect(popups).toHaveLength(1)

      wc.setDestroyed(true)

      const template = popups[0]!
      invokeClick(findMenuItem(template, 'browser-ai-explain'))
      invokeClick(findMenuItem(template, 'browser-ai-translate'))
      invokeClick(findMenuItem(template, 'browser-cut'))
      invokeClick(findMenuItem(template, 'browser-copy'))
      invokeClick(findMenuItem(template, 'browser-paste'))
      invokeClick(findMenuItem(template, 'browser-select-all'))
      invokeClick(findMenuItem(template, 'browser-back'))
      invokeClick(findMenuItem(template, 'browser-forward'))
      invokeClick(findMenuItem(template, 'browser-reload'))

      expect(onSelectionAiAction).not.toHaveBeenCalled()
      expect(wc.cut).not.toHaveBeenCalled()
      expect(wc.copy).not.toHaveBeenCalled()
      expect(wc.paste).not.toHaveBeenCalled()
      expect(wc.selectAll).not.toHaveBeenCalled()
      expect(wc.navigationHistory.goBack).not.toHaveBeenCalled()
      expect(wc.navigationHistory.goForward).not.toHaveBeenCalled()
      expect(wc.reload).not.toHaveBeenCalled()

      dispose()
      // Idempotent second dispose call must not throw.
      dispose()
      expect(wc.listenerCount('context-menu')).toBe(0)
    })

    it('catches both synchronous throws and async rejections from AI action handlers fail-closed', async () => {
      const wc = createFakeWebContents()
      const owner = createFakeOwner()
      const syncError = new Error('sync boom')
      const asyncError = new Error('async boom')
      const errors: Array<{ action: BrowserSelectionAiAction; error: unknown }> = []
      const popups: MenuItemConstructorOptions[][] = []

      const dispose = attachBrowserGuestContextMenu({
        webContents: wc as unknown as WebContents,
        owner: owner as unknown as BrowserWindow,
        popupMenu: (template) => popups.push(template),
        onSelectionAiAction: (action) => {
          if (action === 'explain') throw syncError
          return Promise.reject(asyncError)
        },
        onError: (action, error) => {
          errors.push({ action, error })
        }
      })

      wc.emit('context-menu', { preventDefault: vi.fn() }, {
        selectionText: 'faulty dispatch'
      } as ContextMenuParams)

      expect(() => invokeClick(findMenuItem(popups[0]!, 'browser-ai-explain'))).not.toThrow()
      expect(() => invokeClick(findMenuItem(popups[0]!, 'browser-ai-translate'))).not.toThrow()
      await Promise.resolve()
      await Promise.resolve()

      expect(errors).toEqual([
        { action: 'explain', error: syncError },
        { action: 'translate', error: asyncError }
      ])
      dispose()
    })

    it('catches popupMenu and resolveLabels errors fail-closed without escaping event dispatch', () => {
      const wc = createFakeWebContents()
      const owner = createFakeOwner()
      const labelError = new Error('label failed')
      const popupError = new Error('popup failed')
      const menuErrors: unknown[] = []

      const dispose = attachBrowserGuestContextMenu({
        webContents: wc as unknown as WebContents,
        owner: owner as unknown as BrowserWindow,
        resolveLabels: () => {
          throw labelError
        },
        popupMenu: () => {
          throw popupError
        },
        onSelectionAiAction: vi.fn(),
        onMenuError: (error) => {
          menuErrors.push(error)
        }
      })

      expect(() =>
        wc.emit('context-menu', { preventDefault: vi.fn() }, {
          selectionText: 'selected'
        } as ContextMenuParams)
      ).not.toThrow()

      expect(menuErrors).toEqual([labelError, popupError])
      dispose()
    })

    it('returns false when CoreBox admission is blocked or target window/webContents is destroyed', async () => {
      const notifyTo = vi.fn(() => true)
      const ensureCoreBoxWindow = vi.fn(async () => undefined)

      expect(
        await dispatchBrowserSelectionToCoreBox('explain', 'blocked by onboarding', {
          triggerCoreBox: () => false,
          getCoreBoxWindow: () => undefined,
          ensureCoreBoxWindow,
          notifyTo
        })
      ).toBe(false)
      expect(ensureCoreBoxWindow).not.toHaveBeenCalled()
      expect(notifyTo).not.toHaveBeenCalled()

      const destroyedWindow = {
        window: {
          isDestroyed: () => true,
          webContents: createFakeWebContents() as unknown as WebContents
        } as unknown as BrowserWindow
      }
      expect(
        await dispatchBrowserSelectionToCoreBox('translate', 'destroyed window', {
          triggerCoreBox: () => true,
          getCoreBoxWindow: () => destroyedWindow,
          ensureCoreBoxWindow: async () => destroyedWindow,
          notifyTo
        })
      ).toBe(false)
      expect(notifyTo).not.toHaveBeenCalled()

      const destroyedContents = createFakeWebContents({ destroyed: true })
      const liveWinDeadWc = {
        window: {
          isDestroyed: () => false,
          webContents: destroyedContents as unknown as WebContents
        } as unknown as BrowserWindow
      }
      expect(
        await dispatchBrowserSelectionToCoreBox('explain', 'destroyed webContents', {
          triggerCoreBox: () => true,
          getCoreBoxWindow: () => liveWinDeadWc,
          notifyTo
        })
      ).toBe(false)
      expect(notifyTo).not.toHaveBeenCalled()

      const liveContents = createFakeWebContents({ destroyed: false })
      const liveWin = {
        window: {
          isDestroyed: () => false,
          webContents: liveContents as unknown as WebContents
        } as unknown as BrowserWindow
      }
      expect(
        await dispatchBrowserSelectionToCoreBox('explain', 'rejected delivery', {
          triggerCoreBox: () => true,
          getCoreBoxWindow: () => liveWin,
          notifyTo: () => false
        })
      ).toBe(false)
    })
  })
})
