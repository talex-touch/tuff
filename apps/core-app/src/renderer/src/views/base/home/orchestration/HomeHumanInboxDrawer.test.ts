// @vitest-environment jsdom
import type {
  BudgetEscalationInboxItem,
  HumanQuestionInboxItem,
  PermissionApprovalInboxItem
} from '~/modules/orchestration/useHumanInbox'
import { config, enableAutoUnmount, mount } from '@vue/test-utils'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import HomeHumanInboxDrawer from './HomeHumanInboxDrawer.vue'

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

function makePermission(): PermissionApprovalInboxItem {
  return {
    id: 'perm-1',
    sessionId: 'sess-claude-1',
    taskId: 'task-1',
    kind: 'permission_approval',
    status: 'pending',
    payload: {
      toolName: 'system.exec',
      risk: 'execute',
      summary: 'Execute migration check script',
      workspaceRoot: '/tmp/wt-migration'
    },
    answer: null,
    createdAt: 100,
    resolvedAt: null
  }
}

function makeSingleQuestion(): HumanQuestionInboxItem {
  return {
    id: 'q-single',
    sessionId: 'sess-claude-2',
    taskId: 'task-2',
    kind: 'human_question',
    status: 'pending',
    payload: {
      question: 'Which eviction strategy should we adopt?',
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

function makeMultiQuestion(): HumanQuestionInboxItem {
  return {
    id: 'q-multi',
    sessionId: 'sess-codex-1',
    taskId: 'task-3',
    kind: 'human_question',
    status: 'pending',
    payload: {
      question: 'Which targets should be checked?',
      options: ['macOS', 'Windows', 'Linux'],
      multiple: true,
      target: 'human',
      blocking: true
    },
    answer: null,
    createdAt: 210,
    resolvedAt: null
  }
}

function makeBudget(): BudgetEscalationInboxItem {
  return {
    id: 'budget-1',
    sessionId: 'sess-lead',
    taskId: 'task-4',
    kind: 'budget_escalation',
    status: 'pending',
    payload: {
      runGroupId: 'rg-9',
      reason: 'auto_turns',
      currentCount: 12,
      limit: 12,
      summary: 'Continuous autonomous turns reached cap'
    },
    answer: null,
    createdAt: 300,
    resolvedAt: null
  }
}

describe('HomeHumanInboxDrawer', () => {
  it('renders clearly partitioned sections and keeps high-risk permissions linked to host confirmation without auto-approve', async () => {
    const wrapper = mount(HomeHumanInboxDrawer, {
      props: {
        visible: true,
        permissionApprovals: [makePermission()],
        humanQuestions: [makeSingleQuestion()],
        budgetEscalations: [makeBudget()]
      }
    })

    expect(wrapper.find('[data-testid="inbox-section-permissions"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="inbox-section-questions"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="inbox-section-budgets"]').exists()).toBe(true)

    const permSection = wrapper.get('[data-testid="inbox-section-permissions"]')
    expect(permSection.text()).toContain('home.orchestration.inbox.permissions.notice')
    expect(permSection.text()).toContain('system.exec')
    expect(permSection.find('[data-testid="inbox-question-submit-perm-1"]').exists()).toBe(false)

    // Clicking host confirmation review jumps to source session without emitting answer-question
    await wrapper.get('[data-testid="inbox-permission-review-perm-1"]').trigger('click')
    expect(wrapper.emitted('open-session')).toEqual([['sess-claude-1']])
    expect(wrapper.emitted('answer-question')).toBeUndefined()
  })

  it('renders live Approve/Reject ToolGateway passthrough controls when confirmationId is present', async () => {
    const livePerm: PermissionApprovalInboxItem = {
      ...makePermission(),
      id: 'perm-live',
      payload: {
        ...makePermission().payload,
        confirmationId: 'confirm-gw-42'
      }
    }
    const wrapper = mount(HomeHumanInboxDrawer, {
      props: {
        visible: true,
        permissionApprovals: [livePerm],
        humanQuestions: [],
        budgetEscalations: []
      }
    })

    expect(wrapper.find('[data-testid="inbox-permission-approve-perm-live"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="inbox-permission-reject-perm-live"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="inbox-permission-review-perm-live"]').exists()).toBe(false)

    await wrapper.get('[data-testid="inbox-permission-approve-perm-live"]').trigger('click')
    await wrapper.get('[data-testid="inbox-permission-reject-perm-live"]').trigger('click')
    expect(wrapper.emitted('resolve-permission')).toEqual([
      [{ inboxItemId: 'perm-live', approved: true }],
      [{ inboxItemId: 'perm-live', approved: false }]
    ])
    expect(wrapper.emitted('answer-question')).toBeUndefined()
  })

  it('supports single-select and multi-select options with custom reply text and question withdrawal', async () => {
    const wrapper = mount(HomeHumanInboxDrawer, {
      props: {
        visible: true,
        permissionApprovals: [],
        humanQuestions: [makeSingleQuestion(), makeMultiQuestion()],
        budgetEscalations: []
      }
    })

    // Single select: clicking option 0 then option 1 keeps only option 1 selected
    await wrapper.get('[data-testid="inbox-question-option-q-single-0"]').trigger('click')
    await wrapper.get('[data-testid="inbox-question-option-q-single-1"]').trigger('click')
    const singleInput = wrapper.get('[data-testid="inbox-question-card-q-single"] input')
    await singleInput.setValue('Use bounded heap')
    await wrapper.get('[data-testid="inbox-question-submit-q-single"]').trigger('click')

    expect(wrapper.emitted('answer-question')?.[0]).toEqual([
      {
        inboxItemId: 'q-single',
        selectedOptions: ['LFU'],
        text: 'Use bounded heap'
      }
    ])

    // Multi select: selecting option 0 and option 2 preserves both
    await wrapper.get('[data-testid="inbox-question-option-q-multi-0"]').trigger('click')
    await wrapper.get('[data-testid="inbox-question-option-q-multi-2"]').trigger('click')
    await wrapper.get('[data-testid="inbox-question-submit-q-multi"]').trigger('click')

    expect(wrapper.emitted('answer-question')?.[1]).toEqual([
      {
        inboxItemId: 'q-multi',
        selectedOptions: ['macOS', 'Linux']
      }
    ])

    // Withdraw button emits withdraw-question
    await wrapper.get('[data-testid="inbox-question-withdraw-q-multi"]').trigger('click')
    expect(wrapper.emitted('withdraw-question')).toEqual([[{ inboxItemId: 'q-multi' }]])
  })

  it('emits extend-budget, cancel-task, and open-session for budget escalations', async () => {
    const wrapper = mount(HomeHumanInboxDrawer, {
      props: {
        visible: true,
        permissionApprovals: [],
        humanQuestions: [],
        budgetEscalations: [makeBudget()]
      }
    })

    await wrapper.get('[data-testid="inbox-budget-extend-budget-1"]').trigger('click')
    expect(wrapper.emitted('extend-budget')).toEqual([
      [
        {
          runGroupId: 'rg-9',
          inboxItemId: 'budget-1',
          additionalAutoTurns: 8
        }
      ]
    ])

    await wrapper.get('[data-testid="inbox-budget-cancel-budget-1"]').trigger('click')
    expect(wrapper.emitted('cancel-task')?.[0]?.[0]).toMatchObject({ taskId: 'task-4' })

    await wrapper.get('[data-testid="inbox-jump-session-budget-1"]').trigger('click')
    expect(wrapper.emitted('open-session')).toEqual([['sess-lead']])
  })

  it('renders loading skeleton and empty state appropriately', () => {
    const loadingWrapper = mount(HomeHumanInboxDrawer, {
      props: {
        visible: true,
        permissionApprovals: [],
        humanQuestions: [],
        budgetEscalations: [],
        loading: true,
        showSkeleton: true
      }
    })
    expect(loadingWrapper.find('[data-testid="inbox-loading-skeleton"]').exists()).toBe(true)

    const emptyWrapper = mount(HomeHumanInboxDrawer, {
      props: {
        visible: true,
        permissionApprovals: [],
        humanQuestions: [],
        budgetEscalations: [],
        loading: false,
        showSkeleton: false
      }
    })
    expect(emptyWrapper.find('[data-testid="inbox-empty-state"]').exists()).toBe(true)
  })

  it('retains question reply draft on submission failure, clears once resolved, and emits load-more when paginated', async () => {
    const q: HumanQuestionInboxItem = {
      ...makeSingleQuestion(),
      id: 'q-retry'
    }
    const wrapper = mount(HomeHumanInboxDrawer, {
      props: {
        visible: true,
        permissionApprovals: [],
        humanQuestions: [q],
        budgetEscalations: [],
        hasMore: true
      }
    })

    const input = wrapper.get('[data-testid="inbox-question-card-q-retry"] input')
    await input.setValue('Keep my detailed reply draft')
    await wrapper.get('[data-testid="inbox-question-submit-q-retry"]').trigger('click')
    // Item is still pending (e.g. submission failed) -> draft MUST remain intact!
    expect((input.element as HTMLInputElement).value).toBe('Keep my detailed reply draft')

    // Load more pagination button emits load-more.
    await wrapper.get('[data-testid="inbox-load-more-btn"]').trigger('click')
    expect(wrapper.emitted('load-more')).toHaveLength(1)

    // Simulate paginated Refresh: page 2 item `q-retry` is temporarily omitted while `hasMore: true`.
    // Its draft MUST NOT be erased as if it were removed!
    const qPage1: HumanQuestionInboxItem = {
      ...makeSingleQuestion(),
      id: 'q-page-1'
    }
    await wrapper.setProps({
      humanQuestions: [qPage1],
      hasMore: true
    })
    // Load page 2 again -> `q-retry` returns with its retained draft intact!
    await wrapper.setProps({
      humanQuestions: [qPage1, q],
      hasMore: false
    })
    expect(
      (wrapper.get('[data-testid="inbox-question-card-q-retry"] input').element as HTMLInputElement)
        .value
    ).toBe('Keep my detailed reply draft')

    // Interleaved refresh observes transient `answered` while `q-retry` is still submitting ->
    // draft MUST be deferred (not deleted) until submission settles, then kept if reopened!
    await wrapper.setProps({
      submittingIds: new Set(['q-retry']),
      humanQuestions: [qPage1, { ...q, status: 'answered', resolvedAt: 400 }]
    })
    await wrapper.setProps({
      submittingIds: new Set(),
      humanQuestions: [qPage1, q]
    })
    expect(
      (wrapper.get('[data-testid="inbox-question-card-q-retry"] input').element as HTMLInputElement)
        .value
    ).toBe('Keep my detailed reply draft')

    // Once item resolves, draft cleans up automatically.
    await wrapper.setProps({
      humanQuestions: [qPage1, { ...q, status: 'answered', resolvedAt: 500 }]
    })
    expect(wrapper.find('[data-testid="inbox-question-submit-q-retry"]').exists()).toBe(false)
  })
})
