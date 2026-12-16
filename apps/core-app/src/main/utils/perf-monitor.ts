import type { IpcMainEvent } from 'electron'
import type { Primitive } from './logger'
import os from 'node:os'
import {
  constants as perfConstants,
  monitorEventLoopDelay,
  PerformanceObserver,
  performance,
  type IntervalHistogram
} from 'node:perf_hooks'
import process from 'node:process'
import { formatPayloadPreview } from '@talex-touch/utils/common/utils/payload-preview'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import { BROWSER_CONNECTION_EVENT_PREFIX } from '@talex-touch/utils/transport/sdk/domains/browser-connection'
import { ipcMain, powerMonitor } from 'electron'
import { getSentryService } from '../modules/sentry/sentry-service'
import { idleBudgetCoordinator, isStatePausedFor } from '../service/idle-budget-coordinator'
import { createLogger, formatDuration } from './logger'
import {
  buildTopEvents,
  buildTopPhaseCodes,
  pickTopSlowIncidents,
  summarizeIncidentKinds
} from './perf-monitor-aggregator'
import {
  IPC_LOG_THROTTLE_MS,
  LOOP_DIAGNOSTIC_CAUSE_THROTTLE_MS,
  LOOP_DIAGNOSTIC_ERROR_THROTTLE_MS,
  LOOP_DIAGNOSTIC_WARN_THROTTLE_MS,
  LOOP_LAG_ERROR_MS,
  LOOP_LAG_WARN_MS,
  LOOP_LOG_THROTTLE_MS,
  LOOP_SLEEP_SKIP_LOG_THROTTLE_MS,
  MAIN_ERROR_MS,
  MAIN_WARN_MS,
  MAX_INCIDENTS,
  PERF_SUMMARY_LOG_SLOW_MS,
  PERF_SUMMARY_LOG_TOP_LIMIT,
  PERF_SUMMARY_TOP_SLOW_MIN_MS,
  RECENT_CONTEXT_LAG_SLACK_MS,
  RENDERER_LOG_THROTTLE_MS,
  resolveIpcHandlerThreshold,
  resolveUiThreshold,
  SEVERE_LAG_BURST_COOLDOWN_MS,
  SEVERE_LAG_BURST_THRESHOLD_MS,
  SEVERE_LAG_BURST_TRIGGER_COUNT,
  SEVERE_LAG_BURST_WINDOW_MS,
  SUMMARY_INTERVAL_MS,
  SYSTEM_SLEEP_THRESHOLD_MS
} from './perf-monitor-config'
import {
  getPerfContextSnapshot,
  getRecentPerfContextSnapshot,
  markPerfEventLoopLag
} from './perf-context'
import { appendWorkflowDebugLog } from './workflow-debug'
import { recordEventLoopLagSample } from './event-loop-lag-window'
import { getHeapStatistics } from 'node:v8'

export interface RendererPerfReport {
  kind:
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
  eventName: string
  durationMs: number
  at: number
  level?: 'warn' | 'error'
  payloadPreview?: string
  stack?: string
  meta?: Record<string, unknown>
}

export interface MainPerfReport {
  kind: string
  eventName?: string
  durationMs: number
  at?: number
  level?: 'warn' | 'error'
  meta?: Record<string, unknown>
}

type IpcDirection = 'renderer->main' | 'main->renderer'

interface PerfIncident {
  kind: string
  severity: 'warn' | 'error'
  at: number
  eventName?: string
  durationMs?: number
  direction?: IpcDirection
  meta?: Record<string, unknown>
  payloadPreview?: string
  stack?: string
}

export interface PerfSummary {
  at: number
  total: number
  errorCount: number
  kinds: string
  topSlow: Array<{ name: string; durationMs: number }>
  topEvents: Array<{ key: string; count: number }>
  topPhaseCodes: Array<{ code: string; count: number; maxDurationMs: number }>
}

interface PerfAggregate {
  count: number
  warnCount: number
  errorCount: number
  maxDurationMs: number
  lastAt: number
}

export interface EventLoopLagSnapshot {
  lagMs: number
  severity: 'warn' | 'error'
  at: number
}

export interface SevereLagBurstEvent {
  thresholdMs: number
  windowMs: number
  cooldownMs: number
  triggerCount: number
  latestLagMs: number
  at: number
}

type SevereLagBurstListener = (event: SevereLagBurstEvent) => void
export type EventLoopLagCause =
  | 'native_or_system_stall'
  | 'polling_queue_backlog'
  | 'v8_gc_pause'
  | 'os_clock_skew_or_sleep'
  | 'cpu_starvation_or_native_wait'
  | 'unattributed_main_thread_block'

interface EventLoopLagCauseInput {
  lagMs: number
  contextsCount: number
  /** Contexts that closed inside the lag span: the usual home of a synchronous block. */
  recentContextsCount?: number
  pollingActiveCount: number
  queueDepthByLane: Record<string, { queued: number; inFlight: number }>
  pollingRecentMaxDurationMs: number
  pollingRecentMaxSchedulerDelayMs: number
  cpuTotalMs?: number
  gcTotalMs?: number
  wallSkewMs?: number
}

interface EventLoopTickSample {
  wallSkewMs: number
  cpuUserMs: number
  cpuSystemMs: number
  cpuTotalMs: number
  cpuRatio: number
}

interface RecentGcPause {
  kind: 'minor' | 'major' | 'incremental' | 'weakcb' | 'unknown'
  durationMs: number
  at: number
}

interface RecentMainIpcEntry {
  eventName: string
  durationMs: number
  sync: boolean
  at: number
}

const RECENT_GC_MIN_DURATION_MS = 20
const RECENT_GC_CAP = 8
const RECENT_IPC_CAP = 8
const RECENT_IPC_WINDOW_MS = 10_000
const WALL_SKEW_SUSPECT_MS = 1_500

function formatGcKind(kind: number | undefined): RecentGcPause['kind'] {
  switch (kind) {
    case perfConstants.NODE_PERFORMANCE_GC_MINOR:
      return 'minor'
    case perfConstants.NODE_PERFORMANCE_GC_MAJOR:
      return 'major'
    case perfConstants.NODE_PERFORMANCE_GC_INCREMENTAL:
      return 'incremental'
    case perfConstants.NODE_PERFORMANCE_GC_WEAKCB:
      return 'weakcb'
    default:
      return 'unknown'
  }
}

