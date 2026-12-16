import type { Mock } from 'vitest'
import type { DarkModeGuestWebContents } from './dark-mode-service'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { BrowserAdblockService } from './adblock-service'
import {
  BrowserDarkModeService,
  NATIVE_DARK_DETECTION_SCRIPT,
  SMART_DARK_MODE_CSS
} from './dark-mode-service'
import { BrowserProtectionController } from './protection-controller'

interface FakeDarkModeGuest extends DarkModeGuestWebContents {
  emitter: EventEmitter
  setUrl: (url: string) => void
  destroy: () => void
  insertCSS: Mock<DarkModeGuestWebContents['insertCSS']>
  removeInsertedCSS: Mock<DarkModeGuestWebContents['removeInsertedCSS']>
  executeJavaScript: Mock<DarkModeGuestWebContents['executeJavaScript']>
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

  const insertCSS = vi.fn<DarkModeGuestWebContents['insertCSS']>(async () => {
    const key = `css-key-${id}-${++keySeq}`
    insertedKeys.push(key)
    return key
  })
  const removeInsertedCSS = vi.fn<DarkModeGuestWebContents['removeInsertedCSS']>(
    async (key: string) => {
      removedKeys.push(key)
    }
  )
  const executeJavaScript = vi.fn<DarkModeGuestWebContents['executeJavaScript']>(async () => false)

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

    // Aborted navigation (did-start-navigation without committed did-navigate) preserves CSS key.
    guest.emitter.emit('did-start-navigation', {}, 'https://aborted.example/', false, true)
    expect(service.getInsertedCssKey(20)).toBe('css-key-20-1')
    service.setMode('off')
    await flushMicrotasks()
    expect(guest.removeInsertedCSS).toHaveBeenCalledWith('css-key-20-1')
    expect(service.getInsertedCssKey(20)).toBeNull()

    // Re-enable force mode, then commit cross-document navigation (`did-navigate`).
    service.setMode('force')
    await flushMicrotasks()
    expect(service.getInsertedCssKey(20)).toBe('css-key-20-2')

    guest.setUrl('https://two.example/')
    guest.emitter.emit('did-navigate')
    await flushMicrotasks()
    expect(service.getInsertedCssKey(20)).toBe('css-key-20-3')

    // Detaching cleans up CSS and listeners completely.
    detach()
    await flushMicrotasks()
    expect(guest.removeInsertedCSS).toHaveBeenCalledWith('css-key-20-3')
    expect(service.getTrackedGuestCount()).toBe(0)
    expect(guest.emitter.listenerCount('dom-ready')).toBe(0)
    expect(guest.emitter.listenerCount('did-navigate')).toBe(0)
    expect(guest.emitter.listenerCount('destroyed')).toBe(0)

