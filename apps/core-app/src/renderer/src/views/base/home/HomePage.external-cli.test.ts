// @vitest-environment jsdom
import type { ConversationWorkspaceState } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type { ConversationDetail } from '@talex-touch/utils/transport/sdk/domains/conversation'
import type { Pinia } from 'pinia'
import type { PropType, SetupContext } from 'vue'
import type { WorkspaceExternalCliState } from '~/modules/conversation/useAgentWorkspace'
import type { ConversationMessage } from '~/modules/conversation/useHomeConversation'
import { AgentWorkspaceEvents } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import { ConversationEvents } from '@talex-touch/utils/transport/sdk/domains/conversation'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, disposePinia } from 'pinia'
import { h, nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOME_EXTERNAL_CLI_ACTIONS_KEY } from './workspace/scheduler'

interface HostTransport {
  send: (event: unknown, payload: unknown) => Promise<unknown>
  on: (event: unknown, listener: (payload: unknown) => void) => () => void
}

const boundary = vi.hoisted(() => ({
  transport: null as HostTransport | null,
  settings: {} as Record<string, unknown>,
  lastToolbarCanSteer: undefined as boolean | undefined,
  lastToolbarModel: undefined as Record<string, unknown> | undefined,
  capturedExternalCliActions: null as {
    launchTerminal: (profileId: string) => Promise<void>
  } | null
}))

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => {
    if (!boundary.transport) throw new Error('Missing test host')
    return boundary.transport
  }
}))

vi.mock('@talex-touch/utils/renderer', () => ({
  useAppSdk: () => ({}),
  useIntelligenceSdk: () => ({
    getProviderModelOptions: async () => [],
    orchestratorListProfiles: async () => [
      { id: 'default-pi', name: 'Tuff Coordinator', enabled: true },
      { id: 'profile:cli:omp', name: 'OMP', enabled: true },
      { id: 'profile:cli:codex', name: 'Codex', enabled: true },
      { id: 'profile:cli:claude', name: 'Claude', enabled: true }
    ],
    text: { chat: async () => ({ result: '' }) }
  })
}))

vi.mock('~/modules/storage/app-storage', async () => {
  const { reactive } = await import('vue')
  return {
    appSetting: reactive(boundary.settings),
    appSettingStore: { isHydrated: () => true, whenHydrated: async () => undefined }
  }
})

vi.mock('~/modules/storage/theme-style', async () => {
  const { ref } = await import('vue')
  return { resolvedTheme: ref('light') }
})

vi.mock('~/utils/renderer-log', () => ({
  createRendererLogger: () => ({ error: () => {}, warn: () => {}, info: () => {}, debug: () => {} })
}))

vi.mock('~/modules/platform/renderer-platform', () => ({
  getCurrentRendererPlatformState: () => ({
    platform: 'darwin',
    isMac: true,
    isWindows: false,
    isLinux: false
  })
}))

vi.mock('~/modules/shortcuts/main-window-shortcuts', () => ({
  registerMainWindowCommandHandlers: () => () => {}
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: { value: 'en-US' } })
}))

const Paint = {
  setup:
    (_: Record<string, unknown>, { slots }: SetupContext) =>
    () =>
      h('div', slots.default?.())
}

const TopBarPaint = {
  setup:
    (_: Record<string, unknown>, { slots }: SetupContext) =>
    () =>
      h('header', { class: 'top-bar-stub' }, [slots['left-extra']?.(), slots['actions-lead']?.()])
}

const ToolbarPaint = {
  props: {
    canSteer: Boolean,
    model: Object
  },
  setup(
    props: { canSteer?: boolean; model?: Record<string, unknown> },
    { slots, expose }: SetupContext
  ) {
    expose({ launch: () => {} })
    return () => {
      boundary.lastToolbarCanSteer = props.canSteer
      boundary.lastToolbarModel = props.model
      return h('div', { 'data-can-steer': String(Boolean(props.canSteer)) }, [
        slots.mode?.(),
        slots.scheduler?.()
      ])
    }
  }
}

const StreamPaint = {
  props: {
    items: { type: Array as PropType<ConversationMessage[]>, required: true }
  },
  emits: ['following-change'],
  setup(_props: { items: ConversationMessage[] }, { expose }: SetupContext) {
    expose({
      scrollToBottom: () => {},
      scrollToIndex: () => {},
      tweenToBottom: async () => true,
      atBottom: true,
      following: true
    })
    return () => h('div', { class: 'stream-stub' })
  }
}

