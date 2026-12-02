// @vitest-environment jsdom
/* eslint-disable vue/one-component-per-file */

import type {
  LocalAiCliProviderId,
  LocalAiCliProviderStatus,
  LocalAiCliSessionSummary,
  LocalAiCliStatus
} from '@talex-touch/utils/transport/events/local-ai-cli'
import type { ConversationRecord } from '@talex-touch/utils/transport/sdk/domains/conversation'
import type { ProjectRecord } from '@talex-touch/utils/transport/sdk/domains/project'
import type { DOMWrapper, VueWrapper } from '@vue/test-utils'
import type { Ref } from 'vue'
import { LocalAiCliEvents } from '@talex-touch/utils/transport/events/local-ai-cli'
import { ProjectEvents } from '@talex-touch/utils/transport/sdk/domains/project'
import { TxPopover } from '@talex-touch/tuffex/popover'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, inject, nextTick, provide, ref, watch } from 'vue'

enableAutoUnmount(afterEach)
import {
  resetConversationLoading,
  setConversationLoading
} from '~/modules/conversation/useConversationLoading'
import { useProjectStore } from '~/stores/projects'

import { omniPanelShowEvent } from '../../../../shared/events/omni-panel'
import ShellConversationList from './ShellConversationList.vue'
import ShellSidebar from './ShellSidebar.vue'
import { resetConversationActivity, useConversationActivity } from './useConversationActivity'
import { resetConversationMru, useConversationMru } from './useConversationMru'

const transportSendMock = vi.hoisted(() => vi.fn())
const transportOnMock = vi.hoisted(() => vi.fn())
const pushMock = vi.hoisted(() => vi.fn())
const routeState = vi.hoisted(() => ({
  path: '/home',
  params: {} as Record<string, string>
}))
const historyHolder = vi.hoisted(() => ({
  conversations: undefined as Ref<ConversationRecord[]> | undefined,
  loading: undefined as Ref<boolean> | undefined
}))
/** Reactive like the real settings store, so a folder toggle re-renders and survives a remount. */
const settingsHolder = vi.hoisted(() => ({
  appSetting: undefined as Record<string, unknown> | undefined
}))
const sidebarHolder = vi.hoisted(() => ({
  collapsed: undefined as Ref<boolean> | undefined
}))
/** Hoisted so `mockClear` is typed on the mock, not on a plain Pinia-shaped function. */
const historyRefreshMock = vi.hoisted(() => vi.fn(async () => undefined))
const historyRemoveMock = vi.hoisted(() => vi.fn(async () => undefined))
const listState = vi.hoisted(() => ({
  projects: [] as ProjectRecord[],
  sessions: [] as LocalAiCliSessionSummary[],
  picked: null as ProjectRecord | null,
  discoveryResult: { discovered: 0, skipped: 0, incomplete: false },
  discoveryError: null as Error | null,
  discoveryRows: [] as LocalAiCliSessionSummary[],
  /** What `status.get` answers: a status, `undefined` (a channel error reply) or a rejection. */
  agentStatus: undefined as LocalAiCliStatus | undefined,
  agentStatusError: null as Error | null,
  /** When set, `status.get` waits on this before answering, to hold a read in flight. */
  agentStatusGate: null as Promise<void> | null
}))

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn()
}))

vi.mock('vue-sonner', () => ({ toast: toastMock }))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    send: transportSendMock,
    on: transportOnMock,
    stream: vi.fn()
  })
}))

vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => ({ push: pushMock })
}))

vi.mock('vue-i18n', () => ({
  // Keys as labels: assertions target behaviour, not translated prose.
  useI18n: () => ({ t: (key: string) => key })
}))

vi.mock('@talex-touch/tuffex/skeleton', () => ({
  TxSkeleton: defineComponent({
    name: 'TxSkeleton',
    props: {
      width: { type: [Number, String], default: undefined },
      height: { type: [Number, String], default: undefined },
      radius: { type: [Number, String], default: undefined },
      lines: { type: Number, default: undefined },
      gap: { type: Number, default: undefined }
    },
    setup() {
      return () => h('div', { class: 'tx-skeleton' })
    }
  }),
  TxRowSkeleton: {
    name: 'TxRowSkeleton',
    render() {
      return h('div', { class: 'tx-row-skeleton' })
    }
  }
}))

/**
 * The real dropdown only renders its items while open. Rendering the slots eagerly keeps the
 * assertions about *which* actions exist independent of popover mechanics.
 *
 * What it keeps is the order a choice runs in: the item emits `select`, then closes its menu, as
 * TxDropdownItem does. The close is played at its worst — a tick after the change, the way the real
 * menu focuses its first item on open, focus goes back to the trigger as the ARIA menu pattern asks
 * (TxDropdownMenu does not do this today) — so a field focused as soon as a choice renders it would
 * lose the focus again.
 */
vi.mock('@talex-touch/tuffex/dropdown-menu', () => {
  const closeMenu = Symbol('close-menu')
  return {
    TxDropdownMenu: defineComponent({
      name: 'TxDropdownMenu',
      props: {
        modelValue: { type: Boolean, default: false },
        placement: { type: String, default: undefined }
      },
      emits: ['update:modelValue'],
      setup(props, { slots, emit }) {
        const trigger = ref<HTMLElement | null>(null)
        provide(closeMenu, () => emit('update:modelValue', false))
        watch(
          () => props.modelValue,
          (open, wasOpen) => {
            if (wasOpen && !open) {
              void nextTick(() => trigger.value?.querySelector('button')?.focus())
            }
          }
        )
        return () =>
          h('div', { class: 'tx-dropdown' }, [
            h(
              'span',
              { ref: trigger, onClick: () => emit('update:modelValue', !props.modelValue) },
              slots.trigger?.()
            ),
            slots.default?.()
          ])
      }
    }),
    TxDropdownItem: defineComponent({
      name: 'TxDropdownItem',
      props: {
        disabled: { type: Boolean, default: false },
        danger: { type: Boolean, default: false }
      },
      emits: ['select'],
      setup(props, { slots, emit }) {
        const close = inject<(() => void) | null>(closeMenu, null)
        return () =>
          h(
            'button',
            {
              type: 'button',
              class: 'tx-dropdown-item',
              disabled: props.disabled,
              onClick: () => {
                if (props.disabled) return
                emit('select')
                close?.()
              }
            },
            [slots.default?.(), slots.right?.()]
          )
      }
    }),
    /**
     * The nested panel is rendered eagerly too, under its trigger row. Its items inject the root
     * menu's close, as TxDropdownSubmenu's do, so choosing one closes the whole menu.
     */
    TxDropdownSubmenu: defineComponent({
      name: 'TxDropdownSubmenu',
      props: {
        disabled: { type: Boolean, default: false },
        minWidth: { type: Number, default: undefined }
      },
      setup(props, { slots }) {
        return () =>
          h('div', { class: 'tx-dropdown-submenu' }, [
            h(
              'button',
              {
                type: 'button',
                class: 'tx-dropdown-submenu__trigger',
                'aria-haspopup': 'menu',
                disabled: props.disabled
              },
              slots.default?.()
            ),
            h('div', { class: 'tx-dropdown-submenu__panel', role: 'menu' }, slots.menu?.())
          ])
      }
    })
  }
})
interface DialogButtonStub {
  content: string
  type: string
  onClick?: () => boolean
}

vi.mock('@talex-touch/tuffex/dialog', () => ({
  TxBottomDialog: defineComponent({
    name: 'TxBottomDialog',
    props: {
      title: { type: String, default: '' },
      message: { type: String, default: '' },
      btns: { type: Array as () => DialogButtonStub[], default: () => [] },
      close: { type: Function, default: () => {} }
    },
    setup(props) {
      return () =>
        h('div', { class: 'tx-bottom-dialog' }, [
          h('span', { class: 'dialog-title' }, props.title),
          h('span', { class: 'dialog-message' }, props.message),
          props.btns.map((btn) =>
            h(
              'button',
              {
                class: `dialog-btn-${btn.type}`,
                onClick: () => {
                  if (btn.onClick?.() !== false) props.close?.()
                }
              },
              btn.content
            )
          )
        ])
    }
  })
}))

vi.mock('~/modules/conversation/useConversationHistory', () => {
  historyHolder.conversations = ref<ConversationRecord[]>([])
  historyHolder.loading = ref(false)
  return {
    useConversationHistory: () => ({
      conversations: historyHolder.conversations,
      loading: historyHolder.loading,
      refresh: historyRefreshMock,
      remove: historyRemoveMock,
      load: vi.fn(async () => null),
      persist: vi.fn(async () => undefined)
    })
  }
})

