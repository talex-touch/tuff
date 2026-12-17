import type { MaybePromise, ModuleInitContext } from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type {
  OrchestrationAnswerInboxQuestionRequest,
  OrchestrationBudgetPolicy,
  OrchestrationCancelTaskRequest,
  OrchestrationExtendBudgetRequest,
  OrchestrationGetCapabilitiesRequest,
  OrchestrationListBoardRequest,
  OrchestrationListInboxRequest,
  OrchestrationListSessionsRequest,
  OrchestrationReadArtifactRequest,
  OrchestrationSendSessionRequest,
  OrchestrationSpawnSessionRequest,
  OrchestrationTaskUpdatedPayload,
  OrchestrationTransferSessionRequest,
  OrchestrationUpdateBoardRequest,
  OrchestrationWithdrawInboxQuestionRequest
} from '@talex-touch/utils/types/session-orchestration'
import { StorageList } from '@talex-touch/utils'
import { SessionOrchestrationEvents } from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import { isSessionOrchestrationEnabled } from '../../../shared/beta-features'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { idleBudgetCoordinator } from '../../service/idle-budget-coordinator'
import { createLogger } from '../../utils/logger'
import { BaseModule } from '../abstract-base-module'
import { getMainConfig } from '../storage'
import {
  OrchestrationArtifactStore,
  type OrchestrationArtifactStoreOptions
} from './artifact-store'
import { OrchestrationBudgetGuard } from './budget-guard'
import {
  createHostHumanCaller,
  SessionOrchestrationError,
  systemOrchestrationClock,
  type OrchestrationClock
} from './errors'
import { HumanInboxService } from './human-inbox-service'
import { generateOrchestrationSkillDoc } from './orchestration-skill-doc'
import {
  createUnwiredSessionExecutionAdapter,
  SessionBusService,
  type SessionExecutionAdapter
} from './session-bus-service'
import {
  SessionOrchestrationStore,
  type SessionOrchestrationStoreOptions
} from './session-orchestration-store'
import { TaskDagEngine } from './task-dag-engine'

export * from './artifact-store'
export * from './budget-guard'
export * from './errors'
export * from './human-inbox-service'
export * from './orchestration-skill-doc'
export * from './session-bus-service'
export * from './session-orchestration-store'
export * from './task-dag-engine'

const orchLog = createLogger('session-orchestration')

export interface SessionOrchestrationTransport {
  on: (event: unknown, handler: (payload: never, context: never) => unknown) => () => void
  broadcast?: (event: unknown, payload: unknown) => void
}

export interface SessionOrchestrationModuleDeps {
  storeOptions?: SessionOrchestrationStoreOptions
  artifactBaseDir?: OrchestrationArtifactStoreOptions['baseDir']
  artifactLimits?: Pick<
    OrchestrationArtifactStoreOptions,
    'maxArtifactBytes' | 'maxTotalBytes' | 'maxReadChunkChars' | 'maxReadChunkBytes'
  >
  budgetPolicy?: Partial<OrchestrationBudgetPolicy>
  adapter?: SessionExecutionAdapter
  isEnabled?: () => boolean
  clock?: OrchestrationClock
  getSecrets?: () => readonly string[]
  transport?: SessionOrchestrationTransport
  isIdlePaused?: () => boolean
  /**
   * When `true` (default on the main production singleton), `onInit` synchronously binds
   * cross-module wiring (`mcpHostModule`, `aiCliOrchestrator`, `toolGatewayModule`, `gitWorktreeManager`).
   * Keep `false` in hermetic unit tests to avoid mutating global singletons.
   */
  autoWire?: boolean
  /** Optional custom runtime wiring function (used for testing retry & fail-closed readiness). */
  wireRuntime?: (module: SessionOrchestrationModule) => Promise<{ dispose: () => void }>
}

/**
 * Host-only transport boundary (`session-orchestration-contracts.md` §2.1).
 * Rejects any plugin or non-host transport caller fail-closed.
 */