const perfLog = createLogger('Perf')
const ipcPerfLog = perfLog.child('IPC')
const loopPerfLog = perfLog.child('EventLoop')
const powerMonitorAvailable = typeof powerMonitor?.on === 'function'

const PERF_REPORT_CHANNEL = 'touch:perf-report'
const PERF_LOOP_TASK_ID = 'perf-monitor.event-loop'
const PERF_SUMMARY_TASK_ID = 'perf-monitor.summary'
const PERF_HEAP_TASK_ID = 'perf-monitor.heap'

const pollingService = PollingService.getInstance()

let perfSummaryReporter: ((summary: PerfSummary) => void) | null = null

export function setPerfSummaryReporter(reporter: ((summary: PerfSummary) => void) | null): void {
  perfSummaryReporter = reporter
}

function pushWithCap<T>(arr: T[], item: T, cap: number): void {
  arr.push(item)
  if (arr.length > cap) {
    arr.splice(0, arr.length - cap)
  }
}

function toLogMeta(
  meta: Record<string, unknown> | undefined
): Record<string, Primitive> | undefined {
  if (!meta) return undefined

  const MAX_META_STRING_CHARS = 300
  const safe: Record<string, Primitive> = {}
  for (const [key, value] of Object.entries(meta)) {
    if (
      value === null ||
      value === undefined ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      if (typeof value === 'string') {
        safe[key] =
          value.length > MAX_META_STRING_CHARS ? `${value.slice(0, MAX_META_STRING_CHARS)}…` : value
      } else {
        safe[key] = value
      }
      continue
    }

    try {
      const encoded = JSON.stringify(value)
      safe[key] = encoded.length > 300 ? `${encoded.slice(0, 300)}…` : encoded
    } catch {
      safe[key] = '[unserializable]'
    }
  }
  return safe
}

function shouldSendToNexus(incident: PerfIncident): boolean {
  if (incident.severity === 'error') {
    return true
  }
  if (!incident.durationMs) {
    return false
  }
  switch (incident.kind) {
    case 'ui.component.load':
      return incident.durationMs >= 300
    case 'ui.route.navigate':
      return incident.durationMs >= 400
    case 'ui.route.transition':
      return incident.durationMs >= 600
    case 'ui.route.render':
      return incident.durationMs >= 700
    case 'ui.details.fetch':
    case 'ui.details.total':
      return incident.durationMs >= 1_000
    default:
      return false
  }
}

/**
 * Picks the primary attribution context for an event-loop lag sample: a synchronous `blocking`
 * span always takes precedence over an async `duration` span (such as a child-process RPC).
 */
export function selectPrimaryPerfContext<
  T extends { label: string; durationMs: number; mode?: 'duration' | 'blocking' }
>(entries: readonly T[]): T | undefined {
  return entries.find((entry) => entry.mode === 'blocking') ?? entries[0]
}

export function inferEventLoopLagCause(input: EventLoopLagCauseInput): EventLoopLagCause | null {
  if (input.lagMs < LOOP_LAG_ERROR_MS) {
    return null
  }

  if (input.contextsCount > 0 || (input.recentContextsCount ?? 0) > 0) {
    return null
  }

  if (typeof input.gcTotalMs === 'number' && input.gcTotalMs >= Math.max(250, input.lagMs * 0.4)) {
    return 'v8_gc_pause'
  }

  if (typeof input.wallSkewMs === 'number' && Math.abs(input.wallSkewMs) >= WALL_SKEW_SUSPECT_MS) {
    return 'os_clock_skew_or_sleep'
  }

  const laneTotals = Object.values(input.queueDepthByLane).reduce(
    (acc, lane) => {
      acc.queued += Math.max(0, Math.round(Number(lane?.queued ?? 0)))
      acc.inFlight += Math.max(0, Math.round(Number(lane?.inFlight ?? 0)))
      return acc
    },
    { queued: 0, inFlight: 0 }
  )

  if (
    laneTotals.queued === 0 &&
    laneTotals.inFlight === 0 &&
    input.pollingActiveCount === 0 &&
    input.pollingRecentMaxDurationMs <= 10 &&
    input.pollingRecentMaxSchedulerDelayMs <= 25
  ) {
    return 'native_or_system_stall'
  }

  // Only a queued task is a backlog. An in-flight polling task is an awaited promise, which
  // cannot block the loop by itself; blaming it named `startup-analytics.outbox.flush` on
  // every lag line for a whole evening (2026-10-07) while it merely waited on the network.
  if (laneTotals.queued > 0) {
    return 'polling_queue_backlog'
  }

  if (typeof input.cpuTotalMs === 'number' && input.cpuTotalMs < Math.max(80, input.lagMs * 0.15)) {
    return 'cpu_starvation_or_native_wait'
  }

  return 'unattributed_main_thread_block'
}

function queueNexusPerformance(incident: PerfIncident): void {
  if (!shouldSendToNexus(incident)) {
    return
  }
  try {
    const sentryService = getSentryService()
    if (!sentryService.isTelemetryEnabled()) {
      return
    }
    sentryService.queueNexusTelemetry({
      eventType: 'performance',
      metadata: {
        kind: incident.kind,
        severity: incident.severity,
        eventName: incident.eventName,
        durationMs:
          typeof incident.durationMs === 'number' ? Math.round(incident.durationMs) : undefined,
        direction: incident.direction,
        meta: incident.meta ? toLogMeta(incident.meta) : undefined
      }
    })
  } catch {
    // ignore nexus telemetry failures
  }
}

export class PerfMonitor {
  private static readonly STARTUP_LAG_GRACE_MS = (() => {
    const raw = Number(process.env.TUFF_PERF_STARTUP_LAG_GRACE_MS ?? 2500)
    if (!Number.isFinite(raw) || raw < 0) {
      return 2500
    }
    return Math.floor(raw)
  })()