// ShellSidebar pulls these in; the behaviour under test does not need their chrome.
vi.mock('./ShellChromeBar.vue', () => ({
  default: defineComponent({
    name: 'ShellChromeBar',
    setup() {
      return () => null
    }
  })
}))
vi.mock('./ShellSearchEntry.vue', () => ({
  default: defineComponent({
    name: 'ShellSearchEntry',
    props: {
      placeholder: { type: String, default: undefined },
      kbd: { type: String, default: undefined }
    },
    emits: ['activate'],
    setup() {
      return () => h('div', { class: 'shell-search-entry' })
    }
  })
}))
vi.mock('./ShellNavGroup.vue', () => ({ default: defineComponent({ name: 'ShellNavGroup' }) }))
vi.mock('./ShellBackRow.vue', () => ({ default: defineComponent({ name: 'ShellBackRow' }) }))
vi.mock('./ShellHerdrSpace.vue', () => ({
  default: {
    name: 'ShellHerdrSpace',
    template: '<div class="ShellHerdrSpace-Stub" data-testid="herdr-space-stub" />'
  }
}))

vi.mock('~/modules/layout/useShellSidebar', () => {
  sidebarHolder.collapsed = ref(false)
  return {
    useShellSidebar: () => ({
      collapsed: sidebarHolder.collapsed,
      isDragging: ref(false),
      startDrag: vi.fn()
    })
  }
})

vi.mock('~/modules/settings/categories', () => ({
  groupedSettingNavigation: () => []
}))

vi.mock('~/modules/storage/app-storage', async () => {
  const vue = await vi.importActual<typeof import('vue')>('vue')
  settingsHolder.appSetting = vue.reactive({})
  return { appSetting: settingsHolder.appSetting }
})

vi.mock('~/modules/hooks/env-hooks', () => ({
  useEnv: () => ({ packageJson: ref({ version: '1.2.3' }) })
}))

vi.mock('~/modules/platform/renderer-platform', () => ({
  useRendererPlatform: () => ({ isMac: ref(true) })
}))

function project(overrides: Partial<ProjectRecord> & Pick<ProjectRecord, 'id'>): ProjectRecord {
  return {
    rootPath: `/work/${overrides.id}`,
    name: overrides.id,
    pinned: false,
    archived: false,
    createdAt: 1,
    updatedAt: 1,
    lastOpenedAt: 1,
    ...overrides
  }
}

function conversation(
  overrides: Partial<ConversationRecord> & Pick<ConversationRecord, 'id'>
): ConversationRecord {
  return {
    title: overrides.id,
    projectId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function session(
  overrides: Partial<LocalAiCliSessionSummary> & Pick<LocalAiCliSessionSummary, 'sessionRef'>
): LocalAiCliSessionSummary {
  return {
    projectId: null,
    provider: 'pi',
    title: overrides.sessionRef,
    state: 'available',
    origin: 'tuff',
    createdAt: 1,
    updatedAt: 1,
    lastSeenAt: 1,
    ...overrides
  }
}

function settings(): Record<string, unknown> {
  return settingsHolder.appSetting!
}

/** One CLI as the main process reports it: installed, switched on, able to run a task. */
function agent(
  id: LocalAiCliProviderId,
  overrides: Partial<LocalAiCliProviderStatus> = {}
): LocalAiCliProviderStatus {
  return {
    id,
    label: id,
    enabled: true,
    installed: true,
    version: '1.0.0',
    capabilities: {
      taskRead: true,
      taskWriteApproval: true,
      terminalRead: true,
      terminalWriteApproval: false,
      taskResume: true,
      terminalResume: true
    },
    ...overrides
  }
}

function agentStatus(
  providers: LocalAiCliProviderStatus[],
  overrides: Partial<LocalAiCliStatus> = {}
): LocalAiCliStatus {
  return { betaAvailable: true, enabled: true, defaultProvider: null, providers, ...overrides }
}

/** Opens folders the way a previous session would have left them. */
function seedExpanded(...projectIds: string[]): void {
  settings().shell = { sidebarWidth: 260, sidebarCollapsed: false, expandedProjectIds: projectIds }
}

function storedExpandedIds(): unknown {
  return (settings().shell as { expandedProjectIds?: unknown } | undefined)?.expandedProjectIds
}

async function mountList(): Promise<VueWrapper> {
  const wrapper = mount(ShellConversationList, {
    global: { plugins: [createPinia()] }
  })
  await flushPromises()
  return wrapper
}

/**
 * The sidebar, with the real conversation list inside when `withList` is set — the single-highlight
 * rule spans sidebar navigation and the folder and conversation rows, so only the two together
 * can show it holds.
 */
async function mountSidebar(
  options: { withList?: boolean; activeProjectId?: string | null } = {}
): Promise<VueWrapper> {
  const wrapper = mount(ShellSidebar, {
    global: {
      plugins: [createPinia()],
      stubs: options.withList ? {} : { ShellConversationList: true }
    }
  })
  if (options.activeProjectId !== undefined) {
    useProjectStore().setActiveProjectId(options.activeProjectId)
  }
  await flushPromises()
  return wrapper
}

function sidebarNav(wrapper: VueWrapper, label: string) {
  const button = wrapper.findAll('button').find((item) => item.attributes('title') === label)
  if (!button) throw new Error(`Missing sidebar nav item: ${label}`)
  return button
}

function folderNamed(wrapper: VueWrapper, projectId: string): DOMWrapper<Element> {
  const folder = wrapper
    .findAll('.ShellProjectFolder')
    .find((item) => item.find('.ShellProjectFolder-Name').text() === projectId)
  if (!folder) throw new Error(`Missing project folder: ${projectId}`)
  return folder
}

function isExpanded(folder: DOMWrapper<Element>): boolean {
  return folder.find('.ShellProjectFolder-Toggle').attributes('aria-expanded') === 'true'
}

/** Every element the sidebar marks as the current page, by its visible text. */
function currentRows(wrapper: VueWrapper): string[] {
  return wrapper.findAll('[aria-current="page"]').map((item) => item.text())
}

function sentCalls(event: unknown) {
  return transportSendMock.mock.calls.filter(([sent]) => sent === event)
}

function discoverItem(wrapper: VueWrapper) {
  const item = wrapper
    .findAll('.tx-dropdown-item')
    .find((candidate) => candidate.text() === 'shell.projects.adoptSessions')
  if (!item) throw new Error('Missing Adopt Local Sessions action')
  return item
}

function menuItem(scope: DOMWrapper<Element>, label: string): DOMWrapper<HTMLElement> {
  const item = scope
    .findAll<HTMLElement>('.tx-dropdown-item')
    .find((candidate) => candidate.text() === label)
  if (!item) throw new Error(`Missing menu item: ${label}`)
  return item
}

/** Presses a key in `field` and reports whether the field claimed it. */
function pressKey(field: DOMWrapper<Element>, init: KeyboardEventInit): boolean {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  field.element.dispatchEvent(event)
  return event.defaultPrevented
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

beforeEach(() => {
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn()
      }))
    })
  }
  routeState.path = '/home'
  routeState.params = {}
  pushMock.mockReset()
  transportSendMock.mockReset()
  transportOnMock.mockReset()
  listState.projects = []
  listState.sessions = []
  listState.picked = null
  listState.discoveryResult = { discovered: 0, skipped: 0, incomplete: false }
  listState.discoveryError = null
  listState.discoveryRows = []
  listState.agentStatus = agentStatus([agent('pi'), agent('codex')])
  listState.agentStatusError = null
  listState.agentStatusGate = null
  toastMock.success.mockReset()
  toastMock.warning.mockReset()
  toastMock.error.mockReset()
  toastMock.info.mockReset()
  historyHolder.conversations!.value = []
  historyHolder.loading!.value = false
  historyRefreshMock.mockClear()
  historyRemoveMock.mockClear()
  sidebarHolder.collapsed!.value = false
  resetConversationLoading()
  resetConversationActivity()
  resetConversationMru()
  for (const key of Object.keys(settings())) delete settings()[key]

  transportOnMock.mockReturnValue(() => undefined)
  transportSendMock.mockImplementation(async (event: unknown, payload?: unknown) => {
    if (event === ProjectEvents.list) return listState.projects
    if (event === ProjectEvents.rename) {
      const { id, name } = payload as { id: string; name: string }
      listState.projects = listState.projects.map((item) =>
        item.id === id ? { ...item, name } : item
      )
      return listState.projects.find((item) => item.id === id)
    }
    if (event === LocalAiCliEvents.session.list) return listState.sessions
    if (event === ProjectEvents.selectDirectory) return listState.picked
    if (event === LocalAiCliEvents.session.discover) {
      if (listState.discoveryError) throw listState.discoveryError
      listState.sessions = [...listState.sessions, ...listState.discoveryRows]
      return listState.discoveryResult
    }
    if (event === LocalAiCliEvents.session.forget) return { forgotten: true }
    if (event === LocalAiCliEvents.status.get) {
      if (listState.agentStatusGate) await listState.agentStatusGate
      if (listState.agentStatusError) throw listState.agentStatusError
      return listState.agentStatus
    }
    if (event === omniPanelShowEvent) return undefined
    throw new Error('Unexpected transport event from the shell sidebar')
  })
})