vi.mock('@talex-touch/tuffex-ai/attachment-tray', () => ({ TxAttachmentTray: Paint }))
vi.mock('@talex-touch/tuffex-fx/border-beam', () => ({ TxBorderBeam: Paint }))
vi.mock('@talex-touch/tuffex-ai/chain-of-thought', () => ({ TxChainOfThought: Paint }))
vi.mock('@talex-touch/tuffex-ai/choice-card', () => ({ TxChoiceCard: Paint }))
vi.mock('@talex-touch/tuffex-ai/message-actions', () => ({ TxMessageActions: Paint }))
vi.mock('@talex-touch/tuffex-fx/gradual-blur', () => ({ TxGradualBlur: Paint }))
vi.mock('@talex-touch/tuffex/modal', () => ({ TxModal: Paint }))
vi.mock('@talex-touch/tuffex/skeleton', async () => {
  const { ref } = await import('vue')
  return { TxSkeleton: Paint, useDeferredLoading: () => ref(false) }
})
vi.mock('@talex-touch/tuffex-ai/thinking-orb', () => ({ TxThinkingOrb: Paint }))
vi.mock('@talex-touch/tuffex-ai/conversation-stream', () => ({ TxConversationStream: StreamPaint }))
vi.mock('@talex-touch/tuffex-ai/stream-markdown', () => ({
  TxCodeBlock: Paint,
  TxStreamMarkdown: Paint,
  resetRemoteImagePolicy: () => {}
}))
vi.mock('@talex-touch/tuffex-ai/tool-call-card', () => ({ TxToolCallCard: Paint }))
vi.mock('@talex-touch/tuffex-ai/tool-confirmation', () => ({ TxToolConfirmation: Paint }))
vi.mock('@talex-touch/tuffex-fx/voice-beam', () => ({ TxVoiceBeam: Paint }))
vi.mock('@talex-touch/tuffex-ai/voice-clip', () => ({ TxVoiceClip: Paint }))
vi.mock('@talex-touch/tuffex-ai/miko', () => ({ TxMiko: Paint }))
vi.mock('@talex-touch/tuffex-fx/motion-text', () => ({ TxMotionText: Paint }))
vi.mock('~/components/icon/AppLogo.vue', () => ({ default: Paint }))
vi.mock('./composer/ComposerToolbar.vue', () => ({ default: ToolbarPaint }))
vi.mock('./HomeTopBar.vue', () => ({ default: TopBarPaint }))
vi.mock('./HomeSidePanel.vue', () => ({ default: Paint }))
vi.mock('./pet/HomePet.vue', () => ({
  default: {
    setup(_: Record<string, unknown>, { expose }: SetupContext) {
      expose({ notifySend: () => {}, syncSurface: () => {} })
      return () => h('div')
    }
  }
}))
vi.mock('./workspace/HomeRunApproval.vue', () => ({ default: Paint }))
vi.mock('./workspace/HomeSchedulerRow.vue', async () => {
  const { defineComponent, h: renderH, inject } = await import('vue')
  return {
    default: defineComponent({
      name: 'HomeSchedulerRowStub',
      setup() {
        const actions = inject(HOME_EXTERNAL_CLI_ACTIONS_KEY, null)
        boundary.capturedExternalCliActions = actions
        return () =>
          renderH('button', {
            type: 'button',
            'data-testid': 'stub-launch-codex-herdr',
            onClick: () => void actions?.launchTerminal('profile:cli:codex')
          })
      }
    })
  }
})
vi.mock('./workspace/HomeWorkspaceQueue.vue', () => ({ default: Paint }))

function eventName(event: unknown): string {
  if (typeof event === 'string') return event
  if (event && typeof event === 'object' && 'toEventName' in event) {
    return (event as { toEventName: () => string }).toEventName()
  }
  return String(event)
}

function makeWorkspaceState(options: {
  id: string
  profileId: string
  status?: ConversationWorkspaceState['status']
  externalCli?: WorkspaceExternalCliState
}): ConversationWorkspaceState & { externalCli?: WorkspaceExternalCliState } {
  return {
    conversationId: options.id,
    projectId: null,
    workspaceRoot: '/tmp/demo-repo',
    settings: { mode: 'agent', profileId: options.profileId },
    status: options.status ?? 'idle',
    ...(options.status === 'running' ? { activeTurnId: `${options.id}-turn` } : {}),
    queueHeld: false,
    queue: [],
    messages: [
      {
        id: `${options.id}-u1`,
        role: 'user',
        content: 'check status',
        status: 'complete',
        seq: 0,
        createdAt: 1
      }
    ],
    revision: 1,
    updatedAt: 1,
    ...(options.externalCli ? { externalCli: options.externalCli } : {})
  }
}

