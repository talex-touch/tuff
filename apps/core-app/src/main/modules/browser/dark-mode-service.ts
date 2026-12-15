import type { BrowserDarkMode } from '@talex-touch/utils/common/storage/entity/app-settings'
import {
  DEFAULT_BROWSER_DARK_MODE,
  normalizeBrowserDarkMode,
  normalizeBrowserHost,
  normalizeBrowserHostList
} from '@talex-touch/utils/common/storage/entity/app-settings'
import { isHostMatchedByList } from './adblock-service'

export interface DarkModeGuestWebContents {
  readonly id: number
  isDestroyed: () => boolean
  getURL: () => string
  insertCSS: (css: string) => Promise<string>
  removeInsertedCSS: (key: string) => Promise<void>
  executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>
  on(event: 'dom-ready', listener: () => void): unknown
  on(event: 'did-navigate', listener: () => void): unknown
  on(
    event: 'did-start-navigation',
    listener: (event: unknown, url: string, isInPlace: boolean, isMainFrame: boolean) => void
  ): unknown
  on(event: 'destroyed', listener: () => void): unknown
  removeListener?(event: 'dom-ready', listener: () => void): unknown
  removeListener?(event: 'did-navigate', listener: () => void): unknown
  removeListener?(
    event: 'did-start-navigation',
    listener: (event: unknown, url: string, isInPlace: boolean, isMainFrame: boolean) => void
  ): unknown
  removeListener?(event: 'destroyed', listener: () => void): unknown
  off?(event: 'dom-ready', listener: () => void): unknown
  off?(event: 'did-navigate', listener: () => void): unknown
  off?(
    event: 'did-start-navigation',
    listener: (event: unknown, url: string, isInPlace: boolean, isMainFrame: boolean) => void
  ): unknown
  off?(event: 'destroyed', listener: () => void): unknown
}

export interface BrowserDarkModeSnapshot {
  mode: BrowserDarkMode
  excludedHosts: string[]
  hostDark: boolean
}

export interface BrowserDarkModeServiceOptions {
  mode?: BrowserDarkMode
  excludedHosts?: string[]
  featureEnabled?: boolean
  /** Returns whether the host Tuff UI / OS currently uses dark colors. */
  isHostDark?: () => boolean
  /** Subscribes to host theme updates; returns an unsubscribe disposer. */
  subscribeHostDark?: (listener: (isDark: boolean) => void) => () => void
  /** Injectable detector for tests; defaults to running `NATIVE_DARK_DETECTION_SCRIPT`. */
  detectNativeDark?: (webContents: DarkModeGuestWebContents) => Promise<boolean>
  onStateChanged?: () => void
}

interface TrackedDarkModeGuest {
  id: number
  webContents: DarkModeGuestWebContents
  cssKey: string | null
  appliedMode: 'auto' | 'force' | null
  pendingRemoval: Promise<void> | null
  generation: number
  disposed: boolean
  listenersAttached: boolean
  attachListeners: () => void
  cleanupListeners: () => void
}

/**
 * Smart Dark Mode CSS injected into light web pages.
 *
 * Uses a mild hue-preserving inversion on `html` while counter-inverting raster/vector
 * media (`img`, `video`, `picture`, `canvas`, `svg`, background images) and neutralizing
 * nested media selectors so images and videos are never double-inverted.
 */
export const SMART_DARK_MODE_CSS = `
html {
  filter: invert(0.92) hue-rotate(180deg) !important;
  background-color: #111214 !important;
  color-scheme: dark !important;
}

img,
video,
picture,
canvas,
svg,
iframe,
embed,
object,
:not(html):not(body)[style*="background-image"] {
  filter: invert(1) hue-rotate(180deg) !important;
}

picture img,
svg svg,
svg img,
svg video,
svg canvas,
:not(html):not(body)[style*="background-image"] img,
:not(html):not(body)[style*="background-image"] video,
:not(html):not(body)[style*="background-image"] canvas,
:not(html):not(body)[style*="background-image"] svg {
  filter: none !important;
}
`.trim()

/**
 * Read-only guest page probe that checks whether the active document already
 * renders in dark mode natively (dark opaque background or declared dark `color-scheme`)
 * so `'auto'` mode avoids double-inverting natively dark websites.
 */
