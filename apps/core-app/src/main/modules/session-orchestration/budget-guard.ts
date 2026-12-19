import {
  DEFAULT_ORCHESTRATION_BUDGET_POLICY,
  ORCHESTRATION_BUDGET_HARD_LIMITS,
  SessionOrchestrationErrorCode,
  type OrchestrationBudgetPolicy,
  type OrchestrationExtendBudgetRequest,
  type OrchestrationInboxBudgetPayload
} from '@talex-touch/utils/types/session-orchestration'
import { SessionOrchestrationError, type OrchestrationCallerContext } from './errors'

export interface BudgetEscalationEvent {
  runGroupId: string
  sessionId?: string
  taskId?: string | null
  payload: OrchestrationInboxBudgetPayload
}

export interface BudgetCheckResult {
  allowed: boolean
  code?:
    | typeof SessionOrchestrationErrorCode.BudgetExceeded
    | typeof SessionOrchestrationErrorCode.HopDepthExceeded
    | typeof SessionOrchestrationErrorCode.ConcurrentChildrenExceeded
    | typeof SessionOrchestrationErrorCode.PingPongDetected
  reason?: OrchestrationInboxBudgetPayload['reason']
  currentCount: number
  limit: number
  message?: string
}

export interface PersistedRunGroupBudgetState {
  autoTurnsWithoutHuman: number
  policy: OrchestrationBudgetPolicy
  updatedAt: number
}

export interface OrchestrationBudgetGuardOptions {
  defaultPolicy?: Partial<OrchestrationBudgetPolicy>
  /** Optional dynamic reader for user-configured default budget limits (clamped to hard caps). */
  getDefaultPolicy?: () => Partial<OrchestrationBudgetPolicy> | null | undefined
  onEscalation?: (event: BudgetEscalationEvent) => void | Promise<void>
  onStateChanged?: (
    runGroupId: string,
    snapshot: PersistedRunGroupBudgetState
  ) => void | Promise<void>
}

interface PairExchangeState {
  lastSender: string
  consecutiveEmptyTurns: number
}

interface RunGroupBudgetState {
  policy: OrchestrationBudgetPolicy
  autoTurnsWithoutHuman: number
  pairExchanges: Map<string, PairExchangeState>
}

function clampField(value: number | undefined, fallback: number, hardMax: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const floored = Math.floor(value)
  if (floored < 1) return 1
  return Math.min(hardMax, floored)
}

export function clampBudgetPolicy(
  partial?: Partial<OrchestrationBudgetPolicy>,
  base: OrchestrationBudgetPolicy = DEFAULT_ORCHESTRATION_BUDGET_POLICY
): OrchestrationBudgetPolicy {
  return {
    maxHopDepth: clampField(
      partial?.maxHopDepth,
      Math.min(base.maxHopDepth, ORCHESTRATION_BUDGET_HARD_LIMITS.maxHopDepth),
      ORCHESTRATION_BUDGET_HARD_LIMITS.maxHopDepth
    ),
    maxAutoTurnsWithoutHuman: clampField(
      partial?.maxAutoTurnsWithoutHuman,
      Math.min(
        base.maxAutoTurnsWithoutHuman,
        ORCHESTRATION_BUDGET_HARD_LIMITS.maxAutoTurnsWithoutHuman
      ),
      ORCHESTRATION_BUDGET_HARD_LIMITS.maxAutoTurnsWithoutHuman
    ),
    maxConcurrentChildren: clampField(
      partial?.maxConcurrentChildren,
      Math.min(base.maxConcurrentChildren, ORCHESTRATION_BUDGET_HARD_LIMITS.maxConcurrentChildren),
      ORCHESTRATION_BUDGET_HARD_LIMITS.maxConcurrentChildren
    ),
    maxPingPongTurns: clampField(
      partial?.maxPingPongTurns,
      Math.min(base.maxPingPongTurns, ORCHESTRATION_BUDGET_HARD_LIMITS.maxPingPongTurns),
      ORCHESTRATION_BUDGET_HARD_LIMITS.maxPingPongTurns
    )
  }
}

