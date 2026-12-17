// @vitest-environment jsdom
import type {
  OrchestrationInboxItem,
  OrchestrationSessionSummary,
  SessionOrchestrationSdk
} from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import { config, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { h } from 'vue'
import HomeOrchestrationController from './HomeOrchestrationController.vue'

enableAutoUnmount(afterEach)

const mocks = vi.hoisted(() => ({
  sendSession: vi.fn(async () => ({ sessionId: 's-1', accepted: true, mode: 'auto' as const })),
  answerInboxQuestion: vi.fn(async ({ inboxItemId }: { inboxItemId: string }) => ({
    item: {
      id: inboxItemId,
      sessionId: 's-1',
      taskId: 't-1',
      kind: 'human_question' as const,
      status: 'answered' as const,
      payload: { question: 'Ship?', target: 'human' as const, blocking: true },
      answer: { text: 'Yes', answeredBy: 'human' as const },
      createdAt: 1,
      resolvedAt: 2
    },
    resumedTaskId: 't-1'
  })),
  transportSend: vi.fn(async () => ({
    address: 't11',
    mode: 'herdr',
    kind: 'claude',
    cwd: '/tmp'
  })),
  sdk: null as SessionOrchestrationSdk | null
}))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    send: mocks.transportSend,
    on: () => () => {}
  })
}))

vi.mock('@talex-touch/utils/renderer', () => ({
  useSessionOrchestrationSdk: () => mocks.sdk!
}))

