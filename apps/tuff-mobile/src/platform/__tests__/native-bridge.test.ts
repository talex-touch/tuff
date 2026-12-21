import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NATIVE_SECURE_STORAGE_UNAVAILABLE,
  NativeSecureStorageError,
  secureStorageGet,
  secureStorageRemove,
  secureStorageSet,
  setHapticsAdapterForTesting,
  setSecureStoreAdapterForTesting,
  triggerHapticImpact,
  triggerHapticNotification,
} from '../native-bridge'

describe('Expo native-bridge', () => {
  afterEach(() => {
    setSecureStoreAdapterForTesting(null)
    setHapticsAdapterForTesting(null)
  })

  it('reads, writes, and deletes values through expo-secure-store adapter', async () => {
    const map = new Map<string, string>()
    setSecureStoreAdapterForTesting({
      getItemAsync: async key => map.get(key) ?? null,
      setItemAsync: async (key, value) => { map.set(key, value) },
      deleteItemAsync: async (key) => { map.delete(key) },
    })

    await secureStorageSet('tuff_key', 'secret-value')
    expect(await secureStorageGet('tuff_key')).toBe('secret-value')
    await secureStorageRemove('tuff_key')
    expect(await secureStorageGet('tuff_key')).toBeNull()
  })

  it('fails closed with NATIVE_SECURE_STORAGE_UNAVAILABLE when SecureStore throws', async () => {
    setSecureStoreAdapterForTesting({
      getItemAsync: async () => { throw new Error('Keychain locked') },
      setItemAsync: async () => { throw new Error('Keychain locked') },
      deleteItemAsync: async () => { throw new Error('Keychain locked') },
    })

    await expect(secureStorageGet('k')).rejects.toThrowError(NativeSecureStorageError)
    await expect(secureStorageSet('k', 'v')).rejects.toMatchObject({
      code: NATIVE_SECURE_STORAGE_UNAVAILABLE,
    })
    await expect(secureStorageRemove('k')).rejects.toMatchObject({
      code: NATIVE_SECURE_STORAGE_UNAVAILABLE,
    })
  })

  it('delegates haptics when enabled and skips when disabled', async () => {
    const impactAsync = vi.fn(async () => {})
    const notificationAsync = vi.fn(async () => {})
    setHapticsAdapterForTesting({ impactAsync, notificationAsync })

    await triggerHapticImpact('medium', false)
    await triggerHapticNotification('success', false)
    expect(impactAsync).not.toHaveBeenCalled()
    expect(notificationAsync).not.toHaveBeenCalled()

    await triggerHapticImpact('heavy', true)
    await triggerHapticNotification('warning', true)
    expect(impactAsync).toHaveBeenCalledWith('heavy')
    expect(notificationAsync).toHaveBeenCalledWith('warning')
  })
})
