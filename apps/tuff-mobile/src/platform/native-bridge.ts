import { hasNavigator, hasWindow } from '@talex-touch/utils/env'

export type HapticImpactStyle = 'light' | 'medium' | 'heavy'
export type HapticNotificationType = 'success' | 'warning' | 'error'

export const NATIVE_SECURE_STORAGE_UNAVAILABLE = 'NATIVE_SECURE_STORAGE_UNAVAILABLE'

export class NativeSecureStorageError extends Error {
  readonly code = NATIVE_SECURE_STORAGE_UNAVAILABLE

  constructor(message = 'Native secure storage plugin is unavailable; refusing insecure fallback.') {
    super(message)
    this.name = 'NativeSecureStorageError'
  }
}

interface CapacitorPluginHandle {
  impact?: (options: { style: string }) => Promise<void>
  notification?: (options: { type: string }) => Promise<void>
  setStyle?: (options: { style: string }) => Promise<void>
  setBackgroundColor?: (options: { color: string }) => Promise<void>
  addListener?: (event: string, listener: (payload: Record<string, unknown>) => void) => Promise<{ remove: () => Promise<void> }> | { remove: () => void }
  getLaunchUrl?: () => Promise<{ url?: string } | null>
  requestPermissions?: () => Promise<{ camera?: string }>
  scan?: (options?: Record<string, unknown>) => Promise<{ barcodes?: Array<{ rawValue?: string }> }>
  get?: (options: { key: string }) => Promise<{ value: string | null }>
  set?: (options: { key: string, value: string }) => Promise<void>
  remove?: (options: { key: string }) => Promise<void>
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean
  getPlatform?: () => string
  Plugins?: Record<string, CapacitorPluginHandle | undefined>
}

function getCapacitor(): CapacitorGlobal | null {
  if (!hasWindow())
    return null
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor
  return cap ?? null
}

function getPlugin(name: string): CapacitorPluginHandle | null {
  const plugins = getCapacitor()?.Plugins
  if (!plugins)
    return null
  return plugins[name] ?? null
}

export function isNativeApp(): boolean {
  try {
    return Boolean(getCapacitor()?.isNativePlatform?.())
  }
  catch {
    return false
  }
}

export function detectMobilePlatform(): 'ios' | 'android' | 'web' {
  const capPlatform = getCapacitor()?.getPlatform?.()
  if (capPlatform === 'ios' || capPlatform === 'android')
    return capPlatform
  if (hasNavigator()) {
    const ua = navigator.userAgent || ''
    if (/iPhone|iPad|iPod/i.test(ua))
      return 'ios'
    if (/Android/i.test(ua))
      return 'android'
  }
  return 'web'
}

export async function triggerHapticImpact(style: HapticImpactStyle = 'light', enabled = true): Promise<void> {
  if (!enabled)
    return
  const haptics = getPlugin('Haptics')
  if (haptics?.impact) {
    try {
      await haptics.impact({ style: style.toUpperCase() })
      return
    }
    catch {
      // Fall through to web vibration fallback.
    }
  }
  if (hasNavigator() && typeof navigator.vibrate === 'function') {
    const ms = style === 'heavy' ? 24 : style === 'medium' ? 14 : 8
    try {
      navigator.vibrate(ms)
    }
    catch {
      // Ignore restricted vibration calls.
    }
  }
}

export async function triggerHapticNotification(type: HapticNotificationType, enabled = true): Promise<void> {
  if (!enabled)
    return
  const haptics = getPlugin('Haptics')
  if (haptics?.notification) {
    try {
      await haptics.notification({ type: type.toUpperCase() })
      return
    }
    catch {
      // Fall through to web vibration fallback.
    }
  }
  if (hasNavigator() && typeof navigator.vibrate === 'function') {
    const pattern = type === 'error' ? [18, 40, 24] : type === 'warning' ? [14, 30, 14] : [10]
    try {
      navigator.vibrate(pattern)
    }
    catch {
      // Ignore restricted vibration calls.
    }
  }
}

export async function syncNativeStatusBar(isDark: boolean): Promise<void> {
  const statusBar = getPlugin('StatusBar')
  if (!statusBar)
    return
  try {
    await statusBar.setStyle?.({ style: isDark ? 'DARK' : 'LIGHT' })
    await statusBar.setBackgroundColor?.({ color: isDark ? '#0a0a0a' : '#f8f9fb' })
  }
  catch {
    // Ignore when running outside native container.
  }
}

export function subscribeNativeKeyboard(onHeightChange: (heightPx: number) => void): () => void {
  const keyboard = getPlugin('Keyboard')
  if (!keyboard?.addListener)
    return () => {}

  let disposed = false
  const removers: Array<() => void> = []
  const register = (event: string, handler: (payload: Record<string, unknown>) => void) => {
    try {
      const maybePromise = keyboard.addListener?.(event, handler)
      if (maybePromise && typeof (maybePromise as Promise<{ remove: () => Promise<void> }>).then === 'function') {
        void (maybePromise as Promise<{ remove: () => Promise<void> }>).then((handle) => {
          if (disposed) {
            void handle.remove()
            return
          }
          removers.push(() => { void handle.remove() })
        }).catch(() => {})
      }
      else if (maybePromise && typeof (maybePromise as { remove: () => void }).remove === 'function') {
        removers.push(() => (maybePromise as { remove: () => void }).remove())
      }
    }
    catch {
      // Ignore listener setup failure.
    }
  }

  register('keyboardWillShow', (payload) => {
    if (disposed)
      return
    const h = Number(payload.keyboardHeight ?? 0)
    if (Number.isFinite(h))
      onHeightChange(Math.max(0, h))
  })
  register('keyboardDidShow', (payload) => {
    if (disposed)
      return
    const h = Number(payload.keyboardHeight ?? 0)
    if (Number.isFinite(h))
      onHeightChange(Math.max(0, h))
  })
  register('keyboardWillHide', () => {
    if (!disposed)
      onHeightChange(0)
  })
  register('keyboardDidHide', () => {
    if (!disposed)
      onHeightChange(0)
  })

  return () => {
    disposed = true
    for (const remove of removers)
      remove()
    removers.length = 0
  }
}

