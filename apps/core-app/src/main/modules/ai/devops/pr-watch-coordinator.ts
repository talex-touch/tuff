import { createHash } from 'node:crypto'
import {
  hostRedactionPipeline,
  type HostRedactionPipeline
} from '../../secret-vault/host-redaction-pipeline'
import { VAULT_OUTPUT_MAX_BYTES } from '../../secret-vault/types'
import { resolvePullRequestRef, type GitForgeService } from './git-forge-service'
import {
  DevOpsError,
  DevOpsErrorCode,
  type BackgroundActivityProfile,
  type ParsedPullRequestRef,
  type PullRequestDetail,
  type PullRequestLocator,
  type PullRequestState,
  type PullRequestWatchUntil
} from './types'

export const CI_LOGS_DEFAULT_TAIL_LINES = 200
export const CI_LOGS_MIN_TAIL_LINES = 1
export const CI_LOGS_MAX_TAIL_LINES = 2000

const BASE_POLL_INTERVAL_BY_PROFILE_MS: Record<BackgroundActivityProfile, number> = {
  performance: 15_000,
  balanced: 30_000,
  'battery-saver': 90_000
}

export type PrWatchWakeEventKind =
  | 'check_failed'
  | 'required_checks_passed'
  | 'new_comment'
  | 'new_review_thread'
  | 'merge_conflict'
  | 'merged'
  | 'closed'

export interface PrWatchWakeEvent {
  readonly kind: PrWatchWakeEventKind
  readonly threadId: string
  readonly ref: ParsedPullRequestRef
  readonly headSha: string
  readonly summary: string
  readonly details?: Record<string, unknown>
  readonly occurredAt: number
}

export interface PrWatchSubscription {
  readonly watchId: string
  readonly threadId: string
  readonly ref: ParsedPullRequestRef
  until: PullRequestWatchUntil
  active: boolean
  readonly createdAt: number
  lastPolledAt: number | null
  lastSnapshotDigest: string | null
  lastState: PullRequestState | null
  lastHeadSha: string | null
  seenCommentIds: Set<string>
  seenThreadCommentIds: Set<string>
  seenCheckStatuses: Map<string, string>
  lastConflictNotifiedSha: string | null
  lastRequiredPassedSha: string | null
  consecutiveNoChangePolls: number
}

export interface SerializedPrWatchSubscription {
  readonly watchId: string
  readonly threadId: string
  readonly ref: ParsedPullRequestRef
  readonly until: PullRequestWatchUntil
  readonly createdAt: number
  readonly lastSnapshotDigest: string | null
  readonly lastState: PullRequestState | null
  readonly lastHeadSha: string | null
  readonly seenCommentIds: string[]
  readonly seenThreadCommentIds: string[]
  readonly seenCheckStatuses: Array<[string, string]>
  readonly lastConflictNotifiedSha: string | null
  readonly lastRequiredPassedSha: string | null
}

export interface PrWatchTimerApi {
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>
  clearTimeout(handle: ReturnType<typeof setTimeout>): void
}

const defaultTimerApi: PrWatchTimerApi = {
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms)
    handle.unref?.()
    return handle
  },
  clearTimeout: (handle) => clearTimeout(handle)
}

export interface PrWatchCoordinatorOptions {
  readonly forgeService: GitForgeService
  readonly onWake: (events: readonly PrWatchWakeEvent[]) => Promise<void> | void
  readonly getActivityProfile?: () => BackgroundActivityProfile
  readonly redactor?: HostRedactionPipeline
  readonly now?: () => number
  readonly timerApi?: PrWatchTimerApi
  readonly onPersist?: (snapshot: readonly SerializedPrWatchSubscription[]) => Promise<void> | void
}

/**
 * Computes a deterministic digest of the PR's observable watch surface to act as
 * an ETag/content change guard preventing redundant wakeups on unchanged polls.
 */
function computePrSnapshotDigest(detail: PullRequestDetail): string {
  const payload = JSON.stringify({
    state: detail.state,
    headSha: detail.headSha,
    mergeable: detail.mergeable,
    checks: (detail.checks ?? []).map((c) => `${c.name}:${c.status}:${c.conclusion ?? ''}`),
    comments: (detail.comments ?? []).map((c) => c.id),
    threads: (detail.threads ?? []).map((t) => ({
      id: t.id,
      resolved: t.isResolved,
      cids: t.comments.map((c) => c.id)
    }))
  })
  return createHash('sha256').update(payload).digest('hex').slice(0, 24)
}

