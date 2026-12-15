import {
  DEFAULT_ORCHESTRATION_BUDGET_POLICY,
  ORCHESTRATION_BUDGET_HARD_LIMITS,
  SessionOrchestrationErrorCode
} from '@talex-touch/utils/types/session-orchestration'
import { describe, expect, it } from 'vitest'
import {
  clampBudgetPolicy,
  OrchestrationBudgetGuard,
  type BudgetEscalationEvent
} from './budget-guard'
import { createHostHumanCaller, type OrchestrationCallerContext } from './errors'

describe('OrchestrationBudgetGuard', () => {
  it('enforces default maxHopDepth=4 and absolute hard cap=8 that config or extendBudget cannot exceed', () => {
    const escalations: BudgetEscalationEvent[] = []
    const guard = new OrchestrationBudgetGuard({
      onEscalation: (event) => {
        escalations.push(event)
      }
    })

    expect(guard.getPolicy()).toEqual(DEFAULT_ORCHESTRATION_BUDGET_POLICY)

    // Depths 1..4 allowed; depth 5 fails with HOP_DEPTH_EXCEEDED.
    expect(guard.checkHopDepth('rg-1', 4).allowed).toBe(true)
    expect(() => guard.assertHopDepth('rg-1', 5, { sessionId: 'sess-4' })).toThrowError(
      /HOP_DEPTH_EXCEEDED/
    )
    expect(escalations.at(-1)?.payload.reason).toBe('hop_depth')

    // Even attempting to configure maxHopDepth=99 clamps to hard cap 8.
    const clamped = clampBudgetPolicy({ maxHopDepth: 99, maxConcurrentChildren: 99 })
    expect(clamped.maxHopDepth).toBe(ORCHESTRATION_BUDGET_HARD_LIMITS.maxHopDepth)
    expect(clamped.maxHopDepth).toBe(8)
    expect(clamped.maxConcurrentChildren).toBe(
      ORCHESTRATION_BUDGET_HARD_LIMITS.maxConcurrentChildren
    )

    // Human extendBudget also respects hard cap 8.
    const extended = guard.extendBudget(createHostHumanCaller(), {
      runGroupId: 'rg-1',
      maxHopDepth: 20
    })
    expect(extended.maxHopDepth).toBe(8)
    expect(guard.checkHopDepth('rg-1', 8).allowed).toBe(true)
    expect(guard.checkHopDepth('rg-1', 9).allowed).toBe(false)
  })

  it('enforces maxAutoTurnsWithoutHuman (default 12), resets on human input, and supports human-only extendBudget', () => {
    const escalations: BudgetEscalationEvent[] = []
    const guard = new OrchestrationBudgetGuard({
      onEscalation: (event) => {
        escalations.push(event)
      }
    })

    for (let turn = 1; turn <= 12; turn += 1) {
      const result = guard.consumeAutoTurn('rg-auto')
      expect(result.allowed).toBe(true)
      expect(result.currentCount).toBe(turn)
    }

    // 13th automated turn trips BUDGET_EXCEEDED and escalates.
    const blocked = guard.consumeAutoTurn('rg-auto', { sessionId: 'sess-lead' })
    expect(blocked.allowed).toBe(false)
    expect(blocked.code).toBe(SessionOrchestrationErrorCode.BudgetExceeded)
    expect(escalations).toHaveLength(1)
    expect(escalations[0]?.payload.reason).toBe('auto_turns')

    // Non-human/agent caller is strictly refused from extending budget.
    const agentCaller: OrchestrationCallerContext = {
      kind: 'session',
      sessionId: 'sess-agent',
      permissionCeiling: 'full',
      hopDepth: 1
    }
    expect(() =>
      guard.extendBudget(agentCaller, { runGroupId: 'rg-auto', additionalAutoTurns: 5 })
    ).toThrowError(/HUMAN_APPROVAL_REQUIRED/)

    // Human caller extends budget by +5 turns (12 -> 17).
    const extended = guard.extendBudget(createHostHumanCaller(), {
      runGroupId: 'rg-auto',
      additionalAutoTurns: 5
    })
    expect(extended.maxAutoTurnsWithoutHuman).toBe(17)
    expect(guard.consumeAutoTurn('rg-auto').allowed).toBe(true)

    // Explicit human input resets counter back to 0.
    guard.recordHumanInput('rg-auto')
    expect(guard.getUsage('rg-auto').autoTurnsWithoutHuman).toBe(0)
  })

  it('enforces maxConcurrentChildren (default 4)', () => {
    const guard = new OrchestrationBudgetGuard()
    expect(guard.checkConcurrentChildren('rg-1', 0).allowed).toBe(true)
    expect(guard.checkConcurrentChildren('rg-1', 3).allowed).toBe(true)
    const atLimit = guard.checkConcurrentChildren('rg-1', 4)
    expect(atLimit.allowed).toBe(false)
    expect(atLimit.code).toBe(SessionOrchestrationErrorCode.ConcurrentChildrenExceeded)
  })

  it('trips pingPongGuard when empty A<->B turns exceed 3 and resets on progress or human override', () => {
    const escalations: BudgetEscalationEvent[] = []
    const guard = new OrchestrationBudgetGuard({
      onEscalation: (event) => {
        escalations.push(event)
      }
    })

    // Turns 1, 2, 3 (empty A<->B) are allowed.
    expect(
      guard.checkAndRecordSessionExchange({
        runGroupId: 'rg-pp',
        fromSessionId: 'A',
        toSessionId: 'B'
      }).allowed
    ).toBe(true)
    expect(
      guard.checkAndRecordSessionExchange({
        runGroupId: 'rg-pp',
        fromSessionId: 'B',
        toSessionId: 'A'
      }).allowed
    ).toBe(true)
    expect(
      guard.checkAndRecordSessionExchange({
        runGroupId: 'rg-pp',
        fromSessionId: 'A',
        toSessionId: 'B'
      }).allowed
    ).toBe(true)

    // 4th empty alternating turn (>3) trips PING_PONG_DETECTED.
    const tripped = guard.checkAndRecordSessionExchange({
      runGroupId: 'rg-pp',
      fromSessionId: 'B',
      toSessionId: 'A'
    })
    expect(tripped.allowed).toBe(false)
    expect(tripped.code).toBe(SessionOrchestrationErrorCode.PingPongDetected)
    expect(escalations.at(-1)?.payload.reason).toBe('ping_pong')

    // Recording progress clears the ping-pong counter for that pair.
    const withProgress = guard.checkAndRecordSessionExchange({
      runGroupId: 'rg-pp',
      fromSessionId: 'B',
      toSessionId: 'A',
      hasProgress: true
    })
    expect(withProgress.allowed).toBe(true)
    expect(withProgress.currentCount).toBe(0)

    // Subsequent fresh empty turns start from 1 again.
    expect(
      guard.checkAndRecordSessionExchange({
        runGroupId: 'rg-pp',
        fromSessionId: 'A',
        toSessionId: 'B'
      }).currentCount
    ).toBe(1)
  })
})