function makePairKey(sessionA: string, sessionB: string): string {
  return sessionA < sessionB ? `${sessionA}\0${sessionB}` : `${sessionB}\0${sessionA}`
}

/**
 * Hard loop budget & ping-pong circuit breaker for the Session Control Plane.
 *
 * Enforces `session-orchestration-contracts.md` §9:
 * - `maxHopDepth`: default 4, absolute hard cap 8 (cannot be exceeded by config or override).
 * - `maxAutoTurnsWithoutHuman`: default 12 per runGroup, bounded by hard cap 64.
 * - `maxConcurrentChildren`: default 4 per parent session, bounded by hard cap 8.
 * - `pingPongGuard`: trips when empty A <-> B turns exceed `maxPingPongTurns` (default 3).
 * - `extendBudget`: strictly human-only (`HUMAN_APPROVAL_REQUIRED` for any non-human caller).
 */
export class OrchestrationBudgetGuard {
  private readonly basePolicy: OrchestrationBudgetPolicy
  private readonly getDefaultPolicyFn?: () => Partial<OrchestrationBudgetPolicy> | null | undefined
  private readonly runGroups = new Map<string, RunGroupBudgetState>()
  private onEscalation?: (event: BudgetEscalationEvent) => void | Promise<void>
  private onStateChanged?: (
    runGroupId: string,
    snapshot: PersistedRunGroupBudgetState
  ) => void | Promise<void>

  constructor(options: OrchestrationBudgetGuardOptions = {}) {
    this.basePolicy = clampBudgetPolicy(options.defaultPolicy, DEFAULT_ORCHESTRATION_BUDGET_POLICY)
    this.getDefaultPolicyFn = options.getDefaultPolicy
    this.onEscalation = options.onEscalation
    this.onStateChanged = options.onStateChanged
  }

  private resolveEffectiveBasePolicy(): OrchestrationBudgetPolicy {
    if (!this.getDefaultPolicyFn) return { ...this.basePolicy }
    try {
      const dynamic = this.getDefaultPolicyFn()
      if (!dynamic) return { ...this.basePolicy }
      return clampBudgetPolicy(dynamic, this.basePolicy)
    } catch {
      return { ...this.basePolicy }
    }
  }

  setEscalationHandler(
    handler: ((event: BudgetEscalationEvent) => void | Promise<void>) | undefined
  ): void {
    this.onEscalation = handler
  }

  setStateChangeHandler(
    handler:
      | ((runGroupId: string, snapshot: PersistedRunGroupBudgetState) => void | Promise<void>)
      | undefined
  ): void {
    this.onStateChanged = handler
  }

  private notifyStateChanged(runGroupId: string, state: RunGroupBudgetState): void {
    if (!this.onStateChanged) return
    try {
      const result = this.onStateChanged(runGroupId, {
        autoTurnsWithoutHuman: state.autoTurnsWithoutHuman,
        policy: { ...state.policy },
        updatedAt: Date.now()
      })
      if (result && typeof (result as Promise<void>).catch === 'function') {
        void (result as Promise<void>).catch(() => undefined)
      }
    } catch {
      // Persistence hook errors must never bypass budget enforcement.
    }
  }

  private getOrCreateState(runGroupId: string): RunGroupBudgetState {
    const existing = this.runGroups.get(runGroupId)
    if (existing) return existing
    const created: RunGroupBudgetState = {
      policy: this.resolveEffectiveBasePolicy(),
      autoTurnsWithoutHuman: 0,
      pairExchanges: new Map()
    }
    this.runGroups.set(runGroupId, created)
    return created
  }

  getPolicy(runGroupId?: string): OrchestrationBudgetPolicy {
    if (!runGroupId) return this.resolveEffectiveBasePolicy()
    const existing = this.runGroups.get(runGroupId)
    return existing ? { ...existing.policy } : this.resolveEffectiveBasePolicy()
  }

  getUsage(runGroupId: string): {
    autoTurnsWithoutHuman: number
    policy: OrchestrationBudgetPolicy
  } {
    const state = this.runGroups.get(runGroupId)
    return {
      autoTurnsWithoutHuman: state?.autoTurnsWithoutHuman ?? 0,
      policy: state ? { ...state.policy } : this.resolveEffectiveBasePolicy()
    }
  }

