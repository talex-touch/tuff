// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { useShellRightSidebar } from '~/modules/layout/useShellRightSidebar'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

vi.mock('@talex-touch/utils/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@talex-touch/utils/env')>()
  return {
    ...actual,
    isElectronRenderer: () => false
  }
})

vi.mock('@talex-touch/tuffex/popover', () => ({
  TxPopover: {
    template: '<div><slot name="reference" /><slot /></div>'
  }
}))

vi.mock('@talex-touch/tuffex/dropdown-menu', () => ({
  TxDropdownMenu: {
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template:
      '<div data-testid="side-panel-add-dropdown" :data-open="String(modelValue)"><div @click="$emit(\'update:modelValue\', !modelValue)"><slot name="trigger" /></div><div v-if="modelValue" data-testid="side-panel-add-dropdown-menu"><slot /></div></div>'
  },
  TxDropdownItem: {
    emits: ['select'],
    template:
      '<button type="button" @click="$emit(\'select\')"><slot /><slot name="right" /></button>'
  }
}))

vi.mock('~/modules/conversation/useConversationReview', () => ({
  useConversationReview: () => ({
    records: { value: [] },
    loading: { value: false },
    loadError: { value: null },
    detail: { value: null },
    detailLoading: { value: false },
    rollingBack: { value: false },
    lastRollback: { value: null },
    open: vi.fn(),
    close: vi.fn(),
    rollback: vi.fn(),
    reload: vi.fn()
  })
}))

vi.mock('~/components/preview/WorkspaceFileViewer.vue', () => ({
  default: { template: '<div data-testid="file-viewer" />' }
}))
vi.mock('~/components/preview/WorkspaceFileTree.vue', () => ({
  default: { template: '<div data-testid="workspace-file-tree" />' }
}))
vi.mock('./preview/HomeSideLauncher.vue', () => ({
  default: { template: '<div data-testid="side-launcher" />' }
}))
vi.mock('./preview/HomeSideBrowserPane.vue', () => ({
  default: {
    name: 'HomeSideBrowserPaneStub',
    emits: ['capture-page'],
    template: '<div data-testid="side-browser" />'
  }
}))
vi.mock('./preview/HomeSideCanvasPane.vue', () => ({
  default: {
    name: 'HomeSideCanvasPaneStub',
    props: ['agentBusy'],
    emits: ['ai-action', 'deferred-notes-ready'],
    template: '<div data-testid="side-canvas" :data-agent-busy="String(Boolean(agentBusy))" />'
  }
}))
vi.mock('./preview/HomeSideGitPane.vue', () => ({
  default: {
    name: 'HomeSideGitPaneStub',
    emits: ['send-review-comments'],
    template: '<div data-testid="side-git" />'
  }
}))
vi.mock('./preview/HomePreviewReview.vue', () => ({
  default: {
    name: 'HomePreviewReviewStub',
    emits: ['send-review-comments'],
    template: '<div data-testid="preview-review" />'
  }
}))
vi.mock('./preview/HomeSidePluginsPane.vue', () => ({
  default: { template: '<div data-testid="side-plugins" />' }
}))
vi.mock('./preview/HomeSideTerminalPane.vue', () => ({
  default: { template: '<div data-testid="side-terminal" />' }
}))

import HomeSidePanel from './HomeSidePanel.vue'
import HomeSidePanelSlot from './HomeSidePanelSlot.vue'

function basePanelProps() {
  return {
    messages: [],
    conversationId: 'conv-1',
    activityTurns: [],
    gateway: [],
    loading: false,
    tabs: [
      { id: 't-1', kind: 'terminal' as const, title: '终端' },
      { id: 't-2', kind: 'review' as const, title: 'Review' },
      { id: 't-3', kind: 'sources' as const, title: 'Sources' }
    ],
    activeTabId: 't-1'
  }
}