function sliceTailLines(raw: string, tailLines: number): string {
  const lines = raw.split(/\r?\n/)
  if (lines.length <= tailLines) return raw
  return lines.slice(lines.length - tailLines).join('\n')
}

/**
 * Host-owned PR Watch & CI Auto-Fix Coordinator (`L100`).
 *
 * - Supports `until: 'checks' | 'merged'` subscriptions, auto-linking the PR to the thread.
 * - Seeds existing comment/thread/check cursors on watch start so old comments never trigger
 *   spurious wakeups; only incremental changes wake the thread.
 * - Scales polling interval by `backgroundActivity.profile` + bounded backoff on unchanged polls.
 * - Exposes `readCiLogs` (strictly `tailLines ∈ [1, 2000]`, redacted before 64 KiB truncation)
 *   and `rerunCi`.
 */
export class PrWatchCoordinator {
  private readonly forgeService: GitForgeService
  private readonly onWake: PrWatchCoordinatorOptions['onWake']
  private readonly getActivityProfile: () => BackgroundActivityProfile
  private readonly redactor: HostRedactionPipeline
  private readonly now: () => number
  private readonly timerApi: PrWatchTimerApi
  private readonly onPersist?: PrWatchCoordinatorOptions['onPersist']

  private readonly watches = new Map<string, PrWatchSubscription>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private disposed = false

  constructor(options: PrWatchCoordinatorOptions) {
    this.forgeService = options.forgeService
    this.onWake = options.onWake
    this.getActivityProfile = options.getActivityProfile ?? (() => 'balanced')
    this.redactor = options.redactor ?? hostRedactionPipeline
    this.now = options.now ?? (() => Date.now())
    this.timerApi = options.timerApi ?? defaultTimerApi
    this.onPersist = options.onPersist
  }

  private watchKey(threadId: string, ref: ParsedPullRequestRef): string {
    return `${threadId}::${ref.host}/${ref.repository}#${ref.number}`
  }

  /** Computes effective poll delay respecting activity profile and idle backoff. */
  computePollDelayMs(consecutiveNoChangePolls: number): number {
    const base = BASE_POLL_INTERVAL_BY_PROFILE_MS[this.getActivityProfile()] ?? 30_000
    const multiplier = Math.min(4, 1 + Math.floor(consecutiveNoChangePolls / 3))
    return base * multiplier
  }

  async watchPullRequest(input: {
    threadId: string
    locator: PullRequestLocator
    until?: PullRequestWatchUntil
    defaultRepo?: { host: string; repository: string; number?: number }
  }): Promise<{
    watchId: string
    until: PullRequestWatchUntil
    url: string
    alreadyWatching: boolean
  }> {
    if (this.disposed) {
      throw new DevOpsError(DevOpsErrorCode.InvalidInput, 'PR watch coordinator has been disposed')
    }
    const ref = resolvePullRequestRef(input.locator, input.defaultRepo)
    const key = this.watchKey(input.threadId, ref)

    // Auto-link PR to the thread (T3 `watch_pull_request` contract).
    this.forgeService.linkPullRequest(input.threadId, { url: ref.url })

    const existing = this.watches.get(key)
    if (existing && existing.active) {
      if (input.until) {
        existing.until = input.until
        await this.persistState()
      }
      return {
        watchId: existing.watchId,
        until: existing.until,
        url: ref.url,
        alreadyWatching: true
      }
    }

    // Seed baseline snapshot so existing comments/reviews do NOT trigger duplicate wakes.
    const initialDetail = await this.forgeService.readPullRequest({
      threadId: input.threadId,
      locator: { url: ref.url },
      include: ['checks', 'comments', 'threads']
    })

    const seenCommentIds = new Set<string>((initialDetail.comments ?? []).map((c) => c.id))
    const seenThreadCommentIds = new Set<string>()
    for (const thread of initialDetail.threads ?? []) {
      for (const c of thread.comments) {
        seenThreadCommentIds.add(`${thread.id}:${c.id}`)
      }
    }
    const seenCheckStatuses = new Map<string, string>()
    for (const check of initialDetail.checks ?? []) {
      seenCheckStatuses.set(check.name, `${check.status}:${check.conclusion ?? ''}`)
    }

    const until: PullRequestWatchUntil = input.until ?? 'checks'
    const sub: PrWatchSubscription = {
      watchId: key,
      threadId: input.threadId,
      ref,
      until,
      active: true,
      createdAt: this.now(),
      lastPolledAt: this.now(),
      lastSnapshotDigest: computePrSnapshotDigest(initialDetail),
      lastState: initialDetail.state,
      lastHeadSha: initialDetail.headSha,
      seenCommentIds,
      seenThreadCommentIds,
      seenCheckStatuses,
      lastConflictNotifiedSha: initialDetail.mergeable === false ? initialDetail.headSha : null,
      lastRequiredPassedSha: null,
      consecutiveNoChangePolls: 0
    }

    this.watches.set(key, sub)
    await this.persistState()
    this.scheduleNextPoll(key)

    return {
      watchId: sub.watchId,
      until: sub.until,
      url: ref.url,
      alreadyWatching: false
    }
  }

