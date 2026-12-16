import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { BrowserWindow, WebContents } from 'electron'
import type { AppDestinationId } from '../../../shared/app-destinations'
import { AppEvents } from '@talex-touch/utils/transport/events'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import { isSafePathSegment } from '@talex-touch/utils/common/utils/safe-path'
import { getAppDestination, isAppDestinationId } from '../../../shared/app-destinations'
import {
  applicationRoute,
  conversationRoute,
  pluginRoute
} from '../../../shared/app-surface-routes'

/**
 * The runtime surface the destination navigation service needs.
 *
 * It is structural rather than the `TouchApp` class on purpose: the provider, tray,
 * Assistant, local-AI and the privileged plugin host all resolve the same instance,
 * and importing the app class here would drag the whole main-process graph into a
 * service that only needs a window and a channel. `channel` stays optional because
 * the shared `TalexTouch.TouchApp` interface does not declare it, while every
 * concrete runtime instance carries one.
 */
export interface AppDestinationRuntime {
  readonly window: { readonly window: BrowserWindow }
  readonly channel?: unknown
  readonly ensureMainWindow?: (options?: { show?: boolean; load?: boolean }) => unknown
}

export type AppDestinationOpenStatus = 'opened' | 'queued' | 'unavailable'

export type AppDestinationUnavailableReason =
  | 'window-unavailable'
  | 'renderer-unavailable'
  | 'destination-unavailable'
  | 'conversation-unavailable'
  | 'application-unavailable'
  | 'plugin-unavailable'

export interface AppDestinationOpenResult {
  readonly status: AppDestinationOpenStatus
  readonly destinationId: AppDestinationId
  readonly reason?: AppDestinationUnavailableReason
}

export interface AppConversationOpenResult {
  readonly status: AppDestinationOpenStatus
  readonly conversationId: string
  readonly reason?: AppDestinationUnavailableReason
}

export interface AppApplicationOpenResult {
  readonly status: AppDestinationOpenStatus
  /** The path the page is asked to select, already normalized; empty when it was refused. */
  readonly applicationPath: string
  readonly reason?: AppDestinationUnavailableReason
}

export interface AppPluginOpenResult {
  readonly status: AppDestinationOpenStatus
  /** The plugin the detail page is asked to show, already normalized; empty when refused. */
  readonly pluginName: string
  readonly reason?: AppDestinationUnavailableReason
}

/**
 * The only shape a conversation id may have to become part of a route.
 *
 * Conversation ids are UUIDs today, but the boundary is not "is it a UUID": it is that the id
 * cannot carry a separator, a percent escape, a query or a fragment, so no caller — a crafted
 * search result, a plugin, a future id scheme — can turn this into navigation anywhere else.
 * Loose enough to survive an id-scheme change, strict enough that the route stays inside `/home/c/`.
 */
const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/

/** `null` when `value` may not be used in a route. */
export function normalizeConversationId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return CONVERSATION_ID_PATTERN.test(trimmed) ? trimmed : null
}

/**
 * Longest application path the applications route accepts.
 *
 * Not a filesystem limit: it is the point past which the value is no longer an entry path but a
 * caller dumping text into a query string.
 */
const APPLICATION_PATH_MAX_LENGTH = 1_024

/**
 * Whether the value carries a control character — anything below a space, plus DEL.
 *
 * Written as a scan rather than a character class: `no-control-regex` forbids the literal escapes,
 * and the set is short enough to name directly instead of disabling the rule for one line.
 */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/**
 * `null` when `value` may not be used in a route.
 *
 * The boundary is deliberately not "is it a real path": entries arrive as macOS bundle
 * directories, Windows `shell:AppsFolder\…` ids and UNC shares, so judging shape here would
 * refuse real applications. What a route cannot carry is an empty value, one too long to be a
 * path, or one with a control character in it — everything a path may legitimately hold is
 * percent-encoded by {@link applicationRoute}.
 */
export function normalizeApplicationPath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > APPLICATION_PATH_MAX_LENGTH) return null
  return hasControlCharacter(trimmed) ? null : trimmed
}

/** Longest plugin name a route accepts; npm's package-name ceiling. */
const PLUGIN_NAME_MAX_LENGTH = 214