  private incidents: PerfIncident[] = []
  private ipcAggregates = new Map<string, PerfAggregate>()
  private loopLagAggregate: PerfAggregate = {
    count: 0,
    warnCount: 0,
    errorCount: 0,
    maxDurationMs: 0,
    lastAt: 0
  }

  private lastLoopTick = 0
  private lastWallTick = 0
  private lastCpuUsage: NodeJS.CpuUsage | null = null
  private gcObserver: PerformanceObserver | null = null
  private recentGcPauses: RecentGcPause[] = []
  private recentMainIpc: RecentMainIpcEntry[] = []
  private lastSlowIpc: {
    kind: string
    eventName: string
    durationMs: number
    at: number
  } | null = null

  private logThrottle = new Map<string, number>()
  private lastHeapSnapshotAt = 0
  private readonly heapSnapshotIntervalMs = 10_000
  private lastLoopDiagnosticKey = ''
  private lastEventLoopLag: EventLoopLagSnapshot | null = null
  private severeLagWindowHits: number[] = []
  private lastSevereLagBurstAt = 0
  private severeLagBurstListeners = new Set<SevereLagBurstListener>()
  private elDelayHistogram: IntervalHistogram | null = null
  private monitorStartedAt = 0
  private started = false
  private idleBudgetUnsubscribe: (() => void) | null = null

  /** Timestamp (Date.now) of the most recent system resume, or 0 if none. */
  private systemResumedAt = 0
  /** Grace window after resume during which lags are attributed to sleep. */
  private static readonly RESUME_GRACE_MS = 5_000
  private powerListeners: Array<() => void> = []

  private shouldLog(key: string, throttleMs: number, now: number): boolean {
    const lastAt = this.logThrottle.get(key) ?? 0
    if (now - lastAt < throttleMs) {
      return false
    }
    this.logThrottle.set(key, now)
    return true
  }

  onSevereLagBurst(listener: SevereLagBurstListener): () => void {
    this.severeLagBurstListeners.add(listener)
    return () => {
      this.severeLagBurstListeners.delete(listener)
    }
  }

  getRecentEventLoopLagSnapshot(): EventLoopLagSnapshot | null {
    this.sampleEventLoopDelay()
    if (!this.lastEventLoopLag) return null
    return { ...this.lastEventLoopLag }
  }

  /**
   * Samples Node's native `perf_hooks.monitorEventLoopDelay` histogram on demand with zero
   * 10 Hz `setInterval` wakeups.
   */
  sampleEventLoopDelay(): number {
    const histogram = this.elDelayHistogram
    if (!histogram) return 0

    const maxNs = histogram.max
    const now = performance.now()
    const nowAt = Date.now()
    const prevLoopTick = this.lastLoopTick || now
    const prevWallTick = this.lastWallTick || nowAt
    const monoDeltaMs = Math.max(0, now - prevLoopTick)
    const wallDeltaMs = nowAt - prevWallTick
    const cpuNow = process.cpuUsage()
    const prevCpu = this.lastCpuUsage ?? cpuNow
    const cpuUserMs = Math.max(0, Math.round((cpuNow.user - prevCpu.user) / 1000))
    const cpuSystemMs = Math.max(0, Math.round((cpuNow.system - prevCpu.system) / 1000))
    const cpuTotalMs = cpuUserMs + cpuSystemMs

    this.lastLoopTick = now
    this.lastWallTick = nowAt
    this.lastCpuUsage = cpuNow
    histogram.reset()

    if (!Number.isFinite(maxNs) || maxNs <= 0) {
      return 0
    }
    const lag = Math.max(0, maxNs / 1e6 - 20)
    if (this.isLagFromSystemSleep(lag)) {
      const durationSec = Math.round(lag / 1000)
      const shouldLogSleep = this.shouldLog(
        'event_loop.sleep_skip',
        LOOP_SLEEP_SKIP_LOG_THROTTLE_MS,
        nowAt
      )
      if (shouldLogSleep) {
        loopPerfLog.info(
          `System sleep/suspend detected (${durationSec}s) — skipping event loop lag report`
        )
      }
      return 0
    }

    if (
      PerfMonitor.STARTUP_LAG_GRACE_MS > 0 &&
      nowAt - this.monitorStartedAt < PerfMonitor.STARTUP_LAG_GRACE_MS
    ) {
      return 0
    }

    recordEventLoopLagSample(lag)
    if (lag >= LOOP_LAG_WARN_MS) {
      const severity = lag >= LOOP_LAG_ERROR_MS ? 'error' : 'warn'
      this.recordEventLoopLag(lag, severity, {
        wallSkewMs: Math.round(wallDeltaMs - monoDeltaMs),
        cpuUserMs,
        cpuSystemMs,
        cpuTotalMs,
        cpuRatio: Number((cpuTotalMs / Math.max(1, monoDeltaMs)).toFixed(2))
      })
    }
    return lag
  }

