// @vitest-environment jsdom
import type {
  OrchestrationBoardItem,
  OrchestrationBoardUpdatedPayload,
  OrchestrationCapabilitiesSnapshot,
  OrchestrationReadArtifactResult,
  OrchestrationSessionSummary,
  OrchestrationSessionUpdatedPayload,
  OrchestrationTaskRecord,
  OrchestrationTaskUpdatedPayload,
  SessionOrchestrationSdk
} from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useSessionOrchestration } from './useSessionOrchestration'

const mockSdkHolder = vi.hoisted(() => ({
  sdk: null as SessionOrchestrationSdk | null
}))

vi.mock('@talex-touch/utils/renderer', () => ({
  useSessionOrchestrationSdk: () => {
    if (!mockSdkHolder.sdk) throw new Error('Mock SDK not initialized')
    return mockSdkHolder.sdk
  }
}))

vi.mock('~/utils/renderer-log', () => ({
  createRendererLogger: () => ({ error: () => {}, warn: () => {}, info: () => {}, debug: () => {} })
}))

function makeCapabilities(): OrchestrationCapabilitiesSnapshot {
  return {
    protocolVersion: '1.0.0',
    guideResourceUri: 'tuff://orchestration/guide',
    guideSummary: 'Guide summary',
    enabled: true,
    environmentId: 'local',
    callerPermissionCeiling: 'workspace-write',
    budgetPolicy: {
      maxHopDepth: 4,
      maxAutoTurnsWithoutHuman: 12,
      maxConcurrentChildren: 4,
      maxPingPongTurns: 3
    },
    executors: [
      {
        profileId: 'default-pi',
        label: 'Tuff Pi',
        executorKind: 'pi',
        runtimeProvider: 'pi-core',
        available: true,
        models: ['claude-sonnet'],
        supportsWorktree: true,
        supportsSteer: true,
        environmentId: 'local'
      }
    ],
    generatedAt: 100
  }
}

function makeSession(
  id: string,
  overrides: Partial<OrchestrationSessionSummary> = {}
): OrchestrationSessionSummary {
  return {
    sessionId: id,
    title: `Session ${id}`,
    projectId: 'proj-1',
    role: 'worker',
    parentSessionId: 'lead-1',
    rootRunGroupId: 'rg-1',
    executorProfileId: 'profile:cli:claude',
    executorKind: 'claude',
    runtimeProvider: 'cli-claude-stream',
    permissionCeiling: 'workspace-write',
    worktreeId: 'wt-1',
    worktreeBranch: 'task/feat/demo',
    worktreePath: '/tmp/wt-1',
    environmentId: 'local',
    state: 'working',
    activeTaskId: `task-${id}`,
    activeRunId: `run-${id}`,
    pendingInboxCount: 0,
    createdAt: 10,
    updatedAt: 20,
    ...overrides
  }
}

function makeTask(
  id: string,
  overrides: Partial<OrchestrationTaskRecord> = {}
): OrchestrationTaskRecord {
  return {
    id,
    runGroupId: 'rg-1',
    parentSessionId: 'lead-1',
    childSessionId: 's1',
    awaitsParentSessionId: 'lead-1',
    objective: 'Implement feature',
    executorProfileId: 'profile:cli:claude',
    modelPreference: null,
    dependsOn: [],
    outputSchema: null,
    structuredOutput: null,
    summary: null,
    artifactIds: ['art-1'],
    status: 'dispatched',
    hopDepth: 1,
    clientRequestId: null,
    latestRunId: 'run-1',
    attemptCount: 1,
    createdAt: 10,
    updatedAt: 20,
    completedAt: null,
    ...overrides
  }
}

function makeBoardItem(
  key: string,
  overrides: Partial<OrchestrationBoardItem> = {}
): OrchestrationBoardItem {
  return {
    scopeId: 'proj-1',
    key,
    status: 'in_progress',
    summary: `Board item ${key}`,
    ownerSessionId: 's1',
    claimRepoBranch: 'task/feat/demo',
    unblocks: ['phase-2'],
    artifactIds: ['art-1'],
    updatedAt: 30,
    ...overrides
  }
}