  async unwatchPullRequest(input: {
    threadId: string
    locator: PullRequestLocator
    defaultRepo?: { host: string; repository: string; number?: number }
  }): Promise<{ wasWatching: boolean; url: string }> {
    const ref = resolvePullRequestRef(input.locator, input.defaultRepo)
    const key = this.watchKey(input.threadId, ref)
    const existing = this.watches.get(key)
    this.cancelTimer(key)
    if (!existing) {
      return { wasWatching: false, url: ref.url }
    }
    existing.active = false
    this.watches.delete(key)
    await this.persistState()
    // PR intentionally stays linked (T3 `unwatch_pull_request` contract).
    return { wasWatching: true, url: ref.url }
  }

  /** Performs a single deterministic poll cycle for one subscription (also directly testable). */
  async pollWatchOnce(watchId: string): Promise<PrWatchWakeEvent[]> {
    const sub = this.watches.get(watchId)
    if (!sub || !sub.active || this.disposed) return []

    const detail = await this.forgeService.readPullRequest({
      threadId: sub.threadId,
      locator: { url: sub.ref.url },
      include: ['checks', 'comments', 'threads']
    })

    const timestamp = this.now()
    sub.lastPolledAt = timestamp
    const digest = computePrSnapshotDigest(detail)

    if (digest === sub.lastSnapshotDigest) {
      sub.consecutiveNoChangePolls += 1
      return []
    }

    sub.consecutiveNoChangePolls = 0
    sub.lastSnapshotDigest = digest
    const events: PrWatchWakeEvent[] = []

    // If head SHA moved, clear per-SHA check state so new run results emit cleanly.
    if (sub.lastHeadSha && sub.lastHeadSha !== detail.headSha) {
      sub.seenCheckStatuses.clear()
      sub.lastRequiredPassedSha = null
    }
    sub.lastHeadSha = detail.headSha

    // 1. Terminal merge/close transition
    if (detail.state === 'merged' && sub.lastState !== 'merged') {
      events.push({
        kind: 'merged',
        threadId: sub.threadId,
        ref: sub.ref,
        headSha: detail.headSha,
        summary: `PR #${sub.ref.number} merged`,
        occurredAt: timestamp
      })
    } else if (detail.state === 'closed' && sub.lastState !== 'closed') {
      events.push({
        kind: 'closed',
        threadId: sub.threadId,
        ref: sub.ref,
        headSha: detail.headSha,
        summary: `PR #${sub.ref.number} closed`,
        occurredAt: timestamp
      })
    }
    sub.lastState = detail.state

    // 2. Check failures & required checks passed
    const checks = detail.checks ?? []
    const failedChecks: string[] = []
    for (const check of checks) {
      const sig = `${check.status}:${check.conclusion ?? ''}`
      const prev = sub.seenCheckStatuses.get(check.name)
      sub.seenCheckStatuses.set(check.name, sig)
      const isFailure =
        check.status === 'completed' &&
        (check.conclusion === 'failure' ||
          check.conclusion === 'timed_out' ||
          check.conclusion === 'action_required')
      if (isFailure && prev !== sig) {
        failedChecks.push(check.name)
      }
    }
    if (failedChecks.length > 0) {
      events.push({
        kind: 'check_failed',
        threadId: sub.threadId,
        ref: sub.ref,
        headSha: detail.headSha,
        summary: `PR #${sub.ref.number} check(s) failed: ${failedChecks.join(', ')}`,
        details: { failedChecks },
        occurredAt: timestamp
      })
    }

    const requiredChecks = checks.filter((c) => c.required)
    const allRequiredPassed =
      requiredChecks.length > 0 &&
      requiredChecks.every(
        (c) =>
          c.status === 'completed' &&
          (c.conclusion === 'success' || c.conclusion === 'neutral' || c.conclusion === 'skipped')
      )
    if (allRequiredPassed && sub.lastRequiredPassedSha !== detail.headSha) {
      sub.lastRequiredPassedSha = detail.headSha
      events.push({
        kind: 'required_checks_passed',
        threadId: sub.threadId,
        ref: sub.ref,
        headSha: detail.headSha,
        summary: `PR #${sub.ref.number} passed all ${requiredChecks.length} required check(s)`,
        details: { passedCount: requiredChecks.length },
        occurredAt: timestamp
      })
    }

    // 3. New PR comments
    const newComments = (detail.comments ?? []).filter((c) => !sub.seenCommentIds.has(c.id))
    for (const comment of newComments) {
      sub.seenCommentIds.add(comment.id)
    }
    if (newComments.length > 0) {
      events.push({
        kind: 'new_comment',
        threadId: sub.threadId,
        ref: sub.ref,
        headSha: detail.headSha,
        summary: `PR #${sub.ref.number} received ${newComments.length} new comment(s)`,
        details: { commentIds: newComments.map((c) => c.id) },
        occurredAt: timestamp
      })
    }

    // 4. New review thread comments
    const newThreadComments: string[] = []
    for (const thread of detail.threads ?? []) {
      for (const c of thread.comments) {
        const key = `${thread.id}:${c.id}`
        if (!sub.seenThreadCommentIds.has(key)) {
          sub.seenThreadCommentIds.add(key)
          newThreadComments.push(key)
        }
      }
    }
    if (newThreadComments.length > 0) {
      events.push({
        kind: 'new_review_thread',
        threadId: sub.threadId,
        ref: sub.ref,
        headSha: detail.headSha,
        summary: `PR #${sub.ref.number} received ${newThreadComments.length} new review comment(s)`,
        details: { reviewCommentKeys: newThreadComments },
        occurredAt: timestamp
      })
    }

    // 5. Merge conflict
    if (detail.mergeable === false && sub.lastConflictNotifiedSha !== detail.headSha) {
      sub.lastConflictNotifiedSha = detail.headSha
      events.push({
        kind: 'merge_conflict',
        threadId: sub.threadId,
        ref: sub.ref,
        headSha: detail.headSha,
        summary: `PR #${sub.ref.number} has merge conflicts with ${detail.baseRef}`,
        occurredAt: timestamp
      })
    }

    // Auto-terminate watch on terminal state or completed checks when `until === 'checks'`.
    const reachedChecksDone =
      sub.until === 'checks' && allRequiredPassed && failedChecks.length === 0
    if (detail.state === 'merged' || detail.state === 'closed' || reachedChecksDone) {
      sub.active = false
      this.cancelTimer(watchId)
      this.watches.delete(watchId)
    }

    await this.persistState()

    if (events.length > 0) {
      await this.onWake(events)
    }
    return events
  }

