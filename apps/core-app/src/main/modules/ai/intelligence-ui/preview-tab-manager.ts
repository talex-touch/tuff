/**
 * Thread-scoped multi-tab live preview manager with CDP accessibility snapshots,
 * 8-action DOM automation, JS evaluation, dialog/file-picker interception, 17-preset
 * CSS viewport resizing, appearance emulation, and bounded screencast recording
 * (`L040`, `L041`, `L042`, `L043`).
 *
 * Designed with an injectable `PreviewTabDriver` abstraction so real Electron
 * `WebContentsView` + `webContents.debugger` plugs directly in while unit tests
 * execute deterministically without spawning Chromium.
 */

import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { realpath as nodeRealpath, mkdir, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { isDeniedSensitiveToolPath } from '../../tool-gateway/tool-registry'
import { detectRasterImageMime } from './html-preview-service'

export const PREVIEW_MAX_TABS_PER_THREAD = 6
export const PREVIEW_MAX_GLOBAL_TABS = 16
export const PREVIEW_DEFAULT_TIMEOUT_MS = 15_000
export const PREVIEW_MAX_TIMEOUT_MS = 60_000
export const PREVIEW_SNAPSHOT_MAX_BYTES = 20 * 1024
export const PREVIEW_EVALUATE_MAX_EXPRESSION_CHARS = 64_000
export const PREVIEW_EVALUATE_MAX_RESULT_BYTES = 64 * 1024
export const PREVIEW_RECORDING_MAX_BYTES = 50 * 1024 * 1024
export const PREVIEW_RECORDING_MAX_DURATION_MS = 5 * 60 * 1000
export const PREVIEW_FREEFORM_MIN_DIMENSION = 240
export const PREVIEW_FREEFORM_MAX_DIMENSION = 3840
export const PREVIEW_MAX_URL_LENGTH = 2048
export const PREVIEW_MAX_DIAGNOSTICS = 64
export const PREVIEW_WAIT_POLL_INTERVAL_MS = 50

export type PreviewErrorCode =
  | 'PREVIEW_DISPOSED'
  | 'PREVIEW_INVALID_TARGET'
  | 'PREVIEW_URL_BLOCKED'
  | 'PREVIEW_TAB_NOT_FOUND'
  | 'PREVIEW_TAB_LIMIT_REACHED'
  | 'PREVIEW_TAB_OWNED_BY_USER'
  | 'PREVIEW_TAB_OWNED_BY_OTHER_AGENT'
  | 'PREVIEW_TAB_UNREACHABLE_RUNTIME'
  | 'PREVIEW_STALE_ARIA_REF'
  | 'PREVIEW_INVALID_ACTION'
  | 'PREVIEW_EVALUATE_TOO_LARGE'
  | 'PREVIEW_EVALUATE_FAILED'
  | 'PREVIEW_NO_PENDING_DIALOG'
  | 'PREVIEW_UPLOAD_PATH_DENIED'
  | 'PREVIEW_INVALID_VIEWPORT'
  | 'PREVIEW_TIMEOUT'
  | 'PREVIEW_ABORTED'
  | 'PREVIEW_RECORDING_ALREADY_ACTIVE'
  | 'PREVIEW_RECORDING_NOT_ACTIVE'
  | 'PREVIEW_RECORDING_LIMIT_EXCEEDED'

export class PreviewError extends Error {
  readonly code: PreviewErrorCode

  constructor(code: PreviewErrorCode, message: string) {
    super(message.includes(code) ? message : `${code}: ${message}`)
    this.name = 'PreviewError'
    this.code = code
  }
}

export function isPreviewError(error: unknown): error is PreviewError {
  return error instanceof PreviewError
}

export type PreviewTabOwner = 'user' | 'unclaimed' | `agent:${string}`
export type PreviewRuntimeKind = 'server' | 'desktop'
export type PreviewReadiness = 'load' | 'domContentLoaded' | 'none'
export type PreviewColorScheme = 'system' | 'light' | 'dark'
export type PreviewOrientation = 'portrait' | 'landscape'
export type PreviewResizeMode = 'fill' | 'freeform' | 'preset'

export const PREVIEW_DEVICE_PRESET_IDS = [
  'iphone-se',
  'iphone-xr',
  'iphone-12-pro',
  'iphone-14-pro-max',
  'pixel-7',
  'samsung-galaxy-s8-plus',
  'samsung-galaxy-s20-ultra',
  'ipad-mini',
  'ipad-air',
  'ipad-pro',
  'surface-pro-7',
  'surface-duo',
  'galaxy-z-fold-5',
  'asus-zenbook-fold',
  'samsung-galaxy-a51-71',
  'nest-hub',
  'nest-hub-max'
] as const

export type PreviewDevicePresetId = (typeof PREVIEW_DEVICE_PRESET_IDS)[number]

export interface PreviewDevicePresetSpec {
  readonly id: PreviewDevicePresetId
  readonly width: number
  readonly height: number
  readonly defaultOrientation: PreviewOrientation
}

export const PREVIEW_DEVICE_PRESETS: Readonly<
  Record<PreviewDevicePresetId, PreviewDevicePresetSpec>
> = Object.freeze({
  'iphone-se': { id: 'iphone-se', width: 375, height: 667, defaultOrientation: 'portrait' },
  'iphone-xr': { id: 'iphone-xr', width: 414, height: 896, defaultOrientation: 'portrait' },
  'iphone-12-pro': { id: 'iphone-12-pro', width: 390, height: 844, defaultOrientation: 'portrait' },
  'iphone-14-pro-max': {
    id: 'iphone-14-pro-max',
    width: 430,
    height: 932,
    defaultOrientation: 'portrait'
  },
  'pixel-7': { id: 'pixel-7', width: 412, height: 915, defaultOrientation: 'portrait' },
  'samsung-galaxy-s8-plus': {
    id: 'samsung-galaxy-s8-plus',
    width: 360,
    height: 740,
    defaultOrientation: 'portrait'
  },
  'samsung-galaxy-s20-ultra': {
    id: 'samsung-galaxy-s20-ultra',
    width: 412,
    height: 915,
    defaultOrientation: 'portrait'
  },
  'ipad-mini': { id: 'ipad-mini', width: 768, height: 1024, defaultOrientation: 'portrait' },
  'ipad-air': { id: 'ipad-air', width: 820, height: 1180, defaultOrientation: 'portrait' },
  'ipad-pro': { id: 'ipad-pro', width: 1024, height: 1366, defaultOrientation: 'portrait' },
  'surface-pro-7': {
    id: 'surface-pro-7',
    width: 912,
    height: 1368,
    defaultOrientation: 'portrait'
  },
  'surface-duo': { id: 'surface-duo', width: 540, height: 720, defaultOrientation: 'portrait' },
  'galaxy-z-fold-5': {
    id: 'galaxy-z-fold-5',
    width: 344,
    height: 882,
    defaultOrientation: 'portrait'
  },
  'asus-zenbook-fold': {
    id: 'asus-zenbook-fold',
    width: 853,
    height: 1280,
    defaultOrientation: 'portrait'
  },
  'samsung-galaxy-a51-71': {
    id: 'samsung-galaxy-a51-71',
    width: 412,
    height: 914,
    defaultOrientation: 'portrait'
  },
  'nest-hub': { id: 'nest-hub', width: 1024, height: 600, defaultOrientation: 'landscape' },
  'nest-hub-max': {
    id: 'nest-hub-max',
    width: 1280,
    height: 800,
    defaultOrientation: 'landscape'
  }
})

export type PreviewNavigationTarget =
  | {
      kind: 'environment-port'
      port: number
      protocol?: 'http' | 'https'
      path?: string
    }
  | {
      kind: 'url'
      url: string
    }

export interface PreviewViewportState {
  mode: PreviewResizeMode
  width: number
  height: number
  preset?: PreviewDevicePresetId
  orientation?: PreviewOrientation
}

export interface PreviewPendingDialog {
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload'
  message: string
  defaultPrompt?: string
  openedAt: number
}

export interface PreviewPendingFilePicker {
  mode: 'selectSingle' | 'selectMultiple'
  backendNodeId?: number
  frameId?: string
  openedAt: number
}

export interface PreviewProfileInfo {
  id: string
  name: string
  isDefault?: boolean
}

export interface PreviewTabSummary {
  tabId: string
  threadId: string
  url: string
  title: string
  loading: boolean
  owner: PreviewTabOwner
  runtime: PreviewRuntimeKind
  profileId: string
  visible: boolean
  viewport: PreviewViewportState
  colorScheme: PreviewColorScheme
  pendingDialog: PreviewPendingDialog | null
  pendingFilePicker: PreviewPendingFilePicker | null
  recording: boolean
}

export type PreviewCdpEventListener = (method: string, params: Record<string, unknown>) => void

export interface PreviewTabDriver {
  readonly id: string
  sendCommand<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ): Promise<T>
  onEvent(listener: PreviewCdpEventListener): () => void
  navigate(
    url: string,
    options: { readiness: PreviewReadiness; timeoutMs: number }
  ): Promise<{ url: string; title: string }>
  capturePng(): Promise<Buffer>
  getUrl(): string
  getTitle(): string
  isLoading(): boolean
  setVisible(visible: boolean): void
  isDestroyed(): boolean
  destroy(): Promise<void> | void
}

export type PreviewDriverFactory = (options: {
  tabId: string
  threadId: string
  profileId: string
  visible: boolean
}) => PreviewTabDriver

/** Structural subset of Electron's WebContentsView for zero-Electron-import wiring. */
export interface ElectronPreviewWebContentsLike {
  readonly id: number
  readonly debugger: {
    isAttached: () => boolean
    attach: (protocolVersion?: string) => void
    detach: () => void
    sendCommand: (method: string, params?: Record<string, unknown>) => Promise<unknown>
    on: (
      event: 'message',
      listener: (_event: unknown, method: string, params: Record<string, unknown>) => void
    ) => unknown
    removeListener: (
      event: 'message',
      listener: (_event: unknown, method: string, params: Record<string, unknown>) => void
    ) => unknown
  }
  loadURL: (url: string) => Promise<void>
  getURL: () => string
  getTitle: () => string
  isLoading: () => boolean
  isDestroyed: () => boolean
  close: (opts?: { waitForBeforeUnload?: boolean }) => void
  capturePage: () => Promise<{ toPNG: () => Buffer }>
  on: (event: string, listener: (...args: unknown[]) => void) => unknown
  removeListener: (event: string, listener: (...args: unknown[]) => void) => unknown
}