describe('shellConversationList session rows', () => {
  it('opens only the available session with its opaque refs and blocks missing or conflicting ones', async () => {
    listState.projects = [project({ id: 'p1' })]
    listState.sessions = [
      session({ sessionRef: 'ref-ok', projectId: 'p1', title: 'available' }),
      session({ sessionRef: 'ref-missing', projectId: 'p1', title: 'missing', state: 'missing' }),
      session({ sessionRef: 'ref-conflict', projectId: 'p1', title: 'conflict', state: 'conflict' })
    ]
    seedExpanded('p1')
    const wrapper = await mountList()

    const rows = wrapper.findAll('.ShellProjectRows-Session')
    expect(rows).toHaveLength(3)
    const rowNamed = (title: string) => {
      const row = rows.find((item) => item.text().includes(title))
      if (!row) throw new Error(`Missing session row: ${title}`)
      return row
    }

    expect(rowNamed('available').attributes('disabled')).toBeUndefined()
    expect(rowNamed('missing').attributes('disabled')).toBeDefined()
    expect(rowNamed('conflict').attributes('disabled')).toBeDefined()

    await rowNamed('available').trigger('click')

    expect(
      transportSendMock.mock.calls
        .filter(([event]) => event === omniPanelShowEvent)
        .map(([, payload]) => payload)
    ).toEqual([
      {
        captureSelection: false,
        source: 'project-local-ai',
        localAi: { projectId: 'p1', sessionRef: 'ref-ok', provider: 'pi' }
      }
    ])

    transportSendMock.mockClear()
    await rowNamed('missing').trigger('click')
    await rowNamed('conflict').trigger('click')
    expect(transportSendMock.mock.calls.filter(([event]) => event === omniPanelShowEvent)).toEqual(
      []
    )
  })

  it('forgets only the stored pointer, never reaching for the provider task or terminal', async () => {
    listState.projects = [project({ id: 'p1' })]
    listState.sessions = [session({ sessionRef: 'ref-ok', projectId: 'p1' })]
    seedExpanded('p1')
    const wrapper = await mountList()

    const forget = wrapper
      .findAll('.tx-dropdown-item')
      .find((item) => item.text() === 'shell.projects.forgetPointer')
    if (!forget) throw new Error('Missing Forget Pointer action')
    await forget.trigger('click')
    await flushPromises()

    expect(transportSendMock).toHaveBeenCalledWith(LocalAiCliEvents.session.forget, {
      sessionRef: 'ref-ok'
    })
    const sentEvents = transportSendMock.mock.calls.map(([event]) => event)
    expect(sentEvents).not.toContain(LocalAiCliEvents.task.stream)
    expect(sentEvents).not.toContain(LocalAiCliEvents.terminal.create)
  })
})

describe('shellConversationList project folders', () => {
  it('starts a project conversation from the name without touching the folder', async () => {
    listState.projects = [project({ id: 'p1', name: 'Clickable Project' })]
    const wrapper = await mountList()
    const store = useProjectStore()

    const name = wrapper.find('.ShellProjectFolder-Name')
    expect(name.text()).toBe('Clickable Project')

    await name.trigger('click')
    await flushPromises()

    expect(store.pendingProjectId).toBe('p1')
    expect(store.activeProjectId).toBe('p1')
    expect(pushMock).toHaveBeenCalledWith('/home')
  })

  it('folds and unfolds from the toggle alone, without navigating', async () => {
    listState.projects = [project({ id: 'p1' })]
    historyHolder.conversations!.value = [conversation({ id: 'c1', projectId: 'p1' })]
    const wrapper = await mountList()
    const store = useProjectStore()
    const toggle = wrapper.find('.ShellProjectFolder-Toggle')

    expect(toggle.element.tagName).toBe('BUTTON')
    expect(toggle.attributes('aria-label')).toBe('shell.projects.expand')

    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(toggle.attributes('aria-label')).toBe('shell.projects.collapse')
    expect(wrapper.find('.ShellProjectFolder-Children').text()).toContain('c1')

    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('.ShellProjectFolder-Children').exists()).toBe(false)

    expect(pushMock).not.toHaveBeenCalled()
    expect(store.pendingProjectId).toBeUndefined()
    expect(store.activeProjectId).toBeNull()
  })

  it('reaches toggle, name, add and more actions in that order from the keyboard', async () => {
    listState.projects = [project({ id: 'p1' })]
    const wrapper = await mountList()

    const focusable = wrapper
      .find('.ShellProjectFolder-Row')
      .findAll('button, input')
      .filter((item) => item.attributes('tabindex') !== '-1')
      .slice(0, 4)
      .map((item) => item.classes()[0])

    expect(focusable).toEqual([
      'ShellProjectFolder-Toggle',
      'ShellProjectFolder-Name',
      'ShellProjectFolder-Add',
      'ShellProjectFolder-More'
    ])
  })

  it('shows a + button before the ⋯ menu on the folder row and starts a new chat from either', async () => {
    listState.projects = [project({ id: 'p1' })]
    const wrapper = await mountList()
    const store = useProjectStore()
    const row = wrapper.find('.ShellProjectFolder-Row')

    const iconButtons = row
      .findAll('button')
      .filter((item) => item.text() === '')
      .map((item) => item.classes()[0])
    expect(iconButtons).toEqual([
      'ShellProjectFolder-Toggle',
      'ShellProjectFolder-Add',
      'ShellProjectFolder-More'
    ])

    const add = row.find('.ShellProjectFolder-Add')
    expect(add.attributes('type')).toBe('button')
    expect(add.attributes('aria-label')).toBe('shell.projects.newChat')
    expect(add.attributes('title')).toBe('shell.projects.newChat')
    expect(add.find('.i-ri-add-line').exists()).toBe(true)

    await add.trigger('click')
    await flushPromises()

    expect(store.pendingProjectId).toBe('p1')
    expect(store.activeProjectId).toBe('p1')
    expect(pushMock).toHaveBeenCalledWith('/home')

    pushMock.mockClear()
    store.setActiveProjectId(null)
    await menuItem(row, 'shell.projects.newChat').trigger('click')
    await flushPromises()

    expect(store.pendingProjectId).toBe('p1')
    expect(pushMock).toHaveBeenCalledWith('/home')
  })

  it('sorts the ⋯ menu into Chats, Local Agents and Project, named for screen readers only', async () => {
    listState.projects = [project({ id: 'p1' })]
    const wrapper = await mountList()
    const row = wrapper.find('.ShellProjectFolder-Row')

    // The menu body, in order, after its trigger: three groups with a divider between each pair.
    const menu = row.find('.tx-dropdown').element
    expect(Array.from(menu.children, (child) => child.className).slice(1)).toEqual([
      'ShellProjectFolder-MenuGroup',
      'ShellProjectFolder-MenuDivider',
      'ShellProjectFolder-MenuGroup',
      'ShellProjectFolder-MenuDivider',
      'ShellProjectFolder-MenuGroup'
    ])
    expect(
      row.findAll('.ShellProjectFolder-MenuDivider').map((item) => item.attributes('role'))
    ).toEqual(['separator', 'separator'])

    const groups = row.findAll('.ShellProjectFolder-MenuGroup')
    const headings = [
      'shell.projects.chats',
      'shell.projects.groupLocalAgents',
      'shell.projects.groupProject'
    ]
    expect(groups.map((group) => group.attributes('role'))).toEqual(['group', 'group', 'group'])
    expect(groups.map((group) => group.attributes('aria-label'))).toEqual(headings)
    // No visible heading: each row leads with its icon instead, and the group's name is only
    // announced — a heading repeated what its rows already said.
    expect(row.find('.ShellProjectFolder-MenuLabel').exists()).toBe(false)
    for (const heading of headings) expect(row.text()).not.toContain(heading)

    const actions = groups.map((group) =>
      group
        .findAll('.tx-dropdown-item, .tx-dropdown-submenu__trigger')
        .filter((item) => !item.element.closest('.tx-dropdown-submenu__panel'))
        .map((item) => item.text())
    )
    expect(actions).toEqual([
      ['shell.projects.newChat'],
      ['shell.projects.openInLocalAgent', 'shell.projects.adoptSessions'],
      ['shell.projects.rename', 'shell.projects.pin', 'shell.projects.archive']
    ])
    // The retired flat labels are gone; adopting says what it does in its hint, which sits on the
    // label because the real item's root takes `title` as a prop and would swallow it.
    expect(row.text()).not.toContain('shell.projects.runLocalAgent')
    expect(row.text()).not.toContain('shell.projects.discoverSessions')
    const adopt = menuItem(row, 'shell.projects.adoptSessions')
    expect(adopt.attributes('title')).toBeUndefined()
    expect(adopt.find('span[title]').attributes('title')).toBe('shell.projects.adoptSessionsHint')
  })

  it('shows a muted line, not a button, inside an open project with nothing in it', async () => {
    listState.projects = [project({ id: 'p1', name: 'Empty Project' })]
    seedExpanded('p1')
    const wrapper = await mountList()

    const children = wrapper.find('.ShellProjectFolder-Children')
    expect(children.find('.ShellProjectFolder-Empty').text()).toBe('shell.projects.empty')
    expect(children.findAll('button')).toHaveLength(0)
  })

  it('starts every folder closed', async () => {
    listState.projects = [project({ id: 'p1' }), project({ id: 'p2' })]
    historyHolder.conversations!.value = [conversation({ id: 'c1', projectId: 'p1' })]
    const wrapper = await mountList()

    expect(isExpanded(folderNamed(wrapper, 'p1'))).toBe(false)
    expect(isExpanded(folderNamed(wrapper, 'p2'))).toBe(false)
    expect(wrapper.find('.ShellProjectFolder-Children').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('c1')
  })

  it('opens the folder of the project that becomes current', async () => {
    listState.projects = [project({ id: 'p1' }), project({ id: 'p2' })]
    const wrapper = await mountList()

    useProjectStore().setActiveProjectId('p2')
    await nextTick()

    expect(isExpanded(folderNamed(wrapper, 'p2'))).toBe(true)
    expect(isExpanded(folderNamed(wrapper, 'p1'))).toBe(false)
    expect(storedExpandedIds()).toEqual(['p2'])
  })

  it('remembers a hand-opened folder in the shell settings across a remount', async () => {
    listState.projects = [project({ id: 'p1' }), project({ id: 'p2' })]
    const first = await mountList()

    await folderNamed(first, 'p1').find('.ShellProjectFolder-Toggle').trigger('click')
    expect(storedExpandedIds()).toEqual(['p1'])
    first.unmount()

    const second = await mountList()
    expect(isExpanded(folderNamed(second, 'p1'))).toBe(true)
    expect(isExpanded(folderNamed(second, 'p2'))).toBe(false)
  })

  it('forgets folders whose project no longer exists once the projects load', async () => {
    listState.projects = [project({ id: 'p1' })]
    seedExpanded('p1', 'deleted')
    const wrapper = await mountList()

    expect(storedExpandedIds()).toEqual(['p1'])
    expect(isExpanded(folderNamed(wrapper, 'p1'))).toBe(true)
  })
})