  /**
   * Reads bounded tail of a PR's failing check log (or named check log).
   * Strictly enforces `tailLines ∈ [1, 2000]` and redacts secrets BEFORE 64 KiB truncation.
   */
  async readCiLogs(input: {
    locator: PullRequestLocator
    check?: string
    tailLines?: number
    defaultRepo?: { host: string; repository: string; number?: number }
  }): Promise<{
    checkName: string
    tailLines: number
    logs: string
    redactedCount: number
    truncated: boolean
  }> {
    const ref = resolvePullRequestRef(input.locator, input.defaultRepo)
    const rawTail = input.tailLines ?? CI_LOGS_DEFAULT_TAIL_LINES
    if (
      !Number.isInteger(rawTail) ||
      rawTail < CI_LOGS_MIN_TAIL_LINES ||
      rawTail > CI_LOGS_MAX_TAIL_LINES
    ) {
      throw new DevOpsError(
        DevOpsErrorCode.InvalidInput,
        `tailLines must be an integer between ${CI_LOGS_MIN_TAIL_LINES} and ${CI_LOGS_MAX_TAIL_LINES}`
      )
    }

    const { checkName, rawLog } = await this.forgeService.client.fetchCheckRunLogs({
      ref,
      check: input.check
    })
    // Redact entire log first (so cross-line/tail boundary secrets are never split), then slice tail and cap at 64 KiB.
    const fullRedacted = this.redactor.redactText(rawLog, {
      channel: 'ci-logs',
      maxBytes: Math.max(VAULT_OUTPUT_MAX_BYTES, Buffer.byteLength(rawLog, 'utf8') + 1024)
    })
    const tailed = sliceTailLines(fullRedacted.text, rawTail)
    const bounded = this.redactor.redactText(tailed, {
      channel: 'ci-logs',
      maxBytes: VAULT_OUTPUT_MAX_BYTES
    })

    return {
      checkName,
      tailLines: rawTail,
      logs: bounded.text,
      redactedCount: fullRedacted.redactedCount + bounded.redactedCount,
      truncated: bounded.truncated
    }
  }

