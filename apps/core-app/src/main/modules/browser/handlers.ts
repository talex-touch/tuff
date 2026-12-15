import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { BrowserWindow } from 'electron'
import type { BrowserProtectionController } from './protection-controller'
import type { SideBrowserManager } from './side-browser-manager'
import type { BrowserWorkspaceManager } from './workspace-manager'
import { BrowserEvents } from '@talex-touch/utils/transport/sdk/domains/browser'
import { assertBrowserOwner } from './policy'

/** All browser commands share the same concrete, live main-frame authorization boundary. */
export function registerBrowserHandlers(
  transport: ITuffTransportMain,
  owner: BrowserWindow,
  manager: BrowserWorkspaceManager,
  sideManager?: SideBrowserManager,
  protection?: BrowserProtectionController
): () => void {
  const disposers = [
    transport.on(BrowserEvents.getState, (_payload, context) => {
      assertBrowserOwner(context, owner)
      return manager.getState()
    }),
    transport.on(BrowserEvents.createTab, (payload, context) => {
      assertBrowserOwner(context, owner)
      return manager.createTab(payload?.input)
    }),
    transport.on(BrowserEvents.activateTab, (payload, context) => {
      assertBrowserOwner(context, owner)
      return manager.activateTab(payload?.tabId)
    }),
    transport.on(BrowserEvents.closeTab, (payload, context) => {
      assertBrowserOwner(context, owner)
      return manager.closeTab(payload?.tabId)
    }),
    transport.on(BrowserEvents.moveTab, (payload, context) => {
      assertBrowserOwner(context, owner)
      return manager.moveTab(payload?.tabId, payload?.beforeTabId)
    }),
    transport.on(BrowserEvents.navigate, (payload, context) => {
      assertBrowserOwner(context, owner)
      return manager.navigate(payload?.tabId, payload?.input)
    }),
    transport.on(BrowserEvents.back, (payload, context) => {
      assertBrowserOwner(context, owner)
      return manager.back(payload?.tabId)
    }),
    transport.on(BrowserEvents.forward, (payload, context) => {
      assertBrowserOwner(context, owner)
      return manager.forward(payload?.tabId)
    }),
    transport.on(BrowserEvents.reload, (payload, context) => {
      assertBrowserOwner(context, owner)
      return manager.reload(payload?.tabId)
    }),
    transport.on(BrowserEvents.stop, (payload, context) => {
      assertBrowserOwner(context, owner)
      return manager.stop(payload?.tabId)
    }),
    transport.on(BrowserEvents.setViewport, (payload, context) => {
      assertBrowserOwner(context, owner)
      manager.setViewport(payload)
    }),
    transport.on(BrowserEvents.captureSnapshot, async (payload, context) => {
      assertBrowserOwner(context, owner)
      const snapshot = await manager.captureSnapshot(payload?.tabId)
      return { snapshot }
    }),
    transport.on(BrowserEvents.toggleBookmark, (payload, context) => {
      assertBrowserOwner(context, owner)
      return manager.toggleBookmark(payload?.tabId)
    })
  ]

  if (sideManager) {
    disposers.push(
      transport.on(BrowserEvents.sideGetState, (_payload, context) => {
        assertBrowserOwner(context, owner)
        return sideManager.getState()
      }),
      transport.on(BrowserEvents.sideNavigate, (payload, context) => {
        assertBrowserOwner(context, owner)
        return sideManager.navigate(payload?.input ?? '')
      }),
      transport.on(BrowserEvents.sideBack, (_payload, context) => {
        assertBrowserOwner(context, owner)
        return sideManager.back()
      }),
      transport.on(BrowserEvents.sideForward, (_payload, context) => {
        assertBrowserOwner(context, owner)
        return sideManager.forward()
      }),
      transport.on(BrowserEvents.sideReload, (_payload, context) => {
        assertBrowserOwner(context, owner)
        return sideManager.reload()
      }),
      transport.on(BrowserEvents.sideStop, (_payload, context) => {
        assertBrowserOwner(context, owner)
        return sideManager.stop()
      }),
      transport.on(BrowserEvents.sideSetViewport, (payload, context) => {
        assertBrowserOwner(context, owner)
        sideManager.setViewport(payload)
      }),
      transport.on(BrowserEvents.sideCaptureSnapshot, async (_payload, context) => {
        assertBrowserOwner(context, owner)
        const snapshot = await sideManager.captureSnapshot()
        return { snapshot }
      }),
      transport.on(BrowserEvents.sideClose, (_payload, context) => {
        assertBrowserOwner(context, owner)
        return sideManager.close()
      })
    )
  }

  if (protection) {
    disposers.push(
      transport.on(BrowserEvents.getProtectionState, (_payload, context) => {
        assertBrowserOwner(context, owner)
        return protection.getState()
      }),
      transport.on(BrowserEvents.setAdblockEnabled, (payload, context) => {
        assertBrowserOwner(context, owner)
        return protection.setAdblockEnabled(payload?.enabled)
      }),
      transport.on(BrowserEvents.toggleAdblockHost, (payload, context) => {
        assertBrowserOwner(context, owner)
        return protection.toggleAdblockHost(payload?.host, payload?.disabled)
      }),
      transport.on(BrowserEvents.setAdblockCustomRules, (payload, context) => {
        assertBrowserOwner(context, owner)
        return protection.setAdblockCustomRules(payload?.rules)
      }),
      transport.on(BrowserEvents.setDarkMode, (payload, context) => {
        assertBrowserOwner(context, owner)
        return protection.setDarkMode(payload?.mode)
      }),
      transport.on(BrowserEvents.toggleDarkModeHost, (payload, context) => {
        assertBrowserOwner(context, owner)
        return protection.toggleDarkModeHost(payload?.host, payload?.excluded)
      })
    )
  }

  return () => {
    for (const dispose of disposers) dispose()
  }
}
