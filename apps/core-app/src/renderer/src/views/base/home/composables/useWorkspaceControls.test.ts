import type {
  ConversationWorkspaceSettings,
  ConversationWorkspaceState
} from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type { AiAgentProfile } from '@talex-touch/utils/types/ai-orchestrator'
import type { UseAgentWorkspaceReturn } from '~/modules/conversation/useAgentWorkspace'
import type { ConversationMessage } from '~/modules/conversation/useHomeConversation'
import { computed, effectScope, nextTick, ref, shallowRef } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspaceControls } from './useWorkspaceControls'

const routerMocks = vi.hoisted(() => ({
  push: vi.fn(async () => undefined),
  params: { id: 'conv-1' } as Record<string, string>
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: routerMocks.params }),
  useRouter: () => ({ push: routerMocks.push })
}))

vi.mock('vue-sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() }
}))

function makeProfile(id: string, name: string, enabled = true): AiAgentProfile {
  return {
    id,
    name,
    description: name,
    enabled,
    runtimeProvider: 'pi-core',
    modelPreference: [],
    allowedToolIds: [],
    enabledSkillIds: [],
    permissionPolicy: { mode: 'manual', allowedPermissions: [] },
    timeoutMs: 60_000,
    createdAt: 1,
    updatedAt: 1
  }
}

function createMockWorkspace(options: {
  state?: ConversationWorkspaceState | null
  draftSettings?: ConversationWorkspaceSettings
  profiles?: AiAgentProfile[]
}) {
  const state = shallowRef<ConversationWorkspaceState | null>(options.state ?? null)
  const draftSettings = ref<ConversationWorkspaceSettings>(
    options.draftSettings ?? { mode: 'agent', profileId: 'default-pi' }
  )
  const settings = computed<ConversationWorkspaceSettings>(() =>
    state.value ? state.value.settings : draftSettings.value
  )
  const profiles = ref<AiAgentProfile[]>(options.profiles ?? [])
  const configure = vi.fn(async (patch: Partial<ConversationWorkspaceSettings>) => {
    if (state.value) {
      state.value = {
        ...state.value,
        settings: { ...state.value.settings, ...patch }
      }
    }
  })
  const fork = vi.fn(async () => 'conv-child')
  const setDraftMode = vi.fn((mode: 'chat' | 'agent') => {
    draftSettings.value = { ...draftSettings.value, mode }
  })
  const setDraftProfile = vi.fn((profileId: string | undefined) => {
    draftSettings.value = { ...draftSettings.value, profileId }
  })
  const loadProfiles = vi.fn(async () => undefined)

  const workspace = {
    state,
    settings,
    profiles,
    busy: computed(() => false),
    configure,
    fork,
    setDraftMode,
    setDraftProfile,
    loadProfiles
  } as unknown as UseAgentWorkspaceReturn

  return {
    workspace,
    state,
    draftSettings,
    profiles,
    configure,
    fork,
    setDraftMode,
    setDraftProfile
  }
}

beforeEach(() => {
  routerMocks.push.mockReset()
  routerMocks.params.id = 'conv-1'
})

