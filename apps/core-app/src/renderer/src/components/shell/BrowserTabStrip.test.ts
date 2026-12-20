// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BrowserWorkspaceState } from '@talex-touch/utils/transport/sdk/domains/browser'
import { BrowserEvents } from '@talex-touch/utils/transport/sdk/domains/browser'
import { WorkspaceGitEvents } from '@talex-touch/utils/transport/sdk/domains/workspace-git'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import * as sass from 'sass'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive, ref } from 'vue'
import type { HerdrProjectedSession } from '~/modules/herdr/useHerdrRuntime'

enableAutoUnmount(afterEach)

const route = reactive<{ path: string; params?: Record<string, string> }>({
  path: '/browser',
  params: {}
})
const routerPush = vi.fn(async (to: string) => {
  route.path = to
  if (to.startsWith('/home/c/')) {
    route.params = { id: to.slice('/home/c/'.length) }
  } else if (to.startsWith('/home/herdr/')) {
    route.params = { address: decodeURIComponent(to.slice('/home/herdr/'.length)) }
  } else {
    route.params = {}
  }
})
const platformState = {
  isMac: ref(true),
  platform: ref('darwin')
}
const mockConversations = ref<
  Array<{ id: string; title: string; projectId: string | null; updatedAt: number }>
>([])
const mockHerdrSessions = ref<HerdrProjectedSession[]>([])
const mockHerdrConnected = ref(true)
const mockHerdrStartSession = vi.fn(async () => ({ address: 't99' }))
const mockProjectStore = reactive<{
  activeProjectId: string | null
  setActiveProject: ReturnType<typeof vi.fn>
}>({
  activeProjectId: null,
  setActiveProject: vi.fn((id: string | null) => {
    mockProjectStore.activeProjectId = id
  })
})

let workspaceState: BrowserWorkspaceState
const changedListeners = new Set<(state: BrowserWorkspaceState) => void>()

function makeState(
  tabs: Array<{ id: string; url: string; title: string }>,
  activeTabId: string,
  revision = 1
): BrowserWorkspaceState {
  return {
    revision,
    activeTabId,
    tabs: tabs.map((tab) => ({
      ...tab,
      favicon: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      error: null
    })),
    recent: [],
    bookmarks: []
  }
}

const sendMock = vi.fn(async (event: unknown, payload?: Record<string, unknown>) => {
  if (event === BrowserEvents.getState) {
    return structuredClone(workspaceState)
  }
  if (event === BrowserEvents.activateTab) {
    workspaceState = {
      ...workspaceState,
      revision: workspaceState.revision + 1,
      activeTabId: String(payload?.tabId)
    }
    return structuredClone(workspaceState)
  }
  if (event === BrowserEvents.createTab) {
    const id = `tab-${workspaceState.tabs.length + 1}`
    workspaceState = {
      ...workspaceState,
      revision: workspaceState.revision + 1,
      activeTabId: id,
      tabs: [
        ...workspaceState.tabs,
        {
          id,
          url: '',
          title: '',
          favicon: null,
          loading: false,
          canGoBack: false,
          canGoForward: false,
          error: null
        }
      ]
    }
    return structuredClone(workspaceState)
  }
  if (event === BrowserEvents.closeTab) {
    const targetId = String(payload?.tabId)
    const remaining = workspaceState.tabs.filter((tab) => tab.id !== targetId)
    workspaceState = {
      ...workspaceState,
      revision: workspaceState.revision + 1,
      tabs: remaining,
      activeTabId:
        workspaceState.activeTabId === targetId
          ? (remaining[0]?.id ?? '')
          : workspaceState.activeTabId
    }
    return structuredClone(workspaceState)
  }
  if (event === WorkspaceGitEvents.workspaceContext) {
    return {
      ok: true,
      hostLabel: 'MacBook Pro',
      cwd: String(payload?.cwd ?? '/tmp/demo-repo'),
      editors: [{ id: 'zed', label: 'Zed', installed: true }],
      scripts: [{ name: 'dev', command: 'pnpm core:dev', source: 'package.json' }],
      git: {
        available: true,
        isRepo: true,
        repoRoot: '/tmp/demo-repo',
        branch: 'main',
        detached: false,
        ahead: 0,
        behind: 0,
        dirtyCount: 0,
        isWorktree: false,
        recentCommits: []
      }
    }
  }
  return structuredClone(workspaceState)
})

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params?.title ? `${key}:${params.title}` : key
  })
}))
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push: routerPush })
}))
vi.mock('~/modules/platform/renderer-platform', () => ({
  useRendererPlatform: () => platformState
}))
vi.mock('~/stores/projects', () => ({
  useProjectStore: () => mockProjectStore
}))
vi.mock('~/modules/conversation/useConversationHistory', () => ({
  useConversationHistory: () => ({
    conversations: mockConversations,
    loading: ref(false),
    refresh: vi.fn(async () => undefined),
    load: vi.fn(async () => null),
    rename: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined)
  })
}))
vi.mock('~/modules/herdr/useHerdrRuntime', () => ({
  useHerdrRuntime: () => ({
    isConnected: mockHerdrConnected,
    sessionByAddress: {
      get value() {
        const map = new Map<string, HerdrProjectedSession>()
        for (const item of mockHerdrSessions.value) map.set(item.address, item)
        return map
      }
    },
    startSession: mockHerdrStartSession
  })
}))
vi.mock('vue-sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn()
  }
}))
vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    send: sendMock,
    on: vi.fn((event: unknown, listener: (payload: BrowserWorkspaceState) => void) => {
      if (event === BrowserEvents.changed) changedListeners.add(listener)
      return () => {
        if (event === BrowserEvents.changed) changedListeners.delete(listener)
      }
    })
  })
}))
vi.mock('~/views/base/browser/BrowserPluginToolbar.vue', () => ({
  default: { name: 'BrowserPluginToolbar', template: '<div data-testid="plugin-toolbar" />' }
}))
vi.mock('./ShellAccountAvatar.vue', () => ({
  default: { name: 'ShellAccountAvatar', template: '<div data-testid="account-avatar" />' }
}))
vi.mock('@talex-touch/tuffex/button', () => ({
  TxButton: {
    props: ['size', 'variant'],
    emits: ['click'],
    template: '<button type="button" @click="$emit(\'click\', $event)"><slot /></button>'
  },
  TxIconButton: {
    props: ['icon', 'size', 'label', 'disabled'],
    emits: ['click'],
    template:
      '<button type="button" :aria-label="label" :disabled="disabled" @click="$emit(\'click\', $event)" />'
  }
}))
vi.mock('@talex-touch/tuffex/context-menu', () => ({
  TxContextMenu: {
    props: ['modelValue'],
    emits: ['update:modelValue'],
    methods: {
      openAt(this: { $emit: (event: string, value: boolean) => void }) {
        this.$emit('update:modelValue', true)
      }
    },
    template:
      '<div data-testid="tab-context-menu" :data-open="String(modelValue)"><slot name="menu" /></div>'
  },
  TxContextMenuDivider: { template: '<hr />' },
  TxContextMenuItem: {
    props: ['disabled'],
    template:
      '<button type="button" :disabled="disabled" @click="$emit(\'select\')"><slot /><slot name="right" /></button>'
  }
}))
vi.mock('@talex-touch/tuffex/dropdown-menu', () => ({
  TxDropdownMenu: {
    props: ['modelValue', 'disabled'],
    emits: ['update:modelValue'],
    template:
      '<div data-testid="add-tab-dropdown" :data-open="String(modelValue)"><div @click="!disabled && $emit(\'update:modelValue\', !modelValue)"><slot name="trigger" :open="Boolean(modelValue)" /></div><div v-if="modelValue" data-testid="add-tab-dropdown-menu"><slot /></div></div>'
  },
  TxDropdownItem: {
    props: ['disabled'],
    emits: ['select'],
    template:
      '<button type="button" :disabled="disabled" @click="$emit(\'select\')"><slot /><slot name="right" /></button>'
  }
}))
vi.mock('@talex-touch/tuffex/kbd', () => ({
  TxKbd: { template: '<kbd class="tx-kbd-stub"><slot /></kbd>' }
}))
vi.mock('@talex-touch/tuffex/skeleton', () => ({
  TxSkeleton: { template: '<div data-testid="tab-skeleton" />' }
}))

