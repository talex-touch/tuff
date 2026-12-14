import type {
  HandlerContext,
  ITuffTransportMain,
  TuffEvent
} from '@talex-touch/utils/transport/main'
import type { BrowserWorkspaceSettings } from '@talex-touch/utils/common/storage/entity/app-settings'
import type { BrowserProtectionState } from '@talex-touch/utils/transport/sdk/domains/browser'
import type { BrowserWindow } from 'electron'
import type { BrowserPersistedWorkspace } from './workspace-manager'
import { EventEmitter } from 'node:events'
import { BrowserEvents } from '@talex-touch/utils/transport/sdk/domains/browser'
import { afterEach, describe, expect, it } from 'vitest'
import { BrowserAdblockService } from './adblock-service'
import { BrowserDarkModeService } from './dark-mode-service'
import { registerBrowserHandlers } from './handlers'
import { BrowserProtectionController } from './protection-controller'
import { BrowserWorkspaceManager } from './workspace-manager'

type Handler = (payload: unknown, context: HandlerContext) => unknown

class InMemoryTransport {
  private handlers = new Map<object, Handler>()

  on: ITuffTransportMain['on'] = (event, handler) => {
    this.handlers.set(event, handler as Handler)
    return () => {
      this.handlers.delete(event)
    }
  }

  async dispatch<Request, Response>(
    event: TuffEvent<Request, Response>,
    payload: Request,
    context: HandlerContext
  ): Promise<Response> {
    const handler = this.handlers.get(event)
    if (!handler) throw new Error('unregistered event')
    return (await handler(payload, context)) as Response
  }
}

const cleanups: Array<() => Promise<void>> = []

function createHarness() {
  const status = { ownerDestroyed: false, senderDestroyed: false, frameDestroyed: false }
  const frame = { parent: null as object | null, isDestroyed: () => status.frameDestroyed }
  const sender = Object.assign(new EventEmitter(), {
    id: 101,
    mainFrame: frame,
    isDestroyed: () => status.senderDestroyed
  })
  const owner = Object.assign(new EventEmitter(), {
    webContents: sender,
    isDestroyed: () => status.ownerDestroyed,
    isVisible: () => true,
    getContentSize: () => [1000, 700]
  })
  const saved: BrowserPersistedWorkspace[] = []
  const savedProtection: BrowserWorkspaceSettings[] = []
  const protectionNotifications: BrowserProtectionState[] = []
  const adblock = new BrowserAdblockService({ builtInRules: ['||doubleclick.net^'] })
  const darkMode = new BrowserDarkModeService({ isHostDark: () => true })
  const protection = new BrowserProtectionController({
    adblock,
    darkMode,
    countNotifyIntervalMs: 0,
    onPersistSettings: (settings) => {
      savedProtection.push(structuredClone(settings))
    },
    onChanged: (state) => {
      protectionNotifications.push(structuredClone(state))
    }
  })
  const manager = new BrowserWorkspaceManager(
    {
      owner: owner as unknown as BrowserWindow,
      createView: () => {
        throw new Error('hidden workspace must not create native guests')
      },
      persist: async (state) => {
        saved.push(structuredClone(state))
      },
      notify: () => {}
    },
    {
      tabs: [{ id: 'first', url: 'https://one.example/', title: 'One' }],
      activeTabId: 'first',
      recent: [],
      bookmarks: []
    }
  )
  const transport = new InMemoryTransport()
  const unregister = registerBrowserHandlers(
    transport as unknown as ITuffTransportMain,
    owner as unknown as BrowserWindow,
    manager,
    undefined,
    protection
  )
  cleanups.push(async () => {
    unregister()
    protection.dispose()
    darkMode.dispose()
    adblock.dispose()
    await manager.dispose()
  })
  const context = { sender, senderFrame: frame, eventName: '' } as unknown as HandlerContext
  return {
    manager,
    protection,
    saved,
    savedProtection,
    protectionNotifications,
    transport,
    context,
    status,
    frame,
    sender
  }
}

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

