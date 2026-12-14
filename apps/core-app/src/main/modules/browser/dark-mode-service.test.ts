import type { DarkModeGuestWebContents } from './dark-mode-service'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import {
  BrowserDarkModeService,
  NATIVE_DARK_DETECTION_SCRIPT,
  SMART_DARK_MODE_CSS
} from './dark-mode-service'

interface FakeDarkModeGuest extends DarkModeGuestWebContents {
  emitter: EventEmitter
  setUrl: (url: string) => void
  destroy: () => void
  insertCSS: ReturnType<typeof vi.fn>
  removeInsertedCSS: ReturnType<typeof vi.fn>
  executeJavaScript: ReturnType<typeof vi.fn>
  insertedKeys: string[]
  removedKeys: string[]
}

function createFakeGuest(id: number, initialUrl = 'https://example.com/'): FakeDarkModeGuest {
  const emitter = new EventEmitter()
  let url = initialUrl
  let destroyed = false
  let keySeq = 0
  const insertedKeys: string[] = []
  const removedKeys: string[] = []

  const insertCSS = vi.fn(async () => {
    const key = `css-key-${id}-${++keySeq}`
    insertedKeys.push(key)
    return key
  })
  const removeInsertedCSS = vi.fn(async (key: string) => {
    removedKeys.push(key)
  })
  const executeJavaScript = vi.fn(async () => false)

  return {
    id,
    emitter,
    insertedKeys,
    removedKeys,
    isDestroyed: () => destroyed,
    getURL: () => url,
    setUrl: (nextUrl: string) => {
      url = nextUrl
    },
    destroy: () => {
      destroyed = true
      emitter.emit('destroyed')
    },
    insertCSS,
    removeInsertedCSS,
    executeJavaScript,
    on: (event, listener) => emitter.on(event, listener),
    removeListener: (event, listener) => emitter.removeListener(event, listener)
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('BrowserDarkModeService', () => {
  it('follows host dark theme in auto mode and skips pages already declaring native dark mode', async () => {
    let hostDark = false
    const hostListeners = new Set<(isDark: boolean) => void>()
    const nativeDarkByGuest = new Map<number, boolean>([
      [1, false], // light page -> should inject
      [2, true] // natively dark page -> must skip to prevent double-inversion
    ])

    const service = new BrowserDarkModeService({
      mode: 'auto',
      isHostDark: () => hostDark,
      subscribeHostDark: (listener) => {
        hostListeners.add(listener)
        return () => {
          hostListeners.delete(listener)
        }
      },
      detectNativeDark: async (wc) => nativeDarkByGuest.get(wc.id) ?? false
    })

    const lightGuest = createFakeGuest(1, 'https://docs.light.example/')
    const darkGuest = createFakeGuest(2, 'https://github.dark.example/')
    service.attachGuest(lightGuest)
    service.attachGuest(darkGuest)
    await flushMicrotasks()

    // Host is light -> neither guest receives injected CSS.
    expect(lightGuest.insertCSS).not.toHaveBeenCalled()
    expect(darkGuest.insertCSS).not.toHaveBeenCalled()

    // Host switches to dark -> only the light page receives CSS; natively dark site is skipped.
    hostDark = true
    for (const listener of hostListeners) listener(true)
    await flushMicrotasks()

    expect(lightGuest.insertCSS).toHaveBeenCalledTimes(1)
    expect(lightGuest.insertCSS).toHaveBeenCalledWith(SMART_DARK_MODE_CSS)
    expect(service.getInsertedCssKey(1)).toBe('css-key-1-1')
    expect(darkGuest.insertCSS).not.toHaveBeenCalled()
    expect(service.getInsertedCssKey(2)).toBeNull()

    // Repeated dom-ready does NOT duplicate insertCSS when key is already tracked.
    lightGuest.emitter.emit('dom-ready')
    await flushMicrotasks()
    expect(lightGuest.insertCSS).toHaveBeenCalledTimes(1)

    // Host switches back to light -> removes previously inserted CSS by exact key.
    hostDark = false
    for (const listener of hostListeners) listener(false)
    await flushMicrotasks()

    expect(lightGuest.removeInsertedCSS).toHaveBeenCalledWith('css-key-1-1')
    expect(service.getInsertedCssKey(1)).toBeNull()

    service.dispose()
    expect(hostListeners.size).toBe(0)
  })

  it('supports force and off modes and respects per-host exclusion lists', async () => {
    const detectNativeDark = vi.fn(async () => true)
    const service = new BrowserDarkModeService({
      mode: 'force',
      isHostDark: () => false,
      detectNativeDark
    })

    const guest = createFakeGuest(10, 'https://app.example.com/page')
    service.attachGuest(guest)
    await flushMicrotasks()

    // Force mode injects even when host is light and without skipping native-dark sites.
    expect(guest.insertCSS).toHaveBeenCalledTimes(1)
    expect(detectNativeDark).not.toHaveBeenCalled()
    expect(service.getInsertedCssKey(10)).toBe('css-key-10-1')

    // Excluding host (or parent domain) immediately removes CSS.
    expect(service.toggleHost('example.com', true)).toEqual({
      host: 'example.com',
      excluded: true
    })
    await flushMicrotasks()
    expect(guest.removeInsertedCSS).toHaveBeenCalledWith('css-key-10-1')
    expect(service.getInsertedCssKey(10)).toBeNull()

    // Un-excluding subdomain clears covering parent and re-applies CSS.
    expect(service.toggleHost('app.example.com', false)).toEqual({
      host: 'app.example.com',
      excluded: false
    })
    await flushMicrotasks()
    expect(guest.insertCSS).toHaveBeenCalledTimes(2)
    expect(service.getInsertedCssKey(10)).toBe('css-key-10-2')

    // Switching mode to 'off' removes CSS and keeps it off across dom-ready.
    service.setMode('off')
    await flushMicrotasks()
    expect(guest.removeInsertedCSS).toHaveBeenCalledWith('css-key-10-2')
    expect(service.getInsertedCssKey(10)).toBeNull()

    guest.emitter.emit('dom-ready')
    await flushMicrotasks()
    expect(guest.insertCSS).toHaveBeenCalledTimes(2)

    service.dispose()
  })

  it('re-applies CSS on cross-document navigation and avoids leaking stale keys on async races', async () => {
    let resolveInsert!: (key: string) => void
    const guest = createFakeGuest(20, 'https://one.example/')
    guest.insertCSS.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveInsert = resolve
        })
    )

    const service = new BrowserDarkModeService({
      mode: 'force',
      isHostDark: () => true
    })

    const detach = service.attachGuest(guest)
    expect(guest.insertCSS).toHaveBeenCalledTimes(1)

    // Switch mode off while insertCSS is still in-flight -> late key must be removed immediately!
    service.setMode('off')
    resolveInsert('late-orphan-key')
    await flushMicrotasks()
    expect(guest.removeInsertedCSS).toHaveBeenCalledWith('late-orphan-key')
    expect(service.getInsertedCssKey(20)).toBeNull()

    // Turn force mode back on -> injects key on current page.
    service.setMode('force')
    await flushMicrotasks()
    expect(service.getInsertedCssKey(20)).toBe('css-key-20-1')

    // Cross-document navigation clears old Chromium CSS key; subsequent dom-ready re-injects.
    guest.emitter.emit('did-start-navigation', {}, 'https://two.example/', false, true)
    expect(service.getInsertedCssKey(20)).toBeNull()

    guest.setUrl('https://two.example/')
    guest.emitter.emit('dom-ready')
    await flushMicrotasks()
    expect(service.getInsertedCssKey(20)).toBe('css-key-20-2')

    // Detaching cleans up CSS and listeners completely.
    detach()
    await flushMicrotasks()
    expect(guest.removeInsertedCSS).toHaveBeenCalledWith('css-key-20-2')
    expect(service.getTrackedGuestCount()).toBe(0)
    expect(guest.emitter.listenerCount('dom-ready')).toBe(0)
    expect(guest.emitter.listenerCount('did-navigate')).toBe(0)
    expect(guest.emitter.listenerCount('did-start-navigation')).toBe(0)
    expect(guest.emitter.listenerCount('destroyed')).toBe(0)

    service.dispose()
  })

  it('cleans up tracked guests on destroyed event and has zero impact when featureEnabled is false', async () => {
    const unsubscribeHost = vi.fn()
    const subscribeHostDark = vi.fn(() => unsubscribeHost)

    const service = new BrowserDarkModeService({
      mode: 'auto',
      featureEnabled: false,
      isHostDark: () => true,
      subscribeHostDark,
      detectNativeDark: async () => false
    })

    // Must not subscribe to nativeTheme while browser workspace feature is disabled.
    expect(subscribeHostDark).not.toHaveBeenCalled()

    const guest = createFakeGuest(30, 'https://example.com/')
    const nonHttpGuest = createFakeGuest(31, 'about:blank')
    service.attachGuest(guest)
    service.attachGuest(nonHttpGuest)
    await flushMicrotasks()
    expect(guest.insertCSS).not.toHaveBeenCalled()
    expect(nonHttpGuest.insertCSS).not.toHaveBeenCalled()

    // Enabling feature subscribes to host theme and applies to HTTP(S) guests only.
    service.setFeatureEnabled(true)
    await flushMicrotasks()
    expect(subscribeHostDark).toHaveBeenCalledTimes(1)
    expect(guest.insertCSS).toHaveBeenCalledTimes(1)
    expect(nonHttpGuest.insertCSS).not.toHaveBeenCalled()

    // Disabling feature unsubscribes host theme and removes injected CSS.
    service.setFeatureEnabled(false)
    await flushMicrotasks()
    expect(unsubscribeHost).toHaveBeenCalledTimes(1)
    expect(guest.removeInsertedCSS).toHaveBeenCalledWith('css-key-30-1')

    // Guest destruction removes tracking without calling removeInsertedCSS on destroyed webContents.
    guest.destroy()
    expect(service.getTrackedGuestCount()).toBe(1)

    service.dispose()
    expect(service.getTrackedGuestCount()).toBe(0)
  })

  it('includes media preservation selectors and a valid native-dark detection probe script', () => {
    expect(SMART_DARK_MODE_CSS).toContain('invert(0.92)')
    expect(SMART_DARK_MODE_CSS).toContain('img,')
    expect(SMART_DARK_MODE_CSS).toContain('video,')
    expect(SMART_DARK_MODE_CSS).toContain('picture,')
    expect(SMART_DARK_MODE_CSS).toContain('canvas,')
    expect(SMART_DARK_MODE_CSS).toContain('svg,')
    expect(SMART_DARK_MODE_CSS).toContain('[style*="background-image"]')
    expect(SMART_DARK_MODE_CSS).toContain('filter: none !important')
    expect(NATIVE_DARK_DETECTION_SCRIPT).toContain('color-scheme')
    expect(NATIVE_DARK_DETECTION_SCRIPT).toContain('getComputedStyle')
  })
})
