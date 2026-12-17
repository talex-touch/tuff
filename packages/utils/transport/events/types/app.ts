import type { AnalyticsWindowType } from '../../../analytics'
import type { StartupInfo } from '../../../types'
/**
 * @fileoverview Type definitions for App domain events
 * @module @talex-touch/utils/transport/events/types/app
 */

// ============================================================================
// App Window Types
// ============================================================================

/**
 * Options for opening developer tools.
 */
export interface DevToolsOptions {
  /**
   * DevTools display mode.
   * @defaultValue 'undocked'
   */
  mode?: 'undocked' | 'detach' | 'right' | 'bottom'
}

// ============================================================================
// System Types
// ============================================================================

/**
 * Operating system information.
 */
export interface OSInfo {
  /**
   * Operating system platform.
   * @example 'darwin', 'win32', 'linux'
   */
  platform: NodeJS.Platform

  /**
   * CPU architecture.
   * @example 'x64', 'arm64'
   */
  arch: string

  /**
   * OS version string.
   */
  version: string

  /**
   * OS release string.
   */
  release: string

  /**
   * OS type.
   * @example 'Darwin', 'Windows_NT', 'Linux'
   */
  type: string

  /**
   * Home directory path.
   */
  homedir: string

  /**
   * Hostname.
   */
  hostname: string

  /**
   * Total system memory in bytes.
   */
  totalmem: number

  /**
   * Free system memory in bytes.
   */
  freemem: number

  /**
   * System uptime in seconds.
   */
  uptime: number

  /**
   * CPU information.
   */
  cpus: Array<{
    model: string
    speed: number
  }>
}

/**
 * Application package information.
 */
export interface PackageInfo {
  /**
   * Package name.
   */
  name: string

  /**
   * Package version.
   */
  version: string

  /**
   * Package description.
   */
  description?: string

  /**
   * Package author.
   */
  author?: string | { name: string; email?: string }

  /**
   * Package license.
   */
  license?: string

  /**
   * Build timestamp (if available).
   */
  buildTime?: string

  /**
   * Git commit hash (if available).
   */
  commit?: string
}

/**
 * Request to open an external URL.
 */
export interface OpenExternalRequest {
  /**
   * URL to open in the default browser.
   */
  url: string
}

/**
 * Request to show item in folder.
 */
export interface ShowInFolderRequest {
  /**
   * Path to the file or folder.
   */
  path: string

  /**
   * Select the path in its parent folder even when it is a directory, instead of opening it.
   * Without it a plain directory opens, while a file — and, on macOS, a package such as an `.app`
   * bundle, which opening would launch — is selected in its parent.
   */
  reveal?: boolean
}

/** Request a host-owned indexed file or directory operation from CoreBox. */
export interface FileActionRequest {
  sourcePath: string
  action: 'copy-to' | 'move-to' | 'trash'
}

/** Stable result for a CoreBox file action; raw filesystem errors stay in main diagnostics. */
export interface FileActionResult {
  success: boolean
  canceled?: boolean
  partial?: boolean
  destinationPath?: string
  errorCode?: string
}

/**
 * Request to open an application.
 */
export interface OpenAppRequest {
  /**
   * Application name or path.
   */
  appName?: string

  /**
   * Application path (alternative to appName).
   */
  path?: string
}

/**
 * Request to execute a command/open a path.
 */
export interface ExecuteCommandRequest {
  /**
   * Command or path to execute.
   */
  command: string
}

/**
 * Response from execute command.
 */
export interface ExecuteCommandResponse {
  /**
   * Whether the command executed successfully.
   */
  success: boolean

  /**
   * Error message if failed.
   */
  error?: string
}

/**
 * Request to read a local file as text.
 */
export interface ReadFileRequest {
  /**
   * File path or local file URL (file://, tfile://).
   */
  source: string

  /**
   * If true, ENOENT returns an empty string instead of throwing.
   */
  allowMissing?: boolean

  /**
   * Optional read timeout in milliseconds.
   */
  timeoutMs?: number

  /**
   * `base64` returns the raw bytes base64-encoded instead of UTF-8 text, so the caller can decode
   * them in whatever encoding the file is in. Replies cross IPC as JSON, which has no binary type.
   * @default 'utf-8'
   */
  encoding?: 'utf-8' | 'base64'