export interface ElectronPreviewWebContentsViewLike {
  readonly webContents: ElectronPreviewWebContentsLike
  setVisible: (visible: boolean) => void
}

/**
 * Adapts a live Electron `WebContentsView` (with `webContents.debugger`) to `PreviewTabDriver`.
 * Only ever attach to dedicated preview views — never to the main host BrowserWindow.
 */
export function createElectronPreviewTabDriver(
  view: ElectronPreviewWebContentsViewLike,
  tabId: string
): PreviewTabDriver {
  const wc = view.webContents
  const listeners = new Set<PreviewCdpEventListener>()
  let attached = false

  const handleCdpMessage = (_event: unknown, method: string, params: Record<string, unknown>) => {
    for (const listener of listeners) {
      listener(method, params ?? {})
    }
  }

  const ensureAttached = (): void => {
    if (wc.isDestroyed()) {
      throw new PreviewError('PREVIEW_TAB_NOT_FOUND', `Preview tab "${tabId}" was destroyed.`)
    }
    if (!attached) {
      if (!wc.debugger.isAttached()) {
        wc.debugger.attach('1.3')
      }
      wc.debugger.on('message', handleCdpMessage)
      attached = true
    }
  }

  return {
    id: tabId,
    async sendCommand<T = Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>
    ): Promise<T> {
      ensureAttached()
      const res = await wc.debugger.sendCommand(method, params)
      return (res ?? {}) as T
    },
    onEvent(listener) {
      ensureAttached()
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    async navigate(url, options) {
      if (wc.isDestroyed()) {
        throw new PreviewError('PREVIEW_TAB_NOT_FOUND', `Preview tab "${tabId}" was destroyed.`)
      }
      if (options.readiness === 'none') {
        void wc.loadURL(url).catch(() => undefined)
        return { url, title: wc.getTitle() }
      }
      const waitEvent = options.readiness === 'domContentLoaded' ? 'dom-ready' : 'did-finish-load'
      await new Promise<void>((resolveNav, rejectNav) => {
        let done = false
        const timer = globalThis.setTimeout(() => {
          if (done) return
          done = true
          wc.removeListener(waitEvent, onReady)
          rejectNav(
            new PreviewError(
              'PREVIEW_TIMEOUT',
              `Navigation timed out after ${options.timeoutMs}ms.`
            )
          )
        }, options.timeoutMs)
        const onReady = () => {
          if (done) return
          done = true
          globalThis.clearTimeout(timer)
          wc.removeListener(waitEvent, onReady)
          resolveNav()
        }
        wc.on(waitEvent, onReady)
        void wc.loadURL(url).catch((error: unknown) => {
          if (done) return
          done = true
          globalThis.clearTimeout(timer)
          wc.removeListener(waitEvent, onReady)
          rejectNav(error instanceof Error ? error : new Error(String(error)))
        })
      })
      return { url: wc.getURL() || url, title: wc.getTitle() }
    },
    async capturePng() {
      const img = await wc.capturePage()
      return img.toPNG()
    },
    getUrl: () => (wc.isDestroyed() ? '' : wc.getURL()),
    getTitle: () => (wc.isDestroyed() ? '' : wc.getTitle()),
    isLoading: () => (wc.isDestroyed() ? false : wc.isLoading()),
    setVisible: (visible) => {
      if (!wc.isDestroyed()) view.setVisible(visible)
    },
    isDestroyed: () => wc.isDestroyed(),
    destroy() {
      listeners.clear()
      if (attached && !wc.isDestroyed()) {
        wc.debugger.removeListener('message', handleCdpMessage)
        try {
          if (wc.debugger.isAttached()) wc.debugger.detach()
        } catch {
          // Detach may throw if the guest process already exited.
        }
      }
      attached = false
      if (!wc.isDestroyed()) {
        view.setVisible(false)
        wc.close({ waitForBeforeUnload: false })
      }
    }
  }
}

export interface PreviewTimers {
  setTimeout: (cb: () => void, ms: number) => ReturnType<typeof globalThis.setTimeout>
  clearTimeout: (handle: ReturnType<typeof globalThis.setTimeout>) => void
}

const defaultPreviewTimers: PreviewTimers = {
  setTimeout: (cb, ms) => {
    const handle = globalThis.setTimeout(cb, ms)
    handle.unref?.()
    return handle
  },
  clearTimeout: (handle) => globalThis.clearTimeout(handle)
}

export interface PreviewTabManagerOptions {
  driverFactory: PreviewDriverFactory
  runtime?: PreviewRuntimeKind
  profiles?: readonly PreviewProfileInfo[]
  defaultProfileId?: string
  screenshotDir?: string
  recordingDir?: string
  maxTabsPerThread?: number
  maxGlobalTabs?: number
  maxRecordingBytes?: number
  maxRecordingDurationMs?: number
  now?: () => number
  timers?: PreviewTimers
  realpath?: (targetPath: string) => Promise<string>
  writeFileAtomic?: (filePath: string, data: Buffer) => Promise<void>
}

export interface OpenPreviewTabRequest {
  threadId: string
  runId?: string
  url?: string
  target?: PreviewNavigationTarget
  open?: boolean
  show?: boolean
  reuseExistingTab?: boolean
  tabId?: string
  profileId?: string
}

export interface OpenPreviewTabResult {
  tab: PreviewTabSummary
  created: boolean
}

export interface ListPreviewTabsRequest {
  threadId: string
  cursor?: number
  limit?: number
}

export interface ListPreviewTabsResult {
  tabs: PreviewTabSummary[]
  total: number
  cursor: number
  nextCursor: number | null
}

export interface ClosePreviewTabRequest {
  threadId: string
  tabId: string
  runId?: string
  force?: boolean
}

export interface PreviewStatusRequest {
  threadId: string
  tabId?: string
  runId?: string
}

export interface PreviewStatusResult {
  tab: PreviewTabSummary | null
  tabs: PreviewTabSummary[]
  profiles: PreviewProfileInfo[]
}

export interface PreviewSnapshotRequest {
  threadId: string
  tabId?: string
  includeImage?: boolean
  save?: boolean
}

export interface PreviewSnapshotDiagnostics {
  consoleErrors: string[]
  consoleLogs: string[]
  networkErrors: string[]
}

export interface PreviewSnapshotResult {
  tabId: string
  url: string
  title: string
  owner: PreviewTabOwner
  loading: boolean
  generation: number
  accessibilityTree: string
  refCount: number
  truncated: boolean
  diagnostics: PreviewSnapshotDiagnostics
  pendingDialog: PreviewPendingDialog | null
  pendingFilePicker: PreviewPendingFilePicker | null
  screenshotSize?: { width: number; height: number; byteSize: number }
  imageDataUrl?: string
  screenshotPath?: string
}

export type PreviewActAction =
  | 'click'
  | 'type'
  | 'hover'
  | 'select'
  | 'drag'
  | 'upload'
  | 'press'
  | 'scroll'

export type PreviewKeyModifier = 'Alt' | 'Control' | 'Meta' | 'Shift'

export interface PreviewActRequest {
  threadId: string
  tabId?: string
  runId?: string
  action: PreviewActAction
  locator?: string
  selector?: string
  x?: number
  y?: number
  button?: 'left' | 'right' | 'middle'
  clickCount?: number
  text?: string
  clear?: boolean
  values?: string[]
  source?: string
  target?: string
  paths?: string[]
  key?: string
  modifiers?: PreviewKeyModifier[]
  deltaX?: number
  deltaY?: number
  timeoutMs?: number
}

export interface PreviewActResult {
  ok: true
  tabId: string
  action: PreviewActAction
  detail?: Record<string, unknown>
}

export interface PreviewNavigateRequest {
  threadId: string
  tabId?: string
  runId?: string
  url?: string
  target?: PreviewNavigationTarget
  readiness?: PreviewReadiness
  timeoutMs?: number
}

export interface PreviewNavigateResult {
  tabId: string
  url: string
  title: string
  readiness: PreviewReadiness
}

export interface PreviewWaitForRequest {
  threadId: string
  tabId?: string
  locator?: string
  selector?: string
  text?: string
  urlIncludes?: string
  timeoutMs?: number
  signal?: AbortSignal
}

export interface PreviewWaitForResult {
  ok: true
  tabId: string
  matchedAt: number
  url: string
}

export interface PreviewEvaluateRequest {
  threadId: string
  tabId?: string
  runId?: string
  expression: string
  awaitPromise?: boolean
}

export interface PreviewEvaluateResult {
  tabId: string
  value: unknown
  truncated: boolean
  byteSize: number
}

export interface PreviewDialogRequest {
  threadId: string
  tabId?: string
  runId?: string
  accept: boolean
  promptText?: string
}

export interface PreviewDialogResult {
  tabId: string
  handled: true
  dialogType: PreviewPendingDialog['type']
  accepted: boolean
}

export interface PreviewResizeRequest {
  threadId: string
  tabId?: string
  runId?: string
  mode: PreviewResizeMode
  preset?: PreviewDevicePresetId
  orientation?: PreviewOrientation
  width?: number
  height?: number
  timeoutMs?: number
}

export interface PreviewSetAppearanceRequest {
  threadId: string
  tabId?: string
  runId?: string
  colorScheme: PreviewColorScheme
}

export interface PreviewRecordingStartResult {
  tabId: string
  recording: true
  startedAt: number
  maxBytes: number
  maxDurationMs: number
}

export interface PreviewRecordingStopResult {
  tabId: string
  recordingPath: string
  byteSize: number
  durationMs: number
  frameCount: number
  stoppedReason: 'manual' | 'max-size' | 'max-duration' | 'tab-closed'
}

interface AriaRefEntry {
  ref: string
  generation: number
  backendDOMNodeId?: number
  frameId?: string
  role: string
  name: string
}

interface ActiveRecording {
  startedAt: number
  chunks: Buffer[]
  byteSize: number
  frameCount: number
  autoStopTimer: ReturnType<typeof globalThis.setTimeout> | null
  stoppedReason?: PreviewRecordingStopResult['stoppedReason']
  finalizedResult?: PreviewRecordingStopResult
  stopping?: Promise<PreviewRecordingStopResult>
}

