import { Buffer } from 'node:buffer'
import process from 'node:process'
import type {
  MaybePromise,
  ModuleDestroyContext,
  ModuleInitContext,
  ModuleKey
} from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import { clipboard, nativeImage, shell, systemPreferences, webContents } from 'electron'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { createLogger } from '../../utils/logger'
import { BaseModule } from '../abstract-base-module'
import { QuickCameraSearchProvider } from './camera-provider'
import {
  QuickCameraEvents,
  type QuickCameraCopyPngRequest,
  type QuickCameraCopyPngResult,
  type QuickCameraOpenResult,
  type QuickCameraState
} from './events'
import {
  createElectronQuickCameraWindowFactory,
  type QuickCameraWindowFactory,
  type QuickCameraWindowHandle
} from './window-factory'

export * from './camera-provider'
export * from './events'
export * from './session-policy'
export * from './window-factory'

const quickCameraLog = createLogger('QuickCamera')

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,'
const MAX_SNAPSHOT_PNG_BYTES = 12 * 1024 * 1024
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const CAMERA_PRIVACY_SETTINGS_URL: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
  win32: 'ms-settings:privacy-webcam'
}

export interface QuickCameraTransport {
  on: (event: unknown, handler: (payload: never, context: never) => unknown) => () => void
  notifyTo?: (target: unknown, event: unknown, payload: unknown) => void
}

export interface QuickCameraClipboardPort {
  writePngBuffer: (buffer: Buffer) => { ok: boolean; width?: number; height?: number }
}

export interface QuickCameraPermissionPort {
  getCameraStatus: () => 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown'
  askCameraAccess: () => Promise<boolean>
}

export interface QuickCameraModuleDeps {
  platform?: NodeJS.Platform
  windowFactory?: QuickCameraWindowFactory
  clipboardPort?: QuickCameraClipboardPort
  permissionPort?: QuickCameraPermissionPort
  openExternalUrl?: (url: string) => Promise<void>
  registerSearchProvider?: (provider: QuickCameraSearchProvider) => void
  unregisterSearchProvider?: (providerId: string) => void
  transport?: QuickCameraTransport
}

function assertHostOwnedQuickCamera(context: HandlerContext): void {
  const pluginId = context?.plugin?.name
  if (pluginId) {
    throw new Error(`[QuickCamera] Plugin '${pluginId}' cannot access Quick Camera`)
  }
}

function defaultClipboardPort(): QuickCameraClipboardPort {
  return {
    writePngBuffer: (buffer) => {
      const image = nativeImage.createFromBuffer(buffer)
      if (image.isEmpty()) {
        return { ok: false }
      }
      clipboard.writeImage(image)
      const size = image.getSize()
      return { ok: true, width: size.width, height: size.height }
    }
  }
}

function defaultPermissionPort(platform: NodeJS.Platform): QuickCameraPermissionPort {
  return {
    getCameraStatus: () => {
      if (platform !== 'darwin') return 'granted'
      try {
        const status = systemPreferences.getMediaAccessStatus('camera')
        if (
          status === 'granted' ||
          status === 'denied' ||
          status === 'restricted' ||
          status === 'not-determined'
        ) {
          return status
        }
        return 'unknown'
      } catch {
        return 'unknown'
      }
    },
    askCameraAccess: async () => {
      if (platform !== 'darwin') return true
      try {
        return await systemPreferences.askForMediaAccess('camera')
      } catch {
        return false
      }
    }
  }
}