describe('shellConversationList project rename', () => {
  it('leaves Enter and Escape to an IME mid-composition, then saves on a plain Enter', async () => {
    listState.projects = [project({ id: 'p1', name: 'Old' })]
    const wrapper = await mountList()

    await menuItem(folderNamed(wrapper, 'Old'), 'shell.projects.rename').trigger('click')
    const field = wrapper.find('input.ShellProjectFolder-Rename')
    await field.setValue('新名')

    // Picking a candidate, closing the candidate list, and the Enter an engine that ends the
    // composition first still marks with keyCode 229: none is the field's, so none is claimed.
    expect(pressKey(field, { key: 'Enter', isComposing: true })).toBe(false)
    expect(pressKey(field, { key: 'Escape', isComposing: true })).toBe(false)
    expect(pressKey(field, { key: 'Enter', keyCode: 229 })).toBe(false)
    await flushPromises()

    expect(sentCalls(ProjectEvents.rename)).toEqual([])
    expect(wrapper.find('input.ShellProjectFolder-Rename').exists()).toBe(true)

    expect(pressKey(field, { key: 'Enter' })).toBe(true)
    await flushPromises()

    expect(sentCalls(ProjectEvents.rename)).toEqual([
      [ProjectEvents.rename, { id: 'p1', name: '新名' }]
    ])
    expect(wrapper.find('input.ShellProjectFolder-Rename').exists()).toBe(false)
    expect(folderNamed(wrapper, '新名').exists()).toBe(true)
  })

  it('abandons the rename on a plain Escape', async () => {
    listState.projects = [project({ id: 'p1', name: 'Old' })]
    const wrapper = await mountList()

    await menuItem(folderNamed(wrapper, 'Old'), 'shell.projects.rename').trigger('click')
    const field = wrapper.find('input.ShellProjectFolder-Rename')
    await field.setValue('Discarded')

    expect(pressKey(field, { key: 'Escape' })).toBe(true)
    await flushPromises()

    expect(sentCalls(ProjectEvents.rename)).toEqual([])
    expect(wrapper.find('input.ShellProjectFolder-Rename').exists()).toBe(false)
    expect(folderNamed(wrapper, 'Old').exists()).toBe(true)
  })

  it('focuses the field with the name selected once the menu has handed focus back', async () => {
    listState.projects = [project({ id: 'p1', name: 'Old Name' })]
    const wrapper = mount(ShellConversationList, {
      attachTo: document.body,
      global: { plugins: [createPinia()] }
    })
    await flushPromises()
    const focused: string[] = []
    const recordFocus = (event: FocusEvent): void => {
      focused.push((event.target as Element).className)
    }
    document.addEventListener('focusin', recordFocus)

    try {
      const folder = folderNamed(wrapper, 'Old Name')
      await folder.find('.ShellProjectFolder-More').trigger('click')
      const rename = menuItem(folder, 'shell.projects.rename')
      // A pointer's mousedown focuses the item before its click lands.
      rename.element.focus()
      await rename.trigger('click')
      await flushPromises()
      await nextFrame()

      const field = wrapper.find<HTMLInputElement>('input.ShellProjectFolder-Rename').element
      expect(document.activeElement).toBe(field)
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, 'Old Name'.length])
      // The menu did take focus back to its trigger; the field took it after that.
      expect(focused).toEqual([
        'tx-dropdown-item',
        'ShellProjectFolder-More',
        'ShellProjectFolder-Rename'
      ])
    } finally {
      document.removeEventListener('focusin', recordFocus)
      wrapper.unmount()
    }
  })
})

describe('shellConversationList sections', () => {
  it('lists Spaces, then the archived toggle', async () => {
    listState.projects = [project({ id: 'p1' }), project({ id: 'filed', archived: true })]
    historyHolder.conversations!.value = [conversation({ id: 'hi' })]
    const wrapper = await mountList()

    const scrollArea =
      wrapper.find('.tx-edge-fade-mask__viewport').element ?? wrapper.find('nav').element
    const sections = Array.from(scrollArea.children).map((section) => section.className)
    expect(sections).toEqual([
      'ShellConversationList-Section ShellConversationList-Section--spaces',
      'ShellConversationList-Archived'
    ])
    const titles = wrapper.findAll('.ShellConversationList-SectionTitle').map((item) => item.text())
    expect(titles).toEqual(['shell.spaces.title'])
    expect(wrapper.find('.ShellTemporarySpace-Name').text()).toBe('shell.spaces.temporary')
    expect(wrapper.find('.ShellTemporarySpace-Children').text()).toContain('hi')
    expect(
      wrapper
        .find('.ShellConversationList-Section--spaces [data-testid="herdr-space-stub"]')
        .exists()
    ).toBe(true)
  })

  it('hides Herdr Space from Spaces when herdrRuntime beta feature is disabled', async () => {
    settings().betaFeatures = { herdrRuntime: false }
    try {
      listState.projects = [project({ id: 'p1' })]
      const wrapper = await mountList()

      expect(wrapper.find('[data-testid="herdr-space-stub"]').exists()).toBe(false)
    } finally {
      delete settings().betaFeatures
    }
  })

  it('keeps the Spaces title, its actions, and a folder offer when there are no projects', async () => {
    listState.picked = project({ id: 'p1', name: 'Picked' })
    const wrapper = await mountList()
    const store = useProjectStore()

    const spacesSection = wrapper.find('.ShellConversationList-Section--spaces')
    expect(spacesSection.find('.ShellConversationList-SectionTitle').text()).toBe(
      'shell.spaces.title'
    )
    expect(spacesSection.find('.ShellConversationList-SectionAction').exists()).toBe(true)
    expect(wrapper.find('.ShellTemporarySpace').exists()).toBe(false)

    const offer = spacesSection.find('.ShellConversationList-NewFromFolder')
    expect(offer.text()).toBe('shell.projects.newFromFolder')
    await offer.trigger('click')
    await flushPromises()

    expect(sentCalls(ProjectEvents.selectDirectory)).toHaveLength(1)
    expect(store.pendingProjectId).toBe('p1')
    expect(pushMock).toHaveBeenCalledWith('/home')
  })

  it('drops the folder offer once a project exists', async () => {
    listState.projects = [project({ id: 'p1' })]
    const wrapper = await mountList()

    expect(wrapper.find('.ShellConversationList-NewFromFolder').exists()).toBe(false)
  })
})