interface ManagedPreviewTab {
  tabId: string
  threadId: string
  driver: PreviewTabDriver
  unsubscribeDriver: () => void
  owner: PreviewTabOwner
  runtime: PreviewRuntimeKind
  profileId: string
  visible: boolean
  viewport: PreviewViewportState
  colorScheme: PreviewColorScheme
  snapshotGeneration: number
  ariaRefs: Map<string, AriaRefEntry>
  pendingDialog: PreviewPendingDialog | null
  pendingFilePicker: PreviewPendingFilePicker | null
  consoleErrors: string[]
  consoleLogs: string[]
  networkErrors: string[]
  recording: ActiveRecording | null
  lastRecordingResult: PreviewRecordingStopResult | null
}

function hasControlOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || code === 0x5c) return true
  }
  return false
}

function isLoopbackHost(hostCandidate: string): boolean {
  const lower = hostCandidate.toLowerCase()
  const hostOnly = lower.startsWith('[')
    ? lower.slice(0, lower.indexOf(']') + 1)
    : (lower.split(':', 1)[0] ?? '')
  return (
    hostOnly === 'localhost' ||
    hostOnly.endsWith('.localhost') ||
    hostOnly === '127.0.0.1' ||
    hostOnly === '0.0.0.0' ||
    hostOnly === '[::1]'
  )
}

/**
 * Normalizes a preview URL or `{ kind: 'environment-port', port, protocol?, path? }` target.
 *
 * Fixes core-app loopback handling:
 *   - `environment-port` resolves to `http://127.0.0.1:<port><path>` (or `https` if specified)
 *   - Bare loopback hosts (`localhost:3000`, `127.0.0.1:5173`, `[::1]:8080`) default to `http://`
 *   - Bare public hosts (`example.com`) default to `https://`
 *   - Strictly blocks credentials (`user:pass@`), unsafe schemes (`file:`, `javascript:`, `data:`, `tuff:`),
 *     control characters, backslashes, and protocol-relative `//host` tricks.
 */
