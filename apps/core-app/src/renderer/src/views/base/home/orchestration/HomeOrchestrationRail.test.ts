// @vitest-environment jsdom
import type {
  OrchestrationBoardItem,
  OrchestrationReadArtifactResult,
  OrchestrationSessionSummary,
  OrchestrationTaskRecord
} from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import { config, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import HomeLeadStatusStrip from './HomeLeadStatusStrip.vue'
import HomeOrchestrationRail from './HomeOrchestrationRail.vue'

enableAutoUnmount(afterEach)

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

const originalStubs = config.global.stubs

beforeAll(() => {
  config.global.stubs = {
    ...originalStubs,
    teleport: true
  }
})

afterAll(() => {
  config.global.stubs = originalStubs
})

function makeSession(
  id: string,
  overrides: Partial<OrchestrationSessionSummary> = {}
): OrchestrationSessionSummary {
  return {
    sessionId: id,
    title: `Worker ${id}`,
    projectId: 'proj-1',
    role: 'worker',
    parentSessionId: 'lead-1',
    rootRunGroupId: 'rg-1',
    executorProfileId: 'profile:cli:claude',
    executorKind: 'claude',
    runtimeProvider: 'cli-claude-stream',
    permissionCeiling: 'workspace-write',
    worktreeId: 'wt-1',
    worktreeBranch: 'task/feat/cache-refactor',
    worktreePath: '/tmp/wt-cache',
    environmentId: 'local',
    state: 'working',
    activeTaskId: `task-${id}`,
    activeRunId: `run-${id}`,
    pendingInboxCount: 0,
    createdAt: 1,
    updatedAt: 2,
    ...overrides
  }
}

function makeTask(id: string, childSessionId: string): OrchestrationTaskRecord {
  return {
    id,
    runGroupId: 'rg-1',
    parentSessionId: 'lead-1',
    childSessionId,
    awaitsParentSessionId: 'lead-1',
    objective: 'Refactor cache',
    executorProfileId: 'profile:cli:claude',
    modelPreference: null,
    dependsOn: [],
    outputSchema: null,
    structuredOutput: null,
    summary: 'Cache refactored',
    artifactIds: ['art_diff_1'],
    status: 'dispatched',
    hopDepth: 1,
    clientRequestId: null,
    latestRunId: 'run-1',
    attemptCount: 1,
    createdAt: 1,
    updatedAt: 2,
    completedAt: null
  }
}

function makeBoardItem(): OrchestrationBoardItem {
  return {
    scopeId: 'proj-1',
    key: 'cache-layer',
    status: 'in_progress',
    summary: 'Implementing LRU cache eviction',
    ownerSessionId: 's-working',
    claimRepoBranch: 'task/feat/cache-refactor',
    unblocks: ['codex-review'],
    artifactIds: ['art_diff_1'],
    updatedAt: 5
  }
}

describe('HomeOrchestrationRail', () => {
  it('renders TxRowSkeleton + TxSkeleton loading state when showSkeleton is true', () => {
    const wrapper = mount(HomeOrchestrationRail, {
      props: {
        open: true,
        sessions: [],
        tasks: [],
        boardItems: [],
        loading: true,
        showSkeleton: true
      }
    })

    expect(wrapper.find('[data-testid="rail-loading-skeleton"]').exists()).toBe(true)
    expect(wrapper.find('.tx-row-skeleton').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rail-empty-sessions"]').exists()).toBe(false)
  })

  it('renders all 5 session state badges, executor kinds, worktree chips, and emits 1-click Steer / Handoff / Cancel / Merge Back actions', async () => {
    const sessions = [
      makeSession('s-idle', { state: 'idle', executorProfileId: 'default-pi', executorKind: 'pi' }),
      makeSession('s-working', { state: 'working' }),
      makeSession('s-waiting', { state: 'waiting_human' }),
      makeSession('s-done', { state: 'completed', activeTaskId: null }),
      makeSession('s-failed', { state: 'failed', activeTaskId: null })
    ]

    const wrapper = mount(HomeOrchestrationRail, {
      props: {
        open: true,
        sessions,
        tasks: [makeTask('task-s-working', 's-working')],
        boardItems: [makeBoardItem()],
        activeConversationId: 'lead-1'
      }
    })

    expect(wrapper.get('[data-testid="session-state-badge-s-idle"]').text()).toContain(
      'home.orchestration.states.idle'
    )
    expect(wrapper.get('[data-testid="session-state-badge-s-working"]').text()).toContain(
      'home.orchestration.states.working'
    )
    expect(wrapper.get('[data-testid="session-state-badge-s-waiting"]').text()).toContain(
      'home.orchestration.states.waiting_human'
    )
    expect(wrapper.get('[data-testid="session-state-badge-s-done"]').text()).toContain(
      'home.orchestration.states.completed'
    )
    expect(wrapper.get('[data-testid="session-state-badge-s-failed"]').text()).toContain(
      'home.orchestration.states.failed'
    )

    // Worktree badge renders the branch name
    expect(wrapper.findAll('[data-testid="home-worktree-badge"]').length).toBeGreaterThan(0)
    expect(wrapper.text()).toContain('task/feat/cache-refactor')

    // Herdr PTY handoff is shown for external CLI (claude) and hidden for default-pi
    expect(wrapper.find('[data-testid="rail-handoff-btn-s-working"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rail-handoff-btn-s-idle"]').exists()).toBe(false)

    // Steer inline form submission
    await wrapper.get('[data-testid="rail-steer-toggle-s-working"]').trigger('click')
    const input = wrapper.get('[data-testid="rail-steer-form-s-working"] input')
    await input.setValue('Prioritize unit tests')
    await wrapper.get('[data-testid="rail-steer-form-s-working"]').trigger('submit')
    expect(wrapper.emitted('steer')).toEqual([
      [{ sessionId: 's-working', message: 'Prioritize unit tests' }]
    ])

    // Handoff to Herdr PTY
    await wrapper.get('[data-testid="rail-handoff-btn-s-working"]').trigger('click')
    expect(wrapper.emitted('handoff-terminal')?.[0]?.[0]).toMatchObject({ sessionId: 's-working' })

    // Cancel task
    await wrapper.get('[data-testid="rail-cancel-btn-s-working"]').trigger('click')
    expect(wrapper.emitted('cancel-task')).toEqual([
      [{ taskId: 'task-s-working', sessionId: 's-working' }]
    ])

    // Merge back
    await wrapper.get('[data-testid="rail-merge-back-btn-s-done"]').trigger('click')
    expect(wrapper.emitted('merge-back')).toEqual([
      [{ sourceSessionId: 's-done', targetSessionId: 'lead-1' }]
    ])
  })

  it('switches to Whiteboard tab, updates board status, and opens Artifact Preview Drawer', async () => {
    const readArtifact = vi.fn(
      async (artifactId: string): Promise<OrchestrationReadArtifactResult> => ({
        artifact: {
          id: artifactId,
          sessionId: 's-working',
          taskId: 'task-s-working',
          kind: 'diff',
          title: 'Cache Diff Report',
          relativePath: 'cache.diff',
          byteSize: 2048,
          sha256: 'deadbeef',
          createdAt: 1,
          expiresAt: null
        },
        content: '+ export function createLruCache() {}',
        offset: 0,
        nextOffset: null,
        totalChars: 37,
        truncated: false
      })
    )

    const wrapper = mount(HomeOrchestrationRail, {
      props: {
        open: true,
        sessions: [makeSession('s-working')],
        tasks: [makeTask('task-s-working', 's-working')],
        boardItems: [makeBoardItem()],
        readArtifact
      }
    })

    // Switch to Whiteboard tab
    await wrapper.get('[data-testid="rail-tab-board"]').trigger('click')
    expect(wrapper.find('[data-testid="rail-board-card-cache-layer"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Implementing LRU cache eviction')
    expect(wrapper.text()).toContain('codex-review')

    // Mark whiteboard card completed
    await wrapper.get('[data-testid="rail-board-complete-btn-cache-layer"]').trigger('click')
    expect(wrapper.emitted('update-board')).toEqual([
      [
        {
          scopeId: 'proj-1',
          key: 'cache-layer',
          status: 'completed',
          summary: 'Implementing LRU cache eviction',
          claimRepoBranch: null
        }
      ]
    ])

    // Open Artifact preview drawer
    await wrapper.get('[data-testid="rail-board-artifact-btn-art_diff_1"]').trigger('click')
    await flushPromises()
    expect(readArtifact).toHaveBeenCalledWith('art_diff_1')
    expect(wrapper.get('[data-testid="rail-artifact-content"]').text()).toContain('createLruCache')
  })
})

describe('HomeLeadStatusStrip', () => {
  it('renders Lead mode, active sub-session count pills, rail toggle, and inbox unread badge', async () => {
    const wrapper = mount(HomeLeadStatusStrip, {
      props: {
        isDirectExecutor: false,
        executorLabel: 'Tuff Pi',
        workingCount: 2,
        waitingHumanCount: 1,
        totalSessionCount: 3,
        pendingInboxCount: 4,
        railOpen: false,
        inboxOpen: false
      }
    })

    expect(wrapper.get('[data-testid="lead-mode-indicator"]').text()).toBe(
      'home.orchestration.lead.modeOrchestrator'
    )
    expect(wrapper.get('[data-testid="lead-working-pill"]').text()).toContain('"count":2')
    expect(wrapper.get('[data-testid="lead-waiting-pill"]').text()).toContain('"count":1')
    expect(wrapper.get('[data-testid="orchestration-inbox-badge"]').text()).toContain('4')

    await wrapper.get('[data-testid="orchestration-rail-toggle"]').trigger('click')
    await wrapper.get('[data-testid="orchestration-inbox-toggle"]').trigger('click')
    expect(wrapper.emitted('toggle-rail')).toHaveLength(1)
    expect(wrapper.emitted('open-inbox')).toHaveLength(1)
  })

  it('renders parent breadcrumb on child sessions and emits open-parent when clicked', async () => {
    const wrapper = mount(HomeLeadStatusStrip, {
      props: {
        parentSession: { sessionId: 'lead-root', title: 'Main Refactor Thread' }
      }
    })
    const breadcrumb = wrapper.get('[data-testid="lead-parent-breadcrumb"]')
    expect(breadcrumb.text()).toContain('Main Refactor Thread')
    await breadcrumb.trigger('click')
    expect(wrapper.emitted('open-parent')).toEqual([['lead-root']])
  })
})

describe('HomeOrchestrationRail Batch 4 fixes', () => {
  it('resolves cancel button from tasks even when session.activeTaskId is null, hides empty whiteboard tab, renders handed_off state, and emits view-diff', async () => {
    const workingWithoutActiveTaskId = makeSession('s-race', {
      state: 'working',
      activeTaskId: null
    })
    const handedOffSession = makeSession('s-term', {
      state: 'handed_off',
      activeTaskId: null
    })
    const wrapper = mount(HomeOrchestrationRail, {
      props: {
        open: true,
        sessions: [workingWithoutActiveTaskId, handedOffSession],
        tasks: [makeTask('task-from-dag', 's-race')],
        boardItems: []
      }
    })

    // Whiteboard tab is hidden by default when there are no board items.
    expect(wrapper.find('[data-testid="rail-tab-board"]').exists()).toBe(false)

    // Handed-off state renders cleanly.
    expect(wrapper.get('[data-testid="session-state-badge-s-term"]').text()).toContain(
      'home.orchestration.states.handed_off'
    )

    // Cancel button still renders via tasksBySessionId fallback and emits the active taskId!
    await wrapper.get('[data-testid="rail-cancel-btn-s-race"]').trigger('click')
    expect(wrapper.emitted('cancel-task')).toEqual([
      [{ taskId: 'task-from-dag', sessionId: 's-race' }]
    ])

    // View Changes emits view-diff for worktree sessions.
    await wrapper.get('[data-testid="rail-diff-btn-s-race"]').trigger('click')
    expect(wrapper.emitted('view-diff')).toEqual([['s-race']])
  })

  it('retains steer draft when async submitSteer fails and clears only on success', async () => {
    const submitSteer = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const wrapper = mount(HomeOrchestrationRail, {
      props: {
        open: true,
        sessions: [makeSession('s-steer')],
        tasks: [],
        boardItems: [],
        submitSteer
      }
    })

    await wrapper.get('[data-testid="rail-steer-toggle-s-steer"]').trigger('click')
    const input = wrapper.get('[data-testid="rail-steer-form-s-steer"] input')
    await input.setValue('Do not wipe this steer note')
    await wrapper.get('[data-testid="rail-steer-form-s-steer"]').trigger('submit')
    await flushPromises()

    // Failed submit MUST keep the form open and preserve the draft!
    expect(wrapper.find('[data-testid="rail-steer-form-s-steer"]').exists()).toBe(true)
    expect((input.element as HTMLInputElement).value).toBe('Do not wipe this steer note')

    // Retry succeeds -> form closes cleanly.
    await wrapper.get('[data-testid="rail-steer-form-s-steer"]').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="rail-steer-form-s-steer"]').exists()).toBe(false)
  })
})