    service.dispose()
  })

  it('re-probes natively dark pages when transitioning from force to auto and respects excluded hosts on long URLs (>2048 chars)', async () => {
    const detectNativeDark = vi.fn(async () => true)
    const service = new BrowserDarkModeService({
      mode: 'force',
      isHostDark: () => true,
      detectNativeDark
    })

    const darkGuest = createFakeGuest(40, 'https://native-dark.example/')
    service.attachGuest(darkGuest)
    await flushMicrotasks()
    expect(darkGuest.insertCSS).toHaveBeenCalledTimes(1)
    expect(service.getInsertedCssKey(40)).toBe('css-key-40-1')

    // Switching force -> auto must remove forced CSS before probing, then leave natively dark site un-inverted.
    service.setMode('auto')
    await flushMicrotasks()
    expect(darkGuest.removeInsertedCSS).toHaveBeenCalledWith('css-key-40-1')
    expect(detectNativeDark).toHaveBeenCalledTimes(1)
    expect(darkGuest.insertCSS).toHaveBeenCalledTimes(1)
    expect(service.getInsertedCssKey(40)).toBeNull()

    // Long URL (> 2048 chars, within policy.ts 8192 limit) still honors per-host exclusion.
    const longUrl = `https://excluded.example.com/${'a'.repeat(2400)}`
    const longUrlGuest = createFakeGuest(41, longUrl)
    service.setExcludedHosts(['excluded.example.com'])
    service.setMode('force')
    service.attachGuest(longUrlGuest)
    await flushMicrotasks()
    expect(longUrlGuest.insertCSS).not.toHaveBeenCalled()
    expect(service.getInsertedCssKey(41)).toBeNull()

    service.dispose()
  })

  it('serializes pending CSS removal before probing when applyPersistedSettings overlaps setMode and setExcludedHosts', async () => {
    const events: string[] = []
    let cssPresent = false
    let releaseRemoval!: () => void

    const guest = createFakeGuest(50, 'https://light.example.com/')
    guest.insertCSS.mockImplementation(async () => {
      cssPresent = true
      const key = `css-key-50-${guest.insertedKeys.length + 1}`
      guest.insertedKeys.push(key)
      events.push(`insert:${key}`)
      return key
    })
    guest.removeInsertedCSS.mockImplementation(
      (key: string) =>
        new Promise<void>((resolve) => {
          events.push(`remove-start:${key}`)
          releaseRemoval = () => {
            cssPresent = false
            guest.removedKeys.push(key)
            events.push(`remove-done:${key}`)
            resolve()
          }
        })
    )

    const detectNativeDark = vi.fn(async () => {
      events.push(`probe:css=${String(cssPresent)}`)
      // Simulate real DOM behavior: if forced inversion CSS is still present, the page looks dark.
      return cssPresent
    })

    const adblock = new BrowserAdblockService({ builtInRules: [] })
    const darkMode = new BrowserDarkModeService({
      mode: 'force',
      isHostDark: () => true,
      detectNativeDark
    })
    const controller = new BrowserProtectionController({
      adblock,
      darkMode,
      onPersistSettings: vi.fn(),
      onChanged: vi.fn()
    })

    darkMode.attachGuest(guest)
    await flushMicrotasks()
    expect(darkMode.getInsertedCssKey(50)).toBe('css-key-50-1')

    // Controller calls setMode('auto') immediately followed by setExcludedHosts([...]).
    controller.applyPersistedSettings({
      adblock: { enabled: true, disabledHosts: [], customRules: [] },
      darkMode: { mode: 'auto', excludedHosts: ['other.example.com'] }
    })
    await flushMicrotasks()

    // Probe must NOT run while removal of forced CSS is still pending.
    expect(detectNativeDark).not.toHaveBeenCalled()
    expect(events).toEqual(['insert:css-key-50-1', 'remove-start:css-key-50-1'])

    releaseRemoval()
    await flushMicrotasks()
    await flushMicrotasks()

    // After removal finishes, probe sees un-inverted light page (css=false) and re-applies smart dark CSS.
    expect(events).toEqual([
      'insert:css-key-50-1',
      'remove-start:css-key-50-1',
      'remove-done:css-key-50-1',
      'probe:css=false',
      'insert:css-key-50-2'
    ])
    expect(darkMode.getInsertedCssKey(50)).toBe('css-key-50-2')

    controller.dispose()
    darkMode.dispose()
    adblock.dispose()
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
    // Zero guest listeners attached while browserWorkspace beta feature is disabled.
    expect(guest.emitter.listenerCount('dom-ready')).toBe(0)
    expect(guest.emitter.listenerCount('did-navigate')).toBe(0)
    expect(guest.emitter.listenerCount('destroyed')).toBe(0)

    // Enabling feature subscribes to host theme, attaches guest listeners, and applies to HTTP(S) guests only.
    service.setFeatureEnabled(true)
    await flushMicrotasks()
    expect(subscribeHostDark).toHaveBeenCalledTimes(1)
    expect(guest.emitter.listenerCount('dom-ready')).toBe(1)
    expect(guest.insertCSS).toHaveBeenCalledTimes(1)
    expect(nonHttpGuest.insertCSS).not.toHaveBeenCalled()

    // Disabling feature unsubscribes host theme, detaches guest listeners, and removes injected CSS.
    service.setFeatureEnabled(false)
    await flushMicrotasks()
    expect(unsubscribeHost).toHaveBeenCalledTimes(1)
    expect(guest.emitter.listenerCount('dom-ready')).toBe(0)
    expect(guest.emitter.listenerCount('did-navigate')).toBe(0)
    expect(guest.emitter.listenerCount('destroyed')).toBe(0)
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