export function normalizePreviewTarget(input: {
  url?: string
  target?: PreviewNavigationTarget
}): string {
  const hasUrl = typeof input.url === 'string' && input.url.trim().length > 0
  const hasTarget = input.target !== undefined

  if (hasUrl && hasTarget) {
    throw new PreviewError('PREVIEW_INVALID_TARGET', 'Provide either "url" or "target", not both.')
  }
  if (!hasUrl && !hasTarget) {
    throw new PreviewError('PREVIEW_INVALID_TARGET', 'Either "url" or "target" is required.')
  }

  if (hasTarget) {
    const target = input.target!
    if (target.kind === 'environment-port') {
      const port = target.port
      if (typeof port !== 'number' || !Number.isInteger(port) || port <= 0 || port >= 65536) {
        throw new PreviewError(
          'PREVIEW_INVALID_TARGET',
          'environment-port target requires an integer port between 1 and 65535.'
        )
      }
      const protocol = target.protocol ?? 'http'
      if (protocol !== 'http' && protocol !== 'https') {
        throw new PreviewError(
          'PREVIEW_URL_BLOCKED',
          'environment-port protocol must be "http" or "https".'
        )
      }
      let pathSuffix = '/'
      if (typeof target.path === 'string' && target.path.length > 0) {
        const trimmedPath = target.path.trim()
        if (hasControlOrBackslash(trimmedPath) || trimmedPath.startsWith('//')) {
          throw new PreviewError('PREVIEW_URL_BLOCKED', 'Unsafe target.path value.')
        }
        pathSuffix = trimmedPath.startsWith('/') ? trimmedPath : `/${trimmedPath}`
      }
      const constructed = `${protocol}://127.0.0.1:${port}${pathSuffix}`
      if (constructed.length > PREVIEW_MAX_URL_LENGTH) {
        throw new PreviewError('PREVIEW_URL_BLOCKED', 'Resolved URL exceeds 2048 characters.')
      }
      return new URL(constructed).href
    }

    if (target.kind === 'url') {
      return normalizePreviewTarget({ url: target.url })
    }

    throw new PreviewError('PREVIEW_INVALID_TARGET', 'Unsupported target.kind value.')
  }

  const raw = input.url!.trim()
  if (!raw || raw.length > PREVIEW_MAX_URL_LENGTH || hasControlOrBackslash(raw) || /\s/.test(raw)) {
    throw new PreviewError('PREVIEW_URL_BLOCKED', 'Invalid or unsafe preview URL.')
  }
  if (raw.startsWith('//')) {
    throw new PreviewError('PREVIEW_URL_BLOCKED', 'Protocol-relative URLs are not allowed.')
  }

  const bareHostRe =
    /^(?:localhost|(?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|(?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d{1,5})?(?:[/?#]|$)/i

  let candidate: string
  if (/^https?:\/\//i.test(raw)) {
    candidate = raw
  } else if (bareHostRe.test(raw)) {
    const authority = raw.split(/[/?#]/, 1)[0] ?? raw
    const scheme = isLoopbackHost(authority) ? 'http' : 'https'
    candidate = `${scheme}://${raw}`
  } else if (/^[a-z][a-z\d+.-]*:/i.test(raw)) {
    throw new PreviewError(
      'PREVIEW_URL_BLOCKED',
      `Blocked disallowed URL scheme in "${raw.slice(0, 32)}".`
    )
  } else {
    throw new PreviewError('PREVIEW_URL_BLOCKED', 'URL must be an http(s) URL or valid host.')
  }

  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    throw new PreviewError('PREVIEW_URL_BLOCKED', 'Malformed preview URL.')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PreviewError('PREVIEW_URL_BLOCKED', `Disallowed protocol "${parsed.protocol}".`)
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    throw new PreviewError(
      'PREVIEW_URL_BLOCKED',
      'Preview URLs must include a hostname and must not contain embedded credentials.'
    )
  }

  return parsed.href
}

async function writeFileAtomicReal(filePath: string, data: Buffer): Promise<void> {
  const dir = join(filePath, '..')
  await mkdir(dir, { recursive: true })
  const tempPath = `${filePath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  await writeFile(tempPath, data)
  await rename(tempPath, filePath)
}

function clampTimeout(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return PREVIEW_DEFAULT_TIMEOUT_MS
  }
  return Math.min(PREVIEW_MAX_TIMEOUT_MS, Math.max(50, Math.floor(value)))
}

function pushBounded(list: string[], item: string, limit = PREVIEW_MAX_DIAGNOSTICS): void {
  if (list.length >= limit) list.shift()
  list.push(item.slice(0, 1024))
}

function readPngDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.byteLength < 24 || detectRasterImageMime(buffer) !== 'image/png') return null
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20)
  }
}

function modifiersToCdpBitmask(modifiers?: readonly PreviewKeyModifier[]): number {
  if (!modifiers || modifiers.length === 0) return 0
  let mask = 0
  for (const mod of modifiers) {
    if (mod === 'Alt') mask |= 1
    else if (mod === 'Control') mask |= 2
    else if (mod === 'Meta') mask |= 4
    else if (mod === 'Shift') mask |= 8
  }
  return mask
}

const INTERACTIVE_AX_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'option',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'treeitem',
  'img',
  'heading'
])

interface RawAxNode {
  nodeId: string
  ignored?: boolean
  role?: { value?: string }
  name?: { value?: string }
  value?: { value?: string }
  backendDOMNodeId?: number
  frameId?: string
  childIds?: string[]
  properties?: Array<{ name?: string; value?: { value?: unknown } }>
}

function compressAxTree(
  nodes: readonly RawAxNode[],
  generation: number,
  maxBytes: number
): { text: string; refs: Map<string, AriaRefEntry>; truncated: boolean } {
  const refs = new Map<string, AriaRefEntry>()
  if (nodes.length === 0) {
    return { text: '(empty accessibility tree)', refs, truncated: false }
  }

  const byId = new Map<string, RawAxNode>()
  const childIdSet = new Set<string>()
  for (const node of nodes) {
    if (!node || typeof node.nodeId !== 'string') continue
    byId.set(node.nodeId, node)
    if (Array.isArray(node.childIds)) {
      for (const cid of node.childIds) childIdSet.add(cid)
    }
  }

  const roots = nodes.filter((n) => n && typeof n.nodeId === 'string' && !childIdSet.has(n.nodeId))
  const startNodes = roots.length > 0 ? roots : [nodes[0]!]

  const lines: string[] = []
  let byteCount = 0
  let truncated = false
  let refCounter = 0
  const visited = new Set<string>()

  const appendLine = (line: string): boolean => {
    const lineBytes = Buffer.byteLength(line, 'utf8') + 1
    if (byteCount + lineBytes > maxBytes) {
      truncated = true
      return false
    }
    lines.push(line)
    byteCount += lineBytes
    return true
  }

  const visit = (node: RawAxNode, depth: number): void => {
    if (truncated || visited.has(node.nodeId) || depth > 24) return
    visited.add(node.nodeId)

    const role = typeof node.role?.value === 'string' ? node.role.value : 'generic'
    const name =
      typeof node.name?.value === 'string' ? node.name.value.replace(/\s+/g, ' ').trim() : ''
    const val =
      node.value?.value !== undefined && node.value?.value !== null
        ? String(node.value.value).replace(/\s+/g, ' ').trim()
        : ''

    const lowerRole = role.toLowerCase()
    const isNoise =
      node.ignored === true ||
      ((lowerRole === 'generic' || lowerRole === 'none' || lowerRole === 'presentation') &&
        !name &&
        !val)

    let nextDepth = depth
    if (!isNoise) {
      const shouldIssueRef =
        node.backendDOMNodeId !== undefined &&
        (INTERACTIVE_AX_ROLES.has(lowerRole) || Boolean(name) || Boolean(val))
      let refTag = ''
      if (shouldIssueRef) {
        refCounter += 1
        const ref = `g${generation}-e${refCounter}`
        refs.set(ref, {
          ref,
          generation,
          backendDOMNodeId: node.backendDOMNodeId,
          frameId: node.frameId,
          role,
          name
        })
        refTag = ` [ref=${ref}]`
      }

      const frameTag = node.frameId ? ` [frame=${node.frameId}]` : ''
      const namePart = name ? ` "${name.slice(0, 160)}"` : ''
      const valPart = val ? ` value="${val.slice(0, 120)}"` : ''
      const indent = '  '.repeat(Math.min(depth, 16))
      const ok = appendLine(`${indent}- ${role}${namePart}${valPart}${refTag}${frameTag}`)
      if (!ok) return
      nextDepth = depth + 1
    }

    if (Array.isArray(node.childIds)) {
      for (const childId of node.childIds) {
        if (truncated) break
        const child = byId.get(childId)
        if (child) visit(child, nextDepth)
      }
    }
  }

  for (const root of startNodes) {
    if (truncated) break
    visit(root, 0)
  }

  return {
    text: lines.join('\n'),
    refs,
    truncated
  }
}

function resolvePresetDimensions(
  presetId: PreviewDevicePresetId,
  orientation?: PreviewOrientation
): { width: number; height: number; orientation: PreviewOrientation } {
  const spec = PREVIEW_DEVICE_PRESETS[presetId]
  const effectiveOrientation = orientation ?? spec.defaultOrientation
  const minSide = Math.min(spec.width, spec.height)
  const maxSide = Math.max(spec.width, spec.height)
  if (effectiveOrientation === 'landscape') {
    return { width: maxSide, height: minSide, orientation: 'landscape' }
  }
  return { width: minSide, height: maxSide, orientation: 'portrait' }
}

export class PreviewTabManager {
  private readonly driverFactory: PreviewDriverFactory
  private readonly runtime: PreviewRuntimeKind
  private readonly profiles: PreviewProfileInfo[]
  private readonly defaultProfileId: string
  private readonly screenshotDir: string
  private readonly recordingDir: string
  private readonly maxTabsPerThread: number
  private readonly maxGlobalTabs: number
  private readonly maxRecordingBytes: number
  private readonly maxRecordingDurationMs: number
  private readonly now: () => number
  private readonly timers: PreviewTimers
  private readonly realpathFn: (targetPath: string) => Promise<string>
  private readonly writeFileAtomicFn: (filePath: string, data: Buffer) => Promise<void>

  private readonly tabsById = new Map<string, ManagedPreviewTab>()
  private readonly threadTabOrder = new Map<string, string[]>()
  private readonly activeWaitTimers = new Set<ReturnType<typeof globalThis.setTimeout>>()
  private tabCounter = 0
  private disposed = false

  constructor(options: PreviewTabManagerOptions) {
    this.driverFactory = options.driverFactory
    this.runtime = options.runtime ?? 'server'
    this.profiles =
      options.profiles && options.profiles.length > 0
        ? options.profiles.map((p) => ({ ...p }))
        : [{ id: 'default', name: 'Default Profile', isDefault: true }]
    this.defaultProfileId =
      options.defaultProfileId ?? this.profiles.find((p) => p.isDefault)?.id ?? this.profiles[0]!.id
    this.screenshotDir = options.screenshotDir ?? join(tmpdir(), 'tuff-preview-screenshots')
    this.recordingDir = options.recordingDir ?? join(tmpdir(), 'tuff-preview-recordings')
    this.maxTabsPerThread = Math.max(1, options.maxTabsPerThread ?? PREVIEW_MAX_TABS_PER_THREAD)
    this.maxGlobalTabs = Math.max(1, options.maxGlobalTabs ?? PREVIEW_MAX_GLOBAL_TABS)
    this.maxRecordingBytes = Math.max(
      1024,
      options.maxRecordingBytes ?? PREVIEW_RECORDING_MAX_BYTES
    )
    this.maxRecordingDurationMs = Math.max(
      500,
      options.maxRecordingDurationMs ?? PREVIEW_RECORDING_MAX_DURATION_MS
    )
    this.now = options.now ?? (() => Date.now())
    this.timers = options.timers ?? defaultPreviewTimers
    this.realpathFn = options.realpath ?? ((p) => nodeRealpath(p))
    this.writeFileAtomicFn = options.writeFileAtomic ?? writeFileAtomicReal
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new PreviewError('PREVIEW_DISPOSED', 'PreviewTabManager has been disposed.')
    }
  }

  private callerOwner(runId?: string): `agent:${string}` {
    const clean = runId?.trim()
    return `agent:${clean || 'default'}`
  }

  private invalidateRefs(tab: ManagedPreviewTab): void {
    tab.snapshotGeneration += 1
    tab.ariaRefs.clear()
  }

  /** Host UI hook: transfer ownership to the human user (blocks agent mutations & invalidates refs). */
  claimTabForUser(tabId: string): void {
    this.setTabOwner(tabId, 'user')
  }

  /** Host UI hook: release user ownership back to unclaimed (invalidates refs on handoff). */
  releaseUserOwnership(tabId: string): void {
    this.setTabOwner(tabId, 'unclaimed')
  }

  setTabOwner(tabId: string, owner: PreviewTabOwner): void {
    const tab = this.tabsById.get(tabId)
    if (!tab) {
      throw new PreviewError('PREVIEW_TAB_NOT_FOUND', `Preview tab "${tabId}" does not exist.`)
    }
    if (tab.owner !== owner) {
      tab.owner = owner
      this.invalidateRefs(tab)
    }
  }

  private assertWritable(tab: ManagedPreviewTab, runId?: string): void {
    if (tab.runtime !== 'server') {
      throw new PreviewError(
        'PREVIEW_TAB_UNREACHABLE_RUNTIME',
        `Preview tab "${tab.tabId}" is on runtime "${tab.runtime}" and cannot be automated from this environment.`
      )
    }
    if (tab.owner === 'user') {
      throw new PreviewError(
        'PREVIEW_TAB_OWNED_BY_USER',
        `Preview tab "${tab.tabId}" is currently controlled by the user; read-only tools (preview_status, preview_snapshot) are allowed, but writes are rejected.`
      )
    }
    const desired = this.callerOwner(runId)
    if (tab.owner === 'unclaimed') {
      tab.owner = desired
      return
    }
    if (tab.owner !== desired) {
      throw new PreviewError(
        'PREVIEW_TAB_OWNED_BY_OTHER_AGENT',
        `Preview tab "${tab.tabId}" is owned by "${tab.owner}", not "${desired}". Open your own tab with reuseExistingTab=false.`
      )
    }
  }

  private resolveProfileId(requested?: string): string {
    if (!requested || !requested.trim()) return this.defaultProfileId
    const trimmed = requested.trim()
    const match = this.profiles.find(
      (p) => p.id === trimmed || p.name.toLowerCase() === trimmed.toLowerCase()
    )
    return match ? match.id : trimmed
  }

  private toSummary(tab: ManagedPreviewTab): PreviewTabSummary {
    return {
      tabId: tab.tabId,
      threadId: tab.threadId,
      url: tab.driver.getUrl(),
      title: tab.driver.getTitle(),
      loading: tab.driver.isLoading(),
      owner: tab.owner,
      runtime: tab.runtime,
      profileId: tab.profileId,
      visible: tab.visible,
      viewport: { ...tab.viewport },
      colorScheme: tab.colorScheme,
      pendingDialog: tab.pendingDialog ? { ...tab.pendingDialog } : null,
      pendingFilePicker: tab.pendingFilePicker ? { ...tab.pendingFilePicker } : null,
      recording: tab.recording !== null
    }
  }

  private getThreadTabList(threadId: string): ManagedPreviewTab[] {
    const ids = this.threadTabOrder.get(threadId) ?? []
    const result: ManagedPreviewTab[] = []
    for (const id of ids) {
      const tab = this.tabsById.get(id)
      if (tab && !tab.driver.isDestroyed()) {
        result.push(tab)
      }
    }
    return result
  }

  private resolveTabForRead(threadId: string, tabId?: string, runId?: string): ManagedPreviewTab {
    const threadTabs = this.getThreadTabList(threadId)
    if (tabId) {
      const found = threadTabs.find((t) => t.tabId === tabId)
      if (!found) {
        throw new PreviewError(
          'PREVIEW_TAB_NOT_FOUND',
          `Preview tab "${tabId}" not found in thread "${threadId}".`
        )
      }
      return found
    }
    const desired = this.callerOwner(runId)
    const owned = threadTabs.find((t) => t.owner === desired)
    const fallback = owned ?? threadTabs[threadTabs.length - 1]
    if (!fallback) {
      throw new PreviewError(
        'PREVIEW_TAB_NOT_FOUND',
        `No open preview tabs in thread "${threadId}". Call preview_open first.`
      )
    }
    return fallback
  }

  private resolveTabForWrite(threadId: string, tabId?: string, runId?: string): ManagedPreviewTab {
    const tab = this.resolveTabForRead(threadId, tabId, runId)
    this.assertWritable(tab, runId)
    return tab
  }

  private wireDriverEvents(tab: ManagedPreviewTab): () => void {
    return tab.driver.onEvent((method, params) => {
      switch (method) {
        case 'Page.javascriptDialogOpening': {
          const rawType = typeof params.type === 'string' ? params.type : 'alert'
          const type: PreviewPendingDialog['type'] =
            rawType === 'confirm' || rawType === 'prompt' || rawType === 'beforeunload'
              ? rawType
              : 'alert'
          tab.pendingDialog = {
            type,
            message: typeof params.message === 'string' ? params.message.slice(0, 2048) : '',
            ...(typeof params.defaultPrompt === 'string'
              ? { defaultPrompt: params.defaultPrompt.slice(0, 1024) }
              : {}),
            openedAt: this.now()
          }
          break
        }
        case 'Page.javascriptDialogClosed': {
          tab.pendingDialog = null
          break
        }
        case 'Page.fileChooserOpened': {
          const mode = params.mode === 'selectMultiple' ? 'selectMultiple' : 'selectSingle'
          tab.pendingFilePicker = {
            mode,
            ...(typeof params.backendNodeId === 'number'
              ? { backendNodeId: params.backendNodeId }
              : {}),
            ...(typeof params.frameId === 'string' ? { frameId: params.frameId } : {}),
            openedAt: this.now()
          }
          break
        }
        case 'Page.frameNavigated': {
          const frame = params.frame as Record<string, unknown> | undefined
          if (!frame?.parentId) {
            this.invalidateRefs(tab)
            tab.pendingDialog = null
            tab.pendingFilePicker = null
          }
          break
        }
        case 'Runtime.consoleAPICalled': {
          const level = typeof params.type === 'string' ? params.type : 'log'
          const args = Array.isArray(params.args) ? params.args : []
          const text = args
            .map((a) => {
              const rec = a as Record<string, unknown>
              if (typeof rec.value === 'string') return rec.value
              if (rec.value !== undefined) return JSON.stringify(rec.value)
              if (typeof rec.description === 'string') return rec.description
              return ''
            })
            .filter(Boolean)
            .join(' ')
          if (text) {
            if (level === 'error') pushBounded(tab.consoleErrors, text)
            else pushBounded(tab.consoleLogs, `[${level}] ${text}`)
          }
          break
        }
        case 'Runtime.exceptionThrown': {
          const details = params.exceptionDetails as Record<string, unknown> | undefined
          const msg =
            (details?.exception as Record<string, unknown> | undefined)?.description ??
            details?.text ??
            'Uncaught exception'
          pushBounded(tab.consoleErrors, String(msg))
          break
        }
        case 'Network.loadingFailed': {
          const errText = typeof params.errorText === 'string' ? params.errorText : 'Network error'
          const reqId = typeof params.requestId === 'string' ? params.requestId : ''
          pushBounded(tab.networkErrors, `${reqId ? `[${reqId}] ` : ''}${errText}`)
          break
        }
        case 'Page.screencastFrame': {
          this.handleScreencastFrame(tab, params)
          break
        }
        default:
          break
      }
    })
  }

  private handleScreencastFrame(tab: ManagedPreviewTab, params: Record<string, unknown>): void {
    const rec = tab.recording
    if (!rec) return
    const sessionId = params.sessionId
    if (typeof sessionId === 'number') {
      void tab.driver.sendCommand('Page.screencastFrameAck', { sessionId }).catch(() => undefined)
    }
    const rawData = typeof params.data === 'string' ? params.data : ''
    if (!rawData) return
    const frameBuf = Buffer.from(rawData, 'base64')
    if (rec.byteSize + frameBuf.byteLength > this.maxRecordingBytes) {
      void this.finalizeRecording(tab, 'max-size')
      return
    }
    rec.chunks.push(frameBuf)
    rec.byteSize += frameBuf.byteLength
    rec.frameCount += 1
  }

  async openTab(request: OpenPreviewTabRequest): Promise<OpenPreviewTabResult> {
    this.assertNotDisposed()
    const visible = request.open ?? request.show ?? true
    const reuse = request.reuseExistingTab ?? true
    const desiredOwner = this.callerOwner(request.runId)

    let targetUrl: string | null = null
    if (request.url !== undefined || request.target !== undefined) {
      targetUrl = normalizePreviewTarget({ url: request.url, target: request.target })
    }

    const threadTabs = this.getThreadTabList(request.threadId)
    let existing: ManagedPreviewTab | undefined

    if (reuse) {
      if (request.tabId) {
        const candidate = threadTabs.find((t) => t.tabId === request.tabId)
        if (!candidate) {
          throw new PreviewError(
            'PREVIEW_TAB_NOT_FOUND',
            `Preview tab "${request.tabId}" not found in thread "${request.threadId}".`
          )
        }
        this.assertWritable(candidate, request.runId)
        existing = candidate
      } else {
        existing = threadTabs.find(
          (t) => t.runtime === 'server' && (t.owner === desiredOwner || t.owner === 'unclaimed')
        )
      }
    }

    if (existing) {
      existing.owner = desiredOwner
      existing.visible = visible
      existing.driver.setVisible(visible)
      if (targetUrl) {
        this.invalidateRefs(existing)
        await existing.driver.navigate(targetUrl, {
          readiness: 'load',
          timeoutMs: PREVIEW_DEFAULT_TIMEOUT_MS
        })
      }
      return { tab: this.toSummary(existing), created: false }
    }

    if (threadTabs.length >= this.maxTabsPerThread) {
      throw new PreviewError(
        'PREVIEW_TAB_LIMIT_REACHED',
        `Thread "${request.threadId}" reached maximum of ${this.maxTabsPerThread} preview tabs.`
      )
    }
    if (this.tabsById.size >= this.maxGlobalTabs) {
      throw new PreviewError(
        'PREVIEW_TAB_LIMIT_REACHED',
        `Global limit of ${this.maxGlobalTabs} preview tabs reached.`
      )
    }

    this.tabCounter += 1
    const tabId = `ptab_${this.tabCounter}_${randomBytes(4).toString('hex')}`
    const profileId = this.resolveProfileId(request.profileId)
    const driver = this.driverFactory({
      tabId,
      threadId: request.threadId,
      profileId,
      visible
    })

    const tab: ManagedPreviewTab = {
      tabId,
      threadId: request.threadId,
      driver,
      unsubscribeDriver: () => undefined,
      owner: desiredOwner,
      runtime: this.runtime,
      profileId,
      visible,
      viewport: { mode: 'fill', width: 1280, height: 800 },
      colorScheme: 'system',
      snapshotGeneration: 1,
      ariaRefs: new Map(),
      pendingDialog: null,
      pendingFilePicker: null,
      consoleErrors: [],
      consoleLogs: [],
      networkErrors: [],
      recording: null,
      lastRecordingResult: null
    }

    tab.unsubscribeDriver = this.wireDriverEvents(tab)
    this.tabsById.set(tabId, tab)
    const order = this.threadTabOrder.get(request.threadId) ?? []
    order.push(tabId)
    this.threadTabOrder.set(request.threadId, order)

    // Enable core CDP domains best-effort on creation
    await Promise.all([
      driver.sendCommand('Page.enable').catch(() => undefined),
      driver.sendCommand('Runtime.enable').catch(() => undefined),
      driver.sendCommand('Accessibility.enable').catch(() => undefined),
      driver
        .sendCommand('Page.setInterceptFileChooserDialog', { enabled: true })
        .catch(() => undefined)
    ])

    if (targetUrl) {
      await driver.navigate(targetUrl, {
        readiness: 'load',
        timeoutMs: PREVIEW_DEFAULT_TIMEOUT_MS
      })
    }

    return { tab: this.toSummary(tab), created: true }
  }

  listTabs(request: ListPreviewTabsRequest): ListPreviewTabsResult {
    this.assertNotDisposed()
    const all = this.getThreadTabList(request.threadId).map((t) => this.toSummary(t))
    const cursor =
      typeof request.cursor === 'number' && Number.isInteger(request.cursor) && request.cursor >= 0
        ? request.cursor
        : 0
    const limit =
      typeof request.limit === 'number' && Number.isInteger(request.limit) && request.limit > 0
        ? Math.min(100, request.limit)
        : 20

    const slice = all.slice(cursor, cursor + limit)
    const nextCursor = cursor + slice.length < all.length ? cursor + slice.length : null
    return {
      tabs: slice,
      total: all.length,
      cursor,
      nextCursor
    }
  }

  getStatus(request: PreviewStatusRequest): PreviewStatusResult {
    this.assertNotDisposed()
    const threadTabs = this.getThreadTabList(request.threadId)
    let selected: ManagedPreviewTab | null = null
    if (request.tabId) {
      selected = threadTabs.find((t) => t.tabId === request.tabId) ?? null
      if (!selected) {
        throw new PreviewError(
          'PREVIEW_TAB_NOT_FOUND',
          `Preview tab "${request.tabId}" not found in thread "${request.threadId}".`
        )
      }
    } else if (threadTabs.length > 0) {
      const desired = this.callerOwner(request.runId)
      selected =
        threadTabs.find((t) => t.owner === desired) ?? threadTabs[threadTabs.length - 1] ?? null
    }

    return {
      tab: selected ? this.toSummary(selected) : null,
      tabs: threadTabs.map((t) => this.toSummary(t)),
      profiles: this.profiles.map((p) => ({ ...p }))
    }
  }

  async closeTab(request: ClosePreviewTabRequest): Promise<{ closed: boolean; tabId: string }> {
    this.assertNotDisposed()
    const tab = this.resolveTabForRead(request.threadId, request.tabId, request.runId)
    if (!request.force) {
      this.assertWritable(tab, request.runId)
    }
    await this.teardownTab(tab)
    return { closed: true, tabId: tab.tabId }
  }

  async snapshot(request: PreviewSnapshotRequest): Promise<PreviewSnapshotResult> {
    this.assertNotDisposed()
    // Snapshots are read-only and permitted even on human-owned tabs.
    const tab = this.resolveTabForRead(request.threadId, request.tabId)
    if (tab.runtime !== 'server') {
      throw new PreviewError(
        'PREVIEW_TAB_UNREACHABLE_RUNTIME',
        `Preview tab "${tab.tabId}" is on desktop runtime and cannot be snapshotted here.`
      )
    }

    // Every new snapshot bumps generation so previous aria-refs immediately become stale.
    tab.snapshotGeneration += 1
    const generation = tab.snapshotGeneration

    const axResp = await tab.driver.sendCommand<{ nodes?: RawAxNode[] }>(
      'Accessibility.getFullAXTree',
      {}
    )
    const rawNodes = Array.isArray(axResp?.nodes) ? axResp.nodes : []
    const compressed = compressAxTree(rawNodes, generation, PREVIEW_SNAPSHOT_MAX_BYTES)
    tab.ariaRefs = compressed.refs

    let imageDataUrl: string | undefined
    let screenshotPath: string | undefined
    let screenshotSize: { width: number; height: number; byteSize: number } | undefined

    if (request.includeImage || request.save) {
      const png = await tab.driver.capturePng()
      const dims = readPngDimensions(png)
      screenshotSize = {
        width: dims?.width ?? tab.viewport.width,
        height: dims?.height ?? tab.viewport.height,
        byteSize: png.byteLength
      }
      if (request.includeImage) {
        imageDataUrl = `data:image/png;base64,${png.toString('base64')}`
      }
      if (request.save) {
        const filename = `preview-${tab.tabId}-${this.now()}-${randomBytes(3).toString('hex')}.png`
        screenshotPath = join(this.screenshotDir, filename)
        await this.writeFileAtomicFn(screenshotPath, png)
      }
    }

    return {
      tabId: tab.tabId,
      url: tab.driver.getUrl(),
      title: tab.driver.getTitle(),
      owner: tab.owner,
      loading: tab.driver.isLoading(),
      generation,
      accessibilityTree: compressed.text,
      refCount: compressed.refs.size,
      truncated: compressed.truncated,
      diagnostics: {
        consoleErrors: [...tab.consoleErrors],
        consoleLogs: [...tab.consoleLogs],
        networkErrors: [...tab.networkErrors]
      },
      pendingDialog: tab.pendingDialog ? { ...tab.pendingDialog } : null,
      pendingFilePicker: tab.pendingFilePicker ? { ...tab.pendingFilePicker } : null,
      ...(screenshotSize ? { screenshotSize } : {}),
      ...(imageDataUrl ? { imageDataUrl } : {}),
      ...(screenshotPath ? { screenshotPath } : {})
    }
  }

  private async resolveTargetPoint(
    tab: ManagedPreviewTab,
    target: { locator?: string; selector?: string; x?: number; y?: number }
  ): Promise<{ x: number; y: number; backendNodeId?: number; objectId?: string }> {
    if (target.locator) {
      const trimmed = target.locator.trim()
      if (!trimmed.startsWith('aria-ref=')) {
        throw new PreviewError(
          'PREVIEW_INVALID_ACTION',
          'locator must use "aria-ref=<ref>" returned by preview_snapshot.'
        )
      }
      const refId = trimmed.slice('aria-ref='.length)
      const entry = tab.ariaRefs.get(refId)
      if (!entry || entry.generation !== tab.snapshotGeneration) {
        throw new PreviewError(
          'PREVIEW_STALE_ARIA_REF',
          `Aria ref "${refId}" is stale or invalid (current snapshot generation=${tab.snapshotGeneration}). Run preview_snapshot again.`
        )
      }
      if (entry.backendDOMNodeId === undefined) {
        throw new PreviewError(
          'PREVIEW_STALE_ARIA_REF',
          `Aria ref "${refId}" does not map to a DOM node.`
        )
      }

      const boxRes = await tab.driver
        .sendCommand<{ model?: { content?: number[]; border?: number[] } }>('DOM.getBoxModel', {
          backendNodeId: entry.backendDOMNodeId
        })
        .catch(() => null)
      const quad = boxRes?.model?.border ?? boxRes?.model?.content
      let cx = 0
      let cy = 0
      if (Array.isArray(quad) && quad.length >= 8) {
        cx = (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4
        cy = (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4
      }
      const resolvedNode = await tab.driver
        .sendCommand<{ object?: { objectId?: string } }>('DOM.resolveNode', {
          backendNodeId: entry.backendDOMNodeId
        })
        .catch(() => null)

      return {
        x: Math.round(cx),
        y: Math.round(cy),
        backendNodeId: entry.backendDOMNodeId,
        ...(resolvedNode?.object?.objectId ? { objectId: resolvedNode.object.objectId } : {})
      }
    }

    if (target.selector) {
      const expr = `(() => {
        const el = document.querySelector(${JSON.stringify(target.selector)});
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`
      const evalRes = await tab.driver.sendCommand<{
        result?: { value?: { x: number; y: number } | null }
      }>('Runtime.evaluate', { expression: expr, returnByValue: true })
      const pt = evalRes?.result?.value
      if (!pt || typeof pt.x !== 'number' || typeof pt.y !== 'number') {
        throw new PreviewError(
          'PREVIEW_INVALID_ACTION',
          `Selector "${target.selector}" did not match any visible element.`
        )
      }
      return { x: pt.x, y: pt.y }
    }

    if (
      typeof target.x === 'number' &&
      Number.isFinite(target.x) &&
      typeof target.y === 'number' &&
      Number.isFinite(target.y)
    ) {
      return { x: Math.round(target.x), y: Math.round(target.y) }
    }

    throw new PreviewError(
      'PREVIEW_INVALID_ACTION',
      'Action requires locator="aria-ref=<ref>", selector, or numeric x and y coordinates.'
    )
  }

  private async runWithTimeout<T>(timeoutMs: number, fn: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof globalThis.setTimeout> | null = null
    try {
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = this.timers.setTimeout(() => {
          reject(new PreviewError('PREVIEW_TIMEOUT', `Operation timed out after ${timeoutMs}ms.`))
        }, timeoutMs)
        this.activeWaitTimers.add(timer)
      })
      return await Promise.race([fn(), timeoutPromise])
    } finally {
      if (timer !== null) {
        this.timers.clearTimeout(timer)
        this.activeWaitTimers.delete(timer)
      }
    }
  }

  async act(request: PreviewActRequest): Promise<PreviewActResult> {
    this.assertNotDisposed()
    const tab = this.resolveTabForWrite(request.threadId, request.tabId, request.runId)
    const timeoutMs = clampTimeout(request.timeoutMs)

    return this.runWithTimeout(timeoutMs, async () => {
      switch (request.action) {
        case 'click': {
          const pt = await this.resolveTargetPoint(tab, request)
          const button = request.button ?? 'left'
          const clickCount =
            typeof request.clickCount === 'number' &&
            Number.isInteger(request.clickCount) &&
            request.clickCount >= 1 &&
            request.clickCount <= 3
              ? request.clickCount
              : 1
          await tab.driver.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: pt.x,
            y: pt.y
          })
          await tab.driver.sendCommand('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: pt.x,
            y: pt.y,
            button,
            clickCount
          })
          await tab.driver.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: pt.x,
            y: pt.y,
            button,
            clickCount
          })
          return {
            ok: true,
            tabId: tab.tabId,
            action: 'click',
            detail: { x: pt.x, y: pt.y, button, clickCount }
          }
        }

        case 'hover': {
          const pt = await this.resolveTargetPoint(tab, request)
          await tab.driver.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: pt.x,
            y: pt.y
          })
          return { ok: true, tabId: tab.tabId, action: 'hover', detail: { x: pt.x, y: pt.y } }
        }

        case 'type': {
          if (typeof request.text !== 'string') {
            throw new PreviewError(
              'PREVIEW_INVALID_ACTION',
              'type action requires a "text" string.'
            )
          }
          if (
            request.locator !== undefined ||
            request.selector !== undefined ||
            (request.x !== undefined && request.y !== undefined)
          ) {
            const pt = await this.resolveTargetPoint(tab, request)
            await tab.driver.sendCommand('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: pt.x,
              y: pt.y,
              button: 'left',
              clickCount: 1
            })
            await tab.driver.sendCommand('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: pt.x,
              y: pt.y,
              button: 'left',
              clickCount: 1
            })
            if (request.clear && pt.objectId) {
              await tab.driver.sendCommand('Runtime.callFunctionOn', {
                objectId: pt.objectId,
                functionDeclaration:
                  'function() { if ("value" in this) { this.value = ""; this.dispatchEvent(new Event("input", { bubbles: true })); } }'
              })
            }
          }
          if (request.clear && !request.locator) {
            await tab.driver.sendCommand('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: 'a',
              modifiers: 2
            })
            await tab.driver.sendCommand('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: 'Backspace'
            })
            await tab.driver.sendCommand('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: 'Backspace'
            })
          }
          await tab.driver.sendCommand('Input.insertText', { text: request.text })
          return {
            ok: true,
            tabId: tab.tabId,
            action: 'type',
            detail: { length: request.text.length, cleared: Boolean(request.clear) }
          }
        }

        case 'select': {
          if (!Array.isArray(request.values) || request.values.length === 0) {
            throw new PreviewError(
              'PREVIEW_INVALID_ACTION',
              'select action requires a non-empty "values" string array.'
            )
          }
          if (request.locator) {
            const pt = await this.resolveTargetPoint(tab, request)
            if (!pt.objectId) {
              throw new PreviewError(
                'PREVIEW_INVALID_ACTION',
                'Unable to resolve <select> element.'
              )
            }
            const res = await tab.driver.sendCommand<{ result?: { value?: string[] } }>(
              'Runtime.callFunctionOn',
              {
                objectId: pt.objectId,
                arguments: [{ value: request.values }],
                returnByValue: true,
                functionDeclaration: `function(wanted) {
                  const chosen = [];
                  for (const opt of Array.from(this.options || [])) {
                    const match = wanted.includes(opt.value) || wanted.includes((opt.label || opt.textContent || '').trim());
                    opt.selected = match;
                    if (match) chosen.push(opt.value);
                  }
                  this.dispatchEvent(new Event('input', { bubbles: true }));
                  this.dispatchEvent(new Event('change', { bubbles: true }));
                  return chosen;
                }`
              }
            )
            return {
              ok: true,
              tabId: tab.tabId,
              action: 'select',
              detail: { selected: res?.result?.value ?? request.values }
            }
          }
          if (request.selector) {
            const expr = `(() => {
              const el = document.querySelector(${JSON.stringify(request.selector)});
              if (!el || !el.options) return null;
              const wanted = ${JSON.stringify(request.values)};
              const chosen = [];
              for (const opt of Array.from(el.options)) {
                const match = wanted.includes(opt.value) || wanted.includes((opt.label || opt.textContent || '').trim());
                opt.selected = match;
                if (match) chosen.push(opt.value);
              }
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              return chosen;
            })()`
            const res = await tab.driver.sendCommand<{ result?: { value?: string[] | null } }>(
              'Runtime.evaluate',
              { expression: expr, returnByValue: true }
            )
            if (res?.result?.value === null) {
              throw new PreviewError(
                'PREVIEW_INVALID_ACTION',
                `Select element not found for selector "${request.selector}".`
              )
            }
            return {
              ok: true,
              tabId: tab.tabId,
              action: 'select',
              detail: { selected: res?.result?.value ?? request.values }
            }
          }
          throw new PreviewError(
            'PREVIEW_INVALID_ACTION',
            'select action requires locator or selector.'
          )
        }

        case 'drag': {
          if (!request.source || !request.target) {
            throw new PreviewError(
              'PREVIEW_INVALID_ACTION',
              'drag action requires both "source" and "target" locators/selectors.'
            )
          }
          const srcTarget = request.source.startsWith('aria-ref=')
            ? { locator: request.source }
            : { selector: request.source }
          const dstTarget = request.target.startsWith('aria-ref=')
            ? { locator: request.target }
            : { selector: request.target }
          const src = await this.resolveTargetPoint(tab, srcTarget)
          const dst = await this.resolveTargetPoint(tab, dstTarget)
          await tab.driver.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: src.x,
            y: src.y
          })
          await tab.driver.sendCommand('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: src.x,
            y: src.y,
            button: 'left',
            clickCount: 1
          })
          await tab.driver.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: Math.round((src.x + dst.x) / 2),
            y: Math.round((src.y + dst.y) / 2),
            buttons: 1
          })
          await tab.driver.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: dst.x,
            y: dst.y,
            buttons: 1
          })
          await tab.driver.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: dst.x,
            y: dst.y,
            button: 'left',
            clickCount: 1
          })
          return { ok: true, tabId: tab.tabId, action: 'drag', detail: { from: src, to: dst } }
        }

        case 'upload': {
          if (!Array.isArray(request.paths)) {
            throw new PreviewError(
              'PREVIEW_INVALID_ACTION',
              'upload action requires a "paths" array.'
            )
          }
          // Validate EVERY file path against sensitive credential/key denylist before & after realpath
          const canonicalFiles: string[] = []
          for (const rawPath of request.paths) {
            if (typeof rawPath !== 'string' || !isAbsolute(rawPath.trim())) {
              throw new PreviewError(
                'PREVIEW_UPLOAD_PATH_DENIED',
                `Upload path must be an absolute path: "${String(rawPath)}".`
              )
            }
            const resolvedPath = resolve(rawPath.trim())
            if (isDeniedSensitiveToolPath(resolvedPath, 'read')) {
              throw new PreviewError(
                'PREVIEW_UPLOAD_PATH_DENIED',
                `Blocked sensitive path from browser upload: "${resolvedPath}".`
              )
            }
            const canonical = await this.realpathFn(resolvedPath).catch(() => resolvedPath)
            if (isDeniedSensitiveToolPath(canonical, 'read')) {
              throw new PreviewError(
                'PREVIEW_UPLOAD_PATH_DENIED',
                `Blocked sensitive canonical path from browser upload: "${canonical}".`
              )
            }
            canonicalFiles.push(canonical)
          }

          let backendNodeId: number | undefined
          if (request.locator) {
            const pt = await this.resolveTargetPoint(tab, { locator: request.locator })
            backendNodeId = pt.backendNodeId
          } else if (tab.pendingFilePicker?.backendNodeId !== undefined) {
            backendNodeId = tab.pendingFilePicker.backendNodeId
          }

          if (canonicalFiles.length === 0) {
            // Empty array cancels pending file picker cleanly
            tab.pendingFilePicker = null
            if (backendNodeId !== undefined) {
              await tab.driver
                .sendCommand('DOM.setFileInputFiles', { backendNodeId, files: [] })
                .catch(() => undefined)
            }
            return {
              ok: true,
              tabId: tab.tabId,
              action: 'upload',
              detail: { cancelled: true, files: [] }
            }
          }

          if (backendNodeId === undefined) {
            throw new PreviewError(
              'PREVIEW_INVALID_ACTION',
              'No pending file picker and no locator targeting an <input type="file"> element.'
            )
          }
          await tab.driver.sendCommand('DOM.setFileInputFiles', {
            backendNodeId,
            files: canonicalFiles
          })
          tab.pendingFilePicker = null
          return {
            ok: true,
            tabId: tab.tabId,
            action: 'upload',
            detail: { files: canonicalFiles }
          }
        }

        case 'press': {
          const key = typeof request.key === 'string' ? request.key.trim() : ''
          if (!key) {
            throw new PreviewError(
              'PREVIEW_INVALID_ACTION',
              'press action requires a non-empty "key".'
            )
          }
          const modifiers = modifiersToCdpBitmask(request.modifiers)
          await tab.driver.sendCommand('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key,
            modifiers
          })
          await tab.driver.sendCommand('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key,
            modifiers
          })
          return { ok: true, tabId: tab.tabId, action: 'press', detail: { key, modifiers } }
        }

        case 'scroll': {
          let x = Math.round(tab.viewport.width / 2)
          let y = Math.round(tab.viewport.height / 2)
          if (
            request.locator !== undefined ||
            request.selector !== undefined ||
            (request.x !== undefined && request.y !== undefined)
          ) {
            const pt = await this.resolveTargetPoint(tab, request)
            x = pt.x
            y = pt.y
          }
          const deltaX =
            typeof request.deltaX === 'number' && Number.isFinite(request.deltaX)
              ? request.deltaX
              : 0
          const deltaY =
            typeof request.deltaY === 'number' && Number.isFinite(request.deltaY)
              ? request.deltaY
              : 0
          await tab.driver.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x,
            y,
            deltaX,
            deltaY
          })
          return {
            ok: true,
            tabId: tab.tabId,
            action: 'scroll',
            detail: { x, y, deltaX, deltaY }
          }
        }

        default: {
          const exhaustive: never = request.action
          throw new PreviewError(
            'PREVIEW_INVALID_ACTION',
            `Unsupported action: ${String(exhaustive)}`
          )
        }
      }
    })
  }

  async navigate(request: PreviewNavigateRequest): Promise<PreviewNavigateResult> {
    this.assertNotDisposed()
    const tab = this.resolveTabForWrite(request.threadId, request.tabId, request.runId)
    const resolvedUrl = normalizePreviewTarget({ url: request.url, target: request.target })
    const readiness: PreviewReadiness = request.readiness ?? 'load'
    const timeoutMs = clampTimeout(request.timeoutMs)

    this.invalidateRefs(tab)
    tab.pendingDialog = null
    tab.pendingFilePicker = null

    const nav = await tab.driver.navigate(resolvedUrl, { readiness, timeoutMs })
    return {
      tabId: tab.tabId,
      url: nav.url || resolvedUrl,
      title: nav.title,
      readiness
    }
  }

  async waitFor(request: PreviewWaitForRequest): Promise<PreviewWaitForResult> {
    this.assertNotDisposed()
    const tab = this.resolveTabForRead(request.threadId, request.tabId)
    if (
      !request.locator &&
      !request.selector &&
      request.text === undefined &&
      !request.urlIncludes
    ) {
      throw new PreviewError(
        'PREVIEW_INVALID_ACTION',
        'waitFor requires at least one of locator, selector, text, or urlIncludes.'
      )
    }

    const timeoutMs = clampTimeout(request.timeoutMs)
    const deadline = this.now() + timeoutMs

    const checkOnce = async (): Promise<boolean> => {
      if (tab.driver.isDestroyed()) {
        throw new PreviewError('PREVIEW_TAB_NOT_FOUND', `Preview tab "${tab.tabId}" was destroyed.`)
      }
      if (request.urlIncludes && !tab.driver.getUrl().includes(request.urlIncludes)) {
        return false
      }
      if (request.locator) {
        if (!request.locator.startsWith('aria-ref=')) {
          throw new PreviewError('PREVIEW_INVALID_ACTION', 'locator must start with "aria-ref=".')
        }
        const refId = request.locator.slice('aria-ref='.length)
        const entry = tab.ariaRefs.get(refId)
        if (
          !entry ||
          entry.generation !== tab.snapshotGeneration ||
          entry.backendDOMNodeId === undefined
        ) {
          return false
        }
        const resolved = await tab.driver
          .sendCommand<{ object?: { objectId?: string } }>('DOM.resolveNode', {
            backendNodeId: entry.backendDOMNodeId
          })
          .catch(() => null)
        if (!resolved?.object?.objectId) return false
      }
      if (request.selector) {
        const res = await tab.driver
          .sendCommand<{ result?: { value?: boolean } }>('Runtime.evaluate', {
            expression: `Boolean(document.querySelector(${JSON.stringify(request.selector)}))`,
            returnByValue: true
          })
          .catch(() => null)
        if (res?.result?.value !== true) return false
      }
      if (request.text !== undefined) {
        // Case-sensitive match per T3 preview_wait_for specification ("Case counts.")
        const res = await tab.driver
          .sendCommand<{ result?: { value?: boolean } }>('Runtime.evaluate', {
            expression: `Boolean(document.body && (document.body.innerText || document.body.textContent || '').includes(${JSON.stringify(request.text)}))`,
            returnByValue: true
          })
          .catch(() => null)
        if (res?.result?.value !== true) return false
      }
      return true
    }

    while (true) {
      if (request.signal?.aborted) {
        throw new PreviewError('PREVIEW_ABORTED', 'preview_wait_for was aborted.')
      }
      if (await checkOnce()) {
        return {
          ok: true,
          tabId: tab.tabId,
          matchedAt: this.now(),
          url: tab.driver.getUrl()
        }
      }
      const remaining = deadline - this.now()
      if (remaining <= 0) {
        throw new PreviewError(
          'PREVIEW_TIMEOUT',
          `preview_wait_for timed out after ${timeoutMs}ms.`
        )
      }
      await new Promise<void>((resolveSleep, rejectSleep) => {
        const delay = Math.min(PREVIEW_WAIT_POLL_INTERVAL_MS, remaining)
        const onAbort = () => {
          this.timers.clearTimeout(handle)
          this.activeWaitTimers.delete(handle)
          rejectSleep(new PreviewError('PREVIEW_ABORTED', 'preview_wait_for was aborted.'))
        }
        const handle = this.timers.setTimeout(() => {
          this.activeWaitTimers.delete(handle)
          request.signal?.removeEventListener('abort', onAbort)
          resolveSleep()
        }, delay)
        this.activeWaitTimers.add(handle)
        request.signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
  }

  async evaluate(request: PreviewEvaluateRequest): Promise<PreviewEvaluateResult> {
    this.assertNotDisposed()
    const tab = this.resolveTabForWrite(request.threadId, request.tabId, request.runId)

    if (typeof request.expression !== 'string' || !request.expression.trim()) {
      throw new PreviewError('PREVIEW_INVALID_ACTION', 'expression must be a non-empty string.')
    }
    if (request.expression.length > PREVIEW_EVALUATE_MAX_EXPRESSION_CHARS) {
      throw new PreviewError(
        'PREVIEW_EVALUATE_TOO_LARGE',
        `expression length (${request.expression.length}) exceeds maximum of ${PREVIEW_EVALUATE_MAX_EXPRESSION_CHARS} characters.`
      )
    }

    const res = await tab.driver.sendCommand<{
      result?: { value?: unknown; description?: string; type?: string }
      exceptionDetails?: { text?: string; exception?: { description?: string } }
    }>('Runtime.evaluate', {
      expression: request.expression,
      awaitPromise: request.awaitPromise ?? true,
      returnByValue: true
    })

    if (res?.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ??
        res.exceptionDetails.text ??
        'JavaScript evaluation failed'
      throw new PreviewError('PREVIEW_EVALUATE_FAILED', msg)
    }

    const rawValue =
      res?.result && 'value' in res.result ? res.result.value : (res?.result?.description ?? null)

    let serialized: string
    try {
      serialized = JSON.stringify(rawValue) ?? 'null'
    } catch {
      serialized = JSON.stringify(String(rawValue))
    }

    const byteSize = Buffer.byteLength(serialized, 'utf8')
    if (byteSize <= PREVIEW_EVALUATE_MAX_RESULT_BYTES) {
      return {
        tabId: tab.tabId,
        value: rawValue,
        truncated: false,
        byteSize
      }
    }

    // Truncate cleanly to stay within 64 KiB cap
    const truncatedPreview = Buffer.from(serialized, 'utf8')
      .subarray(0, PREVIEW_EVALUATE_MAX_RESULT_BYTES - 128)
      .toString('utf8')
    return {
      tabId: tab.tabId,
      value: `${truncatedPreview}… [truncated from ${byteSize} bytes to ${PREVIEW_EVALUATE_MAX_RESULT_BYTES} byte cap]`,
      truncated: true,
      byteSize
    }
  }

  async handleDialog(request: PreviewDialogRequest): Promise<PreviewDialogResult> {
    this.assertNotDisposed()
    const tab = this.resolveTabForWrite(request.threadId, request.tabId, request.runId)

    const pending = tab.pendingDialog
    if (!pending) {
      throw new PreviewError(
        'PREVIEW_NO_PENDING_DIALOG',
        `No pending JavaScript dialog on tab "${tab.tabId}".`
      )
    }

    await tab.driver.sendCommand('Page.handleJavaScriptDialog', {
      accept: request.accept,
      ...(request.promptText !== undefined ? { promptText: request.promptText } : {})
    })
    tab.pendingDialog = null

    return {
      tabId: tab.tabId,
      handled: true,
      dialogType: pending.type,
      accepted: request.accept
    }
  }

  async resize(request: PreviewResizeRequest): Promise<PreviewViewportState> {
    this.assertNotDisposed()
    const tab = this.resolveTabForWrite(request.threadId, request.tabId, request.runId)
    const timeoutMs = clampTimeout(request.timeoutMs)

    return this.runWithTimeout(timeoutMs, async () => {
      if (request.mode === 'fill') {
        await tab.driver.sendCommand('Emulation.clearDeviceMetricsOverride', {})
        tab.viewport = { mode: 'fill', width: 1280, height: 800 }
        return { ...tab.viewport }
      }

      if (request.mode === 'freeform') {
        const { width, height } = request
        if (
          typeof width !== 'number' ||
          !Number.isInteger(width) ||
          width < PREVIEW_FREEFORM_MIN_DIMENSION ||
          width > PREVIEW_FREEFORM_MAX_DIMENSION ||
          typeof height !== 'number' ||
          !Number.isInteger(height) ||
          height < PREVIEW_FREEFORM_MIN_DIMENSION ||
          height > PREVIEW_FREEFORM_MAX_DIMENSION
        ) {
          throw new PreviewError(
            'PREVIEW_INVALID_VIEWPORT',
            `freeform resize requires integer width and height in ${PREVIEW_FREEFORM_MIN_DIMENSION}..${PREVIEW_FREEFORM_MAX_DIMENSION}.`
          )
        }
        // CSS viewport override only — never modifies User-Agent
        await tab.driver.sendCommand('Emulation.setDeviceMetricsOverride', {
          width,
          height,
          deviceScaleFactor: 0,
          mobile: false
        })
        tab.viewport = { mode: 'freeform', width, height }
        return { ...tab.viewport }
      }

      if (request.mode === 'preset') {
        const presetId = request.preset
        if (!presetId || !Object.hasOwn(PREVIEW_DEVICE_PRESETS, presetId)) {
          throw new PreviewError(
            'PREVIEW_INVALID_VIEWPORT',
            `Unknown preset "${String(presetId)}". Must be one of the 17 supported device presets.`
          )
        }
        const dims = resolvePresetDimensions(presetId, request.orientation)
        // CSS viewport override only — never modifies User-Agent
        await tab.driver.sendCommand('Emulation.setDeviceMetricsOverride', {
          width: dims.width,
          height: dims.height,
          deviceScaleFactor: 0,
          mobile: false
        })
        tab.viewport = {
          mode: 'preset',
          preset: presetId,
          orientation: dims.orientation,
          width: dims.width,
          height: dims.height
        }
        return { ...tab.viewport }
      }

      throw new PreviewError(
        'PREVIEW_INVALID_VIEWPORT',
        `Unsupported resize mode "${String(request.mode)}".`
      )
    })
  }

  async setAppearance(
    request: PreviewSetAppearanceRequest
  ): Promise<{ tabId: string; colorScheme: PreviewColorScheme }> {
    this.assertNotDisposed()
    const tab = this.resolveTabForWrite(request.threadId, request.tabId, request.runId)

    const scheme = request.colorScheme
    if (scheme !== 'system' && scheme !== 'light' && scheme !== 'dark') {
      throw new PreviewError(
        'PREVIEW_INVALID_ACTION',
        'colorScheme must be "system", "light", or "dark".'
      )
    }

    await tab.driver.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: scheme === 'system' ? '' : scheme }]
    })
    tab.colorScheme = scheme
    return { tabId: tab.tabId, colorScheme: scheme }
  }

  async startRecording(request: {
    threadId: string
    tabId?: string
    runId?: string
  }): Promise<PreviewRecordingStartResult> {
    this.assertNotDisposed()
    const tab = this.resolveTabForWrite(request.threadId, request.tabId, request.runId)
    if (tab.recording) {
      throw new PreviewError(
        'PREVIEW_RECORDING_ALREADY_ACTIVE',
        `Recording is already active on tab "${tab.tabId}".`
      )
    }

    const startedAt = this.now()
    const active: ActiveRecording = {
      startedAt,
      chunks: [],
      byteSize: 0,
      frameCount: 0,
      autoStopTimer: null
    }
    tab.recording = active
    tab.lastRecordingResult = null

    active.autoStopTimer = this.timers.setTimeout(() => {
      active.autoStopTimer = null
      void this.finalizeRecording(tab, 'max-duration')
    }, this.maxRecordingDurationMs)

    await tab.driver.sendCommand('Page.startScreencast', {
      format: 'png',
      quality: 80,
      everyNthFrame: 1
    })

    return {
      tabId: tab.tabId,
      recording: true,
      startedAt,
      maxBytes: this.maxRecordingBytes,
      maxDurationMs: this.maxRecordingDurationMs
    }
  }

  async stopRecording(request: {
    threadId: string
    tabId?: string
    runId?: string
  }): Promise<PreviewRecordingStopResult> {
    this.assertNotDisposed()
    const tab = this.resolveTabForWrite(request.threadId, request.tabId, request.runId)

    if (!tab.recording) {
      if (tab.lastRecordingResult) {
        const result = tab.lastRecordingResult
        tab.lastRecordingResult = null
        return result
      }
      throw new PreviewError(
        'PREVIEW_RECORDING_NOT_ACTIVE',
        `No active recording on tab "${tab.tabId}".`
      )
    }

    return this.finalizeRecording(tab, 'manual')
  }

  private async finalizeRecording(
    tab: ManagedPreviewTab,
    reason: PreviewRecordingStopResult['stoppedReason']
  ): Promise<PreviewRecordingStopResult> {
    const rec = tab.recording
    if (!rec) {
      if (tab.lastRecordingResult) return tab.lastRecordingResult
      throw new PreviewError('PREVIEW_RECORDING_NOT_ACTIVE', 'No active recording.')
    }
    if (rec.stopping) return rec.stopping

    const stopPromise = (async (): Promise<PreviewRecordingStopResult> => {
      if (rec.autoStopTimer !== null) {
        this.timers.clearTimeout(rec.autoStopTimer)
        rec.autoStopTimer = null
      }
      rec.stoppedReason = reason

      if (!tab.driver.isDestroyed()) {
        await tab.driver.sendCommand('Page.stopScreencast', {}).catch(() => undefined)
      }

      const durationMs = Math.max(0, this.now() - rec.startedAt)
      const payload =
        rec.chunks.length > 0 ? Buffer.concat(rec.chunks, rec.byteSize) : Buffer.alloc(0)
      const filename = `preview-rec-${tab.tabId}-${this.now()}-${randomBytes(3).toString('hex')}.webm`
      const recordingPath = join(this.recordingDir, filename)
      await this.writeFileAtomicFn(recordingPath, payload)

      const result: PreviewRecordingStopResult = {
        tabId: tab.tabId,
        recordingPath,
        byteSize: payload.byteLength,
        durationMs,
        frameCount: rec.frameCount,
        stoppedReason: reason
      }
      rec.finalizedResult = result
      tab.recording = null
      if (reason !== 'manual') {
        // Retain auto-stopped recording result so a subsequent stopRecording call returns it.
        tab.lastRecordingResult = result
      }
      return result
    })()

    rec.stopping = stopPromise
    return stopPromise
  }

  private async teardownTab(tab: ManagedPreviewTab): Promise<void> {
    if (tab.recording) {
      await this.finalizeRecording(tab, 'tab-closed').catch(() => undefined)
    }
    tab.ariaRefs.clear()
    tab.unsubscribeDriver()
    this.tabsById.delete(tab.tabId)
    const order = this.threadTabOrder.get(tab.threadId)
    if (order) {
      const idx = order.indexOf(tab.tabId)
      if (idx >= 0) order.splice(idx, 1)
      if (order.length === 0) this.threadTabOrder.delete(tab.threadId)
    }
    await tab.driver.destroy()
  }

  async closeThreadTabs(threadId: string): Promise<number> {
    const tabs = this.getThreadTabList(threadId)
    for (const tab of tabs) {
      await this.teardownTab(tab)
    }
    this.threadTabOrder.delete(threadId)
    return tabs.length
  }

  getActiveTimerCount(): number {
    let count = this.activeWaitTimers.size
    for (const tab of this.tabsById.values()) {
      if (tab.recording?.autoStopTimer) count += 1
    }
    return count
  }

  getGlobalTabCount(): number {
    return this.tabsById.size
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true

    for (const timer of this.activeWaitTimers) {
      this.timers.clearTimeout(timer)
    }
    this.activeWaitTimers.clear()

    const allTabs = Array.from(this.tabsById.values())
    for (const tab of allTabs) {
      await this.teardownTab(tab)
    }
    this.tabsById.clear()
    this.threadTabOrder.clear()
  }
}