let HomePageComponent: typeof import('./HomePage.vue').default
let wrapper: VueWrapper | null = null
let pinia: Pinia | null = null
const originalCss = globalThis.CSS

beforeAll(async () => {
  if (!globalThis.CSS || typeof globalThis.CSS.escape !== 'function') {
    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      value: { escape: (value: string) => value }
    })
  }
  HomePageComponent = (await import('./HomePage.vue')).default
}, 20_000)

afterAll(() => {
  if (originalCss === undefined) {
    delete (globalThis as { CSS?: unknown }).CSS
  } else {
    Object.defineProperty(globalThis, 'CSS', { configurable: true, value: originalCss })
  }
})

beforeEach(() => {
  localStorage.clear()
  for (const key of Object.keys(boundary.settings)) delete boundary.settings[key]
  boundary.settings.betaFeatures = { browserWorkspace: false }
  boundary.lastToolbarCanSteer = undefined
  boundary.lastToolbarModel = undefined
  boundary.capturedExternalCliActions = null
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  if (pinia) {
    disposePinia(pinia)
    pinia = null
  }
  localStorage.clear()
})

async function mountHomeWithState(
  wsState: ConversationWorkspaceState & { externalCli?: WorkspaceExternalCliState }
) {
  const sentCalls: Array<{ name: string; payload: unknown }> = []
  boundary.transport = {
    on: () => () => {},
    send: async (event, payload) => {
      const name = eventName(event)
      sentCalls.push({ name, payload })
      if (name === eventName(AgentWorkspaceEvents.get)) return wsState
      if (name === eventName(ConversationEvents.get)) {
        const detail: ConversationDetail = {
          id: wsState.conversationId,
          title: 'External CLI Session',
          projectId: wsState.projectId,
          messages: wsState.messages,
          createdAt: 1,
          updatedAt: 1
        }
        return detail
      }
      if (name === eventName(ConversationEvents.list)) return []
      if (name === 'agent-workspace:api:cli:handoff-terminal') {
        return {
          address: 't42',
          mode: 'herdr',
          kind: 'omp',
          cwd: '/tmp/demo-repo',
          nativeSessionId: 'omp-native-42'
        }
      }
      if (name === 'herdr:terminal:launch-cli') {
        return {
          address: 'local-pty-9',
          mode: 'local-pty',
          kind: 'codex',
          provider: 'codex',
          cwd: '/tmp/demo-repo'
        }
      }
      return null
    }
  }

  pinia = createPinia()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/home', component: Paint },
      { path: '/home/c/:id', component: Paint },
      { path: '/home/herdr/:address', component: Paint }
    ]
  })
  await router.push(`/home/c/${wsState.conversationId}`)
  await router.isReady()

  wrapper = mount(HomePageComponent, {
    global: { plugins: [pinia, router] },
    attachTo: document.body
  })
  await flushPromises()
  await nextTick()
  return { wrapper, router, sentCalls }
}