  private notifyEscalation(event: BudgetEscalationEvent): void {
    if (!this.onEscalation) return
    try {
      const result = this.onEscalation(event)
      if (result && typeof (result as Promise<void>).catch === 'function') {
        void (result as Promise<void>).catch(() => undefined)
      }
    } catch {
      // Escalation sink failures must never bypass the budget refusal itself.
    }
  }

  checkHopDepth(
    runGroupId: string,
    nextHopDepth: number,
    meta?: { sessionId?: string; taskId?: string | null }
  ): BudgetCheckResult {
    const policy = this.getPolicy(runGroupId)
    const hardLimit = Math.min(policy.maxHopDepth, ORCHESTRATION_BUDGET_HARD_LIMITS.maxHopDepth)
    if (nextHopDepth > hardLimit) {
      const message = `Delegation hop depth ${nextHopDepth} exceeds maxHopDepth (${hardLimit})`
      this.notifyEscalation({
        runGroupId,
        sessionId: meta?.sessionId,
        taskId: meta?.taskId ?? null,
        payload: {
          runGroupId,
          reason: 'hop_depth',
          currentCount: nextHopDepth,
          limit: hardLimit,
          summary: message
        }
      })
      return {
        allowed: false,
        code: SessionOrchestrationErrorCode.HopDepthExceeded,
        reason: 'hop_depth',
        currentCount: nextHopDepth,
        limit: hardLimit,
        message
      }
    }
    return {
      allowed: true,
      currentCount: nextHopDepth,
      limit: hardLimit
    }
  }

