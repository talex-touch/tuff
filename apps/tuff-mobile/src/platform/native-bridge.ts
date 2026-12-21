export type HapticImpactStyle = 'light' | 'medium' | 'heavy'
export type HapticNotificationType = 'success' | 'warning' | 'error'

export const NATIVE_SECURE_STORAGE_UNAVAILABLE = 'NATIVE_SECURE_STORAGE_UNAVAILABLE'

export class NativeSecureStorageError extends Error {
  readonly code = NATIVE_SECURE_STORAGE_UNAVAILABLE

  constructor(message = 'Native secure storage is unavailable; refusing insecure fallback.') {
    super(message)
    this.name = 'NativeSecureStorageError'
  }
}

export interface SecureStoreAdapter {
  getItemAsync: (key: string) => Promise<string | null>
  setItemAsync: (key: string, value: string) => Promise<void>
  deleteItemAsync: (key: string) => Promise<void>
}

export interface HapticsAdapter {
  impactAsync: (style: string) => Promise<void>
  notificationAsync: (type: string) => Promise<void>
}

let customSecureStoreAdapter: SecureStoreAdapter | null = null
let customHapticsAdapter: HapticsAdapter | null = null

export function setSecureStoreAdapterForTesting(adapter: SecureStoreAdapter | null): void {
  customSecureStoreAdapter = adapter
}

export function setHapticsAdapterForTesting(adapter: HapticsAdapter | null): void {
  customHapticsAdapter = adapter
}

async function resolveSecureStore(): Promise<SecureStoreAdapter> {
  if (customSecureStoreAdapter)
    return customSecureStoreAdapter
  try {
    const mod = await import('expo-secure-store')
    if (
      typeof mod.getItemAsync === 'function'
      && typeof mod.setItemAsync === 'function'
      && typeof mod.deleteItemAsync === 'function'
    ) {
      return {
        getItemAsync: mod.getItemAsync,
        setItemAsync: mod.setItemAsync,
        deleteItemAsync: mod.deleteItemAsync,
      }
    }
  }
  catch {
    // Fall through to fail-closed error below.
  }
  throw new NativeSecureStorageError()
}

export async function triggerHapticImpact(style: HapticImpactStyle = 'light', enabled = true): Promise<void> {
  if (!enabled)
    return
  if (customHapticsAdapter) {
    try {
      await customHapticsAdapter.impactAsync(style)
    }
    catch {
      // Ignore haptics failure.
    }
    return
  }
  try {
    const Haptics = await import('expo-haptics')
    const map = {
      light: Haptics.ImpactFeedbackStyle.Light,
      medium: Haptics.ImpactFeedbackStyle.Medium,
      heavy: Haptics.ImpactFeedbackStyle.Heavy,
    }
    await Haptics.impactAsync(map[style])
  }
  catch {
    // Ignore when haptics are unsupported in current runtime.
  }
}

export async function triggerHapticNotification(type: HapticNotificationType, enabled = true): Promise<void> {
  if (!enabled)
    return
  if (customHapticsAdapter) {
    try {
      await customHapticsAdapter.notificationAsync(type)
    }
    catch {
      // Ignore haptics failure.
    }
    return
  }
  try {
    const Haptics = await import('expo-haptics')
    const map = {
      success: Haptics.NotificationFeedbackType.Success,
      warning: Haptics.NotificationFeedbackType.Warning,
      error: Haptics.NotificationFeedbackType.Error,
    }
    await Haptics.notificationAsync(map[type])
  }
  catch {
    // Ignore when haptics are unsupported in current runtime.
  }
}

/**
 * Reads persisted companion state from iOS Keychain / Android Keystore via `expo-secure-store`.
 * Strictly FAILS CLOSED with `NATIVE_SECURE_STORAGE_UNAVAILABLE` if native secure storage fails
 * (never falls back to unencrypted AsyncStorage or plaintext files).
 */
export async function secureStorageGet(key: string): Promise<string | null> {
  const store = await resolveSecureStore()
  try {
    return await store.getItemAsync(key)
  }
  catch (error) {
    if (error instanceof NativeSecureStorageError)
      throw error
    throw new NativeSecureStorageError()
  }
}

export async function secureStorageSet(key: string, value: string): Promise<void> {
  const store = await resolveSecureStore()
  try {
    await store.setItemAsync(key, value)
  }
  catch (error) {
    if (error instanceof NativeSecureStorageError)
      throw error
    throw new NativeSecureStorageError()
  }
}

export async function secureStorageRemove(key: string): Promise<void> {
  const store = await resolveSecureStore()
  try {
    await store.deleteItemAsync(key)
  }
  catch (error) {
    if (error instanceof NativeSecureStorageError)
      throw error
    throw new NativeSecureStorageError()
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    const Clipboard = await import('expo-clipboard')
    await Clipboard.setStringAsync(text)
    return true
  }
  catch {
    return false
  }
}

export async function readTextFromClipboard(): Promise<string> {
  try {
    const Clipboard = await import('expo-clipboard')
    return (await Clipboard.getStringAsync()) ?? ''
  }
  catch {
    return ''
  }
}
