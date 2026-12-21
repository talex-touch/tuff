import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MaybePromise, ModuleInitContext } from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type {
  OrchestrationAnswerInboxQuestionRequest,
  OrchestrationBudgetPolicy,
  OrchestrationCancelTaskRequest,
  OrchestrationCreateThreadsRequest,
  OrchestrationEnvironmentLinkRequest,
  OrchestrationEnvironmentLinksRequest,
  OrchestrationEnvironmentPreferencesUpdateRequest,
  OrchestrationEnvironmentReadRequest,
  OrchestrationEnvironmentUnlinkRequest,
  OrchestrationExtendBudgetRequest,
  OrchestrationGetCapabilitiesRequest,
  OrchestrationGetWorktreeDiffRequest,
  OrchestrationInterruptSessionRequest,
  OrchestrationListBoardRequest,
  OrchestrationListInboxRequest,
  OrchestrationListSessionsRequest,
  OrchestrationOrganizeSessionRequest,
  OrchestrationPendingRequestInput,
  OrchestrationProjectCloneRequest,
  OrchestrationProjectCreateRequest,
  OrchestrationProjectDeleteRequest,
  OrchestrationProjectReadRequest,
  OrchestrationProjectUpdateRequest,
  OrchestrationQueueRequest,
  OrchestrationReadArtifactRequest,
  OrchestrationReclaimFromTerminalRequest,
  OrchestrationResolvePermissionApprovalRequest,
  OrchestrationScheduleDeleteRequest,
  OrchestrationScheduleListRequest,
  OrchestrationScheduleRunNowRequest,
  OrchestrationScheduleUpsertRequest,
  OrchestrationSendAttachmentsRequest,
  OrchestrationSendSessionRequest,
  OrchestrationSendToUserRequest,
  OrchestrationSpawnSessionRequest,
  OrchestrationStopWorkflowRequest,
  OrchestrationTaskUpdatedPayload,
  OrchestrationTransferSessionRequest,
  OrchestrationUpdateBoardRequest,
  OrchestrationUpdateSessionRequest,
  OrchestrationWithdrawInboxQuestionRequest,
  OrchestrationWorktreeListRequest,
  OrchestrationWorktreeMergeRequest,
  OrchestrationWorktreeStatusRequest
} from '@talex-touch/utils/types/session-orchestration'
import { StorageList } from '@talex-touch/utils'
import {
  DEFAULT_SESSION_ORCHESTRATION_SETTINGS,
  normalizeSessionOrchestrationSettings
} from '@talex-touch/utils/common/storage/entity/app-settings'
import {
  SessionOrchestrationEvents,
  SessionOrchestrationV2Events
} from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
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
import { OrchestrationBudgetGuard, type PersistedRunGroupBudgetState } from './budget-guard'
import {
  createHostHumanCaller,
  SessionOrchestrationError,
  systemOrchestrationClock,
  type OrchestrationClock
} from './errors'
import { ProjectLifecycleService } from '../project/project-lifecycle-service'
import {
  EnvironmentFederationService,
  type EnvironmentSecureStoreAdapter
} from './environment-federation-service'
import { HumanInboxService } from './human-inbox-service'
import { OrchestrationSchedulerService } from './orchestration-scheduler'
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
import { WebhookTriggerService } from './webhook-trigger-service'

export * from './artifact-store'
export * from './budget-guard'
export * from './environment-federation-service'
export * from './errors'
export * from './human-inbox-service'
export * from './orchestration-scheduler'
export * from './orchestration-skill-doc'
export * from './session-bus-service'
export * from './session-orchestration-store'
export * from './task-dag-engine'
export * from './verifier-pipeline'
export * from './webhook-trigger-service'

const orchLog = createLogger('session-orchestration')

export interface SessionOrchestrationTransport {
  on: (event: unknown, handler: (payload: never, context: never) => unknown) => () => void
  broadcast?: (event: unknown, payload: unknown) => void
}

export interface OrchestrationStartupReconcileDeps {
  getRunRecord?: (
    runId: string
  ) => Promise<{ status: string; output?: string | null; error?: string | null } | null>
  isLiveConfirmation?: (confirmationId: string) => boolean
  reapOrphanWorktrees?: (options: {
    activeRunIds: Set<string>
    force?: boolean
  }) => Promise<{ removedPaths: string[]; preservedDirtyPaths: string[] }>
}