export function decodeValidatedPngDataUrl(
  rawDataUrl: unknown
): { ok: true; buffer: Buffer } | { ok: false; reasonCode: string; message: string } {
  if (typeof rawDataUrl !== 'string' || !rawDataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    return {
      ok: false,
      reasonCode: 'QUICK_CAMERA_INVALID_PNG_PREFIX',
      message: 'Snapshot payload must be a base64 PNG data URL.'
    }
  }

  const base64Body = rawDataUrl.slice(PNG_DATA_URL_PREFIX.length).trim()
  if (!base64Body) {
    return {
      ok: false,
      reasonCode: 'QUICK_CAMERA_EMPTY_PNG',
      message: 'Snapshot payload is empty.'
    }
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64Body)) {
    return {
      ok: false,
      reasonCode: 'QUICK_CAMERA_INVALID_BASE64',
      message: 'Snapshot payload contains non-base64 characters.'
    }
  }

  // Approximate decoded byte upper bound before allocating the Buffer.
  const estimatedBytes = Math.ceil((base64Body.length * 3) / 4)
  if (estimatedBytes > MAX_SNAPSHOT_PNG_BYTES) {
    return {
      ok: false,
      reasonCode: 'QUICK_CAMERA_PNG_TOO_LARGE',
      message: `Snapshot exceeds ${MAX_SNAPSHOT_PNG_BYTES} byte safety limit.`
    }
  }

  const buffer = Buffer.from(base64Body, 'base64')
  if (
    buffer.length < PNG_SIGNATURE.length ||
    buffer.length > MAX_SNAPSHOT_PNG_BYTES ||
    !buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  ) {
    return {
      ok: false,
      reasonCode: 'QUICK_CAMERA_INVALID_PNG_BYTES',
      message: 'Snapshot payload does not contain valid PNG header bytes.'
    }
  }

  return { ok: true, buffer }
}

/**
 * On-demand floating Quick Camera preview module (#19).
 *
 * Zero-background-cost invariants (#20):
 * - NEVER pre-warms or creates a hidden window during `onInit()`.
 * - NEVER touches camera devices until the user invokes `Open Camera`.
 * - Immediately notifies the renderer to release all `MediaStreamTrack`s and destroys the
 *   floating `TouchWindow` completely on close (`0` background usage when closed).
 */