  /**
   * With `encoding: 'base64'`, reads at most this many bytes from the start of the file.
   */
  maxBytes?: number
}

/**
 * Request payload for querying active foreground application snapshot.
 */
export interface GetActiveAppRequest {
  /**
   * When true, bypasses runtime cache and forces a fresh system query.
   */
  forceRefresh?: boolean

  /**
   * When true, include the foreground app icon in the response.
   * Defaults to false because icon resolution may touch native UI APIs.
   */
  includeIcon?: boolean
}

/**
 * Active foreground application snapshot.
 */
export interface ActiveAppSnapshot {
  identifier: string | null
  displayName: string | null
  bundleId: string | null
  processId: number | null
  executablePath: string | null
  platform: 'macos' | 'windows' | 'linux' | null
  windowTitle: string | null
  url?: string | null
  icon?: string | null
  lastUpdated: number
}

/**
 * Exact application lookup requested by a verified plugin.
 */
export interface ResolveApplicationRequest {
  identifier: string
  _sdkapi?: number
}

/**
 * Bounded application projection safe for plugin renderers.
 */
export interface ResolvedApplication {
  identifier: string
  displayName: string
  icon: string | null
}

/**
 * Request payload for capturing selected text from the active application.
 * `_sdkapi` is injected by the plugin runtime when available.
 */
export interface SelectionCaptureRequest {
  _sdkapi?: number
}

export type SelectionCaptureSupportLevel = 'supported' | 'best_effort' | 'unsupported'

export type SelectionCaptureIssueCode = 'disabled' | 'empty' | 'failed' | 'unsupported'

/**
 * Selected-text capture result with explicit platform and recovery metadata.
 */
export interface SelectionCaptureResult {
  text: string
  supportLevel: SelectionCaptureSupportLevel
  issueCode?: SelectionCaptureIssueCode
  issueMessage?: string
  limitations?: string[]
  capturedAt: number
}

export type AutoStartGetResponse = boolean

export type AutoStartUpdateRequest = boolean
export type AutoStartUpdateResponse = boolean

export type SecureStoreBackend = 'local-secret' | 'unavailable'

export interface SecureStoreHealthResponse {
  backend: SecureStoreBackend
  available: boolean
  degraded: boolean
  reason?: string
}

export interface TraySettings {
  showTray: boolean
  hideDock: boolean
  available: boolean
  trayReady: boolean
  windowVisible: boolean
}

export type TraySettingsGetResponse = TraySettings

export interface TraySettingsUpdateRequest {
  showTray?: boolean
  hideDock?: boolean
}

export type TraySettingsUpdateResponse = TraySettings

/**
 * Request to resolve an app path.
 */
export interface GetPathRequest {
  /**
   * Electron app.getPath key.
   */
  name: string
}

/**
 * Request to read a value from secure local storage.
 */
export interface SecureValueGetRequest {
  /**
   * Storage key.
   */
  key: string
}

/**
 * Request to write a value into secure local storage.
 */
export interface SecureValueSetRequest {
  /**
   * Storage key.
   */
  key: string

  /**
   * Plain value before encryption. Null removes the key.
   */
  value: string | null
}

/**
 * Startup handshake payload.
 */
export interface StartupRequest {
  rendererStartTime: number
}

/**
 * Startup handshake response.
 */
export type StartupResponse = StartupInfo

// =========================================================================
// UI / Navigation Types
// =========================================================================

export interface NavigateRequest {
  path: string
}

// =========================================================================
// Locale / I18n Types
// =========================================================================

export type Locale = 'zh-CN' | 'en-US'

export interface SetLocaleRequest {
  locale: Locale
}

// =========================================================================
// Renderer Perf Report Types
// =========================================================================

export type RendererPerfReportKind =
  | 'channel.send.slow'
  | 'channel.send.timeout'
  | 'channel.send.errorReply'
  | 'ui.route.navigate'
  | 'ui.route.render'
  | 'ui.route.transition'
  | 'ui.details.fetch'
  | 'ui.details.render'
  | 'ui.details.total'
  | 'ui.component.load'