function createHarness() {
  const sessionListeners = new Set<(payload: OrchestrationSessionUpdatedPayload) => void>()
  const taskListeners = new Set<(payload: OrchestrationTaskUpdatedPayload) => void>()
  const boardListeners = new Set<(payload: OrchestrationBoardUpdatedPayload) => void>()

  const getCapabilities = vi.fn(async () => makeCapabilities())
  const listSessions = vi.fn(async () => ({
    sessions: [makeSession('s1')],
    tasks: [makeTask('task-s1')]
  }))
  const listBoard = vi.fn(async () => ({
    items: [makeBoardItem('phase-1')]
  }))
  const spawnSession = vi.fn(async () => ({
    sessionId: 's2',
    session: makeSession('s2', { title: 'Spawned Worker', updatedAt: 50 })
  }))
  const sendSession = vi.fn(async () => ({
    sessionId: 's1',
    accepted: true,
    mode: 'steer' as const
  }))
  const cancelTask = vi.fn(async () => ({
    taskId: 'task-s1',
    cancelledTaskIds: ['task-s1'],
    cancelledRunIds: ['run-1']
  }))
  const transferSession = vi.fn(async () => ({
    action: 'merge_back' as const,
    sourceSessionId: 's1',
    targetSessionId: 'lead-1',
    transferredMessageCount: 4
  }))
  const updateBoard = vi.fn(async () => ({
    ok: true,
    item: makeBoardItem('phase-1', { status: 'completed', updatedAt: 80 })
  }))
  const readArtifact = vi.fn(
    async (): Promise<OrchestrationReadArtifactResult> => ({
      artifact: {
        id: 'art-1',
        sessionId: 's1',
        taskId: 'task-s1',
        kind: 'diff',
        title: 'Refactor diff',
        relativePath: 'art-1.diff',
        byteSize: 128,
        sha256: 'abc123',
        createdAt: 10,
        expiresAt: null
      },
      content: 'diff --git a/a.ts b/a.ts',
      offset: 0,
      nextOffset: null,
      totalChars: 24,
      truncated: false
    })
  )

  const sdk: SessionOrchestrationSdk = {
    getCapabilities,
    listSessions,
    spawnSession,
    sendSession,
    cancelTask,
    transferSession,
    listBoard,
    updateBoard,
    readArtifact,
    listInbox: vi.fn(async () => ({ items: [], pendingCount: 0 })),
    answerInboxQuestion: vi.fn(async () => {
      throw new Error('unused')
    }),
    withdrawInboxQuestion: vi.fn(async () => {
      throw new Error('unused')
    }),
    extendBudget: vi.fn(async () => {
      throw new Error('unused')
    }),
    onSessionUpdated: (listener) => {
      sessionListeners.add(listener)
      return () => sessionListeners.delete(listener)
    },
    onTaskUpdated: (listener) => {
      taskListeners.add(listener)
      return () => taskListeners.delete(listener)
    },
    onInboxUpdated: () => () => {},
    onBoardUpdated: (listener) => {
      boardListeners.add(listener)
      return () => boardListeners.delete(listener)
    }
  }

  mockSdkHolder.sdk = sdk

  return {
    sdk,
    sessionListeners,
    taskListeners,
    boardListeners,
    getCapabilities,
    listSessions,
    listBoard,
    spawnSession,
    sendSession,
    cancelTask,
    transferSession,
    updateBoard,
    readArtifact
  }
}

const cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  mockSdkHolder.sdk = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useSessionOrchestration', () => {
  it('makes zero SDK calls or push subscriptions while disabled, and activates cleanly when enabled', async () => {
    const harness = createHarness()
    const enabled = ref(false)
    const scope = effectScope()
    const state = scope.run(() => useSessionOrchestration({ enabled }))!
    cleanups.push(() => scope.stop())

    expect(harness.getCapabilities).not.toHaveBeenCalled()
    expect(harness.listSessions).not.toHaveBeenCalled()
    expect(harness.sessionListeners.size).toBe(0)
    expect(state.sessions.value).toEqual([])

    enabled.value = true
    await nextTick()
    await Promise.resolve()
    await Promise.resolve()

    expect(harness.getCapabilities).toHaveBeenCalledTimes(1)
    expect(harness.listSessions).toHaveBeenCalledTimes(1)
    expect(harness.listBoard).toHaveBeenCalledTimes(1)
    expect(harness.sessionListeners.size).toBe(1)
    expect(harness.taskListeners.size).toBe(1)
    expect(harness.boardListeners.size).toBe(1)
    expect(state.sessions.value).toHaveLength(1)
    expect(state.workingCount.value).toBe(1)

    enabled.value = false
    await nextTick()
    expect(harness.sessionListeners.size).toBe(0)
    expect(state.sessions.value).toEqual([])
    expect(state.capabilities.value).toBeNull()
  })

  it('applies push.sessionUpdated, push.taskUpdated, and push.boardUpdated and disposes listeners on scope unmount', async () => {
    const harness = createHarness()
    const scope = effectScope()
    const state = scope.run(() => useSessionOrchestration({ enabled: true, projectId: 'proj-1' }))!

    await state.refresh()
    expect(state.sessions.value.map((s) => s.sessionId)).toEqual(['s1'])

    for (const listener of harness.sessionListeners) {
      listener({
        session: makeSession('s2', { state: 'waiting_human', updatedAt: 40 }),
        reason: 'created'
      })
    }
    expect(state.sessions.value.map((s) => s.sessionId)).toEqual(['s2', 's1'])
    expect(state.waitingHumanCount.value).toBe(1)
    expect(state.activeSessionCount.value).toBe(2)

    for (const listener of harness.sessionListeners) {
      listener({
        session: makeSession('s1'),
        reason: 'removed'
      })
    }
    expect(state.sessions.value.map((s) => s.sessionId)).toEqual(['s2'])

    for (const listener of harness.taskListeners) {
      listener({
        task: makeTask('task-s1', { status: 'completed', updatedAt: 90 }),
        reason: 'completed'
      })
    }
    expect(state.tasks.value[0]?.status).toBe('completed')

    for (const listener of harness.boardListeners) {
      listener({
        item: makeBoardItem('phase-2', { status: 'blocked', updatedAt: 100 }),
        reason: 'created'
      })
    }
    expect(state.boardItems.value.map((item) => item.key)).toEqual(['phase-2', 'phase-1'])

    scope.stop()
    expect(harness.sessionListeners.size).toBe(0)
    expect(harness.taskListeners.size).toBe(0)
    expect(harness.boardListeners.size).toBe(0)
  })

  it('executes spawnSession, sendSession (steer), cancelTask, transferSession, updateBoard, and readArtifact', async () => {
    const harness = createHarness()
    const scope = effectScope()
    const state = scope.run(() => useSessionOrchestration({ enabled: true, projectId: 'proj-1' }))!
    cleanups.push(() => scope.stop())

    await state.refresh()

    const spawned = await state.spawnSession({
      title: 'Spawned Worker',
      executorProfileId: 'profile:cli:claude',
      worktree: true
    })
    expect(spawned.sessionId).toBe('s2')
    expect(state.sessions.value.some((s) => s.sessionId === 's2')).toBe(true)

    const steered = await state.sendSession({
      sessionId: 's1',
      message: 'Focus on tests',
      mode: 'steer'
    })
    expect(steered.accepted).toBe(true)
    expect(harness.sendSession).toHaveBeenCalledWith({
      sessionId: 's1',
      message: 'Focus on tests',
      mode: 'steer'
    })

    const cancelled = await state.cancelTask({ taskId: 'task-s1' })
    expect(cancelled.cancelledTaskIds).toEqual(['task-s1'])
    expect(state.tasks.value.find((task) => task.id === 'task-s1')?.status).toBe('cancelled')

    const merged = await state.transferSession({
      action: 'merge_back',
      sourceSessionId: 's1',
      targetSessionId: 'lead-1'
    })
    expect(merged.transferredMessageCount).toBe(4)

    const updated = await state.updateBoard({
      scopeId: 'proj-1',
      key: 'phase-1',
      status: 'completed',
      summary: 'Done'
    })
    expect(updated.ok).toBe(true)
    expect(state.boardItems.value.find((item) => item.key === 'phase-1')?.status).toBe('completed')

    const artifact = await state.readArtifact({ artifactId: 'art-1' })
    expect(artifact.content).toContain('diff --git')
  })

  it('uses deferred loading for slow initial fetches and never polls on an interval (0 Hz idle)', async () => {
    vi.useFakeTimers()
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    const harness = createHarness()
    const slowCaps = Promise.withResolvers<OrchestrationCapabilitiesSnapshot>()
    harness.getCapabilities.mockImplementationOnce(() => slowCaps.promise)

    const scope = effectScope()
    const state = scope.run(() => useSessionOrchestration({ enabled: true }))!
    cleanups.push(() => {
      slowCaps.resolve(makeCapabilities())
      scope.stop()
    })

    expect(state.loading.value).toBe(true)
    expect(state.showSkeleton.value).toBe(false)

    await nextTick()
    vi.advanceTimersByTime(160)
    expect(state.showSkeleton.value).toBe(true)

    slowCaps.resolve(makeCapabilities())
    await Promise.resolve()
    await Promise.resolve()
    await nextTick()

    expect(state.loading.value).toBe(false)
    vi.advanceTimersByTime(500)
    await nextTick()
    expect(state.showSkeleton.value).toBe(false)
    expect(setIntervalSpy).not.toHaveBeenCalled()
  })

  it('prevents stale refresh snapshots and out-of-order push events from clobbering newer session/task updates', async () => {
    const harness = createHarness()
    const slowSessions = Promise.withResolvers<{
      sessions: OrchestrationSessionSummary[]
      tasks: OrchestrationTaskRecord[]
    }>()
    harness.listSessions.mockImplementationOnce(() => slowSessions.promise)

    const scope = effectScope()
    const state = scope.run(() => useSessionOrchestration({ enabled: true, projectId: 'proj-1' }))!
    cleanups.push(() => scope.stop())

    // Push arrives while refresh is in flight with newer updatedAt=500.
    for (const listener of harness.sessionListeners) {
      listener({
        session: makeSession('s1', { state: 'completed', updatedAt: 500 }),
        reason: 'state_changed'
      })
    }
    for (const listener of harness.taskListeners) {
      listener({
        task: makeTask('task-s1', { status: 'completed', updatedAt: 500 }),
        reason: 'completed'
      })
    }

    // Stale refresh returns older updatedAt=100 -> newer push state MUST survive!
    slowSessions.resolve({
      sessions: [makeSession('s1', { state: 'working', updatedAt: 100 })],
      tasks: [makeTask('task-s1', { status: 'dispatched', updatedAt: 100 })]
    })
    await Promise.resolve()
    await Promise.resolve()
    await nextTick()

    expect(state.sessions.value[0]?.state).toBe('completed')
    expect(state.tasks.value[0]?.status).toBe('completed')

    // Late out-of-order push with older updatedAt=200 MUST be ignored!
    for (const listener of harness.sessionListeners) {
      listener({
        session: makeSession('s1', { state: 'working', updatedAt: 200 }),
        reason: 'updated'
      })
    }
    expect(state.sessions.value[0]?.state).toBe('completed')
  })

  it('uses summaryRevision so equal-updatedAt projected inbox changes win while stale same-ms snapshots lose', async () => {
    const harness = createHarness()
    const slowRefresh = Promise.withResolvers<{
      sessions: OrchestrationSessionSummary[]
      tasks: OrchestrationTaskRecord[]
    }>()
    harness.listSessions.mockImplementationOnce(() => slowRefresh.promise)

    const scope = effectScope()
    const state = scope.run(() => useSessionOrchestration({ enabled: true, projectId: 'proj-1' }))!
    cleanups.push(() => scope.stop())

    // Push arrives at updatedAt=500, summaryRevision=10 with pendingInboxCount=0.
    for (const listener of harness.sessionListeners) {
      listener({
        session: makeSession('s1', {
          state: 'working',
          pendingInboxCount: 0,
          updatedAt: 500,
          summaryRevision: 10
        }),
        reason: 'updated'
      })
    }

    // Refresh saw a newer nonblocking inbox item (same session updatedAt=500, summaryRevision=11)
    // -> MUST replace the older rev-10 push!
    slowRefresh.resolve({
      sessions: [
        makeSession('s1', {
          state: 'waiting_human',
          pendingInboxCount: 1,
          updatedAt: 500,
          summaryRevision: 11
        })
      ],
      tasks: []
    })
    await Promise.resolve()
    await Promise.resolve()
    await nextTick()

    expect(state.sessions.value[0]?.state).toBe('waiting_human')
    expect(state.sessions.value[0]?.pendingInboxCount).toBe(1)

    // Now test the opposite: a same-ms push at rev=12 arrives before a stale rev=11 refresh resolves.
    const staleRefresh = Promise.withResolvers<{
      sessions: OrchestrationSessionSummary[]
      tasks: OrchestrationTaskRecord[]
    }>()
    harness.listSessions.mockImplementationOnce(() => staleRefresh.promise)
    const refresh2 = state.refresh()

    for (const listener of harness.sessionListeners) {
      listener({
        session: makeSession('s1', {
          state: 'completed',
          pendingInboxCount: 0,
          updatedAt: 500,
          summaryRevision: 12
        }),
        reason: 'state_changed'
      })
    }

    staleRefresh.resolve({
      sessions: [
        makeSession('s1', {
          state: 'waiting_human',
          pendingInboxCount: 1,
          updatedAt: 500,
          summaryRevision: 11
        })
      ],
      tasks: []
    })
    await refresh2

    expect(state.sessions.value[0]?.state).toBe('completed')
    expect(state.sessions.value[0]?.pendingInboxCount).toBe(0)
  })
})
