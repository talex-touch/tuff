import chalk from 'chalk'
import { operationalErrorService } from '../../../../observability'
import type { ScannedAppInfo } from '../app-types'
import { LogStyle } from '../app-utils'

// Per-path resolution retry (F1). A transient failure — chunk load, mdls throttle, Spotlight lag,
// bundle mid-write — is retried out of band so the watch route (and its source mutation lease) is
// not held for the whole backoff. Retries are scheduled, never awaited inline.
export const APP_RESOLUTION_RETRY_DELAYS_MS = [2_000, 8_000, 30_000] as const
export const APP_RESOLUTION_RETRY_MAX_TRACKED_PATHS = 64
// Dead-letter sweep runs only while the set is non-empty and is torn down as soon as it drains,
// so an idle app index holds zero timers.
export const APP_RESOLUTION_DEAD_LETTER_SWEEP_INTERVAL_MS = 10 * 60 * 1000
export const APP_RESOLUTION_DEAD_LETTER_MAX_SWEEPS = 3
export const APP_RESOLUTION_DEAD_LETTER_MAX_ENTRIES = 64

export interface AppResolutionRetryEntry {
  /** Retries already scheduled for this path; indexes into APP_RESOLUTION_RETRY_DELAYS_MS. */
  attempt: number
  managedEntry: boolean
  timer: NodeJS.Timeout | null
}

export interface AppResolutionDeadLetterEntry {
  managedEntry: boolean
  sweeps: number
  lastError: string
}

export interface AppResolutionRetryServiceOptions {
  isShuttingDown: () => boolean
  processAppPath: (
    appPath: string,
    options: { managedEntry?: boolean; scheduleRetry?: boolean }
  ) => Promise<{ success: boolean; appInfo?: ScannedAppInfo }>
  publishRecoveredApp: (appInfo: ScannedAppInfo) => Promise<void>
  logApp: (
    message: string,
    style?: (message: string) => string,
    meta?: Record<string, unknown>
  ) => void
}

/** Manages out-of-band retry backoffs and dead-letter sweeps for transient app resolution errors. */
export class AppResolutionRetryService {
  public readonly retries = new Map<string, AppResolutionRetryEntry>()
  public readonly deadLetters = new Map<string, AppResolutionDeadLetterEntry>()
  public sweepTimer: NodeJS.Timeout | null = null

  constructor(private readonly options: AppResolutionRetryServiceOptions) {}

  public handleFailure(
    appPath: string,
    error: unknown,
    options: { managedEntry?: boolean; scheduleRetry?: boolean } = {}
  ): void {
    if (options.scheduleRetry === false || this.options.isShuttingDown()) return

    const managedEntry = options.managedEntry === true
    const existing = this.retries.get(appPath)
    const attempt = existing?.attempt ?? 0
    if (existing?.timer) clearTimeout(existing.timer)

    const delayMs = APP_RESOLUTION_RETRY_DELAYS_MS[attempt]
    if (delayMs === undefined) {
      this.moveToDeadLetter(appPath, error, managedEntry, attempt, 'retries-exhausted')
      return
    }
    if (!existing && this.retries.size >= APP_RESOLUTION_RETRY_MAX_TRACKED_PATHS) {
      // Too many paths are failing at once to give this one a ladder of its own; it skips straight
      // to the sweep, which is the bounded queue the ladder would have handed it to anyway.
      this.moveToDeadLetter(appPath, error, managedEntry, attempt, 'retry-slots-full')
      return
    }

    const timer = setTimeout(() => {
      const entry = this.retries.get(appPath)
      if (entry) entry.timer = null
      void this.retryPath(appPath, managedEntry)
    }, delayMs)
    timer.unref?.()
    // The attempt counter must survive the timer firing, otherwise the ladder restarts at its
    // first delay on every failure and never reaches the dead letter.
    this.retries.set(appPath, { attempt: attempt + 1, managedEntry, timer })

    this.options.logApp(
      `App resolution failed, retry ${attempt + 1}/${APP_RESOLUTION_RETRY_DELAYS_MS.length} in ${Math.round(
        delayMs / 1000
      )}s: ${chalk.yellow(appPath)}`,
      LogStyle.warning
    )
  }