  private startActiveTimers(): void {
    if (!this.started) return

    if (!this.gcObserver && typeof PerformanceObserver === 'function') {
      try {
        const observer = new PerformanceObserver((list) => {
          const observedAt = Date.now()
          for (const entry of list.getEntries()) {
            if (entry.duration < RECENT_GC_MIN_DURATION_MS) continue
            const detail = (entry as { detail?: { kind?: number } }).detail
            pushWithCap(
              this.recentGcPauses,
              {
                kind: formatGcKind(detail?.kind),
                durationMs: Math.round(entry.duration),
                at: observedAt
              },
              RECENT_GC_CAP
            )
          }
        })
        observer.observe({ entryTypes: ['gc'] })
        this.gcObserver = observer
      } catch {
        this.gcObserver = null
      }
    }

    if (!this.elDelayHistogram && typeof monitorEventLoopDelay === 'function') {
      this.lastLoopTick = performance.now()
      this.lastWallTick = Date.now()
      this.lastCpuUsage = process.cpuUsage()
      try {
        const histogram = monitorEventLoopDelay({ resolution: 20 })
        histogram.enable()
        this.elDelayHistogram = histogram
      } catch {
        this.elDelayHistogram = null
      }
    }

    if (!pollingService.isRegistered(PERF_SUMMARY_TASK_ID)) {
      pollingService.register(PERF_SUMMARY_TASK_ID, () => this.flushSummary(), {
        interval: SUMMARY_INTERVAL_MS,
        unit: 'milliseconds',
        lane: 'maintenance',
        backpressure: 'coalesce',
        dedupeKey: PERF_SUMMARY_TASK_ID,
        maxInFlight: 1,
        timeoutMs: 5000
      })
    }

    if (!pollingService.isRegistered(PERF_HEAP_TASK_ID)) {
      pollingService.register(
        PERF_HEAP_TASK_ID,
        () => {
          const heap = getHeapStatistics()
          const usedRatio = heap.used_heap_size / heap.heap_size_limit
          if (usedRatio > 0.85) {
            const usedMB = Math.round(heap.used_heap_size / 1024 / 1024)
            const totalMB = Math.round(heap.total_heap_size / 1024 / 1024)
            const limitMB = Math.round(heap.heap_size_limit / 1024 / 1024)
            perfLog.warn(
              `Heap pressure: ${usedMB}MB used / ${totalMB}MB allocated / ${limitMB}MB limit (${Math.round(usedRatio * 100)}%)`
            )
          }
        },
        {
          interval: 30_000,
          unit: 'milliseconds',
          initialDelayMs: 15_000,
          lane: 'maintenance',
          backpressure: 'latest_wins',
          dedupeKey: PERF_HEAP_TASK_ID,
          maxInFlight: 1,
          timeoutMs: 5000
        }
      )
    }

    pollingService.start()
  }

  private pauseActiveTimers(): void {
    pollingService.unregister(PERF_SUMMARY_TASK_ID)
    pollingService.unregister(PERF_HEAP_TASK_ID)
    if (this.elDelayHistogram) {
      try {
        this.elDelayHistogram.disable()
      } catch {
        // ignore histogram cleanup errors
      }
      this.elDelayHistogram = null
    }
    if (this.gcObserver) {
      try {
        this.gcObserver.disconnect()
      } catch {
        // ignore observer cleanup errors
      }
      this.gcObserver = null
    }
  }

  start(): void {
    this.started = true
    this.registerPowerMonitorListeners()
    this.monitorStartedAt = Date.now()

    if (!this.idleBudgetUnsubscribe) {
      this.idleBudgetUnsubscribe = idleBudgetCoordinator.subscribe((snapshot) => {
        if (!this.started) return
        if (isStatePausedFor(snapshot.state, 'background-hidden')) {
          this.pauseActiveTimers()
          return
        }
        if (snapshot.previousState === 'system-suspended') {
          this.systemResumedAt = Date.now()
        }
        this.startActiveTimers()
      })
    }

    if (!idleBudgetCoordinator.isPausedFor('background-hidden')) {
      this.startActiveTimers()
    }
  }

  stop(): void {
    this.started = false
    this.idleBudgetUnsubscribe?.()
    this.idleBudgetUnsubscribe = null
    pollingService.unregister(PERF_LOOP_TASK_ID)
    this.pauseActiveTimers()
    for (const dispose of this.powerListeners) dispose()
    this.powerListeners = []
    this.severeLagWindowHits = []
  }

  /**
   * Listen to Electron powerMonitor suspend/resume events so we can
   * distinguish real event-loop blocking from system sleep.
   */
  private registerPowerMonitorListeners(): void {
    if (this.powerListeners.length > 0) return
    if (!powerMonitorAvailable) {
      loopPerfLog.warn('powerMonitor unavailable; skipping suspend/resume listeners')
      return
    }

    const onSuspend = () => {
      loopPerfLog.info('System suspending (powerMonitor)')
    }
    const onResume = () => {
      this.systemResumedAt = Date.now()
      // Reset the tick baseline & histogram so the first check after wake doesn't
      // produce a false positive lag equal to the sleep duration.
      this.lastLoopTick = performance.now()
      this.lastWallTick = Date.now()
      this.lastCpuUsage = process.cpuUsage()
      this.elDelayHistogram?.reset()
      loopPerfLog.info('System resumed (powerMonitor)')
    }

    powerMonitor.on('suspend', onSuspend)
    powerMonitor.on('resume', onResume)

    this.powerListeners.push(
      () => powerMonitor.off('suspend', onSuspend),
      () => powerMonitor.off('resume', onResume)
    )
  }

  /**
   * Determine whether a detected lag is caused by system sleep rather than
   * real event-loop blocking.
   *
   * Two signals are used (either is sufficient):
   * 1. powerMonitor reported a recent resume (within RESUME_GRACE_MS)
   * 2. Fallback: lag exceeds SYSTEM_SLEEP_THRESHOLD_MS (for cases where
   *    powerMonitor events don't fire, e.g. forced hibernation)
   */
  private isLagFromSystemSleep(lagMs: number): boolean {
    // Signal 1: powerMonitor resume within grace window
    if (this.systemResumedAt > 0) {
      const sincResume = Date.now() - this.systemResumedAt
      if (sincResume < PerfMonitor.RESUME_GRACE_MS) {
        return true
      }
    }
    // Signal 2: threshold fallback
    return lagMs >= SYSTEM_SLEEP_THRESHOLD_MS
  }

