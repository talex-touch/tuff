// @vitest-environment jsdom
import type {
  AgentWorkspaceSdk,
  ConversationWorkspaceState,
  WorkspaceSubmitRequest
} from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type {
  WorkspaceExternalCliState,
  WorkspaceHandoffToTerminalResult
} from './useAgentWorkspace'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { LAST_SCHEDULER_PROFILE_KEY, useAgentWorkspace } from './useAgentWorkspace'

vi.mock('@talex-touch/utils/renderer', () => ({
  useIntelligenceSdk: () => ({
    orchestratorListProfiles: async () => [],
    orchestratorSaveProfile: async (profile: unknown) => profile
  })
}))
vi.mock('~/utils/renderer-log', () => ({
  createRendererLogger: () => ({ error: () => {}, warn: () => {} })
}))

afterAll(() => {
  vi.doUnmock('@talex-touch/utils/renderer')
  vi.doUnmock('~/utils/renderer-log')
})

const disposers: Array<() => void> = []

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose()
  localStorage.clear()
})

function createSdkHarness() {
  const states = new Map<
    string,
    ConversationWorkspaceState & { externalCli?: WorkspaceExternalCliState }
  >()
  const submitted: WorkspaceSubmitRequest[] = []
  const configured: Array<{ id: string; settings: unknown }> = []
  const cliState: WorkspaceExternalCliState = {
    kind: 'omp',
    protocol: 'acp',
    hasAcpAdapter: true,
    supportsSteering: true,
    sessionActive: true,
    nativeSessionId: 'omp-native-1',
    configOptions: [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'magpie/office/auto/gpt-6.2-astra',
        options: [
          { value: 'magpie/office/auto/gpt-6.2-astra', name: 'GPT-6.2 Astra' },
          { value: 'magpie/office/codex/gpt-6.2-mini', name: 'GPT-6.2 Mini' }
        ]
      }
    ],
    modes: {
      currentModeId: 'code',
      availableModes: [
        { id: 'code', name: 'Code' },
        { id: 'plan', name: 'Plan' }
      ]
    },
    availableCommands: [{ name: 'compact', description: 'Compact session context' }],
    updatedAt: 100
  }

  const getExternalCliState = vi.fn(async () => cliState)
  const setExternalCliConfigOption = vi.fn(
    async ({
      configId,
      value
    }: {
      conversationId: string
      configId: string
      value: string | boolean
    }) => ({
      ...cliState,
      configOptions: cliState.configOptions.map((opt) =>
        opt.id === configId ? { ...opt, currentValue: value } : opt
      ),
      updatedAt: 200
    })
  )
  const setExternalCliMode = vi.fn(
    async ({ modeId }: { conversationId: string; modeId: string }) => ({
      ...cliState,
      modes: { ...cliState.modes!, currentModeId: modeId },
      updatedAt: 250
    })
  )
  const handoffToTerminal = vi.fn(
    async (): Promise<WorkspaceHandoffToTerminalResult> => ({
      address: 't7',
      mode: 'herdr',
      kind: 'omp',
      cwd: '/tmp/repo',
      nativeSessionId: 'omp-native-1'
    })
  )

  const sdk = {
    get: async (id: string) => states.get(id) ?? null,
    configure: async (id: string, settings: ConversationWorkspaceState['settings']) => {
      configured.push({ id, settings })
      const next = { ...states.get(id)!, settings, revision: states.get(id)!.revision + 1 }
      states.set(id, next)
      return next
    },
    submit: async (request: WorkspaceSubmitRequest) => {
      submitted.push(structuredClone(request))
      const state: ConversationWorkspaceState = {
        conversationId: request.conversationId,
        projectId: request.create?.projectId ?? null,
        settings: request.settings!,
        status: 'idle',
        queueHeld: false,
        queue: [],
        messages: [],
        revision: 1,
        updatedAt: 1
      }
      states.set(request.conversationId, state)
      return { disposition: 'started' as const, state }
    },
    fork: async () => states.get('child')!,
    pause: async () => {
      throw new Error('unexpected')
    },
    resume: async () => {
      throw new Error('unexpected')
    },
    removeQueued: async () => {
      throw new Error('unexpected')
    },
    reorderQueued: async () => {
      throw new Error('unexpected')
    },
    promoteQueued: async () => {
      throw new Error('unexpected')
    },
    updateQueued: async () => {
      throw new Error('unexpected')
    },
    approveRun: async () => {
      throw new Error('unexpected')
    },
    rejectRun: async () => {
      throw new Error('unexpected')
    },
    readFile: async () => {
      throw new Error('unexpected')
    },
    writeFile: async () => {
      throw new Error('unexpected')
    },
    pickFile: async () => {
      throw new Error('unexpected')
    },
    openFileExternal: async () => {
      throw new Error('unexpected')
    },
    onChanged: () => () => {},
    onMessageUpdate: () => () => {},
    getExternalCliState,
    setExternalCliConfigOption,
    setExternalCliMode,
    handoffToTerminal
  } as unknown as AgentWorkspaceSdk

  return {
    sdk,
    states,
    submitted,
    configured,
    getExternalCliState,
    setExternalCliConfigOption,
    setExternalCliMode,
    handoffToTerminal
  }
}