  async rerunCi(input: {
    locator: PullRequestLocator
    check?: string
    defaultRepo?: { host: string; repository: string; number?: number }
  }): Promise<{ rerunCount: number; checks: string[] }> {
    const ref = resolvePullRequestRef(input.locator, input.defaultRepo)
    return this.forgeService.client.rerunCheckRuns({ ref, check: input.check })
  }

  exportSnapshot(): SerializedPrWatchSubscription[] {
    return Array.from(this.watches.values())
      .filter((w) => w.active)
      .map((w) => ({
        watchId: w.watchId,
        threadId: w.threadId,
        ref: w.ref,
        until: w.until,
        createdAt: w.createdAt,
        lastSnapshotDigest: w.lastSnapshotDigest,
        lastState: w.lastState,
        lastHeadSha: w.lastHeadSha,
        seenCommentIds: Array.from(w.seenCommentIds),
        seenThreadCommentIds: Array.from(w.seenThreadCommentIds),
        seenCheckStatuses: Array.from(w.seenCheckStatuses.entries()),
        lastConflictNotifiedSha: w.lastConflictNotifiedSha,
        lastRequiredPassedSha: w.lastRequiredPassedSha
      }))
  }

  /** Restores active watches cleanly after a cold app restart without duplicating timers. */
  restoreSnapshot(items: readonly SerializedPrWatchSubscription[]): number {
    if (this.disposed) return 0
    let restored = 0
    for (const item of items) {
      if (this.watches.has(item.watchId)) continue
      this.watches.set(item.watchId, {
        watchId: item.watchId,
        threadId: item.threadId,
        ref: item.ref,
        until: item.until,
        active: true,
        createdAt: item.createdAt,
        lastPolledAt: null,
        lastSnapshotDigest: item.lastSnapshotDigest,
        lastState: item.lastState,
        lastHeadSha: item.lastHeadSha,
        seenCommentIds: new Set(item.seenCommentIds),
        seenThreadCommentIds: new Set(item.seenThreadCommentIds),
        seenCheckStatuses: new Map(item.seenCheckStatuses),
        lastConflictNotifiedSha: item.lastConflictNotifiedSha,
        lastRequiredPassedSha: item.lastRequiredPassedSha,
        consecutiveNoChangePolls: 0
      })
      this.scheduleNextPoll(item.watchId)
      restored += 1
    }
    return restored
  }

  listActiveWatches(): ReadonlyArray<{
    watchId: string
    threadId: string
    url: string
    until: PullRequestWatchUntil
  }> {
    return Array.from(this.watches.values())
      .filter((w) => w.active)
      .map((w) => ({
        watchId: w.watchId,
        threadId: w.threadId,
        url: w.ref.url,
        until: w.until
      }))
  }

  private scheduleNextPoll(watchId: string): void {
    this.cancelTimer(watchId)
    const sub = this.watches.get(watchId)
    if (!sub || !sub.active || this.disposed) return
    const delayMs = this.computePollDelayMs(sub.consecutiveNoChangePolls)
    const handle = this.timerApi.setTimeout(() => {
      this.timers.delete(watchId)
      void this.pollWatchOnce(watchId)
        .catch(() => {
          // Transient poll failures are absorbed; backoff increments on retry.
          if (sub.active) sub.consecutiveNoChangePolls += 1
        })
        .finally(() => {
          if (this.watches.has(watchId) && !this.disposed) {
            this.scheduleNextPoll(watchId)
          }
        })
    }, delayMs)
    this.timers.set(watchId, handle)
  }

  private cancelTimer(watchId: string): void {
    const existing = this.timers.get(watchId)
    if (existing) {
      this.timerApi.clearTimeout(existing)
      this.timers.delete(watchId)
    }
  }

  private async persistState(): Promise<void> {
    if (!this.onPersist) return
    await this.onPersist(this.exportSnapshot())
  }

  dispose(): void {
    this.disposed = true
    for (const handle of this.timers.values()) {
      this.timerApi.clearTimeout(handle)
    }
    this.timers.clear()
    this.watches.clear()
  }
}