  assertHopDepth(
    runGroupId: string,
    nextHopDepth: number,
    meta?: { sessionId?: string; taskId?: string | null }
  ): void {
    const check = this.checkHopDepth(runGroupId, nextHopDepth, meta)
    if (!check.allowed) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.HopDepthExceeded,
        check.message ?? 'Delegation hop depth exceeded',
        { runGroupId, currentCount: check.currentCount, limit: check.limit }
      )
    }
  }

  checkConcurrentChildren(runGroupId: string, activeChildrenCount: number): BudgetCheckResult {
    const policy = this.getPolicy(runGroupId)
    if (activeChildrenCount >= policy.maxConcurrentChildren) {
      return {
        allowed: false,
        code: SessionOrchestrationErrorCode.ConcurrentChildrenExceeded,
        reason: 'concurrent_children',
        currentCount: activeChildrenCount,
        limit: policy.maxConcurrentChildren,
        message: `Active child sessions (${activeChildrenCount}) reached maxConcurrentChildren (${policy.maxConcurrentChildren})`
      }
    }
    return {
      allowed: true,
      currentCount: activeChildrenCount,
      limit: policy.maxConcurrentChildren
    }
  }

  assertConcurrentChildren(runGroupId: string, activeChildrenCount: number): void {
    const check = this.checkConcurrentChildren(runGroupId, activeChildrenCount)
    if (!check.allowed) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.ConcurrentChildrenExceeded,
        check.message ?? 'Concurrent children limit reached',
        { runGroupId, currentCount: check.currentCount, limit: check.limit }
      )
    }
  }

  consumeAutoTurn(
    runGroupId: string,
    meta?: { sessionId?: string; taskId?: string | null; summary?: string }
  ): BudgetCheckResult {
    const state = this.getOrCreateState(runGroupId)
    if (state.autoTurnsWithoutHuman >= state.policy.maxAutoTurnsWithoutHuman) {
      const message =
        meta?.summary ??
        `Automated turns without human input (${state.autoTurnsWithoutHuman}) reached maxAutoTurnsWithoutHuman (${state.policy.maxAutoTurnsWithoutHuman})`
      this.notifyEscalation({
        runGroupId,
        sessionId: meta?.sessionId,
        taskId: meta?.taskId ?? null,
        payload: {
          runGroupId,
          reason: 'auto_turns',
          currentCount: state.autoTurnsWithoutHuman,
          limit: state.policy.maxAutoTurnsWithoutHuman,
          summary: message
        }
      })
      return {
        allowed: false,
        code: SessionOrchestrationErrorCode.BudgetExceeded,
        reason: 'auto_turns',
        currentCount: state.autoTurnsWithoutHuman,
        limit: state.policy.maxAutoTurnsWithoutHuman,
        message
      }
    }

    state.autoTurnsWithoutHuman += 1
    this.notifyStateChanged(runGroupId, state)
    return {
      allowed: true,
      currentCount: state.autoTurnsWithoutHuman,
      limit: state.policy.maxAutoTurnsWithoutHuman
    }
  }

  assertAndConsumeAutoTurn(
    runGroupId: string,
    meta?: { sessionId?: string; taskId?: string | null; summary?: string }
  ): void {
    const check = this.consumeAutoTurn(runGroupId, meta)
    if (!check.allowed) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.BudgetExceeded,
        check.message ?? 'Automated turn budget exceeded',
        { runGroupId, currentCount: check.currentCount, limit: check.limit }
      )
    }
  }

  /**
   * Detects empty back-and-forth `A <-> B` exchanges without new artifacts or progress.
   * Allows up to `maxPingPongTurns` (default 3) consecutive empty alternating turns;
   * trips `PING_PONG_DETECTED` on the next (> 3) empty turn.
   */
  checkAndRecordSessionExchange(params: {
    runGroupId: string
    fromSessionId: string
    toSessionId: string
    hasProgress?: boolean
    taskId?: string | null
  }): BudgetCheckResult {
    const state = this.getOrCreateState(params.runGroupId)
    const limit = state.policy.maxPingPongTurns
    const pairKey = makePairKey(params.fromSessionId, params.toSessionId)

    if (params.hasProgress === true) {
      state.pairExchanges.delete(pairKey)
      return { allowed: true, currentCount: 0, limit }
    }

    const previous = state.pairExchanges.get(pairKey)
    let nextCount: number
    if (!previous) {
      nextCount = 1
    } else if (previous.lastSender !== params.fromSessionId) {
      nextCount = previous.consecutiveEmptyTurns + 1
    } else {
      // Same direction follow-up without reversing; keep current count without resetting.
      nextCount = previous.consecutiveEmptyTurns
    }

    if (nextCount > limit) {
      const message = `Ping-pong loop detected between '${params.fromSessionId}' and '${params.toSessionId}' (${nextCount} consecutive empty turns > ${limit})`
      this.notifyEscalation({
        runGroupId: params.runGroupId,
        sessionId: params.fromSessionId,
        taskId: params.taskId ?? null,
        payload: {
          runGroupId: params.runGroupId,
          reason: 'ping_pong',
          currentCount: nextCount,
          limit,
          summary: message
        }
      })
      return {
        allowed: false,
        code: SessionOrchestrationErrorCode.PingPongDetected,
        reason: 'ping_pong',
        currentCount: nextCount,
        limit,
        message
      }
    }

    state.pairExchanges.set(pairKey, {
      lastSender: params.fromSessionId,
      consecutiveEmptyTurns: nextCount
    })

    return {
      allowed: true,
      currentCount: nextCount,
      limit
    }
  }

  assertAndRecordSessionExchange(params: {
    runGroupId: string
    fromSessionId: string
    toSessionId: string
    hasProgress?: boolean
    taskId?: string | null
  }): void {
    const check = this.checkAndRecordSessionExchange(params)
    if (!check.allowed) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.PingPongDetected,
        check.message ?? 'Ping-pong exchange loop detected',
        {
          runGroupId: params.runGroupId,
          currentCount: check.currentCount,
          limit: check.limit
        }
      )
    }
  }

  recordPairProgress(runGroupId: string, sessionA: string, sessionB: string): void {
    const state = this.runGroups.get(runGroupId)
    if (!state) return
    state.pairExchanges.delete(makePairKey(sessionA, sessionB))
  }

  /** Resets automated turn counter and ping-pong counters upon genuine human input. */
  recordHumanInput(runGroupId: string): void {
    const state = this.getOrCreateState(runGroupId)
    state.autoTurnsWithoutHuman = 0
    state.pairExchanges.clear()
    this.notifyStateChanged(runGroupId, state)
  }

  /**
   * Rehydrates persisted automated-turn counts after process restart without lowering an
   * already-higher in-memory counter.
   */
  rehydrateRunGroupUsage(runGroupId: string, observedAutoTurns: number): void {
    const trimmed = runGroupId.trim()
    if (!trimmed || !Number.isFinite(observedAutoTurns) || observedAutoTurns <= 0) return
    const state = this.getOrCreateState(trimmed)
    state.autoTurnsWithoutHuman = Math.max(
      state.autoTurnsWithoutHuman,
      Math.floor(observedAutoTurns)
    )
  }

  /**
   * Restores an exact persisted budget epoch snapshot (current epoch turn counter + extended
   * policy) after restart without re-charging pre-human-reset historical task attempts.
   */
  rehydratePersistedRunGroupState(
    runGroupId: string,
    snapshot: Partial<PersistedRunGroupBudgetState>
  ): void {
    const trimmed = runGroupId.trim()
    if (!trimmed) return
    const state = this.getOrCreateState(trimmed)
    if (snapshot.policy) {
      state.policy = clampBudgetPolicy(snapshot.policy, state.policy)
    }
    if (
      typeof snapshot.autoTurnsWithoutHuman === 'number' &&
      Number.isFinite(snapshot.autoTurnsWithoutHuman) &&
      snapshot.autoTurnsWithoutHuman >= 0
    ) {
      state.autoTurnsWithoutHuman = Math.max(
        state.autoTurnsWithoutHuman,
        Math.floor(snapshot.autoTurnsWithoutHuman)
      )
    }
  }

  /**
   * Human-only override extending loop budgets for a run group.
   * Any non-human/agent caller is strictly refused with `HUMAN_APPROVAL_REQUIRED`.
   */
  extendBudget(
    caller: OrchestrationCallerContext,
    request: OrchestrationExtendBudgetRequest
  ): OrchestrationBudgetPolicy {
    if (caller.kind !== 'human') {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.HumanApprovalRequired,
        'Only a local human via CoreApp Host UI may extend orchestration budgets'
      )
    }

    const runGroupId = request.runGroupId?.trim()
    if (!runGroupId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'runGroupId is required to extend budget'
      )
    }

    const state = this.getOrCreateState(runGroupId)
    const hasExplicitChange =
      request.additionalAutoTurns !== undefined ||
      request.maxHopDepth !== undefined ||
      request.maxConcurrentChildren !== undefined

    const additionalTurns =
      typeof request.additionalAutoTurns === 'number' &&
      Number.isFinite(request.additionalAutoTurns) &&
      request.additionalAutoTurns > 0
        ? Math.floor(request.additionalAutoTurns)
        : !hasExplicitChange
          ? this.basePolicy.maxAutoTurnsWithoutHuman
          : 0

    if (additionalTurns > 0) {
      state.policy.maxAutoTurnsWithoutHuman = Math.min(
        ORCHESTRATION_BUDGET_HARD_LIMITS.maxAutoTurnsWithoutHuman,
        state.policy.maxAutoTurnsWithoutHuman + additionalTurns
      )
    }

    if (request.maxHopDepth !== undefined) {
      state.policy.maxHopDepth = clampField(
        request.maxHopDepth,
        state.policy.maxHopDepth,
        ORCHESTRATION_BUDGET_HARD_LIMITS.maxHopDepth
      )
    }

    if (request.maxConcurrentChildren !== undefined) {
      state.policy.maxConcurrentChildren = clampField(
        request.maxConcurrentChildren,
        state.policy.maxConcurrentChildren,
        ORCHESTRATION_BUDGET_HARD_LIMITS.maxConcurrentChildren
      )
    }

    // Human explicitly approved continuing this run group: clear tripped ping-pong breaker.
    state.pairExchanges.clear()
    this.notifyStateChanged(runGroupId, state)

    return { ...state.policy }
  }

  resetRunGroup(runGroupId: string): void {
    this.runGroups.delete(runGroupId)
  }

  clearAll(): void {
    this.runGroups.clear()
  }
}
