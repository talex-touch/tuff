/**
 * Sentry Service Module
 *
 * Handles error reporting, analytics, and user tracking with privacy controls
 */

import type { ModuleDestroyContext, ModuleInitContext, ModuleKey } from '@talex-touch/utils'
import type { TelemetryUploadStatsRecord } from './telemetry-upload-stats-store'
import type { CoreBoxFocusTelemetryRecord } from '@talex-touch/utils/core-box/focus-diagnostics'
import { sanitizeCoreBoxFocusRecord } from '@talex-touch/utils/core-box/focus-telemetry'
import fs, { type Dir } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { isProxy } from 'node:util/types'
import * as Sentry from '@sentry/electron/main'
import { StorageList } from '@talex-touch/utils'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import { getTuffTransportMain, SentryEvents } from '@talex-touch/utils/transport/main'
import { app, BrowserWindow } from 'electron'
import { resolveSentryTracesSampleRate } from '@talex-touch/utils/base/sentry-sampling'
import { innerRootPath } from '../../core/precore'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { createLogger } from '../../utils/logger'
import { takeEventLoopLagWindow } from '../../utils/event-loop-lag-window'
import { shouldDowngradeRemoteFailure } from '../../utils/network-log-noise'
import { getAppVersionSafe } from '../../utils/version-util'
import { BaseModule } from '../abstract-base-module'
import { getOrCreateTelemetryClientId } from '../analytics/telemetry-client'
import { getAuthToken } from '../auth'
import { ReportQueueStore } from '../analytics/report-queue-store'
import { databaseModule } from '../database'
import { getNetworkService } from '../network'
import { getRuntimeNexusBaseUrl } from '../nexus/runtime-base'
import { getMainConfig, saveMainConfig, subscribeMainConfig } from '../storage'
import {
  sanitizeTelemetryFailureCode,
  TelemetryUploadStatsStore
} from './telemetry-upload-stats-store'
import { sanitizeNexusTelemetryEvent, sanitizeSentryEvent } from './telemetry-sanitizer'
import { operationalErrorService, type OperationalErrorSinkEvent } from '../observability'

// User type from auth
interface AuthUserSnapshot {
  id: string
  username?: string | null
  emailAddresses?: Array<{ emailAddress: string }>
}

const sentryLog = createLogger('SentryService')
const SENTRY_PERF_TASK_ID = 'sentry.perf.flush'
const SENTRY_NEXUS_TASK_ID = 'sentry.nexus.flush'

const resolveKeyManager = (channel: { keyManager?: unknown }): unknown =>
  channel.keyManager ?? channel

// Sentry DSN
const SENTRY_DSN =
  'https://f8019096132f03a7a66c879a53462a67@o4508024637620224.ingest.us.sentry.io/4510196503871488'
const DEV_DISABLED_SENTRY_INTEGRATIONS = new Set(['ElectronNet', 'ElectronBreadcrumbs'])
const NATIVE_CRASH_DIAGNOSTIC_MAX_FILES = 100

export type NativeCrashDeliveryPhase =
  | 'disabled'
  | 'idle'
  | 'discovered'
  | 'parsed'
  | 'queued'
  | 'sent'
  | 'transport-failed'

export interface NativeCrashDeliveryStatus {
  phase: NativeCrashDeliveryPhase
  pendingAtStartup: number
  pendingAtStartupTruncated: boolean
  discoveredAt: number | null
  parsedAt: number | null
  sentAt: number | null
  statusCode: number | null
  failureCode: string | null
}

function createNativeCrashDeliveryStatus(
  phase: NativeCrashDeliveryPhase
): NativeCrashDeliveryStatus {
  return {
    phase,
    pendingAtStartup: 0,
    pendingAtStartupTruncated: false,
    discoveredAt: null,
    parsedAt: null,
    sentAt: null,
    statusCode: null,
    failureCode: null
  }
}

function countPendingNativeCrashDumps(): { count: number; truncated: boolean } {
  let crashRoot: string
  try {
    crashRoot = app.getPath('crashDumps')
  } catch {
    return { count: 0, truncated: false }
  }
  const directories =
    process.platform === 'win32'
      ? [path.join(crashRoot, 'reports')]
      : process.platform === 'darwin'
        ? [path.join(crashRoot, 'completed'), path.join(crashRoot, 'pending')]
        : [path.join(crashRoot, 'completed')]
  let count = 0
  for (const directory of directories) {
    let handle: Dir | null = null
    try {
      handle = fs.opendirSync(directory)
      while (count < NATIVE_CRASH_DIAGNOSTIC_MAX_FILES) {
        const entry = handle.readSync()
        if (!entry) break
        if (entry.isFile() && entry.name.endsWith('.dmp')) count += 1
      }
      if (count >= NATIVE_CRASH_DIAGNOSTIC_MAX_FILES) {
        return { count, truncated: true }
      }
    } catch {
      // A missing/unreadable directory means no observable dump in that location.
    } finally {
      try {
        handle?.closeSync()
      } catch {
        // Diagnostics never make Sentry initialization fail.
      }
    }
  }
  return { count, truncated: false }
}

export interface SentryConfig {
  enabled: boolean
  anonymous: boolean
}

// Nexus telemetry batch upload settings
const NEXUS_TELEMETRY_BATCH_SIZE = 20
const NEXUS_TELEMETRY_FLUSH_INTERVAL = 60000
const NEXUS_TELEMETRY_OUTBOX_KIND = 'sentry.nexus.batch'
/** The startup report's outbox kind (`startup-analytics.ts`); shares the queue and the consent switch. */
const STARTUP_ANALYTICS_OUTBOX_KIND = 'startup'
const NEXUS_TELEMETRY_OUTBOX_MAX_AGE = 14 * 24 * 60 * 60 * 1000
const NEXUS_TELEMETRY_OUTBOX_MAX_COUNT = 2000
const NEXUS_TELEMETRY_OUTBOX_BACKOFF_BASE_MS = 30_000
const NEXUS_TELEMETRY_OUTBOX_BACKOFF_MAX_MS = 10 * 60_000
const NEXUS_TELEMETRY_STARTUP_GRACE_MS = 45_000
const NEXUS_TELEMETRY_REQUEST_TIMEOUT_MS = 5_000
/** Wall-clock budget for one outbox drain; checked between items, so one more request may follow. */
const NEXUS_TELEMETRY_FLUSH_BUDGET_MS = 8_000
const NEXUS_TELEMETRY_FLUSH_MAX_ITEMS_PER_ROUND = 5
const NEXUS_TELEMETRY_FAILURE_COOLDOWN_BASE_MS = 5 * 60_000
const NEXUS_TELEMETRY_FAILURE_COOLDOWN_MAX_MS = 60 * 60_000
/**
 * The polling task's own bound. Budget plus one in-flight request plus slack: the task has to
 * finish on its own terms. Left at the polling default (30s) it was timed out at 30,002ms with a
 * request still running (packaged profile, 2026-10-06), and the io lane sat on a dead task.
 */
const NEXUS_TELEMETRY_FLUSH_TASK_TIMEOUT_MS =
  NEXUS_TELEMETRY_FLUSH_BUDGET_MS + NEXUS_TELEMETRY_REQUEST_TIMEOUT_MS + 5_000
const SENTRY_SHUTDOWN_GRACE_MS = 1_500

/**
 * One main-process performance event per window. 5 minutes is the reporting cadence, not the
 * sampling rate (the lag monitor samples every 100 ms): 288 events a day per running client
 * instead of 1,440, and every window's figures stay within the sanitizer's 5-minute duration cap.
 */
const PERF_TELEMETRY_WINDOW_MS = 5 * 60_000
/**
 * Version 2: additive event-loop lag counters, main-thread CPU and Long Animation Frames replaced
 * the per-client p95 delay and the requestAnimationFrame jank probe. Nexus reads only v2 fields.
 */
const PERF_TELEMETRY_SCHEMA = 2

type ProcessWithThreadCpu = NodeJS.Process & { threadCpuUsage?: () => NodeJS.CpuUsage }