describe('shellConversationList loading skeleton', () => {
  it("stands in for the Projects section in that section's own boxes", async () => {
    let finishHistory = (): void => {}
    historyRefreshMock.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          finishHistory = () => resolve(undefined)
        })
    )
    const wrapper = await mountList()

    const skeleton = wrapper.find('.ShellConversationList-Skeleton')
    expect(skeleton.attributes('aria-hidden')).toBe('true')
    // The loaded list's section and header containers, so their metrics cannot drift apart; where
    // the rows' height comes from is held to the loaded rows' by ShellConversationList.geometry.test.ts.
    expect(skeleton.classes()).toContain('ShellConversationList-Section')
    expect(Array.from(skeleton.element.children, (child) => child.className)).toEqual([
      'ShellConversationList-SectionHeader',
      'ShellConversationList-SkeletonRow',
      'ShellConversationList-SkeletonRow',
      'ShellConversationList-SkeletonRow'
    ])
    // Each row: a square the size of a row icon, in the icon column, then the name column with the
    // bar in it — one line of the name's type, which is what makes a loaded row as tall as it is.
    for (const row of skeleton.findAll('.ShellConversationList-SkeletonRow')) {
      expect(Array.from(row.element.children, (child) => child.className)).toEqual([
        'tx-skeleton',
        'ShellConversationList-SkeletonName'
      ])
      const placeholders = row.findAllComponents({ name: 'TxSkeleton' })
      expect(placeholders).toHaveLength(2)
      expect(placeholders[0]!.props()).toMatchObject({
        width: 'var(--shell-row-icon)',
        height: 'var(--shell-row-icon)'
      })
      expect(row.find('.ShellConversationList-SkeletonName > .tx-skeleton').exists()).toBe(true)
    }

    finishHistory()
    await flushPromises()

    expect(wrapper.find('.ShellConversationList-Skeleton').exists()).toBe(false)
    const spacesSection = wrapper.find('.ShellConversationList-Section--spaces').element
    expect(spacesSection.firstElementChild?.className).toBe('ShellConversationList-SectionHeader')
  })
})