/**
 * `null` when `value` may not name a plugin in a route: a plugin name is its folder name, so it is
 * one path segment — no separator, no `.`/`..`, no control character.
 */
export function normalizePluginName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > PLUGIN_NAME_MAX_LENGTH || hasControlCharacter(trimmed)) {
    return null
  }
  return isSafePathSegment(trimmed) ? trimmed : null
}

/**
 * Per-call hook for callers that must fence their own authority.
 *
 * `beforeEffect` runs immediately before every native mutation the open performs —
 * the minimized restore, `show`, `focus`, and the routed broadcast — so a caller such
 * as the privileged plugin host can re-validate its activation generation between
 * individual effects instead of only around the whole call. A throw from the hook is
 * a caller-authority failure and propagates untouched; it is never converted into an
 * unavailable result.
 */
export interface AppDestinationOpenOptions {
  readonly beforeEffect?: () => void
}

const services = new WeakMap<object, AppDestinationNavigationService>()

/**
 * Owns the one main-window reveal plus allowlisted route delivery sequence.
 *
 * Callers hand it a destination ID only; the route comes from the shared catalog, so a
 * search result, tray item or plugin can never inject an arbitrary renderer path. Delivery
 * waits for the primary renderer's readiness announcement — sent once its navigate listener
 * is registered, not at preload metadata time — and keeps only the latest route, which
 * is what makes a request issued during a reload land on the surface the user asked for
 * instead of being dropped or replayed twice.
 */
export class AppDestinationNavigationService {
  private ready = false
  private pendingRoute: string | null = null
  private observedWebContents: WebContents | null = null
  private failedDeliveryWebContents: WebContents | null = null
  private observedWindow: BrowserWindow | null = null
  private transport: ITuffTransportMain | null = null

  constructor(private readonly runtime: AppDestinationRuntime) {}

  open(
    destinationId: AppDestinationId,
    options?: AppDestinationOpenOptions
  ): AppDestinationOpenResult {
    if (!isAppDestinationId(destinationId)) {
      return { status: 'unavailable', destinationId, reason: 'destination-unavailable' }
    }

    return { destinationId, ...this.reveal(getAppDestination(destinationId).route, options) }
  }

  /**
   * Reveal the window and open one stored conversation.
   *
   * A conversation is the one destination a catalog row cannot name — the catalog is static, and
   * these come out of the database one query at a time — so the id is validated here and turned
   * into a `/home/c/:id` path by the shared surface table instead of being handed in as a route.
   */
  openConversation(
    conversationId: string,
    options?: AppDestinationOpenOptions
  ): AppConversationOpenResult {
    const id = normalizeConversationId(conversationId)
    if (!id) {
      return { status: 'unavailable', conversationId, reason: 'conversation-unavailable' }
    }

    return { conversationId: id, ...this.reveal(conversationRoute(id), options) }
  }

  /**
   * Reveal the window and open one indexed application in the applications page.
   *
   * A second destination a catalog row cannot name: the entry is whichever application the user
   * was looking at in CoreBox, so the value is validated here and turned into the applications
   * route by the shared surface table rather than being handed in as a path.
   */
  openApplication(
    applicationPath: string,
    options?: AppDestinationOpenOptions
  ): AppApplicationOpenResult {
    const target = normalizeApplicationPath(applicationPath)
    if (!target) {
      return { status: 'unavailable', applicationPath: '', reason: 'application-unavailable' }
    }

    return { applicationPath: target, ...this.reveal(applicationRoute(target), options) }
  }

  /**
   * Reveal the window on one installed plugin's detail page.
   *
   * A third destination a catalog row cannot name: the plugin is whichever one the user managed in
   * CoreBox. Its name is validated here and turned into the plugin route by the shared surface
   * table, never handed in as a path.
   */
  openPlugin(pluginName: string, options?: AppDestinationOpenOptions): AppPluginOpenResult {
    const name = normalizePluginName(pluginName)
    if (!name) {
      return { status: 'unavailable', pluginName: '', reason: 'plugin-unavailable' }
    }

    return { pluginName: name, ...this.reveal(pluginRoute(name), options) }
  }