export interface OrchestrationStartupReconcileResult {
  recoveredCompletedTaskIds: string[]
  autoReplayedTaskIds: string[]
  interruptedTaskIds: string[]
  expiredPermissionInboxIds: string[]
  reconciledWaitingTaskIds: string[]
  rehydratedRunGroups: number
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
  /** Optional encrypted secure-store override for L026 environment tokens. */
  environmentSecureStore?: EnvironmentSecureStoreAdapter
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
  readonly scheduler: OrchestrationSchedulerService
  readonly webhookService: WebhookTriggerService
  readonly projectLifecycle: ProjectLifecycleService
  readonly environmentFederation: EnvironmentFederationService

  private disposers: Array<() => void> = []
  private v2Disposers: Array<() => void> = []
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
  private persistedBudgetMap: Record<string, PersistedRunGroupBudgetState> = {}
  private budgetPersistQueue: Promise<void> = Promise.resolve()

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

    const readSettings = () => {
      try {
        const config = getMainConfig(StorageList.APP_SETTING) as
          | { sessionOrchestration?: unknown }
          | undefined
        return normalizeSessionOrchestrationSettings(config?.sessionOrchestration)
      } catch {
        return DEFAULT_SESSION_ORCHESTRATION_SETTINGS
      }
    }

    this.budgetGuard = new OrchestrationBudgetGuard({
      defaultPolicy: deps.budgetPolicy,
      getDefaultPolicy: deps.budgetPolicy
        ? undefined
        : () => {
            const settings = readSettings()
            return {
              maxConcurrentChildren: settings.maxConcurrentChildren,
              maxAutoTurnsWithoutHuman: settings.maxAutoTurnsWithoutHuman
            }
          },
      onStateChanged: (runGroupId, snapshot) => {
        this.schedulePersistBudgetState(runGroupId, snapshot)
      }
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
      getDefaultLeadExecutorProfileId: () => readSettings().defaultLeadExecutorProfileId,
      storeArtifact: async (input) => await this.artifactStore.putArtifact(input),
      clock,
      getSecrets
    })

    this.taskDag = new TaskDagEngine({
      store: this.store,
      budgetGuard: this.budgetGuard,
      humanInbox: this.humanInbox,
      sessionBus: this.sessionBus,
      isEnabled: () => this.isEnabled(),
      clock
    })

    this.sessionBus.setHasParkedWakeupsProbe((sessionId) =>
      this.taskDag.hasParkedWakeups(sessionId)
    )

    this.scheduler = new OrchestrationSchedulerService({
      getDb: () => this.store.getDatabase(),
      scheduleWrite: (label, op) => this.store.runScheduledWrite(label, op),
      sessionBus: this.sessionBus,
      clock,
      getSecrets
    })

    this.webhookService = new WebhookTriggerService({
      getDb: () => this.store.getDatabase(),
      scheduleWrite: (label, op) => this.store.runScheduledWrite(label, op),
      scheduler: this.scheduler,
      clock,
      getSecrets
    })

    this.projectLifecycle = new ProjectLifecycleService({
      getDb: () => this.store.getDatabase(),
      scheduleWrite: (label, op) => this.store.runScheduledWrite(label, op),
      clock,
      getSecrets
    })

    this.environmentFederation = new EnvironmentFederationService({
      getDb: () => this.store.getDatabase(),
      scheduleWrite: (label, op) => this.store.runScheduledWrite(label, op),
      secureStore: deps.environmentSecureStore,
      clock
    })