vi.mock('~/utils/renderer-log', () => ({
  createRendererLogger: () => ({ error: () => {}, warn: () => {}, info: () => {}, debug: () => {} })
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

vi.mock('vue-sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() }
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

beforeEach(() => {
  vi.clearAllMocks()
  const session: OrchestrationSessionSummary = {
    sessionId: 's-1',
    title: 'Claude Worker',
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
    state: 'waiting_human',
    activeTaskId: 't-1',
    activeRunId: 'r-1',
    pendingInboxCount: 1,
    createdAt: 1,
    updatedAt: 2
  }
  const question: OrchestrationInboxItem = {
    id: 'q-1',
    sessionId: 's-1',
    taskId: 't-1',
    kind: 'human_question',
    status: 'pending',
    payload: {
      question: 'Ship with feature flag?',
      options: ['Yes', 'No'],
      multiple: false,
      target: 'human',
      blocking: true
    },
    answer: null,
    createdAt: 1,
    resolvedAt: null
  }

  mocks.sdk = {
    getCapabilities: vi.fn(async () => ({
      protocolVersion: '1.0.0',
      guideResourceUri: 'tuff://orchestration/guide',
      guideSummary: 'Summary',
      enabled: true,
      environmentId: 'local',
      callerPermissionCeiling: 'workspace-write' as const,
      budgetPolicy: {
        maxHopDepth: 4,
        maxAutoTurnsWithoutHuman: 12,
        maxConcurrentChildren: 4,
        maxPingPongTurns: 3
      },
      executors: [],
      generatedAt: 1
    })),
    listSessions: vi.fn(async () => ({ sessions: [session], tasks: [] })),
    spawnSession: vi.fn(async () => {
      throw new Error('unused')
    }),
    sendSession: mocks.sendSession,
    cancelTask: vi.fn(async () => ({
      taskId: 't-1',
      cancelledTaskIds: ['t-1'],
      cancelledRunIds: []
    })),
    transferSession: vi.fn(async () => ({
      action: 'merge_back' as const,
      sourceSessionId: 's-1',
      targetSessionId: 'lead-1'
    })),
    listBoard: vi.fn(async () => ({ items: [] })),
    updateBoard: vi.fn(async () => ({ ok: true })),
    readArtifact: vi.fn(async () => {
      throw new Error('unused')
    }),
    getWorktreeDiff: vi.fn(async ({ sessionId }: { sessionId: string }) => ({
      sessionId,
      worktreeId: 'wt-1',
      branch: 'task/feat/demo',
      dirty: true,
      changedFiles: [{ path: 'src/demo.ts', status: 'M', untracked: false }],
      patch: '+export const ok = true\n',
      truncated: false,
      byteLength: 24
    })),
    listInbox: vi.fn(async () => ({ items: [question], pendingCount: 1 })),
    answerInboxQuestion: mocks.answerInboxQuestion,
    withdrawInboxQuestion: vi.fn(async () => {
      throw new Error('unused')
    }),
    extendBudget: vi.fn(async () => {
      throw new Error('unused')
    }),
    onSessionUpdated: () => () => {},
    onTaskUpdated: () => () => {},
    onInboxUpdated: () => () => {},
    onBoardUpdated: () => () => {}
  }
})

describe('HomeOrchestrationController', () => {
  it('wires Lead Status Strip, Session Rail, and Human Inbox Drawer end-to-end', async () => {
    const Dummy = { render: () => h('div') }
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/home', component: Dummy },
        { path: '/home/c/:id', component: Dummy },
        { path: '/home/herdr/:address', component: Dummy }
      ]
    })
    await router.push('/home')
    await router.isReady()

    const wrapper = mount(HomeOrchestrationController, {
      props: {
        projectId: 'proj-1',
        conversationId: 'lead-1',
        executorLabel: 'Tuff Pi'
      },
      global: { plugins: [router] }
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="home-lead-status-strip"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="orchestration-inbox-badge"]').text()).toContain('1')

    // Toggle Session Rail open and steer the worker session (must send mode: 'auto'
    // so non-steering executors like cli-claude-stream queue cleanly instead of rejecting)
    await wrapper.get('[data-testid="orchestration-rail-toggle"]').trigger('click')
    await wrapper.get('[data-testid="rail-steer-toggle-s-1"]').trigger('click')
    await wrapper.get('[data-testid="rail-steer-form-s-1"] input').setValue('Check edge cases')
    await wrapper.get('[data-testid="rail-steer-form-s-1"]').trigger('submit')
    await flushPromises()
    expect(mocks.sendSession).toHaveBeenCalledWith({
      sessionId: 's-1',
      message: 'Check edge cases',
      mode: 'auto'
    })

    // Open Human Inbox drawer and answer the blocking question
    await wrapper.get('[data-testid="orchestration-inbox-toggle"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="inbox-question-option-q-1-0"]').trigger('click')
    await wrapper.get('[data-testid="inbox-question-submit-q-1"]').trigger('click')
    await flushPromises()
    expect(mocks.answerInboxQuestion).toHaveBeenCalledWith({
      inboxItemId: 'q-1',
      selectedOptions: ['Yes']
    })
  })

  it('renders inline HomeDelegationCard for parent thread, opens Worktree Diff drawer, and classifies HTTP-MCP external CLI as Lead Orchestrator', async () => {
    mocks.sdk!.getCapabilities = vi.fn(async () => ({
      protocolVersion: '1.0.0',
      guideResourceUri: 'tuff://orchestration/guide',
      guideSummary: 'Summary',
      enabled: true,
      environmentId: 'local',
      callerPermissionCeiling: 'workspace-write' as const,
      budgetPolicy: {
        maxHopDepth: 4,
        maxAutoTurnsWithoutHuman: 12,
        maxConcurrentChildren: 4,
        maxPingPongTurns: 3
      },
      executors: [
        {
          profileId: 'profile:cli:claude',
          label: 'Claude Code',
          executorKind: 'claude',
          runtimeProvider: 'cli-claude-stream' as const,
          available: true,
          readinessStage: 'http_mcp_ready' as const,
          supportsHttpMcp: true,
          models: [],
          supportsWorktree: true,
          supportsSteer: false,
          environmentId: 'local'
        }
      ],
      generatedAt: 1
    }))

    const Dummy = { render: () => h('div') }
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/home', component: Dummy },
        { path: '/home/c/:id', component: Dummy }
      ]
    })
    await router.push('/home/c/lead-1')
    await router.isReady()

    const wrapper = mount(HomeOrchestrationController, {
      props: {
        projectId: 'proj-1',
        conversationId: 'lead-1',
        workspaceMode: 'agent',
        activeProfileId: 'profile:cli:claude',
        isDirectExecutor: true,
        executorLabel: 'Claude Code'
      },
      global: { plugins: [router] }
    })
    await flushPromises()

    // HTTP-MCP-ready external CLI is honestly classified as Lead Orchestrator, not Direct-only.
    expect(wrapper.get('[data-testid="lead-mode-indicator"]').text()).toBe(
      'home.orchestration.lead.modeOrchestrator'
    )

    // Inline delegation card is visible right inside the parent conversation without opening the rail.
    expect(wrapper.find('[data-testid="home-delegation-card"]').exists()).toBe(true)
    await wrapper.get('[data-testid="delegation-diff-s-1"]').trigger('click')
    await flushPromises()
    expect(mocks.sdk!.getWorktreeDiff).toHaveBeenCalledWith({ sessionId: 's-1' })
    expect(wrapper.get('[data-testid="worktree-diff-patch"]').text()).toContain(
      'export const ok = true'
    )
  })
})
