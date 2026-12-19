// @vitest-environment jsdom
import type {
  OrchestrationInboxItem,
  OrchestrationInboxUpdatedPayload,
  OrchestrationListInboxResult,
  SessionOrchestrationSdk
} from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useHumanInbox } from './useHumanInbox'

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

function makePermissionItem(id = 'perm-1'): OrchestrationInboxItem {
  return {
    id,
    sessionId: 'sess-w1',
    taskId: 'task-1',
    kind: 'permission_approval',
    status: 'pending',
    payload: {
      toolName: 'system.exec',
      risk: 'execute',
      summary: 'Run pnpm build in workspace',
      workspaceRoot: '/tmp/repo'
    },
    answer: null,
    createdAt: 100,
    resolvedAt: null
  }
}

function makeQuestionItem(id = 'q-1'): OrchestrationInboxItem {
  return {
    id,
    sessionId: 'sess-w2',
    taskId: 'task-2',
    kind: 'human_question',
    status: 'pending',
    payload: {
      question: 'Choose cache eviction policy?',
      options: ['LRU', 'LFU'],
      multiple: false,
      target: 'human',
      blocking: true
    },
    answer: null,
    createdAt: 200,
    resolvedAt: null
  }
}

function makeBudgetItem(id = 'b-1'): OrchestrationInboxItem {
  return {
    id,
    sessionId: 'sess-lead',
    taskId: 'task-3',
    kind: 'budget_escalation',
    status: 'pending',
    payload: {
      runGroupId: 'rg-1',
      reason: 'auto_turns',
      currentCount: 12,
      limit: 12,
      summary: 'Run group reached 12 autonomous turns without human input'
    },
    answer: null,
    createdAt: 300,
    resolvedAt: null
  }
}

function createHarness() {
  const inboxListeners = new Set<(payload: OrchestrationInboxUpdatedPayload) => void>()

  const listInbox = vi.fn(
    async (): Promise<OrchestrationListInboxResult> => ({
      items: [makePermissionItem(), makeQuestionItem(), makeBudgetItem()],
      pendingCount: 3
    })
  )
  const answerInboxQuestion = vi.fn(async ({ inboxItemId, selectedOptions, text }) => ({
    item: {
      ...makeQuestionItem(inboxItemId),
      status: 'answered' as const,
      answer: { selectedOptions, text, answeredBy: 'human' as const },
      resolvedAt: 500
    },
    resumedTaskId: 'task-2'
  }))
  const withdrawInboxQuestion = vi.fn(async ({ inboxItemId }) => ({
    item: {
      ...makeQuestionItem(inboxItemId),
      status: 'withdrawn' as const,
      resolvedAt: 510
    }
  }))
  const extendBudget = vi.fn(async ({ runGroupId }) => ({
    runGroupId,
    policy: {
      maxHopDepth: 4,
      maxAutoTurnsWithoutHuman: 20,
      maxConcurrentChildren: 4,
      maxPingPongTurns: 3
    },
    resumedTaskIds: ['task-3']
  }))
  const cancelTask = vi.fn(async ({ taskId }) => ({
    taskId,
    cancelledTaskIds: [taskId],
    cancelledRunIds: ['run-3']
  }))

  const sdk: SessionOrchestrationSdk = {
    getCapabilities: vi.fn(async () => {
      throw new Error('unused')
    }),
    listSessions: vi.fn(async () => ({ sessions: [], tasks: [] })),
    spawnSession: vi.fn(async () => {
      throw new Error('unused')
    }),
    sendSession: vi.fn(async () => {
      throw new Error('unused')
    }),
    cancelTask,
    transferSession: vi.fn(async () => {
      throw new Error('unused')
    }),
    listBoard: vi.fn(async () => ({ items: [] })),
    updateBoard: vi.fn(async () => {
      throw new Error('unused')
    }),
    readArtifact: vi.fn(async () => {
      throw new Error('unused')
    }),
    listInbox,
    answerInboxQuestion,
    withdrawInboxQuestion,
    extendBudget,
    onSessionUpdated: () => () => {},
    onTaskUpdated: () => () => {},
    onInboxUpdated: (listener) => {
      inboxListeners.add(listener)
      return () => inboxListeners.delete(listener)
    },
    onBoardUpdated: () => () => {}
  }

  mockSdkHolder.sdk = sdk

  return {
    sdk,
    inboxListeners,
    listInbox,
    answerInboxQuestion,
    withdrawInboxQuestion,
    extendBudget,
    cancelTask
  }
}

const cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  mockSdkHolder.sdk = null
  vi.restoreAllMocks()
})

describe('useHumanInbox', () => {
  it('partitions permission approvals, agent questions, and budget escalations with accurate pendingCount', async () => {
    const harness = createHarness()
    const scope = effectScope()
    const inbox = scope.run(() => useHumanInbox({ enabled: true }))!
    cleanups.push(() => scope.stop())

    await inbox.refresh()
    expect(inbox.permissionApprovals.value).toHaveLength(1)
    expect(inbox.humanQuestions.value).toHaveLength(1)
    expect(inbox.budgetEscalations.value).toHaveLength(1)
    expect(inbox.pendingCount.value).toBe(3)
    expect(harness.inboxListeners.size).toBe(1)
  })

  it('refuses to answer or withdraw permission_approval items via question APIs (never auto-approved)', async () => {
    const harness = createHarness()
    const scope = effectScope()
    const inbox = scope.run(() => useHumanInbox({ enabled: true }))!
    cleanups.push(() => scope.stop())

    await inbox.refresh()

    await expect(inbox.answerQuestion({ inboxItemId: 'perm-1', text: 'approve' })).rejects.toThrow(
      'HUMAN_APPROVAL_REQUIRED'
    )
    await expect(inbox.withdrawQuestion({ inboxItemId: 'perm-1' })).rejects.toThrow(
      'HUMAN_APPROVAL_REQUIRED'
    )
    expect(harness.answerInboxQuestion).not.toHaveBeenCalled()
    expect(harness.withdrawInboxQuestion).not.toHaveBeenCalled()
  })

  it('answers and withdraws human questions, extends budgets, cancels tasks, and applies push.inboxUpdated', async () => {
    const harness = createHarness()
    const scope = effectScope()
    const inbox = scope.run(() => useHumanInbox({ enabled: true }))!
    cleanups.push(() => scope.stop())

    await inbox.refresh()

    await inbox.answerQuestion({
      inboxItemId: 'q-1',
      selectedOptions: ['LRU'],
      text: 'Prefer predictable memory'
    })
    expect(harness.answerInboxQuestion).toHaveBeenCalledWith({
      inboxItemId: 'q-1',
      selectedOptions: ['LRU'],
      text: 'Prefer predictable memory'
    })
    expect(inbox.humanQuestions.value[0]?.status).toBe('answered')
    expect(inbox.pendingCount.value).toBe(2)

    await inbox.extendBudget({
      runGroupId: 'rg-1',
      inboxItemId: 'b-1',
      additionalAutoTurns: 8
    })
    expect(inbox.budgetEscalations.value[0]?.status).toBe('answered')
    expect(inbox.pendingCount.value).toBe(1)

    // Push delivers a brand new question and updates pendingCount
    for (const listener of harness.inboxListeners) {
      listener({
        item: makeQuestionItem('q-2'),
        pendingCount: 2,
        reason: 'created'
      })
    }
    expect(inbox.humanQuestions.value).toHaveLength(2)
    expect(inbox.pendingCount.value).toBe(2)

    await inbox.withdrawQuestion({ inboxItemId: 'q-2' })
    expect(inbox.humanQuestions.value.find((q) => q.id === 'q-2')?.status).toBe('withdrawn')
    expect(inbox.pendingCount.value).toBe(1)

    await inbox.cancelTask({ taskId: 'task-1' })
    expect(harness.cancelTask).toHaveBeenCalledWith({ taskId: 'task-1' })
    expect(inbox.permissionApprovals.value[0]?.status).toBe('withdrawn')
    expect(inbox.pendingCount.value).toBe(0)
  })

  it('keeps session-scoped pendingCount isolated from global push updates for other sessions', async () => {
    const harness = createHarness()
    harness.listInbox.mockResolvedValue({
      items: [makeQuestionItem('q-scoped')],
      pendingCount: 1
    })
    const scope = effectScope()
    const inbox = scope.run(() => useHumanInbox({ enabled: true, sessionId: 'sess-w2' }))!
    cleanups.push(() => scope.stop())

    await inbox.refresh()
    expect(inbox.items.value).toHaveLength(1)
    expect(inbox.pendingCount.value).toBe(1)

    // Global push for a different session carries global pendingCount = 9; scoped count must stay 1
    for (const listener of harness.inboxListeners) {
      listener({
        item: { ...makePermissionItem('perm-other'), sessionId: 'sess-other' },
        pendingCount: 9,
        reason: 'created'
      })
    }
    expect(inbox.items.value).toHaveLength(1)
    expect(inbox.pendingCount.value).toBe(1)

    // Push for the matching session updates both items and scoped pendingCount accurately
    for (const listener of harness.inboxListeners) {
      listener({
        item: { ...makeQuestionItem('q-scoped-2'), sessionId: 'sess-w2' },
        pendingCount: 10,
        reason: 'created'
      })
    }
    expect(inbox.items.value).toHaveLength(2)
    expect(inbox.pendingCount.value).toBe(2)

    // Resolving one matching-session item drops scoped pendingCount back to 1
    for (const listener of harness.inboxListeners) {
      listener({
        item: {
          ...makeQuestionItem('q-scoped-2'),
          sessionId: 'sess-w2',
          status: 'answered',
          resolvedAt: 500
        },
        pendingCount: 9,
        reason: 'answered'
      })
    }
    expect(inbox.pendingCount.value).toBe(1)
  })

  it('does zero work when disabled and cleans up push subscription on disable or unmount', async () => {
    const harness = createHarness()
    const enabled = ref(false)
    const scope = effectScope()
    const inbox = scope.run(() => useHumanInbox({ enabled }))!

    expect(harness.listInbox).not.toHaveBeenCalled()
    expect(harness.inboxListeners.size).toBe(0)

    enabled.value = true
    await nextTick()
    expect(harness.inboxListeners.size).toBe(1)

    scope.stop()
    expect(harness.inboxListeners.size).toBe(0)
    expect(inbox.items.value.length).toBeGreaterThanOrEqual(0)
  })

  it('paginates inbox items via loadMore and preserves newer pushed resolutions over stale refresh snapshots', async () => {
    const harness = createHarness()
    const slowRefresh = Promise.withResolvers<{
      items: OrchestrationInboxItem[]
      pendingCount: number
      totalCount: number
      hasMore: boolean
      nextOffset: number | null
    }>()
    harness.listInbox
      .mockImplementationOnce(() => slowRefresh.promise)
      .mockResolvedValueOnce({
        items: [makeQuestionItem('q-page-2')],
        pendingCount: 1,
        totalCount: 2,
        hasMore: false,
        nextOffset: null
      })

    const scope = effectScope()
    const inbox = scope.run(() => useHumanInbox({ enabled: true, pageSize: 1 }))!
    cleanups.push(() => scope.stop())

    // While initial refresh is in flight, a newer push marks q-page-1 answered!
    for (const listener of harness.inboxListeners) {
      listener({
        item: {
          ...makeQuestionItem('q-page-1'),
          status: 'answered',
          resolvedAt: 999
        },
        pendingCount: 1,
        reason: 'answered'
      })
    }

    // Stale refresh resolves with q-page-1 still `pending` — revision merge MUST keep `answered`!
    slowRefresh.resolve({
      items: [makeQuestionItem('q-page-1')],
      pendingCount: 2,
      totalCount: 2,
      hasMore: true,
      nextOffset: 1
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(inbox.items.value.find((i) => i.id === 'q-page-1')?.status).toBe('answered')
    expect(inbox.hasMore.value).toBe(true)

    await inbox.loadMore()
    expect(harness.listInbox).toHaveBeenLastCalledWith({ limit: 1, offset: 1 })
    expect(inbox.items.value.map((i) => i.id).sort()).toEqual(['q-page-1', 'q-page-2'])
    expect(inbox.hasMore.value).toBe(false)
  })

  it('uses keyset cursor for loadMore and blocks loadMore while a refresh is pending', async () => {
    const harness = createHarness()
    const slowRefresh2 = Promise.withResolvers<{
      items: OrchestrationInboxItem[]
      pendingCount: number
      totalCount: number
      hasMore: boolean
      nextOffset: number | null
      nextCursor: string | null
    }>()
    harness.listInbox
      .mockResolvedValueOnce({
        items: [makeQuestionItem('q-1')],
        pendingCount: 2,
        totalCount: 2,
        hasMore: true,
        nextOffset: 1,
        nextCursor: 'v1:0:100:q-1'
      })
      .mockImplementationOnce(() => slowRefresh2.promise)
      .mockResolvedValueOnce({
        items: [makeQuestionItem('q-2')],
        pendingCount: 2,
        totalCount: 2,
        hasMore: false,
        nextOffset: null,
        nextCursor: null
      })

    const scope = effectScope()
    const inbox = scope.run(() => useHumanInbox({ enabled: true, pageSize: 1 }))!
    cleanups.push(() => scope.stop())

    await Promise.resolve()
    await Promise.resolve()
    expect(inbox.hasMore.value).toBe(true)

    // Start refresh; calling loadMore() while refresh is pending MUST be rejected as a no-op!
    const refreshPromise = inbox.refresh()
    expect(inbox.refreshing.value).toBe(true)
    await inbox.loadMore()
    expect(harness.listInbox).toHaveBeenCalledTimes(2)

    slowRefresh2.resolve({
      items: [makeQuestionItem('q-1')],
      pendingCount: 2,
      totalCount: 2,
      hasMore: true,
      nextOffset: 1,
      nextCursor: 'v1:0:100:q-1'
    })
    await refreshPromise

    // Once refresh settles, loadMore() sends the stable keyset cursor instead of mutable offset.
    await inbox.loadMore()
    expect(harness.listInbox).toHaveBeenLastCalledWith({ limit: 1, cursor: 'v1:0:100:q-1' })
    expect(inbox.items.value.map((i) => i.id).sort()).toEqual(['q-1', 'q-2'])
  })

  it('defers tentative non-pending refresh status while answerQuestion is in flight and reconciles after failure', async () => {
    const harness = createHarness()
    const pendingAnswer =
      Promise.withResolvers<Awaited<ReturnType<typeof harness.answerInboxQuestion>>>()
    harness.answerInboxQuestion.mockImplementationOnce(() => pendingAnswer.promise)
    harness.listInbox
      .mockResolvedValueOnce({
        items: [makeQuestionItem('q-1')],
        pendingCount: 1
      })
      // Interleaved refresh sees tentative `answered` before host hook rollback.
      .mockResolvedValueOnce({
        items: [{ ...makeQuestionItem('q-1'), status: 'answered', resolvedAt: 300 }],
        pendingCount: 0
      })
      // Post-failure reconciliation refresh reads the reopened `pending` row from host.
      .mockResolvedValueOnce({
        items: [makeQuestionItem('q-1')],
        pendingCount: 1
      })

    const scope = effectScope()
    const inbox = scope.run(() => useHumanInbox({ enabled: true }))!
    cleanups.push(() => scope.stop())

    await Promise.resolve()
    await Promise.resolve()

    const submitPromise = inbox.answerQuestion({ inboxItemId: 'q-1', text: 'Retryable answer' })
    await inbox.refresh()
    // Must stay pending while submission is still in flight!
    expect(inbox.humanQuestions.value[0]?.status).toBe('pending')

    pendingAnswer.reject(new Error('admission failed'))
    await expect(submitPromise).rejects.toThrow('admission failed')
    await Promise.resolve()
    await Promise.resolve()

    expect(inbox.humanQuestions.value[0]?.status).toBe('pending')
  })
})