describe('HomePage external CLI controls (canSteer, channel badge, handoff, Herdr launch, slash commands)', () => {
  it('disables canSteer for streaming external CLI when supportsSteering is false', async () => {
    await mountHomeWithState(
      makeWorkspaceState({
        id: 'conv-codex',
        profileId: 'profile:cli:codex',
        status: 'running',
        externalCli: {
          kind: 'codex',
          protocol: 'codex-app-server',
          hasAcpAdapter: false,
          supportsSteering: false,
          sessionActive: true,
          configOptions: [],
          availableCommands: [],
          updatedAt: 10
        }
      })
    )
    expect(boundary.lastToolbarCanSteer).toBe(false)
    expect(wrapper!.get('[data-testid="external-cli-channel-badge"]').text()).toBe('App Server')
  })

  it('enables canSteer when an ACP external CLI explicitly advertises supportsSteering=true', async () => {
    await mountHomeWithState(
      makeWorkspaceState({
        id: 'conv-omp',
        profileId: 'profile:cli:omp',
        status: 'running',
        externalCli: {
          kind: 'omp',
          protocol: 'acp',
          hasAcpAdapter: true,
          supportsSteering: true,
          sessionActive: true,
          configOptions: [],
          availableCommands: [],
          updatedAt: 10
        }
      })
    )
    expect(boundary.lastToolbarCanSteer).toBe(true)
    expect(wrapper!.get('[data-testid="external-cli-channel-badge"]').text()).toBe('ACP')
  })

  it('enables canSteer for built-in default-pi without rendering external CLI channel/handoff controls', async () => {
    await mountHomeWithState(
      makeWorkspaceState({
        id: 'conv-pi',
        profileId: 'default-pi',
        status: 'running'
      })
    )
    expect(boundary.lastToolbarCanSteer).toBe(true)
    expect(wrapper!.find('[data-testid="external-cli-channel-badge"]').exists()).toBe(false)
    expect(wrapper!.find('[data-testid="external-cli-handoff-btn"]').exists()).toBe(false)
  })

  it('keeps channel badge and terminal handoff reachable in external CLI dock when browserWorkspace hides HomeTopBar', async () => {
    boundary.settings.betaFeatures = { browserWorkspace: true }
    await mountHomeWithState(
      makeWorkspaceState({
        id: 'conv-claude-dock',
        profileId: 'profile:cli:claude',
        externalCli: {
          kind: 'claude',
          protocol: 'claude-stream-json',
          hasAcpAdapter: false,
          supportsSteering: false,
          sessionActive: true,
          configOptions: [],
          availableCommands: [],
          updatedAt: 20
        }
      })
    )
    expect(wrapper!.find('[data-testid="external-cli-dock"]').exists()).toBe(true)
    expect(wrapper!.get('[data-testid="external-cli-channel-badge"]').text()).toBe('Stream JSON')
    expect(wrapper!.find('[data-testid="external-cli-handoff-btn"]').exists()).toBe(true)
  })

  it('shows channel + mode badges, hands off to /home/herdr/<address>, and launches external CLI directly into Herdr', async () => {
    const { router, sentCalls } = await mountHomeWithState(
      makeWorkspaceState({
        id: 'conv-omp-handoff',
        profileId: 'profile:cli:omp',
        externalCli: {
          kind: 'omp',
          protocol: 'acp',
          hasAcpAdapter: true,
          supportsSteering: true,
          sessionActive: true,
          nativeSessionId: 'omp-native-42',
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: 'magpie/office/auto/gpt-6.2-astra',
              options: [{ value: 'magpie/office/auto/gpt-6.2-astra', name: 'GPT-6.2 Astra' }]
            },
            {
              id: 'thought_level',
              name: 'Thinking',
              category: 'thought_level',
              type: 'select',
              currentValue: 'high',
              options: [{ value: 'high', name: 'High' }]
            }
          ],
          modes: {
            currentModeId: 'plan',
            availableModes: [
              { id: 'code', name: 'Code' },
              { id: 'plan', name: 'Plan' }
            ]
          },
          availableCommands: [
            { name: 'compact', description: 'Compact context', inputHint: '[focus]' },
            { name: 'review', description: 'Review diff' }
          ],
          updatedAt: 50
        }
      })
    )

    // Channel badge, mode badge, and composer pill show live ACP metadata.
    expect(wrapper!.get('[data-testid="external-cli-channel-badge"]').text()).toBe('ACP')
    expect(wrapper!.get('[data-testid="external-cli-mode-badge"]').text()).toBe('Plan')
    expect(boundary.lastToolbarModel).toMatchObject({
      label: 'GPT-6.2 Astra',
      effort: 'High'
    })

    // Slash command autocomplete opens when typing `/` and inserts command without submitting.
    const textarea = wrapper!.get('textarea')
    await textarea.setValue('/co')
    await nextTick()
    const slashMenu = wrapper!.get('[data-testid="external-cli-slash-commands"]')
    expect(slashMenu.text()).toContain('/compact')
    expect(slashMenu.text()).toContain('[focus]')
    await textarea.trigger('keydown', { key: 'Enter' })
    await nextTick()
    expect((textarea.element as HTMLTextAreaElement).value).toBe('/compact ')

    // Clicking "Take over in Terminal" triggers @runtime's handoff IPC and navigates to /home/herdr/t42.
    await wrapper!.get('[data-testid="external-cli-handoff-btn"]').trigger('click')
    await flushPromises()
    expect(
      sentCalls.find((c) => c.name === 'agent-workspace:api:cli:handoff-terminal')?.payload
    ).toEqual({ conversationId: 'conv-omp-handoff' })
    expect(router.currentRoute.value.path).toBe('/home/herdr/t42')

    // Direct Herdr terminal launch via injected scheduler action sends herdr:terminal:launch-cli.
    await wrapper!.get('[data-testid="stub-launch-codex-herdr"]').trigger('click')
    await flushPromises()
    expect(sentCalls.find((c) => c.name === 'herdr:terminal:launch-cli')?.payload).toEqual({
      kind: 'codex',
      cwd: '/tmp/demo-repo'
    })
    expect(router.currentRoute.value.path).toBe('/home/herdr/local-pty-9')
  })
})