export function assertHostOwned(context: HandlerContext): void {
  const plugin = context?.plugin
  if (plugin) {
    const pluginLabel = typeof plugin.name === 'string' && plugin.name ? plugin.name : 'unknown'
    throw new SessionOrchestrationError(
      'HOST_ONLY_CAPABILITY',
      `Plugin '${pluginLabel}' cannot access the host-only Session Orchestration Control Plane`
    )
  }
}

function readDefaultSessionOrchestrationEnabled(): boolean {
  try {
    const appSettings = getMainConfig(StorageList.APP_SETTING)
    return isSessionOrchestrationEnabled(
      appSettings as Parameters<typeof isSessionOrchestrationEnabled>[0]
    )
  } catch {
    return false
  }
}

/**
 * L2 Session Control Plane Main Module.
 *
 * Startup & Energy Discipline (`session-orchestration-contracts.md` §2.2):
 * - Off by default behind `betaFeatures.sessionOrchestration`.
 * - ZERO serial `await` calls on `onInit` critical startup path.
 * - Zero background polling timers; respects `IdleBudgetCoordinator` (`background-hidden` 0 Hz).
 * - All 13 `SessionOrchestrationEvents` handlers strictly enforce `assertHostOwned`.
 */
export class SessionOrchestrationModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('SessionOrchestration')

  readonly store: SessionOrchestrationStore
  readonly artifactStore: OrchestrationArtifactStore
  readonly budgetGuard: OrchestrationBudgetGuard
  readonly humanInbox: HumanInboxService
  readonly sessionBus: SessionBusService
  readonly taskDag: TaskDagEngine

  private disposers: Array<() => void> = []
  private readonly taskUpdatedListeners = new Set<
    (payload: OrchestrationTaskUpdatedPayload) => void
  >()
  private wiringDisposer: (() => void) | null = null
  private wiringPending: Promise<void> | null = null
  private wiringError: string | null = null
  private transport: SessionOrchestrationTransport | null = null
  private deferredMaintenanceHandle: ReturnType<typeof setImmediate> | null = null
  private destroyed = false

  private readonly isEnabledFn: () => boolean
  private readonly isIdlePausedFn: () => boolean
  private readonly injectedTransport?: SessionOrchestrationTransport
  private readonly autoWire: boolean
  private readonly wireRuntimeFn?: (
    module: SessionOrchestrationModule
  ) => Promise<{ dispose: () => void }>

  constructor(deps: SessionOrchestrationModuleDeps = {}) {
    super(SessionOrchestrationModule.key, { create: false })

    const clock = deps.clock ?? systemOrchestrationClock
    const getSecrets = deps.getSecrets ?? (() => [])
    this.isEnabledFn = deps.isEnabled ?? readDefaultSessionOrchestrationEnabled
    this.isIdlePausedFn =
      deps.isIdlePaused ?? (() => idleBudgetCoordinator.isPausedFor('background-hidden'))
    this.injectedTransport = deps.transport
    this.autoWire = deps.autoWire === true
    this.wireRuntimeFn = deps.wireRuntime

    this.store = new SessionOrchestrationStore({
      ...deps.storeOptions,
      clock,
      getSecrets
    })

    this.artifactStore = new OrchestrationArtifactStore({
      store: this.store,
      baseDir: deps.artifactBaseDir,
      getSecrets,
      clock,
      ...deps.artifactLimits
    })

    this.budgetGuard = new OrchestrationBudgetGuard({
      defaultPolicy: deps.budgetPolicy
    })

    this.humanInbox = new HumanInboxService({
      store: this.store,
      getSecrets
    })

    const initialAdapter =
      deps.adapter ?? (this.autoWire ? createUnwiredSessionExecutionAdapter() : undefined)

    this.sessionBus = new SessionBusService({
      store: this.store,
      budgetGuard: this.budgetGuard,
      humanInbox: this.humanInbox,
      adapter: initialAdapter,
      isEnabled: () => this.isEnabled(),
      clock,
      getSecrets
    })

    this.taskDag = new TaskDagEngine({
      store: this.store,
      budgetGuard: this.budgetGuard,
      humanInbox: this.humanInbox,
      sessionBus: this.sessionBus,
      clock
    })

    this.wireInternalHooks()
  }

  private wireInternalHooks(): void {
    this.sessionBus.setHooks({
      onSessionUpdated: (payload) => {
        this.broadcastPush(SessionOrchestrationEvents.push.sessionUpdated, payload)
      },
      onBoardUpdated: (payload) => {
        this.broadcastPush(SessionOrchestrationEvents.push.boardUpdated, payload)
      }
    })

    this.taskDag.setHooks({
      onTaskUpdated: (payload) => {
        for (const listener of this.taskUpdatedListeners) {
          try {
            listener(payload)
          } catch {
            // Internal listener errors must never break DAG updates.
          }
        }
        this.broadcastPush(SessionOrchestrationEvents.push.taskUpdated, payload)
      }
    })

    this.humanInbox.setHooks({
      onInboxUpdated: (payload) => {
        this.broadcastPush(SessionOrchestrationEvents.push.inboxUpdated, payload)
      },
      onTaskWaitingHuman: async (taskId) => {
        try {
          await this.taskDag.markTaskWaitingHuman(taskId)
        } catch (error) {
          orchLog.warn('Failed to transition task into waiting_human', {
            meta: { taskId },
            error: error instanceof Error ? error.message : String(error)
          })
        }
      },
      onParentQuestionAsked: async (item) => {
        await this.taskDag.handleParentQuestionAsked(item)
      },
      onQuestionAnswered: async (item) => {
        if (!item.taskId) return null
        const resumed = await this.taskDag.resumeTaskFromHuman(item.taskId, item)
        return resumed?.id ?? null
      },
      onHumanAnswered: async (item) => {
        const task = item.taskId ? await this.store.getTask(item.taskId) : null
        const session = task ? null : await this.store.getSessionRecord(item.sessionId)
        const runGroupId = task?.runGroupId ?? session?.rootRunGroupId
        if (runGroupId) {
          this.budgetGuard.recordHumanInput(runGroupId)
        }
      }
    })
  }

  private broadcastPush(event: unknown, payload: unknown): void {
    if (!this.transport?.broadcast) return
    try {
      this.transport.broadcast(event, payload)
    } catch (error) {
      orchLog.warn('Failed to broadcast session orchestration push event', {
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  isEnabled(): boolean {
    return this.isEnabledFn() === true
  }

  getRuntimeReadiness(): {
    ready: boolean
    state: 'ready' | 'unwired' | 'failed'
    error: string | null
    lastError: string | null
  } {
    if (!this.autoWire) {
      return {
        ready: !this.destroyed,
        state: this.destroyed ? 'unwired' : 'ready',
        error: this.destroyed ? 'Module destroyed' : null,
        lastError: this.destroyed ? 'Module destroyed' : null
      }
    }
    const ready = Boolean(this.wiringDisposer) && !this.destroyed
    const state = ready ? 'ready' : this.wiringError ? 'failed' : 'unwired'
    return {
      ready,
      state,
      error: this.wiringError,
      lastError: this.wiringError
    }
  }

  private startDefaultWiring(): Promise<void> {
    if (!this.autoWire || this.wiringDisposer || this.destroyed) {
      return Promise.resolve()
    }
    if (this.wiringPending) {
      return this.wiringPending
    }

    const wiringPromise = this.wireRuntimeFn
      ? this.wireRuntimeFn(this)
      : import('./orchestration-wiring').then(({ wireDefaultSessionOrchestrationRuntime }) =>
          wireDefaultSessionOrchestrationRuntime(this)
        )

    const pending = wiringPromise
      .then((wired) => {
        if (this.destroyed || this.wiringDisposer) {
          wired.dispose()
          return
        }
        this.wiringDisposer = wired.dispose
        this.wiringError = null
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error)
        this.wiringError = message
        this.sessionBus.setAdapter(
          createUnwiredSessionExecutionAdapter(`ORCHESTRATION_RUNTIME_NOT_READY: ${message}`)
        )
        orchLog.warn('Failed to wire session orchestration cross-module runtime', {
          error: message
        })
      })
      .finally(() => {
        if (this.wiringPending === pending) {
          this.wiringPending = null
        }
      })

    this.wiringPending = pending
    return pending
  }

  /**
   * Ensures cross-module orchestration wiring (`mcp-host`, `aiCliOrchestrator`,
   * `ConversationWorkspaceRunner`, `toolGatewayModule`, `gitWorktreeManager`) is live before
   * dispatching work. Deduplicates concurrent callers, retries cleanly after transient init
   * errors, and fails closed with `ORCHESTRATION_RUNTIME_NOT_READY` if wiring still fails.
   */
  async ensureRuntimeReady(): Promise<void> {
    if (!this.autoWire) return
    if (this.destroyed) {
      throw new SessionOrchestrationError(
        'EXECUTOR_UNAVAILABLE',
        'ORCHESTRATION_RUNTIME_NOT_READY: Session orchestration module has been destroyed'
      )
    }
    if (this.wiringDisposer) return

    await this.startDefaultWiring()
    if (!this.wiringDisposer) {
      throw new SessionOrchestrationError(
        'EXECUTOR_UNAVAILABLE',
        `ORCHESTRATION_RUNTIME_NOT_READY: ${this.wiringError ?? 'Failed to initialize session orchestration runtime'}`
      )
    }
  }

  getGuideDoc(): string {
    return generateOrchestrationSkillDoc({
      budgetPolicy: this.budgetGuard.getPolicy()
    })
  }

  setExecutionAdapter(adapter: SessionExecutionAdapter): void {
    this.sessionBus.setAdapter(adapter)
  }

  setSecretProvider(provider: () => readonly string[]): void {
    this.store.setSecretProvider(provider)
    this.artifactStore.setSecretProvider(provider)
    this.humanInbox.setSecretProvider(provider)
    this.sessionBus.setSecretProvider(provider)
  }

  onTaskUpdated(listener: (payload: OrchestrationTaskUpdatedPayload) => void): () => void {
    this.taskUpdatedListeners.add(listener)
    return () => {
      this.taskUpdatedListeners.delete(listener)
    }
  }

  private resolveTransport(
    ctx: ModuleInitContext<TalexEvents>
  ): SessionOrchestrationTransport | null {
    if (this.injectedTransport) return this.injectedTransport
    if (!ctx || (!ctx.runtime && !ctx.app)) return null
    const runtime = resolveMainRuntime(ctx, 'SessionOrchestrationModule.onInit')
    return runtime.transport as unknown as SessionOrchestrationTransport
  }

  private registerTransportHandlers(ctx: ModuleInitContext<TalexEvents>): void {
    for (const dispose of this.disposers) dispose()
    this.disposers = []

    const transport = this.resolveTransport(ctx)
    this.transport = transport
    if (!transport) return

    this.disposers.push(
      transport.on(SessionOrchestrationEvents.getCapabilities, (async (
        payload: OrchestrationGetCapabilitiesRequest | void,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        await this.ensureRuntimeReady().catch(() => undefined)
        return await this.sessionBus.getCapabilities(createHostHumanCaller(), payload ?? undefined)
      }) as never),

      transport.on(SessionOrchestrationEvents.listSessions, (async (
        payload: OrchestrationListSessionsRequest | void,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.sessionBus.listSessions(createHostHumanCaller(), payload ?? undefined)
      }) as never),

      transport.on(SessionOrchestrationEvents.spawnSession, (async (
        payload: OrchestrationSpawnSessionRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        await this.ensureRuntimeReady()
        return await this.sessionBus.spawnSession(createHostHumanCaller(), payload)
      }) as never),

      transport.on(SessionOrchestrationEvents.sendSession, (async (
        payload: OrchestrationSendSessionRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        await this.ensureRuntimeReady()
        return await this.sessionBus.sendSession(createHostHumanCaller(), payload)
      }) as never),

      transport.on(SessionOrchestrationEvents.cancelTask, (async (
        payload: OrchestrationCancelTaskRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        await this.ensureRuntimeReady()
        return await this.taskDag.cancelTask(createHostHumanCaller(), payload)
      }) as never),

      transport.on(SessionOrchestrationEvents.transferSession, (async (
        payload: OrchestrationTransferSessionRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        await this.ensureRuntimeReady()
        return await this.sessionBus.transferSession(createHostHumanCaller(), payload)
      }) as never),

      transport.on(SessionOrchestrationEvents.listBoard, (async (
        payload: OrchestrationListBoardRequest | void,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.sessionBus.listBoard(payload ?? undefined)
      }) as never),

      transport.on(SessionOrchestrationEvents.updateBoard, (async (
        payload: OrchestrationUpdateBoardRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.sessionBus.updateBoard(createHostHumanCaller(), payload)
      }) as never),

      transport.on(SessionOrchestrationEvents.readArtifact, (async (
        payload: OrchestrationReadArtifactRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.artifactStore.readArtifact(payload)
      }) as never),

      transport.on(SessionOrchestrationEvents.listInbox, (async (
        payload: OrchestrationListInboxRequest | void,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.humanInbox.listInbox(payload ?? undefined)
      }) as never),

      transport.on(SessionOrchestrationEvents.answerInboxQuestion, (async (
        payload: OrchestrationAnswerInboxQuestionRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        await this.ensureRuntimeReady()
        return await this.humanInbox.answerInboxQuestion(createHostHumanCaller(), payload)
      }) as never),

      transport.on(SessionOrchestrationEvents.withdrawInboxQuestion, (async (
        payload: OrchestrationWithdrawInboxQuestionRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        await this.ensureRuntimeReady()
        return await this.humanInbox.withdrawInboxQuestion(createHostHumanCaller(), payload)
      }) as never),

      transport.on(SessionOrchestrationEvents.extendBudget, (async (
        payload: OrchestrationExtendBudgetRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        await this.ensureRuntimeReady()
        return await this.taskDag.extendBudgetAndResume(createHostHumanCaller(), payload)
      }) as never)
    )

    orchLog.info('Session orchestration control-plane channels registered')
  }

  /**
   * Non-blocking module init: ZERO serial `await` on startup critical path.
   * Deferred expired-artifact maintenance runs asynchronously only when enabled and not idle-paused.
   */
  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    this.destroyed = false
    this.wiringError = null
    this.registerTransportHandlers(ctx)
    if (this.autoWire) {
      void this.startDefaultWiring()
    }

    this.deferredMaintenanceHandle = setImmediate(() => {
      this.deferredMaintenanceHandle = null
      if (this.destroyed || !this.isEnabled() || this.isIdlePausedFn()) return
      void this.artifactStore.purgeExpiredAndEnforceQuota().catch((error) => {
        orchLog.warn('Deferred orchestration artifact maintenance failed', {
          error: error instanceof Error ? error.message : String(error)
        })
      })
    })
  }

  onDestroy(): MaybePromise<void> {
    this.destroyed = true
    if (this.deferredMaintenanceHandle) {
      clearImmediate(this.deferredMaintenanceHandle)
      this.deferredMaintenanceHandle = null
    }
    if (this.wiringDisposer) {
      this.wiringDisposer()
      this.wiringDisposer = null
    }
    this.wiringPending = null
    this.wiringError = null
    if (this.autoWire) {
      this.sessionBus.setAdapter(createUnwiredSessionExecutionAdapter())
    }
    this.taskUpdatedListeners.clear()
    for (const dispose of this.disposers) dispose()
    this.disposers = []
    this.transport = null
  }
}

export const sessionOrchestrationModule = new SessionOrchestrationModule({ autoWire: true })