describe('useAgentWorkspace external CLI persistence, sanitization, and IPC contract', () => {
  it('persists selected scheduler profileId and restores it on a new blank Home', () => {
    const harness = createSdkHarness()
    const scope1 = effectScope()
    const ws1 = scope1.run(() =>
      useAgentWorkspace({
        conversationId: () => null,
        projectId: () => null,
        title: (text) => text,
        defaults: () => ({ reasoningEffort: 'auto', autoContext: false }),
        leadNote: (lead) => lead,
        onError: vi.fn(),
        sdk: harness.sdk
      })
    )!
    expect(ws1.settings.value.profileId).toBe('default-pi')

    ws1.setDraftProfile('profile:cli:codex')
    expect(localStorage.getItem(LAST_SCHEDULER_PROFILE_KEY)).toBe('profile:cli:codex')
    scope1.stop()

    // Reopening a fresh blank Home restores the user's chosen scheduler.
    const scope2 = effectScope()
    const ws2 = scope2.run(() =>
      useAgentWorkspace({
        conversationId: () => null,
        projectId: () => null,
        title: (text) => text,
        defaults: () => ({ reasoningEffort: 'auto', autoContext: false }),
        leadNote: (lead) => lead,
        onError: vi.fn(),
        sdk: harness.sdk
      })
    )!
    expect(ws2.settings.value.profileId).toBe('profile:cli:codex')
    scope2.stop()
  })

  it('strips mismatched cross-CLI providerId/model from draft settings and submit()', async () => {
    const harness = createSdkHarness()
    const id = ref<string | null>('conv-new')
    const scope = effectScope()
    const ws = scope.run(() =>
      useAgentWorkspace({
        conversationId: () => id.value,
        projectId: () => 'proj-1',
        title: (text) => text,
        defaults: () => ({
          providerId: 'omp-cli',
          model: 'magpie/office/auto/gpt-6.2-astra',
          reasoningEffort: 'high',
          autoContext: false
        }),
        leadNote: (lead) => lead,
        onError: vi.fn(),
        sdk: harness.sdk
      })
    )!
    disposers.push(() => scope.stop())

    ws.setDraftProfile('profile:cli:codex')
    expect(ws.settings.value.providerId).toBeUndefined()
    expect(ws.settings.value.model).toBeUndefined()

    await ws.submit('hello codex')
    expect(harness.submitted[0]?.settings).toEqual({
      mode: 'agent',
      profileId: 'profile:cli:codex',
      reasoningEffort: 'high',
      autoContext: false
    })
  })

  it('calls @runtime external CLI IPC methods with request objects and updates externalCli state', async () => {
    const harness = createSdkHarness()
    harness.states.set('conv-omp', {
      conversationId: 'conv-omp',
      projectId: 'proj-1',
      settings: { mode: 'agent', profileId: 'profile:cli:omp' },
      status: 'idle',
      queueHeld: false,
      queue: [],
      messages: [],
      revision: 1,
      updatedAt: 1
    })

    const id = ref<string | null>('conv-omp')
    const scope = effectScope()
    const ws = scope.run(() =>
      useAgentWorkspace({
        conversationId: () => id.value,
        projectId: () => 'proj-1',
        title: (text) => text,
        defaults: () => ({ reasoningEffort: 'auto', autoContext: false }),
        leadNote: (lead) => lead,
        onError: vi.fn(),
        sdk: harness.sdk
      })
    )!
    disposers.push(() => scope.stop())

    await ws.reload()
    await ws.refreshExternalCliState()
    expect(harness.getExternalCliState).toHaveBeenCalledWith({ conversationId: 'conv-omp' })
    expect(ws.externalCli.value?.protocol).toBe('acp')
    expect(ws.externalCli.value?.supportsSteering).toBe(true)

    await ws.setExternalCliConfigOption('model', 'magpie/office/codex/gpt-6.2-mini')
    expect(harness.setExternalCliConfigOption).toHaveBeenCalledWith({
      conversationId: 'conv-omp',
      configId: 'model',
      value: 'magpie/office/codex/gpt-6.2-mini'
    })
    expect(ws.externalCli.value?.configOptions[0]?.currentValue).toBe(
      'magpie/office/codex/gpt-6.2-mini'
    )

    await ws.setExternalCliMode('plan')
    expect(harness.setExternalCliMode).toHaveBeenCalledWith({
      conversationId: 'conv-omp',
      modeId: 'plan'
    })
    expect(ws.externalCli.value?.modes?.currentModeId).toBe('plan')

    const handoff = await ws.handoffToTerminal({ cols: 120, rows: 36 })
    expect(harness.handoffToTerminal).toHaveBeenCalledWith({
      conversationId: 'conv-omp',
      cols: 120,
      rows: 36
    })
    expect(handoff).toEqual({
      address: 't7',
      mode: 'herdr',
      kind: 'omp',
      cwd: '/tmp/repo',
      nativeSessionId: 'omp-native-1'
    })
  })
})