describe('browser command sender authority', () => {
  it('allows the owning live top-level renderer to create, reorder, navigate and close real workspace tabs', async () => {
    const { manager, transport, saved, context } = createHarness()
    const created = await transport.dispatch(
      BrowserEvents.createTab,
      { input: 'two.example' },
      context
    )
    const id = created.activeTabId
    expect(created.tabs.find((tab) => tab.id === id)?.url).toBe('https://two.example/')
    const reordered = await transport.dispatch(
      BrowserEvents.moveTab,
      { tabId: id, beforeTabId: 'first' },
      context
    )
    expect(reordered.tabs.map((tab) => tab.id)).toEqual([id, 'first'])
    expect(reordered.activeTabId).toBe(id)
    expect(saved.at(-1)?.tabs.map((tab) => tab.id)).toEqual([id, 'first'])
    const navigated = await transport.dispatch(
      BrowserEvents.navigate,
      { tabId: id, input: 'three.example/path' },
      context
    )
    expect(navigated.tabs.find((tab) => tab.id === id)?.url).toBe('https://three.example/path')
    const closed = await transport.dispatch(BrowserEvents.closeTab, { tabId: id }, context)
    expect(closed.tabs.map((tab) => tab.id)).toEqual(['first'])
    expect(closed.activeTabId).toBe('first')
    expect(saved.at(-1)?.tabs).toEqual([{ id: 'first', url: 'https://one.example/', title: 'One' }])
    expect(await transport.dispatch(BrowserEvents.getState, undefined, context)).toEqual(
      manager.getState()
    )
  })

  it('allows the owning top-level renderer to read and update adblock and smart dark mode protection state', async () => {
    const { transport, context, protection, savedProtection, protectionNotifications } =
      createHarness()

    const initial = await transport.dispatch(BrowserEvents.getProtectionState, undefined, context)
    expect(initial.adblock.enabled).toBe(true)
    expect(initial.darkMode.mode).toBe('auto')

    const disabled = await transport.dispatch(
      BrowserEvents.setAdblockEnabled,
      { enabled: false },
      context
    )
    expect(disabled.adblock.enabled).toBe(false)
    expect(disabled.revision).toBeGreaterThan(initial.revision)

    const hostPaused = await transport.dispatch(
      BrowserEvents.toggleAdblockHost,
      { host: 'News.Example.com', disabled: true },
      context
    )
    expect(hostPaused.adblock.disabledHosts).toEqual(['news.example.com'])

    const customRules = await transport.dispatch(
      BrowserEvents.setAdblockCustomRules,
      { rules: ['||ads.custom.test^'] },
      context
    )
    expect(customRules.adblock.customRules).toEqual(['||ads.custom.test^'])

    const forceDark = await transport.dispatch(
      BrowserEvents.setDarkMode,
      { mode: 'force' },
      context
    )
    expect(forceDark.darkMode.mode).toBe('force')

    const darkExcluded = await transport.dispatch(
      BrowserEvents.toggleDarkModeHost,
      { host: 'https://docs.example.com/guide', excluded: true },
      context
    )
    expect(darkExcluded.darkMode.excludedHosts).toEqual(['docs.example.com'])
    expect(savedProtection.at(-1)).toEqual({
      adblock: {
        enabled: false,
        disabledHosts: ['news.example.com'],
        customRules: ['||ads.custom.test^']
      },
      darkMode: {
        mode: 'force',
        excludedHosts: ['docs.example.com']
      }
    })
    expect(protectionNotifications.at(-1)).toEqual(protection.getState())

    await expect(
      transport.dispatch(BrowserEvents.toggleAdblockHost, { host: 'not a host' }, context)
    ).rejects.toThrow('BROWSER_INPUT_INVALID')
    await expect(
      transport.dispatch(BrowserEvents.setDarkMode, { mode: 'neon' as never }, context)
    ).rejects.toThrow('BROWSER_INPUT_INVALID')
  })

  it.each([
    'subframe',
    'missing frame',
    'null frame',
    'foreign sender',
    'same-id forged sender',
    'plugin caller',
    'destroyed frame',
    'parented main frame',
    'destroyed owner',
    'destroyed sender'
  ])(
    'rejects every command from a %s without revealing or mutating workspace state',
    async (kind) => {
      const harness = createHarness()
      const { manager, transport, saved, frame, sender, status } = harness
      const context = { ...harness.context }
      switch (kind) {
        case 'subframe':
          context.senderFrame = {
            parent: frame,
            isDestroyed: () => false
          } as unknown as HandlerContext['senderFrame']
          break
        case 'missing frame':
          delete context.senderFrame
          break
        case 'null frame':
          context.senderFrame = null
          break
        case 'foreign sender':
          context.sender = { ...sender, id: 202 } as unknown as HandlerContext['sender']
          break
        case 'same-id forged sender':
          context.sender = { ...sender } as unknown as HandlerContext['sender']
          break
        case 'plugin caller':
          context.plugin = { name: 'untrusted-plugin' } as HandlerContext['plugin']
          break
        case 'destroyed frame':
          status.frameDestroyed = true
          break
        case 'parented main frame':
          frame.parent = {}
          break
        case 'destroyed owner':
          status.ownerDestroyed = true
          break
        case 'destroyed sender':
          status.senderDestroyed = true
          break
      }
      const before = manager.getState()
      const beforeProtection = harness.protection.getState()
      const payload = {
        input: 'https://two.example/',
        tabId: 'first',
        beforeTabId: null,
        visible: true,
        bounds: { x: 0, y: 0, width: 800, height: 600 },
        enabled: false,
        host: 'example.com',
        rules: ['||ads.test^'],
        mode: 'force'
      }
      const requestEvents = [
        BrowserEvents.getState,
        BrowserEvents.createTab,
        BrowserEvents.activateTab,
        BrowserEvents.closeTab,
        BrowserEvents.moveTab,
        BrowserEvents.navigate,
        BrowserEvents.back,
        BrowserEvents.forward,
        BrowserEvents.reload,
        BrowserEvents.stop,
        BrowserEvents.setViewport,
        BrowserEvents.toggleBookmark,
        BrowserEvents.getProtectionState,
        BrowserEvents.setAdblockEnabled,
        BrowserEvents.toggleAdblockHost,
        BrowserEvents.setAdblockCustomRules,
        BrowserEvents.setDarkMode,
        BrowserEvents.toggleDarkModeHost
      ]
      for (const event of requestEvents) {
        await expect(
          transport.dispatch(event as TuffEvent<unknown, unknown>, payload, context)
        ).rejects.toThrow('BROWSER_HOST_ONLY')
      }
      expect(manager.getState()).toEqual(before)
      expect(harness.protection.getState()).toEqual(beforeProtection)
      expect(saved).toEqual([])
      expect(harness.savedProtection).toEqual([])
    }
  )
})