export interface RendererPerfReport {
  kind: RendererPerfReportKind
  eventName: string
  durationMs: number
  at: number
  payloadPreview?: string
  stack?: string
  meta?: Record<string, unknown>
}

// ============================================================================
// Build Verification Types
// ============================================================================

/**
 * Build verification status.
 */
export interface BuildVerificationStatus {
  /**
   * Whether this is an official build.
   */
  isOfficialBuild: boolean

  /**
   * Whether verification failed.
   */
  verificationFailed: boolean

  /**
   * Whether the build has an official key.
   */
  hasOfficialKey: boolean
}

export function isBuildVerificationStatus(value: unknown): value is BuildVerificationStatus {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<Record<keyof BuildVerificationStatus, unknown>>
  return (
    typeof candidate.isOfficialBuild === 'boolean' &&
    typeof candidate.verificationFailed === 'boolean' &&
    typeof candidate.hasOfficialKey === 'boolean'
  )
}

export interface BatteryStatusPayload {
  /**
   * Whether the device is on battery power.
   */
  onBattery?: boolean

  /**
   * Battery percentage (null if unavailable).
   */
  percent?: number | null
}

// ============================================================================
// Analytics Types
// ============================================================================

/**
 * Toggle request for analytics reporting.
 */
export interface AnalyticsToggleRequest {
  enabled: boolean
}

/**
 * Snapshot request by window type.
 */
export interface AnalyticsSnapshotRequest {
  windowType: AnalyticsWindowType
}

export type {
  AnalyticsExportPayload,
  AnalyticsExportResult,
  AnalyticsMessage,
  AnalyticsMessageListRequest,
  AnalyticsMessageUpdateRequest,
  AnalyticsRangeRequest,
  AnalyticsSnapshot,
  AnalyticsWindowType,
  CounterPayload,
  FeatureStats,
  GaugePayload,
  HistogramPayload,
  PluginStats,
  TrackDurationPayload,
  TrackEventPayload,
} from '../../../analytics'

/**
 * A report-only Content-Security-Policy violation, forwarded from the renderer (#689).
 *
 * The report-only policy exists to produce a runtime inventory of what the renderer actually
 * reaches, so that `default-src` and `connect-src` can stop being wildcards. That inventory was
 * unreachable: the renderer logger writes to the renderer console and nowhere else, so the
 * findings only existed in devtools nobody has open during real use.
 */
/**
 * An uncaught Vue component error, forwarded so it reaches the main log.
 *
 * Same reason as CspViolationReport above: the renderer logger writes to the
 * renderer console and nowhere else. A component that throws leaves its subtree
 * unrendered — the reader sees a panel go blank — and the only trace of why sat
 * in a devtools console nobody has open.
 */
export interface RendererComponentErrorReport {
  /** Where the reader was, which is what makes a blank panel reportable. */
  route: string
  /** Vue's own description of the hook that threw, e.g. `setup function`. */
  lifecycle: string
  message: string
  stack?: string
}

export interface CspViolationReport {
  /** The directive that would have blocked the request. */
  effectiveDirective: string
  /** The blocked URI, or an empty string for inline sources. */
  blockedURI: string
  documentURI: string
  sourceFile?: string
  lineNumber?: number
}

// ============================================================================
// Runtime Icon Atlas Types
// ============================================================================

/**
 * Compact SVG glyph payload returned by the local runtime Icon Atlas.
 */
export interface IconGlyphPayload {
  /** Intrinsic SVG viewBox width. */
  w: number
  /** Intrinsic SVG viewBox height. */
  h: number
  /** Raw SVG inner markup (paths / shapes) from the bundled Iconify collection. */
  body: string
}

/**
 * Request to resolve one or more Iconify class names (e.g. `i-ri-apps-line`, `i-carbon-code`).
 */
export interface ResolveIconGlyphRequest {
  /** Bounded batch of icon class names (max 64 per request). */
  classes: string[]
}

/**
 * Response mapping each requested icon class name to its SVG glyph payload or `null` if unknown.
 */
export interface ResolveIconGlyphResponse {
  glyphs: Record<string, IconGlyphPayload | null>
}