export function subscribeNativeAppResume(onResume: () => void): () => void {
  const app = getPlugin('App')
  if (!app?.addListener)
    return () => {}

  let disposed = false
  let cleanup: (() => void) | null = null
  try {
    const maybePromise = app.addListener('appStateChange', (payload) => {
      if (!disposed && payload.isActive === true)
        onResume()
    })
    if (maybePromise && typeof (maybePromise as Promise<{ remove: () => Promise<void> }>).then === 'function') {
      void (maybePromise as Promise<{ remove: () => Promise<void> }>).then((handle) => {
        if (disposed) {
          void handle.remove()
          return
        }
        cleanup = () => { void handle.remove() }
      }).catch(() => {})
    }
    else if (maybePromise && typeof (maybePromise as { remove: () => void }).remove === 'function') {
      cleanup = () => (maybePromise as { remove: () => void }).remove()
    }
  }
  catch {
    // Ignore native App plugin failures.
  }

  return () => {
    disposed = true
    cleanup?.()
    cleanup = null
  }
}

export function subscribeNativeAppUrlOpen(onUrl: (url: string) => void): () => void {
  const app = getPlugin('App')
  if (!app?.addListener && !app?.getLaunchUrl)
    return () => {}

  let disposed = false
  let cleanup: (() => void) | null = null
  let lastHandledUrl = ''

  const deliver = (rawUrl: unknown): void => {
    if (disposed || typeof rawUrl !== 'string')
      return
    const trimmed = rawUrl.trim()
    if (!trimmed || trimmed === lastHandledUrl)
      return
    lastHandledUrl = trimmed
    onUrl(trimmed)
  }

  try {
    const maybePromise = app.addListener?.('appUrlOpen', (payload) => {
      deliver(payload.url)
    })
    if (maybePromise && typeof (maybePromise as Promise<{ remove: () => Promise<void> }>).then === 'function') {
      void (maybePromise as Promise<{ remove: () => Promise<void> }>).then((handle) => {
        if (disposed) {
          void handle.remove()
          return
        }
        cleanup = () => { void handle.remove() }
      }).catch(() => {})
    }
    else if (maybePromise && typeof (maybePromise as { remove: () => void }).remove === 'function') {
      cleanup = () => (maybePromise as { remove: () => void }).remove()
    }
  }
  catch {
    // Ignore native App plugin listener failures.
  }

  if (typeof app.getLaunchUrl === 'function') {
    void app.getLaunchUrl()
      .then((res) => {
        deliver(res?.url)
      })
      .catch(() => {})
  }

  return () => {
    disposed = true
    cleanup?.()
    cleanup = null
  }
}

export async function scanNativeQrCode(): Promise<string | null> {
  const scanner = getPlugin('BarcodeScanner')
  if (!scanner?.scan)
    return null
  try {
    if (typeof scanner.requestPermissions === 'function') {
      const perms = await scanner.requestPermissions()
      if (perms?.camera && perms.camera !== 'granted' && perms.camera !== 'limited')
        return null
    }
    const res = await scanner.scan({ formats: ['QR_CODE'] })
    const raw = res?.barcodes?.[0]?.rawValue?.trim()
    return raw || null
  }
  catch {
    return null
  }
}

function isSecureStorageMissingKeyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /does not exist|not found/i.test(message)
}

function requireNativeSecureStorage(): CapacitorPluginHandle {
  const secure = getPlugin('SecureStoragePlugin')
  if (!secure?.get || !secure?.set || !secure?.remove)
    throw new NativeSecureStorageError()
  return secure
}

/**
 * Reads persisted companion state.
 * - Native Capacitor container: strictly uses `SecureStoragePlugin` (`capacitor-secure-storage-plugin`)
 *   and FAILS CLOSED with `NATIVE_SECURE_STORAGE_UNAVAILABLE` if unavailable or failing (never falls
 *   back to plaintext `Preferences` or `localStorage`). Missing keys return `null`.
 * - Web/PWA browser mode: explicitly scoped to browser `localStorage`.
 */
export async function secureStorageGet(key: string): Promise<string | null> {
  if (isNativeApp()) {
    const secure = requireNativeSecureStorage()
    try {
      const res = await secure.get!({ key })
      return res?.value ?? null
    }
    catch (error) {
      if (isSecureStorageMissingKeyError(error))
        return null
      throw new NativeSecureStorageError()
    }
  }
  if (!hasWindow())
    return null
  try {
    return window.localStorage.getItem(key)
  }
  catch {
    return null
  }
}

export async function secureStorageSet(key: string, value: string): Promise<void> {
  if (isNativeApp()) {
    const secure = requireNativeSecureStorage()
    try {
      await secure.set!({ key, value })
      return
    }
    catch {
      throw new NativeSecureStorageError()
    }
  }
  if (!hasWindow())
    return
  try {
    window.localStorage.setItem(key, value)
  }
  catch {
    // Ignore browser quota or storage restrictions.
  }
}

export async function secureStorageRemove(key: string): Promise<void> {
  if (isNativeApp()) {
    const secure = requireNativeSecureStorage()
    try {
      await secure.remove!({ key })
      return
    }
    catch {
      throw new NativeSecureStorageError()
    }
  }
  if (!hasWindow())
    return
  try {
    window.localStorage.removeItem(key)
  }
  catch {
    // Ignore browser storage errors.
  }
}