export const NATIVE_DARK_DETECTION_SCRIPT = `(() => {
  try {
    const parseColor = (raw) => {
      if (!raw || typeof raw !== 'string') return null;
      const match = raw.match(/rgba?\\(\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)(?:\\s*,\\s*(\\d+(?:\\.\\d+)?))?\\s*\\)/i);
      if (!match) return null;
      const r = Number(match[1]);
      const g = Number(match[2]);
      const b = Number(match[3]);
      const a = match[4] === undefined ? 1 : Number(match[4]);
      if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a)) return null;
      return { r, g, b, a };
    };
    const luminance = (c) => (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;

    const root = document.documentElement;
    const body = document.body;
    const bodyBg = body ? parseColor(getComputedStyle(body).backgroundColor) : null;
    const rootBg = root ? parseColor(getComputedStyle(root).backgroundColor) : null;
    const effectiveBg = (bodyBg && bodyBg.a > 0.1)
      ? bodyBg
      : (rootBg && rootBg.a > 0.1 ? rootBg : null);

    if (effectiveBg) {
      const lum = luminance(effectiveBg);
      if (lum < 0.42) return true;
      if (lum >= 0.65) return false;
    }

    const meta = document.querySelector('meta[name="color-scheme"], meta[name="supported-color-schemes"]');
    const metaContent = (meta && meta.getAttribute('content') || '').toLowerCase();
    if (/\\bdark\\b/.test(metaContent)) return true;

    const rootScheme = root ? (getComputedStyle(root).colorScheme || '').toLowerCase() : '';
    const bodyScheme = body ? (getComputedStyle(body).colorScheme || '').toLowerCase() : '';
    if (/\\bdark\\b/.test(rootScheme) || /\\bdark\\b/.test(bodyScheme)) return true;

    return false;
  } catch {
    return false;
  }
})()`

function isHttpOrHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

async function defaultDetectNativeDark(webContents: DarkModeGuestWebContents): Promise<boolean> {
  if (webContents.isDestroyed()) return false
  try {
    const result = await webContents.executeJavaScript(NATIVE_DARK_DETECTION_SCRIPT, false)
    return result === true
  } catch {
    return false
  }
}

function detachEventListener(
  webContents: DarkModeGuestWebContents,
  event: 'dom-ready' | 'did-navigate' | 'did-start-navigation' | 'destroyed',
  listener: (...args: never[]) => void
): void {
  if (typeof webContents.removeListener === 'function') {
    webContents.removeListener(event as never, listener as never)
  } else if (typeof webContents.off === 'function') {
    webContents.off(event as never, listener as never)
  }
}

export class BrowserDarkModeService {
  private mode: BrowserDarkMode
  private excludedHosts: Set<string>
  private featureEnabled: boolean
  private hostDark: boolean
  private readonly isHostDarkFn: () => boolean
  private readonly subscribeHostDarkFn?: (listener: (isDark: boolean) => void) => () => void
  private readonly detectNativeDarkFn: (webContents: DarkModeGuestWebContents) => Promise<boolean>
  private readonly onStateChanged?: () => void
  private unsubscribeHostDark: (() => void) | null = null
  private readonly guests = new Map<number, TrackedDarkModeGuest>()
  private disposed = false

  constructor(options: BrowserDarkModeServiceOptions = {}) {
    this.mode = normalizeBrowserDarkMode(options.mode ?? DEFAULT_BROWSER_DARK_MODE)
    this.excludedHosts = new Set(normalizeBrowserHostList(options.excludedHosts ?? []))
    this.featureEnabled = options.featureEnabled ?? true
    this.isHostDarkFn = options.isHostDark ?? (() => false)
    this.subscribeHostDarkFn = options.subscribeHostDark
    this.detectNativeDarkFn = options.detectNativeDark ?? defaultDetectNativeDark
    this.onStateChanged = options.onStateChanged
    this.hostDark = this.isHostDarkFn()

    if (this.featureEnabled) {
      this.ensureHostSubscription()
    }
  }

  private ensureHostSubscription(): void {
    if (this.disposed || this.unsubscribeHostDark || !this.subscribeHostDarkFn) return
    this.hostDark = this.isHostDarkFn()
    this.unsubscribeHostDark = this.subscribeHostDarkFn((nextDark) => {
      if (this.disposed) return
      const changed = this.hostDark !== nextDark
      this.hostDark = nextDark
      if (changed) {
        this.onStateChanged?.()
        if (this.featureEnabled && this.mode === 'auto') {
          void this.syncAllGuests()
        }
      }
    })
  }

  private teardownHostSubscription(): void {
    if (!this.unsubscribeHostDark) return
    const unsubscribe = this.unsubscribeHostDark
    this.unsubscribeHostDark = null
    try {
      unsubscribe()
    } catch {
      // Ignore host theme unsubscribe errors during teardown.
    }
  }

  getMode(): BrowserDarkMode {
    return this.mode
  }

  isFeatureEnabled(): boolean {
    return this.featureEnabled
  }

  isHostDark(): boolean {
    return this.hostDark
  }

  isHostExcluded(hostOrUrl: string | null | undefined): boolean {
    const host = normalizeBrowserHost(hostOrUrl)
    if (!host) return false
    return isHostMatchedByList(host, this.excludedHosts)
  }

