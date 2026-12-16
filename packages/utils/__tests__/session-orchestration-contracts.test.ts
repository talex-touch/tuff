import type { ITuffTransport } from '../transport/types'
import { describe, expect, it, vi } from 'vitest'
import { appSettingOriginData } from '../common/storage/entity/app-settings'
import {
  createSessionOrchestrationSdk,
  SessionOrchestrationEvents,
} from '../transport/sdk/domains/session-orchestration'
import {
  AI_RUNTIME_PROVIDER_IDS,
  isAiRuntimeProviderId,
} from '../types/ai-orchestrator'
import {
  clampPermissionCeiling,
  comparePermissionLevel,
  DEFAULT_ORCHESTRATION_BUDGET_POLICY,
  isPermissionWithinCeiling,
  isSessionPermissionLevel,
  isTerminalOrchestrationTaskStatus,
  normalizeSessionPermissionLevel,
  SESSION_PERMISSION_LEVELS,
} from '../types/session-orchestration'

describe('session orchestration contracts', () => {
  it('expands AiRuntimeProviderId while preserving pi-core backwards compatibility', () => {
    expect(AI_RUNTIME_PROVIDER_IDS).toEqual([
      'pi-core',
      'cli-acp',
      'cli-codex-app-server',
      'cli-claude-stream',
      'a2a-remote',
    ])
    for (const id of AI_RUNTIME_PROVIDER_IDS) {
      expect(isAiRuntimeProviderId(id)).toBe(true)
    }
    expect(isAiRuntimeProviderId('unknown-provider')).toBe(false)
  })

  it('orders SessionPermissionLevel strictly and clamps monotonically', () => {
    expect(SESSION_PERMISSION_LEVELS).toEqual([
      'read-only',
      'review',
      'workspace-write',
      'full',
    ])

    for (let i = 0; i < SESSION_PERMISSION_LEVELS.length; i += 1) {
      for (let j = 0; j < SESSION_PERMISSION_LEVELS.length; j += 1) {
        const expected = i < j ? -1 : i > j ? 1 : 0
        expect(
          comparePermissionLevel(SESSION_PERMISSION_LEVELS[i], SESSION_PERMISSION_LEVELS[j]),
        ).toBe(expected)
      }
    }

    expect(isPermissionWithinCeiling('read-only', 'review')).toBe(true)
    expect(isPermissionWithinCeiling('review', 'review')).toBe(true)
    expect(isPermissionWithinCeiling('workspace-write', 'review')).toBe(false)
    expect(isPermissionWithinCeiling('full', 'workspace-write')).toBe(false)

    expect(clampPermissionCeiling(undefined, 'review')).toBe('review')
    expect(clampPermissionCeiling('read-only', 'workspace-write')).toBe('read-only')
    expect(clampPermissionCeiling('full', 'review')).toBe('review')
    expect(clampPermissionCeiling('workspace-write', 'read-only')).toBe('read-only')
    expect(clampPermissionCeiling('full', 'full')).toBe('full')

    expect(isSessionPermissionLevel('workspace-write')).toBe(true)
    expect(isSessionPermissionLevel('admin')).toBe(false)
    expect(normalizeSessionPermissionLevel('invalid')).toBe('review')
    expect(normalizeSessionPermissionLevel('invalid', 'read-only')).toBe('read-only')
  })

  it('distinguishes terminal task statuses and exports default hard-budget limits', () => {
    expect(isTerminalOrchestrationTaskStatus('pending')).toBe(false)
    expect(isTerminalOrchestrationTaskStatus('ready')).toBe(false)
    expect(isTerminalOrchestrationTaskStatus('dispatched')).toBe(false)
    expect(isTerminalOrchestrationTaskStatus('waiting_human')).toBe(false)
    expect(isTerminalOrchestrationTaskStatus('completed')).toBe(true)
    expect(isTerminalOrchestrationTaskStatus('failed')).toBe(true)
    expect(isTerminalOrchestrationTaskStatus('cancelled')).toBe(true)

    expect(DEFAULT_ORCHESTRATION_BUDGET_POLICY).toEqual({
      maxHopDepth: 4,
      maxAutoTurnsWithoutHuman: 12,
      maxConcurrentChildren: 4,
      maxPingPongTurns: 3,
    })
  })

  it('defaults appSettingOriginData.betaFeatures.sessionOrchestration to false', () => {
    expect(appSettingOriginData.betaFeatures.sessionOrchestration).toBe(false)
  })

  it('wires all typed RPC and push events through createSessionOrchestrationSdk', async () => {
    const send = vi.fn(async () => ({}))
    const on = vi.fn(() => vi.fn())
    const transport: Pick<ITuffTransport, 'send' | 'on'> = {
      send: send as unknown as ITuffTransport['send'],
      on: on as unknown as ITuffTransport['on'],
    }

    const sdk = createSessionOrchestrationSdk(transport)

    await sdk.getCapabilities({ environmentId: 'local' })
    expect(send).toHaveBeenLastCalledWith(SessionOrchestrationEvents.getCapabilities, {
      environmentId: 'local',
    })

    await sdk.listSessions({ role: 'worker' })
    expect(send).toHaveBeenLastCalledWith(SessionOrchestrationEvents.listSessions, {
      role: 'worker',
    })

    await sdk.spawnSession({
      title: 'Worker',
      executorProfileId: 'profile:cli:claude',
    })
    expect(send).toHaveBeenLastCalledWith(SessionOrchestrationEvents.spawnSession, {
      title: 'Worker',
      executorProfileId: 'profile:cli:claude',
    })

    await sdk.sendSession({ sessionId: 's1', message: 'continue', mode: 'steer' })
    expect(send).toHaveBeenLastCalledWith(SessionOrchestrationEvents.sendSession, {
      sessionId: 's1',
      message: 'continue',
      mode: 'steer',
    })

    await sdk.cancelTask({ taskId: 't1', reason: 'user-stop' })
    expect(send).toHaveBeenLastCalledWith(SessionOrchestrationEvents.cancelTask, {
      taskId: 't1',
      reason: 'user-stop',
    })

    await sdk.transferSession({ action: 'merge_back', sourceSessionId: 's1', targetSessionId: 's0' })
    expect(send).toHaveBeenLastCalledWith(SessionOrchestrationEvents.transferSession, {
      action: 'merge_back',
      sourceSessionId: 's1',
      targetSessionId: 's0',
    })

    await sdk.listBoard({ scopeId: 'rg-1' })
    expect(send).toHaveBeenLastCalledWith(SessionOrchestrationEvents.listBoard, {
      scopeId: 'rg-1',
    })

    await sdk.updateBoard({
      scopeId: 'rg-1',
      key: 'card-1',
      status: 'in_progress',
      summary: 'Working',
      claimRepoBranch: 'repo:feat/x',
    })
    expect(send).toHaveBeenLastCalledWith(SessionOrchestrationEvents.updateBoard, {
      scopeId: 'rg-1',
      key: 'card-1',
      status: 'in_progress',
      summary: 'Working',
      claimRepoBranch: 'repo:feat/x',
    })

    await sdk.readArtifact({ artifactId: 'art_1', offset: 0, maxChars: 1024 })
    expect(send).toHaveBeenLastCalledWith(SessionOrchestrationEvents.readArtifact, {
      artifactId: 'art_1',
      offset: 0,
      maxChars: 1024,
    })

    await sdk.listInbox({ status: 'pending' })
    expect(send).toHaveBeenLastCalledWith(SessionOrchestrationEvents.listInbox, {
      status: 'pending',
    })

    await sdk.answerInboxQuestion({ inboxItemId: 'inb-1', selectedOptions: ['LRU'] })
    expect(send).toHaveBeenLastCalledWith(SessionOrchestrationEvents.answerInboxQuestion, {
      inboxItemId: 'inb-1',
      selectedOptions: ['LRU'],
    })

    await sdk.withdrawInboxQuestion({ inboxItemId: 'inb-1' })
    expect(send).toHaveBeenLastCalledWith(SessionOrchestrationEvents.withdrawInboxQuestion, {
      inboxItemId: 'inb-1',
    })

    await sdk.extendBudget({ runGroupId: 'rg-1', additionalAutoTurns: 6 })
    expect(send).toHaveBeenLastCalledWith(SessionOrchestrationEvents.extendBudget, {
      runGroupId: 'rg-1',
      additionalAutoTurns: 6,
    })

    const noop = () => {}
    sdk.onSessionUpdated(noop)
    expect(on).toHaveBeenLastCalledWith(SessionOrchestrationEvents.push.sessionUpdated, noop)

    sdk.onTaskUpdated(noop)
    expect(on).toHaveBeenLastCalledWith(SessionOrchestrationEvents.push.taskUpdated, noop)

    sdk.onInboxUpdated(noop)
    expect(on).toHaveBeenLastCalledWith(SessionOrchestrationEvents.push.inboxUpdated, noop)

    sdk.onBoardUpdated(noop)
    expect(on).toHaveBeenLastCalledWith(SessionOrchestrationEvents.push.boardUpdated, noop)

    expect(SessionOrchestrationEvents.getCapabilities.toEventName()).toBe(
      'session-orchestration:api:get-capabilities',
    )
    expect(SessionOrchestrationEvents.push.sessionUpdated.toEventName()).toBe(
      'session-orchestration:push:session-updated',
    )
  })
})