  recordIpcHandler(eventName: string, durationMs: number, meta: Record<string, unknown>): void {
    const now = Date.now()
    pushWithCap(
      this.recentMainIpc,
      {
        eventName,
        durationMs: Math.round(durationMs),
        sync: Boolean(meta.sync),
        at: now
      },
      RECENT_IPC_CAP
    )

    const thresholds = resolveIpcHandlerThreshold(eventName)
    const severity =
      durationMs >= thresholds.error ? 'error' : durationMs >= thresholds.warn ? 'warn' : null
    if (!severity) {
      this.updateAggregate(`handler:${eventName}`, now, durationMs, null)
      return
    }

    this.updateAggregate(`handler:${eventName}`, now, durationMs, severity)

    const incident: PerfIncident = {
      kind: 'ipc.handler.slow',
      severity,
      at: now,
      eventName,
      durationMs,
      direction: 'renderer->main',
      meta
    }
    this.pushIncident(incident)
    queueNexusPerformance(incident)

    const shouldLog = this.shouldLog(
      `ipc.handler.slow:${eventName}:${severity}`,
      IPC_LOG_THROTTLE_MS,
      now
    )
    if (shouldLog) {
      const message = `${eventName} handler took ${formatDuration(durationMs)}`
      const contexts = getPerfContextSnapshot(2)
      if (severity === 'error') {
        ipcPerfLog.error(message, {
          meta: toLogMeta({ ...meta, durationMs: Math.round(durationMs), contexts })
        })
      } else {
        ipcPerfLog.warn(message, {
          meta: toLogMeta({ ...meta, durationMs: Math.round(durationMs), contexts })
        })
      }
    }
    this.lastSlowIpc = {
      kind: 'ipc.handler.slow',
      eventName,
      durationMs,
      at: now
    }

    if (eventName === 'tuff:dashboard') {
      appendWorkflowDebugLog({
        hid: 'H1',
        loc: 'perf-monitor.recordIpcHandler',
        msg: 'ipc.handler.slow',
        data: {
          eventName,
          durationMs,
          severity,
          ...meta
        }
      })
    }
  }

  recordIpcNoHandler(eventName: string, meta: Record<string, unknown>): void {
    const now = Date.now()
    this.updateAggregate(`no_handler:${eventName}`, now, 0, 'warn')

    const incident: PerfIncident = {
      kind: 'ipc.no_handler',
      severity: 'warn',
      at: now,
      eventName,
      direction: 'renderer->main',
      meta
    }
    this.pushIncident(incident)
    ipcPerfLog.warn(`No handler for ${eventName}`, { meta: toLogMeta(meta) })
  }

  recordRendererReport(input: RendererPerfReport): void {
    const privateBrowserEvent =
      typeof input.eventName === 'string' &&
      input.eventName.startsWith(BROWSER_CONNECTION_EVENT_PREFIX)
    const report = privateBrowserEvent
      ? {
          ...input,
          payloadPreview: '[browser connection metadata redacted]',
          meta: undefined,
          stack: undefined
        }
      : input
    const payloadPreview =
      report.payloadPreview === undefined
        ? undefined
        : formatPayloadPreview(report.payloadPreview, { maxOutputChars: 800 })

    const isUiSignal = typeof report.kind === 'string' && report.kind.startsWith('ui.')
    const thresholds = isUiSignal
      ? resolveUiThreshold(report.kind)
      : resolveIpcHandlerThreshold(report.eventName)

    const explicitLevel = report.level === 'warn' || report.level === 'error' ? report.level : null
    const severity =
      explicitLevel ??
      (report.kind === 'channel.send.timeout'
        ? 'error'
        : report.durationMs >= thresholds.error
          ? 'error'
          : report.durationMs >= thresholds.warn
            ? 'warn'
            : null)

    const key = `renderer:${report.kind}:${report.eventName}`
    this.updateAggregate(key, report.at, report.durationMs, severity)

    if (!severity) {
      return
    }

    const incident: PerfIncident = {
      kind: report.kind,
      severity,
      at: report.at,
      eventName: report.eventName,
      durationMs: report.durationMs,
      direction: 'renderer->main',
      meta: report.meta,
      payloadPreview,
      stack: report.stack
    }
    this.pushIncident(incident)
    queueNexusPerformance(incident)

    const shouldLog = this.shouldLog(
      `renderer:${report.kind}:${report.eventName}:${severity}`,
      RENDERER_LOG_THROTTLE_MS,
      report.at
    )
    if (shouldLog) {
      const message = `[renderer] ${report.eventName} ${report.kind} ${formatDuration(report.durationMs)}`
      const logOptions = {
        meta: toLogMeta({
          kind: report.kind,
          durationMs: Math.round(report.durationMs),
          payload: payloadPreview,
          ...report.meta
        }),
        error: severity === 'error' ? report.stack : undefined
      }

      if (severity === 'error') {
        ipcPerfLog.error(message, logOptions)
      } else {
        ipcPerfLog.warn(message, logOptions)
      }
    }
    this.lastSlowIpc = {
      kind: report.kind,
      eventName: report.eventName,
      durationMs: report.durationMs,
      at: report.at
    }

    if (shouldLog && (report.eventName === 'tuff:dashboard' || isUiSignal)) {
      appendWorkflowDebugLog({
        hid: report.eventName === 'tuff:dashboard' ? 'H2' : 'H6',
        loc: 'perf-monitor.recordRendererReport',
        msg: report.kind,
        data: {
          eventName: report.eventName,
          durationMs: report.durationMs,
          at: report.at,
          payloadPreview,
          stack: report.stack,
          ...report.meta
        }
      })
    }
  }

  recordMainReport(report: MainPerfReport): void {
    if (!report || typeof report !== 'object') {
      return
    }

    const at = Number.isFinite(report.at) ? Number(report.at) : Date.now()
    const durationMs = Number.isFinite(report.durationMs) ? Number(report.durationMs) : 0
    const explicitLevel = report.level === 'warn' || report.level === 'error' ? report.level : null
    const severity =
      explicitLevel ??
      (durationMs >= MAIN_ERROR_MS ? 'error' : durationMs >= MAIN_WARN_MS ? 'warn' : null)

    const kind = report.kind ? `main.${report.kind}` : 'main.unknown'
    const eventName =
      typeof report.eventName === 'string' && report.eventName.trim().length > 0
        ? report.eventName.trim()
        : undefined

    const key = `main:${kind}:${eventName ?? 'none'}`
    this.updateAggregate(key, at, durationMs, severity)

    if (!severity) {
      return
    }

    const incident: PerfIncident = {
      kind,
      severity,
      at,
      eventName,
      durationMs,
      meta: report.meta
    }
    this.pushIncident(incident)
  }

