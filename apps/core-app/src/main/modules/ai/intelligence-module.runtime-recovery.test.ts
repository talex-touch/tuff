/**
 * Regression coverage for startup agent-runtime failure recovery:
 * - A transient failure in `setupAgentRuntime()` (e.g. `SQLITE_BUSY` during workflow seeding)
 *   must clear `agentRuntimePromise` instead of permanently poisoning every subsequent
 *   `waitForAgentRuntime()` call until restart.
 * - Retrying `setupAgentRuntime()` must remain idempotent: builtin tools/agents, AgentManager
 *   init, and startup conversation recovery are not double-registered or re-triggered.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import './intelligence-test-harness'

const runtimeMocks = vi.hoisted(() => {
  let agentManagerInitialized = false
  let orchestratorInitialized = false

  return {
    reset() {
      agentManagerInitialized = false
      orchestratorInitialized = false
    },
    get agentManagerInitialized() {
      return agentManagerInitialized
    },
    registerBuiltinTools: vi.fn(),
    registerBuiltinAgents: vi.fn(),
    registerAgentChannels: vi.fn(() => vi.fn()),
    agentManager: {
      setTaskRuntime: vi.fn(),
      isInitialized: vi.fn(() => agentManagerInitialized),
      init: vi.fn(async () => {
        agentManagerInitialized = true
      }),
      getStats: vi.fn(() => ({
        agents: { total: 4, enabled: 4, byCategory: {} },
        runtime: {
          queueLength: 0,
          activeTasks: 0,
          completedTasks: 0,
          failedTasks: 0,
          averageWaitTime: 0,
          averageExecutionTime: 0
        },
        tools: { total: 10, byCategory: {} }
      })),
      shutdown: vi.fn(async () => {
        agentManagerInitialized = false
      })
    },
    aiCliOrchestrator: {
      initialize: vi.fn(async () => {
        orchestratorInitialized = true
      }),
      isInitialized: () => orchestratorInitialized,
      executeWorkflowRun: vi.fn(),
      executeAgentTask: vi.fn(),
      cancelAgentTask: vi.fn(),
      shutdown: vi.fn(async () => {
        orchestratorInitialized = false
      })
    },
    conversationModule: {
      beginShutdown: vi.fn(),
      recoverOnStartup: vi.fn(async () => ({
        enabled: true,
        resumedTurns: [],
        resumedQueues: [],
        interruptedTurns: []
      }))
    },
    intelligenceWorkflowService: {
      setExecutor: vi.fn(),
      initialize: vi.fn<() => Promise<void>>(async () => undefined)
    }
  }
})

vi.mock('./agents', () => ({
  agentManager: runtimeMocks.agentManager,
  registerAgentChannels: runtimeMocks.registerAgentChannels,
  registerBuiltinAgents: runtimeMocks.registerBuiltinAgents,
  registerBuiltinTools: runtimeMocks.registerBuiltinTools
}))

vi.mock('./ai-cli-orchestrator', () => ({
  aiCliOrchestrator: runtimeMocks.aiCliOrchestrator
}))

vi.mock('../conversation', () => ({
  conversationModule: runtimeMocks.conversationModule
}))

vi.mock('./intelligence-workflow-service', () => ({
  intelligenceWorkflowService: runtimeMocks.intelligenceWorkflowService
}))

import { IntelligenceModule } from './intelligence-module'

interface RuntimeInternals {
  agentRuntimePromise: Promise<void> | null
  startAgentRuntime: () => void
  waitForAgentRuntime: () => Promise<void>
  onDestroy: () => Promise<void>
}

function createModule(): RuntimeInternals {
  return new IntelligenceModule() as unknown as RuntimeInternals
}

function createSqliteBusyError(): Error & { code: string } {
  return Object.assign(new Error('SQLITE_BUSY: database is locked'), { code: 'SQLITE_BUSY' })
}

describe('IntelligenceModule agent runtime failure recovery', () => {
  beforeEach(() => {
    runtimeMocks.reset()
    vi.clearAllMocks()
    runtimeMocks.intelligenceWorkflowService.initialize.mockResolvedValue(undefined)
  })

  it('clears a failed startup agentRuntimePromise and recovers cleanly on the next waitForAgentRuntime()', async () => {
    const busyError = createSqliteBusyError()
    runtimeMocks.intelligenceWorkflowService.initialize
      .mockRejectedValueOnce(busyError)
      .mockResolvedValueOnce(undefined)

    const module = createModule()

    // Background startup from onInit() fails transiently on SQLITE_BUSY during workflow seeding.
    module.startAgentRuntime()
    await expect(module.agentRuntimePromise).rejects.toThrow('SQLITE_BUSY: database is locked')

    // The rejected promise MUST NOT remain cached forever.
    expect(module.agentRuntimePromise).toBeNull()

    // Subsequent request path retries and succeeds without double-registering builtins.
    await expect(module.waitForAgentRuntime()).resolves.toBeUndefined()
    expect(module.agentRuntimePromise).not.toBeNull()

    // Once ready, further callers reuse the cached resolved promise.
    await expect(module.waitForAgentRuntime()).resolves.toBeUndefined()

    expect(runtimeMocks.registerBuiltinTools).toHaveBeenCalledTimes(1)
    expect(runtimeMocks.registerBuiltinAgents).toHaveBeenCalledTimes(1)
    expect(runtimeMocks.conversationModule.recoverOnStartup).toHaveBeenCalledTimes(1)
    expect(runtimeMocks.agentManager.init).toHaveBeenCalledTimes(1)
    expect(runtimeMocks.intelligenceWorkflowService.initialize).toHaveBeenCalledTimes(2)
  })

  it('coalesces concurrent waitForAgentRuntime() callers during a failing attempt and recovers on the next call', async () => {
    let rejectFirst!: (reason?: unknown) => void
    const firstAttempt = new Promise<void>((_resolve, reject) => {
      rejectFirst = reject
    })
    runtimeMocks.intelligenceWorkflowService.initialize
      .mockImplementationOnce(() => firstAttempt)
      .mockResolvedValueOnce(undefined)

    const module = createModule()

    const caller1 = module.waitForAgentRuntime()
    const caller2 = module.waitForAgentRuntime()

    // Wait a microtask so setupAgentRuntime reaches intelligenceWorkflowService.initialize.
    await vi.waitFor(() => {
      expect(runtimeMocks.intelligenceWorkflowService.initialize).toHaveBeenCalledTimes(1)
    })

    rejectFirst(createSqliteBusyError())
    await expect(caller1).rejects.toThrow('SQLITE_BUSY: database is locked')
    await expect(caller2).rejects.toThrow('SQLITE_BUSY: database is locked')
    expect(module.agentRuntimePromise).toBeNull()

    // Next caller retries cleanly and succeeds.
    await expect(module.waitForAgentRuntime()).resolves.toBeUndefined()
    expect(runtimeMocks.registerBuiltinTools).toHaveBeenCalledTimes(1)
    expect(runtimeMocks.registerBuiltinAgents).toHaveBeenCalledTimes(1)
    expect(runtimeMocks.agentManager.init).toHaveBeenCalledTimes(1)
    expect(runtimeMocks.intelligenceWorkflowService.initialize).toHaveBeenCalledTimes(2)

    // Destroy resets lifecycle flags cleanly.
    await module.onDestroy()
    expect(module.agentRuntimePromise).toBeNull()
  })
})