  /**
   * The one reveal plus route delivery sequence, shared by every entry point.
   *
   * `route === null` is the reveal-only destination: the native window comes forward and whatever
   * the renderer is showing stays where it is.
   */
  private reveal(
    route: string | null,
    options?: AppDestinationOpenOptions
  ): {
    status: AppDestinationOpenStatus
    reason?: AppDestinationUnavailableReason
  } {
    let window = this.resolveWindow()
    if (!window) {
      this.resetForUnavailableWindow()
      return { status: 'unavailable', reason: 'window-unavailable' }
    }

    const beforeEffect = options?.beforeEffect
    let webContents = window.webContents
    if (
      (!webContents || webContents.isDestroyed()) &&
      typeof this.runtime.ensureMainWindow === 'function'
    ) {
      beforeEffect?.()
      try {
        this.runtime.ensureMainWindow({ show: false, load: true })
      } catch {
        this.resetForUnavailableRenderer()
        return { status: 'unavailable', reason: 'renderer-unavailable' }
      }
      window = this.resolveWindow()
      if (!window) {
        this.resetForUnavailableWindow()
        return { status: 'unavailable', reason: 'window-unavailable' }
      }
      webContents = window.webContents
    }

    if (!webContents || webContents.isDestroyed()) {
      this.resetForUnavailableRenderer()
      return { status: 'unavailable', reason: 'renderer-unavailable' }
    }

    this.observeRenderer(window, webContents)
    if (!this.revealWindow(window, beforeEffect)) {
      return { status: 'unavailable', reason: 'window-unavailable' }
    }

    if (route === null) {
      return { status: 'opened' }
    }

    const canRetryFailedDelivery = !this.ready && this.failedDeliveryWebContents === webContents
    if (!this.ready && !canRetryFailedDelivery) {
      this.pendingRoute = route
      return { status: 'queued' }
    }

    beforeEffect?.()
    if (!this.broadcastRoute(window, route)) {
      // Never drop the requested destination. A later routed open may retry immediately only
      // when the same live renderer had already acknowledged readiness; a replacement renderer
      // must pass through its own readiness handshake first.
      this.pendingRoute = route
      this.ready = false

      const currentWindow = this.resolveWindow()
      if (!currentWindow) {
        this.resetForUnavailableWindow()
        return { status: 'unavailable', reason: 'window-unavailable' }
      }
      const currentWebContents = currentWindow.webContents
      if (!currentWebContents || currentWebContents.isDestroyed()) {
        this.resetForUnavailableRenderer()
        return { status: 'unavailable', reason: 'renderer-unavailable' }
      }
      if (currentWindow !== window || currentWebContents !== webContents) {
        this.observeRenderer(currentWindow, currentWebContents)
      } else {
        this.failedDeliveryWebContents = webContents
      }
      return { status: 'queued' }
    }

    this.ready = true
    this.pendingRoute = null
    this.failedDeliveryWebContents = null
    return { status: 'opened' }
  }

  markPrimaryRendererReady(senderId: number): void {
    const window = this.resolveWindow()
    if (!window) {
      this.resetForUnavailableWindow()
      return
    }

    const webContents = window.webContents
    if (!webContents || webContents.isDestroyed()) {
      this.resetForUnavailableRenderer()
      return
    }

    // Only the primary renderer may flip readiness: a CoreBox or plugin view sending the
    // same handshake must not be able to release a route meant for the main window.
    if (senderId !== webContents.id) {
      return
    }

    this.observeRenderer(window, webContents)
    this.ready = true
    this.failedDeliveryWebContents = null

    const route = this.pendingRoute
    if (route === null) {
      return
    }
    if (this.broadcastRoute(window, route)) {
      this.pendingRoute = null
      return
    }
    // Delivery failed transiently. Retain both the latest route and the renderer that already
    // proved readiness, so either another handshake or the next routed open can retry it.
    this.ready = false
    this.failedDeliveryWebContents = webContents
  }

  /**
   * Clears readiness when the primary document is replaced.
   *
   * `did-start-loading` was too broad: an iframe, an `srcdoc` frame or an in-page
   * (same-document) navigation fires it too, and each would drop readiness that is in fact
   * still valid. Only a main-frame, non-in-place navigation replaces the renderer that
   * acknowledged readiness, and its listeners with it. The route requested before or during
   * that reload survives and is delivered by the next handshake.
   */
  private handleMainFrameNavigation = (
    _event: unknown,
    _url: string,
    isInPlace: boolean,
    isMainFrame: boolean
  ): void => {
    if (!isMainFrame || isInPlace) {
      return
    }
    this.ready = false
    this.failedDeliveryWebContents = null
  }

