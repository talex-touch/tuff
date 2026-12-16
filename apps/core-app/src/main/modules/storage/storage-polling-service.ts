import type { StorageCache } from './storage-cache'
import { createLogger } from '../../utils/logger'

const storagePollingLog = createLogger('Storage').child('Polling')
const PERSIST_RETRY_MAX_ATTEMPTS = 8
const PERSIST_RETRY_MAX_DELAY_MS = 5 * 60_000
const PERSIST_FAILURE_LOG_INTERVAL_MS = 60_000

interface PersistFailureState {
  attempts: number
  nextRetryAt: number
  lastLoggedAt: number
  quarantined: boolean
}

/**
 * StoragePollingService - Demand-scheduled dirty config persistence service.
 *
 * Uses a single coalesced dirty timeout armed ONLY when configs are modified or awaiting retry,
 * guaranteeing 0 Hz idle timer wakeups when storage is clean.
 */
export class StoragePollingService {
  private cache: StorageCache
  private saveFn: (name: string) => Promise<number>
  private isRunning = false
  private pollingInterval: number
  private flushTimer: NodeJS.Timeout | null = null
  private saveInFlight = false
  private rescheduleAfterInFlight = false
  private pendingWidgetTimers = new Map<string, NodeJS.Timeout>()
  private persistFailures = new Map<string, PersistFailureState>()

  constructor(
    cache: StorageCache,
    saveFn: (name: string) => Promise<number>,
    pollingInterval: number = 5000
  ) {
    this.cache = cache
    this.saveFn = saveFn
    this.pollingInterval = pollingInterval
  }

  notifyConfigChanged(name: string): void {
    this.persistFailures.delete(name)
    if (this.isRunning) {
      this.scheduleFlush(this.pollingInterval)
    }
  }

  /**
   * Start demand-scheduled persistence (0 Hz when clean; arms only if dirty configs exist).
   */
  start(): void {
    if (this.isRunning) {
      return
    }

    this.isRunning = true
    storagePollingLog.info('Started demand-scheduled storage persistence service', {
      meta: { coalesceDelaySeconds: this.pollingInterval / 1000 }
    })

    if (this.cache.getDirtyConfigs().length > 0) {
      this.scheduleFlush(this.pollingInterval)
    }
  }

  /**
   * Stop demand-scheduled persistence and perform final save.
   */
  async stop(): Promise<void> {
    if (!this.isRunning) {
      return
    }

    this.isRunning = false
    this.clearFlushTimer()
    for (const timer of this.pendingWidgetTimers.values()) {
      clearTimeout(timer)
    }
    this.pendingWidgetTimers.clear()

    await this.forceSave()
  }

  private clearFlushTimer(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
  }

