import { EventEmitter } from 'node:events'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { describe, expect, it, vi } from 'vitest'
import { BrowserAdblockService } from '../src/main/modules/browser/adblock-service'
import { dispatchBrowserSelectionToCoreBox } from '../src/main/modules/browser/context-menu'
import { BrowserDarkModeService } from '../src/main/modules/browser/dark-mode-service'
import {
  buildBrowserWorkspaceSmokeReport,
  checkSharedMachineSafety,
  evaluateAdblockProtection,
  evaluateBetaOffRouteRedirect,
  evaluateCoreBoxSelectionDispatch,
  evaluateDarkModeProtection,
  evaluateGuestLifecycleTeardown,
  evaluateViewportGeometrySync,
  startBrowserWorkspaceFixtureServer
} from './browser-workspace-packaged-smoke.mjs'

function createGuestWebContents(id: number, url: string) {
  const emitter = new EventEmitter()
  let destroyed = false
  const insertedCss = new Map<string, string>()
  let keyCounter = 0
  return {
    id,
    isDestroyed: () => destroyed,
    getURL: () => url,
    insertCSS: vi.fn(async (css: string) => {
      const key = `css-${++keyCounter}`
      insertedCss.set(key, css)
      return key
    }),
    removeInsertedCSS: vi.fn(async (key: string) => {
      insertedCss.delete(key)
    }),
    executeJavaScript: vi.fn(async () => false),
    on: emitter.on.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter),
    off: emitter.off.bind(emitter),
    getInsertedCount: () => insertedCss.size,
    destroy: () => {
      destroyed = true
      emitter.emit('destroyed')
    }
  }
}

