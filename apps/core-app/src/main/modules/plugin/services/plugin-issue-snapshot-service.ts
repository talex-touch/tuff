import type { ITouchPlugin } from '@talex-touch/utils/plugin'
import { PluginEvents } from '@talex-touch/utils/transport/events'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import {
  getIssueFingerprint,
  normalizeIssue,
  normalizePluginIssues
} from './plugin-host-support-service'

export const ISSUE_FULL_RESYNC_INTERVAL_MS = 45 * 60 * 1000

/**
 * Tracks per-plugin issue fingerprints, broadcasts incremental issue deltas/resets over
 * `PluginEvents.push.stateChanged`, and schedules periodic full-resync ticks.
 */
export class PluginIssueSnapshotService {
  private readonly snapshots = new Map<string, Map<string, string>>()
  private fullResyncTimer: NodeJS.Timeout | null = null

  constructor(private readonly transport: ITuffTransportMain) {}

  public createSnapshot(plugin: ITouchPlugin): Map<string, string> {
    normalizePluginIssues(plugin)
    const snapshot = new Map<string, string>()
    plugin.issues.forEach((issue) => {
      const normalized = normalizeIssue(issue)
      snapshot.set(normalized.id as string, getIssueFingerprint(normalized))
    })
    return snapshot
  }

  public remember(plugin: ITouchPlugin): void {
    this.snapshots.set(plugin.name, this.createSnapshot(plugin))
  }

  public clear(pluginName: string): void {
    this.snapshots.delete(pluginName)
  }

  public emitDelta(plugin: ITouchPlugin): boolean {
    const previous = this.snapshots.get(plugin.name) ?? new Map<string, string>()
    const next = this.createSnapshot(plugin)
    this.snapshots.set(plugin.name, next)

    let hasChanges = false

    plugin.issues.forEach((issue) => {
      const normalized = normalizeIssue(issue)
      const id = normalized.id as string
      const fingerprint = next.get(id)
      const previousFingerprint = previous.get(id)

      if (!previousFingerprint) {
        hasChanges = true
        this.transport.broadcast(PluginEvents.push.stateChanged, {
          type: 'issue-created',
          name: plugin.name,
          issue: normalized
        })
        return
      }

      if (previousFingerprint !== fingerprint) {
        hasChanges = true
        this.transport.broadcast(PluginEvents.push.stateChanged, {
          type: 'issue-updated',
          name: plugin.name,
          issue: normalized
        })
      }
    })

    previous.forEach((_fingerprint, issueId) => {
      if (!next.has(issueId)) {
        hasChanges = true
        this.transport.broadcast(PluginEvents.push.stateChanged, {
          type: 'issue-deleted',
          name: plugin.name,
          issueId
        })
      }
    })

    return hasChanges
  }

  public emitReset(plugin: ITouchPlugin): void {
    const snapshot = this.createSnapshot(plugin)
    this.snapshots.set(plugin.name, snapshot)
    this.transport.broadcast(PluginEvents.push.stateChanged, {
      type: 'issues-reset',
      name: plugin.name,
      issues: plugin.issues.map((issue) => normalizeIssue(issue))
    })
  }

  public startPeriodicResync(options: {
    isBusy: () => boolean
    getPlugins: () => Iterable<ITouchPlugin>
    intervalMs?: number
  }): void {
    if (this.fullResyncTimer) return
    this.fullResyncTimer = setInterval(() => {
      if (options.isBusy()) return
      for (const plugin of options.getPlugins()) {
        if (plugin.meta?.internal) continue
        this.emitReset(plugin)
      }
    }, options.intervalMs ?? ISSUE_FULL_RESYNC_INTERVAL_MS)
    this.fullResyncTimer.unref?.()
  }

  public stopPeriodicResync(): void {
    if (!this.fullResyncTimer) return
    clearInterval(this.fullResyncTimer)
    this.fullResyncTimer = null
  }
}