  private async retryPath(appPath: string, managedEntry: boolean): Promise<void> {
    if (this.options.isShuttingDown()) return
    try {
      const result = await this.options.processAppPath(appPath, { managedEntry })
      if (this.options.isShuttingDown() || !result.success || !result.appInfo) return
      this.options.logApp(
        `App resolution recovered on retry: ${chalk.green(appPath)}`,
        LogStyle.success
      )
      await this.publishRecovered(result.appInfo)
    } catch (error) {
      this.options.logApp('App resolution retry failed', LogStyle.warning, {
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  /**
   * A retry runs outside the watch route, so nothing downstream publishes its record; the provider
   * has to hand the recovered app to the runtime itself or the row would stay out of the index.
   */
  private async publishRecovered(appInfo: ScannedAppInfo): Promise<void> {
    try {
      await this.options.publishRecoveredApp(appInfo)
    } catch (error) {
      this.options.logApp('Failed to publish recovered app resolution', LogStyle.warning, {
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private moveToDeadLetter(
    appPath: string,
    error: unknown,
    managedEntry: boolean,
    attempts: number,
    cause: 'retries-exhausted' | 'retry-slots-full'
  ): void {
    const existing = this.retries.get(appPath)
    if (existing?.timer) clearTimeout(existing.timer)
    this.retries.delete(appPath)

    const message = error instanceof Error ? error.message : String(error)
    const report = operationalErrorService.report({
      domain: 'app-index',
      operation: 'resolve-path',
      error: error instanceof Error ? error : new Error(message),
      code: 'APP_INDEX_RESOLVE_RETRIES_EXHAUSTED',
      userImpact: 'degraded',
      context: { attempts, cause }
    })

    if (
      !this.deadLetters.has(appPath) &&
      this.deadLetters.size >= APP_RESOLUTION_DEAD_LETTER_MAX_ENTRIES
    ) {
      const oldest = this.deadLetters.keys().next()
      if (!oldest.done) this.deadLetters.delete(oldest.value)
    }
    this.deadLetters.set(appPath, { managedEntry, sweeps: 0, lastError: message })

    this.options.logApp(
      cause === 'retries-exhausted'
        ? `App resolution exhausted ${attempts} retries, parked for sweep: ${chalk.yellow(appPath)}`
        : `App resolution retry slots are full, parked for sweep without retrying: ${chalk.yellow(
            appPath
          )}`,
      LogStyle.error,
      { reportId: report.id, deadLetters: this.deadLetters.size }
    )
    this.ensureSweep()
  }

  /** The sweep exists only while something is parked, so an idle app index holds no timer. */
  private ensureSweep(): void {
    if (this.sweepTimer || this.options.isShuttingDown()) return
    if (this.deadLetters.size === 0) return

    const timer = setInterval(() => {
      void this.sweepDeadLetters()
    }, APP_RESOLUTION_DEAD_LETTER_SWEEP_INTERVAL_MS)
    timer.unref?.()
    this.sweepTimer = timer
  }

  private stopSweep(): void {
    if (!this.sweepTimer) return
    clearInterval(this.sweepTimer)
    this.sweepTimer = null
  }

  public async sweepDeadLetters(): Promise<void> {
    if (this.options.isShuttingDown()) {
      this.stopSweep()
      return
    }

    for (const [appPath, entry] of [...this.deadLetters]) {
      // A later watch event can put a parked path back on the ladder. The ladder then owns it: it
      // ends either by resolving the path (which clears both maps) or by parking it here again,
      // whereas a sweep running in parallel would only race it and leave a retry entry that
      // nothing re-arms.
      if (this.retries.has(appPath)) continue

      if (entry.sweeps >= APP_RESOLUTION_DEAD_LETTER_MAX_SWEEPS) {
        this.deadLetters.delete(appPath)
        this.options.logApp(
          `Dropping app path that stayed unresolvable across ${entry.sweeps} sweeps: ${chalk.yellow(
            appPath
          )}`,
          LogStyle.warning,
          { lastError: entry.lastError }
        )
        continue
      }

      entry.sweeps += 1
      // The sweep is the ladder's continuation, not a new failure, so it must not re-enter the
      // backoff schedule — the sweep count is what bounds it from here.
      const result = await this.options.processAppPath(appPath, {
        managedEntry: entry.managedEntry,
        scheduleRetry: false
      })
      if (this.options.isShuttingDown()) {
        this.stopSweep()
        return
      }
      if (result.success && result.appInfo) {
        this.options.logApp(
          `App resolution recovered on sweep: ${chalk.green(appPath)}`,
          LogStyle.success
        )
        await this.publishRecovered(result.appInfo)
      }
    }

    if (this.deadLetters.size === 0) this.stopSweep()
  }

  /** Called whenever a path reaches a terminal state (resolved, not an app, or removed). */
  public forgetFailure(appPath: string): void {
    const retry = this.retries.get(appPath)
    if (retry) {
      if (retry.timer) clearTimeout(retry.timer)
      this.retries.delete(appPath)
    }
    if (this.deadLetters.delete(appPath)) {
      if (this.deadLetters.size === 0) this.stopSweep()
    }
  }

  public clearTimers(): void {
    for (const entry of this.retries.values()) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.timer = null
    }
    this.retries.clear()
    this.deadLetters.clear()
    this.stopSweep()
  }
}