import {
  __resetShellStageActionsForTesting,
  useShellStageActions
} from '~/modules/layout/useShellStageActions'
import {
  attachBrowserTabToSpace,
  getSpaceTabs,
  projectSpaceKey,
  resetShellWorkspaceTabsForTests,
  resolveBrowserTabSpaceKey,
  resolvePreferredSpaceKey,
  setLastWorkspaceScope,
  TEMPORARY_SPACE_KEY
} from '~/modules/layout/useShellWorkspaceTabs'
import BrowserTabStrip from './BrowserTabStrip.vue'

const DIR = dirname(fileURLToPath(import.meta.url))

function extractSfcCss(relativeFile: string): string {
  const source = readFileSync(resolve(DIR, relativeFile), 'utf8')
  const match = /<style[^>]*lang="scss"[^>]*>([\s\S]*?)<\/style>/i.exec(source)
  if (!match) throw new Error(`Missing <style lang="scss"> in ${relativeFile}`)
  return sass.compileString(match[1]!, { style: 'expanded' }).css
}

describe('BrowserTabStrip layout, drag regions & tab actions', () => {
  beforeEach(() => {
    resetShellWorkspaceTabsForTests()
    __resetShellStageActionsForTesting()
    route.path = '/browser'
    route.params = {}
    mockConversations.value = []
    mockHerdrSessions.value = []
    mockHerdrConnected.value = true
    mockHerdrStartSession.mockClear()
    mockProjectStore.activeProjectId = null
    mockProjectStore.setActiveProject.mockClear()
    platformState.isMac.value = true
    platformState.platform.value = 'darwin'
    sendMock.mockClear()
    routerPush.mockClear()
    changedListeners.clear()
    workspaceState = makeState(
      [
        { id: 't1', url: 'https://one.example/', title: 'One' },
        { id: 't2', url: 'https://two.example/', title: 'Two' }
      ],
      't1',
      10
    )
  })

  it('keeps drag regions separated from interactive tabs, add-tab button, and trailing chrome', async () => {
    const spaceKey = projectSpaceKey('proj-layout')
    attachBrowserTabToSpace('t1', spaceKey)
    attachBrowserTabToSpace('t2', spaceKey)
    setLastWorkspaceScope(spaceKey)

    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    const tabbar = wrapper.find('[data-browser-tabbar]')
    const tablist = wrapper.find('[role="tablist"]')
    const dragHandle = wrapper.find('[data-browser-window-drag]')
    const addButton = wrapper.find('button[aria-label="shell.newChat"]')
    const actions = wrapper.find('.BrowserTabStrip-Actions')

    expect(tabbar.classes()).toContain('BrowserTabStrip')
    expect(tabbar.attributes('data-tab-scope')).toBe(spaceKey)
    expect(dragHandle.classes()).toContain('BrowserTabStrip-DragRegion')
    expect(dragHandle.classes()).toContain('flex-1')
    expect(dragHandle.classes()).toContain('min-w-12')

    // role="tablist" must own only tab elements and must opt itself out of window dragging.
    expect(tablist.classes()).toContain('BrowserTabStrip-NoDrag')
    expect(tablist.findAll('[role="tab"]')).toHaveLength(2)
    expect(tablist.find('button[aria-label="shell.newChat"]').exists()).toBe(false)

    // Add-tab button sits outside tablist in a no-drag wrapper so it remains reachable on overflow.
    expect(addButton.exists()).toBe(true)
    expect(addButton.element.closest('.BrowserTabStrip-NoDrag')).not.toBeNull()

    // Every tab container carries no-drag isolation.
    for (const tabEl of wrapper.findAll('.BrowserTabStrip-Tab')) {
      expect(tabEl.classes()).toContain('BrowserTabStrip-NoDrag')
    }

    // Trailing chrome reserves Windows/Linux control inset and opts out of drag on /browser.
    expect(actions.classes()).toContain('shell-chrome-safe-inline-end')
    expect(actions.classes()).toContain('BrowserTabStrip-NoDrag')
    expect(wrapper.find('[data-testid="plugin-toolbar"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="account-avatar"]').exists()).toBe(true)
  })

  it('reserves trailing window-control inset without creating an active no-drag hit box off /browser', async () => {
    platformState.isMac.value = false
    platformState.platform.value = 'win32'
    route.path = '/home'

    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    const tabbar = wrapper.find('[data-browser-tabbar]')
    const actions = wrapper.find('.BrowserTabStrip-Actions')
    expect(tabbar.attributes('data-platform')).toBe('win32')
    expect(tabbar.classes()).toContain('is-window-controls')
    expect(actions.classes()).toContain('shell-chrome-safe-inline-end')
    expect(actions.classes()).not.toContain('BrowserTabStrip-NoDrag')
    expect(wrapper.find('[data-testid="plugin-toolbar"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="account-avatar"]').exists()).toBe(false)
  })

  it('compiles explicit drag/no-drag regions, scrollbar hiding, and AppShell resize guard', () => {
    const stripCss = extractSfcCss('./BrowserTabStrip.vue')
    expect(stripCss).toMatch(/\.BrowserTabStrip\s*\{[\s\S]*-webkit-app-region:\s*drag;/)
    expect(stripCss).toMatch(/\.BrowserTabStrip-DragRegion\s*\{[\s\S]*-webkit-app-region:\s*drag;/)
    expect(stripCss).toMatch(/\.BrowserTabStrip-NoDrag\s*\{[\s\S]*-webkit-app-region:\s*no-drag;/)
    expect(stripCss).toMatch(
      /\.BrowserTabStrip-NoDrag\s+:deep\(\*\)\s*\{[\s\S]*-webkit-app-region:\s*no-drag;/
    )
    expect(stripCss).toMatch(/\.BrowserTabStrip-TabList\s*\{[\s\S]*scrollbar-width:\s*none;/)
    expect(stripCss).toMatch(/\.BrowserTabStrip-Tab\s*\{[\s\S]*border-radius:\s*999px;/)
    expect(stripCss).toMatch(
      /@supports\s*\(corner-shape:\s*superellipse\(2\)\)\s*\{[\s\S]*\.BrowserTabStrip-Tab\s*\{[\s\S]*corner-shape:\s*var\(--tx-corner-smooth-shape/
    )
    expect(stripCss).toMatch(
      /@supports\s*\(corner-shape:\s*superellipse\(2\)\)\s*\{[\s\S]*\.BrowserTabStrip-AddBtn\s*\{[\s\S]*corner-shape:\s*var\(--tx-corner-smooth-shape/
    )

    const shellCss = extractSfcCss('../../views/layout/AppShell.vue')
    expect(shellCss).toMatch(
      /\.AppShell\.is-resizing\s+\.BrowserTabStrip[\s\S]*-webkit-app-region:\s*no-drag;/
    )
    expect(shellCss).toMatch(
      /\.AppShell\.is-resizing\s+\[data-browser-window-drag\][\s\S]*-webkit-app-region:\s*no-drag;/
    )
  })

  it('keeps Space browser tabs visible yet unselected on /store and /setting, closing in place and opening new Space web tabs from the dropdown', async () => {
    const spaceKey = projectSpaceKey('proj-store')
    attachBrowserTabToSpace('t1', spaceKey)
    attachBrowserTabToSpace('t2', spaceKey)
    setLastWorkspaceScope(spaceKey)

    route.path = '/store'
    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    // On /store, Space browser tabs remain visible but none is active.
    const tabs = wrapper.findAll('.BrowserTabStrip-Tab')
    expect(tabs).toHaveLength(2)
    expect(wrapper.findAll('.BrowserTabStrip-Tab.is-active')).toHaveLength(0)

    // Middle-click closes background tab without leaving /store.
    await tabs[1]!.trigger('auxclick', { button: 1 })
    await flushPromises()
    expect(sendMock).toHaveBeenCalledWith(BrowserEvents.closeTab, { tabId: 't2' })
    expect(route.path).toBe('/store')

    // Opening a new web tab from the + dropdown on /store switches to /browser inside the same Space.
    await wrapper.find('[data-testid="browser-add-tab-menu-trigger"]').trigger('click')
    await nextTick()
    await wrapper.find('[data-testid="space-add-menu-new-web"]').trigger('click')
    await flushPromises()
    expect(routerPush).toHaveBeenCalledWith('/browser')
    expect(sendMock).toHaveBeenCalledWith(BrowserEvents.createTab, {})
    expect(getSpaceTabs(spaceKey).map((tab) => tab.id)).toContain(
      `browser:${workspaceState.activeTabId}`
    )

    // Clicking an already-active tab while on /browser skips redundant activateTab IPC.
    sendMock.mockClear()
    const activeTabButton = wrapper.find(`[id="browser-tab-browser:${workspaceState.activeTabId}"]`)
    await activeTabButton.trigger('click')
    await flushPromises()
    expect(sendMock).not.toHaveBeenCalledWith(BrowserEvents.activateTab, expect.anything())
  })

  it('scopes top tabs by Space and conversation, adopts unbound /browser tabs into active Space, and clears active state on /setting', async () => {
    mockConversations.value = [
      { id: 'c-todo', title: '你能看到目前 todo 吗', projectId: 'proj-talex', updatedAt: 10 },
      { id: 'c-hello', title: '问候与待命', projectId: 'proj-talex', updatedAt: 9 },
      { id: 'c-calc', title: '极简计算器', projectId: null, updatedAt: 8 }
    ]
    workspaceState = makeState(
      [
        { id: 't1', url: 'https://one.example/', title: 'One' },
        {
          id: 't-prev',
          url: 'tuff://preview?path=%2Frepo%2FTODO.md&conversationId=c-todo',
          title: ''
        },
        { id: 't-store', url: 'tuff://store', title: 'Store' },
        { id: 't-settings', url: 'tuff://settings', title: 'Settings' }
      ],
      't1',
      10
    )

    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    // Deprecated tuff://store and tuff://settings tabs are hidden and auto-closed;
    // the unbound active tab 'One' is adopted into Temporary Space instead of a standalone Browser scope.
    expect(wrapper.find('[data-browser-tabbar]').attributes('data-tab-scope')).toBe(
      TEMPORARY_SPACE_KEY
    )
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual(['One'])
    expect(sendMock).toHaveBeenCalledWith(BrowserEvents.closeTab, { tabId: 't-store' })
    expect(sendMock).toHaveBeenCalledWith(BrowserEvents.closeTab, { tabId: 't-settings' })

    // Opening a conversation in proj-talex switches the top strip to proj-talex tabs
    // (showing its file preview + the opened conversation, isolated from Temporary Space's 'One').
    route.path = '/home/c/c-todo'
    route.params = { id: 'c-todo' }
    await nextTick()
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual([
      'TODO.md',
      '你能看到目前 todo 吗'
    ])
    expect(wrapper.find('.BrowserTabStrip-Tab.is-active .BrowserTabStrip-TabTitle').text()).toBe(
      '你能看到目前 todo 吗'
    )

    // A guest-opened popup/tab arriving while viewing proj-talex's browser tab stays inside proj-talex.
    route.path = '/browser'
    route.params = {}
    for (const listener of changedListeners) {
      listener(
        makeState(
          [...workspaceState.tabs, { id: 't-popup', url: 'https://docs.example/', title: 'Docs' }],
          't-popup',
          workspaceState.revision + 1
        )
      )
    }
    await nextTick()
    expect(wrapper.find('[data-browser-tabbar]').attributes('data-tab-scope')).toBe(
      'space:project:proj-talex'
    )
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual([
      'TODO.md',
      '你能看到目前 todo 吗',
      'Docs'
    ])

    // Opening a second conversation in the same Space appends its tab alongside.
    route.path = '/home/c/c-hello'
    route.params = { id: 'c-hello' }
    await nextTick()
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual([
      'TODO.md',
      '你能看到目前 todo 吗',
      'Docs',
      '问候与待命'
    ])

    // Navigating to /setting preserves proj-talex tabs with NO tab highlighted.
    route.path = '/setting'
    route.params = {}
    await nextTick()
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual([
      'TODO.md',
      '你能看到目前 todo 吗',
      'Docs',
      '问候与待命'
    ])
    expect(wrapper.findAll('.BrowserTabStrip-Tab.is-active')).toHaveLength(0)

    // Clicking a conversation tab from /setting jumps straight back to that conversation.
    await wrapper.find('[id="browser-tab-conv:c-todo"]').trigger('click')
    await flushPromises()
    expect(routerPush).toHaveBeenCalledWith('/home/c/c-todo')

    // Switching to temporary space replaces the strip with temporary space's own tabs.
    route.path = '/home/c/c-calc'
    route.params = { id: 'c-calc' }
    await nextTick()
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual([
      'One',
      '极简计算器'
    ])
  })

  it('converts vertical wheel deltas into horizontal tablist scroll when overflowing', async () => {
    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    const tablist = wrapper.find('[role="tablist"]').element as HTMLElement
    Object.defineProperty(tablist, 'scrollWidth', { value: 600, configurable: true })
    Object.defineProperty(tablist, 'clientWidth', { value: 240, configurable: true })
    tablist.scrollLeft = 20

    await wrapper.find('[role="tablist"]').trigger('wheel', { deltaY: 45, deltaX: 0 })
    expect(tablist.scrollLeft).toBe(65)
    expect(wrapper.find('[role="tablist"]').classes()).toContain('can-scroll-left')
    expect(wrapper.find('[role="tablist"]').classes()).toContain('can-scroll-right')

    const horizontalWheel = new WheelEvent('wheel', {
      deltaX: 24,
      deltaY: 0,
      cancelable: true
    })
    tablist.dispatchEvent(horizontalWheel)
    expect(horizontalWheel.defaultPrevented).toBe(false)
  })

  it('closes an open tab context menu if its target tab disappears', async () => {
    const spaceKey = projectSpaceKey('proj-menu')
    attachBrowserTabToSpace('t1', spaceKey)
    attachBrowserTabToSpace('t2', spaceKey)
    setLastWorkspaceScope(spaceKey)

    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    await wrapper.findAll('.BrowserTabStrip-Tab')[1]!.trigger('contextmenu')
    await nextTick()
    expect(wrapper.find('[data-testid="tab-context-menu"]').attributes('data-open')).toBe('true')

    const next = makeState([{ id: 't1', url: 'https://one.example/', title: 'One' }], 't1', 20)
    for (const listener of changedListeners) listener(next)
    await nextTick()

    expect(wrapper.find('[data-testid="tab-context-menu"]').attributes('data-open')).toBe('false')
  })

  it('renders right-side shortcut keycaps and hint icons in tab context menu and supports Space add-tab dropdown actions', async () => {
    const spaceKey = projectSpaceKey('proj-actions')
    attachBrowserTabToSpace('t1', spaceKey)
    attachBrowserTabToSpace('t2', spaceKey)
    attachBrowserTabToSpace('t3', spaceKey)
    setLastWorkspaceScope(spaceKey)
    workspaceState = makeState(
      [
        { id: 't1', url: 'https://one.example/', title: 'One' },
        { id: 't2', url: 'https://two.example/', title: 'Two' },
        { id: 't3', url: 'https://three.example/', title: 'Three' }
      ],
      't2',
      15
    )

    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    // Open context menu on middle tab (1 tab left, 1 tab right, 2 other tabs).
    await wrapper.findAll('.BrowserTabStrip-Tab')[1]!.trigger('contextmenu')
    await nextTick()
    const menu = wrapper.find('[data-testid="tab-context-menu"]')
    expect(menu.findAll('.tx-kbd-stub').map((node) => node.text())).toEqual(['⌘', 'R', '⌘', 'W'])
    expect(menu.find('.i-ri-skip-left-line').exists()).toBe(true)
    expect(menu.find('.i-ri-skip-right-line').exists()).toBe(true)
    expect(menu.find('.i-ri-close-circle-line').exists()).toBe(true)
    expect(menu.findAll('.BrowserTabStrip-MenuCount').map((node) => node.text())).toEqual([
      '2',
      '1',
      '1'
    ])

    // Open + add-tab dropdown: store/settings are gone; Space New Web Tab creates and binds to Space.
    await wrapper.find('[data-testid="browser-add-tab-menu-trigger"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="add-tab-dropdown-menu"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="browser-add-menu-store"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="browser-add-menu-setting"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="space-add-menu-new-chat"]').exists()).toBe(true)

    await wrapper.find('[data-testid="space-add-menu-new-web"]').trigger('click')
    await flushPromises()
    expect(sendMock).toHaveBeenCalledWith(BrowserEvents.createTab, {})
    expect(getSpaceTabs(spaceKey).map((tab) => tab.id)).toContain(
      `browser:${workspaceState.activeTabId}`
    )
  })

  it('protects other Space-bound tabs from bulk close and keeps Space entries intact on close failure', async () => {
    const spaceA = projectSpaceKey('proj-alpha')
    const spaceSafe = projectSpaceKey('proj-safe')
    mockConversations.value = [
      { id: 'c-1', title: 'Main Chat', projectId: 'proj-safe', updatedAt: 10 }
    ]
    attachBrowserTabToSpace('alpha-a', spaceA)
    attachBrowserTabToSpace('alpha-b', spaceA)
    attachBrowserTabToSpace('space-w', spaceSafe, 'c-1')
    setLastWorkspaceScope(spaceA)
    workspaceState = makeState(
      [
        { id: 'alpha-a', url: 'https://a.example/', title: 'A' },
        { id: 'space-w', url: 'https://space.example/', title: 'Space Web' },
        { id: 'alpha-b', url: 'https://b.example/', title: 'B' }
      ],
      'alpha-a',
      20
    )

    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    // Space Alpha strip shows [A, B], hiding Space Safe's Space Web.
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual(['A', 'B'])

    // Open context menu on A and invoke "close right" -> closes ONLY alpha-b, never space-w.
    await wrapper.findAll('.BrowserTabStrip-Tab')[0]!.trigger('contextmenu')
    await nextTick()
    const menuButtons = wrapper.findAll('[data-testid="tab-context-menu"] button')
    const closeRightBtn = menuButtons.find((btn) =>
      btn.text().includes('browser.tabMenu.closeRight')
    )
    expect(closeRightBtn).toBeTruthy()
    await closeRightBtn!.trigger('click')
    await flushPromises()

    expect(sendMock).toHaveBeenCalledWith(BrowserEvents.closeTab, { tabId: 'alpha-b' })
    expect(sendMock).not.toHaveBeenCalledWith(BrowserEvents.closeTab, { tabId: 'space-w' })
    expect(getSpaceTabs(spaceSafe).map((tab) => tab.id)).toContain('browser:space-w')

    // Switch into proj-safe Space and fail sdk.closeTab on space-w -> space-w stays in Space.
    route.path = '/home/c/c-1'
    route.params = { id: 'c-1' }
    await nextTick()
    sendMock.mockImplementationOnce(async () => {
      throw new Error('CLOSE_FAILED')
    })
    const closeSpaceWebBtn = wrapper.find('button[aria-label="browser.closeTab:Space Web"]')
    expect(closeSpaceWebBtn.exists()).toBe(true)
    await closeSpaceWebBtn.trigger('click')
    await flushPromises()

    expect(getSpaceTabs(spaceSafe).map((tab) => tab.id)).toContain('browser:space-w')
  })

  it('gives each Herdr project its own top tab strip populated with all of that project terminals', async () => {
    mockConversations.value = [
      { id: 'c-todo', title: '你能看到目前 todo 吗', projectId: 'proj-talex', updatedAt: 10 }
    ]
    mockHerdrSessions.value = [
      {
        address: 't85',
        machine: null,
        name: null,
        title: '',
        argv: ['zsh'],
        cwd: '/private/tmp/thunder-sing-damaged',
        foregroundName: 'zsh',
        foregroundCwd: '/private/tmp/thunder-sing-damaged',
        foregroundPid: 11,
        state: 'live',
        status: null,
        statusMs: 900,
        reported: true,
        turn: 0,
        keep: true,
        template: null,
        parent: null,
        labels: { 'herdr.space': 'sp-sing', where: 'thunder-sing-damaged / 1' },
        cols: 80,
        rows: 24,
        pid: 11,
        exitCode: null,
        signal: null,
        reason: null,
        screen: 'exact',
        createdMs: 800,
        finishedMs: null,
        projectId: null,
        projectName: null,
        displayTitle: 'zsh · thunder-sing-damaged / 1',
        appName: 'zsh',
        effectiveCwd: '/private/tmp/thunder-sing-damaged'
      },
      {
        address: 't7',
        machine: null,
        name: null,
        title: '',
        argv: ['omp'],
        cwd: '/private/tmp/thunder-sing-damaged',
        foregroundName: 'omp',
        foregroundCwd: '/private/tmp/thunder-sing-damaged',
        foregroundPid: 10,
        state: 'live',
        status: { state: 'done', app: 'omp' },
        statusMs: 1000,
        reported: true,
        turn: 1,
        keep: true,
        template: null,
        parent: null,
        labels: { 'herdr.space': 'sp-sing', where: 'thunder-sing-damaged / 2' },
        cols: 80,
        rows: 24,
        pid: 10,
        exitCode: null,
        signal: null,
        reason: null,
        screen: 'exact',
        createdMs: 900,
        finishedMs: null,
        projectId: null,
        projectName: null,
        displayTitle: 'KSING: 部署 VOD 打分结算服务',
        appName: 'omp',
        effectiveCwd: '/private/tmp/thunder-sing-damaged'
      },
      {
        address: 'prod/t2',
        machine: 'prod',
        name: null,
        title: '',
        argv: ['zsh'],
        cwd: '/srv/work',
        foregroundName: 'zsh',
        foregroundCwd: '/srv/work',
        foregroundPid: 20,
        state: 'live',
        status: { state: 'idle' },
        statusMs: 1000,
        reported: true,
        turn: 0,
        keep: true,
        template: null,
        parent: null,
        labels: { 'herdr.space': 'sp-work', where: 'Work / 1' },
        cols: 80,
        rows: 24,
        pid: 20,
        exitCode: null,
        signal: null,
        reason: null,
        screen: 'exact',
        createdMs: 900,
        finishedMs: null,
        projectId: null,
        projectName: null,
        displayTitle: 'antigravity · Work / 1',
        appName: 'zsh',
        effectiveCwd: '/srv/work'
      }
    ]

    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    // Start inside a normal project Space.
    route.path = '/home/c/c-todo'
    route.params = { id: 'c-todo' }
    await nextTick()
    expect(wrapper.find('[data-browser-tabbar]').attributes('data-tab-scope')).toBe(
      'space:project:proj-talex'
    )
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual([
      '你能看到目前 todo 吗'
    ])

    // Opening one terminal of thunder-sing-damaged switches top tabs to ALL terminals of that project!
    route.path = '/home/herdr/t7'
    route.params = { address: 't7' }
    await nextTick()
    expect(wrapper.find('[data-browser-tabbar]').attributes('data-tab-scope')).toBe(
      'space:herdr:hs:sp-sing'
    )
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual([
      'zsh · 1',
      'KSING: 部署 VOD 打分结算服务'
    ])
    expect(wrapper.find('.BrowserTabStrip-Tab.is-active .BrowserTabStrip-TabTitle').text()).toBe(
      'KSING: 部署 VOD 打分结算服务'
    )

    // Primary + spawns a new terminal INSIDE the active Herdr project (cwd + herdr.space labels).
    await wrapper.find('button[aria-label="herdr.sidebar.newSession"]').trigger('click')
    await flushPromises()
    expect(mockHerdrStartSession).toHaveBeenCalledWith({
      cwd: '/private/tmp/thunder-sing-damaged',
      labels: {
        'herdr.space': 'sp-sing',
        where: 'thunder-sing-damaged / 3'
      }
    })
    expect(routerPush).toHaveBeenCalledWith('/home/herdr/t99')

    // Switching to another Herdr project replaces the top strip with that project's terminals.
    route.path = '/home/herdr/prod%2Ft2'
    route.params = { address: 'prod/t2' }
    await nextTick()
    expect(wrapper.find('[data-browser-tabbar]').attributes('data-tab-scope')).toBe(
      'space:herdr:hs:m:prod:sp-work'
    )
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual([
      'antigravity · 1'
    ])
    expect(wrapper.find('.BrowserTabStrip-Tab.is-active .BrowserTabStrip-TabTitle').text()).toBe(
      'antigravity · 1'
    )

    // Navigating to /setting preserves that Herdr project's tabs unselected; clicking a tab jumps back.
    route.path = '/setting'
    route.params = {}
    await nextTick()
    expect(wrapper.findAll('.BrowserTabStrip-Tab.is-active')).toHaveLength(0)
    await wrapper.find('[id="browser-tab-herdr:prod/t2"]').trigger('click')
    await flushPromises()
    expect(routerPush).toHaveBeenCalledWith('/home/herdr/prod%2Ft2')

    // Switching back to the normal project Space restores its own tab list untouched.
    route.path = '/home/c/c-todo'
    route.params = { id: 'c-todo' }
    await nextTick()
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual([
      '你能看到目前 todo 吗'
    ])
  })

  it('exposes Herdr view mode, session actions, and right-sidebar toggle in the Herdr tab context menu', async () => {
    const { __resetHerdrStageControlForTesting, useHerdrStageControl } =
      await import('~/modules/herdr/useHerdrStageControl')
    __resetHerdrStageControlForTesting()

    const setViewMode = vi.fn()
    const togglePanel = vi.fn()
    const refreshProjection = vi.fn(async () => {})
    const interrupt = vi.fn(async () => {})
    const kill = vi.fn(async () => {})
    let currentMode: 'chat' | 'terminal' = 'terminal'

    useHerdrStageControl().registerActiveStage({
      address: 't7',
      getViewMode: () => currentMode,
      setViewMode: (mode) => {
        currentMode = mode
        setViewMode(mode)
      },
      isPanelOpen: () => false,
      togglePanel,
      refreshProjection,
      interrupt,
      kill
    })

    mockHerdrSessions.value = [
      {
        address: 't7',
        machine: null,
        name: null,
        title: 'antigravity · 1',
        argv: ['zsh'],
        cwd: '/repo',
        foregroundName: 'antigravity',
        foregroundCwd: '/repo',
        foregroundPid: 7,
        state: 'live',
        status: { state: 'done', app: 'antigravity' },
        statusMs: 1000,
        reported: true,
        turn: 12,
        keep: false,
        template: null,
        parent: null,
        labels: { 'herdr.space': 'sp-demo', where: 'demo / 1' },
        cols: 120,
        rows: 30,
        pid: 7,
        exitCode: null,
        signal: null,
        reason: null,
        screen: 'exact',
        createdMs: 900,
        finishedMs: null,
        projectId: null,
        projectName: null,
        displayTitle: 'antigravity · demo / 1',
        appName: 'antigravity',
        effectiveCwd: '/repo'
      }
    ]

    route.path = '/home/herdr/t7'
    route.params = { address: 't7' }
    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    // Right-click the Herdr tab to open the context menu.
    await wrapper.get('.BrowserTabStrip-Tab[data-tab-kind="herdr"]').trigger('contextmenu')
    await flushPromises()

    expect(wrapper.find('[data-testid="herdr-tab-menu-mode-chat"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="herdr-tab-menu-mode-terminal"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="herdr-tab-menu-refresh"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="herdr-tab-menu-interrupt"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="herdr-tab-menu-toggle-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="herdr-tab-menu-kill"]').exists()).toBe(true)

    await wrapper.get('[data-testid="herdr-tab-menu-mode-chat"]').trigger('click')
    expect(setViewMode).toHaveBeenCalledWith('chat')

    await wrapper.get('.BrowserTabStrip-Tab[data-tab-kind="herdr"]').trigger('contextmenu')
    await flushPromises()
    await wrapper.get('[data-testid="herdr-tab-menu-toggle-panel"]').trigger('click')
    expect(togglePanel).toHaveBeenCalledTimes(1)

    await wrapper.get('.BrowserTabStrip-Tab[data-tab-kind="herdr"]').trigger('contextmenu')
    await flushPromises()
    await wrapper.get('[data-testid="herdr-tab-menu-interrupt"]').trigger('click')
    expect(interrupt).toHaveBeenCalledTimes(1)

    __resetHerdrStageControlForTesting()
  })

  it('renders moved Home stage actions (dual workspace/metrics menus, sidebar toggle, optional branch) in the top tab strip without legacy more button', async () => {
    const panelOpen = ref(false)
    const canBranch = ref(false)
    const branch = vi.fn()
    const dispose = useShellStageActions().register({
      surface: 'home',
      isPanelOpen: () => panelOpen.value,
      togglePanel: () => {
        panelOpen.value = !panelOpen.value
      },
      showHeaderMenus: () => true,
      getWorkspaceContext: () => ({
        cwd: '/tmp/demo-repo',
        projectName: 'demo-repo',
        contextOccupancyTokens: 345_000,
        contextWindowTokens: 1_000_000,
        contextShare: 35,
        runtimeLabel: 'Claude Code',
        modelLabel: 'claude-opus-4-6'
      }),
      getSessionMetrics: () => ({
        sessionMetrics: {
          promptTokens: 18_700,
          completionTokens: 106,
          totalTokens: 18_806,
          cacheReadTokens: 9_300,
          modelCalls: 6
        },
        lastTurnMetrics: {
          promptTokens: 4_100,
          completionTokens: 118,
          totalTokens: 4_218,
          model: 'claude-opus-4-6',
          provider: 'claude-config'
        },
        messageCount: 2
      }),
      canBranch: () => canBranch.value,
      isBranching: () => false,
      branch
    })

    route.path = '/home'
    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    const actions = wrapper.get('.BrowserTabStrip-Actions')
    expect(actions.classes()).toContain('BrowserTabStrip-NoDrag')
    expect(actions.find('[data-testid="tabstrip-more-btn"]').exists()).toBe(false)
    expect(actions.find('[data-testid="tabstrip-workspace-context-btn"]').exists()).toBe(true)
    expect(actions.find('[data-testid="tabstrip-session-metrics-btn"]').exists()).toBe(true)
    expect(actions.find('[data-testid="tabstrip-panel-toggle"]').exists()).toBe(true)
    expect(actions.find('[data-testid="account-avatar"]').exists()).toBe(true)
    expect(actions.find('[data-testid="tabstrip-branch-btn"]').exists()).toBe(false)
    expect(actions.find('.i-ri-terminal-box-line').exists()).toBe(false)

    // Sidebar toggle toggles panelOpen and reflects pressed/active state.
    const panelToggle = actions.get('[data-testid="tabstrip-panel-toggle"]')
    expect(panelToggle.attributes('aria-pressed')).toBe('false')
    await panelToggle.trigger('click')
    await nextTick()
    expect(panelOpen.value).toBe(true)
    expect(panelToggle.attributes('aria-pressed')).toBe('true')
    expect(panelToggle.classes()).toContain('is-active')

    // Icon 1 opens HomeWorkspaceContextMenu popover.
    await actions.get('[data-testid="tabstrip-workspace-context-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="workspace-context-popover"]').exists()).toBe(true)

    // Icon 2 opens HomeSessionMetricsMenu popover.
    await actions.get('[data-testid="tabstrip-session-metrics-btn"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="session-metrics-popover"]').exists()).toBe(true)

    // Branch button appears once conversation has settled history.
    canBranch.value = true
    await nextTick()
    await actions.get('[data-testid="tabstrip-branch-btn"]').trigger('click')
    expect(branch).toHaveBeenCalledTimes(1)

    // Unfocused routes never inherit Home trailing actions or no-drag hit box.
    route.path = '/setting'
    await nextTick()
    expect(actions.classes()).not.toContain('BrowserTabStrip-NoDrag')
    expect(actions.find('[data-testid="tabstrip-panel-toggle"]').exists()).toBe(false)
    expect(actions.find('[data-testid="tabstrip-workspace-context-btn"]').exists()).toBe(false)
    expect(actions.find('[data-testid="tabstrip-session-metrics-btn"]').exists()).toBe(false)

    dispose()
  })

  it('renders right-sidebar toggle for active Herdr stage and gates dual header menus on showHeaderMenus', async () => {
    const panelOpen = ref(false)
    const showHeaderMenus = ref(false)
    const dispose = useShellStageActions().register({
      surface: 'herdr',
      isPanelOpen: () => panelOpen.value,
      togglePanel: () => {
        panelOpen.value = !panelOpen.value
      },
      showHeaderMenus: () => showHeaderMenus.value,
      getWorkspaceContext: () => ({ cwd: '/tmp/herdr-ws' }),
      getSessionMetrics: () => ({ messageCount: 0 })
    })

    route.path = '/home/herdr/t7'
    route.params = { address: 't7' }
    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    const actions = wrapper.get('.BrowserTabStrip-Actions')
    expect(actions.classes()).toContain('BrowserTabStrip-NoDrag')
    expect(actions.find('[data-testid="tabstrip-panel-toggle"]').exists()).toBe(true)
    expect(actions.find('[data-testid="tabstrip-more-btn"]').exists()).toBe(false)
    expect(actions.find('[data-testid="tabstrip-workspace-context-btn"]').exists()).toBe(false)
    expect(actions.find('[data-testid="tabstrip-session-metrics-btn"]').exists()).toBe(false)
    expect(actions.find('.i-ri-terminal-box-line').exists()).toBe(false)

    showHeaderMenus.value = true
    await nextTick()
    expect(actions.find('[data-testid="tabstrip-workspace-context-btn"]').exists()).toBe(true)
    expect(actions.find('[data-testid="tabstrip-session-metrics-btn"]').exists()).toBe(true)

    await actions.get('[data-testid="tabstrip-panel-toggle"]').trigger('click')
    expect(panelOpen.value).toBe(true)

    dispose()
  })

  it('adopts all restored and background unbound browser tabs and respects explicit Temporary Space over activeProjectId', async () => {
    mockProjectStore.activeProjectId = 'proj-lingering'
    setLastWorkspaceScope(TEMPORARY_SPACE_KEY)

    workspaceState = makeState(
      [
        { id: 't1', url: 'https://one.example/', title: 'One' },
        { id: 't2', url: 'https://two.example/', title: 'Two' }
      ],
      't1',
      10
    )

    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    // Both restored unbound tabs (active 'One' and inactive 'Two') are adopted into Temporary Space.
    expect(wrapper.find('[data-browser-tabbar]').attributes('data-tab-scope')).toBe(
      TEMPORARY_SPACE_KEY
    )
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual([
      'One',
      'Two'
    ])

    // A background newly created tab (not active) also attaches to Temporary Space, not proj-lingering.
    for (const listener of changedListeners) {
      listener(
        makeState(
          [...workspaceState.tabs, { id: 't-bg', url: 'https://bg.example/', title: 'Background' }],
          't1',
          workspaceState.revision + 1
        )
      )
    }
    await nextTick()
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual([
      'One',
      'Two',
      'Background'
    ])
    expect(getSpaceTabs(projectSpaceKey('proj-lingering'))).toEqual([])
  })

  it('preserves a user tab selection made while closing an active Space browser tab', async () => {
    const spaceKey = projectSpaceKey('proj-close-race')
    attachBrowserTabToSpace('ta', spaceKey)
    attachBrowserTabToSpace('tb', spaceKey)
    attachBrowserTabToSpace('tc', spaceKey)
    setLastWorkspaceScope(spaceKey)
    workspaceState = makeState(
      [
        { id: 'ta', url: 'https://a.example/', title: 'A' },
        { id: 'tb', url: 'https://b.example/', title: 'B' },
        { id: 'tc', url: 'https://c.example/', title: 'C' }
      ],
      'ta',
      10
    )

    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    let resolveClose!: () => void
    sendMock.mockImplementationOnce(async (event: unknown, payload?: { tabId?: string }) => {
      if (event === BrowserEvents.closeTab) {
        return new Promise((resolve) => {
          resolveClose = () => {
            workspaceState = makeState(
              workspaceState.tabs.filter((t) => t.id !== payload?.tabId),
              workspaceState.activeTabId === payload?.tabId
                ? (workspaceState.tabs.find((t) => t.id !== payload?.tabId)?.id ?? '')
                : workspaceState.activeTabId,
              workspaceState.revision + 1
            )
            for (const listener of changedListeners) listener(workspaceState)
            resolve(structuredClone(workspaceState))
          }
        })
      }
      return workspaceState
    })

    // Start closing active tab A.
    await wrapper.find('button[aria-label="browser.closeTab:A"]').trigger('click')
    // Before closeTab finishes, user explicitly clicks tab C.
    await wrapper.find('[id="browser-tab-browser:tc"]').trigger('click')
    expect(sendMock).toHaveBeenCalledWith(BrowserEvents.activateTab, { tabId: 'tc' })

    sendMock.mockClear()
    resolveClose()
    await flushPromises()

    // Fallback B must NOT be activated over the user's explicit selection C.
    expect(sendMock).not.toHaveBeenCalledWith(BrowserEvents.activateTab, { tabId: 'tb' })
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual(['B', 'C'])
  })

  it('adopts background tabs that arrive while a Space browser tab close is in flight', async () => {
    const spaceKey = projectSpaceKey('proj-close-bg')
    attachBrowserTabToSpace('ta', spaceKey)
    attachBrowserTabToSpace('tb', spaceKey)
    setLastWorkspaceScope(spaceKey)
    workspaceState = makeState(
      [
        { id: 'ta', url: 'https://a.example/', title: 'A' },
        { id: 'tb', url: 'https://b.example/', title: 'B' }
      ],
      'ta',
      20
    )

    const wrapper = mount(BrowserTabStrip)
    await flushPromises()

    let resolveClose!: () => void
    sendMock.mockImplementationOnce(async (event: unknown, payload?: { tabId?: string }) => {
      if (event === BrowserEvents.closeTab) {
        return new Promise((resolve) => {
          resolveClose = () => {
            workspaceState = makeState(
              workspaceState.tabs.filter((t) => t.id !== payload?.tabId),
              workspaceState.activeTabId === payload?.tabId ? 'tb' : workspaceState.activeTabId,
              workspaceState.revision + 1
            )
            for (const listener of changedListeners) listener(workspaceState)
            resolve(structuredClone(workspaceState))
          }
        })
      }
      return workspaceState
    })

    // Start closing tab A.
    await wrapper.find('button[aria-label="browser.closeTab:A"]').trigger('click')

    // A new background tab arrives while closeTab is still pending.
    workspaceState = makeState(
      [
        ...workspaceState.tabs,
        { id: 't-bg-during-close', url: 'https://bg-close.example/', title: 'BG During Close' }
      ],
      'ta',
      workspaceState.revision + 1
    )
    for (const listener of changedListeners) listener(workspaceState)
    await flushPromises()
    await nextTick()

    // Finish closing tab A — the pending background tab must be adopted automatically.
    resolveClose()
    await flushPromises()
    await nextTick()

    expect(
      resolveBrowserTabSpaceKey(
        { id: 't-bg-during-close', url: 'https://bg-close.example/' },
        () => null
      )
    ).toBe(spaceKey)
    expect(wrapper.findAll('.BrowserTabStrip-TabTitle').map((n) => n.text())).toEqual([
      'B',
      'BG During Close'
    ])
  })

  it('keeps activeProjectId fallback intact after automatic /browser boot synchronization', async () => {
    route.path = '/browser'
    route.params = {}
    mockProjectStore.activeProjectId = null
    workspaceState = makeState(
      [{ id: 't-boot', url: 'https://boot.example/', title: 'Boot Tab' }],
      't-boot',
      30
    )

    mount(BrowserTabStrip)
    await flushPromises()
    await nextTick()

    // Initial automatic sync on /browser adopted into Temporary Space without marking it explicit.
    expect(
      resolveBrowserTabSpaceKey({ id: 't-boot', url: 'https://boot.example/' }, () => null)
    ).toBe(TEMPORARY_SPACE_KEY)

    // Selecting a project later must still resolve preferred space to that project.
    expect(resolvePreferredSpaceKey('proj-later')).toBe(projectSpaceKey('proj-later'))
  })

  it('keeps activeProjectId fallback intact across /home re-runs and preserves new web tabs opened during close', async () => {
    route.path = '/home'
    route.params = {}
    mockProjectStore.activeProjectId = null
    workspaceState = makeState([], '', 40)

    const wrapper = mount(BrowserTabStrip)
    await flushPromises()
    await nextTick()

    // Trigger a watcher re-run while remaining on blank /home (e.g. conversation history loads).
    mockConversations.value = [
      { id: 'c-other', title: 'Other', projectId: 'proj-later', updatedAt: 1 }
    ]
    await flushPromises()
    await nextTick()

    expect(resolvePreferredSpaceKey('proj-later')).toBe(projectSpaceKey('proj-later'))
    wrapper.unmount()

    // Verify creating a Space web tab while closing an active browser tab suppresses fallback activation.
    resetShellWorkspaceTabsForTests()
    route.path = '/browser'
    route.params = {}
    const spaceKey = projectSpaceKey('proj-open-during-close')
    attachBrowserTabToSpace('ta', spaceKey)
    attachBrowserTabToSpace('tb', spaceKey)
    setLastWorkspaceScope(spaceKey)
    workspaceState = makeState(
      [
        { id: 'ta', url: 'https://a.example/', title: 'A' },
        { id: 'tb', url: 'https://b.example/', title: 'B' }
      ],
      'ta',
      41
    )

    const strip = mount(BrowserTabStrip)
    await flushPromises()

    let resolveClose!: () => void
    sendMock.mockImplementationOnce(async (event: unknown, payload?: { tabId?: string }) => {
      if (event === BrowserEvents.closeTab) {
        return new Promise((resolve) => {
          resolveClose = () => {
            workspaceState = makeState(
              workspaceState.tabs.filter((t) => t.id !== payload?.tabId),
              workspaceState.activeTabId === payload?.tabId
                ? (workspaceState.tabs.find((t) => t.id !== payload?.tabId)?.id ?? '')
                : workspaceState.activeTabId,
              workspaceState.revision + 1
            )
            for (const listener of changedListeners) listener(workspaceState)
            resolve(structuredClone(workspaceState))
          }
        })
      }
      return workspaceState
    })

    // Start closing active tab A.
    await strip.find('button[aria-label="browser.closeTab:A"]').trigger('click')
    // While closeTab is in flight, create a new Space web tab from the add-tab dropdown.
    await strip.find('[data-testid="browser-add-tab-menu-trigger"]').trigger('click')
    await nextTick()
    await strip.find('[data-testid="space-add-menu-new-web"]').trigger('click')
    await flushPromises()
    expect(sendMock).toHaveBeenCalledWith(BrowserEvents.createTab, {})

    sendMock.mockClear()
    resolveClose()
    await flushPromises()
    await nextTick()

    // Fallback neighbor B must NOT override the newly created web tab.
    expect(sendMock).not.toHaveBeenCalledWith(BrowserEvents.activateTab, { tabId: 'tb' })
  })
})