describe('browser workspace packaged smoke suite', () => {
  it('serves standalone local static fixtures (light, native dark, tracker, first-party JS) and exercises real Browser protection services', async () => {
    const server = await startBrowserWorkspaceFixtureServer()
    try {
      const [lightRes, darkRes, appJsRes, trackerRes, healthRes] = await Promise.all([
        fetch(server.urls.light),
        fetch(server.urls.dark),
        fetch(server.urls.firstPartyJs),
        fetch(server.urls.trackerJs),
        fetch(server.urls.health)
      ])
      expect(lightRes.status).toBe(200)
      expect(darkRes.status).toBe(200)
      expect(appJsRes.status).toBe(200)
      expect(trackerRes.status).toBe(200)
      expect(healthRes.status).toBe(200)

      const lightHtml = await lightRes.text()
      const darkHtml = await darkRes.text()
      expect(lightHtml).toContain('/pagead/js/adsbygoogle.js')
      expect(lightHtml).toContain('selectable-text')
      expect(darkHtml).toContain('color-scheme')
      expect(darkHtml).toContain('rgb(17, 18, 20)')

      // Verify real EasyList BrowserAdblockService blocks fixture trackers without blocking main-frame or first-party JS
      const adblock = new BrowserAdblockService({ enabled: true, featureEnabled: true })
      const lightGuest = createGuestWebContents(101, server.urls.light)
      const darkGuest = createGuestWebContents(102, server.urls.dark)
      const unregisterLightAdblock = adblock.registerGuest(
        lightGuest.id,
        'tab-light',
        server.urls.light
      )
      const unregisterDarkAdblock = adblock.registerGuest(
        darkGuest.id,
        'tab-dark',
        server.urls.dark
      )

      const mainFrameBlocked = adblock.shouldBlockRequest({
        url: server.urls.light,
        resourceType: 'mainFrame',
        webContentsId: lightGuest.id,
        documentUrl: server.urls.light
      })
      const firstPartyBlocked = adblock.shouldBlockRequest({
        url: server.urls.firstPartyJs,
        resourceType: 'script',
        webContentsId: lightGuest.id,
        documentUrl: server.urls.light
      })
      const localTrackerBlocked = adblock.shouldBlockRequest({
        url: server.urls.trackerJs,
        resourceType: 'script',
        webContentsId: lightGuest.id,
        documentUrl: server.urls.light
      })
      const externalTrackerBlocked = adblock.shouldBlockRequest({
        url: server.urls.externalTrackerJs,
        resourceType: 'script',
        webContentsId: lightGuest.id,
        documentUrl: server.urls.light
      })

      expect(mainFrameBlocked).toBe(false)
      expect(firstPartyBlocked).toBe(false)
      expect(localTrackerBlocked).toBe(true)
      expect(externalTrackerBlocked).toBe(true)

      const adblockSnapshot = adblock.getState()
      expect(adblockSnapshot.totalBlocked).toBeGreaterThanOrEqual(2)

      // Verify real BrowserDarkModeService skips native dark fixture and injects smart dark on light fixture
      const darkMode = new BrowserDarkModeService({
        mode: 'auto',
        featureEnabled: true,
        isHostDark: () => true,
        detectNativeDark: async (wc) => wc.getURL().endsWith('/dark.html')
      })
      const detachLight = darkMode.attachGuest(lightGuest as never)
      const detachDark = darkMode.attachGuest(darkGuest as never)
      await darkMode.syncAllGuests()

      expect(darkMode.getInsertedCssKey(darkGuest.id)).toBeNull()
      expect(darkMode.getInsertedCssKey(lightGuest.id)).not.toBeNull()

      // Verify real CoreBox selection dispatch for explain & translate
      const deliveredQueries: Array<{ action: 'explain' | 'translate'; query: string }> = []
      const fakeWindow = {
        isDestroyed: () => false,
        webContents: { isDestroyed: () => false }
      }
      for (const action of ['explain', 'translate'] as const) {
        let lastQuery = ''
        const delivered = await dispatchBrowserSelectionToCoreBox(action, 'EasyList protection', {
          triggerCoreBox: () => true,
          getCoreBoxWindow: () => ({ window: fakeWindow as never }),
          notifyTo: (_wc, event, payload) => {
            expect(event).toBe(CoreBoxEvents.input.setQuery)
            lastQuery = payload.value
            return true
          }
        })
        expect(delivered).toBe(true)
        deliveredQueries.push({ action, query: lastQuery })
      }

      // Close tabs and verify teardown leaves zero tracked guests
      detachLight()
      detachDark()
      unregisterLightAdblock()
      unregisterDarkAdblock()
      lightGuest.destroy()
      darkGuest.destroy()
      expect(adblock.getTrackedGuestCount()).toBe(0)
      expect(darkMode.getTrackedGuestCount()).toBe(0)

      // Build and validate structured smoke report
      const report = buildBrowserWorkspaceSmokeReport({
        buildSha: 'abc1234',
        fixtureServerUrl: server.baseUrl,
        viewportSamples: [
          {
            label: 'initial-1280x800',
            expected: { x: 240, y: 48, width: 1040, height: 752 },
            actual: { x: 240, y: 48, width: 1040, height: 752 }
          },
          {
            label: 'resized-1600x960',
            expected: { x: 240, y: 48, width: 1360, height: 912 },
            actual: { x: 240, y: 48, width: 1360, height: 912 }
          }
        ],
        adblock: {
          subresourceBlocked: adblockSnapshot.totalBlocked,
          totalBlocked: adblockSnapshot.totalBlocked,
          mainFrameBlocked: 0,
          firstPartyLoaded: true,
          trackerExecuted: false
        },
        darkMode: {
          nativeDark: {
            detectedNativeDark: true,
            cssInjected: false,
            computedFilter: 'none'
          },
          lightPage: {
            detectedNativeDark: false,
            hostDark: true,
            cssInjected: true
          }
        },
        contextMenuSamples: deliveredQueries.map((entry) => ({
          action: entry.action,
          selectionText: 'EasyList protection',
          dispatchedQuery: entry.query,
          delivered: true
        })),
        guestTeardown: {
          openedTabs: 4,
          lruSuspendedTabs: 2,
          activeViewsBeforeClose: 2,
          remainingGuestWebContents: 0,
          trackedAdblockGuestsAfterClose: 0,
          trackedDarkModeGuestsAfterClose: darkMode.getTrackedGuestCount(),
          peakHeapMb: 180,
          postCloseHeapMb: 120
        },
        betaOffRedirect: {
          featureFlagEnabled: false,
          requestedRoute: '/browser',
          resolvedRoute: '/home',
          residualDomNodes: 0,
          residualGuestViews: 0
        }
      })

      expect(report.passed).toBe(true)
      expect(report.summary.passedChecks).toBe(6)
      expect(report.summary.failedChecks).toEqual([])
      darkMode.dispose()
    } finally {
      await server.close()
    }
  })

  it('fails closed on geometry drift, double inversion, leaked guest handles, or missing beta-off redirect', () => {
    expect(
      evaluateViewportGeometrySync([
        {
          label: 'drift',
          expected: { x: 240, y: 48, width: 1000, height: 700 },
          actual: { x: 244, y: 48, width: 1000, height: 700 }
        }
      ]).passed
    ).toBe(false)

    expect(
      evaluateAdblockProtection({
        subresourceBlocked: 0,
        totalBlocked: 0,
        mainFrameBlocked: 1,
        firstPartyLoaded: false,
        trackerExecuted: true
      }).passed
    ).toBe(false)

    expect(
      evaluateDarkModeProtection({
        nativeDark: {
          detectedNativeDark: true,
          cssInjected: true,
          computedFilter: 'invert(0.92) hue-rotate(180deg)'
        },
        lightPage: {
          detectedNativeDark: false,
          hostDark: true,
          cssInjected: false
        }
      }).passed
    ).toBe(false)

    expect(
      evaluateCoreBoxSelectionDispatch([
        {
          action: 'explain',
          selectionText: 'hello',
          dispatchedQuery: 'wrong hello',
          delivered: false
        }
      ]).passed
    ).toBe(false)

    expect(
      evaluateGuestLifecycleTeardown({
        openedTabs: 3,
        lruSuspendedTabs: 1,
        activeViewsBeforeClose: 2,
        remainingGuestWebContents: 1,
        trackedAdblockGuestsAfterClose: 1,
        trackedDarkModeGuestsAfterClose: 0,
        peakHeapMb: 100,
        postCloseHeapMb: 150
      }).passed
    ).toBe(false)

    expect(
      evaluateBetaOffRouteRedirect({
        featureFlagEnabled: false,
        requestedRoute: '/browser',
        resolvedRoute: '/browser',
        residualDomNodes: 2,
        residualGuestViews: 1
      }).passed
    ).toBe(false)
  })

  it('blocks launching Electron on shared workstation when port 5173 or default profile is active', async () => {
    const blocked = await checkSharedMachineSafety({
      checkPortListening: async () => true,
      processListText:
        '/Applications/Electron.app/Contents/MacOS/Electron Helper --user-data-dir=/Users/dev/Library/Application Support/@talex-touch/core-app'
    })
    expect(blocked.safeToLaunchElectron).toBe(false)
    expect(blocked.reasons).toContain('VITE_DEV_PORT_5173_ACTIVE')
    expect(blocked.reasons).toContain('DEFAULT_CORE_APP_PROFILE_ACTIVE')

    const clean = await checkSharedMachineSafety({
      checkPortListening: async () => false,
      processListText: '/usr/bin/node server.js'
    })
    expect(clean.safeToLaunchElectron).toBe(true)
    expect(clean.reasons).toEqual([])
  })
})
