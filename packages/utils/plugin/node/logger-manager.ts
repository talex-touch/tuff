import type { ITouchPlugin } from '..'
import type { LogItem } from '../log/types'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { structuredStrictStringify } from '../../common/utils/index'

const GLOBAL_FLUSH_INTERVAL_MS = 5_000

/**
 * Single process-wide dirty-only flush scheduler shared by all PluginLoggerManager instances.
 * Arms at most one unref'd timer while at least one logger buffer has unflushed entries,
 * guaranteeing 0 timers and 0 idle wakeups when no plugin is logging.
 */
class GlobalPluginLoggerFlushScheduler {
  private readonly dirtyManagers = new Set<PluginLoggerManager>()
  private timer: ReturnType<typeof setTimeout> | null = null

  markDirty(manager: PluginLoggerManager): void {
    this.dirtyManagers.add(manager)
    if (this.timer !== null) {
      return
    }
    const timer = setTimeout(() => {
      this.timer = null
      void this.flushDirty()
    }, GLOBAL_FLUSH_INTERVAL_MS)
    if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
      timer.unref()
    }
    this.timer = timer
  }

  unmark(manager: PluginLoggerManager): void {
    this.dirtyManagers.delete(manager)
    if (this.dirtyManagers.size === 0 && this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  hasActiveTimer(): boolean {
    return this.timer !== null
  }

  getDirtyCount(): number {
    return this.dirtyManagers.size
  }

  async flushDirty(): Promise<void> {
    if (this.dirtyManagers.size === 0) {
      return
    }
    const batch = Array.from(this.dirtyManagers)
    this.dirtyManagers.clear()
    await Promise.allSettled(
      batch.map((manager) =>
        manager.flush().catch(() => {
          // swallow flush failures in background batch; manager retains buffer if needed
        }),
      ),
    )
  }
}

const globalLoggerFlushScheduler = new GlobalPluginLoggerFlushScheduler()

/**
 * PluginLoggerManager is responsible for managing and writing logs for a specific plugin.
 */
export class PluginLoggerManager {
  private readonly pluginInfo: ITouchPlugin
  private readonly pluginLogDir: string
  private readonly sessionLogPath: string
  private readonly pluginInfoPath: string
  private readonly sessionStart: string
  private buffer: LogItem[] = []
  private onLogAppend?: (log: LogItem) => void
  private flushInFlight: Promise<void> | null = null
  private pendingFlush = false
  private destroyed = false

  /**
   * Initializes a new PluginLoggerManager instance.
   * @param baseDir - Base directory to store logs.
   * @param pluginInfo - Plugin information for logging context.
   * @param onLogAppend - Optional callback to be invoked when a log is appended.
   */
  constructor(baseDir: string, pluginInfo: ITouchPlugin, onLogAppend?: (log: LogItem) => void) {
    this.pluginInfo = pluginInfo
    this.onLogAppend = onLogAppend
    this.sessionStart = new Date().toISOString()
    const timestamp = this.sessionStart.replace(/[:.]/g, '-')
    const sessionFolder = `${timestamp}_${pluginInfo.name.replace(/[^\w-]/g, '_')}`

    this.pluginLogDir = path.resolve(baseDir, 'logs', sessionFolder)
    this.sessionLogPath = path.resolve(this.pluginLogDir, 'session.log')
    this.pluginInfoPath = path.resolve(this.pluginLogDir, 'touch-plugin.info')
  }

  /**
   * Returns true if the global dirty-only flush scheduler currently has an active timer.
   */
  public static hasActiveFlushTimer(): boolean {
    return globalLoggerFlushScheduler.hasActiveTimer()
  }

  /**
   * Returns the number of logger managers currently queued for dirty flush.
   */
  public static getScheduledDirtyCount(): number {
    return globalLoggerFlushScheduler.getDirtyCount()
  }

  /**
   * Appends a new log item to the buffer.
   * @param log - The log entry to append.
   */
  append(log: LogItem): void {
    this.buffer.push(log)
    this.onLogAppend?.(log)
    if (!this.destroyed) {
      globalLoggerFlushScheduler.markDirty(this)
    }
  }

  /**
   * Flushes all buffered log items to the current session log file.
   */
  async flush(): Promise<void> {
    if (this.flushInFlight) {
      this.pendingFlush = true
      return this.flushInFlight
    }

    globalLoggerFlushScheduler.unmark(this)

    this.flushInFlight = this.flushLoop().finally(() => {
      this.flushInFlight = null
      if (!this.destroyed && this.buffer.length > 0) {
        globalLoggerFlushScheduler.markDirty(this)
      }
    })

    return this.flushInFlight
  }

  /**
   * Returns the path to the current session log file.
   * @returns The path to the session log.
   */
  public getSessionLogPath(): string {
    return this.sessionLogPath
  }

  /**
   * Returns the current log buffer.
   * @returns An array of log items.
   */
  public getBuffer(): LogItem[] {
    return this.buffer
  }

  /**
   * Stops the flush interval and ensures remaining logs are written.
   */
  async destroy(): Promise<void> {
    this.destroyed = true
    globalLoggerFlushScheduler.unmark(this)
    await this.flush()
  }

  /**
   * Creates the touch-plugin.info file with plugin information.
   */
  private async writePluginInfoFile(): Promise<void> {
    const pluginInfo = {
      name: this.pluginInfo.name,
      version: this.pluginInfo.version,
      description: this.pluginInfo.desc,
      sessionStart: this.sessionStart,
      icon: this.pluginInfo.icon,
      platforms: this.pluginInfo.platforms,
      status: this.pluginInfo.status,
      features: this.pluginInfo.features.map(feature => ({
        id: feature.id,
        name: feature.name,
        desc: feature.desc,
      })),
    }

    await fs.writeFile(this.pluginInfoPath, JSON.stringify(pluginInfo, null, 2))
  }

  /**
   * Ensures the log directory and related files exist.
   */
  private async ensureLogEnvironment(forceInfo = false): Promise<void> {
    await fs.mkdir(this.pluginLogDir, { recursive: true })
    await fs.appendFile(this.sessionLogPath, '')

    if (forceInfo || !existsSync(this.pluginInfoPath)) {
      await this.writePluginInfoFile()
    }
  }

  private async flushLoop(): Promise<void> {
    do {
      this.pendingFlush = false
      if (this.buffer.length === 0) {
        return
      }

      const batch = this.buffer
      this.buffer = []
      const lines = `${batch.map(item => structuredStrictStringify(item)).join('\n')}\n`

      try {
        await this.ensureLogEnvironment()
        await fs.appendFile(this.sessionLogPath, lines)
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
          await this.ensureLogEnvironment(true)
          await fs.appendFile(this.sessionLogPath, lines)
        } else {
          this.buffer = batch.concat(this.buffer)
          throw error
        }
      }
    } while (this.pendingFlush || this.buffer.length > 0)
  }
}