  getTrackedGuestCount(): number {
    for (const [id, entry] of this.guests) {
      if (entry.disposed || entry.webContents.isDestroyed()) {
        entry.cleanupListeners()
        this.guests.delete(id)
      }
    }
    return this.guests.size
  }

  getInsertedCssKey(webContentsId: number): string | null {
    return this.guests.get(webContentsId)?.cssKey ?? null
  }

  setFeatureEnabled(enabled: boolean): void {
    if (this.featureEnabled === enabled) return
    this.featureEnabled = enabled
    if (enabled) {
      this.ensureHostSubscription()
      for (const [id, entry] of this.guests) {
        if (entry.disposed || entry.webContents.isDestroyed()) {
          entry.cleanupListeners()
          this.guests.delete(id)
          continue
        }
        entry.attachListeners()
      }
      void this.syncAllGuests()
    } else {
      this.teardownHostSubscription()
      for (const entry of this.guests.values()) {
        entry.cleanupListeners()
      }
      void this.removeCssFromAllGuests()
    }
  }

  setMode(mode: BrowserDarkMode): void {
    const normalized = normalizeBrowserDarkMode(mode)
    if (this.mode === normalized) return
    this.mode = normalized
    void this.syncAllGuests()
  }

  setExcludedHosts(hosts: readonly string[]): void {
    this.excludedHosts = new Set(normalizeBrowserHostList(hosts))
    void this.syncAllGuests()
  }

  toggleHost(hostOrUrl: string, excluded?: boolean): { host: string; excluded: boolean } | null {
    const host = normalizeBrowserHost(hostOrUrl)
    if (!host) return null

    const currentlyExcluded = isHostMatchedByList(host, this.excludedHosts)
    const nextExcluded = excluded ?? !currentlyExcluded
    if (nextExcluded) {
      this.excludedHosts.add(host)
    } else {
      for (const entry of Array.from(this.excludedHosts)) {
        if (host === entry || host.endsWith(`.${entry}`)) {
          this.excludedHosts.delete(entry)
        }
      }
    }
    void this.syncAllGuests()
    return { host, excluded: nextExcluded }
  }

  attachGuest(webContents: DarkModeGuestWebContents): () => void {
    if (this.disposed || webContents.isDestroyed()) {
      return () => {}
    }

    const existing = this.guests.get(webContents.id)
    if (existing) {
      this.detachGuest(existing, true)
    }

    const onDomReady = () => {
      void this.syncGuest(entry)
    }
    const onDidNavigate = () => {
      // Cross-document navigation committed: Chromium replaced the document so the old CSS key
      // no longer applies. (Aborted navigations never emit `did-navigate`, preserving the key.)
      entry.cssKey = null
      entry.appliedMode = null
      void this.syncGuest(entry)
    }
    const onDestroyed = () => {
      this.detachGuest(entry, false)
    }

    const entry: TrackedDarkModeGuest = {
      id: webContents.id,
      webContents,
      cssKey: null,
      appliedMode: null,
      pendingRemoval: null,
      generation: 0,
      disposed: false,
      listenersAttached: false,
      attachListeners: () => {
        if (entry.listenersAttached || entry.disposed || webContents.isDestroyed()) return
        entry.listenersAttached = true
        webContents.on('dom-ready', onDomReady)
        webContents.on('did-navigate', onDidNavigate)
        webContents.on('destroyed', onDestroyed)
      },
      cleanupListeners: () => {
        if (!entry.listenersAttached) return
        entry.listenersAttached = false
        detachEventListener(webContents, 'dom-ready', onDomReady)
        detachEventListener(webContents, 'did-navigate', onDidNavigate)
        detachEventListener(webContents, 'destroyed', onDestroyed)
      }
    }

    if (this.featureEnabled) {
      entry.attachListeners()
    }

    this.guests.set(entry.id, entry)

    if (this.featureEnabled && this.mode !== 'off' && isHttpOrHttpsUrl(webContents.getURL())) {
      void this.syncGuest(entry)
    }

    let active = true
    return () => {
      if (!active) return
      active = false
      this.detachGuest(entry, true)
    }
  }

  async syncAllGuests(): Promise<void> {
    if (this.disposed) return
    const entries = Array.from(this.guests.values())
    await Promise.all(entries.map((entry) => this.syncGuest(entry)))
  }

  private async removeCssFromAllGuests(): Promise<void> {
    const entries = Array.from(this.guests.values())
    await Promise.all(entries.map((entry) => this.removeCssFromGuest(entry)))
  }

  private async awaitPendingRemoval(entry: TrackedDarkModeGuest): Promise<void> {
    while (entry.pendingRemoval) {
      await entry.pendingRemoval
    }
  }