  private evaluateSevereLagBurst(lagMs: number, now: number): void {
    if (lagMs < SEVERE_LAG_BURST_THRESHOLD_MS) {
      return
    }

    const windowStart = now - SEVERE_LAG_BURST_WINDOW_MS
    this.severeLagWindowHits = this.severeLagWindowHits.filter((ts) => ts >= windowStart)
    this.severeLagWindowHits.push(now)

    if (this.severeLagWindowHits.length < SEVERE_LAG_BURST_TRIGGER_COUNT) {
      return
    }

    if (now - this.lastSevereLagBurstAt < SEVERE_LAG_BURST_COOLDOWN_MS) {
      return
    }

    this.lastSevereLagBurstAt = now
    this.severeLagWindowHits = []

    const event: SevereLagBurstEvent = {
      thresholdMs: SEVERE_LAG_BURST_THRESHOLD_MS,
      windowMs: SEVERE_LAG_BURST_WINDOW_MS,
      cooldownMs: SEVERE_LAG_BURST_COOLDOWN_MS,
      triggerCount: SEVERE_LAG_BURST_TRIGGER_COUNT,
      latestLagMs: Math.round(lagMs),
      at: now
    }

    loopPerfLog.warn(
      `Severe event-loop lag window reached (${event.triggerCount}x >= ${event.thresholdMs}ms in ${Math.round(event.windowMs / 1000)}s)`
    )

    for (const listener of this.severeLagBurstListeners) {
      try {
        listener(event)
      } catch (error) {
        loopPerfLog.warn('Severe lag burst listener failed', { meta: toLogMeta({ error }) })
      }
    }
  }