  private scheduleFlush(delayMs: number): void {
    if (!this.isRunning) return
    if (this.saveInFlight) {
      this.rescheduleAfterInFlight = true
      return
    }
    if (this.flushTimer) {
      // Already armed; keep earliest pending flush.
      return
    }

    const safeDelay = Math.max(50, Math.floor(delayMs))
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      void this.runScheduledSave()
    }, safeDelay)
    this.flushTimer.unref?.()
  }

  private computeNextDirtyDelayMs(now: number): number | null {
    const dirtyConfigs = this.cache.getDirtyConfigs()
    if (dirtyConfigs.length === 0) return null

    let earliestDelayMs: number | null = null
    for (const name of dirtyConfigs) {
      const failure = this.persistFailures.get(name)
      if (failure?.quarantined) continue
      const delay = failure ? Math.max(50, failure.nextRetryAt - now) : this.pollingInterval
      if (earliestDelayMs === null || delay < earliestDelayMs) {
        earliestDelayMs = delay
      }
    }
    return earliestDelayMs
  }

  private async runScheduledSave(): Promise<void> {
    if (!this.isRunning || this.saveInFlight) return
    this.saveInFlight = true
    this.rescheduleAfterInFlight = false
    try {
      await this.performSave()
    } finally {
      this.saveInFlight = false
      if (this.isRunning) {
        const nextDelay = this.computeNextDirtyDelayMs(Date.now())
        if (nextDelay !== null) {
          this.scheduleFlush(nextDelay)
        } else if (this.rescheduleAfterInFlight && this.cache.getDirtyConfigs().length > 0) {
          this.scheduleFlush(this.pollingInterval)
        }
      }
      this.rescheduleAfterInFlight = false
    }
  }

  private async performSave(): Promise<void> {
    const now = Date.now()
    const dirtyConfigs = this.cache.getDirtyConfigs().filter((name) => {
      const failure = this.persistFailures.get(name)
      return !failure?.quarantined && (!failure || failure.nextRetryAt <= now)
    })

    if (dirtyConfigs.length === 0) {
      return
    }

    const t0 = performance.now()
    const results = await Promise.allSettled(
      dirtyConfigs.map(async (name) => {
        const saveStart = performance.now()
        const revision = await this.saveFn(name)
        return { name, revision, durationMs: Math.round(performance.now() - saveStart) }
      })
    )

    results.forEach((result, index) => {
      const name = dirtyConfigs[index]!
      if (result.status === 'fulfilled') {
        if (this.cache.getVersion(name) === result.value.revision) {
          this.cache.clearDirty(name)
        }
        this.persistFailures.delete(name)
        return
      }

      const previous = this.persistFailures.get(name)
      const attempts = (previous?.attempts ?? 0) + 1
      const quarantined = attempts >= PERSIST_RETRY_MAX_ATTEMPTS
      const retryDelayMs = Math.min(
        PERSIST_RETRY_MAX_DELAY_MS,
        Math.max(1_000, this.pollingInterval) * 2 ** Math.min(attempts - 1, 10)
      )
      const shouldLog =
        attempts === 1 ||
        quarantined ||
        !previous ||
        now - previous.lastLoggedAt >= PERSIST_FAILURE_LOG_INTERVAL_MS
      const lastLoggedAt = shouldLog ? now : (previous?.lastLoggedAt ?? 0)

      this.persistFailures.set(name, {
        attempts,
        nextRetryAt: quarantined ? Number.POSITIVE_INFINITY : now + retryDelayMs,
        lastLoggedAt,
        quarantined
      })

      if (shouldLog) {
        storagePollingLog.error(
          quarantined ? 'Config persistence quarantined' : 'Config persistence deferred',
          {
            error: result.reason,
            meta: {
              configName: name,
              attempts,
              retryDelayMs: quarantined ? 0 : retryDelayMs,
              quarantined
            }
          }
        )
      }
    })

    const totalMs = Math.round(performance.now() - t0)
    if (totalMs > 500) {
      const details = results
        .filter(
          (
            result
          ): result is PromiseFulfilledResult<{
            name: string
            revision: number
            durationMs: number
          }> => result.status === 'fulfilled'
        )
        .map((result) => `${result.value.name}=${result.value.durationMs}ms`)
        .join(' ')
      storagePollingLog.warn('Slow dirty config save', {
        meta: { durationMs: totalMs, configCount: dirtyConfigs.length, details }
      })
    }
  }

  private async saveConfig(name: string): Promise<void> {
    const revision = await this.saveFn(name)
    if (this.cache.getVersion(name) === revision) {
      this.cache.clearDirty(name)
    }
    this.persistFailures.delete(name)
  }

  /**
   * Force save all dirty configs immediately.
   */
  async forceSave(): Promise<void> {
    this.clearFlushTimer()
    const dirtyConfigs = this.cache.getDirtyConfigs()

    if (dirtyConfigs.length === 0) {
      return
    }

    const results = await Promise.allSettled(dirtyConfigs.map((name) => this.saveConfig(name)))

    const successCount = results.filter((r) => r.status === 'fulfilled').length
    const failCount = results.filter((r) => r.status === 'rejected').length

    if (successCount > 0 || failCount > 0) {
      storagePollingLog.info('Force saved dirty configs', {
        meta: { successCount, failCount, totalCount: dirtyConfigs.length }
      })
    }

    if (failCount > 0) {
      storagePollingLog.error('Force save failed for dirty configs', {
        meta: { failCount, totalCount: dirtyConfigs.length }
      })
    }
  }

  /**
   * Update coalesce flush delay.
   */
  setInterval(ms: number): void {
    this.pollingInterval = ms

    if (this.isRunning && this.flushTimer) {
      this.clearFlushTimer()
      this.scheduleFlush(this.pollingInterval)
    }
  }

  /**
   * Get current status (for debugging).
   */
  getStatus(): {
    isRunning: boolean
    pollingInterval: number
    dirtyCount: number
  } {
    return {
      isRunning: this.isRunning,
      pollingInterval: this.pollingInterval,
      dirtyCount: this.cache.getDirtyConfigs().length
    }
  }

  /**
   * Schedule a widget update with deduplication.
   * Short-interval calls to the same widget only execute the last one.
   */
  scheduleWidgetUpdate(widgetId: string, callback: () => void): void {
    const existing = this.pendingWidgetTimers.get(widgetId)
    if (existing) {
      clearTimeout(existing)
    }

    const timer = setTimeout(() => {
      this.pendingWidgetTimers.delete(widgetId)
      callback()
    }, 100)
    timer.unref?.()

    this.pendingWidgetTimers.set(widgetId, timer)
  }
}