describe('shellConversationList archived projects', () => {
  it('stays collapsed, then offers only unarchive and refuses to dispatch', async () => {
    listState.projects = [
      project({ id: 'live', name: 'Live' }),
      project({ id: 'filed', name: 'Filed', archived: true })
    ]
    listState.sessions = [session({ sessionRef: 'ref-old', projectId: 'filed', title: 'old work' })]
    historyHolder.conversations!.value = [
      conversation({ id: 'c-filed', projectId: 'filed', updatedAt: 5 })
    ]
    const wrapper = await mountList()

    expect(wrapper.find('.ShellConversationList-ArchivedBody').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('old work')

    await wrapper.find('.ShellConversationList-ArchivedToggle').trigger('click')
    const body = wrapper.find('.ShellConversationList-ArchivedBody')
    expect(body.exists()).toBe(true)

    const header = body.find('.ShellProjectFolder-Row')
    expect(header.find('.ShellProjectFolder-Toggle').element.tagName).toBe('SPAN')
    expect(header.find('.ShellProjectFolder-Name').element.tagName).toBe('SPAN')
    expect(header.find('.ShellProjectFolder-Add').exists()).toBe(false)
    expect(header.findAll('.tx-dropdown-item').map((item) => item.text())).toEqual([
      'shell.projects.unarchive'
    ])
    const bodyActions = body.findAll('.tx-dropdown-item').map((item) => item.text())
    expect(bodyActions).not.toContain('shell.projects.newChat')
    expect(body.find('.tx-dropdown-submenu').exists()).toBe(false)
    expect(body.text()).not.toContain('shell.projects.openInLocalAgent')

    const archivedSession = body.find('.ShellProjectRows-Session')
    expect(archivedSession.attributes('disabled')).toBeDefined()
    const continueAction = body
      .findAll('.tx-dropdown-item')
      .find((item) => item.text() === 'shell.projects.continue')
    expect(continueAction?.attributes('disabled')).toBeDefined()

    await archivedSession.trigger('click')
    expect(transportSendMock.mock.calls.filter(([event]) => event === omniPanelShowEvent)).toEqual(
      []
    )
  })
})

describe('shell sidebar single current row', () => {
  beforeEach(() => {
    listState.projects = [project({ id: 'talex-touch' })]
    historyHolder.conversations!.value = [
      conversation({ id: 'hi', updatedAt: 3 }),
      conversation({ id: 'in-project', projectId: 'talex-touch', updatedAt: 2 })
    ]
  })

  it('lights only the conversation row on a stored thread', async () => {
    routeState.path = '/home/c/in-project'
    routeState.params = { id: 'in-project' }
    const wrapper = await mountSidebar({ withList: true, activeProjectId: 'talex-touch' })

    expect(currentRows(wrapper)).toEqual(['in-project'])
    expect(folderNamed(wrapper, 'talex-touch').classes()).not.toContain('is-current')
  })

  it('lights only the project row, opened, on a blank conversation inside it', async () => {
    const wrapper = await mountSidebar({ withList: true, activeProjectId: 'talex-touch' })
    const folder = folderNamed(wrapper, 'talex-touch')

    expect(currentRows(wrapper)).toEqual(['talex-touch'])
    expect(folder.classes()).toContain('is-current')
    expect(isExpanded(folder)).toBe(true)
    expect(wrapper.find('.ShellTemporarySpace-Children').text()).toContain('hi')
    expect(wrapper.find('.ShellTemporarySpace').classes()).not.toContain('is-current')
  })

  it('lights only the temporary space row on a blank conversation outside every project', async () => {
    const wrapper = await mountSidebar({ withList: true, activeProjectId: null })
    const temp = wrapper.find('.ShellTemporarySpace')

    expect(currentRows(wrapper)).toEqual(['shell.spaces.temporary'])
    expect(temp.classes()).toContain('is-current')
    expect(folderNamed(wrapper, 'talex-touch').classes()).not.toContain('is-current')
  })

  it('leaves the project row alone on another page, where that page is current', async () => {
    routeState.path = '/store'
    const wrapper = await mountSidebar({ withList: true, activeProjectId: 'talex-touch' })

    expect(currentRows(wrapper)).toEqual(['shell.store'])
  })
})

describe('shellConversationList new project', () => {
  it('leaves the shell parked on Home when the folder picker is cancelled', async () => {
    listState.picked = null
    const wrapper = await mountList()
    const store = useProjectStore()

    const add = wrapper.find('.ShellConversationList-SectionAction[aria-label="shell.newProject"]')
    expect(add.attributes('aria-label')).toBe('shell.newProject')
    await add.trigger('click')
    await flushPromises()

    expect(sentCalls(ProjectEvents.selectDirectory)).toHaveLength(1)
    expect(store.pendingProjectId).toBeUndefined()
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('starts a blank Home conversation owned by the folder the user picked', async () => {
    listState.picked = project({ id: 'p1', name: 'Picked' })
    const wrapper = await mountList()
    const store = useProjectStore()

    await wrapper
      .find('.ShellConversationList-SectionAction[aria-label="shell.newProject"]')
      .trigger('click')
    await flushPromises()

    expect(store.pendingProjectId).toBe('p1')
    expect(store.consumePendingProjectId()).toBe('p1')
    expect(pushMock).toHaveBeenCalledWith('/home')
  })
})

describe('shellSidebar navigation', () => {
  it('moves New Project off the expanded nav and keeps it on the rail', async () => {
    const expanded = await mountSidebar()
    expect(
      expanded.findAll('button').filter((item) => item.attributes('title') === 'shell.newProject')
    ).toHaveLength(0)
    expanded.unmount()

    sidebarHolder.collapsed!.value = true
    listState.picked = project({ id: 'p1' })
    const rail = await mountSidebar()
    const store = useProjectStore()

    await sidebarNav(rail, 'shell.newProject').trigger('click')
    await flushPromises()

    expect(store.pendingProjectId).toBe('p1')
    expect(pushMock).toHaveBeenCalledWith('/home')
  })
})

describe('shellConversationList session discovery', () => {
  it('does not scan provider archives until the user asks for this project', async () => {
    listState.projects = [project({ id: 'p1' })]
    await mountList()

    expect(sentCalls(LocalAiCliEvents.session.discover)).toEqual([])
  })

  it('adopts discovered sessions for the requested project, refreshes rows, and reports the count', async () => {
    listState.projects = [project({ id: 'p1' })]
    listState.discoveryResult = { discovered: 1, skipped: 0, incomplete: false }
    listState.discoveryRows = [
      session({
        sessionRef: 'ref-adopted',
        projectId: 'p1',
        title: 'adopted',
        origin: 'discovered'
      })
    ]
    seedExpanded('p1')
    const wrapper = await mountList()
    const listCallsBefore = sentCalls(LocalAiCliEvents.session.list).length

    await discoverItem(wrapper).trigger('click')
    await flushPromises()

    expect(sentCalls(LocalAiCliEvents.session.discover)).toEqual([
      [LocalAiCliEvents.session.discover, { projectId: 'p1' }]
    ])
    expect(sentCalls(LocalAiCliEvents.session.list).length).toBeGreaterThan(listCallsBefore)
    expect(wrapper.text()).toContain('adopted')
    expect(toastMock.success).toHaveBeenCalledWith('shell.projects.discoveryComplete')
  })

  it('maps empty, bounded, and failed scans to distinct feedback without adding rows', async () => {
    const scenarios = [
      {
        result: { discovered: 0, skipped: 0, incomplete: false },
        method: 'info' as const,
        key: 'shell.projects.discoveryEmpty'
      },
      {
        result: { discovered: 3, skipped: 0, incomplete: true },
        method: 'warning' as const,
        key: 'shell.projects.discoveryPartial'
      }
    ]

    for (const scenario of scenarios) {
      toastMock.success.mockReset()
      toastMock.warning.mockReset()
      toastMock.error.mockReset()
      toastMock.info.mockReset()
      listState.projects = [project({ id: 'p1' })]
      listState.discoveryResult = scenario.result
      seedExpanded('p1')
      const wrapper = await mountList()

      await discoverItem(wrapper).trigger('click')
      await flushPromises()

      expect(toastMock[scenario.method]).toHaveBeenCalledWith(scenario.key)
      expect(wrapper.find('.ShellProjectFolder-Children').exists()).toBe(true)
      expect(wrapper.findAll('.ShellProjectRows-Session')).toHaveLength(0)
      wrapper.unmount()
    }

    toastMock.error.mockReset()
    listState.discoveryError = new Error('discovery failed')
    seedExpanded('p1')
    const wrapper = await mountList()

    await discoverItem(wrapper).trigger('click')
    await flushPromises()

    expect(toastMock.error).toHaveBeenCalledWith('shell.projects.discoveryFailed')
    expect(wrapper.find('.ShellProjectFolder-Children').exists()).toBe(true)
    expect(wrapper.findAll('.ShellProjectRows-Session')).toHaveLength(0)
  })
})

describe('shellConversationList open in local agent', () => {
  /** The agent submenu of a folder: its rows, and the note it shows while it has none. */
  function agentPanel(folder: DOMWrapper<Element>) {
    const panel = folder.find('.tx-dropdown-submenu__panel')
    return {
      rows: () => panel.findAll('.tx-dropdown-item'),
      note: () => panel.find('.ShellProjectFolder-MenuNote')
    }
  }

  function rowNamed(folder: DOMWrapper<Element>, label: string): DOMWrapper<Element> {
    const row = agentPanel(folder)
      .rows()
      .find((item) => item.find('.ShellProjectFolder-Agent').text() === label)
    if (!row) throw new Error(`Missing agent row: ${label}`)
    return row
  }

  async function openMenu(folder: DOMWrapper<Element>): Promise<void> {
    await folder.find('.ShellProjectFolder-More').trigger('click')
    await flushPromises()
  }

  function shownPayloads(): unknown[] {
    return sentCalls(omniPanelShowEvent).map(([, payload]) => payload)
  }

  it('asks once at mount whether the build has agents, and reads them afresh when the menu opens', async () => {
    listState.projects = [project({ id: 'p1' })]
    const wrapper = await mountList()
    const folder = folderNamed(wrapper, 'p1')

    // One read up front, so the menu knows whether to offer the group before it opens.
    expect(sentCalls(LocalAiCliEvents.status.get)).toHaveLength(1)

    await openMenu(folder)

    expect(sentCalls(LocalAiCliEvents.status.get)).toHaveLength(2)
    expect(agentPanel(folder).note().exists()).toBe(false)
    expect(agentPanel(folder).rows()).toHaveLength(2)
  })

  it('lists every agent with its mark, and disables the ones that cannot run with the reason', async () => {
    listState.projects = [project({ id: 'p1' })]
    listState.agentStatus = agentStatus([
      agent('pi', { label: 'Pi', installed: false }),
      agent('codex', { label: 'Codex' }),
      agent('claude', { label: 'Claude Code' }),
      agent('oh-my-pi', { label: 'OMP', enabled: false })
    ])
    const wrapper = await mountList()
    const folder = folderNamed(wrapper, 'p1')
    await openMenu(folder)

    const rows = agentPanel(folder).rows()
    expect(rows.map((row) => row.find('.ShellProjectFolder-Agent').text())).toEqual([
      'Pi',
      'Codex',
      'Claude Code',
      'OMP'
    ])
    expect(
      rows.map((row) => {
        const icon = row.find('.ShellProjectFolder-AgentIcon')
        return [
          icon.classes().find((name) => name.startsWith('i-')),
          icon.attributes('aria-hidden')
        ]
      })
    ).toEqual([
      ['i-simple-icons-pi', 'true'],
      ['i-simple-icons-openai', 'true'],
      ['i-simple-icons-claude', 'true'],
      ['i-simple-icons-pi', 'true']
    ])
    expect(rows.map((row) => row.attributes('disabled') !== undefined)).toEqual([
      true,
      false,
      false,
      true
    ])
    expect(
      rows.map((row) => {
        const note = row.find('.ShellProjectFolder-AgentNote')
        return note.exists() ? note.text() : null
      })
    ).toEqual(['shell.projects.agentNotInstalled', null, null, 'shell.projects.agentTurnedOff'])
  })

  it('opens the omni panel on this project with the chosen agent, and nothing for a blocked one', async () => {
    listState.projects = [project({ id: 'p1' }), project({ id: 'p2' })]
    listState.agentStatus = agentStatus([
      agent('pi', { label: 'Pi', installed: false }),
      agent('claude', { label: 'Claude Code' })
    ])
    const wrapper = await mountList()
    const folder = folderNamed(wrapper, 'p2')
    await openMenu(folder)

    await rowNamed(folder, 'Pi').trigger('click')
    await flushPromises()
    expect(shownPayloads()).toEqual([])

    await rowNamed(folder, 'Claude Code').trigger('click')
    await flushPromises()

    // Strict: exactly the fields the panel reads, nothing else riding along.
    expect(shownPayloads()).toStrictEqual([
      {
        captureSelection: false,
        source: 'project-local-ai',
        localAi: { projectId: 'p2', provider: 'claude' }
      }
    ])
  })

  it('reads the agents afresh on every open, and one read serves menus opened while it runs', async () => {
    listState.projects = [project({ id: 'p1' }), project({ id: 'p2' })]
    let release = (): void => {}
    listState.agentStatusGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const wrapper = await mountList()

    await openMenu(folderNamed(wrapper, 'p1'))
    await openMenu(folderNamed(wrapper, 'p2'))
    expect(sentCalls(LocalAiCliEvents.status.get)).toHaveLength(1)

    release()
    await flushPromises()
    listState.agentStatusGate = null
    // Both folders read the one shared list.
    expect(agentPanel(folderNamed(wrapper, 'p1')).rows()).toHaveLength(2)
    expect(agentPanel(folderNamed(wrapper, 'p2')).rows()).toHaveLength(2)

    // Closed, then opened again: a CLI may have been installed or switched off meanwhile.
    listState.agentStatus = agentStatus([agent('pi'), agent('codex', { installed: false })])
    await openMenu(folderNamed(wrapper, 'p1'))
    await openMenu(folderNamed(wrapper, 'p1'))

    expect(sentCalls(LocalAiCliEvents.status.get)).toHaveLength(2)
    expect(
      agentPanel(folderNamed(wrapper, 'p1'))
        .rows()
        .map((row) => row.attributes('disabled') !== undefined)
    ).toEqual([false, true])
  })

  it('says so when the agents cannot be read, and keeps a list it already has', async () => {
    listState.projects = [project({ id: 'p1' })]
    listState.agentStatusError = new Error('probe failed')
    const wrapper = await mountList()
    const folder = folderNamed(wrapper, 'p1')

    await openMenu(folder)
    expect(agentPanel(folder).note().text()).toBe('shell.projects.agentsFailed')
    expect(agentPanel(folder).rows()).toHaveLength(0)

    // A channel error reply resolves as `undefined` rather than rejecting; same outcome.
    listState.agentStatusError = null
    listState.agentStatus = undefined
    await openMenu(folder)
    await openMenu(folder)
    expect(agentPanel(folder).note().text()).toBe('shell.projects.agentsFailed')

    listState.agentStatus = agentStatus([agent('codex')])
    await openMenu(folder)
    await openMenu(folder)
    expect(agentPanel(folder).rows()).toHaveLength(1)

    // One failed read later says nothing new about what is installed.
    listState.agentStatusError = new Error('probe failed again')
    await openMenu(folder)
    await openMenu(folder)
    expect(agentPanel(folder).rows()).toHaveLength(1)
    expect(agentPanel(folder).note().exists()).toBe(false)
  })

  it('leaves the whole local-agent group out off macOS', async () => {
    listState.projects = [project({ id: 'p1' })]
    listState.agentStatus = agentStatus(
      [agent('pi', { installed: false }), agent('codex', { installed: false })],
      { betaAvailable: false, enabled: false }
    )
    const wrapper = await mountList()
    const folder = folderNamed(wrapper, 'p1')
    await openMenu(folder)

    expect(folder.find('.tx-dropdown-submenu__panel').exists()).toBe(false)
    expect(folder.text()).not.toContain('shell.projects.openInLocalAgent')
    expect(folder.text()).not.toContain('shell.projects.adoptSessions')
    // A platform without local agents never gains them, so the menu stops asking.
    expect(sentCalls(LocalAiCliEvents.status.get)).toHaveLength(1)
  })

  it('never probes for agents from an archived project, whose menu can only unarchive', async () => {
    listState.projects = [project({ id: 'filed', archived: true })]
    historyHolder.conversations!.value = [conversation({ id: 'c-filed', projectId: 'filed' })]
    const wrapper = await mountList()

    await wrapper.find('.ShellConversationList-ArchivedToggle').trigger('click')
    await openMenu(folderNamed(wrapper, 'filed'))

    expect(sentCalls(LocalAiCliEvents.status.get)).toEqual([])
  })
})

describe('shellConversationList spaces header', () => {
  it('uses + for New Chat and a folder icon for New Space in the Spaces header', async () => {
    listState.projects = [project({ id: 'p1' })]
    historyHolder.conversations!.value = [conversation({ id: 'hi' })]
    const wrapper = await mountList()

    const header = wrapper.find(
      '.ShellConversationList-Section--spaces .ShellConversationList-SectionHeader'
    )
    const add = header.find('.ShellConversationList-SectionAction')
    expect(add.element.tagName).toBe('BUTTON')
    expect(add.attributes('type')).toBe('button')
    expect(add.attributes('aria-label')).toBe('shell.newChat')
    expect(add.attributes('title')).toBe('shell.newChat')
    // Hidden by opacity only, so Tab still reaches it and focus is what shows it.
    expect(add.attributes('tabindex')).toBeUndefined()
    expect(add.classes()).toContain('ShellConversationList-SectionAction--reveal')
    expect(add.find('.i-ri-add-line').exists()).toBe(true)

    // The New Project / Space button uses a folder-add icon and stays always visible.
    const projectsAdd = wrapper.find(
      '.ShellConversationList-SectionAction[aria-label="shell.newProject"]'
    )
    expect(projectsAdd.classes()).not.toContain('ShellConversationList-SectionAction--reveal')
    expect(projectsAdd.find('.i-ri-folder-add-line').exists()).toBe(true)
    expect(projectsAdd.find('.i-ri-add-line').exists()).toBe(false)
  })

  it('starts a blank conversation outside every project', async () => {
    listState.projects = [project({ id: 'p1' })]
    historyHolder.conversations!.value = [conversation({ id: 'hi' })]
    const wrapper = await mountList()
    const store = useProjectStore()
    store.setActiveProjectId('p1')

    await wrapper
      .find('.ShellConversationList-Section--spaces .ShellConversationList-SectionAction')
      .trigger('click')
    await flushPromises()

    expect(store.pendingProjectId).toBeNull()
    expect(store.activeProjectId).toBeNull()
    expect(pushMock).toHaveBeenCalledWith('/home')
  })
})

describe('shellConversationList temporary space', () => {
  it('groups temporary conversations under one collapsible space with a hover add button and notice popover', async () => {
    historyHolder.conversations!.value = [
      conversation({ id: 'hi-1', title: 'first temp', updatedAt: 2 }),
      conversation({ id: 'hi-2', title: 'second temp', updatedAt: 1 })
    ]
    const wrapper = await mountList()
    try {
      const temp = wrapper.find('.ShellTemporarySpace')
      expect(temp.exists()).toBe(true)
      expect(temp.find('.ShellTemporarySpace-Name').text()).toBe('shell.spaces.temporary')
      // The restart notice is kept behind the hover popover rather than printed inline.
      expect(temp.text()).not.toContain('shell.spaces.temporaryNotice')
      expect(temp.find('.ShellConversationList-LooseNotice').exists()).toBe(false)

      const actions = temp.find('.ShellTemporarySpace-Actions')
      const actionButtons = actions.findAll('button').map((btn) => btn.classes()[0])
      expect(actionButtons).toEqual(['ShellTemporarySpace-Add', 'ShellTemporarySpace-Notice'])

      const add = temp.find('.ShellTemporarySpace-Add')
      expect(add.element.tagName).toBe('BUTTON')
      expect(add.attributes('type')).toBe('button')
      expect(add.attributes('aria-label')).toBe('shell.newChat')
      expect(add.attributes('title')).toBe('shell.newChat')
      expect(add.find('.i-ri-add-line').exists()).toBe(true)

      const notice = temp.find('.ShellTemporarySpace-Notice')
      expect(notice.element.tagName).toBe('BUTTON')
      expect(notice.attributes('type')).toBe('button')
      expect(notice.attributes('aria-label')).toBe('shell.spaces.temporaryNotice')
      expect(notice.classes()).not.toContain('is-read')
      expect(notice.find('.i-ri-error-warning-line').exists()).toBe(true)

      const popover = temp.findComponent(TxPopover)
      expect(popover.exists()).toBe(true)
      expect(popover.props('trigger')).toBe('hover')
      expect(popover.props('placement')).toBe('right')
      expect(popover.props('matchReferenceWidth')).toBe(false)

      // Expanded by default, collapsible via toggle without navigating.
      const toggle = temp.find('.ShellTemporarySpace-Toggle')
      expect(toggle.attributes('aria-expanded')).toBe('true')
      expect(temp.find('.ShellTemporarySpace-Children').text()).toContain('first temp')
      expect(temp.find('.ShellTemporarySpace-Children').text()).toContain('second temp')

      await toggle.trigger('click')
      expect(toggle.attributes('aria-expanded')).toBe('false')
      expect(temp.find('.ShellTemporarySpace-Children').exists()).toBe(false)
      expect(pushMock).not.toHaveBeenCalled()

      // Clicking the hover add button starts a blank temporary chat and re-opens the folder.
      const store = useProjectStore()
      store.setActiveProjectId('p1')
      await add.trigger('click')
      await flushPromises()

      expect(toggle.attributes('aria-expanded')).toBe('true')
      expect(store.pendingProjectId).toBeNull()
      expect(store.activeProjectId).toBeNull()
      expect(pushMock).toHaveBeenCalledWith('/home')

      // Clicking the space name starts a blank temporary chat and re-opens the folder too.
      pushMock.mockClear()
      await toggle.trigger('click')
      store.setActiveProjectId('p1')
      await temp.find('.ShellTemporarySpace-Name').trigger('click')
      await flushPromises()

      expect(toggle.attributes('aria-expanded')).toBe('true')
      expect(store.pendingProjectId).toBeNull()
      expect(store.activeProjectId).toBeNull()
      expect(pushMock).toHaveBeenCalledWith('/home')
    } finally {
      wrapper.unmount()
    }
  })

  it('marks the temporary notice read from its hover popover, switches to the muted info icon, and persists across remount', async () => {
    listState.projects = [project({ id: 'p1' })]
    historyHolder.conversations!.value = [conversation({ id: 'hi-1', title: 'first temp' })]
    seedExpanded('p1')
    const wrapper = await mountList()
    try {
      const temp = wrapper.find('.ShellTemporarySpace')
      const popover = temp.findComponent(TxPopover)

      popover.vm.$emit('update:modelValue', true)
      await flushPromises()
      expect(temp.classes()).toContain('is-notice-open')

      const noticeText = document.body.querySelector('.ShellTemporarySpace-NoticeText')
      expect(noticeText?.textContent?.trim()).toBe('shell.spaces.temporaryNotice')

      const markRead = document.body.querySelector<HTMLButtonElement>(
        '.ShellTemporarySpace-MarkRead'
      )
      expect(markRead).not.toBeNull()
      expect(markRead?.textContent?.trim()).toBe('shell.spaces.temporaryNoticeMarkRead')

      markRead?.click()
      await flushPromises()

      expect(temp.classes()).not.toContain('is-notice-open')
      expect(popover.props('modelValue')).toBe(false)
      expect(settings().shell).toMatchObject({
        expandedProjectIds: ['p1'],
        temporaryNoticeRead: true
      })

      const notice = temp.find('.ShellTemporarySpace-Notice')
      expect(notice.classes()).toContain('is-read')
      expect(notice.find('.i-ri-information-line').exists()).toBe(true)
      expect(notice.find('.i-ri-error-warning-line').exists()).toBe(false)

      // Hovering the muted info icon again still shows the notice text, without the read button.
      popover.vm.$emit('update:modelValue', true)
      await flushPromises()
      expect(
        document.body.querySelector('.ShellTemporarySpace-NoticeText')?.textContent?.trim()
      ).toBe('shell.spaces.temporaryNotice')
      expect(document.body.querySelector('.ShellTemporarySpace-MarkRead')).toBeNull()
    } finally {
      wrapper.unmount()
    }

    const remounted = await mountList()
    try {
      const notice = remounted.find('.ShellTemporarySpace-Notice')
      expect(notice.classes()).toContain('is-read')
      expect(notice.find('.i-ri-information-line').exists()).toBe(true)
    } finally {
      remounted.unmount()
    }
  })
})

describe('shellConversationList conversation delete', () => {
  it('requires secondary confirmation in a dialog before deleting a conversation', async () => {
    listState.projects = [project({ id: 'p1' })]
    historyHolder.conversations!.value = [
      conversation({ id: 'loose' }),
      conversation({ id: 'filed', projectId: 'p1' })
    ]
    seedExpanded('p1')
    const wrapper = await mountList()

    for (const [scope, id] of [
      ['.ShellProjectFolder-Children', 'filed'],
      ['.ShellTemporarySpace-Children', 'loose']
    ] as const) {
      const deleteItem = wrapper
        .find(scope)
        .findAll('.tx-dropdown-item')
        .find((item) => item.text().includes('shell.history.delete'))
      if (!deleteItem) throw new Error(`Missing delete item in ${scope}`)

      await deleteItem.trigger('click')
      await flushPromises()

      // Confirmation dialog is open, not removed yet
      expect(wrapper.find('.tx-bottom-dialog').exists()).toBe(true)
      expect(historyRemoveMock).not.toHaveBeenCalled()

      // Confirm delete in dialog
      await wrapper.find('.dialog-btn-error').trigger('click')
      await flushPromises()

      expect(historyRemoveMock).toHaveBeenCalledWith(id)
      historyRemoveMock.mockClear()
    }
  })
})

describe('shellConversationList rail mode', () => {
  it('shows abbreviated conversation titles in rail mode and navigates on click', async () => {
    sidebarHolder.collapsed!.value = true
    listState.projects = [project({ id: 'p1', name: 'MyApp' })]
    historyHolder.conversations!.value = [
      conversation({ id: 'c1', title: '修复侧边栏滚动问题', updatedAt: 200 }),
      conversation({ id: 'c2', title: 'Hello World', projectId: 'p1', updatedAt: 100 })
    ]
    const wrapper = await mountList()

    const items = wrapper.findAll('.ShellConversationList-RailItem')
    expect(items).toHaveLength(2)
    expect(items[0]!.find('.ShellConversationList-RailShortTitle').text()).toBe('修复')
    expect(items[1]!.find('.ShellConversationList-RailShortTitle').text()).toBe('Hel')

    await items[0]!.trigger('click')
    expect(pushMock).toHaveBeenCalledWith('/home/c/c1')
    wrapper.unmount()
  })

  it('renders loading dot and is-loading class on rail item when conversation is loading', async () => {
    sidebarHolder.collapsed!.value = true
    historyHolder.conversations!.value = [
      conversation({ id: 'c-loading', title: 'Loading Chat', updatedAt: 200 }),
      conversation({ id: 'c-idle', title: 'Idle Chat', updatedAt: 100 })
    ]
    setConversationLoading('c-loading', true)
    const wrapper = await mountList()

    const items = wrapper.findAll('.ShellConversationList-RailItem')
    expect(items[0]!.classes()).toContain('is-loading')
    expect(items[0]!.find('.ShellConversationList-RailLoadingDot').exists()).toBe(true)

    expect(items[1]!.classes()).not.toContain('is-loading')
    expect(items[1]!.find('.ShellConversationList-RailLoadingDot').exists()).toBe(false)
    resetConversationLoading()
    wrapper.unmount()
  })

  it('shows unread completion dot on rail items when a background session finishes and clears on mark-all-read', async () => {
    sidebarHolder.collapsed!.value = true
    routeState.path = '/home/c/c-active'
    routeState.params = { id: 'c-active' }
    historyHolder.conversations!.value = [
      conversation({ id: 'c-bg', title: 'Background Task', updatedAt: 200 }),
      conversation({ id: 'c-active', title: 'Active Chat', updatedAt: 100 })
    ]
    setConversationLoading('c-bg', true)
    const wrapper = await mountList()

    expect(wrapper.find('[data-testid="shell-running-badge"]').text()).toContain('1')
    expect(wrapper.find('[data-testid="shell-rail-unread-dot"]').exists()).toBe(false)

    // Finish background session while c-active stays open
    setConversationLoading('c-bg', false)
    await nextTick()

    const items = wrapper.findAll('.ShellConversationList-RailItem')
    expect(items[0]!.classes()).toContain('is-unread')
    expect(items[0]!.find('[data-testid="shell-rail-unread-dot"]').exists()).toBe(true)

    await wrapper.get('[data-testid="shell-mark-all-read"]').trigger('click')
    await nextTick()

    expect(items[0]!.classes()).not.toContain('is-unread')
    expect(wrapper.find('[data-testid="shell-rail-unread-dot"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('shellConversationList running & unread activity indicators', () => {
  it('shows live running count, background completion unread strip, and one-click mark-all-read', async () => {
    routeState.path = '/home/c/c-active'
    routeState.params = { id: 'c-active' }
    historyHolder.conversations!.value = [
      conversation({ id: 'c-active', title: 'Active Chat', updatedAt: 300 }),
      conversation({ id: 'c-bg-1', title: 'Refactor Auth', updatedAt: 200 }),
      conversation({ id: 'c-bg-2', title: 'Fix Tests', updatedAt: 100 })
    ]
    const wrapper = await mountList()

    // Idle state renders no activity bar
    expect(wrapper.find('[data-testid="shell-activity-bar"]').exists()).toBe(false)

    // Two sessions start running in background
    setConversationLoading('c-bg-1', true)
    setConversationLoading('c-bg-2', true)
    await nextTick()

    const runningBadge = wrapper.get('[data-testid="shell-running-badge"]')
    expect(runningBadge.text()).toContain('2')

    // Clicking running badge navigates to running session
    await runningBadge.trigger('click')
    expect(pushMock).toHaveBeenCalledWith('/home/c/c-bg-1')
    pushMock.mockClear()

    // Both background sessions finish while c-active is still viewed
    setConversationLoading('c-bg-1', false)
    setConversationLoading('c-bg-2', false)
    await nextTick()

    expect(wrapper.find('[data-testid="shell-running-badge"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="shell-unread-badge"]').text()).toContain('2')
    const unreadRows = wrapper.findAll('[data-testid="shell-unread-row"]')
    expect(unreadRows).toHaveLength(2)
    expect(unreadRows[0]!.text()).toContain('Refactor Auth')

    // Clicking an unread item navigates and clears only that unread item
    await unreadRows[0]!.trigger('click')
    await nextTick()
    expect(pushMock).toHaveBeenCalledWith('/home/c/c-bg-1')
    expect(wrapper.get('[data-testid="shell-unread-badge"]').text()).toContain('1')

    // One-click Mark all read clears remaining unread items
    await wrapper.get('[data-testid="shell-mark-all-read"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="shell-activity-bar"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('prunes MRU and unread IDs even when the last conversation is deleted and the list becomes empty', async () => {
    const mru = useConversationMru()
    const activity = useConversationActivity()
    historyHolder.conversations!.value = [
      conversation({ id: 'c-last', title: 'Only Chat', updatedAt: 100 })
    ]
    mru.recordVisit('c-last')
    activity.markConversationUnread('c-last')

    const wrapper = await mountList()
    expect(mru.mruOrder.value).toEqual(['c-last'])
    expect(activity.unreadCount.value).toBe(1)

    // Last conversation removed externally -> conversations becomes [] while loaded === true
    historyHolder.conversations!.value = []
    await nextTick()

    expect(mru.mruOrder.value).toEqual([])
    expect(activity.unreadCount.value).toBe(0)
    expect(wrapper.find('[data-testid="shell-activity-bar"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