  private recordEventLoopLag(
    lagMs: number,
    severity: 'warn' | 'error',
    tickSample?: EventLoopTickSample
  ): void {
    const now = Date.now()
    this.lastEventLoopLag = {
      lagMs: Math.round(lagMs),
      severity,
      at: now
    }
    markPerfEventLoopLag(this.lastEventLoopLag)
    this.evaluateSevereLagBurst(lagMs, now)
    this.loopLagAggregate.count += 1
    this.loopLagAggregate.lastAt = now
    this.loopLagAggregate.maxDurationMs = Math.max(this.loopLagAggregate.maxDurationMs, lagMs)
    if (severity === 'warn') this.loopLagAggregate.warnCount += 1
    else this.loopLagAggregate.errorCount += 1

    const incident: PerfIncident = {
      kind: 'event_loop.lag',
      severity,
      at: now,
      durationMs: lagMs
    }
    this.pushIncident(incident)

    // `lagMs >= 500` used to bypass this throttle outright, so a machine whose
    // median lag sits above 500ms rebuilt the whole diagnostic snapshot (context
    // table + polling diagnostics with three sorts + heap stats) on every tick.
    // The exemption is gone: severe lags are frequent enough that they have to
    // share the ordinary budget, and everything expensive below is built only
    // once this gate passes.
    const shouldEmit = this.shouldLog(`event_loop.lag:${severity}`, LOOP_LOG_THROTTLE_MS, now)
    if (shouldEmit) {
      const contexts = getPerfContextSnapshot(3)
      // The lag spans roughly [now - lagMs - tick, now]; the slack covers logging delays.
      const recentContexts = getRecentPerfContextSnapshot(lagMs + RECENT_CONTEXT_LAG_SLACK_MS, 3)
      const heapNow = Date.now()
      const heapStats =
        lagMs >= 500 && heapNow - this.lastHeapSnapshotAt >= this.heapSnapshotIntervalMs
          ? getHeapStatistics()
          : null
      if (heapStats) {
        this.lastHeapSnapshotAt = heapNow
      }
      const pollingDiagnostics = pollingService.getDiagnostics()
      const queueDepthByLane = pollingDiagnostics.queueDepthByLane ?? {
        critical: { queued: 0, inFlight: 0 },
        realtime: { queued: 0, inFlight: 0 },
        io: { queued: 0, inFlight: 0 },
        maintenance: { queued: 0, inFlight: 0 },
        serial: { queued: 0, inFlight: 0 }
      }
      const pollingActive = pollingDiagnostics.activeTasks.slice(0, 4).map((task) => ({
        id: task.id,
        lane: task.lane,
        ageMs: Math.round(task.ageMs),
        queueAgeMs: typeof task.queueAgeMs === 'number' ? Math.round(task.queueAgeMs) : undefined,
        schedulerDelayMs:
          typeof task.schedulerDelayMs === 'number' ? Math.round(task.schedulerDelayMs) : undefined,
        intervalMs: typeof task.intervalMs === 'number' ? Math.round(task.intervalMs) : undefined,
        lastDurationMs:
          typeof task.lastDurationMs === 'number' ? Math.round(task.lastDurationMs) : undefined,
        maxDurationMs:
          typeof task.maxDurationMs === 'number' ? Math.round(task.maxDurationMs) : undefined,
        count: task.count
      }))
      const pollingRecent = pollingDiagnostics.recentTasks
        .sort((a, b) => b.lastDurationMs - a.lastDurationMs)
        .slice(0, 3)
        .map((task) => ({
          id: task.id,
          lane: task.lane,
          durationMs: Math.round(task.lastDurationMs),
          ageMs: Math.max(0, now - task.lastEndAt),
          intervalMs: typeof task.intervalMs === 'number' ? Math.round(task.intervalMs) : undefined,
          schedulerDelayMs:
            typeof task.lastSchedulerDelayMs === 'number'
              ? Math.round(task.lastSchedulerDelayMs)
              : undefined,
          maxDurationMs: Math.round(task.maxDurationMs),
          maxSchedulerDelayMs:
            typeof task.maxSchedulerDelayMs === 'number'
              ? Math.round(task.maxSchedulerDelayMs)
              : undefined,
          droppedCount:
            typeof task.droppedCount === 'number' ? Math.round(task.droppedCount) : undefined,
          coalescedCount:
            typeof task.coalescedCount === 'number' ? Math.round(task.coalescedCount) : undefined,
          count: task.count,
          phaseDurations:
            typeof task.lastMeta === 'object' && task.lastMeta
              ? (task.lastMeta as { phaseDurations?: Record<string, number> }).phaseDurations
              : undefined
        }))
      const slowPollingRecent = pollingDiagnostics.recentTasks
        .filter((task) => now - task.lastEndAt <= 10000)
        .sort((a, b) => b.lastDurationMs - a.lastDurationMs)
        .slice(0, 3)
        .map((task) => ({
          id: task.id,
          lane: task.lane,
          durationMs: Math.round(task.lastDurationMs),
          ageMs: Math.max(0, now - task.lastEndAt),
          intervalMs: typeof task.intervalMs === 'number' ? Math.round(task.intervalMs) : undefined,
          schedulerDelayMs:
            typeof task.lastSchedulerDelayMs === 'number'
              ? Math.round(task.lastSchedulerDelayMs)
              : undefined,
          maxDurationMs: Math.round(task.maxDurationMs),
          maxSchedulerDelayMs:
            typeof task.maxSchedulerDelayMs === 'number'
              ? Math.round(task.maxSchedulerDelayMs)
              : undefined,
          droppedCount:
            typeof task.droppedCount === 'number' ? Math.round(task.droppedCount) : undefined,
          coalescedCount:
            typeof task.coalescedCount === 'number' ? Math.round(task.coalescedCount) : undefined,
          count: task.count,
          phaseDurations:
            typeof task.lastMeta === 'object' && task.lastMeta
              ? (task.lastMeta as { phaseDurations?: Record<string, number> }).phaseDurations
              : undefined
        }))
      const primaryContextEntry = selectPrimaryPerfContext(contexts)
      const primaryContext = primaryContextEntry
        ? `${primaryContextEntry.label} ${formatDuration(primaryContextEntry.durationMs)}`
        : undefined
      const primaryRecentContextEntry = selectPrimaryPerfContext(recentContexts)
      const primaryRecentContext = primaryRecentContextEntry
        ? `${primaryRecentContextEntry.label} ${formatDuration(primaryRecentContextEntry.durationMs)}`
        : undefined
      const primaryPollingActive = pollingActive[0]
        ? `${pollingActive[0].id} ${formatDuration(pollingActive[0].ageMs)}`
        : undefined
      const primaryPollingRecent = pollingRecent[0]
        ? `${pollingRecent[0].id} ${formatDuration(pollingRecent[0].durationMs)}`
        : undefined
      const pollingRecentMaxDurationMs = pollingRecent.reduce(
        (max, item) => Math.max(max, item.durationMs),
        0
      )
      const pollingRecentMaxSchedulerDelayMs = pollingRecent.reduce(
        (max, item) => Math.max(max, item.schedulerDelayMs ?? 0),
        0
      )
      const gcSince = now - (lagMs + RECENT_CONTEXT_LAG_SLACK_MS)
      const recentGc = this.recentGcPauses
        .filter((pause) => pause.at >= gcSince)
        .map((pause) => ({
          kind: pause.kind,
          durationMs: pause.durationMs,
          ageMs: Math.max(0, now - pause.at)
        }))
      const recentGcTotalMs = recentGc.reduce((sum, item) => sum + item.durationMs, 0)
      const recentIpc = this.recentMainIpc
        .filter(
          (entry) =>
            now - entry.at <= Math.max(RECENT_IPC_WINDOW_MS, lagMs + RECENT_CONTEXT_LAG_SLACK_MS)
        )
        .slice(-5)
        .reverse()
        .map((entry) => ({
          eventName: entry.eventName,
          durationMs: entry.durationMs,
          sync: entry.sync,
          ageMs: Math.max(0, now - entry.at)
        }))
      const loadAvg1m = Number((os.loadavg()[0] ?? 0).toFixed(2))
      const suspectedCause = inferEventLoopLagCause({
        lagMs,
        contextsCount: contexts.length,
        recentContextsCount: recentContexts.length,
        pollingActiveCount: pollingActive.length,
        queueDepthByLane,
        pollingRecentMaxDurationMs,
        pollingRecentMaxSchedulerDelayMs,
        cpuTotalMs: tickSample?.cpuTotalMs,
        gcTotalMs: recentGcTotalMs > 0 ? recentGcTotalMs : undefined,
        wallSkewMs: tickSample?.wallSkewMs
      })
      const diagnosticKey = `${primaryContext ?? 'none'}|${primaryRecentContext ?? 'none'}|${primaryPollingRecent ?? 'none'}|${suspectedCause ?? 'none'}`
      const diagnosticCauseChanged = diagnosticKey !== this.lastLoopDiagnosticKey
      if (diagnosticCauseChanged) {
        this.lastLoopDiagnosticKey = diagnosticKey
      }
      const diagnosticThrottleMs =
        severity === 'error' ? LOOP_DIAGNOSTIC_ERROR_THROTTLE_MS : LOOP_DIAGNOSTIC_WARN_THROTTLE_MS
      // `diagnosticCauseChanged` is a fast path for a genuinely new cause, but the
      // key embeds the duration-sorted top polling task, so it churns on almost every
      // tick: the user's dev log has 622 distinct keys across 1,266 lag events, which
      // made the `||` short-circuit bypass the throttle entirely. Keep the fast path,
      // but floor it so a flapping key collapses into one line per window.
      const shouldLogDiagnostic =
        lagMs >= 500 &&
        ((diagnosticCauseChanged &&
          this.shouldLog(
            `event_loop.lag:diagnostic:cause:${severity}`,
            LOOP_DIAGNOSTIC_CAUSE_THROTTLE_MS,
            now
          )) ||
          (lagMs >= LOOP_LAG_ERROR_MS &&
            this.shouldLog(`event_loop.lag:diagnostic:${severity}`, diagnosticThrottleMs, now)))
      const messageHints = [
        primaryContext ? `context=${primaryContext}` : null,
        primaryRecentContext ? `ended=${primaryRecentContext}` : null,
        primaryPollingActive ? `polling=${primaryPollingActive}` : null,
        primaryPollingRecent ? `recent=${primaryPollingRecent}` : null,
        tickSample
          ? `cpu=${tickSample.cpuTotalMs}ms(u${tickSample.cpuUserMs}/s${tickSample.cpuSystemMs})`
          : null,
        recentGcTotalMs >= 50 ? `gc=${recentGcTotalMs}ms` : null,
        tickSample && Math.abs(tickSample.wallSkewMs) >= 500
          ? `skew=${tickSample.wallSkewMs}ms`
          : null,
        suspectedCause ? `suspect=${suspectedCause}` : null
      ].filter(Boolean)
      const message = messageHints.length
        ? `Event loop lag ${formatDuration(lagMs)} (${messageHints.join(' | ')})`
        : `Event loop lag ${formatDuration(lagMs)}`
      const lastSlowIpc = this.lastSlowIpc
        ? {
            kind: this.lastSlowIpc.kind,
            eventName: this.lastSlowIpc.eventName,
            durationMs: Math.round(this.lastSlowIpc.durationMs),
            ageMs: Math.max(0, now - this.lastSlowIpc.at)
          }
        : undefined
      const meta = toLogMeta({
        lagMs: Math.round(lagMs),
        contexts,
        primaryContext,
        recentContexts,
        primaryRecentContext,
        pollingActive,
        pollingRecent,
        primaryPollingActive,
        primaryPollingRecent,
        queueDepthByLane,
        pollingDroppedCount:
          typeof pollingDiagnostics.droppedCount === 'number'
            ? Math.round(pollingDiagnostics.droppedCount)
            : undefined,
        pollingCoalescedCount:
          typeof pollingDiagnostics.coalescedCount === 'number'
            ? Math.round(pollingDiagnostics.coalescedCount)
            : undefined,
        suspectedCause,
        cpu: tickSample
          ? {
              userMs: tickSample.cpuUserMs,
              systemMs: tickSample.cpuSystemMs,
              totalMs: tickSample.cpuTotalMs,
              ratio: tickSample.cpuRatio
            }
          : undefined,
        wallSkewMs: tickSample?.wallSkewMs,
        loadAvg1m,
        recentGc: recentGc.length > 0 ? recentGc : undefined,
        recentIpc: recentIpc.length > 0 ? recentIpc : undefined,
        lastSlowIpc,
        slowPollingRecent,
        heap: heapStats
          ? {
              totalHeapSize: heapStats.total_heap_size,
              usedHeapSize: heapStats.used_heap_size,
              heapSizeLimit: heapStats.heap_size_limit
            }
          : undefined
      })
      if (shouldEmit) {
        if (severity === 'error') {
          loopPerfLog.error(message, { meta })
        } else {
          loopPerfLog.warn(message, { meta })
        }
      }

      if (shouldLogDiagnostic) {
        loopPerfLog.warn(`Event loop lag diagnostics ${formatDuration(lagMs)}`, {
          meta: toLogMeta({ lagMs: Math.round(lagMs), slowPollingRecent })
        })
      }

      if (shouldEmit) {
        appendWorkflowDebugLog({
          hid: 'H4',
          loc: 'perf-monitor.recordEventLoopLag',
          msg: 'event_loop.lag',
          data: {
            lagMs,
            severity,
            contexts,
            recentContexts,
            pollingActive,
            pollingRecent,
            cpu: tickSample,
            wallSkewMs: tickSample?.wallSkewMs,
            loadAvg1m,
            recentGc,
            recentIpc,
            lastSlowIpc,
            slowPollingRecent
          }
        })
      }
    }
  }

