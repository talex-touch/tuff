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

export interface NativeLiveActivityState {
  hostName: string
  activeWorkerCount: number
  pendingInboxCount: number
  phaseTag: 'idle' | 'working' | 'thinking' | 'waiting_approval' | 'completed' | 'error'
  startedAt?: number
}

export interface NativeWidgetSnapshot {
  hostName: string
  connected: boolean
  pendingInboxCount: number
  activeWorkerCount: number
  recentSessions: Array<{ id: string, title: string, status: string }>
  updatedAt: number
}

export interface NativeDiscoveredLanHost {
  hostId: string
  hostName: string
  lanUrl: string
}

export interface NativeSharedItem {
  kind: 'text' | 'url' | 'file'
  text?: string
  url?: string
  name?: string
  mimeType?: string
  dataBase64?: string
}

export interface BiometricAuthResult {
  verified: boolean
  method: 'faceid' | 'touchid' | 'biometric' | 'webauthn' | 'confirm_fallback' | 'cancelled'
  verifiedAt?: number
}

interface CapacitorPluginHandle {
  impact?: (options: { style: string }) => Promise<void>
  notification?: (options: { type: string }) => Promise<void>
  selectionChanged?: () => Promise<void>
  setStyle?: (options: { style: string }) => Promise<void>
  setBackgroundColor?: (options: { color: string }) => Promise<void>
  addListener?: (event: string, listener: (payload: Record<string, unknown>) => void) => Promise<{ remove: () => Promise<void> }> | { remove: () => void }
  getLaunchUrl?: () => Promise<{ url?: string } | null>
  requestPermissions?: () => Promise<{ camera?: string, receive?: string, speechRecognition?: string }>
  register?: () => Promise<void>
  scan?: (options?: Record<string, unknown>) => Promise<{ barcodes?: Array<{ rawValue?: string }> }>
  get?: (options: { key: string }) => Promise<{ value: string | null }>
  set?: (options: { key: string, value: string }) => Promise<void>
  remove?: (options: { key: string }) => Promise<void>
  authenticate?: (options: { reason: string, allowDeviceCredential?: boolean }) => Promise<{ verified?: boolean, biometryType?: string }>
  verifyIdentity?: (options: { reason: string }) => Promise<void>
  getPhoto?: (options: Record<string, unknown>) => Promise<{ base64String?: string, format?: string }>
  start?: (options: Record<string, unknown>) => Promise<{ matches?: string[] }>
  stop?: () => Promise<void>
  updateLiveActivity?: (options: Record<string, unknown>) => Promise<{ activityPushToken?: string }>
  endLiveActivity?: () => Promise<void>
  syncWidgetSnapshot?: (options: Record<string, unknown>) => Promise<void>
  discoverLanHosts?: () => Promise<{ hosts?: NativeDiscoveredLanHost[] }>
  consumePendingShareItems?: () => Promise<{ items?: NativeSharedItem[] }>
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

export async function triggerHapticSelection(enabled = true): Promise<void> {
  if (!enabled)
    return
  const haptics = getPlugin('Haptics')
  if (haptics?.selectionChanged) {
    try {
      await haptics.selectionChanged()
      return
    }
    catch {
      // Fall through to light impact fallback.
    }
  }
  if (hasNavigator() && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(4)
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
  if (statusBar) {
    try {
      await statusBar.setStyle?.({ style: isDark ? 'DARK' : 'LIGHT' })
      await statusBar.setBackgroundColor?.({ color: isDark ? '#0a0a0a' : '#f8f9fb' })
    }
    catch {
      // Ignore when running outside native container.
    }
  }
  // Keep native iOS/Android keyboard appearance synchronized with theme (L095).
  const keyboard = getPlugin('Keyboard')
  if (keyboard?.setStyle) {
    try {
      await keyboard.setStyle({ style: isDark ? 'DARK' : 'LIGHT' })
    }
    catch {
      // Ignore when keyboard style API is unavailable.
    }
  }
}

/**
 * High-risk ToolGateway & Worktree merge-back biometric confirmation gate (L085, L086).
 * Uses native FaceID / TouchID / Android BiometricPrompt when available; fails closed on user cancel.
 */
export async function authenticateBiometric(
  reason: string,
  options: { allowWebFallbackConfirm?: boolean } = {},
): Promise<BiometricAuthResult> {
  const companion = getPlugin('TuffCompanion')
  if (companion?.authenticate) {
    try {
      const res = await companion.authenticate({ reason, allowDeviceCredential: true })
      if (res?.verified === true) {
        const method =
          res.biometryType === 'faceId'
            ? 'faceid'
            : res.biometryType === 'touchId'
              ? 'touchid'
              : 'biometric'
        return { verified: true, method, verifiedAt: Date.now() }
      }
      return { verified: false, method: 'cancelled' }
    }
    catch {
      return { verified: false, method: 'cancelled' }
    }
  }

  const nativeBiometric = getPlugin('BiometricAuth') ?? getPlugin('NativeBiometric')
  if (nativeBiometric?.authenticate) {
    try {
      const res = await nativeBiometric.authenticate({ reason, allowDeviceCredential: true })
      return res?.verified !== false
        ? { verified: true, method: 'biometric', verifiedAt: Date.now() }
        : { verified: false, method: 'cancelled' }
    }
    catch {
      return { verified: false, method: 'cancelled' }
    }
  }
  if (nativeBiometric?.verifyIdentity) {
    try {
      await nativeBiometric.verifyIdentity({ reason })
      return { verified: true, method: 'biometric', verifiedAt: Date.now() }
    }
    catch {
      return { verified: false, method: 'cancelled' }
    }
  }

  if (options.allowWebFallbackConfirm) {
    return { verified: true, method: 'confirm_fallback', verifiedAt: Date.now() }
  }
  return { verified: false, method: 'cancelled' }
}

/**
 * Registers for zero-knowledge APNs / FCM wake push notifications (L084).
 */
export async function registerNativePushNotifications(callbacks: {
  onToken: (token: string, platform: 'ios' | 'android') => void
  onNotificationTap?: (route: string) => void
}): Promise<() => void> {
  const push = getPlugin('PushNotifications')
  if (!push?.register)
    return () => {}

  const removers: Array<() => void> = []
  const platform = detectMobilePlatform() === 'android' ? 'android' : 'ios'
  try {
    if (push.requestPermissions) {
      const perm = await push.requestPermissions()
      if (perm?.receive && perm.receive !== 'granted')
        return () => {}
    }
    if (push.addListener) {
      const regHandle = await push.addListener('registration', (payload) => {
        const val = typeof payload.value === 'string' ? payload.value.trim() : ''
        if (val)
          callbacks.onToken(val, platform)
      })
      if (regHandle && 'remove' in regHandle)
        removers.push(() => { void regHandle.remove() })

      const tapHandle = await push.addListener('pushNotificationActionPerformed', (payload) => {
        const data = (payload.notification as { data?: Record<string, unknown> } | undefined)?.data
        const route = typeof data?.route === 'string' ? data.route : '/inbox'
        callbacks.onNotificationTap?.(route)
      })
      if (tapHandle && 'remove' in tapHandle)
        removers.push(() => { void tapHandle.remove() })
    }
    await push.register()
  }
  catch {
    // Best-effort native push registration.
  }

  return () => {
    for (const dispose of removers)
      dispose()
  }
}

export async function updateNativeLiveActivity(
  state: NativeLiveActivityState,
): Promise<{ activityPushToken?: string }> {
  const plugin = getPlugin('TuffCompanion')
  if (!plugin?.updateLiveActivity)
    return {}
  try {
    return await plugin.updateLiveActivity({ ...state })
  }
  catch {
    return {}
  }
}

export async function endNativeLiveActivity(): Promise<void> {
  const plugin = getPlugin('TuffCompanion')
  if (!plugin?.endLiveActivity)
    return
  try {
    await plugin.endLiveActivity()
  }
  catch {
    // Ignore teardown errors outside native container.
  }
}

export async function syncNativeWidgetSnapshot(snapshot: NativeWidgetSnapshot): Promise<void> {
  const plugin = getPlugin('TuffCompanion')
  if (!plugin?.syncWidgetSnapshot)
    return
  try {
    await plugin.syncWidgetSnapshot({ ...snapshot })
  }
  catch {
    // Ignore outside native container.
  }
}

export async function discoverNativeLanHosts(): Promise<NativeDiscoveredLanHost[]> {
  const plugin = getPlugin('TuffCompanion')
  if (!plugin?.discoverLanHosts)
    return []
  try {
    const res = await plugin.discoverLanHosts()
    return Array.isArray(res?.hosts) ? res.hosts : []
  }
  catch {
    return []
  }
}

export async function consumeNativeShareItems(): Promise<NativeSharedItem[]> {
  const plugin = getPlugin('TuffCompanion')
  if (!plugin?.consumePendingShareItems)
    return []
  try {
    const res = await plugin.consumePendingShareItems()
    return Array.isArray(res?.items) ? res.items : []
  }
  catch {
    return []
  }
}

export async function captureNativeCameraPhoto(): Promise<{ base64: string, mimeType: string, name: string } | null> {
  const camera = getPlugin('Camera')
  if (!camera?.getPhoto)
    return null
  try {
    const res = await camera.getPhoto({
      resultType: 'base64',
      source: 'PROMPT',
      quality: 85,
    })
    if (!res?.base64String)
      return null
    const fmt = (res.format || 'jpeg').toLowerCase()
    return {
      base64: res.base64String,
      mimeType: fmt === 'png' ? 'image/png' : 'image/jpeg',
      name: `photo-${Date.now()}.${fmt === 'png' ? 'png' : 'jpg'}`,
    }
  }
  catch {
    return null
  }
}

export function isNativeSpeechRecognitionAvailable(): boolean {
  const plugin = getPlugin('SpeechRecognition') ?? getPlugin('TuffCompanion')
  return Boolean(plugin?.start)
}

export async function startNativeSpeechRecognition(
  locale: string,
  onPartial: (text: string) => void,
): Promise<{ stop: () => Promise<void> } | null> {
  const plugin = getPlugin('SpeechRecognition') ?? getPlugin('TuffCompanion')
  if (!plugin?.start)
    return null
  let disposed = false
  let listenerRemove: (() => void) | null = null
  try {
    if (plugin.requestPermissions) {
      const perm = await plugin.requestPermissions()
      if (perm?.speechRecognition && perm.speechRecognition !== 'granted')
        return null
    }
    if (plugin.addListener) {
      const handle = await plugin.addListener('partialResults', (payload) => {
        if (disposed)
          return
        const matches = payload.matches
        if (Array.isArray(matches) && typeof matches[0] === 'string')
          onPartial(matches[0])
      })
      if (handle && 'remove' in handle)
        listenerRemove = () => { void handle.remove() }
    }
    void plugin.start({ language: locale, partialResults: true, popup: false }).then((res) => {
      if (!disposed && Array.isArray(res?.matches) && typeof res.matches[0] === 'string')
        onPartial(res.matches[0])
    }).catch((error) => {
      console.warn('[native-bridge] speech recognition start failed', error)
    })
    return {
      async stop() {
        disposed = true
        listenerRemove?.()
        listenerRemove = null
        await plugin.stop?.().catch((error) => {
          console.warn('[native-bridge] speech recognition stop failed', error)
        })
      },
    }
  }
  catch {
    listenerRemove?.()
    return null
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
 * - Web/PWA browser mode: explicitly scoped to browser `localStorage` for non-secret preferences;
 *   sensitive credentials use `pwa-credential-store.ts`.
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