export class QuickCameraModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('QuickCamera')
  name: ModuleKey = QuickCameraModule.key

  private readonly platform: NodeJS.Platform
  private readonly windowFactory: QuickCameraWindowFactory
  private readonly clipboardPort: QuickCameraClipboardPort
  private readonly permissionPort: QuickCameraPermissionPort
  private readonly openExternalUrl: (url: string) => Promise<void>
  private readonly registerSearchProvider: (provider: QuickCameraSearchProvider) => void
  private readonly unregisterSearchProvider: (providerId: string) => void
  private readonly transportOverride?: QuickCameraTransport
  private readonly provider: QuickCameraSearchProvider

  private transport: QuickCameraTransport | null = null
  private activeWindow: QuickCameraWindowHandle | null = null
  private activeWindowClosedDisposer: (() => void) | null = null
  private openingPromise: Promise<QuickCameraOpenResult> | null = null
  private disposers: Array<() => void> = []
  private providerRegistered = false
  private destroyed = false

  constructor(deps: QuickCameraModuleDeps = {}) {
    super(QuickCameraModule.key, { create: false })
    this.platform = deps.platform ?? process.platform
    this.windowFactory = deps.windowFactory ?? createElectronQuickCameraWindowFactory()
    this.clipboardPort = deps.clipboardPort ?? defaultClipboardPort()
    this.permissionPort = deps.permissionPort ?? defaultPermissionPort(this.platform)
    this.openExternalUrl = deps.openExternalUrl ?? ((url) => shell.openExternal(url))
    this.registerSearchProvider =
      deps.registerSearchProvider ??
      ((provider) => {
        void import('../box-tool/search-engine/search-core')
          .then(({ SearchEngineCore }) => {
            SearchEngineCore.getInstance().registerProvider(provider)
          })
          .catch((error) => {
            quickCameraLog.warn('Failed to register QuickCamera search provider', { error })
          })
      })
    this.unregisterSearchProvider =
      deps.unregisterSearchProvider ??
      ((providerId) => {
        void import('../box-tool/search-engine/search-core')
          .then(({ SearchEngineCore }) => {
            SearchEngineCore.getInstance().unregisterProvider(providerId)
          })
          .catch(() => {
            // SearchEngineCore may already be torn down.
          })
      })
    this.transportOverride = deps.transport

    this.provider = new QuickCameraSearchProvider({
      openCamera: () => this.open()
    })
  }

  getSearchProvider(): QuickCameraSearchProvider {
    return this.provider
  }

  isOpen(): boolean {
    return Boolean(this.activeWindow && !this.activeWindow.isDestroyed())
  }

  getState(): QuickCameraState {
    const alive = this.isOpen()
    return {
      open: alive,
      webContentsId: alive && this.activeWindow ? this.activeWindow.webContentsId : null,
      platform: this.platform
    }
  }

  async open(): Promise<QuickCameraOpenResult> {
    if (this.destroyed) {
      return {
        ok: false,
        status: 'error',
        reasonCode: 'QUICK_CAMERA_DESTROYED',
        message: 'Quick Camera module is shut down.'
      }
    }

    if (this.activeWindow && !this.activeWindow.isDestroyed()) {
      this.activeWindow.show()
      this.activeWindow.focus()
      return { ok: true, status: 'focused' }
    }

    if (this.openingPromise) {
      return await this.openingPromise
    }

    const op = this.openFreshWindow()
    this.openingPromise = op
    try {
      return await op
    } finally {
      if (this.openingPromise === op) {
        this.openingPromise = null
      }
    }
  }

  close(): { ok: boolean } {
    const win = this.activeWindow
    this.activeWindowClosedDisposer?.()
    this.activeWindowClosedDisposer = null
    this.activeWindow = null

    if (win && !win.isDestroyed()) {
      this.notifyPrepareClose(win.webContentsId)
      try {
        win.destroy()
      } catch (error) {
        quickCameraLog.warn('Failed to destroy Quick Camera window cleanly', { error })
      }
    }
    return { ok: true }
  }

  copySnapshotPng(request: QuickCameraCopyPngRequest): QuickCameraCopyPngResult {
    const decoded = decodeValidatedPngDataUrl(request?.dataUrl)
    if (!decoded.ok) {
      return {
        ok: false,
        reasonCode: decoded.reasonCode,
        message: decoded.message
      }
    }

    try {
      const written = this.clipboardPort.writePngBuffer(decoded.buffer)
      if (!written.ok) {
        return {
          ok: false,
          reasonCode: 'QUICK_CAMERA_CLIPBOARD_DECODE_FAILED',
          message: 'Captured PNG could not be decoded into a clipboard image.'
        }
      }
      return {
        ok: true,
        width: written.width,
        height: written.height,
        bytes: decoded.buffer.length
      }
    } catch (error) {
      return {
        ok: false,
        reasonCode: 'QUICK_CAMERA_CLIPBOARD_WRITE_FAILED',
        message: error instanceof Error ? error.message : 'Failed to write snapshot to clipboard.'
      }
    }
  }

  async openPrivacySettings(): Promise<{ ok: boolean; reasonCode?: string }> {
    const settingsUrl = CAMERA_PRIVACY_SETTINGS_URL[this.platform]
    if (!settingsUrl) {
      return { ok: false, reasonCode: 'QUICK_CAMERA_SETTINGS_UNSUPPORTED' }
    }
    try {
      await this.openExternalUrl(settingsUrl)
      return { ok: true }
    } catch {
      return { ok: false, reasonCode: 'QUICK_CAMERA_SETTINGS_OPEN_FAILED' }
    }
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    this.destroyed = false
    this.registerTransportHandlers(ctx)
    if (!this.providerRegistered) {
      this.registerSearchProvider(this.provider)
      this.providerRegistered = true
    }
    // Strict lazy-load invariant (#20): zero window creation, zero media probes, zero timers.
  }

  onDestroy(_ctx: ModuleDestroyContext<TalexEvents>): MaybePromise<void> {
    this.destroyed = true
    this.close()
    this.windowFactory.dispose?.()
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // ignore cleanup errors
      }
    }
    this.transport = null
    if (this.providerRegistered) {
      this.unregisterSearchProvider(this.provider.id)
      this.providerRegistered = false
    }
  }

  private async openFreshWindow(): Promise<QuickCameraOpenResult> {
    const permissionStatus = this.permissionPort.getCameraStatus()
    if (permissionStatus === 'denied' || permissionStatus === 'restricted') {
      return {
        ok: false,
        status: 'permission_denied',
        reasonCode: 'QUICK_CAMERA_PERMISSION_DENIED',
        message: `Camera permission is ${permissionStatus}.`,
        recoveryHint:
          'Grant Camera access to Tuff in System Settings > Privacy & Security > Camera.'
      }
    }

    if (permissionStatus === 'not-determined') {
      const granted = await this.permissionPort.askCameraAccess()
      if (!granted) {
        return {
          ok: false,
          status: 'permission_denied',
          reasonCode: 'QUICK_CAMERA_PERMISSION_DENIED',
          message: 'Camera permission was not granted.',
          recoveryHint:
            'Grant Camera access to Tuff in System Settings > Privacy & Security > Camera.'
        }
      }
    }

    if (this.destroyed) {
      return {
        ok: false,
        status: 'error',
        reasonCode: 'QUICK_CAMERA_DESTROYED',
        message: 'Quick Camera module is shut down.'
      }
    }

    let handle: QuickCameraWindowHandle | null = null
    try {
      handle = this.windowFactory.createWindow()
      this.activeWindow = handle
      this.activeWindowClosedDisposer = handle.onClosed(() => {
        if (this.activeWindow === handle) {
          this.activeWindow = null
          this.activeWindowClosedDisposer = null
        }
      })

      await handle.load()

      if (this.destroyed || this.activeWindow !== handle || handle.isDestroyed()) {
        if (!handle.isDestroyed()) {
          handle.destroy()
        }
        return {
          ok: false,
          status: 'error',
          reasonCode: 'QUICK_CAMERA_ABORTED',
          message: 'Quick Camera window closed before load completed.'
        }
      }

      handle.show()
      handle.focus()
      return { ok: true, status: 'opened' }
    } catch (error) {
      if (handle && !handle.isDestroyed()) {
        handle.destroy()
      }
      if (this.activeWindow === handle) {
        this.activeWindow = null
      }
      this.activeWindowClosedDisposer?.()
      this.activeWindowClosedDisposer = null
      return {
        ok: false,
        status: 'error',
        reasonCode: 'QUICK_CAMERA_OPEN_FAILED',
        message: error instanceof Error ? error.message : 'Failed to open Quick Camera preview.'
      }
    }
  }

  private notifyPrepareClose(webContentsId: number): void {
    if (!this.transport?.notifyTo) return
    try {
      const target = webContents.fromId?.(webContentsId)
      if (target && !target.isDestroyed()) {
        this.transport.notifyTo(target, QuickCameraEvents.prepareClose, undefined)
      }
    } catch {
      // Renderer may already be gone; proceed straight to destroy().
    }
  }

  private resolveTransport(ctx: ModuleInitContext<TalexEvents>): QuickCameraTransport | null {
    if (this.transportOverride) return this.transportOverride
    if (!ctx || (!ctx.runtime && !ctx.app)) return null
    const runtime = resolveMainRuntime(ctx, 'QuickCameraModule.onInit')
    return runtime.transport as unknown as QuickCameraTransport
  }

  private registerTransportHandlers(ctx: ModuleInitContext<TalexEvents>): void {
    for (const dispose of this.disposers.splice(0)) dispose()
    const transport = this.resolveTransport(ctx)
    this.transport = transport
    if (!transport) return

    this.disposers.push(
      transport.on(QuickCameraEvents.open, (async (_payload: void, context: HandlerContext) => {
        assertHostOwnedQuickCamera(context)
        return await this.open()
      }) as never),
      transport.on(QuickCameraEvents.close, ((_payload: void, context: HandlerContext) => {
        assertHostOwnedQuickCamera(context)
        return this.close()
      }) as never),
      transport.on(QuickCameraEvents.getState, ((_payload: void, context: HandlerContext) => {
        assertHostOwnedQuickCamera(context)
        return this.getState()
      }) as never),
      transport.on(QuickCameraEvents.copyPng, ((
        payload: QuickCameraCopyPngRequest,
        context: HandlerContext
      ) => {
        assertHostOwnedQuickCamera(context)
        return this.copySnapshotPng(payload)
      }) as never),
      transport.on(QuickCameraEvents.openPrivacySettings, (async (
        _payload: void,
        context: HandlerContext
      ) => {
        assertHostOwnedQuickCamera(context)
        return await this.openPrivacySettings()
      }) as never)
    )
  }
}

export const quickCameraModule = new QuickCameraModule()
