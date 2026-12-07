import { selectNextMeeting } from './meeting-link-extractor'
import type { MacCalendarReader } from './calendar-reader'
import type { MacCalendarSettings, NextMeetingSummary } from './types'

export interface MenuBarSummaryTarget {
  setMeetingSummaryTitle: (title: string | null, tooltip?: string | null) => void
}

export interface CalendarTraySummaryBridgeOptions {
  reader: MacCalendarReader
  getSettings: () => MacCalendarSettings
  target: MenuBarSummaryTarget
  now?: () => number
  onSummaryChanged?: (summary: NextMeetingSummary | null) => void
}

/**
 * Optional macOS menu-bar / tray next-meeting countdown controller.
 *
 * Strict zero-cost invariant (#20):
 * - When `enabled === false` OR `showInMenuBar === false` OR non-macOS, allocates ZERO timers,
 *   runs ZERO background reads, and clears any previous menu-bar title.
 */
export class CalendarTraySummaryBridge {
  private readonly reader: MacCalendarReader
  private readonly getSettings: () => MacCalendarSettings
  private readonly target: MenuBarSummaryTarget
  private readonly now: () => number
  private readonly onSummaryChanged?: (summary: NextMeetingSummary | null) => void

  private timer: ReturnType<typeof setInterval> | null = null
  private currentIntervalMs: number | null = null
  private lastTitle: string | null = null
  private lastSummary: NextMeetingSummary | null = null
  private refreshing = false
  private destroyed = false

  constructor(options: CalendarTraySummaryBridgeOptions) {
    this.reader = options.reader
    this.getSettings = options.getSettings
    this.target = options.target
    this.now = options.now ?? Date.now
    this.onSummaryChanged = options.onSummaryChanged
  }

  isActive(): boolean {
    return this.timer !== null
  }

  getLastSummary(): NextMeetingSummary | null {
    return this.lastSummary
  }

  getLastTitle(): string | null {
    return this.lastTitle
  }

  /** Reconciles timer ownership with the latest settings. */
  sync(): void {
    if (this.destroyed) {
      this.stop()
      return
    }
    const settings = this.getSettings()
    if (!this.reader.isSupportedPlatform() || !settings.enabled || !settings.showInMenuBar) {
      this.stop()
      return
    }

    if (this.timer && this.currentIntervalMs === settings.refreshIntervalMs) {
      return
    }

    this.clearTimer()
    this.currentIntervalMs = settings.refreshIntervalMs
    const handle = setInterval(() => {
      void this.refreshOnce()
    }, settings.refreshIntervalMs)
    handle.unref?.()
    this.timer = handle

    void this.refreshOnce()
  }

  async refreshOnce(forceRefresh = false): Promise<NextMeetingSummary | null> {
    if (this.destroyed) return null
    const settings = this.getSettings()
    if (!this.reader.isSupportedPlatform() || !settings.enabled || !settings.showInMenuBar) {
      this.applySummary(null)
      return null
    }
    if (this.refreshing) {
      return this.lastSummary
    }
    this.refreshing = true
    try {
      const result = await this.reader.readUpcomingEvents(settings, { forceRefresh })
      if (this.destroyed) return null
      if (!result.ok) {
        this.applySummary(null)
        return null
      }
      const next = selectNextMeeting(result.data, { nowMs: this.now() })
      this.applySummary(next)
      return next
    } catch {
      this.applySummary(null)
      return null
    } finally {
      this.refreshing = false
    }
  }

  stop(): void {
    this.clearTimer()
    this.applySummary(null)
  }

  destroy(): void {
    this.destroyed = true
    this.stop()
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.currentIntervalMs = null
  }

  private applySummary(summary: NextMeetingSummary | null): void {
    this.lastSummary = summary
    const nextTitle = summary ? summary.menuBarTitle : null
    const nextTooltip = summary ? `${summary.event.title} (${summary.countdownLabel})` : null

    if (nextTitle !== this.lastTitle) {
      this.lastTitle = nextTitle
      this.target.setMeetingSummaryTitle(nextTitle, nextTooltip)
    }
    this.onSummaryChanged?.(summary)
  }
}