/** The calling thread's own CPU; Electron's main thread runs both Node's and Chromium's loops. */
function readThreadCpuUsage(): NodeJS.CpuUsage | null {
  const threadCpuUsage = (process as ProcessWithThreadCpu).threadCpuUsage
  return threadCpuUsage ? threadCpuUsage.call(process) : null
}

interface NexusTelemetryEvent {
  eventType: 'search' | 'visit' | 'error' | 'feature_use' | 'performance'
  clientId?: string
  userId?: string
  deviceFingerprint?: string
  platform?: string
  version?: string
  region?: string
  searchQuery?: string
  searchDurationMs?: number
  searchResultCount?: number
  providerTimings?: Record<string, number>
  inputTypes?: string[]
  metadata?: Record<string, unknown>
  isAnonymous: boolean
}

type LogMetaPrimitive = string | number | boolean | null | undefined

function stableTelemetryFailureCode(error: unknown, fallback: string): string {
  try {
    if (typeof error !== 'object' || error === null || isProxy(error)) return fallback
    const descriptor = Object.getOwnPropertyDescriptor(error, 'code')
    const code = descriptor && 'value' in descriptor ? descriptor.value : undefined
    return typeof code === 'string' && /^[A-Za-z][A-Za-z0-9_:-]{0,63}$/.test(code) ? code : fallback
  } catch {
    return fallback
  }
}

