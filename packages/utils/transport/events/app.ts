import { defineEvent, defineRawEvent } from '../event/builder'

import type {
  ActiveAppSnapshot,
  AnalyticsExportPayload,
  AnalyticsExportResult,
  AnalyticsMessage,
  AnalyticsMessageListRequest,
  AnalyticsMessageUpdateRequest,
  AnalyticsRangeRequest,
  AnalyticsSnapshot,
  AnalyticsSnapshotRequest,
  AnalyticsToggleRequest,
  AutoStartGetResponse,
  AutoStartUpdateRequest,
  AutoStartUpdateResponse,
  BatteryStatusPayload,
  BuildVerificationStatus,
  CounterPayload,
  CspViolationReport,
  RendererComponentErrorReport,
  DevToolsOptions,
  ExecuteCommandRequest,
  ExecuteCommandResponse,
  FeatureStats,
  GetActiveAppRequest,
  GetPathRequest,
  GaugePayload,
  FileActionRequest,
  FileActionResult,
  HistogramPayload,
  NavigateRequest,
  OpenAppRequest,
  OpenExternalRequest,
  OSInfo,
  PackageInfo,
  PluginStats,
  ReadFileRequest,
  RendererPerfReport,
  ResolveApplicationRequest,
  ResolvedApplication,
  ResolveIconGlyphRequest,
  ResolveIconGlyphResponse,
  SelectionCaptureRequest,
  SelectionCaptureResult,
  SecureValueGetRequest,
  SecureValueSetRequest,
  SecureStoreHealthResponse,
  SetLocaleRequest,
  ShowInFolderRequest,
  StartupRequest,
  StartupResponse,
  TrackDurationPayload,
  TrackEventPayload,
  TraySettingsGetResponse,
  TraySettingsUpdateRequest,
  TraySettingsUpdateResponse,
} from './types/app'

import type {
  AppIndexAddPathRequest,
  AppIndexAddPathResult,
  AppIndexDiagnoseRequest,
  AppIndexDiagnoseResult,
  AppIndexEntryMutationResult,
  AppIndexGetAliasesRequest,
  AppIndexGetAliasesResult,
  AppIndexLaunchRequest,
  AppIndexLaunchResult,
  AppIndexGetShortcutRequest,
  AppIndexGetShortcutResult,
  AppIndexManagedEntry,
  AppIndexReindexRequest,
  AppIndexReindexResult,
  AppIndexRemoveEntryRequest,
  AppIndexSetEntryEnabledRequest,
  AppIndexSettings,
  AppIndexUpsertEntryRequest,
  AppIndexSetAliasesRequest,
  AppIndexSetShortcutRequest,
  AppIndexSummariesResult,
  AppIndexUsageRequest,
  AppIndexUsageResult,
} from './types/app-index'

import type { DeviceIdleDiagnostic, DeviceIdleSettings } from './types/device-idle'

import type {
  FileIndexAddPathRequest,
  FileIndexAddPathResult,
  FileIndexBatteryStatus,
  FileIndexContentSettings,
  FileIndexContentSettingsUpdate,
  FileIndexFailedFilesResult,
  FileIndexProgress,
  FileIndexDefaultApplicationRequest,
  FileIndexDefaultApplicationResult,
  FileIndexPreviewResourceRequest,
  FileIndexPreviewResourceResult,
  FileIndexOpenWithRequest,
  FileIndexOpenWithResult,
  FileIndexRebuildRequest,
  FileIndexRebuildResult,
  FileIndexStats,
  FileIndexStatus,
} from './types/file-index'

import type {
  IndexedSourceDiagnosticsRequest,
  IndexedSourceDiagnosticsResponse,
  IndexedSourceReconcileRuntimeRequest,
  IndexedSourceReconcileRuntimeResult,
  IndexedSourceResetRuntimeRequest,
  IndexedSourceResetRuntimeResult,
  IndexedSourceScanRuntimeRequest,
  IndexedSourceScanRuntimeResult,
  SearchProviderConfigResponse,
  SearchProviderConfigUpdateRequest,
  SearchProviderConfigUpdateResult,
} from './types/indexed-source'