describe('HomeSidePanelSlot shell dock & tab strip scrolling', () => {
  let hostEl: HTMLDivElement

  beforeEach(() => {
    hostEl = document.createElement('div')
    hostEl.className = 'AppShell-RightSidebar'
    document.body.appendChild(hostEl)
    const shell = useShellRightSidebar()
    shell.resetDockState()
    shell.registerHost(null)
  })

  afterEach(() => {
    const shell = useShellRightSidebar()
    shell.resetDockState()
    shell.registerHost(null)
    hostEl.remove()
  })

  it('teleports into the AppShell right-sidebar host and preserves mounted content when inactive', async () => {
    const shell = useShellRightSidebar()
    shell.registerHost(hostEl)

    const wrapper = mount(HomeSidePanelSlot, {
      props: {
        ...basePanelProps(),
        open: true,
        resizing: false,
        width: 520,
        dockToShell: true,
        active: true
      }
    })
    await nextTick()

    const slotEl = hostEl.querySelector<HTMLElement>('.HomePage-PanelSlot')
    expect(slotEl).not.toBeNull()
    expect(slotEl!.classList.contains('is-shell-docked')).toBe(true)
    expect(slotEl!.style.getPropertyValue('--home-panel-width')).toBe('520px')
    expect(shell.dockOpen.value).toBe(true)
    expect(shell.dockResizing.value).toBe(false)

    // Resizing reflects onto AppShell so drag-region guards activate across the whole window.
    await wrapper.setProps({ resizing: true })
    expect(shell.dockResizing.value).toBe(true)

    // Route deactivation hides the docked panel via v-show without unmounting the live terminal.
    await wrapper.setProps({ active: false, resizing: false })
    expect(shell.dockOpen.value).toBe(false)
    expect(hostEl.querySelector('[data-testid="side-terminal"]')).not.toBeNull()
    expect(slotEl!.style.display).toBe('none')

    // Closing the panel also hides via v-show so running terminal tabs stay alive across close/reopen.
    await wrapper.setProps({ active: true, open: false })
    expect(shell.dockOpen.value).toBe(false)
    expect(hostEl.querySelector('[data-testid="side-terminal"]')).not.toBeNull()
    expect(slotEl!.style.display).toBe('none')

    await wrapper.setProps({ open: true })
    expect(shell.dockOpen.value).toBe(true)
    expect(slotEl!.style.display).toBe('')

    wrapper.unmount()
    expect(shell.dockOpen.value).toBe(false)
  })

  it('defers mounting panel panes until first opened', async () => {
    const shell = useShellRightSidebar()
    shell.registerHost(hostEl)

    const wrapper = mount(HomeSidePanelSlot, {
      props: {
        ...basePanelProps(),
        open: false,
        resizing: false,
        dockToShell: true,
        active: true
      }
    })
    await nextTick()
    expect(hostEl.querySelector('[data-testid="side-terminal"]')).toBeNull()

    await wrapper.setProps({ open: true })
    await nextTick()
    expect(hostEl.querySelector('[data-testid="side-terminal"]')).not.toBeNull()

    wrapper.unmount()
  })

  it('renders inline when no shell dock host is registered', async () => {
    const wrapper = mount(HomeSidePanelSlot, {
      props: {
        ...basePanelProps(),
        open: true,
        resizing: false,
        dockToShell: true,
        active: true
      }
    })
    await nextTick()

    expect(hostEl.querySelector('.HomePage-PanelSlot')).toBeNull()
    expect(wrapper.find('.HomePage-PanelSlot').exists()).toBe(true)
    expect(wrapper.find('.HomePage-PanelSlot').classes()).not.toContain('is-shell-docked')

    wrapper.unmount()
  })

  it('scrolls the right sidebar tab strip horizontally on wheel and updates overflow edge masks', async () => {
    const wrapper = mount(HomeSidePanel, {
      props: {
        ...basePanelProps(),
        dockedToShell: true
      }
    })
    await nextTick()

    const stripWrapper = wrapper.find('.HomeSidePanel-TabStrip')
    const stripEl = stripWrapper.element as HTMLElement
    Object.defineProperty(stripEl, 'scrollWidth', { value: 640, configurable: true })
    Object.defineProperty(stripEl, 'clientWidth', { value: 240, configurable: true })
    stripEl.scrollLeft = 0

    await stripWrapper.trigger('scroll')
    expect(stripWrapper.classes()).not.toContain('can-scroll-left')
    expect(stripWrapper.classes()).toContain('can-scroll-right')

    // Vertical wheel translates to horizontal scrollLeft.
    await stripWrapper.trigger('wheel', { deltaY: 60, deltaX: 0 })
    expect(stripEl.scrollLeft).toBe(60)
    expect(stripWrapper.classes()).toContain('can-scroll-left')
    expect(stripWrapper.classes()).toContain('can-scroll-right')

    // Pure horizontal trackpad gesture is not hijacked so native inertial scroll works.
    const horizontalEvent = new WheelEvent('wheel', {
      deltaX: 30,
      deltaY: 0,
      cancelable: true
    })
    stripEl.dispatchEvent(horizontalEvent)
    expect(horizontalEvent.defaultPrevented).toBe(false)

    // Controls reserve Windows/Linux window button inset when docked to shell top-right.
    expect(wrapper.find('.HomeSidePanel-Controls').classes()).toContain(
      'shell-chrome-safe-inline-end'
    )

    // Clicking the + dropdown chevron opens quick tab options and emits open-tool.
    await wrapper.find('[data-testid="side-panel-add-menu-trigger"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="side-panel-add-dropdown-menu"]').exists()).toBe(true)
    await wrapper.find('[data-testid="side-panel-add-menu-git"]').trigger('click')
    expect(wrapper.emitted('open-tool')).toEqual([['git']])

    // When a Space has no Git repository (`gitAvailable: false`), Git actions are hidden.
    await wrapper.setProps({ gitAvailable: false })
    await wrapper.find('[data-testid="side-panel-add-menu-trigger"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="side-panel-add-menu-git"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="side-panel-more-menu-git"]').exists()).toBe(false)

    // File tree is a first-class sidebar tab kind (in + menu), with no extra standalone header icon.
    expect(wrapper.find('[data-testid="side-panel-file-tree-toggle"]').exists()).toBe(false)
    await wrapper.find('[data-testid="side-panel-add-menu-files"]').trigger('click')
    expect(wrapper.emitted('open-tool')).toEqual([['git'], ['files']])

    wrapper.unmount()
  })

  it('forwards agentBusy, deferred-notes-ready, capture-page, and send-review-comments through HomeSidePanelSlot', async () => {
    const wrapper = mount(HomeSidePanelSlot, {
      props: {
        ...basePanelProps(),
        open: true,
        resizing: false,
        dockToShell: false,
        active: true,
        aiStreaming: true,
        tabs: [
          { id: 't-canvas', kind: 'canvas' as const, title: 'Canvas' },
          { id: 't-web', kind: 'web' as const, title: 'Web', url: 'https://example.com' },
          { id: 't-git', kind: 'git' as const, title: 'Git' },
          { id: 't-review', kind: 'review' as const, title: 'Review' }
        ],
        activeTabId: 't-canvas'
      }
    })
    await nextTick()

    // 1. Canvas receives :agent-busy="aiStreaming" and forwards deferred-notes-ready
    const canvasPane = wrapper.findComponent({ name: 'HomeSideCanvasPaneStub' })
    expect(canvasPane.exists()).toBe(true)
    expect(canvasPane.props('agentBusy')).toBe(true)

    const readyPayload = {
      prompt: 'Queued note prompt',
      noteIds: ['n-1'],
      notes: [],
      consume: vi.fn()
    }
    canvasPane.vm.$emit('deferred-notes-ready', readyPayload)
    await nextTick()
    expect(wrapper.emitted('deferred-notes-ready')).toEqual([[readyPayload]])

    // 2. Browser pane forwards capture-page cleanly
    const browserPane = wrapper.findComponent({ name: 'HomeSideBrowserPaneStub' })
    const capturePayload = {
      url: 'https://example.com/docs',
      title: 'Docs',
      favicon: null,
      truncated: false,
      byteLength: 42,
      metadataOnly: false,
      loading: false,
      formattedContext: 'Page: [Docs](https://example.com/docs)',
      capturedAt: 1700000000000
    }
    browserPane.vm.$emit('capture-page', capturePayload)
    await nextTick()
    expect(wrapper.emitted('capture-page')).toEqual([[capturePayload]])

    // 3. Git pane forwards send-review-comments into WorkspaceFileAiActionPayload (preserving settle)
    const gitSettle = vi.fn()
    const gitPane = wrapper.findComponent({ name: 'HomeSideGitPaneStub' })
    gitPane.vm.$emit('send-review-comments', {
      prompt: 'Fix line 10',
      comments: [
        {
          id: 'c-1',
          filePath: 'src/app.ts',
          side: 'new',
          startLine: 10,
          endLine: 12,
          snippet: 'const x = 1',
          body: 'Use const',
          createdAt: 1
        }
      ],
      filePath: 'src/app.ts',
      displayPath: 'src/app.ts',
      settle: gitSettle
    })
    await nextTick()

    // 4. Review pane forwards send-review-comments identically
    await wrapper.setProps({ activeTabId: 't-review' })
    await nextTick()
    const reviewSettle = vi.fn()
    const reviewPane = wrapper.findComponent({ name: 'HomePreviewReviewStub' })
    reviewPane.vm.$emit('send-review-comments', {
      prompt: 'Revert helper',
      comments: [
        {
          id: 'c-2',
          filePath: 'src/util.ts',
          side: 'old',
          startLine: 3,
          endLine: 3,
          snippet: 'return null',
          body: 'Keep previous check',
          createdAt: 2
        }
      ],
      filePath: 'src/util.ts',
      displayPath: 'src/util.ts',
      settle: reviewSettle
    })
    await nextTick()

    const aiActions = wrapper.emitted('ai-action')
    expect(aiActions).toHaveLength(2)
    expect(aiActions![0]![0]).toMatchObject({
      mode: 'send',
      actionKind: 'comment',
      filePath: 'src/app.ts',
      displayPath: 'src/app.ts',
      selectedText: 'const x = 1',
      prompt: 'Fix line 10',
      settle: gitSettle
    })
    expect(aiActions![1]![0]).toMatchObject({
      mode: 'send',
      actionKind: 'comment',
      filePath: 'src/util.ts',
      displayPath: 'src/util.ts',
      selectedText: 'return null',
      prompt: 'Revert helper',
      settle: reviewSettle
    })

    wrapper.unmount()
  })
})
