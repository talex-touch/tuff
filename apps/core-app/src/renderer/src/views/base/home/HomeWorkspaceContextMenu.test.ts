// @vitest-environment jsdom

import type { WorkspaceContextSnapshot } from '@talex-touch/utils/transport/sdk/domains/workspace-git'
import { StorageList } from '@talex-touch/utils'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

enableAutoUnmount(afterEach)

const mocks = vi.hoisted(() => ({
  workspaceContext: vi.fn(),
  openInEditor: vi.fn(),
  initGit: vi.fn(),
  showInFolder: vi.fn(),
  openExternal: vi.fn(),
  storageGet: vi.fn(),
  storageSave: vi.fn(),
  runTerminalCommand: vi.fn(() => true),
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

vi.mock('vue-sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    info: vi.fn()
  }
}))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({ send: vi.fn() })
}))

vi.mock('@talex-touch/utils/transport/sdk/domains/workspace-git', () => ({
  createWorkspaceGitSdk: () => ({
    workspaceContext: mocks.workspaceContext,
    openInEditor: mocks.openInEditor,
    init: mocks.initGit
  })
}))

vi.mock('@talex-touch/utils/renderer', () => ({
  useAppSdk: () => ({
    showInFolder: mocks.showInFolder,
    openExternal: mocks.openExternal
  }),
  useStorageSdk: () => ({
    app: {
      get: mocks.storageGet,
      save: mocks.storageSave
    }
  })
}))

vi.mock('~/modules/layout/useShellTerminal', () => ({
  useShellTerminal: () => ({
    runCommand: mocks.runTerminalCommand
  })
}))

vi.mock('@talex-touch/tuffex/dropdown-menu', () => ({
  TxDropdownMenu: {
    name: 'TxDropdownMenu',
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template: `
      <div class="tx-dropdown-stub" :data-open="String(Boolean(modelValue))">
        <div class="tx-dropdown-trigger" @click="$emit('update:modelValue', !modelValue)">
          <slot name="trigger" />
        </div>
        <div v-if="modelValue" class="tx-dropdown-panel">
          <slot />
        </div>
      </div>
    `
  }
}))

vi.mock('@talex-touch/tuffex/skeleton', () => ({
  TxSkeleton: {
    name: 'TxSkeleton',
    props: ['variant', 'width', 'height', 'radius'],
    template: '<div class="tx-skeleton-stub" data-testid="tx-skeleton-stub" />'
  }
}))

import HomeWorkspaceContextMenu from './HomeWorkspaceContextMenu.vue'

function makeSnapshot(overrides: Partial<WorkspaceContextSnapshot> = {}): WorkspaceContextSnapshot {
  return {
    ok: true,
    hostLabel: 'MacBook Pro',
    cwd: '/workspace/talex-touch',
    editors: [
      { id: 'vscode', label: 'VS Code', installed: false },
      { id: 'zed', label: 'Zed', installed: true },
      { id: 'cursor', label: 'Cursor', installed: true }
    ],
    scripts: [
      { name: 'core:dev', command: 'pnpm core:dev', source: 'package.json' },
      { name: 'check', command: 'pnpm check', source: 'package.json' }
    ],
    git: {
      available: true,
      isRepo: true,
      repoRoot: '/workspace/talex-touch',
      branch: 'task/feat/home-header-dual-icon-redesign',
      detached: false,
      headShortOid: 'a1b2c3d',
      ahead: 2,
      behind: 1,
      dirtyCount: 3,
      isWorktree: true,
      repoWebUrl: 'https://github.com/talex-touch/tuff',
      recentCommits: [
        {
          hash: '1111111111111',
          shortHash: '1111111',
          subject: 'feat(home): top-bar dual icon redesign',
          relativeDate: '2 hours ago',
          refs: ['HEAD -> task/feat/home-header-dual-icon-redesign'],
          prNumber: 2489
        },
        {
          hash: '2222222222222',
          shortHash: '2222222',
          subject: 'fix(cli): session handoff metadata',
          relativeDate: '5 hours ago',
          refs: ['tag: v2.4.17-beta.6'],
          prNumber: 2484
        },
        {
          hash: '3333333333333',
          shortHash: '3333333',
          subject: 'refactor: share turn metrics labels',
          relativeDate: '1 day ago',
          refs: []
        }
      ]
    },
    ...overrides
  }
}