function toLogMeta(meta?: Record<string, unknown>): Record<string, LogMetaPrimitive> | undefined {
  if (!meta) return undefined
  const normalized: Record<string, LogMetaPrimitive> = {}
  for (const key of ['count', 'status'] as const) {
    const value = meta[key]
    if (typeof value === 'number' && Number.isFinite(value)) normalized[key] = value
  }
  const code = meta.code
  if (typeof code === 'string' && /^[A-Za-z][A-Za-z0-9_:-]{0,63}$/.test(code)) {
    normalized.code = code
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined
}

function shouldDowngradeTelemetryFailure(message: string, meta?: Record<string, unknown>): boolean {
  const parts: unknown[] = [message]
  const error = meta?.error
  parts.push(error)
  const url = meta?.url
  parts.push(url)
  return shouldDowngradeRemoteFailure(...parts)
}

/**
 * Get environment context (always included)
 */
function getEnvironmentContext(): Record<string, unknown> {
  const buildType = process.env.BUILD_TYPE || 'release'
  const isDev = !app.isPackaged
  const channel = isDev ? 'dev' : buildType

  return {
    version: getAppVersionSafe(),
    buildType,
    channel,
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    isPackaged: app.isPackaged,
    buildTimestamp: Date.now()
  }
}

const TELEMETRY_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/

function resolveBatchOutboxIdempotencyKey(
  itemId: number,
  metadata: Record<string, unknown> | undefined,
  events: unknown[]
): string {
  const existing =
    typeof metadata?.idempotencyKey === 'string' ? metadata.idempotencyKey.trim() : ''
  if (TELEMETRY_IDEMPOTENCY_KEY_PATTERN.test(existing)) {
    return existing
  }
  const digest = createHash('sha256').update(JSON.stringify(events)).digest('hex').slice(0, 24)
  return `sentry:outbox:${itemId}:${digest}`
}

function isCompleteTelemetryAckResponse(rawData: unknown): boolean {
  if (rawData === undefined || rawData === null || rawData === '') {
    return true
  }
  if (typeof rawData === 'string') {
    const trimmed = rawData.trim()
    if (!trimmed) return true
    try {
      const parsed = JSON.parse(trimmed) as unknown
      return (
        !!parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        (parsed as { success?: unknown }).success === true
      )
    } catch {
      return false
    }
  }
  if (typeof rawData === 'object' && !Array.isArray(rawData)) {
    return (rawData as { success?: unknown }).success === true
  }
  return false
}

/** True when at least one queued event was stamped non-anonymous at queue time. */
function batchRequestsAttribution(events: unknown[]): boolean {
  return events.some(
    (event) =>
      !!event &&
      typeof event === 'object' &&
      (event as { isAnonymous?: unknown }).isAnonymous === false
  )
}

/** The signed-in account's access token, or null; never throws into the upload path. */
function readAttributionToken(): string | null {
  try {
    const token = getAuthToken()
    if (typeof token !== 'string') return null
    const trimmed = token.trim().replace(/^Bearer\s+/i, '')
    return trimmed || null
  } catch {
    return null
  }
}

function resolveTelemetryApiBase(): string {
  return getRuntimeNexusBaseUrl()
}

function resolveTelemetryBatchEndpoint(): string {
  return `${resolveTelemetryApiBase()}/api/telemetry/batch`
}

/**
 * Sentry Service Module
 */
export class SentryServiceModule extends BaseModule {
  static key: symbol = Symbol.for('SentryService')
  name: ModuleKey = SentryServiceModule.key

  private config: SentryConfig = { enabled: false, anonymous: false }
  private clientId: string | null = null
  private currentUserId: string | null = null
  private authUser: AuthUserSnapshot | null = null
  private searchCount = 0
  private isInitialized = false
  private destroying = false
  /** Detached in `onDestroy`; a late storage push must not re-arm teardown work. */
  private configUnsubscribe: (() => void) | null = null
  private nativeCrashDelivery = createNativeCrashDeliveryStatus('disabled')
  private disposeNativeCrashTransportHook: (() => void) | null = null

  private nexusTelemetryBuffer: NexusTelemetryEvent[] = []
  private lastNexusUploadTime: number | null = null
  private totalNexusUploads = 0
  private failedNexusUploads = 0
  private telemetryCooldownUntil: number | null = null
  private consecutiveTelemetryFailures = 0
  private lastTelemetryFailureAt: number | null = null
  private lastTelemetryFailureMessage: string | null = null
  private telemetryStatsStore: TelemetryUploadStatsStore | null = null
  private reportQueueStore: ReportQueueStore | null = null
  private telemetryStatsPersistTimer: NodeJS.Timeout | null = null
  private telemetryStatsHydratePromise: Promise<void> | null = null

  private perfWindow: { startedAt: number; cpu: NodeJS.CpuUsage | null } | null = null
  private unresponsiveAt = new Map<number, number>()
  private unresponsiveStats = { count: 0, totalMs: 0, maxMs: 0 }
  private windowPerfListenersReady = false
  /** Undo for everything ensureWindowPerformanceListeners attaches; drained with the latch. */
  private windowPerfDisposers: Array<() => void> = []
  private readonly pollingService = PollingService.getInstance()

  private preInitAttempted = false
  private disposeOperationalDetailSink: (() => void) | null = null
  private disposeOperationalAggregateSink: (() => void) | null = null

  constructor() {
    super(SentryServiceModule.key)
  }

  /**
   * Pre-initialize Sentry before Electron `ready` (required by @sentry/electron).
   *
   * NOTE: This should be called from the main entry before `app.whenReady()`.
   */
  preInitBeforeReady(): void {
    if (this.preInitAttempted) return
    this.preInitAttempted = true

    // Best-effort: load persisted config without relying on StorageModule.
    try {
      const configPath = path.join(innerRootPath, 'modules', 'config', 'sentry-config.json')
      if (fs.existsSync(configPath)) {
        const raw = fs.readFileSync(configPath, 'utf8')
        const parsed = JSON.parse(raw) as Partial<SentryConfig>
        this.config = {
          enabled: parsed?.enabled ?? true,
          anonymous: parsed?.anonymous ?? false
        }
      } else {
        this.config = { enabled: true, anonymous: false }
      }
    } catch {
      sentryLog.warn('Failed to pre-load Sentry config, using defaults', {
        meta: { code: 'SENTRY_CONFIG_PRELOAD_FAILED' }
      })
      this.config = { enabled: true, anonymous: false }
    }

    if (!this.config.enabled) {
      operationalErrorService.disableDetailDelivery()
      return
    }

    this.initializeSentry()
  }

  async onInit(ctx: ModuleInitContext<TalexEvents>): Promise<void> {
    this.destroying = false
    sentryLog.info('Initializing Sentry service')

    // Load configuration
    this.loadConfig()

    this.clientId = getOrCreateTelemetryClientId()

    this.scheduleTelemetryStatsHydration()
    this.bindOperationalAggregateSink()

    // Initialize Sentry if enabled
    if (this.config.enabled) {
      operationalErrorService.enableDetailDelivery()
      if (!this.isInitialized) {
        this.initializeSentry()
      } else {
        this.updateUserContext()
        Sentry.setContext('environment', getEnvironmentContext())
        this.bindOperationalDetailSink()
      }
    } else {
      if (this.isInitialized) this.shutdownSentry()
      else operationalErrorService.disableDetailDelivery()
      sentryLog.info('Sentry is disabled by configuration')
    }

    this.setupIPCChannels(ctx)

    try {
      // Re-init replaces the previous subscription instead of stacking a second callback on the
      // same storage channel: teardown detaches it, so only the current one stays live.
      this.configUnsubscribe?.()
      this.configUnsubscribe = subscribeMainConfig(StorageList.SENTRY_CONFIG, (data) => {
        const cfg = data as Partial<SentryConfig>
        this.saveConfig(cfg)
      })
    } catch {
      this.configUnsubscribe = null
      sentryLog.warn('Failed to subscribe sentry-config changes', {
        meta: { code: 'SENTRY_CONFIG_SUBSCRIBE_FAILED' }
      })
    }

    this.syncPerformanceMonitors()
  }

  /**
   * Setup IPC channels for user context updates
   */
  private setupIPCChannels(ctx: ModuleInitContext<TalexEvents>): void {
    const runtime = resolveMainRuntime(ctx, 'SentryServiceModule.onInit')
    const keyManager = resolveKeyManager(runtime.channel as { keyManager?: unknown })
    const transport = getTuffTransportMain(runtime.channel, keyManager)

    // Listen for user context updates from renderer
    transport.on(SentryEvents.api.updateUser, (payload) => {
      if (payload && typeof payload === 'object') {
        const user = (payload.user as AuthUserSnapshot | null) || null
        this.updateUserContext(user)
      }
    })

    // Expose config getter
    transport.on(SentryEvents.api.getConfig, () => {
      return this.getConfig()
    })

    transport.on(SentryEvents.api.getSearchCount, () => {
      return this.getSearchCountFromDb()
    })

    transport.on(SentryEvents.api.getTelemetryStats, () => {
      return this.getTelemetryStatsFromDb()
    })

    transport.on(SentryEvents.api.recordPerformance, (payload) => {
      this.recordRendererPerformance(payload)
      return { success: true }
    })
  }

  async onDestroy(ctx: ModuleDestroyContext<TalexEvents>): Promise<void> {
    // The partial performance window is queued while telemetry is still accepted; the outbox
    // write below persists it and the next launch uploads it, like the rest of the buffer.
    this.flushPerformanceMetrics()
    // Later module unloads still emit telemetry. Stop accepting it before any await,
    // then persist the already accepted buffer while Storage/Database are still live.
    this.destroying = true
    this.detachTelemetryProducers()
    if (this.isInitialized) {
      await this.waitForShutdownGrace(ctx?.appClosing === true)
    }
    this.disposeNativeCrashTransportHook?.()
    this.disposeNativeCrashTransportHook = null

    this.disposeOperationalErrorSinks()
    await this.stopNexusTelemetryTimer({ uploadOutbox: ctx?.appClosing !== true })
    this.stopPerformanceMonitors()
    await this.flushTelemetryStats()
  }

  /** Stop event subscriptions and timers before draining accepted telemetry. */
  private detachTelemetryProducers(): void {
    if (this.pollingService.isRegistered(SENTRY_NEXUS_TASK_ID)) {
      this.pollingService.unregister(SENTRY_NEXUS_TASK_ID)
    }
    if (this.telemetryStatsPersistTimer) {
      clearTimeout(this.telemetryStatsPersistTimer)
      this.telemetryStatsPersistTimer = null
    }
    this.configUnsubscribe?.()
    this.configUnsubscribe = null
  }

  /**
   * Load configuration from storage
   */
  private loadConfig(): void {
    try {
      const config = getMainConfig(StorageList.SENTRY_CONFIG) as Partial<SentryConfig> | undefined
      this.config = {
        enabled: config?.enabled ?? true,
        anonymous: config?.anonymous ?? false
      }
      sentryLog.debug('Loaded Sentry config', {
        meta: {
          enabled: this.config.enabled,
          anonymous: this.config.anonymous,
          effectiveAnonymous: this.resolveEffectiveAnonymous()
        }
      })
    } catch {
      sentryLog.warn('Failed to load Sentry config, using defaults', {
        meta: { code: 'SENTRY_CONFIG_LOAD_FAILED' }
      })
      this.config = { enabled: true, anonymous: false }
    }
  }

  private getTelemetryStatsStore(): TelemetryUploadStatsStore | null {
    if (this.telemetryStatsStore) return this.telemetryStatsStore
    try {
      this.telemetryStatsStore = new TelemetryUploadStatsStore({
        auxDb: databaseModule.getAuxDb(),
        coreDb: databaseModule.getDb(),
        // Live resolution: this store is often constructed during startup,
        // before the background aux init completes (R3 stale-capture defect).
        resolveAuxDb: () => ({ db: databaseModule.getAuxDb(), isAux: databaseModule.isAuxReady() })
      })
      return this.telemetryStatsStore
    } catch {
      return null
    }
  }

  async clearTelemetryFailureBeforeForPrivacy(
    cutoffMs: number,
    maxRows: number,
    signal?: AbortSignal
  ): Promise<number> {
    const store = this.getTelemetryStatsStore()
    if (!store) throw new Error('PRIVACY_TELEMETRY_STORE_UNAVAILABLE')
    return await store.clearFailureBefore(cutoffMs, maxRows, signal)
  }

  private getReportQueueStore(): ReportQueueStore | null {
    if (this.reportQueueStore) return this.reportQueueStore
    try {
      this.reportQueueStore = new ReportQueueStore({
        auxDb: databaseModule.getAuxDb(),
        coreDb: databaseModule.getDb(),
        resolveAuxDb: () => ({ db: databaseModule.getAuxDb(), isAux: databaseModule.isAuxReady() })
      })
      return this.reportQueueStore
    } catch {
      return null
    }
  }

  private getOutboxBackoffMs(retryCount: number): number {
    const exponent = Math.min(10, Math.max(0, retryCount))
    return Math.min(
      NEXUS_TELEMETRY_OUTBOX_BACKOFF_MAX_MS,
      NEXUS_TELEMETRY_OUTBOX_BACKOFF_BASE_MS * 2 ** exponent
    )
  }

  private async waitForShutdownGrace(appClosing: boolean): Promise<void> {
    if (!appClosing) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      return
    }

    await new Promise((resolve) => setTimeout(resolve, SENTRY_SHUTDOWN_GRACE_MS))
    this.shutdownSentry()
  }

  private isOutboxItemDue(item: { retryCount: number; lastAttemptAt?: number }): boolean {
    if (!item.lastAttemptAt) return true
    return Date.now() - item.lastAttemptAt >= this.getOutboxBackoffMs(item.retryCount)
  }

  private readOutboxPayloadKind(payload: Record<string, unknown>): string | null {
    if (!payload || typeof payload !== 'object') return null
    const metadata =
      payload.metadata && typeof payload.metadata === 'object'
        ? (payload.metadata as Record<string, unknown>)
        : null
    return typeof metadata?.kind === 'string' ? metadata.kind : null
  }

  private isNexusBatchPayload(payload: Record<string, unknown>): boolean {
    // analytics_report_queue is shared by startup analytics and sentry telemetry.
    // Keep strict kind filtering to avoid cross-consuming unrelated outbox records.
    return this.readOutboxPayloadKind(payload) === NEXUS_TELEMETRY_OUTBOX_KIND
  }

  /**
   * Every outbox row the telemetry switch covers.
   *
   * The startup report shares this queue under its own kind and is gated by the same consent, so
   * an opt-out has to take its queued rows too; filtering on our own kind alone left them to upload
   * on the next launch.
   */
  private isConsentGatedOutboxPayload(payload: Record<string, unknown>): boolean {
    const kind = this.readOutboxPayloadKind(payload)
    return kind === NEXUS_TELEMETRY_OUTBOX_KIND || kind === STARTUP_ANALYTICS_OUTBOX_KIND
  }

  private async discardQueuedNexusTelemetryOutbox(): Promise<void> {
    const store = this.getReportQueueStore()
    if (!store) return

    try {
      const queued = await store.list()
      const telemetryItems = queued.filter((item) => this.isConsentGatedOutboxPayload(item.payload))
      await Promise.allSettled(telemetryItems.map((item) => store.remove(item.id)))
    } catch (error) {
      this.recordTelemetryFailure('Telemetry outbox discard failed', {
        code: stableTelemetryFailureCode(error, 'TELEMETRY_OUTBOX_DISCARD_FAILED')
      })
    }
  }

  private schedulePersistTelemetryStats(): void {
    // No late queue after destroy: the teardown flush below is the last write, and arming a
    // timer here would outlive the storage it is meant to write to.
    if (this.destroying) return
    if (this.telemetryStatsPersistTimer) return
    this.telemetryStatsPersistTimer = setTimeout(() => {
      this.telemetryStatsPersistTimer = null
      void this.persistTelemetryStats()
    }, 1500)
  }

  private async waitForTelemetryStatsHydration(): Promise<void> {
    if (this.telemetryStatsHydratePromise) {
      try {
        await this.telemetryStatsHydratePromise
      } catch {
        // Hydration failures are already logged by hydrateTelemetryStats.
      }
    }
  }

  private async flushTelemetryStats(): Promise<void> {
    await this.waitForTelemetryStatsHydration()

    if (this.telemetryStatsPersistTimer) {
      clearTimeout(this.telemetryStatsPersistTimer)
      this.telemetryStatsPersistTimer = null
    }
    await this.persistTelemetryStats()
  }

  private scheduleTelemetryStatsHydration(): void {
    if (this.telemetryStatsHydratePromise) return
    const startedAt = performance.now()
    const baseline = this.telemetryStatsSnapshot()
    this.telemetryStatsHydratePromise = this.hydrateTelemetryStats(baseline).finally(() => {
      sentryLog.debug('Telemetry upload stats hydration finished', {
        meta: { durationMs: Math.round(performance.now() - startedAt) }
      })
    })
  }

  private async persistTelemetryStats(): Promise<void> {
    await this.waitForTelemetryStatsHydration()

    const store = this.getTelemetryStatsStore()
    if (!store) return
    try {
      await store.upsert({
        searchCount: this.searchCount,
        totalUploads: this.totalNexusUploads,
        failedUploads: this.failedNexusUploads,
        lastUploadTime: this.lastNexusUploadTime,
        lastFailureAt: this.lastTelemetryFailureAt,
        lastFailureMessage: this.lastTelemetryFailureMessage,
        updatedAt: Date.now()
      })
    } catch {
      sentryLog.debug('Failed to persist telemetry upload stats', {
        meta: { code: 'TELEMETRY_STATS_PERSIST_FAILED' }
      })
    }
  }

  private applyHydratedTelemetryStats(
    record: TelemetryUploadStatsRecord,
    baseline: TelemetryUploadStatsRecord
  ): void {
    this.searchCount =
      Math.max(record.searchCount, baseline.searchCount) +
      Math.max(0, this.searchCount - baseline.searchCount)
    this.totalNexusUploads =
      Math.max(record.totalUploads, baseline.totalUploads) +
      Math.max(0, this.totalNexusUploads - baseline.totalUploads)
    this.failedNexusUploads =
      Math.max(record.failedUploads, baseline.failedUploads) +
      Math.max(0, this.failedNexusUploads - baseline.failedUploads)
    this.lastNexusUploadTime =
      Math.max(this.lastNexusUploadTime ?? 0, record.lastUploadTime ?? 0) || null

    if (
      record.lastFailureAt !== null &&
      (this.lastTelemetryFailureAt === null || record.lastFailureAt > this.lastTelemetryFailureAt)
    ) {
      this.lastTelemetryFailureAt = record.lastFailureAt
      this.lastTelemetryFailureMessage = record.lastFailureMessage
    } else if (
      record.lastFailureAt === this.lastTelemetryFailureAt &&
      !this.lastTelemetryFailureMessage
    ) {
      this.lastTelemetryFailureMessage = record.lastFailureMessage
    }
  }

  private async hydrateTelemetryStats(baseline: TelemetryUploadStatsRecord): Promise<void> {
    const store = this.getTelemetryStatsStore()
    if (!store) return
    try {
      const record = await store.get()
      if (!record) return
      this.applyHydratedTelemetryStats(record, baseline)
    } catch {
      sentryLog.warn('Failed to hydrate telemetry upload stats', {
        meta: { code: 'TELEMETRY_STATS_HYDRATE_FAILED' }
      })
    }
  }

  /**
   * Save configuration to storage
   */
  saveConfig(config: Partial<SentryConfig>): void {
    const nextConfig: SentryConfig = {
      enabled: config.enabled ?? this.config.enabled,
      anonymous: config.anonymous ?? this.config.anonymous
    }
    const enabledChanged = nextConfig.enabled !== this.config.enabled
    const anonymousChanged = nextConfig.anonymous !== this.config.anonymous
    if (!enabledChanged && !anonymousChanged) {
      return
    }

    this.config = nextConfig
    saveMainConfig(StorageList.SENTRY_CONFIG, this.config)
    sentryLog.info('Saved Sentry config', {
      meta: {
        enabled: this.config.enabled,
        anonymous: this.config.anonymous,
        effectiveAnonymous: this.resolveEffectiveAnonymous()
      }
    })

    if (enabledChanged) {
      if (this.config.enabled && !this.isInitialized) {
        this.initializeSentry()
      } else if (!this.config.enabled) {
        this.nexusTelemetryBuffer = []
        void this.discardQueuedNexusTelemetryOutbox()
        if (this.isInitialized) {
          this.shutdownSentry()
        }
      }

      this.syncPerformanceMonitors()
    }

    if (anonymousChanged && this.isInitialized) {
      this.updateUserContext()
    }
  }

  private syncPerformanceMonitors(): void {
    if (this.config.enabled) {
      this.startPerformanceMonitors()
    } else {
      this.stopPerformanceMonitors()
    }
  }

  private startPerformanceMonitors(): void {
    // A late config change during teardown must not re-arm the perf flush timer.
    if (this.destroying) return
    if (this.pollingService.isRegistered(SENTRY_PERF_TASK_ID)) return

    this.ensureWindowPerformanceListeners()

    this.beginPerformanceWindow()

    const flushIntervalMs = PERF_TELEMETRY_WINDOW_MS
    this.pollingService.register(SENTRY_PERF_TASK_ID, () => this.flushPerformanceMetrics(), {
      interval: flushIntervalMs,
      unit: 'milliseconds',
      lane: 'maintenance',
      backpressure: 'coalesce',
      dedupeKey: SENTRY_PERF_TASK_ID,
      maxInFlight: 1,
      timeoutMs: 10_000,
      jitterMs: 300
    })
    this.pollingService.start()
  }

  private stopPerformanceMonitors(): void {
    this.pollingService.unregister(SENTRY_PERF_TASK_ID)
    this.perfWindow = null
    this.detachWindowPerformanceListeners()
    this.unresponsiveAt.clear()
    this.unresponsiveStats = { count: 0, totalMs: 0, maxMs: 0 }
  }

  /**
   * Remove the window listeners and clear the latch together.
   *
   * The two used to drift: teardown left both in place, so a re-init early-returned out of
   * ensureWindowPerformanceListeners and never re-ran its `getAllWindows()` loop. Windows that
   * already existed stopped being watched while the leaked app-level listener kept attaching
   * three more handlers to every new one (#534).
   *
   * Lives here rather than in onDestroy because startPerformanceMonitors is what attaches, and
   * this is its partner — which also covers disabling telemetry through config, where the
   * listeners previously stayed attached for the rest of the process.
   */
  private detachWindowPerformanceListeners(): void {
    for (const dispose of this.windowPerfDisposers.splice(0)) {
      try {
        dispose()
      } catch {
        sentryLog.debug('Failed to detach a window performance listener', {
          meta: { code: 'SENTRY_PERF_LISTENER_DETACH_FAILED' }
        })
      }
    }
    this.windowPerfListenersReady = false
  }

  private ensureWindowPerformanceListeners(): void {
    if (this.windowPerfListenersReady) return
    this.windowPerfListenersReady = true

    const attach = (win: BrowserWindow) => {
      const wcId = win.webContents.id

      const onUnresponsive = (): void => {
        this.unresponsiveAt.set(wcId, Date.now())
      }

      const onResponsive = (): void => {
        const startedAt = this.unresponsiveAt.get(wcId)
        if (!startedAt) return
        this.unresponsiveAt.delete(wcId)
        const durationMs = Math.max(0, Date.now() - startedAt)
        this.unresponsiveStats.count += 1
        this.unresponsiveStats.totalMs += durationMs
        this.unresponsiveStats.maxMs = Math.max(this.unresponsiveStats.maxMs, durationMs)
      }

      const onClosed = (): void => {
        this.unresponsiveAt.delete(wcId)
      }

      win.on('unresponsive', onUnresponsive)
      win.on('responsive', onResponsive)
      win.on('closed', onClosed)

      this.windowPerfDisposers.push(() => {
        // A window that has already closed is destroyed, and removing listeners from it throws.
        if (win.isDestroyed?.()) return
        win.off('unresponsive', onUnresponsive)
        win.off('responsive', onResponsive)
        win.off('closed', onClosed)
      })
    }

    const onWindowCreated = (_event: unknown, win: BrowserWindow): void => {
      attach(win)
    }

    app.on('browser-window-created', onWindowCreated)
    this.windowPerfDisposers.push(() => app.off('browser-window-created', onWindowCreated))

    for (const win of BrowserWindow.getAllWindows()) {
      attach(win)
    }
  }

  /** Starts a window: lag recorded while telemetry was off is not this window's. */
  private beginPerformanceWindow(): void {
    takeEventLoopLagWindow()
    this.perfWindow = { startedAt: Date.now(), cpu: readThreadCpuUsage() }
  }

  private flushPerformanceMetrics(): void {
    const window = this.perfWindow
    if (!window) return
    const lag = takeEventLoopLagWindow()
    const cpu = readThreadCpuUsage()
    const now = Date.now()
    this.perfWindow = { startedAt: now, cpu }

    const metadata: Record<string, unknown> = {
      perfSource: 'main',
      perfSchema: PERF_TELEMETRY_SCHEMA,
      windowMs: Math.min(now - window.startedAt, PERF_TELEMETRY_WINDOW_MS)
    }

    if (lag.samples > 0) {
      metadata.eventLoopLagSamples = lag.samples
      metadata.eventLoopLagOver50Count = lag.over50
      metadata.eventLoopLagOver100Count = lag.over100
      metadata.eventLoopLagOver250Count = lag.over250
      metadata.eventLoopLagOver1000Count = lag.over1000
      metadata.eventLoopLagTotalMs = Math.round(lag.totalMs)
      metadata.eventLoopLagMaxMs = Math.round(lag.maxMs)
      if (cpu && window.cpu) {
        const usedMicros = cpu.user - window.cpu.user + (cpu.system - window.cpu.system)
        metadata.mainThreadCpuMs = Math.max(0, Math.round(usedMicros / 1000))
      }
    }

    if (this.unresponsiveStats.count > 0) {
      metadata.unresponsiveCount = this.unresponsiveStats.count
      metadata.unresponsiveTotalMs = Math.round(this.unresponsiveStats.totalMs)
      metadata.unresponsiveMaxMs = Math.round(this.unresponsiveStats.maxMs)
      this.unresponsiveStats = { count: 0, totalMs: 0, maxMs: 0 }
    }

    if (lag.samples === 0 && metadata.unresponsiveCount === undefined) return

    this.queueNexusTelemetry({
      eventType: 'performance',
      metadata
    })
  }

  private recordRendererPerformance(payload: unknown): void {
    if (!payload || typeof payload !== 'object') return

    const data = payload as Record<string, unknown>
    const pickMs = (key: string): number | undefined => {
      const value = data[key]
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
      return Math.min(Math.round(value), 60 * 60 * 1000)
    }
    const pickCount = (key: string): number | undefined => {
      const value = data[key]
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
      return Math.min(Math.round(value), 1_000_000)
    }

    const metadata: Record<string, unknown> = {
      perfSource: 'renderer',
      perfSchema: PERF_TELEMETRY_SCHEMA
    }
    for (const key of [
      'longTaskTotalMs',
      'longTaskMaxMs',
      'longAnimationFrameTotalMs',
      'longAnimationFrameMaxMs'
    ]) {
      const value = pickMs(key)
      if (value !== undefined) metadata[key] = value
    }
    for (const key of ['longTaskCount', 'longAnimationFrameCount']) {
      const value = pickCount(key)
      if (value !== undefined) metadata[key] = value
    }

    const hasPayload = Object.keys(metadata).length > 2
    if (!hasPayload) return

    this.queueNexusTelemetry({ eventType: 'performance', metadata })
  }

  /**
   * Get current configuration
   */
  getConfig(): SentryConfig {
    return {
      ...this.config,
      anonymous: this.resolveEffectiveAnonymous()
    }
  }

  /**
   * Initialize Sentry
   */
  private resetNativeCrashDeliveryStatus(): void {
    const pending = countPendingNativeCrashDumps()
    const discoveredAt = pending.count > 0 ? Date.now() : null
    this.nativeCrashDelivery = {
      ...createNativeCrashDeliveryStatus(pending.count > 0 ? 'discovered' : 'idle'),
      pendingAtStartup: pending.count,
      pendingAtStartupTruncated: pending.truncated,
      discoveredAt
    }
    sentryLog.info('Native crash delivery discovery completed', {
      meta: {
        phase: this.nativeCrashDelivery.phase,
        pending: pending.count,
        truncated: pending.truncated
      }
    })
  }

  private markNativeCrashParsed(): void {
    const now = Date.now()
    this.nativeCrashDelivery = {
      ...this.nativeCrashDelivery,
      phase: 'parsed',
      discoveredAt: this.nativeCrashDelivery.discoveredAt ?? now,
      parsedAt: now,
      sentAt: null,
      statusCode: null,
      failureCode: null
    }
    sentryLog.info('Native crash minidump parsed', { meta: { phase: 'parsed' } })
  }

  private markNativeCrashTransport(statusCode?: number): void {
    const queued = statusCode === undefined
    const successful = !queued && statusCode >= 200 && statusCode < 300
    const now = Date.now()
    this.nativeCrashDelivery = {
      ...this.nativeCrashDelivery,
      phase: queued ? 'queued' : successful ? 'sent' : 'transport-failed',
      discoveredAt: this.nativeCrashDelivery.discoveredAt ?? now,
      parsedAt: this.nativeCrashDelivery.parsedAt ?? now,
      sentAt: successful ? now : null,
      statusCode: statusCode ?? null,
      failureCode: successful
        ? null
        : queued
          ? 'SENTRY_NATIVE_TRANSPORT_QUEUED'
          : `SENTRY_NATIVE_TRANSPORT_HTTP_${statusCode}`
    }
    const metadata = {
      phase: this.nativeCrashDelivery.phase,
      statusCode: this.nativeCrashDelivery.statusCode,
      failureCode: this.nativeCrashDelivery.failureCode
    }
    if (successful) sentryLog.info('Native crash event transport completed', { meta: metadata })
    else if (queued)
      sentryLog.warn('Native crash event queued by offline transport', { meta: metadata })
    else sentryLog.warn('Native crash event transport failed', { meta: metadata })
  }

  private initializeSentry(): void {
    if (this.isInitialized) {
      return
    }

    this.resetNativeCrashDeliveryStatus()
    this.disposeNativeCrashTransportHook?.()
    this.disposeNativeCrashTransportHook = null
    try {
      const isDevelopmentRuntime = !app.isPackaged || process.env.NODE_ENV === 'development'
      Sentry.init({
        dsn: SENTRY_DSN,
        environment: process.env.BUILD_TYPE || (app.isPackaged ? 'production' : 'development'),
        // Release information
        release: `${getAppVersionSafe()}@${process.env.BUILD_TYPE || 'release'}`,
        // Sample rate for performance monitoring. isDevelopmentRuntime is computed just above and
        // was already branching `environment`; sampling now uses it too (#799).
        tracesSampleRate: resolveSentryTracesSampleRate({
          isDevelopment: isDevelopmentRuntime,
          override: process.env.TUFF_SENTRY_TRACES_SAMPLE_RATE
        }),
        // Before send hook to filter sensitive data
        beforeSend: (event) => {
          if (event.platform === 'native') this.markNativeCrashParsed()
          event.contexts = {
            ...event.contexts,
            environment: getEnvironmentContext()
          }

          return sanitizeSentryEvent(event)
        },
        // Breadcrumbs are removed before upload. Drop them at collection time too so the
        // Electron SDK cannot persist console payload previews in its local scope cache.
        beforeBreadcrumb() {
          return null
        },
        ...(isDevelopmentRuntime
          ? {
              integrations(defaultIntegrations) {
                return defaultIntegrations.filter(
                  (integration) => !DEV_DISABLED_SENTRY_INTEGRATIONS.has(integration.name)
                )
              }
            }
          : {})
        // Error handling is done by Sentry automatically
      })
      const client = Sentry.getClient()
      this.disposeNativeCrashTransportHook =
        client?.on('afterSendEvent', (event, response) => {
          if (event.platform === 'native') this.markNativeCrashTransport(response.statusCode)
        }) ?? null
      this.isInitialized = true
      this.bindOperationalDetailSink()

      // Set initial user context
      this.updateUserContext()

      // Set environment context
      Sentry.setContext('environment', getEnvironmentContext())

      // Setup global error handlers
      this.setupErrorHandlers()

      sentryLog.success('Sentry initialized', {
        meta: {
          environment: process.env.BUILD_TYPE || (app.isPackaged ? 'production' : 'development'),
          anonymous: this.config.anonymous,
          effectiveAnonymous: this.resolveEffectiveAnonymous()
        }
      })
    } catch {
      sentryLog.error('Failed to initialize Sentry', {
        meta: { code: 'SENTRY_INITIALIZE_FAILED' }
      })
    }
  }

  /**
   * Shutdown Sentry
   */
  private shutdownSentry(): void {
    if (!this.isInitialized) {
      return
    }
    const client = Sentry.getClient()
    if (client) client.getOptions().enabled = false
    this.disposeNativeCrashTransportHook?.()
    this.disposeNativeCrashTransportHook = null
    this.nativeCrashDelivery = createNativeCrashDeliveryStatus('disabled')
    this.disposeOperationalDetailSink?.()
    this.disposeOperationalDetailSink = null
    operationalErrorService.disableDetailDelivery()

    // Note: Sentry Electron main process doesn't have close method
    // Just mark as uninitialized
    this.isInitialized = false
    sentryLog.info('Sentry shutdown')
  }

  /**
   * Setup global error handlers
   */
  private setupErrorHandlers(): void {
    // Uncaught exceptions are handled by Sentry integration
    // Unhandled rejections are handled by Sentry integration

    // Log that handlers are set up
    sentryLog.debug('Global error handlers setup complete')
  }

  private bindOperationalDetailSink(): void {
    this.disposeOperationalDetailSink?.()
    this.disposeOperationalDetailSink = operationalErrorService.attachDetailSink((event) => {
      this.captureOperationalError(event)
    })
  }

  private bindOperationalAggregateSink(): void {
    this.disposeOperationalAggregateSink?.()
    this.disposeOperationalAggregateSink = operationalErrorService.attachAggregateSink(
      ({ report }) => {
        this.queueNexusTelemetry({
          eventType: 'error',
          metadata: {
            kind: 'operational-error',
            domain: report.domain,
            operation: report.operation,
            code: report.code,
            severity: report.severity,
            userImpact: report.userImpact,
            retryable: report.retryable,
            ...report.context,
            occurrenceCount: report.occurrenceCount
          }
        })
      }
    )
  }

  private disposeOperationalErrorSinks(): void {
    this.disposeOperationalDetailSink?.()
    this.disposeOperationalAggregateSink?.()
    this.disposeOperationalDetailSink = null
    this.disposeOperationalAggregateSink = null
  }

  private captureOperationalError({ report, error }: OperationalErrorSinkEvent): void {
    if (!this.config.enabled || !this.isInitialized) return

    Sentry.withScope((scope) => {
      scope.setFingerprint(['operational', report.domain, report.operation, report.code])
      scope.setTag('operational.domain', report.domain)
      scope.setTag('operational.operation', report.operation)
      scope.setTag('operational.code', report.code)
      scope.setTag('operational.retryable', String(report.retryable))
      scope.setTag('operational.user_impact', report.userImpact)
      scope.setContext('operational', {
        reportId: report.id,
        occurrenceCount: report.occurrenceCount,
        ...report.context
      })
      scope.setContext('environment', getEnvironmentContext())
      Sentry.captureException(error)
    })
  }

  /**
   * Update user context based on authentication and privacy settings
   */
  private resolveEffectiveAnonymous(): boolean {
    return this.config.anonymous && !!this.authUser?.id
  }

  updateUserContext(user?: AuthUserSnapshot | null): void {
    if (user !== undefined) {
      this.authUser = user?.id ? user : null
    }

    const effectiveAnonymous = this.resolveEffectiveAnonymous()

    if (effectiveAnonymous) {
      this.currentUserId = null
      if (this.isInitialized) {
        Sentry.setUser(null)
        sentryLog.debug('User context cleared (anonymous mode)')
      }
      return
    }

    if (this.authUser?.id) {
      this.currentUserId = this.authUser.id

      if (!this.isInitialized) return

      Sentry.setUser({
        id: this.authUser.id,
        username: undefined,
        email: undefined,
        ip_address: undefined
      })
      sentryLog.debug('User context updated', {
        meta: { userId: this.authUser.id }
      })
    } else {
      this.currentUserId = null

      if (!this.isInitialized) return
      Sentry.setUser(null)
    }
  }

  // `recordSearchMetrics` / `reportSearchAnalytics` used to send a "Search analytics batch report"
  // message to Sentry every 20 searches. The final-event sanitizer drops every context except
  // environment/operational/corebox_focus and replaces the message with "redacted", so what
  // arrived was an empty info event: pure quota. The same aggregate reaches Nexus through the
  // `search` telemetry event (2026-10-08 telemetry audit).

  /**
   * Report error to Sentry
   */
  captureException(error: Error, context?: Record<string, unknown>): void {
    if (!this.config.enabled || !this.isInitialized) {
      return
    }

    Sentry.withScope((scope) => {
      if (context) {
        scope.setContext('extra', context)
      }
      scope.setContext('environment', getEnvironmentContext())
      Sentry.captureException(error)
    })
  }

  /**
   * Capture message
   */
  captureMessage(
    message: string,
    level: Sentry.SeverityLevel = 'info',
    context?: Record<string, unknown>
  ): void {
    if (!this.config.enabled || !this.isInitialized) {
      return
    }

    Sentry.withScope((scope) => {
      scope.setLevel(level)
      if (context) {
        scope.setContext('extra', context)
      }
      scope.setContext('environment', getEnvironmentContext())
      Sentry.captureMessage(message)
    })
  }
  recordCoreBoxFocus(record: CoreBoxFocusTelemetryRecord): void {
    if (!this.isTelemetryEnabled()) return
    const focus = sanitizeCoreBoxFocusRecord(record)
    if (!focus) {
      sentryLog.warn('Dropped invalid CoreBox focus diagnostic', {
        meta: { code: 'COREBOX_FOCUS_INVALID_RECORD' }
      })
      return
    }
    const metadata = { ...focus }
    if (this.isInitialized) {
      Sentry.withScope((scope) => {
        scope.setLevel(focus.severity)
        scope.setTag('diagnostic.type', 'corebox-focus')
        scope.setTag('diagnostic.stage', focus.stage)
        scope.setTag('diagnostic.code', focus.code)
        scope.setFingerprint(['corebox-focus', focus.stage, focus.code])
        scope.setContext('corebox_focus', metadata)
        scope.setContext('environment', getEnvironmentContext())
        Sentry.captureMessage('CoreBox focus diagnostic', focus.severity)
      })
    }
    this.queueNexusTelemetry({
      eventType: focus.severity === 'error' ? 'error' : 'performance',
      clientId: this.clientId ?? undefined,
      userId: this.currentUserId ?? undefined,
      platform: process.platform,
      version: getAppVersionSafe(),
      metadata
    })
  }

  getNativeCrashDeliveryStatus(): NativeCrashDeliveryStatus {
    return { ...this.nativeCrashDelivery }
  }

  /**
   * Check if Sentry is initialized and enabled
   */
  isEnabled(): boolean {
    return this.config.enabled && this.isInitialized
  }

  /**
   * Check if telemetry upload is enabled (independent of Sentry init).
   */
  isTelemetryEnabled(): boolean {
    return this.config.enabled && !this.destroying
  }

  /**
   * Get search count
   */
  getSearchCount(): number {
    return this.searchCount
  }

  private telemetryStatsSnapshot(): TelemetryUploadStatsRecord {
    return {
      searchCount: this.searchCount,
      totalUploads: this.totalNexusUploads,
      failedUploads: this.failedNexusUploads,
      lastUploadTime: this.lastNexusUploadTime,
      lastFailureAt: this.lastTelemetryFailureAt,
      lastFailureMessage: this.lastTelemetryFailureMessage,
      updatedAt: Date.now()
    }
  }

  private async readTelemetryStatsRecord(): Promise<TelemetryUploadStatsRecord> {
    const store = this.getTelemetryStatsStore()
    if (!store) return this.telemetryStatsSnapshot()

    await this.flushTelemetryStats()
    const record = await store.get()
    return record ?? this.telemetryStatsSnapshot()
  }

  private async getSearchCountFromDb(): Promise<number> {
    const record = await this.readTelemetryStatsRecord()
    return record.searchCount
  }

  private async getTelemetryStatsFromDb(): Promise<{
    searchCount: number
    bufferSize: number
    lastUploadTime: number | null
    totalUploads: number
    failedUploads: number
    lastFailureAt: number | null
    lastFailureMessage: string | null
    apiBase: string
    isEnabled: boolean
    isAnonymous: boolean
  }> {
    const record = await this.readTelemetryStatsRecord()
    return {
      searchCount: record.searchCount,
      bufferSize: this.nexusTelemetryBuffer.length,
      lastUploadTime: record.lastUploadTime,
      totalUploads: record.totalUploads,
      failedUploads: record.failedUploads,
      lastFailureAt: record.lastFailureAt,
      lastFailureMessage: record.lastFailureMessage,
      apiBase: resolveTelemetryApiBase(),
      isEnabled: this.config.enabled,
      isAnonymous: this.resolveEffectiveAnonymous()
    }
  }

  getTelemetryStats(): {
    searchCount: number
    bufferSize: number
    lastUploadTime: number | null
    totalUploads: number
    failedUploads: number
    apiBase: string
    isEnabled: boolean
    isAnonymous: boolean
  } {
    return {
      searchCount: this.searchCount,
      bufferSize: this.nexusTelemetryBuffer.length,
      lastUploadTime: this.lastNexusUploadTime,
      totalUploads: this.totalNexusUploads,
      failedUploads: this.failedNexusUploads,
      apiBase: resolveTelemetryApiBase(),
      isEnabled: this.config.enabled,
      isAnonymous: this.resolveEffectiveAnonymous()
    }
  }

  /**
   * Queue telemetry event for batch upload to Nexus
   */
  queueNexusTelemetry(event: Omit<NexusTelemetryEvent, 'isAnonymous'>): void {
    if (!this.isTelemetryEnabled()) return

    if (event.eventType === 'search') {
      this.searchCount++
      this.schedulePersistTelemetryStats()
    }

    const isAnonymous = this.resolveEffectiveAnonymous()
    const telemetryEvent = sanitizeNexusTelemetryEvent({
      ...event,
      clientId: this.clientId || undefined,
      userId: isAnonymous ? undefined : this.currentUserId || undefined,
      searchQuery: undefined,
      platform: process.platform,
      version: getAppVersionSafe(),
      isAnonymous
    })

    if (!telemetryEvent) return

    this.nexusTelemetryBuffer.push(telemetryEvent as NexusTelemetryEvent)

    if (this.nexusTelemetryBuffer.length >= NEXUS_TELEMETRY_BATCH_SIZE) {
      void this.flushNexusTelemetry()
    }

    this.ensureNexusFlushTaskRegistered()
  }

  private ensureNexusFlushTaskRegistered(): void {
    // Teardown unregisters this task; nothing may re-register it afterwards, even if a producer
    // that slipped past the queue gate reaches here.
    if (this.destroying) return
    if (this.pollingService.isRegistered(SENTRY_NEXUS_TASK_ID)) {
      return
    }

    this.pollingService.register(
      SENTRY_NEXUS_TASK_ID,
      async () => {
        if (this.destroying) return
        try {
          await this.flushNexusTelemetry()
          if (!this.destroying) await this.flushQueuedNexusTelemetryOutbox()
        } catch (error) {
          this.recordTelemetryFailure('Nexus telemetry flush task failed', {
            code: stableTelemetryFailureCode(error, 'TELEMETRY_FLUSH_FAILED')
          })
        }
      },
      {
        interval: NEXUS_TELEMETRY_FLUSH_INTERVAL,
        unit: 'milliseconds',
        runImmediately: false,
        initialDelayMs: NEXUS_TELEMETRY_STARTUP_GRACE_MS + Math.floor(Math.random() * 5_000),
        lane: 'io',
        backpressure: 'latest_wins',
        dedupeKey: SENTRY_NEXUS_TASK_ID,
        maxInFlight: 1,
        timeoutMs: NEXUS_TELEMETRY_FLUSH_TASK_TIMEOUT_MS,
        jitterMs: 1000
      }
    )
    this.pollingService.start()
  }

  /**
   * Flush buffered telemetry events to persistent outbox.
   */
  private async flushNexusTelemetry(): Promise<void> {
    if (this.nexusTelemetryBuffer.length === 0) return

    const events = [...this.nexusTelemetryBuffer]
    this.nexusTelemetryBuffer = []

    const store = this.getReportQueueStore()
    if (!store) {
      this.nexusTelemetryBuffer = [...events.slice(-50), ...this.nexusTelemetryBuffer].slice(0, 100)
      this.recordTelemetryFailure('Telemetry outbox unavailable', {
        count: events.length
      })
      return
    }

    try {
      const url = resolveTelemetryBatchEndpoint()
      const payload: Record<string, unknown> = {
        eventType: 'telemetry_batch',
        metadata: {
          kind: NEXUS_TELEMETRY_OUTBOX_KIND,
          idempotencyKey: `sentry:${randomUUID()}`,
          count: events.length
        },
        events
      }
      await store.insert({
        payload,
        endpoint: url,
        createdAt: Date.now()
      })
      sentryLog.debug('Telemetry batch queued to outbox', {
        meta: { count: events.length }
      })
    } catch (error) {
      this.nexusTelemetryBuffer = [...events.slice(-50), ...this.nexusTelemetryBuffer].slice(0, 100)
      this.recordTelemetryFailure('Telemetry outbox enqueue failed', {
        code: stableTelemetryFailureCode(error, 'TELEMETRY_OUTBOX_ENQUEUE_FAILED'),
        count: events.length
      })
      this.failedNexusUploads++
      this.schedulePersistTelemetryStats()
    }
  }

  private async flushQueuedNexusTelemetryOutbox(): Promise<void> {
    if (!this.config.enabled) {
      this.nexusTelemetryBuffer = []
      await this.discardQueuedNexusTelemetryOutbox()
      return
    }

    const store = this.getReportQueueStore()
    if (!store) return
    if (this.telemetryCooldownUntil && Date.now() < this.telemetryCooldownUntil) {
      return
    }

    const cutoff = Date.now() - NEXUS_TELEMETRY_OUTBOX_MAX_AGE
    const listed = await store.list(cutoff)
    if (listed.length > NEXUS_TELEMETRY_OUTBOX_MAX_COUNT) {
      const dropCount = listed.length - NEXUS_TELEMETRY_OUTBOX_MAX_COUNT
      const dropped = listed.slice(0, dropCount)
      await Promise.allSettled(dropped.map((item) => store.remove(item.id)))
    }
    const items = listed.slice(-NEXUS_TELEMETRY_OUTBOX_MAX_COUNT)
    if (!items.length) return

    const deadline = Date.now() + NEXUS_TELEMETRY_FLUSH_BUDGET_MS
    let sentInRound = 0
    for (const item of items) {
      const endpoint = resolveTelemetryBatchEndpoint()
      if (!this.isNexusBatchPayload(item.payload)) {
        continue
      }
      if (!this.isOutboxItemDue(item)) {
        continue
      }

      // The per-request timeout bounded a single upload but not the round, so
      // an unreachable endpoint cost one timeout per outbox item -- this task
      // was observed holding its io slot for 638s. Items are only removed on
      // success, so stopping early just defers them to the next interval.
      if (sentInRound >= NEXUS_TELEMETRY_FLUSH_MAX_ITEMS_PER_ROUND || Date.now() >= deadline) break
      sentInRound += 1

      try {
        const payload = item.payload as {
          events?: unknown
          metadata?: unknown
        }
        const events = Array.isArray(payload.events) ? payload.events : []
        const metadata =
          payload.metadata && typeof payload.metadata === 'object'
            ? (payload.metadata as Record<string, unknown>)
            : undefined
        const idempotencyKey = resolveBatchOutboxIdempotencyKey(item.id, metadata, events)
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idempotencyKey
        }
        // Attribution needs the connection to prove who is uploading: Nexus ignores a body
        // userId (#901) and attributes only events that explicitly opted out of anonymity, so
        // the token travels exactly when such an event is in the batch. Without it every
        // desktop event was stored anonymous and the per-user dashboard stayed empty.
        const token = batchRequestsAttribution(events) ? readAttributionToken() : null
        if (token) {
          headers.Authorization = `Bearer ${token}`
        }
        const response = await getNetworkService().request<string>({
          method: 'POST',
          url: endpoint,
          headers,
          body: JSON.stringify({
            events,
            metadata
          }),
          responseType: 'text',
          timeoutMs: NEXUS_TELEMETRY_REQUEST_TIMEOUT_MS,
          retryPolicy: { maxRetries: 0 },
          validateStatus: Array.from({ length: 500 }, (_, index) => index + 100)
        })

        if (response.status < 200 || response.status >= 300) {
          // A refusal, a rate limit or a server failure is about the endpoint, not this batch, so it
          // ends the round like the exception below. Walking on repeated it for every due batch:
          // while Nexus answered 500 (its database out of daily writes, 2026-10-08) each client
          // sent about one batch a second, all failing. Any other 4xx is this batch's own problem,
          // and the next one may still go through.
          const cooldownMs =
            response.status === 403
              ? NEXUS_TELEMETRY_FAILURE_COOLDOWN_MAX_MS
              : response.status === 429 || response.status >= 500
                ? this.computeTelemetryFailureCooldownMs()
                : 0
          if (cooldownMs) {
            this.consecutiveTelemetryFailures += 1
            this.telemetryCooldownUntil = Date.now() + cooldownMs
          }
          this.failedNexusUploads++
          this.schedulePersistTelemetryStats()
          const failureCode = `HTTP_${response.status}`
          this.recordTelemetryFailure('Telemetry upload failed', {
            status: response.status,
            code: failureCode
          })
          await store.markAttempt(item.id, failureCode)
          if (cooldownMs) break
          continue
        }

        if (!isCompleteTelemetryAckResponse(response.data)) {
          this.failedNexusUploads++
          this.schedulePersistTelemetryStats()
          const failureCode = 'TELEMETRY_ACK_INVALID'
          this.recordTelemetryFailure('Telemetry upload returned invalid acknowledgement', {
            status: response.status,
            code: failureCode
          })
          await store.markAttempt(item.id, failureCode)
          break
        }

        await store.remove(item.id)
        this.telemetryCooldownUntil = null
        this.consecutiveTelemetryFailures = 0
        this.totalNexusUploads++
        this.lastNexusUploadTime = Date.now()
        this.schedulePersistTelemetryStats()
      } catch (error) {
        this.failedNexusUploads++
        this.schedulePersistTelemetryStats()
        const cooldownMs = this.computeTelemetryFailureCooldownMs()
        this.consecutiveTelemetryFailures += 1
        this.telemetryCooldownUntil = Date.now() + cooldownMs
        const failureCode = stableTelemetryFailureCode(error, 'TELEMETRY_UPLOAD_FAILED')
        this.recordTelemetryFailure('Telemetry upload exception', {
          code: failureCode
        })
        await store.markAttempt(item.id, failureCode)
        // The cooldown just set is only read on entry to the next round, so
        // continuing here walked the rest of the outbox against an endpoint we
        // had already given up on, one full timeout per item.
        break
      }
    }
  }

  private computeTelemetryFailureCooldownMs(): number {
    const exponent = Math.min(4, this.consecutiveTelemetryFailures)
    return Math.min(
      NEXUS_TELEMETRY_FAILURE_COOLDOWN_BASE_MS * 2 ** exponent,
      NEXUS_TELEMETRY_FAILURE_COOLDOWN_MAX_MS
    )
  }

  private recordTelemetryFailure(message: string, meta?: Record<string, unknown>): boolean {
    const now = Date.now()
    const throttleWindow = 10 * 60 * 1000
    const failureCode = sanitizeTelemetryFailureCode(meta?.code) ?? 'TELEMETRY_UPLOAD_FAILED'
    if (this.lastTelemetryFailureAt && now - this.lastTelemetryFailureAt < throttleWindow) {
      if (this.lastTelemetryFailureMessage === failureCode) return false
    }

    this.lastTelemetryFailureAt = now
    this.lastTelemetryFailureMessage = failureCode
    this.schedulePersistTelemetryStats()
    const logMeta = toLogMeta(meta)
    if (shouldDowngradeTelemetryFailure(message, meta)) {
      sentryLog.info(message, logMeta ? { meta: logMeta } : undefined)
    } else {
      sentryLog.warn(message, logMeta ? { meta: logMeta } : undefined)
    }

    return true
  }

  async flushCoreBoxFocusOnShutdown(): Promise<void> {
    if (!this.config.enabled) return
    // Persist to the outbox only. This runs from BEFORE_MODULES_UNLOAD, ahead of unloadAll, and
    // uploading here put a 15s-per-request network round in front of every module's teardown:
    // with Nexus unreachable it consumed the whole before-quit budget on its own. The next
    // launch's poll uploads the rows, which is also what onDestroy does on app close
    // (uploadOutbox=false).
    await Promise.all([Sentry.flush(2_000), this.flushNexusTelemetry()])
  }

  /**
   * Stop Nexus telemetry flush timer
   */
  async stopNexusTelemetryTimer(options: { uploadOutbox?: boolean } = {}): Promise<void> {
    // Teardown already detached this task before its first await; the guard keeps a second stop
    // from reporting a task that is intentionally gone.
    if (this.pollingService.isRegistered(SENTRY_NEXUS_TASK_ID)) {
      this.pollingService.unregister(SENTRY_NEXUS_TASK_ID)
    }
    await this.flushNexusTelemetry()
    if (options.uploadOutbox !== false) {
      await this.flushQueuedNexusTelemetryOutbox()
    }
  }
}

let sentryServiceInstance: SentryServiceModule | null = null

/**
 * Get Sentry service instance
 */
export function getSentryService(): SentryServiceModule {
  if (!sentryServiceInstance) {
    sentryServiceInstance = new SentryServiceModule()
  }
  return sentryServiceInstance
}

export function setSentryServiceInstance(instance: SentryServiceModule): void {
  sentryServiceInstance = instance
}

export const sentryModule = getSentryService()