    this.wireInternalHooks()
  }

  private resolveBudgetStatePath(): string | null {
    try {
      const baseDir = this.artifactStore.getBaseDir()
      return baseDir ? join(baseDir, '.budget-epochs.json') : null
    } catch {
      return null
    }
  }

  /**
   * L022: Persists RunGroup loop & token/cost budgets durably into SQLite
   * `orchestration_run_group_budgets` via the serialized DB write lane (replaces `.budget-epochs.json`).
   */
  private schedulePersistBudgetState(
    runGroupId: string,
    snapshot: PersistedRunGroupBudgetState
  ): void {
    this.persistedBudgetMap[runGroupId] = snapshot
    if (this.destroyed) return
    this.budgetPersistQueue = this.budgetPersistQueue
      .then(async () => {
        if (this.destroyed) return
        if (!this.store.getDatabase()) return
        await this.store.upsertRunGroupBudget(runGroupId, snapshot)
      })
      .catch(() => undefined)
  }

  private async loadPersistedBudgetState(): Promise<Record<string, PersistedRunGroupBudgetState>> {
    try {
      const fromSql = await this.store.listRunGroupBudgets()
      if (Object.keys(fromSql).length > 0) {
        return fromSql
      }
    } catch {
      // Fall through to legacy JSON migration read if SQLite table unavailable.
    }
    const targetPath = this.resolveBudgetStatePath()
    if (!targetPath) return {}
    try {
      const raw = await readFile(targetPath, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      return parsed as Record<string, PersistedRunGroupBudgetState>
    } catch {
      return {}
    }
  }

  private wireInternalHooks(): void {
    this.sessionBus.setHooks({
      onSessionUpdated: (payload) => {
        this.broadcastPush(SessionOrchestrationEvents.push.sessionUpdated, payload)
      },
      onBoardUpdated: (payload) => {
        this.broadcastPush(SessionOrchestrationEvents.push.boardUpdated, payload)
      },
      onUserMessage: (payload) => {
        this.broadcastPush(SessionOrchestrationV2Events.push.userMessage, payload)
      }
    })

    this.taskDag.setHooks({
      onTaskUpdated: (payload) => {
        this.sessionBus.notifyWaiters()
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
      onQuestionWithdrawn: async (item) => {
        if (!item.taskId) return
        await this.taskDag.resumeTaskFromWithdrawal(item.taskId, item)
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

  isSessionHandedOff(sessionId: string): boolean {
    return this.sessionBus.isSessionHandedOff(sessionId)
  }

  async markSessionHandedOff(
    sessionId: string,
    meta?: { address?: string; mode?: string }
  ): Promise<void> {
    await this.sessionBus.markSessionHandedOff(sessionId, meta)
  }

  async clearSessionHandedOff(sessionId: string): Promise<void> {
    await this.sessionBus.clearSessionHandedOff(sessionId)
  }

  /**
   * Idempotent crash/restart reconciliation across `task -> attempt -> run -> inbox -> budget`:
   * 1. Rehydrates `BudgetGuard` turn counters from persisted tasks.
   * 2. Expires orphaned pending `permission_approval` inbox items with no live `ToolGateway` prompt.
   * 3. Reconciles non-live `dispatched` tasks against persisted `ai_orchestrator_runs` (settling
   *    completed runs or failing interrupted ones cleanly so parents wake up instead of hanging).
   * 4. Fails orphaned `waiting_human` tasks that have zero remaining pending inbox items.
   */
  async reconcileOnStartup(
    deps: OrchestrationStartupReconcileDeps = {}
  ): Promise<OrchestrationStartupReconcileResult> {
    const result: OrchestrationStartupReconcileResult = {
      recoveredCompletedTaskIds: [],
      autoReplayedTaskIds: [],
      interruptedTaskIds: [],
      expiredPermissionInboxIds: [],
      reconciledWaitingTaskIds: [],
      rehydratedRunGroups: 0
    }
    if (this.destroyed) return result

    const adapter = this.sessionBus.getAdapter()
    const persistedBudgets = await this.loadPersistedBudgetState()

    // 1. Snapshot ALL non-terminal tasks unbounded so large backlogs are never truncated at 500.
    const activeTasks = await this.store.listTasks({
      statuses: ['pending', 'ready', 'dispatched', 'waiting_human'],
      unbounded: true
    })
    const activeRunGroups = new Set<string>([
      ...activeTasks.map((task) => task.runGroupId),
      ...Object.keys(persistedBudgets)
    ])
    for (const runGroupId of activeRunGroups) {
      const persisted = persistedBudgets[runGroupId]
      if (persisted) {
        this.persistedBudgetMap[runGroupId] = persisted
        this.budgetGuard.rehydratePersistedRunGroupState(runGroupId, persisted)
        result.rehydratedRunGroups += 1
        continue
      }
      const groupTasks = await this.store.listTasks({ runGroupId, unbounded: true })
      if (groupTasks.length === 0) continue
      // Legacy/unpersisted fallback: count attempts since the latest human inbox reset epoch.
      const taskIdsInGroup = new Set(groupTasks.map((t) => t.id))
      const sessionIdsInGroup = new Set<string>()
      for (const t of groupTasks) {
        sessionIdsInGroup.add(t.parentSessionId)
        if (t.childSessionId) sessionIdsInGroup.add(t.childSessionId)
      }
      const answeredInbox = await this.store.listInboxItems({
        status: 'answered',
        unbounded: true
      })
      let lastHumanResetAt = 0
      for (const item of answeredInbox.items) {
        const belongsToGroup =
          (item.taskId && taskIdsInGroup.has(item.taskId)) || sessionIdsInGroup.has(item.sessionId)
        if (!belongsToGroup) continue
        if (item.answer?.answeredBy === 'human' && typeof item.resolvedAt === 'number') {
          lastHumanResetAt = Math.max(lastHumanResetAt, item.resolvedAt)
        }
      }
      const totalAttempts = groupTasks
        .filter((task) => task.updatedAt >= lastHumanResetAt)
        .reduce((sum, task) => sum + Math.max(0, task.attemptCount), 0)
      if (totalAttempts > 0) {
        this.budgetGuard.rehydrateRunGroupUsage(runGroupId, totalAttempts)
        result.rehydratedRunGroups += 1
      }
    }

    const pendingPermissions = await this.store.listInboxItems({
      kind: 'permission_approval',
      status: 'pending',
      unbounded: true
    })
    for (const item of pendingPermissions.items) {
      const payload = item.payload as { confirmationId?: unknown }
      const confirmationId =
        typeof payload.confirmationId === 'string' ? payload.confirmationId.trim() : ''
      const isLive =
        Boolean(confirmationId) &&
        typeof deps.isLiveConfirmation === 'function' &&
        deps.isLiveConfirmation(confirmationId)
      if (!isLive) {
        const expired = await this.humanInbox.syncMirroredPermissionSettlement(item.id, 'expired')
        if (expired) {
          result.expiredPermissionInboxIds.push(item.id)
        }
      }
    }

    const dispatchedTasks = await this.store.listTasks({
      statuses: ['dispatched'],
      unbounded: true
    })
    for (const task of dispatchedTasks) {
      // Exclude current-process claims (including tasks mid-worktree setup or awaiting admission)
      // as well as live adapter runs.
      if (
        this.taskDag.isDispatchingTask(task.id) ||
        this.taskDag.isInProcessRun(task.latestRunId) ||
        (task.latestRunId && adapter.isRunActive?.(task.latestRunId))
      ) {
        continue
      }
      const persistedRun =
        task.latestRunId && deps.getRunRecord
          ? await deps.getRunRecord(task.latestRunId).catch(() => null)
          : null

      if (persistedRun?.status === 'completed') {
        try {
          const settled = await this.taskDag.completeTask(
            task.id,
            { summary: persistedRun.output?.trim() || 'Recovered completed run' },
            { expectedAttemptCount: task.attemptCount }
          )
          if (settled.status === 'completed') {
            result.recoveredCompletedTaskIds.push(task.id)
            continue
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          const fallbackFailed = await this.taskDag
            .failTask(
              task.id,
              `ORCHESTRATION_INTERRUPTED_ON_RESTART: Recovery completion failed (${reason})`,
              undefined,
              { expectedAttemptCount: task.attemptCount }
            )
            .catch(() => null)
          const postCheck = fallbackFailed ?? (await this.store.getTask(task.id))
          if (postCheck?.status === 'completed') {
            result.recoveredCompletedTaskIds.push(task.id)
          } else if (postCheck?.status === 'failed') {
            result.interruptedTaskIds.push(task.id)
          }
          continue
        }
      }

      // L022: Explicit `auto_replay_once` recovery policy replays idempotent read-only/review
      // tasks once across restart; mutating (`workspace-write`/`full`) or `fail_closed` tasks
      // strictly fail closed with `ORCHESTRATION_INTERRUPTED_ON_RESTART`.
      if (task.recoveryPolicy === 'auto_replay_once' && task.attemptCount <= 1) {
        const childSession = task.childSessionId
          ? await this.store.getSessionRecord(task.childSessionId)
          : null
        const parentSession = await this.store.getSessionRecord(task.parentSessionId)
        const effectiveCeiling =
          childSession?.permissionCeiling ?? parentSession?.permissionCeiling ?? 'workspace-write'
        const isIdempotentCeiling =
          effectiveCeiling === 'read-only' || effectiveCeiling === 'review'
        if (isIdempotentCeiling) {
          const replayed = await this.store
            .transitionTaskAtomic(
              task.id,
              ['dispatched'],
              { status: 'ready', latestRunId: null },
              { expectedAttemptCount: task.attemptCount }
            )
            .catch(() => ({ updated: false, task: null }))
          if (replayed.updated && replayed.task) {
            result.autoReplayedTaskIds.push(task.id)
            if (this.isEnabled()) {
              await this.taskDag
                .tryDispatchReadyTasks(task.parentSessionId, task.runGroupId)
                .catch(() => undefined)
            }
            continue
          }
        }
      }

      const failReason = persistedRun?.error
        ? `ORCHESTRATION_INTERRUPTED_ON_RESTART: ${persistedRun.error}`
        : 'ORCHESTRATION_INTERRUPTED_ON_RESTART: Worker execution was interrupted by application restart'
      const failed = await this.taskDag
        .failTask(task.id, failReason, undefined, { expectedAttemptCount: task.attemptCount })
        .catch(() => null)
      if (failed?.status === 'failed') {
        result.interruptedTaskIds.push(task.id)
      }
    }

    const waitingTasks = await this.store.listTasks({
      statuses: ['waiting_human'],
      unbounded: true
    })
    for (const task of waitingTasks) {
      const hasPendingInbox = await this.humanInbox.isTaskWaitingHuman(task.id)
      if (!hasPendingInbox) {
        const failed = await this.taskDag
          .failTask(
            task.id,
            'ORCHESTRATION_WAITING_HUMAN_EXPIRED: Pending approval or question expired across restart',
            undefined,
            { expectedAttemptCount: task.attemptCount }
          )
          .catch(() => null)
        if (failed?.status === 'failed') {
          result.reconciledWaitingTaskIds.push(task.id)
        }
      }
    }

    // Replay any terminal awaited waves and arm single next-fire schedule timer if enabled.
    if (this.isEnabled()) {
      await this.taskDag.replayPendingWakeups().catch(() => undefined)
      await this.scheduler.recoverOnStartup().catch(() => undefined)
    }

    // L022: Schedule deferred non-blocking orphan worktree cleanup (clean-only, force=false).
    if (deps.reapOrphanWorktrees) {
      const remainingActiveTasks = await this.store.listTasks({
        statuses: ['dispatched', 'waiting_human'],
        unbounded: true
      })
      const activeRunIds = new Set<string>()
      for (const t of remainingActiveTasks) {
        if (t.latestRunId) activeRunIds.add(t.latestRunId)
      }
      const reapFn = deps.reapOrphanWorktrees
      setImmediate(() => {
        if (this.destroyed) return
        void reapFn({ activeRunIds, force: false }).catch((error) => {
          orchLog.warn('Deferred orphan worktree reap failed', {
            error: error instanceof Error ? error.message : String(error)
          })
        })
      })
    }

    return result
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

      transport.on(SessionOrchestrationEvents.getWorktreeDiff, (async (
        payload: OrchestrationGetWorktreeDiffRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        await this.ensureRuntimeReady()
        return await this.sessionBus.getWorktreeDiff(createHostHumanCaller(), payload)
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
        return await this.humanInbox.withdrawInboxQuestion(createHostHumanCaller(), payload)
      }) as never),

      transport.on(SessionOrchestrationEvents.resolvePermissionApproval, (async (
        payload: OrchestrationResolvePermissionApprovalRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        await this.ensureRuntimeReady()
        return await this.humanInbox.resolvePermissionApprovalFromHost(
          createHostHumanCaller(),
          payload
        )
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
   * Registers the extended v2 Host-only Session Orchestration RPC channels (`SessionOrchestrationV2Events`)
   * separately from `onInit` so the 15-handler v1 acceptance invariant remains strictly preserved.
   */
  registerV2TransportHandlers(transport: SessionOrchestrationTransport): () => void {
    for (const dispose of this.v2Disposers) dispose()
    this.v2Disposers = []

    const host = createHostHumanCaller()
    this.v2Disposers.push(
      transport.on(SessionOrchestrationV2Events.queue, (async (
        payload: OrchestrationQueueRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.sessionBus.queueSession(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.createThreads, (async (
        payload: OrchestrationCreateThreadsRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        await this.ensureRuntimeReady()
        return await this.sessionBus.createThreads(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.interruptSession, (async (
        payload: OrchestrationInterruptSessionRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.sessionBus.interruptSession(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.stopWorkflow, (async (
        payload: OrchestrationStopWorkflowRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.sessionBus.stopWorkflow(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.organizeSession, (async (
        payload: OrchestrationOrganizeSessionRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.sessionBus.organizeSession(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.updateSession, (async (
        payload: OrchestrationUpdateSessionRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.sessionBus.updateSession(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.sendAttachments, (async (
        payload: OrchestrationSendAttachmentsRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        await this.ensureRuntimeReady()
        return await this.sessionBus.sendAttachments(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.worktreeStatus, (async (
        payload: OrchestrationWorktreeStatusRequest | void,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.sessionBus.worktreeStatus(host, payload ?? undefined)
      }) as never),
      transport.on(SessionOrchestrationV2Events.worktreeList, (async (
        payload: OrchestrationWorktreeListRequest | void,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.sessionBus.worktreeList(host, payload ?? undefined)
      }) as never),
      transport.on(SessionOrchestrationV2Events.worktreeMerge, (async (
        payload: OrchestrationWorktreeMergeRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.sessionBus.mergeWorktree(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.reclaimFromTerminal, (async (
        payload: OrchestrationReclaimFromTerminalRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.sessionBus.reclaimFromTerminal(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.listSchedules, (async (
        payload: OrchestrationScheduleListRequest | void,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.scheduler.listSchedules(host, payload ?? undefined)
      }) as never),
      transport.on(SessionOrchestrationV2Events.upsertSchedule, (async (
        payload: OrchestrationScheduleUpsertRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.scheduler.upsertSchedule(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.deleteSchedule, (async (
        payload: OrchestrationScheduleDeleteRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.scheduler.deleteSchedule(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.runScheduleNow, (async (
        payload: OrchestrationScheduleRunNowRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.scheduler.runScheduleNow(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.sendToUser, (async (
        payload: OrchestrationSendToUserRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.sessionBus.sendToUser(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.pendingRequest, (async (
        payload: OrchestrationPendingRequestInput,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.humanInbox.handlePendingRequest(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.readProject, (async (
        payload: OrchestrationProjectReadRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.projectLifecycle.readProject(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.createProject, (async (
        payload: OrchestrationProjectCreateRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.projectLifecycle.createProject(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.cloneProject, (async (
        payload: OrchestrationProjectCloneRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.projectLifecycle.cloneProject(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.updateProject, (async (
        payload: OrchestrationProjectUpdateRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.projectLifecycle.updateProject(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.deleteProject, (async (
        payload: OrchestrationProjectDeleteRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.projectLifecycle.deleteProject(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.readEnvironment, (async (
        payload: OrchestrationEnvironmentReadRequest | void,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.environmentFederation.readEnvironment(host, payload ?? undefined)
      }) as never),
      transport.on(SessionOrchestrationV2Events.listEnvironments, (async (
        payload: OrchestrationEnvironmentLinksRequest | void,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.environmentFederation.listEnvironments(host, payload ?? undefined)
      }) as never),
      transport.on(SessionOrchestrationV2Events.linkEnvironment, (async (
        payload: OrchestrationEnvironmentLinkRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.environmentFederation.linkEnvironment(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.unlinkEnvironment, (async (
        payload: OrchestrationEnvironmentUnlinkRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.environmentFederation.unlinkEnvironment(host, payload)
      }) as never),
      transport.on(SessionOrchestrationV2Events.updateEnvironmentPreferences, (async (
        payload: OrchestrationEnvironmentPreferencesUpdateRequest,
        context: HandlerContext
      ) => {
        assertHostOwned(context)
        return await this.environmentFederation.updateEnvironmentPreferences(host, payload)
      }) as never)
    )

    return () => {
      for (const dispose of this.v2Disposers) dispose()
      this.v2Disposers = []
    }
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
    this.scheduler.dispose()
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
    for (const dispose of this.v2Disposers) dispose()
    this.v2Disposers = []
    this.transport = null
    return this.budgetPersistQueue
  }
}

export const sessionOrchestrationModule = new SessionOrchestrationModule({ autoWire: true })