  private pushIncident(incident: PerfIncident): void {
    pushWithCap(this.incidents, incident, MAX_INCIDENTS)
  }

  private updateAggregate(
    key: string,
    at: number,
    durationMs: number,
    severity: 'warn' | 'error' | null
  ): void {
    const agg = this.ipcAggregates.get(key) ?? {
      count: 0,
      warnCount: 0,
      errorCount: 0,
      maxDurationMs: 0,
      lastAt: 0
    }
    agg.count += 1
    agg.lastAt = at
    agg.maxDurationMs = Math.max(agg.maxDurationMs, durationMs)
    if (severity === 'warn') agg.warnCount += 1
    if (severity === 'error') agg.errorCount += 1
    this.ipcAggregates.set(key, agg)
  }

  flushSummary(): void {
    this.sampleEventLoopDelay()
    const snapshot = this.incidents.slice()
    if (snapshot.length === 0) return

    const errorCount = snapshot.filter((item) => item.severity === 'error').length
    const kinds = summarizeIncidentKinds(snapshot)

    // Show top slow incidents
    const slow = pickTopSlowIncidents(snapshot)

    const topSlowForLog = slow
      .filter((incident) => (incident.durationMs ?? 0) >= PERF_SUMMARY_TOP_SLOW_MIN_MS)
      .slice(0, PERF_SUMMARY_LOG_TOP_LIMIT)
    const shouldLogSummary =
      errorCount > 0 ||
      topSlowForLog.some((incident) => (incident.durationMs ?? 0) >= PERF_SUMMARY_LOG_SLOW_MS)

    if (shouldLogSummary) {
      perfLog.warn(`Perf summary (last ${snapshot.length})`, { meta: { kinds } })
      for (const incident of topSlowForLog) {
        const name = incident.eventName ?? incident.kind
        perfLog.warn(`Top slow: ${name} ${formatDuration(incident.durationMs ?? 0)}`)
      }
    }
    const topEvents = buildTopEvents(snapshot)
    const topPhaseCodes = buildTopPhaseCodes(snapshot)

    perfSummaryReporter?.({
      at: Date.now(),
      total: snapshot.length,
      errorCount,
      kinds,
      topSlow: slow.map((incident) => ({
        name: incident.eventName ?? incident.kind,
        durationMs: Math.round(incident.durationMs ?? 0)
      })),
      topEvents,
      topPhaseCodes
    })

    // Reset snapshot window while keeping aggregates.
    this.incidents = []
  }
}

export const perfMonitor = new PerfMonitor()

export function registerPerfReportListener(): () => void {
  const handler = (_event: IpcMainEvent, report: RendererPerfReport) => {
    if (!report || typeof report !== 'object') return
    if (!report.eventName || typeof report.eventName !== 'string') return
    if (!Number.isFinite(report.durationMs)) return
    if (!Number.isFinite(report.at)) return

    perfMonitor.recordRendererReport(report)
  }

  ipcMain.on(PERF_REPORT_CHANNEL, handler)

  return () => {
    ipcMain.off(PERF_REPORT_CHANNEL, handler)
  }
}