describe('useWorkspaceControls external CLI branching & model isolation', () => {
  it('forks into a new branch when switching schedulers in Agent mode on a conversation with history', async () => {
    const existingState: ConversationWorkspaceState = {
      conversationId: 'conv-1',
      projectId: 'proj-1',
      settings: {
        mode: 'agent',
        profileId: 'default-pi',
        providerId: 'pi-cli',
        model: 'office/auto/gpt-6.2-astra'
      },
      status: 'idle',
      queueHeld: false,
      queue: [],
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: 'hello',
          status: 'complete',
          seq: 0,
          createdAt: 1
        }
      ],
      revision: 1,
      updatedAt: 1
    }

    const mock = createMockWorkspace({ state: existingState })
    const messages = computed<ConversationMessage[]>(() => [
      { id: 'm1', role: 'user', content: 'hello', status: 'complete', createdAt: 1 }
    ])
    const conversationId = ref<string | null>('conv-1')
    const refresh = vi.fn(async () => undefined)
    const scope = effectScope()
    const controls = scope.run(() =>
      useWorkspaceControls({
        workspace: mock.workspace,
        messages,
        conversationId,
        history: { refresh },
        onSubmitError: vi.fn()
      })
    )!

    controls.selectAgentProfile('profile:cli:codex')
    await nextTick()
    await Promise.resolve()

    expect(mock.fork).toHaveBeenCalledWith({ mode: 'agent', profileId: 'profile:cli:codex' })
    expect(mock.configure).not.toHaveBeenCalled()
    expect(routerMocks.push).toHaveBeenCalledWith('/home/c/conv-child')
    scope.stop()
  })

  it('clears mismatched providerId/model in place when switching an empty conversation to an external CLI', async () => {
    const emptyState: ConversationWorkspaceState = {
      conversationId: 'conv-1',
      projectId: 'proj-1',
      settings: {
        mode: 'agent',
        profileId: 'profile:cli:omp',
        providerId: 'omp-cli',
        model: 'magpie/office/auto/gpt-6.2-astra'
      },
      status: 'idle',
      queueHeld: false,
      queue: [],
      messages: [],
      revision: 1,
      updatedAt: 1
    }

    const mock = createMockWorkspace({ state: emptyState })
    const messages = computed<ConversationMessage[]>(() => [])
    const conversationId = ref<string | null>('conv-1')
    const scope = effectScope()
    const controls = scope.run(() =>
      useWorkspaceControls({
        workspace: mock.workspace,
        messages,
        conversationId,
        history: { refresh: vi.fn() },
        onSubmitError: vi.fn()
      })
    )!

    controls.selectAgentProfile('profile:cli:codex')
    await nextTick()

    expect(mock.fork).not.toHaveBeenCalled()
    expect(mock.configure).toHaveBeenCalledWith({
      profileId: 'profile:cli:codex',
      providerId: undefined,
      model: undefined
    })
    scope.stop()
  })

  it('updates draft profile and notifies onClearMismatchedModel on a blank Home', () => {
    const mock = createMockWorkspace({
      state: null,
      draftSettings: {
        mode: 'agent',
        profileId: 'default-pi',
        providerId: 'omp-cli',
        model: 'magpie/office/auto/gpt-6.2-astra'
      }
    })
    const onClearMismatchedModel = vi.fn()
    const scope = effectScope()
    const controls = scope.run(() =>
      useWorkspaceControls({
        workspace: mock.workspace,
        messages: computed(() => []),
        conversationId: ref<string | null>(null),
        history: { refresh: vi.fn() },
        onSubmitError: vi.fn(),
        onClearMismatchedModel
      })
    )!

    controls.selectAgentProfile('profile:cli:codex')

    expect(mock.setDraftProfile).toHaveBeenCalledWith('profile:cli:codex')
    expect(onClearMismatchedModel).toHaveBeenCalledWith('profile:cli:codex')
    scope.stop()
  })

  it('preserves a persisted enabled external CLI profile on blank Home and falls back if disabled', async () => {
    const mock = createMockWorkspace({
      state: null,
      draftSettings: { mode: 'agent', profileId: 'profile:cli:codex' },
      profiles: []
    })
    const scope = effectScope()
    scope.run(() =>
      useWorkspaceControls({
        workspace: mock.workspace,
        messages: computed(() => []),
        conversationId: ref<string | null>(null),
        history: { refresh: vi.fn() },
        onSubmitError: vi.fn()
      })
    )

    // Loaded list includes enabled Codex -> persisted profile is preserved.
    mock.profiles.value = [
      makeProfile('default-pi', 'Tuff Coordinator', true),
      makeProfile('profile:cli:codex', 'Codex', true)
    ]
    await nextTick()
    expect(mock.setDraftProfile).not.toHaveBeenCalled()

    // Now Codex gets disabled -> blank Home falls back to first enabled profile (default-pi).
    mock.profiles.value = [
      makeProfile('default-pi', 'Tuff Coordinator', true),
      makeProfile('profile:cli:codex', 'Codex', false)
    ]
    await nextTick()
    expect(mock.setDraftProfile).toHaveBeenCalledWith('default-pi')
    scope.stop()
  })
})