  private async removeCssKey(entry: TrackedDarkModeGuest, key: string): Promise<void> {
    const previous = entry.pendingRemoval
    const removal = (async () => {
      if (previous) {
        await previous
      }
      if (entry.webContents.isDestroyed()) return
      try {
        await entry.webContents.removeInsertedCSS(key)
      } catch {
        // Page may have navigated or closed mid-removal.
      }
    })()
    entry.pendingRemoval = removal
    try {
      await removal
    } finally {
      if (entry.pendingRemoval === removal) {
        entry.pendingRemoval = null
      }
    }
  }

  private async removeCssFromGuest(entry: TrackedDarkModeGuest): Promise<void> {
    entry.generation++
    const key = entry.cssKey
    entry.cssKey = null
    entry.appliedMode = null
    if (!key || entry.webContents.isDestroyed()) return
    await this.removeCssKey(entry, key)
  }

  private async syncGuest(entry: TrackedDarkModeGuest): Promise<void> {
    if (this.disposed || entry.disposed || entry.webContents.isDestroyed()) return

    const generation = ++entry.generation
    const url = entry.webContents.getURL()

    if (!this.featureEnabled || this.mode === 'off' || !isHttpOrHttpsUrl(url)) {
      await this.clearKeyIfCurrent(entry, generation)
      return
    }

    const host = normalizeBrowserHost(url)
    if (host && isHostMatchedByList(host, this.excludedHosts)) {
      await this.clearKeyIfCurrent(entry, generation)
      return
    }

    if (this.mode === 'auto') {
      if (!this.hostDark) {
        await this.clearKeyIfCurrent(entry, generation)
        return
      }

      // If we already injected our stylesheet in 'auto' mode, keep it without re-probing.
      // When transitioning from 'force' -> 'auto', remove the forced stylesheet first so
      // native-dark detection inspects the page's real un-inverted styles.
      if (entry.cssKey) {
        if (entry.appliedMode === 'auto') return
        await this.clearKeyIfCurrent(entry, generation)
        if (
          this.disposed ||
          entry.disposed ||
          entry.generation !== generation ||
          entry.webContents.isDestroyed()
        )
          return
      }

      // Wait for any in-flight CSS removal started by an earlier overlapping sync (e.g.
      // applyPersistedSettings calling setMode + setExcludedHosts back-to-back) before probing.
      if (entry.pendingRemoval) {
        await this.awaitPendingRemoval(entry)
        if (
          this.disposed ||
          entry.disposed ||
          entry.generation !== generation ||
          entry.webContents.isDestroyed()
        )
          return
      }

      const isNativelyDark = await this.detectNativeDarkFn(entry.webContents)
      if (
        this.disposed ||
        entry.disposed ||
        entry.generation !== generation ||
        entry.webContents.isDestroyed()
      )
        return
      if (isNativelyDark) return
    }

    if (entry.pendingRemoval) {
      await this.awaitPendingRemoval(entry)
      if (
        this.disposed ||
        entry.disposed ||
        entry.generation !== generation ||
        entry.webContents.isDestroyed()
      )
        return
    }

    if (entry.cssKey) {
      entry.appliedMode = this.mode
      return
    }

    try {
      const key = await entry.webContents.insertCSS(SMART_DARK_MODE_CSS)
      if (
        this.disposed ||
        entry.disposed ||
        entry.generation !== generation ||
        entry.webContents.isDestroyed()
      ) {
        if (!entry.webContents.isDestroyed()) {
          await entry.webContents.removeInsertedCSS(key).catch(() => {})
        }
        return
      }
      entry.cssKey = key
      entry.appliedMode = this.mode
    } catch {
      // Guest may have navigated or closed while inserting CSS.
    }
  }

  private async clearKeyIfCurrent(entry: TrackedDarkModeGuest, generation: number): Promise<void> {
    const key = entry.cssKey
    if (!key) return
    entry.cssKey = null
    entry.appliedMode = null
    if (entry.webContents.isDestroyed()) return
    await this.removeCssKey(entry, key)
    if (entry.generation !== generation) return
  }

  private detachGuest(entry: TrackedDarkModeGuest, removeCss: boolean): void {
    if (entry.disposed) return
    entry.disposed = true
    entry.generation++
    entry.cleanupListeners()
    if (this.guests.get(entry.id) === entry) {
      this.guests.delete(entry.id)
    }

    const key = entry.cssKey
    entry.cssKey = null
    entry.appliedMode = null
    if (removeCss && key && !entry.webContents.isDestroyed()) {
      void entry.webContents.removeInsertedCSS(key).catch(() => {})
    }
  }

  getState(): BrowserDarkModeSnapshot {
    return {
      mode: this.mode,
      excludedHosts: Array.from(this.excludedHosts),
      hostDark: this.hostDark
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.teardownHostSubscription()
    for (const entry of Array.from(this.guests.values())) {
      this.detachGuest(entry, true)
    }
    this.guests.clear()
  }
}
