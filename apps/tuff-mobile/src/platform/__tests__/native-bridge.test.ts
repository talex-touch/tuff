import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NATIVE_SECURE_STORAGE_UNAVAILABLE,
  scanNativeQrCode,
  secureStorageGet,
  secureStorageRemove,
  secureStorageSet,
  subscribeNativeAppResume,
  subscribeNativeAppUrlOpen,
  subscribeNativeKeyboard,
} from '@/platform/native-bridge'

describe('native-bridge security & listener lifecycle', () => {
  afterEach(() => {
    delete (window as unknown as { Capacitor?: unknown }).Capacitor
    window.localStorage.clear()
  })

  it('fails closed in native Capacitor mode when SecureStoragePlugin is absent (never falls back to Preferences or localStorage)', async () => {
    const prefsGet = vi.fn().mockResolvedValue({ value: 'plaintext-leak' })
    const prefsSet = vi.fn().mockResolvedValue(undefined)
    const prefsRemove = vi.fn().mockResolvedValue(undefined)

    ;(window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      Plugins: {
        Preferences: { get: prefsGet, set: prefsSet, remove: prefsRemove },
      },
    }

    await expect(secureStorageSet('hosts', 'secret-token')).rejects.toMatchObject({
      code: NATIVE_SECURE_STORAGE_UNAVAILABLE,
    })
    await expect(secureStorageGet('hosts')).rejects.toMatchObject({
      code: NATIVE_SECURE_STORAGE_UNAVAILABLE,
    })
    await expect(secureStorageRemove('hosts')).rejects.toMatchObject({
      code: NATIVE_SECURE_STORAGE_UNAVAILABLE,
    })

    expect(prefsSet).not.toHaveBeenCalled()
    expect(prefsGet).not.toHaveBeenCalled()
    expect(prefsRemove).not.toHaveBeenCalled()
    expect(window.localStorage.getItem('hosts')).toBeNull()
  })

  it('fails closed in native Capacitor mode when SecureStoragePlugin throws', async () => {
    ;(window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        SecureStoragePlugin: {
          get: vi.fn().mockRejectedValue(new Error('keystore locked')),
          set: vi.fn().mockRejectedValue(new Error('keystore locked')),
          remove: vi.fn().mockRejectedValue(new Error('keystore locked')),
        },
      },
    }

    await expect(secureStorageSet('hosts', 'val')).rejects.toMatchObject({
      code: NATIVE_SECURE_STORAGE_UNAVAILABLE,
    })
    await expect(secureStorageGet('hosts')).rejects.toMatchObject({
      code: NATIVE_SECURE_STORAGE_UNAVAILABLE,
    })
    expect(window.localStorage.getItem('hosts')).toBeNull()
  })

  it('uses localStorage cleanly in non-native web/PWA mode', async () => {
    await secureStorageSet('web-key', 'web-value')
    expect(await secureStorageGet('web-key')).toBe('web-value')
    await secureStorageRemove('web-key')
    expect(await secureStorageGet('web-key')).toBeNull()
  })

  it('removes late-resolving async Capacitor listener handles when disposed early', async () => {
    const kbResolvers: Array<(handle: { remove: () => Promise<void> }) => void> = []
    let appResolver!: (handle: { remove: () => Promise<void> }) => void
    const kbRemoved = vi.fn().mockResolvedValue(undefined)
    const appRemoved = vi.fn().mockResolvedValue(undefined)

    ;(window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        Keyboard: {
          addListener: () => new Promise<{ remove: () => Promise<void> }>((resolve) => {
            kbResolvers.push(resolve)
          }),
        },
        App: {
          addListener: () => new Promise<{ remove: () => Promise<void> }>((resolve) => {
            appResolver = resolve
          }),
        },
      },
    }

    const disposeKb = subscribeNativeKeyboard(() => {})
    const disposeApp = subscribeNativeAppResume(() => {})

    // Dispose BEFORE the async Capacitor addListener promises settle
    disposeKb()
    disposeApp()

    for (const resolve of kbResolvers)
      resolve({ remove: kbRemoved })
    appResolver({ remove: appRemoved })

    await Promise.resolve()
    await Promise.resolve()

    expect(kbRemoved).toHaveBeenCalledTimes(kbResolvers.length)
    expect(appRemoved).toHaveBeenCalledTimes(1)
  })

  it('treats missing SecureStoragePlugin keys as null while failing closed on keystore errors', async () => {
    ;(window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      Plugins: {
        SecureStoragePlugin: {
          get: vi.fn().mockRejectedValue(new Error('Item with given key does not exist')),
          set: vi.fn().mockResolvedValue(undefined),
          remove: vi.fn().mockResolvedValue(undefined),
        },
      },
    }

    await expect(secureStorageGet('missing-key')).resolves.toBeNull()
  })

  it('subscribes to Capacitor App appUrlOpen + getLaunchUrl and checks BarcodeScanner camera permission', async () => {
    const receivedUrls: string[] = []
    let urlListener: ((payload: Record<string, unknown>) => void) | null = null
    const removeUrlSpy = vi.fn().mockResolvedValue(undefined)
    const scanSpy = vi.fn().mockResolvedValue({ barcodes: [{ rawValue: 'tuff://pair?d=abc' }] })
    const permSpy = vi.fn().mockResolvedValue({ camera: 'granted' })

    ;(window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      Plugins: {
        App: {
          addListener: (_event: string, listener: (payload: Record<string, unknown>) => void) => {
            urlListener = listener
            return Promise.resolve({ remove: removeUrlSpy })
          },
          getLaunchUrl: vi.fn().mockResolvedValue({ url: 'tuff://pair?d=launch-1' }),
        },
        BarcodeScanner: {
          requestPermissions: permSpy,
          scan: scanSpy,
        },
      },
    }

    const dispose = subscribeNativeAppUrlOpen(url => receivedUrls.push(url))
    await Promise.resolve()
    await Promise.resolve()

    // Duplicate launch URL delivered again via appUrlOpen is deduplicated
    urlListener?.({ url: 'tuff://pair?d=launch-1' })
    urlListener?.({ url: 'https://tuff.tagzxia.com/pair?d=next-2' })
    expect(receivedUrls).toEqual(['tuff://pair?d=launch-1', 'https://tuff.tagzxia.com/pair?d=next-2'])

    dispose()
    expect(removeUrlSpy).toHaveBeenCalledTimes(1)

    await expect(scanNativeQrCode()).resolves.toBe('tuff://pair?d=abc')
    expect(permSpy).toHaveBeenCalledTimes(1)
    expect(scanSpy).toHaveBeenCalledWith({ formats: ['QR_CODE'] })
  })
})