describe('HomeWorkspaceContextMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mocks.workspaceContext.mockResolvedValue(makeSnapshot())
    mocks.openInEditor.mockResolvedValue({ ok: true, editorId: 'zed' })
    mocks.initGit.mockResolvedValue({ ok: true })
    mocks.showInFolder.mockResolvedValue(undefined)
    mocks.openExternal.mockResolvedValue(undefined)
    mocks.storageGet.mockResolvedValue({})
    mocks.storageSave.mockResolvedValue({ success: true, version: 1 })
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('fetches workspace context lazily on open, renders TxSkeleton while loading, and opens folder in file manager', async () => {
    let resolveFetch!: (value: WorkspaceContextSnapshot) => void
    mocks.workspaceContext.mockImplementationOnce(
      () =>
        new Promise<WorkspaceContextSnapshot>((resolve) => {
          resolveFetch = resolve
        })
    )

    const wrapper = mount(HomeWorkspaceContextMenu, {
      props: {
        cwd: '/workspace/talex-touch',
        conversationId: 'conv-1',
        projectName: 'talex-touch',
        contextOccupancyTokens: 345_000,
        contextWindowTokens: 1_000_000,
        runtimeLabel: 'Claude Code',
        modelLabel: 'claude-opus-4-6'
      }
    })

    // Lazy: never calls IPC while closed.
    expect(mocks.workspaceContext).not.toHaveBeenCalled()

    await wrapper.get('[data-testid="workspace-context-trigger"]').trigger('click')
    await nextTick()

    expect(mocks.workspaceContext).toHaveBeenCalledWith({
      cwd: '/workspace/talex-touch',
      conversationId: 'conv-1'
    })
    expect(wrapper.find('[data-testid="workspace-context-skeleton"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="tx-skeleton-stub"]').length).toBeGreaterThan(0)
    // Context meter renders immediately without waiting on git snapshot.
    expect(wrapper.get('[data-testid="workspace-context-meter-value"]').text()).toBe('345k / 1m')

    resolveFetch(makeSnapshot())
    await flushPromises()

    expect(wrapper.find('[data-testid="workspace-context-skeleton"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="workspace-context-host-row"]').text()).toContain(
      'MacBook Pro'
    )
    expect(wrapper.get('[data-testid="workspace-context-host-row"]').text()).toContain(
      'talex-touch'
    )

    await wrapper.get('[data-testid="workspace-context-show-folder"]').trigger('click')
    expect(mocks.showInFolder).toHaveBeenCalledWith('/workspace/talex-touch')
  })

  it('sorts installed editors first, opens in preferred editor, and persists selection to localStorage', async () => {
    const wrapper = mount(HomeWorkspaceContextMenu, {
      props: { cwd: '/workspace/talex-touch', conversationId: 'conv-2' }
    })

    await wrapper.get('[data-testid="workspace-context-trigger"]').trigger('click')
    await flushPromises()

    // First installed editor is Zed (even though VS Code came first as uninstalled).
    expect(wrapper.get('[data-testid="workspace-context-open-editor"]').text()).toContain('Zed')
    await wrapper.get('[data-testid="workspace-context-open-editor"]').trigger('click')
    expect(mocks.openInEditor).toHaveBeenCalledWith({
      cwd: '/workspace/talex-touch',
      conversationId: 'conv-2',
      editorId: 'zed'
    })

    await wrapper.get('[data-testid="workspace-context-editor-picker-toggle"]').trigger('click')
    const options = wrapper.findAll('[role="option"]')
    expect(options.map((node) => node.attributes('data-testid'))).toEqual([
      'workspace-context-editor-option-zed',
      'workspace-context-editor-option-cursor',
      'workspace-context-editor-option-vscode'
    ])

    await wrapper.get('[data-testid="workspace-context-editor-option-cursor"]').trigger('click')
    expect(localStorage.getItem('tuff.home.preferredEditor.v1')).toBe('cursor')
    expect(wrapper.get('[data-testid="workspace-context-open-editor"]').text()).toContain('Cursor')

    await wrapper.get('[data-testid="workspace-context-open-editor"]').trigger('click')
    expect(mocks.openInEditor).toHaveBeenLastCalledWith({
      cwd: '/workspace/talex-touch',
      conversationId: 'conv-2',
      editorId: 'cursor'
    })
  })

  it('runs detected scripts and persists/removes custom project scripts via SQLite-backed storage SDK', async () => {
    mocks.storageGet.mockResolvedValueOnce({
      '/workspace/talex-touch': [
        { id: 'persisted-1', name: 'typecheck', command: 'pnpm typecheck' }
      ]
    })

    const wrapper = mount(HomeWorkspaceContextMenu, {
      props: { cwd: '/workspace/talex-touch' }
    })

    await wrapper.get('[data-testid="workspace-context-trigger"]').trigger('click')
    await flushPromises()

    expect(mocks.storageGet).toHaveBeenCalledWith(StorageList.WORKSPACE_PROJECT_SCRIPTS)
    expect(wrapper.get('[data-testid="workspace-context-scripts-count"]').text()).toContain(
      '"count":3'
    )

    await wrapper.get('[data-testid="workspace-context-scripts-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="workspace-context-scripts-panel"]').exists()).toBe(true)

    const runButtons = wrapper.findAll('[data-testid="workspace-context-script-run"]')
    expect(runButtons).toHaveLength(3)
    await runButtons[0]!.trigger('click')
    expect(mocks.runTerminalCommand).toHaveBeenCalledWith('pnpm core:dev', {
      cwd: '/workspace/talex-touch'
    })

    // Add a custom script inline.
    await wrapper.get('[data-testid="workspace-context-script-name-input"]').setValue('unit')
    await wrapper
      .get('[data-testid="workspace-context-script-command-input"]')
      .setValue('pnpm vitest run')
    await wrapper.get('[data-testid="workspace-context-script-form"]').trigger('submit')
    await flushPromises()

    expect(wrapper.get('[data-testid="workspace-context-scripts-count"]').text()).toContain(
      '"count":4'
    )
    expect(localStorage.getItem('tuff.home.projectScripts.v1')).toBeNull()
    expect(mocks.storageSave).toHaveBeenCalledWith(
      expect.objectContaining({
        key: StorageList.WORKSPACE_PROJECT_SCRIPTS,
        force: true,
        persist: true,
        value: expect.objectContaining({
          '/workspace/talex-touch': expect.arrayContaining([
            expect.objectContaining({ name: 'typecheck', command: 'pnpm typecheck' }),
            expect.objectContaining({ name: 'unit', command: 'pnpm vitest run' })
          ])
        })
      })
    )

    // Remove the persisted custom script.
    const removeButtons = wrapper.findAll('[data-testid="workspace-context-script-remove"]')
    expect(removeButtons).toHaveLength(2)
    await removeButtons[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="workspace-context-scripts-count"]').text()).toContain(
      '"count":3'
    )
    expect(mocks.storageSave).toHaveBeenLastCalledWith(
      expect.objectContaining({
        key: StorageList.WORKSPACE_PROJECT_SCRIPTS,
        value: {
          '/workspace/talex-touch': [
            { id: 'persisted-1', name: 'typecheck', command: 'pnpm typecheck' }
          ]
        }
      })
    )
  })

  it('displays Git branch, worktree badge, clickable PR link, and expandable recent commits', async () => {
    const wrapper = mount(HomeWorkspaceContextMenu, {
      props: { cwd: '/workspace/talex-touch' }
    })

    await wrapper.get('[data-testid="workspace-context-trigger"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="workspace-context-git-branch"]').text()).toContain(
      'task/feat/home-header-dual-icon-redesign'
    )
    expect(wrapper.find('[data-testid="workspace-context-worktree-badge"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="workspace-context-dirty-count"]').text()).toBe('•3')
    expect(wrapper.get('[data-testid="workspace-context-ahead-count"]').text()).toBe('↑2')
    expect(wrapper.get('[data-testid="workspace-context-behind-count"]').text()).toBe('↓1')

    await wrapper.get('[data-testid="workspace-context-pr-link"]').trigger('click')
    expect(mocks.openExternal).toHaveBeenCalledWith('https://github.com/talex-touch/tuff/pull/2489')

    expect(wrapper.find('[data-testid="workspace-context-extra-commits"]').exists()).toBe(false)
    await wrapper.get('[data-testid="workspace-context-more-commits-toggle"]').trigger('click')
    expect(wrapper.findAll('[data-testid="workspace-context-extra-commit-item"]')).toHaveLength(2)
  })

  it('renders non-Git fallback and initializes Git with auto-refresh', async () => {
    mocks.workspaceContext
      .mockResolvedValueOnce(
        makeSnapshot({
          git: {
            available: true,
            isRepo: false,
            branch: '',
            detached: false,
            ahead: 0,
            behind: 0,
            dirtyCount: 0,
            isWorktree: false,
            recentCommits: []
          }
        })
      )
      .mockResolvedValueOnce(makeSnapshot())

    const wrapper = mount(HomeWorkspaceContextMenu, {
      props: { cwd: '/workspace/plain-folder', conversationId: 'conv-3' }
    })

    await wrapper.get('[data-testid="workspace-context-trigger"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="workspace-context-nongit"]').exists()).toBe(true)
    await wrapper.get('[data-testid="workspace-context-init-git"]').trigger('click')
    await flushPromises()

    expect(mocks.initGit).toHaveBeenCalledWith({
      cwd: '/workspace/talex-touch',
      conversationId: 'conv-3'
    })
    expect(mocks.workspaceContext).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="workspace-context-git-branch"]').exists()).toBe(true)
  })

  it('refreshes when cwd changes while open, applies context meter warning/danger tints, and returns focus on Escape', async () => {
    const wrapper = mount(HomeWorkspaceContextMenu, {
      attachTo: document.body,
      props: {
        cwd: '/workspace/one',
        contextOccupancyTokens: 800_000,
        contextWindowTokens: 1_000_000
      }
    })

    const trigger = wrapper.get('[data-testid="workspace-context-trigger"]')
    await trigger.trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="workspace-context-meter-fill"]').classes()).toContain(
      'is-warning'
    )

    await wrapper.setProps({
      cwd: '/workspace/two',
      contextOccupancyTokens: 940_000,
      contextWindowTokens: 1_000_000
    })
    await flushPromises()

    expect(mocks.workspaceContext).toHaveBeenCalledWith({ cwd: '/workspace/two' })
    expect(wrapper.get('[data-testid="workspace-context-meter-fill"]').classes()).toContain(
      'is-danger'
    )

    await wrapper.get('[data-testid="workspace-context-popover"]').trigger('keydown', {
      key: 'Escape'
    })
    await nextTick()

    expect(wrapper.find('[data-testid="workspace-context-popover"]').exists()).toBe(false)
    expect(document.activeElement).toBe(trigger.element)
  })

  it('shows no-folder hint when no cwd is bound', async () => {
    mocks.workspaceContext.mockResolvedValueOnce(
      makeSnapshot({
        cwd: undefined,
        git: {
          available: true,
          isRepo: false,
          branch: '',
          detached: false,
          ahead: 0,
          behind: 0,
          dirtyCount: 0,
          isWorktree: false,
          recentCommits: []
        }
      })
    )

    const wrapper = mount(HomeWorkspaceContextMenu, {
      props: { cwd: undefined }
    })

    await wrapper.get('[data-testid="workspace-context-trigger"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="workspace-context-no-folder"]').exists()).toBe(true)
    expect(
      (wrapper.get('[data-testid="workspace-context-show-folder"]').element as HTMLButtonElement)
        .disabled
    ).toBe(true)
    expect(
      (wrapper.get('[data-testid="workspace-context-open-editor"]').element as HTMLButtonElement)
        .disabled
    ).toBe(true)
    expect(
      (wrapper.get('[data-testid="workspace-context-scripts-toggle"]').element as HTMLButtonElement)
        .disabled
    ).toBe(true)
    expect(wrapper.find('[data-testid="workspace-context-scripts-panel"]').exists()).toBe(false)
  })

  it('invalidates pending workspaceContext requests when target changes while closed', async () => {
    let resolveFirst!: (value: WorkspaceContextSnapshot) => void
    mocks.workspaceContext.mockImplementationOnce(
      () =>
        new Promise<WorkspaceContextSnapshot>((resolve) => {
          resolveFirst = resolve
        })
    )

    const wrapper = mount(HomeWorkspaceContextMenu, {
      props: { cwd: '/workspace/alpha', conversationId: 'conv-a', projectName: 'Alpha' }
    })

    // Open menu (starts request for Alpha), then close it before Alpha resolves.
    await wrapper.get('[data-testid="workspace-context-trigger"]').trigger('click')
    await nextTick()
    expect(mocks.workspaceContext).toHaveBeenCalledTimes(1)
    await wrapper.get('[data-testid="workspace-context-trigger"]').trigger('click')
    await nextTick()

    // Switch to workspace Beta while closed, then resolve stale Alpha response.
    await wrapper.setProps({
      cwd: '/workspace/beta',
      conversationId: 'conv-b',
      projectName: 'Beta'
    })
    await nextTick()

    resolveFirst(makeSnapshot({ cwd: '/workspace/alpha', hostLabel: 'OldHost' }))
    await flushPromises()

    // Reopen on Beta with a failed refresh — must NOT fall back to Alpha's path.
    mocks.workspaceContext.mockRejectedValueOnce(new Error('beta failed'))
    await wrapper.get('[data-testid="workspace-context-trigger"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="workspace-context-error"]').exists()).toBe(true)
    await wrapper.get('[data-testid="workspace-context-show-folder"]').trigger('click')
    expect(mocks.showInFolder).toHaveBeenCalledWith('/workspace/beta')
  })

  it('shows unavailable Git error instead of Initialize Git when Git is not installed', async () => {
    mocks.workspaceContext.mockResolvedValueOnce(
      makeSnapshot({
        git: {
          available: false,
          isRepo: false,
          branch: '',
          detached: false,
          ahead: 0,
          behind: 0,
          dirtyCount: 0,
          isWorktree: false,
          recentCommits: [],
          error: 'Git executable not found'
        }
      })
    )

    const wrapper = mount(HomeWorkspaceContextMenu, {
      props: { cwd: '/workspace/no-git-bin' }
    })

    await wrapper.get('[data-testid="workspace-context-trigger"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="workspace-context-git-unavailable"]').text()).toContain(
      'Git executable not found'
    )
    expect(wrapper.find('[data-testid="workspace-context-init-git"]').exists()).toBe(false)
  })

  it('disables local-only probes and actions for remote workspaces while preserving remote host and context meter', async () => {
    const wrapper = mount(HomeWorkspaceContextMenu, {
      props: {
        cwd: '/srv/remote/project',
        isRemote: true,
        remoteHostLabel: 'gpu-box-01',
        projectName: 'remote-app',
        contextOccupancyTokens: 200_000,
        contextWindowTokens: 1_000_000
      }
    })

    await wrapper.get('[data-testid="workspace-context-trigger"]').trigger('click')
    await flushPromises()

    expect(mocks.workspaceContext).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="workspace-context-host-row"]').text()).toContain('gpu-box-01')
    expect(wrapper.find('[data-testid="workspace-context-show-folder"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="workspace-context-editor-row"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="workspace-context-scripts-toggle"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="workspace-context-remote"]').text()).toContain(
      '/srv/remote/project'
    )
    expect(wrapper.get('[data-testid="workspace-context-meter-value"]').text()).toBe('200k / 1m')
  })
})