  private handleRendererLost = (): void => {
    // Crash or restart: readiness is gone, but the queued destination is still what the
    // user asked for, so it is kept for the next primary handshake.
    this.ready = false
    this.releaseObservedRenderer()
  }

  private handleWindowClosed = (): void => {
    this.ready = false
    this.pendingRoute = null
    this.releaseObservedRenderer()
  }

  private resetForUnavailableWindow(): void {
    this.ready = false
    this.pendingRoute = null
    this.releaseObservedRenderer()
  }

  private resetForUnavailableRenderer(): void {
    this.ready = false
    this.releaseObservedRenderer()
  }

  private observeRenderer(window: BrowserWindow, webContents: WebContents): void {
    if (this.observedWebContents === webContents && this.observedWindow === window) {
      return
    }
    this.ready = false
    // Detach from the previous renderer/window first: a crash-restart cycle must not leave
    // duplicate handlers feeding this service's readiness state.
    this.releaseObservedRenderer()
    this.observedWebContents = webContents
    this.observedWindow = window
    try {
      webContents.on('did-start-navigation', this.handleMainFrameNavigation)
      webContents.on('render-process-gone', this.handleRendererLost)
      window.once('closed', this.handleWindowClosed)
    } catch {
      // The renderer can already be gone between the availability check and this call.
    }
  }

  private releaseObservedRenderer(): void {
    const webContents = this.observedWebContents
    const window = this.observedWindow
    this.observedWebContents = null
    this.observedWindow = null
    this.failedDeliveryWebContents = null
    try {
      webContents?.removeListener('did-start-navigation', this.handleMainFrameNavigation)
      webContents?.removeListener('render-process-gone', this.handleRendererLost)
      window?.removeListener('closed', this.handleWindowClosed)
    } catch {
      // A destroyed WebContents/window has already dropped its listeners.
    }
  }

  private resolveWindow(): BrowserWindow | null {
    try {
      const window = this.runtime.window.window
      if (!window || window.isDestroyed()) {
        return null
      }
      return window
    } catch {
      return null
    }
  }

  private revealWindow(window: BrowserWindow, beforeEffect?: () => void): boolean {
    let minimized: boolean
    try {
      minimized = window.isMinimized()
    } catch {
      return false
    }
    if (minimized) {
      beforeEffect?.()
      if (!this.applyWindowEffect(() => window.restore())) {
        return false
      }
    }
    beforeEffect?.()
    if (!this.applyWindowEffect(() => window.show())) {
      return false
    }
    beforeEffect?.()
    return this.applyWindowEffect(() => window.focus())
  }

  private applyWindowEffect(effect: () => void): boolean {
    try {
      effect()
      return true
    } catch {
      return false
    }
  }

  private broadcastRoute(window: BrowserWindow, route: string): boolean {
    const channel = this.runtime.channel
    if (channel === undefined || channel === null) {
      return false
    }
    try {
      // `broadcastToWindow` is fire-and-forget by contract; the request/response `sendTo`
      // path times out after 60 seconds when the renderer does not answer navigation.
      this.getTransport(channel).broadcastToWindow(window.id, AppEvents.window.navigate, {
        path: route
      })
      return true
    } catch {
      // The window can disappear between readiness and delivery; the reveal already happened.
      return false
    }
  }

  private getTransport(channel: unknown): ITuffTransportMain {
    if (!this.transport) {
      const keyManager =
        (channel as { keyManager?: unknown } | null | undefined)?.keyManager ?? channel
      this.transport = getTuffTransportMain(channel, keyManager)
    }
    return this.transport
  }
}

/**
 * One service per runtime. The key is the runtime object itself (the `TouchApp` instance),
 * so every caller shares readiness state without a process-global mutable singleton and
 * without providers importing the navigation service's callers.
 */
export function getAppDestinationNavigationService(
  runtime: AppDestinationRuntime
): AppDestinationNavigationService {
  const key = runtime as object
  const existing = services.get(key)
  if (existing) {
    return existing
  }
  const created = new AppDestinationNavigationService(runtime)
  services.set(key, created)
  return created
}