import type { PerformanceProcessTreeReport, PerformanceResourceReport } from './types/performance'

/**
 * Application-level events for window management, system info, and analytics.
 */
export const AppEvents = {
  /**
   * Window management events.
   */
  window: {
    /**
     * Close the application window.
     */
    close: defineEvent('app').module('window').event('close').define<void, void>(),

    /**
     * Minimize the application window.
     */
    minimize: defineEvent('app').module('window').event('minimize').define<void, void>(),

    /**
     * Hide the application window.
     */
    hide: defineEvent('app').module('window').event('hide').define<void, void>(),

    /**
     * Show (and bring to front) the application window.
     */
    show: defineEvent('app').module('window').event('show').define<void, void>(),

    /**
     * Focus the application window.
     */
    focus: defineEvent('app').module('window').event('focus').define<void, void>(),

    /**
     * Maximize the application window.
     */
    maximize: defineEvent('app').module('window').event('maximize').define<void, void>(),

    /**
     * Restore the application window from its maximized state.
     */
    unmaximize: defineEvent('app').module('window').event('unmaximize').define<void, void>(),

    /**
     * Toggle the maximized state, resolving to the state after the toggle.
     */
    toggleMaximize: defineEvent('app').module('window').event('toggle-maximize').define<void, boolean>(),

    /**
     * Query whether the application window is currently maximized.
     */
    isMaximized: defineEvent('app').module('window').event('is-maximized').define<void, boolean>(),

    /**
     * Broadcast of the maximized state, emitted by the main process.
     *
     * The renderer cannot derive this from its own requests alone: double-clicking the title
     * bar, the OS keyboard shortcut and snapping the window to a screen edge all change the
     * state without the renderer asking for it.
     */
    maximizedChanged: defineEvent('app').module('window').event('maximized-changed').define<boolean, void>(),

    /**
     * Request renderer to navigate.
     */
    navigate: defineEvent('app').module('window').event('navigate').define<NavigateRequest, void>(),

    /**
     * Sent by the main renderer once its destination navigation listener is registered.
     *
     * The preload `system.startup` handshake is metadata collection that runs before the
     * renderer's router exists, so main cannot use it to know when a queued destination may
     * be delivered without being dropped. The sender's WebContents id comes from the
     * transport handler context, not the payload.
     */
    rendererReady: defineEvent('app').module('window').event('renderer-ready').define<void, void>(),

    /**
     * Request renderer to open download center.
     */
    openDownloadCenter: defineEvent('app').module('window').event('open-download-center').define<void, void>(),

    /**
     * Reveal the main window on the settings surface. Sent by a surface that is not the main
     * renderer — CoreBox runs the entry as a ⌘K row — so main owns the reveal and the route.
     * `false` when the window or its renderer could not take the request.
     */
    openSettings: defineEvent('app').module('window').event('open-settings').define<void, boolean>(),

    /**
     * Reveal the main window on Settings › Intelligence › Audit, where the AI usage limits are
     * set. Sent by the way out of a call the limit refused on a surface that is not the main
     * renderer — CoreBox's AI answer, the selection panel. `false` when it could not be shown.
     */
    openUsageLimits: defineEvent('app').module('window').event('open-usage-limits').define<void, boolean>(),
  },

  /**
   * App lifecycle events.
   */
  lifecycle: {
    /**
     * Fired before the app begins shutdown.
     */
    beforeQuit: defineEvent('app').module('lifecycle').event('before-quit').define<void, void>(),
  },

  /**
   * I18n / locale events.
   */
  i18n: {
    /**
     * Set main-process locale.
     */
    setLocale: defineEvent('app').module('i18n').event('set-locale').define<SetLocaleRequest, void>(),
  },

  /**
   * System information events.
   */
  system: {
    /**
     * Get operating system information.
     */
    getOS: defineEvent('app').module('system').event('get-os').define<void, OSInfo>(),

    /**
     * Get application package information.
     */
    getPackage: defineEvent('app').module('system').event('get-package').define<void, PackageInfo>(),

    autoStartGet: defineEvent('app').module('system').event('autostart.get').define<void, AutoStartGetResponse>(),

    autoStartUpdate: defineEvent('app')
      .module('system')
      .event('autostart.update')
      .define<AutoStartUpdateRequest, AutoStartUpdateResponse>(),

    traySettingsGet: defineEvent('app')
      .module('system')
      .event('tray-settings.get')
      .define<void, TraySettingsGetResponse>(),

    traySettingsUpdate: defineEvent('app')
      .module('system')
      .event('tray-settings.update')
      .define<TraySettingsUpdateRequest, TraySettingsUpdateResponse>(),

    /** Whether assistive technology such as a screen reader is using the app. Host only. */
    accessibilitySupportGet: defineEvent('app')
      .module('system')
      .event('accessibility-support.get')
      .define<void, boolean>(),

    /** Pushed to host windows once a renderer has asked `accessibilitySupportGet`. */
    accessibilitySupportChanged: defineEvent('app')
      .module('system')
      .event('accessibility-support.changed')
      .define<boolean, void>(),

    /** Run a safe host-owned copy, move, or system-trash operation for an indexed path. */
    fileAction: defineEvent('app').module('system').event('file-action').define<FileActionRequest, FileActionResult>(),

    /**
     * Open an external URL in the default browser.
     */
    openExternal: defineEvent('app').module('system').event('open-external').define<OpenExternalRequest, void>(),

    /**
     * Show a file/folder in the system file manager.
     */
    showInFolder: defineEvent('app').module('system').event('show-in-folder').define<ShowInFolderRequest, void>(),

    /**
     * Open an application.
     */
    openApp: defineEvent('app').module('system').event('open-app').define<OpenAppRequest, void>(),

    /**
     * Open intelligence prompts folder.
     */
    openPromptsFolder: defineEvent('app').module('system').event('open-prompts-folder').define<void, void>(),

    /**
     * Execute a command/open a path.
     */
    executeCommand: defineEvent('app')
      .module('system')
      .event('execute-command')
      .define<ExecuteCommandRequest, ExecuteCommandResponse>(),

    /**
     * Get current working directory.
     */
    getCwd: defineEvent('app').module('system').event('get-cwd').define<void, string>(),

    /**
     * Resolve an Electron app path.
     */
    getPath: defineEvent('app').module('system').event('get-path').define<GetPathRequest, string | null>(),

    /**
     * Get currently active foreground application snapshot.
     */
    getActiveApp: defineEvent('app')
      .module('system')
      .event('get-active-app')
      .define<GetActiveAppRequest, ActiveAppSnapshot | null>(),

    /**
     * Resolve one installed application by an exact host-owned identifier.
     */
    resolveApplication: defineEvent('app')
      .module('system')
      .event('resolve-application')
      .define<ResolveApplicationRequest, ResolvedApplication | null>(),

    /**
     * Capture selected text from the active application for a verified plugin.
     * The host requires `clipboard.read` before invoking platform capture.
     */
    captureSelection: defineEvent('app')
      .module('system')
      .event('capture-selection')
      .define<SelectionCaptureRequest, SelectionCaptureResult>(),

    /**
     * Read a secure local value.
     */
    getSecureValue: defineEvent('app')
      .module('system')
      .event('get-secure-value')
      .define<SecureValueGetRequest, string | null>(),

    /**
     * Write a secure local value.
     */
    setSecureValue: defineEvent('app').module('system').event('set-secure-value').define<SecureValueSetRequest, void>(),

    /**
     * Get current secure storage backend health.
     */
    getSecureStoreHealth: defineEvent('app')
      .module('system')
      .event('get-secure-store-health')
      .define<void, SecureStoreHealthResponse>(),

    /**
     * Read a local file as text.
     */
    readFile: defineEvent('app').module('system').event('read-file').define<ReadFileRequest, string>(),

    /**
     * Get startup handshake info.
     */
    startup: defineEvent('app').module('system').event('startup').define<StartupRequest, StartupResponse>(),
  },

  /**
   * Power / battery events.
   */
  power: {
    /**
     * Battery status broadcast.
     */
    batteryStatus: defineRawEvent<BatteryStatusPayload, void>('power:battery-status'),
  },

  /**
   * File index events.
   */
  fileIndex: {
    /**
     * Get current indexing status.
     */
    status: defineEvent('app').module('file-index').event('status').define<void, FileIndexStatus>(),

    /**
     * Get indexing statistics.
     */
    stats: defineEvent('app').module('file-index').event('stats').define<void, FileIndexStats>(),

    /** Read the main-owned content indexing setting and transition state. */
    settingsGet: defineEvent('app').module('file-index').event('settings-get').define<void, FileIndexContentSettings>(),

    /** Enable content enrichment or disable it after its durable cleanup finishes. */
    settingsUpdate: defineEvent('app')
      .module('file-index')
      .event('settings-update')
      .define<FileIndexContentSettingsUpdate, FileIndexContentSettings>(),

    /**
     * Trigger a full index rebuild.
     */
    rebuild: defineEvent('app')
      .module('file-index')
      .event('rebuild')
      .define<FileIndexRebuildRequest | void, FileIndexRebuildResult>(),

    /**
     * Get current battery status (for indexing throttling UI).
     */
    batteryLevel: defineEvent('app')
      .module('file-index')
      .event('battery-level')
      .define<void, FileIndexBatteryStatus | null>(),

    /**
     * Stream indexing progress updates.
     */
    progress: defineEvent('app')
      .module('file-index')
      .event('progress')
      .define<void, AsyncIterable<FileIndexProgress>>({
        stream: { enabled: true },
      }),

    /**
     * Get list of failed files with error details.
     */
    failedFiles: defineEvent('app')
      .module('file-index')
      .event('failed-files')
      .define<void, FileIndexFailedFilesResult>(),

    /**
     * Issue a short-lived grant for one indexed file or proven host-captured clipboard file.
     */
    previewResource: defineEvent('app')
      .module('file-index')
      .event('preview-resource')
      .define<FileIndexPreviewResourceRequest, FileIndexPreviewResourceResult>(),

    /**
     * Resolve the application the OS opens one indexed file with.
     */
    defaultApplication: defineEvent('app')
      .module('file-index')
      .event('default-application')
      .define<FileIndexDefaultApplicationRequest, FileIndexDefaultApplicationResult>(),

    /**
     * Open one indexed file with a named application, instead of the OS default.
     */
    openWith: defineEvent('app')
      .module('file-index')
      .event('open-with')
      .define<FileIndexOpenWithRequest, FileIndexOpenWithResult>(),

    /**
     * Add a path to file index watch list.
     */
    addPath: defineEvent('app')
      .module('file-index')
      .event('add-path')
      .define<FileIndexAddPathRequest, FileIndexAddPathResult>(),

    quickLook: defineEvent('app')
      .module('file-index')
      .event('quick-look')
      .define<{ path: string }, { success: boolean; error?: string }>(),

    showPackageContents: defineEvent('app')
      .module('file-index')
      .event('show-package-contents')
      .define<{ path: string }, { success: boolean; error?: string }>(),

    getInfo: defineEvent('app')
      .module('file-index')
      .event('get-info')
      .define<{ path: string }, { success: boolean; error?: string }>(),

    openInTerminal: defineEvent('app')
      .module('file-index')
      .event('open-in-terminal')
      .define<{ path: string }, { success: boolean; error?: string }>(),

    systemShare: defineEvent('app')
      .module('file-index')
      .event('system-share')
      .define<{ path: string }, { success: boolean; error?: string }>(),
  },
  /**
   * Generic indexed source runtime maintenance events.
   */
  indexedSource: {
    /**
     * Get unified source diagnostics, optionally filtered by source ID.
     */
    diagnostics: defineEvent('app')
      .module('indexed-source')
      .event('diagnostics')
      .define<IndexedSourceDiagnosticsRequest | void, IndexedSourceDiagnosticsResponse>(),

    /**
     * Reset source runtime state and record reset diagnostics.
     */
    reset: defineEvent('app')
      .module('indexed-source')
      .event('reset')
      .define<IndexedSourceResetRuntimeRequest, IndexedSourceResetRuntimeResult>(),

    /**
     * Run a source-level reconcile task.
     */
    reconcile: defineEvent('app')
      .module('indexed-source')
      .event('reconcile')
      .define<IndexedSourceReconcileRuntimeRequest, IndexedSourceReconcileRuntimeResult>(),

    /**
     * Run a source-level scan task.
     */
    scan: defineEvent('app')
      .module('indexed-source')
      .event('scan')
      .define<IndexedSourceScanRuntimeRequest, IndexedSourceScanRuntimeResult>(),

    /**
     * Get user-facing provider enable/order config.
     */
    providerConfigGet: defineEvent('app')
      .module('indexed-source')
      .event('provider-config.get')
      .define<void, SearchProviderConfigResponse>(),

    /**
     * Update user-facing provider enable/order config.
     */
    providerConfigUpdate: defineEvent('app')
      .module('indexed-source')
      .event('provider-config.update')
      .define<SearchProviderConfigUpdateRequest, SearchProviderConfigUpdateResult>(),
  },

  /**
   * Device idle policy events.
   */
  deviceIdle: {
    /**
     * Get device idle settings.
     */
    getSettings: defineEvent('app').module('device-idle').event('settings.get').define<void, DeviceIdleSettings>(),

    /**
     * Update device idle settings.
     */
    updateSettings: defineEvent('app')
      .module('device-idle')
      .event('settings.update')
      .define<Partial<DeviceIdleSettings>, DeviceIdleSettings>(),

    /**
     * Get current device idle policy diagnostic.
     */
    getDiagnostic: defineEvent('app')
      .module('device-idle')
      .event('diagnostic.get')
      .define<void, DeviceIdleDiagnostic>(),
  },

  /**
   * App index scheduling events.
   */
  appIndex: {
    /**
     * Get app index settings.
     */
    getSettings: defineEvent('app').module('app-index').event('settings.get').define<void, AppIndexSettings>(),

    /**
     * Update app index settings.
     */
    updateSettings: defineEvent('app')
      .module('app-index')
      .event('settings.update')
      .define<Partial<AppIndexSettings>, AppIndexSettings>(),

    /**
     * Add an application path to the index list.
     */
    addPath: defineEvent('app')
      .module('app-index')
      .event('add-path')
      .define<AppIndexAddPathRequest, AppIndexAddPathResult>(),

    /**
     * List user-managed launcher entries.
     */
    listEntries: defineEvent('app').module('app-index').event('entries.list').define<void, AppIndexManagedEntry[]>(),

    /**
     * Usage totals and shortcut/alias state for every entry, in one read.
     */
    listSummaries: defineEvent('app')
      .module('app-index')
      .event('summaries.list')
      .define<void, AppIndexSummariesResult>(),

    /**
     * Create or update a user-managed launcher entry.
     */
    upsertEntry: defineEvent('app')
      .module('app-index')
      .event('entry.upsert')
      .define<AppIndexUpsertEntryRequest, AppIndexEntryMutationResult>(),

    /**
     * Remove a user-managed launcher entry.
     */
    removeEntry: defineEvent('app')
      .module('app-index')
      .event('entry.remove')
      .define<AppIndexRemoveEntryRequest, AppIndexEntryMutationResult>(),

    /**
     * Enable or disable a user-managed launcher entry.
     */
    setEntryEnabled: defineEvent('app')
      .module('app-index')
      .event('entry.set-enabled')
      .define<AppIndexSetEntryEnabledRequest, AppIndexEntryMutationResult>(),

    /**
     * Diagnose why a single application target does or does not match app search.
     */
    diagnose: defineEvent('app')
      .module('app-index')
      .event('diagnose')
      .define<AppIndexDiagnoseRequest, AppIndexDiagnoseResult>(),

    /**
     * Reindex or rescan one application target for search diagnostics.
     */
    reindex: defineEvent('app')
      .module('app-index')
      .event('reindex')
      .define<AppIndexReindexRequest, AppIndexReindexResult>(),

    /**
     * Launch one indexed application, recording the launch against the entry point that asked.
     *
     * Distinct from `system.openApp`, which is a generic shell affordance with no idea which
     * catalog row it is opening: routing the settings page through that handler is why launches
     * from it were invisible to every per-app statistic.
     */
    launch: defineEvent('app')
      .module('app-index')
      .event('launch')
      .define<AppIndexLaunchRequest, AppIndexLaunchResult>(),

    /**
     * Per-application usage: totals, time-of-day distribution, entry-point split and the apps
     * the user came from.
     */
    usage: defineEvent('app')
      .module('app-index')
      .event('usage')
      .define<AppIndexUsageRequest, AppIndexUsageResult>(),

    /**
     * Read the user-authored aliases for one entry.
     */
    getAliases: defineEvent('app')
      .module('app-index')
      .event('aliases.get')
      .define<AppIndexGetAliasesRequest, AppIndexGetAliasesResult>(),

    /**
     * Replace the user-authored aliases for one entry, leaving other entries untouched.
     */
    setAliases: defineEvent('app')
      .module('app-index')
      .event('aliases.set')
      .define<AppIndexSetAliasesRequest, AppIndexEntryMutationResult>(),

    /**
     * Read the launch shortcut bound to one entry.
     */
    getShortcut: defineEvent('app')
      .module('app-index')
      .event('shortcut.get')
      .define<AppIndexGetShortcutRequest, AppIndexGetShortcutResult>(),

    /**
     * Bind, rebind or clear the launch shortcut for one entry.
     */
    setShortcut: defineEvent('app')
      .module('app-index')
      .event('shortcut.set')
      .define<AppIndexSetShortcutRequest, AppIndexEntryMutationResult>(),
  },

  /**
   * Debug and developer tools events.
   */
  debug: {
    /**
     * Open developer tools.
     */
    openDevTools: defineEvent('app').module('debug').event('open-devtools').define<DevToolsOptions | void, void>(),
  },

  /**
   * Settings › Performance. Host-only; computed per request, with no sampler behind it.
   */
  performance: {
    /**
     * Process, thread and event-loop figures since the previous request.
     */
    getReport: defineEvent('app').module('performance').event('get-report').define<void, PerformanceResourceReport>(),

    /**
     * One-shot process tree with per-process thread counts; spawns `ps` once on macOS and Linux.
     */
    getProcessTree: defineEvent('app')
      .module('performance')
      .event('get-process-tree')
      .define<void, PerformanceProcessTreeReport>(),
  },

  /**
   * Security telemetry from the renderer.
   */
  security: {
    /**
     * Report a violation of the renderer's report-only CSP so it reaches the main process log
     * (#689). Fire-and-forget: a dropped report must never disturb the page it came from.
     */
    reportCspViolation: defineEvent('app')
      .module('security')
      .event('report-csp-violation')
      .define<CspViolationReport, void>(),
    /**
     * Report an uncaught component error so it reaches the main process log. Same
     * fire-and-forget contract as the CSP report: a dropped report must never
     * disturb the view that produced it.
     */
    reportComponentError: defineEvent('app')
      .module('security')
      .event('report-component-error')
      .define<RendererComponentErrorReport, void>(),
  },

  /**
   * Build verification events.
   */
  build: {
    /**
     * Get build verification status.
     */
    getVerificationStatus: defineEvent('app')
      .module('build')
      .event('get-verification-status')
      .define<void, BuildVerificationStatus>(),

    /**
     * Historical build verification status request.
     */
    getVerificationStatusLegacy: defineRawEvent<void, BuildVerificationStatus>('build:get-verification-status'),

    /**
     * Build verification status broadcast.
     */
    statusUpdated: defineRawEvent<BuildVerificationStatus, void>('build:verification-status'),
  },

  /**
   * Analytics and metrics events.
   */
  analytics: {
    /**
     * Get aggregated metrics snapshot for a specific window.
     */
    getSnapshot: defineEvent('app')
      .module('analytics')
      .event('get-snapshot')
      .define<AnalyticsSnapshotRequest, AnalyticsSnapshot>(),

    /**
     * Get metrics snapshots within a time range.
     */
    getRange: defineEvent('app')
      .module('analytics')
      .event('get-range')
      .define<AnalyticsRangeRequest, AnalyticsSnapshot[]>(),

    /**
     * Export metrics for a window/range.
     */
    export: defineEvent('app')
      .module('analytics')
      .event('export')
      .define<AnalyticsExportPayload, AnalyticsExportResult>(),

    /**
     * Toggle analytics reporting.
     */
    toggleReporting: defineEvent('app')
      .module('analytics')
      .event('toggle-reporting')
      .define<AnalyticsToggleRequest, { enabled: boolean }>(),

    /**
     * Analytics message center events.
     */
    messages: {
      list: defineEvent('app')
        .module('analytics')
        .event('messages.list')
        .define<AnalyticsMessageListRequest, AnalyticsMessage[]>(),

      mark: defineEvent('app')
        .module('analytics')
        .event('messages.mark')
        .define<AnalyticsMessageUpdateRequest, AnalyticsMessage | null>(),
    },

    /**
     * SDK-level plugin analytics events.
     */
    sdk: {
      trackEvent: defineEvent('app')
        .module('analytics')
        .event('sdk.track-event')
        .define<TrackEventPayload, { ok: true }>(),

      trackDuration: defineEvent('app')
        .module('analytics')
        .event('sdk.track-duration')
        .define<TrackDurationPayload, { ok: true }>(),

      getStats: defineEvent('app')
        .module('analytics')
        .event('sdk.get-stats')
        .define<{ pluginName?: string; pluginVersion?: string }, PluginStats>(),

      getFeatureStats: defineEvent('app')
        .module('analytics')
        .event('sdk.get-feature-stats')
        .define<{ pluginName?: string; pluginVersion?: string; featureId: string }, FeatureStats>(),

      getTopFeatures: defineEvent('app')
        .module('analytics')
        .event('sdk.get-top-features')
        .define<
          { pluginName?: string; pluginVersion?: string; limit?: number },
          Array<{ id: string; count: number }>
        >(),

      incrementCounter: defineEvent('app')
        .module('analytics')
        .event('sdk.increment-counter')
        .define<CounterPayload, { ok: true }>(),

      setGauge: defineEvent('app').module('analytics').event('sdk.set-gauge').define<GaugePayload, { ok: true }>(),

      recordHistogram: defineEvent('app')
        .module('analytics')
        .event('sdk.record-histogram')
        .define<HistogramPayload, { ok: true }>(),
    },
    /**
     * Report renderer performance incidents.
     */
    perfReport: defineEvent('app').module('analytics').event('perf-report').define<RendererPerfReport, void>(),
  },

  /**
   * Local runtime Iconify glyph atlas resolution for dynamic/plugin class icons.
   */
  icon: {
    resolveGlyph: defineEvent('app')
      .module('icon')
      .event('resolve-glyph')
      .define<ResolveIconGlyphRequest, ResolveIconGlyphResponse>(),
  },
} as const
